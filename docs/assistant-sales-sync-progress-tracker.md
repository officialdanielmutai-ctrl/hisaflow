# Assistant Sales Sync — Progress Tracker

- **Date:** 2026-12-21 (Africa/Nairobi)
- **Status:** Done — awaiting merge
- **Base commit:** `1a5b5c5` (`main`, "feat(voice): add STT/TTS voice engine paired with assistant")
- **Work branch:** `fix/assistant-sales-sync`
- **Rollback tag:** `pre-assistant-sales-sync-fix-backup` (points at `1a5b5c5`)
- **Reported symptom:** after reporting a sale through the assistant and approving
  the proposal, the sale sometimes does not appear on the Sales screen or the
  Home dashboard.

---

## 1. Root-cause analysis

### Path traced

Assistant chat (`AssistantAgentService`) → proposal (`AssistantProposal`) →
`AssistantService.approve` → `AssistantExecutorService.execute` →
`TransactionsService.create` → `InventoryTransaction(SALE)` row + stock update
→ `GET /transactions` (Sales list), `GET /analytics/dashboard` (Home KPIs) and
`GET /finance/*` (owner Sales page) → SWR client cache in every screen.

### Root cause A (confirmed, explains the intermittent, no-error symptom): stale SWR client cache after an assistant write

- Every screen the user checks after approving reads through SWR:
  - Home (`RetailDashboard`): key `['dashboard', orgId, preset]`
    (`apps/frontend/app/(dashboard)/dashboard/page.tsx`).
  - Transactions/Sales list: key `['transactions', orgId, itemId, type]`
    (`apps/frontend/hooks/useTransactionHistory.ts`).
  - Owner Sales / finance: keys `['overview', orgId, dateMode]`,
    `['business-transactions', …]`, etc. (`apps/frontend/app/(dashboard)/finance/page.tsx`).
- `SWRProvider` sets **`dedupingInterval: 15000`** and
  **`revalidateOnFocus: false`** (`apps/frontend/components/system/SWRProvider.tsx`).
- After a successful approval, `AssistantPanel` only updated its own `proposals`
  state (and `/assistant/history` only re-read its own list). Nothing
  invalidated the SWR cache used by Sales/Home.
- With SWR's 15-second dedupe marker still present, remounting a recently
  visited sales/dashboard screen does **not** refetch. Because focus
  revalidation is off and the screens do not poll, the old snapshot can remain
  on screen for the rest of the visit. If more than ~15 s had elapsed before
  returning, the remount happens to refetch — hence "at times".
- The backend data was correct: a read-only aggregate check of the configured
  database found 3 `record_sale` proposals in `EXECUTED`, each with a matching
  `SALE` ledger row (dates 2026-11-30, 2026-12-07 and 2026-12-09). The write
  committed; the client simply kept showing its cached copy.

### Root cause B (confirmed latent hole — hardened): an approval could remain `APPROVED` with no recorded outcome

- `AssistantService.approve` persisted `PROPOSED → APPROVED` and then ran the
  executor. Only `tool.commit()` was inside the executor's error handler.
- Failures before that point — changed args hash, unknown/unregistered tool,
  missing `commit`, policy/role/flag change, or an `execute_start` audit
  failure — were thrown **before** the `try`, so the proposal stayed `APPROVED`
  with `errorMessage = null`.
- `AssistantService.approve` then swallowed the error and returned that
  `APPROVED` proposal. The UI showed the blue "Approved" badge and stopped
  there; no error was surfaced. A pre-approval context build failure also left
  the proposal `APPROVED` with a 500 response.
- Production aggregates showed no `record_sale` left in `APPROVED` (3 executed,
  13 failed, 2 expired), so this was a latent path rather than the reported
  cause; both are now closed.

### Ruled out / related, not changed here

- **Sales do commit.** Executed assistant proposals have matching
  `InventoryTransaction` rows with `type = SALE` and the expected
  `quantityChange`.
