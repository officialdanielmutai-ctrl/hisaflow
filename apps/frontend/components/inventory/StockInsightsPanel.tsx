'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@clerk/nextjs';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import {
  getStockAvailability,
  getStockOverview,
  type OverviewProductRow,
} from '@/services/stock-analytics.service';
import { movementTone, stockToneBadge } from '@/lib/stock-colours';

type InsightFilter = 'ALL' | 'LOW_COVER' | 'DEAD' | 'A';

/**
 * Inventory overview upgrade (Layer 6): a compact 7-day pace panel shown only
 * when the organisation has the `stock_lots` flag enabled.
 */
export default function StockInsightsPanel() {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization.id;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [rows, setRows] = useState<OverviewProductRow[]>([]);
  const [includeFinance, setIncludeFinance] = useState(false);
  const [filter, setFilter] = useState<InsightFilter>('ALL');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!organizationId) return;
      try {
        const token = await getToken();
        if (!token) return;
        const availability = await getStockAvailability(token, organizationId as string);
        if (!availability.enabled) {
          if (!cancelled) setEnabled(false);
          return;
        }
        if (!cancelled) setEnabled(true);
        const overview = await getStockOverview(token, organizationId as string);
        if (!cancelled) {
          setRows(overview.products);
          setIncludeFinance(overview.includeFinance);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [organizationId, getToken]);

  const filtered = useMemo(() => {
    switch (filter) {
      case 'LOW_COVER':
        return rows.filter(
          (row) => row.daysOfCover !== null && row.daysOfCover < 7,
        );
      case 'DEAD':
        return rows.filter((row) => row.movementClass === 'DEAD');
      case 'A':
        return rows.filter((row) => row.abcClass === 'A');
      default:
        return rows;
    }
  }, [rows, filter]);

  if (failed || enabled !== true || rows.length === 0) return null;

  const sorted = [...filtered]
    .sort((a, b) => b.units7d - a.units7d)
    .slice(0, 8);
  const filters: Array<[InsightFilter, string]> = [
    ['ALL', 'All'],
    ['LOW_COVER', 'Low cover'],
    ['DEAD', 'Dead stock'],
    ...(includeFinance ? ([['A', 'ABC A']] as Array<[InsightFilter, string]>) : []),
  ];

  return (
    <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
            Stock insights
          </h2>
          <p className="text-[11px] text-[var(--color-text-muted)]">
            7-day pace, cover and classification for your products
          </p>
        </div>
        <div className="flex gap-1.5 overflow-x-auto">
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`flex-shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                filter === key
                  ? 'bg-[var(--color-accent)] text-white'
                  : 'bg-[var(--color-bg-base)] text-[var(--color-text-secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {sorted.length === 0 ? (
        <p className="mt-3 text-xs text-[var(--color-text-muted)]">
          Nothing in this filter yet.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--color-border)]">
          {sorted.map((row) => (
            <li key={row.id}>
              <Link
                href={`/inventory/${row.id}`}
                className="flex items-center justify-between gap-2 py-2 hover:bg-[var(--color-bg-base)]"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-[var(--color-text-primary)]">
                    {row.name}
                  </span>
                  <span className="text-[11px] text-[var(--color-text-muted)]">
                    {row.units7d} sold · 7d
                    {row.daysOfCover !== null ? ` · ${row.daysOfCover}d cover` : ''}
                    {row.abcClass ? ` · ABC ${row.abcClass}` : ''}
                  </span>
                </span>
                {row.movementClass && (
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${stockToneBadge[movementTone(row.movementClass)]}`}>
                    {row.movementClass}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {includeFinance && (
        <p className="mt-2 text-[10px] text-[var(--color-text-muted)]">
          Open a product to see revenue, margin and share.
        </p>
      )}
    </section>
  );
}
