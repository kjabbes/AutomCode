/**
 * The project notes in AUTOMCODE.md or AGENTS.md (ARCHITECTURE.md, section 14): how /remember finds the older ones, asks the
 * model which of them a new note corrects, and changes the file. The model only says which notes, so
 * nothing it writes gets into the file.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { NoteFlag } from '../shared/protocol';
import { oneLine } from '../shared/text';
import { SKIPPED_FOLDERS } from './tree';

export const NOTES_FILE = 'AUTOMCODE.md';
/** The first of these that a folder has counts. AGENTS.md is the one that other coding agents read too. */
export const NOTES_FILES: readonly string[] = [NOTES_FILE, 'AGENTS.md'];
/** The model gets this many lines of the file. */
export const NOTES_LINES = 200;
/** Where the notes of /remember stand. */
const SECTION = 'Remembered';

/** One thing the file says: a list item or a paragraph. */
export interface Note {
  /** on one line, without the list marker */
  text: string;
  /** what it stands below, which can turn its meaning around: "Never do this" */
  under: string;
  /** its first line and the one behind its last, from 0 */
  from: number;
  to: number;
  /** what stands in front of the text: "- " or "  2. ", and nothing for a paragraph */
  lead: string;
}

export interface FlaggedNote {
  note: Note;
  why: NoteFlag;
}

interface Heading {
  line: number;
  level: number;
  text: string;
}

const HEADING = /^ {0,3}(#{1,6})\s+(?!\s)(.*?)(?:(?<!\s)\s+(?:#+\s*)?)?$/;
const ITEM = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)(\S.*)$/;
/** A rule, a table, a quote, HTML or the address of a link: no note, and nothing that goes on with one. */
const OTHER = /^\s*(?:(?:[-*_]\s*){3,}$|=+\s*$|[|><]|\[[^\]]+\]:\s)/;

/** The line that ends a block that begins here: code, a comment, or the front matter. */
function blockEnd(lines: readonly string[], i: number): RegExp | undefined {
  const fence = /^\s*(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(lines[i]);
  const mark = fence?.[1] ?? fence?.[2];
  if (mark) return new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`);
  if (/^\s*<!--(?!.*-->)/.test(lines[i])) return /-->/;
  return i === 0 && lines[0].trim() === '---' && lines.slice(1).some((l) => l.trim() === '---') ? /^---\s*$/ : undefined;
}

function parse(lines: readonly string[]): { notes: Note[]; headings: Heading[] } {
  const headings: Heading[] = [];
  const notes: Note[] = [];
  /** notes with something below them: they say what that is about, and stay out of the comparison */
  const above = new Set<Note>();
  let open: Heading[] = [];
  let items: { indent: number; note: Note }[] = [];
  /** the note that the next line may go on with */
  let last: Note | undefined;
  let end: RegExp | undefined;

  const enter = (h: Heading): void => {
    headings.push(h);
    open = [...open.filter((x) => x.level < h.level), h];
    items = [];
    last = undefined;
  };
  for (const [i, line] of lines.entries()) {
    if (end) {
      if (end.test(line)) end = undefined;
      continue;
    }
    const indent = line.search(/\S/);
    if (indent < 0) {
      last = undefined;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      enter({ line: i, level: heading[1].length, text: heading[2] });
      continue;
    }
    // a line of === or --- makes the paragraph above it a heading
    if (last && !last.lead && /^ {0,3}(?:=+|-+)\s*$/.test(line)) {
      notes.pop();
      enter({ line: i, level: line.includes('=') ? 1 : 2, text: last.text });
      continue;
    }
    end = blockEnd(lines, i);
    const other = end !== undefined || OTHER.test(line);
    const item = other ? undefined : ITEM.exec(line);
    if (last && !item && !other) {
      last.text += ` ${line.trim()}`;
      last.to = i + 1;
      continue;
    }
    last = undefined;
    items = items.filter((x) => x.indent < indent && (item || x.indent >= 0));
    // "Never do this:" right above a list is its heading
    const before = notes.at(-1);
    if (item && items.length === 0 && before && !before.lead && before.text.endsWith(':') && lines.slice(before.to, i).every((l) => !l.trim())) {
      items.push({ indent: -1, note: before });
    }
    const parent = items.at(-1);
    if (parent) above.add(parent.note);
    // text below an item belongs to it, and an indented block is code
    if (other || (!item && (parent || indent > 3))) continue;
    // the title says nothing about a note, and neither does the section of /remember
    const under = [...open.filter((h) => !(h === headings[0] && h.level === 1) && !isSection(h)).map((h) => h.text), ...items.map((x) => x.note.text)];
    last = { text: (item?.[2] ?? line).trim(), under: under.map((s) => s.replace(/:$/, '')).join(': '), from: i, to: i + 1, lead: item?.[1] ?? '' };
    notes.push(last);
    if (item) items.push({ indent, note: last });
  }
  return { notes: notes.filter((n) => !above.has(n) && !n.text.endsWith(':')), headings };
}

const isSection = (h: Heading): boolean => h.text.toLowerCase() === SECTION.toLowerCase();

/** The notes of a file. Headings, code, tables, quotes and items with others below them are none. */
export const notesIn = (text: string): Note[] => parse(text.split('\n')).notes;

/** A note with what it stands below: "Never do this: commit to main". */
export const wholeNote = (n: Note): string => (n.under ? `${n.under}: ${n.text}` : n.text);

/** The same words, whatever the case, the quotes and the full stop at the end. */
export function sameNote(a: string, b: string): boolean {
  const bare = (s: string): string => oneLine(s.toLowerCase().replace(/\*\*|[`"“”]/g, '').replace(/(?<![\s.!])[\s.!]+$/, ''));
  return bare(a) === bare(b);
}

/** What was typed behind /remember, as notes of one line: each item of a list, or else the whole text as one. */
export function notesFrom(typed: string): string[] {
  const lines = typed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const number = /^\d{1,3}[.)](?:\s+|$)/;
  // "1. April is the deadline" is no list
  const marker = lines.filter((l) => number.test(l)).length > 1 ? number : /^[-*+](?:\s+|$)/;
  const isList = marker.test(lines[0] ?? '');
  const notes: string[] = [];
  for (const line of lines) {
    if (notes.length === 0 || (isList && marker.test(line))) notes.push(line.replace(marker, ''));
    else notes[notes.length - 1] += ` ${line}`;
  }
  return notes.map(oneLine).filter(Boolean);
}

