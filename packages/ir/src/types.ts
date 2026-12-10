/**
 * BeakDoc IR types (contract section 6).
 *
 * The IR is OOXML-shaped: lists are paragraphs with `numbering`, headings are
 * paragraphs with a `styleId`, tables carry a grid in twips, and controlled
 * sections are structured document tags (`sdt`). Every IR block carries an
 * {@link IRSource} so that {@link irToDocument} can rebuild the original block
 * JSON exactly.
 *
 * Extensions beyond the contract are marked `extension` in JSDoc. They are all
 * optional fields or additional inline variants, so contract consumers keep working.
 *
 * @module
 */

import type {
  BeakDocument,
  DocumentProperties,
  FieldType,
  NumberingDefinitions,
  PageSetup,
  ParaProps,
  RunProps,
  StyleSheet,
} from '@amusendame/beakblock-schema';

/** Block prop that carries the DOCX origin of a paragraph (see {@link IROoxmlOrigin}). */
export const OOXML_PROP = 'ooxml';

/** IR format version written by this package. */
export const IR_VERSION = 1 as const;

/** Highest numbering level defined by OOXML lists (levels 0 to 8, nine levels). */
export const MAX_NUMBERING_LEVEL = 8;

/** A non-fatal issue found while converting to the IR. */
export interface IRWarning {
  code: 'list-depth-clamped';
  message: string;
  /** Id of the list item block the warning concerns. */
  blockId: string;
  /** Nesting depth of the item (0 is top level). */
  depth: number;
  /** Numbering level written to the IR (clamped). */
  numberingLevel: number;
}

/** Membership of a block in a list, or of a block nested inside a list item. */
export interface IRListMembership {
  /** `item`: the block is a list item. `childBlock`: a non-list block inside a list item. */
  role: 'item' | 'childBlock';
  /** Id of the owning list container (items only). */
  containerId?: string;
  /** Type of the owning list container (items only). */
  containerType?: 'bulletList' | 'orderedList' | 'checkList';
  /** Props of the owning list container, restored on reconstruction (items only). */
  containerProps?: Record<string, unknown>;
  /** Nesting depth; 0 is top level. */
  level: number;
}

/**
 * Provenance of an IR block (contract section 6, `IRSource`).
 *
 * `props` is a full copy of the original block props. `list` and `raw` are
 * extensions: `list` records list membership, `raw` keeps the original content
 * and children of block types that have no IR representation (unknown types).
 */
export interface IRSource {
  blockType: string;
  blockId: string;
  props?: Record<string, unknown>;
  /** Extension: list membership of this block. */
  list?: IRListMembership;
  /** Extension: original content/children kept verbatim for opaque block types. */
  raw?: { content?: unknown[]; children?: unknown[] };
  /**
   * Extension: true when the block type has no IR representation or `toIR` hook. Only its text is
   * represented; the rest is in `props` and `raw`, and exporters that cannot write it should report it.
   */
  unknown?: boolean;
  /**
   * Extension: original OOXML of a DOCX block, kept so that export can splice edits into the source
   * properties instead of regenerating them, and keep unchanged blocks byte for byte.
   */
  ooxml?: IROoxmlOrigin;
}

/**
 * Original DOCX markup of a block and, for paragraphs, its runs (extension, DOCX source fidelity).
 *
 * The raw slices are exact serialised XML. `paraProps` and each run's `props` are the values parsed at
 * import time; export compares the current IR values with them and rewrites only the children whose
 * values changed, so unmodelled children (keepNext-style flags, tabs, revisions, ...) survive.
 *
 * Top-level body blocks (paragraphs, tables, content controls, passthroughs and the images a paragraph
 * contained) also record their body element `index`, the number of IR blocks the element produced
 * (`claims`) and a `signature` of the block as imported. Splice export uses these to keep the original
 * element bytes when the block is unchanged.
 */
