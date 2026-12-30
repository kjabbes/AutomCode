import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { heldIn } from '../src/brains/gate';
import { projectFolder } from '../src/home';
import { MASK } from '../src/secrets/filter';
import type { ThreadItem, ToolItem } from '../src/shared/protocol';
import { conversationText, renderHandoff } from '../src/transcript/handoff';
import { handoffDir, RecordRoot, recordRoot, transcriptsDir } from '../src/transcript/location';
import { closeFences, RecordMeta, renderTranscript, SessionRecord } from '../src/transcript/record';
import { claimFile, clock, day, fileStamp, slugify } from '../src/transcript/slug';
import { RecordFile, writeAtomic } from '../src/transcript/writer';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-records-'));
  temps.push(dir);
  return dir;
}

const SECRET = 'ghp_1234567890abcdefghijABCDEFGHIJ1234';

// ---------- names ----------

test('a slug keeps five words of the first prompt, in ASCII', () => {
  assert.equal(slugify('Fix the login bug in AuthService, please'), 'fix-the-login-bug-in');
  assert.equal(slugify('Größe der Übersicht ändern'), 'groesse-der-uebersicht-aendern');
  assert.equal(slugify('A\u0308nderung im Menu\u0308'), 'aenderung-im-menue', 'also when a letter and its dots are two characters, as macOS writes them');
  assert.equal(slugify('Café crème brûlée for Søren'), 'cafe-creme-brulee-for-soren');
  assert.equal(slugify('  --  Refactor   src/utils.ts!  '), 'refactor-src-utils-ts');
});

test('a slug stays within 40 characters and falls back to "session"', () => {
  assert.equal(slugify('internationalization localization configuration'), 'internationalization-localization');
  assert.equal(slugify('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(slugify('¿¡!?'), 'session');
  assert.equal(slugify('日本語のテスト'), 'session');
  assert.equal(slugify(''), 'session');
});

test('a secret in the first prompt never reaches the file name', () => {
  const slug = slugify(`${SECRET} push it`);
  assert.equal(slug, 'ghp-masked-push-it');
  assert.doesNotMatch(slug, /1234567890/);
});

test('file names start with the local date and time', () => {
  const d = new Date(2026, 0, 5, 9, 7);
  assert.equal(fileStamp(d), '2026-01-05_0907');
  assert.equal(day(d), '2026-01-05');
  assert.equal(clock(d), '09:07');
});

test('a taken name gets -2, -3, and the folder is created', async () => {
  const dir = path.join(await tempDir(), 'deep', 'transcripts');
  const stem = '2026-12-23_1430_fix-the-bug';
  const files = [await claimFile(dir, stem), await claimFile(dir, stem), await claimFile(dir, stem)];
  assert.deepEqual(
    files.map((f) => path.basename(f)),
    [`${stem}.md`, `${stem}-2.md`, `${stem}-3.md`],
  );
  assert.equal(await readFile(files[0], 'utf8'), '');
  // two windows at the same minute never get the same file
  const both = await Promise.all([claimFile(dir, 'same'), claimFile(dir, 'same')]);
  assert.notEqual(both[0], both[1]);
  assert.equal((await readdir(dir)).length, 5);
});

// ---------- where they go ----------

test('transcripts go to the folder from the settings, else to the project in AutomCode\'s own folder', () => {
  const a = path.join(tmpdir(), 'ws-a');
  const home = path.join(tmpdir(), 'home');
  const fixed = path.join(tmpdir(), 'fixed');
  const own = (project?: string): RecordRoot => ({ dir: projectFolder(home, project), place: 'home' });
  assert.deepEqual(recordRoot({ folder: fixed, project: a, home }), { dir: fixed, place: 'setting' });
  assert.deepEqual(recordRoot({ folder: '', project: a, home }), own(a));
  assert.deepEqual(recordRoot({ folder: 'relative/dir', project: a, home }), own(a));
  assert.deepEqual(recordRoot({ folder: '', project: undefined, home }), own());
  assert.equal(transcriptsDir(own(a)), path.join(projectFolder(home, a), 'transcripts'));
  assert.equal(handoffDir(own(a)), path.join(projectFolder(home, a), 'handoff'));
});

// ---------- writing ----------

test('a file is replaced whole, without a temporary file left behind', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'a.md');
  await writeAtomic(file, 'first');
  await writeAtomic(file, 'second');
  assert.equal(await readFile(file, 'utf8'), 'second');
  assert.deepEqual(await readdir(dir), ['a.md']);
});

