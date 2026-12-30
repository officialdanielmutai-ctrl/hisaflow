'use client'
import { formatCompactKes } from '@/lib/format-kes'

import useSWR from 'swr'
import { useAuth, useUser } from '@clerk/nextjs'
import { useMyOrganization } from '@/hooks/useMyOrganization'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import {
  UtensilsCrossed,
  ChefHat,
  Clock,
  Zap,
  Plus,
  TrendingUp,
  ShoppingBag,
} from 'lucide-react'
import {
  getRestaurantDashboardData,
  type RestaurantDashboardData,
} from '@/services/analytics.service'
import DashboardLoading from '@/app/(dashboard)/loading'
import { formatDistanceToNow } from 'date-fns'
import { DashboardKpiRows } from '@/features/dashboard/DashboardKpiRows'
import { RESTAURANT_KPI_ROWS } from '@/features/dashboard/config/restaurant'
import { TopOperationsBar } from '@/components/dashboard/TopOperationsBar'
import { DashboardGreeting } from '@/components/dashboard/DashboardGreeting'

const BentoSalesPair = dynamic(
  () => import('@/components/dashboard/bento/BentoSalesPair'),
  { ssr: false }
)
const BentoGrowthCard = dynamic(
  () => import('@/components/dashboard/bento/BentoGrowthCard'),
  { ssr: false }
)
const BentoStatisticsCard = dynamic(
  () => import('@/components/dashboard/bento/BentoStatisticsCard'),
  { ssr: false }
)
const BentoActivityFeed = dynamic(
  () => import('@/components/dashboard/bento/BentoActivityFeed'),
  { ssr: false }
)