export interface IROoxmlOrigin {
  /** Package part the paragraph came from, for example `word/document.xml`. See {@link OOXML_ORIGIN_VERSION}. */
  part: string;
  /**
   * Version of the import that wrote this origin. Absent on origins written before versioning (version 1).
   * Export uses it to decide whether a run key missing from the block styles was editable at import
   * (see {@link runKeyModelledAt}).
   */
  version?: number;
  /**
   * Plain-text offsets (in `text`) at which the paragraph had a page break. The editor has no inline page
   * break, so these are carried back onto the paragraph on export (see `carryPageBreaks` in the ir package).
   */
  breaks?: number[];
  /**
   * Runs holding floating (anchored) pictures, as read from the paragraph. Import turns each into an image
   * block after the paragraph; when only the paragraph's text or props change and those images are unchanged,
   * splice export writes these runs back into the paragraph so the pictures keep their position and wrapping.
   */
  floats?: string[];
  /**
   * Index of the element among its parent's element children: the body, header or footer for top-level
   * blocks, the cell or content control for nested blocks, the table for rows and the row for cells.
   */
  index?: number;
  /** Exact original `<w:pPr>...</w:pPr>`, absent when the paragraph had no paragraph properties. */
  pPr?: string;
  /** Paragraph props parsed from `pPr` at import time; the baseline used to detect edits. */
  paraProps?: ParaProps;
  /** One entry per imported run, in document order. */
  runs?: IROoxmlRunOrigin[];
  /**
   * Plain text of the paragraph as imported (run text, field results and line breaks, see `textOfInline`).
   * Export aligns the current text against it to find which original run each current run came from.
   */
  text?: string;
  /**
   * SHA-256 (lowercase hex) of the DOCX package the origin was read from. Export reuses origin bytes only
   * when the package it writes into has the same hash.
   */
  packageHash?: string;
  /**
   * Number of IR blocks the importer produced from the body element at `index`. A paragraph with an
   * image or a passthrough yields several blocks; splice export keeps the element only when all of them
   * are still present and unchanged.
   */
  claims?: number;
  /**
   * Stable signature of the block as imported. Tables, content controls, passthroughs and images carry
   * `blockSignature`. Paragraphs carry `paragraphStructureSignature` (inline shape: links, revisions,
   * fields, breaks); their text and props are compared through `text`, `paraProps` and `runs`.
   */
  signature?: string;
  /**
   * Normalised property signature of a table (`tableHeadSignatures`), of a row or cell (its own props), or of
   * a content control (its tag, alias and lock). Splice export keeps the original `w:tblPr`, `w:trPr`,
   * `w:tcPr` or `w:sdtPr` only while this value is unchanged.
   */
  head?: string;
}

/**
 * Version of the DOCX origin format written by the importer. Version 2 models font, highlight and vertical
 * alignment as editable at import. Origins without a version (version 1) were written before the editor
 * modelled these, so a value missing from the block styles means that the editor never had it: export keeps
 * the original value instead of treating it as cleared.
 */
export const OOXML_ORIGIN_VERSION = 2;

/**
 * Run prop keys and the origin version from which the editor models them. A key absent from the block styles
 * counts as cleared only when the origin's version is at least this value. Keys not listed were always editable.
 */
const RUN_KEY_MODELLED_SINCE: Readonly<Record<string, number>> = { font: 2, highlight: 2, vertAlign: 2 };

/**
 * `true` when the editor modelled the run prop `key` at the time the origin was imported, so that a missing
 * value means it was cleared. Used by export to tell a removed value from one the editor never had.
 */
export function runKeyModelledAt(origin: { version?: number }, key: string): boolean {
  return (origin.version ?? 1) >= (RUN_KEY_MODELLED_SINCE[key] ?? 1);
}

/** Origin of an imported run: its character range in the paragraph's plain text and its raw `w:rPr`. */
export interface IROoxmlRunOrigin {
  /** Version of the import that wrote this origin. Absent on origins written before versioning (version 1). */
  version?: number;
  /** Inclusive start offset in the paragraph's plain text. */
  start: number;
  /** Exclusive end offset in the paragraph's plain text. */
  end: number;
  /** Exact original `<w:rPr>...</w:rPr>`, absent when the run had none. */
  rPr?: string;
  /** Run props parsed from `rPr` at import time; the baseline used to detect edits. */
  props: RunProps;
  /**
   * The imported text of the range. Export uses it to check that the paragraph still has that text
   * at [start, end); once the text is edited, offsets no longer match and the origin is not used.
   */
  text?: string;
}

