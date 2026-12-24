import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callIn, commandIn, isCommandName, rowToSelect, slashRows } from '../src/shared/slash';
import type { SkillsInfo } from '../src/ui/protocol';

const NAMES = ['disk-check', 'git-review', 'win-updates', 'windows-service-check'];
const skills = (over: Partial<SkillsInfo> = {}): SkillsInfo => ({ on: false, folder: 'read', list: NAMES.map((name) => ({ name, description: `What ${name} does.` })), ...over });
const labels = (field: string, info = skills()): string[] => slashRows(field, info).map((r) => r.label);

test('a command is the whole message; only /skills takes a word, on or off', () => {
  assert.deepEqual(commandIn('/compact'), { name: 'compact' });
  assert.deepEqual(commandIn('  /NEW \n'), { name: 'new' });
  assert.deepEqual(commandIn('/skills'), { name: 'skills' });
  assert.deepEqual(commandIn('/skills on'), { name: 'skills', set: 'on' });
  assert.deepEqual(commandIn('/Skills   OFF'), { name: 'skills', set: 'off' });
  for (const text of ['/compact now', '/undo on', '/skills maybe', '/skills on please', '/skill', '/compact-more', '/windows-service-check', '/usr/bin', 'please /compact', 'compact', '/', '']) {
    assert.equal(commandIn(text), undefined, text);
  }
  assert.deepEqual(['skills', 'undo', 'skill', 'git-review'].map(isCommandName), [true, true, false, false]);
});

test('a call is a name right behind the "/" at the start, up to a space or the end', () => {
  assert.deepEqual(callIn('/windows-service-check why did the spooler stop?'), { name: 'windows-service-check', rest: 'why did the spooler stop?' });
  assert.deepEqual(callIn('/windows-service-check'), { name: 'windows-service-check', rest: '' });
  assert.deepEqual(callIn('/git-review\nonly src/\n\nand test/'), { name: 'git-review', rest: 'only src/\n\nand test/' });
  // an exact name: no path, no other case, and not somewhere in the text
  for (const text of ['/usr/bin is full', '/git-review/x', '/git-review.', '/Git-Review x', 'use /git-review', '/ git-review', '//git-review', '/']) assert.equal(callIn(text), undefined, text);
});

test('"/" opens two groups: the commands, then the on and off row and every skill', () => {
  const rows = slashRows('/', skills());
  assert.deepEqual(rows.map((r) => [r.group, r.label]), [
    ['Commands', '/compact'],
    ['Commands', '/handoff'],
    ['Commands', '/new'],
    ['Commands', '/undo'],
    ['Skills', '/skills on'],
    ...NAMES.map((name) => ['Skills', `/${name}`]),
  ]);
  assert.equal(rows.at(-1)?.hint, 'What windows-service-check does.');
  // a command runs at once; a skill goes into the field and waits for the request
  assert.deepEqual([rows[0].act, rows[0].text], ['run', '/compact']);
  assert.deepEqual([rows.at(-1)?.act, rows.at(-1)?.text], ['insert', '/windows-service-check ']);
});

test('typing filters both groups: a skill also by a later word of its name', () => {
  assert.deepEqual(labels('/win'), ['/win-updates', '/windows-service-check']);
  assert.deepEqual(labels('/windows-s'), ['/windows-service-check']);
  assert.deepEqual(labels('/WINDOWS-SERVICE-CHECK'), ['/windows-service-check']);
  assert.deepEqual(labels('/check'), ['/disk-check', '/windows-service-check']);
  assert.deepEqual(labels('/c'), ['/compact', '/disk-check', '/windows-service-check']);
  assert.deepEqual(labels('/un'), ['/undo']);
  assert.deepEqual(labels('/off'), [], 'a command only from its start: Enter would run it');
  for (const text of ['/nothing-like-it', '/usr/bin', '/win now', '/win ', ' /', 'a /', '']) assert.deepEqual(labels(text), [], text);
});

test('the row for automatic skills shows the state and offers the other one', () => {
  const row = (on: boolean, field = '/') => slashRows(field, skills({ on })).find((r) => r.label.startsWith('/skills '));
  assert.deepEqual([row(false)?.label, row(false)?.hint, row(false)?.act], ['/skills on', 'Automatic skills are off. Let the AI pick skills for each message', 'run']);
  assert.deepEqual([row(true)?.label, row(true)?.hint], ['/skills off', 'Automatic skills are on. Stop the AI from picking skills by itself']);
  assert.deepEqual(labels('/sk'), ['/skills on', '/skills'], 'typing it lists the overview too');
  assert.deepEqual(labels('/skills '), ['/skills on']);
  assert.deepEqual(labels('/skills  o'), ['/skills on']);
  assert.deepEqual(labels('/skills on', skills({ on: true })), [], 'typed in full it still works, without a row');
});

test('without a folder the skills group is one row that asks for one', () => {
  const none = skills({ folder: 'unset', list: [] });
  assert.deepEqual(labels('/', none).slice(4), ['Choose a skills folder…']);
  assert.equal(slashRows('/', none).at(-1)?.act, 'folder');
  assert.deepEqual(labels('/skills', none), ['Choose a skills folder…', '/skills']);
  assert.deepEqual(labels('/skills on', none), [], 'Enter sends it, and the chat asks for the folder');
  assert.deepEqual(labels('/win', none), []);
  // a folder that is gone or empty: the row to turn automatic skills on says what is wrong
  for (const folder of ['missing', 'unreadable', 'read'] as const) assert.deepEqual(labels('/', skills({ folder, list: [] })).slice(4), ['/skills on'], folder);
});

test('the row typed in full is selected, else the one before, else the first', () => {
  const at = (field: string, before?: string): string => {
    const rows = slashRows(field, skills());
    return rows[rowToSelect(rows, field, before)].label;
  };
  assert.equal(at('/'), '/compact');
  assert.equal(at('/', '/new'), '/new');
  assert.equal(at('/skill', '/skills on'), '/skills on');
  assert.equal(at('/skills', '/skills on'), '/skills', 'Enter runs what was typed');
  assert.equal(at('/win', '/new'), '/win-updates');
});
