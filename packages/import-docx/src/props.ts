/**
 * Property parsers: `w:pPr`, `w:rPr`, borders and shading.
 *
 * Units: twips are converted to points (1pt = 20 twips); eighths of a point to
 * points for borders.
 *
 * @module
 */

import { child, childrenNamed, kids, onOff, wAttr, wNum } from './dom';
import type { BorderSpec, ParaProps, RunProps, SpacingProps, TabStop } from './model';

/** Converts twips to points. */
export function twipsToPt(twips: number): number {
  return twips / 20;
}

const ALIGN: Record<string, NonNullable<ParaProps['align']>> = {
  left: 'left',
  start: 'left',
  center: 'center',
  right: 'right',
  end: 'right',
  both: 'justify',
  distribute: 'justify',
};

/**
 * Paragraph properties of a `w:pPr` element. Only present values are set.
 *
 * `inherit` is the spacing the paragraph or style gets from its style chain and the document defaults. Word
 * inherits each `w:spacing` attribute on its own, so a `w:spacing` that sets only `w:after` keeps the inherited
 * line spacing; without `inherit`, missing attributes read as 0 and single spacing.
 */
export function parseParaProps(pPr: Element | null | undefined, inherit?: SpacingProps): ParaProps {
  const out: ParaProps = {};
  if (!pPr) return out;

  const pStyle = child(pPr, 'pStyle');
  if (pStyle) {
    const id = wAttr(pStyle, 'val');
    if (id) out.styleId = id;
  }

  const numPr = child(pPr, 'numPr');
  if (numPr) {
    const numId = child(numPr, 'numId');
    const ilvl = child(numPr, 'ilvl');
    const id = numId ? wAttr(numId, 'val') : null;
    if (id === '0') {
      out.numbering = null;
    } else if (id !== null) {
      out.numbering = { numId: id, level: wNum(ilvl, 'val') ?? 0 };
    }
  }

  const jc = child(pPr, 'jc');
  const jcVal = jc ? wAttr(jc, 'val') : null;
  if (jcVal && ALIGN[jcVal]) out.align = ALIGN[jcVal];

  const spacing = child(pPr, 'spacing');
  if (spacing) {
    const before = wNum(spacing, 'before');
    const after = wNum(spacing, 'after');
    const line = wNum(spacing, 'line');
    const rule = wAttr(spacing, 'lineRule') ?? 'auto';
    if (before !== undefined || after !== undefined || line !== undefined) {
      const lineRule = rule === 'exact' || rule === 'atLeast' ? rule : 'auto';
      out.spacing = {
        beforePt: before !== undefined ? twipsToPt(before) : inherit?.beforePt ?? 0,
        afterPt: after !== undefined ? twipsToPt(after) : inherit?.afterPt ?? 0,
        line: line ?? inherit?.line ?? 240,
        lineRule: line !== undefined ? lineRule : inherit?.lineRule ?? 'auto',
      };
    }
  }

  const ind = child(pPr, 'ind');
  if (ind) {
    const left = wNum(ind, 'left') ?? wNum(ind, 'start');
    const hanging = wNum(ind, 'hanging');
    const firstLine = wNum(ind, 'firstLine');
    if (left !== undefined || hanging !== undefined || firstLine !== undefined) {
      const indent: NonNullable<ParaProps['indent']> = { leftPt: twipsToPt(left ?? 0) };
      if (hanging !== undefined) indent.hangingPt = twipsToPt(hanging);
      if (firstLine !== undefined) indent.firstLinePt = twipsToPt(firstLine);
      out.indent = indent;
    }
  }

  const flags: Array<[keyof ParaProps, string]> = [
    ['keepNext', 'keepNext'],
    ['keepLines', 'keepLines'],
    ['pageBreakBefore', 'pageBreakBefore'],
    ['widowControl', 'widowControl'],
  ];
  for (const [key, tag] of flags) {
    const value = onOff(child(pPr, tag));
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }

  const tabsEl = child(pPr, 'tabs');
  if (tabsEl) {
    const tabs: TabStop[] = [];
    for (const tab of childrenNamed(tabsEl, 'tab')) {
      const kind = wAttr(tab, 'val') ?? 'left';
      const pos = wNum(tab, 'pos');
      if (pos === undefined) continue;
      const mapped = kind === 'start' ? 'left' : kind === 'end' ? 'right' : kind;
      if (!['left', 'center', 'right', 'decimal'].includes(mapped)) continue;
      const leader = wAttr(tab, 'leader');
      const stop: TabStop = { posPt: twipsToPt(pos), kind: mapped as TabStop['kind'] };
      if (leader !== null) stop.leader = leader === 'dot' ? 'dot' : 'none';
      tabs.push(stop);
    }
    if (tabs.length > 0) out.tabs = tabs;
  }
  return out;
}

