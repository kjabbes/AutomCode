import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { homeFolder, problemsFile } from '../src/home';

interface Manifest {
  icon: string;
  galleryBanner: { color: string; theme: string };
  engines: { vscode: string };
  devDependencies: Record<string, string>;
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
    keybindings?: { command: string; when?: string }[];
    views: Record<string, { id: string; type?: string; when?: string }[]>;
    viewsContainers: Record<string, { id: string }[]>;
    viewsWelcome?: { view: string; contents: string; when?: string }[];
    configuration: { properties: Record<string, { default?: unknown; scope?: string; enum?: string[]; markdownDescription?: string }> };
  };
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const props = pkg.contributes.configuration.properties;

test('the icon is white on the colour of the Marketplace header', () => {
  assert.deepEqual(pkg.galleryBanner, { color: '#524932', theme: 'dark' });
  const png = readFileSync(pkg.icon);
  // as scripts/icon.mjs writes it: one IDAT chunk, rows of RGBA with a filter byte (0) in front
  const size = png.readUInt32BE(16);
  const idat = png.indexOf('IDAT');
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  const pixel = (x: number, y: number): string => {
    const at = y * (size * 4 + 1) + 1 + x * 4;
    return `#${raw.subarray(at, at + 3).toString('hex')}`;
  };
  assert.equal(pixel(size / 2, 10), pkg.galleryBanner.color, 'above the bubble');
  assert.equal(pixel(88, 114), '#ffffff', 'the point of the <');
});

test('the default command lists in package.json match the code', () => {
  assert.deepEqual(props['automcode.auto.safeCommands'].default, DEFAULT_SAFE_COMMANDS);
  assert.deepEqual(props['automcode.auto.deniedCommands'].default, DEFAULT_DENIED_COMMANDS);
});

test('settings that could widen access are machine-scoped, so a workspace cannot set them', () => {
  // the folders too: a workspace must not send transcripts somewhere else, nor bring its own skills or brains, nor clean up what other projects need
  for (const key of ['servers', 'server.url', 'server.apiStyle', 'network.allowedHosts', 'auto.scope', 'auto.safeCommands', 'auto.deniedCommands', 'exec.shell', 'transcripts.folder', 'skills.folder', 'brains', 'hiddenModels', 'cache.keep']) {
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

test('the server and model settings lead to the commands that manage them', () => {
  const commands = pkg.contributes.commands.map((c) => c.command);
  const linked = (key: string): string[] => [...(props[key]?.markdownDescription ?? '').matchAll(/\]\(command:([\w.]+)\)/g)].map((m) => m[1]);
  for (const key of ['automcode.servers', 'automcode.models']) assert.deepEqual(linked(key).sort(), ['automcode.assignModels', 'automcode.manageLlms'], key);
  for (const key of Object.keys(props)) for (const c of linked(key)) assert.ok(commands.includes(c), `${key}: ${c}`);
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

test('the button of "Report a Problem" shows on the problem log, and on no other file', () => {
  const when = pkg.contributes.menus['editor/title'].find((e) => e.command === 'automcode.reportProblem')?.when ?? '';
  const m = /^resourceScheme == file && resourcePath =~ \/(.+)\/$/.exec(when);
  assert.ok(m, when);
  const paths = new RegExp(m[1]);
  assert.ok(paths.test(problemsFile(homeFolder())), problemsFile(homeFolder()));
  for (const no of ['C:\\work\\problems.log', '/work/cache/logs/problems.log', '/home/me/.automcode/cache/logs/problems.log.md', '/home/me/.automcode/cache/logs/xproblems.log']) assert.ok(!paths.test(no), no);
});

test('the problem log can name the function and the line: only the stylesheet is minified, and the page passes its errors on', () => {
  const build = readFileSync('esbuild.mjs', 'utf8');
  assert.deepEqual(build.match(/^\s*minify\b.*$/gm)?.map((l) => l.trim()), ['minify: production,']);
  assert.match(build, /outfile: 'dist\/webview\.css',\s+minify/);
  // the script comes from another origin: without this, its errors have no lines
  assert.match(readFileSync('src/ui/html.ts', 'utf8'), /<script nonce="\$\{nonce\}" crossorigin="anonymous" /);
  const page = readFileSync('webview/main.ts', 'utf8');
  for (const event of ['error', 'unhandledrejection']) assert.match(page, new RegExp(`^addEventListener\\('${event}', `, 'm'));
});

test('every setting the code reads is contributed', () => {
  const src = readFileSync('src/settings.ts', 'utf8');
  const keys = [...src.matchAll(/c\.get(?:<[^>]+>)?\('([\w.]+)'/g)].map((m) => `automcode.${m[1]}`);
  assert.ok(keys.length >= 15, `found ${keys.length}`);
  for (const key of keys) assert.ok(props[key], key);
});

// ---------- the chat view: its stylesheets and components (no DOM here, so they are read as text) ----------

/** Every rule of a stylesheet, with the at-rule around it ('' at the top level); comments left out. */
function cssRules(file: string): { at: string; selector: string; body: string }[] {
  const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: { at: string; selector: string; body: string }[] = [];
  const open: string[] = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] !== '{' && css[i] !== '}') continue;
    const text = css.slice(start, i).trim().replace(/\s+/g, ' ');
    if (css[i] === '{') open.push(text);
    else {
      const selector = open.pop() ?? '';
      if (!selector.startsWith('@')) rules.push({ at: open.join(' '), selector, body: text });
    }
    start = i + 1;
  }
  return rules;
}

const COMPONENTS_CSS = 'webview/styles/components.css';

test("the chat view's stylesheets write each style once", () => {
  const seen = new Set<string>();
  for (const file of ['webview/styles/base.css', COMPONENTS_CSS]) {
    for (const { at, selector } of cssRules(file)) {
      const key = `${at} ${selector}`;
      assert.ok(!seen.has(key), `${file}: a second rule for ${selector}${at ? ` in ${at}` : ''}`);
      seen.add(key);
    }
  }
  // the buttons of the welcome's cards and of the thread's cards share one rule
  const rows = cssRules(COMPONENTS_CSS).filter((r) => r.selector.split(',').some((s) => /\.actions$/.test(s.trim())));
  assert.deepEqual(rows.map((r) => r.selector), ['.actions']);
  // the summary in a notice is Markdown, so the .md rules shape it
  assert.match(readFileSync('webview/components/thread.ts', 'utf8'), /class: 'md notice-md'/);
});

test('a row opens with what its command is for, and not while the card says the same', () => {
  const thread = readFileSync('webview/components/thread.ts', 'utf8');
  assert.match(thread, /const purpose = t\.state === 'waiting' \? undefined : t\.purpose;/);
  assert.match(thread, /const hasDetails = Boolean\(t\.details \|\| purpose\);/);
  assert.match(thread, /toggle, actions\), purpose, details, card\)/, 'it stands above the output');
  assert.ok(cssRules(COMPONENTS_CSS).some((r) => r.selector === '.tool-purpose'));
});

