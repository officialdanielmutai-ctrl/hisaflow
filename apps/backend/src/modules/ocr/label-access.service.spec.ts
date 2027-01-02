import { LabelAccessService } from './label-access.service';
import { isValidGtin } from './label-scan.service';

function serviceWith(flags: Array<Record<string, unknown>>) {
  const db = {
    organization: { findUnique: jest.fn(async () => ({ businessType: 'CHEMIST' })) },
    featureFlag: { findMany: jest.fn(async () => flags) },
  };
  return new LabelAccessService({ db } as never);
}

describe('LabelAccessService — label_scanner_v2', () => {
  it('is off by default when no flag row exists', async () => {
    const service = serviceWith([]);
    expect(await service.isEnabled('org_1')).toBe(false);
    await expect(service.assertEnabled('org_1')).rejects.toThrow(/not enabled/i);
  });

  it('is enabled by an enabled 100% flag row', async () => {
    const service = serviceWith([{ enabled: true, rolloutPct: 100 }]);
    expect(await service.isEnabled('org_1')).toBe(true);
  });

  it('is disabled when the winning flag row is disabled', async () => {
    const service = serviceWith([{ enabled: false, rolloutPct: 100 }]);
    expect(await service.isEnabled('org_1')).toBe(false);
  });
});

describe('isValidGtin', () => {
  it('accepts a valid EAN-13 checksum', () => {
    expect(isValidGtin('4006381333931')).toBe(true);
  });
  it('rejects a bad checksum and non-GTIN code', () => {
    expect(isValidGtin('4006381333932')).toBe(false);
    expect(isValidGtin('ABC12345')).toBe(false);
  });
});
