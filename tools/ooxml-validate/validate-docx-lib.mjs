/**
 * Schema validation of WordprocessingML parts inside a .docx package.
 *
 * Each WordprocessingML part is run through a minimal Markup Compatibility (MCE) preprocessing step,
 * written to a temporary directory and checked with `xmllint --noout --schema wml.xsd`. The schemas
 * are the ECMA-376 / ISO/IEC 29500-4 Transitional set in ./schemas (see ./README.md).
 *
 * No npm dependencies: the zip reader uses node:zlib and the XML tokeniser is a small hand-written
 * one that is enough for the well-formed output BeakBlock writes. It is not a general XML parser.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));

export const SCHEMA_DIR = join(HERE, 'schemas');
export const WML_SCHEMA = join(SCHEMA_DIR, 'wml.xsd');

/** WordprocessingML parts checked by the validator. Other parts of the package are not validated. */
export const WML_PART_PATTERNS = [
  /^word\/document\.xml$/,
  /^word\/styles\.xml$/,
  /^word\/numbering\.xml$/,
  /^word\/settings\.xml$/,
  /^word\/fontTable\.xml$/,
  /^word\/header\d*\.xml$/,
  /^word\/footer\d*\.xml$/,
  /^word\/footnotes\.xml$/,
  /^word\/endnotes\.xml$/,
  /^word\/comments\.xml$/,
];

export function isWordprocessingPart(name) {
  return WML_PART_PATTERNS.some((re) => re.test(name));
}

/**
 * Read a ZIP archive into a Map of entry name to bytes. Supports stored and deflated entries.
 * Zip64 archives are rejected.
 * @param {Uint8Array} bytes
 * @returns {Map<string, Buffer>}
 */
export function readZip(bytes) {
  const buf = Buffer.from(bytes);
  const EOCD_SIG = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a ZIP archive (no end of central directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip64 archives are not supported');

  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`corrupt local header for ${name}`);
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const data = buf.subarray(dataStart, dataStart + compSize);
    if (name.endsWith('/')) continue;
    if (method === 0) entries.set(name, Buffer.from(data));
    else if (method === 8) entries.set(name, inflateRawSync(data));
    else throw new Error(`unsupported compression method ${method} for ${name}`);
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------
// Markup Compatibility preprocessing
// ---------------------------------------------------------------------------------------------

/*
 * Token grammar, in alternation order: comment, CDATA, processing instruction, other declaration,
 * end tag, start tag, and text. Group 1 is an end tag name, group 2 a start tag name, group 3 the
 * raw attribute text and group 4 the self-closing slash.
 */
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|[^<]+/g;
const ATTR = /([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g;

function parseXml(xml) {
  const root = { type: 'el', name: '#root', attrs: [], children: [] };
  const stack = [root];
  let pos = 0;
  for (const m of xml.matchAll(TOKEN)) {
    if (m.index !== pos) throw new Error(`cannot tokenise XML at offset ${pos}`);
    pos += m[0].length;
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      const open = stack.pop();
      if (!open || open.name !== m[1] || open === root) throw new Error(`mismatched end tag </${m[1]}>`);
    } else if (m[2] !== undefined) {
      const attrs = [...(m[3] ?? '').matchAll(ATTR)].map((a) => ({ name: a[1], text: a[0] }));
      const node = { type: 'el', name: m[2], attrs, selfClosing: m[4] === '/', children: [] };
      top.children.push(node);
      if (!node.selfClosing) stack.push(node);
    } else {
      top.children.push({ type: 'raw', raw: m[0] });
    }
  }
  if (pos !== xml.length) throw new Error(`cannot tokenise XML at offset ${pos}`);
  if (stack.length !== 1) throw new Error(`unclosed element <${stack[stack.length - 1].name}>`);
  return root;
}

const prefixOf = (qname) => {
  const i = qname.indexOf(':');
  return i < 0 ? '' : qname.slice(0, i);
};

function collectIgnorable(nodes, out) {
  for (const n of nodes) {
    if (n.type !== 'el') continue;
    for (const a of n.attrs) {
      if (a.name === 'mc:Ignorable') {
        const value = /"([^"]*)"|'([^']*)'/.exec(a.text);
        for (const prefix of (value[1] ?? value[2] ?? '').split(/\s+/).filter(Boolean)) out.add(prefix);
      }
    }
    collectIgnorable(n.children, out);
  }
  return out;
}

