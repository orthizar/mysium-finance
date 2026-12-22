# RFC 0008: eCH-0196 e-tax statement

- Status: Accepted (2026-12-22)
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-22
- Roadmap issue: #18
- Milestone: 0.6

## Summary

Import the Swiss e-tax statement (eCH-0196) as evidence: read its XML from the PDF, check the
totals in integer arithmetic, and store positions and totals. First from an XML file embedded in
the PDF, which needs no new dependency; then from the barcode sheets, which needs a PDF417 decoder.

## Motivation

Banks issue one standard document with year-end balances, securities, income and withholding tax.
Today only an issuer-specific closing (`postfinance.tax`) is read. One parser for the standard
covers every issuer and canton that follows it.

## The standard

- [eCH-0196 V2.2.0](https://www.ech.ch/de/ech/ech-0196/2.2.0) is the approved version
  (2022-06-07); [2.3.0](https://www.ech.ch/de/ech/ech-0196/2.3.0) is listed as in progress. Use is
  free of licence and patent restrictions according to its own section 5.
- The XML carries institution, client, tax period, canton, bank accounts, liabilities, securities,
  expenses and totals (`totalTaxValue`, `totalGrossRevenueA`/`B`, `totalWithHoldingTaxClaim`,
  with `…Canton` variants where the canton differs).
- The PDF must hold it as [PDF417 Structured Append on extra landscape sheets](https://ech.ch/sites/default/files/dosvers/beilagen/BEIL2_d_DEF_2022-06-07_eCH-0196_V2.0.0_Barcode%20Generierung%20-%20Technische%20Wegleitung.pdf),
  ZLIB-compressed (13 columns, 35 rows, EC level 4, six segments per page), with a CODE128C page
  barcode on every page. Attaching the signed XML to the PDF is only
  [recommended](https://ech.ch/sites/default/files/dosvers/hauptdokument/STAN_d_DEF_2022-06-07_eCH-0196_V2.2.0_E-Steuerauszug_.pdf)
  (section 2.6), so attachment-only support will miss statements.

## Design

A parser `ch.ech0196` under the RFC 0005 contract, detected by content, never by issuer.

1. **XML source**, in order: a PDF attachment (pdf.js `getAttachments`); else the barcode sheets.
2. **Barcode (phase 2):** render pages from the last one backwards with `pdftoppm`, decode, order
   segments by the Macro PDF417 index and file id, refuse missing or mixed segments, inflate with
   `node:zlib` under an output cap, within the OCR time and size limits.
3. **Parse** with the existing `parseXml`, which refuses DTDs. Element names and the namespace are
   taken from the published XSD; unknown `minorVersion` or canton code ends in review, naming it.
4. **Checks.** Positions are printed unrounded and totals are rounded half up (DIN 1333), so
   amounts are read as decimal strings into scaled integers (`bigint`), summed exactly and rounded
   once to Rappen. Each total must equal the sum of its positions; no tolerance. If the PDF has a
   text layer, the printed total tax value and gross income must also equal the XML's.
5. **Result:** evidence, never bookings (the cash is on the statements). Totals, tax year and
   canton go to the parse summary; securities with an ISIN and a CHF value go to `holdings` as of
   the reference date. Positions without an ISIN stay in the summary.

**Data model.** `holdings` is unique on `(household_id, as_of, isin)`, so the same security in
two depots on 31 December would silently lose one. A migration adds the depot number to that key
before this parser writes holdings.

**Decoder dependency (phase 2).** Candidate: [`zxing-wasm`](https://www.npmjs.com/package/zxing-wasm)
3.1.9, MIT, about 3.5 MB unpacked, a build of [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp),
which reads PDF417. A spike must first show that it exposes the sequence index and file id and
decodes synthetic sheets at 300 dpi. It would be a new runtime dependency, approved by this RFC.

**Fixtures.** Synthetic XML for several cantons, plus generated barcode sheets for phase 2.

## Security and privacy

The XML holds names, addresses, account numbers and possibly the AHV number. Only account
numbers, positions and totals are extracted; client identity is not stored outside the original.
Barcode and XML input is hostile input: bounded pages, segment count, inflated size and time.
The signature of an attached XML is not verified, so the result is as trusted as the upload.
No real statement is committed.

## Alternatives considered

- **Attachment only.** No dependency, but not guaranteed to exist.
- **Parsing the printed tables.** One layout per issuer, which the standard exists to avoid.
- **OCR of the sheets' text or a model.** The barcode has error correction; guessing adds nothing.
- **ZXing as a CLI or a Python extractor.** Another runtime in the image.

## Rollout and compatibility

Phase 1 is a parser and the `holdings` migration. Stored PDFs that no parser claimed can be
reparsed. Phase 2 adds the decoder; without `pdftoppm` the file goes to review with a note.

## Open questions

Decisions for the maintainer:

1. **Accept `zxing-wasm`** (subject to the spike), or ship attachment-only first and decide later?
   Proposed: ship phase 1, then decide with the spike's result.
2. **Should holdings from this statement replace** same-date holdings from a bank's own holdings
   statement? Proposed: yes, per depot and ISIN.
3. **"All cantons"** is read as: the national standard, any canton code, canton-specific totals
   stored. Is per-canton tax treatment out of scope (proposed)?

## Decision record

Accepted by the maintainer (2026-12-22), including barcode reading with zxing-wasm after a short spike; other open decisions take the proposed option.
