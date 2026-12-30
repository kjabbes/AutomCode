import { Unreadable } from './text';

// A small reader for the XML in Office documents. Names are given without their prefix: Word's <w:p> is p.

export interface El {
  name: string;
  /** as it stands there; attr() reads it */
  attrs: string;
  children: (El | string)[];
}

interface Events {
  open(name: string, attrs: string): void;
  close(name: string): void;
  text(text: string): void;
}

const TAG = /<(\/?)([^\s/<>]+)(?=[\s/>])([^<>"']*(?:"[^<"]*"[^<>"']*|'[^<']*'[^<>"']*)*)>/y;
/** The names for signs that every XML knows. A file can add its own, and a few lines of them can fill the memory: they stay as they are. */
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescape(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()];
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const local = (name: string): string => name.slice(name.indexOf(':') + 1);

/** Goes through a text from start to end, without keeping it: a sheet can have a million cells. */
export function walkXml(xml: string, on: Events): void {
  for (let at = 0; at < xml.length; ) {
    const start = xml.indexOf('<', at);
    if (start < 0) return;
    if (start > at) on.text(unescape(xml.slice(at, start)));
    const special = xml[start + 1] === '?' ? '?>' : xml.startsWith('<!--', start) ? '-->' : xml.startsWith('<![CDATA[', start) ? ']]>' : undefined;
    if (special) {
      const end = xml.indexOf(special, start + 2);
      if (end < 0) throw new Unreadable();
      if (special === ']]>') on.text(xml.slice(start + 9, end));
      at = end + special.length;
      continue;
    }
    TAG.lastIndex = start;
    const tag = TAG.exec(xml);
    if (!tag) throw new Unreadable();
    const name = local(tag[2]);
    if (!tag[1]) on.open(name, tag[3]);
    if (tag[1] || tag[3].endsWith('/')) on.close(name);
    at = TAG.lastIndex;
  }
}

/** The root element of a text, with all that is in it. */
export function parseXml(xml: string): El {
  const top: El = { name: '', attrs: '', children: [] };
  const open = [top];
  walkXml(xml, {
    open: (name, attrs) => {
      const el: El = { name, attrs, children: [] };
      open[open.length - 1].children.push(el);
      open.push(el);
    },
    close: (name) => {
      if (open.pop()?.name !== name) throw new Unreadable();
    },
    text: (text) => open[open.length - 1].children.push(text),
  });
  const root = top.children.find(isEl);
  if (!root || open.length > 1) throw new Unreadable();
  return root;
}

export const isEl = (child: El | string): child is El => typeof child !== 'string';

const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The value of an attribute, by its name with or without a prefix. */
export function attr(el: Pick<El, 'attrs'> | undefined, name: string): string | undefined {
  if (!el) return undefined;
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(el.attrs); m; m = ATTR.exec(el.attrs)) if (m[1] === name || local(m[1]) === name) return unescape(m[2] ?? m[3]);
  return undefined;
}

/** Follows a path of names to the first element there. */
export function child(el: El | undefined, ...names: string[]): El | undefined {
  let found = el;
  for (const name of names) found = found?.children.find((c): c is El => isEl(c) && c.name === name);
  return found;
}

export const childrenOf = (el: El | undefined, name?: string): El[] => (el?.children ?? []).filter((c): c is El => isEl(c) && (!name || c.name === name));

/** All elements of a name inside, at any depth, in order, but not those in one another: a table in a cell belongs to that cell. */
export function inside(el: El | undefined, name: string): El[] {
  return childrenOf(el).flatMap((c) => (c.name === name ? [c] : inside(c, name)));
}
