/**
 * Checks against the real bundled font files. Skipped when `fonts/` has not been populated
 * (run `pnpm --filter @amusendame/beakblock-layout fetch-fonts`), so the suite never needs the
 * network.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createFontMeasurer } from './fontMeasurer';
import { createHeuristicMeasurer } from './measure';
import { parseFontProgram } from './fontProgram';

// Tests run from the package directory (pnpm --filter ... test). The jsdom environment does not
// give a file: import.meta.url, so the path is taken from the working directory.
const FONT_DIR = resolve(process.env.BEAKBLOCK_FONT_DIR ?? join(process.cwd(), 'fonts'));
const REQUIRED = ['Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Carlito-Italic.ttf', 'Carlito-BoldItalic.ttf', 'LiberationSans-Regular.ttf', 'LiberationSerif-Regular.ttf'];
const present = REQUIRED.every((name) => existsSync(join(FONT_DIR, name)));

const load = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FONT_DIR, name)));

describe.skipIf(!present)('bundled font files', () => {
  it('parses the metric-compatible families', () => {
    const carlito = parseFontProgram(load('Carlito-Regular.ttf'));
    expect(carlito.unitsPerEm).toBe(2048);
    // Single-line height of Calibri and Carlito is 1.22 em (win ascent plus win descent).
    const { ascent, descent } = carlito.lineMetrics();
    expect((ascent + descent) / carlito.unitsPerEm).toBeGreaterThan(1.2);
    expect((ascent + descent) / carlito.unitsPerEm).toBeLessThan(1.24);
    // Liberation Sans single-line height is about 1.15 em.
    const sans = parseFontProgram(load('LiberationSans-Regular.ttf'));
    expect((sans.lineMetrics().ascent + sans.lineMetrics().descent) / sans.unitsPerEm).toBeGreaterThan(1.1);
    expect((sans.lineMetrics().ascent + sans.lineMetrics().descent) / sans.unitsPerEm).toBeLessThan(1.16);
  });

  it('measures text within a few percent of the heuristic for body text', () => {
    const measurer = createFontMeasurer({
      fonts: {
        carlito: {
          regular: load('Carlito-Regular.ttf'),
          bold: load('Carlito-Bold.ttf'),
          italic: load('Carlito-Italic.ttf'),
          boldItalic: load('Carlito-BoldItalic.ttf'),
        },
        'liberation sans': { regular: load('LiberationSans-Regular.ttf') },
        'liberation serif': { regular: load('LiberationSerif-Regular.ttf') },
      },
    });
    const heuristic = createHeuristicMeasurer();
    const sample = 'The quick brown fox jumps over the lazy dog while the operator checks each step.';
    const real = measurer.measureText(sample, { font: 'Calibri' }, 11);
    const approx = heuristic.measureText(sample, { font: 'Carlito' }, 11);
    expect(Math.abs(real - approx) / real).toBeLessThan(0.08);
    expect(measurer.measureText('Procedure', { font: 'Carlito', bold: true }, 11)).toBeGreaterThan(
      measurer.measureText('Procedure', { font: 'Carlito' }, 11)
    );
    // Liberation Sans is wider than Carlito for the same text, as Arial is wider than Calibri.
    expect(measurer.measureText(sample, { font: 'Arial' }, 11)).toBeGreaterThan(real);
  });
});
