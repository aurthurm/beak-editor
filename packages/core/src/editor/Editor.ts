/**
 * BeakBlockEditor - The Main Editor Class.
 *
 * This is the primary entry point for BeakBlock.
 * All APIs are PUBLIC - this is a core principle of BeakBlock.
 *
 * @example
 * ```typescript
 * import { BeakBlockEditor } from '@beakblock/core';
 *
 * const editor = new BeakBlockEditor({
 *   element: document.getElementById('editor'),
 *   initialContent: [{ type: 'paragraph', content: [] }],
 * });
 *
 * // Access ProseMirror directly - no private API hacking!
 * editor.pm.view        // EditorView
 * editor.pm.state       // EditorState
 * editor.pm.dispatch(tr) // Dispatch transaction
 * ```
 *
 * @module
 */

import { EditorView } from 'prosemirror-view';
import type { NodeViewConstructor } from 'prosemirror-view';
import { CodeBlockNodeView, EmbedNodeView, TableOfContentsNodeView, FieldNodeView } from '../nodeviews';
import type { FieldResolver } from '../nodeviews';
import { EditorState, Transaction, Plugin } from 'prosemirror-state';
import { Schema } from 'prosemirror-model';
import type { MarkSpec, NodeSpec } from 'prosemirror-model';
import { history as createHistoryPlugin } from 'prosemirror-history';
import { v4 as uuid } from 'uuid';
import { cloneJson } from '../utils/cloneJson';
import { seedRoomOnce } from './collaborationSeed';
import { collectUnknownContentIssues } from '../blocks/unknownContent';
import type { ValidationIssue } from '../registry/types';

import { ProseMirrorAPI } from '../pm/ProseMirrorAPI';
import {
  EditorConfig,
  defaultConfig,
  EditorEvents,
  EventHandler,
  CollaborationConfig,
  ReviewView,
  REVIEW_VIEWS,
  EDITOR_MODES,
} from './EditorConfig';
import { createSchema } from '../schema';
import type { BeakExtension, EditorMode } from '../extensions';
import { BlockRegistry, createDefaultBlockRegistry } from '../registry';
import { EDITOR_MODE_PLUGIN_KEY } from '../plugins/editorModePlugin';
import { SLASH_MENU_PLUGIN_KEY } from '../plugins/slashMenuPlugin';
import {
  createPlugins,
  undo,
  redo,
  createTrackChangesPlugin,
  getTrackChangesState,
  BEAKBLOCK_META_SKIP_TRACK_CHANGES,
  BEAKBLOCK_META_TRACK_CLEAR_LOG,
  BEAKBLOCK_META_TRACK_REMOVE,
  COMPLIANCE_LOCK_BYPASS_META,
  BEAKBLOCK_META_LOAD_DOCUMENT,
} from '../plugins';
import type { DocumentVersion } from '../versioning/types';
import type { TrackedChangeRecord } from '../plugins/trackChangesPlugin';
import { injectStyles } from '../styles/injectStyles';
import {
  Block,
  PartialBlock,
  BlockIdentifier,
  BlockPlacement,
  blocksToDoc,
  blockToNode,
  nodeToBlock,
  docToBlocks,
} from '../blocks';

/**
 * BeakBlockEditor - The main editor class.
 *
 * Provides a high-level API for block-based editing while exposing
 * all ProseMirror internals through the `pm` property.
 */
/** Options for {@link BeakBlockEditor.setDocument}. */
export interface SetDocumentOptions {
  /**
   * The content is already saved and may contain service-written state (for example signed
   * signature blocks). Guard plugins skip their client-side checks for this load. Use it only for
   * content the server has verified. Default `false`.
   */
  trustedLoad?: boolean;
}

export class BeakBlockEditor {
  /**
   * The ProseMirror API - PUBLIC ACCESS to all PM functionality.
   *
   * This is THE KEY DIFFERENTIATOR of BeakBlock.
   * Unlike BlockNote/Tiptap, everything is accessible here.
   */
  public readonly pm: ProseMirrorAPI;

  /** Internal ProseMirror view */
  private _pmView!: EditorView;

  /** Internal schema */
  private _schema!: Schema;

  /** Configuration */
  private _config: EditorConfig;

  /** Event listeners */
  private _listeners: Map<keyof EditorEvents, Set<EventHandler<unknown>>> = new Map();

  /** Whether the built-in history plugin is currently active */
  private _historyEnabled = true;

  /** Reference to the history plugin instance for dynamic toggling */
  private _historyPlugin: Plugin | null = null;

  /** Collaboration plugins currently active */
  private _collaborationPlugins: Plugin[] = [];
  /** True between enableCollaboration and disableCollaboration (including the pending sync wait). */
  private _collabEnabled = false;
  /** Cancels a pending wait for provider sync, if one is in progress. */
  private _collabCancelPendingSync: (() => void) | null = null;
  /** Stops the seed race observer, if the room was seeded by this client. */
  private _collabSeedCleanup: (() => void) | null = null;

  /** Track changes plugin instance when enabled */
  private _trackChangesPlugin: Plugin | null = null;

  /** Cursor for emitting trackChange events without duplicates */
  private _trackLogEmitPointer = 0;

  /** Destroyed flag */
  private _destroyed = false;

  /** Current editor mode */
  private _mode: EditorMode;

  /** Extensions passed in configuration */
  private _extensions: BeakExtension[];

  /** Whether Word-compatible keyboard behaviour is requested */
  private _wordBehaviour: boolean;

  /** Current review view for revision marks */
  private _reviewView: ReviewView = 'markup';

  /** Host-supplied resolver for field nodes */
  private _fieldResolver: FieldResolver | null = null;

  /**
   * Block definitions for this editor (built-in and extension blocks).
   * Use to validate documents or look up block capabilities.
   */
  public readonly blockRegistry: BlockRegistry;

  constructor(config: EditorConfig = {}) {
    this._config = { ...defaultConfig, ...config };
    this._mode = config.mode ?? 'block';
    if (!EDITOR_MODES.includes(this._mode)) {
      throw new Error(`Unknown editor mode "${String(this._mode)}"`);
    }
    this._wordBehaviour = config.wordBehaviour ?? this._mode !== 'block';
    this._extensions = config.extensions ?? [];

    this.blockRegistry = createDefaultBlockRegistry();
    for (const extension of this._extensions) {
      for (const definition of extension.blocks ?? []) {
        this.blockRegistry.register(definition, { replace: true });
      }
    }

    this.pm = new ProseMirrorAPI(this);

    // Auto-inject styles unless explicitly disabled
    if (this._config.injectStyles !== false) {
      injectStyles();
    }

    const extensionNodes: Record<string, NodeSpec> = {};
    const extensionMarks: Record<string, MarkSpec> = {};
    for (const extension of this._extensions) {
      Object.assign(extensionNodes, extension.nodes ?? {});
      Object.assign(extensionMarks, extension.marks ?? {});
    }
    this._schema = createSchema(
      { ...extensionNodes, ...(this._config.customNodes ?? {}) },
      { ...extensionMarks, ...(this._config.customMarks ?? {}) }
    );
    this._initTrackChangesFromConfig();
    this._createEditor();

    if (this._config.autoFocus) {
      this.focus(this._config.autoFocus === 'start' ? 'start' : 'end');
    }
  }

