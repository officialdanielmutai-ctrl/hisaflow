import { describe, it, expect } from 'vitest';
import {
  matchInventoryProduct,
  type ExistingProductSummary,
} from './inventory-matching';

describe('Frontend Inventory Matching Engine', () => {
  const panadolProduct: ExistingProductSummary = {
    id: 'prod_panadol',
    name: 'Panadol',
    category: 'Pharmaceuticals',
    variants: [
      {
        id: 'var_1',
        name: 'Default',
        unit: 'tablets',
        quantity: 100,
        reorderThreshold: 20,
        costPrice: 5,
        sellingPrice: 10,
        packaging: [],
      },
    ],
  };

  const panadolExtraProduct: ExistingProductSummary = {
    id: 'prod_panadol_extra',
    name: 'Panadol Extra',
    category: 'Pharmaceuticals',
    variants: [
      {
        id: 'var_2',
        name: 'Default',
        unit: 'tablets',
        quantity: 50,
        reorderThreshold: 10,
        costPrice: 8,
        sellingPrice: 15,
        packaging: [],
      },
    ],
  };

  const inventory: ExistingProductSummary[] = [
    panadolProduct,
    panadolExtraProduct,
  ];

  it('matches identical name case-insensitively', () => {
    const result = matchInventoryProduct('panadol', inventory);
    expect(result.status).toBe('MATCH');
    if (result.status === 'MATCH') {
      expect(result.matchedProduct.id).toBe('prod_panadol');
      expect(result.confidence).toBe('exact');
    }
  });

  it('marks "Panadol Extra" as an ADDITIVE_PRODUCT when only "Panadol" exists in catalog', () => {
    const onlyPanadol = [panadolProduct];
    const result = matchInventoryProduct('Panadol Extra', onlyPanadol);

    expect(result.status).toBe('ADDITIVE_PRODUCT');
    if (result.status === 'ADDITIVE_PRODUCT') {
      expect(result.matchedBaseProduct.id).toBe('prod_panadol');
      expect(result.additiveTokens).toContain('extra');
    }
  });

  it('recognizes "Panadol 100s" as a quantity format variation of Panadol', () => {
    const result = matchInventoryProduct('Panadol 100s', [panadolProduct]);
    expect(result.status).toBe('MATCH');
    if (result.status === 'MATCH') {
      expect(result.matchedProduct.id).toBe('prod_panadol');
      expect(result.isQuantityFormatOnly).toBe(true);
      expect(result.detectedFormat).toBe('100s');
    }
  });

  it('matches minor typo "panadoll" to Panadol', () => {
    const result = matchInventoryProduct('panadoll', [panadolProduct]);
    expect(result.status).toBe('MATCH');
    if (result.status === 'MATCH') {
      expect(result.matchedProduct.id).toBe('prod_panadol');
      expect(result.confidence).toBe('typo');
    }
  });

  it('does not match completely unrelated products', () => {
    const result = matchInventoryProduct('Amoxicillin', inventory);
    expect(result.status).toBe('NO_MATCH');
  });
});
