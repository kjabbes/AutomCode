import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { ChatSession, SessionEvents, SessionSettings } from '../src/chat/session';
import { createGuardedFetch } from '../src/net/guard';
import { ServerStatus } from '../src/ui/protocol';

type Mock = Awaited<ReturnType<typeof startMockServer>>;
let mock: Mock;

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 1, slowDelayMs: 40 });
});
after(async () => {
  await mock.close();
});

function makeSession(overrides: Partial<SessionSettings> = {}) {
  const settings: SessionSettings = {
    serverUrl: mock.url,
    apiStyle: 'auto',
    model: '',
    contextWindow: 8192,
    temperature: 0.2,
    timeoutSec: 30,
    allowedHosts: [],
    ...overrides,
  };
  const statuses: ServerStatus[] = [];
  const deltas: string[] = [];
  const session = new ChatSession({
    net: createGuardedFetch(() => settings.allowedHosts),
    settings: () => settings,
    apiKeys: async () => ({}),
    log: () => undefined,
  });
  const events: SessionEvents = {
    status: (s) => statuses.push(s),
    messageStart: () => undefined,
    messageDelta: (_id, d) => deltas.push(d),
    messageEnd: () => undefined,
    messageRemoved: () => undefined,
    busy: () => undefined,
    cleared: () => undefined,
  };
  session.attach(events);
  return { session, statuses, deltas, settings };
}

test('finds the server and picks the first local model', async () => {
  const { session } = makeSession();
  await session.findServer();
  const s = session.status;
  assert.equal(s.state, 'connected');
  assert.equal(s.kind, 'loopback');
  assert.equal(s.model, 'mock-coder:7b');
  assert.equal(s.modelCount, 2);
  assert.equal(s.blockedCount, 1);
});

test('a cloud model in the settings is never used', async () => {
  const { session } = makeSession({ model: 'gpt-oss:120b-cloud' });
  await session.findServer();
  assert.equal(session.currentModel, 'mock-coder:7b');
});

test('a chat turn streams into the history', async () => {
  const { session, deltas } = makeSession();
  await session.findServer();
  await session.send('What does readConfig do?', 'ask');
  const [user, reply] = session.messages;
  assert.equal(user.role, 'user');
  assert.equal(reply.status, 'done');
  assert.match(reply.text, /mock reply/);
  assert.ok(deltas.length > 10);
  assert.deepEqual(
    session.history().map((m) => m.role),
    ['user', 'assistant'],
  );
});

test('the mode reaches the model', async () => {
  const { session } = makeSession();
  await session.findServer();
  await session.send('Session expiry handling', 'plan');
  assert.match(session.messages[1].text, /\*\*Goal:\*\*/);
});

test('Stop keeps the partial reply and marks it stopped', async () => {
  const { session, deltas } = makeSession();
  await session.findServer();
  const sending = session.send('please be slow', 'ask');
  while (deltas.length < 3) await new Promise((r) => setTimeout(r, 10));
  session.stop();
  await sending;
  const reply = session.messages[1];
  assert.equal(reply.status, 'stopped');
  assert.ok(reply.text.length > 0);
  assert.equal(session.busy, false);
});

test('Retry replaces a failed reply', async () => {
  const { session } = makeSession();
  await session.findServer();
  await session.send('a flaky request', 'ask');
  assert.equal(session.messages[1].status, 'error');
  await session.retry('ask');
  assert.equal(session.messages.length, 2);
  assert.equal(session.messages[1].status, 'done');
});

test('thinking is not sent back to the model', async () => {
  const { session } = makeSession();
  await session.findServer();
  await session.send('think first', 'ask');
  assert.match(session.messages[1].text, /<think>/);
  assert.doesNotMatch(session.history()[1].content, /<think>/);
});

test('offline when nothing answers', async () => {
  const { session } = makeSession({ serverUrl: 'http://127.0.0.1:9' });
  await session.findServer();
  assert.equal(session.status.state, 'offline');
  assert.ok(session.status.problem);
});

test('a LAN server must be allowlisted', async () => {
  const { session } = makeSession({ serverUrl: 'http://192.168.77.77:11434' });
  await session.findServer();
  assert.equal(session.status.state, 'offline');
  assert.match(session.status.problem ?? '', /allowedHosts/);
});
