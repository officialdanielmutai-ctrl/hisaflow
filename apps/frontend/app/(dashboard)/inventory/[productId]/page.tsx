'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { useRole } from '@/hooks/useRole';
import {
  abcTone,
  coverTone,
  lotDaysTone,
  lotStatusTone,
  movementTone,
  stockToneBadge,
  stockToneText,
} from '@/lib/stock-colours';
import StockPaceCards from '@/components/inventory/StockPaceCards';
import StockPaceChart from '@/components/inventory/StockPaceChart';
import {
  coverSentence,
  getProductStockAnalytics,
  getStockLots,
  getStockMovements,
  updateVariantTrackingMode,
  type ProductStockAnalytics,
  type StockLot,
  type StockMovementRow,
} from '@/services/stock-analytics.service';

export default function ProductStockPage() {
  const params = useParams<{ productId: string }>();
  const productId = params?.productId;
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const { canEditInventory } = useRole();
  const organizationId = membership?.organization.id;
  const currency = membership?.organization.currency || 'KES';

  const [data, setData] = useState<ProductStockAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lotsByVariant, setLotsByVariant] = useState<Record<string, StockLot[]>>({});
  const [movements, setMovements] = useState<StockMovementRow[]>([]);
  const [trackingBusy, setTrackingBusy] = useState<string | null>(null);
  const [trackingError, setTrackingError] = useState<string | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    async function loadDetails() {
      if (!data || !organizationId) return;
      try {
        const token = await getToken();
        if (!token) return;
        const variantsList = data.variants ?? [];
        const results = await Promise.all(
          variantsList.map((variant) =>
            getStockLots(token, organizationId as string, variant.id),
          ),
        );
        const map: Record<string, StockLot[]> = {};
        variantsList.forEach((variant, index) => {
          map[variant.id] = results[index]?.lots ?? [];
        });
        const movementResult = await getStockMovements(
          token,
          organizationId as string,
          { productId: data.product.id },
        );
        if (!cancelled) {
          setLotsByVariant(map);
          setMovements(movementResult.movements);
        }
      } catch {
        // Detail sections are supplementary; keep the analytics page usable.
      }
    }
    void loadDetails();
    return () => {
      cancelled = true;
    };
  }, [data, organizationId, getToken]);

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
  const variants = data.variants ?? [];
  const money = (value: number) =>
    `${currency} ${Math.round(value).toLocaleString()}`;

  const changeTracking = async (
    itemId: string,
    mode: 'NONE' | 'LOT' | 'LOT_EXPIRY',
  ) => {
    setTrackingBusy(itemId);
    setTrackingError(null);
    try {
      const token = await getToken();
      if (!token || !organizationId) return;
      await updateVariantTrackingMode(token, organizationId, itemId, mode);
      window.location.reload();
    } catch (err) {
      setTrackingError(
        err instanceof Error ? err.message : 'Could not update lot tracking',
      );
      setTrackingBusy(null);
    }
  };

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
            <span className={`rounded-full px-2.5 py-1 font-semibold ${stockToneBadge[coverTone(outlook.daysOfCover)]}`}>
              {outlook.daysOfCover} days cover
            </span>
          )}
          {outlook.movementClass && (
            <span className={`rounded-full px-2.5 py-1 font-semibold ${stockToneBadge[movementTone(outlook.movementClass)]}`}>
              {outlook.movementClass}
            </span>
          )}
          {hasFinance && outlook.abcClass && (
            <span className={`rounded-full px-2.5 py-1 font-semibold ${stockToneBadge[abcTone(outlook.abcClass)]}`}>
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
        <StockPaceChart periods={periods} />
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

      <section className="mt-5">
        <h2 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
          Variants, lots &amp; pack levels
        </h2>
        <div className="space-y-3">
          {variants.map((variant) => (
            <div
              key={variant.id}
              className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[var(--color-text-primary)]">
                    {variant.name}
                  </p>
                  <p className="text-xs text-[var(--color-text-muted)]">
                    {variant.quantity} {variant.unit} on hand · reorder at{' '}
                    {variant.reorderThreshold}
                  </p>
                </div>
                <div className="text-right text-xs text-[var(--color-text-secondary)]">
                  {variant.sellingPrice !== null && (
                    <p>Sell {money(variant.sellingPrice)}</p>
                  )}
                  {hasFinance &&
                    variant.costPrice !== undefined &&
                    variant.costPrice !== null && (
                      <p>Cost {money(variant.costPrice)}</p>
                    )}
                </div>
              </div>
              {canEditInventory && (
                <label className="mt-2 flex items-center gap-2 text-[11px] text-[var(--color-text-secondary)]">
                  Lot tracking
                  <select
                    aria-label={`Lot tracking for ${variant.name}`}
                    value={variant.trackingMode ?? 'NONE'}
                    disabled={trackingBusy === variant.id}
                    onChange={(event) =>
                      void changeTracking(
                        variant.id,
                        event.target.value as 'NONE' | 'LOT' | 'LOT_EXPIRY',
                      )
                    }
                    className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] px-2 py-1 text-[11px]"
                  >
                    <option value="NONE">Off</option>
                    <option value="LOT">Lot</option>
                    <option value="LOT_EXPIRY">Lot + expiry</option>
                  </select>
                </label>
              )}
              {trackingError && (
                <p className="mt-1 text-[11px] text-red-500">{trackingError}</p>
              )}
              {variant.packaging.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {variant.packaging.map((level) => (
                    <span
                      key={level.id}
                      className="rounded-full bg-[var(--color-bg-base)] px-2 py-0.5 text-[11px] text-[var(--color-text-secondary)]"
                    >
                      {level.name} = {level.baseQuantity} {variant.unit}
                      {level.barcode ? ` · ${level.barcode}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {(lotsByVariant[variant.id] ?? []).length > 0 && (
                <ul className="mt-3 divide-y divide-[var(--color-border)] text-xs">
                  {(lotsByVariant[variant.id] ?? []).map((lot) => (
                    <li
                      key={lot.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                    >
                      <span className="font-semibold">{lot.batchNumber}</span>
                      <span className={stockToneText[lotDaysTone(lot.daysLeft)]}>
                        {lot.expiryDate
                          ? new Date(lot.expiryDate).toLocaleDateString()
                          : 'no expiry'}
                        {lot.daysLeft !== null
                          ? lot.daysLeft < 0
                            ? ` · ${Math.abs(lot.daysLeft)}d overdue`
                            : ` · ${lot.daysLeft}d left`
                          : ''}
                      </span>
                      <span>
                        {Number(lot.quantity)} {variant.unit}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${stockToneBadge[lotStatusTone(lot.status)]}`}>
                        {lot.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="mt-5">
        <h2 className="mb-2 text-sm font-semibold text-[var(--color-text-secondary)]">
          Recent movements
        </h2>
        {movements.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">No movements yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)] rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
            {movements.slice(0, 20).map((movement) => (
              <li key={movement.id} className="px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    {movement.type} · {movement.item?.name ?? 'Item'}
                  </span>
                  <span>
                    {Number(movement.quantityChange) > 0 ? '+' : ''}
                    {Number(movement.quantityChange)} {movement.item?.unit ?? ''}
                  </span>
                </div>
                <div className="mt-0.5 text-[var(--color-text-muted)]">
                  {new Date(movement.createdAt).toLocaleString()}
                  {movement.reason ? ` · ${movement.reason}` : ''}
                  {movement.lotLinks && movement.lotLinks.length > 0
                    ? ` · lots: ${movement.lotLinks
                        .map((link) => link.lot?.batchNumber ?? '')
                        .filter(Boolean)
                        .join(', ')}`
                    : ''}
                </div>
              </li>
            ))}
          </ul>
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
