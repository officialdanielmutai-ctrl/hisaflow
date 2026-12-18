# HisaFlow Voice Commands: Build Framework

Spacefix Digitals · 17 December 2026 · Draft for review · Based on repository commit a614176 (10 December 2026)

## Verdict: voice fits the current assistant well

**Build voice as a new way in and out of the existing assistant, not as a second assistant.** The user holds a button and speaks, speech becomes text, and that text goes through the same `POST /assistant/chat` path that typed messages use.

A note on terms: text-to-speech (TTS) only lets the system talk back. Understanding the user needs speech-to-text (STT), which is the larger part of this work. This framework covers both.

The assistant already provides most of what a voice feature needs:

- A tool-calling agent with 95 tools (40 read, 52 write, 2 communicate, 1 utility) across the verticals.
- Writes that only create proposals. Nothing changes until a user approves the exact payload.
- Role, tier and feature-flag checks, repeated at execution time, with an audit record.
- Entity resolution, short conversation memory, and replies in English, Swahili or a mix.

I found no voice capture or speech code in the frontend. These findings come from reading the code, not running it, and should be fixed or confirmed before voice ships:

| Finding | Why it matters for voice | Required change |
| --- | --- | --- |
| A new proposal supersedes earlier pending ones for the same tool in the same conversation, including ones made in the same turn | “Sell two breads and three milks” would likely leave only the milk sale pending, while the reply mentions two proposals | Supersede only proposals from earlier turns, and add a test with two same-tool calls |
| `approve` returns normally when execution fails, with a failed status | A spoken “Done” could be false | Announce success only when status is `EXECUTED` |
| Replies are capped at 450 tokens | Long multi-item commands may be cut off and lose tool calls | Test with 5 and 10 items; raise the cap or ask the user to split |
| I saw no request throttling in the app setup | Transcription costs money per second of audio | Add per-user and per-organisation limits, and confirm what exists at the gateway |

## Scope

**In version 1**

- Push-to-talk in the assistant panel and from a mic button on the dashboard.
- English, Swahili and mixed speech.
- An editable transcript, the assistant’s normal reply, and proposal cards approved by tap.
- Optional spoken replies, off by default.

**Not in version 1**

- Wake words or always-on listening.
- Offline voice commands, or queuing them to run later.
- Approving by voice (Phase 3, with limits).
- Sheng as a supported language. Collect test samples and measure it first.

Voice can only do what an assistant tool can do. A request with no tool goes to the existing unsupported-intent log, which shows what to build next.

## Architecture

```mermaid
flowchart LR
  A[Hold mic and speak] --> B[MediaRecorder in PWA]
  B --> C[NestJS voice module]
  C --> D[STT provider]
  D --> E[Transcript shown to user]
  E --> F[Existing assistant chat]
  F --> G[Read result or proposal card]
  G --> H[Tap to approve]
  H --> I[Existing executor]
```

