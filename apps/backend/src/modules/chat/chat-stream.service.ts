import { Injectable } from '@nestjs/common';
import { MessageEvent } from '@nestjs/common';
import { Observable } from 'rxjs';
import { PrismaService } from '../../infrastructure/prisma.service';
import {
  ChatEventEnvelope,
  ChatRealtimeService,
} from './chat-realtime.service';

const HEARTBEAT_MS = 25_000;
const REPLAY_LIMIT = 500;

/**
 * Layer 2 — the per-user event stream.
 *
 *  - fetch-based SSE (the client sends the Clerk token in an Authorization
 *    header; the browser EventSource cannot);
 *  - on connect replays durable `ChatEvent` rows after `sinceId` for channels
 *    the caller belongs to (missed-while-offline resume);
 *  - then fans out live events from the ChatRealtimeService bus (in-process +
 *    PostgreSQL LISTEN/NOTIFY);
 *  - heartbeat every 25 s; the client falls back to GET /chat/events polling;
 *  - every event is filtered against the caller's channel membership — an
 *    event is never delivered because of an id guess.
 */
@Injectable()
export class ChatStreamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: ChatRealtimeService,
  ) {}

  async allowedChannelIds(
    organizationId: string,
    userId: string,
  ): Promise<Set<string>> {
    const rows = await this.prisma.db.chatMember.findMany({
      where: { organizationId, userId },
      select: { channelId: true },
    });
    return new Set(rows.map((row) => row.channelId));
  }

  async latestEventId(organizationId: string): Promise<number> {
    const row = await this.prisma.db.chatEvent.aggregate({
      where: { organizationId },
      _max: { id: true },
    });
    return row._max.id ?? 0;
  }

  /**
   * Replay events after `sinceId` for channels the caller is in. `channel.created`
   * and `member.added` events targeted at the caller are included even though
   * their channel did not exist in the pre-connect membership snapshot.
   */
  async eventsSince(
    organizationId: string,
    userId: string,
    sinceId: number,
    limit = 200,
  ): Promise<ChatEventEnvelope[]> {
    const allowed = await this.allowedChannelIds(organizationId, userId);
    const cap = Math.min(Math.max(1, limit), REPLAY_LIMIT);
    const rows = await this.prisma.db.chatEvent.findMany({
      where: {
        organizationId,
        id: { gt: sinceId },
        OR: [
          { channelId: { in: [...allowed] } },
          { type: { in: ['channel.created', 'member.added'] } },
        ],
      },
      orderBy: { id: 'asc' },
      take: cap + 200,
    });
    const filtered = rows.filter((row) => {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      if (allowed.has(row.channelId ?? '')) return true;
      if (row.type === 'channel.created') {
        const memberIds = Array.isArray(payload.memberIds)
          ? (payload.memberIds as string[])
          : [];
        return memberIds.includes(userId);
      }
      if (row.type === 'member.added') return payload.userId === userId;
      return false;
    });
    return filtered.slice(0, cap).map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      channelId: row.channelId,
      type: row.type,
      payload: (row.payload ?? {}) as Record<string, unknown>,
      createdAt: row.createdAt,
    }));
  }

  buildStream(
    organizationId: string,
    userId: string,
    sinceId: number,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let closed = false;
      let replaying = true;
      let allowed = new Set<string>();
      const buffer: ChatEventEnvelope[] = [];
      const emittedIds = new Set<number>();
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const send = (event: ChatEventEnvelope) => {
        if (closed || emittedIds.has(event.id)) return;
        emittedIds.add(event.id);
        subscriber.next({
          data: JSON.stringify(event),
          id: String(event.id),
        });
      };

      const updateAllowedFromEvent = (event: ChatEventEnvelope) => {
        if (!event.channelId) return;
        const payload = event.payload ?? {};
        if (
          event.type === 'channel.created' &&
          Array.isArray(payload.memberIds) &&
          (payload.memberIds as string[]).includes(userId)
        ) {
          allowed.add(event.channelId);
        }
        if (event.type === 'member.added' && payload.userId === userId) {
          allowed.add(event.channelId);
        }
        if (event.type === 'member.removed' && payload.userId === userId) {
          allowed.delete(event.channelId);
        }
      };

      const onEvent = (event: ChatEventEnvelope) => {
        if (closed || event.organizationId !== organizationId) return;
        updateAllowedFromEvent(event);
        if (!allowed.has(event.channelId ?? '')) return;
        if (replaying) {
          buffer.push(event);
          return;
        }
        send(event);
      };

      const stop = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = null;
        unsubscribe?.();
        unsubscribe = null;
        if (subscriber.closed) return;
      };

      subscriber.add(() => stop());

      void (async () => {
        try {
          allowed = await this.allowedChannelIds(organizationId, userId);
          if (closed) return;
          unsubscribe = this.realtime.subscribe(onEvent);
          const backlog = await this.eventsSince(
            organizationId,
            userId,
            sinceId,
            REPLAY_LIMIT,
          );
          for (const event of backlog) {
            updateAllowedFromEvent(event);
            if (event.channelId && allowed.has(event.channelId)) send(event);
          }
          replaying = false;
          buffer
            .sort((a, b) => a.id - b.id)
            .forEach((event) => {
              updateAllowedFromEvent(event);
              if (event.channelId && allowed.has(event.channelId)) send(event);
            });
          buffer.length = 0;

          heartbeat = setInterval(async () => {
            if (closed) return;
            try {
              subscriber.next({
                type: 'heartbeat',
                data: JSON.stringify({ at: Date.now() }),
              });
              // Re-read membership so a removed member stops receiving events
              // within one heartbeat even if no removal event was emitted.
              allowed = await this.allowedChannelIds(organizationId, userId);
            } catch {
              // A transient read failure must not kill the stream.
            }
          }, HEARTBEAT_MS);
          heartbeat.unref?.();
        } catch (error) {
          if (!closed) {
            subscriber.next({
              type: 'error',
              data: JSON.stringify({
                message:
                  error instanceof Error
                    ? error.message
                    : 'Could not open the chat stream',
              }),
            });
            subscriber.complete();
          }
        }
      })();
    });
  }
}
