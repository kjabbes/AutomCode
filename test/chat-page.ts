import { type Approval, type AssistantItem, CHOICES, type HostToView, type ServerStatus, type ThreadItem, type ToolItem, type ViewToHost } from '../src/shared/protocol';
import { renderMarkdown } from '../webview/markdown';

// Runs in a browser, in front of the chat page's own script (chat-page.test.ts). It stands in for the extension: it sends
// the page what the extension sends, clicks, and notes what the page answers. The test compares each `got` with its `want`.

export interface Check {
  name: string;
  got: unknown;
  want: unknown;
}
const checks: Check[] = [];
const check = (name: string, got: unknown, want: unknown): void => void checks.push({ name, got, want });

const sent: ViewToHost[] = [];
Object.assign(window, { acquireVsCodeApi: () => ({ postMessage: (m: ViewToHost) => sent.push(m), getState: () => undefined, setState: () => undefined }) });
/** What the page has sent since the last look. */
const answers = (): ViewToHost[] => sent.splice(0);
const tell = (m: HostToView): void => void window.dispatchEvent(new MessageEvent('message', { data: structuredClone(m) }));
/** Until the page has drawn what it got, and has reacted to its new size. */
const drawn = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))));

// VS Code gives code in a page colours of its own. Here both are red, so that one of them on the page is noticed
const RED = 'rgb(255, 0, 0)';
const byVsCode = new CSSStyleSheet();
byVsCode.replaceSync(`@layer vscode-default { code { color: ${RED}; background-color: ${RED} } pre code { background-color: transparent } }`);
document.adoptedStyleSheets = [byVsCode];
const redCode = (): string[] => all('code').filter((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor].includes(RED)).map((el) => el.textContent ?? '');

/** What the user can see of it. */
const all = <T extends HTMLElement>(selector: string): T[] => [...document.querySelectorAll<T>(selector)].filter((el) => el.checkVisibility());
const nameOf = (button: HTMLElement): string => button.textContent?.trim() || button.getAttribute('aria-label') || '';
const buttons = (inside = '.thread'): string[] => all(`${inside} button`).map(nameOf);
function press(name: string, inside = '.thread'): void {
  const button = all(`${inside} button`).find((b) => nameOf(b) === name);
  if (!button) throw new Error(`There is no button "${name}" in ${inside}, only ${buttons(inside).join(', ')}`);
  button.click();
}
function type(text: string, input: HTMLInputElement | HTMLTextAreaElement): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
const key = (name: string, target: EventTarget): boolean => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

/** Opens a chat with these items. */
function chat(...items: ThreadItem[]): void {
  tell({ type: 'chat', items });
  answers();
}
const reply = (text: string, more: Partial<AssistantItem> = {}): AssistantItem => ({ kind: 'assistant', id: 'reply', mode: 'build', status: 'done', text, ...more });
const step = (more: Partial<ToolItem>): ToolItem => ({ kind: 'tool', id: 'step', tool: 'run_command', title: 'Run it', state: 'done', ...more });

// ---------- cards ----------

