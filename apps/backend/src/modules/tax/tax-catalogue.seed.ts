import {
  Prisma,
  PrismaClient,
  TaxCatalogStatus,
  TaxCategoryKind,
} from '@prisma/client';

export const OSCU_SPEC_URL =
  'https://www.kra.go.ke/images/publications/OSCU_Specification_Document_v2.0.pdf';
export const OSCU_TAX_TYPE_REF =
  'KRA eTIMS OSCU Specification Document v2.0, Section 4.1 Tax Type';

export interface OscuTaxTypeSeed {
  code: string;
  name: string;
  kind: TaxCategoryKind;
  rate: string;
  etimsCode: 'A' | 'B' | 'C' | 'D' | 'E';
  etimsDescription: string;
  legalReference: string;
  sourceUrl: string;
  effectiveFrom: string;
  notes?: string;
}

/**
 * Draft tax category seeds with explicit legal citations and OSCU Section 4.1
 * eTIMS tax-type codes. Every row is seeded as `DRAFT` and MUST be verified by
 * a human `TAX_VERIFIER` before it can be used on real invoices.
 */
export const DRAFT_SEED_TAX_CATEGORIES: OscuTaxTypeSeed[] = [
  {
    code: 'VAT_EXEMPT',
    name: 'VAT Exempt (0%)',
    kind: TaxCategoryKind.EXEMPT,
    rate: '0.0000',
    etimsCode: 'A',
    etimsDescription: 'Exempt supplies (VAT Act First Schedule)',
    legalReference: 'Value Added Tax Act, 2013 (Cap 476), First Schedule',
    sourceUrl: 'https://www.kra.go.ke/helping-tax-payers/faqs/value-added-tax-vat',
    effectiveFrom: '2013-09-02T00:00:00.000Z',
  },
  {
    code: 'VAT_STANDARD_16',
    name: 'Standard VAT (16%)',
    kind: TaxCategoryKind.STANDARD,
    rate: '0.1600',
    etimsCode: 'B',
    etimsDescription: 'Standard Rate VAT (16%)',
    legalReference: 'Value Added Tax Act, 2013 (Cap 476), Section 5(2)(b)',
    sourceUrl: 'https://www.kra.go.ke/helping-tax-payers/faqs/value-added-tax-vat',
    effectiveFrom: '2021-01-01T00:00:00.000Z',
  },
  {
    code: 'VAT_ZERO_RATED',
    name: 'Zero-Rated VAT (0%)',
    kind: TaxCategoryKind.ZERO_RATED,
    rate: '0.0000',
    etimsCode: 'C',
    etimsDescription: 'Zero-rated supplies (VAT Act Second Schedule)',
    legalReference: 'Value Added Tax Act, 2013 (Cap 476), Second Schedule',
    sourceUrl: 'https://www.kra.go.ke/helping-tax-payers/faqs/value-added-tax-vat',
    effectiveFrom: '2013-09-02T00:00:00.000Z',
  },
  {
    code: 'NON_VAT',
    name: 'Non-VAT / Outside VAT Scope (0%)',
    kind: TaxCategoryKind.NON_VAT,
    rate: '0.0000',
    etimsCode: 'D',
    etimsDescription: 'Non-VAT supplies (outside scope of VAT)',
    legalReference: OSCU_TAX_TYPE_REF,
    sourceUrl: OSCU_SPEC_URL,
    effectiveFrom: '2023-01-01T00:00:00.000Z',
  },
  {
    code: 'VAT_REDUCED_8_HISTORICAL',
    name: 'Special / Reduced Rate (8% Historical)',
    kind: TaxCategoryKind.OTHER,
    rate: '0.0800',
    etimsCode: 'E',
    etimsDescription: 'Reduced Rate (historical 8% petroleum/special rate)',
    legalReference: 'KRA OSCU Spec v2.0 Section 4.1 (Finance Act 2023 moved fuel to 16%)',
    sourceUrl: OSCU_SPEC_URL,
    effectiveFrom: '2018-09-21T00:00:00.000Z',
    notes: 'Historical reduced rate code E; confirm applicability before verifying.',
  },
  {
    code: 'TOT_STANDARD',
    name: 'Turnover Tax (TOT) Estimate',
    kind: TaxCategoryKind.TOT,
    rate: '0.0150',
    etimsCode: 'D',
    etimsDescription: 'Business-level Turnover Tax (not charged per invoice line)',
    legalReference: 'Income Tax Act Section 12C; KRA Everything About Turnover Tax (1.5% effective 19 Mar 2024)',
    sourceUrl: 'https://www.kra.go.ke/images/publications/Everything-About-Turnover-Tax.pdf',
    effectiveFrom: '2024-03-19T00:00:00.000Z',
    notes: 'Verify current rate and turnover threshold against Finance Act before marking verified.',
  },
];