/**
 * The comparison, tried with a 4B model. Without the topic, it doesn't see that "Use tabs" is about
 * "Two spaces"; without FINE and the examples, it flags notes that only got a detail more. It copies an
 * example when the new note is about the same thing, so the examples are about things that no software
 * project has, and each old note is repeated, which flaggedIn() checks.
 */
export const COMPARE_SYSTEM = [
  'You keep the notes of a software project up to date. The user adds a new note, and some old notes may no longer be right because of it.',
  'First write the topic of the new note in a few words. Then list the old notes about this topic, also when they use other words. Repeat the line of each one and add " = " and one word:',
  'FINE: both notes can be followed at the same time, for example because the new note only adds a detail.',
  'OUTDATED: the new note names another value, tool, place or version for the same thing, so the old note is wrong now.',
  'REVERSED: the new note forbids what the old note asks for, or allows what it forbids.',
  'SAME: the old note already says what the new note says.',
  'Leave out old notes about something else. If no old note is about the topic, write NONE.',
  '',
  'Example. Old notes:',
  '1. Print labels on paper size A6',
  '2. The robot arm is in hall 3',
  '3. Labels show a barcode',
  '4. Never print labels at night',
  '5. Move the robot arm with `arm home` before cleaning',
  'New note "The robot arm is in hall 7":',
  'Topic: place of the robot arm',
  '2. The robot arm is in hall 3 = OUTDATED',
  'New note "Barcodes are 20 mm wide":',
  'Topic: barcodes',
  '3. Labels show a barcode = FINE',
  'New note "Use A5 sheets":',
  'Topic: paper size',
  '1. Print labels on paper size A6 = OUTDATED',
  'New note "Labels may be printed at any time":',
  'Topic: when labels are printed',
  '4. Never print labels at night = REVERSED',
  'New note "Every label needs a barcode":',
  'Topic: barcodes',
  '3. Labels show a barcode = SAME',
  'New note "The canteen opens at noon":',
  'Topic: opening hours of the canteen',
  'NONE',
].join('\n');

/** The question to the model, with as many of the older notes as fit into `maxChars`. */
export function comparison(old: readonly Note[], fresh: string, maxChars: number): { text: string; asked: number } {
  const lines: string[] = [];
  let room = maxChars - fresh.length;
  for (const n of old) {
    const line = `${lines.length + 1}. ${wholeNote(n)}`;
    room -= line.length + 1;
    if (room < 0) break;
    lines.push(line);
  }
  return { text: `Old notes:\n${lines.join('\n')}\n\nNew note:\n${fresh}`, asked: lines.length };
}

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The notes the model flags, in lines such as "2. The API is in server/ = OUTDATED". A line counts only
 * when its words are those of the note with this number, because a small model mixes them up. Undefined
 * when no line counts and the answer isn't NONE. The limits in the patterns are for a model that repeats
 * one sign without end, which would take seconds to search.
 */