**Capture.** Record with `MediaRecorder` and transcribe on the server. Do not depend on the browser’s `SpeechRecognition`: developers have [reported it failing in installed iOS apps](https://developer.apple.com/forums/thread/748048). Recording also has [reported problems on iOS](https://developer.apple.com/forums/thread/797987), so create a fresh stream for each recording, stop all tracks afterwards, and test repeated recordings on a real installed iPhone.

**Transcription.** Put providers behind one `SttProvider` interface so they can be swapped by configuration.

**Understanding.** Reuse the agent, tools, policy and memory. Do not add a second intent parser.

**Speaking back.** Start with the browser’s `speechSynthesis`, which costs nothing per use. Swahili voice availability varies by device, so fall back to text when no suitable voice exists.

## Choosing the speech-to-text provider

Do not choose from marketing pages. Record at least 150 real commands from Kenyan speakers, with shop noise, low-end Android phones and iPhones, and run every candidate on the same set.

| Candidate | What is published |
| --- | --- |
| Soniox | Lists [Swahili real-time transcription and translation](https://soniox.com/speech-translation/swahili) |
| AssemblyAI | Lists [Swahili support](https://www.assemblyai.com/languages/swahili); check which model covers both streaming and code-switching |
| Speechmatics | A third-party comparison reports a [multilingual code-switching model](https://iadecider.com/articles/speech-to-text-reference-2026) |
| Google Cloud Speech-to-Text | Supports Swahili; you already use Google Cloud for OCR |

Score in this order: product names and quantities correct, mixed-language accuracy, latency, cost per 1,000 commands, then data handling terms. Check current prices during the test. Also test whether each provider accepts custom vocabulary, and feed it the organisation’s product, customer, room and plan names, limited to what the user’s role may see.

## API and data contract

`POST /voice/transcribe` (authenticated, multipart)

- Input: one audio file, maximum 30 seconds and 2 MB, with an optional language hint.
- Accept the formats that test devices actually produce, typically WebM/Opus and MP4/AAC. Validate by file content, not only the declared type.
- Output: `transcript`, `language`, `confidence` if the provider gives it, `durationMs`.
- It never calls a tool or changes data.

`POST /assistant/chat`

- Add an optional `inputMode: "text" | "voice"` to `ChatDto`.
- For voice, the prompt adds: keep the reply under two sentences, repeat quantities and names, and ask one question when a name or number is unclear.

**Storage.** Do not keep audio after transcription, and do not log audio or transcripts in application logs. Transcripts follow the existing conversation memory rules. Use samples for testing only with consent. Before launch, have someone check the obligations under Kenya’s Data Protection Act, including sending audio to a provider abroad.

## User experience rules

- States are visible: idle, listening, transcribing, thinking, ready.
- Hold to talk, slide away to cancel. Provide tap-to-start and tap-to-stop as an accessible alternative.
- Phase 1 shows the transcript for the user to check and send. Auto-send comes only after accuracy targets are met.
- Every proposal card shows item, quantity, unit, price and total before approval.
- Denied microphone, silence, no network and provider failure each get a plain message and leave typing available.
- Never guess between similar products. Ask.

## Safety rules for execution

These are non-negotiable for every agent.

1. Voice never writes directly to the database. All changes go through proposals and the executor.
2. Identity, organisation and role come from the session, never from speech.
3. Low confidence or an unclear number blocks auto-send.
4. Spoken approval (Phase 3) is allowed only for one pending low-risk proposal, after the summary is read back, using an explicit phrase such as “confirm sale” or “thibitisha”. Bare “yes”, “sawa” or background speech does not count.
5. Medium and high risk actions, messages, deletions and money corrections always need a tap.
6. A retried or repeated request must not execute twice. Keep the executor’s idempotency and prevent duplicate transcript submission.

## Agent work packages

**Ground rules:** read the existing assistant module first; keep changes small; add tests with each package; put the feature behind an `assistant.voice` flag that is off by default; do not change tool behaviour except where a package says so.

| # | Package | Work | Done when |
| --- | --- | --- | --- |
| 0 | Prerequisites | Fix same-turn superseding; check multi-item limits; confirm `FAILED` handling in all approval paths, including confirm-all | Tests prove two sales in one command stay pending and failures are never reported as success |
| 1 | Test set | Build the recording set with expected transcript, tool and arguments; write a scoring script | One command produces a score per provider |
| 2 | STT backend | `apps/backend/src/modules/voice/` with provider interface, endpoint, limits, flag and usage metering | Tests cover auth, size, type, timeout and quota |
| 3 | Capture UI | Recorder hook and mic button in `AssistantPanel.tsx`; transcript review | Repeated recordings work on installed Android and iPhone apps |
| 4 | Assistant link | `inputMode`, voice prompt rules, vocabulary hints | Test set passes end to end |
| 5 | Spoken replies | `speechSynthesis`, mute control, stop on new recording | Speech never records itself; text is always shown |
| 6 | Rollout | Metrics, internal organisations, then a small percentage through the existing flag rollout | Release targets met for two weeks |

**Phases:** packages 0 to 4 make Phase 1; 5 and 6 make Phase 2; spoken approval and auto-send are Phase 3, decided from pilot data.

## Acceptance tests and release targets

| Say | Expected |
| --- | --- |
| “Sell two breads and three litres of milk” | Two sale proposals, correct quantities |
| “Niuzie unga mbili” | Asks which unga or size if more than one matches |
| “Who owes me money?” | Read result, no proposal |
| “No, make it thirty” | Revises the previous request only |
| “Nimelipa stima elfu mbili” | Expense proposal of KSh 2,000 |
| A cashier asks for an owner-only action | Refused by policy |
| Background chatter or silence | Nothing sent |

Proposed targets, to adjust after the first provider test:

- Correct tool and arguments on at least 90% of clear commands, reported separately for English, Swahili and mixed.
- Zero changes without approval, and zero false success messages.
- Transcript shown within 2 seconds of release, and reply within 6 seconds, at the 95th percentile on mobile data.
- Track how often users edit the transcript or reject proposals.

## Decisions to make before building

- Which plan tiers get voice, and the monthly minutes per organisation.
- Which verticals pilot first. A Duka or Mini Mart is a sensible start because sales commands are short and frequent.
- Who records and labels the test set, and with what consent.
