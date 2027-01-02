import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat } from '@zxing/library';
import {
  hasValidGtinChecksum,
  supportedNativeFormats,
} from '@/lib/barcode';

export interface DecodedStillBarcode {
  code: string;
  format: string;
  checksumValid: boolean;
}

interface NativeDetectedBarcode {
  rawValue: string;
  format?: string;
}

interface NativeBarcodeDetector {
  detect(source: CanvasImageSource): Promise<NativeDetectedBarcode[]>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?(): Promise<string[]>;
}

function checksumValidFor(code: string): boolean {
  const digits = code.replace(/\D/g, '');
  // Only GTIN lengths carry a GTIN checksum; other symbologies have none.
  if (![8, 12, 13, 14].includes(digits.length) || digits !== code.trim()) return true;
  return hasValidGtinChecksum(digits);
}

async function blobToCanvas(blob: Blob, maxSide = 1280): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  let width = 0;
  let height = 0;
  let source: CanvasImageSource | null = null;

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      width = bitmap.width;
      height = bitmap.height;
      source = bitmap;
      const scale = Math.min(1, maxSide / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        bitmap.close?.();
        return null;
      }
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      return canvas;
    } catch {
      /* fall through to <img> */
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not read image'));
      img.src = url;
    });
    width = image.naturalWidth || image.width;
    height = image.naturalHeight || image.height;
    if (!width || !height) return null;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Decode a barcode visible in a photo already captured by the label scanner.
 * One short attempt on the still image — never a live loop. Native
 * BarcodeDetector first, then ZXing; returns null when nothing decodes.
 * Does not touch or replace the dedicated BarcodeScannerSheet.
 */
export async function decodeBarcodeFromImage(
  image: Blob,
): Promise<DecodedStillBarcode | null> {
  const canvas = await blobToCanvas(image);
  if (!canvas) return null;

  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      const Detector = (window as unknown as { BarcodeDetector: NativeBarcodeDetectorCtor })
        .BarcodeDetector;
      let formats: string[] | undefined;
      try {
        const available = await Detector.getSupportedFormats?.();
        if (available) formats = supportedNativeFormats(available);
      } catch {
        /* use detector defaults */
      }
      const detector = new Detector(formats ? { formats } : undefined);
      const detected = await detector.detect(canvas);
      const first = detected.find((entry) => entry.rawValue?.trim());
      if (first) {
        const code = first.rawValue.trim();
        return { code, format: first.format ?? 'native', checksumValid: checksumValidFor(code) };
      }
    } catch {
      /* fall through to ZXing */
    }
  }

  try {
    const reader = new BrowserMultiFormatReader();
    const result = reader.decodeFromCanvas(canvas);
    const code = result.getText().trim();
    if (!code) return null;
    const enumValue = result.getBarcodeFormat();
    return {
      code,
      format: BarcodeFormat[enumValue] ?? String(enumValue),
      checksumValid: checksumValidFor(code),
    };
  } catch {
    return null;
  }
}
