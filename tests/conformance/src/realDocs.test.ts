/**
 * Real-document harness. Runs only when BEAK_REAL_DOCS points at a folder of .docx files, so private
 * documents never enter the repository:
 *
 *   BEAK_REAL_DOCS=~/Downloads pnpm --filter @amusendame/beakblock-conformance exec vitest run src/realDocs.test.ts
 *
 * For each document: import, load into a real editor, read back, splice into the original bytes
 * without edits (nothing may be rewritten), splice with one edited paragraph (exactly one block may be
 * rewritten and the result must import again with the edit), and compare the layout page count with
 * the count Word saved in docProps/app.xml. A summary table is printed; set BEAK_REAL_DOCS_REPORT to a
 * file path to also write it as JSON. Set BEAK_REAL_DOCS_FONTS=system to also lay out with the font files
 * installed on the machine (found with `fc-list`); families that are not installed use the heuristic.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BeakBlockEditor, type Block } from '@amusendame/beakblock-core';
import { documentToIR, irToDocument } from '@amusendame/beakblock-ir';
import { blocksToDocument, documentToBlocks, type BeakDocument } from '@amusendame/beakblock-schema';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocxToDocument, ooxmlPassthroughExtension } from '@amusendame/beakblock-import-docx';
import { layoutDocument, loadFontMeasurer, type FontFamilySources, type Measurer } from '@amusendame/beakblock-layout';
import { strFromU8, unzipSync } from 'fflate';

const dir = process.env.BEAK_REAL_DOCS?.replace(/^~/, process.env.HOME ?? '~');
const MAX_BYTES = Number(process.env.BEAK_REAL_DOCS_MAX_BYTES ?? 200 * 1024 * 1024);

/** Regular, bold, italic and bold italic files of every installed family, from `fc-list`. */
function systemFonts(): Record<string, FontFamilySources> {
  let listing = '';
  try {
    listing = execFileSync('fc-list', ['--format', '%{family[0]}|%{style[0]}|%{file}\\n'], { encoding: 'utf8' });
  } catch {
    return {};
  }
  const out: Record<string, Partial<FontFamilySources>> = {};
  for (const line of listing.split('\n')) {
    const [family, style, file] = line.split('|');
    if (!family || !file || !/\.(ttf|otf)$/i.test(file)) continue;
    const s = style.toLowerCase();
    const bold = /bold/.test(s);
    const italic = /italic|oblique/.test(s);
    const plain = /^(regular|normal|book|roman)$/.test(s);
    const variant = bold && italic ? 'boldItalic' : bold ? 'bold' : italic ? 'italic' : plain ? 'regular' : null;
    if (!variant) continue;
    const entry = (out[family] ??= {});
    entry[variant] ??= new Uint8Array(readFileSync(file));
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v.regular)) as Record<string, FontFamilySources>;
}

const fontMeasurer: Promise<Measurer | null> =
  process.env.BEAK_REAL_DOCS_FONTS === 'system' && dir ? loadFontMeasurer({ fonts: systemFonts() }) : Promise.resolve(null);

function documentWithBlocks(doc: BeakDocument, blocks: Block[]): BeakDocument {
  const groups: Block[][] = [[]];
  for (const block of blocks) {
    if (block.type === 'sectionBreak') groups.push([]);
    else groups[groups.length - 1].push(block);
  }
  if (groups.length !== doc.sections.length) {
    return blocksToDocument(blocks, { id: doc.id, properties: doc.properties, styles: doc.styles, numbering: doc.numbering });
  }
  return { ...doc, sections: doc.sections.map((section, index) => ({ ...section, blocks: groups[index] })) };
}

function files(): string[] {
  if (!dir) return [];
  const seen = new Set<string>();
  return readdirSync(dir)
    .filter((name) => /\.docx$/i.test(name) && !name.startsWith('.~') && !name.startsWith('~$'))
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).size <= MAX_BYTES)
    .filter((path) => {
      const hash = createHash('sha1').update(readFileSync(path)).digest('hex');
      if (seen.has(hash)) return false;
      seen.add(hash);
      return true;
    });
}

function wordPages(bytes: Uint8Array): number | null {
  const app = unzipSync(bytes, { filter: (file) => file.name === 'docProps/app.xml' })['docProps/app.xml'];
  const match = app && /<Pages>(\d+)<\/Pages>/.exec(strFromU8(app));
  return match ? Number(match[1]) : null;
}

