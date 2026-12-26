import { getDocument } from 'unpdf/pdfjs';
import { linesOf, type Piece, sameLine, wholeWords } from './layout';
import { count, type Reading, type Room, tidy } from './text';

// The text of a PDF, page by page. PDF.js reads the file, layout.ts puts its pieces into lines.

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>>;
type Item = Awaited<ReturnType<Page['getTextContent']>>['items'][number];
/** Turns a place in the file into one on the page, which may be shown turned, and counts from the top. */
type Matrix = readonly number[];

/** In a file with pictures, a page with fewer letters than that is most likely one: a scan, perhaps with a stamp or a page number on it. */
const HARDLY_ANY = 30;

const letters = (text: string): number => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

export async function readPdf(data: Buffer, room: Room): Promise<Reading> {
  // the entry of a picture is never packed, so it can be seen without opening the file
  const pictures = /\/Subtype\s*\/Image\b/.test(data.toString('latin1'));
  let doc;
  try {
    doc = await getDocument({ data: new Uint8Array(data), verbosity: 0, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false }).promise;
  } catch (e) {
    return { why: (e as Error).name === 'PasswordException' ? 'It has a password.' : 'It is damaged.' };
  }
  const total = doc.numPages;
  if (total < 1) return { why: 'It is damaged.' };
  const lines: string[] = [];
  const empty: number[] = [];
  let found = 0;
  let read = 0;
  do {
    // a page of the file can be damaged. If something goes wrong after that, it is AutomCode's own mistake, and has to show
    const page = await doc.getPage(++read).catch(() => undefined);
    const content = await page?.getTextContent().catch(() => undefined);
    const notes = await page?.getAnnotations().catch(() => undefined);
    const text = page && content && linesOfPage(content.items, (notes ?? []) as Annotation[], page.getViewport({ scale: 1 }).transform as Matrix);
    page?.cleanup();
    const here = letters(text?.join('') ?? '');
    if (here < (pictures ? HARDLY_ANY : 1)) empty.push(read);
    found += here;
    room.add(lines, `[Page ${read} of ${total}]`, ...(text?.length ? text : [text ? '(no text on this page)' : "(this page can't be read)"]), '');
  } while (read < total && !room.full);
  if (found === 0) return { why: pictures ? `It has no text, only pictures: it is most likely a scan (${count(total, 'page')}).` : `No text can be read in it (${count(total, 'page')}).` };
  const missing = [
    empty.length > 0 && `${empty.length === 1 ? `Page ${empty[0]} has` : `Pages ${ranges(empty)} have`} hardly any text${pictures ? ' and may be pictures, as in a scan' : ''}.`,
    read < total && `Only the first ${read} of ${count(total, 'page')} are here: the document is too long.`,
  ].filter(Boolean);
  return { text: tidy(wholeWords(lines)).join('\n'), size: count(total, 'page'), ...(missing.length > 0 ? { missing: missing.join(' ') } : {}) };
}

/** "2, 5 to 9 and 12" */
function ranges(numbers: readonly number[]): string {
  const parts: number[][] = [];
  for (const n of numbers) {
    const last = parts.at(-1);
    if (last && n === last[last.length - 1] + 1) last.push(n);
    else parts.push([n]);
  }
  const named = parts.flatMap((p) => (p.length > 2 ? [`${p[0]} to ${p[p.length - 1]}`] : p.map(String)));
  const shown = named.length > 10 ? [...named.slice(0, 10), `${named.length - 10} more`] : named;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
}

function linesOfPage(items: readonly Item[], notes: readonly Annotation[], view: Matrix): string[] {
  const ways = textWays(items, view, notes.map((n) => filledIn(n, view)));
  // the text that runs in most of the page's own direction comes first, then what is turned, such as a line at the edge
  const parts = ways.filter((w) => w.length > 0).sort((a, b) => lengthOf(b) - lengthOf(a)).map(linesOf);
  const comments = notes.flatMap(commentOf);
  return [...parts, comments].filter((p) => p.length > 0).flatMap((p, i) => (i > 0 ? ['', ...p] : p));
}

const lengthOf = (pieces: readonly Piece[]): number => pieces.reduce((n, p) => n + p.text.length, 0);

const placeOf = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];

/** In a damaged file, a text can be nowhere. */
const known = (n: number): number => (Number.isFinite(n) ? n : 0);

/**
 * The texts of a page by the direction they run in: to the right, down, upside down, and up. Each is turned, so that it
 * runs to the right. `fields`: the lines in each field of a form.
 */
