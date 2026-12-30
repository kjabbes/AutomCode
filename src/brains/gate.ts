import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { startOf } from '../context/attached';
import { canonical, IS_WINDOWS, isInside } from '../context/paths';
import { listed } from '../context/place';
import { outOfReach, serverOf } from '../context/share';
import { type Entry, MAX_IGNORED, type WalkResult } from '../context/tree';
import { MASK, maskSecrets } from '../secrets/filter';
import { withoutNames } from '../shared/slash';
import { cut } from '../shared/text';
import { awayFault, BATCH, Brain, BrainSet, Fault, HEAD_FILE, INBOX, INDEX, LOG, Page, readNoteText, WIKI, withBreaks } from './brain';
import { rulesOf } from './connect';

/** A page that the chat has already, by its line in front of a message or by the first line of read_file. */
const SEEN = /^(?:- (brains\/.+?\.md) \(\d{4}-\d{2}\)|(brains\/.+?\.md) \(lines )/gm;

/** The most characters about one brain in the system prompt. */
const MAX_LINE = 600;
/** So many brains that can't be used are named in there. */
const MAX_BROKEN = 3;

/** The first words of the lines in front of a message. */
export const FOUND = "Pages of the user's brains that share words with this message.";

/** So many lines of an index are quoted to a model that would have dropped them. */
const MAX_QUOTED = 5;

/** So many characters of the rules that the user has added to a brain go with /learn. */
const MAX_RULES = 1500;

/** In place of a line that the model may not have. With this mark in it, no tool writes it back into the file. */
const LEFT_OUT = `${MASK} (this line stays in the user's network)`;

/** What a brain can have next to its folders: rules for people and programs. */
const RULE_FILES = /^(?:BRAIN|CLAUDE|AGENTS|README)\.md$/i;

/** The index of a brain that a message names. */
export interface NamedIndex {
  /** as the model writes it: brains/homelab/wiki/index.md */
  path: string;
  /** what to do with the brain */
  use: string;
  /** its lines, none when there is no index to show. Missing once it had to give way */
  text?: string;
}

const sentence = (text: string): string => text.replace(/[^.!?…]$/, '$&.');

/** Behind a page that the user sees in the chat, and a model outside doesn't get. Transcripts leave out such a line, because they go on to other chats. */
export const KEPT = ' (stays in your network)';

const HELD = '_Notes in here stay in your network: ';

/** The line at the top of a transcript or handoff that names the local notes of its chat, and an empty one. Nothing when it has none. */
export const heldLine = (notes: Iterable<string>): string[] => {
  const names = [...notes].map((n) => `\`${n}\``).join(', ');
  return names ? [`${HELD}${names}. AutomCode asks before a model outside it gets this file._`, ''] : [];
};

/** The names in that line. Whoever goes on with such a file brings these notes into the next chat. */
export const heldIn = (text: string): string[] =>
  [...(new RegExp(`^(?:[^\\n]*\\n){1,12}?${HELD}(.*)`).exec(text)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** The same for a file that a command names. Transcripts and handoffs are Markdown files. */
function heldInFile(file: string): string[] {
  const start = Buffer.alloc(65_536);
  let fd: number | undefined;
  try {
    if (!/\.md$/i.test(file) || !statSync(file).isFile()) return [];
    fd = openSync(file, 'r');
    return heldIn(start.toString('utf8', 0, readSync(fd, start)));
  } catch {
    return []; // the command can't read it either
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Files that name the notes of a brain, whatever tags those have: its log, and what Obsidian keeps, such as the notes opened last. */
const NAMES_NOTES = new RegExp(`^(?:${WIKI}/${LOG}$|\\.obsidian/)`);

/** What isn't local of a file's text: all of it, the index without some lines, or nothing. `rel`: its path in the brain, in small letters. */
function openText(brain: Brain, rel: string, text: string): string | undefined {
  if (rel !== `${WIKI}/${INDEX}`) return NAMES_NOTES.test(rel) || brain.isLocal(text) ? undefined : text;
  const lines = text.split('\n');
  const local = brain.localLines(lines);
  if (!local.includes(true)) return text;
  return local.includes(false) ? lines.map((l, i) => (local[i] ? LEFT_OUT : l)).join('\n') : undefined;
}

/**
 * The brains in one turn, and what its model gets of them. Everything that goes from a brain to a model comes
 * through here, so there is one place that says which notes stay in the user's network: those with a tag of
 * local-only in BRAIN.md, when the model's server is outside.
 */
export class BrainGate {
  private mainChars = 0;
  /** the pages whose line went with the message, in the index of a brain that it names */
  private readonly shown = new Set<string>();
  /** the pages that are new in this turn, by their path below wiki/ */
  private readonly fresh = new Map<Brain, Set<string>>();
  /** the files that went back to the model in this turn, because the page that /learn was about to save is like them */
  readonly sentBack = new Set<string>();

  constructor(
    private set: BrainSet,
    /** the model's server is outside the user's network */
    private readonly outside: boolean,
    /** the local notes the chat has, because its model is inside the network */
    private readonly given: Set<string>,
  ) {}

  get brains(): readonly Brain[] {
    return this.set.brains;
  }

  /** Every connected brain, also those that chats don't look into. */
  private get all(): Brain[] {
    return [...this.brains, ...this.set.others.map((o) => o.brain)];
  }

  /** The message names this brain, as in "@homelab". */
  private readonly isMeant = ({ name }: Brain): boolean => this.set.names.has(name.toLowerCase());

  /** The brains that the message names, as far as they can be used. */
  get mentioned(): readonly Brain[] {
    return this.brains.filter(this.isMeant);
  }

  /** The brains that a message is about: those that it names, or else all. When it names one that can't be used, no other takes its place. */
  get meant(): readonly Brain[] {
    return this.all.some(this.isMeant) ? this.mentioned : this.brains;
  }

  /** The words behind an "@" in the message, in small letters, and those of them that no brain has as its name: a slip of the pen, or ordinary text. */
  get names(): string[] {
    return [...this.set.names];
  }
  get unknown(): string[] {
    return this.names.filter((name) => !this.stateOf(name));
  }

  /** The server of a brain can go away while the model works. Then the brain can't be used for the rest of the turn, so only one step waits for it. */
  async look(): Promise<void> {
    const { brains, others } = this.set;
    const away = await Promise.all(brains.map((b) => outOfReach(b.dir)));
    const gone = brains.flatMap((brain, i) => {
      const why = away[i];
      return why ? [{ brain, fault: awayFault(why, brain.dir) }] : [];
    });
    if (gone.length === 0) return;
    this.set = { ...this.set, brains: brains.filter((_, i) => !away[i]), others: [...others, ...gone] };
    for (const { brain } of gone) this.fresh.delete(brain);
  }

  /** The file of a brain that a network path means. Only its spelling counts, so nobody asks an address that isn't one of theirs. */
  onShare(p: string): string | undefined {
    if (!IS_WINDOWS || !serverOf(p)) return undefined;
    for (const { dir, real } of this.brains) for (const root of [dir, real]) if (isInside(p, root)) return path.join(dir, path.relative(root, p));
    return undefined;
  }

  /** The index of each of them for the message. All of them together fit into the room of `chars` characters. */
  indexes(chars: number): Promise<NamedIndex[]> {
    const { mentioned } = this;
    return Promise.all(
      mentioned.map(async (brain) => {
        const { name, index, indexFile } = brain;
        const may = index && (await this.pass(indexFile, index.join('\n')));
        const text = may?.trim() ? startOf(maskSecrets(may).text, chars / mentioned.length, true) : '';
        for (const page of brain.entriesIn(text.split('\n')).keys()) this.shown.add(page.path);
        const has = text ? 'Its index above has a line for each page.' : index && may === undefined ? "Its index stays in the user's network, so you don't get it." : 'It has no index.';
        return {
          path: `brains/${name}/${WIKI}/${path.basename(indexFile)}`,
          use: `With @${name}, the user means this brain: use its notes for this message. ${has} Open the pages that can hold the answer with read_file, as brains/${name}/${WIKI}/<page>.md, before you answer. search_code with the path brains/${name} finds words in all of its pages.`,
          text,
        };
      }),
    );
  }

  /** The chat has local notes. What it finds out can come from them, so it is local too. */
  get holdsLocal(): boolean {
    return this.given.size > 0;
  }

  /** Those of them that a page of this chat can go to: a `local` one needs a tag that keeps it in the user's network. */
  takers(local = this.holdsLocal): readonly Brain[] {
    return local ? this.meant.filter((b) => b.localOnly.length > 0) : this.meant;
  }

  /** What /learn tells the model about them. */
  aboutTakers(): Promise<{ name: string; description: string; pages: string[]; rules: string }[]> {
    return Promise.all(
      this.takers().map(async (b) => {
        // a local page as an example would make the chat one that has local notes
        const pages = b.pages.filter((p) => !p.local).slice(0, 3).map((p) => (p.summary ? `${p.title}: ${p.summary}` : p.title));
        // rules are no note, so they make no chat a local one. But a server outside gets none from a BRAIN.md with the tag
        const { text, added = '' } = await rulesOf(b);
        const isOpen = !this.outside || (await this.pass(path.join(b.dir, HEAD_FILE), text)) !== undefined;
        return { name: b.name, description: b.description, pages, rules: isOpen ? cut(added, MAX_RULES) : '' };
      }),
    );
  }

  /** The pages of a brain that the model may know of. */
  pagesOf(brain: Brain): Page[] {
    return brain.pages.filter((p) => !this.outside || !p.local);
  }

  /** The Main Brain for the system prompt: which brains there are and what they hold, so the model finds what no search by words does. */
  main(maxChars: number): string | undefined {
    this.mainChars = maxChars;
    return this.mainFor(this.outside);
  }

  /** A system prompt with the Main Brain in it, as a server outside the user's network would get it. */
  asOutside(system: string): string {
    const shown = this.mainFor(this.outside);
    return shown ? system.replace(shown, () => this.mainFor(true) ?? '') : system;
  }

  /** Why a brain can't be used, for the user. Undefined when it can, and when it is only off. */
  faultOf(name: string): Fault | undefined {
    const same = (b: Brain): boolean => b.name.toLowerCase() === name.toLowerCase();
    return this.brains.some(same) ? undefined : this.set.others.find((o) => o.fault && same(o.brain))?.fault;
  }

  /** The same for a model, with what the user can do. The name of a server isn't for it. */
  whyNot(name: string): string | undefined {
    const fault = this.faultOf(name);
    if (!fault) return undefined;
    const blocked = fault.away === 'blocked';
    const way = fault.repair ? 'can repair it' : blocked ? 'can allow it' : 'can find out more';
    return maskSecrets(`${blocked ? 'VS Code blocks its server' : fault.problem}. Only the user ${way}, by typing /brains into this chat${fault.repair || blocked ? ' and clicking the brain' : ''}.`).text;
  }

  /** The brains that can't be used. A model that doesn't know of them looks for their folder elsewhere, or says that all is well. */
  private unusable(): string[] {
    const names = this.set.others.filter((o) => o.fault).map((o) => o.brain.name).filter((name) => this.faultOf(name));
    return names.slice(0, MAX_BROKEN).map((name) => `- brains/${name} can't be used right now, so you can't read it: ${this.whyNot(name)} Tell the user so when they ask about their brains.`);
  }

  private mainFor(outside: boolean): string | undefined {
    const { brains, mainChars: maxChars } = this;
    const broken = this.unusable();
    if (brains.length === 0) return broken.length > 0 ? ["The user's brains: their own notes, one folder per topic.", ...broken].join('\n') : undefined;
    const each = Math.min(MAX_LINE, Math.floor(maxChars / brains.length));
    const waiting = brains.filter((b) => b.waiting > 0).map((b) => `${b.waiting} in ${b.name}`);
    const lines = brains.map((b) => {
      const topics = b.topics(!outside).join(', ');
      const about = [b.description && sentence(b.description), topics && `Topics: ${topics}.`].filter(Boolean).join(' ');
      return cut(`- brains/${b.name}${about && `: ${about}`}`, Math.max(each, b.name.length + 12));
    });
    return maskSecrets(
      [
        "The user's brains: their own notes, one folder per topic. You may read them at any time with read_file, search_code and list_files, without asking. Write each path as it stands here.",
        ...lines,
        ...broken,
        'When a question can be about one of these topics, look there before you answer: brains/<name>/wiki/index.md has one line for each page.',
        ...(waiting.length > 0 ? [`New notes, also those from /learn, wait in the ${INBOX} of a brain until the user moves them to ${WIKI}/: ${listed(waiting)}. You can't open them there. So when you don't find something, say that it can still be in the ${INBOX}.`] : []),
        ...(outside && brains.some((b) => b.localOnly.length > 0) ? ["Some of these notes stay in the user's network, so you don't get them."] : []),
      ].join('\n'),
    ).text;
  }

  /**
   * The pages that share words with a message: the lines to put in front of it, and what the user sees of them.
   * What the model has in the chat already isn't shown again. When the message names brains, only their pages count,
   * and that leaves those that their index has no line for, or that didn't fit in.
   */
  lookUp(message: string, before: string, chat: string): { lines?: string; text?: string; details?: string } {
    const seen = new Set([...this.shown, ...[...chat.matchAll(SEEN)].map((m) => m[1] ?? m[2])]);
    // the search also knows the pages of a brain that went away since the turn began
    const counts = ({ path: at }: Page): boolean => this.meant.some((b) => at.startsWith(`brains/${b.name}/`));
    // the name of a brain says nothing about the topic, and can stand in each of its pages
    const names = this.all.map((b) => b.name);
    const find = (may: (page: Page) => boolean) => this.set.search.find(withoutNames(message, names), withoutNames(before, names), may).filter((h) => !seen.has(h.page.path));
    const hits = find((page) => counts(page) && !(this.outside && page.local));
    const kept = this.outside ? find(counts).filter((h) => h.page.local) : [];
    if (hits.length + kept.length === 0) return {};
    for (const { page } of hits) if (page.local) this.given.add(page.path);

    const about = ({ title, summary }: Page): string => (summary ? `${sentence(title)} ${summary}` : title);
    const lines = [`${FOUND} Open one with read_file if it can hold the answer, else ignore them:`, ...hits.map(({ page }) => `- ${page.path} (${page.month}): ${about(page)}`)].join('\n');
    const n = hits.length || kept.length;
    const count = `${n} ${n === 1 ? 'page of your brains shares' : 'pages of your brains share'} words with this message`;
    const stay = `${kept.length === 1 ? 'stays' : 'stay'} in your network`;
    return {
      lines: hits.length > 0 ? maskSecrets(lines).text : undefined,
      text: kept.length === 0 ? `${count}.` : hits.length === 0 ? `${count}, and ${stay}.` : `${count}. ${kept.length} more ${stay}.`,
      details: [...hits, ...kept].map(({ page, words }) => `- \`${page.path}\`: ${words.join(', ')}${kept.some((k) => k.page === page) ? KEPT : ''}`).join('\n'),
    };
  }

  /** The brains around a file or folder, by its real place on disk, the innermost first, and its path in each, with forward slashes. */
  private async around(p: string, brains = this.brains): Promise<{ brain: Brain; rel: string }[]> {
    if (brains.length === 0) return [];
    const real = await canonical(p);
    return brains
      .filter((b) => isInside(real, b.real))
      .sort((a, b) => b.real.length - a.real.length)
      .map((brain) => ({ brain, rel: path.relative(brain.real, real).split(path.sep).join('/') }));
  }

  /** True for what may be read without a question: a brain's folder, its wiki and its rules. The sources in raw/ ask like any other file. */
  async isOpen(p: string, isFolder: boolean): Promise<boolean> {
    const found = (await this.around(p)).at(0);
    return found !== undefined && (isFolder ? /^(?:wiki(?:\/.*)?)?$/i : /^(?:BRAIN|wiki\/.*)\.md$/i).test(found.rel);
  }

  /** What stands behind the name in brains/<name>/: a brain that chats look into, one that is off, one that can't be used, or none. */
  stateOf(name: string): 'on' | 'off' | 'unusable' | undefined {
    const same = (b: Brain): boolean => b.name.toLowerCase() === name.toLowerCase();
    if (this.brains.some(same)) return 'on';
    return this.faultOf(name) ? 'unusable' : this.all.some(same) ? 'off' : undefined;
  }

  /** Why a new page can't go there: chats would never find it. The user's own folders may get one, and so may the files that other programs look for. */
  async outsideWiki(file: string): Promise<string | undefined> {
    const { brain, rel } = (await this.around(file)).at(0) ?? {};
    if (!brain || !rel || !/\.md$/i.test(rel)) return undefined;
    const [top, ...below] = rel.split('/');
    if (below.length === 0 ? RULE_FILES.test(top) : /^(?:wiki|raw|inbox)$/i.test(top) || existsSync(path.join(brain.dir, top))) return undefined;
    const wiki = `brains/${brain.name}/${WIKI}/`;
    return `Chats find the pages of this brain only in ${wiki}, so nothing was written. Write it to ${wiki}${rel} instead.`;
  }

  /** The brain whose index this file is. */
  private async indexOf(file: string): Promise<Brain | undefined> {
    const { brain, rel } = (await this.around(file)).at(0) ?? {};
    return rel?.toLowerCase() === `${WIKI}/${INDEX}` ? brain : undefined;
  }

  /** The text that a file gets: an index with each new line on a line of its own, and any other as it is. */
  async mended(file: string, before: string, after: string): Promise<string> {
    return (await this.indexOf(file)) ? withBreaks(after, before) : after;
  }

  /**
   * Why an index can't be changed like that: the line of a page would go that is still there. Small models put their new
   * line in its place, and the user would only notice it when no chat finds that page any more.
   */
  async droppedFrom(file: string, before: string, after: string): Promise<string | undefined> {
    const brain = await this.indexOf(file);
    if (!brain) return undefined;
    const lines = before.split('\n');
    const still = brain.entriesIn(after.split('\n'));
    const gone = [...brain.entriesIn(lines)].filter(([page]) => !still.has(page) && existsSync(page.file)).map(([, i]) => i);
    if (gone.length === 0) return undefined;
    const local = this.outside ? brain.localLines(lines) : [];
    const quoted = gone.filter((i) => !local[i]).slice(0, MAX_QUOTED).map((i) => `\n${lines[i]}`).join('');
    const [what, them] = gone.length === 1 ? ['the line of a page that still exists', 'it'] : [`the lines of ${gone.length} pages that still exist`, 'them'];
    return `Refused: this would take ${what} out of the index, so nothing was changed. Keep ${them}, and put a new line below ${them}${quoted ? `:${maskSecrets(quoted).text}` : '.'}`;
  }

  /**
   * What is left to do after a new page or a change of the index: the lines of the pages that are new in this turn. It is
   * said until they are there, because small models misspell the name or add it to the line of another page.
   */
  async missingLines(file: string, isNew: boolean): Promise<string | undefined> {
    const { brain, rel = '' } = (await this.around(file)).at(0) ?? {};
    const page = /^wiki\/(.+)\.md$/i.exec(rel)?.[1];
    if (!brain || !page) return undefined;
    if (`${page}.md`.toLowerCase() !== INDEX) {
      if (!isNew || `${page}.md`.toLowerCase() === LOG) return undefined;
      this.fresh.set(brain, (this.fresh.get(brain) ?? new Set()).add(page));
    }
    return this.missingIn(brain);
  }

  /** The same for all brains at the end of a turn: after a refused change, small models stop and say that they are done. */
  async leftToDo(): Promise<string | undefined> {
    await this.look();
    const left = await Promise.all([...this.fresh.keys()].map((brain) => this.missingIn(brain)));
    return left.filter(Boolean).join('\n') || undefined;
  }

  private async missingIn(brain: Brain): Promise<string | undefined> {
    const index = (await readNoteText(brain.indexFile)) ?? '';
    // a model that may not have the index can't add a line to it either
    if (this.outside && openText(brain, `${WIKI}/${INDEX}`, index) === undefined) return undefined;
    const lines = index.split('\n');
    const missing = [...(this.fresh.get(brain) ?? [])].filter((p) => !brain.lists(p, lines) && existsSync(path.join(brain.dir, WIKI, `${p}.md`)));
    if (missing.length === 0) return undefined;
    const table = lines.some((l) => /^\s*\|.*\[/.test(l));
    const like = missing.map((p) => (table ? `"| [[${p}]] | <what it holds> |"` : `"- [[${p}]]: <what it holds>"`)).join(' and ');
    return `Still missing in brains/${brain.name}/${WIKI}/${path.basename(brain.indexFile)}, on a line of its own below the heading of its topic: ${like}. Keep the lines that are there.`;
  }

  /** The pages in such a folder, with their path in it, for list_files and search_code. Undefined for any other folder. */
  async pagesIn(folder: string): Promise<{ rel: string; file: string }[] | undefined> {
    const found = (await this.isOpen(folder, true)) ? (await this.around(folder)).at(0) : undefined;
    if (!found) return undefined;
    const { brain, rel } = found;
    const index = brain.index ? [{ rel: path.basename(brain.indexFile), file: brain.indexFile }] : [];
    const start = rel ? `${rel}/` : '';
    return [...index, ...this.pagesOf(brain)]
      .map((p) => ({ rel: `${WIKI}/${p.rel}`, file: p.file }))
      .filter((p) => p.rel.startsWith(start))
      .map((p) => ({ rel: p.rel.slice(start.length), file: p.file }));
  }

  /** So many notes wait in the inbox of the brain whose own folder this is. */
  async waitingIn(folder: string): Promise<number> {
    const { brain, rel } = (await this.around(folder)).at(0) ?? {};
    return brain && rel === '' ? brain.waiting : 0;
  }

  /** The page a missing file means by its name: a link such as [[Backup plan]] doesn't say in which folder it is. The index can be called Index.md. */
  named(file: string): string | undefined {
    const brain = this.brains.find((b) => isInside(file, b.dir));
    const rel = brain ? path.relative(brain.dir, file) : '';
    return rel === path.join(WIKI, INDEX) ? brain?.indexFile : brain?.pageOf(rel)?.file;
  }

  /** The brains with local notes, also those that chats don't look into. */
  private get guarded(): readonly Brain[] {
    return this.all.filter((b) => b.localOnly.length > 0);
  }

  /**
   * What the model may have of a file's text: all of it, an index without some lines, or nothing. Whoever gives a
   * model the text of a file asks here, also for files in the focus. The tags count as they are in the text now,
   * and of a brain inside another one, those of both. A transcript or handoff counts with the notes it names at its top.
   */
  async pass(file: string, text: string): Promise<string | undefined> {
    const held = heldIn(text);
    // a server outside has them only after the user said yes to the chat
    if (this.outside && held.some((n) => !this.given.has(n))) return undefined;
    for (const n of held) this.given.add(n);
    let seen = text;
    for (const { brain, rel } of await this.around(file, this.guarded)) {
      const open = openText(brain, rel.toLowerCase(), seen);
      if (open === seen) continue;
      if (!this.outside) this.given.add(`brains/${brain.name}/${rel}`);
      else if (open === undefined) return undefined;
      else seen = open;
    }
    return seen;
  }

  /** The listing of a folder without the names of notes that stay in the user's network. After Stop, nothing else is read. */
  async visible(root: string, found: WalkResult, signal?: AbortSignal): Promise<WalkResult> {
    const { guarded } = this;
    if (guarded.length === 0) return found;
    const same = (p: string): string => (IS_WINDOWS ? p.toLowerCase() : p);
    const pages = new Map(guarded.flatMap((b) => b.pages.filter((p) => p.local).map((p) => [same(path.join(b.real, WIKI, ...p.rel.split('/'))), b.name])));
    const real = await canonical(root);
    /** The brain of a local note. Outside the wiki nobody has read the notes yet. */
    const brainOf = async ({ rel, dir }: Entry): Promise<string | undefined> => {
      const file = path.join(real, ...rel.split('/'));
      const page = pages.get(same(file));
      const near = page || dir || !/\.md$/i.test(rel) ? [] : guarded.filter((b) => isInside(file, b.real) && !isInside(file, path.join(b.real, WIKI)) && !RULE_FILES.test(path.relative(b.real, file)));
      if (near.length === 0) return page;
      const text = await readNoteText(file);
      return near.find((b) => text === undefined || b.isLocal(text))?.name;
    };
    const local = new Set<string>();
    /** Those the model may hear of. With `enough` of them, the rest isn't read, because of that only the number is said. */
    const open = async (entries: Entry[], enough = Infinity): Promise<Entry[]> => {
      const seen: Entry[] = [];
      let i = 0;
      for (; i < entries.length && seen.length < enough && !signal?.aborted; i += BATCH) {
        const some = entries.slice(i, i + BATCH);
        const names = await Promise.all(some.map(brainOf));
        for (const name of names) if (name) local.add(name);
        seen.push(...some.filter((_, j) => !names[j]));
      }
      return signal?.aborted ? [] : [...seen, ...entries.slice(i)];
    };
    const seen = { ...found, entries: await open(found.entries), ignored: await open(found.ignored, MAX_IGNORED), held: local.size > 0 || [...pages.keys()].some((p) => isInside(p, real)) };
    if (this.outside) return seen;
    for (const name of local) this.given.add(`the names of notes in brains/${name}`);
    return found;
  }

  /**
   * True when a command or script that looks at this place could print notes that the model may not have: in or around a
   * brain, and from the transcript of a chat that had some. A model inside the network may have them, and then the chat counts
   * as one that has. `real`: the real path of the place, if there is one.
   */
  guards(place: string, real?: string): boolean {
    // a pattern can match everything in the folder around it
    const p = real ?? place.replace(/(?<![^\\/])[^\\/]*[*?[\]].*$/s, '');
    const near = this.guarded.filter((b) => [b.real, b.dir].some((dir) => isInside(p, dir) || isInside(dir, p)));
    const held = real === undefined ? [] : heldInFile(real);
    if (this.outside) return near.length > 0 || held.some((n) => !this.given.has(n));
    for (const n of [...near.map(({ name }) => `what a command printed in or around brains/${name}`), ...held]) this.given.add(n);
    return false;
  }
}
