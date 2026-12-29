import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { isInside } from './context/paths';
import { makeFolder } from './home';
import { contextOverflow, type Flavor, ProviderError } from './providers/types';
import type { Mode, RowTool } from './shared/protocol';
import { writeAtomic } from './transcript/writer';

// The problem log: AutomCode's own problems in one file, which the user can hand to the developer
// (HISTORY.md, "The problem log"). An entry holds only words from AutomCode's own code, numbers and the time.
// What an error says stays out, because it can quote a file, a path or a prompt.

/** Where it happened. Fixed words only, so that no caller can put a path or a prompt in here. */
export type Where =
  | `turn · ${Mode}`
  | `reply · ${Flavor} · ${Mode}`
  | `tool · ${RowTool} · ${Mode}`
  | 'model list'
  | 'undo'
  | 'compact'
  | 'compare notes'
  | 'handoff'
  | 'save chat'
  | 'attach'
  | 'document'
  | 'open chat'
  | 'default skills'
  | 'api templates'
  | 'mode instructions'
  | 'cleanup'
  | 'command'
  /** what AutomCode does with a message from the chat page */
  | 'page message'
  /** the code in the chat page */
  | 'chat page'
  /** work that nobody waits for: a promise, or the callback of a timer or a process */
  | 'background';

/** The fixed part of what JavaScript itself says: of an error's text, only a phrase from here gets into the log. */
const SAID = [
  'Cannot read properties of undefined',
  'Cannot read properties of null',
  'Cannot set properties of undefined',
  'Cannot set properties of null',
  'Cannot destructure property',
  'Cannot convert undefined or null to object',
  'is not a function',
  'is not a constructor',
  'is not iterable',
  'is not defined',
  'before initialization',
  'Assignment to constant variable',
  'Maximum call stack size exceeded',
  'Reduce of empty array',
  'Invalid array length',
  'Invalid string length',
  'Invalid count value',
  'Invalid time value',
  'Invalid regular expression',
  'Invalid URL',
  'is not valid JSON',
  'Unexpected end of JSON input',
  'circular structure',
  'Failed to execute',
];

const MAX_LINES = 8;
const MAX_ENTRIES = 200;

const HEADER = `AutomCode's own problems, the latest at the end. An entry names the
place in AutomCode's code, the kind of error, the versions and the
time. Nothing from your chats and files is in here, no model and no
address. AutomCode doesn't send this file. To hand it on, run the
command "AutomCode: Report a Problem".`;

const minute = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/** An entry starts with its time: "2026-12-26 08:19 UTC · " */
const TIME = /^\d{4}-\d\d-\d\d \d\d:\d\d UTC · /;
const EACH_ENTRY = /^(?=\d{4}-\d\d-\d\d \d\d:\d\d UTC · )/m;

async function entriesIn(file: string): Promise<string[]> {
  const text = await readFile(file, 'utf8').catch((x: NodeJS.ErrnoException) => {
    if (x.code === 'ENOENT') return '';
    throw x; // rather lose a new problem than all the older ones
  });
  return text
    .replaceAll('\r\n', '\n')
    .split(EACH_ENTRY)
    .map((entry) => entry.trim())
    .filter((entry) => TIME.test(entry));
}

/** A field of an error, when it has the form that code gives it. */
const word = (v: unknown, form: RegExp): string => (typeof v === 'string' ? (form.exec(v)?.[0] ?? '') : '');

