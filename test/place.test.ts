import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { placeText } from '../src/agent/prompts';
import { toolsFor } from '../src/agent/tools';
import { isAllAttached, isAllBrains, isEverything, Place } from '../src/context/place';

// Where a chat works, and what a path means there. The folders are real: a path without a folder's name
// counts where it leads to something.

const WINDOWS = { skip: process.platform !== 'win32' && 'Windows paths' };
let work = '';
const at = (rel: string): string => path.join(work, rel);
before(async () => {
  work = path.join(await mkdtemp(path.join(tmpdir(), 'automcode-place-')), 'work');
  for (const rel of ['web/src/app.ts', 'web/README.md', 'blog/src/app.ts', 'blog/post.md', 'shop/web/index.ts', 'shop/blog/own.md', 'other/lib/x.ts', 'beside.md']) {
    await mkdir(path.dirname(at(rel)), { recursive: true });
    await writeFile(at(rel), 'x');
  }
});
after(() => rm(path.dirname(work), { recursive: true, force: true }));

/** Pins and workspace folders as paths below `work`; a pin with a dot in its name is a file. */
const place = (pins: string[], roots: string[], earlier: string[] = []): Place =>
  new Place({ pins: pins.map((p) => ({ path: at(p), kind: path.basename(p).includes('.') ? 'file' : 'folder' })), roots: roots.map(at), earlier: earlier.map(at), scratch: at('scratch') });
const rel = (abs: string): string => path.relative(work, abs).split(path.sep).join('/');
const meant = (p: Place, raw: string, creating = false): string => {
  const r = p.resolve(raw, creating);
  return 'abs' in r ? rel(r.abs) : r.problem;
};

test('pinned folders say where the chat works, pinned files only when there are no others', () => {
  const cases: [pins: string[], roots: string[], projects: string[], folders: string[]][] = [
    [[], ['web', 'blog'], ['web', 'blog'], ['web', 'blog']],
    [['blog'], ['web', 'blog'], ['blog'], ['blog']],
    [['blog/src'], ['web', 'blog'], ['blog'], ['blog/src']],
    [['blog/src', 'web'], ['web', 'blog'], ['blog', 'web'], ['blog/src', 'web']],
    [['web/README.md', 'blog'], ['web', 'blog'], ['blog'], ['blog']],
    [['blog/post.md'], ['web', 'blog'], ['blog'], ['blog']],
    // a handoff from elsewhere says nothing about the place
    [['other/lib/x.ts'], ['web', 'blog'], ['web', 'blog'], ['web', 'blog']],
    // a pinned folder outside the workspace is a project; one in it is no second one
    [['other'], ['web'], ['other'], ['other']],
    [['other/lib', 'other', 'web/src'], ['web'], ['other', 'web'], ['other/lib', 'other', 'web/src']],
    [['other'], [], ['other'], ['other']],
    [['beside.md'], [], [], []],
  ];
  for (const [pins, roots, projects, folders] of cases) {
    const p = place(pins, roots);
    assert.deepEqual([p.projects.map(rel), p.folders.map(rel)], [projects, folders], `${pins} in ${roots}`);
    assert.equal(rel(p.main), projects[0] ?? 'scratch');
    assert.deepEqual(p.files.map(rel), pins.filter((x) => x.includes('.')));
  }
});

test('with one project, paths are relative to it, and its own name in front counts when it leads somewhere', () => {
  const p = place(['web/src'], ['web']);
  assert.equal(p.named, false);
  for (const raw of ['src/app.ts', './src/app.ts', 'web/src/app.ts', './web/src/app.ts', 'src/../src/app.ts', at('web/src/app.ts')]) assert.equal(meant(p, raw), 'web/src/app.ts', raw);
  assert.equal(meant(p, '.'), 'web');
  assert.equal(meant(p, 'web'), 'web');
  assert.equal(meant(p, 'web/src/new.ts', true), 'web/src/new.ts');
  assert.equal(meant(p, 'web/new.ts', true), 'web/web/new.ts', 'this can be a new folder of that name');
  assert.equal(meant(p, '../beside.md'), 'beside.md');
  assert.deepEqual([p.show(at('web')), p.show(at('web/src/app.ts')), p.label(at('web/src'))], ['.', 'src/app.ts', 'src']);
  assert.equal(p.show(at('beside.md')), at('beside.md').split(path.sep).join('/'), 'in full outside it');
  assert.deepEqual([p.name(p.main), p.name(at('web/src')), p.title, p.prefixes], ['web', 'web/src', 'web/src/', []]);
});

