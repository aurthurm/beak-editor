# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased — 2.0.0-alpha]

BeakBlock 2.0 is in alpha. Existing `Block[]` content and 0.1.x APIs keep working. See
[`docs/2.0/migration-guide.md`](docs/2.0/migration-guide.md), [`docs/2.0/status.md`](docs/2.0/status.md) and
[`docs/adr/`](docs/adr/) for details and known limitations.

### Added

#### DOCX source fidelity (from the GenOffice study, [`docs/2.0/genoffice-study.md`](docs/2.0/genoffice-study.md))

- **Preserved content keeps its parts** — passthrough charts, SmartArt, OLE objects and other drawings carry the relationships and package parts they reference (`IRPassthrough.rels`, `parts`), recursively. Export copies them with fresh relationship ids. A reference that cannot be resolved is reported (`passthrough-part-missing`, `passthrough-dangling-reference`) instead of leaving a dangling `r:id`.
- **Zip limits** — `importDocx` checks entry count, sizes and compression ratio before inflating, caps actual inflated bytes, verifies CRC-32, and rejects encrypted entries and unsafe paths (`ImportDocxOptions.zipLimits`, `DEFAULT_ZIP_LIMITS`, `ZipLimitError`, `assertZipWithinLimits`).
- **Original Word markup is kept** — imported paragraphs carry `source.ooxml` (raw `w:pPr`, raw `w:rPr` per run, a snapshot of the parsed properties, the body index and a package hash). Export merges only edited properties into the original markup, in schema order; untouched properties stay byte-identical. Runs are matched to their origin by common prefix and suffix, so editing text keeps the formatting around the edit. New losses: `run-property-unmodelled`, `paragraph-property-unmodelled` (import, info) and `run-property-dropped` (export).
- **Splice export** — `spliceDocx(ir, basePackage)` writes unchanged top-level blocks back as the original bytes, regenerates only changed ones, and keeps every other part of the base package. Returns a `SpliceSummary` (kept, regenerated, inserted, deleted). `exportDocx` is unchanged and stays the deterministic default.
- **Font measurer** — `parseFontProgram` and `createFontMeasurer` in `@amusendame/beakblock-layout` measure with real advance widths and line metrics from font files. `pnpm --filter @amusendame/beakblock-layout fetch-fonts` downloads Carlito, Caladea and Liberation (hash-pinned; binaries are not committed).
- **Fidelity evidence** — `tools/ooxml-validate` validates DOCX parts against the ISO/IEC 29500 Transitional schemas with `xmllint` (with a `--base` mode); the corpus is validated in CI. A Word truths ledger (`tests/conformance/truths/`) with a coverage check. See [`docs/2.0/fidelity-evidence.md`](docs/2.0/fidelity-evidence.md).
- Core: the `ooxml` block prop is kept in `unknownProps` without a load diagnostic (`OPAQUE_BLOCK_PROPS`).

