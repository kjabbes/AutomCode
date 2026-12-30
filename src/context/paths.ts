import { readdirSync, realpath, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/** fs.realpath.native resolves junctions, symlinks and 8.3 short names the way Windows does. */
const realpathNative = promisify(realpath.native);

export const IS_WINDOWS = process.platform === 'win32';

/** macOS opens no longer path. A small model that repeats itself can write thousands of folders, and each would be looked at. */
const MAX_CHARS = 1000;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/**
 * Rejects paths a model should never use, before anything touches the disk:
 * device paths, network paths, alternate data streams, reserved Windows names and endless ones.
 */
export function pathProblem(raw: string, opts: { windows?: boolean; allowUnc?: boolean } = {}): string | undefined {
  const windows = opts.windows ?? IS_WINDOWS;
  if (typeof raw !== 'string' || raw.trim() === '') return 'The path is empty.';
  if (raw.includes('\0')) return 'The path contains a NUL character.';
  if (raw.length > MAX_CHARS) return `The path is longer than ${MAX_CHARS} characters.`;
  if (/^[\\/]{2}[?.][\\/]/.test(raw)) return 'Device paths (\\\\?\\ and \\\\.\\) are not allowed.';
  if (!windows) return undefined;
  if (/^[\\/]{2}[^\\/]/.test(raw) && !opts.allowUnc) return 'Network (UNC) paths are not allowed.';
  const rest = /^[a-zA-Z]:/.test(raw) ? raw.slice(2) : raw;
  if (rest.includes(':')) return 'Alternate data streams (file:stream) are not allowed.';
  for (const part of raw.split(/[\\/]/)) {
    if (RESERVED.test(part.replace(/[ .]+$/, ''))) return `"${part}" is a reserved Windows name.`;
    // Windows drops them, so "key.pem." opens key.pem: the checks would see another name than the disk
    if (part !== '.' && part !== '..' && /[ .]$/.test(part)) return `"${part}" ends in a dot or a space, which Windows drops. Use the name without it.`;
  }
  return undefined;
}

/** True when `child` is `root` or lies below it. Case-insensitive on Windows. */
export function isInside(child: string, root: string, windows = IS_WINDOWS): boolean {
  const norm = (s: string): string => {
    const r = path.resolve(s);
    return windows ? r.toLowerCase() : r;
  };
  const c = norm(child);
  const r = norm(root);
  if (c === r) return true;
  return c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** Two paths name the same file or folder (case and separators as isInside compares them). */
export const samePath = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a);

/**
 * The real location of a path: the realpath of its deepest existing ancestor plus the rest.
 * Works for files that don't exist yet, so new files can be checked against the focus too.
 */
export async function canonical(p: string): Promise<string> {
  let current = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await realpathNative(current);
      return path.join(real, ...rest.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...rest.reverse());
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** The same at once, for what exists: one quick lookup. Windows leaves out a dot or a blank at the end of a name: "link.\key.pem." is link\key.pem. */
export function realPathOrUndefined(p: string): string | undefined {
  try {
    return realpathSync.native(IS_WINDOWS ? p.replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, '') : p);
  } catch {
    return undefined;
  }
}

/** The path with the user's profile in place of a ~ at its start. */
const withHome = (p: string): string => p.replace(/^~(?=$|[\\/])/, () => os.homedir());

/** A folder from the settings: an absolute path, or one that starts with ~. Anything else is no folder. */
export function expandFolder(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const expanded = withHome(s);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : undefined;
}

/**
 * The place that a word of a command stands for, for realPathOrUndefined. Windows takes a .. away first. Elsewhere it goes up
 * from where a link leads, so docs/.. can be any folder, and the .. has to stay.
 */
export function placeOfWord(word: string, base: string, windows = IS_WINDOWS): string {
  const p = withHome(word);
  if (windows) return path.resolve(base, p);
  return path.isAbsolute(p) ? p : `${base}/${p}`;
}

/** Where a wildcard in a word looks: the folder in front of it, and each link in there that it can stand for, because that leads somewhere else. */
export function behindWildcard(word: string, base: string): string[] {
  const at = word.search(/[*?[]/);
  if (at < 0) return [];
  const folder = word.slice(0, Math.max(word.lastIndexOf('/', at), word.lastIndexOf('\\', at)) + 1);
  // such a name begins and ends as the pattern does, so *.py stands for no link called data. With a , or a ` PowerShell reads others
  const pattern = word.slice(folder.length).split(/[\\/]/)[0].toLowerCase();
  const [start, end] = /[,`]/.test(pattern) ? ['', ''] : [pattern.slice(0, pattern.search(/[*?[]/)), pattern.split(/[*?\]]/).at(-1) ?? ''];
  const fits = (name: string): boolean => name.startsWith(start) && name.endsWith(end);
  let links: string[] = [];
  try {
    links = readdirSync(placeOfWord(folder || '.', base), { withFileTypes: true }).filter((e) => e.isSymbolicLink() && fits(e.name.toLowerCase())).map((e) => folder + e.name);
  } catch {
    // there is no such folder
  }
  return folder ? [folder, ...links] : links;
}

/** The places where a command with these words can look, for the notes that the model may not have. */
export const placesOf = (words: readonly string[], base: string, windows = IS_WINDOWS): string[] =>
  [...new Set(words)].flatMap((w) => [w, ...behindWildcard(w, base)]).map((w) => placeOfWord(w, base, windows));

/** The other way round, for a text that leaves this PC: a path in the user's profile starts with ~, so the user's name isn't in it. */
export function withoutHome(folder: string): string {
  const rel = path.relative(os.homedir(), folder);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? folder : path.join('~', rel);
}

/** The folders and files AutomCode may work in without asking. */
export class Focus {
  private constructor(
    readonly roots: readonly string[],
    private readonly real: readonly string[],
  ) {}

  static async create(roots: readonly string[]): Promise<Focus> {
    return new Focus(roots, await Promise.all(roots.map(canonical)));
  }

  /** Lexical check without touching the disk, for command arguments. */
  containsLexically(p: string): boolean {
    return this.roots.some((r) => isInside(p, r)) || this.real.some((r) => isInside(p, r));
  }

  async contains(p: string): Promise<boolean> {
    const real = await canonical(p);
    return this.real.some((r) => isInside(real, r));
  }
}

/** A folder by its own name: "src/". A whole drive has none, so it keeps its path: "D:\". */
export function folderLabel(abs: string): string {
  const name = path.basename(abs);
  return name ? `${name}/` : abs;
}

/**
 * A pin as the Focus view lists it: "src/app.ts", "src/", the folder's name for a workspace folder,
 * "web/src/" with several workspace folders, and the full path outside them.
 */
export function pinLabel(abs: string, kind: 'file' | 'folder', roots: readonly string[]): string {
  const root = roots.find((r) => isInside(abs, r));
  if (!root) return abs;
  const name = folderLabel(root);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (rel === '') return name;
  return `${roots.length > 1 ? name : ''}${rel}${kind === 'folder' ? '/' : ''}`;
}

/** A path relative to a folder, with forward slashes, and in full outside it. Where a chat works, Place has the paths. */
export function displayPath(abs: string, base: string | undefined): string {
  if (base && isInside(abs, base)) {
    const rel = path.relative(base, abs);
    return rel === '' ? '.' : rel.split(path.sep).join('/');
  }
  return abs;
}