/** AutomCode's own lines of a stack. The others are VS Code's, Node's or another extension's, which often has a dist/extension.js too. */
function ownLines(stack: string, folder: string): string[] {
  const lines: string[] = [];
  for (const line of stack.split('\n')) {
    const place = /^\s*at .*[\\/]([^\\/]+)[\\/]dist[\\/]((extension|webview)\.js:\d+:\d+)\)?$/.exec(line);
    if (!place || (place[3] === 'extension' && place[1] !== folder)) continue;
    const name = word(/^\s*at (.+?) (?:\[as .*\] )?\(/.exec(line)?.[1], /^(?:async |new )*[\w$.#<>]+(?: [\w$#]+)?$/);
    lines.push(`  at ${name || '<anonymous>'} (${place[2]})`);
  }
  return lines;
}

/** One problem as it stands in the log, without its time. `about` are the versions, `folder` is the name of the extension's folder. */
export function problemText(where: Where, e: unknown, about: string, folder: string): string {
  const x = Object(e) as Record<string, unknown>;
  const message = typeof x.message === 'string' ? x.message : '';
  const kind = [
    word(x.name, /^[A-Za-z]{0,40}(?:Error|Exception)$/) || 'Error',
    e instanceof ProviderError ? e.code : word(x.code, /^[A-Z][A-Z0-9_]{2,40}$/),
    word(x.syscall, /^[a-z]{2,12}(?= |$)/), // "spawn" of "spawn C:\…"
    typeof x.status === 'number' ? String(x.status) : '',
  ];
  // "x is not a function" becomes "… is not a function": the x stays out
  const said = SAID.find((s) => message.includes(s))?.replace(/^(?=[a-z])/, '… ');
  // the error's text stands in front of its stack and may look like a part of it
  const stack = typeof x.stack === 'string' ? x.stack : '';
  const end = stack.indexOf(message) + message.length;
  const lines = ownLines(end < message.length ? stack : stack.slice(end), folder);
  return [`${where} · ${about}`, kind.filter(Boolean).join(' ') + (said ? `: ${said}` : ''), ...lines.slice(0, MAX_LINES)].join('\n');
}

/** With these a server calls a request malformed. The others mean a key, an address, or a server that is busy or fails. */
const MALFORMED = [400, 415, 422];

/**
 * Whether AutomCode itself is behind an error that the chat already shows. A server that is off or fails, a wrong
 * key, a locked file of the user or a wrong call of the model isn't its problem. These are: a defect in its code, a
 * request that a server calls malformed, an answer it can't read, and a file in its own folder that it can't use.
 */
export function isOwnProblem(e: unknown, home: string): boolean {
  if (e instanceof ProviderError) return e.code === 'protocol' || (MALFORMED.includes(e.status ?? 0) && !contextOverflow(e.message));
  const { name, syscall, path: file } = Object(e) as NodeJS.ErrnoException;
  if (syscall) return typeof file === 'string' && isInside(file, home);
  return /^(?:Type|Range|Reference|Syntax)Error$/.test(name);
}

/** The file. A problem is in it once, with the last time it happened, and only the latest 200 stay. */
export class ProblemLog {
  /** when this window last wrote each problem, so that one in a loop doesn't write the file every time */
  private readonly written = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    /** the versions of AutomCode, VS Code and the system */
    readonly about: string,
    /** the name of the extension's folder, which tells its lines in a stack from those of other extensions */
    private readonly folder: string,
    private readonly log: (message: string) => void,
  ) {}

  /** Notes a problem. Never throws, whatever `e` is. */
  add(where: Where, e: unknown): void {
    try {
      if (/^(?:Canceled|AbortError)$/.test((Object(e) as Error).name)) return;
      const text = problemText(where, e, this.about, this.folder);
      // other code runs in the extension host and in the page too: there, only an error with AutomCode's own lines is its own
      if ((where === 'background' || where === 'chat page') && !text.includes('\n  at ')) return;
      const time = minute(Date.now());
      if (this.written.get(text) === time) return;
      this.written.set(text, time);
      this.change((entries) => [...entries.filter((entry) => entry.replace(TIME, '') !== text), `${time} UTC · ${text}`]);
    } catch {
      // an error that throws when it is read
    }
  }

  /** Deletes the problems that didn't happen again since `oldest`. */
  prune(oldest: number): void {
    // an entry starts with its time, so the older one comes first in the order of texts
    this.change((entries) => entries.filter((entry) => entry >= minute(oldest)));
  }

  /** Takes in what another log has and this one doesn't, and deletes the other. */
  takeIn(other: string): void {
    this.next(async () => {
      const theirs = await entriesIn(other);
      if (theirs.length > 0) {
        await this.rewrite((own) => {
          const last = new Map([...theirs, ...own].sort().map((entry) => [entry.replace(TIME, ''), entry]));
          return [...last.values()].sort();
        });
      }
      await rm(other, { force: true });
    });
  }

  /** Resolves once everything noted is in the file. */
  flush(): Promise<void> {
    return this.writing;
  }

  private change(edit: (entries: string[]) => string[]): void {
    this.next(() => this.rewrite(edit));
  }

  private next(step: () => Promise<void>): void {
    this.writing = this.writing.then(step).catch((x: unknown) => this.log(`Couldn't write ${this.file}: ${String(x)}`));
  }

  private async rewrite(edit: (entries: string[]) => string[]): Promise<void> {
    const entries = await entriesIn(this.file);
    const left = edit(entries).slice(-MAX_ENTRIES);
    if (left.join() === entries.join()) return;
    if (left.length === 0) return rm(this.file, { force: true });
    await makeFolder(path.dirname(this.file));
    await writeAtomic(this.file, `${[HEADER, ...left].join('\n\n')}\n`);
  }
}
