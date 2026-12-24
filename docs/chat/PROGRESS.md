# HisaFlow Team Chat — Build Progress Tracker

- **Framework:** `HisaFlow Team Chat Build Framework.md` (24 Dec 2026)
- **Base commit:** `6438857` (24 Dec 2026)
- **Rollback tag:** `pre-team-chat-build-backup` → `6438857`
- **Branch:** `feat/team-chat-v1` merged fast-forward into `main` after each
  verified slice (this environment has no PR review service, so merging to
  `main` after local CI-equivalent gates is the release action). All commits are
  on `main`.
- **Reference:** decisions → `docs/chat/DECISIONS.md`, out-of-scope findings →
  `docs/chat/FOUND_ISSUES.md`.

## Layer status

| Layer | Name | Status | Commit | Notes |
|---|---|---|---|---|
| 0 | Audit and decisions | ✅ Done | — | `DECISIONS.md`, `FOUND_ISSUES.md`; baseline recorded below |
| 1 | Data and core API | ✅ Done | see git log | v1 schema + migration `20261224000000_add_team_chat`; chat module; `canManageChat`; Team tier `team_chat`; flag gate; channels/DMs/messages/read/unread/edit/delete; 8 e2e |
| 2 | Realtime | ✅ Done | see git log | SSE `/chat/stream` (replay + heartbeat 25 s), `/chat/events` polling cursor, pg LISTEN/NOTIFY bus + in-process fan-out, typing + presence; replay/SSE e2e |
| 3 | UI shell | ✅ Done | see git log | `/chat` route (lazy `next/dynamic`), Chat entry + unread badge in desktop sidebar & mobile bottom nav, list filters/pins/unread, conversation, composer, optimistic send, localStorage outbox + retry + online auto-retry, SSE reconnect + 15 s polling fallback, typing/presence |
| 4 | Conversation depth | ✅ Done | see git log | thread side panel + replies, auto-follow (backend), reaction chips (quick emojis), mention picker, inline edit, author/manager delete tombstone, pin/save, notification level / mute / pin / close-DM settings, channel settings + archive, add members, new channel / DM modal (public channel discovery + join) |
| 5 | Notifications | ✅ Done (code) | see git log | per-chat levels/mute, visibility suppression, grouped tag, `sendPushToUsers`; no push e2e (VAPID absent → sender no-ops) |
| 6 | Attachments | ✅ Done | see git log | multipart upload (JPEG/PNG/WebP ≤ 4 MB) to Postgres bytea; `attachmentIds` linked on send; authorised content route (message membership or uploader-only for unsent); client canvas downscale ≤1600 px; attach button + pending chips + authenticated image loader; e2e |
| 7 | Find and organise | ✅ Done | see git log | **message search** (PostgreSQL `simple` FTS, joined to the caller's chats, hides deleted, group-DM join-time) + **activity feed** (`GET /chat/activity` mentions + reactions + UI panel) + **custom sidebar sections** (ChatSection/ChatSectionItem, private per user, chips filter + "+ Section" + details-panel toggles) + mute / close DM / pin / archive / levels |
| 8 | Business links | ✅ Done | see git log | **message → Note**, **record links** (`linkedRecords` on send → `ChatLinkedRecord` → chips), business-type **channel templates**, and the read-only **#alerts system channel** (auto-provisioned, auto-join on chat open, alerts mirrored once per alert via `postAlertToChat`, authorId null, send refused) |
| 9 | Harden and release | ◐ Implemented; external checks pending | `docs/chat/HARDENING.md` | shared Postgres rate limits, input/attachment limits, attachment authz, tenant-isolation + permission e2e, 100-cycle reconnect/replay e2e, self-service chat export, rich-text subset, per-user quiet hours + previews-off, org retention setting + prune, quiet-hours/prefs UI, 44 px primary controls, aria-live, modal focus trap/restore (`useDialogFocus`), Escape; load probe script (`pnpm chat:load`) ready but not run (needs staging); device SR/contrast audit, small hit areas, link previews pending |

## Final status (goal round 12)

- **Layers 0–8 are complete**, and all in-code Layer 9 hardening items are in:
  shared Postgres rate limits, retention setting + pruning, quiet hours and
  preview preferences, self-service chat export, rich-text subset, focus
  trap/restore, 44 px primary controls, aria-live message log, 100-cycle
  reconnect/replay e2e (64 e2e tests total, chat e2e 22).
- **External / environment-dependent checks still open** (documented in
  `HARDENING.md` / `LOAD_TEST.md`): run the staging load probe
  (`pnpm chat:load` — needs a staging URL, Clerk token and chat channel), device
  screen-reader + contrast audit, remaining small touch targets (message action
  bar, reaction chips, chips), link previews (URL anchors already render in the
  rich-text subset; OG-preview fetching was not built to avoid SSRF risk).
- **Safety:** `team_chat` feature flag is OFF by default; Team/Growth tier gate;
  new `canManageChat` permission; all migrations additive; no existing feature
  behaviour changed except additive permission/tier entries and a flag-gated
  Chat nav entry.

## Test rollout — flag enabled globally (2026-12-24, post-build)

- The user asked to turn chat on **across the board for now**, with subscription
  gating to come later.
- Production `feature_flags` row upserted: `key = 'team_chat'`,
  `scope = 'GLOBAL'`, `scope_value = ''`, `enabled = true`, `rollout_pct = 100`,
  `updated_by = 'chat-test-rollout'`. Verified by reading the row back.
- At rollout time production had **25 organisations and 0 subscriptions**, so
  every org resolves to the default Team trial (`EntitlementsService`), and the
  existing `TierFeature.TeamChat` (min TEAM) gate already passes for all of them.
  **No code change was needed**; when real Solo subscriptions arrive the gate
  will limit chat automatically.
- Production API probe: `/chat/availability` and `/chat/chats` return **401**
  without a token (routes deployed; `/health` returns 404 so not a catch-all).
  Unauthenticated requests to the deployed frontend app paths are rewritten by
  Clerk to `/_not-found` (404), so the `/chat` page could not be verified by curl;
  it is in the build manifest and requires a signed-in session.
- **Rollback:** set that feature-flag row `enabled = false` (or delete it) — no
  schema/data rollback required.

## Post-rollout fix — production Internal Server Error (2026-12-24)

- **Report:** after the global rollout the chat screen returned "Internal server
  error".
- **Diagnosis (read-only prod query):** `pg_tables ... like 'chat%'` returned **0
  rows** — none of the chat tables existed in production, while the deployed API
  already served the chat routes. Production `_prisma_migrations` has only 3 old
  rows (incomplete history), so `prisma migrate deploy` there would try to
  re-apply many old migrations and was **not** used.
- **Fix:** applied the five additive chat migration SQL files directly to
  production in a single transaction via `DIRECT_URL`:
  `20261224000000_add_team_chat`, `…000200_add_chat_sections`,
  `…000300_add_chat_preferences`, `…000400_add_chat_rate_counters`,
  `…000500_add_chat_retention`. Only `CREATE TABLE/INDEX` + FKs for chat tables;
  no existing table touched. Commit OK.
- **Verified:** 18 `chat*` tables exist; Prisma Client `findMany({take:1})` for
  every chat model succeeds in production; the `team_chat` feature flag is still
  `GLOBAL`, enabled, 100% rollout. The production API probe still returns 401 for
  `/chat/*` without a token (auth guard reachable).
- **Follow-up:** `_prisma_migrations` in production is incomplete (pre-existing);
  reconcile migration history before ever running `prisma migrate deploy`
  there. Recorded as F11 in `FOUND_ISSUES.md`.

## Baseline before chat (recorded, not re-generated by chat work)

Last verified state at `6438857`:

- Backend unit: **1074 passed / 1075** — the only failure is the pre-existing
  `gateway-config.spec.ts:87` allowlist guard.
- Backend e2e (real Postgres): **42/42**.
- Frontend: **561/561** (63 files) + node:test suites.
- Admin 12/12; theme 14/14; typechecks, `format:check`, `pnpm lint`, `pnpm build`
  (5/5) green.

## Verification log

- **2026-12-24 — Layers 1 + 2**
  - `prisma validate` + `prisma generate` ✅; additive migration applied to
    local `hisaflow_test` only (`DATABASE_URL`/`DIRECT_URL` explicitly
    `localhost`).
  - Backend `tsc` ✅.
  - New `test/chat.e2e-spec.ts` (real Postgres): **10/10** — flag off/on +
    `#general`; channel permissions/private visibility/public join; idempotent
    send + seq + cursor paging + unread/read; threads/follow/mentions; DM
    uniqueness/privacy + 14-other cap; author edit + moderation tombstone;
    cross-organisation isolation (chats, messages, mutations, events, stream);
    Solo tier paywall; event replay filtering; live fetch-based SSE delivery.
  - Existing backend unit suite re-run after permission/tier additions:
    1074/1075 (only the pre-existing gateway allowlist failure).
  - Frontend suite: 561/561 (permission list additions did not regress).

- **2026-12-24 — Layers 3 + 4**
  - Frontend `tsc` ✅. New `services/chat.service.ts` + spec (4 tests) → frontend
    suite **565/565**, 64 files (added `services/**/*.spec.ts` to vitest include;
    additive only).
  - Backend `tsc` ✅. Chat e2e extended for reactions/save/pin/member settings/
    invites/archive permissions → **11/11**.
  - UI: `/chat` lazy route, `ChatWorkspace` (list filters, pinned section,
    unread/mention badges, conversation, day dividers, composer, optimistic
    send, localStorage outbox retry, SSE consumption/polling fallback,
    typing/presence), thread panel, reactions, edit/delete, pin/save,
    details panel settings, new channel/DM modal with public-channel
    discovery/join. Chat nav entry + unread badge added to DesktopSidebar and
    BottomNav (only rendered when the availability probe says the flag is on).
  - Not yet in this layer (next): attachments (6), notifications (5), search /
    activity (7), record cards + message→note + #alerts (8), harden (9).

- **2026-12-24 — Layer 5 + full CI-equivalent gates (checkpoint)**
  - Push: `NotificationsService.sendPushToUsers(userIds, payload)` (TTL 1 h,
    deletes 404/410 subscriptions, same VAPID guard as the org sender) and
    `ChatService.dispatchPush`: recipients by notification level (DEFAULT /
    FOCUSED / MENTIONS_ONLY / DISABLED; channels > 8 default to mentions-only),
    @mention / @channel, followed-thread reply, mute override (direct mention
    always; @channel only when the channel allows it), never push to the author
    or to a user whose ChatPresence says the app is visible within 45 s.
    Grouped via `tag: chat-<channelId>`, url `/chat?c=<id>`; DM previews contain
    no message text. Service worker now uses `data.tag`.
  - Gates: theme/backend/frontend/admin/e2e `tsc` ✅ · `pnpm format:check` ✅ ·
    `pnpm lint` ✅ (warnings only) · theme 14/14 + CSS unchanged · frontend
    **565/565** (64 files) · admin 12/12 · backend unit **1074/1075**
    (pre-existing `gateway-config.spec.ts:87` only) · backend e2e **53/53**
    (5 suites incl. chat 11) · `pnpm build` **5/5** ✅.
  - Remaining: Layer 6 attachments, Layer 7 search/activity/sections, Layer 8
    record cards/message→note/#alerts/templates, Layer 9 hardening. The chat
    flag is OFF by default; no org sees Chat until `team_chat` is enabled on a
    Team/Growth org.

- **2026-12-24 — Layers 6 + 7 search + 8 message→Note**
  - **Attachments (6):** `POST /chat/channels/:id/attachments` (multipart `file`,
    JPEG/PNG/WebP, 4 MB limit) stores metadata in `chat_attachments` and bytes
    in `chat_attachment_blobs`; `attachmentIds` (≤4) are linked during
    `sendMessage` only if uploaded by the sender in the last hour; a
    tombstoned message's attachments are unreadable. `GET
    /chat/attachments/:id/content` requires channel membership (or the
    uploader for an unsent upload) and is not a public URL. Client:
    `lib/chat-image.ts` downscales to ≤1600 px via canvas; composer attach
    button + pending chips + `ChatAttachmentImage` authenticated blob loader;
    outbox retries keep attachment ids. e2e: upload → unlinked visibility →
    send/link → member read → cross-org 404 → text/plain rejected.
  - **Search (7):** `GET /chat/search?q=` uses
    `to_tsvector('simple', body) @@ websearch_to_tsquery('simple', q)` joined to
    `chat_members` for the caller and limited to `chat_channels.organization_id`;
    excludes deleted messages and pre-join group-DM history. UI: search box in
    the chat list, debounced results, click opens the conversation. e2e: member
    finds, non-member of the channel and other org do not, deleted message
    disappears.
  - **Message → Note (8):** `POST /chat/messages/:id/to-note` creates a Note
    via `NotesService.create` (title = first line, content includes channel +
    author + `/chat?c=<id>` link, bullet/numbered lines become checklist
    items), records a `message.note_created` event/publish; UI file-text action
    on each message + success notice. e2e asserts the Note and checklist.
  - Final gates for this slice: all `tsc` ✅ · `format:check` ✅ · `lint` ✅
    (0 errors, existing warnings only) · theme 14/14 + CSS unchanged · frontend
    **565/565** · admin 12/12 · backend unit **1074/1075** (only the
    pre-existing gateway allowlist failure) · backend e2e **56/56** (5 suites;
    chat e2e 14) · `pnpm build` 5/5 ✅.
  - Still pending for Layer 8: record cards (`ChatLinkedRecord`), read-only
    `#alerts` system channel, business-type channel templates. Still pending:
    Layer 7 activity feed + custom sidebar sections; Layer 9 hardening.

- **2026-12-24 — Goal round 2: activity feed, linked records, templates, rate
  limit, hardening doc**
  - Layer 7: `GET /chat/activity` (recent mentions of the caller + reactions
    others left on the caller's messages, limited to chats the caller still
    belongs to) and a chat-list Activity panel. Custom sidebar sections remain
    pending.
  - Layer 8: `linkedRecords` (deduped, ≤10) accepted by `sendMessage`, stored in
    `ChatLinkedRecord`, returned by hydration; message UI shows compact record
    chips linking to the relevant area; composer has a record-link prompt.
    Business-type channel templates are offered in the new-channel modal.
    `#alerts` system channel still pending.
  - Layer 9 (partial): sliding send windows — 30 messages/min/user and
    120/min/organisation → HTTP 429; `docs/chat/HARDENING.md` documents the
    controls in place and the remaining checks (load test, retention/export,
    accessibility audit, quiet hours, rich formatting, per-process limiter).
  - Chat e2e **16/16** (new: linked records + activity; rate-limit 429).
  - Full gates: all `tsc` ✅ · `format:check` ✅ · `lint` ✅ · theme 14/14 +
    CSS unchanged · frontend 565/565 · admin 12/12 · backend unit 1074/1075
    (pre-existing gateway only) · backend e2e **58/58** · `pnpm build` 5/5 ✅.

- **2026-12-24 — Goal round 3: #alerts system channel + reconnect replay test**
  - Layer 8 complete: `#alerts` auto-provisioned (`systemKey = 'alerts'`,
    `isSystem`), auto-joined on chat list like #general, **read-only**
    (`sendMessage` → 400 when `systemKey === 'alerts'`). `AlertsService` now
    accepts an optional `ChatService` and mirrors alerts via
    `postAlertToChat` (in `upsertAlert` and the daily-insight direct create);
    `ChatLinkedRecord(recordKind 'alert')` dedupes so a re-alert never spams;
    system messages have `authorId = null`; unread counts now include system
    messages (authorId null) for other members. AlertsModule imports ChatModule
    (no cycle); AlertsService is optional-injected so existing unit tests and
    old call sites still work.
  - Layer 9: added a **100-cycle reconnect/replay e2e** — 100 messages across 4
    senders (25 each, under the 30/user & 120/org limits); after each send the
    cursor-only `/chat/events?sinceId=` replay is asserted to have no duplicate
    event ids and to contain every message exactly once; DB count = 100.
  - Chat e2e now **18/18**. Full gates for the round: all `tsc` ✅ ·
    `format:check` ✅ · `lint` ✅ · theme 14/14 + CSS unchanged · frontend
    565/565 · admin 12/12 · backend unit 1074/1075 (pre-existing gateway only) ·
    backend e2e **60/60** · `pnpm build` 5/5 ✅.
  - Remaining: Layer 7 custom sidebar sections; Layer 9 load test, retention &
    export (user's own messages), full accessibility audit, quiet hours,
    rich-text formatting subset, per-instance rate limiter caveat.

- **2026-12-24 — Goal round 4: self-service chat export + rich-text subset**
  - **Chat export (DPA):** `GET /exports/my-chat-messages` — any role; a CSV of
    the caller's OWN authored messages (id, createdAt, channel, seq, body,
    editedAt, threadRootId, deletedAt). Filter is `authorId = caller`; other
    people's messages (incl. DMs) never appear; deleted rows export as
    `[deleted]`. Controller passes `CurrentUser` and the literal route is
    declared before `:dataset`. `DataExportModule` added to the e2e app; e2e
    proves staff/owner each only see their own lines.
  - **Rich-text subset:** new `lib/chat-format.tsx` `renderChatBody` renders
    **bold**, *italic*, `code`, http(s) links and `- ` bullet lists as React
    nodes; HTML in a body stays literal text (no `dangerouslySetInnerHTML`).
    Wired into message rendering. New `lib/chat-format.spec.tsx` (4 tests).
  - Chat e2e **19/19**; full e2e **61/61**; frontend **569/569** (64 files +
    4 new formatter tests); backend unit 1074/1075 (pre-existing gateway only);
    admin 12/12; theme 14/14; format/lint/typechecks/build green.
  - Remaining: Layer 7 custom sidebar sections; Layer 9 load test, retention
    setting, accessibility audit, quiet hours, per-instance rate limiter, link
    previews.

- **2026-12-24 — Goal round 5: custom sidebar sections (Layer 7 complete)**
  - Additive migration `20261224000200_add_chat_sections` adds `chat_sections`
    and `chat_section_items` (per-user, per-org, unique `(section_id, channel_id)`).
  - `GET/POST/PATCH/DELETE /chat/sections...` plus add/remove channel routes.
    Ownership is always `(organizationId, userId)`; adding a channel first
    validates current membership, and listing filters out channels the user no
    longer belongs to. Up to 20 sections; name ≤ 60.
  - UI: section chips above the search box filter the chat list to that
    section; `+ Section` prompts for a name; details panel has per-section
    toggles for the open chat.
  - Chat e2e **20/20** (new: privacy — another user can't see/modify the owner's
    sections, can't add a channel they are not a member of; add/remove/rename/
    delete). Full gates: all `tsc` ✅ · `format:check` ✅ · `lint` ✅ · theme
    14/14 + CSS unchanged · frontend 569/569 · admin 12/12 · backend unit
    1074/1075 (pre-existing gateway only) · backend e2e **62/62** · `pnpm build`
    5/5 ✅.
  - Remaining (Layer 9 only): load test, retention setting, accessibility
    audit, quiet hours, per-instance rate limiter, link previews.

- **2026-12-24 — Goal round 6: per-user quiet hours + push preview preference**
  - Additive migration `20261224000300_add_chat_preferences` adds
    `chat_user_preferences` (one row per org+user): `quietStart` / `quietEnd` as
    minutes since midnight in Africa/Nairobi (EAT = UTC+3, no DST) and
    `previewsOff`.
  - `GET /chat/preferences` + `PATCH /chat/preferences` (any role, own row
    only). Validation: both quiet bounds or neither; start ≠ end. Cross-midnight
    windows supported via `chat-quiet-hours.ts` (`isQuietTime`, `eatMinutesOfDay`)
    with a 4-case unit spec.
  - `dispatchPush` now skips recipients whose local time is inside their quiet
    window (in-app unread still updates), and preview-off recipients get
    `New message in #channel` instead of the message text (DMs were already
    text-free); other recipients still get the normal preview. Preferences are
    per-user, not per-chat.
  - UI: “Quiet hours” button in the section chip row opens a dialog with
    from/until time inputs and a “Hide message previews” checkbox.
  - Chat e2e **21/21** (new: defaults, save, staff isolation, half-set → 400,
    equal bounds → 400, clear). Backend unit gains the 4 quiet-hours cases.
    Full gates: all `tsc` ✅ · `format:check` ✅ · `lint` ✅ · theme 14/14 + CSS
    unchanged · frontend 569/569 · admin 12/12 · backend unit **1078/1079**
    (only the pre-existing gateway allowlist failure) · backend e2e **63/63** ·
    `pnpm build` 5/5 ✅.
  - Remaining (Layer 9 only): load test, org retention setting, full
    accessibility audit, per-instance rate limiter, link previews.

- **2026-12-24 — Goal round 7: shared Postgres rate limiter + accessibility pass**
  - Additive migration `20261224000400_add_chat_rate_counters` adds
    `chat_rate_counters` (`key`, `bucket` = minute, `count`, unique `(key,bucket)`).
    `hitSendRateLimit` is now async: atomic upsert + increment per one-minute
    bucket in Postgres → the 30/min/user and 120/min/org limits hold across every
    API instance (the in-memory map was removed). Old buckets are swept on the
    first hit of a bucket. Caveat: fixed bucket, not a sliding window.
  - Accessibility: new `docs/chat/ACCESSIBILITY.md` records what is done
    (aria-labels, dialog roles, semantic buttons, unread text, theme tokens,
    keyboard Enter send) and what remains (44 px touch-target pass, focus trap,
    device screen-reader testing, contrast audit). Added `role="log"` +
    `aria-live="polite"` to the message list and `aria-live` to the typing line.
  - Chat e2e **21/21** (rate-limit test still passes with DB counters); full
    gates: all `tsc` ✅ · `format:check` ✅ · `lint` ✅ · theme 14/14 + CSS
    unchanged · frontend 569/569 · admin 12/12 · backend unit **1078/1079**
    (pre-existing gateway only) · backend e2e **63/63** · `pnpm build` 5/5 ✅.
  - Remaining (Layer 9 only): load test, org retention setting, touch-target
    enlargement + focus trap, device screen-reader/contrast audit, link previews.

- **2026-12-24 — Goal round 8: 44 px primary controls + modal Escape handling**
  - Primary chat controls enlarged from 36–40 px to `h-11 w-11` (44 px): header
    activity/new channel/new DM, back, chat details, composer
    mention/attach/link/send, thread close/send, details close, modal closes.
  - New-chat and notification-preferences dialogs now close on Escape (in
    addition to their close buttons); focus trap/restore still pending.
  - `docs/chat/ACCESSIBILITY.md` updated with what is now 44 px and the
    remaining small hit areas (message action bar, reaction chips, small chips).
  - Gates: format/lint/typechecks ✅ · theme 14/14 · frontend 569/569 · admin
    12/12 · backend unit 1078/1079 (pre-existing gateway only) · backend e2e
    63/63 · `pnpm build` 5/5 ✅.
  - Remaining (Layer 9): load test, org retention setting, focus trap/restore,
    remaining small hit areas, device screen-reader/contrast audit, link previews.

- **2026-12-24 — Goal round 9: organisation message-retention setting**
  - Additive migration `20261224000500_add_chat_retention` adds
    `chat_retention_settings` (organizationId unique, retentionDays null =
    forever, updatedById).
  - `GET /chat/retention` (any member) and `PATCH /chat/retention` (OWNER only →
    403 for others). `retentionDays` null or 1–3650 (0 → 400).
  - `ChatService.pruneExpiredMessages(orgId, now?)` deletes messages older than
    the window (thread replies cascade via the self-relation), plus old
    `ChatEvent` rows; returns the count. `listChats` triggers it opportunistically
    at most once per hour per org (best-effort). Attachments of removed messages
    become orphaned and readable only by their uploader. No settings UI yet.
  - Chat e2e **22/22** (new: owner-only update, bounds validation, null clear,
    prune removes only the backdated message and keeps fresh ones).
  - Full gates: all `tsc` ✅ · `format:check` ✅ · `lint` ✅ · theme 14/14 + CSS
    unchanged · frontend 569/569 · admin 12/12 · backend unit **1078/1079**
    (pre-existing gateway only) · backend e2e **64/64** · `pnpm build` 5/5 ✅.
  - Remaining (Layer 9): load test, focus trap/restore, remaining small hit
    areas, device screen-reader/contrast audit, link previews, retention UI.

- **2026-12-24 — Goal round 10: focus trap + retention settings UI**
  - New `apps/frontend/hooks/useDialogFocus.ts`: on open moves focus to the
    first control, wraps Tab / Shift+Tab inside the dialog, closes on Escape
    (latest handler via ref), and restores focus to the opener on close. Used
    for the new-chat and notification-preferences dialogs (replacing the
    round-8 Escape-only effect). New test `hooks/useDialogFocus.spec.tsx`.
  - Retention UI: an OWNER now sees “Keep messages for (all chats)” in the chat
    details panel (Forever / 30 / 90 / 180 / 365 days) wired to
    `GET/PATCH /chat/retention`; staff see no selector.
  - Gates: format ✅ · lint ✅ · all `tsc` ✅ · theme 14/14 + CSS unchanged ✅ ·
    frontend **570/570** (new hook test) · admin 12/12 ✅ · `pnpm build` 5/5 ✅.
    Backend unchanged this round — last full run backend unit 1078/1079
    (pre-existing gateway only) and e2e 64/64.
  - Remaining (Layer 9): load test, remaining small hit areas, device
    screen-reader/contrast audit, link previews.

- **2026-12-24 — Goal round 11: staging load/delivery-latency probe**
  - New `scripts/chat-load.mjs` (root `pnpm chat:load`): opens the real fetch
    SSE stream with the Clerk token + org header, sends N messages over REST
    with unique clientMessageIds, and measures POST→`message.created` event
    latency. Prints JSON: messages, delivered, lost, failedSends, duplicates,
    streamFailure, p50Ms, p95Ms, maxMs; exits non-zero on loss/failed send.
  - New `docs/chat/LOAD_TEST.md`: how to run against staging, env vars, rate
    limit tip, acceptance checklist (lost/duplicates 0, p95 under target,
    reconnect, Android scroll). Syntax-checked with `node --check`.
  - **Not run**: no staging URL / Clerk token / chat channel exists here; the
    script is the probe to execute before staged rollout. No other production
    code changed this round.
  - Gates: format ✅ · lint ✅ · all `tsc` ✅ · theme 14/14 + CSS unchanged ✅ ·
    frontend 570/570 · admin 12/12 · `pnpm build` 5/5 ✅ (backend untouched).
  - Remaining (Layer 9): run the staging load probe, remaining small hit areas,
    device screen-reader/contrast audit, link previews.

- **2026-12-24 — Goal round 12: final docs consistency + goal wrap-up**
  - Refreshed the tracker header (branch merged to main), Layer 9 row (focus
    trap/restore is done; load probe script ready) and added the Final status
    section above. No code changed this round.
  - All layers that can be implemented in-code are done and verified; the
    remaining checks need a staging environment or a physical device and are
    documented in `docs/chat/HARDENING.md` / `docs/chat/LOAD_TEST.md`.
