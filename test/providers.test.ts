import assert from 'node:assert/strict';
import { createServer as createHttpServer, ServerResponse } from 'node:http';
import { AddressInfo, createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { createGuardedFetch } from '../src/net/guard';
import { createProvider, discoverLocal, probeServer, ProbeTarget } from '../src/providers/discovery';
import { pauseFor } from '../src/providers/http';
import { ApiStyleSetting, parseServerUrl } from '../src/providers/servers';
import { TOOL_SPECS } from '../src/agent/tools';
import { ApiStyle, ChatMessage, ChatRequest, contextOverflow, endlessList, Endpoint, isNoPicturesError, isNoToolsError, ProviderError, refusedField, StreamEvent, ToolCall } from '../src/providers/types';
import { loopIn } from '../src/shared/text';
import { stripThinking } from '../src/shared/think';
import { pngOf } from './pictures';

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

async function run(style: ApiStyle, req: ChatRequest, stopAfter?: number, baseUrl = mock.url) {
  const provider = createProvider({ baseUrl, style, flavor: style }, net);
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

async function waitFor(check: () => boolean, ms = 20_000): Promise<void> {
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

/** A server that answers every request with `answer`, for replies the mock doesn't send. */
async function withServer<T>(answer: (res: ServerResponse) => void | Promise<void>, run: (url: string) => Promise<T>): Promise<T> {
  const server = createHttpServer((_req, res) => void answer(res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Answers with this body, after `delayMs` (unless the client gives up first). */
const answer =
  (type: string, body: string, delayMs = 0) =>
  async (res: ServerResponse): Promise<void> => {
    if (delayMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delayMs);
        res.on('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': type });
    res.end(body);
  };

const sse = (...data: unknown[]): string => data.map((d) => `data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`).join('');
const messageOf = (ev: StreamEvent): string => (ev.type === 'done' ? (ev.message ?? '') : '');

/** What a provider makes of a server that sends so many pieces, one after the other, unless the connection closes before. */
async function streamed(style: ApiStyle, piece: (n: number) => unknown, many = 1500): Promise<{ events: StreamEvent[]; pieces: number; closed: boolean }> {
  let pieces = 0;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    pull(stream) {
      if (pieces === many) return stream.close();
      const data = piece(pieces++);
      stream.enqueue(new TextEncoder().encode(style === 'ollama' ? `${JSON.stringify(data)}\n` : sse(data)));
    },
    cancel() {
      closed = true;
    },
  });
  const events: StreamEvent[] = [];
  const answers = async (): Promise<Response> => new Response(body, { headers: { 'content-type': style === 'ollama' ? 'application/x-ndjson' : 'text/event-stream' } });
  for await (const ev of createProvider({ baseUrl: 'http://127.0.0.1:1', style, flavor: style }, answers).chat(request('hi'), new AbortController().signal)) events.push(ev);
  return { events, pieces, closed };
}
/** The n-th piece of the arguments of a call. */
const argsPiece = (style: ApiStyle, n: number, name: string, json: string): unknown => {
  if (style === 'openai') return { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: n === 0 ? { name, arguments: json } : { arguments: json } }] } }] };
  const block = n === 0 ? { content_block: { type: 'tool_use', id: 'a', name, input: {} } } : { delta: { type: 'input_json_delta', partial_json: json } };
  return { type: n === 0 ? 'content_block_start' : 'content_block_delta', index: 0, ...block };
};

test('while a call is written, its arguments so far come in too', async () => {
  const written = ['', '{"path": "a.ts", "content": "One', '\\nTwo"}'];
  for (const style of ['openai', 'anthropic'] as const) {
    const { events } = await streamed(style, (n) => argsPiece(style, n, 'write_file', written[n] ?? ''), written.length);
    const [first, second] = [written[1], written[1] + written[2]];
    const said = events.flatMap((e) => (e.type === 'writing' && e.args ? [[e.tool, e.args]] : []));
    assert.deepEqual(said, [['write_file', first], ['write_file', second]], style);
    assert.deepEqual(callsOf(events).map((c) => c.args), [{ path: 'a.ts', content: 'One\nTwo' }], style);
  }
});

const REPEATED = 'The model repeated itself without end, so AutomCode ended the reply.';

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

test('with nothing configured, every server at the usual addresses is found, each one once', async () => {
  await withMock({ apis: ['openai'] }, async (second) => {
    const at = (port: number) => ({ baseUrl: `http://127.0.0.1:${port}`, apiPrefix: '/v1' });
    const out = await discoverLocal(net, [at(mock.port), at(await freePort()), at(second.port), at(mock.port)]);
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
    // llama-server started without --jinja
    'The server answered 500: tools param requires --jinja flag',
    // LiteLLM
    "litellm.UnsupportedParamsError: ollama does not support parameters: ['tools'], for model=llama2. To drop these, set `litellm.drop_params=True`",
    // gateways and hosted APIs
    'This model does not support tool calling.',
    "Model doesn't support tool use",
    'Tool calling is not supported for this model',
    'No endpoints found that support tool use. Try disabling "read_file".',
  ]) {
    assert.ok(isNoToolsError(message), message);
  }
  for (const message of [
    "The model 'm1' does not exist.",
    "This model's maximum context length is 32768 tokens.",
    'Invalid API key',
    "litellm.UnsupportedParamsError: openai does not support parameters: ['top_k'], for model=gpt. Tools stay on.",
    undefined,
  ]) {
    assert.ok(!isNoToolsError(message), String(message));
  }
});

// ---------- pictures ----------

