import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ChatSession } from '../src/chat/session';
import { block, CODE_MAP, Diagnostics, nameTaker, type Noted, shortened } from '../src/diagnostics';
import { logsFolder, problemsFile } from '../src/home';
import type { ChatRequest, StreamEvent } from '../src/providers/types';
import { chat, RUN, script, sent, tempDir, WINDOWS } from './diag-chat';

/** The diagnostic mode: what is in the file, and what isn't. */

const read = async (s: ChatSession): Promise<string> => readFile((await s.diagnosticsFile()) ?? 'no file', 'utf8');
/** The steps, each as [what, code, all of it]. */
const steps = (text: string): string[][] => text.split(/^## (?=\d\d:)/m).slice(1).map((s) => [s.split('\n')[0].slice(13), /^Code: (.*)$/m.exec(s)?.[1] ?? '', s]);

test('without the setting, nothing is written', async () => {
  const { session } = await chat({ root: await tempDir('project') });
  await session.send('hello', 'ask');
  assert.equal(await session.diagnosticsFile(), undefined);
});

test('a turn is there from the message to the end: the model and why, the request, the raw reply, and the place in the code of each step', async () => {
  const root = await tempDir('project');
  await writeFile(path.join(root, 'a.txt'), 'the answer is 42\n');
  const { session, settings } = await chat({ root, settings: { diagnostics: true }, decide: RUN });
  await session.send('read a.txt', 'build');
  const text = await read(session);
  const all = steps(text);
  const names = all.map(([what]) => what);
  const at = (start: string): number => names.findIndex((n) => n.startsWith(start));
  const order = ['New turn in Build', 'Model: ', 'Request 1 to ', 'Reply 1', 'Tool read_file', 'Tool read_file: done', 'Request 2 to ', 'Reply 2', 'The turn ended after '].map(at);
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), names.join('\n'));
  // each place is a function, and its file exists
  for (const [what, code] of all) for (const place of code.split(' ← ')) assert.ok(/^(?:src|test)\/\S+ · \S+/.test(place) && existsSync(place.split(' · ')[0]), `${what}: ${code}`);
  assert.match(all[at('Request 1')][1], /^src\/chat\/session\.ts · ChatSession\.callModel ← src\/agent\/loop\.ts · runTurn ← /);
  assert.match(all[at('New turn')][1], / ← src\/chat\/session\.ts · ChatSession\.turn$/, 'a step that a helper writes names who called the helper');
  assert.match(all[at('Request 1')][2], /System prompt:\n```+text\nYou are AutomCode[\s\S]*Message 1, user:\n```text\n[\s\S]*read a\.txt/);
  assert.match(all[at('Request 2')][2], /System prompt: the same as in request 1\n\nTools: the same as in request 1\n\n1 of 3 messages were sent before\./);
  assert.match(all[at('Reply 1')][2], /Tool calls as the model sent them:[\s\S]*"name": "read_file"/);
  assert.match(all[at('Tool read_file: done')][2], /the answer is 42/);

  settings.diagnostics = false;
  await session.send('read a.txt', 'build');
  assert.equal(await read(session), text, 'switched off, it stops at once');
});

test('it says why a command needed a card, how the card was answered, and which tool function showed it', async () => {
  const { session } = await chat({ root: await tempDir('project'), auto: true, settings: { diagnostics: true }, decide: () => 'reject' });
  await session.send('run git push origin main', 'build');
  const all = steps(await read(session));
  const why = all.find(([what]) => what.startsWith('May this command run'));
  assert.match(why?.[1] ?? '', /^src\/tools\/execute\.ts · runCommandTool ← /);
  assert.match(why?.[2] ?? '', /No\. Auto is on, automcode\.auto\.scope is editsAndSafeCommands\. Needs your OK: "git push" always asks\./);
  assert.match(all.find(([what]) => what === 'Card: command')?.[1] ?? '', / ← src\/tools\/execute\.ts · runCommandTool ← /);
  assert.ok(all.some(([what]) => /^Card: answered with "reject" after \d+ ms$/.test(what)));
});

