/**
 * Superscript mark specification. Mutually exclusive with `subscript`.
 *
 * @module
 */

import type { DOMOutputSpec, MarkSpec } from 'prosemirror-model';

/**
 * Superscript mark spec. Renders as `<sup>`. Maps to `w:vertAlign w:val="superscript"`.
 *
 * @example
 * ```typescript
 * { type: 'text', text: '2', styles: { superscript: true } }
 * ```
 */
export const superscriptMark: MarkSpec = {
  excludes: 'subscript',
  parseDOM: [
    { tag: 'sup' },
    { style: 'vertical-align=super' },
  ],
  toDOM(): DOMOutputSpec {
    return ['sup', 0];
  },
};
