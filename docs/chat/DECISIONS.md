# HisaFlow Team Chat — Decisions (Layer 0)

- **Date:** 2026-12-24
- **Based on:** commit `6438857`, `HisaFlow Team Chat Build Framework.md`
- **Status:** Layer 0 audit complete. Decisions below are the build contract for
  Layers 1–8 unless superseded here.
- **Rollback tag for the chat work:** see `docs/chat/PROGRESS.md`.

## 1. Audit facts (confirmed in the repository, not assumed)

| Question | Finding | Evidence |
|---|---|---|
| Backend host / shape | NestJS 10 API on Northflank (`hisaflow` service, `Dockerfile.northflank`); the frontend is a separate Vercel deployment. Northflank is documented as **one service** (2026-11-06 check). Robotic replica count is not recorded in the repo, so the design must not assume a single process. | `hisaflow-deployment.md` §1–2; `HisaFlow Vertical Value Checklist.md` §13 |
| Frontend | Next.js 15 app router under `apps/frontend`; Vercel cannot hold a long-lived stream, so the browser must connect to the API host directly with a token header (fetch reader, not `EventSource`). | `apps/frontend/lib/api-client.ts` (`NEXT_PUBLIC_API_URL`); deployment doc |
| Auth | Clerk JWT via `ClerkAuthGuard` (Bearer header). Tokens are short lived; the client must call `getToken()` before each request / reconnect. The chat stream uses a `fetch` reader so it can send `Authorization`. | `apps/backend/src/core/guards/clerk-auth.guard.ts` |
| Membership / roles | `OrgMembership` (`OWNER`, `MANAGER`, `STAFF`) + `grantedPermissions` / `revokedPermissions`; effective permissions come from `computeEffectivePermissions` in `core/constants/permissions.constant.ts`; `RolesGuard` enforces `@Roles`, `@RequiresPermissions` and `@RequiresFeatures`. | permissions constant, roles guard |
| Tiers | `TierFeature` enum + `MIN_TIER_BY_FEATURE` in `core/entitlements/entitlements.constant.ts`; `EntitlementsService.assertFeatures` throws `FeatureLockedException` → paywall URL. No subscription = Team trial (active). | entitlements module |
| Feature flags | `FeatureFlagService` (assistant policy) resolves ORGANIZATION > BUSINESS_TYPE > GLOBAL, stable rollout bucket; unknown keys are **denied by default** (only `DEFAULT_ENABLED_FLAGS` are on). `team_chat` is not in that default set → off by default. Reuse the same table; the chat gate reads `team_chat` directly (same resolution). | `assistant/policy/feature-flag.service.ts`, `feature_flags` table |
| Push | `web-push` installed; `NotificationsService` only sends to every member of an organization (no per-user send, no tag/grouping). `PushSubscription` is per user. `VAPID` keys decide whether push is configured. | `modules/notifications/notifications.service.ts` |
| Realtime / Redis | No WebSocket, SSE or Redis in the repo. `pg` (8.21) is present (Prisma's pg adapter), so PostgreSQL LISTEN/NOTIFY is available without a new service. | `package.json`, `node_modules/pg` |
| Uploads | OCR and voice accept in-memory `multer` uploads (not persisted). No object storage provider or S3 config exists. | `modules/ocr`, `modules/voice` |
| Notes | `Notes` module exists (create with title/content/importance/due date; checklist). A "message to note" action can call `NotesService.create`. | `modules/notes` |
| Alerts | `Alert` model + `alerts` service; suitable for a read-only system channel later. | `modules/alerts` |
| Theme | `HISAFLOW_THEME_SYSTEM_DIRECTIVE.md`: Tailwind theme tokens only (`--color-*`), dark/light via the theme directive; no hardcoded colours. | theme directive, `globals.css` |
| Chat code location (new) | Backend `apps/backend/src/modules/chat/**`; frontend `apps/frontend/app/(dashboard)/chat/**`, `components/chat/**`, `services/chat.service.ts`, `hooks/useChat*.ts`. Migration under `apps/backend/prisma/migrations/<timestamp>_add_team_chat/`. | this build |
| Migrations | 19 additive migrations to date, named by timestamp + description. Prisma 7 + pg adapter; CI runs `prisma migrate deploy`. New tables only; no existing column changes beyond additive enum values. | `apps/backend/prisma/migrations` |
| CI gates | typecheck (theme/backend/frontend/admin/e2e), `pnpm format:check`, `pnpm lint`, backend unit, backend e2e (Postgres 16), theme contract, frontend (node test + vitest), admin, `pnpm build`. | `.github/workflows/ci.yml` |
| Pre-existing failure | `gateway-config.spec.ts:87` (Nova primary not in `VERIFIED_MODELS`) has been red for previous tasks and stays red; do not weaken it. | previous trackers |

## 2. Decisions (the six open questions in the framework)

1. **Plan tier — Team and Growth only.**
   Add `TierFeature.TeamChat = 'team_chat'` with a minimum tier of `TEAM`
   (`MIN_TIER_BY_FEATURE`). Solo gets the normal feature-lock/paywall response.
   Existing trials (no subscription → `TIER_TIER = TEAM`) pass as they already do
   for other Team features. New API routes carry
   `@RequiresFeatures(TierFeature.TeamChat)`; the frontend entry shows an
   upgrade prompt when Solo.
2. **Owner access to DMs — none.**
   Owners/managers cannot list, read, search or receive events for DMs they are
   not members of. The DM creation UI says "Private — only the people in this
   chat can read it". There is no admin backdoor; server-side root DB access
   is out of product scope. (Framework default, explicitly disclosed in app.)
3. **File storage — Postgres bytea, not a new object store.**
   No object storage exists and adding a provider is an infrastructure change
   outside this build. Chat attachments will live in a dedicated
   `ChatAttachmentBlob` table (`Bytes`, 4 MB hard limit after client-side
   downscale to ≤1600 px long side; images only: jpeg/png/webp). They are served
   only through an authorised API route (`GET /chat/attachments/:id/content`
   requires the caller to be a member of the message's channel), never a public
   URL. `ChatAttachment.thumbnailKey` is kept for a later thumbnail pipeline.
   If usage grows, swapping the blob store behind the same table/key is the
   follow-up.
4. **Shared bus — PostgreSQL LISTEN/NOTIFY + in-process fan-out.**
   `ChatRealtimeBus` publishes to an in-process `EventEmitter` **and**
   `SELECT pg_notify('chat_events', payload)`; every API instance holds one
   `pg.Client` LISTENing on `chat_events` and re-emits locally. This makes a
   message created on instance A reach a stream on instance B. The stream also
   sends a heartbeat every 25 s and the client falls back to 15 s polling if the
   stream fails. Idle timeout of Northflank is not documented; heartbeat +
   reconnect + resume cover it.
5. **Who can create channels by default — OWNER and MANAGER.**
   New `AppPermission.canManageChat` added to `ROLE_BASELINE_PERMISSIONS` for
   OWNER and MANAGER only (grantable/revocable like the other permissions; not
   in the never-grantable special case). The API uses
   `@RequiresPermissions(AppPermission.canManageChat)` so granted STAFF can
   manage when an owner explicitly allows it. Changing `#general` settings
   additionally requires OWNER.
6. **Retention — keep messages indefinitely in v1.**
   No automatic purge. Delete leaves a tombstone with the body cleared.
   Data-export inclusion of a user's own messages and an org-selectable
   retention period are documented follow-ups (Layer 9). No quiet-hours UI
   exists, so quiet-hours enforcement is a follow-up (the notification-level,
   mute and presence checks ship).

## 3. Additional build decisions

- **Channel types:** `CHANNEL`, `DM`, `GROUP_DM`. Channel visibility `PUBLIC`
  (joinable by any org member) or `PRIVATE` (invite-only). DM/group DM have no
  visibility.
- **#general:** created lazily (`ensureGeneral`) per organisation as a public
  channel with `isSystem` false and `systemKey = 'general'`; the caller is added
  as member at creation and every chat-list access auto-joins them. This covers
  existing organisations without a destructive data migration. A future hook
  can also add members when they join the org. `#alerts` is a later layer.
- **DMs:** 1:1 DM uses a sorted pair key `dmKey = "DM:<idA>:<idB>"` with a unique
  index so the same pair never duplicates. Group DM supports at most 14 other
  people (15 members incl. creator); adding a member is history-from-join via
  `ChatMember.joinedAt` (pagination only returns messages created after the
  member's join time for group DMs).
- **Message ordering:** `ChatChannel.nextSeq` is incremented atomically inside
  the send transaction; `ChatMessage.seq` is unique per channel
  (`@@unique([channelId, seq])`). Clients read `afterSeq` / `beforeSeq` with
  `limit` (30 default, 100 max).
- **Idempotency:** `ChatMessage.clientMessageId` + a **partial unique index** on
  `(author_id, client_message_id)` (raw SQL in the migration; Prisma does not
  model partial indexes). A retried send returns the existing message.
- **Event log / resume:** `ChatEvent` (autoincrement id, organizationId,
  channelId, type, payload, createdAt). On reconnect the server replays events
  after the client's last id that belong to channels the caller is (or just
  became) a member of; the client fetches any large payloads and deduplicates
  messages by id. A replayed event never bypasses the membership filter.
- **Mentions:** explicit `mentionUserIds` (validated channel members) plus
  `mentionsChannel: boolean` for `@channel`, stored in `ChatMention` /
  `ChatMessage.mentionsChannel`. Unread mention count is computed from the
  member's last read seq, not stored separately.
- **Threads:** a reply has `threadRootId` (always the top-level root; replies to
  replies map to the same root). Replies increment the root's reply count and
  `lastReplyAt` in responses. Users auto-follow threads they start, reply to,
  or are mentioned in (`ChatThreadFollow`). Thread replies count as unread only
  for followed threads.
- **Unread:** counts messages from other people with `seq > lastReadSeq`
  (top-level always; replies only for followed roots), excluding deleted
  tombstones; mentions = messages mentioning the user above `lastReadSeq`.
  Mark read via `POST /chat/channels/:id/read`; a `read` event syncs other
  devices.
- **Tombstones:** deleting sets `deletedAt`, clears `body` (the API never
  returns the original), removes reactions/attachments from responses; the row
  stays to keep seq ordering and thread structure. Author or OWNER/MANAGER.
- **Edit window:** unlimited in v1; `editedAt` set; author only.
- **Read-only system channel (#alerts)** and business links: implemented in
  Layer 8; `ChatMessage.authorId = null` is reserved for system messages.
- **Feature flag:** `team_chat`, default off. Every chat controller route is
  behind the flag (checked in the service/guard) **and** the tier gate. The
  frontend hides the Chat entry and shows nothing when the flag call says off;
  it does not rely on hiding for security.
- **No changes to existing features:** no edits to assistant, inventory,
  finance, billing behaviour except the additive permission/tier enums, an
  added nav entry (flag-gated), and the new module. Existing per-role
  permission tests that assert the full baseline list must be updated to
  include `canManageChat` for OWNER/MANAGER.
- **Testing:** unit tests for services; e2e tests with real Postgres for
  cross-org isolation, idempotent retry, unread/read sync, mentions and the
  stream replay; frontend vitest for chat helpers/components. Do not weaken any
  existing gate.

## 4. Layer plan / status

See `docs/chat/PROGRESS.md` for the per-layer status and verification log.
