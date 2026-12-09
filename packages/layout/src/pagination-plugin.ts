/**
 * ProseMirror plugin that draws page boundaries in the editor's Print Layout view.
 *
 * The plugin measures top-level blocks, accumulates their heights against the content height
 * of a page setup, and draws a widget (footer with "Page X of Y", a gap, and the next page's
 * header) before each break. It never changes the document: its transactions carry metadata
 * only, and the test suite asserts that.
 *
 * Three measurement modes (`measure`):
 * - `'block'` (default): the rendered height of each top-level block. This is the historical
 *   behaviour; breaks fall only between blocks.
 * - `'model'`: estimated from the injected {@link Measurer} (text wrapped at the page's content
 *   width). Deterministic and DOM-free, so the same result in Node and in tests. Block margins
 *   are not modelled.
 * - `'dom'`: rendered line boxes of each paragraph. A paragraph that crosses a page is cut at the
 *   first line that does not fit. Falls back to `'model'` when the editor has no layout.
 *
 * Measurement is injectable (`measureBlock`) so the logic can be tested without layout.
 *
 * @module
 */

import type { IRSection } from '@amusendame/beakblock-ir';
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import type { EditorState, Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorView } from 'prosemirror-view';

import { createDomLineMeasurer, type DomBlockLines } from './domLines';
import { createHeuristicMeasurer } from './measure';
import type { LayoutResult, Measurer, MeasureRun } from './types';

/** Pixels per point (CSS: 96 px per inch, 72 pt per inch). */
const PX_PER_PT = 96 / 72;

/** How top-level blocks are measured. See the module docs. */
export type PaginationMeasureMode = 'block' | 'model' | 'dom';

/** A block measurement with optional line positions (used to cut paragraphs). */
export interface BlockMeasure {
  /** Height in px including vertical margins. */
  heightPx: number;
  /** Bottom of each line in px from the block's top. Omit when the block is not split. */
  lineBottomsPx?: number[];
  /** Document position where line `index` starts, or null when unknown. */
  linePos?: (index: number) => number | null;
  /**
   * Fewest lines that may stay on either side of a cut. Defaults to 2 with widow/orphan control and
   * 1 without. Tables measured by rows set 1: Word splits a table after any row.
   */
  minLinesPerSide?: number;
}

/** Options for {@link createPaginationPlugin}. */
export interface PaginationPluginOptions {
  /** Returns the current layout. Used for the page total and the resolved header text. */
  getLayout?: () => LayoutResult | null | undefined;
  /**
   * Page setup whose content height limits each page. Defaults to A4 portrait with
   * one-inch margins.
   */
  pageSetup?: IRSection['pageSetup'];
  /** Gap between pages in pixels. Defaults to 24. */
  pageGapPx?: number;
  /** Draw the next page's header text inside each boundary. Defaults to true. */
  showHeaders?: boolean;
  /** Add the default boundary styles ({@link PAGINATION_CSS}) to the document. Defaults to true. */
  injectStyles?: boolean;
  /**
   * How blocks are measured. Defaults to `'block'`, the rendered block height. `'model'` and
   * `'dom'` are described in the module docs.
   */
  measure?: PaginationMeasureMode;
  /**
   * Measurer for the `'model'` mode, and for the `'dom'` mode when there is no layout. Defaults
   * to the heuristic. Load real fonts with `loadFontMeasurer` (or `createFontMeasurer`) to use them.
   */
  measurer?: Measurer;
  /** Font of the text in the `'model'` estimate. Defaults to Carlito (the layout's default). */
  modelFont?: string;
  /** Size in points of the text in the `'model'` estimate. Defaults to 11. */
  modelSizePt?: number;
  /**
   * Height in pixels of a top-level block (including its vertical margins). Overrides `measure`.
   * Defaults to the mode's measurement. Override in tests or when the DOM is not laid out.
   */
  measureBlock?: (view: EditorView, node: PMNode, pos: number) => number | BlockMeasure;
}

/** State of the pagination plugin. */
export interface PaginationState {
  /** Document positions of the blocks (or lines of a paragraph) that start a new page. */
  breaks: number[];
  /** Total number of pages shown in the widgets. */
  pageCount: number;
  /** Header text of the page that starts at each break, taken from the layout when available. */
  headers: string[];
}

