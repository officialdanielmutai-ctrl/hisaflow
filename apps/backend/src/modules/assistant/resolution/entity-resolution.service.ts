import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { inventoryDisplayName } from '../../inventory/inventory-display-name';

export interface ResolvedItem {
  id: string;
  name: string;
  unit: string;
  quantity: number;
  sellingPrice?: number;
  costPrice?: number;
  score: number;
}

export interface ResolutionResult {
  bestMatch: ResolvedItem | null;
  candidates: ResolvedItem[];
  confidence: 'high' | 'medium' | 'low';
}

/** Common English / Swahili / Sheng synonyms for Kenyan retail & commerce. */
const SYNONYMS: Record<string, string[]> = {
  unga: ['maize flour', 'flour', 'wheat flour', 'sembe', 'posho', 'corn flour'],
  sembe: ['maize flour', 'unga', 'posho'],
  posho: ['maize flour', 'unga'],
  sukari: ['sugar', 'shukari'],
  shukari: ['sugar'],
  maziwa: ['milk', 'fresh milk', 'lala', 'mala'],
  lala: ['milk', 'maziwa lala'],
  mala: ['milk', 'maziwa mala'],
  mkate: ['bread', 'loaf'],
  bread: ['mkate'],
  mafuta: ['cooking oil', 'oil', 'salad', 'salit'],
  salit: ['cooking oil', 'oil', 'mafuta'],
  sabuni: ['soap', 'detergent', 'bar soap', 'omo'],
  omo: ['detergent', 'soap', 'sabuni'],
  chumvi: ['salt'],
  salt: ['chumvi'],
  mayai: ['eggs', 'egg'],
  eggs: ['mayai', 'egg'],
  egg: ['mayai', 'eggs'],
  mchele: ['rice'],
  rice: ['mchele'],
  sigara: ['cigarette', 'cigarettes', 'smokes'],
  panadol: ['paracetamol', 'painkiller', 'pain relief'],
  paracetamol: ['panadol', 'painkiller'],
  'mara moja': ['paracetamol', 'painkiller', 'panadol'],
  pampers: ['diapers', 'baby diapers'],
  diapers: ['pampers'],
  dawa: ['medicine', 'drugs'],
  stima: ['electricity', 'tokens', 'kplc'],
  kredo: ['airtime', 'credit', 'scratch card'],
  airtime: ['kredo', 'credit', 'scratch card'],
  chai: ['tea', 'tea leaves'],
  tea: ['chai'],
  kahawa: ['coffee'],
  coffee: ['kahawa'],
  nyama: ['meat', 'beef'],
  meat: ['nyama', 'beef'],
  beef: ['nyama'],
  kuku: ['chicken'],
  chicken: ['kuku'],
  samaki: ['fish'],
  fish: ['samaki'],
  sugar: ['sukari', 'shukari', 'shuger'],
  shuger: ['sugar', 'sukari'],
  flour: ['unga'],
  'maize flour': ['unga', 'sembe', 'posho'],
  milk: ['maziwa'],
};

/**
 * Mutually exclusive qualifier attributes within the same product category.
 * If query contains one qualifier and a candidate contains a different one,
 * that candidate represents a different product variant and receives a severe penalty.
 */
const CONFLICTING_ATTRIBUTES: string[][] = [
  // Colors / Sugar / Flour types
  ['white', 'brown', 'red', 'green', 'black', 'yellow', 'blue'],
  // Formulations & Modifiers
  ['extra', 'regular', 'plus', 'cold', 'flu', 'junior', 'baby', 'adult', 'forte'],
  // Dairy & Liquid variants
  ['fresh', 'lala', 'mala', 'powder', 'powdered', 'skimmed', 'whole', 'condensed'],
  // Grains / Flours
  ['maize', 'wheat', 'cassava', 'millet', 'sorghum', 'atta'],
  // Medicine forms
  ['syrup', 'tablet', 'tablets', 'capsule', 'capsules', 'injection', 'cream', 'ointment', 'drops', 'lozenge'],
  // Restaurant proteins/sides
  ['beef', 'chicken', 'fish', 'sukuma', 'cabbage', 'beans', 'ndengu'],
  // Primary food staples
  ['ugali', 'rice', 'chips', 'chapati'],
];

