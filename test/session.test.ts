import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { ChatSession, SessionSettings, WorkspaceInfo } from '../src/chat/session';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { createGuardedFetch } from '../src/net/guard';
import type { HostHooks } from '../src/tools/execute';
import type { AssistantItem, CardItem, Mode, ServerStatus, ToolItem } from '../src/ui/protocol';

// npm must not look for its own updates while the tests run commands
process.env.npm_config_update_notifier = 'false';

type Mock = Awaited<ReturnType<typeof startMockServer>>;
let mock: Mock;
const temps: string[] = [];

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 1, slowDelayMs: 40 });
});
after(async () => {
  await mock.close();
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `automcode-${prefix}-`));
  temps.push(dir);
  return dir;
}

/** A project folder `<temp>/project`, so `../outside.txt` still lies inside the temp folder. */
async function project(files: Record<string, string> = {}): Promise<string> {
  const root = path.join(await tempDir('test'), 'project');
  await mkdir(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return root;
}

const exists = (p: string): Promise<boolean> => access(p).then(
  () => true,
  () => false,
);

type Waiting = ToolItem | CardItem;
type Answer = string | { choice: string; text?: string } | undefined;

interface Options {
  settings?: Partial<SessionSettings>;
  root?: string;
  trusted?: boolean;
  hooks?: HostHooks;
  /** answers cards as they appear; undefined leaves a card open */
  decide?(item: Waiting, session: ChatSession): Answer;
}

function defaults(): SessionSettings {
  return {
    serverUrl: mock.url,
    apiStyle: 'auto',
    model: '',
    contextWindow: 8192,
    temperature: 0.2,
    timeoutSec: 30,
    allowedHosts: [],
    autoScope: 'editsAndSafeCommands',
    safeCommands: DEFAULT_SAFE_COMMANDS,
    deniedCommands: DEFAULT_DENIED_COMMANDS,
    shell: 'powershell',
    maxIterations: 25,
    textToolFallback: false,
  };
}

async function makeSession(opts: Options = {}) {
  const settings: SessionSettings = { ...defaults(), ...opts.settings };
  const workspace: WorkspaceInfo = { roots: opts.root ? [opts.root] : [], trusted: opts.trusted ?? true, excludes: [], newFileEol: '\n' };
  const statuses: ServerStatus[] = [];
  const deltas: string[] = [];
  const asked: Waiting[] = [];
  const modes: Mode[] = [];
  const session = new ChatSession({
    net: createGuardedFetch(() => settings.allowedHosts),
    settings: () => settings,
    apiKeys: async () => ({}),
    log: () => undefined,
    workspace: () => workspace,
    storageDir: await tempDir('storage'),
    hooks: opts.hooks,
  });
  const answer = (item: Waiting): void => {
    asked.push(structuredClone(item));
    const d = opts.decide?.(item, session);
    if (d === undefined) return;
    const { choice, text } = typeof d === 'string' ? { choice: d, text: undefined } : d;
    // the session registers the card right after it shows it
    setTimeout(() => session.decide(item.id, choice, text), 0);
  };
  session.attach({
    status: (s) => statuses.push(s),
    itemDelta: (_id, d) => deltas.push(d),
    itemAdd: (item) => {
      if (item.kind === 'card' && item.state === 'open' && item.card === 'pause') answer(item);
    },
    itemUpdate: (item) => {
      if (item.kind === 'tool' && item.state === 'waiting' && item.approval) answer(item);
    },
    mode: (m) => modes.push(m),
  });
  await session.findServer();
  return { session, statuses, deltas, asked, modes, settings, workspace };
}

const toolRows = (s: ChatSession): ToolItem[] => s.items.filter((i): i is ToolItem => i.kind === 'tool');
const replies = (s: ChatSession): AssistantItem[] => s.items.filter((i): i is AssistantItem => i.kind === 'assistant');
const lastReply = (s: ChatSession): string => replies(s).at(-1)?.text ?? '';
const cardOf = (item: Waiting | undefined) => (item?.kind === 'tool' ? item.approval : undefined);
const choose =
  (type: string, choice: Answer) =>
  (item: Waiting): Answer =>
    cardOf(item)?.type === type || (item.kind === 'card' && item.card === type) ? choice : undefined;

async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const allBodies = (): string => JSON.stringify(mock.stats.bodies);
/** What the model was sent since `from` (a count of requests). */
const bodiesSince = (from: number): string => JSON.stringify(mock.stats.bodies.slice(from));
const lastBody = () => mock.stats.bodies[mock.stats.bodies.length - 1];

// ---------- server, model and plain chat (Phase 2) ----------

test('finds the server and picks the first local model', async () => {
  const { session } = await makeSession();
  const s = session.status;
  assert.equal(s.state, 'connected');
  assert.equal(s.kind, 'loopback');
  assert.equal(s.model, 'mock-coder:7b');
  assert.equal(s.modelCount, 3);
  assert.equal(s.blockedCount, 1);
});

test('a cloud model in the settings is never used', async () => {
  const { session } = await makeSession({ settings: { model: 'gpt-oss:120b-cloud' } });
  assert.equal(session.currentModel, 'mock-coder:7b');
});

test('a chat turn streams into the thread', async () => {
  const root = await project({ 'README.md': '# Demo\n' });
  const { session, deltas } = await makeSession({ root });
  await session.send('What does readConfig do?', 'ask');
  const [user, reply] = session.items;
  assert.equal(user.kind, 'user');
  assert.equal(reply.kind === 'assistant' && reply.status, 'done');
  assert.match(lastReply(session), /mock reply/);
  assert.ok(deltas.length > 10);
  assert.deepEqual(
    session.history().map((m) => m.role),
    ['user', 'assistant'],
  );
});

test('Stop keeps the partial reply and marks it stopped', async () => {
  const { session, deltas } = await makeSession();
  const sending = session.send('please be slow', 'ask');
  await waitFor(() => deltas.length >= 3);
  session.stop();
  await sending;
  const reply = replies(session)[0];
  assert.equal(reply.status, 'stopped');
  assert.ok(reply.text.length > 0);
  assert.equal(session.busy, false);
});

test('Retry replaces a failed reply', async () => {
  const { session } = await makeSession();
  await session.send('a flaky request', 'ask');
  assert.equal(replies(session)[0].status, 'error');
  await session.retry('ask');
  assert.equal(session.items.length, 2);
  assert.equal(replies(session)[0].status, 'done');
});

test('thinking is not sent back to the model', async () => {
  const { session } = await makeSession();
  await session.send('think first', 'ask');
  assert.match(lastReply(session), /<think>/);
  assert.doesNotMatch(session.history()[1].content, /<think>/);
});

test('offline when nothing answers', async () => {
  const { session } = await makeSession({ settings: { serverUrl: 'http://127.0.0.1:9' } });
  assert.equal(session.status.state, 'offline');
  assert.ok(session.status.problem);
});

test('a LAN server must be allowlisted', async () => {
  const { session } = await makeSession({ settings: { serverUrl: 'http://192.168.77.77:11434' } });
  assert.equal(session.status.state, 'offline');
  assert.match(session.status.problem ?? '', /allowedHosts/);
});

// ---------- edits, Undo and the Manual/Auto toggle ----------

const ORIGINAL = 'export const answer = 41;\r\nexport const other = 1;\r\n';
const EDITED = 'export const answer = 41; // edited by AutomCode\r\nexport const other = 1;\r\n';

test('Manual: an edit waits for Apply, keeps CRLF, and Undo restores the file', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const file = path.join(root, 'src', 'app.js');
  const { session, asked } = await makeSession({ root, decide: choose('edit', 'apply') });
  await session.send('edit src/app.js', 'build');

  assert.equal(await readFile(file, 'utf8'), EDITED);
  const card = cardOf(asked[0]);
  assert.equal(card?.type, 'edit');
  if (card?.type === 'edit') {
    assert.equal(card.path, 'src/app.js');
    assert.deepEqual([card.added, card.removed], [1, 1]);
    assert.deepEqual(
      card.diff.filter((l) => l.kind !== 'ctx').map((l) => l.kind),
      ['del', 'add'],
    );
  }
  const edit = toolRows(session).find((t) => t.tool === 'replace_in_file');
  assert.equal(edit?.state, 'done');
  assert.equal(edit?.meta, '+1 −1');
  assert.equal(edit?.undo, 'available');
  assert.equal(edit?.diff, true);
  assert.match(lastReply(session), /Changed src\/app\.js \(\+1 −1\)/);
  const diff = session.diffFor(edit?.id ?? '');
  assert.equal(diff?.after, EDITED.replace(/\r\n/g, '\n'));

  await session.undo(edit?.id ?? '');
  assert.equal(await readFile(file, 'utf8'), ORIGINAL);
  assert.equal(toolRows(session).find((t) => t.id === edit?.id)?.state, 'undone');

  // the model learns about the undo with the next message
  await session.send('hello', 'ask');
  const messages = lastBody().messages as { role: string; content: string }[];
  assert.match(messages.filter((m) => m.role === 'user').at(-1)?.content ?? '', /^\[The user undid your change to src\/app\.js/);
});

test('Manual: Reject leaves the file alone and ends the turn', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const { session } = await makeSession({ root, decide: choose('edit', 'reject') });
  const before = mock.stats.chatRequests;
  await session.send('edit src/app.js', 'build');
  assert.equal(await readFile(path.join(root, 'src', 'app.js'), 'utf8'), ORIGINAL);
  assert.equal(toolRows(session).find((t) => t.tool === 'replace_in_file')?.state, 'rejected');
  assert.equal(mock.stats.chatRequests - before, 2, 'no model call after the rejection');
  assert.equal(session.busy, false);
});

