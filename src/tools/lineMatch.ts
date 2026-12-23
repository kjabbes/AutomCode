import { Worker } from 'node:worker_threads';

/** Thrown when a regular expression takes longer than its limit on one file. */
export class SlowPatternError extends Error {
  constructor(readonly limitMs: number) {
    super(`The regular expression took longer than ${limitMs / 1000} s on one file.`);
  }
}

/** Finds the lines of a text that match. */
export interface LineMatcher {
  /** indices (from 0) of the lines of `text` that match */
  match(text: string, signal?: AbortSignal): Promise<number[]>;
  dispose(): void;
}

function matchLines(re: RegExp, text: string): number[] {
  const hits: number[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  return hits;
}

/** A plain-text query: escaped, so it can't backtrack, and fast enough to run in place. */
export function literalMatcher(re: RegExp): LineMatcher {
  return { match: async (text) => matchLines(re, text), dispose: () => undefined };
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

interface Waiting {
  id: number;
  resolve(hits: number[]): void;
  reject(e: Error): void;
}

/**
 * A pattern from the model, matched in a worker thread: one like (a+)+$ can run for hours on a
 * single line, and the extension host must not hang meanwhile. When a file takes longer than
 * `limitMs`, the worker is ended and the match fails with SlowPatternError.
 */
export class WorkerMatcher implements LineMatcher {
  private worker?: Worker;
  private waiting?: Waiting;
  private seq = 0;

  constructor(
    private readonly re: RegExp,
    private readonly limitMs = 2000,
  ) {}

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { source: this.re.source, flags: this.re.flags } });
    // an idle worker must not keep VS Code or a test run alive; a running match has its timer for that
    worker.unref();
    // a worker that was ended already must not answer for the next one
    worker.on('message', (m: { id: number; hits: number[] }) => {
      if (this.worker === worker && this.waiting?.id === m.id) this.waiting.resolve(m.hits);
    });
    worker.on('error', (e) => {
      if (this.worker === worker) this.waiting?.reject(e);
    });
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.waiting?.reject(new Error('The search worker stopped.'));
    });
    this.worker = worker;
    return worker;
  }

  match(text: string, signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) return Promise.reject(new Error('Stopped.'));
    let worker: Worker;
    try {
      worker = this.start();
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const id = ++this.seq;
    return new Promise<number[]>((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.waiting = undefined;
      };
      const timer = setTimeout(() => {
        done();
        this.dispose();
        reject(new SlowPatternError(this.limitMs));
      }, this.limitMs);
      const onAbort = (): void => {
        done();
        this.dispose();
        reject(new Error('Stopped.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting = {
        id,
        resolve: (hits) => {
          done();
          resolve(hits);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      };
      worker.postMessage({ id, text });
    });
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }
}
