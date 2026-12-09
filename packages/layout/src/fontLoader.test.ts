import { describe, expect, it, vi } from 'vitest';

import { buildSyntheticFont, type SyntheticGlyph } from './__fixtures__/sfnt';
import { createFontMeasurer } from './fontMeasurer';
import { createHeuristicMeasurer } from './measure';
import { loadFontMeasurer } from './fontLoader';

const A = 0x41;
const B = 0x42;
const SPACE = 0x20;
const glyphs: SyntheticGlyph[] = [
  { codePoint: A, advance: 600 },
  { codePoint: B, advance: 700 },
  { codePoint: SPACE, advance: 250 },
];
const regular = buildSyntheticFont({ glyphs });

/** A fetch stub that serves the given bodies by URL. Unknown URLs answer 404. */
function fetchStub(bodies: Record<string, Uint8Array>) {
  return vi.fn(async (url: string) => {
    const body = bodies[url];
    if (!body) return new Response('missing', { status: 404 });
    const copy = new Uint8Array(body);
    return new Response(copy.buffer, { status: 200 });
  });
}

describe('loadFontMeasurer', () => {
  it('fetches URLs and measures with the font file', async () => {
    const fetch = fetchStub({ '/fonts/carlito.ttf': regular });
    const measurer = await loadFontMeasurer({ fonts: { Carlito: '/fonts/carlito.ttf' }, fetch });
    expect(fetch).toHaveBeenCalledWith('/fonts/carlito.ttf');
    // (600 + 700) / 1000 * 10 = 13 pt, the same as createFontMeasurer on the same bytes.
    expect(measurer.measureText('AB', { font: 'Carlito' }, 10)).toBeCloseTo(13);
    const direct = createFontMeasurer({ fonts: { carlito: { regular } } });
    expect(measurer.lineHeightPt(10, null, 'Carlito')).toBe(direct.lineHeightPt(10, null, 'Carlito'));
  });

  it('accepts bytes and ArrayBuffers without fetching (Node usage)', async () => {
    const fetch = vi.fn();
    const measurer = await loadFontMeasurer({
      fonts: { Carlito: { regular: new Uint8Array(regular) }, Caladea: regular.buffer.slice(0) as ArrayBuffer },
      fetch,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(measurer.measureText('AB', { font: 'Calibri' }, 10)).toBeCloseTo(13);
    expect(measurer.measureText('AB', { font: 'Cambria' }, 10)).toBeCloseTo(13);
  });

  it('skips a family whose file cannot be fetched and reports it, using the fallback', async () => {
    const onError = vi.fn();
    const fetch = fetchStub({});
    const fallback = createHeuristicMeasurer();
    const measurer = await loadFontMeasurer({
      fonts: { Carlito: '/missing.ttf' },
      fetch,
      onError,
      fallback,
    });
    expect(onError).toHaveBeenCalledWith('Carlito', 'regular', expect.any(Error));
    expect(measurer.measureText('Hello', { font: 'Carlito' }, 11)).toBe(
      fallback.measureText('Hello', { font: 'Carlito' }, 11)
    );
  });

  it('drops a malformed bold file but keeps the regular face', async () => {
    const onError = vi.fn();
    const measurer = await loadFontMeasurer({
      fonts: { Carlito: { regular, bold: new Uint8Array([1, 2, 3, 4]) } },
      onError,
    });
    expect(onError).toHaveBeenCalledWith('Carlito', 'bold', expect.anything());
    expect(measurer.measureText('AB', { font: 'Carlito', bold: true }, 10)).toBeCloseTo(13);
  });

  it('reports a family with no regular face and never throws for one bad family', async () => {
    const onError = vi.fn();
    const measurer = await loadFontMeasurer({
      fonts: { Broken: { bold: regular } as unknown as { regular: Uint8Array }, Carlito: regular },
      onError,
    });
    expect(onError).toHaveBeenCalledWith('Broken', 'regular', expect.any(Error));
    expect(measurer.measureText('AB', { font: 'Carlito' }, 10)).toBeCloseTo(13);
  });

  it('uses aliases, so Calibri resolves to the bundled Carlito file', async () => {
    const measurer = await loadFontMeasurer({ fonts: { carlito: regular } });
    expect(measurer.measureText('A', { font: 'Calibri' }, 10)).toBeCloseTo(6);
  });
});