test('a picture reaches the model in the form of each API, in front of the text, and a model that sees none refuses it recognizably', async () => {
  const png = pngOf(800, 450).toString('base64');
  const jpeg = Buffer.from('\xff\xd8\xff', 'latin1').toString('base64');
  const pictures = [{ mime: 'image/png' as const, data: png, tokens: 460 }, { mime: 'image/jpeg' as const, data: jpeg, tokens: 256 }];
  const messages: ChatMessage[] = [{ role: 'user', content: 'What is this?', pictures }];
  const expected = {
    ollama: { role: 'user', content: 'What is this?', images: [png, jpeg] },
    openai: {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}` } },
        { type: 'text', text: 'What is this?' },
      ],
    },
    anthropic: {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg } },
        { type: 'text', text: 'What is this?' },
      ],
    },
  };
  await withMock({ models: ['mock-vision:35b', 'mock-coder:7b'], tokenDelayMs: 0 }, async (gw) => {
    for (const style of ['ollama', 'openai', 'anthropic'] as const) {
      const { text } = await run(style, request('', { model: 'mock-vision:35b', messages }), undefined, gw.url);
      assert.match(text, /^I see 2 pictures: 800×450, JPEG\.\n/, style);
      assert.deepEqual(gw.stats.bodies.at(-1)?.messages.at(-1), expected[style]);
      // a message without one keeps the plain form, which every server takes
      await run(style, request('hello', { model: 'mock-vision:35b' }), undefined, gw.url);
      assert.deepEqual(gw.stats.bodies.at(-1)?.messages.at(-1).content, style === 'anthropic' ? [{ type: 'text', text: 'hello' }] : 'hello');

      const { last } = await run(style, request('', { messages }), undefined, gw.url);
      assert.ok(isNoPicturesError(last.type === 'done' ? last.message : ''), `${style}: ${last.type === 'done' && last.message}`);
    }
  });
});

test('"I can\'t see" answers are recognized in the wording of each server', () => {
  for (const message of [
    'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj', // llama-server
    'The server answered 500: this model is missing data required for image input', // Ollama
    'Vision add-on is not loaded, but images were provided for processing', // LM Studio
    'my-model is not a multimodal model', // vLLM
    'At most 0 image(s) may be provided in one prompt.',
    'This model does not support images',
    "The model doesn't support image input.",
    'Invalid content type. image_url is only supported by certain models.',
    'No endpoints found that support image input',
  ]) {
    assert.ok(isNoPicturesError(message), message);
  }
  for (const message of ['The image data you provided does not represent a valid image.', 'image exceeds 5 MB maximum', 'Request Entity Too Large', 'This model does not support tools', "This model's maximum context length is 32768 tokens.", undefined]) {
    assert.ok(!isNoPicturesError(message), String(message));
  }
});

test("llama.cpp and LM Studio say in their lists which models see pictures, and other servers don't", async () => {
  const models = ['mock-vision:35b', 'mock-coder:7b'];
  const seen = async (options: Parameters<typeof startMockServer>[0]): Promise<unknown[]> => {
    let found: unknown[] = [];
    await withMock({ apis: ['openai', 'anthropic'], models, contextLength: 8192, ...options }, async (gw) => {
      const lists = await Promise.all((['openai', 'anthropic'] as const).map((style) => createProvider({ baseUrl: gw.url, style, flavor: style }, net).listModels()));
      assert.deepEqual(lists[0], lists[1]);
      found = lists[0].map((m) => m.vision);
    });
    return found;
  };
  assert.deepEqual(await seen({ contextFrom: 'lmstudio' }), [true, false]);
  // llama-server runs one model
  assert.deepEqual(await seen({ contextFrom: 'llamacpp', models: ['mock-vision:35b'] }), [true]);
  assert.deepEqual(await seen({ contextFrom: 'llamacpp', models: ['mock-coder:7b'] }), [false]);
  assert.deepEqual(await seen({ contextFrom: 'vllm' }), [undefined, undefined]);
});

test('a prompt too long for the context is recognised, with the size when the server names it', () => {
  const cases: [string, number | undefined][] = [
    ["This model's maximum context length is 32768 tokens. However, you requested 40000 tokens.", 32768], // vLLM, OpenAI
    ['request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it', 8192], // llama-server
    ['the request exceeds the available context size, try increasing it', undefined],
    ['the model is loaded with context length of only 4096 tokens, which is not enough', 4096], // LM Studio
    ['prompt is too long: 210000 tokens > 200000 maximum', 200000], // Anthropic
    ['Input validation error: `inputs` tokens + `max_new_tokens` must be <= 4096. Given: 4000', 4096], // TGI
    ['{"code":"context_length_exceeded"}', undefined],
  ];
  for (const [message, limit] of cases) assert.deepEqual(contextOverflow(message), { limit }, message);
  for (const message of ['Invalid API key', 'System role not supported', 'Tool calling is not supported for this model', undefined]) {
    assert.equal(contextOverflow(message), undefined, String(message));
  }
});

for (const style of ['openai', 'anthropic'] as const) {
  test(`${style}: broken argument JSON stays raw for the validator`, async () => {
    const { events } = await run(style, request('badjson', { tools: TOOLS }));
    assert.equal(callsOf(events)[0]?.args, '{"path": ');
  });
}

test('Ollama says which models take tools, and which see pictures; the other APIs say nothing about one model', async () => {
  const provider = createProvider({ baseUrl: mock.url, style: 'ollama', flavor: 'ollama' }, net);
  const ask = (model: string) => provider.abilities(model, AbortSignal.timeout(3000));
  assert.deepEqual(await ask('mock-coder:7b'), { tools: true, vision: false });
  assert.deepEqual(await ask('mock-notools:1b'), { tools: false, vision: false });
  assert.deepEqual(await ask('mock-vision:35b'), { tools: true, vision: true });
  for (const style of ['openai', 'anthropic'] as const) {
    assert.deepEqual(await createProvider({ baseUrl: mock.url, style, flavor: style }, net).abilities('mock-vision:35b', AbortSignal.timeout(3000)), {});
  }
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

test('think: false switches thinking off where the API can do that, and nothing is sent without it', async () => {
  await withMock({ tokenDelayMs: 0 }, async (m) => {
    const sent = async (style: ApiStyle, think?: false): Promise<Record<string, unknown>> => {
      await run(style, { ...request('hello'), think }, undefined, m.url);
      return m.stats.bodies.at(-1) ?? {};
    };
    assert.equal((await sent('openai', false)).reasoning_effort, 'none');
    assert.equal((await sent('ollama', false)).think, false);
    for (const style of ['openai', 'ollama', 'anthropic'] as const) {
      const body = await sent(style);
      assert.ok(!('reasoning_effort' in body) && !('think' in body), style);
    }
  });
});

test('a request takes the fields its model wants otherwise, and leaves out the ones it refuses', async () => {
  for (const style of ['openai', 'anthropic', 'ollama'] as const) {
    await run(style, request('hello', { fields: { temperature: null, stream_options: null, options: { num_ctx: 1 }, extra: { a: 1 }, off: false } }));
    const { messages, system, ...body } = mock.stats.bodies.at(-1) ?? {};
    assert.ok(messages.length > 0);
    assert.deepEqual(body, { model: 'mock-coder:7b', stream: true, options: { num_ctx: 1 }, extra: { a: 1 }, off: false, ...(style === 'anthropic' ? { max_tokens: 4096 } : {}) }, style);
  }
});

test('the refusal of a server names the field it is about', () => {
  const sent = ['model', 'stream', 'stream_options', 'reasoning_effort', 'temperature', 'messages', 'tools', 'top_p', 'cache_control'];
  for (const [message, field] of [
    ['The server answered 400: `temperature` is deprecated for this model.', 'temperature'],
    ["Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", 'temperature'],
    ['body.stream_options: Extra inputs are not permitted', 'stream_options'],
    ['unknown option include_usage', 'stream_options'],
    ['This model always thinks: reasoning can\'t be switched off', 'reasoning_effort'],
    ['Unrecognized request argument supplied: top_p', 'top_p'],
    ['cache_control: Extra inputs are not permitted', 'cache_control'],
    // these can't be left out, or say nothing about a field
    ['messages.1.content: Input should be a valid string', undefined],
    ['model not found', undefined],
    ['The stream was closed', undefined],
    [undefined, undefined],
  ] as const) assert.equal(refusedField(message, sent), field, message);
  assert.equal(refusedField('`temperature` is deprecated for this model.', ['model', 'messages']), undefined, 'it was not in the request');
});

test('the model lists of online APIs name the context and the longest reply; AutomCode uses at most 128,000 tokens of it', async () => {
  const sizes = async (listed: Record<string, unknown>, more: Parameters<typeof startMockServer>[0] = {}) =>
    withMock({ apis: ['openai'], models: ['m'], listed, ...more }, async (gw) => {
      const [m] = await createProvider({ baseUrl: gw.url, style: 'openai', flavor: 'openai' }, net).listModels();
      return [m.contextLength, m.maxReply];
    });
  assert.deepEqual(await sizes({ max_input_tokens: 1_000_000, max_tokens: 64_000 }), [128_000, 64_000]); // Claude
  assert.deepEqual(await sizes({ max_input_tokens: null, max_tokens: null }), [undefined, undefined]);
  assert.deepEqual(await sizes({ context_window: 1_048_576, max_output_tokens: 393_216 }), [128_000, 393_216]); // DeepSeek
  assert.deepEqual(await sizes({ context_length: 65_536, top_provider: { max_completion_tokens: 8192 } }), [65_536, 8192]); // OpenRouter
  assert.deepEqual(await sizes({ max_context_length: 32_768 }), [32_768, undefined]); // Mistral
  // what the server runs the model with counts more, and stays whole
  assert.deepEqual(await sizes({ context_length: 65_536 }, { contextLength: 200_000 }), [200_000, undefined]);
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

test("llama.cpp's n_ctx and LM Studio's loaded context become the model's context size, for both API styles", async () => {
  await withMock({ apis: ['openai', 'anthropic'], contextLength: 4096, contextFrom: 'llamacpp' }, async (gw) => {
    assert.equal((await probeServer(net, target(gw.url))).endpoint?.flavor, 'llamacpp');
    for (const style of ['openai', 'anthropic'] as const) {
      // a URL that names the API leaves the flavor unknown, so the size is asked for anyway
      const models = await createProvider({ baseUrl: gw.url, style, flavor: style }, net).listModels();
      assert.ok(models.length > 0 && models.every((m) => m.contextLength === 4096), style);
    }
  });
  await withMock({ apis: ['openai', 'anthropic'], contextLength: 8192, contextFrom: 'lmstudio' }, async (gw) => {
    assert.equal((await probeServer(net, target(gw.url))).endpoint?.flavor, 'lmstudio');
    for (const style of ['openai', 'anthropic'] as const) {
      const endpoint: Endpoint = { baseUrl: gw.url, style, flavor: style };
      const model = style === 'openai' ? 'mock-coder:7b' : 'mock-small:3b';
      const provider = createProvider(endpoint, net);
      // LM Studio loads a model when a request first names it
      assert.equal((await provider.listModels()).find((m) => m.id === model)?.contextLength, undefined, style);
      assert.equal(await provider.loadedInfo?.(model), undefined, style);
      assert.match(await chatText(endpoint, model), /mock reply/);
      assert.deepEqual(await provider.loadedInfo?.(model), { contextLength: 8192, partialOffload: false }, style);
      assert.equal((await provider.listModels()).find((m) => m.id === model)?.contextLength, 8192, style);
    }
  });
});

test('the Anthropic style lists models like the OpenAI style: embedding models and the context size', async () => {
  await withMock({ apis: ['anthropic'], models: ['text-embedding-nomic-embed-text-v1.5', 'coder:7b'], contextLength: 32768 }, async (gw) => {
    const models = await createProvider({ baseUrl: gw.url, style: 'anthropic', flavor: 'anthropic' }, net).listModels();
    assert.deepEqual(
      models.map((m) => [m.id, m.chat, m.contextLength]),
      [
        ['text-embedding-nomic-embed-text-v1.5', false, 32768],
        ['coder:7b', undefined, 32768],
      ],
    );
  });
});

test('the Anthropic style sends a temperature of at most 1, as the Messages API wants', async () => {
  await run('anthropic', request('hello', { temperature: 1.6 }));
  assert.equal(mock.stats.bodies.at(-1)?.temperature, 1);
  await run('openai', request('hello', { temperature: 1.6 }));
  assert.equal(mock.stats.bodies.at(-1)?.temperature, 1.6, 'other styles keep it');
});

test('Ollama finds a loaded model by its name without the tag', async () => {
  await withMock({ models: ['plain:latest'] }, async (gw) => {
    const provider = createProvider({ baseUrl: gw.url, style: 'ollama', flavor: 'ollama' }, net);
    assert.match(await chatText(provider.endpoint, 'plain:latest'), /mock reply/);
    assert.deepEqual(await provider.loadedInfo?.('plain'), { contextLength: 8192, partialOffload: false });
  });
});

for (const style of ['ollama', 'openai', 'anthropic'] as const) {
  test(`${style}: reasoning in a field of its own shows as thinking, then the answer`, async () => {
    const { events, text } = await run(style, request('reason first'));
    assert.deepEqual(events[0], { type: 'text', delta: '<think>' }, 'the chat shows "Thinking…" from the first piece');
    assert.ok(text.startsWith('<think></think>'), text.slice(0, 40));
    assert.match(stripThinking(text).text, /^Here's what `readConfig` does/);
  });

  test(`${style}: half an emoji goes out as a character that every server reads`, async () => {
    const call = { id: 'c1', name: 'read_file', args: { path: 'src/\ud83d.ts' } };
    await run(style, { ...request('hello'), messages: [{ role: 'user', content: 'Look at \ud83d' }, { role: 'assistant', content: 'I look.', toolCalls: [call] }, { role: 'tool', callId: 'c1', name: 'read_file', content: '\ude00 is in it, and 😀' }] });
    // JSON.stringify writes only half of one as \ud83d
    const sent = JSON.stringify(mock.stats.bodies.at(-1));
    assert.doesNotMatch(sent, /\\ud[89a-f]/i);
    for (const text of ['Look at �', 'src/�.ts', '� is in it, and 😀']) assert.ok(sent.includes(text), text);
  });

  test(`${style}: a reply cut at the output limit ends as 'length'`, async () => {
    const { events, last } = await run(style, request('cut', { tools: [TOOL_SPECS.write_file] }));
    assert.deepEqual(last, { type: 'done', reason: 'length' });
    // a call that was cut off keeps its broken arguments as text; Ollama parses calls itself and drops it
    assert.deepEqual(
      callsOf(events).map((c) => typeof c.args),
      style === 'ollama' ? [] : ['string'],
    );
  });

  test(`${style}: a reply that only repeats itself is ended, and the end says how much of it counts`, async () => {
    const { text, last } = await run(style, request('babble'));
    const told = 'This is what I found.\nThe service is running.';
    assert.deepEqual(last, { type: 'done', reason: 'length', message: REPEATED, keep: told.length });
    assert.ok(text.startsWith(told) && text.length > 30_000 && text.length < 31_100, `${text.length} characters`);
  });

  test(`${style}: thinking in a field of its own that only repeats itself is ended too`, async () => {
    const thinking = 'Wait, let me check that again. ';
    const { events, pieces, closed } = await streamed(style, () => {
      if (style === 'ollama') return { message: { role: 'assistant', content: '', thinking }, done: false };
      return style === 'openai' ? { choices: [{ delta: { reasoning_content: thinking } }] } : { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } };
    });
    assert.deepEqual(events, [{ type: 'text', delta: '<think>' }, { type: 'done', reason: 'length', message: REPEATED }]);
    assert.ok(closed && pieces < 1100, `${pieces} pieces`);
  });
}

for (const style of ['openai', 'anthropic'] as const) {
  test(`${style}: a file that only repeats itself is ended early and doesn't run; one with a long list goes on`, async () => {
    const file = (next: (n: number) => string) => streamed(style, (n) => argsPiece(style, n, 'write_file', n < 2 ? '{"path": "a.css", "content": "' : next(n)));
    const same = await file(() => '.row { margin: 0; padding: 0; }\\n');
    assert.deepEqual(same.events.at(-1), { type: 'done', reason: 'length', message: REPEATED });
    assert.deepEqual(callsOf(same.events).map((c) => [c.name, typeof c.args]), [['write_file', 'string']]);
    assert.ok(same.closed && same.pieces < 1000, `${same.pieces} pieces`);
    const list = await file((n) => `.row${n} { margin: 0; }\\n`);
    assert.deepEqual([list.pieces, callsOf(list.events).length], [1500, 1]);
    assert.equal(messageOf(list.events.at(-1) as StreamEvent), '');
  });

  test(`${style}: a script that only counts on is ended early, and the connection closes`, async () => {
    const { events, pieces, closed } = await streamed(style, (n) => argsPiece(style, n, 'run_diag_script', n < 2 ? '{"script": "Get-Process | Where-Object { $_.Id -in ' : `${1000 + n},`));
    assert.deepEqual(events.at(-1), { type: 'done', reason: 'length', message: 'The model listed values without end, so AutomCode ended the reply.' });
    assert.ok(closed && pieces < 120, `${pieces} pieces`);
  });
}