  // ===========================================================================
  // EDITOR LIFECYCLE
  // ===========================================================================

  private _initTrackChangesFromConfig(): void {
    const tc = this._config.trackChanges;
    if (tc === true) {
      this._trackChangesPlugin = createTrackChangesPlugin({});
    } else if (typeof tc === 'object' && tc !== null && tc.enabled !== false) {
      this._trackChangesPlugin = createTrackChangesPlugin({ authorId: tc.authorId });
    } else {
      this._trackChangesPlugin = null;
    }
  }

  private _coreManagedPlugins(): Plugin[] {
    const core: Plugin[] = [];
    if (this._historyPlugin) core.push(this._historyPlugin);
    if (this._trackChangesPlugin) core.push(this._trackChangesPlugin);
    return core;
  }

  private _trackChangesInsertIndex(plugins: Plugin[]): number {
    if (this._historyPlugin) {
      const i = plugins.indexOf(this._historyPlugin);
      if (i >= 0) return i + 1;
    }
    if (this._collaborationPlugins.length > 0) {
      const last = this._collaborationPlugins[this._collaborationPlugins.length - 1];
      if (last) {
        const i = plugins.indexOf(last);
        if (i >= 0) return i + 1;
      }
    }
    return 0;
  }

  private _createEditor(): void {
    const doc = blocksToDoc(this._schema, this._config.initialContent);
    this._historyEnabled = this._config.history !== false;
    const pmConfig = this._config.prosemirror ?? {};
    const { plugins: _viewPlugins, nodeViews: userNodeViews, ...viewConfig } = pmConfig;

    // Create the history plugin separately so we can toggle it at runtime
    this._historyPlugin = this._historyEnabled ? createHistoryPlugin() : null;

    const extensionPlugins = this._extensions.flatMap((extension) =>
      extension.plugins?.({ schema: this._schema, editor: this }) ?? []
    );

    const plugins = createPlugins({
      schema: this._schema,
      toggleMark: (name) => this.pm.toggleMark(name),
      inputRules: this._config.inputRules,
      markdownPaste: this._config.markdownPaste,
      complianceLock: this._config.complianceLock,
      dragDrop: this._config.dragDrop,
      history: false, // We manage history ourselves
      mode: this._mode,
      wordBehaviour: this._wordBehaviour,
      additionalPlugins: [
        ...this._coreManagedPlugins(),
        ...extensionPlugins,
        ...(this._config.prosemirror?.plugins ?? []),
      ],
    });

    const state = EditorState.create({ doc, schema: this._schema, plugins });

    this._pmView = new EditorView(this._config.element ?? null, {
      state,
      editable: () => this._config.editable !== false,
      dispatchTransaction: this._handleTransaction.bind(this),
      // Computed on each state update so setMode / setReviewView take effect
      attributes: () => ({
        class: `beakblock-editor beakblock-review-view-${this._reviewView}`,
        role: 'textbox',
        'aria-multiline': 'true',
        'data-beakblock-mode': this._mode,
      }),
      nodeViews: this._buildNodeViews(userNodeViews),
      ...viewConfig,
    });
  }

  /**
   * Builds the node view map: built-in views, field view, extension views,
   * then user-supplied views (which take precedence).
   */
  private _buildNodeViews(
    userNodeViews?: Record<string, NodeViewConstructor>
  ): Record<string, NodeViewConstructor> {
    const extensionNodeViews: Record<string, NodeViewConstructor> = {};
    for (const extension of this._extensions) {
      Object.assign(extensionNodeViews, extension.nodeViews ?? {});
    }
    return {
      ...(this._schema.nodes.tableOfContents
        ? {
            tableOfContents: (node, view, getPos) =>
              new TableOfContentsNodeView(node, view, getPos),
          }
        : {}),
      ...(this._schema.nodes.embed
        ? {
            embed: (node, view, getPos) => new EmbedNodeView(node, view, getPos),
          }
        : {}),
      ...(this._schema.nodes.codeBlock
        ? {
            codeBlock: (node, view, getPos) => new CodeBlockNodeView(node, view, getPos),
          }
        : {}),
      ...(this._schema.nodes.field
        ? {
            field: (node) => new FieldNodeView(node, () => this._fieldResolver),
          }
        : {}),
      ...extensionNodeViews,
      ...(userNodeViews ?? {}),
    };
  }

  private _handleTransaction(tr: Transaction): void {
    if (this._destroyed) return;

    const newState = this._pmView.state.apply(tr);
    this._pmView.updateState(newState);

    if (tr.docChanged) {
      const blocks = this.getDocument();
      this._emit('change', { blocks });
      this._config.onUpdate?.(blocks);

      if (this._trackChangesPlugin && !tr.getMeta(BEAKBLOCK_META_SKIP_TRACK_CHANGES)) {
        const st = getTrackChangesState(this._pmView.state);
        if (st && st.log.length > this._trackLogEmitPointer) {
          for (let i = this._trackLogEmitPointer; i < st.log.length; i++) {
            const entry = st.log[i];
            if (entry) this._emit('trackChange', { entry });
          }
          this._trackLogEmitPointer = st.log.length;
        }
      }
    }

    if (tr.selectionSet) {
      const blocks = this.getSelectedBlocks();
      this._emit('selectionChange', { blocks });
      this._config.onSelectionChange?.(blocks);
    }

    this._emit('transaction', { transaction: tr });
  }

  // ===========================================================================
  // MODES, REVIEW VIEW AND FIELDS
  // ===========================================================================

  /** Returns the current editor mode. */
  getMode(): EditorMode {
    return this._mode;
  }

  /**
   * Switches the editor mode. Emits `modeChange`.
   *
   * In `office` and `controlled` modes the slash menu and drag handles are
   * disabled. Document content is unchanged.
   *
   * @param mode - The mode to switch to
   */
  setMode(mode: EditorMode): void {
    if (!EDITOR_MODES.includes(mode)) {
      throw new Error(`Unknown editor mode "${String(mode)}"`);
    }
    const previousMode = this._mode;
    if (mode === previousMode || this._destroyed) return;

    this._mode = mode;
    this._config.mode = mode;

    const tr = this.pm.createTransaction();
    tr.setMeta(EDITOR_MODE_PLUGIN_KEY, mode);
    tr.setMeta('addToHistory', false);
    if (mode !== 'block') {
      // Close an open slash menu when block chrome is turned off
      tr.setMeta(SLASH_MENU_PLUGIN_KEY, { close: true });
    }
    this.pm.dispatch(tr);

    this._emit('modeChange', { mode, previousMode });
  }

