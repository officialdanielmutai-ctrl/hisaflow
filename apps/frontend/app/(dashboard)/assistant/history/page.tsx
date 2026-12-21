'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@clerk/nextjs';
import useSWR, { useSWRConfig } from 'swr';
import { ArrowLeft, History, Loader2 } from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { revalidateAfterAssistantWrite } from '@/lib/assistant-refresh';
import {
  executeAssistantProposal,
  listAssistantProposals,
  type AssistantProposalStatus,
} from '@/services/assistant.service';
import ProposalCard from '@/components/assistant/ProposalCard';

const FILTERS: { label: string; value: 'ALL' | AssistantProposalStatus }[] = [
  { label: 'All', value: 'ALL' },
  { label: 'Executed', value: 'EXECUTED' },
  { label: 'Failed', value: 'FAILED' },
  { label: 'Rejected', value: 'REJECTED' },
  { label: 'Expired', value: 'EXPIRED' },
];

export default function AssistantApprovalHistoryPage() {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const orgId = membership?.organization.id;
  const { mutate: mutateCache } = useSWRConfig();

  const [filter, setFilter] = useState<'ALL' | AssistantProposalStatus>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const {
    data: proposals,
    isLoading,
    mutate,
  } = useSWR(
    orgId ? ['assistant-proposal-history', orgId, filter] : null,
    async () => {
      const token = await getToken();
      if (!token || !orgId) return [];
      return listAssistantProposals(
        token,
        orgId,
        filter === 'ALL' ? undefined : filter,
      );
    },
  );

  const handleRetry = async (id: string) => {
    if (!orgId) return;
    setBusyId(id);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      const outcome = await executeAssistantProposal(id, token, orgId);
      setResults((prev) => ({
        ...prev,
        [id]: outcome.idempotent
          ? 'Already applied earlier.'
          : 'Applied successfully.',
      }));
      await revalidateAfterAssistantWrite(mutateCache);
      await mutate();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not execute proposal.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const historyItems = (proposals ?? []).filter((p) =>
    filter === 'ALL' ? p.status !== 'PROPOSED' : true,
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 pb-24">
      <header className="flex items-center gap-3">
        <Link
          href="/assistant"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--color-border)]"
          aria-label="Back to Assistant"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div className="flex items-center gap-2">
          <History className="h-5 w-5 text-[var(--color-accent)]" />
          <div>
            <h1 className="text-lg font-bold text-[var(--color-text-primary)]">
              Approval history
            </h1>
            <p className="text-xs text-[var(--color-text-secondary)]">
              Past approved, executed, rejected, and failed assistant proposals.
            </p>
          </div>
        </div>
      </header>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((item) => (
          <button
            key={item.value}
            type="button"
            onClick={() => setFilter(item.value)}
            className={`min-h-[36px] rounded-full border px-3 text-xs font-semibold transition ${
              filter === item.value
                ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
                : 'border-[var(--color-border)] bg-[var(--color-bg-surface)] text-[var(--color-text-secondary)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="text-sm font-semibold text-red-600">
          {error}
        </p>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center py-12 text-sm text-[var(--color-text-secondary)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Loading approval history…
        </div>
      ) : historyItems.length === 0 ? (
        <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 text-center text-sm text-[var(--color-text-secondary)]">
          No past proposals found for this filter.
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {historyItems.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              busy={busyId === proposal.id}
              result={results[proposal.id] ?? null}
              onExecute={(id) => void handleRetry(id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
