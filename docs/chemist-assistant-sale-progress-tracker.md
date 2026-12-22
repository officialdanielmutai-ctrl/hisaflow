# Chemist Assistant Sale — Progress Tracker

- **Date:** 2026-12-22 (Africa/Nairobi)
- **Status:** Done — awaiting merge
- **Base commit:** `fa6ac76` (`main`, "fix(assistant): refresh sales and dashboard after approved writes")
- **Work branch:** `fix/chemist-assistant-sale-proposal`
- **Rollback tag:** `pre-chemist-assistant-sale-fix-backup` (points at `fa6ac76`)
- **Reported symptom:** on mobile, especially for Chemist businesses, reporting a
  sale makes the assistant say "sale recorded" but never presents an approval
  prompt, so no sale is processed.

---

## 1. Root-cause analysis

### Evidence from the configured database (read-only)

Recent `assistant_messages` for a Chemist organisation show the failure on
2026-12-17, 2026-12-21 and 2026-12-22:

> user: "We have sold 100 pcs of Panadol"
> assistant: "**Sale recorded** - **Item:** Panadol - **Quantity sold:** 100 pcs.
> The sale has been successfully recorded. Would you like to record any other
> sales or check your inventory?"

and, after the user typed "Apply sale", the same "**Sale recorded** … successfully
recorded" reply again. **No `assistant_proposals` row exists for any of those
turns** (the latest Chemist proposal at the time was 2026-12-11; the latest
proposal overall was a DUKA sale on 2026-12-21). With no proposal there is
nothing to approve and no executor run, so no ledger row is written.

### Root cause A (confirmed, direct): the fake-success guard only knew how to detect fake *proposal* claims

`AssistantAgentService.hasLeakedToolCallOrFakeProposal` flagged a reply when:

- it contained raw tool syntax (`record_sale(...)`), or
- with zero proposals, it contained proposal phrases such as "proposed to",
  "review and approve", "approve the proposal" or "ready for your review".

A completion claim like **"Sale recorded" / "The sale has been successfully
recorded."** is neither, so the text was accepted as the final reply. The agent
loop never nudged the model to call `record_sale`, and the user was never shown
an approval card.

The prompt already said "Never say a sale is done before approval", but the
model (Nova 2 Lite primary) still did it for Chemist turns. All 8 production
"Sale recorded" replies were Chemist turns; DUKA turns in the same window
created and executed normal `record_sale` proposals, so the tool gating is not
the difference (`record_sale` is offered to `CHEMIST`; covered by existing
tests).

### Contributing factor: conversation memory amplified the false claim

`AssistantMemoryService.history` replays the last 10 messages, including those
false "Sale recorded" assistant replies. Later turns therefore saw their own
success claims as few-shot examples and repeated the pattern. Beyond the guard,
this fix neutralises such historical claims before they reach the prompt.

### Root cause B (confirmed secondary blocker): Chemist stock without batch rows could never be sold

- `TransactionsService.create` deducts Chemist stock FIFO from `stock_batches`
  and used to throw `Insufficient stock across all batches` whenever the batch
  rows covered less than the sale quantity.
- In the configured data, three Chemist organisations (including the reporting
  one) had **zero `stock_batches` rows for any item**, while their
  `inventory_items.quantity` was non-zero (opening stock / stock-in through the
  generic purchase path). Even a correctly created sale proposal would fail at
  approval. The 2026-12-11 Chemist `record_sale` proposal did fail exactly this
  way (`Sell 200 pcs of Panadol` → `Insufficient stock across all batches`).
- So fixing the approval prompt alone would have moved the failure to the
  Approve tap instead of making the sale work.

---

## 2. Changes made

| File | Change |
|---|---|
| `apps/backend/src/modules/assistant/agent/assistant-agent.service.ts` | Added `claimsWriteCompleted()` — detects unbacked completion claims ("Sale recorded", "has been successfully recorded", "I've recorded…", "has been saved", Swahili variants, etc.) while leaving ordinary read answers ("There have been no sales recorded today.", "Sales recorded this week …") alone. When a claim appears with no proposal, the loop nudges once and requires the model to call the real write tool; if it still refuses, the user gets an honest "couldn't prepare that action, so nothing was saved" reply — the false confirmation can never reach the user. When a proposal already exists, the misleading text is replaced with "I've prepared N proposal(s) … Nothing is applied until you approve" (no extra tool call → no duplicate proposal). Historical assistant messages with completion claims are neutralised before being replayed as model context. Strengthened the system prompt: chat text never records anything; `record_sale` only prepares a proposal; only the in-app Approve control applies it; "Apply sale"/"confirm" in chat is not an approval. |
| `apps/backend/src/modules/transactions/transactions.service.ts` | Chemist FIFO batch deduction is now best-effort: deduct batches that exist (soonest expiry first), and let any remainder come from untracked `InventoryItem.quantity`. The item-level `newQty < 0` check remains the authoritative stock gate, so real overselling is still rejected. Added `organizationId` to the batch query. The notes show how much came from batches and how much from untracked stock. |
| `apps/backend/src/modules/assistant/agent/assistant-agent.service.spec.ts` | +5 tests: "Sale recorded" without a tool call is retried and the next `record_sale` call produces a proposal; a repeated fake claim never reaches the user; completion claim with an existing proposal becomes the review prompt without a second tool call; ordinary read answers mentioning recorded sales are not flagged; history with a fake claim is neutralised. |
| `apps/backend/src/modules/transactions/transactions.service.spec.ts` | Replaced the old "rejects a deduction that exceeds batch stock" expectation with two tests: partial batch coverage uses untracked stock for the remainder; a fully untracked Chemist item can be sold. The general "SALE that would drive stock negative" rejection test is unchanged. |
| `apps/backend/test/assistant-lifecycle.e2e-spec.ts` | New e2e: a Chemist org whose item has quantity but zero batch rows proposes `record_sale`, approves it, gets `EXECUTED`, stock drops 10 → 7, and the SALE ledger row is written. |

