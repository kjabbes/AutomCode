import type { OfficeFile } from './office';
import { again, count, type DocumentText, type Room, Unreadable } from './text';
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
  const from1904 = ['1', 'true'].includes(attr(child(book, 'workbookPr'), 'date1904') ?? '');
  const lines: string[] = [];
  const cut: string[] = [];
  for (const sheet of sheets) {
    const name = attr(sheet, 'name') ?? '';
    const link = links.find((l) => l.id === attr(sheet, 'r:id'));
    const xml = link?.type === 'worksheet' ? file.text(link.path) : undefined;
    const { rows, whole } = xml === undefined || room.full ? { rows: [], whole: !room.full } : cellsOf(xml, (c) => valueOf(c, strings, formats, from1904));
    const about = [attr(sheet, 'state') ? 'hidden' : '', rows.length > 0 ? '' : room.full ? 'not read' : link?.type === 'chartsheet' ? 'only a chart' : 'empty'].filter(Boolean);
    room.add(lines, ...(lines.length > 0 ? [''] : []), `[Sheet "${name}"${about.map((a) => `, ${a}`).join('')}]`);
    const columns = [...new Set(rows.flatMap((r) => [...r.cells.keys()]))].sort((a, b) => a - b);
    if (rows.length > 0) room.add(lines, ` | ${columns.map(letters).join(' | ')}`);
    let shown = 0;
    for (const { row, cells } of rows) {
      if (room.full) break;
      room.add(lines, `${row} | ${columns.map((c) => cells.get(c) ?? '').join(' | ')}`.replace(/[\s|]+$/, ''));
      shown++;
    }
    if (!whole || shown < rows.length) cut.push(name);
  }
  return { text: lines.join('\n'), size: count(sheets.length, 'sheet'), ...(cut.length > 0 ? { missing: `Not all rows are here, because there are too many: ${cut.join(', ')}.` } : {}) };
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
  cells: Map<number, string>;
}