test("a path that starts with ~ is in the user's profile", () => {
  for (const p of [place([], ['web']), place(['web', 'blog'], ['web', 'blog']), place([], [])]) {
    assert.deepEqual(p.resolve('~/notes/a.md'), { abs: path.join(homedir(), 'notes', 'a.md') });
    assert.deepEqual(p.resolve('~'), { abs: path.join(homedir()) });
  }
  assert.equal(meant(place([], ['web']), '~draft.md'), 'web/~draft.md', 'a file name can start with it');
});

test('a path that starts with / or \\ is meant from the project', WINDOWS, () => {
  const p = place([], ['web']);
  for (const raw of ['/src/app.ts', '\\src\\app.ts', '/web/src/app.ts']) assert.equal(meant(p, raw), 'web/src/app.ts', raw);
  assert.equal(meant(place(['web', 'blog'], ['web', 'blog']), '/WEB/src/app.ts'), 'web/src/app.ts');
});

test('another workspace folder is reached by its name, unless the project has one of that name', () => {
  const p = place(['web'], ['web', 'blog']);
  for (const raw of ['blog/post.md', './blog/post.md', 'blog/src/../post.md']) assert.equal(meant(p, raw), 'blog/post.md', raw);
  assert.equal(meant(p, 'src/app.ts'), 'web/src/app.ts');
  assert.deepEqual([p.show(at('blog/post.md')), p.show(at('web/src/app.ts'))], ['blog/post.md', 'src/app.ts']);
  assert.equal(p.label(at('web/src/app.ts')), 'web/src/app.ts', 'the user sees the name with several folders open');

  const shop = place(['shop'], ['shop', 'blog']);
  assert.equal(meant(shop, 'blog/own.md'), 'shop/blog/own.md');
  assert.equal(shop.show(at('blog/post.md')), at('blog/post.md').split(path.sep).join('/'), 'its short name would lead into the project');
});

test('with several projects, a path starts with the name, or it has to fit only one of them', () => {
  const p = place(['blog', 'web'], ['web', 'blog']);
  assert.equal(meant(p, 'web/src/app.ts'), 'web/src/app.ts');
  assert.equal(meant(p, './blog/src/app.ts'), 'blog/src/app.ts');
  assert.equal(meant(p, 'post.md'), 'blog/post.md');
  assert.equal(meant(p, 'src/app.ts'), "src/app.ts is in several folders. Start the path with the folder's name: blog/src/app.ts or web/src/app.ts.");
  assert.equal(meant(p, 'gone.ts'), "None of your folders has gone.ts. Start the path with the folder's name: blog/gone.ts or web/gone.ts.");
  assert.equal(meant(p, 'post.md', true), "Start the path with the folder's name: blog/post.md or web/post.md.", 'a new file never lands by chance');
  assert.deepEqual([p.show(at('blog/post.md')), p.show(at('web')), p.prefixes, p.title], ['blog/post.md', 'web', ['blog', 'web'], 'blog/ and web/']);
});

test('a chat that moved to another project keeps the names, so its older paths still lead to the first', () => {
  const p = place(['blog'], ['web', 'blog'], ['web']);
  assert.deepEqual([p.named, p.projects.map(rel), p.prefixes], [true, ['blog'], ['blog']]);
  assert.equal(meant(p, 'README.md'), 'web/README.md');
  assert.match(meant(p, 'src/app.ts'), /^src\/app\.ts is in several folders\./);
  assert.equal(place(['web'], ['web', 'blog'], ['web']).named, false);
});

test('two folders of the same name get the folder around them in front', () => {
  const p = place(['web', 'shop/web'], ['web', 'shop/web', 'blog']);
  assert.deepEqual(p.prefixes, ['work/web', 'shop/web']);
  assert.equal(meant(p, 'shop/web/index.ts'), 'shop/web/index.ts');
  assert.equal(meant(p, 'work/web/README.md'), 'web/README.md');
  assert.equal(p.show(at('blog/post.md')), 'blog/post.md');
});

test('a path that is shown always leads back to the same file', () => {
  const roots = ['web', 'blog', 'shop', 'shop/web'];
  const files = ['web/src/app.ts', 'web/README.md', 'blog/post.md', 'shop/web/index.ts', 'shop/blog/own.md', 'other/lib/x.ts', 'beside.md', 'web', 'blog/src', 'shop', '.'];
  for (const pins of [[], ['web'], ['shop'], ['shop/web'], ['other'], ['blog/src', 'shop'], ['blog/post.md']]) {
    for (const open of [roots, ['shop'], ['web', 'shop/web'], []]) {
      for (const earlier of [[], ['web'], ['shop/blog']]) {
        const p = place(pins, open, earlier);
        for (const f of files) assert.equal(meant(p, p.show(at(f))), rel(at(f)), `${f}, pinned: ${pins}, open: ${open}, before: ${earlier}`);
      }
    }
  }
});

