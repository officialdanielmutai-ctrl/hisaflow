/**
 * Deterministic label parsers (S1a).
 *
 * These pure functions post-process label text; they never guess a day when
 * only month and year are printed, and never truncate a strength or invent a
 * pack count. All dates are returned as YYYY-MM-DD (day known) or YYYY-MM.
 */

export type FieldConfidence = 'clear' | 'doubtful' | 'missing';

export interface ParsedTextValue {
  value: string | null;
  confidence: FieldConfidence;
}

export interface ParsedPack {
  packCount: number | null;
  packType: string | null;
  confidence: FieldConfidence;
}

const MONTH_WORDS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const MONTH_ABBREVIATIONS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function monthNumber(token: string): number | null {
  const key = token.toLowerCase().replace(/\.$/, '');
  if (key.length >= 3 && MONTH_ABBREVIATIONS[key]) {
    return MONTH_ABBREVIATIONS[key];
  }
  const index = MONTH_WORDS.indexOf(key);
  return index >= 0 ? index + 1 : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function expandYear(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (raw.length === 4) return n >= 1900 && n <= 2199 ? n : null;
  if (raw.length === 2) return n <= 69 ? 2000 + n : 1900 + n;
  return null;
}

function validCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

interface DateHit {
  start: number;
  end: number;
  value: string;
  hasDay: boolean;
}

/** All recognisable dates in `text`, day-first (KE/UK convention). */
function findDateHits(text: string): DateHit[] {
  const hits: DateHit[] = [];

  const add = (
    match: RegExpMatchArray,
    make: () => { value: string; hasDay: boolean } | null,
  ) => {
    const made = make();
    if (made) {
      hits.push({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        ...made,
      });
    }
  };

  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY and two-digit years.
  for (const m of text.matchAll(/\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/g)) {
    add(m, () => {
      const day = Number(m[1]);
      const month = Number(m[2]);
      const year = expandYear(m[3]);
      if (year === null || !validCalendarDate(year, month, day)) return null;
      return { value: `${year}-${pad2(month)}-${pad2(day)}`, hasDay: true };
    });
  }

  // YYYY-MM-DD
  for (const m of text.matchAll(/\b(19\d{2}|20\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})\b/g)) {
    add(m, () => {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (!validCalendarDate(year, month, day)) return null;
      return { value: `${year}-${pad2(month)}-${pad2(day)}`, hasDay: true };
    });
  }

  // DD Mon YYYY / DD-Mon-YYYY / DD Mon YY
  for (const m of text.matchAll(/\b(\d{1,2})[\s\-.]*([A-Za-z]{3,9})\.?[\s\-.,]*(\d{2,4})\b/g)) {
    add(m, () => {
      const month = monthNumber(m[2]);
      const year = expandYear(m[3]);
      const day = Number(m[1]);
      if (month === null || year === null || !validCalendarDate(year, month, day)) return null;
      return { value: `${year}-${pad2(month)}-${pad2(day)}`, hasDay: true };
    });
  }

  // Mon DD YYYY
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})[\s,]+(\d{2,4})\b/g)) {
    add(m, () => {
      const month = monthNumber(m[1]);
      const year = expandYear(m[3]);
      const day = Number(m[2]);
      if (month === null || year === null || !validCalendarDate(year, month, day)) return null;
      return { value: `${year}-${pad2(month)}-${pad2(day)}`, hasDay: true };
    });
  }

  // Mon YYYY / Mon-YY (month-year only — never invent a day)
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?[\s\-,/]*(\d{4}|\d{2})\b/g)) {
    add(m, () => {
      const month = monthNumber(m[1]);
      const year = expandYear(m[2]);
      if (month === null || year === null) return null;
      return { value: `${year}-${pad2(month)}`, hasDay: false };
    });
  }

  // MM/YYYY, MM-YYYY, MM.YYYY
  for (const m of text.matchAll(/(?<![\d/.])(\d{1,2})[/\-.](\d{4})\b/g)) {
    add(m, () => {
      const month = Number(m[1]);
      const year = Number(m[2]);
      if (month < 1 || month > 12 || year < 1900 || year > 2199) return null;
      return { value: `${year}-${pad2(month)}`, hasDay: false };
    });
  }

  // MM/YY (month-year only)
  for (const m of text.matchAll(/(?<![\d/.])(\d{1,2})[/\-.](\d{2})\b/g)) {
    add(m, () => {
      const month = Number(m[1]);
      const year = expandYear(m[2]);
      if (month < 1 || month > 12 || year === null) return null;
      return { value: `${year}-${pad2(month)}`, hasDay: false };
    });
  }

  // YYYY-MM (month-year only)
  for (const m of text.matchAll(/(?<![\d/.])(19\d{2}|20\d{2})[/\-.](\d{1,2})\b/g)) {
    add(m, () => {
      const year = Number(m[1]);
      const month = Number(m[2]);
      if (month < 1 || month > 12) return null;
      return { value: `${year}-${pad2(month)}`, hasDay: false };
    });
  }

  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept: DateHit[] = [];
  for (const hit of hits) {
    if (kept.some((k) => hit.start < k.end && hit.end > k.start)) continue;
    kept.push(hit);
  }
  return kept;
}

