import assert from 'node:assert/strict';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { Brain, brainNameFrom, BrainReader, hasTag, isBrainName, readHead, tagsFrom, withBreaks } from '../src/brains/brain';
import { brokenHead, createBrain, repairHead, rulesOf } from '../src/brains/connect';
import { BrainGate, FOUND, heldIn, heldLine } from '../src/brains/gate';
import { countWords, likeness, WordSearch } from '../src/brains/search';
import { isInside } from '../src/context/paths';
import { renderTree, walk } from '../src/context/tree';
import { MASK } from '../src/secrets/filter';
import { takesNoTime } from './cpu';
import { beforeFiles, blockServers, failure, spellings } from './network-share';

// Second brains without a session: what is read from the folders, what a message finds, and what a model may have.

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

const HEAD = '---\nname: homelab\ndescription: My servers and network at home\nlocal-only: private\n---\n';
const HOMELAB = {
  'BRAIN.md': HEAD,
  'wiki/index.md': [
    '# Index',
    '',
    '## Network',
    '',
    '- [[Router]]: ports and the guest network',
    '- [[Logins]]: where each login is kept',
    '',
    '## Backups',
    '',
    '| Page | What |',
    '|---|---|',
    '| [[Backup plan]] | schedule and targets |',
    '',
    '## Family',
    '',
    '- [[Logins]]: who may know them',
    '',
  ].join('\n'),
  'wiki/network/Router.md': '---\ntitle: Router at home\nupdated: 2026-03-14\n---\n\nThe guest network has its own VLAN.\n',
  'wiki/network/Logins.md': '---\ntags: [private]\n---\n\n# Logins\n\nThe login of the router is in the safe.\n',
  'wiki/Backup plan.md': '# Backup plan\n\nBackups run every night to the second disk.\n',
  'wiki/log.md': '# Log\n\n- 2026-03-14: [[Logins]] added\n',
  'raw/invoice.md': 'The router cost 120.\n',
  'inbox/later.md': 'Ask about the router.\n',
};

async function folder(files: Record<string, string | Buffer>, name = 'brain'): Promise<string> {
  const parent = await mkdtemp(path.join(tmpdir(), 'automcode-brains-'));
  temps.push(parent);
  const dir = path.join(parent, name);
  await mkdir(dir);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text);
  }
  return dir;
}

/** One brain from these files; without a BRAIN.md in them, private notes are local. */
async function brainOf(files: Record<string, string | Buffer>): Promise<Brain> {
  const { brains, others } = await new BrainReader().read([await folder({ 'BRAIN.md': HEAD, ...files })]);
  assert.deepEqual(others, []);
  return brains[0];
}

async function gateOf(outside: boolean, ...folders: string[]) {
  const given = new Set<string>();
  const set = await new BrainReader().read(folders.length > 0 ? folders : [await folder(HOMELAB)]);
  return { gate: new BrainGate(set, outside, given), given, dir: set.brains[0]?.dir ?? '' };
}

// ---------- reading ----------

test('a brain has the pages of its wiki, each with its title, its line in the index and its month', async () => {
  const brain = await brainOf({ ...HOMELAB, 'wiki/templates/page.md': '# Title', 'wiki/.trash/old.md': '# Old', 'wiki/notes.txt': 'no page', 'wiki/loose.md': 'no title and no line' });
  assert.deepEqual([brain.name, brain.description, brain.localOnly], ['homelab', 'My servers and network at home', ['private']]);
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  assert.deepEqual(
    brain.pages.map(({ path: p, title, summary, listed, month: m, local }) => ({ path: p, title, summary, listed, month: m, local })),
    [
      { path: 'brains/homelab/wiki/Backup plan.md', title: 'Backup plan', summary: 'schedule and targets', listed: true, month, local: false },
      { path: 'brains/homelab/wiki/loose.md', title: 'loose', summary: '', listed: false, month, local: false },
      { path: 'brains/homelab/wiki/network/Logins.md', title: 'Logins', summary: 'where each login is kept', listed: true, month, local: true },
      { path: 'brains/homelab/wiki/network/Router.md', title: 'Router at home', summary: 'ports and the guest network', listed: true, month: '2026-03', local: false },
    ],
  );
});

test('a tag makes a note local in every form that YAML and Obsidian have for it', async () => {
  const local = {
    word: '---\ntags: private\n---\n',
    list: '---\ntags: [home, private]\n---\n',
    quoted: '---\ntags: ["home", \'private\']\n---\n',
    text: '---\ntags: "home, private"\n---\n',
    lines: '---\ntags:\n  - home\n  - private\n---\n',
    flush: '---\ntags:\n- private\n---\n',
    comment: '---\ntags:\n  # who may read it\n  - private\n---\n',
    broken: '---\ntags: [home,\n  private]\n---\n',
    twice: '---\ntags: [home]\ntitle: A page\ntags: [private]\n---\n',
    single: '---\ntag: Private\n---\n',
    nested: '---\ntags: private/health\n---\n',
    unclosed: '---\ntags: [private]\n\nThe second line of dashes is missing.\n',
    windows: '\uFEFF---\r\ntags: [private]\r\n---\r\n',
    spaced: '---\ntags : [private]\n---\n',
    quotedKey: '---\n"tags": [private]\n---\n',
    quotedKeys: "---\n'tags' :\n  - private\n---\n",
    indented: '---\n  title: x\n  tags: private\n---\n',
    braces: '---\n{title: x, tags: [private]}\n---\n',
    bracesOnly: '---\n{tags: private}\n---\n',
    json: '---\n{\n  "title": "x",\n  "tags": ["home", "private"]\n}\n---\n',
    toml: '---\ntags = ["private"]\n---\n',
    semicolon: '---\ntags: home;private\n---\n',
    inText: '# A page\n\nSome text #private.\n',
    inBrackets: 'Some text (#private/health)\n',
  };
  const open = {
    other: '---\ntags: [home, privately]\n---\n',
    none: '---\ntags: []\ntitle: private\n---\n\nThis is private.\n',
    link: 'See [there](page.md#private), &#private; and a#private.\n',
    behind: '---\ntitle: x\n---\n\ntags: [private]\n',
    otherKey: '---\nmytags: [private]\ntags_old: [private]\n---\n',
    title: '---\ntitle: "tags: private"\n---\n',
  };
  const wiki = (notes: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(notes).map(([name, text]) => [`wiki/${name}.md`, text]));
  const brain = await brainOf({ ...wiki(local), ...wiki(open) });
  const names = (is: boolean): string[] => brain.pages.filter((p) => p.local === is).map((p) => p.title);
  assert.deepEqual([names(true).length, brain.pages.filter((p) => !p.local).map((p) => p.rel)], [Object.keys(local).length, Object.keys(open).sort().map((n) => `${n}.md`)]);
});

test('the tag that a user types for private notes, and the pages that have it', async () => {
  const typed = { private: ['private'], ' #Private ': ['private'], 'private, health': ['private', 'health'], '[private "health"]': ['private', 'health'], 'private/health': ['private/health'], Persönlich: ['persönlich'], '': [], ' , ': [] };
  for (const [text, tags] of Object.entries(typed)) assert.deepEqual(tagsFrom(text), tags, text);
  // "true" would let every page out, and what is no tag at all is a slip
  for (const text of ['true', 'private, Yes', 'all', '*', 'Recipes: what worked', 'what?']) assert.equal(tagsFrom(text), undefined, text);

  const { pages } = await brainOf({ 'wiki/a.md': '---\ntags: [Private/Health, home]\n---\n', 'wiki/b.md': 'On #monday\n', 'wiki/c.md': 'no tag' });
  assert.deepEqual(pages.map((p) => p.tags), [['private/health', 'home'], ['monday'], []]);
  const having = (...wanted: string[]): string[] => pages.filter((p) => hasTag(wanted, p.tags)).map((p) => p.rel);
  assert.deepEqual([having('private'), having('health'), having('monday', 'home'), having()], [['a.md'], [], ['a.md', 'b.md'], []]);
});

test('a note in UTF-16, as > of Windows PowerShell writes it, counts with its tags, its title and its words; one that nobody can read is local', async () => {
  const utf16 = (text: string): Buffer => Buffer.from(`\ufeff${text}`, 'utf16le');
  const index = '## Home\n- [[Garage]]: the door\n## Money\n- [[Salary]]: what I earn\n- [[Odd]]: something\n';
  const notes = { 'wiki/Salary.md': utf16('---\ntags: [private]\n---\n# My salary\n'), 'wiki/Garage.md': utf16('# Garage door\n\nIt has a remote control.\n'), 'wiki/Odd.md': Buffer.from('# Odd\n', 'utf16le') };
  for (const text of [index, utf16(index)]) {
    const brain = await brainOf({ 'wiki/index.md': text, ...notes });
    assert.deepEqual(brain.pages.map((p) => [p.title, p.summary, p.local]), [['Garage door', 'the door', false], ['Odd', 'something', true], ['My salary', 'what I earn', true]]);
    assert.equal(brain.pages[0].words.has('remote'), true);
    assert.deepEqual(brain.topics(false), ['Home'], 'the other one has only local notes');
  }
  const { gate, dir } = await gateOf(true, await folder({ 'BRAIN.md': HEAD, ...notes, 'inbox/Lawyer.md': utf16('#private\n'), 'inbox/Odd one.md': notes['wiki/Odd.md'], 'inbox/Roof.md': utf16('Ask Ann.\n') }));
  const { entries } = await gate.visible(dir, await walk(dir, { maxDepth: 5, maxEntries: 100 }));
  assert.deepEqual(entries.filter((e) => !e.dir).map((e) => e.rel).sort(), ['BRAIN.md', 'inbox/Roof.md', 'wiki/Garage.md']);
});

test('without local-only no note is local, and with several tags each of them counts', async () => {
  const notes = { 'wiki/a.md': '#private', 'wiki/b.md': '#health', 'wiki/c.md': '#home' };
  const localIn = async (line: string): Promise<string[]> => (await brainOf({ ...notes, 'BRAIN.md': `---\nname: x\ndescription: y\n${line}---\n` })).pages.filter((p) => p.local).map((p) => p.rel);
  assert.deepEqual(await localIn(''), []);
  assert.deepEqual(await localIn('# local-only: private\n'), [], 'a comment is none');
  const lines = ['local-only: [private, Health]\n', 'local-only:\n  - "#private"\n  - health\n', 'local_only: private, health\n', 'local-only : private, health\n', '"local-only": [private, health]\n', "  'local-only' : private health\n", 'local-only = ["private", "health"]\n'];
  for (const line of lines) assert.deepEqual(await localIn(line), ['a.md', 'b.md'], line);
  // without a tag behind it, nobody knows which notes are meant: such a brain says so, however the line is written
  const dir = await folder({});
  for (const line of ['local-only:\n', 'local-only : true\n', '"local-only":\n']) {
    await writeFile(path.join(dir, 'BRAIN.md'), `---\nname: x\ndescription: y\n${line}---\n`);
    assert.match(JSON.stringify(await readHead(dir)), /has a local-only without the name of a tag/, line);
  }
});

test('a page that could not be read is local as soon as the brain has a tag for such notes', () => {
  const notes = [{ rel: 'a.md', stamp: '', title: 'a', month: '2026-01', words: new Map() }];
  for (const localOnly of [[], ['private']]) assert.equal(new Brain({ name: 'x', description: '', localOnly }, 'x', 'x', notes).pages[0].local, localOnly.length > 0);
});

