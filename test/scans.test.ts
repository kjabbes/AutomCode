import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pixelsOf, print, readPrint } from '../scripts/lib/dot-print.mjs';
import { agree, beforeNumber, isStuck, readPage, scansFolder, unreadIn, unreadNote, withPages, writePage, writtenOf } from '../src/context/scans';
import { readDocument } from '../src/documents/read';
import { DocumentReader } from '../src/documents/reader';
import { picturePage, type Shot } from '../src/documents/scan';
import { type DocumentText, pagesNamed, UNREAD } from '../src/documents/text';
import type { PictureLimits } from '../src/shared/protocol';
import { pdfOf, type PdfPage, type PdfPicture, scanOf, THREAD } from './documents';

// Pages of a PDF that are pictures: how they become pictures for a model, how what it writes is checked, and where that is kept.

const LIMITS: PictureLimits = { maxSide: 2000, maxPixels: 4_000_000, maxBytes: 4_000_000 };

async function shotsOf(page: PdfPage, { halves = false, limits = {} }: { halves?: boolean; limits?: Partial<PictureLimits> } = {}): Promise<Shot[]> {
  const made = await picturePage(pdfOf([page]), { page: 1, halves, limits: { ...LIMITS, ...limits } });
  assert.ok('shots' in made, JSON.stringify(made));
  return made.shots;
}

const pixels = (shot: Shot): { grey: Buffer; width: number; height: number } => pixelsOf(Buffer.from(shot.png)) ?? assert.fail('no grey PNG');
/** The lines on a picture. The last one has to be its number. */
function linesOn(shot: Shot): string[] {
  const lines = readPrint(pixels(shot));
  assert.equal(lines.pop(), shot.number);
  return lines;
}
/** What all of a page says, as somebody reads it who only sees the picture. */
const linesOf = async (page: PdfPage): Promise<string[]> => linesOn((await shotsOf(page)).at(-1) ?? assert.fail('no picture'));

const LINES = ['INVOICE 4711', 'ACME ROOFS LTD.', '', '2 LADDERS 149.50', '1 BUCKET 12.00', 'TOTAL 311.00', '', '', 'PAID ON 2026-12-01'];
const TEXT = LINES.filter(Boolean);

/** The same dots, seen from another side: turned to the right by so many degrees, or `flip`: with its last row first. */
function seenFrom({ grey, width, height }: { grey: Buffer; width: number; height: number }, side: 0 | 90 | 180 | 270 | 'flip'): PdfPicture {
  const [w, h] = side === 90 || side === 270 ? [height, width] : [width, height];
  const data = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [ox, oy] = side === 90 ? [y, height - 1 - x] : side === 180 ? [width - 1 - x, height - 1 - y] : side === 270 ? [width - 1 - y, x] : side === 'flip' ? [x, height - 1 - y] : [x, y];
      data[y * w + x] = grey[oy * width + ox];
    }
  }
  return { width: w, height: h, data };
}

/** Eight dots in each byte, white where the bit is set. */
function bitsOf({ grey, width, height }: { grey: Buffer; width: number; height: number }): Buffer {
  const row = Math.ceil(width / 8);
  const data = Buffer.alloc(row * height);
  grey.forEach((v, i) => {
    if (v >= 128) data[Math.floor(i / width) * row + ((i % width) >> 3)] |= 0x80 >> (i % width & 7);
  });
  return data;
}

// ---------- a page as a picture ----------

test('a scanned page becomes a picture with a number below it, and before that a part of it, where the most text is', async () => {
  const shots = await shotsOf(scanOf(...LINES));
  assert.equal(shots.length, 2);
  const [part, whole] = shots;
  assert.deepEqual([whole.width, whole.height, part.width, part.height], [600, 821, 600, 121], 'an eighth of the page');
  assert.deepEqual([pixels(whole).width, pixels(whole).height], [600, 821]);
  assert.deepEqual(linesOn(whole), TEXT);
  const some = linesOn(part);
  assert.ok(some.length >= 4 && some.every((l) => TEXT.includes(l)), String(some));
  // each picture has its own number, and always the same one
  assert.match(whole.number, /^[12457]{5}$/);
  assert.notEqual(part.number, whole.number);
  assert.deepEqual(await shotsOf(scanOf(...LINES)), shots);
});

