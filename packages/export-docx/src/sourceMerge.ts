/**
 * Source fidelity for DOCX export: edits are spliced into the original `w:pPr` and `w:rPr` markup.
 *
 * The importer keeps the exact XML of each paragraph and run (`IROoxmlOrigin`) together with the
 * props parsed from it. On export, only the property groups whose value differs from that snapshot
 * are rewritten; every other child element is copied byte for byte. New children are inserted at
 * their schema position (ECMA-376 CT_PPrBase and CT_RPr sequences), so Word accepts the result.
 *
 * Fragments are handled with a small tokenizer over top-level child elements. Anything it does not
 * understand (comments, CDATA, unprefixed names, a different root prefix) makes the merge return
 * `null`, and the caller writes the generated properties instead.
 *
 * @module
 */

import { runKeyModelledAt, type IROoxmlOrigin, type IROoxmlRunOrigin } from '@amusendame/beakblock-ir';

import type { FontResolver } from './formatting';
import { paragraphPropsInner, runPropsInner } from './formatting';
import type { ParaProps, RunProps } from './types';
import { escapeXml } from './xml';

/** Child order of `w:rPr` (CT_RPr, ECMA-376 17.3.2.28). */
export const OOXML_RPR_ORDER: readonly string[] = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
  'rPrChange',
];

/** Child order of `w:pPr` (CT_PPr: CT_PPrBase, then rPr, sectPr and pPrChange). */
export const OOXML_PPR_ORDER: readonly string[] = [
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'framePr',
  'widowControl',
  'numPr',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
  'divId',
  'cnfStyle',
  'rPr',
  'sectPr',
  'pPrChange',
];

/** Run property elements that the exporter writes or keeps from the IR (see {@link runPropsInner}). */
const EXPORTED_RPR_CHILDREN: ReadonlySet<string> = new Set([
  'rStyle',
  'rFonts',
  'b',
  'i',
  'strike',
  'dstrike',
  'color',
  'sz',
  'szCs',
  'highlight',
  'u',
  'shd',
  'vertAlign',
]);

/** A top-level child element of an XML fragment. */
export interface XmlChild {
  /** Qualified name as written, for example `w:keepNext`. */
  name: string;
  /** The element's exact text. */
  xml: string;
}

/** One change to a property element: child names to remove, then replacement XML to insert. */
export interface ChildChange {
  /** Local names of the children to remove (only `w:` children are matched). */
  remove: readonly string[];
  /** Replacement elements, possibly several or empty. Each is inserted at its schema position. */
  add: string;
}

interface Tag {
  name: string;
  end: number;
  closing: boolean;
  selfClosing: boolean;
}

/** Reads the tag that starts at `at` (which must be `<`). Quoted attribute values may contain `>`. */
function readTag(xml: string, at: number): Tag | null {
  let i = at + 1;
  const closing = xml[i] === '/';
  if (closing) i += 1;
  const nameStart = i;
  while (i < xml.length && /[\w.:-]/.test(xml[i])) i += 1;
  const name = xml.slice(nameStart, i);
  if (!name) return null;
  let quote: string | null = null;
  for (; i < xml.length; i += 1) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return { name, end: i + 1, closing, selfClosing: !closing && xml[i - 1] === '/' };
    }
  }
  return null;
}

/**
 * Splits a fragment into its top-level child elements. Text between elements must be whitespace.
 * Returns `null` for comments, processing instructions, CDATA, or malformed markup.
 */
export function topLevelChildren(inner: string): XmlChild[] | null {
  const out: XmlChild[] = [];
  let i = 0;
  while (i < inner.length) {
    const lt = inner.indexOf('<', i);
    if (lt < 0) return inner.slice(i).trim() === '' ? out : null;
    if (inner.slice(i, lt).trim() !== '') return null;
    if (inner.startsWith('<!', lt) || inner.startsWith('<?', lt)) return null;
    const open = readTag(inner, lt);
    if (!open || open.closing) return null;
    let end = open.end;
    if (!open.selfClosing) {
      let depth = 1;
      while (depth > 0) {
        const next = inner.indexOf('<', end);
        if (next < 0) return null;
        if (inner.startsWith('<!', next) || inner.startsWith('<?', next)) return null;
        const tag = readTag(inner, next);
        if (!tag) return null;
        end = tag.end;
        if (tag.closing) {
          depth -= 1;
          if (depth === 0 && tag.name !== open.name) return null;
        } else if (!tag.selfClosing) {
          depth += 1;
        }
      }
    }
    out.push({ name: open.name, xml: inner.slice(lt, end) });
    i = end;
  }
  return out;
}

