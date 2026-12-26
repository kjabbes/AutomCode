import { png } from '../scripts/lib/png.mjs';

// Pictures for the tests, without a file for each of them.

/** A real PNG in one color. With `noise` it can't be compressed, so the file is about four bytes per pixel large. */
export function pngOf(width: number, height: number, { noise = false } = {}): Buffer {
  let n = 1;
  const next = (): number => (n = (n * 48271) % 2147483647) & 255;
  return png(width, height, () => (noise ? [next(), next(), next(), 255] : [200, 60, 40, 255]));
}

/** The start of a JPEG, which has all it takes to know the size. Nothing could show it. */
export function jpegOf(width: number, height: number, { progressive = false, exif = false } = {}): Buffer {
  const part = (marker: number, body: Buffer): Buffer => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  const frame = Buffer.from([8, 0, 0, 0, 0, 3]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    part(exif ? 0xe1 : 0xe0, Buffer.from(exif ? 'Exif\0\0' : 'JFIF\0')),
    // a Huffman table, whose marker is among those of the frame headers
    part(0xc4, Buffer.alloc(20)),
    Buffer.from([0xff]), // markers can have such bytes in front
    part(progressive ? 0xc2 : 0xc0, frame),
  ]);
}
