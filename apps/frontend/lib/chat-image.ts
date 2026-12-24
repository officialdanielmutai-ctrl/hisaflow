export const CHAT_IMAGE_MAX_DIMENSION = 1600;
export const CHAT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const CHAT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Downscales a photo on the device before upload (maximum 1600 px on the long
 * side) so slow mobile data is not wasted on multi-megapixel originals. PNG /
 * WebP transparency is flattened by the JPEG re-encode only when the image had
 * to be resized; small images upload untouched.
 */
export async function prepareChatImage(
  file: File,
): Promise<{ blob: Blob; fileName: string }> {
  if (!CHAT_IMAGE_TYPES.includes(file.type)) {
    throw new Error('Choose a JPEG, PNG or WebP image');
  }
  if (
    typeof document === 'undefined' ||
    typeof createImageBitmap === 'undefined'
  ) {
    return { blob: file, fileName: file.name };
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = Math.min(1, CHAT_IMAGE_MAX_DIMENSION / longest);
    if (scale === 1 && file.size <= CHAT_IMAGE_MAX_BYTES) {
      return { blob: file, fileName: file.name };
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob: file, fileName: file.name };
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82),
    );
    if (!blob) return { blob: file, fileName: file.name };
    return {
      blob,
      fileName: `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`,
    };
  } catch {
    return { blob: file, fileName: file.name };
  } finally {
    bitmap?.close?.();
  }
}
