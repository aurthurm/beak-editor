/**
 * Measurer fingerprint: widths and line heights for a fixed sample set (ADR-6).
 *
 * Apps that measure in the browser and on the server can compare the two with
 * {@link measurerFingerprint}. Both sides run the same samples and compare the results with a
 * small tolerance. Identical font bytes give identical numbers; a mismatch means the two sides
 * loaded different files or fell back to different measurers.
 *
 * @module
 */

import type { Measurer, MeasureSpacing } from './types';

/** One text run to measure: the text, its family, emphasis and size in points. */
export interface MeasurerSample {
  text: string;
  font: string;
  bold?: boolean;
  italic?: boolean;
  sizePt: number;
}

/** A sample with the width of its text and the single-spacing line height of its font. */
export interface MeasurerFingerprintEntry extends MeasurerSample {
  /** Advance width of the text in points. */
  widthPt: number;
  /** Single-line height in points (auto line rule, 240). */
  lineHeightPt: number;
}

/**
 * The fixed sample set used when none is given. It covers the bundled families, their office
 * aliases, bold and italic faces, a family that is not bundled (fallback path), and an empty
 * string. Changing this list changes every fingerprint, so treat it as a versioned contract.
 */
export const MEASURER_FINGERPRINT_SAMPLES: readonly MeasurerSample[] = Object.freeze([
  { text: 'The quick brown fox jumps over the lazy dog', font: 'Carlito', sizePt: 11 },
  { text: 'The quick brown fox jumps over the lazy dog', font: 'Calibri', sizePt: 11 },
  { text: 'Procedure and responsibilities', font: 'Carlito', bold: true, sizePt: 12 },
  { text: 'Scope of the review', font: 'Carlito', italic: true, sizePt: 10 },
  { text: 'Warning: check the seal', font: 'Calibri', bold: true, italic: true, sizePt: 11 },
  { text: 'Ordinary sentence in Cambria 0123456789', font: 'Cambria', sizePt: 11 },
  { text: 'Arial sample 0123456789', font: 'Arial', sizePt: 10 },
  { text: 'Times New Roman sample', font: 'Times New Roman', sizePt: 12 },
  { text: 'Courier New sample', font: 'Courier New', sizePt: 10 },
  { text: 'Fallback family sample', font: 'Helvetica Neue', sizePt: 11 },
  { text: 'Café naïve', font: 'Carlito', sizePt: 11 },
  { text: '', font: 'Carlito', sizePt: 11 },
]);

const LINE_SPACING: MeasureSpacing = { line: 240, lineRule: 'auto' };

/**
 * Widths and line heights of a measurer for a fixed sample set, in sample order.
 *
 * Compare two fingerprints with a tolerance (for example 0.01 pt): the numbers come from
 * floating-point sums, and a browser measurer may round differently from the server.
 *
 * @example
 * ```typescript
 * const server = await loadFontMeasurer({ fonts: { Carlito: carlitoBytes } });
 * const browser = await loadFontMeasurer({ fonts: { Carlito: '/fonts/Carlito-Regular.ttf' } });
 * const same = measurerFingerprint(server).every((entry, index) =>
 *   Math.abs(entry.widthPt - measurerFingerprint(browser)[index].widthPt) < 0.01);
 * ```
 */
export function measurerFingerprint(
  measurer: Measurer,
  samples: readonly MeasurerSample[] = MEASURER_FINGERPRINT_SAMPLES
): MeasurerFingerprintEntry[] {
  return samples.map((sample) => ({
    ...sample,
    widthPt: measurer.measureText(
      sample.text,
      { font: sample.font, bold: sample.bold === true, italic: sample.italic === true },
      sample.sizePt
    ),
    lineHeightPt: measurer.lineHeightPt(sample.sizePt, LINE_SPACING, sample.font),
  }));
}
