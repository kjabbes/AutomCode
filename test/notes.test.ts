import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { comparison, flaggedIn, FlaggedNote, missingPaths, notesFrom, notesIn, sameNote, wholeNote, withNote } from '../src/context/notes';
import type { NoteFlag } from '../src/shared/protocol';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

const FILE = `---
owner: team shop
---
# Shop

A small web shop
for one customer.

## Commands

- Build with \`npm run build\`
- Run the tests with \`npm test\`,
  and the slow ones with \`npm run e2e\`
1. Tag the release

\`\`\`sh
- not a note
# not a heading
\`\`\`

## Never do this
* Commit to main
* In vendor/:
  * change files
  * delete files

| Tool | Version |
|---|---|
| Node | 22 |

> quoted

<!--
- hidden
-->
Ask first:
- new dependencies

[docs]: https://example.com
`;
const whole = (text: string): string[] => notesIn(text).map(wholeNote);

test('the notes of a file are its list items and paragraphs, with the headings they stand below', () => {
  assert.deepEqual(whole(FILE), [
    'A small web shop for one customer.',
    'Commands: Build with `npm run build`',
    'Commands: Run the tests with `npm test`, and the slow ones with `npm run e2e`',
    'Commands: Tag the release',
    'Never do this: Commit to main',
    'Never do this: In vendor/: change files',
    'Never do this: In vendor/: delete files',
    'Never do this: Ask first: new dependencies',
  ]);
  const lines = FILE.split('\n');
  for (const n of notesIn(FILE)) assert.ok(lines[n.from].startsWith(n.lead) && lines[n.from].includes(n.text.slice(0, 10)), n.text);
  const tests = notesIn(FILE).find((n) => n.text.startsWith('Run the tests'));
  assert.deepEqual([tests?.to, tests?.lead], [(tests?.from ?? 0) + 2, '- '], 'a wrapped line belongs to its item');
});

test('underlined headings count, the title says nothing, and an empty file has no notes', () => {
  assert.deepEqual(whole('Notes\n=====\n\nRules\n-----\n- a\n\nb\n\n    code\n'), ['Rules: a', 'Rules: b']);
  assert.deepEqual(whole('# One\n- a\n# Two\n- b\n'), ['a', 'Two: b'], 'only the first is the title');
  assert.deepEqual(whole('- a\n\n  more about a\n- b\n'), ['b'], 'an item with several paragraphs is no single note');
  assert.deepEqual(whole('# Project notes\n\n## Remembered\n\n- a\n'), ['a'], 'neither does the section of /remember');
  for (const text of ['', '\n\n', '# Only a title\n', '```\n- open to the end\n']) assert.deepEqual(notesIn(text), [], JSON.stringify(text));
});

test('what is typed is one note, or a list of them', () => {
  assert.deepEqual(notesFrom('  Use tabs  '), ['Use tabs']);
  assert.deepEqual(notesFrom('Use tabs,\r\nnever   spaces'), ['Use tabs, never spaces']);
  assert.deepEqual(notesFrom('- Use tabs'), ['Use tabs']);
  assert.deepEqual(notesFrom('- Use tabs\n  in all files\n\n- Use npm\n-\n'), ['Use tabs in all files', 'Use npm']);
  assert.deepEqual(notesFrom('1. Use tabs\n2. Use npm'), ['Use tabs', 'Use npm']);
  assert.deepEqual(notesFrom('1. April is the deadline'), ['1. April is the deadline']);
  for (const text of ['', ' \n ']) assert.deepEqual(notesFrom(text), []);
});

test('the same words are the same note, whatever the case, the quotes and the full stop', () => {
  assert.ok(sameNote('Run `npm test`.', 'run npm test'));
  assert.ok(sameNote('**Use tabs**', 'Use  tabs'));
  assert.ok(!sameNote('Use tabs', 'Use tabs in Makefiles'));
  assert.ok(!sameNote('Port 8080', 'Port 8081'));
});

test('the question numbers the notes, and stops where the context ends', () => {
  const old = notesIn('- Use yarn\n- The API is in server/\n\n## Never\n- Commit to main\n');
  assert.deepEqual(comparison(old, 'Use npm', 1000), {
    text: 'Old notes:\n1. Use yarn\n2. The API is in server/\n3. Never: Commit to main\n\nNew note:\nUse npm',
    asked: 3,
  });
  assert.equal(comparison(old, 'Use npm', 50).asked, 2);
  assert.equal(comparison(old, 'Use npm', 5).asked, 0);
});

test('the answer flags a note when its line has the words of the note with this number', () => {
  const old = notesIn('- Use yarn\n- The API is in `server/`\n- Keep the same port = 80 everywhere\n\n## Never\n- Commit to main\n');
  const flags = (reply: string): string[] | undefined => flaggedIn(reply, old)?.map((f) => `${f.note.text} ${f.why}`);
  assert.deepEqual(flags('Topic: package manager\n1. Use yarn = REVERSED\n2. The API is in `server/` = OUTDATED'), ['Use yarn reversed', 'The API is in `server/` outdated']);
  assert.deepEqual(flags('- **2. the api is in server** = **same** (says so already)\n3. Keep the same port = 80 everywhere = OUTDATED\n4. Never: Commit to main = REVERSED'), ['The API is in `server/` same', 'Keep the same port = 80 everywhere outdated', 'Commit to main reversed']);
  assert.deepEqual(flags('1. Use yarn = FINE\n1. Use yarn = OUTDATED\n4. Commit to main = FINE'), [], 'the first word about a note counts');
  assert.deepEqual([flags('NONE'), flags('Topic: the canteen\n**NONE**')], [[], []]);
  // the number of one note with the words of another, or of an example, is a mix-up
  assert.deepEqual(flags('1. Use yarn = REVERSED\n4. The API is in server/ = OUTDATED'), ['Use yarn reversed']);
  for (const unclear of ['2. The robot arm is in hall 3 = OUTDATED', '9. Use yarn = OUTDATED', '1 REVERSED', '2. The API = OUTDATED', 'Topic: none of these', 'Note 1 says yarn, which looks outdated.']) {
    assert.equal(flags(unclear), undefined, unclear);
  }
  const started = Date.now();
  for (const sign of ['=', '= ', '\n', '1']) assert.equal(flags(`1. Use yarn ${sign.repeat(200_000)}`), undefined);
  assert.ok(Date.now() - started < 1000, `an answer without end took ${Date.now() - started} ms`);
});

