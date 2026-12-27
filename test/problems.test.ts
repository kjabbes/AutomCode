import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { problemsFile } from '../src/home';
import { isOwnProblem, ProblemLog, problemText, type Where } from '../src/problems';
import { ProviderError } from '../src/providers/types';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

const FOLDER = 'visualgate.automcode-0.9.1';
const ABOUT = 'AutomCode 0.9.1 · VS Code 1.151.1 · win32 10.0.26100 x64';
const HOST = `c:\\Users\\Jane Doe\\.vscode\\extensions\\${FOLDER}\\dist\\extension.js`;
const PAGE = `https://file%2B.vscode-resource.vscode-cdn.net/c%3A/Users/Jane%20Doe/.vscode/extensions/${FOLDER}/dist/webview.js`;

const text = (e: unknown, where: Where = 'undo'): string => problemText(where, e, ABOUT, FOLDER);
/** An error with a stack as V8 writes it in Node and in the page (four spaces) or as VS Code's extension host does (a tab). */
const failure = (message: string, lines: string[], indent = '    ', E: ErrorConstructor = TypeError): Error => {
  const e = new E(message);
  e.stack = [`${e.name}: ${message}`, ...lines.map((l) => `${indent}at ${l}`)].join('\n');
  return e;
};

// ---------- one entry ----------

test('an entry has the place in AutomCode, the kind of error and the versions', () => {
  const lines = [`writeChange (${HOST}:8347:45)`, 'process.processTicksAndRejections (node:internal/process/task_queues:105:5)', `async applyChange (${HOST}:8377:19)`];
  const expected = `tool · replace_in_file · build · ${ABOUT}
TypeError: Cannot read properties of undefined
  at writeChange (extension.js:8347:45)
  at async applyChange (extension.js:8377:19)`;
  for (const indent of ['    ', '\t']) {
    assert.equal(text(failure("Cannot read properties of undefined (reading 'save')", lines, indent), 'tool · replace_in_file · build'), expected);
  }
});

test("of a stack, only AutomCode's own lines are in it, eight at most", () => {
  const lines = [
    `new Thread (${PAGE}:10:1)`,
    `Session.get status [as status] (${HOST}:11:2)`,
    `Object.run [as Jane's secret (1)] (${HOST}:12:3)`,
    `${HOST}:13:4`,
    `async ${HOST}:14:5`,
    `Array.map (<anonymous>)`,
    'async Promise.all (index 0)',
    'async open (node:internal/fs/promises:639:25)',
    'Jane (c:\\Users\\Jane Doe\\.vscode\\extensions\\acme.other-1.0.0\\dist\\extension.js:15:6)',
    'Jane (c:\\Users\\Jane Doe\\my-app\\src\\main.js:16:7)',
    `Jane's own (${HOST}:17:8)`,
    `Session.#ask (${HOST}:18:9)`,
    ...[1, 2, 3].map((n) => `last (${HOST}:19:${n})`),
  ];
  assert.deepEqual(text(failure('x', lines)).split('\n').slice(2), [
    '  at new Thread (webview.js:10:1)',
    '  at Session.get status (extension.js:11:2)',
    '  at Object.run (extension.js:12:3)',
    '  at <anonymous> (extension.js:13:4)',
    '  at <anonymous> (extension.js:14:5)',
    '  at <anonymous> (extension.js:17:8)',
    '  at Session.#ask (extension.js:18:9)',
    '  at last (extension.js:19:1)',
  ]);
});

