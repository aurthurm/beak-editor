# @amusendame/beakblock-layout

Layout tree, pagination and field resolution from BeakDoc IR. Print HTML rendering and a
ProseMirror plugin for the editor's Print Layout view.

Part of BeakBlock 2.0 — see `beakblock-2.0-roadmap.md` (section 5E, ADR-1, ADR-2, ADR-5, ADR-6)
and `docs/2.0/contracts.md` (section 7).

## Position on layout authority (ADR-2)

Browser layout is used for interactive editing: the Print Layout view measures the DOM and
draws page boundaries. The server rendition (PDF or DOCX rendered by the server) is the
authoritative artifact. This package produces the layout that drives print HTML and the
editor's page boundaries; CI should compare its page count against the server rendition and
fail on drift.

## API

```ts
import {
  layoutDocument, relayout,
  createHeuristicMeasurer, createDomMeasurer,
  renderPrintHTML, renderPrintToWindow,
  createPaginationPlugin, paginationPluginKey, computePageBreaks,
} from '@amusendame/beakblock-layout';

const layout = layoutDocument(ir, { measurer: createHeuristicMeasurer(), now: new Date() });
layout.pageCount;          // number of pages
layout.pages[0].body;      // LayoutFragment[] (paragraph, tableRows, image, sdtStart, sdtEnd, passthrough)
layout.fieldValues;        // { 's0/3:1': '2', ... } keyed by `${path}:${inlineIndex}`
layout.toc;                // Heading1-3 entries with page numbers

// After an edit that starts at IR block `fromBlockIndex`:
const next = relayout(layout, irAfterEdit, fromBlockIndex);

const html = renderPrintHTML(ir, layout, { watermark: 'DRAFT', controlledCopy: { copyNumber: 3, issuedTo: 'Lab A' } });
renderPrintToWindow(html); // browser only; returns false without a document
```

### Layout tree

- `LayoutResult` — `pages`, `pageCount`, `fieldValues`, `toc`, `sections` (first page and
  page count per section), `resumePoints` (pagination state at each page start, used by relayout).
- `LayoutPage` — `index` (0-based), `number` (1-based display), `sectionId`, `sizePt`,
  `marginsPt`, `header`, `footer`, `body`, `footnotes`, `variant` (`first` | `even` |
  `default`), plus `headerText` and `footerText` (resolved per page).
- `LayoutFragment` — `kind`, `blockIndex`, `path`, `yPt`, `heightPt`, `lines`, `lineRange`,
  `rowRange`, `repeatedHeaderRows`, `continued`, `continues`.

`blockIndex` is the ordinal of the IR leaf block (paragraph, table, image, passthrough) in
document order; controlled-section children count. `path` is the IR path: `s0/3` is section 0,
body block 3; `s0/3/1` is child 1 of an sdt; `s0/3/r2c0.1` is block 1 in row 2, cell 0.

### Measurers

`Measurer` has two methods: `measureText(text, run, sizePt)` and
`lineHeightPt(sizePt, spacing?, font?)`.

- `createHeuristicMeasurer()` is deterministic and DOM-free. It uses per-character advance
  tables derived from Helvetica/Arial metrics (sans) and Times metrics (serif), scaled to
  approximate Carlito (about 0.9 of Arial) and Caladea (about 1.05 of Times). Bold widens by
  about 4-7%. Monospace uses 600/1000 em. These are approximations, not the font programs'
  exact metrics; they are documented here and in `measure.ts`.
- `createDomMeasurer(doc?)` uses canvas `measureText` when a canvas context exists and falls
  back to the heuristic otherwise (Node, jsdom).
