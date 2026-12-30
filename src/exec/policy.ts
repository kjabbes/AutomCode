import path from 'node:path';
import { behindWildcard, IS_WINDOWS, placeOfWord, samePath } from '../context/paths';
import { isSecretFolder, isSensitiveFile } from '../secrets/filter';
import { canNameFiles, gitAsks, gitDiffs, gitFolder, gitShows, namesGit } from './git';
import { DIAG_SYSTEM_COMMANDS, entryFor, READ_ONLY, readOnlyForms, takesAnyFile } from './reads';
import { startsScript } from './run';
import { pipesIn } from './sh';

/**
 * Which commands may run in Auto without asking (ARCHITECTURE.md, section 12).
 * In Manual every command asks; this only decides what Auto may skip.
 */
export interface CommandPolicy {
  /** READ_ONLY stands for AutomCode's own list (reads.ts), and every other entry for all commands that start with it */
  safe: readonly string[];
  denied: readonly string[];
  /** AutomCode's list has the commands for the system too */
  system?: boolean;
}

/**
 * Commands Auto runs by itself. Build and test commands run the project's own code (its scripts, its tests, its build steps)
 * with the full environment, so they are not here: add one to automcode.auto.safeCommands to let Auto run it without asking.
 */
export const DEFAULT_SAFE_COMMANDS: readonly string[] = [READ_ONLY];

const isOwnList = (entry: string): boolean => entry.trim().toLowerCase() === READ_ONLY;

/** True for a list with AutomCode's own in it. */
export const allowsReading = (policy: CommandPolicy): boolean => policy.safe.some(isOwnList);

/** What PowerShell runs itself: an entry of one word is no program. */
const CMDLETS = new Set(Object.keys(readOnlyForms(true, true)).map((c) => c.toLowerCase()));

/** The short names among them. The check of scripts asks PowerShell for all others. */
const FULL_NAMES = new Map([['dir', 'Get-ChildItem'], ['ls', 'Get-ChildItem'], ['type', 'Get-Content']]);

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
  /** it only reads, as AutomCode's own list says, so it gets the environment of exec/git.ts */
  reads?: boolean;
  /** it can be several commands in one, which only the check of scripts takes apart (diag/rate.ts) */
  several?: boolean;
  /** AutomCode's list doesn't have it, but the check of scripts can know it, such as cat on Windows */
  unlisted?: boolean;
}

/**
 * The only commands Diag mode runs with run_command (ARCHITECTURE.md, section 11). Fixed in code, not
 * read from automcode.auto.safeCommands, so a wider setting can't add writes to Diag. AutomCode's own list looks at
 * every word, so none has to be denied here: journalctl -u ssh reads.
 */
export const DIAG_POLICY: CommandPolicy = { safe: [READ_ONLY], denied: [], system: true };

/** The same with what the user has added to automcode.auto.deniedCommands. The entries it comes with would stop journalctl -u ssh. */
export const diagPolicyOf = ({ denied }: CommandPolicy): CommandPolicy => ({ ...DIAG_POLICY, denied: denied.filter((entry) => !DEFAULT_DENIED_COMMANDS.includes(entry)) });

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

/** What a word says behind an option: --output=x and PowerShell's -Path:x carry a path after the separator. */
export const behindOption = (word: string): string => (/^--?[\w-]+[=:]/.test(word) ? word.slice(word.search(/[=:]/) + 1) : word);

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

/** The name of a program without the ending that Windows doesn't need: docker.exe, npm.cmd. */
export const withoutEnding = (name: string): string => name.replace(/\.(?:exe|cmd)$/i, '');

function containsDenied(tokens: string[], entry: string[]): boolean {
  return entry.length > 0 && tokens.some((t, i) => sameWord(withoutEnding(t), withoutEnding(entry[0])) && deniedAt(tokens, i + 1, entry.slice(1)));
}

/** The first denied entry that a command has in it, unless one of the `allowed` extends it. */
export const deniedIn = (tokens: string[], denied: readonly string[], allowed: string[][] = []): string | undefined =>
  denied.find((entry) => {
    const deny = words(entry);
    return containsDenied(tokens, deny) && !allowed.some((a) => a.length > deny.length && containsDenied(a, deny));
  });

