/**
 * Unit tests for splice export helpers: body tokenizer, numbering plan, relationship ids, unchanged checks
 * and section summaries.
 */
import { describe, expect, it } from 'vitest';

import { blockSignature, paragraphStructureSignature } from '@amusendame/beakblock-ir';
import type { IRBlock, IROoxmlOrigin, IRParagraph, IRSection, IRTable } from '@amusendame/beakblock-ir';

import { createFontResolver } from './formatting';
import { Rels } from './parts';
import { elementSpans, runPropsChanged } from './sourceMerge';
import { baseSectionSummary, blockUnchanged, paragraphUnchanged, planNumbering, sectionSummary } from './splice';
import type { RunProps } from './types';

const fonts = createFontResolver();

describe('elementSpans', () => {
  it('returns byte ranges and the gap before each child, honouring nesting and self-closing tags', () => {
    const xml = '<w:body>\n  <w:p><w:r><w:t>a</w:t></w:r></w:p>\n  <w:p/>\n<w:sectPr/></w:body>';
    const start = xml.indexOf('>') + 1;
    const end = xml.indexOf('</w:body>');
    const spans = elementSpans(xml, start, end);
    expect(spans?.map((s) => s.name)).toEqual(['w:p', 'w:p', 'w:sectPr']);
    expect(xml.slice(spans![0].start, spans![0].end)).toBe('<w:p><w:r><w:t>a</w:t></w:r></w:p>');
    expect(spans![0].gap).toBe('\n  ');
    expect(spans![1].gap).toBe('\n  ');
  });

  it('skips comments between elements and keeps them in the gap', () => {
    const xml = '<w:body><!-- keep --><w:p/></w:body>';
    const spans = elementSpans(xml, xml.indexOf('>') + 1, xml.indexOf('</w:body>'));
    expect(spans?.[0].gap).toBe('<!-- keep -->');
  });

  it('does not treat a ">" inside a quoted attribute as the end of a tag', () => {
    const xml = '<w:body><w:p w:x="a>b"><w:t>x</w:t></w:p></w:body>';
    const spans = elementSpans(xml, xml.indexOf('>') + 1, xml.indexOf('</w:body>'));
    expect(spans?.[0].xml ?? xml.slice(spans![0].start, spans![0].end)).toBe('<w:p w:x="a>b"><w:t>x</w:t></w:p>');
  });

  it('refuses CDATA, stray text and mismatched close tags', () => {
    expect(elementSpans('<w:body><![CDATA[x]]></w:body>', 9, 26)).toBeNull();
    expect(elementSpans('<w:body>text<w:p/></w:body>', 9, 20)).toBeNull();
    expect(elementSpans('<w:body><w:p><w:r></w:p></w:body>', 9, 29)).toBeNull();
  });
});

describe('planNumbering', () => {
  const base = [
    '<?xml version="1.0"?>',
    '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>',
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
    '</w:numbering>',
  ].join('');

  const definitions = (abstractKeys: string[], instanceKeys: Array<[string, string]>) => ({
    abstract: Object.fromEntries(
      abstractKeys.map((key) => [key, { id: key, multiLevelType: 'singleLevel', levels: [{ level: 0, format: 'bullet', text: '•', start: 1 }] }]),
    ),
    instances: Object.fromEntries(instanceKeys.map(([key, abstractId]) => [key, { abstractId, overrides: {} }])),
  });

  it('keeps ids the base already defines', () => {
    const plan = planNumbering(definitions(['0'], [['1', '0']]) as never, base, fonts);
    expect(plan.maps.instance.get('1')).toBe(1);
    expect(plan.maps.abstract.get('0')).toBe(0);
    expect(plan.updated).toBeUndefined();
  });

  it('appends a new instance above the base maximum and a new abstract before the first w:num', () => {
    const plan = planNumbering(definitions(['0', 'new'], [['1', '0'], ['9', 'new']]) as never, base, fonts);
    expect(plan.maps.abstract.get('new')).toBe(1);
    expect(plan.maps.instance.get('9')).toBe(2);
    const updated = plan.updated ?? '';
    expect(updated.indexOf('w:abstractNumId="1"')).toBeLessThan(updated.indexOf('<w:num w:numId="1"'));
    expect(updated).toContain('<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>');
    expect(updated.endsWith('</w:numbering>')).toBe(true);
  });

  it('writes a complete numbering part when the base has none', () => {
    const plan = planNumbering(definitions(['0'], [['1', '0']]) as never, undefined, fonts);
    expect(plan.created).toContain('<w:numbering');
    expect(plan.created).toContain('<w:num w:numId="1">');
  });
});

describe('relationship ids', () => {
  it('starts at the requested id and keeps repeated targets on one id', () => {
    const rels = new Rels(12);
    expect(rels.add('hyperlink', 'https://example.test', true)).toBe('rId12');
    expect(rels.add('image', 'media/image1.png')).toBe('rId13');
    expect(rels.add('hyperlink', 'https://example.test', true)).toBe('rId12');
    expect(rels.inner()).toContain('Id="rId13"');
  });
});

