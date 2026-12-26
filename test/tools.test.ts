import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ValidCall } from '../src/agent/validate';
import { BrainReader } from '../src/brains/brain';
import { BrainGate } from '../src/brains/gate';
import { Focus } from '../src/context/paths';
import { Place } from '../src/context/place';
import { CheckpointStore } from '../src/edits/checkpoints';
import { MASK } from '../src/secrets/filter';
import { Decision, executeTool, ToolEnv } from '../src/tools/execute';
import type { Approval } from '../src/ui/protocol';
import { pngOf } from './pictures';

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

test('attached files are read, listed and searched without a card; a change in them asks, also in Auto', async (t) => {
  const root = await project({ 'src/a.ts': 'needle\n' });
  const kept = await project({ 'chat/picture-1.png': 'x', 'demo/report.txt': 'one\nneedle\n', 'demo/.env': 'KEY=abcdef123456\n', 'elsewhere/private.txt': 'needle\n' });
  await writeFile(path.join(kept, 'chat/picture-1.png'), pngOf(20, 10));
  const place = new Place({ pins: [], roots: [root], attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } });
  const opened: [string, string][] = [];
  const openPicture = async (file: string, name: string) => (opened.push([file, name]), { content: 'shown', state: 'done' as const });
  const { env, run, asked } = await toolEnv(root, (card) => (card.type === 'sensitive' ? 'skip' : 'deny'), { place, home: kept, auto: true, openPicture });
  const read = (file: string): ValidCall => ({ name: 'read_file', args: { path: file } });

  assert.equal((await run(read('attached/report.txt'))).content, 'attached/report.txt (lines 1-2 of 2)\none\nneedle');
  assert.equal((await run({ name: 'list_files', args: { path: 'attached' } })).content, 'attached/\n  picture-1.png\nattached/\n  .env\n  report.txt');
  assert.equal((await run({ name: 'search_code', args: { query: 'needle', path: 'attached' } })).content, 'attached/report.txt:2: needle\n[1 file that may hold secrets was not searched.]');
  assert.equal((await run({ name: 'search_code', args: { query: 'needle' } })).content, 'src/a.ts:1: needle', 'a search in the project leaves them out');
  assert.equal((await run(read('attached/picture-1.png'))).content, 'shown');
  assert.deepEqual(opened, [[path.join(kept, 'chat', 'picture-1.png'), 'attached/picture-1.png']]);
  assert.deepEqual(asked, []);

  assert.match((await run(read('attached/.env'))).content, /chose not to share attached\/\.env/);
  assert.equal((await run(read('attached/missing.txt'))).content, 'Error: attached/missing.txt doesn\'t exist. list_files with the path "attached" shows the files the user attached.');
  assert.deepEqual(asked.splice(0), ['sensitive']);
  for (const call of [edit('attached/report.txt', 'one', 'two'), { name: 'delete_file', args: { path: 'attached/report.txt' } } as const]) {
    env.denied.length = 0; // as with the next message of the user
    await run(call);
    assert.deepEqual(asked.splice(0), ['outside'], call.name);
  }
  assert.equal(await readFile(path.join(kept, 'demo/report.txt'), 'utf8'), 'one\nneedle\n');

  // a folder of the project with this name comes first
  const own = await project({ 'attached/own.txt': 'needle\n' });
  const there = await toolEnv(own, () => 'deny', { place: new Place({ pins: [], roots: [own], attached: { pictures: path.join(kept, 'chat'), of: () => path.join(kept, 'demo') } }), home: kept });
  assert.equal((await there.run({ name: 'list_files', args: { path: 'attached' } })).content, 'attached/\n  own.txt');
  assert.equal((await there.run({ name: 'search_code', args: { query: 'needle', path: 'attached' } })).content, 'attached/own.txt:1: needle');

  // a link in there opens nothing that the user didn't attach
  try {
    await symlink(path.join(kept, 'elsewhere'), path.join(kept, 'demo', 'link'), 'junction');
  } catch {
    return t.diagnostic('no links here');
  }
  env.denied.length = 0;
  await run(read('attached/link/private.txt'));
  assert.deepEqual(asked, ['outside']);
});

