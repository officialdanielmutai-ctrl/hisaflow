# HisaFlow Stock Upgrade: Variants, Batches, Pack Levels and Product Performance

Spacefix Digitals · 29 December 2026 · Draft for review · Based on repository commit a2966fe (24 December 2026)

## Verdict and answers to your questions

**Do not use a vector database. Use batch (lot) records inside your existing PostgreSQL database.** Stock questions have exact answers: how many units of this batch are left, when it expires, what it cost. Those need exact relational records, not similarity search. A vector index could only help with fuzzy product-name matching at entry time, and your matching engine already does that.

**Batch numbers are the right idea, but a batch alone is not enough.** The fix needs four separate concepts, each answering one of your problems:

| Your problem | Concept that solves it |
| --- | --- |
| 250 ml and 500 ml Brookside milk are separate stocks | **Product with variants**: one product, several sellable forms, each with its own stock and price |
| Two deliveries of the same milk with different expiry dates | **Lots (batches)** under a variant, each with quantity, expiry date, cost and received date |
| Capsules inside cans inside boxes | **Pack levels**: one base unit (capsule) with conversion factors up to can and box |
| How fast it sells, and what share of revenue it earns | **Sale snapshots and a product analytics engine** feeding dedicated pages |

The repository already holds some of this foundation, which lowers the risk. These findings come from reading the code, not running it, and agents must confirm each in Layer 0.

## What the code does today

| Finding | Consequence |
| --- | --- |
| `Product` already has many `InventoryItem` rows (called variants), with `measureValue` and `measureUnit`, and the matching engine merges size and pack formats under an existing product | The grouping you want is partly built. What is missing is a smooth receiving flow and product-level pages and analytics |
| Each variant carries one `expiryDate` and one `batchNumber` | A second delivery cannot be represented, which forces duplicate products |
| `StockBatch` exists with FIFO deduction, but the sale path uses it only for CHEMIST organisations, and the generic purchase path just adds quantity with no batch | Lots work for pharmacies only. Everyone else has no batches |
| `InventoryItem.quantity` is the authority and batches are “metadata”, so the two can drift | Two sources of truth. In the new design the lots are the truth and the variant total is derived |
| Sales write `quantity` as an absolute number computed from an earlier read | Two simultaneous sales can both read 10 and both write 9. This oversells and must be fixed before anything else |
| `PackagingUnit` stores a name, a count, prices and a barcode, but I found no unit conversion in the sale path, and it has no hierarchy | Cans in boxes cannot be sold, received or counted in either unit |
| Dashboard revenue is computed from each item’s **current** selling price times quantity | Changing a price rewrites history. Per-product revenue share would be wrong. Sales must snapshot price and cost |
| One inventory page and dashboard-level analytics only | No per-product page, no velocity, no contribution |

## Concepts every agent must use the same way

- **Product (family):** what the owner thinks of as one thing, for example “Brookside Fresh Milk”. Optional `brand` for roll-ups across a brand.
- **Variant:** a different thing you stock and price separately: 250 ml, 500 ml, a different flavour or strength. Existing `InventoryItem` rows become variants.
- **Lot:** one received quantity of one variant, with its own lot number, expiry date, unit cost and received date.
- **Pack level:** the same variant counted in different containers. A box of 24 cans of 60 capsules is three levels of one variant.
- **Base unit:** the smallest unit of a variant (capsule, millilitre, piece). All stock is stored in base units, so conversions never drift.

**Rule to decide variant or pack level.** If one converts to the other by simple multiplication with the same price per base unit logic (a box is exactly 24 cans), it is a **pack level**. If the contents, size, strength or flavour differ, or it needs its own reorder level, it is a **variant**. 250 ml and 500 ml milk are variants. A carton of 12 bottles of 500 ml milk is a pack level of the 500 ml variant.

```mermaid
flowchart TD
  A[Product: Brookside Fresh Milk] --> B[Variant: 250 ml]
  A --> C[Variant: 500 ml]
  C --> D[Lot A: expires 12 Jan, 40 left]
  C --> E[Lot B: expires 03 Feb, 120 left]
  C --> F[Pack levels: bottle, tray of 12, carton of 24]
```

**Worked examples**

1. *250 ml and 500 ml:* one product, two variants. The owner adds a variant in two taps. Stock, price and reorder level are per variant. Product pages total them.
2. *Two deliveries:* receiving the second delivery of the 500 ml variant adds Lot B. Stock shows 160 bottles in two lots. A sale takes from the earliest-expiring lot first.
3. *Capsules, cans, boxes:* the variant’s base unit is capsule. Levels: can = 60 capsules, box = 24 cans (1,440 capsules). Receive 5 boxes: 7,200 capsules go into one lot. Sell 3 cans: 180 capsules leave. Stock reads “4 boxes + 21 cans”, with the capsule total available.

