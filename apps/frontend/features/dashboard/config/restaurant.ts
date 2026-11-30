import {
  CheckCircle2,
  ShoppingBag,
  TrendingUp,
  UtensilsCrossed,
} from 'lucide-react'
import type { RestaurantDashboardData } from '@/services/analytics.service'
import type { StatCardConfig } from '@/components/system/StatCard'
import { formatKpiNumber } from '@/lib/kpi-format'

/** Format a PeriodComparison delta for display, returning undefined when there
 *  is no prior data so the StatCard simply omits the badge. */
function fmtDelta(deltaPct: number | null | undefined): string | undefined {
  if (deltaPct == null) return undefined
  return `${deltaPct >= 0 ? '+' : ''}${deltaPct}%`
}

/**
 * Restaurant dashboard arrangement (overhaul Section 2.5).
 *
 * Only the cards, their order and their width live here; the shared
 * `StatCard` owns the layout, sizing, formatting and states.
 */
export const RESTAURANT_KPI_ROWS: StatCardConfig<RestaurantDashboardData>[][] =
  [
    [
      {
        id: 'today-revenue',
        label: "Today's Revenue",
        icon: TrendingUp,
        iconTone: 'emerald',
        cardTone: 'hero',
        build: (data) => {
          const revenue = formatKpiNumber(data.todayRevenue)
          const cmp = data.revenueComparison
          const deltaValue = fmtDelta(cmp?.deltaPct)
          return {
            value: `KES ${revenue.display}`,
            fullValue: `KES ${revenue.full}`,
            footnote: 'Live total',
            ...(deltaValue != null && {
              delta: {
                value: deltaValue,
                period: 'vs yesterday',
                direction: (cmp!.deltaPct ?? 0) >= 0 ? 'up' : 'down',
                tone: (cmp!.deltaPct ?? 0) >= 0 ? 'success' : 'critical',
              },
            }),
            ...(data.dailySeries?.revenue?.length
              ? { sparklineData: data.dailySeries.revenue.map((b) => b.value) }
              : {}),
          }
        },
      },
      {
        id: 'open-orders',
        label: 'Open Orders',
        icon: UtensilsCrossed,
        iconTone: 'amber',
        cardTone: 'neutral',
        href: '/table-orders',
        build: (data) => {
          const pending = formatKpiNumber(data.openOrdersValue)
          return {
            value: `${data.openOrdersCount}`,
            footnote:
              data.openOrdersCount > 0
                ? `KES ${pending.display} pending`
                : 'Restaurant is clear',
            footnoteTone: data.openOrdersCount > 0 ? 'warning' : 'default',
          }
        },
      },
    ],
    [
      {
        id: 'closed-today',
        label: 'Closed Today',
        icon: CheckCircle2,
        iconTone: 'blue',
        cardTone: 'neutral',
        build: (data) => ({
          value: `${data.paidOrdersToday}`,
          footnote: 'Orders paid today',
        }),
      },
      {
        id: 'pending-value',
        label: 'Pending Value',
        icon: ShoppingBag,
        iconTone: 'neutral',
        cardTone: 'neutral',
        build: (data) => {
          const pending = formatKpiNumber(data.openOrdersValue)
          return {
            value: `KES ${pending.display}`,
            fullValue: `KES ${pending.full}`,
            footnote: 'Active orders',
            ...(data.dailySeries?.orders?.length
              ? { sparklineData: data.dailySeries.orders.map((b) => b.value) }
              : {}),
          }
        },
      },
    ],
  ]
