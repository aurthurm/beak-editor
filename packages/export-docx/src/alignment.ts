/**
 * Text alignment between a paragraph as imported and the paragraph as it is now.
 *
 * After an edit, character offsets no longer match the original runs, so each current character is
 * mapped back to the original text. The unchanged prefix and suffix map one to one. Characters inside
 * the edited middle are new; they take the formatting of the character before them (what Word does when
 * text is typed into a run), or the first character when the edit starts the paragraph.
 *
 * @module
 */

/** How the current text relates to the original text. */
export interface TextAlignment {
  /** Length of the common prefix. */
  prefix: number;
  /** Length of the common suffix (never overlaps the prefix). */
  suffix: number;
  /** Length of the original text. */
  originalLength: number;
  /** Length of the current text. */
  currentLength: number;
}

/**
 * Aligns the current text against the original.
 *
 * @example
 * ```typescript
 * alignText('Hello world', 'Hello big world'); // { prefix: 6, suffix: 5, ... }
 * ```
 */
export function alignText(original: string, current: string): TextAlignment {
  const shorter = Math.min(original.length, current.length);
  let prefix = 0;
  while (prefix < shorter && original[prefix] === current[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    original[original.length - 1 - suffix] === current[current.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return { prefix, suffix, originalLength: original.length, currentLength: current.length };
}

/**
 * Original offset of an unchanged current character, or `-1` when the character lies in the edited middle.
 */
export function originalOffsetOf(align: TextAlignment, at: number): number {
  if (at < align.prefix) return at;
  if (at >= align.currentLength - align.suffix) return at - align.currentLength + align.originalLength;
  return -1;
}

/**
 * For each current character in `[start, end)`, the original offset whose formatting it takes. Unchanged
 * characters map to themselves (shifted in the suffix). Inserted or replaced characters take the offset
 * of the character before the edit, or `0` when the edit starts the paragraph.
 *
 * @example
 * ```typescript
 * // 'Hello big world' over 'Hello world': the inserted 'big ' takes the formatting of the space at 5.
 * originOffsetsOf(alignText('Hello world', 'Hello big world'), 6, 10); // [5, 5, 5, 5]
 * ```
 */
export function originOffsetsOf(align: TextAlignment, start: number, end: number): number[] {
  const typedInto = align.prefix > 0 ? align.prefix - 1 : 0;
  const offsets: number[] = [];
  for (let at = start; at < end; at += 1) {
    const mapped = originalOffsetOf(align, at);
    offsets.push(mapped < 0 ? typedInto : mapped);
  }
  return offsets;
}
