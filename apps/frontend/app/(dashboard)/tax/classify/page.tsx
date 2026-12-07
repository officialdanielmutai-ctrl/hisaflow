'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@clerk/nextjs';
import useSWR from 'swr';
import { ArrowLeft, CheckCircle2, Loader2, Tag } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import {
  bulkClassifyTaxItems,
  listNeedsReviewItems,
  listPublicTaxCategories,
} from '@/services/tax.service';
import { formatCurrency } from '@/lib/utils';

export default function TaxClassifyPage() {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization?.id ?? null;

  const { data: items, isLoading, mutate } = useSWR(
    organizationId ? ['tax-needs-review', organizationId] : null,
    async () => {
      const token = await getToken();
      if (!token) return [];
      return listNeedsReviewItems(token, organizationId as string);
    },
  );

  const { data: categories } = useSWR(
    organizationId ? ['tax-public-categories', organizationId] : null,
    async () => {
      const token = await getToken();
      if (!token) return [];
      return listPublicTaxCategories(token, organizationId as string);
    },
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [taxCategoryId, setTaxCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleBulkApply = async () => {
    if (!organizationId || selectedIds.length === 0 || !taxCategoryId) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      const res = await bulkClassifyTaxItems(token, organizationId, {
        inventoryItemIds: selectedIds,
        taxCategoryId,
      });
      setNotice(`Updated ${res.updated} item(s).`);
      setSelectedIds([]);
      await mutate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to classify items');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 pb-24">
      <header className="flex items-center gap-3">
        <Link
          href="/tax"
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--color-border)]"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-xl font-bold tracking-tight">
            Fix before filing
          </h1>
          <p className="text-xs text-[var(--color-text-secondary)]">
            Assign a verified tax category to items flagged as needing review.
          </p>
        </div>
      </header>

      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--color-status-success)]/30 bg-[var(--color-status-success)]/10 p-3 text-sm text-[var(--color-status-success)]">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-[var(--color-status-critical)]/30 bg-[var(--color-status-critical)]/10 p-3 text-sm text-[var(--color-status-critical)]">
          {error}
        </div>
      )}

      <section className="space-y-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex-1 text-sm">
            <span className="text-xs font-medium text-[var(--color-text-muted)]">
              Assign tax category to selected ({selectedIds.length})
            </span>
            <select
              value={taxCategoryId}
              onChange={(e) => setTaxCategoryId(e.target.value)}
              className="mt-1 h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 text-sm outline-none focus:border-[var(--color-accent)]"
            >
              <option value="">Select category…</option>
              {(categories ?? []).map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.code} — {cat.name} ({Math.round(Number(cat.rate) * 100)}%)
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || selectedIds.length === 0 || !taxCategoryId}
            onClick={handleBulkApply}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Tag className="h-4 w-4" />
            )}
            Apply category
          </button>
        </div>
      </section>

      {isLoading ? (
        <div className="h-32 animate-pulse rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]" />
      ) : !items || items.length === 0 ? (
        <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 text-center text-sm text-[var(--color-text-secondary)]">
          All items in this period have a verified tax category.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--color-border)] rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
          {items.map((item) => (
            <li
              key={`${item.sourceType}-${item.id}`}
              className="flex items-start gap-3 p-4"
            >
              <input
                type="checkbox"
                checked={selectedIds.includes(item.id)}
                onChange={() => toggle(item.id)}
                className="mt-1"
              />
              <div className="flex-1 text-sm">
                <p className="font-semibold">{item.itemName}</p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  {item.taxRuleReason ?? 'Needs review'} ·{' '}
                  {formatCurrency(item.grossAmount, 'KES')}
                </p>
              </div>
              <span className="rounded-full bg-[var(--color-status-warning)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-status-warning)]">
                Needs review
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
