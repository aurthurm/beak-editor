/**
 * Unit tests for the source-fidelity merge: unchanged properties keep their original markup, edited
 * properties are replaced at their schema position, and malformed input falls back (null).
 */
import { describe, expect, it } from 'vitest';

import type { IROoxmlOrigin, IROoxmlRunOrigin } from '@amusendame/beakblock-ir';

import { createFontResolver } from './formatting';
import {
  mergeChildren,
  mergeParagraphProps,
  mergeRunProps,
  runPropsChanged,
  splitRoot,
  topLevelChildren,
  unexportedRunChildren,
} from './sourceMerge';
import type { ParaProps, RunProps } from './types';

const NO_EXTRA = { numPr: '', sectPr: '' };

function runOrigin(rPr: string | undefined, props: RunProps): IROoxmlRunOrigin {
  return { start: 0, end: 1, rPr, props };
}

describe('topLevelChildren and splitRoot', () => {
  it('splits siblings, honouring self-closing tags, nesting and quoted ">"', () => {
    const children = topLevelChildren('<w:b/><w:tabs><w:tab w:val="a>b"/></w:tabs><w:i w:val="0"/>');
    expect(children?.map((c) => c.name)).toEqual(['w:b', 'w:tabs', 'w:i']);
    expect(children?.[1].xml).toBe('<w:tabs><w:tab w:val="a>b"/></w:tabs>');
  });

  it('refuses comments, CDATA, unbalanced markup and stray text', () => {
    expect(topLevelChildren('<!-- x --><w:b/>')).toBeNull();
    expect(topLevelChildren('<w:b/>text')).toBeNull();
    expect(topLevelChildren('<w:tabs><w:tab/>')).toBeNull();
  });

  it('reads a root element and keeps its attributes', () => {
    expect(splitRoot('<w:rPr xmlns:w14="urn:x"><w:b/></w:rPr>', 'w:rPr')).toEqual({ attrs: ' xmlns:w14="urn:x"', inner: '<w:b/>' });
    expect(splitRoot('<w:rPr/>', 'w:rPr')).toEqual({ attrs: '', inner: '' });
    expect(splitRoot('<w:pPr><w:b/></w:rPr>', 'w:pPr')).toBeNull();
  });
});

describe('mergeChildren', () => {
  it('inserts a new element at its schema position and leaves the others byte-identical', () => {
    const merged = mergeChildren(['rStyle', 'rFonts', 'b', 'i', 'color', 'u'], '<w:rFonts w:ascii="A"/><w:color w:val="FF0000" w:themeColor="accent1"/><w:u w:val="double"/>', [
      { remove: ['b'], add: '<w:b/>' },
    ]);
    expect(merged).toBe('<w:rFonts w:ascii="A"/><w:b/><w:color w:val="FF0000" w:themeColor="accent1"/><w:u w:val="double"/>');
  });

  it('keeps out-of-order source children byte-identical when nothing changed', () => {
    const source = '<w:u w:val="single"/><w:color w:val="00FF00"/><w:b/>';
    expect(mergeChildren(['b', 'color', 'u'], source, [])).toBe(source);
  });

  it('sorts out-of-order source children into schema order once something is edited', () => {
    const merged = mergeChildren(['b', 'i', 'color', 'u'], '<w:u w:val="single"/><w:color w:val="00FF00"/><w:b/>', [
      { remove: ['i'], add: '<w:i/>' },
    ]);
    expect(merged).toBe('<w:b/><w:i/><w:color w:val="00FF00"/><w:u w:val="single"/>');
  });

  it('keeps extension children after the element before them', () => {
    const merged = mergeChildren(['b', 'i'], '<w:b/><w14:ligatures w14:val="standard"/><w:i/>', []);
    expect(merged).toBe('<w:b/><w14:ligatures w14:val="standard"/><w:i/>');
  });
});

