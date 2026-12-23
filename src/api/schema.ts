/**
 * Reading the JSON of an API description: local references, short labels such as "Pet[]" or
 * "string (date-time)", the properties of one object, and the shape of a plain JSON answer.
 * Nothing here opens a connection or changes anything.
 */

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The trimmed text, or undefined for anything that isn't a non-empty string. */
export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function stringsOf(v: unknown): string[] {
  return listOf(v).filter((x): x is string => typeof x === 'string');
}

/** The first line of a text, cut to `max` characters. */
export function firstLine(v: unknown, max = 160): string | undefined {
  const line = str(v)?.split('\n')[0]?.trim();
  return line ? cut(line, max) : undefined;
}

export function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

const unescapePointer = (part: string): string => decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~');

/** The value a local pointer such as "#/components/schemas/Pet" names; undefined when it doesn't resolve. */
export function pointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  let cur: unknown = doc;
  try {
    for (const part of ref.slice(2).split('/')) {
      const key = unescapePointer(part);
      if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
  } catch {
    return undefined; // a malformed escape
  }
  return cur;
}

/** Follows "$ref" (a few hops at most) to the object it names. Anything else comes back as it is. */
export function deref(doc: unknown, value: unknown): unknown {
  let v = value;
  for (let hop = 0; hop < 8 && isObj(v) && typeof v.$ref === 'string'; hop++) {
    const next = pointer(doc, v.$ref);
    if (next === undefined) break;
    v = next;
  }
  return v;
}

/** The name at the end of a reference: "#/components/schemas/Pet" gives "Pet". */
export function refName(ref: string): string {
  const last = ref.split('/').pop() ?? ref;
  try {
    return unescapePointer(last);
  } catch {
    return last;
  }
}

const MAX_ENUM = 8;
const MAX_DEPTH = 6;

/** The type name: a string in Swagger and OpenAPI 3.0, a list such as ["string", "null"] in OpenAPI 3.1. */
function typeOf(schema: Obj): string | undefined {
  if (typeof schema.type === 'string') return schema.type;
  const names = stringsOf(schema.type).filter((t) => t !== 'null');
  return names.length ? names.join(' | ') : undefined;
}

function nullable(schema: Obj): boolean {
  return schema.nullable === true || stringsOf(schema.type).includes('null');
}

/** A short label for a schema: "string (date-time)", "Pet[]", "Pet & Tag", "string (one of: a, b)". Named schemas show by name. */
export function label(doc: unknown, schema: unknown, depth = 0): string {
  if (!isObj(schema)) return 'any';
  if (typeof schema.$ref === 'string') {
    return schema.$ref.startsWith('#/') ? refName(schema.$ref) : `${schema.$ref} (outside this document, not followed)`;
  }
  if (depth > MAX_DEPTH) return 'object';
  if (Array.isArray(schema.allOf)) return schema.allOf.map((s) => label(doc, s, depth + 1)).join(' & ');
  if (Array.isArray(schema.oneOf)) return `one of ${schema.oneOf.map((s) => label(doc, s, depth + 1)).join(' | ')}`;
  if (Array.isArray(schema.anyOf)) return `one of ${schema.anyOf.map((s) => label(doc, s, depth + 1)).join(' | ')}`;
  const type = typeOf(schema);
  if (type === 'array' || (type === undefined && schema.items !== undefined)) {
    return schema.items === undefined ? 'array' : `${label(doc, schema.items, depth + 1)}[]`;
  }
  if (type === 'object' || isObj(schema.properties)) {
    return isObj(schema.additionalProperties) ? `map of ${label(doc, schema.additionalProperties, depth + 1)}` : 'object';
  }
  const flag = nullable(schema) ? ', nullable' : '';
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const values = schema.enum.slice(0, MAX_ENUM).map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
    const more = schema.enum.length > MAX_ENUM ? ', …' : '';
    return `${type ?? 'value'} (one of: ${values.join(', ')}${more})${flag}`;
  }
  const format = str(schema.format);
  return `${type ?? 'any'}${format ? ` (${format})` : ''}${flag}`;
}

export interface Prop {
  name: string;
  required: boolean;
  label: string;
  description?: string;
  /** a short example value, when the description gives one */
  example?: string;
}

const exampleOf = (v: unknown): string | undefined => (isObj(v) && v.example !== undefined ? cut(JSON.stringify(v.example), 40) : undefined);

/** The properties of an object schema, with allOf parts merged in. Nested objects show by name only. */
export function propertiesOf(doc: unknown, schema: unknown, depth = 0): Prop[] {
  const s = deref(doc, schema);
  if (!isObj(s) || depth > 4) return [];
  const required = new Set(stringsOf(s.required));
  const out = new Map<string, Prop>();
  for (const part of listOf(s.allOf)) {
    for (const p of propertiesOf(doc, part, depth + 1)) out.set(p.name, p);
  }
  if (isObj(s.properties)) {
    for (const [name, raw] of Object.entries(s.properties)) {
      const resolved = deref(doc, raw);
      out.set(name, {
        name,
        required: required.has(name),
        label: label(doc, raw),
        description: firstLine(isObj(resolved) ? resolved.description : undefined, 100),
        example: exampleOf(resolved),
      });
    }
  }
  // "required" can name a property that an allOf part declares
  for (const p of out.values()) if (required.has(p.name)) p.required = true;
  return [...out.values()];
}

/** The shape of a JSON value in a few words; nested levels stop at `depth`. */
export function jsonShape(value: unknown, depth = 2): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'empty array';
    return depth > 0 ? `${value.length} items of ${jsonShape(value[0], depth - 1)}` : `${value.length} items`;
  }
  if (isObj(value)) {
    const keys = Object.keys(value);
    if (depth <= 0) return `object with ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`;
    const shown = keys.slice(0, 12).map((k) => `${k}: ${jsonShape(value[k], depth - 1)}`);
    return `{ ${shown.join(', ')}${keys.length > 12 ? `, … ${keys.length - 12} more` : ''} }`;
  }
  return 'unknown';
}