  /** Returns the current review view used for revision marks. */
  getReviewView(): ReviewView {
    return this._reviewView;
  }

  /**
   * Chooses how revision marks are displayed.
   *
   * - `'markup'`: insertions underlined, deletions struck through
   * - `'final'`: deletions hidden, insertions shown as plain text
   * - `'original'`: insertions hidden, deletions shown as plain text
   *
   * @param view - The review view
   */
  setReviewView(view: ReviewView): void {
    if (!REVIEW_VIEWS.includes(view)) {
      throw new Error(`Unknown review view "${String(view)}"`);
    }
    this._reviewView = view;
    if (this._destroyed) return;
    // Any transaction refreshes the root attributes
    const tr = this.pm.createTransaction();
    tr.setMeta('addToHistory', false);
    this.pm.dispatch(tr);
  }

  /**
   * Sets the resolver used to display `field` nodes. The resolver receives
   * the field's attrs and returns the text to show, or `null` to use the
   * field's fallback. Pass `null` to clear. Field views are redrawn.
   *
   * @example
   * ```typescript
   * editor.setFieldResolver((attrs) =>
   *   attrs.fieldType === 'DOCPROPERTY' && attrs.name === 'docNumber' ? 'SOP-042' : null
   * );
   * ```
   */
  setFieldResolver(resolver: FieldResolver | null): void {
    this._fieldResolver = resolver;
    if (this._destroyed) return;
    this._pmView.setProps({ nodeViews: this._buildNodeViews(this._config.prosemirror?.nodeViews) });
  }

  // ===========================================================================
  // DOCUMENT OPERATIONS
  // ===========================================================================

  /**
   * Get the entire document as an array of blocks.
   *
   * @example
   * ```typescript
   * const blocks = editor.getDocument();
   * console.log(JSON.stringify(blocks, null, 2));
   * ```
   */
  getDocument(): Block[] {
    return docToBlocks(this.pm.doc);
  }

  /**
   * Lists the content in the current document that the editor does not understand: unregistered
   * block types (kept as read-only placeholders), unregistered inline items and props that no
   * block type declares. Each issue names the block it concerns. The content is kept unchanged in
   * {@link getDocument}; this only reports it.
   *
   * @example
   * ```typescript
   * for (const issue of editor.getLoadDiagnostics()) console.warn(issue.code, issue.blockId);
   * ```
   */
  getLoadDiagnostics(): ValidationIssue[] {
    return collectUnknownContentIssues(this.pm.doc);
  }

  /**
   * Replace the entire document content.
   *
   * By default the load is an ordinary edit, and plugins check it as one. Pass `trustedLoad: true`
   * to load content that was already saved, such as a released document with signed signatures.
   * Guard plugins then skip their client-side checks for this load. That is for display and UX
   * only: the server must still verify the document (`verifyDocumentChange`).
   *
   * @example
   * ```typescript
   * editor.setDocument([
   *   { id: '1', type: 'heading', props: { level: 1 }, content: [{ type: 'text', text: 'Title', styles: {} }] },
   *   { id: '2', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Content', styles: {} }] },
   * ]);
   * ```
   */
  setDocument(blocks: PartialBlock[], options: SetDocumentOptions = {}): void {
    const doc = blocksToDoc(this._schema, blocks);
    const before = this.pm.doc;
    const tr = this.pm.createTransaction();
    tr.setMeta(BEAKBLOCK_META_SKIP_TRACK_CHANGES, true);
    tr.setMeta(BEAKBLOCK_META_TRACK_CLEAR_LOG, true);
    tr.setMeta(COMPLIANCE_LOCK_BYPASS_META, true);
    if (options.trustedLoad === true) tr.setMeta(BEAKBLOCK_META_LOAD_DOCUMENT, true);
    tr.replaceWith(0, this.pm.doc.content.size, doc.content);
    this.pm.dispatch(tr);
    // A rejected transaction leaves the same doc object in place. Report it rather than
    // leaving the caller with the old document and no sign of why.
    if (blocks.length > 0 && this.pm.doc === before) {
      console.warn('BeakBlock: setDocument was rejected by a plugin; the previous document is still shown.');
      return;
    }
    const issues = this.getLoadDiagnostics();
    if (issues.length > 0) this._emit('loadDiagnostics', { issues });
  }

  // ===========================================================================
  // VERSIONING (pluggable snapshots)
  // ===========================================================================

  /**
   * Save the current document as a new version using the configured adapter.
   */
  async saveVersion(options?: {
    label?: string;
    meta?: Record<string, unknown>;
  }): Promise<DocumentVersion> {
    const adapter = this._config.versioning?.adapter;
    if (!adapter) {
      throw new Error('Versioning is not configured. Pass versioning.adapter in EditorConfig.');
    }
    const version: DocumentVersion = {
      id: uuid(),
      createdAt: new Date().toISOString(),
      label: options?.label,
      blocks: cloneJson(this.getDocument()),
      meta: options?.meta,
    };
    await adapter.saveVersion(version);
    this._emit('versionSaved', { version });
    return version;
  }

  /** List saved versions (newest first when using InMemoryVersioningAdapter). */
  async listVersions(): Promise<DocumentVersion[]> {
    const adapter = this._config.versioning?.adapter;
    if (!adapter) {
      throw new Error('Versioning is not configured. Pass versioning.adapter in EditorConfig.');
    }
    return adapter.listVersions();
  }

  /** Load one version by id without applying it. */
  async getVersion(id: string): Promise<DocumentVersion | null> {
    const adapter = this._config.versioning?.adapter;
    if (!adapter) {
      throw new Error('Versioning is not configured. Pass versioning.adapter in EditorConfig.');
    }
    return adapter.getVersion(id);
  }

  /**
   * Replace the editor content with a saved version.
   * Refreshes the undo stack when history is enabled. Prefer disabling Y.js collaboration first.
   *
   * @returns false if the version id was not found
   */
  async restoreVersion(id: string): Promise<boolean> {
    const adapter = this._config.versioning?.adapter;
    if (!adapter) {
      throw new Error('Versioning is not configured. Pass versioning.adapter in EditorConfig.');
    }
    const version = await adapter.getVersion(id);
    if (!version) return false;

    this.setDocument(version.blocks);

    if (this._historyEnabled) {
      this.disableHistory();
      this.enableHistory();
    }

    const st = getTrackChangesState(this._pmView.state);
    this._trackLogEmitPointer = st?.log.length ?? 0;

    this._emit('versionRestored', { version });
    return true;
  }

  // ===========================================================================
  // TRACK CHANGES
  // ===========================================================================

