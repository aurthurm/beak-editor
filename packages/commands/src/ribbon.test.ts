/**
 * @module
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BeakBlockEditor, TextSelection } from '@amusendame/beakblock-core';

import {
  createDefaultRibbon,
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_OPTIONS,
  getContextualTabs,
  SHADING_SWATCHES,
  WORD_HIGHLIGHT_SWATCHES,
} from './ribbon';
import { createBuiltInCommands } from './builtins';
import type { RibbonItem, RibbonSelectItem } from './types';

const allItems = (): RibbonItem[] =>
  createDefaultRibbon().tabs.flatMap((t) => t.groups.flatMap((g) => g.items));
const selectItems = (): RibbonSelectItem[] =>
  allItems().filter((i): i is RibbonSelectItem => i.kind === 'select');

describe('default ribbon', () => {
  it('declares the standard tabs and contextual tabs in order', () => {
    const ribbon = createDefaultRibbon();
    const ids = ribbon.tabs.map((t) => t.id);
    expect(ids).toEqual([
      'home',
      'insert',
      'layout',
      'references',
      'review',
      'view',
      'qms',
      'table',
      'picture',
      'chart',
      'controlledSection',
    ]);
    const contextual = ribbon.tabs.filter((t) => t.contextual).map((t) => t.contextual);
    expect(contextual).toEqual(['table', 'picture', 'chart', 'controlledSection']);
  });

  it('every item has a dotted command id and groups are non-empty', () => {
    const ribbon = createDefaultRibbon();
    for (const tab of ribbon.tabs) {
      expect(tab.groups.length).toBeGreaterThan(0);
      for (const group of tab.groups) {
        expect(group.items.length).toBeGreaterThan(0);
        for (const item of group.items) {
          expect(item.command).toMatch(/^[a-z][A-Za-z]*(\.[A-Za-z0-9]+)+$/);
        }
      }
    }
  });

  it('references built-in command ids that exist', () => {
    const builtIn = new Set(createBuiltInCommands().map((c) => c.id));
    const ribbon = createDefaultRibbon();
    for (const id of ['format.bold', 'paragraph.align.justify', 'insert.table', 'table.deleteRow', 'history.redo', 'view.mode.controlled']) {
      expect(builtIn.has(id)).toBe(true);
    }
    const refs = ribbon.tabs.flatMap((t) => t.groups.flatMap((g) => g.items.map((i) => i.command)));
    expect(refs.filter((r) => builtIn.has(r)).length).toBeGreaterThan(20);
  });
});

describe('default ribbon font and highlight controls', () => {
  it('puts a font family and a font size select first in the Home > Font group', () => {
    const home = createDefaultRibbon().tabs.find((t) => t.id === 'home')!;
    const font = home.groups.find((g) => g.id === 'font')!;
    expect(font.items[0]).toMatchObject({ kind: 'select', id: 'font-family', command: 'format.fontFamily', argKey: 'family', clearCommand: 'format.clearFontFamily' });
    expect(font.items[1]).toMatchObject({ kind: 'select', id: 'font-size', command: 'format.fontSize', argKey: 'size', numeric: true, clearCommand: 'format.clearFontSize' });
  });

  it('offers the requested families and sizes, each with a Default that clears', () => {
    expect(FONT_FAMILY_OPTIONS.map((o) => o.label)).toEqual(['Default', 'Calibri', 'Cambria', 'Arial', 'Times New Roman', 'Courier New']);
    expect(FONT_FAMILY_OPTIONS[0]!.value).toBe('');
    expect(FONT_SIZE_OPTIONS.map((o) => o.value)).toEqual(['', '8', '9', '10', '11', '12', '14', '16', '18', '20', '24', '28', '36', '48']);
    for (const select of selectItems()) {
      expect(select.options[0]).toEqual({ value: '', label: 'Default' });
      expect(select.clearCommand).toBeTruthy();
    }
  });

  it('gives every select a unique id, an accessible label and a getValue reader', () => {
    const selects = selectItems();
    expect(new Set(selects.map((s) => s.id)).size).toBe(selects.length);
    for (const select of selects) {
      expect(select.label.length).toBeGreaterThan(0);
      expect(typeof select.getValue).toBe('function');
    }
  });

  it('uses Word text highlight for the Font group Highlight button, with Word colours and a clear swatch', () => {
    const items = allItems();
    const highlight = items.find((i) => 'command' in i && i.command === 'format.textHighlight');
    expect(highlight).toMatchObject({ kind: 'color', clearCommand: 'format.clearTextHighlight', swatches: WORD_HIGHLIGHT_SWATCHES });
    expect(WORD_HIGHLIGHT_SWATCHES).toContainEqual({ value: '#FFFF00', label: 'Yellow' });
    expect(WORD_HIGHLIGHT_SWATCHES.at(-1)).toEqual({ value: '', label: 'No highlight' });
    // The shading command is no longer on the Font group.
    const font = createDefaultRibbon().tabs[0]!.groups.find((g) => g.id === 'font')!;
    expect(font.items.some((i) => 'command' in i && i.command === 'format.highlight')).toBe(false);
  });

  it('keeps shading in the Paragraph group with a No shading option', () => {
    const paragraph = createDefaultRibbon().tabs[0]!.groups.find((g) => g.id === 'paragraph')!;
    expect(paragraph.items).toContainEqual(
      expect.objectContaining({ command: 'format.highlight', kind: 'color', clearCommand: 'format.clearShading', swatches: SHADING_SWATCHES })
    );
    expect(SHADING_SWATCHES[0]).toEqual({ value: '', label: 'No shading' });
  });

  it('references command ids that the built-in set registers', () => {
    const builtIn = new Set(createBuiltInCommands().map((c) => c.id));
    const referenced = allItems().flatMap((i) => {
      const ids = [i.command];
      if ('clearCommand' in i && i.clearCommand) ids.push(i.clearCommand);
      if (i.kind === 'select') ids.push(i.command);
      return ids;
    });
    for (const id of referenced.filter((id) => id.startsWith('format.'))) {
      expect(builtIn.has(id), id).toBe(true);
    }
  });
});

describe('getContextualTabs', () => {
  let container: HTMLElement;
  let editor: BeakBlockEditor;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    editor = new BeakBlockEditor({
      element: container,
      injectStyles: false,
      initialContent: [
        { id: 'p1', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'plain', styles: {} }] },
        {
          id: 't1',
          type: 'table',
          props: {},
          children: [
            {
              id: 'r1',
              type: 'tableRow',
              props: {},
              children: [
                {
                  id: 'c1',
                  type: 'tableCell',
                  props: {},
                  children: [
                    { id: 'cp', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'cell', styles: {} }] },
                  ],
                },
              ],
            },
          ],
        } as unknown as import('@amusendame/beakblock-core').Block,
      ],
    });
  });

  afterEach(() => {
    editor.destroy();
    container.remove();
  });

  it('returns no contextual tabs for plain text', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 2));
    expect(getContextualTabs(editor)).toEqual([]);
  });

  it('returns table inside a table cell', () => {
    let cellText = -1;
    editor.pm.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === 'cell') cellText = pos + 1;
    });
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, cellText));
    expect(getContextualTabs(editor)).toEqual(['table']);
  });
});
