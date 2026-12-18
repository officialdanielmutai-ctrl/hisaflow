import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/prisma.service';
import { FeatureFlagService } from '../assistant/policy/feature-flag.service';
import {
  GoogleCloudSttProvider,
  GroqWhisperSttProvider,
} from './stt-providers';
import { VoiceRateLimitService } from './voice-rate-limit.service';
import { VoiceService, detectAudioContainer } from './voice.service';

const WEBM_HEADER = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81,
]);
const MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
]);

function build(opts: {
  flagEnabled?: boolean;
  groqConfigured?: boolean;
} = {}) {
  const prisma = {
    db: {
      organization: {
        findUnique: jest.fn(async () => ({ businessType: 'DUKA' })),
      },
      inventoryItem: {
        findMany: jest.fn(async () => [
          { name: 'Default', product: { name: 'White Sugar 1kg' } },
        ]),
      },
    },
  } as unknown as PrismaService;

  const flags = {
    isEnabled: jest.fn(async () => opts.flagEnabled ?? true),
    assertEnabled: jest.fn(async () => {
      if (opts.flagEnabled === false) {
        throw new ForbiddenException('assistant.voice disabled');
      }
    }),
  } as unknown as FeatureFlagService;

  const groqProvider = {
    name: 'groq-whisper',
    isConfigured: jest.fn(() => opts.groqConfigured ?? true),
    transcribe: jest.fn(async () => ({
      transcript: 'Sell 2 sugar',
      language: 'en',
      confidence: null,
      durationMs: 1200,
      provider: 'groq-whisper',
    })),
  } as unknown as GroqWhisperSttProvider;

  const googleProvider = {
    name: 'google-stt',
    isConfigured: jest.fn(() => false),
    transcribe: jest.fn(),
  } as unknown as GoogleCloudSttProvider;

  const config = {
    get: jest.fn(() => undefined),
  } as unknown as ConfigService;

  const rateLimiter = new VoiceRateLimitService();
  const service = new VoiceService(
    prisma,
    flags,
    config,
    rateLimiter,
    groqProvider,
    googleProvider,
  );
  return { service, groqProvider };
}

describe('VoiceService', () => {
  it('detects WebM and MP4 containers by magic bytes and rejects non-audio payloads', () => {
    expect(detectAudioContainer(WEBM_HEADER)).toBe('audio/webm');
    expect(detectAudioContainer(MP4_HEADER)).toBe('audio/mp4');
    expect(detectAudioContainer(Buffer.from('not-an-audio-file'))).toBeNull();
  });

  it('denies transcription when assistant.voice flag is disabled', async () => {
    const { service } = build({ flagEnabled: false });

    await expect(
      service.transcribe('org_1', 'user_1', {
        buffer: WEBM_HEADER,
        mimetype: 'audio/webm',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects oversized files (> 2MB) and > 30s recordings', async () => {
    const { service } = build();
    const oversized = Buffer.concat([
      WEBM_HEADER,
      Buffer.alloc(2 * 1024 * 1024),
    ]);

    await expect(
      service.transcribe('org_1', 'user_1', { buffer: oversized }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.transcribe(
        'org_1',
        'user_1',
        { buffer: WEBM_HEADER },
        { durationMs: 31_000 },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects invalid audio content even if declared mimeType is audio/webm', async () => {
    const { service } = build();

    await expect(
      service.transcribe('org_1', 'user_1', {
        buffer: Buffer.from('plain text masquerading as audio'),
        mimetype: 'audio/webm',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces per-user rate limit and returns transcript with vocabulary hints when valid', async () => {
    const { service, groqProvider } = build();

    const result = await service.transcribe('org_1', 'user_1', {
      buffer: WEBM_HEADER,
    });
    expect(result.transcript).toBe('Sell 2 sugar');
    expect(groqProvider.transcribe).toHaveBeenCalledWith(
      WEBM_HEADER,
      expect.objectContaining({
        mimeType: 'audio/webm',
        vocabularyHints: ['White Sugar 1kg'],
      }),
    );

    // Exhaust 20/10m user quota
    for (let i = 1; i < 20; i++) {
      await service.transcribe('org_1', 'user_1', { buffer: WEBM_HEADER });
    }
    await expect(
      service.transcribe('org_1', 'user_1', { buffer: WEBM_HEADER }),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('throws ServiceUnavailableException when no STT provider key is configured', async () => {
    const { service } = build({ groqConfigured: false });

    await expect(
      service.transcribe('org_1', 'user_1', { buffer: WEBM_HEADER }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
