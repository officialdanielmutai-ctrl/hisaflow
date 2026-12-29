# HisaFlow Stock Upgrade — Decisions (Layer 0)

- **Date:** 2026-12-29
- **Based on:** commit `a2966fe`, `HisaFlow Stock Upgrade Build Framework.md`
- **Branch:** `feat/stock-upgrade-v1`
- **Rollback tag:** `pre-stock-upgrade-backup` → `a2966fe`
- **Feature flag:** `stock_lots` (per organisation, **off by default**; resolved ORGANIZATION > BUSINESS_TYPE > GLOBAL with rollout %, same pattern as `team_chat`).

## 1. Audit findings confirmed in code

### Where `InventoryItem.quantity` is written (must move behind StockMovementService)

| Site | What it does | Notes |
|---|---|---|
| `transactions/transactions.service.ts:77 create()` | Generic sale / purchase / wastage / adjustment. Writes `inventoryItem.quantity` as an **absolute** `newQty` read earlier (`:272-275`), and for a restaurant composite writes each ingredient's absolute quantity (`:135-138`). | Lost-update race: parallel sales both read 10 → both write 9. `isDeduction` = SALE or WASTAGE. Chemist-only batch deduction (`:210-233`) reads `stockBatch` FEFO, writes each batch absolute `batchQty - deduct`, but `InventoryItem.quantity` stays the authority — batches can be short and the remainder comes from "untracked" quantity. |
| `inventory/inventory.service.ts` create paths (`:370`, `:441`, `:628`) | New product / variant creation with an initial `quantity`; existing variant restock (`quantity: newQty`, ledger row). | `create()` accepts initial stock directly. |
| `inventory/inventory.service.ts:690 updateVariant()` | `dto.quantity` sets `quantity` to an absolute value and writes an ADJUSTMENT ledger row. | This is the manual stock correction path (also used by the assistant `update_inventory_item`/`adjust_stock` tools). |
| `inventory/inventory.repository.ts:23,32` | Low-level create/update used by inventory service. | |
| `stock-batches/stock-batches.service.ts:20-25 create()` | Creates a `StockBatch` and **also** increments `inventoryItem.quantity`. | The only lot-like path, chemist UI only. |
| `stock-batches/stock-batches.service.ts:56-86 deductFifo()` / `:89 retire()` | Allocates batches FEFO (FIFO by expiry) and decrements each batch; `retire` zeroes one. | Does not touch `inventoryItem.quantity`; used by legacy callers. |
| `table-orders/table-orders.service.ts:156` | Closing a table order deducts ingredient stock in a transaction (`quantity: {decrement}`). | Restaurant ingredient path. |
| `bookings/bookings.service.ts:161-164` | Guest-house consumption deducts the linked inventory item (`decrement qty`). | |
| `isp/equipment/equipment.service.ts:42` | `issue_equipment` decrements inventory for a subscriber/work order. | |
| `tax/tax-classification.service.ts:161` | `inventoryItem.updateMany` — tax fields only, no quantity change. | Not a stock write. |
| `inventory/inventory.service.ts:811 deleteVariant()` | Soft delete `isActive: false` only. | No quantity change. |
| `inventory.service.ts:706 updateVariant()` | One `inventoryItem.update` call that may include `quantity` plus metadata + a ledger ADJUSTMENT (only when quantity changed). | |

No other production file writes `InventoryItem.quantity` (grep over `apps/backend/src` excluding specs; assistant tools call the services above).

### Where `sellingPrice` / current price affects revenue (history rewrite)

- `analytics/time-buckets.ts effectiveTransactionSaleAmount()` uses `metadata.appliedTierPrice` else the item's **current** `sellingPrice`; used by finance breakdown, finance summary and assistant reports.
- `transactions.service.ts` computes `amountTotal`/tier price from current `sellingPrice` and stores `metadata.appliedTierPrice` / `metadata.unitPrice` / `metadata.amountTotal` but **no first-class snapshot columns**.
- `finance-breakdown.service.ts` calls `effectiveTransactionSaleAmount`.
- `analytics/*`, `assistant` `get_sales_report`/`analyse_catalogue` reuse those helpers.
- Implication: changing a price rewrites historical revenue; no price/cost snapshot columns exist on `InventoryTransaction`.

### `StockBatch` / `PackagingUnit` today

- `StockBatch`: `batchNumber` required, `expiryDate` required, `quantity`, optional `costPrice`, `receivedAt`. Deduction is CHEMIST-only (`transactions.service.ts:210`). No quantityReceived/unitCost/supplier/status/note/lot-link table.
- `PackagingUnit`: flat list per variant (`name`, `quantityPerUnit` Int, `barcode?`, `costPrice?`, `sellingPrice?`), no hierarchy, no canSell/canBuy/canCount, **never used in the sale path**. Only inventory service CRUD (`:407,:417`). `add_inventory_packaging_option` assistant tool adds rows.
- Only chemistry uses `StockBatch`; other verticals have none.

### Other facts

