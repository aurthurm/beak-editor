# ooxml-validate

Schema validation of the WordprocessingML parts of a .docx. This is the second evidence source in
`docs/2.0/fidelity-evidence.md`, next to the corpus round trip and the Word truths ledger.

It checks that the XML written by `@amusendame/beakblock-export-docx` is valid against the
ECMA-376 / ISO/IEC 29500-4 Transitional schema. It does not check that Word opens or lays out the
document the same way. That is the job of the truths ledger.

## Requirements

- Node.js 18 or later (no npm dependencies).
- `xmllint` on PATH, or set `XMLLINT=/path/to/xmllint`. On Debian and Ubuntu:
  `sudo apt-get install -y libxml2-utils`.

If `xmllint` is missing, validation reports `skipped` and the CLI exits 0 with a warning. The
conformance tests are skipped in the same case. CI installs `libxml2-utils` and fails if `xmllint` is
not found, so a skip cannot pass silently there.

## Usage

```sh
node tools/ooxml-validate/validate-docx.mjs file.docx          # human-readable report
node tools/ooxml-validate/validate-docx.mjs --json file.docx   # JSON result
node tools/ooxml-validate/validate-docx.mjs --base original.docx edited.docx
```

`--base` reports only errors whose part and message do not occur in the base file. Use it to check
that a round trip does not add schema errors without being blocked by errors the original already
had. Exit codes: 0 pass or skipped, 1 fail or error, 2 usage.

The same check is available from code:

```js
import { validateDocx } from './tools/ooxml-validate/validate-docx-lib.mjs';
const result = validateDocx(bytes, { base /* optional Uint8Array */ });
// result.status: 'pass' | 'fail' | 'skipped' | 'error'
```

## What is validated

Parts: `word/document.xml`, `styles.xml`, `numbering.xml`, `settings.xml`, `fontTable.xml`,
`header*.xml`, `footer*.xml`, `footnotes.xml`, `endnotes.xml`, `comments.xml`, where present. Each
part is checked against `schemas/wml.xsd`. Other parts (relationships, content types, document
properties) are not schema-checked here. The corpus round trip and the package tests cover them.

## Markup Compatibility

Before validation, each part goes through a minimal Markup Compatibility step:

- Elements and attributes whose prefix is listed in any `mc:Ignorable` are removed. Matching is by
  prefix, not by namespace URI.
- `mc:AlternateContent` is replaced by the children of its `mc:Fallback`. `mc:Choice` is dropped.
- Remaining `mc:` attributes are removed.

Namespace declarations are kept. This is not a full MCE implementation. It is enough for Word's usual
`w14`, `w15` and `wp14` extensions, and for the exporter's output, which uses no MCE.

## Limitations

- xmllint reports the first error in an element and may stop reporting within a part. A clean result
  means the part is valid. A failing result gives at least one real error, but not necessarily all of
  them.
- The zip reader handles stored and deflated entries. Zip64 archives are rejected.
- The XML tokeniser is hand-written and assumes well-formed XML. A malformed part reports `error`
  with the tokeniser message.
- The schemas are the Transitional set. Strict OOXML documents are not validated.

## Files

- `validate-docx-lib.mjs`: `validateDocx`, `readZip`, `preprocessMarkupCompatibility`.
- `validate-docx.mjs`: the CLI.
- `schemas/`: vendored XSDs and their source and amendment notes. See `schemas/README.md`.
