import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { modeFile } from '../agent/prompts';
import { makeFolder } from '../home';
import { MODES } from '../shared/protocol';
import { writeAtomic } from '../transcript/writer';

/**
 * The files AutomCode puts into its skills folder: the modes, whose text comes from agent/prompts.ts,
 * and the skills that come with the extension. A new default skill is one more folder there.
 */

/** Notes the hash of each default file as it was written, to tell a file the user changed. */
const NOTES = '.defaults.json';

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const readText = (file: string): Promise<string | undefined> => readFile(file, 'utf8').catch(() => undefined);

/** Every default file by its path in the skills folder. `shipped` is the extension's folder with skills. */
export async function defaultFiles(shipped?: string): Promise<Map<string, string>> {
  const files = new Map<string, string>(MODES.map((mode) => [`${mode}/SKILL.md`, modeFile(mode)]));
  if (!shipped) return files;
  for (const entry of await readdir(shipped, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(path.relative(shipped, file).split(path.sep).join('/'), await readFile(file, 'utf8'));
  }
  return files;
}

async function readNotes(folder: string): Promise<Record<string, unknown>> {
  try {
    const notes: unknown = JSON.parse((await readText(path.join(folder, NOTES))) ?? '{}');
    return notes && typeof notes === 'object' && !Array.isArray(notes) ? { ...notes } : {};
  } catch {
    return {}; // without notes, every file that differs counts as changed by the user
  }
}

/**
 * Brings the default files in the skills folder up to date. A file that is missing is written, so
 * deleting one brings the original back. One that is still as AutomCode wrote it is renewed. One that
 * the user changed stays.
 */
export async function installDefaults(folder: string, files: ReadonlyMap<string, string>): Promise<void> {
  const notes = await readNotes(folder);
  let changed = false;
  for (const [rel, text] of files) {
    const file = path.join(folder, ...rel.split('/'));
    const wanted = hash(text);
    const now = await readText(file);
    const current = now === undefined ? undefined : hash(now);
    if (current !== wanted) {
      if (current !== undefined && current !== notes[rel]) continue;
      await makeFolder(path.dirname(file));
      await writeAtomic(file, text);
    }
    if (notes[rel] !== wanted) {
      notes[rel] = wanted;
      changed = true;
    }
  }
  if (changed) await writeAtomic(path.join(folder, NOTES), `${JSON.stringify(notes, null, 2)}\n`);
}
