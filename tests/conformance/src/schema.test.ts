/**
 * Schema evidence: every corpus document exports to a .docx whose WordprocessingML parts validate
 * against the ECMA-376 / ISO/IEC 29500-4 Transitional schema (wml.xsd), and the validator itself is
 * shown to fail on invalid input.
 *
 * The validator lives in tools/ooxml-validate and needs `xmllint` on PATH. The corpus tests are
 * skipped when xmllint is missing. CI installs libxml2-utils and checks for it first.
 *
 * Known exporter defects are recorded in KNOWN_SCHEMA_BUGS and asserted with `it.fails`, as in
 * roundtrip.test.ts. An entry is removed when the defect is fixed, so the test starts failing.
 */
import { describe, expect, it } from 'vitest';
import { exportDocxWithReport } from '@amusendame/beakblock-export-docx';
import { documentToIR } from '@amusendame/beakblock-ir';
import { migrateDocument } from '@amusendame/beakblock-schema';
import { strFromU8, unzipSync, zipSync } from 'fflate';

import {
  formatResult,
  preprocessMarkupCompatibility,
  validateDocx,
  xmllintVersion,
} from '../../../tools/ooxml-validate/validate-docx-lib.mjs';
import { corpus, cloneBlocks } from './corpus';

/** Schema defects in the exporter, keyed by corpus id. Value is the first schema error message. */
export const KNOWN_SCHEMA_BUGS: Record<string, string> = {};

const HAVE_XMLLINT = xmllintVersion() !== null;
if (!HAVE_XMLLINT) {
  console.warn('schema.test.ts: xmllint not found, corpus schema tests are skipped (install libxml2-utils)');
}

async function exportCorpus(id: string): Promise<Uint8Array> {
  const entry = corpus.find((c) => c.id === id)!;
  const ir = documentToIR(migrateDocument(cloneBlocks(entry.blocks)));
  return (await exportDocxWithReport(ir)).bytes;
}

/** Rebuild a package with one part replaced. */
function withPart(bytes: Uint8Array, name: string, transform: (xml: string) => string): Uint8Array {
  const files = unzipSync(bytes);
  files[name] = new TextEncoder().encode(transform(strFromU8(files[name])));
  return zipSync(files);
}

describe.skipIf(!HAVE_XMLLINT)('schema: every corpus document validates against wml.xsd', () => {
  for (const entry of corpus) {
    const bug = KNOWN_SCHEMA_BUGS[entry.id];
    const runner = bug ? it.fails : it;
    runner(`${entry.id} validates against wml.xsd${bug ? ` [known bug: ${bug}]` : ''}`, async () => {
      const result = validateDocx(await exportCorpus(entry.id));
      expect(result.status, formatResult(result, entry.id)).toBe('pass');
    });
  }
});

describe.skipIf(!HAVE_XMLLINT)('schema: the validator is not vacuous', () => {
  it('rejects an element that the schema does not allow in w:body', async () => {
    const bytes = withPart(await exportCorpus('complex-tables'), 'word/document.xml', (xml) =>
      xml.replace('<w:body>', '<w:body><w:notAnElement/>'),
    );
    const result = validateDocx(bytes);
    expect(result.status).toBe('fail');
    expect(result.errors.map((e) => e.message).join('\n')).toMatch(/notAnElement/);
  });

  it('reports only new errors when a base package is given', async () => {
    const original = await exportCorpus('complex-tables');
    const broken = withPart(original, 'word/document.xml', (xml) => xml.replace('<w:body>', '<w:body><w:notAnElement/>'));
    const fresh = validateDocx(broken, { base: original });
    expect(fresh.status).toBe('fail');
    expect(fresh.errors.length).toBe(1);
    expect(fresh.preExisting).toBe(0);

    const same = validateDocx(broken, { base: broken });
    expect(same.status).toBe('pass');
    expect(same.errors).toEqual([]);
    expect(same.preExisting).toBeGreaterThan(0);
  });

  it('reports a skipped status, not a failure, when xmllint cannot be run', async () => {
    const result = validateDocx(await exportCorpus('complex-tables'), { bin: '/nonexistent/xmllint' });
    expect(result.status).toBe('skipped');
    expect(result.errors).toEqual([]);
  });
});

describe('schema: Markup Compatibility preprocessing', () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  it('removes Ignorable-prefixed elements and attributes and keeps the Fallback content', () => {
    const xml =
      `<w:document ${ns} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ` +
      'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14">' +
      '<w:body><mc:AlternateContent><mc:Choice Requires="w14"><w:p><w:r><w:t>choice</w:t></w:r></w:p></mc:Choice>' +
      '<mc:Fallback><w:p><w:r><w:t>fallback</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>' +
      '<w:p w14:paraId="1A2B3C4D"><w14:textFill/><w:r><w:t>text</w:t></w:r></w:p></w:body></w:document>';
    const out = preprocessMarkupCompatibility(xml);
    expect(out).not.toContain('mc:');
    expect(out).not.toContain('w14:');
    expect(out).toContain('fallback');
    expect(out).not.toContain('choice');
    expect(out).toContain('<w:t>text</w:t>');
  });

  it('keeps the document valid when the input uses MCE', async () => {
    const withMce = withPart(await exportCorpus('complex-tables'), 'word/document.xml', (xml) =>
      xml
        .replace(
          '<w:document ',
          '<w:document xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
            'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14" ',
        )
        .replace(
          '<w:body>',
          '<w:body><mc:AlternateContent><mc:Choice Requires="w14"><w:p><w:r><w:t>choice</w:t></w:r></w:p></mc:Choice>' +
            '<mc:Fallback><w:p><w:r><w:t>fallback</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent><w14:unknownBlock/>',
        ),
    );
    if (!HAVE_XMLLINT) return;
    const result = validateDocx(withMce);
    expect(result.status, formatResult(result)).toBe('pass');
  });
});