function paragraph(text: string, props: RunProps, origin: IROoxmlOrigin, extra: IRParagraph['runs'] = []): IRParagraph {
  return {
    type: 'paragraph',
    props: {},
    runs: [{ type: 'run', text, props }, ...extra],
    source: { blockType: 'paragraph', blockId: 'p', ooxml: origin },
  };
}

function originFor(text: string, props: RunProps): IROoxmlOrigin {
  return {
    part: 'word/document.xml',
    index: 0,
    packageHash: 'h',
    text,
    runs: [{ start: 0, end: text.length, text, rPr: '<w:rPr><w:b/></w:rPr>', props }],
    signature: paragraphStructureSignature([{ type: 'run', text, props }]),
  };
}

describe('paragraphUnchanged', () => {
  it('is true for the paragraph as imported', () => {
    const origin = originFor('Hello', { bold: true } as RunProps);
    expect(paragraphUnchanged(paragraph('Hello', { bold: true } as RunProps, origin), origin)).toBe(true);
  });

  it('is false after a text edit, a run prop edit or an added hyperlink', () => {
    const origin = originFor('Hello', { bold: true } as RunProps);
    expect(paragraphUnchanged(paragraph('Hello!', { bold: true } as RunProps, origin), origin)).toBe(false);
    expect(paragraphUnchanged(paragraph('Hello', { bold: false } as RunProps, origin), origin)).toBe(false);
    const linked: IRParagraph = paragraph('Hello', { bold: true } as RunProps, origin);
    (linked.runs[0] as { link?: unknown }).link = { href: 'https://example.test' };
    expect(paragraphUnchanged(linked, origin)).toBe(false);
  });

  it('treats a cleared font or highlight as an edit, and an unchanged one as no edit', () => {
    const origin = originFor('Hi', { bold: true, font: 'Arial', highlight: 'yellow' } as RunProps);
    // Version 2 origins model font and highlight, so a missing value there is a clear.
    origin.runs![0].version = 2;
    expect(runPropsChanged(origin.runs![0], { bold: true, font: 'Arial', highlight: 'yellow' } as RunProps)).toBe(false);
    expect(runPropsChanged(origin.runs![0], { bold: true } as RunProps)).toBe(true);
    expect(paragraphUnchanged(paragraph('Hi', { bold: true } as RunProps, origin), origin)).toBe(false);
  });
});

describe('blockUnchanged and blockSignature', () => {
  const table = (cellText: string): IRTable => ({
    type: 'table',
    props: { styleId: 'TableGrid' },
    grid: [4000],
    rows: [
      {
        props: {},
        cells: [
          {
            props: { gridSpan: 1 },
            blocks: [{ type: 'paragraph', props: {}, runs: [{ type: 'run', text: cellText, props: {} }] }],
          },
        ],
      },
    ],
  });

  it('compares a table with the signature recorded at import, ignoring provenance', () => {
    const imported = table('A');
    const origin: IROoxmlOrigin = { part: 'word/document.xml', index: 2, packageHash: 'h', signature: blockSignature(imported) };
    imported.source = { blockType: 'table', blockId: 't1', ooxml: origin };
    const copy = JSON.parse(JSON.stringify(imported)) as IRBlock;
    expect(blockUnchanged(copy, origin)).toBe(true);
    expect(blockUnchanged(table('B'), origin)).toBe(false);
  });

  it('uses the image hash for images and the XML for passthroughs', () => {
    const image: IRBlock = { type: 'image', src: 'data:image/png;base64,AAAA', widthPt: 10 };
    const origin: IROoxmlOrigin = { part: 'word/document.xml', packageHash: 'h', signature: blockSignature(image) };
    expect(blockUnchanged(image, origin)).toBe(true);
    expect(blockUnchanged({ ...image, widthPt: 20 }, origin)).toBe(false);
    const passthrough: IRBlock = { type: 'passthrough', xml: '<w:sdt/>' };
    expect(blockUnchanged(passthrough, { part: 'word/document.xml', signature: blockSignature(passthrough) })).toBe(true);
  });
});

describe('section summaries', () => {
  const margins = { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 };
  const section: IRSection = {
    id: 's',
    pageSetup: { size: { widthTwips: 11906, heightTwips: 16838 }, orientation: 'portrait', margins },
    body: [],
  };
  const sectPr =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

  it('reads the base section into the same summary as the IR section', () => {
    expect(baseSectionSummary(sectPr)).toBe(sectionSummary(section));
  });

  it('differs when the page size changes', () => {
    const landscape: IRSection = { ...section, pageSetup: { ...section.pageSetup, orientation: 'landscape' } };
    expect(sectionSummary(landscape)).not.toBe(baseSectionSummary(sectPr));
  });

  it('ignores header and footer content, which is spliced part by part', () => {
    const withHeader: IRSection = {
      ...section,
      headers: { default: [{ type: 'paragraph', props: {}, runs: [{ type: 'run', text: 'Header', props: {} }] }] },
    };
    expect(sectionSummary(withHeader)).toBe(sectionSummary(section));
  });
});
