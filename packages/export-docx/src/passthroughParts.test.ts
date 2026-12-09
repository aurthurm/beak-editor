/**
 * Passthrough relationships and parts on export: copied parts get content types and rels, relationship
 * ids are rewritten for the current part, and references without definitions are reported.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { documentToIR } from '@amusendame/beakblock-ir';
import type { IRDocument } from '@amusendame/beakblock-ir';
import { blocksToDocument } from '@amusendame/beakblock-schema';

import { exportDocxWithReport } from './index';

const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CHART_TYPE = `${REL_BASE}/chart`;
const PACKAGE_TYPE = `${REL_BASE}/package`;
const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const WORKBOOK = Buffer.from('fake workbook bytes').toString('base64');

const CHART_XML =
  '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
  `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/>` +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';

function chartBlock(xml = CHART_XML, extra: Record<string, unknown> = {}) {
  return {
    id: 'pt1',
    type: 'ooxmlPassthrough',
    props: {
      xml,
      preview: 'Chart',
      rels: [{ id: 'rId9', type: CHART_TYPE, target: 'word/charts/chart1.xml', part: 'word/charts/chart1.xml' }],
      parts: [
        {
          path: 'word/charts/chart1.xml',
          contentType: CHART_CONTENT_TYPE,
          data: Buffer.from('<chart/>').toString('base64'),
          rels: [{ id: 'rId1', type: PACKAGE_TYPE, target: 'word/embeddings/Microsoft_Excel_Worksheet.xlsx' }],
        },
        { path: 'word/embeddings/Microsoft_Excel_Worksheet.xlsx', contentType: XLSX_TYPE, data: WORKBOOK },
      ],
      ...extra,
    },
  };
}

async function exportBlocks(blocks: unknown[]) {
  const ir: IRDocument = documentToIR(blocksToDocument(blocks as Parameters<typeof blocksToDocument>[0]));
  const result = await exportDocxWithReport(ir);
  return { ...result, files: unzipSync(result.bytes) };
}

function relsOf(xml: string): Array<{ Id: string; Type: string; Target: string; TargetMode?: string }> {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('Relationship')).map((el) => ({
    Id: el.getAttribute('Id') ?? '',
    Type: el.getAttribute('Type') ?? '',
    Target: el.getAttribute('Target') ?? '',
    ...(el.getAttribute('TargetMode') ? { TargetMode: el.getAttribute('TargetMode') ?? undefined } : {}),
  }));
}

describe('export: passthrough relationships and parts', () => {
  it('writes the chart and its workbook, with content types, rels and fresh relationship ids', async () => {
    const { files, report } = await exportBlocks([chartBlock()]);

    expect(files['word/charts/chart1.xml']).toBeDefined();
    expect(Buffer.from(files['word/embeddings/Microsoft_Excel_Worksheet.xlsx']).toString()).toBe('fake workbook bytes');

    const types = strFromU8(files['[Content_Types].xml']);
    expect(types).toContain(`PartName="/word/charts/chart1.xml" ContentType="${CHART_CONTENT_TYPE}"`);
    expect(types).toContain(`PartName="/word/embeddings/Microsoft_Excel_Worksheet.xlsx" ContentType="${XLSX_TYPE}"`);

    const nested = relsOf(strFromU8(files['word/charts/_rels/chart1.xml.rels']));
    expect(nested).toEqual([{ Id: 'rId1', Type: PACKAGE_TYPE, Target: '../embeddings/Microsoft_Excel_Worksheet.xlsx' }]);

    const documentRels = relsOf(strFromU8(files['word/_rels/document.xml.rels']));
    const chartRel = documentRels.find((rel) => rel.Type === CHART_TYPE);
    expect(chartRel?.Target).toBe('charts/chart1.xml');

    const documentXml = strFromU8(files['word/document.xml']);
    expect(documentXml).toContain(`r:id="${chartRel?.Id}"`);
    expect(documentXml).not.toContain('r:id="rId9"');
    expect(report.losses.map((loss) => loss.code)).not.toContain('passthrough-dangling-reference');
  });

  it('is byte-identical across runs', async () => {
    const blocks = [chartBlock()];
    const first = await exportBlocks(blocks);
    const second = await exportBlocks(blocks);
    expect(Buffer.from(first.bytes).equals(Buffer.from(second.bytes))).toBe(true);
    expect(first.report).toStrictEqual(second.report);
  });

  it('renames a part whose path is already taken by another copy', async () => {
    const other = chartBlock(CHART_XML.replace('rId9', 'rId3'), {
      rels: [{ id: 'rId3', type: CHART_TYPE, target: 'word/charts/chart1.xml', part: 'word/charts/chart1.xml' }],
      parts: [{ path: 'word/charts/chart1.xml', contentType: CHART_CONTENT_TYPE, data: Buffer.from('<other/>').toString('base64') }],
    });
    const { files } = await exportBlocks([chartBlock(), { ...other, id: 'pt2' }]);
    expect(strFromU8(files['word/charts/chart1.xml'])).toBe('<chart/>');
    expect(strFromU8(files['word/charts/chart1_2.xml'])).toBe('<other/>');
  });

  it('keeps external relationships as external targets', async () => {
    const block = chartBlock(CHART_XML, {
      rels: [{ id: 'rId9', type: CHART_TYPE, target: 'https://example.com/chart', targetMode: 'External' }],
      parts: [],
    });
    const { files, report } = await exportBlocks([block]);
    const documentRels = relsOf(strFromU8(files['word/_rels/document.xml.rels']));
    expect(documentRels.find((rel) => rel.Type === CHART_TYPE)).toMatchObject({
      Target: 'https://example.com/chart',
      TargetMode: 'External',
    });
    expect(report.losses.map((loss) => loss.code)).not.toContain('passthrough-dangling-reference');
  });

  it('reports passthrough-dangling-reference for an id with no rels and keeps the XML', async () => {
    const { files, report } = await exportBlocks([chartBlock(CHART_XML, { rels: undefined, parts: undefined })]);
    const loss = report.losses.find((item) => item.code === 'passthrough-dangling-reference');
    expect(loss).toMatchObject({ blockId: 'pt1' });
    expect(strFromU8(files['word/document.xml'])).toContain('r:id="rId9"');
    expect(files['word/charts/chart1.xml']).toBeUndefined();
  });

  it('reports passthrough-dangling-reference when the referenced part is not in the block', async () => {
    const block = chartBlock(CHART_XML, { parts: [] });
    const { report } = await exportBlocks([block]);
    expect(report.losses.filter((loss) => loss.code === 'passthrough-dangling-reference')).toHaveLength(1);
  });
});
