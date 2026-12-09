/**
 * Splice export of property elements and of header and footer references.
 *
 * - A changed table, row or cell merges its `w:tblPr`, `w:trPr` or `w:tcPr` with the base: children the IR
 *   describes and changed are rewritten, and every other child keeps its base bytes.
 * - A content control writes a changed alias, tag or lock, and keeps the rest of its `w:sdtPr`.
 * - A section that no longer has a header or footer drops its reference, and the part goes when nothing else
 *   references it. Where an earlier section supplies one that Word would inherit, an empty part is written.
 *
 * Every output stays schema valid against the base, and parts the edit does not touch keep their bytes.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import {
  documentToIR,
  irToDocument,
  type IRBlock,
  type IRDocument,
  type IRSdt,
  type IRTable,
} from '@amusendame/beakblock-ir';

import { validateDocx, xmllintVersion } from '../../../tools/ooxml-validate/validate-docx-lib.mjs';

const HAVE_XMLLINT = xmllintVersion() !== null;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WORD_ROOT = `xmlns:w="${W_NS}" xmlns:r="${REL_BASE}"`;
const MARGINS = '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

const CELL_MAR = '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>';
const TBL_PR = `<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/>${CELL_MAR}<w:tblLook w:val="04A0"/></w:tblPr>`;
const TR_PR = '<w:trPr><w:cantSplit/><w:trHeight w:val="400" w:hRule="atLeast"/><w:jc w:val="center"/></w:trPr>';
const cell = (text: string, tcPr: string) => `<w:tc>${tcPr}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const TABLE =
  `<w:tbl>${TBL_PR}<w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>` +
  `<w:tr>${TR_PR}${cell('A1', '<w:tcPr><w:tcW w:w="2500" w:type="dxa"/><w:noWrap/><w:vAlign w:val="center"/></w:tcPr>')}${cell('B1', '<w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>')}</w:tr>` +
  `<w:tr>${cell('A2', '<w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>')}${cell('B2', '<w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>')}</w:tr>` +
  '</w:tbl>';
const SDT_PR = '<w:sdtPr><w:alias w:val="Clauses"/><w:tag w:val="clauses"/><w:id w:val="42"/><w:lock w:val="sdtLocked"/></w:sdtPr>';
const SDT =
  `<w:sdt>${SDT_PR}<w:sdtContent><w:p><w:r><w:t>Clause one</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Clause two</w:t></w:r></w:p></w:sdtContent></w:sdt>';
const BODY =
  '<w:p><w:r><w:t>Intro</w:t></w:r></w:p>' +
  TABLE +
  SDT +
  '<w:p><w:r><w:t>Closing</w:t></w:r></w:p>' +
  `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>${MARGINS}</w:sectPr>`;

function tableBaseDocx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/styles" Target="styles.xml"/></Relationships>`,
    ),
    'word/styles.xml': strToU8(
      `${HEADER}<w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
        '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>',
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document ${WORD_ROOT}><w:body>${BODY}</w:body></w:document>`),
  });
}

const HEADER_ONE = `${HEADER}<w:hdr ${WORD_ROOT}><w:p><w:r><w:t>Header one</w:t></w:r></w:p></w:hdr>`;
const FOOTER_ONE = `${HEADER}<w:ftr ${WORD_ROOT}><w:p><w:r><w:t>Footer one</w:t></w:r></w:p></w:ftr>`;
const HEADER_TWO = `${HEADER}<w:hdr ${WORD_ROOT}><w:p><w:r><w:t>Header two</w:t></w:r></w:p></w:hdr>`;
const SECT_ONE =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/>' +
  `<w:pgSz w:w="11906" w:h="16838"/>${MARGINS}</w:sectPr>`;
const SECT_TWO = `<w:sectPr><w:headerReference w:type="default" r:id="rId5"/><w:pgSz w:w="11906" w:h="16838"/>${MARGINS}</w:sectPr>`;

function sectionsBaseDocx(): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL_BASE}/${type}" Target="${target}"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
        '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}">` +
        rel('rId1', 'styles', 'styles.xml') +
        rel('rId3', 'header', 'header1.xml') +
        rel('rId4', 'footer', 'footer1.xml') +
        rel('rId5', 'header', 'header2.xml') +
        '</Relationships>',
    ),
    'word/styles.xml': strToU8(`${HEADER}<w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`),
    'word/document.xml': strToU8(
      `${HEADER}<w:document ${WORD_ROOT}><w:body>` +
        `<w:p><w:r><w:t>Section one text</w:t></w:r></w:p><w:p><w:pPr>${SECT_ONE}</w:pPr><w:r><w:t>End of section one</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>Section two text</w:t></w:r></w:p>${SECT_TWO}</w:body></w:document>`,
    ),
    'word/header1.xml': strToU8(HEADER_ONE),
    'word/footer1.xml': strToU8(FOOTER_ONE),
    'word/header2.xml': strToU8(HEADER_TWO),
  });
}

function part(bytes: Uint8Array, name: string): string {
  return strFromU8(unzipSync(bytes)[name]);
}

/** Every package part other than the ones named is byte-identical to the base. */
function changedParts(base: Uint8Array, out: Uint8Array): string[] {
  const before = unzipSync(base);
  const after = unzipSync(out);
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((name) => {
    const a = before[name];
    const b = after[name];
    if (!a || !b) return true;
    return strFromU8(a) !== strFromU8(b);
  }).sort();
}