test('the two halves of a page are cut between two lines', async () => {
  const lines = Array.from({ length: 50 }, (_, i) => `LINE ${i + 1} OF THE CONTRACT`);
  const halves = await shotsOf(scanOf(...lines), { halves: true });
  assert.equal(halves.length, 2);
  const [upper, lower] = halves.map(linesOn);
  assert.deepEqual([...upper, ...lower], lines);
  assert.ok(Math.abs(upper.length - lower.length) < 12, `${upper.length} and ${lower.length}`);
  // an empty half says nothing
  assert.deepEqual((await shotsOf(scanOf(...LINES), { halves: true })).map(linesOn), [TEXT]);
});

test('a page looks as in a reader, however the file puts its pictures together', async () => {
  const sheet = print(LINES);
  const wide = print(LINES, { width: 800, height: 600 });
  const upright = seenFrom(sheet, 0);
  const strip = (n: number): PdfPicture => ({ width: 600, height: 200, data: sheet.grey.subarray(n * 120_000, (n + 1) * 120_000), at: [600, 0, 0, 200, 0, 600 - n * 200] });
  const pages: Record<string, PdfPage> = {
    'the page is turned to the right': { rotate: 90, pictures: [seenFrom(wide, 270)] },
    'the page is upside down': { rotate: 180, pictures: [seenFrom(sheet, 180)] },
    'the page is turned to the left': { rotate: 270, pictures: [seenFrom(wide, 90)] },
    'the picture is upside down': { pictures: [{ ...seenFrom(sheet, 180), at: [-600, 0, 0, -800, 600, 800] }] },
    'the picture is turned': { pictures: [{ ...seenFrom(sheet, 90), at: [0, 800, -600, 0, 600, 0] }] },
    'the picture starts with its last row': { pictures: [{ ...seenFrom(sheet, 'flip'), at: [600, 0, 0, -800, 0, 800] }] },
    'four strips': { pictures: [0, 1, 2, 3].map(strip) },
    'a picture in a form': { pictures: [{ ...upright, at: [600, 0, 0, 800, -10, -20], in: 'form' }] },
    'a picture in a stamp': { pictures: [{ ...upright, in: 'stamp' }] },
    'larger than the page': { pictures: [{ ...seenFrom(print(LINES, { width: 700, height: 900, x: 80, y: 80 }), 0), at: [700, 0, 0, 900, -50, -50] }] },
  };
  for (const [name, page] of Object.entries(pages)) assert.deepEqual(await linesOf(page), TEXT, name);
});

test('what is painted later covers what is below it, and nobody sees a hidden layer or a mask', async () => {
  const below = seenFrom(print(['BELOW']), 0);
  const label: PdfPicture = { ...seenFrom(print(['ON TOP'], { width: 300, height: 100 }), 0), at: [300, 0, 0, 100, 0, 700] };
  assert.deepEqual(await linesOf({ pictures: [below, label] }), ['ON TOP']);
  assert.deepEqual(await linesOf({ pictures: [label, below] }), ['BELOW']);
  for (const hidden of ['layer', 'mask'] as const) assert.deepEqual(await linesOf({ pictures: [below, { ...label, in: hidden }] }), ['BELOW'], hidden);
});

