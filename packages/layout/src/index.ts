/**
 * @amusendame/beakblock-layout
 *
 * Layout tree, pagination and field resolution from BeakDoc IR. Browser layout is used
 * for interactive editing; the server rendition stays authoritative for released
 * artifacts (ADR-2).
 *
 * @example
 * ```typescript
 * import { layoutDocument, renderPrintHTML } from '@amusendame/beakblock-layout';
 *
 * const layout = layoutDocument(ir);
 * const html = renderPrintHTML(ir, layout);
 * ```
 *
 * @module
 */

export type {
  FragmentKind,
  LayoutFragment,
  LayoutLine,
  LayoutOptions,
  LayoutPage,
  LayoutResult,
  LayoutSectionSummary,
  MeasureRun,
  MeasureSpacing,
  Measurer,
  PageVariant,
  ResumePoint,
  TocEntry,
} from './types';

export { createDomMeasurer, createHeuristicMeasurer } from './measure';
export { measurerFingerprint, MEASURER_FINGERPRINT_SAMPLES } from './fingerprint';
export type { MeasurerFingerprintEntry, MeasurerSample } from './fingerprint';
export { loadFontMeasurer } from './fontLoader';
export type { FontFamilySources, FontSource, LoadFontMeasurerOptions } from './fontLoader';
export { createDomLineMeasurer, groupLineBoxes } from './domLines';
export type { DomBlockLines, DomLineMeasurer, LineBox, RectLike } from './domLines';
export {
  createFontMeasurer,
  DEFAULT_ALIASES,
  DEFAULT_LINE_FACTORS,
} from './fontMeasurer';
export type { FontFamilyFiles, FontMeasurerOptions } from './fontMeasurer';
export { parseFontProgram, FontFormatError } from './fontProgram';
export type { FontLineMetrics, FontProgram } from './fontProgram';
export { layoutDocument, relayout } from './layout';
export { formatDate } from './fields';
export { renderPrintHTML, renderPrintToWindow, escapeHtml } from './print';
export type { PrintOptions } from './print';
export {
  createPaginationPlugin,
  computePageBreaks,
  keepFlagsOf,
  contentHeightPx,
  outsideStartedBlocks,
  PAGINATION_CSS,
  paginationPluginKey,
} from './pagination-plugin';
export type {
  BlockMeasure,
  ComputeBreaksOptions,
  PaginationMeasureMode,
  PaginationPluginOptions,
  PaginationState,
} from './pagination-plugin';