test('while several write the same file at the same time, a reader always finds the whole of it', async () => {
  const dir = await tempDir();
  const text = '*.pem -diff\n'.repeat(500);
  const writeAndRead = async (name: string): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await writeAtomic(path.join(dir, name), text);
      assert.ok((await readFile(path.join(dir, name), 'utf8')) === text, 'from half a list, Git would show files with secrets');
    }
  };
  await Promise.all(['a', 'b', 'c', 'd'].flatMap((name) => Array.from({ length: 5 }, () => writeAndRead(name))));
  assert.deepEqual((await readdir(dir)).sort(), ['a', 'b', 'c', 'd'], 'no temporary file stays');
});

test('a record file collects changes and writes the newest text', async () => {
  const dir = await tempDir();
  let n = 0;
  const rf = new RecordFile(claimFile(dir, 'chat'), () => `version ${++n}`, () => undefined, 30);
  const file = await rf.ready;
  assert.equal(file, path.join(dir, 'chat.md'));
  await rf.flush();
  assert.equal(n, 0, 'nothing changed, nothing written');
  rf.touch();
  rf.touch();
  rf.touch();
  await new Promise((r) => setTimeout(r, 120));
  await rf.flush();
  assert.equal(n, 1, 'three changes, one write');
  assert.equal(await readFile(file ?? '', 'utf8'), 'version 1');
  rf.touch();
  await rf.flush();
  assert.equal(await readFile(file ?? '', 'utf8'), 'version 2');
});

test('a record file that cannot be created says so once and writes nothing', async () => {
  const logs: string[] = [];
  const rf = new RecordFile(Promise.reject(new Error('EACCES: permission denied')), () => 'text', (m) => logs.push(m), 10);
  assert.equal(await rf.ready, undefined);
  rf.touch();
  await rf.flush();
  assert.equal(rf.file, undefined);
  assert.deepEqual(logs, ["Couldn't save the chat: EACCES: permission denied"]);
});

// ---------- the transcript ----------

const META: RecordMeta = {
  started: new Date(2026, 11, 23, 14, 30),
  slug: 'fix-the-config-loader',
  focus: 'src/',
  model: 'mock-coder:7b',
  endpoint: 'Local (127.0.0.1:11434)',
  mode: 'build',
};

/** A record whose clock says 14:31 for everything after the start. */
const newRecord = (): SessionRecord => new SessionRecord(META, () => new Date(2026, 11, 23, 14, 31));

function tool(id: string, tool: ToolItem['tool'], title: string, state: ToolItem['state'], meta?: string): ToolItem {
  return { kind: 'tool', id, tool, title, state, meta };
}

function chat(record: SessionRecord): ThreadItem[] {
  const items: ThreadItem[] = [
    { kind: 'user', id: 'u1', text: `Fix the config loader. My token is ${SECRET}`, mode: 'build' },
    { kind: 'assistant', id: 'a1', text: '<think>plan it</think>I will start here:\n```ts\nconst a = 1;', status: 'done', mode: 'build' },
    tool('t1', 'read_file', 'Read src/config.ts', 'done', '42 lines'),
    tool('t2', 'replace_in_file', 'Edit src/config.ts', 'done', '+2 −1'),
    tool('t3', 'write_file', 'Create src/cache.ts', 'done', 'new · 3 lines'),
    tool('t4', 'replace_in_file', 'Edit src/other.ts', 'rejected', 'rejected'),
    tool('t5', 'run_command', 'Run npm test', 'error', 'exit 1'),
    tool('t6', 'replace_in_file', 'Edit src/gone.ts', 'error', 'error'),
    { kind: 'notice', id: 'n1', text: 'Compacted the context.', details: '- first point\n\n- second point' },
    { kind: 'user', id: 'u2', text: 'And now the tests', mode: 'ask' },
    { kind: 'assistant', id: 'a2', text: '', status: 'error', mode: 'ask', error: 'Error: The server answered 500: mock crash\nstack' },
  ];
  for (const it of items) record.saw(it.id);
  record.askedFor('t2');
  record.changeSize('t2', '+2 −1');
  record.applied('t2');
  record.changeSize('t3', 'new · 3 lines');
  record.applied('t3'); // no card: applied in Auto
  record.askedFor('t4');
  record.changeSize('t4', '+1 −1');
  record.decision('Change src/config.ts (+2 −1) → Apply');
  record.decision('Change src/other.ts (+1 −1) → Reject');
  (items[6] as ToolItem).details = 'Error: 1 test failed';
  (items[7] as ToolItem).details = "Error: src/gone.ts doesn't exist.";
  return items;
}

