/**
 * Splice export on markup found in real Word and WPS documents (from a run over customer files): cells and
 * rows wrapped in content controls, row property exceptions (`w:tblPrEx`), an explicit "no numbering"
 * (`w:numId 0`), runs that differ only in props the model does not hold, hyperlinks split over several runs,
 * and images with a height. Unedited documents must come back byte for byte; edits must keep the rest.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { BeakBlockEditor, TextSelection, toggleHeaderRow, type Block } from '@amusendame/beakblock-core';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocxToDocument, ooxmlPassthroughExtension } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument, type IRDocument, type IRParagraph, type IRTable } from '@amusendame/beakblock-ir';
import { documentToBlocks, type BeakDocument } from '@amusendame/beakblock-schema';

const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const sdtCell = (text: string) =>
  `<w:sdt><w:sdtPr><w:alias w:val="Choice"/><w:tag w:val="choice"/></w:sdtPr><w:sdtContent>${cell(text)}</w:sdtContent></w:sdt>`;
const EX = '<w:tblPrEx><w:tblBorders><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPrEx>';
const TABLE =
  '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>' +
  `<w:tr>${EX}<w:trPr><w:trHeight w:val="400"/></w:trPr>${cell('Name')}${sdtCell('Yes')}</w:tr>` +
  `<w:tr>${EX}${cell('Lab')}${cell('Harare')}</w:tr>` +
  `<w:sdt><w:sdtPr><w:tag w:val="repeat"/></w:sdtPr><w:sdtContent><w:tr>${cell('R1')}${cell('V1')}</w:tr><w:tr>${cell('R2')}${cell('V2')}</w:tr></w:sdtContent></w:sdt>` +
  '</w:tbl>';
const BODY = [
  '<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>Not numbered</w:t></w:r></w:p>',
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Bold </w:t></w:r><w:r><w:rPr><w:rFonts w:hint="default"/><w:b/><w:lang w:val="en-US"/></w:rPr><w:t>words</w:t></w:r><w:r><w:t xml:space="preserve"> and a long tail sentence.</w:t></w:r></w:p>',
  '<w:p><w:hyperlink w:anchor="_Toc1"><w:r><w:t xml:space="preserve">Section one</w:t></w:r><w:r><w:rPr><w:webHidden/></w:rPr><w:tab/></w:r><w:r><w:rPr><w:webHidden/></w:rPr><w:t>3</w:t></w:r></w:hyperlink></w:p>',
  TABLE,
  '<w:p><w:r><w:t>Closing</w:t></w:r></w:p>',
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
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
        '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style></w:styles>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document xmlns:w="${W_NS}" xmlns:r="${REL_BASE}"><w:body>${BODY}</w:body></w:document>`),
  });
}

const documentXml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']);

/** Loads the document into a real editor and reads it back, as the demo's "save into original" does. */
async function throughEditor(base: Uint8Array): Promise<{ ir: IRDocument; doc: BeakDocument; editor: BeakBlockEditor }> {
  const { ir } = await importDocxToDocument(base);
  const doc = irToDocument(ir);
  const element = window.document.createElement('div');
  window.document.body.appendChild(element);
  const editor = new BeakBlockEditor({ element, injectStyles: false, mode: 'office', initialContent: documentToBlocks(doc), extensions: [ooxmlPassthroughExtension()] });
  return { ir, doc, editor };
}

const read = (doc: BeakDocument, blocks: Block[]) => documentToIR({ ...doc, sections: [{ ...doc.sections[0], blocks }] });
const tableOf = (ir: IRDocument) => ir.sections[0].body.find((block): block is IRTable => block.type === 'table')!;

