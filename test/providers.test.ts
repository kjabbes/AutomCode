import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { createGuardedFetch } from '../src/net/guard';
import { createProvider, discoverLocal, probeServer, ProbeTarget } from '../src/providers/discovery';
import { ApiStyleSetting, parseServerUrl } from '../src/providers/servers';
import { TOOL_SPECS } from '../src/agent/tools';
import { ApiStyle, ChatMessage, ChatRequest, Endpoint, isNoToolsError, StreamEvent, ToolCall } from '../src/providers/types';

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

/** What the session probes for a configured URL. */
function target(url: string, apiStyle: ApiStyleSetting = 'auto'): ProbeTarget {
  const location = parseServerUrl(url);
  if ('error' in location) throw new Error(location.error);
  const fixed = apiStyle !== 'auto';
  return { baseUrl: location.baseUrl, apiPrefix: location.apiPrefix, apiStyle: fixed ? apiStyle : (location.style ?? 'auto'), styleFixed: fixed };
}

/** A mock with other options, closed after the test. */
async function withMock<T>(options: Parameters<typeof startMockServer>[0], run: (m: Mock) => Promise<T>): Promise<T> {
  const m = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 1, ...options });
  try {
    return await run(m);
  } finally {
    await m.close();
  }
}

async function chatText(endpoint: Endpoint, model: string, key?: string): Promise<string> {
  let text = '';
  for await (const ev of createProvider(endpoint, net, key).chat(request('What does readConfig do?', { model }), new AbortController().signal)) {
    if (ev.type === 'text') text += ev.delta;
    if (ev.type === 'done' && ev.reason === 'error') throw new Error(ev.message);
  }
  return text;
}

test('probing detects the Ollama API', async () => {
  const out = await probeServer(net, target(mock.url));
  assert.equal(out.endpoint?.style, 'ollama');
});

test('probing uses the API style that is set', async () => {
  const out = await probeServer(net, target(`${mock.url}/v1`, 'openai'));
  assert.deepEqual(out.endpoint, { baseUrl: mock.url, style: 'openai', flavor: 'openai', apiPrefix: '/v1' });
});

test('an Ollama server keeps its own API, even behind a /v1/chat/completions URL', async () => {
  const out = await probeServer(net, target(`${mock.url}/v1/chat/completions`));
  assert.equal(out.endpoint?.style, 'ollama');
});

test('a full endpoint URL from the docs is enough', async () => {
  await withMock({ apis: ['openai'], models: ['org/coder-32b'] }, async (gw) => {
    const out = await probeServer(net, target(`${gw.url}/v1/chat/completions`));
    assert.deepEqual(out.endpoint, { baseUrl: gw.url, style: 'openai', flavor: 'openai', apiPrefix: '/v1' });
    assert.match(await chatText(out.endpoint as Endpoint, 'org/coder-32b'), /mock reply/);
  });
});

test('an API under another path than /v1 works', async () => {
  await withMock({ apis: ['openai', 'anthropic'], prefixes: ['/api'] }, async (gw) => {
    const out = await probeServer(net, target(`${gw.url}/api/chat/completions`));
    assert.deepEqual(out.endpoint, { baseUrl: `${gw.url}/api`, style: 'openai', flavor: 'openai', apiPrefix: '' });
    const endpoint = out.endpoint as Endpoint;
    assert.ok((await createProvider(endpoint, net).listModels()).some((m) => m.id === 'mock-coder:7b'));
    assert.match(await chatText(endpoint, 'mock-coder:7b'), /mock reply/);
    const messages = await probeServer(net, target(`${gw.url}/api/messages`));
    assert.match(await chatText(messages.endpoint as Endpoint, 'mock-coder:7b'), /mock reply/);
  });
});

test('a server that wants an API key says so, and takes the right one', async () => {
  await withMock({ apis: ['openai'], apiKey: 'test-key-123' }, async (gw) => {
    const t = target(`${gw.url}/v1/chat/completions`);
    const none = await probeServer(net, t);
    assert.deepEqual([none.endpoint, none.needsKey], [undefined, true]);
    assert.match(none.problem ?? '', /needs an API key/);
    assert.match((await probeServer(net, t, { key: 'wrong' })).problem ?? '', /refused the API key/);
    const ok = await probeServer(net, t, { key: 'test-key-123' });
    assert.match(await chatText(ok.endpoint as Endpoint, 'mock-coder:7b', 'test-key-123'), /mock reply/);
  });
});