test('a long text in an error costs no time', () => {
  const started = Date.now();
  const e = failure('x'.repeat(300_000), [`f (${HOST}:1:2)`]);
  e.message = 'changed afterwards, so the long line is still in the stack';
  assert.match(text(e), /\n  at f \(extension\.js:1:2\)$/);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

test('system errors keep their code and what was tried, replies their number', () => {
  const system = Object.assign(new Error("EPERM: operation not permitted, open 'C:\\Users\\Jane\\a.txt'"), { code: 'EPERM', syscall: 'open', path: 'C:\\Users\\Jane\\a.txt' });
  const spawn = Object.assign(new Error('spawn C:\\Users\\Jane\\tool.exe ENOENT'), { code: 'ENOENT', syscall: 'spawn C:\\Users\\Jane\\tool.exe' });
  const kind = (e: unknown): string => text(e).split('\n')[1];
  assert.equal(kind(system), 'Error EPERM open');
  assert.equal(kind(spawn), 'Error ENOENT spawn');
  assert.equal(kind(new ProviderError('The server answered 400: Jane', 'http', 400)), 'ProviderError http 400');
  assert.equal(kind(new ProviderError("llm.example.com sent something that isn't JSON.", 'protocol')), 'ProviderError protocol');
  assert.equal(kind(new DOMException("Failed to execute 'x' on 'Node': Jane", 'NotFoundError')), 'NotFoundError: Failed to execute');
  for (const e of ['Jane', undefined, null, 42, {}, { name: 'Jane', message: 'Jane', code: 'jane', status: 'Jane' }]) assert.equal(kind(e), 'Error');
});

test('nothing private gets into an entry, wherever an error holds it', () => {
  const secrets = ['JaneDoe', 'C:\\Users\\JaneDoe\\taxes.xlsx', '/home/janedoe/taxes.ods', 'delete all JaneDoe files', 'ghp_1234567890abcdefghijABCDEFGHIJ1234', 'https://llm.janedoe.example/v1', 'JaneDoe:7b', 'jane@example.com'];
  const leaks = /jane|taxes|ghp_|example/i;
  const pick = <T>(list: readonly T[], n: number): T => list[n % list.length];
  let seed = 7;
  const random = (): number => (seed = (seed * 48271) % 2147483647);
  for (let i = 0; i < 3000; i++) {
    const s = pick(secrets, random());
    const said = pick(["Cannot read properties of undefined (reading '§')", '§ is not a function', "Unexpected token '§', \"§\" is not valid JSON", "ENOENT: no such file or directory, open '§'", 'spawn § ENOENT', '§', `x\n    at § (${HOST}:1:2)\n§`], random()).replaceAll('§', () => s);
    // never as a function's name: that comes from AutomCode's code, which gives no function a name from data
    const user = `C:\\Users\\§ (1)\\.vscode\\extensions\\${FOLDER}\\dist\\extension.js:1:2`;
    const line = pick([`f [as §] (${HOST}:1:2)`, user, `async ${user}`, `f (${user})`, 'f (§/dist/extension.js:1:2)', '§/dist/extension.js:3:4'], random()).replaceAll('§', () => s);
    const e = Object.assign(failure(said, [line, `f (${HOST}:5:6)`], pick(['    ', '\t'], random())), {
      name: pick(['TypeError', s, `${s} Error`], random()),
      code: pick(['ENOENT', s, undefined, 42], random()),
      syscall: pick(['open', `spawn ${s}`, s, undefined], random()),
      status: pick([400, s, undefined], random()),
      path: s,
      dest: s,
      cause: new Error(s),
    });
    const entry = text(e);
    assert.doesNotMatch(entry, leaks, JSON.stringify({ said, line, name: e.name, code: e.code, syscall: e.syscall }));
    assert.match(entry, /\(extension\.js:5:6\)$/);
  }
});

// ---------- which errors count ----------

test("AutomCode's own problems are defects, requests a server calls malformed, answers it can't read and files in its own folder", () => {
  const home = path.join(tmpdir(), '.automcode');
  const file = (p: string): Error => Object.assign(new Error('EBUSY'), { code: 'EBUSY', syscall: 'open', path: p });
  const own: unknown[] = [
    new TypeError('x'),
    new RangeError('x'),
    new ReferenceError('x'),
    new SyntaxError('x'),
    new ProviderError('no JSON', 'protocol'),
    ...[400, 415, 422].map((n) => new ProviderError(`The server answered ${n}: unknown field`, 'http', n)),
    file(path.join(home, 'projects', 'web-1a2b3c', 'chats', 'a.json')),
  ];
  const others: unknown[] = [
    new ProviderError('off', 'unreachable'),
    new ProviderError('slow', 'timeout'),
    new ProviderError('not allowed', 'blocked'),
    new ProviderError('cloud model', 'refused-model'),
    ...[401, 403, 404, 408, 413, 429, 500, 502, 503, 504].map((n) => new ProviderError(`The server answered ${n}`, 'http', n)),
    new ProviderError('the model crashed', 'http'),
    new ProviderError("The server answered 400: this model's maximum context length is 4096 tokens", 'http', 400),
    file(path.join(tmpdir(), 'web', 'locked.txt')),
    file(`${home}-other${path.sep}a.txt`),
    Object.assign(new Error('spawn pwsh ENOENT'), { code: 'ENOENT', syscall: 'spawn pwsh' }),
    new Error('The model sent an empty reply.'),
    undefined,
    'text',
  ];
  for (const e of own) assert.equal(isOwnProblem(e, home), true, String(e));
  for (const e of others) assert.equal(isOwnProblem(e, home), false, String(e));
});

// ---------- the file ----------

async function open(t: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), 'automcode-problems-'));
  temps.push(home);
  const now = new Date('2026-12-26T08:19:30Z').getTime();
  t.mock.timers.enable({ apis: ['Date'], now });
  const file = problemsFile(home);
  const said: string[] = [];
  /** each one is a window of VS Code */
  const window = (about = ABOUT): ProblemLog => new ProblemLog(file, about, FOLDER, (m) => said.push(m));
  const read = async (): Promise<string> => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
  const entries = async (): Promise<string[]> => (await read()).trimEnd().split('\n\n').slice(1);
  return { file, said, window, read, entries, later: (minutes: number) => t.mock.timers.setTime(now + minutes * 60_000) };
}
const defect = (line: number): Error => failure("Cannot read properties of undefined (reading 'save')", [`f (${HOST}:${line}:1)`]);