test('pictures of every kind: black and white, in color, painted with a color, and with holes', async () => {
  const sheet = print(LINES);
  const color = Buffer.alloc(sheet.grey.length * 3);
  sheet.grey.forEach((v, i) => color.set(v ? [250, 245, 230] : [120, 20, 20], i * 3));
  const ink = seenFrom(print(LINES, { ink: 255, paper: 0 }), 0).data; // solid where the letters are
  const kinds: Record<string, PdfPicture> = {
    'one bit': { ...sheet, data: bitsOf(sheet), dict: '/ColorSpace /DeviceGray /BitsPerComponent 1' },
    'one bit, the other way round': { ...sheet, data: bitsOf(sheet).map((b) => ~b), dict: '/ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0]' },
    color: { ...sheet, data: color, dict: '/ColorSpace /DeviceRGB /BitsPerComponent 8' },
    'a list of colors': { ...sheet, data: bitsOf(sheet), dict: '/ColorSpace [/Indexed /DeviceRGB 1 <202060fffff0>] /BitsPerComponent 1' },
    'painted in blue': { ...sheet, data: bitsOf(sheet), dict: '/ImageMask true /BitsPerComponent 1', before: '0.1 0.1 0.6 rg' },
    'with holes': { ...sheet, data: Buffer.alloc(480_000, 40), alpha: ink },
  };
  for (const [name, picture] of Object.entries(kinds)) assert.deepEqual(await linesOf({ pictures: [picture] }), TEXT, name);
});

/** Eight by eight dots with a black square in the middle, as a fax sends them (ITU-T T.6), written down bit by bit. */
const FAX = Buffer.from(['11', '001 0111 011 1', '111 111 111', '0001 1 1', '000000000001'.repeat(2)].join('').replaceAll(' ', '').padEnd(48, '0').match(/.{8}/g)?.map((b) => parseInt(b, 2)) ?? []);

test('fax, JBIG2 and JPEG 2000: the thread has what it takes to open them', async () => {
  const hex = (...parts: string[]): Buffer => Buffer.from(parts.join('').replaceAll(' ', ''), 'hex');
  const size = '00000008 00000008';
  const segment = (n: number, type: string, body: Buffer): Buffer => Buffer.concat([hex(`0000000${n} ${type} 00 01`), Buffer.from([0, 0, 0, body.length]), body]);
  const eight = { width: 8, height: 8, at: [600, 0, 0, 600, 0, 100] };
  const square: Record<string, PdfPicture> = {
    fax: { ...eight, data: FAX, dict: '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 8 /Rows 8 >>' },
    JBIG2: { ...eight, data: Buffer.concat([segment(0, '30', hex(size, '00000000 00000000 00 0000')), segment(1, '26', Buffer.concat([hex(size, '00000000 00000000 00 01'), FAX]))]), dict: '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode' },
  };
  const reader = new DocumentReader(THREAD, assert.fail);
  for (const [name, picture] of Object.entries(square)) {
    const made = await reader.picture(pdfOf([{ pictures: [picture] }]), { page: 1, halves: false, limits: LIMITS });
    const { grey, width, height } = pixels(('shots' in made ? made.shots.at(-1) : undefined) ?? assert.fail(`${name}: ${JSON.stringify(made)}`));
    // no larger than in the file; only the number below needs more room
    const rows = Array.from({ length: height }, (_, y) => [...grey.subarray(y * width, (y + 1) * width)].map((v) => (v < 128 ? '#' : '.')).join('').trimEnd());
    assert.deepEqual(rows.slice(0, 9).map((r) => r.replace(/\.+$/, '')), ['', '', '..####', '..####', '..####', '..####', '', '', ''], name);
  }
  // a picture in one grey is empty. If nothing could open it, it would count as damaged
  const grey = hex('ff4f', 'ff51 0029 0000', size, '00000000 00000000', size, '00000000 00000000 0001 07 01 01', 'ff52 000c 00 00 0001 00 00 04 04 00 01', 'ff5c 0004 40 40', 'ff90 000a 0000 0000000f 00 01', 'ff93 00', 'ffd9');
  const jpeg2000 = await reader.picture(pdfOf([{ pictures: [{ ...eight, data: grey, dict: '/Filter /JPXDecode' }] }]), { page: 1, halves: false, limits: LIMITS });
  assert.deepEqual(jpeg2000, { shots: [] });
});

