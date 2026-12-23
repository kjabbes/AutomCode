import { mkdir, stat, writeFile } from 'node:fs/promises';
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

/**
 * Creates the folder before a transcript or handoff goes in. A `.automcode` folder that AutomCode
 * creates in a workspace gets a .gitignore with `*`, so git ignores everything in it without a
 * change to the project's own .gitignore. Delete that file to commit the records: an existing
 * folder, and the folder from the settings, are left as they are.
 */
export async function prepareRoot(root: RecordRoot): Promise<void> {
  const inProject = root.place === 'focus' || root.place === 'workspace';
  const fresh = inProject && !(await stat(root.dir).catch(() => undefined));
  await mkdir(root.dir, { recursive: true });
  if (fresh) await writeFile(path.join(root.dir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined);
}
