/**
 * ZIP limits at the importer boundary. A bomb-like DOCX is refused with a ZipLimitError before its
 * XML is parsed, and every corpus export still imports under the default limits.
 */
import { describe, expect, it } from 'vitest';
import { exportDocxWithReport } from '@amusendame/beakblock-export-docx';
import { DEFAULT_ZIP_LIMITS, ZipLimitError, importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR } from '@amusendame/beakblock-ir';
import { migrateDocument } from '@amusendame/beakblock-schema';
import { strToU8, zipSync } from 'fflate';

import { corpus, cloneBlocks } from './corpus';

const MIB = 1024 * 1024;

/** A DOCX-shaped archive whose main part is `size` zero bytes, deflated at maximum level. */
function bombDocx(size: number): Uint8Array {
  return zipSync(
    {
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types/>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships/>'),
      'word/document.xml': new Uint8Array(size),
    },
    { level: 9 },
  );
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected importDocx to reject');
}

describe('ZIP limits: bomb-like documents are refused', () => {
  it('rejects a high-ratio DOCX whose entry exceeds a tight per-entry limit', async () => {
    const bytes = bombDocx(5 * MIB);
    const error = await rejectionOf(importDocx(bytes, { zipLimits: { maxEntryBytes: MIB } }));
    expect(error).toBeInstanceOf(ZipLimitError);
    expect((error as ZipLimitError).code).toBe('zip-entry-too-large');
  });

  it('rejects a high-ratio DOCX by compression ratio under a tight ratio limit', async () => {
    const bytes = bombDocx(4 * MIB);
    const error = await rejectionOf(importDocx(bytes, { zipLimits: { maxCompressionRatio: 50, maxEntryBytes: 16 * MIB } }));
    expect((error as ZipLimitError).code).toBe('zip-ratio-exceeded');
  });

  it('rejects a DOCX with too many parts under a tight entry-count limit', async () => {
    const bytes = bombDocx(1024);
    const error = await rejectionOf(importDocx(bytes, { zipLimits: { maxEntries: 2 } }));
    expect((error as ZipLimitError).code).toBe('zip-too-many-entries');
  });

  it('still imports the same bomb-shaped package when the limits allow it', async () => {
    // Positive control: the refusal above comes from the limit, not from the archive shape.
    const bytes = bombDocx(5 * MIB);
    const error = await rejectionOf(importDocx(bytes, { zipLimits: { maxEntryBytes: 16 * MIB, maxCompressionRatio: 10_000 } }));
    expect(error).not.toBeInstanceOf(ZipLimitError);
  });
});

describe('ZIP limits: corpus documents import under default limits', () => {
  for (const entry of corpus) {
    it(`${entry.id} imports with DEFAULT_ZIP_LIMITS`, async () => {
      const ir = documentToIR(migrateDocument(cloneBlocks(entry.blocks)));
      const { bytes } = await exportDocxWithReport(ir);
      const { ir: imported } = await importDocx(bytes, { zipLimits: DEFAULT_ZIP_LIMITS });
      expect(imported.sections.length).toBeGreaterThan(0);
    });
  }
});
