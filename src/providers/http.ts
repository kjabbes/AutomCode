import { NetFetch, NetworkBlockedError } from '../net/guard';
import { readLines } from './stream';
import { ProviderError, StreamEvent } from './types';

/** Thrown when the caller's own AbortSignal fired (the user pressed Stop). */
export class AbortedError extends Error {
  constructor() {
    super('Stopped.');
    this.name = 'AbortedError';
  }
}

export function joinUrl(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path;
}

/** Accepts "host:port", "http://host:port/", ".../v1" and returns "http://host:port". */
export function normalizeBaseUrl(url: string): string {
  let u = url.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `http://${u}`;
  u = u.replace(/\/+$/, '');
  if (u.toLowerCase().endsWith('/v1')) u = u.slice(0, -3);
  return u.replace(/\/+$/, '');
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function errorCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.cause?.code ?? err?.code;
}

/** Turns fetch failures into messages a person can act on. */
export function toProviderError(e: unknown, url: string, timedOut: boolean, idleMs: number): Error {
  if (e instanceof ProviderError || e instanceof AbortedError) return e;
  if (e instanceof NetworkBlockedError) return new ProviderError(e.message, 'blocked');
  if (timedOut) {
    return new ProviderError(
      `No reply from ${hostOf(url)} for ${Math.round(idleMs / 1000)} s. A model that's still loading can take longer; raise automcode.timeoutSec if needed.`,
      'timeout',
    );
  }
  const code = errorCode(e);
  const host = hostOf(url);
  switch (code) {
    case 'ECONNREFUSED':
      return new ProviderError(`Couldn't connect to ${host}. Is the server running?`, 'unreachable');
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new ProviderError(`Couldn't find ${host}. Check the server address.`, 'unreachable');
    case 'ECONNRESET':
    case 'UND_ERR_SOCKET':
    case 'EPIPE':
      return new ProviderError(`${host} closed the connection.`, 'unreachable');
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'ETIMEDOUT':
      return new ProviderError(`Connecting to ${host} timed out.`, 'unreachable');
  }
  if (e instanceof Error && e.name === 'TimeoutError') {
    return new ProviderError(`${host} didn't answer in time.`, 'timeout');
  }
  const cause = (e as { cause?: { message?: unknown } })?.cause?.message;
  if (cause === 'bad port') {
    return new ProviderError(`${host} uses a reserved port that VS Code won't connect to. Run the server on another port.`, 'unreachable');
  }
  const message = e instanceof Error ? e.message : String(e);
  if (message !== 'fetch failed') return new ProviderError(message, 'unreachable');
  return new ProviderError(typeof cause === 'string' && cause ? `Couldn't reach ${host}: ${cause}.` : `Couldn't reach ${host}.`, 'unreachable');
}

/** Extracts the error text from typical JSON error bodies. */
function errorText(body: string): string {
  try {
    const json = JSON.parse(body) as { error?: unknown; message?: unknown; detail?: unknown };
    const err = json.error;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
      return (err as { message: string }).message;
    }
    if (typeof json.message === 'string') return json.message;
    if (typeof json.detail === 'string') return json.detail;
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 300);
}

export async function httpError(res: Response): Promise<ProviderError> {
  const body = await res.text().catch(() => '');
  const detail = errorText(body);
  const status = res.status;
  if (status === 401 || status === 403) {
    return new ProviderError(
      `The server refused access (${status}). If it needs a key, run "AutomCode: Set API Key".`,
      'http',
      status,
    );
  }
  const suffix = detail ? `: ${detail}` : '';
  return new ProviderError(`The server answered ${status}${suffix}`, 'http', status);
}

export interface JsonRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
}

export async function requestJson<T>(net: NetFetch, url: string, req: JsonRequest = {}): Promise<T> {
  let res: Response;
  try {
    res = await net(url, {
      method: req.method ?? 'GET',
      headers: req.body === undefined ? req.headers : { 'content-type': 'application/json', ...req.headers },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: req.signal,
    });
  } catch (e) {
    throw toProviderError(e, url, false, 0);
  }
  if (!res.ok) throw await httpError(res);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ProviderError(`${hostOf(url)} sent something that isn't JSON.`, 'protocol');
  }
}

export interface StreamRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  idleMs: number;
}

/**
 * POSTs JSON and yields the response line by line. Gives up when no line arrives
 * for `idleMs`. Throws AbortedError when `signal` fires, ProviderError otherwise.
 */
export async function* streamLines(net: NetFetch, req: StreamRequest): AsyncGenerator<string> {
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bump = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), req.idleMs);
  };
  const signal = AbortSignal.any([req.signal, idle.signal]);
  const fail = (e: unknown): Error =>
    req.signal.aborted ? new AbortedError() : toProviderError(e, req.url, idle.signal.aborted, req.idleMs);

  bump();
  try {
    let res: Response;
    try {
      res = await net(req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...req.headers },
        body: JSON.stringify(req.body),
        signal,
      });
    } catch (e) {
      throw fail(e);
    }
    if (!res.ok) throw await httpError(res);
    if (!res.body) throw new ProviderError('The server sent an empty reply.', 'protocol');
    try {
      for await (const line of readLines(res.body)) {
        bump();
        yield line;
      }
    } catch (e) {
      throw fail(e);
    }
    if (req.signal.aborted) throw new AbortedError();
  } finally {
    clearTimeout(timer);
  }
}

/** Wraps a provider's raw event stream so it ends with exactly one `done` event and never throws. */
export async function* finish(events: AsyncGenerator<StreamEvent>, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  try {
    for await (const ev of events) {
      yield ev;
      if (ev.type === 'done') return;
    }
    yield { type: 'done', reason: signal.aborted ? 'aborted' : 'stop' };
  } catch (e) {
    if (signal.aborted || e instanceof AbortedError) {
      yield { type: 'done', reason: 'aborted' };
      return;
    }
    yield { type: 'done', reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}
