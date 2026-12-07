# HisaFlow Tax Features — Phase 0 Discovery

**Date:** 2026-12-01  
**Status:** Complete (no code changes made)  
**Scope:** Phase 0 of `hisaflow-tax-features-agent-prompt.md`, cross-checked against `hisaflow-agent-ground-rules.md`, `hisaflow-tax-system.md`, `hisaflow-paywall.md`, `hisaflow-data-integrity-brief.md`, `hisaflow-open-findings.md` (F-16–F-26), and the live codebase.

---

## 1. What Exists Today (Tax Output, Tables, Calculation, Verticals, and Hard-Coded Rates)

HisaFlow already has a complete Phase A–F tax subsystem built under `hisaflow-tax-system.md`:

### 1.1 Tax Tables & Columns (`apps/backend/prisma/schema.prisma`)
- **`tax_registrations` (`TaxRegistration`)**:
  - `organizationId` (unique), `kraPin`, `integrationType` (`EtimsIntegrationType`: `VSCU | OSCU`, default `VSCU`), `status` (`EtimsRegistrationStatus`: `PIN_CAPTURED`, `PENDING_KRA_APPROVAL`, `SANDBOX_ACTIVE`, `PENDING_PRODUCTION`, `PRODUCTION_ACTIVE`, `REJECTED`, `SUSPENDED`), `environment` (`EtimsEnvironment`: `SANDBOX | PRODUCTION`), milestone timestamps (`commitmentFormAcknowledgedAt`, `submittedAt`, `kraApprovedAt`, `productionSubmittedAt`, `productionActivatedAt`), `statusNote`, `statusUpdatedAt`.
  - **Missing vs. new prompt:** No `taxRegime` (`VAT_REGISTERED` / `TOT` / `NON_VAT`), no `etimsMode` (`NONE` / `LITE` / `INTEGRATED`), no `branchId` on the model, no `pricesIncludeTax` setting, no `defaultTaxCategoryId`.
- **`invoices` (`Invoice`)**:
  - `taxTotal` (`Decimal(12, 2)`, default `0`) — documented as tax already contained in `roomTotal + consumptionTotal + adjustmentsTotal`.
- **`invoice_line_items` (`InvoiceLineItem`)**:
  - `total` (`Decimal(12, 2)` — gross tax-inclusive), `netAmount` (`Decimal(12, 2)`, default `0`), `taxAmount` (`Decimal(12, 2)`, default `0`), `taxRate` (`Decimal(5, 4)`, default `0`).
  - **Missing vs. new prompt:** No `taxCategoryCode` or `taxRuleId` / rule explanation snapshot on `InvoiceLineItem`.
- **`tax_invoice_records` (`TaxInvoiceRecord`)**:
  - One-to-one companion to `Invoice`: `status` (`PENDING | SYNCED | FAILED`), `currency`, `netAmount`, `taxAmount`, `grossAmount`, `taxRate`, VSCU local signature (`vscuReceiptNumber`, `vscuInternalData`, `vscuReceiptSignature`, `signedAt`), KRA confirmation (`kraInvoiceNumber`, `syncedAt`), `lastError`.
- **`tax_sync_queue` (`TaxSyncQueue`)**:
  - Ordered offline retry queue per `TaxInvoiceRecord` (`status`, `attempts`, `kraErrorCount`, `nextAttemptAt`, `lastAttemptAt`, `lastError`, `lastErrorClass` [`NETWORK_OFFLINE | KRA_ERROR | LOCAL_VSCU_ERROR`], `enqueuedAt`, `resolvedAt`).
- **`alerts` (`AlertType`)**:
  - `TAX_SYNC_FAILED` and `TAX_RECONCILIATION_MISMATCH` already exist.
- **Note on Prisma migration history (F-16):** `apps/backend/prisma/migrations/` is stale (last migration `2026-08-10`); tax and paywall tables are applied via `prisma db push --accept-data-loss` in `apps/backend/package.json` (`prestart`).