test('Auto: an edit inside the focus applies without a card', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const { session, asked } = await makeSession({ root });
  session.setAuto(true);
  await session.send('edit src/app.js', 'build');
  assert.equal(asked.length, 0);
  assert.equal(await readFile(path.join(root, 'src', 'app.js'), 'utf8'), EDITED);
});

test('Auto: a file outside the pins still needs a card', async () => {
  const root = await project({ 'src/app.js': ORIGINAL, 'docs/notes.md': 'Notes\n' });
  const { session, asked } = await makeSession({ root, decide: (item) => (cardOf(item)?.type === 'outside' ? 'once' : 'reject') });
  await session.addPins([path.join(root, 'src')]);
  session.setAuto(true);
  await session.send('edit docs/notes.md', 'build');
  assert.deepEqual(
    asked.map((a) => cardOf(a)?.type),
    ['outside', 'outside', 'edit'],
  );
  assert.equal(await readFile(path.join(root, 'docs', 'notes.md'), 'utf8'), 'Notes\n');
});

test('Stop while a card waits: nothing changes and the turn ends', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const { session } = await makeSession({
    root,
    decide: (item, s) => {
      if (cardOf(item)?.type === 'edit') setTimeout(() => s.stop(), 0);
      return undefined;
    },
  });
  await session.send('edit src/app.js', 'build');
  assert.equal(await readFile(path.join(root, 'src', 'app.js'), 'utf8'), ORIGINAL);
  const edit = toolRows(session).find((t) => t.tool === 'replace_in_file');
  assert.equal(edit?.state, 'stopped');
  assert.equal(edit?.approval, undefined);
  assert.equal(session.busy, false);
  assert.equal(session.decide(edit?.id ?? '', 'apply'), false);
});

