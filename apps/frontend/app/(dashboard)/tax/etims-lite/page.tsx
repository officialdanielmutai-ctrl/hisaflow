'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@clerk/nextjs';
import useSWR from 'swr';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  PhoneCall,
} from 'lucide-react';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import {
  getEtimsLiteSaleExport,
  listEtimsLitePending,
  markEtimsLiteSaleIssued,
  type EtimsLiteSaleExport,
} from '@/services/tax.service';

const CACHE_KEY_PREFIX = 'hisaflow_etims_lite_';

export default function EtimsLiteHelperPage() {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const organizationId = membership?.organization?.id ?? null;

  const { data: pending, isLoading, error: loadError, mutate } = useSWR(
    organizationId ? ['etims-lite-pending', organizationId] : null,
    async () => {
      const token = await getToken();
      if (!token) return [];
      return listEtimsLitePending(token, organizationId as string);
    },
  );

  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [saleExport, setSaleExport] = useState<EtimsLiteSaleExport | null>(null);
  const [kraInvoiceNo, setKraInvoiceNo] = useState('');
  const [kraCreditNoteNo, setKraCreditNoteNo] = useState('');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!organizationId || !selectedSaleId) return;
    let active = true;
    (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const data = await getEtimsLiteSaleExport(
          token,
          organizationId,
          selectedSaleId,
        );
        if (!active) return;
        setSaleExport(data);
        try {
          localStorage.setItem(
            `${CACHE_KEY_PREFIX}${selectedSaleId}`,
            JSON.stringify(data),
          );
        } catch {
          // ignore storage quota errors
        }
      } catch {
        // Offline fallback: read previously loaded export from localStorage
        try {
          const cached = localStorage.getItem(
            `${CACHE_KEY_PREFIX}${selectedSaleId}`,
          );
          if (cached && active) {
            setSaleExport(JSON.parse(cached) as EtimsLiteSaleExport);
          }
        } catch {
          // ignore parse errors
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [organizationId, selectedSaleId, getToken]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleMarkIssued = async () => {
    if (!organizationId || !selectedSaleId || !kraInvoiceNo.trim()) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      await markEtimsLiteSaleIssued(token, organizationId, selectedSaleId, {
        kraInvoiceNo: kraInvoiceNo.trim(),
        kraCreditNoteNo: kraCreditNoteNo.trim() || undefined,
      });
      setNotice(`Recorded KRA invoice ${kraInvoiceNo.trim()}.`);
      setKraInvoiceNo('');
      setKraCreditNoteNo('');
      setSelectedSaleId(null);
      setSaleExport(null);
      await mutate();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to record KRA invoice',
      );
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
          <h1 className="text-xl font-bold tracking-tight">eTIMS Lite helper</h1>
          <p className="text-xs text-[var(--color-text-secondary)]">
            Issue on KRA *222*5# or eCitizen, then record the KRA invoice number.
          </p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <a
          href="tel:*222%23"
          className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-4 py-3 text-sm font-semibold"
        >
          <PhoneCall className="h-4 w-4 text-[var(--color-accent)]" />
          Dial *222*5#
        </a>
        <a
          href="https://ecitizen.kra.go.ke"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-4 py-3 text-sm font-semibold"
        >
          <ExternalLink className="h-4 w-4 text-[var(--color-accent)]" />
          Open eCitizen
        </a>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--color-status-success)]/30 bg-[var(--color-status-success)]/10 p-3 text-sm text-[var(--color-status-success)]">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}

      {(error || loadError) && (
        <div className="rounded-2xl border border-[var(--color-status-critical)]/30 bg-[var(--color-status-critical)]/10 p-3 text-sm text-[var(--color-status-critical)]">
          {error ??
            (loadError instanceof Error
              ? loadError.message
              : 'Enable eTIMS Lite in Tax Settings to use this helper.')}
        </div>
      )}

      {saleExport && (
        <section className="space-y-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Step 1: Copy sale details</h2>
            <button
              type="button"
              onClick={() => {
                setSelectedSaleId(null);
                setSaleExport(null);
              }}
              className="text-xs text-[var(--color-text-secondary)] underline"
            >
              Back to list
            </button>
          </div>

          <div className="space-y-2">
            {saleExport.lines.map((line, idx) => (
              <div
                key={idx}
                className="space-y-1.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] p-3 text-xs"
              >
                <CopyRow
                  label="Item"
                  value={line.itemName}
                  copied={copiedField === `item-${idx}`}
                  onCopy={() => copyValue(`item-${idx}`, line.itemName)}
                />
                <CopyRow
                  label="Quantity"
                  value={line.quantity}
                  copied={copiedField === `qty-${idx}`}
                  onCopy={() => copyValue(`qty-${idx}`, line.quantity)}
                />
                <CopyRow
                  label="Unit price"
                  value={line.unitPrice}
                  copied={copiedField === `price-${idx}`}
                  onCopy={() => copyValue(`price-${idx}`, line.unitPrice)}
                />
                <CopyRow
                  label="Tax type"
                  value={line.taxCategoryCode}
                  copied={copiedField === `tax-${idx}`}
                  onCopy={() => copyValue(`tax-${idx}`, line.taxCategoryCode)}
                />
              </div>
            ))}
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] p-3 text-xs">
              <CopyRow
                label="Total gross"
                value={saleExport.totals.grossAmount}
                copied={copiedField === 'total'}
                onCopy={() => copyValue('total', saleExport.totals.grossAmount)}
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-[var(--color-border)] pt-3">
            <h3 className="text-sm font-semibold">
              Step 2: Record KRA invoice number
            </h3>
            <input
              type="text"
              value={kraInvoiceNo}
              onChange={(e) => setKraInvoiceNo(e.target.value)}
              placeholder="KRA invoice / receipt number"
              className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 text-sm"
            />
            <input
              type="text"
              value={kraCreditNoteNo}
              onChange={(e) => setKraCreditNoteNo(e.target.value)}
              placeholder="KRA credit note number (optional)"
              className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 text-sm"
            />
            <button
              type="button"
              disabled={busy || !kraInvoiceNo.trim()}
              onClick={handleMarkIssued}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-accent)] px-5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Mark as issued on KRA
            </button>
          </div>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Pending KRA eTIMS Lite sales</h2>
        {isLoading ? (
          <div className="h-28 animate-pulse rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]" />
        ) : !pending || pending.length === 0 ? (
          <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 text-center text-sm text-[var(--color-text-secondary)]">
            No pending eTIMS Lite sales.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border)] rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]">
            {pending.map((sale) => (
              <li key={sale.saleId}>
                <button
                  type="button"
                  onClick={() => setSelectedSaleId(sale.saleId)}
                  className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-[var(--color-bg-base)]"
                >
                  <div>
                    <p className="text-sm font-semibold">{sale.label}</p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                      Tax {sale.taxCategoryCode} ·{' '}
                      {new Date(sale.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-semibold">
                    {sale.grossAmount}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function CopyRow({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[var(--color-text-secondary)]">{label}</span>
      <button
        type="button"
        onClick={onCopy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2.5 py-1 font-mono font-semibold"
      >
        <span>{value}</span>
        <Copy className="h-3 w-3 text-[var(--color-text-muted)]" />
        {copied && (
          <span className="text-[10px] text-[var(--color-status-success)]">
            Copied
          </span>
        )}
      </button>
    </div>
  );
}
