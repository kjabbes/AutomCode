import { setTimeout as pause } from 'node:timers/promises';
import { NetFetch, NetworkBlockedError } from '../net/guard';
import { maskedLine, maskSecrets } from '../secrets/filter';
import { loopIn } from '../shared/text';
import { readLines } from './stream';
import { isBusy, objectOf, ProviderError, REPEATED, repeatsAt, ServerEvent, StreamEvent, textOf } from './types';

export function joinUrl(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path;
}

export function hostOf(url: string): string {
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
  if (e instanceof ProviderError) return e;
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
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
      // Node's fetch ends any silence after five minutes, whatever automcode.timeoutSec says
      return new ProviderError(
        `No reply from ${host} for 5 minutes, the longest AutomCode can wait. The server may still be loading the model or reading a long prompt: try again, or use a smaller model or context.`,
        'timeout',
      );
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

/** The error text of typical JSON error bodies. Some servers repeat a part of the request in it, so it is masked at once, and before it is cut. */
function errorText(body: string): string {
  try {
    const json = objectOf(JSON.parse(body));
    const text = textOf(json?.error) ?? textOf(objectOf(json?.error)?.message) ?? textOf(json?.message) ?? textOf(json?.detail);
    if (text !== undefined) return maskSecrets(text).text;
  } catch {
    // not JSON
  }
  return maskedLine(body, 300);
}

/**
 * What the answer of a busy server says about asking again: a number of seconds or a date. OpenAI and Anthropic also say
 * when that can't help. A 0 or a date that is over is no word about it: asked at once, the server is as busy as before.
 */
function retryAfter(headers: Headers): number | undefined {
  if (headers.get('x-should-retry') === 'false') return Infinity;
  const said = headers.get('retry-after')?.trim() ?? '';
  const seconds = /^[\d.]+$/.test(said) ? Number(said) : Math.ceil((Date.parse(said) - Date.now()) / 1000);
  return seconds > 0 ? seconds : undefined;
}

/** `sent`: the fields of the request that the server refused. */
export async function httpError(res: Response, sent?: readonly string[]): Promise<ProviderError> {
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
  return new ProviderError(`The server answered ${status}${suffix}`, 'http', status, sent, retryAfter(res.headers));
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

/**
 * What goes to a server as JSON. A text that was cut in the middle of an emoji ends in half of one, which becomes "�" here: llama.cpp
 * refuses the whole request for it, and with that text in the chat each one after it too.
 */
export const jsonOf = (body: unknown): string => JSON.stringify(body, (_key, value: unknown) => (typeof value === 'string' ? value.toWellFormed() : value));

export interface StreamRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal;
  idleMs: number;
}

/**
 * POSTs JSON and yields the response line by line. Gives up when no line arrives for `idleMs`, or for
 * three times that before the first line: the server may still be loading the model and reading the
 * prompt. Node's fetch gives up after five minutes in any case. Callers tell a Stop by their own `signal`.
 */
export async function* streamLines(net: NetFetch, req: StreamRequest): AsyncGenerator<string> {
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = req.idleMs * 3;
  const bump = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), wait);
  };
  const signal = AbortSignal.any([req.signal, idle.signal]);
  const fail = (e: unknown): Error => toProviderError(e, req.url, idle.signal.aborted, wait);

  bump();
  try {
    let res: Response;
    try {
      res = await net(req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...req.headers },
        body: jsonOf(req.body),
        signal,
      });
    } catch (e) {
      throw fail(e);
    }
    if (!res.ok) throw await httpError(res, Object.keys(req.body));
    if (!res.body) throw new ProviderError('The server sent an empty reply.', 'protocol');
    try {
      for await (const line of readLines(res.body)) {
        wait = req.idleMs;
        bump();
        yield line;
      }
    } catch (e) {
      throw fail(e);
    }
    if (req.signal.aborted) throw new Error('Stopped.');
  } finally {
    clearTimeout(timer);
  }
}

/** Seconds before a busy server is asked again, when it doesn't say. Together they are almost a minute, the span that most limits count by. */
const PAUSES = [2, 5, 15, 30];
/** A server that wants a longer pause than this isn't asked again by itself. */
const LONGEST_PAUSE = 60;

/** In how many seconds the same request goes to a busy server again. Undefined: no more, or it isn't busy. `asked`: how often it was asked again already. */
export function pauseFor(e: unknown, asked: number): number | undefined {
  if (!isBusy(e) || asked >= PAUSES.length) return undefined;
  const seconds = e.retryAfter ?? PAUSES[asked];
  return seconds <= LONGEST_PAUSE ? seconds : undefined;
}

/**
 * Wraps a provider's raw event stream so it ends with exactly one `done` event and never throws. While the server is busy,
 * `ask` sends the same request again after a pause, unless a part of the reply is there already. A reply that only repeats
 * itself is ended: small models can go on like that until the output limit, for many minutes.
 */
export async function* finish(ask: () => AsyncGenerator<ServerEvent>, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  for (let asked = 0; ; asked++) {
    let begun = false;
    const said = { text: '', thought: '' };
    try {
      for await (const ev of ask()) {
        begun = true;
        if (ev.type === 'done') {
          // where the context is small, the server's own limit comes first
          const keep = ev.reason === 'length' && !ev.message ? loopIn(said.text, 2000) : undefined;
          yield keep === undefined ? ev : { ...ev, message: REPEATED, keep };
          return;
        }
        if (ev.type !== 'thought') yield ev;
        if (ev.type !== 'thought' && ev.type !== 'text') continue;
        said[ev.type] += ev.delta;
        const keep = repeatsAt(said[ev.type], ev.delta.length);
        if (keep === undefined) continue;
        yield { type: 'done', reason: 'length', message: REPEATED, ...(ev.type === 'text' ? { keep } : {}) };
        return; // this closes the connection, and the server stops
      }
      yield { type: 'done', reason: signal.aborted ? 'aborted' : 'stop' };
      return;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const seconds = begun || signal.aborted ? undefined : pauseFor(e, asked);
      if (seconds !== undefined) {
        yield { type: 'waiting', message: `${message.replace(/(?<![.\s])[.\s]+$/, '')}. AutomCode asks again in ${Math.ceil(seconds)} s.` };
        await pause(seconds * 1000, undefined, { signal }).catch(() => undefined); // Stop ends it
        if (!signal.aborted) {
          yield { type: 'waiting' };
          continue;
        }
      }
      yield signal.aborted ? { type: 'done', reason: 'aborted' } : { type: 'done', reason: 'error', message, cause: e, ...(e instanceof ProviderError ? { code: e.code } : {}) };
      return;
    }
  }
}
