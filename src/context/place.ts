import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IS_WINDOWS, isInside, samePath } from './paths';

export interface PlaceInput {
  pins: readonly { path: string; kind: 'file' | 'folder' }[];
  /** the workspace folders */
  roots: readonly string[];
  /** projects the chat worked in before */
  earlier?: readonly string[];
  /** the chat's own folder in the cache: without any project, it works there */
  scratch?: string;
  /** the user's second brains: a path such as brains/<name>/wiki/index.md leads there */
  brains?: readonly { name: string; dir: string }[];
  /** the files the user attached: the folder of the chat's own pictures, and the one of a project (context/attached.ts) */
  attached?: { pictures?: string; of(project: string | undefined): string };
}

const slashes = (p: string): string => p.split(path.sep).join('/');
const partsOf = (p: string): string[] => p.split(IS_WINDOWS ? /[\\/]+/ : /\/+/).filter(Boolean);
const sameParts = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((s, i) => (IS_WINDOWS ? s.toLowerCase() === b[i].toLowerCase() : s === b[i]));
const unique = (paths: readonly string[]): string[] => paths.filter((p, i) => paths.findIndex((q) => samePath(p, q)) === i);
/** Of the folders around a path, the closest one, or with `widest` the one furthest out. */
const around = (abs: string, folders: readonly string[], widest = false): string | undefined =>
  folders.filter((f) => isInside(abs, f)).sort((a, b) => (widest ? a.length - b.length : b.length - a.length))[0];

/** "a", "a and b", "a, b and c" */
export const listed = (items: readonly string[]): string => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? ''));

/** A path that means everything the chat works in: none, "." or "/". */
export const isEverything = (raw: string | undefined): boolean => /^\.?[\\/]*$/.test(raw?.trim() ?? '');

/**
 * A path without the dots and slashes in front, because models write "attached", "/attached" and "../attached" for the same.
 * One slash at a time: with a + behind it, a row of 30 took this pattern seconds, and one of 40 hours.
 */
export const withoutLead = (raw: string): string => raw.replace(/^(?:\.{0,2}[\\/])+/, '');

/** A path that means all files the user attached. */
export const isAllAttached = (raw: string | undefined): boolean => /^attached[\\/]*$/i.test(withoutLead(raw?.trim() ?? ''));

/** A path that means all of the user's brains. Models often look for them next to the project: "../brains". */
export const isAllBrains = (raw: string | undefined): boolean => /^brains[\\/]*$/i.test(withoutLead(raw?.trim() ?? ''));

/** Each folder by its own name. Two of the same name get the folder around them in front: "shop/web" and "blog/web". */
function namesOf(folders: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const folder of folders) {
    const own = partsOf(folder);
    for (let n = 1; n <= own.length && !names.has(folder); n++) {
      const tail = own.slice(-n);
      if (!folders.some((f) => f !== folder && sameParts(partsOf(f).slice(-n), tail))) names.set(folder, tail.join('/'));
    }
  }
  return names;
}

/**
 * Where a chat works (ARCHITECTURE.md, section 14). Nothing else decides that: the tools, the commands, the
 * cards, the project notes, the transcript and what the model is told all ask here.
 *
 * Pinned folders say where. With only files pinned it is the projects these are in, and with nothing pinned
 * every workspace folder. In one project, paths are relative to it. In several, they start with the
 * folder's name.
 */
export class Place {
  /** the workspace folders around the pins, and pinned folders outside the workspace */
  readonly projects: readonly string[];
  /** the first project: commands run there, and the chat has its project notes and its transcripts */
  readonly main: string;
  /** what needs no question: the pinned folders, else the projects */
  readonly folders: readonly string[];
  /** pinned files: context for the model, and no question either */
  readonly files: readonly string[];
  /** the projects of the whole chat: these, and the earlier ones */
  readonly worked: readonly string[];
  /** the project that keeps the chat and the files attached in it: a workspace folder, because the history of the window lists only those */
  readonly filedUnder: string | undefined;
  /** the folders of the attached files, the chat's own pictures first */
  readonly attached: readonly string[];
  private readonly roots: readonly string[];
  /** what a path can start with, by folder */
  private readonly names: ReadonlyMap<string, string>;
  private readonly brains: NonNullable<PlaceInput['brains']>;

