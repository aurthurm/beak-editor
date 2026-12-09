/**
 * Page breaks and legacy run origins through the real DOCX pipeline: generate a DOCX from IR, import it,
 * load it into a BeakBlockEditor, read the document back, and splice it into the original bytes.
 *
 * Covers the two source-fidelity limits fixed here: a page break must survive a paragraph that is regenerated,
 * and an edit that adds or removes a break regenerates only that paragraph; and a run origin written before the
 * editor modelled font, highlight and vertical alignment must keep those values when the styles lack them.
 */
import { describe, expect, it } from 'vitest';
import { BeakBlockEditor, type Block } from '@amusendame/beakblock-core';
import { documentToIR, irToDocument, type IRBlock, type IRDocument, type IRInline } from '@amusendame/beakblock-ir';
import { blocksToDocument, documentToBlocks, type BeakDocument } from '@amusendame/beakblock-schema';
import { exportDocxWithReport, spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocxToDocument, ooxmlPassthroughExtension } from '@amusendame/beakblock-import-docx';

const PAGE = {
  size: { widthTwips: 11906, heightTwips: 16838 },
  orientation: 'portrait' as const,
  margins: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 },
};

const para = (runs: IRInline[]): IRBlock => ({ type: 'paragraph', props: {}, runs });
const text = (value: string, props: Record<string, unknown> = {}): IRInline => ({ type: 'run', text: value, props } as IRInline);
const PAGE_BREAK: IRInline = { type: 'break', kind: 'page' };

function irOf(body: IRBlock[]): IRDocument {
  return {
    irVersion: 1,
    id: 'page-break-fixture',
    properties: {},
    styles: { paragraph: {}, character: {}, table: {} },
    numbering: { abstract: {}, instances: {} },
    sections: [{ id: 'section-1', pageSetup: PAGE, body }],
  } as unknown as IRDocument;
}

function documentWithBlocks(doc: BeakDocument, blocks: Block[]): BeakDocument {
  return { ...doc, sections: doc.sections.map((section, index) => ({ ...section, blocks: index === 0 ? blocks : section.blocks })) };
}

/** Generates the DOCX, imports it and loads it into a real editor. */
async function load(body: IRBlock[]) {
  const { bytes } = await exportDocxWithReport(irOf(body));
  const { ir } = await importDocxToDocument(bytes);
  const document = irToDocument(ir);
  const container = window.document.createElement('div');
  window.document.body.appendChild(container);
  const editor = new BeakBlockEditor({
    element: container,
    injectStyles: false,
    mode: 'office',
    initialContent: documentToBlocks(document),
    extensions: [ooxmlPassthroughExtension()],
  });
  return { bytes, document, editor };
}

/** The IR paragraphs of a DOCX, flattened for assertions. */
async function paragraphsOf(bytes: Uint8Array): Promise<IRBlock[]> {
  const { ir } = await importDocxToDocument(bytes);
  return ir.sections[0].body.filter((block) => block.type === 'paragraph');
}

const countPageBreaks = (blocks: IRBlock[]): number =>
  blocks.reduce((total, block) => total + (block.type === 'paragraph' ? block.runs.filter((item) => item.type === 'break' && item.kind === 'page').length : 0), 0);

/** Position at the end of the first text block whose text starts with `prefix`. */
function endOfBlock(editor: BeakBlockEditor, prefix: string): number {
  let target = -1;
  editor.pm.doc.descendants((node, pos) => {
    if (target < 0 && node.isTextblock && node.textContent.startsWith(prefix)) target = pos + node.nodeSize - 1;
    return target < 0;
  });
  expect(target).toBeGreaterThan(0);
  return target;
}

