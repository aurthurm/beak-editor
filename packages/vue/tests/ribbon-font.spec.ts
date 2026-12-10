import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick, markRaw } from 'vue';
import { Ribbon } from '@amusendame/beakblock-vue';
import { BeakBlockEditor, TextSelection, type Block } from '@amusendame/beakblock-core';
import { CommandRegistry, createBuiltInCommands } from '@amusendame/beakblock-commands';

const created: BeakBlockEditor[] = [];
const wrappers: Array<{ unmount: () => void }> = [];

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  while (created.length) created.pop()?.destroy();
  document.body.replaceChildren();
});

function paragraph(id: string, text: string): Block {
  return { id, type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }] };
}

function setup(): { editor: BeakBlockEditor; registry: CommandRegistry } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new BeakBlockEditor({ initialContent: [paragraph('p1', 'Hello office')], injectStyles: false, mode: 'office' });
  editor.mount(host);
  created.push(editor);
  const registry = new CommandRegistry();
  registry.register(createBuiltInCommands());
  registry.bind(editor);
  editor.pm.addPlugin(registry.createKeymapPlugin());
  return { editor: markRaw(editor), registry };
}

function select(editor: BeakBlockEditor, from: number, to: number): void {
  editor.pm.dispatch(editor.pm.state.tr.setSelection(TextSelection.create(editor.pm.state.doc, from, to)));
}

/** Find the first mark of the given type anywhere in the document. */
function markOf(editor: BeakBlockEditor, name: string): { attrs: Record<string, unknown> } | undefined {
  let found: { attrs: Record<string, unknown> } | undefined;
  editor.pm.state.doc.descendants((node) => {
    if (found || !node.isText) return;
    const mark = node.marks.find((m) => m.type.name === name);
    if (mark) found = mark;
  });
  return found;
}

describe('office ribbon: font selects and highlight', () => {
  it('renders the font family and size selects with the value under the caret', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    registry.execute('format.fontFamily', { family: 'Arial' });
    registry.execute('format.fontSize', { size: 14 });
    select(editor, 2, 2);

    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    const family = wrapper.find<HTMLSelectElement>('select[data-select-id="font-family"]');
    const size = wrapper.find<HTMLSelectElement>('select[data-select-id="font-size"]');
    expect(family.exists()).toBe(true);
    expect(size.exists()).toBe(true);
    expect(family.attributes('aria-label')).toBe('Font family');
    expect(size.attributes('aria-label')).toBe('Font size');
    expect(family.element.value).toBe('Arial');
    expect(size.element.value).toBe('14');
    expect([...family.element.options].map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Default', 'Calibri', 'Cambria', 'Arial', 'Times New Roman', 'Courier New'])
    );
    expect([...size.element.options].map((o) => o.value)).toEqual(expect.arrayContaining(['8', '48', '']));
  });

  it('dispatches format.fontFamily and format.fontSize with the chosen value', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    await wrapper.find('select[data-select-id="font-family"]').setValue('Cambria');
    expect(markOf(editor, 'fontFamily')?.attrs.family).toBe('Cambria');

    await wrapper.find('select[data-select-id="font-size"]').setValue('24');
    expect(markOf(editor, 'fontSize')?.attrs.size).toBe(24);
  });

  it('runs the clear commands when Default is chosen', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    registry.execute('format.fontFamily', { family: 'Arial' });
    registry.execute('format.fontSize', { size: 12 });
    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    await wrapper.find('select[data-select-id="font-family"]').setValue('');
    await wrapper.find('select[data-select-id="font-size"]').setValue('');
    expect(markOf(editor, 'fontFamily')).toBeUndefined();
    expect(markOf(editor, 'fontSize')).toBeUndefined();
  });

  it('shows Mixed for a range with different families', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    registry.execute('format.fontFamily', { family: 'Arial' });
    select(editor, 1, 12);
    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    const family = wrapper.find<HTMLSelectElement>('select[data-select-id="font-family"]');
    expect(family.element.value).toBe('__mixed__');
    expect(family.element.options[0]!.textContent).toBe('Mixed');
  });

  it('highlights the selection with a Word colour from the Highlight palette, and clears it with No highlight', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    const trigger = wrapper.find('button[data-command="format.textHighlight"]');
    expect(trigger.attributes('aria-label')).toBe('Highlight');
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(false);
    await trigger.trigger('click');
    await nextTick();

    await wrapper.find('button[aria-label="Yellow"]').trigger('click');
    await nextTick();
    expect(markOf(editor, 'highlight')?.attrs.color).toBe('#FFFF00');
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(false);

    select(editor, 1, 6);
    await wrapper.find('button[data-command="format.textHighlight"]').trigger('click');
    await wrapper.find('button[aria-label="No highlight"]').trigger('click');
    await nextTick();
    expect(markOf(editor, 'highlight')).toBeUndefined();
  });

  it('closes the colour palette on Escape (focus back on its button) and on a press outside it', async () => {
    const { editor, registry } = setup();
    select(editor, 1, 6);
    const wrapper = mount(Ribbon, { props: { registry, editor }, attachTo: document.body });
    wrappers.push(wrapper);
    await nextTick();
    const trigger = () => wrapper.find('button[data-command="format.textHighlight"]');
    await trigger().trigger('click');
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger().element);

    await trigger().trigger('click');
    // A press inside the palette keeps it open; a press elsewhere closes it.
    wrapper.find('.bb-office-color-popover').element.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.bb-office-color-popover').exists()).toBe(false);
  });

  it('keeps shading in the Paragraph group under the Shading label', async () => {
    const { editor, registry } = setup();
    const wrapper = mount(Ribbon, { props: { registry, editor } });
    wrappers.push(wrapper);
    await nextTick();

    await wrapper.find('[data-tab="home"]').trigger('click');
    const shading = wrapper.find('button[data-command="format.highlight"]');
    expect(shading.attributes('aria-label')).toBe('Shading');
    expect(shading.element.closest('[data-group]')?.getAttribute('data-group')).toBe('paragraph');
    expect(wrapper.find('select[data-select-id="font-family"]').element.closest('[data-group]')?.getAttribute('data-group')).toBe('font');
  });
});
