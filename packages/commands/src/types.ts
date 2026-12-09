/**
 * Public types for the BeakBlock command registry.
 *
 * @module
 */

import type { BeakBlockEditor } from '@amusendame/beakblock-core';

/** Context passed to every command callback. */
export interface CommandContext {
  /** The editor the command operates on (the registry must be bound to it). */
  editor: BeakBlockEditor;
  /** Optional arguments supplied by the caller (ribbon gallery value, API call, etc.). */
  args?: unknown;
}

/**
 * A single registered command.
 *
 * Commands are the single source of truth for the ribbon, keyboard shortcuts,
 * context menus, AI tooling and the programmatic API.
 */
export interface CommandDefinition {
  /** Dotted, stable identifier, e.g. `format.bold` or `table.insertRowBelow`. */
  id: string;
  /** Human readable label. */
  label: string;
  /** Longer description, used by search. */
  description?: string;
  /** Lucide-style icon name, e.g. `bold`, `heading-1`. */
  icon?: string;
  /** Grouping key, e.g. `Font`, `Paragraph`, `Insert`. */
  group?: string;
  /** ProseMirror keymap syntax, e.g. `Mod-b`, or several bindings. */
  shortcut?: string | string[];
  /** OperationKind from `@amusendame/beakblock-permissions` this command performs. */
  operation?: string;
  /** Returns false to disable the command in the current state. */
  isEnabled?(ctx: CommandContext): boolean;
  /** Returns true when the command's effect is active at the selection (toggle state). */
  isActive?(ctx: CommandContext): boolean;
  /** Performs the command. Returns true when the document or state changed/was handled. */
  run(ctx: CommandContext): boolean;
  /** When true, the command is recorded for `repeatLast()` (F4) after a successful run. */
  repeatable?: boolean;
}

/**
 * Policy check result.
 *
 * `true` allows the command. `false` denies it. A string denies it and supplies the reason.
 */
export type PolicyResult = boolean | string;

/** Policy hook consulted before every `execute()`. */
export type PolicyCheck = (cmd: CommandDefinition, ctx: CommandContext) => PolicyResult;

/** Event emitted after a command has been executed (or attempted to run). */
export interface CommandExecuteEvent {
  id: string;
  args?: unknown;
  /** The boolean returned by `run()`. */
  result: boolean;
}

/** Listener for `onExecute`. */
export type CommandExecuteListener = (event: CommandExecuteEvent) => void;

/** Event emitted when the policy check denies a command. */
export interface CommandDeniedEvent {
  id: string;
  args?: unknown;
  reason?: string;
}

/** Listener for `onDenied`. */
export type CommandDeniedListener = (event: CommandDeniedEvent) => void;

/** A ranked search hit. */
export interface CommandSearchResult {
  command: CommandDefinition;
  /** Higher is better. */
  score: number;
  /** Human readable shortcut, e.g. `Ctrl+B`. Undefined when the command has no shortcut. */
  shortcutHint?: string;
}

/** Ribbon tab kinds. Contextual tabs only show when `getContextualTabs()` reports them. */
export type RibbonContext = 'table' | 'picture' | 'chart' | 'controlledSection';

/** Control kinds a ribbon command item can render as. */
export type RibbonItemKind = 'button' | 'toggle' | 'dropdown' | 'gallery' | 'color' | 'select';

/** One choice in a ribbon select or colour palette. An empty `value` means "default" or "none". */
export interface RibbonOption {
  value: string;
  label: string;
}

/** A ribbon item that runs a command with no value (buttons, toggles, galleries, dropdowns). */
export interface RibbonCommandItem {
  command: string;
  size?: 'large' | 'small';
  kind?: Exclude<RibbonItemKind, 'select'>;
  /** Swatches shown by a `kind: 'color'` item. Defaults to the shared text colour palette. */
  swatches?: readonly RibbonOption[];
  /** Command run instead of `command` when the swatch with an empty value ("No colour") is chosen. */
  clearCommand?: string;
}

/**
 * A ribbon select (combobox). Choosing an option runs `command` with `{ [argKey]: value }`;
 * choosing the empty-valued option runs `clearCommand` instead.
 */
export interface RibbonSelectItem {
  kind: 'select';
  /** Stable id for the control. Unique within the ribbon. */
  id: string;
  /** Accessible name, e.g. `Font family`. */
  label: string;
  /** Command run with the chosen value. */
  command: string;
  /** Argument key the chosen value is passed under, e.g. `family` or `size`. */
  argKey: string;
  /** Pass the value as a number (for example font sizes). Default false. */
  numeric?: boolean;
  /** Choices, in display order. Include `{ value: '', label: 'Default' }` when a clear command applies. */
  options: readonly RibbonOption[];
  /** Command run when the empty-valued option is chosen. */
  clearCommand?: string;
  /**
   * Current value at the selection, read from the editor. `''` when the mark is absent
   * (default), `null` when the selection holds several values (mixed), `undefined` to show the default.
   */
  getValue?(editor: BeakBlockEditor): string | null | undefined;
  size?: 'large' | 'small';
}

/** A ribbon item: a command reference or a select. Shells skip command ids they do not know. */
export type RibbonItem = RibbonCommandItem | RibbonSelectItem;

/** A ribbon group. */
export interface RibbonGroup {
  id: string;
  label: string;
  items: RibbonItem[];
}

/** A ribbon tab. */
export interface RibbonTab {
  id: string;
  label: string;
  /** When set, the tab is only shown while the matching context is active. */
  contextual?: RibbonContext | string;
  groups: RibbonGroup[];
}

/** Declarative ribbon layout. */
export interface RibbonDefinition {
  tabs: RibbonTab[];
}