/** Common package/unit suffixes to strip when normalising product query. */
const UNIT_REGEX = /\b(\d+(?:\.\d+)?\s*(?:kg|g|l|ml|litre|litres|liter|liters|pkt|pkts|packet|packets|bag|bags|pcs|piece|pieces|sachet|sachets|dozen|box|boxes|tin|tins|bottle|bottles|roll|rolls|loaf|loaves))\b/gi;

/** Stop words that don't differentiate inventory items when multi-word. */
const STOP_WORDS = new Set(['of', 'for', 'the', 'a', 'an', 'in', 'to', 'and', 'with', 'wa', 'ya', 'za']);

/** Extracts normalized size/measure tokens (e.g. "500ml", "1l", "2kg"). */
function extractMeasureTokens(input: string): string[] {
  const matches = input.toLowerCase().match(/\b\d+(?:\.\d+)?\s*(?:kg|g|l|ml|mg|litre|litres|liter|liters)\b/gi);
  if (!matches) return [];
  return matches.map((m) =>
    m
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/(?:litres?|liters?)$/, 'l'),
  );
}

/** Extracts normalized packaging unit words (e.g. "tin", "packet", "bottle"). */
function extractPackagingUnits(input: string): string[] {
  const matches = input
    .toLowerCase()
    .match(/\b(?:pkt|pkts|packet|packets|bag|bags|pcs|piece|pieces|sachet|sachets|dozen|box|boxes|tin|tins|bottle|bottles|roll|rolls|loaf|loaves)\b/gi);
  if (!matches) return [];
  return matches.map((u) => normalizePackUnit(u));
}

function normalizePackUnit(unit: string): string {
  const u = unit.toLowerCase().trim();
  if (u === 'pkt' || u === 'pkts' || u === 'packets') return 'packet';
  if (u === 'boxes') return 'box';
  if (u === 'loaves') return 'loaf';
  if (u === 'pcs' || u === 'pieces') return 'piece';
  return u.endsWith('s') && u.length > 3 ? u.slice(0, -1) : u;
}

function cleanString(input: string): string {
  return input
    .toLowerCase()
    .replace(UNIT_REGEX, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts meaningful tokens, filtering stop words unless all tokens are stop words. */
function getMeaningfulTokens(cleaned: string): string[] {
  const raw = cleaned.split(' ').filter(Boolean);
  if (raw.length <= 1) return raw;
  const filtered = raw.filter((w) => !STOP_WORDS.has(w));
  return filtered.length > 0 ? filtered : raw;
}

/** Checks whether two token sets have a conflicting qualifier. */
function hasConflictingAttribute(queryTokens: string[], targetTokens: string[]): boolean {
  for (const group of CONFLICTING_ATTRIBUTES) {
    const qMatches = queryTokens.filter((t) => group.includes(t));
    const tMatches = targetTokens.filter((t) => group.includes(t));
    if (qMatches.length > 0 && tMatches.length > 0) {
      // If target has an attribute from this group that is NOT in query's matched attributes
      const hasConflict = tMatches.some((tm) => !qMatches.includes(tm));
      if (hasConflict) return true;
    }
  }
  return false;
}

/** Simple Levenshtein distance for fuzzy typo matching. */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const row = new Array(n + 1).fill(0).map((_, i) => i);

  for (let i = 1; i <= m; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = row[j];
      if (a[i - 1] === b[j - 1]) {
        row[j] = prev;
      } else {
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + 1);
      }
      prev = temp;
    }
  }

  return row[n];
}

