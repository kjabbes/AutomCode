import { Worker } from 'node:worker_threads';

/** Thrown when a regular expression takes longer than its limit on one file. */
export class SlowPatternError extends Error {
  constructor(readonly limitMs: number) {
    super(`The regular expression took longer than ${limitMs / 1000} s on one file.`);
  }
}

/** The indices (from 0) of the lines of `text` that `re` matches. A plain-text query is escaped, so it can't backtrack and runs in place. */
export function matchLines(re: RegExp, text: string): number[] {
  const hits: number[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  return hits;
}

/**
 * Runs in the worker. The pattern comes as data, never as code. A string and not a function, so
 * the bundler leaves its require alone.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const re = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', ({ id, text }) => {
  const lines = text.split('\\n');
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  parentPort.postMessage({ id, hits });
});
`;

/**
 * A pattern from the model, matched in a worker thread: one like (a+)+$ can run for hours on a
 * single line, and the extension host must not hang meanwhile. One worker serves one search. When
 * a file takes longer than `limitMs`, on Stop, or when the worker fails, the worker ends, and that
 * match and every later one fail: the search stops there.
 */
export class WorkerMatcher {
  private readonly worker: Worker;
  private pending?: { id: number; resolve(hits: number[]): void; reject(e: Error): void };
  private ended?: Error;
  private seq = 0;

  constructor(
    re: RegExp,
    private readonly limitMs = 2000,
  ) {
    this.worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { source: re.source, flags: re.flags } });
    // an idle worker must not keep VS Code or a test run alive; a running match has its timer for that
    this.worker.unref();
    this.worker.on('message', (m: { id: number; hits: number[] }) => {
      if (this.pending?.id === m.id) this.pending.resolve(m.hits);
    });
    this.worker.on('error', (e) => this.end(e));
    this.worker.on('exit', () => this.end(new Error('The search worker stopped.')));
  }

  private end(why: Error): void {
    this.ended ??= why;
    this.pending?.reject(why);
    void this.worker.terminate();
  }

  match(text: string, signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) return Promise.reject(new Error('Stopped.'));
    if (this.ended) return Promise.reject(this.ended);
    const id = ++this.seq;
    return new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => this.end(new SlowPatternError(this.limitMs)), this.limitMs);
      const onAbort = (): void => this.end(new Error('Stopped.'));
      signal?.addEventListener('abort', onAbort, { once: true });
      const settle = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending = undefined;
      };
      this.pending = {
        id,
        resolve: (hits) => {
          settle();
          resolve(hits);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
      };
      this.worker.postMessage({ id, text });
    });
  }

  dispose(): void {
    this.end(new Error('The search is over.'));
  }
}
