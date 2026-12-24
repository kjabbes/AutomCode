import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ValidCall } from '../src/agent/validate';
import { Focus } from '../src/context/paths';
import { Place } from '../src/context/place';
import { CheckpointStore } from '../src/edits/checkpoints';
import { MASK } from '../src/secrets/filter';
import { Decision, executeTool, ToolEnv } from '../src/tools/execute';
import type { Approval } from '../src/ui/protocol';

// One tool call at a time, without a session or a model: what happens on disk, and what the model reads.

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'automcode-tools-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), content);
  }
  return root;
}

/** The environment of a call in Manual mode with the whole project in focus. `answer` decides each card. */
async function toolEnv(root: string, answer: (card: Approval) => string | Promise<string>, over: Partial<ToolEnv> = {}) {
  const asked: string[] = [];
  const storage = await project({});
  const place = new Place({ pins: [], roots: [root] });
  const env: ToolEnv = {
    resultChars: 40_000,
    place,
    trusted: true,
    skills: [],
    focus: await Focus.create([root]),
    denied: [],
    auto: false,
    autoScope: 'editsAndSafeCommands',
    policy: { safe: [], denied: [] },
    home: storage,
    readOnly: false,
    computers: new Map(),
    commands: '',
    doubted: new Set(),
    refused: new Set(),
    links: new Map(),
    chatHosts: new Set(),
    allowedHosts: [],
    shell: 'powershell',
    excludes: [],
    newFileEol: '\n',
    signal: new AbortController().signal,
    checkpoints: new CheckpointStore(storage),
    hooks: {},
    ask: async (card): Promise<Decision> => {
      asked.push(card.type);
      return { choice: await answer(card) };
    },
    update: () => undefined,
    addToFocus: async () => ({ place, focus: await Focus.create([root]) }),
    rememberDiff: () => undefined,
    ...over,
  };
  return { env, asked, run: (call: ValidCall) => executeTool(call, env) };
}

const edit = (file: string, search: string, replace: string): ValidCall => ({ name: 'replace_in_file', args: { path: file, edits: [{ search, replace }] } });

// ---------- changes ----------

test('a file that changed while its card was open is not written over', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\nconst b = 1;\n', 'gone.ts': 'x = 1\n' });
  const file = path.join(root, 'a.ts');
  const { run } = await toolEnv(root, async (card) => {
    if (card.type !== 'edit') return 'stop';
    // the user edits the same file, or something else does, before pressing Apply
    if (card.path === 'a.ts') await writeFile(file, 'const a = 1;\nconst b = 2; // mine\n');
    if (card.path === 'new.ts') await writeFile(path.join(root, 'new.ts'), 'mine\n');
    if (card.path === 'gone.ts') await unlink(path.join(root, 'gone.ts'));
    return 'apply';
  });
  const changed = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.equal(changed.state, 'error');
  assert.match(changed.content, /a\.ts changed in the meantime, so nothing was written\. Read the file again/);
  assert.equal(changed.checkpoint, undefined, 'nothing to undo');
  assert.equal(await readFile(file, 'utf8'), 'const a = 1;\nconst b = 2; // mine\n');

  const created = await run({ name: 'write_file', args: { path: 'new.ts', content: 'theirs\n' } });
  assert.match(created.content, /new\.ts changed in the meantime/);
  assert.equal(await readFile(path.join(root, 'new.ts'), 'utf8'), 'mine\n');

  const gone = await run(edit('gone.ts', 'x = 1', 'x = 2'));
  assert.match(gone.content, /gone\.ts changed in the meantime/);
  await assert.rejects(readFile(path.join(root, 'gone.ts')), { code: 'ENOENT' }, 'a file the user deleted does not come back');
});

test('changes typed into the editor while the card was open are asked about before the write', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\n' });
  let dirty = false;
  const { run, asked } = await toolEnv(
    root,
    (card) => {
      if (card.type === 'edit') dirty = true;
      return card.type === 'edit' ? 'apply' : 'keep';
    },
    { hooks: { isDirty: () => dirty } },
  );
  const r = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.deepEqual(asked, ['edit', 'unsaved']);
  assert.equal(r.state, 'rejected');
  assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), 'const a = 1;\n');
});

test('after Stop or New chat nothing is written or deleted any more, also in Auto', async () => {
  const root = await project({ 'a.ts': 'const a = 1;\n', 'old.txt': 'old\n' });
  // Stop arrives while AutomCode asks the editor about the file, right before it would write
  const stopNow = new AbortController();
  const { run } = await toolEnv(root, () => 'stop', { auto: true, signal: stopNow.signal, hooks: { errors: async () => (stopNow.abort(), []) } });
  const edited = await run(edit('a.ts', 'const a = 1;', 'const a = 2;'));
  assert.deepEqual([edited.state, edited.checkpoint], ['stopped', undefined]);
  assert.equal(await readFile(path.join(root, 'a.ts'), 'utf8'), 'const a = 1;\n');

  const stopDelete = new AbortController();
  const second = await toolEnv(root, () => 'stop', { auto: true, signal: stopDelete.signal, hooks: { isDirty: () => (stopDelete.abort(), false) } });
  const deleted = await second.run({ name: 'delete_file', args: { path: 'old.txt' } });
  assert.deepEqual([deleted.state, deleted.checkpoint], ['stopped', undefined]);
  assert.equal(await readFile(path.join(root, 'old.txt'), 'utf8'), 'old\n');
});

