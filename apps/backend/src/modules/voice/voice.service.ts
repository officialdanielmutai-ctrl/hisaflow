import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/prisma.service';
import {
  ASSISTANT_FLAGS,
  FeatureFlagService,
} from '../assistant/policy/feature-flag.service';
import {
  GoogleCloudSttProvider,
  GroqWhisperSttProvider,
} from './stt-providers';
import { VoiceRateLimitService } from './voice-rate-limit.service';
import type { SttProvider, SttResult } from './voice.types';

export const MAX_VOICE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_VOICE_DURATION_MS = 30_000; // 30 seconds

/**
 * Inspect actual audio file magic bytes rather than trusting the MIME header.
 */
export function detectAudioContainer(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;

  // WebM / Matroska EBML header: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'audio/webm';
  }

  // MP4 / M4A / AAC: "ftyp" at offset 4
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'audio/mp4';
  }

  // Ogg / Opus: "OggS"
  if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'audio/ogg';
  }

  // WAV: "RIFF" ... "WAVE"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return 'audio/wav';
  }

  // MP3: ID3 tag or MPEG frame sync
  if (
    buffer.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }

  return null;
}

@Injectable()
export class VoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly config: ConfigService,
    private readonly rateLimiter: VoiceRateLimitService,
    private readonly groqProvider: GroqWhisperSttProvider,
    private readonly googleProvider: GoogleCloudSttProvider,
  ) {}

  private resolveProvider(): SttProvider | null {
    const preferred = (
      this.config.get<string>('STT_PROVIDER') ??
      process.env.STT_PROVIDER ??
      ''
    )
      .trim()
      .toLowerCase();

    if (preferred === 'google' && this.googleProvider.isConfigured()) {
      return this.googleProvider;
    }
    if (preferred === 'groq' && this.groqProvider.isConfigured()) {
      return this.groqProvider;
    }
    if (this.groqProvider.isConfigured()) return this.groqProvider;
    if (this.googleProvider.isConfigured()) return this.googleProvider;
    return null;
  }

  async getStatus(organizationId: string): Promise<{
    enabled: boolean;
    providerConfigured: boolean;
    provider: string | null;
  }> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    const enabled = org
      ? await this.flags.isEnabled(ASSISTANT_FLAGS.voice, {
          organizationId,
          businessType: org.businessType,
        })
      : false;
    const provider = this.resolveProvider();
    return {
      enabled,
      providerConfigured: Boolean(provider),
      provider: provider?.name ?? null,
    };
  }

  async transcribe(
    organizationId: string,
    userId: string,
    file: { buffer: Buffer; mimetype?: string; size?: number } | undefined,
    options: { languageHint?: string; durationMs?: number } = {},
  ): Promise<SttResult> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    if (!org) {
      throw new BadRequestException('Organization not found.');
    }

    await this.flags.assertEnabled(ASSISTANT_FLAGS.voice, {
      organizationId,
      businessType: org.businessType,
    });

    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Audio file is required.');
    }
    if (file.buffer.length > MAX_VOICE_BYTES) {
      throw new BadRequestException(
        'Audio file exceeds the 2 MB limit (max 30 seconds).',
      );
    }
    if (
      options.durationMs !== undefined &&
      options.durationMs > MAX_VOICE_DURATION_MS
    ) {
      throw new BadRequestException(
        'Audio recording exceeds the 30-second limit.',
      );
    }

    const detectedMime = detectAudioContainer(file.buffer);
    if (!detectedMime) {
      throw new BadRequestException(
        'Unsupported audio format. Please record WebM/Opus, MP4/AAC, Ogg, or WAV.',
      );
    }

    this.rateLimiter.assertWithinLimits(
      organizationId,
      userId,
      options.durationMs ?? 5_000,
    );

    const provider = this.resolveProvider();
    if (!provider) {
      throw new ServiceUnavailableException(
        'Voice transcription provider is not configured.',
      );
    }

    // Load org-scoped vocabulary hints (product names) to improve STT accuracy
    // on local Kenyan brand and item names. Never persisted or logged.
    const items = await this.prisma.db.inventoryItem.findMany({
      where: { organizationId, isActive: true },
      select: { name: true, product: { select: { name: true } } },
      take: 40,
    });
    const vocabularyHints = Array.from(
      new Set(
        items
          .flatMap((i) => [i.product?.name, i.name])
          .filter((v): v is string => Boolean(v && v !== 'Default')),
      ),
    );

    return provider.transcribe(file.buffer, {
      mimeType: detectedMime,
      languageHint: options.languageHint,
      vocabularyHints,
      durationMs: options.durationMs,
    });
  }
}
