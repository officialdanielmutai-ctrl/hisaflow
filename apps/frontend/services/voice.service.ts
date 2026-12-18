import { API_BASE_URL, apiGet } from '@/lib/api-client';

export interface VoiceStatus {
  enabled: boolean;
  providerConfigured: boolean;
  provider: string | null;
}

export interface VoiceTranscriptionResult {
  transcript: string;
  language: string;
  confidence: number | null;
  durationMs: number;
  provider: string;
}

export function getVoiceStatus(
  token: string,
  organizationId: string,
): Promise<VoiceStatus> {
  return apiGet<VoiceStatus>('/voice/status', token, organizationId);
}

export async function transcribeVoiceAudio(
  audio: Blob,
  token: string,
  organizationId: string,
  options: { languageHint?: string; durationMs?: number } = {},
): Promise<VoiceTranscriptionResult> {
  const form = new FormData();
  const ext = audio.type.includes('mp4')
    ? 'm4a'
    : audio.type.includes('ogg')
      ? 'ogg'
      : 'webm';
  form.append('audio', audio, `voice.${ext}`);
  if (options.languageHint) {
    form.append('languageHint', options.languageHint);
  }
  if (typeof options.durationMs === 'number') {
    form.append('durationMs', String(Math.round(options.durationMs)));
  }

  const response = await fetch(`${API_BASE_URL}/voice/transcribe`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-organization-id': organizationId,
    },
    body: form,
  });

  if (!response.ok) {
    let message = `Voice transcription failed (${response.status}).`;
    try {
      const body = (await response.json()) as { message?: string | string[] };
      if (Array.isArray(body.message)) message = body.message.join(', ');
      else if (typeof body.message === 'string') message = body.message;
    } catch {
      // ignore non-JSON errors
    }
    throw new Error(message);
  }

  return response.json() as Promise<VoiceTranscriptionResult>;
}
