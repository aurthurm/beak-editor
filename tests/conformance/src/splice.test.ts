/**
 * Splice export end to end: a realistic base package is imported, edited in the IR and spliced back.
 *
 * The base carries what the editor does not model (keepNext, a double underline, an East Asian font, a
 * bookmark, a vendor extension element with its namespace on the root, mc:Ignorable), a custom style, a
 * list, a header part, a chart with its embedded workbook and a table. Every output must keep the
 * untouched parts byte for byte and pass the schema validator with no new errors.
 */
import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { spliceDocx } from '@amusendame/beakblock-export-docx';
import { importDocx } from '@amusendame/beakblock-import-docx';
import { documentToIR, irToDocument, type IRBlock, type IRDocument, type IRParagraph } from '@amusendame/beakblock-ir';

import { validateDocx, xmllintVersion } from '../../../tools/ooxml-validate/validate-docx-lib.mjs';

const HAVE_XMLLINT = xmllintVersion() !== null;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

const ROOT_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  `xmlns:r="${REL_BASE}" ` +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'mc:Ignorable="w14"';

const SECT_PR =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/>' +
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

const CHART_PARA =
  '<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="2000000" cy="1000000"/>' +
  '<wp:docPr id="50" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
  `<c:chart r:id="rId4"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

const BODY = [
  // 0: custom style, keepNext, double underline and a vendor extension
  '<w:p><w:pPr><w:pStyle w:val="BrandNote"/><w:keepNext/></w:pPr>' +
    '<w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>Intro paragraph</w:t></w:r></w:p>',
  // 1: bookmark and an East Asian font
  '<w:p><w:bookmarkStart w:id="1" w:name="anchor"/>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun"/></w:rPr><w:t>Bookmarked</w:t></w:r>' +
    '<w:bookmarkEnd w:id="1"/></w:p>',
  // 2: vendor extension element declared on the root
  '<w:p><w:r><w:rPr><w14:ligatures w14:val="standard"/></w:rPr><w:t>Ligatures</w:t></w:r></w:p>',
  // 3: list item
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet one</w:t></w:r></w:p>',
  // 4: table
  '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="2500"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  // 5: chart, the only content of its paragraph
  CHART_PARA,
  // 6: paragraph to edit
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Edit me</w:t></w:r></w:p>',
  // 7: paragraph to delete
  '<w:p><w:r><w:t>Delete me</w:t></w:r></w:p>',
  // 8: plain paragraph with a page-level bookmark-free tail
  '<w:p><w:r><w:t>Closing line</w:t></w:r></w:p>',
  SECT_PR,
];

const STYLES =
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="BrandNote"><w:name w:val="Brand Note"/><w:basedOn w:val="Normal"/>' +
  '<w:rPr><w:i/><w:color w:val="1F4E79"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>' +
  '</w:styles>';

const NUMBERING =
  '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>' +
  '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

const HEADER_XML =
  `${HEADER}<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  '<w:p><w:r><w:t>Company header</w:t></w:r></w:p></w:hdr>';

const CHART_XML =
  `${HEADER}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL_BASE}">` +
  '<c:externalData r:id="rId1"/></c:chartSpace>';

/** A realistic base package, built in the test. */
function baseDocx(): Uint8Array {
  const document = `${HEADER}<w:document ${ROOT_NS}><w:body>${BODY.join('')}</w:body></w:document>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${CHART_CONTENT_TYPE}"/>` +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(document),
    'word/_rels/document.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}">` +
        `<Relationship Id="rId1" Type="${REL_BASE}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId2" Type="${REL_BASE}/numbering" Target="numbering.xml"/>` +
        `<Relationship Id="rId3" Type="${REL_BASE}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId4" Type="${REL_BASE}/chart" Target="charts/chart1.xml"/>` +
        '</Relationships>',
    ),
    'word/styles.xml': strToU8(`${HEADER}${STYLES}`),
    'word/numbering.xml': strToU8(`${HEADER}${NUMBERING}`),
    'word/header1.xml': strToU8(HEADER_XML),
    'word/charts/chart1.xml': strToU8(CHART_XML),
    'word/charts/_rels/chart1.xml.rels': strToU8(
      `${HEADER}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_BASE}/package" Target="../embeddings/Microsoft_Excel_Worksheet.xlsx"/></Relationships>`,
    ),
    'word/embeddings/Microsoft_Excel_Worksheet.xlsx': strToU8('fake workbook bytes'),
  };
  return zipSync(files);
}