#### Pagination with real fonts and rendered lines
- **Real documents:** a run over ten Word and WPS documents found and fixed these: runs that differ only in props the model does not hold (`w:lang`, `rFonts w:hint`) were rewritten; rows with `w:tblPrEx` were rewritten; cells and rows wrapped in content controls were dropped on import and lost on save (now imported and spliced inside their control); hyperlinks split over several runs and explicit "no numbering" (`w:numId 0`) made unedited paragraphs look edited (`w:numId 0` is now also written back); image heights were lost in the editor; field switches (`PAGE \* MERGEFORMAT`) were dropped in the editor; DrawingML namespaces were added to the document root on every save; and editing a paragraph with a floating logo turned the logo into an inline picture (the original picture run is now kept). All ten now save byte-identical without edits, and one edited paragraph rewrites one block.
- **Row settings:** "Repeat as header row" and "Don't split row across pages" in the Table Design tab (`table.toggleHeaderRow`, `table.toggleRowCantSplit`). Row settings now reach the editor from imported documents, and a changed setting is merged into the original `w:trPr`.
- **Spacing and document defaults:** paragraph spacing attributes inherit one by one through the style chain and `w:docDefaults`, and root styles take the default font and size, so layout uses the spacing Word uses.
- **Page counts on real documents:** layout used the style with id `Normal` as the default paragraph style, so in WPS files (where it is `1`) unstyled paragraphs lost their font size and spacing. The default style id is now kept in `StyleSheet.defaultParagraph` (written back as `w:default`). Paragraphs in a table also take the table style's spacing. A 26-page WPS report now lays out to 26 pages (was 21) and an 82-page Word proposal to 81 (was 86).
- **Line height from font files:** single spacing now adds GDI's external leading (the hhea line gap the win metrics do not cover), as Word on Windows does: Times New Roman is 1.15 em (13.8pt at 12pt) instead of 1.107 em. Calibri is unchanged. The real-document harness can lay out with the machine's installed fonts (`BEAK_REAL_DOCS_FONTS=system`), and real fonts now give the same page counts as the estimate on all ten documents. Aptos is in the estimate table.
- **Colour palettes** in the React and Vue ribbons close on Escape (focus returns to the button) and on a press outside.
- **Pagination fixes found in the browser:** tables are cut between rows (the DOM measurer measures a table by its rows, with a one-row minimum on each side instead of the paragraph widow/orphan rule); `pageBreak` and `sectionBreak` nodes start a new page, and a section break with its own `pageSetup` sets the page height after it; boundary labels ("Page n of m") count the pages the editor draws, not the print layout's total.
- **Demo:** the Office SOP editor renders in Carlito at 11 pt (served as a web font), so rendered lines match the measured fonts and the editor and print agree on the page count. The DOCX scenario shows the ribbon, so imported documents can be formatted before "Save into original .docx". In development builds the demo exposes `window.__beakMeasurerFingerprint` for the browser-versus-server comparison.

- **`loadFontMeasurer`** (layout) loads font files by URL or bytes and falls back to the heuristic per family. Layout, print and the pagination plugin accept a `measurer`, and paragraph line heights now go through it.
- **`measure: 'block' | 'model' | 'dom'`** on `createPaginationPlugin`. `dom` cuts paragraphs at their rendered line boxes (`createDomLineMeasurer`). A break at the start of a nested block (list item, table) is placed before it (`outsideStartedBlocks`), and a break between table rows is drawn as a full-width row.
- The page boundary widget has default styles (`PAGINATION_CSS`), injected once unless `injectStyles: false`. Before, it had none and showed as plain text.
- The Next.js Office SOP demo uses the fonts (served from `packages/layout/fonts` by `app/api/fonts`) and DOM line pagination, with a switch between the three modes.

#### Splice export: nested content, headers and footers, every section

- Inside a changed table only the changed rows, cells, cell paragraphs and content controls are written again. Header and footer parts are spliced paragraph by paragraph. Every section is spliced, and each `w:sectPr` is kept unless its page setup or header and footer references changed.
- Fixes the Next.js demo's "Save into original .docx", which rewrote 9 unedited blocks of the two-section sample. It now keeps all 31 and rewrites only edited blocks (`tests/conformance/src/demoSplice.test.ts`).

#### Text formatting: font family, font size, highlight, superscript and subscript

- **Font size is in points in the editor too.** The `fontSize` mark used to render its value as CSS pixels while the IR and DOCX read it as points, so 14 pt showed as 14 px (about 10.5 pt) and exported larger than it looked. It now renders `font-size: <n>pt`, and pasted px sizes are converted (1px = 0.75pt). The mark no longer sets `display: inline-block` and `vertical-align: middle`. Existing `fontSize` values display about a third larger than before, which is what Word shows for them.

