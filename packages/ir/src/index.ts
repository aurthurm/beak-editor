/**
 * @amusendame/beakblock-ir
 *
 * BeakDoc IR: an OOXML-shaped intermediate representation of a BeakBlock
 * document (styles, numbering, sections, fields, tables). Every exporter
 * (DOCX, PDF, layout) reads this IR; {@link irToDocument} restores the canonical
 * document losslessly.
 *
 * @example
 * ```typescript
 * import { documentToIR, irToDocument, validateIR } from '@amusendame/beakblock-ir';
 *
 * const ir = documentToIR(doc);
 * const issues = validateIR(ir);
 * const same = irToDocument(ir);
 * ```
 *
 * @module
 */

export type {
  IRBlock,
  IRBreak,
  IRCustomInline,
  IRDocument,
  IRField,
  IRFootnoteRef,
  IRHeaderFooterSet,
  IRIcon,
  IRImageBlock,
  IRInline,
  IRInlineImage,
  IRIssue,
  IRLink,
  IRListMembership,
  IROoxmlOrigin,
  IROoxmlRunOrigin,
  IRParagraph,
  IRPackagePart,
  IRPackageRel,
  IRPassthrough,
  IRPassthroughRel,
  IRRevision,
  IRRun,
  IRSdt,
  IRSection,
  IRSource,
  IRTable,
  IRTableCell,
  IRTableLook,
  IRTableRow,
} from './types';
export { IR_VERSION, MAX_NUMBERING_LEVEL, OOXML_ORIGIN_VERSION, OOXML_PROP, runKeyModelledAt } from './types';
export type { IRWarning } from './types';

export { fieldInstruction } from './fieldInstr';

export { documentToIR, blocksToIR } from './fromDocument';
export type { BlockRegistryEntryLike, BlockRegistryLike, DocumentToIROptions } from './fromDocument';

export { irToDocument, runsToInline, runPropsToStyles, reverseBlocks } from './toDocument';
export type { IRToDocumentOptions } from './toDocument';

export {
  blockSignature,
  carryPageBreaks,
  hashPackage,
  pageBreakOffsets,
  imageSignature,
  paragraphStructureSignature,
  stableStringify,
  sdtHeadSignature,
  tableHeadSignatures,
} from './signature';
export type { TableHeadSignatures } from './signature';

export { validateIR } from './validate';
export { HIGHLIGHT_HEX, highlightColorOf, highlightHex, nearestHighlightName } from './highlight';
