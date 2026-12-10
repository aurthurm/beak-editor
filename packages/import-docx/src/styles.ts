/**
 * Parsers for `word/styles.xml` and `word/numbering.xml`.
 *
 * @module
 */

import { child, childrenNamed, wAttr, wNum } from './dom';
import { parseBorder, parseParaProps, parseRunProps, parseShading, twipsToPt } from './props';
import type {
  AbstractNumbering,
  BorderSpec,
  CharacterStyle,
  NumberingDefinitions,
  NumberingLevel,
  ParagraphStyle,
  StyleSheet,
  TableStyle, SpacingProps } from './model';
import { addLoss, type PartContext } from './context';
import type { TableEdge } from './model';

const EDGE_TAGS: Array<[string, TableEdge]> = [
  ['top', 'top'],
  ['left', 'left'],
  ['start', 'left'],
  ['bottom', 'bottom'],
  ['right', 'right'],
  ['end', 'right'],
  ['insideH', 'insideH'],
  ['insideV', 'insideV'],
];

const FORMATS: Record<string, NumberingLevel['format']> = {
  decimal: 'decimal',
  bullet: 'bullet',
  lowerLetter: 'lowerLetter',
  upperLetter: 'upperLetter',
  lowerRoman: 'lowerRoman',
  upperRoman: 'upperRoman',
  none: 'none',
};

function styleName(style: Element): string {
  return wAttr(child(style, 'name') ?? style, 'val') ?? '';
}

/**
 * Parses `styles.xml`. Unknown style types are skipped.
 *
 * Paragraph spacing is resolved the way Word resolves it: each `w:spacing` attribute a style leaves out comes
 * from the style it is based on, and finally from the document defaults (`w:docDefaults`). Root paragraph
 * styles also take the default spacing and character props, so the style chain carries the document defaults.
 */
export function parseStyles(root: Element | null): StyleSheet {
  const sheet: StyleSheet = { paragraph: {}, character: {}, table: {} };
  if (!root) return sheet;

  const defaults = child(root, 'docDefaults');
  const defaultParaProps = parseParaProps(child(child(defaults, 'pPrDefault'), 'pPr'));
  const defaultRunProps = parseRunProps(child(child(defaults, 'rPrDefault'), 'rPr'));
  const paragraphStyles = new Map<string, Element>();
  for (const style of childrenNamed(root, 'style')) {
    const id = wAttr(style, 'styleId');
    if (id && wAttr(style, 'type') === 'paragraph') paragraphStyles.set(id, style);
  }
  const resolvedSpacing = new Map<string, SpacingProps | undefined>();
  const spacingOf = (id: string, seen: Set<string>): SpacingProps | undefined => {
    if (resolvedSpacing.has(id)) return resolvedSpacing.get(id);
    const style = paragraphStyles.get(id);
    if (!style || seen.has(id)) return defaultParaProps.spacing ?? undefined;
    seen.add(id);
    const basedOn = wAttr(child(style, 'basedOn') ?? style, 'val');
    const parent = basedOn && paragraphStyles.has(basedOn) ? spacingOf(basedOn, seen) : (defaultParaProps.spacing ?? undefined);
    const own = parseParaProps(child(style, 'pPr'), parent).spacing ?? parent;
    resolvedSpacing.set(id, own);
    return own;
  };

  for (const style of childrenNamed(root, 'style')) {
    const id = wAttr(style, 'styleId');
    const type = wAttr(style, 'type');
    if (!id) continue;
    const basedOn = wAttr(child(style, 'basedOn') ?? style, 'val');
    const name = styleName(style) || id;
    const pPr = child(style, 'pPr');
    const rPr = child(style, 'rPr');

    if (type === 'paragraph') {
      const entry: ParagraphStyle = { id, name };
      if (basedOn) entry.basedOn = basedOn;
      const next = wAttr(child(style, 'next') ?? style, 'val');
      if (next) entry.next = next;
      const root = !basedOn || !paragraphStyles.has(basedOn);
      const parentSpacing = root ? (defaultParaProps.spacing ?? undefined) : spacingOf(basedOn, new Set());
      const paraProps = parseParaProps(pPr, parentSpacing);
      if (root && paraProps.spacing === undefined && defaultParaProps.spacing) paraProps.spacing = { ...defaultParaProps.spacing };
      if (Object.keys(paraProps).length > 0) entry.paraProps = paraProps;
      const runProps = { ...(root ? defaultRunProps : {}), ...parseRunProps(rPr) };
      if (Object.keys(runProps).length > 0) entry.runProps = runProps;
      const outline = wNum(child(pPr, 'outlineLvl'), 'val');
      if (outline !== undefined) entry.outlineLevel = outline;
      sheet.paragraph[id] = entry;
    } else if (type === 'character') {
      const entry: CharacterStyle = { id, name };
      if (basedOn) entry.basedOn = basedOn;
      const runProps = parseRunProps(rPr);
      if (Object.keys(runProps).length > 0) entry.runProps = runProps;
      sheet.character[id] = entry;
    } else if (type === 'table') {
      sheet.table[id] = parseTableStyle(style, id, name, basedOn ?? undefined);
    }
  }
  return sheet;
}