const EXPIRY_CONTEXT =
  /\b(?:exp(?:iry|ires?|iration)?|exp\.?\s*date|use\s+before|use\s+by|best\s+before|bb(?:e)?)\b/gi;
const MANUFACTURE_CONTEXT =
  /\b(?:mfg\.?\s*(?:date)?|manufactur(?:ed|ing|e\s+date|ed\s+on)?|mfd|dom|production\s+date|p\.?\s*date)\b/gi;

/**
 * Parse an expiry or manufacture date. A keyword next to the date gives
 * `clear`; a lone unlabelled date is only `doubtful`; month-year stays YYYY-MM.
 */
export function parseDateFromText(
  text: string,
  kind: 'expiry' | 'manufacture',
): ParsedTextValue {
  if (!text) return { value: null, confidence: 'missing' };
  const hits = findDateHits(text);
  if (hits.length === 0) return { value: null, confidence: 'missing' };

  const context = kind === 'expiry' ? EXPIRY_CONTEXT : MANUFACTURE_CONTEXT;
  const keywordRanges: Array<{ start: number; end: number }> = [];
  for (const match of text.matchAll(context)) {
    const start = match.index ?? 0;
    keywordRanges.push({ start, end: start + match[0].length });
  }

  // Prefer a date close AFTER its keyword (the usual “EXP 03/2027”); also
  // accept a date just before a keyword (“03/2027 EXP”).
  for (const range of keywordRanges) {
    // Prefer a date after the keyword (“EXP 03/2027”)? Even when another date
    // (“Mfg 01/2026 EXP 01/2028”) sits just before the same keyword, the
    // keyword owns the following date.
    let bestAfter: DateHit | null = null;
    let bestAfterDistance = Infinity;
    let bestBefore: DateHit | null = null;
    let bestBeforeDistance = Infinity;
    for (const hit of hits) {
      if (hit.start >= range.end) {
        const distance = hit.start - range.end;
        if (distance <= 24 && distance < bestAfterDistance) {
          bestAfter = hit;
          bestAfterDistance = distance;
        }
      } else if (hit.end <= range.start) {
        const distance = range.start - hit.end;
        if (distance <= 16 && distance < bestBeforeDistance) {
          bestBefore = hit;
          bestBeforeDistance = distance;
        }
      }
    }
    const best = bestAfter ?? bestBefore;
    if (best) return { value: best.value, confidence: 'clear' };
  }

  // No keyword: an expiry date printed bare is usable but doubtful. A bare
  // manufacture date is too easy to confuse with expiry, so it stays missing.
  if (kind === 'expiry' && keywordRanges.length === 0) {
    return { value: hits[0].value, confidence: 'doubtful' };
  }

  return { value: null, confidence: 'missing' };
}

