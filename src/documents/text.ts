// What the readers of documents have in common (ARCHITECTURE.md, section 14.5).

/** The formats that AutomCode reads itself. */
export type DocumentFormat = 'pdf' | 'word' | 'excel' | 'powerpoint';

export interface DocumentText {
  text: string;
  /** "48 pages", "3 sheets", "12 slides"; nothing for a Word document, which doesn't say where its pages end */
  size?: string;
  /** what the text leaves out, as sentences: "Only the first 300 of 400 pages are here: the document is too long." */
  missing?: string;
  /** the pages of a PDF that are pictures, as in a scan: UNREAD stands in their place */
  scans?: number[];
}

/** In the text of a PDF, below the mark of a page that is a picture, until a model has written it down (context/scans.ts). */
export const UNREAD = "(This page is a picture that isn't read yet.)";

/** The text of a document, or why there is none, as a sentence. `bug`: the reader failed at something that it should know. */
export type Reading = DocumentText | { why: string; bug?: string };

/** A document that can't be read, and why, as a sentence. */
export class Unreadable extends Error {
  constructor(why = 'It is damaged.') {
    super(why);
  }
}

/** Far more than any model reads, and a search still goes through it in a moment. */
const MAX_CHARS = 5_000_000;
const MAX_MS = 45_000;

/** Counts what is read of a document, and says when that is enough. */
export class Room {
  private left: number;
  private readonly until: number;

  constructor(maxChars = MAX_CHARS, maxMs = MAX_MS) {
    this.left = maxChars;
    this.until = performance.now() + maxMs;
  }

  /** Puts lines at the end of the text. */
  add(text: string[], ...lines: string[]): void {
    for (const l of lines) {
      text.push(l);
      this.left -= l.length + 1;
    }
  }

  get full(): boolean {
    return this.left <= 0 || performance.now() > this.until;
  }
}

/** "Page 3", or "Pages 2, 5 to 9 and 12" */
export function pagesNamed(numbers: readonly number[]): string {
  if (numbers.length === 1) return `Page ${numbers[0]}`;
  const parts: number[][] = [];
  for (const n of numbers) {
    const last = parts.at(-1);
    if (last && n === last[last.length - 1] + 1) last.push(n);
    else parts.push([n]);
  }
  const named = parts.flatMap((p) => (p.length > 2 ? [`${p[0]} to ${p[p.length - 1]}`] : p.map(String)));
  const shown = named.length > 10 ? [...named.slice(0, 10), `${named.length - 10} more`] : named;
  return `Pages ${shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]}`;
}

/** A raised number behind a text: 10⁵ isn't 105, and 8,935,112³ is a number with a footnote. */
export const raised = (before: string, text: string): string => (/^\d/.test(text) && /[\p{L}\p{N})\]]$/u.test(before) ? `^${text}` : text);

/** The line above `at`, or at it, that says which part of a document this is: a page, a slide or a sheet, else a heading. */
export function partOf(lines: readonly string[], at: number): number | undefined {
  let heading: number | undefined;
  for (let i = at; i >= 0; i--) {
    if (/^\[(?:Pages?|Slide|Sheet) /.test(lines[i])) return i;
    if (heading === undefined && /^#{1,6} /.test(lines[i])) heading = i;
  }
  return heading;
}

/** Longer than that, a text in a cell that belongs to several columns or rows stands there only once. */
const REPEATED = 40;

/** What a merged cell shows in the places after its first one, so that each value has its headings. */
export const again = (text: string): string => (text.length <= REPEATED && !text.includes('\n') ? text : '');

/** The lines of a cell in one: Bahnhofstrasse 1 / 3000 Bern. */
export const joinLines = (text: string): string => text.split('\n').map((line) => line.trim()).filter(Boolean).join(' / ');
/** Longer than that, a row with several lines in a cell keeps them: such a table often only holds a page together. */
export const LONG_ROW = 300;

/** A row without the empty cells at its end. */
const withoutEnd = (row: string): string => row.replace(/(?<![\s|])[\s|]+$/, '');

/** The rows of a table, a line for each. A long row with several lines in a cell stands on its own. */
export function tableLines(rows: readonly (readonly string[])[]): string[] {
  const lines: string[] = [];
  for (const cells of rows) {
    const row = withoutEnd(cells.join(' | '));
    if (!row) continue;
    // a cell with a table in it has rows of its own
    const long = row.length > LONG_ROW || cells.length < 2 || cells.some((cell) => cell.includes(' | '));
    if (row.includes('\n') && long) lines.push('', ...row.split('\n'), '');
    else lines.push(row.includes('\n') ? withoutEnd(cells.map(joinLines).join(' | ')) : row);
  }
  return lines;
}

/** A whole number in an Office file, from 0 to `max`. A damaged one can have anything there. */
export const whole = (value: string | undefined, max: number): number => Math.min(Math.max(Math.trunc(Number(value ?? 0)) || 0, 0), max);

/** The level of a list or an outline as Office counts them, from 0 to 8. */
export const levelOf = (value: string | undefined): number => whole(value, 8);

/** Without empty lines at the edges, and never two of them in a row. */
export function tidy(lines: readonly string[]): string[] {
  const kept = lines.filter((l, i) => l !== '' || (i > 0 && lines[i - 1] !== ''));
  if (kept.at(-1) === '') kept.pop();
  return kept;
}
