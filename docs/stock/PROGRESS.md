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
| 1 | Safe movements | ✅ Done | `StockMovementService` (row lock `FOR UPDATE`, guarded out, set delta, idempotent replay, `itemUpdates`), migration `20261229000000_stock_movement_safe` with snapshot columns + `client_request_id` unique/org. Every production quantity writer routes through it: `transactions.create` (standard + composite), `inventory.updateVariant` / restock / creation paths (`create` variants, `addVariant`), `table-orders.closeOrder`, `bookings.addConsumption`, `equipment.issue`, `stock-batches.create`. New `stock-movement.service.spec` 8 tests; `stock-movement.e2e-spec` 4 tests (50 parallel sales → exactly 10, replay, snapshots immutable, guard) |
| 2 | Lots | ✅ Done | migration `20261229010000_add_stock_lots`: `StockTrackingMode`/`StockBatchStatus`, InventoryItem `trackingMode`/`baseUnit`/`allowSellExpired`/`leadTimeDays`, StockBatch expiry nullable + `quantityReceived`/`unitCost`/`supplierName`/`receiptTransactionId`/`status`/`note`, new `InventoryTransactionLot`. FEFO allocator for tracked `out` (expiry first, no-expiry last, then oldest; skips QUARANTINED/RECALLED/expired unless `allowSellExpired`; guarded decrement + link + weighted cost + DEPLETED). Tracked `in` creates a lot. `POST /stock/receive` receiving service (idempotent, tracked creates lot, untracked no lot), `GET /stock/invariants` (owner/manager), `GET /stock/backfill/preview` + `POST /stock/backfill` (owner): CHEMIST opening-lot backfill with dry run (keeps old batches, one UNTRACKED-OPENING lot for the difference, normalises quantityReceived, enables LOT_EXPIRY). Legacy chemist batch path skipped for tracked variants. 15 unit + 6 e2e tests |
| 3 | Pack levels | ✅ Done | migration `20261229020000_add_pack_levels`: PackagingUnit `parentLevelId` (self relation), `unitsPerParent`, `canSell/canBuy/canCount`; legacy rows stay base levels (quantityPerUnit absolute). Pure helpers `computePackLevelBaseQuantities` (validates cycles / positive integer factors / missing parent) + `formatMixedQuantity`. `PackLevelsService` + `GET /stock/pack-levels/:variantId`, `POST /stock/pack-levels` (owner/manager; one base level per variant, duplicate names rejected), `GET /stock/pack-levels/barcode/:code`. `StockLotsService.receive` and `TransactionsService.create` accept `packLevelId`, convert entered count → base units, honour canBuy/canSell, store `enteredQuantity` + `enteredPackLevelId`; pack `sellingPrice` used per base unit when no tier price. 5 unit + e2e capsule→can→box scenario |
| 4 | Products + receiving UX | ◐ In progress | `Product.brand` (migration `20261229030000_add_product_brand`, CreateProductDto, product create); ReceiveStockSheet now lot-aware: calls `POST /stock/receive`, pack level uses `packLevelId` (baseQuantity fallback quantityPerUnit), tracked variants collect lot / expiry (required for LOT_EXPIRY) / unit cost / supplier; frontend types extended (trackingMode, baseUnit, pack hierarchy fields, brand) + receiveStock helper. Remaining: add-variant/add-batch shortcuts, refreshed matching offers, brand edit UI, assistant tools on the new flows, merge tool (deferred F2) |
| 5 | Analytics engine | ◐ In progress (core service + endpoints done) | `StockAnalyticsService` + `GET /stock/analytics/products/:productId`, `/analytics/brands/:brand`, `/analytics/overview`. EAT day windows today/7d/30d/90d with previous equal period & change%; units sold from SALE ledger `quantityChange`, revenue from `netRevenue` snapshot, COGS from `costOfGoods`, gross profit/margin; velocity, days of cover, sell-through, reorder point, ABC (80/15/5 cumulative), movement class, revenue/gross-profit share, rank; `includesEstimated` flag; staff responses redact finance fields; org isolation. Remaining: projected waste, optional rollup, backfill of legacy estimated snapshots, page wiring |
| 6 | Pages | ◐ In progress (dedicated product + brand pages shipped) | `services/stock-analytics.service.ts` (types, getters, `formatChangePct`, `coverSentence`); shared `StockPaceCards` (today/7d/30d/90d, change %, includes-estimates, finance-aware); **`/inventory/[productId]`** page: header chips (on hand, days cover, movement, ABC), pace cards, business outlook (sell-through, ABC, rank, revenue/GP share, reorder point, 30-day margin, cover sentence), staff finance note, brand link; **`/inventory/brands/[brand]`** page: rolled-up pace + outlook + product links; ProductCard name links to the product page. Remaining: overview upgrade (7-day pace/trend/expiry filters), lots/pack-levels/movements sections, charts, full a11y/theme pass |
| 7 | Alerts and actions | ◐ In progress (actions + computed alerts done) | Lot override (`lotId`) in StockMovementService; `POST /stock/lots/:lotId/write-off` (WASTAGE, defaults EXPIRED, lot DEPLETED) and `PATCH /stock/lots/:lotId/status` (ACTIVE/QUARANTINED/RECALLED/EXPIRED). `StockAlertsService` + `GET /stock/alerts`: NEAR_EXPIRY (lots ≤30 days), LOW_COVER (on hand ≤ 30-day velocity × (lead+3)), DEAD_STOCK (on hand, no sale in 60 days), PROJECTED_WASTE (FEFO walk of velocity × days to expiry × cost); value fields finance-gated. Remaining: creating Alert rows/push notifications from these alerts (currently computed on read), return-to-supplier, assistant questions, category-specific expiry thresholds |
| 8 | Harden and release | ◐ In progress (feature flag wired) | `StockAccessService` + `STOCK_LOTS_FLAG = 'stock_lots'` (off by default; ORGANIZATION > BUSINESS_TYPE > GLOBAL, stable rollout bucket); `StockEnabledGuard` on all new `/stock/*` endpoints; ungated `GET /stock/availability`. Still to do: nightly invariant job, load/soak, production dry-run, staged rollout, runbook, materialised EXPIRED job |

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

