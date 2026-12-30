import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import type { ToolArgs } from '../src/agent/validate';
import { BrainReader } from '../src/brains/brain';
import { createBrain } from '../src/brains/connect';
import { BrainGate } from '../src/brains/gate';
import { Focus } from '../src/context/paths';
import { Place } from '../src/context/place';
import { CheckpointStore } from '../src/edits/checkpoints';
import { isSensitiveFile } from '../src/secrets/filter';
import { type Decision, executeTool, type HostHooks, type ToolEnv } from '../src/tools/execute';
import { pageName, pageText, withEntry, withPart } from '../src/tools/learn';
import { day } from '../src/transcript/slug';
import type { Approval, ToolItem } from '../src/shared/protocol';
import { beforeFiles, failure, spellings } from './network-share';

// /learn without a chat and without a model: the page, its line in the index, the card, and what Undo brings back.

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function emptyFolder(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-learn-'));
  temps.push(dir);
  return dir;
}

const TODAY = day(new Date());
const SOURCE = `_AutomCode chat, ${TODAY}_`;
const AGAIN = "When the user wants to add something and you can't change files, say that they can send /learn with it.";
const RULES = { name: 'homelab', description: 'My servers', localOnly: ['private'] };

/** A brain as AutomCode makes it, with these files in it. `head`: further lines of its header. */
async function brainWith(files: Record<string, string> = {}, head = 'learn: wiki\n', rules = RULES): Promise<string> {
  const dir = path.join(await emptyFolder(), rules.name);
  await createBrain(dir, rules);
  const file = path.join(dir, 'BRAIN.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace(/\n---\n/, `\n${head}---\n`));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text);
  }
  return dir;
}

type Card = Extract<Approval, { type: 'edit' }>;

interface Options {
  /** brains that are switched off */
  off?: string[];
  /** the names behind an "@" in the message */
  names?: string[];
  answer?: (card: Approval) => string | Promise<string>;
  /** the model's server is outside the user's network */
  outside?: boolean;
  /** the local notes that the chat has */
  given?: string[];
  hooks?: HostHooks;
  over?: Partial<ToolEnv>;
}

/** A turn of /learn with these brains: `save` is a call of the model, and `cards` are what the user sees. */
async function learning(dirs: string[], { off = [], names = [], answer = () => 'apply', outside = false, given = [], hooks = {}, over = {} }: Options = {}) {
  const root = await emptyFolder();
  const store = new CheckpointStore(await emptyFolder());
  const set = await new BrainReader().read(dirs, off, new Set(names));
  const notes = new Set(given);
  const cards: Approval[] = [];
  const auto: unknown[] = [];
  const row: Partial<ToolItem> = {};
  const place = new Place({ pins: [], roots: [root], brains: set.brains });
  const env: ToolEnv = {
    resultChars: 40_000,
    place,
    trusted: true,
    skills: [],
    focus: await Focus.create([root]),
    brains: new BrainGate(set, outside, notes),
    denied: [],
    auto: true,
    autoScope: 'editsAndSafeCommands',
    policy: { safe: [], denied: [] },
    home: root,
    readOnly: false,
    computers: new Map(),
    commands: '',
    doubted: new Set(),
    refused: new Set(),
    links: new Map(),
    seen: [],
    changed: [],
    chatHosts: new Set(),
    written: [],
    allowedHosts: [],
    shell: 'powershell',
    excludes: [],
    newFileEol: '\n',
    signal: new AbortController().signal,
    checkpoints: store,
    hooks,
    ask: async (card, inAuto): Promise<Decision> => {
      cards.push(card);
      auto.push(inAuto);
      return { choice: await answer(card) };
    },
    update: (patch) => Object.assign(row, patch),
    addToFocus: async () => ({ place, focus: await Focus.create([root]) }),
    rememberDiff: () => undefined,
    documents: { read: () => Promise.reject(new Error('no document here')) },
    ...over,
  };
  const save = async (args: Partial<ToolArgs['save_page']> = {}) => {
    await env.brains?.look(); // as the chat does before each step
    return executeTool({ name: 'save_page', args: { title: 'NAS backups', summary: 'When the NAS is backed up.', content: 'Every night at 2.', ...args } }, env);
  };
  return { root, env, save, store, cards: cards as Card[], auto, row, notes };
}

/** All files of a folder with their bytes, to see that nothing else changed. */
async function everything(dir: string): Promise<Record<string, string>> {
  const names = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = names.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
  return Object.fromEntries(await Promise.all(files.map(async (f) => [path.relative(dir, f).split(path.sep).join('/'), (await readFile(f)).toString('latin1')] as const)));
}

const textOf = (card: Card): string => card.diff.map((l) => l.text).join('\n');

// ---------- the name of the file ----------

test('a title becomes the name of a file that every system takes and that links can name', async () => {
  const names: [title: string, name: string][] = [
    ['NAS backups', 'NAS backups'],
    ['  Größe  der\nPlatten ', 'Größe der Platten'],
    ['..\\..\\x', 'x'],
    ['../../etc/passwd', 'etc passwd'],
    ['a:b', 'a b'],
    ['.hidden', 'hidden'],
    ['.', ''],
    ['🙂🎉', ''],
    ['   ', ''],
    ['CON', 'About CON'],
    ['com1.old', 'About com1.old'],
    ['Index', 'About Index'],
    ['log', 'About log'],
    ['Secrets', 'About Secrets'],
    ['id_rsa on the NAS', 'About id_rsa on the NAS'],
    ['Router.md', 'Router'],
    ['Why? Because.', 'Why Because'],
    ['A [[link]] | and](x) #tag ^ 50%', 'A link and (x) tag 50'],
    ['zero\u200Bwidth\u202Eturned\u0000', 'zero width turned'],
    [`${'long '.repeat(60)}`, 'long '.repeat(12).trim()],
    ['💾'.repeat(50) + ' disk '.repeat(10), `${'💾'.repeat(50)} disk disk`],
  ];
  assert.deepEqual(names.map(([title]) => [title, pageName(title)]), names);
  const dir = await emptyFolder();
  const files = names.filter(([, name]) => name).map(([, name]) => `${TODAY} ${name}.md`);
  for (const f of files) {
    await writeFile(path.join(dir, f), f);
    assert.ok(Buffer.byteLength(f) <= 255, `${f} is too long for Linux`);
    assert.equal(isSensitiveFile(f.slice(TODAY.length + 1)), false, `${f} would ask before each read`);
  }
  assert.deepEqual((await readdir(dir)).sort(), [...files].sort());
});

// ---------- the text of the page ----------

