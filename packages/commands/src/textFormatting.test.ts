/**
 * Commands for font family, font size, text highlight, superscript and subscript.
 *
 * @module
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeakBlockEditor, TextSelection } from '@amusendame/beakblock-core';
import type { Block } from '@amusendame/beakblock-core';

import { CommandRegistry } from './registry';
import { createBuiltInCommands } from './builtins';

const paragraph = (id: string, text: string): Block => ({
  id,
  type: 'paragraph',
  props: {},
  content: [{ type: 'text', text, styles: {} }],
});

describe('text formatting commands', () => {
  let container: HTMLElement;
  let editor: BeakBlockEditor;
  let registry: CommandRegistry;

  const select = (from: number, to: number) => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, from, to));
  };
  const has = (from: number, to: number, mark: string) => editor.pm.doc.rangeHasMark(from, to, editor.pm.schema.marks[mark]!);
  const markAttr = (pos: number, mark: string, attr: string) => {
    const $pos = editor.pm.doc.resolve(pos);
    const found = $pos.marks().find((m) => m.type.name === mark);
    return found?.attrs[attr];
  };

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    container = document.createElement('div');
    document.body.appendChild(container);
    editor = new BeakBlockEditor({ element: container, injectStyles: false, initialContent: [paragraph('p1', 'hello world')] });
    registry = new CommandRegistry();
    registry.register(createBuiltInCommands());
    registry.bind(editor);
  });

  afterEach(() => {
    editor.destroy();
    container.remove();
    vi.unstubAllGlobals();
  });

  it('format.fontFamily sets the family and format.clearFontFamily removes it', () => {
    select(1, 6);
    expect(registry.execute('format.fontFamily')).toBe(false);
    expect(registry.execute('format.fontFamily', { family: '   ' })).toBe(false);
    expect(registry.execute('format.fontFamily', { family: 'Calibri' })).toBe(true);
    expect(has(1, 6, 'fontFamily')).toBe(true);
    expect(markAttr(2, 'fontFamily', 'family')).toBe('Calibri');
    expect(registry.isActive('format.fontFamily')).toBe(true);

    select(1, 6);
    expect(registry.execute('format.clearFontFamily')).toBe(true);
    expect(has(1, 6, 'fontFamily')).toBe(false);
  });

  it('format.fontSize sets a size in points and rejects invalid values', () => {
    select(1, 6);
    expect(registry.execute('format.fontSize', { size: 0 })).toBe(false);
    expect(registry.execute('format.fontSize', { size: 'abc' })).toBe(false);
    expect(registry.execute('format.fontSize', { size: '14' })).toBe(true);
    expect(markAttr(2, 'fontSize', 'size')).toBe(14);
    expect(registry.execute('format.clearFontSize')).toBe(true);
    expect(has(1, 6, 'fontSize')).toBe(false);
  });

  it('format.textHighlight defaults to yellow and format.clearTextHighlight removes it', () => {
    select(1, 6);
    expect(registry.execute('format.textHighlight')).toBe(true);
    expect(markAttr(2, 'highlight', 'color')).toBe('#FFFF00');
    expect(registry.execute('format.textHighlight', { color: '#00ff00' })).toBe(true);
    expect(markAttr(2, 'highlight', 'color')).toBe('#00ff00');
    select(1, 6);
    expect(registry.execute('format.clearTextHighlight')).toBe(true);
    expect(has(1, 6, 'highlight')).toBe(false);
  });

  it('keeps the existing format.highlight on background colour, separate from the text highlight', () => {
    select(1, 6);
    registry.execute('format.highlight', { color: '#00ff00' });
    expect(has(1, 6, 'backgroundColor')).toBe(true);
    expect(has(1, 6, 'highlight')).toBe(false);
  });

  it('format.superscript and format.subscript toggle and replace each other', () => {
    select(1, 6);
    expect(registry.execute('format.superscript')).toBe(true);
    expect(registry.isActive('format.superscript')).toBe(true);
    expect(registry.execute('format.subscript')).toBe(true);
    expect(has(1, 6, 'subscript')).toBe(true);
    expect(has(1, 6, 'superscript')).toBe(false);
    expect(registry.isActive('format.superscript')).toBe(false);

    expect(registry.execute('format.subscript')).toBe(true);
    expect(has(1, 6, 'subscript')).toBe(false);
    expect(registry.isActive('format.subscript')).toBe(false);
  });

  it('format.clearVerticalAlign removes both positions', () => {
    select(1, 6);
    registry.execute('format.superscript');
    expect(registry.execute('format.clearVerticalAlign')).toBe(true);
    expect(has(1, 6, 'superscript')).toBe(false);
    expect(has(1, 6, 'subscript')).toBe(false);
  });

  it('binds Mod-. to superscript and Mod-, to subscript', () => {
    const cmds = createBuiltInCommands();
    expect(cmds.find((c) => c.id === 'format.superscript')?.shortcut).toBe('Mod-.');
    expect(cmds.find((c) => c.id === 'format.subscript')?.shortcut).toBe('Mod-,');
  });

  it('enables the new commands in an editable editor', () => {
    for (const id of ['format.fontFamily', 'format.fontSize', 'format.textHighlight', 'format.superscript', 'format.subscript']) {
      expect(registry.canExecute(id, id === 'format.fontFamily' ? { family: 'Arial' } : undefined), id).toBe(true);
    }
  });
});
