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

/** Default block measurement: rendered height plus vertical margins. */
function domBlockHeight(view: EditorView, _node: PMNode, pos: number): number {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return 0;
  const rect = dom.getBoundingClientRect();
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(dom) : null;
  const margin = style ? (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0) : 0;
  return rect.height + margin;
}

/** Counts the lines a text wraps to at `widthPt`, greedily by words. */
function countWrappedLines(text: string, run: MeasureRun, sizePt: number, widthPt: number, measurer: Measurer): number {
  const spaceWidth = measurer.measureText(' ', run, sizePt);
  let lines = 1;
  let width = 0;
  for (const word of text.split(/\s+/)) {
    if (word === '') continue;
    const wordWidth = measurer.measureText(word, run, sizePt);
    if (wordWidth > widthPt) {
      // A word wider than the line breaks by character; count the extra lines it needs.
      if (width > 0) lines += 1;
      lines += Math.floor(wordWidth / widthPt);
      width = wordWidth % widthPt;
      continue;
    }
    if (width > 0 && width + spaceWidth + wordWidth > widthPt) {
      lines += 1;
      width = wordWidth;
    } else {
      width = width > 0 ? width + spaceWidth + wordWidth : wordWidth;
    }
  }
  return lines;
}

/**
 * Model measurement: text blocks are wrapped with the measurer at the page's content width and
 * charged one line height per line. Other blocks (tables, images) use the rendered height when
 * there is one, else a single line.
 */
function createModelMeasure(options: {
  measurer: Measurer;
  widthPt: number;
  font: string;
  sizePt: number;
}): (view: EditorView, node: PMNode, pos: number) => number {
  const run: MeasureRun = { font: options.font };
  const lineHeightPt = options.measurer.lineHeightPt(options.sizePt, { line: 240, lineRule: 'auto' }, options.font);
  return (view, node, pos) => {
    if (node.isTextblock) {
      const lines = countWrappedLines(node.textContent, run, options.sizePt, options.widthPt, options.measurer);
      return Math.max(lines, 1) * lineHeightPt * PX_PER_PT;
    }
    return domBlockHeight(view, node, pos) || lineHeightPt * PX_PER_PT;
  };
}

/**
 * Computes the page breaks of the document: block positions where the accumulated height would
 * exceed the content height of a page. A block taller than a page starts its own page.
 *
 * When `measureBlock` returns line positions, a paragraph that crosses the page is cut at the
 * first line that does not fit, and the break is the position of that line. Otherwise breaks
 * fall only between blocks, as before.
 *
 * @example
 * ```typescript
 * const breaks = computePageBreaks(view, 900, (v, node, pos) => node.nodeSize);
 * ```
 */
export function computePageBreaks(
  view: EditorView,
  limitPx: number,
  measureBlock: (view: EditorView, node: PMNode, pos: number) => number | BlockMeasure
): number[] {
  const breaks: number[] = [];
  let used = 0;
  view.state.doc.forEach((node, offset) => {
    const measured = measureBlock(view, node, offset);
    const block: BlockMeasure = typeof measured === 'number' ? { heightPx: measured } : measured;
    const lines = block.lineBottomsPx ?? [];
    // The unplaced remainder of the block starts at line `start` (document position `cursor`).
    let start = 0;
    let cursor = offset;
    let remaining = block.heightPx;
    for (;;) {
      if (used > 0 && used + remaining > limitPx) {
        const base = start > 0 ? lines[start - 1] : 0;
        let split = -1;
        for (let index = start + 1; index < lines.length; index += 1) {
          if (used + (lines[index - 1] - base) <= limitPx) split = index;
          else break;
        }
        const linePos = split >= 0 && block.linePos ? block.linePos(split) : null;
        const pos = linePos === null ? null : outsideStartedBlocks(view.state.doc, linePos);
        if (pos !== null && pos > cursor && pos < offset + node.nodeSize) {
          breaks.push(pos);
          remaining = block.heightPx - lines[split - 1];
          start = split;
          cursor = pos;
          used = 0;
          continue;
        }
        breaks.push(cursor);
        used = remaining;
        break;
      }
      used += remaining;
      break;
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
        const layout = options.getLayout?.();
        const total = layout ? layout.pageCount : pluginState.pageCount;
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
        const breaks = computePageBreaks(editorView, limitPx, measurementFor(editorView));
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
