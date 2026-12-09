/**
 * Font family mark specification.
 *
 * @module
 */

import type { DOMOutputSpec, Mark, MarkSpec } from 'prosemirror-model';

/**
 * Strips quotes and fallbacks from a CSS `font-family` value, keeping the first family name.
 *
 * @example
 * ```typescript
 * firstFontFamily('"Liberation Serif", serif'); // 'Liberation Serif'
 * ```
 */
export function firstFontFamily(value: string): string {
  const first = value.split(',')[0] ?? '';
  return first.trim().replace(/^["']|["']$/g, '').trim();
}

/**
 * Font family mark spec.
 *
 * Renders as a span with an explicit inline `font-family`. The attribute is the family name
 * (for example `Calibri`), which the DOCX importer and exporter read as `w:rFonts`.
 *
 * @example
 * ```typescript
 * { type: 'text', text: 'Serif text', styles: { fontFamily: 'Caladea' } }
 * ```
 */
export const fontFamilyMark: MarkSpec = {
  attrs: {
    family: {},
  },
  parseDOM: [
    {
      style: 'font-family',
      getAttrs(value: string) {
        const family = firstFontFamily(value);
        return family ? { family } : false;
      },
    },
    {
      tag: 'span[data-font-family]',
      getAttrs(dom: HTMLElement) {
        const family = dom.getAttribute('data-font-family');
        return family ? { family } : false;
      },
    },
  ],
  toDOM(mark: Mark): DOMOutputSpec {
    const family = String(mark.attrs.family);
    return [
      'span',
      {
        'data-font-family': family,
        style: `font-family: "${family.replace(/"/g, '')}";`,
      },
      0,
    ];
  },
};
