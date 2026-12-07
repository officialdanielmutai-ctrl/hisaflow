import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { AdminRole, TaxCatalogStatus, TaxCategoryKind } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { AdminAuditService } from '../admin/audit/admin-audit.service';
import { TaxCatalogueService } from './tax-catalogue.service';
import { DRAFT_SEED_TAX_CATEGORIES, seedOscuDraftCatalogue } from './tax-catalogue.seed';

const actor = {
  id: 'editor-1',
  name: 'Editor',
  role: AdminRole.TAX_EDITOR,
};
const context = { ipAddress: '127.0.0.1', userAgent: 'test' };

function makeCategory(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tax-1',
    code: 'VAT_STD',
    name: 'Standard VAT',
    kind: TaxCategoryKind.STANDARD,
    rate: { toString: () => '0.16' },
    legalReference: 'VAT Act',
    sourceUrl: 'https://kra.go.ke/tax',
    effectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
    effectiveTo: null,
    status: TaxCatalogStatus.DRAFT,
    createdById: 'editor-1',
    createdByName: 'Editor',
    verifiedById: null,
    verifiedByName: null,
    verifiedAt: null,
    retiredById: null,
    retiredAt: null,
    notes: null,
    ...overrides,
  };
}

function build(categories = [makeCategory()]) {
  const txCategory = {
    create: jest.fn(async ({ data }) => ({ ...makeCategory(), ...data })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    findUnique: jest.fn(async ({ where }) => categories.find((c) => c.id === where.id) ?? null),
    findUniqueOrThrow: jest.fn(async ({ where }) => {
      const current = categories.find((c) => c.id === where.id) ?? makeCategory();
      return current;
    }),
  };
  const tx = { taxCategory: txCategory };
  const db = {
    taxCategory: {
      findMany: jest.fn(async () => categories),
      findUnique: txCategory.findUnique,
    },
    $transaction: jest.fn(async (callback) => callback(tx)),
  };
  const prisma = { db } as unknown as PrismaService;
  const audit = { write: jest.fn(async () => ({})) } as unknown as AdminAuditService;
  return { service: new TaxCatalogueService(prisma, audit), db, txCategory, audit };
}

describe('TaxCatalogueService', () => {
  it('requires a separate administrator to verify a draft', async () => {
    const category = makeCategory();
    const { service, txCategory } = build([category]);

    await expect(
      service.verify(category.id, 'Confirmed against primary source', actor, context),
    ).rejects.toThrow(BadRequestException);
    expect(txCategory.updateMany).not.toHaveBeenCalled();
  });

  it('keeps verified catalogue entries immutable', async () => {
    const { service } = build([
      makeCategory({ status: TaxCatalogStatus.VERIFIED }),
    ]);

    await expect(
      service.updateDraft('tax-1', { rate: '0.165' }, actor, context),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects percentage-point rates when the calculator expects fractions', async () => {
    const { service, db } = build();

    await expect(
      service.updateDraft('tax-1', { rate: '16' }, actor, context),
    ).rejects.toThrow('16% as 0.16');

    expect(db.taxCategory.findUnique).not.toHaveBeenCalled();
  });

  it('verifies a draft and records the action in the same transaction', async () => {
    const category = makeCategory({ createdById: 'another-admin' });
    const { service, audit } = build([category]);

    await service.verify(
      category.id,
      'Checked against current KRA primary source',
      {
        id: 'verifier-1',
        name: 'Verifier',
        role: AdminRole.TAX_VERIFIER,
      },
      context,
    );

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'tax.catalogue.verify',
        adminId: 'verifier-1',
      }),
      expect.objectContaining({ taxCategory: expect.any(Object) }),
    );
  });

  it('marks catalogue rows amber at 90 days, red at 180 days, and expired after effective-to', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const categories = [
      makeCategory({
        status: TaxCatalogStatus.VERIFIED,
        verifiedAt: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000),
      }),
      makeCategory({
        id: 'tax-2',
        status: TaxCatalogStatus.VERIFIED,
        verifiedAt: new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000),
      }),
      makeCategory({
        id: 'tax-3',
        status: TaxCatalogStatus.VERIFIED,
        verifiedAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
        effectiveTo: new Date(now.getTime() - 1),
      }),
    ];
    const { service } = build(categories);

    const result = await service.list(now);
    expect(result.map((item) => item.reviewHealth)).toEqual([
      'AMBER',
      'RED',
      'EXPIRED',
    ]);
  });

  it('computes health summary counts and upcoming Finance Act reminders', async () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const categories = [
      makeCategory({ id: 'c1', status: TaxCatalogStatus.DRAFT }),
      makeCategory({
        id: 'c2',
        status: TaxCatalogStatus.VERIFIED,
        verifiedAt: new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000),
      }),
      makeCategory({
        id: 'c3',
        status: TaxCatalogStatus.VERIFIED,
        verifiedAt: new Date(now.getTime() - 185 * 24 * 60 * 60 * 1000),
      }),
    ];
    const { service } = build(categories);

    const health = await service.getHealthView(now);
    expect(health.summary.draft).toBe(1);
    expect(health.summary.amber90d).toBe(1);
    expect(health.summary.red180d).toBe(1);
    expect(health.upcomingReminders[0]).toBe('2026-06-15T00:00:00.000Z');
    expect(health.upcomingReminders[1]).toBe('2026-07-01T00:00:00.000Z');
  });

  it('seeds OSCU Section 4.1 draft categories and mappings without auto-verifying', async () => {
    const created: Array<Record<string, unknown>> = [];
    const mappings: Array<Record<string, unknown>> = [];
    const mockDb = {
      taxCategory: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `cat_${created.length + 1}`, ...data };
          created.push(row);
          return row;
        }),
      },
      etimsTaxTypeMap: {
        upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => {
          mappings.push(create);
          return create;
        }),
      },
    };

    const result = await seedOscuDraftCatalogue(mockDb as never);
    expect(result.categoriesCreated).toBe(DRAFT_SEED_TAX_CATEGORIES.length);
    expect(result.mappingsUpserted).toBe(DRAFT_SEED_TAX_CATEGORIES.length);
    expect(created.every((c) => c.status === TaxCatalogStatus.DRAFT)).toBe(true);
    expect(mappings.map((m) => m.etimsCode)).toEqual(['A', 'B', 'C', 'D', 'E', 'D']);
  });
});
