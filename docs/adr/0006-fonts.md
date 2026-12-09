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
- **Parity, automated (Node, 2026-12-09).** `fontParity.test.ts` loads the bundled families three ways: from bytes
  (`createFontMeasurer` and `loadFontMeasurer`), from URLs through a mocked `fetch` serving the same bytes, and
  checks that `measurerFingerprint` is identical for all three. It also checks that the layout gives the same
  line breaks and page count from bytes and from URLs, and that print HTML line heights equal the layout's.
  That check found a real mismatch: print took the paragraph style size for `line-height`, while the layout
  charges each line at its largest run size (Word's rule). Print now uses the layout's rule, and split
  paragraphs carry a `line-height` too. Print output changes for paragraphs whose runs are larger than their style.
- **Not done:** the browser canvas against the server renderer. `measurerFingerprint` is the tool for it, but
  no browser run has been made. The automated tests cannot show that a browser's font engine agrees with these
  files.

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
- Pagination applies widow/orphan control (two lines each side), `keepLines` and `keepNext` in `'dom'` and
  `'model'` modes, using the node attrs. The keep rules are unit-tested only. Earlier Chrome checks of the
  pagination plugin were made before these rules, so break positions in the browser may now differ.

## Follow-ups

- **Calibrate Word line factors.** Set `lineFactors` (and eventually `DEFAULT_LINE_FACTORS`) only from measured
  Word output: a document with one paragraph per family and size (for example 10, 11 and 12pt, single spacing),
  saved to PDF from Word on Windows, with the baseline pitch read from the PDF. Record the factor, the Word
  version and the file hash next to the value. Caladea (1.30 em in the file) is the first suspect. Do not set a
  factor from a file value alone.
- **Decide whether to commit the font binaries.** The 20 `.ttf` files (12 Liberation, 8 Carlito and Caladea)
  total about 7.2 MB, plus three licence texts. The OFL allows redistribution with the licence text. Committing them
  removes the fetch step; keeping them out keeps the repository small. Until decided, `fonts/*.ttf` is ignored.
- **Run the browser parity check.** In the browser, load the same files with `loadFontMeasurer` and compare
  `measurerFingerprint` with the server's (same bytes, tolerance about 0.01 pt). Record the result here.
  The Node side is automated (see Parity above).
- Apply pair kerning if Word's kerning setting is carried in the IR.

## References

- `packages/schema/src/styles.ts` (`FONTS`, `FONT_FALLBACKS`)
- `packages/export-docx/README.md` (`DEFAULT_FONT_MAP`)
- `packages/layout/README.md` (Measurers)
- `packages/layout/src/fontMeasurer.ts`, `packages/layout/src/fontProgram.ts`, `packages/layout/scripts/fetch-fonts.mjs`
