import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { listChats, readChat, renderChat, takeOver } from '../src/chat/saved';
import { renderTranscript, SessionRecord } from '../src/transcript/record';

// A chat on disk: what the history shows of it, what is masked, and how one opens that was cut off.

const ID = '0b5c6f7e-1d2a-4c3b-8e9f-a0b1c2d3e4f5';
const SECRET = 'ghp_1234567890abcdefghijABCDEFGHIJ1234';
type Chat = Parameters<typeof renderChat>[0];

const temps: string[] = [];
after(() => Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))));

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-saved-'));
  temps.push(dir);
  return dir;
}

function chat(more: Partial<Chat> = {}): Chat {
  return {
    id: ID,
    items: [{ kind: 'user', id: 'u1', text: 'Why does the parser fail?', mode: 'ask' }],
    conversation: [{ role: 'user', content: 'Why does the parser fail?', request: true }],
    notes: [],
    pins: [],
    checkpoints: [],
    skills: [],
    scripts: [],
    record: new SessionRecord({ started: new Date(2026, 11, 24, 14, 30), slug: 'why-does-the-parser-fail', focus: 'src/', model: 'my-model', endpoint: 'Local (127.0.0.1:11434)', mode: 'ask' }),
    place: { dir: path.resolve('projects/demo-1a2b3c'), place: 'home' },
    ...more,
  };
}

async function save(c: Chat): Promise<string> {
  const file = path.join(await tempDir(), 'chat.json');
  await writeFile(file, renderChat(c));
  return file;
}

test('a chat comes back as it was saved, and its record writes the same transcript', async () => {
  const c = chat({
    items: [
      { kind: 'user', id: 'u1', text: 'Fix it', mode: 'build' },
      { kind: 'tool', id: 't1', tool: 'replace_in_file', title: 'Edit src/a.ts', state: 'done', meta: '+1 −1', undo: 'available', path: path.resolve('src/a.ts') },
      { kind: 'assistant', id: 'a1', text: 'Done.\n\n```ts\nconst a = "x";\n```', status: 'done', mode: 'build', model: 'my-model', server: 'local', next: 'Run npm test' },
      { kind: 'notice', id: 'n1', text: 'Compacted the context.', details: 'All of it', label: 'Show the summary' },
    ],
    conversation: [
      { role: 'user', content: 'Fix it', request: true },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'replace_in_file', args: { path: 'src/a.ts', search: 'a', replace: 'b' } }], itemId: 't1' },
      { role: 'tool', callId: 'call_1', name: 'replace_in_file', content: 'Changed.', summary: 'Edit src/a.ts · +1 −1' },
      { role: 'assistant', content: 'Done.', itemId: 'a1' },
    ],
    notes: ['The user undid your change to src/b.ts.'],
    pins: [path.resolve('src')],
    checkpoints: [['t1', '1766583000000-0a1b2c3d']],
    skills: ['git-review'],
    scripts: ['Get-Service | Select-Object Name'],
    localNotes: ['brains/homelab/wiki/Logins.md'],
    transcript: path.resolve('projects/demo-1a2b3c/transcripts/2026-12-24_1430_fix-it.md'),
  });
  c.record.saw('u1');
  c.record.saw('t1');
  c.record.changeSize('t1', '+1 −1');
  c.record.askedFor('t1');
  c.record.applied('t1');
  c.record.ranInAuto('a1');
  c.record.decision('Change src/a.ts (+1 −1) → Apply');
  c.record.problem("Couldn't compact the context: timeout");
  const { record, ...rest } = await readChat(await save(c));
  const { record: before, ...was } = c;
  assert.deepEqual(rest, was);
  assert.equal(renderTranscript(SessionRecord.from(record), rest.items), renderTranscript(before, c.items));
});