/** Key of the pagination plugin state. Use it with `getState` to read the breaks. */
export const paginationPluginKey = new PluginKey<PaginationState>('beakblockPagination');

/** Content height of a page setup, in pixels (page height minus top and bottom margins). */
export function contentHeightPx(setup: IRSection['pageSetup']): number {
  const heightPt = setup.size.heightTwips / 20;
  const contentPt = heightPt - setup.margins.top / 20 - setup.margins.bottom / 20;
  return Math.max(contentPt, 1) * PX_PER_PT;
}

function isPageSetup(value: unknown): value is IRSection['pageSetup'] {
  const setup = value as IRSection['pageSetup'] | null;
  return !!setup && typeof setup.size?.heightTwips === 'number' && typeof setup.margins?.top === 'number';
}

/** Default block measurement: rendered height plus vertical margins. */
function domBlockHeight(view: EditorView, _node: PMNode, pos: number): number {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return 0;
  const rect = dom.getBoundingClientRect();
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(dom) : null;
  const margin = style ? (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0) : 0;
  return rect.height + margin;
}

/**
 * Character offsets where each line of a text starts when it is wrapped greedily by words at
 * `widthPt`. The first entry is always 0. A word wider than the line breaks by character; its
 * cut offsets are estimated from the word's width, so they are approximate.
 */
function wrapLineStarts(text: string, run: MeasureRun, sizePt: number, widthPt: number, measurer: Measurer): number[] {
  const spaceWidth = measurer.measureText(' ', run, sizePt);
  const starts = [0];
  let width = 0;
  for (const match of text.matchAll(/\S+/g)) {
    const word = match[0];
    const at = match.index ?? 0;
    const wordWidth = measurer.measureText(word, run, sizePt);
    if (wordWidth > widthPt) {
      // A word wider than the line breaks by character: one line start per full line it needs.
      if (width > 0) starts.push(at);
      const extra = Math.floor(wordWidth / widthPt);
      for (let index = 1; index <= extra; index += 1) {
        starts.push(at + Math.round((index * word.length * widthPt) / wordWidth));
      }
      width = wordWidth % widthPt;
      continue;
    }
    if (width > 0 && width + spaceWidth + wordWidth > widthPt) {
      starts.push(at);
      width = wordWidth;
    } else {
      width = width > 0 ? width + spaceWidth + wordWidth : wordWidth;
    }
  }
  return starts;
}

/**
 * Document position of a character offset inside a textblock, or null when the offset is past
 * the text. Positions are inside the text nodes, so a cut never lands in a mark or an atom.
 */
function textOffsetToPos(node: PMNode, pos: number, offset: number): number | null {
  let seen = 0;
  let found: number | null = null;
  node.forEach((child, childOffset) => {
    if (found !== null) return;
    const length = child.textContent.length;
    if (child.isText && offset < seen + length) {
      found = pos + 1 + childOffset + (offset - seen);
    } else if (!child.isText && offset === seen) {
      found = pos + 1 + childOffset;
    }
    seen += length;
  });
  return found;
}

/**
 * Model measurement: text blocks are wrapped with the measurer at the page's content width and
 * charged one line height per line. Each line reports its estimated start position, so a
 * paragraph can be cut between lines like in `'dom'` mode. Other blocks (tables, images) use
 * the rendered height when there is one, else a single line.
 */
function createModelMeasure(options: {
  measurer: Measurer;
  widthPt: number;
  font: string;
  sizePt: number;
}): (view: EditorView, node: PMNode, pos: number) => number | BlockMeasure {
  const run: MeasureRun = { font: options.font };
  const lineHeightPx =
    options.measurer.lineHeightPt(options.sizePt, { line: 240, lineRule: 'auto' }, options.font) * PX_PER_PT;
  return (view, node, pos) => {
    if (!node.isTextblock) return domBlockHeight(view, node, pos) || lineHeightPx;
    const starts = wrapLineStarts(node.textContent, run, options.sizePt, options.widthPt, options.measurer);
    const lines = Math.max(starts.length, 1);
    return {
      heightPx: lines * lineHeightPx,
      lineBottomsPx: Array.from({ length: lines }, (_value, index) => (index + 1) * lineHeightPx),
      linePos: (index: number) => {
        const offset = starts[index];
        return index > 0 && offset !== undefined ? textOffsetToPos(node, pos, offset) : null;
      },
    };
  };
}

