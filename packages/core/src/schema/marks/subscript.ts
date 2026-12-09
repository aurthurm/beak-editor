/**
 * Subscript mark specification. Mutually exclusive with `superscript`.
 *
 * @module
 */

import type { DOMOutputSpec, MarkSpec } from 'prosemirror-model';

/**
 * Subscript mark spec. Renders as `<sub>`. Maps to `w:vertAlign w:val="subscript"`.
 *
 * @example
 * ```typescript
 * { type: 'text', text: '2', styles: { subscript: true } }
 * ```
 */
export const subscriptMark: MarkSpec = {
  excludes: 'superscript',
  parseDOM: [
    { tag: 'sub' },
    { style: 'vertical-align=sub' },
  ],
  toDOM(): DOMOutputSpec {
    return ['sub', 0];
  },
};
