/**
 * ZIP guard: declared-size checks, the inflation-time cap, CRC verification, and the name,
 * encryption and malformed-input rules.
 */
import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';

import { readPackage } from './package';
import { DEFAULT_ZIP_LIMITS, ZipLimitError, assertZipWithinLimits, crc32, parseZipDirectory, type ZipLimits } from './zipGuard';

const MIB = 1024 * 1024;

/** Runs `fn` and returns the thrown ZipLimitError, failing the test when nothing is thrown. */
function zipErrorOf(fn: () => unknown): ZipLimitError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ZipLimitError);
    return error as ZipLimitError;
  }
  throw new Error('expected a ZipLimitError, but nothing was thrown');
}

/** Both entry points must reject the same archive with the same code. */
function expectRejected(bytes: Uint8Array, code: string, limits?: Partial<ZipLimits>): void {
  expect(zipErrorOf(() => assertZipWithinLimits(bytes, limits)).code).toBe(code);
  expect(zipErrorOf(() => readPackage(bytes, limits)).code).toBe(code);
}

/** Finds the byte offset of the first central directory header. */
function centralDirectoryOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i + 4 <= bytes.length; i++) {
    if (view.getUint32(i, true) === 0x02014b50) return i;
  }
  throw new Error('no central directory header in test archive');
}

/** Returns a copy of `bytes` with a little-endian field overwritten. */
function patchU32(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const out = bytes.slice();
  new DataView(out.buffer).setUint32(at, value, true);
  return out;
}

function patchU16(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const out = bytes.slice();
  new DataView(out.buffer).setUint16(at, value, true);
  return out;
}

/** Builds a single-entry ZIP64 archive by hand (stored method), since fflate does not write ZIP64. */
function zip64Archive(name: string, content: Uint8Array): Uint8Array {
  const nameBytes = strToU8(name);
  const localLength = 30 + nameBytes.length + content.length;
  const cdOffset = localLength;
  const cdLength = 46 + nameBytes.length + 28;
  const eocd64 = cdOffset + cdLength;
  const locator = eocd64 + 56;
  const eocd = locator + 20;
  const out = new Uint8Array(eocd + 22);
  const view = new DataView(out.buffer);
  const crc = crc32(content);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 45, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, content.length, true);
  view.setUint32(22, content.length, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(content, 30 + nameBytes.length);

  // Central directory header with 0xFFFFFFFF sizes and offset, resolved by the ZIP64 extra field
  const cd = cdOffset;
  view.setUint32(cd, 0x02014b50, true);
  view.setUint16(cd + 4, 45, true);
  view.setUint16(cd + 6, 45, true);
  view.setUint16(cd + 10, 0, true);
  view.setUint32(cd + 16, crc, true);
  view.setUint32(cd + 20, 0xffffffff, true);
  view.setUint32(cd + 24, 0xffffffff, true);
  view.setUint16(cd + 28, nameBytes.length, true);
  view.setUint16(cd + 30, 28, true);
  view.setUint32(cd + 42, 0xffffffff, true);
  out.set(nameBytes, cd + 46);
  const extra = cd + 46 + nameBytes.length;
  view.setUint16(extra, 0x0001, true);
  view.setUint16(extra + 2, 24, true);
  view.setBigUint64(extra + 4, BigInt(content.length), true);
  view.setBigUint64(extra + 12, BigInt(content.length), true);
  view.setBigUint64(extra + 20, 0n, true);

  // ZIP64 end of central directory record
  view.setUint32(eocd64, 0x06064b50, true);
  view.setBigUint64(eocd64 + 4, 44n, true);
  view.setUint16(eocd64 + 12, 45, true);
  view.setUint16(eocd64 + 14, 45, true);
  view.setBigUint64(eocd64 + 24, 1n, true);
  view.setBigUint64(eocd64 + 32, 1n, true);
  view.setBigUint64(eocd64 + 40, BigInt(cdLength), true);
  view.setBigUint64(eocd64 + 48, BigInt(cdOffset), true);

  // ZIP64 end of central directory locator
  view.setUint32(locator, 0x07064b50, true);
  view.setBigUint64(locator + 8, BigInt(eocd64), true);
  view.setUint32(locator + 16, 1, true);

  // End of central directory record with ZIP64 placeholders
  view.setUint32(eocd, 0x06054b50, true);
  view.setUint16(eocd + 8, 0xffff, true);
  view.setUint16(eocd + 10, 0xffff, true);
  view.setUint32(eocd + 12, 0xffffffff, true);
  view.setUint32(eocd + 16, 0xffffffff, true);
  return out;
}

