'use client';

import {
  STOCK_PERIOD_KEYS,
  STOCK_PERIOD_LABELS,
  type StockPeriod,
  type StockPeriodKey,
} from '@/services/stock-analytics.service';

interface StockPaceChartProps {
  periods: Record<StockPeriodKey, StockPeriod>;
  title?: string;
}

/** Purposeful bar colours per window, all theme tokens. */
const barColours: Record<StockPeriodKey, string> = {
  today: 'bg-[var(--color-accent)]',
  '7d': 'bg-[var(--color-status-info)]',
  '30d': 'bg-[var(--color-status-success)]',
  '90d': 'bg-[var(--color-primary)]',
};

/**
 * Lightweight CSS bar chart (no chart library): average units sold per day in
 * each pace window. Works offline on low-end phones and follows the theme.
 */
export default function StockPaceChart({
  periods,
  title = 'Average units sold per day',
}: StockPaceChartProps) {
  const values = STOCK_PERIOD_KEYS.map((key) =>
    Number(periods[key]?.averageDailySales ?? 0),
  );
  const max = Math.max(...values, 1);
  return (
    <figure className="mt-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-[var(--color-text-primary)]">
          {title}
        </span>
        <span className="text-[10px] text-[var(--color-text-muted)]">avg / day</span>
      </figcaption>
      <div
        className="mt-3 flex items-end gap-3"
        role="img"
        aria-label={STOCK_PERIOD_KEYS.map(
          (key, i) => `${STOCK_PERIOD_LABELS[key]}: ${values[i]} per day`,
        ).join(', ')}
      >
        {STOCK_PERIOD_KEYS.map((key, i) => {
          const value = values[i];
          const height = Math.max(4, Math.round((value / max) * 100));
          return (
            <div key={key} className="flex flex-1 flex-col items-center gap-1">
              <span className="text-[10px] font-semibold text-[var(--color-text-secondary)]">
                {value}
              </span>
              <div className="flex h-24 w-full items-end">
                <div
                  className={`w-full rounded-t-md ${barColours[key]}`}
                  style={{ height: `${height}%` }}
                />
              </div>
              <span className="text-[10px] text-[var(--color-text-muted)]">
                {STOCK_PERIOD_LABELS[key]}
              </span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}