describe('page breaks through the splice pipeline', () => {
  const body = (): IRBlock[] => [
    para([text('Chapter one'), PAGE_BREAK]),
    para([PAGE_BREAK]),
    para([text('Chapter two body')]),
  ];

  it('rewrites nothing and keeps every break when nothing was edited', async () => {
    const { bytes, document, editor } = await load(body());
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 0, inserted: 0, deleted: 0 });
    expect(result.bytes).toEqual(bytes);
    editor.destroy();
  });

  it('keeps the break of a paragraph that is regenerated after a text edit, and regenerates only that paragraph', async () => {
    const { bytes, document, editor } = await load(body());
    editor.pm.dispatch(editor.pm.createTransaction().insertText(' EDITED', endOfBlock(editor, 'Chapter one')));
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 1, inserted: 0, deleted: 0 });
    const reimported = await paragraphsOf(result.bytes);
    expect(countPageBreaks(reimported)).toBe(2);
    const first = reimported[0] as Extract<IRBlock, { type: 'paragraph' }>;
    expect(first.runs.some((item) => item.type === 'break' && item.kind === 'page')).toBe(true);
    expect(JSON.stringify(first.runs)).toContain('EDITED');
    editor.destroy();
  });

  it('regenerates only the paragraph that gains a break when a page break block is inserted', async () => {
    const { bytes, document, editor } = await load(body());
    const blocks = [...editor.getDocument()];
    blocks.splice(2, 0, { type: 'pageBreak', id: 'inserted-break', props: {} } as Block);
    const after = documentToIR(documentWithBlocks(document, blocks));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 0, inserted: 1, deleted: 0 });
    expect(countPageBreaks(await paragraphsOf(result.bytes))).toBe(3);
    editor.destroy();
  });

  it('removes a break when its paragraph is deleted from the editor, and keeps the others', async () => {
    const { bytes, document, editor } = await load(body());
    const blocks = editor.getDocument();
    expect(blocks[1].type).toBe('paragraph');
    const withoutEmpty = blocks.filter((_, index) => index !== 1);
    const after = documentToIR(documentWithBlocks(document, withoutEmpty));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 0, deleted: 1 });
    expect(countPageBreaks(await paragraphsOf(result.bytes))).toBe(1);
    editor.destroy();
  });
});

describe('run keys from before the editor modelled them (origin version)', () => {
  const body = (): IRBlock[] => [
    para([text('Styled text', { font: 'Georgia', highlight: 'yellow', vertAlign: 'superscript' })]),
    para([text('Other paragraph')]),
  ];

  /**
   * Simulates block styles that lack font, highlight and vertical alignment, as documents saved before those
   * were modelled do. A `legacy` origin also loses its version marker, as it was never written.
   */
  function withStylesLacking(ir: IRDocument, legacy: boolean): IRDocument {
    for (const block of ir.sections[0].body) {
      if (block.type !== 'paragraph') continue;
      for (const item of block.runs) {
        if (item.type !== 'run') continue;
        delete (item.props as Record<string, unknown>).font;
        delete (item.props as Record<string, unknown>).highlight;
        delete (item.props as Record<string, unknown>).vertAlign;
      }
      const origin = block.source?.ooxml;
      if (legacy && origin) {
        delete origin.version;
        for (const piece of origin.runs ?? []) delete piece.version;
      }
    }
    return ir;
  }

  async function exportAfterStyleLoss(legacy: boolean) {
    const { bytes, document, editor } = await load(body());
    editor.pm.dispatch(editor.pm.createTransaction().insertText(' EDITED', endOfBlock(editor, 'Styled text')));
    const after = withStylesLacking(documentToIR(documentWithBlocks(document, editor.getDocument())), legacy);
    const result = await spliceDocx(after, bytes);
    editor.destroy();
    const { ir } = await importDocxToDocument(result.bytes);
    const styled = ir.sections[0].body.find((block) => block.type === 'paragraph' && block.runs.some((item) => item.type === 'run' && item.text.startsWith('Styled'))) as
      | Extract<IRBlock, { type: 'paragraph' }>
      | undefined;
    const run = styled?.runs.find((item) => item.type === 'run') as Extract<IRInline, { type: 'run' }> | undefined;
    return { result, props: run?.props as Record<string, unknown> | undefined };
  }

  it('keeps font, highlight and vertAlign for an origin with no version', async () => {
    const { props } = await exportAfterStyleLoss(true);
    expect(props).toMatchObject({ font: 'Georgia', highlight: 'yellow', vertAlign: 'superscript' });
  });

  it('clears them for a current origin whose styles no longer hold them', async () => {
    const { props } = await exportAfterStyleLoss(false);
    expect(props?.highlight).toBeUndefined();
    expect(props?.vertAlign).toBeUndefined();
    expect(props?.font).toBeUndefined();
  });
});
