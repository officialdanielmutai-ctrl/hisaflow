import {
  computePackLevelBaseQuantities,
  formatMixedQuantity,
  PackLevelValidationError,
} from './pack-levels';

const nodes = [
  { id: 'can', name: 'can', quantityPerUnit: 60, parentLevelId: null, unitsPerParent: null },
  { id: 'box', name: 'box', quantityPerUnit: 0, parentLevelId: 'can', unitsPerParent: 24 },
];

describe('pack-level conversions', () => {
  it('capsule → can (60) → box (24 cans = 1440) converts both ways with no drift', () => {
    const quantities = computePackLevelBaseQuantities(nodes);
    expect(quantities.get('can')).toBe(60);
    expect(quantities.get('box')).toBe(1440);

    // box → base: 5 boxes = 7200 capsules; base → cans: 7200 / 60 = 120 cans.
    expect(5 * (quantities.get('box') ?? 0)).toBe(7200);
    expect(7200 / (quantities.get('can') ?? 1)).toBe(120);
    // 5 boxes = 120 cans = 120 * 60 capsules
    expect(120 * 60).toBe(7200);
  });

  it('displays a base quantity in mixed pack levels', () => {
    // Sell 3 cans from 4 boxes (96 cans): 93 cans → 3 boxes + 21 cans.
    expect(formatMixedQuantity(93 * 60, nodes, 'capsule')).toBe('3 box + 21 can');
    // 4 boxes + 21 cans
    expect(formatMixedQuantity(4 * 1440 + 21 * 60, nodes, 'capsule')).toBe(
      '4 box + 21 can',
    );
    // Remainder in base units
    expect(formatMixedQuantity(61, nodes, 'capsule')).toBe('1 can + 1 capsule');
    expect(formatMixedQuantity(0, nodes, 'capsule')).toBe('0 capsule');
  });

  it('treats legacy flat rows as base levels (quantityPerUnit is the base quantity)', () => {
    const legacy = [
      { id: 'pack12', name: 'Carton of 12', quantityPerUnit: 12 },
      { id: 'pack24', name: 'Crate of 24', quantityPerUnit: 24 },
    ];
    const quantities = computePackLevelBaseQuantities(legacy);
    expect(quantities.get('pack12')).toBe(12);
    expect(quantities.get('pack24')).toBe(24);
  });

  it('rejects cycles', () => {
    expect(() =>
      computePackLevelBaseQuantities([
        { id: 'a', name: 'a', quantityPerUnit: 10, parentLevelId: 'b', unitsPerParent: 2 },
        { id: 'b', name: 'b', quantityPerUnit: 10, parentLevelId: 'a', unitsPerParent: 2 },
      ]),
    ).toThrow(PackLevelValidationError);
  });

  it('rejects zero / negative / non-integer factors and missing parents', () => {
    expect(() =>
      computePackLevelBaseQuantities([
        { id: 'can', name: 'can', quantityPerUnit: 60 },
        { id: 'box', name: 'box', quantityPerUnit: 0, parentLevelId: 'can', unitsPerParent: 0 },
      ]),
    ).toThrow(/unitsPerParent/);
    expect(() =>
      computePackLevelBaseQuantities([
        { id: 'can', name: 'can', quantityPerUnit: 0 },
      ]),
    ).toThrow(/quantityPerUnit/);
    expect(() =>
      computePackLevelBaseQuantities([
        { id: 'box', name: 'box', quantityPerUnit: 0, parentLevelId: 'missing', unitsPerParent: 3 },
      ]),
    ).toThrow(/Parent pack level/);
  });
});