describe('splice export: real-world markup', () => {
  it('imports cells and rows wrapped in content controls', async () => {
    const { ir } = await importDocxToDocument(baseDocx());
    const table = tableOf(ir);
    expect(table.rows).toHaveLength(4);
    const texts = table.rows.map((row) => row.cells.map((c) => (c.blocks[0] as IRParagraph).runs.map((r) => (r.type === 'run' ? r.text : '')).join('')));
    expect(texts).toEqual([['Name', 'Yes'], ['Lab', 'Harare'], ['R1', 'V1'], ['R2', 'V2']]);
  });

  it('gives back the same bytes after an editor round trip without edits', async () => {
    const base = baseDocx();
    const { doc, editor } = await throughEditor(base);
    const result = await spliceDocx(read(doc, editor.getDocument()), base);
    expect(result.summary).toMatchObject({ regenerated: 0, inserted: 0, deleted: 0 });
    expect(Buffer.from(result.bytes).equals(Buffer.from(base))).toBe(true);
    editor.destroy();
  });

  it('edits a cell inside a content control and keeps the control, the row exceptions and the other rows', async () => {
    const base = baseDocx();
    const { ir } = await importDocxToDocument(base);
    const table = tableOf(ir);
    (table.rows[0].cells[1].blocks[0] as IRParagraph).runs = [{ type: 'run', text: 'No', props: {} }];
    (table.rows[3].cells[1].blocks[0] as IRParagraph).runs = [{ type: 'run', text: 'V2 edited', props: {} }];
    const { bytes, summary } = await spliceDocx(ir, base);
    const xml = documentXml(bytes);
    expect(summary).toMatchObject({ regenerated: 1, inserted: 0, deleted: 0 });
    const before = documentXml(base);
    expect(xml).toContain('<w:sdtPr><w:alias w:val="Choice"/><w:tag w:val="choice"/></w:sdtPr><w:sdtContent><w:tc>');
    expect(xml).toMatch(/<w:t( xml:space="preserve")?>No<\/w:t>/);
    expect(xml).toContain(`<w:tr>${EX}<w:trPr><w:trHeight w:val="400"/></w:trPr>${cell('Name')}`);
    expect(xml).toContain(`<w:tr>${EX}${cell('Lab')}${cell('Harare')}</w:tr>`);
    // The repeating section keeps its control and its untouched row; the edited row is inside it.
    expect(xml).toContain(`<w:sdt><w:sdtPr><w:tag w:val="repeat"/></w:sdtPr><w:sdtContent><w:tr>${cell('R1')}${cell('V1')}</w:tr><w:tr>`);
    expect(xml).toContain('V2 edited');
    expect(xml.split('<w:sdt>').length).toBe(before.split('<w:sdt>').length);
    const again = await importDocxToDocument(bytes);
    expect(tableOf(again.ir).rows).toHaveLength(4);
  });

  it('keeps an explicit "no numbering" when the paragraph is edited', async () => {
    const base = baseDocx();
    const { doc, editor } = await throughEditor(base);
    editor.pm.dispatch(editor.pm.createTransaction().insertText('!', 1 + 'Not numbered'.length));
    const { bytes, summary } = await spliceDocx(read(doc, editor.getDocument()), base);
    expect(summary.regenerated).toBe(1);
    expect(documentXml(bytes)).toMatch(/<w:numPr>(<w:ilvl w:val="0"\/>)?<w:numId w:val="0"\/><\/w:numPr>[\s\S]*Not numbered!/);
    editor.destroy();
  });

  it('keeps the image height through the editor', async () => {
    const ir: IRDocument = documentToIR(irToDocument((await importDocxToDocument(baseDocx())).ir));
    ir.sections[0].body.unshift({ type: 'image', src: 'data:image/png;base64,iVBORw0KGgo=', widthPt: 200, heightPt: 50 });
    const back = documentToIR(irToDocument(ir));
    const image = back.sections[0].body[0];
    expect(image.type === 'image' && Math.round(image.heightPt ?? 0)).toBe(50);
  });

  it('keeps a floating picture anchored in its paragraph when the paragraph text is edited', async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const anchor =
      '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
      '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>5000000</wp:posOffset></wp:positionH>' +
      '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="900000" cy="900000"/>' +
      '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="7" name="Logo"/><wp:cNvGraphicFramePr/>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="7" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="900000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
      '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
    const files = unzipSync(baseDocx());
    const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml'])
        .replace('<w:document ', `<w:document xmlns:wp="${WP}" `)
        .replace('<w:body>', `<w:body><w:p>${anchor}<w:r><w:t>Report title</w:t></w:r></w:p>`),
    );
    files['word/_rels/document.xml.rels'] = strToU8(
      strFromU8(files['word/_rels/document.xml.rels']).replace('</Relationships>', `<Relationship Id="rId9" Type="${REL_BASE}/image" Target="media/logo.png"/></Relationships>`),
    );
    files['word/media/logo.png'] = png;
    files['[Content_Types].xml'] = strToU8(strFromU8(files['[Content_Types].xml']).replace('<Default Extension="xml"', '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"'));
    const base = zipSync(files);

    const { doc, editor } = await throughEditor(base);
    expect((await spliceDocx(read(doc, editor.getDocument()), base)).bytes).toEqual(base);
    editor.pm.dispatch(editor.pm.createTransaction().insertText(' (final)', 1 + 'Report title'.length));
    const { bytes, summary } = await spliceDocx(read(doc, editor.getDocument()), base);
    expect(summary).toMatchObject({ regenerated: 1, inserted: 0, deleted: 0 });
    const xml = documentXml(bytes);
    const first = xml.slice(xml.indexOf('<w:body>') + 8, xml.indexOf('</w:p>') + 6);
    expect(first).toContain(anchor);
    expect(first).toContain('Report title (final)');
    // The picture is not written a second time as an inline image.
    expect(xml.match(/<w:drawing/g)).toHaveLength(1);
    editor.destroy();
  });

  it('keeps row settings through the editor and merges a toggled header row into the original w:trPr', async () => {
    const files = unzipSync(baseDocx());
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']).replace(
        `<w:tr>${EX}${cell('Lab')}`,
        `<w:tr>${EX}<w:trPr><w:cantSplit/><w:trHeight w:val="600" w:hRule="exact"/><w:jc w:val="center"/></w:trPr>${cell('Lab')}`,
      ),
    );
    const base = zipSync(files);
    const { doc, editor } = await throughEditor(base);
    const rows: Array<Record<string, unknown>> = [];
    editor.pm.doc.descendants((node) => {
      if (node.type.name === 'tableRow') rows.push(node.attrs);
    });
    expect(rows[1]).toMatchObject({ cantSplit: true, heightTwips: 600 });
    expect((await spliceDocx(read(doc, editor.getDocument()), base)).bytes).toEqual(base);

    // Put the cursor in the "Lab" row and turn on "Repeat as header row".
    let at = -1;
    editor.pm.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.textContent === 'Lab') at = pos + 1;
      return at < 0;
    });
    editor.pm.dispatch(editor.pm.state.tr.setSelection(TextSelection.create(editor.pm.state.doc, at)));
    expect(toggleHeaderRow(editor.pm.state, (tr) => editor.pm.dispatch(tr))).toBe(true);
    const { bytes } = await spliceDocx(read(doc, editor.getDocument()), base);
    const xml = documentXml(bytes);
    // The exact height and the row alignment keep their bytes; only w:tblHeader is added.
    expect(xml).toContain(`<w:tr>${EX}<w:trPr><w:cantSplit/><w:trHeight w:val="600" w:hRule="exact"/><w:tblHeader/><w:jc w:val="center"/></w:trPr>${cell('Lab')}${cell('Harare')}</w:tr>`);
    editor.destroy();
  });
});