test('an empty page has nothing to read, whatever its paper looks like; a page number alone is something', async () => {
  let n = 1;
  const noise = Buffer.from(Uint8Array.from({ length: 480_000 }, () => 228 + ((n = (n * 48271) % 2147483647) & 15)));
  const sheets: Record<string, Buffer> = { white: print([]).grey, grey: Buffer.alloc(480_000, 190), black: Buffer.alloc(480_000, 9), noise };
  for (const [name, data] of Object.entries(sheets)) {
    for (const halves of [false, true]) assert.deepEqual(await shotsOf({ pictures: [{ width: 600, height: 800, data }] }, { halves }), [], name);
  }
  assert.deepEqual(await linesOf(scanOf('- 27 -')), ['- 27 -']);
  // the part with the most text is empty where the whole page is nearly so
  assert.deepEqual(await shotsOf({}), []);
  const logo = { ...seenFrom(print(['ACME'], { width: 100, height: 80 }), 0), at: [100, 0, 0, 80, 50, 700] };
  assert.deepEqual(await shotsOf({ pictures: [logo] }), [], 'a logo is no scan');
  assert.deepEqual(await linesOf({ pictures: [{ ...logo, at: [300, 0, 0, 240, 50, 500] }] }), ['ACME'], 'but a larger one may say something');
});

test('old paper gets white and faint ink black, but a photo keeps its greys', async () => {
  const [, whole] = await shotsOf({ pictures: [seenFrom(print(LINES, { paper: 190, ink: 120 }), 0)] });
  assert.deepEqual(linesOn(whole), TEXT);
  assert.deepEqual([...new Set(pixels(whole).grey)].sort(), [0, 255]);
  const photo = Buffer.alloc(480_000).map((_, i) => [40, 200, 200, 255][Math.floor((i % 600) / 150)]);
  const { grey } = pixels((await shotsOf({ pictures: [{ width: 600, height: 800, data: photo }] })).at(-1) ?? assert.fail());
  assert.ok(grey[200] > 170 && grey[200] < 215, `${grey[200]}`);
  assert.ok(grey[599] === 255 && grey[10] < 10);
});

test('a picture keeps to the limits: by its size, then with fewer greys, then smaller', async () => {
  const fine = seenFrom(print(LINES, { width: 1200, height: 1600 }), 0);
  const [, full] = await shotsOf({ pictures: [fine] });
  assert.deepEqual([full.width, full.height], [1200, 1621], 'no larger than the file has it');
  const [, small] = await shotsOf({ pictures: [fine] }, { limits: { maxSide: 1000 } });
  assert.ok(small.height <= 1000 && small.height > 960 && small.width < 750, `${small.width} × ${small.height}`);
  const [, few] = await shotsOf({ pictures: [fine] }, { limits: { maxPixels: 700_000 } });
  assert.ok(few.width * few.height <= 705_000 && few.width * few.height > 650_000, `${few.width} × ${few.height}`);

  let n = 1;
  const noise = { width: 600, height: 800, data: Buffer.from(Uint8Array.from({ length: 480_000 }, () => (n = (n * 48271) % 2147483647) & 255)) };
  const greys = (s: Shot): number => new Set(pixels(s).grey).size;
  const at = async (maxBytes: number): Promise<Shot> => {
    const shot = (await shotsOf({ pictures: [noise] }, { limits: { maxBytes } })).at(-1) ?? assert.fail();
    assert.ok(shot.png.length <= maxBytes, `${shot.png.length}`);
    assert.equal(readPrint(pixels(shot)).at(-1), shot.number, 'the number stays readable');
    return shot;
  };
  const [first, second, third] = [await at(4_000_000), await at(230_000), await at(60_000)];
  assert.deepEqual([greys(first), first.width], [16, 600]);
  assert.deepEqual([greys(second), second.width], [8, 600]);
  assert.ok(greys(third) === 4 && third.width < 480, `${third.width}`);
});

test('what is damaged is said, for the page and for its picture', async () => {
  const request = { page: 1, halves: false, limits: LIMITS };
  assert.deepEqual(await picturePage(pdfOf([scanOf('A')]), { ...request, page: 9 }), { why: 'It is damaged.' });
  const broken = pdfOf([{ pictures: [{ width: 600, height: 800, data: Buffer.from('no picture'), dict: '/Filter /JPXDecode' }] }]);
  assert.deepEqual(await picturePage(broken, request), { why: 'Its picture is damaged.' });
  assert.deepEqual(((await readDocument(broken, 'pdf')) as DocumentText).scans, [1], 'nobody can say that there is nothing');
  const locked = await picturePage(pdfOf([scanOf('A')], { password: true }), request);
  assert.ok('why' in locked && locked.why === "AutomCode can't make a picture of it." && locked.bug);
});

