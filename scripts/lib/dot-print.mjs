import { inflateSync } from 'node:zlib';

// Pages that are pictures, for the tests and the mock server: text in letters of five by seven dots, and somebody who reads
// them again. AutomCode writes the check number below a page in the same letters.

/** The seven rows of each letter, five dots each. */
const LETTERS = {
  A: '0e11111f111111', B: '1e11111e11111e', C: '0e11101010110e', D: '1e11111111111e', E: '1f10101e10101f', F: '1f10101e101010',
  G: '0e11101713110f', H: '1111111f111111', I: '0e04040404040e', J: '0702020202120c', K: '11121418141211', L: '1010101010101f',
  M: '111b1515111111', N: '11191513111111', O: '0e11111111110e', P: '1e11111e101010', Q: '0e11111115120d', R: '1e11111e141211',
  S: '0f10100e01011e', T: '1f040404040404', U: '1111111111110e', V: '11111111110a04', W: '11111115151b11', X: '11110a040a1111',
  Y: '11110a04040404', Z: '1f01020408101f', 0: '0e11131519110e', 1: '040c040404040e', 2: '0e11010204081f', 3: '1f02040201110e',
  4: '02060a121f0202', 5: '1f101e0101110e', 6: '0608101e11110e', 7: '1f010204080808', 8: '0e11110e11110e', 9: '0e11110f01020c',
  '.': '00000000000c0c', '-': '0000001f000000',
};

/**
 * Lines of text as a picture in grey, one byte for each dot. A letter is 6 dots wide with the space behind it, a line 14 high.
 *
 * @param {readonly string[]} lines capital letters, digits, dots and dashes
 */
export function print(lines, { width = 600, height = 800, x = 30, y = 30, ink = 0, paper = 255 } = {}) {
  const grey = Buffer.alloc(width * height, paper);
  lines.forEach((line, n) => {
    [...line].forEach((letter, i) => {
      Buffer.from(LETTERS[letter] ?? '', 'hex').forEach((dots, row) => {
        for (let d = 0; d < 5; d++) if ((dots >> (4 - d)) & 1) grey[(y + n * 14 + row) * width + x + i * 6 + d] = ink;
      });
    });
  });
  return { grey, width, height };
}

/** The dots of a PNG as AutomCode writes it: grey, eight bits, without filters. Undefined for any other. */
export function pixelsOf(png) {
  if (png.toString('latin1', 1, 4) !== 'PNG' || png[24] !== 8 || png[25] !== 0) return undefined;
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const parts = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const rows = inflateSync(Buffer.concat(parts));
  const grey = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) rows.copy(grey, y * width, y * (width + 1) + 1, (y + 1) * (width + 1));
  return { grey, width, height };
}

/** The check number that AutomCode prints below a page, in dots of any size. */
export function numberBelow({ grey, width, height }) {
  for (let dot = 1; dot <= 4; dot++) {
    const left = Math.floor((width - 30 * dot) / 2) % dot;
    const part = { width: Math.floor((width - left) / dot), height: 21 };
    const dots = Buffer.alloc(part.width * part.height);
    for (let i = 0; i < dots.length; i++) dots[i] = grey[(height - (21 - Math.floor(i / part.width)) * dot) * width + left + (i % part.width) * dot];
    const number = readPrint({ grey: dots, ...part }).find((line) => /^\d{5}$/.test(line));
    if (number) return number;
  }
  return undefined;
}

/** The lines of text on such a picture, from top to bottom. What isn't sharp, upright and of the same size isn't read. */
export function readPrint({ grey, width, height }) {
  const names = new Map(Object.entries(LETTERS).map(([letter, dots]) => [dots, letter]));
  /** five dots to the right of a place, with one on each side that has to be empty */
  const dotsAt = (x, y) => {
    let bits = 0;
    for (let d = -1; d <= 5; d++) bits = bits * 2 + (x + d >= 0 && x + d < width && y >= 0 && y < height && grey[y * width + x + d] < 128 ? 1 : 0);
    return bits;
  };
  const empty = Array.from({ length: height }, (_, y) => !grey.subarray(y * width, (y + 1) * width).some((v) => v < 128));
  const lines = [];
  for (let y = 0; y + 7 <= height; y++) {
    if (empty.slice(y, y + 7).every(Boolean)) continue;
    let line = '';
    let end = 0;
    for (let x = 0; x + 5 <= width; x++) {
      if (dotsAt(x, y - 1) || dotsAt(x, y + 7)) continue;
      const rows = Array.from({ length: 7 }, (_, row) => dotsAt(x, y + row));
      if (rows.some((bits) => bits & 0x41) || !rows.some(Boolean)) continue;
      const letter = names.get(rows.map((bits) => (bits >> 1).toString(16).padStart(2, '0')).join(''));
      if (!letter) continue;
      if (line && x > end + 1) line += ' ';
      line += letter;
      end = x + 5;
      x += 4;
    }
    if (line) lines.push(line);
  }
  return lines;
}
