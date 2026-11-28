import {
  matchInventoryProduct,
  parseProductName,
  type ExistingProductSummary,
} from './inventory-matching';

describe('Inventory Matching Engine', () => {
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

  const tuskerProduct: ExistingProductSummary = {
    id: 'prod_tusker',
    name: 'Tusker Lager',
    category: 'Beverages',
    variants: [
      {
        id: 'var_3',
        name: 'Bottle',
        unit: 'bottle',
        quantity: 24,
        reorderThreshold: 6,
        costPrice: 150,
        sellingPrice: 200,
        packaging: [],
      },
    ],
  };

  const inventory: ExistingProductSummary[] = [
    panadolProduct,
    panadolExtraProduct,
    tuskerProduct,
  ];

  describe('Exact and Case-Insensitive Matching', () => {
    it('matches identical name case-insensitively', () => {
      const result = matchInventoryProduct('panadol', inventory);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
        expect(result.confidence).toBe('exact');
      }
    });

    it('matches with leading/trailing whitespace and punctuation', () => {
      const result = matchInventoryProduct('  Panadol.  ', inventory);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
      }
    });

    it('matches Panadol Extra case-insensitively', () => {
      const result = matchInventoryProduct('panadol extra', inventory);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol_extra');
      }
    });
  });

  describe('Additive Name Limitation (Crucial Requirement)', () => {
    it('marks "Panadol Extra" as an ADDITIVE_PRODUCT when only "Panadol" exists in catalog', () => {
      const onlyPanadol = [panadolProduct];
      const result = matchInventoryProduct('Panadol Extra', onlyPanadol);

      expect(result.status).toBe('ADDITIVE_PRODUCT');
      if (result.status === 'ADDITIVE_PRODUCT') {
        expect(result.matchedBaseProduct.id).toBe('prod_panadol');
        expect(result.additiveTokens).toContain('extra');
      }
    });

    it('marks "Panadol Cold & Flu" as an ADDITIVE_PRODUCT relative to "Panadol"', () => {
      const onlyPanadol = [panadolProduct];
      const result = matchInventoryProduct('Panadol Cold & Flu', onlyPanadol);

      expect(result.status).toBe('ADDITIVE_PRODUCT');
      if (result.status === 'ADDITIVE_PRODUCT') {
        expect(result.matchedBaseProduct.id).toBe('prod_panadol');
        expect(result.additiveTokens).toEqual(
          expect.arrayContaining(['cold', 'flu']),
        );
      }
    });

    it('does NOT merge "Panadol" into "Panadol Extra" when input lacks the additive token', () => {
      const onlyExtra = [panadolExtraProduct];
      const result = matchInventoryProduct('Panadol', onlyExtra);

      // Should not match "Panadol Extra" because input lacks "extra"
      expect(result.status).toBe('NO_MATCH');
    });

    it('marks "Tusker Malt" as an ADDITIVE_PRODUCT relative to "Tusker Lager"', () => {
      const result = matchInventoryProduct('Tusker Malt', [tuskerProduct]);
      expect(result.status).toBe('ADDITIVE_PRODUCT');
      if (result.status === 'ADDITIVE_PRODUCT') {
        expect(result.matchedBaseProduct.id).toBe('prod_tusker');
        expect(result.additiveTokens).toContain('malt');
      }
    });
  });

  describe('Quantity & Packaging Formats Under Same Inventory', () => {
    it('recognizes "Panadol 100s" as a quantity format variation of Panadol', () => {
      const result = matchInventoryProduct('Panadol 100s', [panadolProduct]);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
        expect(result.isQuantityFormatOnly).toBe(true);
        expect(result.detectedFormat).toBe('100s');
      }
    });

    it('recognizes "Panadol 500mg (Box of 100)" as format variation', () => {
      const result = matchInventoryProduct('Panadol 500mg (Box of 100)', [
        panadolProduct,
      ]);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
        expect(result.isQuantityFormatOnly).toBe(true);
      }
    });

    it('recognizes "Panadol 20 tablets" as format variation', () => {
      const result = matchInventoryProduct('Panadol 20 tablets', [
        panadolProduct,
      ]);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
        expect(result.isQuantityFormatOnly).toBe(true);
      }
    });
  });

  describe('Typo Tolerance', () => {
    it('matches minor typo "panadoll" to Panadol', () => {
      const result = matchInventoryProduct('panadoll', [panadolProduct]);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
        expect(result.confidence).toBe('typo');
      }
    });

    it('matches minor typo "panadole" to Panadol', () => {
      const result = matchInventoryProduct('panadole', [panadolProduct]);
      expect(result.status).toBe('MATCH');
      if (result.status === 'MATCH') {
        expect(result.matchedProduct.id).toBe('prod_panadol');
      }
    });

    it('does not match completely unrelated products', () => {
      const result = matchInventoryProduct('Amoxicillin 250mg', inventory);
      expect(result.status).toBe('NO_MATCH');
    });
  });

  describe('parseProductName helper', () => {
    it('extracts base words, format tokens, and additive tokens cleanly', () => {
      const parsed = parseProductName('Panadol Extra 500mg (Box of 100)');
      expect(parsed.baseWords).toEqual(['panadol']);
      expect(parsed.additiveTokens).toEqual(['extra']);
      expect(parsed.formatTokens).toContain('500mg');
    });
  });
});
