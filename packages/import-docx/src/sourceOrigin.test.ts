/**
 * Source origin captured on imported paragraphs: the raw `w:pPr`, the parsed props, the body index,
 * and the character range and raw `w:rPr` of each run. Also the unmodelled-property losses.
 */
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import type { IRParagraph } from '@amusendame/beakblock-ir';

import { importDocx } from './importDocx';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function makeDocx(body: string): Uint8Array {
  return zipSync({
    'word/document.xml': strToU8(`${HEADER}<w:document ${NS}><w:body>${body}</w:body></w:document>`),
  });
}

async function paragraphsOf(body: string): Promise<IRParagraph[]> {
  const { ir } = await importDocx(makeDocx(body));
  return ir.sections[0].body.filter((b): b is IRParagraph => b.type === 'paragraph');
}

describe('importDocx: source origin of paragraphs', () => {
  it('keeps the raw pPr, the parsed props, and the body index', async () => {
    const [first, second] = await paragraphsOf(
      '<w:p><w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr><w:r><w:t>One</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Two</w:t></w:r></w:p>',
    );
    const origin = first.source?.ooxml;
    expect(origin?.part).toBe('word/document.xml');
    expect(origin?.index).toBe(0);
    expect(origin?.pPr).toBe('<w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr>');
    expect(origin?.paraProps).toEqual({ keepNext: true, align: 'center' });
    expect(second.source?.ooxml?.index).toBe(1);
    expect(second.source?.ooxml?.pPr).toBeUndefined();
  });

  it('records each run with its character range and raw rPr', async () => {
    const [p] = await paragraphsOf(
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:u w:val="double"/></w:rPr><w:t>Ab</w:t></w:r>' +
        '<w:r><w:t xml:space="preserve"> cd</w:t></w:r></w:p>',
    );
    const runs = p.source?.ooxml?.runs ?? [];
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ start: 0, end: 2, text: 'Ab', props: { font: 'Calibri', underline: true } });
    expect(runs[0].rPr).toBe('<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:u w:val="double"/></w:rPr>');
    expect(runs[1]).toMatchObject({ start: 2, end: 5, props: {} });
    expect(runs[1].rPr).toBeUndefined();
  });

  it('counts a line break as one character, the same way the exporter does', async () => {
    const [p] = await paragraphsOf(
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r><w:r><w:br/></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>B</w:t></w:r></w:p>',
    );
    const runs = p.source?.ooxml?.runs ?? [];
    expect(runs.map((r) => [r.start, r.end])).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it('gives a run without a raw rPr no rPr field', async () => {
    const [p] = await paragraphsOf('<w:p><w:r><w:t>plain</w:t></w:r></w:p>');
    expect(p.source?.ooxml?.runs).toEqual([{ version: 2, start: 0, end: 5, props: {}, text: 'plain' }]);
  });
});

describe('importDocx: unmodelled property losses', () => {
  it('reports unmodelled run and paragraph children once each, listing distinct names', async () => {
    const { losses } = await importDocx(
      makeDocx(
        '<w:p><w:pPr><w:suppressAutoHyphens/><w:rPr><w:b/></w:rPr></w:pPr>' +
          '<w:r><w:rPr><w:emboss/><w:u w:val="double"/></w:rPr><w:t>a</w:t></w:r>' +
          '<w:r><w:rPr><w:emboss/><w:lang w:val="en-GB"/></w:rPr><w:t>b</w:t></w:r></w:p>',
      ),
    );
    const run = losses.filter((loss) => loss.code === 'run-property-unmodelled');
    const para = losses.filter((loss) => loss.code === 'paragraph-property-unmodelled');
    expect(run).toHaveLength(1);
    expect(run[0].severity).toBe('info');
    expect(run[0].message).toContain('emboss, u, lang');
    expect(para).toHaveLength(1);
    expect(para[0].message).toContain('suppressAutoHyphens, rPr');
  });

  it('flags partly modelled attributes: non-single underline, differing eastAsia, theme colour', async () => {
    const { losses } = await importDocx(
      makeDocx(
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/></w:rPr><w:t>a</w:t></w:r></w:p>' +
          '<w:p><w:r><w:rPr><w:color w:val="FF0000" w:themeColor="accent1"/></w:rPr><w:t>b</w:t></w:r></w:p>',
      ),
    );
    const run = losses.find((loss) => loss.code === 'run-property-unmodelled');
    expect(run?.message).toContain('rFonts');
    expect(run?.message).toContain('color');
  });

  it('reports nothing for fully modelled properties', async () => {
    const { losses } = await importDocx(
      makeDocx('<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t>a</w:t></w:r></w:p>'),
    );
    expect(losses.filter((loss) => loss.code.endsWith('property-unmodelled'))).toEqual([]);
  });
});
