/**
 * Which LLM servers AutomCode uses, and which model answers in each mode. No VS Code
 * dependency and no network access: the session probes the servers this module lists.
 */
import { classifyHost } from '../net/guard';
import { type Mode, MODE_LABEL, MODES } from '../shared/protocol';
import { type ApiStyle, type ModelInfo, sameModel } from './types';

export const API_STYLES = ['auto', 'ollama', 'openai', 'anthropic'] as const;
export type ApiStyleSetting = (typeof API_STYLES)[number];

/** The server settings: automcode.servers, and the single server of earlier versions. */
export interface ServerConfig {
  /** automcode.servers as written; each entry should be an object with a url */
  servers: readonly unknown[];
  /** automcode.server.url: one server, used only while automcode.servers is empty */
  serverUrl: string;
  apiStyle: ApiStyleSetting;
}

/** One server AutomCode uses, with the API details worked out from its URL. */
export interface ServerEntry {
  /** its place in automcode.servers, which counts the broken entries too; missing for automcode.server.url */
  index?: number;
  /** unique; names the server in the header, the model picker and automcode.models */
  name: string;
  /** scheme, host, port and any path in front of the API, e.g. https://llm.example.com */
  baseUrl: string;
  /** path in front of /chat/completions, /models and /messages: '/v1' unless the URL says otherwise */
  apiPrefix: string;
  /** set in the entry, worked out from the URL, or 'auto' */
  apiStyle: ApiStyleSetting;
  /** the entry sets apiStyle, so probing tries no other API */
  styleFixed: boolean;
  /** the model to use on this server */
  model?: string;
  contextWindow?: number;
  temperature?: number;
}

export interface ServerList {
  entries: ServerEntry[];
  /** entries that couldn't be used, and why */
  problems: string[];
  /** where the list came from; 'discover' means nothing is configured, so loopback ports are probed */
  source: 'servers' | 'url' | 'discover';
}

export interface ApiLocation {
  baseUrl: string;
  apiPrefix: string;
  /** the API the URL's path names, if it names one */
  style?: ApiStyle;
}

const OLLAMA_PATH = /\/api\/(?:chat|generate|tags|show|ps|version|embed|embeddings)$/i;
const API_PATH = /^(.*?)(\/v1)?\/(chat\/completions|completions|messages|models)$/i;

/**
 * Accepts what a server's docs show: `host:port`, a base URL, `…/v1`, or a full endpoint such as
 * `https://llm.example.com/v1/chat/completions`, and returns where the API lives.
 */
export function parseServerUrl(raw: string): ApiLocation | { error: string } {
  const given = raw.trim();
  if (!given) return { error: 'The URL is empty.' };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`);
  } catch {
    return { error: `"${given}" isn't a valid URL.` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: `${url.protocol} URLs aren't supported; use http or https.` };
  if (url.username || url.password) {
    return { error: 'Remove the user name and password from the URL, and store the key with "AutomCode: Set API Key" instead.' };
  }
  const origin = `${url.protocol}//${url.host}`;
  const path = url.pathname.replace(/\/+$/, '');

  const ollama = OLLAMA_PATH.exec(path);
  if (ollama) return { baseUrl: origin + path.slice(0, ollama.index), apiPrefix: '/v1', style: 'ollama' };

  const api = API_PATH.exec(path);
  if (api) {
    const [, before, v1, what] = api;
    const kind = what.toLowerCase();
    const location: ApiLocation = { baseUrl: origin + before, apiPrefix: v1 ?? '' };
    if (kind === 'messages') location.style = 'anthropic';
    else if (kind !== 'models') location.style = 'openai';
    return location;
  }
  if (/\/v1$/i.test(path)) return { baseUrl: origin + path.slice(0, -3), apiPrefix: path.slice(-3) };
  return { baseUrl: origin + path, apiPrefix: '/v1' };
}

/** A short name from the host: "local" for this computer, an IP as it is, else the first DNS label. */
export function nameFor(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (classifyHost(url.hostname) === 'loopback') return 'local';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  return host.split('.')[0] || host;
}

export function uniqueName(base: string, port: string, taken: ReadonlySet<string>): string {
  const free = (n: string): boolean => !taken.has(n.toLowerCase());
  if (free(base)) return base;
  if (port && free(`${base}-${port}`)) return `${base}-${port}`;
  for (let i = 2; ; i++) if (free(`${base}-${i}`)) return `${base}-${i}`;
}

