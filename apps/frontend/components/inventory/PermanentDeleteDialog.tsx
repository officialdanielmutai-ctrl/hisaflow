'use client';

import { useEffect, useRef } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { Product } from '@/services/inventory.service';

export interface PermanentDeleteDialogProps {
  product: Product | null;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirmation for the destructive, irreversible inventory delete. It is opened
 * from the item's long-press / right-click menu, so it spells out that the
 * action cannot be undone and that any remaining stock goes with the item.
 */
export function PermanentDeleteDialog({
  product,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: PermanentDeleteDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!product) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && event.defaultPrevented === false) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    cancelRef.current?.focus();
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [product, busy, onCancel]);

  if (!product) return null;

  const variantCount = product.variants.length;
  const variantLabel = variantCount === 1 ? 'variant' : 'variants';

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-4 sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="permanent-delete-title"
        aria-describedby="permanent-delete-description"
        className="w-full max-w-md rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-5 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2
              id="permanent-delete-title"
              className="text-base font-bold text-[var(--color-text-primary)]"
            >
              Permanently delete “{product.name}”?
            </h2>
            <p
              id="permanent-delete-description"
              className="mt-1 text-sm text-[var(--color-text-secondary)]"
            >
              This cannot be undone. It permanently removes the product and all{' '}
              {variantCount} {variantLabel} from your inventory, along with any
              stock still recorded on them.
            </p>
            <p className="mt-2 text-xs text-[var(--color-text-muted)]">
              Items with recorded sales or stock history cannot be permanently
              deleted — the ledger must stay intact, so the deletion will be
              refused.
            </p>
            {error && (
              <p role="alert" className="mt-3 text-sm font-semibold text-red-600">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] rounded-xl border border-[var(--color-border)] px-4 text-sm font-semibold text-[var(--color-text-primary)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Delete permanently
          </button>
        </div>
      </div>
    </div>
  );
}

export default PermanentDeleteDialog;
