import { BadRequestException, Injectable } from '@nestjs/common';
import {
  Prisma,
  TaxCatalogStatus,
  TaxCategory,
  TaxRule,
} from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { calculateTax, toDecimal } from './tax-calculator';

export interface ResolveTaxLineInput {
  productId?: string | null;
  inventoryItemId?: string | null;
  roomId?: string | null;
  servicePlanId?: string | null;
  feeStructureId?: string | null;
  itemName?: string | null;
  itemCategory?: string | null;
  vertical?: string | null;
  explicitTaxCategoryId?: string | null;
  quantity?: number | string | Prisma.Decimal;
  unitPrice?: number | string | Prisma.Decimal;
  discountAmount?: number | string | Prisma.Decimal;
  total?: number | string | Prisma.Decimal;
  pricesIncludeTax?: boolean;
}

export type TaxResolutionSource =
  | 'explicit_line'
  | 'master_override'
  | 'item_category_rule'
  | 'keyword_rule'
  | 'vertical_default_rule'
  | 'org_default_needs_review'
  | 'regime_non_vat'
  | 'unclassified';

export interface ResolvedLineTax {
  vatRegistered: boolean;
  turnoverTaxRegistered: boolean;
  pricesIncludeTax: boolean;
  categoryId: string | null;
  categoryCode: string | null;
  categoryName: string | null;
  kind: string | null;
  rate: Prisma.Decimal;
  taxRuleId: string | null;
  source: TaxResolutionSource;
  needsReview: boolean;
  requiresCategorySelection: boolean;
  reasonText: string;
  grossAmount: Prisma.Decimal;
  netAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
}

