# Word truths ledger

How to read and add entries: see `README.md` in this directory. Each `## ` heading is one truth.
Fixture lines must match a test title in `src/truths.test.ts` exactly.

## body-final-sectpr: The final section's w:sectPr is the last child of w:body
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.6.17 (sectPr) and §17.2.2 (body)
- fixture: truth body-final-sectpr: final w:sectPr is the last child of w:body

## ppr-first-child: w:pPr is the first child of w:p
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.3.1.26 (pPr, Paragraph Properties)
- fixture: truth ppr-first-child: w:pPr is the first child element of every w:p

## tc-ends-with-paragraph: A table cell ends with a paragraph
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.4.65 (tc, Table Cell)
- fixture: truth tc-ends-with-paragraph: the last child element of every w:tc is a w:p

## tbl-child-order: Table children come in the order tblPr, tblGrid, rows
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.4.37 (tbl, Table) and §17.4.48 (tblGrid)
- fixture: truth tbl-child-order: w:tblPr, then w:tblGrid, then the w:tr rows

## grid-matches-cells: Each row spans the table's grid columns
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.4.48 (tblGrid) and §17.4.17 (gridSpan)
- fixture: truth grid-matches-cells: every w:tr spans the number of grid columns declared in w:tblGrid

## sz-half-points: w:sz is in half-points, so 11 pt is 22
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.3.2.38 (sz, Font Size)
- fixture: truth sz-half-points: w:sz is in half-points and the Normal style is 22 (11 pt)

## twips-page-size: w:pgSz is in twips, so A4 is 11906 by 16838
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.6.13 (pgSz, Page Size)
- fixture: truth twips-page-size: w:pgSz is in twips and the A4 page is 11906 by 16838

## numpr-ilvl-and-numid: A list paragraph's numPr carries both ilvl and numId
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.3.1.19 (numPr), §17.9.3 (ilvl), §17.9.18 (numId)
- fixture: truth numpr-ilvl-and-numid: every w:numPr carries both w:ilvl and w:numId

## rid-resolves: Every r:id resolves to a relationship in the part's .rels
- date: 2026-12-09
- source: ECMA-376 Part 2 (clause to confirm)
- fixture: truth rid-resolves: every r:id in word/document.xml resolves to a relationship in its .rels

## revision-ids-unique: Revision ids are unique across the document
- date: 2026-12-09
- source: ECMA-376 Part 1 §17.13.5 (Revisions); the uniqueness wording is to confirm
- fixture: truth revision-ids-unique: w:id on w:ins, w:del, w:moveFrom and w:moveTo is unique across the document
