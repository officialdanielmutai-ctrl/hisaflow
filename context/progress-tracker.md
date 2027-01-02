# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- Stage 1 — Foundation Layer (Not started)

## Current Goal

- Set up monorepo structure, design system tokens, app shell, backend
  infrastructure, and authentication core before any feature work begins.

## Completed

- **2026-12-24 (post-rollout fix) — Chat Internal Server Error: production was
  missing the chat tables.**
  - After enabling `team_chat` globally, the chat screen 500'd. Read-only prod
    check: `pg_tables like 'chat%'` returned 0; production `_prisma_migrations`
    only has 3 old rows (incomplete), so `prisma migrate deploy` was NOT used.
  - Applied the five additive chat migration SQLs directly to production in one
    transaction (`…000000_add_team_chat`, `…000200_add_chat_sections`,
    `…000300_add_chat_preferences`, `…000400_add_chat_rate_counters`,
    `…000500_add_chat_retention`; CREATE TABLE/INDEX/FK only). Verified 18
    `chat*` tables and Prisma queries for all chat models; flag still GLOBAL
    enabled 100%. Docs: PROGRESS §Post-rollout fix, FOUND_ISSUES F11.
- **2026-12-24 (post-build) — Team Chat test rollout enabled globally.**
  Production `feature_flags` row upserted: `team_chat` / `GLOBAL` / scope_value
  `''` / enabled `true` / rollout 100% / updatedBy `chat-test-rollout` (verified
  by read-back). Production had 25 orgs and 0 subscriptions → all on the default
  Team trial, so the TeamChat tier gate passes for every org; no code change
  needed. Rollback = set the flag row `enabled=false`/delete. Production API
  `/chat/availability` + `/chat/chats` return 401 without a token (routes live).
  Unauthenticated frontend app paths are rewritten to 404 by Clerk, so `/chat`
  page could not be curl-verified. Docs: `docs/chat/PROGRESS.md` §Test rollout.
- **2026-12-24 (goal round 11) — Team Chat staging load/delivery-latency probe.**
  - New `scripts/chat-load.mjs` + root `pnpm chat:load`: opens real fetch SSE
    stream with Clerk token, sends N REST messages with unique clientMessageIds,
    reports delivered/lost/duplicates/failedSends/p50/p95/max; non-zero exit on
    loss. New `docs/chat/LOAD_TEST.md` (env vars, usage, acceptance checklist).
    `node --check` ✅.
  - **Not run here**: needs staging API URL + Clerk token + chat channel (not
    available in this environment). To be run before staged rollout.
  - Gates: format, lint, all tsc, theme 14/14, frontend 570/570, admin 12/12,
    build 5/5 (backend untouched; last full unit 1078/1079, e2e 64/64).
    Remaining Layer 9: run staging load probe, remaining small hit areas,
    device screen-reader/contrast audit, link previews.
- **2026-12-24 (goal round 10) — Team Chat focus trap + retention settings UI.**
  - New `hooks/useDialogFocus.ts` (focus first control, Tab trap, Escape, restore
    opener) used by the new-chat and notification-preferences dialogs; new
    `hooks/useDialogFocus.spec.tsx` test.
  - Owner-only “Keep messages for (all chats)” selector in chat details wired
    to `GET/PATCH /chat/retention` (Forever/30/90/180/365 days).
  - Gates: format, lint, all tsc, theme 14/14, frontend 570/570, admin 12/12,
    build 5/5. Backend untouched this round (last full: unit 1078/1079,
    e2e 64/64). Remaining Layer 9: load test, remaining small hit areas,
    device screen-reader/contrast audit, link previews.
- **2026-12-24 (goal round 9) — Team Chat organisation retention setting.**
  - Additive migration `20261224000500_add_chat_retention` adds
    `chat_retention_settings`. `GET /chat/retention` (any member),
    `PATCH /chat/retention` (OWNER only, 403 otherwise; null or 1–3650 days).
  - `ChatService.pruneExpiredMessages` deletes messages older than the window
    (thread replies cascade) + old ChatEvent rows; `listChats` triggers it
    opportunistically at most hourly per org. No settings UI yet.
  - Chat e2e 22/22; full e2e 64/64; backend unit 1078/1079 (only pre-existing
    gateway failure); frontend 569/569; admin 12/12; theme 14/14;
    format/lint/typechecks/build 5/5 green. Docs updated.
  - Remaining Layer 9: load test, focus trap/restore, remaining small hit areas,
    device screen-reader/contrast audit, link previews, retention UI.
- **2026-12-24 (goal round 8) — Team Chat accessibility tweaks:** primary chat
  controls enlarged to 44 px (`h-11 w-11`: header activity/new channel/new DM,
  back, details, composer mention/attach/link/send, thread close/send, details
  close, modal closes); new-chat and notification-preferences dialogs close on
  Escape. `docs/chat/ACCESSIBILITY.md` updated (remaining: message action-bar /
  reaction-chip hit areas, focus trap & focus restore, device SR/contrast audit).
  Gates: format, lint, all typechecks, theme 14/14, frontend 569/569, admin
  12/12, build 5/5 (backend untouched this round; last full run 1078/1079 unit,
  63/63 e2e).
  - Remaining Layer 9: load test, org retention setting, focus trap/restore,
    remaining small hit areas, device screen-reader/contrast audit, link previews.
- **2026-12-24 (goal round 7) — Team Chat shared Postgres rate limiter +
  accessibility pass.**
  - Additive migration `20261224000400_add_chat_rate_counters` adds
    `chat_rate_counters`; `hitSendRateLimit` is now an atomic Postgres
    upsert+increment per fixed one-minute bucket (30/user, 120/org → 429), safe
    across API instances; old buckets swept opportunistically. In-memory map
    removed. Caveat: fixed bucket, not sliding window.
  - New `docs/chat/ACCESSIBILITY.md` (what is done + what remains: 44px targets,
    focus trap, device screen-reader/contrast audit). Message list now
    `role="log"` `aria-live="polite"`; typing line `aria-live="polite"`.
  - Gates: format/lint/all typechecks ✅, theme 14/14, frontend 569/569,
    admin 12/12, backend unit 1078/1079 (only pre-existing gateway failure),
    backend e2e 63/63 (chat 21), build 5/5 ✅.
  - Remaining Layer 9: load test, org retention setting, touch-target
    enlargement + focus trap, device screen-reader/contrast audit, link previews.
- **2026-12-24 (goal round 6) — Team Chat per-user quiet hours + push preview
  preference.**
  - Additive migration `20261224000300_add_chat_preferences` adds
    `chat_user_preferences` (org+user): quietStart/quietEnd minutes in EAT and
    previewsOff. `GET/PATCH /chat/preferences` (own row only); both bounds or
    neither, start ≠ end.
  - `chat-quiet-hours.ts` (`eatMinutesOfDay`, `isQuietTime`, cross-midnight
    windows) with 4 unit cases. `dispatchPush` skips push inside a recipient's
    quiet window (unread still updates in-app) and sends preview-off users
    `New message in #channel` (DMs already text-free). UI “Quiet hours” dialog
    with time inputs + hide-previews checkbox.
  - Chat e2e **21/21**; backend unit **1078/1079** (only pre-existing gateway
    failure); full e2e **63/63**; frontend 569/569; admin 12/12; theme 14/14;
    format/lint/typechecks/build 5/5.
  - Remaining Layer 9: load test, org retention setting, full accessibility
    audit, per-instance rate limiter, link previews.
