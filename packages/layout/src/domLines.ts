/**
 * DOM line-box measurer for the pagination plugin (genoffice study, recommendation 9).
 *
 * The rendered editor wraps text with the browser's own line breaking and fonts. This module
 * reads the rendered text rectangles of a top-level block, groups them into line boxes, and
 * reports where each line ends. The pagination plugin then cuts a paragraph that crosses a page
 * at a line boundary, so the screen breaks where print breaks.
 *
 * Decorations do not count toward the measurement: page-break widgets inside a block are
 * excluded from the text rectangles and their heights are subtracted from the line positions.
 * Measuring therefore never depends on the boundary widgets that the plugin draws.
 *
 * Without layout (jsdom, a detached or hidden editor), {@link DomLineMeasurer.available} is
 * false and the plugin falls back to the model measurer.
 *
 * @module
 */

import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';

/** A rendered rectangle in viewport pixels. */
export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  height?: number;
}

/** One rendered line box in viewport pixels. */
export interface LineBox {
  top: number;
  bottom: number;
  left: number;
}

/**
 * Groups rendered rectangles into line boxes. Rectangles whose tops are within `tolerancePx`
 * of a line's top belong to that line, so the parts of one line (inline spans, a superscript,
 * a bold word) form one box. Rectangles from consecutive lines overlap when `line-height` is
 * smaller than the font's content area, so grouping compares tops, not vertical overlap.
 *
 * Zero-height rectangles are ignored. The result is sorted by top.
 *
 * @example
 * ```typescript
 * groupLineBoxes([{ top: 0, bottom: 14, left: 0 }, { top: 1, bottom: 15, left: 80 }]);
 * // [{ top: 0, bottom: 15, left: 0 }]
 * ```
 */
export function groupLineBoxes(rects: ReadonlyArray<RectLike>, tolerancePx = 3): LineBox[] {
  const usable = rects
    .filter((rect) => rect.bottom - rect.top > 0)
    .slice()
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: LineBox[] = [];
  for (const rect of usable) {
    const current = lines[lines.length - 1];
    if (current && Math.abs(rect.top - current.top) <= tolerancePx) {
      current.bottom = Math.max(current.bottom, rect.bottom);
      current.left = Math.min(current.left, rect.left);
    } else {
      lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left });
    }
  }
  return lines;
}

/** Measurement of one top-level block from its rendered line boxes. */
export interface DomBlockLines {
  /** Height in px including vertical margins, excluding page-break widgets. */
  heightPx: number;
  /** Bottom of each line, in px from the top of the block, excluding widgets. */
  lineBottomsPx: number[];
  /** Document position where line `index` starts, or null when the browser cannot map it. */
  linePos: (index: number) => number | null;
  /** Set to 1 for tables, whose "lines" are rows (Word splits a table after any row). */
  minLinesPerSide?: number;
}

/** Measures blocks from rendered line boxes. */
export interface DomLineMeasurer {
  /** False when the editor has no layout (jsdom, detached or hidden DOM). */
  available(): boolean;
  /** Line measurement of the block at `pos`, or null when it cannot be measured. */
  measureBlock(view: EditorView, node: PMNode, pos: number): DomBlockLines | null;
}

/** Class of the page-break widget drawn by the pagination plugin. */
const WIDGET_CLASS = '.bb-page-break';
/** `NodeFilter.SHOW_TEXT`, written out so the module does not need the global at import time. */
const SHOW_TEXT = 0x4;

function marginsOf(element: HTMLElement): number {
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : null;
  if (!style) return 0;
  return (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
}

/** True when the root has a rendered box, so line rectangles are meaningful. */
function isLaidOut(root: HTMLElement): boolean {
  if (typeof root.getClientRects !== 'function' || root.getClientRects().length === 0) return false;
  return root.getBoundingClientRect().height > 0;
}

/** Text rectangles of a block, skipping text inside page-break widgets. */
function textRects(element: HTMLElement): RectLike[] {
  const ownerDocument = element.ownerDocument;
  const rects: RectLike[] = [];
  const walker = ownerDocument.createTreeWalker(element, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent?.closest(WIDGET_CLASS)) continue;
    const range = ownerDocument.createRange();
    range.selectNodeContents(node);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.height > 0) rects.push({ top: rect.top, bottom: rect.bottom, left: rect.left, height: rect.height });
    }
  }
  return rects;
}

/**
 * Creates a line measurer for the editor. Pass the editor view (or its root element, which is
 * used only to check that the editor is laid out).
 *
 * @example
 * ```typescript
 * const lines = createDomLineMeasurer(view);
 * if (lines.available()) {
 *   const block = lines.measureBlock(view, node, pos);
 * }
 * ```
 */
export function createDomLineMeasurer(target: EditorView | HTMLElement): DomLineMeasurer {
  const root: HTMLElement | null = isElement(target) ? target : (target.dom as HTMLElement | undefined) ?? null;

  return {
    available(): boolean {
      if (!root || typeof document === 'undefined') return false;
      return isLaidOut(root);
    },
    measureBlock(view: EditorView, node: PMNode, pos: number): DomBlockLines | null {
      const dom = view.nodeDOM(pos);
      if (!isElement(dom)) return null;
      const blockRect = dom.getBoundingClientRect();
      if (blockRect.height <= 0) return null;

      const widgets = Array.from(dom.querySelectorAll<HTMLElement>(WIDGET_CLASS))
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.height > 0);
      const widgetHeight = widgets.reduce((sum, rect) => sum + rect.height, 0);
      const heightPx = blockRect.height + marginsOf(dom) - widgetHeight;

      // Widgets above a line push it down; subtract their heights to get content positions.
      const shiftAbove = (top: number) =>
        widgets.filter((rect) => rect.top < top).reduce((sum, rect) => sum + rect.height, 0);
      // A table is cut only between rows, so its "lines" are its top-level rows.
      if (node?.type.spec.tableRole === 'table') {
        const rows: { pos: number; bottom: number; top: number }[] = [];
        node.forEach((child, childOffset) => {
          if (child.type.spec.tableRole !== 'row') return;
          const rowPos = pos + 1 + childOffset;
          const rowDom = view.nodeDOM(rowPos);
          if (!isElement(rowDom)) return;
          const rect = rowDom.getBoundingClientRect();
          if (rect.height > 0) rows.push({ pos: rowPos, top: rect.top, bottom: rect.bottom });
        });
        if (rows.length > 0) {
          return {
            heightPx,
            lineBottomsPx: rows.map((row) => row.bottom - shiftAbove(row.top) - blockRect.top),
            linePos: (index) => rows[index]?.pos ?? null,
            minLinesPerSide: 1,
          };
        }
      }
      const lines = groupLineBoxes(textRects(dom));
      const lineBottomsPx = lines.map((line) => line.bottom - shiftAbove(line.top) - blockRect.top);
      const linePos = (index: number): number | null => {
        const line = lines[index];
        if (!line) return null;
        const hit = view.posAtCoords({ left: line.left + 1, top: line.top + 1 });
        return hit ? hit.pos : null;
      };
      return { heightPx, lineBottomsPx, linePos };
    },
  };
}

function isElement(value: unknown): value is HTMLElement {
  return typeof HTMLElement !== 'undefined' && value instanceof HTMLElement;
}