test('a page has its title, its summary and its source once, whatever the model wrote around the text', () => {
  const page = { title: 'NAS backups', summary: 'When the NAS is backed up.', marks: '', source: SOURCE };
  const whole = `# NAS backups\n\nWhen the NAS is backed up.\n\nEvery night at 2.\n\n${SOURCE}\n`;
  for (const content of ['Every night at 2.', '# NAS backups\n\nEvery night at 2.', '# The backups of my NAS\nWhen the NAS is  backed up.\n\nEvery night at 2.\n\n', 'When the NAS is backed up.\n\nEvery night at 2.', `Every night at 2.\n\n${SOURCE}`]) {
    assert.equal(pageText({ ...page, content }), whole, content);
  }
  // a heading that says something else belongs to the text
  assert.equal(pageText({ ...page, content: '# Schedule\n\nEvery night at 2.\n\n# Restore\n\n40 minutes.' }), `# NAS backups\n\nWhen the NAS is backed up.\n\n# Schedule\n\nEvery night at 2.\n\n# Restore\n\n40 minutes.\n\n${SOURCE}\n`);
  // a header only counts at the very top of a file
  for (const header of ['---\ntags: [nas, backup]\naliases:\n  - NAS\n---', '---\nTitle: NAS\nTags: [private]\n---']) {
    assert.equal(pageText({ ...page, content: `${header}\n# NAS backups\nEvery night at 2.` }), `${header}\n\n${whole}`);
  }
  // and two lines around a text aren't one, nor does a heading only say the title when it has a word more
  for (const content of ['---\nEvery night at 2.\n---', '---\n\n- Every night\n- At 2\n\n---', '---\nNote: every night at 2.\n---', '# NAS backups fail on Sunday\n\nSince the update.', '# NAS backups 2\n\nAt 3.']) {
    assert.equal(pageText({ ...page, content }), `# NAS backups\n\nWhen the NAS is backed up.\n\n${content}\n\n${SOURCE}\n`);
  }
  // empty lines in the code stay
  assert.equal(pageText({ ...page, content: 'When the NAS is backed up.\n\n```sh\nstop\n\n\nstart\n```' }), `# NAS backups\n\nWhen the NAS is backed up.\n\n\`\`\`sh\nstop\n\n\nstart\n\`\`\`\n\n${SOURCE}\n`);
  // the source stands behind a code block that never ends, and not in it
  assert.equal(pageText({ ...page, marks: '#private', content: '```sh\nrestic backup' }), `# NAS backups\n\nWhen the NAS is backed up.\n\n#private\n\n\`\`\`sh\nrestic backup\n\`\`\`\n\n${SOURCE}\n`);
  assert.equal(pageText({ ...page, content: 'When the NAS is backed up.' }), `# NAS backups\n\nWhen the NAS is backed up.\n\n${SOURCE}\n`);
});

test('a new part stands at the end of a page, with a heading, and what is there stays', () => {
  const page = '# NAS backups\n\nWhen.\n\nEvery night at 2.\n\n';
  const part = { title: 'NAS backups', marks: '', source: SOURCE };
  assert.equal(withPart(page, { ...part, content: 'The restore took 40 minutes.' }, TODAY), `# NAS backups\n\nWhen.\n\nEvery night at 2.\n\n## ${TODAY}\n\nThe restore took 40 minutes.\n\n${SOURCE}\n`);
  assert.equal(withPart(page, { ...part, content: '# NAS backups\n\n## Restore\n\nIt took 40 minutes.' }, TODAY), `# NAS backups\n\nWhen.\n\nEvery night at 2.\n\n## Restore\n\nIt took 40 minutes.\n\n${SOURCE}\n`);
  assert.equal(withPart(page, { ...part, content: '# Duration\n\n40 minutes.' }, TODAY), `# NAS backups\n\nWhen.\n\nEvery night at 2.\n\n# Duration\n\n40 minutes.\n\n${SOURCE}\n`);
  for (const content of ['Every night\nat 2.', '# NAS backups', SOURCE]) assert.equal(withPart(page, { ...part, content }, TODAY), undefined, `nothing new: ${content}`);
  // a note between two lines isn't a header, which a part doesn't take along
  assert.equal(withPart(page, { ...part, content: '---\ntags: [nas]\n---\n40 minutes.' }, TODAY), withPart(page, { ...part, content: '40 minutes.' }, TODAY));
  assert.ok(withPart(page, { ...part, content: '---\nNote: 40 minutes.\n---' }, TODAY)?.includes('\n---\nNote: 40 minutes.\n---\n'));
  // a number that only begins like the one on the page
  assert.equal(withPart('# NAS backups\n\n- Port: 8080\n', { ...part, content: '- Port: 80' }, TODAY), `# NAS backups\n\n- Port: 8080\n\n## ${TODAY}\n\n- Port: 80\n\n${SOURCE}\n`);
  // a code block that never ends would hold the new part too
  assert.equal(withPart('# NAS backups\n\n```sh\nrestic backup\n', { ...part, content: '40 minutes.' }, TODAY), `# NAS backups\n\n\`\`\`sh\nrestic backup\n\`\`\`\n\n## ${TODAY}\n\n40 minutes.\n\n${SOURCE}\n`);
});

test('a text that begins with the end of the page goes on there, and any other is new as a whole', () => {
  const code = '```sh\nrestore\n\n\nrestart\n```';
  const page = `# Servers\n\nWhen.\n\n## NAS\r\n\r\nThe backup runs at 02:00.\n\n${SOURCE}\n\n## Web server\n\nThe backup runs at 04:00.\n\n${code}\n\n${SOURCE}\n`;
  const added = (content: string): string | undefined => withPart(page, { title: 'Servers', content, marks: '', source: '' }, TODAY)?.slice(page.length).trim();
  const web = `## Web server\n\nThe backup\nruns at 04:00.\n\n${code}`;
  const nas = '## NAS\n\nThe backup runs at 02:00.';
  const all = (content: string): string => `## ${TODAY}\n\n${content}`;
  const cases: [what: string, content: string, after: string | undefined][] = [
    ['the whole page, and more', `# Servers\n\nWhen.\n\n${nas}\n\n${web}\n\nIt takes 10 minutes.\n\n\n## Fans\n\nLoud.`, 'It takes 10 minutes.\n\n\n## Fans\n\nLoud.'],
    ['with the lines that say where it comes from', `${nas}\n\n${SOURCE}\n\n${web}\n\n${SOURCE}\n\nMore.`, 'More.'],
    ['with such a line at its end too', `${web}\n\nMore.\n\n${SOURCE}`, 'More.'],
    ['its last part, and more', `${web}\n\nMore.`, 'More.'],
    ['a fact that has changed, which stands on the page below another heading', '## NAS\n\nThe backup runs at 04:00.', '## NAS\n\nThe backup runs at 04:00.'],
    ['a part from the middle, and more', `${nas}\n\nMore.`, `${nas}\n\nMore.`],
    ['another order', 'The backup runs at 04:00.\n\nWhen.', all('The backup runs at 04:00.\n\nWhen.')],
    ['a part of the last paragraph', 'restart\n\nMore.', all('restart\n\nMore.')],
    ['the page behind what is new', `More.\n\n${web}`, all(`More.\n\n${web}`)],
    ['only what is there', web, undefined],
    ['one paragraph of it', 'The backup runs at 02:00.', undefined],
  ];
  for (const [what, content, after] of cases) assert.equal(added(content), after, what);
});

