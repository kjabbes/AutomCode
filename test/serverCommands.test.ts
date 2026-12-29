import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { SecretStorage } from 'vscode';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { ChatSession } from '../src/chat/session';
import { ApiKeyStore } from '../src/keys';
import { createGuardedFetch } from '../src/net/guard';
import { allowedHostsFor } from '../src/providers/servers';
import { templatesFile } from '../src/providers/templates';
import { readSettings, readWorkspace } from '../src/settings';
import { addServer, assignModels, editTemplates, manageLlms, selectModel, setApiKey } from '../src/ui/serverCommands';
import { THREAD } from './documents';
import { config, reset, ui } from './fake/vscode';

// The commands that change the server settings, with the dialogs answered by the test.

type Mock = Awaited<ReturnType<typeof startMockServer>>;
let mock: Mock;
let locked: Mock;
/** a second server, which shares a model with the first */
let gpu: Mock;
const temps: string[] = [];

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0 });
  locked = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, apis: ['openai'], apiKey: 'test-key-123' });
  gpu = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, models: ['big:70b', 'mock-small:3b'] });
});
after(async () => {
  await mock.close();
  await locked.close();
  await gpu.close();
  // a chat may still be saving its last step
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});
beforeEach(() => reset());

/** The commands with a real session and key store on the settings of the fake window. */
async function commands(ports: number[] = [], templates?: object) {
  const home = await mkdtemp(path.join(tmpdir(), 'automcode-commands-'));
  temps.push(home);
  const kept = new Map<string, string>();
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v) } as unknown as SecretStorage;
  const keys = new ApiKeyStore(secrets);
  const session = new ChatSession({
    net: createGuardedFetch(() => allowedHostsFor(readSettings())),
    settings: readSettings,
    apiKeys: () => keys.all(),
    log: () => undefined,
    problem: (where, e) => {
      throw new Error(`${where}: ${String(e)}`);
    },
    workspace: readWorkspace,
    home,
    documentThread: THREAD,
    ports,
  });
  if (templates) {
    await mkdir(path.dirname(templatesFile(home)));
    await writeFile(templatesFile(home), JSON.stringify({ date: '2099-01-01', apis: templates }));
  }
  await session.findServer();
  return { session, keys, home, openSettings: async () => undefined };
}

/** Answers the text dialogs in order; a dialog without an answer is closed. */
function type(...answers: (string | undefined)[]): void {
  ui.input = () => answers.shift();
}
const WHICH_API = 'Which server or API do you want to add?';
/** Picks the items with these labels, one per picker, and notes the titles of all pickers shown. The server is always another one than the known APIs. */
function choose(...labels: string[]): string[] {
  const shown: string[] = [];
  ui.pick = (items, options) => {
    if (options.placeHolder === WHICH_API) return items.find((i) => i.label.endsWith('Another address…'));
    shown.push(options.placeHolder ?? '');
    const label = labels.shift();
    return items.find((i) => i.label === label);
  };
  return shown;
}

test('the first server is added with its model, and the chat uses it', async () => {
  const d = await commands();
  type(mock.url);
  const pickers = choose('mock-small:3b');
  await addServer(d);
  assert.equal(pickers.length, 1, 'with no other server there is nothing to ask about modes');
  assert.deepEqual(config.user, { 'automcode.servers': [{ url: mock.url, model: 'mock-small:3b', name: 'local' }] });
  await d.session.findServer();
  assert.equal(d.session.status.model, 'mock-small:3b');
});

test('the model picked for the first server counts, not one an older setting names', async () => {
  config.user['automcode.model'] = 'mock-coder:7b';
  const d = await commands();
  type(mock.url);
  choose('mock-small:3b');
  await addServer(d);
  await d.session.findServer();
  assert.equal(d.session.status.model, 'mock-small:3b');
});

test('leaving Add LLM Server before its last step writes nothing, not even the key', async () => {
  const d = await commands();
  type(`${locked.url}/v1/chat/completions`, 'test-key-123');
  choose(); // closes the model picker
  await addServer(d);
  assert.deepEqual(config.user, {});
  assert.deepEqual(await d.keys.all(), {});

  type(`${locked.url}/v1/chat/completions`, 'test-key-123');
  choose('mock-coder:7b');
  await addServer(d);
  assert.deepEqual(await d.keys.all(), { [locked.url]: 'test-key-123' });
  await d.session.findServer();
  assert.equal(d.session.status.model, 'mock-coder:7b');
});

