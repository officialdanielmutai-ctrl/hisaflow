import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockMembership = { organization: { id: 'org_1' } };

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: async () => 'token' }),
}));

vi.mock('./useMyOrganization', () => ({
  useMyOrganization: () => ({ membership: mockMembership }),
}));

vi.mock('browser-image-compression', () => ({
  default: vi.fn(async (blob: Blob) => blob),
}));

vi.mock('@/services/ocr.service', () => ({
  ocrAndParseImage: vi.fn(),
}));

vi.mock('@/services/label-scan.service', () => ({
  getLabelScannerAvailability: vi.fn(),
  scanLabelImage: vi.fn(),
}));

vi.mock('@/lib/barcode-decode', () => ({
  decodeBarcodeFromImage: vi.fn(),
}));

import { ocrAndParseImage } from '@/services/ocr.service';
import {
  getLabelScannerAvailability,
  scanLabelImage,
} from '@/services/label-scan.service';
import { decodeBarcodeFromImage } from '@/lib/barcode-decode';
import { useLabelOcrCapture } from './useLabelOcrCapture';
import type { LabelScanResponse } from '@/services/ocr.service';

function field(value: string | null, confidence: 'clear' | 'missing' = value ? 'clear' : 'missing') {
  return { value, confidence, source: 'label' as const };
}

const scan: LabelScanResponse = {
  fields: {
    brand: field(null),
    genericName: field('Paracetamol'),
    strength: field('500mg'),
    form: field('tablet'),
    packCount: field('100'),
    packType: field('tablets'),
    manufacturer: field('KEMSA'),
    batch: field('AB123'),
    manufactureDate: field('2026-01'),
    expiryDate: field('2028-01'),
    registrationNumber: field(null),
  },
  barcode: { code: '1234567890128', checksumValid: true },
  candidates: [
    {
      referenceId: 'kemsa:PM05PAR013',
      code: 'PM05PAR013',
      name: 'Paracetamol Tablets 500Mg (100s in Blisters)',
      score: 100,
      reasons: ['ingredient', 'strength', 'form'],
      strength: '500mg',
      form: 'tablet',
      packCount: 100,
    },
  ],
  warnings: [],
  timings: { visionMs: 900, parseMs: 2, matchMs: 3, totalMs: 905 },
};

describe('useLabelOcrCapture — label scanner v2', () => {
  beforeEach(() => {
    vi.mocked(ocrAndParseImage).mockReset();
    vi.mocked(getLabelScannerAvailability).mockReset();
    vi.mocked(scanLabelImage).mockReset();
    vi.mocked(decodeBarcodeFromImage).mockReset();
  });

  it('uses the v2 scan when the flag is on, sending the still-photo barcode', async () => {
    vi.mocked(getLabelScannerAvailability).mockResolvedValue({ enabled: true });
    vi.mocked(decodeBarcodeFromImage).mockResolvedValue({
      code: '1234567890128',
      format: 'EAN_13',
      checksumValid: true,
    });
    vi.mocked(scanLabelImage).mockResolvedValue(scan);

    const { result } = renderHook(() => useLabelOcrCapture());
    const captured: { value: Awaited<ReturnType<typeof result.current.processImage>> | undefined } = { value: undefined };
    await act(async () => {
      captured.value = await result.current.processImage(new Blob(['image-bytes']));
    });
    const draft = captured.value;

    expect(draft?.name).toBe('Paracetamol Tablets 500Mg (100s in Blisters)');
    expect(draft?.batchNumber).toBe('AB123');
    expect(draft?.expiryDate).toBe('2028-01-01');
    expect(draft?.strength).toBe('500mg');
    expect(draft?.form).toBe('tablet');
    expect(draft?.unit).toBe('tablets');
    expect(draft?.barcode).toBe('1234567890128');
    expect(draft?.packCount).toBe(100);
    expect(decodeBarcodeFromImage).toHaveBeenCalledTimes(1);
    expect(scanLabelImage).toHaveBeenCalledWith(
      expect.any(Blob),
      'token',
      'org_1',
      ['1234567890128'],
    );
    expect(ocrAndParseImage).not.toHaveBeenCalled();
  });

  it('keeps the legacy flow untouched when the flag is off', async () => {
    vi.mocked(getLabelScannerAvailability).mockResolvedValue({ enabled: false });
    vi.mocked(ocrAndParseImage).mockResolvedValue({
      text: 'SUGAR 2KG EXP 12/2027 BATCH B1',
      actions: [
        {
          itemId: null,
          itemName: 'Sugar',
          type: 'CREATE',
          quantity: 1,
          confidence: 'HIGH',
          category: 'dry goods',
          unit: 'kg',
          metadata: { expiryDate: '2027-12', batchNumber: 'B1' },
        },
      ],
    });

    const { result } = renderHook(() => useLabelOcrCapture());
    const captured: { value: Awaited<ReturnType<typeof result.current.processImage>> | undefined } = { value: undefined };
    await act(async () => {
      captured.value = await result.current.processImage(new Blob(['image-bytes']));
    });
    const draft = captured.value;

    expect(draft).toEqual({
      name: 'Sugar',
      category: 'dry goods',
      unit: 'kg',
      expiryDate: '2027-12-01',
      batchNumber: 'B1',
    });
    expect(ocrAndParseImage).toHaveBeenCalledTimes(1);
    expect(decodeBarcodeFromImage).not.toHaveBeenCalled();
    expect(scanLabelImage).not.toHaveBeenCalled();
  });

  it('falls back to the legacy OCR flow when the v2 scan errors', async () => {
    vi.mocked(getLabelScannerAvailability).mockResolvedValue({ enabled: true });
    vi.mocked(decodeBarcodeFromImage).mockResolvedValue(null);
    vi.mocked(scanLabelImage).mockRejectedValue(new Error('vision timeout'));
    vi.mocked(ocrAndParseImage).mockResolvedValue({
      text: 'some text',
      actions: [
        {
          itemId: null,
          itemName: 'Milk',
          type: 'CREATE',
          quantity: 1,
          confidence: 'HIGH',
        },
      ],
    });

    const { result } = renderHook(() => useLabelOcrCapture());
    const captured: { value: Awaited<ReturnType<typeof result.current.processImage>> | undefined } = { value: undefined };
    await act(async () => {
      captured.value = await result.current.processImage(new Blob(['image-bytes']));
    });
    const draft = captured.value;

    expect(draft?.name).toBe('Milk');
    expect(ocrAndParseImage).toHaveBeenCalledTimes(1);
  });
});
