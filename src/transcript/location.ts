import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expandFolder, isInside } from '../context/paths';
import { makeFolder, projectFolder } from '../home';

/** Where a session's transcript and handoff documents go. */
export interface RecordRoot {
  /** transcripts/ and handoff/ go below this folder */
  dir: string;
  /** automcode.transcripts.folder, or the project's folder in AutomCode's own */
  place: 'setting' | 'home';
}

export interface RootInput {
  /** automcode.transcripts.folder */
  folder: string;
  pins: readonly string[];
  roots: readonly string[];
  /** AutomCode's own folder (home.ts) */
  home: string;
}

/** The project of a chat: the workspace folder of the first pin inside the workspace, else the first workspace folder. */
export function projectOf(pins: readonly string[], roots: readonly string[]): string | undefined {
  return pins.map((p) => roots.find((r) => isInside(p, r))).find((r) => r !== undefined) ?? roots[0];
}

/** The fixed folder from the settings, else the project's folder in AutomCode's own (ARCHITECTURE.md, section 16). */
export function recordRoot(i: RootInput): RecordRoot {
  const fixed = expandFolder(i.folder);
  if (fixed) return { dir: fixed, place: 'setting' };
  return { dir: projectFolder(i.home, projectOf(i.pins, i.roots)), place: 'home' };
}

export const transcriptsDir = (root: RecordRoot): string => path.join(root.dir, 'transcripts');
export const handoffDir = (root: RecordRoot): string => path.join(root.dir, 'handoff');
/** The saved chats of a project (chat/saved.ts), always in AutomCode's own folder: only AutomCode reads them. */
export const chatsDir = (home: string, project: string | undefined): string => path.join(projectFolder(home, project), 'chats');

/** Creates the folder before a transcript or handoff goes in. */
export async function prepareRoot(root: RecordRoot): Promise<void> {
  if (root.place === 'home') await makeFolder(root.dir);
  else await mkdir(root.dir, { recursive: true });
}
