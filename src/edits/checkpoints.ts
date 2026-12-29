import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deleteOld, makeFolder } from '../home';

/**
 * Pre-images of every change AutomCode applies, so each step can be undone
 * (ARCHITECTURE.md, section 13). Stored in AutomCode's cache folder, never in the workspace.
 */
interface Stored {
  path: string;
  /** base64 of the file before the change */
  before?: string;
  /** sha256 of the file right after the change; "absent" after a delete */
  after: string;
  time: number;
}

const ABSENT = 'absent';
const KEEP_SESSIONS = 20;

const hash = (buf: Buffer | undefined): string => (buf ? createHash('sha256').update(buf).digest('hex') : ABSENT);

/** A file's bytes, or undefined when there is no such file. Any other problem, such as a locked file, throws. */
export async function readIfExists(p: string): Promise<Buffer | undefined> {
  try {
    return await readFile(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export class CheckpointStore {
  private readonly dir: string;

  constructor(root: string, session: string = randomUUID()) {
    this.dir = path.join(root, 'checkpoints', session);
  }

  /** Records a change: the file's bytes before it (undefined if it didn't exist) and after it (undefined for a delete). */
  async save(file: string, before: Buffer | undefined, after: Buffer | undefined): Promise<string> {
    await makeFolder(this.dir);
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const data: Stored = { path: file, before: before?.toString('base64'), after: hash(after), time: Date.now() };
    await writeFile(path.join(this.dir, `${id}.json`), JSON.stringify(data));
    return id;
  }

  private async load(id: string): Promise<Stored> {
    if (!/^[\w-]+$/.test(id)) throw new Error('Invalid checkpoint id.');
    const stored = await readIfExists(path.join(this.dir, `${id}.json`));
    if (!stored) throw new Error('its copy from before the change is gone from the cache folder.');
    return JSON.parse(stored.toString('utf8')) as Stored;
  }

  /**
   * True when something else changed the file after one of these steps, so undoing them would lose that. All of them are
   * steps on this file, in their order: each begins with what the one before it left.
   */
  async changedSince(ids: readonly string[]): Promise<boolean> {
    const steps = await Promise.all(ids.map((id) => this.load(id)));
    let now = hash(await readIfExists(steps[0].path));
    for (const step of steps.reverse()) {
      if (now !== step.after) return true;
      now = hash(step.before === undefined ? undefined : Buffer.from(step.before, 'base64'));
    }
    return false;
  }

  /** Puts the file back the way it was before the step. Returns its path. */
  async restore(id: string): Promise<string> {
    const cp = await this.load(id);
    if (cp.before !== undefined) {
      await mkdir(path.dirname(cp.path), { recursive: true });
      await writeFile(cp.path, Buffer.from(cp.before, 'base64'));
    } else {
      await unlink(cp.path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
    }
    return cp.path;
  }
}

/** Keeps the 20 newest sessions, and of them nothing older than `oldest`. */
export async function pruneCheckpoints(root: string, oldest: number): Promise<void> {
  const dir = path.join(root, 'checkpoints');
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const sessions = await Promise.all(
    names.map(async (name) => {
      const p = path.join(dir, name);
      try {
        return { p, time: (await stat(p)).mtimeMs };
      } catch {
        return { p, time: 0 };
      }
    }),
  );
  sessions.sort((a, b) => b.time - a.time);
  await Promise.all(
    sessions.filter((s, i) => i >= KEEP_SESSIONS || s.time < oldest).map((s) => deleteOld(s.p)),
  );
}
