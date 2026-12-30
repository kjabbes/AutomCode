import { readFile, rename, unlink, writeFile } from 'node:fs/promises';

let writes = 0;

/**
 * Writes the whole file to a temporary file next to it, then moves it into place, so a reader never sees half of it, also when
 * several write it at the same time. Where the move fails (a scanner holding the file), it writes in place, unless another one
 * has just moved the same there.
 */
export async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}-${++writes}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file);
  } catch {
    await unlink(tmp).catch(() => undefined);
    if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) await writeFile(file, text, 'utf8');
  }
}

/**
 * A file that is rendered again and rewritten after each step (a short pause collects bursts,
 * such as a streaming reply). Writes run one after another, so the newest text always wins.
 */
export class RecordFile {
  private path?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private dirty = false;
  private chain: Promise<void> = Promise.resolve();
  /** resolves with the file's path once it exists, or undefined when it couldn't be created */
  readonly ready: Promise<string | undefined>;

  constructor(
    claim: Promise<string>,
    private readonly render: () => string,
    private readonly log: (message: string, error?: unknown) => void,
    private readonly delayMs = 400,
  ) {
    this.ready = claim.then(
      (p) => (this.path = p),
      (e: unknown) => {
        log(`Couldn't save the chat: ${e instanceof Error ? e.message : String(e)}`, e);
        return undefined;
      },
    );
  }

  /** The path, once the file exists. */
  get file(): string | undefined {
    return this.path;
  }

  /** Something changed: write soon. */
  touch(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.delayMs);
    this.timer.unref?.();
  }

  /** Writes now if anything changed; resolves once the file is on disk. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return this.chain;
    this.dirty = false;
    this.chain = this.chain.then(async () => {
      const file = await this.ready;
      if (!file) return;
      try {
        await writeAtomic(file, this.render());
      } catch (e) {
        this.log(`Couldn't write ${file}: ${e instanceof Error ? e.message : String(e)}`, e);
      }
    });
    return this.chain;
  }
}
