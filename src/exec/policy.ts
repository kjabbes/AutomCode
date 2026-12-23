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
  'npm test',
  'npm run test',
  'npm run lint',
  'npm run build',
  'npm run typecheck',
  'npx tsc --noEmit',
  'dotnet build',
  'dotnet test',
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

/** Shell syntax that can chain, redirect, substitute or expand: never run without asking. */
const SHAPE = /[;|<>`&$\r\n{}]|@\(/;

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
  const tokens = tokenize(cmd);
  const allowed = policy.safe.map(words).filter((e) => startsWith(tokens, e));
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
    // the checks above see the name as typed: an 8.3 short name such as CREDEN~1.JSO, or a link,
    // names another file on disk
    const abs = path.resolve(opts.base, value);
    const real = opts.realPath?.(abs);
    if (!real) continue;
    if (path.relative(abs, real) !== '' && !opts.inside(real)) return { safe: false, reason: `Needs your OK: ${value} leads to ${real}, outside the focus.` };
    if (isSensitiveFile(real)) return { safe: false, reason: `Needs your OK: ${value} is ${path.basename(real)}, which may contain secrets.` };
  }
  return { safe: true, reason: 'Safe: on the list of read-only, build and test commands.' };
}

/**
 * Diag mode: a command runs only if it is on DIAG_COMMANDS and passes the same checks as every other
 * command (shape, denied entries, paths inside the focus). Anything else is refused without a card.
 */
export function classifyDiagCommand(command: string, opts: PathCheck): Verdict {
  // git diff --output=<file> writes a file, and Diag never writes
  if (tokenize(command).some((t) => /^--output(=|$)/.test(t))) {
    return { safe: false, reason: 'Needs your OK: --output writes a file.' };
  }
  const verdict = classifyCommand(command, { safe: DIAG_COMMANDS, denied: DEFAULT_DENIED_COMMANDS }, opts);
  return verdict.safe ? { safe: true, reason: 'Read-only: on the Diag list of commands that only read.' } : verdict;
}