test('a picture, and a file that holds no text, say what they are', async () => {
  const root = await project({ 'a.pdf': '%PDF-1.7\n\0\0', 'b.dat': '\0\0\x01\x02\0', 'ansi.txt': '' });
  await writeFile(path.join(root, 'shot.png'), pngOf(20, 10));
  await writeFile(path.join(root, 'ansi.txt'), Buffer.from('Gr\xfc\xdfe\r\n', 'latin1'));
  const { run } = await toolEnv(root, () => 'stop');
  const read = async (file: string): Promise<string> => (await run({ name: 'read_file', args: { path: file } })).content;
  assert.equal(await read('a.pdf'), "a.pdf can't be shown as text (PDF document).");
  assert.equal(await read('b.dat'), "b.dat can't be shown as text (DAT file).");
  // where nothing shows a picture to a model
  assert.equal(await read('shot.png'), "shot.png can't be shown as text (PNG picture).");
  assert.equal(await read('ansi.txt'), 'ansi.txt (lines 1-1 of 1)\nGrüße');
  assert.equal((await run({ name: 'search_code', args: { query: 'grüße' } })).content, 'ansi.txt:1: Grüße');
  // a change would save the whole file in another encoding
  assert.match((await run(edit('ansi.txt', 'Grüße', 'Hallo'))).content, /UTF-8/);
});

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
    'z/big.txt': `needle\n${'x'.repeat(1024 * 1024)}\n`,
  });
  const { run } = await toolEnv(root, () => 'stop');
  const r = await run({ name: 'search_code', args: { query: 'needle' } });
  assert.match(r.content, /\[50 of over 1000 hits shown\. The search stopped there: narrow the query or the path\.\]/);
  assert.equal(r.meta, 'over 1000 hits');
  const folder = await run({ name: 'search_code', args: { query: 'needle', path: 'z' } });
  assert.equal(folder.content, 'z/late.txt:1: needle\n[1 file over 1 MB was not searched.]');
  // a file that the model names is searched as far as it can be read
  const big = await run({ name: 'search_code', args: { query: 'needle', path: 'big.txt' } });
  assert.deepEqual([big.content, big.meta], ['big.txt:1: needle', '1 hit']);
  const binary = await run({ name: 'search_code', args: { query: 'needle', path: 'big.bin' } });
  assert.deepEqual([binary.content, binary.meta], ['No matches for "needle".\n[big.bin can\'t be searched as text (BIN file).]', 'no matches · incomplete']);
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

// ---------- second brains ----------

const BRAIN = {
  'BRAIN.md': '---\nname: homelab\ndescription: My servers\nlocal-only: private\n---\n\nA page has one topic.\n',
  'wiki/index.md': '# Index\n\n- [[Backups]]: when they run\n- [[Logins]]: where they are kept\n',
  'wiki/Backups.md': '# Backups\n\nThe backups run at 2:40.\nThe second copy goes to the attic.\n',
  'wiki/people/Logins.md': '---\ntags: [private]\n---\n\nThe login for the backups is in the safe.\n',
  'raw/invoice.md': 'The disk for the backups cost 120.\n',
};

/** A call in a project, or without one, with a brain that is switched on. Its folder isn't in the focus, unless it is the project itself. */
async function withBrain({ outside = false, root, isProject = false, answer = () => 'deny', over = {} }: { outside?: boolean; root?: string; isProject?: boolean; answer?: (card: Approval) => string; over?: Partial<ToolEnv> } = {}) {
  const dir = await project(BRAIN);
  const given = new Set<string>();
  const brains = new BrainGate(await new BrainReader().read([dir]), outside, given);
  const roots = isProject ? [dir] : root ? [root] : [];
  const place = new Place({ pins: [], roots, brains: brains.brains });
  return { dir, given, ...(await toolEnv(dir, answer, { place, focus: await Focus.create(roots), brains, ...over })) };
}

