/**
 * ZIP guard for untrusted DOCX packages.
 *
 * The central directory is parsed here rather than by fflate, so every declared size, offset and
 * name is checked before any inflation. Declared sizes can still lie, so {@link extractZipEntries}
 * also caps the bytes actually inflated, aborting as soon as a limit is crossed.
 *
 * @module
 */

import { Inflate } from 'fflate';

/** Limits applied to a ZIP archive before and during extraction. */
export interface ZipLimits {
  /** Maximum number of central directory entries. */
  maxEntries: number;
  /** Maximum uncompressed size of one entry, in bytes. */
  maxEntryBytes: number;
  /** Maximum total uncompressed size of all entries, in bytes. */
  maxTotalBytes: number;
  /** Maximum uncompressed-to-compressed ratio. Applies to entries larger than 1 MiB. */
  maxCompressionRatio: number;
}

/** Limits used when none are given. Generous for real documents, far below a zip bomb's expansion. */
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 10_000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 200,
};

/** Error codes raised by the ZIP guard. */
export type ZipLimitErrorCode =
  | 'zip-too-many-entries'
  | 'zip-entry-too-large'
  | 'zip-total-too-large'
  | 'zip-ratio-exceeded'
  | 'zip-malformed'
  | 'zip-encrypted'
  | 'zip-path-unsafe';

/** Thrown when an archive breaks a limit, is encrypted, has an unsafe name, or is malformed. */
export class ZipLimitError extends Error {
  readonly code: ZipLimitErrorCode;

  constructor(code: ZipLimitErrorCode, message: string) {
    super(message);
    this.name = 'ZipLimitError';
    this.code = code;
  }
}

/** A central directory entry, with ZIP64 sizes resolved. */
export interface ZipEntry {
  name: string;
  /** 0 (stored) or 8 (deflate). */
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Offset of the local file header from the start of the archive. */
  localOffset: number;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const EOCD_SIZE = 22;
const MAX_COMMENT_BYTES = 0xffff;
const ZIP64_LOCATOR_SIZE = 20;
const CD_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;
const ZIP64_EXTRA_ID = 0x0001;
const ENCRYPTED_FLAG = 0x0001;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const MAX_U32 = 0xffffffff;
const MAX_HIGH_WORD = 0x1fffff; // keeps ZIP64 values within Number.MAX_SAFE_INTEGER

/** Entries at or below this size are exempt from the ratio limit. */
const RATIO_CHECK_MIN_BYTES = 1024 * 1024;
/** Compressed input is fed to the inflater in slices this size, bounding output per step. */
const INFLATE_SLICE_BYTES = 1024;

const TEXT = new TextDecoder('utf-8');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE) of `bytes`, as an unsigned 32-bit number. */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function fail(code: ZipLimitErrorCode, message: string): never {
  throw new ZipLimitError(code, message);
}

/** Merges caller limits over the defaults and rejects values that would disable a check. */
function resolveLimits(limits?: Partial<ZipLimits>): ZipLimits {
  const resolved = { ...DEFAULT_ZIP_LIMITS };
  for (const key of Object.keys(DEFAULT_ZIP_LIMITS) as (keyof ZipLimits)[]) {
    const value = limits?.[key] ?? DEFAULT_ZIP_LIMITS[key];
    if (typeof value !== 'number' || Number.isNaN(value) || value < 0) {
      throw new RangeError(`zipLimits.${key} must be a non-negative number`);
    }
    resolved[key] = value;
  }
  return resolved;
}

/** Bounds-checked little-endian reads. Any read outside the archive is `zip-malformed`. */
class ZipReader {
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  check(at: number, length: number): void {
    if (!Number.isSafeInteger(at) || at < 0 || at + length > this.bytes.length) {
      fail('zip-malformed', `zip structure is truncated or points outside the archive (offset ${at})`);
    }
  }

  u16(at: number): number {
    this.check(at, 2);
    return this.view.getUint16(at, true);
  }

