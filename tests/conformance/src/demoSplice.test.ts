/**
 * The Next.js DOCX demo's "save into original" path: generate the sample SOP, import it, load it into a
 * real editor, read it back and splice it into the original bytes. Without edits nothing may be rewritten;
 * with one edited paragraph exactly one block may be.
 */
import { describe, expect, it } from 'vitest';
import { BeakBlockEditor, type Block } from '@amusendame/beakblock-core';
import { documentToIR, irToDocument, stableStringify } from '@amusendame/beakblock-ir';
import { blocksToDocument, documentToBlocks, type BeakDocument } from '@amusendame/beakblock-schema';
import { exportDocxWithReport, spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocxToDocument, ooxmlPassthroughExtension } from '@amusendame/beakblock-import-docx';
import { buildOfficeSopDocument, officeSopBlocks } from '../../../examples/next-app/app/v2/demoData';

function documentWithBlocks(doc: BeakDocument, blocks: Block[]): BeakDocument {
  const groups: Block[][] = [[]];
  for (const block of blocks) {
    if (block.type === 'sectionBreak') groups.push([]);
    else groups[groups.length - 1].push(block);
  }
  if (groups.length !== doc.sections.length) {
    return blocksToDocument(blocks, { id: doc.id, properties: doc.properties, styles: doc.styles, numbering: doc.numbering });
  }
  return { ...doc, sections: doc.sections.map((section, index) => ({ ...section, blocks: groups[index] })) };
}

async function loadSample() {
  const { bytes } = await exportDocxWithReport(documentToIR(buildOfficeSopDocument(officeSopBlocks())));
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
  return { bytes, ir, document, editor };
}

describe('demo splice round trip', () => {
  it('rewrites nothing when nothing was edited', async () => {
    const { bytes, ir, document, editor } = await loadSample();
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
    expect(stableStringify(after.sections.map((s) => s.blocks))).toBe(stableStringify(ir.sections.map((s) => s.blocks)));
    expect(result.summary).toMatchObject({ regenerated: 0, inserted: 0, deleted: 0 });
    expect(result.bytes).toEqual(bytes);
    editor.destroy();
  });

  it('rewrites only the edited paragraph', async () => {
    const { bytes, document, editor } = await loadSample();
    let target = -1;
    editor.pm.doc.descendants((node, pos) => {
      if (target < 0 && node.isTextblock && node.textContent.startsWith('Standard operating procedure')) target = pos + node.nodeSize - 1;
      return target < 0;
    });
    expect(target).toBeGreaterThan(0);
    editor.pm.dispatch(editor.pm.createTransaction().insertText(' EDITED', target));
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 1, inserted: 0, deleted: 0 });
    const reimported = await importDocxToDocument(result.bytes);
    expect(JSON.stringify(reimported.ir)).toContain('Microbiology bench EDITED');
    editor.destroy();
  });
});
