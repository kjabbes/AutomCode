import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Shot } from '../documents/scan';
import { type DocumentText, pagesNamed, partOf, UNREAD } from '../documents/text';
import { makeFolder, projectFolder } from '../home';
import { writeAtomic } from '../transcript/writer';
import { cleanName } from './attached';

// Pages of a PDF that are pictures, as in a scan (ARCHITECTURE.md, section 14.6). A model that sees writes each of them down
// once. The text stays with the project, in AutomCode's own folder, so every later chat can read and search it.

// ---------- what a model writes ----------

/** For one picture of a page. It names no language and no kind of document, and it is the same for every model. */
export const WRITE_DOWN = {
  system: 'You write down scanned pages as plain text, so that they can be read and searched.',
  user: [
    'Write down this page.',
    "- Copy every word, number and sign exactly as it is, also mistakes. Don't translate, shorten, correct or explain anything.",
    '- Follow the order in which a person reads it. Columns come one after the other.',
    '- A table: one line for each row, with " | " between the cells.',
    '- [x] for a ticked box, [ ] for an empty one.',
    '- A picture, chart, stamp or signature: name it in square brackets, with the text in it.',
    "- [?] in place of what you can't read. Never guess.",
    '- The framed number below the page is a check number. Write it as the last line.',
  ].join('\n'),
};

/** No page has more text than that. */
const MAX_PAGE_CHARS = 30_000;

/** Whether a model repeats itself without an end, as some do in a table. */
export function isStuck(text: string): boolean {
  if (text.length > MAX_PAGE_CHARS) return true;
  const end = text.slice(-60);
  const before = text.lastIndexOf(end, text.length - end.length - 1);
  if (before < 0) return false;
  const period = text.length - end.length - before;
  // two copies of a slip on one page are no loop
  const part = text.slice(-Math.max(2000, period * 3));
  return part.length >= Math.max(2000, period * 3) && part.slice(period) === part.slice(0, -period);
}

/** What some models write around the check number: "[Stamp: 12457]", or "The check number is 12457." */
const ABOUT_NUMBER = /\b(?:the|check|framed|number|stamp|box|is)\b/gi;

