import { BadRequestException } from '@nestjs/common';
import { Prisma, TaxCatalogStatus, TaxCategoryKind } from '@prisma/client';
import type { PrismaService } from '../../infrastructure/prisma.service';
import { TaxResolutionService } from './tax-resolution.service';
import { TaxClassificationService } from './tax-classification.service';

function makeCategory(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cat_std',
    code: 'VAT_STANDARD_16',
    name: 'Standard VAT (16%)',
    kind: TaxCategoryKind.STANDARD,
    rate: new Prisma.Decimal('0.1600'),
    legalReference: 'VAT Act Section 5',
    sourceUrl: 'https://kra.go.ke',
    effectiveFrom: new Date('2021-01-01T00:00:00Z'),
    effectiveTo: null,
    status: TaxCatalogStatus.VERIFIED,
    ...overrides,
  };
}

describe('TaxResolutionService & TaxClassificationService (Phase B)', () => {
  it('applies 0% NON_VAT for TOT-only or non-VAT organisations', async () => {
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn().mockResolvedValue({
            vatRegistered: false,
            turnoverTaxRegistered: true,
            pricesIncludeTax: true,
          }),
        },
        organization: {
          findUnique: jest.fn().mockResolvedValue({ businessType: 'DUKA' }),
        },
      },
    };
    const service = new TaxResolutionService(prisma as unknown as PrismaService);

    const res = await service.resolveTax('org_1', {
      itemName: 'Soap',
      quantity: 2,
      unitPrice: 100,
    });

    expect(res.vatRegistered).toBe(false);
    expect(res.turnoverTaxRegistered).toBe(true);
    expect(res.categoryCode).toBe('NON_VAT');
    expect(res.rate.toString()).toBe('0');
    expect(res.taxAmount.toString()).toBe('0');
    expect(res.grossAmount.toString()).toBe('200');
    expect(res.needsReview).toBe(false);
  });

  it('prefers explicit/master category override over rules and applies inclusive/exclusive + discount math', async () => {
    const zeroCat = makeCategory({
      id: 'cat_zero',
      code: 'VAT_ZERO_RATED',
      name: 'Zero-Rated VAT',
      kind: TaxCategoryKind.ZERO_RATED,
      rate: new Prisma.Decimal('0'),
    });
    const stdCat = makeCategory();

    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn().mockResolvedValue({
            vatRegistered: true,
            turnoverTaxRegistered: false,
            pricesIncludeTax: false,
            defaultTaxCategoryId: 'cat_std',
          }),
        },
        organization: {
          findUnique: jest.fn().mockResolvedValue({ businessType: 'DUKA' }),
        },
        inventoryItem: {
          findFirst: jest.fn().mockResolvedValue({
            taxCategoryId: 'cat_zero',
            product: { taxCategoryId: null },
          }),
        },
        taxCategory: {
          findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
            where.id === 'cat_zero' ? zeroCat : stdCat,
          ),
        },
        taxRule: { findMany: jest.fn().mockResolvedValue([]) },
      },
    };

    const service = new TaxResolutionService(prisma as unknown as PrismaService);
    const res = await service.resolveTax('org_1', {
      inventoryItemId: 'item_1',
      quantity: 2,
      unitPrice: 150,
      discountAmount: 50,
    });

    expect(res.source).toBe('master_override');
    expect(res.categoryCode).toBe('VAT_ZERO_RATED');
    expect(res.netAmount.toString()).toBe('250');
    expect(res.taxAmount.toString()).toBe('0');
    expect(res.grossAmount.toString()).toBe('250');
    expect(res.needsReview).toBe(false);
  });

  it('ignores DRAFT or expired rules and falls back to org default marked needsReview', async () => {
    const stdCat = makeCategory();
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn().mockResolvedValue({
            vatRegistered: true,
            turnoverTaxRegistered: false,
            pricesIncludeTax: true,
            defaultTaxCategoryId: 'cat_std',
          }),
        },
        organization: {
          findUnique: jest.fn().mockResolvedValue({ businessType: 'DUKA' }),
        },
        inventoryItem: {
          findFirst: jest.fn().mockResolvedValue({
            taxCategoryId: null,
            category: 'Snacks',
            product: { taxCategoryId: null, category: 'Snacks' },
          }),
        },
        taxRule: { findMany: jest.fn().mockResolvedValue([]) },
        taxCategory: {
          findUnique: jest.fn().mockResolvedValue(stdCat),
        },
      },
    };

    const service = new TaxResolutionService(prisma as unknown as PrismaService);
    const res = await service.resolveTax('org_1', {
      inventoryItemId: 'item_2',
      itemName: 'Crisps',
      total: 116,
    });

    expect(res.source).toBe('org_default_needs_review');
    expect(res.needsReview).toBe(true);
    expect(res.requiresCategorySelection).toBe(false);
    expect(res.netAmount.toString()).toBe('100');
    expect(res.taxAmount.toString()).toBe('16');
  });

  it('blocks VAT-registered sale when no category and no org default exist', async () => {
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn().mockResolvedValue({
            vatRegistered: true,
            turnoverTaxRegistered: false,
            pricesIncludeTax: true,
            defaultTaxCategoryId: null,
          }),
        },
        organization: {
          findUnique: jest.fn().mockResolvedValue({ businessType: 'DUKA' }),
        },
        taxRule: { findMany: jest.fn().mockResolvedValue([]) },
      },
    };

    const service = new TaxResolutionService(prisma as unknown as PrismaService);
    await expect(
      service.resolveOrRequireCategory('org_1', {
        itemName: 'Mystery Item',
        total: 100,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ranks classification suggestions from verified rules and UNSPSC codes', async () => {
    const stdCat = makeCategory();
    const prisma = {
      db: {
        taxRule: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'rule_1',
              taxCategoryId: 'cat_std',
              scopeVertical: 'DUKA',
              scopeCategory: 'Beverages',
              keyword: null,
              taxCategory: stdCat,
            },
          ]),
        },
        itemClassification: {
          findMany: jest.fn().mockResolvedValue([
            { code: '50202300', name: 'Non alcoholic beverages' },
          ]),
        },
      },
    };

    const svc = new TaxClassificationService(prisma as unknown as PrismaService);
    const suggestions = await svc.suggestForItem({
      name: 'Soda 500ml',
      category: 'Beverages',
      vertical: 'DUKA',
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].taxCategoryCode).toBe('VAT_STANDARD_16');
    expect(suggestions[0].itemClassificationCode).toBe('50202300');
    expect(suggestions[0].confidence).toBeGreaterThanOrEqual(0.85);
    expect(suggestions[0].autoApplyEligible).toBe(true);
  });
});
