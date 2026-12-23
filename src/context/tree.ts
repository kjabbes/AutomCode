import ignore, { Ignore } from 'ignore';
import { open, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isInside } from './paths';

/** Skipped everywhere: dependencies, build output, caches, VCS data and AutomCode's own folder. */
export const ALWAYS_SKIPPED = new Set([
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
  depth: number;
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
  /** entries that exist but weren't listed because of maxEntries */
  more: number;
  /** the walk stopped counting: there are at least `more`, and likely many more */
  capped?: boolean;
  /** folders at maxDepth whose content wasn't listed */
  cut: Set<string>;
}

/** "5 more" or, when the walk stopped counting, "over 5000 more". */
export function moreLabel(result: WalkResult): string {
  return result.capped ? `over ${result.more - 1}` : String(result.more);
}

/** Past the entry limit, the walk counts this many more, then stops: "over 5000 more" says enough. */
export const MAX_MORE = 5000;

/** One collator for every sort: localeCompare with options builds a new one per comparison. */
const byName = new Intl.Collator(undefined, { sensitivity: 'base' });

function isSkippedName(name: string): boolean {
  return ALWAYS_SKIPPED.has(name) || /\.min\.[a-z0-9]+$/i.test(name);
}

async function readIgnoreFile(dir: string): Promise<Ignore | undefined> {
  let ig: Ignore | undefined;
  for (const name of IGNORE_FILES) {
    try {
      const text = await readFile(path.join(dir, name), 'utf8');
      ig ??= ignore();
      ig.add(text);
    } catch {
      // no such file
    }
  }
  return ig;
}

/** files.exclude globs are close enough to gitignore patterns; `**\/` prefixes match at any level anyway. */
function excludeMatcher(excludes: readonly string[] | undefined): Ignore | undefined {
  if (!excludes?.length) return undefined;
  return ignore().add(excludes.map((g) => g.replace(/^\*\*\//, '')));
}

/** One .gitignore per folder, each matched with paths relative to its own folder. */
class IgnoreStack {
  private readonly cache = new Map<string, Promise<Ignore | undefined>>();

  constructor(
    private readonly base: string,
    private readonly excludes: Ignore | undefined,
  ) {}

  private forDir(dir: string): Promise<Ignore | undefined> {
    let p = this.cache.get(dir);
    if (!p) {
      p = readIgnoreFile(dir);
      this.cache.set(dir, p);
    }
    return p;
  }

  async ignored(abs: string, dir: boolean): Promise<boolean> {
    const name = path.basename(abs);
    if (isSkippedName(name)) return true;
    if (!isInside(abs, this.base) || abs === this.base) return false;
    const relToBase = path.relative(this.base, abs).split(path.sep).join('/');
    if (this.excludes?.ignores(dir ? `${relToBase}/` : relToBase)) return true;
    // check the .gitignore of every folder from the base down to the parent
    let folder = path.dirname(abs);
    const chain: string[] = [];
    while (isInside(folder, this.base)) {
      chain.push(folder);
      if (folder === this.base) break;
      const parent = path.dirname(folder);
      if (parent === folder) break;
      folder = parent;
    }
    for (const f of chain) {
      const ig = await this.forDir(f);
      if (!ig) continue;
      const rel = path.relative(f, abs).split(path.sep).join('/');
      if (ig.ignores(dir ? `${rel}/` : rel)) return true;
    }
    return false;
  }
}

/** Breadth-first walk, so a capped listing still shows every top-level folder. */
export async function walk(root: string, opts: WalkOptions): Promise<WalkResult> {
  const stack = new IgnoreStack(opts.ignoreBase ?? root, excludeMatcher(opts.excludes));
  const entries: Entry[] = [];
  const cut = new Set<string>();
  let more = 0;
  let level: string[] = [''];
  for (let depth = 1; level.length > 0; depth++) {
    const next: string[] = [];
    for (const relDir of level) {
      if (opts.signal?.aborted) return { entries, more, cut };
      let children;
      try {
        children = await readdir(path.join(root, relDir), { withFileTypes: true });
      } catch {
        continue;
      }
      children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || byName.compare(a.name, b.name));
      for (const c of children) {
        if (opts.signal?.aborted) return { entries, more, cut };
        // links and junctions are never followed: they can lead out of the focus or in a circle
        const isDir = c.isDirectory();
        if (!isDir && !c.isFile()) continue;
        const rel = relDir ? `${relDir}/${c.name}` : c.name;
        if (await stack.ignored(path.join(root, rel), isDir)) continue;
        if (entries.length >= opts.maxEntries) {
          // checked here and not per folder: one folder can hold 100,000 files
          if (++more > (opts.maxMore ?? MAX_MORE)) return { entries, more, capped: true, cut };
          continue;
        }
        entries.push({ rel, dir: isDir, depth });
        if (isDir) {
          if (depth < opts.maxDepth) next.push(rel);
          else cut.add(rel);
        }
      }
    }
    level = next;
  }
  return { entries, more, cut };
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
  if (result.entries.length === 0) lines.push(`${'  '.repeat(indent0)}(empty)`);
  return lines.join('\n');
}

/** A file is binary when its first 8 KB contain a NUL byte. */
export async function isBinaryFile(abs: string): Promise<boolean> {
  const handle = await open(abs, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

export function isBinaryBuffer(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}