test('"Add to focus" pins the folder something is in, "Deny" covers it or the whole other project', () => {
  const p = place(['web/src'], ['web', 'blog']);
  const beyond = (abs: string, isFolder = false): (string | undefined)[] => {
    const b = p.beyond(abs, isFolder);
    return [b.add && rel(b.add), rel(b.deny)];
  };
  assert.deepEqual(beyond(at('web/README.md')), ['web', 'web']);
  assert.deepEqual(beyond(at('blog/src/app.ts')), ['blog/src', 'blog']);
  assert.deepEqual(beyond(at('blog'), true), ['blog', 'blog']);
  assert.deepEqual(beyond(at('other/lib/x.ts')), ['other/lib', 'other/lib']);
  // never a folder around the project, the home folder or a whole drive
  assert.deepEqual(beyond(at('beside.md')), ['beside.md', 'beside.md']);
  assert.deepEqual(beyond(work, true), [undefined, '']);
  for (const wide of [homedir(), path.parse(work).root]) {
    assert.deepEqual(p.beyond(wide, true), { add: undefined, deny: wide });
    const file = path.join(wide, 'some.txt');
    assert.deepEqual(p.beyond(file, false), { add: file, deny: file });
  }
});

test('the card names a folder as the Focus view does, and outside the workspace only by its own name', () => {
  const one = place(['web/src'], ['web']);
  assert.deepEqual([one.short(at('web')), one.short(at('web/docs')), one.short(at('other/lib')), one.short(at('beside.md'), false)], ['web/', 'docs/', 'lib/', 'beside.md']);
  const two = place(['web/src'], ['web', 'blog']);
  assert.deepEqual([two.short(at('web/docs')), two.short(at('blog')), two.short(at('blog/post.md'), false)], ['web/docs/', 'blog/', 'blog/post.md']);
  const drive = path.parse(work).root;
  assert.equal(one.short(drive), drive.split(path.sep).join('/'));
});

test('no path, "." and "/" mean everything the chat works in', () => {
  for (const raw of [undefined, '', ' ', '.', './', '/', '\\']) assert.equal(isEverything(raw), true, `${raw}`);
  for (const raw of ['..', 'src', './src', '.env']) assert.equal(isEverything(raw), false, raw);
});

test('brains/<name>/… leads into a brain from everywhere, and what the project has itself comes first', () => {
  const brains = [{ name: 'Home', dir: at('other') }, { name: 'notes', dir: at('shop/blog') }];
  const withBrains = (pins: string[], roots: string[]): Place => new Place({ pins: pins.map((p) => ({ path: at(p), kind: 'folder' })), roots: roots.map(at), scratch: at('scratch'), brains });
  // with one project, with several, and with none
  for (const roots of [['web'], ['web', 'blog'], []]) {
    const p = withBrains([], roots);
    for (const raw of ['brains/Home/lib/x.ts', './brains/home/lib/x.ts', '../brains/home/lib/x.ts', '../../brains/HOME/lib/../lib/x.ts']) assert.equal(meant(p, raw), 'other/lib/x.ts', `${raw} in ${roots}`);
    assert.equal(meant(p, 'brains/home/new/page.md', true), 'other/new/page.md');
    assert.equal(meant(p, 'brains/home'), 'other');
    for (const f of ['other/lib/x.ts', 'other', 'shop/blog/own.md']) assert.equal(meant(p, p.show(at(f))), f, 'what is shown leads back');
    assert.deepEqual([p.show(at('other/lib/x.ts')), p.label(at('shop/blog/own.md'))], ['brains/Home/lib/x.ts', 'brains/notes/own.md']);
  }
  const web = withBrains([], ['web']);
  // no path leads out of a brain
  for (const raw of ['brains/home/../../blog/post.md', 'brains/home/../x.ts', 'brains/none/x.ts', 'brains', 'mybrains/home/lib/x.ts']) assert.doesNotMatch(meant(web, raw), /^(?:other|blog)/, raw);
  // a pinned brain is a project like any other, and its path as a brain still works
  const pinned = withBrains(['other'], ['web']);
  assert.deepEqual([pinned.show(at('other/lib/x.ts')), meant(pinned, 'brains/home/lib/x.ts')], ['lib/x.ts', 'other/lib/x.ts']);
});

test('"brains" means all of them, also from a folder below', () => {
  for (const raw of ['brains', './brains', '../brains/', '/brains', '..\\brains\\', ' Brains ']) assert.equal(isAllBrains(raw), true, raw);
  for (const raw of [undefined, '', '.', 'brains/home', 'mybrains', 'src/brains']) assert.equal(isAllBrains(raw), false, `${raw}`);
});

