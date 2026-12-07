import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TaxAssignmentSource, TaxCatalogStatus } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface ClassificationSuggestion {
  taxCategoryId: string;
  taxCategoryCode: string;
  taxCategoryName: string;
  rate: number;
  itemClassificationCode: string | null;
  itemClassificationName: string | null;
  confidence: number;
  autoApplyEligible: boolean;
  needsReview: boolean;
  reason: string;
}

export const AUTO_APPLY_CONFIDENCE_THRESHOLD = 0.85;

@Injectable()
export class TaxClassificationService {
  constructor(private readonly prisma: PrismaService) {}

  async suggestForItem(input: {
    name: string;
    category?: string | null;
    vertical?: string | null;
  }): Promise<ClassificationSuggestion[]> {
    const queryName = input.name.trim().toLowerCase();
    const queryCategory = (input.category ?? '').trim().toLowerCase();
    const vertical = (input.vertical ?? '').trim().toUpperCase();
    const now = new Date();

    const [rules, classifications] = await Promise.all([
      this.prisma.db.taxRule.findMany({
        where: {
          status: TaxCatalogStatus.VERIFIED,
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          taxCategory: {
            status: TaxCatalogStatus.VERIFIED,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
        },
        include: { taxCategory: true },
        orderBy: [{ precedence: 'asc' }],
      }),
      queryName
        ? this.prisma.db.itemClassification.findMany({
            where: {
              OR: queryName
                .split(/\s+/)
                .filter((t) => t.length >= 3)
                .slice(0, 4)
                .map((token) => ({
                  name: { contains: token, mode: 'insensitive' as const },
                })),
            },
            take: 10,
          })
        : Promise.resolve([]),
    ]);

    const topUnspsc = classifications[0] ?? null;
    const suggestions: ClassificationSuggestion[] = [];
    const seenCat = new Set<string>();

    for (const rule of rules) {
      if (
        rule.scopeVertical &&
        vertical &&
        rule.scopeVertical.toUpperCase() !== vertical
      ) {
        continue;
      }

      let confidence = 0;
      let reason = '';

      if (
        rule.scopeCategory &&
        queryCategory &&
        rule.scopeCategory.trim().toLowerCase() === queryCategory
      ) {
        confidence = 0.92;
        reason = `Category "${rule.scopeCategory}" matches verified rule`;
      } else if (
        rule.keyword &&
        queryName.includes(rule.keyword.trim().toLowerCase())
      ) {
        confidence = 0.88;
        reason = `Keyword "${rule.keyword}" matches verified rule`;
      } else if (
        rule.scopeVertical &&
        !rule.scopeCategory &&
        !rule.keyword &&
        rule.scopeVertical.toUpperCase() === vertical
      ) {
        confidence = 0.65;
        reason = `Vertical default for ${vertical} (confirm before relying)`;
      }

      if (confidence > 0 && !seenCat.has(rule.taxCategoryId)) {
        seenCat.add(rule.taxCategoryId);
        suggestions.push({
          taxCategoryId: rule.taxCategory.id,
          taxCategoryCode: rule.taxCategory.code,
          taxCategoryName: rule.taxCategory.name,
          rate: Number(rule.taxCategory.rate),
          itemClassificationCode: topUnspsc?.code ?? null,
          itemClassificationName: topUnspsc?.name ?? null,
          confidence,
          autoApplyEligible: confidence >= AUTO_APPLY_CONFIDENCE_THRESHOLD,
          needsReview: confidence < AUTO_APPLY_CONFIDENCE_THRESHOLD,
          reason,
        });
      }
    }

    suggestions.sort((a, b) => b.confidence - a.confidence);
    return suggestions.slice(0, 5);
  }

  async confirmClassification(input: {
    organizationId: string;
    targetType: 'product' | 'inventoryItem' | 'room' | 'servicePlan' | 'feeStructure';
    targetId: string;
    taxCategoryId: string;
    itemClassificationCode?: string | null;
    userId: string;
  }) {
    const category = await this.prisma.db.taxCategory.findUnique({
      where: { id: input.taxCategoryId },
    });
    if (!category || category.status !== TaxCatalogStatus.VERIFIED) {
      throw new BadRequestException(
        'Selected tax category must exist and be verified',
      );
    }

    const now = new Date();
    switch (input.targetType) {
      case 'product': {
        const res = await this.prisma.db.product.updateMany({
          where: { id: input.targetId, organizationId: input.organizationId },
          data: {
            taxCategoryId: category.id,
            taxSource: TaxAssignmentSource.EXPLICIT,
            ...(input.itemClassificationCode !== undefined && {
              itemClassificationCode: input.itemClassificationCode,
            }),
            taxConfirmedById: input.userId,
            taxConfirmedAt: now,
          },
        });
        if (res.count === 0) throw new NotFoundException('Product not found');
        break;
      }
      case 'inventoryItem': {
        const res = await this.prisma.db.inventoryItem.updateMany({
          where: { id: input.targetId, organizationId: input.organizationId },
          data: {
            taxCategoryId: category.id,
            taxSource: TaxAssignmentSource.EXPLICIT,
            ...(input.itemClassificationCode !== undefined && {
              itemClassificationCode: input.itemClassificationCode,
            }),
            taxConfirmedById: input.userId,
            taxConfirmedAt: now,
          },
        });
        if (res.count === 0) throw new NotFoundException('Inventory item not found');
        break;
      }
      case 'room': {
        const res = await this.prisma.db.room.updateMany({
          where: { id: input.targetId, organizationId: input.organizationId },
          data: {
            taxCategoryId: category.id,
            taxSource: TaxAssignmentSource.EXPLICIT,
            ...(input.itemClassificationCode !== undefined && {
              itemClassificationCode: input.itemClassificationCode,
            }),
          },
        });
        if (res.count === 0) throw new NotFoundException('Room not found');
        break;
      }
      case 'servicePlan': {
        const res = await this.prisma.db.servicePlan.updateMany({
          where: { id: input.targetId, organizationId: input.organizationId },
          data: {
            taxCategoryId: category.id,
            taxSource: TaxAssignmentSource.EXPLICIT,
            ...(input.itemClassificationCode !== undefined && {
              itemClassificationCode: input.itemClassificationCode,
            }),
          },
        });
        if (res.count === 0) throw new NotFoundException('Service plan not found');
        break;
      }
      case 'feeStructure': {
        const res = await this.prisma.db.feeStructure.updateMany({
          where: { id: input.targetId, organizationId: input.organizationId },
          data: {
            taxCategoryId: category.id,
            taxSource: TaxAssignmentSource.EXPLICIT,
            ...(input.itemClassificationCode !== undefined && {
              itemClassificationCode: input.itemClassificationCode,
            }),
          },
        });
        if (res.count === 0) throw new NotFoundException('Fee structure not found');
        break;
      }
    }

    return {
      updated: true,
      targetType: input.targetType,
      targetId: input.targetId,
      taxCategoryId: category.id,
      taxCategoryCode: category.code,
      taxConfirmedAt: now,
    };
  }

  async listNeedsReviewItems(organizationId: string) {
    const [products, rooms, servicePlans] = await Promise.all([
      this.prisma.db.product.findMany({
        where: {
          organizationId,
          OR: [
            { taxCategoryId: null },
            { taxSource: TaxAssignmentSource.NEEDS_REVIEW },
          ],
        },
        select: {
          id: true,
          name: true,
          category: true,
          taxCategoryId: true,
          taxSource: true,
          itemClassificationCode: true,
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.room.findMany({
        where: {
          organizationId,
          isActive: true,
          OR: [
            { taxCategoryId: null },
            { taxSource: TaxAssignmentSource.NEEDS_REVIEW },
          ],
        },
        select: {
          id: true,
          name: true,
          type: true,
          taxCategoryId: true,
          taxSource: true,
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.servicePlan.findMany({
        where: {
          organizationId,
          isActive: true,
          OR: [
            { taxCategoryId: null },
            { taxSource: TaxAssignmentSource.NEEDS_REVIEW },
          ],
        },
        select: {
          id: true,
          name: true,
          connectionType: true,
          taxCategoryId: true,
          taxSource: true,
        },
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      products,
      rooms,
      servicePlans,
      totalUnclassified:
        products.length + rooms.length + servicePlans.length,
    };
  }

  async bulkClassifyProducts(input: {
    organizationId: string;
    productIds: string[];
    taxCategoryId: string;
    userId: string;
  }) {
    const category = await this.prisma.db.taxCategory.findUnique({
      where: { id: input.taxCategoryId },
    });
    if (!category || category.status !== TaxCatalogStatus.VERIFIED) {
      throw new BadRequestException(
        'Selected tax category must exist and be verified',
      );
    }

    const now = new Date();
    const res = await this.prisma.db.product.updateMany({
      where: {
        organizationId: input.organizationId,
        id: { in: input.productIds },
      },
      data: {
        taxCategoryId: category.id,
        taxSource: TaxAssignmentSource.EXPLICIT,
        taxConfirmedById: input.userId,
        taxConfirmedAt: now,
      },
    });

    return { updatedCount: res.count, taxCategoryId: category.id };
  }
}