/** Table cell and row level look flags. */
export interface IRTableLook {
  headerRow?: boolean;
  bandedRows?: boolean;
  firstColumn?: boolean;
  lastRow?: boolean;
}

/** IR block types. */
export type IRBlock = IRParagraph | IRTable | IRSdt | IRPassthrough | IRImageBlock;

/** A paragraph (also used for list items, headings, quotes, code and other text blocks). */
export interface IRParagraph {
  type: 'paragraph';
  props: ParaProps;
  runs: IRInline[];
  source?: IRSource;
}

/** A table. Column widths are `grid` in twips. */
export interface IRTable {
  type: 'table';
  /**
   * Table properties. `widthMode` is optional here (contract: required) so that
   * absence round-trips; consumers treat a missing `widthMode` as `'auto'`.
   */
  props: {
    styleId?: string;
    widthMode?: 'auto' | 'fixed' | 'pct';
    widthValue?: number | null;
    look?: IRTableLook;
  };
  grid: number[];
  rows: IRTableRow[];
  source?: IRSource;
}

/** A table row. */
export interface IRTableRow {
  props: { isHeader?: boolean; cantSplit?: boolean; heightTwips?: number | null; id?: string };
  cells: IRTableCell[];
  source?: IRSource;
}

/**
 * A table cell. A cell with `vMerge: 'continue'` is a placeholder covering a
 * grid column already spanned by a restart cell above; it has no source.
 */
export interface IRTableCell {
  props: {
    gridSpan: number;
    vMerge?: 'restart' | 'continue';
    borders?: Record<string, unknown> | null;
    shading?: string;
    vAlign?: 'top' | 'center' | 'bottom';
    widthTwips?: number;
    id?: string;
  };
  blocks: IRBlock[];
  source?: IRSource;
}

/** A structured document tag, used for controlled sections. `tag` is the section id. */
export interface IRSdt {
  type: 'sdt';
  tag: string;
  alias?: string;
  lock?: 'sdtLocked' | 'contentLocked' | 'sdtContentLocked' | null;
  blocks: IRBlock[];
  source?: IRSource;
}

/** A relationship of a package part, as written in its `.rels` file. */
export interface IRPackageRel {
  /** Relationship id, for example `rId1`. */
  id: string;
  /** Relationship type URI. */
  type: string;
  /**
   * Internal targets are package paths relative to the package root (for example
   * `word/embeddings/Microsoft_Excel_Worksheet.xlsx`). External targets are kept as written.
   */
  target: string;
  /** `External` for links outside the package; absent for internal targets. */
  targetMode?: 'External';
}

/**
 * A relationship referenced by a passthrough fragment (an `r:id`, `r:embed`, `r:dm` and so on).
 * Its `id` is the value used in the fragment's XML, in the source part's relationships.
 */
export interface IRPassthroughRel extends IRPackageRel {
  /** Package path of the internal target when its bytes are carried in the block's `parts`. */
  part?: string;
}

/** A package part copied with a passthrough block, such as a chart or its embedded workbook. */
export interface IRPackagePart {
  /** Package path of the part, for example `word/charts/chart1.xml`. */
  path: string;
  /** Content type from `[Content_Types].xml` (an Override by part name, else a Default by extension). */
  contentType?: string;
  /** The part bytes, base64 encoded. */
  data: string;
  /** Relationships of this part (its own `.rels`), so nested parts can be written back exactly. */
  rels?: IRPackageRel[];
}

/**
 * Opaque XML preserved verbatim (for example DOCX parts the editor cannot model).
 *
 * `rels` and `parts` are present when the fragment references other package parts
 * (charts, embedded workbooks, SmartArt drawings). Exporters that support them copy the
 * parts into the output and rewrite the relationship ids in `xml`.
 */