type Buttons = Record<string, string>;
/** Each kind of card: what it holds, what it has to show, and what each of its buttons answers. */
const CARDS: { [K in Approval['type']]: [card: Omit<Extract<Approval, { type: K }>, 'type'>, shows: string[], buttons: Buttons][] } = {
  edit: [
    [
      { path: 'src/a.ts', isNew: false, added: 1, removed: 1, diff: [{ kind: 'del', text: 'const a = 1;' }, { kind: 'add', text: 'const a = 2;' }] },
      ['Change src/a.ts?', 'const a = 1;', 'const a = 2;'],
      { Apply: 'apply', 'Open diff': 'openDiff', Reject: 'reject' },
    ],
    [{ path: 'b.ts', isNew: true, added: 1, removed: 0, diff: [{ kind: 'add', text: 'new' }] }, ['Create b.ts?', 'new'], { Create: 'apply', 'Open diff': 'openDiff', Reject: 'reject' }],
    // a page of /learn
    [
      { path: 'brains/homelab/wiki/Router.md', isNew: true, added: 1, removed: 0, diff: [{ kind: 'add', text: '# Router' }], notes: ['Its line in the index: [[Router]]: <b>ports</b>', 'It gets the tag #private.'] },
      ['Create brains/homelab/wiki/Router.md?', '# Router', 'Its line in the index: [[Router]]: <b>ports</b>', 'It gets the tag #private.'],
      { Create: 'apply', 'Open diff': 'openDiff', Reject: 'reject' },
    ],
  ],
  delete: [[{ path: 'old.ts', lines: 3 }, ['Delete old.ts?', '3 lines'], { Delete: 'delete', Keep: 'keep' }]],
  command: [
    [
      { command: 'git push  origin\n<b>main</b>', cwd: 'web', reason: '"git push" always asks.', purpose: 'Sends the commits' },
      ['git push  origin\n<b>main</b>', 'In web.', '"git push" always asks.', 'Sends the commits'],
      { Run: 'run', Reject: 'reject' },
    ],
  ],
  script: [
    [
      { purpose: 'Stops it', script: 'Stop-Service a\nGet-Thing', changing: ['Stop-Service'], unknown: ['Get-Thing'], outside: ['C:\\other\\a.txt'] },
      ['on this PC?', 'Stops it', 'Stop-Service a\nGet-Thing', 'Changes something', "doesn't know what this does", 'C:\\other\\a.txt'],
      { Run: 'run', Reject: 'reject' },
    ],
    [{ purpose: 'Looks', script: 'hostname', changing: [], unknown: [], problem: 'It has an error.', computer: 'srv1' }, ['on srv1?', 'hostname', 'It has an error.'], { Run: 'run', Reject: 'reject' }],
  ],
  connect: [
    [{ computer: 'srv1', ways: ['ssh', 'winrm'] }, ['Connect to srv1?'], { SSH: 'ssh', 'PowerShell remoting': 'winrm', "Don't connect": 'deny' }],
    [{ computer: 'srv1', ways: ['ssh'] }, ['Connect to srv1?'], { 'Connect with SSH': 'ssh', "Don't connect": 'deny' }],
  ],
  outside: [
    [
      { path: '../b', full: 'C:\\other\\b', works: 'web', add: 'b/', deny: 'C:\\other', outsideWorkspace: true },
      ['C:\\other\\b', 'The chat works in web.', 'outside the workspace', 'Deny covers all of C:\\other'],
      { 'Allow once': 'once', 'Add b/ to focus': 'add', Deny: 'deny' },
    ],
  ],
  sensitive: [[{ path: '.env' }, ['Share .env with the model?'], { Share: 'send', Skip: 'skip' }]],
  unsaved: [[{ path: 'a.ts' }, ['Save a.ts first?'], { 'Save and go on': 'save', Cancel: 'cancel' }]],
  notes: [
    [{ path: 'AUTOMCODE.md', note: 'Use pnpm', old: [{ text: 'Use npm', why: 'reversed' }] }, ['Use pnpm', 'Use npm'], { Replace: 'apply', 'Keep both': 'both', Cancel: 'reject' }],
    [
      { path: 'AUTOMCODE.md', note: 'Port 9', old: [{ text: 'Port 7', why: 'outdated' }, { text: 'Port 8', why: 'outdated' }] },
      ['Port 9', 'Port 7', 'Port 8'],
      { Replace: 'apply: 0,1', 'Keep all': 'both', Cancel: 'reject' },
    ],
  ],
  network: [
    [{ url: 'https://example.com/a?b=c', host: 'example.com', kind: 'remote', given: true }, ['https://example.com/a?b=c', 'A public address'], { 'Read once': 'once', 'Allow for this chat': 'chat', "Don't read": 'deny' }],
    // "for this chat" is never offered for an address that the model chose
    [{ url: 'http://10.0.0.5/x', host: '10.0.0.5', kind: 'lan', given: false }, ['http://10.0.0.5/x', 'The model chose this address'], { 'Read once': 'once', "Don't read": 'deny' }],
  ],
  question: [[{ question: 'Which name?', options: ['slugify', 'toSlug'], recommended: 'slugify' }, ['Which name?'], { slugifyRecommended: 'answer: slugify', toSlug: 'answer: toSlug' }]],
};

/** "run", "answer: slugify", or the kind of message when the button decides nothing */
const said = (m: ViewToHost): string => (m.type === 'decide' ? [m.choice, m.text].filter((x) => x !== undefined).join(': ') : m.type);