  constructor({ pins, roots, earlier = [], scratch = '', brains = [], attached }: PlaceInput) {
    const pinned = pins.filter((p) => p.kind === 'folder').map((p) => p.path);
    const outside = pinned.filter((p) => !around(p, roots));
    const ofFolders = pinned.map((p) => around(p, roots) ?? (around(p, outside, true) as string));
    this.files = pins.filter((p) => p.kind === 'file').map((p) => p.path);
    // a file from elsewhere, such as a handoff, says nothing about where to work
    const ofFiles = this.files.flatMap((p) => around(p, roots) ?? []);
    this.projects = unique([ofFolders, ofFiles, roots].find((x) => x.length > 0) ?? []);
    this.main = this.projects[0] ?? scratch;
    this.folders = pinned.length > 0 ? pinned : this.projects;
    this.worked = unique([...this.projects, ...earlier]);
    this.roots = roots;
    this.names = namesOf(unique([...this.worked, ...roots]));
    this.brains = brains;
    this.filedUnder = this.projects.find((p) => this.inWorkspace(p)) ?? roots[0];
    this.attached = attached ? unique([...(attached.pictures ? [attached.pictures] : []), ...[this.filedUnder, ...this.worked].map((p) => attached.of(p))]) : [];
  }

  /** Paths start with the folder's name. That stays for the chat, because older paths in it could be meant otherwise. */
  get named(): boolean {
    return this.worked.length > 1;
  }

  /** The folders it works in, by name: "web/", or "web/src/ and blog/". Empty without a project. */
  get title(): string {
    return listed(this.folders.map((f) => `${this.name(f)}/`));
  }

  /** The names of the projects, when paths start with them. */
  get prefixes(): string[] {
    return this.named ? this.projects.map((p) => this.name(p)) : [];
  }

  /** The project or workspace folder a path is in: its .gitignore files count from there. */
  projectOf(abs: string): string | undefined {
    return around(abs, [...this.roots, ...this.projects]);
  }

  inWorkspace(abs: string): boolean {
    return around(abs, this.roots) !== undefined;
  }

  /** What a path from the model means: something in a project, in a brain, or an attached file. What the project has itself comes first. */
  resolve(raw: string, creating = false): { abs: string } | { problem: string } {
    const own = this.inProjects(raw, creating);
    const other = this.elsewhere(raw, creating);
    return other && !('abs' in own && existsSync(own.abs)) ? { abs: other } : own;
  }

  /** The place in a brain that a path such as brains/<name>/wiki/index.md means, or the file behind attached/error.png. */
  private elsewhere(raw: string, creating: boolean): string | undefined {
    const parts = partsOf(path.normalize(raw));
    const [first, ...rest] = parts.slice(parts.findIndex((p) => p !== '..' && p !== '.'));
    if (first?.toLowerCase() === 'attached') {
      const files = this.attached.map((dir) => path.join(dir, ...rest));
      // a new file goes into the project
      return files.find((f) => existsSync(f)) ?? (creating ? undefined : files.at(0));
    }
    const [name, ...inside] = rest;
    const brain = first?.toLowerCase() === 'brains' ? this.brains.find((b) => b.name.toLowerCase() === name?.toLowerCase()) : undefined;
    return brain && path.join(brain.dir, ...inside);
  }