/**
 * Shell syntax that can chain, redirect, group, substitute or expand: never run without asking.
 * Parentheses and commas are here because `(rm x)` or `dir (Remove-Item x)` would otherwise hide a
 * denied word inside one token, where the word check can't see it. PowerShell splats a variable from
 * an @ that starts a word or follows a quote (`@PWD`, `""@PWD`).
 */
const SHAPE = /[;|<>`&$\r\n{}(),]|(?<![^\s"'])@/;

const QUOTED = /"[^"]*"|'[^']*'/g;

/**
 * A command of Git without the signs that are only text in its quotes: --format="%h | %an <%ae>". The others keep their
 * meaning there. Double quotes leave it to $ and `, and a Git from MSYS2 or Cygwin takes {a,b} and @file apart itself, but
 * "stash@{0}" is a name. A range such as 3,5 in `git blame -L 3,5 a.ts` stays one word for PowerShell, also without quotes.
 */
const withoutText = (cmd: string): string =>
  cmd
    .replace(QUOTED, (quoted) => quoted.replace(/[;|<>&(),]|(?<=\w@|\^)\{\w*\}/g, '_'))
    .replace(/(?<!\S)[1-9]\d{0,8},\+?[1-9]\d{0,8}(?=\s|$|:)/g, '_');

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

/**
 * With more of them, a check takes seconds, and VS Code stands still meanwhile: it looks up a file for each word, and asks Git about
 * each of its commands. One word of 60,000 dots also takes seconds. Small models that repeat themselves write such lines.
 */
const MOST_CHARS = 20_000;
const MOST_WORDS = 2000;
const MOST_GITS = 20;

/** Why nobody looks closer at a command or script, for a card: what it says goes on behind "It". */
export function notToCheck(text: string): string | undefined {
  const code = INVISIBLE.exec(text)?.[0].codePointAt(0);
  if (code !== undefined) return `has a character that doesn't show (U+${code.toString(16).toUpperCase().padStart(4, '0')}), so it can look different from what runs.`;
  const long = text.length > MOST_CHARS || text.split(/[\s,;|&]+/).length > MOST_WORDS || text.split(/\bgit\b/i).length > MOST_GITS + 1;
  return long ? 'is too long to check.' : undefined;
}

/**
 * Safe means all of: no chaining or redirection, on the list, matches no denied entry, and every path argument stays inside
 * the focus. A denied entry wins over an allowed one, unless the allowed one extends it (`npx tsc --noEmit` against `npx`).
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
  const windows = opts.windows ?? IS_WINDOWS;
  const asks = (why: string): Verdict => ({ safe: false, reason: `Needs your OK: ${why}` });
  if (!cmd) return { safe: false, reason: 'The command is empty.' };
  const unread = notToCheck(command);
  if (unread) return asks(`it ${unread}`);
  const tokens = tokenize(cmd);
  const git = /^git\s/i.test(cmd);
  const listed = allowsReading(policy) ? entryFor(tokens, windows, policy.system) : undefined;
  const reads = listed !== undefined && listed.misfit === undefined;
  if (listed && !windows) {
    // these take what is in quotes for a text, whatever signs it has
    const { pipes, sign } = pipesIn(cmd);
    if (pipes.join() !== cmd) return { ...asks(sign ? `contains "${sign}", which sh reads in its own way.` : 'it can be more than one command.'), several: true };
  } else {
    const sign = SHAPE.exec(git ? withoutText(cmd) : cmd)?.[0] ?? tokens.find((t) => t === STOP_PARSING);
    if (sign) return { ...asks(`contains ${/[\r\n]/.test(sign) ? 'a line break' : `"${sign}"`}, which can chain, redirect or expand commands.`), several: true };
    // /bin/sh reads a backslash as an escape: `.e\nv` runs as .env and `..\/x` as ../x, names the checks below can't see
    if (!windows && cmd.includes('\\')) return asks('contains "\\", which sh reads in its own way.');
  }
  // PowerShell reads curly quotes and dashes as quotes and parameter prefixes, and the word split below
  // can't see them: “..\outside\x” is a path outside the focus, and –Path is a parameter. Plain ASCII only, also around the
  // command: trim() takes spaces away that sh counts to a name.
  if (NON_ASCII.test(command)) return asks('contains a character outside plain ASCII. A shell can read some of those as quotes, dashes or spaces.');
  // git diff --output=x (and the like) writes a file: no command may do that without a card
  if (tokens.some((t) => /^--output(=|$)/.test(t))) return asks('--output writes a file.');
  const why = gitAsks(tokens, opts.base);
  if (why) return asks(why);
  const matched = policy.safe.filter((e) => !isOwnList(e)).map(words).filter((e) => startsWith(tokens, e));
  // a version check takes no other argument: `node --version --run script` would run a script
  const allowed = matched.filter((e) => !isVersionCheck(e) || tokens.length === e.length);
  // an entry for a command of PowerShell counts for its short names too, as in the check of scripts
  const full = windows ? FULL_NAMES.get(tokens[0].toLowerCase()) : undefined;
  const denied = deniedIn(tokens, policy.denied, allowed) ?? (full && deniedIn([full, ...tokens.slice(1)], policy.denied, allowed));
  if (denied) return asks(`"${denied}" always asks.`);
  if (!reads && allowed.length === 0) {
    if (listed) return asks(`"${listed.start}" is on the list of safe commands, but not with "${listed.misfit}".`);
    if (matched.length > 0) return asks(`"${matched[0].join(' ')}" takes no other argument.`);
    return { ...asks(`"${tokens.slice(0, git ? 2 : 1).join(' ')}" isn't on the list of safe commands.`), unlisted: true };
  }
  // sh puts in the names of files for a wildcard outside quotes. The others hand it on, and Git looks for the files itself
  const plain = reads && !windows && !git;
  const named = canNameFiles(tokens);
  const wildcards = plain
    ? (cmd.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).filter((t) => /[*?[\]]/.test(t.replace(QUOTED, '')))
    : named.filter((t) => /[*?[\]]/.test(t));
  // it picks files by name, and the name check below sees only the pattern: `type .en*` reads .env
  const wildcard = wildcards.find((t) => !plain || !takesAnyFile(tokens, t));
  if (wildcard) return asks(`${wildcard} has a wildcard, so this check can't see which files it takes.`);
  for (const t of wildcards.flatMap((w) => behindWildcard(w, opts.base))) {
    const real = opts.realPath?.(placeOfWord(t, opts.base, windows));
    if (real && !opts.inside(real)) return asks(`${t} leads to ${real}, outside the focus.`);
  }
  const shows = gitShows(tokens);
  const diffs = gitDiffs(tokens);
  // for git -C server/.kube show HEAD:./config, the name counts from there
  const dir = gitFolder(tokens, opts.base);
  const there = dir === opts.base ? [] : [opts.realPath?.(dir) ?? path.resolve(dir)];
  for (const base of [opts.base, ...there]) for (const t of [...named, ...there]) {
    const value = behindOption(t);
    if (value.startsWith('~')) return asks('points into your home folder.');
    // for grep and the others on the list for sh, "https://…", "TODO: x" and "std::vector" are only texts
    if (!plain) {
      if (/:\/\//.test(value)) return asks('contains a URL.');
      // Env:, HKLM:, Cert: and provider paths (FileSystem::…) reach beyond files. Git knows none of them: for git show,
      // HEAD:src/a.ts is a file in a commit, and for git log, format:%h says what to print
      if ((/^[a-z][\w-]+:/i.test(value) && !shows) || value.includes('::')) return asks(`${value} points to a PowerShell drive or provider.`);
    }
    const looksLikePath = /[\\/]/.test(value) || value.startsWith('.') || /^[a-zA-Z]:/.test(value);
    if (looksLikePath && !opts.inside(path.resolve(base, value))) return asks(`${value} is outside the focus.`);
    // a name can stand behind each of them, and with thousands that takes seconds
    if (value.split(/[:)]/).length > 101) return asks('has a word with more than 100 ":" or ")" in it.');
    const files = filesIn(value, base);
    // The checks above see the name as typed. An argument that names an existing file or folder is
    // judged by its real place on disk too: a short name (CREDEN~1.JSO), a link, or a bare name
    // such as notes.txt that sits outside a narrower focus
    const abs = path.resolve(base, value);
    const real = opts.realPath?.(placeOfWord(value, base, windows));
    // git diff doesn't always see that config is in .kube: for main:.kube the name is config, and for server\.kube it is "server\.kube"/config
    const folder = diffs && [...files, real ?? abs].some(isSecretFolder);
    if (folder || files.some((f) => isSensitiveFile(f))) return asks(`${value} may contain secrets.`);
    if (!real) continue;
    if (!opts.inside(real)) {
      const leads = path.relative(abs, real) !== '' ? ` leads to ${real}` : '';
      return asks(leads ? `${value}${leads}, outside the focus.` : `${value} is outside the focus.`);
    }
    if (isSensitiveFile(real)) return asks(`${value} is ${path.basename(real)}, which may contain secrets.`);
    // of a folder and a file, git diff compares the file with folder/<what stands behind its last />. For ..\config or CONFIG~1 that can be any file
    if (diffs && /[\\/]\.\.$|(?:^|[\\/])\.\.\\[^/]*$|~\d[^/]*$/.test(value)) return asks(`for ${value}, git diff can take another file.`);
  }
  return { safe: true, reads, reason: 'Safe: on the list of commands Auto may run by itself.' };
}

/**
 * What is left to check of a line with entries of the user's own, for the check of scripts. Such a line has nothing but them, one
 * after another (npm run build; npm test 2>&1), and then nothing is left, or one with filters behind it: npm test 2>&1 | tail -40.
 * An echo stands in its place then. Undefined for every other line: what is piped into an own entry could be a script for it, and
 * Git needs the settings that the user's commands don't get.
 */
export function besideOwn(line: string, policy: CommandPolicy, opts: PathCheck): string | undefined {
  if (notToCheck(line) || namesGit(line)) return undefined;
  // behind a cd, the names in the next command stand for other files, also when the user's list has it
  const denied = [...policy.denied, 'cd', 'chdir', 'sl', 'Set-Location', 'pushd', 'Push-Location', 'popd', 'Pop-Location'];
  // and on Windows a filter can get all variables of the environment out of a process
  if (opts.windows ?? IS_WINDOWS) denied.push('Get-Process', 'gps', 'ps');
  const isOwn = (part: string): boolean => {
    // a quote that is still open goes on behind the sign that ends the part
    if (/["']/.test(part.replace(QUOTED, ''))) return false;
    const { safe, reads } = classifyCommand(part.replace(/[ \t]2>&1[ \t\r]*$/, ''), { ...policy, denied }, opts);
    return safe && !reads;
  };
  if (line.split(/;|&&|\|\||\n/).every(isOwn)) return '';
  const [own, ...filters] = line.split('|');
  // a filter that names a folder doesn't read what it gets. For the check of scripts, hostname prints text like every other program
  return isOwn(own) && filters.every((f) => /^[^;&/\\\r\n]+$/.test(f)) ? `hostname |${filters.join('|')}` : undefined;
}

/** A command without the `cd /home/me/shop &&` in front that models like to write. In `cwd`, where the command starts, it changes nothing. */
export function withoutCd(command: string, cwd: string): string {
  const cmd = command.trim();
  const [all = '', to = ''] = /^(?:cd|Set-Location)\s+("[^"$`]+"|'[^']+'|[^\s"'`$;&|<>()]+)\s*(?:&&|;|\n)\s*/i.exec(cmd) ?? [];
  return to && cmd.length > all.length && samePath(placeOfWord(tokenize(to)[0], cwd), cwd) ? cmd.slice(all.length) : command;
}

/** True for a single command of Git that shows what is in files, whatever list it is on. It gets the environment of exec/git.ts, also after an OK. */
export const isGitView = (command: string, opts: PathCheck): boolean => gitShows(tokenize(command)) && classifyWords(command, { safe: ['git'], denied: [] }, opts).safe;

/**
 * Diag mode: a single command runs only if it is on AutomCode's own list, whatever the setting says, so a wider setting can't add
 * writes to Diag. The other checks are the same. Anything else is refused without a card, and so is a system command that asks
 * another computer.
 */
export function classifyDiagCommand(command: string, opts: PathCheck, policy = DIAG_POLICY): Verdict {
  const verdict = classifyCommand(command, policy, opts);
  if (!verdict.safe) return verdict;
  const [name, ...args] = tokenize(command.trim());
  if (DIAG_SYSTEM_COMMANDS.some((c) => sameWord(c, name))) {
    // -ComputerName srv, -Cn srv and -ComputerName:srv
    const remote = args.find((a) => a.startsWith('-') && isRemoteParameter(a.slice(1).replace(/:.*$/, '')));
    if (remote) return { safe: false, reason: `Needs your OK: ${remote} reaches another computer or signs in as someone else.` };
  }
  return { ...verdict, reason: 'Read-only: on the Diag list of commands that only read.' };
}
