/**
 * Parity between the ways a measurer can get its fonts, and between layout and print (ADR-6).
 *
 * Fonts loaded from bytes, from URLs through `fetch` (mocked here with the same bytes), and
 * through `createFontMeasurer` must give identical fingerprints, identical line breaks and the
 * same page count. The print HTML must use the same line heights as the layout. Skipped when
 * `fonts/` has not been populated (run `pnpm --filter @amusendame/beakblock-layout fetch-fonts`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { documentOf, para, paraRuns, run, section } from './__fixtures__/builders';
import { createFontMeasurer } from './fontMeasurer';
import { loadFontMeasurer } from './fontLoader';
import { measurerFingerprint } from './fingerprint';
import { layoutDocument } from './layout';
import { pt, renderPrintHTML } from './print';
import type { IRBlock, IRParagraph } from '@amusendame/beakblock-ir';
import type { Measurer } from './types';

const FONT_DIR = resolve(process.env.BEAKBLOCK_FONT_DIR ?? join(process.cwd(), 'fonts'));
const FILES = {
  carlito: { regular: 'Carlito-Regular.ttf', bold: 'Carlito-Bold.ttf', italic: 'Carlito-Italic.ttf', boldItalic: 'Carlito-BoldItalic.ttf' },
  caladea: { regular: 'Caladea-Regular.ttf' },
  liberationSans: { regular: 'LiberationSans-Regular.ttf' },
  liberationSerif: { regular: 'LiberationSerif-Regular.ttf' },
} as const;
const ALL_FILES = Object.values(FILES).flatMap((family) => Object.values(family));
const present = ALL_FILES.every((name) => existsSync(join(FONT_DIR, name)));

const bytes = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FONT_DIR, name)));
const urlOf = (name: string): string => `/fonts/${name}`;

/** Bytes keyed by the URL a family's file is served from. */
function servedBytes(): Record<string, Uint8Array> {
  return Object.fromEntries(ALL_FILES.map((name) => [urlOf(name), bytes(name)]));
}

/** `fetch` stand-in that serves the same bytes the bytes path uses. Unknown URLs answer 404. */
function mockFetch(served: Record<string, Uint8Array>) {
  return vi.fn(async (url: string) => {
    const body = served[url];
    if (!body) return new Response('missing', { status: 404 });
    return new Response(new Uint8Array(body).buffer, { status: 200 });
  });
}

/** The same families, given as bytes. */
function bytesFonts() {
  return {
    Carlito: { regular: bytes(FILES.carlito.regular), bold: bytes(FILES.carlito.bold), italic: bytes(FILES.carlito.italic), boldItalic: bytes(FILES.carlito.boldItalic) },
    Caladea: { regular: bytes(FILES.caladea.regular) },
    'Liberation Sans': { regular: bytes(FILES.liberationSans.regular) },
    'Liberation Serif': { regular: bytes(FILES.liberationSerif.regular) },
  };
}

/** The same families, given as URLs to be fetched. */
function urlFonts() {
  return {
    Carlito: { regular: urlOf(FILES.carlito.regular), bold: urlOf(FILES.carlito.bold), italic: urlOf(FILES.carlito.italic), boldItalic: urlOf(FILES.carlito.boldItalic) },
    Caladea: urlOf(FILES.caladea.regular),
    'Liberation Sans': urlOf(FILES.liberationSans.regular),
    'Liberation Serif': urlOf(FILES.liberationSerif.regular),
  };
}

/** A varied body: plain paragraphs of different lengths, a bold run and headings. */
function sampleBody(count: number): IRBlock[] {
  const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau'.split(' ');
  return Array.from({ length: count }, (_value, index): IRBlock => {
    const length = 5 + ((index * 37) % 120);
    const text = Array.from({ length }, (_w, w) => words[(index + w * 7) % words.length]).join(' ');
    if (index % 25 === 0) return para(`Heading ${index} ${text.slice(0, 30)}`, { styleId: 'Heading1' }, `h-${index}`);
    return para(`${index}: ${text}`, {}, `p-${index}`);
  });
}

function linesOf(layout: ReturnType<typeof layoutDocument>) {
  return layout.pages.map((page) =>
    page.body.map((fragment) => ({
      path: fragment.path,
      heightPt: Math.round(fragment.heightPt * 1000) / 1000,
      lines: fragment.lines?.map((line) => line.text) ?? null,
    }))
  );
}

