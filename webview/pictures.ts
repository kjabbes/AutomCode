import type { Converted, PictureLimits } from '../src/shared/protocol';

const bytesOf = async (canvas: HTMLCanvasElement, mime: Converted['mime'], quality?: number): Promise<Uint8Array> => {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  return new Uint8Array(blob ? await blob.arrayBuffer() : []);
};

/**
 * Makes a picture smaller, or a PNG or a JPEG of it, for a model or as a small picture in the chat. The page does it because
 * it can open whatever a browser can; Node.js has nothing for that. Undefined for a picture that it can't open.
 */
export async function convert(data: Uint8Array, { maxSide, maxPixels, maxBytes }: PictureLimits): Promise<Converted | undefined> {
  // a photo is turned the right way here
  const bitmap = await createImageBitmap(new Blob([data as BlobPart])).catch(() => undefined);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!bitmap || !ctx) return undefined;
  let scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), Math.sqrt(maxPixels / (bitmap.width * bitmap.height)));
  try {
    for (let i = 0; i < 12; i++, scale *= 0.8) {
      const width = Math.max(1, Math.floor(bitmap.width * scale));
      const height = Math.max(1, Math.floor(bitmap.height * scale));
      canvas.width = width;
      canvas.height = height;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      const png = await bytesOf(canvas, 'image/png');
      if (png.length > 0 && png.length <= maxBytes) return { mime: 'image/png', data: png, width, height };
      // a JPEG has no transparent places: without white behind them they would turn black
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      // below this quality, small text gets hard to read: then rather a smaller picture
      for (const quality of [0.92, 0.85, 0.75]) {
        const jpeg = await bytesOf(canvas, 'image/jpeg', quality);
        if (jpeg.length > 0 && jpeg.length <= maxBytes) return { mime: 'image/jpeg', data: jpeg, width, height };
      }
    }
  } finally {
    bitmap.close();
  }
  return undefined;
}

/** Draws a small picture: the page may not load any image. */
export function drawThumb(base64: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  void createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))])).then(
    (bitmap) => {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      bitmap.close();
    },
    () => undefined, // it stays empty
  );
  return canvas;
}
