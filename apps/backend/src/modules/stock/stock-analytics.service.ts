import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import {
  AppPermission,
  computeEffectivePermissions,
} from '../../core/constants/permissions.constant';
import { computePackLevelBaseQuantities } from './pack-levels';

const EAT_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const round2 = (value: number) => Math.round(value * 100) / 100;
const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Midnight in Africa/Nairobi (UTC+3, no DST) expressed as a UTC instant. */
function eatMidnight(now: Date): Date {
  const shifted = new Date(now.getTime() + EAT_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - EAT_MS);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export type PeriodKey = 'today' | '7d' | '30d' | '90d';

export interface StockSaleRow {
  itemId: string;
  quantityChange: unknown;
  netRevenue: unknown;
  costOfGoods: unknown;
  createdAt: Date;
  isEstimated: boolean;
}

interface PeriodSummary {
  unitsSold: number;
  revenue: number;
  costOfGoods: number;
  grossProfit: number;
  marginPct: number | null;
  averageDailySales: number;
  includesEstimated: boolean;
}

export interface StockPeriodMetrics extends PeriodSummary {
  key: PeriodKey;
  days: number;
  start: string;
  end: string;
  previous: PeriodSummary | null;
  changePct: { unitsSold: number | null; revenue: number | null; grossProfit: number | null };
}

function summarize(rows: StockSaleRow[], days: number): PeriodSummary {
  let units = 0;
  let revenue = 0;
  let cost = 0;
  let estimated = false;
  for (const row of rows) {
    units += Math.abs(Number(row.quantityChange ?? 0));
    revenue += Number(row.netRevenue ?? 0);
    cost += Number(row.costOfGoods ?? 0);
    if (row.isEstimated || row.netRevenue === null || row.netRevenue === undefined) {
      estimated = true;
    }
  }
  units = round3(units);
  revenue = round2(revenue);
  cost = round2(cost);
  const grossProfit = round2(revenue - cost);
  return {
    unitsSold: units,
    revenue,
    costOfGoods: cost,
    grossProfit,
    marginPct: revenue > 0 ? round2((grossProfit / revenue) * 100) : null,
    averageDailySales: round3(units / days),
    includesEstimated: estimated,
  };
}

function changePct(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return round2(((current - previous) / previous) * 100);
}

function stripFinance(summary: PeriodSummary | null) {
  if (!summary) return null;
  return {
    unitsSold: summary.unitsSold,
    averageDailySales: summary.averageDailySales,
    includesEstimated: summary.includesEstimated,
  };
}

/** Staff responses omit cost, margin, profit, revenue and their comparisons. */
function redactPeriods(
  periods: Record<PeriodKey, StockPeriodMetrics>,
): Record<PeriodKey, StockPeriodMetrics> {
  const result = {} as Record<PeriodKey, StockPeriodMetrics>;
  for (const key of ['today', '7d', '30d', '90d'] as PeriodKey[]) {
    const period = periods[key];
    result[key] = {
      key: period.key,
      days: period.days,
      start: period.start,
      end: period.end,
      unitsSold: period.unitsSold,
      averageDailySales: period.averageDailySales,
      includesEstimated: period.includesEstimated,
      changePct: {
        unitsSold: period.changePct.unitsSold,
        revenue: null,
        grossProfit: null,
      },
    } as unknown as StockPeriodMetrics;
  }
  return result;
}

@Injectable()
export class StockAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  /** OWNER/MANAGER baseline plus explicit grants; staff get no cost or margin. */
  async hasFinanceVisibility(organizationId: string, userId?: string): Promise<boolean> {
    if (!userId) return false;
    const membership = await this.prisma.db.orgMembership.findFirst({
      where: { userId, organizationId },
      select: { role: true, grantedPermissions: true, revokedPermissions: true },
    });
    if (!membership) return false;
    const permissions = computeEffectivePermissions(
      membership.role,
      membership.grantedPermissions ?? [],
      membership.revokedPermissions ?? [],
    );
    return permissions.includes(AppPermission.canViewFinance);
  }

  private periodRows(
    rows: StockSaleRow[],
    start: Date,
    end: Date,
  ): StockSaleRow[] {
    return rows.filter(
      (row) =>
        row.createdAt.getTime() >= start.getTime() &&
        row.createdAt.getTime() < end.getTime(),
    );
  }

  private buildPeriods(rows: StockSaleRow[], now: Date): Record<PeriodKey, StockPeriodMetrics> {
    const today = eatMidnight(now);
    const definitions: Array<{
      key: PeriodKey;
      days: number;
      start: Date;
      previousStart: Date;
    }> = [
      { key: 'today', days: 1, start: today, previousStart: addDays(today, -1) },
      { key: '7d', days: 7, start: addDays(today, -6), previousStart: addDays(today, -13) },
      { key: '30d', days: 30, start: addDays(today, -29), previousStart: addDays(today, -59) },
      { key: '90d', days: 90, start: addDays(today, -89), previousStart: addDays(today, -179) },
    ];
    const result = {} as Record<PeriodKey, StockPeriodMetrics>;
    for (const definition of definitions) {
      const currentRows = this.periodRows(rows, definition.start, now);
      const previousEnd = definition.start;
      const previousRows = this.periodRows(
        rows,
        definition.previousStart,
        previousEnd,
      );
      const current = summarize(currentRows, definition.days);
      const previous = summarize(previousRows, definition.days);
      result[definition.key] = {
        key: definition.key,
        days: definition.days,
        start: definition.start.toISOString(),
        end: now.toISOString(),
        ...current,
        previous,
        changePct: {
          unitsSold: changePct(current.unitsSold, previous.unitsSold),
          revenue: changePct(current.revenue, previous.revenue),
          grossProfit: changePct(current.grossProfit, previous.grossProfit),
        },
      };
    }
    return result;
  }

  private async loadSales(
    organizationId: string,
    variantIds: string[],
    since: Date,
  ): Promise<StockSaleRow[]> {
    if (variantIds.length === 0) return [];
    const rows = await this.prisma.db.inventoryTransaction.findMany({
      where: {
        organizationId,
        itemId: { in: variantIds },
        type: 'SALE',
        createdAt: { gte: since },
      },
      select: {
        itemId: true,
        quantityChange: true,
        netRevenue: true,
        costOfGoods: true,
        createdAt: true,
        isEstimated: true,
      },
    });
    return rows as StockSaleRow[];
  }

  private async productIdsByVariant(organizationId: string): Promise<Map<string, string | null>> {
    const items = await this.prisma.db.inventoryItem.findMany({
      where: { organizationId },
      select: { id: true, productId: true },
    });
    return new Map(items.map((item) => [item.id, item.productId]));
  }

  private async revenueByProduct90d(organizationId: string, since: Date) {
    const [sales, items, products] = await Promise.all([
      this.prisma.db.inventoryTransaction.findMany({
        where: { organizationId, type: 'SALE', createdAt: { gte: since } },
        select: { itemId: true, netRevenue: true, quantityChange: true },
      }),
      this.productIdsByVariant(organizationId),
      this.prisma.db.product.findMany({
        where: { organizationId },
        select: { id: true },
      }),
    ]);
    const revenue = new Map<string, number>();
    const units = new Map<string, number>();
    for (const sale of sales) {
      const productId = items.get(sale.itemId);
      if (!productId) continue;
      revenue.set(productId, (revenue.get(productId) ?? 0) + Number(sale.netRevenue ?? 0));
      units.set(productId, (units.get(productId) ?? 0) + Math.abs(Number(sale.quantityChange ?? 0)));
    }
    const ranked = products
      .map((product) => ({ productId: product.id, revenue: round2(revenue.get(product.id) ?? 0) }))
      .sort((a, b) => b.revenue - a.revenue);
    const total = ranked.reduce((sum, entry) => sum + entry.revenue, 0);
    let cumulative = 0;
    const classes = new Map<string, string>();
    for (const entry of ranked) {
      const cls =
        total <= 0
          ? 'C'
          : cumulative < 0.8 * total
            ? 'A'
            : cumulative < 0.95 * total
              ? 'B'
              : 'C';
      classes.set(entry.productId, cls);
      cumulative += entry.revenue;
    }
    return { revenue, units, ranked, classes, total };
  }

  async productPerformance(
    organizationId: string,
    productId: string,
    userId?: string,
  ) {
    const product = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId },
      include: {
        variants: {
          select: {
            id: true,
            name: true,
            unit: true,
            quantity: true,
            reorderThreshold: true,
            leadTimeDays: true,
            trackingMode: true,
            sellingPrice: true,
            costPrice: true,
            packaging: {
              select: {
                id: true,
                name: true,
                quantityPerUnit: true,
                parentLevelId: true,
                unitsPerParent: true,
                canSell: true,
                canBuy: true,
                canCount: true,
                barcode: true,
                sellingPrice: true,
              },
            },
          },
        },
      },
    });
    if (!product) throw new NotFoundException('Product not found');

    const includeFinance = await this.hasFinanceVisibility(organizationId, userId);
    const now = new Date();
    const today = eatMidnight(now);
    const variantIds = product.variants.map((variant) => variant.id);
    const sales = await this.loadSales(organizationId, variantIds, addDays(today, -181));
    const rawPeriods = this.buildPeriods(sales, now);

    const periods = includeFinance ? rawPeriods : redactPeriods(rawPeriods);

    const onHand = round3(
      product.variants.reduce((sum, variant) => sum + Number(variant.quantity), 0),
    );
    const units30 = rawPeriods['30d'].unitsSold;
    const units90 = rawPeriods['90d'].unitsSold;
    const velocity30 = units30 / 30;
    const daysOfCover = velocity30 > 0 ? round2(onHand / velocity30) : null;
    const sellThrough =
      units30 + onHand > 0 ? round2((units30 / (units30 + onHand)) * 100) : null;
    const leadTimeDays = Math.max(
      3,
      ...product.variants.map((variant) => variant.leadTimeDays ?? 3),
    );
    const safetyDays = 3;
    const reorderPoint = round3(velocity30 * leadTimeDays + velocity30 * safetyDays);

    // Business outlook — same 30-day period for share of revenue & gross profit.
    const start30 = addDays(today, -29);
    const start90 = addDays(today, -89);
    const [orgTotals, revenueRank] = await Promise.all([
      this.prisma.db.inventoryTransaction.aggregate({
        where: { organizationId, type: 'SALE', createdAt: { gte: start30 } },
        _sum: { netRevenue: true, costOfGoods: true },
      }),
      this.revenueByProduct90d(organizationId, start90),
    ]);

    const orgRevenue30 = Number(orgTotals._sum.netRevenue ?? 0);
    const orgCost30 = Number(orgTotals._sum.costOfGoods ?? 0);
    const orgGross30 = orgRevenue30 - orgCost30;

    const rankIndex = revenueRank.ranked.findIndex(
      (entry) => entry.productId === product.id,
    );
    const abcClass = revenueRank.classes.get(product.id) ?? 'C';
    const abcLabel = abcClass ?? 'C';
    void units90;
    void abcLabel;

    // Movement class from 30-day velocity percentiles across the organisation.
    const velocities: number[] = [];
    for (const entry of revenueRank.ranked) {
      velocities.push((revenueRank.units.get(entry.productId) ?? 0) / 90);
    }
    for (const entry of revenueRank.ranked) {
      if (entry.productId === product.id) velocities.push(velocity30);
    }
    const sortedVelocities = [...velocities].sort((a, b) => a - b);
    const q = (p: number) => sortedVelocities[Math.min(sortedVelocities.length - 1, Math.floor(p * sortedVelocities.length))] ?? 0;
    let movementClass = 'MEDIUM';
    if (onHand > 0 && units30 === 0) {
      const since60 = addDays(today, -60);
      const recent60 = await this.prisma.db.inventoryTransaction.count({
        where: {
          organizationId,
          itemId: { in: variantIds },
          type: 'SALE',
          createdAt: { gte: since60 },
        },
      });
      movementClass = recent60 === 0 ? 'DEAD' : 'SLOW';
    } else if (velocity30 >= q(0.75) && velocity30 > 0) {
      movementClass = 'FAST';
    } else if (velocity30 <= q(0.25)) {
      movementClass = 'SLOW';
    }

    const outlookBase = {
      onHand,
      leadTimeDays,
      safetyStockDays: safetyDays,
      reorderPoint,
      marginPct: rawPeriods['30d'].marginPct,
      daysOfCover,
      sellThrough,
      movementClass,
      abcClass,
      rank: rankIndex >= 0 ? rankIndex + 1 : null,
      rankedProducts: revenueRank.ranked.length,
      revenueSharePct:
        orgRevenue30 > 0 ? round2((rawPeriods['30d'].revenue / orgRevenue30) * 100) : null,
      grossProfitSharePct:
        orgGross30 > 0 ? round2((rawPeriods['30d'].grossProfit / orgGross30) * 100) : null,
    };

    const outlook = includeFinance
      ? outlookBase
      : {
          onHand: outlookBase.onHand,
          daysOfCover: outlookBase.daysOfCover,
          sellThrough: outlookBase.sellThrough,
          movementClass: outlookBase.movementClass,
          leadTimeDays: outlookBase.leadTimeDays,
          safetyStockDays: outlookBase.safetyStockDays,
          reorderPoint: outlookBase.reorderPoint,
        };

    return {
      product: {
        id: product.id,
        name: product.name,
        brand: product.brand ?? null,
        category: product.category ?? null,
      },
      generatedAt: now.toISOString(),
      timezone: 'Africa/Nairobi',
      includeFinance,
      periods,
      outlook,
      variants: product.variants.map((variant) => {
        const nodes = variant.packaging.map((level) => ({
          id: level.id,
          name: level.name,
          quantityPerUnit: level.quantityPerUnit,
          parentLevelId: level.parentLevelId,
          unitsPerParent: level.unitsPerParent,
        }));
        let quantities = new Map<string, number>();
        try {
          quantities = computePackLevelBaseQuantities(nodes);
        } catch {
          quantities = new Map();
        }
        return {
          id: variant.id,
          name: variant.name,
          unit: variant.unit,
          quantity: Number(variant.quantity),
          reorderThreshold: Number(variant.reorderThreshold ?? 0),
          leadTimeDays: variant.leadTimeDays ?? null,
          trackingMode: variant.trackingMode,
          sellingPrice:
            variant.sellingPrice !== null ? Number(variant.sellingPrice) : null,
          ...(includeFinance
            ? {
                costPrice:
                  variant.costPrice !== null ? Number(variant.costPrice) : null,
              }
            : {}),
          packaging: variant.packaging.map((level) => ({
            id: level.id,
            name: level.name,
            quantityPerUnit: Number(level.quantityPerUnit),
            baseQuantity: quantities.get(level.id) ?? Number(level.quantityPerUnit),
            parentLevelId: level.parentLevelId,
            unitsPerParent: level.unitsPerParent,
            canSell: level.canSell,
            canBuy: level.canBuy,
            canCount: level.canCount,
            barcode: level.barcode,
            sellingPrice:
              level.sellingPrice !== null ? Number(level.sellingPrice) : null,
          })),
        };
      }),
    };
  }

  async overview(organizationId: string, userId?: string) {
    const products = await this.prisma.db.product.findMany({
      where: { organizationId },
      select: { id: true },
      orderBy: { name: 'asc' },
    });
    const includeFinance = await this.hasFinanceVisibility(organizationId, userId);
    const rows: Array<Record<string, unknown>> = [];
    for (const product of products) {
      const performance = await this.productPerformance(
        organizationId,
        product.id,
        userId,
      );
      const seven = performance.periods['7d'];
      rows.push({
        id: performance.product.id,
        name: performance.product.name,
        brand: performance.product.brand,
        category: performance.product.category,
        onHand: performance.outlook.onHand,
        units7d: seven.unitsSold,
        averageDailySales7d: seven.averageDailySales,
        ...(includeFinance ? { revenue7d: seven.revenue } : {}),
        daysOfCover: (performance.outlook as { daysOfCover?: number | null }).daysOfCover ?? null,
        abcClass: (performance.outlook as { abcClass?: string }).abcClass ?? null,
        movementClass: (performance.outlook as { movementClass?: string }).movementClass ?? null,
      });
    }
    return { generatedAt: new Date().toISOString(), includeFinance, products: rows };
  }

  async brandPerformance(organizationId: string, brand: string, userId?: string) {
    const products = await this.prisma.db.product.findMany({
      where: {
        organizationId,
        brand: { equals: brand, mode: 'insensitive' },
      },
      select: { id: true, name: true },
    });
    if (products.length === 0) throw new NotFoundException('Brand not found');
    const includeFinance = await this.hasFinanceVisibility(organizationId, userId);
    const now = new Date();
    const today = eatMidnight(now);
    const productIds = products.map((product) => product.id);
    const variants = await this.prisma.db.inventoryItem.findMany({
      where: { organizationId, productId: { in: productIds } },
      select: { id: true, quantity: true },
    });
    const variantIds = variants.map((variant) => variant.id);
    const sales = await this.loadSales(organizationId, variantIds, addDays(today, -181));
    const raw = this.buildPeriods(sales, now);
    const onHand = round3(
      variants.reduce((sum, variant) => sum + Number(variant.quantity), 0),
    );
    const periods = includeFinance ? raw : redactPeriods(raw);
    const units30 = periods['30d'].unitsSold;
    const velocity30 = units30 / 30;
    return {
      brand,
      products: products.map((product) => ({ id: product.id, name: product.name })),
      generatedAt: now.toISOString(),
      includeFinance,
      periods,
      outlook: {
        onHand,
        daysOfCover: velocity30 > 0 ? round2(onHand / velocity30) : null,
        sellThrough: units30 + onHand > 0 ? round2((units30 / (units30 + onHand)) * 100) : null,
      },
    };
  }
}
