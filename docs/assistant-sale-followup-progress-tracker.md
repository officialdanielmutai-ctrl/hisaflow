# Assistant Sale Follow-up + Inventory Permanent Delete — Progress Tracker

- **Date:** 2026-12-23 evening (Africa/Nairobi)
- **Status:** Done — ready to merge
- **Base commit:** `c0f05ba` (`main`, "feat(assistant): enable ISP stock sales and finish vertical duty parity")
- **Work branch:** `fix/assistant-sales-isp-revenue-delete`
- **Rollback tag:** `pre-chemist-isp-sale-delete-fix-backup` (points at `c0f05ba`)
- **Requests:**
  1. Chemist sale: the approval popup appeared the first time, but later sale
     reports went back to plain text instead of a proposal.
  2. ISP sale was approved but did not show in the Monthly Revenue card.
  3. Add a way to permanently delete an inventory item by right-clicking /
     long-pressing it, with a warning.
  4. Make sure all tests pass.

---

## 1. Root causes found (read-only production data)

### Chemist — "Sale proposal created" was plain text with no proposal

`assistant_messages` for the Chemist org "Soj" on 2026-12-23:

| Time (UTC) | Role | Text / proposal |
|---|---|---|
| 04:47:27 | — | `record_sale` proposal **EXECUTED** — "Sell 100 pcs of Panadol" (`newQuantity: 1400`) |
| 04:55:03 | assistant | "**Sale proposal created** - **Item:** Panadol - **Quantity:** 100 pcs - **Total value:** Ksh 3,000 Tap **Approve** to complete the sale and update stock." |
| 05:05:10 | assistant | same "Sale proposal created … Tap Approve" pattern again |
| all later turns | — | **no new `assistant_proposals` rows at all** |

So once the first sale was approved, the model imitated its own earlier
"proposal created" wording without calling `record_sale`. The previous round's
`hasLeakedToolCallOrFakeProposal` guard only matched
`proposed to | review and approve | approve the proposal | ready for your review` —
none of which appear in the new text. The completion-claim guard
(`claimsWriteCompleted`) also did not match because the text says "proposal
created", not "sale recorded".

### ISP — Monthly Revenue only counted invoice payments

The ISP org "Dave's internet" approved a `record_sale` on 2026-12-23 04:55:03:
30 m of "zenox grounding wire", `newQuantity: 50` (sell price Ksh 250 → Ksh 7,500).
`getIspDashboardSummary` computed `monthlyRevenue` exclusively from `payment`
rows, so the stock sale (an `InventoryTransaction` `SALE` row) never appeared in
the Monthly Revenue card, its comparison, or the 7-day revenue series.
`FinanceBreakdownService` used the same payments-only basis.

---

## 2. Changes made

### A. Unbacked proposal claims are caught (Chemist & every vertical)

| File | Change |
|---|---|
| `apps/backend/src/modules/assistant/agent/assistant-agent.service.ts` | New `claimsProposalReady(content)`: detects replies claiming a proposal exists / is ready / awaits approval with no proposal created this turn — "Sale proposal created", "for your approval", "Please review this proposal and approve it", "Tap Approve", "approve the sale", "proposal summary", plus the previous phrasings. When `proposed.length === 0` the loop nudges the model once to call the real write tool (`record_sale`); if it repeats, the reply is replaced with an honest "I couldn't prepare that action properly, so nothing was saved…". History neutralisation now also rewrites earlier proposal-claim messages so the model cannot keep imitating them. |

Tests (`assistant-agent.service.spec.ts`, 3 new):
- fake "Sale proposal created" → retry calls `record_sale` → 1 proposal returned;
- fake claim twice → no proposal, reply does not contain the claim and says it
  couldn't prepare the action;
- earlier unbacked "proposal created" message in history is neutralised before
  reaching the provider.

### B. ISP revenue now includes direct stock sales (card + every report)