export function RestaurantDashboard() {
  const { getToken } = useAuth()
  const { user } = useUser()
  const { membership } = useMyOrganization()
  const orgId = membership?.organization.id

  const { data, error, isLoading } = useSWR<RestaurantDashboardData>(
    orgId ? ['restaurant-dashboard', orgId] : null,
    async () => {
      const token = await getToken()
      if (!token) throw new Error('Not authenticated')
      return getRestaurantDashboardData(token, orgId!)
    },
    { refreshInterval: 30000 }
  )

  if (isLoading) return <DashboardLoading />
  if (error || !data) {
    return (
      <div className="py-12 text-center text-[var(--color-text-secondary)]">
        {error?.message ?? 'No data available'}
      </div>
    )
  }

  const firstName = user?.firstName ?? 'there'

  const shortcuts = [
    { label: '+ New Order', href: '/table-orders', icon: Plus, primary: true },
    { label: '+ Manage Tables', href: '/table-orders', icon: UtensilsCrossed },
    { label: '+ Menu Items', href: '/inventory', icon: ChefHat },
    { label: 'Dining Sales', href: '/transactions', icon: TrendingUp },
  ]

  const revenueDelta =
    data.revenueComparison?.deltaPct != null
      ? `${data.revenueComparison.deltaPct >= 0 ? '+' : ''}${data.revenueComparison.deltaPct}%`
      : '—'

  const restaurantTab1Bars = (() => {
    const series = data.dailySeries?.revenue
    if (!series || series.length === 0) return undefined
    const max = Math.max(...series.map((s) => s.value), 0)
    return series.map((s) => ({
      day: s.label,
      tag: formatCompactKes(s.value),
      pct: max > 0 ? Math.round((s.value / max) * 100) : 0,
      isHighlight: max > 0 && s.value === max,
    }))
  })()

  const restaurantTab2Bars = (() => {
    const series = data.dailySeries?.orders
    if (!series || series.length === 0) return undefined
    const max = Math.max(...series.map((s) => s.value), 0)
    return series.map((s) => ({
      day: s.label,
      tag: s.value > 0 ? `${s.value} orders` : '—',
      pct: max > 0 ? Math.round((s.value / max) * 100) : 0,
      isHighlight: max > 0 && s.value === max,
    }))
  })()

  return (
    <div className="flex flex-col gap-6 pb-24">
      {/* ── Header & Top Operations Shortcuts (Always on top for PC) ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <DashboardGreeting
          name={firstName}
          timeOfDay={data.timeOfDay}
          className="min-w-0 flex-1"
        />
        <TopOperationsBar shortcuts={shortcuts} />
      </div>

      {/* ── Desktop Bento Grid (lg+) Matching Inspo 1 ── */}
      <div className="hidden lg:grid lg:grid-cols-12 gap-5">
        {/* Row 1 */}
        <div className="lg:col-span-4 flex flex-col">
          <BentoSalesPair
            salesAmount={data.todayRevenue}
            purchaseAmount={data.openOrdersValue}
            topLabel="Today's Revenue"
            topIcon={TrendingUp}
            bottomLabel="Pending Orders"
            bottomIcon={ShoppingBag}
            salesTrendPct={data.revenueComparison?.deltaPct ?? undefined}
            salesTrendLabel={revenueDelta}
            purchaseTrendPct={undefined}
            purchaseTrendLabel={
              data.openOrdersCount > 0
                ? `${data.openOrdersCount} active`
                : 'Clear'
            }
            topHref="/table-orders"
            bottomHref="/table-orders"
            className="h-full"
          />
        </div>
        <div className="lg:col-span-4">
          <BentoGrowthCard
            title="Dining Velocity"
            currentCount={`${data.openOrdersCount} open orders`}
            footerLeftLabel="Open orders"
            footerRightLabel={`${data.paidOrdersToday} orders settled today`}
            className="h-full"
          />
        </div>
        <div className="lg:col-span-4">
          <div className="h-full rounded-3xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 shadow-sm">
            <h3 className="text-base font-bold text-[var(--color-text-primary)]">
              Orders in Progress
            </h3>
            <p className="mt-5 text-4xl font-black tabular-nums text-[var(--color-text-primary)]">
              {data.openOrdersCount}
            </p>
            <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
              Open orders
            </p>
          </div>
        </div>

        {/* Row 2 */}
        <div className="lg:col-span-7">
          <BentoStatisticsCard
            title="Dining Revenue & Orders Statistics"
            tab1Label="Revenue"
            tab2Label="Orders"
            headlineValue={`KES ${data.todayRevenue.toLocaleString()}`}
            headlineSubtitle={`${data.paidOrdersToday} orders settled today · ${data.openOrdersCount} open orders (KES ${data.openOrdersValue.toLocaleString()} in progress)`}
            tab1Bars={restaurantTab1Bars}
            tab2Bars={restaurantTab2Bars}
            className="h-full"
          />
        </div>
        <div className="lg:col-span-5">
          <BentoActivityFeed
            title="Active Orders"
            orders={
              data.openOrders.length > 0
                ? data.openOrders.slice(0, 4).map((ord) => ({
                    id: ord.id,
                    name: `${ord.tableLabel ?? 'Table'} order open`,
                    avatarText: ord.tableLabel
                      ? ord.tableLabel.charAt(0).toUpperCase()
                      : 'T',
                    avatarColor: 'bg-orange-500',
                    description: `${ord.itemCount} items · ${formatDistanceToNow(new Date(ord.createdAt), { addSuffix: true })}`,
                    time: 'Now',
                    value: `KES ${ord.orderValue.toLocaleString()}`,
                    badgeText: 'Dining',
                    badgeTone: 'sky' as const,
                  }))
                : [
                    {
                      id: 'no-orders',
                      name: 'No active open orders',
                      avatarText: '✓',
                      avatarColor: 'bg-emerald-500',
                      description: 'All tables cleared and settled',
                      time: 'Now',
                      value: 'KES 0',
                      badgeText: 'Clear',
                      badgeTone: 'emerald' as const,
                    },
                  ]
            }
            className="h-full"
          />
        </div>
      </div>

      {/* ── Mobile Layout (lg:hidden) ── */}
      <div className="lg:hidden flex flex-col gap-6">
        <DashboardKpiRows rows={RESTAURANT_KPI_ROWS} data={data} />
      </div>

      {/* Active Table Orders (Detailed View) */}
      {data.openOrders.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-sm text-[var(--color-text-primary)]">
              Active Orders Queue
            </h2>
            <Link
              href="/table-orders"
              className="text-xs font-semibold text-[var(--color-accent)] hover:underline flex items-center"
            >
              Manage <span className="ml-1 text-lg leading-none">›</span>
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {data.openOrders.map((ord) => (
              <Link
                key={ord.id}
                href="/table-orders"
                className="flex items-center justify-between rounded-2xl border border-orange-200 bg-orange-50/40 p-4 hover:bg-orange-50 transition-colors shadow-sm"
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-full bg-orange-500 flex items-center justify-center shrink-0 text-white font-bold text-sm shadow-sm">
                    {ord.tableLabel
                      ? ord.tableLabel.charAt(0).toUpperCase()
                      : 'T'}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-gray-900">
                      {ord.tableLabel ?? 'Table'}
                    </p>
                    <p className="text-xs text-gray-500 flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatDistanceToNow(new Date(ord.createdAt), {
                        addSuffix: true,
                      })}{' '}
                      · {ord.itemCount} item{ord.itemCount !== 1 ? 's' : ''}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-orange-700">
                    KES {ord.orderValue.toLocaleString()}
                  </p>
                  <span className="text-[10px] font-bold text-orange-600 bg-orange-100 px-2 py-0.5 rounded-full">
                    OPEN
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Top Menu Items */}
      {data.topMenuItems.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-sm text-[var(--color-text-primary)]">
              Top Menu Items (7 days)
            </h2>
          </div>
          <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] overflow-hidden shadow-sm">
            {data.topMenuItems.map((item, idx) => (
              <div
                key={item.itemId}
                className={`flex items-center justify-between px-4 py-3 ${idx !== data.topMenuItems.length - 1 ? 'border-b border-[var(--color-border)]' : ''}`}
              >
                <div className="flex items-center gap-3">
                  <span className="text-[11px] font-bold text-[var(--color-text-muted)] w-4">
                    #{idx + 1}
                  </span>
                  <div className="h-8 w-8 rounded-full bg-green-100 flex items-center justify-center shrink-0">
                    <Zap className="h-4 w-4 text-green-600" />
                  </div>
                  <p className="text-sm font-bold text-[var(--color-text-primary)]">
                    {item.name}
                  </p>
                </div>
                <span className="text-sm font-bold text-green-600">
                  {item.totalSold} served
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