  /**
   * With several projects, a path without a folder's name counts only when one of them has it, and never for a
   * new file: a question back is better than the wrong file.
   */
  private inProjects(raw: string, creating: boolean): { abs: string } | { problem: string } {
    // "/src/app.ts" is meant from the project: on Windows, no full path looks like that
    const given = path.normalize(IS_WINDOWS ? raw.replace(/^[\\/](?![\\/])/, '') : raw);
    if (path.isAbsolute(given)) return { abs: path.resolve(given) };
    // the model reads paths in the user's profile that way, such as those of the skills
    if (partsOf(given)[0] === '~') return { abs: path.join(os.homedir(), given.slice(1)) };
    const start = this.startOf(given);
    if (!this.named) {
      const abs = path.resolve(this.main, given);
      // what the project has itself comes first: shop/ in the project shop
      if (!start || existsSync(path.join(this.main, partsOf(given)[0]))) return { abs };
      const there = path.resolve(start.folder, start.rest);
      if (!samePath(start.folder, this.main)) return { abs: there };
      // the project's own name in front counts when it leads somewhere, because shop/app.py can also be a new folder
      const dir = path.dirname(there);
      return { abs: existsSync(there) || (dir !== this.main && existsSync(dir)) ? there : abs };
    }
    if (start) return { abs: path.resolve(start.folder, start.rest) };
    const fits = this.worked.filter((f) => existsSync(path.resolve(f, given)));
    if (fits.length === 1 && !creating) return { abs: path.resolve(fits[0], given) };
    const why = creating ? '' : fits.length > 0 ? `${raw} is in several folders. ` : `None of your folders has ${raw}. `;
    const rest = slashes(given);
    return { problem: `${why}Start the path with the folder's name: ${(fits.length > 1 ? fits : this.projects).map((f) => `${this.names.get(f) ?? slashes(f)}/${rest}`).join(' or ')}.` };
  }

  /** The folder whose name a path starts with, and the rest of the path. The longest name wins. */
  private startOf(given: string): { folder: string; rest: string } | undefined {
    const parts = partsOf(given);
    let best: { folder: string; rest: string; length: number } | undefined;
    for (const [folder, name] of this.names) {
      const { length } = name.split('/');
      if (length > (best?.length ?? 0) && sameParts(name.split('/'), parts.slice(0, length))) best = { folder, rest: parts.slice(length).join('/'), length };
    }
    return best;
  }

  private write(abs: string, named: boolean): string | undefined {
    const base = !named && isInside(abs, this.main) ? this.main : around(abs, [...this.names.keys()]);
    if (base === undefined) {
      const files = this.attached.find((dir) => isInside(abs, dir));
      if (files) return ['attached', slashes(path.relative(files, abs))].filter(Boolean).join('/');
      const brain = this.brains.find((b) => isInside(abs, b.dir));
      return brain && ['brains', brain.name, slashes(path.relative(brain.dir, abs))].filter(Boolean).join('/');
    }
    const rel = slashes(path.relative(base, abs));
    if (base === this.main && !named) return rel || '.';
    return [this.names.get(base), rel].filter(Boolean).join('/');
  }

  /** A path for the model, the way it has to write it: resolve() leads back to the same place. In full when nothing shorter does. */
  show(abs: string): string {
    const short = this.write(abs, this.named);
    const back = short === undefined ? undefined : this.resolve(short);
    return short !== undefined && back && 'abs' in back && samePath(back.abs, abs) ? short : slashes(abs);
  }

  /** A path for the user: with several folders open, it starts with the folder's name, as in VS Code itself. */
  label(abs: string): string {
    return this.write(abs, this.names.size > 1) ?? abs;
  }

  /** The same, always with the folder's name: "web", "web/src". */
  name(abs: string): string {
    return this.write(abs, true) ?? abs;
  }

  /** For a button or a short note: as the Focus view lists it, but outside the workspace only its own name. */
  short(abs: string, isFolder = true): string {
    const label = this.label(abs);
    const name = label === '.' ? this.name(abs) : path.isAbsolute(label) ? path.basename(abs) || abs : label;
    return isFolder ? name.replace(/[\\/]*$/, '/') : name;
  }

  /**
   * For something outside the focus: what "Add to focus" pins, which is the folder it is in, and what "Deny"
   * covers, which is the same, or all of another project.
   */
  beyond(abs: string, isFolder: boolean): { add?: string; deny: string } {
    const dir = isFolder ? abs : path.dirname(abs);
    // too much for one click: a whole drive, the user's home folder, and a folder around the project
    const wide = path.dirname(dir) === dir || isInside(os.homedir(), dir) || this.projects.some((p) => isInside(p, dir) && !samePath(p, dir));
    const part = wide ? abs : dir;
    const other = around(abs, this.roots);
    return { add: wide && isFolder ? undefined : part, deny: other && !this.projects.some((p) => samePath(p, other)) ? other : part };
  }
}