  u32(at: number): number {
    this.check(at, 4);
    return this.view.getUint32(at, true);
  }

  u64(at: number): number {
    this.check(at, 8);
    const high = this.view.getUint32(at + 4, true);
    if (high > MAX_HIGH_WORD) fail('zip-malformed', 'ZIP64 value exceeds the supported range');
    return high * 0x1_0000_0000 + this.view.getUint32(at, true);
  }
}

function findEndOfCentralDirectory(reader: ZipReader): number {
  const { bytes } = reader;
  const lowest = Math.max(0, bytes.length - EOCD_SIZE - MAX_COMMENT_BYTES);
  // Scan backwards. A record counts only when its comment length reaches exactly to the end of
  // the archive, so a signature inside an earlier comment is not mistaken for the record.
  for (let pos = bytes.length - EOCD_SIZE; pos >= lowest; pos--) {
    if (reader.u32(pos) !== EOCD_SIG) continue;
    if (pos + EOCD_SIZE + reader.u16(pos + 20) <= bytes.length) return pos;
  }
  return fail('zip-malformed', 'no end of central directory record: not a zip archive');
}

function readZip64Directory(reader: ZipReader, eocd: number): { entryCount: number; cdSize: number; cdOffset: number } {
  const locator = eocd - ZIP64_LOCATOR_SIZE;
  if (locator < 0 || reader.u32(locator) !== ZIP64_LOCATOR_SIG) {
    fail('zip-malformed', 'ZIP64 end of central directory locator is missing');
  }
  const record = reader.u64(locator + 8);
  if (reader.u32(record) !== ZIP64_EOCD_SIG) fail('zip-malformed', 'ZIP64 end of central directory record is missing');
  return {
    entryCount: reader.u64(record + 32),
    cdSize: reader.u64(record + 40),
    cdOffset: reader.u64(record + 48),
  };
}

/** Replaces 0xFFFFFFFF fields with 64-bit values from the ZIP64 extra field, in spec order. */
function readZip64Extra(
  reader: ZipReader,
  start: number,
  end: number,
  fields: { size: number; compressedSize: number; localOffset: number },
  name: string,
): { size: number; compressedSize: number; localOffset: number } {
  let at = start;
  while (at + 4 <= end) {
    const id = reader.u16(at);
    const length = reader.u16(at + 2);
    const body = at + 4;
    if (body + length > end) fail('zip-malformed', `extra field of ${name} overruns its header`);
    if (id === ZIP64_EXTRA_ID) {
      let p = body;
      const bodyEnd = body + length;
      const take = (): number => {
        if (p + 8 > bodyEnd) fail('zip-malformed', `ZIP64 extra field of ${name} is too short`);
        const value = reader.u64(p);
        p += 8;
        return value;
      };
      const out = { ...fields };
      if (fields.size === MAX_U32) out.size = take();
      if (fields.compressedSize === MAX_U32) out.compressedSize = take();
      if (fields.localOffset === MAX_U32) out.localOffset = take();
      return out;
    }
    at = body + length;
  }
  return fail('zip-malformed', `${name} has 0xFFFFFFFF sizes but no ZIP64 extra field`);
}

/** Rejects names that could escape the package root or confuse path handling. */
function checkName(name: string): void {
  const unsafe =
    name.includes('\0') ||
    name.includes('\\') ||
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name) ||
    name.split('/').some((segment) => segment === '..');
  if (unsafe) fail('zip-path-unsafe', `unsafe zip entry name: ${JSON.stringify(name)}`);
}

/** Checks one entry's declared sizes. Runs before any inflation. */
function checkDeclared(entry: ZipEntry, limits: ZipLimits, declaredTotal: number): void {
  if (entry.size > limits.maxEntryBytes) {
    fail('zip-entry-too-large', `${entry.name} declares ${entry.size} bytes, above the ${limits.maxEntryBytes} byte limit`);
  }
  if (declaredTotal > limits.maxTotalBytes) {
    fail('zip-total-too-large', `archive declares ${declaredTotal} bytes in total, above the ${limits.maxTotalBytes} byte limit`);
  }
  if (entry.size > RATIO_CHECK_MIN_BYTES && entry.size > limits.maxCompressionRatio * entry.compressedSize) {
    fail('zip-ratio-exceeded', `${entry.name} declares a compression ratio above ${limits.maxCompressionRatio}`);
  }
}

