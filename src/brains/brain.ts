import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { canonical } from '../context/paths';
import { outOfReach, serverOf } from '../context/share';
import { toLf } from '../edits/text';
import { parseSkill } from '../skills/skills';
import { countWords, WordSearch } from './search';

/**
 * A second brain: a folder with the user's own notes on one topic (ARCHITECTURE.md, section 14.2).
 *
 *   BRAIN.md        its name, what it holds in one sentence, and the rules for its pages
 *   inbox/, raw/    what is new, and the sources
 *   wiki/           a page for each topic, index.md with a line for each page, and log.md
 *
 * This file reads them. What a model gets of them is decided in gate.ts, and only connect.ts writes in there.
 */

export const HEAD_FILE = 'BRAIN.md';
export const WIKI = 'wiki';
export const INDEX = 'index.md';
export const LOG = 'log.md';

/** What BRAIN.md says. */
export interface BrainHead {
  /** as paths name it: brains/<name>/… */
  name: string;
  description: string;
  /** notes with one of these tags are local: they stay in the user's network. In small letters */
  localOnly: string[];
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
const BATCH = 64;
/** In place of a tag in local-only: every note counts as local. */
const EVERY = '*';

const NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u;
/** It is a part of paths, so it has no spaces and no slashes. */
export const isBrainName = (name: string): boolean => NAME.test(name);
/** The name of a folder as the name of a brain: "Second Brain" becomes "Second-Brain". */
export const brainNameFrom = (dir: string): string =>
  path.basename(dir).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-_]+/, '').slice(0, 40).replace(/-+$/, '') || 'brain';

export const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The lines between the first two "---", and the text behind them. */
function splitHead(text: string): { head: string; body: string } {
  const m = /^\uFEFF?---\n((?:(?!---[ \t]*(?:\n|$)).*\n)*)---[ \t]*(?:\n|$)/.exec(text);
  return m ? { head: m[1], body: text.slice(m[0].length) } : { head: '', body: text };
}

/**
 * The tags behind a key, in small letters, in any form YAML has for a list: [a, b], "a, b", or "- a" on lines of
 * their own. One too many does no harm, but one that is missed could let a note out of the user's network.
 */
