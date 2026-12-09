# ADR-0006: Fonts

- **Status:** Accepted (initial)
- **Date:** 2026-10-22
- **Roadmap:** ADR-6, section 4

## Context

Text width drives pagination. If the editor, the print output and the DOCX reader use different fonts,
page breaks drift, even when the layout engine is correct. System fonts differ between machines.

## Options

1. Use whatever system fonts the viewer has. Simplest, but drift between machines is guaranteed.
2. Bundle metric-compatible fonts: Carlito (Calibri), Caladea (Cambria), and Liberation Sans, Serif and
   Mono (Arial, Times New Roman, Courier New). Same metrics, so the same breaks on screen and in print.

## Decision

Option 2 is the target. The current state:

- The style sheet names the metric-compatible families (`FONTS` and `fontStack` in
  `@amusendame/beakblock-schema`) with fallbacks.
- The DOCX writer maps the bundled names to Office names by default (`DEFAULT_FONT_MAP`: Carlito to Calibri,
  Caladea to Cambria, Liberation Sans to Arial, Liberation Serif to Times New Roman, Liberation Mono to
  Courier New). Set `fontMap: {}` to keep the bundled names.
- Print HTML declares `@font-face` hints for the three families.
- The heuristic measurer (`createHeuristicMeasurer`) uses approximate advance tables scaled from Arial and
  Times (Carlito about 0.9 of Arial, Caladea about 1.05 of Times). It is the fallback for unknown families.
- `createFontMeasurer` (`packages/layout/src/fontMeasurer.ts`) measures with the real font programs. Advances
  are summed per code point from `hmtx`, through the `cmap` lookup (formats 4 and 12). Line height is single
  spacing from `usWinAscent + usWinDescent`, which is how Word on Windows measures single lines, then the
  paragraph's line rule. The reader is `packages/layout/src/fontProgram.ts`: dependency-free, bounds-checked,
  and it throws `FontFormatError` on malformed input. Kerning is not applied.
- Office names resolve through `DEFAULT_ALIASES` (Calibri to Carlito, Cambria to Caladea, Arial and Helvetica
  to Liberation Sans, Times New Roman to Liberation Serif, Courier New to Liberation Mono).
- `packages/layout/scripts/fetch-fonts.mjs` (`pnpm --filter @amusendame/beakblock-layout fetch-fonts`) downloads
  the 12 Liberation files, Carlito and Caladea (Regular, Bold, Italic, Bold Italic) and their licence texts into
  `packages/layout/fonts/`. Upstream URLs are pinned to commits (Google Fonts and Caladea) or to the Liberation
  2.1.5 release tarball. Each file is checked against a pinned SHA-256. The script writes `fonts/LICENSES.md`.
- **Font files are not committed.** `fonts/.gitignore` ignores `*.ttf`. Unit tests use synthetic fonts and do
  not need the network. One test reads the fetched files and is skipped when they are absent.
- **Finding, not yet acted on:** the file metrics differ from the heuristic's line factors. Carlito reads 1.22 em,
  matching the heuristic. Caladea reads 1.30 em, against the heuristic's 1.17. Liberation Sans reads 1.117 and
  Liberation Serif 1.107, against 1.15 in the heuristic. Caladea's larger value means Cambria lines measured with
  the bundled file will be taller than the heuristic gives.
- **Wired, opt-in (2026-12-09).** `loadFontMeasurer` (`src/fontLoader.ts`) loads the font files asynchronously
  and returns a measurer with the heuristic as fallback. `layoutDocument`, `relayout`, `renderPrintHTML` and
  `createPaginationPlugin` all take a `measurer`, and every line height goes through it (paragraph breaking
  included). The default is still the heuristic, so nothing changes until an app passes a measurer. Pagination
  can also measure with `measure: 'model'` (text wrapped by the measurer) or `measure: 'dom'` (rendered line
  boxes, with the model as fallback when there is no layout). See "How to opt in" below.