function checkCards(): void {
  const offered = new Map<string, Set<string>>();
  /** Presses each button in a card of its own. */
  const pressAll = (kind: string, item: ThreadItem, names: string[]): Buttons =>
    Object.fromEntries(
      names.map((name) => {
        chat(item);
        press(name);
        // a card takes one answer, and so does the button in a row, also with a double click
        if (sent[0]?.type === 'decide') for (const other of all('.approval button, .flow-card button, .in-row')) other.click();
        const got = answers();
        for (const m of got) if (m.type === 'decide') offered.set(kind, (offered.get(kind) ?? new Set()).add(m.choice));
        return [name, got.map(said).join(' + ')];
      }),
    );
  for (const [kind, cards] of Object.entries(CARDS)) {
    for (const [i, [card, shows, want]] of cards.entries()) {
      const item = step({ state: 'waiting', approval: { type: kind, ...card } as Approval });
      const name = `card "${kind}"${i ? ` ${i + 1}` : ''}`;
      chat(item);
      const text = all('.approval')[0]?.textContent ?? '';
      check(`${name} shows what it is about, in the colours of the chat`, [shows.filter((s) => !text.includes(s)), redCode()], [[], []]);
      check(`${name}: each button answers what it says`, pressAll(kind, item, all('.approval button').map(nameOf).filter((n) => n !== 'Send answer')), want);
    }
  }
  check('card "plan"', pressAll('plan', { kind: 'card', id: 'card', card: 'plan', state: 'open' }, ['Build this plan', 'Keep planning']), { 'Build this plan': 'build', 'Keep planning': 'keep' });
  check('card "pause"', pressAll('pause', { kind: 'card', id: 'card', card: 'pause', state: 'open' }, ['Continue', 'Stop']), { Continue: 'continue', Stop: 'stop' });
  check('a scan that is being read', pressAll('scan', step({ state: 'running', enough: true }), ['Answer now']), { 'Answer now': 'enough' });
  check('the cards offer each choice that the chat accepts, and no other', Object.fromEntries([...offered].map(([kind, choices]) => [kind, [...choices].sort()])), Object.fromEntries(Object.entries(CHOICES).map(([kind, choices]) => [kind, [...choices].sort()])));

  const isWide = (notes?: string[]): boolean => {
    chat(step({ state: 'waiting', approval: { type: 'edit', ...CARDS.edit[1][0], diff: [{ kind: 'add', text: 'word '.repeat(200) }], notes } }));
    const [diff] = all('.approval .diff');
    return diff.scrollWidth > diff.clientWidth;
  };
  check('a page to read wraps its lines, and code keeps them', [isWide([]), isWide()], [false, true]);

  // what is typed or unticked goes along
  chat(step({ state: 'waiting', approval: { type: 'question', question: 'Which name?', options: [] } }));
  press('Send answer');
  type('mine', all<HTMLInputElement>('.q-input')[0]);
  key('Enter', all('.q-input')[0]);
  check('a question without a text sends nothing, and Enter sends what is typed', answers().map(said), ['answer: mine']);
  chat(step({ state: 'waiting', approval: { type: 'notes', ...CARDS.notes[1][0] } }));
  all<HTMLInputElement>('.approval input')[0].click();
  press('Replace');
  check('of several older notes, the ones without a tick stay', answers().map(said), ['apply: 1']);
}

// ---------- replies ----------

const SAMPLE = [
  '# Title', 'Some **words** with `code`, <b>no HTML</b> and a [link](https://example.com/a?b=1).', '- one\n- two\n  - deep\n\n1. a\n2. b',
  '```js\nconst a = "<b>"; // why\n```', '| a | b |\n|---|---|\n| 1 | `2` |', '> quoted\n> text', 'The end.\n',
].join('\n\n');