export interface IRPassthrough {
  type: 'passthrough';
  xml: string;
  preview?: string;
  /** Relationships referenced by `xml`, one per id. */
  rels?: IRPassthroughRel[];
  /** Package parts reachable from `rels` (transitively through each part's own `rels`). */
  parts?: IRPackagePart[];
  source?: IRSource;
}

/** A block-level image. `widthPt` is derived from the core `width` in pixels. */
export interface IRImageBlock {
  type: 'image';
  src: string;
  widthPt?: number;
  heightPt?: number;
  alt?: string;
  source?: IRSource;
}

/** Revision mark on a run. */
export interface IRRevision {
  kind: 'insert' | 'delete';
  id: string;
  /** Display name of the author (core `authorName`). */
  author?: string;
  /** Extension: author id (core `authorId`). */
  authorId?: string;
  at: string;
  /** Extension: whether the change was proposed by AI. */
  aiGenerated?: boolean;
}

/** Hyperlink on a run. Consecutive runs with equal links form one core link. */
export interface IRLink {
  href: string;
  title?: string;
  target?: '_blank' | '_self';
}

/**
 * Extension: a custom inline node from a core extension (footnote, cross reference,
 * inline equation, variable, document identifier, or a type nobody registered).
 *
 * `props` and `content` are kept so the node is rebuilt exactly. `text` is a
 * plain-text fallback for exporters that cannot render `inlineType`.
 */
export interface IRCustomInline {
  type: 'custom';
  inlineType: string;
  props: Record<string, unknown>;
  text: string;
  /** Inline children, present when the node has inline content (absent for atoms). */
  content?: IRInline[];
}

/** Inline content of a paragraph. */
export type IRInline = IRRun | IRField | IRBreak | IRInlineImage | IRFootnoteRef | IRIcon | IRCustomInline;

/** A run of text with character properties. */
export interface IRRun {
  type: 'run';
  text: string;
  props: RunProps;
  revision?: IRRevision;
  /** Extension: hyperlink target. */
  link?: IRLink;
}

/**
 * A field. `instr` is the OOXML field instruction; `cachedText` is the value shown
 * until a layout or resolver pass recomputes it.
 */
export interface IRField {
  type: 'field';
  fieldType: FieldType | 'TOC';
  instr: string;
  name?: string | null;
  cachedText: string;
  /** Extension: format switch value. */
  format?: string | null;
  /** Extension: fallback text (core `fallback`). */
  fallback?: string | null;
}

/** A line, page, or column break. */
export interface IRBreak {
  type: 'break';
  kind: 'line' | 'page' | 'column';
}

/** An image inside a paragraph. */
export interface IRInlineImage {
  type: 'image';
  src: string;
  widthPt?: number;
  heightPt?: number;
  alt?: string;
}

/** A reference to a footnote. */
export interface IRFootnoteRef {
  type: 'footnoteRef';
  id: string;
}

/** Extension: a symbol inserted by the icon picker (core `icon` inline). */
export interface IRIcon {
  type: 'icon';
  icon: string;
  symbol: string;
  size?: number;
}

/** A section in the IR. */
export interface IRSection {
  id: string;
  pageSetup: PageSetup;
  titlePage?: boolean;
  headers?: IRHeaderFooterSet;
  footers?: IRHeaderFooterSet;
  body: IRBlock[];
}

/** Header or footer content by page kind. */
export interface IRHeaderFooterSet {
  default?: IRBlock[];
  first?: IRBlock[];
  even?: IRBlock[];
}

/** The whole IR document. */
export interface IRDocument {
  /** Extension: IR format version. */
  irVersion?: number;
  /** Extension: document id, kept for round trips. */
  id?: string;
  properties: DocumentProperties;
  styles: StyleSheet;
  numbering: NumberingDefinitions;
  sections: IRSection[];
}

/** An issue found by {@link validateIR}. */
export interface IRIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  path?: string;
}

/** Re-export so IR consumers can type documents without a schema import. */
export type { BeakDocument };
