# HisaFlow Stock Upgrade â€” Support Runbook

_Last updated: 2026-12-29. Companion to `docs/stock/PROGRESS.md`, `DECISIONS.md`, `FOUND_ISSUES.md`._

## 1. What is behind the flag

The stock upgrade is gated by the **`stock_lots`** feature flag (per organisation,
off by default; resolved ORGANIZATION > BUSINESS_TYPE > GLOBAL with a stable
rollout bucket). With the flag off, existing inventory and transaction endpoints
behave exactly as before. New `/stock/*` endpoints return 403; the UI hides the
insights panel and stock analytics pages fail gracefully.

Probe: `GET /stock/availability` â†’ `{ "enabled": true|false }`.

### Enabling for a test organisation
Insert/upsert a `feature_flags` row (`key='stock_lots'`, `scope='ORGANIZATION'`,
`scope_value=<orgId>`, `enabled=true`, `rollout_pct=100`). For a wider rollout use
`scope='GLOBAL'`, `scope_value=''` with `rollout_pct` 10 â†’ 50 â†’ 100. Precedence:
ORGANIZATION > BUSINESS_TYPE > GLOBAL. Rollback = set `enabled=false` (no data
change; written lots/analytics remain but new routes are blocked).

## 2. Database migrations (additive)

| Migration | Adds |
|---|---|
| `20261229000000_stock_movement_safe` | `inventory_transactions`: snapshot columns + `client_request_id` unique per org |
| `20261229010000_add_stock_lots` | enums `StockTrackingMode`, `StockBatchStatus`; `inventory_items.tracking_mode/base_unit/allow_sell_expired/lead_time_days`; extra `stock_batches` columns + nullable expiry; `inventory_transaction_lots` |
| `20261229020000_add_pack_levels` | `packaging_units` hierarchy columns + self FK |
| `20261229030000_add_product_brand` | `products.brand` |
| `20261229040000_add_stock_waste_alert_type` | `AlertType` value `STOCK_WASTE` |

**Production caveat:** production `_prisma_migrations` history is incomplete â€”
do NOT run `prisma migrate deploy` there. Apply the additive SQL deliberately
(targeted SQL / reviewed `db push`) exactly as was done for the chat tables.
Local/test: `DATABASE_URL` + `DIRECT_URL` must point at the test DB before
`prisma migrate deploy`.

Rollback of schema: drop the new tables/enums/columns (all additive; no existing
column was dropped or rewritten). Application rollback tag:
`pre-stock-upgrade-backup` (a2966fe).

## 3. Safe rollout checklist

1. Take a DB backup/snapshot.
2. Apply the five additive migrations (above) to a production copy/staging.
3. Enable `stock_lots` for one internal organisation.
4. Run `GET /stock/invariants` as OWNER â†’ expect `violations: []` (or only
   documented legacy ledger mismatches). Run `GET /stock/backfill/preview`
   (CHEMIST orgs) â†’ expect zero unexplained `differences` before applying
   `POST /stock/backfill`.
5. Smoke: receive two lots with different expiry â†’ sell â†’ check FEFO, lot links,
   `/inventory/[productId]` page.
6. Widen via `rollout_pct`; watch invariant violations + 500s.
7. Rollback: `stock_lots.enabled=false`.

## 4. Operated jobs

- **Nightly** (`StockMaintenanceService.nightly`, cron `0 0 * * *`
  Africa/Nairobi): for every flag-enabled org â€” mark ACTIVE lots past expiry as
  EXPIRED (quantity untouched), run invariant checker, sync/auto-resolve stock
  alert rows. Errors are logged per org and never stop other orgs.
- **Manual trigger** (OWNER/MANAGER): `POST /stock/maintenance/run` â†’
  `{ expiredLots, invariants }`.
- **Alert persistence**: `POST /stock/alerts/sync` â†’ `{synced, resolved}`.
  `GET /stock/alerts` returns the computed alert list
  (NEAR_EXPIRY / LOW_COVER / DEAD_STOCK / PROJECTED_WASTE) at any time.
  Persisted rows use AlertTypes EXPIRY_RISK / LOW_STOCK / DEAD_STOCK /
  STOCK_WASTE. Note: sync writes Alert rows; push notifications are still only
  sent by the existing AlertsService flows.

## 5. Useful endpoints (all flag-gated except availability)

- `POST /stock/receive` â€” receive stock (lot-tracked variants need `receivedLot` fields: expiry required for LOT_EXPIRY).
- `GET /stock/lots?itemId=` Â· `GET /stock/movements?itemId=|productId=`
- `POST /stock/lots/:lotId/write-off` (OWNER/MANAGER) â€” WASTAGE, defaults reason EXPIRED, lot â†’ DEPLETED.
- `PATCH /stock/lots/:lotId/status` (OWNER/MANAGER) â€” ACTIVE / QUARANTINED / RECALLED / EXPIRED.
- `GET /stock/pack-levels/:variantId`, `POST /stock/pack-levels`, `GET /stock/pack-levels/barcode/:code`.
- `GET /stock/invariants` (OWNER/MANAGER) â€” ledger/lot mismatch + negative-lot report.
- `GET /stock/backfill/preview`, `POST /stock/backfill` (OWNER) â€” CHEMIST opening-lot backfill.
- `GET /stock/analytics/products/:productId`, `/analytics/brands/:brand`, `/analytics/overview` â€” finance fields only for `canViewFinance`.
- `GET /stock/alerts`, `POST /stock/alerts/sync`, `POST /stock/maintenance/run`.

## 6. Incident playbook

- **Invariant violation (`LOT_MISMATCH`)** â€” a tracked variant's lot remainders do
  not equal its quantity. Ask for `GET /stock/invariants`; do not hand-edit
  quantities. Export the affected item's `stock_batches` + last
  `inventory_transaction_lots`; the nightly run reports the same. Roll back the
  flag if widespread.
- **`LEDGER_MISMATCH`** â€” sum of movement changes â‰  quantity; often legacy
  pre-movement-service data (expected on old rows). Treat as informational unless
  a new transaction created it.
- **`NEGATIVE_LOT`** â€” should never occur (guarded `updateMany` with
  `quantity >= take`); block writes for the org and investigate the lot links.
- **Oversell report** â€” the movement service locks the variant row; concurrent
  sales serialize and the guard rejects the excess. Check
  `inventory_transactions` around the time; an oversell would show a
  `quantityAfter < 0` row (invariant checker flags it).
- **Writer bypass** â€” any code that changes `quantity` outside
  `StockMovementService` breaks the invariant; grep for `inventoryItem.update`
  with `quantity` before adding new features.
- **Expired stock still sellable?** â€” SALE skips expired lots unless the variant
  has `allowSellExpired`; explicit-lot out movements (write-off) are the only
  bypass. Verify `tracking_mode` and the lot `expiry_date`.

## 7. Known gaps / follow-ups

See `docs/stock/PROGRESS.md` Â§Final status / residual list: Layer 4 add-variant
& add-batch shortcuts, matching offers, brand edit UI, assistant tools/merge;
Layer 6 trend charts & full a11y pass; Layer 7 push for synced alerts,
return-to-supplier, assistant stock questions; Layer 8 load/soak and production
dry-run not executed here; non-chemist opt-in backfill.