/** The file after a note that replaces those with these words. */
function after_(text: string, fresh: string, replaced: Record<string, NoteFlag> = {}): string {
  const flagged = notesIn(text).flatMap((note): FlaggedNote[] => (replaced[note.text] ? [{ note, why: replaced[note.text] }] : []));
  assert.equal(flagged.length, Object.keys(replaced).length);
  return withNote(text, fresh, flagged);
}

test('a new note goes to the end of "Remembered", which is made when it is missing', () => {
  assert.equal(after_('', 'Use tabs'), '# Project notes\n\n## Remembered\n\n- Use tabs\n');
  assert.equal(after_('# Shop\n\n## Never do this\n- Commit to main', 'Use tabs'), '# Shop\n\n## Never do this\n- Commit to main\n\n## Remembered\n\n- Use tabs\n', 'not below the last heading');
  const file = '# Shop\n\n## Remembered\n\n* a\n  * b\n\n## Facts\n- c\n';
  assert.equal(after_(file, 'Use tabs'), '# Shop\n\n## Remembered\n\n* a\n  * b\n* Use tabs\n\n## Facts\n- c\n');
  assert.equal(after_('## Remembered\n\nSome text.\n', 'Use tabs'), '## Remembered\n\nSome text.\n\n- Use tabs\n');
  assert.equal(after_('## remembered\n\n```\n## Remembered\n```\n', 'a'), '## remembered\n\n```\n## Remembered\n```\n\n- a\n', 'a heading in code is none');
});

test('a corrected note is changed where it stands, and further ones go', () => {
  const file = '# Shop\n\n## Commands\n- Install with yarn,\n  not npm\n- Build with yarn\n\nUse yarn.\n\nDates are in UTC.\n';
  assert.equal(
    after_(file, 'Use npm', { 'Install with yarn, not npm': 'outdated', 'Build with yarn': 'outdated', 'Use yarn.': 'reversed' }),
    '# Shop\n\n## Commands\n- Use npm\n\nDates are in UTC.\n',
  );
  assert.equal(after_('1. a\n2. b\n   - c\n', 'new', { c: 'same' }), '1. a\n2. b\n   - new\n', 'with its own marker and indent');
  assert.equal(after_('Use yarn', 'Use npm', { 'Use yarn': 'reversed' }), 'Use npm');
});

test('the opposite of a note below a heading does not take its place, which could turn the meaning around', () => {
  const file = '# Shop\n\n## Never do this\n- Commit to main\n- Use any\n';
  assert.equal(after_(file, 'Small fixes go straight to main', { 'Commit to main': 'reversed' }), '# Shop\n\n## Never do this\n- Use any\n\n## Remembered\n\n- Small fixes go straight to main\n');
  assert.equal(after_('- Use tabs\n- Use npm\n', 'Use spaces', { 'Use tabs': 'reversed' }), '- Use spaces\n- Use npm\n', 'without a heading there is nothing to turn around');
});

test('every other line stays as it is', () => {
  const kept = (text: string): string[] => text.split('\n').filter((l) => l.trim() && !l.includes('new note'));
  const all = notesIn(FILE);
  for (const [i, note] of all.entries()) {
    const why = (['reversed', 'outdated', 'same'] as const)[i % 3];
    const gone = FILE.split('\n').slice(note.from, note.to);
    const out = withNote(FILE, 'new note', [{ note, why }]);
    const rest = kept(out).filter((l) => l !== '## Remembered');
    assert.deepEqual(rest, kept(FILE).filter((l) => !gone.includes(l)), note.text);
    assert.equal(out.split('new note').length, 2, note.text);
  }
});

test('notes that name a file or folder that is gone are found by plain code', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'automcode-notes-'));
  temps.push(root);
  await mkdir(path.join(root, 'src', 'parse'), { recursive: true });
  await mkdir(path.join(root, 'docs'));
  await writeFile(path.join(root, 'src', 'app.ts'), '');
  const missing = async (text: string): Promise<string[]> => (await missingPaths(notesIn(text), [path.join(root, 'docs'), root])).map((m) => m.path);
  assert.deepEqual(await missing('- Parsers live in src/old/\n- The entry is `src/app.ts`, the CLI src\\cli.ts.\n- Shared code: ./src/parse/ and [types](src/types.d.ts)\n'), ['src/old/', 'src/cli.ts', 'src/types.d.ts']);
  // no path of this project, or none for sure
  for (const text of ['and/or.md', 'see https://example.com/src/x.ts', 'src/app and src/test code', 'src/*.ts', 'src/<name>.ts', 'src/../x.ts', '/src/x.ts', 'server/', 'missing.ts', 'dist/app.js', 'src/dist/x.js', 'other/x.ts', 'v1/2.0']) {
    assert.deepEqual(await missing(`- ${text}\n`), [], text);
  }
  assert.deepEqual(await missing('- src/old/ is old\n- src/old/ is gone\n'), ['src/old/'], 'named once');
});