- **Editable end to end** — the `fontFamily`, `fontSize`, `highlight`, `superscript` and `subscript` marks (core), mapped to `TextStyles.fontFamily`, `fontSize`, `highlight` (hex), `superscript` and `subscript`. In DOCX they map to `w:rFonts` (`w:ascii`), `w:sz`, `w:highlight` and `w:vertAlign`. Superscript and subscript are mutually exclusive.
- **Commands** — `format.fontFamily` (args `{ family }`), `format.clearFontFamily`, `format.fontSize` (args `{ size }` in points), `format.clearFontSize`, `format.textHighlight` (args `{ color? }`, default yellow), `format.clearTextHighlight`, `format.superscript` (`Mod-.`), `format.subscript` (`Mod-,`) and `format.clearVerticalAlign`. Superscript and subscript are also on the Home ribbon. `format.highlight` is unchanged and still sets background shading (`w:shd`).
- **Editor methods** — `setFontFamily`, `removeFontFamily`, `setFontSize`, `removeFontSize`, `setTextHighlight`, `removeTextHighlight`, `toggleSuperscript`, `toggleSubscript`, `removeVerticalAlign`.
- **DOCX export** — a highlight is written as the nearest named Word colour (`ST_HighlightColor`). A cleared font, highlight or vertical position is removed from the run's original markup, and unchanged properties keep their original markup.
- The IR `RunProps.highlight` holds the named Word colour. The editor stores hex. The mapping is in `@amusendame/beakblock-ir` (`HIGHLIGHT_HEX`, `nearestHighlightName`, `highlightColorOf`).
- **Ribbon selects** — `RibbonItem` is now a union of command items and `RibbonSelectItem` (`kind: 'select'`: `id`, `label`, `command`, `argKey`, `options`, `clearCommand`, `numeric`, `getValue(editor)`). The React and Vue ribbons render it as a native `<select>` with an accessible name, keyboard support, and a value read from the mark at the caret (`Mixed` when a range holds several values). An unlisted value (for example a font from a DOCX file) is shown as its own option. `readMarkAttribute` and `resolveSelectOptions` are exported from `@amusendame/beakblock-commands`.
- **Home > Font** — a Font family select (Default, Calibri, Cambria, Arial, Times New Roman, Courier New) and a Font size select (Default, 8 to 48 pt, the usual Word steps). Default runs `format.clearFontFamily` or `format.clearFontSize`.
- **Highlight is Word text highlight** — the Font group's Highlight button runs `format.textHighlight` from a palette of the 15 Word highlighter colours plus No highlight (`format.clearTextHighlight`). Export writes `w:highlight`.
- **Shading moved to Paragraph** — `format.highlight` (background shading, `w:shd`) is labelled Shading and sits in the Paragraph group with a No shading option (`format.clearShading`, new, `removeBackgroundColor`). The command id is unchanged; its label changed from Highlight.
- **Ribbon colour controls** — a `kind: 'color'` item takes its own `swatches`, and an empty-valued swatch can run a `clearCommand`. The Vue ribbon now opens a swatch popover for colour items (before, it ran the command with no colour). The React colour button's accessible name is the command label, not its tooltip.
- **Upgrade note** — documents saved before this change that were imported from DOCX with a font, highlight or vertical position have no value for these in their block styles. Their DOCX origins carry no version (version 1), so export now keeps the imported values instead of removing them. Origins written by this version are marked version 2, and only there is a missing value read as cleared. In a version 1 document, clearing a font, highlight or vertical position therefore has no effect on export until the original `.docx` is re-imported. Page breaks are now part of the paragraph signature and are written back when their paragraph is regenerated. See [`docs/2.0/status.md`](docs/2.0/status.md).

#### Core (`@amusendame/beakblock-core`)

- **Editor modes** — `EditorConfig.mode` (`'block'` default, `'office'`, `'controlled'`), `getMode()`, `setMode()` with a `modeChange` event, and `data-beakblock-mode` on the root element. `wordBehaviour` (default on outside block mode).
- **Extensions** — `EditorConfig.extensions` (`BeakExtension`: nodes, marks, plugins, node views, block definitions) and `editor.blockRegistry` (`BlockRegistry` with validation codes).
- **Office paragraph properties** — `styleId`, `numbering`, `spacing`, `indent`, `keepNext`, `keepLines`, `pageBreakBefore`, `widowControl`, `tabs`, round-tripped through `Block.props`.
- **Fields and revisions** — `field` inline node (`PAGE`, `NUMPAGES`, `DOCPROPERTY`, `REF`, `SEQ`, `DATE`, `LIMS`), `editor.setFieldResolver()`, and `insertion` and `deletion` marks. `editor.setReviewView('markup' | 'final' | 'original')`.
- **Office tables** — `widthMode`, `widthValue`, `look` on tables; `isHeader`, `cantSplit`, `heightTwips` on rows; cell borders, shading, padding and alignment. Commands for row and column structure, merge and split, widths, borders, sort and distribute.
- **Word keyboard** — `createWordKeymapPlugin()`: Ctrl+Enter page break, Ctrl+Shift+V plain paste, Ctrl+Alt+1–3 headings, Ctrl+Shift+N Normal, Tab list levels, smart quotes and AutoCorrect.