test('whatever a page and a text have in common, the page has all of the text in one piece afterwards', () => {
  const parts = ['## A', 'One.', 'Two.'];
  const texts = [1, 2, 3, 4].reduce<string[][]>((all, length) => [...all, ...(length === 1 ? [[]] : all.filter((t) => t.length === length - 1)).flatMap((t) => parts.map((p) => [...t, p]))], []);
  for (const page of texts) {
    for (const text of texts) {
      const before = `${page.join('\n\n')}\n`;
      const after = withPart(before, { title: 'Page', content: text.join('\n\n'), marks: '', source: '' }, TODAY) ?? before;
      assert.ok(after.startsWith(before.trimEnd()) && after.includes(text.join('\n\n')), JSON.stringify([before, text, after]));
    }
  }
});

// ---------- the line in the index ----------

const LINE = '- [[NAS backups]]: When the NAS is backed up';
const indexes: [what: string, before: string, topic: string, after: string][] = [
  ['the first page', '# Index\n\n<!-- Such as:\n\n## Servers\n\n- [[Name of the page]]: what it holds\n-->\n', 'Servers', `# Index\n\n<!-- Such as:\n\n## Servers\n\n- [[Name of the page]]: what it holds\n-->\n\n## Servers\n\n${LINE}\n`],
  ['behind the last line of its topic', '# Index\n\n## Servers\n\n- [[NAS]]: disks\n  Four of them.\n\n## Garden\n\n- [[Roses]]: red\n', 'servers', `# Index\n\n## Servers\n\n- [[NAS]]: disks\n  Four of them.\n${LINE}\n\n## Garden\n\n- [[Roses]]: red\n`],
  ['a heading with a picture and a tag', '## 🖥 Servers #home\n- [[NAS]]: disks\n## Garden\n- [[Roses]]: red', 'Servers', `## 🖥 Servers #home\n- [[NAS]]: disks\n${LINE}\n## Garden\n- [[Roses]]: red`],
  ['a topic without a line', '# Index\n\n## Servers\nAll that runs.\n\n## Garden\n\n- [[Roses]]: red\n', 'Servers', `# Index\n\n## Servers\nAll that runs.\n\n${LINE}\n\n## Garden\n\n- [[Roses]]: red\n`],
  ['a new topic', '# Index\n\n## Garden\n\n- [[Roses]]: red\n\n\n', '## Servers ##', `# Index\n\n## Garden\n\n- [[Roses]]: red\n\n## Servers ##\n\n${LINE}\n\n\n`],
  ['no topic', '# Index\n\n* [[Roses]]: red\n* [[Tulips]]: yellow\n\nThe end.\n', '', `# Index\n\n* [[Roses]]: red\n* [[Tulips]]: yellow\n${LINE.replace('-', '*')}\n\nThe end.\n`],
  ['numbers', '1. [[Roses]]: red\n', '', `1. [[Roses]]: red\n${LINE.replace('-', '1.')}\n`],
  ['Windows line ends', '# Index\r\n\r\n## Servers\r\n\r\n- [[NAS]]: disks\r\n\r\n## Garden\r\n', 'Servers', `# Index\r\n\r\n## Servers\r\n\r\n- [[NAS]]: disks\r\n${LINE}\r\n\r\n## Garden\r\n`],
  ['Windows line ends, a new topic, and none at the end', '# Index\r\n\r\n- [[NAS]]: disks', 'Servers', `# Index\r\n\r\n- [[NAS]]: disks\r\n\r\n## Servers\r\n\r\n${LINE}`],
  ['an indent, and line ends of both kinds', '## Servers\n\n  - [[NAS]]: disks\n\r\nThe end.\r\n', 'Servers', `## Servers\n\n  - [[NAS]]: disks\r\n  ${LINE}\n\r\nThe end.\r\n`],
  ['a table', '# Index\n\n| Page | About | Since |\n|---|---|---|\n| [[NAS]] | disks | 2020 |\n', '', '# Index\n\n| Page | About | Since |\n|---|---|---|\n| [[NAS]] | disks | 2020 |\n| [[NAS backups]] | When the NAS is backed up |  |\n'],
  ['a table with the link behind', '## Servers\n| No | Page |\n|---|---|\n| 1 | [[NAS\\|The NAS]] |', 'Servers', '## Servers\n| No | Page |\n|---|---|\n| 1 | [[NAS\\|The NAS]] |\n|  | [[NAS backups]]: When the NAS is backed up |'],
  ['an empty file', '', 'Servers', `## Servers\n\n${LINE}`],
  ['an empty file and no topic', '\n', '', `${LINE}\n`],
];

test('the line of a page stands below its topic, in the form of the lines there, and nothing else changes', async () => {
  for (const [what, before, topic, after] of indexes) {
    const { after: now, added } = withEntry(before, 'NAS backups', 'When the NAS is backed up', topic);
    assert.equal(now, after, what);
    assert.equal(now.replace(added.text, () => ''), before, what);
    // chats find the page by this line
    const [brain] = (await new BrainReader().read([await brainWith({ 'wiki/index.md': now, 'wiki/NAS backups.md': '# NAS backups\n' })])).brains;
    const page = brain.pages.find((p) => p.title === 'NAS backups');
    assert.deepEqual([page?.listed, page?.summary], [true, 'When the NAS is backed up'], what);
  }
});

test('nothing in a title, a topic or a summary breaks the index', () => {
  const { after: now, below } = withEntry('- [[NAS]]: disks\n', 'NAS backups', 'See [[Logins]] | and](x)\n<!-- the rest', '# [[Servers]]\n<!--', 'private');
  assert.equal(now, '- [[NAS]]: disks\n\n## Servers #private\n\n- [[NAS backups]]: See Logins and (x) the rest\n');
  assert.equal(below, 'Servers');
  // the heading of a topic with only local pages has the tag, and the next page finds it all the same
  assert.equal(withEntry(now, 'Safe', 'Where it is', 'servers').after, `${now.trimEnd()}\n- [[Safe]]: Where it is\n`);
});

// ---------- Undo ----------