- **Date bucketing is not the cause.** Dashboard/Finance queries use the
  Africa/Nairobi day bounds from `time-buckets.ts`, and the e2e regression now
  asserts today's `360` for a 3 × 120 sale.
- **CHEMIST batch mismatch (follow-up).** The failed-sale error messages in the
  configured database were dominated by `Insufficient stock across all batches`.
  The Chemist org's items carry stock in `inventory_items.quantity` but have
  zero/partial `stock_batches`, so `TransactionsService.create` rejects a
  deduction for CHEMIST. This affects manual sales too and is a separate
  inventory/batch feature issue (see open finding F-35), not this cache fix.
- **Restaurant /finance revenue mix (follow-up).**
  `FinanceBreakdownService.getBreakdown` uses only `restaurantOrderRevenue` for
  `RESTAURANT`, while `record_sale`/direct counter sales are in
  `inventoryRevenue`; the Restaurant **home** dashboard does add direct counter
  sales. Out of scope for this change.
- **Tax schema drift (follow-up / deployment).** Historical `record_sale`
  failures included missing `tax_registrations.vat_registered` and
  `tax_registrations.etims_mode` columns in the configured database. Production
  applies the schema with `prisma db push`; a running deployment needs that
  schema sync.
- **Gateway config allowlist failure (pre-existing, see §5).**

---

## 2. Changes made

| File | Change |
|---|---|
| `apps/frontend/lib/assistant-refresh.ts` (new) | `revalidateAfterAssistantWrite(mutate)` — calls `mutate(() => true)` (key matcher only, no data argument) so every cached SWR key's dedupe marker is cleared and mounted/unmounted queries refetch; swallows refresh errors so a committed write is not reported as failed. |
| `apps/frontend/components/assistant/AssistantPanel.tsx` | Uses `useSWRConfig().mutate`; invalidates after every successful execution path: approve → executed, explicit execute, note save, and `confirmAll` (if at least one action applied). If approve returns `APPROVED` (not applied), shows an explicit "Approved but not yet applied. Tap Apply to try again." error instead of silently doing nothing. |
| `apps/frontend/app/(dashboard)/assistant/history/page.tsx` | Invalidates business-data caches after a successful history Retry (`execute`), then refreshes the history list as before. |
| `apps/backend/src/modules/assistant/executor/executor.service.ts` | All post-approval validation/commit/audit steps now sit inside one failure handler: any failure writes `FAILED` + `errorMessage` and an `execute_failed` audit entry. Added `markFailed()` safety net that only terminalises an `APPROVED` proposal and never overwrites `EXECUTED` data. |
| `apps/backend/src/modules/assistant/assistant.service.ts` | Builds the trusted context **before** spending the approval (failure leaves it `PROPOSED` so it can be retried). On an execution error, if the proposal is still `APPROVED`, calls `markFailed` as a safety net and logs the failure (previously swallowed silently). |
| `apps/backend/src/modules/assistant/executor/executor.service.spec.ts` | Added tests: hash mismatch → FAILED, policy rejection → FAILED, unknown tool → FAILED, `markFailed` only terminalises APPROVED and never touches EXECUTED. |
| `apps/backend/src/modules/assistant/symptoms.spec.ts` | Added S3 tests: execution error is recorded as FAILED (not stuck APPROVED) and context is built before approval. |
| `apps/backend/test/assistant-lifecycle.e2e-spec.ts` | Updated the two stale expectations that assumed the old two-step approve → execute flow; approve now executes atomically. Added an e2e regression: approve a sale → ledger row exists → `GET /transactions` lists it → `GET /analytics/dashboard` counts 360 in today's sales and the selected period. Hash-immutability test now seeds an APPROVED-without-execution row and asserts the proposal ends FAILED. |
| `apps/backend/test/utils/e2e-app.ts` | Added `AnalyticsModule` so e2e can assert the Home dashboard endpoint. |
| `apps/frontend/lib/assistant-refresh.spec.ts` (new) | Ensures the matcher is passed with no data argument (so the cache is invalidated, not wiped) and that refresh failures are swallowed. |
| `apps/frontend/components/assistant/AssistantPanel.spec.tsx` (new) | Component regression: approving a sale executes and calls global `mutate`; retried executions do too; `APPROVED`-but-not-executed shows the alert and does not invalidate. |