test('the file says what it is, and has the latest problem at the end', async (t) => {
  const { window, read, later } = await open(t);
  const log = window();
  log.add('undo', defect(1));
  later(2);
  log.add('turn · build', defect(2));
  await log.flush();
  assert.equal(await read(), `AutomCode's own problems, the latest at the end. An entry names the
place in AutomCode's code, the kind of error, the versions and the
time. Nothing from your chats and files is in here, no model and no
address. AutomCode doesn't send this file. To hand it on, run the
command "AutomCode: Report a Problem".

2026-12-26 08:19 UTC · undo · ${ABOUT}
TypeError: Cannot read properties of undefined
  at f (extension.js:1:1)

2026-12-26 08:21 UTC · turn · build · ${ABOUT}
TypeError: Cannot read properties of undefined
  at f (extension.js:2:1)
`);
});

test('the same problem is in it once, with the last time it happened, also from another window', async (t) => {
  const { window, entries, later } = await open(t);
  const [one, two] = [window(), window()];
  one.add('undo', defect(1));
  one.add('undo', defect(2));
  await one.flush();
  later(5);
  one.add('undo', defect(1));
  await one.flush();
  const heads = async (): Promise<string[]> => (await entries()).map((e) => `${e.slice(11, 16)} ${/js:\d+/.exec(e)?.[0]}`);
  assert.deepEqual(await heads(), ['08:19 js:2', '08:24 js:1']);
  later(9);
  two.add('undo', defect(2));
  await two.flush();
  assert.deepEqual(await heads(), ['08:24 js:1', '08:28 js:2']);
  // after an update the lines are others, so it counts as a new one
  const updated = window(ABOUT.replace('0.9.1', '0.9.2'));
  updated.add('undo', defect(2));
  await updated.flush();
  assert.equal((await entries()).length, 3);
});

test('a problem in a loop writes the file once a minute', async (t) => {
  const { window, file, entries, later } = await open(t);
  const log = window();
  for (let i = 0; i < 1000; i++) log.add('undo', defect(1));
  await log.flush();
  await rm(file);
  for (let i = 0; i < 1000; i++) log.add('undo', defect(1));
  await log.flush();
  assert.deepEqual(await readdir(path.dirname(file)), [], 'nothing written again');
  later(1);
  log.add('undo', defect(1));
  await log.flush();
  assert.equal((await entries()).length, 1);
});

test('only the latest 200 problems stay', async (t) => {
  const { window, entries } = await open(t);
  const log = window();
  for (let i = 1; i <= 205; i++) log.add('undo', defect(i));
  await log.flush();
  const all = await entries();
  assert.deepEqual([all.length, /js:\d+/.exec(all[0])?.[0], /js:\d+/.exec(all[199])?.[0]], [200, 'js:6', 'js:205']);
});

