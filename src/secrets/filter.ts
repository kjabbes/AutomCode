/**
 * Keeps secrets away from the model (ARCHITECTURE.md, section 15).
 *
 * Sensitive files are named by pattern and need the user's OK before anything of them is sent.
 * Content masking runs on every file excerpt, search hit and command output. It keeps the key
 * or prefix and replaces the value, so `API_KEY=«masked»` still tells the model what is there.
 * The rules stay away from ordinary code: `token = getToken()` and `this.password = password` are
 * left alone, because a model that sees mangled code writes broken edits. A key counts as secret
 * only when its name ends in a secret word, so `token_type`, `tokenizer` and `passwordRequired`
 * are not masked.
 */

export const MASK = '«masked»';

/**
 * The files that typically hold secrets, by name: `*` stands for any characters and `?` for one, and what has a folder
 * in front counts only in that folder. Git gets the same list (secretFilesForGit), so a new name goes only in here.
 */
const SECRET_FILES = [
  '.env*', '*.pem', '*.key', '*.pfx', '*.p12', '*.kdbx', '*.keystore', '*.jks', '*.ppk', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*',
  'credentials', 'credentials*.json', 'secret.?*', 'secrets.?*', '.npmrc', '.netrc', '.pgpass', '.git-credentials', '.pypirc', '.my.cnf', '.dockercfg',
  '.aws/credentials', '.aws/config', '.kube/config', '.docker/config.json',
];
/** Those of them that are only templates, without values. */
const TEMPLATES = ['.env*.example', '.env*.sample', '.env*.template', '.env*.dist'];

/** Fits "folder/name" for each name of a list. */
const anyOf = (names: readonly string[]): RegExp =>
  new RegExp(`(?:^|/)(?:${names.map((n) => n.replace(/\./g, '\\.').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('|')})$`, 'i');
const SECRET_FILE = anyOf(SECRET_FILES);
const TEMPLATE = anyOf(TEMPLATES);
const SECRET_FOLDER = anyOf(SECRET_FILES.filter((n) => n.includes('/')).map((n) => n.slice(0, n.indexOf('/'))));

/**
 * True for a file that may hold secrets, by its name.
 * Windows opens `key.pem.`, `key.pem ` and `key.pem::$DATA` as key.pem, so the name also counts
 * without a stream suffix and without trailing dots and spaces. git names a file of a commit
 * after a colon (`HEAD~1:.env`, `:.env`), so the part after the last colon counts too. AutomCode's
 * own copies for Undo hold whole files as they were, with their secrets (edits/checkpoints.ts).
 */
export function isSensitiveFile(path: string): boolean {
  if (/(?:^|[\\/])\.automcode[\\/]cache[\\/]checkpoints[\\/]/i.test(path)) return true;
  const parts = path.split(/[\\/]/);
  const name = parts.pop() ?? '';
  const afterColon = (s: string): string => s.slice(s.lastIndexOf(':') + 1);
  const folder = afterColon(parts.pop() ?? '');
  const names = [name, name.replace(/:.*$/, ''), afterColon(name)].flatMap((n) => [n, n.replace(/[. ]+$/, '')]);
  return names.some((n) => SECRET_FILE.test(`${folder}/${n}`) && !TEMPLATE.test(n));
}

/** True for a folder that makes a file in it one with secrets: config is one only in .kube or .aws. */
export const isSecretFolder = (path: string): boolean => SECRET_FOLDER.test(path.replace(/\\/g, '/'));

/**
 * The same files as attributes for Git (exec/git.ts): of these, `git diff`, `show` and `log` then say that they changed,
 * and not how. On some systems Git tells .env from .ENV, so each letter stands there in both sizes, and a name with a folder
 * fits only from the top of a repository, unless it has `**` in front.
 */