test('"Add Anyway" keeps the key that was typed', async (t) => {
  // wants a key, and breaks the connection once it gets one
  const broken = createServer((req, res) => {
    if (req.headers.authorization || req.headers['x-api-key']) return void res.destroy();
    res.writeHead(401).end();
  });
  await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    broken.closeAllConnections();
    broken.close();
  });
  const addr = broken.address();
  const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  const d = await commands();
  type(url, 'test-key-123', 'my-model');
  choose();
  ui.button = (_message, buttons) => buttons.find((b) => b === 'Add Anyway');
  await addServer(d);
  assert.deepEqual(config.user['automcode.servers'], [{ url, model: 'my-model', name: 'local' }]);
  assert.deepEqual(await d.keys.all(), { [url]: 'test-key-123' });
});

test('a refused key adds nothing and is not kept', async () => {
  const d = await commands();
  type(`${locked.url}/v1/chat/completions`, 'wrong');
  choose();
  await addServer(d);
  assert.deepEqual([config.user, await d.keys.all()], [{}, {}]);
  assert.match(ui.messages.at(-1) ?? '', /Nothing was added\.$/);
});

test('a choice is written where it counts: in the workspace when that has a value of its own', async () => {
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }];
  config.workspace['automcode.model'] = 'mock-coder:7b';
  config.workspace['automcode.models'] = { plan: 'mock-coder:7b' };
  const d = await commands();
  const url = `${mock.url}/v1`;
  type(url);
  choose('mock-small:3b', 'Every mode');
  await addServer(d);
  assert.equal(readSettings().model, 'local');
  assert.equal(config.user['automcode.model'], undefined);

  type(url);
  choose('mock-coder:7b', 'Plan mode');
  await addServer(d);
  const name = (config.user['automcode.servers'] as { name: string }[]).at(-1)?.name;
  assert.equal(readSettings().models.plan, name);

  type(`${locked.url}/v1`, 'test-key-123');
  choose('No fixed model', 'Ask mode');
  await addServer(d);
  assert.deepEqual(Object.keys(config.workspace['automcode.models'] as object), ['plan'], 'the workspace says nothing about Ask');
  await d.session.findServer();
  const { ask, plan, build } = d.session.status.routes ?? {};
  assert.deepEqual([build?.model, plan?.model, ask?.host], ['mock-small:3b', 'mock-coder:7b', new URL(locked.url).host]);
});

test('adding a server that is there already only stores its new key', async () => {
  const url = `${locked.url}/v1/chat/completions`;
  config.user['automcode.servers'] = [{ url, model: 'mock-coder:7b', name: 'gateway' }];
  const d = await commands();
  assert.equal(d.session.status.state, 'offline');
  type(url, 'test-key-123');
  choose('mock-coder:7b');
  await addServer(d);
  assert.equal((config.user['automcode.servers'] as unknown[]).length, 1);
  assert.equal(d.session.status.state, 'connected');
  assert.match(ui.messages.at(-1) ?? '', /already in automcode\.servers as gateway\. Its new API key is stored\./);
});

test('Add LLM Server lists the known APIs by where they are, with their addresses', async () => {
  const d = await commands();
  const shown = pickers();
  await addServer(d);
  const [{ text, items }] = shown;
  assert.equal(text, `AutomCode: Add LLM Server | ${WHICH_API}`);
  const at = (label: string): number => items.findIndex((i) => i.startsWith(label));
  const order = ['On this PC', 'Ollama | http://127.0.0.1:11434', 'LiteLLM', 'Online: your code leaves this PC', 'Claude | https://api.anthropic.com/v1/messages', 'Microsoft Foundry | https://{resource}.', '$(link) Another address…'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((i) => i >= 0) && !items.includes('In your network'), items.join('\n'));
  assert.deepEqual(config.user, {}, 'closing the list changes nothing');
});

test('a known API: its blanks are asked for, it gets its name, and a model that is not in the list can be typed', async () => {
  const gw = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, apis: ['openai'], prefixes: ['/blue/v1'], models: ['m1', 'm2'] });
  try {
    const url = `${gw.url}/{team}/v1/chat/completions`;
    const d = await commands([], { 'My gateway': { url } });
    const asked: string[] = [];
    const answers = ['blue', 'm3', 'blue', '  ', 'no'];
    ui.input = (options) => {
      asked.push(String(options.prompt));
      return answers.shift();
    };
    pickers('My gateway', '$(edit) Another name…');
    await addServer(d);
    assert.deepEqual(asked, [`Enter the {team} of the address ${url}`, "Enter the model name as the server's docs give it."]);
    const first = { url: `${gw.url}/blue/v1/chat/completions`, model: 'm3', name: 'My gateway' };
    assert.deepEqual(config.user['automcode.servers'], [first]);

    await d.session.findServer();
    pickers('My gateway', 'm2', 'Only add it');
    await addServer(d);
    assert.deepEqual(config.user['automcode.servers'], [first, { ...first, model: 'm2', name: 'My gateway-2' }]);
    pickers('My gateway');
    await addServer(d);
    assert.equal((config.user['automcode.servers'] as unknown[]).length, 2, 'a blank left empty ends it');
  } finally {
    await gw.close();
  }
});

