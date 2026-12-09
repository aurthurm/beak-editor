/**
 * Passthrough relationships and parts, end to end: a chart in a Word file keeps its chart part,
 * its workbook and its relationship ids through import, IR, editor blocks and export. A generic
 * package invariant is checked on every export, including the corpus.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { exportDocxWithReport } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument } from '@amusendame/beakblock-ir';
import { migrateDocument } from '@amusendame/beakblock-schema';

import { corpus, cloneBlocks } from './corpus';

const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CHART_TYPE = `${REL_BASE}/chart`;
const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const WORKBOOK = strToU8('fake workbook bytes');
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** A Word file whose body holds one chart, referenced as `rId9`. */
function chartDocx(): Uint8Array {
  const body =
    '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
    '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>' +
    '<w:p><w:r><w:t>After the chart</w:t></w:r></w:p>';
  const ns =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    `xmlns:r="${REL_BASE}"`;
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${CHART_CONTENT_TYPE}"/>` +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(`${HEADER}<w:document ${ns}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${REL_NS}">${rel('rId9', CHART_TYPE, 'charts/chart1.xml')}</Relationships>`,
    ),
    'word/charts/chart1.xml': strToU8(
      `${HEADER}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL_BASE}"><c:externalData r:id="rId1"/></c:chartSpace>`,
    ),
    'word/charts/_rels/chart1.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${REL_NS}">${rel('rId1', `${REL_BASE}/package`, '../embeddings/Microsoft_Excel_Worksheet.xlsx')}</Relationships>`,
    ),
    'word/embeddings/Microsoft_Excel_Worksheet.xlsx': WORKBOOK,
  });
}

/** Resolves a relationship target against the directory of its source part. */
function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const segments = baseDir.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (part === '..') segments.pop();
    else if (part !== '.' && part !== '') segments.push(part);
  }
  return segments.join('/');
}

/**
 * Package invariant: every `r:*` attribute of every XML part resolves to an Id in that part's
 * `.rels`, every internal relationship target exists, and every part has a content type.
 * Returns one message per violation.
 */
function packageProblems(files: Record<string, Uint8Array>): string[] {
  const problems: string[] = [];
  const types = new DOMParser().parseFromString(strFromU8(files['[Content_Types].xml']), 'application/xml');
  const overrides = new Set(Array.from(types.getElementsByTagName('Override')).map((el) => el.getAttribute('PartName')));
  const defaults = new Set(Array.from(types.getElementsByTagName('Default')).map((el) => el.getAttribute('Extension')));

  for (const name of Object.keys(files)) {
    if (name === '[Content_Types].xml') continue;
    const extension = name.slice(name.lastIndexOf('.') + 1);
    if (!overrides.has(`/${name}`) && !defaults.has(extension)) problems.push(`${name} has no content type`);
  }

  for (const name of Object.keys(files)) {
    if (!name.endsWith('.xml')) continue;
    const slash = name.lastIndexOf('/');
    const dir = slash >= 0 ? name.slice(0, slash) : '';
    const file = name.slice(slash + 1);
    const relsName = dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`;
    const relIds = new Set<string>();
    if (files[relsName]) {
      const doc = new DOMParser().parseFromString(strFromU8(files[relsName]), 'application/xml');
      for (const rel of Array.from(doc.getElementsByTagName('Relationship'))) relIds.add(rel.getAttribute('Id') ?? '');
    }
    for (const match of strFromU8(files[name]).matchAll(/\br:([A-Za-z]+)="([^"]*)"/g)) {
      if (!relIds.has(match[2])) problems.push(`${name} r:${match[1]}="${match[2]}" has no relationship in ${relsName}`);
    }
  }

  for (const name of Object.keys(files)) {
    if (!name.endsWith('.rels')) continue;
    const relsDir = name.slice(0, name.lastIndexOf('/'));
    const baseDir = relsDir === '_rels' ? '' : relsDir.replace(/\/_rels$/, '');
    const doc = new DOMParser().parseFromString(strFromU8(files[name]), 'application/xml');
    for (const rel of Array.from(doc.getElementsByTagName('Relationship'))) {
      if (rel.getAttribute('TargetMode') === 'External') continue;
      const target = resolveTarget(baseDir, rel.getAttribute('Target') ?? '');
      if (!files[target]) problems.push(`${name} targets missing part ${target}`);
    }
  }
  return problems;
}

async function exportIR(ir: ReturnType<typeof documentToIR>) {
  return exportDocxWithReport(ir);
}

describe('passthrough parts: the invariant itself', () => {
  it('flags a dangling r:id, a missing target and an untyped part', () => {
    const files = {
      '[Content_Types].xml': strToU8(
        `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
      ),
      'word/document.xml': strToU8(`${HEADER}<w:document xmlns:w="x" xmlns:r="${REL_BASE}"><c:chart r:id="rId9"/></w:document>`),
      'word/_rels/document.xml.rels': strToU8(
        `${HEADER}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${CHART_TYPE}" Target="charts/gone.xml"/></Relationships>`,
      ),
      'word/extra.bin': WORKBOOK,
    };
    const problems = packageProblems(files);
    expect(problems).toContain('word/document.xml r:id="rId9" has no relationship in word/_rels/document.xml.rels');
    expect(problems).toContain('word/_rels/document.xml.rels targets missing part word/charts/gone.xml');
    expect(problems).toContain('word/extra.bin has no content type');
  });
});

describe('passthrough parts: chart survives import, editor blocks and export', () => {
  it('imports the chart, writes its part and workbook, and passes the package invariant', async () => {
    const { ir, losses } = await importDocx(chartDocx());
    expect(losses.map((loss) => loss.code)).toContain('chart-passthrough');

    const { bytes, report } = await exportIR(ir);
    const files = unzipSync(bytes);
    expect(packageProblems(files)).toEqual([]);
    expect(files['word/charts/chart1.xml']).toBeDefined();
    expect(strFromU8(files['word/embeddings/Microsoft_Excel_Worksheet.xlsx'])).toBe('fake workbook bytes');
    expect(report.losses.map((loss) => loss.code)).not.toContain('passthrough-dangling-reference');
  });

  it('keeps the chart through irToDocument and documentToIR before export', async () => {
    const { ir } = await importDocx(chartDocx());
    const editorDoc = irToDocument(ir);
    const roundTripped = documentToIR(editorDoc);
    const { bytes } = await exportIR(roundTripped);
    const files = unzipSync(bytes);
    expect(packageProblems(files)).toEqual([]);
    expect(files['word/charts/chart1.xml']).toBeDefined();
    expect(strFromU8(files['word/embeddings/Microsoft_Excel_Worksheet.xlsx'])).toBe('fake workbook bytes');
  });
});

describe('passthrough parts: package invariant over the corpus', () => {
  for (const entry of corpus) {
    it(`${entry.id} export has no dangling relationships, missing targets or untyped parts`, async () => {
      const ir = documentToIR(migrateDocument(cloneBlocks(entry.blocks)));
      const { bytes } = await exportIR(ir);
      expect(packageProblems(unzipSync(bytes))).toEqual([]);
    });
  }
});
