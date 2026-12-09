/**
 * Shared render helpers for command-driven controls (icons, buttons, shortcut hints).
 *
 * Buttons never call editor methods directly. They read state from the registry and run
 * commands through `registry.execute`.
 *
 * @module
 */

import { h, type VNode } from 'vue';
import type { BeakBlockEditor } from '@amusendame/beakblock-core';
import {
  BUILTIN_ICON_PATHS,
  RIBBON_COLOR_SWATCHES,
  formatShortcutHint,
  hasBuiltinIcon,
  resolveSelectOptions,
  type CommandDefinition,
  type CommandRegistry,
  type RibbonCommandItem,
  type RibbonSelectItem,
} from '@amusendame/beakblock-commands';

/** Sentinel value for the disabled "Mixed" option shown when a selection holds several values. */
const MIXED_VALUE = '__mixed__';

/**
 * Render an icon for a built-in name as an inline SVG with the same glyphs as the React shell.
 * Unknown names fall back to the first letter of the label.
 */
export function renderIcon(icon: string | undefined, label: string): VNode {
  if (icon && hasBuiltinIcon(icon)) {
    return h(
      'svg',
      {
        class: 'bb-office-icon',
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      [h('path', { d: BUILTIN_ICON_PATHS[icon] })]
    );
  }
  return h('span', { class: 'bb-office-button-letter', 'aria-hidden': 'true' }, label.charAt(0).toUpperCase());
}

/** First shortcut of a command as a human-readable hint (e.g. `Ctrl+B`), or undefined. */
export function shortcutHintFor(def: CommandDefinition): string | undefined {
  const first = Array.isArray(def.shortcut) ? def.shortcut[0] : def.shortcut;
  return first ? formatShortcutHint(first) : undefined;
}

/** Options for {@link renderCommandButton}. */
export interface CommandButtonOptions {
  size?: 'large' | 'small';
  kind?: string;
  /** Show the label next to the icon. */
  showLabel?: boolean;
  /** Called after a successful execution. */
  onExecuted?: (id: string) => void;
}

/**
 * Render a command as a button. Pressed state comes from `isActive` for toggles and galleries,
 * disabled state from `canExecute`. Mousedown is suppressed so the editor keeps its selection.
 */
export function renderCommandButton(
  registry: CommandRegistry,
  def: CommandDefinition,
  options: CommandButtonOptions = {}
): VNode {
  const { size = 'small', kind, showLabel = false } = options;
  const hint = shortcutHintFor(def);
  const isToggle = kind === 'toggle' || kind === 'gallery' || kind === 'color';
  const pressed = isToggle && def.isActive ? registry.isActive(def.id) : undefined;
  const disabled = !registry.canExecute(def.id);
  const title = hint ? `${def.label} (${hint})` : def.label;
  const classes = ['bb-office-button', `bb-office-ribbon-button--${size}`];
  if (kind === 'color') classes.push('bb-office-ribbon-button--color');
  if (kind) classes.push(`bb-office-button--${kind}`);

  return h(
    'button',
    {
      type: 'button',
      class: classes.join(' '),
      title,
      'aria-label': def.label,
      'aria-pressed': pressed === undefined ? undefined : String(pressed),
      'aria-keyshortcuts': hint ? hint.replace(/^Ctrl\+/, 'Control+') : undefined,
      disabled,
      'data-command': def.id,
      'data-kind': kind ?? 'button',
      onMousedown: (event: MouseEvent) => event.preventDefault(),
      onClick: () => {
        if (registry.execute(def.id)) options.onExecuted?.(def.id);
      },
    },
    [
      renderIcon(def.icon, def.label),
      kind === 'color' ? h('span', { class: 'bb-office-swatch', 'aria-hidden': 'true' }) : null,
      showLabel || size === 'large' ? h('span', { class: 'bb-office-button-label' }, def.label) : null,
    ]
  );
}

/** Run a command and report whether it executed. Used by select and colour controls. */
export type RibbonRunner = (id: string, args?: unknown) => void;

/**
 * Native `<select>` for a ribbon select item. The value is read from the editor at the selection
 * (so it follows the caret), and choosing an option runs the item's command with the value as an argument.
 */
export function renderSelectControl(
  item: RibbonSelectItem,
  enabled: boolean,
  editor: BeakBlockEditor | null,
  run: RibbonRunner
): VNode {
  const current = editor && !editor.isDestroyed && item.getValue ? item.getValue(editor) : undefined;
  const options = resolveSelectOptions(item.options, current);
  const shown = current === null ? MIXED_VALUE : current ?? '';
  const children: VNode[] = [];
  if (current === null) children.push(h('option', { value: MIXED_VALUE, disabled: true }, 'Mixed'));
  for (const option of options) children.push(h('option', { value: option.value }, option.label));

  return h(
    'select',
    {
      class: 'bb-office-select',
      'aria-label': item.label,
      title: item.label,
      'data-select-id': item.id,
      'data-command': item.command,
      disabled: !enabled,
      value: shown,
      onChange: (event: Event) => {
        const next = (event.target as HTMLSelectElement).value;
        if (next === MIXED_VALUE) return;
        if (next === '' && item.clearCommand) {
          run(item.clearCommand);
          return;
        }
        run(item.command, { [item.argKey]: item.numeric ? Number(next) : next });
      },
    },
    children
  );
}

/**
 * Colour control: a button that opens a swatch popover. The empty-valued swatch runs
 * `clearCommand` when the item has one, otherwise the command with an empty colour.
 */
export function renderColorControl(
  registry: CommandRegistry,
  def: CommandDefinition,
  item: RibbonCommandItem,
  open: boolean,
  onToggle: () => void,
  run: RibbonRunner
): VNode {
  const swatches = item.swatches ?? RIBBON_COLOR_SWATCHES;
  const hint = shortcutHintFor(def);
  const title = hint ? `${def.label} (${hint})` : def.label;
  return h('div', { class: 'bb-office-color-wrap' }, [
    h(
      'button',
      {
        type: 'button',
        class: 'bb-office-button bb-office-ribbon-button--small bb-office-button--color bb-office-button-color',
        title,
        'aria-label': def.label,
        'aria-haspopup': 'true',
        'aria-expanded': String(open),
        disabled: !registry.canExecute(def.id),
        'data-command': def.id,
        'data-kind': 'color',
        onMousedown: (event: MouseEvent) => event.preventDefault(),
        onClick: onToggle,
      },
      [
        renderIcon(def.icon, def.label),
        h('span', { class: 'bb-office-button-label' }, def.label),
        renderIcon('chevron-down', 'v'),
      ]
    ),
    open
      ? h(
          'div',
          { class: 'bb-office-color-popover', role: 'group', 'aria-label': `${def.label} colours` },
          swatches.map((swatch) => {
            const clearId = swatch.value === '' ? item.clearCommand : undefined;
            return h(
              'button',
              {
                type: 'button',
                class: 'bb-office-swatch',
                title: swatch.label,
                'aria-label': swatch.label,
                style: { background: swatch.value || 'transparent' },
                onMousedown: (event: MouseEvent) => event.preventDefault(),
                onClick: () => (clearId ? run(clearId) : run(def.id, { color: swatch.value })),
              },
              swatch.value ? '' : 'A'
            );
          })
        )
      : null,
  ]);
}
