# WordprocessingML schemas (vendored)

These XSDs are the ECMA-376 / ISO/IEC 29500-4 Transitional schemas used to validate the parts of a
.docx written by `@amusendame/beakblock-export-docx`. Entry point: `wml.xsd`.

## Source

- Repository: https://github.com/python-openxml/python-docx (directory `ref/xsd/`)
- Fetched from: `https://raw.githubusercontent.com/python-openxml/python-docx/master/ref/xsd/<file>`
- Fetched on: 2026-12-09
- The same repository ships the specification text as `ref/ISO-IEC-29500-1.pdf` and
  `ref/ISO-IEC-29500-4.pdf`, which the clause numbers cited in `tests/conformance/truths/truths.md`
  were checked against.
- `xml.xsd` (the W3C XML namespace schema) is from https://www.w3.org/2001/xml.xsd, fetched on
  2026-12-09. It is needed because `xml:space` and `xml:lang` are referenced without a local schema.

## Licence

- python-docx is distributed under the MIT licence (Copyright (c) 2013 Steve Canny). That licence
  covers python-docx's own code. It does not state the licence of the schema files.
- The XSD files themselves carry no copyright or licence notice. They are published by Ecma
  International and ISO/IEC as part of the Office Open XML standard. Confirm the redistribution terms
  of the standard before publishing these files outside this repository.

## Files

| File | Namespace | Role |
| --- | --- | --- |
| `wml.xsd` | wordprocessingml/2006/main | Entry point, validates `word/*.xml` parts |
| `shared-math.xsd` | officeDocument/2006/math | Imported by `wml.xsd` |
| `shared-commonSimpleTypes.xsd` | officeDocument/2006/sharedTypes | Imported by `wml.xsd` |
| `shared-relationshipReference.xsd` | officeDocument/2006/relationships | Imported by `wml.xsd` |
| `shared-customXmlSchemaProperties.xsd` | schemaLibrary/2006/main | Imported by `wml.xsd` |
| `shared-customXmlDataProperties.xsd` | customXml | Import closure |
| `shared-documentPropertiesCustom.xsd`, `shared-documentPropertiesExtended.xsd`, `shared-documentPropertiesVariantTypes.xsd` | docProps | Import closure |
| `shared-additionalCharacteristics.xsd`, `shared-bibliography.xsd` | shared types | Import closure |
| `dml-wordprocessingDrawing.xsd`, `dml-main.xsd`, `dml-picture.xsd`, `dml-chart.xsd`, `dml-chartDrawing.xsd`, `dml-diagram.xsd`, `dml-lockedCanvas.xsd` | drawingml | Imported by `wml.xsd` (drawings) |
| `xml.xsd` | XML namespace | Added locally, see amendments |

Only the closure needed by `wml.xsd` is vendored. The VML, SpreadsheetML and PresentationML schemas
are not needed for WordprocessingML and are not included.

## BeakBlock amendments

Each amendment is marked in the file with a comment beginning `BeakBlock amendment`.

1. `wml.xsd`: the import of `http://www.w3.org/XML/1998/namespace` has a `schemaLocation="xml.xsd"`
   added. Without it, xmllint fails to compile the schema with
   `The QName value '{http://www.w3.org/XML/1998/namespace}space' does not resolve`.
2. `shared-math.xsd`: the same `schemaLocation="xml.xsd"` addition, for the same reason.

No other schema text has been changed.