/**
 * Parses the central directory and checks every declared size, name and flag against the limits.
 * Nothing is inflated. Throws {@link ZipLimitError} for any violation, or for input that is not a
 * ZIP archive that can be read safely.
 */
export function parseZipDirectory(bytes: Uint8Array, limits?: Partial<ZipLimits>): ZipEntry[] {
  const resolved = resolveLimits(limits);
  const reader = new ZipReader(bytes);
  const eocd = findEndOfCentralDirectory(reader);

  if (reader.u16(eocd + 4) !== 0 || reader.u16(eocd + 6) !== 0) {
    fail('zip-malformed', 'multi-disk zip archives are not supported');
  }
  let entryCount = reader.u16(eocd + 10);
  let cdSize = reader.u32(eocd + 12);
  let cdOffset = reader.u32(eocd + 16);
  if (entryCount === 0xffff || cdSize === MAX_U32 || cdOffset === MAX_U32) {
    const zip64 = readZip64Directory(reader, eocd);
    entryCount = zip64.entryCount;
    cdSize = zip64.cdSize;
    cdOffset = zip64.cdOffset;
  }

  if (entryCount > resolved.maxEntries) {
    fail('zip-too-many-entries', `archive has ${entryCount} entries, above the ${resolved.maxEntries} entry limit`);
  }
  if (cdSize < entryCount * CD_HEADER_SIZE) fail('zip-malformed', 'central directory is smaller than its entry count');
  reader.check(cdOffset, cdSize);
  const cdEnd = cdOffset + cdSize;

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let declaredTotal = 0;
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + CD_HEADER_SIZE > cdEnd || reader.u32(pos) !== CD_SIG) {
      fail('zip-malformed', `central directory entry ${i} is missing or corrupt`);
    }
    const flags = reader.u16(pos + 8);
    const method = reader.u16(pos + 10);
    const crc = reader.u32(pos + 16);
    let compressedSize = reader.u32(pos + 20);
    let size = reader.u32(pos + 24);
    const nameLength = reader.u16(pos + 28);
    const extraLength = reader.u16(pos + 30);
    const commentLength = reader.u16(pos + 32);
    let localOffset = reader.u32(pos + 42);

    const nameStart = pos + CD_HEADER_SIZE;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > cdEnd) fail('zip-malformed', `central directory entry ${i} overruns the directory`);

    const name = TEXT.decode(bytes.subarray(nameStart, extraStart));
    if (name.length === 0) fail('zip-malformed', `central directory entry ${i} has no name`);
    if (flags & ENCRYPTED_FLAG) fail('zip-encrypted', `zip entry ${JSON.stringify(name)} is encrypted`);
    checkName(name);
    if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
      fail('zip-malformed', `${name} uses unsupported compression method ${method}`);
    }
    if (names.has(name)) fail('zip-malformed', `duplicate zip entry name: ${JSON.stringify(name)}`);
    names.add(name);

    if (size === MAX_U32 || compressedSize === MAX_U32 || localOffset === MAX_U32) {
      ({ size, compressedSize, localOffset } = readZip64Extra(
        reader,
        extraStart,
        extraStart + extraLength,
        { size, compressedSize, localOffset },
        name,
      ));
    }
    if (method === METHOD_STORED && compressedSize !== size) {
      fail('zip-malformed', `${name} is stored but its compressed and uncompressed sizes differ`);
    }

    const entry: ZipEntry = { name, method, crc, compressedSize, size, localOffset };
    declaredTotal += size;
    checkDeclared(entry, resolved, declaredTotal);
    entries.push(entry);
    pos = next;
  }
  return entries;
}

