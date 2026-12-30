import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { displayPath, expandFolder, Focus, isInside, pathProblem, placeOfWord, withoutHome } from '../src/context/paths';
import { isBinaryBuffer, renderTree, walk } from '../src/context/tree';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function tree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'automcode-ctx-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return root;
}

test('paths a model must never use are refused before any disk access', () => {
  const win = { windows: true };
  assert.match(pathProblem('\\\\?\\C:\\Windows', win) ?? '', /Device paths/);
  assert.match(pathProblem('//./PhysicalDrive0', win) ?? '', /Device paths/);
  assert.match(pathProblem('\\\\server\\share\\x', win) ?? '', /UNC/);
  assert.match(pathProblem('notes.txt:hidden', win) ?? '', /Alternate data streams/);
  assert.match(pathProblem('src/CON', win) ?? '', /reserved Windows name/);
  assert.match(pathProblem('nul.txt', win) ?? '', /reserved Windows name/);
  assert.match(pathProblem('com1 . ', win) ?? '', /reserved Windows name/);
  assert.match(pathProblem('', win) ?? '', /empty/);
  assert.match(pathProblem('a\0b', win) ?? '', /NUL/);
  for (const opts of [win, { windows: false }]) {
    assert.match(pathProblem('src/'.repeat(251), opts) ?? '', /longer than 1000 characters/);
    assert.equal(pathProblem('src/'.repeat(250), opts), undefined);
  }
  for (const ok of ['src/app.ts', 'C:\\proj\\a.ts', '..\\x.ts', 'console.ts', 'com10.txt']) assert.equal(pathProblem(ok, win), undefined, ok);
  assert.equal(pathProblem('notes.txt:hidden', { windows: false }), undefined);
  assert.equal(pathProblem('\\\\server\\share\\x', { windows: true, allowUnc: true }), undefined);
});

test('a name that ends in a dot or a space is refused on Windows, which would open another file', () => {
  const win = { windows: true };
  // Windows drops the end: "key.pem." opens key.pem, so a check of the name would miss it
  for (const bad of ['key.pem.', 'credentials.json ', 'src./app.ts', 'config\\.env. ', 'a/b../c']) assert.match(pathProblem(bad, win) ?? '', /ends in a dot or a space/, bad);
  for (const ok of ['.', '..', './src/a.ts', '../x.ts', '.env.example', 'src/.gitignore']) assert.equal(pathProblem(ok, win), undefined, ok);
  assert.equal(pathProblem('key.pem.', { windows: false }), undefined, 'other systems keep the dot');
});

test('isInside is exact about folder boundaries and case on Windows', { skip: process.platform !== 'win32' && 'Windows paths' }, () => {
  assert.equal(isInside('C:\\proj\\src\\a.ts', 'C:\\proj', true), true);
  assert.equal(isInside('c:\\PROJ\\src', 'C:\\proj', true), true);
  assert.equal(isInside('C:\\project2\\a.ts', 'C:\\proj', true), false, 'a common prefix is not a parent');
  assert.equal(isInside('C:\\proj\\..\\other\\a.ts', 'C:\\proj', true), false);
  assert.equal(isInside('C:\\proj', 'C:\\proj', true), true);
});

test('a folder from the settings is an absolute path or starts with ~', () => {
  assert.equal(expandFolder(''), undefined);
  assert.equal(expandFolder('   '), undefined);
  assert.equal(expandFolder('notes/ai'), undefined);
  assert.equal(expandFolder('~other/notes'), undefined);
  assert.equal(expandFolder('~'), path.resolve(os.homedir()));
  assert.equal(expandFolder('~/notes'), path.join(os.homedir(), 'notes'));
  const abs = path.resolve('/records');
  assert.equal(expandFolder(` ${abs} `), abs);
  // and back, for the model
  for (const folder of ['~', path.join('~', 'notes')]) assert.equal(withoutHome(expandFolder(folder)!), folder);
  assert.equal(withoutHome(abs), abs);
  assert.equal(withoutHome(`${os.homedir()}2`), `${os.homedir()}2`);
});

