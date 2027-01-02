'use client';

import { useCallback, useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import imageCompression from 'browser-image-compression';
import { useMyOrganization } from './useMyOrganization';
import { ocrAndParseImage } from '@/services/ocr.service';
import type {
  LabelScanCandidate,
  LabelScanResponse,
  LabelScanWarning,
} from '@/services/ocr.service';
import {
  getLabelScannerAvailability,
  scanLabelImage,
} from '@/services/label-scan.service';
import { decodeBarcodeFromImage } from '@/lib/barcode-decode';

export interface LabelOcrResult {
  name: string | null;
  category: string | null;
  unit: string | null;
  expiryDate: string | null;
  batchNumber: string | null;
  // Optional fields added by the label scanner v2 (old consumers ignore them).
  strength?: string | null;
  form?: string | null;
  manufacturer?: string | null;
  packCount?: number | null;
  packType?: string | null;
  genericName?: string | null;
  brand?: string | null;
  barcode?: string | null;
  candidates?: LabelScanCandidate[];
  warnings?: LabelScanWarning[];
  timings?: LabelScanResponse['timings'];
}

// Shared handoff key: TopBar's global scan trigger has no direct access to
// the inventory page's component tree, so a label-OCR result captured from
// there is stashed here and read once by app/(dashboard)/inventory/page.tsx
// when it loads with ?fromOcr=1.
export const OCR_DRAFT_STORAGE_KEY = 'hisaflow:ocrDraft';

/**
 * The AI extracts expiry dates "as printed" (e.g. "12/2027", "Dec 2027",
 * "2027-12-31"), which isn't guaranteed to be a value <input type="date">
 * or the backend's `new Date(...)` call can safely handle. This attempts
 * a best-effort parse and returns a YYYY-MM-DD string only if it produces
 * a genuinely valid date; otherwise null, so an unparseable date is
 * silently dropped rather than risking a bad value reaching the backend.
 */
function normalizeDateForInput(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getFullYear();
  if (year < 2000 || year > 2100) return null;
  return parsed.toISOString().split('T')[0];
}

/**
 * Turn the v2 scan contract into the existing draft handed to the add sheet.
 * Prefers the best KEMSA catalogue match's name; falls back to the parsed
 * generic/brand + strength + form. Returns null when nothing usable was read.
 */
export function labelScanToDraft(scan: LabelScanResponse): LabelOcrResult | null {
  const field = (key: keyof LabelScanResponse['fields']): string | null =>
    scan.fields?.[key]?.value ?? null;
  const best = scan.candidates?.[0];
  const generatedName = [
    field('genericName') ?? field('brand'),
    field('strength'),
    field('form'),
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const name = best?.name?.trim() || generatedName || field('brand');
  if (!name) return null;
  const packValue = field('packCount');
  const parsedPackCount = packValue !== null ? Number(packValue) : Number.NaN;
  return {
    name,
    category: null,
    unit: field('packType') ?? field('form') ?? null,
    expiryDate: normalizeDateForInput(field('expiryDate')),
    batchNumber: field('batch'),
    strength: field('strength'),
    form: field('form'),
    manufacturer: field('manufacturer'),
    packCount: Number.isFinite(parsedPackCount) ? parsedPackCount : null,
    packType: field('packType'),
    genericName: field('genericName'),
    brand: field('brand'),
    barcode: scan.barcode?.code ?? null,
    candidates: scan.candidates,
    warnings: scan.warnings,
    timings: scan.timings,
  };
}

/**
 * Runs a captured product-label photo through the existing receipt-OCR
 * text extraction endpoint, then through the AI ingestion parser
 * (LABEL_OCR mode) to pull out structured product details.
 *
 * Deliberately does NOT use `<input type="file" capture="environment">`
 * to trigger the OS camera app: handing off to a separate native camera
 * app and back is unreliable inside an installed PWA - iOS in particular
 * will often fully reload the page on return to free memory, which wipes
 * all JS state (including this capture) and drops the user back at the
 * app's start URL. Capture happens in-page instead (see LabelCaptureSheet,
 * which uses the same getUserMedia approach as BarcodeScannerSheet), so
 * the browser never actually leaves the app.
 */
export function useLabelOcrCapture() {
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const [status, setStatus] = useState<'idle' | 'processing'>('idle');

  const processImage = useCallback(
    async (imageBlob: Blob): Promise<LabelOcrResult | null> => {
      if (!membership?.organization.id) return null;

      setStatus('processing');
      try {
        const token = await getToken();
        if (!token) return null;

        const compressed = await imageCompression(imageBlob as File, {
          maxSizeMB: 1,
          maxWidthOrHeight: 1600,
          initialQuality: 0.85,
          useWebWorker: true,
        });

        // Flag-gated label scanner v2: barcode pickup on the still photo +
        // structured single-pass scan + KEMSA catalogue candidates. Any error
        // or empty output falls straight through to the existing OCR path.
        try {
          const availability = await getLabelScannerAvailability(
            token,
            membership.organization.id,
          );
          if (availability.enabled) {
            let barcodes: string[] = [];
            try {
              const decoded = await decodeBarcodeFromImage(compressed);
              if (decoded?.code) barcodes = [decoded.code];
            } catch {
              /* barcode pickup is best-effort */
            }
            try {
              const scan = await scanLabelImage(
                compressed,
                token,
                membership.organization.id,
                barcodes,
              );
              const draft = labelScanToDraft(scan);
              if (draft) return draft;
            } catch (err) {
              console.warn(
                'Label scanner v2 failed; falling back to the existing label OCR.',
                err,
              );
            }
          }
        } catch {
          /* availability check failed: keep the existing label flow */
        }

        // One round trip (OCR + AI parse) instead of the old two.
        const { text, actions } = await ocrAndParseImage(
          compressed,
          token,
          membership.organization.id,
          'LABEL_OCR',
        );
        if (!text.trim()) return null;

        const createAction = actions.find((a) => a.type === 'CREATE');
        if (!createAction) return null;

        return {
          name: createAction.itemName || null,
          category: createAction.category || null,
          unit: createAction.unit || null,
          expiryDate: normalizeDateForInput(createAction.metadata?.expiryDate),
          batchNumber: createAction.metadata?.batchNumber || null,
        };
      } catch (err) {
        console.error('Label OCR capture failed:', err);
        return null;
      } finally {
        setStatus('idle');
      }
    },
    [getToken, membership?.organization.id],
  );

  return { processImage, status };
}
