# HisaFlow Tax Features — Agent Prompt

**Read first, in this order:**
1. `hisaflow-agent-ground-rules.md` (Part 1). Every rule applies: required reading, non-regression discipline, lint/type-check/CI gates, tooling, Definition of Done, backend-before-frontend ordering (draft frontend prompts early).
2. `hisaflow-tax-system.md`: the existing tax design (including its floor/depth split and its naming-collision warnings) and the current tax output feature. **This prompt extends that work. It must not duplicate it or rename anything in it.** If anything here conflicts with that document or with code already shipped, stop and flag the conflict instead of choosing silently.
3. `hisaflow-data-integrity-brief.md`: all tax numbers shown to users follow its rules (server-side aggregation, one definition per metric, no client-side recomputation).

**Authoring note:** this prompt was written without reading the repo. Statements about current code are assumptions to verify.

---

## 1. Goal

1. HisaFlow works out the correct tax treatment (category and rate) for each good or service, per vertical, from a **verified, versioned, source-cited tax catalogue**, never from rates typed into code or invented by a model.
2. Every sale and invoice line stores the tax category and rate that applied **at the time it was issued**, so later rate changes never alter history.
3. For businesses that issue their KRA invoices manually through **eTIMS Lite**, HisaFlow produces output that is quick and safe to copy into Lite: field by field, in Lite's order, in the exact formats Lite accepts, with a way to record the KRA invoice number back.

### Hard facts that shape the design

- **Rates change and differ by item.** KRA's VAT guidance describes a 16% general rate, a 0% zero-rate for supplies listed in the VAT Act's Second Schedule, and exempt supplies listed in the First Schedule (with 8% historically applying to petroleum products). Treat these as the starting point to *verify against current law*, not as constants. Finance Acts change rules, and the catalogue must handle that.
- **eTIMS uses its own tax-type codes.** Two third-party sources I found **disagree** about which letter (A–E) means which rate. **Do not hard-code any mapping from those sources.** Use KRA's *OSCU Specification Document*, section "4.1 Tax Type" (`https://www.kra.go.ke/images/publications/OSCU_Specification_Document_v2.0.pdf`) as the authority, and confirm in the KRA sandbox when it becomes available.
- **eTIMS Lite is a manual tool.** It has no import or API for outside systems. It is for non-VAT-registered taxpayers who are not using other eTIMS software. HisaFlow cannot push data into it, so the output must be copy-friendly.
- **Items in eTIMS carry more than a rate.** Item registration uses a KRA **item classification code** (UNSPSC-based), packaging and quantity units, and origin country. The product master must be able to hold these for later integration.
- **Non-VAT businesses do not charge VAT.** The organisation's tax regime must drive what the system calculates and displays.

---

## 2. Principles (non-negotiable)

1. **No hard-coded rates anywhere** in application code, tests excepted (fixtures). Rates live in the catalogue.
2. **Every rate row cites its source** (legal reference and URL) and has an effective-from date. A row is not used for real invoices until a human marks it **verified**.
3. **Resolution is deterministic and explainable.** For any line, the system can say which rule produced its rate and why.
4. **Models and fuzzy search may *suggest* a classification. They never decide one.** A suggestion must map to an existing catalogue entry and be confirmed by the user, and low-confidence matches are flagged "needs review".
5. **History is immutable.** Issued lines keep a snapshot of category, rate, taxable amount and tax amount.
6. **Do not guess.** Unknown or unclassified items are marked `needs review`. They are never silently defaulted to a rate.
7. **The UI never recomputes tax.** It displays what the server calculated.
8. **Not tax advice.** The UI says rates are configured from published KRA sources and should be confirmed with KRA or a tax professional.

---

## 3. Phase 0 — Discovery (no behaviour changes)

Deliver `docs/tax-features-discovery.md`:
1. What exists today: tax output feature, tax-related columns and tables, how tax is computed on sales/invoices, which verticals use it, and where rates currently come from (including any hard-coded values or defaults, with file paths).
2. The product/service/room/plan master data model per vertical: fields available, categories, how items are named.
3. How invoices, lines, refunds/credit notes and the existing tax output are stored and produced.
4. The existing `Invoice` touch points in `hisaflow-tax-system.md` and `hisaflow-paywall.md`, and every naming collision to avoid.
5. A **research appendix** (Phase C below feeds from it): a cited list of the tax treatment for the main goods and services in each vertical (see section 6). Each entry has a source URL, a date checked, and a confidence note.

**Done when:** the document exists, was reviewed, and no code changed.

---

## 4. Backend

