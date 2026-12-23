/**
 * Keeps secrets away from the model (ARCHITECTURE.md, section 15).
 *
 * Sensitive files are named by pattern and need the user's OK before anything of them is sent.
 * Content masking runs on every file excerpt, search hit and command output. It keeps the key
 * or prefix and replaces the value, so `API_KEY=«masked»` still tells the model what is there.
 * The rules stay away from ordinary code: `token = getToken()` is left alone, because a model
 * that sees mangled code writes broken edits.
 */

export const MASK = '«masked»';

function isSensitiveName(name: string): boolean {
  if (/^\.env/i.test(name)) return !/\.(example|sample|template|dist)$/i.test(name);
  return (
    /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa|dsa)/i.test(name) ||
    /^credentials.*\.json$/i.test(name) ||
    /^secrets?\..+$/i.test(name) ||
    /^\.(npmrc|netrc|pgpass|git-credentials)$/i.test(name)
  );
}

/**
 * Names of files that typically hold secrets. `.env.example` and `.env.sample` are fine.
 * Windows opens `key.pem.`, `key.pem ` and `key.pem::$DATA` as key.pem, so the name also counts
 * without a stream suffix and without trailing dots and spaces.
 */
export function isSensitiveFile(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  const noStream = name.replace(/:.*$/, '');
  return [name, noStream, name.replace(/[. ]+$/, ''), noStream.replace(/[. ]+$/, '')].some(isSensitiveName);
}

/** Words that mark a value as secret when they are part of the key name. */
const KEY = String.raw`[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credential)[A-Za-z0-9_.-]*`;

/**
 * Values that are clearly not secrets: type names, booleans, short numbers (max_tokens: 4096),
 * dotted references (process.env.API_KEY) and placeholders (${VAR}, <your-key>).
 */
const HARMLESS =
  /^(?:string|number|boolean|bool|any|unknown|object|null|none|nil|undefined|true|false|required|optional|str|int|\d{1,6}|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+|\$.*|\{.*|<.*>|\*+|x+|\.\.\.|changeme|example|your[_-].*)$/i;

type Rule = [RegExp, (...m: string[]) => string];

const RULES: Rule[] = [
  // private key blocks
  [
    /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g,
    (_m, kind) => `-----BEGIN ${kind}PRIVATE KEY-----${MASK}-----END ${kind}PRIVATE KEY-----`,
  ],
  // well-known token formats
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, (_m, p) => `${p}${MASK}`],
  [/\b(gh[pousr]_)[A-Za-z0-9]{20,}\b/g, (_m, p) => `${p}${MASK}`],
  [/\b(github_pat_)[A-Za-z0-9_]{20,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{16,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(xox[abprs]-)[A-Za-z0-9-]{10,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(AIza)[0-9A-Za-z_-]{30,}/g, (_m, p) => `${p}${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => `eyJ${MASK}`],
  // credentials in URLs: scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)([^\s@/]+)(@)/gi, (_m, a, _p, b) => `${a}${MASK}${b}`],
  // Password=… in connection strings
  [/\b((?:Password|Pwd)\s*=\s*)([^;"'\s][^;"'\r\n]*)/gi, (m, key, value) => (HARMLESS.test(value.trim()) ? m : `${key}${MASK}`)],
  // key = "value" with a quoted literal
  [
    new RegExp(String.raw`\b(${KEY})(\s*[:=]\s*)(["'\x60])([^"'\x60\r\n]{4,})\3`, 'gi'),
    (m, key, sep, quote, value) => (HARMLESS.test(value.trim()) ? m : `${key}${sep}${quote}${MASK}${quote}`),
  ],
  // KEY=value or key: value on its own line (.env, .ini, .properties, YAML); code like
  // `token: getToken(),` has brackets or commas and is left alone
  [
    new RegExp(String.raw`^([ \t]*(?:export[ \t]+)?)(${KEY})([ \t]*[:=][ \t]*)([^\s#;'",()\[\]{}]{4,})[ \t]*$`, 'gim'),
    (m, lead, key, sep, value) => (HARMLESS.test(value) ? m : `${lead}${key}${sep}${MASK}`),
  ],
];

/** Masks secret values in text. Returns the masked text and how many values were masked. */
export function maskSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [pattern, replace] of RULES) {
    out = out.replace(pattern, (...args: unknown[]) => {
      // args: match, groups…, offset, whole string
      const groups = args.slice(0, -2).map((a) => (typeof a === 'string' ? a : ''));
      const replaced = replace(...groups);
      if (replaced !== groups[0]) count++;
      return replaced;
    });
  }
  return { text: out, count };
}
