import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';

interface Manifest {
  engines: { vscode: string };
  devDependencies: Record<string, string>;
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
    keybindings?: { command: string; when?: string }[];
    views: Record<string, { id: string; type?: string; when?: string }[]>;
    viewsContainers: Record<string, { id: string }[]>;
    viewsWelcome?: { view: string; contents: string; when?: string }[];
    configuration: { properties: Record<string, { default?: unknown; scope?: string; enum?: string[] }> };
  };
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const props = pkg.contributes.configuration.properties;

test('the default command lists in package.json match the code', () => {
  assert.deepEqual(props['automcode.auto.safeCommands'].default, DEFAULT_SAFE_COMMANDS);
  assert.deepEqual(props['automcode.auto.deniedCommands'].default, DEFAULT_DENIED_COMMANDS);
});

test('settings that could widen access are machine-scoped, so a workspace cannot set them', () => {
  // transcripts.folder too: a workspace must not send transcripts somewhere else
  for (const key of ['servers', 'server.url', 'server.apiStyle', 'network.allowedHosts', 'auto.scope', 'auto.safeCommands', 'auto.deniedCommands', 'exec.shell', 'transcripts.folder']) {
    assert.equal(props[`automcode.${key}`]?.scope, 'machine', key);
  }
});

test('automcode.models has a model per mode and one for summaries, and nothing else', () => {
  const models = props['automcode.models'] as { properties?: Record<string, unknown> };
  assert.deepEqual(Object.keys(models.properties ?? {}).sort(), ['ask', 'build', 'diag', 'plan', 'summary']);
});

test('the server entry schema lists every field the code reads', () => {
  const items = (props['automcode.servers'] as { items?: { properties?: Record<string, unknown> } }).items;
  assert.deepEqual(Object.keys(items?.properties ?? {}).sort(), ['apiStyle', 'contextWindow', 'model', 'name', 'temperature', 'url']);
  const src = readFileSync('src/providers/servers.ts', 'utf8');
  for (const field of Object.keys(items?.properties ?? {})) assert.match(src, new RegExp(`o\\.${field}\\b`), field);
});

test('every contributed command is registered, and every menu entry is a command', () => {
  const src = readFileSync('src/extension.ts', 'utf8');
  const commands = pkg.contributes.commands.map((c) => c.command);
  for (const c of commands) assert.ok(src.includes(`registerCommand('${c}'`), c);
  for (const [menu, entries] of Object.entries(pkg.contributes.menus)) {
    for (const e of entries) assert.ok(commands.includes(e.command), `${menu}: ${e.command}`);
  }
  for (const k of pkg.contributes.keybindings ?? []) assert.ok(commands.includes(k.command), `keybinding: ${k.command}`);
});

/** The ID of the view that keeps the Activity Bar icon while the chat is on the right. */
function launcherId(): string {
  const id = /launcherId = '([\w.]+)'/.exec(readFileSync('src/ui/view.ts', 'utf8'))?.[1];
  assert.ok(id, 'ChatView.launcherId');
  return id;
}

/** Whether a view with this `when` clause shows for a value of automcode.location. */
function shows(when: string | undefined, location: string): boolean {
  const m = /^config\.automcode\.location (==|!=) (\w+)$/.exec(when ?? '');
  assert.ok(m, `unexpected when clause: ${when}`);
  return m[1] === '==' ? location === m[2] : location !== m[2];
}

/** The view IDs a source file declares as `{ primarySideBar: '…', secondarySideBar: '…' }` after `name`. */
function viewIds(file: string, name: string): [string, string] {
  const src = readFileSync(file, 'utf8');
  const m = /primarySideBar: '([\w.]+)', secondarySideBar: '([\w.]+)'/.exec(src.slice(src.indexOf(name)));
  assert.ok(m, `${file}: ${name}`);
  return [m[1], m[2]];
}

test('the chat and the Focus view exist once per side bar, and automcode.location shows one pair', () => {
  const { views, viewsContainers } = pkg.contributes;
  assert.deepEqual(viewsContainers.activitybar.map((c) => c.id), ['automcode']);
  assert.deepEqual(viewsContainers.secondarySidebar.map((c) => c.id), ['automcode-secondary']);
  const [chatLeft, chatRight] = viewIds('src/ui/view.ts', 'viewIds');
  const [focusLeft, focusRight] = viewIds('src/ui/focusView.ts', 'FOCUS_VIEW_IDS');
  const left = 'config.automcode.location == primarySideBar';
  const right = 'config.automcode.location != primarySideBar';
  assert.deepEqual(views.automcode.map((v) => [v.id, v.type ?? 'tree', v.when]), [
    [chatLeft, 'webview', left],
    [focusLeft, 'tree', left],
    [launcherId(), 'tree', right],
  ]);
  assert.deepEqual(views['automcode-secondary'].map((v) => [v.id, v.type ?? 'tree', v.when]), [
    [chatRight, 'webview', right],
    [focusRight, 'tree', right],
  ]);
  // anything but primarySideBar means the Secondary Side Bar, in the when clauses and in the code
  assert.equal(props['automcode.location'].default, 'secondarySideBar');
  assert.deepEqual(props['automcode.location'].enum, ['secondarySideBar', 'primarySideBar']);
  assert.match(readFileSync('src/settings.ts', 'utf8'), /=== 'primarySideBar' \? 'primarySideBar' : 'secondarySideBar'/);
});

