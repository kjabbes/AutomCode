import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { apiFolder, makeFolder } from '../home';
import { classifyHost } from '../net/guard';
import { escapeRegExp, messageOf } from '../shared/text';
import { writeAtomic } from '../transcript/writer';
import { type ApiLocation, parseServerUrl } from './servers';
import shipped from './templates.json';
import { type Endpoint, objectOf } from './types';

// The templates of the known APIs: where each one is, and what its models want otherwise in a request. They are in one file
// that the user can change or replace (ARCHITECTURE.md, section 8). Only this module knows its format.

type Fields = Record<string, unknown>;

export interface Template {
  name: string;
  /** as in the provider's docs; a name in braces stands for something of the user's own, such as {region} */
  url: string;
  /** for the list of Add LLM Server */
  note?: string;
  /** the same address, taken apart */
  at: ApiLocation;
  /** the search for servers on this PC looks there */
  search: boolean;
  /** what a request to this API gets, or loses with null */
  request: Fields;
  /** the same for single models: a name, which can have * for any text */
  models: [string, Fields][];
}

interface Templates {
  date: string;
  apis: Template[];
}

export interface ReadTemplates extends Templates {
  /** the text they come from, to tell a changed file */
  text: string;
  /** why the user's file can't be used: these are AutomCode's own then */
  problem?: string;
  /** what the log gets to know */
  log?: string;
  /** the file couldn't be written */
  unwritten?: unknown;
}

/** What a request is made of. The rest is up to the file. */
const FIXED = ['model', 'messages', 'system', 'stream'];
const BLANK = /\{([\w-]+)\}/g;
/** Stands in an address for what the user has to fill in. */
const ANY = 'xblankx';

export const templatesFile = (home: string): string => path.join(apiFolder(home), 'templates.json');

/** The names in braces. */
export const blanksOf = (url: string): string[] => [...new Set([...url.matchAll(BLANK)].map((m) => m[1]))];
export const fillBlanks = (url: string, value: (name: string) => string): string => url.replace(BLANK, (_whole, name: string) => value(name));

const readJson = (text: string): Fields | undefined => objectOf(JSON.parse(text.replace(/^\uFEFF/, '')));
const written = (file: unknown): string => `${JSON.stringify(file, null, 2)}\n`;

function fieldsIn(value: unknown, where: string): Fields {
  const fields = value === undefined ? {} : objectOf(value);
  if (!fields) throw new Error(`${where} has to be an object`);
  const fixed = FIXED.find((name) => name in fields);
  if (fixed) throw new Error(`${where} can't change "${fixed}"`);
  return fields;
}

/** Reads the text of such a file. Throws with what is wrong in it. */
export function parseTemplates(text: string): Templates {
  const file = readJson(text);
  const apis = objectOf(file?.apis);
  if (!apis) throw new Error('"apis" is missing');
  if (typeof file?.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(file.date)) throw new Error('"date" has to look like 2026-12-28');
  return {
    date: file.date,
    apis: Object.entries(apis).map(([name, value]) => {
      const { url, note, search, request, models } = objectOf(value) ?? {};
      if (typeof url !== 'string') throw new Error(`"${name}" has no "url"`);
      const at = parseServerUrl(fillBlanks(url, () => ANY));
      if ('error' in at) throw new Error(`"${name}": ${at.error}`);
      return {
        name,
        url,
        ...(typeof note === 'string' ? { note } : {}),
        at,
        search: search !== false && classifyHost(new URL(at.baseUrl).hostname) === 'loopback',
        request: fieldsIn(request, `"request" of "${name}"`),
        models: Object.entries(fieldsIn(models, `"models" of "${name}"`)).map(([model, fields]) => [model, fieldsIn(fields, `"${model}" of "${name}"`)]),
      };
    }),
  };
}

/**
 * Reads the user's file, and writes it when it is missing. When AutomCode comes with a newer one, that takes its place: the
 * APIs that only the user's file has stay in it, and the user's file is kept under a name with its date.
 */
export async function readTemplates(home: string): Promise<ReadTemplates> {
  const file = templatesFile(home);
  const own = { ...parseTemplates(written(shipped)), text: written(shipped) };
  const write = async (name: string, text: string): Promise<void> => {
    await makeFolder(path.dirname(file));
    await writeAtomic(name, text);
  };
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { ...own, problem: messageOf(e) };
    return write(file, own.text).then(() => own, (unwritten: unknown) => ({ ...own, unwritten }));
  }
  try {
    const found = parseTemplates(text);
    if (found.date >= own.date) return { ...found, text };
    const known = shipped.apis as Fields;
    const added = Object.entries(objectOf(readJson(text)?.apis) ?? {}).filter(([name]) => !(name in known));
    const next = written({ ...shipped, apis: { ...known, ...Object.fromEntries(added) } });
    const result = { ...parseTemplates(next), text: next };
    const old = path.join(path.dirname(file), `templates.${found.date}.json`);
    return await write(old, text)
      .then(() => write(file, next))
      .then(() => ({ ...result, log: `AutomCode has newer API templates (${own.date}). The ones before are in ${old}.` }), (unwritten: unknown) => ({ ...result, unwritten }));
  } catch (e) {
    return { ...own, problem: messageOf(e) };
  }
}

/** The template of a server, by its address and API: of several with the same host, the one with the same path. */
export function templateFor(apis: readonly Template[], endpoint: Endpoint): Template | undefined {
  const hostOf = (baseUrl: string): string => new URL(baseUrl).host.replace(/^localhost(?=:|$)/, '127.0.0.1');
  const host = hostOf(endpoint.baseUrl);
  const same = apis.filter(({ at }) => (at.style ?? endpoint.style) === endpoint.style && new RegExp(`^${escapeRegExp(hostOf(at.baseUrl)).replaceAll(ANY, '[^.]+')}$`).test(host));
  const pathOf = (x: { baseUrl: string; apiPrefix?: string }): string => new URL(x.baseUrl).pathname + (x.apiPrefix ?? '');
  return same.find(({ at }) => pathOf(at) === pathOf(endpoint)) ?? same[0];
}

/** What a template says about the requests to a model; of several names that fit, the last one counts most. */
export function fieldsFor(template: Template | undefined, model: string): Fields {
  if (!template) return {};
  const fits = ([name]: [string, Fields]): boolean => new RegExp(`^${escapeRegExp(name).replaceAll('\\*', '.*')}$`, 'i').test(model);
  return Object.assign({}, template.request, ...template.models.filter(fits).map(([, fields]) => fields)) as Fields;
}
