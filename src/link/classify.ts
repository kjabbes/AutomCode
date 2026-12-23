/**
 * Decides what a link holds, from its content type and its text: an OpenAPI or Swagger description
 * (api/), a web page (page/html.ts), or a text document such as Markdown, plain text, YAML or other JSON.
 */
import { apiFrom } from '../api/parse';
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

/** A Markdown, plain text or JSON document, read as it is. */
function textPage(body: string, link: URL): LoadedLink {
  return { kind: 'page', page: makePage({ link: link.href, format: 'text', text: body.replace(/\r\n?/g, '\n'), fallbackTitle: fileName(link) }) };
}

export function classifyLink(text: string, contentType: string, link: URL, bytes: number): Classified {
  const type = contentType.split(';')[0].trim().toLowerCase();
  const body = text.replace(/^\uFEFF/, '');
  const start = body.trimStart();
  if (/\u0000/.test(body.slice(0, 4000))) {
    return { ok: false, error: 'This link holds binary data. AutomCode reads web pages, text documents and JSON.' };
  }

  // JSON: an OpenAPI or Swagger description is an API; any other JSON is read as a text document.
  // application/json and …+json say JSON; NDJSON and JSON Lines don't, so they are read as text.
  const saysJson = /\bjson$/.test(type);
  if (saysJson || /^[[{]/.test(start)) {
    let doc: unknown;
    try {
      doc = JSON.parse(body);
    } catch {
      // a Markdown text can start with [ too, so only the type makes this an error; the parser's
      // message is left out, as it can quote the text
      if (saysJson) return { ok: false, error: "The server says this link is JSON, but its text isn't valid JSON." };
    }
    // JSON.parse never gives undefined, so this is JSON
    if (doc !== undefined) {
      const api = apiFrom(doc, link.href, bytes);
      return { ok: true, loaded: api ? { kind: 'api', api } : textPage(body, link) };
    }
  }

  // HTML, and XML that carries a page. Under a text/* type only <!doctype html> or <html> make a page,
  // so a Markdown README that opens with <p align="center"> stays Markdown.
  const tagFirst = start.startsWith('<') && (!type.startsWith('text/') || /^<(?:!doctype\s+html|html)\b/i.test(start));
  if (type.includes('html') || type.includes('xml') || tagFirst) {
    const doc = htmlToText(body, link.href);
    const page = makePage({ link: link.href, format: 'html', title: doc.title, description: doc.description, text: doc.text, fallbackTitle: link.host });
    return { ok: true, loaded: { kind: 'page', page } };
  }

  // anything else is taken as text: a Markdown or plain text document
  return { ok: true, loaded: textPage(body, link) };
}