  /** Whether the track-changes plugin is active. */
  get isTrackChangesEnabled(): boolean {
    return this._trackChangesPlugin !== null;
  }

  /**
   * Pending track-change records (since the plugin was enabled or state was last reset).
   */
  getPendingTrackChanges(): TrackedChangeRecord[] {
    return getTrackChangesState(this._pmView.state)?.log ?? [];
  }

  /**
   * Accept a pending track change: keep the current document text and remove highlights for this hunk.
   */
  acceptTrackedChange(id: string): boolean {
    if (!this._trackChangesPlugin) return false;
    const log = getTrackChangesState(this._pmView.state)?.log ?? [];
    if (!log.some((e) => e.id === id)) return false;
    const tr = this._pmView.state.tr;
    tr.setMeta(BEAKBLOCK_META_SKIP_TRACK_CHANGES, true);
    tr.setMeta(BEAKBLOCK_META_TRACK_REMOVE, id);
    this._pmView.dispatch(tr);
    const st = getTrackChangesState(this._pmView.state);
    this._trackLogEmitPointer = st?.log.length ?? 0;
    return true;
  }

  /**
   * Reject a pending track change: undo the insertion and/or restore deleted text for this hunk.
   */
  rejectTrackedChange(id: string): boolean {
    if (!this._trackChangesPlugin) return false;
    const log = getTrackChangesState(this._pmView.state)?.log ?? [];
    const entry = log.find((e) => e.id === id);
    if (!entry) return false;

    const schema = this._pmView.state.schema;
    let tr = this._pmView.state.tr;

    if (entry.insertRange && entry.insertRange.from < entry.insertRange.to) {
      tr = tr.delete(entry.insertRange.from, entry.insertRange.to);
    }

    if (entry.deletedText && entry.deleteWidgetPos !== undefined) {
      const pos = tr.mapping.map(entry.deleteWidgetPos, -1);
      tr = tr.insert(pos, schema.text(entry.deletedText));
    }

    tr.setMeta(BEAKBLOCK_META_SKIP_TRACK_CHANGES, true);
    tr.setMeta(BEAKBLOCK_META_TRACK_REMOVE, id);
    this._pmView.dispatch(tr);
    const st = getTrackChangesState(this._pmView.state);
    this._trackLogEmitPointer = st?.log.length ?? 0;
    return true;
  }

  /**
   * Highlight inserts/deletes and record a change log. Inserts the plugin after history (or after collaboration plugins).
   */
  enableTrackChanges(options?: { authorId?: string }): void {
    if (this._trackChangesPlugin) return;

    this._trackChangesPlugin = createTrackChangesPlugin({ authorId: options?.authorId });
    const plugins = [...this._pmView.state.plugins];
    const insertAt = this._trackChangesInsertIndex(plugins);
    plugins.splice(insertAt, 0, this._trackChangesPlugin);
    this._pmView.updateState(this._pmView.state.reconfigure({ plugins }));
    this._trackLogEmitPointer = getTrackChangesState(this._pmView.state)?.log.length ?? 0;
  }

  /**
   * Remove track-changes decorations and logging (plugin removed; enable again for a fresh log).
   */
  disableTrackChanges(): void {
    if (!this._trackChangesPlugin) return;

    const tc = this._trackChangesPlugin;
    this._trackChangesPlugin = null;
    const plugins = this._pmView.state.plugins.filter((p) => p !== tc);
    this._pmView.updateState(this._pmView.state.reconfigure({ plugins }));
    this._trackLogEmitPointer = 0;
  }

  /**
   * Find a block by its ID.
   *
   * @param id - The block's unique identifier
   * @returns The block if found, undefined otherwise
   *
   * @example
   * ```typescript
   * const block = editor.getBlock('my-block-id');
   * if (block) {
   *   console.log(block.type, block.props);
   * }
   * ```
   */
  getBlock(id: string): Block | undefined {
    let result: Block | undefined;
    this.pm.doc.descendants((node, _pos) => {
      if (node.attrs.id === id) {
        result = nodeToBlock(node);
        return false;
      }
    });
    return result;
  }

  /**
   * Get blocks that overlap with the current selection.
   *
   * @returns Array of blocks within the selection range
   */
  getSelectedBlocks(): Block[] {
    const { from, to } = this.pm.selection;
    const blocks: Block[] = [];
    this.pm.doc.nodesBetween(from, to, (node, _pos) => {
      if (node.isBlock && node.type.name !== 'doc') {
        blocks.push(nodeToBlock(node));
      }
    });
    return blocks;
  }

  // ===========================================================================
  // BLOCK OPERATIONS
  // ===========================================================================

  /**
   * Insert new blocks relative to an existing block.
   *
   * @param blocks - Blocks to insert (IDs will be generated if not provided)
   * @param referenceBlock - The block ID or block object to position relative to
   * @param placement - Insert 'before' or 'after' the reference block
   *
   * @example
   * ```typescript
   * // Insert a paragraph after block with id 'intro'
   * editor.insertBlocks(
   *   [{ type: 'paragraph', content: [{ type: 'text', text: 'New paragraph', styles: {} }] }],
   *   'intro',
   *   'after'
   * );
   * ```
   */
  insertBlocks(
    blocks: PartialBlock[],
    referenceBlock: BlockIdentifier,
    placement: BlockPlacement = 'after'
  ): void {
    const refId = typeof referenceBlock === 'string' ? referenceBlock : referenceBlock.id;
    let insertPos: number | null = null;

    this.pm.doc.descendants((node, pos) => {
      if (node.attrs.id === refId) {
        insertPos = placement === 'before' ? pos : pos + node.nodeSize;
        return false;
      }
    });

    if (insertPos === null) {
      console.warn(`Reference block not found: ${refId}`);
      return;
    }

    const nodes = blocks.map((block) =>
      blockToNode(this._schema, block)
    );

    const tr = this.pm.createTransaction();
    tr.insert(insertPos, nodes);
    this.pm.dispatch(tr);
  }

  /**
   * Update a block's properties.
   *
   * @param block - The block ID or block object to update
   * @param update - Partial block with new props values
   *
   * @example
   * ```typescript
   * // Change a heading's level
   * editor.updateBlock('my-heading', { props: { level: 2 } });
   * ```
   */
  updateBlock(block: BlockIdentifier, update: Partial<Block>): void {
    const id = typeof block === 'string' ? block : block.id;
    this.pm.doc.descendants((node, pos) => {
      if (node.attrs.id === id) {
        this.pm.setNodeAttrs(pos, { ...node.attrs, ...update.props });
        return false;
      }
    });
  }