test('the index can name its pages in every form of a link', async () => {
  const brain = await brainOf({
    'wiki/index.md': [
      'The text above the list can name [[One]] too.',
      '- [[One]]: first',
      '- [[deep/Two#part|the second]] – second, see [[One]] and [the web](https://example.com/a)',
      '3. [Three](deep/three%20pages.md): third',
      '* [Four](<deep/four (4).md> "a title") **fourth**',
      '| [[Five\\|the fifth]] | fifth | done |',
      '- **[[Six]]**',
      '- [[One]]: a second line for a page says no more',
    ].join('\n'),
    'wiki/One.md': '',
    'wiki/deep/Two.md': '',
    'wiki/deep/three pages.md': '',
    'wiki/deep/four (4).md': '',
    'wiki/Five.md': '',
    'wiki/Six.md': '',
  });
  assert.deepEqual(Object.fromEntries(brain.pages.map((p) => [p.title, p.summary])), {
    One: 'first',
    Two: 'second, see One and the web',
    'three pages': 'third',
    'four (4)': 'fourth',
    Five: 'fifth · done',
    Six: '',
  });
  assert.equal(brain.pages.every((p) => p.listed), true);
});

test('a line that names a local note next to an open page gives the open one no summary', async () => {
  const brain = await brainOf({ 'wiki/index.md': '- [[Doctor]]: what [[Results]] say\n- [[Gone]]: a page that is not there\n', 'wiki/Doctor.md': '', 'wiki/Results.md': '#private' });
  assert.deepEqual(brain.pages.map((p) => [p.title, p.listed, p.summary]), [['Doctor', true, ''], ['Results', false, '']]);
  assert.deepEqual(brain.localLines(['- [[Doctor]]', '- [[Results]]', '- [[Gone]]', '- no link']), [false, true, true, false]);
});

test('long rows in the index and in a page are read in no time', async () => {
  const blanks = ' '.repeat(100_000);
  await takesNoTime(async () => {
    const brain = await brainOf({ 'wiki/index.md': `- [[A]]: ${'['.repeat(3000)}\n- [[[B]]]: more\n##${blanks}\n- [[C]]\n## Topic ##\n- [[A]]\n`, 'wiki/A.md': '', 'wiki/B.md': '', 'wiki/C.md': `#${blanks}\n# Title #\n` });
    assert.deepEqual(brain.pages.map((p) => [p.title, p.listed]), [['A', true], ['B', true], ['Title', true]]);
    assert.deepEqual(brain.topics(true), ['Topic']);
  }, 2000);
});

test('what stands below a line about a local note belongs to it, and a line, a heading or the whole index can have the tag', async () => {
  const pages = { 'wiki/Open.md': '', 'wiki/Secret.md': '#private' };
  const open = async (...lines: string[]): Promise<string[]> => {
    const local = (await brainOf(pages)).localLines(lines);
    return lines.filter((l, i) => l && !local[i]);
  };
  assert.deepEqual(await open('- [[Open]]: one', '  more', '- [[Secret]]: two', '  more', '', '  - a part', '\t- another', '- [[Open]]: three'), ['- [[Open]]: one', '  more', '- [[Open]]: three']);
  assert.deepEqual(await open('- [[Open]]', '  - [[Secret]]: two', '    more', '  - [[Open]]: three'), ['- [[Open]]', '  - [[Open]]: three']);
  assert.deepEqual(await open('- [[Secret]]: a long line', 'that goes on without an indent', '', 'A new paragraph'), ['A new paragraph']);
  assert.deepEqual(await open('- Plans for May #private', '- [[Open]]: a page#private', '| [[Secret]] | two |', '| [[Open]] | three |'), ['- [[Open]]: a page#private', '| [[Open]] | three |']);
  assert.deepEqual(await open('# Index', '## Health #private', '', '- [[Open]]: one', '### Part', 'text', '## Home', '- [[Open]]: two'), ['# Index', '## Home', '- [[Open]]: two']);

  const tagged = await brainOf({ ...pages, 'wiki/index.md': '---\ntags: [index, private]\n---\n\n## Home\n\n- [[Open]]: one\n' });
  assert.deepEqual([tagged.localLines(tagged.index ?? []).includes(false), tagged.topics(true), tagged.topics(false), tagged.pages[0].summary], [false, ['Home'], [], '']);
});

test('the pages of a brain inside the wiki of another one belong to it alone', async () => {
  const brain = await brainOf({ 'wiki/a.md': '', 'wiki/inner/BRAIN.md': HEAD, 'wiki/inner/wiki/b.md': '', 'wiki/brain/brain.md': 'a page about brains' });
  assert.deepEqual(brain.pages.map((p) => p.rel), ['a.md', 'brain/brain.md']);
});

test('the topics of a brain are the headings of its index that have a page below them', async () => {
  const brain = await brainOf({ 'wiki/index.md': '# Index\n- [[A]]\n## Empty\n## First ##\ntext about [[A]]\n- [[A]]\n- [[B]]\n### Part\n## Second\n- [[Gone]]\n- [[B]]\n', 'wiki/A.md': '', 'wiki/B.md': '#private' });
  assert.deepEqual(brain.topics(true), ['First', 'Second']);
  assert.deepEqual(brain.topics(false), ['First'], 'the second one has only a local note');
});

test('a page is found by its place, else by its name when only one page has it', async () => {
  const brain = await brainOf({ 'wiki/a/One.md': '', 'wiki/b/One.md': '', 'wiki/b/Two parts.md': '' });
  const rel = (link: string): string | undefined => brain.pageOf(link)?.rel;
  assert.deepEqual(['a/One', 'wiki/b/one.md', '../wiki/a/One.md', 'One', 'Two parts', 'two%20parts.md', 'a/Two parts', '100% new'].map(rel), ['a/One.md', 'b/One.md', 'a/One.md', undefined, 'b/Two parts.md', 'b/Two parts.md', 'b/Two parts.md', undefined]);
});

test("a folder that can't be used says why, and the others still work", async () => {
  const head = (text: string): Promise<string> => folder({ 'BRAIN.md': text });
  const good = await folder(HOMELAB);
  const cases: [dir: string, problem: string][] = [
    [path.join(good, 'not-there'), "the folder isn't there"],
    [await folder({}), 'it has no BRAIN.md'],
    [await head('# My notes\n'), "BRAIN.md doesn't start with a header: the lines for its name and description, between two lines with ---"],
    [await head('---\nname: my brain/1\ndescription: x\n---\n'), 'BRAIN.md has a name with other characters than letters, digits, - and _, or with more than 40'],
    [await folder(HOMELAB), 'another brain is called homelab too'],
  ];
  // with one of these, every page would look open
  for (const value of ['', 'true', 'yes', '[]', '*', 'all']) cases.push([await head(`---\nname: x\ndescription: y\nlocal-only: ${value}\n---\n`), 'BRAIN.md has a local-only without the name of a tag, such as private']);
  const { brains, others } = await new BrainReader().read([good, ...cases.map(([dir]) => dir)]);
  assert.deepEqual(brains.map((b) => b.dir), [good]);
  assert.deepEqual(others.map((o) => [o.brain.dir, o.fault?.problem]), cases);
  // a new header helps with all of them but a folder that isn't there and a name that is taken
  assert.deepEqual(others.flatMap((o, i) => (o.fault?.repair ? [] : [i])), [0, 4]);
});

test('a brain on a server that VS Code blocks or that is out of reach says so, and the others still work', async (t) => {
  const good = await folder(HOMELAB);
  const allowed = blockServers(t);
  const [blocked, away] = ['\\\\brains-blocked\\notes\\garden', '\\\\brains-away\\notes\\kitchen'];
  allowed.add('brains-away');
  const touched: string[] = [];
  beforeFiles(t, (p) => {
    if (!p.startsWith(away)) return;
    touched.push(p);
    throw failure('UNKNOWN');
  });
  const set = await new BrainReader().read([blocked, away, good]);
  assert.deepEqual(set.brains.map((b) => b.dir), [good]);
  assert.deepEqual(set.others.map((o) => [o.brain.dir, o.fault]), [
    [blocked, { problem: 'VS Code blocks the server brains-blocked until you allow it', away: 'blocked' }],
    [away, { problem: "the folder can't be reached", away: 'away' }],
  ]);
  assert.deepEqual(touched, [away], 'one look is enough: each further file could take half a minute');
  // nobody knows which of their notes are local, so all of them are
  const gate = new BrainGate(set, true, new Set());
  for (const dir of [blocked, away]) assert.deepEqual([gate.guards(dir), gate.guards(path.join(dir, 'wiki'))], [true, true]);
});

test('a brain that is out of reach for a while keeps what was read, also which notes are local', async (t) => {
  const dir = await folder(HOMELAB);
  let away = false;
  const read: string[] = [];
  beforeFiles(t, (p) => {
    if (!p.startsWith(dir)) return;
    if (away) throw failure('UNKNOWN');
    if (p.endsWith('.md')) read.push(p);
  });
  const reader = new BrainReader();
  const first = await reader.read([dir]);
  away = true;
  const without = await reader.read([dir]);
  assert.deepEqual([without.brains, without.others], [[], [{ brain: first.brains[0], fault: { problem: "the folder can't be reached", away: 'away' } }]]);
  const gate = new BrainGate(without, true, new Set());
  const pass = (rel: keyof typeof HOMELAB): Promise<string | undefined> => gate.pass(path.join(dir, rel), HOMELAB[rel]);
  assert.deepEqual([await pass('wiki/network/Router.md'), await pass('wiki/network/Logins.md')], [HOMELAB['wiki/network/Router.md'], undefined]);
  away = false;
  read.length = 0;
  const again = await reader.read([dir]);
  assert.equal(again.brains[0], first.brains[0]);
  assert.equal(read.filter((p) => /Router|Logins|Backup/.test(p)).length, 3, 'each page is only listed, not read again');
});

test('a brain without a name in BRAIN.md is called like its folder', async () => {
  const dir = await folder({ 'BRAIN.md': '---\ndescription: Notes on food\n---\n' }, 'Kochen & Essen');
  assert.deepEqual(await readHead(dir), { name: 'Kochen-Essen', description: 'Notes on food', localOnly: [] });
  assert.deepEqual(['C:\\Second Brain', '/home/me/_notes_', '/home/me/...', `/x/${'a'.repeat(50)}`].map((p) => brainNameFrom(p.replaceAll('\\', path.sep))), ['Second-Brain', 'notes_', 'brain', 'a'.repeat(40)]);
  assert.deepEqual(['homelab', 'Küche_2', 'a b', 'a/b', '-a', '', 'a'.repeat(41)].map(isBrainName), [true, true, false, false, false, false, false]);
});

test('learn: wiki in the header lets /learn write into the wiki, and any other word means the inbox', async () => {
  const dir = await folder({ 'BRAIN.md': HEAD });
  const reader = new BrainReader();
  const learns = async (line: string): Promise<string | undefined> => {
    await writeFile(path.join(dir, 'BRAIN.md'), HEAD.replace('local-only', `${line}\nlocal-only`));
    const { brains, others } = await reader.read([dir]);
    assert.deepEqual(others, [], line);
    return brains[0].learn;
  };
  for (const line of ['learn: wiki', 'learn: "Wiki"   # its line goes into the index', 'Learn : wiki/', 'learn: [wiki]']) assert.equal(await learns(line), 'wiki', line);
  for (const line of ['learn: inbox', 'learn:', 'learn: sometimes', 'learn: not wiki', 'learn: wiki/log.md', 'owner: learn wiki', '# learn: wiki']) assert.equal(await learns(line), undefined, line);
  // a repair keeps the line
  await writeFile(path.join(dir, 'BRAIN.md'), `\n${HEAD.replace('local-only', 'learn: wiki\nlocal-only')}`);
  await repairHead(dir, { name: 'homelab', description: 'My servers', localOnly: [] });
  assert.equal((await reader.read([dir])).brains[0].learn, 'wiki');
});