test('the AutomCode icon stays in the Activity Bar wherever the chat is', () => {
  // VS Code hides an extension's view container once none of its views shows
  const views = pkg.contributes.views.automcode;
  for (const location of ['primarySideBar', 'secondarySideBar']) {
    assert.ok(views.some((v) => shows(v.when, location)), location);
  }
  // with the chat on the right, the container's view says where the chat is and offers both ways to it
  const welcome = (pkg.contributes.viewsWelcome ?? []).filter((w) => w.view === launcherId());
  assert.deepEqual(welcome.map((w) => w.when).sort(), ['!isMac', 'isMac']);
  for (const w of welcome) {
    assert.match(w.contents, /\(command:automcode\.openChat\)/);
    assert.match(w.contents, /\(command:automcode\.moveToPrimarySideBar\)/);
  }
  assert.match(readFileSync('src/extension.ts', 'utf8'), /launcher\.onDidChangeVisibility\(/);
});

test('each move command shows only where it moves the chat away from', () => {
  const title = pkg.contributes.menus['view/title'];
  const palette = pkg.contributes.menus.commandPalette;
  const when = (entries: { command: string; when?: string }[], command: string) => entries.find((e) => e.command === command)?.when;
  assert.equal(when(title, 'automcode.moveToSecondarySideBar'), 'view == automcode.chat');
  assert.equal(when(title, 'automcode.moveToPrimarySideBar'), 'view == automcode.chatSecondary');
  assert.equal(when(palette, 'automcode.moveToSecondarySideBar'), 'config.automcode.location == primarySideBar');
  assert.equal(when(palette, 'automcode.moveToPrimarySideBar'), 'config.automcode.location != primarySideBar');
});

test('the Focus views have no welcome content: VS Code would hide the tree behind it, and it takes no drops', () => {
  const welcome = (pkg.contributes.viewsWelcome ?? []).map((w) => w.view);
  for (const id of viewIds('src/ui/focusView.ts', 'FOCUS_VIEW_IDS')) assert.ok(!welcome.includes(id), id);
});

test('the Secondary Side Bar needs VS Code 1.106, and the API types are not newer than the engine', () => {
  const version = (v: string): [number, number] => {
    const m = /(\d+)\.(\d+)/.exec(v);
    assert.ok(m, v);
    return [Number(m[1]), Number(m[2])];
  };
  const [major, minor] = version(pkg.engines.vscode);
  assert.ok(major > 1 || minor >= 106, pkg.engines.vscode);
  const [typesMajor, typesMinor] = version(pkg.devDependencies['@types/vscode']);
  assert.ok(typesMajor < major || (typesMajor === major && typesMinor <= minor), `@types/vscode ${pkg.devDependencies['@types/vscode']}`);
});

test('Apply and Reject only show on a proposed change', () => {
  const scheme = /PROPOSED_SCHEME = '([\w-]+)'/.exec(readFileSync('src/ui/diffDocs.ts', 'utf8'))?.[1];
  assert.equal(scheme, 'automcode-proposed');
  const entries = pkg.contributes.menus['editor/title'].filter((e) => e.command === 'automcode.applyEdit' || e.command === 'automcode.rejectEdit');
  assert.equal(entries.length, 2);
  for (const e of entries) assert.equal(e.when, `resourceScheme == ${scheme}`, e.command);
});

test('Use as Context shows on transcripts and handoff documents, and not on other Markdown files', () => {
  const menus = [pkg.contributes.menus['editor/title'], pkg.contributes.menus.commandPalette];
  for (const entries of menus) {
    const when = entries.find((e) => e.command === 'automcode.useAsContext')?.when ?? '';
    const m = /^resourceScheme == file && resourceFilename =~ \/(.+)\/$/.exec(when);
    assert.ok(m, when);
    const names = new RegExp(m[1]);
    for (const yes of ['2026-12-23_1430_fix-login-redirect.md', '2026-12-23_1430_session-2.md', '2026-12-23_1510_fix-login-redirect-handoff.md']) assert.ok(names.test(yes), yes);
    for (const no of ['README.md', 'notes-2026-12-23.md', '2026-12-23_1430_fix.txt', 'x2026-12-23_1430_a.md']) assert.ok(!names.test(no), no);
  }
});

test('every setting the code reads is contributed', () => {
  const src = readFileSync('src/settings.ts', 'utf8');
  const keys = [...src.matchAll(/c\.get(?:<[^>]+>)?\('([\w.]+)'/g)].map((m) => `automcode.${m[1]}`);
  assert.ok(keys.length >= 15, `found ${keys.length}`);
  for (const key of keys) assert.ok(props[key], key);
});