test('an online API asks for its key first, also when it would not say that it needs one', async (t) => {
  // stands in for the server outside: it has no model list, and says nothing about a key
  const keys: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
    assert.equal(new URL(url).origin, 'https://eu.example.com');
    // the first question is whether it is an Ollama server, which takes the key in another field
    const headers = new Headers(init.headers);
    keys.push(headers.get('x-api-key') ?? headers.get('authorization')?.replace('Bearer ', '') ?? null);
    return new Response('{}', { status: 404 });
  });
  const d = await commands([], { Cloud: { url: 'https://{region}.example.com/v1/messages' } });
  type('eu', undefined);
  pickers('Cloud');
  await addServer(d);
  assert.deepEqual([keys, config.user], [[], {}], 'without a key nothing is asked');

  type('eu', 'test-key-123', 'my-model');
  pickers('Cloud');
  await addServer(d);
  assert.ok(keys.length > 0 && keys.every((k) => k === 'test-key-123'), JSON.stringify(keys));
  assert.deepEqual(config.user, { 'automcode.servers': [{ url: 'https://eu.example.com/v1/messages', model: 'my-model', name: 'Cloud' }] });
  assert.deepEqual(await d.keys.all(), { 'https://eu.example.com': 'test-key-123' });
});

test('Edit API Templates opens the file, and brings it back when it is gone', async () => {
  const d = await commands();
  const file = templatesFile(d.home);
  await rm(file);
  await editTemplates(d);
  assert.deepEqual(ui.ran.at(-1), ['showTextDocument', file]);
  assert.match(await readFile(file, 'utf8'), /"Claude"/);
});

test('Set API Key asks for the server that needs one, and the chat connects', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }, { url: `${locked.url}/v1/chat/completions`, name: 'gateway' }];
  const d = await commands();
  assert.deepEqual(d.session.status.servers, { connected: 1, total: 2 });
  type('test-key-123');
  await setApiKey(d);
  assert.deepEqual(d.session.status.servers, { connected: 2, total: 2 });
});

/** Picks one label per picker, or ticks exactly those of a list, and notes what each picker showed. */
function pickers(...labels: (string | string[])[]): { text: string; items: string[] }[] {
  const shown: { text: string; items: string[] }[] = [];
  ui.pick = (items, options) => {
    const tick = (i: (typeof items)[number]): string => (options.canPickMany ? (i.picked ? '[x] ' : '[ ] ') : '');
    shown.push({ text: `${options.title} | ${options.placeHolder}`, items: items.filter((i) => i.label).map((i) => tick(i) + (i.description ? `${i.label} | ${String(i.description)}` : i.label)) });
    const label = labels.shift();
    if (Array.isArray(label)) {
      assert.ok(options.canPickMany);
      return items.filter((i) => label.includes(i.label));
    }
    const item = items.find((i) => i.label === label);
    assert.ok(item || label === undefined, `no "${label}" in ${items.map((i) => i.label).join(', ')}`);
    return item;
  };
  return shown;
}
/** Presses a button on the modal questions; the first one that isn't there closes the dialog. */
const press = (button?: string): void => void (ui.button = (_message, buttons) => buttons.find((b) => b === button));
const TWO = (): object[] => [
  { url: mock.url, name: 'home' },
  { url: gpu.url, name: 'gpu' },
];

test('Diag gets its own model, and the status names it for Diag only', async () => {
  config.user['automcode.servers'] = TWO();
  const d = await commands();
  const shown = pickers('Diag', 'big:70b');
  await assignModels(d);
  assert.deepEqual(shown[0].items, [
    'Default | mock-coder:7b on home',
    'Ask | the default: mock-coder:7b on home',
    'Plan | the default: mock-coder:7b on home',
    'Build | the default: mock-coder:7b on home',
    'Diag | the default: mock-coder:7b on home',
    'Summaries | the model of the latest request',
  ]);
  assert.deepEqual(shown[1].items, [
    `home · ${new URL(mock.url).host}`, 'mock-coder:7b | default', 'mock-small:3b | 3B · Q4_K_M', 'mock-notools:1b | 1B · Q4_K_M', 'mock-vision:4b | 4B · Q4_K_M',
    `gpu · ${new URL(gpu.url).host}`, 'big:70b | ?B · Q4_K_M', 'mock-small:3b | ?B · Q4_K_M',
    'Use the default | mock-coder:7b on home',
  ]);
  assert.deepEqual(config.user['automcode.models'], { diag: 'big:70b' });
  await d.session.reroute();
  const { ask, diag } = d.session.status.routes ?? {};
  assert.deepEqual([ask?.model, diag?.model, diag?.server, diag?.routed], ['mock-coder:7b', 'big:70b', 'gpu', true]);

  // back to the default: the key goes, and no empty text stays behind
  const again = pickers('Diag', 'Use the default');
  await assignModels(d);
  assert.equal(again[0].items[4], 'Diag | big:70b on gpu');
  assert.equal('automcode.models' in config.user, false);
});

