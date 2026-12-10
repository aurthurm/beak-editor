/**
 * @module
 */

import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BeakBlockEditor, TextSelection, type Block } from '@amusendame/beakblock-core';
import { CommandRegistry, createBuiltInCommands } from '@amusendame/beakblock-commands';

import { Ribbon } from './Ribbon';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: Root; host: HTMLElement; editor: BeakBlockEditor }> = [];

afterEach(() => {
  while (mounted.length) {
    const { root, host, editor } = mounted.pop()!;
    act(() => root.unmount());
    editor.destroy();
    host.remove();
  }
});

const paragraph = (id: string, text: string): Block => ({
  id,
  type: 'paragraph',
  props: {},
  content: [{ type: 'text', text, styles: {} }],
});

function setup(): { host: HTMLElement; editor: BeakBlockEditor; registry: CommandRegistry } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new BeakBlockEditor({ initialContent: [paragraph('p1', 'Hello office')], injectStyles: false, mode: 'office' });
  const registry = new CommandRegistry();
  registry.register(createBuiltInCommands());
  registry.bind(editor);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(Ribbon, { registry, editor }));
  });
  mounted.push({ root, host, editor });
  return { host, editor, registry };
}

function select(editor: BeakBlockEditor, from: number, to: number): void {
  act(() => {
    editor.pm.dispatch(editor.pm.state.tr.setSelection(TextSelection.create(editor.pm.state.doc, from, to)));
  });
}

/** Change a native select the way a user does: set the value, then fire `change` (React listens for it). */
function choose(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function markOf(editor: BeakBlockEditor, name: string): { attrs: Record<string, unknown> } | undefined {
  let found: { attrs: Record<string, unknown> } | undefined;
  editor.pm.state.doc.descendants((node) => {
    if (found || !node.isText) return;
    const mark = node.marks.find((m) => m.type.name === name);
    if (mark) found = mark;
  });
  return found;
}

const selectEl = (host: HTMLElement, id: string) => host.querySelector<HTMLSelectElement>(`select[data-select-id="${id}"]`)!;

describe('React ribbon: font selects and highlight', () => {
  it('renders the font family and size selects with the value under the caret', () => {
    const { host, editor, registry } = setup();
    select(editor, 1, 6);
    act(() => {
      registry.execute('format.fontFamily', { family: 'Arial' });
      registry.execute('format.fontSize', { size: 14 });
    });
    select(editor, 2, 2);

    const family = selectEl(host, 'font-family');
    const size = selectEl(host, 'font-size');
    expect(family.getAttribute('aria-label')).toBe('Font family');
    expect(size.getAttribute('aria-label')).toBe('Font size');
    expect(family.value).toBe('Arial');
    expect(size.value).toBe('14');
    expect([...family.options].map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Default', 'Calibri', 'Cambria', 'Arial', 'Times New Roman', 'Courier New'])
    );
    expect([...size.options].map((o) => o.value)).toEqual(expect.arrayContaining(['', '8', '12', '48']));
  });

  it('dispatches format.fontFamily and format.fontSize with the chosen value', () => {
    const { host, editor } = setup();
    select(editor, 1, 6);

    choose(selectEl(host, 'font-family'), 'Times New Roman');
    expect(markOf(editor, 'fontFamily')?.attrs.family).toBe('Times New Roman');

    choose(selectEl(host, 'font-size'), '20');
    expect(markOf(editor, 'fontSize')?.attrs.size).toBe(20);
  });

  it('runs the clear commands when Default is chosen', () => {
    const { host, editor, registry } = setup();
    select(editor, 1, 6);
    act(() => {
      registry.execute('format.fontFamily', { family: 'Arial' });
      registry.execute('format.fontSize', { size: 12 });
    });

    choose(selectEl(host, 'font-family'), '');
    choose(selectEl(host, 'font-size'), '');
    expect(markOf(editor, 'fontFamily')).toBeUndefined();
    expect(markOf(editor, 'fontSize')).toBeUndefined();
  });

  it('shows Mixed for a range with different families', () => {
    const { host, editor, registry } = setup();
    select(editor, 1, 6);
    act(() => {
      registry.execute('format.fontFamily', { family: 'Arial' });
    });
    select(editor, 1, 12);
    expect(selectEl(host, 'font-family').value).toBe('__mixed__');
  });

  it('opens the Highlight palette and applies a Word colour, then clears with No highlight', () => {
    const { host, editor } = setup();
    select(editor, 1, 6);

    const trigger = host.querySelector<HTMLButtonElement>('button[data-command="format.textHighlight"]')!;
    expect(trigger.getAttribute('aria-label')).toBe('Highlight');
    expect(host.querySelector('.bb-office-color-popover')).toBeNull();
    click(trigger);
    click(host.querySelector('button[aria-label="Yellow"]')!);
    expect(markOf(editor, 'highlight')?.attrs.color).toBe('#FFFF00');
    expect(host.querySelector('.bb-office-color-popover')).toBeNull();

    select(editor, 1, 6);
    click(host.querySelector('button[data-command="format.textHighlight"]')!);
    click(host.querySelector('button[aria-label="No highlight"]')!);
    expect(markOf(editor, 'highlight')).toBeUndefined();
  });

  it('closes the colour palette on Escape (focus back on its button) and on a press outside it', () => {
    const { host, editor } = setup();
    select(editor, 1, 6);
    const trigger = () => host.querySelector<HTMLButtonElement>('button[data-command="format.textHighlight"]')!;
    click(trigger());
    expect(host.querySelector('.bb-office-color-popover')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('.bb-office-color-popover')).toBeNull();
    expect(document.activeElement).toBe(trigger());

    click(trigger());
    // A press inside the palette keeps it open; a press elsewhere closes it.
    act(() => {
      host.querySelector('.bb-office-color-popover')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(host.querySelector('.bb-office-color-popover')).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(host.querySelector('.bb-office-color-popover')).toBeNull();
  });

  it('shows Shading in the Paragraph group, with No shading removing the background', () => {
    const { host, editor, registry } = setup();
    select(editor, 1, 6);
    act(() => {
      registry.execute('format.highlight', { color: '#ff0000' });
    });
    expect(markOf(editor, 'backgroundColor')).toBeDefined();

    const shading = host.querySelector<HTMLButtonElement>('button[data-command="format.highlight"]')!;
    expect(shading.getAttribute('aria-label')).toBe('Shading');
    expect(shading.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Paragraph');

    select(editor, 1, 6);
    click(shading);
    click(host.querySelector('button[aria-label="No shading"]')!);
    expect(markOf(editor, 'backgroundColor')).toBeUndefined();
  });
});