/** The rows that have something in them. Sheets are read piece by piece, because they can be larger than all else in a document. */
function cellsOf(xml: string, show: (cell: Cell) => string): { rows: SheetRow[]; whole: boolean } {
  const rows: SheetRow[] = [];
  const merged: string[] = [];
  let row: SheetRow = { row: 0, cells: new Map() };
  let column = 0;
  let cell: Cell | undefined;
  let into: 'value' | 'formula' | undefined;
  let phonetic = false;
  let left = MAX_CELLS;
  walkXml(xml, {
    open: (name, attrs) => {
      if (name === 'row') {
        row = { row: Number(attr({ attrs }, 'r') ?? row.row + 1), cells: new Map() };
        column = 0;
      } else if (name === 'c') {
        column = numberOf(attr({ attrs }, 'r')) ?? column + 1;
        cell = { type: attr({ attrs }, 't'), style: attr({ attrs }, 's'), value: '', formula: '' };
      } else if (name === 'v' || name === 't') into = 'value';
      else if (name === 'f') into = 'formula';
      else if (name === 'rPh') phonetic = true;
      else if (name === 'mergeCell') merged.push(attr({ attrs }, 'ref') ?? '');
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
  return { rows, whole: left > 0 };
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

function valueOf({ type, style, value, formula }: Cell, strings: readonly string[], formats: readonly Format[], from1904: boolean): string {
  // a program that writes a workbook without Excel leaves the results out
  if (value === '') return formula ? `=${formula}` : '';
  if (type === 's') return oneLine(strings[Number(value)] ?? '');
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  if (type === 'd') return value.replace('T', ' ').replace(/ 00:00:00(?:\.0+)?Z?$/, '');
  const n = Number(value);
  if (type === 'str' || type === 'inlineStr' || type === 'e' || !Number.isFinite(n)) return oneLine(value);
  return shown(n, formats[Number(style ?? 0)] ?? PLAIN, from1904);
}

const oneLine = (text: string): string => text.trim().replace(/\s*\n\s*/g, ' / ');

// ---------- how a number is shown ----------

export interface Format {
  /** a date, a time of day, both, or how long something takes */
  time?: 'date' | 'time' | 'both' | 'duration';
  seconds?: boolean;
  percent?: boolean;
  /** how many digits there are behind the point; undefined for all of them */
  digits?: number;
  /** CHF, €, kg */
  unit?: string;
}

const PLAIN: Format = {};

/** The formats that a workbook doesn't describe, because every Excel has them. */
const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'y', 15: 'y', 16: 'd', 17: 'y', 18: 'h', 19: 'h:s', 20: 'h', 21: 'h:s', 22: 'y h',
  37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 41: '#,##0', 42: '#,##0', 43: '#,##0.00', 44: '#,##0.00', 45: 'm:s', 46: '[h]:s', 47: 'm:s',
};

function cellFormats(styles: El | undefined): Format[] {
  const codes = new Map(childrenOf(child(styles, 'numFmts'), 'numFmt').map((f) => [attr(f, 'numFmtId'), attr(f, 'formatCode') ?? '']));
  return childrenOf(child(styles, 'cellXfs'), 'xf').map((xf) => {
    const id = attr(xf, 'numFmtId');
    return formatOf(codes.get(id) ?? BUILT_IN[Number(id)] ?? '');
  });
}

/** What a format such as "#,##0.00 [$CHF-807]" or "dd.mm.yyyy hh:mm" says about a number. */
export function formatOf(code: string): Format {
  // positive numbers have the first part, negative ones and zero the others
  const first = /^(?:"[^"]*"|\\.|\[[^\]]*\]|[^;])*/.exec(code)?.[0] ?? '';
  const units: string[] = [];
  const bare = first
    .replace(/\[\$([^\]-]*)[^\]]*\]/g, (_, unit: string) => (units.push(unit), ''))
    .replace(/"([^"]*)"/g, (_, text: string) => (units.push(text), ''))
    .replace(/[_*\\]./g, (two) => (two[0] === '\\' && /\p{L}/u.test(two[1]) ? (units.push(two[1]), '') : ''))
    .replace(/[€$£¥]/g, (sign) => (units.push(sign), ''));
  const duration = /\[(?:h+|m+|s+)\]/i.test(bare);
  const parts = bare.replace(/\[[^\]]*\]/g, '').replace(/AM\/PM|A\/P/gi, 'h').toLowerCase();
  if (duration || (/[ymdhs]/.test(parts) && !/[0#?]/.test(parts.replace(/s\.0+/g, 's')))) {
    const [day, hour] = [/[yd]/.test(parts) || (parts.includes('m') && !/[hs]/.test(parts)), /[hs]/.test(parts)];
    return { time: duration ? 'duration' : day && hour ? 'both' : day ? 'date' : 'time', ...(duration ? /s/i.test(bare) : parts.includes('s')) ? { seconds: true } : {} };
  }
  const unit = units.join('').trim();
  const percent = parts.includes('%');
  // thousands, fractions and powers of ten are clearer with all their digits
  const digits = /[0#?]/.test(parts) && !/,(?:[^#0?]*)$|\/|e[+-]/.test(parts) ? (/\.([0#?]*)/.exec(parts)?.[1].length ?? 0) : undefined;
  return { ...(percent ? { percent } : {}), ...(digits === undefined ? {} : { digits }), ...(unit ? { unit } : {}) };
}

/** A number as its cell shows it, but dates as 2027-02-01, which nobody can take for the 2nd of January. */
export function shown(n: number, { time, seconds, percent, digits, unit }: Format, from1904 = false): string {
  if (time) return timeOf(n, time, seconds === true, from1904);
  const value = percent ? n * 100 : n;
  const text = digits === undefined ? String(Number(value.toPrecision(15))) : rounded(value, Math.min(digits, 15));
  return `${text}${percent ? '%' : ''}${unit ? ` ${unit}` : ''}`;
}

/** Rounded as Excel does it, by the digits that one sees: 1.005 becomes 1.01. */
function rounded(n: number, digits: number): string {
  const size = Number(Math.abs(n).toPrecision(15));
  const text = size < 1e15 ? Number(`${Math.round(Number(`${size}e${digits}`))}e-${digits}`).toFixed(digits) : String(size);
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
