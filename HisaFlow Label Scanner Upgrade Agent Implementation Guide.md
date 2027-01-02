# HisaFlow Label Scanner Upgrade: Agent Implementation Guide

Spacefix Digitals · 1 January 2027 · Draft for review · Based on repository commit bc1bc09 · Companion to the Reference Catalogue framework and the Label Scanner addendum

## 1. Decision this guide follows

**The dedicated barcode scanner and the label scanner stay separate tools.** Nothing in this work merges them, replaces one with the other, or changes how the barcode scanner looks or behaves. The only change is that the **label scanner also reads a barcode when one is visible in the photo**, so a good label photo can identify a product exactly without the user switching tools.

| Stays exactly as it is | Changes |
| --- | --- |
| `BarcodeScannerSheet` and its behaviour, tests and entry in the scan mode chooser | Label scanner gains a barcode pick-up step on the captured photo |
| The mode chooser (`ScanModeSheet`) with its separate barcode, label and receipt choices | Label scanner reads more fields (strength, form, pack, manufacturer) in one pass |
| Receipt scanning and its endpoint | Label scanner matches against the reference catalogue and shows candidates |
| `POST /ocr/receipt/parse` and the current label flow for organisations without the new flag | A new flag-gated endpoint and result screen for the new flow |

This corrects the wording in the earlier addendum, where “barcode first” could be read as routing everything through the barcode path.

## 2. Ground rules

Read first: `hisaflow-agent-ground-rules.md`, the theme directive, the stock upgrade framework, the Reference Catalogue framework and the addendum. One step is one branch and one pull request, and the next step starts only after the previous one is merged with CI green.

1. Everything new sits behind the `label_scanner_v2` flag, per organisation, off by default.
2. Existing tests pass unchanged, in particular `BarcodeScannerSheet.spec.tsx`, the OCR controller and service specs, and the ingestion specs. Never edit an existing test to make it pass.
3. Migrations are additive. Do not change tax logic or stock quantities. This feature creates drafts only.
4. Nothing saves without the user’s tap.
5. Record decisions in `docs/catalogue/DECISIONS.md` and unrelated bugs in `docs/catalogue/FOUND_ISSUES.md`.
6. Label photos are private data. Do not commit photos to the repository, do not log image bytes, and keep only a manifest of test photos in the repo.

**Definition of done for every step** (plus the step’s own items):

1. Lint, type-check, full test suite and CI are green, with before and after results recorded.
2. New logic has tests, including the flag-off case proving old behaviour is unchanged.
3. Migrations, if any, are additive with a rollback note.
4. A demo on the seeded organisation, with screenshots for UI work.
5. Decisions file and tracker updated. The pull request lists what changed, what did not, and open risks.

## 3. How it works today (confirm in S0)

These findings come from reading the code, not running it.

| Piece | Where | What it does |
| --- | --- | --- |
| Mode chooser | `components/system/ScanModeSheet.tsx` | Separate entries for barcode, label and receipt |
| Barcode scanner | `components/system/BarcodeScannerSheet.tsx`, `lib/barcode.ts` | Live camera decoding with the browser’s native detector and a ZXing fallback, checksum validation for GTIN codes, short confirmation streaks |
| Shared capture surface | `components/system/ScanCaptureSheet.tsx` | In-page camera (not the phone’s camera app, on purpose, because iOS can unload an installed app on return) and a canvas snapshot. Used by label and receipt |
| Label wrapper and hook | `LabelCaptureSheet.tsx`, `hooks/useLabelOcrCapture.ts` | Compresses, calls the OCR service, turns the result into a draft |
| Upload client | `services/ocr.service.ts` | `POST /ocr/receipt/parse` with source `LABEL_OCR` |
| Backend | `modules/ocr/ocr.controller.ts`, `ocr.service.ts`, `ai-ingestion` | Vision model transcribes the image, then a second AI call parses the text into an action |
| Hand-off | `TopBar.tsx`, inventory page | Draft saved to session storage, then `/inventory?action=add&fromOcr=1` opens the add sheet prefilled |
| Barcode lookup | inventory service, `/inventory/barcode/:barcode/external` | Own stock, then the shared catalogue, then outside services |