test("a reply that repeats itself up to the server's own limit counts to the end of its first round; one that goes on or ends by itself counts whole", async () => {
  const ended = async (line: (n: number) => string, reason = 'length') =>
    (await streamed('openai', (n) => ({ choices: [n < 200 ? { delta: { content: line(n) } } : { delta: {}, finish_reason: reason }] }))).events.at(-1);
  assert.deepEqual(await ended(() => 'The service is running.\n'), { type: 'done', reason: 'length', message: REPEATED, keep: 24 });
  assert.deepEqual(await ended((n) => `| ${n} | the service is running |\n`), { type: 'done', reason: 'length' });
  // such as "write this line 200 times"
  assert.deepEqual(await ended(() => 'The service is running.\n', 'stop'), { type: 'done', reason: 'stop' });
});

test('a text that goes round in a circle is found with its first round; a table, a few copies or one that goes on are not', () => {
  const told = 'This is what I found.';
  const line = '\nThe service is running.';
  const first = `${told}${line}`.length;
  assert.equal(loopIn(told + line.repeat(400), 8000), first);
  assert.equal(loopIn(`${told}${line.repeat(400)}\nThe ser`, 8000), first, 'in the middle of a round');
  assert.equal(loopIn(told + line.repeat(300), 8000), undefined, 'too short');
  assert.equal(loopIn(`${told}${line.repeat(400)}\nThat is all.`, 8000), undefined, 'it went on');
  assert.equal(loopIn(Array.from({ length: 900 }, (_, i) => `| ${i} | ${i * i} | ok |\n`).join(''), 8000), undefined, 'a table');
  const lines = Array.from({ length: 300 }, (_, i) => `Service number ${i} waits for number ${i * 3}.\n`);
  const same = lines.slice(0, 7).join('');
  assert.equal(loopIn(`${lines.slice(0, 280).join('')}${same}${lines.slice(280).join('')}${same}`, 8000), undefined, 'only its last lines came before');
  const part = Array.from({ length: 90 }, (_, i) => `Step ${i} checks part ${i * 7} of the plan.\n`).join('');
  assert.ok(part.length > 3000 && part.length < 4000);
  assert.equal(loopIn(part.repeat(2) + part.slice(0, 2000), 8000), undefined, 'two copies and a half');
  assert.equal(loopIn(part.repeat(3), 8000), part.length, 'three, however long each one is');
  const twice = 'Now I look at the log of this service once more, line by line, from the start.\n';
  const round = `${twice}${part}${twice}`;
  assert.equal(loopIn(round.repeat(3), 8000), round.length, 'a line that stands in it twice');
  assert.equal(loopIn('漢字。'.repeat(3000), 8000), 3, 'no blanks in it');
  // what stands before the loop ends like a round does, so where the first round ends has to be looked up
  for (const [before, round, kept] of [
    ['- nginx: running\n', '- redis: running\n', '- nginx: running\n- redis: running'],
    ['| 1 | ok |\n', '| 2 | ok |\n| 3 | ok |\n', '| 1 | ok |\n| 2 | ok |\n| 3 | ok |'],
    ['The pump is running. ', 'The service is running. ', 'The pump is running. The service is running.'],
    ['<think></think>', 'The service is running. ', '<think></think>The service is running. '],
    ['泵正在运行。', '服务正在运行。', '泵正在运行。服务正在运行。'],
    ['x = [1, ', '0, ', 'x = [1, 0,'],
  ]) {
    const text = before + round.repeat(4000);
    assert.equal(text.slice(0, loopIn(text, 8000)), kept);
  }
});

