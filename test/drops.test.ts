import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pinLabel } from '../src/context/paths';
import { isResourceDrag, MAX_DROPPED, parseUriList, readDrop } from '../src/shared/dropData';
import { MAX_FILE_BYTES } from '../src/shared/protocol';
import { asDroppedItems, asFiles, asPicture, byWorkspace, localPaths } from '../src/ui/drops';

const temps: string[] = [];
after(() => Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))));

/** A drag as the webview sees it: its types and a getData that answers for them. */
function drag(data: Record<string, string>): [string[], (type: string) => string] {
  return [Object.keys(data), (type) => data[type] ?? ''];
}

// ---------- reading the drop (webview) ----------

test('drags of files and folders from VS Code are recognized, text and system files are not', () => {
  assert.ok(isResourceDrag(['text/plain', 'application/vnd.code.uri-list']));
  assert.ok(isResourceDrag(['Text/Uri-List']));
  assert.ok(isResourceDrag(['resourceurls']));
  assert.ok(isResourceDrag(['codefiles']));
  assert.ok(!isResourceDrag(['text/plain']));
  assert.ok(!isResourceDrag(['text/plain', 'text/html']));
  // the operating system's files: VS Code opens those itself
  assert.ok(!isResourceDrag(['Files']));
  assert.ok(!isResourceDrag([]));
});

test('a uri-list has one URI per line; blank lines and # comments are skipped', () => {
  assert.deepEqual(parseUriList('# from VS Code\r\nfile:///c%3A/a.ts\r\n\r\n  file:///c%3A/b  \n'), ['file:///c%3A/a.ts', 'file:///c%3A/b']);
  assert.deepEqual(parseUriList(''), []);
});

test("VS Code's own list wins: it has every item, folders included", () => {
  const [types, get] = drag({
    'text/plain': 'c:\\work\\src\r\nc:\\work\\a.ts',
    'text/uri-list': 'file:///c%3A/work/src',
    resourceurls: '["file:///c%3A/work/a.ts"]',
    'application/vnd.code.uri-list': 'file:///c%3A/work/src\r\nfile:///c%3A/work/a.ts',
  });
  assert.deepEqual(readDrop(types, get), { uris: ['file:///c%3A/work/src', 'file:///c%3A/work/a.ts'], paths: [] });
});

test('without that list: resourceurls, then text/uri-list, then codefiles as paths', () => {
  assert.deepEqual(readDrop(...drag({ resourceurls: '["file:///c%3A/a.ts","file:///c%3A/b.ts"]', 'text/uri-list': 'file:///c%3A/a.ts' })).uris, ['file:///c%3A/a.ts', 'file:///c%3A/b.ts']);
  // a broken JSON list falls through to the next source
  assert.deepEqual(readDrop(...drag({ resourceurls: '[oops', 'text/uri-list': 'file:///c%3A/a.ts' })).uris, ['file:///c%3A/a.ts']);
  assert.deepEqual(readDrop(...drag({ codefiles: '["c:\\\\work\\\\a.ts", 7, ""]' })), { uris: [], paths: ['c:\\work\\a.ts'] });
});

test('a text drag yields nothing, even though text/plain may look like paths', () => {
  assert.deepEqual(readDrop(...drag({ 'text/plain': 'c:\\work\\secret.txt' })), { uris: [], paths: [] });
});

test('dropped URIs are unique and capped', () => {
  const many = Array.from({ length: MAX_DROPPED + 50 }, (_, i) => `file:///c%3A/f${i}.ts`);
  const got = readDrop(...drag({ 'application/vnd.code.uri-list': [...many, many[0]].join('\r\n') }));
  assert.equal(got.uris.length, MAX_DROPPED);
  assert.equal(new Set(got.uris).size, MAX_DROPPED);
});

// ---------- checking it (extension host) ----------

test('Windows: file URIs become paths; other schemes, network, device and stream paths are refused', () => {
  const got = localPaths(
    {
      uris: [
        'file:///c%3A/work/src',
        'file:///C:/work/a.ts',
        'file:///c%3A/Work/A.ts', // the same file
        'untitled:Untitled-1',
        'vscode-remote://ssh-remote+box/home/me/a.ts',
        'file://server/share/a.ts',
        'file:///c%3A/work/a.ts%3Asecret',
        'file:///c%3A/work/con.txt',
        'not a uri',
      ],
      paths: ['C:\\work\\b.ts', 'relative\\c.ts', '\\\\?\\C:\\work\\d.ts'],
    },
    { windows: true },
  );
  assert.deepEqual(got.paths, ['c:\\work\\src', 'C:\\work\\a.ts', 'C:\\work\\b.ts']);
  assert.equal(got.refused, 8);
});

test('POSIX: paths are case-sensitive and a file URI with a host is refused', () => {
  const got = localPaths({ uris: ['file:///home/me/A.ts', 'file:///home/me/a.ts', 'file://server/share/x', 'file:///home/me/dir/../b.ts'], paths: [] }, { windows: false });
  assert.deepEqual(got.paths, ['/home/me/A.ts', '/home/me/a.ts', '/home/me/b.ts']);
  assert.equal(got.refused, 1);
});

