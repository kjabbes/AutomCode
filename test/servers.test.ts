import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkUrl } from '../src/net/guard';
import { allowedHostsFor, nameFor, parseServerUrl, planRoutes, readModeModels, readServers, resolveRef, ServerView } from '../src/providers/servers';
import { looksLikeEmbeddingModel, sameModel } from '../src/providers/types';
import type { ModelInfo } from '../src/providers/types';

const config = (servers: unknown[], serverUrl = '') => ({ servers, serverUrl, apiStyle: 'auto' as const });

test('a URL as the docs give it says where the API lives', () => {
  const cases: [string, object][] = [
    ['localhost:1234', { baseUrl: 'http://localhost:1234', apiPrefix: '/v1' }],
    [' http://box:8000/v1/ ', { baseUrl: 'http://box:8000', apiPrefix: '/v1' }],
    ['https://llm.example.com/', { baseUrl: 'https://llm.example.com', apiPrefix: '/v1' }],
    ['https://llm.example.com/v1/chat/completions', { baseUrl: 'https://llm.example.com', apiPrefix: '/v1', style: 'openai' }],
    ['https://llm.example.com:443/v1/completions?x=1#top', { baseUrl: 'https://llm.example.com', apiPrefix: '/v1', style: 'openai' }],
    ['https://gw.example.com/openai/v1/chat/completions', { baseUrl: 'https://gw.example.com/openai', apiPrefix: '/v1', style: 'openai' }],
    ['http://box:3000/api/chat/completions', { baseUrl: 'http://box:3000/api', apiPrefix: '', style: 'openai' }],
    ['http://box:8000/v1/messages', { baseUrl: 'http://box:8000', apiPrefix: '/v1', style: 'anthropic' }],
    ['http://127.0.0.1:11434/api/chat', { baseUrl: 'http://127.0.0.1:11434', apiPrefix: '/v1', style: 'ollama' }],
    ['http://box:8000/v1/models', { baseUrl: 'http://box:8000', apiPrefix: '/v1' }],
  ];
  for (const [url, expected] of cases) assert.deepEqual(parseServerUrl(url), expected, url);
});

