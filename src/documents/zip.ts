import { inflateRawSync } from 'node:zlib';
import { Unreadable } from './text';

interface Part {
  method: number;
  /** its size in the file, and where its own header starts */
  packed: number;
  at: number;
}

/** An entry in the directory starts with it. */
const PART = 0x02014b50;
/** Stands where a number has no room, which then is among the long ones. */
const LONG = 0xffffffff;

/** Where the directory of a ZIP file starts, which names its parts. It is at the end, and only a comment can follow. */
export function directoryOf(data: Buffer): number | undefined {
  const end = data.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  return end < 0 || end + 22 > data.length ? undefined : data.readUInt32LE(end + 16);
}

/** The numbers of eight bytes behind the name of a part (ZIP64). Programs that write a workbook piece by piece use them also in a small file. */
function longNumbers(data: Buffer, from: number, length: number): number[] {
  for (let at = from; at < from + length; at += 4 + data.readUInt16LE(at + 2)) {
    if (data.readUInt16LE(at) === 1) return Array.from({ length: data.readUInt16LE(at + 2) >> 3 }, (_, i) => Number(data.readBigUInt64LE(at + 4 + i * 8)));
  }
  return [];
}

/** The parts of a ZIP file, as Office writes one: stored or deflated, without a password. */
export class Zip {
  private readonly parts = new Map<string, Part>();

  /** `room`: how much all parts together may unpack to. A small file can hold gigabytes of nothing. */
  constructor(
    private readonly data: Buffer,
    private room = 300 * 1024 * 1024,
  ) {
    const directory = directoryOf(data);
    if (directory === undefined) throw new Unreadable();
    for (let at = directory; data.readUInt32LE(at) === PART; ) {
      if (data.readUInt16LE(at + 8) & 1) throw new Unreadable('It has a password.');
      const [name, extra, comment] = [28, 30, 32].map((o) => data.readUInt16LE(at + o));
      const long = longNumbers(data, at + 46 + name, extra);
      // its size, its packed size and its place, in the order in which the long ones follow each other
      const [, packed, start] = [24, 20, 42].map((o) => data.readUInt32LE(at + o)).map((n) => (n === LONG ? (long.shift() ?? n) : n));
      this.parts.set(this.key(data.toString('utf8', at + 46, at + 46 + name)), { method: data.readUInt16LE(at + 10), packed, at: start });
      at += 46 + name + extra + comment;
    }
  }

  private key(name: string): string {
    return name.replaceAll('\\', '/').replace(/^\//, '').toLowerCase();
  }

  /** The text of a part, or undefined when there is none of that name. */
  read(name: string): string | undefined {
    const part = this.parts.get(this.key(name));
    if (!part) return undefined;
    const start = part.at + 30 + this.data.readUInt16LE(part.at + 26) + this.data.readUInt16LE(part.at + 28);
    const packed = this.data.subarray(start, start + part.packed);
    const bytes = part.method === 0 ? packed : this.inflate(packed);
    return bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8');
  }

  private inflate(packed: Buffer): Buffer {
    try {
      const bytes = inflateRawSync(packed, { maxOutputLength: Math.max(1, this.room) });
      this.room -= bytes.length;
      return bytes;
    } catch (e) {
      throw new Unreadable((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'It is too large.' : undefined);
    }
  }
}