No reference catalogue, formulation or template code exists in the repository yet.

## 4. Build order and what can start now

```mermaid
flowchart LR
  S0[S0 Baseline and test set] --> S1[S1 Single pass, quality gate, barcode pick-up]
  S1 --> S2[S2 Catalogue matching]
  A[Catalogue track: Layers 0 to 3 plus formulations] --> S2
  S2 --> S3[S3 Result screen]
  S3 --> S4[S4 Learning loop]
  S4 --> S5[S5 Pilot]
  S5 --> S6[S6 Release]
```

**Start now, with no catalogue needed:** S0 and S1. They make the scanner faster and add barcode pick-up on their own. **Wait for the catalogue track (Layers 0 to 3 and the formulation tables):** S2 onward.

**The first three pull requests**

1. S0: the test set tooling and the baseline report.
2. S1a: deterministic label parsers (dates, batch, strengths, pack counts) with tests.
3. S1b: the barcode pick-up helper for still photos.

## 5. The scan contract (agree this in S0, then keep it stable)

New endpoint: `POST /ocr/label/scan` (flag-gated, organisation-scoped like the others). It accepts the image plus optional `barcodes` (codes already decoded on the phone). It returns:

- `fields`: for each of `brand`, `genericName`, `strength`, `form`, `packCount`, `packType`, `manufacturer`, `batch`, `manufactureDate`, `expiryDate`, `registrationNumber`, an object `{ value, confidence, source }`. Confidence is `clear`, `doubtful` or `missing`. Source is `label`, `barcode`, `catalogue` or `suggested`.
- `barcode`: the decoded code or null, with whether its checksum is valid.
- `candidates`: up to three matches, each with a reference product or formulation id, a score, and the reasons (which fields matched).
- `warnings`: strength mismatch, product withdrawn, conflict between barcode and label text, low image quality.
- `timings`: milliseconds for each stage (for the evaluation and the logs).

The existing draft type (`LabelOcrResult`) gains only optional fields, so old consumers ignore them.

## 6. Steps

### S0. Baseline and test set

**Goal:** know today’s speed and accuracy before changing anything.

**Tasks**

1. Write a collection guide for pharmacies (consent wording, what to photograph, no customers, no receipts in frame) and agree the tag list: blur, glare, curved bottle, foil strip, tiny print, low light, several products, barcode visible or not.
2. Build the test set outside the repository, at least 300 photos with at least 15 per tag, and write a manifest file (id, tags, ground truth for every field).
3. Write a scoring script that runs a given scanner version over the set and reports, per field: exact match, normalised match, and for barcodes whether the code was read; plus stage timings and model cost per scan.
4. Run it against the current label flow (`/ocr/receipt/parse` with `LABEL_OCR`) and write the baseline into the decisions file.
5. Verify the Section 3 findings against the code and note any difference.

**Done means:** one command reproduces the baseline numbers; the set meets the coverage rule; the contract in Section 5 is reviewed and agreed; no application code has changed.

### S1. Single pass, capture quality and barcode pick-up

**Goal:** faster and more reliable capture, without the catalogue.

**S1a. Deterministic parsers** (backend, `label-parsers.ts`, pure functions)

1. Dates: day-month-year, month-year, “EXP”, “Exp. Date”, “Mfg”, “Use before”, month names and numbers, two and four digit years. Return a date and a confidence, and never guess a day when only month and year are printed.
2. Batch: “Batch”, “B.No”, “Lot”, “LOT” followed by the code. Reject codes that are clearly dates or the barcode digits.
3. Strength: “500mg”, “500 mg”, “0.5 g”, “125mg/5ml”, percentages, international units, combinations.
4. Pack count: “30 tablets”, “10’s”, “Pack of 30”, “100 ml”.
5. Test with at least 100 real strings taken from the S0 ground truth.