function transformChildren(children, ignorable) {
  const out = [];
  for (const node of children) {
    if (node.type !== 'el') {
      out.push(node);
      continue;
    }
    if (node.name === 'mc:AlternateContent') {
      // Choose mc:Fallback. A Transitional validator does not understand the Choice branches.
      const fallback = node.children.find((c) => c.type === 'el' && c.name === 'mc:Fallback');
      if (fallback) out.push(...transformChildren(fallback.children, ignorable));
      continue;
    }
    if (ignorable.has(prefixOf(node.name))) continue;
    node.attrs = node.attrs.filter((a) => {
      const p = prefixOf(a.name);
      return p !== 'mc' && !ignorable.has(p);
    });
    node.children = transformChildren(node.children, ignorable);
    out.push(node);
  }
  return out;
}

function serialise(nodes) {
  return nodes
    .map((n) => {
      if (n.type !== 'el') return n.raw;
      const attrs = n.attrs.map((a) => ` ${a.text}`).join('');
      if (n.selfClosing && n.children.length === 0) return `<${n.name}${attrs}/>`;
      return `<${n.name}${attrs}>${serialise(n.children)}</${n.name}>`;
    })
    .join('');
}

/**
 * Minimal Markup Compatibility processing. Elements and attributes in namespaces listed in any
 * `mc:Ignorable` are removed (matched by prefix), `mc:AlternateContent` is replaced by its
 * `mc:Fallback` children, and remaining `mc:` attributes are removed. Namespace declarations are kept.
 * @param {string} xml
 * @returns {string}
 */
export function preprocessMarkupCompatibility(xml) {
  const root = parseXml(xml);
  const ignorable = collectIgnorable(root.children, new Set());
  root.children = transformChildren(root.children, ignorable);
  return serialise(root.children);
}

// ---------------------------------------------------------------------------------------------
// xmllint
// ---------------------------------------------------------------------------------------------

/**
 * Return the first line of `xmllint --version`, or null when xmllint cannot be run.
 * @param {string} [bin]
 */
export function xmllintVersion(bin = process.env.XMLLINT || 'xmllint') {
  let r;
  try {
    r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  } catch {
    return null; // e.g. an empty executable name
  }
  if (r.error) return null;
  return (r.stderr || r.stdout || '').split('\n')[0].trim() || 'xmllint';
}

/** Collapse whitespace so messages can be compared across runs. */
export function normaliseMessage(message) {
  return message.replace(/\s+/g, ' ').trim();
}

/**
 * Parse xmllint's stderr into errors. Lines look like `<path>:<line>: <message>`.
 * @returns {{ errors: {line: number, message: string}[], fatal: string | null }}
 */
export function parseXmllintOutput(text) {
  const errors = [];
  let fatal = null;
  for (const line of text.split('\n')) {
    const m = /^(.+?):(\d+): (.*)$/.exec(line);
    if (m && /error|fatal/i.test(m[3])) {
      errors.push({ line: Number(m[2]), message: normaliseMessage(m[3]) });
    } else if (/failed to compile/i.test(line)) {
      fatal = normaliseMessage(line);
    }
  }
  return { errors, fatal };
}