#### Schema (`@amusendame/beakblock-schema`)

- **`BeakDocument` v2** (`schemaVersion: 2`) with sections, a style sheet with `basedOn`, numbering definitions, page setup (A4, Letter, Legal, A3), and document properties.
- **Migrations** — `migrateDocument()` (accepts `Block[]`, v1 wrapper or v2), `MigrationRegistry`, `blocksToDocument`, `documentToBlocks`, and `validateDocumentStructure()`.
- **Units** — points and twips internally, with `ptToTwips`, `twipsToPt`, `twipsToPx`, `pxToTwips` and `mmToTwips`.

#### IR (`@amusendame/beakblock-ir`)

- **BeakDoc IR** (OOXML-shaped): `documentToIR`, `irToDocument`, `blocksToIR`, `validateIR`, and a Python twin in `packages/ir/python`.

#### Commands (`@amusendame/beakblock-commands`)

- **`CommandRegistry`** with policy checks, shortcuts, repeat-last (F4) and a keymap plugin; `createBuiltInCommands()` (31 ids) and `createDefaultRibbon()` (ribbon definition, no UI yet).

#### Permissions (`@amusendame/beakblock-permissions`)

- **Typed operations and scopes** (`OPERATION_SCOPES`, `classifyTransaction`), a **policy engine** (`createPolicyEngine`), a **client guard** (`createPermissionGuardPlugin`, for UX only) and the **server verifier** `verifyDocumentChange()`, which derives operations from the stored and submitted block trees.

#### Review (`@amusendame/beakblock-review`)

- **Durable track changes**: `createRevisionTrackingPlugin`, `acceptRevision`, `rejectRevision`, `acceptAll`, `rejectAll`, `listPendingRevisions`, `proposeChange`, `InMemoryRevisionStore`.
- **Comments on stable anchors**: `InMemoryCommentThreadStore`, `createCommentAnchor`, `reanchorComments`, mentions.
- **Compare and restore**: `compareRevisions`, `renderRedlineHTML`, `restoreSnapshotPreservingRevisions`, and `projectBlocks` for Original, Final and Markup views.

#### Layout (`@amusendame/beakblock-layout`)

- **Layout tree and pagination**: `layoutDocument`, `relayout` (identical to a full layout), keep rules, widow and orphan control, table row splitting, repeated header rows, per-page headers and footers, and field resolution.
- **Measurers**: `createHeuristicMeasurer` (deterministic) and `createDomMeasurer`.
- **Print and editor pages**: `renderPrintHTML` (A4 and other sizes, watermark, controlled-copy notice) and `createPaginationPlugin` (page boundaries as decorations; the document is never changed).

#### DOCX (`@amusendame/beakblock-export-docx`, `@amusendame/beakblock-import-docx`)

- **`exportDocx`, `exportDocxBlob`, `exportDocxWithReport`**: a DOCX writer for the IR subset (styles, numbering, runs, hyperlinks, fields, tracked changes, tables, content controls, sections, headers and footers, images). Byte-identical output across runs, and a loss report.
- **`importDocx`**: DOCX to IR with `ooxmlPassthroughExtension()` for unsupported parts, `detectHeadings()`, and loss codes.

#### Templates (`@amusendame/beakblock-templates`)