test('a problem that did not happen again for a while goes, and with the last one the file', async (t) => {
  const { window, file, read, entries, later } = await open(t);
  const log = window();
  const start = Date.now();
  const prune = async (minutes: number): Promise<void> => {
    log.prune(start + minutes * 60_000);
    await log.flush();
  };
  await prune(0);
  await assert.rejects(readdir(path.dirname(file)), /ENOENT/, 'nothing is created');
  log.add('undo', defect(1));
  log.add('undo', defect(2));
  later(60);
  log.add('undo', defect(1));
  await log.flush();
  // nothing is too old: the file stays as the user left it
  const own = `${(await entries()).join('\n\n')}\n\n\n`;
  await writeFile(file, own);
  await prune(0);
  assert.equal(await read(), own);
  await prune(1);
  assert.deepEqual((await entries()).map((e) => `${e.slice(11, 16)} ${/js:\d+/.exec(e)?.[0]}`), ['09:19 js:1']);
  assert.match(await read(), /^AutomCode's own problems/);
  await prune(61);
  assert.deepEqual(await readdir(path.dirname(file)), []);
  log.add('undo', defect(3));
  await log.flush();
  assert.equal((await entries()).length, 1);
});

test('the log of a version before is taken in: each problem once with its last time, in their order', async (t) => {
  const { window, file, read, entries, later } = await open(t);
  const log = window();
  const other = path.join(path.dirname(path.dirname(file)), 'problems.log');
  const take = async (): Promise<string[]> => {
    log.takeIn(other);
    await log.flush();
    return (await entries()).map((e) => `${e.slice(11, 16)} ${/js:\d+/.exec(e)?.[0]}`);
  };
  log.add('undo', defect(1));
  log.add('undo', defect(2));
  await log.flush();
  const mine = await read();
  await take();
  assert.equal(await read(), mine, 'there is no other log');

  // a window that still runs that version writes it again
  later(60);
  const before = new ProblemLog(other, ABOUT, FOLDER, () => undefined);
  before.add('undo', defect(1));
  before.add('undo', defect(3));
  await before.flush();
  later(120);
  log.add('undo', defect(4));
  await log.flush();
  assert.deepEqual(await take(), ['08:19 js:2', '09:19 js:1', '09:19 js:3', '10:19 js:4']);
  await assert.rejects(readFile(other), /ENOENT/);
  assert.match(await read(), /^AutomCode's own problems/);

  // it stays when the log can't be written
  before.add('undo', defect(5));
  await before.flush();
  await rm(file);
  await mkdir(file);
  log.takeIn(other);
  await log.flush();
  assert.match(await readFile(other, 'utf8'), /js:5/);
});

test('the user can shorten the file, write into it or delete it', async (t) => {
  const { window, file, read, entries } = await open(t);
  const log = window();
  log.add('undo', defect(1));
  log.add('undo', defect(2));
  await log.flush();
  // without the text at the top, with a note behind the first problem and Windows line ends
  const [first, second] = await entries();
  await writeFile(file, `${first}\nThis one happens each morning.\n\nReally.\n\n${second}\n`.replaceAll('\n', '\r\n'));
  log.add('undo', defect(3));
  await log.flush();
  const kept = await read();
  assert.match(kept, /^AutomCode's own problems/);
  assert.ok(kept.includes(`${first}\nThis one happens each morning.\n\nReally.\n\n${second}\n\n2026`), kept);
  await writeFile(file, 'something else');
  log.add('undo', defect(4));
  await log.flush();
  assert.equal((await entries()).length, 1);
  await rm(path.dirname(file), { recursive: true });
  log.add('undo', defect(5));
  await log.flush();
  assert.equal((await entries()).length, 1);
});

test("a stopped step is no problem, and in the background only an error with AutomCode's own lines", async (t) => {
  const { window, entries } = await open(t);
  const log = window();
  const named = (name: string): Error => Object.assign(defect(1), { name });
  log.add('turn · ask', named('Canceled'));
  log.add('command', named('AbortError'));
  const other = failure('x is not a function', ['run (c:\\ext\\acme.other-1.0.0\\dist\\extension.js:1:1)']);
  log.add('background', other);
  log.add('chat page', other);
  log.add('chat page', { name: 'TypeError', message: 'x is not a function', stack: `TypeError: x is not a function\n    at Thread.add (${PAGE}:7:8)` });
  log.add('chat page', { name: 'TypeError', message: 7, stack: { at: 'x' } });
  log.add('chat page', undefined);
  await log.flush();
  assert.deepEqual(await entries(), [`2026-12-26 08:19 UTC · chat page · ${ABOUT}\nTypeError: … is not a function\n  at Thread.add (webview.js:7:8)`]);
});

test('noting a problem never makes another one', async (t) => {
  const { window, file, said, entries } = await open(t);
  const log = window();
  const nasty = {
    get name(): string {
      throw new Error('no');
    },
  };
  log.add('command', nasty);
  log.add('command', new Proxy({}, { get: () => { throw new Error('no'); } }));
  await log.flush();
  assert.deepEqual(said, []);
  // a folder in place of the file: it can't be read, so it isn't written either
  await mkdir(file, { recursive: true });
  log.add('undo', defect(1));
  await log.flush();
  assert.equal(said.length, 1);
  assert.match(said[0], /^Couldn't write .*problems\.log: Error: E/);
  await rm(file, { recursive: true });
  log.add('undo', defect(2));
  await log.flush();
  assert.equal((await entries()).length, 1, 'the next one is written again');
});

test('while the file is locked, the problems in it stay', async (t) => {
  const { window, said, entries } = await open(t);
  const log = window();
  log.add('undo', defect(1));
  await log.flush();
  const locked = t.mock.method(fs, 'readFile', () => Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })));
  syncBuiltinESMExports();
  log.add('undo', defect(2));
  await log.flush();
  locked.mock.restore();
  syncBuiltinESMExports();
  assert.match(said.join(), /^Couldn't write .*EBUSY/);
  assert.deepEqual((await entries()).map((e) => /js:\d+/.exec(e)?.[0]), ['js:1']);
});
