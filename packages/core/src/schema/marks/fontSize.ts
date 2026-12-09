/**
 * Font size mark specification.
 *
 * @module
 */

import type { DOMOutputSpec, Mark, MarkSpec } from 'prosemirror-model';

/** Converts a CSS font-size (`pt`, `px` or unitless px) to points; null when it is not absolute. */
export function cssSizeToPt(value: string): number | null {
  const match = /^\s*([\d.]+)\s*(pt|px)?\s*$/i.exec(value);
  if (!match) return null;
  const amount = Number.parseFloat(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const pt = match[2]?.toLowerCase() === 'pt' ? amount : amount * 0.75;
  return Math.round(pt * 2) / 2;
}

/**
 * Font size mark spec. `size` is in points, the unit of `TextStyles.fontSize`, the IR (`sizePt`)
 * and DOCX (`w:sz` is half-points), so the editor shows the size Word will.
 *
 * Pasted `font-size` values in px are converted to points (1px = 0.75pt).
 */
export const fontSizeMark: MarkSpec = {
  attrs: {
    size: {},
  },
  parseDOM: [
    {
      style: 'font-size',
      getAttrs(value: string) {
        const size = cssSizeToPt(value);
        return size === null ? false : { size };
      },
    },
    {
      tag: 'span[data-font-size]',
      getAttrs(dom: HTMLElement) {
        const raw = dom.getAttribute('data-font-size');
        const parsed = raw ? Number.parseFloat(raw) : NaN;
        return Number.isFinite(parsed) && parsed > 0 ? { size: parsed } : false;
      },
    },
  ],
  toDOM(mark: Mark): DOMOutputSpec {
    return [
      'span',
      {
        'data-font-size': String(mark.attrs.size),
        style: `font-size: ${mark.attrs.size}pt;`,
      },
      0,
    ];
  },
};