test('the transcript has the header, the conversation and the three tables', () => {
  const record = newRecord();
  const md = renderTranscript(record, chat(record));
  const lines = md.split('\n');
  assert.equal(lines[0], '# AutomCode session · 2026-12-23 14:30 · fix-the-config-loader');
  assert.equal(lines[1], 'Focus: src/ · Model: mock-coder:7b · Endpoint: Local (127.0.0.1:11434) · Started in: Build');
  assert.ok(lines.includes('### 14:31 · You · Build'));
  assert.ok(lines.includes('### 14:31 · You · Ask'));
  assert.ok(lines.includes('### 14:31 · AutomCode'));
  // tool steps form one tight list
  const first = lines.indexOf('- Read src/config.ts · 42 lines');
  assert.deepEqual(lines.slice(first, first + 6), [
    '- Read src/config.ts · 42 lines',
    '- Edit src/config.ts · +2 −1 · Applied (checkpoint 1)',
    '- Create src/cache.ts · new · 3 lines · Applied in Auto (checkpoint 2)',
    '- Edit src/other.ts · +1 −1 · Rejected',
    '- Run npm test · exit 1 · failed',
    '- Edit src/gone.ts · failed',
  ]);
  assert.ok(lines.includes('> Compacted the context.'));
  assert.ok(lines.includes('> - first point'));
  // the chat shows a notice as it is, and the transcript is Markdown: there, a path needs its backslashes twice
  const off = renderTranscript(record, [{ kind: 'notice', id: 'n2', text: "The brain in \\\\nas\\my_notes isn't used." }]);
  assert.ok(off.includes("\n> The brain in \\\\\\\\nas\\\\my\\_notes isn't used.\n"), off);
  const kept = renderTranscript(record, [{ kind: 'notice', id: 'n3', text: `Stopped. Not saved: "${SECRET}"` }]);
  assert.ok(kept.includes('\n> Stopped. Not saved: ') && !kept.replaceAll('\\', '').includes(SECRET), kept);
  assert.ok(lines.includes('_The reply failed: The server answered 500: mock crash_'));
  const section = (name: string): string[] => {
    const start = lines.indexOf(`## ${name}`);
    const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    return lines.slice(start + 1, end < 0 ? undefined : end).filter(Boolean);
  };
  assert.deepEqual(section('Decisions'), ['- 14:31 Change src/config.ts (+2 −1) → Apply', '- 14:31 Change src/other.ts (+1 −1) → Reject']);
  assert.deepEqual(section('Changes'), [
    '| File | Change | Status | Checkpoint |',
    '|---|---|---|---|',
    '| src/config.ts | +2 −1 | Applied | 1 |',
    '| src/cache.ts | new · 3 lines | Applied in Auto | 2 |',
    '| src/other.ts | +1 −1 | Rejected | – |',
  ]);
  assert.deepEqual(section('Errors'), [
    '- 14:31 Run npm test: 1 test failed',
    "- 14:31 Edit src/gone.ts: src/gone.ts doesn't exist.",
    '- 14:31 The reply failed: The server answered 500: mock crash',
  ]);
});

test('the transcript masks secrets, drops thinking and closes a cut-off code block', () => {
  const record = newRecord();
  const md = renderTranscript(record, chat(record));
  assert.doesNotMatch(md, /1234567890abcdefghij/);
  assert.ok(md.includes(`ghp_${MASK}`));
  assert.doesNotMatch(md, /plan it|<think>/);
  assert.equal(md.split('\n').filter((l) => l.startsWith('```')).length % 2, 0);
});