describe('run keys missing from the styles (origin version)', () => {
  const rPr = '<w:rPr><w:highlight w:val="yellow"/><w:vertAlign w:val="superscript"/><w:rFonts w:ascii="Georgia"/></w:rPr>';
  const props = { font: 'Georgia', highlight: 'yellow', vertAlign: 'superscript' } as RunProps;
  const cleared = {} as RunProps;

  it('keeps font, highlight and vertAlign when the origin has no version (written before they were modelled)', () => {
    const origin = { ...runOrigin(rPr, props) };
    expect(mergeRunProps(origin, cleared, createFontResolver())).toBe(rPr);
    expect(runPropsChanged(origin, cleared)).toBe(false);
  });

  it('removes them when the origin is version 2 and the styles no longer hold them', () => {
    const origin = { ...runOrigin(rPr, props), version: 2 };
    expect(mergeRunProps(origin, cleared, createFontResolver())).toBe('');
    expect(runPropsChanged(origin, cleared)).toBe(true);
  });

  it('still rewrites a legacy origin when a value is changed rather than cleared', () => {
    const origin = runOrigin(rPr, props);
    const merged = mergeRunProps(origin, { ...props, highlight: 'green' }, createFontResolver());
    expect(merged).toContain('<w:highlight w:val="green"/>');
    expect(merged).toContain('<w:vertAlign w:val="superscript"/>');
  });

  it('keeps bold removal behaviour for every origin version', () => {
    const origin = runOrigin('<w:rPr><w:b/></w:rPr>', { bold: true });
    expect(mergeRunProps(origin, {}, createFontResolver())).toBe('');
  });
});

describe('mergeRunProps', () => {
  const rPr = '<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:u w:val="double"/><w:color w:val="FF0000" w:themeColor="accent1"/></w:rPr>';
  const base: RunProps = { font: 'Calibri', underline: true, color: '#FF0000' };

  it('returns the original markup byte-identical when nothing changed', () => {
    const ordered = '<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:color w:val="FF0000" w:themeColor="accent1"/><w:u w:val="double"/></w:rPr>';
    const merged = mergeRunProps(runOrigin(ordered, base), { ...base }, createFontResolver());
    expect(merged).toBe(ordered);
  });

  it('adds only w:b for a bold edit, in schema order', () => {
    const merged = mergeRunProps(runOrigin(rPr, base), { ...base, bold: true }, createFontResolver());
    expect(merged).toBe(
      '<w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/><w:b/><w:color w:val="FF0000" w:themeColor="accent1"/><w:u w:val="double"/></w:rPr>',
    );
  });

  it('keeps eastAsia and the theme colour when the font changes, and removes only the ascii and hAnsi names', () => {
    const merged = mergeRunProps(runOrigin(rPr, base), { ...base, font: 'Arial' }, createFontResolver());
    expect(merged).toContain('<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="SimSun"/>');
    expect(merged).toContain('w:themeColor="accent1"');
  });

  it('updates cs and eastAsia when they held the old font name', () => {
    const origin = runOrigin('<w:rPr><w:rFonts w:ascii="Calibri" w:cs="Calibri"/></w:rPr>', { font: 'Calibri' });
    const merged = mergeRunProps(origin, { font: 'Arial' }, createFontResolver());
    expect(merged).toBe('<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/></w:rPr>');
  });

  it('removes a theme font attribute that would override a changed font', () => {
    const origin = runOrigin('<w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:ascii="Calibri"/></w:rPr>', { font: 'Calibri' });
    const merged = mergeRunProps(origin, { font: 'Arial' }, createFontResolver());
    expect(merged).toBe('<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr>');
  });

  it('removes the element for a cleared colour and drops the rPr when it becomes empty', () => {
    const merged = mergeRunProps(runOrigin('<w:rPr><w:color w:val="FF0000"/></w:rPr>', { color: '#FF0000' }), {}, createFontResolver());
    expect(merged).toBe('');
  });

  it('removes a cleared font and highlight, and keeps them when only bold changes', () => {
    const origin = { ...runOrigin('<w:rPr><w:rFonts w:ascii="Calibri"/><w:highlight w:val="yellow"/></w:rPr>', {
      font: 'Calibri',
      highlight: 'yellow',
    }), version: 2 };
    expect(mergeRunProps(origin, { bold: true }, createFontResolver())).toBe('<w:rPr><w:b/></w:rPr>');
    expect(mergeRunProps(origin, { font: 'Calibri', highlight: 'yellow', bold: true }, createFontResolver())).toBe(
      '<w:rPr><w:rFonts w:ascii="Calibri"/><w:b/><w:highlight w:val="yellow"/></w:rPr>',
    );
  });

  it('writes a changed highlight as a named colour at its schema position', () => {
    const origin = runOrigin('<w:rPr><w:rFonts w:ascii="Calibri"/><w:highlight w:val="yellow"/></w:rPr>', {
      font: 'Calibri',
      highlight: 'yellow',
    });
    expect(mergeRunProps(origin, { font: 'Calibri', highlight: 'red' }, createFontResolver())).toBe(
      '<w:rPr><w:rFonts w:ascii="Calibri"/><w:highlight w:val="red"/></w:rPr>',
    );
  });

  it('writes a changed vertical alignment and removes it when cleared', () => {
    const origin = { ...runOrigin('<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>', { vertAlign: 'superscript' }), version: 2 };
    expect(mergeRunProps(origin, { vertAlign: 'subscript' }, createFontResolver())).toBe('<w:rPr><w:vertAlign w:val="subscript"/></w:rPr>');
    expect(mergeRunProps(origin, {}, createFontResolver())).toBe('');
  });

  it('returns null for a run without an original rPr', () => {
    expect(mergeRunProps(runOrigin(undefined, {}), { bold: true }, createFontResolver())).toBeNull();
  });
});

