/**
 * Minimal SFNT (TrueType and OpenType) reader for text measurement.
 *
 * Reads only the tables that text measurement needs: `head`, `hhea`, `maxp`, `OS/2`
 * (optional), `hmtx` and `cmap` (formats 4 and 12). It has no dependencies. Every read is
 * bounds-checked, so a truncated or malformed file raises a {@link FontFormatError} instead
 * of producing wrong widths.
 *
 * Line height follows Word on Windows for single spacing: `usWinAscent + usWinDescent` plus GDI's
 * external leading, in font units, divided by `unitsPerEm`. The external leading is the part of the
 * hhea line gap that the win metrics do not already cover (`max(0, hhea lineGap - (winAscent +
 * winDescent - (hhea ascender - hhea descender)))`), and {@link FontProgram.lineMetrics} reports it
 * as the line gap: 0 for Calibri, about 0.04 em for Times New Roman (1.15 em in all, Word's 13.8pt
 * at 12pt). The typo and raw hhea values are kept in {@link FontProgram.metrics}.
 *
 * @module
 */

/** Raised for input that is not a usable SFNT font. The message names the failing check. */
export class FontFormatError extends Error {
  constructor(message: string) {
    super(`Invalid font: ${message}`);
    this.name = 'FontFormatError';
  }
}

/** Vertical metrics in font units. `ascent` and `descent` are positive. */
export interface FontLineMetrics {
  ascent: number;
  descent: number;
  lineGap: number;
}

/** A parsed font program. Widths are in font units; divide by {@link FontProgram.unitsPerEm}. */
export interface FontProgram {
  readonly unitsPerEm: number;
  readonly numGlyphs: number;
  /** Glyph id for a code point, or 0 (.notdef) when the font does not map it. */
  glyphId(codePoint: number): number;
  /** Advance width in font units for a code point (.notdef width when unmapped). */
  advance(codePoint: number): number;
  /** Single-spacing line metrics as Word on Windows uses them (see module comment). */
  lineMetrics(): FontLineMetrics;
  /** Raw vertical metrics, for diagnostics. `win` and `typo` are null when the font lacks OS/2. */
  readonly metrics: {
    hhea: FontLineMetrics;
    typo: FontLineMetrics | null;
    win: FontLineMetrics | null;
    /** fsSelection bit 7 (USE_TYPO_METRICS). Recorded only; Word on Windows uses the win values. */
    useTypoMetrics: boolean;
  };
}

interface TableRecord {
  offset: number;
  length: number;
}

/** A bounds-checked view of one table inside the font bytes. */
interface TableView {
  readonly view: DataView;
  readonly start: number;
  readonly length: number;
  readonly name: string;
}

const SFNT_TRUETYPE = 0x00010000;
const SFNT_TRUE = 0x74727565; // 'true'
const SFNT_OTTO = 0x4f54544f; // 'OTTO' (CFF outlines; metrics and cmap are read the same way)
const SFNT_TTCF = 0x74746366; // 'ttcf'
const HEAD_MAGIC = 0x5f0f3cf5;
const MIN_UNITS_PER_EM = 16;
const MAX_UNITS_PER_EM = 16384;
const OS2_MIN_LENGTH = 78;
const FS_USE_TYPO_METRICS = 1 << 7;

function readU16(table: TableView, offset: number): number {
  checkRange(table, offset, 2);
  return table.view.getUint16(table.start + offset);
}

function readI16(table: TableView, offset: number): number {
  checkRange(table, offset, 2);
  return table.view.getInt16(table.start + offset);
}

function readU32(table: TableView, offset: number): number {
  checkRange(table, offset, 4);
  return table.view.getUint32(table.start + offset);
}

function checkRange(table: TableView, offset: number, size: number): void {
  if (!Number.isInteger(offset) || offset < 0 || offset + size > table.length) {
    throw new FontFormatError(`${table.name} read of ${size} byte(s) at ${offset} is outside the table (${table.length} bytes)`);
  }
}

/** Table directory: tag to offset and length, with every record checked against the file size. */
function readDirectory(bytes: Uint8Array): Map<string, TableRecord> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12) throw new FontFormatError('file is shorter than the 12-byte SFNT header');
  const sfntVersion = view.getUint32(0);
  if (sfntVersion === SFNT_TTCF) throw new FontFormatError('TrueType collections (ttcf) are not supported');
  if (sfntVersion !== SFNT_TRUETYPE && sfntVersion !== SFNT_TRUE && sfntVersion !== SFNT_OTTO) {
    throw new FontFormatError(`unknown sfnt version 0x${sfntVersion.toString(16)}`);
  }
  const numTables = view.getUint16(4);
  const recordsEnd = 12 + numTables * 16;
  if (recordsEnd > bytes.byteLength) throw new FontFormatError('table directory runs past the end of the file');

  const tables = new Map<string, TableRecord>();
  for (let index = 0; index < numTables; index += 1) {
    const at = 12 + index * 16;
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    if (offset + length > bytes.byteLength) throw new FontFormatError(`table '${tag}' runs past the end of the file`);
    if (!tables.has(tag)) tables.set(tag, { offset, length });
  }
  return tables;
}