test('a transcript and a handoff name the notes in them that stay in the network, and say nothing without any', () => {
  const record = newRecord();
  const items = chat(record);
  const handoff = (localNotes?: string[]): string => renderHandoff({ record, items, approach: { text: 'x' }, written: new Date(2026, 11, 23, 15, 0), focus: 'src/', localNotes });
  const notes = ['brains/homelab/wiki/Logins.md', 'what a command printed in or around brains/homelab'];
  for (const md of [renderTranscript(record, items, notes), handoff(notes)]) {
    assert.match(md, /\n\n_Notes in here stay in your network: `brains\/homelab\/wiki\/Logins\.md`, `what a command printed in or around brains\/homelab`\. AutomCode asks before a model outside it gets this file\._\n\n## /);
    assert.deepEqual(heldIn(md), notes);
  }
  for (const md of [renderTranscript(record, items), renderTranscript(record, items, []), handoff(), handoff([])]) {
    assert.doesNotMatch(md, /stay in your network/);
    assert.deepEqual(heldIn(md), []);
  }
});

test('an open code block is closed with its own kind of fence', () => {
  assert.equal(closeFences('text\n```ts\nconst a = 1;'), 'text\n```ts\nconst a = 1;\n```');
  assert.equal(closeFences('```ts\na\n```\nafter'), '```ts\na\n```\nafter', 'closed stays as it is');
  // a ~~~ block with a ``` sample inside stays open after it
  assert.equal(closeFences('~~~md\n```js\nx\n```'), '~~~md\n```js\nx\n```\n~~~');
  assert.equal(closeFences('````md\n```\ninner'), '````md\n```\ninner\n````', 'a shorter fence does not close a longer one');
  assert.equal(closeFences('``` and `code` in one line'), '``` and `code` in one line', 'backticks after it: no fence');
});

test('an empty record says so in every table', () => {
  const md = renderTranscript(newRecord(), []);
  assert.match(md, /## Decisions\n\nNone yet\.\n\n## Changes\n\nNo files changed yet\.\n\n## Errors\n\nNone\.\n$/);
});

test('an undone change keeps its checkpoint number', () => {
  const record = newRecord();
  const items: ThreadItem[] = [{ kind: 'user', id: 'u', text: 'go', mode: 'build' }, tool('e', 'replace_in_file', 'Edit a.ts', 'undone', '+1 −1')];
  record.askedFor('e');
  record.changeSize('e', '+1 −1');
  record.applied('e');
  const md = renderTranscript(record, items);
  assert.match(md, /- Edit a\.ts · \+1 −1 · Undone \(checkpoint 1\)/);
  assert.match(md, /\| a\.ts \| \+1 −1 \| Undone \| 1 \|/);
});

// ---------- the handoff ----------

const PLAN = '**Steps**\n1. Detect the expired session.\n2. Show a sign-in dialog.\n3. Replay the request.';

test('a handoff lists an unbuilt plan, the open request and a missing paragraph', () => {
  const record = newRecord();
  const items: ThreadItem[] = [
    { kind: 'user', id: 'u1', text: `Plan the session expiry handling, token ${SECRET}`, mode: 'plan' },
    { kind: 'assistant', id: 'a1', text: PLAN, status: 'done', mode: 'plan' },
    { kind: 'card', id: 'c1', card: 'plan', state: 'open' },
    { kind: 'user', id: 'u2', text: 'Also check the logout', mode: 'ask' },
    { kind: 'assistant', id: 'a2', text: 'Looking', status: 'stopped', mode: 'ask' },
  ];
  const md = renderHandoff({
    record,
    items,
    approach: { missing: 'no model was connected.' },
    written: new Date(2026, 11, 23, 15, 0),
    focus: 'the whole workspace',
    transcriptLink: '../transcripts/2026-12-23_1430_fix-the-config-loader.md',
  });
  const lines = md.split('\n');
  assert.equal(lines[0], '# Handoff · fix-the-config-loader');
  assert.equal(lines[1], 'From the AutomCode session of 2026-12-23 14:30, written 2026-12-23 15:00.');
  assert.equal(lines[2], '');
  assert.equal(
    lines[3],
    'Model: mock-coder:7b · Endpoint: Local (127.0.0.1:11434) · Transcript: [2026-12-23_1430_fix-the-config-loader.md](../transcripts/2026-12-23_1430_fix-the-config-loader.md)',
  );
  assert.match(md, /## Goal\n\n> Plan the session expiry handling, token ghp_«masked»/);
  assert.doesNotMatch(md, /### Approved plan/);
  assert.match(md, /_Not written: no model was connected\. Write it yourself, or create the handoff again once the model answers\._/);
  assert.match(md, /- The last plan wasn't built yet\. Its steps:\n {3}1\. Detect the expired session\.\n {3}2\. Show a sign-in dialog\.\n {3}3\. Replay the request\./);
  assert.match(md, /- The last request didn't get a complete answer: "Also check the logout"/);
  assert.match(md, /## Done\n\nNo files were changed\./);
  assert.match(md, /1\. Build the plan: switch to Build/);
  assert.match(md, /3\. To carry on in a new chat, open this file and run "AutomCode: Use as Context"\.\n$/);
  assert.doesNotMatch(md, /1234567890abcdefghij/);
});

test('a handoff after a built plan shows the plan, the paragraph and the changes', () => {
  const record = newRecord();
  const items: ThreadItem[] = [
    { kind: 'user', id: 'u1', text: 'Plan it', mode: 'plan' },
    { kind: 'assistant', id: 'a1', text: PLAN, status: 'done', mode: 'plan' },
    { kind: 'card', id: 'c1', card: 'plan', state: 'closed', choice: 'build' },
    { kind: 'user', id: 'u2', text: 'Build the plan above.', mode: 'build' },
    tool('r1', 'read_file', 'Read src/api.ts', 'done', '10 lines'),
    tool('e1', 'replace_in_file', 'Edit src/client.ts', 'done', '+5 −2'),
    { kind: 'assistant', id: 'a2', text: 'Done.', status: 'done', mode: 'build' },
  ];
  record.askedFor('e1');
  record.changeSize('e1', '+5 −2');
  record.applied('e1');
  const md = renderHandoff({ record, items, approach: { text: 'The client keeps one queue.' }, written: new Date(2026, 11, 23, 15, 0), focus: 'src/' });
  assert.match(md, /### Approved plan\n\n\*\*Steps\*\*\n1\. Detect/);
  assert.match(md, /## Architecture and approach\n\nThe client keeps one queue\.\n/);
  assert.match(md, /- Focus: src\/\n- Changed: src\/client\.ts \(\+5 −2\)\n- Read: src\/api\.ts/);
  assert.match(md, /\| src\/client\.ts \| \+5 −2 \| Applied \| 1 \|/);
  assert.match(md, /## Open points\n\nNone that AutomCode noticed\./);
  assert.match(md, /Review the changes, for example with git diff, and run the tests\./);
  assert.doesNotMatch(md, /Transcript:/);
});

test('the conversation for the handoff paragraph keeps the start and the end', () => {
  const record = newRecord();
  const items: ThreadItem[] = [{ kind: 'user', id: 'u1', text: 'GOAL at the start', mode: 'ask' }];
  for (let i = 0; i < 40; i++) items.push({ kind: 'assistant', id: `a${i}`, text: `reply ${i} ${'x'.repeat(200)}`, status: 'done', mode: 'ask' });
  items.push({ kind: 'user', id: 'u2', text: `the LAST request with ${SECRET}`, mode: 'build' });
  const text = conversationText(record, items, 2000);
  assert.ok(text.length < 2100);
  assert.match(text, /^User \(Ask\): GOAL at the start/);
  assert.match(text, /\[… \d+ characters left out …\]/);
  assert.match(text, /User \(Build\): the LAST request with ghp_«masked»$/);
});

test('a line of a config file stays secret in a handoff, also behind "> " or a name', () => {
  const pasted = 'password: hunter2hunter2\nIs this right?';
  const items: ThreadItem[] = [
    { kind: 'user', id: 'u1', text: pasted, mode: 'ask' },
    { kind: 'assistant', id: 'a1', text: 'password: hunter2hunter2', status: 'done', mode: 'ask' },
  ];
  const md = renderHandoff({ record: newRecord(), items, approach: { text: 'x' }, written: new Date(2026, 11, 23, 15, 0), focus: 'src/' });
  assert.match(md, /## Goal\n\n> password: «masked»\n> Is this right\?\n/);
  assert.equal(conversationText(newRecord(), items, 2000), 'User (Ask): password: «masked»\nIs this right?\n\nAutomCode: password: «masked»');
});
