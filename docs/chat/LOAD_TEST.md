# Team Chat — Load / Delivery-Latency Probe

**Status:** script added and syntax-checked; **not run here** — this environment
has no staging API URL, Clerk test token or chat-enabled staging channel. Run it
from a machine that has a staging token before the staged rollout.

## What it measures

[`scripts/chat-load.mjs`](../../scripts/chat-load.mjs) opens the real
fetch-based SSE stream (`GET /chat/stream?sinceId=0`) with the Clerk token and
organisation header, then sends `N` messages via `POST /chat/channels/:id/messages`
with unique `clientMessageId`s. For each message it records the time from
"POST sent" to the matching `message.created` event arriving on the stream and
reports `delivered`, `lost`, `failedSends`, `duplicates`, `p50Ms`, `p95Ms`,
`maxMs`, `streamFailure`. It exits non-zero on any loss or failed send.

This targets the framework's Layer 9 target: *delivery to online members within
1 s for 95% of messages*, and the "zero lost or duplicated messages" rule.

## How to run

```powershell
$env:CHAT_LOAD_API_URL = 'https://<staging-api-host>'
$env:CHAT_LOAD_TOKEN = '<Clerk JWT for a member of a chat-enabled org>'
$env:CHAT_LOAD_ORG_ID = '<org id>'
$env:CHAT_LOAD_CHANNEL_ID = '<channel id the user belongs to>'
$env:CHAT_LOAD_MESSAGES = '100'
$env:CHAT_LOAD_DELAY_MS = '150'
node scripts/chat-load.mjs
# or: pnpm chat:load
```

Tips: the JWT is short-lived — capture a fresh token just before running. Use a
dedicated staging org/channel (messages sent by the probe are real rows). With
too small a `CHAT_LOAD_DELAY_MS`, the 30/min/user rate limit will reject sends
(429) and the probe will count `failedSends`; keep `MESSAGES / DELAY` within the
limit or run with several senders.

## Acceptance checklist for the staging run

- [ ] `lost = 0`, `failedSends = 0`, `duplicates = 0`.
- [ ] `p95Ms` under the chosen target (proposed 1,000 ms for online delivery).
- [ ] Reconnect: stop/restart the network mid-run and confirm the stream resumes
      from its cursor with no duplicate `messageId`s (the 100-cycle reconnect
      replay is already covered in the chat e2e via `/chat/events`).
- [ ] Mid-range Android: open a cached conversation in < 1 s; scroll 1,000
      messages without jank (not measurable from this script; needs a device).
