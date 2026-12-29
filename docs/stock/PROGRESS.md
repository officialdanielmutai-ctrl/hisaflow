# HisaFlow Stock Upgrade — Build Progress Tracker

- **Framework:** `HisaFlow Stock Upgrade Build Framework.md` (29 Dec 2026)
- **Base commit:** `a2966fe` · **Rollback tag:** `pre-stock-upgrade-backup` → `a2966fe`
- **Branch:** `feat/stock-upgrade-v1` (merged to `main` after each verified slice; no PR service here)
- **Flag:** `stock_lots` per organisation — **off by default**
- **Docs:** decisions → `docs/stock/DECISIONS.md`; out-of-scope findings → `docs/stock/FOUND_ISSUES.md`.

## Layer status

| Layer | Name | Status | Notes |
|---|---|---|---|
| 0 | Audit and decisions | ✅ Done | `DECISIONS.md` (write-path inventory, answers to the 6 decisions), `FOUND_ISSUES.md`, baseline recorded |
| 1 | Safe movements | ⏳ In progress (core wired) | `StockMovementService` + `stock-movement.module`; migration `20261229000000_stock_movement_safe` (snapshot cols, `client_request_id` unique/org); `transactions.create` (standard + composite) and `inventory.updateVariant` / restock now go through the service; `clientRequestId` idempotency; 8 new unit tests. Remaining writers: stock-batches.create, table-orders, bookings, equipment, inventory creation paths; concurrency e2e |
| 2 | Lots | ☐ Pending | extend StockBatch, transaction-lot link, trackingMode, FEFO for all verticals, expiry statuses, invariant checker, backfill + dry run, chemist path on shared allocator |
| 3 | Pack levels | ☐ Pending | PackagingUnit hierarchy, conversion helpers, sell/receive/count in any level, per-level barcode, mixed-unit display, migrate legacy packaging |
| 4 | Products + receiving UX | ☐ Pending | new receive-stock flow, add variant/batch, Product.brand, matching improvements, assistant tools updated (merge tool deferred F2) |
| 5 | Analytics engine | ☐ Pending | velocity, days of cover, reorder point, sell-through, revenue share, ABC, movement class, projected waste, period comparison, permission-aware, estimated backfill |
| 6 | Pages | ☐ Pending | inventory overview upgrade, `/inventory/[productId]`, brand page, lots/pack levels screens, empty states, theme + a11y |
| 7 | Alerts and actions | ☐ Pending | near-expiry, low cover, dead stock, projected waste via alerts/push; write-off/quarantine/return; assistant questions |
| 8 | Harden and release | ☐ Pending | load/soak, nightly invariant job, production dry-run, staged rollout, runbook |

## Baseline before the stock upgrade (recorded at `a2966fe`)

- Backend unit **1078/1079** — only the pre-existing `gateway-config.spec.ts:87`
  allowlist failure; backend e2e **64/64**; frontend **570/570** (64 files);
  admin 12/12; theme 14/14; all typechecks, `format:check`, `pnpm lint`
  (0 errors), `pnpm build` 5/5 green.

## Verification log

- **2026-12-29 — Layer 0**: audit + decisions; wrote `DECISIONS.md`,
  `FOUND_ISSUES.md`, this tracker. No application code changed.

- **2026-12-29 — Layer 1 (slice 1)**: `StockMovementService` (`modules/stock/`):
  `SELECT … FOR UPDATE` on the variant row inside every transaction, guarded
  `out` (throws `BadRequestException('Insufficient stock')` before writing),
  `in`, `set` (ledger delta); `clientRequestId` replay check before and after
  the lock (returns `replayed: true`); `itemUpdates` merged into the same
  guarded update; snapshot fields on the ledger create. Migration
  `20261229000000_stock_movement_safe` adds nullable `entered_quantity`,
  `entered_pack_level_id`, `unit_price`, `unit_cost`, `net_revenue`,
  `cost_of_goods`, `is_estimated`, `client_request_id` + unique
  `(organization_id, client_request_id)`.
  - `TransactionsService.create` now calls `stockMovement.move` inside an
    interactive transaction for the standard path and for each composite
    ingredient; snapshot values (`unitPrice`, `unitCost`, `netRevenue` from the
    tax snapshot's `netAmount`, `costOfGoods`, `enteredQuantity`) are written;
    replayed requests skip credit/alert side effects; DTO gained
    `clientRequestId`. Chemist batch deduction kept for Layer 2 but its batch
    updates now run inside the same transaction.
  - `InventoryService.updateVariant` routes quantity edits through
    `direction: 'set'` and returns the refetched variant; restock path uses
    `direction:'in'` with `itemUpdates` (metadata in the same update).
  - Tests: new `stock-movement.service.spec.ts` 8/8 (guard, set delta,
    itemUpdates merge, idempotency replay before/after lock, NotFound, invalid
    qty); `transactions.service.spec` 12/12 and `inventory.service.spec` 28/28
    pass with harness updates only (added lock/transaction mocks and injected
    the movement service).
  - Not yet done in Layer 1: stock-batches.create, table-orders, bookings,
    equipment, inventory creation paths, e2e concurrency test (50 parallel
    sales). Full gates to run once the slice is complete.