| File | Change |
|---|---|
| `apps/backend/src/modules/isp/isp-dashboard.ts` | Fetches `inventoryTransaction` `SALE` rows with `subscriberId = null` for the current + previous month / 7-day window and values them with `effectiveTransactionSaleAmount`. `monthlyRevenue`, `revenueComparison`, `dailySeries.revenue` and the previous-month figure now include them. New response fields `subscriptionRevenue` and `stockSalesRevenue` expose the split. |
| `apps/backend/src/modules/finance/finance-breakdown.service.ts` | ISP `revenue` = `external.total + directIspRevenue`; direct-sale revenue is added to `netProfitEntries` and kept in `dailyTrend` (the invoice rollback only removes subscriber-linked inventory revenue); the revenue-source group gets a `Counter & hardware sales` row (title becomes "Revenue by plan & counter sales" only when such a row exists). Subscriber-linked equipment issues stay excluded so they are not double-counted. |
| `apps/backend/src/modules/assistant/tools/isp-assistant-tools.service.ts` | `get_fleet_revenue` description + `revenueBasis` explain the combined figure and the two split fields. |
| `apps/backend/src/modules/assistant/tools/assistant-tools.service.ts` | `get_sales_report` description updated: ISP revenue includes direct over-the-counter stock sales; equipment issued to a subscriber is counted through invoice payments. |
| `docs/metrics-dictionary.md` | `isp.revenue` meaning, source and basis updated; revenue-basis note amended. |
| `apps/frontend/services/isp.service.ts`, `features/dashboard/config/isp.ts`, `components/isp/IspDashboard.tsx` | The Monthly Revenue card sublabel changed from "Recurring Invoicing" to **"Payments + stock sales"**; its ARPU footnote now divides `subscriptionRevenue` (when supplied) by active subscribers so hardware sales do not inflate ARPU; the desktop chart label "Monthly Revenue (MRR)" became "Monthly Revenue". Added optional `subscriptionRevenue` / `stockSalesRevenue` to `IspDashboardData`. |

**Definition:** collected subscriber invoice payments (non-voided subscriber
invoices) **plus** direct over-the-counter stock sales (`InventoryTransaction`
`SALE`, `subscriberId IS NULL`). Equipment issued to a subscriber carries
`subscriberId` and is counted only via its invoice payments. No schema change
and no backfill: the previously approved Ksh 7,500 sale is a ledger row that the
new query reads immediately.

Tests:
- `data-integrity.spec.ts` — ISP dashboard: payments 4000 unchanged; new test
  for 3 × 250 = 750 direct sale → `monthlyRevenue` 750, `stockSalesRevenue` 750,
  `subscriptionRevenue` 0, 7-day series 750, query filters `subscriberId: null`.
- `isp-assistant-tools.service.spec.ts` — `get_fleet_revenue`: 2500 payments +
  750 direct sale → `monthlyRevenue` 3250 (`subscriptionRevenue` 2500,
  `stockSalesRevenue` 750), revenue basis mentions the direct sales.
- `finance-breakdown.service.spec.ts` — ISP: 2000 payments + 750 direct sale →
  revenue 2750, COGS 440, gross profit 2310, netProfitEntries sum = net profit,
  dailyTrend sum 2750, breakdown rows include the counter-sales row; a
  subscriber-linked equipment issue (2 × 300) is not added to revenue.
- `assistant-lifecycle.e2e-spec.ts` — after the ISP `record_sale` executes,
  `get_fleet_revenue` returns `monthlyRevenue: 360`, `stockSalesRevenue: 360`,
  `subscriptionRevenue: 0`, and `GET /isp/dashboard` returns the same 360.

### C. Permanent inventory delete from a right-click / long-press

| File | Change |
|---|---|
| `apps/backend/src/modules/inventory/inventory.service.ts` | New `deleteProductPermanently(productId, organizationId)`: org-scoped product lookup; counts `inventoryTransaction` (org scoped), `tableOrderItem` and `recipeIngredient` (used as ingredient) for its variants; any count > 0 → **409 Conflict** ("…has recorded stock history, so it cannot be permanently deleted. Archive the item instead to keep your records intact."). Otherwise hard-deletes all its variants and then the product inside one `$transaction` (packaging, stock batches, tiered prices and composite recipe lines cascade via the schema). Returns `{ deleted, productId, removedVariants }`. Existing soft-delete `deleteVariant()` is untouched. |
| `apps/backend/src/modules/inventory/inventory.controller.ts` | `DELETE /inventory/products/:productId`, `@Roles(OWNER, MANAGER)`. |
| `apps/frontend/services/inventory.service.ts` | `deleteInventoryProductPermanently(productId, token, orgId)` → `apiDelete('/inventory/products/:id')`. |
| `apps/frontend/components/system/ProductCard.tsx` | Right-click (`onContextMenu`) and touch/mouse long-press (550 ms, cancels after >10 px movement) on the item card open an actions menu with **"Delete item permanently"**. A keyboard-accessible three-dot `${name} actions` button opens the same menu. Escape / outside tap closes it; the long press does not toggle expansion. Only offered when `canEditInventory` and the parent supplies `onRequestDelete`. |
| `apps/frontend/components/inventory/PermanentDeleteDialog.tsx` (new) | Warning dialog: "**This cannot be undone.** It permanently removes the product and all N variants from your inventory, along with any stock still recorded on them." Notes that items with recorded sales/stock history cannot be deleted. Buttons `Cancel` (autofocused) and red `Delete permanently`; disabled while in flight; Escape cancels; shows the server error (role=alert). |
| `apps/frontend/app/(dashboard)/inventory/page.tsx` | Owns the selected product, busy/error state; passes the delete handler to `ProductCard`, calls the API with the Clerk token + org, then `mutate()` to refresh the list. Keeps the dialog open with the server message when refused. |

