import { NetFetch } from '../net/guard';
import { joinUrl, normalizeBaseUrl, toProviderError } from './http';
import { AnthropicProvider } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAiProvider } from './openai';
import { ApiStyle, Endpoint, Provider } from './types';

/** Ollama, LM Studio, llama.cpp (current default), llama.cpp (Docker / older default). */
export const DEFAULT_PORTS = [11434, 1234, 9931, 8080];
const PROBE_TIMEOUT_MS = 1500;

export interface DiscoveryOptions {
  /** configured server URL; empty means probe the default loopback ports */
  url?: string;
  apiStyle: ApiStyle | 'auto';
  timeoutMs?: number;
  /** API key for a base URL, if one is stored */
  keyFor?: (baseUrl: string) => string | undefined;
}

export interface DiscoveryOutcome {
  endpoint?: Endpoint;
  probed: string[];
  /** why the configured server couldn't be used */
  error?: string;
}

type ProbeResult = { endpoint: Endpoint } | { status: number } | { error: string };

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

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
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
  return { ok: res.ok, status: res.status, json };
}

async function probe(net: NetFetch, base: string, style: ApiStyle | 'auto', timeoutMs: number, key?: string): Promise<ProbeResult> {
  const bearer: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  try {
    if (style === 'ollama' || style === 'auto') {
      const r = await get(net, joinUrl(base, '/api/tags'), timeoutMs, bearer);
      if (r.ok && isObject(r.json) && Array.isArray(r.json.models)) {
        return { endpoint: { baseUrl: base, style: 'ollama', flavor: 'ollama' } };
      }
      if (style === 'ollama') return { status: r.status };
    }
    if (style === 'anthropic') {
      const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
      if (key) headers['x-api-key'] = key;
      const r = await get(net, joinUrl(base, '/v1/models'), timeoutMs, headers);
      if (r.status === 401 || r.status === 403) return { status: r.status };
      // The server answered; some Messages servers have no model list.
      return { endpoint: { baseUrl: base, style: 'anthropic', flavor: 'anthropic' } };
    }
    if (style === 'auto') {
      const lm = await get(net, joinUrl(base, '/api/v1/models'), timeoutMs, bearer);
      if (lm.ok && isObject(lm.json)) return { endpoint: { baseUrl: base, style: 'openai', flavor: 'lmstudio' } };
      const props = await get(net, joinUrl(base, '/props'), timeoutMs, bearer);
      if (props.ok && isObject(props.json) && ('default_generation_settings' in props.json || 'total_slots' in props.json)) {
        return { endpoint: { baseUrl: base, style: 'openai', flavor: 'llamacpp' } };
      }
    }
    const r = await get(net, joinUrl(base, '/v1/models'), timeoutMs, bearer);
    if (r.ok && isObject(r.json) && Array.isArray(r.json.data)) {
      return { endpoint: { baseUrl: base, style: 'openai', flavor: 'openai' } };
    }
    return { status: r.status };
  } catch (e) {
    return { error: toProviderError(e, base, false, timeoutMs).message };
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export async function discover(net: NetFetch, opts: DiscoveryOptions): Promise<DiscoveryOutcome> {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const configured = opts.url?.trim() ? normalizeBaseUrl(opts.url) : undefined;
  const bases = configured ? [configured] : DEFAULT_PORTS.map((p) => `http://127.0.0.1:${p}`);
  const results = await Promise.all(bases.map((b) => probe(net, b, opts.apiStyle, timeoutMs, opts.keyFor?.(b))));

  for (const r of results) {
    if ('endpoint' in r) return { endpoint: r.endpoint, probed: bases };
  }
  if (!configured) return { probed: bases };

  const r = results[0];
  const host = hostOf(configured);
  let error = `${host} didn't answer.`;
  if ('error' in r) error = r.error;
  else if ('status' in r && (r.status === 401 || r.status === 403)) error = `${host} needs an API key. Run "AutomCode: Set API Key".`;
  else if ('status' in r) error = `${host} answered (${r.status}), but not with an API AutomCode knows. Set automcode.server.apiStyle.`;
  return { probed: bases, error };
}