/** The text in front of the check number. Without that number a model hasn't seen the picture, or not all of it. */
export function beforeNumber(answer: string, number: string): string | undefined {
  const written = `(?<!\\d)${[...number].join('\\s?')}(?!\\d)`;
  const lines = answer.trim().replace(/^```.*\n/, '').split('\n'); // some put a page into a code block
  let seen = false;
  for (let line = lines.pop(); line !== undefined; line = lines.pop()) {
    const rest = line.replace(new RegExp(written), '');
    const bare = !/[\p{L}\p{N}]/u.test(rest.replace(ABOUT_NUMBER, ''));
    // it can also stand behind the last words of the page
    const words: string = bare || seen ? line : line.replace(new RegExp(`${written}\\W*$`), '');
    seen ||= (bare ? rest : words) !== line;
    if (bare) continue;
    lines.push(words);
    break;
  }
  return seen ? lines.join('\n').trim() : undefined;
}

/** Letters and digits only. What a picture shows, each reading says in other words. */
const plain = (text: string): string => text.replace(/\[[^\]\n]*\]/g, '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Groups of five, and not words, because not every language has spaces between them. */
const groupsOf = (text: string): Set<string> => new Set(Array.from({ length: Math.max(0, text.length - 4) }, (_, i) => text.slice(i, i + 5)));

/**
 * Whether two readings of the same page, or of a part of it, are about the same text. Where a model can't read a page, it can
 * make one up, and the next time another one. `part` can hold less.
 */
export function agree(part: string, whole: string): boolean {
  const [some, all] = [plain(part), plain(whole)];
  // hardly any text in one: then there can't be much in the other
  if (some.length < 20) return all.length < 100;
  const groups = [...groupsOf(some)];
  const known = groupsOf(all);
  return groups.filter((g) => known.has(g)).length >= groups.length * 0.3;
}

/** `broken`: there is no picture of the page. `unseen`: none came back with its number. `unsure`: two readings of the page say different things. */
export type PageRead = { text: string } | { why: 'broken' | 'unseen' | 'unsure' };

/**
 * Has a model write down a page, and checks it without knowing the model: each picture has a number below it that only
 * somebody knows who sees it, and the text has to come out a second time. `shots` gives the pictures: a small part of the page
 * and all of it, or its two halves, which show small print larger. None at all: there is nothing on the page.
 */
export async function readPage(shots: (halves: boolean) => Promise<readonly Shot[] | undefined>, ask: (shot: Shot) => Promise<string>): Promise<PageRead> {
  const read = async (shot: Shot): Promise<string | undefined> => beforeNumber(await ask(shot), shot.number);
  const first = await shots(false);
  if (!first) return { why: 'broken' };
  if (first.length === 0) return { text: '' };
  const readings: string[] = [];
  let whole: string | undefined;
  for (const shot of first) {
    whole = await read(shot);
    if (whole !== undefined) readings.push(whole);
  }
  if (readings.length === 0) return { why: 'unseen' };
  if (whole !== undefined && readings.length > 1 && agree(readings[0], whole)) return { text: whole };
  const halves: string[] = [];
  for (const shot of (await shots(true)) ?? []) {
    const half = await read(shot);
    if (half === undefined) return { why: 'unsure' };
    halves.push(half);
  }
  const text = halves.join('\n');
  // the small part is the easiest to read, so it decides, not a page that a model makes up twice
  return halves.length > 0 && agree(readings[0], text) ? { text } : { why: 'unsure' };
}

// ---------- the files on disk ----------

/** Where a project keeps the text of its scans, in one file for each document. */
export const scansFolder = (home: string, project: string | undefined): string => path.join(projectFolder(home, project), 'scans');

/** What is written down of a document, by page, and the file it is in. */
export interface Written {
  file?: string;
  pages: ReadonlyMap<number, string>;
}

/** The text of a document in the first of these folders that has it. The name of the file ends with `id`, so it is found under every name. */
export async function writtenOf(dirs: readonly string[], id: string): Promise<Written> {
  for (const dir of dirs) {
    const name = (await readdir(dir).catch(() => [])).find((n) => n.endsWith(`-${id}.txt`));
    if (!name) continue;
    const file = path.join(dir, name);
    const pages = new Map<number, string[]>();
    let page: string[] = []; // what is above the first page is for the user
    for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
      const mark = /^\[Page (\d+)\]$/.exec(line);
      if (mark) pages.set(Number(mark[1]), (page = []));
      else page.push(line);
    }
    return { file, pages: new Map([...pages].map(([n, lines]) => [n, lines.join('\n').trim()])) };
  }
  return { pages: new Map() };
}

/** Adds a page to the text of a document, after each one, so that Stop loses nothing. */
export async function writePage(dirs: readonly string[], document: { name: string; id: string }, page: number, text: string): Promise<void> {
  const { file, pages } = await writtenOf(dirs, document.id);
  const all = new Map(pages).set(page, text.replace(/^\[(Page \d+)\]$/gm, '($1)')); // it would look like the start of a page
  if (!file) await makeFolder(dirs[0]);
  const head = [
    `The text of ${document.name}, as a model wrote it down from pictures of its pages.`,
    'You can correct it here: AutomCode reads this file each time. To have a page read again, delete it together with its [Page …].',
  ];
  const body = [...all].sort(([a], [b]) => a - b).flatMap(([n, t]) => ['', `[Page ${n}]`, ...(t ? [t] : [])]);
  await writeAtomic(file ?? path.join(dirs[0], `${path.parse(cleanName(document.name)).name.slice(0, 60)}-${document.id}.txt`), `${[...head, ...body].join('\n')}\n`);
}

// ---------- in the text of the document ----------

const UNREADABLE = "(This page is a picture that couldn't be read.)";
const SEVERAL_UNREAD = "(These pages are pictures that aren't read yet.)";

const escaped = (text: string): string => text.replace(/[()[\].]/g, '\\$&');
/** Several unread pages in a row, with nothing else on them. */
const RUN = new RegExp(`^\\[Page (\\d+) of (\\d+)\\]\\n${escaped(UNREAD)}(?:\\n+\\[Page (\\d+) of \\2\\]\\n${escaped(UNREAD)})+$`, 'gm');

/** The text of a document with the pages that are written down. `scans` then has the ones that aren't yet; `failed` ones couldn't be read. */
export function withPages(read: DocumentText, written: ReadonlyMap<number, string>, failed: ReadonlySet<number> = new Set()): DocumentText {
  const lines: string[] = [];
  let mark = 0;
  let n = 0;
  for (const line of read.text.split('\n')) {
    if (/^\[Page \d+ of \d+\]$/.test(line)) mark = lines.length;
    const page = line === UNREAD ? (read.scans ?? [])[n++] : undefined;
    const text = page === undefined ? undefined : written.get(page);
    if (page === undefined) lines.push(line);
    else if (text === undefined) lines.push(failed.has(page) ? UNREADABLE : UNREAD);
    else {
      if (text) lines[mark] = lines[mark].replace(/\]$/, ', read from a picture: may have mistakes]');
      if (text || mark === lines.length - 1) lines.push(text || '(no text on this page)');
    }
  }
  const text = lines.join('\n').replace(RUN, (_, first: string, total: string, last: string) => `[Pages ${first} to ${last} of ${total}]\n${SEVERAL_UNREAD}`);
  const open = (read.scans ?? []).filter((p) => !written.has(p));
  const lost = open.filter((p) => failed.has(p));
  const missing = [read.missing, lost.length > 0 && `${pagesNamed(lost)} ${lost.length === 1 ? 'is a picture' : 'are pictures'} that couldn't be read.`].filter(Boolean).join(' ');
  return { ...read, text, missing: missing || undefined, scans: open.filter((p) => !failed.has(p)) };
}

const isUnread = (line: string): boolean => line === UNREAD || line === SEVERAL_UNREAD;

/** The first page in these lines that isn't read yet. */
export function unreadIn(lines: readonly string[], from: number, to: number): number | undefined {
  const at = lines.findIndex((l, i) => i >= from && i < to && isUnread(l));
  const mark = at < 0 ? undefined : partOf(lines, at);
  return mark === undefined ? undefined : Number(/\d+/.exec(lines[mark])?.[0]);
}

/** For the model: which pages nobody has read yet, and how it gets at them, if it can. */
export function unreadNote({ scans = [], text }: DocumentText, sees: boolean, can: boolean): string | undefined {
  if (scans.length === 0) return undefined;
  const which = `${pagesNamed(scans)} ${scans.length === 1 ? "is a picture that isn't" : "are pictures that aren't"} read yet`;
  if (!sees) return `${which}, and you can't see pictures. Say so if the question is about that.`;
  if (!can) return `${which}, and won't be for this answer. Answer with what is here, and say what is missing.`;
  return `${which}: read_file with offset=${text.split('\n').findIndex(isUnread) + 1} reads on there.`;
}
