#!/usr/bin/env node
/**
 * HisaFlow Team Chat load / delivery-latency probe (staging only).
 *
 * Env:
 *   CHAT_LOAD_API_URL   e.g. https://api.staging.hisaflow.com
 *   CHAT_LOAD_TOKEN     Clerk JWT for a chat-enabled test org member
 *   CHAT_LOAD_ORG_ID    organisation id
 *   CHAT_LOAD_CHANNEL_ID  a channel the token's user belongs to
 *   CHAT_LOAD_MESSAGES  number of messages to send (default 40)
 *   CHAT_LOAD_DELAY_MS  gap between sends (default 250)
 *   CHAT_LOAD_TIMEOUT_MS  wait per message for its SSE event (default 10000)
 *
 * Opens the real fetch SSE stream (Authorization header), sends messages with
 * unique clientMessageIds via REST, and measures the time from "POST sent" to
 * the matching `message.created` event arriving on the stream. Prints JSON with
 * delivered / lost / duplicates / p50 / p95 / max. Exits non-zero on any loss or
 * failed send. See docs/chat/LOAD_TEST.md for how to use it.
 */
const base = (process.env.CHAT_LOAD_API_URL ?? '').replace(/\/+$/, '');
const token = process.env.CHAT_LOAD_TOKEN ?? '';
const orgId = process.env.CHAT_LOAD_ORG_ID ?? '';
const channelId = process.env.CHAT_LOAD_CHANNEL_ID ?? '';
if (!base || !token || !orgId || !channelId) {
  console.error(
    'Set CHAT_LOAD_API_URL, CHAT_LOAD_TOKEN, CHAT_LOAD_ORG_ID and CHAT_LOAD_CHANNEL_ID.',
  );
  process.exit(2);
}
const count = Math.max(1, Number(process.env.CHAT_LOAD_MESSAGES ?? 40));
const delayMs = Math.max(0, Number(process.env.CHAT_LOAD_DELAY_MS ?? 250));
const perMessageTimeout = Number(process.env.CHAT_LOAD_TIMEOUT_MS ?? 10_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const receivedAt = new Map();
let duplicates = 0;
let streamFailure = null;
const streamController = new AbortController();

const openStream = async () => {
  const response = await fetch(`${base}/chat/stream?sinceId=0`, {
    headers: { Authorization: `Bearer ${token}`, 'x-organization-id': orgId },
    signal: streamController.signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`stream failed HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const dataLine = frame
            .split('\n')
            .find((line) => line.startsWith('data:'));
          if (!dataLine) continue;
          let event;
          try {
            event = JSON.parse(dataLine.slice(5).trim());
          } catch {
            continue;
          }
          if (event?.type !== 'message.created') continue;
          const messageId = event?.payload?.messageId;
          if (typeof messageId !== 'string') continue;
          if (receivedAt.has(messageId)) duplicates += 1;
          else receivedAt.set(messageId, Date.now());
        }
      }
    } catch (error) {
      if (!streamController.signal.aborted) {
        streamFailure = error instanceof Error ? error.message : String(error);
      }
    }
  })();
};

await openStream();

const latencies = [];
let failedSends = 0;
let lost = 0;
for (let i = 0; i < count; i += 1) {
  const clientMessageId = `load-${Date.now()}-${i}`;
  const started = Date.now();
  let messageId = null;
  try {
    const response = await fetch(
      `${base}/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'x-organization-id': orgId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          body: `chat load probe ${i}`,
          clientMessageId,
        }),
      },
    );
    if (!response.ok) {
      failedSends += 1;
      await sleep(delayMs);
      continue;
    }
    const json = await response.json();
    messageId = json.id;
  } catch {
    failedSends += 1;
    await sleep(delayMs);
    continue;
  }
  const deadline = Date.now() + perMessageTimeout;
  while (!receivedAt.has(messageId) && Date.now() < deadline) await sleep(25);
  if (receivedAt.has(messageId)) latencies.push(receivedAt.get(messageId) - started);
  else lost += 1;
  await sleep(delayMs);
}

const sorted = [...latencies].sort((a, b) => a - b);
const percentile = (p) =>
  sorted.length === 0
    ? null
    : sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

console.log(
  JSON.stringify(
    {
      messages: count,
      delivered: latencies.length,
      lost,
      failedSends,
      duplicates,
      streamFailure,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMs: sorted.at(-1) ?? null,
    },
    null,
    2,
  ),
);
streamController.abort();
process.exit(lost > 0 || failedSends > 0 ? 1 : 0);