const BATCH_CONTEXT =
  /\b(?:batch(?:\s*(?:no\.?|number|#))?|b\.?\s*no\.?|lot(?:\s*(?:no\.?|number))?|l\.?\s*no\.?)\b\s*[:\-.#]?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{1,24})/gi;

function looksLikeDate(code: string): boolean {
  return (
    /^\d{1,4}[/\-.]\d{1,4}(?:[/\-.]\d{1,4})?$/.test(code) ||
    /^(?:19|20)\d{2}$/.test(code)
  );
}

function looksLikeBarcode(code: string): boolean {
  return /^\d{8,}$/.test(code);
}

function looksLikeStrength(code: string): boolean {
  return /^\d+(?:\.\d+)?\s*(?:mg|mcg|ug|µg|g|kg|ml|l|%|iu|units?)$/i.test(code);
}

/** Batch/Lot parser — rejects codes that are clearly dates, strengths or barcodes. */
export function parseBatch(text: string): ParsedTextValue {
  if (!text) return { value: null, confidence: 'missing' };
  for (const match of text.matchAll(BATCH_CONTEXT)) {
    const code = (match[1] ?? '').trim().replace(/^[:\-.#]+|[.,;:]+$/g, '');
    if (code.length < 2) continue;
    if (looksLikeDate(code) || looksLikeBarcode(code) || looksLikeStrength(code)) continue;
    // A pure number with no letters needs at least 2 digits to be a batch code.
    if (/^\d+$/.test(code) && code.length < 2) continue;
    return { value: code, confidence: 'clear' };
  }
  return { value: null, confidence: 'missing' };
}

function canonicalUnit(raw: string): string | null {
  const unit = raw.toLowerCase().replace(/\.$/, '').trim();
  if (unit === 'gm' || unit === 'gms' || unit === 'gram' || unit === 'grams') return 'g';
  if (unit === 'mg' || unit === 'mgs') return 'mg';
  if (unit === 'mcg' || unit === 'ug' || unit === 'µg' || unit === 'μg') return 'mcg';
  if (unit === 'g' || unit === 'kg') return unit;
  if (unit === 'ml' || unit === 'millilitre' || unit === 'milliliter') return 'ml';
  if (unit === 'l' || unit === 'litre' || unit === 'liter') return 'l';
  if (unit === 'iu' || unit === 'units' || unit === 'unit') return 'iu';
  if (unit === '%') return '%';
  return null;
}

const UNIT_RE = 'mg|mcg|µg|μg|ug|kg|gm|gms|g|ml|mL|ML|l|L|%|IU|iu|units?';
const STRENGTH_CHUNK_RE = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*(${UNIT_RE})(?:\\s*\\/\\s*(\\d+(?:\\.\\d+)?)\\s*(ml|mL|ML|l|L|g|dose))?`,
  'gi',
);
const COMBINATION_RE = new RegExp(
  `(?:\\d+(?:\\.\\d+)?\\s*(?:${UNIT_RE})(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:ml|mL|ML|l|L|g|dose))?)(?:\\s*\\+\\s*\\d+(?:\\.\\d+)?\\s*(?:${UNIT_RE})(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:ml|mL|ML|l|L|g|dose))?)+`,
  'gi',
);

function canonicalStrength(chunk: string): string {
  return chunk.replace(/\s+/g, '').toLowerCase();
}

/** All canonical strengths in text, in order of appearance (e.g. 500mg, 125mg/5ml). */
export function extractStrengths(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const occupied: Array<{ start: number; end: number }> = [];
  const push = (value: string, start: number, end: number) => {
    if (!value) return;
    const canonical = canonicalStrength(value);
    if (!out.includes(canonical)) out.push(canonical);
    occupied.push({ start, end });
  };

  for (const match of text.matchAll(COMBINATION_RE)) {
    push(match[0], match.index ?? 0, (match.index ?? 0) + match[0].length);
  }
  for (const match of text.matchAll(STRENGTH_CHUNK_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (occupied.some((o) => start < o.end && end > o.start)) continue;
    const unit = canonicalUnit(match[2]);
    if (!unit) continue;
    const per = match[4] ? canonicalUnit(match[4]) : null;
    const value = match[3] && per
      ? `${Number(match[1])}${unit}/${Number(match[3])}${per}`
      : `${Number(match[1])}${unit}`;
    push(value, start, end);
  }
  return out;
}

/** Strength parser — returns the first printed strength canonicalised. */
export function parseStrength(text: string): ParsedTextValue {
  const values = extractStrengths(text);
  if (values.length === 0) return { value: null, confidence: 'missing' };
  return { value: values[0], confidence: values.length === 1 ? 'clear' : 'doubtful' };
}

/**
 * Pack count parser. Recognises “30 tablets”, “10’s”, “Pack of 30”, “100 ml”,
 * “pack x 100” and leaves the pack type alongside it.
 */
export function parsePack(text: string): ParsedPack {
  if (!text) return { packCount: null, packType: null, confidence: 'missing' };
  // “Pack of 30”, “Tin of 500s”, “Pack x 100”, “Box 10”.
  const container = text.match(
    /\b(pack|box|tin|carton|bottle|blister|strip|sachet|bag|vial|ampoule|tube|jar|can|bundle|bucket|drum|roll|packet|pkt|kit)\s*(?:of|x|×|\*)?\s*(\d+)/i,
  );
  if (container) {
    const count = Number(container[2]);
    if (count > 0) {
      return {
        packCount: count,
        packType: container[1].toLowerCase(),
        confidence: 'clear',
      };
    }
  }

  // “30 tablets”, “10 capsules”, “25 tests”.
  const dose = text.match(
    /\b(\d+)\s*(tablets?|capsules?|tabs?|caps?|pcs|pieces?|pairs?|pads?|wipes?|tests?|pessaries?|suppositories?)\b/i,
  );
  if (dose) {
    const count = Number(dose[1]);
    if (count > 0) {
      return { packCount: count, packType: dose[2].toLowerCase(), confidence: 'clear' };
    }
  }

  // “100 ml” / “60 ml bottle”.
  const volume = text.match(/\b(\d+)\s*(ml|millilitres?|milliliters?|litres?|liters?|l)\b/i);
  if (volume) {
    const count = Number(volume[1]);
    if (count > 0) {
      return { packCount: count, packType: volume[2].toLowerCase(), confidence: 'clear' };
    }
  }

  // “10's”, “100s”, “100s in blisters”.
  const bare = text.match(/\b(\d{1,4})\s*['’]?[sS]\b/);
  if (bare) {
    const count = Number(bare[1]);
    if (count > 0) return { packCount: count, packType: 'pack', confidence: 'clear' };
  }

  // “10 x 10” — first number is the count of smaller units.
  const multi = text.match(/\b(\d+)\s*[x×]\s*\d+\b/i);
  if (multi) {
    const count = Number(multi[1]);
    if (count > 0) return { packCount: count, packType: 'pack', confidence: 'clear' };
  }
  return { packCount: null, packType: null, confidence: 'missing' };
}