/**
 * Splits a serialised property element into its attributes (kept verbatim, for namespace
 * declarations) and its inner XML. Returns `null` when the element is not `<name>`.
 */
export function splitRoot(xml: string, name: string): { attrs: string; inner: string } | null {
  const open = `<${name}`;
  if (!xml.startsWith(open)) return null;
  const gt = xml.indexOf('>', open.length);
  if (gt < 0) return null;
  const next = xml.charAt(open.length);
  if (next !== '>' && next !== '/' && !/\s/.test(next)) return null;
  if (xml[gt - 1] === '/') {
    return gt === xml.length - 1 ? { attrs: xml.slice(open.length, gt - 1), inner: '' } : null;
  }
  const close = `</${name}>`;
  if (!xml.endsWith(close) || gt + 1 > xml.length - close.length) return null;
  return { attrs: xml.slice(open.length, gt), inner: xml.slice(gt + 1, xml.length - close.length) };
}

/** Schema rank of a `w:` child, or -1 for children the order does not cover. */
function rankOf(child: XmlChild, order: readonly string[]): number {
  const colon = child.name.indexOf(':');
  if (colon < 0 || child.name.slice(0, colon) !== 'w') return -1;
  return order.indexOf(child.name.slice(colon + 1));
}

/** Local name of a qualified child name. */
function localOf(child: XmlChild): string {
  return child.name.slice(child.name.indexOf(':') + 1);
}

/**
 * Applies changes to the children of a property element. Unchanged children keep their exact text
 * and position. Returns `null` when the fragment cannot be split safely.
 */
export function mergeChildren(order: readonly string[], inner: string, changes: readonly ChildChange[]): string | null {
  let children = topLevelChildren(inner);
  if (children === null || children.some((child) => !child.name.includes(':'))) return null;
  // Nothing edited: keep the source bytes exactly, even when the producer wrote them out of schema order.
  if (changes.length === 0) return inner;
  for (const change of changes) {
    children = children.filter((child) => !(child.name.startsWith('w:') && change.remove.includes(localOf(child))));
    const added = topLevelChildren(change.add);
    if (added === null) return null;
    for (const item of added) {
      const rank = rankOf(item, order);
      const at = children.findIndex((child) => {
        const childRank = rankOf(child, order);
        return childRank >= 0 && childRank > rank;
      });
      if (at < 0) children.push(item);
      else children.splice(at, 0, item);
    }
  }
  return sortByRank(children, order).map((child) => child.xml).join('');
}

/**
 * Stable sort into schema order. A child the order does not cover stays after the child before it,
 * so vendor extensions keep their place relative to the elements around them.
 */
function sortByRank(children: XmlChild[], order: readonly string[]): XmlChild[] {
  let last = -1;
  const keyed = children.map((child, index) => {
    const rank = rankOf(child, order);
    if (rank >= 0) last = rank;
    return { child, index, key: rank >= 0 ? rank : last };
  });
  keyed.sort((a, b) => a.key - b.key || a.index - b.index);
  return keyed.map((entry) => entry.child);
}

/** Deep equality for JSON-like property values. `undefined` members are ignored. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = (value: Record<string, unknown>) => Object.keys(value).filter((key) => value[key] !== undefined);
  const leftKeys = keys(left);
  if (leftKeys.length !== keys(right).length) return false;
  return leftKeys.every((key) => sameValue(left[key], right[key]));
}

/** Paragraph property groups: the props that map to one element name each (or a few). */
const PARA_GROUPS: ReadonlyArray<{ keys: readonly string[]; names: readonly string[] }> = [
  { keys: ['styleId'], names: ['pStyle'] },
  { keys: ['keepNext'], names: ['keepNext'] },
  { keys: ['keepLines'], names: ['keepLines'] },
  { keys: ['pageBreakBefore'], names: ['pageBreakBefore'] },
  { keys: ['widowControl'], names: ['widowControl'] },
  { keys: ['tabs'], names: ['tabs'] },
  { keys: ['spacing'], names: ['spacing'] },
  { keys: ['indent'], names: ['ind'] },
  { keys: ['align'], names: ['jc'] },
];

