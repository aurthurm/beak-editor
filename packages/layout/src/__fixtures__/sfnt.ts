/**
 * Builds minimal synthetic TrueType fonts for tests. The output has only the tables the
 * reader needs (head, hhea, maxp, OS/2, hmtx, cmap), so tests run without font files.
 *
 * Glyph 0 is .notdef. `glyphs[i]` becomes glyph `i + 1`.
 *
 * @module
 */

export interface SyntheticGlyph {
  codePoint: number;
  advance: number;
}

export interface SyntheticFontOptions {
  glyphs: SyntheticGlyph[];
  unitsPerEm?: number;
  notdefAdvance?: number;
  /** hhea values. */
  ascender?: number;
  descender?: number;
  lineGap?: number;
  /** OS/2 values. Set `omitOs2` to drop the table entirely. */
  omitOs2?: boolean;
  winAscent?: number;
  winDescent?: number;
  typoAscender?: number;
  typoDescender?: number;
  typoLineGap?: number;
  useTypoMetrics?: boolean;
  /** cmap subtable format: 4 (BMP only) or 12 (full range). */
  cmapFormat?: 4 | 12;
  /** Tables to leave out, for malformed-font tests. */
  omitTables?: string[];
  /** Overrides the head magic number. */
  headMagic?: number;
  /** Overrides the sfnt version. */
  sfntVersion?: number;
}

const TAGS_IN_ORDER = ['OS/2', 'cmap', 'head', 'hhea', 'hmtx', 'maxp'];

function table(size: number, fill: (view: DataView) => void): Uint8Array {
  const bytes = new Uint8Array(size);
  fill(new DataView(bytes.buffer));
  return bytes;
}

function buildCmapFormat4(glyphs: SyntheticGlyph[]): Uint8Array {
  // One segment per mapped BMP code point, then the mandatory 0xFFFF terminator.
  const mapped = glyphs
    .map((glyph, index) => ({ code: glyph.codePoint, gid: index + 1 }))
    .filter((entry) => entry.code <= 0xfffe)
    .sort((a, b) => a.code - b.code);
  const segments = [...mapped, { code: 0xffff, gid: 0 }];
  const segCount = segments.length;
  const length = 16 + segCount * 8;
  return table(length + 2, (view) => {
    view.setUint16(0, 4);
    view.setUint16(2, length);
    view.setUint16(4, 0);
    view.setUint16(6, segCount * 2);
    segments.forEach((segment, index) => {
      view.setUint16(14 + index * 2, segment.code); // endCode
      view.setUint16(16 + segCount * 2 + index * 2, segment.code); // startCode
      view.setInt16(16 + segCount * 4 + index * 2, (segment.gid - segment.code) & 0xffff); // idDelta
      view.setUint16(16 + segCount * 6 + index * 2, 0); // idRangeOffset
    });
  });
}

function buildCmapFormat12(glyphs: SyntheticGlyph[]): Uint8Array {
  const groups = glyphs
    .map((glyph, index) => ({ code: glyph.codePoint, gid: index + 1 }))
    .sort((a, b) => a.code - b.code);
  const length = 16 + groups.length * 12;
  return table(length, (view) => {
    view.setUint16(0, 12);
    view.setUint32(4, length);
    view.setUint32(12, groups.length);
    groups.forEach((group, index) => {
      const at = 16 + index * 12;
      view.setUint32(at, group.code);
      view.setUint32(at + 4, group.code);
      view.setUint32(at + 8, group.gid);
    });
  });
}

function buildCmap(glyphs: SyntheticGlyph[], format: 4 | 12): Uint8Array {
  const subtable = format === 12 ? buildCmapFormat12(glyphs) : buildCmapFormat4(glyphs);
  // Header (4 bytes) plus one encoding record (8 bytes): platform 3, encoding 10 (format 12)
  // or 1 (format 4), pointing at the subtable.
  const headerLength = 12;
  const out = table(headerLength, (view) => {
    view.setUint16(0, 0);
    view.setUint16(2, 1);
    view.setUint16(4, 3);
    view.setUint16(6, format === 12 ? 10 : 1);
    view.setUint32(8, headerLength);
  });
  const combined = new Uint8Array(headerLength + subtable.length);
  combined.set(out, 0);
  combined.set(subtable, headerLength);
  return combined;
}

/**
 * Returns the bytes of a synthetic SFNT font. Metrics default to 1000 units per em with
 * win ascent 800 and win descent 200.
 */
export function buildSyntheticFont(options: SyntheticFontOptions): Uint8Array {
  const unitsPerEm = options.unitsPerEm ?? 1000;
  const advances = [options.notdefAdvance ?? 500, ...options.glyphs.map((glyph) => glyph.advance)];
  const numGlyphs = advances.length;
  const numberOfHMetrics = numGlyphs;
  const format = options.cmapFormat ?? 4;

  const tables = new Map<string, Uint8Array>();
  tables.set('head', table(54, (view) => {
    view.setUint32(0, 0x00010000);
    view.setUint32(12, options.headMagic ?? 0x5f0f3cf5);
    view.setUint16(18, unitsPerEm);
  }));
  tables.set('hhea', table(36, (view) => {
    view.setUint32(0, 0x00010000);
    view.setInt16(4, options.ascender ?? 800);
    view.setInt16(6, -(options.descender ?? 200));
    view.setInt16(8, options.lineGap ?? 0);
    view.setUint16(34, numberOfHMetrics);
  }));
  tables.set('maxp', table(6, (view) => {
    view.setUint32(0, 0x00005000);
    view.setUint16(4, numGlyphs);
  }));
  tables.set('hmtx', table(numberOfHMetrics * 4, (view) => {
    advances.forEach((advance, index) => view.setUint16(index * 4, advance));
  }));
  if (!options.omitOs2) {
    tables.set('OS/2', table(96, (view) => {
      view.setUint16(0, 4);
      view.setUint16(62, options.useTypoMetrics ? 1 << 7 : 0);
      view.setInt16(68, options.typoAscender ?? 750);
      view.setInt16(70, -(options.typoDescender ?? 250));
      view.setInt16(72, options.typoLineGap ?? 0);
      view.setUint16(74, options.winAscent ?? 800);
      view.setUint16(76, options.winDescent ?? 200);
    }));
  }
  tables.set('cmap', buildCmap(options.glyphs, format));

  for (const tag of options.omitTables ?? []) tables.delete(tag);

  const names = [...tables.keys()].sort((a, b) => (TAGS_IN_ORDER.indexOf(a) - TAGS_IN_ORDER.indexOf(b)));
  const directoryLength = 12 + names.length * 16;
  let total = directoryLength;
  const offsets = new Map<string, number>();
  for (const name of names) {
    offsets.set(name, total);
    total += tables.get(name)!.length;
  }

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, options.sfntVersion ?? 0x00010000);
  view.setUint16(4, names.length);
  names.forEach((name, index) => {
    const at = 12 + index * 16;
    for (let i = 0; i < 4; i += 1) out[at + i] = name.charCodeAt(i) || 0x20;
    const bytes = tables.get(name)!;
    view.setUint32(at + 8, offsets.get(name)!);
    view.setUint32(at + 12, bytes.length);
    out.set(bytes, offsets.get(name)!);
  });
  return out;
}