**S1b. Barcode pick-up on the photo** (frontend)

1. Add a small decoder helper (`lib/barcode-decode.ts`) that takes a canvas or image and returns `{ code, format, checksumValid }` or null. Reuse the format list and `hasValidGtinChecksum` from `lib/barcode.ts` and the same two engines (native detector where available, ZXing otherwise). **Do not refactor `BarcodeScannerSheet` or change `lib/barcode.ts` behaviour.** Import from it only.
2. Run the helper on the captured still and on the sharpest frames of the burst. Decoding a still is a single short call, not a live loop. Do not run continuous detection on the label camera in this step. It can be an experiment later, judged on battery and heat on low-end phones.
3. Send any decoded code with the upload and, in parallel, call the existing barcode lookup so a product card can appear before the vision result returns.
4. If the checksum is invalid, treat the code as doubtful and say so. A readable code never overrides strong contradicting label text silently (see S3).

**S1c. Capture quality** (shared `ScanCaptureSheet`, opt-in props only, so receipts are unchanged)

1. Sample preview frames on a small canvas and compute sharpness and brightness cheaply. Calibrate thresholds on the S0 set, not by guesswork.
2. Offer auto-capture when sharp, plain hints (“too dark”, “move closer”, “glare”) and the torch where the browser supports it.
3. Take a short burst, keep the sharpest one or two frames, and resize to about 1,280 pixels on the long side.

**S1d. One structured vision call** (backend, new `LabelScanService`, leaving `OcrService` untouched)

1. Call the vision model through the existing gateway with a strict JSON schema for the fields in Section 5, instead of transcribing and then parsing with a second AI call.
2. Run the database and context fetches while the vision call is in flight, as the current controller already does.
3. Post-process with the S1a parsers, which decide dates and batch, not the model.
4. On timeout, error or empty output, fall back to the current path so the user is never blocked.
5. Log stage timings and cost, never image bytes.

**Done means**

- Flag off: behaviour identical, proved by the unchanged existing tests and a new flag-off test.
- On the S0 set, accuracy for name, batch and expiry is no worse than baseline, and median shutter-to-fields time is at least 30% faster.
- Photos with a readable barcode return the decoded code, and the product card appears before the vision step finishes.
- Blurry and dark frames are rejected on the phone with a useful hint and no upload.
- `BarcodeScannerSheet` and its spec are untouched.

### S2. Catalogue matching (after the catalogue track)

**Goal:** turn extracted fields into ranked catalogue candidates.

1. Build `LabelMatchService`. Normalise the extracted text, then correct hazy ingredient words by snapping to the closed ingredient vocabulary (keep it in memory, refreshed when the catalogue changes) using edit distance with a sensible cutoff, and snap strengths to values that exist for that ingredient.
2. Score each candidate on ingredient, strength, form, brand and pack separately. Start with weights of 40, 25, 15, 15 and 5, and tune them on the S0 set. Keep the reasons for the UI.
3. Match to formulations first and brands second, so a smudged brand still yields the right formulation with a short brand list.
4. Apply the strength rule: if the photo’s strength differs from the candidate’s, attach a `strengthMismatch` warning and never swap the value.
5. If a barcode resolves to a product, compare it with the text match. If they agree, raise confidence. If they disagree on ingredient or strength, return a `barcodeLabelConflict` warning and both candidates.
6. Server-side work in this step (excluding the vision call) should stay under about 150 ms. Measure it.

**Done means:** on the hazy part of the test set the correct formulation is in the top three at least as often as the target agreed in S0; every strength disagreement produces a warning; a barcode and label conflict never resolves silently; no match returns a clean empty list.

### S3. Result screen and add flow

