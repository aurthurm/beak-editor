/**
 * Origins recorded for splice export: body element index, block count, package hash and signatures on
 * tables, passthroughs and paragraphs.
 */
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { hashPackage } from '@amusendame/beakblock-ir';

import { importDocx } from './importDocx';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>`),
  });
}

describe('origins for splice export', () => {
  const bytes = docx(
    '<w:p><w:r><w:t>First</w:t></w:r></w:p>' +
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '<w:unknownThing>kept</w:unknownThing>' +
      '<w:p><w:bookmarkStart w:id="1" w:name="b"/><w:r><w:t>Last</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>',
  );

  it('records the element index, claims, package hash and text on paragraphs', async () => {
    const { ir } = await importDocx(bytes);
    const hash = await hashPackage(bytes);
    const [first, , , last] = ir.sections[0].body;
    expect(first.type).toBe('paragraph');
    const origin = first.type === 'paragraph' ? first.source?.ooxml : undefined;
    expect(origin).toMatchObject({ part: 'word/document.xml', index: 0, claims: 1, text: 'First', packageHash: hash });
    expect(origin?.signature).toBeTypeOf('string');
    expect(last.type === 'paragraph' && last.source?.ooxml?.index).toBe(3);
  });

  it('records a signature and the index on tables and passthroughs', async () => {
    const { ir } = await importDocx(bytes);
    const hash = await hashPackage(bytes);
    const [, table, passthrough] = ir.sections[0].body;
    expect(table.type).toBe('table');
    expect(table.source?.ooxml).toMatchObject({ part: 'word/document.xml', index: 1, claims: 1, packageHash: hash });
    expect(table.source?.ooxml?.signature).toBeTypeOf('string');
    expect(passthrough.type).toBe('passthrough');
    expect(passthrough.source?.ooxml).toMatchObject({ index: 2, claims: 1, packageHash: hash });
  });

  it('gives different packages different hashes', async () => {
    const other = docx('<w:p><w:r><w:t>Other</w:t></w:r></w:p>');
    expect(await hashPackage(other)).not.toBe(await hashPackage(bytes));
    const { ir } = await importDocx(other);
    const block = ir.sections[0].body[0];
    expect(block.type === 'paragraph' && block.source?.ooxml?.packageHash).toBe(await hashPackage(other));
  });
});