test('only what changed is read again, and nothing at all while the files stay as they are', async () => {
  const dir = await folder(HOMELAB);
  const reader = new BrainReader();
  const first = await reader.read([dir]);
  const again = await reader.read([dir]);
  assert.equal(again.brains[0], first.brains[0]);
  assert.equal(again.search, first.search);

  const router = path.join(dir, 'wiki', 'network', 'Router.md');
  await writeFile(router, '# Router\n\n#private and new\n');
  await utimes(router, new Date(), new Date(Date.now() + 5000)); // the clock of a file system can be coarse
  await unlink(path.join(dir, 'wiki', 'Backup plan.md'));
  const later = await reader.read([dir]);
  assert.notEqual(later.search, first.search);
  assert.deepEqual(later.brains[0].pages.map((p) => [p.title, p.local]), [['Logins', true], ['Router', true]]);

  await writeFile(path.join(dir, 'BRAIN.md'), '---\nname: home\ndescription: x\n---\n');
  const renamed = await reader.read([dir]);
  assert.deepEqual(renamed.brains[0].pages.map((p) => [p.path, p.local]), [['brains/home/wiki/network/Logins.md', false], ['brains/home/wiki/network/Router.md', false]]);
  assert.deepEqual((await reader.read([])).brains, []);
});

test('a brain that is off counts as on while a message names it, in large or small letters', async () => {
  const [home, garden] = await Promise.all([folder(HOMELAB), folder({ 'BRAIN.md': '---\nname: Garden\ndescription: x\n---\n', 'wiki/Roses.md': 'They need water.' })]);
  const reader = new BrainReader();
  const read = async (...names: string[]) => {
    const set = await reader.read([home], [garden], new Set(names));
    return { on: set.brains.map((b) => b.name), mentioned: new BrainGate(set, false, new Set()).mentioned.map((b) => b.name), off: set.others.map((o) => [o.brain.name, o.fault]), found: set.search.find('Do roses need water?').length };
  };
  const without = { on: ['homelab'], mentioned: [], off: [['Garden', undefined]], found: 0 };
  assert.deepEqual(await read(), without);
  assert.deepEqual(await read('types', 'gard', 'garden-2'), without, 'only the whole name counts');
  assert.deepEqual(await read('garden'), { on: ['homelab', 'Garden'], mentioned: ['Garden'], off: [], found: 1 });
  assert.deepEqual(await read('homelab'), { ...without, mentioned: ['homelab'] });
  assert.deepEqual(await read(), without, 'the message after it says nothing about it');
});

test('of two brains with the name that a message says, the one that is on counts, and a broken one says so', async () => {
  const [on, twin, broken] = await Promise.all([folder(HOMELAB), folder({ ...HOMELAB, 'BRAIN.md': HEAD.replace('homelab', 'HomeLab') }), folder({ 'wiki/a.md': '# A' }, 'garden')]);
  const read = async (folders: string[], off: string[], names = ['homelab', 'garden']) => {
    const { brains, others } = await new BrainReader().read(folders, off, new Set(names));
    return { on: brains.map((b) => b.dir), others: others.map((o) => [o.brain.dir, o.fault?.problem]) };
  };
  const why = 'it has no BRAIN.md';
  assert.deepEqual(await read([on], [twin, broken]), { on: [on], others: [[twin, undefined], [broken, why]] });
  assert.deepEqual(await read([broken], [twin, on]), { on: [twin], others: [[broken, why], [on, undefined]] });
  assert.deepEqual(await read([on], [twin, broken], []), { on: [on], others: [[twin, undefined], [broken, undefined]] }, 'nothing is wrong with a brain that is off');
});

test("a brain that can't be used any more goes by the name it had, whatever its folder is called", async (t) => {
  const dir = await folder(HOMELAB, 'Notes of the server');
  const reader = new BrainReader();
  await reader.read([dir]);
  let away = false;
  beforeFiles(t, (p) => {
    if (away && isInside(p, dir)) throw failure('UNKNOWN');
  });
  const said = async (): Promise<unknown[]> => {
    const gate = new BrainGate(await reader.read([], [dir], new Set(['homelab'])), true, new Set());
    return [gate.stateOf('homelab'), gate.meant, gate.main(4000), (await reader.list([], [dir]))[0].name];
  };
  const broken = (why: string, way: string): string => `The user's brains: their own notes, one folder per topic.\n- brains/homelab can't be used right now, so you can't read it: ${why}. Only the user can ${way}. Tell the user so when they ask about their brains.`;
  await unlink(path.join(dir, 'BRAIN.md'));
  // also with the messages after the first one
  for (const _ of [1, 2]) assert.deepEqual(await said(), ['unusable', [], broken('it has no BRAIN.md', 'repair it, by typing /brains into this chat and clicking the brain'), 'homelab']);
  away = true;
  assert.deepEqual(await said(), ['unusable', [], broken("the folder can't be reached", 'find out more, by typing /brains into this chat'), 'homelab']);
});

test('the list for the menu has the brains that are on first, and only their BRAIN.md is read for it', async (t) => {
  const [home, broken, off, twin] = await Promise.all([folder(HOMELAB), folder({ 'wiki/a.md': '# A' }, 'garden'), folder({ 'BRAIN.md': '---\nname: Recipes\n---\n', 'wiki/a.md': '# A' }), folder(HOMELAB)]);
  const read: string[] = [];
  beforeFiles(t, (p) => {
    if (temps.some((dir) => p.startsWith(dir) && /\.md$/.test(p))) read.push(path.basename(p));
  });
  const away = '\\\\menu-blocked\\notes\\kitchen';
  blockServers(t);
  const reader = new BrainReader();
  assert.deepEqual(await reader.list([home, broken], [off, twin, away]), [
    { name: 'homelab', description: 'My servers and network at home' },
    { name: 'garden', description: "Can't be used: it has no BRAIN.md" },
    { name: 'Recipes', description: 'Off' },
    { name: brainNameFrom(away), description: "Can't be used: VS Code blocks the server menu-blocked until you allow it" },
  ]);
  assert.deepEqual([...new Set(read)], ['BRAIN.md']);
  assert.deepEqual(await reader.list([], [home]), [{ name: 'homelab', description: 'Off · My servers and network at home' }]);
});

// ---------- the search ----------

const PAGES = {
  backup: 'Backups run every night at two to the second disk, and on Sunday a copy goes to the cloud',
  router: 'Ports and firewall rules of the router, and the guest network with its own VLAN',
  printer: 'The printer in the hall needs toner every spring',
  garden: 'Tomatoes and beans, when to sow and when to water',
  bread: 'Sourdough bread: flour, water, salt and time',
  bikes: 'Brake pads, chain and tyres of the bikes',
  taxes: 'Which receipts to keep for the tax return',
  heating: 'The heating curve, and how to bleed a radiator',
};
/** as the reader counts them: the title three times */
const pagesOf = (texts: Record<string, string>) => Object.entries(texts).map(([name, text]) => ({ name, words: countWords(name, 3, countWords(text)) }));
const search = new WordSearch(pagesOf(PAGES));
const found = (message: string, before?: string): string[] => search.find(message, before).map((h) => h.page.name);

test('a message finds the pages that share its words, also inside longer ones', () => {
  assert.deepEqual(found('When do the backups run?'), ['backup']);
  assert.deepEqual(found('Is there a BACKUP?'), ['backup']);
  assert.deepEqual(found('Which firewall rules does the router have?'), ['router']);
  assert.deepEqual(search.find('Which firewall rules does the router have?')[0].words.sort(), ['firewall', 'router', 'rules']);
  assert.deepEqual(found('A new disc'), []);
  assert.deepEqual(found('chai'), [], 'a short word only counts whole');
});

test('what says nothing about a topic finds nothing', () => {
  for (const message of ['', 'and when is it?', 'what can you do for me', 'Wie kann ich das machen?', 'x = 1', '```\n```']) assert.deepEqual(found(message), [], message);
});

test('one common word in a long message is not enough, a few rare ones are', () => {
  const work = 'Please rename the function that parses the header of the request, keep the tests green and update the changelog. The parser throws when the body is empty';
  const pages = new WordSearch(pagesOf({ ...PAGES, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`page${i}`, i % 2 ? 'update of the week' : 'a day off'])) }));
  assert.deepEqual(pages.find(`${work}.`).map((h) => h.page.name), []);
  assert.deepEqual(pages.find(`${work}, and tell me how much salt and flour the sourdough needs.`).map((h) => h.page.name), ['bread']);
});

test('in a small brain fewer words are enough than in a large one', () => {
  const question = 'Does the router drop strange packets?';
  assert.deepEqual(found(question), ['router']);
  const large = new WordSearch(pagesOf({ ...PAGES, ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`page${i}`, `number ${i}`])) }));
  assert.deepEqual(large.find(question), []);
});

test('the message before counts a little: a follow-up finds its page, and a new topic comes first', () => {
  assert.deepEqual(found('and how often?'), []);
  assert.deepEqual(found('and how often?', 'When do the backups run?'), ['backup']);
  assert.equal(found('What about the radiator?', 'When do the backups run?')[0], 'heating');
  assert.deepEqual(found('and how often?', '```\nbackups\n```'), [], 'what was pasted before no longer counts');
});

test('a pasted block is searched on its own, and at most eight pages come back', () => {
  const log = `${'```'}\nerror: printer has no toner\n${Array.from({ length: 60 }, (_, i) => `at step${i} of module${i}`).join('\n')}\n${'```'}`;
  assert.deepEqual(found(`Why do my backups fail?\n${log}`), ['backup', 'printer']);
  assert.deepEqual(found(log), ['printer']);

  const many = new WordSearch(pagesOf(Object.fromEntries([...Array.from({ length: 12 }, (_, i) => [`own${i}`, 'server rack']), ...Array.from({ length: 12 }, (_, i) => [`pasted${i}`, 'kernel panic']), ...Array.from({ length: 60 }, (_, i) => [`x${i}`, `filler${i}`])])));
  const names = (message: string): string[] => many.find(message).map((h) => h.page.name.replace(/\d+/, ''));
  assert.deepEqual(names('server rack'), Array(8).fill('own'));
  assert.deepEqual(names('server rack ```kernel panic```'), [...Array(5).fill('own'), ...Array(3).fill('pasted')]);
});

test('two titles are alike when they share more than half of the words of the shorter one', () => {
  const pairs: [a: string, b: string, alike: boolean][] = [
    ['UPS', 'UPS', true],
    ['Backup of the NAS', 'NAS backups', true],
    ['Backups', 'When the backups run', true],
    ['Backupplan', 'Backup', true],
    ['Docker volumes', 'Docker networks', false],
    ['Ports of the router', 'The switch in the hall', false],
    // a short word doesn't count inside another one, and filler never does
    ['UPS', 'Groups', false],
    ['How to', 'How to', false],
    ['', '', false],
  ];
  assert.deepEqual(pairs.map(([a, b]) => [a, b, likeness(a, b) > 0]), pairs);
  assert.deepEqual(pairs.map(([a, b]) => likeness(a, b)), pairs.map(([a, b]) => likeness(b, a)));
  assert.ok(likeness('Backup plan', 'The backup plan') > likeness('Backup plan', 'Backup plan of the garden'), 'the closest one counts most');
});

test('pages that may not be shown are left out, and the others are still found', () => {
  assert.deepEqual(search.find('water', '', (p) => p.name !== 'bread').map((h) => h.page.name), ['garden']);
  assert.deepEqual(new WordSearch([]).find('water'), []);
});

// ---------- what a model gets ----------

const INTRO = "The user's brains: their own notes, one folder per topic. You may read them at any time with read_file, search_code and list_files, without asking. Write each path as it stands here.";
const OUTRO = 'When a question can be about one of these topics, look there before you answer: brains/<name>/wiki/index.md has one line for each page.';

/** What a model hears of the notes in an inbox, by brain. */
const waits = (where: string): string => `New notes, also those from /learn, wait in the inbox of a brain until the user moves them to wiki/: ${where}. You can't open them there. So when you don't find something, say that it can still be in the inbox.`;

