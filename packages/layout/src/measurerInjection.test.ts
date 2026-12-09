import { describe, expect, it } from 'vitest';

import { documentOf, fixedMeasurer, para, section } from './__fixtures__/builders';
import { layoutDocument } from './layout';
import { measureParagraph } from './paragraph';
import { renderPrintHTML } from './print';
import type { Measurer } from './types';
import { createHeuristicMeasurer } from './measure';

/** Same widths as the fixture, but every line is 33pt tall, so only heights differ. */
const tallLines: Measurer = {
  measureText: fixedMeasurer.measureText,
  lineHeightPt: () => 33,
};

describe('measurer injection', () => {
  const ir = documentOf([section('sec-1', [para('Short paragraph.'), para('Another one.')])]);
  const block = ir.sections[0].body[0];

  it('uses the injected measurer for every paragraph line height', () => {
    if (block.type !== 'paragraph') throw new Error('fixture');
    const heuristic = measureParagraph(block, ir, createHeuristicMeasurer(), 400);
    const injected = measureParagraph(block, ir, tallLines, 400);
    expect(injected.heights).toEqual([33]);
    expect(injected.heights).not.toEqual(heuristic.heights);
    expect(injected.linesHeightPt).toBe(33);
  });

  it('changes layout heights and page breaks when the measurer changes', () => {
    const body = Array.from({ length: 40 }, (_value, index) => para(`Paragraph ${index}`));
    const doc = documentOf([section('sec-1', body)]);
    const fixed = layoutDocument(doc, { measurer: fixedMeasurer, now: new Date(2026, 0, 1) });
    const tall = layoutDocument(doc, { measurer: tallLines, now: new Date(2026, 0, 1) });
    expect(tall.pageCount).toBeGreaterThan(fixed.pageCount);
  });

  it('uses the print measurer for the line height written into the HTML', () => {
    const html = renderPrintHTML(ir, undefined, { measurer: tallLines, now: new Date(2026, 0, 1) });
    expect(html).toMatch(/line-height:33(\.0+)?pt/);
    expect(html).not.toMatch(/line-height:12(\.0+)?pt/);
  });
});