test('a chat that 0.8.1 saved opens in every later version, and writes the same transcript', async () => {
  // Both files are from 0.8.1 itself, with every kind of row, card and notice. They never change: users have such chats
  const file = path.join(await tempDir(), 'chat.json');
  await writeFile(file, (await readFile('test/fixtures/chat-0.8.1.json', 'utf8')).replace(/"\{(?:project|home)\}(?:\\\\[^"\\]+)+"/g, (p) => p.replaceAll('\\\\', JSON.stringify(path.sep).slice(1, -1))));
  const [entry] = await listChats([path.dirname(file)]);
  assert.deepEqual([entry?.title, entry?.mode], ['How would you add a cache to readConfig?', 'plan']);
  const { items, record } = await readChat(file);
  // the transcript has the time of the place where it is written
  const untimed = (md: string): string => md.replace(/\r\n/g, '\n').replace(/\d{4}-\d\d-\d\d \d\d:\d\d|\b\d\d:\d\d(?= )/g, '(time)');
  assert.equal(untimed(renderTranscript(SessionRecord.from(record), items)), untimed(await readFile('test/fixtures/chat-0.8.1.md', 'utf8')));
});

test('the files of a message come back with it: the card, what the model got of a text, and the small picture as it was', async () => {
  // a small picture is base64, and a part of it can look like a key
  const thumb = 'iVBORw0KGgo+AKIAIOSFODNN7EXAMPLE/AAAA';
  const files = [
    { label: 'error.png', what: 'PNG picture, 800×450', picture: true as const, thumb, path: path.resolve('attached/error.png') },
    { label: 'notes.txt', what: 'text file, 2 lines', path: path.resolve('attached/notes.txt') },
  ];
  const c = chat({
    items: [{ kind: 'user', id: 'u1', text: 'What is wrong here?', mode: 'ask', files }],
    conversation: [
      {
        role: 'user',
        content: 'What is wrong here?',
        request: true,
        files: [
          { path: path.resolve('attached/error.png'), name: 'attached/error.png', what: 'PNG picture, 800×450', picture: true },
          { path: path.resolve('attached/notes.txt'), name: 'attached/notes.txt', what: 'text file, 2 lines', text: 'one\nAPI_KEY=abcdef123456' },
        ],
      },
    ],
  });
  const back = await readChat(await save(c));
  assert.deepEqual(back.items, c.items);
  const [asked] = back.conversation;
  assert.deepEqual(
    asked.files?.map((f) => [f.name, f.picture, f.text]),
    [
      ['attached/error.png', true, undefined],
      ['attached/notes.txt', undefined, 'one\nAPI_KEY=«masked»'],
    ],
  );
});

test('secrets are masked in every text before it reaches the disk; ids and paths stay as they are', async () => {
  const dir = path.resolve(`repo-${SECRET}`);
  const c = chat({
    items: [
      { kind: 'user', id: SECRET, text: `Use ${SECRET}`, mode: 'ask' },
      { kind: 'tool', id: 't1', tool: 'run_command', title: 'Run it', state: 'done', details: 'DB_PASSWORD=hunter2hunter2\nok', path: dir },
    ],
    conversation: [
      { role: 'user', content: `Use ${SECRET}`, request: true },
      // a rule takes the rest of the line: in the JSON as a whole that would be the rest of the chat
      { role: 'assistant', content: 'a', toolCalls: [{ id: 'call_1', name: 'write_file', args: { path: '.env', content: 'API_KEY=abcdef123456\nPORT=1' } }] },
      { role: 'tool', callId: 'call_1', name: 'write_file', content: 'Written.' },
    ],
    notes: [`about ${SECRET}`],
    scripts: [`echo ${SECRET}`],
  });
  c.record.decision(`Run "echo ${SECRET}" → Run`);
  const file = await save(c);
  assert.doesNotMatch((await readFile(file, 'utf8')).replaceAll(JSON.stringify(dir), '').replaceAll(`"id":"${SECRET}"`, ''), /1234567890abc|hunter2|abcdef123456/);
  const back = await readChat(file);
  const [asked, ran] = back.items;
  assert.deepEqual([asked.id, asked.kind === 'user' && asked.text], [SECRET, 'Use ghp_«masked»']);
  assert.deepEqual(ran.kind === 'tool' && [ran.path, ran.details], [dir, 'DB_PASSWORD=«masked»\nok']);
  const call = back.conversation[1];
  assert.deepEqual(call.role === 'assistant' && call.toolCalls?.[0].args, { path: '.env', content: 'API_KEY=«masked»\nPORT=1' });
  assert.equal(back.record.decisions[0].text, 'Run "echo ghp_«masked»" → Run');
});