test('openai: a script that only counts on is ended early, and the connection closes; a file may count', async () => {
  const count = (name: string, next: (n: number) => string) =>
    streamed('openai', (n) => argsPiece('openai', n, name, n === 0 ? '{"script": "Get-WinEvent -LogName System | Where-Object { ' : next(1000 + n)));
  for (const [name, next] of [
    ['run_diag_script', (n) => `${n},`],
    ['run_command', (n) => `$_.Id -eq ${n} -or `],
    ['run_diag_script', (n) => `\\n  ${n} = 'Event ${n}'`],
  ] as [string, (n: number) => string][]) {
    const { events, pieces, closed } = await count(name, next);
    assert.deepEqual(events.at(-1), { type: 'done', reason: 'length', message: 'The model listed values without end, so AutomCode ended the reply.' });
    assert.ok(closed && pieces > 50 && pieces < 120, `${pieces} pieces`);
    assert.deepEqual(callsOf(events).map((c) => [c.name, typeof c.args]), [[name, 'string']], 'cut off, so it does not run');
  }
  // these go on to the end
  for (const [name, next] of [
    ['write_file', (n) => `${n},`],
    ['run_diag_script', (n) => `Get-Item C:\\\\${'abcdefghij'[n % 10]}${'klmnopq'[n % 7]}${'rstuvwxyz'[n % 9]}; `],
  ] as [string, (n: number) => string][]) {
    const { events, pieces } = await count(name, next);
    assert.deepEqual([pieces, events.at(-1)], [1500, { type: 'done', reason: 'tool_calls' }], name);
  }
});

