#!/usr/bin/env node
/**
 * Validate the WordprocessingML parts of a .docx against the ECMA-376 / ISO/IEC 29500-4 schemas.
 *
 *   node tools/ooxml-validate/validate-docx.mjs file.docx
 *   node tools/ooxml-validate/validate-docx.mjs --json file.docx
 *   node tools/ooxml-validate/validate-docx.mjs --base original.docx edited.docx
 *
 * Exit status: 0 pass or skipped (xmllint missing), 1 fail or error, 2 usage.
 * The --base mode reports only errors whose (part, message) does not occur in the base file, so a
 * round trip can be checked without being blocked by defects the original already had.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { formatResult, validateDocx } from './validate-docx-lib.mjs';

const USAGE = `usage:
  validate-docx.mjs [--json] file.docx
  validate-docx.mjs [--json] --base original.docx edited.docx`;

const args = process.argv.slice(2);
const json = args.includes('--json');
const useBase = args.includes('--base');
const files = args.filter((a) => !a.startsWith('--'));

const expected = useBase ? 2 : 1;
if (files.length !== expected) {
  console.error(USAGE);
  process.exit(2);
}

const label = useBase ? basename(files[1]) : basename(files[0]);
const bytes = readFileSync(files[useBase ? 1 : 0]);
const base = useBase ? readFileSync(files[0]) : undefined;
const result = validateDocx(bytes, base ? { base } : {});

if (json) {
  console.log(JSON.stringify({ file: files[useBase ? 1 : 0], ...(useBase ? { base: files[0] } : {}), ...result }, null, 2));
} else {
  console.log(formatResult(result, label));
}

if (result.status === 'skipped') {
  if (!json) console.error('warning: schema validation was skipped; install libxml2-utils to enable it');
  process.exit(0);
}
process.exit(result.status === 'pass' ? 0 : 1);
