import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { textOf } from '../context/kinds';
import { canonical } from '../context/paths';
import { outOfReach, serverOf } from '../context/share';
import { toLf } from '../edits/text';
import { cut, oneLine } from '../shared/text';
import { parseSkill } from '../skills/skills';
import { countWords, WordSearch } from './search';

/**
 * A second brain: a folder with the user's own notes on one topic (ARCHITECTURE.md, section 14.2).
 *
 *   BRAIN.md        its name, what it holds in one sentence, and the rules for its pages
 *   inbox/, raw/    what is new, and the sources
 *   wiki/           a page for each topic, and index.md with a line for each page
 *
 * This file reads them. What a model gets of them is decided in gate.ts. connect.ts creates them, and tools/learn.ts
 * adds the pages of /learn.
 */

export const HEAD_FILE = 'BRAIN.md';
export const INBOX = 'inbox';
export const WIKI = 'wiki';
export const INDEX = 'index.md';
/** What was changed, and when. AutomCode doesn't create it, but a folder that had notes before can have one, and it is no page. */
export const LOG = 'log.md';

/** What BRAIN.md says. */
export interface BrainHead {
  /** as paths name it: brains/<name>/… */
  name: string;
  description: string;
  /** notes with one of these tags are local: they stay in the user's network. In small letters */
  localOnly: string[];
  /** /learn writes its pages into the wiki, with their line in the index. Without it, they go to inbox/ */
  learn?: 'wiki';
}

export interface Page {
  /** as the model writes it: brains/homelab/wiki/backup.md */
  path: string;
  file: string;
  /** the path below wiki/, with forward slashes */
  rel: string;
  title: string;
  /** what its line in the index says; empty without one */
  summary: string;
  /** it has a line in the index */
  listed: boolean;
  /** "2026-11": when it last changed */
  month: string;
  /** in small letters; none of a page that couldn't be read */
  tags: readonly string[];
  local: boolean;
  words: ReadonlyMap<string, number>;
}

/** The most characters of a page's title, and of its line in the index, that a message gets. */
const MAX_TITLE = 100;
const MAX_SUMMARY = 160;
/** A larger file is no page, and read_file doesn't read it either. */
const MAX_BYTES = 20 * 1024 * 1024;
/** The words of a page count up to here, in characters. */
const MAX_COUNTED = 1_000_000;
/** So many files are read at once. */
export const BATCH = 64;
/** In place of a tag in local-only: every note counts as local. */
const EVERY = '*';

const NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u;
/** It is a part of paths, so it has no spaces and no slashes. */
export const isBrainName = (name: string): boolean => NAME.test(name);
/** The name of a folder as the name of a brain: "Second Brain" becomes "Second-Brain". */
export const brainNameFrom = (dir: string): string =>
  path.basename(dir).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-_]+/, '').slice(0, 40).replace(/-+$/, '') || 'brain';

/** The lines between the first two "---", and the text behind them. */
export function splitHead(text: string): { head: string; body: string } {
  const m = /^\uFEFF?---\n((?:(?!---[ \t]*(?:\n|$)).*\n)*)---[ \t]*(?:\n|$)/.exec(text);
  return m ? { head: m[1], body: text.slice(m[0].length) } : { head: '', body: text };
}

/**
 * A key at the start of a line, in any way that YAML, JSON and TOML have to write it: tags:, "tags" :, {tags: or tags =
 * Each line break begins a line, so it is no blank in front of a key: with thousands of them that would take seconds.
 */
const keyIn = (key: string): string => `^[^\\S\\r\\n\\u2028\\u2029]*(?:\\{.*?)?["']?${key}["']?[^\\S\\n]*[:=]`;

/**
 * The tags behind a key, in small letters, in any form YAML has for a list: [a, b], "a, b", or "- a" on lines of
 * their own. One too many does no harm, but one that is missed could let a note out of the user's network.
 */