test('the Main Brain names each brain with what it holds and its topics', async () => {
  const kitchen = await folder({ 'BRAIN.md': '---\nname: kitchen\ndescription: Recipes that worked!\n---\n' });
  const home = await folder(HOMELAB);
  const inside = await gateOf(false, home, kitchen);
  assert.equal(inside.gate.main(4000), [INTRO, '- brains/homelab: My servers and network at home. Topics: Network, Backups, Family.', '- brains/kitchen: Recipes that worked!', OUTRO, waits('1 in homelab')].join('\n'));
  // the topic Family has only a local page, so its name could say too much
  const outside = await gateOf(true, home, kitchen);
  assert.equal(outside.gate.main(4000), [INTRO, '- brains/homelab: My servers and network at home. Topics: Network, Backups.', '- brains/kitchen: Recipes that worked!', OUTRO, waits('1 in homelab'), "Some of these notes stay in the user's network, so you don't get them."].join('\n'));
  assert.equal((await gateOf(true, kitchen)).gate.main(4000)?.includes('stay in'), false, 'nothing is held back there');
  assert.equal((await gateOf(false, path.join(home, 'raw'))).gate.main(4000), "The user's brains: their own notes, one folder per topic.\n- brains/raw can't be used right now, so you can't read it: it has no BRAIN.md. Only the user can repair it, by typing /brains into this chat and clicking the brain. Tell the user so when they ask about their brains.");
  assert.equal(new BrainGate(await new BrainReader().read([], [home]), false, new Set()).main(4000), undefined, 'one that is off is not named');
  // in a small context the lines are short, but the paths stay whole
  assert.match(inside.gate.main(60) ?? '', /\n- brains\/homelab: My servers…\n- brains\/kitchen: Recipes tha…\n/);
  assert.deepEqual([[...inside.given], [...outside.given]], [[], []]);
});

test('a model hears how many notes wait in an inbox, and nothing of it while there are none', async () => {
  const page = { 'BRAIN.md': '---\nname: kitchen\n---\n', 'wiki/Bread.md': '# Bread\n' };
  const kitchen = await folder(page);
  const garden = await folder({ 'BRAIN.md': '---\nname: garden\n---\n', 'inbox/Roses.md': '', 'inbox/plan.pdf': '', 'inbox/old/Beans.md': '' });
  const reader = new BrainReader();
  const gate = async (): Promise<BrainGate> => new BrainGate(await reader.read([kitchen, garden]), true, new Set());
  const heard = async (): Promise<string | undefined> => (await gate()).main(4000)?.split('\n').find((l) => l.startsWith('New notes'));
  assert.equal(await heard(), waits('1 in garden'), 'only the notes that lie in it');

  await mkdir(path.join(kitchen, 'inbox'));
  for (const name of ['2026-12-30 Pizza.md', '2026-12-30 Pasta.MD']) await writeFile(path.join(kitchen, 'inbox', name), '# Dough\n');
  assert.equal(await heard(), waits('2 in kitchen and 1 in garden'), 'the next message knows of new ones');
  assert.deepEqual([await (await gate()).waitingIn(kitchen), await (await gate()).waitingIn(path.join(kitchen, 'wiki')), await (await gate()).waitingIn(path.dirname(kitchen))], [2, 0, 0], 'only the folder of the brain has one');

  await Promise.all([rm(path.join(kitchen, 'inbox'), { recursive: true }), unlink(path.join(garden, 'inbox', 'Roses.md'))]);
  assert.equal(await heard(), undefined);
});

test('the pages for a message come with their month, title and line in the index', async () => {
  const { gate, given } = await gateOf(false);
  const { lines, text, details } = gate.lookUp('Which ports and which login does the router have?', '', '');
  assert.deepEqual(lines?.replace(/\(20(?!26-03)\d\d-\d\d\)/, '(this month)').split('\n'), [
    `${FOUND} Open one with read_file if it can hold the answer, else ignore them:`,
    '- brains/homelab/wiki/network/Logins.md (this month): Logins. where each login is kept',
    '- brains/homelab/wiki/network/Router.md (2026-03): Router at home. ports and the guest network',
  ]);
  assert.equal(text, '2 pages of your brains share words with this message.');
  assert.equal(details, '- `brains/homelab/wiki/network/Logins.md`: login, router\n- `brains/homelab/wiki/network/Router.md`: ports, router');
  assert.deepEqual([...given], ['brains/homelab/wiki/network/Logins.md'], 'the chat has a line about a local note');
  assert.deepEqual(gate.lookUp('Good morning', '', ''), {});
});

test('a server outside the network gets no line about a local note, and the user sees that', async () => {
  const { gate, given } = await gateOf(true);
  const both = gate.lookUp('Which ports and which login does the router have?', '', '');
  assert.doesNotMatch(both.lines ?? '', /Logins/);
  assert.equal(both.text, '1 page of your brains shares words with this message. 1 more stays in your network.');
  assert.equal(both.details, '- `brains/homelab/wiki/network/Router.md`: ports, router\n- `brains/homelab/wiki/network/Logins.md`: login, router (stays in your network)');
  const one = gate.lookUp('Is it in the safe?', '', '');
  assert.deepEqual([one.lines, one.text], [undefined, '1 page of your brains shares words with this message, and stays in your network.']);
  assert.equal(given.size, 0);
});

test('a page that the chat has already is not shown again', async () => {
  const { gate } = await gateOf(false);
  const first = gate.lookUp('When do the backups run?', '', '');
  assert.match(first.lines ?? '', /Backup plan\.md/);
  assert.deepEqual(gate.lookUp('When do the backups run?', '', `[${first.lines}]\n\nWhen do the backups run?`), {});
  assert.deepEqual(gate.lookUp('When do the backups run?', '', 'brains/homelab/wiki/Backup plan.md (lines 1-3 of 3)\n# Backup plan'), {}, 'the model has read it');
  assert.match(gate.lookUp('When do the backups run?', '', 'I would open brains/homelab/wiki/Backup plan.md').lines ?? '', /Backup plan/, 'only its name says nothing');
});

/** A gate for a message that names brains, as in "@homelab". */
async function naming(outside: boolean, names: string[], ...folders: string[]) {
  const given = new Set<string>();
  return { gate: new BrainGate(await new BrainReader().read(folders, [], new Set(names)), outside, given), given };
}
const use = (index = 'Its index above has a line for each page.'): string =>
  `With @homelab, the user means this brain: use its notes for this message. ${index} Open the pages that can hold the answer with read_file, as brains/homelab/wiki/<page>.md, before you answer. search_code with the path brains/homelab finds words in all of its pages.`;

test('a brain that a message names gives its whole index, and to a server outside the network without the lines about local notes', async () => {
  const [home, garden] = [await folder(HOMELAB), await folder({ 'BRAIN.md': '---\nname: garden\ndescription: x\n---\n', 'wiki/index.md': '- [[Roses]]: water\n' })];
  const inside = await naming(false, ['homelab'], home, garden);
  assert.deepEqual(await inside.gate.indexes(8000), [{ path: 'brains/homelab/wiki/index.md', use: use(), text: HOMELAB['wiki/index.md'] }]);
  assert.deepEqual([...inside.given], ['brains/homelab/wiki/index.md'], 'the chat has lines about a local note now');
  const outside = await naming(true, ['homelab'], home, garden);
  const [{ text = '' }] = await outside.gate.indexes(8000);
  assert.deepEqual(text.split('\n').filter((l) => /^[-|«]/.test(l)), ['- [[Router]]: ports and the guest network', `${MASK} (this line stays in the user's network)`, '| Page | What |', '|---|---|', '| [[Backup plan]] | schedule and targets |', `${MASK} (this line stays in the user's network)`]);
  assert.doesNotMatch(text, /Logins|who may know/);
  assert.equal(outside.given.size, 0);

  assert.deepEqual(await (await naming(false, ['types'], home, garden)).gate.indexes(8000), []);
  const both = await naming(false, ['garden', 'homelab'], home, garden);
  assert.deepEqual([both.gate.mentioned.map((b) => b.name), (await both.gate.indexes(8000)).map((f) => f.path)], [['homelab', 'garden'], ['brains/homelab/wiki/index.md', 'brains/garden/wiki/index.md']]);
});

test('a named brain without an index that may be shown says so, and a secret in one is masked', async () => {
  const { 'wiki/index.md': index, ...rest } = HOMELAB;
  const at = 'brains/homelab/wiki/index.md';
  const said = async (outside: boolean, files: Record<string, string>) => (await (await naming(outside, ['homelab'], await folder(files))).gate.indexes(8000))[0];
  const all = { ...rest, 'wiki/index.md': `---\ntags: [private]\n---\n${index}` };
  assert.deepEqual(await said(true, all), { path: at, use: use("Its index stays in the user's network, so you don't get it."), text: '' });
  assert.deepEqual(await said(false, all), { path: at, use: use(), text: all['wiki/index.md'] });
  for (const files of [rest, { ...rest, 'wiki/index.md': '\n' }]) for (const outside of [true, false]) assert.equal((await said(outside, files)).use, use('It has no index.'));
  assert.equal((await said(false, { ...rest, 'wiki/index.md': '- [[Router]]: ghp_abcdefghijklmnopqrstuvwxyz0123456789\n' })).text, `- [[Router]]: ghp_${MASK}\n`);
});

test('a long index is cut at a line and says how to read on, and several share the room', async () => {
  const index = Array.from({ length: 400 }, (_, i) => `- [[Page ${i}]]: what this page is about, in a few words`).join('\n');
  const [home, garden] = await Promise.all(['homelab', 'garden'].map((name) => folder({ 'BRAIN.md': `---\nname: ${name}\ndescription: x\n---\n`, 'wiki/index.md': index })));
  const one = await (await naming(false, ['homelab'], home, garden)).gate.indexes(8000);
  assert.match(one[0].text ?? '', /\n- \[\[Page 1\d\d\]\]: what this page is about, in a few words\n\[The first (1\d\d) of 400 lines\. read_file with offset=1\d\d reads on, and search_code with this path finds words in it\.\]$/);
  const two = await (await naming(false, ['homelab', 'garden'], home, garden)).gate.indexes(8000);
  const [whole, ...halves] = [...one, ...two].map((f) => f.text?.length ?? 0);
  assert.ok(whole < 8000 && halves.length === 2 && halves.every((n) => n < 4000 && n > whole / 2), String([whole, halves]));
});

