import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import type { ExtensionContext } from 'vscode';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { modeDocument } from '../src/agent/prompts';
import { activate, deactivate } from '../src/extension';
import type { HostToView } from '../src/ui/protocol';
import { config, contentProviders, events, quickPicks, registered, reset, ui, Uri, webviews, webviewView, workspace } from './fake/vscode';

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
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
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
  return { page, posted, last, run };
}

test('every contributed command is registered, and the chat page gets the state', async () => {
  const { posted, page } = await start(await folder({}));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { contributes: { commands: { command: string }[] } };
  assert.deepEqual([...registered.keys()].sort(), pkg.contributes.commands.map((c) => c.command).sort());
  assert.equal(posted[0].type, 'snapshot');
  assert.match(page.view.webview.html, /Content-Security-Policy/);
});

test('a message from the chat page is answered, and closing the window finishes its transcript', async () => {
  const root = await folder({ 'a.txt': 'x\n' });
  const { page, posted } = await start(root);
  page.receive({ type: 'send', text: 'hello there', mode: 'ask' });
  await until(() => posted.some((m) => m.type === 'busy' && !m.busy));
  await deactivate();
  const dir = path.join(root, '.automcode', 'transcripts');
  const [file] = await readdir(dir);
  assert.match(await readFile(path.join(dir, file), 'utf8'), /hello there[\s\S]*mock reply/);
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

test('the slash menu has the built-in skills, then also those of the folder that was chosen; the file picker lists none', async () => {
  const skills = await folder({ 'git-review/SKILL.md': '---\nname: git-review\ndescription: Reviews a git diff.\n---\nCheck the diff.\n' });
  const { page, last, run } = await start(await folder({ 'src/app.ts': '' }));
  const names = () => last('skills')?.skills.list.map((s) => s.name);
  page.receive({ type: 'listSkills' });
  await until(() => last('skills') !== undefined);
  assert.equal(last('skills')?.skills.folder, 'unset');
  assert.deepEqual(names(), ['windows-service-check']);

  // the dialog was closed: nothing changes
  page.receive({ type: 'chooseSkillsFolder' });
  await until(() => ui.dialogs === 1);
  assert.equal(config.user['automcode.skills.folder'], undefined);
  assert.equal(last('itemAdd'), undefined);

  ui.folder = skills;
  page.receive({ type: 'chooseSkillsFolder' });
  await until(() => last('itemAdd') !== undefined);
  assert.equal(config.user['automcode.skills.folder'], skills);
  assert.equal(last('skills')?.skills.folder, 'read');
  assert.deepEqual(names(), ['git-review', 'windows-service-check']);
  const item = last('itemAdd')?.item;
  assert.ok(item?.kind === 'notice' && item.entries?.some((e) => e.name === 'git-review'), 'the chat shows what the folder holds');

  void run('automcode.pickFiles');
  await until(() => quickPicks[0]?.busy === false);
  assert.deepEqual(quickPicks[0].items.map((i) => i.label), ['src/', 'src/app.ts']);
  quickPicks[0].hide();
});

test('a name in /skills opens your SKILL.md as a file, and a mode or a built-in skill as a read-only text', async () => {
  const skills = await folder({ 'git-review/SKILL.md': '---\nname: git-review\ndescription: Reviews a git diff.\n---\nCheck the diff.\n' });
  const { page } = await start(await folder({}));
  config.user['automcode.skills.folder'] = skills;
  const opened = () => ui.ran.filter(([what]) => what === 'showTextDocument').map(([, where]) => where);
  const open = async (name: string): Promise<void> => {
    const before = opened().length + ui.messages.length;
    page.receive({ type: 'openInstructions', name });
    await until(() => opened().length + ui.messages.length > before);
  };
  await open('git-review');
  await open('diag');
  await open('windows-service-check');
  assert.deepEqual(opened(), [path.join(skills, 'git-review', 'SKILL.md'), '/diag.md', '/windows-service-check.md']);
  const text = (name: string) => contentProviders.get('automcode-instructions')?.provideTextDocumentContent(Uri.from({ scheme: 'automcode-instructions', path: `/${name}.md` }));
  assert.equal(await text('diag'), modeDocument('diag'));
  assert.equal(await text('windows-service-check'), readFileSync('examples/skills/windows-service-check/SKILL.md', 'utf8'));
  // the page can name nothing else
  await open('../../package.json');
  assert.equal(opened().length, 3);
  assert.match(ui.messages.at(-1) ?? '', /isn't there any more/);
});
