import { classifyHost, NetFetch } from '../net/guard';
import { hostOf, joinUrl, toProviderError } from './http';
import { AnthropicProvider, API_VERSION } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAiProvider } from './openai';
import type { ApiLocation } from './servers';
import { ApiStyle, apiUrl, Endpoint, Flavor, objectOf, Provider } from './types';

const LOOPBACK_PROBE_MS = 1500;
const OTHER_PROBE_MS = 5000;
/** A URL without an API path never tries the Anthropic Messages API, so the messages name its URL. */
const MESSAGES_URL = '…/v1/messages';

/** Where to look and which API to expect. */
export interface ProbeTarget {
  baseUrl: string;
  apiPrefix: string;
  apiStyle: ApiStyle | 'auto';
  /** the API was set explicitly, so no other is tried */
  styleFixed: boolean;
}

export interface ProbeOutcome {
  endpoint?: Endpoint;
  /** why the server can't be used */
  problem?: string;
  /** it answered 401 or 403 */
  needsKey?: boolean;
}

export function createProvider(endpoint: Endpoint, net: NetFetch, apiKey?: string): Provider {
  switch (endpoint.style) {
    case 'ollama':
      return new OllamaProvider(endpoint, net, apiKey);
    case 'openai':
      return new OpenAiProvider(endpoint, net, apiKey);
    case 'anthropic':
      return new AnthropicProvider(endpoint, net, apiKey);
  }
}

async function get(net: NetFetch, url: string, timeoutMs: number, headers: Record<string, string>) {
  const res = await net(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  let json: unknown;
  if (res.ok) {
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
  } else {
    await res.body?.cancel().catch(() => undefined);
  }
  return { ok: res.ok, status: res.status, json: objectOf(json) };
}

/** Probe timeout: short on this computer, longer for servers that may sit behind TLS and a proxy. */
export function probeTimeout(baseUrl: string): number {
  try {
    return classifyHost(new URL(baseUrl).hostname) === 'loopback' ? LOOPBACK_PROBE_MS : OTHER_PROBE_MS;
  } catch {
    return LOOPBACK_PROBE_MS;
  }
}

/**
 * Finds out which API a server speaks. Ollama's native API wins when the server is Ollama, unless
 * the entry sets another style: it takes the context size and marks cloud models.
 */
export async function probeServer(net: NetFetch, target: ProbeTarget, opts: { key?: string; timeoutMs?: number } = {}): Promise<ProbeOutcome> {
  const { baseUrl: base, apiPrefix, apiStyle: style, styleFixed } = target;
  const key = opts.key;
  const timeoutMs = opts.timeoutMs ?? probeTimeout(base);
  const host = hostOf(base);
  const bearer: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  const found = (s: ApiStyle, flavor: Flavor): ProbeOutcome => ({ endpoint: { baseUrl: base, style: s, flavor, apiPrefix } });
  // without an API in the URL the key went as a Bearer token, but Anthropic Messages servers want x-api-key
  const refused = `${host} refused the API key.${style === 'auto' ? ` If it speaks the Anthropic Messages API, use its ${MESSAGES_URL} URL.` : ''}`;
  const denied = (): ProbeOutcome => ({ needsKey: true, problem: key ? refused : `${host} needs an API key.` });
  const modelsUrl = apiUrl({ baseUrl: base, style: 'openai', flavor: 'openai', apiPrefix }, '/models');
  try {
    if (style === 'ollama' || !styleFixed) {
      const r = await get(net, joinUrl(base, '/api/tags'), timeoutMs, bearer);
      if (r.ok && Array.isArray(r.json?.models)) return found('ollama', 'ollama');
      if (style === 'ollama') {
        if (r.status === 401 || r.status === 403) return denied();
        return { problem: `${host} answered (${r.status}), but not like an Ollama server.` };
      }
    }
    if (style === 'anthropic') {
      const headers: Record<string, string> = { 'anthropic-version': API_VERSION };
      if (key) headers['x-api-key'] = key;
      const r = await get(net, modelsUrl, timeoutMs, headers);
      if (r.status === 401 || r.status === 403) return denied();
      // the server answered; some Messages servers have no model list
      return found('anthropic', 'anthropic');
    }
    if (style === 'auto') {
      const lm = await get(net, joinUrl(base, '/api/v1/models'), timeoutMs, bearer);
      if (lm.ok && lm.json) return found('openai', 'lmstudio');
      const props = await get(net, joinUrl(base, '/props'), timeoutMs, bearer);
      if (props.ok && props.json && ('default_generation_settings' in props.json || 'total_slots' in props.json)) {
        return found('openai', 'llamacpp');
      }
    }
    const r = await get(net, modelsUrl, timeoutMs, bearer);
    if (r.ok && Array.isArray(r.json?.data)) return found('openai', 'openai');
    if (r.status === 401 || r.status === 403) return denied();
    // the URL or the entry says OpenAI: some gateways have no model list, the entry can name the model
    if (style === 'openai') return found('openai', 'openai');
    return {
      problem: `${host} answered (${r.status}), but not with an API AutomCode knows. Use the endpoint URL from the server's docs, such as …/v1/chat/completions or ${MESSAGES_URL}.`,
    };
  } catch (e) {
    return { problem: toProviderError(e, base, false, timeoutMs).message };
  }
}

export interface LocalServers {
  /** in the order of the addresses */
  found: Endpoint[];
  probed: string[];
}

/** With nothing configured: every loopback server that answers at the usual addresses. Only one with a model list counts, since anything can listen there. */
export async function discoverLocal(
  net: NetFetch,
  addresses: readonly ApiLocation[],
  opts: { timeoutMs?: number; keyFor?: (baseUrl: string) => string | undefined } = {},
): Promise<LocalServers> {
  const places = [...new Map(addresses.map((a) => [a.baseUrl, a])).values()];
  const results = await Promise.all(
    places.map(({ baseUrl, apiPrefix }) =>
      probeServer(net, { baseUrl, apiPrefix, apiStyle: 'auto', styleFixed: false }, { key: opts.keyFor?.(baseUrl), timeoutMs: opts.timeoutMs ?? LOOPBACK_PROBE_MS }),
    ),
  );
  return { found: results.flatMap((r) => (r.endpoint ? [r.endpoint] : [])), probed: places.map((p) => p.baseUrl) };
}