async function checkReplies(): Promise<void> {
  // the page adds to what it shows. After each character it has to look like a reply that is rendered at once
  chat(reply('', { status: 'streaming' }));
  const fresh = document.createElement('div');
  const wrong = Array.from(SAMPLE, (_, i) => SAMPLE.slice(0, i + 1)).filter((text) => {
    tell({ type: 'itemUpdate', item: reply(text, { status: 'streaming' }) });
    fresh.innerHTML = renderMarkdown(text);
    return all('.md')[0].innerHTML !== fresh.innerHTML;
  });
  check('a reply that grows looks like one that came whole', wrong, []);
  check('and its code has the colours of the chat', redCode(), []);

  chat(reply('The first part.\n\nThe sec', { status: 'streaming' }));
  getSelection()?.selectAllChildren(all('.md p')[0]);
  for (const delta of ['ond part.\n\n```js\nconst a = 1;\n```\n\n', 'More', ' words.']) {
    tell({ type: 'itemDelta', id: 'reply', delta });
    await drawn();
  }
  check('text stays selected while the reply grows', [getSelection()?.toString(), all('.md p').length], ['The first part.', 3]);
  press('Copy', '.code-block');
  check('Copy at a code block copies the code', answers(), [{ type: 'copy', text: 'const a = 1;' }]);
  check('a reply that isn\'t finished has no Copy of its own', buttons('.msg-foot'), []);

  const below = (): string => all('.msg-foot')[0].textContent ?? '';
  const WAIT = 'The server answered 529: Overloaded. AutomCode asks again in 5 s.';
  const WRITING = 'Writing src/app.ts… 120 lines';
  const waits: Partial<AssistantItem>[] = [{ text: '<think>Well' }, { progress: WRITING }, { progress: WRITING, note: WAIT }, {}];
  chat(reply('', { status: 'streaming' }));
  check('while the server is busy, the reply says when it is asked again', waits.map((more) => (tell({ type: 'itemUpdate', item: reply('', { status: 'streaming', ...more }) }), below())), ['Thinking…', WRITING, WAIT, '']);

  tell({ type: 'itemUpdate', item: reply('No change.', { status: 'streaming', quiet: true }) });
  check('what the model says to a quiet question does not show', [all('.msg .md').map((el) => el.textContent), below(), all('.stream-dot').length], [[''], '', 1]);

  const read = (): string => all('.sr-only[aria-live]').map((el) => el.textContent).join();
  tell({ type: 'itemUpdate', item: reply('', { status: 'streaming', progress: WRITING }) });
  check('nobody reads out what changes every second', [below(), read()], [WRITING, WAIT]);
  const line = (id: string, text: string, passing?: true): ThreadItem => ({ kind: 'notice', id, text, passing });
  const reads = [line('a', 'A line that stays.'), line('b', WAIT.replace('5 s', '15 s'), true)].map((item) => (tell({ type: 'itemAdd', item }), read()));
  check('a line that goes away again is read out at once', reads, [WAIT, WAIT.replace('5 s', '15 s')]);
  tell({ type: 'itemRemove', id: 'b' });
  check('and then it is gone', all('.notice-line').map((el) => el.textContent), ['A line that stays.']);

  chat(reply('Half an ans', { status: 'stopped' }));
  check('a stopped reply can be tried again and copied', buttons(), ['Retry', 'Copy']);
  press('Retry');
  press('Copy');
  check('Retry goes to the mode that is on, and Copy takes the whole reply', answers(), [{ type: 'retry', mode: 'ask' }, { type: 'copy', text: 'Half an ans' }]);
  check('Copy says that it has copied', buttons(), ['Retry', 'Copied']);
  tell({ type: 'itemAdd', item: { kind: 'user', id: 'user', text: 'Go on', mode: 'ask' } });
  check('only the end of the chat can be tried again', buttons(), ['Copied']);
  chat(reply('', { status: 'error', error: 'Refused', refused: true }));
  check('a refused request leads to the template', buttons(), ['Edit template', 'Retry']);
  chat(reply('I look.', { id: 'before' }), step({}), reply('Found it.'));
  check('Copy shows at the answer, not at what comes before a step', all('.msg').map((m) => [m.querySelector('.md')?.textContent?.trim(), [...m.querySelectorAll<HTMLElement>('.copy')].some((b) => b.checkVisibility())]), [['I look.', false], ['Found it.', true]]);
}

// ---------- the view ----------

const CONNECTED: ServerStatus = { state: 'connected', server: 'home', host: '127.0.0.1:8080', kind: 'loopback', model: 'my-model' };
const TO_CARD = 'Waiting for you ↓';