- **2026-12-24 (goal round 5) — Team Chat custom sidebar sections (Layer 7
  complete).**
  - Additive migration `20261224000200_add_chat_sections` adds `chat_sections`
    and `chat_section_items` (user/org private, unique section+channel).
  - Endpoints: list/create/rename/delete sections + add/remove channel; always
    scoped to (organizationId, userId); channel add validates membership;
    listing drops channels the user left; ≤20 sections, name ≤60.
  - UI: section chips filter the chat list, `+ Section` prompt creates one,
    details panel toggles a chat in/out of each section.
  - Chat e2e **20/20** (new section privacy/membership/rename/delete test);
    full e2e **62/62**; frontend 569/569; admin 12/12; theme 14/14; backend unit
    1074/1075 (only pre-existing gateway failure); format/lint/typechecks/build
    5/5 green. Docs updated.
  - Layer 9 remaining: load test, retention setting, accessibility audit,
    quiet hours, per-instance rate limiter, link previews.
- **2026-12-24 (goal round 4) — Team Chat self-service chat export + rich-text
  formatting subset.**
  - `GET /exports/my-chat-messages` (any role) returns a CSV of the caller's own
    authored chat messages (id, createdAt, channel, seq, body, editedAt,
    threadRootId, deletedAt); other people's messages incl. DMs are never
    included, deleted rows export as `[deleted]`. Controller passes
    CurrentUser and declares the literal route before `:dataset`;
    DataExportModule added to the e2e app; e2e covers staff/owner isolation.
  - New `apps/frontend/lib/chat-format.tsx` (`renderChatBody`) renders the safe
    subset: **bold**, *italic*, `code`, http(s) links, `- ` bullet lists, as
    React nodes (HTML stays literal; no dangerouslySetInnerHTML). Wired into
    message rendering; 4 new vitest cases in `lib/chat-format.spec.tsx`.
  - Gates: format/lint/all typechecks ✅, theme 14/14, frontend **569/569**,
    admin 12/12, backend unit 1074/1075 (only pre-existing gateway failure),
    backend e2e **61/61** (chat 19), build 5/5 ✅. `docs/chat/HARDENING.md` and
    `docs/chat/PROGRESS.md` updated.
  - Remaining: Layer 7 custom sidebar sections; Layer 9 load test, retention
    setting, accessibility audit, quiet hours, per-instance rate limiter, link
    previews.
- **2026-12-24 (goal round 3) — Team Chat #alerts system channel + 100-cycle
  reconnect/replay e2e; Layer 8 complete.**
  - `#alerts` auto-provisioned (`systemKey 'alerts'`, isSystem), auto-joined via
    chat list like #general, **read-only** (sendMessage → 400). AlertsService
    (optional ChatService injection; AlertsModule imports ChatModule) mirrors
    alerts via `ChatService.postAlertToChat` from `upsertAlert` + daily-insight
    create; dedupes per alert through `ChatLinkedRecord(recordKind 'alert')`;
    system messages `authorId = null`; unread counts now include null-author
    messages for other members.
  - Layer 9: new e2e — 100 messages across 4 senders, after each send a
    cursor-only `/chat/events?sinceId=` replay asserts no duplicate event ids and
    every message exactly once; DB count 100.
  - Chat e2e **18/18**; full e2e **60/60**; backend unit 1074/1075 (only
    pre-existing gateway allowlist failure); frontend 565/565; admin 12/12;
    theme 14/14; format/lint/all typechecks/build 5/5 green.
  - Remaining for goal: Layer 7 custom sidebar sections; Layer 9 load test,
    retention & export, full accessibility audit, quiet hours, rich-text
    formatting, per-instance rate-limit caveat.
- **2026-12-24 (goal round 2) — Team Chat activity feed, linked record cards,
  channel templates, send rate limit, hardening doc.** Docs updated:
  `docs/chat/PROGRESS.md`, `docs/chat/HARDENING.md`.
  - L7: `GET /chat/activity` (caller's mentions + reactions on their messages,
    scoped to chats they still belong to) and a chat-list Activity panel.
  - L8: `linkedRecords` (deduped, ≤10) on send → `ChatLinkedRecord` → record
    chips in messages (product→inventory, invoice→finance, booking→bookings,
    note→notes, subscriber/guest/student); composer link prompt; business-type
    suggested channel templates in the new-channel modal. #alerts still pending.
  - L9 partial: sliding 60 s send window — 30/user and 120/org → HTTP 429;
    hardening doc records attachment authz, tenant isolation, privacy limits,
    rollout procedure and remaining load-test/export/a11y gaps.
  - Gates: format, lint, all tsc, theme 14/14, frontend 565/565, admin 12/12,
    backend unit 1074/1075 (pre-existing gateway only), e2e 58/58 (chat 16),
    build 5/5.
- **2026-12-24 (goal round 1) — Team Chat Layers 6–8 (attachments, search,
  message→Note).** Same branch history, docs `docs/chat/PROGRESS.md` updated.
  - L6: image upload → Postgres bytea (`ChatAttachment`/`ChatAttachmentBlob`),
    multipart `POST /chat/channels/:id/attachments` (JPEG/PNG/WebP ≤4 MB),
    `attachmentIds` linked on send (sender, ≤1 h, unattached), authorised
    `GET /chat/attachments/:id/content` (channel member or uploader-for-unsent,
    never public), client canvas downscale ≤1600 px, attach button + pending
    chips + authenticated image loader.
  - L7: `GET /chat/search?q=` PostgreSQL `simple` full-text search joined to the
    caller's `chat_members` (org scoped, hides deleted, group-DM join-time);
    chat-list search box with debounced results. Mute/close/pin/archive already
    present; activity feed + custom sections still pending.
  - L8: `POST /chat/messages/:id/to-note` creates a Note via NotesService with
    channel/author/link context and list lines as checklist items; per-message
    “save as note” action. Record cards, #alerts channel, channel templates
    still pending.
  - Verified: typechecks all, format, lint 0 errors, theme 14/14, frontend
    565/565, admin 12/12, backend unit 1074/1075 (only pre-existing gateway),
    backend e2e 56/56 (chat 14), build 5/5.
- **2026-12-24 — Team Chat v1 core (branch `feat/team-chat-v1`, rollback tag
  `pre-team-chat-build-backup` at `6438857`).** Docs: `docs/chat/DECISIONS.md`,
  `docs/chat/FOUND_ISSUES.md`, `docs/chat/PROGRESS.md`; framework committed as
  `HisaFlow Team Chat Build Framework.md`.
  - **Layers done:** 0 audit/decisions · 1 data + core API (new additive
    migration `20261224000000_add_team_chat`, 14 tables/enums for channels,
    members, messages w/ seq + clientMessageId idempotency, reactions, mentions,
    follows, saves, pins, attachments, linked records, events, presence; new
    `canManageChat` permission OWNER/MANAGER baseline; `TierFeature.TeamChat`
    Team/Growth; `team_chat` flag **off by default**) · 2 realtime (SSE
    `/chat/stream` replay + 25 s heartbeat + membership filter, `/chat/events`
    cursor fallback, PostgreSQL LISTEN/NOTIFY bus, typing/presence) · 3 UI
    shell (`/chat` lazy route, Chat nav entry + unread badge desktop/mobile,
    list filters/pins, conversation, optimistic composer + localStorage outbox
    retry, SSE/polling) · 4 depth (threads, reactions, mentions, edit/delete
    tombstone, pin/save, notification levels/mute/pin/close DM, archive, add
    members, new channel/DM modal, public channel discovery/join) · 5 push
    (per-user `sendPushToUsers`, per-chat level/mute/follow/mention routing,
    presence suppression, grouped `chat-<id>` tag, DM preview privacy).
  - **Gates:** typechecks all ✅, format ✅, lint ✅ (warnings only), theme 14/14
    + CSS unchanged, frontend 565/565, admin 12/12, backend unit 1074/1075
    (only pre-existing gateway allowlist failure), backend e2e 53/53 (5
    suites; new chat e2e 11), build 5/5.
  - **Still pending:** Layer 6 attachments (tables exist, endpoints/UI not
    built), Layer 7 search/activity/sections (mute/close/pin/archive done),
    Layer 8 record cards/message→note/#alerts/templates, Layer 9 hardening.
    Chat stays dark until the flag is turned on for a Team/Growth org.
