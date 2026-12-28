import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * AutomCode's own folder in the user's profile: `%LOCALAPPDATA%\.automcode`, outside Windows
 * `~/.local/share/.automcode`. All its files are in here, none in a project (ARCHITECTURE.md, section 16).
 *
 * Something new goes into `cache/<kind>` when it can be deleted at any time, into
 * `projects/<project>/<kind>` when it belongs to a project, and else into a folder of its own next to `skills`.
 */
export function homeFolder(): string {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), ...(process.platform === 'win32' ? ['AppData', 'Local'] : ['.local', 'share']));
  return path.join(local, '.automcode');
}

/** One folder per skill, and one per mode with its instructions. */
export const skillsFolder = (home: string): string => path.join(home, 'skills');

/** The templates of the known APIs (providers/templates.ts). */
export const apiFolder = (home: string): string => path.join(home, 'api');

/** What is needed for a while, as long as the setting `cache.keep` says: `checkpoints` (edits/checkpoints.ts), `scripts` and `logs`. And a list for Git (exec/git.ts). */
export const cacheFolder = (home: string): string => path.join(home, 'cache');

/** The only place for logs: AutomCode's own problems, and with the diagnostic mode a file for each chat (diagnostics.ts). */
export const logsFolder = (home: string): string => path.join(cacheFolder(home), 'logs');

/** AutomCode's own problems, for its developer (problems.ts). */
export const problemsFile = (home: string): string => path.join(logsFolder(home), 'problems.log');

/** The scripts that ran in the chats and what they printed, in one folder per chat (diag/folder.ts). */
export const scriptsFolder = (home: string): string => path.join(cacheFolder(home), 'scripts');

/**
 * What belongs to one project, in a folder with the project's name. The digits behind the name come from
 * its path, so two projects with the same name don't share one. Without a project: `no-project`.
 */
export function projectFolder(home: string, project: string | undefined): string {
  if (!project) return path.join(home, 'projects', 'no-project');
  const full = path.resolve(project);
  // a whole drive has no name: "D:\" becomes "D"
  const name = path.basename(full) || full.replace(/\W+/g, '') || 'root';
  const id = createHash('sha256').update(process.platform === 'win32' ? full.toLowerCase() : full).digest('hex').slice(0, 6);
  return path.join(home, 'projects', `${name}-${id}`);
}

/** Creates a folder in there. Outside Windows, nobody but the user can open a new one. */
export async function makeFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Deletes something old in there. A second window can be deleting it at the same moment, and Windows refuses that until it is gone. */
export const deleteOld = (file: string): Promise<void> => rm(file, { recursive: true, force: true, maxRetries: 3 });
