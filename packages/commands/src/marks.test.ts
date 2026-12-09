/**
 * @module
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeakBlockEditor, TextSelection } from '@amusendame/beakblock-core';
import type { Block } from '@amusendame/beakblock-core';

import { readMarkAttribute, resolveSelectOptions } from './marks';

const paragraph = (id: string, text: string): Block => ({
  id,
  type: 'paragraph',
  props: {},
  content: [{ type: 'text', text, styles: {} }],
});

describe('readMarkAttribute', () => {
  let container: HTMLElement;
  let editor: BeakBlockEditor;

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    container = document.createElement('div');
    document.body.appendChild(container);
    editor = new BeakBlockEditor({
      element: container,
      injectStyles: false,
      initialContent: [paragraph('p1', 'hello world')],
    });
  });

  afterEach(() => {
    editor.destroy();
    container.remove();
    vi.unstubAllGlobals();
  });

  it('returns undefined when the mark is absent', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    expect(readMarkAttribute(editor, 'fontFamily', 'family')).toBeUndefined();
  });

  it('reads the value under the caret from the marks at the cursor', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    editor.pm.addMark('fontFamily', { family: 'Arial' });
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 3));
    expect(readMarkAttribute(editor, 'fontFamily', 'family')).toBe('Arial');
  });

  it('reads stored marks when the cursor is empty', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    editor.pm.addMark('fontSize', { size: 14 });
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 3));
    expect(readMarkAttribute(editor, 'fontSize', 'size')).toBe('14');
  });

  it('returns the shared value across a range and null when the range is mixed', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    editor.pm.addMark('fontFamily', { family: 'Arial' });
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 12));
    expect(readMarkAttribute(editor, 'fontFamily', 'family')).toBeNull();

    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    expect(readMarkAttribute(editor, 'fontFamily', 'family')).toBe('Arial');
  });

  it('returns undefined for a mark that is not in the schema', () => {
    expect(readMarkAttribute(editor, 'noSuchMark', 'x')).toBeUndefined();
  });

  it('does not change the document or selection', () => {
    editor.pm.setSelection(TextSelection.create(editor.pm.doc, 1, 6));
    editor.pm.addMark('fontFamily', { family: 'Arial' });
    const doc = editor.pm.state.doc;
    const selection = editor.pm.state.selection;
    readMarkAttribute(editor, 'fontFamily', 'family');
    expect(editor.pm.state.doc).toBe(doc);
    expect(editor.pm.state.selection).toBe(selection);
  });
});

describe('resolveSelectOptions', () => {
  const options = [
    { value: '', label: 'Default' },
    { value: 'Arial', label: 'Arial' },
  ];

  it('returns the options unchanged when the current value is listed, empty or missing', () => {
    expect(resolveSelectOptions(options, 'Arial')).toEqual(options);
    expect(resolveSelectOptions(options, '')).toEqual(options);
    expect(resolveSelectOptions(options, undefined)).toEqual(options);
    expect(resolveSelectOptions(options, null)).toEqual(options);
  });

  it('adds an unlisted current value so the select can show it', () => {
    expect(resolveSelectOptions(options, 'Georgia')).toEqual([...options, { value: 'Georgia', label: 'Georgia' }]);
  });
});
