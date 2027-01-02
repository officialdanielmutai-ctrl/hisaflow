import {
  extractStrengths,
  parseBatch,
  parseDateFromText,
  parsePack,
  parseStrength,
} from './label-parsers';

describe('label-parsers — dates', () => {
  it.each([
    ['EXP 03/2027', '2027-03', 'clear'],
    ['Exp. Date: 12/2028', '2028-12', 'clear'],
    ['EXP 15/08/2027', '2027-08-15', 'clear'],
    ['Use before 31 Dec 2026', '2026-12-31', 'clear'],
    ['Expiry 2027-05-09', '2027-05-09', 'clear'],
    ['EXP 03-27', '2027-03', 'clear'],
  ])('expiry from %s', (text, value, confidence) => {
    expect(parseDateFromText(text, 'expiry')).toEqual({ value, confidence });
  });

  it('never invents a day when only month and year are printed', () => {
    expect(parseDateFromText('EXP 03/2027', 'expiry').value).toBe('2027-03');
  });

  it('reads manufacture dates from their own context', () => {
    expect(parseDateFromText('Mfg 01/2026 EXP 01/2028', 'manufacture')).toEqual({
      value: '2026-01',
      confidence: 'clear',
    });
    expect(parseDateFromText('Mfg 01/2026 EXP 01/2028', 'expiry')).toEqual({
      value: '2028-01',
      confidence: 'clear',
    });
  });

  it('treats a bare unlabelled date as doubtful and returns missing when absent', () => {
    expect(parseDateFromText('01/2027', 'expiry')).toEqual({
      value: '2027-01',
      confidence: 'doubtful',
    });
    expect(parseDateFromText('Paracetamol tablets', 'expiry')).toEqual({
      value: null,
      confidence: 'missing',
    });
  });

  it('returns missing for an impossible date', () => {
    expect(parseDateFromText('EXP 31/02/2027', 'expiry').value).toBeNull();
  });
});

describe('label-parsers — batch', () => {
  it.each([
    ['Batch No: AB1234', 'AB1234'],
    ['B.No. 99881', '99881'],
    ['LOT 24A09', '24A09'],
    ['Lot No: MK-7781 EXP 12/2027', 'MK-7781'],
    ['Batch: 55A1', '55A1'],
  ])('reads %s', (text, expected) => {
    expect(parseBatch(text)).toEqual({ value: expected, confidence: 'clear' });
  });

  it('rejects codes that look like dates, strengths or barcodes', () => {
    expect(parseBatch('Batch 12/2027').value).toBeNull();
    expect(parseBatch('Batch 500mg').value).toBeNull();
    expect(parseBatch('Batch 1234567890123').value).toBeNull();
  });
});

describe('label-parsers — strength', () => {
  it.each([
    ['Paracetamol 500mg tablets', '500mg'],
    ['Ibuprofen 400 mg tablets', '400mg'],
    ['Amoxicillin 125 mg / 5 ml', '125mg/5ml'],
    ['Vitamin C 500 IU', '500iu'],
    ['Hydrocortisone 0.5% cream', '0.5%'],
    ['Glucose 0.5 g', '0.5g'],
    ['Amoxicillin 250mg + 62.5mg', '250mg+62.5mg'],
    ['Amoxicillin 250 mg and Clavulanic 125 mg', '250mg'],
  ])('reads %s', (text, value) => {
    expect(parseStrength(text).value).toBe(value);
  });

  it('returns missing when no strength is printed', () => {
    expect(parseStrength('Paracetamol tablets')).toEqual({ value: null, confidence: 'missing' });
  });

  it('deduplicates strengths', () => {
    expect(extractStrengths('500mg paracetamol (500mg)')).toEqual(['500mg']);
  });
});

describe('label-parsers — pack', () => {
  it.each([
    ['30 tablets', 30, 'tablets'],
    ['10’s', 10, 'pack'],
    ['Pack of 30', 30, 'pack'],
    ['100 ml', 100, 'ml'],
    ['Pack x 100', 100, 'pack'],
    ['Tin of 500s', 500, 'tin'],
  ])('reads %s', (text, count, type) => {
    const parsed = parsePack(text);
    expect(parsed.packCount).toBe(count);
    expect(parsed.packType).toBe(type);
    expect(parsed.confidence).toBe('clear');
  });

  it('returns missing when no pack count is printed', () => {
    expect(parsePack('Paracetamol').packCount).toBeNull();
  });
});