async function imported(base: Uint8Array) {
  const { ir } = await importDocx(base);
  return documentToIR(irToDocument(ir));
}

function bodyBlock<T extends IRBlock['type']>(ir: IRDocument, type: T): Extract<IRBlock, { type: T }> {
  const block = ir.sections[0].body.find((candidate): candidate is Extract<IRBlock, { type: T }> => candidate.type === type);
  if (!block) throw new Error(`no ${type} block`);
  return block;
}

describe('splice export: table, row and cell properties', () => {
  it('merges a changed table width into w:tblPr and keeps the other children byte for byte', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    bodyBlock(ir, 'table').props.widthValue = 6000;
    const { bytes } = await spliceDocx(ir, base);
    const after = part(bytes, 'word/document.xml');

    expect(after).toContain(
      `<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>${CELL_MAR}<w:tblLook w:val="04A0"/></w:tblPr>`,
    );
    expect(after).not.toContain('w:w="5000"');
    expect(changedParts(base, bytes)).toEqual(['word/document.xml']);
  });

  it('merges a cell whose span changed: gridSpan is written, vAlign and noWrap keep their bytes', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    const table = bodyBlock(ir, 'table') as IRTable;
    table.rows[0].cells[0].props.gridSpan = 2;
    table.rows[0].cells.splice(1, 1);
    const { bytes } = await spliceDocx(ir, base);
    const after = part(bytes, 'word/document.xml');

    expect(after).toContain('<w:gridSpan w:val="2"/><w:noWrap/><w:vAlign w:val="center"/></w:tcPr>');
    expect(after).not.toContain('<w:t>B1</w:t>');
    expect(after).toContain('<w:t>A2</w:t>');
    // The row keeps its w:trPr bytes: the editor does not model row properties, so an edit cannot reach them.
    expect(after).toContain(TR_PR);
    expect(changedParts(base, bytes)).toEqual(['word/document.xml']);
  });

  it.skipIf(!HAVE_XMLLINT)('the merged table output validates against the base', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    bodyBlock(ir, 'table').props.widthValue = 6000;
    const table = bodyBlock(ir, 'table') as IRTable;
    table.rows[0].cells[0].props.gridSpan = 2;
    table.rows[0].cells.splice(1, 1);
    const { bytes } = await spliceDocx(ir, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
  });
});