function mount(document: BeakDocument) {
  const container = window.document.createElement('div');
  window.document.body.appendChild(container);
  return new BeakBlockEditor({
    element: container,
    injectStyles: false,
    mode: 'office',
    initialContent: documentToBlocks(document),
    extensions: [ooxmlPassthroughExtension()],
  });
}

interface Row {
  file: string;
  kb: number;
  ok: boolean;
  stage?: string;
  error?: string;
  blocks?: number;
  losses?: number;
  unchanged?: { regenerated: number; inserted: number; deleted: number; identical: boolean };
  edited?: { regenerated: number; reimported: boolean };
  pages?: { word: number | null; layout: number; fonts?: number };
  ms?: number;
}

const list = files();

describe.skipIf(!dir)('real documents', () => {
  const rows: Row[] = [];

  for (const path of list) {
    const file = path.slice(dir!.length + 1);
    it(file, async () => {
      const bytes = new Uint8Array(readFileSync(path));
      const row: Row = { file, kb: Math.round(bytes.length / 1024), ok: false };
      rows.push(row);
      const started = performance.now();
      let stage = 'import';
      try {
        const { ir, losses } = await importDocxToDocument(bytes);
        row.losses = losses.length;
        const document = irToDocument(ir);
        row.blocks = document.sections.reduce((n, section) => n + section.blocks.length, 0);

        stage = 'layout';
        row.pages = { word: wordPages(bytes), layout: layoutDocument(ir).pageCount };
        const measurer = await fontMeasurer;
        if (measurer) row.pages.fonts = layoutDocument(ir, { measurer }).pageCount;

        stage = 'editor';
        const editor = mount(document);
        const read = () => documentToIR(documentWithBlocks(document, editor.getDocument()));

        stage = 'splice-unchanged';
        const same = await spliceDocx(read(), bytes);
        row.unchanged = { ...same.summary, identical: Buffer.compare(Buffer.from(same.bytes), Buffer.from(bytes)) === 0 } as Row['unchanged'];

        stage = 'splice-edited';
        let target = -1;
        editor.pm.doc.descendants((node, pos) => {
          if (target < 0 && node.type.name === 'paragraph' && node.textContent.trim().length > 20) target = pos + node.nodeSize - 1;
          return target < 0;
        });
        if (target > 0) {
          editor.pm.dispatch(editor.pm.createTransaction().insertText(' [edited]', target));
          const edited = await spliceDocx(read(), bytes);
          const again = await importDocxToDocument(edited.bytes);
          const text = JSON.stringify(again.ir);
          row.edited = { regenerated: edited.summary.regenerated, reimported: text.includes('[edited]') };
        }
        editor.destroy();
        row.ok = true;
      } catch (error) {
        row.stage = stage;
        row.error = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error);
      }
      row.ms = Math.round(performance.now() - started);
      expect(row.error, `${file} failed at ${row.stage}`).toBeUndefined();
      expect(row.unchanged?.identical, `${file}: unedited splice changed bytes`).toBe(true);
      if (row.edited) {
        expect(row.edited.regenerated, `${file}: edited splice rewrote more than one block`).toBe(1);
        expect(row.edited.reimported, `${file}: edit lost on re-import`).toBe(true);
      }
    }, 600_000);
  }

  it('summary', () => {
    console.table(
      rows.map((row) => ({
        file: row.file.slice(0, 48),
        kb: row.kb,
        blocks: row.blocks,
        losses: row.losses,
        unchanged: row.unchanged ? `${row.unchanged.regenerated}/${row.unchanged.inserted}/${row.unchanged.deleted} ${row.unchanged.identical ? 'same' : 'DIFF'}` : '',
        edited: row.edited ? `${row.edited.regenerated} ${row.edited.reimported ? 'ok' : 'LOST'}` : '',
        pages: row.pages
          ? `${row.pages.layout}${row.pages.fonts !== undefined ? ` (fonts ${row.pages.fonts})` : ''} vs word ${row.pages.word ?? '?'}`
          : '',
        ms: row.ms,
        error: row.error ? `${row.stage}: ${row.error.slice(0, 80)}` : '',
      })),
    );
    if (process.env.BEAK_REAL_DOCS_REPORT) writeFileSync(process.env.BEAK_REAL_DOCS_REPORT, JSON.stringify(rows, null, 2));
  });
});
