import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface BackfillLotPlan {
  batchNumber: string;
  expiryDate: string | null;
  quantity: number;
  unitCost: number | null;
}

export interface BackfillItemPlan {
  itemId: string;
  name: string;
  currentQuantity: number;
  currentTrackingMode: string;
  targetTrackingMode: 'LOT' | 'LOT_EXPIRY';
  existingLotCount: number;
  existingLotTotal: number;
  lotsToCreate: BackfillLotPlan[];
}

export interface BackfillDifference {
  itemId: string;
  name: string;
  reason: string;
  quantity: number;
  batchTotal: number;
  difference: number;
}

/**
 * Layer 2 — opening-lot backfill with a dry-run preview (never destructive).
 *
 * CHEMIST organisations get LOT_EXPIRY tracking: existing StockBatch rows are
 * kept exactly as they are, and one opening lot is created for the difference
 * between the variant quantity and the existing batch total (so lots add up to
 * the variant total exactly). A negative difference (batches exceed quantity)
 * is reported as an unexplained difference and the item is skipped.
 */
@Injectable()
export class StockBackfillService {
  constructor(private readonly prisma: PrismaService) {}

  async preview(organizationId: string) {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    if (!org) throw new NotFoundException('Organisation not found');

    const targetTrackingMode: 'LOT_EXPIRY' | null = [
      'CHEMIST',
      'DUKA',
      'MINI_MART',
    ].includes(org.businessType)
      ? 'LOT_EXPIRY'
      : null;

    if (!targetTrackingMode) {
      return {
        organizationId,
        eligible: false,
        targetTrackingMode: null,
        items: [] as BackfillItemPlan[],
        differences: [] as BackfillDifference[],
      };
    }

    const [items, batches] = await Promise.all([
      this.prisma.db.inventoryItem.findMany({
        where: { organizationId, isActive: true },
        select: {
          id: true,
          name: true,
          quantity: true,
          trackingMode: true,
          costPrice: true,
          expiryDate: true,
          batchNumber: true,
        },
      }),
      this.prisma.db.stockBatch.findMany({
        where: { organizationId },
        select: { id: true, inventoryItemId: true, quantity: true },
      }),
    ]);

    const batchesByItem = new Map<string, typeof batches>();
    for (const batch of batches) {
      const list = batchesByItem.get(batch.inventoryItemId) ?? [];
      list.push(batch);
      batchesByItem.set(batch.inventoryItemId, list);
    }

    const planned: BackfillItemPlan[] = [];
    const differences: BackfillDifference[] = [];

    for (const item of items) {
      const existing = batchesByItem.get(item.id) ?? [];
      const existingTotal = existing.reduce(
        (sum, batch) => sum + Number(batch.quantity),
        0,
      );
      const quantity = Number(item.quantity);
      const difference = Math.round((quantity - existingTotal) * 1000) / 1000;

      if (difference < -0.0005) {
        differences.push({
          itemId: item.id,
          name: item.name,
          reason: 'Batch total exceeds variant quantity',
          quantity,
          batchTotal: existingTotal,
          difference,
        });
        continue;
      }

      const lotsToCreate: BackfillLotPlan[] = [];
      if (difference > 0.0005) {
        lotsToCreate.push({
          batchNumber:
            item.batchNumber?.trim() ||
            (existing.length > 0 ? 'UNTRACKED-OPENING' : 'OPENING'),
          expiryDate: item.expiryDate ? item.expiryDate.toISOString() : null,
          quantity: difference,
          unitCost: item.costPrice !== null ? Number(item.costPrice) : null,
        });
      }

      planned.push({
        itemId: item.id,
        name: item.name,
        currentQuantity: quantity,
        currentTrackingMode: item.trackingMode,
        targetTrackingMode,
        existingLotCount: existing.length,
        existingLotTotal: existingTotal,
        lotsToCreate,
      });
    }

    return {
      organizationId,
      eligible: true,
      targetTrackingMode,
      items: planned,
      differences,
    };
  }

  async apply(organizationId: string) {
    const plan = await this.preview(organizationId);
    if (!plan.eligible) return { ...plan, applied: 0 };

    return this.prisma.db.$transaction(async (tx) => {
      for (const item of plan.items as BackfillItemPlan[]) {
        if (item.currentTrackingMode === 'NONE') {
          await tx.inventoryItem.update({
            where: { id: item.itemId },
            data: { trackingMode: item.targetTrackingMode },
          });
        }
        // Normalise existing legacy batches: quantityReceived defaults to what
        // is still remaining when it was never recorded.
        const missingReceived = await tx.stockBatch.findMany({
          where: {
            organizationId,
            inventoryItemId: item.itemId,
            quantityReceived: null,
          },
          select: { id: true, quantity: true },
        });
        for (const lot of missingReceived) {
          await tx.stockBatch.update({
            where: { id: lot.id },
            data: { quantityReceived: lot.quantity },
          });
        }
        for (const lot of item.lotsToCreate) {
          await tx.stockBatch.create({
            data: {
              organizationId,
              inventoryItemId: item.itemId,
              batchNumber: lot.batchNumber,
              expiryDate: lot.expiryDate ? new Date(lot.expiryDate) : null,
              quantity: new Prisma.Decimal(lot.quantity),
              quantityReceived: new Prisma.Decimal(lot.quantity),
              unitCost: lot.unitCost,
              costPrice: lot.unitCost,
              status: 'ACTIVE',
              note: 'Backfill opening lot',
            },
          });
        }
      }
      return { ...plan, applied: plan.items.length };
    });
  }
}
