/**
 * Async loading of font files into a {@link createFontMeasurer} measurer (ADR-6).
 *
 * Each family can be given as a URL, as bytes, or as an object with `regular` and optional
 * `bold`, `italic` and `boldItalic` entries. URLs are fetched with `fetch`, so they work in
 * browsers and in Node 18+ for http(s) URLs. Node file paths are not fetched: read them with
 * `fs.readFile` and pass the bytes. A family whose files cannot be fetched or parsed is
 * skipped, `onError` is told about it, and its runs are measured by the fallback (the heuristic
 * unless `fallback` is given). Loading never throws because of one bad family.
 *
 * @module
 */

import { createFontMeasurer, type FontFamilyFiles } from './fontMeasurer';
import { parseFontProgram } from './fontProgram';
import type { Measurer } from './types';

/** One font file: a URL (string or `URL`), or bytes already in memory. */
export type FontSource = string | URL | ArrayBuffer | Uint8Array;

/** Files of one family. `regular` is required. */
export interface FontFamilySources {
  regular: FontSource;
  bold?: FontSource;
  italic?: FontSource;
  boldItalic?: FontSource;
}

/** Options for {@link loadFontMeasurer}. */
export interface LoadFontMeasurerOptions {
  /**
   * Families keyed by name (for example `Carlito`, `Liberation Sans`). A single source is the
   * regular face; use {@link FontFamilySources} for bold and italic files.
   */
  fonts: Record<string, FontSource | FontFamilySources>;
  /** Extra name mappings, passed to {@link createFontMeasurer}. */
  aliases?: Record<string, string>;
  /** Single-spacing factors (em), passed to {@link createFontMeasurer}. Only set after Word calibration. */
  lineFactors?: Record<string, number>;
  /** Measurer for families that are missing or failed. Defaults to the heuristic. */
  fallback?: Measurer;
  /** Fetch implementation. Defaults to the global `fetch`. */
  fetch?: (url: string) => Promise<Response>;
  /** Called once for every family or variant that could not be used. */
  onError?: (family: string, variant: string, error: unknown) => void;
}

const VARIANTS = ['regular', 'bold', 'italic', 'boldItalic'] as const;
type Variant = (typeof VARIANTS)[number];

function isSource(value: unknown): value is FontSource {
  return (
    typeof value === 'string' ||
    value instanceof URL ||
    value instanceof ArrayBuffer ||
    value instanceof Uint8Array
  );
}

/** Reads one source into bytes. Throws when a URL cannot be fetched. */
async function readSource(source: FontSource, fetchFn: (url: string) => Promise<Response>): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const url = String(source);
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Loads font files and returns a measurer for them. Use it in the browser or in Node.
 *
 * @example
 * ```typescript
 * // Browser: fetch the files from the app's public folder.
 * const measurer = await loadFontMeasurer({
 *   fonts: {
 *     Carlito: {
 *       regular: '/fonts/Carlito-Regular.ttf',
 *       bold: '/fonts/Carlito-Bold.ttf',
 *     },
 *     Caladea: '/fonts/Caladea-Regular.ttf',
 *   },
 *   onError: (family, variant, error) => console.warn(family, variant, error),
 * });
 *
 * // Node: read the bytes yourself and pass them in.
 * const bytes = new Uint8Array(await readFile('fonts/Carlito-Regular.ttf'));
 * const nodeMeasurer = await loadFontMeasurer({ fonts: { Carlito: bytes } });
 * ```
 */
export async function loadFontMeasurer(options: LoadFontMeasurerOptions): Promise<Measurer> {
  const fetchFn = options.fetch ?? ((url: string) => fetch(url));
  const report = options.onError ?? (() => undefined);
  const usable: Record<string, FontFamilyFiles> = {};

  for (const [family, value] of Object.entries(options.fonts)) {
    const sources: Partial<Record<Variant, FontSource>> = isSource(value)
      ? { regular: value }
      : (value as FontFamilySources);
    if (!sources.regular) {
      report(family, 'regular', new Error('regular face missing'));
      continue;
    }

    const files: Partial<Record<Variant, Uint8Array>> = {};
    for (const variant of VARIANTS) {
      const source = sources[variant];
      if (!source) continue;
      try {
        const bytes = await readSource(source, fetchFn);
        // Parse now so one bad file drops only its variant, not the whole measurer.
        parseFontProgram(bytes);
        files[variant] = bytes;
      } catch (error) {
        report(family, variant, error);
      }
    }
    if (files.regular) {
      usable[family] = files as FontFamilyFiles;
    }
  }

  return createFontMeasurer({
    fonts: usable,
    aliases: options.aliases,
    lineFactors: options.lineFactors,
    fallback: options.fallback,
  });
}
