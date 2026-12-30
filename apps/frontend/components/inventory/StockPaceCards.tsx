'use client';

import {
  STOCK_PERIOD_KEYS,
  STOCK_PERIOD_LABELS,
  formatChangePct,
  type StockPeriod,
  type StockPeriodKey,
} from '@/services/stock-analytics.service';
import { changeTone, stockToneText } from '@/lib/stock-colours';

interface StockPaceCardsProps {
  periods: Record<StockPeriodKey, StockPeriod>;
  includeFinance: boolean;
  currency: string;
}

function money(value: number, currency: string): string {
  return `${currency} ${Math.round(value).toLocaleString()}`;
}

export default function StockPaceCards({
  periods,
  includeFinance,
  currency,
}: StockPaceCardsProps) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {STOCK_PERIOD_KEYS.map((key) => {
        const period = periods[key];
        return (
          <div
            key={key}
            className="flex flex-col rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3"
          >
            <p className="text-xs font-semibold text-[var(--color-text-secondary)]">
              {STOCK_PERIOD_LABELS[key]}
            </p>
            <p className="mt-1 text-2xl font-bold text-[var(--color-text-primary)]">
              {period.unitsSold}
            </p>
            <p className="text-[11px] text-[var(--color-text-muted)]">
              units sold · {period.averageDailySales}/day
            </p>
            {period.includesEstimated && (
              <span className="mt-1 inline-block self-start rounded-md bg-[var(--color-bg-base)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-muted)]">
                includes estimates
              </span>
            )}
            {includeFinance && period.revenue !== undefined && (
              <div className="mt-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-secondary)]">
                    Revenue
                  </span>
                  {period.changePct.revenue !== null &&
                    period.changePct.revenue !== undefined && (
                      <span
                        className={`text-[11px] font-semibold ${stockToneText[changeTone(period.changePct.revenue)]}`}
                      >
                        {formatChangePct(period.changePct.revenue)}
                      </span>
                    )}
                </div>
                <p className="mt-0.5 text-sm font-bold text-[var(--color-text-primary)]">
                  {money(period.revenue, currency)}
                </p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
