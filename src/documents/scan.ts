import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { PictureLimits } from '../shared/protocol';
import { after, type Box, boxOf, inverse, picturesOf, type Placed, within } from './images';
import { openPdf } from './pdf';

// A page that is a picture, as in a scan, for a model that sees (ARCHITECTURE.md, section 14.6). PDF.js takes the pictures out
// of the file, and here they are put together as the page shows them, in grey. A canvas would do the same, but it is a library
// of its own for each system and processor.

/** What of a page: all of it, with a small part of it in front, or its two halves. */
export interface PageRequest {
  page: number;
  halves: boolean;
  limits: PictureLimits;
}

/** A picture as PNG. The number below it proves that a model has seen it, large enough and down to its end. */
export interface Shot {
  png: Uint8Array;
  width: number;
  height: number;
  number: string;
}

/** No shots: there is nothing to read on the page. */
export type Shots = { shots: Shot[] } | { why: string; bug?: string };

interface Grey {
  grey: Uint8Array;
  width: number;
  height: number;
  /** pixels for each unit of the page */
  scale: number;
}

export async function picturePage(data: Buffer, { page: number, halves, limits }: PageRequest): Promise<Shots> {
  try {
    const doc = await openPdf(data);
    const page = await doc.getPage(number).catch(() => undefined);
    const pictures = page && (await picturesOf(doc, page));
    if (!pictures) return { why: 'It is damaged.' };
    const { found, lost, around: all } = pictures;
    if (!all) return lost ? { why: 'Its picture is damaged.' } : { shots: [] };

    const draw = (part: Box, maxSide = limits.maxSide): Grey | undefined => clear(compose(found, part, { ...limits, maxSide }));
    const shot = (part: Box, drawn = draw(part), maxSide = limits.maxSide): Shot | undefined => {
      if (!drawn) return undefined;
      const below = withNumber(drawn);
      for (const greys of [16, 8, 4]) {
        const png = pngOf(below, greys);
        if (png.length <= limits.maxBytes || (greys === 4 && maxSide < 300)) return { png, width: below.width, height: below.height, number: below.number };
      }
      return shot(part, draw(part, maxSide * 0.8), maxSide * 0.8);
    };
    const whole = draw(all);
    if (!whole) return { shots: [] };
    const busy = changesByRow(whole);
    const row = all.h / whole.height;
    const shots = halves ? halvesOf(all, middle(busy) * row).map((half) => shot(half)) : [shot(stripOf(all, busy, row)), shot(all, whole)];
    // an empty half says nothing, and the other one is all there is
    return { shots: shots.filter((s) => s !== undefined) };
  } catch (e) {
    return { why: "AutomCode can't make a picture of it.", bug: (e as Error).stack ?? String(e) };
  }
}

// ---------- putting them together ----------

const ONE_BIT = 1;
const WITH_ALPHA = 3;

/** The grey of each pixel, and how much it covers, where a picture isn't solid. */
function pixelsOf({ data, width, height, kind, ink }: Placed): { grey: Uint8Array; cover?: Uint8Array } {
  const n = width * height;
  const grey = new Uint8Array(n);
  if (ink !== undefined || kind === ONE_BIT) {
    const cover = ink === undefined ? undefined : new Uint8Array(n);
    const row = (width + 7) >> 3;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        const bit = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1;
        if (!cover) grey[i] = bit ? 255 : 0;
        else if (!bit) [cover[i], grey[i]] = [255, ink ?? 0];
      }
    }
    return { grey, cover };
  }
  const step = kind === WITH_ALPHA ? 4 : 3;
  const cover = kind === WITH_ALPHA ? new Uint8Array(n) : undefined;
  for (let i = 0, at = 0; i < n; i++, at += step) {
    grey[i] = (data[at] * 77 + data[at + 1] * 151 + data[at + 2] * 28) >> 8;
    if (cover) cover[i] = data[at + 3];
  }
  // what is transparent has no colour
  if (cover) for (let i = 0; i < n; i++) grey[i] = (grey[i] * cover[i]) / 255;
  return { grey, cover };
}

/** Which pixels of a row or a column go into each new one, and how much of them. */
function shares(from: number, to: number): { first: number; parts: number[] }[] {
  return Array.from({ length: to }, (_, i) => {
    const [start, end] = [(i * from) / to, Math.min(from, ((i + 1) * from) / to)];
    const first = Math.floor(start);
    const parts = Array.from({ length: Math.max(1, Math.ceil(end) - first) }, (_, k) => (Math.min(end, first + k + 1) - Math.max(start, first + k)) / (end - start));
    return { first, parts };
  });
}