No database schema, migration, API contract or domain-service business rule was
changed. The AI proposal/approval boundary is untouched: nothing commits without
an approved proposal and the args-hash check.

---

## 3. Tests and verification

Run from the repo root on 2026-12-21.

| Gate | Command | Result |
|---|---|---|
| Theme typecheck | `pnpm --filter @hisaflow/theme exec tsc --noEmit -p tsconfig.json` | ✅ |
| Backend typecheck | `pnpm --filter backend typecheck` | ✅ |
| Frontend typecheck | `pnpm --filter frontend typecheck` | ✅ |
| Admin typecheck | `pnpm --filter admin typecheck` | ✅ |
| E2E typecheck | `pnpm exec tsc --noEmit -p e2e/tsconfig.json` | ✅ |
| Theme format check | `pnpm format:check` | ✅ |
| Lint | `pnpm lint` | ✅ 5/5 tasks (warnings only, pre-existing) |
| Theme tests + generated CSS | `pnpm --filter @hisaflow/theme test` → `generate` → `git diff --exit-code -- apps/frontend/app/theme-tokens.generated.css` | ✅ 14/14, no CSS diff |
| Backend unit (Jest) | `pnpm --filter backend test -- --runInBand` | ⚠️ 121/122 suites, **1048/1049 tests passed**; the single failure is the pre-existing gateway allowlist test in §5 |
| Backend e2e (real Postgres 16, local Docker) | `pnpm --filter backend test:e2e` | ✅ 4/4 suites, **39/39 tests** |
| Frontend tests | `pnpm --filter frontend test` | ✅ 61 files, **546/546** (was 541 + 5 new) |
| Admin tests | `pnpm --filter admin test` | ✅ 2 files, **12/12** |
| Production build | `pnpm build` with CI dummy `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `NEXT_PUBLIC_API_URL` | ✅ 5/5 tasks |
| Prisma migrate deploy (local test DB only) | with `DATABASE_URL`/`DIRECT_URL` explicitly set to `localhost:5432/hisaflow_test` | ✅ all 19 migrations applied |

Focused runs while developing:

- `pnpm --filter backend test -- --runInBand src/modules/assistant/symptoms.spec.ts src/modules/assistant/executor/executor.service.spec.ts` → 27/27.
- `pnpm --filter frontend exec vitest run components/assistant/AssistantPanel.spec.tsx lib/assistant-refresh.spec.ts` → 5/5.
- `pnpm --filter backend test:e2e -- assistant-lifecycle` → 18/18.

### Baseline observations (before this fix)

- Backend assistant unit suites were green (23 suites, 298 tests).
- The two `assistant-lifecycle` e2e tests failed at the base commit because they
  still expected `POST …/approve` to return `APPROVED` after the S3 atomic
  approve+execute change. They were updated to the shipped contract.
- The gateway allowlist test failed at the base commit (see §5).
- Local `node_modules` had a corrupted `aria-query@5.3.0` (missing
  `definitionRole.js`) that broke jsdom tests; restored the exact 5.3.0 tarball
  from npm and re-ran frontend/admin tests (node_modules only, not committed).

---

## 4. Rollback

Everything is on the `fix/assistant-sales-sync` branch; `main` is untouched at
`1a5b5c5`.

```powershell
# full rollback to the pre-fix state (discard branch work)
git switch main
git branch -D fix/assistant-sales-sync
# optional: drop the rollback tag once satisfied
git tag -d pre-assistant-sales-sync-fix-backup

