import { randomUUID } from 'node:crypto';
import { chmod, lstat, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonical, IS_WINDOWS, isInside } from '../context/paths';
import { makeFolder } from '../home';
import { slugify } from '../transcript/slug';

const KEEP_DAYS = 7;
export const CHAT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A real folder, not a link to one, and the user's own: Diag reads in here without asking. */
async function isOwnFolder(dir: string): Promise<boolean> {
  const st = await lstat(dir).catch(() => undefined);
  return st !== undefined && st.isDirectory() && (IS_WINDOWS || st.uid === process.getuid?.());
}

export interface SavedScript {
  /** the full path of the script */
  file: string;
  /** the full path of its output, which is written after the run */
  output: string;
}

/**
 * The folder of one chat in `cache/scripts` (home.ts; ARCHITECTURE.md, section 11). Diag's scripts run in
 * it, and their output is kept next to them. It is created when it is first needed.
 */
export class ChatFolder {
  readonly dir: string;
  private count = 0;

  /** `scripts` holds the folders of all chats. */
  constructor(scripts: string, chat: string = randomUUID()) {
    this.dir = path.join(scripts, chat);
  }

  /** Creates the folder, again if someone cleaned up the cache. */
  async create(): Promise<void> {
    for (const dir of [path.dirname(this.dir), this.dir]) {
      await makeFolder(dir);
      if (!(await isOwnFolder(dir))) throw new Error(`${dir} is a link or belongs to someone else, so AutomCode doesn't use it.`);
      if (!IS_WINDOWS) await chmod(dir, 0o700);
    }
  }

  /** True for the folder and everything in it, but not for what a link in it leads to. */
  async holds(p: string): Promise<boolean> {
    return isInside(await canonical(p), await canonical(this.dir));
  }

  /** Writes a script as `01-<slug>.ps1` for Windows, else as `.sh`, with the next free number. */
  async save(purpose: string, script: string, windows = IS_WINDOWS): Promise<SavedScript> {
    await this.create();
    const slug = slugify(purpose, 'script');
    for (;;) {
      try {
        return await this.write(`${String(++this.count).padStart(2, '0')}-${slug}`, script, windows, 'wx');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }

  /** Writes the system check of a computer as `system-<computer>`. The next check of the same one replaces it. */
  async saveCheck(computer: string, script: string, windows: boolean): Promise<SavedScript> {
    await this.create();
    return this.write(`system-${slugify(computer, 'computer')}`, script, windows, 'w');
  }

  private async write(name: string, script: string, windows: boolean, flag: 'w' | 'wx'): Promise<SavedScript> {
    const stem = path.join(this.dir, name);
    const file = stem + (windows ? '.ps1' : '.sh');
    // without the BOM, Windows PowerShell 5.1 reads the file as ANSI, which breaks umlauts
    await writeFile(file, (windows ? '\uFEFF' : '') + script, { flag, mode: 0o600 });
    return { file, output: `${stem}.out.txt` };
  }
}

/** Deletes the folders of chats older than a week in `scripts`. A link is never followed, and anything else in there stays. */
export async function pruneChatFolders(scripts: string): Promise<void> {
  if (!(await isOwnFolder(scripts))) return;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  const chats = (await readdir(scripts)).filter((name) => CHAT_ID.test(name)).map((name) => path.join(scripts, name));
  await Promise.all(
    chats.map(async (dir) => {
      if ((await isOwnFolder(dir)) && (await lstat(dir)).mtimeMs < cutoff) await rm(dir, { recursive: true, force: true });
    }),
  );
}