test('a new file can be created and undone', async () => {
  const root = await project();
  const file = path.join(root, 'src', 'new.js');
  const { session, asked } = await makeSession({ root, decide: choose('edit', 'apply') });
  await session.send('create src/new.js', 'build');
  const card = cardOf(asked[0]);
  assert.equal(card?.type === 'edit' && card.isNew, true);
  assert.equal(await readFile(file, 'utf8'), 'export const created = true;\n');
  const row = toolRows(session).find((t) => t.tool === 'write_file');
  assert.equal(row?.title, 'Create src/new.js');
  await session.undo(row?.id ?? '');
  assert.equal(await exists(file), false);
});

test('a deleted file comes back with Undo', async () => {
  const root = await project({ 'old.txt': 'keep me\r\n' });
  const file = path.join(root, 'old.txt');
  const { session, asked } = await makeSession({ root, decide: choose('delete', 'delete') });
  await session.send('delete old.txt', 'build');
  assert.equal(cardOf(asked[0])?.type, 'delete');
  assert.equal(await exists(file), false);
  await session.undoLast();
  assert.equal(await readFile(file, 'utf8'), 'keep me\r\n');
});

test('Undo asks first when the file changed after the step', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const file = path.join(root, 'src', 'app.js');
  let allow = false;
  const { session } = await makeSession({ root, hooks: { confirm: async () => allow } });
  session.setAuto(true);
  await session.send('edit src/app.js', 'build');
  await writeFile(file, 'changed by hand\n');
  const edit = toolRows(session).find((t) => t.tool === 'replace_in_file');
  await session.undo(edit?.id ?? '');
  assert.equal(await readFile(file, 'utf8'), 'changed by hand\n');
  allow = true;
  await session.undo(edit?.id ?? '');
  assert.equal(await readFile(file, 'utf8'), ORIGINAL);
});

