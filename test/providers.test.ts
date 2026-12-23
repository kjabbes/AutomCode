import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { createGuardedFetch } from '../src/net/guard';
import { createProvider, discover } from '../src/providers/discovery';
import { TOOL_SPECS } from '../src/agent/tools';
import { ApiStyle, ChatMessage, ChatRequest, isNoToolsError, StreamEvent, ToolCall } from '../src/providers/types';

type Mock = Awaited<ReturnType<typeof startMockServer>>;
let mock: Mock;
const net = createGuardedFetch(() => []);

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 1, slowDelayMs: 40 });
});
after(async () => {
  await mock.close();
});

/** A loopback port that nothing listens on. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function request(text: string, overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: 'mock-coder:7b',
    system: 'Mode: Ask.',
    messages: [{ role: 'user', content: text }],
    temperature: 0.2,
    contextWindow: 8192,
    idleMs: 5000,
    ...overrides,
  };
}

async function run(style: ApiStyle, req: ChatRequest, stopAfter?: number) {
  const provider = createProvider({ baseUrl: mock.url, style, flavor: style }, net);
  const controller = new AbortController();
  const events: StreamEvent[] = [];
  let texts = 0;
  for await (const ev of provider.chat(req, controller.signal)) {
    events.push(ev);
    if (ev.type === 'text' && ++texts === stopAfter) controller.abort();
  }
  const text = events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join('');
  return { events, text, last: events[events.length - 1] };
}

async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('discovery detects the Ollama API', async () => {
  const out = await discover(net, { url: mock.url, apiStyle: 'auto' });
  assert.equal(out.endpoint?.style, 'ollama');
});

test('discovery uses the API style that is set', async () => {
  const out = await discover(net, { url: `${mock.url}/v1`, apiStyle: 'openai' });
  assert.deepEqual(out.endpoint, { baseUrl: mock.url, style: 'openai', flavor: 'openai' });
});

test('discovery refuses a host that is not allowlisted, without connecting', async () => {
  const out = await discover(net, { url: 'http://203.0.113.5:11434', apiStyle: 'auto' });
  assert.equal(out.endpoint, undefined);
  assert.match(out.error ?? '', /allowedHosts/);
});

test('discovery explains an unreachable server', async () => {
  const port = await freePort();
  const out = await discover(net, { url: `http://127.0.0.1:${port}`, apiStyle: 'auto', timeoutMs: 3000 });
  assert.equal(out.endpoint, undefined);
  assert.match(out.error ?? '', /Couldn't connect|didn't answer/);
});

test('discovery explains a reserved port', async () => {
  const out = await discover(net, { url: 'http://127.0.0.1:6000', apiStyle: 'auto' });
  assert.equal(out.endpoint, undefined);
  assert.match(out.error ?? '', /reserved port/);
});

test('the Ollama model list marks cloud models', async () => {
  const provider = createProvider({ baseUrl: mock.url, style: 'ollama', flavor: 'ollama' }, net);
  const models = await provider.listModels();
  assert.equal(models.find((m) => m.id === 'mock-coder:7b')?.remote, false);
  assert.equal(models.find((m) => m.id === 'gpt-oss:120b-cloud')?.remote, true);
});

for (const style of ['ollama', 'openai', 'anthropic'] as const) {
  test(`${style}: a reply streams and ends cleanly`, async () => {
    const { text, last, events } = await run(style, request('What does readConfig do?'));
    assert.match(text, /mock reply/);
    assert.ok(events.filter((e) => e.type === 'text').length > 10, 'arrives in many pieces');
    assert.deepEqual(last, { type: 'done', reason: 'stop' });
  });

  test(`${style}: Stop aborts and closes the connection`, async () => {
    const closedBefore = mock.stats.closedEarly;
    const { last } = await run(style, request('please be slow'), 3);
    assert.deepEqual(last, { type: 'done', reason: 'aborted' });
    await waitFor(() => mock.stats.closedEarly > closedBefore);
  });

  test(`${style}: a server error becomes a readable message`, async () => {
    const { last } = await run(style, request('cause an error'));
    assert.equal(last.type, 'done');
    assert.equal(last.type === 'done' && last.reason, 'error');
    assert.match(last.type === 'done' ? (last.message ?? '') : '', /500.*crashed/);
  });

  test(`${style}: a dropped connection is reported`, async () => {
    const { last } = await run(style, request('this will fail'));
    assert.equal(last.type === 'done' && last.reason, 'error');
    assert.match(last.type === 'done' ? (last.message ?? '') : '', /closed the connection/);
  });

  test(`${style}: a stalled stream times out`, async () => {
    const { last } = await run(style, request('stall now', { idleMs: 300 }));
    assert.equal(last.type === 'done' && last.reason, 'error');
    assert.match(last.type === 'done' ? (last.message ?? '') : '', /No reply from/);
  });
}

test('Ollama gets the context size with every request', async () => {
  await run('ollama', request('hello', { contextWindow: 12288 }));
  assert.equal(mock.stats.lastNumCtx, 12288);
});

test('a cloud model is refused before any request is sent', async () => {
  const before = mock.stats.chatRequests;
  const { last } = await run('ollama', request('hello', { model: 'gpt-oss:120b-cloud' }));
  assert.equal(last.type === 'done' && last.reason, 'error');
  assert.match(last.type === 'done' ? (last.message ?? '') : '', /cloud model/);
  assert.equal(mock.stats.chatRequests, before);
});

test('an unknown model gets the server message', async () => {
  const { last } = await run('ollama', request('hello', { model: 'nope:1b' }));
  assert.match(last.type === 'done' ? (last.message ?? '') : '', /404.*not found/);
});

const TOOLS = [TOOL_SPECS.read_file, TOOL_SPECS.search_code];
const callsOf = (events: StreamEvent[]): ToolCall[] => events.flatMap((e) => (e.type === 'tool_call' ? [e.call] : []));

for (const style of ['ollama', 'openai', 'anthropic'] as const) {
  test(`${style}: a tool call arrives as one event`, async () => {
    const { events, last } = await run(style, request('read src/a.ts', { tools: TOOLS }));
    const calls = callsOf(events);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'read_file');
    assert.deepEqual(calls[0].args, { path: 'src/a.ts' });
    assert.ok(calls[0].id);
    assert.deepEqual(last, { type: 'done', reason: 'tool_calls' });
  });

  test(`${style}: a tool result goes back to the model`, async () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'read src/a.ts' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_7', name: 'read_file', args: { path: 'src/a.ts' } }] },
      { role: 'tool', callId: 'call_7', name: 'read_file', content: 'src/a.ts (lines 1-1 of 1)\nexport {};' },
    ];
    const { text, last } = await run(style, request('', { messages, tools: TOOLS }));
    assert.equal(text, 'Done.\n\n- src/a.ts (lines 1-1 of 1)');
    assert.deepEqual(last, { type: 'done', reason: 'stop' });
  });

  test(`${style}: a model without tool support refuses them recognizably`, async () => {
    const { last } = await run(style, request('hello', { model: 'mock-notools:1b', tools: TOOLS }));
    assert.equal(last.type === 'done' && last.reason, 'error');
    assert.ok(isNoToolsError(last.type === 'done' ? last.message : ''), last.type === 'done' ? last.message : '');
  });
}

for (const style of ['openai', 'anthropic'] as const) {
  test(`${style}: broken argument JSON stays raw for the validator`, async () => {
    const { events } = await run(style, request('badjson', { tools: TOOLS }));
    assert.equal(callsOf(events)[0]?.args, '{"path": ');
  });
}

test('Ollama says which models take tools', async () => {
  const provider = createProvider({ baseUrl: mock.url, style: 'ollama', flavor: 'ollama' }, net);
  assert.equal(await provider.supportsTools('mock-coder:7b', AbortSignal.timeout(3000)), true);
  assert.equal(await provider.supportsTools('mock-notools:1b', AbortSignal.timeout(3000)), false);
});
