import ignore from 'ignore';
import { appendFile, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isInside } from '../context/paths';

/** Where a session's transcript and handoff documents go. */
export interface RecordRoot {
  /** transcripts/ and handoff/ go below this folder */
  dir: string;
  /** automcode.transcripts.folder, the focus's workspace folder, the first workspace folder, or VS Code's storage */
  place: 'setting' | 'focus' | 'workspace' | 'storage';
}

export interface RootInput {
  /** automcode.transcripts.folder */
  folder: string;
  pins: readonly string[];
  roots: readonly string[];
  trusted: boolean;
  /** VS Code's global storage for AutomCode */
  storageDir: string;
}

/** automcode.transcripts.folder: an absolute path, or one that starts with ~. Anything else is ignored. */
export function expandFolder(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const expanded = s.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.isAbsolute(expanded) ? path.resolve(expanded) : undefined;
}

/**
 * First match wins (ARCHITECTURE.md, section 16): the fixed folder from the settings, then
 * `.automcode` in the workspace folder of the first pin inside the workspace, then in the first
 * workspace folder, then VS Code's storage. An untrusted workspace gets no files of AutomCode's.
 */
export function recordRoot(i: RootInput): RecordRoot {
  const fixed = expandFolder(i.folder);
  if (fixed) return { dir: fixed, place: 'setting' };
  if (i.trusted && i.roots.length > 0) {
    const pinned = i.pins.map((p) => i.roots.find((r) => isInside(p, r))).find((r): r is string => r !== undefined);
    if (pinned) return { dir: path.join(pinned, '.automcode'), place: 'focus' };
    return { dir: path.join(i.roots[0], '.automcode'), place: 'workspace' };
  }
  return { dir: i.storageDir, place: 'storage' };
}

export const transcriptsDir = (root: RecordRoot): string => path.join(root.dir, 'transcripts');
export const handoffDir = (root: RecordRoot): string => path.join(root.dir, 'handoff');

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

/** The working tree that holds `start`: the nearest folder with a .git folder or file (worktrees and submodules have a file). */
export async function findRepoRoot(start: string): Promise<string | undefined> {
  let dir = path.resolve(start);
  for (;;) {
    if (await exists(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export interface GitignoreOffer {
  /** the .gitignore at the top of the working tree; it may not exist yet */
  file: string;
  /** the line to add: matches the folder at any depth */
  line: string;
}

/**
 * For a `.automcode` folder in a git working tree that no ignore rule covers yet: which .gitignore
 * gets the line. Reads the top .gitignore, .git/info/exclude and the .gitignore files of the folders
 * in between, each with paths relative to its own folder. Undefined when there is nothing to do.
 */
export async function gitignoreOffer(dir: string): Promise<GitignoreOffer | undefined> {
  const repo = await findRepoRoot(path.dirname(dir));
  if (!repo || !isInside(dir, repo)) return undefined;
  const levels: { base: string; text: string }[] = [];
  const top = await readText(path.join(repo, '.gitignore'));
  const exclude = await readText(path.join(repo, '.git', 'info', 'exclude'));
  if (top) levels.push({ base: repo, text: top });
  if (exclude) levels.push({ base: repo, text: exclude });
  for (let d = path.dirname(dir); d !== repo && isInside(d, repo); d = path.dirname(d)) {
    const text = await readText(path.join(d, '.gitignore'));
    if (text) levels.push({ base: d, text });
  }
  const rules = levels.map((level) => ({ prefix: path.relative(level.base, dir).split(path.sep).join('/'), ig: ignore().add(level.text) }));
  // the files AutomCode writes, as git sees them: ".automcode/**" or "*.md" covers them as well as ".automcode/" does
  const covered = (file: string): boolean => rules.some((r) => r.ig.ignores(`${r.prefix}/${file}`));
  if (covered('transcripts/session.md') && covered('handoff/session-handoff.md')) return undefined;
  return { file: path.join(repo, '.gitignore'), line: '.automcode/' };
}

/** Appends one line, with the file's own line ending (or `eol` for a new file) and a newline before it if needed. */
export async function appendLine(file: string, line: string, eol: '\n' | '\r\n'): Promise<void> {
  const text = (await readText(file)) ?? '';
  const nl = text === '' ? eol : text.includes('\r\n') ? '\r\n' : '\n';
  const lead = text === '' || text.endsWith('\n') ? '' : nl;
  await appendFile(file, `${lead}${line}${nl}`);
}