test('an editor with unsaved changes is saved first, with the OK', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const saved: string[] = [];
  const { session, asked } = await makeSession({
    root,
    hooks: { isDirty: () => saved.length === 0, save: async (f) => (saved.push(f), true) },
    decide: (item) => (cardOf(item)?.type === 'unsaved' ? 'save' : 'apply'),
  });
  await session.send('edit src/app.js', 'build');
  assert.deepEqual(
    asked.map((a) => cardOf(a)?.type),
    ['unsaved', 'edit'],
  );
  assert.equal(saved.length, 1);
  assert.equal(await readFile(path.join(root, 'src', 'app.js'), 'utf8'), EDITED);
});

test('New chat switches Auto off and keeps the pins', async () => {
  const root = await project({ 'src/app.js': ORIGINAL });
  const { session } = await makeSession({ root });
  await session.addPins([path.join(root, 'src')]);
  session.setAuto(true);
  session.newChat();
  assert.equal(session.auto, false);
  assert.deepEqual(
    session.pinList.map((p) => [p.label, p.kind]),
    [['src/', 'folder']],
  );
  assert.equal(session.items.length, 0);
});

// ---------- commands ----------

const PACKAGE = JSON.stringify({ name: 'demo', version: '1.0.0', private: true, scripts: { test: 'node -e "console.log(\'tests ok\')"' } });

test('Auto runs npm test but asks for git push', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session, asked } = await makeSession({ root, decide: choose('command', 'reject') });
  session.setAuto(true);
  await session.send('run npm test\nrun git push origin main', 'build');
  const [npmTest, push] = toolRows(session).filter((t) => t.tool === 'run_command');
  assert.equal(npmTest.state, 'done', npmTest.details);
  assert.equal(npmTest.meta, 'exit 0');
  assert.match(npmTest.details ?? '', /tests ok/);
  assert.equal(asked.length, 1, 'only git push asks');
  const card = cardOf(asked[0]);
  assert.equal(card?.type === 'command' && card.command, 'git push origin main');
  assert.match(card?.type === 'command' ? card.reason : '', /"git push" always asks/);
  assert.equal(push.state, 'rejected');
});

test('Manual asks before every command, even a safe one', async () => {
  const root = await project();
  const { session, asked } = await makeSession({ root, decide: choose('command', 'run') });
  await session.send('run node --version', 'build');
  assert.equal(cardOf(asked[0])?.type, 'command');
  const row = toolRows(session)[0];
  assert.equal(row.meta, 'exit 0');
  assert.match(row.details ?? '', /^v\d+\./m);
});

test('Auto with scope "edits" still asks for commands', async () => {
  const root = await project();
  const { session, asked } = await makeSession({ root, settings: { autoScope: 'edits' }, decide: choose('command', 'reject') });
  session.setAuto(true);
  await session.send('run node --version', 'build');
  assert.equal(cardOf(asked[0])?.type, 'command');
});

test('Auto asks for a chained command', async () => {
  const root = await project();
  const { session, asked } = await makeSession({ root, decide: choose('command', 'reject') });
  session.setAuto(true);
  await session.send('run node --version; Remove-Item -Recurse .', 'build');
  const card = cardOf(asked[0]);
  assert.match(card?.type === 'command' ? card.reason : '', /";"/);
  assert.equal(await exists(root), true);
});

// ---------- questions, focus and secrets ----------

test('ask_user shows the question and returns the answer', async () => {
  const root = await project();
  const { session, asked } = await makeSession({ root, decide: choose('question', { choice: 'answer', text: 'toSlug' }) });
  await session.send('ask', 'ask');
  const card = cardOf(asked[0]);
  assert.equal(card?.type === 'question' && card.recommended, 'slugify');
  assert.equal(toolRows(session)[0].meta, 'toSlug');
  assert.match(lastReply(session), /The user answered: toSlug/);
});