/** Keep properties read from a top-level block's node attrs (see {@link keepFlagsOf}). */
interface KeepFlags {
  keepNext: boolean;
  keepLines: boolean;
  widowControl: boolean;
}

/** No keep rules: blocks split at any line and never move for their neighbours. */
const NO_KEEP: KeepFlags = { keepNext: false, keepLines: false, widowControl: false };

/** Options for {@link computePageBreaks}. */
export interface ComputeBreaksOptions {
  /**
   * Apply keep-with-next, keep-lines and widow/orphan control. Defaults to true. Without it,
   * blocks split at any line and keep-with-next is ignored.
   */
  keepRules?: boolean;
}

/** A measured top-level block with its keep flags. */
interface PlacedBlock {
  node: PMNode;
  offset: number;
  block: BlockMeasure;
  keep: KeepFlags;
}

/**
 * Reads the keep properties of a top-level block from its node attrs. `keepNext` and
 * `keepLines` are `true` only when set; `widowControl` is on unless set to `false`, which is the
 * Word default. A heading keeps with the next block unless `keepNext` is set to `false`, as the
 * built-in Heading styles do. Styles themselves are not read here.
 */
export function keepFlagsOf(node: PMNode): KeepFlags {
  const attrs = node.attrs as Record<string, unknown>;
  const styleId = typeof attrs.styleId === 'string' ? attrs.styleId : '';
  const isHeading = node.type.name === 'heading' || /^heading\s?\d$/i.test(styleId);
  const keepNext = attrs.keepNext == null ? isHeading : attrs.keepNext === true;
  return {
    keepNext,
    keepLines: attrs.keepLines === true,
    widowControl: attrs.widowControl !== false,
  };
}

/** Height that a chain of keep-with-next blocks needs on one page, from the first block on. */
function keepChainPx(blocks: PlacedBlock[], index: number): number {
  let need = 0;
  let current = index;
  while (current < blocks.length) {
    const item = blocks[current];
    if (item.keep.keepNext && current + 1 < blocks.length) {
      need += item.block.heightPx;
      current += 1;
      continue;
    }
    return need + firstChunkPx(item);
  }
  return need;
}

/** Smallest part of a block that may start a page: all of it when kept together, else two lines (widow/orphan). */
function firstChunkPx(item: PlacedBlock): number {
  const lines = item.block.lineBottomsPx;
  if (item.keep.keepLines || !lines || lines.length < 2) return item.block.heightPx;
  const count = Math.min(minLinesOf(item.block, item.keep.widowControl), lines.length);
  return count >= lines.length ? item.block.heightPx : lines[count - 1];
}

/**
 * Index of the first line that goes to the next page when lines `start..` of a block are placed
 * after `used` px on the page, or -1 when no cut is allowed. At least one line must stay on the
 * page and, with widow/orphan control, at least two lines on each side of the cut. At most
 * `count - 1` lines are placed, so a cut block always keeps its last line on the next page.
 */
/** Fewest lines on each side of a cut for this block. */
function minLinesOf(block: BlockMeasure, widowControl: boolean): number {
  return Math.max(1, block.minLinesPerSide ?? (widowControl ? 2 : 1));
}

function splitIndex(block: BlockMeasure, start: number, used: number, limitPx: number, widowControl: boolean): number {
  const lines = block.lineBottomsPx;
  if (!lines || lines.length < 2 || !block.linePos) return -1;
  const count = lines.length;
  const base = start > 0 ? lines[start - 1] : 0;
  let end = start;
  while (end < count - 1 && used + (lines[end] - base) <= limitPx) end += 1;
  let placed = end - start;
  const min = minLinesOf(block, widowControl);
  const remaining = count - start;
  if (remaining - placed < min) placed = remaining - min;
  if (placed < min) return -1;
  return start + placed;
}