### 1.2 How Tax Is Computed & Which Verticals Use It
- **Single Choke Point:** `InvoiceTaxService` (`apps/backend/src/modules/tax/invoice-tax.service.ts`), enforced statically by `apps/backend/src/modules/tax/invoice-tax-enforcement.spec.ts` (fails CI if `.invoice.create` or `.invoiceLineItem.create` appears outside `invoice-tax.service.ts`).
- **Actual Callers (Only 2 of 8 verticals!):**
  1. **Guest House (`GUEST_HOUSE`):** `InvoicesService` (`apps/backend/src/modules/invoices/invoices.service.ts`) — creates booking folio `Invoice` and line items.
  2. **ISP (`ISP`):** `IspInvoicesService` (`apps/backend/src/modules/isp/invoices/isp-invoices.service.ts`) and `EquipmentService` (`apps/backend/src/modules/isp/equipment/equipment.service.ts`, only when `chargeToInvoice` is true).
- **Verticals NOT Using `InvoiceTaxService` Today (Zero Automatic Tax Calculation):**
  - **Retail (`DUKA`, `MINI_MART`), `CHEMIST`, `WHOLESALER`:** Sales write `InventoryTransaction` (`type = SALE`) via `TransactionsService.create()` (`apps/backend/src/modules/transactions/transactions.service.ts`). No `Invoice` is created.
  - **Restaurant (`RESTAURANT`):** Table sales write `TableOrder` + `TableOrderItem` via `TableOrdersService` (`apps/backend/src/modules/table-orders/table-orders.service.ts`), and counter sales write `InventoryTransaction`. Neither creates an `Invoice`.
  - **School (`SCHOOL`):** Term fee invoices write `FeeInvoice` + `FeeLineItem` via `SchoolFeesService` (`apps/backend/src/modules/school-fees/school-fees.service.ts`), bypassing `InvoiceTaxService` (documented in F-20).

### 1.3 Hard-Coded Rates & Defaults (Exact File Paths)
1. **`apps/backend/src/modules/tax/tax-calculator.ts` (line 8):**
   - `export const KENYA_STANDARD_VAT_RATE = 0.16;` — hard-coded 16% VAT.
   - `calculateInclusiveTax(grossAmount, rate)` extracts tax inclusively (`net = round2(gross / (1 + rate))`, `tax = gross - net`). No tax-exclusive mode exists.
2. **`apps/backend/src/modules/tax/invoice-tax.service.ts` (lines 144–166):**
   - `isTaxRegistered()` checks **only** whether a `taxRegistration` row exists (`findUnique`), regardless of `status` (even `PIN_CAPTURED` or `REJECTED`) and with **no** `taxRegime` check. Any row in `tax_registrations` causes `resolveRate()` to return `0.16` on every invoice and line item.
3. **`apps/backend/src/modules/tax/vscu/vscu.client.ts` (line 116):**
   - `taxTyCd: item.taxRate > 0 ? 'B' : 'A'` — hard-coded guess mapping any `> 0` rate to `'B'` and `0` to `'A'` (which conflates Exempt `A`, Zero-rated `C`, and Non-VAT `D`, and ignores `E`).
4. **`apps/backend/src/modules/tax/tax-sync.service.ts` (line 450) & `apps/backend/src/config/configuration.ts` (line 33):**
   - `branchId` defaults to `'00'` (`ETIMS_BRANCH_ID`), hardcoded at deployment level rather than per-org/per-branch.
5. **`apps/backend/src/modules/tax/tax-period.ts` (line 10):**
   - `VAT_FILING_DEADLINE_DAY = 20` (20th of the following month).
   - Note: `resolvePeriod()` in `tax-period.ts` and `tax-report.service.ts` builds month boundaries in **UTC** (`Date.UTC(...)`), whereas `docs/metrics-dictionary.md` mandates `Africa/Nairobi` (`UTC+03:00`).