function clampNumber(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined;
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

type Unnamed = Omit<ServerEntry, 'name'> & { wanted?: string; port: string };

function fromSettings(raw: readonly unknown[]): ServerList {
  const problems: string[] = [];
  const parsed: Unnamed[] = [];
  raw.forEach((value, i) => {
    const label = `automcode.servers, entry ${i + 1}`;
    const item = typeof value === 'string' ? { url: value } : value;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      problems.push(`${label} isn't an object like { "url": "…" }.`);
      return;
    }
    const o = item as Record<string, unknown>;
    const url = text(o.url);
    if (!url) {
      problems.push(`${label} has no "url".`);
      return;
    }
    const location = parseServerUrl(url);
    if ('error' in location) {
      problems.push(`${label}: ${location.error}`);
      return;
    }
    let style: ApiStyleSetting = 'auto';
    if (o.apiStyle !== undefined) {
      if ((API_STYLES as readonly unknown[]).includes(o.apiStyle)) style = o.apiStyle as ApiStyleSetting;
      else problems.push(`${label}: "apiStyle" must be one of ${API_STYLES.join(', ')}; detecting the API instead.`);
    }
    const contextWindow = clampNumber(o.contextWindow, 2048, 1_048_576);
    parsed.push({
      index: i,
      baseUrl: location.baseUrl,
      apiPrefix: location.apiPrefix,
      apiStyle: style !== 'auto' ? style : (location.style ?? 'auto'),
      styleFixed: style !== 'auto',
      model: text(o.model),
      contextWindow: contextWindow === undefined ? undefined : Math.round(contextWindow),
      temperature: clampNumber(o.temperature, 0, 2),
      wanted: text(o.name),
      port: new URL(location.baseUrl).port,
    });
  });

  // names set in the settings first, so a derived name never takes one of them
  const taken = new Set<string>();
  const names: (string | undefined)[] = parsed.map((p) => {
    if (!p.wanted) return undefined;
    if (taken.has(p.wanted.toLowerCase())) {
      problems.push(`Two servers are called "${p.wanted}"; the second one gets another name.`);
      return undefined;
    }
    taken.add(p.wanted.toLowerCase());
    return p.wanted;
  });
  const entries = parsed.map(({ wanted: _wanted, port, ...entry }, i) => {
    let name = names[i];
    if (!name) {
      name = uniqueName(nameFor(entry.baseUrl), port, taken);
      taken.add(name.toLowerCase());
    }
    return { name, ...entry };
  });
  return { entries, problems, source: 'servers' };
}

/** The servers to use: automcode.servers, else automcode.server.url, else nothing (discovery). */
export function readServers(config: ServerConfig): ServerList {
  if (config.servers.length > 0) return fromSettings(config.servers);
  const url = config.serverUrl.trim();
  if (!url) return { entries: [], problems: [], source: 'discover' };
  const location = parseServerUrl(url);
  if ('error' in location) return { entries: [], problems: [`automcode.server.url: ${location.error}`], source: 'url' };
  const fixed = config.apiStyle !== 'auto';
  return {
    entries: [
      {
        name: nameFor(location.baseUrl),
        baseUrl: location.baseUrl,
        apiPrefix: location.apiPrefix,
        apiStyle: fixed ? config.apiStyle : (location.style ?? 'auto'),
        styleFixed: fixed,
      },
    ],
    problems: [],
    source: 'url',
  };
}

/**
 * Hosts the network guard lets through: automcode.network.allowedHosts plus every configured
 * server. Both are machine-scoped settings, so a workspace can add neither.
 */
export function allowedHostsFor(s: ServerConfig & { allowedHosts: readonly string[] }): string[] {
  return [...s.allowedHosts, ...readServers(s).entries.map((e) => e.baseUrl)];
}

/** automcode.models: a server name or a model name per mode. */
export function readModeModels(raw: unknown): Partial<Record<Mode, string>> {
  const out: Partial<Record<Mode, string>> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const mode of MODES) {
    const v = text((raw as Record<string, unknown>)[mode]);
    if (v) out[mode] = v;
  }
  return out;
}

/** automcode.models.summary: the model or server name that writes summaries; empty for the chat's model. */
export function readSummaryModel(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return '';
  return text((raw as Record<string, unknown>).summary) ?? '';
}

// ---------- which model answers ----------

/** What choosing a model needs to know about a server. */
export interface ServerView {
  name: string;
  connected: boolean;
  /** the model its entry names */
  model?: string;
  models: readonly ModelInfo[];
  /** false when the server couldn't list its models */
  listed: boolean;
  /** automcode.hiddenModels: models AutomCode never picks by itself */
  hidden?: readonly string[];
}

export type Resolved = { ok: true; index: number; model: string } | { ok: false; problem: string };

const isCloud = (s: ServerView, id: string): boolean => s.models.some((m) => sameModel(m.id, id) && m.remote);

export const isHidden = (s: ServerView, id: string): boolean => s.hidden?.some((h) => sameModel(h, id)) === true;