/** Top-level elements of a body (depth aware, comments skipped). Used to compare elements byte for byte. */
function bodyElements(xml: string): string[] {
  const inner = xml.slice(xml.indexOf('<w:body>') + '<w:body>'.length, xml.lastIndexOf('</w:body>'));
  const out: string[] = [];
  const tag = /<!--[\s\S]*?-->|<(\/?)([\w:.-]+)[^>]*?(\/?)>/g;
  let depth = 0;
  let start = -1;
  for (const match of inner.matchAll(tag)) {
    if (match[0].startsWith('<!--')) continue;
    const closing = match[1] === '/';
    const selfClosing = match[3] === '/';
    if (!closing) {
      if (depth === 0) start = match.index ?? 0;
      if (!selfClosing) depth += 1;
      else if (depth === 0) out.push(inner.slice(start, (match.index ?? 0) + match[0].length));
    } else {
      depth -= 1;
      if (depth === 0) out.push(inner.slice(start, (match.index ?? 0) + match[0].length));
    }
  }
  return out;
}

function documentXml(bytes: Uint8Array): string {
  return strFromU8(unzipSync(bytes)['word/document.xml']);
}

/** Every part except document.xml is byte-identical to the base (the document rels and types may grow). */
function sameOtherParts(base: Uint8Array, out: Uint8Array, except: string[] = []): string[] {
  const a = unzipSync(base);
  const b = unzipSync(out);
  const problems: string[] = [];
  for (const name of Object.keys(a)) {
    if (except.includes(name)) continue;
    if (!b[name]) problems.push(`${name} is missing`);
    else if (strFromU8(a[name]) !== strFromU8(b[name]) && Buffer.compare(Buffer.from(a[name]), Buffer.from(b[name])) !== 0) {
      problems.push(`${name} changed`);
    }
  }
  return problems;
}

/** Resolves a relationship target against the directory of its source part. */
function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const segments = baseDir.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (part === '..') segments.pop();
    else if (part !== '.' && part !== '') segments.push(part);
  }
  return segments.join('/');
}

