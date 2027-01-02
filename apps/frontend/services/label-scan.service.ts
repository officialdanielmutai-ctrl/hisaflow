import { API_BASE_URL, apiGet } from '@/lib/api-client';
import type { LabelScanResponse } from './ocr.service';

export type {
  LabelScanCandidate,
  LabelScanConfidence,
  LabelScanField,
  LabelScanFieldKey,
  LabelScanResponse,
  LabelScanSource,
  LabelScanWarning,
} from './ocr.service';

/** Flag check for the upgraded scanner (per organisation, off by default). */
export async function getLabelScannerAvailability(
  token: string,
  organizationId: string,
): Promise<{ enabled: boolean }> {
  return apiGet<{ enabled: boolean }>('/ocr/label/availability', token, organizationId);
}

/** POST /ocr/label/scan — structured label fields + KEMSA candidates. */
export async function scanLabelImage(
  image: Blob,
  token: string,
  organizationId: string,
  barcodes: string[] = [],
  signal?: AbortSignal,
): Promise<LabelScanResponse> {
  const formData = new FormData();
  formData.append('image', image, 'label.jpg');
  if (barcodes.length > 0) formData.append('barcodes', JSON.stringify(barcodes));

  const response = await fetch(`${API_BASE_URL}/ocr/label/scan`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-organization-id': organizationId,
    },
    body: formData,
    signal,
  });

  if (!response.ok) {
    let message = 'Failed to scan the label';
    try {
      const body = await response.json();
      message = body?.message || message;
    } catch {
      /* keep the default message */
    }
    throw new Error(message);
  }

  return (await response.json()) as LabelScanResponse;
}