test('a file outside the pins needs a card; Deny keeps it out', async () => {
  const root = await project({ 'README.md': '# Demo\n', 'src/a.js': 'export {};\n' });
  const { session, asked } = await makeSession({ root, decide: choose('outside', 'deny') });
  await session.addPins([path.join(root, 'src')]);
  const from = mock.stats.bodies.length;
  await session.send('read README.md', 'ask');
  const card = cardOf(asked[0]);
  assert.equal(card?.type === 'outside' && card.outsideWorkspace, false);
  assert.equal(toolRows(session)[0].state, 'rejected');
  assert.match(lastReply(session), /didn't allow access to README\.md/);
  assert.doesNotMatch(bodiesSince(from), /# Demo/);
});

test('a file outside the workspace can be read once, with the OK', async () => {
  const root = await project();
  await writeFile(path.join(root, '..', 'outside.txt'), 'from outside\n');
  const { session, asked } = await makeSession({ root, decide: choose('outside', 'once') });
  await session.send('outside', 'ask');
  const card = cardOf(asked[0]);
  assert.equal(card?.type === 'outside' && card.outsideWorkspace, true);
  assert.equal(toolRows(session)[0].state, 'done');
  assert.deepEqual(session.pinList, []);
});

test('"Add to focus" pins the workspace and the file', async () => {
  const root = await project();
  await writeFile(path.join(root, '..', 'outside.txt'), 'from outside\n');
  const { session } = await makeSession({ root, decide: choose('outside', 'add') });
  await session.send('outside', 'ask');
  assert.deepEqual(
    session.pinList.map((p) => p.label),
    ['project/', 'outside.txt'],
  );
});

const ENV = 'API_KEY=sk-live-1234567890abcdef1234567890abcdef\nDB_PASSWORD=hunter2-very-secret\nDEBUG=true\n';

test('a .env file needs a card, and its secrets never reach the model', async () => {
  const root = await project({ '.env': ENV });
  const { session, asked } = await makeSession({ root, decide: choose('sensitive', 'send') });
  await session.send('secret', 'ask');
  assert.equal(cardOf(asked[0])?.type, 'sensitive');
  const row = toolRows(session)[0];
  assert.equal(row.state, 'done');
  assert.ok((row.masked ?? 0) >= 2);
  const sent = allBodies();
  assert.doesNotMatch(sent, /1234567890abcdef1234567890abcdef/);
  assert.doesNotMatch(sent, /hunter2-very-secret/);
  assert.match(sent, /DEBUG=true/);
});

test('Skip keeps a .env file away from the model', async () => {
  const root = await project({ '.env': ENV });
  const { session } = await makeSession({ root, decide: choose('sensitive', 'skip') });
  const from = mock.stats.bodies.length;
  await session.send('secret', 'ask');
  assert.equal(toolRows(session)[0].state, 'rejected');
  assert.doesNotMatch(bodiesSince(from), /DEBUG=true/);
});

test('search skips files that may hold secrets', async () => {
  const root = await project({ '.env': ENV, 'src/db.js': 'const user = "hunter";\n' });
  const { session } = await makeSession({ root });
  await session.send('search hunter', 'ask');
  const reply = lastReply(session);
  assert.match(reply, /src\/db\.js:1/);
  assert.doesNotMatch(allBodies(), /hunter2-very-secret/);
});

// ---------- the guards of the agent loop ----------

test('the same call three times in a row pauses the turn', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root, decide: choose('pause', 'stop') });
  await session.send('loop', 'ask');
  assert.equal(toolRows(session).length, 3);
  const pause = session.items.find((i): i is CardItem => i.kind === 'card');
  assert.match(pause?.text ?? '', /same tool call three times/);
  assert.equal(pause?.choice, 'stop');
  assert.equal(session.busy, false);
});