/**
 * Computes the page breaks of the document: block positions where the accumulated height would
 * exceed the content height of a page. A block taller than a page starts its own page.
 *
 * When `measureBlock` returns line positions, a paragraph that crosses the page is cut at the
 * first line that does not fit, and the break is the position of that line. Otherwise breaks
 * fall only between blocks, as before.
 *
 * A `pageBreak` or `sectionBreak` node ends its page, and a section break with its own
 * `pageSetup` sets the content height of the pages after it.
 *
 * With `keepRules` (the default), line cuts follow widow/orphan control (two lines at the bottom
 * and two at the top of a split paragraph, unless `widowControl` is `false`), `keepLines` blocks
 * are never cut, and a `keepNext` block (headings by default) moves to the next page with the
 * start of the following block when they would not fit together. Rules apply only where the
 * measurement has lines or where a block has keep flags set.
 *
 * @example
 * ```typescript
 * const breaks = computePageBreaks(view, 900, (v, node, pos) => node.nodeSize);
 * ```
 */
export function computePageBreaks(
  view: EditorView,
  pageLimitPx: number,
  measureBlock: (view: EditorView, node: PMNode, pos: number) => number | BlockMeasure,
  options: ComputeBreaksOptions = {}
): number[] {
  const keepRules = options.keepRules ?? true;
  let limitPx = pageLimitPx;
  const doc = view.state.doc;
  const blocks: PlacedBlock[] = [];
  doc.forEach((node, offset) => {
    const measured = measureBlock(view, node, offset);
    blocks.push({
      node,
      offset,
      block: typeof measured === 'number' ? { heightPx: measured } : measured,
      keep: keepRules ? keepFlagsOf(node) : NO_KEEP,
    });
  });

  const breaks: number[] = [];
  let used = 0;
  // A page break or section break ends the page; a section break may also change the page size.
  let forceNewPage = false;
  blocks.forEach((item, index) => {
    const { node, offset, block, keep } = item;
    if (forceNewPage) {
      forceNewPage = false;
      if (used > 0) breaks.push(offset);
      used = 0;
    }
    if (node.type.name === 'pageBreak' || node.type.name === 'sectionBreak') {
      if (node.type.name === 'sectionBreak' && isPageSetup(node.attrs.pageSetup)) {
        limitPx = contentHeightPx(node.attrs.pageSetup);
      }
      used += block.heightPx;
      forceNewPage = true;
      return;
    }
    // The unplaced remainder of the block starts at line `start` (document position `cursor`).
    let start = 0;
    let cursor = offset;
    let remaining = block.heightPx;

    // keep-with-next: the block and the start of the next one must share a page. Move the block
    // to a new page when they do not fit here but do fit on one.
    if (keep.keepNext && used > 0 && index + 1 < blocks.length) {
      const need = keepChainPx(blocks, index);
      if (used + need > limitPx && need <= limitPx) {
        breaks.push(cursor);
        used = 0;
      }
    }

    for (;;) {
      if (used + remaining <= limitPx) {
        used += remaining;
        break;
      }
      const split = keep.keepLines ? -1 : splitIndex(block, start, used, limitPx, keep.widowControl);
      const pos = split < 0 || !block.linePos ? null : block.linePos(split);
      const at = pos === null ? null : outsideStartedBlocks(doc, pos);
      if (at !== null && at > cursor && at < offset + node.nodeSize) {
        breaks.push(at);
        remaining = block.heightPx - (block.lineBottomsPx as number[])[split - 1];
        start = split;
        cursor = at;
        used = 0;
        continue;
      }
      // Cannot cut here. A block that starts a page and still does not fit overflows it, as before.
      if (used === 0) {
        used += remaining;
        break;
      }
      breaks.push(cursor);
      used = 0;
    }
  });
  return breaks;
}

/**
 * Moves a break that falls at the very start of nested blocks (a list item, a cell paragraph) to
 * before the outermost of them. The widget then sits between the nested blocks rather than inside
 * the first one, where it would take on that block's list marker. A break at the start of a
 * top-level block's content becomes the position before that block.
 */
export function outsideStartedBlocks(doc: PMNode, pos: number): number {
  const resolved = doc.resolve(pos);
  let adjusted = pos;
  for (let depth = resolved.depth; depth >= 1 && resolved.start(depth) === adjusted; depth -= 1) {
    adjusted = resolved.before(depth);
  }
  return adjusted;
}