// ---------- which pages are pictures ----------

test('a PDF says which of its pages are pictures, and the first pages of a book are none', async () => {
  const page = ['This page has as many letters as any page of a book has,', 'and that is a good deal more than what a stamp', 'or the header of a fax would have on a scanned page.'];
  const written = { texts: page.map((text, i) => ({ text, x: 50, y: 100 + i * 12 })) };
  const title = { texts: [{ text: 'The history of roofs', x: 50, y: 100 }] };
  const stamped = { ...scanOf('A'), texts: [{ text: 'Received 2026-12-01', x: 50, y: 20 }] };
  const doc = (await readDocument(pdfOf([title, {}, written, scanOf('A'), stamped, written, scanOf('A')]), 'pdf')) as DocumentText;
  assert.deepEqual([doc.size, doc.scans, doc.missing], ['7 pages', [4, 5, 7], 'Page 2 has no text.']);
  assert.equal(doc.text, `[Page 1 of 7]\nThe history of roofs\n\n[Page 2 of 7]\n(no text on this page)\n\n[Page 3 of 7]\n${page.join('\n')}\n\n[Page 4 of 7]\n${UNREAD}\n\n[Page 5 of 7]\nReceived 2026-12-01\n${UNREAD}\n\n[Page 6 of 7]\n${page.join('\n')}\n\n[Page 7 of 7]\n${UNREAD}`);

  // a long scan isn't opened page by page: after three pictures in a row, the next page without text counts as one
  const long = (await readDocument(pdfOf([scanOf('A'), scanOf('A'), scanOf('A'), {}, written, {}, scanOf('A')]), 'pdf')) as DocumentText;
  assert.deepEqual([long.scans, long.missing], [[1, 2, 3, 4, 7], 'Page 6 has no text.']);
  // where no page has text and none is a picture, there is nothing to read
  assert.deepEqual(await readDocument(pdfOf([{}, {}]), 'pdf'), { why: 'No text can be read in it (2 pages).' });
  const many = Array.from({ length: 24 }, (_, i) => 1 + i * 2);
  assert.equal(pagesNamed(many), 'Pages 1, 3, 5, 7, 9, 11, 13, 15, 17, 19 and 14 more');
  assert.deepEqual([[3], [2, 5], [2, 5, 6, 7, 12]].map(pagesNamed), ['Page 3', 'Pages 2 and 5', 'Pages 2, 5 to 7 and 12']);
});

// ---------- checking what a model writes ----------

test('the check number has to be the end of what a model writes, in any dress', () => {
  const found: [string, string][] = [
    ['One\nTwo\n12457', 'One\nTwo'],
    ['One\n\n[12457]\n', 'One'],
    ['One\n**12457**', 'One'],
    ['One\n1 2 4 5 7', 'One'],
    ['One\nCheck number: 12457', 'One'],
    ['One\nThe check number is 12457.', 'One'],
    ['One\n[stamp: 12457]\n12457', 'One'],
    ['One 12457', 'One '.trim()],
    ['One | 12457 |', 'One |'],
    ['```\nOne\n12457\n```', 'One'],
    ['```text\nOne\n```\n12457', 'One'],
    ['Total 12457\n12457', 'Total 12457'],
    ['12457', ''],
  ];
  for (const [answer, text] of found) assert.equal(beforeNumber(answer, '12457'), text, answer);
  for (const answer of ['One\nTwo', '', 'One\n12475', 'One\n112457', 'One\n124577', '12457\nOne', 'One 12457 and more', 'One\nThe page number 12457 of the book']) assert.equal(beforeNumber(answer, '12457'), undefined, answer);
});