test('the iteration limit pauses the turn', async () => {
  const root = await project({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
  const { session } = await makeSession({ root, settings: { maxIterations: 2 }, decide: choose('pause', 'stop') });
  await session.send('read a.txt\nread b.txt\nread c.txt', 'ask');
  const pause = session.items.find((i): i is CardItem => i.kind === 'card');
  assert.match(pause?.text ?? '', /called 2 times/);
  assert.equal(toolRows(session).length, 2);
});

test('Continue on the pause card goes on', async () => {
  const root = await project({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
  const { session } = await makeSession({ root, settings: { maxIterations: 2 }, decide: choose('pause', 'continue') });
  await session.send('read a.txt\nread b.txt\nread c.txt', 'ask');
  assert.equal(toolRows(session).length, 3);
  assert.match(lastReply(session), /^Done\./);
});

test('a broken call gets an error, and the corrected call runs', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root });
  await session.send('badjson', 'ask');
  const [bad, good] = toolRows(session);
  assert.equal(bad.state, 'error');
  assert.match(bad.details ?? '', /needs "path"/);
  assert.equal(good.state, 'done');
  assert.match(lastReply(session), /package\.json \(lines 1-1 of 1\)/);
});

test('Ask mode cannot write, even when the model tries', async () => {
  const root = await project();
  const { session } = await makeSession({ root });
  await session.send('sneaky', 'ask');
  const row = toolRows(session)[0];
  assert.equal(row.state, 'error');
  assert.match(row.details ?? '', /isn't available in this mode/);
  assert.equal(await exists(path.join(root, 'sneaky.txt')), false);
  assert.deepEqual(
    (lastBody().tools as { function: { name: string } }[]).map((t) => t.function.name).sort(),
    ['ask_user', 'list_files', 'read_file', 'search_code'],
  );
});

test('a Build reply that only announces work gets one nudge', async () => {
  const root = await project({ 'README.md': '# Demo\n' });
  const { session } = await makeSession({ root });
  await session.send('announce', 'build');
  assert.equal(toolRows(session)[0]?.tool, 'list_files');
  assert.match(lastReply(session), /^Done\./);
});

test('a plan gets the Build card, which switches to Build', async () => {
  const root = await project();
  const { session, modes } = await makeSession({ root });
  await session.send('Session expiry handling', 'plan');
  const card = session.items.find((i): i is CardItem => i.kind === 'card' && i.card === 'plan');
  assert.equal(card?.state, 'open');
  assert.equal(session.decide(card?.id ?? '', 'build'), true);
  await waitFor(() => !session.busy && replies(session).length === 2);
  assert.deepEqual(modes, ['build']);
  const user = session.items.filter((i) => i.kind === 'user').at(-1);
  assert.equal(user?.kind === 'user' && user.mode, 'build');
  assert.equal(user?.kind === 'user' && user.text, 'Build the plan above.');
});

test('old tool output shrinks to one line in the history', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root });
  await session.send('read package.json', 'ask');
  for (const q of ['one', 'two', 'three']) await session.send(q, 'ask');
  const tool = session.history().find((m) => m.role === 'tool');
  assert.equal(tool?.content, '[Read package.json · 1 line · output removed to save space]');
});

// ---------- every API style, and models without tools ----------

for (const style of ['ollama', 'openai', 'anthropic'] as const) {
  test(`${style}: tool calls and results go both ways`, async () => {
    const root = await project({ 'package.json': PACKAGE });
    const { session } = await makeSession({ root, settings: { apiStyle: style } });
    await session.send('read package.json\nsearch tests ok', 'ask');
    assert.deepEqual(
      toolRows(session).map((t) => [t.tool, t.state]),
      [
        ['read_file', 'done'],
        ['search_code', 'done'],
      ],
    );
    assert.match(lastReply(session), /package\.json \(lines 1-1 of 1\)\n- package\.json:1:/);
  });
}

test('without a folder or trust, the tools are off', async () => {
  const none = await makeSession();
  assert.match(none.session.toolsNote() ?? '', /No folder is open/);
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root, trusted: false });
  assert.match(session.toolsNote() ?? '', /isn't trusted/);
  await session.send('read package.json', 'ask');
  assert.equal(toolRows(session).length, 0);
  assert.equal(lastBody().tools, undefined);
  assert.match(lastReply(session), /mock reply/);
});

test('a model without tool support only chats', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root, settings: { model: 'mock-notools:1b' } });
  assert.match(session.toolsNote() ?? '', /can't use tools/);
  await session.send('read package.json', 'ask');
  assert.equal(toolRows(session).length, 0);
  assert.equal(lastBody().tools, undefined);
});

test('the text fallback runs tools for a model without tool support', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root, settings: { model: 'mock-notools:1b', textToolFallback: true } });
  assert.match(session.toolsNote() ?? '', /text form/);
  await session.send('read package.json', 'ask');
  assert.equal(toolRows(session)[0]?.state, 'done');
  assert.match(lastReply(session), /^Done\./);
  assert.ok(replies(session).every((r) => !r.text.includes('```tool')), 'no bubble shows the raw tool block');
});

test('"does not support tools" from the server switches to chat', async () => {
  const root = await project({ 'package.json': PACKAGE });
  const { session } = await makeSession({ root, settings: { apiStyle: 'openai', serverUrl: `${mock.url}/v1`, model: 'mock-notools:1b' } });
  assert.equal(session.toolsNote(), undefined, 'an OpenAI-style server cannot say beforehand');
  await session.send('read package.json', 'ask');
  assert.deepEqual(
    replies(session).map((r) => r.status),
    ['done'],
  );
  assert.match(session.toolsNote() ?? '', /can't use tools/);
});