test('attached/… leads to a file the user attached: the pictures of the chat first, then the ones of its projects', async () => {
  for (const rel of ['kept/chat/picture-1.png', 'kept/web/report.pdf', 'kept/web/error.png', 'kept/blog/error.png', 'kept/none/loose.txt', 'web/attached/own.txt']) {
    await mkdir(path.dirname(at(rel)), { recursive: true });
    await writeFile(at(rel), 'x');
  }
  const attached = { pictures: at('kept/chat'), of: (project?: string) => at(`kept/${project ? path.basename(project) : 'none'}`) };
  const withFiles = (pins: string[], roots: string[], earlier: string[] = []): Place =>
    new Place({ pins: pins.map((p) => ({ path: at(p), kind: 'folder' })), roots: roots.map(at), earlier: earlier.map(at), scratch: at('scratch'), attached });

  const web = withFiles([], ['blog', 'shop'], ['web']);
  // the project that keeps the chat, then the ones it worked in
  assert.deepEqual([web.filedUnder, ...web.attached].map((p) => rel(p ?? '')), ['blog', 'kept/chat', 'kept/blog', 'kept/shop', 'kept/web']);
  assert.equal(meant(web, 'attached/picture-1.png'), 'kept/chat/picture-1.png');
  assert.equal(meant(web, 'attached/error.png'), 'kept/blog/error.png');
  assert.equal(meant(web, 'attached/report.pdf'), 'kept/web/report.pdf', 'attached while the chat worked in another project');
  for (const raw of ['./attached/error.png', '../attached/error.png', 'Attached\\error.png'.replace('\\', path.sep)]) assert.equal(meant(web, raw), 'kept/blog/error.png', raw);
  // a new file is one of the project, never one that the user attached
  assert.equal(meant(withFiles(['web'], ['web']), 'attached/new.md', true), 'web/attached/new.md');
  // what is shown leads back
  for (const f of ['kept/chat/picture-1.png', 'kept/blog/error.png', 'kept/web/report.pdf']) assert.equal(meant(web, web.show(at(f))), f);
  assert.equal(web.show(at('kept/web/report.pdf')), 'attached/report.pdf');

  // what the project has itself comes first
  const own = withFiles(['web'], ['web', 'blog']);
  assert.deepEqual([own.filedUnder, own.attached.at(1)].map((p) => rel(p ?? '')), ['web', 'kept/web']);
  assert.equal(meant(withFiles([], ['web']), 'attached/own.txt'), 'web/attached/own.txt');
  // nothing leads out of the folders, and a folder outside the workspace keeps no files: the history of a window doesn't know it
  for (const raw of ['attached/../../beside.md', 'attached/../report.pdf', 'attachedfiles/error.png']) assert.doesNotMatch(meant(web, raw), /^(?:beside|kept\/web\/report)/, raw);
  assert.equal(rel(withFiles(['other'], ['web']).filedUnder ?? ''), 'web');
  assert.deepEqual([withFiles([], []).filedUnder, meant(withFiles([], []), 'attached/loose.txt')], [undefined, 'kept/none/loose.txt']);
  assert.deepEqual(place([], ['web']).attached, []);
});

test('"attached" means all of them, also from a folder below', () => {
  for (const raw of ['attached', './attached', '../attached/', '/attached', '..\\attached\\', ' Attached ']) assert.equal(isAllAttached(raw), true, raw);
  for (const raw of [undefined, '', '.', 'attached/a.png', 'unattached', 'src/attached']) assert.equal(isAllAttached(raw), false, `${raw}`);
});

test('the model is told where it works, and how to write a path there', () => {
  const build = toolsFor('build');
  assert.equal(placeText(place([], ['web']), build), 'You work in the folder web. Every path is relative to this folder, and commands run in it. Stay in this folder unless the user asks for something outside it.');
  assert.equal(placeText(place(['web/src'], ['web', 'blog']), toolsFor('ask')), 'You work in src/ of the project web. Every path is relative to web. Stay in this folder unless the user asks for something outside it.');
  assert.equal(
    placeText(place([], ['web', 'blog', 'shop']), build),
    "You work in these folders: web/, blog/ and shop/. Start every path with the folder's name, for example web/README.md. Commands run in web/ unless you name another folder. Stay in these folders unless the user asks for something outside them.",
  );
  assert.equal(
    placeText(place(['blog'], ['web', 'blog'], ['web']), build),
    "You work in the folder blog/. Start every path with the folder's name, for example blog/README.md. Commands run in blog/. Earlier, this chat worked in web/. Stay in this folder unless the user asks for something outside it.",
  );
  assert.equal(placeText(place([], []), toolsFor('diag')), 'No folder is open, so there are no project files.');
  assert.doesNotMatch(placeText(place([], ['web']), toolsFor('diag')), /Stay in/, 'Diag looks at the whole PC');
  // nothing of where the folders are on this PC goes to the server
  for (const p of [place([], ['web', 'blog']), place(['web/src', 'other'], ['web'])]) assert.doesNotMatch(placeText(p, build), /automcode-place-|:[\\/]/);
});
