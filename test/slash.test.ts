import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SkillEntry } from '../src/shared/protocol';
import { atRows, callIn, commandIn, modeIn, namesIn, reservedName, rowToSelect, slashRows } from '../src/shared/slash';

const NAMES = ['disk-check', 'git-review', 'win-updates', 'windows-service-check'];
const skills: SkillEntry[] = NAMES.map((name) => ({ name, description: `What ${name} does.` }));
const labels = (field: string): string[] => slashRows(field, skills).map((r) => r.label);

test('a command is the whole message', () => {
  assert.deepEqual(commandIn('/compact'), { name: 'compact', text: '' });
  assert.deepEqual(commandIn('  /NEW \n'), { name: 'new', text: '' });
  assert.deepEqual(commandIn('/skills'), { name: 'skills', text: '' });
  for (const text of ['/compact now', '/undo on', '/skills on', '/skills off', '/skill', '/compact-more', '/windows-service-check', '/usr/bin', 'please /compact', 'compact', '/', '']) {
    assert.equal(commandIn(text), undefined, text);
  }
  assert.deepEqual(['skills', 'undo', 'plan', 'skill', 'git-review'].map(reservedName), ['command', 'command', 'mode', undefined, undefined]);
});

test('/learn and /remember are the commands with a text behind them', () => {
  assert.deepEqual(commandIn('/learn'), { name: 'learn', text: '' });
  assert.deepEqual(commandIn(' /Learn how the\n\nbackup runs '), { name: 'learn', text: 'how the\n\nbackup runs' });
  for (const text of ['/learning x', '/learn-this x', '/learn/x', 'please /learn x']) assert.equal(commandIn(text), undefined, text);
  assert.equal(reservedName('learn'), 'command', 'no skill can take its name');
  // it needs no text, so Enter sends it; Tab leaves room for one
  assert.deepEqual(slashRows('/le', skills).map((r) => [r.label, r.act, r.text]), [['/learn', 'run', '/learn ']]);

  assert.deepEqual(commandIn('/remember Use tabs'), { name: 'remember', text: 'Use tabs' });
  assert.deepEqual(commandIn(' /Remember\n- Use tabs\n- Use npm\n'), { name: 'remember', text: '- Use tabs\n- Use npm' });
  assert.deepEqual(commandIn('/remember '), { name: 'remember', text: '' });
  for (const text of ['/remembering x', '/remember-this x', '/remember/x', 'please /remember x']) assert.equal(commandIn(text), undefined, text);
  assert.equal(reservedName('remember'), 'command', 'no skill can take its name');
  // the menu puts it into the field, for the note
  assert.deepEqual(slashRows('/rem', skills).map((r) => [r.label, r.act, r.text]), [['/remember', 'insert', '/remember ']]);
});

test('a call is a name right behind the "/" at the start, up to a space or the end', () => {
  assert.deepEqual(callIn('/windows-service-check why did the spooler stop?'), { name: 'windows-service-check', rest: 'why did the spooler stop?' });
  assert.deepEqual(callIn('/windows-service-check'), { name: 'windows-service-check', rest: '' });
  assert.deepEqual(callIn('/git-review\nonly src/\n\nand test/'), { name: 'git-review', rest: 'only src/\n\nand test/' });
  // an exact name: no path, no other case, and not somewhere in the text
  for (const text of ['/usr/bin is full', '/git-review/x', '/git-review.', '/Git-Review x', 'use /git-review', '/ git-review', '//git-review', '/']) assert.equal(callIn(text), undefined, text);
});

test('a mode is chosen by its name, and the text behind it goes along', () => {
  assert.deepEqual(modeIn('/plan add a login'), { mode: 'plan', rest: 'add a login' });
  assert.deepEqual(modeIn(' /Diag\nwhy is the\n\ndisk full? '), { mode: 'diag', rest: 'why is the\n\ndisk full?' });
  assert.deepEqual(modeIn('/build '), { mode: 'build', rest: '' });
  for (const text of ['/planning x', '/plan/x', '/plan-b x', 'please /plan x', '/', '/compact', '/toString']) assert.equal(modeIn(text), undefined, text);
  // the name alone needs no model, so it is a command; with a text it is a message
  assert.deepEqual(['/ask', '/plan', '/build', '/diag'].map((t) => commandIn(t)), ['ask', 'plan', 'build', 'diag'].map((mode) => ({ name: 'mode', mode })));
  assert.equal(commandIn('/ask why?'), undefined);
  assert.deepEqual(['ask', 'plan', 'build', 'diag', 'planner'].map(reservedName), ['mode', 'mode', 'mode', 'mode', undefined], 'no skill can take the name of a mode');
});

