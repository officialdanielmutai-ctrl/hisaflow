import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import {
  parseBatch,
  parseDateFromText,
  parsePack,
  parseStrength,
} from './label-parsers';
import {
  LabelMatchService,
  type LabelCandidate,
  type LabelWarning,
} from './label-match.service';

export type ScanConfidence = 'clear' | 'doubtful' | 'missing';
export type ScanSource = 'label' | 'barcode' | 'catalogue' | 'suggested';

export interface ScanField {
  value: string | null;
  confidence: ScanConfidence;
  source: ScanSource;
}

export const LABEL_SCAN_FIELDS = [
  'brand',
  'genericName',
  'strength',
  'form',
  'packCount',
  'packType',
  'manufacturer',
  'batch',
  'manufactureDate',
  'expiryDate',
  'registrationNumber',
] as const;

export type LabelScanFieldKey = (typeof LABEL_SCAN_FIELDS)[number];

export interface LabelScanResult {
  fields: Record<LabelScanFieldKey, ScanField>;
  barcode: { code: string; checksumValid: boolean } | null;
  candidates: LabelCandidate[];
  warnings: LabelWarning[];
  timings: { visionMs: number; parseMs: number; matchMs: number; totalMs: number };
}

const LABEL_SCAN_PROMPT = `You read a product label photo for a pharmacy stock item. Return JSON only — no commentary.

Transcribe each field exactly as printed. Never invent values: when a field is not visible, return an empty string for it.
- brand: the brand or trade name printed on the pack
- genericName: the generic / INN ingredient name (e.g. Paracetamol, Amoxicillin + Clavulanic Acid)
- strength: exactly as printed (e.g. 500mg, 125mg/5ml, 250mg+62.5mg)
- form: dosage form (tablets, capsules, syrup, suspension, injection, cream, etc.)
- packCount: just the number printed for the pack (e.g. 30)
- packType: what that count refers to (e.g. tablets, capsules, ml)
- manufacturer: manufacturer / marketing company name
- batch: batch / lot number exactly as printed
- manufactureDate: as printed
- expiryDate: as printed
- registrationNumber: registration / approval number if printed
- rawText: all readable label text, line breaks preserved

Do not use outside knowledge for batch or dates. Do not decide dates or strengths from guesses; they will be verified separately.`;

const VISION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rawText: { type: 'string' },
    brand: { type: 'string' },
    genericName: { type: 'string' },
    strength: { type: 'string' },
    form: { type: 'string' },
    packCount: { type: 'string' },
    packType: { type: 'string' },
    manufacturer: { type: 'string' },
    batch: { type: 'string' },
    manufactureDate: { type: 'string' },
    expiryDate: { type: 'string' },
    registrationNumber: { type: 'string' },
  },
  required: [
    'rawText',
    'brand',
    'genericName',
    'strength',
    'form',
    'packCount',
    'packType',
    'manufacturer',
    'batch',
    'manufactureDate',
    'expiryDate',
    'registrationNumber',
  ],
} as const;

const MISSING_TOKENS = new Set([
  '',
  '-',
  '—',
  'n/a',
  'na',
  'none',
  'null',
  'unknown',
  'not visible',
  'not visible.',
]);

function cleanValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (MISSING_TOKENS.has(v.toLowerCase())) return null;
  return v;
}

function missingField(): ScanField {
  return { value: null, confidence: 'missing', source: 'label' };
}

function fromModel(value: unknown, confidence: ScanConfidence = 'clear'): ScanField {
  const v = cleanValue(value);
  if (!v) return missingField();
  return { value: v, confidence, source: 'label' };
}

/** GTIN checksum: valid for 8/12/13/14-digit codes, false otherwise. */
export function isValidGtin(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits !== raw.trim() || ![8, 12, 13, 14].includes(digits.length)) return false;
  let sum = 0;
  const reversed = digits.split('').reverse().map(Number);
  for (let i = 1; i < reversed.length; i += 1) {
    sum += reversed[i] * (i % 2 === 1 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === reversed[0];
}

function parseJsonContent(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : trimmed;
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    return {};
  }
}

@Injectable()
export class LabelScanService {
  constructor(
    private readonly config: ConfigService,
    private readonly matcher: LabelMatchService,
  ) {}