export function textWays(items: readonly Item[], view: Matrix, fields: readonly Piece[][] = []): Piece[][] {
  const ways: Piece[][] = [[], [], [], []];
  const toLeft = [0, 0, 0, 0];
  const [a, b, c, d] = view;
  for (const item of items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const [ta, tb, tc, td, te, tf] = (item.transform as number[]).map(known);
    const [x, y] = placeOf(view, te, tf);
    const down = item.dir === 'ttb'; // Japanese in columns: the first one is on the right
    const way = down ? 1 : (Math.round(Math.atan2(b * ta + d * tb, a * ta + c * tb) / (Math.PI / 2)) + 4) % 4;
    const [from, line] = [[x, y], [y, -x], [-x, -y], [-y, x]][way];
    const size = Math.hypot(a * tc + c * td, b * tc + d * td) || item.height || 1;
    ways[way].push({ text: item.str, x: from, end: from + known(down ? item.height : item.width), y: line, size });
    if (item.dir === 'rtl') toLeft[way]++;
  }
  for (const lines of fields) if (lines.length > 0) ways[0].splice(placeIn(ways[0], lines[0]), 0, ...lines);
  // Arabic and Hebrew start on the right, so a page in them is mirrored
  return ways.map((way, i) => (toLeft[i] > way.length / 2 ? way.map((p) => ({ ...p, x: -p.end, end: -p.x })) : way));
}

/** Where a field belongs among the texts of the file: next to the closest one in its line, else after the closest one above it. */
function placeIn(pieces: readonly Piece[], field: Piece): number {
  let best = { away: Infinity, at: pieces.length };
  pieces.forEach((p, i) => {
    const aside = Math.max(p.x - field.end, field.x - p.end, 0);
    const away = sameLine(p, field) ? aside : p.y < field.y ? 10_000 + field.y - p.y + aside : Infinity;
    if (away < best.away) best = { away, at: away < 10_000 && p.x > field.x ? i : i + 1 };
  });
  return best.at;
}

// ---------- forms and comments ----------

/** What PDF.js says about a field or a comment, as far as it is needed here. */
interface Annotation {
  subtype: string;
  rect: number[];
  annotationFlags?: number;
  fieldType?: string;
  fieldValue?: unknown;
  checkBox?: boolean;
  radioButton?: boolean;
  buttonValue?: string;
  exportValue?: string;
  password?: boolean;
  options?: { exportValue: string; displayValue: string }[];
  defaultAppearanceData?: { fontSize?: number };
  contentsObj?: { str: string };
  titleObj?: { str: string };
}

/** Nobody sees it on the page either: the flags Hidden and NoView. */
const isHidden = ({ annotationFlags = 0 }: Annotation): boolean => (annotationFlags & (2 | 32)) !== 0;

/** The fields of a form at their place on the page, so that each value stands next to its label, and text that someone typed onto the page. */
function filledIn(note: Annotation, view: Matrix): Piece[] {
  if (isHidden(note)) return [];
  const text = note.subtype === 'Widget' ? valueOf(note) : note.subtype === 'FreeText' ? note.contentsObj?.str : undefined;
  if (!text?.trim()) return [];
  const [[x1, y1], [x2, y2]] = [placeOf(view, note.rect[0], note.rect[1]), placeOf(view, note.rect[2], note.rect[3])];
  const [x, end, top, bottom] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
  const lines = text.split(/\r\n?|\n/);
  const size = Math.min(note.defaultAppearanceData?.fontSize || 10, (bottom - top) / lines.length) || 10;
  // one line stands in the middle of its field, several start at the top
  const first = lines.length > 1 ? top + size : (top + bottom) / 2 + size / 3;
  return lines.map((line, i) => ({ text: line, x, end: Math.min(end, x + line.length * size * 0.6), y: first + i * size * 1.15, size })).filter((p) => p.text.trim());
}

function valueOf({ fieldType, fieldValue, checkBox, radioButton, buttonValue, exportValue, password, options }: Annotation): string | undefined {
  if (checkBox || radioButton) return fieldValue && fieldValue !== 'Off' && fieldValue === (radioButton ? buttonValue : (exportValue ?? fieldValue)) ? '[x]' : '[ ]';
  if (password || fieldType === 'Btn' || fieldType === 'Sig') return undefined;
  const values = (Array.isArray(fieldValue) ? fieldValue : [fieldValue]).filter((v) => typeof v === 'string');
  return values.map((v) => options?.find((o) => o.exportValue === v)?.displayValue ?? v).join(', ');
}

const NO_COMMENT = new Set(['Widget', 'FreeText', 'Link', 'Popup']);

function commentOf(note: Annotation): string[] {
  const { subtype, contentsObj, titleObj } = note;
  const text = contentsObj?.str.replace(/\s+/g, ' ').trim();
  return text && !isHidden(note) && !NO_COMMENT.has(subtype) ? [`[Comment${titleObj?.str ? ` by ${titleObj.str}` : ''}: ${text}]`] : [];
}