test('Retry shows only on the last item of the thread', () => {
  // the stylesheet hides it on every other item and skips the announcer, the thread's last child
  const rule = cssRules(COMPONENTS_CSS).find((r) => r.selector === '.thread > :not(:nth-last-child(2)) .retry');
  assert.equal(rule?.body, 'display: none;');
  const thread = readFileSync('webview/components/thread.ts', 'utf8');
  assert.match(thread, /class: 'notice-actions retry' \},\s*m\.refused &&[^]*?'Edit template',[^]*?'Retry'\),/, 'Edit template goes with it');
  // the announcer goes in first, and every item goes in before it
  assert.deepEqual(thread.match(/this\.el\.(?:append|appendChild|prepend|insertBefore|replaceChildren)\([^)]*\)/g), [
    'this.el.append(this.announcer)',
    'this.el.insertBefore(node.el, this.announcer)',
  ]);
});

test('the end of the chat stays in view when the message field gets taller, and with it what a notice says about the files', () => {
  const page = readFileSync('webview/main.ts', 'utf8');
  assert.match(page, /new ResizeObserver\(\(\) => \{\s*room = scroller\.clientHeight;\s*stickToBottom \|\|= atEnd\(\);\s*keepBottom\(\);\s*\}\)\.observe\(scroller\);/);
  assert.match(page, /if \(scroller\.clientHeight === room\) stickToBottom = atEnd\(\);/, 'less room is no scrolling');
  assert.match(page, /if \(stickToBottom && !thread\.isEmpty\)/, 'the start page stays at its top');
});