## Target data model (additive migrations only)

Agents refine names in Layer 0, but extend what exists instead of replacing it.

- **`InventoryItem` (variant):** add `trackingMode` (NONE, LOT, LOT\_EXPIRY), `baseUnit`, `allowSellExpired` (default false), and optional lead time days. Keep `quantity` as a derived total for lot-tracked variants, updated in the same transaction as every movement.
- **`StockBatch` (lot):** extend it: make `expiryDate` optional, add `quantityReceived`, `unitCost` (required for new lots), `supplierName`, `receiptTransactionId`, `status` (ACTIVE, QUARANTINED, EXPIRED, DEPLETED, RECALLED), `note`. Keep the existing index on item and expiry.
- **`PackLevel` (extends `PackagingUnit`):** add `parentLevelId` (the smaller unit it contains), `unitsPerParent`, flags `canSell`, `canBuy`, `canCount`, plus per-level barcode and price (already present). A computed `baseQuantity` is the product of the chain. Validation: no cycles, factors above zero, one base level per variant.
- **`InventoryTransactionLot` (new):** which lot each movement touched, with quantity and unit cost. This powers cost of goods, recalls and “which customers got lot X”.
- **`InventoryTransaction` (extend):** add `enteredQuantity`, `enteredPackLevelId`, `unitPrice`, `unitCost` (weighted across lots), `netRevenue`, `costOfGoods`, `isEstimated` (for backfilled history), `clientRequestId` (idempotency).
- **`Product`:** add optional `brand`.
- **`ProductDailyStat` (new, only if needed):** per variant and day: units sold, revenue, cost, closing stock. Add it in Layer 5 only if live queries are too slow.

Indexes must cover: lots by variant in allocation order, movements by variant and date, movements by organisation and date.

## Core logic

### One movement service

Create a single `StockMovementService`. Every stock change in the whole app goes through it: sales, purchases, returns, wastage, adjustments, transfers, restaurant ingredient deductions, assistant tool executions, and chemist flows. Nothing else may write `quantity` or lot quantities. The assistant executor and the transactions controller both call it.

### Receiving stock

One flow, started from “Receive stock” or from a product or scan: pick or scan the variant (a known barcode opens the variant and says “add a batch”), choose the pack level and count, enter lot number (optional if tracking is off), expiry date (required for LOT\_EXPIRY), unit cost per base unit or per pack, and supplier (optional). The service creates a lot, a PURCHASE movement and the lot link, and updates the variant total. If the variant does not exist, creation happens inside the same flow.

### Selling and allocation

- The cashier never picks a lot. The service allocates **FEFO**: lots with an expiry date first, earliest expiry first; then lots without expiry, oldest received first. An authorised user may override with a specific lot, recorded with a reason.
- Expired and quarantined lots are skipped. By default selling expired stock is blocked, with a clear message and a shortcut to write it off.
- Quantity entered in any pack level converts to base units before allocation. The movement stores what was entered and the base quantity.
- Price and cost are snapshotted on the movement. Cost is the quantity-weighted cost across allocated lots. Tiered prices still apply, using the entered quantity.
- Returns go back to the original lots when known, otherwise into a “returned” lot flagged for inspection.

### Concurrency, idempotency and the ledger

- Run each movement in one database transaction. Lock the lot rows in allocation order (`SELECT ... FOR UPDATE`) and use guarded updates that fail if the quantity would go negative.
- Accept a `clientRequestId`. A retried request returns the original result instead of repeating it.
- Invariants that tests and a nightly check must prove: lot quantities never go negative; for lot-tracked variants the sum of active lot remainders equals the variant quantity; the sum of movement changes equals the quantity.
- Variants with tracking off keep a single running quantity and a weighted-average cost, still through the movement service.

### Expiry and wastage

Lots become EXPIRED automatically after their date. Writing off an expired lot creates a WASTAGE movement with reason EXPIRED, so loss is measured. Thresholds for “expiring soon” are set per category (days for dairy, months for medicines).

### Migration and backfill

- Per organisation, behind a flag, with a dry-run report first. For each variant: create an opening lot from existing `expiryDate` and `batchNumber`. For chemist `StockBatch` rows, keep them and add one “untracked opening” lot for any difference between the item quantity and the batch total, so totals match exactly.
- Backfill price and cost snapshots on old sales from stored gross amounts where they exist, otherwise from the item’s current price, and mark those rows `isEstimated`. Analytics must show or exclude estimated rows consistently.
- No destructive migration. Old fields stay until the final layer, and removing them is a separate decision.

### Defaults by business type

CHEMIST and any category the owner marks perishable: LOT\_EXPIRY on. Food retail and wholesale: offered at setup per category. Guest house, school and ISP: off.

## Analytics definitions

