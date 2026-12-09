/**
 * Word highlighter colours (`ST_HighlightColor`, ECMA-376 17.18.40) and their hex values.
 *
 * The IR keeps the named value in `RunProps.highlight`. The editor stores the hex value in the
 * `highlight` mark. Arbitrary hex colours have no named equivalent in Word, so they map to the nearest
 * named colour on export.
 *
 * @module
 */

/** Named highlight colours and their RGB hex values. */
export const HIGHLIGHT_HEX: Readonly<Record<string, string>> = {
  yellow: '#FFFF00',
  green: '#00FF00',
  cyan: '#00FFFF',
  magenta: '#FF00FF',
  blue: '#0000FF',
  red: '#FF0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#C0C0C0',
  black: '#000000',
  white: '#FFFFFF',
};

/** Hex value of a named highlight colour, or `undefined` for an unknown name. */
export function highlightHex(name: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(HIGHLIGHT_HEX, name) ? HIGHLIGHT_HEX[name] : undefined;
}

/** Parses `#RRGGBB` or `RRGGBB` into channel values, or `null` when the input is not a hex colour. */
function parseHex(value: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/**
 * Named highlight for a value: a known name is returned unchanged, a hex colour maps to the nearest
 * named colour (by RGB distance). Returns `undefined` for anything else.
 *
 * @example
 * ```typescript
 * nearestHighlightName('yellow');   // 'yellow'
 * nearestHighlightName('#FFFF00');  // 'yellow'
 * nearestHighlightName('#FFF200');  // 'yellow'
 * ```
 */
export function nearestHighlightName(value: string): string | undefined {
  if (highlightHex(value) !== undefined) return value;
  const target = parseHex(value);
  if (!target) return undefined;
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [name, hex] of Object.entries(HIGHLIGHT_HEX)) {
    const channels = parseHex(hex);
    if (!channels) continue;
    const distance = channels.reduce((sum, c, i) => sum + (c - target[i]) ** 2, 0);
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

/** Hex colour (`#RRGGBB`, upper case) for a named highlight or a hex value. `undefined` when neither. */
export function highlightColorOf(value: string): string | undefined {
  const named = highlightHex(value);
  if (named !== undefined) return named;
  const channels = parseHex(value);
  if (!channels) return undefined;
  return `#${channels.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
