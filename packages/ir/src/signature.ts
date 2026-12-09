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

/** Characters a paragraph item contributes to its plain text (the `text` recorded by the importer). */
function textLengthOf(item: IRInline): number {
  if (item.type === 'run') return item.text.length;
  if (item.type === 'field') return item.cachedText.length;
  if (item.type === 'break' && item.kind === 'line') return 1;
  return 0;
}

const isPageBreak = (item: IRInline): boolean => item.type === 'break' && item.kind === 'page';

/**
 * Plain-text offsets at which the paragraph's inline content has a page break, in the same units as the
 * origin `text`. Recorded at import as `IROoxmlOrigin.breaks`.
 *
 * @example
 * ```typescript
 * pageBreakOffsets([{ type: 'run', text: 'Intro', props: {} }, { type: 'break', kind: 'page' }]); // [5]
 * ```
 */
export function pageBreakOffsets(runs: readonly IRInline[]): number[] {
  const offsets: number[] = [];
  let at = 0;
  for (const item of runs) {
    if (isPageBreak(item)) offsets.push(at);
    else at += textLengthOf(item);
  }
  return offsets;
}

/**
 * The paragraph's runs with the page breaks recorded in its origin put back. The editor has no inline page
 * break, so a paragraph that held one comes back without it; export calls this before it compares or writes
 * the paragraph. Nothing is added when the runs already hold a page break. Runs are split where a break falls
 * inside their text; the split pieces keep the run's props.
 *
 * @example
 * ```typescript
 * carryPageBreaks(block.runs, origin.breaks); // the runs with the original break back in place
 * ```
 */
export function carryPageBreaks(runs: readonly IRInline[], offsets: readonly number[] | undefined): IRInline[] {
  if (!offsets || offsets.length === 0 || runs.some(isPageBreak)) return [...runs];
  const pending = [...offsets].sort((a, b) => a - b);
  const out: IRInline[] = [];
  let at = 0;
  const breaksUpTo = (limit: number): void => {
    while (pending.length > 0 && pending[0] <= limit) {
      out.push({ type: 'break', kind: 'page' });
      pending.shift();
    }
  };
  for (const item of runs) {
    if (item.type !== 'run') {
      breaksUpTo(at);
      out.push(item);
      at += textLengthOf(item);
      continue;
    }
    if (item.text.length === 0) {
      out.push(item);
      continue;
    }
    let rest = item.text;
    let cursor = at;
    while (rest.length > 0) {
      breaksUpTo(cursor);
      const distance = pending.length > 0 ? pending[0] - cursor : Number.POSITIVE_INFINITY;
      if (distance > 0 && distance < rest.length) {
        out.push({ ...item, text: rest.slice(0, distance) });
        rest = rest.slice(distance);
        cursor += distance;
      } else {
        out.push({ ...item, text: rest });
        cursor += rest.length;
        rest = '';
      }
    }
    at = cursor;
  }
  breaksUpTo(Number.POSITIVE_INFINITY);
  return out;
}

/**
 * Structure of a paragraph's inline content without its text or character props: run link and revision
 * marks, fields, breaks (page breaks with their text offset), images and other inline items. Stored on
 * paragraph origins so that export can tell when an edit added or removed a link, a revision, a field or a
 * page break, even though the text is unchanged.
 *
 * @example
 * ```typescript
 * paragraphStructureSignature(carryPageBreaks(block.runs, origin.breaks)) === origin.signature;
 * ```
 */
export function paragraphStructureSignature(runs: IRInline[]): string {
  const breakAt = pageBreakOffsets(runs);
  let nextBreak = 0;
  const shape = runs.map((item) => {
    switch (item.type) {
      case 'run':
        return { t: 'run', link: item.link, revision: item.revision };
      case 'field':
        // The editor writes the cached text as the fallback on every round trip; that is not an edit.
        return { t: 'field', fieldType: item.fieldType, instr: item.instr, name: item.name, format: item.format, fallback: item.fallback ?? (item.cachedText || undefined) };
      case 'break':
        if (item.kind !== 'page') return { t: 'break', kind: item.kind };
        nextBreak += 1;
        return { t: 'break', kind: 'page', at: breakAt[nextBreak - 1] };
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
 * Head of a content control as recorded at import: its tag. Splice export no longer relies on it to decide
 * whether `w:sdtPr` changed: it compares the tag, alias and lock directly and merges them into the base
 * `w:sdtPr`, whose other children keep their bytes.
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
