# Assistant Vertical Duty Parity — Progress Tracker

- **Date:** 2026-12-23 (Africa/Nairobi)
- **Status:** Done — ready to merge
- **Base commit:** `317bc6e` (`main`, "fix(assistant): require a proposal before claiming a chemist sale was recorded")
- **Work branch:** `fix/assistant-vertical-duty-parity`
- **Rollback tag:** `pre-assistant-vertical-duty-fix-backup` (points at `317bc6e`)
- **Request:** add tools to the ISP assistant so ISP users can report sales too;
  go through every vertical and make sure the assistant can perform each of its
  expected duties.

---

## 1. Findings from the build and live data (read-only)

### ISP could not record a stock / hardware sale

Recent ISP assistant conversation (2026-12-22, "Dave's internet"):

> user: "Now report a sale of 30 metres of the grounding wire"
> assistant: "I apologize for the confusion. It looks like **we don't have a
> direct tool to record sales of inventory items like the grounding wire in
> this ISP business setup**. For ISP businesses, sales are typically recorded
> through: 1. Service plans/invoices for subscribers 2. Work order billing
> 3. Equipment issuance …"

Earlier in the same thread ("Now let's record a sale of 30m of grounding
wire.") the assistant proposed **`record_purchase`** ("receiving 30 meters")
instead of a sale, and it was executed — the wrong tool because no ISP sale
tool existed. `assistant_unsupported_intents` also contains the ISP request
"Report a sale of 20 batches of zenox wires" twice (2026-11-13, 2026-11-16).

Cause: `record_sale` (the shared stock-sale tool) was gated to
`['DUKA', 'MINI_MART', 'RESTAURANT', 'CHEMIST']`; ISP was excluded. ISP only
had `issue_equipment`, which requires an existing subscriber and a linked
inventory item, so a walk-in / counter sale of hardware or supplies could not
be recorded. ISP owners also had no router or fleet-revenue tools from the
approved P1 backlog.

### Guest-house customer count could not be answered

`assistant_unsupported_intents` has the guest-house request "How many
customers have we had so far?" (2026-11-25). `search_guests` required a name or
phone query, and there was no way to list the guest book or get a total guest
count. Added a `list_guests` read.

### ISP P1 backlog was the only unbuilt P0/P1 duty set

Compared every vertical provider with `hisaflow-assistant-phase-a.md` §4.3
(the approved backlog). After this change:

| Vertical | P0 | P1 | Notes |
|---|---|---|---|
| DUKA / MINI_MART | ✅ | ✅ | stock sale/purchase/wastage, catalogue, stock correction; `start_stock_count`/`suggest_reorder` covered by `adjust_stock` / `analyse_catalogue` |
| CHEMIST | ✅ | ✅ | `dispense_prescription` is a multi-action plan over several `record_sale` proposals (the agent loop supports it); batch stock fallback landed 2026-12-22 |
| RESTAURANT | ✅ | ✅ | table orders, recipe consumption, menu price, plain `record_sale` (composite guarded) |
| GUEST_HOUSE | ✅ | ✅ | + `list_guests` for the guest book / customer count |
| SCHOOL | ✅ | ✅ | students/classes, fee invoicing + payments, supply issues |
| WHOLESALER | ✅ | ✅ | wholesale/bulk sale, debtors, credit payment, tiered price, top sellers |
| ISP | ✅ | ✅ (added now) | router list/test/suspend/reconnect, fleet revenue, shared `record_sale` for one-off stock sales |

Remaining unbuilt backlog entries are only the **P2 consent-gated
communications** (reminders/statements/daily special) that depend on the
per-customer consent store — unchanged and out of scope.

### No per-vertical routing guidance in the prompt

The system prompt described shared tools and examples but had no vertical
playbook. A weaker model could answer "I cannot do that" or pick a neighbour
tool even when the capability exists (as the ISP `record_purchase`/sale mix-up
shows). Added one compact duty-routing line per business type; the registry
still decides which tools are actually offered.

---

## 2. Changes made

| File | Change |
|---|---|
| `apps/backend/src/modules/assistant/tools/assistant-tools.service.ts` | `record_sale` verticals widened to include **ISP** (now DUKA, MINI_MART, RESTAURANT, CHEMIST, ISP); description covers ISP one-off hardware/supply sales; `get_sales_report` description notes ISP one-off stock sales appear in `stockRevenue`/`topItems` while top-line ISP revenue stays collected subscriber payments. |
| `apps/backend/src/modules/assistant/tools/isp-assistant-tools.service.ts` | Injects `RoutersService`. New reads `list_routers` and `get_fleet_revenue`; new writes `test_router`, `router_suspend`, `router_reconnect`. `findSubscriber` now also selects `routerId`, `routerAccountRef`, `router.label`. Router actions refuse a subscriber with no linked router at build time, and throw when the router service reports `success:false` so the proposal is `FAILED` (retryable) rather than falsely applied. `list_routers` never exposes credentials. |
| `apps/backend/src/modules/isp/isp-dashboard.ts` (new) | Extracted the ISP dashboard summary (subscriber counts, collected-payment monthly revenue + prior-month comparison, 7-day series, open tickets, scheduled work orders) from `IspController` into `getIspDashboardSummary(prisma, orgId, now?)`. |
| `apps/backend/src/modules/isp/isp.controller.ts` | `GET /isp/dashboard` now delegates to the shared helper (same response contract). |
| `apps/backend/src/modules/isp/isp.module.ts` | Exports `RoutersService` so the assistant can inject it. |
| `apps/backend/src/modules/assistant/tools/guesthouse-assistant-tools.service.ts` | Added the `list_guests` read (scoped guest list with `totalGuests` and per-guest booking count). |
| `apps/backend/src/modules/assistant/agent/assistant-agent.service.ts` | Added `VERTICAL_DUTIES` routing guidance for ISP, GUEST_HOUSE, SCHOOL, WHOLESALER, RESTAURANT, CHEMIST, DUKA and MINI_MART; only the current vertical's line is included. Guest-house line mentions `list_guests`. |
| `apps/frontend/lib/assistant.ts` | Labels, suggestions and proposal destinations for `list_routers`, `get_fleet_revenue`, `test_router`, `router_suspend`, `router_reconnect`, plus `list_guests`. |
| `apps/backend/src/modules/finance/finance.service.ts` | Also fixed a pre-existing time-of-day flake found while running the suite at 02:xx EAT: rolling-30 `periodDays` was `Math.round` of elapsed milliseconds and could be 29 before midday; now the "Last 30 Days" range always reports 30 calendar days. Calendar mode unchanged. |

No schema or migration change. The single governed write path, approval
control, args-hash check, executor audit and tenant scoping are unchanged.
ISP revenue semantics are unchanged and still match `docs/metrics-dictionary.md`
(`isp.revenue` = collected subscriber invoice payments).

---

## 3. Tests added / updated

- `isp-assistant-tools.service.spec.ts`: harness extended for routers, payment
  and count mocks; tests for `list_routers` (org scope, limit, no credential
  leak), `test_router` (router scope, diff, commit), router actions (unlinked
  subscriber refusal, status diff/risk, commit, failed result throws), and
  `get_fleet_revenue` (dashboard parity: monthly revenue, subscriber counts,
  open tickets, scheduled work orders). Gating list now includes
  `router_suspend` / `router_reconnect` as manager-only and `test_router` as
  staff-allowed.
- `guesthouse-assistant-tools.service.spec.ts`: `list_guests` returns
  `totalGuests` + scoped guest list; tool count 18 → 19.
- `assistant.module.spec.ts`: ISP now contains `record_sale`, `list_routers`,
  `test_router`, `router_suspend`, `router_reconnect`, `get_fleet_revenue`;
  ISP-tagged tool count 19 → 25; retail does not get the ISP-only tools.
- `assistant-agent.service.spec.ts`: prompt-routing test across every vertical;
  harness accepts a `businessType`.
- `assistant-lifecycle.e2e-spec.ts`: new e2e — ISP `record_sale` proposal
  approves to `EXECUTED`, stock 10 → 7, SALE ledger row written, and
  `get_fleet_revenue` read returns the dashboard shape.
- `apps/frontend/lib/assistant.spec.ts`: new labels, suggestion order and
  proposal destinations.

---

## 4. Verification (2026-12-23, run from repo root)

| Gate | Result |
|---|---|
| All typechecks (theme, backend, frontend, admin, e2e) | ✅ |
| `pnpm format:check` | ✅ |
| `pnpm lint` | ✅ 5/5 tasks |
| Theme tests + generated CSS diff | ✅ 14/14, no CSS diff |
| Backend unit (`pnpm --filter backend test -- --runInBand`) | ⚠️ **1065/1066 passed**, only pre-existing gateway allowlist failure remains (see §5) |
| Backend e2e (real Postgres 16, local Docker) | ✅ 4/4 suites, **41/41** |
| Frontend | ✅ 61 files, **547/547** |
| Admin | ✅ 12/12 |
| Build (`pnpm build` with CI dummy public config) | ✅ 5/5 tasks (one retry after a transient native SWC stack-overflow crash; retry clean) |

Focused: ISP + module + agent + data-integrity specs → 70/70; guesthouse spec
→ 30/30; finance spec → 9/9 after the `periodDays` fix.

---

## 5. Pre-existing failure (not introduced here)

`apps/backend/src/config/gateway-config.spec.ts:87` still fails because the
gateway's primary `bedrock/us.amazon.nova-2-lite-v1:0` is not in the
tool-calling-spike allowlist. It was already red at the rollback commit and is
documented in `docs/assistant-sales-sync-progress-tracker.md` §5. The gateway
was not reachable to re-verify, so the guard is left intact.

---

## 6. Rollback

- Code-only change on `fix/assistant-vertical-duty-parity`; `main` is untouched
  at `317bc6e` until merged.
- Rollback tag `pre-assistant-vertical-duty-fix-backup` → `317bc6e`.
- After merging: `git revert <fix-commit-sha>` restores previous behaviour. No
  data or schema migration is involved.

---

## 7. Follow-ups (not blocking)

- P2 consent-gated communications tools (suspension notice, checkout reminder,
  fee reminder, statement, daily special, refill reminder) still depend on the
  per-customer consent store.
- `get_fleet_revenue` implements the approved `record_fleet_revenue` backlog
  item as a clearly read-only tool. ISP one-off stock sales are captured on the
  inventory ledger and in `get_sales_report.stockRevenue`; folding them into the
  recurring-revenue KPI would need a product/metrics decision (and invoiced
  equipment is already counted through payments, so it must not be double
  counted). The metrics dictionary definition of `isp.revenue` is unchanged.
- `link_router` is not offered by the assistant; router actions refuse until a
  subscriber is router-linked on the subscriber screen.
- `router_suspend` / `router_reconnect` perform live RouterOS actions on
  approval; they are manager-only and reuse the existing audit/retry path.

---

## 8. Checklist

- [x] Rollback tag and work branch created before changes
- [x] Live evidence gathered for the ISP "can't record a sale" report
- [x] All verticals audited against the approved backlog and unsupported-intent log
- [x] ISP `record_sale` enabled (shared sale tool widened)
- [x] ISP P1 tools added: `list_routers`, `test_router`, `router_suspend`, `router_reconnect`, `get_fleet_revenue`
- [x] Guest-house `list_guests` added for the customer-count duty
- [x] Per-vertical duty routing guidance added to the agent prompt
- [x] Frontend labels/suggestions/destinations added
- [x] Unit, module, agent, guest-house, frontend and e2e coverage added
- [x] Typechecks, format, lint, theme, unit, e2e and build run
- [x] Progress trackers updated
- [ ] Merge to `main` and verify on a device