test('a server without a model list connects when its URL names the API', async () => {
  await withMock({ apis: ['openai'], listModels: false }, async (gw) => {
    const named = await probeServer(net, target(`${gw.url}/v1/chat/completions`));
    assert.equal(named.endpoint?.style, 'openai');
    await assert.rejects(createProvider(named.endpoint as Endpoint, net).listModels(), /404/);
    const guessed = await probeServer(net, target(gw.url));
    assert.match(guessed.problem ?? '', /answered \(404\), but not with an API AutomCode knows/);
  });
});

test('probing refuses a host that is not configured or allowlisted, without connecting', async () => {
  const out = await probeServer(net, target('http://203.0.113.5:11434'));
  assert.equal(out.endpoint, undefined);
  assert.match(out.problem ?? '', /isn't a configured server or in automcode\.network\.allowedHosts/);
});

test('probing explains an unreachable server', async () => {
  const port = await freePort();
  const out = await probeServer(net, target(`http://127.0.0.1:${port}`), { timeoutMs: 3000 });
  assert.equal(out.endpoint, undefined);
  assert.match(out.problem ?? '', /Couldn't connect|didn't answer/);
});

test('probing explains a reserved port', async () => {
  const out = await probeServer(net, target('http://127.0.0.1:6000'));
  assert.equal(out.endpoint, undefined);
  assert.match(out.problem ?? '', /reserved port/);
});

test('with nothing configured, every server on the usual ports is found', async () => {
  await withMock({ apis: ['openai'] }, async (second) => {
    const out = await discoverLocal(net, { ports: [mock.port, await freePort(), second.port] });
    assert.deepEqual(
      out.found.map((e) => [e.baseUrl, e.style]),
      [
        [mock.url, 'ollama'],
        [second.url, 'openai'],
      ],
    );
    assert.equal(out.probed.length, 3);
  });
});

test('the OpenAI model list marks cloud models too', async () => {
  const models = await createProvider({ baseUrl: mock.url, style: 'openai', flavor: 'openai' }, net).listModels();
  assert.equal(models.find((m) => m.id === 'gpt-oss:120b-cloud')?.remote, true);
  assert.equal(models.find((m) => m.id === 'mock-coder:7b')?.remote, false);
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

test('"no tools" answers are recognized in the wording of each server', () => {
  for (const message of [
    'registry.ollama.ai/library/gemma:2b does not support tools',
    'HTTP 400: "auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set',
    'Tools are not supported for this model.',
  ]) {
    assert.ok(isNoToolsError(message), message);
  }
  for (const message of ["The model 'm1' does not exist.", "This model's maximum context length is 32768 tokens.", 'Invalid API key', undefined]) {
    assert.ok(!isNoToolsError(message), String(message));
  }
});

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

// ---------- token counts and context size (Phase 4) ----------

for (const style of ['ollama', 'openai', 'anthropic'] as const) {
  test(`${style}: the reply reports how many prompt tokens the server counted`, async () => {
    const { events } = await run(style, request('hello'));
    const usage = events.find((e) => e.type === 'usage');
    assert.ok(usage && usage.type === 'usage' && (usage.input ?? 0) > 0, JSON.stringify(usage));
  });
}

test('OpenAI streams ask for the token counts', async () => {
  await run('openai', request('hello'));
  assert.deepEqual(mock.stats.bodies.at(-1)?.stream_options, { include_usage: true });
});

test('a server that refuses stream_options gets the request again without it, and from then on', async () => {
  await withMock({ apis: ['openai'], strictFields: true }, async (gw) => {
    const provider = createProvider({ baseUrl: gw.url, style: 'openai', flavor: 'openai' }, net);
    const chat = async (): Promise<string> => {
      let text = '';
      for await (const ev of provider.chat(request('What does readConfig do?'), new AbortController().signal)) {
        if (ev.type === 'text') text += ev.delta;
        if (ev.type === 'done' && ev.reason === 'error') throw new Error(ev.message);
      }
      return text;
    };
    assert.match(await chat(), /mock reply/);
    assert.match(await chat(), /mock reply/);
    assert.deepEqual(
      gw.stats.bodies.map((b) => b.stream_options !== undefined),
      [true, false, false],
    );
  });
});

test("vLLM's max_model_len becomes the model's context size", async () => {
  await withMock({ apis: ['openai'], contextLength: 65536 }, async (gw) => {
    const models = await createProvider({ baseUrl: gw.url, style: 'openai', flavor: 'openai' }, net).listModels();
    assert.ok(models.length > 0);
    assert.ok(models.every((m) => m.contextLength === 65536));
  });
  const plain = await createProvider({ baseUrl: mock.url, style: 'openai', flavor: 'openai' }, net).listModels();
  assert.ok(plain.every((m) => m.contextLength === undefined));
});