- **2026-12-29 — Layer 1 (slice 2)**: remaining call sites moved onto
  `StockMovementService`:
  - `TableOrdersService.closeOrder` — each aggregated ingredient deduction is
    `direction:'out'`, passes `insufficientStockMessage` (`Insufficient stock
    for <name>`), inside the existing interactive transaction. Module imports
    `StockMovementModule`.
  - `BookingsService.addConsumption` — `direction:'out'` with `extra.bookingId`;
    the stale pre-check was removed and a movement guard rejection is mapped to
    the existing `ConflictException('Not enough stock…')`; `BookingsModule`
    imports `StockMovementModule`.
  - `EquipmentService.issue` — `direction:'out'` with `extra.subscriberId`,
    `extra.workOrderId`; early check kept for the no-transaction fast fail;
    `IspModule` imports `StockMovementModule`.
  - `StockBatchesService.create` — batch create keeps `inventoryItem.findFirstOrThrow`
    org check, then `direction:'in'` PURCHASE movement (was a raw increment with
    no ledger row; now writes one). `StockBatchesModule` imports
    `StockMovementModule`.
  - Spec harnesses updated (injected movement service, added lock/`$queryRaw` and
    transaction mocks; two quantity-shape assertions updated from decrement/
    increment to the new absolute guarded update): table-orders **12/12**,
    bookings **16/16**, equipment **8/8**, stock-batches **7/7**.
  - Still remaining in Layer 1: opening quantities written by inventory
    **creation** paths (`inventory.service.ts` `create()` variants,
    `addVariant`, also the new variant inside product reconciliation) and the
    unused `inventory.repository.ts` helpers; then the concurrency e2e + full
    gates.

- **2026-12-29 — Layer 1 completed**:
  - Creation paths moved to zero-create + opening movement:
    `addVariant` (create quantity 0, then `direction:'in'` ADJUSTMENT with
    reason `Opening stock for new inventory variant`, actor/source preserved,
    returns merged final qty/status); new variant inside `create()` product
    reconciliation; new-product creation creates variants at quantity 0 then
    records opening movements for the returned variants (returned variant
    quantities updated in-memory for the response). The only remaining
    `inventoryItem.update` calls are metadata-only (tax fields, packaging,
    soft delete, zero-restock metadata); `inventory.repository.ts` is unused
    production-dead code (only its spec uses it).
  - New `apps/backend/test/stock-movement.e2e-spec.ts` (real Postgres):
    1) **50 concurrent SALE requests for 10 units → 10×201, 40×400, final
       quantity 0, 10 ledger rows, `quantityAfter` covers 0..9, total change
       −10** (row lock serializes; guard prevents oversell).
    2) same `clientRequestId` sent twice → one ledger row, quantity decremented
       once, both responses `newQuantity: 7`.
    3) snapshot: `unitPrice=120`, `unitCost=90`, `costOfGoods=180`,
       `enteredQuantity=2`, `netRevenue>0`, `isEstimated=false`; changing the
       item's price to 999 does not rewrite the ledger row.
    4) single sale larger than stock → 400, quantity unchanged, no ledger.
  - Migration applied to local test DB `hf-pg-test` only
    (`DATABASE_URL`/`DIRECT_URL` explicitly local). New e2e **4/4**.
  - Full gates (Layer 1): `format:check` ✅ · `lint` ✅ (0 errors) · all
    typechecks ✅ · theme 14/14 + generated CSS unchanged ✅ · frontend
    **570/570** · admin 12/12 ✅ · backend unit **1086/1087** (only pre-existing
    `gateway-config.spec.ts:87`) · backend e2e **68/68** (6 suites incl. new
    stock-movement 4) · `pnpm build` 5/5 ✅.

- **2026-12-29 — Layer 2 slice 1 (schema + FEFO allocator + expiry)**:
  - Additive migration `20261229010000_add_stock_lots` (rollback = drop the
    new table / enum types and new nullable/defaulted columns). Prisma client
    regenerated. Nullable `StockBatch.expiryDate` required null-safe fixes in
    `alerts.service` (EXPIRY_RISK) and `chemist-assistant-tools`; legacy
    chemist batch deduction now only runs when `trackingMode === NONE`.
  - `StockMovementService` lock query also reads `tracking_mode` +
    `allow_sell_expired`. Tracked variants: `out` allocates FEFO across ACTIVE
    lots (expiry earliest first, null expiry last, then receivedAt oldest),
    skips QUARANTINED/RECALLED; expired lots skipped unless `allowSellExpired`
    (no eligible lot → `Cannot sell expired stock — write it off instead`);
    per-lot guarded `updateMany` decrement + `InventoryTransactionLot` link +
    `DEPLETED` status at zero; ledger gets weighted `unitCost` and
    `costOfGoods` (e.g. 100@40 + 50@50 → 43.33, 6500). Tracked `in` requires
    `receivedLot` (creates ACTIVE lot with `quantityReceived`, `unitCost`,
    supplier, note, `receiptTransactionId`, plus link; LOT_EXPIRY requires an
    expiry date); tracked `set` refused.
  - Unit: stock-movement spec **15/15** (added: FEFO cost split, expired
    blocked, allowSellExpired, quarantined skipped, receive lot+link, expiry
    required / lot details required, set refused); transactions spec 12/12.
  - New `test/stock-lots.e2e-spec.ts` **3/3** on real Postgres: receive
    100 @40 (Jan) + 100 @50 (Feb), sell 150 → Jan → 0/DEPLETED, Feb → 50,
    ledger qty 200→50, unitCost 43.33, costOfGoods 6500, two lot links 100+50,
    sum of lots == item quantity; expired lot sale → 400 and untouched; missing
    expiry on LOT_EXPIRY receipt rejected. Local DB migrated with explicit
    local `DATABASE_URL`/`DIRECT_URL`.
  - Not yet: receiving service/API, invariant checker, backfill + dry run,
    expiry status job. Full gates after the receiving/backfill pieces.