- **2026-12-23 (evening) — Chemist fake-proposal guard, ISP revenue includes
  stock sales, permanent inventory delete via right-click/long-press (branch
  `fix/assistant-sales-isp-revenue-delete`, rollback tag
  `pre-chemist-isp-sale-delete-fix-backup` at `c0f05ba`).** Full record:
  `docs/assistant-sale-followup-progress-tracker.md`.
  - **Chemist:** production messages showed the model replying "**Sale proposal
    created** … Tap **Approve**" with zero new proposals after the first sale
    was approved. `hasLeakedToolCallOrFakeProposal` did not match that wording.
    Added `claimsProposalReady()` (proposal created/ready, for your approval,
    review/approve this proposal, tap Approve, approve the sale, proposal
    summary, …). With no proposal in the turn the loop nudges the model once to
    call the write tool; if it repeats, the reply is replaced with an honest
    "nothing was saved" message. Earlier proposal-claim history is neutralised
    too.
  - **ISP revenue:** the approved record_sale (30 m grounding wire × Ksh 250 =
    Ksh 7,500) was an inventory SALE row while the Monthly Revenue card summed
    only invoice payments. `getIspDashboardSummary` now adds direct
    over-the-counter stock sales (`subscriberId = null`) to monthlyRevenue,
    comparison and 7-day series, exposes `subscriptionRevenue` /
    `stockSalesRevenue`, and `FinanceBreakdownService` (Finance page,
    `get_sales_report`, `get_financial_breakdown`) follows the same definition.
    Equipment issued to a subscriber stays counted only via its invoice
    payments (no double count). No backfill needed; no schema change.
    `docs/metrics-dictionary.md` + ISP doc updated.
  - **Inventory delete:** right-click or 550 ms long-press on a ProductCard
    opens a "Delete item permanently" menu (also a keyboard-accessible
    three-dot actions button). A warning dialog ("This cannot be undone…")
    confirms; owner/manager only. New `DELETE /inventory/products/:productId`
    → `InventoryService.deleteProductPermanently` hard-deletes the product and
    its variants in one transaction. Refused with 409 when the item has stock
    ledger / table-order / recipe-ingredient history (append-only ledger).
  - **Verified:** backend unit 1074/1075 (only pre-existing gateway allowlist
    failure), e2e 42/42, frontend 561/561, admin 12/12, theme 14/14, all
    typechecks, format, lint, build 5/5.
- **2026-12-23 — Assistant vertical duty parity, incl. ISP stock-sale and P1
  tools (branch `fix/assistant-vertical-duty-parity`, rollback tag
  `pre-assistant-vertical-duty-fix-backup` at `317bc6e`).** Full record:
  `docs/assistant-vertical-duty-parity-progress-tracker.md`.
  - **Root finding (live evidence):** the ISP assistant answered "report a
    sale of 30 metres of the grounding wire" with "we don't have a direct tool
    to record sales of inventory items …"; an earlier identical request
    produced the wrong `record_purchase` proposal. `record_sale` was gated to
    DUKA/MINI_MART/RESTAURANT/CHEMIST only. `assistant_unsupported_intents`
    also showed the same ISP sale request twice and a guest-house "how many
    customers have we had so far?" request.
  - **Fix:** widened shared `record_sale` to ISP (one-off hardware/supply
    sales; `issue_equipment` stays the subscriber-linked path). Added the
    missing ISP P1 tools: `list_routers`, `test_router`, `router_suspend`,
    `router_reconnect`, `get_fleet_revenue` (read of the ISP dashboard summary,
    now extracted to `isp/isp-dashboard.ts` and shared with
    `IspController`). Router actions refuse unlinked subscribers and throw on
    a failed router result so the proposal ends FAILED. Added guest-house
    `list_guests` (total guest count). Added per-vertical duty-routing
    guidance to the agent prompt for all 8 business types. Frontend labels /
    suggestions / destinations updated.
  - **Audit:** every vertical checked against the approved backlog §4.3 —
    all P0/P1 duties are covered after this change; remaining backlog items
    are the P2 consent-gated communications (not built). Also fixed the
    pre-existing rolling-30 `periodDays` time-of-day flake in
    `FinanceService` (rounding gave 29 before midday EAT; the "Last 30 Days"
    range now always reports 30).
  - **Verified:** all typechecks, `format:check`, `pnpm lint`, theme 14/14 +
    CSS unchanged, frontend 547/547, admin 12/12, backend e2e 41/41,
    backend unit 1065/1066 (only the pre-existing gateway allowlist failure),
    `pnpm build` 5/5. Rollback is code-only; no migrations.