test('a list without end is found with its beginning; one that ends, or that is short, is not', () => {
  const ids = (n: number): string => Array.from({ length: n }, (_, i) => 1001 + i).join(',');
  const script = 'Get-WinEvent -LogName System -MaxEvents 100 | Where-Object {$_.Id -in ';
  assert.equal(endlessList(script + ids(300)), 'Where-Object {$_.Id -in 1001,1002,1003,1004,1005,1006');
  assert.equal(endlessList(`{"script": "# errors\\n$ids = ${ids(300)},`), '$ids = 1001,1002,1003,1004,1005', 'JSON that was cut off');
  assert.equal(endlessList(`$names = ${"'a', ".repeat(80)}`), "$names = 'a', 'a', 'a', 'a', 'a'");
  assert.equal(endlessList(`${script}${ids(300)}} | Format-List Id`), undefined, 'it went on');
  assert.equal(endlessList(script + ids(40)), undefined);
  assert.equal(endlessList(`# ${'-'.repeat(500)}`), undefined, 'a line');
  assert.equal(endlessList(''), undefined);
  // a circle of filters, each round the same: five are enough
  const like = (...words: string[]): string => words.map((w) => ` -or $_.Message -like '*${w}*'`).join('');
  const events = "Get-WinEvent -LogName System | Where-Object {$_.Message -like '*Spooler*'";
  const round = like('Biometric', 'Telemetry', 'Devices', 'Edge', 'Updater', 'Maps', 'Google', 'Protection');
  assert.equal(endlessList(events + round.repeat(5))?.slice(0, 80), "Where-Object {$_.Message -like '*Spooler*' -or $_.Message -like '*Biometric*' -o");
  assert.equal(endlessList(events + round.repeat(5))?.length, 160, 'the model sees only the beginning');
  assert.equal(endlessList(events + round.repeat(4)), undefined);
  assert.match(endlessList(events + round + like('Error').repeat(5)) ?? '', /-like '\*Error\*' -or \$_\.Message -like '\*Error\*'/);
  // blocks that differ in a number are meant
  assert.equal(endlessList(Array.from({ length: 12 }, (_, i) => `"== Disk ${i} =="; Get-Partition -DiskNumber ${i} | Format-List Size\n`).join('')), undefined);
});

