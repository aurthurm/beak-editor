import { describe, expect, it, vi } from 'vitest';

import { buildSyntheticFont, type SyntheticGlyph } from './__fixtures__/sfnt';
import { createHeuristicMeasurer } from './measure';
import { createFontMeasurer, DEFAULT_ALIASES, DEFAULT_LINE_FACTORS } from './fontMeasurer';
import type { Measurer } from './types';

const A = 0x41;
const B = 0x42;
const SPACE = 0x20;
const EMOJI = 0x1f600;

/** Carlito-like regular: 1000 units per em, 800/200 win metrics (single line 1.0 em). */
const regularGlyphs: SyntheticGlyph[] = [
  { codePoint: A, advance: 600 },
  { codePoint: B, advance: 700 },
  { codePoint: SPACE, advance: 250 },
];

const regular = buildSyntheticFont({ glyphs: regularGlyphs });
const bold = buildSyntheticFont({
  glyphs: [
    { codePoint: A, advance: 650 },
    { codePoint: B, advance: 750 },
    { codePoint: SPACE, advance: 260 },
  ],
});
const italic = buildSyntheticFont({
  glyphs: [
    { codePoint: A, advance: 610 },
    { codePoint: B, advance: 710 },
    { codePoint: SPACE, advance: 250 },
  ],
});
const boldItalic = buildSyntheticFont({
  glyphs: [
    { codePoint: A, advance: 680 },
    { codePoint: B, advance: 780 },
    { codePoint: SPACE, advance: 260 },
  ],
});

/** A second family with different win metrics (1.3 em single line) and a different width. */
const serif = buildSyntheticFont({
  glyphs: [
    { codePoint: A, advance: 500 },
    { codePoint: B, advance: 800 },
  ],
  winAscent: 950,
  winDescent: 350,
});

function stubFallback() {
  const measureText = vi.fn(() => 42);
  const lineHeightPt = vi.fn(() => 77);
  const fallback = { measureText, lineHeightPt } as unknown as Measurer;
  return { fallback, measureText, lineHeightPt };
}

