# Study: how GenOffice Docs edits Word files, and what BeakBlock should take from it

- **Date:** 2026-12-09
- **Subject:** [genspark-ai/genoffice](https://github.com/genspark-ai/genoffice) at commit `347d901` (Apache-2.0)
- **Scope:** the Docs word processor (`apps/docs`), its DOCX engine (`packages/docx-engine`), font metrics
  (`packages/font-metrics`), the zip guard (`packages/zip-gate`) and the validation tooling. Sheets, Slides, PDF and
  the desktop shell were not studied.

## 1. Summary

GenOffice Docs is a Tiptap (ProseMirror) editor on top of a 70,000-line DOCX engine. Its core rule: **the original
`.docx` is the source of truth.** The editor is a view onto it. On save, only the paragraphs that changed are
regenerated and spliced into the original `document.xml`. Every other byte of the package is copied unchanged.

BeakBlock takes the opposite approach on purpose. `BeakDocument` is canonical (ADR-0004), and DOCX is an export
target written fresh from the IR. That fits BeakBlock's aims: controlled documents, server-side checks, deterministic
releases. This study does **not** recommend giving that up. It recommends adding a *source fidelity layer*: when a
document came from DOCX, keep enough of the original to write unchanged content back exactly. ADR-0004 already asks
for this ("anything the IR cannot represent must be carried by `source.raw` or be a reported loss"). Today that rule
is broken in two ways, shown in section 4.

## 2. How GenOffice Docs works, end to end

### 2.1 Open

```
.docx bytes ─► zip-gate: declared sizes and inflate ratio checked before anything is inflated
           ─► original archived by hash, never written
           ─► parseDocx: top-level w:body children (w:p, w:tbl, w:sdt, …) become Block[]
           ─► blocksToPmDoc: Block[] become a Tiptap document
```

Each `Block` (`packages/docx-engine/src/types.ts`) carries its origin:

| Field | Meaning |
| --- | --- |
| `docxIndex` | Index of the element in the original `<w:body>`. `null` for blocks made in the editor. This is the patch anchor. |
| `originalXml` | The exact original XML of the element. |
| `rawPPr` | The exact original `<w:pPr>`. Reused verbatim, or merged with edited fields, so `keepNext`, tabs, paragraph-mark properties and `pPrChange` survive edits. |
| `runs[].rawRPr` | The exact original `<w:rPr>` of each run. Rebuilt only for fields that changed (`mergeRPrModel`), so double underline, theme colours and all four `rFonts` slots survive. |
| `type: 'passthrough'` | Anything not modelled. Shown as a read-only preview, written back from `originalXml`. |

The same "keep the raw slice, merge only what changed" rule applies at every level: block, paragraph properties,
run properties, content-control shells (`sdtShell.openXml/closeXml`), bookmarks and comment range ends.

### 2.2 The Tiptap schema

The document is flat: `doc: block+`. There are no section or page nodes; sections, headers and footers live beside
the document. Main nodes (`apps/docs/src/renderer/editor/extensions.ts`, `marks.ts`):

- Text blocks: `docParagraph`, `docHeading`, `docListItem`. They share `anchorAttrs`: `docxIndex`, `styleId`,
  bookmarks, comment range ends, and the paragraph format (alignment, spacing, line rule, indents, borders…).
- `docTable`, `docTableRow`, `docTableCell`, `docTableHeader`, `docNestedTable`.
- `docProtected`: one atom for images, charts, SmartArt, OLE and other passthrough content. It has about 60
  display attributes so the preview looks like Word's rendering, while the bytes stay untouched.
- Inline: `docInlineImage`, `docInlineMath`, `docNoteRef`, `docRuby`, `hardBreak`.
- Marks: `docTextStyle` (all run properties), `ins`/`del`/`rprChange` (tracked changes), `comment`, `link`,
  `refField`, `instrField`, `docRangeBookmark`.
- About 30 decoration-only extensions (pagination gaps, tab stops, drop caps, borders, search, spelling). They
  change what is drawn, never the document.

### 2.3 Save: dirty detection by signature

`pmDocToSavePlan(doc, originalBlocks)` (`editor/convert.ts`) walks the Tiptap document and turns each node back into
a block. It then compares `signatureOfGenerated(block)` with `signatureOfBlock(original)`. Each signature is a
normalised JSON of type, style, list, format, runs, bookmarks and revision state.

- Same signature: emit `{ kind: 'original', docxIndex }`. The engine copies the original bytes.
- Different signature: emit `{ kind: 'generated', block }`. The engine builds new XML, merged into `rawPPr`/`rawRPr`.
- New tables, images and charts: `{ kind: 'xml' | 'image' | 'chart' }` fragments.

The editor does not need to track transactions. Undoing an edit makes the signature equal again, and the original
bytes come back. `saveDocx` (`docx-engine/src/patch.ts`) then:

1. returns `originalBytes` unchanged when nothing changed;
2. otherwise joins the parts in order: `documentXml.slice(0, bodyStart) + parts + documentXml.slice(bodyEnd)`;
3. re-homes "opaque regions" (bookmarks, permission ranges, comments between elements) next to the block they
   belonged to;
4. adds relationships and media only for new content, and removes parts that are no longer referenced;
5. repacks the zip, copying every other entry as stored bytes (`zip-splice.ts`). It never inflates and deflates
   them again.

### 2.4 Pagination

The editor is one continuous ProseMirror view. Pagination (`renderer/pagination-*.ts`, about 8,700 lines) measures
the rendered DOM and inserts **widget decorations** at page cuts: bottom margin, grey gap, next top margin. Blocks
that cross a page are re-sliced at DOM line boxes. `keepNext`, widow control and table-row rules come from the
parser. A pass restarts at the first page that can change, as Word does.

Line height comes from real font tables (`packages/font-metrics`: sfnt and woff2 parsing, advance widths), not
estimates. Each font gets a line factor measured against Word (`line-factors.json`, with source notes such as
"Word paces 18pt Algerian at 23.7pt"). Metric-compatible fonts are bundled.

### 2.5 "Word truths": how fidelity is kept honest

`docs/word-truths-coverage.md` lists 197 sections of observed Word behaviour (808 truths). Each one is backed by a
fixture: 125 pure tests and 47 rendering tests with 1,180 cases. Known bugs are marked failing tests. CI fails when a
recent truth has no fixture. Separately, `tools/ooxml-validate` checks output against the ISO/IEC 29500
Transitional schemas with `xmllint`. Its `--base original edited` mode reports only the violations an edit added.
(GenOffice runs this for `.pptx`; the same idea applies to `.docx`.)

### 2.6 AI editing

The model sends flat `{ op, target, ...fields }` records (`renderer/ai/ops.ts`). A registry checks the whole batch
first, then applies it as **one** ProseMirror transaction, so a single undo reverts it. Fields work as patches: a
present key sets the value, `null` clears it, an absent key leaves it alone. AI ops never touch `docxIndex`. Changed
nodes become dirty through the normal signature check. Edits can be recorded as tracked changes.

## 3. Side by side

| Concern | GenOffice Docs | BeakBlock 2.0 today |
| --- | --- | --- |
| Source of truth | The original `.docx` | `BeakDocument` (ADR-0004) ✔ keep |
| Import | Every block anchored to its original XML | IR built from the DOM; only unsupported elements keep XML (`passthrough`) |
| Export of unchanged content | Original bytes | Generated again from the IR |
| Run and paragraph properties outside the model | Kept through `rawRPr` and `rawPPr` | **Lost without a report** (§4.2) |
| Parts referenced by preserved content (charts, SmartArt, OLE, custom XML) | Copied byte for byte | **Dropped; the reference is left dangling** (§4.1) |
| Zip safety | Size and ratio limits before inflating | **None** (§4.3) |
| Dirty detection | Signature of model against original | Not needed today (always regenerated) |
| Text measurement | Real font tables plus measured Word line factors | Approximate Arial and Times tables (ADR-0006) |
| Fidelity evidence | Word-truth ledger, schema validation with `--base` | 20-document synthetic corpus, page-count match with LibreOffice |
| AI | Op batches, one transaction, can be tracked | Policy-checked, attributed tracked proposals ✔ stronger for QMS, keep |
| Governance (locked sections, server checks, releases) | None | ✔ BeakBlock's main strength |

## 4. Defects found in BeakBlock while doing this study

Reproduced on `main` (4abf773): a small `.docx` built in memory, run through `importDocx`, then
`exportDocxWithReport`.

### 4.1 Preserved charts, SmartArt and OLE objects corrupt the exported file (high)

The importer keeps the `<w:drawing>` of a chart as passthrough XML, including `<c:chart r:id="rId9"/>`. The
exporter writes a new package with its own relationships (`rId1`–`rId4`). There is no `rId9` and no
`word/charts/chart1.xml`. The export reports **no losses**. Word shows "unreadable content" and drops or repairs
the object. The same applies to anything in passthrough that points to another part: diagrams, OLE objects,
embedded packages, `altChunk`, custom XML.

### 4.2 Run and paragraph properties are changed without a report (medium)

Input run: `w:u w:val="double"`, `rFonts ascii="Calibri" eastAsia="SimSun"`, `color val="FF0000" themeColor="accent1"`.
Output run: single underline, all four font slots set to `Calibri`, `themeColor` gone. Nothing appears in the loss
report. This breaks ADR-0004 and the "reported losses only" exit in phase 6. For Chinese, Japanese and Korean SOPs,
overwriting the `eastAsia` font changes how the text looks.

### 4.3 No limits when unzipping (security, medium)

`readPackage` calls `fflate.unzipSync` on whatever it receives. A small crafted `.docx` can expand to gigabytes and
exhaust the memory of a server that imports uploaded SOPs. The library itself positions server-side checking as a
release gate.

## 5. What to adopt, in order

The guardrails: BeakBlock stays a framework-neutral **library**, `BeakDocument` stays canonical, governance stays
server-checked, and export stays deterministic. Everything below is additive and opt-in where it changes
behaviour.

### P0: make the existing promise true (small, no API change)

1. **Carry referenced parts with passthrough.** When importing, collect the `r:id`, `r:embed` and `r:link` values in
   a passthrough fragment, together with the target parts and their own relationships, recursively. Store them on
   the IR block (for example `IRPassthrough.parts`). On export, add them with fresh relationship ids, rewrite the ids
   inside the fragment, and add the content types. If a part is missing, report `passthrough-part-missing`; never
   leave a dangling id. Add a conformance test: every `r:id` in every exported part must resolve.
2. **Zip guard.** Check declared entry sizes, total uncompressed size, compression ratio and entry count before
   inflating (GenOffice's `zip-gate` is a good model). Use limits that can be configured, and add security tests
   with a crafted archive.
3. **Report every property the model drops.** Until 5.2 lands, compare each imported `rPr` and `pPr` with what the
   model kept, and report `run-property-dropped` or `paragraph-property-dropped` with the property names.

### P1: source fidelity layer (the main lesson from GenOffice)

4. **Origin anchors in the IR.** Add an optional `source.ooxml` to IR paragraphs, tables and runs: the original
   XML, `rawPPr` and `rawRPr`, plus a hash of the originating package. Imported documents keep these through the
   editor as hidden node attributes, the way `docxIndex` is kept in GenOffice.
5. **Merge instead of rewrite.** In the writer, when a block has `source.ooxml`, merge only the fields that changed
   into the raw `pPr` and `rPr`. Unknown children stay as they were. This alone fixes 4.2.
6. **Splice export mode.** `exportDocx(ir, { basePackage })`: if a block's signature matches its origin, write the
   original XML; otherwise generate it. Copy every untouched part of the base package as stored bytes. Keep today's
   clean-room writer as the default, so releases stay deterministic and policy-checked. Splice mode is for
   "edit a customer's Word file and give it back".
7. **Signature-based dirty detection**, as in `pmDocToSavePlan`. It also gives an accurate "N paragraphs changed"
   summary for the review package, at no extra cost.

### P2: layout fidelity (the gaps ADR-0006 already lists)

8. Bundle the metric-compatible fonts and measure with real advance widths from the font files instead of the
   approximate Arial and Times tables. A measured line factor per font for Word's "single" spacing fixes most page
   drift in long documents.
9. Add a DOM line-box measurer for the editor (`createDomMeasurer` exists). Slice blocks that cross a page at line
   boxes, so the screen matches print.

### P3: fidelity evidence

10. A **Word truths ledger**: one dated entry per observed Word behaviour, each tied to a fixture, with known bugs as
    failing tests, and a CI check that new entries have fixtures. This extends the existing `KNOWN_BUGS` pattern.
11. **Schema validation of exported DOCX** against the ISO/IEC 29500 Transitional XSDs with `xmllint`, including a
    `--base` mode for splice exports. Run it on the corpus in CI.
12. Add real, anonymised Word files to the corpus. A synthetic corpus cannot contain the content (charts, theme
    fonts, East Asian text) that caused 4.1 and 4.2.

### Worth reading, not copying

- Flat AI op batches applied in one transaction with patch semantics (`ai/ops.ts`) fit as the transport *under*
  BeakBlock's policy-checked AI layer. Keep BeakBlock's attribution and proposal model.
- One command id per action, shared by the ribbon, menus and context menu and enforced in CI
  (`tools/check-docs-commands.mjs`). BeakBlock's command registry is already built this way. A lint rule like
  theirs would keep it so.
- Pagination as decorations over one continuous view, not page nodes. This matches BeakBlock's `pagination-plugin`
  and confirms that choice.

### Not to adopt

- The `.docx` as the source of truth. It conflicts with controlled documents, server-side policy and immutable
  releases.
- The app-sized schema (about 60 attributes on `docProtected`, 9,000-line extension files). BeakBlock is a library;
  keep node specs small and put Office fidelity in `source.ooxml`, not in node attributes.
- Electron, the desktop shell and the per-app renderers.

## 6. Implementation status (branch `feat/docx-source-fidelity`, 2026-12-09)

| # | Recommendation | Status |
| --- | --- | --- |
| 1 | Carry referenced parts with passthrough | ✅ `IRPassthrough.rels`/`parts`; conformance check that every `r:*` id resolves, over the corpus and a chart round trip |
| 2 | Zip guard | ✅ `zipGuard.ts`: declared and actual size caps, ratio, CRC-32, encryption, unsafe paths |
| 3 | Report dropped properties | ✅ `run-property-unmodelled`, `paragraph-property-unmodelled`, `run-property-dropped` |
| 4 | Origin anchors in the IR | ✅ `IRSource.ooxml` (raw `pPr`, raw `rPr` per run, snapshot, index, package hash, signature) |
| 5 | Merge instead of rewrite | ✅ `sourceMerge.ts`; unchanged groups byte-identical, edits in schema order; runs aligned by common prefix and suffix |
| 6 | Splice export mode | ✅ `spliceDocx(ir, basePackage)`; nested rows, cells, cell paragraphs and content controls; header and footer parts spliced paragraph by paragraph; every section's `sectPr` kept unless changed (see status.md for the remaining limits) |
| 7 | Signature-based dirty detection | ✅ `packages/ir/src/signature.ts`, used by splice |
| 8 | Real font metrics | 🟡 `loadFontMeasurer` and `createFontMeasurer`; layout, print and the pagination plugin take a `measurer`. `measurerFingerprint` compares measurers: the Chrome and Node fingerprints of the Office SOP demo matched on all 12 samples (within 0.01 pt), and `fontParity.test.ts` checks bytes against fetch loading and print against layout line heights. The demo also renders the editor in Carlito at 11 pt (`@font-face` from `app/api/fonts`), so the editor and the layout engine agree on 4 pages. Import now resolves paragraph spacing per attribute through the style chain and `w:docDefaults` (default font and size too), as Word does. Cell paragraphs also take the table style's paragraph spacing, under the paragraph style chain, and a default paragraph style whose id is not `Normal` (WPS writes `1`) is recorded in `StyleSheet.defaultParagraph` and used by layout. Against page counts saved by Word or WPS in real documents the heuristic layout matches 4 of 5 exactly (2, 4, 8 and 26 pages) and gives 81 for an 82-page Word document. Still open: line factors calibrated in Word itself (needs Word) |
| 9 | DOM line-box measurer in the editor | ✅ `createDomLineMeasurer` and `measure: 'dom'` (default in the Office SOP demo). Paragraphs are cut at rendered lines with widow/orphan control (2 lines), keepLines and keepNext (headings by default); tables are cut between rows; page breaks and section breaks start a new page, and a section's own page setup sets the page height after it; break labels count the drawn pages. Checked in Chrome: every page within the A4 content height and the same page count as the layout engine |
| 10 | Word truths ledger | 🟡 Ledger, tests and CI coverage check; 10 truths, all taken from the specification, none observed in Word |
| 11 | DOCX schema validation | ✅ `tools/ooxml-validate`; all 20 corpus exports pass |
| 12 | Real anonymised Word files in the corpus | ❌ Needs documents from users |

Not verified in Microsoft Word: all checks are structural, use the schemas, or are round-trip tests.

## 7. Licence note

GenOffice is Apache-2.0, as is BeakBlock. Ideas and designs can be used freely. If code is copied (for example the
zip-gate checks or the line-factor table), keep its copyright notice, add it to `NOTICE`, and mark changed files, as
section 4 of the Apache licence requires. Re-implementing the ideas is cleaner for packages that will be published.