function validatePart(bin, name, xml) {
  const dir = mkdtempSync(join(tmpdir(), 'ooxml-validate-'));
  try {
    const file = join(dir, name.replace(/\//g, '__'));
    writeFileSync(file, preprocessMarkupCompatibility(xml), 'utf8');
    const r = spawnSync(bin, ['--noout', '--schema', WML_SCHEMA, file], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    if (r.error) throw r.error;
    const { errors, fatal } = parseXmllintOutput(`${r.stderr ?? ''}\n${r.stdout ?? ''}`);
    if (fatal) return { fatal, errors: [] };
    if (r.status !== 0 && errors.length === 0) {
      return { fatal: `xmllint exited with status ${r.status} and no parseable message`, errors: [] };
    }
    return { fatal: null, errors: errors.map((e) => ({ part: name, line: e.line, message: e.message })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const errorKey = (e) => `${e.part}\u0000${e.message}`;

/**
 * Validate the WordprocessingML parts of a .docx.
 *
 * @param {Uint8Array} bytes The .docx file.
 * @param {{ base?: Uint8Array, bin?: string }} [options]
 *   `base`: when given, only errors whose (part, message) is not present in the base file are
 *   reported in `errors`; the count of shared errors is in `preExisting`.
 *   `bin`: xmllint executable. Defaults to $XMLLINT or `xmllint` on PATH.
 * @returns {{
 *   status: 'pass' | 'fail' | 'skipped' | 'error',
 *   reason?: string,
 *   xmllint?: string | null,
 *   parts: string[],
 *   errors: { part: string, line: number, message: string }[],
 *   preExisting?: number,
 * }}
 */
export function validateDocx(bytes, options = {}) {
  const bin = options.bin || process.env.XMLLINT || 'xmllint';
  const version = xmllintVersion(bin);
  if (version === null) {
    return { status: 'skipped', reason: `xmllint not found (tried "${bin}")`, xmllint: null, parts: [], errors: [] };
  }

  let parts;
  try {
    parts = collectParts(bytes);
  } catch (err) {
    return { status: 'error', reason: `cannot read package: ${err.message}`, xmllint: version, parts: [], errors: [] };
  }

  const errors = [];
  const fatalities = [];
  for (const [name, xml] of parts.entries) {
    try {
      const { fatal, errors: found } = validatePart(bin, name, xml);
      if (fatal) fatalities.push(`${name}: ${fatal}`);
      errors.push(...found);
    } catch (err) {
      fatalities.push(`${name}: ${err.message}`);
    }
  }
  if (fatalities.length > 0) {
    return { status: 'error', reason: fatalities.join('; '), xmllint: version, parts: parts.names, errors };
  }

  if (options.base) {
    let baseParts;
    try {
      baseParts = collectParts(options.base);
    } catch (err) {
      return { status: 'error', reason: `cannot read base package: ${err.message}`, xmllint: version, parts: parts.names, errors: [] };
    }
    const baseErrors = [];
    for (const [name, xml] of baseParts.entries) baseErrors.push(...validatePart(bin, name, xml).errors);
    const remaining = new Map();
    for (const e of baseErrors) remaining.set(errorKey(e), (remaining.get(errorKey(e)) ?? 0) + 1);
    let preExisting = 0;
    const fresh = [];
    for (const e of errors) {
      const n = remaining.get(errorKey(e)) ?? 0;
      if (n > 0) {
        remaining.set(errorKey(e), n - 1);
        preExisting++;
      } else {
        fresh.push(e);
      }
    }
    return {
      status: fresh.length === 0 ? 'pass' : 'fail',
      xmllint: version,
      parts: parts.names,
      errors: fresh,
      preExisting,
    };
  }

  return { status: errors.length === 0 ? 'pass' : 'fail', xmllint: version, parts: parts.names, errors };
}

function collectParts(bytes) {
  const entries = readZip(bytes);
  const names = [...entries.keys()].filter(isWordprocessingPart).sort();
  return {
    names,
    entries: names.map((name) => [name, entries.get(name).toString('utf8')]),
  };
}

/** Human-readable summary of a result from validateDocx. */
export function formatResult(result, label = '') {
  const head = `${label ? `${label}: ` : ''}${result.status.toUpperCase()}`;
  const lines = [head];
  if (result.reason) lines.push(`  reason: ${result.reason}`);
  if (result.xmllint) lines.push(`  ${result.xmllint}`);
  if (result.parts?.length) lines.push(`  parts checked: ${result.parts.length}`);
  if (result.preExisting !== undefined) lines.push(`  pre-existing errors in base: ${result.preExisting}`);
  for (const e of result.errors) lines.push(`  ${e.part}:${e.line}: ${e.message}`);
  return lines.join('\n');
}
