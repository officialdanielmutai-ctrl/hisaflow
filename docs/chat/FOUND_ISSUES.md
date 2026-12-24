# HisaFlow Team Chat — Found Issues (out of scope unless noted)

Things noticed while auditing for chat. Per the framework ground rules these are
recorded here rather than fixed as side effects of the chat build.

| # | Found | Impact | Decision / status |
|---|---|---|---|
| F1 | `apps/backend/src/config/gateway-config.spec.ts:87` fails: gateway primary `bedrock/us.amazon.nova-2-lite-v1:0` is not in `VERIFIED_MODELS`. | Backend unit suite stays red at 1 test. Pre-existing, documented by earlier trackers; not caused by chat. | **Not touched** — guard left intact; chat work will keep reporting it as the only pre-existing red. |
| F2 | `NotificationsService` can only send to every member of an organisation; there is no per-user send, no notification tag/grouping, and no visibility-aware suppression. | Needed for chat push (Layer 5). | **Extended additively** in the chat layer (`sendPushToUsers`) without changing the existing `sendPushToOrganization` behaviour. |
| F3 | No WebSocket/SSE/Redis in the repo; `pg` is installed but unused directly. | Realtime needs a decision. | Resolved in `DECISIONS.md` §2.4: PostgreSQL LISTEN/NOTIFY + in-process fan-out, stream heartbeat/resume, polling fallback. |
| F4 | Northflank service replica count is not recorded in the repo (only "one service" is documented). | Cannot prove single-instance. | Design is instance-count agnostic via the shared postgres bus; confirm in the Northflank console before rollout. |
| F5 | Stream idle timeout of the hosting platform is not documented. | Could cut mobile streams. | 25 s heartbeat + reconnect/resume; verify in Northflank before enabling the flag. |
| F6 | No object storage provider/credentials in the repo; OCR/voice accept in-memory uploads. | Attachments need storage. | Resolved: Postgres bytea `ChatAttachmentBlob`, authorised API reads only (DECISIONS §2.3). Revisit if volume grows. |
| F7 | There is no quiet-hours setting or UI in the repository. | Chat push cannot honour a user's quiet hours yet. | **Resolved for chat (Layer 9, round 6):** `ChatUserPreference` stores per-user quietStart/quietEnd (EAT minutes, cross-midnight) and previewsOff; `dispatchPush` suppresses pushes during quiet hours and strips previews for opt-out users; UI dialog under the chat list. Other modules' push still has no quiet-hours model. |
| F8 | `AppPermission` baseline lists are asserted verbatim in some specs. | Adding `canManageChat` changes expected arrays. | Update those expected baselines for OWNER/MANAGER (the new permission) with no behavioural change to existing permissions. |
| F9 | Production `DIRECT_URL` is a Supabase URL; running migrations without overriding it would hit production. | Data safety. | Local verification always sets `DATABASE_URL`/`DIRECT_URL` to `postgresql://hisaflow:hisaflow@localhost:5432/hisaflow_test?schema=public` (Docker `hf-pg-test`) before `prisma migrate deploy`. |
| F10 | Paywall feature keys (`forecasting`, `staff`, …) are a small hand-mapped set in `EntitlementsService.paywallKeyForFeature`. | Adding a tier feature needs a key. | Add `chat` mapping and make the paywall page show a sensible chat message if it switches on the feature param. |
