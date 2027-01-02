import { Injectable } from '@nestjs/common';
import { KEMSA_CATALOGUE, type KemsaCatalogueEntry } from './data/kemsa-products';
import { extractStrengths, parsePack } from './label-parsers';

export interface LabelMatchQuery {
  text?: string | null;
  genericName?: string | null;
  brand?: string | null;
  strength?: string | null;
  form?: string | null;
  packCount?: number | null;
}

export interface LabelCandidate {
  referenceId: string;
  code: string;
  name: string;
  score: number;
  reasons: string[];
  strength: string | null;
  form: string | null;
  packCount: number | null;
}

export interface LabelWarning {
  code:
    | 'strengthMismatch'
    | 'barcodeLabelConflict'
    | 'productWithdrawn'
    | 'lowImageQuality';
  message: string;
}

export interface LabelMatchResult {
  candidates: LabelCandidate[];
  warnings: LabelWarning[];
}

const FORM_ALIASES: Array<[RegExp, string]> = [
  [/\btablets?\b|\btabs?\b/i, 'tablet'],
  [/\bcapsules?\b|\bcaps?\b/i, 'capsule'],
  [/\bsyrups?\b/i, 'syrup'],
  [/\bsuspensions?\b|\bsusp\b/i, 'suspension'],
  [/\binjections?\b|\binjectables?\b|\binj\b/i, 'injection'],
  [/\bcream\b/i, 'cream'],
  [/\bointments?\b|\boint\b/i, 'ointment'],
  [/\bdrops?\b/i, 'drops'],
  [/\bgels?\b/i, 'gel'],
  [/\blotions?\b/i, 'lotion'],
  [/\bpessar(?:y|ies)\b/i, 'pessary'],
  [/\bsuppositor(?:y|ies)\b/i, 'suppository'],
  [/\binhalers?\b/i, 'inhaler'],
  [/\bnebuli[sz]ers?\b|\bnebuliser\b|\bnebulizer\b/i, 'nebuliser'],
  [/\bpowders?\b/i, 'powder'],
  [/\bgranules?\b/i, 'granules'],
  [/\bsprays?\b/i, 'spray'],
  [/\bpatches?\b/i, 'patch'],
  [/\bmouthwash\b/i, 'mouthwash'],
  [/\bshampoos?\b/i, 'shampoo'],
  [/\bemulsions?\b/i, 'emulsion'],
  [/\bvials?\b/i, 'vial'],
  [/\bampoules?\b|\bamps?\b/i, 'ampoule'],
  [/\bsachets?\b/i, 'sachet'],
];

export function detectForm(text?: string | null): string | null {
  if (!text) return null;
  for (const [re, form] of FORM_ALIASES) {
    if (re.test(text)) return form;
  }
  return null;
}

function canonicalForm(input?: string | null): string | null {
  if (!input) return null;
  const text = String(input).trim().toLowerCase();
  for (const [re, form] of FORM_ALIASES) if (re.test(text)) return form;
  if (['tablet', 'capsule', 'injection', 'solution', 'cream', 'ointment', 'gel', 'drops', 'syrup', 'suspension', 'powder'].includes(text)) {
    return text;
  }
  return text || null;
}

const STOP_WORDS = new Set([
  'tablet', 'tablets', 'tab', 'tabs', 'capsule', 'capsules', 'cap', 'caps',
  'syrup', 'syrups', 'suspension', 'suspensions', 'susp', 'injection', 'injections',
  'inj', 'cream', 'ointment', 'drops', 'gel', 'lotion', 'pessary', 'pessaries',
  'suppository', 'suppositories', 'inhaler', 'inhalers', 'nebuliser', 'nebulizer',
  'powder', 'powders', 'granules', 'spray', 'patch', 'patches', 'mouthwash',
  'shampoo', 'emulsion', 'vial', 'vials', 'ampoule', 'ampoules', 'amp', 'amps',
  'sachet', 'sachets', 'pack', 'packs', 'packet', 'box', 'boxes', 'tin', 'tins',
  'bottle', 'bottles', 'blister', 'blisters', 'strip', 'strips', 'tube', 'tubes',
  'jar', 'jars', 'can', 'cans', 'bundle', 'bucket', 'drum', 'roll', 'kit', 'kits',
  'pieces', 'piece', 'pcs', 'each', 'every', 'unit', 'units', 'with', 'without',
  'and', 'for', 'the', 'from', 'per', 'into', 'this', 'that', 'one', 'two',
  'sterile', 'sterilised', 'sterilized', 'grade', 'quality', 'oral', 'topical',
  'disposable', 'single', 'use', 'uses', 'size', 'sizes', 'packing', 'each',
]);

function ingredientTokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[µμ]/g, 'u')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|g|kg|ml|l|%|iu|units?)(?:\s*\/\s*\d+(?:[.,]\d+)?\s*(?:ml|l|g|dose))?/g, ' ')
    .replace(/[^a-z\s]/g, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
  return [...new Set(tokens)];
}

