import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import type { ExtensionContext } from 'vscode';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { modeFile } from '../src/agent/prompts';
import { listChats } from '../src/chat/saved';
import { activate, deactivate } from '../src/extension';
import { cacheFolder, homeFolder, problemsFile, projectFolder, skillsFolder } from '../src/home';
import type { HostToView, ThreadItem, ToolItem } from '../src/shared/protocol';
import { chatsDir } from '../src/transcript/location';
import { clock, day } from '../src/transcript/slug';
import { config, ConfigurationTarget, events, ExtensionMode, quickPicks, registered, reset, trees, ui, Uri, webviews, webviewView, window, workspace } from './fake/vscode';
import { asShare, beforeFiles, blockServers, failure, NO_SHARE } from './network-share';
import { pngOf } from './pictures';

// The extension as VS Code starts it: its commands, its views and what a change in VS Code sets off.

let mock: Awaited<ReturnType<typeof startMockServer>>;
const temps: string[] = [];
let running: { dispose(): unknown }[] = [];

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0 });
});
afterEach(async () => {
  await deactivate();
  for (const s of running) s.dispose();
  running = [];
});
after(async () => {
  await mock.close();
  // a chat may still be saving its last step
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-extension-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), text);
  }
  return dir;
}

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Starts the extension on the mock server in a window with `root`, and opens the chat. `before` runs when the folders are there. */
async function start(root: string, trusted = true, before?: () => Promise<void>) {
  reset(root);
  // homeFolder() follows it: the tests must never write into the real folder of this user
  process.env.LOCALAPPDATA = await folder({});
  workspace.isTrusted = trusted;
  // a configured server, so the search never asks a real one on this PC
  config.user['automcode.server.url'] = mock.url;
  await before?.();
  const kept = new Map<string, string>();
  activate({
    secrets: { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v) },
    globalStorageUri: Uri.file(await folder({})),
    extensionUri: Uri.file(process.cwd()),
    extension: { id: 'publisher.automcode', packageJSON: { version: '1.2.3', bugs: { url: 'https://example.com/issues' } } },
    extensionMode: ExtensionMode.Production,
    subscriptions: running,
  } as unknown as ExtensionContext);
  const page = webviewView('automcode.chatSecondary');
  webviews.get('automcode.chatSecondary')?.resolveWebviewView(page.view);
  const posted = page.posted as HostToView[];
  page.receive({ type: 'ready' });
  const last = <T extends HostToView['type']>(type: T) => posted.filter((m): m is Extract<HostToView, { type: T }> => m.type === type).at(-1);
  await until(() => last('status')?.status.state === 'connected');
  const run = (command: string, ...args: unknown[]) => Promise.resolve(registered.get(command)?.(...(args as never[])));
  /** the chats that the page got, new and earlier ones */
  const chats = (): ThreadItem[][] => posted.flatMap((m) => (m.type === 'chat' ? [m.items] : []));
  return { page, posted, last, run, chats };
}

test('every contributed command is registered, and the chat page gets the state', async () => {
  const { posted, page } = await start(await folder({}));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { contributes: { commands: { command: string }[] } };
  assert.deepEqual([...registered.keys()].sort(), pkg.contributes.commands.map((c) => c.command).sort());
  assert.equal(posted[0].type, 'snapshot');
  assert.match(page.view.webview.html, /Content-Security-Policy/);
});

test('a message from the chat page is answered, and closing the window saves the chat and finishes its transcript', async () => {
  const root = await folder({ 'a.txt': 'x\n' });
  const { page, posted } = await start(root);
  page.receive({ type: 'send', text: 'hello there', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  await deactivate();
  const dir = path.join(projectFolder(homeFolder(), root), 'transcripts');
  const [file] = await readdir(dir);
  assert.match(await readFile(path.join(dir, file), 'utf8'), /hello there[\s\S]*mock reply/);
  assert.deepEqual((await listChats([chatsDir(homeFolder(), root)])).map((c) => c.title), ['hello there']);
});

test('the clock lists the earlier chats with their mode and time; a click opens one, the trash deletes one', async () => {
  const root = await folder({});
  const { page, posted, run, chats } = await start(root);
  page.receive({ type: 'showHistory' });
  await until(() => ui.messages.length === 1);
  assert.equal(ui.messages[0], 'There are no earlier chats in this project yet.');

  const done = (): number => posted.filter((m) => m.type === 'busy' && !m.busy).length;
  for (const [text, mode] of [['Why does $(Get-Date) fail?', 'diag'], ['two', 'ask'], ['three', 'plan']]) {
    const before = done();
    page.receive({ type: 'send', text, mode });
    await until(() => done() > before);
    page.receive({ type: 'newChat' });
  }
  await deactivate(); // all of them are on disk now
  const at = (daysAgo: number): Date => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, 9, 5);
  };
  for (const [title, time] of [['two', at(1)], ['Why does $(Get-Date) fail?', at(30)]] as [string, Date][]) {
    const file = (await listChats([chatsDir(homeFolder(), root)])).find((c) => c.title === title)?.file ?? '';
    await writeFile(file, (await readFile(file, 'utf8')).replace(/"updated":\d+/, `"updated":${time.getTime()}`));
  }

  page.receive({ type: 'showHistory' });
  await until(() => quickPicks.length === 1);
  const [list] = quickPicks;
  assert.deepEqual(
    list.items.map((i) => [i.label, i.description]),
    [
      ['three', `Plan · today ${clock(new Date((await listChats([chatsDir(homeFolder(), root)]))[0].updated))}`],
      ['two', 'Ask · yesterday 09:05'],
      // in a label, $(…) without the backslash is an icon
      ['Why does \\$(Get-Date) fail?', `Diag · ${day(at(30))} 09:05`],
    ],
  );
  list.press('two');
  await until(() => list.items.length === 2);
  assert.deepEqual(ui.ran.at(-1)?.slice(2), [{ recursive: true, useTrash: true }]);
  assert.equal((await readdir(path.join(projectFolder(homeFolder(), root), 'transcripts'))).length, 3, 'its transcript stays');
  const focused = (): boolean => ui.ran.some(([what]) => what === 'automcode.chatSecondary.focus');
  assert.equal(focused(), false);
  list.accept('Why does \\$(Get-Date) fail?');
  await until(focused);
  const first = chats().at(-1)?.[0];
  assert.equal(first?.kind === 'user' && first.text, 'Why does $(Get-Date) fail?');

  // the command shows the same list, without the open chat; Esc changes nothing, and the last row takes the list with it
  const before = chats().length;
  const shown = run('automcode.chatHistory');
  await until(() => quickPicks.length === 2);
  assert.deepEqual(quickPicks[1].items.map((i) => i.label), ['three']);
  quickPicks[1].hide();
  await shown;
  assert.equal(chats().length, before);
  const again = run('automcode.chatHistory');
  await until(() => quickPicks.length === 3);
  quickPicks[2].press('three');
  await again;
  assert.deepEqual([quickPicks[2].items, quickPicks[2].shown], [[], false]);
});

/** The rows of the Focus view as VS Code shows them: label, description and what its menus go by. */
function focusRows() {
  const tree = trees.get('automcode.focus');
  if (!tree) throw new Error('there is no Focus view');
  const rows = tree.treeDataProvider;
  const all = rows.getChildren().flatMap((row) => [row, ...rows.getChildren(row)]);
  return { all, shown: all.map((row) => rows.getTreeItem(row)).map((i) => [i.label, i.description, i.contextValue]) };
}