async function checkView(): Promise<void> {
  const scroller = all('.scroll')[0];
  const waiting = step({ state: 'waiting', approval: { type: 'delete', path: 'old.ts', lines: 3 } });
  const offered = (): boolean => buttons('.scroll').includes(TO_CARD);
  chat(reply('A line.\n\n'.repeat(80)));
  await drawn();
  const atEnd = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
  check('the end of the chat is in view', [atEnd(), scroller.scrollTop > 0], [true, true]);
  // for its height the browser lays out the whole chat: asked for with every item, that took seconds
  const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
  let asked = 0;
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => (asked++, height?.get?.call(scroller)) });
  chat(...Array.from({ length: 300 }, (_, i) => step({ id: `step ${i}` })));
  Reflect.deleteProperty(scroller, 'scrollHeight');
  check('a long chat opens in one go, at its end', [all('.tool').length, asked, atEnd()], [300, 1, true]);
  chat(reply('A line.\n\n'.repeat(80)));
  await drawn();
  tell({ type: 'itemAdd', item: waiting });
  await drawn();
  check('a card at the end needs no sign', [atEnd(), offered()], [true, false]);
  tell({ type: 'itemRemove', id: 'step' });
  scroller.scrollTop = 0;
  await drawn();
  check('without a card there is no sign', offered(), false);
  tell({ type: 'itemAdd', item: waiting });
  await drawn();
  check('a card out of view shows its sign, and the chat stays where the user reads', [offered(), scroller.scrollTop], [true, 0]);
  press(TO_CARD, '.scroll');
  await drawn();
  check('the sign leads to the card', [offered(), atEnd()], [false, true]);
  scroller.scrollTop = 0;
  await drawn();
  const signs = [{ type: 'itemUpdate', item: step({}) }, { type: 'itemUpdate', item: waiting }, { type: 'itemRemove', id: 'step' }, { type: 'itemAdd', item: waiting }, { type: 'chat', items: [] }] satisfies HostToView[];
  check('the sign comes and goes with the card, and a new chat has none', signs.map((m) => (tell(m), offered())), [false, true, false, true, false]);

  const change = (id: string, path: string, more: Partial<ToolItem> = {}): ToolItem => step({ id, path, tool: 'replace_in_file', title: `Edit ${path}`, undo: 'available', ...more });
  const undoLine = (): string[] => all('.undo-line').map((el) => el.innerText.replace(/\s+/g, ' ').trim());
  const user = (id: string): ThreadItem => ({ kind: 'user', id, text: 'Go on', mode: 'build' });
  chat(user('1'), change('a', 'a.ts'), change('b', 'b.ts'), user('2'), change('c', 'a.ts'), step({ id: 'run' }), reply('A line.\n\n'.repeat(80)));
  tell({ type: 'itemAdd', item: change('long', 'src/components/forms/fields/LoginForm.tsx', { meta: '+12 −4' }) });
  const rowTitle = all('.tool-title').at(-1) as HTMLElement;
  const cut = (): [string | null, boolean][] => [...rowTitle.children].map((el) => [el.textContent, el.scrollWidth > el.clientWidth]);
  const roomy = cut();
  const narrow = (width: string): void => rowTitle.closest<HTMLElement>('.tool')?.style.setProperty('width', width);
  narrow('300px');
  check('in a narrow side bar, a row cuts the folders and not the name of the file', [roomy.filter(([, isCut]) => isCut), cut(), rowTitle.title], [[], [['Edit ', false], ['src/components/forms/fields', true], ['/LoginForm.tsx', false]], 'src/components/forms/fields/LoginForm.tsx']);
  check('a screen reader gets the path without blanks', rowTitle.closest('button')?.getAttribute('aria-label'), 'Edit src/components/forms/fields/LoginForm.tsx +12 −4');
  narrow('220px');
  check('and there is always a sign that it stands in a folder', [cut().map(([, isCut]) => isCut), (rowTitle.children[1] as HTMLElement).clientWidth > 8], [[false, true, true], true]);
  tell({ type: 'itemRemove', id: 'long' });
  const pieces = (title: string, path: string): number => {
    tell({ type: 'itemAdd', item: step({ id: 'row', title, path }) });
    const count = all('.tool-title').at(-1)?.children.length ?? 0;
    tell({ type: 'itemRemove', id: 'row' });
    return count;
  };
  check('a title that names no file stays in one piece, and so does one with a short folder', [pieces('Script: Why /var/log is full', '/scripts/1.sh'), pieces('Read a/b.ts', '/work/a/b.ts'), pieces('Read docs/b.ts', 'C:\\work\\docs\\b.ts')], [1, 1, 3]);
  check('one change has its Undo in its row', [undoLine(), buttons().filter((b) => b === 'Undo').length], [[], 3]);
  await drawn();
  tell({ type: 'busy', busy: true });
  tell({ type: 'itemAdd', item: change('d', 'a.ts') });
  tell({ type: 'itemAdd', item: change('e', 'c.ts') });
  tell({ type: 'itemAdd', item: change('note', 'AUTOMCODE.md', { tool: 'remember' }) });
  check('while the reply runs, there is no Undo all', undoLine(), []);
  await drawn();
  tell({ type: 'busy', busy: false });
  check('then it counts the changes since the latest message, and is in view', [undoLine(), atEnd()], [['3 changes in 2 files Undo all'], true]);
  press('Undo all', '.undo-line');
  check('Undo all', answers(), [{ type: 'undoAll' }]);
  for (const [id, path] of [['c', 'a.ts'], ['d', 'a.ts'], ['e', 'c.ts']]) tell({ type: 'itemUpdate', item: change(id, path, { undo: 'done', state: 'undone' }) });
  check('after that it is gone', undoLine(), []);

  const field = all<HTMLTextAreaElement>('.composer textarea')[0];
  type('hel', field);
  const arrow = all('.send')[0].firstElementChild;
  type('hello', field);
  tell({ type: 'status', status: { state: 'searching' } });
  // a click counts only when the mouse goes up on what it went down on, and when the button is on
  check('Send stays as it is while the user types and a server is looked for', [all('.send')[0].firstElementChild === arrow, all<HTMLButtonElement>('.send')[0].disabled], [true, false]);
  answers();
  press('Send', '.composer');
  check('Send sends the text in the mode that is on', [answers().filter((m) => m.type === 'send'), field.value], [[{ type: 'send', text: 'hello', mode: 'ask' }], '']);
  tell({ type: 'status', status: CONNECTED });

  chat();
  press('Explain code', '.welcome');
  check('a quick action puts its text into the field, with the line breaks', [field.value, field.selectionStart], ['Explain this code:\n\n', 20]);
  type('', field);
  answers();

  press('Diag', '.composer');
  all('.status')[0].click();
  check('the model picker knows the mode', answers(), [{ type: 'selectModel', mode: 'diag' }]);

  chat(reply('Fixed.', { next: 'Run the tests' }));
  key('Tab', field);
  check('Tab puts the next step into the field and sends nothing', [field.value, answers()], ['Run the tests', []]);
  const nextAfter = (text: string): string => {
    chat(reply('Fixed.', { next: 'Run the tests' }));
    type(text, field);
    press('Send', '.composer');
    key('Tab', field);
    answers();
    return field.value;
  };
  check('a command leaves the next step there, and /learn is a message like any other', ['/skills', '/learn', '/learn the port'].map(nextAfter), ['Run the tests', '', '']);
  type('/', field);
  tell({ type: 'busy', busy: true });
  answers();
  key('Escape', field);
  check('Esc closes the menu first', [all('.slash-menu').length, answers()], [0, []]);
  key('Escape', field);
  check('then it stops the reply', answers(), [{ type: 'stop' }]);
  press('Stop', '.composer');
  check('and so does Stop', answers(), [{ type: 'stop' }]);
  tell({ type: 'busy', busy: false });
}

