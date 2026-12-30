import path from 'node:path';
import { IS_WINDOWS } from '../context/paths';
import { isSecretFolder, isSensitiveFile } from '../secrets/filter';
import { canNameFiles, gitAsks, gitDiffs, gitShows } from './git';
import { startsScript } from './run';

/**
 * Which commands may run in Auto without asking (ARCHITECTURE.md, section 12).
 * In Manual every command asks; this only decides what Auto may skip.
 */
export interface CommandPolicy {
  safe: readonly string[];
  denied: readonly string[];
}

/**
 * Commands Auto runs by itself. Every entry must only read, because Diag builds on this list. Build
 * and test commands run the project's own code (its scripts, its tests, its build steps) with the
 * full environment, so they are not here: add one to automcode.auto.safeCommands to let Auto run it
 * without asking. npm --version is not here either: a project's .npmrc can name the npm that answers.
 */
export const DEFAULT_SAFE_COMMANDS: readonly string[] = [
  'git status',
  'git diff',
  'git log',
  'git show',
  'git branch --list',
  'git rev-parse',
  'dir',
  'ls',
  'Get-ChildItem',
  'Get-Content',
  'type',
  'Select-String',
  'node --version',
  'python --version',
];

/** What Diag may ask this PC on top: PowerShell commands that only read. A script may use them too (diag/rate.ts). */
export const DIAG_SYSTEM_COMMANDS: readonly string[] = [
  'Get-Service',
  'Get-Process',
  'Get-WinEvent',
  'Get-EventLog',
  'Get-HotFix',
  'Get-ComputerInfo',
  'Get-NetTCPConnection',
  'Get-NetIPConfiguration',
  'Get-NetIPAddress',
  'Get-NetRoute',
  'Get-NetAdapter',
  'Get-NetFirewallProfile',
  'Get-DnsClientServerAddress',
  'Get-Volume',
  'Get-Disk',
  'Get-PhysicalDisk',
  'Get-Partition',
  'Get-PSDrive',
  'Get-PnpDevice',
  'Get-MpComputerStatus',
  'Get-ScheduledTask',
  'Get-ScheduledTaskInfo',
];

/**
 * The only commands Diag mode runs with run_command (ARCHITECTURE.md, section 11). Fixed in code, not
 * read from automcode.auto.safeCommands, so a wider setting can't add writes to Diag.
 */
export const DIAG_COMMANDS: readonly string[] = [...DEFAULT_SAFE_COMMANDS, ...DIAG_SYSTEM_COMMANDS];

/** Those of them that PowerShell runs itself: an entry of one word is no program. */
const CMDLETS = new Set(DIAG_COMMANDS.filter((c) => !c.includes(' ')).map((c) => c.toLowerCase()));

/** The parameters, with their aliases, that send a command to another computer or sign in as someone else. */
const REMOTE_PARAMETERS = ['computername', 'cn', 'cimsession', 'session', 'pssession', 'credential', 'pscomputername', 'servername', '__server', 'ipaddress', 'storagefileserver', 'policystore'];

/** PowerShell takes any beginning of a parameter's name, so -Comp and -C count too. */
export const isRemoteParameter = (name: string): boolean => name !== '' && REMOTE_PARAMETERS.some((p) => p.startsWith(name.toLowerCase()));

export const DEFAULT_DENIED_COMMANDS = [
  'git push',
  'git reset',
  'git clean',
  'git checkout --',
  'git rebase',
  'git branch -d',
  'git branch -D',
  'rm',
  'del',
  'erase',
  'rd',
  'rmdir',
  'Remove-Item',
  'ri',
  'npm install',
  'npm i',
  'npm ci',
  'npm uninstall',
  'npm publish',
  'npx',
  'pip',
  'winget',
  'choco',
  'scoop',
  'curl',
  'wget',
  'Invoke-WebRequest',
  'Invoke-RestMethod',
  'iwr',
  'irm',
  'ssh',
  'scp',
  'Set-ExecutionPolicy',
  'reg',
  'sc',
  'net',
  'netsh',
  'schtasks',
  'Start-Process',
  'saps',
  'runas',
  'shutdown',
  'Restart-Computer',
  'Stop-Computer',
  'format',
  'diskpart',
  'icacls',
  'takeown',
  'Invoke-Expression',
  'iex',
];

export interface Verdict {
  safe: boolean;
  /** shown on the command card */
  reason: string;
}

/**
 * Splits a command into words the way a shell does: quotes group, also in the middle of a word
 * (--output="a b" is one word, `--output=a b`), and are removed.
 */
export function tokenize(command: string): string[] {
  const out: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) out.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) out.push(word);
  return out;
}

const words = (entry: string): string[] => entry.trim().split(/\s+/).filter(Boolean);

