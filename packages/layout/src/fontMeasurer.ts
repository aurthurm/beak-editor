/**
 * Measurer backed by real font programs (ADR-6).
 *
 * Advance widths are the sum of each code point's advance in the font file, scaled by the
 * font size. Line heights are single spacing from the font's win metrics and external leading (see
 * {@link FontProgram.lineMetrics}), then the paragraph's line rule. Kerning is not applied:
 * Word applies pair kerning only when it is enabled for the text, so widths can differ by a
 * small amount for kerned pairs.
 *
 * Families not supplied (after aliases) go to the fallback measurer, which defaults to the
 * heuristic. Bold and italic pick the matching file and fall back to the nearest one.
 *
 * Font bytes are supplied by the caller; this module never reads files or the network.
 * Use `scripts/fetch-fonts.mjs` to obtain the bundled families.
 *
 * @module
 */

import { lineHeightWithFactor, createHeuristicMeasurer } from './measure';
import { parseFontProgram, type FontProgram } from './fontProgram';
import type { Measurer, MeasureRun, MeasureSpacing } from './types';

/** Bytes of one family: a regular file and optional bold, italic and bold italic files. */
export interface FontFamilyFiles {
  regular: Uint8Array;
  bold?: Uint8Array;
  italic?: Uint8Array;
  boldItalic?: Uint8Array;
}

/** Options for {@link createFontMeasurer}. */
export interface FontMeasurerOptions {
  /**
   * Family bytes keyed by lower-cased family name (for example `carlito`, `liberation sans`).
   * Keys are lower-cased again, so `Carlito` also works.
   */
  fonts: Record<string, FontFamilyFiles>;
  /**
   * Extra name mappings, merged over {@link DEFAULT_ALIASES}. Keys and values are matched
   * case-insensitively; a value must be a key of `fonts`.
   */
  aliases?: Record<string, string>;
  /**
   * Single-spacing factors (em) that replace the factor read from the font file, keyed by the
   * resolved family (after aliases). Only set these from values calibrated against Word; see
   * {@link DEFAULT_LINE_FACTORS}.
   */
  lineFactors?: Record<string, number>;
  /** Used for families that are not supplied. Defaults to {@link createHeuristicMeasurer}. */
  fallback?: Measurer;
}

/**
 * Names the bundled metric-compatible families resolve to (ADR-6). Office names map to the
 * metric-compatible font the layout measures with. Keys are lower-cased.
 */
export const DEFAULT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  calibri: 'carlito',
  cambria: 'caladea',
  arial: 'liberation sans',
  helvetica: 'liberation sans',
  'times new roman': 'liberation serif',
  'courier new': 'liberation mono',
});

/**
 * Single-spacing factors overriding the font file, keyed by resolved family.
 *
 * Empty on purpose. The file's own win metrics already give Word's single-line height, and
 * there is no Word measurement in this repository that would justify a different value. Add an
 * entry only after calibrating it against Word (see the `lineFactors` docs in the layout README).
 */
export const DEFAULT_LINE_FACTORS: Readonly<Record<string, number>> = Object.freeze({});

/** Family used when a run has no font (matches the layout's DEFAULT_FONT). */
const DEFAULT_FAMILY = 'carlito';

interface LoadedFamily {
  regular: FontProgram;
  bold: FontProgram | null;
  italic: FontProgram | null;
  boldItalic: FontProgram | null;
  /** Single-spacing factor (em): (win ascent + win descent + external leading) / unitsPerEm of the regular file. */
  lineFactor: number;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

function normalizeMap<T>(record: Record<string, T> | undefined): Map<string, T> {
  const out = new Map<string, T>();
  if (!record) return out;
  for (const key of Object.keys(record)) out.set(normalizeName(key), record[key]);
  return out;
}

function parseVariant(family: string, variant: string, bytes: Uint8Array): FontProgram {
  try {
    return parseFontProgram(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`createFontMeasurer: font "${family}" (${variant}): ${message}`);
  }
}

function loadFamily(family: string, files: FontFamilyFiles): LoadedFamily {
  const regular = parseVariant(family, 'regular', files.regular);
  const optional = (variant: 'bold' | 'italic' | 'boldItalic'): FontProgram | null => {
    const bytes = files[variant];
    return bytes ? parseVariant(family, variant, bytes) : null;
  };
  const metrics = regular.lineMetrics();
  return {
    regular,
    bold: optional('bold'),
    italic: optional('italic'),
    boldItalic: optional('boldItalic'),
    lineFactor: (metrics.ascent + metrics.descent + metrics.lineGap) / regular.unitsPerEm,
  };
}

/** Picks the file for a bold or italic run, falling back to the nearest available file. */
function pickVariant(family: LoadedFamily, bold: boolean, italic: boolean): FontProgram {
  if (bold && italic) return family.boldItalic ?? family.bold ?? family.italic ?? family.regular;
  if (bold) return family.bold ?? family.regular;
  if (italic) return family.italic ?? family.regular;
  return family.regular;
}

/**
 * Creates a measurer from font bytes. Fonts are parsed once, when this function is called, so
 * a malformed font fails here with the family and variant in the message.
 *
 * @example
 * ```typescript
 * const measurer = createFontMeasurer({
 *   fonts: {
 *     carlito: { regular: carlitoRegular, bold: carlitoBold },
 *     caladea: { regular: caladeaRegular },
 *   },
 * });
 * measurer.measureText('Hello', { font: 'Calibri' }, 11); // width in points
 * ```
 */
export function createFontMeasurer(options: FontMeasurerOptions): Measurer {
  const fallback = options.fallback ?? createHeuristicMeasurer();
  const aliases = new Map<string, string>(Object.entries(DEFAULT_ALIASES));
  for (const [key, value] of normalizeMap(options.aliases)) aliases.set(key, normalizeName(value));

  const families = new Map<string, LoadedFamily>();
  for (const [name, files] of normalizeMap(options.fonts)) {
    families.set(name, loadFamily(name, files));
  }

  const lineFactors = new Map<string, number>();
  for (const [name, factor] of normalizeMap({ ...DEFAULT_LINE_FACTORS, ...options.lineFactors })) {
    lineFactors.set(aliases.get(name) ?? name, factor);
  }

  /** Resolves a run font name to a loaded family, or null when the family is not supplied. */
  const resolve = (font: string | undefined): { key: string; family: LoadedFamily } | null => {
    const requested = font && font.trim() !== '' ? normalizeName(font) : DEFAULT_FAMILY;
    const key = aliases.get(requested) ?? requested;
    const family = families.get(key);
    return family ? { key, family } : null;
  };

  return {
    measureText(text: string, run: MeasureRun, sizePt: number): number {
      const resolved = resolve(run.font);
      if (!resolved) return fallback.measureText(text, run, sizePt);
      const program = pickVariant(resolved.family, run.bold === true, run.italic === true);
      let units = 0;
      for (const character of text) {
        units += program.advance(character.codePointAt(0) ?? 0);
      }
      return (units * sizePt) / program.unitsPerEm;
    },
    lineHeightPt(fontSizePt: number, spacing?: MeasureSpacing | null, font?: string): number {
      const resolved = resolve(font);
      if (!resolved) return fallback.lineHeightPt(fontSizePt, spacing, font);
      const factor = lineFactors.get(resolved.key) ?? resolved.family.lineFactor;
      return lineHeightWithFactor(fontSizePt, factor, spacing);
    },
  };
}
