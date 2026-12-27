import type { OfficeFile } from './office';
import { plural } from '../shared/text';
import { again, type DocumentText, type Room, Unreadable } from './text';
import { attr, child, childrenOf, type El, inside, isEl, walkXml } from './xml';

// The cells of an Excel workbook, as the sheets show them, with the letter of each column and the number of each row.

/** The rest of a sheet isn't read. */
const MAX_CELLS = 1_000_000;

export function readExcel(file: OfficeFile, room: Room): DocumentText {
  const book = file.xml(file.main);
  const sheets = childrenOf(child(book, 'sheets'), 'sheet');
  if (sheets.length === 0) throw new Unreadable();
  const links = file.links(file.main);
  const strings = sharedStrings(file.text(links.find((l) => l.type === 'sharedStrings')?.path ?? ''));
  const formats = cellFormats(file.part('styles'));
  const from1904 = isOn(attr(child(book, 'workbookPr'), 'date1904'));
  const lines: string[] = [];
  const cut: string[] = [];
  for (const sheet of sheets) {
    const name = attr(sheet, 'name') ?? '';
    const link = links.find((l) => l.id === attr(sheet, 'r:id'));
    const xml = link?.type === 'worksheet' ? file.text(link.path) : undefined;
    const { rows, whole, isHidden } = xml === undefined || room.full ? { rows: [], whole: !room.full, isHidden: () => false } : cellsOf(xml, (c) => valueOf(c, strings, formats, from1904));
    // a file can also say that a sheet is visible
    const about = [(attr(sheet, 'state') ?? 'visible') !== 'visible' ? 'hidden' : '', rows.length > 0 ? '' : room.full ? 'not read' : link?.type === 'chartsheet' ? 'only a chart' : 'empty'].filter(Boolean);
    room.add(lines, ...(lines.length > 0 ? [''] : []), `[Sheet "${name}"${about.map((a) => `, ${a}`).join('')}]`);
    const columns = [...new Set(rows.flatMap((r) => [...r.cells.keys()]))].sort((a, b) => a - b);
    // the user doesn't see these in the sheet, and a line can stand alone, as what a search finds
    const mark = (hidden: boolean): string => (hidden ? ' (hidden)' : '');
    if (rows.length > 0) room.add(lines, ` | ${columns.map((c) => letters(c) + mark(isHidden(c))).join(' | ')}`);
    let shown = 0;
    for (const { row, hidden, cells } of rows) {
      if (room.full) break;
      room.add(lines, `${row}${mark(hidden)} | ${columns.map((c) => cells.get(c) ?? '').join(' | ')}`.replace(/[\s|]+$/, ''));
      shown++;
    }
    if (!whole || shown < rows.length) cut.push(name);
  }
  return { text: lines.join('\n'), size: plural(sheets.length, 'sheet'), ...(cut.length > 0 ? { missing: `Not all rows are here, because there are too many: ${cut.join(', ')}.` } : {}) };
}

// ---------- the cells of a sheet ----------

interface Cell {
  type?: string;
  style?: string;
  value: string;
  formula: string;
}

interface SheetRow {
  row: number;
  /** by hand, by a filter or in a closed group */
  hidden: boolean;
  cells: Map<number, string>;
}

const isOn = (value: string | undefined): boolean => value === '1' || value === 'true';

/** The rows that have something in them, and which columns are hidden. Sheets are read piece by piece, because they can be larger than all else in a document. */
function cellsOf(xml: string, show: (cell: Cell) => string): { rows: SheetRow[]; whole: boolean; isHidden(column: number): boolean } {
  const rows: SheetRow[] = [];
  const hidden: [first: number, last: number][] = [];
  const merged: string[] = [];
  let row: SheetRow = { row: 0, hidden: false, cells: new Map() };
  let column = 0;
  let cell: Cell | undefined;
  let into: 'value' | 'formula' | undefined;
  let phonetic = false;
  let left = MAX_CELLS;
  walkXml(xml, {
    open: (name, attrs) => {
      if (name === 'row') {
        row = { row: Number(attr({ attrs }, 'r') ?? row.row + 1), hidden: isOn(attr({ attrs }, 'hidden')), cells: new Map() };
        column = 0;
      } else if (name === 'c') {
        column = numberOf(attr({ attrs }, 'r')) ?? column + 1;
        cell = { type: attr({ attrs }, 't'), style: attr({ attrs }, 's'), value: '', formula: '' };
      } else if (name === 'v' || name === 't') into = 'value';
      else if (name === 'f') into = 'formula';
      else if (name === 'rPh') phonetic = true;
      else if (name === 'mergeCell') merged.push(attr({ attrs }, 'ref') ?? '');
      else if (name === 'col' && isOn(attr({ attrs }, 'hidden'))) hidden.push([Number(attr({ attrs }, 'min')), Number(attr({ attrs }, 'max'))]);
    },
    text: (text) => {
      if (cell && into && !phonetic) cell[into] += text;
    },
    close: (name) => {
      if (name === 'v' || name === 't' || name === 'f') into = undefined;
      else if (name === 'rPh') phonetic = false;
      else if (name === 'c' && cell) {
        const text = left > 0 ? show(cell) : '';
        if (text) {
          row.cells.set(column, text);
          left--;
        }
        cell = undefined;
      } else if (name === 'row' && row.cells.size > 0) rows.push(row);
    },
  });
  spread(rows, merged);
  return { rows, whole: left > 0, isHidden: (column) => hidden.some(([first, last]) => column >= first && column <= last) };
}