/** Throws {@link ZipLimitError} when the archive's declared sizes break the limits. Inflates nothing. */
export function assertZipWithinLimits(bytes: Uint8Array, limits?: Partial<ZipLimits>): void {
  parseZipDirectory(bytes, limits);
}

/** Locates the compressed data of an entry through its local file header. */
function localDataOf(reader: ZipReader, entry: ZipEntry): Uint8Array {
  const at = entry.localOffset;
  if (reader.u32(at) !== LOCAL_SIG) fail('zip-malformed', `local file header of ${entry.name} is missing`);
  const start = at + LOCAL_HEADER_SIZE + reader.u16(at + 26) + reader.u16(at + 28);
  if (start + entry.compressedSize > reader.bytes.length) fail('zip-malformed', `data of ${entry.name} is out of range`);
  return reader.bytes.subarray(start, start + entry.compressedSize);
}

/**
 * Inflates one deflate entry with real caps. Output is checked after every slice, so the
 * inflater never produces much more than the limits allow.
 */
function inflateEntry(src: Uint8Array, entry: ZipEntry, limits: ZipLimits, priorTotal: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let produced = 0;
  let finished = false;
  const inflater = new Inflate((chunk, final) => {
    produced += chunk.length;
    if (produced > entry.size) {
      fail('zip-entry-too-large', `${entry.name} inflates beyond its declared ${entry.size} bytes`);
    }
    if (priorTotal + produced > limits.maxTotalBytes) {
      fail('zip-total-too-large', `archive inflates beyond the ${limits.maxTotalBytes} byte limit`);
    }
    if (produced > RATIO_CHECK_MIN_BYTES && produced > limits.maxCompressionRatio * entry.compressedSize) {
      fail('zip-ratio-exceeded', `${entry.name} inflates above a compression ratio of ${limits.maxCompressionRatio}`);
    }
    chunks.push(chunk.slice());
    if (final) finished = true;
  });

  try {
    for (let offset = 0; offset < src.length; offset += INFLATE_SLICE_BYTES) {
      const end = Math.min(src.length, offset + INFLATE_SLICE_BYTES);
      inflater.push(src.subarray(offset, end), end === src.length);
    }
  } catch (error) {
    if (error instanceof ZipLimitError) throw error;
    fail('zip-malformed', `${entry.name} is not valid deflate data`);
  }
  if (!finished) fail('zip-malformed', `${entry.name} ends before its deflate stream does`);
  if (produced < entry.size) {
    fail('zip-malformed', `${entry.name} inflates to ${produced} bytes, fewer than its declared ${entry.size}`);
  }

  const out = new Uint8Array(produced);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Extracts the entries returned by {@link parseZipDirectory}. Each entry is inflated with a cap on
 * the bytes actually produced, and its CRC-32 is verified. Throws {@link ZipLimitError} on any
 * violation.
 */
export function extractZipEntries(
  bytes: Uint8Array,
  entries: ZipEntry[],
  limits?: Partial<ZipLimits>,
): Record<string, Uint8Array> {
  const resolved = resolveLimits(limits);
  const reader = new ZipReader(bytes);
  const files: Record<string, Uint8Array> = {};
  let total = 0;
  for (const entry of entries) {
    const src = localDataOf(reader, entry);
    const content = entry.method === METHOD_STORED ? src.slice() : inflateEntry(src, entry, resolved, total);
    if (crc32(content) !== entry.crc) fail('zip-malformed', `CRC-32 mismatch for ${entry.name}`);
    total += content.length;
    if (total > resolved.maxTotalBytes) {
      fail('zip-total-too-large', `archive inflates beyond the ${resolved.maxTotalBytes} byte limit`);
    }
    // defineProperty keeps names such as `__proto__` as ordinary keys.
    Object.defineProperty(files, entry.name, { value: content, enumerable: true, writable: true, configurable: true });
  }
  return files;
}