- **Controlled templates**: `createTemplate`, `addSection`, `publishTemplate`, `instantiateDocument`, `validateAgainstTemplate`.
- **Lifecycles**: section and document state machines, `freezeSectionRevision` (immutable section revisions).
- **Release**: `composeDocument` (generated parts), `createRelease` (sha256 hashes), `bindSignature`, `attachRendition`, `verifyRelease`, `stampControlledCopy`, and `mapImportToTemplate`.

#### QMS blocks (`@amusendame/beakblock-blocks-qms`)

- **`qmsExtension()`**: `controlledSection` (with the section plugin; the permission guard is composed in when a policy context is supplied), signature, approval, revision history, controlled notice, acknowledgement and document identifier blocks, and QMS commands.

#### Office blocks (`@amusendame/beakblock-blocks-office`)

- **`officeBlocksExtension()`**: footnote, endnote, equation, caption, cross-reference, text box, shape, variable, conditional, repeating section, computed value and reusable content.

#### Clinical blocks (`@amusendame/beakblock-blocks-clinical`)

- **`clinicalExtension()`**: SOP step (with automatic numbering), safety warning, reagent table, test-method specification, specimen requirements, QC criteria and equipment reference.
- **`formsExtension()`**: text, number, date, dropdown, checkbox, radio, calculated fields, repeatable rows and validated sections.

#### AI (`@amusendame/beakblock-ai`)

- **`createAICommandLayer()`**: nine `ai.*` commands. Every result is a tracked proposal, marked AI-generated and attributed. Policy is checked before the provider is called and again before the change is applied. `createFetchProvider`, `createMockProvider`.

#### Tests and reports (`tests/conformance`, private)

- **Conformance suites**: a 20-document synthetic corpus; round trips through the IR; editor load and round trip; DOCX structure, determinism and well-formedness; security (forged operations, guard bypass, replay and stale bases, tenant isolation, signature attributes, AI policy); table invariants (seeded random operations); layout stability, relayout equality and performance budgets; the Phase 4 vertical slice.
- **Fidelity proxy** (`tests/conformance/scripts/fidelity.mjs`): DOCX to PDF with LibreOffice and comparison with layout page counts. Runs in CI.

#### Documentation

- **Architecture Decision Records** [`docs/adr/`](docs/adr/): ADR-0001 to ADR-0006 (print renderer, layout authority, collaboration topology, canonical format, units, fonts).
- **2.0 docs** [`docs/2.0/`](docs/2.0/): migration guide, architecture with the parity checklist, and status against the roadmap.

### Changed

- The core editor's runtime format is still `Block[]`. `getDocument()` and `setDocument()` keep their signatures, and the 2.0 document model is available through `@amusendame/beakblock-schema`.
- **Input blocks** (`PartialBlock`): `initialContent`, `setDocument`, `fromJSON`, `blocksToDoc` and `insertBlocks` accept blocks without `id` or `props`, including nested children. `normalizeBlock()` fills them in. Breaking for types: `PartialBlock.props` is now optional.
- **Inline content narrowing**: extensions register inline node types by augmenting `CustomInlineContentRegistry`, so `if (c.type === 'text') c.styles` narrows without guards. The Office, QMS and Clinical packages register theirs. Breaking for types: an unregistered custom inline object is no longer `InlineContent` (use `UnknownInlineContent` at runtime boundaries), and text runs require `styles`.
- **Collaboration seeding**: `collaboration.sync` (`provider`, `ydoc`, `fragment`, `seed`) defers binding until the provider syncs, then seeds an empty room once. A room marker prevents reseeding, and concurrent seeds converge on one copy. Without `sync`, behaviour is unchanged.

### Fixed