  /**
   * Remove blocks from the document.
   *
   * @param blocks - Array of block IDs or block objects to remove
   *
   * @example
   * ```typescript
   * editor.removeBlocks(['block-1', 'block-2']);
   * ```
   */
  removeBlocks(blocks: BlockIdentifier[]): void {
    // Use Set for O(1) lookups when checking block IDs
    const ids = new Set(blocks.map((b) => (typeof b === 'string' ? b : b.id)));
    const tr = this.pm.createTransaction();
    const toDelete: Array<{ from: number; to: number }> = [];

    this.pm.doc.descendants((node, pos) => {
      if (ids.has(node.attrs.id)) {
        toDelete.push({ from: pos, to: pos + node.nodeSize });
      }
    });

    // Delete in reverse order to preserve positions during iteration
    toDelete.reverse().forEach(({ from, to }) => tr.delete(from, to));
    this.pm.dispatch(tr);
  }

  // ===========================================================================
  // HISTORY (UNDO/REDO)
  // ===========================================================================

  /**
   * Undo the last change.
   *
   * @returns True if undo was performed, false if nothing to undo
   *
   * @example
   * ```typescript
   * editor.undo();
   * ```
   */
  undo(): boolean {
    return undo(this._pmView.state, this._pmView.dispatch);
  }

  /**
   * Redo the last undone change.
   *
   * @returns True if redo was performed, false if nothing to redo
   *
   * @example
   * ```typescript
   * editor.redo();
   * ```
   */
  redo(): boolean {
    return redo(this._pmView.state, this._pmView.dispatch);
  }

  /**
   * Whether the history (undo/redo) plugin is currently enabled.
   */
  get isHistoryEnabled(): boolean {
    return this._historyEnabled;
  }

  /**
   * Disable the history plugin at runtime.
   *
   * This is required when using y.js collaboration, as y-prosemirror
   * provides its own undo manager that conflicts with prosemirror-history.
   * The editor is reconfigured in place — no reload needed.
   *
   * @example
   * ```typescript
   * editor.disableHistory();
   * ```
   */
  disableHistory(): void {
    if (!this._historyEnabled || !this._historyPlugin) return;
    this._historyEnabled = false;

    const plugins = this._pmView.state.plugins.filter(p => p !== this._historyPlugin);
    const newState = this._pmView.state.reconfigure({ plugins });
    this._pmView.updateState(newState);
  }

  /**
   * Re-enable the history plugin at runtime.
   *
   * Restores the prosemirror-history plugin after it was disabled.
   * A fresh history plugin is created (previous undo stack is lost).
   *
   * @example
   * ```typescript
   * editor.enableHistory();
   * ```
   */
  enableHistory(): void {
    if (this._historyEnabled) return;
    this._historyEnabled = true;

    // Create a fresh history plugin (old undo stack is gone)
    this._historyPlugin = createHistoryPlugin();

    const plugins = [this._historyPlugin, ...this._pmView.state.plugins];
    const newState = this._pmView.state.reconfigure({ plugins });
    this._pmView.updateState(newState);
  }

  // ===========================================================================
  // COLLABORATION (Y.js)
  // ===========================================================================

  /**
   * Whether collaboration is currently enabled.
   */
  get isCollaborating(): boolean {
    return this._collaborationPlugins.length > 0;
  }

  /**
   * Whether collaboration was requested but is still waiting for the
   * provider to sync (see `CollaborationConfig.sync`).
   */
  get isCollaborationPending(): boolean {
    return this._collabEnabled && this._collaborationPlugins.length === 0;
  }

  /**
   * Enable real-time collaboration using y.js.
   *
   * This automatically disables the built-in history plugin
   * (y-prosemirror provides its own undo manager).
   * The editor is reconfigured in place — no reload needed.
   *
   * When `config.sync` is provided, collaboration plugins are attached only
   * after the provider reports `sync`. If the room is empty at that point,
   * `config.sync.seed` writes the current document into the shared fragment,
   * at most once per room. Without `sync`, plugins attach immediately.
   *
   * @param config - Collaboration configuration with y-prosemirror plugins
   *
   * @example
   * ```typescript
   * import * as Y from 'yjs';
   * import { WebsocketProvider } from 'y-websocket';
   * import { ySyncPlugin, yCursorPlugin, yUndoPlugin, prosemirrorToYXmlFragment } from 'y-prosemirror';
   *
   * const ydoc = new Y.Doc();
   * const provider = new WebsocketProvider('ws://localhost:1234', 'room', ydoc);
   * const fragment = ydoc.getXmlFragment('prosemirror');
   *
   * editor.enableCollaboration({
   *   plugins: [
   *     ySyncPlugin(fragment),
   *     yCursorPlugin(provider.awareness),
   *     yUndoPlugin(),
   *   ],
   *   sync: {
   *     provider,
   *     ydoc,
   *     fragment,
   *     seed: (doc) => prosemirrorToYXmlFragment(doc, fragment),
   *   },
   * });
   * ```
   */
  enableCollaboration(config: CollaborationConfig): void {
    if (this._collabEnabled) {
      this.disableCollaboration();
    }

    // Disable history — y-prosemirror has its own undo manager
    this.disableHistory();
    this._collabEnabled = true;

    const plugins = [...config.plugins];
    const sync = config.sync;
    if (!sync) {
      this._activateCollaboration(plugins);
      return;
    }

    const start = (): void => {
      this._collabCancelPendingSync = null;
      if (this._destroyed || !this._collabEnabled) return;
      if (sync.seed) {
        this._collabSeedCleanup = seedRoomOnce({
          ydoc: sync.ydoc,
          fragment: sync.fragment,
          doc: this._pmView.state.doc,
          seed: sync.seed,
        });
      }
      this._activateCollaboration(plugins);
    };

    if (sync.provider.synced) {
      start();
      return;
    }

    const onSync = (isSynced: boolean): void => {
      if (!isSynced) return;
      sync.provider.off('sync', onSync);
      start();
    };
    this._collabCancelPendingSync = () => sync.provider.off('sync', onSync);
    sync.provider.on('sync', onSync);
  }

  /** Attach collaboration plugins to the view (after any sync gate has passed). */
  private _activateCollaboration(plugins: Plugin[]): void {
    if (this._destroyed) return;
    this._collaborationPlugins = plugins;
    const next = [...this._collaborationPlugins, ...this._pmView.state.plugins];
    const newState = this._pmView.state.reconfigure({ plugins: next });
    this._pmView.updateState(newState);
  }

  /** Stop any pending sync wait and seed observer. Does not touch the view. */
  private _teardownCollabPending(): void {
    this._collabCancelPendingSync?.();
    this._collabCancelPendingSync = null;
    this._collabSeedCleanup?.();
    this._collabSeedCleanup = null;
  }