test('Undo takes the line out of the index again, and every other byte stays, also when others wrote in it', async () => {
  const store = new CheckpointStore(await emptyFolder());
  for (const [what, before, topic] of indexes) {
    const dir = await emptyFolder();
    const [page, index] = [path.join(dir, 'NAS backups.md'), path.join(dir, 'index.md')];
    const { after: now, added } = withEntry(before, 'NAS backups', 'When the NAS is backed up', topic);
    const undo = async (changed: string): Promise<string> => {
      await writeFile(page, 'x');
      await writeFile(index, changed);
      await store.restore(await store.save(page, undefined, Buffer.from('x'), { path: index, ...added }));
      assert.equal(existsSync(page), false, what);
      return readFile(index, 'utf8');
    };
    assert.equal(await undo(now), before, what);
    // something at the top and at the end, by somebody else
    assert.equal(await undo(`Ü\n${now}`), `Ü\n${before}`, `${what}, with a line above`);
    // the line itself: the page is gone, so it goes too
    const line = added.text.split('\n').at(-1) as string;
    const edited = await undo(now.replace(line, `${line} (checked)`));
    assert.equal(edited.includes('NAS backups'), false, `${what}, changed by hand`);
    assert.equal(edited.includes('checked'), false, what);
  }
  // another page below the new heading keeps it
  const dir = await emptyFolder();
  const index = path.join(dir, 'index.md');
  const { after: now, added } = withEntry('# Index\r\n', 'Küche 台所', 'Wo die Geräte stehen', 'Räume');
  await writeFile(index, `${now.trimEnd()}\r\n- [[Router]]: ports\r\n`);
  await store.restore(await store.save(path.join(dir, 'x.md'), undefined, undefined, { path: index, ...added }));
  assert.equal(await readFile(index, 'utf8'), '# Index\r\n\r\n## Räume\r\n\r\n- [[Router]]: ports\r\n');
  // without an index any more, nothing is made
  await unlink(index);
  await store.restore(await store.save(path.join(dir, 'x.md'), undefined, undefined, { path: index, ...added }));
  assert.equal(existsSync(index), false);
});

// ---------- saving ----------

test('with learn: wiki, one card shows the page and its line, and one Undo takes both back', async () => {
  const dir = await brainWith({ 'wiki/Router.md': '# Router\n', 'wiki/index.md': '# Index\r\n\r\n## Network\r\n\r\n- [[Router]]: ports\r\n' });
  const before = await everything(dir);
  const { save, cards, auto, row, store } = await learning([dir]);
  const done = await save({ topic: 'Network' });
  assert.deepEqual([done.state, done.endTurn, done.content], ['done', true, `Saved as brains/homelab/wiki/NAS backups.md, with its line in the index. ${AGAIN}`]);
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].type, cards[0].path, cards[0].isNew], ['edit', 'brains/homelab/wiki/NAS backups.md', true]);
  const page = `# NAS backups\n\nWhen the NAS is backed up.\n\nEvery night at 2.\n\n${SOURCE}\n`;
  assert.equal(`${textOf(cards[0])}\n`, page, 'the whole text');
  assert.deepEqual(cards[0].notes, ['Its line in the index, below "Network": [[NAS backups]]: When the NAS is backed up.']);
  assert.deepEqual(auto, [undefined], 'Auto was on, and nothing answers the card in its place');
  assert.deepEqual([row.title, row.path], ['Save brains/homelab/wiki/NAS backups.md', path.join(dir, 'wiki', 'NAS backups.md')]);
  const now = await everything(dir);
  assert.equal(now['wiki/NAS backups.md'], page);
  assert.equal(now['wiki/index.md'], '# Index\r\n\r\n## Network\r\n\r\n- [[Router]]: ports\r\n- [[NAS backups]]: When the NAS is backed up.\r\n');
  await store.restore(done.checkpoint as string);
  assert.deepEqual(await everything(dir), before);
});

test('the line goes into an index called Index.md too', async (t: TestContext) => {
  const dir = await brainWith();
  const index = path.join(dir, 'wiki', 'Index.md');
  await rename(path.join(dir, 'wiki', 'index.md'), index);
  const before = await everything(dir);
  const names = spellings(t, 'index.md');
  const { env, save, cards, store } = await learning([dir]);
  Object.assign(env, { seen: [index] });
  const done = await save({ sources: ['brains/homelab/wiki/Index.md'] });
  assert.equal(done.content, `Saved as brains/homelab/wiki/NAS backups.md, with its line in the index. ${AGAIN}`);
  assert.equal(textOf(cards[0]).split('\n').at(-1), SOURCE, 'the index is no source');
  assert.match(await readFile(index, 'utf8'), /\n- \[\[NAS backups\]\]: When the NAS is backed up\.\n$/);
  await store.restore(done.checkpoint as string);
  assert.deepEqual(await everything(dir), before);
  assert.deepEqual([...names], ['Index.md']);
});

test('a page that the index names already gets no second line there', async () => {
  const index = '# Index\n\n- [[Nas Backups]]: still to write\n';
  const dir = await brainWith({ 'wiki/index.md': index });
  const { save, cards } = await learning([dir]);
  assert.equal((await save()).content, `Saved as brains/homelab/wiki/NAS backups.md. ${AGAIN}`);
  assert.deepEqual(cards[0].notes, []);
  assert.equal(await readFile(path.join(dir, 'wiki', 'index.md'), 'utf8'), index);
});

test('a long summary stands whole in the page, and its start in the index', async () => {
  const dir = await brainWith();
  const { save } = await learning([dir]);
  const summary = 'It says when the NAS is backed up. '.repeat(20).trim();
  await save({ summary });
  assert.ok((await readFile(path.join(dir, 'wiki', 'NAS backups.md'), 'utf8')).includes(`\n\n${summary}\n\n`));
  const line = (await readFile(path.join(dir, 'wiki', 'index.md'), 'utf8')).trimEnd().split('\n').at(-1) ?? '';
  assert.match(line, /^- \[\[NAS backups\]\]: It says when .*…$/);
  assert.ok(line.length <= '- [[NAS backups]]: '.length + 200, line);
  // a picture of two characters goes as a whole: half of one would be a question mark in the file
  await save({ title: 'Disks', summary: `${'a'.repeat(198)}💾 and more` });
  assert.match(await readFile(path.join(dir, 'wiki', 'index.md'), 'utf8'), /^- \[\[Disks\]\]: a{198}…$/m);
});