test('the default and the summaries can be assigned too, and given back', async () => {
  config.user['automcode.servers'] = TWO();
  config.user['automcode.models'] = { plan: 'gpu' };
  const d = await commands();
  pickers('Summaries', 'mock-notools:1b');
  await assignModels(d);
  assert.deepEqual(config.user['automcode.models'], { plan: 'gpu', summary: 'mock-notools:1b' });
  assert.equal(readSettings().summaryModel, 'mock-notools:1b');
  pickers('Default', 'big:70b');
  await assignModels(d);
  assert.equal(config.user['automcode.model'], 'big:70b');
  await d.session.reroute();
  const shown = pickers('Default', 'Let AutomCode choose');
  await assignModels(d);
  assert.deepEqual([shown[0].items[0], shown[0].items[5]], ['Default | big:70b on gpu', 'Summaries | mock-notools:1b on home']);
  assert.equal(shown[1].items.at(-1), "Let AutomCode choose | the first server's model: mock-coder:7b on home");
  assert.equal('automcode.model' in config.user, false);
});

test('a mode with a value in the workspace is changed there, and given back in both places', async () => {
  config.user['automcode.servers'] = TWO();
  config.user['automcode.models'] = { plan: 'mock-small:3b', ask: 'gpu' };
  config.workspace['automcode.models'] = { plan: 'mock-notools:1b' };
  const d = await commands();
  pickers('Plan', 'big:70b');
  await assignModels(d);
  assert.deepEqual([config.user['automcode.models'], config.workspace['automcode.models']], [{ plan: 'mock-small:3b', ask: 'gpu' }, { plan: 'big:70b' }]);
  pickers('Plan', 'Use the default');
  await assignModels(d);
  assert.deepEqual([config.user['automcode.models'], config.workspace['automcode.models']], [{ ask: 'gpu' }, undefined]);
});

test('a model that two servers have is written as the name of the server whose model it is', async () => {
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }, { url: gpu.url, name: 'gpu', model: 'mock-small:3b' }];
  const d = await commands();
  ui.pick = (items) => items.find((i) => i.label === 'Diag') ?? items.filter((i) => i.label === 'mock-small:3b').at(-1);
  await assignModels(d);
  // the entry of gpu names it, so it is found there first
  assert.deepEqual(config.user['automcode.models'], { diag: 'mock-small:3b' });
  await d.session.reroute();
  assert.equal(d.session.status.routes?.diag?.server, 'gpu');

  config.user['automcode.servers'] = [{ url: mock.url, name: 'home', model: 'mock-small:3b' }, { url: gpu.url, name: 'gpu', model: 'mock-small:3b' }];
  await d.session.findServer();
  await assignModels(d);
  assert.deepEqual(config.user['automcode.models'], { diag: 'gpu' });
});

// ---------- Manage LLMs ----------

const MODEL = '$(symbol-method) Change the model…';
const SHOWN = '$(eye) Choose the models AutomCode shows…';
const REMOVE = '$(trash) Remove the server…';

test('Manage LLMs lists the servers with the models in use on them, and what can be changed about each', async () => {
  config.user['automcode.servers'] = [...TWO(), { url: `${locked.url}/v1`, name: 'gateway' }, { url: 'http://127.0.0.1:9', name: 'off' }];
  config.user['automcode.models'] = { plan: 'mock-small:3b', diag: 'big:70b' };
  const d = await commands();
  ui.pick = (items) => {
    assert.deepEqual(items.map((i) => [i.label, i.description, i.detail]).slice(0, 2), [
      ['home', 'mock-coder:7b (default), mock-small:3b (Plan)', `${new URL(mock.url).host} · 5 models`],
      ['gpu', 'big:70b (Diag)', `${new URL(gpu.url).host} · 2 models`],
    ]);
    return undefined;
  };
  await manageLlms(d);
  const shown = pickers('gpu');
  await manageLlms(d);
  assert.deepEqual(shown[0].items.slice(2), ['$(key) gateway | needs an API key', "$(warning) off | isn't connected", '$(add) Add LLM server…', '$(edit) Edit API templates | the file with the addresses and special fields of the known APIs']);
  assert.deepEqual(shown[1].items, [`${MODEL} | none fixed: the first one the server lists`, `${SHOWN} | 2 models`, '$(key) Set the API key…', REMOVE]);
  assert.equal(shown.length, 3, 'closing that leads back to the servers');

  // the key of the server that was picked, without asking which one
  const key = pickers('$(key) gateway', '$(key) Set the API key…');
  type('test-key-123');
  await manageLlms(d);
  assert.deepEqual(key[1].items, [`${MODEL} | none fixed: the first one the server lists`, '$(key) Set the API key… | the server needs one', REMOVE], 'it has no models to show yet');
  assert.deepEqual(d.session.serverList.map((s) => s.connected), [true, true, true, false]);

  const { apis } = await d.session.readApis();
  const add = pickers('$(add) Add LLM server…');
  await manageLlms(d);
  assert.equal(add[1].items.filter((i) => apis.some((t) => i.startsWith(t.name))).length, apis.length);
  pickers('$(edit) Edit API templates');
  await manageLlms(d);
  assert.deepEqual(ui.ran.at(-1), ['showTextDocument', templatesFile(d.home)]);
});