- **2026-12-29 — Layer 2 completed**:
  - `StockLotsService` + `POST /stock/receive` (`ReceiveStockDto`): verifies the
    variant is in the caller's org, records a `PURCHASE` movement via the
    movement service; tracked variants get an ACTIVE lot + link, untracked
    variants just get the running quantity; returns `{success, newQuantity,
    transactionId, lot}`; `clientRequestId` makes receipts idempotent.
  - `StockInvariantsService` + `GET /stock/invariants` (OWNER/MANAGER): per item
    `LEDGER_MISMATCH` (sum of quantityChange ≠ quantity), tracked
    `LOT_MISMATCH` (sum lot remainders ≠ quantity), `NEGATIVE_LOT`. Returns
    `{checked, violations}` — reports, never throws.
  - `StockBackfillService` + `GET /stock/backfill/preview` (owner/manager dry
    run) and `POST /stock/backfill` (owner): for CHEMIST orgs sets target
    LOT_EXPIRY, keeps existing StockBatch rows, adds one `UNTRACKED-OPENING`
    (or `OPENING`, using item batchNumber/expiryDate/costPrice) lot for
    `quantity − batch total`, normalises `quantityReceived`; negative
    differences are reported and skipped. Preview writes nothing. Non-chemist
    orgs are not eligible in this release.
  - e2e `stock-lots` **6/6** (new: tracked receive → lot fields + PURCHASE
    ledger + link, idempotent receipt retry, invariant clean + STAFF 403;
    untracked receive creates no lot; chemist backfill preview → apply →
    LOT_EXPIRY enabled, 3 lots summing to quantity 10, no LOT_MISMATCH).
  - Remaining Layer 2 follow-ups: materialised EXPIRED status job (expired lots
    are already skipped dynamically by date), non-chemist opt-in backfill,
    daily/category expiry thresholds.
  - Full gates (Layer 2): `format:check` ✅ · `lint` ✅ (0 errors) · all
    typechecks ✅ · theme 14/14 + generated CSS unchanged ✅ · frontend
    570/570 · admin 12/12 · backend unit **1093/1094** (only pre-existing
    `gateway-config.spec.ts:87`) · backend e2e **74/74** (7 suites) ·
    `pnpm build` 5/5 ✅.

- **2026-12-29 — Layer 3 (pack levels)**:
  - Additive migration `20261229020000_add_pack_levels` (drop the 3 flags /
    columns / self FK to roll back). Existing flat PackagingUnit rows remain
    valid base levels; no destructive data migration.
  - Helpers in `pack-levels.ts`: computes absolute base quantity per level
    (base = quantityPerUnit; child = unitsPerParent × parent), rejects cycles,
    zero/negative/non-integer factors and missing parents; `formatMixedQuantity`
    renders e.g. 7020 base → `4 box + 21 can`.
  - `PackLevelsService`: `list` (with baseQuantity per level),
    `create` (name uniqueness, parent must belong to the variant, one base
    level per variant, nested requires unitsPerParent, base requires
    quantityPerUnit, computed quantityPerUnit stored), `resolveBaseQuantity`,
    `findByBarcode`. Endpoints: `GET /stock/pack-levels/:variantId`,
    `POST /stock/pack-levels` (owner/manager), `GET /stock/pack-levels/barcode/:code`.
  - Conversion wired into receiving (`StockLotsService.receive`) and selling/
    purchasing (`TransactionsService.create`): `packLevelId` + count →
    baseQuantity; `canBuy`/`canSell` honoured; ledger stores entered count and
    enteredPackLevelId; tax snapshot receives base quantity; pack sellingPrice
    becomes per-base unit price when no tier price applies; tier rules still
    match the entered count.
  - Unit `pack-levels.spec` **5/5**; e2e stock-lots now **7/7** (capsule→can 60→
    box 24 cans = 1440: create levels, reject second base & zero factor,
    barcode lookup returns baseQuantity 1440, receive 5 boxes → 7200, sell 3
    cans → 7020, ledger enteredQuantity/packLevelId, mixed display
    `4 box + 21 can`, invariants clean).
  - Full gates (Layer 3): `format:check` ✅ · `lint` ✅ (0 errors) · all
    typechecks ✅ · theme 14/14 + generated CSS unchanged ✅ · frontend
    570/570 · admin 12/12 · backend unit **1098/1099** (only pre-existing
    `gateway-config.spec.ts:87`) · backend e2e **75/75** (7 suites) ·
    `pnpm build` 5/5 ✅.