test('a model that repeats itself without an end is stopped, but not a page with a list or two copies of a slip', () => {
  const row = 'Item | 1 | 0.00\n';
  assert.equal(isStuck(row.repeat(200)), true);
  assert.equal(isStuck(`A page that starts well.\n${row.repeat(200)}Item | 1`), true, 'in the middle of a row');
  assert.equal(isStuck(row.repeat(100)), false, 'that can be a table');
  assert.equal(isStuck(' '.repeat(2001)), true);
  const slip = Array.from({ length: 40 }, (_, i) => `Position ${i} costs ${i * 7} francs and is paid.\n`).join('');
  assert.ok(slip.length > 1500);
  assert.equal(isStuck(slip + slip), false);
  assert.equal(isStuck(slip.repeat(3)), true);
  const pages = Array.from({ length: 700 }, (_, i) => `Position ${i} costs ${i * 7} francs and is paid.\n`).join('');
  assert.equal(isStuck(pages.slice(0, 30_000)), false);
  assert.equal(isStuck(pages.slice(0, 30_001)), true, 'no page has that much text');
});

test('two readings of a page agree on its letters, not on how they are laid out', () => {
  const page = 'Invoice 4711\nACME Roofs Ltd., 12 Slate Street\n2 ladders | 149.50\n1 bucket | 12.00\nTotal: 311.00 francs, paid on 2026-12-01';
  assert.equal(agree(page, page), true);
  assert.equal(agree('| **2 ladders** | 149.50 |\n| 1 BUCKET | 12.00 |', page), true);
  assert.equal(agree('Receipt\nThe Golden Lion, 4 Market Square\n3 beers 18.60\nThank you and see you soon', page), false);
  assert.equal(agree(page, 'Receipt\nThe Golden Lion, 4 Market Square\n3 beers 18.60\nThank you and see you soon'), false);
  // what a picture shows is said in other words each time
  assert.equal(agree('[A photo of a roof with a man on it]', '[Photo: somebody repairs a house]'), true);
  assert.equal(agree('[photo]', page + page), false, 'hardly any text in the part with the most of it, and then a full page');
  // languages without spaces, and other ways to write the same signs
  assert.equal(agree('東京都千代田区丸の内一丁目九番一号東京駅', '領収書 東京都千代田区 丸の内一丁目九番一号 東京駅 一階'), true);
  assert.equal(agree('ＡＢＣ１２３ＤＥＦ４５６ＧＨＩ７８９ＪＫＬ', 'abc123def456ghi789jkl'), true);
});

/** Plays readPage: what a model answers to each picture, in this order. */
async function reading(shots: { first?: string[]; halves?: string[] }, answers: (string | undefined)[]): Promise<{ read: Awaited<ReturnType<typeof readPage>>; asked: string[] }> {
  const asked: string[] = [];
  const shot = (number: string): Shot => ({ png: new Uint8Array(), width: 1, height: 1, number });
  const read = await readPage(
    async (halves) => (halves ? shots.halves : shots.first)?.map(shot),
    async (s) => {
      asked.push(s.number);
      return `${answers[asked.length - 1] ?? 'I can\'t see a picture.'}`.replace('#', s.number);
    },
  );
  return { read, asked };
}

