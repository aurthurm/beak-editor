import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { describe, expect, it } from 'vitest';

import { computePageBreaks, createPaginationPlugin, outsideStartedBlocks, PAGINATION_CSS } from './pagination-plugin';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
    list: { group: 'block', content: 'item+', toDOM: () => ['ul', 0] },
    item: { content: 'paragraph', toDOM: () => ['li', 0] },
    text: {},
  },
});

const p = (text: string) => schema.node('paragraph', null, schema.text(text));
const doc = schema.node('doc', null, [
  p('intro'),
  schema.node('list', null, [schema.node('item', null, p('first item')), schema.node('item', null, p('second item'))]),
]);

describe('page break placement', () => {
  it('moves a break at the start of a nested paragraph to before its list item', () => {
    const listPos = doc.child(0).nodeSize;
    const secondItem = listPos + 1 + doc.child(1).child(0).nodeSize;
    const insideSecondParagraph = secondItem + 2;
    expect(outsideStartedBlocks(doc, insideSecondParagraph)).toBe(secondItem);
  });

  it('moves a break at the start of a top-level block to before that block', () => {
    const listPos = doc.child(0).nodeSize;
    expect(outsideStartedBlocks(doc, listPos + 2)).toBe(listPos);
  });

  it('draws a break between table rows as a full-width row', () => {
    const tableSchema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
        table: { group: 'block', content: 'row+', tableRole: 'table', toDOM: () => ['table', ['tbody', 0]] },
        row: { content: 'cell+', tableRole: 'row', toDOM: () => ['tr', 0] },
        cell: { content: 'paragraph', tableRole: 'cell', toDOM: () => ['td', 0] },
        text: {},
      },
    });
    const cell = (text: string) => tableSchema.node('cell', null, tableSchema.node('paragraph', null, tableSchema.text(text)));
    const row = (text: string) => tableSchema.node('row', null, [cell(text), cell(text)]);
    const tableDoc = tableSchema.node('doc', null, [tableSchema.node('table', null, [row('a'), row('b')])]);
    const secondRow = 1 + tableDoc.child(0).child(0).nodeSize;
    const view = new EditorView(document.createElement('div'), {
      state: EditorState.create({
        schema: tableSchema,
        doc: tableDoc,
        plugins: [createPaginationPlugin({ measureBlock: () => ({ heightPx: 80, lineBottomsPx: [40, 80], linePos: () => secondRow }) })],
      }),
    });
    const plugin = view.state.plugins[0];
    view.dispatch(view.state.tr.setMeta(plugin, { breaks: [secondRow], pageCount: 2, headers: [] }));
    const widget = view.dom.querySelector('.bb-page-break');
    expect(widget?.tagName).toBe('TR');
    expect(widget?.parentElement?.tagName).toBe('TBODY');
    expect(widget?.querySelector('td')?.colSpan).toBe(1000);
    expect(widget?.textContent).toContain('Page 1 of 2');
    view.destroy();
  });

  it('keeps a break in the middle of a paragraph and at the top level', () => {
    expect(outsideStartedBlocks(doc, 3)).toBe(3);
    expect(outsideStartedBlocks(doc, doc.child(0).nodeSize)).toBe(doc.child(0).nodeSize);
  });

  it('cuts a list between items, not inside the second item', () => {
    const view = new EditorView(document.createElement('div'), { state: EditorState.create({ schema, doc }) });
    const listPos = doc.child(0).nodeSize;
    const secondItem = listPos + 1 + doc.child(1).child(0).nodeSize;
    // The intro leaves 50px; two list lines fit (130px), and two remain for the next page.
    const breaks = computePageBreaks(view, 130, (_view, node) =>
      node.type.name === 'list'
        ? {
            heightPx: 160,
            lineBottomsPx: [40, 80, 120, 160],
            linePos: (index: number) => (index === 2 ? secondItem + 2 : null),
          }
        : 50
    );
    expect(breaks).toEqual([secondItem]);
    view.destroy();
  });

  it('injects the default boundary styles once, unless disabled', () => {
    const make = (injectStyles?: boolean) =>
      new EditorView(document.createElement('div'), {
        state: EditorState.create({ schema, doc, plugins: [createPaginationPlugin({ measureBlock: () => 10, injectStyles })] }),
      });
    document.getElementById('bb-pagination-styles')?.remove();
    const off = make(false);
    expect(document.getElementById('bb-pagination-styles')).toBeNull();
    const a = make();
    const b = make();
    expect(document.querySelectorAll('#bb-pagination-styles')).toHaveLength(1);
    expect(document.getElementById('bb-pagination-styles')?.textContent).toBe(PAGINATION_CSS);
    [off, a, b].forEach((view) => view.destroy());
  });

  it('cuts a table after a single row when it is measured by rows', () => {
    const view = new EditorView(document.createElement('div'), { state: EditorState.create({ schema, doc }) });
    const listPos = doc.child(0).nodeSize;
    const secondItem = listPos + 1 + doc.child(1).child(0).nodeSize;
    const rows = (minLinesPerSide?: number) =>
      computePageBreaks(view, 100, (_view, node) =>
        node.type.name === 'list'
          ? { heightPx: 120, lineBottomsPx: [40, 80, 120], linePos: (index: number) => (index === 1 ? secondItem : null), minLinesPerSide }
          : 50
      );
    // Two-line widow/orphan control cannot cut three lines after one; a row-measured block can.
    expect(rows()).toEqual([listPos]);
    expect(rows(1)).toEqual([secondItem]);
    view.destroy();
  });

  it('starts a new page after a page break or section break, with the section page height', () => {
    const breakSchema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
        pageBreak: { group: 'block', atom: true, toDOM: () => ['hr'] },
        sectionBreak: { group: 'block', atom: true, attrs: { pageSetup: { default: null } }, toDOM: () => ['hr'] },
        text: {},
      },
    });
    const para = (t: string) => breakSchema.node('paragraph', null, breakSchema.text(t));
    const small = { size: { widthTwips: 12240, heightTwips: 3000 }, orientation: 'landscape', margins: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0, gutter: 0 } };
    const breakDoc = breakSchema.node('doc', null, [
      para('a'),
      breakSchema.node('pageBreak'),
      para('b'),
      breakSchema.node('sectionBreak', { pageSetup: small }),
      para('c'),
      para('d'),
      para('e'),
    ]);
    const view = new EditorView(document.createElement('div'), { state: EditorState.create({ schema: breakSchema, doc: breakDoc }) });
    const offsets: number[] = [];
    breakDoc.forEach((_node, offset) => offsets.push(offset));
    // Each paragraph is 100px; a 1000px page holds them all, the section's 3000-twip page (200px) holds two.
    const breaks = computePageBreaks(view, 1000, (_v, node) => (node.type.name === 'paragraph' ? 100 : 0));
    expect(breaks).toEqual([offsets[2], offsets[4], offsets[6]]);
    view.destroy();
  });
});