/**
 * Merges a paragraph's edited properties into its original `w:pPr`.
 *
 * `numPr` and `sectPr` are always controlled by the writer: their raw forms are removed and the
 * given XML (possibly empty) is inserted. Returns the complete `w:pPr` element, `''` when it would
 * be empty, or `null` when the original cannot be merged (the caller then writes generated props).
 */
export function mergeParagraphProps(
  origin: IROoxmlOrigin,
  props: ParaProps,
  extra: { numPr: string; sectPr: string },
): string | null {
  const root = origin.pPr === undefined ? { attrs: '', inner: '' } : splitRoot(origin.pPr, 'w:pPr');
  if (!root) return null;
  const snapshot = (origin.paraProps ?? {}) as Record<string, unknown>;
  const current = props as Record<string, unknown>;
  const changes: ChildChange[] = [];
  for (const group of PARA_GROUPS) {
    if (group.keys.every((key) => sameParaValue(key, current[key], snapshot[key]))) continue;
    const subset: ParaProps = {};
    for (const key of group.keys) (subset as Record<string, unknown>)[key] = current[key];
    changes.push({ remove: group.names, add: paragraphPropsInner(subset, { pStyle: subset.styleId }) });
  }
  changes.push({ remove: ['numPr'], add: extra.numPr }, { remove: ['sectPr'], add: extra.sectPr });
  const inner = mergeChildren(OOXML_PPR_ORDER, root.inner, changes);
  if (inner === null) return null;
  return inner ? `<w:pPr${root.attrs}>${inner}</w:pPr>` : '';
}

/** Run property groups: the props that map to one element name each (or a few). */
const RUN_GROUPS: ReadonlyArray<{ keys: readonly string[]; names: readonly string[] }> = [
  { keys: ['styleId'], names: ['rStyle'] },
  { keys: ['bold'], names: ['b'] },
  { keys: ['italic'], names: ['i'] },
  { keys: ['strike'], names: ['strike', 'dstrike'] },
  { keys: ['color'], names: ['color'] },
  { keys: ['sizePt'], names: ['sz', 'szCs'] },
  { keys: ['highlight'], names: ['highlight'] },
  { keys: ['shading'], names: ['shd'] },
  { keys: ['underline'], names: ['u'] },
  { keys: ['vertAlign'], names: ['vertAlign'] },
];

/**
 * `true` when a run prop that is missing from the block styles counts as removed. Keys the editor modelled
 * only from origin version 2 (font, highlight, vertical alignment) are removed only when the origin says they
 * were editable at import; older origins keep their original value, since the editor never held it.
 */
function clearedWhenMissing(origin: IROoxmlRunOrigin, key: string): boolean {
  return runKeyModelledAt(origin, key);
}

/**
 * Run props the editor cannot express (it has no character style field). A missing value is not read
 * as "removed" for these, so they are rewritten only when they hold a value. Font, highlight and
 * vertical alignment are editable (fontFamily, highlight, superscript and subscript marks), so a
 * missing value there is a real removal.
 */
const NOT_EDITABLE_RUN_KEYS: ReadonlySet<string> = new Set(['styleId']);

/** Whether one run prop differs from its imported value, with the missing-value rules of {@link clearedWhenMissing}. */
function runKeyEdited(origin: IROoxmlRunOrigin, key: string, current: Record<string, unknown>, snapshot: Record<string, unknown>): boolean {
  if (sameValue(current[key], snapshot[key])) return false;
  if (current[key] === undefined) {
    if (NOT_EDITABLE_RUN_KEYS.has(key)) return false;
    if (!clearedWhenMissing(origin, key)) return false;
  }
  return true;
}

/**
 * Updates an original `w:rFonts`. The new name goes to `w:ascii` and `w:hAnsi`; `w:cs` and
 * `w:eastAsia` change only when they held the old name; the theme font attributes that would
 * override the explicit name are removed. Returns `null` for an unexpected form.
 */