test('a page is read twice, and once more in halves when the readings don\'t agree', async () => {
  const [a, b] = ['The first half of the page is about slate and ladders.', 'The second half of the page is about the price of nails.'];
  const all = `${a}\n${b}`;
  const made = 'Something else altogether that a model makes up when it can\'t read.';
  const shots = { first: ['11111', '22222'], halves: ['44444', '55555'] };
  const text = (t: string): object => ({ text: t });
  assert.deepEqual(await reading(shots, [`${b}\n#`, `${all}\n#`]), { read: text(all), asked: ['11111', '22222'] });
  // cut off before the number, or invented: then the halves decide
  assert.deepEqual(await reading(shots, [`${b}\n#`, all, `${a}\n#`, `${b}\n#`]), { read: text(all), asked: ['11111', '22222', '44444', '55555'] });
  assert.deepEqual((await reading(shots, [`${b}\n#`, `${made}\n#`, `${a}\n#`, `${b}\n#`])).read, text(all));
  assert.deepEqual((await reading(shots, [undefined, `${all}\n#`, `${a}\n#`, `${b}\n#`])).read, text(all), 'the whole page counts as a reading, too');
  assert.deepEqual((await reading(shots, [`${b}\n#`, `${made}\n#`, `${made} Really.\n#`, 'And so on.\n#'])).read, { why: 'unsure' }, 'made up twice');
  assert.deepEqual((await reading(shots, [`${b}\n#`, `${made}\n#`, `${a}\n#`, b])).read, { why: 'unsure' }, 'the second half has no number');
  // a page with hardly anything on it has no part of its own
  assert.deepEqual(await reading({ first: ['22222'], halves: ['44444'] }, ['- 27 -\n#', '- 27 -\n#']), { read: text('- 27 -'), asked: ['22222', '44444'] });
  assert.deepEqual((await reading({ first: ['22222'] }, ['- 27 -\n#'])).read, { why: 'unsure' }, 'no second picture');
  assert.deepEqual(await reading(shots, [undefined, undefined]), { read: { why: 'unseen' }, asked: ['11111', '22222'] });
  assert.deepEqual(await reading({ first: [] }, []), { read: text(''), asked: [] });
  assert.deepEqual(await reading({}, []), { read: { why: 'broken' }, asked: [] });
});

// ---------- where the text is kept ----------

const temps: string[] = [];
after(() => Promise.all(temps.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 }))));
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-scans-'));
  temps.push(dir);
  return dir;
}