test('"/" opens three groups: the modes, the commands and every skill', () => {
  const rows = slashRows('/', skills);
  assert.deepEqual(rows.map((r) => [r.group, r.label]), [
    ['Modes', '/ask'],
    ['Modes', '/plan'],
    ['Modes', '/build'],
    ['Modes', '/diag'],
    ['Commands', '/brains'],
    ['Commands', '/compact'],
    ['Commands', '/handoff'],
    ['Commands', '/learn'],
    ['Commands', '/new'],
    ['Commands', '/remember'],
    ['Commands', '/skills'],
    ['Commands', '/undo'],
    ...NAMES.map((name) => ['Skills', `/${name}`]),
  ]);
  assert.equal(rows.at(-1)?.hint, 'What windows-service-check does.');
  // a mode and a command run at once; Tab leaves room for a text behind a mode
  assert.deepEqual([rows[1].act, rows[1].text], ['run', '/plan ']);
  assert.deepEqual([rows[4].act, rows[4].text], ['run', '/brains']);
  // a skill goes into the field and waits for the request
  assert.deepEqual([rows.at(-1)?.act, rows.at(-1)?.text], ['insert', '/windows-service-check ']);
});

test('typing filters every group: a skill also by a later word of its name', () => {
  assert.deepEqual(labels('/win'), ['/win-updates', '/windows-service-check']);
  assert.deepEqual(labels('/windows-s'), ['/windows-service-check']);
  assert.deepEqual(labels('/WINDOWS-SERVICE-CHECK'), ['/windows-service-check']);
  assert.deepEqual(labels('/check'), ['/disk-check', '/windows-service-check']);
  assert.deepEqual(labels('/c'), ['/compact', '/disk-check', '/windows-service-check']);
  assert.deepEqual(labels('/un'), ['/undo']);
  assert.deepEqual(labels('/d'), ['/diag', '/disk-check']);
  assert.deepEqual(labels('/plan add'), [], 'behind the name comes the text');
  assert.deepEqual(labels('/off'), [], 'a command only from its start: Enter would run it');
  for (const text of ['/nothing-like-it', '/usr/bin', '/win now', '/win ', ' /', 'a /', '']) assert.deepEqual(labels(text), [], text);
});

test('no row switches skills on or off', () => {
  assert.deepEqual(labels('/sk'), ['/skills']);
  assert.deepEqual(labels('/skills '), []);
});

test('the row typed in full is selected, else the one before, else the first', () => {
  const at = (field: string, before?: string): string => {
    const rows = slashRows(field, skills);
    return rows[rowToSelect(rows, field, before)].label;
  };
  assert.equal(at('/'), '/ask');
  assert.equal(at('/', '/new'), '/new');
  assert.equal(at('/skills', '/new'), '/skills', 'Enter runs what was typed');
  assert.equal(at('/win', '/new'), '/win-updates');
});

// ---------- "@" in front of the name of a second brain ----------

test('an "@" in front of a word names it, wherever it stands in the message', () => {
  const texts: Record<string, string[]> = {
    '@homelab how do I restart the proxy?': ['homelab'],
    'How do I restart the proxy, @HomeLab?': ['homelab'],
    'the proxy (see @homelab) is down': ['homelab'],
    '/plan\n@homelab: a new proxy': ['homelab'],
    "@homelab's proxy, and @garden.": ['homelab', 'garden'],
    '@homelab,@garden or @homelab': ['homelab', 'garden'],
    '@Küche-2 und @büro_neu…': ['küche-2', 'büro_neu'],
    'The 19" rack in @homelab has no 24" screen': ['homelab'],
    'The 19“ rack in @homelab is “full”': ['homelab'],
    '```\nan @example\n```\n`@code` and then @homelab': ['homelab'],
    '**@homelab** or [@garden]': ['homelab', 'garden'],
    // the whole word counts, never a part of it
    '@home-lab @homelab2 @lab': ['home-lab', 'homelab2', 'lab'],
  };
  for (const [text, names] of Object.entries(texts)) assert.deepEqual([...namesIn(text)], names, text);
});