test('Undo of a delete brings back the file as it was when it was deleted', async () => {
  const root = await project({ 'a.ts': 'old\n', 'b.ts': 'x\n' });
  const file = path.join(root, 'a.ts');
  const { env, run } = await toolEnv(root, async (card) => {
    if (card.type === 'delete' && card.path === 'a.ts') await writeFile(file, 'newer\n');
    if (card.type === 'delete' && card.path === 'b.ts') await unlink(path.join(root, 'b.ts'));
    return 'delete';
  });
  const r = await run({ name: 'delete_file', args: { path: 'a.ts' } });
  assert.equal(r.state, 'done');
  await env.checkpoints.restore(r.checkpoint as string);
  assert.equal(await readFile(file, 'utf8'), 'newer\n');
  assert.match((await run({ name: 'delete_file', args: { path: 'b.ts' } })).content, /b\.ts doesn't exist any more/);
});

test('"Add to focus" counts for the call that asked: in Auto the edit needs no second card', async () => {
  const root = await project({ 'src/a.ts': 'a\n', 'other.ts': 'const a = 1;\n' });
  const { run, asked } = await toolEnv(root, () => 'add', { auto: true, focus: await Focus.create([path.join(root, 'src')]) });
  const r = await run(edit('other.ts', 'const a = 1;', 'const a = 2;'));
  assert.equal(r.state, 'done');
  assert.deepEqual(asked, ['outside']);
});

// ---------- reading ----------

test('a private key inside an ordinary file stays masked when the excerpt begins in the middle of it', async () => {
  const body = Array.from({ length: 20 }, (_, i) => `c2VjcmV0LWtleS1ib2R5LWxpbmUt${String(i).padStart(2, '0')}`);
  const root = await project({ 'config.yaml': ['name: demo', 'tls: |', '  -----BEGIN PRIVATE KEY-----', ...body.map((l) => `  ${l}`), '  -----END PRIVATE KEY-----', 'port: 443', ''].join('\n') });
  const { run } = await toolEnv(root, () => 'stop');
  const middle = await run({ name: 'read_file', args: { path: 'config.yaml', offset: 8, limit: 5 } });
  assert.doesNotMatch(middle.content, /c2VjcmV0/);
  assert.match(middle.content, /\(lines 8-12 of 25\)/);
  assert.match(middle.content, /1 secret value masked/);
  const end = await run({ name: 'read_file', args: { path: 'config.yaml', offset: 20 } });
  assert.doesNotMatch(end.content, /c2VjcmV0/);
  assert.match(end.content, /-----END PRIVATE KEY-----\nport: 443/);
  const all = await run({ name: 'read_file', args: { path: 'config.yaml' } });
  assert.match(all.content, new RegExp(`^config\\.yaml \\(lines 1-25 of 25\\)\nname: demo\ntls: \\|\n {2}-----BEGIN PRIVATE KEY-----${MASK}-----END PRIVATE KEY-----\nport: 443\n\\[1 secret value masked\\.\\]$`));
});

test('a search says what it left out', async () => {
  const root = await project({
    'many.txt': 'needle\n'.repeat(1200),
    'big.txt': `needle\n${'x'.repeat(1024 * 1024)}\n`,
    'big.bin': `needle\n\0${'x'.repeat(1024 * 1024)}\n`,
    'z/late.txt': 'needle\n',
  });
  const { run } = await toolEnv(root, () => 'stop');
  const r = await run({ name: 'search_code', args: { query: 'needle' } });
  assert.match(r.content, /\[50 of over 1000 hits shown\. The search stopped there: narrow the query or the path\.\]/);
  assert.equal(r.meta, 'over 1000 hits');
  const big = await run({ name: 'search_code', args: { query: 'needle', path: 'big.txt' } });
  assert.equal(big.content, 'No matches for "needle".\n[1 file over 1 MB was not searched.]');
  const binary = await run({ name: 'search_code', args: { query: 'needle', path: 'big.bin' } });
  assert.equal(binary.content, 'No matches for "needle".', 'a large image or archive is not text anyway');
});

test('the live view of a running command masks a secret before it cuts the output', async () => {
  const secret = 'abcdefghij0123456789abcdefghij0123456789';
  // the last 8,000 characters begin in the middle of the secret
  const script = `console.log('API_KEY=${secret}\\n' + 'x'.repeat(7979)); setTimeout(() => undefined, 900);`;
  const root = await project({ 'out.js': script });
  const shown: string[] = [];
  const t = await toolEnv(root, () => 'run', { update: (patch) => void (patch.details !== undefined && shown.push(patch.details)) });
  const res = await t.run({ name: 'run_command', args: { command: 'node out.js' } });
  assert.match(res.content, /^Exit code 0/);
  assert.ok(shown.length > 0, 'the output shows while the command runs');
  for (const text of [...shown, res.content, res.details ?? '']) assert.doesNotMatch(text, /\d{4}|fghij/, text.slice(0, 80));
});

test('pins that overlap give each hit once', async () => {
  const root = await project({ 'src/a.ts': 'needle\n', 'b.ts': 'needle\n' });
  const { run } = await toolEnv(root, () => 'stop', { focus: await Focus.create([root, path.join(root, 'src'), path.join(root, 'src', 'a.ts')]) });
  const r = await run({ name: 'search_code', args: { query: 'needle' } });
  assert.deepEqual(r.content.split('\n').sort(), ['b.ts:1: needle', 'src/a.ts:1: needle']);
});