- **2026-12-29 — Layer 4 slice 1 (brand + lot-aware receiving sheet)**:
  - Additive migration `20261229030000_add_product_brand` (`products.brand`
    nullable); `CreateProductDto.brand`; product create writes it; frontend
    Product type gains `brand?`.
  - `ReceiveStockSheet` (mobile inventory receive flow) no longer logs a raw
    PURCHASE via `/transactions` (which multiplied pack quantity by hand and
    would reject tracked variants): it calls the new `POST /stock/receive` via
    `receiveStock()`. Pack selection now sends `packLevelId` (server converts);
    the preview uses `baseQuantity ?? quantityPerUnit`. For tracked variants
    (trackingMode ≠ NONE) the sheet asks for lot / batch number, expiry date
    (required for LOT_EXPIRY), unit cost per base unit and supplier, sending
    them as `receivedLot` through the API. Untracked variants keep the same
    simple quantity flow.
  - Frontend `InventoryItem` / `PackagingUnit` types extended with trackingMode,
    baseUnit, allowSellExpired, leadTimeDays and pack hierarchy flags +
    baseQuantity.
  - Typecheck backend + frontend pass; migration applied to local `hf-pg-test`.
  - Remaining Layer 4: add-variant/add-batch shortcuts, matching offers,
    brand edit UI, assistant tools, merge deferred.

- **2026-12-29 — Layer 5 slice 1 (analytics engine)**:
  - New `StockAnalyticsService` (`modules/stock/stock-analytics.service.ts`)
    with `GET /stock/analytics/products/:productId`,
    `GET /stock/analytics/brands/:brand`, `GET /stock/analytics/overview` on
    the existing stock controller (any authenticated member; finance fields
    gated by `canViewFinance` resolved from membership permissions).
  - EAT midnight boundaries (UTC+3) for today / 7 / 30 / 90-day windows, each
    with the previous equal period and change% for units / revenue / gross
    profit. Units = sum |quantityChange| on SALE; revenue = sum `netRevenue`;
    COGS = sum `costOfGoods`; gross profit = revenue − COGS; margin%; average
    daily sales = units / window days. `includesEstimated` true when any row
    is estimated or has no revenue snapshot.
  - Outlook: on-hand (Σ variant quantity), days of cover = onHand / (30-day
    units ÷ 30) or null when no recent sales, sell-through %, reorder point =
    30-day velocity × (leadTimeDays + 3 safety days), ABC by 90-day revenue
    cumulative (A ≤80%, B next 15%, C rest), movement class from 30-day
    velocity percentiles (+ DEAD when stock exists and no sales in 60 days),
    revenue share and gross-profit share against org 30-day totals, ranked
    position among org products.
  - Staff responses are **redacted**: period objects omit revenue, COGS, gross
    profit, margin and their change%; outlook omits share/rank/ABC/margin.
    Overview exposes `includeFinance` and only includes `revenue7d` when true.
  - `test/stock-analytics.e2e-spec.ts` **4/4** golden dataset: today 2 units /
    revenue 200 / GP 100 / margin 50 / avgDaily 2; 7d 6 units / 600 / COGS 300
    + includesEstimated; 30d 12 units / 1200, previous 800 → +50%; 90d 20 /
    2000, previous 1000 → +100%; outlook onHand 100, daysOfCover 250,
    sellThrough 10.71, reorderPoint 2.4, rank 1, ABC A, revenueSharePct 100;
    STAFF sees units/cover only (no finance keys); brand rollup; overview;
    foreign org → 404.
  - Still open in Layer 5: projected waste, optional daily rollup table,
    backfilling estimated snapshots on legacy rows, slow-query check; and
    Layer 6 page wiring (dedicated product/brand pages).

- **2026-12-29 — Layer 6 slice 1 (product + brand analytics pages)**:
  - Backend product outlook now also returns 30-day `marginPct` (finance-gated
    with the rest of the outlook).
  - Frontend `stock-analytics.service.ts`: typed responses + getters for
    product/brand/overview + `formatChangePct` / `coverSentence` helpers.
  - Shared `StockPaceCards`: Today / 7 / 30 / 90 days with units, average per
    day, revenue + revenue change (finance roles), unit change % and an
    "includes estimates" tag.
  - New route **`/inventory/[productId]`**: back link, name/brand/category,
    chips (on hand, days of cover, movement class, ABC for finance roles),
    pace cards, business outlook (cover sentence, on hand, days of cover,
    sell-through, movement, ABC, revenue rank, revenue share, GP share,
    reorder point, 30-day margin), staff note that cost/margin/share are
    hidden, brand link; loading / error / empty states.
  - New route **`/inventory/brands/[brand]`**: rolled-up pace cards, outlook
    (on hand, days of cover, sell-through) and linked product list.
  - `ProductCard` product name links to `/inventory/[productId]`
    (`stopPropagation` keeps existing card click behaviour).
  - New frontend helper spec (3 tests) → frontend **573/573** (67 files) ·
    `pnpm build` 5/5 · format ✅ · lint ✅ · backend + frontend typecheck ✅ ·
    stock-analytics e2e rerun **4/4**.
  - Remaining Layer 6: inventory overview upgrade (7-day pace/trend/ABC/expiry
    filters), per-variant lots / pack levels / movements sections on the
    product page, lazy charts, full keyboard/screen-reader/theme pass.

