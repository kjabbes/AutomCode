import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonical, IS_WINDOWS, isInside } from '../context/paths';
import { slugify } from '../transcript/slug';

const KEEP_DAYS = 7;
const CHAT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** All chat folders are in here. Nothing outside it is ever deleted. */
const rootIn = (tmp: string): string => path.join(tmp, 'automcode');

/** A real folder, not a link to one, and the user's own: outside Windows the temp folder is shared. */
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
 * The folder of one chat in the temp folder, `<tmp>/automcode/<chat id>/` (ARCHITECTURE.md, section 11).
 * Diag's scripts run in it, and their output is kept next to them. It is created when it is first needed.
 */
export class ChatFolder {
  readonly dir: string;
  private count = 0;

  constructor(tmp: string) {
    let real = tmp;
    try {
      real = realpathSync.native(tmp); // %TEMP% can hold an 8.3 short name
    } catch {
      // create() makes it
    }
    this.dir = path.join(rootIn(real), randomUUID());
  }

  /** Creates the folder, again if a cleaner removed it. */
  async create(): Promise<void> {
    for (const dir of [path.dirname(this.dir), this.dir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await isOwnFolder(dir))) throw new Error(`${dir} is a link or belongs to someone else, so AutomCode doesn't use it.`);
      if (!IS_WINDOWS) await chmod(dir, 0o700);
    }
  }

  /** True for the folder and everything in it, but not for what a link in it leads to. */
  async holds(p: string): Promise<boolean> {
    return isInside(await canonical(p), await canonical(this.dir));
  }

  /** Writes a script as `01-<slug>.ps1` (`.sh` outside Windows), with the next free number. */
  async save(purpose: string, script: string): Promise<SavedScript> {
    await this.create();
    const slug = slugify(purpose, 'script');
    for (;;) {
      const stem = path.join(this.dir, `${String(++this.count).padStart(2, '0')}-${slug}`);
      const file = stem + (IS_WINDOWS ? '.ps1' : '.sh');
      try {
        // without the BOM, Windows PowerShell 5.1 reads the file as ANSI, which breaks umlauts
        await writeFile(file, (IS_WINDOWS ? '\uFEFF' : '') + script, { flag: 'wx', mode: 0o600 });
        return { file, output: `${stem}.out.txt` };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }
}

/** Deletes the folders of chats older than a week. A link is never followed, and anything else in there stays. */
export async function pruneChatFolders(tmp: string): Promise<void> {
  const root = rootIn(tmp);
  if (!(await isOwnFolder(root))) return;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  const chats = (await readdir(root)).filter((name) => CHAT_ID.test(name)).map((name) => path.join(root, name));
  await Promise.all(
    chats.map(async (dir) => {
      if ((await isOwnFolder(dir)) && (await lstat(dir)).mtimeMs < cutoff) await rm(dir, { recursive: true, force: true });
    }),
  );
}