- `DEFAULT_LINE_FACTORS` is empty. No Word measurement is in the repository, so no factor is set.
- The metric parity test (browser against the server renderer) has not been run.

## How to opt in

Load the font files, then pass the measurer to every consumer that must agree on breaks:

```ts
import {
  createPaginationPlugin,
  layoutDocument,
  loadFontMeasurer,
  renderPrintHTML,
} from '@amusendame/beakblock-layout';

const measurer = await loadFontMeasurer({
  fonts: {
    Carlito: { regular: '/fonts/Carlito-Regular.ttf', bold: '/fonts/Carlito-Bold.ttf', italic: '/fonts/Carlito-Italic.ttf', boldItalic: '/fonts/Carlito-BoldItalic.ttf' },
    Caladea: { regular: '/fonts/Caladea-Regular.ttf', bold: '/fonts/Caladea-Bold.ttf' },
  },
  onError: (family, variant, error) => console.warn('font not used', family, variant, error),
});

const layout = layoutDocument(ir, { measurer });
const html = renderPrintHTML(ir, layout, { measurer });
const pagination = createPaginationPlugin({
  getLayout: () => layout,
  pageSetup: ir.sections[0].pageSetup,
  measure: 'dom', // 'block' (default), 'model' or 'dom'
  measurer,
});
```

In Node, read the bytes with `fs.readFile` and pass a `Uint8Array` instead of a URL. Families that are not
supplied, or that fail to load or parse, are measured by the heuristic, and `onError` says which.

`measure` choices for the pagination plugin: `'block'` keeps the rendered block heights (no measurer used);
`'model'` estimates with the measurer and needs no DOM; `'dom'` cuts paragraphs at rendered line boxes and falls
back to `'model'` when the editor is not laid out. Calibrated line factors are not set by default (see the
Follow-ups), so opting in changes the metrics to the font files' own values, not to Word's.

## Consequences

- Office users see Calibri and Cambria in Word. LibreOffice users see Carlito and Caladea, which have the same
  metrics, so page counts should match. The fidelity report uses LibreOffice, so it tests this assumption.
- Until apps opt in (see "How to opt in") and the line factors are calibrated against Word, line breaks
  and line heights can differ from Office, most visibly for Cambria (Caladea), where the file's line height
  is larger than the heuristic's. The default editor and print output still use the heuristic.
- The DOM line-box mode (`measure: 'dom'`) is covered by unit tests with mocked rectangles only. It has not
  been run in a browser, so the mid-paragraph widget placement and `posAtCoords` mapping are unverified.

## Follow-ups

- **Calibrate Word line factors.** Set `lineFactors` (and eventually `DEFAULT_LINE_FACTORS`) only from measured
  Word output: a document with one paragraph per family and size (for example 10, 11 and 12pt, single spacing),
  saved to PDF from Word on Windows, with the baseline pitch read from the PDF. Record the factor, the Word
  version and the file hash next to the value. Caladea (1.30 em in the file) is the first suspect. Do not set a
  factor from a file value alone.
- **Decide whether to commit the font binaries.** The 20 `.ttf` files (12 Liberation, 8 Carlito and Caladea)
  total about 7.2 MB, plus three licence texts. The OFL allows redistribution with the licence text. Committing them
  removes the fetch step; keeping them out keeps the repository small. Until decided, `fonts/*.ttf` is ignored.
- **Run the font metric parity test** (browser canvas against the server renderer) and record the result here.
  The canvas measurement and `createFontMeasurer` should agree within a small tolerance for the same font files.
- Apply pair kerning if Word's kerning setting is carried in the IR.

## References

- `packages/schema/src/styles.ts` (`FONTS`, `FONT_FALLBACKS`)
- `packages/export-docx/README.md` (`DEFAULT_FONT_MAP`)
- `packages/layout/README.md` (Measurers)
- `packages/layout/src/fontMeasurer.ts`, `packages/layout/src/fontProgram.ts`, `packages/layout/scripts/fetch-fonts.mjs`
