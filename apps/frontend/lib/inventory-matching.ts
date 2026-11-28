/**
 * Frontend Inventory Matching Engine
 *
 * Implements intelligent deduplication and additive modifier recognition:
 * 1. Matches products by normalized base name (case-insensitive, trimmed, punctuation-collapsed).
 * 2. Recognizes quantity / unit / packaging formats (e.g. "100s", "Box of 10", "500mg")
 *    as format variations of the existing product so they update under the same inventory.
 * 3. CRITICAL LIMITATION: Identifies additive modifiers (e.g. "Panadol Extra", "Coca Cola Zero")
 *    where distinct brand / formulation tokens are present, preventing accidental merges
 *    and marking them as distinct new product slots.
 * 4. Tolerates minor typographical errors on base product names.
 */

import type { Product } from '@/services/inventory.service';

export interface ExistingProductSummary {
  id: string;
  name: string;
  category?: string | null;
  description?: string | null;
  variants: Array<{
    id: string;
    name: string;
    unit: string;
    quantity: number | string;
    reorderThreshold?: number | string | null;
    costPrice?: number | string | null;
    sellingPrice?: number | string | null;
    barcode?: string | null;
    status?: string | null;
    packaging?: Array<{
      id?: string;
      name: string;
      quantityPerUnit: number;
      barcode?: string | null;
      costPrice?: number | string | null;
      sellingPrice?: number | string | null;
    }>;
  }>;
}

export type InventoryMatchResult =
  | {
      status: 'MATCH';
      matchedProduct: ExistingProductSummary | Product;
      confidence: 'exact' | 'format_variation' | 'typo';
      reason: string;
      isQuantityFormatOnly: boolean;
      detectedFormat?: string;
    }
  | {
      status: 'ADDITIVE_PRODUCT';
      matchedBaseProduct: ExistingProductSummary | Product;
      additiveTokens: string[];
      reason: string;
    }
  | {
      status: 'NO_MATCH';
      reason: string;
    };

/**
 * Regex matching quantity, measurement, packaging units, pack counts, and numbers.
 * E.g. "500mg", "1kg", "100s", "box of 100", "20 tablets", "strip", "carton", "100"
 */
