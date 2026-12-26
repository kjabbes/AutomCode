import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { SecretStorage } from 'vscode';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { ChatSession } from '../src/chat/session';
import { ApiKeyStore } from '../src/keys';
import { createGuardedFetch } from '../src/net/guard';
import { allowedHostsFor } from '../src/providers/servers';
import { readSettings, readWorkspace } from '../src/settings';
import { addServer, assignModels, manageLlms, selectModel, setApiKey } from '../src/ui/serverCommands';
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
async function commands(ports: number[] = []) {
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
  await session.findServer();
  return { session, keys, openSettings: async () => undefined };
}

/** Answers the text dialogs in order; a dialog without an answer is closed. */
function type(...answers: (string | undefined)[]): void {
  ui.input = () => answers.shift();
}
/** Picks the items with these labels, one per picker, and notes the titles of all pickers shown. */
function choose(...labels: string[]): string[] {
  const shown: string[] = [];
  ui.pick = (items, options) => {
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
  ui.button = (_message, buttons) => buttons.find((b) => b === 'Add Anyway');
  await addServer(d);
  assert.deepEqual(config.user['automcode.servers'], [{ url, model: 'my-model', name: 'local' }]);
  assert.deepEqual(await d.keys.all(), { [url]: 'test-key-123' });
});

test('a refused key adds nothing and is not kept', async () => {
  const d = await commands();
  type(`${locked.url}/v1/chat/completions`, 'wrong');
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
  choose('Decide later', 'Ask mode');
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

test('Set API Key asks for the server that needs one, and the chat connects', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }, { url: `${locked.url}/v1/chat/completions`, name: 'gateway' }];
  const d = await commands();
  assert.deepEqual(d.session.status.servers, { connected: 1, total: 2 });
  type('test-key-123');
  await setApiKey(d);
  assert.deepEqual(d.session.status.servers, { connected: 2, total: 2 });
});

