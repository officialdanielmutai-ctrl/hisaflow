# HisaFlow Team Chat: Build Framework

Spacefix Digitals · 24 December 2026 · Draft for review · Based on repository commit 6438857 (23 December 2026)

## Purpose and verdict

This document tells build agents what to make, why, and in what order, for a team chat inside HisaFlow that works like ClickUp Chat: channels, direct messages, threads, mentions and notifications, with conversations connected to the business records the team already works in.

**Recommendation: build it as a lean, mobile-first, record-aware chat, not a Slack clone.** HisaFlow’s users are staff in East African small businesses, on mid-range Android phones and unreliable data. Their chat baseline is WhatsApp. What HisaFlow can offer that WhatsApp cannot is chat that sits next to stock, sales, bookings and notes. That connection is the reason to build this.

These findings come from reading the repository, not running it. Agents must confirm each in Layer 0:

| What exists | What it means for chat |
| --- | --- |
| NestJS 10 backend on Northflank, PostgreSQL through Prisma 7 | Long-running server, so it can hold realtime connections. Additive migrations only |
| Next.js 15 frontend on Vercel | Vercel cannot hold streams, so the browser must connect to the API host directly |
| Clerk sign-in; users belong to organisations through `OrgMembership` with roles OWNER, MANAGER, STAFF plus per-user granted and revoked permissions | Chat reuses this for access. Every query must be scoped to the organisation |
| `web-push` is installed and each user can have push subscriptions, but the only sender targets a whole organisation | Push to one user or a channel’s members must be added |
| No WebSocket or server-sent events, no Redis, and no object storage for uploads were found (OCR and voice use in-memory uploads) | Realtime and file storage are both new decisions |
| SWR for data fetching, Serwist for the service worker, Tailwind with theme tokens and a theme directive | Reuse these. Do not add a second data layer or hardcode colours |
| A `Notes` module (notes with importance, status, due date and checklist) and an `alerts` module | Natural targets for “turn a message into a note” and for a system alerts channel |
| Plan tiers SOLO, TEAM, GROWTH with a tier-feature map | Chat needs a tier decision (see Decisions) |

## What ClickUp Chat offers, and what we take