- **2026-12-22 — Chemist assistant sales now surface an approval and apply
  (branch `fix/chemist-assistant-sale-proposal`, rollback tag
  `pre-chemist-assistant-sale-fix-backup` at `fa6ac76`).** Full record:
  `docs/chemist-assistant-sale-progress-tracker.md`.
  - **Root cause A (confirmed):** the agent's fake-success guard only detected
    fake *proposal* wording ("proposed to", "ready for your review" …). For
    Chemist turns the model replied "**Sale recorded** … The sale has been
    successfully recorded." without calling `record_sale`; no proposal row was
    created, so no approval card appeared and nothing was written. Earlier
    fake replies in conversation memory reinforced the pattern.
  - **Root cause B (secondary blocker):** Chemist stock with no
    `stock_batches` rows could never be sold (`Insufficient stock across all
    batches`), so even a correct proposal would have failed at Approve. The
    reporting org had item quantities but zero batches.
  - **Fix:** added `claimsWriteCompleted()` + retry/nudge + honest fallback in
    `AssistantAgentService` (covers "Sale recorded", "successfully recorded",
    "I've recorded", Swahili variants; leaves read answers such as "no sales
    recorded today" alone), replaced completion claims with the review prompt
    when a proposal exists (no duplicate tool call), neutralised historical
    fake claims in the replayed history, and strengthened the system prompt
    (chat text never records anything; only the in-app Approve control does).
    `TransactionsService.create` now deducts Chemist batches FIFO best-effort
    and lets any remainder come from untracked item quantity while the
    item-level negative-stock gate remains authoritative.
  - **Tests:** agent spec +5, transactions spec updated to two fallback cases
    (partial-batch and no-batch), plus a Chemist e2e (propose → approve →
    EXECUTED, stock 10 → 7, SALE ledger row). Verified: all typechecks,
    `format:check`, `pnpm lint`, theme 14/14 + CSS unchanged, frontend 546/546,
    admin 12/12, backend e2e 40/40, `pnpm build` 5/5, backend unit 1054/1055
    (only the pre-existing gateway allowlist failure remains — see tracker §5).
- **2026-12-21 — Assistant-approved sales now reflect on Sales and Home
  (branch `fix/assistant-sales-sync`, rollback tag
  `pre-assistant-sales-sync-fix-backup` at `1a5b5c5`).** Full record:
  `docs/assistant-sales-sync-progress-tracker.md`.
  - **Root cause (confirmed):** after an assistant write executed, nothing
    invalidated the SWR cache behind the Sales/Transactions list, the Home
    dashboard and Finance. With `SWRProvider`'s global
    `dedupingInterval: 15000` and `revalidateOnFocus: false`, revisiting a
    recently fetched screen kept the old sales total/ledger visible — the
    backend ledger was correct (executed proposals had matching `SALE` rows).
  - **Root cause (latent hole, hardened):** an approval could remain `APPROVED`
    with no `errorMessage` when execution failed before the executor's `try`
    block (args hash, unknown tool, policy/flag, audit-start) or when context
    building failed; `AssistantService.approve` swallowed that error and
    returned the `APPROVED` proposal.
  - **Fix:** `revalidateAfterAssistantWrite()` (`lib/assistant-refresh.ts`)
    calls `mutate(() => true)` after every successful execution in
    `AssistantPanel` (approve→executed, execute, note save, confirm all) and
    in `/assistant/history` Retry; an `APPROVED`-but-not-applied approve now
    shows an explicit alert. Backend: context is built before approval, and
    every post-approval failure is persisted `FAILED` with `errorMessage` and
    an `execute_failed` audit row (plus a `markFailed` safety net that never
    overwrites `EXECUTED`).
  - **Coverage:** executor/symptoms unit tests (hash, policy, unknown tool,
    `markFailed`, context ordering), new `AssistantPanel.spec.tsx` (approve,
    retry, approved-not-applied) and `assistant-refresh.spec.ts`, plus an
    `assistant-lifecycle` e2e that approves a sale and asserts it is in
    `GET /transactions` and counted on `GET /analytics/dashboard`. Two stale
    e2e expectations for the old two-step approve→execute contract were
    updated to the shipped atomic flow.
  - **Verified (2026-12-21):** all typechecks, `format:check`, `pnpm lint`,
    theme tests + generated CSS diff, frontend 546/546, admin 12/12,
    backend e2e 39/39 (real Postgres 16), `pnpm build` 5/5. Backend unit
    1048/1049 — the only failure is the pre-existing gateway allowlist guard
    (`bedrock/us.amazon.nova-2-lite-v1:0` is not in the spike-verified list);
    left untouched because verifying it needs AWS credentials / a product
    decision (see tracker §5). Related but out-of-scope follow-ups: Chemist
    batch/stock mismatch, Restaurant `/finance` direct-sale revenue mix, and
    production tax-column schema drift.
  - **Rollback:** code-only; `git switch main` / `git revert <fix commit>`
    / tag `pre-assistant-sales-sync-fix-backup` (no migrations/data changes).
- **Stage 1 — Foundation Layer**:
  1. **Monorepo & project structure** — Initialised Next.js (frontend) and
     NestJS (backend) in a monorepo. Configured TypeScript strict mode, ESLint,
     Prettier, and shared `types/` package. (CI pipeline placeholder assumed via tools configuration)

## In Progress

- None (Moved to Completed)

## Next Up

### Stage 1 — Foundation Layer

1. **Monorepo & project structure** — Initialise Next.js (frontend) and
   NestJS (backend) in a monorepo. Configure TypeScript strict mode, ESLint,
   Prettier, and shared `types/` package. Set up CI pipeline.

2. **Design system foundations** — Implement all CSS custom property tokens
   from `ui-context.md` in `globals.css`. Configure Tailwind to reference
   tokens. Install and configure shadcn/ui. Build semantic component wrappers:
   `AttentionFeed`, `AlertCard`, `InventoryCard`, `OperationalSummary`,
   `ConfidenceBadge`, `StatusDot`.

3. **App shell & navigation** — Build mobile layout shell (top app bar, bottom
   navigation, safe-area containers), routing, and auth route guards. Do not
   build feature screens yet — structural infrastructure only.

4. **Backend infrastructure foundation** — NestJS app with PostgreSQL
   connection (Prisma), Redis connection (BullMQ + cache), R2/S3 storage
   abstraction, config service, structured logging, global exception filter,
   validation pipeline.

5. **Authentication core** — Clerk integration: phone OTP + Google OAuth on
   frontend, JWT validation guard on NestJS backend, organization membership
   guard, session management. All routes protected by default; public routes
   explicitly listed.

### Stage 2 — Operational Truth Core (follows Stage 1)

6. Organization domain, staff membership, basic RBAC (Owner / Manager / Staff)
7. Inventory item model + Prisma schema
8. Inventory ledger (append-only transaction events)
9. Inventory mutation engine (add, remove, adjust, wastage) + audit logging
10. Transaction domain model + service + linkage to inventory mutations

### Stage 3 — Core Operational Flows (follows Stage 2)

11. Inventory list screen (search, filter, cards, quick actions)
12. Inventory detail screen (quantity, recent activity, health, actions)
13. Quick Transaction Flow (mobile-optimised: sale, purchase, adjustment)
14. Transaction timeline feed

### Stage 4 — Operational Awareness (follows Stage 3)

15. Dashboard foundation (shell, summary cards, layout hierarchy)
16. Attention Feed (event prioritisation, severity logic, operational copy)
17. Alerts system (rules engine, alert model, feed, resolution lifecycle)
18. Operational intelligence engine (low stock detection, dead stock, trends,
    restock recommendations)

### Stage 5 — AI Assistance System (follows Stage 4)

19. AI proposal model + Prisma schema (non-operational until confirmed)
20. OCR upload pipeline (R2 upload → BullMQ job → Cloud Vision OCR)
21. AI review interface (editable proposals, confidence badges, correction
    flow, confirmation boundary)
22. Text parsing ingestion (LLM extraction from free-text inventory input)
23. AI commit pipeline (human-confirmed proposal → deterministic inventory
    mutation via transactions module)
24. CSV/Excel import with AI-assisted column mapping
25. Voice input (speech-to-text → transcript display → LLM extraction)

### Stage 6 — Resilience Layer (follows Stage 5)

26. Offline cache layer (critical dashboard data, recent inventory)
27. Pending action queue (transaction submissions while offline)
28. Connectivity awareness UI (offline banner, sync status)
29. Sync recovery engine

### Stage 7 — Notifications & Realtime (follows Stage 6)

30. Push notification delivery (PWA service worker)
31. WhatsApp notification via Meta WABA (daily summary, low-stock alert)
32. SMS delivery via Africa's Talking / Twilio
33. Realtime inventory updates (TanStack Query invalidation on mutation)

## Open Questions

- **OTP provider for V1**: Africa's Talking vs. Twilio vs. Mobile Sasa for SMS
  OTP delivery in Kenya. Recommendation: Africa's Talking (Kenya-native,
  competitive pricing, MPESA alignment). Needs pricing confirmation before
  Stage 1 auth work begins.

- **Voice input STT provider**: Google Cloud STT (60 min/month free, then
  $0.016/min) vs. OpenAI Whisper ($0.006/min, no free tier). A hybrid may be
  used (Google free tier, Whisper as overflow). Decision needed before Stage 5.

- **Gemini model version for production**: Gemini 2.5 Flash is the planned
  primary LLM. Confirm API availability and pricing before AI ingestion work
  begins (Stage 5).

- **Offline conflict resolution strategy**: V1 targets simple cache + queue
  (not full offline-first). Confirm: if two staff members submit conflicting
  stock adjustments while offline, does the system reject the second and
  surface an error, or attempt a merge? Decision needed before Stage 6.

- **Business type configuration scope**: The business type selector (duka,
  chemist, restaurant, school, etc.) should configure terminology and
  automation defaults. Which types are supported in V1, and what are the
  specific per-type differences? Needs product input before Stage 1 onboarding
  work begins.

- **Multi-branch support timeline**: Multi-branch operations are out of scope
  for V1 but the `organizations` schema should be designed to accommodate it.
  Confirm whether `branch_id` should be added to inventory and transaction
  tables in Stage 2 to avoid a painful migration later.

## Architecture Decisions

- **Modular monolith for backend (not microservices)**: NestJS with strongly
  isolated domain modules communicating via events. One deployable unit, one
  primary database. Microservices deferred until V2 scale demands it.

- **AI outputs are proposals, never direct mutations**: All AI ingestion paths
  produce an `InventoryProposal` record with `status: pending_review`. The
  `inventory` module owns the decision to accept and commit. This is a
  constitutional rule and must not be bypassed by any feature.

- **Append-only transaction ledger**: Inventory quantities are derived by
  replaying transaction events. No direct quantity mutations outside of the
  transactions module. This enables full auditability and historical
  reconstruction.