export function secretFilesForGit(): string {
  const line = (name: string, attribute: string): string =>
    `${name.includes('/') ? '**/' : ''}${name.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)} ${attribute}\n`;
  return [...SECRET_FILES.map((n) => line(n, '-diff')), ...TEMPLATES.map((n) => line(n, '!diff'))].join('');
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
/** A variable or a template ($NAME, ${NAME}, $(command), $row['x'], {{ name }}) and the usual fill-ins. */
const PLACEHOLDER = /^(?:\$(?:[{(].*|(?:[a-z_]\w*|\d+)(?:[^\w$].*)?)|\{.*\}[,;]?|<.*>|\*+|x+|\.\.\.|changeme|example|your[_-].*)$/i;
/** Short numbers (max_tokens: 4096) and dotted references (process.env.API_KEY). */
const NUMBER_OR_DOTTED = /^(?:\d{1,6}|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$/;
/** A PIN or a password can be a number, so the number and dotted exemptions don't apply under these keys. */
const SECRET_KEY = /pass|pwd|secret/i;

/** A line of a .env file: KEY=value, where all of the line is the value. */
const isEnvLine = (key: string, sep: string): boolean => sep === '=' && key === key.toUpperCase();

function harmless(key: string, value: string, sep = ''): boolean {
  const v = value.trim();
  // $ecret-1 in a .env file is a password, $SECRET and ${secret} are variables
  if (isEnvLine(key, sep) && /^\$(?![{(]|[A-Z_][A-Z0-9_]*$|\d+$)/.test(v)) return false;
  // a type can be a union: string | null
  if (v.split('|').every((w) => HARMLESS_WORD.test(w.trim())) || PLACEHOLDER.test(v)) return true;
  // the shell's working folder has the name of a password
  if (/^(?:OLD)?PWD$/.test(key) && /^(?:\/|[a-z]:[\\/])/i.test(v)) return true;
  return !SECRET_KEY.test(key) && NUMBER_OR_DOTTED.test(v);
}

/**
 * True for a variable named for what it holds: newPassword, hashed_password, req.body.password, and
 * password under the key password. A name with a digit may be the secret itself (password123).
 */
function isReference(key: string, value: string): boolean {
  if (value.length > 200) return false;
  const name = value.replace(/[,;)]+$/, '');
  if (!/^[A-Za-z_$][A-Za-z_$]*(?:[?!]?\.[A-Za-z_$]+)*$/.test(name)) return false;
  const parts = name.replace(/([a-z])(?=[A-Z])/g, '$1_').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return /^(?:pass|password|passwd|pwd|passphrase|secret|token|key|credentials?|hash)$/.test(last) && (parts.length > 1 || key.toLowerCase().endsWith(last));
}

/** A parameter of an SQL statement: password = ?, = %s, = :password or = @password. */
const isSqlParameter = (key: string, value: string): boolean =>
  /^(?:\?|%s|%\(\w+\)s)(?:[\s,)]|$)/.test(value) || (/^[:@]/.test(value) && isReference(key, value.slice(1).replace(/[\s,)].*$/, '')));

/** What follows the opening bracket of a call or an index: the closing one, more on the next line, or nothing. */
const BRACKET = String.raw`[(\[<](?:.*[)\]>].*|.*[(\[{,]\s*|\s*)$`;
const CALL = new RegExp(String.raw`^(?:await |new )?[A-Za-z_$][\w$.?!]*${BRACKET}`);
const CALL_WITHOUT_DIGITS = new RegExp(String.raw`^[A-Za-z_$][A-Za-z_$.]*${BRACKET}`);

/**
 * True when an unquoted value is code or prose that only names a secret: `password = req.body.password`,
 * `token: getToken(),`, `password == other`. Masked, such a line couldn't be read or edited any more.
 * The more a line looks like a config file, the more its value has to look like code: in KEY=value,
 * as in a .env file, all of the line can be the password. `line` is the value with what follows it,
 * when the value itself ends earlier, at a quote.
 */
function isCode(key: string, sep: string, value: string, line = value): boolean {
  if (/^["'\x60]/.test(value)) return true; // a string has its own rules
  // only a call or an index with a string or nothing in it: SECRET_KEY=config("SECRET_KEY")
  if (isEnvLine(key, sep)) return /^[\w$.]+[([](?:["'\x60].*)?[)\]]/.test(line);
  if (/^[=>([{]/.test(value) || /^(?:this|self)\./.test(key)) return true;
  if (isSqlParameter(key, value) || (sep === '=' ? CALL_WITHOUT_DIGITS : CALL).test(line)) return true;
  const colon = sep.trim() === ':';
  // DB_PASSWORD: my_password can be the value itself, as in the env section of a YAML file
  if (!(colon && key === key.toUpperCase()) && isReference(key, value)) return true;
  if (!/[#;'",()[\]{}\x60]/.test(value)) return false;
  // the arguments of a call: password=pw, user=…, where a digit makes it more likely a password
  if (!colon) return (sep === '=' || SECRET_KEY.test(key) ? /^[A-Za-z_$.]+[,;)\]}]+(?:\s|$)/ : /^[\w$.]+[,;)\]}]+(?:\s|$)/).test(value);
  // after a colon, prose and code have several words, or one that ends in such a mark; a password is
  // one word with the marks in it, or with a character that code hardly uses
  return /\s/.test(value) || (/[;,()[\]{}'"\x60]$/.test(value) && !/[@%^~\\]/.test(value));
}

/**
 * A quoted value and its closing quote, which is the group `quote` of the pattern. An escaped quote and the
 * other kind of quote belong to the value: "a\"b", "it's". A string that ends in a backslash ("C:\dir\")
 * has no closing quote then, so it goes up to the next quote of any kind.
 */
const quotedValue = (quote: string): string => String.raw`((?:(?!${quote})(?:\\[^\r\n]|[^\\\r\n])){4,}?|[^"'\r\n]{4,}?)${quote}`;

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

/** The END line of a key without its BEGIN on the same line, also in a diff, and a line of a key's body. */
const KEY_END_LINE = /^[\s>|+-]{0,9}-----END (?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const KEY_BODY_LINE = /^[\s>|+-]{0,9}[A-Za-z0-9+/=]{4,200}\s*$/;

/**
 * Masks the lines above an END line whose BEGIN is missing: the text is the end of a longer one,
 * such as the last lines of a file or of a long output.
 */
function maskKeyTails(text: string): { text: string; count: number } {
  if (!text.includes('PRIVATE KEY')) return { text, count: 0 };
  const lines = text.split('\n');
  let count = 0;
  lines.forEach((line, end) => {
    if (!KEY_END_LINE.test(line)) return;
    let from = end;
    while (from > 0 && KEY_BODY_LINE.test(lines[from - 1])) lines[--from] = MASK;
    if (from < end) count++;
  });
  return { text: lines.join('\n'), count };
}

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
  // credentials in URLs: scheme://user:password@host (the user may be empty). The length of the scheme
  // and of the header name below is limited: without it, one long line could take minutes
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]*:)([^\s@/]+)(@)/gi, (_m, a, _p, b) => `${a}${MASK}${b}`],
  // Password=… and the other secret keys in connection strings, and in the middle of a line. After a ; or
  // a quote it is a connection string. After $, this. or `const … = ` it is code, where a string has quotes.
  // A value in quotes has its own rule below, also when they have a backslash
  [
    /([;"']\s*|\$|\b(?:const|let|var|val|string)\s+|\b(?:this|self)\.)?\b(Password|Pwd|Passwd|AccountKey|SharedAccessKey)(\s*=\s*)((?!\\{1,3}["'])[^;"'\s][^;"'\r\n]*)(?=([^\r\n]{0,200}))/gi,
    (m, before, key, sep, value, rest) => {
      const pair = /^[;"']/.test(before);
      // `-var password=x` on a command line declares nothing
      const declared = !pair && before !== '' && (sep !== '=' || !/\s$/.test(before));
      if (harmless(key === 'PWD' ? key : 'Password', value, sep) || declared || (!pair && isCode(key, sep, value, value + rest))) return m;
      return `${before}${key}${sep}${MASK}`;
    },
  ],
  // Authorization: Bearer with a token that has a digit (or is long): "Bearer authentication" is prose, "Bearer 2.0" a version
  [/\b(Bearer\s+)((?=[A-Za-z0-9._~+/=-]*\d)(?=[A-Za-z0-9._~+/=-]*[A-Za-z])[A-Za-z0-9._~+/=-]{16,}|[A-Za-z0-9._~+/=-]{30,})/gi, (_m, p) => `${p}${MASK}`],
  // the other Authorization schemes
  [/\b(Authorization["']?\s*[:=]\s*["']?(?:Basic|Token|ApiKey|Digest)\s+)([^\s"',;)]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // curl -u user:password
  [/(\s-u\s*["']?[^\s:"']+:)([^\s"']{4,})/g, (_m, p) => `${p}${MASK}`],
  // a header whose name ends in Key, Token, Secret or Password: "X-Api-Key": value
  [/(["']?X-[A-Za-z0-9-]{0,60}(?:key|token|secret|password)["']?\s*[:=]\s*["']?)([^\s"',;]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // a URL's query string, where the parameter name ends in a secret word: ?token=…, &X-Amz-Signature=…
  [/([?&][A-Za-z0-9_.-]*(?:access_token|token|secret|password|passwd|pwd|signature|sig|api[_-]?key|apikey|auth)(?:[_-][A-Za-z0-9_.-]*)?=)([A-Za-z0-9._~%+/=-]{8,})/gi, (_m, p) => `${p}${MASK}`],
  // "key": "value" as a member of an object (JSON, a JS object literal): a quoted key after a { or a comma,
  // or at the start of a line, also after the + or - of a diff line, so a string used as a value
  // (`? 'password' : …`) is left alone. In JSON inside a JSON string, each quote has a backslash. What stands in
  // front is looked at behind the quote: at each space of a long row, Node 22 took minutes for it.
  [
    new RegExp(String.raw`(\\{0,3}["'])(?<=(?:^[-+]?|[{,])[ \t]*\1)([A-Za-z0-9_.-]*${KEY_END})\1(\s*:\s*)(\\{0,3}["'])${quotedValue('\\4')}`, 'gim'),
    (m, q, key, sep, q2, value) => (harmless(key, value) ? m : `${q}${key}${q}${sep}${q2}${MASK}${q2}`),
  ],
  // key = "value" or key: 'value' in code and config. Inside another string, such as a command in JSON, each quote has
  // a backslash, and one without it ends that string: "password=\"" + password
  [
    new RegExp(String.raw`(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*${KEY_END})(\s*[:=]\s*)(\\{0,3}(["']))(?!\4)${quotedValue('\\3')}`, 'gi'),
    (m, key, sep, q, _quote, value) => (harmless(key, value) ? m : `${key}${sep}${q}${MASK}${q}`),
  ],
  // set and export lines with a space in place of "=": set API_KEY abc123
  [
    new RegExp(String.raw`^([ \t]*(?:set|setx|export)[ \t]+)([A-Za-z0-9_.-]*${KEY_END})([ \t]+)([^\s#;'",()\[\]{}\x60][^\r\n]{3,}?)[ \t]*$`, 'gim'),
    (m, lead, key, sep, value) => (harmless(key, value) ? m : `${lead}${key}${sep}${MASK}`),
  ],
  // KEY=value, KEY: value or KEY = value on its own line (.env, YAML, INI, a set or export line, $env:KEY, and
  // the "file:line:" prefix of a Select-String hit), also after up to two list or diff markers: `- KEY: value`,
  // `+DB_PASSWORD=…` from git diff, `+  - KEY=…`. A trailing "# comment" stays, and so does code (isCode).
  [
    new RegExp(
      String.raw`^([ \t]*(?:[-+][ \t]*){0,2}(?:(?:export|set|setx|ENV|-e)[ \t]+|\$env:)?(?:\S*?:\d+:[ \t]*)?)([A-Za-z0-9_.-]*${LINE_KEY_END})([ \t]*[:=][ \t]*)([^\s#][^\r\n]*)$`,
      'gim',
    ),
    (m, lead, key, sep, rest) => {
      const comment = rest.search(/[ \t]#/);
      const value = (comment < 0 ? rest : rest.slice(0, comment)).trimEnd();
      if (value.startsWith(MASK)) {
        // masked above: stays when a comment, the end of a string or the next pair of a connection string
        // follows; anything else is the rest of the password
        if (/^(?:;\s.*|["'\x60][\s;,)+]*|(?:;(?:[\w .-]+=[^;]*)?)*)$/.test(value.slice(MASK.length))) return m;
      } else if (value.length < 4 || harmless(key, value, sep) || isCode(key, sep, value)) return m;
      return `${lead}${key}${sep}${MASK}${rest.slice(value.length)}`;
    },
  ],
  // KEY=value inside a line: docker run -e DB_PASSWORD=…, set "API_KEY=…", Environment=API_TOKEN=…
  // In the source of a program a line begins and ends at an escaped line break: 'DEBUG=true\nAPI_KEY=…\nPORT=80'
  [
    new RegExp(String.raw`(?<=[\s"'=]|\\[nrt])([A-Za-z0-9_]*${LINE_KEY_END})=((?:[^\s"'\x60\\]|\\(?![nrt"'\x60]))+)(?=([^\r\n]{0,200}))`, 'gi'),
    (m, key, value, rest) => {
      if (!isEnvLine(key, '=') || value.length < 4 || value.startsWith(MASK)) return m;
      if (harmless(key, value, '=') || isCode(key, '=', value, value + rest)) return m;
      // f(a, API_KEY=API_KEY) passes a constant on
      return value.replace(/[,;)]{1,9}$/, '') === key ? m : `${key}=${MASK}`;
    },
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
  const blocks = applyRules(text, KEY_BLOCKS);
  const tails = maskKeyTails(blocks.text);
  const values = applyRules(tails.text, VALUE_RULES);
  return { text: values.text, count: blocks.count + tails.count + values.count };
}

/** For JSON.stringify: masks each text by itself. As JSON, a rule that takes the rest of a line would take the end of the JSON too. */
export const maskTexts = (_key: string, value: unknown): unknown => (typeof value === 'string' ? maskSecrets(value).text : value);

/** Masks the private keys of a whole file, line by line: an excerpt of it can begin in the middle of one. */
export function maskKeyBlocks(text: string): string {
  return text.includes('PRIVATE KEY') ? applyRules(text, KEY_BLOCKS_LINES).text : text;
}

/**
 * Masks like maskSecrets, but keeps every line break. A search matches the masked text, so a line
 * number still points at the right line, and a query can't probe a secret through the matches.
 */
export function maskSecretsKeepingLines(text: string): string {
  const blocks = maskKeyTails(maskKeyBlocks(text)).text;
  const out = applyRules(blocks, VALUE_RULES).text;
  const lines = blocks.split('\n');
  if (out.split('\n').length === lines.length) return out;
  // a rule changed the number of lines: mask line by line, which can't shift the numbering
  return lines.map((line) => applyRules(line, VALUE_RULES).text).join('\n');
}
