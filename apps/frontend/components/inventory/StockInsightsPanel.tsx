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
  const [search, setSearch] = useState('');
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

  const matched = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return filtered;
    return filtered.filter((row) =>
      `${row.name} ${row.brand ?? ''} ${row.category ?? ''}`
        .toLowerCase()
        .includes(query),
    );
  }, [filtered, search]);

  if (failed || enabled !== true || rows.length === 0) return null;

  const sorted = [...matched].sort((a, b) => b.units7d - a.units7d);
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

      <div className="mt-3 flex items-center gap-2">
        <label className="flex-1">
          <span className="sr-only">Search stock insights</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search product, brand or category…"
            aria-label="Search stock insights"
            className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-sm text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
          />
        </label>
        <span className="flex-shrink-0 text-[10px] text-[var(--color-text-muted)]">
          {sorted.length} of {rows.length}
        </span>
      </div>

      {sorted.length === 0 ? (
        <p className="mt-3 text-xs text-[var(--color-text-muted)]">
          No products match this search or filter.
        </p>
      ) : (
        <div
          className="mt-2 max-h-[248px] overflow-y-auto overscroll-contain rounded-xl border border-[var(--color-border)]"
          aria-label="Stock insights list — scroll inside for more"
          tabIndex={0}
        >
          <ul className="divide-y divide-[var(--color-border)]">
            {sorted.map((row) => (
              <li key={row.id}>
                <Link
                  href={`/inventory/${row.id}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[var(--color-bg-base)]"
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
                  <span className="flex flex-shrink-0 items-center gap-2">
                    {row.movementClass && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${stockToneBadge[movementTone(row.movementClass)]}`}
                      >
                        {row.movementClass}
                      </span>
                    )}
                    <span className="text-[10px] font-semibold text-[var(--color-accent)]">
                      View insight →
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {sorted.length > 5 && (
        <p className="mt-1.5 text-[10px] text-[var(--color-text-muted)]">
          Scroll inside the list to see all {sorted.length} products — the inventory below stays in place.
        </p>
      )}
      {includeFinance && (
        <p className="mt-2 text-[10px] text-[var(--color-text-muted)]">
          Open a product to see revenue, margin and share.
        </p>
      )}
    </section>
  );
}