- **PostgreSQL is the single source of truth**: Redis is ephemeral. If Redis
  is wiped, operations continue from PostgreSQL. Caches and queue state are
  transient; business data is not.

- **Multi-tenant isolation via `organization_id`**: Every business-owned table
  carries `organization_id`. Repository helpers enforce scoping. Direct
  unscoped queries against business tables are a critical violation.

- **PWA-first (no native apps in V1)**: Reduces engineering cost significantly,
  aligns with the target demographic (Android-heavy, storage-constrained,
  WhatsApp-native). Native app deferred until product-market fit is validated.

- **Clerk for authentication**: Handles OTP, OAuth, session management, and
  device tracking. Avoids weeks of custom auth implementation. Free tier covers
  up to 50,000 monthly active users.

- **Deterministic intelligence before AI intelligence**: Rules-based alert
  generation (low stock thresholds, expiry date checks) is built in Stage 4
  before AI-powered anomaly detection. Business data must exist before
  intelligence can be meaningful.

## Session Notes

- **2026-11-13 — Assistant release deployed to production.** Commit `cc04fe1`
  is on `main`. GitHub Actions CI is green; the Vercel deployment completed;
  the Northflank `hisaflow` build and deploy succeeded; the backend root health
  check returns `200` at
  `https://p01--hisaflow--8fycj6t62r9g.code.run`; and the Cloud Run gateway
  health and a production `hisaflow-assistant` smoke set are green (6/6). The
  live characterization set is recorded in
  `context/assistant-characterization-2026-11-13.md` (22/22 primary-model cases,
  C16 ambiguity pass). The documented `app.hisaflow.com` / `api.hisaflow.com`
  split domains are not in DNS yet: production currently serves the app from
  `www.hisaflow.com` and the API from the Northflank host. Anonymous requests
  to protected app routes return a Clerk 404, not a marketing 404.

- **2026-11-13 — Assistant reporting, catalogue advice and natural replies.**
  Fixed the production report that the assistant could not answer sales
  questions and expanded the shared tool registry beyond vertical-only reads.
  New foundation read tools: `get_sales_report` (current period, credit sales,
  margin, top items, by-category and a same-length previous-period comparison),
  `analyse_catalogue` (fast movers, slow/dead stock, low stock, margin risks,
  packaging gaps, category gaps and labelled new-item ideas),
  `get_credit_summary`, `get_expense_report`, `get_active_alerts`,
  `get_purchase_report`, `get_recent_transactions`, `list_notes`,
  `get_tax_summary` and `list_team_members`; `resolve_alert`, `record_expense`,
  `record_income`, `adjust_stock`, `archive_inventory_item` and the now-shared
  `record_credit_payment` are governed write proposals. The agent prompt now
  routes sales, spending, credit, tax,
  notes and catalogue questions to those tools, adds practical advisory
  guidance (trade-offs, assumptions, next action) and explicit limits on
  medical, dosage, legal and accounting advice. The assistant reply renderer
  now presents light Markdown as natural prose, turns JSON fences into labelled
  values, renders tables as readable bullets, strips code/backticks and ignores
  horizontal rules/blockquote markers. The Finance inline ask box reuses the
  same renderer, so it no longer shows raw Markdown either. Suggestion chips
  and tool labels cover the new tools. Guards: `assistant-reporting-tools.service.spec.ts`,
  `assistant.module.spec.ts` (reporting tools in all eight verticals),
  `assistant-agent.service.spec.ts`, `lib/assistant.spec.ts`,
  `AssistantMessageText.spec.tsx`. The live-model characterization pass
  (`apps/backend/scripts/assistant-characterization.mjs`) passed 22/22 cases on
  the primary assistant model and 6/6 smoke cases through the production
  gateway, including the C16 ambiguity case (two sugar matches asked, no sale).
  Results: `context/assistant-characterization-2026-11-13.md`. The eval also
  exposed a real Groq rejection of optional `null` arguments; the registry now
  makes every non-required primitive nullable and the shared validators treat
  `null` as absent, with a registry regression test. Verified: backend `tsc` +
  assistant suite (21 suites / 244 tests), frontend `tsc` + assistant Vitest
  (56 tests), and module ESLint with no errors. The only remaining assistant
  field work is an owner-device session on the new reporting/advice tools.

- **2026-11-13 — LiteLLM gateway moved to Cloud Run.** Deployed
  `hisaflow-litellm` in GCP project `hisaflow`, region `europe-west1`, with the
  official LiteLLM proxy command against the existing image
  (`ghcr.io/officialdanielmutai-ctrl/hisaflow-gateway:sha-debe792`): 1 vCPU,
  2 GiB RAM, min 0 / max 2 instances, request-based billing with CPU throttled
  outside requests, 300s timeout, public Cloud Run URL
  `https://hisaflow-litellm-cgqiivalxa-ew.a.run.app`. Set the provider keys,
  rotated master key, `LITELLM_LOCAL_MODEL_COST_MAP=True` and `TZ=UTC`;
  `PORT` is Cloud Run-reserved (8080). Updated the Northflank backend
  `LITELLM_BASE_URL` to `https://hisaflow-litellm-cgqiivalxa-ew.a.run.app/v1`
  with the matching master key, restarted it, and deleted the old Northflank
  `hisaflow-gateway` service. Verified health, `/v1/models`,
  `hisaflow-standard`, `hisaflow-assistant`, `hisaflow-vision` and SSE
  streaming (all 200). The Cloud Run MCP `deploy_container_image` tool cannot
  preserve command/env/memory/scaling, so production changes must use the Cloud
  Run Admin API or a full-spec deploy script (F-43). See
  `hisaflow-deployment.md` §2.2 and findings F-40–F-43.

- **2026-11-10 — LiteLLM gateway deployed on Northflank.** Created the separate
  `hisaflow-gateway` deployment service in project `default` (Europe West,
  `nf-compute-20`, 512 MB, port 4000,
  `https://http--hisaflow-gateway--8fycj6t62r9g.code.run`). The official
  LiteLLM proxy OOM-killed at 512 MB and the 1 GB plan is rejected by the free
  project allowance (1 GB total, shared with the 512 MB API service), so
  `apps/gateway/app.py` runs the same `config.yaml` model aliases and fallback
  chain through the LiteLLM SDK + FastAPI/uvicorn on the pinned
  `main-v1.80.15-stable` image. Published as
  `ghcr.io/officialdanielmutai-ctrl/hisaflow-gateway:sha-debe792` (commits
  `70fa860` and `debe792`); the service uses ~45–63% of 512 MB and serves
  health, `/v1/models`, standard/assistant/vision completions and SSE streaming
  with `200`s. Also replaced the gateway's invalid Gemini key with the valid
  API-service key, rotated `LITELLM_MASTER_KEY`, pointed the backend's dead
  Railway `LITELLM_BASE_URL` at the Northflank gateway, and added the missing
  `ROUTER_ENCRYPTION_KEY` to the API service; the next reconciliation cycle
  logged `Timeout` instead of “key not set”, confirming decryption runs. See
  `hisaflow-deployment.md`
  §2.2 and F-39–F-42. Remaining: a paid/allowance increase to run the official
  1 GB proxy, and a reachable MikroTik field test. **Superseded by the
  2026-11-13 Cloud Run move above; the Northflank gateway was removed.**

