import { describe, expect, it } from 'vitest';

import { buildSyntheticFont } from './__fixtures__/sfnt';
import { FontFormatError, parseFontProgram } from './fontProgram';

const A = 0x41;
const B = 0x42;
const SPACE = 0x20;
const EMOJI = 0x1f600;

const baseGlyphs = [
  { codePoint: A, advance: 600 },
  { codePoint: B, advance: 700 },
  { codePoint: SPACE, advance: 250 },
];

/** Byte offset of a table's directory record, found by tag. */
function recordOf(bytes: Uint8Array, tag: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4);
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    const name = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    if (name === tag) return at;
  }
  throw new Error(`test setup: no table ${tag}`);
}

/** Returns a copy of the font with one directory field overwritten (for malformed-font tests). */
function patchRecord(bytes: Uint8Array, tag: string, field: 'offset' | 'length', value: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  const view = new DataView(copy.buffer);
  view.setUint32(recordOf(copy, tag) + (field === 'offset' ? 8 : 12), value);
  return copy;
}

describe('parseFontProgram', () => {
  it('reads unitsPerEm, advances and glyph ids', () => {
    const font = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, unitsPerEm: 2048 }));
    expect(font.unitsPerEm).toBe(2048);
    expect(font.numGlyphs).toBe(4);
    expect(font.glyphId(A)).toBe(1);
    expect(font.glyphId(B)).toBe(2);
    expect(font.advance(A)).toBe(600);
    expect(font.advance(B)).toBe(700);
    expect(font.advance(SPACE)).toBe(250);
  });

  it('uses the .notdef glyph for unmapped and invalid code points', () => {
    const font = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, notdefAdvance: 512 }));
    expect(font.glyphId(0x7a)).toBe(0);
    expect(font.advance(0x7a)).toBe(512);
    expect(font.advance(-1)).toBe(512);
    expect(font.advance(0x110000)).toBe(512);
    expect(font.advance(Number.NaN)).toBe(512);
  });

  it('reports Word single-spacing metrics from the win values, with no line gap', () => {
    const font = parseFontProgram(
      buildSyntheticFont({
        glyphs: baseGlyphs,
        ascender: 900,
        descender: 300,
        lineGap: 90,
        winAscent: 950,
        winDescent: 350,
        typoAscender: 750,
        typoDescender: 250,
        typoLineGap: 40,
      })
    );
    expect(font.lineMetrics()).toEqual({ ascent: 950, descent: 350, lineGap: 0 });
    expect(font.metrics.hhea).toEqual({ ascent: 900, descent: 300, lineGap: 90 });
    expect(font.metrics.typo).toEqual({ ascent: 750, descent: 250, lineGap: 40 });
    expect(font.metrics.win).toEqual({ ascent: 950, descent: 350, lineGap: 0 });
  });

  it('adds the hhea line gap the win metrics do not cover, as GDI does (Times New Roman)', () => {
    // Times New Roman: win 1825 + 443 equals hhea 1825 + 443, so its whole hhea gap of 87 is external leading.
    const font = parseFontProgram(
      buildSyntheticFont({ glyphs: baseGlyphs, unitsPerEm: 2048, ascender: 1825, descender: 443, lineGap: 87, winAscent: 1825, winDescent: 443 })
    );
    expect(font.lineMetrics()).toEqual({ ascent: 1825, descent: 443, lineGap: 87 });
    // Calibri: the win metrics already include the hhea gap, so nothing is added.
    const calibri = parseFontProgram(
      buildSyntheticFont({ glyphs: baseGlyphs, unitsPerEm: 2048, ascender: 1536, descender: 512, lineGap: 452, winAscent: 1950, winDescent: 550 })
    );
    expect(calibri.lineMetrics().lineGap).toBe(0);
  });

  it('records USE_TYPO_METRICS without changing the single-line metrics', () => {
    const typo = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, useTypoMetrics: true }));
    const plain = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs }));
    expect(typo.metrics.useTypoMetrics).toBe(true);
    expect(plain.metrics.useTypoMetrics).toBe(false);
    expect(typo.lineMetrics()).toEqual(plain.lineMetrics());
  });

  it('falls back to hhea when OS/2 is absent', () => {
    const font = parseFontProgram(
      buildSyntheticFont({ glyphs: baseGlyphs, omitOs2: true, ascender: 880, descender: 220, lineGap: 30 })
    );
    expect(font.metrics.win).toBeNull();
    expect(font.metrics.typo).toBeNull();
    expect(font.lineMetrics()).toEqual({ ascent: 880, descent: 220, lineGap: 0 });
  });

  it('falls back to hhea when the win metrics are empty', () => {
    const font = parseFontProgram(
      buildSyntheticFont({ glyphs: baseGlyphs, winAscent: 0, winDescent: 0, ascender: 800, descender: 200 })
    );
    expect(font.lineMetrics()).toEqual({ ascent: 800, descent: 200, lineGap: 0 });
  });

  it('maps supplementary code points through format 12', () => {
    const glyphs = [...baseGlyphs, { codePoint: EMOJI, advance: 900 }];
    const font = parseFontProgram(buildSyntheticFont({ glyphs, cmapFormat: 12 }));
    expect(font.glyphId(EMOJI)).toBe(4);
    expect(font.advance(EMOJI)).toBe(900);
    expect(font.advance(A)).toBe(600);
  });

  it('does not map supplementary code points through format 4', () => {
    const glyphs = [...baseGlyphs, { codePoint: EMOJI, advance: 900 }];
    const font = parseFontProgram(buildSyntheticFont({ glyphs, cmapFormat: 4, notdefAdvance: 500 }));
    expect(font.glyphId(EMOJI)).toBe(0);
    expect(font.advance(EMOJI)).toBe(500);
  });

  it('gives the same mapping with format 4 and format 12 for BMP text', () => {
    const f4 = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, cmapFormat: 4 }));
    const f12 = parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, cmapFormat: 12 }));
    for (const code of [A, B, SPACE, 0x7a]) expect(f12.advance(code)).toBe(f4.advance(code));
  });

  it('rejects input that is not a Uint8Array', () => {
    expect(() => parseFontProgram(new ArrayBuffer(8) as unknown as Uint8Array)).toThrow(TypeError);
  });

  it('rejects an empty or truncated buffer', () => {
    expect(() => parseFontProgram(new Uint8Array(0))).toThrow(FontFormatError);
    expect(() => parseFontProgram(new Uint8Array(8))).toThrow(/shorter than the 12-byte SFNT header/);
    const font = buildSyntheticFont({ glyphs: baseGlyphs });
    expect(() => parseFontProgram(font.slice(0, font.length - 40))).toThrow(/runs past the end of the file/);
  });

  it('rejects an unknown sfnt version and TrueType collections', () => {
    expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, sfntVersion: 0x12345678 }))).toThrow(
      /unknown sfnt version/
    );
    expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, sfntVersion: 0x74746366 }))).toThrow(
      /collections/
    );
  });

  it('rejects a missing required table, naming it', () => {
    for (const tag of ['head', 'hhea', 'maxp', 'hmtx', 'cmap']) {
      expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, omitTables: [tag] }))).toThrow(
        `missing required table '${tag}'`
      );
    }
  });

  it('rejects a bad head magic number and an out-of-range unitsPerEm', () => {
    expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, headMagic: 0x12345678 }))).toThrow(
      /magic/
    );
    expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, unitsPerEm: 8 }))).toThrow(
      /unitsPerEm 8 is outside/
    );
    expect(() => parseFontProgram(buildSyntheticFont({ glyphs: baseGlyphs, unitsPerEm: 20000 }))).toThrow(
      /unitsPerEm 20000/
    );
  });

  it('rejects a table whose offset points past the end of the file', () => {
    const font = buildSyntheticFont({ glyphs: baseGlyphs });
    expect(() => parseFontProgram(patchRecord(font, 'hmtx', 'offset', font.length + 100))).toThrow(
      /'hmtx' runs past the end of the file/
    );
  });

  it('rejects an hmtx table shorter than hhea and maxp declare', () => {
    const font = buildSyntheticFont({ glyphs: baseGlyphs });
    expect(() => parseFontProgram(patchRecord(font, 'hmtx', 'length', 4))).toThrow(
      /hmtx table is shorter/
    );
  });

  it('rejects a cmap without a Unicode subtable', () => {
    const font = buildSyntheticFont({ glyphs: baseGlyphs });
    const copy = new Uint8Array(font);
    const cmapOffset = new DataView(copy.buffer).getUint32(recordOf(copy, 'cmap') + 8);
    // Platform 1 (Macintosh) is not a Unicode platform.
    new DataView(copy.buffer).setUint16(cmapOffset + 4, 1);
    expect(() => parseFontProgram(copy)).toThrow(/no Unicode cmap subtable/);
  });

  it('rejects a cmap subtable offset outside the table', () => {
    const font = buildSyntheticFont({ glyphs: baseGlyphs });
    const copy = new Uint8Array(font);
    const cmapOffset = new DataView(copy.buffer).getUint32(recordOf(copy, 'cmap') + 8);
    new DataView(copy.buffer).setUint32(cmapOffset + 8, 0xffff);
    expect(() => parseFontProgram(copy)).toThrow(/subtable offset 65535 is outside the table/);
  });
});
