/**
 * DOCX round trip for font family, highlight and vertical alignment:
 * import a fixture -> edit in the editor model (ProseMirror marks) -> export -> re-import.
 *
 * The edited values must persist, and runs the edit did not touch keep their original values and markup.
 */

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { blocksToDoc, createSchema, docToBlocks, Fragment, type Mark, type Node as PMNode } from '@amusendame/beakblock-core';
import { exportDocx } from '@amusendame/beakblock-export-docx';
import { blocksToIR, type IRParagraph, type IRRun } from '@amusendame/beakblock-ir';
import { documentToBlocks } from '@amusendame/beakblock-schema';

import { importDocx, importDocxToDocument } from './importDocx';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>`),
  });
}

/** Two paragraphs: the first is edited, the second is left alone. */
const FIXTURE = docx(
  '<w:p>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/><w:highlight w:val="yellow"/></w:rPr><w:t xml:space="preserve">Alpha </w:t></w:r>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:b/></w:rPr><w:t>Beta</w:t></w:r>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Georgia"/><w:color w:val="112233"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>Gamma</w:t></w:r>' +
    '</w:p>' +
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Verdana"/><w:highlight w:val="cyan"/></w:rPr><w:t>Delta</w:t></w:r></w:p>',
);

/** Replaces the marks of the text node with exactly `text`, using `change` on its current marks. */
type MarkChange = (marks: readonly Mark[]) => readonly Mark[];

function editText(doc: PMNode, edits: Record<string, MarkChange>): PMNode {
  const blocks: PMNode[] = [];
  doc.forEach((block) => {
    const inlines: PMNode[] = [];
    block.forEach((inline) => {
      const change = inline.isText ? edits[inline.text ?? ''] : undefined;
      inlines.push(change ? inline.mark(change(inline.marks)) : inline);
    });
    blocks.push(block.copy(Fragment.from(inlines)));
  });
  return doc.copy(Fragment.from(blocks));
}

describe('font, highlight and vertical alignment through DOCX', () => {
  it('persists edited values, keeps untouched runs, and writes the new values to the file', async () => {
    const schema = createSchema();
    const { document } = await importDocxToDocument(FIXTURE);

    // Editor model: block JSON -> ProseMirror -> edit marks -> block JSON.
    const pm = blocksToDoc(schema, documentToBlocks(document));
    const edited = editText(pm, {
      Beta: (marks) => {
        let next = schema.marks.fontFamily.create({ family: 'Times New Roman' }).addToSet(marks.filter((m) => m.type.name !== 'fontFamily'));
        next = schema.marks.highlight.create({ color: '#FF0000' }).addToSet(next);
        return schema.marks.subscript.create().addToSet(next);
      },
      Gamma: (marks) => marks.filter((m) => m.type.name !== 'superscript'),
    });
    const blocks = docToBlocks(edited);

    const bytes = await exportDocx(blocksToIR(blocks));
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']);

    // Unchanged runs keep their original markup byte for byte.
    expect(xml).toContain('<w:rFonts w:ascii="Arial"/><w:sz w:val="20"/><w:highlight w:val="yellow"/>');
    expect(xml).toContain('<w:rFonts w:ascii="Verdana"/><w:highlight w:val="cyan"/>');

    const { ir } = await importDocx(bytes);
    const [first, second] = ir.sections[0].body.filter((b): b is IRParagraph => b.type === 'paragraph');
    const runs = (p: IRParagraph) => p.runs.filter((r): r is IRRun => r.type === 'run');
    const byText = (p: IRParagraph, text: string) => runs(p).find((r) => r.text === text);

    const alpha = byText(first, 'Alpha ');
    expect(alpha?.props).toMatchObject({ font: 'Arial', sizePt: 10, highlight: 'yellow' });
    expect(alpha?.props.vertAlign).toBeUndefined();

    const beta = byText(first, 'Beta');
    expect(beta?.props).toMatchObject({ font: 'Times New Roman', highlight: 'red', vertAlign: 'subscript', bold: true });

    const gamma = byText(first, 'Gamma');
    expect(gamma?.props).toMatchObject({ font: 'Georgia', color: '#112233' });
    expect(gamma?.props.vertAlign).toBeUndefined();

    expect(byText(second, 'Delta')?.props).toMatchObject({ font: 'Verdana', highlight: 'cyan' });
  });

  it('round trips unedited font and vertical alignment without an edit', async () => {
    const schema = createSchema();
    const { document } = await importDocxToDocument(FIXTURE);
    const blocks = docToBlocks(blocksToDoc(schema, documentToBlocks(document)));
    const { ir } = await importDocx(await exportDocx(blocksToIR(blocks)));
    const [first] = ir.sections[0].body.filter((b): b is IRParagraph => b.type === 'paragraph');
    const gamma = first.runs.find((r): r is IRRun => r.type === 'run' && r.text === 'Gamma');
    expect(gamma?.props).toMatchObject({ font: 'Georgia', color: '#112233', vertAlign: 'superscript' });
  });
});
