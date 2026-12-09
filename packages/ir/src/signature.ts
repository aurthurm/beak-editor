/**
 * Stable signatures of IR blocks, used by DOCX splice export to decide whether an imported block still
 * matches what was read from the package.
 *
 * The importer records {@link blockSignature} in `IROoxmlOrigin.signature`; the exporter recomputes it
 * on the current block and keeps the original bytes when the two strings are equal. Provenance
 * (`source`) is excluded, so the signature only depends on content.
 *
 * @module
 */

import { documentToIR } from './fromDocument';
import { irToDocument } from './toDocument';
import type { IRBlock, IRImageBlock, IRInline, IRTable } from './types';

/** Page setup used to wrap a single block for the normalising round trip (its value does not affect blocks). */
const WRAP_PAGE = {
  size: { widthTwips: 11906, heightTwips: 16838 },
  orientation: 'portrait' as const,
  margins: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 },
};

/**
 * The block as the editor would hand it back: converted to the editor document and back. The editor
 * recomputes layout values (table grid, cell widths, look flags); comparing normalised blocks on both
 * sides of an import and an export keeps those recomputations from counting as edits.
 */
function editorNormalised(block: IRBlock): IRBlock {
  const ir = {
    irVersion: 1,
    id: 'signature',
    properties: {},
    styles: { paragraph: {}, character: {}, table: {} },
    numbering: { abstract: {}, instances: {} },
    sections: [{ id: 'signature', pageSetup: WRAP_PAGE, body: [block] }],
  } as unknown as Parameters<typeof irToDocument>[0];
  const back = documentToIR(irToDocument(ir));
  return back.sections[0]?.body[0] ?? block;
}

/** Keys that describe provenance rather than content. They are left out of signatures at every depth. */
const PROVENANCE_KEYS: ReadonlySet<string> = new Set(['source']);

/**
 * Keys left out of table and content-control signatures: provenance, and the ids the editor generates
 * for rows and cells on every conversion (they change on each round trip without any edit).
 */
const VOLATILE_KEYS: ReadonlySet<string> = new Set(['source', 'id']);

/**
 * JSON with object keys sorted and `undefined` members dropped, so equal values give equal strings
 * regardless of key insertion order. Provenance keys (`source`) are skipped at every depth, and so are
 * any keys in `skip`.
 *
 * @example
 * ```typescript
 * stableStringify({ b: 1, a: undefined, c: [{ y: 2, x: 1 }] }); // '{"b":1,"c":[{"x":1,"y":2}]}'
 * ```
 */
export function stableStringify(value: unknown, skip: ReadonlySet<string> = PROVENANCE_KEYS): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item, skip))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined && !skip.has(key))
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key], skip)}`).join(',')}}`;
}

/** 32-bit FNV-1a hash of a string, as eight hex digits. Used to keep image signatures short. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Signature of an image block. The source is hashed, so large data URIs are not kept twice.
 */
export function imageSignature(image: IRImageBlock): string {
  const round = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * 100) / 100);
  return `image:${image.src.length}:${fnv1a(image.src)}:${stableStringify([round(image.widthPt), round(image.heightPt), image.alt])}`;
}

/**
 * Structure of a paragraph's inline content without its text or character props: run link and revision
 * marks, fields, breaks, images and other inline items. Stored on paragraph origins so that export can
 * tell when an edit added or removed a link, a revision or a field, even though the text is unchanged.
 *
 * @example
 * ```typescript
 * paragraphStructureSignature(block.runs) === origin.signature;
 * ```
 */
export function paragraphStructureSignature(runs: IRInline[]): string {
  // Page breaks are left out: the editor has no page break inline, so they are not editable structure.
  // A paragraph that holds one keeps its original bytes when it is otherwise unchanged.
  const shape = runs.filter((item) => !(item.type === 'break' && item.kind === 'page')).map((item) => {
    switch (item.type) {
      case 'run':
        return { t: 'run', link: item.link, revision: item.revision };
      case 'field':
        // The editor writes the cached text as the fallback on every round trip; that is not an edit.
        return { t: 'field', fieldType: item.fieldType, instr: item.instr, name: item.name, format: item.format, fallback: item.fallback ?? (item.cachedText || undefined) };
      case 'break':
        return { t: 'break', kind: item.kind };
      case 'image':
        return { t: 'image', signature: imageSignature({ type: 'image', src: item.src, widthPt: item.widthPt, heightPt: item.heightPt, alt: item.alt }) };
      case 'footnoteRef':
        return { t: 'footnoteRef', id: item.id };
      case 'icon':
        return { t: 'icon', icon: item.icon, symbol: item.symbol, size: item.size };
      case 'custom':
        return { t: 'custom', inlineType: item.inlineType, props: item.props };
      default:
        return { t: 'other' };
    }
  });
  return stableStringify(shape);
}

/**
 * Signature of a top-level body block as it was imported. Tables and content controls are compared
 * with their whole content (nested paragraphs included), after the editor round trip (see
 * `editorNormalised`); passthroughs by their XML; images by a hash of
 * their source. Paragraphs have no signature here: they are compared run by run through their origin.
 *
 * @example
 * ```typescript
 * blockSignature(table) === origin.signature; // true when the table is unchanged
 * ```
 */
export function blockSignature(block: IRBlock): string {
  switch (block.type) {
    case 'passthrough':
      return `xml:${block.xml}`;
    case 'image':
      return imageSignature(block);
    case 'table':
    case 'sdt':
      return stableStringify(editorNormalised(block), VOLATILE_KEYS);
    default:
      return stableStringify(block);
  }
}

/** Normalised property signatures of a table: its own props with the grid, and each row's and cell's props. */
export interface TableHeadSignatures {
  table: string;
  rows: string[];
  cells: string[][];
}

/**
 * Property signatures of a table, its rows and its cells, after the editor round trip. Splice export
 * compares them with the values recorded at import to decide whether the original `w:tblPr`, `w:trPr`
 * and `w:tcPr` may be kept. The editor recomputes layout values (grid, cell widths), so the round trip
 * is applied first, as for {@link blockSignature}.
 *
 * @example
 * ```typescript
 * tableHeadSignatures(table).rows[0] === origin.head; // the first row's props are unchanged
 * ```
 */
export function tableHeadSignatures(table: IRTable): TableHeadSignatures {
  const norm = editorNormalised(table);
  const source = norm.type === 'table' ? norm : table;
  return {
    table: stableStringify({ props: source.props, grid: source.grid }, VOLATILE_KEYS),
    rows: source.rows.map((row) => stableStringify(row.props, VOLATILE_KEYS)),
    cells: source.rows.map((row) => row.cells.map((cell) => stableStringify(cell.props, VOLATILE_KEYS))),
  };
}

/**
 * Head of a content control: its tag. The editor keeps the tag but not the alias or the lock, so splice export
 * compares only the tag and takes the other properties from the base `w:sdtPr`.
 */
export function sdtHeadSignature(block: { tag: string }): string {
  return stableStringify({ tag: block.tag });
}

/**
 * SHA-256 of a DOCX package as lowercase hex. Origins record it (`IROoxmlOrigin.packageHash`) so that
 * export reuses original bytes only when it writes into the same package.
 *
 * @example
 * ```typescript
 * const packageHash = await hashPackage(bytes);
 * ```
 */
export async function hashPackage(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', view as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