/** A heading over several columns or rows stands above each of them, so that every value has its headings. */
function spread(rows: readonly SheetRow[], merged: readonly string[]): void {
  if (merged.length === 0 || merged.length > 10_000) return;
  const byNumber = new Map(rows.map((r) => [r.row, r.cells]));
  const width = new Set(rows.flatMap((r) => [...r.cells.keys()])).size;
  for (const range of merged) {
    const [from, to] = range.split(':');
    const [c1, c2, r1, r2] = [numberOf(from), numberOf(to), Number(/\d+/.exec(from)?.[0]), Number(/\d+/.exec(to ?? '')?.[0])];
    const text = again(byNumber.get(r1)?.get(c1 ?? 0) ?? '');
    // a title over the whole sheet stands there once
    if (!text || !c1 || !c2 || c2 - c1 >= Math.min(width - 1, 50) || r2 - r1 > 1000) continue;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) byNumber.get(r)?.set(c, text);
  }
}

/** 28 for AB20 */
function numberOf(cell: string | undefined): number | undefined {
  const name = /^\$?([A-Z]{1,3})/i.exec(cell ?? '')?.[1].toUpperCase();
  return name ? [...name].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) : undefined;
}

/** AB for 28 */
const letters = (n: number): string => (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));

/** The texts that cells share. A cell only has the number of its text. */
function sharedStrings(xml: string | undefined): string[] {
  const texts: string[] = [];
  let text = '';
  let reading = false;
  let phonetic = false;
  if (xml) {
    walkXml(xml, {
      open: (name) => {
        if (name === 'si') text = '';
        else if (name === 'rPh') phonetic = true;
        else if (name === 't') reading = true;
      },
      text: (t) => {
        if (reading && !phonetic) text += t;
      },
      close: (name) => {
        if (name === 'si') texts.push(text);
        else if (name === 'rPh') phonetic = false;
        else if (name === 't') reading = false;
      },
    });
  }
  return texts;
}

function valueOf({ type, style, value, formula }: Cell, strings: readonly string[], formats: readonly Format[][], from1904: boolean): string {
  // a program that writes a workbook without Excel leaves the results out
  if (value === '') return formula ? `=${formula}` : '';
  if (type === 's') return oneLine(strings[Number(value)] ?? '');
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  if (type === 'd') return value.replace('T', ' ').replace(/ 00:00:00(?:\.0+)?Z?$/, '');
  const n = Number(value);
  if (type === 'str' || type === 'inlineStr' || type === 'e' || !Number.isFinite(n)) return oneLine(value);
  return shown(n, formats[Number(style ?? 0)] ?? [], from1904);
}

const oneLine = (text: string): string => text.trim().replace(/\s*\n\s*/g, ' / ');

// ---------- how a number is shown ----------

/** How a cell shows a number, or one of the ways when that depends on the number. */
export interface Format {
  /** [>=1000]: the numbers it is for */
  when?: (n: number) => boolean;
  /** a date, a time of day, both, or how long something takes */
  time?: 'date' | 'time' | 'both' | 'duration';
  seconds?: boolean;
  percent?: boolean;
  /** how many digits there are behind the point; undefined for all of them */
  digits?: number;
  /** 1 when the sheet shows thousands, 2 for millions */
  thousands?: number;
  /** CHF, €, kg */
  unit?: string;
  /** no amount, but a number such as 00123 or 044 123 45 67: the places of its digits up to the point, and the texts around them */
  places?: { whole: readonly Piece[]; after: string };
}

/** A piece of a format: a text that stands there, or a sign that says how to show the number, such as 0 for a digit. */
interface Piece {
  text: string;
  sign?: string;
  /** the text goes behind an amount: CHF, kg */
  unit?: boolean;
  when?: Format['when'];
}