test('Esc stops a reply with one message, and in the slash menu it only closes the menu', () => {
  // main.ts listens on the whole view; the composer stops only from its Stop button
  assert.match(readFileSync('webview/main.ts', 'utf8'), /document\.addEventListener\('keydown', \(ev\) => \{\s*if \(ev\.key === 'Escape' && busy\) post\(\{ type: 'stop' \}\);/);
  const composer = readFileSync('webview/components/composer.ts', 'utf8');
  assert.equal(composer.match(/actions\.onStop\(\)/g)?.length, 1);
  // the menu keeps its Esc from reaching main.ts
  assert.match(composer, /case 'Escape':\s*ev\.stopPropagation\(\);/);
});

test('ARCHITECTURE.md shows the design tokens as they are in tokens.css', () => {
  /** token → value, per selector; a comment or the spaces around a value don't count */
  const read = (css: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(`${selector.trim().replace(/\s+/g, ' ')} ${name}`, value.trim().replace(/\s+/g, ' '));
    }
    return out;
  };
  const real = read(readFileSync('webview/styles/tokens.css', 'utf8'));
  const shown = read(/```css\n([\s\S]*?)```/.exec(readFileSync('ARCHITECTURE.md', 'utf8'))?.[1] ?? '');
  assert.ok(shown.size > 60, `only ${shown.size} tokens found`);
  for (const [token, value] of shown) assert.equal(value, real.get(token), token);
});

test('the composer footer holds the modes on the left, Auto and Send on the right, and nothing else', () => {
  const composer = readFileSync('webview/components/composer.ts', 'utf8');
  assert.match(composer, /class: 'composer-foot' \}, h\('div', \{ class: 'foot-left' \}, modes\), h\('div', \{ class: 'foot-right' \}, this\.autoButton, this\.send\)\)/);
  // a typed "@" is ordinary text, and skills are called with "/"
  for (const file of ['webview/components/composer.ts', 'webview/main.ts', 'webview/icons.ts', 'src/ui/view.ts', 'src/ui/protocol.ts']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /pendingAt|pinSkill|skillPins|setSkills'|'@'|\bat: \[/, file);
  }
  assert.ok(!cssRules(COMPONENTS_CSS).some((r) => /skills-toggle|foot-left \.icon-btn/.test(r.selector)));
});

test('many pins or attached files scroll in the message field, so that the chat keeps its room, and a new one is in view', () => {
  const list = cssRules(COMPONENTS_CSS).find((r) => r.selector === '.composer :is(.chips, .files)');
  assert.match(list?.body ?? '', /max-height: min\(30vh, 158px\);[\s\S]*overflow-y: auto;/);
  const composer = readFileSync('webview/components/composer.ts', 'utf8');
  assert.deepEqual(composer.match(/this\.(?:chips|files)\.replaceChildren|this\.fillList\(this\.\w+/g), ['this.fillList(this.chips', 'this.fillList(this.files']);
  assert.match(composer, /if \(more\) list\.scrollTop = list\.scrollHeight;/);
});

test('a suggested next step is only put into the field: nothing but Enter and the Send button sends', () => {
  const composer = readFileSync('webview/components/composer.ts', 'utf8');
  assert.equal(composer.match(/actions\.onSend\(/g)?.length, 1, 'in submit()');
  const part = composer.slice(composer.indexOf('// ---------- the next step'), composer.indexOf('// ---------- slash menu'));
  assert.match(part, /private takeNext\(\)/);
  assert.doesNotMatch(part, /submit\(|onSend/);
  // only the plain key, and only while something is offered: Tab and Shift+Tab still leave the field
  assert.match(composer, /ev\.key === 'Tab' && !ev\.shiftKey && [^\n]* && this\.takeNext\(\)\) ev\.preventDefault\(\);/);
  assert.match(readFileSync('webview/main.ts', 'utf8'), /composer\.setNext\(busy \|\| !nextStep \? undefined : thread\.next\);/);
});

test('the slash menu is a listbox with groups, scrolls when it is long, and keeps the selected row in view', () => {
  const composer = readFileSync('webview/components/composer.ts', 'utf8');
  assert.match(composer, /id: 'slash-menu', role: 'listbox'/);
  assert.match(composer, /class: 'slash-group', role: 'group', 'aria-label': name/);
  assert.match(composer, /class: 'slash-item', role: 'option', id: `slash-\$\{i\}`/);
  assert.match(composer, /setAttribute\('aria-activedescendant', `slash-\$\{i\}`\)/);
  assert.match(composer, /scrollIntoView\(\{ block: 'nearest' \}\)/);
  const menu = cssRules(COMPONENTS_CSS).find((r) => r.selector === '.slash-menu');
  assert.match(menu?.body ?? '', /max-height:[\s\S]*overflow-y: auto/);
  // the rows, and what a command is, come from the module that the chat uses too
  assert.match(composer, /slashRows\(this\.input\.value, this\.skills\)/);
  assert.match(composer, /const isCommand = \(text: string\): boolean => commandIn\(text\) !== undefined;/);
});

test('the welcome offers the last transcript in every state: with the quick actions, or in a row of its own', () => {
  const welcome = readFileSync('webview/components/welcome.ts', 'utf8');
  assert.equal(welcome.match(/'Open last transcript'/g)?.length, 1);
  // update() adds it after render(), whatever render() showed
  const update = welcome.slice(welcome.indexOf('function update('), welcome.indexOf('function setRecords('));
  assert.match(update, /render\(s\);[\s\S]*'Open last transcript'/);
  // under a card it is a list of its own, spaced by .quick-after
  assert.match(update, /class: 'quick quick-after'/);
  assert.ok(cssRules(COMPONENTS_CSS).some((r) => r.selector === '.quick-after'));
});