  /**
   * Disable real-time collaboration.
   *
   * Removes all collaboration plugins (or cancels a pending sync wait) and
   * re-enables the built-in history plugin. The editor is reconfigured in
   * place — no reload needed.
   *
   * @example
   * ```typescript
   * editor.disableCollaboration();
   * ```
   */
  disableCollaboration(): void {
    if (!this._collabEnabled) return;
    this._collabEnabled = false;
    this._teardownCollabPending();

    if (this._collaborationPlugins.length > 0) {
      const collabSet = new Set(this._collaborationPlugins);
      const plugins = this._pmView.state.plugins.filter(p => !collabSet.has(p));
      this._collaborationPlugins = [];

      const newState = this._pmView.state.reconfigure({ plugins });
      this._pmView.updateState(newState);
    }

    // Re-enable built-in history
    this.enableHistory();
  }

  // ===========================================================================
  // FORMATTING
  // ===========================================================================

  /** Toggle bold formatting on the current selection. */
  toggleBold(): boolean { return this.pm.toggleMark('bold'); }

  /** Toggle italic formatting on the current selection. */
  toggleItalic(): boolean { return this.pm.toggleMark('italic'); }

  /** Toggle underline formatting on the current selection. */
  toggleUnderline(): boolean { return this.pm.toggleMark('underline'); }

  /** Toggle strikethrough formatting on the current selection. */
  toggleStrikethrough(): boolean { return this.pm.toggleMark('strikethrough'); }

  /** Toggle inline code formatting on the current selection. */
  toggleCode(): boolean { return this.pm.toggleMark('code'); }

  /**
   * Insert a native emoji at the current cursor position.
   *
   * Emojis stay as plain text so they behave naturally in any inline block.
   */
  insertEmoji(emoji: string): void {
    this.pm.insertEmoji(emoji);
  }

  /**
   * Insert an inline icon at the current cursor position.
   *
   * Icons use a dedicated inline node so they can remain larger and stable in JSON.
   */
  insertIcon(icon: string, symbol: string, size = 36): void {
    this.pm.insertIcon(icon, symbol, size);
  }

  /**
   * Add a link to the current selection.
   *
   * @param href - The URL for the link
   * @param title - Optional title attribute
   */
  setLink(href: string, title?: string): void {
    this.pm.addMark('link', { href, title, target: '_blank' });
  }

  /** Remove link from the current selection. */
  removeLink(): void { this.pm.removeMark('link'); }

  /**
   * Set text color on the current selection.
   *
   * @param color - CSS color value (hex, rgb, hsl, etc.)
   *
   * @example
   * ```typescript
   * editor.setTextColor('#ff0000');
   * editor.setTextColor('rgb(255, 0, 0)');
   * ```
   */
  setTextColor(color: string): void {
    this.pm.addMark('textColor', { color });
  }

  /** Remove text color from the current selection. */
  removeTextColor(): void { this.pm.removeMark('textColor'); }

  /**
   * Set background color on the current selection.
   *
   * @param color - CSS color value (hex, rgb, hsl, etc.)
   *
   * @example
   * ```typescript
   * editor.setBackgroundColor('#ffff00');
   * editor.setBackgroundColor('rgb(255, 255, 0)');
   * ```
   */
  setBackgroundColor(color: string): void {
    this.pm.addMark('backgroundColor', { color });
  }

  /** Remove background color from the current selection. */
  removeBackgroundColor(): void { this.pm.removeMark('backgroundColor'); }

  /**
   * Set the font family on the current selection.
   *
   * @param family - Font family name, e.g. `'Calibri'`. Empty strings are ignored.
   */
  setFontFamily(family: string): void {
    const name = family.trim();
    if (!name) return;
    this.pm.addMark('fontFamily', { family: name });
  }

  /** Remove the font family from the current selection. */
  removeFontFamily(): void { this.pm.removeMark('fontFamily'); }

  /**
   * Set the font size on the current selection.
   *
   * @param size - Size in points (for example `11`). Non-positive or non-finite values are ignored.
   */
  setFontSize(size: number): void {
    if (!Number.isFinite(size) || size <= 0) return;
    this.pm.addMark('fontSize', { size });
  }

  /** Remove the font size override from the current selection. */
  removeFontSize(): void { this.pm.removeMark('fontSize'); }

  /**
   * Set the text highlight (Word highlighter) on the current selection.
   *
   * @param color - Hex colour, e.g. `'#FFFF00'`.
   */
  setTextHighlight(color: string): void {
    this.pm.addMark('highlight', { color });
  }

  /** Remove the text highlight from the current selection. */
  removeTextHighlight(): void { this.pm.removeMark('highlight'); }

  /** Toggle superscript on the current selection. Clears subscript when turned on. */
  toggleSuperscript(): boolean { return this.pm.toggleMark('superscript'); }

  /** Toggle subscript on the current selection. Clears superscript when turned on. */
  toggleSubscript(): boolean { return this.pm.toggleMark('subscript'); }

  /** Remove superscript and subscript from the current selection. */
  removeVerticalAlign(): void {
    this.pm.removeMark('superscript');
    this.pm.removeMark('subscript');
  }

  // ===========================================================================
  // TEXT ALIGNMENT
  // ===========================================================================

