import { describe, expect, it } from 'vitest';
import { formatCompactKes } from './format-kes';

describe('formatCompactKes', () => {
  it('keeps hundreds as exact shillings instead of collapsing to 0k', () => {
    expect(formatCompactKes(450)).toBe('KES 450');
    expect(formatCompactKes(999)).toBe('KES 999');
    expect(formatCompactKes(120)).toBe('KES 120');
  });

  it('compacts thousands and millions readably', () => {
    expect(formatCompactKes(1000)).toBe('KES 1k');
    expect(formatCompactKes(1500)).toBe('KES 1.5k');
    expect(formatCompactKes(12000)).toBe('KES 12k');
    expect(formatCompactKes(1250000)).toBe('KES 1.3m');
  });

  it('shows a dash for zero or invalid values', () => {
    expect(formatCompactKes(0)).toBe('—');
    expect(formatCompactKes(-5)).toBe('—');
    expect(formatCompactKes(Number.NaN)).toBe('—');
  });
});
