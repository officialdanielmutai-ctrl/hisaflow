'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import StockPaceCards from '@/components/inventory/StockPaceCards';
import StockPaceChart from '@/components/inventory/StockPaceChart';
import {
  coverSentence,
  getBrandStockAnalytics,
  type BrandStockAnalytics,
} from '@/services/stock-analytics.service';
import { coverTone, stockToneText } from '@/lib/stock-colours';

export default function BrandStockPage() {
  const params = useParams<{ brand: string }>();
  const rawBrand = params?.brand;
  let brand: string | undefined;
  try {
    brand = rawBrand ? decodeURIComponent(rawBrand) : undefined;
  } catch {
    brand = rawBrand;
  }
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization.id;
  const currency = membership?.organization.currency || 'KES';
  const [data, setData] = useState<BrandStockAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!brand || !organizationId) return;
      setLoading(true);
      setError(null);
      try {
        const token = await getToken();
        if (!token) throw new Error('Not authenticated');
        const result = await getBrandStockAnalytics(
          token,
          organizationId as string,
          brand as string,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load brand analytics');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [brand, organizationId, getToken]);

  if (loading) {
    return (
      <div className="p-6 text-sm text-[var(--color-text-secondary)]">
        Loading brand performance…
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
          {error ?? 'Brand not found.'}
        </p>
      </div>
    );
  }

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
          {data.brand}
        </h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          {data.products.length} product{data.products.length === 1 ? '' : 's'} rolled up
        </p>
      </header>

      <section className="mt-5">
        <h2 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
          Pace
        </h2>
        <StockPaceCards
          periods={data.periods}
          includeFinance={data.includeFinance}
          currency={currency}
        />
        <StockPaceChart periods={data.periods} />
      </section>

      <section className="mt-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
        <h2 className="text-sm font-semibold">Business outlook</h2>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
          {coverSentence(data.outlook.daysOfCover)}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-[11px] text-[var(--color-text-muted)]">On hand</dt>
            <dd className="font-semibold">{data.outlook.onHand}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--color-text-muted)]">Days of cover</dt>
            <dd className={`font-semibold ${stockToneText[coverTone(data.outlook.daysOfCover)]}`}>
              {data.outlook.daysOfCover ?? 'No recent sales'}
            </dd>
          </div>
          {data.outlook.sellThrough !== null && (
            <div>
              <dt className="text-[11px] text-[var(--color-text-muted)]">Sell-through</dt>
              <dd className="font-semibold">{data.outlook.sellThrough}%</dd>
            </div>
          )}
        </dl>
        {!data.includeFinance && (
          <p className="mt-3 text-xs text-[var(--color-text-muted)]">
            Cost, margin and revenue share are visible to owners and managers only.
          </p>
        )}
      </section>

      <section className="mt-5">
        <h2 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
          Products
        </h2>
        <ul className="divide-y divide-[var(--color-border)] rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
          {data.products.map((product) => (
            <li key={product.id}>
              <Link
                href={`/inventory/${encodeURIComponent(product.id)}`}
                className="flex items-center justify-between px-4 py-3 text-sm font-semibold hover:bg-[var(--color-bg-base)]"
              >
                {product.name}
                <span className="text-[var(--color-text-muted)]">View →</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
