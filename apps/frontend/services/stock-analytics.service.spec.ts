import { describe, expect, it } from 'vitest';
import {
  STOCK_PERIOD_KEYS,
  STOCK_PERIOD_LABELS,
  coverSentence,
  formatChangePct,
} from './stock-analytics.service';

describe('stock analytics helpers', () => {
  it('formats change percentages without inventing a trend', () => {
    expect(formatChangePct(null)).toBe('—');
    expect(formatChangePct(undefined)).toBe('—');
    expect(formatChangePct(0)).toBe('0%');
    expect(formatChangePct(12.5)).toBe('+12.5%');
    expect(formatChangePct(-4)).toBe('-4%');
  });

  it('explains days of cover and the no-sales state', () => {
    expect(coverSentence(6)).toBe('At current pace this lasts about 6 days.');
    expect(coverSentence(1)).toBe('At current pace this lasts about 1 day.');
    expect(coverSentence(null)).toMatch(/No recent sales/);
  });

  it('exposes the four pace windows in order', () => {
    expect(STOCK_PERIOD_KEYS).toEqual(['today', '7d', '30d', '90d']);
    expect(STOCK_PERIOD_LABELS.today).toBe('Today');
    expect(STOCK_PERIOD_LABELS['7d']).toBe('7 days');
  });
});