test('the place of a word in a command: outside Windows, a .. stays, because it goes up from where a link leads', () => {
  const base = path.resolve('/work');
  const word = 'docs/../a.md';
  assert.equal(placeOfWord(word, base, true), path.join(base, 'a.md'));
  for (const w of [word, `${base}/${word}`]) assert.equal(placeOfWord(w, base, false), `${base}/${word}`);
  for (const windows of [true, false]) assert.equal(path.resolve(placeOfWord('~/a.md', base, windows)), path.join(os.homedir(), 'a.md'));
});

test('the focus follows real paths, so .. cannot escape it', async () => {
  const root = await tree({ 'src/a.ts': 'a', 'secret.txt': 's' });
  const focus = await Focus.create([path.join(root, 'src')]);
  assert.equal(await focus.contains(path.join(root, 'src', 'a.ts')), true);
  assert.equal(await focus.contains(path.join(root, 'src', 'new', 'file.ts')), true, 'files that do not exist yet');
  assert.equal(await focus.contains(path.join(root, 'src', '..', 'secret.txt')), false);
  assert.equal(focus.containsLexically(path.join(root, 'src', 'a.ts')), true);
});

test('displayPath is relative with forward slashes, absolute outside the base', () => {
  const base = path.resolve('/proj');
  assert.equal(displayPath(path.join(base, 'src', 'a.ts'), base), 'src/a.ts');
  assert.equal(displayPath(base, base), '.');
  const outside = path.resolve('/elsewhere/x.ts');
  assert.equal(displayPath(outside, base), outside);
});

test('the walk honours .gitignore, files.exclude and the always-skipped folders', async () => {
  const root = await tree({
    '.gitignore': 'secret/\n*.log\n',
    'src/app.ts': '',
    'src/.gitignore': 'generated.ts\n',
    'src/generated.ts': '',
    'src/lib/util.ts': '',
    'secret/key.txt': '',
    'debug.log': '',
    'node_modules/pkg/index.js': '',
    'dist/out.js': '',
    'vendor/jquery.min.js': '',
    'tmp/scratch.txt': '',
    'README.md': '',
  });
  const result = await walk(root, { maxDepth: 5, maxEntries: 100, excludes: ['**/tmp'] });
  assert.deepEqual(
    result.entries.map((e) => e.rel),
    ['src', 'vendor', '.gitignore', 'README.md', 'src/lib', 'src/.gitignore', 'src/app.ts', 'src/lib/util.ts'],
  );
});

test('only folders are skipped by name: a file called build or bin is listed', async () => {
  const root = await tree({ build: '#!/bin/sh', 'tools/bin': '', 'out/x.js': '', 'lib/a.min.js': '', '.git': 'gitdir: ../.git/worktrees/x' });
  const result = await walk(root, { maxDepth: 3, maxEntries: 100 });
  assert.deepEqual(
    result.entries.map((e) => e.rel),
    ['lib', 'tools', 'build', 'tools/bin'],
  );
});

test('a folder that .gitignore or files.exclude hides can still be listed when it is asked for', async () => {
  const root = await tree({ '.gitignore': 'generated/\n*.log\n', 'generated/api/client.ts': '', 'generated/.gitignore': 'tmp/\n', 'generated/tmp/x.ts': '', 'dist/app.js': '', 'dist/node_modules/x.js': '' });
  const list = async (rel: string): Promise<string[]> => (await walk(path.join(root, rel), { maxDepth: 5, maxEntries: 100, ignoreBase: root, excludes: ['**/dist'] })).entries.map((e) => e.rel);
  assert.deepEqual(await list('.'), ['.gitignore'], 'hidden in the walk of the project');
  assert.deepEqual(await list('generated'), ['api', '.gitignore', 'api/client.ts'], 'its own .gitignore still counts');
  assert.deepEqual(await list('generated/api'), ['client.ts']);
  assert.deepEqual(await list('dist'), ['app.js']);
});

test('a nested .gitignore can bring back what the one above it ignores, as in git', async () => {
  const root = await tree({ '.gitignore': '*.log\n', 'a.log': '', 'keep/.gitignore': '!important.log\n', 'keep/important.log': '', 'keep/other.log': '' });
  const result = await walk(root, { maxDepth: 3, maxEntries: 100 });
  assert.deepEqual(
    result.entries.map((e) => e.rel),
    ['keep', '.gitignore', 'keep/.gitignore', 'keep/important.log'],
  );
});

