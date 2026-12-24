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
import { addServer, selectModel, setApiKey } from '../src/ui/serverCommands';
import { config, reset, ui } from './fake/vscode';

// The commands that change the server settings, with the dialogs answered by the test.

type Mock = Awaited<ReturnType<typeof startMockServer>>;
let mock: Mock;
let locked: Mock;
const temps: string[] = [];

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0 });
  locked = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, apis: ['openai'], apiKey: 'test-key-123' });
});
after(async () => {
  await mock.close();
  await locked.close();
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});
beforeEach(() => reset());

/** The commands with a real session and key store on the settings of the fake window. */
async function commands() {
  const storageDir = await mkdtemp(path.join(tmpdir(), 'automcode-commands-'));
  temps.push(storageDir);
  const kept = new Map<string, string>();
  const secrets = { get: async (k: string) => kept.get(k), store: async (k: string, v: string) => void kept.set(k, v) } as unknown as SecretStorage;
  const keys = new ApiKeyStore(secrets);
  const session = new ChatSession({
    net: createGuardedFetch(() => allowedHostsFor(readSettings())),
    settings: readSettings,
    apiKeys: () => keys.all(),
    log: () => undefined,
    workspace: readWorkspace,
    storageDir,
    ports: [],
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