/** Fuzzy score between 0.0 and 1.0 based on Levenshtein distance. */
function fuzzySimilarity(a: string, b: string): number {
  if (a === b) return 1.0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1.0;
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

@Injectable()
export class EntityResolutionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolve an inventory item query against the organisation's catalog.
   * Handles typos, Swahili/Sheng terms, plurals, multi-token queries, and partial substrings.
   */
  async resolveInventoryItem(
    organizationId: string,
    rawQuery: string,
    limit = 5,
  ): Promise<ResolutionResult> {
    const query = rawQuery.trim();
    if (!query) {
      return { bestMatch: null, candidates: [], confidence: 'low' };
    }

    const cleanedQuery = cleanString(query);
    const queryTokens = getMeaningfulTokens(cleanedQuery);
    const queryMeasures = extractMeasureTokens(query);
    const queryPackUnits = extractPackagingUnits(query);

    if (queryTokens.length === 0) {
      return { bestMatch: null, candidates: [], confidence: 'low' };
    }

    // Build candidate synonym phrases for the whole query
    const synonymPhrases = new Set<string>();

    // 1. Direct whole-query synonyms
    if (SYNONYMS[cleanedQuery]) {
      for (const syn of SYNONYMS[cleanedQuery]) {
        synonymPhrases.add(cleanString(syn));
      }
    }

    // 2. In-place token replacement for multi-word queries (e.g. "brown sukari" -> "brown sugar")
    if (queryTokens.length > 1) {
      for (let i = 0; i < queryTokens.length; i++) {
        const token = queryTokens[i];
        if (SYNONYMS[token]) {
          for (const syn of SYNONYMS[token]) {
            const replaced = [...queryTokens];
            replaced[i] = cleanString(syn);
            synonymPhrases.add(replaced.join(' '));
          }
        }
      }
    }

    // Fetch active inventory items for this organisation
    const items = await this.prisma.db.inventoryItem.findMany({
      where: {
        organizationId,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        unit: true,
        quantity: true,
        sellingPrice: true,
        costPrice: true,
        product: { select: { name: true } },
      },
      take: 200,
    });

    if (items.length === 0) {
      return { bestMatch: null, candidates: [], confidence: 'low' };
    }

    // Score each item against the query and expansions
    const scored: ResolvedItem[] = [];

    for (const item of items) {
      const displayName = inventoryDisplayName(item);
      const cleanedTarget = cleanString(displayName);
      const targetTokens = getMeaningfulTokens(cleanedTarget);
      const targetMeasures = extractMeasureTokens(displayName);

      let score = 0;

      // 1. Exact match (distinguish true literal match from unit-stripped match)
      if (displayName.toLowerCase() === query.toLowerCase()) {
        score = 1.0;
      } else if (cleanedTarget === cleanedQuery) {
        score = 0.96;
      }
      // 1b. Exact match with any synonym phrase (e.g. "unga" <-> "maize flour", "sukari" <-> "sugar")
      else if (synonymPhrases.has(cleanedTarget)) {
        score = 0.98;
      }
      // 2. Contiguous phrase containment
      else if (cleanedTarget.includes(cleanedQuery) && cleanedQuery.length >= 3) {
        // Query is a full contiguous substring of target (e.g. "brown sugar" in "mumias brown sugar")
        score = 0.92 + (cleanedQuery.length / cleanedTarget.length) * 0.06;
      } else if (cleanedQuery.includes(cleanedTarget) && cleanedTarget.length >= 3) {
        // Target is a full contiguous substring of query
        score = 0.90 + (cleanedTarget.length / cleanedQuery.length) * 0.07;
      }
      // 2b. Synonym phrase containment
      else {
        let maxSynContainScore = 0;
        for (const synPhrase of synonymPhrases) {
          if (synPhrase.length < 3) continue;
          if (cleanedTarget.includes(synPhrase)) {
            maxSynContainScore = Math.max(
              maxSynContainScore,
              0.90 + (synPhrase.length / cleanedTarget.length) * 0.06,
            );
          } else if (synPhrase.includes(cleanedTarget)) {
            maxSynContainScore = Math.max(
              maxSynContainScore,
              0.88 + (cleanedTarget.length / synPhrase.length) * 0.06,
            );
          }
        }

        if (maxSynContainScore > 0) {
          score = maxSynContainScore;
        } else {
          // 3. Token-by-token overlap
          const matchedQueryTokens = queryTokens.filter((q) =>
            targetTokens.some(
              (t) =>
                t === q ||
                (q.length >= 4 && t.length >= 4 && levenshtein(q, t) <= 1) ||
                (q.length >= 5 && t.length >= 5 && fuzzySimilarity(q, t) >= 0.65),
            ),
          );

          if (queryTokens.length > 0 && matchedQueryTokens.length > 0) {
            const overlapRatio = matchedQueryTokens.length / queryTokens.length;
            if (overlapRatio === 1.0) {
              // All query words are in the target, just non-contiguous (e.g. "milk brookside" in "Brookside Fresh Milk")
              score = 0.85 + (queryTokens.length / targetTokens.length) * 0.05;
            } else {
              // Partial overlap only (e.g. 1 out of 2 words)
              // This strictly scores low (at most 0.35) so it doesn't trigger false positives
              score = 0.40 * overlapRatio;
            }
          }

          // 4. Fuzzy typo match (only for single-word queries to avoid false multi-word prefix matches)
          if (queryTokens.length === 1 && score < 0.60 && cleanedQuery.length >= 4) {
            const fuzzy = Math.max(
              fuzzySimilarity(cleanedQuery, cleanedTarget),
              ...targetTokens.map((t) => fuzzySimilarity(cleanedQuery, t)),
            );
            if (fuzzy >= 0.60) {
              score = Math.max(score, 0.75 + (fuzzy - 0.60) * 0.4);
            }
          }
        }
      }

      // 5. Apply contradiction penalty if query and candidate have conflicting attributes
      // (e.g. query has "brown" and candidate has "white", or query has "syrup" and candidate has "tablet")
      if (score > 0 && hasConflictingAttribute(queryTokens, targetTokens)) {
        score = score * 0.20;
      }

      // 6. Disambiguate size/measure variants (e.g. "Fresh milk 1L" vs "Fresh milk 500ml")
      if (score > 0 && queryMeasures.length > 0 && targetMeasures.length > 0) {
        const measureMatches = queryMeasures.some((qm) =>
          targetMeasures.includes(qm),
        );
        if (measureMatches) {
          score = Math.min(1.0, score + 0.04);
        } else {
          score = score * 0.50;
        }
      }

      // 7. Boost items whose packaging unit matches what the user said (e.g. "2 tins of milk")
      if (score > 0 && queryPackUnits.length > 0 && item.unit) {
        const targetPackUnit = normalizePackUnit(item.unit);
        if (queryPackUnits.includes(targetPackUnit)) {
          score = Math.min(0.99, score + 0.08);
        }
      }

      if (score >= 0.50) {
        scored.push({
          id: item.id,
          name: displayName,
          unit: item.unit,
          quantity: Number(item.quantity),
          sellingPrice: item.sellingPrice ? Number(item.sellingPrice) : undefined,
          costPrice: item.costPrice ? Number(item.costPrice) : undefined,
          score: Math.round(score * 100) / 100,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);

    if (scored.length === 0) {
      return { bestMatch: null, candidates: [], confidence: 'low' };
    }

    const top = scored[0];
    const runnerUp = scored[1];

    // Ambiguity check:
    // If top match is an exact/near-exact match (>= 0.95), only another near-exact match (>= 0.95)
    // creates ambiguity (e.g. multiple package sizes of the same product like 1kg vs 2kg).
    // If top match is not near-exact (< 0.95), any runner-up within 0.08 creates ambiguity.
    const isAmbiguous =
      runnerUp &&
      ((top.score >= 0.95 && runnerUp.score >= 0.95) ||
        (top.score < 0.95 && top.score - runnerUp.score < 0.08));

    if (isAmbiguous) {
      // Filter candidates to those genuinely close to top (within 0.15) to avoid surfacing noise
      const viableCandidates = scored
        .filter((c) => top.score - c.score <= 0.15)
        .slice(0, limit);
      return { bestMatch: null, candidates: viableCandidates, confidence: 'medium' };
    }

    if (top.score >= 0.75) {
      // Filter candidates to those within 0.20 of top
      const viableCandidates = scored
        .filter((c) => top.score - c.score <= 0.20)
        .slice(0, limit);
      return {
        bestMatch: top,
        candidates: viableCandidates,
        confidence: top.score >= 0.85 ? 'high' : 'medium',
      };
    }

    return { bestMatch: null, candidates: [], confidence: 'low' };
  }
}
