import { Schema } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import type { Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { describe, expect, it } from 'vitest';

import { PORTRAIT_SETUP } from './__fixtures__/builders';
import { computePageBreaks, createPaginationPlugin, keepFlagsOf, paginationPluginKey } from './pagination-plugin';
import type { Measurer } from './types';

const keepAttrs = {
  keepNext: { default: null },
  keepLines: { default: null },
  widowControl: { default: null },
  styleId: { default: null },
};

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', attrs: keepAttrs, toDOM: () => ['p', 0] },
    heading: { group: 'block', content: 'text*', attrs: keepAttrs, toDOM: () => ['h1', 0] },
    text: {},
  },
});

/** A view-like object with no layout, enough for computePageBreaks over a document. */
function viewOf(doc: PMNode): EditorView {
  return { state: EditorState.create({ schema, doc }) } as unknown as EditorView;
}

/** Top-level block offsets of a document. */
function offsetsOf(doc: PMNode): number[] {
  const offsets: number[] = [];
  doc.forEach((_node, offset) => offsets.push(offset));
  return offsets;
}

/** Four 100px lines, a 400px block starting at document position `pos`. */
const fourLines = (pos: number) => ({
  heightPx: 400,
  lineBottomsPx: [100, 200, 300, 400],
  linePos: (index: number) => pos + 1 + index,
});

describe('keep flags from node attrs', () => {
  it('reads keepNext, keepLines and widowControl with Word defaults', () => {
    const para = schema.node('paragraph', null, schema.text('x'));
    expect(keepFlagsOf(para)).toEqual({ keepNext: false, keepLines: false, widowControl: true });
    const withAttrs = schema.node('paragraph', { keepNext: true, keepLines: true, widowControl: false }, schema.text('x'));
    expect(keepFlagsOf(withAttrs)).toEqual({ keepNext: true, keepLines: true, widowControl: false });
  });

  it('treats headings as keep-with-next unless told otherwise', () => {
    const heading = schema.node('heading', null, schema.text('x'));
    expect(keepFlagsOf(heading).keepNext).toBe(true);
    expect(keepFlagsOf(schema.node('heading', { keepNext: false }, schema.text('x'))).keepNext).toBe(false);
    const styled = schema.node('paragraph', { styleId: 'Heading2' }, schema.text('x'));
    expect(keepFlagsOf(styled).keepNext).toBe(true);
  });
});

describe('keepLines', () => {
  it('moves a kept-together paragraph whole instead of cutting it', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, schema.text('intro')),
      schema.node('paragraph', { keepLines: true }, schema.text('kept')),
    ]);
    const second = doc.child(0).nodeSize;
    const measure = (_view: EditorView, _node: PMNode, pos: number) => (pos === 0 ? { heightPx: 500 } : fourLines(pos));
    expect(computePageBreaks(viewOf(doc), 700, measure)).toEqual([second]);
    // Without the flag the same paragraph is cut at line 2.
    const plain = schema.node('doc', null, [doc.child(0), schema.node('paragraph', null, schema.text('kept'))]);
    expect(computePageBreaks(viewOf(plain), 700, measure)).toEqual([second + 1 + 2]);
  });
});

describe('keepNext', () => {
  // Block 0 is 350px. Block 1 is 100px and keeps with block 2 (300px). Limit 500.
  // Block 1 fits after block 0 (450px), but 100 + 300 does not fit, so the pair moves together.
  const build = (first: Record<string, unknown> | 'heading') => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, schema.text('before')),
      first === 'heading'
        ? schema.node('heading', null, schema.text('Title'))
        : schema.node('paragraph', first, schema.text('Title')),
      schema.node('paragraph', null, schema.text('after')),
    ]);
    const heights = [350, 100, 300];
    const measure = (_view: EditorView, _node: PMNode, pos: number) => ({ heightPx: heights[offsetsOf(doc).indexOf(pos)] });
    return { doc, measure, offsets: offsetsOf(doc) };
  };

  it('moves a keep-with-next block to the next page with the block after it', () => {
    const { doc, measure, offsets } = build({ keepNext: true });
    expect(computePageBreaks(viewOf(doc), 500, measure)).toEqual([offsets[1]]);
  });

  it('treats a heading as keep-with-next by default', () => {
    const { doc, measure, offsets } = build('heading');
    expect(computePageBreaks(viewOf(doc), 500, measure)).toEqual([offsets[1]]);
  });

  it('respects keepNext set to false on a heading', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, schema.text('before')),
      schema.node('heading', { keepNext: false }, schema.text('Title')),
      schema.node('paragraph', null, schema.text('after')),
    ]);
    const heights = [350, 100, 300];
    const offsets = offsetsOf(doc);
    const measure = (_view: EditorView, _node: PMNode, pos: number) => ({ heightPx: heights[offsets.indexOf(pos)] });
    expect(computePageBreaks(viewOf(doc), 500, measure)).toEqual([offsets[2]]);
  });

  it('does nothing when the kept chain cannot fit a page at all', () => {
    const { doc, measure, offsets } = build({ keepNext: true });
    // 100 + 300 is more than a 350px page, so keeping them together is impossible. The result is
    // the same as with the flag off: block 1 starts page 2 and block 2 does not fit beside it.
    expect(computePageBreaks(viewOf(doc), 350, measure)).toEqual([offsets[1], offsets[2]]);
    expect(computePageBreaks(viewOf(doc), 350, measure, { keepRules: false })).toEqual([offsets[1], offsets[2]]);
  });

  it('is ignored when keep rules are off', () => {
    const { doc, measure, offsets } = build({ keepNext: true });
    expect(computePageBreaks(viewOf(doc), 500, measure, { keepRules: false })).toEqual([offsets[2]]);
  });
});

describe('model mode cuts paragraphs between lines', () => {
  const tallMeasurer: Measurer = {
    measureText: (text, _run, sizePt) => (text.length * sizePt) / 2,
    lineHeightPt: () => 100,
  };

  it('breaks inside a long paragraph, at a text position, and never changes the document', async () => {
    const long = Array.from({ length: 60 }, (_value, index) => `word${index}`).join(' ');
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, schema.text('short')),
      schema.node('paragraph', null, schema.text(long)),
      schema.node('paragraph', null, schema.text('tail')),
    ]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const plugin = createPaginationPlugin({ pageSetup: PORTRAIT_SETUP, measure: 'model', measurer: tallMeasurer });
    const view = new EditorView(container, {
      state: EditorState.create({ schema, doc, plugins: [plugin] }),
      dispatchTransaction(tr: Transaction) {
        view.updateState(view.state.apply(tr));
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const breaks = paginationPluginKey.getState(view.state)?.breaks ?? [];
    const starts = offsetsOf(doc);
    const inside = breaks.filter((pos) => !starts.includes(pos));
    expect(breaks.length).toBeGreaterThan(0);
    expect(inside.length).toBeGreaterThan(0);
    // A cut lands inside the long paragraph's text, never before the paragraph's content.
    for (const pos of inside) {
      expect(pos).toBeGreaterThan(starts[1]);
      expect(pos).toBeLessThan(starts[2]);
    }
    expect(JSON.stringify(view.state.doc.toJSON())).toBe(JSON.stringify(doc.toJSON()));
    view.destroy();
    container.remove();
  });
});