test('another model for a server: what used the old one follows, a mode with another one of its models stays', async () => {
  config.user['automcode.servers'] = [mock.url, { url: gpu.url, name: 'gpu', temperature: 0.5 }];
  config.user['automcode.model'] = 'mock-coder:7b';
  config.user['automcode.models'] = { plan: 'local', ask: 'mock-notools:1b', diag: 'gpu' };
  const d = await commands();
  const before = structuredClone(config);
  const shown = pickers('local', MODEL);
  await manageLlms(d);
  assert.deepEqual(config, before, 'the question was closed');
  assert.match(shown[2].text, /^AutomCode: Change the Model of local \| Which model should AutomCode use on local\?/);
  assert.deepEqual(shown[2].items.slice(-3), ['mock-vision:4b | 4B · Q4_K_M', 'No fixed model | use the first one the server lists', "$(edit) Another name… | a model that isn't in the list"]);

  const change = async (server: string, ...answers: string[]): Promise<string[]> => {
    pickers(server, MODEL, ...answers);
    await manageLlms(d);
    await d.session.findServer();
    const { routes } = d.session.status;
    return [routes?.build?.model, routes?.plan?.model, routes?.ask?.model, routes?.diag?.model].map(String);
  };
  assert.deepEqual(await change('local', 'mock-small:3b'), ['mock-small:3b', 'mock-small:3b', 'mock-notools:1b', 'big:70b']);
  assert.deepEqual(config.user['automcode.servers'], [{ url: mock.url, model: 'mock-small:3b', name: 'local' }, { url: gpu.url, name: 'gpu', temperature: 0.5 }]);
  assert.equal(config.user['automcode.model'], 'local');
  assert.equal(ui.messages.at(-1), 'local now uses mock-small:3b.');

  type(' my-model ');
  assert.deepEqual(await change('gpu', '$(edit) Another name…'), ['mock-small:3b', 'mock-small:3b', 'mock-notools:1b', 'my-model']);
  assert.deepEqual((config.user['automcode.servers'] as unknown[])[1], { url: gpu.url, name: 'gpu', temperature: 0.5, model: 'my-model' });
  assert.deepEqual(await change('local', 'No fixed model'), ['mock-coder:7b', 'mock-coder:7b', 'mock-notools:1b', 'my-model']);
  assert.deepEqual((config.user['automcode.servers'] as unknown[])[0], { url: mock.url, name: 'local' });
});

test('a server that is off gets another model by its name, and the modes that named the old one keep their server', async () => {
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }, { url: 'http://127.0.0.1:9', name: 'off', model: 'old-model' }];
  config.user['automcode.models'] = { plan: 'old-model', diag: 'off' };
  const d = await commands();
  pickers('$(warning) off', MODEL);
  ui.input = (options) => {
    assert.match(options.prompt ?? '', /^off isn't connected\. Enter the model name/);
    assert.equal(options.value, 'old-model');
    return 'my-model';
  };
  await manageLlms(d);
  assert.deepEqual((config.user['automcode.servers'] as unknown[])[1], { url: 'http://127.0.0.1:9', name: 'off', model: 'my-model' });
  assert.deepEqual(config.user['automcode.models'], { plan: 'off', diag: 'off' });
});