// ---------- the menu behind "@" ----------

async function checkBrains(): Promise<void> {
  chat();
  press('Ask', '.composer');
  const field = all<HTMLTextAreaElement>('.composer textarea')[0];
  const rows = (): string[] => all('.slash-item').map((el) => el.innerText.replace(/\s+/g, ' ').trim());
  const selected = (): string[] => all('.slash-item[aria-selected="true"] .slash-cmd').map((el) => el.innerText);
  /** The field with the cursor at "|". */
  const now = (): string => `${field.value.slice(0, field.selectionStart)}|${field.value.slice(field.selectionStart)}`;
  const write = (text: string): void => {
    field.value = text.replace('|', '');
    field.setSelectionRange(text.indexOf('|'), text.indexOf('|'));
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  answers();
  write('ask @|');
  check('an "@" asks for the second brains, and without one there is no menu', [answers(), rows()], [[{ type: 'listBrains' }], []]);
  tell({ type: 'brains', brains: [{ name: 'homelab', description: 'My servers' }, { name: 'Garden', description: 'What grows' }, { name: 'home', description: 'Off · The flat' }] });
  check('they show as soon as they are there', rows(), ['@homelab My servers', '@Garden What grows', '@home Off · The flat']);
  const active = document.getElementById(field.getAttribute('aria-activedescendant') ?? '');
  check('a screen reader hears the group and the row', [all('.slash-group').map((el) => el.getAttribute('aria-label')), field.getAttribute('aria-expanded'), active?.getAttribute('role'), active?.title], [['Second brains'], 'true', 'option', '@homelab\nMy servers']);
  key('ArrowDown', field);
  key('Enter', field);
  check('Enter puts the name in and sends nothing', [now(), rows(), answers()], ['ask @Garden |', [], []]);
  const typed = ['@h|', '@hom|', '@home|', '@homel|', '@homelab|', '@homelab |', '@hom|'].map((text) => (write(text), [rows().length, ...selected()]));
  check('typing on and deleting filters the menu, and a name in full closes it', typed, [[2, '@homelab'], [2, '@homelab'], [2, '@home'], [1, '@homelab'], [0], [0], [2, '@homelab']]);
  key('ArrowUp', field);
  key('Tab', field);
  check('Tab takes the row too', now(), '@home |');
  write('in @g| the tomatoes');
  all('.slash-item')[0].click();
  check('and so does a click, in the middle of the text', [now(), document.activeElement === field], ['in @Garden |the tomatoes', true]);
  write('|');
  document.execCommand('insertText', false, 'about @h'); // as if it was typed
  key('Enter', field);
  const taken = now();
  document.execCommand('undo');
  check('Ctrl+Z takes back the name, and nothing else', [taken, now()], ['about @homelab |', 'about @h|']);
  write('is @hom|, my flat, warm?');
  key('ArrowDown', field);
  key('Enter', field);
  check('in front of a comma, the choice closes the menu too', [now(), rows()], ['is @home|, my flat, warm?', []]);
  write('hello @ho|');
  const moved = [];
  for (const place of [8, 0, 9]) {
    field.setSelectionRange(place, place);
    await drawn();
    moved.push(rows().length);
  }
  check('the menu closes when the cursor leaves the name, and opens again with the next letter', [moved, (write('hello @hom|'), rows().length)], [[2, 0, 0], 2]);
  tell({ type: 'busy', busy: true });
  write('@|');
  answers();
  key('Escape', field);
  check('Esc only closes the menu', [rows(), now(), answers()], [[], '@|', []]);
  const after = ['@h|', '@ho|', '@ho or @h|', '@ho or |', '@ho or @h|'].map((text) => (write(text), rows().length));
  check('and it stays closed for this "@", but not for another one', after, [0, 0, 2, 0, 2]);
  tell({ type: 'busy', busy: false });
  const pasted = ['mail ann@home|', 'npm i @home|/ui', '```\n@home|', "import { Component } from '@angular/core';\n\n@Component({})|", '@nobody|'].map((text) => (write(text), rows()));
  check('an address, a package and pasted code open none', pasted, [[], [], [], [], []]);
  answers();
  write('@homelab|');
  key('Enter', field);
  check('with the name in full, Enter sends', answers().filter((m) => m.type === 'send'), [{ type: 'send', text: '@homelab', mode: 'ask' }]);
  type('/', field);
  check('the menu behind "/" is as it was', [answers(), all('.slash-head').map((el) => el.innerText), selected()], [[{ type: 'listSkills' }], ['Modes', 'Commands'], ['/ask']]);
  type('', field);
}

async function run(): Promise<void> {
  tell({ type: 'snapshot', status: CONNECTED, items: [], appearance: { look: 'claude', font: 'sans', nextStep: true }, busy: false, pins: [], auto: false, skills: [], toolsNotes: {}, records: { transcript: false, last: false }, attachments: [] });
  check('the page says that it is ready', answers(), [{ type: 'ready' }]);
  checkCards();
  await checkReplies();
  await checkView();
  await checkBrains();
}

addEventListener('error', (ev) => check(`an error in the page: ${ev.message}`, String((ev.error as Error)?.stack), undefined));
addEventListener('load', () => {
  void run()
    .catch((e: unknown) => check('the checks reach their end', e instanceof Error ? e.stack : e, undefined))
    .then(() => {
      // the page can't reach the network, but it can send a form
      const form = document.createElement('form');
      const field = document.createElement('input');
      form.method = 'post';
      field.name = 'checks';
      field.value = JSON.stringify(checks);
      form.append(field);
      document.body.append(form);
      form.submit();
    });
});