- **2026-12-29 — Layer 8 slice 1 (stock_lots feature flag)**:
  - `StockAccessService` resolves the `stock_lots` flag exactly like the chat
    flag: ORGANIZATION > BUSINESS_TYPE > GLOBAL scope, stable SHA-256 rollout
    bucket, off by default when no row exists; exposes `isEnabled` /
    `assertEnabled`.
  - `StockEnabledGuard` applied to `StockController` (all pack-level, receive,
    invariants, backfill, analytics routes) → 403 when the org's flag is off.
  - Ungated `StockAvailabilityController` → `GET /stock/availability` returns
    `{enabled}` so the UI can hide the feature.
  - Existing inventory / transactions endpoints are untouched and keep working
    with the flag off (trackingMode defaults to NONE).
  - e2e: both stock specs now create a GLOBAL enabled flag in `beforeEach`;
    new gating test in stock-lots — with the flag removed availability is
    `{enabled:false}` and `/stock/receive` + `/stock/analytics/overview` return
    403; adding an ORGANIZATION-scoped flag makes availability true and receive
    201. stock-lots **8/8**, stock-analytics **4/4**, backend typecheck ✅.
  - Still open (Layer 8): nightly invariant job + alerts, load/soak, production
    dry-run, staged rollout, runbook; materialised EXPIRED status job.

- **2026-12-29 — Layer 7 slice 1 (write-off / quarantine actions)**:
  - `StockMovementInput.lotId` explicit lot override: allocation filters to that
    lot; status filter is bypassed for the explicit lot; expired lots are
    blocked only for SALE (unless `allowSellExpired`), so WASTAGE write-offs of
    expired stock succeed.
  - `StockLotsService.writeOffLot` + `POST /stock/lots/:lotId/write-off`
    (OWNER/MANAGER): requires the variant to be lot-tracked, quantity > 0;
    records a WASTAGE movement for the whole remaining lot through the movement
    service with the lot override, reason (default `EXPIRED`); the allocator
    marks the lot DEPLETED and writes the lot link.
  - `StockLotsService.updateLotStatus` + `PATCH /stock/lots/:lotId/status`
    (OWNER/MANAGER): ACTIVE | QUARANTINED | RECALLED | EXPIRED, no quantity
    change; quarantined lots are skipped by SALE allocation and re-activating
    restores selling.
  - e2e stock-lots **10/10** (new: expired lot write-off → WASTAGE reason
    EXPIRED quantityChange −8, item quantity 0, lot DEPLETED, transaction-lot
    link; quarantine → sale 400, re-activate → sale 201, quantity 9).
    Backend typecheck ✅.
  - Remaining Layer 7: alerts (near-expiry, low cover, dead stock, projected
    waste) through the existing alerts + push systems; return-to-supplier;
    assistant stock questions.

- **2026-12-29 — Layer 7 slice 2 (computed stock alerts)**:
  - `StockAlertsService.list` + `GET /stock/alerts` (flag-gated, any member):
    returns `{generatedAt, includeFinance, counts, alerts}` with kinds
    NEAR_EXPIRY (ACTIVE lots with stock expiring within 30 days, daysLeft can be
    negative), LOW_COVER (on hand ≤ 30-day velocity × (leadTimeDays ?? 3 + 3
    safety days) and velocity > 0), DEAD_STOCK (on hand and no SALE in 60
    days), PROJECTED_WASTE (FEFO walk: cumulative sales capacity velocity ×
    daysLeft consumed by earlier lots, unsold remainder × lot cost). Values are
    only included for users with `canViewFinance`.
  - e2e stock-lots **11/11** (new: tracked item with 10 units expiring in ~5
    days → nearExpiry 1, deadStock 1, projectedWaste 1, lot value 100 for
    owner; staff response omits `value`, includeFinance false). Backend
    typecheck ✅.
  - Still open: persist these as Alert rows / push through the existing alerts
    system (currently computed on read), return-to-supplier flow, assistant
    stock questions, category-specific expiry thresholds.

## Final status — goal round 12 (2026-12-29)

- **Implemented & verified in code:** Layer 0 audit + decisions; Layer 1 safe StockMovementService (row locks, guarded writes, idempotency, snapshots, all writers routed, 50-parallel-sale e2e); Layer 2 lots (FEFO across all verticals, expiry blocking/allowSellExpired, receiving API, invariant checker, CHEMIST opening-lot backfill with dry-run, lot links, weighted lot cost); Layer 3 pack levels (hierarchy, conversions, barcode lookup, receive/sell by pack level, mixed display); Layer 4 partial (Product.brand, lot-aware ReceiveStockSheet); Layer 5 analytics engine (EAT windows today/7d/30d/90d + previous comparison, revenue/COGS/GP/margin, velocity, days of cover, sell-through, reorder point, ABC, movement class, revenue/GP share, rank, includesEstimated, staff redaction, brand rollup, overview); Layer 6 partial (`/inventory/[productId]` and `/inventory/brands/[brand]` pages, pace cards, outlook, ProductCard link); Layer 7 partial (lot override, write-off, quarantine/recall/re-activate, computed stock alerts); Layer 8 partial (`stock_lots` flag + guard + availability, additive migrations, checks).
- **Final full gates:** format:check pass · lint pass (0 errors) · all typechecks pass · theme 14/14 + generated CSS unchanged · frontend 573/573 · admin 12/12 · backend unit 1098/1099 (only the pre-existing gateway-config.spec.ts:87 allowlist failure) · backend e2e 83/83 (8 suites) · pnpm build 5/5.
- **Migrations added (all additive):** 20261229000000_stock_movement_safe, 20261229010000_add_stock_lots, 20261229020000_add_pack_levels, 20261229030000_add_product_brand (applied to local hf-pg-test only; production not touched).
- **Residual / follow-ups (not done in this build):** Layer 4 — add-variant / add-batch shortcuts, refreshed matching offers, brand edit UI, assistant tool wiring, duplicate merge (deferred F2); Layer 6 — overview page upgrade (7-day pace/trend/ABC/expiry filters), per-variant lots / pack levels / movements sections on the product page, lazy charts, full keyboard/screen-reader/theme pass; Layer 7 — persisting computed alerts as Alert rows + push, return-to-supplier, assistant stock questions, category expiry thresholds; Layer 8 — nightly invariant job/alerting, load/soak tests, production-copy dry run, staged rollout to orgs via stock_lots flag, support runbook; materialised EXPIRED status job; non-chemist opt-in backfill.
- Rollback: tag `pre-stock-upgrade-backup` at a2966fe; each migration is additive (drop new tables/columns/enums to revert).

