import { stripVTControlCharacters } from 'node:util';

/**
 * Keeps secrets away from the model (ARCHITECTURE.md, section 15).
 *
 * Sensitive files are named by pattern and need the user's OK before anything of them is sent.
 * Content masking runs on everything a model reads, such as file excerpts, search hits and command output. It keeps the
 * name or prefix and replaces the value, so `API_KEY=«masked»` still tells the model what is there.
 *
 * A name counts as secret only when it ends in a secret word, so `token_type`, `tokenizer` and `passwordRequired` are not
 * masked. What the value has to look like depends on what stands in front of it:
 * - Behind a sign (`password: x`, `password = "x"`, `'password' => 'x'`), any value is masked that is no code, type or
 *   fill-in (harmless, isCode).
 * - Without one (`--password x`, a table, a sentence), the value has to look like a secret itself (looksSecret). In quotes
 *   (`--password "x"`, `WITH PASSWORD 'x'`), any value is masked there too.
 *
 * The rules stay away from ordinary code: `token = getToken()` and `this.password = password` are left alone, because a
 * model that sees mangled code writes broken edits. The rules can't find every secret.
 */
import { cut, oneLine } from '../shared/text';

export const MASK = '«masked»';

// ---------- files that hold secrets ----------

/**
 * The files that typically hold secrets, by name: `*` stands for any characters and `?` for one, and what has a folder
 * in front counts only in that folder. Git gets the same list (secretFilesForGit), so a new name goes only in here.
 */
const SECRET_FILES = [
  '.env*', '*.pem', '*.key', '*.pfx', '*.p12', '*key*.p8', '*.kdbx', '*.keystore', '*.jks', '*.ppk', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*',
  'credentials', 'credentials*.json', 'credentials.toml', 'secret.?*', 'secrets.?*', '.npmrc', '.netrc', '_netrc', '.pgpass', 'pgpass.conf', '.git-credentials',
  '.pypirc', '.my.cnf', '.dockercfg', '*htpasswd', '.vault?pass*', '*vault?pass*.txt', '.vault-token', 'rclone.conf', 'wp-config.php', '*.tfstate*',
  'unattend.xml', 'autounattend.xml',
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

// ---------- names ----------

/** One of several patterns. */
const either = (...patterns: (RegExp | string)[]): string => `(?:${patterns.map((p) => (typeof p === 'string' ? p : p.source)).join('|')})`;

/** The words that make a name secret, when they end it. `pass` alone is not one (see PASS), but `_pass` is. */
const SECRET_WORD = either(
  /passwor[dt]|kennwort|mot de passe|contraseña|passwd|pwd|passphrase|passcode|psk|_pass|credential/,
  /secret(?:[_.-]?key(?:[_-]?base)?|string)?/, // secret, secret_key, secret_key_base, SecretString
  /token(?<!publickeytoken)/, // the publicKeyToken of .NET is public
  /(?:api|access|private|auth|master|shared|signing)[_.-]?keys?/,
);

/** The word may carry an index: API_KEY_1, API_KEYS[0]. */
const KEY_END = String.raw`${SECRET_WORD}(?:\[\d{1,3}\]|[_-]?\d{1,3})?`;

/**
 * Lines of a .env, YAML or INI file also name a key with a _KEY suffix: MY_KEY=… (code does not, so `SORT_KEY = "name"` stays).
 * One character before _KEY is enough, as the rule takes the rest of the name before it; a + there made a long line take minutes.
 */
const LINE_KEY_END = either(KEY_END, '[A-Za-z0-9]_KEY');

/** `pass` as the whole name, or behind a dot. It counts only behind a sign, and not with every value (harmless). */
const PASS = /pass(?<![\w-]pass)/;

/** A whole name in front of a sign, and one at the beginning of a line. */
const NAME = String.raw`[\w.-]{0,200}${either(KEY_END, PASS)}`;
const LINE_NAME = String.raw`[\w.-]{0,200}${either(LINE_KEY_END, PASS)}`;
const SECRET_NAME = new RegExp(`${KEY_END}$`, 'i');

/** In a sentence and as the title of a column, the name has blanks: API key, Client secret. */
const NAME_IN_TEXT = either(KEY_END.replaceAll('[_', '[ _'), /(?:api|wlan|wi-?fi|netzwerk|zugangs|sicherheits)[ -]?schlüssel|zugangscode/);
/** A title can also be short or in the plural: PW, Passwords, Passwörter. */
const SECRET_TITLE = new RegExp(`(?:${NAME_IN_TEXT}s?|(?:pass|kenn)wörter|(?<![a-z])pw)$`, 'i');
/** Or it only begins with a password: Passwort Admin, Password for SAP, Pass. */
const LONG_TITLE = /^(?:passwor[dt]s?|passwörter|kennwort|pass|pw|mot de passe|contraseña)(?![\w-])/i;

/** The marks of a diff, a list, a quotation or a comment in front of a line: `+  - KEY=…`, `> KEY=…`, `# KEY = …`, `| | +KEY=…` (git log --graph). */
const MARKS = String.raw`[ \t]*(?:(?:[-+<>!|;#│]|\/{2,3})[ \t]*){0,8}`;

/** What a tool puts in front of a line of a file. */
const PLACE = either(
  // app.yaml:12: (grep, Select-String), 1a2b3c4 (Ann 2026-12-30 12) (git blame), @@ -1,2 +1,2 @@ (git diff)
  /(?=\S)[^\r\n]{0,300}?(?:[:=-]\d{1,7}[:=-]|[ \t]\d{1,7}\)|@@)/,
  /\d{1,7}[-:=.)]?/, // 12 (cat -n), 12: (grep -n)
  /(?!arn:)[\w.:/\\~@+%-]{1,300}:/, // app.yaml: (grep)
);

/** What can stand in front of a name at the beginning of a line. In an .npmrc file, that is the address of the registry. */
const FRONT = String.raw`${MARKS}(?:${PLACE}${MARKS})?(?:\/\/[\w.:/~@+%-]{1,300}:)?`;

/** The words of a secret name, for a quick look whether a line has one at all. It saves most of the time. */
const QUICK_LOOK = 'pass|pwd|psk|kennwort|contraseña|secret|token|key|credential';
// . stops at the same characters behind which ^ begins a line. With [^\r\n], a long text with U+2028 took seconds
const LINE_START = String.raw`^(?=.*?(?:${QUICK_LOOK}))${FRONT}`;