test('the text of a scan is a file that the user can open and correct, and a page is added at a time', async () => {
  const home = await tempDir();
  const dirs = [scansFolder(home, undefined), path.join(home, 'other')];
  assert.match(path.relative(home, dirs[0]), /^projects[\\/][^\\/]+[\\/]scans$/);
  const id = '0123456789abcdef';
  assert.deepEqual(await writtenOf(dirs, id), { pages: new Map() });
  await writePage(dirs, { name: 'Lease "2026".pdf', id }, 10, 'The last page.');
  await writePage(dirs, { name: 'Lease "2026".pdf', id }, 2, 'Rent: 1,200\n\n[Page 3]\nof the annex');
  await writePage(dirs, { name: 'Lease "2026".pdf', id }, 3, '');
  const [name, ...others] = await readdir(dirs[0]);
  assert.deepEqual([name.endsWith(`-${id}.txt`), name.startsWith('Lease'), /["<>:|?*]/.test(name), others], [true, true, false, []]);
  const file = path.join(dirs[0], name);
  const text = await readFile(file, 'utf8');
  assert.equal(
    text,
    'The text of Lease "2026".pdf, as a model wrote it down from pictures of its pages.\n' +
      'You can correct it here: AutomCode reads this file each time. To have a page read again, delete it together with its [Page …].\n' +
      '\n[Page 2]\nRent: 1,200\n\n(Page 3)\nof the annex\n\n[Page 3]\n\n[Page 10]\nThe last page.\n',
  );
  assert.deepEqual(await writtenOf(dirs, id), { file, pages: new Map([[2, 'Rent: 1,200\n\n(Page 3)\nof the annex'], [3, ''], [10, 'The last page.']]) });

  // corrected in an editor that ends lines in its own way, and with a page taken out
  await writeFile(file, text.replace('1,200', '1,250').replace(/\[Page 10\][^]*$/, '').replaceAll('\n', '\r\n'));
  assert.deepEqual([...(await writtenOf(dirs, id)).pages], [[2, 'Rent: 1,250\n\n(Page 3)\nof the annex'], [3, '']]);
  // the same file under another name, also from another project the chat works in
  await writePage([dirs[1], dirs[0]], { name: 'copy.pdf', id }, 4, 'Four');
  assert.deepEqual([await readdir(dirs[0]), await readdir(dirs[1]).catch(() => 'none')], [[name], 'none']);
  assert.deepEqual([...(await writtenOf(dirs, id)).pages.keys()], [2, 3, 4]);
  assert.match(await readFile(file, 'utf8'), /^The text of copy\.pdf[^]*1,250/);
});

const documentOf = (scans: number[], ...pages: string[][]): DocumentText => ({
  text: pages.map((lines, i) => [`[Page ${i + 1} of ${pages.length}]`, ...lines].join('\n')).join('\n\n'),
  size: `${pages.length} pages`,
  scans,
});

test('in the text of a document, each page that is read stands in its place, and the others say that they aren\'t', () => {
  const doc = documentOf([1, 2, 4, 5, 6], [UNREAD], ['Received today', UNREAD], ['Typed.'], [UNREAD], [UNREAD], [UNREAD]);
  const some = withPages(doc, new Map([[2, 'Rent: 1,200\nper month']]));
  assert.equal(some.text, '[Page 1 of 6]\n(This page is a picture that isn\'t read yet.)\n\n[Page 2 of 6, read from a picture: may have mistakes]\nReceived today\nRent: 1,200\nper month\n\n[Page 3 of 6]\nTyped.\n\n[Pages 4 to 6 of 6]\n(These pages are pictures that aren\'t read yet.)');
  assert.deepEqual([some.scans, some.missing, some.size], [[1, 4, 5, 6], undefined, '6 pages']);
  // nothing on a page, or nothing but what the file itself says
  const none = withPages(doc, new Map([[1, ''], [2, ''], [4, 'Four'], [5, 'Five']]), new Set([6]));
  assert.equal(none.text, '[Page 1 of 6]\n(no text on this page)\n\n[Page 2 of 6]\nReceived today\n\n[Page 3 of 6]\nTyped.\n\n[Page 4 of 6, read from a picture: may have mistakes]\nFour\n\n[Page 5 of 6, read from a picture: may have mistakes]\nFive\n\n[Page 6 of 6]\n(This page is a picture that couldn\'t be read.)');
  assert.deepEqual([none.scans, none.missing], [[], "Page 6 is a picture that couldn't be read."]);
  const lost = withPages({ ...doc, missing: 'Page 9 has no text.' }, new Map(), new Set([1, 2]));
  assert.deepEqual([lost.scans, lost.missing], [[4, 5, 6], "Page 9 has no text. Pages 1 and 2 are pictures that couldn't be read."]);
  // one that was read later isn't lost any more
  assert.equal(withPages(doc, new Map([[1, 'One']]), new Set([1])).missing, undefined);
  // two runs with a page between them that is read
  assert.match(withPages(documentOf([1, 2, 3, 4, 5], ...Array.from({ length: 5 }, () => [UNREAD])), new Map([[3, 'Three']])).text, /^\[Pages 1 to 2 of 5\]\n[^\n]+\n\n\[Page 3 of 5, [^\n]+\nThree\n\n\[Pages 4 to 5 of 5\]\n[^\n]+$/);
});

test('where reading goes on in a scan, and what the model hears about it', () => {
  const doc = withPages(documentOf([2, 3, 5], ['Typed.'], [UNREAD], [UNREAD], ['Typed.'], [UNREAD]), new Map());
  const lines = doc.text.split('\n');
  assert.deepEqual([unreadIn(lines, 0, lines.length), unreadIn(lines, 0, 4), unreadIn(lines, 4, lines.length), unreadIn(lines, 5, lines.length)], [2, undefined, 2, 5]);
  const which = "Pages 2, 3 and 5 are pictures that aren't read yet";
  assert.equal(unreadNote(doc, true, true), `${which}: read_file with offset=5 reads on there.`);
  assert.equal(lines[4], "(These pages are pictures that aren't read yet.)");
  assert.equal(unreadNote(doc, true, false), `${which}, and won't be for this answer. Answer with what is here, and say what is missing.`);
  assert.equal(unreadNote(doc, false, true), `${which}, and you can't see pictures. Say so if the question is about that.`);
  assert.equal(unreadNote({ ...doc, scans: [2] }, false, true), "Page 2 is a picture that isn't read yet, and you can't see pictures. Say so if the question is about that.");
  assert.equal(unreadNote({ ...doc, scans: [] }, true, true), undefined);
  assert.equal(unreadNote({ text: 'Typed.' }, true, true), undefined);
});
