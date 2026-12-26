/**
 * The only module in AutomCode that opens network connections.
 * scripts/check-network.mjs fails `npm test` if any other file does.
 *
 * Rules (ARCHITECTURE.md, section 7):
 * - loopback (localhost, 127/8, ::1, 0.0.0.0): always allowed, http or https
 * - LAN (private ranges, *.local, single-label names): only when allowlisted
 * - anything else: only when allowlisted AND https
 */

export type HostKind = 'loopback' | 'lan' | 'remote';

export interface GuardDecision {
  ok: boolean;
  kind: HostKind;
  /** host[:port] as written in the URL */
  host: string;
  reason?: string;
}

export class NetworkBlockedError extends Error {
  constructor(message: string, readonly url: string) {
    super(message);
    this.name = 'NetworkBlockedError';
  }
}

export type NetFetch = (url: string, init?: RequestInit) => Promise<Response>;

const LAN_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal'];
const MAX_REDIRECTS = 3;

function parseIPv4(host: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : undefined;
}

function classifyIPv4([a, b]: number[]): HostKind {
  if (a === 127 || (a === 0 && b === 0)) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
    return 'lan';
  }
  return 'remote';
}

/** IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:7f00:1) to its IPv4 parts. */
function mappedIPv4(v6: string): number[] | undefined {
  const rest = v6.slice('::ffff:'.length);
  const dotted = parseIPv4(rest);
  if (dotted) return dotted;
  const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!m) return undefined;
  const hi = parseInt(m[1], 16);
  const lo = parseInt(m[2], 16);
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

/** Classifies a URL hostname as returned by `new URL(...).hostname`. */
export function classifyHost(hostname: string): HostKind {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);

  if (h === 'localhost' || h === '::1' || h === '::') return 'loopback';

  const v4 = parseIPv4(h);
  if (v4) return classifyIPv4(v4);

  if (h.includes(':')) {
    if (h.startsWith('::ffff:')) {
      const mapped = mappedIPv4(h);
      return mapped ? classifyIPv4(mapped) : 'remote';
    }
    if (/^f[cd][0-9a-f]{0,2}:/.test(h)) return 'lan'; // fc00::/7 unique local
    if (/^fe[89ab][0-9a-f]?:/.test(h)) return 'lan'; // fe80::/10 link local
    return 'remote';
  }

  if (!h.includes('.') || LAN_SUFFIXES.some((s) => h.endsWith(s))) return 'lan';
  return 'remote';
}

function defaultPort(protocol: string): string {
  return protocol === 'https:' ? '443' : '80';
}

/**
 * True if the URL's host is in the allowlist. An entry may be `host`, `host:port`
 * or a full URL. `host` alone allows every port of that host; a full URL without a port means
 * the default port of http or https.
 */
export function isAllowlisted(url: URL, allowedHosts: readonly string[]): boolean {
  const hostname = url.hostname.toLowerCase();
  const port = url.port || defaultPort(url.protocol);
  for (const raw of allowedHosts) {
    const entry = raw.trim();
    if (!entry) continue;
    let parsed: URL;
    try {
      parsed = new URL(entry.includes('://') ? entry : `http://${entry}`);
    } catch {
      continue;
    }
    if (parsed.hostname.toLowerCase() !== hostname) continue;
    // the URL class drops a default port, so the port of `host:80` is read from the text
    const written = /:(\d+)$/.exec(entry.replace(/[/?#].*$/, ''))?.[1];
    const entryPort = entry.includes('://') ? parsed.port || defaultPort(parsed.protocol) : written;
    if (!entryPort || Number(entryPort) === Number(port)) return true;
  }
  return false;
}

export function checkUrl(input: string | URL, allowedHosts: readonly string[]): GuardDecision {
  let url: URL;
  try {
    url = typeof input === 'string' ? new URL(input) : input;
  } catch {
    return { ok: false, kind: 'remote', host: String(input), reason: `"${String(input)}" isn't a valid URL.` };
  }
  const kind = classifyHost(url.hostname);
  const host = url.host;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, kind, host, reason: `Only http and https are allowed, not ${url.protocol}` };
  }
  if (kind === 'loopback') return { ok: true, kind, host };
  if (!isAllowlisted(url, allowedHosts)) {
    return {
      ok: false,
      kind,
      host,
      reason: `${host} isn't a configured server or in automcode.network.allowedHosts, so AutomCode won't contact it.`,
    };
  }
  if (kind === 'remote' && url.protocol !== 'https:') {
    return { ok: false, kind, host, reason: `${host} is a public host, and public hosts need https.` };
  }
  return { ok: true, kind, host };
}

/**
 * Creates the guarded fetch used by every provider and link read. Redirects are followed by hand,
 * so each hop is checked against the same rules, and only on the first address's host and port
 * (http to https on the default ports counts as the same), never from https back to http: an LLM
 * request carries the API key and the prompt, and each hop would receive both.
 */
export function createGuardedFetch(allowedHosts: () => readonly string[]): NetFetch {
  return async (input, init = {}) => {
    const first = new URL(input);
    let current = first;
    let method = (init.method ?? 'GET').toUpperCase();
    let body = init.body;
    for (let hop = 0; ; hop++) {
      const decision = checkUrl(current, allowedHosts());
      if (!decision.ok) throw new NetworkBlockedError(decision.reason ?? 'Blocked.', current.href);
      const res = await fetch(current, { ...init, method, body, redirect: 'manual' });
      const location = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !location) return res;
      await res.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects from ${input}.`);
      const next = new URL(location, current);
      if (next.host !== first.host) {
        throw new NetworkBlockedError(`${first.host} redirects to ${next.host}. AutomCode only contacts the address you gave; use that address instead.`, next.href);
      }
      if (current.protocol === 'https:' && next.protocol === 'http:') {
        throw new NetworkBlockedError(`${first.host} redirects from https to http, so the request would travel without encryption. AutomCode doesn't follow it.`, next.href);
      }
      current = next;
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
    }
  };
}

/** Takes the ways into a network from the thread that calls this. The one that reads documents has no use for them (documents/worker.ts). */
export function closeNetwork(): void {
  for (const name of ['fetch', 'Request', 'WebSocket', 'EventSource', 'XMLHttpRequest']) Reflect.deleteProperty(globalThis, name);
}