// ---------- values that are no secret ----------

/** One of several patterns, for a whole value. */
const oneOf = (...patterns: (RegExp | string)[]): RegExp => new RegExp(`^${either(...patterns)}$`, 'i');

/** Types, booleans, rights (id-token: write) and rules (password => hashed, required|min:8). */
const HARMLESS_WORD =
  /^(?:string|number|boolean|bool|any|unknown|object|null|none|nil|undefined|true|false|required|optional|str|int|read|write|hashed|encrypted|nullable|sometimes|confirmed|(?:min|max|between|same|regex|required_\w+):.*)!?$/i;

/** Variables, templates and the usual fill-ins. */
const PLACEHOLDER = oneOf(
  /\$(?:[{(].*|(?:[a-z_]\w*|\d+)(?:[^\w$].*)?)/, // $NAME, ${NAME}, $(command), $row['x']
  /#?\{(?!\s*\\*["']).*\}[#,;]?/, // {{ name }}, {name}, #{name}
  /%\w+%|%(?:\(\w+\))?[dsv]/, // %NAME%, %s, %(name)s
  /(?:process|import\.meta)\.env\.\w+/, // process.env.DB_PASSWORD_2
  /![a-z]\w*[ \t].*/, // !Ref Name, !vault | in YAML
  /https?:\/\/[\w.:-]+(?:\/[a-z_.-]*\d?)*/, // an address, made of words
  /\s*\+ .* \+\s*/, // "…" + name + "…"
  /<.*>|\[[\w .=-]+\]|\*+|x+|\.\.\.|changeme|example|your[_-].*|.*[_ -]here/, // <password>, [FILTERED], your-key
);

/** Short numbers (max_tokens: 4096), versions (^4.0.1) and dotted references (process.env.API_KEY). */
const NUMBER_OR_DOTTED = /^(?:\d{1,6}|0x[\dA-Fa-f]{1,8}|[\^~]?\d+(?:\.\d+)+|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$/;
/** A PIN or a password can be a number, so the number and dotted exemptions don't apply under these keys. */
const SECRET_KEY = /pass|pwd|kennwort|contraseña|secret/i;

/** A line of a .env file: KEY=value, where all of the line is the value. */
const isEnvLine = (key: string, sep: string): boolean => sep === '=' && key === key.toUpperCase();

function harmless(key: string, value: string, sep = ''): boolean {
  const v = value.trim();
  // $ecret-1 in a .env file is a password, $SECRET and ${secret} are variables
  if (isEnvLine(key, sep) && /^\$(?![{(]|[A-Z_][A-Z0-9_]*$|\d+$)/.test(v)) return false;
  // a type can be a union (string | null), and so can the rules for a field (required|min:8)
  if (v.split('|').every((w) => HARMLESS_WORD.test(w.trim())) || PLACEHOLDER.test(v)) return true;
  // pass: 3 is a threshold, pass: 100% and PASS: test_1 are results
  if (/^(?:.*\.)?pass$/i.test(key) && (!looksSecret(v) || !/[a-z]/i.test(v) || (key === 'PASS' && sep.includes(':')))) return true;
  // the shell's working folder has the name of a password
  if (/^(?:OLD)?PWD$/.test(key) && /^(?:\/|[a-z]:[\\/])/i.test(v)) return true;
  // a part with digits between its letters is no name: the token of Vault is hvs.CAESIJ1x…
  return !SECRET_KEY.test(key) && NUMBER_OR_DOTTED.test(v) && !v.split('.').some((part) => part.length >= 20 && /[a-z_$]\d+[a-z_$]+\d/i.test(part));
}

/** The name of a coding or a standard, or several of them: cat token | base64, | password | sha256 |, WPA2-PSK, AES-256-GCM. */
const CODING =
  /^(?:(?:base(?:32|58|64)(?:url)?|(?:sha-?(?:1|224|256|384|512)|md5|b2)(?:sum)?|utf-?8|[hre]s(?:256|384|512)|aes(?:-?(?:128|256))?|oauth2(?:\.\d)?|x509|argon2\w{0,2}|pbkdf2|ed25519|hmac|wpa[23]?|psk|gcm|cbc|rfc\d+|encoded)(?:[-_/]|$))+$/i;

/** What stands in many tables next to the name of a secret, and is none. */
const ORDINARY = oneOf(
  /(?:\d{4}|\d\d?)-\d\d?(?:-\d{1,4})?(?:t\d\d:.*)?|20\d\d-20\d\d|(?:[hqw]|[ck]w)\d{1,2}(?:[-/]\d{2,4})?/, // 2026-12-30T10:00, 15-20, 2026-2027, Q1/2027
  /[€£~≈≥≤±v]?(?:\d{1,4}(?:[.,:/'’]\d{1,4})+|\d{1,3})(?:[%€£]|[a-z]{1,2}|[kmg]ib|min|days|-(?:alpha|beta|rc)[.\d]*)?[*+.)]?/, // €0.15, 128'000, 12.5%, 90d, v2.1.0-rc1
  /\d{1,6}\/[a-z]{1,6}|[a-z]{1,6}\/\d{1,6}/, // 100/day, tcp/443
  /\w*(?:char2?|string|text|int|binary|decimal|numeric|float|bit|time)\(\d[\d,]*\)/, // varchar(255)
  /(?:alt|ctrl|strg|shift|cmd)\+.+/, // Ctrl+Shift+K
  /[a-z/]{1,4}\*+/, // Yes*
);

/**
 * A word that looks like a secret: it has a digit or a sign in it, and is no short number, version, path, option or variable,
 * no name of one (AUTH0_CLIENT_SECRET) or of a coding, no list of settings (docker build --secret id=npmrc,src=.npmrc), and nothing
 * ORDINARY. Behind a token or a key, a number (128000), a name with one (spacing-4) and the code of an error or an article
 * (AADSTS50126, AB-88123) are none either.
 */
const looksSecret = (value: string, name = 'password'): boolean =>
  value.length >= 4 &&
  /[\d!@#$%^&*+=~]/.test(value) &&
  !/\s|^(?:\W*$|\d{1,5}$|\d+(?:\.\d+)+$|[-*$%<{[/\\@~]|\.{1,2}[\\/[]|\w{1,6}[:=]|[A-Z\d]+(?:_[A-Z\d]+)+$)/.test(value) &&
  (SECRET_KEY.test(name) || !/^(?:(?:[a-z]+[-._])*\d{1,9}|[A-Z]+-?\d{1,8})$/.test(value)) &&
  !CODING.test(value) &&
  !ORDINARY.test(value) &&
  !harmless('password', value);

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
  return /^(?:pass|passwor[dt]|passwd|pwd|passphrase|kennwort|secret|token|key|credentials?|hash)$/.test(last) && (parts.length > 1 || key.toLowerCase().endsWith(last));
}

/** A parameter of an SQL statement: password = ?, = %s, = :password or = @password. */
const isSqlParameter = (key: string, value: string): boolean =>
  /^(?:\?|%s|%\(\w+\)s)(?:[\s,)]|$)/.test(value) || (/^[:@]/.test(value) && isReference(key, value.slice(1).replace(/[\s,)].*$/, '')));

/** What follows the opening bracket of a call or an index: the closing one, more on the next line, or nothing. */
const BRACKET = String.raw`[(\[<](?:.*[)\]>].*|.*[(\[{,]\s*|\s*)`;
/** Behind password=, a call has no digit in its name: xY7(k9 is a password. */
const CALL = oneOf(String.raw`[a-z_$][a-z_$.]*${BRACKET}`);
/** Code behind a colon, or behind a sign with blanks around it. */
const CODE = oneOf(
  String.raw`(?:await |new )?[@&:]{0,2}[a-z_$][\w$.?!:]* ?${BRACKET}`, // getToken(), new Secret(name), z.string().min(8), args[1]
  /[\w$.@&*!()[\]]+ (?:[+?=]|==|=>|\|\||&&) .*/, // prefix + name, a ? b : c, str = None
  /[a-z_$.@&*!()[\]]+ \| .*/, // bytes | bytearray, but not hunter2 | role: admin
  /[\w$.@&*!()[\]]+ (?:if .* else |(?:or|and) .*(?:[("'.]|None)).*/, // a if b else c, a or b.c
  /lambda\b.*|\w+->\w.*/, // lambda: name, creds->token
  /[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+;.*/, // Pointer.Zero;
  /:[a-z_]\w*[,;)]*/, // a :symbol of Ruby
);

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
  // a comparison, an object, a string such as b"…", and the field of an object: this.password = other
  if (/^@?[=>([{]/.test(value) || /^[fbru@$]{1,2}(["']).*\1/i.test(line) || /^(?:this|self)\./.test(key)) return true;
  if ((sep === '=' ? CALL : CODE).test(line) || isSqlParameter(key, value)) return true;
  const colon = sep.trim() === ':';
  // DB_PASSWORD: my_password can be the value itself, as in the env section of a YAML file
  if (!(colon && key === key.toUpperCase()) && isReference(key, value)) return true;
  if (!/[#;'",()[\]{}\x60]/.test(value)) return false;
  // the arguments of a call: password=pw, user=…, where a digit makes it more likely a password
  if (!colon) return (sep === '=' || SECRET_KEY.test(key) ? /^[A-Za-z_$.]+[,;)\]}]+:?(?:\s|$)/ : /^[\w$.]+[,;)\]}]+:?(?:\s|$)/).test(value);
  // after a colon, prose and code have several words, or one that ends in such a mark; a password is
  // one word with the marks in it, or with a character that code hardly uses
  return /\s/.test(value) || (/[;,()[\]{}'"\x60]$/.test(value) && !/[@%^~\\]/.test(value));
}

// ---------- parts of the rules ----------

/** A text whose secrets are masked, and how many they were. */
type Masked = { text: string; count: number };
type Rule = [RegExp, (...m: string[]) => string];

/** Masks the value behind what a pattern has in its first group, unless it is a fill-in. */
const behind = (m: string, lead: string, value = '', end = ''): string => (PLACEHOLDER.test(value) ? m : `${lead}${MASK}${end}`);

/**
 * A quoted value and its closing quote, which is the group `quote` of the pattern. An escaped quote and the
 * other kind of quote belong to the value: "a\"b", "it's". A string that ends in a backslash ("C:\dir\")
 * has no closing quote then, so it goes up to the next quote of any kind.
 */
const quotedValue = (quote: string): string => String.raw`((?:(?!${quote})(?:\\[^\r\n]|[^\\\r\n])){4,}?|[^"'\r\n]{4,}?)${quote}`;

/** The value in the rest of a line: a comment behind it stays. */
const withoutComment = (rest: string): string => (rest.match(/^(?:(?![ \t]#).)*/)?.[0] ?? '').trimEnd();

/** Between a name and a value in quotes: password: "x", 'password' => 'x', config["password"] = "x", password: str = "x". */
const SIGN = String.raw`\]?(?:[ \t]*:[ \t]*[\w&][\w.&<>?[\]]{0,40})?\s*(?:=>|:=|[:=])\s*`;

/** A field of an object, up to its value: name: x, "name": "x", name="x", <name>x, Name : x, ParameterKey: x. */
const field = (names: string): string => String.raw`\b(?:parameter|default)?(?:${names})(?:\\{0,3}["'])?\s*(?:=>|[:=>])\s*`;
/** A field that names a secret. */
const NAME_FIELD = String.raw`${field('name|key')}(?:\\{0,3}["'])?[\w.:/-]{0,100}?${LINE_KEY_END}(?![\w.:/-])`;
/** What stands between two fields of an object. A bracket, the next item of a list, an empty line or another tag ends it. */
const BETWEEN = String.raw`(?:(?![{}[\]()]|\n\s*\n|- ["'\w]|<(?!/|value|name|key))[^]){0,300}?`;
/** The value of a field: in quotes, or the rest of the line or of the element. */
const fieldValue = (quote: string): string => String.raw`(?:(\\{0,3}["'])${quotedValue(quote)}|([^\s"'{[(<][^\r\n<]*))`;
function maskField(m: string, lead: string, quote: string, quoted: string, rest = ''): string {
  const value = quoted || withoutComment(rest);
  // without quotes, 123 and random_password.db.result are values of the code
  if (value.length < 4 || harmless(quoted ? 'password' : 'token', value) || (rest && isCode('password', ':', value))) return m;
  // <value> and <string name="password"> can hold a label in the user's language
  if (/>\s*$/.test(lead) && !looksSecret(value)) return m;
  return `${lead}${quote}${MASK}${quote}${rest.slice(value.length)}`;
}

/** The inside of f"Bearer {token}", but not of f"hunter2{x}". */
const isTemplate = (value: string): boolean => value.includes('{') && !looksSecret(value.slice(0, value.indexOf('{')));

/** What a secret follows without a sign. Prose goes on in the same way ("--password without"), so a word has to look like one. */
const BEFORE_SECRET = either(
  // an option: --token x1, -Password "…", --api-key=x1, /pass:x1, also when the value is the next item of a list in YAML.
  // POST /token HTTP/1.1 is a path
  String.raw`(?:^|[\s"'\x60([])(?:--?|/(?=[\w-]{1,80}[:=]))[\w-]{0,60}?(?:${KEY_END}|pass|pw)(?:[ \t]*\n[ \t]*- |[ \t]+|[=:])`,
  // docker login -u me -p x1, sshpass -p x1, mysql -px1, machine x login me password x1
  /\b(?:login|sshpass)[ \t](?:[^\r\n]{0,200}?[ \t])?(?:-p[ \t]*|password[ \t]+)|\bmysql\w*[ \t](?:[^\r\n]{0,200}?[ \t])?-p/,
  /\bnet[ \t]+use[ \t](?:[^\r\n]{0,200}?[ \t])?(?:\\\\|\/user:)[^\s"']{1,200}[ \t]+(?!\/)/, // net use Z: \\nas\share x1 /user:me
  // WITH PASSWORD '…', storePassword "…", IDENTIFIED BY '…', define('DB_PASSWORD', '…'), ConvertTo-SecureString "…". In
  // read -p "Enter password " and getpass("Password "), the quote closes a string
  /password[ \t]+(?=["'][^\s,;)\]}])|\bidentified by[ \t]+(?=')/,
  String.raw`\bdefine\([ \t]*["']${LINE_NAME}["'],[ \t]*(?=["'])`,
  /\bConvertTo-SecureString(?:[ \t]+-\w{1,20}){0,3}[ \t]+(?=["'])/,
);

// ---------- private keys ----------

const PRIVATE_KEY = '(?:[A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?|OpenVPN Static key V1)';
/**
 * A key between its BEGIN and its END, and one in a single line whose END is missing (a JSON file that is cut).
 * A BEGIN alone, as in a program that reads keys, hides nothing.
 */
const WHOLE_KEY = new RegExp(
  String.raw`(-----BEGIN (${PRIVATE_KEY})-----)((?:(?!-----BEGIN)[^]){0,20000}?(?=-----END \2-----)|(?:\\{1,4}[nr]|[A-Za-z0-9+/=]){16,})`,
  'g',
);
const KEY_BEGIN_LINE = new RegExp(`-----BEGIN ${PRIVATE_KEY}-----(?!.*?-----)`);
const KEY_END_LINE = new RegExp(`^${FRONT}-----END ${PRIVATE_KEY}-----`);
/** What stands above the body of some keys: Proc-Type: 4,ENCRYPTED and an empty line. */
const KEY_HEAD_LINE = new RegExp(String.raw`^${FRONT}(?:[A-Z][\w-]+: .*)?$`);
const KEY_ROW = /[A-Za-z0-9+/=]{30}/;
/** A line of a key: it has only the characters of one, or a long row of them ("MIIE…\n" + in a program). */
const KEY_BODY_LINE = new RegExp(String.raw`^${FRONT}[A-Za-z0-9+/=]{4,200}\s*$|${KEY_ROW.source}`);

/** Masks private keys. A whole one takes one line then, and with keepLines as many as before. */
function maskKeys(text: string, keepLines: boolean): Masked {
  if (!/PRIVATE KEY|Static key/.test(text)) return { text, count: 0 };
  let count = 0;
  const lines = text
    .replace(WHOLE_KEY, (_m, begin: string, _name, key: string) => {
      const hidden = keepLines ? key.replace(/[^\n]+/g, (row) => (!row.trim() || row.endsWith(MASK) ? row : MASK)) : MASK;
      // the first look can have masked its lines already (maskBehind)
      if (hidden !== key && !key.includes(MASK)) count++;
      return begin + hidden;
    })
    .split('\n');
  // the text can also begin or end in the middle of a key (head, tail, git diff)
  const maskFrom = (first: number, step: 1 | -1): void => {
    let n = first;
    for (; KEY_BODY_LINE.test(lines[n] ?? ''); n += step) lines[n] = MASK;
    if (n !== first) count++;
  };
  lines.forEach((line, n) => {
    if (KEY_END_LINE.test(line)) maskFrom(n - 1, -1);
    if (!KEY_BEGIN_LINE.test(line)) return;
    let first = n + 1;
    while (KEY_HEAD_LINE.test((lines[first] ?? MASK).trimEnd())) first++;
    // below a BEGIN in the source of a program stands a word, and no key
    if (KEY_ROW.test(lines[first] ?? '')) maskFrom(first, 1);
  });
  return { text: lines.join('\n'), count };
}

// ---------- tables ----------

/** The text of a cell, which can be in quotes (CSV), or bold or code (Markdown). */
const cellText = (cell: string): string => cell.match(/[^\s"'*\x60](?:[^]*[^\s"'*\x60])?/)?.[0] ?? '';
/** Titles worth a look. */
const TITLES = new RegExp(`value|pw|schlüssel|${QUICK_LOOK}`, 'i');
/** Stands for a comma inside a cell of CSV ("Lee, Ann") while the line is cut. No text has this character. */
const COMMA = '\uffff';

/** The name of a secret in a cell: Password, API key (old), db_password:, Login/Passwort. */
function nameIn(cell: string): string {
  const name = cell.replace(/[ \t]*(?:\([^()]*\)|[:*])$/, '');
  return /^[\p{L}\d](?:[\p{L}\d _./&+-]|\p{L}['’]\p{L}){0,60}$/u.test(name) && (SECRET_TITLE.test(name) || LONG_TITLE.test(name)) ? name : '';
}

/** True for the secret in a cell. Under a long name (Password policy), it needs all four kinds of characters, or three and some length. */
function isCellSecret(value: string, name: string): boolean {
  if (!looksSecret(value, name) || SECRET_TITLE.test(name)) return looksSecret(value, name);
  const kinds = [/[A-Z]/, /\d/, /[^A-Za-z\d]/].filter((kind) => kind.test(value)).length;
  return /[a-z]/.test(value) && (kinds === 3 || (kinds === 2 && value.length >= 10));
}

/**
 * Masks the cells under a title such as Password, and those under Value when a name in the same row is secret (Get-ChildItem
 * env:). The titles have a line of dashes below them (Markdown, the answer of a database, PowerShell), or they begin a block
 * of CSV. Such words also stand in ordinary tables, so a cell is masked when it looks like a secret.
 */
function maskTables(text: string): Masked {
  const lines = text.split('\n');
  let count = 0;
  for (let n = 0; n + 1 < lines.length; n++) {
    const dashes = /^[\s|+]*--[-\s|+:]*$/.test(lines[n + 1]);
    // Windows PowerShell writes a line with the type above the titles of a CSV
    if ((!dashes && /^(?!#TYPE ).*\S/.test(lines[n - 1] ?? '')) || !TITLES.test(lines[n])) continue;
    const sep = lines[n].match(dashes ? /\|/ : /[;,\t]/)?.[0] ?? '';
    const cut = (line: string): string[] => (dashes ? line : line.replace(/"[^"]*"/g, (cell) => cell.replaceAll(sep, COMMA))).split(sep);
    // in a table of PowerShell nothing stands between the cells, and the dashes begin where the titles do
    const starts = dashes && !sep ? [...lines[n + 1].matchAll(/-+/g)].map((title) => title.index) : [];
    const first = sep ? cut(lines[n]) : starts.map((from, i) => lines[n].slice(from, starts[i + 1]));
    // no blank stands behind the comma in the titles of a CSV, as it does in code: import name, token
    if (first.length < 2 || (!dashes && !first.every((title) => /^"?[A-Za-z#][\w .#/-]{0,40}"?$/.test(title)))) continue;
    // what the value of a cell belongs to: a title such as Password, or, under Value, the secret name in its row
    const names = first.map((title) => cellText(title).slice(-99)).map((title) => (SECRET_TITLE.test(title) ? title : /^value$/i.test(title) ? 'value' : nameIn(title)));
    while (lines[++n]?.trim()) {
      const cells = sep ? cut(lines[n]) : (lines[n].match(/\S+\s*|\s+/g) ?? []);
      const named = cells.some((cell) => SECRET_NAME.test(cellText(cell)));
      let at = 0;
      let column = 0;
      const masked = cells.map((cell, i) => {
        // without a sign between the cells, a word belongs to the last title that begins before the word ends: a number stands
        // on the right, and can begin left of its title
        while (starts[column + 1] < at + cell.trimEnd().length) column++;
        at += cell.length;
        const name = names[sep ? i : column];
        const value = cellText(cell);
        const read = value.replaceAll(COMMA, sep);
        const secret = name === 'value' ? named && looksSecret(read) : name && isCellSecret(read, name);
        return secret ? cell.replace(value, () => MASK) : cell;
      });
      count += masked.filter((cell, i) => cell !== cells[i]).length;
      lines[n] = masked.join(sep).replaceAll(COMMA, sep);
    }
  }
  return { text: count ? lines.join('\n') : text, count };
}

/** A line of a cell that may have a name of its own: Passwort: x1. What is longer than that is no cell, but code. */
const OWN_NAME = new RegExp(`^(?=.{1,300}$).*(?:schlüssel|${QUICK_LOOK}).*[:=]`, 'i');

/** Masks the secrets in a cell. Its lines have " / " between them (documents/text.ts). `name` is the title, or the cell on the left. */
function maskCell(cell: string, name: string, first: boolean): Masked {
  let count = 0;
  const lines = cell.split(' / ').map((line, i) => {
    // the rules see the beginning of a row anyway
    const own = (i > 0 || !first) && OWN_NAME.test(line) ? maskByRules(line) : undefined;
    if (!own?.count && (!name || !isCellSecret(line, name))) return line;
    count++;
    return own?.count ? own.text : MASK;
  });
  return { text: lines.join(' / '), count };
}

/**
 * The same for the tables that AutomCode itself makes of Excel, Word, PDF and web pages. They have " | " between the cells and
 * no line of dashes. The name can also stand in the next filled cell on the left, or in the cell itself: SAP | Passwort: x1.
 */
function maskCells(text: string): Masked {
  if (!text.includes(' | ')) return { text, count: 0 };
  let count = 0;
  let titles: string[] = [];
  const lines = text.split('\n').map((line, n, all) => {
    const parts = line.split(' | ');
    // the row of a table in Markdown has one more at each end, and a diff has its mark in front. **Password** is bold there
    const cells = parts.map((part) => (/[^\s|+-](?:.*[^\s|])?/.exec(part)?.[0] ?? '').replace(/^(\*\*|[*\x60])([^*\x60]+)\1$/, '$2'));
    // an empty line can be the end of a table, and it stands between all rows of a web page
    const begins = !all[n - 1]?.trim();
    if (cells.filter(Boolean).length < 2) {
      if (line.trim() && begins) titles = []; // text ends a table, but a heading between two rows doesn't
      return line;
    }
    const names = cells.map(nameIn);
    let left = '';
    let hits = 0;
    const masked = parts.map((part, i) => {
      // below a title, Password123 is no name
      const cell = maskCell(cells[i], names[i] && !titles[i] ? '' : left || titles[i], i === 0);
      if (cells[i]) left = names[i];
      hits += cell.count;
      return cell.count ? part.replace(cells[i], () => cell.text) : part;
    });
    // a row with a name and its value has no titles, and neither has a row with a value under one, or code: f() -> str | AccessToken
    if (hits === 0 && names.some(Boolean) && (begins || !cells.some((cell, i) => cell && titles[i]))) {
      titles = cells.some((cell) => /[={}\x60]|->|:\s|;$|\w[<[]|\w\(\)/.test(cell)) ? [] : names;
    }
    count += hits;
    return masked.join(' | ');
  });
  return { text: count ? lines.join('\n') : text, count };
}

// ---------- the rules ----------

/**
 * They run one after the other, each on the text that the one above it left, so a value can be masked already.
 * The first group of a pattern is what stands in front of the value. It stays, and only the value goes.
 */
const RULES: Rule[] = [
  // well-known token formats
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, behind],
  [/\b(gh[pousr]_)[A-Za-z0-9]{20,}\b/g, behind],
  [/\b(github_pat_)[A-Za-z0-9_]{20,}/g, behind],
  [/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{16,}/g, behind],
  [/\b((?:sk|rk|pk)_(?:live|test)_)[A-Za-z0-9]{10,}/g, behind],
  [/\b(npm_)[A-Za-z0-9]{30,}\b/g, behind],
  [/\b(xox[abprs]-)[A-Za-z0-9-]{10,}/g, behind],
  [/\b(AIza)[0-9A-Za-z_-]{30,}/g, behind],
  [/\b(AGE-SECRET-KEY-1)[0-9A-Z]{58}\b/g, behind],
  // GitLab, Vault, SendGrid, Google, PyPI, DigitalOcean, Grafana, Tailscale, Atlassian, Hugging Face, and the bots of Discord
  [/\b(glpat-|hv[brs]\.|SG\.|ya29\.|pypi-AgE|dop_v1_|glsa_|tskey-[a-z]+-|ATATT3x|hf_)(?=[\w.=-]{0,200}\d)[\w.=-]{20,}/g, behind],
  [/\b[MNO](?=[\w-]*\d)[\w-]{23,27}\.[\w-]{6}\.(?=[\w-]*\d)[\w-]{27,40}/g, () => MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, () => `eyJ${MASK}`],
  // in base64, as Kubernetes keeps them: a private key (-----BEGIN, and PRIVATE in one of the three ways that base64 can write
  // it) and the logins of Docker ({"auths":)
  [/\b(?:LS0tLS1CRUdJTi(?=[A-Za-z0-9+/]{0,40}(?:UFJJVkFUR|BSSVZBVE|QUklWQVRF))|eyJhdXRocyI6)[A-Za-z0-9+/=]{16,}/g, () => MASK],
  // the hash of a password behind the name of its user: /etc/shadow, .htpasswd
  [/(:\$(?:apr1|[156y]|2[abxy]|argon2\w{1,2})\$)[\w./$=,+-]{20,}/g, behind],
  // credentials in URLs: scheme://user:password@host (the user may be empty). The length of the scheme is limited:
  // without it, one long line could take minutes
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]*:)([^\s@/]+)(@)/gi, behind],
  // a token in place of the user, as git remote -v shows it: long and with a digit. Behind it can stand :x-oauth-basic or a :
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/)(?=[^\s/:@]*\d)([^\s/:@?#]{20,})((?::[^\s/@]*)?@)/gi, behind],
  // Password=… in connection strings, up to the next ; or quote, and in the middle of a line. After a ; or a quote it is a
  // connection string. After $, this. or `const … = ` it is code, where a string has quotes. A value in quotes has its own
  // rule below, also when they have a backslash
  [
    /([;"'][ \t]*|\$|\b(?:const|let|var|val|string)\s+|\b(?:this|self)\.)?\b(Password|Pwd|Passwd|AccountKey|SharedAccessKey)(\s*=\s*)((?!\\{1,3}["'])[^;"'\s][^;"'\r\n]*)(?=([^\r\n]{0,200}))/gi,
    (m, before, key, sep, value, rest) => {
      const connection = /^[;"']/.test(before);
      // `-var password=x` on a command line declares nothing
      const declared = before !== '' && (sep !== '=' || !/\s$/.test(before));
      if (!connection && (declared || isCode(key, sep, value, value + rest))) return m;
      return harmless(key === 'PWD' ? key : 'Password', value, sep) ? m : `${before}${key}${sep}${MASK}`;
    },
  ],
  // Authorization: Bearer with a token that has a digit (or is long): "Bearer authentication" is prose, "Bearer 2.0" a version
  [/\b(Bearer\s+)((?=[A-Za-z0-9._~+/=-]*\d)(?=[A-Za-z0-9._~+/=-]*[A-Za-z])[A-Za-z0-9._~+/=-]{16,}|[A-Za-z0-9._~+/=-]{30,})/gi, behind],
  // the other Authorization schemes
  [/\b(Authorization["']?\s*[:=]\s*["']?(?:Basic|Token|ApiKey|Digest)\s+)([^\s"',;)]{8,})/gi, behind],
  // the login of Docker and npm is user:password in base64: "auth": "…" and _auth=…
  [
    /(\b_?auth(?:\\{0,3}["'])?\s*[:=]\s*(?:\\{0,3}["'])?)([A-Za-z0-9+/]{8,}={0,2})/g,
    (m, lead, value) => (/^[ -~]+:[ -~]+\s*$/.test(Buffer.from(value, 'base64').toString('latin1')) ? `${lead}${MASK}` : m),
  ],
  // curl -u user:password
  [/(\s-u\s*["']?(?!\d+:)[^\s:"'+%()]+:)(?!\/\/|\\)([^\s"']{4,})/g, behind],
  // a URL's query string, where the parameter name ends in a secret word: ?token=…, &X-Amz-Signature=…
  [/([?&][\w.-]{0,100}(?:token|secret|password|passwd|pwd|pass|signature|sig|api[_-]?key|auth)(?:[_-][\w.-]{0,100})?=)(?!=)([\w.~%+/=-]{8,})/gi, behind],
  // a header whose name begins with X-, in a command, in code or alone: curl -H X-Functions-Key:x1, "X-Api-Key": "x1"
  [
    /(\bX-[\w-]{0,60}(?:key|token|secret|password)(?:\\{0,3}["'])?\s*[:=]\s*(\\{0,3}["'])?)([^\s"'\\,;]{8,})/gi,
    (m, lead, quote, value) => (value.startsWith(MASK) || harmless(quote ? 'password' : 'token', value) || (!quote && isCode('token', ':', value)) ? m : `${lead}${MASK}`),
  ],
  // a name and its value in quotes (see SIGN), in JSON, code and config. In JSON inside a JSON string, and in a command inside
  // one, each quote has a backslash, and one without it ends that string: "password=\"" + password.
  // In ? 'password' : 'text' the name is a value itself. A - in front belongs to the name, but not in -"password": "x" of a diff
  [
    new RegExp(String.raw`(\?\s*)?(?<![\w.]|-(?!\\{0,3}["']))(\\{0,3}["'])?(${NAME})\2(${SIGN}(?:[fbru@$]{1,2}(?=["']))?)(\\{0,3}(["']))(?!\6)${quotedValue('\\5')}`, 'gi'),
    (m, choice, nameQuote, key, sign, q, _quote, value) =>
      (choice && sign.trim() === ':') || harmless(key, value) || (/[f$][r@]?$/i.test(sign) && isTemplate(value)) ? m : `${choice}${nameQuote}${key}${nameQuote}${sign}${q}${MASK}${q}`,
  ],
  // <password>…</password>, also with the value one element deeper (unattend.xml of Windows), and the key of a Wi-Fi profile
  [
    new RegExp(String.raw`(<(?:[\w.-]{1,40}:)?(${NAME}|keymaterial)(?:\s[^<>]{0,300})?>(?:\s*<value>)?)([^<>\s]{4,})(?=</)`, 'gi'),
    (m, tag, key, value) => (harmless(key, value) || isReference(key, value) ? m : `${tag}${MASK}`),
  ],
  // the name in one field and the value in another: `- name: DB_PASSWORD` and `value: …` (Kubernetes), Name and Value in a list
  // of PowerShell, <add key="DbPassword" value="…"/>, <entry key="db.password">…</entry>. Or the name stands in front of an
  // object: variable "db_password" { default = "…" }
  [
    new RegExp(String.raw`((?:${NAME_FIELD}|${LINE_KEY_END}["']\s*[:=]?\s*\{)${BETWEEN}(?:${field('value|default')}|>))${fieldValue('\\2')}`, 'gim'),
    maskField,
  ],
  // the new value in a diff: it stands below the old one, which is masked already
  [new RegExp(String.raw`(${field('value|default')}["']?${MASK}[^\r\n]{0,300}\r?\n\+\s*["'<]?${field('value|default')})${fieldValue('\\2')}`, 'gi'), maskField],
  // the same with the value first, in quotes (JSON, XML)
  [new RegExp(String.raw`(${field('value')})(\\{0,3}["'])${quotedValue('\\2')}(?=${BETWEEN}${NAME_FIELD})`, 'gi'), maskField],
  // KEY=value, KEY: value or KEY = value on its own line (.env, YAML, INI, a set or export line, $env:KEY), also behind what
  // a tool or a diff puts there (FRONT). A trailing "# comment" stays, and so does code (isCode). After `KEY: |` in YAML, the
  // value is on the next line
  [
    new RegExp(
      String.raw`(${LINE_START}(?:(?:export|set|setx|ENV|-e)[ \t]+|\$env:)?)(${LINE_NAME})([ \t]*[:=][ \t]*(?:[|>][-+\d]{0,2}[ \t]*\r?\n[-+]?[ \t]+)?)([^\s#][^\r\n]*)$`,
      'gim',
    ),
    (m, lead, key, sep, rest) => {
      const value = withoutComment(rest);
      // the value on the next line, masked behind what a tool puts there (maskBehind)
      if (sep.includes('\n') && value.endsWith(MASK)) return m;
      if (value.startsWith(MASK)) {
        // masked above: stays when a comment, the end of a string or the next pair of a connection string
        // follows; anything else is the rest of the password
        if (/^(?:;\s.*|["'\x60][\s;,)+]*|(?:;(?:[\w .-]+=[^;]*)?)*)$/.test(value.slice(MASK.length))) return m;
      } else if (value.length < 4 || harmless(key, value, sep) || isCode(key, sep, value)) return m;
      return `${lead}${key}${sep}${MASK}${rest.slice(value.length)}`;
    },
  ],
  // the same without a sign, behind set, setx, export or ENV. Without those too, it is a row of a table (Get-ChildItem env:) or
  // of a .netrc file: there the name is in capitals or a password, and the value has to look like a secret. Behind the value of a
  // command can stand a comment, the next command, or the /M of setx
  [
    new RegExp(
      String.raw`(${LINE_START})((?:export|setx|set(?:env)?(?:[ \t]+-\w{1,3})?|ENV)[ \t]+)?([\w.-]{0,200}${LINE_KEY_END})([ \t]+)(?:(["'])${quotedValue('\\5')}|(\S{4,}))(?=[ \t]*($|\/m[ \t]*$|[&|;#]))`,
      'gim',
    ),
    (m, lead, set, key, blanks, q, quoted, word, end) => {
      const value = quoted || word;
      const command = set && !set.startsWith('Set'); // "Set password policy" is a sentence
      if (end && !command) return m;
      if (key !== key.toUpperCase() && !(command ? SECRET_NAME : /passw/i).test(key)) return m;
      const secret = command || (looksSecret(value, key) && !isCode('password', ':', value)); // password varchar(255) is a column
      return harmless(key, value) || value.startsWith(MASK) || !secret ? m : `${lead}${set}${key}${blanks}${q}${MASK}${q}`;
    },
  ],
  // KEY=value inside a line: docker run -e DB_PASSWORD=…, set "API_KEY=…", Environment=API_TOKEN=…, web1 ansible_password=x1, and in Markdown `DB_PASSWORD=…`
  // In the source of a program a line begins and ends at an escaped line break: 'DEBUG=true\nAPI_KEY=…\nPORT=80'
  [
    new RegExp(String.raw`(\\[nrt]|[^\w.$%&?\\-])(\w*${LINE_KEY_END})=((?:[^\s"'\x60\\]|\\(?![nrt"'\x60]))+)(?=([^\r\n]{0,200}))`, 'gi'),
    (m, before, key, value, rest) => {
      if (value.length < 4 || value.startsWith(MASK) || isCode(key, '=', value, value + rest)) return m;
      if (!isEnvLine(key, '=')) {
        // a name in small letters can be code, so only a word that looks like a secret counts. AWS has the ID of a key in Credential=
        const word = /^[^|;,&<>()]{4,}(?![^|;,&<>)])/.exec(value)?.[0] ?? '';
        const secret = looksSecret(word, key) && SECRET_NAME.test(key) && !/credential$/i.test(key);
        return secret ? `${before}${key}=${MASK}${value.slice(word.length)}` : m;
      }
      // a fill-in can have blanks: API_KEY=<your key>
      const fillIn = /^(?:<[^<>]*>|\[[^[\]]*\])(?!\w)/.exec(value + rest)?.[0];
      // f(a, API_KEY=None) and f(a, API_KEY=API_KEY) are calls
      const argument = value.replace(/[,;)]{1,9}$/, '');
      return harmless(key, fillIn ?? argument, '=') || argument === key ? m : `${before}${key}=${MASK}`;
    },
  ],
  // what follows an option or a login (see BEFORE_SECRET)
  [
    new RegExp(String.raw`(${BEFORE_SECRET})(?:(\\{0,3}["'])${quotedValue('\\2')}|([^\s"'\x60|;&<>()]{4,}))`, 'gim'),
    (m, lead, q, quoted, word) => ((q ? harmless('password', quoted) : !looksSecret(word, lead)) ? m : `${lead}${q}${MASK}${q}`),
  ],
  // the next argument of a call or the next item of a list: setProperty("api_key", "x1"), ["--token", "x1"]
  [
    new RegExp(String.raw`((?:\([ \t]*["'][\w.-]{0,100}|["']--?[\w-]{0,60})${SECRET_WORD}["'],\s*)(["'])${quotedValue('\\2')}`, 'gi'),
    (m, lead, q, value) => (looksSecret(value, lead) ? `${lead}${q}${MASK}${q}` : m),
  ],
  // in a text, at the end of a line or of a string: New password: x1, **API key:** x1, Key Content : x1 (netsh wlan),
  // curl -H "Private-Token: x1"
  [
    new RegExp(String.raw`((?:${NAME_IN_TEXT}|key content)\**[ \t]*:\**[^\S\r\n]+["'\x60]?)([^\s"'\x60]{4,}?)(?=\\{0,3}["'\x60]|\\[nr]|[^\S\r\n]*$)`, 'gim'),
    (m, lead, word) => (!looksSecret(word, lead) || isCode('password', ':', word) ? m : `${lead}${MASK}`),
  ],
];

// ---------- masking ----------

function mask(text: string, keepLines: boolean): Masked {
  const masked = maskAll(text, keepLines);
  if (!text.includes('\x1b')) return masked;
  // a code for a colour can stand between a name and its value, as in the log of a build. The text loses its codes only then
  const plain = maskAll(stripVTControlCharacters(text), keepLines);
  return plain.count > masked.count ? plain : masked;
}

function maskAll(text: string, keepLines: boolean): Masked {
  const behind = maskBehind(text);
  const all = maskPlain(behind.text, keepLines);
  return { text: all.text, count: behind.count + all.count };
}

/** What a tool puts in front of every line of a file. */
const EACH_LINE = new RegExp(
  `^${either(
    /\^?[\da-f]{4,40}\b[^\r\n]{0,300}?[ \t]\d{1,7}\) ?/, // 1a2b3c4 (Ann 2026-12-30 12) (git blame)
    /(?:[^\r\n:]{1,300}:){1,2}\d{1,7}:/, // app.yaml:12: (grep, Select-String)
    /[^\r\n:]{1,300}?-\d{1,7}-/, // app.yaml-13- (grep -A)
    /[ \t]*\d{1,7}[-:\t]/, // 12: (grep -n), 12 (cat -n)
    /[ \t]*(?:Line[ \t]*: |"Line":[ \t]+")/, // Line : (Select-String as a list), "Line": "
  )}`,
  'i',
);

/** Where the hunk of a diff begins. git log --graph has its own lines in front of it. */
const HUNK = /^((?:[| ] )*)@@ /m;

/**
 * A name can stand on the line above its value, as in Kubernetes. Behind what a tool puts in front of each line, the rules don't
 * see that. So they get these lines without it first, and of a diff the old file and then the new one.
 */
function maskBehind(whole: string): Masked {
  const diff = HUNK.test(whole);
  const fronts = diff ? [/^[ -](?!-- )/, /^[ +](?!\+\+ )/] : [EACH_LINE];
  return fronts.reduce<Masked>(({ text, count }, front) => {
    const lines = text.split('\n');
    let graph = 0;
    const found = lines.flatMap((line, at) => {
      if (diff) graph = HUNK.exec(line)?.[1].length ?? graph;
      const taken = front.exec(line.slice(graph))?.[0];
      return taken === undefined ? [] : [{ at, taken: line.slice(0, graph) + taken }];
    });
    const more = maskPlain(found.map(({ at, taken }) => lines[at].slice(taken.length)).join('\n'), true);
    if (more.count === 0) return { text, count };
    more.text.split('\n').forEach((line, i) => (lines[found[i].at] = found[i].taken + line));
    return { text: lines.join('\n'), count: count + more.count };
  }, { text: whole, count: 0 });
}

function maskPlain(text: string, keepLines: boolean): Masked {
  const keys = maskKeys(text, keepLines);
  const cells = maskCells(keys.text);
  const tables = maskTables(cells.text);
  const rules = maskByRules(tables.text);
  return { text: rules.text, count: keys.count + cells.count + tables.count + rules.count };
}

function maskByRules(text: string): Masked {
  let out = text;
  let count = 0;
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

/** Masks secret values in text. Returns the masked text and how many values were masked. */
export const maskSecrets = (text: string): Masked => mask(text, false);

/** For JSON.stringify: masks each text by itself. As JSON, a rule that takes the rest of a line would take the end of the JSON too. */
export const maskTexts = (_key: string, value: unknown): unknown => (typeof value === 'string' ? maskSecrets(value).text : value);

/**
 * Masks like maskSecrets, but keeps every line break. A search matches the masked text, so a line
 * number still points at the right line, and a query can't probe a secret through the matches.
 */
export const maskSecretsKeepingLines = (text: string): string => mask(text, true).text;

/** What stands in a text in place of each «masked» that maskSecretsKeepingLines made. Each row of a private key is one value. */
export function secretsIn(text: string, masked: string): string[] {
  // a text that only shows its secrets without codes for colours is masked without them
  const own = (masked.includes('\x1b') ? text : stripVTControlCharacters(text)).split('\n');
  return masked.split('\n').flatMap((line, n) => {
    if (line === own[n]) return [];
    const [first, ...parts] = line.split(MASK);
    let from = first.length;
    return parts.map((part, i) => {
      const to = i === parts.length - 1 ? own[n].length - part.length : own[n].indexOf(part, from + 1);
      const value = own[n].slice(from, to);
      from = to + part.length;
      return value;
    });
  });
}

/** How many secrets are masked in a text. Several masked lines in a row are the inside of one private key. */
export const countMasked = (text: string): number => text.match(new RegExp(`(?:^${MASK}\\n)*${MASK}`, 'gm'))?.length ?? 0;

/** A text as a title or as one line of a list. Masked first, because what a cut leaves of a secret looks like none. */
export const maskedLine = (text: string, max: number): string => cut(oneLine(maskSecrets(text).text), max);

/** What an error says first, as such a line. */
export const errorLine = (error: string): string => maskedLine(error.replace(/^Error:\s*/, '').trim().split('\n')[0], 200);