function fontElementXml(rFonts: string, oldFont: string | undefined, newFont: string | undefined, fonts: FontResolver): string | null {
  const match = /^<w:rFonts((?:\s+[\w:.-]+="[^"]*")*)\s*\/>$/.exec(rFonts);
  if (!match) return null;
  const attrs: Array<[string, string]> = [];
  for (const attr of match[1].matchAll(/\s+([\w:.-]+)="([^"]*)"/g)) attrs.push([attr[1], attr[2]]);
  const name = newFont === undefined ? undefined : escapeXml(fonts.map(newFont));
  const set = (key: string, value: string | undefined): void => {
    const index = attrs.findIndex(([k]) => k === key);
    if (value === undefined) {
      if (index >= 0) attrs.splice(index, 1);
    } else if (index >= 0) {
      attrs[index] = [key, value];
    } else {
      attrs.push([key, value]);
    }
  };
  set('w:ascii', name);
  set('w:hAnsi', name);
  for (const key of ['w:cs', 'w:eastAsia']) {
    const existing = attrs.find(([k]) => k === key);
    if (oldFont !== undefined && existing && existing[1] === escapeXml(oldFont)) set(key, name);
  }
  set('w:asciiTheme', undefined);
  set('w:hAnsiTheme', undefined);
  // Written in a fixed order (ascii, hAnsi, cs, eastAsia, then the rest as they were).
  const rank = (key: string): number => ['w:ascii', 'w:hAnsi', 'w:cs', 'w:eastAsia'].indexOf(key);
  const ordered = attrs
    .map((attr, index) => ({ attr, index, rank: rank(attr[0]) < 0 ? 4 : rank(attr[0]) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.attr);
  attrs.splice(0, attrs.length, ...ordered);
  if (attrs.length === 0) return '';
  return `<w:rFonts${attrs.map(([k, v]) => ` ${k}="${v}"`).join('')}/>`;
}

/**
 * Merges a run's edited properties into the original `w:rPr` of its origin. Returns the complete
 * `w:rPr`, `''` when it would be empty, or `null` when the original cannot be merged.
 */
export function mergeRunProps(origin: IROoxmlRunOrigin, props: RunProps, fonts: FontResolver): string | null {
  if (origin.rPr === undefined) return null;
  const root = splitRoot(origin.rPr, 'w:rPr');
  if (!root) return null;
  const snapshot = origin.props as Record<string, unknown>;
  const current = props as Record<string, unknown>;
  const changes: ChildChange[] = [];
  const edited = (key: string): boolean => runKeyEdited(origin, key, current, snapshot);

  for (const group of RUN_GROUPS) {
    if (!group.keys.some(edited)) continue;
    const subset: RunProps = {};
    for (const key of group.keys) (subset as Record<string, unknown>)[key] = current[key];
    changes.push({ remove: group.names, add: runPropsInner(subset, fonts, { rStyle: subset.styleId }) });
  }

  if (edited('font')) {
    const hasRFonts = /<w:rFonts[\s/>]/.test(root.inner);
    if (hasRFonts) {
      const existing = /<w:rFonts(?:\s[^>]*)?\/>/.exec(root.inner)?.[0];
      const rewritten = existing === undefined ? null : fontElementXml(existing, origin.props.font, props.font, fonts);
      if (rewritten === null) return null;
      changes.push({ remove: ['rFonts'], add: rewritten });
    } else {
      const subset: RunProps = { font: props.font };
      changes.push({ remove: ['rFonts'], add: runPropsInner(subset, fonts) });
    }
  }

  const inner = mergeChildren(OOXML_RPR_ORDER, root.inner, changes);
  if (inner === null) return null;
  return inner ? `<w:rPr${root.attrs}>${inner}</w:rPr>` : '';
}

/**
 * Names of the children of an original `w:rPr` that the exporter does not write from the IR. Used
 * to report what is lost when a run cannot use its origin.
 */
export function unexportedRunChildren(rPr: string | undefined): string[] {
  if (rPr === undefined) return [];
  const root = splitRoot(rPr, 'w:rPr');
  const children = root ? topLevelChildren(root.inner) : null;
  if (!children) return [];
  return children.map(localOf).filter((name) => !EXPORTED_RPR_CHILDREN.has(name));
}

/**
 * `true` when the paragraph props differ from the origin snapshot in any group the merge rewrites, or in
 * `numbering` (the writer always regenerates `numPr`, so a change there cannot be kept by splicing).
 */
export function paragraphPropsChanged(origin: IROoxmlOrigin, props: ParaProps): boolean {
  const snapshot = (origin.paraProps ?? {}) as Record<string, unknown>;
  const current = props as Record<string, unknown>;
  // `null` is an explicit "no numbering" (w:numId 0). The editor cannot hold it and reads back no value;
  // the writer puts it back from the origin (see the paragraph writer), so that is not an edit.
  const numbering = current.numbering === undefined && snapshot.numbering === null ? null : current.numbering;
  if (!sameValue(numbering, snapshot.numbering)) return true;
  return PARA_GROUPS.some((group) => !group.keys.every((key) => sameParaValue(key, current[key], snapshot[key])));
}

/**
 * Compares one paragraph prop with its imported value. A left alignment equals no alignment: the editor
 * writes `left` on every paragraph, while an import without `w:jc` reads as no value.
 */
function sameParaValue(key: string, a: unknown, b: unknown): boolean {
  const normal = (value: unknown) => (key === 'align' && value === 'left' ? undefined : value);
  return sameValue(normal(a), normal(b));
}

/**
 * `true` when the run props differ from the imported run's snapshot in any group the merge rewrites.
 * Properties the editor cannot express do not count as edits when they are missing (see
 * {@link NOT_EDITABLE_RUN_KEYS}).
 */
export function runPropsChanged(origin: IROoxmlRunOrigin, props: RunProps): boolean {
  const snapshot = origin.props as Record<string, unknown>;
  const current = props as Record<string, unknown>;
  const edited = (key: string): boolean => runKeyEdited(origin, key, current, snapshot);
  return RUN_GROUPS.some((group) => group.keys.some(edited)) || edited('font');
}

/** A top-level element of an XML part, with its byte range and the text before it. */
export interface ElementSpan {
  /** Qualified name as written, for example `w:p`. */
  name: string;
  /** Offset of the element's `<` in the part. */
  start: number;
  /** Offset just past the element's last `>`. */
  end: number;
  /** Whitespace, comments and processing instructions between the previous element and this one. */
  gap: string;
}

/**
 * Finds the child elements of a container that spans `[from, to)` in `xml`. Nested elements, self-closing
 * tags, quoted attributes containing `>`, comments and processing instructions are handled. Text between
 * elements must be whitespace or comments. Returns `null` for anything else (CDATA, stray text, malformed
 * markup).
 *
 * @example
 * ```typescript
 * elementSpans('<w:body><w:p/><w:tbl></w:tbl></w:body>', 9, 26); // [{ name: 'w:p', ... }, { name: 'w:tbl', ... }]
 * ```
 */
export function elementSpans(xml: string, from: number, to: number): ElementSpan[] | null {
  const spans: ElementSpan[] = [];
  let cursor = from;
  let gapStart = from;
  while (cursor < to) {
    const lt = xml.indexOf('<', cursor);
    if (lt < 0 || lt >= to) break;
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt);
      if (close < 0) return null;
      cursor = close + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const close = xml.indexOf('?>', lt);
      if (close < 0) return null;
      cursor = close + 2;
      continue;
    }
    if (xml.startsWith('<!', lt) || xml.startsWith('</', lt)) return null;
    if (xml.slice(cursor, lt).trim() !== '') return null;
    const open = readTag(xml, lt);
    if (!open || open.closing) return null;
    let end = open.end;
    if (!open.selfClosing) {
      let depth = 1;
      while (depth > 0) {
        const next = xml.indexOf('<', end);
        if (next < 0) return null;
        if (xml.startsWith('<!--', next)) {
          const close = xml.indexOf('-->', next);
          if (close < 0) return null;
          end = close + 3;
          continue;
        }
        if (xml.startsWith('<?', next) || xml.startsWith('<!', next)) return null;
        const tag = readTag(xml, next);
        if (!tag) return null;
        end = tag.end;
        if (tag.closing) {
          depth -= 1;
          if (depth === 0 && tag.name !== open.name) return null;
        } else if (!tag.selfClosing) {
          depth += 1;
        }
      }
    }
    spans.push({ name: open.name, start: lt, end, gap: xml.slice(gapStart, lt) });
    cursor = end;
    gapStart = end;
  }
  if (xml.slice(cursor, to).trim() !== '' && xml.slice(cursor, to).replace(/<!--[\s\S]*?-->/g, '').trim() !== '') return null;
  return spans;
}