test('the pages of a brain are read without a card, by the paths models use for them', async () => {
  const root = await project({ 'src/app.ts': 'const backups = 1;\n' });
  for (const over of [{ root }, {}]) {
    const { run, asked } = await withBrain(over);
    const read = async (file: string): Promise<string> => (await run({ name: 'read_file', args: { path: file } })).content;
    const page = 'brains/homelab/wiki/Backups.md (lines 1-4 of 4)\n# Backups';
    for (const file of ['brains/homelab/wiki/Backups.md', '/brains/homelab/wiki/Backups.md', '../brains/HomeLab/wiki/backups.md', 'brains\\homelab\\wiki\\Backups.md', 'brains/homelab/Backups', 'brains/homelab/wiki/people/Backups.md']) assert.equal((await read(file)).slice(0, page.length).toLowerCase(), page.toLowerCase(), file);
    assert.match(await read('brains/homelab/BRAIN.md'), /A page has one topic/);
    assert.match(await read('brains/homelab/wiki/people/Logins.md'), /in the safe/, 'the model is inside the network');
    assert.equal(await read('brains/homelab/wiki/gone.md'), "Error: brains/homelab/wiki/gone.md doesn't exist. The brains are brains/homelab. brains/<name>/wiki/index.md has one line for each page.");
    assert.equal(await read('brains/other/wiki/index.md'), "Error: brains/other/wiki/index.md doesn't exist. The brains are brains/homelab. brains/<name>/wiki/index.md has one line for each page.");
    assert.deepEqual(asked, []);
  }
});