test('with a named brain, the words of a message find only pages of it that its index does not show', async () => {
  const files = {
    ...HOMELAB,
    'wiki/network/Router.md': '# Router\n\nIt runs the proxy.\n',
    'wiki/loose.md': '# Proxy\n\nThe router of the homelab runs the proxy.\n',
    'wiki/secret.md': '# Proxy login\n\nThe login of the proxy. #private\n',
  };
  const other = await folder({ 'BRAIN.md': '---\nname: office\ndescription: x\n---\n', 'wiki/proxy.md': '# Proxy\n\nThe proxy at work.\n' });
  const home = await folder(files);
  const looked = async (outside: boolean, names: string[], message: string, room = 8000) => {
    const { gate, given } = await naming(outside, names, other, home);
    await gate.indexes(room);
    const { lines = '', text, details } = gate.lookUp(message, '', '');
    return { pages: [...lines.matchAll(/^- (\S.*?\.md) \(/gm)].map((m) => m[1]), text, details, given: [...given] };
  };
  const [loose, secret, office] = ['brains/homelab/wiki/loose.md', 'brains/homelab/wiki/secret.md', 'brains/office/wiki/proxy.md'];
  assert.deepEqual((await looked(true, [], 'Is the proxy on the router?')).pages.sort(), [loose, 'brains/homelab/wiki/network/Router.md', office].sort());
  assert.deepEqual((await looked(true, ['homelab'], '@homelab Is the proxy on the router?')).pages, [loose], 'the router is in the index');
  assert.deepEqual((await looked(true, ['office'], '@office Is the proxy on the router?')).pages, [office]);
  // the name of the brain is no word of the topic, but in the text it is one like any other
  assert.deepEqual((await looked(false, ['homelab'], 'Good morning, @HomeLab')).pages, []);
  assert.deepEqual((await looked(false, ['homelab'], '@homelab Good morning, homelab')).pages, [loose]);
  // what the index has no room for is found by its words
  assert.deepEqual((await looked(false, ['homelab'], '@homelab When do the backups run?', 40)).pages, ['brains/homelab/wiki/Backup plan.md']);
  // outside, a local note is only counted, for the user
  const login = await looked(true, ['homelab'], '@homelab Where is the proxy login?');
  assert.deepEqual([login.pages, login.text, login.given], [[loose], '1 page of your brains shares words with this message. 2 more stay in your network.', []]);
  assert.match(login.details ?? '', new RegExp(`\n- \`${secret}\`: .+ \\(stays in your network\\)\n`));
  assert.deepEqual((await looked(false, ['homelab'], '@homelab Where is the proxy login?')).given.sort(), ['brains/homelab/wiki/index.md', secret]);
});

test('the name of a brain is no topic, in the message before either', async () => {
  const garden = await folder({ 'BRAIN.md': '---\nname: garden\ndescription: x\n---\n', 'wiki/Fans.md': '# Fans\n\nThey came from the homelab.\n' });
  const home = await folder(HOMELAB);
  // the brain that it names was only on for that message
  const gate = new BrainGate(await new BrainReader().read([garden], [home]), false, new Set());
  assert.deepEqual(gate.lookUp('And then?', '@homelab how do I restart the proxy?', ''), {});
  assert.match(gate.lookUp('And then?', 'Which fans came from the homelab?', '').lines ?? '', /Fans\.md/);
});

test('the wiki and the rules of a brain are open, its sources are not', async () => {
  const { gate, dir } = await gateOf(false);
  const open = (rel: string, isFolder = false): Promise<boolean> => gate.isOpen(path.join(dir, rel), isFolder);
  for (const rel of ['BRAIN.md', 'wiki/index.md', 'wiki/network/Router.md']) assert.equal(await open(rel), true, rel);
  for (const rel of ['', 'wiki', 'wiki/network']) assert.equal(await open(rel, true), true, rel);
  for (const rel of ['raw/invoice.md', 'inbox/later.md', 'wiki/photo.png', 'other.md']) assert.equal(await open(rel), false, rel);
  for (const rel of ['raw', 'inbox', '..']) assert.equal(await open(rel, true), false, rel);
});

test('a link in the wiki that leads out of it opens nothing', async (t) => {
  const { gate, dir } = await gateOf(false);
  const secret = await folder({ 'secret.md': 'not in the brain' });
  try {
    await symlink(secret, path.join(dir, 'wiki', 'out'), 'junction');
  } catch {
    return t.skip('links are not allowed here');
  }
  assert.equal(await gate.isOpen(path.join(dir, 'wiki', 'out', 'secret.md'), false), false);
  assert.equal((await new BrainReader().read([dir])).brains[0].pages.some((p) => p.rel.startsWith('out/')), false);
});

test('the pages of a folder, and a page by its name alone', async () => {
  const list = async (outside: boolean, rel: string): Promise<string[] | undefined> => {
    const { gate, dir } = await gateOf(outside);
    return (await gate.pagesIn(path.join(dir, rel)))?.map((p) => p.rel);
  };
  assert.deepEqual(await list(false, ''), ['wiki/index.md', 'wiki/Backup plan.md', 'wiki/network/Logins.md', 'wiki/network/Router.md']);
  assert.deepEqual(await list(true, ''), ['wiki/index.md', 'wiki/Backup plan.md', 'wiki/network/Router.md']);
  assert.deepEqual(await list(true, 'wiki/network'), ['Router.md']);
  assert.equal(await list(false, 'raw'), undefined);

  const { gate, dir } = await gateOf(false);
  const named = (rel: string): string | undefined => gate.named(path.join(dir, rel));
  assert.equal(named('router'), path.join(dir, 'wiki', 'network', 'Router.md'));
  assert.equal(named('wiki/backup plan'), path.join(dir, 'wiki', 'Backup plan.md'));
  assert.deepEqual([named('wiki/gone.md'), gate.named(path.join(path.dirname(dir), 'router'))], [undefined, undefined]);
});

test('an index called Index.md is asked for by this name, because Linux tells the two apart', async (t) => {
  const { 'wiki/index.md': index, ...rest } = HOMELAB;
  const dir = await folder({ ...rest, 'wiki/Index.md': index });
  const file = path.join(dir, 'wiki', 'Index.md');
  const names = spellings(t, 'index.md');
  const { gate, given } = await naming(false, ['homelab'], dir);
  assert.deepEqual((await gate.pagesIn(path.join(dir, 'wiki')))?.[0], { rel: 'Index.md', file });
  // a model reads it as every other one
  assert.equal(gate.named(path.join(dir, 'wiki', 'index.md')), file);
  assert.equal((await gate.indexes(8000))[0].path, 'brains/homelab/wiki/Index.md');
  assert.deepEqual([...given], ['brains/homelab/wiki/Index.md']);
  await writeFile(path.join(dir, 'wiki', 'New.md'), '# New\n');
  assert.match((await gate.missingLines(path.join(dir, 'wiki', 'New.md'), true)) ?? '', /^Still missing in brains\/homelab\/wiki\/Index\.md, /);
  assert.deepEqual(await createBrain(dir, { name: 'homelab', description: 'x', localOnly: [] }), [], 'and it gets no second one');
  assert.deepEqual([...names], ['Index.md']);
});

test('of a text with local notes, a server outside the network gets nothing, and of the index the other lines', async () => {
  const pass = async (outside: boolean, rel: string, text?: string) => {
    const { gate, dir, given } = await gateOf(outside);
    const file = path.join(dir, rel);
    return { text: await gate.pass(file, text ?? (await readFile(file, 'utf8'))), given: [...given] };
  };
  const logins = HOMELAB['wiki/network/Logins.md'];
  assert.deepEqual(await pass(true, 'wiki/network/Logins.md'), { text: undefined, given: [] });
  assert.deepEqual(await pass(false, 'wiki/network/Logins.md'), { text: logins, given: ['brains/homelab/wiki/network/Logins.md'] });
  assert.deepEqual(await pass(true, 'wiki/network/Router.md'), { text: HOMELAB['wiki/network/Router.md'], given: [] });
  assert.equal((await pass(true, 'wiki/network/Router.md', 'now it is #private')).text, undefined, 'the tags count as they are now');
  assert.equal((await pass(true, 'raw/invoice.md', 'a source can have a #private tag too')).text, undefined);
  assert.equal((await pass(true, 'wiki/log.md')).text, undefined, 'the log names every page');

  const index = await pass(true, 'wiki/index.md');
  assert.deepEqual(index.text?.split('\n').filter((l) => /^[-|«]/.test(l)), ['- [[Router]]: ports and the guest network', `${MASK} (this line stays in the user's network)`, '| Page | What |', '|---|---|', '| [[Backup plan]] | schedule and targets |', `${MASK} (this line stays in the user's network)`]);
  assert.deepEqual((await pass(false, 'wiki/index.md')).given, ['brains/homelab/wiki/index.md']);

  assert.equal((await pass(true, 'wiki/index.md', `---\ntags: [private]\n---\n${HOMELAB['wiki/index.md']}`)).text, undefined, 'the index can have the tag too');

  // a file elsewhere is no note, whatever it says
  const { gate } = await gateOf(true);
  assert.equal(await gate.pass(path.join(tmpdir(), 'x.md'), '#private'), '#private');
});

test('a transcript or handoff brings the notes of its chat along: inside, the next chat has them too, and outside it gets the file only when it has them already', async () => {
  const notes = ['brains/homelab/wiki/network/Logins.md', 'the names of notes in brains/homelab'];
  const text = ['# A chat', '', ...heldLine(notes), 'What was said.'].join('\n');
  assert.deepEqual([heldIn(text), heldIn(text.replaceAll('\n', '\r\n')), heldLine([])], [notes, notes, []]);
  const file = path.join(tmpdir(), 'transcript.md');
  const inside = await gateOf(false);
  assert.deepEqual([await inside.gate.pass(file, text), [...inside.given]], [text, notes]);
  const outside = await gateOf(true);
  assert.deepEqual([await outside.gate.pass(file, text), [...outside.given]], [undefined, []]);
  outside.given.add(notes[0]);
  assert.equal(await outside.gate.pass(file, text), undefined, 'one of them is still missing');
  outside.given.add(notes[1]);
  assert.equal(await outside.gate.pass(file, text), text);

  // a command that names the file: a link leads to it too, and no file is read twice for nothing
  const saved = path.join(await folder({ 't.md': text, 'Copy.MD': text, 'other.txt': text, 'd.md/a.txt': 'x' }), 't.md');
  const guarded = await gateOf(true);
  assert.deepEqual([guarded.gate.guards(saved, saved), guarded.gate.guards('link.md', saved), guarded.gate.guards(saved), ...['Copy.MD', 'other.txt', 'd.md'].map((name) => guarded.gate.guards('x', path.join(path.dirname(saved), name)))], [true, true, false, true, false, false]);
  assert.equal(guarded.given.size, 0);
  assert.equal(outside.gate.guards(saved, saved), false, 'this chat has them already');
  const noted = await gateOf(false);
  assert.deepEqual([noted.gate.guards(saved, saved), [...noted.given]], [false, notes]);
  // each of a hundred names counts, and the file is closed again
  const many = Array.from({ length: 100 }, (_, i) => `brains/homelab/wiki/Note ${i}.md`);
  await writeFile(saved, ['# A chat', '', ...heldLine(many)].join('\n'));
  const free = (): number => {
    const fd = openSync(saved, 'r');
    closeSync(fd);
    return fd;
  };
  const [before, all] = [free(), await gateOf(false)];
  assert.deepEqual([all.gate.guards(saved, saved), [...all.given], free()], [false, many, before]);

  // only at the top: a chat can be about such a line, and a document can quote one
  const quoted = ['# A chat', ...Array.from({ length: 12 }, () => ''), ...heldLine(notes)].join('\n');
  assert.deepEqual([heldIn(quoted), heldIn(`> ${text}`.replace('\n_', '\n> _')), heldIn('x'.repeat(1_000_000))], [[], [], []]);
});

test('what Obsidian keeps for itself names the notes opened last, so of a brain with local notes it stays in the network', async () => {
  const [rel, text] = ['.obsidian/workspace.json', '{"lastOpenFiles":["wiki/network/Logins.md"]}'];
  const { gate, dir } = await gateOf(true);
  assert.equal(await gate.pass(path.join(dir, rel), text), undefined);
  assert.equal(await gate.pass(path.join(dir, 'raw', rel), text), text, 'only at the top of the brain');
  assert.equal(await (await gateOf(false)).gate.pass(path.join(dir, rel), text), text);
  const open = await gateOf(true, await folder({ ...HOMELAB, 'BRAIN.md': '---\nname: open\ndescription: x\n---\n' }));
  assert.equal(await open.gate.pass(path.join(open.dir, rel), text), text);
});

test('of a brain inside another one the tags of both count, whichever is connected first', async () => {
  const head = '---\nname: inner\ndescription: x\nlocal-only: secret\n---\n';
  const outer = await folder({ ...HOMELAB, 'projects/BRAIN.md': head, 'projects/wiki/index.md': '- [[Open]]: x\n- [[One]]: y\n' });
  const inner = path.join(outer, 'projects');
  for (const [name, text] of [['One', '#secret'], ['Two', '#private'], ['Open', 'x']]) await writeFile(path.join(inner, 'wiki', `${name}.md`), text);
  for (const folders of [[outer, inner], [inner, outer]]) {
    const { gate } = await gateOf(true, ...folders);
    const seen = async (rel: string): Promise<string | undefined> => gate.pass(path.join(inner, rel), await readFile(path.join(inner, rel), 'utf8'));
    assert.deepEqual([await seen('wiki/One.md'), await seen('wiki/Two.md'), await seen('wiki/Open.md')], [undefined, undefined, 'x']);
    assert.equal(await seen('wiki/index.md'), `- [[Open]]: x\n${MASK} (this line stays in the user's network)\n`);
    assert.equal(await gate.isOpen(path.join(inner, 'wiki', 'Open.md'), false), true);
    assert.deepEqual((await gate.pagesIn(path.join(inner, 'wiki')))?.map((p) => p.rel), ['index.md', 'Open.md', 'Two.md']);
  }
});

test('the local notes of a brain that is off stay local, and so does all of one that cannot be used', async () => {
  const { 'BRAIN.md': _, ...files } = HOMELAB;
  const on = await folder({ 'BRAIN.md': '---\nname: homelab\ndescription: x\n---\n' });
  const [off, twin, broken, headless] = await Promise.all([folder(HOMELAB), folder(HOMELAB), folder({ ...files, 'BRAIN.md': HEAD.replace('private', 'true') }), folder(files)]);
  const set = await new BrainReader().read([on, twin, broken, headless], [off]);
  assert.deepEqual([set.brains.map((b) => b.dir), set.others.filter((o) => o.fault).length], [[on], 3]);
  const gate = new BrainGate(set, true, new Set());
  const pass = (dir: string, rel: keyof typeof HOMELAB): Promise<string | undefined> => gate.pass(path.join(dir, rel), HOMELAB[rel]);
  for (const dir of [off, twin]) {
    assert.equal(await pass(dir, 'wiki/network/Logins.md'), undefined);
    assert.equal(await pass(dir, 'wiki/network/Router.md'), HOMELAB['wiki/network/Router.md']);
  }
  for (const dir of [broken, headless]) {
    for (const rel of ['wiki/network/Router.md', 'wiki/log.md', 'raw/invoice.md'] as const) assert.equal(await pass(dir, rel), undefined, rel);
    assert.doesNotMatch((await pass(dir, 'wiki/index.md')) ?? '', /Router|Backup|Family/);
    assert.equal((await gate.visible(dir, await walk(dir, { maxDepth: 5, maxEntries: 100 }))).entries.some((e) => /Router|Backup/.test(e.rel)), false);
  }
  for (const dir of [off, twin, broken, headless]) {
    assert.equal(gate.guards(dir), true);
    assert.equal(await gate.isOpen(path.join(dir, 'wiki'), true), false, 'reading there asks, as in any other folder');
  }
  // chats don't look into them
  const named = gate.main(4000)?.split('\n').filter((l) => l.startsWith('- ')) ?? [];
  assert.deepEqual([named[0], named.slice(1).every((l) => l.startsWith("- brains/brain can't be used right now, so you can't read it: BRAIN.md "))], ['- brains/homelab: x.', true]);
  assert.deepEqual(gate.lookUp('How is the guest network of the router set up?', '', ''), {});
});

test('a brain whose server goes away during a turn cannot be used for the rest of it, and nothing in it is touched again', async (t) => {
  const [dir, other] = [await folder(HOMELAB), await folder({ 'BRAIN.md': '---\nname: garden\ndescription: x\n---\n' })];
  const { gate } = await gateOf(true, dir, other);
  const page = path.join(dir, 'wiki', 'UPS.md');
  await writeFile(page, '# UPS\n');
  assert.match((await gate.missingLines(page, true)) ?? '', /^Still missing in brains\/homelab/);
  await gate.look();
  assert.deepEqual([gate.brains.map((b) => b.name), gate.stateOf('homelab')], [['homelab', 'garden'], 'on']);

  const touched: string[] = [];
  beforeFiles(t, (p) => {
    if (![dir, other].some((d) => isInside(p, d))) return;
    touched.push(p);
    throw failure('UNKNOWN');
  });
  assert.equal(await gate.leftToDo(), undefined);
  await gate.look();
  // both are on the same server, or here on the same drive
  assert.deepEqual([gate.brains, gate.stateOf('homelab'), gate.stateOf('garden'), touched], [[], 'unusable', 'unusable', process.platform === 'win32' ? [dir] : [dir, other]]);
  assert.match(gate.main(4000) ?? '', /\n- brains\/homelab can't be used right now, so you can't read it: the folder can't be reached\. /);
  // its local notes stay local
  assert.equal(await gate.pass(path.join(dir, 'wiki', 'network', 'Logins.md'), HOMELAB['wiki/network/Logins.md']), undefined);
});

test('a brain that goes away counts as such, also when another one has its name, and none of its pages is offered any more', async (t) => {
  const [dir, twin] = [await folder(HOMELAB), await folder(HOMELAB)];
  const gate = new BrainGate(await new BrainReader().read([dir], [twin], new Set(['homelab'])), false, new Set());
  const offered = (): string | undefined => gate.lookUp('@homelab When do the backups run?', '', '').lines;
  assert.match(offered() ?? '', /Backup plan\.md/);
  beforeFiles(t, (p) => {
    if (isInside(p, dir)) throw failure('UNKNOWN');
  });
  await gate.look();
  assert.deepEqual([gate.stateOf('homelab'), gate.faultOf('homelab')?.problem, gate.meant, offered()], ['unusable', "the folder can't be reached", [], undefined]);
});

test('a listing for a server outside the network leaves out the names of local notes', async () => {
  const { gate, dir } = await gateOf(true);
  for (const root of [dir, path.join(dir, 'wiki', 'network')]) {
    const tree = await walk(root, { maxDepth: 5, maxEntries: 100 });
    assert.equal(tree.entries.some((e) => e.rel.endsWith('Logins.md')), true);
    const seen = await gate.visible(root, tree);
    assert.equal(seen.entries.length, tree.entries.length - 1);
    assert.equal(seen.entries.some((e) => e.rel.endsWith('Logins.md')), false);
  }
  const inside = await gateOf(false);
  const tree = await walk(inside.dir, { maxDepth: 5, maxEntries: 100 });
  assert.equal(await inside.gate.visible(path.join(inside.dir, 'raw'), await walk(path.join(inside.dir, 'raw'), { maxDepth: 5, maxEntries: 100 })).then((r) => r.entries.length), 1);
  assert.equal(inside.given.size, 0);
  assert.equal(await inside.gate.visible(inside.dir, tree), tree);
  assert.deepEqual([...inside.given], ['the names of notes in brains/homelab'], 'the chat has them now');
});

test('a local note that Git ignores is not named for a server outside the network either', async () => {
  const files = { ...HOMELAB, 'BRAIN.md': `${HEAD}\n- Logins get the tag #private.\n`, '.gitignore': '*.own.md\n', 'raw/Dentist.own.md': '#private\n', 'raw/Garden.own.md': 'Roses\n' };
  const named = async (outside: boolean): Promise<string[]> => {
    const { gate, dir } = await gateOf(outside, await folder(files));
    return (await gate.visible(dir, await walk(dir, { maxDepth: 5, maxEntries: 100 }))).ignored.map((e) => e.rel);
  };
  assert.deepEqual([await named(true), await named(false)], [['raw/Garden.own.md'], ['raw/Dentist.own.md', 'raw/Garden.own.md']]);
});

test('the notes of a listing are read together, of those that Git ignores only as many as are named, and none after Stop', async (t) => {
  const many = (name: string, count: number, text: (i: number) => string): Record<string, string> => Object.fromEntries(Array.from({ length: count }, (_, i) => [`raw/${name}${1000 + i}.md`, text(i)]));
  const files = { ...HOMELAB, 'BRAIN.md': `${HEAD}\n- Logins get the tag #private.\n`, '.gitignore': 'old*\n', ...many('note', 100, () => 'x'), ...many('old', 300, (i) => (i < 30 ? '#private\n' : 'x')) };
  const { gate, dir } = await gateOf(true, await folder(files));
  const tree = await walk(dir, { maxDepth: 5, maxEntries: 400 });
  let [now, most, all] = [0, 0, 0];
  beforeFiles(t, async (p) => {
    if (!p.endsWith('.md')) return;
    all++;
    most = Math.max(most, ++now);
    await new Promise(setImmediate);
    now--;
  });
  const stopped = await gate.visible(dir, tree, AbortSignal.abort());
  assert.deepEqual([stopped.entries, stopped.ignored, all], [[], [], 0]);
  const lines = renderTree(await gate.visible(dir, tree)).split('\n');
  assert.equal(lines.at(-1), `(also there, but ignored by Git: ${Array.from({ length: 20 }, (_, i) => `raw/old${1030 + i}.md`).join(', ')} and 250 more)`);
  assert.deepEqual([lines.filter((l) => /^ +note\d+\.md$/.test(l)).length, most > 10, all < 200], [100, true, true], `${most} at once, ${all} read`);
});

test('the names of local notes outside the wiki stay in the network too, wherever they lie', async () => {
  const [open, local] = [['BRAIN.md', 'CLAUDE.md', 'inbox/empty.md', 'inbox/later.md', 'raw/invoice.md', 'wiki/index.md'], ['Taxes.md', 'daily/2026-03-14.md', 'inbox/Lawyer.md', 'raw/bills/Dentist.md']];
  const files = { ...HOMELAB, 'BRAIN.md': `${HEAD}\n- Logins get the tag #private.\n`, 'CLAUDE.md': 'Logins get the tag #private.\n', 'inbox/empty.md': '', 'wiki/index.md': '## Health #private\n', ...Object.fromEntries(local.map((rel, i) => [rel, i % 2 ? '---\ntags: [private]\n---\n' : 'Only for me. #private\n'])) };
  const listed = async (outside: boolean, rel: string): Promise<{ names: string[]; given: string[] }> => {
    const { gate, dir, given } = await gateOf(outside, await folder(files));
    const { entries } = await gate.visible(path.join(dir, rel), await walk(path.join(dir, rel), { maxDepth: 5, maxEntries: 100 }));
    return { names: entries.filter((e) => !e.dir && !/^wiki\/(?!index)/.test(e.rel)).map((e) => e.rel).sort(), given: [...given] };
  };
  assert.deepEqual(await listed(true, ''), { names: open, given: [] });
  assert.deepEqual(await listed(true, 'inbox'), { names: ['empty.md', 'later.md'], given: [] });
  // a model inside gets all of them, and from then on the chat asks before it goes outside
  assert.deepEqual(await listed(false, 'inbox'), { names: ['Lawyer.md', 'empty.md', 'later.md'], given: ['the names of notes in brains/homelab'] });
});

test('a command in or around a brain with local notes needs an OK for a server outside, and is noted for one inside', async () => {
  const outside = await gateOf(true);
  const near = [outside.dir, path.join(outside.dir, 'raw'), path.dirname(outside.dir)];
  assert.deepEqual([...near, path.join(path.dirname(outside.dir), 'project')].map((p) => outside.gate.guards(p)), [true, true, true, false]);
  // a pattern stands for everything in the folder around it
  assert.deepEqual([['*', 'wiki'], ['br[a-c]in'], ['project', '*.md']].map((parts) => outside.gate.guards(path.join(path.dirname(outside.dir), ...parts))), [true, true, false]);
  // unless a folder has that name
  const old = path.join(path.dirname(outside.dir), 'project [old]');
  assert.deepEqual([outside.gate.guards(old, old), outside.gate.guards(old, outside.dir)], [false, true]);
  assert.equal(outside.given.size, 0);
  await takesNoTime(() => outside.gate.guards(path.join(outside.dir, 'a'.repeat(100_000))));
  const inside = await gateOf(false);
  assert.deepEqual([inside.gate.guards(tmpdir()), [...inside.given]], [false, ['what a command printed in or around brains/homelab']]);
  const open = await gateOf(true, await folder({ ...HOMELAB, 'BRAIN.md': '---\nname: open\ndescription: x\n---\n' }));
  assert.equal(open.gate.guards(open.dir), false);
});

// ---------- writing ----------

test('what stands behind a name: a brain that is on, one that is off, one that cannot be used, or none', async () => {
  const named = (name: string): Promise<string> => folder({ 'BRAIN.md': `---\nname: ${name}\ndescription: x\n---\n` });
  const [on, twin, off, broken] = await Promise.all([named('homelab'), named('Homelab'), named('Recipes'), folder({ 'wiki/a.md': '# A' }, 'Garden')]);
  const gate = new BrainGate(await new BrainReader().read([on, twin, broken], [off]), false, new Set());
  assert.deepEqual(['HomeLab', 'recipes', 'garden', 'home', ''].map((name) => gate.stateOf(name)), ['on', 'off', 'unusable', undefined, undefined]);
});

test('a network path into a brain is known by its spelling, and means the folder that the settings name', { skip: process.platform !== 'win32' && 'only Windows has such paths' }, () => {
  const brain = (name: string, dir: string, real = dir): Brain => new Brain({ name, description: '', localOnly: [] }, dir, real, []);
  // the second one is connected by the letter of a drive that stands for the share
  const brains = [brain('homelab', '\\\\nas\\notes\\Homelab'), brain('garden', 'N:\\garden', '\\\\nas\\notes\\garden')];
  const gate = new BrainGate({ brains, search: new WordSearch([]), others: [{ brain: brain('kitchen', '\\\\nas\\notes\\kitchen') }], names: new Set() }, false, new Set());
  const page = '\\\\nas\\notes\\Homelab\\wiki\\UPS.md';
  for (const p of [page, '//nas/notes/Homelab/wiki/UPS.md', '\\\\NAS\\Notes\\HOMELAB\\wiki\\UPS.md', '\\\\nas\\notes\\Homelab\\raw\\..\\wiki\\.\\UPS.md', '\\\\nas\\notes\\garden\\..\\Homelab\\wiki\\UPS.md']) assert.equal(gate.onShare(p), page, p);
  assert.deepEqual(['\\\\nas\\notes\\homelab', '//nas/notes/homelab/'].map((p) => gate.onShare(p)), ['\\\\nas\\notes\\Homelab', '\\\\nas\\notes\\Homelab']);
  assert.equal(gate.onShare('\\\\nas\\notes\\garden\\wiki\\Roses.md'), 'N:\\garden\\wiki\\Roses.md');
  const others = [
    '\\\\nas\\notes\\Homelab2\\wiki\\UPS.md',
    '\\\\nas\\notes\\Homelab\\..\\other\\UPS.md',
    '\\\\nas\\notes\\HOMELA~1\\wiki\\UPS.md',
    '\\\\nas\\notes',
    '\\\\nas.local\\notes\\Homelab\\wiki\\UPS.md',
    '\\\\nas\\notes\\kitchen\\wiki\\UPS.md',
    '\\\\?\\UNC\\nas\\notes\\Homelab\\wiki\\UPS.md',
    'N:\\garden\\wiki\\Roses.md',
    '\\nas\\notes\\Homelab\\wiki\\UPS.md',
    'brains/homelab/wiki/UPS.md',
  ];
  for (const p of others) assert.equal(gate.onShare(p), undefined, p);
});

test('a new page is turned away where no chat would find it, and only there', async () => {
  const { gate, dir } = await gateOf(false, await folder({ ...HOMELAB, 'Daily/2026-03-14.md': 'a folder of the user' }));
  for (const rel of ['UPS.md', 'power/UPS.md', 'pages/deep/UPS.MD', 'readme/UPS.md']) {
    assert.equal(await gate.outsideWiki(path.join(dir, rel)), `Chats find the pages of this brain only in brains/homelab/wiki/, so nothing was written. Write it to brains/homelab/wiki/${rel} instead.`);
  }
  for (const rel of ['wiki/UPS.md', 'wiki/power/UPS.md', 'raw/UPS.md', 'inbox/deep/UPS.md', 'Daily/2026-03-15.md', 'BRAIN.md', 'README.md', 'CLAUDE.md', 'agents.md', 'UPS.txt', 'power/plan.png', '../UPS.md']) {
    assert.equal(await gate.outsideWiki(path.join(dir, rel)), undefined, rel);
  }
  // the folders of a brain may be missing
  const bare = await gateOf(false, await folder({ 'BRAIN.md': HEAD }));
  assert.deepEqual(await Promise.all(['raw/a.md', 'inbox/a.md', 'notes/a.md'].map(async (rel) => (await bare.gate.outsideWiki(path.join(bare.dir, rel))) === undefined)), [true, true, false]);
});

/** An index with a list, and pages for its lines. */
const LIST = {
  'BRAIN.md': HEAD,
  'wiki/index.md': '# Index\n\n## Network\n\n- [[Router]]: ports and the guest network\n- [[Logins]]: where each login is kept\n- [[Wi-Fi]]: channels\n',
  'wiki/network/Router.md': '# Router\n',
  'wiki/network/Logins.md': '# Logins #private\n',
  'wiki/Wi-Fi.md': '# Wi-Fi\n',
};

test('no change takes the line of a page out of the index that is still there', async () => {
  const change = async (from: string | RegExp, to: string, { outside = false, files = HOMELAB as Record<string, string>, gone = '' } = {}): Promise<string | undefined> => {
    const { gate, dir } = await gateOf(outside, await folder(files));
    if (gone) await unlink(path.join(dir, gone));
    const before = files['wiki/index.md'];
    const after = before.replace(from, to);
    assert.notEqual(after, before, `${from}`);
    return gate.droppedFrom(path.join(dir, 'wiki', 'index.md'), before, after);
  };
  const router = '- [[Router]]: ports and the guest network';
  const plan = '| [[Backup plan]] | schedule and targets |';
  const one = 'Refused: this would take the line of a page that still exists out of the index, so nothing was changed. Keep it, and put a new line below it';
  // small models put their new line in the place of another one
  assert.equal(await change(router, '- [[UPS]]: the battery'), `${one}:\n${router}`);
  assert.equal(await change(plan, '| [[UPS]] | the battery |'), `${one}:\n${plan}`);
  // a line without its link, or a link in the line of another page, leads no chat to the page
  assert.equal(await change('[[Router]]', 'Router'), `${one}:\n${router}`);
  assert.equal(await change(`${router}\n- [[Logins]]`, '- [[Logins]], [[Router]]'), `${one}:\n${router}`);

  // a line may be new, be said in other words or stand elsewhere, and of two lines of a page one is enough
  assert.equal(await change(router, `${router}\n- [[UPS]]: the battery`), undefined);
  assert.equal(await change(router, '1. [The router](network/Router.md) and its ports'), undefined);
  assert.equal(await change(/(- \[\[Router.*\n)([^]*)/, '$2\n## Devices\n\n$1'), undefined);
  assert.equal(await change('- [[Logins]]: who may know them\n', ''), undefined);
  assert.equal(await change(`${router}\n`, '', { gone: 'wiki/network/Router.md' }), undefined, 'the page is deleted');

  // a new text for the whole index: it says how many, and quotes the first ones
  const many = Object.fromEntries('ABCDEFG'.split('').map((name) => [`wiki/${name}.md`, `# ${name}\n`]));
  const index = `# Index\n\n${'ABCDEFG'.split('').map((name) => `- [[${name}]]: about ${name}`).join('\n')}\n`;
  const all = await change(/- [^]*/, '- [[UPS]]: the battery\n', { files: { 'BRAIN.md': HEAD, 'wiki/index.md': index, ...many } });
  assert.equal(all, `Refused: this would take the lines of 7 pages that still exist out of the index, so nothing was changed. Keep them, and put a new line below them:\n${'ABCDE'.split('').map((name) => `- [[${name}]]: about ${name}`).join('\n')}`);

  // what a model outside the network may not have isn't quoted to it, and a secret to none
  assert.equal(await change(/- \[\[Router[^]*/, '', { outside: true, files: LIST }), `Refused: this would take the lines of 3 pages that still exist out of the index, so nothing was changed. Keep them, and put a new line below them:\n${router}\n- [[Wi-Fi]]: channels`);
  assert.equal(await change(/- \[\[Logins.*\n/, '', { outside: true, files: LIST }), `${one}.`);
  assert.equal(await change(/- \[\[Logins.*\n/, '', { files: LIST }), `${one}:\n- [[Logins]]: where each login is kept`);
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  assert.equal(await change(/- \[\[Wi-Fi.*\n/, '', { files: { ...LIST, 'wiki/index.md': LIST['wiki/index.md'].replace('channels', token) } }), `${one}:\n- [[Wi-Fi]]: ghp_${MASK}`);

  // every other file can lose what it wants
  const { gate, dir } = await gateOf(false);
  for (const rel of ['wiki/network/index.md', 'wiki/network/Router.md', 'raw/index.md', '../index.md']) assert.equal(await gate.droppedFrom(path.join(dir, rel), HOMELAB['wiki/index.md'], ''), undefined, rel);
});

test('the line for a page never stands behind another one in an index', async () => {
  const before = '# Index\n- [[A]]: x\n  - [[B]]: "x\\n- [y]"\n|---|\n| [[C]] | x |\n1. [[D]]\n';
  const put = (old: string, added: string): string => withBreaks(before.replace(old, () => old + added), before);
  // small models write the line break as two characters, or none
  for (const [old, added, line] of [
    ['- [[A]]: x', '\\n- [[New]]: y', '- [[New]]: y'],
    ['- [[A]]: x', '\\n\\n* [[New]]', '* [[New]]'],
    ['- [[A]]: x', '- [[New]]: y', '- [[New]]: y'],
    ['"x\\n- [y]"', '\\n  - [[New]]: y', '  - [[New]]: y'],
    ['| x |', '| [[New]] | y |', '| [[New]] | y |'],
    ['| x |', '\\n| [[New]] | y |', '| [[New]] | y |'],
    ['|---|', '\\n| [[New]] | y |', '| [[New]] | y |'],
    ['1. [[D]]', ' \\n2. [[New]]', '2. [[New]]'],
    ['# Index', '\\n\\n- [[New]]: y', '- [[New]]: y'],
  ]) assert.equal(put(old, added), before.replace(old, () => `${old}\n${line}`), added);
  // more text is no line for a page, and neither is another cell
  for (const [old, added] of [['- [[A]]: x', ', see [[New]]'], ['- [[A]]: x', ' - [[New]]'], ['- [[A]]: x', '\\n - a line break'], ['| x |', ' [[New]] |'], ['1. [[D]]', ': Windows has \\r\\n'], ['- [[A]]: x', '\n- [[New]]: y'], ['# Index', '']]) {
    assert.equal(put(old, added), before.replace(old, () => old + added), added);
  }
  const { gate, dir } = await gateOf(false);
  const text = '- [[A]]\\n- [[B]]';
  assert.deepEqual(await Promise.all(['index.md', 'A.md'].map((name) => gate.mended(path.join(dir, 'wiki', name), '- [[A]]', text))), ['- [[A]]\n- [[B]]', text], 'only in the index');
});

test('a new page needs a line in the index, and that is said until the line is there', async () => {
  const start = async (files: Record<string, string> = LIST, outside = false) => {
    const { gate, dir } = await gateOf(outside, await folder(files));
    /** What is left to do when a file has this text. */
    const write = async (rel: string, text: string, isNew = false): Promise<string | undefined> => {
      await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await writeFile(path.join(dir, rel), text);
      return gate.missingLines(path.join(dir, rel), isNew);
    };
    return { dir, write, gate };
  };
  const missing = (...lines: string[]): string => `Still missing in brains/homelab/wiki/index.md, on a line of its own below the heading of its topic: ${lines.map((l) => `"${l}"`).join(' and ')}. Keep the lines that are there.`;
  const index = LIST['wiki/index.md'];

  const { dir, write, gate } = await start();
  assert.equal(await gate.leftToDo(), undefined);
  const ups = missing('- [[power/UPS]]: <what it holds>');
  assert.equal(await write('wiki/power/UPS.md', '# UPS\n', true), ups);
  assert.equal(await write('wiki/power/UPS.md', '# UPS\n\nMore.\n'), undefined, 'it is no new page any more');
  // what small models write there: another name, or the end of another line
  assert.equal(await write('wiki/index.md', `${index}- [[USV]]: the battery\n`), ups);
  assert.equal(await write('wiki/index.md', index.replace('channels', 'channels - [[power/UPS]]: the battery')), ups);
  assert.equal(await gate.leftToDo(), ups, 'also at the end of the turn');
  for (const line of ['- [[power/UPS]]: the battery', '* [[UPS|The battery]]', '1. [UPS](power/UPS.md)', '| [[wiki/power/UPS.md]] | the battery |', '- [[network/UPS]]: its name is enough']) assert.equal(await write('wiki/index.md', `${index}${line}\n`), undefined, line);
  assert.equal(await gate.leftToDo(), undefined);

  // several pages at once, and one that is gone again
  await write('wiki/index.md', index);
  for (const [rel, isNew] of [['wiki/NAS.md', true], ['wiki/index.md', false]] as const) assert.equal(await write(rel, rel === 'wiki/index.md' ? index : '# NAS\n', isNew), missing('- [[power/UPS]]: <what it holds>', '- [[NAS]]: <what it holds>'), rel);
  await unlink(path.join(dir, 'wiki', 'NAS.md'));
  assert.equal(await write('wiki/index.md', index), ups);
  // the line can also come before the page
  await write('wiki/index.md', `${index}- [[Heating]]: times\n- [[UPS]]: the battery\n`);
  assert.equal(await write('wiki/Heating.md', '# Heating\n', true), undefined);
  // a name that another page has too says too little
  assert.equal(await write('wiki/upstairs/Router.md', '# Router\n', true), missing('- [[upstairs/Router]]: <what it holds>'));
  assert.equal(await write('wiki/index.md', `${index}- [[UPS]]\n- [[Heating]]\n- [[upstairs/Router]]\n`), undefined);
  // these are no pages
  for (const rel of ['wiki/log.md', 'raw/a.md', 'BRAIN.md', 'wiki/a.txt', '../a.md']) assert.equal(await write(rel, 'x', true), undefined, rel);

  // in the form that the index has, also in a first one
  assert.equal(await (await start(HOMELAB)).write('wiki/UPS.md', '# UPS\n', true), missing('| [[UPS]] | <what it holds> |'));
  assert.equal(await (await start({ 'BRAIN.md': HEAD })).write('wiki/UPS.md', '# UPS\n', true), missing('- [[UPS]]: <what it holds>'));
  // a model outside the network hears it too, but not when it may not have the index
  assert.equal(await (await start(LIST, true)).write('wiki/UPS.md', '# UPS\n', true), missing('- [[UPS]]: <what it holds>'));
  for (const end of ['\n', '\r\n']) assert.equal(await (await start({ ...LIST, 'wiki/index.md': `---\ntags: private\n---\n${index}`.replaceAll('\n', end) }, true)).write('wiki/UPS.md', '# UPS\n', true), undefined);
});

// ---------- a new brain ----------

test('a new brain gets its folders, its rules and an index, and can be read at once', async () => {
  const parent = await folder({});
  const dir = path.join(parent, 'new', 'homelab');
  const head = { name: 'homelab', description: 'Servers: "old" & new', localOnly: [] };
  assert.deepEqual(await createBrain(dir, head), ['inbox/', 'raw/', 'wiki/', 'BRAIN.md', 'wiki/index.md']);
  assert.deepEqual(await createBrain(dir, { ...head, name: 'other' }), [], 'nothing is missing any more');
  assert.deepEqual(await readHead(dir), head);
  const { brains, others } = await new BrainReader().read([dir]);
  assert.deepEqual([others, brains[0].pages, brains[0].topics(true)], [[], [], []], 'the example in the index is a comment');

  // the line for local notes is there, and works without its "# "
  const file = path.join(dir, 'BRAIN.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace('# local-only', 'local-only'));
  assert.deepEqual(await readHead(dir), { ...head, localOnly: ['private'] });

  // the tags that the user named count from the start
  const tagged = { ...head, localOnly: ['private', 'health/teeth'] };
  await createBrain(path.join(parent, 'tagged'), tagged);
  assert.deepEqual(await readHead(path.join(parent, 'tagged')), tagged);
});

test('what a user adds to the rules of a brain is known, and without those that AutomCode writes, or next to those of another program, none are', async () => {
  const dir = await folder({});
  const brain = { dir, name: 'homelab', description: 'x' };
  await createBrain(dir, { ...brain, localOnly: [] });
  const file = path.join(dir, 'BRAIN.md');
  const text = await readFile(file, 'utf8');
  const added = async (now: string): Promise<string | undefined> => {
    await writeFile(file, now);
    return (await rulesOf(brain)).added;
  };
  assert.equal(await added(text), '');
  // the first brains had more behind the rule for the index, and a line for the log
  const first = text
    .replace(/(\n\| `wiki\/index\.md`.*\|\n)/, '$1| `wiki/log.md` | What was added or changed, and when |\n')
    .replace(/(what it holds`\.)\n$/, '$1 Every change gets one in `wiki/log.md`.\n- Each page has a date.\n\n## Words\n\nAll pages are in German.\n');
  assert.equal(first.split('wiki/log.md').length, 3);
  for (const eol of ['\n', '\r\n']) assert.equal(await added(first.replaceAll('\n', eol)), '- Each page has a date.\n## Words\nAll pages are in German.');
  // wherever it stands: above the rules, below a heading in other words, and behind one of AutomCode's own
  assert.equal(await added(text.replace('\n## Rules for the pages\n', '\nAll pages are in German.\n\n## Regeln\n\n# For models\n')), 'All pages are in German.\n## Regeln\n# For models');
  assert.equal(await added(text.replace('who said it and when.', 'who said it and when. Use footnotes.')), '- A fact names its source: a file in `raw/`, a link, or who said it and when. Use footnotes.');
  for (const rule of [/^- A page starts with.*\n/m, /^- A new page gets.*\n/m]) {
    assert.notEqual(text.replace(rule, ''), text);
    assert.equal(await added(text.replace(rule, '')), undefined, String(rule));
  }
  await added(text);
  await writeFile(path.join(dir, 'CLAUDE.md'), 'Write in German.');
  assert.equal((await rulesOf(brain)).added, undefined);
});

test('a folder with notes keeps every file it has', async () => {
  const mine = { 'BRAIN.md': '---\nname: mine\ndescription: x\n---\n', 'wiki/index.md': 'my own index', 'wiki/log.md': 'my own log', 'raw/a.md': 'a source' };
  const dir = await folder(mine);
  assert.deepEqual(await createBrain(dir, { name: 'other', description: 'y', localOnly: ['private'] }), ['inbox/']);
  for (const [rel, text] of Object.entries(mine)) assert.equal(await readFile(path.join(dir, rel), 'utf8'), text);
  assert.equal((await stat(path.join(dir, 'inbox'))).isDirectory(), true);
});

// ---------- repair ----------

const TOP = '---\nname: garden\ndescription: "What grows: where"\nlocal-only: secret\n---\n';
const TEXT = '\n# Garden\n\nMy rules.\n\n---\n\n- All pages are in German\n';
const GOOD = { name: 'garden', description: 'What grows: where', localOnly: ['secret'] };

test('a broken BRAIN.md gets its header back from what it says, and keeps all other text', async () => {
  const broken: Record<string, string | Buffer> = {
    'an empty line at the top': `\n\n${TOP}${TEXT}`,
    'a space behind ---': TOP.replace('---', '--- ') + TEXT,
    'UTF-16, as PowerShell writes it': Buffer.from(`\uFEFF${TOP}${TEXT}`.replaceAll('\n', '\r\n'), 'utf16le'),
    'UTF-16 without a mark': Buffer.from(TOP + TEXT, 'utf16le'),
    'UTF-16 the other way round': Buffer.from(`\uFEFF${TOP}${TEXT}`, 'utf16le').swap16(),
    'no last ---': TOP.replace(/---\n$/, '') + TEXT.replace('---\n', '***\n'),
    'no first ---': TOP.replace('---\n', '') + TEXT,
    'no --- at all': TOP.replaceAll('---\n', '') + TEXT,
    'in a code block of its own': `\`\`\`yaml\n${TOP}\`\`\`\n${TEXT}`,
    'all of it in a code block': `\`\`\`markdown\n${TOP}${TEXT}\`\`\`\n`,
    'a bad name': TOP.replace('garden', '"garden!"') + TEXT,
    'keys in capitals, below a line that is no key': TOP.replace('---\n', '\n---\n').replace('name', 'Name').replace('description', 'Description') + TEXT,
  };
  for (const [what, text] of Object.entries(broken)) {
    const dir = await folder({ 'BRAIN.md': text });
    const before = await readHead(dir);
    assert.ok('problem' in before && before.repair, what);
    const old = await brokenHead(dir);
    assert.deepEqual(old, GOOD, what);
    assert.equal(await repairHead(dir, old as typeof GOOD), undefined, what);
    assert.deepEqual(await readHead(dir), GOOD, what);
    const now = (await readFile(path.join(dir, 'BRAIN.md'), 'utf8')).replaceAll('\r\n', '\n');
    assert.equal(now, `---\nname: garden\ndescription: "What grows: where"\n# Pages with this tag never go to a model outside your network:\nlocal-only: secret\n---\n${what === 'no last ---' ? TEXT.replace('---\n', '***\n') : TEXT}`, what);
  }
});

test('a BRAIN.md without any header gets one, and nothing of its text is taken for one', async () => {
  const texts = {
    'title and text': ['# Garden\r\n\r\nWhat grows where.\r\nMore.\r\n', 'What grows where.'],
    'an example further down': [`# Garden\n\nA page:\n\n\`\`\`\n---\nname: Beans\n---\n\`\`\`\n`, 'A page:'],
    'a line that looks like a key': ['# Garden\n\nname: of the plant\n', 'name: of the plant'],
    'an umlaut from an old editor': [Buffer.from('# G\u00e4rten\n\nK\u00fcche\n', 'latin1'), 'K\u00fcche'],
  } as const;
  for (const [what, [text, about]] of Object.entries(texts)) {
    const dir = await folder({ 'BRAIN.md': text as string }, 'My garden');
    assert.deepEqual(await brokenHead(dir), { name: 'My-garden', description: about, localOnly: [] }, what);
    assert.equal(await repairHead(dir, { ...GOOD, localOnly: [] }), undefined);
    const now = await readFile(path.join(dir, 'BRAIN.md'), 'utf8');
    assert.ok(now.endsWith(text.toString('latin1' as never)), what);
    assert.deepEqual([await readHead(dir), now.includes('\r\n')], [{ ...GOOD, localOnly: [] }, text.includes('\r\n')], what);
  }
  // the tag counts wherever it stands, but not the text below it
  assert.deepEqual((await brokenHead(await folder({ 'BRAIN.md': '# Garden\n\nlocal-only: secret\n\nMore text\n' })))?.localOnly, ['secret']);
  // an empty file gets the rules of a new brain, and a missing one is created elsewhere
  const empty = await folder({ 'BRAIN.md': '\n' });
  await repairHead(empty, GOOD);
  assert.match(await readFile(path.join(empty, 'BRAIN.md'), 'utf8'), /\n---\n\n# garden\n\nWhat grows: where\n[^]*## Rules for the pages\n/);
  assert.equal(await brokenHead(await folder({})), undefined);
});

test('what else stands in a header stays there, and a repair that would not help writes nothing', async () => {
  const dir = await folder({ 'BRAIN.md': '\n---\ntags: [plants]\nname: garden\ndescription: >\n  What grows\n  where\nowner: me\nlocal-only:\n- secret\n- true\ncssclasses:\n  - wide\n---\nText\n' });
  const old = await brokenHead(dir);
  assert.deepEqual(old, { name: 'garden', description: 'What grows where', localOnly: ['secret'] });
  await repairHead(dir, old as typeof GOOD);
  assert.match(await readFile(path.join(dir, 'BRAIN.md'), 'utf8'), /\nlocal-only: secret\ntags: \[plants\]\nowner: me\ncssclasses:\n  - wide\n---\n\nText\n$/);

  const text = '# Garden\n\nText\n\nlocal-only: true\n';
  const stuck = await folder({ 'BRAIN.md': text });
  assert.match(String(await repairHead(stuck, GOOD)), /^BRAIN\.md has a local-only without the name of a tag/);
  assert.equal(await readFile(path.join(stuck, 'BRAIN.md'), 'utf8'), text);
});