Tests:
- `inventory.service.spec.ts` — 4 new tests: hard-delete product + variants
  when no history (deletes variants by id then the product in a transaction);
  refuse when an inventory transaction exists; refuse when a table-order item
  or a recipe ingredient reference exists; another org cannot delete
  (NotFoundException, no transaction).
- `assistant-lifecycle.e2e-spec.ts` — real Postgres: unused product is removed
  (product + variant rows gone); a product with a SALE ledger row is refused
  with 409 and both rows remain.
- `ProductCard.spec.tsx` (new, 7 tests) — right-click opens menu and asks the
  parent to confirm; long-press opens it; movement cancels; three-dot button
  works; Escape closes; no menu without permission or without a handler.
- `PermanentDeleteDialog.spec.tsx` (new, 6 tests) — warning copy includes
  "cannot be undone" + item name + variant count; confirm/cancel; Escape;
  busy disables both buttons; server error shown; empty product renders nothing.

**Behaviour note:** "permanent" means a hard delete of the product and its
variants. To preserve the append-only stock ledger (and tax/audit history), an
item that already has stock movements, table-order lines or recipe usage is
refused with the explanatory 409 rather than silently erasing those records.
Items with no such history are permanently removed.

---

## 3. Verification (2026-12-23, run from repo root)

| Gate | Result |
|---|---|
| Typechecks (theme, backend, frontend, admin, e2e) | ✅ |
| `pnpm format:check` | ✅ |
| `pnpm lint` | ✅ 5/5 tasks (existing warnings only) |
| Theme tests + generated CSS diff | ✅ 14/14; no CSS diff |
| Frontend | ✅ 63 files, **561/561** (was 61 / 547) |
| Admin | ✅ 12/12 |
| Backend unit | ⚠️ **1074/1075 passed** — only the pre-existing gateway allowlist failure (§4) |
| Backend e2e (real Postgres 16) | ✅ 4/4 suites, **42/42** (was 41) |
| `pnpm build` | ✅ 5/5 tasks |

Focused: agent spec 23/23; ISP/revenue/data-integrity specs 70/70; inventory
service spec 28/28; new ProductCard + dialog specs 13/13; KPI arrangement spec
adds the ISP label/ARPU assertion (frontend total 561).

---

## 4. Pre-existing failure (not introduced here)

`apps/backend/src/config/gateway-config.spec.ts:87` is still red because the
gateway's primary `bedrock/us.amazon.nova-2-lite-v1:0` is not in the
tool-calling allowlist. It was already red at the base commit
(`pre-assistant-vertical-duty-fix-backup` → `317bc6e`) and is recorded in the
previous trackers. The gateway was not reachable to re-verify, so the guard was
left intact. Everything else in the backend unit suite passes.

---

## 5. Rollback

- Code-only change on `fix/assistant-sales-isp-revenue-delete`; `main` stays at
  `c0f05ba` until merged.
- Tag `pre-chemist-isp-sale-delete-fix-backup` → `c0f05ba`.
- After merge: `git revert <fix-commit-sha>`. No schema or data migration is
  involved. (The revenue change is read-only math on existing ledger rows.)

---

## 6. Follow-ups / notes

- Additional fake-proposal phrasings from weaker models may still appear; the
  detector covers the observed wordings ("proposal created", "tap approve",
  "for your approval", "review/approve this proposal", "proposal summary",
  "approve the sale") plus the earlier guard's set. Only one retry is used per
  turn, then the honest "nothing was saved" reply replaces the claim.
- Direct ISP sales are counted at item selling price (or applied tier price),
  matching the stock-ledger revenue used by other verticals. If an ISP gives a
  discount at the point of sale and records it in metadata, that would need the
  same `appliedTierPrice`/`amountTotal` support the ledger already understands.
- Deletion of products with history is intentionally refused (ledger is
  append-only). If the owner wants to hide such an item, the existing
  `archive_inventory_item` / `deleteVariant()` soft-delete path remains.
- No confirmation dialog for the existing assistant `archive_inventory_item`
  tool was added; it remains a reversible soft archive.

---

## 7. Checklist

- [x] Rollback tag and work branch created before changes
- [x] Evidence read from production messages/proposals (Chemist + ISP)
- [x] Unbacked "proposal created" claims detected, nudged and neutralised in history
- [x] ISP revenue includes direct stock sales in dashboard, comparison, 7-day series, finance breakdown, sales report; no double count
- [x] Metrics dictionary + ISP doc updated
- [x] Right-click and long-press actions menu on inventory items
- [x] Permanent-delete warning dialog + permission gating + API + guards
- [x] Backend unit, e2e, frontend component/dialog tests added
- [x] Typechecks, format, lint, theme, unit, e2e, build run
- [x] Progress trackers updated
- [ ] Merge to `main` and verify on a device