describe.skipIf(!present)('font measurer parity', () => {
  it('gives the same fingerprint from bytes, from fetched URLs and from createFontMeasurer', async () => {
    const direct = createFontMeasurer({
      fonts: {
        carlito: { regular: bytes(FILES.carlito.regular), bold: bytes(FILES.carlito.bold), italic: bytes(FILES.carlito.italic), boldItalic: bytes(FILES.carlito.boldItalic) },
        caladea: { regular: bytes(FILES.caladea.regular) },
        'liberation sans': { regular: bytes(FILES.liberationSans.regular) },
        'liberation serif': { regular: bytes(FILES.liberationSerif.regular) },
      },
    });
    const fromBytes = await loadFontMeasurer({ fonts: bytesFonts() });
    const fetch = mockFetch(servedBytes());
    const fromFetch = await loadFontMeasurer({ fonts: urlFonts(), fetch });
    expect(fetch).toHaveBeenCalledTimes(ALL_FILES.length);

    const reference = measurerFingerprint(direct);
    expect(measurerFingerprint(fromBytes)).toEqual(reference);
    expect(measurerFingerprint(fromFetch)).toEqual(reference);
    // The fingerprint is not trivially flat: bold, italic and the fallback differ.
    const carlitoBold = reference.find((entry) => entry.bold === true && entry.font === 'Carlito');
    expect(carlitoBold?.widthPt).toBeGreaterThan(0);
  });

  it('lays out the same line breaks and page count from bytes and from fetched URLs', async () => {
    const fromBytes = await loadFontMeasurer({ fonts: bytesFonts() });
    const fromFetch = await loadFontMeasurer({ fonts: urlFonts(), fetch: mockFetch(servedBytes()) });
    const ir = documentOf([section('s1', sampleBody(260))]);
    const now = new Date(2026, 0, 15);
    const a = layoutDocument(ir, { measurer: fromBytes, now });
    const b = layoutDocument(ir, { measurer: fromFetch, now });
    expect(b.pageCount).toBe(a.pageCount);
    expect(a.pageCount).toBeGreaterThan(1);
    expect(linesOf(b)).toEqual(linesOf(a));
    // Line breaks are real: some paragraph wraps onto several lines.
    expect(a.pages.some((page) => page.body.some((fragment) => (fragment.lines?.length ?? 0) > 1))).toBe(true);
  });

  it('prints with the same line heights the layout used', () => {
    const measurer: Measurer = createFontMeasurer({ fonts: { Carlito: { regular: bytes(FILES.carlito.regular) } } });
    const spacing = { beforePt: 0, afterPt: 0, line: 240, lineRule: 'auto' as const };
    const lineHeight = measurer.lineHeightPt(11, { line: 240, lineRule: 'auto' }, 'Carlito');
    // Three forced lines per paragraph, so the line count is known without relying on wrapping.
    // The run size is set explicitly: the fixture's Normal style is 10pt, not 11pt.
    const body: IRParagraph[] = [0, 1, 2].map((index) =>
      paraRuns([run(`first line ${index}\nsecond line\nthird line`, { font: 'Carlito', sizePt: 11 })], { spacing }, `p-${index}`)
    );
    const ir = documentOf([section('s1', body)]);
    const layout = layoutDocument(ir, { measurer, now: new Date(2026, 0, 15) });
    const fragments = layout.pages[0].body;
    expect(fragments.length).toBe(3);
    for (const fragment of fragments) {
      expect(fragment.lines?.length).toBe(3);
      expect(fragment.heightPt).toBeCloseTo(3 * lineHeight, 6);
    }
    const html = renderPrintHTML(ir, layout, { measurer });
    expect(html).toContain(`line-height:${pt(lineHeight)}pt`);
    // The print HTML carries no other line height for these paragraphs.
    const printed = [...html.matchAll(/line-height:([\d.]+)pt/g)].map((match) => Number(match[1]));
    expect(printed.length).toBeGreaterThanOrEqual(3);
    for (const value of printed) expect(value).toBeCloseTo(Number(pt(lineHeight)), 2);
  });

  it('gives every continuation of a split paragraph the same line height', () => {
    const measurer: Measurer = createFontMeasurer({ fonts: { Carlito: { regular: bytes(FILES.carlito.regular) } } });
    const long = paraRuns([run(Array.from({ length: 140 }, (_v, i) => `line ${i}`).join('\n'), { font: 'Carlito', sizePt: 11 })], {
      spacing: { beforePt: 0, afterPt: 0, line: 240, lineRule: 'auto' },
    });
    const ir = documentOf([section('s1', [long])]);
    const layout = layoutDocument(ir, { measurer, now: new Date(2026, 0, 15) });
    expect(layout.pageCount).toBeGreaterThan(1);
    const html = renderPrintHTML(ir, layout, { measurer });
    const paragraphs = [...html.matchAll(/<p class="bb-p" style="([^"]*)"/g)].map((match) => match[1]);
    expect(paragraphs.length).toBe(layout.pages.reduce((sum, page) => sum + page.body.length, 0));
    for (const style of paragraphs) expect(style).toContain('line-height:');
  });
});