All schema changes are additive and nullable. No change may break existing `Invoice`, `InventoryTransaction`, `Organization` or `Subscriber` data (ground rule 1.2).

### 4.1 Organisation tax profile
Fields (extend the existing structure if one exists): `taxRegime` (VAT_REGISTERED, TOT, NON_VAT or equivalent, final values from Phase 0 and the owner), `kraPin` (validated format, never logged), `branchId` where relevant, `etimsMode` (NONE, LITE, INTEGRATED reserved for later), `pricesIncludeTax` default, `defaultTaxCategoryId`.
Rules: a non-VAT regime means no VAT is added to lines, and the tax summary reflects that. An organisation with `etimsMode = LITE` and `taxRegime = VAT_REGISTERED` shows a warning (Lite is intended for non-VAT taxpayers), without blocking.

### 4.2 Tax catalogue (new tables)
- **`TaxCategory`**: `code`, `name`, `kind` (STANDARD, ZERO_RATED, EXEMPT, NON_VAT, LEVY, EXCISE, OTHER), `rate` (exact decimal), `legalReference`, `sourceUrl`, `effectiveFrom`, `effectiveTo`, `status` (draft, verified, retired), `verifiedBy`, `verifiedAt`, `notes`. Never edited in place after verification; changes create a new effective-dated row.
- **`EtimsTaxTypeMap`**: maps a `TaxCategory` to the KRA eTIMS tax type code. Seeded from the OSCU specification only.
- **`ItemClassification`**: the KRA item classification list (UNSPSC-based) with code and name, searchable by name. Seed it from KRA's published data when obtainable. Otherwise leave the table and loader ready and record the gap.
- **`TaxRule`**: rule rows that choose a category: scope (vertical, item category, optional keyword), target `TaxCategory`, precedence, effective dates, `status`.

### 4.3 Product/service master (additive fields)
`taxCategoryId` (override, nullable), `taxSource` (explicit, inherited, suggested, needsReview), and the eTIMS item fields for later integration: `itemClassificationCode`, `packagingUnitCode`, `quantityUnitCode`, `originCountry`, `productType`. Equivalent fields for rooms, plans and other billable things per vertical.

### 4.4 Resolution service
`resolveTax(orgId, line, date)` returns `{ category, rate, source, needsReview, reasonText }` with this precedence: product override → item-category rule → vertical default rule → organisation default. It respects effective dates and the organisation's regime. Computation rules (to be confirmed against KRA's spec examples in the OSCU document): exact decimal arithmetic, a documented rounding policy (per line or per invoice), tax-inclusive and tax-exclusive pricing, discounts. Add unit tests that reproduce the worked examples in KRA's documents.

### 4.5 Classification suggestions
For a new or unclassified item, return ranked suggestions from `ItemClassification` and existing rules using name search (and optionally a model for ranking), each tied to a catalogue entry and with a confidence value. Nothing is auto-applied below the configured confidence. Applying any suggestion records who confirmed it. Suggestions never invent a rate.

### 4.6 Snapshots on invoices and sales
Additive nullable columns on invoice/sale lines: tax category code, rate, taxable amount, tax amount, and the rule used. Existing records keep nulls and are shown as "not classified" and **never back-filled with guessed rates**. Add an optional back-fill tool that proposes classifications for review.

### 4.7 Rate maintenance (the "fetch the actual rate" part)
Be explicit with the owner that there is no public KRA API that returns the rate for an arbitrary item. Real sources are:
1. **KRA published law and guidance**, entered into the catalogue by a person with a cited source and then verified.
2. **KRA's eTIMS code lists and item classification list**, available through the OSCU API once HisaFlow is integrated (sync job, reserved for later).

Build: an admin-only workflow to add, verify and retire rate rows with an audit trail; a "last verified" date shown on every row; a scheduled reminder to staff to review the catalogue (for example after each Finance Act and quarterly); and a health view listing rows that are unverified, expired, or about to change. **Do not scrape KRA pages automatically.**

### 4.8 Tax summaries
Reuse the existing tax output feature. Add a breakdown by category and by period, computed on the server from the line snapshots, following the data-integrity brief: totals equal the sum of buckets, timezone-correct day boundaries, honest empty states, and reconciliation tests.

