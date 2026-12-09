/**
 * Splice export of headers, footers and sections: every section is spliced, a changed header is spliced
 * paragraph by paragraph (formatting included), unchanged parts keep their bytes, and each section keeps its
 * own `w:sectPr` byte for byte unless its section properties changed.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument, type IRDocument, type IRParagraph } from '@amusendame/beakblock-ir';

import { validateDocx, xmllintVersion } from '../../../tools/ooxml-validate/validate-docx-lib.mjs';

const HAVE_XMLLINT = xmllintVersion() !== null;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WORD_ROOT = `xmlns:w="${W_NS}" xmlns:r="${REL_BASE}"`;

const MARGINS = '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const SECT_ONE =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/><w:footerReference w:type="default" r:id="rId4"/>' +
  `<w:pgSz w:w="11906" w:h="16838"/>${MARGINS}</w:sectPr>`;
const SECT_TWO =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId5"/>' +
  `<w:pgSz w:w="11906" w:h="16838"/>${MARGINS}</w:sectPr>`;
const BODY =
  '<w:p><w:r><w:t>Section one text</w:t></w:r></w:p>' +
  `<w:p><w:pPr>${SECT_ONE}</w:pPr><w:r><w:t>End of section one</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>Section two text</w:t></w:r></w:p>' +
  SECT_TWO;

const HEADER_ONE =
  `${HEADER}<w:hdr ${WORD_ROOT}>` +
  '<w:p><w:r><w:t>Header A</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Header B</w:t></w:r></w:p></w:hdr>';
const FOOTER_ONE = `${HEADER}<w:ftr ${WORD_ROOT}><w:p><w:r><w:t>Footer one</w:t></w:r></w:p></w:ftr>`;
const HEADER_TWO = `${HEADER}<w:hdr ${WORD_ROOT}><w:p><w:r><w:t>Header C</w:t></w:r></w:p></w:hdr>`;

function baseDocx(): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL_BASE}/${type}" Target="${target}"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document ${WORD_ROOT}><w:body>${BODY}</w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}">` +
        rel('rId1', 'styles', 'styles.xml') +
        rel('rId3', 'header', 'header1.xml') +
        rel('rId4', 'footer', 'footer1.xml') +
        rel('rId5', 'header', 'header2.xml') +
        '</Relationships>',
    ),
    'word/styles.xml': strToU8(
      `${HEADER}<w:styles xmlns:w="${W_NS}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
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
  const a = unzipSync(base);
  const b = unzipSync(out);
  return Object.keys(a).filter((name) => !b[name] || strFromU8(a[name]) !== strFromU8(b[name]));
}

async function imported(): Promise<{ base: Uint8Array; ir: IRDocument }> {
  const base = baseDocx();
  const { ir } = await importDocx(base);
  return { base, ir: documentToIR(irToDocument(ir)) };
}

function paragraphNamed(blocks: IRDocument['sections'][number]['body'], text: string): IRParagraph {
  const found = blocks.find((block): block is IRParagraph => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === text));
  if (!found) throw new Error(`no paragraph ${text}`);
  return found;
}

describe('splice export: headers, footers and sections', () => {
  it('returns the base package when the headers, footers and sections are unchanged', async () => {
    const { base, ir } = await imported();
    expect(ir.sections).toHaveLength(2);
    const { bytes, summary } = await spliceDocx(ir, base);
    expect(Buffer.from(bytes).equals(Buffer.from(base))).toBe(true);
    expect(summary).toMatchObject({ regenerated: 0, inserted: 0, deleted: 0 });
  });

  it('splices a formatting-only change in a header and keeps the other parts byte for byte', async () => {
    const { base, ir } = await imported();
    const headerB = paragraphNamed(ir.sections[0].headers!.default!, 'Header B');
    (headerB.runs[0] as { props: Record<string, unknown> }).props.bold = true;
    const { bytes, report } = await spliceDocx(ir, base);

    expect(changedParts(base, bytes)).toEqual(['word/header1.xml']);
    const header = part(bytes, 'word/header1.xml');
    // The unchanged paragraph keeps its bytes; the formatted one is written again with the bold property.
    expect(header).toContain('<w:p><w:r><w:t>Header A</w:t></w:r></w:p>');
    expect(header).toContain('<w:b/>');
    expect(report.losses.filter((loss) => loss.code === 'splice-section-regenerated')).toEqual([]);
  });

  it('keeps the header and footer of a section whose text is unchanged even when another section changes', async () => {
    const { base, ir } = await imported();
    paragraphNamed(ir.sections[1].body, 'Section two text').runs[0] = { type: 'run', text: 'Section two EDITED', props: {} };
    const { bytes, summary } = await spliceDocx(ir, base);

    expect(changedParts(base, bytes)).toEqual(['word/document.xml']);
    expect(part(bytes, 'word/header1.xml')).toBe(part(base, 'word/header1.xml'));
    expect(part(bytes, 'word/footer1.xml')).toBe(part(base, 'word/footer1.xml'));
    expect(part(bytes, 'word/header2.xml')).toBe(part(base, 'word/header2.xml'));
    expect(summary.regenerated).toBe(1);
  });

  it('keeps each non-final section properties byte for byte when a later section changes', async () => {
    const { base, ir } = await imported();
    paragraphNamed(ir.sections[1].body, 'Section two text').runs[0] = { type: 'run', text: 'Section two EDITED', props: {} };
    const { bytes } = await spliceDocx(ir, base);
    const out = part(bytes, 'word/document.xml');
    expect(out).toContain(SECT_ONE);
    expect(out).toContain(SECT_TWO);
    expect(out.match(/<w:sectPr>/g)).toHaveLength(2);
  });

  it('writes a changed section properties element and keeps its header references', async () => {
    const { base, ir } = await imported();
    ir.sections[0].pageSetup.orientation = 'landscape';
    ir.sections[0].pageSetup.size = { widthTwips: 16838, heightTwips: 11906 };
    const { bytes, report } = await spliceDocx(ir, base);
    const out = part(bytes, 'word/document.xml');
    expect(out).not.toContain(SECT_ONE);
    expect(out).toContain('<w:headerReference w:type="default" r:id="rId3"/>');
    expect(out).toContain('<w:footerReference w:type="default" r:id="rId4"/>');
    expect(out).toContain('w:orient="landscape"');
    expect(part(bytes, 'word/header1.xml')).toBe(part(base, 'word/header1.xml'));
    expect(report.losses.map((loss) => loss.code)).toContain('splice-section-regenerated');
  });

  it.skipIf(!HAVE_XMLLINT)('a header edit validates against the base', async () => {
    const { base, ir } = await imported();
    (paragraphNamed(ir.sections[0].headers!.default!, 'Header B').runs[0] as { props: Record<string, unknown> }).props.bold = true;
    const { bytes } = await spliceDocx(ir, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
  });
});