ClickUp describes its chat as [channels, DMs and threads that sit beside tasks and docs](https://clickup.com/features/chat). Its help pages show the details below. The right column is the HisaFlow decision.

| ClickUp capability | HisaFlow decision |
| --- | --- |
| Public and private channels | **Version 1** |
| Direct messages with up to 14 other people ([ClickUp limit](https://help.clickup.com/hc/en-us/categories/29564258203671-Chat)) | **Version 1**, same limit for group DMs |
| Threads, with followed-thread notifications | **Version 1** |
| @mentions, reactions, edit and delete | **Version 1** |
| Unread bold titles, unread and mention counts, mark all read, filters for Unread, DMs and Channels ([sidebar](https://help.clickup.com/hc/en-us/articles/33491596671255-What-is-the-Chat-Sidebar)) | **Version 1** |
| Notification presets: Default, Focused, Mentions only, Custom, Disable, per channel | **Version 1**, with push |
| Pin chats, custom sidebar sections, close a DM without deleting it | **Version 1** (pin, close, mute); sections in Layer 7 |
| Save a message for later | **Version 1** |
| Convert a message to a task, link messages with tasks | **Version 1** as message to Note; richer record links in Layer 8 |
| Activity feed with Mentions, Reactions and Assigned to Me | Layer 7 |
| Posts labelled Updates, Announcements or Ideas | Later |
| Assign and resolve messages | Later |
| AI summaries, and AI agents you can @mention | Later, through the existing HisaFlow assistant, with its approval rules |
| SyncUps (audio and video calls) | **Not planned**. Phone calls already exist on phones |
| Slack and Teams import, Zapier, public chat API | Not planned for the first release |
| View-only guests restricted to invited channels | Later |

What a business team chat is expected to have beyond that list (this part is my judgment, not ClickUp’s documentation): message search, file and photo sharing, delivery and failure states you can trust, presence and typing hints, message history that survives staff changes, moderation by owners, an audit trail, and data export.

## Product scope

**Version 1 includes**

- Channels (public or private), 1:1 and group DMs, and an automatic `#general` channel that every member joins.
- Threads, reactions, @user and @channel mentions, edit and delete (with a visible “deleted” tombstone), pinned messages, save for later.
- Unread tracking, per-chat notification levels, mute, pin, close DM, archive channel.
- Push notifications and in-app unread badges.
- Photo attachments (after the storage decision).
- Message search within an organisation, limited to chats the user belongs to.
- Message to Note, and record cards that paste a link to a HisaFlow item such as a product, invoice or booking.
- Works through weak connections: messages typed offline send when the connection returns.

**Version 1 excludes:** calls, video, end-to-end encryption, bots other than HisaFlow’s own system messages, external guests, and Sheng or Swahili-specific features beyond correct text handling.

## Core logic

### Chat types and membership

- **Channel:** has a name, optional topic, visibility PUBLIC or PRIVATE. Anyone in the organisation can find and join a public channel (subject to role rules below). Private channels are invite-only and invisible to non-members.
- **DM and group DM:** members fixed at creation (group DMs can add people, with history visible only from the time they join). A 1:1 DM between two users is unique; store a sorted pair key so it is never duplicated.
- Every organisation gets `#general` at creation, and existing organisations get it through a migration job. Members who join the organisation join `#general` automatically.
- Removing a staff member from an organisation removes them from all chats. Their messages stay, shown under the name they had.

### Messages

- A message has a body (plain text with a small safe formatting subset: bold, italic, code, links, lists), author, chat, optional thread root, optional attachments and linked records, and timestamps.
- **Sending is idempotent.** The client creates a `clientMessageId`. The server stores it with the author, so a retried send never creates a duplicate.
- **Ordering** uses a server-assigned increasing `seq` number. Clients sync using “everything after seq N”. Because transactions can commit slightly out of order, a reconnect sync must overlap the last few seconds and deduplicate by message id.
- Edit: author only, within the organisation’s allowed window (default unlimited, marked “edited”). Delete: author, or OWNER and MANAGER for moderation. Deleted messages keep a tombstone, with the original text removed from API responses and kept for audit only where policy requires.
- Body limit 4,000 characters. Rate limit per user and per organisation.

### Threads

A reply belongs to one root message. The root shows reply count and last reply time. Users auto-follow a thread when they start it, reply, or are mentioned in it. Thread replies do not count as channel unread unless the user follows the thread. An optional “also send to channel” is allowed.

### Read state and unread counts

Each membership stores the last read position. Unread equals messages from other people after that position (top-level, plus replies in followed threads). A separate counter holds unread mentions. A chat counts as read when it is open, the tab or app is visible, and the user has scrolled to the newest message. Show a “New messages” divider at the first unread message when opening a chat, with a jump button.

### Notifications

| Level | DMs | Channel messages | @mentions | Followed thread replies |
| --- | --- | --- | --- | --- |
| Default (DMs and small channels) | Notify | Notify | Notify | Notify |
| Focused | Notify | Silent | Notify | Notify |
| Mentions only (default for channels over 8 members) | Silent unless mentioned | Silent | Notify | Notify |
| Disabled | Silent | Silent | Silent | Silent |

Rules every agent must follow:

- Do not send a push to someone who currently has the app open and visible. In-app indicators are enough.
- Group pushes per chat (use the notification tag) so a busy channel shows one updating notification, not twenty.
- Respect mute and the user’s quiet hours. @channel overrides mute only if the channel allows it.
- Push payloads contain a short preview only if the user has not turned previews off. Keep sensitive content out of lock screens by default for DMs.
- Delete push subscriptions that return gone or expired.
- Email digests are later work.

### Permissions

| Action | OWNER | MANAGER | STAFF |
| --- | --- | --- | --- |
| Send DMs, post in chats they belong to | Yes | Yes | Yes |
| Join public channels | Yes | Yes | Yes |
| Create channels, invite to private channels, archive | Yes | Yes | No by default |
| Delete other people’s messages | Yes | Yes | No |
| Change `#general` settings | Yes | No | No |

Add one new permission, `canManageChat`, with the baselines above and the existing granted and revoked overrides, so an owner can let a trusted staff member create channels. Backend checks always come first. The UI only hides what the API would refuse.

### Tenancy and privacy

- Every table carries `organizationId`, and every query filters by it using the organisation from the signed-in session, never from a request body.
- Add automated tests that prove a user in organisation A cannot read, list, search, receive stream events for, or get a push about organisation B.
- DMs are private between their members. Whether owners can read staff DMs is a business decision (see Decisions). The default in this framework is **no admin access to DMs**, with a clear notice in the app.
- Attachments are served through authorised, expiring links, never public URLs.
- Chat data is personal data. Before launch, review retention, deletion on request and export under Kenya’s Data Protection Act. The existing data export module should include a user’s own messages.

## Realtime design

**Decision for version 1: server-sent events for pushing updates, plain REST for everything the user does.** It works through proxies, reconnects cleanly on mobile, needs no extra infrastructure, and fits NestJS. Typing and presence are small throttled requests, not a constant two-way channel.

```mermaid
flowchart LR
  A[Phone or browser] -- POST send, read, react --> B[NestJS chat API]
  B --> C[(PostgreSQL)]
  B --> D[Realtime bus]
  D --> E[Event stream per user]
  E -- messages, reactions, reads, typing --> A
  B --> F[Push sender]
  F --> G[Web push to closed or hidden app]
```

- **Connect directly to the API host.** Vercel cannot hold the stream. Use a fetch-based event stream, because the browser’s built-in EventSource cannot send the Clerk token in a header.
- **Re-authenticate on expiry.** Clerk tokens are short-lived. The client reconnects with a fresh token before expiry and resumes from its last `seq`.
- **Heartbeat** about every 25 seconds so platform and mobile network idle timeouts do not cut the stream. Confirm the actual idle timeout on Northflank in Layer 0.
- **Resume:** on reconnect the client asks for everything after its last seq, so nothing is lost while it was offline.
- **Fallback:** if the stream cannot connect after a few attempts, poll every 15 seconds and show a small “reconnecting” indicator.
- **One server or several:** put the in-process fan-out behind a `RealtimeBus` interface. If the backend runs more than one instance (confirm in Layer 0), a message created on instance A must reach users connected to instance B, which needs a shared bus such as Redis or PostgreSQL’s LISTEN and NOTIFY. Build this before turning chat on for production if there is more than one instance.
- Events carry ids and small payloads. The client fetches anything large.

## Offline and low-data behaviour

- Show cached conversations immediately (SWR cache plus a local store), then refresh.
- **Outbox:** a message typed offline is saved locally with its `clientMessageId` and a state: sending, sent, or failed with tap-to-retry. Never show “sent” before the server confirms.
- Photos upload after resizing on the device (maximum about 1600 pixels on the long side), and thumbnails load first. Do not auto-download large files on mobile data when the user turns that setting off.
- Page messages in batches of about 30, load older ones when scrolling up, and virtualise long lists.

## Data model (additive Prisma migrations only)

Agents refine names and indexes in Layer 0, but the shape is:

- `ChatChannel`: organisation, type (CHANNEL, DM, GROUP\_DM), visibility, name, slug, topic, DM pair key, system flag, archived time, created by.
- `ChatMember`: channel, user, member role, last read position, unread mention count, notification level, muted until, pinned time, closed time, joined time.
- `ChatMessage`: organisation, channel, author (empty for system messages), `seq`, body, thread root, `clientMessageId` (unique per author), edited time, deleted time, created time.
- `ChatReaction`, `ChatMention`, `ChatThreadFollow`, `ChatSavedMessage`, `ChatPin`.
- `ChatAttachment`: message, storage key, type, size, dimensions, thumbnail key.
- `ChatLinkedRecord`: message, record kind (product, invoice, booking, note and so on), record id.
- Later: `ChatSection` for custom sidebar sections.

Indexes must support: messages in a channel by seq, unread counts per member, thread replies by root, and search. Start search with PostgreSQL full-text search limited to chats the user belongs to, and plan for Swahili and English mixed text by using the `simple` configuration.

## Connected to the business (HisaFlow’s advantage)

- **Record cards:** pasting or picking a product, invoice, booking or note shows a compact card with live status and opens the record. Respect permissions: if a viewer cannot see finance, an invoice card shows only “Invoice” with no amounts.
- **Message to Note:** one action creates a Note from a message or thread, links back to the conversation, and carries the checklist if the message is a list.
- **System channel:** a read-only `#alerts` channel where HisaFlow posts events such as low stock, with a link to the item. Owners choose which alert types post. This is a system author, not the assistant.
- **Channel templates by business type**, offered at setup, for example guest house: `#front-desk`, `#housekeeping`; school: `#staffroom`; shop: `#stock`.
- **Assistant in chat (later):** mention the HisaFlow assistant in a channel. Any change it proposes must still be approved by an authorised person through the existing proposal flow, and answers must not reveal data the asking user cannot see.

## The feel

Staff already live in WhatsApp, so the basics must feel instantly familiar, while the organisation tools feel like ClickUp.

**Mobile (first-class)**

- A Chat entry in the main navigation with an unread badge. It opens the chat list: filter chips (All, Unread, DMs, Channels), a Pinned section, bold names and counts for unread, a mention marker, and the last message preview.
- Opening a chat is a full screen with a back button. Threads open as a second screen. Swipe from the left edge goes back.
- Long-press a message for actions: reply in thread, react, copy, save, pin, create note, share record, edit, delete.
- Composer: multiline text, photo button, @ button, send button that only appears when there is content. It must keep working when the keyboard opens, and not jump the list.

**Desktop**

- Three panes: chat list, conversation, and a side panel for threads or chat details. Hovering a message shows a small action bar.

**Message visuals**

- Group consecutive messages from one person within a few minutes. Day dividers. Avatar circles with initials and a stable colour per person, taken from the theme’s palette.
- Own messages are visually distinct but not a loud colour block. Show send state with a small icon, not words.
- Reactions as small chips under the message. Link and record cards are compact. Deleted messages show a muted tombstone.

**Motion and polish:** short transitions (150 to 200 milliseconds), no layout jumps when new messages arrive while reading older ones (show a “new messages” pill instead), and respect reduced-motion settings.

**Theming and accessibility:** use only theme tokens and the existing theme system. Chat must look right in every theme, light and dark. Touch targets at least 44 pixels, full keyboard control on desktop, screen reader labels for unread state and reactions, and text that scales with the system font size. Follow the app’s existing language and copy conventions.

**Performance budget (proposed):** the chat route loads lazily so it adds nothing to the dashboard’s first load; opening a cached conversation shows content within one second on a mid-range Android phone; no jank when scrolling 1,000 messages.

## Build sequence for agents

**Ground rules for every layer.** Read `hisaflow-agent-ground-rules.md` and the theme directive first. One layer is one branch and one pull request. Do not start a layer until the one before it is merged and CI is green. Migrations are additive. Chat sits behind a feature flag (`team_chat`, off by default). Do not change the assistant, inventory, finance or billing behaviour. Do not weaken lint, type or test gates. Record decisions in `docs/chat/DECISIONS.md` and out-of-scope bugs in `docs/chat/FOUND_ISSUES.md`. Run the existing tests before starting and after each change.

| Layer | Name | What to build | Done when |
| --- | --- | --- | --- |
| 0 | Audit and decisions | Confirm backend instance count, stream idle timeout, Clerk token lifetime, file storage options, tier and permission wiring, and where chat code lives. Write the decisions. | Decisions file reviewed; no code merged |
| 1 | Data and core API | Migrations, tenancy guard, channels, members, send (idempotent), cursor pagination, read state, unread counts, `canManageChat`, tier gate | Cross-organisation tests pass; send retry creates one message |
| 2 | Realtime | Event stream with heartbeat and resume, `RealtimeBus`, polling fallback, typing and presence | Reconnect test of 100 cycles loses and duplicates nothing |
| 3 | UI shell | Chat entry, list with filters and pins, conversation view, composer, optimistic send, outbox and retry | Works offline-then-online on a real Android phone and an installed iPhone app |
| 4 | Conversation depth | Threads and follows, reactions, mentions with picker, edit, delete, pins, save for later | Behaviours in the logic section proven by tests |
| 5 | Notifications | Per-chat levels, per-user push, visibility-aware suppression, grouped notifications, badges | A closed app receives one grouped push; an open app receives none |
| 6 | Attachments | Storage integration, authorised links, resizing and thumbnails, size and type limits | Photos send over slow data; links expire |
| 7 | Find and organise | Search, activity feed (mentions, reactions), mute, close DM, archive, custom sections | Search never returns another user’s private chat |
| 8 | Business links | Record cards, message to Note, `#alerts` channel, channel templates | Permission-sensitive cards show nothing the viewer cannot see |
| 9 | Harden and release | Load test, abuse and rate limits, security review, accessibility pass, retention and export, staged rollout to internal organisations, then a small percentage | Release targets met for two weeks |

**Later:** posts and announcements, assign and resolve messages, assistant in chat, voice notes (the voice module can supply transcription), external guests, email digests.

## Acceptance tests and release targets

| Scenario | Expected |
| --- | --- |
| Send the same message twice because the first request timed out | One message |
| Phone goes offline, user types three messages, connection returns | Three messages in order, each marked sent |
| User A in organisation A requests a chat id from organisation B | Refused, with no hint it exists |
| Staff member is removed from the organisation | Stream closes, push stops, history keeps their name |
| Someone is mentioned in a muted channel | Notified, unless the channel forbids it |
| Same user has two devices | Read state syncs, and a message read on one clears the badge on the other |
| Stream drops for 10 minutes | Missed messages arrive on reconnect, with no duplicates |
| STAFF tries to create a channel without the permission | Refused by the API |

Proposed targets, to adjust after Layer 2 measurements: delivery to online members within 1 second for 95% of messages; zero cross-organisation exposures in tests; zero lost or duplicated messages in the reconnect test; push for a closed app within 5 seconds for 95% of messages.

## Risks to watch

- **Idle timeouts and token expiry** cutting streams on mobile networks. Mitigated by heartbeat, resume and fallback.
- **More than one backend instance** without a shared bus, causing missed live updates.
- **Storage cost and abuse** from photos. Limit size and count per organisation per month.
- **Notification fatigue.** Default busy channels to mentions only.
- **Staff oversight conflict**, if owners expect to read DMs. Settle it before building DMs.
- **Scope creep** toward Slack. Anything not in version 1 needs a written decision first.

## Decisions needed before Layer 1

1. **Plan tier.** Chat has little value for a single-user Solo plan. Recommended: Team and Growth only, as a new tier feature, with Solo seeing an upgrade prompt.
2. **Owner access to DMs.** Recommended: none, disclosed in the app.
3. **File storage provider** for attachments, and the monthly storage limit per tier.
4. **Shared bus.** Redis or PostgreSQL LISTEN and NOTIFY, depending on the instance count.
5. **Who can create channels by default.** Recommended: owners and managers only.
6. **Retention.** Keep messages indefinitely, or let organisations choose a period.