test('a URL that cannot work is explained', () => {
  for (const [url, why] of [
    ['', /empty/],
    ['ftp://files.example.com', /use http or https/],
    ['https://user:secret@llm.example.com', /Set API Key/],
    ['http://exa mple.com', /isn't a valid URL/],
  ] as const) {
    const r = parseServerUrl(url);
    assert.ok('error' in r, url);
    assert.match(r.error, why, url);
  }
});

test('servers get short names from their host', () => {
  assert.equal(nameFor('http://127.0.0.1:11434'), 'local');
  assert.equal(nameFor('http://[::1]:1234'), 'local');
  assert.equal(nameFor('http://192.168.1.20:4000'), '192.168.1.20');
  assert.equal(nameFor('https://llm.example.com/v1'), 'llm');
  assert.equal(nameFor('http://gpu-box:8000'), 'gpu-box');
});

test('names stay unique, and names from the settings win', () => {
  const list = readServers(
    config([
      { url: 'http://127.0.0.1:11434' },
      { url: 'http://127.0.0.1:1234' },
      { url: 'https://llm.example.com/v1/chat/completions', model: 'm' },
      { url: 'https://llm.example.com/v1', model: 'n' },
      { url: 'http://192.168.1.20:4000', name: 'llm-3' },
    ]),
  );
  assert.deepEqual(
    list.entries.map((e) => e.name),
    ['local', 'local-1234', 'llm', 'llm-2', 'llm-3'],
  );
  assert.deepEqual(list.problems, []);
  const named = readServers(config([{ url: 'http://127.0.0.1:11434' }, { url: 'http://box:1', name: 'local' }, { url: 'http://box:2', name: 'LOCAL' }]));
  assert.deepEqual(
    named.entries.map((e) => e.name),
    ['local-11434', 'local', 'box'],
  );
  assert.match(named.problems.join('\n'), /Two servers are called "LOCAL"/);
});

test('an entry keeps its model, API and options', () => {
  const [e] = readServers(config([{ url: 'https://llm.example.com/v1/chat/completions', model: ' org/model-30b ', contextWindow: 999_999_999, temperature: 5 }])).entries;
  assert.deepEqual(e, {
    index: 0,
    name: 'llm',
    baseUrl: 'https://llm.example.com',
    apiPrefix: '/v1',
    apiStyle: 'openai',
    styleFixed: false,
    model: 'org/model-30b',
    contextWindow: 1_048_576,
    temperature: 2,
  });
  const [fixed] = readServers(config([{ url: 'http://box:8000/v1/chat/completions', apiStyle: 'anthropic' }])).entries;
  assert.deepEqual([fixed.apiStyle, fixed.styleFixed], ['anthropic', true]);
});

test('broken entries are reported and the rest still work', () => {
  const list = readServers(config([{}, 'not a url ::', { url: 'ftp://x' }, { url: 'http://box:1', apiStyle: 'grpc' }, 42]));
  assert.deepEqual(
    list.entries.map((e) => [e.index, e.name, e.apiStyle]),
    [[3, 'box', 'auto']],
    'the place in the settings counts the broken ones',
  );
  assert.equal(list.problems.length, 5);
  assert.match(list.problems[0], /entry 1 has no "url"/);
  assert.match(list.problems[3], /entry 4: "apiStyle" must be one of/);
});

test('automcode.servers wins over server.url; with neither, AutomCode searches', () => {
  assert.equal(readServers(config([])).source, 'discover');
  const legacy = readServers({ servers: [], serverUrl: 'http://box:8000/v1', apiStyle: 'openai' });
  assert.equal(legacy.source, 'url');
  assert.deepEqual(
    legacy.entries.map((e) => [e.name, e.baseUrl, e.apiPrefix, e.apiStyle, e.styleFixed]),
    [['box', 'http://box:8000', '/v1', 'openai', true]],
  );
  const both = readServers(config([{ url: 'http://127.0.0.1:1234' }], 'http://box:8000'));
  assert.deepEqual(
    both.entries.map((e) => e.baseUrl),
    ['http://127.0.0.1:1234'],
  );
});

test('a configured server needs no allowlist entry; a public one still needs https', () => {
  const s = { allowedHosts: ['extra.example.com'], ...config([{ url: 'http://192.168.77.77:11434' }, { url: 'http://203.0.113.5/v1' }]) };
  const allowed = allowedHostsFor(s);
  assert.deepEqual(allowed, ['extra.example.com', 'http://192.168.77.77:11434', 'http://203.0.113.5']);
  assert.equal(checkUrl('http://192.168.77.77:11434/api/tags', allowed).ok, true);
  assert.equal(checkUrl('http://192.168.77.77:8080/api/tags', allowed).ok, false, 'another port is another server');
  assert.match(checkUrl('http://192.168.77.78:11434/api/tags', allowed).reason ?? '', /isn't a configured server/);
  assert.match(checkUrl('http://203.0.113.5/v1/models', allowed).reason ?? '', /public hosts need https/);
});

test('automcode.models keeps one string per mode', () => {
  assert.deepEqual(readModeModels({ plan: ' gpu ', build: '', ask: 3, diag: 'gpu', other: 'x' }), { plan: 'gpu', diag: 'gpu' });
  assert.deepEqual(readModeModels('gpu'), {});
});

// ---------- which model answers ----------

const m = (id: string): ModelInfo => ({ id, remote: false });
const cloud = (id: string): ModelInfo => ({ id, remote: true });
const LOCAL: ServerView = { name: 'local', connected: true, models: [m('a:7b'), m('b:3b'), cloud('c:cloud')], listed: true };
const GPU: ServerView = { name: 'gpu', connected: true, model: 'big', models: [m('big'), m('a:7b')], listed: true };
const OFF: ServerView = { name: 'off', connected: false, models: [], listed: false };
const GATEWAY: ServerView = { name: 'gw', connected: true, models: [], listed: false };

test('a server name or a model name finds a server and a model', () => {
  const servers = [LOCAL, GPU, OFF];
  assert.deepEqual(resolveRef('gpu', servers), { ok: true, index: 1, model: 'big' });
  assert.deepEqual(resolveRef('GPU', servers), { ok: true, index: 1, model: 'big' });
  assert.deepEqual(resolveRef('a:7b', servers), { ok: true, index: 0, model: 'a:7b' }, 'the first server that lists it');
  assert.deepEqual(resolveRef('big', servers), { ok: true, index: 1, model: 'big' });
  assert.deepEqual(resolveRef('c:cloud', servers), { ok: false, problem: "c:cloud runs in the cloud, and AutomCode won't use it" });
  assert.deepEqual(resolveRef('off', servers), { ok: false, problem: "off isn't connected" });
  assert.deepEqual(resolveRef('nope', servers), { ok: false, problem: 'no connected server has nope' });
  assert.deepEqual(resolveRef('nope', [...servers, GATEWAY]), { ok: true, index: 3, model: 'nope' }, 'a server without a model list is trusted');
});

test('an Ollama model name without a tag means its :latest', () => {
  assert.equal(sameModel('qwen2.5-coder:latest', 'qwen2.5-coder'), true);
  assert.equal(sameModel('qwen2.5-coder', 'qwen2.5-coder:latest'), true);
  assert.equal(sameModel('qwen2.5-coder:7b', 'qwen2.5-coder'), false, 'another tag is another model');
  const ollama: ServerView = { name: 'local', connected: true, models: [m('qwen2.5-coder:latest'), cloud('kimi:latest')], listed: true };
  assert.deepEqual(resolveRef('qwen2.5-coder', [ollama]), { ok: true, index: 0, model: 'qwen2.5-coder' });
  assert.deepEqual(resolveRef('kimi', [ollama, GATEWAY]), { ok: false, problem: "kimi runs in the cloud, and AutomCode won't use it" }, 'not even on a server without a model list');
});

test('the default is automcode.model, else the first server with a model', () => {
  assert.deepEqual(planRoutes([OFF, LOCAL, GPU], '', {}).default, { index: 1, model: 'a:7b' });
  assert.deepEqual(planRoutes([LOCAL, GPU], 'gpu', {}).default, { index: 1, model: 'big' });
  const missing = planRoutes([LOCAL, GPU], 'missing', {}).default;
  assert.deepEqual([missing?.index, missing?.model], [0, 'a:7b']);
  assert.equal(missing?.note, 'The model "missing" isn\'t available: no connected server has missing. AutomCode uses a:7b on local instead.');
  const cloudEntry: ServerView = { name: 'e', connected: true, model: 'x:cloud', models: [cloud('x:cloud'), m('y')], listed: true };
  assert.deepEqual(planRoutes([cloudEntry], '', {}).default, { index: 0, model: 'y' }, "a cloud model in an entry isn't used");
  assert.deepEqual(planRoutes([OFF], '', {}), { default: undefined, modes: {} });
});

test('names and Ollama families mark embedding models', () => {
  for (const id of ['nomic-embed-text:latest', 'mxbai-embed-large', 'text-embedding-nomic-embed-text-v1.5', 'qwen3-embedding:0.6b', 'bge-m3', 'BAAI/bge-large-en-v1.5', 'intfloat/multilingual-e5-large', 'all-minilm:l6-v2', 'sentence-transformers/all-mpnet-base-v2', 'jina-reranker-v2']) {
    assert.equal(looksLikeEmbeddingModel(id), true, id);
  }
  assert.equal(looksLikeEmbeddingModel('paraphrase-multilingual:278m', 'bert'), true, 'by its family');
  for (const id of ['qwen2.5-coder:7b', 'llama3.1:8b', 'gpt-oss:20b', 'gemma-3n-e4b', 'deepseek-r1:14b', 'mistral-nemo', 'phi4-mini']) {
    assert.equal(looksLikeEmbeddingModel(id, 'llama'), false, id);
  }
});

test('an embedding model is never the default while a model that can chat is there', () => {
  const embed = (id: string): ModelInfo => ({ id, remote: false, chat: false });
  const mixed: ServerView = { name: 'local', connected: true, models: [embed('nomic-embed-text:latest'), m('qwen2.5-coder:7b')], listed: true };
  assert.deepEqual(planRoutes([mixed], '', {}).default, { index: 0, model: 'qwen2.5-coder:7b' });

  const onlyEmbed: ServerView = { name: 'vectors', connected: true, models: [embed('bge-m3')], listed: true };
  assert.deepEqual(planRoutes([onlyEmbed, LOCAL], '', {}).default, { index: 1, model: 'a:7b' }, 'the next server that can chat');
  const alone = planRoutes([onlyEmbed], '', {}).default;
  assert.deepEqual([alone?.index, alone?.model], [0, 'bge-m3'], 'the guess may be wrong, so it is still used');
  assert.match(alone?.note ?? '', /bge-m3 looks like an embedding model, which can't chat/);

  const named: ServerView = { ...onlyEmbed, model: 'bge-m3' };
  assert.equal(planRoutes([named], '', {}).default?.note, undefined, 'a model the entry names is no guess');
  assert.deepEqual(planRoutes([mixed], 'nomic-embed-text:latest', {}).default, { index: 0, model: 'nomic-embed-text:latest' }, 'automcode.model wins');
});

test('a hidden model is never chosen by itself, but still works where the settings name it', () => {
  const hide = (s: ServerView, ...hidden: string[]): ServerView => ({ ...s, hidden });
  assert.deepEqual(planRoutes([hide(LOCAL, 'a:7b')], '', {}).default, { index: 0, model: 'b:3b' });
  assert.deepEqual(planRoutes([hide(LOCAL, 'a:7b', 'b:3b'), GPU], '', {}).default, { index: 1, model: 'big' }, 'the next server');
  assert.equal(planRoutes([hide(LOCAL, 'a:7b', 'b:3b')], '', {}).default, undefined);
  // compared like every model name: without a tag it is :latest
  const ollama: ServerView = { name: 'local', connected: true, models: [m('qwen:latest'), m('llama:latest')], listed: true };
  assert.equal(planRoutes([hide(ollama, 'qwen')], '', {}).default?.model, 'llama:latest');

  // the model its entry names: the server offers another one, but whoever names the server gets it
  assert.equal(planRoutes([hide(GPU, 'big')], '', {}).default?.model, 'a:7b');
  assert.equal(planRoutes([hide(GPU, 'big')], 'gpu', {}).default?.model, 'big');
  const named = planRoutes([hide(LOCAL, 'a:7b')], 'a:7b', { diag: 'b:3b' });
  assert.deepEqual([named.default?.model, named.default?.note, named.modes.diag?.model], ['a:7b', undefined, 'b:3b']);
});

test('a mode can have its own model, and falls back to the default with a note', () => {
  const plan = planRoutes([LOCAL, GPU, OFF], '', { plan: 'gpu', build: 'a:7b', ask: 'off' });
  assert.deepEqual(plan.modes.plan, { index: 1, model: 'big', routed: true });
  assert.deepEqual(plan.modes.build, { index: 0, model: 'a:7b' }, 'the same as the default is not routed');
  assert.deepEqual([plan.modes.ask?.index, plan.modes.ask?.model, plan.modes.ask?.routed], [0, 'a:7b', undefined]);
  assert.equal(plan.modes.ask?.note, 'Ask mode is set to "off", which isn\'t available: off isn\'t connected. It uses a:7b on local instead.');
});
