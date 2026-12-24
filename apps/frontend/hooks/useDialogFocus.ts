'use client';

import { useEffect, useRef } from 'react';

/**
 * Keeps keyboard focus inside an open dialog and restores it to the element
 * that opened the dialog when it closes. Escape calls the latest onClose
 * (kept in a ref so inline handlers don't retrigger the effect).
 *
 * Usage: `const ref = useDialogFocus(open, close); <div ref={ref} role="dialog">…`.
 */
export function useDialogFocus(open: boolean, onClose: () => void) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous =
      typeof document !== 'undefined'
        ? (document.activeElement as HTMLElement | null)
        : null;
    const container = containerRef.current;
    const focusable = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.();
    };
  }, [open]);

  return containerRef;
}