/** Answers the pickers like `choose`, and notes what each one showed. */
function pickers(...labels: string[]): { text: string; items: string[] }[] {
  const shown: { text: string; items: string[] }[] = [];
  ui.pick = (items, options) => {
    shown.push({ text: `${options.title} | ${options.placeHolder}`, items: items.filter((i) => i.label).map((i) => (i.description ? `${i.label} | ${String(i.description)}` : i.label)) });
    const label = labels.shift();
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

test('a hidden model leaves the pickers and is never chosen by itself; Show again brings it back', async () => {
  config.user['automcode.servers'] = [{ url: mock.url }];
  const d = await commands();
  const shown = pickers('$(eye-closed) Hide mock-coder:7b', 'Let AutomCode choose', '$(eye-closed) Hide gpt-oss:120b-cloud');
  await manageLlms(d);
  assert.deepEqual(shown[0].items, [
    `local · ${new URL(mock.url).host}`,
    '$(eye-closed) Hide mock-coder:7b | default', '$(eye-closed) Hide mock-small:3b | 3B · Q4_K_M', '$(eye-closed) Hide mock-notools:1b | 1B · Q4_K_M', '$(eye-closed) Hide mock-vision:4b | 4B · Q4_K_M', '$(eye-closed) Hide gpt-oss:120b-cloud | 116.8B',
    '$(trash) Remove the server local…',
  ]);
  assert.match(shown[0].text, /AutomCode never deletes a model on the server/);
  // the default uses it, so it is named first
  assert.equal(shown[1].text, 'AutomCode: Hide mock-coder:7b | Default uses mock-coder:7b. Choose the model to use instead');
  assert.deepEqual(shown[1].items, ['mock-small:3b | 3B · Q4_K_M', 'mock-notools:1b | 1B · Q4_K_M', 'mock-vision:4b | 4B · Q4_K_M', "Let AutomCode choose | the first server's model: mock-small:3b on local"]);
  // the list comes back after each one
  assert.deepEqual(shown[2].items.slice(1, 3), ['$(eye) Show again: mock-coder:7b | hidden', '$(eye-closed) Hide mock-small:3b | default']);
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

  pickers('$(eye) Show again: mock-coder:7b', '$(eye) Show again: gpt-oss:120b-cloud');
  await manageLlms(d);
  assert.equal('automcode.hiddenModels' in config.user, false);
  assert.equal(d.session.status.model, 'mock-coder:7b');
});

test('hiding a model asks what the modes use instead; closing that question changes nothing', async () => {
  config.user['automcode.servers'] = TWO();
  config.user['automcode.model'] = 'big:70b';
  config.user['automcode.models'] = { plan: 'gpu', diag: 'mock-small:3b', summary: 'big:70b' };
  config.workspace['automcode.models'] = { ask: 'big:70b' };
  const d = await commands();
  const before = structuredClone(config);
  const shown = pickers('$(eye-closed) Hide big:70b');
  await manageLlms(d);
  assert.deepEqual(config, before);
  // Plan names the server, whose model it is
  assert.equal(shown[1].text, 'AutomCode: Hide big:70b | Default, Ask, Plan and Summaries use big:70b. Choose the model to use instead');

  pickers('$(eye-closed) Hide big:70b', 'mock-notools:1b');
  await manageLlms(d);
  assert.equal(config.user['automcode.model'], 'mock-notools:1b');
  assert.deepEqual(config.user['automcode.models'], { plan: 'mock-notools:1b', diag: 'mock-small:3b', summary: 'mock-notools:1b' });
  assert.deepEqual(config.workspace['automcode.models'], { ask: 'mock-notools:1b' });
});

test('hiding the only model asks once more, and the chat says how to get it back', async () => {
  config.user['automcode.servers'] = [{ url: gpu.url }];
  config.user['automcode.hiddenModels'] = ['mock-small:3b'];
  const d = await commands();
  pickers('$(eye-closed) Hide big:70b');
  press();
  await manageLlms(d);
  assert.match(ui.messages.at(-1) ?? '', /^Hide big:70b\?\nDefault uses it, and no other model is available now\. Manage LLMs shows it again\.$/);
  assert.deepEqual(config.user['automcode.hiddenModels'], ['mock-small:3b']);
  pickers('$(eye-closed) Hide big:70b');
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
  pickers('$(trash) Remove the server local…', 'Let AutomCode choose');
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
  pickers('$(trash) Remove the server gpu…', 'mock-notools:1b');
  press();
  await manageLlms(d);
  assert.deepEqual(config, before, 'the question was closed');

  const shown = pickers('$(trash) Remove the server gpu…', 'mock-notools:1b');
  press('Remove');
  await manageLlms(d);
  assert.equal(shown[1].text, 'AutomCode: Remove gpu | Default, Plan, Diag and Summaries use gpu. Choose the model to use instead');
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
  const shown = pickers('$(trash) Remove the server gateway…', 'Use the default');
  press('Remove');
  await manageLlms(d);
  assert.match(shown[0].items.at(-1) ?? '', /isn't connected$/);
  assert.match(shown[1].text, /Plan and Diag use gateway\./);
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
    pickers(`$(trash) Remove the server ${name}…`);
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
  pickers('$(trash) Remove the server home…');
  press();
  await manageLlms(d);
  assert.match(ui.messages.at(-1) ?? '', /Default uses it, and no other model is available now\.\n\nIt is the last one on the list, so AutomCode then searches this PC again, and a server that runs here can reappear\.$/);
  config.user['automcode.server.url'] = gpu.url;
  pickers('$(trash) Remove the server home…');
  press('Remove');
  await manageLlms(d);
  assert.match(ui.messages.at(-2) ?? '', /so AutomCode then uses automcode\.server\.url \(http:\/\/127\.0\.0\.1:\d+\)\.$/);
  assert.deepEqual(config.user, { 'automcode.server.url': gpu.url });
  await d.session.findServer();
  assert.equal(d.session.status.model, 'big:70b');
  const shown = pickers('$(gear) local is set in automcode.server.url');
  await manageLlms(d);
  assert.equal(shown.length, 1, 'it opens the settings');
});

test('a server found by the search can only have its models hidden', async () => {
  const d = await commands([Number(new URL(gpu.url).port)]);
  assert.equal(d.session.serverSource, 'discover');
  const shown = pickers('$(eye-closed) Hide mock-small:3b');
  await manageLlms(d);
  assert.deepEqual(shown[0].items.slice(1), ['$(eye-closed) Hide big:70b | default', '$(eye-closed) Hide mock-small:3b | ?B · Q4_K_M']);
  assert.deepEqual(config.user, { 'automcode.hiddenModels': ['mock-small:3b'] });

  // hidden, and its server is gone: it can still come back
  const nothing = await commands();
  const rest = pickers('$(eye) Show again: mock-small:3b');
  press();
  await manageLlms(nothing);
  assert.deepEqual(rest[0].items, ['hidden, and on no connected server', '$(eye) Show again: mock-small:3b | hidden']);
  assert.deepEqual(config.user, {});
  assert.match(ui.messages.at(-1) ?? '', /nothing to manage yet/);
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
