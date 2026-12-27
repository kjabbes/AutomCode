import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ChatSession } from '../src/chat/session';
import { block, CODE_MAP, Diagnostics, shortened } from '../src/diagnostics';
import { logsFolder, problemsFile } from '../src/home';
import type { ChatRequest, StreamEvent } from '../src/providers/types';
import { chat, RUN, script, tempDir, WINDOWS } from './diag-chat';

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
  // the function is named, and the file exists
  for (const [what, code] of all) assert.ok(existsSync(code.split(' · ')[0]) && /^src\/\S+ · \S+/.test(code), `${what}: ${code}`);
  assert.match(all[at('Request 1')][1], /^src\/chat\/session\.ts · .*callModel$/);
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
  assert.equal(why?.[1], 'src/tools/execute.ts · runCommandTool');
  assert.match(why?.[2] ?? '', /No\. Auto is on, automcode\.auto\.scope is editsAndSafeCommands\. Needs your OK: "git push" always asks\./);
  assert.equal(all.find(([what]) => what === 'Card: command')?.[1], 'src/tools/execute.ts · runCommandTool');
  assert.ok(all.some(([what]) => /^Card: answered with "reject" after \d+ ms$/.test(what)));
});

test('of a script it has the whole verdict', WINDOWS, async () => {
  const { session } = await chat({ settings: { diagnostics: true }, auto: true, decide: () => 'reject' });
  await session.send(script('Stop-Service Spooler -WhatIf'), 'diag');
  const why = steps(await read(session)).find(([what]) => what.startsWith('May this script run'));
  assert.equal(why?.[1], 'src/tools/execute.ts · runDiagScriptTool');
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
const request = (content: string): ChatRequest => ({ model: 'm', system: 'S', messages: [{ role: 'user', content }], temperature: 0, contextWindow: 1, idleMs: 1 });

test('secrets, the name of the user and the address of a server stay out, also in an error of the server', async () => {
  const folder = await tempDir('logs');
  const d = new Diagnostics(folder, () => true, 'v', () => ['llm.example.org:8000', 'llm.example.org'], assert.fail);
  const secret = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
  const file = path.join(os.homedir(), 'notes', 'a.md');
  const events = d.request('c', 'x', request(`${secret} ${file} ${JSON.stringify(file)}`), reply({ type: 'done', reason: 'error', message: 'http://llm.example.org:8000 said no' }));
  const passed: StreamEvent[] = [];
  for await (const ev of events) passed.push(ev);
  assert.equal(passed.length, 1, 'the reply is passed on');
  await d.flush();
  const text = await readFile(d.fileOf('c'), 'utf8');
  for (const no of [secret, os.homedir(), JSON.stringify(os.homedir()).slice(1, -1), 'llm.example.org']) assert.ok(!text.includes(no), no);
  assert.match(text, /End: error: http:\/\/\[server\] said no/);
});

test('a picture is only counted, a long text is cut in the middle, and a code block in a text does not end its own', async () => {
  const d = new Diagnostics(await tempDir('logs'), () => true, 'v', () => [], assert.fail);
  const req = request('look');
  req.messages = [{ role: 'user', content: 'look', pictures: [{ mime: 'image/png', data: 'QUJDREVG', tokens: 1 }] }];
  for await (const ev of d.request('c', 'x', req, reply({ type: 'text', delta: 'hi' }))) void ev;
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
  d.note('a', 'x', () => {
    throw new Error('no');
  });
  assert.match(said[0], /^A step is missing in the diagnostics: Error: no/);
  await d.prune(Date.now()); // there is no folder yet
  await mkdir(folder);
  for (const name of ['chat-old.md', 'chat-new.md', 'problems.log']) await writeFile(path.join(folder, name), name);
  for (const name of ['chat-old.md', 'problems.log']) await utimes(path.join(folder, name), new Date(0), new Date(0));
  await d.prune(Date.now() - 60_000);
  assert.deepEqual((await readdir(folder)).sort(), ['chat-new.md', 'problems.log']);
});

test('the files that the header points to exist', () => {
  for (const [file, what] of CODE_MAP) for (const f of [file, ...(what.match(/(?:src|examples)\/[\w./]+\w/g) ?? [])]) assert.ok(existsSync(f), f);
});
