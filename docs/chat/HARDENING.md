# Team Chat — Hardening & Release Readiness (Layer 9, ongoing)

_Last updated: 2026-12-24. This is an honest status of what has been checked and
what still needs doing before a public rollout. Chat stays behind the
`team_chat` flag (off by default) and the Team/Growth tier gate._

## Controls in place

| Area | Control | Evidence |
|---|---|---|
| Auth | Every chat route runs `ClerkAuthGuard` + `RolesGuard` and requires an org membership (`@Roles(OWNER, MANAGER, STAFF)`); the availability probe is the only non-flag-gated route and is read-only. | `chat.controller.ts` |
| Tenant scope | All service queries filter `organizationId`; chat ids from another org return 404 (no existence hint). | e2e "isolates organisations" |
| Channel privacy | Private channels & DMs: non-members get 404 for details, messages, attachments; they are absent from chat list, public discovery and search. Owners/managers have **no admin read access** to DMs (disclosed in the chat details panel). | e2e channels, DMs, search |
| Feature gates | `team_chat` flag (default OFF, ORGANIZATION > BUSINESS_TYPE > GLOBAL with stable rollout bucket) + `TierFeature.TeamChat` (Team/Growth). Solo gets the standard feature-lock paywall with `feature=chat`. | `chat-access.service.ts`, `chat-flag.guard.ts`; e2e flag/tier tests |
| Permissions | `canManageChat` (OWNER/MANAGER baseline, grantable/revocable) gates channel creation; `#general` changes are owner-only; author-only edits; delete = author or OWNER/MANAGER channel member; archive/invite require canManageChat. | e2e permissions tests |
| Scoping of events | SSE `/chat/stream` and `/chat/events` replay only events for channels the caller is in (`channel.created`/`member.added` targeted at the caller included); removed members stop receiving events on the next heartbeat. | `chat-stream.service.ts`; e2e replay |
| Attachments | JPEG/PNG/WebP only, ≤ 4 MB, max 4 per message; stored as Postgres bytea; served only by `GET /chat/attachments/:id/content` after channel-membership (or uploader-for-unsent) check; `X-Content-Type-Options: nosniff`; `Cache-Control: private`; deleted message attachments are unreadable; sender may link only their own ≤ 1 h old unattached upload. | `uploadAttachment`, `getAttachmentContent`; e2e |
| Input limits | Body ≤ 4000 chars; attachment ≤ 4 MB / 4 ids × ≤ 4; DM others ≤ 14; mention/invite arrays bounded; emoji ≤ 32; DTO validation is global. Previews are rendered as React text (no `dangerouslySetInnerHTML`). | DTOs, e2e |
| Rate limiting | Message send: shared fixed one-minute bucket in Postgres (`chat_rate_counters`), **30/user** and **120/organisation**, returns HTTP 429 with a plain message. Safe across API instances; old buckets are swept opportunistically. | `hitSendRateLimit`; migration `…add_chat_rate_counters`; e2e rate-limit test |
| Push privacy | DM previews contain no body text; push only for listed notification rules; grouped per chat via `chat-<channelId>` tag; no push when presence says the app is visible. | `dispatchPush` |
| Idempotency | Retried send with the same `clientMessageId` returns the same message (partial unique index on `(author_id, client_message_id)`). | migration; e2e idempotent send |
| Audit trail | Durable `ChatEvent` log for message/read/channel/member/pin/reaction/note events; message tombstones keep the original body in DB but never return it through the API; deleted message reactions/attachments are stripped from responses. | `chat.service.ts` |

## Checks still pending / known limitations

- **Reconnect/replay covered (100 cycles)** — the chat e2e sends 100 messages and
  after each one replays only from the durable cursor through `/chat/events`,
  asserting no gap and no duplicate. **Load probe script added** (`pnpm chat:load`
  → `scripts/chat-load.mjs`, see `docs/chat/LOAD_TEST.md`): opens the real SSE
  stream, sends N REST messages and reports delivered/lost/duplicates/p50/p95.
  **Still not run here** — it needs a staging API URL + Clerk token + chat
  channel, which this environment does not have. The 1,000-message scroll budget
  still needs a mid-range Android measurement.
- **Rate limit counters are now shared** (Postgres `chat_rate_counters`, atomic
  upsert+increment per one-minute bucket) so limits hold across every API
  instance. Limitation left: it is a fixed minute bucket (a burst could pass
  ~2× the limit either side of a minute boundary), not a sliding window.
- **Quiet hours** are enforced for chat push: `ChatUserPreference` stores
  quietStart/quietEnd as minutes since midnight in EAT (cross-midnight windows
  supported; equal bounds = no quiet) and `previewsOff`. `dispatchPush` skips
  push recipients inside their window (in-app unread still updates) and sends
  preview-off users `New message in #channel` instead of message text (DM
  previews were already text-free). UI: Quiet hours dialog in the chat list.
  Limits: user-wide, not per-chat; other modules' push has no quiet-hours model.
- **Retention & export.** Default is keep indefinitely; an OWNER can set
  `retentionDays` 1–3650 (or null) via `PATCH /chat/retention` (GET readable by
  any member). Messages older than the window are deleted by
  `pruneExpiredMessages`, invoked opportunistically at most hourly from
  `listChats` (thread replies cascade via the self-relation; old `ChatEvent`
  rows are removed; attachments of removed messages become orphaned and are
  readable only by their uploader). An organisation OWNER has a “Keep messages
  for (all chats)” selector (Forever / 30 / 90 / 180 / 365 days) in the chat
  details panel.
  A DPA self-service export is available to any role at
  `GET /exports/my-chat-messages`: a CSV of the caller's OWN authored messages
  only — other people's messages (incl. DMs) are never included and deleted
  rows export as `[deleted]`. No org-wide chat audit export is offered.
- **Rich text formatting** is rendered client-side by `lib/chat-format.tsx`:
  **bold**, *italic*, `code`, http(s) links and `- ` bullet lists; HTML in a body
  is rendered as literal text (no `dangerouslySetInnerHTML`). Link previews are
  not implemented.
- **Accessibility pass.** Buttons carry `aria-label`s, the thread/details
  panels use headings, unread state is text/count, and the sheet uses semantic
  buttons; but a full keyboard/focus order + screen-reader + 44 px touch-target
  audit has not been done (several controls are `h-10` = 40 px).
- **#alerts system channel** is built: auto-provisioned read-only channel,
  members join on chat open, alerts mirrored once per alert (`ChatLinkedRecord`
  recordKind `alert` dedupes), system messages keep `authorId = null`; posting
  by a member is refused (400).
- **Custom sidebar sections, posts/announcements, assign/resolve** are later
  framework items and not built.
- **Northflank replica count / stream idle timeout** still need confirming in
  the hosting console (see FOUND_ISSUES F4/F5). The bus is multi-instance safe.

## Rollout procedure

1. Apply the migration (`prisma migrate deploy`) — additive only, no existing
   table altered.
2. Deploy API + frontend + service worker (service worker tag change).
3. Insert a `feature_flags` row for `team_chat` with the desired scope
   (`GLOBAL` scopeValue `''`, `BUSINESS_TYPE` or `ORGANIZATION`) and a rollout %;
   start with `/admin`/DB seeding for a chosen organisation (default OFF).
4. Confirm the org is on Team or Growth (or the default Team trial).
5. Only then will the `Chat` nav entry appear; all other features are unchanged.
6. Roll back by disabling the flag; schema stays compatible (additive).
