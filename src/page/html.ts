/**
 * Reads the HTML of a web page into text the model can use: headings as #, paragraphs, lists,
 * links as [text](address), inline code in backticks, code blocks fenced with their language,
 * and tables with a line for each row and | between its cells. Navigation, footers, forms, scripts
 * and styles are left out, and the main part of the page (main, article or role="main") is used when
 * it has enough text.
 *
 * This is a tokenizer, not a full HTML parser, and it is plain code: it never runs scripts and it
 * loads nothing. Broken markup is read as well as it can be; nothing here throws on bad input.
 */

import { again, joinLines, LONG_ROW, whole } from '../documents/text';
import { oneLine } from '../shared/text';

export interface HtmlText {
  title?: string;
  description?: string;
  text: string;
}

/** HTML's names for the characters 160 to 255, in order. Their case counts: &Uuml; is Ü, &uuml; is ü. */
const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';

const NAMED = new Map<string, string>([
  ...LATIN1.split(' ').map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
  ['nbsp', ' '],
  ['shy', ''],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['trade', '™'],
  ['mdash', '—'],
  ['ndash', '–'],
  ['hellip', '…'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['ldquo', '“'],
  ['rdquo', '”'],
  ['bull', '•'],
  ['larr', '←'],
  ['rarr', '→'],
  ['euro', '€'],
]);

/** Decodes the character references of a text: &amp; &#39; &#x2014; and the common named ones. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+\d*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED.get(body) ?? NAMED.get(body.toLowerCase()) ?? whole;
  });
}

/** Elements whose content is not for the reader: scripts and styles, and the page's own chrome. */
const SKIP = new Set([
  'head',
  'nav',
  'footer',
  'aside',
  'form',
  'button',
  'select',
  'dialog',
  'svg',
  'iframe',
  'canvas',
  'object',
  'video',
  'audio',
  'noscript',
  'template',
  'script',
  'style',
  'textarea',
]);
/** Raw text: the content is skipped up to the closing tag, without reading any markup inside. */
const RAW = new Set(['script', 'style', 'noscript', 'template', 'textarea']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const MAIN = new Set(['main', 'article']);
/** Elements that end a paragraph. */
const BLOCK = new Set([
  'address',
  'blockquote',
  'caption',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'header',
  'li',
  'main',
  'ol',
  'p',
  'section',
  'summary',
  'table',
  'tbody',
  'thead',
  'tfoot',
  'tr',
  'ul',
  'article',
]);
/** The main part must have at least this much text to be used alone. */
const MAIN_MIN_CHARS = 200;

interface Open {
  name: string;
  /** an element whose content is skipped, or in one */
  skip: boolean;
  /** main, article or role="main", or in one */
  main: boolean;
  /** the address of a link, when its text is kept */
  href?: string;
  /** the piece of the paragraph where the link's text starts */
  at: number;
  /** a flush happened after the link opened: its text can't be rewritten */
  flushes: number;
  /** a code element outside a code block: closes with a backtick */
  code?: boolean;
  /** the level of a heading */
  heading?: number;
}

interface Block {
  text: string;
  main: boolean;
}

// Behind a name nothing gives a part of it back: otherwise a very long word behind a < would take seconds
const START = /<([a-zA-Z][\w:-]*)(?![\w:-])((?:[^>"']|"[^"]{0,4000}"|'[^']{0,4000}'){0,400})>/y;
// for quotes that don't fit. It ends at the next <: otherwise many < without an end would take seconds
const START_LOOSE = /<([a-zA-Z][\w:-]*)(?![\w:-])([^<>]{0,4000})>/y;
const END = /<\/([a-zA-Z][\w:-]*)[^>]{0,400}>/y;

function matchAt(re: RegExp, s: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(s);
}

function parseAttrs(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of raw.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    out.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** The language of a code block: class="language-ts" or "lang-ts". */
function languageOf(attrs: Map<string, string>): string {
  const m = /\b(?:language|lang)-([\w+#.-]+)/.exec(attrs.get('class') ?? '');
  return m ? m[1] : '';
}

/** An address a link can point to; fragments, scripts and mail links are not followed. */
function absoluteLink(href: string, base: string): string | undefined {
  const h = href.trim();
  if (!h || h.startsWith('#') || /^(javascript|mailto|tel|data):/i.test(h)) return undefined;
  try {
    const url = new URL(h, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Joins blocks with a blank line, except list items, which stay together. */
function joinBlocks(parts: string[]): string {
  const endsWithItem = (p = ''): boolean => p.startsWith('- ', p.lastIndexOf('\n') + 1);
  return parts.map((p, i) => (p.startsWith('- ') && endsWithItem(parts[i - 1]) ? '\n' : '\n\n') + p).join('').slice(2);
}

export function htmlToText(input: string, base: string): HtmlText {
  const html = input.replace(/\r\n?/g, '\n');
  // to look for end tags. In lower case, İ would be two characters, and all places behind it would move
  const lower = html.replace(/İ/g, 'i').toLowerCase();
  const stack: Open[] = [];
  const blocks: Block[] = [];
  /** The paragraph in pieces: as one text, it would be copied for each look at its end. */
  let para: string[] = [];
  let flushes = 0;
  let title: string | undefined;
  let description: string | undefined;
  let pre: { lang: string; text: string } | undefined;
  /** The cells of the open row: how many columns each one takes, and how many rows. */
  let sizes: { columns: number; rows: number }[] = [];
  /** The cells above that reach into the next rows, by their column, and into how many. */
  const above = new Map<number, { text: string; rows: number }>();
  let repeated = 0;
  /** A cell can ask for a thousand rows, and a small page for millions of cells. */
  const mayRepeat = (): boolean => repeated++ < 1000 + html.length / 10;
  /** Where the blocks of the open row begin. Nothing for a row that holds a page together: its text stays as it is. */
  let row: number | undefined;

  const inSkip = (): boolean => stack.at(-1)?.skip ?? false;
  const inMain = (): boolean => stack.at(-1)?.main ?? false;

  const flush = (): void => {
    flushes++;
    const t = para
      .join('')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    para = [];
    if (t && t !== '-') blocks.push({ text: t, main: inMain() });
  };

  const addText = (raw: string): void => {
    if (inSkip()) return;
    if (pre) {
      pre.text += decodeEntities(raw);
      return;
    }
    let s = decodeEntities(raw).replace(/\s+/g, ' ');
    // one space between inline pieces, none at the start of a paragraph
    if (/^ /.test(s) && /^$|[ \n]$/.test(para.at(-1) ?? '')) s = s.slice(1);
    if (s) para.push(s);
  };

  const closePre = (): void => {
    if (!pre) return;
    const body = pre.text.replace(/^\n+/, '').trimEnd();
    if (body) blocks.push({ text: `\`\`\`${pre.lang}\n${body}\n\`\`\``, main: inMain() });
    pre = undefined;
  };

  /** The cells of a row with a text for each column, as in a Word document: a cell over several rows or columns repeats its own. */
  const spread = (cells: string[]): string[] => {
    // a text with a bar of its own looks like two cells
    if (cells.length !== sizes.length) above.clear();
    // and a title over the whole table stands there once
    if (cells.length !== sizes.length || (cells.length === 1 && above.size === 0)) return cells;
    const all: string[] = [];
    const fromAbove = (): void => {
      for (let cell; (cell = above.get(all.length)) && mayRepeat(); all.push(again(cell.text))) {
        if (--cell.rows === 0) above.delete(all.length);
      }
    };
    cells.forEach((text, i) => {
      fromAbove();
      const { columns, rows } = sizes[i];
      for (let k = 0; k === 0 || (k < columns && mayRepeat()); k++) {
        if (rows > 1) above.set(all.length, { text, rows: rows - 1 });
        else above.delete(all.length);
        all.push(k === 0 ? text : again(text));
      }
    });
    fromAbove();
    return all;
  };

  /** Puts a row of data together again, as in a Word document: timeout | int | 30, with " / " between the lines of a cell. */
  const endRow = (): void => {
    if (row === undefined) return;
    const parts = blocks.slice(row);
    row = undefined;
    // next to a paragraph, the bar between two cells stands on a line of its own; in a||b it is text
    const cells = spread(parts.map((b) => b.text).join('\n').split(/(?<!\S)\|(?!\S)/).map((c) => c.trim()));
    if (parts.length === 0) return;
    const long = cells.join(' | ').length > LONG_ROW;
    const filled = cells.filter(Boolean);
    // several lines in each cell that has text: these are the columns of a page, as in an index
    if ((long || filled.length < 2) && filled.every((c) => c.includes('\n'))) return;
    // the blank in front of the first bar says that the first cell is empty, so each value stays below its title
    const text = (long ? cells : cells.map(joinLines)).join(' | ').trimEnd();
    blocks.splice(-parts.length, parts.length, { text, main: parts[0].main });
  };

  const voidTag = (name: string, attrs: Map<string, string>): void => {
    if (name === 'br') {
      if (pre) pre.text += '\n';
      else if (!inSkip()) para.push('\n');
    } else if (name === 'hr') {
      flush();
    } else if (name === 'meta') {
      const key = (attrs.get('name') ?? attrs.get('property') ?? '').toLowerCase();
      const content = oneLine(attrs.get('content') ?? '');
      if (!content) return;
      if (!description && (key === 'description' || key === 'og:description')) description = content;
      if (!title && key === 'og:title') title = content;
    }
  };

  const openTag = (name: string, attrs: Map<string, string>, selfClosing: boolean): void => {
    if (VOID.has(name)) {
      voidTag(name, attrs);
      return;
    }
    // </head> can be missing: then it ends in front of the first element that isn't for it
    if (stack.at(-1)?.name === 'head') stack.pop();
    const skip = SKIP.has(name) || inSkip();
    const entry: Open = {
      name,
      skip,
      main: MAIN.has(name) || attrs.get('role') === 'main' || inMain(),
      at: para.length,
      flushes,
    };
    switch (name) {
      case 'pre':
        flush();
        if (!skip) pre = { lang: languageOf(attrs), text: '' };
        break;
      case 'code':
        if (pre) {
          if (!pre.lang) pre.lang = languageOf(attrs);
        } else if (!skip) {
          para.push('`');
          entry.code = true;
        }
        break;
      case 'a': {
        const href = attrs.get('href');
        entry.href = !skip && href ? absoluteLink(href, base) : undefined;
        break;
      }
      case 'li':
        flush();
        if (!skip) para = ['- '];
        break;
      case 'tr':
        flush();
        endRow(); // the end tag of the last one can be missing
        row = blocks.length;
        sizes = [];
        break;
      case 'td':
      case 'th':
        if (!skip && sizes.length > 0) para.push(' | ');
        sizes.push({ columns: whole(attrs.get('colspan'), 20) || 1, rows: whole(attrs.get('rowspan'), 1000) || 1 });
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        flush();
        entry.heading = Number(name[1]);
        break;
      default:
        if (BLOCK.has(name)) flush();
    }
    // a row with a heading, code, a table or the main part in it holds the page together
    if (entry.heading || name === 'pre' || name === 'table' || entry.main !== inMain()) row = undefined;
    if (row === undefined) above.clear(); // no cell reaches out of its table, nor of its tbody
    if (!selfClosing) stack.push(entry);
  };

  const closeEntry = (o: Open): void => {
    if (o.name === 'pre') closePre();
    if (o.code) para.push('`');
    if (o.href && o.flushes === flushes) {
      const inner = para.slice(o.at).join('').trim();
      if (inner) para.splice(o.at, para.length, `[${inner}](${o.href})`);
    }
    if (o.heading) {
      const t = para.join('').trim();
      para = [];
      if (t) blocks.push({ text: `${'#'.repeat(o.heading)} ${t}`, main: inMain() });
      return;
    }
    if (BLOCK.has(o.name) || o.name === 'pre') flush();
    if (o.name === 'tr') endRow();
  };

  const closeTag = (name: string): void => {
    let idx = -1;
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].name === name) {
        idx = k;
        break;
      }
    }
    if (idx < 0) return; // an end tag without a start is ignored
    while (stack.length - 1 > idx) closeEntry(stack.pop() as Open);
    closeEntry(stack[idx]);
    stack.pop();
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      addText(html.slice(i));
      break;
    }
    if (lt > i) addText(html.slice(i, lt));
    i = lt;
    if (html.startsWith('<!--', i)) {
      const e = html.indexOf('-->', i + 4);
      i = e < 0 ? html.length : e + 3;
      continue;
    }
    const c = html[i + 1];
    if (c === '!' || c === '?') {
      const e = html.indexOf('>', i + 2);
      i = e < 0 ? html.length : e + 1;
      continue;
    }
    const start = matchAt(START, html, i) ?? matchAt(START_LOOSE, html, i);
    if (start) {
      const name = start[1].toLowerCase();
      const attrText = start[2];
      const selfClosing = /\/\s*$/.test(attrText) || VOID.has(name);
      i += start[0].length;
      if (name === 'title') {
        // the title is read apart from the text of the page
        const close = lower.indexOf('</title', i);
        const raw = html.slice(i, close < 0 ? html.length : close);
        if (!title) title = oneLine(decodeEntities(raw)) || undefined;
        const gt = close < 0 ? -1 : html.indexOf('>', close);
        i = gt < 0 ? html.length : gt + 1;
        continue;
      }
      if (RAW.has(name) && !selfClosing) {
        const close = lower.indexOf(`</${name}`, i);
        const gt = close < 0 ? -1 : html.indexOf('>', close);
        i = gt < 0 ? html.length : gt + 1;
        continue;
      }
      openTag(name, parseAttrs(attrText), selfClosing);
      continue;
    }
    const end = matchAt(END, html, i);
    if (end) {
      closeTag(end[1].toLowerCase());
      i += end[0].length;
      continue;
    }
    addText('<');
    i += 1;
  }
  flush();
  closePre();
  endRow();
  // a page can be one big form, as ASP.NET makes them
  if (!blocks.length && /<form\b/i.test(html)) return htmlToText(html.replace(/(<\/?)form\b/gi, '$1div'), base);

  // the main part of the page is used when it has enough text; navigation around it is left out
  const main = blocks.filter((b) => b.main);
  const chosen = main.reduce((n, b) => n + b.text.length, 0) >= MAIN_MIN_CHARS ? main : blocks;
  return { title, description, text: joinBlocks(chosen.map((b) => b.text)) };
}
