import ignore, { Ignore } from 'ignore';
import { open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { few } from '../shared/text';
import { isInside } from './paths';

/** Folders skipped everywhere: dependencies, build output, caches, VCS data and AutomCode's own folder. */
export const SKIPPED_FOLDERS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  'build',
  'coverage',
  'bin',
  'obj',
  '.venv',
  'venv',
  '__pycache__',
  '.automcode',
  '.vs',
  '.next',
  '.turbo',
  '.cache',
]);

const IGNORE_FILES = ['.gitignore', '.automcodeignore'];

export interface Entry {
  /** path relative to the walk root, with forward slashes */
  rel: string;
  dir: boolean;
}

export interface WalkOptions {
  /** levels below the root to list (1 = direct children only) */
  maxDepth: number;
  maxEntries: number;
  /** where .gitignore files start to count (the workspace folder); defaults to the root */
  ignoreBase?: string;
  /** glob patterns from files.exclude */
  excludes?: readonly string[];
  signal?: AbortSignal;
  /** past maxEntries, how many more the walk counts before it stops; MAX_MORE */
  maxMore?: number;
}

export interface WalkResult {
  entries: Entry[];
  /** what a .gitignore keeps out of the entries: a model that doesn't hear of it takes it for missing */
  ignored: Entry[];
  /** entries that exist but weren't listed because of maxEntries */
  more: number;
  /** the walk stopped counting: there are at least `more`, and likely many more */
  capped?: boolean;
  /** folders at maxDepth whose content wasn't listed */
  cut: Set<string>;
  /** notes that a server outside may not hear of were taken out: without a word about them, the model says that there are none */
  held?: boolean;
}

/** "5 more" or, when the walk stopped counting, "over 5000 more". */
export function moreLabel(result: WalkResult): string {
  return result.capped ? `over ${result.more - 1}` : String(result.more);
}

/** So many names of what Git ignores are enough: hundreds of logs would crowd out the settings among them. */
export const MAX_IGNORED = 20;

/** Past the entry limit, the walk counts this many more, then stops: "over 5000 more" says enough. */
export const MAX_MORE = 5000;

/** One collator for every sort: localeCompare with options builds a new one per comparison. */
const byName = new Intl.Collator(undefined, { sensitivity: 'base' });

/** The folder names count for folders only: a file can be called build. A worktree's .git is a file. */
function isSkippedName(name: string, dir: boolean): boolean {
  return dir ? SKIPPED_FOLDERS.has(name) : name === '.git' || /\.min\.[a-z0-9]+$/i.test(name);
}

/** The rules of one folder: those of both files together, and those of .automcodeignore alone. */
interface Rules {
  all: Ignore;
  own?: Ignore;
}

async function readRules(dir: string): Promise<Rules | undefined> {
  const [git, own] = await Promise.all(IGNORE_FILES.map((name) => readFile(path.join(dir, name), 'utf8').catch(() => undefined)));
  if (git === undefined && own === undefined) return undefined;
  return { all: ignore().add(git ?? '').add(own ?? ''), own: own === undefined ? undefined : ignore().add(own) };
}