/** Smaller, with every pixel counted: thin strokes would else be lost, and a model reads other letters. */
function shrink(pixels: Uint8Array, width: number, height: number, w: number, h: number): Float32Array {
  const across = shares(width, w);
  const down = shares(height, h);
  const out = new Float32Array(w * h);
  const line = new Float32Array(w);
  let y = -1;
  const read = (row: number): void => {
    if (row === y) return; // the last row of one is often the first of the next
    y = row;
    for (let x = 0; x < w; x++) {
      const { first, parts } = across[x];
      let sum = 0;
      for (let k = 0, at = row * width + first; k < parts.length; k++, at++) sum += pixels[at] * parts[k];
      line[x] = sum;
    }
  };
  down.forEach(({ first, parts }, row) => {
    parts.forEach((share, k) => {
      read(first + k);
      for (let x = 0, at = row * w; x < w; x++, at++) out[at] += line[x] * share;
    });
  });
  return out;
}

/** The value at a point between four pixels: a picture can be turned a little. */
function between(pixels: Float32Array, width: number, height: number, x: number, y: number): number {
  const left = Math.min(width - 1, Math.max(0, x - 0.5));
  const top = Math.min(height - 1, Math.max(0, y - 0.5));
  const i = Math.floor(left + 1e-6);
  const j = Math.floor(top + 1e-6);
  const dx = Math.max(0, left - i);
  const dy = Math.max(0, top - j);
  const at = j * width + i;
  const right = i + 1 < width ? 1 : 0;
  const under = j + 1 < height ? width : 0;
  return (pixels[at] * (1 - dx) + pixels[at + right] * dx) * (1 - dy) + (pixels[at + under] * (1 - dx) + pixels[at + under + right] * dx) * dy;
}

interface Drawn extends Grey {
  /** where a picture is */
  covered: Uint8Array;
}

/** A part of the page with the pictures on it, one over the other, no finer than the finest of them. */
function compose(found: readonly Placed[], part: Box, { maxSide, maxPixels }: PictureLimits): Drawn {
  const finest = found.reduce((n, { width, height, at: [a, b, c, d] }) => Math.max(n, width / Math.hypot(a, b), height / Math.hypot(c, d)), 0);
  const high = part.h + NUMBER_ROOM;
  const scale = Math.min(maxSide / Math.max(part.w, high), Math.sqrt(maxPixels / (part.w * high)), finest);
  const [width, height] = [part.w, part.h].map((n) => Math.max(1, Math.round(n * scale)));
  const sum = new Float32Array(width * height).fill(255);
  const covered = new Uint8Array(width * height);
  const view = [width / part.w, 0, 0, height / part.h, (-part.x * width) / part.w, (-part.y * height) / part.h];
  for (const p of found) {
    const to = after(view, p.at);
    const { x, y, w, h } = within(boxOf(to), width, height);
    if (w * h === 0) continue;
    const [pw, ph] = [Math.hypot(to[0], to[1]), Math.hypot(to[2], to[3])];
    const [sw, sh] = [Math.max(1, Math.min(p.width, Math.round(pw))), Math.max(1, Math.min(p.height, Math.round(ph)))];
    const { grey, cover } = pixelsOf(p);
    const small = shrink(grey, p.width, p.height, sw, sh);
    const solid = cover && shrink(cover, p.width, p.height, sw, sh);
    // from a pixel here to one of the smaller picture, whose first row is at the top
    const [a, b, c, d, e, f] = after([sw, 0, 0, -sh, 0, sh], inverse(to));
    for (let row = Math.floor(y); row < Math.min(height, Math.ceil(y + h)); row++) {
      for (let col = Math.floor(x); col < Math.min(width, Math.ceil(x + w)); col++) {
        // this runs millions of times
        const u = a * (col + 0.5) + c * (row + 0.5) + e;
        const v = b * (col + 0.5) + d * (row + 0.5) + f;
        if (u < 0 || v < 0 || u > sw || v > sh) continue;
        const share = solid ? between(solid, sw, sh, u, v) / 255 : 1;
        const o = row * width + col;
        sum[o] = between(small, sw, sh, u, v) + sum[o] * (1 - share);
        if (share > 0.5) covered[o] = 1;
      }
    }
  }
  return { grey: Uint8Array.from(sum, (v) => Math.max(0, Math.min(255, Math.round(v)))), covered, width, height, scale };
}

/** With the paper in white, whatever its colour is, and the darkest ink in black. Undefined when nothing is on the paper. */
function clear({ grey, covered, ...rest }: Drawn): Grey | undefined {
  const many = new Uint32Array(256);
  let all = 0;
  grey.forEach((v, i) => {
    if (!covered[i]) return;
    many[v]++;
    all++;
  });
  let brightest = 255;
  // between the pictures it is the white of the page
  while (all === grey.length && many[brightest] === 0) brightest--;
  const most = many.subarray(128).reduce((best, n, i, bright) => (n > bright[best] ? i : best), 127) + 128;
  // on paper hardly anything is brighter than the paper itself. In a photo much is
  const paper = Math.min(brightest, many.subarray(most + 24).reduce((n, m) => n + m, 0) > all * 0.02 ? 255 : most);
  const darkest = (share: number): number => {
    let v = 0;
    for (let n = many[0]; n <= all * share && v < paper; n += many[++v]);
    return v;
  };
  if (paper - darkest(0.00003) < 30) return undefined;
  const ink = Math.min(darkest(0.002), paper - 40);
  return { ...rest, grey: grey.map((v) => Math.max(0, Math.min(255, Math.round(((v - ink) / (paper - ink)) * 255)))) };
}