test('a hidden model leaves the pickers and is never chosen by itself; a tick brings it back', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }];
  const d = await commands();
  const shown = pickers('local', SHOWN, ['mock-small:3b', 'mock-notools:1b', 'mock-vision:4b'], 'Let AutomCode choose', 'local');
  await manageLlms(d);
  assert.deepEqual(shown[2].items, ['[x] mock-coder:7b | default', '[x] mock-small:3b | 3B · Q4_K_M', '[x] mock-notools:1b | 1B · Q4_K_M', '[x] mock-vision:4b | 4B · Q4_K_M', '[x] gpt-oss:120b-cloud | 116.8B']);
  assert.match(shown[2].text, /^AutomCode: Models of local \| .*AutomCode never deletes a model on the server/);
  // the default uses one of them, so it is named first
  assert.equal(shown[3].text, 'AutomCode: Hide 2 models | Default uses a model you hide. Choose the model to use instead');
  assert.deepEqual(shown[3].items, ['mock-small:3b | 3B · Q4_K_M', 'mock-notools:1b | 1B · Q4_K_M', 'mock-vision:4b | 4B · Q4_K_M', "Let AutomCode choose | the first server's model: mock-small:3b on local"]);
  // the servers come back, up to date
  assert.equal(shown[4].items[0], 'local | mock-small:3b (default)');
  assert.equal(shown[5].items[1], `${SHOWN} | 5 models, 2 hidden`);
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-coder:7b', 'gpt-oss:120b-cloud']);
  assert.equal(d.session.status.model, 'mock-small:3b');

  const picker = pickers();
  await selectModel(d);
  assert.deepEqual(picker[0].items.slice(0, 4), ['mock-small:3b | default', 'mock-notools:1b | 1B · Q4_K_M', 'mock-vision:4b | 4B · Q4_K_M', '$(checklist) Assign models to modes… | a model of its own for Diag, for example']);

  // named in the settings it still works
  config.user['automcode.models'] = { diag: 'mock-coder:7b' };
  await d.session.reroute();
  assert.deepEqual([d.session.status.routes?.diag?.model, d.session.status.routes?.diag?.note], ['mock-coder:7b', undefined]);
  delete config.user['automcode.models'];
  await d.session.reroute();

  // one comes back while another goes, in one visit
  const ticks = pickers('local', SHOWN, ['mock-coder:7b', 'mock-small:3b', 'mock-notools:1b', 'gpt-oss:120b-cloud']);
  await manageLlms(d);
  assert.deepEqual(ticks[2].items.slice(0, 2), ['[ ] mock-coder:7b | 7B · Q4_K_M', '[x] mock-small:3b | default']);
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-vision:4b']);
  assert.equal(d.session.status.model, 'mock-coder:7b');
  pickers('local', SHOWN, ['mock-coder:7b', 'mock-small:3b', 'mock-notools:1b', 'mock-vision:4b', 'gpt-oss:120b-cloud']);
  await manageLlms(d);
  assert.equal('automcode.hiddenModels' in config.user, false);
});

test('hiding a model asks what the modes use instead; closing that question changes nothing', async () => {
  config.user['automcode.servers'] = TWO();
  config.user['automcode.model'] = 'big:70b';
  config.user['automcode.models'] = { plan: 'gpu', diag: 'mock-small:3b', summary: 'big:70b' };
  config.workspace['automcode.models'] = { ask: 'big:70b' };
  const d = await commands();
  const before = structuredClone(config);
  const shown = pickers('gpu', SHOWN, ['mock-small:3b']);
  await manageLlms(d);
  assert.deepEqual(config, before);
  // Plan names the server, whose model it is
  assert.equal(shown[3].text, 'AutomCode: Hide big:70b | Default, Ask, Plan and Summaries use big:70b. Choose the model to use instead');

  pickers('gpu', SHOWN, ['mock-small:3b'], 'mock-notools:1b');
  await manageLlms(d);
  assert.equal(config.user['automcode.model'], 'mock-notools:1b');
  assert.deepEqual(config.user['automcode.models'], { plan: 'mock-notools:1b', diag: 'mock-small:3b', summary: 'mock-notools:1b' });
  assert.deepEqual(config.workspace['automcode.models'], { ask: 'mock-notools:1b' });
});

test('hiding the only model asks once more, and the chat says how to get it back', async () => {
  config.user['automcode.servers'] = [{ url: gpu.url }];
  config.user['automcode.hiddenModels'] = ['mock-small:3b'];
  const d = await commands();
  pickers('local', SHOWN, []);
  press();
  await manageLlms(d);
  assert.match(ui.messages.at(-1) ?? '', /^Hide big:70b\?\nDefault uses big:70b, and no other model is available now\. Manage LLMs can show it again\.$/);
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-small:3b']);
  pickers('local', SHOWN, []);
  press('Hide');
  await manageLlms(d);
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-small:3b', 'big:70b']);
  assert.match(d.session.status.problem ?? '', /Every model AutomCode could use is hidden\. "AutomCode: Manage LLMs" shows one again\./);
  const picker = pickers();
  await selectModel(d);
  assert.equal(picker[0].items[0], '$(info) Every model of local is hidden');
});

