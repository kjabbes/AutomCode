/**
 * Turns the JSON of a link into a LoadedApi: OpenAPI 3.x and Swagger 2.0 documents are read into
 * operations, parameters, bodies, responses and schemas. Any other JSON is no API description, and
 * link/classify.ts reads it as a text document. Pure functions, so the tests need no network.
 */
import { deref, firstLine, isObj, listOf, Obj, str, stringsOf } from './schema';
import type { ApiBody, ApiOperation, ApiParam, ApiResponse, LoadedApi } from './types';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

/** The API that an OpenAPI 3.x or Swagger 2.0 document describes; undefined for any other JSON. */
export function apiFrom(doc: unknown, link: string, bytes: number): LoadedApi | undefined {
  if (!isObj(doc)) return undefined;
  if (typeof doc.openapi === 'string') return fromOpenApi(doc, link, bytes);
  if (doc.swagger === '2.0') return fromSwagger(doc, link, bytes);
  return undefined;
}

function fromOpenApi(doc: Obj, link: string, bytes: number): LoadedApi {
  const info: Obj = isObj(doc.info) ? doc.info : {};
  const components: Obj = isObj(doc.components) ? doc.components : {};
  return {
    link,
    format: `OpenAPI ${String(doc.openapi)}`,
    title: str(info.title) ?? 'Untitled API',
    version: str(info.version),
    summary: firstLine(info.description),
    servers: openApiServers(doc, link),
    auth: authLines(isObj(components.securitySchemes) ? components.securitySchemes : {}),
    operations: operationsOf(doc, false),
    schemas: isObj(components.schemas) ? components.schemas : {},
    doc,
    bytes,
  };
}

function fromSwagger(doc: Obj, link: string, bytes: number): LoadedApi {
  const info: Obj = isObj(doc.info) ? doc.info : {};
  const url = new URL(link);
  const scheme = stringsOf(doc.schemes)[0] ?? url.protocol.replace(':', '');
  const host = str(doc.host) ?? url.host;
  return {
    link,
    format: 'Swagger 2.0',
    title: str(info.title) ?? 'Untitled API',
    version: str(info.version),
    summary: firstLine(info.description),
    servers: [`${scheme}://${host}${str(doc.basePath) ?? ''}`.replace(/\/$/, '')],
    auth: authLines(isObj(doc.securityDefinitions) ? doc.securityDefinitions : {}),
    operations: operationsOf(doc, true),
    schemas: isObj(doc.definitions) ? doc.definitions : {},
    doc,
    bytes,
  };
}

const absolute = (url: string, base: string): string => {
  try {
    return new URL(url, base).href.replace(/\/$/, '');
  } catch {
    return url;
  }
};

/** OpenAPI 3 servers, relative ones resolved against the link; without any, the link's own origin. */
function openApiServers(doc: Obj, link: string): string[] {
  const out: string[] = [];
  for (const raw of listOf(doc.servers)) {
    if (!isObj(raw)) continue;
    const template = str(raw.url);
    if (!template) continue;
    let url = template;
    if (isObj(raw.variables)) {
      for (const [name, v] of Object.entries(raw.variables)) {
        const def = isObj(v) ? str(v.default) : undefined;
        if (def) url = url.split(`{${name}}`).join(def);
      }
    }
    out.push(absolute(url, link));
  }
  return out.length ? out : [new URL(link).origin];
}

/** One line per security scheme: the kind, where the key goes, the scopes of OAuth. */
function authLines(schemes: Obj): string[] {
  return Object.entries(schemes).map(([name, raw]) => {
    const s: Obj = isObj(raw) ? raw : {};
    const type = str(s.type);
    switch (type) {
      case 'apiKey':
        return `${name}: API key in ${str(s.in) ?? '?'} "${str(s.name) ?? '?'}"`;
      case 'http':
        return str(s.scheme)?.toLowerCase() === 'bearer' ? `${name}: bearer token` : `${name}: HTTP ${str(s.scheme) ?? '?'}`;
      case 'basic':
        return `${name}: HTTP basic`;
      case 'oauth2': {
        const flows = isObj(s.flows) ? Object.keys(s.flows) : [];
        const flow = str(s.flow);
        const names = [...flows, ...(flow ? [flow] : [])];
        return `${name}: OAuth2 (${names.length ? names.join(', ') : 'no flow listed'})`;
      }
      case 'openIdConnect':
        return `${name}: OpenID Connect`;
      default:
        return `${name}: ${type ?? 'unknown type'}`;
    }
  });
}