/** files.exclude globs are close enough to gitignore patterns; `**\/` prefixes match at any level anyway. */
function excludeMatcher(excludes: readonly string[] | undefined): Ignore | undefined {
  if (!excludes?.length) return undefined;
  return ignore().add(excludes.map((g) => g.replace(/^\*\*\//, '')));
}

/** One .gitignore per folder, each matched with paths relative to its own folder. */
class IgnoreStack {
  private readonly cache = new Map<string, Promise<Rules | undefined>>();

  constructor(
    private readonly base: string,
    private readonly excludes: Ignore | undefined,
  ) {}

  private forDir(dir: string): Promise<Rules | undefined> {
    let p = this.cache.get(dir);
    if (!p) {
      p = readRules(dir);
      this.cache.set(dir, p);
    }
    return p;
  }

  /** Whether an entry stays out of a list: `byGit` is still named below it, `silent` is what nobody misses there or what the user hides from AutomCode. */
  async hides(abs: string, dir: boolean): Promise<'byGit' | 'silent' | undefined> {
    if (isSkippedName(path.basename(abs), dir)) return 'silent';
    if (!isInside(abs, this.base) || abs === this.base) return undefined;
    const relToBase = path.relative(this.base, abs).split(path.sep).join('/');
    if (this.excludes?.ignores(dir ? `${relToBase}/` : relToBase)) return 'silent';
    // the .gitignore of every folder from the parent up to the base
    let folder = path.dirname(abs);
    const chain: string[] = [];
    while (isInside(folder, this.base)) {
      chain.push(folder);
      if (folder === this.base) break;
      const parent = path.dirname(folder);
      if (parent === folder) break;
      folder = parent;
    }
    let byGit = false;
    for (const f of chain) {
      const rules = await this.forDir(f);
      if (!rules) continue;
      const rel = `${path.relative(f, abs).split(path.sep).join('/')}${dir ? '/' : ''}`;
      const { ignored, unignored } = rules.all.test(rel);
      // the nearest one decides, as in git: its "!name" brings back what a folder above ignores
      if (unignored && !byGit) return undefined;
      byGit ||= ignored;
      // but what the user hides from AutomCode anywhere isn't named, also when a .gitignore nearer to it ignores it too
      if (byGit && rules.own?.ignores(rel)) return 'silent';
    }
    return byGit ? 'byGit' : undefined;
  }
}

/** Breadth-first walk, so a capped listing still shows every top-level folder. */
export async function walk(root: string, opts: WalkOptions): Promise<WalkResult> {
  const excludes = excludeMatcher(opts.excludes);
  let stack = new IgnoreStack(opts.ignoreBase ?? root, excludes);
  // a hidden folder that is listed by name (a pin, or a path from the model) shows what is in it
  if (opts.ignoreBase && opts.ignoreBase !== root && (await stack.hides(root, true))) stack = new IgnoreStack(root, excludes);
  const result: WalkResult = { entries: [], ignored: [], more: 0, cut: new Set() };
  let level: string[] = [''];
  for (let depth = 1; level.length > 0; depth++) {
    const next: string[] = [];
    for (const relDir of level) {
      if (opts.signal?.aborted) return result;
      let children;
      try {
        children = await readdir(path.join(root, relDir), { withFileTypes: true });
      } catch {
        continue;
      }
      children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || byName.compare(a.name, b.name));
      for (const c of children) {
        if (opts.signal?.aborted) return result;
        // links and junctions are never followed: they can lead out of the focus or in a circle
        const isDir = c.isDirectory();
        if (!isDir && !c.isFile()) continue;
        const rel = relDir ? `${relDir}/${c.name}` : c.name;
        const hidden = await stack.hides(path.join(root, rel), isDir);
        if (hidden === 'byGit') result.ignored.push({ rel, dir: isDir });
        if (hidden) continue;
        if (result.entries.length >= opts.maxEntries) {
          // checked here and not per folder: one folder can hold 100,000 files
          if (++result.more > (opts.maxMore ?? MAX_MORE)) return { ...result, capped: true };
          continue;
        }
        result.entries.push({ rel, dir: isDir });
        if (isDir) {
          if (depth < opts.maxDepth) next.push(rel);
          else result.cut.add(rel);
        }
      }
    }
    level = next;
  }
  return result;
}

interface TreeNode {
  name: string;
  dir: boolean;
  children: Map<string, TreeNode>;
}

/** The walk as an indented tree, folders first: what a pinned folder adds to the context. */
export function renderTree(result: WalkResult, rootLabel?: string): string {
  const top: TreeNode = { name: '', dir: true, children: new Map() };
  for (const e of result.entries) {
    let node = top;
    const parts = e.rel.split('/');
    parts.forEach((part, i) => {
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, dir: i < parts.length - 1 || e.dir, children: new Map() };
        node.children.set(part, child);
      }
      node = child;
    });
  }
  const lines: string[] = rootLabel ? [rootLabel] : [];
  const indent0 = rootLabel ? 1 : 0;
  const visit = (node: TreeNode, depth: number, rel: string): void => {
    const kids = [...node.children.values()].sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name));
    for (const k of kids) {
      const childRel = rel ? `${rel}/${k.name}` : k.name;
      const suffix = k.dir ? (result.cut.has(childRel) ? '/ …' : '/') : '';
      lines.push(`${'  '.repeat(depth)}${k.name}${suffix}`);
      if (k.dir) visit(k, depth + 1, childRel);
    }
  };
  visit(top, indent0, '');
  if (result.more > 0) lines.push(`${'  '.repeat(indent0)}… ${moreLabel(result)} more entries`);
  if (result.held) lines.push(`${'  '.repeat(indent0)}(notes that stay in the user's network aren't listed)`);
  else if (result.entries.length === 0) lines.push(`${'  '.repeat(indent0)}(empty)`);
  if (result.ignored.length > 0) lines.push(`${'  '.repeat(indent0)}(also there, but ignored by Git: ${few(result.ignored.map((e) => (e.dir ? `${e.rel}/` : e.rel)), MAX_IGNORED)})`);
  return lines.join('\n');
}

/** The first bytes of a file, so that a large one isn't read whole. */
export async function startOfFile(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A file is binary when its first 8 KB contain a NUL byte. */
export function isBinaryBuffer(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}
