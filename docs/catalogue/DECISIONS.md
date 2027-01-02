# Reference catalogue & label scanner — decisions

## 2027-01-01 — Label scanner upgrade S1 slice with KEMSA chemist catalogue

Baseline: `0e33474` (guide drafted against `bc1bc09`). Inputs supplied by the
owner: `HisaFlow Label Scanner Upgrade Agent Implementation Guide.md` and
`KEMSA -PRODUCT LIST.pdf`.

### Scope shipped in this slice

- **Flag:** `label_scanner_v2` (per organisation, **off by default**) resolved
  ORGANIZATION > BUSINESS_TYPE > GLOBAL with the same stable rollout bucket as
  the other flags. `GET /ocr/label/availability` → `{ enabled }`.
- **New endpoint:** `POST /ocr/label/scan` (multipart `image`, optional
  `barcodes` JSON array). It is behind the flag (403 when off) and returns the
  Section 5 contract: `fields` (value/confidence/source), `barcode`
  (code + checksumValid), up to 3 `candidates` (referenceId, score, reasons),
  `warnings`, `timings`.
- **Existing flow untouched:** `POST /ocr/receipt/parse`, `OcrService`, the
  dedicated `BarcodeScannerSheet` + `lib/barcode.ts` and the mode chooser are
  unchanged. `ScanCaptureSheet` is unchanged in this slice.
- **One structured vision call:** `LabelScanService` asks the existing
  `hisaflow-vision` gateway model for a strict JSON schema (fields + rawText)
  in one call instead of transcribe-then-parse. Gap: JSON-schema support of the
  live gateway model has not been smoke-tested here; any error/empty output
  makes the frontend fall back to the legacy `/ocr/receipt/parse` path.
- **Deterministic post-processing (`label-parsers.ts`):**
  - dates: day-first DD/MM/YYYY, YYYY-MM-DD, DD Mon YYYY, Mon DD YYYY,
    MM/YYYY and Mon-YYYY; two/four digit years; a date after its keyword is
    preferred over one before it; bare expiry date = doubtful; **month-year is
    kept as YYYY-MM (never invent a day)**; invalid calendar dates are dropped.
  - batch: Batch / B.No / Lot / LOT codes; rejects date-like, strength-like and
    8+ digit barcode-like codes.
  - strength: canonical strings (`500mg`, `125mg/5ml`, `0.5%`, `500iu`,
    `250mg+62.5mg`); unit variants normalised; combinations detected first.
  - pack: “Pack/Tin of 30”, “30 tablets”, “100 ml”, “10’s”, “Pack x 100”,
    “10 x 10”.
  - Parser values win for dates/batch/strength/pack; a parser miss may use the
    model value marked `doubtful`.
- **KEMSA chemist catalogue:** parsed the 35-page PDF (1,327 product rows) into
  a deduplicated, generated TS dataset `apps/backend/src/modules/ocr/data/kemsa-products.ts`
  — **1,315 unique product codes** with `{ id: 'kemsa:<code>', code, name }`.
  The PDF's columns are flattened in its text; `name` therefore contains the
  printed product name plus pack size wording. Strengths/forms/pack counts are
  derived at matching time with the same parsers.
- **Matching (`LabelMatchService`):** ingredient 40, strength 25, form 15,
  brand 15, pack 5; top 3; returns reasons. A strength disagreement with the
  top candidate adds a `strengthMismatch` warning and never swaps the value.
  Unknown ingredient → empty candidate list. Ingredient match is forgiving of
  prefix/spelling variants.
- **Barcode pickup on the still photo (`lib/barcode-decode.ts`):** one attempt
  on the captured/compressed image, native `BarcodeDetector` first then ZXing;
  reuses `supportedNativeFormats` / `hasValidGtinChecksum` from `lib/barcode.ts`.
  No live camera loop. The decoded code is sent with the upload; non-GTIN codes
  report checksumValid=true (no GTIN checksum applies).
- **Draft handoff:** `LabelOcrResult` gained optional fields only (strength,
  form, manufacturer, packCount, packType, genericName, brand, barcode,
  candidates, warnings, timings). `useLabelOcrCapture` uses v2 only when
  `/ocr/label/availability` says enabled; it returns the best candidate name
  (or generic/brand + strength + form), prefilled batch/expiry, unit from
  packType/form. Legacy draft shape is unchanged when the flag is off, the
  availability call fails, or the scan errors/returns no usable fields.
- **No migration**: feature flag uses the existing `feature_flags` table; the
  catalogue is static application data. No tax/stock quantity logic touched.

### Deliberately not in this slice (open gaps)

- S0 baseline: no photo test set, manifest, scoring script or baseline numbers
  (needs ≥300 real pharmacy photos with consent — cannot be fabricated here).
- S1c capture quality: auto-capture, sharpness/brightness calibration, hints,
  torch, burst + sharpest-frame selection, 1280px long-side resize not added;
  existing image compression still used. `ScanCaptureSheet` remains unchanged.
- S1d caching/cost logs and model fallbacks beyond the frontend legacy fallback.
- S2 barcode↔label conflict: KEMSA list has no barcodes, so a barcode cannot
  yet be resolved to a catalogue product; no conflict warning emitted. No
  withdrawn-product registry in the data → no withdrawn warning.
- S2 150ms measurement not run on production; only pure-function tests.
- S3 `LabelResultSheet`: no result/candidate screen, field chips, doubtful
  highlights, explicit strength-mismatch confirmation or pack choice UI yet.
  The v2 outcome currently fills the existing add sheet.
- S4–S6 learning loop, review queue, evaluation/pilot and staged release not
  started. Flag remains off in every environment; no production flag set.

### Rollback

- Turn the flag off per org (or omit it): the old flow runs unchanged.
- Revert the code commit; no database migration/state to undo.

### How to enable for a test organisation

Upsert a `feature_flags` row `key='label_scanner_v2'`, scope ORGANIZATION,
`scope_value=<orgId>`, `enabled=true`, `rollout_pct=100` (updated_by records the
test owner). Keep it off elsewhere until S0/S1 acceptance is signed off.