describe('splice export: content control properties', () => {
  it('keeps the base w:sdtPr bytes when the content control is unchanged', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    const { bytes } = await spliceDocx(ir, base);
    expect(part(bytes, 'word/document.xml')).toContain(SDT);
  });

  it('writes a changed alias and lock and keeps w:id and w:tag', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    const sdt = bodyBlock(ir, 'sdt') as IRSdt;
    sdt.alias = 'Schedule';
    sdt.lock = 'contentLocked';
    const { bytes } = await spliceDocx(ir, base);
    const after = part(bytes, 'word/document.xml');

    expect(after).toContain(
      '<w:sdtPr><w:alias w:val="Schedule"/><w:tag w:val="clauses"/><w:id w:val="42"/><w:lock w:val="contentLocked"/></w:sdtPr>',
    );
    expect(after).toContain('<w:t>Clause two</w:t>');
    expect(changedParts(base, bytes)).toEqual(['word/document.xml']);
  });

  it('removes the base lock when the content control has none', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    const sdt = bodyBlock(ir, 'sdt') as IRSdt;
    sdt.lock = null;
    const { bytes } = await spliceDocx(ir, base);
    expect(part(bytes, 'word/document.xml')).toContain(
      '<w:sdtPr><w:alias w:val="Clauses"/><w:tag w:val="clauses"/><w:id w:val="42"/></w:sdtPr>',
    );
  });

  it.skipIf(!HAVE_XMLLINT)('the edited content control validates against the base', async () => {
    const base = tableBaseDocx();
    const ir = await imported(base);
    const sdt = bodyBlock(ir, 'sdt') as IRSdt;
    sdt.alias = 'Schedule';
    const { bytes } = await spliceDocx(ir, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
  });
});

describe('splice export: removing a header or footer', () => {
  it('drops the references and the parts of a section that no longer has them', async () => {
    const base = sectionsBaseDocx();
    const ir = await imported(base);
    ir.sections[0].headers = {};
    ir.sections[0].footers = {};
    const { bytes } = await spliceDocx(ir, base);

    const files = unzipSync(bytes);
    expect(files['word/header1.xml']).toBeUndefined();
    expect(files['word/footer1.xml']).toBeUndefined();
    expect(files['word/_rels/header1.xml.rels']).toBeUndefined();
    const rels = part(bytes, 'word/_rels/document.xml.rels');
    expect(rels).not.toContain('Id="rId3"');
    expect(rels).not.toContain('Id="rId4"');
    expect(rels).toContain('Id="rId5"');
    const types = part(bytes, '[Content_Types].xml');
    expect(types).not.toContain('/word/header1.xml');
    expect(types).not.toContain('/word/footer1.xml');
    expect(types).toContain('/word/header2.xml');

    const doc = part(bytes, 'word/document.xml');
    expect(doc).not.toContain('r:id="rId3"');
    expect(doc).not.toContain('r:id="rId4"');
    expect(doc).toContain('r:id="rId5"');
    expect(files['word/header2.xml']).toBeDefined();
    // Section two inherits footer one in the base, so it gets its own copy of that footer before footer one is removed.
    expect(part(bytes, 'word/footer2.xml')).toContain('Footer one');
    expect(part(bytes, 'word/document.xml')).toContain('footerReference');
    expect(changedParts(base, bytes)).toEqual([
      '[Content_Types].xml',
      'word/_rels/document.xml.rels',
      'word/document.xml',
      'word/footer1.xml',
      'word/footer2.xml',
      'word/header1.xml',
    ]);
  });

  it('keeps an empty part when the previous section supplies the header Word would otherwise inherit', async () => {
    const base = sectionsBaseDocx();
    const ir = await imported(base);
    ir.sections[1].headers = {};
    const { bytes } = await spliceDocx(ir, base);

    const doc = part(bytes, 'word/document.xml');
    expect(doc).toContain('r:id="rId5"');
    expect(part(bytes, 'word/header2.xml')).not.toContain('Header two');
    expect(part(bytes, 'word/header1.xml')).toContain('Header one');
  });

  it.skipIf(!HAVE_XMLLINT)('a section without its header or footer validates against the base', async () => {
    const base = sectionsBaseDocx();
    const ir = await imported(base);
    ir.sections[0].headers = {};
    ir.sections[0].footers = {};
    const { bytes } = await spliceDocx(ir, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
  });
});