- **2026-12-29 — Layer 6 slice 2 (product detail: variants, lots, pack levels, movements)**:
  - New gated endpoints: `GET /stock/lots?itemId=` (lots in FEFO order with `daysLeft`, quantities, status, cost, supplier) and `GET /stock/movements?itemId=|productId=` (newest 100 ledger rows with item and `lotLinks` → lot batch/expiry). `productPerformance` now returns `variants[]` (id, name, unit, quantity, reorderThreshold, leadTimeDays, sellingPrice, costPrice only for finance roles, packaging with computed `baseQuantity`, flags, barcode, sellingPrice).
  - `/inventory/[productId]` now renders a **Variants, lots & pack levels** section (per-variant stock/reorder, sell/cost for finance roles, pack chips "box = 24 … · barcode", per-variant lot list with expiry + days left + remaining + status) and a **Recent movements** ledger (type, item, qty change, reason, lot batch links). Detail fetches are supplementary and fail soft.
  - Frontend types/getters: `getStockLots`, `getStockMovements`, `ProductStockVariant`, `StockLot`, `StockMovementRow`.
  - e2e: stock-lots still 11/11 (FEFO test now also asserts `/stock/lots` returns 2 lots with daysLeft and the sale movement has 2 lot links + item name), stock-analytics 4/4 (owner sees variant stock/price/cost 100/120/90; staff variant has no costPrice). Backend+frontend typecheck ✅, format/lint ✅, frontend 573/573, build 5/5.
  - Remaining Layer 6: inventory overview upgrade (7-day pace/trend/ABC/expiry filters), lazy charts, full keyboard/screen-reader/theme pass.

- **2026-12-29 — Layer 6 slice 3 (inventory overview insights panel)**:
  - New `StockInsightsPanel` rendered on `/inventory`: checks `GET /stock/availability` first and renders nothing when `stock_lots` is off or there are no products; otherwise loads `GET /stock/analytics/overview` and shows the top 8 products by 7-day sales with units sold, days of cover, ABC letter (finance roles) and movement-class chip. Filter chips: All / Low cover (daysOfCover < 7) / Dead stock (movementClass DEAD) / ABC A (finance only). Each row links to `/inventory/[productId]`. Fail-soft: errors hide the panel.
  - Frontend helper `getStockAvailability` added.
  - Frontend typecheck ✅ · format:check ✅ · lint ✅ · frontend 573/573 · build 5/5 ✅.
  - Remaining Layer 6: lazy trend charts, fuller keyboard/screen-reader/theme pass; product overview expiry badge/filter still to wire.

- **2026-12-29 — Layer 7 slice 3 (alert persistence + auto-resolve)**:
  - Migration `20261229040000_add_stock_waste_alert_type` adds `STOCK_WASTE` to AlertType. `StockAlertsService.syncAlerts` + `POST /stock/alerts/sync` (OWNER/MANAGER): groups computed alerts per item+kind, upserts Alert rows keyed (organizationId,itemId,type) — NEAR_EXPIRY→EXPIRY_RISK (CRITICAL if already expired), LOW_COVER→LOW_STOCK, DEAD_STOCK→DEAD_STOCK, PROJECTED_WASTE→STOCK_WASTE; reopens on update, auto-resolves UNRESOLVED rows of those four types whose condition has cleared. Returns `{synced, resolved}`.
  - e2e stock-lots 11/11 (extended alerts test: sync creates 3 Alert rows DEAD_STOCK/EXPIRY_RISK/STOCK_WASTE, writing off the only lot then sync → synced 0, resolved 3, all RESOLVED). Backend typecheck ✅, migration applied to local hf-pg-test only.
  - Still open for alerts: sending push notifications for these synced rows (existing AlertsService upsertAlert path owns push; sync writes Alert rows only), scheduled sync, return-to-supplier flow, assistant questions.

- **2026-12-29 — Layer 8 slice 2 (expired-lot pass + invariant maintenance)**:
  - `StockMaintenanceService` + `POST /stock/maintenance/run` (OWNER/MANAGER, flag-gated): marks ACTIVE lots with quantity > 0 whose expiryDate has passed as EXPIRED (quantities untouched), then runs `StockInvariantsService.checkOrganization` and returns `{expiredLots, invariants}`. Designed to be called by an external scheduler/cron (no in-process cron wired yet).
  - `StockAlertsService` near-expiry query now includes EXPIRED lots with stock, so expired stock still appears as an alert (lot can be written off).
  - e2e stock-lots 12/12: an expired ACTIVE lot becomes EXPIRED with quantity 6 intact after maintenance; invariants clean (`checked 1, violations []`); the lot still appears in NEAR_EXPIRY alerts. Backend typecheck ✅.
  - Remaining hardening: wire a scheduler/cron for maintenance + alert sync, nightly invariant alerts, load/soak tests, production dry-run, staged rollout via stock_lots flag, runbook.

