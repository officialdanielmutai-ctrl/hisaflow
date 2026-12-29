'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import StockPaceCards from '@/components/inventory/StockPaceCards';
import {
  coverSentence,
  getProductStockAnalytics,
  type ProductStockAnalytics,
} from '@/services/stock-analytics.service';

export default function ProductStockPage() {
  const params = useParams<{ productId: string }>();
  const productId = params?.productId;
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization.id;
  const currency = membership?.organization.currency || 'KES';

  const [data, setData] = useState<ProductStockAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!productId || !organizationId) return;
      setLoading(true);
      setError(null);
      try {
        const token = await getToken();
        if (!token) throw new Error('Not authenticated');
        const result = await getProductStockAnalytics(
          token,
          organizationId as string,
          productId as string,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Could not load product analytics',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [productId, organizationId, getToken]);

  if (loading) {
    return (
      <div className="p-6 text-sm text-[var(--color-text-secondary)]">
        Loading product outlook…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto w-full max-w-4xl p-6">
        <Link
          href="/inventory"
          className="inline-flex items-center gap-1 text-sm text-[var(--color-text-secondary)]"
        >
          <ArrowLeft size={14} /> Inventory
        </Link>
        <p className="mt-4 text-sm text-[var(--color-text-secondary)]">
          {error ?? 'Product not found.'}
        </p>
      </div>
    );
  }

  const { product, outlook, periods, includeFinance } = data;
  const hasFinance = includeFinance;

  return (
    <div className="mx-auto w-full max-w-4xl p-4 sm:p-6">
      <Link
        href="/inventory"
        className="inline-flex items-center gap-1 text-sm text-[var(--color-text-secondary)] hover:underline"
      >
        <ArrowLeft size={14} /> Inventory
      </Link>

      <header className="mt-3">
        <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">
          {product.name}
        </h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          {[product.brand, product.category].filter(Boolean).join(' · ') ||
            'Uncategorised'}
        </p>
        <div className="mt-2 flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-[var(--color-bg-surface)] px-2.5 py-1 font-semibold">
            On hand: {outlook.onHand}
          </span>
          {outlook.daysOfCover !== null && outlook.daysOfCover !== undefined && (
            <span className="rounded-full bg-[var(--color-bg-surface)] px-2.5 py-1 font-semibold">
              {outlook.daysOfCover} days cover
            </span>
          )}
          {outlook.movementClass && (
            <span className="rounded-full bg-[var(--color-bg-surface)] px-2.5 py-1 font-semibold">
              {outlook.movementClass}
            </span>
          )}
          {hasFinance && outlook.abcClass && (
            <span className="rounded-full bg-[var(--color-bg-surface)] px-2.5 py-1 font-semibold">
              ABC {outlook.abcClass}
            </span>
          )}
        </div>
        {product.brand && (
          <Link
            href={`/inventory/brands/${encodeURIComponent(product.brand)}`}
            className="mt-2 inline-block text-sm font-semibold text-[var(--color-accent)] hover:underline"
          >
            View {product.brand} brand
          </Link>
        )}
      </header>

      <section className="mt-5">
        <h2 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
          Pace
        </h2>
        <StockPaceCards periods={periods} includeFinance={hasFinance} currency={currency} />
      </section>

      <section className="mt-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
        <h2 className="text-sm font-semibold text-[var(--color-text-primary)]">
          Business outlook
        </h2>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
          {coverSentence(outlook.daysOfCover)}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-[11px] text-[var(--color-text-muted)]">On hand</dt>
            <dd className="font-semibold">{outlook.onHand}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--color-text-muted)]">Days of cover</dt>
            <dd className="font-semibold">
              {outlook.daysOfCover ?? 'No recent sales'}
            </dd>
          </div>
          {outlook.sellThrough !== undefined && outlook.sellThrough !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">Sell-through</dt>
              <dd className="font-semibold">{outlook.sellThrough}%</dd>
            </div>
          )}
          {outlook.movementClass && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">Movement</dt>
              <dd className="font-semibold">{outlook.movementClass}</dd>
            </div>
          )}
          {hasFinance && outlook.abcClass && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">ABC class</dt>
              <dd className="font-semibold">{outlook.abcClass}</dd>
            </div>
          )}
          {hasFinance && outlook.rank !== undefined && outlook.rank !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">Revenue rank</dt>
              <dd className="font-semibold">
                {outlook.rank} of {outlook.rankedProducts}
              </dd>
            </div>
          )}
          {hasFinance && outlook.revenueSharePct !== undefined && outlook.revenueSharePct !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">Revenue share</dt>
              <dd className="font-semibold">{outlook.revenueSharePct}%</dd>
            </div>
          )}
          {hasFinance && outlook.grossProfitSharePct !== undefined && outlook.grossProfitSharePct !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">
                Gross profit share
              </dt>
              <dd className="font-semibold">{outlook.grossProfitSharePct}%</dd>
            </div>
          )}
          {hasFinance && outlook.reorderPoint !== undefined && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">
                Reorder point
              </dt>
              <dd className="font-semibold">{outlook.reorderPoint}</dd>
            </div>
          )}
          {hasFinance && outlook.marginPct !== undefined && outlook.marginPct !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">30-day margin</dt>
              <dd className="font-semibold">{outlook.marginPct}%</dd>
            </div>
          )}
        </dl>
        {!hasFinance && (
          <p className="mt-3 text-xs text-[var(--color-text-muted)]">
            Cost, margin and revenue share are visible to owners and managers only.
          </p>
        )}
      </section>

      <section className="mt-5 text-xs text-[var(--color-text-muted)]">
        <p>
          Calculations use Africa/Nairobi day boundaries. “Includes estimates” marks
          periods with backfilled or missing price snapshots.
        </p>
      </section>
    </div>
  );
}
