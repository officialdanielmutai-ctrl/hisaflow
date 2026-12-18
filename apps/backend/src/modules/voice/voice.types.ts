export interface SttRequestOptions {
  mimeType: string;
  languageHint?: string;
  vocabularyHints?: string[];
  durationMs?: number;
}

export interface SttResult {
  transcript: string;
  language: string;
  confidence: number | null;
  durationMs: number;
  provider: string;
}

export interface SttProvider {
  readonly name: string;
  isConfigured(): boolean;
  transcribe(audio: Buffer, options: SttRequestOptions): Promise<SttResult>;
}