  async scan(
    imageBuffer: Buffer,
    mimeType: string = 'image/jpeg',
    barcodes: string[] = [],
  ): Promise<LabelScanResult> {
    const totalStart = Date.now();
    const baseUrl = this.config.get<string>('litellm.baseUrl');
    const apiKey = this.config.get<string>('litellm.masterKey');
    if (!baseUrl || !apiKey) {
      throw new ServiceUnavailableException('AI gateway is not configured.');
    }
    const openai = new OpenAI({ baseURL: baseUrl, apiKey, timeout: 45_000, maxRetries: 0 });
    const dataUrl = `data:${mimeType};base64,${imageBuffer.toString('base64')}`;

    let content: string;
    const visionStart = Date.now();
    try {
      const response = await openai.chat.completions.create({
        model: 'hisaflow-vision',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: LABEL_SCAN_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'label_scan',
            strict: true,
            schema: VISION_JSON_SCHEMA as unknown as Record<string, unknown>,
          },
        },
        temperature: 0.1,
        max_tokens: 1200,
      });
      content = response.choices?.[0]?.message?.content ?? '';
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Label vision call failed';
      // Never log image bytes.
      console.error('Label scan vision error:', message);
      throw new ServiceUnavailableException('The upgraded label scan could not read the photo.');
    }
    const visionMs = Date.now() - visionStart;
    const raw = parseJsonContent(content);
    const rawText = typeof raw.rawText === 'string' ? raw.rawText : '';
    if (Object.keys(raw).length === 0) {
      throw new ServiceUnavailableException('The upgraded label scan returned no usable output.');
    }

    const parseStart = Date.now();
    const expiry = parseDateFromText(rawText, 'expiry');
    const manufacture = parseDateFromText(rawText, 'manufacture');
    const batch = parseBatch(rawText);
    const strength = parseStrength(rawText);
    const pack = parsePack(rawText);

    const fields: Record<LabelScanFieldKey, ScanField> = {
      brand: fromModel(raw.brand),
      genericName: fromModel(raw.genericName),
      strength:
        strength.value !== null
          ? { value: strength.value, confidence: strength.confidence, source: 'label' }
          : fromModel(raw.strength, 'doubtful'),
      form: fromModel(raw.form),
      packCount:
        pack.packCount !== null
          ? { value: String(pack.packCount), confidence: pack.confidence, source: 'label' }
          : fromModel(raw.packCount, 'doubtful'),
      packType:
        pack.packType !== null
          ? { value: pack.packType, confidence: 'clear', source: 'label' }
          : fromModel(raw.packType),
      manufacturer: fromModel(raw.manufacturer),
      batch:
        batch.value !== null
          ? { value: batch.value, confidence: batch.confidence, source: 'label' }
          : fromModel(raw.batch, 'doubtful'),
      manufactureDate:
        manufacture.value !== null
          ? { value: manufacture.value, confidence: manufacture.confidence, source: 'label' }
          : fromModel(raw.manufactureDate, 'doubtful'),
      expiryDate:
        expiry.value !== null
          ? { value: expiry.value, confidence: expiry.confidence, source: 'label' }
          : fromModel(raw.expiryDate, 'doubtful'),
      registrationNumber: fromModel(raw.registrationNumber),
    };
    if (LABEL_SCAN_FIELDS.every((key) => fields[key].value === null)) {
      throw new ServiceUnavailableException('The upgraded label scan found no fields.');
    }
    const parseMs = Date.now() - parseStart;

    const matchStart = Date.now();
    const match = this.matcher.match({
      text:
        [fields.genericName.value, fields.brand.value, fields.strength.value, fields.form.value]
          .filter(Boolean)
          .join(' ') || rawText,
      genericName: fields.genericName.value,
      brand: fields.brand.value,
      strength: fields.strength.value,
      form: fields.form.value,
      packCount: fields.packCount.value ? Number(fields.packCount.value) : null,
    });
    const matchMs = Date.now() - matchStart;

    const code = barcodes.map((b) => b.trim()).find(Boolean) ?? null;
    return {
      fields,
      barcode: code ? { code, checksumValid: isValidGtin(code) } : null,
      candidates: match.candidates,
      warnings: match.warnings,
      timings: {
        visionMs,
        parseMs,
        matchMs,
        totalMs: Date.now() - totalStart,
      },
    };
  }
}
