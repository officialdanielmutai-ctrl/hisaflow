export type StockTone = 'success' | 'warning' | 'critical' | 'info' | 'neutral';

/** Text colour class using the shared CSS theme tokens (never hard-coded hex). */
export const stockToneText: Record<StockTone, string> = {
  success: 'text-[var(--color-status-success)]',
  warning: 'text-[var(--color-status-warning)]',
  critical: 'text-[var(--color-status-critical)]',
  info: 'text-[var(--color-status-info)]',
  neutral: 'text-[var(--color-text-muted)]',
};

/** Soft pill background + text for status chips, still theme-token based. */
export const stockToneBadge: Record<StockTone, string> = {
  success:
    'bg-[var(--color-status-success)]/10 text-[var(--color-status-success)] border border-[var(--color-status-success)]/25',
  warning:
    'bg-[var(--color-status-warning)]/10 text-[var(--color-status-warning)] border border-[var(--color-status-warning)]/25',
  critical:
    'bg-[var(--color-status-critical)]/10 text-[var(--color-status-critical)] border border-[var(--color-status-critical)]/25',
  info: 'bg-[var(--color-status-info)]/10 text-[var(--color-status-info)] border border-[var(--color-status-info)]/25',
  neutral:
    'bg-[var(--color-bg-base)] text-[var(--color-text-secondary)] border border-[var(--color-border)]',
};

/** Positive change = success, negative = critical, flat/unknown = muted. */
export function changeTone(value: number | null | undefined): StockTone {
  if (value === null || value === undefined || value === 0) return 'neutral';
  return value > 0 ? 'success' : 'critical';
}

export function movementTone(movementClass?: string | null): StockTone {
  switch ((movementClass ?? '').toUpperCase()) {
    case 'FAST':
      return 'success';
    case 'MEDIUM':
      return 'info';
    case 'SLOW':
      return 'warning';
    case 'DEAD':
      return 'critical';
    default:
      return 'neutral';
  }
}

export function abcTone(abcClass?: string | null): StockTone {
  switch ((abcClass ?? '').toUpperCase()) {
    case 'A':
      return 'success';
    case 'B':
      return 'warning';
    case 'C':
      return 'neutral';
    default:
      return 'neutral';
  }
}

/** Days of cover: < 3 days critical, < 7 days warning, otherwise success. */
export function coverTone(daysOfCover?: number | null): StockTone {
  if (daysOfCover === null || daysOfCover === undefined) return 'neutral';
  if (daysOfCover < 3) return 'critical';
  if (daysOfCover < 7) return 'warning';
  return 'success';
}

export function lotStatusTone(status?: string | null): StockTone {
  switch ((status ?? '').toUpperCase()) {
    case 'ACTIVE':
      return 'success';
    case 'QUARANTINED':
      return 'warning';
    case 'EXPIRED':
    case 'RECALLED':
      return 'critical';
    case 'DEPLETED':
    default:
      return 'neutral';
  }
}

/** Lot expiry proximity: overdue or expiring < 3 days critical, < 7 warning. */
export function lotDaysTone(daysLeft?: number | null): StockTone {
  if (daysLeft === null || daysLeft === undefined) return 'neutral';
  if (daysLeft < 0) return 'critical';
  if (daysLeft < 3) return 'critical';
  if (daysLeft < 7) return 'warning';
  return 'neutral';
}