### 1.4 Existing Tax Output & Reporting Surface
- **Backend Endpoints (`apps/backend/src/modules/tax/`):**
  - `GET/PUT /tax/registration`, `POST /tax/registration/submit`, `POST /tax/registration/kra-outcome` (`tax-registration.controller.ts`)
  - `GET /tax/sync-status` (`tax-sync.controller.ts`)
  - `GET /tax/report?from=&to=` (`tax-report.controller.ts`) — read-only period summary (`filed`, `pending`, `failed`, `taxableAmount`, `taxAmount`, `grossAmount`, `pendingTaxAmount`) + per-invoice `TaxInvoiceRecord` list; excludes `VOIDED` invoices.
  - `GET /tax/reconciliation?from=&to=` (`tax-reconciliation.controller.ts`, Team-gated via `@RequiresFeatures(TierFeature.TaxReconciliation)`)
  - `GET /tax/aggregate?from=&to=` (`tax-aggregation.controller.ts`, Growth-gated via `@RequiresFeatures(TierFeature.MultiLocation)`, groups by `Invoice.subscriber.router.label` with `'Main location'` fallback).
- **Assistant Tool:** `get_tax_summary` in `apps/backend/src/modules/assistant/tools/assistant-tools.service.ts` (lines 1279–1360) reads `TaxRegistration` + `TaxInvoiceRecord`.
- **CSV Export:** `DataExportService.tax()` in `apps/backend/src/modules/data-export/data-export.service.ts` (`GET /exports/tax`) exports `TaxInvoiceRecord` rows.
- **Frontend Surfaces:**
  - `/settings/tax` (`apps/frontend/app/(dashboard)/settings/tax/page.tsx`) — KRA PIN, `VSCU | OSCU`, Commitment Form ack, KRA outcome recording.
  - `/tax` (`apps/frontend/app/(dashboard)/tax/page.tsx`) — strictly read-only summary + invoice status list (enforced by `apps/frontend/lib/tax-report.test.ts` which fails if forms/inputs/mutations appear).
  - `/tax/reconciliation` (`apps/frontend/app/(dashboard)/tax/reconciliation/page.tsx`) — Team-gated anomaly list.
  - `/tax/aggregate` (`apps/frontend/app/(dashboard)/tax/aggregate/page.tsx`) — Growth-gated multi-location summary.

---

## 2. Master Data Model per Vertical

All 8 onboarding `businessType` values (`apps/frontend/app/onboarding/page.tsx`): `DUKA`, `MINI_MART`, `CHEMIST`, `RESTAURANT`, `SCHOOL`, `WHOLESALER`, `ISP`, `GUEST_HOUSE` (plus `HOTEL` / `LODGE` aliases in sidebar layout).

| Vertical | Master Model(s) (`schema.prisma`) | Available Fields | Category / Grouping | Naming Convention (`inventoryDisplayName`) |
|---|---|---|---|---|
| **DUKA / MINI_MART / WHOLESALER** | `Product`, `InventoryItem`, `PackagingUnit`, `TieredPriceRule` | `Product`: `name`, `category`, `description`. `InventoryItem`: `name`, `category`, `unit`, `measureValue`, `measureUnit`, `quantity`, `reorderThreshold`, `costPrice`, `sellingPrice`, `barcode`, `status`, `isActive`. | Free-text nullable `category` on both `Product` and `InventoryItem`. | `${product.name} (${variant.name})` or `${product.name}` when variant name is `'Default'` or equals `product.name` (`inventory-display-name.ts`). |
| **CHEMIST** | `Product`, `InventoryItem`, `StockBatch`, `PackagingUnit` | Same as Retail + `expiryDate`, `batchNumber`, `serialNumber`, FIFO `StockBatch`. | Free-text nullable `category`. | Same via `inventoryDisplayName`. |
| **RESTAURANT** | `Product`, `InventoryItem`, `RecipeIngredient` | Same as Retail + `isComposite` boolean + `recipeLines` (`ingredientId`, `quantityUsed`). | Free-text nullable `category`. | Same via `inventoryDisplayName`. |
| **GUEST_HOUSE** (and `HOTEL`/`LODGE`) | `Room` (+ `InventoryItem` for bar/minibar consumptions) | `Room`: `name`, `type` (`"Single" \| "Double" \| "Suite" \| custom`), `baseRate`, `status`, `isActive`, `notes`. | `Room.type` string; no tax category field. | Room `name` + `type`; consumptions use `InventoryItem` name. |
| **ISP** | `ServicePlan` (+ `InventoryItem` for router/CPE equipment) | `ServicePlan`: `name`, `description`, `price`, `billingCycle` (`MONTHLY \| QUARTERLY \| ANNUALLY`), `connectionType` (`PPPOE \| HOTSPOT \| STATIC_IP`), `speedMbps`, `isActive`. | `connectionType` / `billingCycle`; no tax category field. | Plan `name` + `billingCycle` on invoice line (`"${plan.name} - ${plan.billingCycle} Subscription"`). |
| **SCHOOL** | `FeeStructure`, `AcademicTerm`, `SchoolClass` | `FeeStructure`: `name` (e.g. `"Tuition Fee"`, `"Activity Fee"`), `amount`, `isOptional`, `termId`, `classId`. | `FeeStructure.name` / class; no tax category field. | `FeeStructure.name` copied to `FeeLineItem.description`. |