describe('createFontMeasurer', () => {
  const measurer = createFontMeasurer({
    fonts: {
      carlito: { regular, bold, italic, boldItalic },
      caladea: { regular: serif },
    },
  });

  it('sums advances per code point and scales by size', () => {
    // (600 + 700) / 1000 * 10 = 13 pt
    expect(measurer.measureText('AB', { font: 'carlito' }, 10)).toBeCloseTo(13);
    expect(measurer.measureText('AB', { font: 'carlito' }, 20)).toBeCloseTo(26);
    // The space is 250 units.
    expect(measurer.measureText('A B', { font: 'carlito' }, 10)).toBeCloseTo(6 + 2.5 + 7);
    expect(measurer.measureText('', { font: 'carlito' }, 10)).toBe(0);
  });

  it('measures by code point, so a supplementary character is one glyph', () => {
    const glyphs = [...regularGlyphs, { codePoint: EMOJI, advance: 900 }];
    const withEmoji = createFontMeasurer({
      fonts: { carlito: { regular: buildSyntheticFont({ glyphs, cmapFormat: 12 }) } },
    });
    expect(withEmoji.measureText(String.fromCodePoint(EMOJI), { font: 'carlito' }, 10)).toBeCloseTo(9);
  });

  it('picks the bold, italic and bold italic files', () => {
    expect(measurer.measureText('A', { font: 'carlito', bold: true }, 10)).toBeCloseTo(6.5);
    expect(measurer.measureText('A', { font: 'carlito', italic: true }, 10)).toBeCloseTo(6.1);
    expect(measurer.measureText('A', { font: 'carlito', bold: true, italic: true }, 10)).toBeCloseTo(6.8);
    expect(measurer.measureText('A', { font: 'carlito', bold: false }, 10)).toBeCloseTo(6);
  });

  it('falls back to the nearest available variant', () => {
    const regularOnly = createFontMeasurer({ fonts: { carlito: { regular } } });
    expect(regularOnly.measureText('A', { font: 'carlito', bold: true }, 10)).toBeCloseTo(6);
    expect(regularOnly.measureText('A', { font: 'carlito', italic: true, bold: true }, 10)).toBeCloseTo(6);

    const boldOnly = createFontMeasurer({ fonts: { carlito: { regular, bold } } });
    // Bold italic without a boldItalic file uses bold, not italic.
    expect(boldOnly.measureText('A', { font: 'carlito', bold: true, italic: true }, 10)).toBeCloseTo(6.5);
  });

  it('resolves Office names through the default aliases', () => {
    expect(DEFAULT_ALIASES.calibri).toBe('carlito');
    expect(measurer.measureText('AB', { font: 'Calibri' }, 10)).toBeCloseTo(13);
    expect(measurer.measureText('AB', { font: 'CALIBRI' }, 10)).toBeCloseTo(13);
    expect(measurer.measureText('AB', { font: ' carlito ' }, 10)).toBeCloseTo(13);
    // Cambria resolves to caladea, which is the serif fixture: A is 500 units.
    expect(measurer.measureText('A', { font: 'Cambria' }, 10)).toBeCloseTo(5);
  });

  it('uses Carlito when the run has no font', () => {
    expect(measurer.measureText('AB', {}, 10)).toBeCloseTo(13);
    expect(measurer.measureText('AB', { font: '' }, 10)).toBeCloseTo(13);
  });

  it('lets caller aliases extend or override the defaults', () => {
    const custom = createFontMeasurer({
      fonts: { carlito: { regular }, caladea: { regular: serif } },
      aliases: { Calibri: 'caladea', 'Brand Sans': 'carlito' },
    });
    // Calibri is overridden to caladea (serif fixture: A is 500 units).
    expect(custom.measureText('A', { font: 'calibri' }, 10)).toBeCloseTo(5);
    expect(custom.measureText('AB', { font: 'Brand Sans' }, 10)).toBeCloseTo(13);
  });

  it('sends unknown families to the fallback measurer', () => {
    const stub = stubFallback();
    const withFallback = createFontMeasurer({ fonts: { carlito: { regular } }, fallback: stub.fallback });
    expect(withFallback.measureText('AB', { font: 'Georgia', bold: true }, 10)).toBe(42);
    expect(stub.measureText).toHaveBeenCalledWith('AB', { font: 'Georgia', bold: true }, 10);
    expect(withFallback.lineHeightPt(10, null, 'Georgia')).toBe(77);
    expect(stub.lineHeightPt).toHaveBeenCalledWith(10, null, 'Georgia');
  });

  it('sends an alias whose target is not supplied to the fallback', () => {
    const stub = stubFallback();
    const withFallback = createFontMeasurer({ fonts: { carlito: { regular } }, fallback: stub.fallback });
    expect(withFallback.measureText('AB', { font: 'Cambria' }, 10)).toBe(42);
  });

  it('defaults the fallback to the heuristic measurer', () => {
    const heuristic = createHeuristicMeasurer();
    const bare = createFontMeasurer({ fonts: {} });
    expect(bare.measureText('Hello', { font: 'Times New Roman' }, 11)).toBe(
      heuristic.measureText('Hello', { font: 'Times New Roman' }, 11)
    );
    expect(bare.lineHeightPt(11, { line: 1.15, lineRule: 'auto' }, 'Nope')).toBe(
      heuristic.lineHeightPt(11, { line: 1.15, lineRule: 'auto' }, 'Nope')
    );
  });

  it('uses single-line height from the font win metrics', () => {
    // carlito: (800 + 200) / 1000 = 1.0 em; caladea: (950 + 350) / 1000 = 1.3 em.
    expect(measurer.lineHeightPt(10, null, 'carlito')).toBeCloseTo(10);
    expect(measurer.lineHeightPt(10, undefined, 'Cambria')).toBeCloseTo(13);
  });

  it('applies the line rules to the font height', () => {
    expect(measurer.lineHeightPt(10, { line: 240, lineRule: 'auto' }, 'carlito')).toBeCloseTo(10);
    expect(measurer.lineHeightPt(10, { line: 276, lineRule: 'auto' }, 'carlito')).toBeCloseTo(11.5);
    expect(measurer.lineHeightPt(10, { line: 1.15, lineRule: 'auto' }, 'carlito')).toBeCloseTo(11.5);
    expect(measurer.lineHeightPt(10, { line: 280, lineRule: 'exact' }, 'carlito')).toBe(14);
    expect(measurer.lineHeightPt(10, { line: 600, lineRule: 'atLeast' }, 'carlito')).toBe(30);
    expect(measurer.lineHeightPt(10, { line: 100, lineRule: 'atLeast' }, 'carlito')).toBeCloseTo(10);
  });

  it('applies lineFactors in place of the file metrics, keyed by resolved family', () => {
    const calibrated = createFontMeasurer({
      fonts: { carlito: { regular } },
      lineFactors: { Calibri: 1.25 },
    });
    expect(calibrated.lineHeightPt(10, null, 'carlito')).toBeCloseTo(12.5);
    expect(calibrated.lineHeightPt(10, null, 'Calibri')).toBeCloseTo(12.5);
    // Widths are not affected by line factors.
    expect(calibrated.measureText('AB', { font: 'carlito' }, 10)).toBeCloseTo(13);
  });

  it('exports an empty DEFAULT_LINE_FACTORS table', () => {
    expect(Object.keys(DEFAULT_LINE_FACTORS)).toHaveLength(0);
  });

  it('reports the family and variant when a font is malformed', () => {
    expect(() => createFontMeasurer({ fonts: { carlito: { regular: new Uint8Array(20) } } })).toThrow(
      /font "carlito" \(regular\): Invalid font/
    );
    expect(() =>
      createFontMeasurer({ fonts: { carlito: { regular, bold: new Uint8Array(20) } } })
    ).toThrow(/font "carlito" \(bold\)/);
  });

  it('treats family keys case-insensitively', () => {
    const mixed = createFontMeasurer({ fonts: { Carlito: { regular } } });
    expect(mixed.measureText('AB', { font: 'carlito' }, 10)).toBeCloseTo(13);
  });

  it('uses the fallback for every run when no fonts are supplied', () => {
    const none = createFontMeasurer({ fonts: {}, fallback: stubFallback().fallback });
    expect(none.measureText('AB', { font: 'carlito' }, 10)).toBe(42);
    expect(none.lineHeightPt(10, null, 'carlito')).toBe(77);
  });
});