const tagsBehind = (key: string, text: string): string[] =>
  [...text.matchAll(new RegExp(`${keyIn(key)}(.*(?:\\n(?!---|[\\w-]+:).*)*)`, 'gim'))].flatMap(([, value]) =>
    value
      .replace(/\n[ \t]*#[ \t].*/g, '') // comments
      .toLowerCase()
      .split(/[\s,;[\]{}"'#]+/)
      .filter((tag) => tag && tag !== '-'),
  );

/** The tags of a note: those in its frontmatter, also when that isn't closed, and each #tag in its text. */
const tagsIn = (text: string): string[] => [
  ...tagsBehind('tags?', splitHead(text).head || text.slice(0, 2000)),
  ...[...text.matchAll(/(?<![\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1].toLowerCase()),
];

/** True when one of the tags is a wanted one or stands below it: private/health is private too. */
export const hasTag = (wanted: readonly string[], tags: readonly string[]): boolean => wanted.some((want) => want === EVERY || tags.some((t) => t === want || t.startsWith(`${want}/`)));

/** What local-only can't name. "true" looks like it covers every page, but no page has that tag, so all of them would go out. */
const NO_TAG = ['true', 'yes', 'on', 'all', EVERY];

/** The tags that a user types for local-only, as "private", "#private" or "private, health". Undefined when one of them can't be a tag. */
export function tagsFrom(typed: string): string[] | undefined {
  const tags = tagsBehind('typed', `typed: ${typed}`);
  return tags.every((t) => /^[\p{L}\p{N}_/-]+$/u.test(t) && !NO_TAG.includes(t)) ? tags : undefined;
}

/** [[Page]], [[folder/Page#part|text]], [text](folder/page.md) and [text](<my page.md>) */
const LINK = /\[\[([^[\]|#\\]+)((?:[|#\\][^[\]]*)?)\]\]|\[([^[\]]*)\]\((?:<([^<>]+)>[^)]{0,300}|((?:[^()]|\([^()]*\))+))\)/;
const LINKS = new RegExp(LINK, 'g');

/** Where the links of a line lead. Web addresses are left out. */
function linksIn(line: string): string[] {
  return [...line.matchAll(LINKS)]
    .map((m) => (m[1] ?? m[4] ?? m[5].replace(/(?<!\s)\s+"[^"]*"$/, '')).replace(/#.*$/, '').trim())
    .filter((target) => target && !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

/** Where a link or a path leads below wiki/, without the ending and in small letters: "network/router". */
function placeOf(link: string): string {
  let target = link;
  try {
    target = decodeURIComponent(link);
  } catch {
    // the name has a % of its own
  }
  return target.replaceAll('\\', '/').replace(/^(?:\.{0,2}\/)+/, '').replace(/^wiki\//i, '').replace(/\.md$/i, '').toLowerCase();
}

/** A page's line in the index is a list item or a table row. Other text can name a page too. */
const isEntry = (line: string): boolean => /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/.test(line);
/** The link of such a line that says which page it is about. */
export const entryLink = (line: string): string | undefined => (isEntry(line) ? linksIn(line).at(0) : undefined);

/**
 * The new text of an index, where the line for a page never stands behind a line that was there before. Small models forget
 * the line break between the two, or write it as the two characters \n, and then the new page has no line of its own.
 */
export function withBreaks(after: string, before: string): string {
  const old = before.split('\n').filter((l) => l.trim());
  const known = new Set(old);
  const apart = (line: string): string => {
    if (known.has(line)) return line;
    for (const start of old) {
      // after a space it can be meant as a part of the line
      const added = line.startsWith(start) && /^(?:(?:\s*\\n)+|(?=\S))(.+)/.exec(line.slice(start.length))?.[1];
      if (added && entryLink(added)) return `${start}\n${added}`;
    }
    return line;
  };
  return after.split('\n').map(apart).join('\n');
}

/** How deep a line of the index stands: by its indent, and a heading above everything else, by its level. */
function depthOf(line: string): number {
  const level = /^(#{1,6})\s/.exec(line)?.[1].length;
  return level ? level - 7 : line.replaceAll('\t', '    ').search(/\S/);
}

/** What a page's line in the index says about it: without the link, and without the marks of a list or a table. */
function summaryIn(line: string): string {
  const shown = (_: string, page?: string, rest?: string, text?: string): string => (page ? (/\|(.+)$/.exec(rest ?? '')?.[1] ?? page) : (text ?? ''));
  const text = line.replace(LINK, '').replace(LINKS, shown).replaceAll('**', '');
  const cells = /^\s*\|/.test(line) ? text.split(/(?<!\\)\|/) : [text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')];
  // behind the link stands a dash or a colon
  const said = cells.map((c) => c.replace(/^[^\p{L}\p{N}(]+/u, '').trim()).filter(Boolean);
  return cut(oneLine(said.join(' · ')), MAX_SUMMARY);
}

/** One brain, as its files are now. */
export class Brain {
  readonly name: string;
  readonly description: string;
  readonly localOnly: readonly string[];
  readonly learn?: 'wiki';
  /** every page of wiki/, without index.md and log.md */
  readonly pages: readonly Page[];
  private readonly byPath = new Map<string, Page>();
  /** undefined for a name that several pages have */
  private readonly byName = new Map<string, Page | undefined>();
  /** which lines of the index are about local notes */
  private readonly localAt: readonly boolean[];

  constructor(
    head: BrainHead,
    /** the folder as the settings name it, and its real place on disk */
    readonly dir: string,
    readonly real: string,
    notes: readonly Note[],
    /** the lines of wiki/index.md; missing without one */
    readonly index?: readonly string[],
    /** its file, which can also be called Index.md: Linux tells the two apart */
    readonly indexFile = path.join(dir, WIKI, INDEX),
    /** so many notes are in its inbox */
    readonly waiting = 0,
  ) {
    this.name = head.name;
    this.description = head.description;
    this.localOnly = head.localOnly;
    this.learn = head.learn;
    this.pages = notes.map(({ rel, title, month, tags, words }) => ({
      path: `brains/${head.name}/${WIKI}/${rel}`,
      file: path.join(dir, WIKI, ...rel.split('/')),
      rel,
      title,
      summary: '',
      listed: false,
      month,
      tags: tags ?? [],
      // of a file that couldn't be read, nobody knows the tags
      local: tags ? this.hasLocalTag(tags) : head.localOnly.length > 0,
      words,
    }));
    for (const page of this.pages) {
      const rel = page.rel.replace(/\.md$/i, '').toLowerCase();
      const name = path.posix.basename(rel);
      this.byPath.set(rel, page);
      this.byName.set(name, this.byName.has(name) ? undefined : page);
    }
    const lines = index ?? [];
    this.localAt = this.localLines(lines);
    for (const [page, i] of this.entriesIn(lines)) {
      page.listed = true;
      // a line that names a local note next to an open page says something about both
      if (page.local || !this.localAt[i]) page.summary = summaryIn(lines[i]);
    }
    // what stands in the title, the file's name and the index counts more than the text
    for (const page of this.pages) {
      const name = path.posix.basename(page.rel).replace(/\.md$/i, '');
      page.words = countWords([page.title, page.title.toLowerCase().includes(name.toLowerCase()) ? '' : name, page.summary].join(' '), 3, page.words);
    }
  }

  private hasLocalTag(tags: readonly string[]): boolean {
    return hasTag(this.localOnly, tags);
  }

  /** Which line of an index is the one of a page, for each page that has one: the first that is about it. */
  entriesIn(index: readonly string[]): Map<Page, number> {
    const entries = new Map<Page, number>();
    for (const [i, line] of index.entries()) {
      const page = this.pageOf(entryLink(line) ?? '');
      if (page && !entries.has(page)) entries.set(page, i);
    }
    return entries;
  }

  /** True when an index has a line for the page at this path below wiki/, which can be newer than what was read here. */
  lists(rel: string, index: readonly string[]): boolean {
    const place = placeOf(rel);
    const name = path.posix.basename(place);
    // as in pageOf(), the name alone is enough, unless another page has it too
    const alone = !this.pages.some((p) => placeOf(p.rel) !== place && path.posix.basename(placeOf(p.rel)) === name);
    return index.some((line) => {
      const link = placeOf(entryLink(line) ?? '');
      return link === place || (alone && path.posix.basename(link) === name);
    });
  }

  /** True for the text of a note that stays in the user's network. */
  isLocal(text: string): boolean {
    return this.localOnly.length > 0 && this.hasLocalTag(tagsIn(text));
  }

  /**
   * The same for each line of the index: it names such a note, or a page that isn't there, so nobody knows its
   * tags, or it has such a tag itself. What stands below it as a part of it goes with it, as do the lines below a heading.
   */
  localLines(lines: readonly string[]): boolean[] {
    if (this.localOnly.length === 0) return lines.map(() => false);
    const all = this.hasLocalTag(tagsBehind('tags?', splitHead(lines.join('\n')).head));
    let local = false;
    let depth = 0;
    let apart = true; // the line before is empty
    return lines.map((line) => {
      const here = depthOf(line);
      if (line.trim() === '') {
        apart = true;
        return all;
      }
      // text without an indent goes on with the line before too, as Markdown reads it
      const goesOn = here > depth || (here >= 0 && !apart && !isEntry(line));
      if (!local || !goesOn) {
        local = this.hasLocalTag(tagsIn(line)) || linksIn(line).some((link) => this.pageOf(link)?.local ?? true);
        depth = here;
      }
      apart = false;
      return all || local;
    });
  }

  /** The page behind a link or a path: by its place below wiki/, else by its name, when only one page has it. */
  pageOf(link: string): Page | undefined {
    const rel = placeOf(link);
    return this.byPath.get(rel) ?? this.byName.get(path.posix.basename(rel));
  }

  /** The topics: the level 2 headings of the index with a page below them. Those that only local notes have, too, or not. */
  topics(local: boolean): string[] {
    const topics: string[] = [];
    let heading = '';
    for (const [i, line] of (this.index ?? []).entries()) {
      if (!local && this.localAt[i]) continue;
      if (/^##?\s/.test(line)) heading = /^##\s+(?!\s)(.*[^\s#])/.exec(line)?.[1] ?? '';
      else if (heading && isEntry(line) && linksIn(line).some((link) => this.pageOf(link))) {
        topics.push(oneLine(heading));
        heading = '';
      }
    }
    return topics;
  }
}

/** What a file says by itself. */
interface Note {
  rel: string;
  /** its time and size, so it is read again only after a change */
  stamp: string;
  title: string;
  month: string;
  /** missing when the file couldn't be read */
  tags?: string[];
  words: ReadonlyMap<string, number>;
}

type NoteFile = Pick<Note, 'rel' | 'stamp'> & { changed: Date };

/** Every Markdown file below a folder. Links aren't followed, and hidden folders, templates and other brains hold no pages. */
async function notesIn(root: string, rel = ''): Promise<NoteFile[]> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
  if (rel && entries.some((e) => e.name === HEAD_FILE)) return [];
  const lists = await Promise.all(
    entries.map(async (e): Promise<NoteFile[]> => {
      if (e.name.startsWith('.')) return [];
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return /^_?templates?$/i.test(e.name) ? [] : notesIn(root, at);
      if (!e.isFile() || !/\.md$/i.test(e.name)) return [];
      const st = await stat(path.join(root, at)).catch(() => undefined);
      return st && st.size <= MAX_BYTES ? [{ rel: at, stamp: `${st.mtimeMs} ${st.size}`, changed: st.mtime }] : [];
    }),
  );
  return lists.flat();
}

/** The notes in the inbox of a brain, by the names of their files. Chats don't look into them. */
export const inboxOf = async (dir: string): Promise<string[]> => (await readdir(path.join(dir, INBOX)).catch(() => [])).filter((f) => /\.md$/i.test(f));

/**
 * The text of a note in every encoding that read_file knows: Windows PowerShell's ">" writes UTF-16, and a tag that nobody sees
 * keeps nothing in the network. Undefined when nothing can be read, and then all of it stays there.
 */
export async function readNoteText(file: string): Promise<string | undefined> {
  const text = await readFile(file).then(textOf, () => undefined);
  return text === undefined ? undefined : toLf(text);
}

async function readNote(root: string, { rel, stamp, changed }: NoteFile): Promise<Note> {
  const name = path.posix.basename(rel).replace(/\.md$/i, '');
  const month = `${changed.getFullYear()}-${String(changed.getMonth() + 1).padStart(2, '0')}`;
  const text = await readNoteText(path.join(root, rel));
  if (text === undefined) return { rel, stamp: '', title: name, month, words: new Map() };
  const { head, body } = splitHead(text);
  const title = /^title:[ \t]*(.*\S)/m.exec(head)?.[1].replace(/^(["'])(.*)\1$/, '$2') ?? /^#[ \t]+(?![ \t])(.*[^\s#])/m.exec(body)?.[1] ?? name;
  return {
    rel,
    stamp,
    title: cut(oneLine(title), MAX_TITLE),
    month: /^updated:[ \t]*["']?(\d{4}-\d{2})/m.exec(head)?.[1] ?? month,
    tags: tagsIn(text),
    words: countWords(text.slice(0, MAX_COUNTED)),
  };
}

/** Why a folder can't be used. It quotes nothing from the folder, because models get it too. */
export interface Fault {
  problem: string;
  /** a new header in its BRAIN.md makes it a brain again (connect.ts) */
  repair?: boolean;
  /** its server doesn't answer, or VS Code blocks it */
  away?: 'away' | 'blocked';
}

const LOCAL_ONLY = 'local[-_ ]?only';
/** What a BRAIN.md has behind local-only, wherever that stands. */
export const localOnlyIn = (text: string): string[] => tagsBehind(LOCAL_ONLY, text);

/** What the text of a BRAIN.md says, or what is wrong with it. */
export function headOf(text: string, dir: string): BrainHead | Fault {
  const fault = (problem: string): Fault => ({ problem: `${HEAD_FILE} ${problem}`, repair: true });
  // Windows PowerShell's ">" and Out-File write UTF-16
  if (text.includes('\0')) return fault('is UTF-16 text, and it has to be UTF-8');
  const parsed = parseSkill(text);
  if ('error' in parsed) return fault("doesn't start with a header: the lines for its name and description, between two lines with ---");
  const { name = '', description = '' } = parsed.fields;
  if (name && !isBrainName(name)) return fault('has a name with other characters than letters, digits, - and _, or with more than 40');
  const localOnly = localOnlyIn(text);
  if (new RegExp(keyIn(LOCAL_ONLY), 'im').test(text) && (localOnly.length === 0 || localOnly.some((t) => NO_TAG.includes(t)))) return fault('has a local-only without the name of a tag, such as private');
  const [learn] = tagsBehind('learn', splitHead(text).head);
  return { name: name || brainNameFrom(dir), description: oneLine(description), localOnly, ...(learn?.replace(/\/$/, '') === WIKI && { learn: WIKI }) };
}

/** What BRAIN.md says, or why the folder can't be used. */
export async function readHead(dir: string): Promise<BrainHead | Fault> {
  const text = await readFile(path.join(dir, HEAD_FILE), 'utf8').then(toLf, () => undefined);
  if (text !== undefined) return headOf(text, dir);
  const isThere = (await stat(dir).catch(() => undefined))?.isDirectory() === true;
  return { problem: isThere ? `it has no ${HEAD_FILE}` : "the folder isn't there", repair: isThere };
}

/** Why nothing is read in a folder whose server doesn't answer. */
export const awayFault = (away: 'away' | 'blocked', dir: string): Fault => ({ problem: away === 'blocked' ? `VS Code blocks the server ${serverOf(dir)} until you allow it` : "the folder can't be reached", away });

/** The brains as one message finds them. */
export interface BrainSet {
  /** those that chats look into, each with a name of its own, and one search over all their pages */
  brains: readonly Brain[];
  search: WordSearch<Page>;
  /** those that are off, and with a fault those that can't be used. Their folder can be in the focus, and their local notes stay local */
  others: readonly { brain: Brain; fault?: Fault }[];
  /** the words behind an "@" in the message, in small letters. One of them can be the name of a brain */
  names: ReadonlySet<string>;
}

/** Reads brains, and keeps what it read until a file changes. */
export class BrainReader {
  private readonly known = new Map<string, { stamp: string; brain: Brain; notes: ReadonlyMap<string, Note> }>();
  private last: Pick<BrainSet, 'brains' | 'search'> = { brains: [], search: new WordSearch<Page>([]) };

  /** `names`: the words behind an "@" in the message, in small letters. A brain with such a name counts as switched on. */
  async read(folders: readonly string[], off: readonly string[] = [], names: ReadonlySet<string> = new Set()): Promise<BrainSet> {
    const brains: Brain[] = [];
    const others: { brain: Brain; fault?: Fault }[] = [];
    for (const [i, dir] of [...folders, ...off].entries()) {
      const { brain, fault } = await this.brain(dir);
      const name = brain.name.toLowerCase();
      const taken = brains.some((b) => b.name.toLowerCase() === name);
      if (i >= folders.length && (taken || !names.has(name))) others.push({ brain });
      else if (fault || taken) others.push({ brain, fault: fault ?? { problem: `another brain is called ${brain.name} too` } });
      else brains.push(brain);
    }
    for (const dir of this.known.keys()) if (!folders.includes(dir) && !off.includes(dir)) this.known.delete(dir);
    const { last } = this;
    if (last.brains.length !== brains.length || last.brains.some((b, i) => b !== brains[i])) this.last = { brains, search: new WordSearch(brains.flatMap((b) => b.pages)) };
    return { ...this.last, others, names };
  }

  /** The brains for the menu behind "@", those that are on first. Of each only BRAIN.md is read, so the menu comes at once. */
  async list(folders: readonly string[], off: readonly string[]): Promise<{ name: string; description: string }[]> {
    const entries = await Promise.all(
      [...folders, ...off].map(async (dir, i) => {
        const { head, fault } = await this.head(dir);
        return { name: head.name, description: fault ? `Can't be used: ${fault.problem}` : [i >= folders.length && 'Off', head.description].filter(Boolean).join(' · ') };
      }),
    );
    return entries.filter((e, i) => entries.findIndex((x) => x.name.toLowerCase() === e.name.toLowerCase()) === i);
  }

  /** What BRAIN.md says, and why the folder can't be used. Then the brain goes by the name that it had. */
  private async head(dir: string): Promise<{ head: BrainHead; fault?: Fault }> {
    const away = await outOfReach(dir);
    const found = away ? awayFault(away, dir) : await readHead(dir);
    if (!('problem' in found)) return { head: found };
    // nobody knows which of its notes are local, so all of them are
    return { head: { name: this.known.get(dir)?.brain.name ?? brainNameFrom(dir), description: '', localOnly: [EVERY] }, fault: found };
  }

  /** One brain, and why it can't be used. Its files are listed each time, and only those that changed are read. */
  private async brain(dir: string): Promise<{ brain: Brain; fault?: Fault }> {
    const before = this.known.get(dir);
    const { head, fault } = await this.head(dir);
    // none of its files is touched, because each one could take half a minute. What is known of its tags still counts
    if (fault?.away) return { brain: before?.brain ?? new Brain(head, dir, dir, []), fault };
    const wiki = path.join(dir, WIKI);
    const files = (await notesIn(wiki)).sort((a, b) => (a.rel < b.rel ? -1 : 1));
    const waiting = (await inboxOf(dir)).length;
    const stamp = JSON.stringify([head, waiting, files.map((f) => [f.rel, f.stamp])]);
    if (before?.stamp === stamp) return { brain: before.brain, fault };

    const index = files.find((f) => f.rel.toLowerCase() === INDEX);
    const lines = index && (await readNoteText(path.join(wiki, index.rel)))?.split('\n');
    const pages = files.filter((f) => f !== index && f.rel.toLowerCase() !== LOG);
    const notes: Note[] = [];
    for (let i = 0; i < pages.length; i += BATCH) {
      const read = (f: NoteFile): Note | Promise<Note> => {
        const old = before?.notes.get(f.rel);
        return old?.stamp === f.stamp ? old : readNote(wiki, f);
      };
      notes.push(...(await Promise.all(pages.slice(i, i + BATCH).map(read))));
    }
    const brain = new Brain(head, dir, await canonical(dir), notes, lines, index && path.join(wiki, index.rel), waiting);
    // what couldn't be read is tried again with the next message
    const whole = notes.every((n) => n.tags) && (!index || lines !== undefined);
    this.known.set(dir, { stamp: whole ? stamp : '', brain, notes: new Map(notes.map((n) => [n.rel, n])) });
    return { brain, fault };
  }
}
