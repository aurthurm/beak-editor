/**
 * Read-only helpers that report a mark attribute at the current selection.
 *
 * Used by ribbon selects to show the font family or size under the caret. Nothing here
 * changes the document or the selection.
 *
 * @module
 */

import type { BeakBlockEditor, Mark } from '@amusendame/beakblock-core';

import type { RibbonOption } from './types';

/** Value reported for the empty-valued "Default" choice. */
export const DEFAULT_OPTION_VALUE = '';

/**
 * The value of `attr` on the `markName` mark at the selection.
 *
 * - Cursor (empty selection): the stored marks, or the marks at the caret.
 * - Range: the value shared by every text node in the range.
 *
 * Returns `undefined` when the mark is absent (default formatting), `null` when the range holds
 * different values (mixed), and the attribute as a string otherwise. Unknown marks return `undefined`.
 */
export function readMarkAttribute(
  editor: BeakBlockEditor,
  markName: string,
  attr: string
): string | null | undefined {
  if (editor.isDestroyed) return undefined;
  const state = editor.pm.state;
  const type = state.schema.marks[markName];
  if (!type) return undefined;

  const { from, to, empty, $from } = state.selection;
  const valueOf = (marks: readonly Mark[]): string | undefined => {
    const mark = type.isInSet(marks);
    if (!mark) return undefined;
    const raw = mark.attrs[attr];
    return raw === undefined || raw === null ? undefined : String(raw);
  };

  if (empty) {
    return valueOf(state.storedMarks ?? $from.marks());
  }

  const values = new Set<string | undefined>();
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) values.add(valueOf(node.marks));
  });
  if (values.size === 0) return undefined;
  if (values.size > 1) return null;
  return [...values][0];
}

/**
 * Options for a select, with the current value added when it is not in the list.
 *
 * A document can hold a font or size the ribbon does not offer. Showing it keeps the select
 * honest instead of silently displaying "Default".
 */
export function resolveSelectOptions(options: readonly RibbonOption[], current: string | null | undefined): RibbonOption[] {
  const list = [...options];
  if (typeof current === 'string' && current !== DEFAULT_OPTION_VALUE && !list.some((o) => o.value === current)) {
    list.push({ value: current, label: current });
  }
  return list;
}
