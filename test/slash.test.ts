import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SkillEntry } from '../src/shared/protocol';
import { callIn, commandIn, isCommandName, modeIn, rowToSelect, slashRows } from '../src/shared/slash';

const NAMES = ['disk-check', 'git-review', 'win-updates', 'windows-service-check'];
const skills: SkillEntry[] = NAMES.map((name) => ({ name, description: `What ${name} does.` }));
const labels = (field: string): string[] => slashRows(field, skills).map((r) => r.label);

test('a command is the whole message', () => {
  assert.deepEqual(commandIn('/compact'), { name: 'compact' });
  assert.deepEqual(commandIn('  /NEW \n'), { name: 'new' });
  assert.deepEqual(commandIn('/skills'), { name: 'skills' });
  for (const text of ['/compact now', '/undo on', '/skills on', '/skills off', '/skill', '/compact-more', '/windows-service-check', '/usr/bin', 'please /compact', 'compact', '/', '']) {
    assert.equal(commandIn(text), undefined, text);
  }
  assert.deepEqual(['skills', 'undo', 'skill', 'git-review'].map(isCommandName), [true, true, false, false]);
});

test('/remember is the one command with a text behind it', () => {
  assert.deepEqual(commandIn('/remember Use tabs'), { name: 'remember', note: 'Use tabs' });
  assert.deepEqual(commandIn(' /Remember\n- Use tabs\n- Use npm\n'), { name: 'remember', note: '- Use tabs\n- Use npm' });
  assert.deepEqual(commandIn('/remember '), { name: 'remember', note: '' });
  for (const text of ['/remembering x', '/remember-this x', '/remember/x', 'please /remember x']) assert.equal(commandIn(text), undefined, text);
  assert.ok(isCommandName('remember'), 'no skill can take its name');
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
  assert.deepEqual(['ask', 'plan', 'build', 'diag', 'planner'].map(isCommandName), [true, true, true, true, false], 'no skill can take the name of a mode');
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