  /**
   * Set text alignment for the current block.
   *
   * @param alignment - The alignment value: 'left', 'center', or 'right'
   *
   * @example
   * ```typescript
   * editor.setTextAlign('center');
   * ```
   */
  setTextAlign(alignment: 'left' | 'center' | 'right'): void {
    const { $from } = this.pm.selection;

    // Find the block to align
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      // Only align blocks that support textAlign (paragraph, heading)
      if (node.isBlock && node.type.spec.attrs?.textAlign !== undefined) {
        const pos = $from.before(depth);
        const tr = this.pm.createTransaction();
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign: alignment });
        this.pm.dispatch(tr);
        return;
      }
    }
  }

  /**
   * Get the current text alignment of the block at selection.
   *
   * @returns The current alignment or 'left' as default
   */
  getTextAlign(): 'left' | 'center' | 'right' {
    const { $from } = this.pm.selection;

    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.isBlock && node.type.spec.attrs?.textAlign !== undefined) {
        return node.attrs.textAlign || 'left';
      }
    }

    return 'left';
  }

  // ===========================================================================
  // BLOCK TYPE CONVERSION
  // ===========================================================================

  /**
   * Convert the block at the current selection to a different type.
   *
   * @param type - The target block type (e.g., 'paragraph', 'heading')
   * @param attrs - Additional attributes for the new block type
   *
   * @example
   * ```typescript
   * // Convert current block to heading level 2
   * editor.setBlockType('heading', { level: 2 });
   *
   * // Convert back to paragraph
   * editor.setBlockType('paragraph');
   * ```
   */
  setBlockType(type: string, attrs: Record<string, unknown> = {}): void {
    const { $from } = this.pm.selection;
    const nodeType = this._schema.nodes[type];

    if (!nodeType) {
      console.warn(`Unknown block type: ${type}`);
      return;
    }

    // Handle list types specially - they need to wrap content in listItem
    if (type === 'bulletList' || type === 'orderedList') {
      this._wrapInList(type);
      return;
    }

    // Find the block to convert
    let pos: number | null = null;
    let blockNode = null;

    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.isBlock && node.type.name !== 'doc' && node.type.name !== 'listItem') {
        pos = $from.before(depth);
        blockNode = node;
        break;
      }
    }

    if (pos === null || !blockNode) return;

    // If converting from a list to a non-list type, we need to lift the content out
    if (blockNode.type.name === 'bulletList' || blockNode.type.name === 'orderedList') {
      this._unwrapList(type, attrs);
      return;
    }

    // For codeBlock, we need to convert all inline content to plain text
    if (type === 'codeBlock') {
      this._convertToCodeBlock(pos, blockNode);
      return;
    }

    // For simple block type conversions (paragraph, heading, blockquote)
    const newAttrs = {
      id: blockNode.attrs.id,
      ...attrs,
    };

    const tr = this.pm.createTransaction();
    tr.setNodeMarkup(pos, nodeType, newAttrs);
    this.pm.dispatch(tr);
  }

  /**
   * Wrap the current block in a list.
   */
  private _wrapInList(listType: 'bulletList' | 'orderedList'): void {
    const { $from } = this.pm.selection;
    const listNodeType = this._schema.nodes[listType];
    const listItemType = this._schema.nodes.listItem;
    const paragraphType = this._schema.nodes.paragraph;

    if (!listNodeType || !listItemType) return;

    // Find the current block
    let blockPos: number | null = null;
    let blockNode = null;

    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.isBlock && node.type.name !== 'doc' && node.type.name !== 'listItem') {
        blockPos = $from.before(depth);
        blockNode = node;
        break;
      }
    }

    if (blockPos === null || !blockNode) return;

    // If already in a list, just change the list type
    if (blockNode.type.name === 'bulletList' || blockNode.type.name === 'orderedList') {
      if (blockNode.type.name !== listType) {
        const tr = this.pm.createTransaction();
        tr.setNodeMarkup(blockPos, listNodeType, { id: blockNode.attrs.id });
        this.pm.dispatch(tr);
      }
      return;
    }

    // Get the content of the current block
    const content = blockNode.content;
    const blockId = blockNode.attrs.id;

    // Create the list structure: list > listItem > paragraph
    const paragraph = paragraphType.create({ id: uuid() }, content);
    const listItem = listItemType.create({ id: uuid() }, paragraph);
    const list = listNodeType.create({ id: blockId }, listItem);

    const tr = this.pm.createTransaction();
    tr.replaceWith(blockPos, blockPos + blockNode.nodeSize, list);
    this.pm.dispatch(tr);
  }

  /**
   * Unwrap list content to a different block type.
   */
  private _unwrapList(targetType: string, attrs: Record<string, unknown>): void {
    const { $from } = this.pm.selection;
    const targetNodeType = this._schema.nodes[targetType];

    if (!targetNodeType) return;

    // Find the list node
    let listPos: number | null = null;
    let listNode = null;

    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.type.name === 'bulletList' || node.type.name === 'orderedList') {
        listPos = $from.before(depth);
        listNode = node;
        break;
      }
    }

    if (listPos === null || !listNode) return;

    // Extract content from the first list item's first paragraph
    let content = this._schema.nodes.paragraph.create().content;
    if (listNode.firstChild && listNode.firstChild.firstChild) {
      content = listNode.firstChild.firstChild.content;
    }

    const newBlock = targetNodeType.create({ id: listNode.attrs.id, ...attrs }, content);

    const tr = this.pm.createTransaction();
    tr.replaceWith(listPos, listPos + listNode.nodeSize, newBlock);
    this.pm.dispatch(tr);
  }

  /**
   * Convert a block to a code block.
   */
  private _convertToCodeBlock(pos: number, node: import('prosemirror-model').Node): void {
    const codeBlockType = this._schema.nodes.codeBlock;
    if (!codeBlockType) return;

    // Get text content (strip marks)
    let text = '';
    node.content.forEach((child) => {
      if (child.isText) {
        text += child.text || '';
      }
    });

    // Create code block with text node (no marks allowed in code)
    const textNode = text ? this._schema.text(text) : null;
    const codeBlock = codeBlockType.create(
      { id: node.attrs.id },
      textNode ? [textNode] : []
    );

    const tr = this.pm.createTransaction();
    tr.replaceWith(pos, pos + node.nodeSize, codeBlock);
    this.pm.dispatch(tr);
  }

  // ===========================================================================
  // COLUMNS
  // ===========================================================================

  /**
   * Insert a column layout at the current position.
   *
   * @param columns - Number of columns or array of widths (percentages)
   *
   * @example
   * ```typescript
   * // Insert 2 equal columns
   * editor.insertColumns(2);
   *
   * // Insert 3 columns with custom widths
   * editor.insertColumns([30, 40, 30]);
   * ```
   */
  insertColumns(columns: number | number[]): void {
    const columnListType = this._schema.nodes.columnList;
    const columnType = this._schema.nodes.column;
    const paragraphType = this._schema.nodes.paragraph;

    if (!columnListType || !columnType || !paragraphType) {
      console.warn('Column nodes not available in schema');
      return;
    }

    let widths: number[];
    if (typeof columns === 'number') {
      // Equal distribution
      widths = Array(columns).fill(100 / columns);
    } else {
      widths = columns;
    }

    const columnNodes = widths.map((width) =>
      columnType.create({ width }, paragraphType.create())
    );

    const columnList = columnListType.create(null, columnNodes);

    const { $from } = this.pm.selection;
    const insertPos = $from.end($from.depth);

    const tr = this.pm.createTransaction();
    tr.insert(insertPos, columnList);
    this.pm.dispatch(tr);
  }

  /**
   * Add a column to an existing column layout.
   *
   * @param columnListPos - Position of the columnList node
   * @param position - Where to add: 'start', 'end', or an index
   * @param width - Width for the new column (optional, will redistribute if not provided)
   */
  addColumn(
    columnListPos: number,
    position: 'start' | 'end' | number = 'end',
    width?: number
  ): void {
    const columnType = this._schema.nodes.column;
    const paragraphType = this._schema.nodes.paragraph;
    const columnList = this.pm.doc.nodeAt(columnListPos);

    if (!columnType || !paragraphType || !columnList || columnList.type.name !== 'columnList') {
      return;
    }

    const tr = this.pm.createTransaction();

    // Calculate insert position within columnList
    let insertOffset: number;
    if (position === 'start') {
      insertOffset = 1; // After columnList opening
    } else if (position === 'end') {
      insertOffset = columnList.nodeSize - 1; // Before columnList closing
    } else {
      // Find position after the nth column
      let offset = 1;
      for (let i = 0; i < position && i < columnList.childCount; i++) {
        offset += columnList.child(i).nodeSize;
      }
      insertOffset = offset;
    }

    // Default width: even distribution
    const newWidth = width ?? 100 / (columnList.childCount + 1);
    const newColumn = columnType.create({ width: newWidth }, paragraphType.create());

    tr.insert(columnListPos + insertOffset, newColumn);

    // Optionally redistribute widths evenly
    if (!width) {
      const evenWidth = 100 / (columnList.childCount + 1);
      let pos = columnListPos + 1;

      for (let i = 0; i < columnList.childCount; i++) {
        const col = columnList.child(i);
        tr.setNodeMarkup(tr.mapping.map(pos), undefined, { ...col.attrs, width: evenWidth });
        pos += col.nodeSize;
      }
    }

    this.pm.dispatch(tr);
  }

  /**
   * Remove a column from a column layout.
   *
   * @param columnPos - Position of the column to remove
   */
  removeColumn(columnPos: number): void {
    const column = this.pm.doc.nodeAt(columnPos);
    if (!column || column.type.name !== 'column') return;

    // Find parent columnList
    const $pos = this.pm.doc.resolve(columnPos);
    const columnListPos = $pos.before($pos.depth);
    const columnList = this.pm.doc.nodeAt(columnListPos);

    if (!columnList || columnList.type.name !== 'columnList') return;

    const tr = this.pm.createTransaction();

    // If only 2 columns, remove the entire columnList and keep content
    if (columnList.childCount <= 2) {
      // Extract content from the remaining column
      const remainingContent: import('prosemirror-model').Node[] = [];
      columnList.forEach((col, offset) => {
        const colPos = columnListPos + 1 + offset;
        if (colPos !== columnPos) {
          col.forEach((child) => remainingContent.push(child));
        }
      });

      tr.replaceWith(columnListPos, columnListPos + columnList.nodeSize, remainingContent);
    } else {
      // Just remove the column and redistribute
      tr.delete(columnPos, columnPos + column.nodeSize);

      // Redistribute widths
      const remainingCount = columnList.childCount - 1;
      const evenWidth = 100 / remainingCount;

      let pos = columnListPos + 1;
      columnList.forEach((col, offset) => {
        const colPos = columnListPos + 1 + offset;
        if (colPos !== columnPos) {
          tr.setNodeMarkup(tr.mapping.map(pos), undefined, { ...col.attrs, width: evenWidth });
        }
        pos += col.nodeSize;
      });
    }

    this.pm.dispatch(tr);
  }

  /**
   * Distribute column widths evenly in a column layout.
   *
   * @param columnListPos - Position of the columnList node
   */
  distributeColumns(columnListPos: number): void {
    const columnList = this.pm.doc.nodeAt(columnListPos);
    if (!columnList || columnList.type.name !== 'columnList') return;

    const evenWidth = 100 / columnList.childCount;
    const tr = this.pm.createTransaction();

    let pos = columnListPos + 1;
    columnList.forEach((col) => {
      tr.setNodeMarkup(pos, undefined, { ...col.attrs, width: evenWidth });
      pos += col.nodeSize;
    });

    this.pm.dispatch(tr);
  }

  // ===========================================================================
  // FOCUS & SELECTION
  // ===========================================================================

  /**
   * Focus the editor.
   *
   * @param position - Where to place the cursor: 'start', 'end', or a specific position
   */
  focus(position: 'start' | 'end' | number = 'end'): void {
    this._pmView.focus();
    if (position === 'start') {
      this.pm.setSelection(this.pm.createTextSelection(1));
    } else if (position === 'end') {
      this.pm.setSelection(this.pm.createTextSelection(this.pm.doc.content.size - 1));
    } else {
      this.pm.setSelection(this.pm.createTextSelection(position));
    }
  }

  /** Remove focus from the editor. */
  blur(): void { (this._pmView.dom as HTMLElement).blur(); }

  /** Whether the editor currently has focus. */
  get hasFocus(): boolean { return this._pmView.hasFocus(); }

  // ===========================================================================
  // SERIALIZATION
  // ===========================================================================

  /** Serialize the document to JSON (alias for getDocument). */
  toJSON(): Block[] { return this.getDocument(); }

  /** Load document from JSON (alias for setDocument). */
  fromJSON(blocks: PartialBlock[]): void { this.setDocument(blocks); }

  // ===========================================================================
  // EVENTS
  // ===========================================================================

  /**
   * Subscribe to editor events.
   *
   * @param event - Event name: 'change', 'selectionChange', 'focus', 'blur', 'transaction'
   * @param handler - Callback function
   * @returns Unsubscribe function
   *
   * @example
   * ```typescript
   * const unsubscribe = editor.on('change', ({ blocks }) => {
   *   console.log('Document changed:', blocks);
   * });
   *
   * // Later: unsubscribe()
   * ```
   */
  on<K extends keyof EditorEvents>(event: K, handler: EventHandler<EditorEvents[K]>): () => void {
    let listeners = this._listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this._listeners.set(event, listeners);
    }
    listeners.add(handler as EventHandler<unknown>);
    return () => this.off(event, handler);
  }

  /** Unsubscribe from an editor event. */
  off<K extends keyof EditorEvents>(event: K, handler: EventHandler<EditorEvents[K]>): void {
    this._listeners.get(event)?.delete(handler as EventHandler<unknown>);
  }

  private _emit<K extends keyof EditorEvents>(event: K, data: EditorEvents[K]): void {
    this._listeners.get(event)?.forEach((handler) => handler(data));
  }

  // ===========================================================================
  // LIFECYCLE
  // ===========================================================================

  /**
   * Mount the editor to a DOM element.
   *
   * Used by React/Vue adapters to attach the ProseMirror view to a container.
   * If the editor was created without an element, this must be called to render it.
   *
   * @param element - The container element to mount into
   */
  mount(element: HTMLElement): void {
    if (this._destroyed) {
      return;
    }
    if (this._pmView.dom.parentElement) {
      this._pmView.dom.parentElement.removeChild(this._pmView.dom);
    }
    element.appendChild(this._pmView.dom);
  }

  /**
   * Destroy the editor and clean up resources.
   *
   * After calling this, the editor instance cannot be reused.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this._teardownCollabPending();
    this._pmView.destroy();
    this._listeners.clear();
  }

  /** Whether the editor has been destroyed. */
  get isDestroyed(): boolean { return this._destroyed; }

  /** Whether the editor is in editable mode. */
  get isEditable(): boolean { return this._config.editable !== false; }

  /**
   * Enable or disable editing.
   *
   * @param editable - True to allow editing, false for read-only mode
   */
  setEditable(editable: boolean): void {
    this._config.editable = editable;
    this._pmView.setProps({ editable: () => editable });
  }
}
