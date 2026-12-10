/**
 * Tests for text alignment and for mapping edited runs back to the original run markup.
 */
import { describe, expect, it } from 'vitest';

import type { IRBlock, IRDocument, IROoxmlOrigin, IROoxmlRunOrigin } from '@amusendame/beakblock-ir';
import { irToDocumentXml } from './export';
import { alignText, originOffsetsOf } from './alignment';
import { createFontResolver } from './formatting';
import { stylesXml } from './parts';
import type { RunProps } from './types';

const BOLD = '<w:rPr><w:b/></w:rPr>';
const ITALIC_DOUBLE = '<w:rPr><w:i/><w:u w:val="double"/></w:rPr>';
const RED = '<w:rPr><w:color w:val="FF0000"/></w:rPr>';

function pieces(): IROoxmlRunOrigin[] {
  return [
    { start: 0, end: 5, text: 'Alpha', rPr: BOLD, props: { bold: true } as RunProps },
    { start: 5, end: 9, text: 'Beta', rPr: ITALIC_DOUBLE, props: { italic: true } as RunProps },
    { start: 9, end: 14, text: 'Gamma', rPr: RED, props: { color: 'FF0000' } as RunProps },
  ];
}

function document(runs: Array<{ text: string; props: RunProps }>): IRDocument {
  const origin: IROoxmlOrigin = {
    part: 'word/document.xml',
    index: 0,
    packageHash: 'hash',
    text: 'AlphaBetaGamma',
    runs: pieces(),
    claims: 1,
  };
  const block: IRBlock = {
    type: 'paragraph',
    props: {},
    runs: runs.map((run) => ({ type: 'run', text: run.text, props: run.props })),
    source: { blockType: 'paragraph', blockId: 'p1', ooxml: origin },
  };
  return {
    irVersion: 1,
    id: 'doc',
    properties: {},
    styles: { paragraph: {}, character: {}, table: {} },
    numbering: { abstract: {}, instances: {} },
    sections: [
      {
        id: 's1',
        pageSetup: {
          size: { widthTwips: 11906, heightTwips: 16838 },
          orientation: 'portrait',
          margins: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 },
        },
        body: [block],
      },
    ],
  } as unknown as IRDocument;
}

/** The `w:rPr` (or empty string) of each run in the paragraph, in order. */
function runRprs(xml: string): string[] {
  return [...xml.matchAll(/<w:r>(.*?)<\/w:r>/g)].map((match) => /<w:rPr>.*?<\/w:rPr>/.exec(match[1])?.[0] ?? '');
}

describe('alignText', () => {
  it('finds the common prefix and suffix of an edit in the middle', () => {
    expect(alignText('Hello world', 'Hello big world')).toEqual({ prefix: 6, suffix: 5, originalLength: 11, currentLength: 15 });
  });

  it('never lets the prefix and suffix overlap', () => {
    const align = alignText('aaa', 'aa');
    expect(align.prefix + align.suffix).toBeLessThanOrEqual(2);
  });

  it('maps unchanged characters and takes the preceding character for inserted ones', () => {
    const align = alignText('Hello world', 'Hello big world');
    expect(originOffsetsOf(align, 0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(originOffsetsOf(align, 6, 10)).toEqual([5, 5, 5, 5]);
    expect(originOffsetsOf(align, 10, 15)).toEqual([6, 7, 8, 9, 10]);
  });

  it('uses the first character for an edit at the start of the paragraph', () => {
    expect(originOffsetsOf(alignText('abc', 'Xabc'), 0, 1)).toEqual([0]);
  });
});

describe('run origins after text edits', () => {
  it('keeps the raw markup of the first and last runs when text is inserted in the middle run', () => {
    const xml = irToDocumentXml(
      document([
        { text: 'Alpha', props: { bold: true } as RunProps },
        { text: 'BXXeta', props: { italic: true } as RunProps },
        { text: 'Gamma', props: { color: 'FF0000' } as RunProps },
      ]),
    );
    expect(runRprs(xml)).toEqual([BOLD, ITALIC_DOUBLE, RED]);
    expect(xml).toContain('<w:t xml:space="preserve">BXXeta</w:t>');
  });

  it('gives text inserted at the end of a run the formatting of the run it was typed into', () => {
    const xml = irToDocumentXml(
      document([
        { text: 'Alpha', props: { bold: true } as RunProps },
        { text: 'Betaxx', props: { italic: true } as RunProps },
        { text: 'Gamma', props: { color: 'FF0000' } as RunProps },
      ]),
    );
    expect(runRprs(xml)).toEqual([BOLD, ITALIC_DOUBLE, RED]);
  });

  it('maps text deleted across two runs and keeps the surviving runs formatting', () => {
    // 'AlphaBetaGamma' minus 'aBe' is 'AlphtaGamma': 'Alph' (bold), 'ta' (italic, from Beta), 'Gamma' (red).
    const xml = irToDocumentXml(
      document([
        { text: 'Alph', props: { bold: true } as RunProps },
        { text: 'ta', props: { italic: true } as RunProps },
        { text: 'Gamma', props: { color: 'FF0000' } as RunProps },
      ]),
    );
    expect(runRprs(xml)).toEqual([BOLD, ITALIC_DOUBLE, RED]);
  });

  it('gives a replaced whole text the formatting of the first run', () => {
    const xml = irToDocumentXml(document([{ text: 'Replaced', props: { bold: true } as RunProps }]));
    expect(runRprs(xml)).toEqual([BOLD]);
    expect(xml).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Replaced</w:t>');
  });

  it('still writes the original markup of unchanged runs when the paragraph is unchanged', () => {
    const xml = irToDocumentXml(
      document([
        { text: 'Alpha', props: { bold: true } as RunProps },
        { text: 'Beta', props: { italic: true } as RunProps },
        { text: 'Gamma', props: { color: 'FF0000' } as RunProps },
      ]),
    );
    expect(runRprs(xml)).toEqual([BOLD, ITALIC_DOUBLE, RED]);
  });
});

describe('stylesXml default paragraph style', () => {
  it('marks the style sheet default, not a style named Normal, as the default', () => {
    const xml = stylesXml(
      {
        paragraph: {
          '1': { id: '1', name: 'Normal', basedOn: null, runProps: { sizePt: 12 } },
          Body: { id: 'Body', name: 'Body', basedOn: '1' },
        },
        character: {},
        table: {},
        defaultParagraph: '1',
      },
      createFontResolver(),
    );
    expect(xml).toContain('<w:style w:type="paragraph" w:default="1" w:styleId="1">');
    expect(xml).toContain('<w:style w:type="paragraph" w:styleId="Body">');
    expect(xml).toMatch(/<w:rPrDefault><w:rPr>.*<w:sz w:val="24"\/>/);
  });
});