test('it says that the server was busy, and that the same request went out once more', async () => {
  const { session } = await chat({ root: await tempDir('project'), settings: { diagnostics: true } });
  await session.send('a busy moment', 'ask');
  const all = steps(await read(session)).filter(([what]) => /^(?:Request|Reply)/.test(what));
  assert.deepEqual(all.map(([what]) => what.replace(/ (?:to|after) .*/, '')), ['Request 1', 'Reply 1: the server is busy', 'Request 1 once more', 'Reply 1: the server is busy', 'Request 1 once more', 'Reply 1: stop']);
  assert.match(all[1][2], /\nThe server answered 529: mock: overloaded\. AutomCode asks again in 1 s\./);
});

test('of a script it has the whole verdict', WINDOWS, async () => {
  const { session } = await chat({ settings: { diagnostics: true }, auto: true, decide: () => 'reject' });
  await session.send(script('Stop-Service Spooler -WhatIf'), 'diag');
  const why = steps(await read(session)).find(([what]) => what.startsWith('May this script run'));
  assert.match(why?.[1] ?? '', /^src\/tools\/execute\.ts · runDiagScriptTool ← /);
  assert.match(why?.[2] ?? '', /^No\. Auto is on[\s\S]*"verdict":"changing","changing":\["Stop-Service"\]/m);
});