No database migration or schema change. The AI proposal/approval boundary, the
args-hash check and the executor's audit remain in place.

---

## 3. Tests and verification (2026-12-22)

| Gate | Command | Result |
|---|---|---|
| Backend typecheck | `pnpm --filter backend typecheck` | ✅ |
| Frontend / admin / theme / e2e typecheck | respective `tsc --noEmit` commands from CI | ✅ |
| Format check | `pnpm format:check` | ✅ |
| Lint | `pnpm lint` | ✅ 5/5 tasks |
| Theme tests + generated CSS diff | `pnpm --filter @hisaflow/theme test` → `generate` → `git diff --exit-code` | ✅ 14/14, no CSS diff |
| Backend unit | `pnpm --filter backend test -- --runInBand` | ⚠️ 1054/1055 passed; only the pre-existing gateway allowlist failure (unchanged, see §5) |
| Backend e2e (real Postgres 16, local Docker) | `pnpm --filter backend test:e2e` (explicit local `DATABASE_URL`/`DIRECT_URL`) | ✅ 4/4 suites, **40/40** (assistant-lifecycle 19/19 incl. new Chemist case) |
| Frontend | `pnpm --filter frontend test` | ✅ 61 files, 546/546 |
| Admin | `pnpm --filter admin test` | ✅ 12/12 |
| Build | `pnpm build` with CI dummy `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `NEXT_PUBLIC_API_URL` | ✅ 5/5 tasks |

Focused during development:

- `pnpm --filter backend test -- --runInBand src/modules/assistant/agent/assistant-agent.service.spec.ts src/modules/transactions/transactions.service.spec.ts` → 31/31.
- `pnpm --filter backend test:e2e -- assistant-lifecycle` → 19/19.

---

## 4. Rollback

- Code-only change on branch `fix/chemist-assistant-sale-proposal`; `main` is
  untouched at `fa6ac76` until merged.
- Tag `pre-chemist-assistant-sale-fix-backup` → `fa6ac76`.
- After merging, `git revert <fix-commit-sha>` restores the previous behaviour.
  No migrations/data changes are involved.

---

## 5. Pre-existing failure carried over (not introduced here)

`apps/backend/src/config/gateway-config.spec.ts:87` still fails because the
gateway's primary `bedrock/us.amazon.nova-2-lite-v1:0` is not in the
tool-calling-spike allowlist. This was already red at the rollback commit and
is documented in `docs/assistant-sales-sync-progress-tracker.md` §5; the gateway
was not reachable to re-verify, so the guard was left intact.

---

## 6. Follow-ups (not blocking this fix)

- Chemist stock received through paths other than `receive_stock_batch`
  (generic `record_purchase`, opening stock, adjustments) still creates no
  `stock_batches` rows. Sales now work because the item quantity is
  authoritative and batch deduction is best-effort, but lot-level expiry
  tracking remains incomplete for that stock. Capture expiry/batch on stock-in
  (or auto-create an "untracked" lot) as a follow-up.
- Expired-batch sale guard / batch-specific write-off / money-at-risk reporting
  (open finding F-35) remain open; this change does not alter expiry rules.

---

## 7. Checklist

- [x] Rollback tag and work branch created before edits
- [x] Read-only evidence gathered from recent Chemist assistant messages/proposals
- [x] Confirmed the missing approval card came from an unguarded fake "Sale recorded" reply
- [x] Confirmed the Chemist batch gate would block the subsequent approval
- [x] Fixed the fake-completion guard, retry/nudge, history and prompt
- [x] Made Chemist batch deduction tolerate untracked stock while keeping the stock gate
- [x] Added unit and e2e regressions for both fixes
- [x] Ran typechecks, lint, format, theme, unit, e2e and build
- [x] Recorded results and follow-ups in this tracker and the project tracker
- [ ] Merge to `main` (and verify on the mobile device)
