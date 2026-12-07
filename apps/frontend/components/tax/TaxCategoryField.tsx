'use client';

import { useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import useSWR from 'swr';
import { HelpCircle, Sparkles } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import {
  listPublicTaxCategories,
  searchItemClassifications,
  suggestItemTaxCategory,
  type PublicItemClassification,
} from '@/services/tax.service';

interface TaxCategoryFieldProps {
  itemName: string;
  itemCategory?: string;
  taxCategoryId?: string;
  itemClassificationCode?: string;
  onChangeTaxCategoryId: (value: string | undefined) => void;
  onChangeItemClassificationCode?: (value: string | undefined) => void;
}

export function TaxCategoryField({
  itemName,
  itemCategory,
  taxCategoryId,
  itemClassificationCode,
  onChangeTaxCategoryId,
  onChangeItemClassificationCode,
}: TaxCategoryFieldProps) {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization?.id ?? null;

  const { data: categories } = useSWR(
    organizationId ? ['tax-public-categories', organizationId] : null,
    async () => {
      const token = await getToken();
      if (!token) return [];
      return listPublicTaxCategories(token, organizationId as string);
    },
  );

  const [reasonText, setReasonText] = useState<string | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [unspscQuery, setUnspscQuery] = useState(itemClassificationCode ?? '');
  const [unspscResults, setUnspscResults] = useState<PublicItemClassification[]>([]);

  const handleSuggest = async () => {
    if (!organizationId || !itemName.trim()) return;
    setSuggesting(true);
    try {
      const token = await getToken();
      if (!token) return;
      const suggestion = await suggestItemTaxCategory(token, organizationId, {
        itemName,
        itemCategory,
      });
      if (suggestion.categoryId) {
        onChangeTaxCategoryId(suggestion.categoryId);
      }
      setNeedsReview(suggestion.needsReview);
      setReasonText(suggestion.reasonText);
    } finally {
      setSuggesting(false);
    }
  };

  const handleUnspscSearch = async (q: string) => {
    setUnspscQuery(q);
    if (!q.trim()) {
      onChangeItemClassificationCode?.(undefined);
      setUnspscResults([]);
      return;
    }
    if (!organizationId || q.trim().length < 2) return;
    const token = await getToken();
    if (!token) return;
    const rows = await searchItemClassifications(token, organizationId, q.trim());
    setUnspscResults(rows.slice(0, 5));
  };

  return (
    <div className="space-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">Tax category (optional)</span>
        <div className="flex items-center gap-2">
          {needsReview && (
            <span className="rounded-full bg-[var(--color-status-warning)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--color-status-warning)]">
              Needs review
            </span>
          )}
          <button
            type="button"
            disabled={suggesting || !itemName.trim()}
            onClick={handleSuggest}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-accent)] disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            {suggesting ? 'Checking…' : 'Suggest rate'}
          </button>
        </div>
      </div>

      <select
        value={taxCategoryId ?? ''}
        onChange={(e) => {
          onChangeTaxCategoryId(e.target.value || undefined);
          setNeedsReview(false);
        }}
        className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2.5 py-1.5 text-xs"
      >
        <option value="">Use automatic / org default</option>
        {(categories ?? []).map((cat) => (
          <option key={cat.id} value={cat.id}>
            {cat.code} — {cat.name} ({Math.round(Number(cat.rate) * 100)}%)
          </option>
        ))}
      </select>

      {reasonText && (
        <p className="flex items-start gap-1.5 text-[11px] text-[var(--color-text-secondary)]">
          <HelpCircle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>Why this rate: {reasonText}</span>
        </p>
      )}

      {onChangeItemClassificationCode && (
        <div>
          <input
            type="text"
            value={unspscQuery}
            onChange={(e) => handleUnspscSearch(e.target.value)}
            placeholder="KRA UNSPSC code or item search (optional)"
            className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2.5 py-1.5 text-xs"
          />
          {unspscResults.length > 0 && (
            <ul className="mt-1 max-h-28 overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] text-xs">
              {unspscResults.map((row) => (
                <li key={row.code}>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeItemClassificationCode(row.code);
                      setUnspscQuery(`${row.code} — ${row.name}`);
                      setUnspscResults([]);
                    }}
                    className="w-full px-2.5 py-1 text-left hover:bg-[var(--color-bg-base)]"
                  >
                    <span className="font-mono font-medium">{row.code}</span> ·{' '}
                    {row.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
