# Stock Upgrade — Rollout Log

_Operator: automated build session, 2026-12-29. Flag: `stock_lots` (per organisation only; never global)._

## Step 0 — Backup, production-copy dry run, migrations

- **Fresh production backup (before any change):**
  `E:\LEINTUM\backups\prod-pre-stock-migrations-20261229180717.dump`
  (619,301 bytes, `pg_dump` 17 custom format, validated with
  `pg_restore --list` → 1101 entries). Server is PostgreSQL 17.6; local
  `pg_dump` 16 refused, so the dump used a `postgres:17-alpine` container.
- **Production copy:** restored the dump into a local PostgreSQL 17 container
  (`hf-pg-prodcopy`, port 5544) — 88 public tables, 25 organisations,
  196 inventory items. Supabase-only `vault` objects were skipped (extension
  unavailable locally; unrelated to stock).
- **Migrations applied** to the copy first, then to production in one
  transaction via `DIRECT_URL` (verified: `inventory_transaction_lots` exists,
  `AlertType` has `STOCK_WASTE`):
  1. `20261229000000_stock_movement_safe`
  2. `20261229010000_add_stock_lots`
  3. `20261229020000_add_pack_levels`
  4. `20261229030000_add_product_brand`
  5. `20261229040000_add_stock_waste_alert_type`
- **Dry-run backfill (copy AND production, identical result):**
  - 25 organisations: MINI_MART 4, DUKA 5, ISP 2, CHEMIST 6, RESTAURANT 3,
    SCHOOL 2, WHOLESALER 1, GUEST_HOUSE 2.
  - CHEMIST: 17 active items, **17 opening lots planned (10,756 base units)**.
  - **Unexplained differences: 0.**
  - Invariants: 196 items, tracked items 0 (before backfill), tracked-lot
    mismatches 0, negative lots 0.
  - **Ledger mismatches: 182 pre-existing legacy rows** (`quantity` vs sum of
    ledger `quantityChange`) — e.g. “Maize flour 2kg quantity 30 / ledger 0”,
    from opening stock created before the movement service existed. These are
    the documented legacy baseline (FOUND_ISSUES / DECISIONS), not caused by
    this upgrade; the invariant checker reports them as `LEDGER_MISMATCH`.
    The rollout gate should read “zero **new** invariant violations, zero
    tracked-lot mismatches, zero negative lots, no oversell reports”.

## Step 1 — Spacefix own + test organisations (done 2026-12-29)

Enabled `stock_lots` with **ORGANIZATION-scoped rows** (`enabled=true`,
`rollout_pct=100`, `updated_by='stock-rollout-step1'`) for 13 orgs; **no
GLOBAL row exists**.

- Daniel Mutai-owned (Spacefix / test): Dans (DUKA), Simulated Duka #9625 (×2),
  Simulated Mini Mart #9625 (×2), Simulated Wholesaler #9625, Simulated
  Chemist #9625, Simulated Restaurant #9625, Simulated School #9625,
  Simulated Guest House #9625, Simulated ISP #9625, Jeleen Store (MINI_MART).
- Test: shop_test (DUKA).
- IDs: cmt1k3hum00034guieqokxlwi, cmt0g1syd0001u0uig4h9kqpz,
  cmt0glmn8007gu0ui75w61by6, cmt1je08r0000nsui4myldin8,
  cmt1jkgyh004wnsuihb2ka38v, cmt1jwz5m009bnsuipffy3pi0,
  cmt1jyhjh00bknsui2b10dw14, cmt1k38wq00i1nsuifl2hsyhb,
  cmt1kilz900ownsuigtyhgzr9, cmt1kkdpu00sxnsuim430pb9g,
  cmt1knr5f00uynsuixmk5hd9r, cmw9gx8w0000103nehjbk1fdh,
  cmxrlnw79001603qkpgmzuwxz.

Note: enabling the flag exposes the new endpoints/UI; it does **not** change
any variant's tracking mode. CHEMIST backfill (opening lots + LOT_EXPIRY) still
needs to be applied per organisation via `GET /stock/backfill/preview` then
`POST /stock/backfill` (owner) before lots are in use for that org.

## Next steps (per user plan, not yet done)