All agents implement these exactly. Day boundaries use Africa/Nairobi (reuse the existing time-bucket helpers). Quantities are shown in pack levels with the base total available.

| Metric | Definition |
| --- | --- |
| Units sold | Sum of base quantity on SALE movements minus RETURN movements in the period |
| Revenue | Net of VAT sale amounts (the snapshot), minus returns. Credit sales count when the sale is made |
| Cost of goods | Sum of allocated lot costs for those units |
| Gross profit, margin % | Revenue minus cost of goods; gross profit divided by revenue |
| Average daily sales (velocity) | Units sold in the window divided by the days the variant was in stock. Windows: today, 7, 30 and 90 days |
| Days of cover | Units on hand divided by 30-day velocity. If there were no sales, show “no recent sales” |
| Reorder point | Velocity times lead time days, plus safety stock (default 3 days of sales). Lead time defaults per organisation, overridable per variant |
| Sell-through | Units sold divided by units sold plus units on hand at period end |
| Revenue share | Product revenue divided by total organisation revenue in the same period, and the same for gross profit |
| ABC class | Rank products by 90-day revenue. A: first 80% of cumulative revenue, B: next 15%, C: last 5% |
| Movement class | Fast, Medium, Slow from velocity percentiles within the organisation; Dead when stock exists and nothing sold for 60 days (configurable) |
| Projected waste | Walk lots in FEFO order. Units each lot can sell before expiry equal velocity times days to expiry, minus units earlier lots will use. Remaining units times cost is the projected waste value |
| Period comparison | Every number also shows the change against the previous equal period |

Rules: show “not enough history” under 7 days of data, never fake a trend, and clearly mark any figure that includes estimated backfilled rows. Cost, margin and gross profit show only to users with `canViewFinance`. Staff see units and cover.

## Dedicated pages

**Inventory overview** (upgrades the current page): product rows with total stock in mixed units, 7-day sales and a small trend line, days of cover, ABC letter, expiry badge, and filters (low cover, expiring soon, dead stock, brand, category).

**Product page** (`/inventory/[productId]`), mobile first:

1. **Header:** name, brand, category, total stock and value, status chips.
2. **Pace cards:** Today, 7 days, 30 days, 90 days, each showing units, revenue and change against the previous period, with a daily chart and average daily sales.
3. **Business outlook:** share of revenue and gross profit with rank (“12th of 140, 3.4% of revenue”), ABC and movement class, margin, days of cover, sell-through, and plain sentences such as “At current pace this lasts 6 days; the next lot expires in 12 days.”
4. **Variants:** table with stock in mixed units, price, cost, reorder level and status, plus add variant.
5. **Lots:** per variant, in FEFO order, with lot number, expiry and days left, remaining, cost, status, and actions (receive, write off, quarantine, mark recalled).
6. **Pack levels:** the chain with factors, prices and barcodes, and a preview of how stock displays.
7. **Movements:** the ledger with filters, showing which lots each sale used.

**Brand page:** same cards rolled up across a brand’s products.

## The feel

- Fast to use at a counter: a sale never asks about batches. Receiving is the only place batch detail is entered, and it is a short form with sensible defaults.
- Large numbers first, explanation second. Colour only carries meaning for expiry and stock status, using theme tokens, and works in every theme.
- Stock is always readable: “3 boxes + 5 cans” with the total in brackets.
- Charts must work on low-end phones: simple lines and bars, no heavy libraries beyond what the app already uses.
- Empty and low-data states explain what is needed (“Sell this for a week to see its pace”).

## Build sequence for agents

**Ground rules for every layer.** Read `hisaflow-agent-ground-rules.md`, the theme directive and the tax docs first. One layer is one branch and one pull request, and no layer starts until the previous one is merged with CI green. Everything is behind the `stock_lots` flag per organisation. Migrations are additive. Do not change tax, billing or unrelated vertical behaviour. Record decisions in `docs/stock/DECISIONS.md` and out-of-scope bugs in `docs/stock/FOUND_ISSUES.md`. Never weaken a gate, skip a test or delete one.

**Definition of done for every layer.** All of these must be true, in addition to the layer’s own items:

1. Lint, type-check, the full existing test suite and CI pass, with results recorded before and after.
2. New logic has tests, including organisation-isolation tests.
3. Migration is additive, reviewed, and has a written rollback note.
4. The change runs against the seeded demo organisation, with a short demo script and screenshots for UI work.
5. `DECISIONS.md` and the progress tracker are updated.
6. The pull request lists what changed, what did not, and open risks.