test('removing a server takes the right entry, also behind a broken one, and the others keep their names', async () => {
  // without names: local, local-<port of gpu> and llm; the first entry can't be used
  config.user['automcode.servers'] = [{ name: 'broken' }, { url: mock.url }, gpu.url, { url: 'https://llm.example.com/v1', model: 'my-model' }];
  config.user['automcode.models'] = { plan: `local-${new URL(gpu.url).port}` };
  const d = await commands();
  const second = `local-${new URL(gpu.url).port}`;
  assert.deepEqual(d.session.serverList.map((s) => s.name), ['local', second, 'llm']);
  pickers('local', REMOVE, 'Let AutomCode choose');
  press('Remove');
  await manageLlms(d);
  assert.deepEqual(config.user['automcode.servers'], [{ name: 'broken' }, { url: gpu.url, name: second }, { url: 'https://llm.example.com/v1', model: 'my-model', name: 'llm' }]);
  await d.session.findServer();
  assert.equal(d.session.status.routes?.plan?.server, second, 'Plan still finds its server by name');
  assert.match(ui.messages.join('\n'), new RegExp(`Remove local \\(.+\\) from AutomCode\\?\nAutomCode only takes the server off its list\\. The server and its models stay as they are\\.\n\nDefault then uses big:70b on ${second}\\.\n`));
});

test('removing a server replaces what names it or its model, in both places, and cancelling changes nothing', async () => {
  config.user['automcode.servers'] = TWO();
  config.user['automcode.model'] = 'GPU';
  config.user['automcode.models'] = { plan: 'big:70b', build: 'mock-small:3b', summary: 'gpu' };
  config.workspace['automcode.models'] = { diag: 'gpu', build: 'mock-coder:7b' };
  const d = await commands();
  const before = structuredClone(config);
  pickers('gpu', REMOVE, 'mock-notools:1b');
  press();
  await manageLlms(d);
  assert.deepEqual(config, before, 'the question was closed');

  const shown = pickers('gpu', REMOVE, 'mock-notools:1b');
  press('Remove');
  await manageLlms(d);
  assert.equal(shown[2].text, 'AutomCode: Remove gpu | Default, Plan, Diag and Summaries use gpu. Choose the model to use instead');
  assert.deepEqual(config.user, {
    'automcode.servers': [{ url: mock.url, name: 'home' }],
    'automcode.model': 'mock-notools:1b',
    'automcode.models': { plan: 'mock-notools:1b', build: 'mock-small:3b', summary: 'mock-notools:1b' },
  });
  assert.deepEqual(config.workspace, { 'automcode.models': { diag: 'mock-notools:1b', build: 'mock-coder:7b' } });
});

test('a server that is not connected can go too, with the modes that name it', async () => {
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }, { url: `${locked.url}/v1`, name: 'gateway', model: 'my-model' }];
  config.user['automcode.models'] = { plan: 'gateway', diag: 'my-model', ask: 'mock-small:3b' };
  const d = await commands();
  const shown = pickers('$(key) gateway', REMOVE, 'Use the default');
  press('Remove');
  await manageLlms(d);
  assert.match(shown[2].text, /Plan and Diag use gateway\./);
  assert.deepEqual(config.user['automcode.models'], { ask: 'mock-small:3b' });
});

test('the API key can go with the last server that uses it, and only then', async () => {
  const url = `${locked.url}/v1/chat/completions`;
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }, { url, model: 'mock-coder:7b', name: 'one' }, { url, model: 'mock-small:3b', name: 'two' }];
  const d = await commands();
  await d.keys.set(locked.url, 'test-key-123');
  await d.session.findServer();
  const asked: string[][] = [];
  const remove = async (name: string, button: string): Promise<void> => {
    pickers(name, REMOVE);
    ui.button = (_message, buttons) => {
      if (buttons.length > 0) asked.push(buttons);
      return buttons.find((b) => b === button);
    };
    await manageLlms(d);
    await d.session.findServer();
  };
  await remove('one', 'Remove');
  assert.deepEqual(asked.shift(), ['Remove'], 'the entry "two" still needs the key');
  assert.deepEqual(Object.keys(await d.keys.all()), [locked.url]);
  await remove('two', 'Remove and Delete Key');
  assert.deepEqual(asked.shift(), ['Remove', 'Remove and Delete Key']);
  assert.deepEqual(await d.keys.all(), {});
  assert.deepEqual(config.user['automcode.servers'], [{ url: mock.url, name: 'home' }]);
});

test('removing the last server says what AutomCode does then', async () => {
  config.user['automcode.servers'] = [{ url: mock.url, name: 'home' }];
  config.user['automcode.model'] = 'home';
  const d = await commands();
  pickers('home', REMOVE);
  press();
  await manageLlms(d);
  assert.match(ui.messages.at(-1) ?? '', /Default uses home, and no other model is available now\.\n\nIt is the last one on the list, so AutomCode then searches this PC again, and a server that runs here can reappear\.$/);
  config.user['automcode.server.url'] = gpu.url;
  pickers('home', REMOVE);
  press('Remove');
  await manageLlms(d);
  assert.match(ui.messages.at(-2) ?? '', /so AutomCode then uses automcode\.server\.url \(http:\/\/127\.0\.0\.1:\d+\)\.$/);
  assert.deepEqual(config.user, { 'automcode.server.url': gpu.url });
  await d.session.findServer();
  assert.equal(d.session.status.model, 'big:70b');
  const shown = pickers('local', '$(gear) Set in automcode.server.url');
  await manageLlms(d);
  assert.equal(shown.length, 2, 'it opens the settings');
});

