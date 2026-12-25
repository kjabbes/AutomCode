import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import type { ExtensionContext } from 'vscode';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { modeFile } from '../src/agent/prompts';
import { listChats } from '../src/chat/saved';
import { activate, deactivate } from '../src/extension';
import { homeFolder, projectFolder, skillsFolder } from '../src/home';
import { chatsDir } from '../src/transcript/location';
import { clock, day } from '../src/transcript/slug';
import type { HostToView } from '../src/ui/protocol';
import { config, events, quickPicks, registered, reset, ui, Uri, webviews, webviewView, workspace } from './fake/vscode';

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
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Starts the extension on the mock server in a window with `root`, and opens the chat. */
async function start(root: string, trusted = true) {
  reset(root);
  // homeFolder() follows it: the tests must never write into the real folder of this user
  process.env.LOCALAPPDATA = await folder({});
  workspace.isTrusted = trusted;
  // a configured server, so the search never asks a real one on this PC
  config.user['automcode.server.url'] = mock.url;
  const kept = new Map<string, string>();
  activate({
    secrets: { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v) },
    globalStorageUri: Uri.file(await folder({})),
    extensionUri: Uri.file(process.cwd()),
    extension: { id: 'publisher.automcode' },
    subscriptions: running,
  } as unknown as ExtensionContext);
  const page = webviewView('automcode.chatSecondary');
  webviews.get('automcode.chatSecondary')?.resolveWebviewView(page.view);
  const posted = page.posted as HostToView[];
  page.receive({ type: 'ready' });
  const last = <T extends HostToView['type']>(type: T) => posted.filter((m): m is Extract<HostToView, { type: T }> => m.type === type).at(-1);
  await until(() => last('status')?.status.state === 'connected');
  const run = (command: string, ...args: unknown[]) => Promise.resolve(registered.get(command)?.(...(args as never[])));
  /** how often the page got another chat, a new or an earlier one */
  const cleared = (): number => posted.filter((m) => m.type === 'cleared').length;
  return { page, posted, last, run, cleared };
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
  const { page, posted, run, cleared } = await start(root);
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
  assert.deepEqual(ui.ran.at(-1)?.slice(2), [{ useTrash: true }]);
  assert.equal((await readdir(path.join(projectFolder(homeFolder(), root), 'transcripts'))).length, 3, 'its transcript stays');
  const focused = (): boolean => ui.ran.some(([what]) => what === 'automcode.chatSecondary.focus');
  assert.equal(focused(), false);
  list.accept('Why does \\$(Get-Date) fail?');
  await until(focused);
  const thread = posted.slice(posted.map((m) => m.type).lastIndexOf('cleared')).flatMap((m) => (m.type === 'itemAdd' ? [m.item] : []));
  assert.equal(thread[0].kind === 'user' && thread[0].text, 'Why does $(Get-Date) fail?');

  // the command shows the same list, without the open chat; Esc changes nothing, and the last row takes the list with it
  const before = cleared();
  const shown = run('automcode.chatHistory');
  await until(() => quickPicks.length === 2);
  assert.deepEqual(quickPicks[1].items.map((i) => i.label), ['three']);
  quickPicks[1].hide();
  await shown;
  assert.equal(cleared(), before);
  const again = run('automcode.chatHistory');
  await until(() => quickPicks.length === 3);
  quickPicks[2].press('three');
  await again;
  assert.deepEqual([quickPicks[2].items, quickPicks[2].shown], [[], false]);
});

test('a chat that is gone by the time it is picked or deleted says so, and the open chat stays', async () => {
  const root = await folder({});
  const { page, posted, run, cleared } = await start(root);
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
  const before = cleared();
  quickPicks[0].accept('one');
  await shown;
  assert.equal(ui.messages[1], "Couldn't open this chat: its file is gone. Another window may have opened it.");
  assert.equal(cleared(), before);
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

test('a model given to Diag and a hidden model reach the header at once', async () => {
  const { last, run } = await start(await folder({}));
  const pick = (...labels: string[]): void => {
    ui.pick = (items) => {
      const label = labels.shift();
      return items.find((i) => i.label === label);
    };
  };
  pick('Diag', 'mock-small:3b');
  await run('automcode.assignModels');
  await until(() => last('status')?.status.routes?.diag?.model === 'mock-small:3b');
  assert.deepEqual([last('status')?.status.routes?.diag?.routed, last('status')?.status.routes?.build?.model], [true, 'mock-coder:7b']);

  pick('$(eye-closed) Hide mock-coder:7b', 'Let AutomCode choose');
  await run('automcode.manageLlms');
  await until(() => last('status')?.status.model === 'mock-small:3b');
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-coder:7b']);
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
  const root = await folder({ 'z/last.txt': '' });
  await mkdir(path.join(root, 'a'));
  await Promise.all(Array.from({ length: 5000 }, (_, i) => mkdir(path.join(root, 'a', String(i)))));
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
  await until(() => quickPicks[0]?.shown);
  const [list] = quickPicks;
  const rows = () => list.items.map((i) => [i.label, i.description, i.detail]);
  const other = [
    [`$(warning) ${path.basename(noBrain)}`, "isn't used: it has no BRAIN.md", noBrain],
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
  const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

  // a folder that is a brain already is only connected
  await add(homelab);
  await until(() => ui.messages.length === 1);
  assert.equal(ui.messages.shift(), 'Connected the brain homelab with 1 page. New in the folder: inbox/, raw/, wiki/index.md, wiki/log.md.');

  // closing a question leaves everything as it is
  await add(undefined);
  await add(kitchen);
  await add(kitchen, (o) => (o.title?.includes('1 of 2') ? 'kitchen' : undefined));
  await quiet();
  assert.deepEqual([config.user['automcode.brains'], await readdir(kitchen), ui.messages], [{ [homelab]: true }, ['raw'], []]);

  const problems: unknown[] = [];
  await add(kitchen, (o) => {
    if (!o.title?.includes('1 of 2')) return 'Recipes: what worked';
    const check = o.validateInput as (v: string) => string | undefined;
    problems.push(o.value, check('my kitchen'), check('HomeLab'), check('kitchen'));
    return ' kitchen ';
  });
  await until(() => ui.messages.length === 1);
  assert.deepEqual(problems, [path.basename(kitchen), 'Letters, digits, - and _, at most 40', 'Another brain has this name', undefined]);
  assert.equal(ui.messages.shift(), 'Connected the brain kitchen. New in the folder: inbox/, wiki/, BRAIN.md, wiki/index.md, wiki/log.md. It has no pages yet: chats read the Markdown files in its wiki folder.');
  assert.deepEqual(config.user['automcode.brains'], { [homelab]: true, [kitchen]: true });
  assert.match(await readFile(path.join(kitchen, 'BRAIN.md'), 'utf8'), /^---\nname: kitchen\ndescription: "Recipes: what worked"\n/);
  assert.equal(await readFile(path.join(kitchen, 'raw', 'soup.md'), 'utf8'), 'my soup\n');

  // a BRAIN.md that can't be used is never written over
  const broken = await folder({ 'BRAIN.md': '---\nname: x\ndescription: y\nlocal-only: true\n---\n' });
  ui.button = (_message, [first]) => first;
  await add(broken);
  await until(() => opened().length > 0);
  assert.deepEqual([ui.messages, opened()], [["This brain can't be used yet: BRAIN.md: local-only needs the name of a tag, such as private."], [path.join(broken, 'BRAIN.md')]]);
  assert.deepEqual([await readdir(broken), Object.keys(config.user['automcode.brains'] as object)], [['BRAIN.md'], [homelab, kitchen]]);
});
