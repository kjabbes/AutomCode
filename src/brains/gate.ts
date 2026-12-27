import { existsSync } from 'node:fs';
import path from 'node:path';
import { canonical, IS_WINDOWS, isInside } from '../context/paths';
import type { WalkResult } from '../context/tree';
import { MASK, maskSecrets } from '../secrets/filter';
import { Brain, BrainSet, cut, INDEX, LOG, Page, WIKI } from './brain';

/** A page that the chat has already, by its line in front of a message or by the first line of read_file. */
const SEEN = /^(?:- (brains\/.+?\.md) \(\d{4}-\d{2}\)|(brains\/.+?\.md) \(lines )/gm;

/** The most characters about one brain in the system prompt. */
const MAX_LINE = 600;

/** The first words of the lines in front of a message. */
export const FOUND = "Pages of the user's brains that share words with this message.";

/** In place of a line that the model may not have. With this mark in it, no tool writes it back into the file. */
const LEFT_OUT = `${MASK} (this line stays in the user's network)`;

const sentence = (text: string): string => text.replace(/[^.!?…]$/, '$&.');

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

  constructor(
    private readonly set: BrainSet,
    /** the model's server is outside the user's network */
    private readonly outside: boolean,
    /** the local notes the chat has, because its model is inside the network */
    private readonly given: Set<string>,
  ) {}

  get brains(): readonly Brain[] {
    return this.set.brains;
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

  private mainFor(outside: boolean): string | undefined {
    const { brains, mainChars: maxChars } = this;
    if (brains.length === 0) return undefined;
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
        'When a question can be about one of these topics, look there before you answer: brains/<name>/wiki/index.md has one line for each page.',
        ...(outside && brains.some((b) => b.localOnly.length > 0) ? ["Some of these notes stay in the user's network, so you don't get them."] : []),
      ].join('\n'),
    ).text;
  }

  /**
   * The pages that share words with a message: the lines to put in front of it, and what the user sees of them.
   * What the model has in the chat already isn't shown again.
   */
  lookUp(message: string, before: string, chat: string): { lines?: string; text?: string; details?: string } {
    const seen = new Set([...chat.matchAll(SEEN)].map((m) => m[1] ?? m[2]));
    const find = (may?: (page: Page) => boolean) => this.set.search.find(message, before, may).filter((h) => !seen.has(h.page.path));
    const hits = this.outside ? find((page) => !page.local) : find();
    const kept = this.outside ? find().filter((h) => h.page.local) : [];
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
      details: [...hits, ...kept].map(({ page, words }) => `- \`${page.path}\`: ${words.join(', ')}${kept.some((k) => k.page === page) ? ' (stays in your network)' : ''}`).join('\n'),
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
   * and of a brain inside another one, those of both.
   */
  async pass(file: string, text: string): Promise<string | undefined> {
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
    const p = existsSync(place) ? place : place.replace(/[^\\/]*[*?[\]].*$/s, '');
    const near = this.guarded.filter((b) => [b.real, b.dir].some((dir) => isInside(p, dir) || isInside(dir, p)));
    if (!this.outside) for (const { name } of near) this.given.add(`what a command printed in or around brains/${name}`);
    return this.outside && near.length > 0;
  }
}