| Layer | What to build | **Done means** |
| --- | --- | --- |
| **0. Audit and decisions** | Confirm every finding above in code. List every place that writes `quantity`, reads `sellingPrice` for revenue, or touches `StockBatch` and `PackagingUnit`, including the assistant tools, restaurant composites, wholesale and chemist services. Confirm the organisation timezone handling and the test baseline. Write the decisions file. | A reviewed `DECISIONS.md` with the write-path inventory and chosen names; baseline test run recorded; no application code changed |
| **1. Safe movements** | Create `StockMovementService`. Move every quantity write through it with transactional guarded updates, `clientRequestId` idempotency and price and cost snapshot columns (nullable). No lots yet. | 50 parallel sales of the last 10 units never oversell; a retried request creates one movement; grep proves no other code writes `quantity`; all existing tests still pass unchanged |
| **2. Lots** | Extend `StockBatch`, add the lot link table, `trackingMode`, receiving service, FEFO allocation for all business types, expiry statuses, invariant checker, opening-lot backfill with dry-run report. Migrate the chemist path onto the shared allocator. | Sale across two lots depletes the earliest expiry first; expired lots cannot be sold; invariant checker passes on seeded and backfilled data; chemist behaviour is unchanged in tests; dry-run report shows zero unexplained differences |
| **3. Pack levels** | Add hierarchy to packaging, conversion helpers, selling, receiving and counting in any level, per-level barcode scan, mixed-unit display helper, migrate existing packaging rows. | Capsule, can and box example converts both ways with no rounding drift; scanning a box barcode receives or sells the right base quantity; cycles and zero factors are rejected |
| **4. Products and receiving UX** | New receive-stock flow, add-variant and add-batch shortcuts, brand field, improved matching so a known barcode or name offers “add a batch” or “add a variant” instead of a new product, merge tool for existing duplicates with a preview and undo window, assistant tools updated to the same flows. | Owner can receive a second batch of an existing product in under five taps; no new duplicate is created in the 20-case matching test set; merge preserves history and totals exactly |
| **5. Analytics engine** | Aggregation service and endpoints for every definition above, golden dataset tests, backfill of estimated snapshots, optional daily rollup table, permission-aware responses. | Every formula matches the golden dataset to the cent; day boundaries are correct around midnight Nairobi time; staff responses contain no cost fields; slow-query check on 100,000 movements stays within the agreed budget |
| **6. Pages** | Overview upgrade, product page, brand page, lots and pack-level screens, empty and low-data states, full theme and accessibility pass. | All sections of the product page render from real data on a mid-range Android phone; charts load lazily; no hardcoded colours; keyboard and screen reader checks pass |
| **7. Alerts and actions** | Near-expiry, low cover, dead stock and projected waste alerts through the existing alerts and push systems; write-off, quarantine and return-to-supplier actions; assistant questions such as “what expires this month”. | Each alert fires once per condition and clears when resolved; write-off creates a WASTAGE movement and updates totals; assistant answers match the pages |
| **8. Harden and release** | Load and soak tests, nightly invariant job with alerts, per-organisation dry-run on a production copy, staged rollout from internal organisations to a small percentage, support runbook. | Two weeks in rollout with zero invariant violations and no oversell reports; rollback tested once; runbook reviewed |

## Acceptance scenarios

| Scenario | Expected |
| --- | --- |
| Two sales of the last bottle at the same moment | One succeeds, one is refused cleanly |
| Receive 100 bottles expiring 12 Jan, then 100 expiring 3 Feb, then sell 150 | 100 from the January lot, 50 from the February lot, cost split correctly |
| Sell 3 cans from a variant with 4 boxes of 24 cans | Stock reads 3 boxes + 21 cans, capsule total correct |
| Change the selling price today | Last month’s revenue figures do not change |
| Product page for a product that sold well last week | Share of revenue equals product revenue divided by organisation revenue for the same days |
| STAFF opens a product page | Units and cover only, no cost or margin |
| Lot expires with 8 units left | Lot marked expired, sales skip it, write-off records the loss |
| Retry a sale request after a network timeout | One movement |

## Risks to watch

- **Dual truth during migration.** Mitigated by the movement service and the invariant checker from Layer 1 onward.
- **Staff cost of entering batch data.** Keep it at receiving only, default tracking off outside perishable categories.
- **Wrong history.** Backfilled prices are estimates; label them everywhere.
- **Duplicate cleanup mistakes.** Merge needs a preview, an audit trail and a time-limited undo.
- **Slow analytics.** Start with indexed queries and add the daily rollup only when measured necessary.
- **Over-building for non-stock verticals.** Keep tracking off by default for guest house, school and ISP.

## Decisions needed before Layer 1

1. **Cost method for untracked variants:** weighted average (recommended) or last purchase price.
2. **Selling expired stock:** blocked by default (recommended) or allowed with a warning for non-medicine categories.
3. **Revenue basis for shares:** net of VAT (recommended) or gross.
4. **Lead time and safety stock defaults:** 3 days each is proposed.
5. **Who sees cost and margin:** owners and managers (`canViewFinance`), as recommended.
6. **Whether the merge tool for old duplicates ships in this release or the next.**