/** Id of the default paragraph style (`w:default="1"`), used by paragraphs without `w:pStyle`. */
export function defaultParagraphStyleId(root: Element | null): string | undefined {
  if (!root) return undefined;
  const style = childrenNamed(root, 'style').find((item) => wAttr(item, 'type') === 'paragraph' && (wAttr(item, 'default') === '1' || wAttr(item, 'default') === 'true'));
  return style ? (wAttr(style, 'styleId') ?? undefined) : undefined;
}

/**
 * Spacing a paragraph inherits from its style: the nearest style in the chain that has spacing (style spacing is
 * already resolved against the chain and the document defaults by {@link parseStyles}).
 */
export function inheritedSpacing(styles: StyleSheet, styleId: string | undefined): SpacingProps | undefined {
  const seen = new Set<string>();
  let current = styleId;
  while (current && !seen.has(current) && styles.paragraph[current]) {
    seen.add(current);
    const spacing = styles.paragraph[current].paraProps?.spacing;
    if (spacing) return spacing;
    current = styles.paragraph[current].basedOn ?? undefined;
  }
  return undefined;
}

function parseTableStyle(style: Element, id: string, name: string, basedOn: string | undefined): TableStyle {
  const entry: TableStyle = { id, name };
  if (basedOn) entry.basedOn = basedOn;
  const tblPr = child(style, 'tblPr');
  const borders = child(tblPr, 'tblBorders');
  if (borders) {
    const out: Partial<Record<TableEdge, BorderSpec | null>> = {};
    for (const [tag, edge] of EDGE_TAGS) {
      const el = child(borders, tag);
      if (el) out[edge] = parseBorder(el);
    }
    if (Object.keys(out).length > 0) entry.borders = out;
  }
  const mar = child(tblPr, 'tblCellMar');
  if (mar) {
    const padding: NonNullable<TableStyle['cellPaddingPt']> = {};
    const sides: Array<[string, 'top' | 'right' | 'bottom' | 'left']> = [
      ['top', 'top'],
      ['right', 'right'],
      ['end', 'right'],
      ['bottom', 'bottom'],
      ['left', 'left'],
      ['start', 'left'],
    ];
    for (const [tag, side] of sides) {
      const w = wNum(child(mar, tag), 'w');
      if (w !== undefined) padding[side] = twipsToPt(w);
    }
    if (Object.keys(padding).length > 0) entry.cellPaddingPt = padding;
  }
  const pPr = parseParaProps(child(style, 'pPr'));
  if (Object.keys(pPr).length > 0) entry.paraProps = pPr;
  const rPr = parseRunProps(child(style, 'rPr'));
  if (Object.keys(rPr).length > 0) entry.runProps = rPr;

  for (const part of childrenNamed(style, 'tblStylePr')) {
    const type = wAttr(part, 'type');
    if (!type || !['firstRow', 'lastRow', 'firstColumn', 'band1Horz'].includes(type)) continue;
    const shading = parseShading(child(child(part, 'tcPr'), 'shd'));
    const runProps = parseRunProps(child(part, 'rPr'));
    const cond: { shading?: string; runProps?: typeof runProps } = {};
    if (shading) cond.shading = shading;
    if (Object.keys(runProps).length > 0) cond.runProps = runProps;
    if (Object.keys(cond).length > 0) {
      entry.conditional = { ...(entry.conditional ?? {}), [type]: cond };
    }
  }
  return entry;
}

/** Parses `numbering.xml` into abstract definitions and numId instances. */
export function parseNumbering(root: Element | null, ctx: PartContext): NumberingDefinitions {
  const out: NumberingDefinitions = { abstract: {}, instances: {} };
  if (!root) return out;

  for (const abs of childrenNamed(root, 'abstractNum')) {
    const id = wAttr(abs, 'abstractNumId');
    if (id === null) continue;
    const mlt = wAttr(child(abs, 'multiLevelType') ?? abs, 'val');
    const multiLevelType: AbstractNumbering['multiLevelType'] =
      mlt === 'singleLevel' || mlt === 'hybridMultilevel' ? mlt : 'multilevel';
    const levels: NumberingLevel[] = [];
    for (const lvl of childrenNamed(abs, 'lvl')) {
      const level = wNum(lvl, 'ilvl') ?? levels.length;
      const fmtVal = wAttr(child(lvl, 'numFmt') ?? lvl, 'val') ?? 'decimal';
      let format = FORMATS[fmtVal];
      if (!format) {
        format = 'decimal';
        addLoss(ctx, 'numfmt-approximated', `Number format "${fmtVal}" approximated as decimal.`, `numbering:${id}:${level}`);
      }
      const entry: NumberingLevel = {
        level,
        format,
        text: wAttr(child(lvl, 'lvlText') ?? lvl, 'val') ?? '',
        start: wNum(child(lvl, 'start') ?? lvl, 'val') ?? 0,
      };
      const pStyle = wAttr(child(lvl, 'pStyle') ?? lvl, 'val');
      if (pStyle) entry.paraStyleId = pStyle;
      const pPr = parseParaProps(child(lvl, 'pPr'));
      if (pPr.indent) entry.indent = { leftPt: pPr.indent.leftPt, hangingPt: pPr.indent.hangingPt };
      const runProps = parseRunProps(child(lvl, 'rPr'));
      if (Object.keys(runProps).length > 0) entry.runProps = runProps;
      levels.push(entry);
    }
    out.abstract[id] = { id, multiLevelType, levels };
  }

  for (const num of childrenNamed(root, 'num')) {
    const numId = wAttr(num, 'numId');
    const abstractId = wAttr(child(num, 'abstractNumId') ?? num, 'val');
    if (numId === null || abstractId === null) continue;
    const instance: NumberingDefinitions['instances'][string] = { abstractId };
    for (const override of childrenNamed(num, 'lvlOverride')) {
      const ilvl = wNum(override, 'ilvl');
      const start = wNum(child(override, 'startOverride'), 'val');
      if (ilvl === undefined || start === undefined) continue;
      instance.overrides = { ...(instance.overrides ?? {}), [ilvl]: { startOverride: start } };
    }
    out.instances[numId] = instance;
  }
  return out;
}