/** The security schemes of a requirement list: [{ "api_key": [] }] gives ["api_key"]. */
function securityNames(v: unknown): string[] {
  return listOf(v).flatMap((req) => (isObj(req) ? Object.keys(req) : []));
}

function operationsOf(doc: Obj, swagger: boolean): ApiOperation[] {
  const out: ApiOperation[] = [];
  if (!isObj(doc.paths)) return out;
  const globalSecurity = securityNames(doc.security);
  for (const [path, rawItem] of Object.entries(doc.paths)) {
    const item = deref(doc, rawItem);
    if (!isObj(item)) continue;
    const shared = listOf(item.parameters);
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      out.push(operationOf(doc, swagger, method, path, op, [...shared, ...listOf(op.parameters)], globalSecurity));
    }
  }
  return out;
}

/** Path-level parameters first; an operation's parameter with the same name and place replaces them. */
function mergeParams(doc: Obj, raws: unknown[]): ApiParam[] {
  const byKey = new Map<string, ApiParam>();
  for (const raw of raws) {
    const p = deref(doc, raw);
    if (!isObj(p)) continue;
    const name = str(p.name);
    const where = str(p.in);
    if (!name || !where) continue;
    byKey.set(`${where} ${name}`, {
      name,
      in: where,
      required: p.required === true || where === 'path',
      description: firstLine(p.description, 200),
      // Swagger 2 puts the type on the parameter itself
      schema: p.schema ?? (str(p.type) !== undefined ? p : undefined),
    });
  }
  return [...byKey.values()];
}

function responsesOf(doc: Obj, swagger: boolean, op: Obj): ApiResponse[] {
  if (!isObj(op.responses)) return [];
  const produces = stringsOf(op.produces ?? doc.produces);
  return Object.entries(op.responses).map(([code, raw]) => {
    const r = deref(doc, raw);
    const res: Obj = isObj(r) ? r : {};
    const description = str(res.description);
    if (!swagger && isObj(res.content)) {
      const first = Object.entries(res.content)[0];
      const mt = first ? first[1] : undefined;
      return { code, description, media: first?.[0], schema: isObj(mt) ? mt.schema : undefined };
    }
    return { code, description, media: swagger ? produces[0] : undefined, schema: res.schema };
  });
}

function operationOf(doc: Obj, swagger: boolean, method: string, path: string, op: Obj, rawParams: unknown[], globalSecurity: string[]): ApiOperation {
  const bodies: ApiBody[] = [];
  let bodyRequired = false;
  const params: ApiParam[] = [];
  for (const p of mergeParams(doc, rawParams)) {
    if (swagger && p.in === 'body') {
      bodies.push({ media: stringsOf(op.consumes ?? doc.consumes)[0] ?? 'application/json', schema: p.schema });
      bodyRequired = p.required;
    } else {
      params.push(p);
    }
  }
  if (!swagger) {
    const body = deref(doc, op.requestBody);
    if (isObj(body) && isObj(body.content)) {
      bodyRequired = body.required === true;
      for (const [media, mt] of Object.entries(body.content)) bodies.push({ media, schema: isObj(mt) ? mt.schema : undefined });
    }
  }
  return {
    method: method.toUpperCase(),
    path,
    id: str(op.operationId),
    summary: firstLine(op.summary) ?? firstLine(op.description),
    description: str(op.description),
    tags: stringsOf(op.tags),
    params,
    bodies,
    bodyRequired,
    responses: responsesOf(doc, swagger, op),
    // an operation's own "security" replaces the document's; an empty list means none
    security: op.security !== undefined ? securityNames(op.security) : globalSecurity,
  };
}
