import { raised } from './text';

// Puts the text of a PDF page together again (ARCHITECTURE.md, section 14.5). A PDF only says which letters stand where:
// the labels of an invoice can come first and all their values later, and a table is nothing but numbers at the same height.

/** A text at a place on the page. It runs from left to right here, and `y` counts from the top. */
export interface Piece {
  text: string;
  /** where it starts and where it ends */
  x: number;
  end: number;
  /** the line it stands on */
  y: number;
  /** of its letters */
  size: number;
}

interface Row {
  pieces: Piece[];
  y: number;
  size: number;
}

interface Cell {
  text: string;
  x: number;
  end: number;
}

/** The free space between two columns. */
interface Gap {
  left: number;
  right: number;
}

/**
 * The lines of a page as a person sees them, with " | " between what stands apart in a line. Where longer texts stand side
 * by side, in columns or in the cells of a table, the order of the file is better: there each of them is in one piece.
 */
export function linesOf(all: readonly Piece[]): string[] {
  const pieces = onceEach(all);
  const rows = rowsSeen(pieces);
  const step = usualStep(rows);
  const lines: string[] = [];
  const add = (part: readonly Row[]): void => {
    if (lines.length > 0 && part.length > 0) lines.push('');
    lines.push(...write(part, step));
  };
  let at = 0;
  for (const { from, to } of columnsIn(rows)) {
    add(rows.slice(at, from));
    const inside = new Set(rows.slice(from, to + 1).flatMap((r) => r.pieces));
    add(rowsOfFile(pieces.filter((p) => inside.has(p))));
    at = to + 1;
  }
  add(rows.slice(at));
  return lines;
}

/** Without the second copy of a text that a program prints twice, a little to the side, to make it bold. */
function onceEach(pieces: readonly Piece[]): Piece[] {
  const last = new Map<string, Piece>();
  return pieces.filter((p) => {
    const before = last.get(p.text);
    last.set(p.text, p);
    return !before || Math.hypot(p.x - before.x, p.y - before.y) > p.size / 3;
  });
}

// ---------- rows ----------

/** Two texts are in the same line when the middle of the smaller one is as high as the larger one: a raised number is, too. */
export function sameLine(a: Pick<Row, 'y' | 'size'>, b: Pick<Row, 'y' | 'size'>): boolean {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  // the first letter of a chapter can be as high as three lines
  if (large.size > 2 * small.size) return Math.abs(large.y - small.y) < small.size / 2;
  const middle = small.y - small.size / 2;
  return middle < large.y && middle > large.y - large.size;
}

function put(rows: Row[], row: Row | undefined, p: Piece): void {
  if (!row) {
    rows.push({ pieces: [p], y: p.y, size: p.size });
    return;
  }
  row.pieces.push(p);
  if (p.size > row.size) [row.y, row.size] = [p.y, p.size];
}

/** What stands at the same height is a row, wherever it is in the file. */
function rowsSeen(pieces: readonly Piece[]): Row[] {
  const rows: Row[] = [];
  for (const p of [...pieces].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = rows.at(-1);
    put(rows, last && sameLine(p, last) ? last : undefined, p);
  }
  for (const r of rows) r.pieces.sort((a, b) => a.x - b.x);
  return rows.sort((a, b) => a.y - b.y);
}

/** The rows in the order of the file: a new one starts wherever a text doesn't go on to the right. */
function rowsOfFile(pieces: readonly Piece[]): Row[] {
  const rows: Row[] = [];
  let last: Piece | undefined;
  for (const p of pieces) {
    const row = rows.at(-1);
    put(rows, row && last && sameLine(p, row) && p.x >= last.end - p.size / 2 ? row : undefined, p);
    last = p;
  }
  return rows;
}

/** A row as cells: the next one starts after a gap as wide as a letter is high. `reading`: for the text, not for finding columns. */
function cellsOf({ pieces }: Row, reading = false): Cell[] {
  const cells: Cell[] = [];
  let last: Piece | undefined;
  for (const p of pieces) {
    const cell = cells.at(-1);
    if (!cell || !last) cells.push({ text: p.text.trim(), x: p.x, end: p.end });
    else {
      const gap = (p.x - last.end) / Math.min(p.size, last.size);
      // numbers can stand closer in a table than two words ever do
      const numbers = /\d\s*$/.test(last.text) && /^\s*\d/.test(p.text);
      // in a narrow column with an even edge, the space between two words can be that wide, too, and behind a box to tick
      const words = reading && gap < 2.5 && (/^\[[ x]\]$/.test(last.text) || (/\p{Ll}[,;]?\s*$/u.test(last.text) && /^\s*\p{Ll}/u.test(p.text)));
      if (gap > (numbers ? 0.6 : 1) && !words) cells.push({ text: p.text.trim(), x: p.x, end: p.end });
      else {
        const high = gap < 0.35 && p.size < 0.85 * last.size && last.y - p.y > 0.15 * last.size;
        const space = !high && (gap > 0.12 || /\s$/.test(last.text) || /^\s/.test(p.text));
        cell.text += space ? ` ${p.text.trim()}` : high ? raised(cell.text, p.text.trim()) : p.text.trim();
        cell.end = Math.max(cell.end, p.end);
      }
    }
    last = p;
  }
  return cells;
}

