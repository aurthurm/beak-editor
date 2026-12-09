/**
 * Word truths: one `it` per fixture named in tests/conformance/truths/truths.md.
 *
 * Each test exports every corpus document and checks the exporter output against one truth. The
 * test title must equal the `- fixture:` line in truths.md exactly, because
 * scripts/truths-coverage.mjs matches the two by text.
 *
 * A truth the exporter currently violates is written as `it.fails` with a comment naming the defect.
 * At present no truth is violated, so every test is a plain `it`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exportDocxWithReport } from '@amusendame/beakblock-export-docx';
import { documentToIR } from '@amusendame/beakblock-ir';
import { migrateDocument } from '@amusendame/beakblock-schema';
import { strFromU8, unzipSync } from 'fflate';

import { corpus, cloneBlocks } from './corpus';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

interface Exported {
  id: string;
  files: Record<string, Uint8Array>;
}

let exported: Exported[] = [];

beforeAll(async () => {
  exported = await Promise.all(
    corpus.map(async (entry) => {
      const ir = documentToIR(migrateDocument(cloneBlocks(entry.blocks)));
      const { bytes } = await exportDocxWithReport(ir);
      return { id: entry.id, files: unzipSync(bytes) };
    }),
  );
}, 120000);

function part(f: Exported, name: string): Document {
  return new DOMParser().parseFromString(strFromU8(f.files[name]), 'application/xml');
}

const wEls = (root: Document | Element, local: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W, local));
const kids = (el: Element): Element[] => Array.from(el.children);
const isW = (el: Element | undefined, local: string): boolean =>
  !!el && el.namespaceURI === W && el.localName === local;

/** Run a per-document check over the corpus and return every violation, prefixed by document id. */
function violations(check: (f: Exported) => string[]): string[] {
  return exported.flatMap((f) => check(f).map((message) => `${f.id}: ${message}`));
}