- **2026-12-29 — Layer 8 slice 3 (nightly scheduler + runbook)**:
  - `StockMaintenanceService.nightly` `@Cron('0 0 * * *', { timeZone: 'Africa/Nairobi' })`: loops every organisation, skips those without `stock_lots`, then runs the EXPIRED-lot pass + invariant check and persists/auto-resolves stock alert rows via `StockAlertsService.syncAlerts`; per-org try/catch logs failures without stopping others. Uses the existing `@nestjs/schedule` (ScheduleModule registered via IspModule); e2e app does not start the scheduler.
  - New `docs/stock/RUNBOOK.md`: what the flag gates and how to enable/rollback (org/global + rollout %), migration list + production caveat (do not `migrate deploy` on prod due incomplete history), safe rollout checklist, nightly/manual jobs, endpoint reference, incident playbook (LOT/LEDGER mismatch, negative lot, oversell, bypass writers, expired-selling) and known gaps.
  - Backend typecheck ✅ · format:check ✅ · lint ✅.

- **2026-12-29 — Layer 7 slice 4 (push on alert transition)**:
  - `StockMovementModule` imports `NotificationsModule`; `StockAlertsService` optionally injects `NotificationsService`. During `syncAlerts`, the existing Alert row status is read first; when the condition transitions to active (no row → created, or a RESOLVED row re-opens) it sends `sendPushToOrganization(orgId, {title, body: description, url:'/inventory'})`. Subsequent syncs of an already-UNRESOLVED alert do not re-push. Failures are swallowed (`.catch`) so alert sync never fails on push.
  - e2e stock-lots 12/12 still pass with NotificationsModule loaded; backend typecheck ✅. (Push delivery itself has no VAPID in tests → sender no-ops, consistent with existing alerts push coverage.)

- **2026-12-29 — Layer 7 slice 5 (return to supplier)**:
  - `ReturnToSupplierDto` + `StockLotsService.returnToSupplier` + `POST /stock/lots/:lotId/return-to-supplier` (OWNER/MANAGER, flag-gated): for a lot-tracked lot with stock, returns the requested quantity (defaults to the whole remaining lot) as a `RETURN` movement with the explicit lot override, reason defaults `RETURN_TO_SUPPLIER`; validates quantity > 0 and ≤ remainder; explicit-lot path allows it on expired/quarantined stock; the lot auto-depletes when empty.
  - e2e stock-lots 13/13: receive 10 → return 3 (201 returned 3, newQuantity 7, lot ACTIVE, RETURN ledger −3 reason RETURN_TO_SUPPLIER, one lot link qty 3) → return 99 rejected 400 → return remainder 7 → lot 0 DEPLETED, item 0. Backend typecheck ✅.

## Continuation status — 2026-12-29 (residual work delivered)

- Product page detail sections + endpoints: `GET /stock/lots`, `GET /stock/movements`, analytics `variants[]` with packaging/baseQuantity; product page shows Variants/lots/pack levels + Recent movements.
- Inventory overview: `StockInsightsPanel` on `/inventory` (availability-gated, top 8 by 7-day sales, days of cover, ABC for finance, movement class; filters All/Low cover/Dead stock/ABC A).
- Alerts: `STOCK_WASTE` alert type migration; `POST /stock/alerts/sync` persists Alert rows (NEAR_EXPIRY→EXPIRY_RISK, LOW_COVER→LOW_STOCK, DEAD_STOCK→DEAD_STOCK, PROJECTED_WASTE→STOCK_WASTE), auto-resolves cleared conditions, push notification on transition to active via NotificationsService.
- Actions/maintenance: return-to-supplier (RETURN movement, lot override), EXPIRED-lot pass + invariant check (`POST /stock/maintenance/run`), nightly @Cron at Africa/Nairobi midnight for flag-enabled orgs incl. alert sync; `docs/stock/RUNBOOK.md`.
- **Final gates after continuation:** backend unit 1098/1099 (only pre-existing gateway-config failure), backend e2e **85/85 (8 suites)**, frontend 573/573, admin 12/12, theme 14/14, all typechecks, format:check, lint (0 errors), pnpm build 5/5.
- **Still open:** assistant stock questions/tool wiring; Layer 4 add-variant/add-batch shortcuts, matching offers, brand edit UI, duplicate-merge (deferred); lazy trend charts + fuller a11y/theme pass; load/soak tests, production-copy dry run, staged rollout. All additive migrations applied to local hf-pg-test only — production untouched.