- `Product` has no `brand`; `InventoryItem` has `expiryDate`, `batchNumber` single-valued (second delivery forces duplicate) and `measureValue/measureUnit`.
- Timezone helpers already exist: `analytics/time-buckets.ts` (Africa/Nairobi EAT, month bounds, zero-filled series, period comparison).
- Tiered prices apply on entered quantity (`transactions.service.ts:109-114`), stored in metadata.
- Baseline at `a2966fe` (last full run): backend unit **1078/1079** — only the pre-existing `gateway-config.spec.ts:87` gateway allowlist failure; backend e2e **64/64** (chat e2e 22); frontend **570/570**; admin 12/12; theme 14/14; typechecks/format/lint/build (5/5) green.
- Migrations are additive; production schema was updated manually for chat (see `docs/chat/PROGRESS.md`); do not run `prisma migrate deploy` against production without reconciling `_prisma_migrations`.

## 2. Decisions (framework “Decisions needed before Layer 1”)

1. **Cost method for untracked variants — weighted average.** Moving-average unit cost (`InventoryItem.costPrice` updated on purchase: (oldQty*oldCost + receivedQty*receivedCost) / (oldQty + receivedQty)). Lot-tracked variants use allocated lot `unitCost`.
2. **Selling expired stock — blocked by default.** `InventoryItem.allowSellExpired` defaults false; when false, expired lots/stock refuse a SALE with a clear message suggesting a write-off. Per-variant override may be set by owner.
3. **Revenue basis for shares — net of VAT.** Snapshot `netAmount` when present; otherwise `netRevenue` snapshot (gross less tax) used consistently by analytics. Gross amounts remain for tax.
4. **Lead time and safety stock defaults — 3 days each.** Organisation default constants (3 days lead time, 3 days safety stock); `InventoryItem.leadTimeDays` optional per-variant override (Layer 5 analytics).
5. **Who sees cost and margin — `canViewFinance` only** (OWNER and MANAGER baseline). Staff analytics responses omit cost/margin/gross-profit fields (null / omitted) and see units and cover only.
6. **Merge tool for old duplicates — deferred to next release.** This build adds "add variant" / "add batch" flows that prevent new duplicates; the merge tool + undo window is documented as a follow-up (F2).

## 3. Design decisions

- **`StockTrackingMode` enum:** `NONE`, `LOT`, `LOT_EXPIRY`. Default `NONE`; CHEMIST default `LOT_EXPIRY`; other verticals default `NONE` until a variant/category opts in (framework: guest house, school, ISP off). New received lots when tracking is on.
- **Movement service:** one `StockMovementService` owning all stock quantity changes. Phase 1 (Layer 1) introduces transactional guarded updates + idempotency + price/cost snapshot columns on `InventoryTransaction`; existing call sites are moved onto it. Lots are Layer 2.
- **Idempotency:** `InventoryTransaction.clientRequestId` nullable + unique per organisation/type where present (`@@unique([organizationId, clientRequestId])`, Postgres allows multiple NULLs).
- **Snapshot columns on `InventoryTransaction` (nullable, additive):** `enteredQuantity`, `enteredPackLevelId`, `unitPrice`, `unitCost`, `netRevenue`, `costOfGoods`, `isEstimated`, `clientRequestId`.
- **Lot link table `InventoryTransactionLot`:** `transactionId`, `lotId`, `quantity` (base), `unitCost`; indexes for recall.
- **Pack levels:** extend `PackagingUnit` with `parentLevelId` (self relation), `unitsPerParent`, `canSell`, `canBuy`, `canCount`. Legacy rows: `quantityPerUnit` remains absolute base count; new hierarchy accepts either a base-level absolute `quantityPerUnit` or `unitsPerParent × parent`. Validation: positive factors, no cycles, one base level per variant (Leaf constraint approximated in service validation).
- **`StockBatch` extension:** `expiryDate` optional; add `quantityReceived`, `unitCost`, `supplierName`, `receiptTransactionId`, `status` (ACTIVE, QUARANTINED, EXPIRED, DEPLETED, RECALLED), `note`. Existing `quantity` = remaining (lot remainder). Status as enum `StockBatchStatus`.
- **Variant totals remain derived for lot-tracked variants**: `InventoryItem.quantity` updated in the same transaction as every movement (kept for compatibility); invariant checker proves sum(active lot remainders) = quantity (except explicitly documented untracked remainder before backfill).
- **Backfill (Layer 2):** per organisation, behind flag + dry-run report; opening lot from existing `expiryDate`/`batchNumber`; for CHEMIST existing `StockBatch` rows kept and an "untracked opening" lot added for the difference (if any) so totals match; backfill old sales snapshots as `isEstimated`.
- **Defaults for `stock_lots` flag:** off everywhere; enabling is per organisation (`feature_flags` key `stock_lots`). Existing behaviour must be identical with flag off.
- **No vector DB.** All exact relational records.

## 4. Out-of-scope findings

See `docs/stock/FOUND_ISSUES.md`.