const PAYLOAD = strToU8('<w:document/>'.repeat(40));

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(strToU8('123456789'))).toBe(0xcbf43926);
  });
});

describe('valid archives', () => {
  it('passes the guard and extracts the same contents as fflate unzipSync', () => {
    const random = new Uint8Array(1000).map((_, i) => (i * 7919) % 251);
    const zip = zipSync({
      'word/document.xml': PAYLOAD,
      'word/media/image1.bin': random,
      'empty.txt': new Uint8Array(0),
      'folder/': new Uint8Array(0),
    });
    expect(() => assertZipWithinLimits(zip)).not.toThrow();

    const ours = readPackage(zip);
    const reference = unzipSync(zip);
    expect(Object.keys(ours).sort()).toEqual(Object.keys(reference).sort());
    for (const name of Object.keys(reference)) {
      expect(ours[name], name).toEqual(reference[name]);
    }
  });

  it('accepts a ZIP64 archive and extracts it', () => {
    const zip = zip64Archive('word/document.xml', PAYLOAD);
    expect(() => assertZipWithinLimits(zip)).not.toThrow();
    expect(Array.from(readPackage(zip)['word/document.xml'])).toEqual(Array.from(PAYLOAD));
  });

  it('applies ZIP64 declared sizes to the limits', () => {
    const zip = zip64Archive('word/document.xml', PAYLOAD);
    expectRejected(zip, 'zip-entry-too-large', { maxEntryBytes: 16 });
  });
});

describe('declared limits', () => {
  it('rejects too many entries', () => {
    const zip = zipSync({ 'a.xml': PAYLOAD, 'b.xml': PAYLOAD, 'c.xml': PAYLOAD });
    expectRejected(zip, 'zip-too-many-entries', { maxEntries: 2 });
  });

  it('rejects an entry whose declared size is over the limit', () => {
    const zip = zipSync({ 'big.xml': new Uint8Array(2048) });
    expectRejected(zip, 'zip-entry-too-large', { maxEntryBytes: 1024 });
  });

  it('rejects a total declared size over the limit', () => {
    const zip = zipSync({ 'a.bin': new Uint8Array(600).fill(1), 'b.bin': new Uint8Array(600).fill(2) });
    expectRejected(zip, 'zip-total-too-large', { maxTotalBytes: 1000 });
  });

  it('rejects a high-ratio bomb by declared entry size', () => {
    const bomb = zipSync({ 'word/document.xml': new Uint8Array(5 * MIB) }, { level: 9 });
    expect(bomb.length).toBeLessThan(64 * 1024);
    expectRejected(bomb, 'zip-entry-too-large', { maxEntryBytes: MIB });
  });

  it('rejects a high-ratio bomb by compression ratio', () => {
    const bomb = zipSync({ 'word/document.xml': new Uint8Array(5 * MIB) }, { level: 9 });
    expectRejected(bomb, 'zip-ratio-exceeded', { maxEntryBytes: 16 * MIB });
  });

  it('does not apply the ratio limit to entries of 1 MiB or less', () => {
    const small = zipSync({ 'word/document.xml': new Uint8Array(MIB) }, { level: 9 });
    expect(() => readPackage(small, { maxCompressionRatio: 2 })).not.toThrow();
  });

  it('uses the default limits when none are given', () => {
    expect(DEFAULT_ZIP_LIMITS).toEqual({
      maxEntries: 10_000,
      maxEntryBytes: 256 * MIB,
      maxTotalBytes: 512 * MIB,
      maxCompressionRatio: 200,
    });
    expect(() => assertZipWithinLimits(zipSync({ 'a.xml': PAYLOAD }))).not.toThrow();
  });

  it('rejects a limit that would disable a check', () => {
    const zip = zipSync({ 'a.xml': PAYLOAD });
    expect(() => assertZipWithinLimits(zip, { maxEntries: Number.NaN })).toThrow(RangeError);
    expect(() => assertZipWithinLimits(zip, { maxEntryBytes: -1 })).toThrow(RangeError);
  });
});