# or, after the fix is committed on the branch, revert just that commit
git revert <fix-commit-sha>
```

The rollback tag `pre-assistant-sales-sync-fix-backup` remains available unless
explicitly deleted. No schema or data migration is part of this fix, so rollback
is code-only.

---

## 5. Pre-existing failures / follow-ups (not introduced here)

1. **Gateway model allowlist — the only red backend unit test.**
   `apps/backend/src/config/gateway-config.spec.ts:87` requires every active
   `model:` in `apps/gateway/config.yaml` to be in `VERIFIED_MODELS` (the four
   IDs confirmed by `apps/backend/scripts/tool-calling-spike.mjs`). The config
   has `bedrock/us.amazon.nova-2-lite-v1:0` as the primary assistant model
   (introduced 2026-12-06 as Nova Lite, switched 2026-12-09 to Nova 2 Lite),
   but the spike has no Bedrock provider and the allowlist has no Nova ID.
   **Left untouched on purpose** — adding it without re-verification would
   weaken the Q-005 guard, and reverting the primary model is a product/routing
   decision. Follow-up: add a Bedrock probe with AWS credentials and re-run the
   spike (English + Swahili), then add the ID; or switch the primary back to a
   verified model.
2. **Chemist batch stock** items carry `quantity` without matching
   `stock_batches`, so every sale for those items fails (also manual). Error
   evidence: repeated `Insufficient stock across all batches` from the CHEMIST
   org. Needs a batch-sync/auto-batch decision.
   **Update 2026-12-22:** addressed in
   `docs/chemist-assistant-sale-progress-tracker.md` — Chemist batch deduction
   is now best-effort and the remainder comes from untracked item quantity
   (the item-level stock gate still rejects genuine overselling). Capturing
   batch/expiry metadata on generic stock-in paths remains a follow-up.
3. **Restaurant `/finance` revenue** excludes direct counter sales (home
   dashboard includes them). Needs a product decision on the revenue definition.
4. **Production schema drift** — missing `tax_registrations.vat_registered` /
   `etims_mode` columns caused earlier failed sales; requires the deployment's
   schema sync (`prisma db push` / migrate) rather than a code change.

---

## 6. Incidents / cleanup

- **Accidental migration attempt against the configured Supabase database.**
  Running `pnpm --filter backend exec prisma migrate deploy` from the repo root
  picked up `apps/backend/.env` (`DIRECT_URL`) before the local test env was
  set explicitly. The command failed at migration
  `20260624000000_add_invite_code` with "column already exists" (a migration
  already recorded as failed/rolled-back in October). Prisma recorded one
  failed, zero-step `_prisma_migrations` row. No schema/data changes were
  applied (`applied_steps_count = 0`). The exact new row was deleted, restoring
  the previous migration history. All subsequent migrate/e2e commands set
  `DATABASE_URL`/`DIRECT_URL` explicitly to the local Docker Postgres.
- Local e2e used a disposable Docker `postgres:16` container `hf-pg-test` on
  port 5432 and the committed `.env.test` credentials.
- The Windows ACL repair job started for the initial workspace-grant denial was
  stopped; the session moved to full access and the workspace was usable. The
  temporary ACL report/recovery files live outside the repo in
  `E:\LEINTUM\hisa-flow-acl-recovery` and were not committed.
- Temporary diagnostic scripts used for read-only aggregate queries were
  deleted; no production content was written to the repo.

---

## 7. Checklist

- [x] Reproduced/traced the full assistant → ledger → Sales/Home path
- [x] Identified the stale-cache root cause and the latent APPROVED-stuck hole
- [x] Created rollback tag and work branch before editing
- [x] Fixed frontend invalidation on all execution success paths
- [x] Hardened backend approval/executor failure persistence
- [x] Added unit, component and e2e regression coverage
- [x] Updated stale atomic-approval e2e tests
- [x] Ran typechecks, lint, format, theme checks, unit tests, e2e, build
- [x] Recorded results and the pre-existing gateway failure in this tracker
- [ ] Merge to `main` after review / CI on the branch