/** Case-sensitive only where git cares (branch -d vs -D). */
function sameWord(a: string, b: string): boolean {
  if (/^-[a-zA-Z]$/.test(a) || /^-[a-zA-Z]$/.test(b)) return a === b;
  return a.toLowerCase() === b.toLowerCase();
}

function startsWith(tokens: string[], entry: string[]): boolean {
  return entry.length > 0 && entry.length <= tokens.length && entry.every((w, i) => sameWord(tokens[i], w));
}

/**
 * True when the words of a denied entry follow each other in the command from `at` on. Between two of
 * them there may be options, each with a value of its own: `git -C . push` is a `git push`.
 */
function deniedAt(tokens: string[], at: number, entry: string[]): boolean {
  if (entry.length === 0) return true;
  for (let i = at; i < tokens.length; i++) {
    if (sameWord(tokens[i], entry[0]) && deniedAt(tokens, i + 1, entry.slice(1))) return true;
    const option = tokens[i].startsWith('-') || (tokens[i - 1] ?? '').startsWith('-');
    if (!option) return false;
  }
  return false;
}

function containsDenied(tokens: string[], entry: string[]): boolean {
  return entry.length > 0 && tokens.some((t, i) => sameWord(t, entry[0]) && deniedAt(tokens, i + 1, entry.slice(1)));
}

/**
 * Shell syntax that can chain, redirect, group, substitute or expand: never run without asking.
 * Parentheses and commas are here because `(rm x)` or `dir (Remove-Item x)` would otherwise hide a
 * denied word inside one token, where the word check can't see it. PowerShell splats a variable from
 * an @ that starts a word or follows a quote (`@PWD`, `""@PWD`).
 */