describe('Word truths (see tests/conformance/truths/truths.md)', () => {
  it('truth body-final-sectpr: final w:sectPr is the last child of w:body', () => {
    expect(
      violations((f) => {
        const bodies = wEls(part(f, 'word/document.xml'), 'body');
        if (bodies.length !== 1) return [`expected one w:body, found ${bodies.length}`];
        const last = kids(bodies[0]).at(-1);
        return isW(last, 'sectPr') ? [] : [`last child of w:body is ${last?.localName ?? 'missing'}`];
      }),
    ).toEqual([]);
  });

  it('truth ppr-first-child: w:pPr is the first child element of every w:p', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'p')
          .filter((p) => kids(p).slice(1).some((c) => isW(c, 'pPr')))
          .map(() => 'w:pPr is not the first child of a w:p'),
      ),
    ).toEqual([]);
  });

  it('truth tc-ends-with-paragraph: the last child element of every w:tc is a w:p', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'tc')
          .filter((tc) => !isW(kids(tc).at(-1), 'p'))
          .map((tc) => `w:tc ends with ${kids(tc).at(-1)?.localName ?? 'nothing'}`),
      ),
    ).toEqual([]);
  });

  it('truth tbl-child-order: w:tblPr, then w:tblGrid, then the w:tr rows', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'tbl').flatMap((tbl) => {
          const names = kids(tbl).map((c) => c.localName);
          const grid = names.indexOf('tblGrid');
          const problems: string[] = [];
          if (grid < 0) problems.push('w:tbl has no w:tblGrid');
          if (names.indexOf('tblPr') > 0) problems.push('w:tblPr is not the first child of w:tbl');
          if (names.some((n, i) => n === 'tr' && (grid < 0 || i < grid))) problems.push('w:tr before w:tblGrid');
          return problems;
        }),
      ),
    ).toEqual([]);
  });

  it('truth grid-matches-cells: every w:tr spans the number of grid columns declared in w:tblGrid', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'tbl').flatMap((tbl) => {
          const grid = kids(tbl).find((c) => isW(c, 'tblGrid'));
          const columns = grid ? kids(grid).filter((c) => isW(c, 'gridCol')).length : 0;
          return kids(tbl)
            .filter((c) => isW(c, 'tr'))
            .map((tr) => {
              const span = kids(tr)
                .filter((c) => isW(c, 'tc'))
                .reduce((sum, tc) => {
                  const pr = kids(tc).find((c) => isW(c, 'tcPr'));
                  const gs = pr && kids(pr).find((c) => isW(c, 'gridSpan'));
                  return sum + (gs ? Number(gs.getAttributeNS(W, 'val')) : 1);
                }, 0);
              return span === columns ? '' : `row spans ${span} columns, grid declares ${columns}`;
            })
            .filter(Boolean);
        }),
      ),
    ).toEqual([]);
  });

  it('truth sz-half-points: w:sz is in half-points and the Normal style is 22 (11 pt)', () => {
    expect(
      violations((f) => {
        const styles = part(f, 'word/styles.xml');
        const problems: string[] = [];
        for (const sz of wEls(styles, 'sz')) {
          const val = sz.getAttributeNS(W, 'val') ?? '';
          const n = Number(val);
          if (!/^\d+$/.test(val) || n < 1 || n > 1638) problems.push(`w:sz val "${val}" is not a half-point size`);
        }
        const normal = wEls(styles, 'style').find((s) => s.getAttributeNS(W, 'styleId') === 'Normal');
        const normalSz = normal && wEls(normal, 'sz')[0]?.getAttributeNS(W, 'val');
        if (normalSz !== '22') problems.push(`Normal style w:sz is ${normalSz ?? 'missing'}, expected 22`);
        return problems;
      }),
    ).toEqual([]);
  });

  it('truth twips-page-size: w:pgSz is in twips and the A4 page is 11906 by 16838', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'pgSz')
          .map((pg) => [pg.getAttributeNS(W, 'w'), pg.getAttributeNS(W, 'h')] as const)
          .filter(([w, h]) => !['11906x16838', '16838x11906'].includes(`${w}x${h}`))
          .map(([w, h]) => `w:pgSz ${w} by ${h} twips is not A4 (11906 by 16838)`),
      ),
    ).toEqual([]);
  });

  it('truth numpr-ilvl-and-numid: every w:numPr carries both w:ilvl and w:numId', () => {
    expect(
      violations((f) =>
        wEls(part(f, 'word/document.xml'), 'numPr')
          .filter((np) => !kids(np).some((c) => isW(c, 'ilvl')) || !kids(np).some((c) => isW(c, 'numId')))
          .map(() => 'w:numPr is missing w:ilvl or w:numId'),
      ),
    ).toEqual([]);
  });

  it('truth rid-resolves: every r:id in word/document.xml resolves to a relationship in its .rels', () => {
    expect(
      violations((f) => {
        const rels = new Set(
          Array.from(part(f, 'word/_rels/document.xml.rels').getElementsByTagName('Relationship')).map((r) =>
            r.getAttribute('Id'),
          ),
        );
        const problems: string[] = [];
        for (const el of Array.from(part(f, 'word/document.xml').getElementsByTagName('*'))) {
          for (const attr of Array.from(el.attributes)) {
            if (attr.namespaceURI === R && !rels.has(attr.value)) {
              problems.push(`${el.localName} @r:${attr.localName}="${attr.value}" has no relationship`);
            }
          }
        }
        return problems;
      }),
    ).toEqual([]);
  });

  it('truth revision-ids-unique: w:id on w:ins, w:del, w:moveFrom and w:moveTo is unique across the document', () => {
    expect(
      violations((f) => {
        const doc = part(f, 'word/document.xml');
        const ids = ['ins', 'del', 'moveFrom', 'moveTo'].flatMap((name) => wEls(doc, name)).map((el) => el.getAttributeNS(W, 'id'));
        const seen = new Set<string | null>();
        const dups = new Set<string | null>();
        for (const id of ids) (seen.has(id) ? dups.add(id) : seen.add(id));
        return [...dups].map((id) => `revision w:id ${id} is used more than once`);
      }),
    ).toEqual([]);
  });
});