test('each chat has its own file, next to the problem log', async () => {
  const home = await tempDir('home');
  const { session } = await chat({ home, root: await tempDir('project'), settings: { diagnostics: true } });
  await session.send('first', 'ask');
  const one = await session.diagnosticsFile();
  session.newChat();
  assert.equal(await session.diagnosticsFile(), undefined);
  await session.send('second', 'ask');
  const two = await session.diagnosticsFile();
  assert.ok(one && two && one !== two);
  assert.deepEqual([path.dirname(one), path.dirname(two)], [path.dirname(problemsFile(home)), logsFolder(home)]);
  assert.doesNotMatch(await readFile(two, 'utf8'), /The user wrote:\n```text\nfirst/);
});

async function* reply(...events: StreamEvent[]): AsyncGenerator<StreamEvent> {
  yield* events;
}
const CHAT: Noted = { id: 'c', localNotes: new Set() };
const request = (content: string): ChatRequest => ({ model: 'm', system: 'S', messages: [{ role: 'user', content }], temperature: 0, contextWindow: 1, idleMs: 1 });

test('secrets, the name of the user and the address of a server stay out, also in an error of the server', async () => {
  const folder = await tempDir('logs');
  const d = new Diagnostics(folder, () => true, 'v', () => ['llm.example.org:8000', 'llm.example.org'], assert.fail);
  const secret = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
  const file = path.join(os.homedir(), 'notes', 'a.md');
  const events = d.request(CHAT, 'x', request(`${secret} ${file} ${JSON.stringify(file)}`), reply({ type: 'done', reason: 'error', message: 'http://LLM.example.org:8000 said no' }));
  const passed: StreamEvent[] = [];
  for await (const ev of events) passed.push(ev);
  assert.equal(passed.length, 1, 'the reply is passed on');
  await d.flush();
  const text = await readFile(d.fileOf('c'), 'utf8');
  for (const no of [secret, os.homedir(), JSON.stringify(os.homedir()).slice(1, -1), 'llm.example.org', 'LLM.example.org']) assert.ok(!text.includes(no), no);
  assert.match(text, /^## \S+ Reply 1: error after \d+ ms$/m);
  assert.match(text, /^Message: http:\/\/\[server\] said no$/m);
});

test('a password stays out of a tool call and a card as well, which are there as JSON', async () => {
  const d = new Diagnostics(await tempDir('logs'), () => true, 'v', () => [], assert.fail);
  const call = { command: 'echo start\nDB_PASSWORD=hunter2hunter2\n$env:API_TOKEN = "it\'s-hunter2hunter2"; npm test' };
  const answer = reply({ type: 'tool_call', call: { id: '1', name: 'run_command', args: JSON.stringify(call) } }, { type: 'done', reason: 'tool_calls' });
  for await (const ev of d.request(CHAT, 'x', request('hi'), answer)) assert.ok(ev);
  d.note(CHAT, 'Card: command', () => block('What it says', call));
  d.note(CHAT, 'Tool write_file', () => block('Arguments', { path: 'app.yml', content: 'db:\n  user: kim\n  password: hunter2hunter2\n' }));
  d.note(CHAT, 'Tool read_file', () => block('What the model gets', `${'x'.repeat(40)}\nghp_${'hunter2hunter2'.repeat(3)}`, 60));
  await d.flush();
  const text = await readFile(d.fileOf('c'), 'utf8');
  assert.equal(text.split('echo start').length - 1, 2, 'the call and the card');
  assert.ok(!text.includes('hunter2'), text);
});

test('the name of the user goes from every spelling of their folder, and from their account', () => {
  const clean = nameTaker('C:\\Users\\Kim Example');
  for (const [text, expected] of [
    ['c:\\Users\\Kim Example\\web\\a.ts', '~\\web\\a.ts'],
    ['{"path":"C:\\\\users\\\\kim example\\\\web"}', '{"path":"~\\\\web"}'],
    ['C:/Users/Kim Example', '~'],
    ['cd "/c/Users/Kim Example/web"', 'cd "~/web"'],
    ['file:///c%3A/Users/Kim%20Example/web', 'file://~/web'],
    ['?folder=c%3A%5CUsers%5CKim%20Example%5Cweb', '?folder=~%5Cweb'],
    ['C:\\Users\\KIMEXA~1\\AppData', '~\\AppData'],
    ['\\\\localhost\\C$\\Users\\Kim Example\\web', '\\\\localhost\\~\\web'],
    ['2026-12-27_0900_open-c-users-kim-example-web.md', '2026-12-27_0900_open-~-web.md'],
    ['desk\\kim example\nDESK\\\\Kim Example', 'desk\\[user]\nDESK\\\\[user]'],
    // not theirs
    ['C:\\Users\\Public\\web, src\\app and C:\\web', 'C:\\Users\\Public\\web, src\\app and C:\\web'],
  ]) assert.equal(clean(text), expected);
  assert.equal(nameTaker('/home/kim')('/home/kim/web and /home/other/web'), '~/web and /home/other/web');
  assert.equal(nameTaker('/root')('/root/web'), '~/web');
  assert.equal(nameTaker('/')('/etc/hosts'), '/etc/hosts');
});

test('once a chat has a note that stays in the network, its file says what AutomCode did, and nothing that was written or read', async () => {
  const brain = path.join(await tempDir('brain'), 'homelab');
  await mkdir(path.join(brain, 'wiki'), { recursive: true });
  for (const [name, content] of Object.entries({
    'BRAIN.md': '---\nname: homelab\ndescription: My servers\nlocal-only: private\n---\n',
    'wiki/index.md': '# Index\n\n## Copies\n\n- [[Backups]]: when they run\n\n## Safes\n\n- [[Logins]]: where the walrus keeps them\n',
    'wiki/Backups.md': '# Backups\n\nThe backups run at 2:40 to the disk in the attic.\n',
    'wiki/Logins.md': '---\ntags: [private]\n---\n\nThey are with the walrus.\n',
  })) await writeFile(path.join(brain, name), content);
  const [root, home] = [await tempDir('project'), await tempDir('home')];
  const settings = { brains: [brain], diagnostics: true };
  const { session } = await chat({ root, home, settings });
  await session.send('Good morning', 'ask');
  const early = await read(session);
  // the model in the network gets all topics, the file only those that a server outside would get, too
  assert.match(sent(), /homelab: My servers\. Topics: Copies, Safes\./);
  assert.match(early, /homelab: My servers\. Topics: Copies\.\n/);
  assert.match(early, /\*\*It holds the chat:\*\*[\s\S]*The user wrote:\n```text\nGood morning/);
  assert.doesNotMatch(early, /Safes/);

  await session.send('read brains/homelab/wiki/Logins.md', 'ask');
  assert.match(sent(), /with the walrus/, 'the model has the note');
  /** Neither texts nor names of notes. Returns the steps. */
  const bare = (text: string): string[][] => {
    assert.match(text, /\*\*The texts are left out,\*\*/);
    for (const no of ['It holds the chat', 'walrus', 'Logins', 'Good morning', 'You are AutomCode', '```']) assert.ok(!text.includes(no), no);
    const all = steps(text);
    for (const [what, code, step] of all) assert.equal(step.trimEnd(), `${step.slice(0, 13)}${what}\n\nCode: ${code}`);
    return all;
  };
  const text = await read(session);
  const names = bare(text).map(([what]) => what);
  const before = steps(early).map(([what]) => what);
  assert.deepEqual(names.slice(0, before.length), before, 'the steps from before are still there');
  const at = (start: string): number => names.findIndex((n, i) => i >= before.length && n.startsWith(start));
  const order = ['New turn in Ask', 'Request 2 to ', 'Reply 2: tool_calls after ', 'Tool read_file', 'Tool read_file: done after ', 'Request 3 to ', 'Reply 3: stop after ', 'The turn ended after '].map(at);
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), names.join('\n'));

  // the next day, in a new window
  const day = /started (\S+)/.exec(text)?.[1] ?? '';
  await writeFile((await session.diagnosticsFile()) ?? '', text.replace(`started ${day}`, 'started 2026-01-02'));
  session.newChat();
  const later = await chat({ root, home, settings });
  const [saved] = await later.session.savedChats();
  assert.equal(await later.session.openChat(saved.file), undefined);
  await later.session.send('Good evening', 'ask');
  const last = await read(later.session);
  assert.deepEqual(bare(last).map(([what]) => what).slice(0, names.length), names);
  assert.ok(!last.includes('Good evening') && last.includes('started 2026-01-02'));
  // a chat without such a note has its texts
  later.session.newChat();
  await later.session.send('Good evening', 'ask');
  assert.match(await read(later.session), /Good evening/);
});