- **2026-11-06 — Vertical Value Checklist implementation pass.** Acted on the
  3 November audit instead of leaving it as a status report. Fixed the blockers
  that were code problems: stock quantity edits now write an `ADJUSTMENT`
  ledger row with the actor (F-28); every remaining relative `/api/...` fetch
  in table orders, chemist batch receipt, wholesale tiered pricing and student
  detail now goes through `apiGet/apiPost` (F-29), with the batch/pricing
  sheets reachable from Edit Variant; School Fees invoices/defaulters/summary
  tabs and student detail are live (F-30); owner CSV export exists for
  inventory, transactions, invoices, fee invoices, credit and tax via
  `/exports/:dataset` and Settings → Your data (F-31); and a daily
  `IspBillingCycleJob` generates and issues invoices idempotently (F-32).
  Table orders also gained an add-item flow, ledgered/guarded close, and the
  service-plan UI was corrected to the real Prisma cycle enum (F-38).
  Cross-checked production through Northflank: service `hisaflow` build
  SUCCESS, deployment COMPLETED at `0d0cada`, hourly suspend and 15-minute
  reconciliation jobs running. Production logs exposed
  `ROUTER_ENCRYPTION_KEY env var is not set`, recorded as F-39; router actions
  cannot work live until that secret is configured. Verification: repo
  typecheck 5/5, lint 0 errors (warnings only), backend **112 suites / 896
  tests**, frontend **56 files / 309 tests**, build 5/5. The checklist now has
  a status mark on all 123 questions: **46 code-verified, 48 partly, 27 no,
  2 unknown**. Remaining decisions/field work: C19 trial enforcement, C24
  retail/fee tax, real MikroTik and installed-iOS sessions. See the checklist
  §12–§13 and `hisaflow-open-findings.md` F-28–F-39.

- **2026-11-03 — Northflank LiteLLM gateway image path.** Added
  `.github/workflows/gateway-image.yml` to build `apps/gateway` and publish the
  custom LiteLLM gateway image to GHCR. Northflank's second service (Deploy
  with Docker image) should use
  `ghcr.io/officialdanielmutai-ctrl/hisaflow-gateway:latest`, or the immutable
  `sha-<commit>` tag. Fixed the Docker build context in `docker-compose.yml`
  (the Dockerfile needs `apps/gateway` as context because it copies
  `config.yaml`) and added `EXPOSE 4000`. Documented the env split: gateway gets
  `LITELLM_MASTER_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` and
  `GEMINI_API_KEY`; the main backend gets the ETIMS/Paystack values plus
  `LITELLM_BASE_URL=https://<gateway-service>/v1` and the same master key.
  The GHCR package may need to be made public or pulled with a Northflank
  registry credential. No application test suite changed; workflow YAML parses
  and the existing CI baseline remains green.
- **2026-11-03 — Vertical Value Checklist readiness audit.** Audited every one
  of the 123 owner questions against the code, tests and build rather than
  guessing from the scope docs. Added a code-evidence table to
  `HisaFlow Vertical Value Checklist.md` §12: **38 code-verified, 51 partly,
  31 no, 2 unknown**. The audit deliberately does not call any row the
  document's final "Yes" because no real-owner/device session was run. Critical
  findings: the landing page's owner M-Pesa "automatically matched" copy was
  corrected to honest recording copy (the customer-payment reconciliation
  feature remains unbuilt and unclaimed); the 14-day trial is promised but not
  enforced; tax only covers `Invoice` rows, not retail sales or school fee
  invoices; stock corrections bypass the ledger; and the restaurant, chemist
  batch, wholesale pricing and student-detail screens call non-existent relative
  `/api/...` paths. School fee tabs are placeholders, owner data export is
  missing, and ISP invoices are not generated on a billing cycle. Added the
  blockers/high findings to `hisaflow-open-findings.md` as F-27–F-37. The only
  application change was the honest marketing copy correction in
  `content.ts`; after that edit, frontend 55 files / 307 tests, repo typecheck
  5/5, lint 0 errors (warnings only) and the production frontend build all pass.
  Backend was unchanged (last full run: 110 suites / 884 tests). The next step is
  the Section 11 owner-device validation and prioritisation of the documented
  gaps. **Superseded by the 2026-11-06 implementation pass below: 46
  code-verified / 48 partly / 27 no / 2 unknown.**
- **2026-10-30 — Paystack live connection.** Connected the backend to the
  live Paystack account using the live secret/public keys in the ignored
  backend `.env` (never committed). Verified the live credentials against
  Paystack (`GET /balance` and `GET /plan`), created the live Solo (KES
  2,500/month) and Team (KES 5,500/month) plans, and persisted their plan
  codes on `HisaflowPlan` so checkout no longer needs to provision them on
  first use. The public key is also available to the frontend as
  `NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY` for future inline checkout, though the
  current server-initialised redirect flow does not require it. Extended
  backend CORS to the `hisaflow.com` app/admin origins and documented the
  remaining dashboard step: set Paystack’s live webhook URL to
  `api.hisaflow.com/webhooks/paystack`. The live keys were shared during setup
  and should be rotated after handoff; rotation must update both the backend
  env and Paystack's webhook signing secret.
- **2026-10-29 — Walkthrough targeting, AI hand-off and landing polish.**
  Lowered the "hassle" pen underline (its first stroke now clears the glyph
  bottoms) and separated the two strokes with a deliberate gap. The room media
  tile's notification moment is now a full-surface phone shade: a new dark
  background slides down over the dimmed front-desk view, carries the three
  notifications, then retracts before the loop. The first-run walkthrough now
  resolves page-specific anchors before a `main` fallback, targets compact
  page regions (Home header, inventory/sales/finance headers, vertical page
  headers, the assistant composer and the customise control) instead of whole
  pages, and no longer relies on document order for comma-separated selectors.
  The spotlight polls and observes the target's size, so it follows layout
  changes while the user types; the AI step unlocks on the first keystroke and
  stays unlocked after send clears the composer. The tooltip is measured and
  clamped inside the viewport, keeping the AI step's Next button reachable.
  Verified: frontend 35 Node tests + 55 Vitest files / 307 tests, typecheck,
  lint (warnings only, no errors) and the production build pass; the full tour
  was also driven in a real browser at 1280×900 and 390×844.
