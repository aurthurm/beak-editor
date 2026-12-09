import { Schema } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import type { Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { describe, expect, it, vi } from 'vitest';

import { PORTRAIT_SETUP } from './__fixtures__/builders';
import { computePageBreaks, createPaginationPlugin, paginationPluginKey } from './pagination-plugin';
import type { Measurer } from './types';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
    text: { group: 'inline' },
  },
});

/** Measurer whose lines are 100pt tall. Widths are irrelevant for one-word paragraphs. */
const tallMeasurer: Measurer = {
  measureText: (text, _run, sizePt) => (text.length * sizePt) / 2,
  lineHeightPt: () => 100,
};

function paragraphs(count: number, text = (index: number) => `Paragraph ${index}`): PMNode {
  return schema.node(
    'doc',
    null,
    Array.from({ length: count }, (_value, index) => schema.node('paragraph', null, schema.text(text(index))))
  );
}

/** A view-like object with no layout, enough for computePageBreaks over a document. */
function viewOf(doc: PMNode): EditorView {
  return { state: EditorState.create({ schema, doc }) } as unknown as EditorView;
}

describe('computePageBreaks with line positions', () => {
  it('cuts a paragraph that crosses the page at the first line that does not fit', () => {
    // Block 0: one 500px block. Block 1: four 100px lines (400px), starting at 500px.
    const doc = paragraphs(2, (index) => (index === 0 ? 'first' : 'second'));
    const secondOffset = doc.child(0).nodeSize;
    const measure = (_view: EditorView, _node: PMNode, pos: number) => {
      if (pos === 0) return 500;
      return {
        heightPx: 400,
        lineBottomsPx: [100, 200, 300, 400],
        linePos: (index: number) => pos + 1 + index,
      };
    };
    // limit 700: lines 0 and 1 of block 1 fit after 500px (600 and 700); line 2 starts page 2.
    // Two lines remain on each page, so widow/orphan control allows the cut.
    const breaks = computePageBreaks(viewOf(doc), 700, measure);
    expect(breaks).toEqual([secondOffset + 1 + 2]);
  });

  it('moves a whole block when no line can be placed on the current page', () => {
    const doc = paragraphs(2);
    const secondOffset = doc.child(0).nodeSize;
    const measure = (_view: EditorView, _node: PMNode, pos: number) =>
      pos === 0
        ? { heightPx: 500 }
        : { heightPx: 400, lineBottomsPx: [100, 200, 300, 400], linePos: (index: number) => pos + 1 + index };
    // 150px remain after block 0: line 0 (100px) fits, line 1 does not. Leaving one line alone
    // at the top of the next page breaks widow/orphan control, so the whole block moves.
    expect(computePageBreaks(viewOf(doc), 650, measure)).toEqual([secondOffset]);
    // With no room for even one line, the block moves as a whole.
    expect(computePageBreaks(viewOf(doc), 550, measure)).toEqual([secondOffset]);
    // 250px remain: two lines fit and two follow, so the cut is at line 2.
    expect(computePageBreaks(viewOf(doc), 750, measure)).toEqual([secondOffset + 1 + 2]);
    // Turning widow control off restores the one-line cut.
    expect(computePageBreaks(viewOf(doc), 650, measure, { keepRules: false })).toEqual([secondOffset + 2]);
  });

  it('keeps the numeric block measurement behaviour', () => {
    const doc = paragraphs(5);
    expect(computePageBreaks(viewOf(doc), 250, () => 100)).toEqual([
      doc.child(0).nodeSize * 2,
      doc.child(0).nodeSize * 4,
    ]);
  });
});

describe('pagination plugin options', () => {
  async function flush() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  function mount(options: Parameters<typeof createPaginationPlugin>[0], count = 30) {
    const plugin = createPaginationPlugin({ pageSetup: PORTRAIT_SETUP, ...options });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const doc = paragraphs(count);
    const view = new EditorView(container, {
      state: EditorState.create({ schema, doc, plugins: [plugin] }),
      dispatchTransaction(tr: Transaction) {
        view.updateState(view.state.apply(tr));
      },
    });
    return { view, container, doc };
  }

  it('uses the injected measurer in model mode', async () => {
    // Each paragraph is one 100pt line (133.3px). A page holds six of them (930.5px).
    const { view, container } = mount({ measure: 'model', measurer: tallMeasurer });
    await flush();
    const state = paginationPluginKey.getState(view.state);
    expect(state?.breaks.length).toBe(4);
    expect(state?.pageCount).toBe(5);
    view.destroy();
    container.remove();
  });

  it('does not use the measurer in the default block mode', async () => {
    const { view, container } = mount({ measurer: tallMeasurer });
    await flush();
    // jsdom has no layout, so block heights are zero and nothing breaks.
    expect(paginationPluginKey.getState(view.state)?.breaks).toEqual([]);
    view.destroy();
    container.remove();
  });

  it('falls back to the model measurer in dom mode when there is no layout', async () => {
    const model = mount({ measure: 'model', measurer: tallMeasurer });
    const dom = mount({ measure: 'dom', measurer: tallMeasurer });
    await flush();
    expect(paginationPluginKey.getState(dom.view.state)?.breaks).toEqual(
      paginationPluginKey.getState(model.view.state)?.breaks
    );
    expect(paginationPluginKey.getState(dom.view.state)?.breaks.length).toBe(4);
    for (const { view, container } of [model, dom]) {
      view.destroy();
      container.remove();
    }
  });

  it('honours a measureBlock override over the mode', async () => {
    const measureBlock = vi.fn(() => 100);
    const { view, container } = mount({ measure: 'model', measurer: tallMeasurer, measureBlock });
    await flush();
    expect(measureBlock).toHaveBeenCalled();
    view.destroy();
    container.remove();
  });

  it('never changes the document in any mode', async () => {
    for (const measure of ['block', 'model', 'dom'] as const) {
      const { view, container, doc } = mount({ measure, measurer: tallMeasurer });
      const before = JSON.stringify(doc.toJSON());
      await flush();
      expect(JSON.stringify(view.state.doc.toJSON())).toBe(before);
      view.destroy();
      container.remove();
    }
  });
});