- **Block ids** are unique and stable. Enter, list-item splits, paste and duplicate ids in loaded content no longer produce two blocks with the same id. The block that keeps the original text keeps the id, and remote Yjs changes are never re-identified. Paragraphs inside list items and table cells get a deterministic id (`${ownerId}/p`), so repeated `getDocument()` calls and version diffs no longer report spurious changes.
- **Ctrl+Enter** splits the paragraph around the page break, or adds a new paragraph after it at the end of a block, as in Word.
- **Live collaboration** no longer opens blank in a fresh room: `ySyncPlugin` used to replace the initial content with the empty shared fragment.
- **Unknown content is kept, not dropped.** Unregistered block types load as `unknownBlock` placeholders, unknown inline nodes as `unknownInline` chips, and undeclared props are stored in `unknownProps`; all round-trip through `getDocument()`. `editor.getLoadDiagnostics()` and the `loadDiagnostics` event report them.
- **QMS extension** injects its stylesheet by default (`injectStyles: false` to opt out), like the Office and Clinical extensions.

### Deprecated

- **Core track changes** (decoration-based `enableTrackChanges`, `getPendingTrackChanges`, `acceptTrackedChange`). Use `@amusendame/beakblock-review`.
- **Compliance locks** (`complianceLock` and `attrs.locked` / `lockId`). Use `@amusendame/beakblock-permissions` with `@amusendame/beakblock-blocks-qms`. Client locks are UX only and do not replace server-side checks.

### Known issues