/** What a server has to offer: the model its entry names comes first when the server doesn't list it. */
export function modelsOf(s: ServerView): readonly ModelInfo[] {
  if (!s.model || s.models.some((m) => m.id === s.model)) return s.models;
  return [{ id: s.model, remote: false, detail: 'set in automcode.servers' }, ...s.models];
}

/**
 * The model a server uses unless told otherwise: its entry's model, else the first local one it
 * lists that can chat, else the first local one (the guess that a model can't chat may be wrong).
 * A hidden model counts only if the entry names it.
 */
export function defaultModelOf(s: ServerView): string | undefined {
  if (s.model && !isCloud(s, s.model)) return s.model;
  const local = s.models.filter((m) => !m.remote && !isHidden(s, m.id));
  return (local.find((m) => m.chat !== false) ?? local[0])?.id;
}

/** The model a server offers when no setting names the server or the model: never a hidden one. */
function automaticModelOf(s: ServerView): string | undefined {
  return defaultModelOf(s.model && isHidden(s, s.model) ? { ...s, model: undefined } : s);
}

/**
 * Resolves a server name (that server's model) or a model name (the first connected server whose
 * entry names it, else the first that lists it, else one that can't list its models).
 */
export function resolveRef(ref: string, servers: readonly ServerView[]): Resolved {
  const want = ref.trim();
  const named = servers.findIndex((s) => s.name.toLowerCase() === want.toLowerCase());
  if (named >= 0) {
    const s = servers[named];
    if (!s.connected) return { ok: false, problem: `${s.name} isn't connected` };
    const model = defaultModelOf(s);
    return model ? { ok: true, index: named, model } : { ok: false, problem: `${s.name} has no model to use` };
  }
  const up = servers.flatMap((s, index) => (s.connected ? [{ s, index }] : []));
  const cloud = up.some(({ s }) => isCloud(s, want));
  const pick =
    up.find(({ s }) => s.model === want && !isCloud(s, want)) ??
    up.find(({ s }) => s.models.some((m) => sameModel(m.id, want) && !m.remote)) ??
    (cloud ? undefined : up.find(({ s }) => !s.listed));
  if (pick) return { ok: true, index: pick.index, model: want };
  if (cloud) return { ok: false, problem: `${want} runs in the cloud, and AutomCode won't use it` };
  return { ok: false, problem: up.length ? `no connected server has ${want}` : 'no server is connected' };
}

export interface RouteChoice {
  /** index into the servers */
  index: number;
  model: string;
  /** a mode's own model, different from the default */
  routed?: boolean;
  /** why this isn't the model the settings ask for */
  note?: string;
}

export interface RoutePlan {
  default?: RouteChoice;
  modes: Partial<Record<Mode, RouteChoice>>;
}

/** The default model (automcode.model, else the first server's) and the model of each mode. */
export function planRoutes(servers: readonly ServerView[], defaultRef: string, modeRefs: Partial<Record<Mode, string>>): RoutePlan {
  const where = (c: RouteChoice): string => (servers.length > 1 ? `${c.model} on ${servers[c.index].name}` : c.model);
  let def: RouteChoice | undefined;
  let missing: string | undefined;
  const ref = defaultRef.trim();
  if (ref) {
    const r = resolveRef(ref, servers);
    if (r.ok) def = { index: r.index, model: r.model };
    else missing = `The model "${ref}" isn't available: ${r.problem}.`;
  }
  if (!def) {
    // a server whose model can chat comes first: one that only offers an embedding model would fail every message
    const chats = (s: ServerView): boolean => {
      const id = automaticModelOf(s);
      return id !== undefined && (id === s.model || !s.models.some((m) => m.id === id && m.chat === false));
    };
    let index = servers.findIndex((s) => s.connected && chats(s));
    if (index < 0) index = servers.findIndex((s) => s.connected && automaticModelOf(s));
    if (index >= 0) {
      def = { index, model: automaticModelOf(servers[index]) as string };
      const notes = missing ? [`${missing} AutomCode uses ${where(def)} instead.`] : [];
      if (!chats(servers[index])) notes.push(`${def.model} looks like an embedding model, which can't chat. Load a chat model, or name one in automcode.model.`);
      if (notes.length) def.note = notes.join(' ');
    }
  }
  const modes: Partial<Record<Mode, RouteChoice>> = {};
  for (const mode of MODES) {
    const want = modeRefs[mode]?.trim();
    if (!want) {
      if (def) modes[mode] = def;
      continue;
    }
    const r = resolveRef(want, servers);
    if (r.ok) {
      modes[mode] = def && def.index === r.index && def.model === r.model ? def : { index: r.index, model: r.model, routed: true };
    } else if (def) {
      modes[mode] = { ...def, note: `${MODE_LABEL[mode]} mode is set to "${want}", which isn't available: ${r.problem}. It uses ${where(def)} instead.` };
    }
  }
  return { default: def, modes };
}
