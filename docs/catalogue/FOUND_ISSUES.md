# Catalogue / label scanner — found issues & known gaps

## 2027-01-01 (label scanner S1 slice)

- **KEMSA PDF text has no column boundaries.** 1,327 code-starting rows were
  parsed; 12 rows share a code with an earlier row and were deduplicated by code
  (1,315 unique). The printed name includes pack-size wording; no separate
  pack/strength columns exist. Any future replacement list should come as an
  Excel/CSV with explicit columns.
- **Two rows wrap onto many lines / one is ~400 chars** — the parser joins
  continuation lines until the next product code; spot checks look correct but
  there is no independent ground truth to verify all 1,315 names.
- **No barcodes or withdrawal flags in the KEMSA list** → label-vs-barcode
  conflict and withdrawn-product warnings cannot be produced yet.
- **Structured-output support is unverified on the live gateway.** The strict
  `json_schema` response_format is sent to `hisaflow-vision`; if that model/group
  rejects it, the frontend silently falls back to legacy OCR (user unblocked
  but v2 gains not realised). Needs a live smoke test with a real label photo.
- **S1c capture-quality work not implemented** (no auto-capture, torch, hints,
  burst/sharpest frame). Existing `ScanCaptureSheet` is intentionally unchanged.
- **Result screen (S3) not built**: the v2 draft goes straight to the existing
  add sheet; candidate alternatives and confidence chips are not displayed yet.
- **No S0 benchmark**: speed/accuracy claims against the 300-photo set remain
  unmeasured.
- Pre-existing, unrelated: `gateway-config.spec.ts:87` gateway allowlist test
  fails on this checkout (unchanged through earlier work).