- **2026-10-29 — Landing problem section, auth motion and first-run tour.**
  The landing problem section reads "No more hassle" with a red double pen
  underline scrolling in immediately beneath the word; the old paragraph is
  gone. Both media tiles now play short app walkthroughs: stock ingestion and
  scrolling into low stock; room check-in, scrolling and a pulled-down phone
  notification shade that brings its own background down and retracts again.
  The auth shell keeps the original HisaFlow green (#1F7A5A) and light sheet
  independent of the app theme, and its three-chevron motif is now an animated
  connected-operations orbit. Added an interactive first-run walkthrough that
  navigates to each feature, spotlights/encircles the page-specific target
  (including sales), persists after the first auto-open, adapts to the org's
  business type, keeps the spotlight aligned while layout changes, requires the
  user to type a message on the AI step before continuing, and can be replayed
  from Settings → Help. Added regression tests for the walkthrough, persistence,
  pen underline, copy and auth/marketing theme isolation.
- **2026-10-27 — Landing-page palette isolation.** The public landing page was
  inheriting the signed-in named theme, so a saved Lagoon theme turned the
  marketing surface dark and produced white-on-white controls. The marketing
  subtree now pins its own fixed light brand palette and explicitly restores
  white inverse controls, independent of app theme selection. Added a
  marketing-theme regression test. Also documented Railway's BuildKit
  overlay-cache error as a builder/cache issue unrelated to the GitHub pnpm
  action version or `Dockerfile.northflank` (Railway only auto-detects a root
  file named `Dockerfile`).
- **2026-10-24 — Device business-logo upload.** Settings → Business now
  accepts a logo directly from the device as well as a pasted URL. The browser
  validates PNG/JPG/WebP files (5 MB cap), crops them to a square and resizes
  them to a compact WebP data URL before saving. The existing branding endpoint
  now accepts these persisted image data URLs while rejecting malformed,
  non-image or oversized values; the URL path still works. Added back-end
  validation tests and front-end card/helper tests, plus a real-browser check
  that the canvas conversion produces a small `data:image/webp` result.
- **2026-11-25 — Data Integrity Overhaul Across All Verticals.** Full audit,
  diagnosis, backend aggregation, and frontend wiring to ensure every dashboard
  visual, card, and chart faithfully reflects backend database records (see
  `hisaflow-data-integrity-brief.md`):
  - **Phase 0 & A:** Delivered `docs/data-integrity-inventory.md`,
    `docs/data-integrity-diagnosis.md`, `docs/metrics-dictionary.md`, and
    reusable audit script `apps/backend/scripts/audit-data-integrity.ts`.
    Shared types in `packages/types/src/index.ts`.
  - **Phase B (Backend):** Built `time-buckets.ts` resolving all ranges in
    `Africa/Nairobi` (EAT, UTC+3) with zero-filled hourly/daily/monthly series;
    rewrote `analytics.service.ts` and `vertical-analytics.service.ts`; fixed
    Wholesale `creditRecord.findMany` pagination/take:5 bug; excluded Restaurant
    composite ingredient rows from revenue totals; fixed Guest House maintenance
    room exclusion; fixed ISP revenue to sum actual `Payment.amount` records;
    implemented honest comparisons returning `deltaPct: null` when previous total
    is 0 (no fake +100%).
  - **Phase C & D (Frontend):** SWR cache invalidation on logout and org switch
    (`useMyOrganization.tsx`, `SWRProvider.tsx`); Serwist SW NetworkOnly routing
    for analytics endpoints; removed `DEFAULT_DATA` fixture (42k/68k/145k) and
    hardcoded `+17.8% peak` badge from `ModernAnalyticsChart.tsx` in favour of
    honest empty states and computed peak-vs-average deltas; wired desktop Bento
    and mobile chart to `selectedPeriod.dailyPerformance` and `sevenDaySales`.
  - **Phase E (Verticals):** Removed all hardcoded percentage deltas and
    single-scalar multiplier sparkline arrays from `features/dashboard/config/*.ts`
    for retail, chemist, restaurant, wholesale, guest-house, isp, and school.
  - **Phase F (Guardrails & CI):** Added backend reconciliation suite
    `data-integrity.spec.ts` (9 tests) and frontend guard suite
    `lib/data-integrity-guard.spec.ts` (36 tests) enforcing that no hardcoded
    fake analytics fixtures or deltas can creep into production code. Full CI
    passed (971 backend + 360 frontend tests).
- **2026-10-24 — Settings vertical gating and logo wiring.** Settings now
  renders the existing Business logo card for owners/managers, so the logo in
  the signed-in shell can be changed from Settings and reset to the email
  fallback. The Hardware section and `RouterSettingsCard` are now gated behind
  `isIsp`, so MikroTik setup only appears for ISP organisations; all other
  verticals keep Team management without any router controls. Added Settings
  page tests for the ISP/non-ISP and owner/manager cases.
- **2026-11-28 — Inventory Intelligent Deduplication & Additive Product Engine.** Added
  automatic duplicate reconciliation and format attachment for inventory items across backend
  and frontend. When a user records an item with a matching or similar name (e.g. 'panadol'
  matching 'Panadol', or typo 'panadoll'), the backend reconciles and updates the existing
  product slot (restocking stock quantity, updating prices, and recording an adjustment ledger
  transaction) rather than generating duplicate product slots. If the entry specifies a new
  quantity format (e.g. '100s', 'Box of 100', or new packaging unit), it updates/attaches the
  new variant/packaging directly under the same inventory item. When an additive modifier is
  present (e.g. 'Panadol Extra', 'Coca Cola Zero'), the system explicitly identifies it as a
  distinct product slot. Added real-time reactive match indicators and dynamic submit actions
  to AddItemSheet. Covered by comprehensive backend Jest specs (inventory-matching and service
  tests) and frontend Vitest specs.
- **2026-11-26 — Chart Animation & Visual Data Integrity Overhaul.** Scaled all
  dashboard animations and visualizations strictly to faithful backend data.
  Liquid progress (`LiquidProgress.tsx`) now stays completely stationary and empty
  when value <= 0 (no surge, no meniscus, no moving sheen, zero bubbles; surge
  duration and bubble counts scale proportionally with fluid volume). Bento
  statistics capsule bars (`BentoStatisticsCard.tsx`) removed the fake 8% minimum
  height (`Math.max(bar.pct, 8)`) and default fixtures, rendering 0% height with
  transparent backgrounds and muted tags when data is zero. Removed mock scalar ratio
  multiplier arrays (`[0.4, 0.55, 0.7...]`) across all 7 verticals (Retail, Chemist,
  Wholesale, Restaurant, Guest House, School, ISP), wiring all 7-day capsule bars
  and growth metrics directly to backend `data.dailySeries`. Expanded the automated
  CI data-integrity guard suite (`lib/data-integrity-guard.spec.ts`) to 209 checks
  across all 11 dashboard directories, passing strict typecheck, lint, and all 533
  frontend unit tests.
- **2026-11-25 — Data Integrity Overhaul Across All Verticals.** Completed Phases
  0–F of the HisaFlow Data Integrity Brief. Implemented Africa/Nairobi (EAT) day/week
  bucketing engine (`time-buckets.ts`), zero-filled daily series, honest period
  comparisons (`deltaPct: null` on zero prior activity), Wholesale credit non-truncation,
  composite recipe ingredient exclusion, and verified with 9 backend Jest tests and
  the initial frontend guard suite.
- **2026-11-28 — Cross-vertical entity resolution and inventory matching overhaul.**
  1. **Assistant Entity Resolution & Multi-turn Clarity:**
     - Fixed `EntityResolutionService.resolveInventoryItem` in `apps/backend/src/modules/assistant/resolution/entity-resolution.service.ts`:
       - Eliminated false-positive multi-token synonym matching where individual query tokens (e.g. "brown", "sugar") caused unrelated items (e.g. "Bread brown loaf" or "White sugar") to receive a 0.85 synonym score.
       - Replaced with phrase-level synonym substitutions (e.g. "brown sukari" -> "brown sugar") and strict token-overlap scoring for multi-word queries (`matchedCount / totalTokens` yielding <= 0.40 for partial matches, dropping below candidate thresholds).
       - Added `CONFLICTING_ATTRIBUTES` penalty (0.20 multiplier) to reject opposing modifiers across product verticals (e.g., white vs brown, extra vs regular, syrup vs tablet, beef vs fish vs chicken).
       - Scoped fuzzy Levenshtein typo scoring to single-token queries and individual token comparisons to prevent multi-word phrases that share a common prefix from being falsely classified as typos.
       - Fixed ambiguity gate: eliminated `|| runnerUp.score >= 0.85` check that broke unambiguous high-confidence matches; only declare ambiguity when top and runner-up are near-identical (< 0.08 difference or both exact matches).
       - Pruned distant candidates (beyond 0.15 of top) to prevent noisy items like bread appearing when asking about sugar.
  2. **Inventory Intelligent Deduplication & Additive Modifiers:**
     - Built `inventory-matching.ts` (backend & frontend) implementing normalized base-name matching, format variation updates (e.g. unit/packaging formats update existing product), and additive modifier preservation (e.g., "Panadol Extra" remains a separate product slot from "Panadol").
     - Updated `InventoryService.create` to atomically reconcile stock into matching existing products, ledger adjustments, and support real-time reactive feedback in `AddItemSheet.tsx`.
  3. **Verification & Quality Gates:**
     - All 23 assistant test suites passed (290 tests).
     - All 3 inventory test suites passed (42 tests).
     - All analytics data-integrity tests passed.
     - Frontend Vitest suite passed (540 tests across 59 files).
     - Full TypeScript typecheck (`tsc --noEmit`) and ESLint passed with 0 errors across backend and frontend.
- **2026-10-24 — KPI terminal glow and Lagoon contrast.** Moved the finance
  sparkline's breathing light onto the terminal dot itself (the stretched
  under-chart ellipse is gone), and made the AI recommendation panel fully
  token-driven: its surface, dividers, icons, priority badges and action links
  now follow the active theme instead of a fixed pale-green/white palette. The
  same semantic treatment was applied to the ISP and retail Smart
  Recommendations panels. Lagoon's primary/secondary/muted text steps were
  brightened, and the dark-theme bridge now remaps legacy pale status panels
  and fixed near-white sheets so remaining older screens stay readable in all
  dark themes. Verified with theme contract tests, frontend unit tests,
  typecheck, lint and production build.
