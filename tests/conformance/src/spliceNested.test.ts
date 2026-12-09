/**
 * Splice export below the top level: a table that changes keeps its untouched rows and cells byte for byte,
 * a content control that changes keeps its untouched paragraphs, and every output stays schema valid.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument, type IRBlock, type IRDocument, type IRParagraph, type IRTable } from '@amusendame/beakblock-ir';

import { validateDocx, xmllintVersion } from '../../../tools/ooxml-validate/validate-docx-lib.mjs';

const HAVE_XMLLINT = xmllintVersion() !== null;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (a: string, b: string) => `<w:tr>${cell(a)}${cell(b)}</w:tr>`;
const TABLE =
  '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>' +
  row('A1', 'B1') +
  row('A2', 'B2') +
  row('A3', 'B3') +
  '</w:tbl>';
const SDT =
  '<w:sdt><w:sdtPr><w:alias w:val="Clauses"/><w:tag w:val="clauses"/></w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:t>Clause one</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Clause two</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Clause three</w:t></w:r></w:p>' +
  '</w:sdtContent></w:sdt>';
const SECT_PR =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const BODY = [
  '<w:p><w:r><w:t>Intro</w:t></w:r></w:p>',
  TABLE,
  SDT,
  '<w:p><w:r><w:t>Closing</w:t></w:r></w:p>',
  SECT_PR,
].join('');

function baseDocx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/styles" Target="styles.xml"/></Relationships>`,
    ),
    'word/styles.xml': strToU8(
      `${HEADER}<w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
        '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document xmlns:w="${W_NS}" xmlns:r="${REL_BASE}"><w:body>${BODY}</w:body></w:document>`),
  });
}

function documentXml(bytes: Uint8Array): string {
  return strFromU8(unzipSync(bytes)['word/document.xml']);
}

/** Every `w:tr` and `w:tc` element of a document, in order (no nesting inside cells is needed here). */
function elementsOf(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>[\\s\\S]*?</${name}>`, 'g'))].map((match) => match[0]);
}

async function imported() {
  const base = baseDocx();
  const { ir } = await importDocx(base);
  return { base, ir: documentToIR(irToDocument(ir)) };
}

function tableOf(ir: IRDocument): IRTable {
  const table = ir.sections[0].body.find((block): block is IRTable => block.type === 'table');
  if (!table) throw new Error('no table');
  return table;
}

function paragraphText(block: IRBlock | undefined): string {
  if (!block || block.type !== 'paragraph') throw new Error('not a paragraph');
  return block.runs.map((run) => (run.type === 'run' ? run.text : '')).join('');
}

function setParagraphText(p: IRParagraph, text: string): void {
  p.runs = [{ type: 'run', text, props: {} }];
}

describe('splice export: nested granularity', () => {
  it('keeps every nested element byte for byte when nothing changed', async () => {
    const { base, ir } = await imported();
    const { bytes, summary } = await spliceDocx(ir, base);
    expect(Buffer.from(bytes).equals(Buffer.from(base))).toBe(true);
    expect(summary).toMatchObject({ regenerated: 0, inserted: 0, deleted: 0 });
  });

  it('regenerates only the edited cell and keeps the other rows and cells byte for byte', async () => {
    const { base, ir } = await imported();
    const table = tableOf(ir);
    const cellBlocks = table.rows[1].cells[0].blocks;
    setParagraphText(cellBlocks[0] as IRParagraph, 'A2 EDITED');
    const { bytes, summary } = await spliceDocx(ir, base);

    const before = documentXml(base);
    const after = documentXml(bytes);
    const rowsBefore = elementsOf(before, 'w:tr');
    const rowsAfter = elementsOf(after, 'w:tr');
    expect(rowsAfter).toHaveLength(3);
    // Untouched rows keep their bytes; the edited row is written again.
    expect(rowsAfter[0]).toBe(rowsBefore[0]);
    expect(rowsAfter[2]).toBe(rowsBefore[2]);
    expect(rowsAfter[1]).not.toBe(rowsBefore[1]);
    expect(rowsAfter[1]).toContain('A2 EDITED');
    // The untouched cell of the edited row keeps its bytes too.
    const cellsBefore = elementsOf(rowsBefore[1], 'w:tc');
    const cellsAfter = elementsOf(rowsAfter[1], 'w:tc');
    expect(cellsAfter[1]).toBe(cellsBefore[1]);

    // The table is the only changed top-level block; the other body elements are untouched.
    expect(summary.regenerated).toBe(1);
    expect(summary.nested?.regenerated ?? 0).toBeGreaterThan(0);
    expect(summary.nested?.kept ?? 0).toBeGreaterThan(0);
    expect(after).toContain('<w:t>Intro</w:t>');
    expect(after).toContain('<w:t>Clause two</w:t>');
  });

  it('keeps the untouched paragraphs of a content control when one of them changes', async () => {
    const { base, ir } = await imported();
    const sdt = ir.sections[0].body.find((block) => block.type === 'sdt');
    if (!sdt || sdt.type !== 'sdt') throw new Error('no content control');
    setParagraphText(sdt.blocks[1] as IRParagraph, 'Clause two EDITED');
    const { bytes, summary } = await spliceDocx(ir, base);

    const after = documentXml(bytes);
    expect(after).toContain('<w:p><w:r><w:t>Clause one</w:t></w:r></w:p>');
    expect(after).toContain('<w:p><w:r><w:t>Clause three</w:t></w:r></w:p>');
    expect(after).toContain('Clause two EDITED');
    expect(after).not.toContain('<w:t>Clause two</w:t>');
    expect(after).toContain('<w:tag w:val="clauses"/>');
    expect(summary.regenerated).toBe(1);
    expect(summary.nested?.kept ?? 0).toBeGreaterThan(0);
  });

  it('keeps the untouched body and table elements when a paragraph after the table is deleted', async () => {
    const { base, ir } = await imported();
    const body = ir.sections[0].body;
    body.splice(body.findIndex((block) => block.type === 'paragraph' && paragraphText(block) === 'Closing'), 1);
    const { bytes, summary } = await spliceDocx(ir, base);
    const after = documentXml(bytes);
    expect(after).not.toContain('<w:t>Closing</w:t>');
    expect(elementsOf(after, 'w:tr')).toEqual(elementsOf(documentXml(base), 'w:tr'));
    expect(summary.deleted).toBe(1);
  });

  it.skipIf(!HAVE_XMLLINT)('the edited output validates against the base', async () => {
    const { base, ir } = await imported();
    setParagraphText(tableOf(ir).rows[2].cells[1].blocks[0] as IRParagraph, 'B3 EDITED');
    const { bytes } = await spliceDocx(ir, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
  });
});
