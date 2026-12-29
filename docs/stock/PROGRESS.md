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
| 1 | Safe movements | ⏳ In progress | `StockMovementService`, guarded transactional updates, `clientRequestId` idempotency, snapshot columns, rewire all quantity writers; 50 parallel sales of last 10 units must not oversell |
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