const tagsBehind = (key: string, text: string): string[] =>
  [...text.matchAll(new RegExp(`^${key}:(.*(?:\\n(?!---|[\\w-]+:).*)*)`, 'gim'))].flatMap(([, value]) =>
    value
      .replace(/\n[ \t]*#[ \t].*/g, '') // comments
      .toLowerCase()
      .split(/[\s,[\]"'#]+/)
      .filter((tag) => tag && tag !== '-'),
  );

/** The tags of a note: those in its frontmatter, also when that isn't closed, and each #tag in its text. */
const tagsIn = (text: string): string[] => [
  ...tagsBehind('tags?', splitHead(text).head || text.slice(0, 2000)),
  ...[...text.matchAll(/(?<![\p{L}\p{N}_/&#])#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1].toLowerCase()),
];

/** [[Page]], [[folder/Page#part|text]], [text](folder/page.md) and [text](<my page.md>) */
const LINK = /\[\[([^\]|#\\]+)([^\]]*)\]\]|\[([^\]]*)\]\((?:<([^>]+)>[^)]*|((?:[^()]|\([^()]*\))+))\)/;
const LINKS = new RegExp(LINK, 'g');

/** Where the links of a line lead. Web addresses are left out. */
function linksIn(line: string): string[] {
  return [...line.matchAll(LINKS)]
    .map((m) => (m[1] ?? m[4] ?? m[5].replace(/\s+"[^"]*"$/, '')).replace(/#.*$/, '').trim())
    .filter((target) => target && !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

/** A page's line in the index is a list item or a table row. Other text can name a page too. */
const isEntry = (line: string): boolean => /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/.test(line);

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
  ) {
    this.name = head.name;
    this.description = head.description;
    this.localOnly = head.localOnly;
    this.pages = notes.map(({ rel, title, month, tags, words }) => ({
      path: `brains/${head.name}/${WIKI}/${rel}`,
      file: path.join(dir, WIKI, ...rel.split('/')),
      rel,
      title,
      summary: '',
      listed: false,
      month,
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
    this.localAt = this.localLines(index ?? []);
    for (const [i, line] of (index ?? []).entries()) {
      const page = isEntry(line) ? this.pageOf(linksIn(line)[0] ?? '') : undefined;
      if (!page || page.listed) continue;
      page.listed = true;
      // a line that names a local note next to an open page says something about both
      if (page.local || !this.localAt[i]) page.summary = summaryIn(line);
    }
    // what stands in the title, the file's name and the index counts more than the text
    for (const page of this.pages) {
      const name = path.posix.basename(page.rel).replace(/\.md$/i, '');
      page.words = countWords([page.title, page.title.toLowerCase().includes(name.toLowerCase()) ? '' : name, page.summary].join(' '), 3, page.words);
    }
  }

  private hasLocalTag(tags: readonly string[]): boolean {
    return this.localOnly.some((want) => want === EVERY || tags.some((t) => t === want || t.startsWith(`${want}/`)));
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
    let target = link;
    try {
      target = decodeURIComponent(link);
    } catch {
      // the name has a % of its own
    }
    const rel = target.replaceAll('\\', '/').replace(/^(?:\.{0,2}\/)+/, '').replace(/^wiki\//i, '').replace(/\.md$/i, '').toLowerCase();
    return this.byPath.get(rel) ?? this.byName.get(path.posix.basename(rel));
  }

  /** The topics: the level 2 headings of the index with a page below them. Those that only local notes have, too, or not. */
  topics(local: boolean): string[] {
    const topics: string[] = [];
    let heading = '';
    for (const [i, line] of (this.index ?? []).entries()) {
      if (!local && this.localAt[i]) continue;
      if (/^##?\s/.test(line)) heading = /^##\s+(.+?)[\s#]*$/.exec(line)?.[1] ?? '';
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

const readText = (file: string): Promise<string | undefined> => readFile(file, 'utf8').then(toLf, () => undefined);

async function readNote(root: string, { rel, stamp, changed }: NoteFile): Promise<Note> {
  const name = path.posix.basename(rel).replace(/\.md$/i, '');
  const month = `${changed.getFullYear()}-${String(changed.getMonth() + 1).padStart(2, '0')}`;
  const text = await readText(path.join(root, rel));
  if (text === undefined) return { rel, stamp: '', title: name, month, words: new Map() };
  const { head, body } = splitHead(text);
  const title = /^title:[ \t]*(.*\S)/m.exec(head)?.[1].replace(/^(["'])(.*)\1$/, '$2') ?? /^#[ \t]+(.+?)[ \t#]*$/m.exec(body)?.[1] ?? name;
  return {
    rel,
    stamp,
    title: cut(oneLine(title), MAX_TITLE),
    month: /^updated:[ \t]*["']?(\d{4}-\d{2})/m.exec(head)?.[1] ?? month,
    tags: tagsIn(text),
    words: countWords(text.slice(0, MAX_COUNTED)),
  };
}

/** Without its BRAIN.md nobody knows which notes of a brain are local, so all of them are. */
const headless = (dir: string): BrainHead => ({ name: brainNameFrom(dir), description: '', localOnly: [EVERY] });

/** What BRAIN.md says, or why the folder can't be used. */
export async function readHead(dir: string): Promise<BrainHead | { problem: string }> {
  const text = await readText(path.join(dir, HEAD_FILE));
  if (text === undefined) return { problem: (await stat(dir).catch(() => undefined))?.isDirectory() ? `it has no ${HEAD_FILE}` : "the folder isn't there" };
  const parsed = parseSkill(text);
  if ('error' in parsed) return { problem: `${HEAD_FILE}: ${parsed.error}` };
  const { name = '', description = '' } = parsed.fields;
  if (name && !isBrainName(name)) return { problem: `${HEAD_FILE}: the name "${cut(oneLine(name), 60)}" can only have letters, digits, - and _ (at most 40)` };
  const key = 'local[-_ ]?only';
  const localOnly = tagsBehind(key, text);
  // "true" looks like it covers every page, but no page has that tag, so all of them would go out
  const tag = localOnly.every((t) => !['true', 'yes', 'on', 'all', '*'].includes(t));
  if (new RegExp(`^${key}:`, 'im').test(text) && (!tag || localOnly.length === 0)) return { problem: `${HEAD_FILE}: local-only needs the name of a tag, such as private` };
  return { name: name || brainNameFrom(dir), description: oneLine(description), localOnly };
}

/** The brains that are on, with one search over all their pages. */
export interface BrainSet {
  brains: readonly Brain[];
  search: WordSearch<Page>;
  /** those that are off or can't be used: chats don't look into them, but their folder can be in the focus, and their local notes stay local */
  others: readonly Brain[];
  /** the folders that can't be used, and why. `blocked`: only because VS Code blocks their server */
  problems: { dir: string; problem: string; blocked?: boolean }[];
}

/** Reads brains, and keeps what it read until a file changes. */
export class BrainReader {
  private readonly known = new Map<string, { stamp: string; brain: Brain; notes: ReadonlyMap<string, Note> }>();
  private last: Pick<BrainSet, 'brains' | 'search'> = { brains: [], search: new WordSearch<Page>([]) };

  async read(folders: readonly string[], off: readonly string[] = []): Promise<BrainSet> {
    const brains: Brain[] = [];
    const others: Brain[] = [];
    const problems: BrainSet['problems'] = [];
    for (const dir of folders) {
      const { brain, broken, blocked } = await this.brain(dir);
      const problem = broken ?? (brains.some((b) => b.name.toLowerCase() === brain.name.toLowerCase()) ? `another brain is called ${brain.name} too` : undefined);
      if (problem) problems.push({ dir, problem, blocked });
      (problem ? others : brains).push(brain);
    }
    for (const dir of off) others.push((await this.brain(dir)).brain);
    for (const dir of this.known.keys()) if (!folders.includes(dir) && !off.includes(dir)) this.known.delete(dir);
    const { last } = this;
    if (last.brains.length !== brains.length || last.brains.some((b, i) => b !== brains[i])) this.last = { brains, search: new WordSearch(brains.flatMap((b) => b.pages)) };
    return { ...this.last, others, problems };
  }

  /** One brain, and why it can't be used. Its files are listed each time, and only those that changed are read. */
  private async brain(dir: string): Promise<{ brain: Brain; broken?: string; blocked?: boolean }> {
    const before = this.known.get(dir);
    const away = await outOfReach(dir);
    if (away) {
      // none of its files is touched, because each one could take half a minute. What is known of its tags still counts
      const broken = away === 'blocked' ? `VS Code blocks the server ${serverOf(dir)} until you allow it` : "the folder can't be reached";
      return { brain: before?.brain ?? new Brain(headless(dir), dir, dir, []), broken, blocked: away === 'blocked' };
    }
    const found = await readHead(dir);
    const broken = 'problem' in found ? found.problem : undefined;
    const head = 'problem' in found ? headless(dir) : found;
    const wiki = path.join(dir, WIKI);
    const files = (await notesIn(wiki)).sort((a, b) => (a.rel < b.rel ? -1 : 1));
    const stamp = JSON.stringify([head, files.map((f) => [f.rel, f.stamp])]);
    if (before?.stamp === stamp) return { brain: before.brain, broken };

    const index = files.find((f) => f.rel.toLowerCase() === INDEX);
    const lines = index && (await readText(path.join(wiki, index.rel)))?.split('\n');
    const pages = files.filter((f) => f !== index && f.rel.toLowerCase() !== LOG);
    const notes: Note[] = [];
    for (let i = 0; i < pages.length; i += BATCH) {
      const read = (f: NoteFile): Note | Promise<Note> => {
        const old = before?.notes.get(f.rel);
        return old?.stamp === f.stamp ? old : readNote(wiki, f);
      };
      notes.push(...(await Promise.all(pages.slice(i, i + BATCH).map(read))));
    }
    const brain = new Brain(head, dir, await canonical(dir), notes, lines);
    // what couldn't be read is tried again with the next message
    const whole = notes.every((n) => n.tags) && (!index || lines !== undefined);
    this.known.set(dir, { stamp: whole ? stamp : '', brain, notes: new Map(notes.map((n) => [n.rel, n])) });
    return { brain, broken };
  }
}