test('what Git ignores is named below the tree, without build folders and what .automcodeignore hides', async () => {
  const root = await tree({
    '.gitignore': '*.local.json\nnotes/\nnode_modules/\nprivate/\n',
    '.automcodeignore': 'private/\nold.local.json\n',
    'config/default.json': '', 'config/kitchen.local.json': '', 'old.local.json': '', 'notes/ideas.md': '', 'private/x.txt': '', 'node_modules/a/index.js': '', 'tmp/x.txt': '',
  });
  const result = await walk(root, { maxDepth: 3, maxEntries: 100, excludes: ['**/tmp'] });
  assert.deepEqual(result.ignored, [{ rel: 'notes', dir: true }, { rel: 'config/kitchen.local.json', dir: false }]);
  assert.match(renderTree(result, './'), /\n {2}\.gitignore\n {2}\(also there, but ignored by Git: notes\/, config\/kitchen\.local\.json\)$/);

  // also when a .gitignore nearer to it ignores the same. And what a nearer one ignores, no "!name" further up brings back
  const nested = await tree({ '.gitignore': '!local.json\n', '.automcodeignore': 'customers/\n*.draft\n', 'app/.gitignore': 'customers/\nold.draft\nlocal.json\n!new.draft\n', 'app/customers/a.txt': '', 'app/old.draft': '', 'app/new.draft': '', 'app/local.json': '' });
  const inApp = await walk(nested, { maxDepth: 3, maxEntries: 100 });
  assert.deepEqual([inApp.ignored.map((e) => e.rel), inApp.entries.map((e) => e.rel).filter((rel) => /draft/.test(rel))], [['app/local.json'], ['app/new.draft']]);

  const logs = await tree({ '.gitignore': '*.log', ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${String(i).padStart(2, '0')}.log`, ''])) });
  assert.match(renderTree(await walk(logs, { maxDepth: 2, maxEntries: 100 })), /\(also there, but ignored by Git: 00\.log, .+, 19\.log and 5 more\)$/);
});

test('a capped walk says how much more there is, and renders as a tree', async () => {
  const files: Record<string, string> = { 'src/deep/er/file.ts': '' };
  for (let i = 0; i < 12; i++) files[`f${String(i).padStart(2, '0')}.txt`] = '';
  const root = await tree(files);
  const capped = await walk(root, { maxDepth: 2, maxEntries: 5 });
  assert.deepEqual(
    capped.entries.map((e) => e.rel),
    ['src', 'f00.txt', 'f01.txt', 'f02.txt', 'f03.txt'],
    'breadth first: the top level comes before anything deeper',
  );
  assert.equal(capped.more, 9);
  assert.match(renderTree(capped, './'), /… 9 more entries$/);

  const shallow = renderTree(await walk(root, { maxDepth: 2, maxEntries: 100 }), './');
  assert.equal(shallow.split('\n')[0], './');
  assert.match(shallow, /^ {2}src\/$/m);
  assert.match(shallow, /^ {4}deep\/ …$/m, 'folders cut at maxDepth are marked');
});

test('a folder with thousands of files stops the walk early instead of counting them all', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 120; i++) files[`big/f${String(i).padStart(3, '0')}.txt`] = '';
  const root = await tree(files);
  const result = await walk(root, { maxDepth: 3, maxEntries: 10, maxMore: 25 });
  assert.equal(result.entries.length, 10);
  assert.equal(result.more, 26, 'counting stops one past the limit');
  assert.equal(result.capped, true);
  assert.match(renderTree(result, './'), /… over 25 more entries$/);

  const exact = await walk(root, { maxDepth: 3, maxEntries: 100 });
  assert.equal(exact.more, 21);
  assert.equal(exact.capped, undefined);
});

test('the walk never follows a link or junction out of the folder', async (t) => {
  const root = await tree({ 'inside/a.ts': '' });
  const outside = await tree({ 'secret.txt': '' });
  try {
    // a junction needs no rights on Windows; elsewhere a folder symlink
    await symlink(outside, path.join(root, 'inside', 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    t.skip('this system refuses links');
    return;
  }
  const result = await walk(root, { maxDepth: 5, maxEntries: 100 });
  assert.deepEqual(
    result.entries.map((e) => e.rel),
    ['inside', 'inside/a.ts'],
  );
});

test('binary content is recognized by a NUL byte', () => {
  assert.equal(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), true);
  assert.equal(isBinaryBuffer(Buffer.from('plain text, äöü', 'utf8')), false);
});