function requireTable(tables: Map<string, TableRecord>, bytes: Uint8Array, tag: string): TableView {
  const record = tables.get(tag);
  if (!record) throw new FontFormatError(`missing required table '${tag}'`);
  return {
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    start: record.offset,
    length: record.length,
    name: tag,
  };
}

function optionalTable(tables: Map<string, TableRecord>, bytes: Uint8Array, tag: string): TableView | null {
  return tables.has(tag) ? requireTable(tables, bytes, tag) : null;
}

/** Subtable of cmap, wrapped so reads are relative to the subtable start. */
function subtableView(cmap: TableView, offset: number): TableView {
  if (offset < 0 || offset >= cmap.length) {
    throw new FontFormatError(`cmap subtable offset ${offset} is outside the table`);
  }
  return { ...cmap, start: cmap.start + offset, length: cmap.length - offset, name: 'cmap subtable' };
}

interface CmapLookup {
  (codePoint: number): number;
}

/** Format 4: segmented BMP mapping with binary search over the end codes. */
function format4Lookup(sub: TableView, numGlyphs: number): CmapLookup {
  const segCountX2 = readU16(sub, 6);
  if (segCountX2 === 0 || segCountX2 % 2 !== 0) throw new FontFormatError('cmap format 4 has an invalid segment count');
  const segCount = segCountX2 / 2;
  const endCodes = 14;
  const startCodes = endCodes + segCountX2 + 2;
  const idDeltas = startCodes + segCountX2;
  const idRangeOffsets = idDeltas + segCountX2;
  // Validate the whole segment arrays up front; lookups then cannot leave the table.
  checkRange(sub, idRangeOffsets, segCountX2);

  return (codePoint: number): number => {
    if (codePoint > 0xffff) return 0;
    let low = 0;
    let high = segCount - 1;
    let segment = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (readU16(sub, endCodes + middle * 2) >= codePoint) {
        segment = middle;
        high = middle - 1;
      } else {
        low = middle + 1;
      }
    }
    if (segment < 0) return 0;
    const start = readU16(sub, startCodes + segment * 2);
    if (codePoint < start) return 0;
    const idDelta = readI16(sub, idDeltas + segment * 2);
    const rangeOffset = readU16(sub, idRangeOffsets + segment * 2);
    let glyph: number;
    if (rangeOffset === 0) {
      glyph = (codePoint + idDelta) & 0xffff;
    } else {
      const address = idRangeOffsets + segment * 2 + rangeOffset + (codePoint - start) * 2;
      glyph = readU16(sub, address);
      if (glyph !== 0) glyph = (glyph + idDelta) & 0xffff;
    }
    return glyph < numGlyphs ? glyph : 0;
  };
}

/** Format 12: segmented coverage (full Unicode range), binary search over sorted groups. */
function format12Lookup(sub: TableView, numGlyphs: number): CmapLookup {
  const groupCount = readU32(sub, 12);
  checkRange(sub, 16, groupCount * 12);
  return (codePoint: number): number => {
    let low = 0;
    let high = groupCount - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const at = 16 + middle * 12;
      const start = readU32(sub, at);
      const end = readU32(sub, at + 4);
      if (codePoint < start) {
        high = middle - 1;
      } else if (codePoint > end) {
        low = middle + 1;
      } else {
        const glyph = readU32(sub, at + 8) + (codePoint - start);
        return glyph < numGlyphs ? glyph : 0;
      }
    }
    return 0;
  };
}

/** Picks a Unicode cmap subtable, preferring format 12 (full range) over format 4. */
function unicodeCmap(cmap: TableView, numGlyphs: number): CmapLookup {
  const numTables = readU16(cmap, 2);
  let best: { format: number; offset: number } | null = null;
  for (let index = 0; index < numTables; index += 1) {
    const at = 4 + index * 8;
    const platform = readU16(cmap, at);
    const offset = readU32(cmap, at + 4);
    if (platform !== 0 && platform !== 3) continue;
    const format = readU16(subtableView(cmap, offset), 0);
    if (format !== 4 && format !== 12) continue;
    if (!best || (format === 12 && best.format !== 12)) best = { format, offset };
  }
  if (!best) throw new FontFormatError('no Unicode cmap subtable in format 4 or 12');
  const sub = subtableView(cmap, best.offset);
  return best.format === 12 ? format12Lookup(sub, numGlyphs) : format4Lookup(sub, numGlyphs);
}

/**
 * Parses a TrueType or OpenType font. Throws {@link FontFormatError} for anything that is not
 * a usable font (bad magic, out-of-range offsets, missing required tables, no Unicode cmap).
 *
 * @example
 * ```typescript
 * const font = parseFontProgram(await readFile('Carlito-Regular.ttf'));
 * const widthUnits = font.advance('A'.codePointAt(0)!);
 * const { ascent, descent, lineGap } = font.lineMetrics();
 * const lineHeightPt = ((ascent + descent + lineGap) / font.unitsPerEm) * 11;
 * ```
 */
