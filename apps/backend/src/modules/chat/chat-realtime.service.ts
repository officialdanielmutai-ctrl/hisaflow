import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter } from 'events';
import { Client } from 'pg';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface ChatEventEnvelope {
  id: number;
  organizationId: string;
  channelId: string | null;
  type: string;
  /** Small JSON payload; clients fetch large objects by id. */
  payload: Record<string, unknown>;
  createdAt: string | Date;
}

const CHAT_EVENT_CHANNEL = 'chat_events';

/**
 * Realtime fan-out for team chat.
 *
 * Layer 0 decision: no Redis exists, but `pg` is already present. A publisher
 * emits in-process for streams on the same instance AND calls
 * `pg_notify('chat_events', …)`; every API instance holds one LISTEN client and
 * re-emits notifications locally. That keeps delivery correct when the backend
 * runs more than one instance without adding infrastructure.
 *
 * The durable event log (`ChatEvent`) is the source of truth for resume; this
 * class is best-effort low-latency delivery only.
 */
@Injectable()
export class ChatRealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChatRealtimeService.name);
  private readonly emitter = new EventEmitter();
  private listener: Client | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(private readonly prisma: PrismaService) {
    this.emitter.setMaxListeners(0);
  }

  onModuleInit(): void {
    void this.startListener();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const client = this.listener;
    this.listener = null;
    if (client) {
      await client.end().catch(() => undefined);
    }
  }

  /** Subscribe to every event delivered to this process. Returns an unsubscribe fn. */
  subscribe(handler: (event: ChatEventEnvelope) => void): () => void {
    this.emitter.on('chat.event', handler);
    return () => this.emitter.off('chat.event', handler);
  }

  /** Publish to local streams and (when available) to other API instances. */
  async publish(envelope: ChatEventEnvelope): Promise<void> {
    this.emitter.emit('chat.event', envelope);
    try {
      await this.prisma.db.$executeRawUnsafe(
        `SELECT pg_notify('${CHAT_EVENT_CHANNEL}', $1)`,
        JSON.stringify(envelope),
      );
    } catch (error) {
      this.logger.warn(
        `Chat realtime NOTIFY failed (in-process delivery only): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async startListener(): Promise<void> {
    if (this.destroyed) return;
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      this.logger.warn(
        'DATABASE_URL is not set; chat realtime uses in-process fan-out only.',
      );
      return;
    }

    if (this.listener) {
      const previous = this.listener;
      this.listener = null;
      await previous.end().catch(() => undefined);
    }

    try {
      const client = new Client({
        connectionString,
        connectionTimeoutMillis: 5000,
      });
      client.on('notification', (message) => {
        if (message.channel !== CHAT_EVENT_CHANNEL || !message.payload) return;
        try {
          this.emitter.emit('chat.event', JSON.parse(message.payload));
        } catch {
          this.logger.warn('Chat realtime notification was not valid JSON.');
        }
      });
      client.on('error', (error) => {
        this.logger.warn(
          `Chat realtime LISTEN error: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        this.scheduleReconnect();
      });
      client.on('end', () => {
        if (!this.destroyed) this.scheduleReconnect();
      });

      await client.connect();
      await client.query(`LISTEN ${CHAT_EVENT_CHANNEL}`);
      if (this.destroyed) {
        await client.end().catch(() => undefined);
        return;
      }
      this.listener = client;
    } catch (error) {
      this.logger.warn(
        `Chat realtime LISTEN failed (will retry): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.startListener();
    }, 3000);
    // Don't keep a test process or a shutting-down server alive for this timer.
    this.retryTimer.unref?.();
  }
}
