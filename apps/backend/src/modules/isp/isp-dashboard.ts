import { SubscriberStatus, TicketStatus, WorkOrderStatus } from '@prisma/client';
import type { PrismaService } from '../../infrastructure/prisma.service';
import {
  buildZeroFilledSeries,
  computePeriodComparison,
  eatMonthBounds,
  effectiveTransactionSaleAmount,
  resolveAnalyticsRange,
  roundMoney,
} from '../analytics/time-buckets';

/**
 * The ISP dashboard summary — subscriber fleet, field/support counts and
 * monthly revenue. Revenue is collected subscriber invoice payments PLUS
 * direct over-the-counter stock sales (InventoryTransaction SALE with no
 * subscriber link, e.g. a grounding-wire sale recorded with record_sale).
 * Equipment issued to a subscriber is linked to that subscriber and is
 * counted only through the invoice payments, so it is never double-counted.
 *
 * Extracted from IspController so the screen endpoint and the assistant's
 * fleet-revenue read tool share one definition (the assistant must never
 * compute a revenue number differently from the dashboard).
 */
export async function getIspDashboardSummary(
  prisma: PrismaService,
  organizationId: string,
  now: Date = new Date(),
) {
  const { start: startOfMonth, end: endOfMonth } = eatMonthBounds(0, now);
  const { start: prevMonthStart, end: prevMonthEnd } = eatMonthBounds(-1, now);
  const sevenDayWindow = resolveAnalyticsRange({ preset: '7d' }, now);
  const earliestPaymentStart = new Date(
    Math.min(prevMonthStart.getTime(), sevenDayWindow.start.getTime()),
  );

  const [
    totalSubscribers,
    activeSubscribers,
    suspendedSubscribers,
    churnedSubscribers,
    openTickets,
    scheduledWorkOrders,
    payments,
    directStockSales,
    recentTickets,
    recentWorkOrders,
  ] = await Promise.all([
    prisma.db.subscriber.count({ where: { organizationId } }),
    prisma.db.subscriber.count({
      where: { organizationId, status: SubscriberStatus.ACTIVE },
    }),
    prisma.db.subscriber.count({
      where: { organizationId, status: SubscriberStatus.SUSPENDED },
    }),
    prisma.db.subscriber.count({
      where: { organizationId, status: SubscriberStatus.CHURNED },
    }),
    prisma.db.ticket.count({
      where: { organizationId, status: TicketStatus.OPEN },
    }),
    prisma.db.workOrder.count({
      where: { organizationId, status: WorkOrderStatus.SCHEDULED },
    }),
    prisma.db.payment.findMany({
      where: {
        invoice: {
          organizationId,
          subscriberId: { not: null },
          status: { not: 'VOIDED' },
        },
        recordedAt: { gte: earliestPaymentStart, lt: endOfMonth },
      },
      select: { amount: true, recordedAt: true },
    }),
    // Direct counter sales: InventoryTransaction SALE rows that are not linked
    // to a subscriber (and therefore not billed on an invoice).
    prisma.db.inventoryTransaction.findMany({
      where: {
        organizationId,
        type: 'SALE',
        subscriberId: null,
        createdAt: { gte: earliestPaymentStart, lt: endOfMonth },
      },
      select: {
        quantityChange: true,
        reason: true,
        metadata: true,
        createdAt: true,
        item: { select: { sellingPrice: true, isComposite: true } },
      },
    }),
    prisma.db.ticket.findMany({
      where: {
        organizationId,
        createdAt: { gte: sevenDayWindow.start, lt: sevenDayWindow.end },
      },
      select: { createdAt: true },
    }),
    prisma.db.workOrder.findMany({
      where: {
        organizationId,
        createdAt: { gte: sevenDayWindow.start, lt: sevenDayWindow.end },
      },
      select: { createdAt: true },
    }),
  ]);

  const directSaleEntries = directStockSales
    .map((tx) => ({
      timestamp: new Date(tx.createdAt),
      value: effectiveTransactionSaleAmount(tx),
    }))
    .filter((entry) => entry.value > 0);
  const paymentEntries = payments.map((p) => ({
    timestamp: new Date(p.recordedAt),
    value: Number(p.amount),
  }));

  const subscriptionRevenue = roundMoney(
    payments
      .filter((p) => p.recordedAt >= startOfMonth && p.recordedAt < endOfMonth)
      .reduce((sum, p) => sum + Number(p.amount), 0),
  );
  const stockSalesRevenue = roundMoney(
    directSaleEntries
      .filter((e) => e.timestamp >= startOfMonth && e.timestamp < endOfMonth)
      .reduce((sum, e) => sum + e.value, 0),
  );
  const monthlyRevenue = roundMoney(subscriptionRevenue + stockSalesRevenue);
  const previousMonthRevenue = roundMoney(
    payments
      .filter((p) => p.recordedAt >= prevMonthStart && p.recordedAt < prevMonthEnd)
      .reduce((sum, p) => sum + Number(p.amount), 0) +
      directSaleEntries
        .filter((e) => e.timestamp >= prevMonthStart && e.timestamp < prevMonthEnd)
        .reduce((sum, e) => sum + e.value, 0),
  );

  const sevenDayRevenue = buildZeroFilledSeries(
    sevenDayWindow.start,
    sevenDayWindow.end,
    'day',
    [...paymentEntries, ...directSaleEntries],
  ).buckets;

  const sevenDayTickets = buildZeroFilledSeries(
    sevenDayWindow.start,
    sevenDayWindow.end,
    'day',
    recentTickets.map((t) => ({ timestamp: new Date(t.createdAt), value: 1 })),
  ).buckets;

  const sevenDayWorkOrders = buildZeroFilledSeries(
    sevenDayWindow.start,
    sevenDayWindow.end,
    'day',
    recentWorkOrders.map((w) => ({ timestamp: new Date(w.createdAt), value: 1 })),
  ).buckets;

  const activeRate =
    totalSubscribers > 0 ? Math.round((activeSubscribers / totalSubscribers) * 100) : 0;

  return {
    subscribers: {
      total: totalSubscribers,
      active: activeSubscribers,
      suspended: suspendedSubscribers,
      churned: churnedSubscribers,
      activeRate,
    },
    openTickets,
    scheduledWorkOrders,
    monthlyRevenue,
    subscriptionRevenue,
    stockSalesRevenue,
    revenueComparison: computePeriodComparison(
      monthlyRevenue,
      previousMonthRevenue,
      'vs last month',
    ),
    dailySeries: {
      revenue: sevenDayRevenue,
      tickets: sevenDayTickets,
      workOrders: sevenDayWorkOrders,
    },
    generatedAt: now.toISOString(),
  };
}