1. Watch this org set for **at least one week**: zero new invariant violations,
   zero tracked-lot mismatches, zero negative lots, no oversell reports.
2. Enable **one or two friendly CHEMIST organisations** (org-scoped flag),
   run their backfill preview/apply with the owner.
3. Widen via GLOBAL `stock_lots` rollout: **10% → 50% → 100%**, at least one
   week at each step, only if zero invariant violations and no oversell.
4. `stock_lots.enabled=false` is the instant off-switch at any step.

## Provisional kill/rollout checks

- `GET /stock/invariants` (OWNER/MANAGER) — look at *new* `LOT_MISMATCH`,
  `NEGATIVE_LOT`; `LEDGER_MISMATCH` includes the 182 legacy baseline rows.
- Oversell reports: `inventory_transactions.quantityAfter < 0` (expect none),
  plus user reports.
- Nightly job (`StockMaintenanceService.nightly`) runs at midnight
  Africa/Nairobi for enabled orgs (expiry pass + invariants + alert sync).

## Step 2 — GLOBAL LAUNCH (user decision, 2026-12-30)

The user explicitly chose to widen the rollout to global and fully launch the feature
(overriding the earlier weekly-gated plan).

- `stock_lots` **GLOBAL** row upserted: `enabled=true`, `rollout_pct=100`,
  `updated_by='stock-global-launch-2026-12-30'` (14 enabled `stock_lots` rows total:
  GLOBAL + the 13 earlier organisation-scoped rows, which were kept).
- **CHEMIST opening-lot backfill applied to production** for all 6 CHEMIST orgs:
  PEMA clinic 2, AGNES chemist 2, Simulated Chemist #9625 8, Soj 5 → **17 active
  items set to LOT_EXPIRY, 17 opening lots created (10,756 base units)**, 0
  differences; legacy batches kept and `quantityReceived` normalised.
  - First apply attempt failed mid-run (Prisma interactive-transaction 5s timeout
    on the larger orgs); reran idempotently with a 60s timeout — remaining 13
    lots created. Verification after: tracked items 17, lot-sum mismatches 0,
    negative lots 0, differences 0.
  - The 182 pre-existing ledger mismatches remain as the documented legacy
    baseline (unchanged by backfill).
- Instant off-switch: set the GLOBAL `stock_lots` row `enabled=false`
  (org rows can be disabled individually too).
- Note: other business types keep trackingMode NONE; they can opt in per variant
  (flag is now visible to all orgs).

## Step 3 — Shop (DUKA) & Mini Mart tracking opt-in with API/UI (2026-12-30)

Per user request, lot tracking was extended to the shop and mini-mart verticals:

- **API:** `PATCH /stock/tracking/:itemId` (OWNER/MANAGER, flag-gated) body `{ trackingMode: 'NONE' | 'LOT' | 'LOT_EXPIRY' }`. Turning tracking on from NONE creates an opening lot for the current quantity (uses legacy batchNumber/expiryDate/costPrice when present, else `OPENING`/`UNTRACKED-OPENING`), so lot sum == quantity immediately. Turning it off is refused while any lot still has stock. LOT ↔ LOT_EXPIRY switches are allowed.
- **UI:** product page variant rows now show a **Lot tracking** select (Off / Lot / Lot + expiry) for users with `canEditInventory` (owner/manager); changing it calls the API and reloads. Staff do not see it (API also returns 403).
- **Backfill:** `StockBackfillService.preview` now treats CHEMIST, **DUKA** and **MINI_MART** as eligible (target LOT_EXPIRY). Dry-run before applying: 135 active shop/mini-mart items, 132 need opening lots (3,330 units), 0 negative differences, 0 past expiry dates (all had no expiry).
- **Applied to production** (2026-12-30): Gills Mini Mart 76 lots, Jos shop 2, Simulated Duka 13 + 14, Simulated Mini Mart 13 + 13, shop_test 1 → **135 items LOT_EXPIRY, 132 opening lots**; post-verify tracked items 135, lot-sum mismatches 0, negative lots 0, differences 0.
- e2e: new tracking API test (enable → opening lot qty 10, sale 2 → 8, disable with stock → 400, STAFF → 403); stock-lots suite 14/14.