export interface ItemClassificationSeedInput {
  code: string;
  name: string;
  description?: string;
  parentCode?: string;
  source?: string;
}

/**
 * Idempotently seeds draft TaxCategory rows and their OSCU Section 4.1
 * `EtimsTaxTypeMap` links. Never marks rows `VERIFIED`.
 */
export async function seedOscuDraftCatalogue(
  db: Pick<PrismaClient, 'taxCategory' | 'etimsTaxTypeMap'>,
): Promise<{ categoriesCreated: number; mappingsUpserted: number }> {
  let categoriesCreated = 0;
  let mappingsUpserted = 0;

  for (const seed of DRAFT_SEED_TAX_CATEGORIES) {
    let category = await db.taxCategory.findFirst({
      where: { code: seed.code },
      orderBy: { effectiveFrom: 'desc' },
    });

    if (!category) {
      category = await db.taxCategory.create({
        data: {
          code: seed.code,
          name: seed.name,
          kind: seed.kind,
          rate: new Prisma.Decimal(seed.rate),
          legalReference: seed.legalReference,
          sourceUrl: seed.sourceUrl,
          effectiveFrom: new Date(seed.effectiveFrom),
          notes: seed.notes ?? null,
          status: TaxCatalogStatus.DRAFT,
        },
      });
      categoriesCreated += 1;
    }

    await db.etimsTaxTypeMap.upsert({
      where: {
        taxCategoryId_etimsCode: {
          taxCategoryId: category.id,
          etimsCode: seed.etimsCode,
        },
      },
      update: {
        description: seed.etimsDescription,
        sourceReference: OSCU_TAX_TYPE_REF,
        sourceUrl: OSCU_SPEC_URL,
      },
      create: {
        taxCategoryId: category.id,
        etimsCode: seed.etimsCode,
        description: seed.etimsDescription,
        sourceReference: OSCU_TAX_TYPE_REF,
        sourceUrl: OSCU_SPEC_URL,
      },
    });
    mappingsUpserted += 1;
  }

  return { categoriesCreated, mappingsUpserted };
}

/**
 * Idempotently loads KRA item classification (UNSPSC-based) codes.
 */
export async function loadItemClassifications(
  db: Pick<PrismaClient, 'itemClassification'>,
  rows: ItemClassificationSeedInput[],
): Promise<{ imported: number }> {
  let imported = 0;
  for (const row of rows) {
    const code = row.code.trim();
    const name = row.name.trim();
    if (!code || !name) continue;
    await db.itemClassification.upsert({
      where: { code },
      update: {
        name,
        description: row.description?.trim() ?? null,
        parentCode: row.parentCode?.trim() ?? null,
        source: row.source?.trim() ?? 'KRA eTIMS',
      },
      create: {
        code,
        name,
        description: row.description?.trim() ?? null,
        parentCode: row.parentCode?.trim() ?? null,
        source: row.source?.trim() ?? 'KRA eTIMS',
      },
    });
    imported += 1;
  }
  return { imported };
}