**Cross-org shared catalog:** `ProductCatalogEntry` (`barcode`, `name`, `brand`, `category`, `unit`, `source`) stores anonymous shared barcode metadata, without tax fields.

---

## 3. How Invoices, Lines, Refunds/Credit Notes, and Tax Outputs Are Stored & Produced

| Flow | Storage Models | Creation Path | Tax Snapshot Today | Refunds / Credit Notes / Voids |
|---|---|---|---|---|
| **Guest House Folio** | `Invoice`, `InvoiceLineItem`, `Payment` | `InvoicesService.getDraftForBooking()` -> `InvoiceTaxService.createInvoice()`; `addLineItem()` -> `InvoiceTaxService.createLineItem()`. Note: `BookingsService.addConsumption()` writes `InventoryTransaction` only without pricing into `Invoice` (F-36). | `Invoice.taxTotal`, `InvoiceLineItem.netAmount/taxAmount/taxRate`, `TaxInvoiceRecord` + `TaxSyncQueue`. | `InvoicesService.void()` sets `status = VOIDED`. `TaxReportService` excludes `VOIDED` invoices (`F-23`: no credit-note model or KRA credit-note call). |
| **ISP Billing & Equipment** | `Invoice`, `InvoiceLineItem`, `Payment` | `IspInvoicesService.generateForSubscriber()`, `addLineItem()`, `IspBillingCycleJob` (cron), `EquipmentService.issue(chargeToInvoice=true)` -> `InvoiceTaxService`. | Same as Guest House. | `VOIDED` status supported on `Invoice`; no credit-note flow. |
| **Retail / Chemist / Wholesale Counter & Credit Sales** | `InventoryTransaction` (+ `CreditRecord` if `isCredit`) | `TransactionsService.create()` (`POST /transactions`) and Assistant `record_sale` tool. | **None.** No `Invoice`, no `taxRate`, no `taxAmount`, no `TaxInvoiceRecord`. Selling price is not even stored on `InventoryTransaction` except in `metadata.appliedTierPrice` or composite `metadata.unitPrice/amountTotal`. | `TransactionType.RETURN` exists in Prisma enum and `assistant-tools.service.ts`, but `TransactionsService.create()` treats anything non-`SALE`/`WASTAGE` as stock addition (`+qty`) with no financial refund or credit note record. |
| **Restaurant Table & Counter Orders** | `TableOrder`, `TableOrderItem`, `InventoryTransaction` | `TableOrdersService.create()`, `addItem()`, `closeOrder()` (marks `PAID`, deducts stock). | **None.** | `TableOrdersService.voidOrder()` marks `OPEN` orders `VOIDED`; no post-payment refund or credit note. |
| **School Fees** | `FeeInvoice`, `FeeLineItem`, `FeePayment` | `SchoolFeesService.generateForTerm()`, `addAdjustment()`, `issueInvoice()`. | **None** (F-20). | `voidInvoice()` marks `VOIDED`; `addAdjustment(..., isWaived: true)` records waivers. |