export function parseFontProgram(bytes: Uint8Array): FontProgram {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('parseFontProgram expects a Uint8Array');
  const tables = readDirectory(bytes);

  const head = requireTable(tables, bytes, 'head');
  if (head.length < 54) throw new FontFormatError('head table is too short');
  if (readU32(head, 12) !== HEAD_MAGIC) throw new FontFormatError('head magic number is wrong');
  const unitsPerEm = readU16(head, 18);
  if (unitsPerEm < MIN_UNITS_PER_EM || unitsPerEm > MAX_UNITS_PER_EM) {
    throw new FontFormatError(`unitsPerEm ${unitsPerEm} is outside ${MIN_UNITS_PER_EM}..${MAX_UNITS_PER_EM}`);
  }

  const hhea = requireTable(tables, bytes, 'hhea');
  if (hhea.length < 36) throw new FontFormatError('hhea table is too short');
  const numberOfHMetrics = readU16(hhea, 34);
  if (numberOfHMetrics === 0) throw new FontFormatError('hhea numberOfHMetrics is zero');
  const hheaMetrics: FontLineMetrics = {
    ascent: readI16(hhea, 4),
    descent: -readI16(hhea, 6),
    lineGap: readI16(hhea, 8),
  };

  const maxp = requireTable(tables, bytes, 'maxp');
  if (maxp.length < 6) throw new FontFormatError('maxp table is too short');
  const numGlyphs = readU16(maxp, 4);
  if (numGlyphs === 0) throw new FontFormatError('maxp numGlyphs is zero');
  if (numberOfHMetrics > numGlyphs) throw new FontFormatError('hhea numberOfHMetrics exceeds numGlyphs');

  const hmtx = requireTable(tables, bytes, 'hmtx');
  const hmtxNeeded = numberOfHMetrics * 4 + (numGlyphs - numberOfHMetrics) * 2;
  if (hmtx.length < hmtxNeeded) throw new FontFormatError('hmtx table is shorter than hhea and maxp declare');

  const os2 = optionalTable(tables, bytes, 'OS/2');
  let winMetrics: FontLineMetrics | null = null;
  let typoMetrics: FontLineMetrics | null = null;
  let useTypoMetrics = false;
  if (os2) {
    if (os2.length < OS2_MIN_LENGTH) throw new FontFormatError('OS/2 table is too short');
    useTypoMetrics = (readU16(os2, 62) & FS_USE_TYPO_METRICS) !== 0;
    typoMetrics = {
      ascent: readI16(os2, 68),
      descent: -readI16(os2, 70),
      lineGap: readI16(os2, 72),
    };
    winMetrics = {
      ascent: readU16(os2, 74),
      descent: readU16(os2, 76),
      lineGap: 0,
    };
  }

  const cmap = requireTable(tables, bytes, 'cmap');
  const lookupGlyph = unicodeCmap(cmap, numGlyphs);

  // Word on Windows: usWinAscent + usWinDescent plus GDI's external leading, the part of the hhea line gap
  // that the win metrics do not already cover (Times New Roman: 1.15 em; Calibri: none, 1.22 em). Fall back
  // to hhea when OS/2 is absent or empty.
  const singleLine: FontLineMetrics =
    winMetrics && winMetrics.ascent + winMetrics.descent > 0
      ? {
          ...winMetrics,
          lineGap: Math.max(
            0,
            hheaMetrics.lineGap -
              (winMetrics.ascent + winMetrics.descent - (hheaMetrics.ascent + hheaMetrics.descent)),
          ),
        }
      : { ascent: hheaMetrics.ascent, descent: hheaMetrics.descent, lineGap: 0 };

  const advanceOfGlyph = (glyph: number): number => {
    const index = glyph < numberOfHMetrics ? glyph : numberOfHMetrics - 1;
    return readU16(hmtx, index * 4);
  };

  const glyphCache = new Map<number, number>();
  const advanceCache = new Map<number, number>();
  const glyphId = (codePoint: number): number => {
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return 0;
    let glyph = glyphCache.get(codePoint);
    if (glyph === undefined) {
      glyph = lookupGlyph(codePoint);
      glyphCache.set(codePoint, glyph);
    }
    return glyph;
  };

  return {
    unitsPerEm,
    numGlyphs,
    glyphId,
    advance(codePoint: number): number {
      const glyph = glyphId(codePoint);
      let width = advanceCache.get(glyph);
      if (width === undefined) {
        width = advanceOfGlyph(glyph);
        advanceCache.set(glyph, width);
      }
      return width;
    },
    lineMetrics(): FontLineMetrics {
      return { ...singleLine };
    },
    metrics: {
      hhea: hheaMetrics,
      typo: typoMetrics,
      win: winMetrics,
      useTypoMetrics,
    },
  };
}