const PLAIN: Format = {};

/** The formats that a workbook doesn't describe, because every Excel has them. */
const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'y', 15: 'y', 16: 'd', 17: 'y', 18: 'h', 19: 'h:s', 20: 'h', 21: 'h:s', 22: 'y h',
  37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 41: '#,##0', 42: '#,##0', 43: '#,##0.00', 44: '#,##0.00', 45: 'm:s', 46: '[h]:s', 47: 'm:s',
};

function cellFormats(styles: El | undefined): Format[][] {
  const codes = new Map(childrenOf(child(styles, 'numFmts'), 'numFmt').map((f) => [attr(f, 'numFmtId'), attr(f, 'formatCode') ?? '']));
  return childrenOf(child(styles, 'cellXfs'), 'xf').map((xf) => {
    const id = attr(xf, 'numFmtId');
    return formatOf(codes.get(id) ?? BUILT_IN[Number(id)] ?? '');
  });
}

/** "text", \x for the character x, _x for a space as wide as x, *x to fill the cell with x, [Red], [$CHF-807], [h] or [>=1000], and signs. */
const PIECE = /"([^"]*)"|\\(.)|([_*]).|\[([^\]]*)\]|general|am\/pm|a\/p|e[+-]|./gisu;
/** The signs that are longer than one character, as one. */
const LONG_SIGNS: Record<string, string> = { general: 'g', 'am/pm': 'h', 'a/p': 'h', 'e+': 'e', 'e-': 'e' };
/** # ##0 or #'##0: an amount like #,##0. Only the separator for thousands is a text there, because it isn't the one of the PC where the file was made. */
const AMOUNT = /^[^0#?]*[#?]+(?:[,.'’\s][#?]{3})*[,.'’\s][#?]{2}0[^0#?]*$/;

function pieceOf([all, quoted, escaped, wide, inside]: RegExpExecArray): Piece {
  if (quoted !== undefined) return { text: quoted, unit: !/^[,.'’]$/.test(quoted) };
  if (wide) return { text: wide === '_' ? ' ' : '' };
  if (inside !== undefined) {
    // how long something takes, not a time of day
    if (/^(?:h+|m+|s+)$/i.test(inside)) return { text: '', sign: inside[0].toUpperCase() };
    const [, compare, number] = /^([<>=]+)(-?[\d.]+)$/.exec(inside) ?? [];
    const limit = Number(number);
    if (compare) return { text: '', when: (n) => (compare.includes('<') && n < limit) || (compare.includes('>') && n > limit) || (compare.includes('=') && n === limit) };
    return { text: /^\$([^-]*)/.exec(inside)?.[1] ?? '', unit: true };
  }
  const sign = LONG_SIGNS[all.toLowerCase()] ?? all.toLowerCase();
  if (!escaped && /[0#?.,%/@egymdhs]/.test(sign)) return { text: sign === '%' ? sign : '', sign };
  const text = escaped ?? all;
  return { text, unit: /[\p{L}\p{Sc}\p{So}‰]/u.test(text) };
}

/** What a format such as "#,##0.00 [$CHF-807]" or "dd.mm.yyyy hh:mm" says, one part for each kind of number. */
export function formatOf(code: string): Format[] {
  const parts: Piece[][] = [[]];
  for (const m of code.matchAll(PIECE)) {
    if (m[0] === ';') parts.push([]);
    else parts[parts.length - 1].push(pieceOf(m));
  }
  // the fourth part, or the one with @, is for texts
  return parts.slice(0, 3).filter((p) => !p.some(({ sign }) => sign === '@')).map((p) => (p.length > 0 ? partOf(p) : PLAIN));
}

function partOf(pieces: readonly Piece[]): Format {
  /** one character for each piece, " for a text */
  const signs = pieces.map((p) => p.sign ?? '"').join('');
  const letters = signs.replaceAll('"', '');
  const when = pieces.find((p) => p.when)?.when;
  if (/[HMS]/.test(letters) || (/[ymdhs]/.test(letters) && !/[0#?]/.test(letters.replace(/s\.0+/g, 's')))) {
    const hour = /[hs]/.test(letters);
    const day = /[yd]/.test(letters) || (letters.includes('m') && !hour);
    return { when, time: /[HMS]/.test(letters) ? 'duration' : day && hour ? 'both' : day ? 'date' : 'time', seconds: /s/i.test(letters) };
  }
  const about: Format = { when, percent: letters.includes('%'), unit: pieces.map((p) => (p.unit ? p.text : '')).join('').trim() };
  // fractions and powers of ten are clearer with all their digits
  if (!/[0#?]/.test(letters) || /[/eg]/.test(letters)) return about;
  const point = signs.includes('.') ? signs.indexOf('.') : signs.length;
  const whole = pieces.slice(0, point);
  return {
    ...about,
    digits: signs.slice(point).replace(/[^0#?]/g, '').length,
    // a comma behind the last digit divides by a thousand
    thousands: [...signs.matchAll(/(?<=[0#?.]),+(?=[^0#?]*(?:\.|$))/g)].join('').length,
    // more digits than one that have to be there, or a text between them
    places:
      /0.*[0#?]|[0#?].*".*[0#?]/.test(signs.slice(0, point)) && !AMOUNT.test(whole.map((p) => p.sign ?? p.text).join(''))
        ? { whole, after: pieces.slice(point).map((p) => p.text).join('') }
        : undefined,
  };
}

/** The part for this number: the one with a condition that holds, or the second one for a negative number. */
function partFor(n: number, parts: readonly Format[]): Format {
  if (parts.some((p) => p.when)) return parts.find((p, i) => p.when?.(n) ?? (i === parts.length - 1 || (i === 0 ? n > 0 : n < 0))) ?? PLAIN;
  return (n < 0 && parts[1] !== PLAIN ? parts[1] : undefined) ?? parts[0] ?? PLAIN;
}

/** A number as its cell shows it, but dates as 2027-02-01, which nobody can take for the 2nd of January. */
export function shown(n: number, parts: readonly Format[], from1904 = false): string {
  const { time, seconds, percent, digits, thousands = 0, unit, places } = partFor(n, parts);
  if (time) return timeOf(n, time, seconds === true, from1904);
  const value = (percent ? n * 100 : n) / 1000 ** thousands;
  if (digits === undefined) return withUnit(String(Number(value.toPrecision(15))), percent, unit);
  const text = rounded(value, Math.min(digits, 15));
  const [, minus, whole, decimals] = (places && /^(-?)(\d+)((?:\.\d+)?)$/.exec(text)) ?? [];
  return places && whole ? `${minus}${`${inPlaces(whole, places.whole)}${decimals}${places.after}`.trim()}` : withUnit(text, percent, unit);
}

const withUnit = (text: string, percent?: boolean, unit?: string): string => `${text}${percent ? '%' : ''}${unit ? ` ${unit}` : ''}`;

/** Puts the digits of a number into the places of its format, from the right. What is left over goes to the first place. */
function inPlaces(digits: string, pieces: readonly Piece[]): string {
  let left = digits === '0' ? '' : digits;
  const first = pieces.findIndex((p) => /[0#?]/.test(p.sign ?? ''));
  return pieces.reduceRight((done, { sign, text }, i) => {
    if (!/[0#?]/.test(sign ?? '')) return text + done;
    const here = i === first ? left : left.slice(-1);
    left = left.slice(0, -1);
    return (here || (sign === '0' ? '0' : sign === '?' ? ' ' : '')) + done;
  }, '');
}

/** Moves the point of a number, by its digits: multiplied, 1.005 would become 100.49999999999999. */
function movePoint(n: number, by: number): number {
  const [digits, power = '0'] = String(n).split('e'); // 1e-7 is written like that already
  return Number(`${digits}e${Number(power) + by}`);
}

/** Rounded as Excel does it, by the digits that one sees: 1.005 becomes 1.01. */
function rounded(n: number, digits: number): string {
  const size = Number(Math.abs(n).toPrecision(15));
  const text = size < 1e15 ? movePoint(Math.round(movePoint(size, digits)), -digits).toFixed(digits) : String(size);
  return n < 0 && Number(text) !== 0 ? `-${text}` : text;
}

const two = (n: number): string => String(n).padStart(2, '0');

function timeOf(n: number, time: NonNullable<Format['time']>, withSeconds: boolean, from1904: boolean): string {
  const all = Math.round(Math.abs(n) * 86_400);
  const clock = (hours: number): string => `${two(hours)}:${two(Math.floor(all / 60) % 60)}${withSeconds ? `:${two(all % 60)}` : ''}`;
  if (time === 'duration') return `${n < 0 ? '-' : ''}${clock(Math.floor(all / 3600)).replace(/^0(?=\d:)/, '')}`;
  if (time === 'time') return clock(Math.floor(all / 3600) % 24);
  // Excel counts a 29 February 1900 that never was
  const days = Math.floor(all / 86_400) + (from1904 ? 1462 : n < 60 ? 1 : 0);
  if (n < 0 || days > 2_958_465) return String(n);
  const day = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000).toISOString().slice(0, 10);
  return time === 'date' ? day : `${day} ${clock(Math.floor(all / 3600) % 24)}`;
}