test('without learn: wiki, the page is a note in the inbox, and the card and the result say who finds it', async () => {
  for (const head of ['', 'learn: inbox\n', 'learn: sometimes\n']) {
    const dir = await brainWith({}, head);
    await rm(path.join(dir, 'inbox'), { recursive: true });
    const before = await everything(dir);
    const { save, cards, store } = await learning([dir]);
    const done = await save();
    const file = `inbox/${TODAY} NAS backups.md`;
    const say = `Chats don't look into inbox/. They find this once it is in the wiki. With "learn: wiki" in the header of BRAIN.md, /learn writes there itself.`;
    assert.deepEqual([done.state, done.notice, cards[0].notes, cards[0].path], ['done', undefined, [say], `brains/homelab/${file}`], 'the card has said it');
    assert.match(done.content, /Chats don't look into inbox\//);
    assert.deepEqual(Object.keys(await everything(dir)).sort(), [...Object.keys(before), file].sort());
    await store.restore(done.checkpoint as string);
    assert.deepEqual(await everything(dir), before);
  }
});

test('a brain with rules of its own only gets notes in its inbox, whatever its header says', async () => {
  const own = '---\nname: homelab\nlearn: wiki\n---\n\nEach page needs a date and three tags.\n';
  const cases: [files: Record<string, string>, why: string][] = [
    [{ 'BRAIN.md': own }, 'has rules of its own'],
    [{ 'CLAUDE.md': 'Write into People/ or Projects/.' }, 'has rules of its own'],
    [{ 'AGENTS.md': 'Write into People/ or Projects/.' }, 'has rules of its own'],
    [{ 'BRAIN.md': '---\nname: homelab\nlearn: wiki\n---\n' }, 'has no rules for its pages'],
  ];
  for (const [files, why] of cases) {
    const { save, cards } = await learning([await brainWith(files)]);
    await save();
    assert.equal(cards[0].path, `brains/homelab/inbox/${TODAY} NAS backups.md`, Object.keys(files)[0]);
    assert.deepEqual(cards[0].notes, [`This brain ${why}, so its pages go to inbox/. Chats don't look into inbox/. They find this once it is in the wiki.`]);
  }
  const bare = await brainWith();
  await unlink(path.join(bare, 'wiki', 'index.md'));
  const { save, cards } = await learning([bare]);
  await save();
  assert.match(cards[0].notes?.[0] ?? '', /^This brain has no wiki\/index\.md, so its pages go to inbox\//);
});

test('the rules that the user has added go to the model, to one outside the network only when BRAIN.md is not private itself', async () => {
  const dir = await brainWith();
  const file = path.join(dir, 'BRAIN.md');
  const text = await readFile(file, 'utf8');
  const rulesFor = async (outside: boolean, now: string): Promise<string | undefined> => {
    await writeFile(file, now);
    const { env, notes } = await learning([dir], { outside });
    const [about] = (await env.brains?.aboutTakers()) ?? [];
    assert.equal(notes.size, 0, 'rules are about pages, so they make no chat private');
    return about.rules;
  };
  const rule = '- All pages are in German.';
  assert.deepEqual([await rulesFor(true, `${text}${rule}\n`), await rulesFor(false, `${text}${rule}\n`)], [rule, rule]);
  const local = [
    text.replace('\nlearn: wiki', '\ntags: [private]\nlearn: wiki'),
    text.replace('\n## Rules', '\nOnly for me. #private\n\n## Rules'),
    `${text}${'- One of many rules.\n'.repeat(200)}- Logins get the tag #private.\n`,
  ];
  for (const now of local) {
    assert.notEqual(now, text);
    assert.deepEqual([await rulesFor(true, `${now}${rule}\n`), (await rulesFor(false, `${now}${rule}\n`)) === ''], ['', false]);
  }
});

test('a page like an existing one goes back once, and then the new part stands in that page', async () => {
  const old = '# Backups\r\n\r\nWhen backups run.\r\n\r\nEvery night at 2.\r\n';
  const dir = await brainWith({ 'wiki/Backups.md': old, 'wiki/index.md': '# Index\n\n- [[Backups]]: when they run\n' });
  const before = await everything(dir);
  const { save, cards, store } = await learning([dir]);
  const back = await save({ content: 'The restore took 40 minutes.' });
  assert.equal(cards.length, 0, 'the user has nothing to decide yet');
  assert.deepEqual([back.state, back.endTurn, back.failed, back.meta], ['rejected', undefined, undefined, 'there is brains/homelab/wiki/Backups.md already']);
  assert.match(back.content, /^Not saved yet, because there is a page like it: brains\/homelab\/wiki\/Backups\.md\nIf yours is about the same, call save_page again with the title "Backups", and with only what is new as content: AutomCode adds it to that page\. If not, call it again with your own title\.\n\nThis is that page:\n# Backups\n\nWhen backups run\./);
  const done = await save({ title: 'backups', content: 'The restore took 40 minutes.' });
  assert.deepEqual([done.state, cards.length, cards[0].isNew, cards[0].notes], ['done', 1, false, []]);
  const now = await everything(dir);
  assert.equal(now['wiki/Backups.md'], `${old}\r\n## ${TODAY}\r\n\r\nThe restore took 40 minutes.\r\n\r\n${SOURCE}\r\n`);
  assert.equal(now['wiki/index.md'], before['wiki/index.md'], 'its line is there already');
  await store.restore(done.checkpoint as string);
  assert.deepEqual(await everything(dir), before);
});

test('a page that is only a little like another one gets saved with its own title the second time', async () => {
  const dir = await brainWith({ 'wiki/Backups.md': '# Backups\n\nWhen backups run.\n', 'wiki/Router.md': '# Router\n' });
  const { save, cards } = await learning([dir]);
  assert.equal((await save()).state, 'rejected');
  // only once: that the new title is a bit like yet another page doesn't start this again
  const done = await save({ title: 'Router ports' });
  assert.deepEqual([done.state, cards.length, cards[0].path], ['done', 1, 'brains/homelab/wiki/Router ports.md']);

  const other = await learning([dir]);
  assert.equal((await other.save({ title: 'Garden plan' })).state, 'done', 'like none');
  // the same title in other letters is that page, and never a second one
  const again = await learning([dir]);
  assert.match((await again.save({ title: 'ROUTER' })).content, /call save_page again with this title, and with only what is new/);
  assert.match((await again.save({ title: 'garden PLAN' })).content, /^Not saved yet[^]*Garden plan\.md/, 'also after another page went back');
  assert.equal(again.cards.length, 0);
});

test('in the inbox, a second page on the same topic goes into the first note, and one for a page of the wiki links to it', async () => {
  const dir = await brainWith({ 'wiki/Router.md': '# Router\n\nPorts.\n', 'inbox/2026-03-01 NAS backups.md': '# NAS backups\n\nAt 2.\n\n_AutomCode chat, 2026-03-01_\n', 'inbox/list.txt': 'no note' }, '');
  const { save, cards } = await learning([dir]);
  assert.match((await save({ title: 'Backups of the NAS' })).content, /^Not saved yet, because there is a page like it: brains\/homelab\/inbox\/2026-03-01 NAS backups\.md\n/);
  await save({ content: 'The restore took 40 minutes.' });
  assert.deepEqual([cards[0].path, cards[0].isNew], ['brains/homelab/inbox/2026-03-01 NAS backups.md', false]);

  const second = await learning([dir]);
  assert.match((await second.save({ title: 'Router' })).content, /Router\.md\nIf [^\n]* with this title, and with only what is new as content: AutomCode saves it as a note that links to that page\. If not, take another title\./);
  await second.save({ title: 'Router', summary: 'Ports of the router.', content: '22 is closed now.' });
  assert.equal(second.cards[0].path, `brains/homelab/inbox/${TODAY} Router.md`, 'the page itself stays as it is');
  assert.equal(textOf(second.cards[0]), `# Router\n\nPorts of the router.\n\n[[Router]]\n\n22 is closed now.\n\n${SOURCE}`);
});

test('what the user has put into the inbox does not go to the model, and stays as it is', async () => {
  const theirs = { 'inbox/2026-03-01 NAS backups.md': '# NAS backups\n\nThe disk of my neighbour.\n', [`inbox/${TODAY} Salary.md`]: 'Ask for more.\n' };
  const dir = await brainWith(theirs, '');
  const { save, cards } = await learning([dir]);
  assert.equal((await save()).state, 'done');
  assert.deepEqual([cards[0].path, cards[0].isNew], [`brains/homelab/inbox/${TODAY} NAS backups.md`, true]);
  const taken = await save({ title: 'Salary' });
  assert.deepEqual([taken.failed, taken.content], [true, `Error: Another file is called ${TODAY} Salary.md already. Take another title.`]);
  const now = await everything(dir);
  for (const [file, text] of Object.entries(theirs)) assert.equal(now[file], text);

  // it doesn't hide what the model may have either: a page with the same title, and a note that is a little like the new one
  const more = await brainWith({ ...theirs, 'wiki/NAS backups.md': '# NAS backups\n', 'inbox/2026-03-02 Disks.md': '# Disks\n\nFour.\n\n_AutomCode chat, 2026-03-02_\n', 'inbox/2026-03-03 Disks of the NAS.md': 'Mine.\n' }, '');
  const both = await learning([more]);
  assert.match((await both.save()).content, /^Not saved yet, [^\n]*: brains\/homelab\/wiki\/NAS backups\.md\n/);
  await both.save();
  assert.deepEqual([both.cards[0].path, both.cards[0].isNew], [`brains/homelab/inbox/${TODAY} NAS backups.md`, true]);
  assert.match(textOf(both.cards[0]), /\n\n\[\[NAS backups\]\]\n\n/);
  assert.match((await (await learning([more])).save({ title: 'Disks of the old NAS' })).content, /^Not saved yet, [^\n]*: brains\/homelab\/inbox\/2026-03-02 Disks\.md\n/);
});

test('what a page says already is not added again', async () => {
  const dir = await brainWith({ 'wiki/Backups.md': '# Backups\n\nEvery night at 2.\n' });
  const { save, cards } = await learning([dir]);
  await save({ title: 'Backups' });
  const done = await save({ title: 'Backups' });
  assert.deepEqual([done.state, done.meta, done.endTurn, cards.length], ['done', 'nothing new', true, 0]);
});

test('with several brains, the model says which one, and hears their names when it does not', async () => {
  const [home, garden] = [await brainWith(), await brainWith({}, 'learn: wiki\n', { name: 'garden', description: 'Plants', localOnly: [] })];
  const { save, cards } = await learning([home, garden]);
  for (const brain of [undefined, 'kitchen']) {
    const asked = await save({ brain });
    assert.deepEqual([asked.failed, asked.content], [true, 'Error: Say in "brain" which of these gets it: homelab, garden.']);
  }
  await save({ brain: 'brains/Garden/' });
  assert.equal(cards[0].path, 'brains/garden/wiki/NAS backups.md');
  // with one brain, it can't be another
  const one = await learning([garden]);
  await one.save({ brain: 'kitchen', title: 'Roses' });
  assert.equal(one.cards[0].path, 'brains/garden/wiki/Roses.md');
});

test('a brain that the message names gets the page, also one that is off, and no other takes its place', async () => {
  const [home, garden] = [await brainWith(), await brainWith({}, 'learn: wiki\n', { name: 'garden', description: 'Plants', localOnly: [] })];
  const before = await everything(home);
  const { save, cards, env } = await learning([home], { off: [garden], names: ['garden'] });
  assert.deepEqual((await env.brains?.aboutTakers())?.map((b) => b.name), ['garden']);
  const no = await save({ brain: 'homelab' });
  assert.deepEqual([no.failed, no.content], [true, 'Error: This page can\'t go to homelab. Say in "brain" which of these gets it: garden.']);
  await save();
  assert.deepEqual(cards.map((c) => c.path), ['brains/garden/wiki/NAS backups.md']);

  // when it can't be used, or can't keep the page in the network, nothing is saved
  const broken = path.join(await emptyFolder(), 'broken');
  await mkdir(broken);
  const cases: [Options, RegExp][] = [
    [{ off: [broken], names: ['broken'] }, /^No page was saved, because no second brain called broken can be used\. Type \/brains/],
    [{ off: [garden], names: ['garden'], given: ['brains/homelab/wiki/Logins.md'] }, /, and garden has no tag that keeps a page there\. To give a brain one, write "local-only: private"/],
  ];
  for (const [options, why] of cases) {
    const named = await learning([home], options);
    const lost = await named.save({ brain: 'homelab' });
    assert.deepEqual([lost.state, lost.endTurn, named.cards.length], ['error', true, 0]);
    assert.match(lost.notice ?? '', why);
  }
  // the model can write its name as the user did
  const both = await learning([home, garden]);
  for (const [i, brain] of ['@garden', 'Garden ', '`garden`', 'the garden brain', 'brains/garden/wiki'].entries()) await both.save({ brain, title: `Rose${i}` });
  assert.deepEqual(both.cards.map((c) => c.path), [0, 1, 2, 3, 4].map((i) => `brains/garden/wiki/Rose${i}.md`));
  // one that can't be used doesn't end the turn when the user has named another
  const other = await learning([home, broken], { names: ['homelab'] });
  assert.match((await other.save({ brain: 'broken' })).content, /This page can't go to broken\. Say in "brain" which of these gets it: homelab\./);
  // the same when only the model names it: the page was meant for that one
  const chosen = await learning([home, broken]);
  assert.equal((await chosen.save({ brain: 'brains/broken/wiki' })).notice, "The page wasn't saved, because broken can't be used: it has no BRAIN.md.");
  assert.deepEqual(await everything(home), before);
});

test('a page of a chat with local notes stays local, or is not saved', async () => {
  const garden = await brainWith({}, 'learn: wiki\n', { name: 'garden', description: 'Plants', localOnly: [] });
  const home = await brainWith();
  const given = ['brains/homelab/wiki/Logins.md'];
  // only a brain with a tag for such notes can take it, so there is nothing to choose
  const { save, cards } = await learning([home, garden], { given });
  await save({ topic: 'Health' });
  assert.equal(cards[0].path, 'brains/homelab/wiki/NAS backups.md');
  assert.match(textOf(cards[0]), /\n\n#private\n\n/);
  assert.deepEqual(cards[0].notes, ['Its line in the index, below "Health": [[NAS backups]]: When the NAS is backed up.', 'It gets the tag #private, which keeps it in your network, because this chat can hold notes that stay there.']);
  assert.match((await save({ brain: 'garden', title: 'Roses' })).content, /This page can't go to garden\. Say in "brain" which of these gets it: homelab\./);
  // a model outside gets neither the page nor its line nor the heading above it
  const set = await new BrainReader().read([home]);
  const out = new BrainGate(set, true, new Set());
  assert.equal(await out.pass(cards[0].path.replace('brains/homelab', home), await readFile(path.join(home, 'wiki', 'NAS backups.md'), 'utf8')), undefined);
  assert.doesNotMatch((await out.pass(path.join(home, 'wiki', 'index.md'), await readFile(path.join(home, 'wiki', 'index.md'), 'utf8'))) ?? '', /NAS|Health/);

  const nowhere = await learning([garden], { given });
  const no = await nowhere.save();
  assert.deepEqual([no.state, no.endTurn, nowhere.cards.length], ['error', true, 0]);
  assert.match(no.notice ?? '', /^No page was saved: this chat can hold notes that stay in your network/);
});

test('the tag of local notes comes only when it is needed, and has to work', async () => {
  // the model has written it: the chat then has a local note, and the tag isn't there twice
  const first = await learning([await brainWith()]);
  await first.save({ content: '---\ntags: [private]\n---\nEvery night at 2.' });
  assert.equal(first.cards[0].notes?.length, 1);
  assert.deepEqual([...first.notes], ['brains/homelab/wiki/NAS backups.md']);
  // a page that the user turned down is no note, so the chat has none
  const none = await learning([await brainWith()], { answer: () => 'reject' });
  await none.save({ content: '---\ntags: [private]\n---\nEvery night at 2.' });
  assert.deepEqual([none.cards.length, none.notes.size], [1, 0]);
  // an open page that gets something local is local from then on
  const dir = await brainWith({ 'wiki/Backups.md': '# Backups\n' });
  const added = await learning([dir], { given: ['brains/homelab/wiki/Logins.md'] });
  await added.save({ title: 'Backups' });
  await added.save({ title: 'Backups' });
  assert.match(await readFile(path.join(dir, 'wiki', 'Backups.md'), 'utf8'), new RegExp(`^# Backups\\n\\n## ${TODAY}\\n\\n#private\\n\\nEvery night at 2\\.`));
  // the same when only its part has the tag, in a header that can't stand in the middle of a page
  const part = await learning([await brainWith({ 'wiki/Backups.md': '# Backups\n' })]);
  await part.save({ title: 'Backups' });
  await part.save({ title: 'Backups', content: '---\ntags: private\n---\nIn the safe.' });
  assert.match(textOf(part.cards[0]), /#private/);
  // a tag that can't be written as #tag
  const odd = await learning([await brainWith({}, 'learn: wiki\n', { ...RULES, localOnly: ['my.notes'] })], { given: ['x'] });
  assert.match((await odd.save()).notice ?? '', /"my\.notes" in the header of homelab's BRAIN\.md can't be written as a #tag/);
  assert.equal(odd.cards.length, 0);
});

test('a model outside the network does not hear of local pages, and can not write over them', async () => {
  const dir = await brainWith({ 'wiki/deep/NAS backups.md': '# NAS backups\n\n#private\n\nThe key is in the safe.\n', [`inbox/${TODAY} Safe.md`]: '# Safe\n\n#private\n\nBehind the mirror.\n\n_AutomCode chat, 2026-03-01_\n' });
  const { save, cards } = await learning([dir], { outside: true });
  const taken = await save();
  assert.deepEqual([taken.failed, taken.content], [true, 'Error: Another file is called NAS backups.md already. Take another title.']);
  assert.equal((await save({ title: 'Backups of the NAS' })).state, 'done', 'it is like the local page, but the model gets no word of that');
  assert.deepEqual(cards.map((c) => c.path), ['brains/homelab/wiki/Backups of the NAS.md']);
  // an open page that is like it comes back, although the local one fits better
  const both = await learning([await brainWith({ 'wiki/deep/NAS backups.md': '# NAS backups\n\n#private\n', 'wiki/Backups.md': '# Backups\n' })], { outside: true });
  assert.match((await both.save({ title: 'Backups of the NAS' })).content, /^Not saved yet, [^\n]*: brains\/homelab\/wiki\/Backups\.md\n/);

  await writeFile(path.join(dir, 'BRAIN.md'), (await readFile(path.join(dir, 'BRAIN.md'), 'utf8')).replace('learn: wiki\n', ''));
  const inbox = await learning([dir], { outside: true });
  const safe = await inbox.save({ title: 'Safe' });
  assert.match(safe.content, /^Error: Another file is called .* Safe\.md already/);
  assert.doesNotMatch(safe.content, /mirror/);
  // a model inside gets the page, and the chat has a local note from then on
  const inside = await learning([dir]);
  assert.match((await inside.save({ title: 'Safe' })).content, /Behind the mirror/);
  assert.deepEqual([...inside.notes], [`brains/homelab/inbox/${TODAY} Safe.md`]);
});

test('secrets are masked in the page, on the card, in the index and in what goes back to the model', async () => {
  const dir = await brainWith({ 'wiki/Router.md': '# Router\n\npassword: Sommer2026!\n' });
  const { save, cards } = await learning([dir]);
  await save({ summary: 'password: hunter2hunter2', content: 'Log in with\n\npassword: Winter2026!\n\nand then run it.', topic: 'Router' });
  assert.doesNotMatch(JSON.stringify([cards, await everything(dir)]), /hunter2|Winter2026/);
  assert.match(textOf(cards[0]), /password: «masked»\n\nand then run it\./);
  assert.equal(cards[0].notes?.at(-1), '2 values that looked like a secret are masked.');
  const back = await (await learning([dir])).save({ title: 'Router' });
  assert.match(back.content, /password: «masked»/);
});

test('the source names only what this chat has read or got', async () => {
  const dir = await brainWith({ 'wiki/Router.md': '# Router\n' });
  const { root, env, save, cards } = await learning([dir]);
  const file = path.join(root, 'src', 'a.ts');
  const inBrain = ['wiki/Router.md', 'wiki/index.md', 'raw/bill.pdf'].map((f) => path.join(dir, f));
  Object.assign(env, { seen: [file, ...inBrain], written: ['Look at https://example.com/docs#top please'] });
  await save({ sources: ['`src/a.ts:12-40`', 'a.ts', 'src/b.ts', 'https://example.com/docs', 'https://example.com/other', 'the user', 'brains/homelab/wiki/Router.md', '[[Router]]', 'brains/homelab/wiki/index.md', 'bill.pdf'] });
  const name = path.basename(root);
  assert.equal(textOf(cards[0]).split('\n').at(-1), `_AutomCode chat, ${TODAY}: \`${name}/src/a.ts\`, <https://example.com/docs>, [[Router]], \`raw/bill.pdf\`_`);
  // a page isn't the source of what is added to it
  await save({ title: 'Router', sources: ['Router'] });
  await save({ title: 'Router', sources: ['Router'] });
  assert.equal(textOf(cards[1]).split('\n').at(-1), SOURCE);
});

// ---------- what can go wrong ----------

test('nothing is saved without the OK', async () => {
  const dir = await brainWith();
  const before = await everything(dir);
  for (const [choice, state] of [['reject', 'rejected'], ['stop', 'stopped']]) {
    const { save } = await learning([dir], { answer: () => choice });
    const no = await save();
    assert.deepEqual([no.state, no.checkpoint], [state, undefined]);
    assert.deepEqual(await everything(dir), before);
  }
  const untrusted = await learning([dir], { over: { trusted: false } });
  assert.match((await untrusted.save()).content, /isn't trusted/);
  assert.equal(untrusted.cards.length, 0);
});

test('an index that changed while the card was open gets the line all the same', async () => {
  const dir = await brainWith({ 'wiki/index.md': '# Index\n\n## Servers\n' });
  const index = path.join(dir, 'wiki', 'index.md');
  const { save, store } = await learning([dir], {
    answer: async () => {
      await writeFile(index, '# Index\n\n## Garden\n\n- [[Roses]]: red\n\n## Servers\n\n- [[Rack]]: where it stands\n');
      return 'apply';
    },
  });
  const done = await save({ topic: 'Servers' });
  assert.equal(await readFile(index, 'utf8'), '# Index\n\n## Garden\n\n- [[Roses]]: red\n\n## Servers\n\n- [[Rack]]: where it stands\n- [[NAS backups]]: When the NAS is backed up.\n');
  // and one more line below it stays after Undo
  await writeFile(index, `${await readFile(index, 'utf8')}- [[Fans]]: loud\n`);
  await store.restore(done.checkpoint as string);
  assert.equal(await readFile(index, 'utf8'), '# Index\n\n## Garden\n\n- [[Roses]]: red\n\n## Servers\n\n- [[Rack]]: where it stands\n- [[Fans]]: loud\n');
});

test('a page that somebody else has made while the card was open is not written over', async () => {
  const dir = await brainWith();
  const file = path.join(dir, 'wiki', 'NAS backups.md');
  const { save } = await learning([dir], {
    answer: async () => {
      await writeFile(file, 'theirs');
      return 'apply';
    },
  });
  const no = await save();
  assert.match(no.content, /changed in the meantime, so nothing was written\. Call save_page again\./);
  assert.equal(await readFile(file, 'utf8'), 'theirs');
  assert.doesNotMatch(await readFile(path.join(dir, 'wiki', 'index.md'), 'utf8'), /NAS/);
});

test('an index with unsaved changes in the editor is saved first, or nothing is written', async () => {
  const dir = await brainWith();
  const index = path.join(dir, 'wiki', 'index.md');
  const typed = '# Index\n\n- [[Roses]]: red\n';
  let dirty = true;
  const hooks: HostHooks = {
    isDirty: (f) => dirty && f === index,
    save: async (f) => {
      await writeFile(f, typed);
      dirty = false;
      return true;
    },
  };
  const before = await everything(dir);
  const kept = await learning([dir], { hooks, answer: (c) => (c.type === 'unsaved' ? 'cancel' : 'apply') });
  assert.equal((await kept.save()).state, 'rejected');
  assert.deepEqual(await everything(dir), before);
  const { save, cards } = await learning([dir], { hooks, answer: (c) => (c.type === 'unsaved' ? 'save' : 'apply') });
  await save();
  assert.deepEqual(cards.map((c) => c.type), ['edit', 'unsaved']);
  assert.equal(await readFile(index, 'utf8'), `${typed}- [[NAS backups]]: When the NAS is backed up.\n`);
});

test('when the index can not be written, the page goes too, and the turn ends with the reason', async (t: TestContext) => {
  const dir = await brainWith();
  const before = await everything(dir);
  const index = path.join(dir, 'wiki', 'index.md');
  let writes = 0;
  const { save } = await learning([dir], {
    answer: () => {
      writes = 1;
      return 'apply';
    },
  });
  // it can be read twice after the card, and then not be written
  let reads = 0;
  beforeFiles(t, (p) => {
    if (writes && p === index && ++reads > 1) throw failure('EPERM', 'EPERM: operation not permitted');
  });
  const no = await save();
  assert.deepEqual([no.state, no.endTurn, no.checkpoint, no.notice], ['error', true, undefined, "The page wasn't saved: EPERM: operation not permitted"]);
  writes = 0;
  assert.deepEqual(await everything(dir), before);
});

test('an index that is only half written gets its old text back', async (t: TestContext) => {
  const old = '# Index\r\n\r\n- [[Router]]: ports\r\n';
  const dir = await brainWith({ 'wiki/Router.md': '# Router\n', 'wiki/index.md': old });
  const before = await everything(dir);
  const index = path.join(dir, 'wiki', 'index.md');
  let reads = 0;
  const { save } = await learning([dir], {
    answer: () => {
      reads = 1;
      return 'apply';
    },
  });
  beforeFiles(t, (p) => {
    // after the card, the first call reads it, and the second one writes it: the disk is full then, and the file empty
    if (p !== index || reads === 0 || ++reads !== 3) return;
    writeFileSync(index, '');
    throw failure('ENOSPC', 'ENOSPC: no space left on device');
  });
  assert.equal((await save()).notice, "The page wasn't saved: ENOSPC: no space left on device");
  assert.equal(reads > 2, true);
  assert.deepEqual(await everything(dir), before);
});

test('a defect of AutomCode is no reason that the page was not saved: it goes on to where it is noted', async () => {
  const { save } = await learning([await brainWith()], { hooks: { isDirty: () => { throw new TypeError('a defect'); } } });
  await assert.rejects(save(), /a defect/);
});

test('a brain that is out of reach, or whose files can not be written, ends the turn with the reason', async (t: TestContext) => {
  const dir = await brainWith();
  let away = false;
  let locked = false;
  beforeFiles(t, (p) => {
    if (away && p.startsWith(dir)) throw failure('ETIMEDOUT');
    if (locked && p.endsWith('NAS backups.md')) throw failure('EPERM', 'EPERM: operation not permitted');
  });
  const { save } = await learning([dir], {
    answer: () => {
      away = true;
      return 'apply';
    },
  });
  const lost = await save();
  assert.deepEqual([lost.state, lost.endTurn, lost.notice], ['error', true, "The page wasn't saved, because homelab can't be used: the folder can't be reached."]);
  const early = await save();
  assert.deepEqual([early.state, early.endTurn, early.notice], ['error', true, 'No page was saved, because no second brain can be used. Type /brains to see yours.'], 'before the card too');
  away = false;
  locked = true;
  const no = await (await learning([dir])).save();
  assert.deepEqual([no.state, no.endTurn, no.notice], ['error', true, "The page wasn't saved: EPERM: operation not permitted"]);
  locked = false;
  assert.doesNotMatch(await readFile(path.join(dir, 'wiki', 'index.md'), 'utf8'), /NAS/);
});

test('an index in another encoding is left alone', async () => {
  const dir = await brainWith();
  const index = path.join(dir, 'wiki', 'index.md');
  const bytes = Buffer.from('\uFEFF# Index\n', 'utf16le');
  await writeFile(index, bytes);
  const { save, cards } = await learning([dir]);
  const no = await save();
  assert.match(no.notice ?? '', /^The page wasn't saved: brains\/homelab\/wiki\/index\.md: The file is UTF-16 encoded/);
  assert.equal(cards.length, 0);
  assert.deepEqual(await readFile(index), bytes);
});
