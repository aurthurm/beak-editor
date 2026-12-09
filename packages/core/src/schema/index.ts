/**
 * Schema module for BeakBlock.
 *
 * Exports node specs, mark specs, and the schema factory.
 *
 * @module
 */

export { createSchema, DEFAULT_NODES, DEFAULT_MARKS } from './createSchema';

// Re-export individual node specs for extension authors
export {
  docNode,
  paragraphNode,
  headingNode,
  textNode,
  blockquoteNode,
  iconNode,
  calloutNode,
  codeBlockNode,
  dividerNode,
  bulletListNode,
  orderedListNode,
  listItemNode,
  columnListNode,
  columnNode,
  tableNode,
  tableRowNode,
  tableCellNode,
  tableHeaderNode,
  imageNode,
  checkListNode,
  checkListItemNode,
  embedNode,
  tableOfContentsNode,
  getEmbedIframeSrc,
  normalizeEmbedAttrsFromUrl,
  parseEmbedUrl,
  pageBreakNode,
  sectionBreakNode,
  fieldNode,
  FIELD_TYPES,
  officeParagraphAttrs,
  OFFICE_PARAGRAPH_ATTR_NAMES,
  OPAQUE_BLOCK_PROPS,
} from './nodes';
export type {
  TextAlignment,
  CalloutType,
  ImageAlignment,
  EmbedProvider,
  TocHeadingItem,
  PageSetup,
  FieldType,
  OfficeParagraphProps,
  ParagraphNumbering,
  ParagraphSpacing,
  ParagraphIndent,
  ParagraphTab,
} from './nodes';

// Re-export individual mark specs for extension authors
export {
  boldMark,
  italicMark,
  underlineMark,
  strikethroughMark,
  codeMark,
  linkMark,
  textColorMark,
  backgroundColorMark,
  fontSizeMark,
  fontFamilyMark,
  highlightMark,
  superscriptMark,
  subscriptMark,
  insertionMark,
  deletionMark,
} from './marks';