const SHAPE = /[;|<>`&$\r\n{}(),]|(?<![^\s"'])@/;

/**
 * A command of Git without the signs that are only text in its quotes: --format="%h | %an <%ae>". The others keep their
 * meaning there. Double quotes leave it to $ and `, and a Git from MSYS2 or Cygwin takes {a,b} and @file apart itself.
 */
const withoutText = (cmd: string): string => cmd.replace(/"[^"]*"|'[^']*'/g, (quoted) => quoted.replace(/[;|<>&(),]/g, '_'));

/**
 * PowerShell doesn't take the text behind this word apart, and puts in the value of %VAR% there. The word counts, not how it is
 * written: --"%" does the same.
 */
const STOP_PARSING = '--%';

/** Anything outside tab and printable ASCII. */
const NON_ASCII = /[^\t\x20-\x7E]/;

/**
 * A word that PowerShell reads as tokenize() does: bare, in quotes, or with its end in quotes (HEAD:"my file.ts"). Of others it
 * makes more words. It ends one at the closing quote it began with ('-1'--output=x), and -Path.env and ."x" at the dot.
 */
const PLAIN_WORD = /(?<!\S)(?!-[a-z_][^\s"':]*(?:\.|:-)|(?:-[a-z_][^\s"':]*:)?\.["'])[^\s"']*(?:"[^"]+"|'[^']+')?/gi;

/**
 * Why PowerShell, or the program it starts, can read other words in a command than the rules do, which go by tokenize().
 * With /bin/sh they are the same: there, a backslash asks.
 */
function otherWords(cmd: string): string | undefined {
  // what is left behind a closing quote doesn't begin a word, so it stays
  if (cmd.replace(PLAIN_WORD, '').trim()) return 'because of its quotes or a dot, PowerShell can read other words in it than the ones shown.';
  const tokens = tokenize(cmd);
  const [name] = tokens;
  if (CMDLETS.has(name.toLowerCase())) return undefined;
  // Windows hands a program all its words as one line, in which 'a" --output=x "b' and "a b\" end elsewhere
  if (tokens.some((t) => /"|\s.*\\$/.test(t))) return `because of a quote in a word or a "\\" at its end, ${name} can get other words than the ones shown.`;
  // npm and many others are batch files: there, Windows puts in the value of %NAME%, takes each ^ away and reads & and | as its own
  const sign = /^git$/i.test(name) && !startsScript(name) ? undefined : /[%^;|<>&(),]/.exec(cmd)?.[0];
  return sign && `contains "${sign}", which Windows reads in its own way when ${name} is a batch file.`;
}

/**
 * The files a word can name. Git has the name of one in a commit behind a colon (HEAD:./.kube/config), or behind what it says
 * about a path in brackets (:(top).env), and a range can have one on each side.
 */
const filesIn = (word: string, base: string): string[] =>
  [word, ...word.split(/\.{2,}/)]
    .flatMap((part) => [part, ...[...part.matchAll(/[:)]/g)].map((sign) => part.slice(sign.index + 1))])
    .filter(Boolean)
    .map((name) => path.resolve(base, name));

/** `node --version` and the like: such an entry matches only the whole command. */
const isVersionCheck = (entry: string[]): boolean => /^(--version|-V)$/.test(entry[entry.length - 1] ?? '');

/** Where a command runs and what counts as inside the focus. */
export interface PathCheck {
  /** where relative arguments start: the command's working folder */
  base: string;
  /** true when a path lies in the focus; looks only at the path */
  inside(p: string): boolean;
  /** the real path of an existing file or folder, with links, junctions and 8.3 short names resolved; undefined when it doesn't exist */
  realPath?(p: string): string | undefined;
  /** namelessContent of exec/git.ts, which asks Git what the words stand for. Missing where Git may not run yet */
  namelessContent?(tokens: readonly string[], base: string): string | undefined;
  /** the shell's rules: PowerShell on Windows, /bin/sh elsewhere (default: this system) */
  windows?: boolean;
}

/** Characters that don't show, or that turn the reading direction. */
const INVISIBLE = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/u;

/** What a card says about a command or script with such a character. */
export function hiddenIn(text: string): string | undefined {
  const code = INVISIBLE.exec(text)?.[0].codePointAt(0);
  return code === undefined ? undefined : `has a character that doesn't show (U+${code.toString(16).toUpperCase().padStart(4, '0')}), so it can look different from what runs.`;
}

/**
 * Safe means all of: no chaining or redirection, starts with an allowed entry, matches no
 * denied entry, and every path argument stays inside the focus. A denied entry wins over an
 * allowed one, unless the allowed one extends it (`npx tsc --noEmit` against `npx`).
 * And the words these rules go by have to be the ones that run, and must not stand for a file they don't name.
 */
export function classifyCommand(command: string, policy: CommandPolicy, opts: PathCheck): Verdict {
  const verdict = classifyWords(command, policy, opts);
  if (!verdict.safe) return verdict;
  const why = ((opts.windows ?? IS_WINDOWS) ? otherWords(command.trim()) : undefined) ?? opts.namelessContent?.(tokenize(command), opts.base);
  return why ? { safe: false, reason: `Needs your OK: ${why}` } : verdict;
}

function classifyWords(command: string, policy: CommandPolicy, opts: PathCheck): Verdict {
  const cmd = command.trim();
  if (!cmd) return { safe: false, reason: 'The command is empty.' };
  const hidden = hiddenIn(cmd);
  if (hidden) return { safe: false, reason: `Needs your OK: it ${hidden}` };
  const tokens = tokenize(cmd);
  const sign = SHAPE.exec(/^git\s/i.test(cmd) ? withoutText(cmd) : cmd)?.[0] ?? tokens.find((t) => t === STOP_PARSING);
  if (sign) {
    const what = /[\r\n]/.test(sign) ? 'a line break' : `"${sign}"`;
    return { safe: false, reason: `Needs your OK: contains ${what}, which can chain, redirect or expand commands.` };
  }
  // /bin/sh reads a backslash as an escape: `.e\nv` runs as .env and `..\/x` as ../x, names the checks below can't see
  if (!(opts.windows ?? IS_WINDOWS) && cmd.includes('\\')) {
    return { safe: false, reason: 'Needs your OK: contains "\\", which /bin/sh reads as an escape, so the names it runs can differ from the ones shown.' };
  }
  // PowerShell reads curly quotes and dashes as quotes and parameter prefixes, and the word split below
  // can't see them: “..\outside\x” is a path outside the focus, and –Path is a parameter. Plain ASCII only.
  if (NON_ASCII.test(cmd)) {
    return { safe: false, reason: 'Needs your OK: contains a character outside plain ASCII. PowerShell reads curly quotes and dashes as quotes and parameters.' };
  }
  // git diff --output=x (and the like) writes a file: no command may do that without a card
  if (tokens.some((t) => /^--output(=|$)/.test(t))) return { safe: false, reason: 'Needs your OK: --output writes a file.' };
  const git = gitAsks(tokens, opts.base);
  if (git) return { safe: false, reason: `Needs your OK: ${git}` };
  const matched = policy.safe.map(words).filter((e) => startsWith(tokens, e));
  // a version check takes no other argument: `node --version --run script` would run a script
  const allowed = matched.filter((e) => !isVersionCheck(e) || tokens.length === e.length);
  if (allowed.length === 0 && matched.some(isVersionCheck)) {
    return { safe: false, reason: `Needs your OK: "${matched.find(isVersionCheck)?.join(' ')}" takes no other argument.` };
  }
  for (const deny of policy.denied.map(words)) {
    if (!containsDenied(tokens, deny)) continue;
    const extended = allowed.some((a) => a.length > deny.length && containsDenied(a, deny));
    if (!extended) return { safe: false, reason: `Needs your OK: "${deny.join(' ')}" always asks.` };
  }
  if (allowed.length === 0) return { safe: false, reason: `Needs your OK: "${tokens[0]}" isn't on the list of safe commands.` };
  const diffs = gitDiffs(tokens);
  for (const t of canNameFiles(tokens)) {
    // --output=x and PowerShell's -Path:x carry a path after the separator
    const value = /^--?[\w-]+[=:]/.test(t) ? t.slice(t.search(/[=:]/) + 1) : t;
    // A wildcard picks files by name, and the name check below sees only the pattern: `type .en*` reads .env
    if (/[*?[\]]/.test(t)) return { safe: false, reason: `Needs your OK: ${t} has a wildcard, which may match secret files.` };
    if (/:\/\//.test(value)) return { safe: false, reason: 'Needs your OK: contains a URL.' };
    if (value.startsWith('~')) return { safe: false, reason: 'Needs your OK: points into your home folder.' };
    // Env:, HKLM:, Cert: and provider paths (FileSystem::…) reach beyond files. Git knows none of them: for git show,
    // HEAD:src/a.ts is a file in a commit, and for git log, format:%h says what to print
    if ((/^[a-z][\w-]+:/i.test(value) && !gitShows(tokens)) || value.includes('::')) {
      return { safe: false, reason: `Needs your OK: ${value} points to a PowerShell drive or provider.` };
    }
    const looksLikePath = /[\\/]/.test(value) || value.startsWith('.') || /^[a-zA-Z]:/.test(value);
    if (looksLikePath && !opts.inside(path.resolve(opts.base, value))) {
      return { safe: false, reason: `Needs your OK: ${value} is outside the focus.` };
    }
    const named = filesIn(value, opts.base);
    // The checks above see the name as typed. An argument that names an existing file or folder is
    // judged by its real place on disk too: a short name (CREDEN~1.JSO), a link, or a bare name
    // such as notes.txt that sits outside a narrower focus
    const abs = path.resolve(opts.base, value);
    // Windows takes a .. away first. Elsewhere it goes up from where a link leads: docs/.. can be any folder
    const real = opts.realPath?.((opts.windows ?? IS_WINDOWS) ? abs : path.isAbsolute(value) ? value : `${opts.base}/${value}`);
    // git diff doesn't always see that config is in .kube: for main:.kube the name is config, and for server\.kube it is "server\.kube"/config
    const folder = diffs && [...named, real ?? abs].some(isSecretFolder);
    if (folder || named.some((f) => isSensitiveFile(f))) return { safe: false, reason: `Needs your OK: ${value} may contain secrets.` };
    if (!real) continue;
    if (!opts.inside(real)) {
      const leads = path.relative(abs, real) !== '' ? ` leads to ${real}` : '';
      return { safe: false, reason: leads ? `Needs your OK: ${value}${leads}, outside the focus.` : `Needs your OK: ${value} is outside the focus.` };
    }
    if (isSensitiveFile(real)) return { safe: false, reason: `Needs your OK: ${value} is ${path.basename(real)}, which may contain secrets.` };
    // of a folder and a file, git diff compares the file with folder/<what stands behind its last />. For ..\config or CONFIG~1 that can be any file
    if (diffs && /[\\/]\.\.$|(?:^|[\\/])\.\.\\[^/]*$|~\d[^/]*$/.test(value)) {
      return { safe: false, reason: `Needs your OK: for ${value}, git diff can take another file.` };
    }
  }
  return { safe: true, reason: 'Safe: on the list of commands Auto may run by itself.' };
}

/** True for a single command of Git that shows what is in files, whatever list it is on. It gets the environment of exec/git.ts, also after an OK. */
export const isGitView = (command: string, opts: PathCheck): boolean => gitShows(tokenize(command)) && classifyWords(command, { safe: ['git'], denied: [] }, opts).safe;

/**
 * Diag mode: a command runs only if it is on DIAG_COMMANDS and passes the same checks as every other
 * command (shape, denied entries, paths inside the focus). Anything else is refused without a card,
 * and so is a system command that asks another computer.
 */
export function classifyDiagCommand(command: string, opts: PathCheck): Verdict {
  // classifyCommand refuses --output for every mode, so a Diag command can't write a file either
  const verdict = classifyCommand(command, { safe: DIAG_COMMANDS, denied: DEFAULT_DENIED_COMMANDS }, opts);
  if (!verdict.safe) return verdict;
  const [name, ...args] = tokenize(command.trim());
  if (DIAG_SYSTEM_COMMANDS.some((c) => sameWord(c, name))) {
    // -ComputerName srv, -Cn srv and -ComputerName:srv
    const remote = args.find((a) => a.startsWith('-') && isRemoteParameter(a.slice(1).replace(/:.*$/, '')));
    if (remote) return { safe: false, reason: `Needs your OK: ${remote} reaches another computer or signs in as someone else.` };
  }
  return { safe: true, reason: 'Read-only: on the Diag list of commands that only read.' };
}
