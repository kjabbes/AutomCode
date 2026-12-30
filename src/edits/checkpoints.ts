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
  added?: Added;
}

/** What a step put into a second file: the line of a new page in the index of its brain, maybe with a heading for it. */
export interface Added {
  path: string;
  /** all of it, exactly as it stands there */
  text: string;
  /** how its line starts, up to the end of the link */
  line: string;
}

const ABSENT = 'absent';
const KEEP_SESSIONS = 20;

const hash = (buf: Buffer | undefined): string => (buf ? createHash('sha256').update(buf).digest('hex') : ABSENT);

/**
 * Takes a line out of its file again. The file can have changed since, so all other bytes of it stay as they are now: with a
 * heading for the line, that goes too, unless something else stands below it by now.
 */
async function takeOut({ path: file, text, line }: Added): Promise<void> {
  // as Latin-1, every byte is a character of its own, and none gets lost
  const bytes = (s: string): string => Buffer.from(s).toString('latin1');
  const now = (await readIfExists(file))?.toString('latin1');
  if (now === undefined) return;
  const [all, start] = [bytes(text), bytes(line)];
  const at = now.indexOf(all);
  const behind = now.slice(at + all.length);
  const whole = at >= 0 && (all.replace(/^[\r\n]+/, '').startsWith(start) ? /^\r?(?:\n|$)/ : /^\s*(?:#|$)/).test(behind);
  const left = whole ? now.slice(0, at) + behind : now.split('\n').filter((l) => !l.startsWith(start)).join('\n');
  if (left !== now) await writeFile(file, Buffer.from(left, 'latin1'));
}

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

  /** Records a change: the file's bytes before it (undefined if it didn't exist) and after it (undefined for a delete). `added`: what the step puts into a second file. */
  async save(file: string, before: Buffer | undefined, after: Buffer | undefined, added?: Added): Promise<string> {
    await makeFolder(this.dir);
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const data: Stored = { path: file, before: before?.toString('base64'), after: hash(after), time: Date.now(), added };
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

  /** Puts the file back the way it was before the step, and takes out what the step put into a second one. Returns its path. */
  async restore(id: string): Promise<string> {
    const cp = await this.load(id);
    if (cp.added) await takeOut(cp.added);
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
