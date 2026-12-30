/**
 * Compact KES label for small dashboard chart tags.
 * - below KES 1,000: exact shillings (e.g. KES 450) — hundreds must not
 *   collapse into "KES 0k";
 * - KES 1,000–999,999: one decimal of thousands when not whole (KES 1.5k),
 *   whole thousands without decimals (KES 12k);
 * - millions: one decimal of millions (KES 1.2m).
 */
export function formatCompactKes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1000) return `KES ${Math.round(value)}`;
  if (value < 1_000_000) {
    const thousands = value / 1000;
    return `KES ${
      Number.isInteger(Math.round(thousands * 10) / 10)
        ? Math.round(thousands)
        : thousands.toFixed(1)
    }k`;
  }
  return `KES ${(value / 1_000_000).toFixed(1)}m`;
}
