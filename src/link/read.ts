/**
 * Reads one link: a single GET through the network guard, with a timeout, a size limit and no
 * credentials. The guard follows redirects only on the same host, so a link can't lead to
 * another host. What the answer is (an API description, a web page, a text) is decided by
 * link/classify.ts.
 */
import { NetFetch, NetworkBlockedError } from '../net/guard';

/** The largest answer read. A bigger one is refused, not cut. */
export const MAX_LINK_BYTES = 10 * 1024 * 1024;
export const LINK_TIMEOUT_MS = 20_000;
/** Links read from one message; the rest are left out. */
export const MAX_LINKS_PER_MESSAGE = 3;
/** Links kept in one chat; a New chat clears them. */
export const MAX_LINKS_PER_CHAT = 8;

export type LinkRead = { ok: true; text: string; bytes: number; contentType: string } | { ok: false; error: string; stopped?: boolean };

const fail = (error: string): LinkRead => ({ ok: false, error });

const sizeWords = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.round(bytes / 1024)} KB`);

/** What a binary answer is, when AutomCode doesn't read it: images, audio, video, PDFs, archives. */
export function refuseBinary(type: string): string | undefined {
  const what = type.startsWith('image/')
    ? 'an image'
    : type.startsWith('audio/')
      ? 'an audio file'
      : type.startsWith('video/')
        ? 'a video'
        : type === 'application/pdf'
          ? 'a PDF'
          : /zip|gzip|tar|rar|7z|x-bzip|font/.test(type)
            ? 'an archive or a font'
            : undefined;
  if (!what) return undefined;
  const hint = what === 'a PDF' ? ' Copy the text you need into the chat instead.' : what === 'an image' ? ' To show it to the model, save it and attach it.' : '';
  return `This link is ${what}. AutomCode reads web pages, text documents and JSON.${hint}`;
}

const ACCEPT = 'text/html,application/xhtml+xml,application/json;q=0.9,text/markdown;q=0.8,text/plain;q=0.7,*/*;q=0.1';

/** The text of a link. Stop ends the read at once; the timeout and the size limit end it with a reason. */
export async function readLink(
  get: NetFetch,
  link: URL,
  signal: AbortSignal,
  opts: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<LinkRead> {
  if (signal.aborted) return { ok: false, error: 'Stopped.', stopped: true };
  const maxBytes = opts.maxBytes ?? MAX_LINK_BYTES;
  const timeoutMs = opts.timeoutMs ?? LINK_TIMEOUT_MS;
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), timeoutMs);
  const stop = (): void => timer.abort();
  signal.addEventListener('abort', stop, { once: true });
  const tooLarge = `The answer is larger than ${sizeWords(maxBytes)}, so AutomCode doesn't read it.`;
  try {
    const res = await get(link.href, {
      method: 'GET',
      headers: { accept: ACCEPT },
      signal: timer.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 401 || res.status === 403) {
        return fail(`The server answered ${res.status}: the page needs a login or an API key. AutomCode doesn't send keys for links.`);
      }
      return fail(`The server answered ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`);
    }
    const header = res.headers.get('content-type') ?? '';
    const contentType = header.split(';')[0].trim().toLowerCase();
    const refusal = refuseBinary(contentType);
    if (refusal) {
      await res.body?.cancel().catch(() => undefined);
      return fail(refusal);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return fail(tooLarge);
    }
    const data = await readCapped(res, maxBytes);
    if (!data) return fail(tooLarge);
    return { ok: true, text: decodeBody(data, header), bytes: data.byteLength, contentType };
  } catch (e) {
    if (signal.aborted) return { ok: false, error: 'Stopped.', stopped: true };
    if (e instanceof NetworkBlockedError) return fail(e.message);
    if (timer.signal.aborted) return fail("The server didn't answer in time.");
    return fail(`Couldn't read ${link.host}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}

/** The text of a body in the encoding its header names, or an HTML page itself near its start; else UTF-8. */
function decodeBody(data: Uint8Array, header: string): string {
  const named = /charset\s*=\s*["']?([\w-]+)/i;
  const label = named.exec(header)?.[1] ?? /<meta\s[^>]*?charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(data.subarray(0, 1024)))?.[1];
  try {
    return new TextDecoder(label).decode(data);
  } catch {
    return new TextDecoder().decode(data);
  }
}

/** The body up to `max` bytes, or undefined when it is larger. */
async function readCapped(res: Response, max: number): Promise<Uint8Array | undefined> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

const count = (text: string, char: string): number => text.split(char).length - 1;

/** A link without the punctuation after it. A closing bracket stays when it was opened inside the link: Foo_(bar). */
function trimLink(raw: string): string {
  // how many closing brackets were never opened, per kind
  const extra = new Map(['()', '[]', '{}'].map(([open, close]) => [close, count(raw, close) - count(raw, open)]));
  let end = raw.length;
  for (; end > 0; end--) {
    const last = raw[end - 1];
    const unopened = extra.get(last);
    if (unopened === undefined ? !/[.,;:!?]/.test(last) : unopened <= 0) break;
    if (unopened !== undefined) extra.set(last, unopened - 1);
  }
  return raw.slice(0, end);
}

/** The address a link is read and kept by: without its #part, which only the reader's browser uses. */
export function pageAddress(link: URL): URL {
  const page = new URL(link.href);
  page.hash = '';
  return page;
}

/** The http and https links in a text, normalized by the URL class, in the order they appear. */
export function linksIn(text: string): string[] {
  const seen = new Set<string>();
  // in Markdown, the next link can stand right behind one: [a](https://a.example)[b](https://b.example)
  for (const m of text.matchAll(/https?:\/\/(?:(?!\)\[)[^\s<>"'`])+/gi)) {
    try {
      seen.add(pageAddress(new URL(trimLink(m[0]))).href);
    } catch {
      // not a link
    }
  }
  return [...seen];
}
