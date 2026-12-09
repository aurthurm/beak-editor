/**
 * Text highlight mark specification (Word highlighter, `w:highlight`).
 *
 * @module
 */

import type { DOMOutputSpec, Mark, MarkSpec } from 'prosemirror-model';

/**
 * Highlight mark spec. The colour is a hex value (`#FFFF00`). On DOCX export the colour is written
 * as the nearest named `ST_HighlightColor` value, so the highlight survives a Word round trip.
 *
 * Distinct from `backgroundColor`, which carries arbitrary cell-style shading (`w:shd`).
 *
 * @example
 * ```typescript
 * { type: 'text', text: 'Flagged', styles: { highlight: '#FFFF00' } }
 * ```
 */
export const highlightMark: MarkSpec = {
  attrs: {
    color: { default: '#FFFF00' },
  },
  parseDOM: [
    {
      tag: 'span[data-highlight]',
      getAttrs(dom: HTMLElement) {
        return { color: dom.getAttribute('data-highlight') || '#FFFF00' };
      },
    },
  ],
  toDOM(mark: Mark): DOMOutputSpec {
    return [
      'span',
      {
        'data-highlight': mark.attrs.color,
        style: `background-color: ${mark.attrs.color}; border-radius: 2px; padding: 0 2px;`,
      },
      0,
    ];
  },
};
