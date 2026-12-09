/**
 * Passthrough relationships and parts: a chart keeps the relationships and package parts its
 * fragment needs, and a missing target is reported as a loss.
 */

import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { documentToIR, irToDocument, type IRPassthrough } from '@amusendame/beakblock-ir';

import { importDocx } from './importDocx';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CHART_TYPE = `${REL_BASE}/chart`;
const PACKAGE_TYPE = `${REL_BASE}/package`;
const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const XLSX_BYTES = strToU8('fake workbook bytes');

type RelEntry = [id: string, type: string, target: string, external?: boolean];

function rels(entries: RelEntry[]): string {
  const items = entries
    .map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`)
    .join('');
  return `${HEADER}<Relationships xmlns="${REL_NS}">${items}</Relationships>`;
}

/** A chart drawing that references `rId9`, which the caller defines (or not). */
function chartParagraph(relId = 'rId9'): string {
  return (
    '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="1270000"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
    `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${relId}"/>` +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
  );
}

function docxWith(body: string, extra: Record<string, Uint8Array | string>, documentRels: RelEntry[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${CHART_CONTENT_TYPE}"/>` +
        '</Types>',
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(rels(documentRels)),
  };
  for (const [path, value] of Object.entries(extra)) files[path] = typeof value === 'string' ? strToU8(value) : value;
  return zipSync(files);
}

/** A package where the chart's own part refers to an embedded workbook through its `.rels`. */
function chartPackage(extra: Record<string, Uint8Array | string> = {}, documentRels: RelEntry[] = [['rId9', CHART_TYPE, 'charts/chart1.xml']]): Uint8Array {
  return docxWith(
    chartParagraph(),
    {
      'word/charts/chart1.xml': `${HEADER}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL_BASE}"><c:externalData r:id="rId1"/></c:chartSpace>`,
      'word/charts/_rels/chart1.xml.rels': rels([['rId1', PACKAGE_TYPE, '../embeddings/Microsoft_Excel_Worksheet.xlsx']]),
      'word/embeddings/Microsoft_Excel_Worksheet.xlsx': XLSX_BYTES,
      ...extra,
    },
    documentRels,
  );
}

function firstPassthrough(ir: { sections: Array<{ body: unknown[] }> }): IRPassthrough {
  const block = ir.sections[0].body[0] as IRPassthrough;
  expect(block.type).toBe('passthrough');
  return block;
}

describe('importDocx: passthrough relationships and parts', () => {
  it('collects the chart relationship, the chart part and its nested workbook', async () => {
    const { ir, losses } = await importDocx(chartPackage());
    const block = firstPassthrough(ir);

    expect(losses.map((loss) => loss.code)).toEqual(['chart-passthrough']);
    expect(block.rels).toEqual([{ id: 'rId9', type: CHART_TYPE, target: 'word/charts/chart1.xml', part: 'word/charts/chart1.xml' }]);
    expect(block.parts?.map((part) => part.path)).toEqual(['word/charts/chart1.xml', 'word/embeddings/Microsoft_Excel_Worksheet.xlsx']);

    const [chart, workbook] = block.parts ?? [];
    expect(chart.contentType).toBe(CHART_CONTENT_TYPE);
    expect(chart.rels).toEqual([{ id: 'rId1', type: PACKAGE_TYPE, target: 'word/embeddings/Microsoft_Excel_Worksheet.xlsx' }]);
    expect(workbook.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(Buffer.from(workbook.data, 'base64').equals(Buffer.from(XLSX_BYTES))).toBe(true);
  });

  it('carries rels and parts in the block props so they survive irToDocument and documentToIR', async () => {
    const { ir } = await importDocx(chartPackage());
    const document = irToDocument(ir);
    const props = document.sections[0].blocks[0].props;
    expect(props.rels).toEqual(firstPassthrough(ir).rels);
    expect(props.parts).toEqual(firstPassthrough(ir).parts);

    const back = firstPassthrough(documentToIR(document));
    expect(back.rels).toEqual(firstPassthrough(ir).rels);
    expect(back.parts).toEqual(firstPassthrough(ir).parts);
  });

  it('keeps external relationships as rels without parts', async () => {
    const pkg = docxWith(chartParagraph(), {}, [['rId9', CHART_TYPE, 'https://example.com/chart', true]]);
    const { ir, losses } = await importDocx(pkg);
    const block = firstPassthrough(ir);
    expect(block.rels).toEqual([{ id: 'rId9', type: CHART_TYPE, target: 'https://example.com/chart', targetMode: 'External' }]);
    expect(block.parts).toBeUndefined();
    expect(losses.map((loss) => loss.code)).not.toContain('passthrough-part-missing');
  });

  it('terminates when a part refers back to itself', async () => {
    const pkg = chartPackage({
      'word/charts/_rels/chart1.xml.rels': rels([
        ['rId1', PACKAGE_TYPE, '../embeddings/Microsoft_Excel_Worksheet.xlsx'],
        ['rId2', CHART_TYPE, '../charts/chart1.xml'],
      ]),
    });
    const { ir } = await importDocx(pkg);
    const block = firstPassthrough(ir);
    expect(block.parts?.map((part) => part.path)).toEqual(['word/charts/chart1.xml', 'word/embeddings/Microsoft_Excel_Worksheet.xlsx']);
    expect(block.parts?.[0].rels?.map((rel) => rel.target)).toEqual(['word/embeddings/Microsoft_Excel_Worksheet.xlsx', 'word/charts/chart1.xml']);
  });

  it('reports passthrough-part-missing when the chart part is absent', async () => {
    const pkg = docxWith(chartParagraph(), {}, [['rId9', CHART_TYPE, 'charts/missing.xml']]);
    const { ir, losses } = await importDocx(pkg);
    const block = firstPassthrough(ir);
    const missing = losses.filter((loss) => loss.code === 'passthrough-part-missing');
    expect(missing).toHaveLength(1);
    expect(missing[0].message).toContain('word/charts/missing.xml');
    expect(block.rels).toBeUndefined();
    expect(block.parts).toBeUndefined();
  });

  it('reports passthrough-part-missing when the referenced relationship is not defined', async () => {
    const pkg = docxWith(chartParagraph('rId42'), {}, []);
    const { ir, losses } = await importDocx(pkg);
    const missing = losses.filter((loss) => loss.code === 'passthrough-part-missing');
    expect(missing).toHaveLength(1);
    expect(missing[0].message).toContain('rId42');
    expect(firstPassthrough(ir).rels).toBeUndefined();
  });

  it('reports a nested part that is missing and drops that relationship', async () => {
    const pkg = chartPackage({ 'word/charts/_rels/chart1.xml.rels': rels([['rId1', PACKAGE_TYPE, '../embeddings/gone.xlsx']]) });
    const { ir, losses } = await importDocx(pkg);
    expect(losses.some((loss) => loss.code === 'passthrough-part-missing')).toBe(true);
    const block = firstPassthrough(ir);
    expect(block.parts?.map((part) => part.path)).toEqual(['word/charts/chart1.xml']);
    expect(block.parts?.[0].rels).toBeUndefined();
  });

  it('leaves passthroughs without relationship references unchanged', async () => {
    const pkg = docxWith('<w:unknownThing><w:t>kept</w:t></w:unknownThing>', {}, []);
    const { ir } = await importDocx(pkg);
    const block = firstPassthrough(ir);
    expect(block.rels).toBeUndefined();
    expect(block.parts).toBeUndefined();
    expect(block.source?.props).toEqual({ xml: block.xml, preview: block.preview });
  });
});