- **2026-10-24 — KPI finance charts and 3D liquid animation.** Replaced the
  rough card animations with a shared, production-looking system. Sparklines
  now use monotone cubic interpolation, a recessed grid, a soft area volume,
  a three-layer 3D ribbon, a one-shot trace on page load and a terminal marker
  with a slow breathing light pooled underneath the final point. Liquid
  progress was extracted into `LiquidProgress` (shared by `StatCard` and
  `BentoGrowthCard`) with a glass-tube track, 3D shading, a wobbling meniscus,
  a moving specular sheen and seven rising bubbles. Reduced-motion users see
  the final chart/fill states with no animation. Verified with the full
  frontend test suite, typecheck, lint and production build.
- **2026-10-23 — Dashboard greeting and business branding.** Added a shared
  cinematic time-of-day greeting across every vertical (persistent ambient
  motion, reduced-motion safe), removed greeting subtitles/vertical labels, and
  added per-organisation business logos: email-domain default, monogram
  fallback, persisted logo URL, Settings swap card, and business-brand shell
  marks. Also removed the "Guest House workspace" line from the navbar.
- **2026-10-23 — Named theme system.** Added `@hisaflow/theme` (typed contract,
  six themes, generated CSS, contrast tests), the no-flash `ThemeProvider`
  (cookie SSR + localStorage + Auto), shape/depth/density/motion tokens, and
  the responsive Settings → Appearance picker for PC and mobile, with direct
  palette entry points in the top bar, desktop rail and mobile side menu. The
  standalone light/dark toggle was removed, and legacy text utilities are
  bridged to tested semantic text/status tokens. Docs live in
  `docs/theme/`; status is in `HISAFLOW_THEME_SYSTEM_DIRECTIVE.md` §10.
- **2026-10-19 — Home customisation production follow-up.** Fixed the four
  reported blockers: customisation changes now preview live on Home; widget
  long-press/right-click/⋯ opens the menu; widgets can be reordered (drag,
  buttons, keyboard) and added from a full gallery; and wallpaper is applied
  Home-wide with a live preview. See `hisaflow-workspace-customisation.md`
  §12.1 and `hisaflow-overhaul-defect-log.md` Q-028–Q-031.
- This is a greenfield build. No existing codebase.
- The six context files represent the complete architectural blueprint.
  Implementation should follow the staged build order strictly.
- When starting Stage 1, the first agent session should be: read all six
  context files, initialise the monorepo, and implement the design system
  tokens and shadcn setup only. Do not begin auth or backend work in the
  same session.
- All environment variables must be documented in `.env.example` as they are
  introduced. Never commit actual secrets.

- **2026-12-30 — Assistant memory: repeat "Ibuprofen sold" answered with the neutralised sentence.**
  - Root cause: `AssistantAgentService.run()` rewrote every assistant history message that matched `claimsProposalReady` (e.g. the legitimate "I've prepared 1 proposal for your review. Nothing is applied until you approve.") to "No business record was changed: a write only becomes a proposal and needs the user's approval." — the model then echoed that line on the next turn instead of calling record_sale again.
  - Fix: `ProposalService.existsForConversation(orgId, conversationId)`; `run()` now keeps proposal-ready history verbatim when the conversation actually has a proposal row, and only neutralises proposal claims when no proposal exists (fake claims). Genuine `claimsWriteCompleted` claims are still neutralised. `AssistantMemoryService` itself (10-message thread memory, append user/assistant per turn) was checked and is fine.
  - Regression test added; `assistant-agent.service.spec` 24/24, full backend unit 1099/1100 (only pre-existing gateway failure); format/lint pass.

- **2026-12-31 — Finance page: vertical-specific prompts, faster finance AI, contrast fixes.**
  - A: `lib/finance-suggestions.ts` supplies per-vertical explorer chips (`financeExamplesFor`) and finance-AI suggestion questions (`financeQuestionsFor`) for DUKA/MINI_MART, CHEMIST, GUEST_HOUSE, RESTAURANT, SCHOOL, ISP, WHOLESALER (+ generic fallback). FinanceExplorer and FinanceAskBox read businessType via useMyOrganization; no "Room" prompt for chemists, shop prompts use products/stock.
  - B: added `scope: 'finance'` to `POST /assistant/chat` (ChatDto → controller → AssistantService.chat → AssistantAgentService.run). Finance scope limits the offered tools to finance-read tools only (get_financial_breakdown, get_expense_report, get_sales_report, get_purchase_report, get_credit_summary, get_tax_summary, get_top_sellers, get_recent_transactions, get_low_stock, get_active_alerts, list_debtors, list_fee_defaulters, list_overdue_subscribers, get_fee_summary, get_fleet_revenue, search_business_finances) and adds a concise quick-view system hint. FinanceAskBox sends scope='finance' (sendAssistantMessage gains optional scope arg); main assistant path unchanged.
  - C: CFO InsightCard and CreditTab no longer use light-only tailwind colours: status tokens for positive/negative/neutral insight cards/icons/titles, outstanding-credit card (status-info tint), PAID/PARTIAL/default pills (success/warning/critical), cancel button & inputs use surface/text/border tokens.
  - Tests: new frontend lib/finance-suggestions.spec 4 tests + FinanceAskBox/FinanceExplorer; agent spec new finance-scope test (25/25). Full frontend 580/580, backend unit 1100/1101 (only pre-existing gateway-config allowlist failure), typechecks/format/lint/build pass.

- **2027-01-01 — Label scanner upgrade S1 slice (flag `label_scanner_v2`, off by default) + KEMSA chemist catalogue.**
  - Guide + `KEMSA -PRODUCT LIST.pdf` supplied; parsed 35 pages / 1,327 rows → generated `apps/backend/src/modules/ocr/data/kemsa-products.ts` (1,315 deduplicated codes).
  - Backend: `label-parsers.ts` (dates/batch/strength/pack), `label-match.service.ts` (ingredient 40/strength 25/form 15/brand 15/pack 5, top 3, strengthMismatch warning), `label-access.service.ts` (`label_scanner_v2` flag, org>business type>global, default off), `label-scan.service.ts` (single strict-JSON-schema `hisaflow-vision` call + parser post-process + barcode checksum + timings). `POST /ocr/label/scan` (FileInterceptor, optional barcodes JSON, flag-gated) and `GET /ocr/label/availability`; legacy `/ocr/receipt/parse`, OcrService, BarcodeScannerSheet/lib/barcode untouched.
  - Frontend: `lib/barcode-decode.ts` (still-photo native BarcodeDetector→ZXing, one attempt), `services/label-scan.service.ts`, `useLabelOcrCapture` v2 branch (availability → decode barcode → scan → draft; legacy fallback on any error/empty/unavailable). LabelOcrResult gained optional strength/form/manufacturer/packCount/packType/genericName/brand/barcode/candidates/warnings/timings. No UI result screen yet.
  - Tests: label-parsers + label-match 39, label-access+GTIN 5, v2 hook 3; existing label hook spec 6 still green.
  - Not done: S0 photo set/baseline, S1c capture quality, S3 result screen, S4–S6, barcode conflict/withdrawn warnings, live schema smoke test, performance measurement. Flag left off everywhere. Docs: `docs/catalogue/DECISIONS.md`, `docs/catalogue/FOUND_ISSUES.md`.