function ingredientScore(queryTokens: string[], candidateText: string): { score: number; matched: string[] } {
  if (queryTokens.length === 0) return { score: 0, matched: [] };
  const candidateTokens = new Set(ingredientTokens(candidateText));
  const candidateJoined = candidateText.toLowerCase().replace(/[^a-z0-9]/g, '');
  const matched: string[] = [];
  let credit = 0;
  for (const token of queryTokens) {
    if (candidateTokens.has(token)) {
      credit += 1;
      matched.push(token);
      continue;
    }
    // Prefix / spelling variants: “amoxycillin” ↔ “amoxicillin”, “paracétamol”.
    const close = [...candidateTokens].some((cand) => {
      if (cand.length < 4) return false;
      return cand.startsWith(token.slice(0, Math.max(4, token.length - 2))) || token.startsWith(cand.slice(0, Math.max(4, cand.length - 2)));
    });
    if (close) {
      credit += 0.7;
      matched.push(token);
      continue;
    }
    const compact = token.replace(/[^a-z0-9]/g, '');
    if (compact.length >= 5 && candidateJoined.includes(compact)) {
      credit += 0.8;
      matched.push(token);
    }
  }
  return { score: Math.min(1, credit / queryTokens.length), matched };
}

/** Strength agreement: all label strengths appear in the candidate or vice versa.
 * KEMSA names often carry a pack volume (e.g. “100Mg/5Ml 60Ml”), so a strict
 * set-equality would wrongly fail an otherwise exact strength match. */
function strengthsAgree(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return a.every((v) => b.includes(v)) || b.every((v) => a.includes(v));
}

interface IndexedEntry extends KemsaCatalogueEntry {
  strengths: string[];
  form: string | null;
  packCount: number | null;
}

let indexed: IndexedEntry[] | null = null;
function catalogueIndex(): IndexedEntry[] {
  if (indexed) return indexed;
  indexed = KEMSA_CATALOGUE.map((entry) => ({
    ...entry,
    strengths: extractStrengths(entry.name),
    form: detectForm(entry.name),
    packCount: parsePack(entry.name).packCount,
  }));
  return indexed;
}

/** Approximate corpus size for diagnostics/tests. */
export function kemsaCatalogueSize(): number {
  return KEMSA_CATALOGUE.length;
}

/**
 * S2 catalogue matching. Pure, deterministic and fast: scores KEMSA product
 * names on ingredient (40), strength (25), form (15), brand (15) and pack (5).
 * Never swaps a strength: a disagreement is returned as a warning.
 */
@Injectable()
export class LabelMatchService {
  match(query: LabelMatchQuery, limit = 3): LabelMatchResult {
    const queryText = [query.genericName, query.text].filter(Boolean).join(' ').trim();
    const queryTokens = ingredientTokens(queryText);
    if (queryTokens.length === 0) return { candidates: [], warnings: [] };

    const queryStrengths = extractStrengths(
      [query.strength, query.genericName, query.text].filter(Boolean).join(' '),
    );
    const queryForm = canonicalForm(query.form) ?? detectForm(queryText);
    const queryPack = query.packCount ?? parsePack(query.text ?? '').packCount;
    const brand = query.brand?.trim().toLowerCase() ?? '';

    const scored: Array<LabelCandidate & { _ingredient: number; _strengths: string[] }> = [];
    for (const entry of catalogueIndex()) {
      const ingredient = ingredientScore(queryTokens, entry.name);
      if (ingredient.score <= 0) continue;

      const scoreParts: string[] = [];
      if (ingredient.score >= 0.5) scoreParts.push('ingredient');

      let strengthScore = 0.5;
      if (queryStrengths.length > 0 && entry.strengths.length > 0) {
        strengthScore = strengthsAgree(queryStrengths, entry.strengths) ? 1 : 0;
        if (strengthScore === 1) scoreParts.push('strength');
      }

      let formScore = 0.5;
      if (queryForm && entry.form) {
        formScore = queryForm === entry.form ? 1 : 0;
        if (formScore === 1) scoreParts.push('form');
      }

      let brandScore = 0.5;
      if (brand) {
        brandScore = entry.name.toLowerCase().includes(brand) ? 1 : 0.2;
        if (brandScore === 1) scoreParts.push('brand');
      }

      let packScore = 0.5;
      if (queryPack !== null && entry.packCount !== null) {
        packScore = queryPack === entry.packCount ? 1 : 0;
        if (packScore === 1) scoreParts.push('pack');
      }

      const total =
        ingredient.score * 40 +
        strengthScore * 25 +
        formScore * 15 +
        brandScore * 15 +
        packScore * 5;
      if (total < 20) continue;

      scored.push({
        referenceId: entry.id,
        code: entry.code,
        name: entry.name,
        score: Math.round(total),
        reasons: scoreParts,
        strength: entry.strengths[0] ?? null,
        form: entry.form,
        packCount: entry.packCount,
        _ingredient: ingredient.score,
        _strengths: entry.strengths,
      });
    }

    scored.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
    const top = scored.slice(0, limit);
    const warnings: LabelWarning[] = [];
    if (top[0] && queryStrengths.length > 0 && top[0]._strengths.length > 0) {
      if (!strengthsAgree(queryStrengths, top[0]._strengths)) {
        warnings.push({
          code: 'strengthMismatch',
          message: `Label strength ${queryStrengths.join(' + ')} does not match the catalogue entry ${top[0]._strengths.join(' + ')}.`,
        });
      }
    }

    return {
      candidates: top.map(({ _ingredient, _strengths, ...candidate }) => candidate),
      warnings,
    };
  }
}
