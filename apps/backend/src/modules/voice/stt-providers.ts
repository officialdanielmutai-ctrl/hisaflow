import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  SttProvider,
  SttRequestOptions,
  SttResult,
} from './voice.types';

const STT_TIMEOUT_MS = 15_000;

@Injectable()
export class GroqWhisperSttProvider implements SttProvider {
  readonly name = 'groq-whisper';

  constructor(private readonly config: ConfigService) {}

  private getApiKey(): string | undefined {
    return (
      this.config.get<string>('GROQ_API_KEY') ?? process.env.GROQ_API_KEY
    );
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  async transcribe(
    audio: Buffer,
    options: SttRequestOptions,
  ): Promise<SttResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Groq STT provider is not configured.',
      );
    }

    const started = Date.now();
    const ext = options.mimeType.includes('mp4')
      ? 'm4a'
      : options.mimeType.includes('ogg')
        ? 'ogg'
        : options.mimeType.includes('wav')
          ? 'wav'
          : 'webm';

    const form = new FormData();
    const blob = new Blob([new Uint8Array(audio)], {
      type: options.mimeType || 'audio/webm',
    });
    form.append('file', blob, `voice.${ext}`);
    form.append('model', 'whisper-large-v3-turbo');
    form.append('response_format', 'verbose_json');
    if (options.languageHint) {
      form.append('language', options.languageHint);
    }
    if (options.vocabularyHints && options.vocabularyHints.length > 0) {
      form.append(
        'prompt',
        `HisaFlow inventory/business terms: ${options.vocabularyHints.slice(0, 40).join(', ')}`,
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS);
    try {
      const res = await fetch(
        'https://api.groq.com/openai/v1/audio/transcriptions',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        throw new ServiceUnavailableException(
          `Voice transcription failed (${res.status}).`,
        );
      }
      const data = (await res.json()) as {
        text?: string;
        language?: string;
        duration?: number;
      };
      return {
        transcript: (data.text ?? '').trim(),
        language: data.language ?? options.languageHint ?? 'unknown',
        confidence: null,
        durationMs:
          options.durationMs ??
          (typeof data.duration === 'number'
            ? Math.round(data.duration * 1000)
            : Date.now() - started),
        provider: this.name,
      };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        'Voice transcription timed out or could not reach the STT provider.',
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

@Injectable()
export class GoogleCloudSttProvider implements SttProvider {
  readonly name = 'google-stt';

  constructor(private readonly config: ConfigService) {}

  private getApiKey(): string | undefined {
    return (
      this.config.get<string>('GOOGLE_CLOUD_STT_API_KEY') ??
      process.env.GOOGLE_CLOUD_STT_API_KEY ??
      this.config.get<string>('CLOUD_VISION_API_KEY') ??
      process.env.CLOUD_VISION_API_KEY
    );
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  async transcribe(
    audio: Buffer,
    options: SttRequestOptions,
  ): Promise<SttResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Google Cloud STT provider is not configured.',
      );
    }

    const started = Date.now();
    const encoding = options.mimeType.includes('ogg')
      ? 'OGG_OPUS'
      : options.mimeType.includes('wav')
        ? 'LINEAR16'
        : 'WEBM_OPUS';

    const languageCode =
      options.languageHint === 'sw'
        ? 'sw-KE'
        : options.languageHint === 'en'
          ? 'en-KE'
          : 'en-KE';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS);
    try {
      const res = await fetch(
        `https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            config: {
              encoding,
              languageCode,
              alternativeLanguageCodes: ['sw-KE', 'en-KE'],
              enableAutomaticPunctuation: true,
              speechContexts:
                options.vocabularyHints && options.vocabularyHints.length > 0
                  ? [{ phrases: options.vocabularyHints.slice(0, 50) }]
                  : undefined,
            },
            audio: { content: audio.toString('base64') },
          }),
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        throw new ServiceUnavailableException(
          `Google STT failed (${res.status}).`,
        );
      }
      const data = (await res.json()) as {
        results?: Array<{
          alternatives?: Array<{ transcript?: string; confidence?: number }>;
          languageCode?: string;
        }>;
      };
      const first = data.results?.[0]?.alternatives?.[0];
      const transcript = (data.results ?? [])
        .map((r) => r.alternatives?.[0]?.transcript ?? '')
        .join(' ')
        .trim();
      return {
        transcript,
        language: data.results?.[0]?.languageCode ?? languageCode,
        confidence:
          typeof first?.confidence === 'number' ? first.confidence : null,
        durationMs: options.durationMs ?? Date.now() - started,
        provider: this.name,
      };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        'Google STT timed out or could not be reached.',
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