test('the title is the first message on one line, and it is masked before it is cut', () => {
  const title = (text: string): string => JSON.parse(renderChat(chat({ items: [{ kind: 'user', id: 'u1', text, mode: 'ask' }] })).split('\n')[0]).title;
  assert.equal(title(' Why\n\tdoes it   fail?\n'), 'Why does it fail?');
  assert.equal(title('y'.repeat(300)), `${'y'.repeat(99)}…`);
  assert.equal(title('y'.repeat(100)), 'y'.repeat(100), 'it just fits');
  assert.equal(title(`${'y'.repeat(98)} and more`), `${'y'.repeat(98)}…`, 'no blank before the dots');
  assert.equal(title(`${'y'.repeat(97)} 😀 and more`), `${'y'.repeat(97)}…`, 'no half of an emoji');
  assert.equal(title(`${'y'.repeat(97)}😀 and more`), `${'y'.repeat(97)}😀…`, 'a whole one stays');
  // cut first, too little of the key would be left to recognise it
  assert.equal(title(`${'x'.repeat(80)} ${SECRET}`), `${'x'.repeat(80)} ghp_«masked»`);
});

test('what was cut off is settled: nothing runs or waits, and every call has a result', async () => {
  const call = (id: string) => ({ id, name: 'read_file', args: {} });
  const back = await readChat(
    await save(
      chat({
        items: [
          { kind: 'assistant', id: 'a1', text: 'Half a', status: 'streaming', mode: 'ask', note: 'AutomCode asks again in 5 s.', progress: 'Writing a.ts…', quiet: true },
          { kind: 'tool', id: 't1', tool: 'read_file', title: 'Read a', state: 'running' },
          { kind: 'tool', id: 't2', tool: 'delete_file', title: 'Delete b', state: 'waiting', approval: { type: 'delete', path: 'b', lines: 1 } },
          { kind: 'tool', id: 't3', tool: 'replace_in_file', title: 'Edit c', state: 'done', diff: true, undo: 'available' },
          { kind: 'card', id: 'c1', card: 'pause', state: 'open', text: 'Paused.' },
          { kind: 'card', id: 'c2', card: 'plan', state: 'open' },
          { kind: 'notice', id: 'n1', text: 'AutomCode asks again in 5 s.', passing: true },
        ],
        conversation: [
          { role: 'user', content: 'one' },
          { role: 'assistant', content: '', toolCalls: [call('a'), call('b')] },
          { role: 'tool', callId: 'a', name: 'read_file', content: 'A' },
          { role: 'user', content: 'two' },
          { role: 'assistant', content: '', toolCalls: [call('c')] },
        ],
      }),
    ),
  );
  assert.deepEqual(back.items, [
    { kind: 'assistant', id: 'a1', text: 'Half a', status: 'stopped', mode: 'ask' },
    { kind: 'tool', id: 't1', tool: 'read_file', title: 'Read a', state: 'stopped' },
    { kind: 'tool', id: 't2', tool: 'delete_file', title: 'Delete b', state: 'stopped' },
    { kind: 'tool', id: 't3', tool: 'replace_in_file', title: 'Edit c', state: 'done', undo: 'available' },
    { kind: 'card', id: 'c1', card: 'pause', state: 'closed', text: 'Paused.', choice: 'stop' },
    { kind: 'card', id: 'c2', card: 'plan', state: 'open' },
  ]);
  assert.deepEqual(
    back.conversation.map((m) => (m.role === 'tool' ? `${m.callId}: ${m.content}` : m.role)),
    ['user', 'assistant', 'a: A', 'b: No result: the chat was closed before this step ended.', 'user', 'assistant', 'c: No result: the chat was closed before this step ended.'],
  );
});

