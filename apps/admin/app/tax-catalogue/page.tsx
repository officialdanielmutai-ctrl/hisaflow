'use client';

import React, { useState } from 'react';
import useSWR from 'swr';
import { AdminShell } from '../../components/admin-shell';
import { adminFetch } from '../../lib/api-client';
import { CheckCircle2, Plus, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';

interface TaxCategoryRow {
  id: string;
  code: string;
  name: string;
  kind: string;
  rate: string | number;
  status: 'DRAFT' | 'VERIFIED' | 'RETIRED';
  legalReference: string;
  sourceUrl: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  freshness?: 'fresh' | 'amber_90d' | 'red_180d' | 'expired';
}

interface CatalogueHealth {
  summary: {
    total: number;
    draft: number;
    retired: number;
    notVerified: number;
    current: number;
    amber90d: number;
    red180d: number;
    expired: number;
    future: number;
  };
  upcomingReminders: string[];
}

export default function TaxCatalogueAdminPage() {
  const {
    data: categories,
    mutate: mutateCategories,
    isLoading,
  } = useSWR<TaxCategoryRow[]>('/admin/tax/catalogue', (url: string) =>
    adminFetch<TaxCategoryRow[]>(url),
  );

  const { data: health, mutate: mutateHealth } = useSWR<CatalogueHealth>(
    '/admin/tax/catalogue/health',
    (url: string) => adminFetch<CatalogueHealth>(url),
  );

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState('VAT');
  const [rate, setRate] = useState('0.16');
  const [legalReference, setLegalReference] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('2026-07-01');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshAll = async () => {
    await Promise.all([mutateCategories(), mutateHealth()]);
  };

  const handleSeedOscu = async () => {
    setError(null);
    setFeedback(null);
    try {
      const res = await adminFetch<{ created: number }>(
        '/admin/tax/catalogue/seed-oscu-drafts',
        { method: 'POST' },
      );
      setFeedback(`Seeded ${res.created} OSCU draft category(ies).`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Seed failed');
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await adminFetch('/admin/tax/catalogue', {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim(),
          name: name.trim(),
          kind,
          rate,
          legalReference: legalReference.trim(),
          sourceUrl: sourceUrl.trim(),
          effectiveFrom: new Date(effectiveFrom).toISOString(),
        }),
      });
      setFeedback(`Created DRAFT category ${code.trim()}. A different verifier must verify it.`);
      setCode('');
      setName('');
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create draft');
    }
  };

  const handleVerify = async (id: string) => {
    setError(null);
    setFeedback(null);
    try {
      await adminFetch(`/admin/tax/catalogue/${id}/verify`, { method: 'POST' });
      setFeedback('Category verified.');
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const handleRetire = async (id: string) => {
    setError(null);
    setFeedback(null);
    try {
      await adminFetch(`/admin/tax/catalogue/${id}/retire`, { method: 'POST' });
      setFeedback('Category retired.');
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retire failed');
    }
  };

  return (
    <AdminShell>
      <div className="space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">Tax Catalogue Governance</h1>
            <p className="text-sm text-zinc-400">
              Two-person verification rule: editors create drafts; a different
              verifier approves them.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSeedOscu}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-medium hover:bg-zinc-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Seed OSCU Drafts
            </button>
          </div>
        </div>

        {feedback && (
          <div className="rounded-lg border border-emerald-700 bg-emerald-950/50 p-3 text-sm text-emerald-300">
            {feedback}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-red-700 bg-red-950/50 p-3 text-sm text-red-300">
            {error}
          </div>
        )}

        {health && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            <Stat label="Current" value={health.summary.current} />
            <Stat label="Draft" value={health.summary.draft} />
            <Stat label="Retired" value={health.summary.retired} />
            <Stat label="Amber (90d+)" value={health.summary.amber90d} />
            <Stat label="Red (180d+)" value={health.summary.red180d} />
            <Stat label="Expired" value={health.summary.expired} />
          </div>
        )}

        <form
          onSubmit={handleCreateDraft}
          className="grid gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:grid-cols-3"
        >
          <input
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code (e.g. VAT_STD_16)"
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (e.g. VAT Standard 16%)"
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          >
            <option value="VAT">VAT</option>
            <option value="TOT">TOT</option>
            <option value="EXEMPT">EXEMPT</option>
            <option value="ZERO_RATED">ZERO_RATED</option>
            <option value="NON_VAT">NON_VAT</option>
          </select>
          <input
            required
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            placeholder="Rate (e.g. 0.16)"
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            required
            value={legalReference}
            onChange={(e) => setLegalReference(e.target.value)}
            placeholder="Legal reference (e.g. VAT Act Cap 476 s.5)"
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            required
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="Official KRA source URL"
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            type="date"
            required
            value={effectiveFrom}
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            <Plus className="h-4 w-4" />
            Create Draft
          </button>
        </form>

        <div className="overflow-x-auto rounded-xl border border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-800 bg-zinc-900/80 text-xs uppercase text-zinc-400">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Rate</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Legal Ref</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-zinc-400">
                    Loading catalogue…
                  </td>
                </tr>
              ) : (
                (categories ?? []).map((cat) => (
                  <tr key={cat.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{cat.code}</td>
                    <td className="px-4 py-3">{cat.name}</td>
                    <td className="px-4 py-3 font-mono">
                      {(Number(cat.rate) * 100).toFixed(2)}%
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-xs">
                        {cat.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-400">
                      {cat.legalReference}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex gap-2">
                        {cat.status === 'DRAFT' && (
                          <button
                            type="button"
                            onClick={() => handleVerify(cat.id)}
                            className="inline-flex items-center gap-1 rounded bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-600"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Verify
                          </button>
                        )}
                        {cat.status !== 'RETIRED' && (
                          <button
                            type="button"
                            onClick={() => handleRetire(cat.id)}
                            className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Retire
                          </button>
                        )}
                        {cat.status === 'VERIFIED' && (
                          <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Active
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <p className="text-xs text-zinc-400">{label}</p>
      <p className="mt-1 text-xl font-bold">{value}</p>
    </div>
  );
}