- `createFontMeasurer({ fonts, aliases?, lineFactors?, fallback? })` measures with real font
  programs (ADR-6). `fonts` maps a lower-cased family name to `{ regular, bold?, italic?, boldItalic? }`,
  each a `Uint8Array` of a TrueType or OpenType file. Advances are summed per code point from `hmtx`
  (through `cmap` formats 4 and 12) and scaled by size. Line height is single spacing from
  `usWinAscent + usWinDescent` (Word's single-line rule on Windows), then the line rule. Kerning is
  not applied. Bold and italic pick the matching file and fall back to the nearest one. Office names
  resolve through `DEFAULT_ALIASES` (Calibri to Carlito, Cambria to Caladea, Arial to Liberation Sans,
  Times New Roman to Liberation Serif, Courier New to Liberation Mono). Families not supplied go to
  `fallback` (default: the heuristic). Malformed fonts throw at creation, naming the family and variant.
- `parseFontProgram(bytes)` reads one font file: `unitsPerEm`, `advance(codePoint)`, `glyphId(codePoint)`,
  `lineMetrics()` (win ascent and descent, with GDI's external leading as the line gap) and `metrics` (hhea, OS/2 typo and win values,
  and the USE_TYPO_METRICS flag). It throws `FontFormatError` on malformed input. It has no dependencies.

#### Using the font measurer

The package does not read files. Load the bytes yourself, or run the fetch script once:

```bash
pnpm --filter @amusendame/beakblock-layout fetch-fonts
```

The script downloads Carlito, Caladea and Liberation Sans, Serif and Mono (regular, bold, italic and bold
italic) from their upstream repositories into `fonts/`, checks each file against a pinned SHA-256, and writes
`fonts/LICENSES.md` with the OFL texts in `fonts/licenses/`. The `.ttf` files are git-ignored. Run it with
`--force` to download again. Hashes not yet pinned are printed as unverified.

```ts
import { readFile } from 'node:fs/promises';
import { createFontMeasurer } from '@amusendame/beakblock-layout';

const font = (name: string) => readFile(`fonts/${name}`).then((b) => new Uint8Array(b));
const measurer = createFontMeasurer({
  fonts: {
    carlito: {
      regular: await font('Carlito-Regular.ttf'),
      bold: await font('Carlito-Bold.ttf'),
      italic: await font('Carlito-Italic.ttf'),
      boldItalic: await font('Carlito-BoldItalic.ttf'),
    },
  },
});
```

#### Line factors and calibration

`lineFactors` replaces the file's single-line factor (em) for a resolved family. `DEFAULT_LINE_FACTORS` is
empty on purpose: the file metrics are used until a value is calibrated against Word. To calibrate, set up
one paragraph per family and size (for example 10, 11 and 12pt, single spacing) in Word on Windows, export
to PDF, and read the baseline-to-baseline pitch of consecutive lines. Divide by the font size to get the
factor, record the Word version and the font file hash next to it, and only then add it to `lineFactors`.

The file factors are not all equal to the heuristic. Carlito reads 1.22 em (the heuristic uses 1.22).
Caladea reads 1.30 em (the heuristic uses 1.17), so Cambria paragraphs measured with the bundled file are
taller than the heuristic gives. Liberation Sans reads 1.117 and Liberation Serif 1.107 (the heuristic uses 1.15).
Calibrate Caladea first.

Line heights: `auto` is a multiplier (`line: 1.15`, as the IR stores it). Values above 10 with
`auto` are read as OOXML 240ths. `exact` is points. `atLeast` is `max(line, natural height)`.

### Pagination rules

- Greedy line breaking at spaces; a word wider than the line is broken by character; `\n`
  and line-break runs force a line.
- Paragraph spacing before is dropped at the top of a page; spacing after applies to the last part.
- Keep-with-next: a paragraph moves when it and the first lines of the next content do not fit
  (chains are followed up to 8 deep). Keep-lines: the paragraph never splits.
- Widow and orphan control (on unless `widowControl` is false): at least two lines on each side.
- `pageBreakBefore` and page-break runs start a new page. Page-break runs split the paragraph.
- Sections: each section starts a new page with its own page setup. Empty sections still get a page.
- Tables: split only at row boundaries. `cantSplit` rows never split. Header rows (`isHeader`)
  repeat at the top of each continuation page.
- Header and footer per page: `titlePage` gives the first page of a section the `first` set;
  even pages use `even` (falling back to `default`); other pages use `default`. Header height
  pushes the body down; footer height pulls the body end up.

### Fields

Resolved after pagination: `PAGE`, `NUMPAGES`, `SEQ` (counters per identifier in document
order), `REF` (target's SEQ number when it has one, otherwise its plain text), `DOCPROPERTY`
(from `ir.properties`, then `custom`), `DATE` (Word-style `\@` pattern; `now` option), `TOC`
(entries of Heading1-3 paragraphs with their pages, one `text\tpage` line each).

Fields are measured with placeholders (`cachedText`, then `fallback`, then `00`), so pagination
never depends on field values and a single pagination pass is enough. There is no second pass.

### Incremental relayout

`relayout(prev, ir, fromBlockIndex, options)` reuses every page that starts strictly before the
first affected unit, backing up over keep-with-next chains and sdt markers. It re-paginates
from the resume point of the page that contains the change, then resolves fields over the whole
document. It returns a result identical to `layoutDocument(ir)` (tested).

Contract: `ir` may differ from the IR behind `prev` only at or after `fromBlockIndex`. A changed
page setup, header, or footer counts as a change: pass the index of the first block of that section.

### Print HTML

`renderPrintHTML(ir, layout?, options?)` returns a standalone document with one
`<section class="bb-page">` per page, exact point sizes, a named `@page` rule per section, and
`@font-face` hints for Carlito, Caladea and Liberation (with the Office fallbacks). Text is escaped.
Colours, fonts and image sources are validated before they enter a style or attribute (`javascript:`
URLs are dropped; only https and raster data URIs are kept). Options: `title`, `watermark`,
`controlledCopy`.

### Pagination plugin

`createPaginationPlugin({ getLayout?, pageSetup?, pageGapPx?, showHeaders?, measure?, measurer?, modelFont?, modelSizePt?, measureBlock?, injectStyles? })`
accumulates block heights against the content height of `pageSetup` and draws a boundary widget
(`Page X of Y`, gap, next page's header) before each break. Its transactions carry metadata only;
tests assert that the document object and JSON are unchanged.

How heights are measured (`measure`):

- `'block'` (default): the rendered height of each top-level block. Breaks fall between blocks only.
  The measurer is not used. This is the historical behaviour.
- `'model'`: text is wrapped with `measurer` at the page's content width and charged one line height
  per line (`modelFont`, default Carlito; `modelSizePt`, default 11). Block margins are not modelled.
  Each estimated line has a start position, so a paragraph is cut between lines as in `'dom'`; the cut
  points come from the wrap estimate, so they are approximate. Deterministic, and it works without a DOM.
- `'dom'`: the rendered line boxes of each paragraph (`createDomLineMeasurer`). A paragraph that
  crosses a page is cut at the first line that does not fit. Page-break widgets are excluded from the
  measurement, so the plugin's own decorations do not change the result. Without layout (jsdom, a hidden
  editor) it falls back to `'model'`. It re-measures on window resize and when `document.fonts` loads.

Keep rules apply in `'dom'` and `'model'` modes (and to a `measureBlock` override), using the same rules
as the layout engine:

- Widow and orphan control: a paragraph cut across pages keeps at least two lines on each page. It is on
  unless the node's `widowControl` attr is `false`.
- `keepLines` (node attr `true`): the paragraph is never cut. It moves to the next page whole.
- `keepNext` (node attr `true`): the block moves to the next page with the start of the following block
  when the two do not fit on this page but fit on one. Headings keep with next unless `keepNext` is `false`
  (a `heading` node, or a paragraph whose `styleId` is `Heading1` to `Heading9`). Style-level `keepNext`
  is not visible to the plugin; it reads node attrs only.

Block mode has no lines to cut, so it applies none of these rules and is unchanged.

`measureBlock` overrides the mode for tests or custom layouts. `computePageBreaks(view, limitPx, measure, { keepRules? })`
is exported for the same logic. `keepRules` defaults to true; pass `false` to cut at any line and ignore keep flags.
`keepFlagsOf(node)` returns the keep flags the plugin reads from a node.

The print HTML sets each paragraph's `line-height` from the same rule as the layout: the largest text-run
size on the paragraph (the paragraph style size when there is no text), so a 10pt style with 11pt runs gets
the 11pt line. Split paragraphs carry the same `line-height`. A paragraph that mixes sizes gets one value,
so it can differ from the layout by a fraction of a line.

### Loading fonts

`loadFontMeasurer({ fonts, aliases?, lineFactors?, fallback?, fetch?, onError? })` is async. Each family
is a URL (fetched with `fetch`), bytes (`Uint8Array` or `ArrayBuffer`), or `{ regular, bold?, italic?,
boldItalic? }` with any of those. A family that cannot be fetched or parsed is skipped, `onError(family,
variant, error)` is called, and its runs use the fallback (the heuristic). It never throws for one bad family.
Node file paths are not fetched: read the bytes with `fs` and pass them in.

```ts
const measurer = await loadFontMeasurer({
  fonts: { Carlito: { regular: '/fonts/Carlito-Regular.ttf', bold: '/fonts/Carlito-Bold.ttf' } },
  onError: (family, variant, error) => console.warn(family, variant, error),
});
const plugin = createPaginationPlugin({ measure: 'dom', measurer, pageSetup });
```

The same `measurer` should be passed to `layoutDocument` and `renderPrintHTML` so that the editor, the layout
and print use one set of metrics.

### Comparing measurers (fingerprint)

`measurerFingerprint(measurer, samples?)` measures a fixed sample set (`MEASURER_FINGERPRINT_SAMPLES`: the
bundled families, their Office aliases, bold and italic faces, a family that is not bundled, and an empty
string) and returns, per sample, the width in points and the single-line height. Run it on the browser and
on the server with the same font bytes and compare the two lists with a tolerance (about 0.01 pt): the numbers
come from floating-point sums, so exact equality is not guaranteed across engines.

```ts
const server = await loadFontMeasurer({ fonts: { Carlito: carlitoBytes } });
const browser = await loadFontMeasurer({ fonts: { Carlito: '/fonts/Carlito-Regular.ttf' } });
const a = measurerFingerprint(server);
const b = measurerFingerprint(browser);
const mismatches = a.filter((entry, i) => Math.abs(entry.widthPt - b[i].widthPt) > 0.01);
```

Changing the sample set changes every fingerprint, so compare only fingerprints made from the same set.

## Known gaps

- Floating objects, text wrapping around images, and anchored shapes are not laid out.
- Multi-column sections: `pageSetup.columns` is ignored (one column).
- Footnote allocation is simplified: `footnotes` is always empty; footnote references are
  measured as small atoms.
- Line numbers and watermarks in the layout are not modelled (watermarks are print-only).
- Non-`cantSplit` rows are not split inside the row (rows are atomic).
- Page-number restart per section is not supported (`number` runs through the document).
- `lines[].text` shows field placeholders where a field appears; use `fieldValues` or the print HTML
  for resolved text. Split paragraphs in print HTML are rendered as their line text, so field values in
  split paragraphs appear as placeholders.
- Field values are attributed to the page where the paragraph starts, even when the paragraph later splits.
- Passthrough blocks are a fixed 24pt height with their preview text.
- Header and footer fragments are measured with placeholders, so their heights do not change per page.
- The heuristic metrics are approximations; fidelity against the server rendition is the job of the CI page-count check.
- Pagination keep rules are not applied in `'block'` mode, and the plugin does not read style-level `keepNext`,
  `keepLines` or `widowControl` (only node attrs). The layout engine does read them through styles.
- `'model'` cut points are estimated from the wrap, not from rendered lines, so they can land a word away from
  where the browser breaks.
- `createFontMeasurer` does not apply kerning, and its line factors are not yet calibrated against Word (see above).
  The editor and print output use it only when the app passes `measurer` (see "Loading fonts"); the
  default stays the heuristic.

## Performance (heuristic measurer, `src/perf.test.ts`)

Generated document: 1500 top-level blocks (about one table in 25, one Heading1 in 60, 150-190
words per paragraph), 210 pages in this run. Measured in the vitest jsdom environment:

| Operation | Budget | Measured (3 runs, typical) |
|---|---|---|
| Full `layoutDocument` | < 1500 ms | about 100-140 ms |
| `relayout` from the last 5% | < 100 ms | about 8-10 ms |

## Tests

```bash
pnpm --filter @amusendame/beakblock-layout test
```

Suites: `measure.test.ts` (measurers and line rules), `layout.test.ts` (line breaking, keep-with-next,
widow and orphan, page breaks, tables, sections, fields, header variants), `incremental.test.ts`
(relayout equivalence), `print.test.ts` (escaping, page counts, watermark and stamp),
`plugin.test.ts` (plugin non-mutation with injected measurement), `fixtures.test.ts` (the shared rich
SOP fixture), `perf.test.ts`, `fontProgram.test.ts` and `fontMeasurer.test.ts` (synthetic SFNT fonts built in
`src/__fixtures__/sfnt.ts`, so no font files or network are needed), and `fontMeasurer.fonts.test.ts`, which checks
the fetched files and is skipped when `fonts/` is empty. `pagination-keep.test.ts` covers widow/orphan,
keepLines, keepNext and model-mode cuts. `fingerprint.test.ts` covers `measurerFingerprint`. `fontParity.test.ts`
compares bytes, mocked-fetch URLs and `createFontMeasurer` (same fingerprint, same line breaks and page count)
and checks that print line heights match the layout. It is skipped when `fonts/` is empty.

`fixtures.test.ts` imports `@amusendame/beakblock-schema` by relative path because this package does
not declare it as a dependency. Declaring it as a devDependency would remove the relative import.