- No conformance defects are pinned at present. DOCX export writes the text of unregistered blocks and reports an info `unknown-block` loss, and Markdown export keeps unregistered blocks only when they have no text. See [`docs/2.0/status.md`](docs/2.0/status.md#known-defects) for what is fixed and what is not done.

## [0.1.2] - 2026-04-18

### Added

#### Core (`@amusendame/beakblock-core`)

- **`EditorConfig.dragDrop`** — Forwards **`DragDropConfig`** (or **`false`**) into **`createPlugins`**. New **`headingLockBadge`** option: **`'locked-only'`** (default) vs **`'all-headings'`** (show lock control on every heading; **click** toggles **`locked`** with **`COMPLIANCE_LOCK_BYPASS_META`**; assigns **`lockId`** for levels **1–3** when locking if missing).
- **`setDocument`** — Applies **`COMPLIANCE_LOCK_BYPASS_META`** on the replace transaction so full-document updates are allowed when compliance lock is enabled.

#### Documentation

- **[Compliance demo](docs/compliance-demo.md)** — Hierarchical **H1–H3** section boundaries, flat slice shape (`level`, `parentLockId`, `headingBlockId`), template validation, cursor-based **Add H1/H2/H3**, side-menu lock, and **`complianceFullDocument`** API list (**`sliceComplianceDocumentTree`**, **`nextIndexAfterComplianceSlice`**, …).
- **[Compliance lock](docs/compliance-lock.md)** — **`EditorConfig.dragDrop`**, **`headingLockBadge`**, **`setDocument`** bypass, **`.ob-block-lock-badge--interactive`**.
- **[Plugins](docs/plugins.md)**, **[Heading block](docs/blocks/heading.md)**, **[Styling](docs/styling.md)**, **[Core README](packages/core/README.md)** — Cross-references for the above.

#### Examples (`examples/nuxt-vue`)

- Compliance **outline** parsing and UI: nested subsections, workspace indent, **`insertBlocks`** at cursor for template toolbar, **`ComplianceFullDocumentEditor`** **`dragDrop.headingLockBadge: 'all-headings'`**.

## [0.1.1] - 2026-04-18

### Changed

- **Workspace** — all publishable and example `package.json` versions set to **0.1.1** to match git tag `v0.1.1`.
- **npm scope** — published packages use **`@amusendame/*`** instead of `@aurthurm/*` (install paths and imports updated across the workspace).

### Added

#### Core (`@amusendame/beakblock-core`)

- **Compliance lock** — Optional **`EditorConfig.complianceLock`** with **`createComplianceLockPlugin`**: headings can set **`attrs.locked`** (plus optional **`lockReason`**, **`lockId`**). Blocks are read-only for normal edits; reordering vs other locked blocks is gated by **`allowReorder`**. Trusted code may set transaction meta **`COMPLIANCE_LOCK_BYPASS_META`** to apply changes. Integrates with drag-and-drop (handle visibility), bubble menu hiding, multi-block delete, and markdown/HTML round-trip via `data-beakblock-*` attributes.
- **Lock UI** — Default CSS shows a **padlock** at the **start** of locked headings and a **`.ob-block-lock-badge`** in the **hover side menu** (tooltip from **`lockReason`** when present).

#### Documentation

- **[Compliance lock](docs/compliance-lock.md)** — Configuration, policy matrix, bypass, helpers, DOM/CSS hooks, and collaboration notes. Linked from [Plugins](docs/plugins.md), [Heading block](docs/blocks/heading.md), [Styling](docs/styling.md), [Compliance demo](docs/compliance-demo.md), and the root [README](README.md).

## [0.1.0] - 2026-04-18

### Changed

- **Workspace** — all publishable and example `package.json` versions set to **0.1.0** to match git tag `v0.1.0`.

### Added

#### Documentation

- **[Compliance workflow (Nuxt)](docs/compliance-demo.md)** — describes the `examples/nuxt-vue` compliance workspace: section approvals, append-only approval history, author read-only lock after sign-off, optional document-level dual attestation, IndexedDB stores, and export appendices. Cross-linked from [Versioning](docs/versioning.md), [Comments](docs/comments.md), the root [README](README.md), and [Vue package README](packages/vue/README.md).

## [1.0.0] - 2026-01-25

### Added

#### Core Editor (`@amusendame/beakblock-core`)
- **Public ProseMirror API** - Full access to ProseMirror internals via `editor.pm.*`
- **Block-based JSON document format** - Notion-like structure with full TypeScript support
- **Schema System**
  - Block nodes: paragraph, heading (h1-h6), blockquote, callout, codeBlock, divider, bulletList, orderedList, listItem, checkList, checkListItem, columnList, column, table, tableRow, tableCell, tableHeader, image, embed
  - Mark types: bold, italic, underline, strikethrough, code, link, textColor, backgroundColor
- **Plugin System**
  - Slash menu plugin (`/` command palette)
  - Bubble menu plugin (floating toolbar)
  - Drag & drop plugin for block reordering
  - Table plugin with row/column manipulation
  - Media menu plugin for image/video controls
  - Keyboard shortcuts plugin
  - Input rules for auto-formatting (markdown shortcuts)
  - Block ID management plugin
  - Checklist plugin
  - Multi-block selection plugin
- **Table Commands** - addRowAfter, addRowBefore, deleteRow, addColumnAfter, addColumnBefore, deleteColumn, deleteTable, goToNextCell, goToPreviousCell
- **Document Operations** - getDocument, setDocument, getBlock, insertBlocks, updateBlock, removeBlocks
- **Text Formatting Commands** - toggleBold, toggleItalic, toggleUnderline, toggleStrikethrough, toggleCode, setTextColor, setBackgroundColor
- **History Support** - Undo/redo via ProseMirror history
- **CSS Auto-injection** - Automatic style injection with opt-out support

#### React Package (`@amusendame/beakblock-react`)
- **Hooks**
  - `useBeakBlock` - Create and manage editor instances
  - `useEditorContent` - Subscribe to document changes
  - `useEditorSelection` - Track selection changes
  - `useEditorFocus` - Monitor focus state
  - `useCustomSlashMenuItems` - Generate menu items from custom blocks
- **Components**
  - `BeakBlockView` - Main editor view component
  - `SlashMenu` - Command palette UI
  - `BubbleMenu` - Floating formatting toolbar
  - `TableHandles` - Row/column manipulation handles
  - `TableMenu` - Table cell operations menu
  - `MediaMenu` - Image/video controls
  - `ColorPicker` - Color selection UI
  - `LinkPopover` - Link editing popover
- **Custom Blocks API** - `createReactBlockSpec` for creating React-based custom blocks
- **Custom Block Hooks** - `useBlockEditor` and `useUpdateBlock` for custom block implementations

### Documentation
- React integration guide
- Custom blocks guide
- Custom marks guide
- Plugins guide
- Styling and theming guide
- Comprehensive README with API reference

---

## [0.0.1] - 2026-01-17

### Added
- Initial project setup
- Basic editor functionality
- ProseMirror integration
- React bindings foundation