- **2026-12-29 — Production rollout step 0 + step 1 (user-approved plan)**:
  - Fresh backup before changes: E:\LEINTUM\backups\prod-pre-stock-migrations-20261229180717.dump (619,301 bytes, pg_dump 17 custom, pg_restore --list 1101 entries; server is PG17.6 so used postgres:17-alpine).
  - Restored backup into a local PG17 production copy; applied the 5 additive stock migrations there first, then to production in one transaction via DIRECT_URL (verified lot table + STOCK_WASTE enum). Copy/containers cleaned up afterwards.
  - Dry-run on copy and production identical: 25 orgs, 6 CHEMIST; 17 active chemist items → 17 opening lots (10,756 units); **0 unexplained differences**; 0 tracked-lot mismatches; 0 negative lots; 182 pre-existing legacy ledger-vs-quantity mismatches (documented legacy baseline).
  - Enabled stock_lots ORGANIZATION-scoped (enabled, rollout 100, updated_by stock-rollout-step1) for 13 orgs: Daniel Mutai-owned Spacefix/test orgs (Dans, 9 Simulated #9625 orgs incl. Simulated Chemist, Jeleen Store) + shop_test. **No GLOBAL stock_lots flag.** Details + ids in docs/stock/ROLLOUT.md.
  - Next per plan: observe ≥1 week, then one/two friendly CHEMIST orgs (flag + backfill preview/apply), then global 10% → 50% → 100% weekly; zero new invariant violations/tracked mismatches/negative lots and no oversell required; stock_lots.enabled=false is instant off-switch.

- **2026-12-29 — Priority d/a: assistant write-tool audit + local load/soak harness**:
  - **Assistant write-tool audit (correctness check):** grep across `apps/backend/src/modules/assistant` shows stock-changing write tools call ONLY `transactions.create` (routes the stock write through StockMovementService), `inventory.create`, `inventory.addVariant`, `inventory.updateVariant` (all route through the movement service now); `inventory.addPackagingOption` is metadata only (no quantity) and `inventory.deleteVariant` is a soft delete; `businessTransactions.createBusinessTransaction` never touches inventory. No assistant code writes `inventoryItem.quantity`, `stockBatch` or calls legacy `deductFifo` directly. Conclusion: all assistant stock writes go through the single movement service.
  - **`apps/backend/test/stock-load.e2e-spec.ts`** — local load/soak harness, skipped unless `STOCK_LOAD=1` (uses the e2e auth stub + a throw-away org; never production). Tunables: `STOCK_LOAD_USERS` (20), `STOCK_LOAD_CONCURRENCY_MS`, `STOCK_LOAD_SOAK_MS`, `STOCK_LOAD_RPS` (5). Scenarios: 50 parallel sales of 1 on 10 units; N concurrent users selling for the duration; soak at ~RPS. Run: `STOCK_LOAD=1 pnpm --filter backend test:e2e -- stock-load`.
  - **Local run (short durations)**: 50-parallel → ok=10 rejected=40 qtyAfter=0; 20 users for 6.1 s → 706 requests, 0 failed, p95 402 ms; soak 8.0 s at 5.00 rps → 40 ok, 0 failed, p95 17 ms. Full 10-minute concurrency + 1-hour soak left to the user on staging (no staging credentials requested; script never targets production).

- **2026-12-30 — GLOBAL LAUNCH (user override)**: stock_lots GLOBAL enabled, rollout 100, updated_by stock-global-launch-2026-12-30 (14 enabled rows incl. 13 org-scoped); CHEMIST backfill applied in production for all 6 chemist orgs → 17 items LOT_EXPIRY, 17 opening lots (10,756 units); idempotent retry after 5s tx timeout; verified tracked 17, lot-sum mismatches 0, negative lots 0, differences 0. Details docs/stock/ROLLOUT.md Step 2.

- **2026-12-30 — Shop & mini-mart lot tracking + API/UI**: PATCH /stock/tracking/:itemId (owner/manager; opening lot created when enabling; disable refused while stock remains in lots; 403 staff). Product page variant rows now have a Lot tracking select (canEditInventory). Backfill eligibility extended to CHEMIST+DUKA+MINI_MART; production backfill applied: 135 shop/mini-mart items -> LOT_EXPIRY, 132 opening lots (3,330 units), differences 0, lot-sum mismatches 0, negative lots 0. trackingMode included in analytics variants. stock-lots e2e 14/14 (after fixing test seeding). See ROLLOUT.md step 3.

- **2026-12-30 — CSS colour scheme on individual stock finance pages**: new `lib/stock-colours.ts` maps finance signals to theme status tokens (`--color-status-success/warning/critical/info`, neutral text token) — negative change critical, positive success, flat neutral; movement class FAST success / MEDIUM info / SLOW warning / DEAD critical; ABC A success / B warning / C neutral; days-of-cover <3 critical / <7 warning / else success; lot status and lot expiry proximity tones. Wired into StockPaceCards (units/revenue change), product page header chips (cover/movement/ABC), product lot rows (expiry text + status badge), StockInsightsPanel movement chips and brand page cover metric. All token-based, no hard-coded colours. Frontend typecheck/format/lint pass, frontend 573/573, build 5/5.

- **2026-12-30 — Stock insights section UX polish (A–E)**: (A) StockInsightsPanel list is now a bounded internal scroller (`max-h-[248px] overflow-y-auto overscroll-contain`, focusable, ~5 rows visible) with all products scrollable inside; rest of inventory stays in place. (B) Search input inside the panel filters by product name / brand / category plus the existing filter chips; count shows `N of M`. (C) StockPaceCards restructured: removed the Units-change footer line; finance cards now show `Revenue` label above the revenue figure with change % beside the label and the figure last; includes-estimates tag moved above revenue. (D) Added `StockPaceChart` (theme-token CSS bar chart of average units sold/day by window, today accent / 7d info / 30d success / 90d primary) on product and brand pages. (E) explicit `View insight →` label in each insights row and on each ProductCard. Frontend typecheck/format/lint pass · 573/573 tests · build 5/5.

- **2026-12-31 — Default variant naming + compact KES chart tags**: default variant created for a new product now takes the **given product name** (`inventory.service.create` fallback + assistant `create_inventory_item` fallback). Migration `20261231000000_rename_default_variants` renames legacy variants named Default (case-insensitive) to their parent product name; applied to production: **20 variants across 6 orgs renamed, 0 remaining Default**. New `lib/format-kes.ts` `formatCompactKes` (hundreds → exact `KES 450`; thousands → `KES 1.5k`/`KES 12k`; millions → `KES 1.3m`; zero → —) used by the six dashboard chart tag formatters (Chemist, Guest House, ISP, Restaurant, School, Wholesale) so small values no longer round to `KES 0k`. Frontend tests 576/576 (3 new), backend inventory + assistant-tools specs 65/65, typechecks/format/lint/build pass.