test('openai: reasoning in a "reasoning" field counts too', async () => {
  const body = sse({ choices: [{ delta: { reasoning: 'Let me' } }] }, { choices: [{ delta: { reasoning: ' check.' } }] }, { choices: [{ delta: { content: 'Answer.' } }] }, '[DONE]');
  await withServer(answer('text/event-stream', body), async (url) => {
    assert.equal((await run('openai', request('hi'), undefined, url)).text, '<think></think>Answer.');
  });
});

test('openai: a server that ignored stream: true still gives its whole reply', async () => {
  const reply = {
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        // two calls without index or id: each is a call of its own
        message: {
          role: 'assistant',
          content: 'Reading both.',
          tool_calls: [
            { type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
            { type: 'function', function: { name: 'read_file', arguments: '{"path":"b.ts"}' } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 5 },
  };
  await withServer(answer('application/json', JSON.stringify(reply, null, 2)), async (url) => {
    const { events, text, last } = await run('openai', request('hi', { tools: TOOLS }), undefined, url);
    assert.equal(text, 'Reading both.');
    assert.deepEqual(
      callsOf(events).map((c) => [c.id, c.args]),
      [
        ['call_1', { path: 'a.ts' }],
        ['call_2', { path: 'b.ts' }],
      ],
    );
    assert.ok(events.some((e) => e.type === 'usage' && e.input === 12));
    assert.deepEqual(last, { type: 'done', reason: 'tool_calls' });
  });
});

test('anthropic: a server that ignored stream: true still gives its whole message', async () => {
  const message = {
    type: 'message',
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'The user wants a.ts.' },
      { type: 'text', text: 'Reading it.' },
      { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
    ],
    stop_reason: 'max_tokens',
    usage: { input_tokens: 12, output_tokens: 5 },
  };
  await withServer(answer('application/json', JSON.stringify(message)), async (url) => {
    const { events, text, last } = await run('anthropic', request('hi', { tools: TOOLS }), undefined, url);
    assert.equal(text, '<think></think>Reading it.');
    assert.deepEqual(callsOf(events), [{ id: 'toolu_1', name: 'read_file', args: { path: 'a.ts' } }]);
    assert.ok(events.some((e) => e.type === 'usage' && e.input === 12 && e.output === 5));
    assert.deepEqual(last, { type: 'done', reason: 'length' });
  });
});

test('a declined request ends as an error that says why, however the server sends it', async () => {
  const details = { type: 'refusal', category: 'cyber', explanation: 'This could do harm.' };
  const FILTER = "The server's content filter stopped the reply.";
  for (const [style, type, body, written, why] of [
    ['anthropic', 'text/event-stream', sse({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: details } }, { type: 'message_stop' }), '', details.explanation],
    // the details are only for people to read, and can be missing
    ['anthropic', 'text/event-stream', sse({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: null } }), '', undefined],
    ['anthropic', 'application/json', JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'Well' }], stop_reason: 'refusal', stop_details: details }), 'Well', details.explanation],
    ['openai', 'text/event-stream', sse({ choices: [{ delta: { content: 'Well' } }] }, { choices: [{ delta: {}, finish_reason: 'content_filter' }] }, '[DONE]'), 'Well', FILTER],
    ['openai', 'application/json', JSON.stringify({ choices: [{ message: { content: null }, finish_reason: 'content_filter' }] }), '', FILTER],
  ] as const) {
    await withServer(answer(type, body), async (url) => {
      const { text, last } = await run(style, request('hi'), undefined, url);
      const said = ['The model declined this request.', why, 'Put it another way in a new chat, or choose another model.'].filter(Boolean).join(' ');
      assert.deepEqual([text, last.type === 'done' && last.reason, messageOf(last)], [written, 'error', said], body);
    });
  }
});

test('openai: what a model says when it declines has a field of its own', async () => {
  const body = sse({ choices: [{ delta: { content: null, refusal: "I'm sorry, " } }] }, { choices: [{ delta: { refusal: "I can't help with that." } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]');
  await withServer(answer('text/event-stream', body), async (url) => {
    const { text, last } = await run('openai', request('hi'), undefined, url);
    assert.deepEqual([text, last], ["I'm sorry, I can't help with that.", { type: 'done', reason: 'stop' }]);
  });
});

test("anthropic: a reply that fills the context ends as 'length', like one at the output limit", async () => {
  const body = sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } }, { type: 'message_delta', delta: { stop_reason: 'model_context_window_exceeded' } }, { type: 'message_stop' });
  await withServer(answer('text/event-stream', body), async (url) => {
    const { text, last } = await run('anthropic', request('hi'), undefined, url);
    assert.deepEqual([text, last], ['Half', { type: 'done', reason: 'length' }]);
  });
});

test('anthropic: a tool call whose block is never closed still arrives', async () => {
  const body = sse(
    { type: 'message_start', message: { usage: { input_tokens: 9 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  );
  await withServer(answer('text/event-stream', body), async (url) => {
    const { events, last } = await run('anthropic', request('hi', { tools: TOOLS }), undefined, url);
    assert.deepEqual(callsOf(events), [{ id: 'toolu_1', name: 'read_file', args: { path: 'a.ts' } }]);
    assert.deepEqual(last, { type: 'done', reason: 'tool_calls' });
  });
});

test('anthropic: the prompt tokens a server read from its cache count too', async () => {
  // input_tokens alone is only the new part, and the context estimate would learn from it
  const body = sse(
    { type: 'message_start', message: { usage: { input_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 60 } } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi.' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    { type: 'message_stop' },
  );
  await withServer(answer('text/event-stream', body), async (url) => {
    const { events } = await run('anthropic', request('hi'), undefined, url);
    assert.deepEqual(events.filter((e) => e.type === 'usage'), [{ type: 'usage', input: 1000, output: 4 }]);
  });
});

test('an Ollama model list with holes is read as far as it goes', async () => {
  const listed = async (body: unknown): Promise<string[]> => {
    let ids: string[] = [];
    await withServer(answer('application/json', JSON.stringify(body)), async (url) => {
      ids = (await createProvider({ baseUrl: url, style: 'ollama', flavor: 'ollama' }, net).listModels()).map((m) => m.id);
    });
    return ids;
  };
  assert.deepEqual(await listed({ models: [null, { name: 'a:1b' }, 5, { model: 'b:1b', details: null }, { name: 7 }] }), ['a:1b', 'b:1b']);
  assert.deepEqual(await listed({ models: { name: 'a:1b' } }), []);
  assert.deepEqual(await listed(null), []);
});

test("a wait that Node's own limit ends is a timeout, not an unreachable server", async () => {
  for (const code of ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']) {
    const silent = async (): Promise<Response> => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('Headers Timeout Error'), { code }) });
    };
    const events: StreamEvent[] = [];
    for await (const ev of createProvider({ baseUrl: 'http://127.0.0.1:1', style: 'openai', flavor: 'openai' }, silent).chat(request('hi'), new AbortController().signal)) events.push(ev);
    const last = events.at(-1);
    assert.equal(last?.type === 'done' && last.code, 'timeout', code);
    assert.match(last ? messageOf(last) : '', /No reply from 127\.0\.0\.1:1 for 5 minutes/, code);
  }
});