1. New `LabelResultSheet`, shown only with the flag on. Best match with name, strength, form, pack, manufacturer and registration status, two alternatives beneath, and “None of these, add manually”.
2. Each field carries a chip: Read from label, Matched to catalogue, From barcode, or Suggested. Doubtful fields are highlighted.
3. Strength mismatch and barcode conflict open a plain confirmation that requires an explicit choice.
4. Pack options come from the pack hints and the user picks the one in hand. Batch and expiry are prefilled and editable.
5. Hand the draft to the existing add sheet through the current draft mechanism (extended with optional fields). When the stock upgrade receiving flow exists, hand off to that instead, so lot, expiry and cost are captured once.
6. Show a clear warning before adding a suspended or withdrawn product.

**Done means:** from opening the camera to an added, correct item with batch and expiry takes under 30 seconds in a timed demo on a mid-range Android phone; every field is editable; nothing saves without a tap; works in every theme; screen reader labels on chips and warnings.

### S4. Learning loop and review queue

1. Record, without images by default, the extracted text, the candidate chosen, and fields the user edited. Include organisation id for de-duplication only.
2. Promote an alias (this wording maps to that product) only after the same correction from at least three organisations and reviewer approval.
3. Unknown products go to the reviewer queue with extracted text. They never appear as verified automatically.
4. Barcode links follow the confirmation threshold from the catalogue framework. Conflicts are held for review.
5. If photos are kept for review at all, make that opt-in per scan with a short retention period, decided in the decisions file.

**Done means:** a reviewed correction improves the next identical scan; unknown products reach the queue and never appear as verified; conflicting barcodes are held; retention is enforced by a job with a test.

### S5. Evaluation and pilot

1. Re-run the S0 scoring after each change and keep a results table in the repository.
2. Compare model tiers (fast first, stronger on low confidence) on accuracy, speed and cost. Pin the chosen model group.
3. Pilot with three to five pharmacies against the baseline and against manual entry.

**Done means:** a written report with before and after numbers, cost per scan, correction rate and user feedback, and a go or no-go agreed with the owner.

### S6. Release

1. Staged rollout by organisation: internal first, then a few pharmacies, then percentages.
2. Automatic fall back to the old path if the new one errors or exceeds its time limit, with a counter.
3. Monitoring for speed, failure rate, correction rate and cost, with alerts.
4. Runbook, including how to switch the flag off per organisation.

**Done means:** two weeks live with rates inside the agreed limits and one tested fall back.

## 7. Acceptance scenarios

| Scenario | Expected |
| --- | --- |
| Label photo with a readable barcode | Barcode read, product card appears first, label fields fill in after |
| Same photo, flag off | Exactly today’s behaviour |
| Barcode says one medicine, label text says another | Conflict warning with both shown, nothing saved automatically |
| Brand smudged, “Paracetamol 500mg tablets” readable | Correct formulation with a short brand list |
| Photo strength 250 mg, catalogue 500 mg | Red mismatch, explicit choice required |
| Photo too dark | Hint on the phone, no upload |
| Vision service times out | Falls back to the old path, user not blocked |
| Dedicated barcode scanner | Unchanged |

## 8. Risks to watch

- **Regression in shared components.** `ScanCaptureSheet` serves receipts too. Add capture features as opt-in props and test receipts still work.
- **Phone heat and battery** from image analysis on low-end devices. Measure before adding anything continuous.
- **Over-trusting a match.** Keep the strength rule, the conflict rule and the confirmation tap.
- **Test set bias** from one shop or phone. Collect from several pharmacies and devices.
- **Privacy.** Keep images out of logs and the repository, and keep retention short.

## 9. Decisions needed

1. Who collects and labels the S0 photo set, and how consent is recorded.
2. Accuracy and speed targets for release, set after the S0 baseline.
3. Whether photos are ever kept for review, and for how long.
4. Whether to try live barcode detection on the label camera later, after S1 measurements.
