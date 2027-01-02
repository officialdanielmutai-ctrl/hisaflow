import { LabelMatchService, kemsaCatalogueSize } from './label-match.service';

const matcher = new LabelMatchService();

describe('KEMSA label matching', () => {
  it('loads the deduplicated KEMSA catalogue', () => {
    expect(kemsaCatalogueSize()).toBeGreaterThanOrEqual(1300);
  });

  it('matches Paracetamol 500mg tablets to the KEMSA paracetamol entry', () => {
    const result = matcher.match({ text: 'Paracetamol 500mg tablets' });
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0].code).toBe('PM05PAR013');
    expect(result.candidates[0].name).toMatch(/Paracetamol Tablets 500Mg/i);
    expect(result.candidates[0].reasons).toEqual(
      expect.arrayContaining(['ingredient', 'strength', 'form']),
    );
  });

  it('matches Ibuprofen syrup 100mg/5ml by ingredient and strength', () => {
    const result = matcher.match({ text: 'Ibuprofen syrup 100mg/5ml' });
    expect(result.candidates[0].name).toMatch(/Ibuprofen Syrup 100Mg\/5Ml/i);
    expect(result.candidates[0].reasons).toContain('ingredient');
    expect(result.candidates[0].reasons).toContain('strength');
  });

  it('never swaps strength: 250mg paracetamol warns against the 500mg entry', () => {
    const result = matcher.match({ text: 'Paracetamol 250mg tablets' });
    expect(result.candidates[0].code).toBe('PM05PAR013');
    expect(result.warnings.some((w) => w.code === 'strengthMismatch')).toBe(true);
  });

  it('returns no candidates for an unknown/hazy ingredient', () => {
    expect(matcher.match({ text: 'Zzzzzunknownium 500mg tablets' }).candidates).toEqual([]);
  });

  it('accepts structured fields from the scan', () => {
    const result = matcher.match({
      genericName: 'Metformin',
      strength: '500mg',
      form: 'tablet',
      packCount: 100,
    });
    expect(result.candidates[0].name).toMatch(/Metformin Tablets 500Mg/i);
  });
});