test('at most MAX_DROPPED entries are looked at', () => {
  const uris = Array.from({ length: MAX_DROPPED + 20 }, (_, i) => `file:///c%3A/f${i}.ts`);
  const got = localPaths({ uris, paths: ['C:\\extra.ts'] }, { windows: true });
  assert.equal(got.paths.length, MAX_DROPPED);
  assert.ok(!got.paths.includes('C:\\extra.ts'));
});

test('only paths inside a workspace folder count as inside, links and junctions resolved', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'automcode-drops-'));
  temps.push(base);
  const project = path.join(base, 'project');
  const outside = path.join(base, 'outside');
  await mkdir(path.join(project, 'src'), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(project, 'src', 'a.ts'), 'a');
  await writeFile(path.join(outside, 'b.ts'), 'b');
  // a junction needs no admin rights on Windows; elsewhere it is a plain directory link
  await symlink(outside, path.join(project, 'link'), 'junction');

  const inProject = [project, path.join(project, 'src'), path.join(project, 'src', 'a.ts')];
  const notInProject = [path.join(outside, 'b.ts'), path.join(project, 'link', 'b.ts'), path.join(base, 'project-other')];
  assert.deepEqual(await byWorkspace([...inProject, ...notInProject], [project]), { inside: inProject, outside: notInProject });
  // without a workspace folder nothing is inside
  assert.deepEqual(await byWorkspace(inProject, []), { inside: [], outside: inProject });
});

test("the webview's drop message is checked before anything reads it", () => {
  assert.deepEqual(asDroppedItems(['file:///c%3A/a.ts'], undefined), { uris: ['file:///c%3A/a.ts'], paths: [] });
  assert.equal(asDroppedItems('file:///c%3A/a.ts', []), undefined);
  assert.equal(asDroppedItems([1], []), undefined);
  assert.equal(asDroppedItems([], [null]), undefined);
  assert.equal(asDroppedItems(undefined, []), undefined);
  const many = Array.from({ length: 150 }, (_, i) => `x${i}`);
  const capped = asDroppedItems(many, many);
  assert.equal(capped?.uris.length, 150);
  assert.equal(capped?.paths.length, MAX_DROPPED - 150);
});

// ---------- the Focus view's labels ----------

test("the files and pictures in the webview's messages are checked before anything reads them", () => {
  const data = new Uint8Array([1, 2, 3]);
  // VS Code hands over typed arrays. A view into a larger buffer brings only its part
  const part = new Uint8Array(new Uint8Array([0, 0, 1, 2, 3, 0]).buffer, 2, 3);
  for (const bytes of [data, part, data.buffer]) assert.deepEqual(asFiles([{ name: 'a.txt', size: 99, data: bytes }]), [{ name: 'a.txt', size: 3, data: Buffer.from([1, 2, 3]) }]);
  assert.deepEqual(asFiles([{ name: 'big.iso', size: 5e9 }, { name: 'odd', size: 'x', data: [1, 2] }, { name: 7 }, null, 'x']), [
    { name: 'big.iso', size: 5e9, data: undefined },
    { name: 'odd', size: 0, data: undefined },
  ]);
  const large = { name: 'large', size: 1, data: new Uint8Array(MAX_FILE_BYTES + 1) };
  assert.deepEqual(asFiles([large]), [{ name: 'large', size: MAX_FILE_BYTES + 1, data: undefined }]);
  for (const bad of [undefined, null, 'x', {}, { length: 2 }]) assert.deepEqual(asFiles(bad), []);
  assert.equal(asFiles(Array.from({ length: 500 }, () => ({ name: 'a', size: 1 }))).length, MAX_DROPPED);

  const picture = { mime: 'image/jpeg', data, width: 800, height: 450 };
  assert.deepEqual(asPicture(picture), { mime: 'image/jpeg', data: 'AQID', tokens: 460 });
  for (const bad of [{ mime: 'image/svg+xml' }, { data: 'AQID' }, { data: new Uint8Array() }, { width: 0 }, { height: 1.5 }, { width: '800' }]) assert.equal(asPicture({ ...picture, ...bad }), undefined, JSON.stringify(bad));
  for (const bad of [undefined, null, 'x', []]) assert.equal(asPicture(bad), undefined);
});

test('Focus view labels: relative paths, folder names for workspace folders, full paths outside', () => {
  const app = path.resolve('/work/app');
  const web = path.resolve('/work/web');
  assert.equal(pinLabel(app, 'folder', [app]), 'app/');
  assert.equal(pinLabel(path.join(app, 'src'), 'folder', [app]), 'src/');
  assert.equal(pinLabel(path.join(app, 'src', 'a.ts'), 'file', [app]), 'src/a.ts');
  assert.equal(pinLabel(path.join(web, 'src'), 'folder', [app, web]), 'web/src/');
  const elsewhere = path.resolve('/notes/todo.md');
  assert.equal(pinLabel(elsewhere, 'file', [app]), elsewhere);
  // a whole drive as the workspace folder has no name of its own
  const drive = path.parse(app).root;
  assert.equal(pinLabel(drive, 'folder', [drive]), drive);
});