describe('inflation-time cap', () => {
  it('aborts when the data inflates beyond an understated declared size', () => {
    // A 5 MiB stream whose central directory claims 1000 bytes: the declared checks pass, so the
    // inflater must stop on the real output.
    const zip = zipSync({ 'word/document.xml': new Uint8Array(5 * MIB) }, { level: 9 });
    const cd = centralDirectoryOffset(zip);
    const lying = patchU32(zip, cd + 24, 1000);
    expect(() => assertZipWithinLimits(lying)).not.toThrow();
    expect(zipErrorOf(() => readPackage(lying)).code).toBe('zip-entry-too-large');
  });

  it('rejects an overstated declared size as malformed', () => {
    const zip = zipSync({ 'word/document.xml': PAYLOAD });
    const cd = centralDirectoryOffset(zip);
    const lying = patchU32(zip, cd + 24, PAYLOAD.length + 500);
    expect(zipErrorOf(() => readPackage(lying)).code).toBe('zip-malformed');
  });

  it('rejects data whose CRC-32 does not match', () => {
    const zip = zipSync({ 'word/document.xml': PAYLOAD }, { level: 0 });
    // Corrupt one byte of the stored payload; the local header is 30 bytes plus the name.
    const corrupt = zip.slice();
    corrupt[30 + 'word/document.xml'.length + 5] ^= 0xff;
    expect(zipErrorOf(() => readPackage(corrupt)).code).toBe('zip-malformed');
  });
});

describe('flags and names', () => {
  it('rejects encrypted entries', () => {
    const zip = zipSync({ 'word/document.xml': PAYLOAD });
    const cd = centralDirectoryOffset(zip);
    const encrypted = patchU16(zip, cd + 8, 0x0001);
    expectRejected(encrypted, 'zip-encrypted');
  });

  it.each([
    ['../evil.xml'],
    ['word/../../evil.xml'],
    ['/etc/passwd'],
    ['word\\evil.xml'],
    ['C:/evil.xml'],
    ['bad\u0000name.xml'],
  ])('rejects the unsafe name %j', (name) => {
    const zip = zipSync({ [name]: PAYLOAD });
    expectRejected(zip, 'zip-path-unsafe');
  });

  it('accepts names with dots that are not path segments', () => {
    const zip = zipSync({ 'word/a..b.xml': PAYLOAD });
    expect(() => assertZipWithinLimits(zip)).not.toThrow();
  });

  it('rejects duplicate entry names', () => {
    const zip = zipSync({ 'a.xml': PAYLOAD, 'b.xml': PAYLOAD });
    // Rename the second central directory entry to match the first (both names are 5 bytes).
    const cd = centralDirectoryOffset(zip);
    const second = cd + 46 + 5;
    const dup = zip.slice();
    dup.set(strToU8('a.xml'), second + 46);
    expect(zipErrorOf(() => parseZipDirectory(dup)).code).toBe('zip-malformed');
  });
});

describe('malformed input', () => {
  it('rejects bytes that are not a zip archive', () => {
    expect(zipErrorOf(() => readPackage(strToU8('not a zip at all, just text'))).code).toBe('zip-malformed');
  });

  it('rejects random garbage', () => {
    const garbage = new Uint8Array(4096).map((_, i) => (i * 2654435761) >>> 24);
    expect(zipErrorOf(() => readPackage(garbage)).code).toBe('zip-malformed');
  });

  it('rejects an empty input', () => {
    expect(zipErrorOf(() => readPackage(new Uint8Array(0))).code).toBe('zip-malformed');
  });

  it('rejects a truncated archive', () => {
    const zip = zipSync({ 'word/document.xml': PAYLOAD, 'b.xml': PAYLOAD });
    expect(zipErrorOf(() => readPackage(zip.subarray(0, zip.length - 40))).code).toBe('zip-malformed');
    expect(zipErrorOf(() => readPackage(zip.subarray(0, 100))).code).toBe('zip-malformed');
  });

  it('rejects an unsupported compression method', () => {
    const zip = zipSync({ 'word/document.xml': PAYLOAD });
    const cd = centralDirectoryOffset(zip);
    expect(zipErrorOf(() => readPackage(patchU16(zip, cd + 10, 12))).code).toBe('zip-malformed');
  });

  it('reads an archive that has a trailing comment', () => {
    const zip = zipSync({ 'a.xml': PAYLOAD });
    const comment = strToU8('archive comment');
    const withComment = new Uint8Array(zip.length + comment.length);
    withComment.set(zip);
    withComment.set(comment, zip.length);
    new DataView(withComment.buffer).setUint16(zip.length - 22 + 20, comment.length, true);
    expect(Array.from(readPackage(withComment)['a.xml'])).toEqual(Array.from(PAYLOAD));
  });
});
