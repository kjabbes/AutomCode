import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { PageRequest, Shots } from './scan';
import type { DocumentFormat, Reading } from './text';
import type { Task } from './worker';

/** The thread itself stops sooner, with what it has read (Room in text.ts). This is for a document that hangs it. */
const LIMIT_MS = 60_000;
const MAX_MEMORY_MB = 1536;
/** The texts of the latest documents stay in memory, up to this many characters. */
const KEPT_CHARS = 20_000_000;

const CANT = "AutomCode can't read it.";

/** What a file is known by, wherever it is and whatever its name is. */
export const idOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 16);

/** Waits for `work`, but no longer than until `signal`. The work goes on for the next one who asks. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | { why: string }> {
  if (!signal) return work;
  return new Promise((resolve) => {
    const stop = (): void => resolve({ why: 'Stopped.' });
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    void work.then((r) => {
      signal.removeEventListener('abort', stop);
      resolve(r);
    });
  });
}

/**
 * Reads documents, one after the other, each in a thread of its own: a large or damaged one can't hold up VS Code, and the
 * library for PDFs takes no memory while nobody needs it. The same file is read once.
 */
export class DocumentReader {
  private readonly known = new Map<string, { reading: Promise<Reading>; chars: number }>();
  private last: Promise<unknown> = Promise.resolve();

  /** `file`: the script of the thread (worker.ts). `problem` hears what is AutomCode's own fault. */
  constructor(
    private readonly file: string,
    private readonly problem: (e: Error) => void = () => undefined,
    private readonly limitMs = LIMIT_MS,
  ) {}

  /** The text of a document, or why there is none. */
  read(data: Buffer, format: DocumentFormat, signal?: AbortSignal): Promise<Reading> {
    const key = idOf(data);
    let entry = this.known.get(key);
    this.known.delete(key); // the latest one is at the end
    if (!entry) {
      // what went wrong in the thread may work the next time
      const reading = this.next<Reading>(data, { format }, () => this.known.delete(key));
      entry = { reading, chars: 0 };
      void reading.then((r) => this.keep(key, 'text' in r ? r.text.length : 0));
    }
    this.known.set(key, entry);
    return unlessStopped(entry.reading, signal);
  }

  /** Pictures of a page that is one itself, for a model that sees, or why there are none. */
  picture(data: Buffer, page: PageRequest, signal?: AbortSignal): Promise<Shots> {
    return unlessStopped(this.next<Shots>(data, page), signal);
  }

  /** Forgets the documents that nobody asked for lately, when all together take too much room. */
  private keep(key: string, chars: number): void {
    const entry = this.known.get(key);
    if (entry) entry.chars = chars;
    let all = [...this.known.values()].reduce((n, e) => n + e.chars, 0);
    for (const [old, e] of this.known) {
      if (all <= KEPT_CHARS || old === key) return;
      this.known.delete(old);
      all -= e.chars;
    }
  }

  /** Starts a thread for a file once the ones before it have ended. `failed`: it didn't come to an end by itself. */
  private next<T extends Reading | Shots>(data: Buffer, task: Task, failed: () => void = () => undefined): Promise<T> {
    const done = this.last.then(() => this.start<T>(data, task, failed));
    this.last = done;
    return done;
  }

  private start<T extends Reading | Shots>(data: Buffer, task: Task, failed: () => void): Promise<T> {
    return new Promise((resolve) => {
      // without the variables of the system, where keys can be
      const worker = new Worker(this.file, { workerData: { data, task }, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB } });
      const end = (result: T | { why: string }): void => {
        clearTimeout(timer);
        resolve(result as T);
        void worker.terminate();
      };
      const fail = (why: string): void => {
        failed();
        end({ why });
      };
      const timer = setTimeout(() => fail('Reading it takes too long.'), this.limitMs);
      worker.on('message', (result: T) => {
        if ('bug' in result && result.bug) this.problem(Object.assign(new Error('A document could not be read'), { stack: result.bug }));
        end(result);
      });
      worker.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'ERR_WORKER_OUT_OF_MEMORY') return end({ why: 'It is too large.' });
        this.problem(e);
        fail(CANT);
      });
      worker.on('exit', () => end({ why: CANT }));
    });
  }
}