/** Package invariant: every r:* reference resolves to a relationship, every internal target exists, parts have content types. */
function packageProblems(bytes: Uint8Array): string[] {
  const files = unzipSync(bytes);
  const problems: string[] = [];
  const types = strFromU8(files['[Content_Types].xml']);
  for (const name of Object.keys(files)) {
    if (name === '[Content_Types].xml') continue;
    const extension = name.slice(name.lastIndexOf('.') + 1);
    const overridden = types.includes(`PartName="/${name}"`);
    const defaulted = new RegExp(`Extension="${extension}"`, 'i').test(types);
    if (!overridden && !defaulted) problems.push(`${name} has no content type`);
  }
  for (const name of Object.keys(files)) {
    if (!name.endsWith('.xml')) continue;
    const slash = name.lastIndexOf('/');
    const dir = slash >= 0 ? name.slice(0, slash) : '';
    const file = name.slice(slash + 1);
    const relsName = dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`;
    const ids = new Set<string>();
    if (files[relsName]) for (const m of strFromU8(files[relsName]).matchAll(/Id="([^"]*)"/g)) ids.add(m[1]);
    for (const match of strFromU8(files[name]).matchAll(/\br:([A-Za-z]+)="([^"]*)"/g)) {
      if (!ids.has(match[2])) problems.push(`${name} r:${match[1]}="${match[2]}" has no relationship`);
    }
  }
  for (const name of Object.keys(files)) {
    if (!name.endsWith('.rels')) continue;
    const relsDir = name.slice(0, name.lastIndexOf('/'));
    const baseDir = relsDir === '_rels' ? '' : relsDir.replace(/\/_rels$/, '');
    for (const match of strFromU8(files[name]).matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = match[0];
      if (/TargetMode="External"/.test(tag)) continue;
      const target = /Target="([^"]*)"/.exec(tag)?.[1] ?? '';
      if (!files[resolveTarget(baseDir, target)]) problems.push(`${name} targets missing part ${target}`);
    }
  }
  return problems;
}

async function imported() {
  const base = baseDocx();
  const { ir } = await importDocx(base);
  return { base, ir };
}

function findParagraph(ir: IRDocument, text: string): IRParagraph {
  const found = ir.sections[0].body.find(
    (block): block is IRParagraph => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === text),
  );
  if (!found) throw new Error(`no paragraph "${text}"`);
  return found;
}

describe('splice export: unchanged documents', () => {
  it('returns the base package unchanged when nothing was edited', async () => {
    const { base, ir } = await imported();
    const { bytes, summary } = await spliceDocx(ir, base);
    expect(Buffer.from(bytes).equals(Buffer.from(base))).toBe(true);
    expect(summary.regenerated + summary.inserted + summary.deleted).toBe(0);
  });

  it('keeps every other part and every body element after an IR round trip', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    const { bytes, summary } = await spliceDocx(roundTrip, base);
    expect(sameOtherParts(base, bytes, ['word/document.xml', '[Content_Types].xml', 'word/_rels/document.xml.rels'])).toEqual([]);
    expect(bodyElements(documentXml(bytes))).toEqual(bodyElements(documentXml(base)));
    const blockCount = roundTrip.sections.reduce((sum, section) => sum + section.body.length, 0);
    expect(summary.kept).toBe(blockCount);
    expect(summary.deleted).toBe(0);
  });
});

describe('splice export: edits', () => {
  it('regenerates only the element whose text changed', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    findParagraph(roundTrip, 'Edit me').runs[0] = { type: 'run', text: 'Edited text', props: { bold: true } };
    const { bytes, summary } = await spliceDocx(roundTrip, base);

    const before = bodyElements(documentXml(base));
    const after = bodyElements(documentXml(bytes));
    expect(after.length).toBe(before.length);
    const changed = after.map((element, i) => (element === before[i] ? -1 : i)).filter((i) => i >= 0);
    expect(changed).toHaveLength(1);
    expect(after[changed[0]]).toContain('Edited text');
    expect(summary.regenerated).toBe(1);

    expect(sameOtherParts(base, bytes, ['word/document.xml', '[Content_Types].xml', 'word/_rels/document.xml.rels'])).toEqual([]);
    expect(packageProblems(bytes)).toEqual([]);
  });

  it('inserts a list item and deletes a paragraph with consistent numbering', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    const body = roundTrip.sections[0].body;
    const deleteAt = body.findIndex((block) => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === 'Delete me'));
    body.splice(deleteAt, 1);
    const bulletAt = body.findIndex((block) => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === 'Bullet one'));
    const numberingKey = Object.keys(roundTrip.numbering.instances)[0];
    const item: IRBlock = {
      type: 'paragraph',
      props: { numbering: { numId: numberingKey, level: 0 } },
      runs: [{ type: 'run', text: 'Bullet two', props: {} }],
    };
    body.splice(bulletAt + 1, 0, item);
    const { bytes, summary } = await spliceDocx(roundTrip, base);

    expect(summary.inserted).toBe(1);
    expect(summary.deleted).toBe(1);
    expect(summary.regenerated).toBe(0);
    const xml = documentXml(bytes);
    expect(xml).toContain('Bullet two');
    expect(xml).not.toContain('Delete me');
    expect(xml).toMatch(/<w:numId w:val="1"\/>/);
    expect(strFromU8(unzipSync(bytes)['word/numbering.xml'])).toBe(strFromU8(unzipSync(base)['word/numbering.xml']));
    expect(packageProblems(bytes)).toEqual([]);
  });
});

describe('splice export: packages and new parts', () => {
  it('does not reuse origins read from a different package', async () => {
    const { base, ir } = await imported();
    const other = zipSync({ ...unzipSync(base), 'customXml/item1.xml': strToU8('<root/>') });
    const { bytes, summary } = await spliceDocx(ir, other);
    expect(summary.kept).toBe(0);
    expect(documentXml(bytes)).toContain('Intro paragraph');
    expect(packageProblems(bytes)).toEqual([]);
  });

  it('allocates a relationship above the base ids for a new hyperlink', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    const body = roundTrip.sections[0].body;
    const at = body.findIndex((block) => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === 'Closing line'));
    body.splice(at + 1, 0, {
      type: 'paragraph',
      props: {},
      runs: [{ type: 'run', text: 'See the site', props: {}, link: { href: 'https://example.com/' } }],
    } as IRBlock);
    const { bytes, summary } = await spliceDocx(roundTrip, base);
    expect(summary.inserted).toBe(1);
    const rels = strFromU8(unzipSync(bytes)['word/_rels/document.xml.rels']);
    expect(rels).toContain('Id="rId5"');
    expect(rels).toContain('Target="https://example.com/" TargetMode="External"');
    expect(documentXml(bytes)).toContain('<w:hyperlink r:id="rId5"');
    expect(packageProblems(bytes)).toEqual([]);
  });

  it('appends a numbering instance the base does not define', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    const abstractKey = Object.keys(roundTrip.numbering.abstract)[0];
    roundTrip.numbering.instances['7'] = { abstractId: abstractKey, overrides: {} } as never;
    roundTrip.sections[0].body.push({
      type: 'paragraph',
      props: { numbering: { numId: '7', level: 0 } },
      runs: [{ type: 'run', text: 'Second list', props: {} }],
    } as IRBlock);
    const { bytes, summary } = await spliceDocx(roundTrip, base);
    expect(summary.inserted).toBe(1);
    const numbering = strFromU8(unzipSync(bytes)['word/numbering.xml']);
    expect(numbering).toContain('<w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num>');
    expect(documentXml(bytes)).toMatch(/<w:numId w:val="2"\/>/);
    expect(packageProblems(bytes)).toEqual([]);
  });

  it.skipIf(!HAVE_XMLLINT)('a two-section output validates against the base', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    const body = roundTrip.sections[0].body;
    const split = body.findIndex((block) => block.type === 'paragraph' && block.runs.some((run) => run.type === 'run' && run.text === 'Edit me'));
    const first = { ...roundTrip.sections[0], id: 'first', body: body.slice(0, split + 1) };
    const second = { ...roundTrip.sections[0], id: 'second', body: body.slice(split + 1) };
    roundTrip.sections = [first, second];
    const { bytes } = await spliceDocx(roundTrip, base);
    const result = validateDocx(bytes, { base });
    expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
    expect(documentXml(bytes).match(/<w:sectPr>/g)?.length).toBe(2);
    expect(packageProblems(bytes)).toEqual([]);
  });
});

describe.skipIf(!HAVE_XMLLINT)('splice export: schema', () => {
  it('every output validates with no new errors against the base', async () => {
    const { base, ir } = await imported();
    const roundTrip = documentToIR(irToDocument(ir));
    findParagraph(roundTrip, 'Edit me').runs[0] = { type: 'run', text: 'Edited text', props: { bold: true } };
    const edited = await spliceDocx(roundTrip, base);
    for (const bytes of [base, edited.bytes]) {
      const result = validateDocx(bytes, { base });
      expect(result.status, JSON.stringify(result.errors?.slice(0, 3))).toBe('pass');
      expect(packageProblems(bytes)).toEqual([]);
    }
  });
});