test('a server found by the search has no entry to change or remove', async () => {
  const d = await commands([Number(new URL(gpu.url).port)]);
  assert.equal(d.session.serverSource, 'discover');
  const shown = pickers('ollama', SHOWN, ['big:70b']);
  await manageLlms(d);
  assert.deepEqual(shown[1].items, [`${SHOWN} | 2 models`, '$(key) Set the API key…']);
  assert.deepEqual(config.user, { 'automcode.hiddenModels': ['mock-small:3b'] });

  // hidden, and its server is gone: it can still come back
  const nothing = await commands();
  const rest = pickers('$(eye) Show again: mock-small:3b');
  await manageLlms(nothing);
  assert.deepEqual(rest[0].items.slice(0, 2), ['Hidden, and on no connected server', '$(eye) Show again: mock-small:3b']);
  assert.deepEqual(config.user, {});
  assert.match(rest[1].text, /No LLM server is connected or set up/);
  assert.equal(rest[1].items.length, 2, 'only Add LLM server and Edit API templates are left');
});

test('the model picker leads to both commands', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }];
  const d = await commands();
  const assign = pickers('$(checklist) Assign models to modes…');
  await selectModel(d);
  assert.match(assign[1].text, /^AutomCode: Assign Models to Modes/);
  const manage = pickers('$(edit) Manage LLMs…');
  await selectModel(d);
  assert.match(manage[1].text, /^AutomCode: Manage LLMs/);
});

test('an API with hundreds of models shows those in use, and the rest behind one row', async (t) => {
  const models = Array.from({ length: 40 }, (_, i) => `model-${i}`);
  const big = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, models });
  t.after(() => big.close());
  config.user['automcode.servers'] = [{ url: big.url, name: 'big' }, { url: gpu.url, name: 'gpu' }];
  config.user['automcode.models'] = { plan: 'model-7' };
  const d = await commands();
  const ALL = '$(list-unordered) All 40 models of big…';
  const shown = pickers(ALL, 'model-30');
  await selectModel(d);
  assert.deepEqual(shown[0].items.slice(0, 5), [`big · ${new URL(big.url).host}`, 'model-0 | default', 'model-7 | Plan', ALL, `gpu · ${new URL(gpu.url).host}`]);
  assert.match(shown[1].text, /^AutomCode: Select Model \| The models of big: type a part of the name/);
  assert.equal(shown[1].items.length, 40);
  assert.equal(config.user['automcode.model'], 'model-30');

  const assign = pickers('Diag', ALL, 'model-31');
  await assignModels(d);
  assert.equal(assign[1].items.at(-1)?.startsWith('Use the default'), true);
  assert.deepEqual(config.user['automcode.models'], { plan: 'model-7', diag: 'model-31' });
  pickers('Diag', ALL);
  await assignModels(d);
  assert.deepEqual(config.user['automcode.models'], { plan: 'model-7', diag: 'model-31' }, 'closing the long list changes nothing');
});

test('the model picker sets the default; a cloud model is refused', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }];
  const d = await commands();
  choose('mock-small:3b');
  await selectModel(d);
  assert.equal(config.user['automcode.model'], 'mock-small:3b');
  choose('$(cloud) gpt-oss:120b-cloud');
  await selectModel(d);
  assert.equal(config.user['automcode.model'], 'mock-small:3b');
  assert.match(ui.messages.at(-1) ?? '', /runs in the cloud/);
});

test('in a mode with a model of its own, the model picker changes that one and leaves the others', async () => {
  config.user['automcode.servers'] = TWO();
  // also one that is the same as the default, and one that no server has now
  for (const own of ['big:70b', 'mock-coder:7b', 'gone:1b']) {
    config.user['automcode.models'] = { diag: own, plan: 'gpu' };
    const d = await commands();
    const diag = pickers('mock-small:3b');
    await selectModel(d, 'diag');
    assert.match(diag[0].text, /The model for Diag\. The other modes keep theirs$/);
    assert.deepEqual([config.user['automcode.model'], config.user['automcode.models']], [undefined, { diag: 'mock-small:3b', plan: 'gpu' }], own);
    const ask = pickers('mock-notools:1b');
    await selectModel(d, 'ask');
    assert.match(ask[0].text, /The default model for every mode without its own in automcode\.models$/);
    assert.deepEqual([config.user['automcode.model'], config.user['automcode.models']], ['mock-notools:1b', { diag: 'mock-small:3b', plan: 'gpu' }], own);
    delete config.user['automcode.model'];
  }
});
