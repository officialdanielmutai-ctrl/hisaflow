import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockAnalyticsService } from './stock-analytics.service';

export type StockAlertKind = 'NEAR_EXPIRY' | 'LOW_COVER' | 'DEAD_STOCK' | 'PROJECTED_WASTE';

export interface StockAlert {
  kind: StockAlertKind;
  itemId: string;
  itemName: string;
  lotId?: string;
  batchNumber?: string;
  expiryDate?: string;
  daysLeft?: number;
  quantity?: number;
  daysOfCover?: number | null;
  reorderPoint?: number;
  value?: number;
  message: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NEAR_EXPIRY_DAYS = 30;
const SAFETY_DAYS = 3;
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Layer 7 — computed stock alerts (read-only):
 *  - NEAR_EXPIRY: lots with stock expiring within 30 days
 *  - LOW_COVER: variant days of cover below lead time + 3 safety days
 *  - DEAD_STOCK: stock exists and no SALE in 60 days
 *  - PROJECTED_WASTE: FEFO walk — units a lot cannot sell before expiry × cost
 */
@Injectable()
export class StockAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: StockAnalyticsService,
  ) {}

  async list(organizationId: string, userId?: string) {
    const now = new Date();
    const today = new Date(now);
    const start30 = new Date(now.getTime() - 30 * DAY_MS);
    const start60 = new Date(now.getTime() - 60 * DAY_MS);
    const includeFinance = await this.analytics.hasFinanceVisibility(organizationId, userId);

    const [items, units30Rows, sales60Rows, lots] = await Promise.all([
      this.prisma.db.inventoryItem.findMany({
        where: { organizationId, isActive: true },
        select: {
          id: true,
          name: true,
          quantity: true,
          unit: true,
          reorderThreshold: true,
          leadTimeDays: true,
          costPrice: true,
          trackingMode: true,
        },
      }),
      this.prisma.db.inventoryTransaction.groupBy({
        by: ['itemId'],
        where: { organizationId, type: 'SALE', createdAt: { gte: start30 } },
        _sum: { quantityChange: true },
      }),
      this.prisma.db.inventoryTransaction.findMany({
        where: { organizationId, type: 'SALE', createdAt: { gte: start60 } },
        select: { itemId: true },
        distinct: ['itemId'],
      }),
      this.prisma.db.stockBatch.findMany({
        where: { organizationId, quantity: { gt: 0 }, expiryDate: { not: null }, status: 'ACTIVE' },
        orderBy: { expiryDate: 'asc' },
        select: {
          id: true,
          inventoryItemId: true,
          batchNumber: true,
          quantity: true,
          expiryDate: true,
          unitCost: true,
          costPrice: true,
        },
      }),
    ]);

    const units30 = new Map<string, number>();
    for (const row of units30Rows) {
      units30.set(row.itemId, Math.abs(Number(row._sum.quantityChange ?? 0)));
    }
    const sold60 = new Set(sales60Rows.map((row) => row.itemId));
    const lotsByItem = new Map<string, typeof lots>();
    for (const lot of lots) {
      const bucket = lotsByItem.get(lot.inventoryItemId) ?? [];
      bucket.push(lot);
      lotsByItem.set(lot.inventoryItemId, bucket);
    }
    const itemName = new Map(items.map((item) => [item.id, item.name]));

    const alerts: StockAlert[] = [];

    for (const lot of lots) {
      if (!lot.expiryDate) continue;
      const expiry = new Date(lot.expiryDate);
      const daysLeft = Math.ceil((expiry.getTime() - now.getTime()) / DAY_MS);
      if (daysLeft > NEAR_EXPIRY_DAYS) continue;
      const qty = round2(Number(lot.quantity));
      const cost = Number(lot.unitCost ?? lot.costPrice ?? 0);
      alerts.push({
        kind: 'NEAR_EXPIRY',
        itemId: lot.inventoryItemId,
        itemName: itemName.get(lot.inventoryItemId) ?? 'Unknown item',
        lotId: lot.id,
        batchNumber: lot.batchNumber,
        expiryDate: expiry.toISOString(),
        daysLeft,
        quantity: qty,
        ...(includeFinance ? { value: round2(qty * cost) } : {}),
        message:
          daysLeft < 0
            ? `Lot ${lot.batchNumber} expired ${Math.abs(daysLeft)} day(s) ago with ${qty} left`
            : `Lot ${lot.batchNumber} expires in ${daysLeft} day(s) with ${qty} left`,
      });
    }

    for (const item of items) {
      const onHand = Number(item.quantity);
      const units = units30.get(item.id) ?? 0;
      const velocity = units / 30;
      const lead = item.leadTimeDays ?? 3;
      const reorderPoint = velocity * (lead + SAFETY_DAYS);
      const daysOfCover = velocity > 0 ? round2(onHand / velocity) : null;

      if (onHand > 0 && velocity > 0 && onHand <= reorderPoint) {
        alerts.push({
          kind: 'LOW_COVER',
          itemId: item.id,
          itemName: item.name,
          quantity: round2(onHand),
          daysOfCover,
          reorderPoint: round2(reorderPoint),
          message: `${item.name}: about ${daysOfCover ?? 0} day(s) of cover left (reorder at ${round2(reorderPoint)} ${item.unit}).`,
        });
      }

      if (onHand > 0 && !sold60.has(item.id)) {
        alerts.push({
          kind: 'DEAD_STOCK',
          itemId: item.id,
          itemName: item.name,
          quantity: round2(onHand),
          daysOfCover: null,
          message: `${item.name}: ${round2(onHand)} ${item.unit} on hand with no sales in 60 days.`,
        });
      }

      const itemLots = lotsByItem.get(item.id) ?? [];
      if (itemLots.length === 0) continue;
      // FEFO walk: by a lot's expiry the variant can have sold velocity × days;
      // earlier lots consume that capacity first; the rest of this lot is
      // projected to expire unsold.
      let consumedByEarlierLots = 0;
      let wasteQuantity = 0;
      let wasteValue = 0;
      for (const lot of itemLots) {
        if (!lot.expiryDate) continue;
        const expiry = new Date(lot.expiryDate);
        const daysLeft = Math.max(0, Math.ceil((expiry.getTime() - now.getTime()) / DAY_MS));
        const lotQty = Number(lot.quantity);
        const capacity = velocity * daysLeft;
        const canTakeFromThisLot = Math.max(0, capacity - consumedByEarlierLots);
        const usedByThisLot = Math.min(lotQty, canTakeFromThisLot);
        consumedByEarlierLots += usedByThisLot;
        const wasted = Math.max(0, lotQty - usedByThisLot);
        wasteQuantity += wasted;
        wasteValue += wasted * Number(lot.unitCost ?? lot.costPrice ?? 0);
      }
      if (wasteQuantity > 0) {
        alerts.push({
          kind: 'PROJECTED_WASTE',
          itemId: item.id,
          itemName: item.name,
          quantity: round2(wasteQuantity),
          ...(includeFinance ? { value: round2(wasteValue) } : {}),
          message: `${item.name}: about ${round2(wasteQuantity)} ${item.unit} projected to expire before it can sell.`,
        });
      }
    }

    const order: Record<StockAlertKind, number> = {
      NEAR_EXPIRY: 0,
      LOW_COVER: 1,
      DEAD_STOCK: 2,
      PROJECTED_WASTE: 3,
    };
    alerts.sort((a, b) => order[a.kind] - order[b.kind]);
    return {
      generatedAt: now.toISOString(),
      includeFinance,
      counts: {
        nearExpiry: alerts.filter((a) => a.kind === 'NEAR_EXPIRY').length,
        lowCover: alerts.filter((a) => a.kind === 'LOW_COVER').length,
        deadStock: alerts.filter((a) => a.kind === 'DEAD_STOCK').length,
        projectedWaste: alerts.filter((a) => a.kind === 'PROJECTED_WASTE').length,
      },
      alerts,
    };
  }
}