// ---------- the parts of a page ----------

/** How often each row goes from paper to ink and back: many times in a line of text, and never between two lines. */
function changesByRow({ grey, width, height }: Grey): number[] {
  return Array.from({ length: height }, (_, y) => {
    let n = 0;
    for (let at = y * width + 2; at < (y + 1) * width; at++) if (Math.abs(grey[at] - grey[at - 2]) > 90) n++;
    return n;
  });
}

/** The part with the most text in it, an eighth of the page. `row`: how high a row is there. */
function stripOf(all: Box, busy: readonly number[], row: number): Box {
  const rows = Math.min(busy.length, Math.ceil(Math.max(all.w, all.h) / 8 / row));
  let sum = busy.slice(0, rows).reduce((n, v) => n + v, 0);
  let best = { sum, first: 0 };
  for (let end = rows; end < busy.length; end++) {
    sum += busy[end] - busy[end - rows];
    if (sum > best.sum) best = { sum, first: end - rows + 1 };
  }
  return { ...all, y: all.y + best.first * row, h: rows * row };
}

/** The row near the middle that a cut goes through with the least harm. */
function middle(busy: readonly number[]): number {
  const half = busy.length / 2;
  const harm = (y: number): number => busy.slice(Math.max(0, y - 3), y + 3).reduce((n, v) => n + v, 0) + Math.abs(y - half) / busy.length;
  let best = Math.round(half);
  for (let y = Math.ceil(busy.length * 0.4); y < busy.length * 0.6; y++) if (harm(y) < harm(best)) best = y;
  return best;
}

const halvesOf = (all: Box, cut: number): Box[] => [{ ...all, h: cut }, { ...all, y: all.y + cut, h: all.h - cut }].filter((b) => b.h > 0);

// ---------- the number and the file ----------

/** The digits that nobody takes for another one, 5 × 7 dots each. */
const DIGITS: Record<string, string> = { 1: '040c040404040e', 2: '0e11010204081f', 4: '02060a121f0202', 5: '1f101e0101110e', 7: '1f010204080808' };

/** What the number takes of a page, in its units: about as high as small print, with a frame and space around it. */
const NUMBER_ROOM = 21;

/** Writes a number in a frame below the picture. It comes from the picture, so the same page always has the same one. */
function withNumber({ grey, width, height, scale }: Grey): Grey & { number: string } {
  const number = [...createHash('sha256').update(grey).digest().subarray(0, 5)].map((b) => Object.keys(DIGITS)[b % 5]).join('');
  const dot = Math.max(1, Math.floor(scale * 0.9));
  const wide = number.length * 6 * dot;
  const w = Math.max(width, wide + 10 * dot);
  const h = height + NUMBER_ROOM * dot;
  const out = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < height; y++) out.set(grey.subarray(y * width, (y + 1) * width), y * w);
  const [x0, y0] = [Math.floor((w - wide) / 2), height + 7 * dot];
  /** in dots from the first digit */
  const ink = (x: number, y: number, dx = 1, dy = 1): void => {
    for (let r = y0 + y * dot; r < y0 + (y + dy) * dot; r++) out.fill(0, r * w + x0 + x * dot, r * w + x0 + (x + dx) * dot);
  };
  [...number].forEach((digit, i) => {
    Buffer.from(DIGITS[digit], 'hex').forEach((row, y) => {
      for (let x = 0; x < 5; x++) if ((row >> (4 - x)) & 1) ink(i * 6 + x, y);
    });
  });
  const across = number.length * 6 + 7;
  ink(-4, -4, across);
  ink(-4, 10, across);
  ink(-4, -4, 1, 15);
  ink(across - 5, -4, 1, 15);
  return { grey: out, width: w, height: h, scale, number };
}

/** With so many levels of grey: a scan has noise on its paper that nobody needs, and that takes most of the room. */
function pngOf({ grey, width, height }: Grey, greys: number): Buffer {
  const level = Uint8Array.from({ length: 256 }, (_, v) => Math.round((Math.round((v / 255) * (greys - 1)) * 255) / (greys - 1)));
  const rows = Buffer.alloc((width + 1) * height); // each starts with the number of its filter: 0 for none
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = level[grey[y * width + x]];
  const uint32 = (n: number): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const chunk = (type: string, body: Buffer): Buffer => {
    const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    return Buffer.concat([uint32(body.length), named, uint32(crc32(named))]);
  };
  const head = Buffer.concat([uint32(width), uint32(height), Buffer.from([8, 0, 0, 0, 0])]); // eight bits of grey
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