/** Default look of the page boundary widget. Injected once per document unless disabled. */
export const PAGINATION_CSS = `
.bb-page-break { display: block; margin: 12px 0; user-select: none; pointer-events: none; list-style: none;
  font: 11px/1.4 system-ui, sans-serif; color: #6b7280; text-indent: 0; }
.bb-page-footer { padding-bottom: 6px; text-align: right; border-bottom: 1px dashed #d1d5db; }
.bb-page-gap { background: var(--bb-page-gap-bg, #e5e7eb); border-radius: 2px; }
.bb-page-header { padding-top: 6px; border-top: 1px dashed #d1d5db; }
tr.bb-page-break { display: table-row; }
tr.bb-page-break > td { padding: 0; border: 0; }
`;

const STYLE_ID = 'bb-pagination-styles';

function injectPaginationStyles(doc: Document | undefined): void {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = PAGINATION_CSS;
  doc.head.appendChild(style);
}

/** Builds the boundary widget DOM for one break. */
function boundaryElement(
  pageLabel: string,
  headerText: string,
  gapPx: number,
  showHeaders: boolean,
  inTable = false
): HTMLElement {
  const box = document.createElement('div');
  const element = inTable ? document.createElement('tr') : box;
  element.className = 'bb-page-break';
  element.setAttribute('contenteditable', 'false');
  if (inTable) {
    // Between table rows the boundary is a full-width row, so the table layout stays valid.
    const cell = document.createElement('td');
    cell.colSpan = 1000;
    cell.appendChild(box);
    element.appendChild(cell);
  }
  const target = inTable ? box : element;
  const footer = document.createElement('div');
  footer.className = 'bb-page-footer';
  footer.textContent = pageLabel;
  target.appendChild(footer);
  const gap = document.createElement('div');
  gap.className = 'bb-page-gap';
  gap.style.height = `${gapPx}px`;
  target.appendChild(gap);
  if (showHeaders) {
    const header = document.createElement('div');
    header.className = 'bb-page-header';
    header.textContent = headerText;
    target.appendChild(header);
  }
  return element;
}

/**
 * Creates the pagination plugin for the editor's Print Layout view.
 *
 * @example
 * ```typescript
 * const plugin = createPaginationPlugin({
 *   getLayout: () => layout,
 *   pageSetup: ir.sections[0].pageSetup,
 *   measure: 'dom',
 *   measurer: await loadFontMeasurer({ fonts }),
 * });
 * const state = EditorState.create({ schema, plugins: [plugin] });
 * ```
 */