test('the list has the latest chat first, and leaves out every file that is no chat', async () => {
  const dir = await tempDir();
  const write = (name: string, title: string, updated: number, version = 1): Promise<void> =>
    writeFile(
      path.join(dir, name),
      renderChat(chat({ items: [{ kind: 'user', id: 'u1', text: title, mode: 'diag' }] }))
        .replace(/"updated":\d+/, `"updated":${updated}`)
        .replace('"version":1', `"version":${version}`),
    );
  // the longest first line there can be
  const long = '\u{1F600}'.repeat(200);
  await write('a.json', 'older', 1000);
  await write('b.json', long, 2000);
  await write('c.json', 'newer', 3000);
  await write('d.json', 'from a later version', 4000, 2);
  await writeFile(path.join(dir, 'e.json'), '');
  await writeFile(path.join(dir, 'f.json'), '{"version":1,"title":');
  await writeFile(path.join(dir, 'g.json'), 'null\n');
  await write('h.json.123.tmp', 'half written', 5000);
  await mkdir(path.join(dir, 'i.json'));
  const chats = await listChats([dir, path.join(dir, 'missing')]);
  assert.deepEqual(
    chats.map((c) => [path.basename(c.file), c.mode, c.updated]),
    [
      ['c.json', 'diag', 3000],
      ['b.json', 'diag', 2000],
      ['a.json', 'diag', 1000],
    ],
  );
  assert.equal(chats[1].title, `${'\u{1F600}'.repeat(49)}…`);
  // the id finds the folder with the pictures of a chat, so that one can be deleted with it
  assert.deepEqual(chats.map((c) => c.id), [ID, ID, ID]);
});

test('the list has no id for a chat of an older version, nor one that leads out of its folder', async () => {
  const dir = await tempDir();
  const line = (id?: string): string => `${JSON.stringify({ version: 1, id, title: String(id), mode: 'ask', updated: 1 })}\n`;
  await writeFile(path.join(dir, 'older.json'), line());
  await writeFile(path.join(dir, 'changed.json'), line('../../projects'));
  assert.deepEqual((await listChats([dir])).map((c) => [c.title, c.id]).sort(), [['../../projects', undefined], ['undefined', undefined]]);
});

test('a file that is gone or damaged says so', async () => {
  const dir = await tempDir();
  await assert.rejects(readChat(path.join(dir, 'gone.json')), /^Error: its file is gone\. Another window may have opened it\.$/);
  const whole = renderChat(chat());
  const damaged = [
    '',
    whole.split('\n')[0],
    whole.slice(0, -20),
    whole.replace('"version":1', '"version":2'),
    whole.replace('"notes":[]', '"notes":{}'),
    whole.replace('"notes":[]', '"notes":[],"worked":{}'),
    // it names a folder in the cache
    whole.replace(`\n{"id":"${ID}"`, '\n{"id":"../../projects"'),
  ];
  for (const text of damaged) {
    const file = path.join(dir, 'chat.json');
    await writeFile(file, text);
    await assert.rejects(readChat(file), /^Error: its file is damaged\.$/, text.slice(0, 200));
  }
});

test('a chat that is opened gets a file name of its own', async () => {
  const file = await save(chat());
  const own = await takeOver(file);
  assert.notEqual(own, file);
  assert.deepEqual(await readdir(path.dirname(file)), [path.basename(own)]);
  assert.equal((await readChat(own)).id, ID);
  // a file that can't be renamed, here because it is gone, keeps its name
  assert.equal(await takeOver(file), file);
});