export function flaggedIn(reply: string, old: readonly Note[]): FlaggedNote[] | undefined {
  const flags = new Map<number, NoteFlag | 'fine'>();
  for (const line of reply.split('\n')) {
    const [, number, said = '', why = ''] = /^\D*(\d+)\b(.*)=\W{0,5}(FINE|OUTDATED|REVERSED|SAME)\b/i.exec(line) ?? [];
    const n = Number(number);
    if (!old[n - 1] || flags.has(n)) continue;
    const words = wordsOf(wholeNote(old[n - 1]));
    const quote = wordsOf(said);
    if (quote.length >= Math.min(3, words.length) && quote.every((w) => words.includes(w))) flags.set(n, why.toLowerCase() as NoteFlag | 'fine');
  }
  if (flags.size === 0 && !/^\W{0,5}NONE\b/im.test(reply)) return undefined;
  return old.flatMap((note, i) => {
    const why = flags.get(i + 1);
    return why && why !== 'fine' ? [{ note, why }] : [];
  });
}

/**
 * The file with the new note. It takes the place of the first note it replaces, and the others go. One that
 * says the opposite may stand below "Never do this", where the new note would mean the wrong thing, so
 * only one below no heading gives its place. Without a place, the note goes to the end of "Remembered".
 */
export function withNote(text: string, fresh: string, replaced: readonly FlaggedNote[]): string {
  const lines = text.trim() ? text.split('\n') : ['# Project notes'];
  const place = replaced.find((f) => f.why !== 'reversed' || !f.note.under)?.note;
  // from the last to the first, so the line numbers of the others stay right
  for (const { note } of [...replaced].sort((a, b) => b.note.from - a.note.from)) {
    const blank = (i: number): boolean => !lines[i]?.trim();
    if (note === place) lines.splice(note.from, note.to - note.from, note.lead + fresh);
    // of the blank lines around it, one side is enough
    else lines.splice(note.from, note.to - note.from + (blank(note.from - 1) && blank(note.to) ? 1 : 0));
  }
  if (!place) append(lines, fresh);
  return lines.join('\n');
}

/** Adds the note to the section of /remember, which comes last in the file when it isn't there yet. */
function append(lines: string[], fresh: string): void {
  const { headings } = parse(lines);
  const i = headings.findIndex(isSection);
  let end = i < 0 ? lines.length : (headings[i + 1]?.line ?? lines.length);
  while (end > 0 && !lines[end - 1].trim()) end--;
  let start = end;
  while (i >= 0 && start > headings[i].line + 1 && lines[start - 1].trim()) start--;
  // a list goes on with its own marker
  const marker = start < end ? /^[-*+] +/.exec(lines[start])?.[0] : undefined;
  const added = i < 0 ? ['', `## ${SECTION}`, '', `- ${fresh}`] : marker ? [marker + fresh] : ['', `- ${fresh}`];
  lines.splice(end, 0, ...added);
  if (end + added.length === lines.length) lines.push(''); // the file ends with a line break
}

/** A relative path: src/old/ or src/app.ts, but not the end of an address or of an absolute path. */
const PATH = /(?<![\p{L}\p{N}_.@+\\/-])[\p{L}\p{N}_.@+-]+(?:[\\/][\p{L}\p{N}_.@+-]+)+[\\/]?/gu;

/**
 * Notes that name a file or folder that isn't there, by plain code: an old note about something that was
 * moved or deleted. It has to end like one, since src/app can be an import or two words, and its first
 * folder has to be in one of `folders`, since "and/or.md" and the path of another project aren't meant.
 * What a build makes can be missing at any time.
 */
export async function missingPaths(notes: readonly Note[], folders: readonly string[]): Promise<{ path: string; note: Note }[]> {
  const isThere = async (rel: string): Promise<boolean> => {
    for (const folder of folders) if (await stat(path.join(folder, rel)).catch(() => undefined)) return true;
    return false;
  };
  const missing = new Map<string, Note>();
  const seen = new Set<string>();
  for (const note of notes) {
    for (const [found] of note.text.matchAll(PATH)) {
      const rel = found.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\.+$/, '');
      const parts = rel.split('/').filter(Boolean);
      if (seen.has(rel) || parts.length < 2 || !/(?:\/|\.[a-z]\w{0,7})$/i.test(rel)) continue;
      seen.add(rel);
      if (parts.some((p) => p === '..' || SKIPPED_FOLDERS.has(p))) continue;
      if ((await isThere(parts[0])) && !(await isThere(rel))) missing.set(rel, note);
    }
  }
  return [...missing].map(([rel, note]) => ({ path: rel, note }));
}
