import path from 'node:path';
import { isSensitiveFile } from '../secrets/filter';

/**
 * Which commands may run in Auto without asking (ARCHITECTURE.md, section 12).
 * In Manual every command asks; this only decides what Auto may skip.
 */
export interface CommandPolicy {
  safe: readonly string[];
  denied: readonly string[];
}

/**
 * Commands Auto runs by itself. Build and test commands run the project's own code (its scripts,
 * its tests, its build steps) with the full environment, so they are not here: add one to
 * automcode.auto.safeCommands to let Auto run it without asking.
 */
export const DEFAULT_SAFE_COMMANDS = [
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
  'npm --version',
  'python --version',
];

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
 * The only commands Diag mode runs (ARCHITECTURE.md, section 11). Fixed in code, not read from
 * automcode.safeCommands, so a wider setting can't add writes to Diag. No npm test or build here:
 * they write files.
 */
export const DIAG_COMMANDS = [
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
  'npm --version',
  'python --version',
];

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

function containsSequence(tokens: string[], entry: string[]): boolean {
  for (let i = 0; i + entry.length <= tokens.length; i++) {
    if (entry.every((w, j) => sameWord(tokens[i + j], w))) return true;
  }
  return false;
}

/**
 * Shell syntax that can chain, redirect, group, substitute or expand: never run without asking.
 * Parentheses and commas are here because `(rm x)` or `dir (Remove-Item x)` would otherwise hide a
 * denied word inside one token, where the word check can't see it.
 */
const SHAPE = /[;|<>`&$\r\n{}(),]|@\(/;

/** Anything outside tab and printable ASCII. */
const NON_ASCII = /[^\t\x20-\x7E]/;

/** `node --version` and the like: such an entry matches only the whole command. */
const isVersionCheck = (entry: string[]): boolean => /^(--version|-V)$/.test(entry[entry.length - 1] ?? '');

/**
 * Safe means all of: no chaining or redirection, starts with an allowed entry, matches no
 * denied entry, and every path argument stays inside the focus. A denied entry wins over an
 * allowed one, unless the allowed one extends it (`npx tsc --noEmit` against `npx`).
 */
export interface PathCheck {
  /** where relative arguments start: the command's working folder */
  base: string;
  /** true when a path lies in the focus; looks only at the path */
  inside(p: string): boolean;
  /** the real path of an existing file or folder, with links, junctions and 8.3 short names resolved; undefined when it doesn't exist */
  realPath?(p: string): string | undefined;
}

export function classifyCommand(command: string, policy: CommandPolicy, opts: PathCheck): Verdict {
  const cmd = command.trim();
  if (!cmd) return { safe: false, reason: 'The command is empty.' };
  const shape = SHAPE.exec(cmd);
  if (shape) {
    const what = shape[0] === '\n' || shape[0] === '\r' ? 'a line break' : `"${shape[0]}"`;
    return { safe: false, reason: `Needs your OK: contains ${what}, which can chain, redirect or expand commands.` };
  }
  // PowerShell reads curly quotes and dashes as quotes and parameter prefixes, and the word split below
  // can't see them: “..\outside\x” is a path outside the focus, and –Path is a parameter. Plain ASCII only.
  if (NON_ASCII.test(cmd)) {
    return { safe: false, reason: 'Needs your OK: contains a character outside plain ASCII. PowerShell reads curly quotes and dashes as quotes and parameters.' };
  }
  const tokens = tokenize(cmd);
  // git diff --output=x (and the like) writes a file: no command may do that without a card
  if (tokens.some((t) => /^--output(=|$)/.test(t))) return { safe: false, reason: 'Needs your OK: --output writes a file.' };
  // git -O<file> reads an order file, which can be outside the focus
  if (/^git$/i.test(tokens[0] ?? '') && tokens.some((t) => /^-O/.test(t))) return { safe: false, reason: 'Needs your OK: -O reads an order file.' };
  const matched = policy.safe.map(words).filter((e) => startsWith(tokens, e));
  // a version check takes no other argument: `node --version --run script` would run a script
  const allowed = matched.filter((e) => !isVersionCheck(e) || tokens.length === e.length);
  if (allowed.length === 0 && matched.some(isVersionCheck)) {
    return { safe: false, reason: `Needs your OK: "${matched.find(isVersionCheck)?.join(' ')}" takes no other argument.` };
  }
  for (const deny of policy.denied.map(words)) {
    if (!containsSequence(tokens, deny)) continue;
    const extended = allowed.some((a) => a.length > deny.length && startsWith(a, deny));
    if (!extended) return { safe: false, reason: `Needs your OK: "${deny.join(' ')}" always asks.` };
  }
  if (allowed.length === 0) return { safe: false, reason: `Needs your OK: "${tokens[0]}" isn't on the list of safe commands.` };
  for (const t of tokens.slice(1)) {
    // --output=x and PowerShell's -Path:x carry a path after the separator
    const value = /^--?[\w-]+[=:]/.test(t) ? t.slice(t.search(/[=:]/) + 1) : t;
    // A wildcard picks files by name, and the name check below sees only the pattern: `type .en*` reads .env
    if (/[*?[\]]/.test(t)) return { safe: false, reason: `Needs your OK: ${t} has a wildcard, which may match secret files.` };
    if (/:\/\//.test(value)) return { safe: false, reason: 'Needs your OK: contains a URL.' };
    if (value.startsWith('~')) return { safe: false, reason: 'Needs your OK: points into your home folder.' };
    // Env:, HKLM:, Cert: and provider paths (FileSystem::…) reach beyond files
    if (/^[a-z][\w-]+:/i.test(value) || value.includes('::')) {
      return { safe: false, reason: `Needs your OK: ${value} points to a PowerShell drive or provider.` };
    }
    const looksLikePath = /[\\/]/.test(value) || value.startsWith('.') || /^[a-zA-Z]:/.test(value);
    if (looksLikePath && !opts.inside(path.resolve(opts.base, value))) {
      return { safe: false, reason: `Needs your OK: ${value} is outside the focus.` };
    }
    if (isSensitiveFile(value)) return { safe: false, reason: `Needs your OK: ${value} may contain secrets.` };
    // The checks above see the name as typed. An argument that names an existing file or folder is
    // judged by its real place on disk too: a short name (CREDEN~1.JSO), a link, or a bare name
    // such as notes.txt that sits outside a narrower focus
    const abs = path.resolve(opts.base, value);
    const real = opts.realPath?.(abs);
    if (!real) continue;
    if (!opts.inside(real)) {
      const leads = path.relative(abs, real) !== '' ? ` leads to ${real}` : '';
      return { safe: false, reason: leads ? `Needs your OK: ${value}${leads}, outside the focus.` : `Needs your OK: ${value} is outside the focus.` };
    }
    if (isSensitiveFile(real)) return { safe: false, reason: `Needs your OK: ${value} is ${path.basename(real)}, which may contain secrets.` };
  }
  return { safe: true, reason: 'Safe: on the list of commands Auto may run by itself.' };
}

/**
 * Diag mode: a command runs only if it is on DIAG_COMMANDS and passes the same checks as every other
 * command (shape, denied entries, paths inside the focus). Anything else is refused without a card.
 */
export function classifyDiagCommand(command: string, opts: PathCheck): Verdict {
  // classifyCommand refuses --output for every mode, so a Diag command can't write a file either
  const verdict = classifyCommand(command, { safe: DIAG_COMMANDS, denied: DEFAULT_DENIED_COMMANDS }, opts);
  return verdict.safe ? { safe: true, reason: 'Read-only: on the Diag list of commands that only read.' } : verdict;
}