export const QUANTITY_FORMAT_REGEX =
  /\b(?:\d+(?:\.\d+)?\s*(?:kg|g|mg|mcg|l|ml|cl|dl|oz|s|pcs|pc|tablets|tabs|capsules|caps|vials|ampoules|packets|pkts|pkt|pack|packs|bale|bales|crate|crates|roll|rolls|tin|tins|jar|jars|bottle|bottles|can|cans|box|boxes|carton|cartons|strip|strips|sachet|sachets)|(?:box|boxes|carton|cartons|crate|crates|strip|strips|packet|packets|pkts|pack|packs|tin|tins|can|cans|bottle|bottles|sachet|sachets|bag|bags|blister|blisters|bale|bales|jar|jars|roll|rolls|tub|tubs|piece|pieces|pcs|pc|tablet|tablets|tabs|tab|capsule|capsules|caps|cap|vial|vials|ampoule|ampoules)|\d+x\d+|\d+\s*x\s*\d+|\d+['’]?s|\d+(?:\.\d+)?)\b/gi;

/**
 * Known formulation / brand variant modifiers that differentiate distinct products
 * (e.g. Panadol vs Panadol Extra, Coke vs Coke Zero, Tusker vs Tusker Malt).
 */
export const KNOWN_ADDITIVE_MODIFIERS = new Set([
  'extra',
  'plus',
  'forte',
  'max',
  'maximum',
  'ultra',
  'super',
  'advance',
  'advanced',
  'pro',
  'rapid',
  'fast',
  'direct',
  'intense',
  'night',
  'day',
  'pm',
  'am',
  'cold',
  'flu',
  'sinus',
  'cough',
  'relief',
  'active',
  'action',
  'actise',
  'baby',
  'infant',
  'junior',
  'kids',
  'children',
  'child',
  'adult',
  'teen',
  'lemon',
  'orange',
  'mint',
  'strawberry',
  'vanilla',
  'chocolate',
  'berry',
  'original',
  'diet',
  'zero',
  'light',
  'lite',
  'gold',
  'black',
  'silver',
  'platinum',
  'red',
  'blue',
  'green',
  'malt',
  'cider',
  'lager',
  'draught',
  'effervescent',
  'complex',
]);

/** Levenshtein distance helper */
export function levenshteinDistance(a: string, b: string): number {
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

export interface ParsedProductName {
  raw: string;
  normalizedFull: string;
  baseWords: string[];
  formatTokens: string[];
  additiveTokens: string[];
}

export function parseProductName(rawName: string): ParsedProductName {
  const raw = rawName.trim();
  const lower = raw.toLowerCase();

  // Normalize separators and brackets
  const cleaned = lower
    .replace(/[()[\]{}:;,"'\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Extract formats
  const formatMatches = cleaned.match(QUANTITY_FORMAT_REGEX) || [];
  const formatTokens = formatMatches.map((m) => m.trim().toLowerCase());

  // Remove quantity formats and connecting prepositions
  const withoutFormats = cleaned
    .replace(QUANTITY_FORMAT_REGEX, ' ')
    .replace(/\b(?:of|per|in|with|for)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = withoutFormats.split(' ').filter(Boolean);

  const baseWords: string[] = [];
  const additiveTokens: string[] = [];

  for (const word of words) {
    if (KNOWN_ADDITIVE_MODIFIERS.has(word)) {
      additiveTokens.push(word);
    } else {
      baseWords.push(word);
    }
  }

  return {
    raw,
    normalizedFull: words.join(' '),
    baseWords,
    formatTokens,
    additiveTokens,
  };
}

/** Check if a word closely matches any word in a collection (equality or edit distance <= 1 for len >= 4) */
function wordMatchesAny(word: string, targets: string[]): boolean {
  for (const target of targets) {
    if (word === target) return true;
    if (
      word.length >= 4 &&
      target.length >= 4 &&
      levenshteinDistance(word, target) <= 1
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Compares an incoming product name against existing inventory products in an organization.
 * Returns whether to update an existing product, treat as an additive new product, or create brand new.
 */
export function matchInventoryProduct(
  inputName: string,
  existingProducts: (ExistingProductSummary | Product)[],
): InventoryMatchResult {
  const trimmed = inputName.trim();
  if (!trimmed || existingProducts.length === 0) {
    return { status: 'NO_MATCH', reason: 'Empty query or empty inventory' };
  }

  const parsedInput = parseProductName(trimmed);
  const inputLower = trimmed.toLowerCase();

  // 1. Direct exact string check (ignoring case and outer whitespace)
  for (const p of existingProducts) {
    if (!p.name) continue;
    if (p.name.trim().toLowerCase() === inputLower) {
      return {
        status: 'MATCH',
        matchedProduct: p,
        confidence: 'exact',
        reason: `Exact name match with existing product "${p.name}"`,
        isQuantityFormatOnly: false,
      };
    }
  }

  // 2. Evaluate all candidate existing products
  let bestMatch: {
    product: ExistingProductSummary | Product;
    confidence: 'exact' | 'format_variation' | 'typo';
    reason: string;
    isQuantityFormatOnly: boolean;
    detectedFormat?: string;
  } | null = null;

  let additiveCandidate: {
    product: ExistingProductSummary | Product;
    additiveTokens: string[];
    reason: string;
  } | null = null;

  for (const candidate of existingProducts) {
    if (!candidate.name) continue;
    const parsedCandidate = parseProductName(candidate.name);

    // Check if base words match
    const inputBaseStr = parsedInput.baseWords.join(' ');
    const candBaseStr = parsedCandidate.baseWords.join(' ');

    const baseMatches =
      inputBaseStr === candBaseStr ||
      (inputBaseStr.length >= 4 &&
        candBaseStr.length >= 4 &&
        levenshteinDistance(inputBaseStr, candBaseStr) <= 1);

    if (!baseMatches) {
      continue;
    }

    // Both share the same base name root (e.g. "panadol").
    // Now determine if the input has additive modifiers that distinguish it as a separate product.
    const candAddSet = new Set(parsedCandidate.additiveTokens);
    const newAdditiveTokens = parsedInput.additiveTokens.filter(
      (tok) => !candAddSet.has(tok),
    );

    // Also check for any extra unrecognized words that are in input but not candidate
    const candAllWords = [
      ...parsedCandidate.baseWords,
      ...parsedCandidate.additiveTokens,
    ];

    const unrecognizedExtraWords = parsedInput.baseWords.filter(
      (w) => !wordMatchesAny(w, candAllWords),
    );

    const allNewModifiers = [...newAdditiveTokens, ...unrecognizedExtraWords];

    if (allNewModifiers.length > 0) {
      // Input has extra additive words that candidate does not possess (e.g. "extra", "zero")
      // This is an ADDITIVE PRODUCT: must be marked as a distinct product!
      additiveCandidate = {
        product: candidate,
        additiveTokens: allNewModifiers,
        reason: `Product "${inputName}" has additive modifier "${allNewModifiers.join(' ')}" relative to existing "${candidate.name}"`,
      };
      continue;
    }

    // Candidate has additive words that input lacks (e.g. candidate is "Panadol Extra" and input is "Panadol")
    const inputAddSet = new Set(parsedInput.additiveTokens);
    const candidateUniqueModifiers = parsedCandidate.additiveTokens.filter(
      (tok) => !inputAddSet.has(tok),
    );
    if (candidateUniqueModifiers.length > 0) {
      // Input is missing the additive modifier of the candidate; they are distinct products
      continue;
    }

    // Both have the same base words and same additive modifiers.
    // Check if difference is purely quantity formats:
    const isFormatVariation = parsedInput.formatTokens.length > 0;
    const isTypo = inputBaseStr !== candBaseStr;

    bestMatch = {
      product: candidate,
      confidence: isFormatVariation
        ? 'format_variation'
        : isTypo
          ? 'typo'
          : 'exact',
      reason: isFormatVariation
        ? `Identified quantity/packaging format variation for "${candidate.name}"`
        : isTypo
          ? `Typo match with existing product "${candidate.name}"`
          : `Normalized name match with existing product "${candidate.name}"`,
      isQuantityFormatOnly: isFormatVariation,
      detectedFormat: isFormatVariation
        ? parsedInput.formatTokens.join(', ')
        : undefined,
    };
    break; // Found primary match
  }

  if (bestMatch) {
    return {
      status: 'MATCH',
      matchedProduct: bestMatch.product,
      confidence: bestMatch.confidence,
      reason: bestMatch.reason,
      isQuantityFormatOnly: bestMatch.isQuantityFormatOnly,
      detectedFormat: bestMatch.detectedFormat,
    };
  }

  if (additiveCandidate) {
    return {
      status: 'ADDITIVE_PRODUCT',
      matchedBaseProduct: additiveCandidate.product,
      additiveTokens: additiveCandidate.additiveTokens,
      reason: additiveCandidate.reason,
    };
  }

  return {
    status: 'NO_MATCH',
    reason: `No matching product found in inventory for "${inputName}"`,
  };
}
