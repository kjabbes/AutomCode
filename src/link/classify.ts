/**
 * Decides what a link holds, from its content type and its text: an API description or another
 * JSON answer (api/), a web page (page/html.ts), or a plain text or Markdown document.
 */
import { parseApiDocument } from '../api/parse';
import type { LoadedApi } from '../api/types';
import { htmlToText } from '../page/html';
import { LoadedPage, makePage } from '../page/page';

export type LoadedLink = { kind: 'api'; api: LoadedApi } | { kind: 'page'; page: LoadedPage };

export type Classified = { ok: true; loaded: LoadedLink } | { ok: false; error: string };

/** The file name at the end of a link, for a text document without a title. */
function fileName(link: URL): string {
  const last = link.pathname.split('/').filter(Boolean).pop() ?? link.host;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export function classifyLink(text: string, contentType: string, link: URL, bytes: number): Classified {
  const type = contentType.split(';')[0].trim().toLowerCase();
  const body = text.replace(/^\uFEFF/, '');
  const start = body.trimStart();
  if (/\u0000/.test(body.slice(0, 4000))) {
    return { ok: false, error: 'This link holds binary data. AutomCode reads web pages, text documents and JSON.' };
  }

  // JSON: an OpenAPI or Swagger description, or any other JSON answer
  const looksJson = /^[[{]/.test(start);
  if (type.includes('json') || (looksJson && !type.includes('html'))) {
    const api = parseApiDocument(body, link.href, bytes);
    if (api.ok) return { ok: true, loaded: { kind: 'api', api: api.api } };
    if (type.includes('json') || looksJson) return { ok: false, error: api.error };
  }

  // HTML, and XML that carries a page: read the page
  if (type.includes('html') || type.includes('xml') || start.startsWith('<')) {
    const doc = htmlToText(body, link.href);
    const page = makePage({
      link: link.href,
      format: 'html',
      title: doc.title,
      description: doc.description,
      text: doc.text,
      bytes,
      fallbackTitle: link.host,
    });
    return { ok: true, loaded: { kind: 'page', page } };
  }

  // anything else is taken as text: a Markdown or plain text document
  const page = makePage({
    link: link.href,
    format: 'text',
    text: body.replace(/\r\n?/g, '\n'),
    bytes,
    fallbackTitle: fileName(link),
  });
  return { ok: true, loaded: { kind: 'page', page } };
}