---

## 4. `Invoice` Touch Points (`hisaflow-tax-system.md` & `hisaflow-paywall.md`) and Naming Collisions

### 4.1 `Invoice` Touch Points
- **In `hisaflow-tax-system.md`:**
  - `Invoice` is the single transactional anchor for tax calculation (`InvoiceTaxService`), local VSCU signing (`TaxInvoiceRecord`), offline queue (`TaxSyncQueue`), reporting (`TaxReportService`), Team-tier reconciliation (`TaxReconciliationService`), and Growth-tier multi-branch aggregation (`TaxAggregationService`).
  - `hisaflow-paywall.md` §1A puts tax calculation, filing, and period summary in the **Solo floor** (never paywalled), while **Reconciliation & Anomaly Detection** is **Team depth** (`TierFeature.TaxReconciliation`) and **Multi-Branch Aggregation** is **Growth** (`TierFeature.MultiLocation`).
- **In `hisaflow-paywall.md`:**
  - `Invoice` is NOT used for HisaFlow's own SaaS billing (`HisaflowPlan`, `Subscription`, `PaymentAttempt`, `WebhookEvent` handle SaaS billing; Paystack Transactions API supplies SaaS receipts).

### 4.2 Naming Collisions to Avoid
1. **`ServicePlan` (ISP customer internet plan) vs. `HisaflowPlan` (SaaS subscription tier):** Never use bare `Plan` or `planId` ambiguously.
2. **`Invoice` (Guest House / ISP customer invoice) vs. `FeeInvoice` (School student fee invoice) vs. `TaxInvoiceRecord` (companion eTIMS filing record):** Never create a parallel `TaxInvoice` model; `TaxInvoiceRecord` is the companion to `Invoice`.
3. **`Product.category` / `InventoryItem.category` (user's free-text product category, e.g., `"Beverages"`) vs. `TaxCategory` (catalogue tax treatment, e.g., `"VAT_STANDARD_16"`):** Keep field names explicit (`taxCategoryId` vs. `category`).
4. **`TieredPriceRule` (Wholesale bulk pricing rules) vs. `TaxRule` (tax category resolution rules):** Keep `TaxRule` clearly distinct from pricing rules.
5. **`BusinessTransaction` category `'TAX'` (operating expense/tax remittance ledger entry in Finance):** Distinct from transactional VAT/tax calculation.

---

## 5. Research Appendix — Tax Treatment by Vertical & eTIMS Technical Rules

*Date checked: 2026-12-01. Per `hisaflow-tax-features-agent-prompt.md` Section 2 & Section 6, no rate or classification from this appendix is hard-coded or auto-verified; every catalogue row starts as `draft` until verified by a human against primary KRA legislation.*

### 5.1 KRA eTIMS Tax Type Codes (`taxTyCd`) — OSCU/VSCU Section 4.1
- **Source:** KRA *OSCU Specification Document v2.0* (`https://www.kra.go.ke/images/publications/OSCU_Specification_Document_v2.0.pdf`, Section 4.1 Tax Type) & developer references (`developer.go.ke`, `codewithkarani.com`).
- **Codes:**
  - `A` = **Exempt** (0%) — VAT Act First Schedule
  - `B` = **Standard Rate** (16%) — General VAT rate
  - `C` = **Zero-Rated** (0%) — VAT Act Second Schedule
  - `D` = **Non-VAT** (0%) — Outside VAT scope (e.g., non-VAT-registered supplier / non-VAT item)
  - `E` = **Reduced Rate** (historically 8%, e.g., petroleum prior to Finance Act 2023)
- **Confidence:** **High** for code letters A–E, **Pending live KRA sandbox verification** (matches existing open finding F-21). Note that current `vscu.client.ts:116` (`item.taxRate > 0 ? 'B' : 'A'`) is **incorrect** for Zero-Rated (`C`) and Non-VAT (`D`).

### 5.2 eTIMS Lite Channels & Field Flows
- **Source:** KRA eTIMS Lite USSD User Guide (`https://www.kra.go.ke/images/publications/eTIMS-Lite-Useguide---USSD.pdf`) & eCitizen eTIMS Portal (`https://ecitizen.kra.go.ke`), checked 2026-12-01.
- **USSD (`*222*5#` / `*222#` -> 5 -> 4):**
  - Sales Invoice inputs in order: (1) Taxpayer PIN / Business profile, (2) Customer Name / KRA PIN / Customer Number, (3) Product or Service Name/Description, (4) Quantity, (5) Price per item -> Confirmation -> SMS invoice link.
  - Credit Note inputs: Taxpayer PIN -> Original KRA eTIMS Invoice Number (e.g., `KRASRN...`) -> Confirm.
- **eCitizen Web (`ecitizen.kra.go.ke` -> Invoicing (eTIMS)):**
  - Invoice fields: Customer Name, Billing Address, Tax Type (e.g., Non-VAT), Line Items (product/service, qty, unit cost), Payment instructions / notes -> Outputs KRA CU Invoice Number + QR code.
- **Confidence:** **Medium** — exact screen character limits, decimal rules, and field order must be confirmed via `docs/etims-lite-field-map.md` and one real walkthrough run by the owner (Prompt Section 4.9 & Section 10 #5).

### 5.3 Vertical Goods & Services Tax Research (Draft Starting Points)

| Vertical | Good / Service | Indicative Treatment (Verify Before Use) | Source & Date Checked | Confidence & Open Questions |
|---|---|---|---|---|
| **Retail / Duka / Mini-Mart / Wholesale** | General consumer goods (soap, sodas, snacks, electronics, toiletries) | Standard VAT **16%** (`B`) if VAT-registered | VAT Act 2013 (Cap 476), KRA VAT Guide (`kra.go.ke`), 2026-12-01 | **High** (for VAT-registered orgs). Non-VAT/TOT orgs charge **0% Non-VAT** (`D`). |
| **Retail** | Ordinary bread, unprocessed milk, maize/wheat flour, basic staples | **Zero-Rated (0%, `C`)** or **Exempt (0%, `A`)** under VAT Act First/Second Schedules (subject to Finance Act / Tax Laws Amendment Act updates) | KRA VAT Schedules (`kra.go.ke`), Finance Act 2023 / Tax Laws (Amendment) Act 2024, 2026-12-01 | **Low–Medium** — Parliament amended several basic-food items (bread, sugar, flour) across 2023–2025 Finance/Amendment Acts. Must be verified item-by-item in catalogue. |
| **Retail / Fuel** | Petrol, diesel, kerosene vs. LPG | Petroleum fuels moved from 8% to **16% VAT** (`B`) effective 1 Jul 2023 (Finance Act 2023); LPG **Exempt** (`A`). Excise duty also applies at upstream/import. | Finance Act 2023, KRA VAT notices (`kra.go.ke`), 2026-12-01 | **Medium–High** (verify current Finance Act 2025/2026 status). |
| **Chemist** | Finished medicaments / pharmaceuticals vs. cosmetics / OTC supplements | Medicaments generally **Zero-Rated (`C`)** or **Exempt (`A`)**; cosmetics/toiletries/non-medicinal OTC generally **Standard 16% (`B`)**. | VAT Act First/Second Schedules, KRA (`kra.go.ke`), 2026-12-01 | **Low–Medium** — exact boundary between exempt/zero-rated medicaments and taxable health products requires pharmacist/tax review. |
| **Guest House** | Accommodation, food & beverage, laundry/services | Standard VAT **16%** (`B`) + statutory **2% Tourism Levy** under Tourism Act (No. 28 of 2011, Tourism Fund `tourismfund.go.ke`). | VAT Act 2013, Tourism Act 2011 (`tourismfund.go.ke`), 2026-12-01 | **High** for applicability; **Open Question:** confirm whether 2% Tourism Levy is computed on VAT-exclusive base and shown as a separate invoice line/field. |
| **Restaurant** | Prepared meals & beverages | Standard VAT **16%** (`B`) + **2% Catering/Tourism Levy** (where threshold/licensing applies under Tourism Act). | VAT Act 2013, Tourism Act 2011 (`tourismfund.go.ke`), 2026-12-01 | **Medium–High** (confirm levy threshold/inclusion policy with owner). |
| **ISP** | Internet data services, monthly subscriptions, installation, router/CPE equipment | Equipment sales & internet services: **16% VAT (`B`)**. Internet data services also attract **Excise Duty** (15% historically; Finance Bill 2024 proposed 20% then withdrawn — verify exact post-2024/2025 rate in Excise Duty Act). | VAT Act 2013, Excise Duty Act 2015, KRA (`kra.go.ke`), 2026-12-01 | **Medium** — confirm exact current Excise Duty rate on fixed/wireless ISP data and whether ISP invoices show Excise Duty separately or inclusive. |
| **School** | Tuition, exam fees, educational services vs. uniforms/transport/books | Educational services generally **Exempt (`A`)** under VAT Act First Schedule; uniforms/merchandise may be taxable (`16%`). | VAT Act First Schedule (`kra.go.ke`), 2026-12-01 | **Medium** — ties to open finding F-20 (`FeeInvoice` currently excluded from tax). |

---

## 6. Conflicts, Decisions, and Remaining Verification

Per `hisaflow-tax-features-agent-prompt.md` line 5 (*"If anything here conflicts with that document or with code already shipped, stop and flag the conflict instead of choosing silently"*) and Section 10:

### 6.1 Conflicts Between the New Prompt and `hisaflow-tax-system.md` / Shipped Code
1. **eTIMS Mode (`VSCU` vs `OSCU` vs `LITE`):**
   - *Shipped (`hisaflow-tax-system.md` §2 & §6):* Built on `VSCU` (`EtimsIntegrationType = VSCU | OSCU`, with OSCU explicitly out of scope and `VscuClient` + `TaxSyncJob` + `/tax` already live).
   - *New Prompt (§4.1 & §9):* Proposes `etimsMode` (`NONE`, `LITE`, `INTEGRATED reserved for later`), treats OSCU/VSCU submission as "Out of scope (for now)", and cites the OSCU spec as authority.
   - *Resolution needed:* Confirm we **keep** the existing VSCU integration (`TaxInvoiceRecord`, `TaxSyncQueue`, `VscuClient`, `/tax`) intact and add `etimsMode` (`NONE` / `LITE` / `VSCU_INTEGRATED`) cleanly alongside or mapped onto `TaxRegistration` without breaking existing VSCU behavior.
2. **Tax Regimes (`VAT_REGISTERED` / `TOT` / `NON_VAT` vs. Standard VAT Baseline):**
   - *Shipped (`hisaflow-tax-system.md` §7.3 & F-19):* Explicitly deferred Turnover Tax / simplified regimes; treats presence of `TaxRegistration` as 16% VAT-registered.
   - *New Prompt (§4.1):* Requires `taxRegime` (`VAT_REGISTERED`, `TOT`, `NON_VAT`) so non-VAT businesses do not charge VAT and can use eTIMS Lite.
   - *Resolution needed:* Confirm adding `taxRegime` to `TaxRegistration` (with a safe backward-compatible default for any existing rows).
3. **Sales & Invoice Coverage Across Verticals:**
   - *Shipped:* Only Guest House (`InvoicesService`) and ISP (`IspInvoicesService`, `EquipmentService`) create `Invoice` rows through `InvoiceTaxService`. Retail/Chemist/Wholesale (`InventoryTransaction`), Restaurant (`TableOrder`), and School (`FeeInvoice`) do **not** create `Invoice` rows and have **no** line-level tax snapshots or eTIMS records.
   - *New Prompt (§1, §4.6, §4.9):* Expects *"every sale and invoice line"* to store tax category/rate/amounts and `GET /tax/etims-lite/sales/:saleId`.
   - *Resolution needed:* Confirm how Retail/Chemist/Wholesale/Restaurant sales should link to tax snapshots (e.g., additive tax snapshot fields on `InventoryTransaction` / `TableOrderItem` or generating/linking an `Invoice` on sale) without breaking existing `InventoryTransaction` / `TableOrder` flows.
4. **Read-Only `/tax` Tab Guard (`lib/tax-report.test.ts`):**
   - *Shipped:* `apps/frontend/lib/tax-report.test.ts` enforces that `/tax` has no forms/inputs/mutations.
   - *New Prompt (§5.4 & §5.5):* Extends `/tax` with by-category breakdown & period toggles (read-only, compatible), while eTIMS Lite **Mark as issued** needs a write form — keeping `/tax` read-only or placing eTIMS Lite helper actions in a dedicated route/drawer (e.g. `/tax/etims-lite` or sale detail) avoids violating `hisaflow-tax-system.md` §1.

### 6.2 Owner Decisions Received
1. VAT and TOT are independent flags and may both be enabled. Neither means a plain non-VAT business.
2. TOT is a monthly estimate: gross sales excluding VAT, net of credit notes, multiplied by a rate from the verified catalogue. It is not a line charge, does not appear on invoices, and HisaFlow does not file the return. The estimate is due by the 20th of the following month.
3. Tax-inclusive pricing remains the default. Tax-exclusive pricing is configurable per organization and overridable per invoice. Tax is rounded per line to two decimals using half-up rounding; invoice totals are the sum of rounded lines.
4. Catalogue editing and verification must be separate actions/roles (`TAX_EDITOR` and `TAX_VERIFIER`); initially only the owner verifies. Reviews are quarterly, with additional checks in mid-June and on 1 July. Verification freshness is amber at 90 days and red at 180 days; an expired effective-to date is flagged.
5. At sale time, a default category can be applied and marked for review. A VAT summary export is blocked while any period line is unclassified. If a VAT-registered organization has no default and a line has no category, the user must choose before completing the sale. Non-VAT/TOT organizations receive warnings rather than VAT classification blocks.
6. The current rate and turnover band must be confirmed by a person before catalogue rows are marked verified. The implementation must not resolve the rate disagreement by hard-coding a value.

### 6.3 Remaining External Verification
The eTIMS Lite field order and accepted formats still require a real KRA Lite walkthrough; do not mark the field map verified until that is done. OSCU tax-type mappings must be checked against the KRA OSCU specification and sandbox, not inferred from third-party references. The source appendix remains research context only; it is not an approved or verified catalogue.

### 6.4 Implementation Status (2026-09-30)
The working schema contains the independent `vatRegistered` and `turnoverTaxRegistered` flags, `etimsMode`, branch, price-inclusion preference, default tax category, catalogue tables, and staff role enum values. The registration API exposes and saves the tax-profile fields while preserving existing defaults for PIN-only saves. Invoice tax uses the organization's verified, effective catalogue category and keys VAT behavior off `vatRegistered`; a TOT-only profile therefore does not incur VAT. VAT invoice defaults are restricted to standard, zero-rated, or exempt categories, and zero-rated VAT invoices now retain filing records instead of being mistaken for non-VAT sales. Inclusive invoice rounding is explicit half-up to two decimals.

This is not full tax compliance. An audited catalogue workflow now supports draft creation/editing by `TAX_EDITOR`, verification by a different `TAX_VERIFIER`, immutable verified rows, retirement, and verification-freshness/effective-date health states. Catalogue rates are stored as decimal fractions (for example, 16% is `0.16`) to match the invoice calculator; percentage-point inputs such as `16` are rejected. These controls do not independently establish legal correctness: only a human verifier who checked current primary sources should verify a rate, and the catalogue must remain unverified until that review occurs. Tax-exclusive pricing and invoice overrides are not implemented; classification snapshots and VAT export blocking are missing; and there is no reliable cross-vertical TOT estimate. The current rate and turnover band, eTIMS mappings, and Lite field order remain unverified and must not be presented as confirmed. Do not treat the profile and invoice corrections as completion of tax calculation or catalogue phases.