test('the sources of a brain ask like any other file, and so does every change', async () => {
  const root = await project({});
  const { run, asked, dir } = await withBrain({ root, answer: (card) => (card.type === 'outside' ? 'once' : card.type === 'edit' ? 'apply' : 'delete') });
  assert.match((await run({ name: 'read_file', args: { path: 'brains/homelab/raw/invoice.md' } })).content, /cost 120/);
  assert.deepEqual(asked.splice(0), ['outside']);
  assert.equal((await run(edit('brains/homelab/wiki/Backups.md', '2:40', '3:10'))).content, 'Changed brains/homelab/wiki/Backups.md (+1 −1).');
  assert.equal((await run({ name: 'write_file', args: { path: 'brains/homelab/wiki/New page.md', content: '# New page\n' } })).content, 'Created brains/homelab/wiki/New page.md (1 line).');
  assert.equal((await run({ name: 'delete_file', args: { path: 'brains/homelab/raw/invoice.md' } })).content, 'Deleted brains/homelab/raw/invoice.md.');
  assert.deepEqual(asked, ['outside', 'edit', 'outside', 'edit', 'outside', 'delete']);
  assert.match(await readFile(path.join(dir, 'wiki', 'Backups.md'), 'utf8'), /3:10/);
  // only reading goes by the name alone: a change to the wrong page would be worse than a question back
  assert.match((await run(edit('brains/homelab/Backups', '3:10', '4:10'))).content, /^Error: brains\/homelab\/Backups doesn't exist/);
});

test('"brains" lists and searches all pages of all brains, and nothing else in their folders', async () => {
  const root = await project({ 'src/app.ts': 'const backups = 1;\n' });
  const { run, asked } = await withBrain({ root });
  const list = async (folder?: string): Promise<string> => (await run({ name: 'list_files', args: { path: folder } })).content;
  const search = async (query: string, where?: string) => (await run({ name: 'search_code', args: { query, path: where } })).content;
  for (const folder of ['brains', '../brains/', 'brains/homelab', 'brains/homelab/']) {
    const content = await list(folder);
    assert.match(content, /^brains\/homelab\/\n/, folder);
    for (const name of ['index.md', 'Backups.md', 'Logins.md']) assert.ok(content.includes(name), `${name} in ${folder}`);
    assert.doesNotMatch(content, /invoice|BRAIN/);
  }
  assert.doesNotMatch(await list('brains/homelab/wiki/people'), /Backups/);
  assert.doesNotMatch(await list(), /homelab/);

  for (const where of ['brains', 'brains/homelab', 'brains/homelab/wiki']) assert.equal(await search('backups run', where), 'brains/homelab/wiki/Backups.md:3: The backups run at 2:40.', where);
  assert.equal(await search('attic', 'brains/homelab/wiki/Backups.md'), 'brains/homelab/wiki/Backups.md:4: The second copy goes to the attic.');
  assert.equal(await search('cost 120', 'brains'), 'No matches for "cost 120".');
  // a search of the project says that there is more to search
  assert.equal(await search('backups'), 'src/app.ts:1: const backups = 1;');
  assert.equal(await search('attic'), 'No matches for "attic".\n[The user\'s brains weren\'t searched: that takes the path "brains".]');
  assert.deepEqual(asked, []);
});

test('without a project, no path means the brains, and a folder of the project called brains comes first', async () => {
  const alone = await withBrain();
  assert.match((await alone.run({ name: 'list_files', args: {} })).content, /^brains\/homelab\/\n/);
  assert.match((await alone.run({ name: 'search_code', args: { query: 'attic' } })).content, /^brains\/homelab\/wiki\/Backups\.md:4:/);
  assert.deepEqual(alone.asked, []);

  const own = await withBrain({ root: await project({ 'brains/homelab/wiki/index.md': 'of the project\n' }) });
  assert.match((await own.run({ name: 'read_file', args: { path: 'brains/homelab/wiki/index.md' } })).content, /of the project/);
  assert.doesNotMatch((await own.run({ name: 'list_files', args: { path: 'brains' } })).content, /Backups/);
  assert.match((await own.run({ name: 'read_file', args: { path: 'brains/homelab/wiki/Backups.md' } })).content, /2:40/, 'what the project does not have is still found');
});

test('a server outside the network never gets a local note: not read, listed, searched or changed, also not in the focus', async () => {
  for (const isProject of [false, true]) {
    const { run, given } = await withBrain({ outside: true, isProject, answer: (card) => (card.type === 'outside' ? 'once' : 'apply') });
    const at = (rel: string): string => (isProject ? rel : `brains/homelab/${rel}`);
    const note = at('wiki/people/Logins.md');
    const refused = { content: `${note} stays in the user's network, and you run outside it. Do without it, and say so if it matters.`, state: 'rejected', meta: 'stays in your network' };
    assert.deepEqual(await run({ name: 'read_file', args: { path: note } }), refused);
    // a miss would show the closest lines
    assert.deepEqual(await run(edit(note, 'The login for the backup is', 'x')), refused);
    assert.deepEqual(await run({ name: 'write_file', args: { path: note, content: 'x' } }), refused);
    assert.deepEqual(await run({ name: 'delete_file', args: { path: note } }), refused);
    for (const folder of [at(''), at('wiki'), at('wiki/people')]) assert.doesNotMatch((await run({ name: 'list_files', args: { path: folder } })).content, /Logins/, folder);
    const found = (await run({ name: 'search_code', args: { query: 'login|backups', regex: true, path: at('wiki') } })).content;
    assert.match(found, /Backups\.md:3:/);
    assert.doesNotMatch(found, /Logins|safe/);
    assert.equal(given.size, 0);
  }
});

test('the index goes to a server outside the network without the lines about local notes, and those lines are never lost', async () => {
  const { run, dir } = await withBrain({ outside: true, isProject: true, answer: () => 'apply' });
  const index = 'wiki/index.md';
  const { content } = await run({ name: 'read_file', args: { path: index } });
  assert.equal(content, `wiki/index.md (lines 1-4 of 4)\n# Index\n\n- [[Backups]]: when they run\n${MASK} (this line stays in the user's network)`);
  assert.equal((await run({ name: 'search_code', args: { query: 'kept' } })).content, 'No matches for "kept".');

  // with the mark in place of the line, and without the line
  for (const text of [content.split('\n').slice(1).join('\n'), '# Index\n\n- [[Backups]]: when they run\n']) {
    const written = await run({ name: 'write_file', args: { path: index, content: `${text}\n- [[New page]]: new\n` } });
    assert.equal(written.content, "Error: Refused: some lines of wiki/index.md stay in the user's network, and a new text for the whole file would lose them. Change the other lines with replace_in_file.");
  }
  assert.equal((await run(edit(index, '- [[Backups]]: when they run', `- [[Backups]]: when they run\n${MASK} (this line stays in the user's network)`))).meta, 'masked');
  const missed = await run(edit(index, '- [[Backups]]: when it runs', 'x'));
  assert.equal(missed.content, "Error: The edit failed in wiki/index.md: The search text wasn't found.\nNothing was changed. Read the file again and copy the search text exactly.", 'without the lines around it');
  assert.equal((await run(edit(index, '- [[Backups]]: when they run', '- [[Backups]]: when they run\n- [[New page]]: new'))).state, 'done');
  assert.equal(await readFile(path.join(dir, index), 'utf8'), '# Index\n\n- [[Backups]]: when they run\n- [[New page]]: new\n- [[Logins]]: where they are kept\n');
});

test('what a model inside the network reads or writes of the local notes is remembered for the chat', async () => {
  const note = 'brains/homelab/wiki/people/Logins.md';
  const known = async (call: ValidCall): Promise<string[]> => {
    const { run, given } = await withBrain({ answer: (card) => (card.type === 'outside' ? 'once' : 'reject') });
    await run(call);
    return [...given];
  };
  assert.deepEqual(await known({ name: 'read_file', args: { path: note } }), [note]);
  assert.deepEqual(await known({ name: 'search_code', args: { query: 'safe', path: 'brains' } }), [note]);
  assert.deepEqual(await known({ name: 'list_files', args: { path: 'brains' } }), ['the names of notes in brains/homelab']);
  assert.deepEqual(await known(edit(note, 'no such line', 'x')), [note]);
  // its text is in the chat, although the user rejected the change
  assert.deepEqual(await known({ name: 'write_file', args: { path: 'brains/homelab/wiki/Doctor.md', content: 'On Monday #private\n' } }), ['brains/homelab/wiki/Doctor.md']);
  assert.deepEqual(await known({ name: 'read_file', args: { path: 'brains/homelab/wiki/Backups.md' } }), []);
  assert.deepEqual(await known({ name: 'search_code', args: { query: 'attic', path: 'brains' } }), []);
});

test('a command that can print local notes asks when the model is outside the network, and the card says why', async () => {
  const policy = { safe: ['git status'], denied: [] };
  const git = (command: string): ValidCall => ({ name: 'run_command', args: { command } });
  const command = git('git status');
  const reasons: string[] = [];
  const answer = (card: Approval): string => {
    if (card.type === 'command') reasons.push(card.reason ?? '');
    return 'reject';
  };
  const auto = { auto: true, policy };
  const about = 'can print notes that stay in your network, and the model runs outside it.';
  const { run } = await withBrain({ outside: true, isProject: true, answer, over: auto });
  await run(command);
  await run(git('git log'));
  assert.deepEqual(reasons.splice(0), [`Needs your OK: it ${about}`, `Needs your OK: "git" isn't on the list of safe commands. It ${about}`]);

  const elsewhere = await withBrain({ outside: true, root: await project({}), answer, over: auto });
  await elsewhere.run(command);
  const inside = await withBrain({ isProject: true, answer, over: auto });
  await inside.run(command);
  assert.equal(reasons.length, 0, 'both ran by themselves');
  const marks = ['what a command printed in or around brains/homelab'];
  assert.deepEqual([[...elsewhere.given], [...inside.given]], [[], marks]);

  // from another folder, it is enough that a command names the brain or a folder around it
  for (const place of [elsewhere.dir, path.join(elsewhere.dir, 'wiki', 'people', 'Logins.md'), path.dirname(elsewhere.dir)]) {
    await elsewhere.run(git(`git status "${place}"`));
    assert.match(reasons.splice(0).join(), /^Needs your OK: .* is outside the focus\. It can print notes that stay in your network/, place);
  }
  const near = await withBrain({ root: await project({}), answer, over: auto });
  await near.run(git(`git status "${path.relative(near.env.place.main, near.dir)}"`));
  assert.deepEqual([...near.given], marks);
});
