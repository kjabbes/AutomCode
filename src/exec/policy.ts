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
export function classifyCommand(command: string, policy: CommandPolicy, opts: { base: string; inside(p: string): boolean }): Verdict {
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
  }
  return { safe: true, reason: 'Safe: on the list of read-only, build and test commands.' };
}
