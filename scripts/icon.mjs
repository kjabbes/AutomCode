#!/usr/bin/env node
// Draws media/icon.png, the extension icon in the Extensions view: the glyph of media/automcode.svg
// (a speech bubble with < >) in white on a dark olive rounded square. Plain Node, no browser and no
// network: shapes are tested per sample (4 x 4 per pixel) and the PNG is written with zlib. The
// background is also the galleryBanner color in package.json, so the Marketplace header matches.
//
//   node scripts/icon.mjs
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const SIZE = 256; // pixels; the design is 128 units wide
const UNIT = SIZE / 128;
const SAMPLES = 4;
const RADIUS = 28; // corner radius of the square, in units
const BACKGROUND = [0x52, 0x49, 0x32];
const GLYPH = [0xff, 0xff, 0xff];
// the glyph's 24-unit drawing, scaled by 4 and moved to the middle
const SCALE = 4;
const OFFSET = [16, 13];
const HALF_STROKE = (1.75 * SCALE) / 2;

/** A quarter circle as points, from angle a to angle b (degrees), without its first point. */
function arc(cx, cy, r, a, b, steps = 10) {
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const t = ((a + ((b - a) * i) / steps) * Math.PI) / 180;
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return out;
}

// media/automcode.svg: M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7.5L7 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z
const bubble = [[5, 4.5], [19, 4.5], ...arc(19, 6.5, 2, -90, 0), [21, 15.5], ...arc(19, 15.5, 2, 0, 90), [11.5, 17.5], [7, 21], [7, 17.5], [5, 17.5], ...arc(5, 15.5, 2, 90, 180), [3, 6.5], ...arc(5, 6.5, 2, 180, 270)];
const left = [[9.5, 8.5], [7, 11], [9.5, 13.5]];
const right = [[14.5, 8.5], [17, 11], [14.5, 13.5]];

const place = ([x, y]) => [OFFSET[0] + x * SCALE, OFFSET[1] + y * SCALE];
const segments = [];
for (const line of [bubble, left, right]) {
  const pts = line.map(place);
  for (let i = 1; i < pts.length; i++) segments.push([pts[i - 1], pts[i]]);
}

/** Distance from p to the segment ab: round caps and joins come from it. */
function distance([px, py], [[ax, ay], [bx, by]]) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inSquare(x, y) {
  const cx = Math.max(RADIUS, Math.min(128 - RADIUS, x));
  const cy = Math.max(RADIUS, Math.min(128 - RADIUS, y));
  return Math.hypot(x - cx, y - cy) <= RADIUS;
}

const onGlyph = (x, y) => segments.some((s) => distance([x, y], s) <= HALF_STROKE);

// rows of RGBA, each with PNG filter byte 0 in front
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let py = 0; py < SIZE; py++) {
  const row = py * (SIZE * 4 + 1);
  for (let px = 0; px < SIZE; px++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < SAMPLES; sy++) {
      for (let sx = 0; sx < SAMPLES; sx++) {
        const x = (px + (sx + 0.5) / SAMPLES) / UNIT;
        const y = (py + (sy + 0.5) / SAMPLES) / UNIT;
        if (!inSquare(x, y)) continue;
        const c = onGlyph(x, y) ? GLYPH : BACKGROUND;
        r += c[0];
        g += c[1];
        b += c[2];
        a += 1;
      }
    }
    const at = row + 1 + px * 4;
    if (a > 0) {
      raw[at] = Math.round(r / a);
      raw[at + 1] = Math.round(g / a);
      raw[at + 2] = Math.round(b / a);
    }
    raw[at + 3] = Math.round((255 * a) / (SAMPLES * SAMPLES));
  }
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // bits per channel
header[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = new URL('../media/icon.png', import.meta.url);
writeFileSync(out, png);
console.log(`icon: wrote media/icon.png (${SIZE} x ${SIZE}, ${png.length} bytes).`);