test('files for the next message: picked, pasted or dropped, they stand in the field and in the Focus view, and are kept once they are sent', async () => {
  const root = await folder({ 'docs/plan.pdf': '%PDF-1.7\n\0' });
  const elsewhere = await folder({ 'log.txt': 'Disk full\n' });
  const { page, posted, last, run } = await start(root);
  const labels = (): string[] | undefined => last('attachments')?.files.map((f) => f.label);
  assert.deepEqual(focusRows().shown, [['Whole workspace', 'drop a folder or a file here', undefined]]);

  // the button in the field, and the dialog closed without a file
  page.receive({ type: 'pickAttachments' });
  ui.open = () => [Uri.file(path.join(elsewhere, 'log.txt'))];
  await run('automcode.attachFiles');
  assert.deepEqual(labels(), ['log.txt']);
  assert.deepEqual(focusRows().shown.map(([label]) => label), ['Whole workspace', 'Attached files', 'log.txt'], 'without a pin, the hint stays');
  assert.ok(ui.ran.some(([command]) => String(command).endsWith('.focus')), 'the chat comes into view');

  // pasted: the page made this message, and VS Code hands typed arrays over as they are
  const png = pngOf(300, 200);
  page.receive({ type: 'attach', files: [{ name: 'image.png', size: png.length, data: new Uint8Array(png) }], pasted: true });
  const ask = last('convert');
  assert.ok(ask && ask.data.constructor === Uint8Array && ask.limits.maxSide === 112, 'no Buffer: it would arrive as a list of numbers');
  assert.deepEqual(Buffer.from(ask.data), png);
  page.receive({ type: 'converted', id: 'another', picture: { mime: 'image/png', data: new Uint8Array(pngOf(1, 1)), width: 1, height: 1 } });
  page.receive({ type: 'converted', id: ask.id, picture: { mime: 'image/png', data: new Uint8Array(pngOf(12, 8)), width: 12, height: 8 } });
  await until(() => last('attachments')?.files[1]?.thumb === pngOf(12, 8).toString('base64'));

  // dropped from the Explorer: a folder is pinned, a PDF goes with the message
  page.receive({ type: 'drop', uris: [String(Uri.file(path.join(root, 'docs', 'plan.pdf'))), String(Uri.file(path.join(root, 'docs')))].map((u) => u.replace('file:', 'file://')), paths: [] });
  await until(() => labels()?.length === 3);
  assert.deepEqual([focusRows().shown[0][0], focusRows().shown[0][2]], ['docs/', 'automcode.pin']);
  assert.deepEqual(focusRows().shown.slice(1), [
    ['Attached files', undefined, undefined],
    ...['log.txt', 'picture-1.png', 'plan.pdf'].map((label) => [label, 'goes with your next message', 'automcode.waiting']),
  ]);
  // one is taken out in the field, one in the Focus view
  page.receive({ type: 'detach', id: last('attachments')?.files[1].id });
  await run('automcode.removeAttached', focusRows().all[3]);
  assert.deepEqual(labels(), ['log.txt']);

  page.receive({ type: 'send', text: 'What is wrong?', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  assert.deepEqual(labels(), []);
  const day0 = new Date().toISOString().slice(0, 10);
  assert.deepEqual(focusRows().shown.slice(1), [['Attached files', undefined, undefined], ['log.txt', `text file, 1 line · ${day0}`, 'automcode.attached']]);
  const kept = path.join(projectFolder(homeFolder(), root), 'attached', 'log.txt');

  // a click on it in the chat opens it, and nothing that the chat doesn't show
  ui.ran.length = 0;
  page.receive({ type: 'openFile', path: kept });
  await until(() => ui.ran.length > 0);
  assert.deepEqual(ui.ran, [['showTextDocument', kept]]);
  page.receive({ type: 'openFile', path: path.join(elsewhere, 'log.txt') });

  // from the Focus view into the next message, then to the recycle bin
  await run('automcode.attachAgain', focusRows().all[2], [focusRows().all[0], focusRows().all[2]]);
  assert.deepEqual(labels(), ['log.txt']);
  assert.equal(ui.ran.filter(([command]) => command === 'showTextDocument').length, 1, 'the original outside is still closed');
  ui.ran.length = 0;
  await run('automcode.removeAttached', focusRows().all.at(-1));
  assert.deepEqual(ui.ran.filter(([command]) => command !== 'setContext'), [['delete', kept, { recursive: true, useTrash: true }]]);
  assert.deepEqual([labels(), focusRows().shown.length], [[], 1]);
});

test('a drop on the Focus view, Add to Chat and the file picker: what has text is pinned, a picture goes with the next message', async () => {
  const root = await folder({ 'src/a.ts': 'x\n', 'b.md': 'b\n' });
  for (const name of ['dropped.png', 'added.png', 'picked.png']) await writeFile(path.join(root, name), pngOf(20, 20));
  const { last, run } = await start(root);
  const uris = ['src', 'dropped.png'].map((f) => String(Uri.file(path.join(root, f))).replace('file:', 'file://'));
  await trees.get('automcode.focusSecondary')?.dragAndDropController.handleDrop(undefined, { get: () => ({ asString: async () => uris.join('\r\n') }) }, { isCancellationRequested: false });
  await run('automcode.addToChat', Uri.file(path.join(root, 'b.md')), ['b.md', 'added.png'].map((f) => Uri.file(path.join(root, f))));
  const picked = run('automcode.pickFiles');
  await until(() => !quickPicks[0].busy);
  quickPicks[0].accept('picked.png');
  await picked;
  assert.deepEqual([last('pins')?.pins.map((p) => p.label), last('attachments')?.files.map((f) => f.label)], [['src/', 'b.md'], ['dropped.png', 'added.png', 'picked.png']]);
  await run('automcode.unpin', focusRows().all[0]);
  assert.deepEqual(last('pins')?.pins.map((p) => p.label), ['b.md']);
});

test('a chat that is gone by the time it is picked or deleted says so, and the open chat stays', async () => {
  const root = await folder({});
  const { page, posted, run, chats } = await start(root);
  page.receive({ type: 'send', text: 'one', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  page.receive({ type: 'newChat' });
  const shown = run('automcode.chatHistory');
  await until(() => quickPicks.length === 1);
  await rm(String(quickPicks[0].items[0].file));
  quickPicks[0].press('one');
  await until(() => ui.messages.length === 1);
  assert.match(ui.messages[0], /^Couldn't delete the chat: ENOENT/);
  assert.equal(quickPicks[0].items.length, 1);
  const before = chats().length;
  quickPicks[0].accept('one');
  await shown;
  assert.equal(ui.messages[1], "Couldn't open this chat: its file is gone. Another window may have opened it.");
  assert.equal(chats().length, before);
});

test('a changed server is searched for again; a changed model only chooses anew', async () => {
  const { last } = await start(await folder({}));
  assert.equal(last('status')?.status.model, 'mock-coder:7b');
  const { update } = workspace.getConfiguration('automcode');
  const before = mock.stats.requests;
  await update('model', 'mock-small:3b', 1);
  await until(() => last('status')?.status.model === 'mock-small:3b');
  const asked = mock.stats.requests - before;
  await update('servers', [{ url: mock.url, name: 'mock' }], 1);
  await until(() => last('status')?.status.server === 'mock');
  assert.ok(mock.stats.requests - before - asked > asked, 'the search asks the server, the choice hardly does');
});

test('the look, and whether the next step may show, reach an open chat page at once', async () => {
  const { posted, last } = await start(await folder({}));
  const { update } = workspace.getConfiguration('automcode');
  assert.deepEqual(posted[0].type === 'snapshot' && posted[0].appearance, { look: 'claude', font: 'sans', nextStep: true });
  await update('suggestNextStep', false, 1);
  assert.deepEqual(last('appearance')?.appearance, { look: 'claude', font: 'sans', nextStep: false });
  await update('appearance.theme', 'vscode', 1);
  assert.deepEqual(last('appearance')?.appearance, { look: 'vscode', font: 'sans', nextStep: false });
});

test('a model given to Diag and a hidden model reach the header at once', async () => {
  const { last, run } = await start(await folder({}));
  const pick = (...labels: string[]): void => {
    ui.pick = (items, options) => {
      const label = labels.shift();
      return options.canPickMany ? items.filter((i) => i.label !== label) : items.find((i) => i.label === label);
    };
  };
  pick('Diag', 'mock-small:3b');
  await run('automcode.assignModels');
  await until(() => last('status')?.status.routes?.diag?.model === 'mock-small:3b');
  assert.deepEqual([last('status')?.status.routes?.diag?.routed, last('status')?.status.routes?.build?.model], [true, 'mock-coder:7b']);

  pick('local', '$(eye) Choose the models AutomCode shows…', 'mock-coder:7b', 'Let AutomCode choose');
  await run('automcode.manageLlms');
  await until(() => last('status')?.status.model === 'mock-small:3b');
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-coder:7b']);
});

test('while a card waits for the user, the icon of the chat and the one in the Activity Bar show it', async () => {
  const { page, posted } = await start(await folder({}));
  const badges = (): (string | undefined)[] => [page.view, trees.get('automcode.launcher')?.view].map((v) => (v?.badge?.value ? v.badge.tooltip : undefined));
  const card = (): ToolItem | undefined => posted.flatMap((m) => ((m.type === 'itemAdd' || m.type === 'itemUpdate') && m.item.kind === 'tool' ? [m.item] : [])).at(-1);
  assert.deepEqual(badges(), [undefined, undefined]);
  page.receive({ type: 'send', text: 'ask', mode: 'build' });
  await until(() => card()?.state === 'waiting');
  assert.deepEqual(badges(), ['Waiting for you', 'Waiting for you']);
  page.receive({ type: 'decide', id: card()?.id, choice: 'answer', text: 'slugify' });
  await until(() => card()?.state === 'done');
  assert.deepEqual(badges(), [undefined, undefined]);
  assert.deepEqual(page.view.badge, { value: 0, tooltip: '' }, 'VS Code 1.106 would keep the 1 for undefined');
});

test('Undo and Undo all on the page put files back, and Undo all asks in a dialog', async () => {
  const root = await folder({ 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n' });
  const { page, posted } = await start(root);
  const now = (): string[] => ['a.js', 'b.js', 'c.js'].map((f) => readFileSync(path.join(root, f), 'utf8').slice(0, 3));
  const undone = (): string[] => posted.flatMap((m) => (m.type === 'itemUpdate' && m.item.kind === 'tool' && m.item.state === 'undone' ? [m.item.id] : []));
  page.receive({ type: 'setAuto', auto: true });
  page.receive({ type: 'send', text: 'edit a.js\nedit b.js\nedit c.js', mode: 'build' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  assert.deepEqual(now(), ['a /', 'b /', 'c /']);
  const [first] = posted.flatMap((m) => (m.type === 'itemUpdate' && m.item.kind === 'tool' && m.item.undo ? [m.item.id] : []));
  page.receive({ type: 'undo', id: first });
  await until(() => undone().length === 1);
  assert.deepEqual([now(), ui.messages], [['a\n', 'b /', 'c /'], []]);
  ui.button = (_, buttons) => buttons[0];
  page.receive({ type: 'undoAll' });
  await until(() => undone().length === 3);
  assert.deepEqual([now(), ui.messages], [['a\n', 'b\n', 'c\n'], ['Undo all 2 changes in 2 files, back to before your latest message?']]);
});

test('"Edit template" at a failed reply opens the file with the API templates', async () => {
  const { page } = await start(await folder({}));
  page.receive({ type: 'editTemplates' });
  await until(() => ui.ran.some(([command]) => command === 'showTextDocument'));
  assert.match(String(ui.ran.at(-1)?.[1]), /\.automcode[\\/]api[\\/]templates\.json$/);
});

test('pins get their size once the workspace is trusted', async () => {
  const root = await folder({ 'src/app.ts': 'export {};\n' });
  const { last, run } = await start(root, false);
  await run('automcode.addToChat', Uri.file(path.join(root, 'src')));
  assert.deepEqual(last('pins')?.pins.map((p) => p.tokens), [undefined]);
  workspace.isTrusted = true;
  events.trusted.fire();
  await until(() => (last('pins')?.pins[0].tokens ?? 0) > 0);
});

test('closing the file picker while it still looks for files ends the search and pins nothing', async () => {
  const { run, last } = await start(await folder({ 'src/app.ts': '', 'docs/a.md': '' }));
  const done = run('automcode.pickFiles').then(() => 'done');
  const [picker] = quickPicks;
  assert.equal(picker.busy, true);
  picker.hide();
  assert.equal(await Promise.race([done, new Promise((r) => setTimeout(() => r('still open'), 2000))]), 'done');
  assert.deepEqual(picker.items, []);
  assert.equal(last('pins'), undefined);
});

test('the file picker pins what is picked; Enter before the list is there does nothing', async () => {
  const root = await folder({ 'src/app.ts': '', 'docs/a.md': '' });
  const { run, last } = await start(root);
  const done = run('automcode.pickFiles');
  const [picker] = quickPicks;
  picker.accept();
  await until(() => !picker.busy);
  assert.deepEqual(picker.items.map((i) => i.label), ['docs/', 'src/', 'docs/a.md', 'src/app.ts']);
  picker.accept('src/');
  await done;
  assert.deepEqual(last('pins')?.pins.map((p) => [p.path, p.kind]), [[path.join(root, 'src'), 'folder']]);
});

test('the file picker says when a big folder is not listed whole', async () => {
  const root = await folder({ 'a/first.txt': '', 'z/last.txt': '' });
  // files, because a busy PC needs longer to read 5,000 folders than the test waits
  await Promise.all(Array.from({ length: 5000 }, (_, i) => writeFile(path.join(root, 'a', String(i)), '')));
  const { run } = await start(root);
  void run('automcode.pickFiles');
  const [picker] = quickPicks;
  await until(() => !picker.busy);
  assert.equal(picker.items.length, 5000);
  assert.match(picker.placeholder, /Only the first 5,000 files and folders are listed\. For others, use Add to Chat in the Explorer\./);
  picker.hide();
});

test('the default files are there from the start, and the slash menu has the default skills and those of another folder; the file picker lists none', async () => {
  const skills = await folder({ 'git-review/SKILL.md': '---\nname: git-review\ndescription: Reviews a git diff.\n---\nCheck the diff.\n' });
  const { page, last, run } = await start(await folder({ 'src/app.ts': '' }));
  const names = () => last('skills')?.skills.map((s) => s.name);
  await until(() => names()?.length === 1);
  assert.deepEqual(names(), ['windows-service-check']);
  const own = skillsFolder(homeFolder());
  assert.deepEqual((await readdir(own)).sort(), ['.defaults.json', 'ask', 'build', 'diag', 'plan', 'windows-service-check']);

  config.user['automcode.skills.folder'] = skills;
  page.receive({ type: 'listSkills' });
  await until(() => names()?.length === 2);
  assert.deepEqual(names(), ['git-review', 'windows-service-check']);

  // the button of /skills shows what is in the folder, also after it was deleted
  await rm(own, { recursive: true });
  page.receive({ type: 'openSkillsFolder' });
  const shown = () => ui.ran.filter(([what]) => what === 'revealFileInOS');
  await until(() => shown().length === 1);
  assert.equal((shown()[0][1] as Uri).fsPath, path.join(own, 'ask'));
  assert.equal((await readdir(own)).length, 6);

  void run('automcode.pickFiles');
  await until(() => quickPicks[0]?.busy === false);
  assert.deepEqual(quickPicks[0].items.map((i) => i.label), ['src/', 'src/app.ts']);
  quickPicks[0].hide();
});

test('a name in /skills opens its SKILL.md, of a mode, a default skill or one of another folder', async () => {
  const skills = await folder({ 'git-review/SKILL.md': '---\nname: git-review\ndescription: Reviews a git diff.\n---\nCheck the diff.\n' });
  const { page } = await start(await folder({}));
  config.user['automcode.skills.folder'] = skills;
  const own = skillsFolder(homeFolder());
  const opened = () => ui.ran.filter(([what]) => what === 'showTextDocument').map(([, where]) => where);
  const open = async (name: string): Promise<void> => {
    const before = opened().length + ui.messages.length;
    page.receive({ type: 'openInstructions', name });
    await until(() => opened().length + ui.messages.length > before);
  };
  await open('git-review');
  await open('diag');
  await open('windows-service-check');
  assert.deepEqual(opened(), [skills, own, own].map((dir, n) => path.join(dir, ['git-review', 'diag', 'windows-service-check'][n], 'SKILL.md')));
  assert.equal(await readFile(path.join(own, 'diag', 'SKILL.md'), 'utf8'), modeFile('diag'));
  assert.equal(await readFile(path.join(own, 'windows-service-check', 'SKILL.md'), 'utf8'), readFileSync('examples/skills/windows-service-check/SKILL.md', 'utf8'));
  // the page can name nothing else
  await open('../../package.json');
  assert.equal(opened().length, 3);
  assert.match(ui.messages.at(-1) ?? '', /isn't there any more/);
});

/** the documents that were opened */
const opened = (): unknown[] => ui.ran.filter(([command]) => command === 'showTextDocument').map(([, file]) => file);

test('a click on the row of a file opens it, or says why that is not possible', async (t) => {
  const root = await folder({ 'a.md': 'x\n' });
  const file = path.join(root, 'a.md');
  const { page, posted } = await start(root);
  page.receive({ type: 'send', text: 'read a.md', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  /** what a click opens and says */
  const click = async (): Promise<unknown[]> => {
    const [files, said] = [opened().length, ui.messages.length];
    page.receive({ type: 'openFile', path: file });
    await until(() => opened().length + ui.messages.length > files + said);
    await new Promise((r) => setTimeout(r, 50));
    return [...opened().slice(files), ...ui.messages.slice(said)];
  };
  assert.deepEqual(await click(), [file]);
  let off = true;
  beforeFiles(t, (p) => {
    if (off && p === file) throw failure('UNKNOWN');
  });
  assert.deepEqual(await click(), [`${file} can't be reached right now.`]);
  off = false;
  await rm(file);
  assert.deepEqual(await click(), ["a.md doesn't exist any more."]);
});

test('/brains lists the second brains: a click switches one on or off, and the list stays open', async () => {
  const homelab = await folder({
    'BRAIN.md': '---\nname: homelab\ndescription: My servers\nlocal-only: private\n---\n',
    'wiki/index.md': '- [[Router]]: ports\n',
    'wiki/Router.md': '# Router\n',
    'wiki/Logins.md': '#private\n',
  });
  const noBrain = await folder({ 'wiki/a.md': 'x\n' });
  const { page } = await start(await folder({}));
  config.user['automcode.brains'] = { [homelab]: true, [noBrain]: true };
  page.receive({ type: 'send', text: '/brains', mode: 'ask' });
  await until(() => quickPicks[0]?.items.length > 0);
  const [list] = quickPicks;
  const rows = () => list.items.map((i) => [i.label, i.description, i.detail]);
  const other = [
    [`$(warning) ${path.basename(noBrain)}`, 'click to repair it: it has no BRAIN.md', noBrain],
    ['$(add) Add a brain…', 'a folder with your own notes on one topic, new or existing', undefined],
  ];
  assert.deepEqual(rows(), [['$(pass-filled) homelab', 'on · 2 pages · 1 not in the index · 1 stays in your network', `My servers — ${homelab}`], ...other]);

  list.accept('$(pass-filled) homelab');
  await until(() => list.items[0].label === '$(circle-large-outline) homelab');
  assert.deepEqual([config.user['automcode.brains'], list.shown], [{ [homelab]: false, [noBrain]: true }, true]);
  assert.match(String(list.items[0].description), /^off · 2 pages/);

  // the second button disconnects a brain, and its files stay
  list.press(`$(warning) ${path.basename(noBrain)}`, 1);
  await until(() => list.items.length === 2);
  assert.deepEqual([config.user['automcode.brains'], await readdir(noBrain)], [{ [homelab]: false }, ['wiki']]);

  list.press('$(circle-large-outline) homelab');
  await until(() => opened().length > 0);
  assert.deepEqual([opened(), list.shown], [[path.join(homelab, 'BRAIN.md')], false]);
});

test('the menu behind "@" gets the brains of the settings, those that are on first', async () => {
  const head = (name: string): Record<string, string> => ({ 'BRAIN.md': `---\nname: ${name}\ndescription: My ${name}\n---\n` });
  const [garden, homelab] = [await folder(head('garden')), await folder(head('homelab'))];
  const { page, last } = await start(await folder({}));
  config.user['automcode.brains'] = { [garden]: false, [homelab]: true };
  page.receive({ type: 'listBrains' });
  await until(() => last('brains') !== undefined);
  assert.deepEqual(last('brains')?.brains, [{ name: 'homelab', description: 'My homelab' }, { name: 'garden', description: 'Off · My garden' }]);
});

test('"Add a brain" asks for the folder, its name and what it holds, and creates only what is missing', async () => {
  const homelab = await folder({ 'BRAIN.md': '---\nname: homelab\ndescription: My servers\n---\n', 'wiki/Router.md': '# Router\n' });
  const kitchen = await folder({ 'raw/soup.md': 'my soup\n' });
  const { run } = await start(await folder({}));
  const add = async (dir: string | undefined, input: typeof ui.input = () => undefined): Promise<void> => {
    ui.open = () => (dir === undefined ? undefined : [Uri.file(dir)]);
    ui.input = input;
    const shown = quickPicks.length;
    await run('automcode.brains');
    quickPicks[shown].accept('$(add) Add a brain…');
  };

  // a folder that is a brain already is only connected
  await add(homelab);
  await until(() => ui.messages.length === 1);
  assert.equal(ui.messages.shift(), 'Connected the brain homelab with 1 page. New in the folder: inbox/, raw/, wiki/index.md.');

  // closing a question leaves everything as it is. Each round ends before the next one starts, or it gets the answers of that one
  await add(undefined);
  for (const closed of ['1 of 3', '2 of 3', '3 of 3']) {
    let there = false;
    await add(kitchen, (o) => ((there = o.title?.includes(closed) ?? false) ? undefined : 'kitchen'));
    await until(() => there);
  }
  assert.deepEqual([config.user['automcode.brains'], await readdir(kitchen), ui.messages], [{ [homelab]: true }, ['raw'], []]);

  const problems: unknown[] = [];
  await add(kitchen, (o) => {
    if (o.title?.includes('2 of 3')) return 'Recipes: what worked';
    if (o.title?.includes('3 of 3')) return '';
    const check = o.validateInput as (v: string) => string | undefined;
    problems.push(o.value, check('my kitchen'), check('HomeLab'), check('kitchen'));
    return ' kitchen ';
  });
  await until(() => ui.messages.length === 1);
  assert.deepEqual(problems, [path.basename(kitchen), 'Letters, digits, - and _, at most 40', 'Another brain has this name', undefined]);
  assert.equal(ui.messages.shift(), 'Connected the brain kitchen. New in the folder: inbox/, wiki/, BRAIN.md, wiki/index.md. It has no pages yet: chats read the Markdown files in its wiki folder.');
  assert.deepEqual(config.user['automcode.brains'], { [homelab]: true, [kitchen]: true });
  assert.match(await readFile(path.join(kitchen, 'BRAIN.md'), 'utf8'), /^---\nname: kitchen\ndescription: "Recipes: what worked"\n# [^\n]+\n# local-only: private\n---\n/);
  assert.equal(await readFile(path.join(kitchen, 'raw', 'soup.md'), 'utf8'), 'my soup\n');

  // a BRAIN.md that can't be used is only changed after a yes
  const broken = await folder({ 'BRAIN.md': '---\nname: x\ndescription: y\nlocal-only: true\n---\n' });
  ui.button = (_message, [, second]) => second;
  await add(broken);
  await until(() => opened().length > 0);
  assert.deepEqual([ui.messages, opened()], [["This brain can't be used yet: BRAIN.md has a local-only without the name of a tag, such as private."], [path.join(broken, 'BRAIN.md')]]);
  assert.deepEqual([await readdir(broken), Object.keys(config.user['automcode.brains'] as object)], [['BRAIN.md'], [homelab, kitchen]]);
});

const HEADER = 'BRAIN.md doesn\'t start with a header: the lines for its name and description, between two lines with ---';

test('a click on a brain with a broken BRAIN.md repairs it, with its old answers filled in', async () => {
  const garden = await folder({ 'BRAIN.md': '# Garden\n\nWhat grows where.\n\n- All pages are in German\n', 'wiki/Beans.md': '#privat\n' });
  const { run } = await start(await folder({}));
  config.user['automcode.brains'] = { [garden]: true };
  const asked: unknown[] = [];
  const repair = async (answer: (o: Parameters<typeof ui.input>[0]) => string | undefined): Promise<void> => {
    ui.input = (o) => (asked.push([o.title, o.value]), answer(o));
    const shown = quickPicks.length;
    await run('automcode.brains');
    const [row] = quickPicks[shown].items;
    assert.deepEqual([row.label, row.description], [`$(warning) ${path.basename(garden)}`, `click to repair it: ${HEADER}`]);
    quickPicks[shown].accept(row.label);
  };
  // closing a question leaves the file as it is
  await repair((o) => (o.title?.includes('3 of 3') ? undefined : String(o.value)));
  await until(() => asked.length === 3);
  await new Promise((r) => setTimeout(r, 50));
  const title = 'AutomCode: Repair Brain';
  assert.deepEqual(asked.splice(0), [[`${title} (1 of 3)`, path.basename(garden)], [`${title} (2 of 3)`, 'What grows where.'], [`${title} (3 of 3)`, 'privat']]);
  assert.deepEqual([(await readFile(path.join(garden, 'BRAIN.md'), 'utf8')).slice(0, 8), await readdir(garden), ui.messages], ['# Garden', ['BRAIN.md', 'wiki'], []]);

  await repair((o) => (o.title?.includes('1 of 3') ? 'garden' : String(o.value)));
  await until(() => ui.messages.length === 1);
  assert.equal(ui.messages.shift(), 'Connected the brain garden with 1 page. 1 stays in your network. BRAIN.md has a new header, and its other text is as it was. New in the folder: inbox/, raw/, wiki/index.md.');
  assert.match(await readFile(path.join(garden, 'BRAIN.md'), 'utf8'), /^---\nname: garden\ndescription: "What grows where\."\n# [^\n]+\nlocal-only: privat\n---\n\n# Garden\n\nWhat grows where\.\n\n- All pages are in German\n$/);
  assert.deepEqual(config.user['automcode.brains'], { [garden]: true });
  await run('automcode.brains');
  assert.equal(quickPicks.at(-1)?.items[0].label, '$(pass-filled) garden');
});

test('"Add a brain" offers the repair too, and says when it is not possible', async () => {
  const { run } = await start(await folder({}));
  ui.button = (message, [first]) => (message.startsWith("This brain can't") ? first : undefined);
  const garden = await folder({ 'BRAIN.md': '' });
  await addBrain(run, garden, 'garden', 'What grows where');
  await until(() => ui.messages.length === 2);
  assert.deepEqual(ui.messages.splice(0), [`This brain can't be used yet: ${HEADER}.`, 'Connected the brain garden. BRAIN.md has a new header, and its other text is as it was. New in the folder: inbox/, raw/, wiki/, wiki/index.md. It has no pages yet: chats read the Markdown files in its wiki folder.']);

  const text = '# Attic\n\nSome text\n\nlocal-only: true\n';
  const attic = await folder({ 'BRAIN.md': text });
  await addBrain(run, attic, 'attic');
  await until(() => ui.messages.length === 2);
  assert.deepEqual(ui.messages.splice(1), ["AutomCode can't repair this brain, because its other text is in the way: BRAIN.md has a local-only without the name of a tag, such as private. Nothing was changed."]);
  assert.deepEqual([await readdir(attic), await readFile(path.join(attic, 'BRAIN.md'), 'utf8'), Object.keys(config.user['automcode.brains'] as object)], [['BRAIN.md'], text, [garden]]);
});

/** Runs "Add a brain" on a folder, with these answers to the three questions. */
async function addBrain(run: (command: string) => Promise<unknown>, dir: string, name = 'kitchen', about = 'Recipes', tag: typeof ui.input = () => ''): Promise<void> {
  ui.open = () => [Uri.file(dir)];
  ui.input = (o) => (o.title?.includes('1 of 3') ? name : o.title?.includes('2 of 3') ? about : tag(o));
  const shown = quickPicks.length;
  await run('automcode.brains');
  quickPicks[shown].accept('$(add) Add a brain…');
}

test('"Add a brain" asks for the tag of private notes, and says how many pages have it', async () => {
  const notes = await folder({ 'wiki/Router.md': '# Router\n', 'wiki/Login.md': '---\ntags: [Privat]\n---\n', 'wiki/Doctor.md': 'At nine #privat/health\n', 'wiki/Dentist.md': '#health #privately\n' });
  const { run } = await start(await folder({}));
  const asked: Parameters<typeof ui.input>[0][] = [];
  let answer: string | undefined;
  const add = (dir = notes): Promise<void> => addBrain(run, dir, path.basename(dir), 'My notes', (o) => (asked.push(o), answer));

  // a tag that sounds like it is only a start. Closing the question leaves everything as it is
  await add();
  await until(() => asked.length === 1);
  await new Promise((r) => setTimeout(r, 50));
  const never = 'Notes with this tag never go to a model outside your network.';
  assert.deepEqual([asked[0].title, asked[0].value, asked[0].prompt], ['AutomCode: New Brain (3 of 3)', 'privat', `${never} 2 pages stay in your network.`]);
  assert.deepEqual([await readdir(notes), config.user['automcode.brains'], ui.messages], [['wiki'], undefined, []]);

  // the number follows what the user types, and what can't be a tag doesn't pass
  const check = asked[0].validateInput as (v: string) => unknown;
  const says = { privat: '2 pages stay in your network.', health: '1 page stays in your network.', '#privat, Health': '3 pages stay in your network.', private: 'No page has it yet.', '': 'Without a tag, every page can go to the model you use.' };
  for (const [typed, message] of Object.entries(says)) assert.deepEqual(check(typed), { message, severity: 1 }, typed);
  for (const typed of ['true', 'what?']) assert.equal(check(typed), 'The name of a tag, such as private. Several: private, health');

  answer = '#privat, Health';
  await add();
  await until(() => ui.messages.length === 1);
  assert.equal(ui.messages.shift(), `Connected the brain ${path.basename(notes)} with 4 pages. 3 stay in your network. New in the folder: inbox/, raw/, BRAIN.md, wiki/index.md.`);
  assert.match(await readFile(path.join(notes, 'BRAIN.md'), 'utf8'), /\nlocal-only: privat, health\n---\n/);

  // without such a tag nothing is put in
  await add(await folder({ 'wiki/Soup.md': '#privately\n' }));
  await until(() => ui.messages.length === 1);
  assert.deepEqual([asked[2].value, asked[2].prompt], ['', `${never} ${says['']}`]);
});

test("a brain that can't be created is in the output channel with its reason, and in the problem log without its path", async () => {
  const dir = await folder({ inbox: 'a file where the folder has to go\n' });
  const { run } = await start(await folder({}));
  await addBrain(run, dir);
  await until(() => ui.messages.length === 1);
  assert.match(ui.messages[0], /^Couldn't create the brain in .+: EEXIST/);
  assert.deepEqual([ui.warned, config.user['automcode.brains']], [ui.messages, undefined]);
  await deactivate();
  assert.deepEqual(await noted(), [`command · ${VERSIONS}\nError EEXIST mkdir`]);
});

// ---------- folders on a network share ----------

const asks = (server: string): string =>
  `VS Code blocks files on the server ${server} until you allow it.\nAllow it only if you trust this server. AutomCode then adds ${server} to the VS Code setting security.allowedUNCHosts, which counts for all extensions.`;
const ASKS = asks('localhost');
const RESTART = 'VS Code opens files on localhost in an editor only after you restart it. AutomCode can use them already.';

test('"Add a brain" on a network share asks once whether to allow its server, and then goes on', { skip: NO_SHARE }, async (t) => {
  const local = await folder({ 'raw/soup.md': 'my soup\n' });
  const [kitchen, garden] = [asShare(local), asShare(await folder({}))];
  const allowed = blockServers(t);
  const { run } = await start(await folder({}));
  config.user['security.allowedUNCHosts'] = ['Other'];
  const state = (): unknown[] => [ui.messages.splice(0), config.user['security.allowedUNCHosts'], Object.keys((config.user['automcode.brains'] as object) ?? {})];

  // Cancel leaves everything as it is
  await addBrain(run, kitchen);
  await until(() => ui.messages.length === 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([...state(), await readdir(local)], [[ASKS], ['Other'], [], ['raw']]);

  ui.button = (message, [first]) => (message === ASKS ? first : undefined);
  await addBrain(run, kitchen);
  await until(() => ui.messages.length === 2);
  assert.deepEqual(state(), [[ASKS, 'Connected the brain kitchen. New in the folder: inbox/, wiki/, BRAIN.md, wiki/index.md. It has no pages yet: chats read the Markdown files in its wiki folder.'], ['Other', 'localhost'], [kitchen]]);
  assert.deepEqual([...allowed], ['other', 'localhost'], 'this process has it at once, without a restart');
  await addBrain(run, garden, 'garden');
  await until(() => ui.messages.length === 1);
  assert.match(ui.messages[0], /^Connected the brain garden\./, 'the server is not asked about again');
});

test('a server that VS Code still blocks after the user allowed it needs a restart, and no brain is added', async (t) => {
  const allowed = blockServers(t);
  allowed.add = () => allowed; // a list that can't be changed
  const { run } = await start(await folder({}));
  ui.button = (_message, [first]) => first;
  await addBrain(run, '\\\\locked\\notes\\kitchen');
  await until(() => ui.messages.length === 2);
  assert.deepEqual(ui.messages, [asks('locked'), 'VS Code allows locked once it has started again. Close all its windows, open it, and try again.']);
  assert.deepEqual([config.user['security.allowedUNCHosts'], config.user['automcode.brains']], [['locked'], undefined]);
});

test('a click on a brain that VS Code blocks asks for its server, and its files open in an editor after a restart', { skip: NO_SHARE }, async (t) => {
  const homelab = asShare(await folder({ 'BRAIN.md': '---\nname: homelab\ndescription: My servers\n---\n', 'wiki/Router.md': '# Router\n' }));
  blockServers(t);
  const { run, page, posted } = await start(await folder({}));
  config.user['automcode.brains'] = { [homelab]: false };
  const row = () => quickPicks.at(-1)?.items.map((i) => [i.label, i.description])[0];
  const blocked = [`$(warning) ${path.basename(homelab)}`, "isn't used: VS Code blocks the server localhost until you allow it"];
  await run('automcode.brains');
  assert.deepEqual(row(), blocked);
  quickPicks[0].press(blocked[0]);
  await until(() => ui.messages.length === 1);
  await run('automcode.brains');
  assert.deepEqual([ui.messages.splice(0), opened()], [[ASKS], []], 'its BRAIN.md asks too, and Cancel opens nothing');
  quickPicks[1].accept(blocked[0]);
  await until(() => quickPicks[2]?.items.length > 0);
  assert.deepEqual([ui.messages.splice(0), row(), config.user['automcode.brains']], [[ASKS], blocked, { [homelab]: false }], 'after Cancel, the list is there again');
  ui.button = (_message, [first]) => first;
  quickPicks[2].accept(blocked[0]);
  await until(() => quickPicks[3]?.items.length > 0);
  assert.deepEqual([ui.messages.splice(0), row()], [[ASKS], ['$(pass-filled) homelab', 'on · 1 page · 1 not in the index']]);

  // its pages can be read from now on, but the editors belong to another process of VS Code
  t.mock.method(window, 'showTextDocument', async () => {
    throw new Error("cannot open file://localhost/x. Detail: Unable to read file 'x' (Unknown (FileSystemError): UNC host 'localhost' access is not allowed. Please update the 'security.allowedUNCHosts' setting if you want to allow this host.)");
  });
  quickPicks[3].press('$(pass-filled) homelab');
  await until(() => ui.messages.length === 1);
  page.receive({ type: 'send', text: 'read brains/homelab/wiki/Router.md', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  const read = posted.flatMap((m) => (m.type === 'itemUpdate' && m.item.kind === 'tool' ? [m.item] : [])).at(-1);
  assert.deepEqual([read?.title, read?.state], ['Read brains/homelab/wiki/Router.md', 'done']);
  page.receive({ type: 'openFile', path: read?.path });
  await until(() => ui.messages.length === 2);
  assert.deepEqual(ui.messages, [RESTART, RESTART]);
});

test('servers that the user has allowed count from the start and after each change, but not those of a workspace', async (t) => {
  const allowed = blockServers(t);
  await start(await folder({}), true, async () => {
    config.user['security.allowedUNCHosts'] = ['NAS'];
    config.workspace['security.allowedUNCHosts'] = ['from-a-workspace'];
  });
  assert.deepEqual([...allowed], ['nas']);
  await workspace.getConfiguration('security').update('allowedUNCHosts', ['NAS', 'other'], ConfigurationTarget.Global);
  assert.deepEqual([...allowed], ['nas', 'other']);
  await workspace.getConfiguration('security').update('allowedUNCHosts', 'broken', ConfigurationTarget.Global);
  assert.deepEqual([...allowed], ['nas', 'other']);
});

// ---------- the problem log ----------

/** The entries of the problem log, without the time. */
const noted = async (): Promise<string[]> => (await readFile(problemsFile(homeFolder()), 'utf8')).trimEnd().split('\n\n').slice(1).map((e) => e.replace(/^.{16} UTC · /, ''));
const VERSIONS = `AutomCode 1.2.3 · VS Code 1.151.1 · ${process.platform} ${release()} ${process.arch}`;
/** What the page sends for an error in its own code. */
const pageError = { type: 'problem', error: { name: 'TypeError', message: "reading 'my secret' is not a function", stack: "TypeError: reading 'my secret' is not a function\n    at render (https://page/dist/webview.js:3:4)" } };

test('errors of the chat page, of a command and in the background are noted with the versions, and VS Code still gets them', async () => {
  const listeners = () => [...process.listeners('unhandledRejection'), ...process.listeners('uncaughtExceptionMonitor')] as ((e: unknown) => void)[];
  const before = listeners();
  const { page, run } = await start(await folder({}));
  page.receive(pageError);
  const nasty = {
    type: 'setAuto',
    get auto(): boolean {
      throw new RangeError('a defect');
    },
    get path(): string {
      throw new TypeError('a defect');
    },
  };
  assert.throws(() => page.receive(nasty), /a defect/);
  await assert.rejects(run('automcode.unpin', nasty), /a defect/);

  // all extensions share these events
  const [rejected, thrown] = listeners().filter((l) => !before.includes(l));
  const at = (extension: string, line: number): Error => Object.assign(new Error('x is not iterable'), { stack: `Error: x is not iterable\n\tat work (c:\\ext\\${extension}\\dist\\extension.js:${line}:1)` });
  const own = path.basename(process.cwd());
  rejected(at(own, 1));
  thrown(at(own, 2));
  rejected(at('acme.other-1.0.0', 3));
  await deactivate();
  assert.deepEqual(await noted(), [
    `chat page · ${VERSIONS}\nTypeError: … is not a function\n  at render (webview.js:3:4)`,
    `page message · ${VERSIONS}\nRangeError`,
    `command · ${VERSIONS}\nTypeError`,
    `background · ${VERSIONS}\nError: … is not iterable\n  at work (extension.js:1:1)`,
    `background · ${VERSIONS}\nError: … is not iterable\n  at work (extension.js:2:1)`,
  ]);
  for (const s of running.splice(0)) s.dispose();
  assert.deepEqual(listeners(), before);
});

test('what is older than automcode.cache.keep goes when AutomCode starts, but never a chat, and a typing error deletes nothing', async () => {
  const ago = (days: number): Date => new Date(Date.now() - days * 24 * 3600 * 1000);
  const AGES = [5, 20, 100];
  /** Starts with something of each age and kind. Returns the ages that are left, when it is as expected or after five seconds. */
  const left = async (keep: string | undefined, expected: number[]): Promise<Record<string, number[]>> => {
    const root = await folder({});
    await start(root, true, async () => {
      if (keep !== undefined) config.user['automcode.cache.keep'] = keep;
      for (const days of AGES) {
        const id = `${String(days).padStart(8, '0')}-0000-4000-8000-000000000000`;
        const project = projectFolder(homeFolder(), root);
        for (const at of [path.join(cacheFolder(homeFolder()), 'scripts', id), path.join(cacheFolder(homeFolder()), 'checkpoints', id), path.join(project, 'chats', id), path.join(project, 'transcripts', id)]) {
          await mkdir(at, { recursive: true });
          await utimes(at, ago(days), ago(days));
        }
      }
      const entries = AGES.map((days) => `${ago(days).toISOString().slice(0, 16).replace('T', ' ')} UTC · undo · ${days} days\nError\n`);
      await mkdir(path.dirname(problemsFile(homeFolder())), { recursive: true });
      await writeFile(problemsFile(homeFolder()), entries.reverse().join('\n'));
    });
    const ages = (...at: string[]): number[] => readdirSync(path.join(homeFolder(), ...at)).filter((name) => /^\d{8}-/.test(name)).map((name) => Number(name.slice(0, 8)));
    const project = path.relative(homeFolder(), projectFolder(homeFolder(), root));
    const now = (): Record<string, number[]> => ({
      scripts: ages('cache', 'scripts'),
      checkpoints: ages('cache', 'checkpoints'),
      problems: [...readFileSync(problemsFile(homeFolder()), 'utf8').matchAll(/(\d+) days$/gm)].map((m) => Number(m[1])).reverse(),
      chats: ages(project, 'chats'),
      transcripts: ages(project, 'transcripts'),
    });
    await until(() => [now().scripts, now().checkpoints, now().problems].every((kind) => String(kind) === String(expected))).catch(() => undefined);
    return now();
  };
  const all = { chats: AGES, transcripts: AGES };
  assert.deepEqual(await left(undefined, [5]), { scripts: [5], checkpoints: [5], problems: [5], ...all }, 'two weeks');
  assert.deepEqual(await left('4W', [5, 20]), { scripts: [5, 20], checkpoints: [5, 20], problems: [5, 20], ...all });
  assert.deepEqual(ui.warned, []);
  assert.deepEqual(await left('6 months', AGES), { scripts: AGES, checkpoints: AGES, problems: AGES, ...all });
  assert.deepEqual(ui.warned, ['Nothing old is deleted: "automcode.cache.keep" has to be a number and D, W or M, such as 10D, 2W or 3M.']);
});

test('"Report a Problem" switches the diagnostic mode on, and then hands on what happened in the chat, without GitHub', async () => {
  const { page, run, last } = await start(await folder({}));
  ui.button = () => 'Switch On Diagnostic Mode';
  await run('automcode.reportProblem');
  assert.equal(config.user['automcode.diagnostics'], true);
  page.receive({ type: 'send', text: 'hello', mode: 'ask' });
  await until(() => last('busy')?.busy === false);
  const offered: string[] = [];
  ui.pick = (items) => (offered.push(...items.map((i) => i.label)), items[0]);
  ui.ran = [];
  ui.button = () => 'Copy Path';
  await run('automcode.reportProblem');
  assert.deepEqual(offered, ['This chat, step by step', "AutomCode's own problems"]);
  const [[open, file], [copy, text]] = ui.ran.map((step) => step.map((x) => (x instanceof Uri ? x.fsPath : x)));
  assert.deepEqual([open, copy, text], ['showTextDocument', 'copy', file]);
  assert.equal(path.dirname(String(file)), path.dirname(problemsFile(homeFolder())));
  assert.match(await readFile(String(file), 'utf8'), /^# AutomCode diagnostics\n\nAutomCode 1\.2\.3 · VS Code [\s\S]*The user wrote:\n```text\nhello/);
  assert.equal(ui.ran.length, 2, 'nothing opens in the browser');
});

test('after a restart of VS Code, "Report a Problem" has the earlier chats too, and a deleted chat takes its file along', async () => {
  const root = await folder({});
  const first = await start(root, true, async () => void (config.user['automcode.diagnostics'] = true));
  const home = process.env.LOCALAPPDATA;
  const done = (): number => first.posted.filter((m) => m.type === 'busy' && !m.busy).length;
  for (const [text, mode] of [['Why does $(Get-Date) fail?', 'diag'], ['two', 'ask']]) {
    const before = done();
    first.page.receive({ type: 'send', text, mode });
    await until(() => done() > before);
    first.page.receive({ type: 'newChat' });
  }
  await deactivate();
  for (const s of running.splice(0)) s.dispose();

  // the diagnostic mode is off again, and a new chat is open
  const { page, run } = await start(root, true, async () => void (process.env.LOCALAPPDATA = home));
  const files = (): string[] => readdirSync(path.dirname(problemsFile(homeFolder()))).filter((f) => f.startsWith('chat-'));
  assert.equal(files().length, 2);
  let offered: string[][] = [];
  /** The rows of the list, of which the last one is picked, and what the command did then. */
  const report = async (): Promise<unknown[][]> => {
    offered = [];
    ui.ran = [];
    ui.pick = (items) => ((offered = items.map((i) => [i.label, String(i.description ?? '').replace(/\d\d:\d\d$/, 'HH:MM')])), items.at(-1));
    ui.button = () => 'Copy Path';
    await run('automcode.reportProblem');
    return ui.ran.map((step) => step.map((x) => (x instanceof Uri ? x.fsPath : x)));
  };
  const [[open, file], [copy, copied]] = await report();
  const earliest = ['Why does \\$(Get-Date) fail?', 'Diag · today HH:MM'];
  assert.deepEqual(offered, [["AutomCode's own problems", ''], ['Earlier chats, step by step', ''], ['two', 'Ask · today HH:MM'], earliest]);
  assert.deepEqual([open, copy, copied], ['showTextDocument', 'copy', file]);
  assert.match(await readFile(String(file), 'utf8'), /The user wrote:\n```text\nWhy does \$\(Get-Date\) fail\?/);

  page.receive({ type: 'showHistory' });
  await until(() => quickPicks.length === 1);
  quickPicks[0].press('two');
  await until(() => quickPicks[0].items.length === 1);
  quickPicks[0].hide();
  assert.deepEqual(files(), [path.basename(String(file))]);
  await report();
  assert.deepEqual(offered.slice(2), [earliest]);
});

test('the problem log of an older version moves into the folder of the logs, next to what is there', async () => {
  const old = (): string => path.join(cacheFolder(homeFolder()), 'problems.log');
  const entry = (text: string): string => `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · undo · ${text}\nError\n`;
  await start(await folder({}), true, async () => {
    await mkdir(path.dirname(problemsFile(homeFolder())), { recursive: true });
    await writeFile(old(), entry('old'));
    await writeFile(problemsFile(homeFolder()), entry('new'));
  });
  await until(() => !existsSync(old()));
  const log = await readFile(problemsFile(homeFolder()), 'utf8');
  assert.match(log, /undo · old/);
  assert.match(log, /undo · new/);
});

test('"Report a Problem" opens the log first; then it copies what the user left of it and opens a new issue, or shows the file', async () => {
  const { page, run } = await start(await folder({}));
  const file = problemsFile(homeFolder());
  /** what the command did, when the user presses this button */
  const report = async (button?: string): Promise<unknown[][]> => {
    ui.ran = [];
    ui.button = () => {
      ui.ran.push(['asked']);
      return button;
    };
    await run('automcode.reportProblem');
    return ui.ran.map((step) => step.map((x) => (x instanceof Uri ? x.fsPath : x)));
  };
  const issue = ['openExternal', 'https://example.com/issues/new'];
  const questions = `**What did you do, and what happened?**\n\n\n**Which LLM server and which model?** (only if you want to name them)\n\n\n**Versions**\n${VERSIONS}\n`;
  assert.deepEqual(await report('Report on GitHub'), [['asked'], ['copy', questions], issue], 'nothing was noted yet');
  assert.match(ui.messages.at(-1) ?? '', /^AutomCode has noted no problem of its own\..*Everyone can see an issue\.$/);

  page.receive(pageError);
  const [open, asked, [copy, text], link] = await report('Report on GitHub');
  assert.deepEqual([open, asked, copy, link], [['showTextDocument', file], ['asked'], 'copy', issue]);
  assert.equal(text, `${questions}\n**Problem log**\n\`\`\`text\n${(await readFile(file, 'utf8')).trim()}\n\`\`\`\n`);
  assert.doesNotMatch(String(text), /secret/);
  assert.match(ui.messages.at(-1) ?? '', /^Read the file first, and delete what you don't want to hand on\..*Everyone can see an issue\.$/);
  assert.deepEqual(await report('Show in Folder'), [['showTextDocument', file], ['asked'], ['revealFileInOS', file]]);
  assert.deepEqual(await report(), [['showTextDocument', file], ['asked']], 'closing the message does nothing');

  ui.edited = 'only this';
  assert.match(String((await report('Report on GitHub'))[2][1]), /```text\nonly this\n```\n$/);
  // GitHub takes 65,536 characters: the latest ones, from the start of an entry
  ui.edited = Array.from({ length: 2000 }, (_, i) => `entry ${i}\n${'x'.repeat(40)}`).join('\n\n');
  const long = String((await report('Report on GitHub'))[2][1]);
  assert.ok(long.length > 59_000 && long.length < 65_536, String(long.length));
  assert.match(long, /```text\nentry \d+\nx{40}\n\nentry[\s\S]*entry 1999\nx{40}\n```\n$/);
});