export function createPaginationPlugin(options: PaginationPluginOptions = {}): Plugin {
  const setup = options.pageSetup ?? defaultSetup();
  const limitPx = contentHeightPx(setup);
  const gapPx = options.pageGapPx ?? 24;
  const showHeaders = options.showHeaders ?? true;
  const mode: PaginationMeasureMode = options.measure ?? 'block';
  const measurer = options.measurer ?? createHeuristicMeasurer();
  const modelMeasure = createModelMeasure({
    measurer,
    widthPt: setup.size.widthTwips / 20 - setup.margins.left / 20 - setup.margins.right / 20,
    font: options.modelFont ?? 'Carlito',
    sizePt: options.modelSizePt ?? 11,
  });

  // Keep rules (widow/orphan, keepLines, keepNext) apply to line-aware modes. Block mode has no
  // lines to cut, so it keeps its historical between-block behaviour unless a measureBlock
  // override is given.
  const keepRules = mode !== 'block' || options.measureBlock !== undefined;

  const headersFor = (count: number): string[] => {
    const layout = options.getLayout?.();
    if (!layout) return [];
    return Array.from({ length: count }, (_value, index) => {
      const page = layout.pages[index + 1];
      return page ? page.headerText.join(' ') : '';
    });
  };

  /** Chooses the measurement for one pass. `dom` falls back to `model` without a layout. */
  const measurementFor = (view: EditorView): ((v: EditorView, node: PMNode, pos: number) => number | BlockMeasure) => {
    if (options.measureBlock) return options.measureBlock;
    if (mode === 'model') return modelMeasure;
    if (mode === 'dom') {
      const lines = createDomLineMeasurer(view);
      if (!lines.available()) return modelMeasure;
      return (v, node, pos) => {
        const measured: DomBlockLines | null = lines.measureBlock(v, node, pos);
        if (measured) return measured;
        return modelMeasure(v, node, pos);
      };
    }
    return domBlockHeight;
  };

  return new Plugin<PaginationState>({
    key: paginationPluginKey,
    state: {
      init(): PaginationState {
        return { breaks: [], pageCount: 1, headers: [] };
      },
      apply(tr: Transaction, value: PaginationState): PaginationState {
        const meta = tr.getMeta(paginationPluginKey) as Partial<PaginationState> | undefined;
        return meta ? { ...value, ...meta } : value;
      },
    },
    props: {
      decorations(state: EditorState) {
        const pluginState = paginationPluginKey.getState(state);
        if (!pluginState || pluginState.breaks.length === 0) return DecorationSet.empty;
        // Label the pages the editor draws. The layout's count (print) can differ when the editor's
        // rendered fonts differ from the measured ones, and "Page 5 of 4" would be wrong on screen.
        const total = pluginState.pageCount;
        const decorations = pluginState.breaks.map((pos, index) => {
          const pageNumber = index + 2;
          const headerText = pluginState.headers[index] ?? '';
          const parent = state.doc.resolve(pos).parent;
          const inTable = parent.type.spec.tableRole === 'table' || parent.type.name === 'table';
          return Decoration.widget(
            pos,
            () => boundaryElement(`Page ${pageNumber - 1} of ${total}`, headerText, gapPx, showHeaders, inTable),
            { side: -1, key: `bb-break-${pos}-${pageNumber}-${total}`, ignoreSelector: '.bb-page-break' }
          );
        });
        return DecorationSet.create(state.doc, decorations);
      },
    },
    view(editorView: EditorView) {
      if (options.injectStyles !== false) injectPaginationStyles(editorView.dom.ownerDocument);
      let scheduled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let destroyed = false;
      let lastDoc = editorView.state.doc;

      const measureAndSchedule = () => {
        if (destroyed || editorView.isDestroyed) return;
        const breaks = computePageBreaks(editorView, limitPx, measurementFor(editorView), { keepRules });
        const pageCount = breaks.length + 1;
        const current = paginationPluginKey.getState(editorView.state);
        const same =
          current !== undefined &&
          current.breaks.length === breaks.length &&
          current.breaks.every((value, index) => value === breaks[index]);
        if (same) return;
        const tr = editorView.state.tr.setMeta(paginationPluginKey, {
          breaks,
          pageCount,
          headers: headersFor(pageCount),
        });
        editorView.dispatch(tr);
      };

      const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        Promise.resolve().then(() => {
          scheduled = false;
          measureAndSchedule();
        });
      };

      // Layout-dependent changes (resize, late font loads) re-measure after a short debounce.
      // Measuring never changes the document, so the re-measure cannot feed back into itself:
      // a dispatch happens only when the breaks differ.
      const later = () => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          measureAndSchedule();
        }, 100);
      };
      const onResize = () => later();
      const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
      const onFontsLoaded = () => later();
      const canListen = mode === 'dom' && typeof window !== 'undefined';
      if (canListen) {
        window.addEventListener('resize', onResize);
        fonts?.addEventListener?.('loadingdone', onFontsLoaded);
        fonts?.ready?.then(() => {
          if (!destroyed) later();
        });
      }

      schedule();
      return {
        update(view: EditorView) {
          if (view.state.doc !== lastDoc) {
            lastDoc = view.state.doc;
            schedule();
          }
        },
        destroy() {
          destroyed = true;
          scheduled = false;
          if (timer !== null) clearTimeout(timer);
          if (canListen) {
            window.removeEventListener('resize', onResize);
            fonts?.removeEventListener?.('loadingdone', onFontsLoaded);
          }
        },
      };
    },
  });
}

/** A4 portrait with one-inch margins, used when no page setup is given. */
function defaultSetup(): IRSection['pageSetup'] {
  return {
    size: { widthTwips: 11906, heightTwips: 16838 },
    orientation: 'portrait',
    margins: { top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 },
  };
}
