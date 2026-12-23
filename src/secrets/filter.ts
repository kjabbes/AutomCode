/**
 * Keeps secrets away from the model (ARCHITECTURE.md, section 15).
 *
 * Sensitive files are named by pattern and need the user's OK before anything of them is sent.
 * Content masking runs on every file excerpt, search hit and command output. It keeps the key
 * or prefix and replaces the value, so `API_KEY=«masked»` still tells the model what is there.
 * The rules stay away from ordinary code: `token = getToken()` is left alone, because a model
 * that sees mangled code writes broken edits. A key counts as secret only when its name ends in
 * a secret word, so `token_type`, `tokenizer` and `passwordRequired` are not masked.
 */

export const MASK = '«masked»';

function isSensitiveName(name: string): boolean {
  if (/^\.env/i.test(name)) return !/\.(example|sample|template|dist)$/i.test(name);
  return (
    /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa|dsa)/i.test(name) ||
    /^credentials(.*\.json)?$/i.test(name) ||
    /^secrets?\..+$/i.test(name) ||
    /^\.(npmrc|netrc|pgpass|git-credentials|pypirc|my\.cnf|dockercfg)$/i.test(name)
  );
}

/**
 * Names of files that typically hold secrets. `.env.example` and `.env.sample` are fine.
 * Windows opens `key.pem.`, `key.pem ` and `key.pem::$DATA` as key.pem, so the name also counts
 * without a stream suffix and without trailing dots and spaces. git names a file of a commit
 * after a colon (`HEAD~1:.env`, `:.env`), so the part after the last colon counts too. The AWS
 * CLI keeps its keys in `.aws/credentials` and `.aws/config`, which have no extension.
 */
export function isSensitiveFile(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const name = parts.pop() ?? '';
  const afterColon = (s: string): string => s.slice(s.lastIndexOf(':') + 1);
  const names = [name, name.replace(/:.*$/, ''), afterColon(name)].flatMap((n) => [n, n.replace(/[. ]+$/, '')]);
  if (/^\.aws$/i.test(afterColon(parts[parts.length - 1] ?? '')) && names.some((n) => /^(credentials|config)$/i.test(n))) return true;
  return names.some(isSensitiveName);
}

/**
 * The words that make a key name secret, when they end the name: `apiKey`, `DB_PASS`,
 * `client_secret`. `pass` alone is not one (`pass: 3` is a threshold), but `_pass` is.
 */
const SECRET_WORD = String.raw`(?:password|passwd|pwd|secret|token|api[_-]?keys?|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|master[_-]?key|credential|_pass(?:word)?)`;

/** The word may carry an index: API_KEY_1, API_KEYS[0]. */
const KEY_END = String.raw`${SECRET_WORD}(?:\[\d{1,3}\]|[_-]?\d{1,3})?`;

/**
 * Lines of a .env, YAML or INI file also name a key with a _KEY suffix: MY_KEY=… (code does not, so `SORT_KEY = "name"` stays).
 * One character before _KEY is enough, as the rule takes the rest of the name before it; a + there made a long line take minutes.
 */
const LINE_KEY_END = String.raw`(?:${KEY_END}|[A-Za-z0-9]_KEY)`;