/** `w:spacing` attributes as written: only those present are set. */
export interface PartialSpacing {
  beforePt?: number;
  afterPt?: number;
  line?: number;
  lineRule?: SpacingProps['lineRule'];
}

/** Reads the attributes a `w:pPr/w:spacing` sets, without filling the missing ones. */
export function partialSpacing(pPr: Element | null | undefined): PartialSpacing {
  const spacing = child(pPr, 'spacing');
  const out: PartialSpacing = {};
  if (!spacing) return out;
  const before = wNum(spacing, 'before');
  const after = wNum(spacing, 'after');
  const line = wNum(spacing, 'line');
  if (before !== undefined) out.beforePt = twipsToPt(before);
  if (after !== undefined) out.afterPt = twipsToPt(after);
  if (line !== undefined) {
    const rule = wAttr(spacing, 'lineRule');
    out.line = line;
    out.lineRule = rule === 'exact' || rule === 'atLeast' ? rule : 'auto';
  }
  return out;
}

/**
 * The spacing each level of `styles.xml` sets: document defaults, paragraph styles and table styles, each with
 * the style it is based on. {@link resolveSpacing} stacks them in Word's order.
 */
export interface SpacingSources {
  defaults: PartialSpacing;
  defaultStyle?: string;
  paragraph: Map<string, { basedOn?: string; own: PartialSpacing }>;
  table: Map<string, { basedOn?: string; own: PartialSpacing }>;
}

export function spacingSources(root: Element | null): SpacingSources {
  const sources: SpacingSources = { defaults: {}, paragraph: new Map(), table: new Map() };
  if (!root) return sources;
  sources.defaults = partialSpacing(child(child(child(root, 'docDefaults'), 'pPrDefault'), 'pPr'));
  sources.defaultStyle = defaultParagraphStyleId(root);
  for (const style of childrenNamed(root, 'style')) {
    const id = wAttr(style, 'styleId');
    const type = wAttr(style, 'type');
    if (!id || (type !== 'paragraph' && type !== 'table')) continue;
    const basedOn = wAttr(child(style, 'basedOn') ?? style, 'val') ?? undefined;
    (type === 'paragraph' ? sources.paragraph : sources.table).set(id, { basedOn, own: partialSpacing(child(style, 'pPr')) });
  }
  return sources;
}

/** Spacing set along a style's `basedOn` chain, root style first. */
function chainOf(map: SpacingSources['paragraph'], id: string | undefined): PartialSpacing[] {
  const out: PartialSpacing[] = [];
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) {
    const entry = map.get(current);
    if (!entry) break;
    seen.add(current);
    out.unshift(entry.own);
    current = entry.basedOn;
  }
  return out;
}

/**
 * Effective spacing of a paragraph, stacked as Word does: document defaults, then the table style (for a
 * paragraph in a table), then the paragraph style chain, then direct formatting. Each attribute is taken from
 * the last level that sets it.
 */
export function resolveSpacing(
  sources: SpacingSources,
  styleId: string | undefined,
  tableStyleId: string | undefined,
  direct: PartialSpacing,
): SpacingProps {
  const table = tableStyleId ? chainOf(sources.table, tableStyleId) : [];
  const chain = chainOf(sources.paragraph, styleId ?? sources.defaultStyle);
  const layers: PartialSpacing[] = [sources.defaults, ...table, ...chain];
  layers.push(direct);
  const out: SpacingProps = { beforePt: 0, afterPt: 0, line: 240, lineRule: 'auto' };
  for (const layer of layers) {
    if (layer.beforePt !== undefined) out.beforePt = layer.beforePt;
    if (layer.afterPt !== undefined) out.afterPt = layer.afterPt;
    if (layer.line !== undefined) {
      out.line = layer.line;
      out.lineRule = layer.lineRule ?? 'auto';
    }
  }
  return out;
}
