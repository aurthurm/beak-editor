# Word truths ledger

`truths.md` records facts about how Microsoft Word reads, writes or lays out a document, one fact per
entry. Each entry must be backed by a test fixture or explicitly marked prose-only. The ledger is
checked by `scripts/truths-coverage.mjs`, which is run in CI with `--check`.

A truth is a dated, sourced statement. Examples:

- "The final `w:sectPr` is the last child of `w:body`" (ECMA-376 Part 1, the sectPr clause).
- "`w:sz` is in half-points" (ECMA-376 Part 1, the sz clause).

## Format

```markdown
## <id>: <title>
- date: YYYY-MM-DD
- source: <how the truth was established>
- fixture: <exact title of an it() in src/truths.test.ts>
- prose-only: <why no test can check it>
```

- `<id>` is lowercase kebab-case and unique.
- `date` is the date the entry was recorded or last re-checked against its source. For a spec clause
  it is not an observation date.
- `source` is one of:
  - `ECMA-376 Part 1 §x.y.z` (or Part 2 for packaging), when the clause number has been checked against
    the specification text;
  - `ECMA-376 Part 1 (clause to confirm)` when the clause is not yet checked;
  - a Word version and platform, for a fact observed in Word, for example `Word for Windows 16.0 (build
    ...), observed 2026-12-09`. Observed facts must carry a real observation. Do not write one that has
    not been made.
- `fixture` is the exact title of a test in `src/truths.test.ts`. Use one line per fixture. The test
  title must begin `truth <id>:`.
- `prose-only` replaces `fixture` when no automated check is possible. The reason is required.

A truth is **covered** when it has a fixture that exists in `truths.test.ts`, or a prose-only reason.
A `fixture` line that names no existing test is reported as a problem and fails `--check`.

## Adding a truth

1. Add the entry to `truths.md` with its source.
2. Add an `it('truth <id>: <statement>', ...)` to `src/truths.test.ts` that checks the exporter output.
   If the exporter violates the truth, use `it.fails` and comment on the defect.
3. Add the same title as a `- fixture:` line.
4. Run `pnpm --filter @amusendame/beakblock-conformance truths`.

## Running

```sh
cd tests/conformance
npx vitest run src/truths.test.ts     # the fixtures
node scripts/truths-coverage.mjs --check
```

The coverage report is written to the "Word truths coverage" section of
`docs/2.0/fidelity-evidence.md`.