/** How far apart two lines usually are, in heights of a letter. */
function usualStep(rows: readonly Row[]): number {
  const steps = rows
    .slice(1)
    .map((r, i) => (r.y - rows[i].y) / Math.max(r.size, rows[i].size))
    .filter((s) => s > 0.7 && s < 2.5)
    .sort((a, b) => a - b);
  return steps[steps.length >> 1] ?? 1.3;
}

function write(rows: readonly Row[], step: number): string[] {
  const lines: string[] = [];
  let last: Row | undefined;
  let before = 0;
  for (const row of rows) {
    const cells = cellsOf(row, true);
    if (last) {
      const down = (row.y - last.y) / row.size / step;
      // the rows of a table stand further apart, and stay together here; further up again, the next column starts
      if (row.y < last.y - row.size / 2 || down > (cells.length > 1 && before > 1 ? 3 : 1.4)) lines.push('');
    }
    // the dots in a table of contents would only take room
    lines.push(cells.map((c) => c.text).join(' | ').replace(/(?<![\s|])(?:[\s|]*\.){5,}[\s|]*/g, ' … '));
    last = row;
    before = cells.length;
  }
  return lines;
}

// ---------- columns ----------

/** A longer text: at least four words, or what counts as that in a language without spaces. */
const isRunning = ({ text }: Cell): boolean => text.length >= 25 && /(?:\p{L}{2,}\P{L}+){3}\p{L}{2}|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]{8}/u.test(text);

/** The gap next to these cells, or undefined when one of them stands across it. */
function narrowed({ left, right }: Gap, cells: readonly Cell[], size: number): Gap | undefined {
  for (const c of cells) {
    if (c.end - left < right - c.x) left = Math.max(left, c.end);
    else right = Math.min(right, c.x);
  }
  return right - left > 0.7 * size ? { left, right } : undefined;
}

/** The rows in columns: at least three times, two longer texts stand side by side, and the gap between them stays free. */
function columnsIn(rows: readonly Row[]): { from: number; to: number }[] {
  const cells = rows.map((r) => cellsOf(r));
  const texts = cells.flatMap((row, at) => row.filter(isRunning).map((c) => ({ ...c, at, y: rows[at].y, size: rows[at].size })));
  const pairs = texts.flatMap((a, i) => {
    const beside: (Gap & { at: number })[] = [];
    // the lines of two columns need not be at the same height
    for (let k = i + 1; k < texts.length && texts[k].y - a.y < 0.7 * a.size; k++) {
      const b = texts[k];
      const gap = a.x < b.x ? { left: a.end, right: b.x } : { left: b.end, right: a.x };
      if (gap.right - gap.left > 0.8 * Math.min(a.size, b.size)) beside.push({ ...gap, at: b.at });
    }
    return beside;
  });

  const found: { from: number; to: number }[] = [];
  for (const first of pairs) {
    const above = found.at(-1)?.to ?? -1;
    let gap: Gap = first;
    /** whether the gap is free in this row, too */
    const free = (at: number): boolean => {
      const next = at < rows.length && at > above ? narrowed(gap, cells[at], rows[at].size) : undefined;
      if (next) gap = next;
      return next !== undefined;
    };
    let end = first.at;
    while (free(end)) end++;
    const inside = pairs.filter((p) => p.at >= first.at && p.at < end && p.left <= gap.left && p.right >= gap.right);
    if (inside.length < 3) continue;
    // a short line at an edge belongs to its column; labels with their values don't, unless the whole page is in columns
    const belongs = (at: number): boolean => inside.length >= 10 || cells[at].some(isRunning) || cells[at].every((c) => c.end <= gap.left) || cells[at].every((c) => c.x >= gap.right);
    let from = first.at;
    let to = Math.max(...inside.map((p) => p.at));
    while (free(from - 1) && belongs(from - 1)) from--;
    while (to + 1 < end && belongs(to + 1)) to++;
    found.push({ from, to });
  }
  return found;
}

// ---------- words ----------

/** After these, a hyphen at the end of a line stands for a word that is left out: "Vor- und Nachteile". */
const AND = new Set(['und', 'oder', 'bis', 'sowie', 'and', 'or', 'to', 'et', 'ou']);

/** Puts words together again that are divided at the end of a line, so that a search finds them. */
export function wholeWords(lines: readonly string[]): string[] {
  const text = lines.join('\n');
  const hyphened = new Set(text.match(/\p{Ll}+-\p{Ll}+/gu));
  const out: string[] = [];
  for (const line of lines) {
    const start = /(\p{Ll}{2,})[-\u00ad]$/u.exec(out.at(-1) ?? '');
    const rest = start && /^(\p{Ll}{2,})(\S*)\s*(.*)$/u.exec(line);
    if (!rest || AND.has(rest[1]) || out.at(-1)?.includes(' | ') || line.includes(' | ')) {
      out.push(line);
      continue;
    }
    // "trade-off" keeps its hyphen when it stands like that somewhere else
    const joined = `${out.pop()?.slice(0, -1)}${hyphened.has(`${start[1]}-${rest[1]}`) ? '-' : ''}${rest[1]}${rest[2]}`;
    out.push(joined, ...(rest[3] ? [rest[3]] : []));
  }
  return out;
}