/** Character properties of a `w:rPr` element. Only present values are set. */
export function parseRunProps(rPr: Element | null | undefined): RunProps {
  const out: RunProps = {};
  if (!rPr) return out;

  const rStyle = child(rPr, 'rStyle');
  if (rStyle) {
    const id = wAttr(rStyle, 'val');
    if (id) out.styleId = id;
  }

  const fonts = child(rPr, 'rFonts');
  if (fonts) {
    const face = wAttr(fonts, 'ascii') ?? wAttr(fonts, 'hAnsi');
    if (face) out.font = face;
  }

  const sz = wNum(child(rPr, 'sz'), 'val');
  if (sz !== undefined) out.sizePt = sz / 2;

  if (onOff(child(rPr, 'b'))) out.bold = true;
  if (onOff(child(rPr, 'i'))) out.italic = true;
  if (onOff(child(rPr, 'strike')) || onOff(child(rPr, 'dstrike'))) out.strike = true;

  const u = child(rPr, 'u');
  if (u) {
    const val = wAttr(u, 'val') ?? 'single';
    if (val !== 'none') out.underline = true;
  }

  const vert = child(rPr, 'vertAlign');
  const vertVal = vert ? wAttr(vert, 'val') : null;
  if (vertVal === 'superscript' || vertVal === 'subscript') out.vertAlign = vertVal;
  if (vertVal === 'baseline') out.vertAlign = 'baseline';

  const color = child(rPr, 'color');
  const colorVal = color ? wAttr(color, 'val') : null;
  if (colorVal && colorVal !== 'auto') out.color = `#${colorVal.replace(/^#/, '')}`;

  const highlight = child(rPr, 'highlight');
  const hlVal = highlight ? wAttr(highlight, 'val') : null;
  if (hlVal && hlVal !== 'none') out.highlight = hlVal;

  const shd = child(rPr, 'shd');
  const fill = shd ? wAttr(shd, 'fill') : null;
  if (fill && fill !== 'auto') out.shading = `#${fill.replace(/^#/, '')}`;

  return out;
}

/** Child elements of `w:rPr` that {@link parseRunProps} reads (attributes are checked separately). */
const MODELLED_RUN_CHILDREN: ReadonlySet<string> = new Set([
  'rStyle',
  'rFonts',
  'b',
  'i',
  'strike',
  'dstrike',
  'u',
  'vertAlign',
  'color',
  'sz',
  'szCs',
  'highlight',
  'shd',
]);

/** Child elements of `w:pPr` that {@link parseParaProps} reads, plus `sectPr`, which the section logic owns. */
const MODELLED_PARA_CHILDREN: ReadonlySet<string> = new Set([
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'numPr',
  'tabs',
  'spacing',
  'ind',
  'jc',
  'sectPr',
]);

/** True when a modelled run property element carries attributes the editor does not model. */
function partlyModelledRun(el: Element, name: string): boolean {
  switch (name) {
    case 'u':
      return !['single', 'none'].includes(wAttr(el, 'val') ?? 'single');
    case 'rFonts': {
      const ascii = wAttr(el, 'ascii') ?? wAttr(el, 'hAnsi');
      const eastAsia = wAttr(el, 'eastAsia');
      const cs = wAttr(el, 'cs');
      const themed = ['asciiTheme', 'hAnsiTheme', 'eastAsiaTheme', 'cstheme'].some((attr) => wAttr(el, attr) !== null);
      return themed || (eastAsia !== null && eastAsia !== ascii) || (cs !== null && cs !== ascii);
    }
    case 'color':
      return ['themeColor', 'themeShade', 'themeTint'].some((attr) => wAttr(el, attr) !== null);
    case 'shd':
      return wAttr(el, 'themeFill') !== null;
    default:
      return false;
  }
}

/**
 * Names of the child elements of a `w:rPr` that the editor does not model, including modelled
 * elements whose attributes are only partly modelled (for example `w:u w:val="double"`).
 */
export function unmodelledRunProps(rPr: Element | null | undefined): string[] {
  const names = new Set<string>();
  for (const el of kids(rPr)) {
    const name = el.localName;
    if (!MODELLED_RUN_CHILDREN.has(name) || partlyModelledRun(el, name)) names.add(name);
  }
  return [...names];
}

/** Names of the child elements of a `w:pPr` that the editor does not model (`w:rPr`, `w:pPrChange`, ...). */
export function unmodelledParaProps(pPr: Element | null | undefined): string[] {
  const names = new Set<string>();
  for (const el of kids(pPr)) {
    const name = el.localName;
    if (!MODELLED_PARA_CHILDREN.has(name)) names.add(name);
    else if (name === 'jc' && !ALIGN[wAttr(el, 'val') ?? '']) names.add(name);
  }
  return [...names];
}

const BORDER_STYLE: Record<string, BorderSpec['style']> = {
  nil: 'none',
  none: 'none',
  single: 'single',
  thick: 'single',
  double: 'double',
  dashed: 'dashed',
  dashSmallGap: 'dashed',
  dotted: 'dotted',
  dotDash: 'dashed',
  dotDotDash: 'dotted',
};

/** Parses a border element (`w:top`, `w:tcBorders/w:left`, ...). Returns `null` for absent or `none` borders. */
export function parseBorder(el: Element | null | undefined): BorderSpec | null {
  if (!el) return null;
  const val = wAttr(el, 'val') ?? 'single';
  const style = BORDER_STYLE[val] ?? 'single';
  if (style === 'none') return null;
  const sz = wNum(el, 'sz') ?? 4;
  const color = wAttr(el, 'color');
  return {
    style,
    sizePt: sz / 8,
    color: color && color !== 'auto' ? `#${color.replace(/^#/, '')}` : '#000000',
  };
}

/** Shading fill of a `w:shd` element, or `undefined` when absent or automatic. */
export function parseShading(shd: Element | null | undefined): string | undefined {
  const fill = shd ? wAttr(shd, 'fill') : null;
  if (!fill || fill === 'auto') return undefined;
  return `#${fill.replace(/^#/, '')}`;
}