@Injectable()
export class TaxResolutionService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveTax(
    organizationId: string,
    line: ResolveTaxLineInput,
    asOf = new Date(),
  ): Promise<ResolvedLineTax> {
    const [registration, org] = await Promise.all([
      this.prisma.db.taxRegistration.findUnique({
        where: { organizationId },
      }),
      this.prisma.db.organization.findUnique({
        where: { id: organizationId },
        select: { businessType: true },
      }),
    ]);

    const vatRegistered = Boolean(registration?.vatRegistered);
    const turnoverTaxRegistered = Boolean(registration?.turnoverTaxRegistered);
    const pricesIncludeTax =
      line.pricesIncludeTax ?? registration?.pricesIncludeTax ?? true;
    const vertical = (line.vertical ?? org?.businessType ?? '').toUpperCase();

    const lineAmount = this.computeLineBaseAmount(line);

    if (!vatRegistered) {
      const breakdown = calculateTax(lineAmount, 0, pricesIncludeTax);
      return {
        vatRegistered: false,
        turnoverTaxRegistered,
        pricesIncludeTax,
        categoryId: null,
        categoryCode: 'NON_VAT',
        categoryName: 'Non-VAT (outside VAT scope)',
        kind: 'NON_VAT',
        rate: new Prisma.Decimal(0),
        taxRuleId: null,
        source: 'regime_non_vat',
        needsReview: false,
        requiresCategorySelection: false,
        reasonText: turnoverTaxRegistered
          ? 'Organisation is TOT-registered without VAT; no line-level VAT charged.'
          : 'Organisation is not VAT-registered; no VAT charged.',
        grossAmount: breakdown.grossAmount,
        netAmount: breakdown.netAmount,
        taxAmount: breakdown.taxAmount,
      };
    }

    // 1. Explicit line override or master item override
    const overrideCategoryId =
      line.explicitTaxCategoryId ??
      (await this.findMasterCategoryId(organizationId, line));

    if (overrideCategoryId) {
      const category = await this.findVerifiedEffectiveCategory(
        overrideCategoryId,
        asOf,
      );
      if (category) {
        const breakdown = calculateTax(
          lineAmount,
          category.rate,
          pricesIncludeTax,
        );
        return {
          vatRegistered: true,
          turnoverTaxRegistered,
          pricesIncludeTax,
          categoryId: category.id,
          categoryCode: category.code,
          categoryName: category.name,
          kind: category.kind,
          rate: category.rate,
          taxRuleId: null,
          source: line.explicitTaxCategoryId ? 'explicit_line' : 'master_override',
          needsReview: false,
          requiresCategorySelection: false,
          reasonText: `Matched ${
            line.explicitTaxCategoryId ? 'explicit line' : 'item master'
          } category ${category.code} (${category.legalReference}).`,
          grossAmount: breakdown.grossAmount,
          netAmount: breakdown.netAmount,
          taxAmount: breakdown.taxAmount,
        };
      }
    }

    // 2–4. Catalogue TaxRules: item-category -> keyword -> vertical default
    const verifiedRules = await this.prisma.db.taxRule.findMany({
      where: {
        status: TaxCatalogStatus.VERIFIED,
        effectiveFrom: { lte: asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
        taxCategory: {
          status: TaxCatalogStatus.VERIFIED,
          effectiveFrom: { lte: asOf },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
        },
      },
      orderBy: [{ precedence: 'asc' }, { effectiveFrom: 'desc' }],
      include: { taxCategory: true },
    });

    const itemCat = (
      line.itemCategory ??
      (await this.findMasterItemCategoryName(organizationId, line)) ??
      ''
    )
      .trim()
      .toLowerCase();
    const itemName = (line.itemName ?? '').trim().toLowerCase();

    const matchedRule = this.pickBestRule(
      verifiedRules,
      vertical,
      itemCat,
      itemName,
    );

    if (matchedRule) {
      const { rule, source, reason } = matchedRule;
      const category = rule.taxCategory;
      const breakdown = calculateTax(
        lineAmount,
        category.rate,
        pricesIncludeTax,
      );
      return {
        vatRegistered: true,
        turnoverTaxRegistered,
        pricesIncludeTax,
        categoryId: category.id,
        categoryCode: category.code,
        categoryName: category.name,
        kind: category.kind,
        rate: category.rate,
        taxRuleId: rule.id,
        source,
        needsReview: false,
        requiresCategorySelection: false,
        reasonText: reason,
        grossAmount: breakdown.grossAmount,
        netAmount: breakdown.netAmount,
        taxAmount: breakdown.taxAmount,
      };
    }

    // 5. Organisation default fallback (marks line needsReview = true)
    if (registration?.defaultTaxCategoryId) {
      const defaultCat = await this.findVerifiedEffectiveCategory(
        registration.defaultTaxCategoryId,
        asOf,
      );
      if (defaultCat) {
        const breakdown = calculateTax(
          lineAmount,
          defaultCat.rate,
          pricesIncludeTax,
        );
        return {
          vatRegistered: true,
          turnoverTaxRegistered,
          pricesIncludeTax,
          categoryId: defaultCat.id,
          categoryCode: defaultCat.code,
          categoryName: defaultCat.name,
          kind: defaultCat.kind,
          rate: defaultCat.rate,
          taxRuleId: null,
          source: 'org_default_needs_review',
          needsReview: true,
          requiresCategorySelection: false,
          reasonText: `Used organisation default ${defaultCat.code}; item is unclassified and marked needs review.`,
          grossAmount: breakdown.grossAmount,
          netAmount: breakdown.netAmount,
          taxAmount: breakdown.taxAmount,
        };
      }
    }

    // 6. No default & no category on a VAT-registered org -> require selection
    const zeroBreakdown = calculateTax(lineAmount, 0, pricesIncludeTax);
    return {
      vatRegistered: true,
      turnoverTaxRegistered,
      pricesIncludeTax,
      categoryId: null,
      categoryCode: null,
      categoryName: null,
      kind: null,
      rate: new Prisma.Decimal(0),
      taxRuleId: null,
      source: 'unclassified',
      needsReview: true,
      requiresCategorySelection: true,
      reasonText:
        'Unclassified item with no verified organisation default VAT category. Select a tax category before completing the sale.',
      grossAmount: zeroBreakdown.grossAmount,
      netAmount: zeroBreakdown.netAmount,
      taxAmount: zeroBreakdown.taxAmount,
    };
  }

  /** Convenience helper that throws BadRequestException when category selection is required. */
  async resolveOrRequireCategory(
    organizationId: string,
    line: ResolveTaxLineInput,
    asOf = new Date(),
  ): Promise<ResolvedLineTax> {
    const resolved = await this.resolveTax(organizationId, line, asOf);
    if (resolved.requiresCategorySelection) {
      throw new BadRequestException(resolved.reasonText);
    }
    return resolved;
  }

  private computeLineBaseAmount(line: ResolveTaxLineInput): Prisma.Decimal {
    let base: Prisma.Decimal;
    if (line.total !== undefined) {
      base = toDecimal(line.total);
    } else if (line.quantity !== undefined && line.unitPrice !== undefined) {
      base = toDecimal(line.quantity).mul(toDecimal(line.unitPrice));
    } else {
      base = new Prisma.Decimal(0);
    }

    if (line.discountAmount !== undefined) {
      base = base.minus(toDecimal(line.discountAmount));
    }

    return base.lt(0) ? new Prisma.Decimal(0) : base;
  }

  private async findMasterCategoryId(
    organizationId: string,
    line: ResolveTaxLineInput,
  ): Promise<string | null> {
    if (line.inventoryItemId) {
      const item = await this.prisma.db.inventoryItem.findFirst({
        where: { id: line.inventoryItemId, organizationId },
        select: {
          taxCategoryId: true,
          product: { select: { taxCategoryId: true } },
        },
      });
      if (item?.taxCategoryId) return item.taxCategoryId;
      if (item?.product?.taxCategoryId) return item.product.taxCategoryId;
    }
    if (line.productId) {
      const product = await this.prisma.db.product.findFirst({
        where: { id: line.productId, organizationId },
        select: { taxCategoryId: true },
      });
      if (product?.taxCategoryId) return product.taxCategoryId;
    }
    if (line.roomId) {
      const room = await this.prisma.db.room.findFirst({
        where: { id: line.roomId, organizationId },
        select: { taxCategoryId: true },
      });
      if (room?.taxCategoryId) return room.taxCategoryId;
    }
    if (line.servicePlanId) {
      const plan = await this.prisma.db.servicePlan.findFirst({
        where: { id: line.servicePlanId, organizationId },
        select: { taxCategoryId: true },
      });
      if (plan?.taxCategoryId) return plan.taxCategoryId;
    }
    if (line.feeStructureId) {
      const fee = await this.prisma.db.feeStructure.findFirst({
        where: { id: line.feeStructureId, organizationId },
        select: { taxCategoryId: true },
      });
      if (fee?.taxCategoryId) return fee.taxCategoryId;
    }
    return null;
  }

  private async findMasterItemCategoryName(
    organizationId: string,
    line: ResolveTaxLineInput,
  ): Promise<string | null> {
    if (line.inventoryItemId) {
      const item = await this.prisma.db.inventoryItem.findFirst({
        where: { id: line.inventoryItemId, organizationId },
        select: { category: true, product: { select: { category: true } } },
      });
      return item?.category ?? item?.product?.category ?? null;
    }
    if (line.productId) {
      const product = await this.prisma.db.product.findFirst({
        where: { id: line.productId, organizationId },
        select: { category: true },
      });
      return product?.category ?? null;
    }
    return null;
  }

  private async findVerifiedEffectiveCategory(
    categoryId: string,
    asOf: Date,
  ): Promise<TaxCategory | null> {
    const category = await this.prisma.db.taxCategory.findUnique({
      where: { id: categoryId },
    });
    if (!category) return null;
    if (category.status !== TaxCatalogStatus.VERIFIED) return null;
    if (category.effectiveFrom > asOf) return null;
    if (category.effectiveTo && category.effectiveTo <= asOf) return null;
    return category;
  }

  private pickBestRule(
    rules: Array<TaxRule & { taxCategory: TaxCategory }>,
    vertical: string,
    itemCategory: string,
    itemName: string,
  ): {
    rule: TaxRule & { taxCategory: TaxCategory };
    source: TaxResolutionSource;
    reason: string;
  } | null {
    const matchesVertical = (r: TaxRule) =>
      !r.scopeVertical || r.scopeVertical.toUpperCase() === vertical;

    // Priority 1: Item-category rule
    if (itemCategory) {
      const catRule = rules.find(
        (r) =>
          matchesVertical(r) &&
          r.scopeCategory &&
          r.scopeCategory.trim().toLowerCase() === itemCategory,
      );
      if (catRule) {
        return {
          rule: catRule,
          source: 'item_category_rule',
          reason: `Matched item-category rule for "${catRule.scopeCategory}" -> ${catRule.taxCategory.code}.`,
        };
      }
    }

    // Priority 2: Keyword rule
    if (itemName) {
      const kwRule = rules.find(
        (r) =>
          matchesVertical(r) &&
          r.keyword &&
          itemName.includes(r.keyword.trim().toLowerCase()),
      );
      if (kwRule) {
        return {
          rule: kwRule,
          source: 'keyword_rule',
          reason: `Matched keyword rule "${kwRule.keyword}" -> ${kwRule.taxCategory.code}.`,
        };
      }
    }

    // Priority 3: Vertical default rule
    if (vertical) {
      const vertRule = rules.find(
        (r) =>
          r.scopeVertical &&
          r.scopeVertical.toUpperCase() === vertical &&
          !r.scopeCategory &&
          !r.keyword,
      );
      if (vertRule) {
        return {
          rule: vertRule,
          source: 'vertical_default_rule',
          reason: `Matched vertical default rule for ${vertical} -> ${vertRule.taxCategory.code}.`,
        };
      }
    }

    return null;
  }
}
