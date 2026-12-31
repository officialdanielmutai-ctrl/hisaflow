import { describe, expect, it } from 'vitest';
import { financeExamplesFor, financeQuestionsFor } from './finance-suggestions';

describe('finance suggestions by vertical', () => {
  it('gives chemists medicine/expiry terms and no room prompts', () => {
    expect(financeExamplesFor('CHEMIST')).toContain('Paracetamol');
    expect(financeExamplesFor('CHEMIST')).not.toContain('Room');
    expect(
      financeQuestionsFor('CHEMIST').some((question) => /room/i.test(question)),
    ).toBe(false);
    expect(financeQuestionsFor('CHEMIST').join(' ')).toMatch(/medicines/i);
    expect(financeQuestionsFor('CHEMIST').join(' ')).toMatch(/expiring/i);
  });

  it('gives guest houses room-focused prompts and examples', () => {
    expect(financeExamplesFor('GUEST_HOUSE')).toContain('Room');
    expect(financeQuestionsFor('GUEST_HOUSE')).toContain(
      'Which room earns the most?',
    );
  });

  it('gives shops product/stock prompts', () => {
    expect(financeQuestionsFor('DUKA').join(' ')).toMatch(/products/i);
    expect(financeQuestionsFor('MINI_MART').join(' ')).toMatch(/stock/i);
  });

  it('falls back to generic terms for unknown verticals', () => {
    expect(financeExamplesFor(undefined)).toContain('Wastage');
    expect(financeQuestionsFor('UNKNOWN')).toContain('Where is my money leaking?');
  });
});