### 4.9 eTIMS Lite export endpoint
`GET /tax/etims-lite/sales/:saleId` and a range version that lists pending sales. It returns a structured payload built from the stored snapshot (never recomputed), shaped for copying into Lite:
- Field order and labels follow the actual eTIMS Lite flows. **Read KRA's guides before building:** the eTIMS Lite USSD user guide (`https://www.kra.go.ke/images/publications/eTIMS-Lite-Useguide---USSD.pdf`), the USSD guide for `*222*5#`, the eTIMS mobile app user guide, and the eCitizen web guide. List each field Lite asks for, in order, with its allowed format (length limits, allowed characters, number and date formats). Put that list in `docs/etims-lite-field-map.md`. **Recommend that a person runs one real sale through Lite and shares screenshots to confirm the field order.**
- Formatting rules for pasted values: plain numbers with a decimal point, no thousands separators, no currency symbols; sanitise text to the characters Lite accepts; enforce length limits; and show the amounts exactly as the invoice's snapshot states them.
- Provide three renderings from the same data: structured fields for copy buttons, a plain-text block, and a CSV. The CSV is for reference and records only. State clearly in the UI that **Lite cannot import it**.
- Track status per sale: `PENDING_KRA`, `ISSUED_KRA`. Record `kraInvoiceNo` (accept the number format shown in KRA's guides, validate leniently, and keep the original text) and `kraCreditNoteNo` for refunds, with who recorded it and when. Allow correction with an audit trail.
- Only organisations with `etimsMode = LITE` get these endpoints and screens.

### 4.10 Security and audit
Role checks on every endpoint (catalogue editing is staff-only; organisation tax profile changes need an admin role). Audit logging for catalogue edits, verification, classification confirmations, profile changes, and issued-status edits, following the existing `AdminAuditLog` pattern. PINs and communication keys never appear in logs or traces.

---

## 5. Frontend

All numbers shown are server-provided. No tax is calculated in the browser.

### 5.1 Organisation tax settings
Plain-language screen: tax regime, KRA PIN (format validation, masked display), eTIMS mode, and price-includes-tax default. Short help text for each choice, and the warning for VAT-registered organisations using Lite.

### 5.2 Product, service, room and plan forms
- A tax category selector pre-filled by the resolution service, with a "Why this rate?" panel showing the rule, source, effective date and verified status.
- An item classification search with suggestions and confidence, and a confirm step.
- Badges: `Needs review`, `Unclassified`, `Rate changing on <date>`.
- A bulk screen to classify unclassified items (filter, select, apply a category, review).

### 5.3 Sale and invoice screens
Each line shows its tax category; totals show net, tax and gross exactly as the server returns them. The tax-inclusive or exclusive setting is clear. Unclassified lines are visibly flagged, and the user is guided to fix them before issuing where the organisation's regime requires it.

### 5.4 Tax reports
Extend the existing tax output with the by-category breakdown and period toggles. Selecting a period re-queries the server, shows the exact resolved date range, and never shows data from another range.

### 5.5 eTIMS Lite helper (mobile-first)
For organisations in LITE mode, each sale gets a **Prepare for eTIMS Lite** panel:
1. A step list in the same order as Lite's screens, each value with its own large copy button, and a **Copy all as text** button.
2. A USSD view: big text, numbers only, one step per screen, easy to read while dialling.
3. A link to open eCitizen (`https://ecitizen.kra.go.ke`) in a new tab, and a `*222#` dial link written with the `#` encoded for `tel:` links. This may not work on every device, so always show the plain code as a fallback.
4. A **Mark as issued** field for the KRA invoice number (and credit note number for refunds), and a **Pending KRA invoices** list with filters and a day-end view.
5. Works offline for already-loaded sales (PWA), uses the Clipboard API with a fallback, and has accessible tap targets and English/Swahili text.
6. A clear note that the data cannot be uploaded to Lite and must be copied.

### 5.6 Staff tax catalogue screen
Staff-only view to browse, add, verify and retire rate rows, view sources and the audit trail, and see the health list from 4.7.

---

## 6. Vertical tax coverage (research task, not assumptions)

For each vertical, produce `docs/tax-rules-by-vertical.md` listing the goods and services the vertical sells and the tax treatment of each, with a **source URL, date checked, and a confidence note**. Seed the catalogue rows as `draft` until a person verifies them.

| Vertical | Items to research and classify (starting list) |
|---|---|
| Retail / inventory | General goods; items commonly treated as zero-rated or exempt under the VAT Act schedules; fuel and petroleum if sold; packaging and delivery charges |
| Guest house | Accommodation; food and beverages; laundry and other services; check whether any tourism-related levy applies and how it appears on an invoice |
| ISP | Internet and data services; installation and equipment sales; check whether any excise duty applies to the service and how it is shown |

Anything uncertain is recorded as such, with the question for the owner, not given a best guess.

---

## 7. Testing and verification

- Resolution tests: precedence, effective dates, regime handling (non-VAT gets no VAT), inclusive/exclusive pricing, discounts, rounding. Use the worked examples in KRA's documents wherever they exist.
- Snapshot tests: change a rate and confirm earlier invoices are unchanged.
- Migration tests: existing records still load, nulls display as "not classified", and no back-fill guesses.
- Reconciliation tests (per the data-integrity brief): invoice lines sum to invoice totals, which sum to the tax report totals, for fixture organisations across timeframe presets, including the zero-sales case.
- Export tests: numbers have no separators or symbols, text is sanitised and length-limited, the field order matches `docs/etims-lite-field-map.md`, and the three renderings agree.
- Permission tests: only staff edit the catalogue, only LITE organisations see the Lite screens, and no cross-organisation access.
- Run the ground-rules gates (existing tests before and after, lint, type-check, CI) at every phase.

---

## 8. Phases and tracker

| Phase | Scope | Done when | Status |
|---|---|---|---|
| 0 | Discovery and research appendix | Doc reviewed, no code changes | ☑ Done — `docs/tax-features-discovery.md` delivered, conflicts flagged, owner decisions recorded (§10) |
| A | Organisation tax profile; catalogue tables; EtimsTaxTypeMap seeded from the OSCU spec | Schema merged additively, catalogue editable by staff, mappings cited | ☑ Done — `TaxCatalogueService`/`Controller` (`TaxRule` CRUD, `EtimsTaxTypeMap` OSCU draft seed, `ItemClassification` loader, health view) verified |
| B | Resolution service; product master fields; suggestions | Unit tests pass for precedence, dates, regime, rounding | ☑ Done — Master tax fields added across `Product`, `InventoryItem`, `Room`, `ServicePlan`, `FeeStructure`; `TaxResolutionService`, `TaxClassificationService`, and `TaxPublicCatalogueController` implemented & tested |
| C | Line snapshots; tax summaries by category; data-integrity reconciliation | Reconciliation tests pass; history immutable | ☑ Done — `TransactionsService` & `TableOrdersService` write line snapshots; `TaxReportService` computes EAT bounds, `byCategory`, `estimatedTot`, and VAT export blocker |
| D | Frontend: settings, forms, sale screens, reports | Numbers match the server for every preset and range | ☑ Done — `/settings/tax` (`etimsMode`, `branchId`, `pricesIncludeTax`, `defaultTaxCategoryId`, Lite+VAT warning), `TaxCategoryField` in `AddItemSheet`/`EditItemSheet`, `/tax/classify`, and `/tax` report breakdowns |
| E | eTIMS Lite export + helper UI + issued tracking; field map doc | Field order verified against a real Lite run; exports pass format tests | ◐ In progress — `docs/etims-lite-field-map.md`, `EtimsLiteService`/`Controller`, unit tests, and `/tax/etims-lite` mobile helper implemented; real Lite walkthrough screenshots remain external dependency (§10) |
| F | Staff catalogue screen, reminders, health view | Unverified or expired rows are visible and block use as configured | ☑ Done — `TaxCatalogueReviewJob` (quarterly, June 15, July 1) and `apps/admin/app/tax-catalogue/page.tsx` implemented |

---

## 9. Out of scope (for now)

Submitting invoices to KRA through OSCU/VSCU (design the catalogue mapping so it can be reused later), automatic scraping of KRA pages, excise or withholding tax accounting beyond what the catalogue records, and filing returns.

## 10. Owner decisions received and remaining external dependency

- VAT and TOT are independent flags and can overlap; neither means non-VAT.
- TOT is a monthly estimate based on gross sales excluding VAT, net of credit notes, using the verified catalogue rate. It does not appear on invoice lines and HisaFlow does not file returns.
- Tax-inclusive is the default; tax-exclusive is an organization setting with per-invoice override. Round each line to two decimals, half-up, then sum rounded lines.
- A `TAX_EDITOR` edits and a different `TAX_VERIFIER` verifies each catalogue rate change. The owner is initially the only verifier. Review quarterly, with additional mid-June and 1 July checks; freshness warnings are amber at 90 days and red at 180 days, and expired rows are flagged.
- A VAT summary export is blocked until every line in its period is classified. A VAT-registered sale without a default or line category requires a category selection before completion. Non-VAT/TOT organizations are warned rather than blocked for line-level VAT classification.
- Current rates and bands remain unverified until a person confirms them. A real eTIMS Lite walkthrough is still required to verify field order and formats; no implementation may claim this dependency is complete.
