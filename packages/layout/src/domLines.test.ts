import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it } from 'vitest';

import { createDomLineMeasurer, groupLineBoxes } from './domLines';

describe('groupLineBoxes', () => {
  it('merges rectangles whose tops are within the tolerance into one line', () => {
    const lines = groupLineBoxes([
      { top: 0, bottom: 14, left: 40 },
      { top: 1, bottom: 15, left: 0 },
      { top: 20, bottom: 34, left: 0 },
    ]);
    expect(lines).toEqual([
      { top: 0, bottom: 15, left: 0 },
      { top: 20, bottom: 34, left: 0 },
    ]);
  });

  it('does not merge overlapping rectangles from consecutive lines', () => {
    // A tight line-height makes the content areas of consecutive lines overlap.
    const lines = groupLineBoxes([
      { top: 0, bottom: 16, left: 0 },
      { top: 12, bottom: 28, left: 0 },
    ]);
    expect(lines.map((line) => line.top)).toEqual([0, 12]);
  });

  it('ignores zero-height rectangles and sorts the result by top', () => {
    const lines = groupLineBoxes([
      { top: 50, bottom: 60, left: 0 },
      { top: 10, bottom: 10, left: 0 },
      { top: 0, bottom: 10, left: 0 },
    ]);
    expect(lines).toEqual([
      { top: 0, bottom: 10, left: 0 },
      { top: 50, bottom: 60, left: 0 },
    ]);
  });

  it('returns no lines for no rectangles', () => {
    expect(groupLineBoxes([])).toEqual([]);
  });
});

describe('createDomLineMeasurer without layout', () => {
  it('reports unavailable in jsdom, where every box is empty', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const measurer = createDomLineMeasurer(root);
    expect(measurer.available()).toBe(false);
    root.remove();
  });
});

describe('createDomLineMeasurer.measureBlock with mocked rectangles', () => {
  const originalGetClientRects = (Range.prototype as { getClientRects?: unknown }).getClientRects;

  afterEach(() => {
    if (originalGetClientRects === undefined) {
      delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
    } else {
      (Range.prototype as { getClientRects?: unknown }).getClientRects = originalGetClientRects;
    }
    document.body.innerHTML = '';
  });

  /** Block at top 100, 60px tall; one text node wrapped onto three lines of 14px at 20px pitch. */
  function setup(widget?: { top: number; height: number }) {
    const block = document.createElement('p');
    block.textContent = 'Three rendered lines of text';
    document.body.appendChild(block);
    block.getBoundingClientRect = () => ({ top: 100, bottom: 160, height: 60, left: 0, right: 400, width: 400 }) as DOMRect;

    const textNode = block.firstChild as Text;
    (Range.prototype as { getClientRects: () => DOMRectList }).getClientRects = function (this: Range) {
      const container = this.startContainer;
      if (container !== textNode) return [] as unknown as DOMRectList;
      const rects = [0, 1, 2].map((index) => ({
        top: 100 + index * 20,
        bottom: 114 + index * 20,
        left: 0,
        right: 200,
        width: 200,
        height: 14,
      }));
      return rects as unknown as DOMRectList;
    };

    if (widget) {
      const element = document.createElement('div');
      element.className = 'bb-page-break';
      element.textContent = 'Page 1 of 2';
      block.appendChild(element);
      element.getBoundingClientRect = () =>
        ({ top: widget.top, bottom: widget.top + widget.height, height: widget.height, left: 0, right: 0, width: 0 }) as DOMRect;
    }

    const view = {
      nodeDOM: () => block,
      posAtCoords: ({ top }: { top: number; left: number }) => ({ pos: Math.round(top), inside: 0 }),
    } as unknown as EditorView;
    return { view, block };
  }

  it('reports one bottom per rendered line, relative to the block top', () => {
    const { view } = setup();
    const measurer = createDomLineMeasurer(view);
    const measured = measurer.measureBlock(view, null as unknown as PMNode, 0);
    expect(measured).not.toBeNull();
    expect(measured?.lineBottomsPx).toEqual([14, 34, 54]);
    expect(measured?.heightPx).toBe(60);
  });

  it('maps line starts to document positions through posAtCoords', () => {
    const { view } = setup();
    const measured = createDomLineMeasurer(view).measureBlock(view, null as unknown as PMNode, 0);
    // posAtCoords is asked for the line's top + 1px; the stub returns that top.
    expect(measured?.linePos(1)).toBe(121);
    expect(measured?.linePos(9)).toBeNull();
  });

  it('excludes page-break widgets from heights and line positions', () => {
    // The 20px widget sits between lines 0 and 1, so lines 1 and 2 are pushed down in the DOM.
    // Content positions remove that shift: line 1 starts at 100px again, line 2 at 120px.
    const { view } = setup({ top: 110, height: 20 });
    const measured = createDomLineMeasurer(view).measureBlock(view, null as unknown as PMNode, 0);
    expect(measured?.heightPx).toBe(40);
    expect(measured?.lineBottomsPx).toEqual([14, 14, 34]);
  });
});