test('a picture is only counted, a long text is cut in the middle, and a code block in a text does not end its own', async () => {
  const d = new Diagnostics(await tempDir('logs'), () => true, 'v', () => [], assert.fail);
  const req = request('look');
  req.messages = [{ role: 'user', content: 'look', pictures: [{ mime: 'image/png', data: 'QUJDREVG', tokens: 1 }] }];
  for await (const ev of d.request(CHAT, 'x', req, reply({ type: 'text', delta: 'hi' }))) void ev;
  await d.flush();
  const text = await readFile(d.fileOf('c'), 'utf8');
  assert.match(text, /user with 1 picture\(s\)/);
  assert.ok(!text.includes('QUJDREVG'));
  assert.match(shortened('a'.repeat(50) + 'b'.repeat(50), 10), /^a{5}\n\[… 90 characters left out …\]\nb{5}$/);
  assert.equal(block('T', 'x\n```\ny'), 'T:\n````text\nx\n```\ny\n````');
});

test('a step that fails to be written is only logged, and old files go', async () => {
  const said: string[] = [];
  const folder = path.join(await tempDir('logs'), 'logs');
  const d = new Diagnostics(folder, () => true, 'v', () => [], (m) => said.push(m));
  d.note(CHAT, 'x', () => {
    throw new Error('no');
  });
  assert.match(said[0], /^A step is missing in the diagnostics: Error: no/);
  await d.prune(Date.now()); // there is no folder yet
  await mkdir(folder);
  for (const name of ['chat-old.md', 'chat-new.md', 'problems.log']) await writeFile(path.join(folder, name), name);
  for (const name of ['chat-old.md', 'problems.log']) await utimes(path.join(folder, name), new Date(0), new Date(0));
  await d.prune(Date.now() - 60_000);
  assert.deepEqual((await readdir(folder)).sort(), ['chat-new.md', 'problems.log']);

  // two windows that start at the same time clean up the same files
  for (let round = 0; round < 5; round++) {
    const old = Array.from({ length: 25 }, (_, i) => path.join(folder, `chat-${round}-${i}.md`));
    for (const file of old) await writeFile(file, 'x').then(() => utimes(file, new Date(0), new Date(0)));
    await Promise.all([d, d].map((window) => window.prune(Date.now() - 60_000)));
    assert.deepEqual((await readdir(folder)).sort(), ['chat-new.md', 'problems.log']);
  }
});

test('the files that the header points to exist', () => {
  for (const [file, what] of CODE_MAP) for (const f of [file, ...(what.match(/(?:src|examples)\/[\w./]+\w/g) ?? [])]) assert.ok(existsSync(f), f);
});
