import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type MessageFile, startOf } from '../context/attached';
import { canonical, IS_WINDOWS, isInside } from '../context/paths';
import { outOfReach, serverOf } from '../context/share';
import type { WalkResult } from '../context/tree';
import { toLf } from '../edits/text';
import { MASK, maskSecrets } from '../secrets/filter';
import { awayFault, Brain, BrainSet, cut, INDEX, LOG, Page, WIKI, withBreaks } from './brain';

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

/** In place of a line that the model may not have. With this mark in it, no tool writes it back into the file. */
const LEFT_OUT = `${MASK} (this line stays in the user's network)`;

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

/** What isn't local of a file's text: all of it, the index without some lines, or nothing. `rel`: its path in the brain, in small letters. */
function openText(brain: Brain, rel: string, text: string): string | undefined {
  if (rel !== `${WIKI}/${INDEX}`) return rel === `${WIKI}/${LOG}` || brain.isLocal(text) ? undefined : text;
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

  /** The names of those that the message names, as in "@homelab". */
  get mentioned(): string[] {
    return this.set.mentioned.map((b) => b.name);
  }

  /** The server of a brain can go away while the model works. Then the brain can't be used for the rest of the turn, so only one step waits for it. */
  async look(): Promise<void> {
    const { brains, others, problems } = this.set;
    const away = await Promise.all(brains.map((b) => outOfReach(b.dir)));
    const gone = brains.filter((_, i) => away[i]);
    if (gone.length === 0) return;
    this.set = { ...this.set, brains: brains.filter((b) => !gone.includes(b)), others: [...others, ...gone], problems: [...problems, ...gone.map(({ dir }) => ({ dir, ...awayFault('away', dir) }))] };
    for (const brain of gone) this.fresh.delete(brain);
  }

  /** The file of a brain that a network path means. Only its spelling counts, so nobody asks an address that isn't one of theirs. */
  onShare(p: string): string | undefined {
    if (!IS_WINDOWS || !serverOf(p)) return undefined;
    for (const { dir, real } of this.brains) for (const root of [dir, real]) if (isInside(p, root)) return path.join(dir, path.relative(root, p));
    return undefined;
  }

  /**
   * The index of each of them, with what to do with it on top. It goes with the message like an attached file, so it also gives
   * way like one when the chat gets too long. All of them together fit into the room of `chars` characters.
   */
  indexes(chars: number): Promise<MessageFile[]> {
    const { mentioned } = this.set;
    return Promise.all(
      mentioned.map(async (brain): Promise<MessageFile> => {
        const { name, dir, index } = brain;
        const file = path.join(dir, WIKI, INDEX);
        const may = index && (await this.pass(file, index.join('\n')));
        const lines = startOf(maskSecrets(may ?? '').text, chars / mentioned.length, true);
        for (const page of brain.entriesIn(lines.split('\n')).keys()) this.shown.add(page.path);
        const use = `With @${name}, the user means this brain: use its notes for this message. Open the pages that can hold the answer with read_file, as brains/${name}/${WIKI}/<page>.md, before you answer. search_code with the path brains/${name} finds words in all of its pages.`;
        const has = may?.trim() ? `Its index has a line for each page:\n\n${lines}` : index && may === undefined ? "Its index stays in the user's network, so you don't get it." : 'It has no index.';
        return { path: file, name: `brains/${name}/${WIKI}/${INDEX}`, what: 'the index of a second brain', text: `${use} ${has}`, isIndex: true };
      }),
    );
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

  /** Why a brain can't be used, and what the user can do. The name of a server isn't for a model. */
  whyNot(name: string): string | undefined {
    const dir = this.set.others.find((b) => b.name.toLowerCase() === name.toLowerCase())?.dir;
    const fault = this.set.problems.find((p) => p.dir === dir);
    if (!fault) return undefined;
    const way = fault.repair ? 'can repair it' : fault.blocked ? 'can allow it' : 'can find out more';
    return maskSecrets(`${fault.blocked ? 'VS Code blocks its server' : fault.problem}. Only the user ${way}, by typing /brains into this chat${fault.repair || fault.blocked ? ' and clicking the brain' : ''}.`).text;
  }

  /** The brains that can't be used. A model that doesn't know of them looks for their folder elsewhere, or says that all is well. */
  private unusable(): string[] {
    const names = this.set.others.map((b) => b.name).filter((name) => this.stateOf(name) === 'unusable');
    return names.slice(0, MAX_BROKEN).map((name) => `- brains/${name} can't be used right now, so you can't read it: ${this.whyNot(name)} Tell the user so when they ask about their brains.`);
  }

  private mainFor(outside: boolean): string | undefined {
    const { brains, mainChars: maxChars } = this;
    const broken = this.unusable();
    if (brains.length === 0) return broken.length > 0 ? ["The user's brains: their own notes, one folder per topic.", ...broken].join('\n') : undefined;
    const each = Math.min(MAX_LINE, Math.floor(maxChars / brains.length));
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
    const { mentioned } = this.set;
    const counts = ({ path: at }: Page): boolean => mentioned.length === 0 || mentioned.some((b) => at.startsWith(`brains/${b.name}/`));
    // the name of a brain says nothing about the topic, and can stand in each of its pages
    const topic = message.replace(/@[\p{L}\p{N}_-]+/gu, (word) => (mentioned.some((b) => `@${b.name}`.toLowerCase() === word.toLowerCase()) ? ' ' : word));
    const find = (may: (page: Page) => boolean) => this.set.search.find(topic, before, may).filter((h) => !seen.has(h.page.path));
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
    const other = this.set.others.find(same);
    return other && (this.set.problems.some((p) => p.dir === other.dir) ? 'unusable' : 'off');
  }

  /** Why a new page can't go there: chats would never find it. The user's own folders may get one, and so may the files that other programs look for. */
  async outsideWiki(file: string): Promise<string | undefined> {
    const { brain, rel } = (await this.around(file)).at(0) ?? {};
    if (!brain || !rel || !/\.md$/i.test(rel)) return undefined;
    const [top, ...below] = rel.split('/');
    if (below.length === 0 ? /^(?:BRAIN|CLAUDE|AGENTS|README)\.md$/i.test(top) : /^(?:wiki|raw|inbox)$/i.test(top) || existsSync(path.join(brain.dir, top))) return undefined;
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
    const wiki = path.join(brain.dir, WIKI);
    const index = await readFile(path.join(wiki, INDEX), 'utf8').then(toLf, () => '');
    // a model that may not have the index can't add a line to it either
    if (this.outside && openText(brain, `${WIKI}/${INDEX}`, index) === undefined) return undefined;
    const lines = index.split('\n');
    const missing = [...(this.fresh.get(brain) ?? [])].filter((p) => !brain.lists(p, lines) && existsSync(path.join(wiki, `${p}.md`)));
    if (missing.length === 0) return undefined;
    const table = lines.some((l) => /^\s*\|.*\[/.test(l));
    const like = missing.map((p) => (table ? `"| [[${p}]] | <what it holds> |"` : `"- [[${p}]]: <what it holds>"`)).join(' and ');
    return `Still missing in brains/${brain.name}/${WIKI}/${INDEX}, on a line of its own below the heading of its topic: ${like}. Keep the lines that are there.`;
  }

  /** The pages in such a folder, with their path in it, for list_files and search_code. Undefined for any other folder. */
  async pagesIn(folder: string): Promise<{ rel: string; file: string }[] | undefined> {
    const found = (await this.isOpen(folder, true)) ? (await this.around(folder)).at(0) : undefined;
    if (!found) return undefined;
    const { brain, rel } = found;
    const index = brain.index ? [{ rel: INDEX, file: path.join(brain.dir, WIKI, INDEX) }] : [];
    const start = rel ? `${rel}/` : '';
    return [...index, ...brain.pages.filter((p) => !this.outside || !p.local)]
      .map((p) => ({ rel: `${WIKI}/${p.rel}`, file: p.file }))
      .filter((p) => p.rel.startsWith(start))
      .map((p) => ({ rel: p.rel.slice(start.length), file: p.file }));
  }

  /** The page a missing file means by its name: a link such as [[Backup plan]] doesn't say in which folder it is. */
  named(file: string): string | undefined {
    const brain = this.brains.find((b) => isInside(file, b.dir));
    return brain?.pageOf(path.relative(brain.dir, file))?.file;
  }

  /** The brains with local notes, also those that chats don't look into. */
  private get guarded(): readonly Brain[] {
    return [...this.brains, ...this.set.others].filter((b) => b.localOnly.length > 0);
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

  /** The listing of a folder without the pages that stay in the user's network. */
  async visible(root: string, found: WalkResult): Promise<WalkResult> {
    const same = (p: string): string => (IS_WINDOWS ? p.toLowerCase() : p);
    const local = new Map(this.guarded.flatMap((b) => b.pages.filter((p) => p.local).map((p) => [same(path.join(b.real, WIKI, ...p.rel.split('/'))), b.name])));
    if (local.size === 0) return found;
    const real = await canonical(root);
    const brainOf = ({ rel }: { rel: string }): string | undefined => local.get(same(path.join(real, ...rel.split('/'))));
    if (this.outside) return { ...found, entries: found.entries.filter((e) => brainOf(e) === undefined) };
    for (const name of found.entries.map(brainOf)) if (name) this.given.add(`the names of notes in brains/${name}`);
    return found;
  }

  /**
   * True when a command or script that looks at this place could print notes that the model may not have. A model
   * inside the network may have them, and then the chat counts as one that has.
   */
  guards(place: string): boolean {
    // a pattern can match everything in the folder around it
    const p = existsSync(place) ? place : place.replace(/(?<![^\\/])[^\\/]*[*?[\]].*$/s, '');
    const near = this.guarded.filter((b) => [b.real, b.dir].some((dir) => isInside(p, dir) || isInside(dir, p)));
    if (!this.outside) for (const { name } of near) this.given.add(`what a command printed in or around brains/${name}`);
    return this.outside && near.length > 0;
  }
}