describe('mergeParagraphProps', () => {
  const pPr = '<w:pPr><w:keepNext/><w:widowControl/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:suppressAutoHyphens/></w:pPr>';
  const paraProps: ParaProps = { keepNext: true, widowControl: true, tabs: [{ posPt: 36, kind: 'left' }] };

  function origin(extra: Partial<IROoxmlOrigin> = {}): IROoxmlOrigin {
    return { part: 'word/document.xml', pPr, paraProps, ...extra };
  }

  it('returns the original pPr byte-identical when nothing changed', () => {
    expect(mergeParagraphProps(origin(), { ...paraProps }, NO_EXTRA)).toBe(pPr);
  });

  it('replaces only the edited alignment and keeps unmodelled children', () => {
    const merged = mergeParagraphProps(origin(), { ...paraProps, align: 'center' }, NO_EXTRA);
    expect(merged).toBe('<w:pPr><w:keepNext/><w:widowControl/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:suppressAutoHyphens/><w:jc w:val="center"/></w:pPr>');
  });

  it('writes numbering and section properties from the writer and strips the raw ones', () => {
    const raw = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr><w:keepNext/><w:sectPr><w:pgSz/></w:sectPr></w:pPr>';
    const merged = mergeParagraphProps(
      origin({ pPr: raw, paraProps: { keepNext: true } }),
      { keepNext: true },
      { numPr: '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', sectPr: '<w:sectPr><w:pgSz w:w="1"/></w:sectPr>' },
    );
    expect(merged).toBe(
      '<w:pPr><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:sectPr><w:pgSz w:w="1"/></w:sectPr></w:pPr>',
    );
  });

  it('keeps a paragraph without original pPr working from the generated props', () => {
    const merged = mergeParagraphProps({ part: 'word/document.xml', paraProps: {} }, { align: 'center' }, NO_EXTRA);
    expect(merged).toBe('<w:pPr><w:jc w:val="center"/></w:pPr>');
  });

  it('does not write the left alignment the editor gives every paragraph when the original had none', () => {
    expect(mergeParagraphProps({ part: 'word/document.xml', paraProps: {} }, { align: 'left' }, NO_EXTRA)).toBe('');
  });
});

describe('unexportedRunChildren', () => {
  it('lists the children the exporter does not write', () => {
    expect(unexportedRunChildren('<w:rPr><w:b/><w:emboss/><w:lang w:val="en"/></w:rPr>')).toEqual(['emboss', 'lang']);
    expect(unexportedRunChildren(undefined)).toEqual([]);
  });
});