test('a JSON error with status 200 is an error, in either shape', async () => {
  const openAiShape = JSON.stringify({ error: { message: 'model is still loading' } });
  const anthropicShape = JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'model is still loading' } });
  for (const [style, body] of [
    ['openai', openAiShape],
    ['anthropic', anthropicShape],
    ['anthropic', openAiShape],
  ] as const) {
    await withServer(answer('application/json', body), async (url) => {
      const { last } = await run(style, request('hi'), undefined, url);
      assert.equal(last.type === 'done' && last.reason, 'error', style);
      assert.match(messageOf(last), /model is still loading/, style);
    });
  }
});

/** A server that answers one request after the other in these ways, the last one for all that follow. */
async function inTurn(answers: ((res: ServerResponse) => void | Promise<void>)[], run: (url: string, asked: () => number) => Promise<void>): Promise<void> {
  let asked = 0;
  await withServer((res) => answers[Math.min(asked++, answers.length - 1)](res), (url) => run(url, () => asked));
}
const busyWith =
  (status: number, headers: Record<string, string> = { 'retry-after': '0.01' }, message = 'Too much to do.') =>
  (res: ServerResponse): void =>
    void res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify({ error: { message } }));
const REPLY = {
  ollama: answer('application/x-ndjson', `${JSON.stringify({ message: { role: 'assistant', content: 'Here.' }, done: true, done_reason: 'stop' })}\n`),
  openai: answer('text/event-stream', sse({ choices: [{ delta: { content: 'Here.' }, finish_reason: 'stop' }] }, '[DONE]')),
  anthropic: answer('text/event-stream', sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Here.' } }, { type: 'message_stop' })),
};

test('a busy server gets the same request again, and in between the chat hears why and when', async () => {
  for (const style of ['ollama', 'openai', 'anthropic'] as const) {
    await inTurn([busyWith(429), busyWith(503, { 'retry-after': '1.1' }, 'Loading model'), busyWith(529), REPLY[style]], async (url, asked) => {
      const started = Date.now();
      const { events, text, last } = await run(style, request('hi'), undefined, url);
      assert.deepEqual([asked(), text, last], [4, 'Here.', { type: 'done', reason: 'stop' }], style);
      assert.ok(Date.now() - started >= 1100, `${style}: as long as the server says`);
      assert.deepEqual(events.filter((e) => e.type === 'waiting').map((e) => e.message), [
        'The server answered 429: Too much to do. AutomCode asks again in 1 s.', undefined,
        'The server answered 503: Loading model. AutomCode asks again in 2 s.', undefined,
        'The server answered 529: Too much to do. AutomCode asks again in 1 s.', undefined,
      ], style);
    });
  }
});

test('a server that stays busy is asked five times in all, and another trouble once', async () => {
  for (const [status, times] of [[429, 5], [503, 5], [529, 5], [400, 1], [401, 1], [500, 1], [502, 1], [504, 1]]) {
    await inTurn([busyWith(status)], async (url, asked) => {
      const { events, last } = await run('openai', request('hi'), undefined, url);
      assert.deepEqual([asked(), events.filter((e) => e.type === 'done').length, last.type === 'done' && last.reason], [times, 1, 'error'], String(status));
      assert.match(messageOf(last), status === 401 ? /refused access/ : new RegExp(`^The server answered ${status}: Too much to do\\.$`));
    });
  }
});

test('how long AutomCode waits for a busy server: as long as it says, up to a minute, and else longer each time', () => {
  const busy = (retryAfter?: number, status = 429): ProviderError => new ProviderError('Busy.', 'http', status, [], retryAfter);
  assert.deepEqual([0, 1, 2, 3, 4].map((asked) => pauseFor(busy(), asked)), [2, 5, 15, 30, undefined]);
  assert.deepEqual([0.2, 7, 60, 61, Infinity].map((seconds) => pauseFor(busy(seconds), 1)), [0.2, 7, 60, undefined, undefined]);
  assert.deepEqual([pauseFor(busy(7, 500), 0), pauseFor(new Error('Busy.'), 0)], [undefined, undefined]);
});

test('when to ask again: a number, a date, or a server that says it is no use. At once is no answer', async () => {
  const at = (seconds: number): string => new Date(Date.now() + seconds * 1000).toUTCString();
  for (const [headers, wanted] of [
    [{ 'retry-after': '12' }, /asks again in 12 s\.$/],
    [{ 'retry-after': '2.2' }, /asks again in 3 s\.$/],
    [{ 'retry-after': at(40) }, /asks again in (?:3[6-9]|40) s\.$/],
    // its own first pause, else the four tries would be over in a moment
    [{}, /asks again in 2 s\.$/],
    ...['soon', '0', '0.0', '-5', '1.2.3', at(0), at(-3600)].map((said) => [{ 'retry-after': said }, /asks again in 2 s\.$/]),
    [{ 'retry-after': '3600' }, undefined],
    [{ 'retry-after': '1', 'x-should-retry': 'false' }, undefined],
  ] as [Record<string, string>, RegExp | undefined][]) {
    await inTurn([busyWith(429, headers)], async (url, asked) => {
      const stop = new AbortController();
      const events: StreamEvent[] = [];
      const started = Date.now();
      for await (const ev of createProvider({ baseUrl: url, style: 'openai', flavor: 'openai' }, net).chat(request('hi'), stop.signal)) {
        events.push(ev);
        if (ev.type === 'waiting') stop.abort();
      }
      const what = JSON.stringify(headers);
      if (wanted) assert.match((events[0].type === 'waiting' && events[0].message) || '', wanted, what);
      assert.deepEqual([events.length, asked(), Date.now() - started < 20_000], [wanted ? 2 : 1, 1, true], `${what}: Stop ends the wait, also one of 40 s`);
      assert.equal(events.at(-1)?.type === 'done' && (events.at(-1) as { reason: string }).reason, wanted ? 'aborted' : 'error', what);
    });
  }
});

test('an overload that a server reports in the stream counts too, as long as nothing of the reply is there', async () => {
  const overloaded = `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`;
  const limited = { error: { code: 429, message: 'Rate limit exceeded' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] };
  for (const [style, body, begun, said] of [
    ['anthropic', overloaded, sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Well' } }), 'Overloaded'],
    ['openai', sse(limited), sse({ choices: [{ delta: { content: 'Well' } }] }), 'Rate limit exceeded'],
  ] as const) {
    await inTurn([answer('text/event-stream', body), REPLY[style]], async (url, asked) => {
      const { events, text } = await run(style, request('hi'), undefined, url);
      assert.deepEqual([asked(), events[0], text], [2, { type: 'waiting', message: `${said}. AutomCode asks again in 2 s.` }, 'Here.'], style);
    });
    await inTurn([answer('text/event-stream', begun + body), REPLY[style]], async (url, asked) => {
      const { text, last } = await run(style, request('hi'), undefined, url);
      assert.deepEqual([asked(), text, last.type === 'done' && last.reason, messageOf(last)], [1, 'Well', 'error', said], style);
    });
  }
});

test('a page or other JSON instead of a stream is an error that shows its start', async () => {
  for (const [type, body] of [
    ['text/html', '<html><body>Sign in to the proxy</body></html>'],
    ['application/json', '{"status":"queued"}'],
  ]) {
    await withServer(answer(type, body), async (url) => {
      for (const style of ['openai', 'anthropic'] as const) {
        const { last } = await run(style, request('hi'), undefined, url);
        assert.equal(last.type === 'done' && last.reason, 'error', `${style} ${type}`);
        assert.match(messageOf(last), new RegExp(`didn't stream its reply: ${body.slice(0, 12)}`), `${style} ${type}`);
      }
    });
  }
});

test('what a server says about an error holds no secret, also where it is cut', async () => {
  const token = `ghp_${'a1b2'.repeat(9)}`;
  const said = (status: number, body: string, style: 'openai' | 'ollama' = 'openai'): Promise<string> =>
    withServer((res) => void res.writeHead(status, { 'content-type': 'text/plain' }).end(body), async (url) => messageOf((await run(style, request('hi'), undefined, url)).last));
  assert.equal(await said(500, JSON.stringify({ error: { message: `Not allowed: ${token}` } })), 'The server answered 500: Not allowed: ghp_«masked»');
  assert.equal(await said(500, `${'x'.repeat(280)} ${token}`), `The server answered 500: ${'x'.repeat(280)} ghp_«masked»`);
  assert.equal(await said(200, `${'x'.repeat(60)} ${token}`), `The server didn't stream its reply: ${'x'.repeat(60)} ghp_«masked»`);
  assert.equal(await said(200, `${'x'.repeat(60)} ${token}`, 'ollama'), `The server sent a line that isn't JSON: ${'x'.repeat(60)} ghp_«masked»`);
});

test("llama-server's error line in the middle of a stream is an error", async () => {
  const body = `${sse({ choices: [{ delta: { content: 'Partial' } }] })}error: {"code":500,"message":"the slot was released","type":"server_error"}\n\n`;
  await withServer(answer('text/event-stream', body), async (url) => {
    const { text, last } = await run('openai', request('hi'), undefined, url);
    assert.equal(text, 'Partial');
    assert.equal(last.type === 'done' && last.reason, 'error');
    assert.match(messageOf(last), /the slot was released/);
  });
});

test('the first line may take three times the idle timeout, since the model may still be loading', async () => {
  const loaded = `${JSON.stringify({ message: { role: 'assistant', content: 'Loaded.' }, done: true, done_reason: 'stop' })}\n`;
  await withServer(answer('application/x-ndjson', loaded, 1200), async (url) => {
    const { text, last } = await run('ollama', request('hi', { idleMs: 600 }), undefined, url);
    assert.equal(text, 'Loaded.');
    assert.deepEqual(last, { type: 'done', reason: 'stop' });
  });
  await withServer(answer('application/x-ndjson', loaded, 5000), async (url) => {
    const { last } = await run('ollama', request('hi', { idleMs: 600 }), undefined, url);
    assert.match(messageOf(last), /No reply from 127\.0\.0\.1:\d+ for 2 s/);
  });
});

test('a URL without an API path points to the Anthropic Messages URL', async () => {
  await withMock({ apis: ['anthropic'], listModels: false }, async (gw) => {
    assert.match((await probeServer(net, target(gw.url))).problem ?? '', /such as …\/v1\/chat\/completions or …\/v1\/messages\.$/);
  });
  await withMock({ apis: ['openai'], apiKey: 'test-key-123' }, async (gw) => {
    const host = `127.0.0.1:${gw.port}`;
    // the key went as a Bearer token, which an Anthropic Messages server doesn't read
    assert.equal(
      (await probeServer(net, target(gw.url), { key: 'wrong' })).problem,
      `${host} refused the API key. If it speaks the Anthropic Messages API, use its …/v1/messages URL.`,
    );
    assert.equal((await probeServer(net, target(`${gw.url}/v1/chat/completions`), { key: 'wrong' })).problem, `${host} refused the API key.`, 'a URL that names the API');
    assert.equal((await probeServer(net, target(gw.url))).problem, `${host} needs an API key.`, 'no key yet');
  });
});
