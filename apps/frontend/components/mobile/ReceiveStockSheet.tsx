'use client';

import { useState, type FormEvent } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { receiveStock, type InventoryItem } from '@/services/inventory.service';
import { PackagePlus, X } from 'lucide-react';

interface ReceiveStockSheetProps {
  item: InventoryItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

export default function ReceiveStockSheet({
  item,
  open,
  onOpenChange,
  onSuccess,
}: ReceiveStockSheetProps) {
  const [quantity, setQuantity] = useState(1);
  const [selectedPackIndex, setSelectedPackIndex] = useState(0);
  const [note, setNote] = useState('');
  const [lotNumber, setLotNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [supplier, setSupplier] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const isTracked = !!item && (item.trackingMode ?? 'NONE') !== 'NONE';
  const requiresExpiry = item?.trackingMode === 'LOT_EXPIRY';
  const selectedPackBase =
    selectedPackIndex > 0
      ? Number(
          item?.packaging?.[selectedPackIndex - 1]?.baseQuantity ??
            item?.packaging?.[selectedPackIndex - 1]?.quantityPerUnit ??
            1,
        )
      : 1;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !membership?.organization.id) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      const pack =
        selectedPackIndex > 0 ? item.packaging?.[selectedPackIndex - 1] : undefined;
      await receiveStock(token, membership.organization.id, {
        itemId: item.id,
        quantity,
        ...(pack ? { packLevelId: pack.id } : {}),
        ...(isTracked
          ? {
              batchNumber: lotNumber.trim() || undefined,
              expiryDate: expiryDate || undefined,
              unitCost: unitCost.trim() !== '' ? Number(unitCost) : undefined,
              supplierName: supplier.trim() || undefined,
            }
          : {}),
        note: note.trim() || `Stock received for ${item.name}`,
      });
      setQuantity(1);
      setSelectedPackIndex(0);
      setNote('');
      setLotNumber('');
      setExpiryDate('');
      setUnitCost('');
      setSupplier('');
      onSuccess();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log stock');
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setQuantity(1);
    setSelectedPackIndex(0);
    setNote('');
    setLotNumber('');
    setExpiryDate('');
    setUnitCost('');
    setSupplier('');
    setError(null);
    onOpenChange(false);
  };

  return (
    <>
      {/* Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40"
          onClick={handleClose}
        />
      )}

      {/* Sheet */}
      <div
        className={`fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-[var(--color-bg-surface)] shadow-2xl transition-transform duration-300 ${
          open ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="p-6">
          {/* Handle */}
          <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-[var(--color-border)]" />

          {/* Header */}
          <div className="flex items-start justify-between mb-5">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-[var(--color-accent)]/10 p-2">
                <PackagePlus className="h-5 w-5 text-[var(--color-accent)]" />
              </div>
              <div>
                <h2 className="text-lg font-bold">Receive Stock</h2>
                <p className="text-sm text-[var(--color-text-secondary)] truncate max-w-[220px]">
                  {item?.name}
                </p>
              </div>
            </div>
            <button
              onClick={handleClose}
              className="rounded-full p-1.5 hover:bg-[var(--color-bg-base)] text-[var(--color-text-muted)]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Current stock info */}
          {item && (
            <div className="mb-5 rounded-xl bg-[var(--color-bg-base)] border border-[var(--color-border)] p-3 flex items-center justify-between">
              <span className="text-sm text-[var(--color-text-secondary)]">Current stock</span>
              <span className="font-bold text-lg">
                {item.quantity} <span className="text-sm font-normal text-[var(--color-text-secondary)]">{item.unit}</span>
              </span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {/* Quantity */}
            <div>
              <label className="mb-1.5 block text-sm font-semibold">
                Quantity received *
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setQuantity(Math.max(1, quantity - 1))}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] text-xl font-bold hover:border-[var(--color-accent)] transition-colors"
                >
                  −
                </button>
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
                  className="w-full rounded-xl border border-[var(--color-border)] bg-transparent px-4 py-3 text-center text-lg font-bold focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                  required
                />
                <select
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-2 py-3 text-sm font-semibold w-32 focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                  value={selectedPackIndex}
                  onChange={(e) => setSelectedPackIndex(Number(e.target.value))}
                >
                  <option value={0}>{item?.unit ? item.unit + 's' : 'Units'}</option>
                  {item?.packaging?.map((p, i) => (
                    <option key={i} value={i + 1}>{p.name ? p.name + 's' : `Pack ${i+1}`}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setQuantity(quantity + 1)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-accent)] text-xl font-bold text-white hover:opacity-90 transition-opacity"
                >
                  +
                </button>
              </div>
              {item && (
                <p className="mt-1.5 text-xs text-[var(--color-text-secondary)]">
                  New total will be: <strong>{item.quantity + quantity * selectedPackBase} {item.unit}</strong>
                </p>
              )}
            </div>

            {isTracked && (
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] p-3">
                <div className="col-span-2">
                  <label htmlFor="receive-lot" className="mb-1 block text-sm font-semibold">
                    Lot / batch number
                  </label>
                  <input
                    id="receive-lot"
                    type="text"
                    placeholder="e.g. BATCH-2026-01"
                    className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                    value={lotNumber}
                    onChange={(e) => setLotNumber(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="receive-expiry" className="mb-1 block text-sm font-semibold">
                    Expiry date{requiresExpiry ? ' *' : ''}
                  </label>
                  <input
                    id="receive-expiry"
                    type="date"
                    required={requiresExpiry}
                    className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="receive-cost" className="mb-1 block text-sm font-semibold">
                    Unit cost per {item?.unit ?? 'unit'}
                  </label>
                  <input
                    id="receive-cost"
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder={item?.costPrice != null ? String(item.costPrice) : '0.00'}
                    className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                    value={unitCost}
                    onChange={(e) => setUnitCost(e.target.value)}
                  />
                </div>
                <div className="col-span-2">
                  <label htmlFor="receive-supplier" className="mb-1 block text-sm font-semibold">
                    Supplier (optional)
                  </label>
                  <input
                    id="receive-supplier"
                    type="text"
                    className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                    value={supplier}
                    onChange={(e) => setSupplier(e.target.value)}
                  />
                </div>
                <p className="col-span-2 text-[11px] text-[var(--color-text-secondary)]">
                  This variant is lot-tracked ({item?.trackingMode === 'LOT_EXPIRY' ? 'lot + expiry' : 'lot only'}). Each receipt adds its own batch; sales take the earliest-expiring lot first.
                </p>
              </div>
            )}

            {/* Note */}
            <div>
              <label className="mb-1.5 block text-sm font-semibold">Note (optional)</label>
              <input
                type="text"
                placeholder="e.g. Delivery from supplier"
                className="w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            {error && (
              <p className="text-sm text-red-500">{error}</p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="h-13 w-full rounded-2xl bg-[var(--color-accent)] py-3 font-semibold text-white shadow-sm hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {loading ? 'Saving...' : `Receive ${quantity} ${item?.unit ?? 'units'}`}
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