test('packages, addresses, code and quotes name nothing', () => {
  const texts = [
    'npm i -D @types/node', '@homelab/ui', '@homelab\\ui', 'ann@homelab', 'ann@homelab.example.com', 'git@homelab:web/app.git', '@homelab@example.com', '@homelab.local', '@homelab:8080',
    '@homelab({ selector: "x" })', '@@homelab', 'https://example.com/@homelab', '@', '@ homelab', 'homelab',
    '`@homelab`', '`ask @homelab`', '```ts\n@homelab\nclass A {}\n```', '```\n@homelab without an end', '~~~\n@homelab\n~~~', '~~~\n``` @homelab\n~~~', '> @homelab wrote', '  > on Monday @homelab wrote',
    '"@homelab is down", he said', 'He said "ask @homelab"', '“ask @homelab”', '„frag @homelab“', '„frag @homelab”', '«voir @homelab»', '»frag @homelab«',
  ];
  for (const text of texts) assert.deepEqual([...namesIn(text)], [], text);
});

test('a long row of signs that open a quote or code is read in no time', () => {
  for (const sign of ['"', '“', '„', '«', '»', '`', '```', '~~~', '> ', '@', '@a']) {
    const from = process.cpuUsage();
    namesIn(` ${sign}`.repeat(50_000));
    namesIn(`${sign}\n`.repeat(50_000));
    const ms = process.cpuUsage(from).user / 1000;
    assert.ok(ms < 1000, `${sign}: ${Math.round(ms)} ms`);
  }
});

const BRAINS: SkillEntry[] = [
  { name: 'homelab', description: 'My servers' },
  { name: 'Garden', description: 'What grows' },
  { name: 'home', description: 'Off · The flat' },
  { name: 'büro-lab', description: 'Off' },
];
/** The rows for a field with the cursor at "|". */
const at = (field: string, brains = BRAINS) => atRows(field.replace('|', ''), field.indexOf('|'), brains);

test('"@" offers the brains whose name fits, by its start or a later word', () => {
  assert.deepEqual(at('@|').map((r) => [r.group, r.label, r.hint, r.act]), [
    ['Second brains', '@homelab', 'My servers', 'insert'],
    ['Second brains', '@Garden', 'What grows', 'insert'],
    ['Second brains', '@home', 'Off · The flat', 'insert'],
    ['Second brains', '@büro-lab', 'Off', 'insert'],
  ]);
  const labels = (field: string): string[] => at(field).map((r) => r.label);
  assert.deepEqual(['ask @HOM|', '(@g|', '@BÜ|', '@lab|', '@x|'].map(labels), [['@homelab', '@home'], ['@Garden'], ['@büro-lab'], ['@büro-lab'], []]);
  // without the cursor behind such a word, in other text and in code there is no menu, and none without a brain
  for (const field of ['|@ho', '@ho |', '@ho x|', 'ann@ho|', '@@ho|', '@ho|/ui', '@ho|.example.com', '`@ho|`', '```\n@ho|', '> @ho|', '"@ho|"', 'ho|', '/|']) assert.deepEqual(labels(field), [], field);
  assert.deepEqual(at('@|', []), []);
});

test('a chosen brain takes the place of the word, and the user goes on behind it', () => {
  const chosen = (field: string): string => {
    const { text, cursor = -1 } = at(field)[0];
    return `${text.slice(0, cursor)}|${text.slice(cursor)}`;
  };
  assert.equal(chosen('@g|'), '@Garden |');
  assert.equal(chosen('When do I water? @g|'), 'When do I water? @Garden |');
  assert.equal(chosen('in @g| the tomatoes'), 'in @Garden |the tomatoes');
  assert.equal(chosen('in @g|ard the tomatoes'), 'in @Garden |the tomatoes');
  assert.equal(chosen('(@g|)'), '(@Garden|)');
  assert.equal(chosen('@g|\nThe tomatoes'), '@Garden |\nThe tomatoes');
});

test('once the only brain that fits is there in full, the menu is gone, so Enter sends the message', () => {
  assert.deepEqual(['@garden|', '@homelab|', '@GAR|den'].map((f) => at(f)), [[], [], []]);
  // another one starts with that name: then the one typed in full is selected, whatever was selected before
  const rows = at('ask @home|');
  assert.deepEqual(rows.map((r) => r.label), ['@homelab', '@home']);
  assert.equal(rowToSelect(rows, 'ask @home', '@homelab'), 1);
  assert.equal(rowToSelect(rows, 'ask @hom', '@home'), 1);
  assert.equal(rowToSelect(rows, 'ask @hom'), 0);
});
