/**
 * The Next.js DOCX demo's "save into original" path: generate the sample SOP, import it, load it into a
 * real editor, read it back and splice it into the original bytes. Without edits nothing may be rewritten;
 * with one edited paragraph exactly one block may be.
 */
import { describe, expect, it } from 'vitest';
import { BeakBlockEditor, type Block } from '@amusendame/beakblock-core';
import { documentToIR, irToDocument } from '@amusendame/beakblock-ir';
import { blocksToDocument, documentToBlocks, type BeakDocument } from '@amusendame/beakblock-schema';
import { exportDocxWithReport, spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocxToDocument, ooxmlPassthroughExtension } from '@amusendame/beakblock-import-docx';
import { strFromU8, unzipSync } from 'fflate';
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
    // The editor normalises some values (an explicit left alignment, field fallbacks, recomputed table
    // grids), so the IR is not identical; splice must still treat every block as unchanged.
    const { bytes, document, editor } = await loadSample();
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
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

  it('keeps the table grid and untouched cells when one cell is edited', async () => {
    const { bytes, document, editor } = await loadSample();
    let target = -1;
    editor.pm.doc.descendants((node, pos) => {
      if (target < 0 && node.isTextblock && node.textContent === 'Quality Assurance') target = pos + node.nodeSize - 1;
      return target < 0;
    });
    expect(target).toBeGreaterThan(0);
    editor.pm.dispatch(editor.pm.createTransaction().insertText(' (QA)', target));
    const after = documentToIR(documentWithBlocks(document, editor.getDocument()));
    const result = await spliceDocx(after, bytes);
    expect(result.summary).toMatchObject({ regenerated: 1, inserted: 0, deleted: 0 });
    const xmlOf = (data: Uint8Array) => strFromU8(unzipSync(data)['word/document.xml']);
    const tableWith = (xml: string, text: string) => {
      const at = xml.indexOf(text);
      return xml.slice(xml.lastIndexOf('<w:tbl>', at), xml.indexOf('</w:tbl>', at) + 8);
    };
    const before = tableWith(xmlOf(bytes), 'Quality Assurance');
    const edited = tableWith(xmlOf(result.bytes), 'Quality Assurance (QA)');
    const grid = (table: string) => table.slice(table.indexOf('<w:tblGrid>'), table.indexOf('</w:tblGrid>') + 12);
    expect(grid(edited)).toBe(grid(before));
    // Every row except the edited one keeps its bytes.
    const rows = (table: string) => table.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? [];
    const changed = rows(edited).filter((row, index) => row !== rows(before)[index]);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('Quality Assurance (QA)');
    editor.destroy();
  });
});
