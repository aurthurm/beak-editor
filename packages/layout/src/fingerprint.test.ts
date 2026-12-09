import { describe, expect, it } from 'vitest';

import { createHeuristicMeasurer } from './measure';
import { MEASURER_FINGERPRINT_SAMPLES, measurerFingerprint } from './fingerprint';
import type { Measurer } from './types';

describe('measurerFingerprint', () => {
  it('returns one entry per sample, in order, with widths and line heights', () => {
    const entries = measurerFingerprint(createHeuristicMeasurer());
    expect(entries).toHaveLength(MEASURER_FINGERPRINT_SAMPLES.length);
    entries.forEach((entry, index) => {
      expect(entry.text).toBe(MEASURER_FINGERPRINT_SAMPLES[index].text);
      expect(Number.isFinite(entry.widthPt)).toBe(true);
      expect(entry.widthPt).toBeGreaterThanOrEqual(0);
      expect(entry.lineHeightPt).toBeGreaterThan(0);
    });
  });

  it('is deterministic for the same measurer', () => {
    expect(measurerFingerprint(createHeuristicMeasurer())).toEqual(measurerFingerprint(createHeuristicMeasurer()));
  });

  it('passes the run emphasis and the spacing rule to the measurer', () => {
    const calls: Array<{ text: string; run: unknown; sizePt: number }> = [];
    const spy: Measurer = {
      measureText(text, run, sizePt) {
        calls.push({ text, run, sizePt });
        return text.length;
      },
      lineHeightPt: (sizePt, spacing, font) => (spacing?.lineRule === 'auto' ? sizePt * 1.25 : sizePt) + (font === 'X' ? 1 : 0),
    };
    const entries = measurerFingerprint(spy, [{ text: 'abc', font: 'X', bold: true, sizePt: 10 }]);
    expect(calls[0]).toEqual({ text: 'abc', run: { font: 'X', bold: true, italic: false }, sizePt: 10 });
    expect(entries[0]).toMatchObject({ widthPt: 3, lineHeightPt: 13.5 });
  });

  it('accepts a custom sample set', () => {
    const entries = measurerFingerprint(createHeuristicMeasurer(), [{ text: 'Hi', font: 'Carlito', sizePt: 11 }]);
    expect(entries.map((entry) => entry.text)).toEqual(['Hi']);
  });
});
