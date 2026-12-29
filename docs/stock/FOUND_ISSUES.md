# HisaFlow Stock Upgrade — Found Issues

Recorded during the Layer 0 audit. Only items marked “fixed” are changed by this
build; the rest are out-of-scope bugs/risks recorded rather than silently fixed.

| # | Found | Impact | Decision / status |
|---|---|---|---|
| F1 | Production `_prisma_migrations` has only 3 old rows (incomplete history); production schema was applied manually for chat. | Running `prisma migrate deploy` against production would try to apply old migrations and fail. | **Not fixed here** — apply this build's additive migrations via the same deliberate path (targeted additive SQL / `db push` reviewed), not `migrate deploy`, until history is reconciled. |
| F2 | The framework's duplicate **merge tool** (preview + undo window) is not built in this release. | Owners with pre-existing duplicate products keep them. | Deferred to next release per decision 6; Layer 4 adds add-variant/add-batch flows that prevent *new* duplicates. |
| F3 | Existing `PackagingUnit` rows are flat (`quantityPerUnit` only) and were never used in the sale path. | Migrating them to the new hierarchy needs a data rule (legacy row = base-level absolute quantity: `parentLevelId=null`, `unitsPerParent=quantityPerUnit`, flags true). | Handled in Layer 3 as an additive migration/default; no destructive change. |
| F4 | `InventoryItem.expiryDate` / `batchNumber` are single-valued. | A second delivery can't be represented today (the root problem). | Kept for compatibility through the build; opening lots are created from them in Layer 2. Removal is a separate later decision (framework). |
| F5 | `InventoryTransaction.quantity` changes for compound moves (composite sale parent row has `quantityChange: 0`, ingredients carry the deduction). | Movement total invariants must special-case composite parent rows. | Layer 1/2 invariant checker accounts for this documented pattern. |
| F6 | Sales/expenses `metadata` amount fields are the only price/cost snapshot; reports fall back to **current** item price. | Changing a price rewrites historical revenue. | Fixed from Layer 1 onward: first-class snapshot columns (`unitPrice`, `unitCost`, `netRevenue`, `costOfGoods`), legacy rows backfilled `isEstimated` in Layer 5. |
| F7 | `transactions.service.create()` reads quantity then writes an absolute number in a non-locked transaction. | Two simultaneous sales both read 10 and both write 9 → oversell. | Fixed in Layer 1 by `StockMovementService` (row lock / guarded conditional update + transaction). |
| F8 | Chemist is the only vertical using `StockBatch`; other verticals ignore batches. | Lots unusable for milk/food/retail; batch remainder can drift. | Fixed in Layer 2 (FEFO for all tracked verticals; invariant checker). |
| F9 | `StockBatchesService.create()` creates a batch and separately increments `inventoryItem.quantity`; the batch total can differ from quantity. | Two sources of truth. | Fixed in Layer 2 (receiving via movement service; opening-lot reconciliation with dry run). |
| F10 | `PackagingUnit` has no hierarchy and no conversion in sale/receive paths. | Cans/boxes/capsules can't be received/sold/counted in another pack level. | Fixed in Layer 3 (`parentLevelId`, `unitsPerParent`, `baseQuantity` chain helper). |
| F11 | `bookings.service`, `table-orders.service`, `equipment.service` decrement `inventoryItem.quantity` directly. | All bypass any common movement guard/lot allocation. | Layer 1 moves these onto `StockMovementService` (behaviour preserved). |
| F12 | Production feature flag state for `stock_lots` is empty (off). | No org sees new behaviour until enabled. | Intended; enable per organisation in staged rollout (Layer 8). |