/** Values that are clearly not secrets: type names, booleans and placeholders. */
const HARMLESS_WORD = /^(?:string|number|boolean|bool|any|unknown|object|null|none|nil|undefined|true|false|required|optional|str|int)$/i;
const PLACEHOLDER = /^(?:\$.*|\{.*|<.*>|\*+|x+|\.\.\.|changeme|example|your[_-].*)$/i;
/** Short numbers (max_tokens: 4096) and dotted references (process.env.API_KEY). */
const NUMBER_OR_DOTTED = /^(?:\d{1,6}|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$/;
/** A PIN or a password can be a number, so the number and dotted exemptions don't apply under these keys. */
const SECRET_KEY = /pass|pwd|secret/i;

function harmless(key: string, value: string): boolean {
  const v = value.trim();
  if (HARMLESS_WORD.test(v) || PLACEHOLDER.test(v)) return true;
  return !SECRET_KEY.test(key) && NUMBER_OR_DOTTED.test(v);
}

type Rule = [RegExp, (...m: string[]) => string];

/** Whole private key blocks: a file excerpt or a command output shows each block as one masked line. */
const KEY_BLOCKS: Rule[] = [
  [
    /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g,
    (_m, kind) => `-----BEGIN ${kind}PRIVATE KEY-----${MASK}-----END ${kind}PRIVATE KEY-----`,
  ],
  [
    /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
    () => `-----BEGIN PGP PRIVATE KEY BLOCK-----${MASK}-----END PGP PRIVATE KEY BLOCK-----`,
  ],
];

/** The same blocks for a search: BEGIN and END stay, and each body line is masked, so line numbers hold. */
const KEY_BLOCKS_LINES: Rule[] = [
  [
    /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|-----BEGIN PGP PRIVATE KEY BLOCK-----)([\s\S]*?)(-----END [A-Z0-9 ]*PRIVATE KEY-----|-----END PGP PRIVATE KEY BLOCK-----|$)/g,
    (_m, begin, body, end) => `${begin}${body.replace(/[^\n]+/g, MASK)}${end}`,
  ],
];

const VALUE_RULES: Rule[] = [
  // well-known token formats
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, (_m, p) => `${p}${MASK}`],
  [/\b(gh[pousr]_)[A-Za-z0-9]{20,}\b/g, (_m, p) => `${p}${MASK}`],
  [/\b(github_pat_)[A-Za-z0-9_]{20,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{16,}/g, (_m, p) => `${p}${MASK}`],
  [/\b((?:sk|rk|pk)_(?:live|test)_)[A-Za-z0-9]{10,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(npm_)[A-Za-z0-9]{30,}\b/g, (_m, p) => `${p}${MASK}`],
  [/\b(xox[abprs]-)[A-Za-z0-9-]{10,}/g, (_m, p) => `${p}${MASK}`],
  [/\b(AIza)[0-9A-Za-z_-]{30,}/g, (_m, p) => `${p}${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => `eyJ${MASK}`],
  // credentials in URLs: scheme://user:password@host (the user may be empty)
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)([^\s@/]+)(@)/gi, (_m, a, _p, b) => `${a}${MASK}${b}`],
  // Password=… and the other secret keys in connection strings
  [/\b((?:Password|Pwd|Passwd|AccountKey|SharedAccessKey)\s*=\s*)([^;"'\s][^;"'\r\n]*)/gi, (m, key, value) => (harmless('Password', value) ? m : `${key}${MASK}`)],
  // Authorization: Bearer with a token that has a digit (or is long): "Bearer authentication" is prose, "Bearer 2.0" a version
  [/\b(Bearer\s+)((?=[A-Za-z0-9._~+/=-]*\d)(?=[A-Za-z0-9._~+/=-]*[A-Za-z])[A-Za-z0-9._~+/=-]{16,}|[A-Za-z0-9._~+/=-]{30,})/gi, (_m, p) => `${p}${MASK}`],
  // the other Authorization schemes
  [/\b(Authorization["']?\s*[:=]\s*["']?(?:Basic|Token|ApiKey|Digest)\s+)([^\s"',;)]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // curl -u user:password
  [/(\s-u\s*["']?[^\s:"']+:)([^\s"']{4,})/g, (_m, p) => `${p}${MASK}`],
  // a header whose name ends in Key, Token, Secret or Password: "X-Api-Key": value
  [/(["']?X-[A-Za-z0-9-]*(?:key|token|secret|password)["']?\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // a URL's query string, where the parameter name ends in a secret word: ?token=…, &X-Amz-Signature=…
  [/([?&][A-Za-z0-9_.-]*(?:access_token|token|secret|password|passwd|pwd|signature|sig|api[_-]?key|apikey|auth)(?:[_-][A-Za-z0-9_.-]*)?=)([A-Za-z0-9._~%+/=-]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // "key": "value" as a member of an object (JSON, a JS object literal): a quoted key after a { or a comma,
  // or at the start of a line, also after the + or - of a diff line, so a string used as a value
  // (`? 'password' : …`) is left alone
  [
    new RegExp(String.raw`(?<=(?:^[-+]?|[{,])[ \t]*)(["'])([A-Za-z0-9_.-]*${KEY_END})\1(\s*:\s*)(["'])([^"'\r\n]{4,}?)\4`, 'gim'),
    (m, q, key, sep, q2, value) => (harmless(key, value) ? m : `${q}${key}${q}${sep}${q2}${MASK}${q2}`),
  ],
  // key = "value" or key: 'value' in code and config
  [
    new RegExp(String.raw`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*${KEY_END})(\s*[:=]\s*)(["'])([^"'\r\n]{4,}?)\3`, 'gi'),
    (m, key, sep, q, value) => (harmless(key, value) ? m : `${key}${sep}${q}${MASK}${q}`),
  ],
  // set and export lines with a space in place of "=": set API_KEY abc123
  [
    new RegExp(String.raw`^([ \t]*(?:set|setx|export)[ \t]+)([A-Za-z0-9_.-]*${KEY_END})([ \t]+)([^\s#;'",()\[\]{}\x60][^\r\n]{3,}?)[ \t]*$`, 'gim'),
    (m, lead, key, sep, value) => (harmless(key, value) ? m : `${lead}${key}${sep}${MASK}`),
  ],
  // KEY=value, KEY: value or KEY = value on its own line (.env, YAML, INI, a set or export line, $env:KEY, and
  // the "file:line:" prefix of a Select-String hit), also after up to two list or diff markers: `- KEY: value`,
  // `+DB_PASSWORD=…` from git diff, `+  - KEY=…`. Code such as `token: getToken(),` has brackets or commas
  // and is left alone. A trailing "# comment" stays.
  [
    new RegExp(
      String.raw`^([ \t]*(?:[-+][ \t]*){0,2}(?:(?:export|set|setx|ENV|-e)[ \t]+|\$env:)?(?:\S*?:\d+:[ \t]*)?)([A-Za-z0-9_.-]*${LINE_KEY_END})([ \t]*[:=][ \t]*)([^\s#;'",()\[\]{}\x60][^#;'",()\[\]{}\x60\r\n]{3,}?)((?:[ \t]+#[^\r\n]*)?)[ \t]*$`,
      'gim',
    ),
    (m, lead, key, sep, value, comment) => (harmless(key, value) ? m : `${lead}${key}${sep}${MASK}${comment}`),
  ],
];

function applyRules(text: string, rules: Rule[]): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const [pattern, replace] of rules) {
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

/** Masks secret values in text. Returns the masked text and how many values were masked. */
export function maskSecrets(text: string): { text: string; count: number } {
  return applyRules(text, [...KEY_BLOCKS, ...VALUE_RULES]);
}

/**
 * Masks like maskSecrets, but keeps every line break. A search matches the masked text, so a line
 * number still points at the right line, and a query can't probe a secret through the matches.
 */
export function maskSecretsKeepingLines(text: string): string {
  const out = applyRules(text, [...KEY_BLOCKS_LINES, ...VALUE_RULES]).text;
  if (out.split('\n').length === text.split('\n').length) return out;
  // a rule changed the number of lines: mask line by line, which can't shift the numbering
  return text
    .split('\n')
    .map((line) => maskSecrets(line).text)
    .join('\n');
}
