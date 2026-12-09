/**
 * DOCX source fidelity, end to end: properties the editor does not model survive
 * importDocx -> irToDocument -> documentToIR -> exportDocxWithReport, and an edit changes only the
 * property it touches. The fixtures are built in-test with fflate.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { exportDocxWithReport } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument, type IRDocument, type IRParagraph, type IRInline } from '@amusendame/beakblock-ir';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NUMBERING_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';

const SECT_PR = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

/** The defect from the source-fidelity brief: a run with East Asian font, double underline and theme colour. */
const DEFECT_RUN =
  '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:u w:val="double"/><w:color w:val="FF0000" w:themeColor="accent1"/></w:rPr><w:t>Defect</w:t></w:r>';
const DEFECT_PARA =
  '<w:p><w:pPr><w:keepNext/><w:suppressAutoHyphens/><w:widowControl/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' +
  DEFECT_RUN +
  '</w:p>';

function makeDocx(body: string, numbering = false): Uint8Array {
  const files: Record<string, string> = {
    'word/document.xml': `${HEADER}<w:document ${NS}><w:body>${body}</w:body></w:document>`,
    'word/_rels/document.xml.rels': `${HEADER}<Relationships xmlns="${REL_NS}">${
      numbering ? `<Relationship Id="rId1" Type="${NUMBERING_TYPE}" Target="numbering.xml"/>` : ''
    }</Relationships>`,
  };
  if (numbering) {
    files['word/numbering.xml'] =
      `${HEADER}<w:numbering ${NS}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
      '<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  }
  const entries: Record<string, Uint8Array> = {};
  for (const [name, xml] of Object.entries(files)) entries[name] = strToU8(xml);
  return zipSync(entries);
}

/** Runs the whole pipeline on a DOCX and returns the IR as it enters export, plus the exported document XML. */
async function roundTrip(bytes: Uint8Array, edit?: (ir: IRDocument) => void) {
  const { ir } = await importDocx(bytes);
  const reloaded = documentToIR(irToDocument(ir));
  if (edit) edit(reloaded);
  const { bytes: out, report } = await exportDocxWithReport(reloaded);
  const xml = strFromU8(unzipSync(out)['word/document.xml']);
  return { ir: reloaded, xml, report };
}

function firstParagraph(ir: IRDocument): IRParagraph {
  const block = ir.sections[0].body.find((b): b is IRParagraph => b.type === 'paragraph');
  if (!block) throw new Error('no paragraph');
  return block;
}

function runNamed(p: IRParagraph, text: string): Extract<IRInline, { type: 'run' }> {
  const run = p.runs.find((r): r is Extract<IRInline, { type: 'run' }> => r.type === 'run' && r.text === text);
  if (!run) throw new Error(`no run ${text}`);
  return run;
}

/** The `w:rPr` element that directly precedes the text `text` in the document XML. */
function rPrBefore(xml: string, text: string): string {
  const at = xml.indexOf(`>${text}</w:t>`);
  if (at < 0) throw new Error(`text ${text} not found`);
  const start = xml.lastIndexOf('<w:rPr>', at);
  const end = xml.indexOf('</w:rPr>', start) + '</w:rPr>'.length;
  return xml.slice(start, end);
}

describe('DOCX source fidelity: unmodelled properties survive a round trip', () => {
  it('keeps double underline, East Asian font, theme colour, and paragraph flags', async () => {
    const { xml, report } = await roundTrip(makeDocx(DEFECT_PARA));

    const rPr = rPrBefore(xml, 'Defect');
    expect(rPr).toContain('<w:u w:val="double"/>');
    expect(rPr).toContain('w:eastAsia="SimSun"');
    expect(rPr).toContain('w:themeColor="accent1"');
    expect(rPr).toContain('w:ascii="Calibri"');

    const pPr = xml.slice(xml.indexOf('<w:pPr>'), xml.indexOf('</w:pPr>') + '</w:pPr>'.length);
    expect(pPr).toContain('<w:keepNext/>');
    expect(pPr).toContain('<w:suppressAutoHyphens/>');
    expect(pPr).toContain('<w:widowControl/>');
    expect(pPr).toContain('<w:tab w:val="left" w:pos="720"/>');
    // Schema order (CT_PPrBase): keepNext, widowControl, tabs, suppressAutoHyphens.
    expect(pPr.indexOf('<w:keepNext/>')).toBeLessThan(pPr.indexOf('<w:widowControl/>'));
    expect(pPr.indexOf('<w:widowControl/>')).toBeLessThan(pPr.indexOf('<w:tabs>'));
    expect(pPr.indexOf('<w:tabs>')).toBeLessThan(pPr.indexOf('<w:suppressAutoHyphens/>'));

    // The loss is reported (info), so the import of unmodelled properties is no longer silent.
    const { losses } = await importDocx(makeDocx(DEFECT_PARA));
    expect(losses.map((loss) => loss.code)).toEqual(expect.arrayContaining(['run-property-unmodelled', 'paragraph-property-unmodelled']));
    expect(losses.find((loss) => loss.code === 'paragraph-property-unmodelled')?.message).toContain('suppressAutoHyphens');
    expect(report.losses.filter((loss) => loss.code === 'run-property-dropped')).toEqual([]);
  });

  it('adds only w:b when a preserved run is made bold', async () => {
    const { xml } = await roundTrip(makeDocx(DEFECT_PARA), (ir) => {
      runNamed(firstParagraph(ir), 'Defect').props.bold = true;
    });
    const rPr = rPrBefore(xml, 'Defect');
    expect(rPr).toContain('<w:b/>');
    // Everything else is byte-identical to the source markup, in schema order (b comes before color and u).
    expect(rPr).toBe(
      '<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:b/><w:color w:val="FF0000" w:themeColor="accent1"/><w:u w:val="double"/></w:rPr>',
    );
    expect(xml).toContain('<w:keepNext/><w:widowControl/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:suppressAutoHyphens/>');
  });

  it('keeps the original rFonts attributes it does not change when the font changes', async () => {
    const { xml } = await roundTrip(makeDocx(DEFECT_PARA), (ir) => {
      runNamed(firstParagraph(ir), 'Defect').props.font = 'Arial';
    });
    const rPr = rPrBefore(xml, 'Defect');
    expect(rPr).toContain('w:ascii="Arial"');
    expect(rPr).toContain('w:hAnsi="Arial"');
    expect(rPr).toContain('w:eastAsia="SimSun"');
    expect(rPr).toContain('<w:u w:val="double"/>');
  });

  it('splits a merged run so that each part keeps its own original markup', async () => {
    const straddling =
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:u w:val="double"/></w:rPr><w:t>AB</w:t></w:r>' +
      '<w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:emboss/></w:rPr><w:t>CD</w:t></w:r></w:p>';
    const { ir, report, xml } = await roundTrip(makeDocx(straddling), (doc) => {
      // Merge the two imported runs into one IR run by giving both the same props; their origins still differ.
      const p = firstParagraph(doc);
      const [first, second] = p.runs as Array<Extract<IRInline, { type: 'run' }>>;
      first.text = `${first.text}${second.text}`;
      p.runs = [first];
    });
    expect(ir.sections[0].body.length).toBeGreaterThan(0);
    expect(report.losses.filter((loss) => loss.code === 'run-property-dropped')).toEqual([]);
    expect(rPrBefore(xml, 'AB')).toContain('<w:u w:val="double"/>');
    expect(rPrBefore(xml, 'CD')).toContain('<w:emboss/>');
  });

  it('keeps the original markup of runs around a deleted character (text is aligned, not matched by offset)', async () => {
    const twoRuns =
      '<w:p><w:r><w:rPr><w:emboss/></w:rPr><w:t>AB</w:t></w:r>' +
      '<w:r><w:rPr><w:lang w:val="en-GB"/></w:rPr><w:t>CD</w:t></w:r></w:p>';
    const { xml, report } = await roundTrip(makeDocx(twoRuns), (ir) => {
      // Delete the first character: the prefix and suffix still align, so each run keeps its own origin.
      const p = firstParagraph(ir);
      const first = p.runs[0] as Extract<IRInline, { type: 'run' }>;
      first.text = first.text.slice(1);
    });
    const dropped = report.losses.filter((loss) => loss.code === 'run-property-dropped');
    expect(dropped).toEqual([]);
    expect(xml).toContain('<w:lang w:val="en-GB"/>');
    expect(xml).toContain('<w:emboss/>');
  });

  it('keeps numbering and a section break correct next to a preserved paragraph', async () => {
    const body =
      '<w:p><w:pPr><w:pStyle w:val="Normal"/><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
      '<w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>Listed</w:t></w:r></w:p>' +
      `<w:p><w:pPr><w:keepNext/>${SECT_PR}</w:pPr><w:r><w:t>End of section</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>Second section</w:t></w:r></w:p>` +
      SECT_PR;
    const { xml, ir } = await roundTrip(makeDocx(body, true));

    expect(ir.sections.length).toBe(2);
    expect(xml.match(/<w:sectPr>/g)).toHaveLength(2);
    expect(xml).toMatch(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
    expect(rPrBefore(xml, 'Listed')).toContain('<w:u w:val="double"/>');
    // The section properties sit last in their paragraph's pPr (sectPr follows keepNext).
    const sectionPPr = xml.slice(xml.indexOf('<w:keepNext/><w:sectPr>'));
    expect(sectionPPr.startsWith('<w:keepNext/><w:sectPr>')).toBe(true);
  });
});
