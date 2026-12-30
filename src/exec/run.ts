import { spawn, spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { IS_WINDOWS } from '../context/paths';

/** How one program runs. */
export interface ProgramOptions {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  /** keep at most this much of the end of the output (default 64 KB) */
  maxChars?: number;
  /** its environment variables (default: AutomCode's own) */
  env?: NodeJS.ProcessEnv;
  /** what it reads from stdin; nothing when missing */
  input?: string;
  /** each piece as it comes. Two of them can share a code for a colour, so `plainText` reads all that is kept */
  onOutput?(text: string): void;
}

/** How a command runs in the shell. */
export interface RunOptions extends Omit<ProgramOptions, 'input'> {
  shell: 'powershell' | 'pwsh';
  /**
   * PowerShell prints for a model to read, not for a person at a window: errors as text when they
   * happen (with -EncodedCommand, Windows PowerShell 5.1 writes them as XML after everything else),
   * all columns of a wide table, and a short table at the end, which `exit` would drop.
   */
  readable?: boolean;
}

export interface RunResult {
  exitCode: number | null;
  output: string;
  /** the start of the output was dropped */
  truncated: boolean;
  timedOut: boolean;
  stopped: boolean;
  /** the shell or the program couldn't be started */
  error?: string;
}

/** PowerShell leaves out the columns of a table that don't fit its window: 120 characters, unless it is told more. */
const WIDE = 'try { $Host.UI.RawUI.BufferSize = New-Object System.Management.Automation.Host.Size 400, 3000 } catch { }';
/** PowerShell 7 draws a frame around an error. Like this it prints one as 5.1 does, and diag/output.ts can shorten it. */
const PLAIN_ERRORS = '$ErrorView = "NormalView"';

/**
 * Windows PowerShell takes a command from the first folder with a module that has it. A project can lie in one of these
 * folders, and a Get-ChildItem that a model writes there would run as dir. So the folder with the real ones comes first.
 */
const OWN_MODULES_FIRST = '$env:PSModulePath = "$PSHOME\\Modules;$env:PSModulePath"';

/**
 * The script PowerShell runs: UTF-8 output, then the command, then the command's own exit code
 * (powershell -Command only reports 0 or 1 otherwise).
 */
function powershellScript(command: string, { readable, env }: Pick<RunOptions, 'readable' | 'env'>): string {
  return [
    '$ProgressPreference = "SilentlyContinue"',
    // what runs without a card has an environment of its own. In what the user approved, the modules count as in their terminal
    ...(env ? [OWN_MODULES_FIRST] : []),
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    ...(readable ? [WIDE, PLAIN_ERRORS] : []),
    '$global:LASTEXITCODE = $null',
    command,
    '$__automcodeOk = $?',
    '$__automcodeExit = if ($null -ne $global:LASTEXITCODE) { $global:LASTEXITCODE } elseif ($__automcodeOk) { 0 } else { 1 }',
    // `exit` drops what isn't printed yet: PowerShell holds a table back for a moment to measure its columns
    readable ? '$Host.SetShouldExit($__automcodeExit)' : 'exit $__automcodeExit',
  ].join('\n');
}

/** A text in quotes for PowerShell, which gets it unchanged. Each single quote is written twice, also the four curly ones, which end a text there too. */
export const psQuoted = (text: string): string => `'${text.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

/** The same for sh, and for settings that Git gets in a variable: '\'' ends the text, adds the quote and starts the text again. */
export const shQuoted = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;

const SYSTEM_VARIABLES = new Set([
  'ALLUSERSPROFILE', 'APPDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'COMPUTERNAME', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA',
  'NUMBER_OF_PROCESSORS', 'OS', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'PSMODULEPATH', 'PUBLIC', 'SESSIONNAME', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
  'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ', 'USER', 'XDG_RUNTIME_DIR',
]);

/**
 * Only the variables that Windows, macOS or Linux itself sets. The others can hold keys, and a script can reach them in ways
 * no check of its text finds: a process as JSON lists them all. So a script that nobody approved gets these.
 */
export function systemVariables(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => SYSTEM_VARIABLES.has(name.toUpperCase())));
}

/** The value of one of them, for the check of a script. The script gets the same. */
export const systemVariable = (name: string): string | undefined => (SYSTEM_VARIABLES.has(name.toUpperCase()) ? process.env[name] : undefined);

const system32 = (...parts: string[]): string => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...parts);

/** Whether something has this name. A link counts as it is, also one that leads nowhere: Git takes such a HEAD too. */
export function isThere(file: string): boolean {
  try {
    return Boolean(lstatSync(file)); // stat can't follow the link that the Microsoft Store puts there for pwsh
  } catch {
    return false;
  }
}

/** The folders of PATH, without one like ./node_modules/.bin, which is another one in each project. Windows writes the name in more ways than one. */
export const programFolders = (env: NodeJS.ProcessEnv): string[] =>
  (env.PATH ?? env.Path ?? env.path ?? '')
    .split(path.delimiter)
    .map((d) => d.replace(/^"|"$/g, ''))
    .filter((d) => path.isAbsolute(d));

/** The first file with one of these names in a folder of PATH. */
const onPath = (env: NodeJS.ProcessEnv, ...names: string[]): string | undefined =>
  programFolders(env)
    .flatMap((d) => names.map((name) => path.join(d, name)))
    .find(isThere);

/**
 * Whether PowerShell finds a script for this name before a program. For a batch file, cmd.exe reads the words once more: it
 * puts in the value of %NAME%, and & starts a command. Some tools for developers bring a git.bat along.
 */
export const startsScript = (name: string, env: NodeJS.ProcessEnv = process.env): boolean =>
  /\.(?:ps1|bat|cmd)$/.test(onPath(env, ...['ps1', 'com', 'exe', 'bat', 'cmd'].map((end) => `${name}.${end}`)) ?? '');

/**
 * The shell with its full path. For a bare name Windows looks into the working folder first, so a
 * powershell.exe in a project would run in place of the real one.
 */
export function shellPath(shell: RunOptions['shell'], env: NodeJS.ProcessEnv = process.env): string | undefined {
  return shell === 'powershell' ? system32('WindowsPowerShell', 'v1.0', 'powershell.exe') : onPath(env, 'pwsh.exe');
}

/** The ssh program: on Windows the one that comes with it and knows the user's agent, else the first in PATH. */
export function sshPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!IS_WINDOWS) return onPath(env, 'ssh');
  const own = system32('OpenSSH', 'ssh.exe');
  return isThere(own) ? own : onPath(env, 'ssh.exe');
}

function killTree(pid: number): void {
  if (IS_WINDOWS) {
    spawn(system32('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/**
 * Runs PowerShell code of AutomCode's own and returns what it prints; undefined when it fails, takes
 * too long or is stopped. `input` goes in over stdin: text from a model is data here, and never
 * becomes a part of the code.
 */
export function runOwnPowerShell(code: string, input: string, opts: Pick<RunOptions, 'shell' | 'timeoutMs' | 'signal'>): Promise<string | undefined> {
  const exe = shellPath(opts.shell);
  if (!IS_WINDOWS || !exe || opts.signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${OWN_MODULES_FIRST}\n${code}`], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const stop = (): void => {
      if (child.pid) killTree(child.pid);
    };
    const timer = setTimeout(stop, opts.timeoutMs);
    opts.signal.addEventListener('abort', stop, { once: true });
    const finish = (result: string | undefined): void => {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', stop);
      resolve(result);
    };
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('latin1')));
    child.stdin.on('error', () => undefined); // it ended before it had read everything: the exit code says so
    child.on('error', () => finish(undefined));
    child.on('close', (exit) => finish(exit === 0 ? out : undefined));
    child.stdin.end(input);
  });
}

/** Until then, Git isn't asked again: it gave no answer, and a script can have many lines for it. */
let quietUntil = 0;

/** The folder of a chat comes only with its first script. Until then, the one above it is asked about. */
const existing = (dir: string): string => (isThere(dir) || path.dirname(dir) === dir ? dir : existing(path.dirname(dir)));

/**
 * Asks Git something for AutomCode itself, over stdin, and returns what it prints: nothing outside a repository, where Git
 * gives up with 128, and undefined when it doesn't answer in time. Everything waits for the answer. It reaches no server for
 * that: a clone that isn't complete would fetch what is missing.
 */
export function askGit(args: readonly string[], question: string, cwd: string): string | undefined {
  const exe = Date.now() < quietUntil ? undefined : onPath(process.env, IS_WINDOWS ? 'git.exe' : 'git');
  if (!exe) return undefined;
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'none' };
  const { status, stdout } = spawnSync(exe, args, { cwd: existing(cwd), input: question, env, encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  if (status === null) quietUntil = Date.now() + 10_000;
  return status === 0 || status === 128 ? stdout : undefined;
}

/** A result for what couldn't even start. */
export const notStarted = (error: string): RunResult => ({ exitCode: null, output: '', truncated: false, timedOut: false, stopped: false, error });

/**
 * Runs one command in a fresh shell, without the terminal (shell integration is missing for
 * Windows PowerShell 5.1). On Windows the command is one argument, which Node quotes, or with
 * -EncodedCommand when it needn't be `readable`; the execution policy allows local scripts like npm.ps1 for this process only.
 */
export async function runCommand(command: string, opts: RunOptions): Promise<RunResult> {
  if (!IS_WINDOWS) return runProgram('/bin/sh', ['-c', command], opts);
  const exe = shellPath(opts.shell);
  if (!exe) return notStarted("Couldn't start pwsh.exe: it isn't in any folder of PATH.");
  const script = powershellScript(command, opts);
  const how = opts.readable ? ['-Command', script] : ['-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  return runProgram(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', ...how], opts);
}

/**
 * What a program prints, as plain text, or no rule would find a secret in it:
 * - without the codes for colours, which can stand between the name of a secret and its value. PowerShell 7 writes them
 *   for errors and tables, also where nobody sees a colour.
 * - without the zero byte behind each letter of UTF-16, which some programs of Windows print, such as sfc and wsl.
 * No code has 20 signs in a row at its beginning. With thousands of them, Node.js would look for its end for minutes.
 */
export const plainText = (output: string): string =>
  stripVTControlCharacters(
    output.replace(/(?:[^\0]\0){4,}/g, (utf16) => utf16.replaceAll('\0', '')).replace(/([\x1b\x9b][[\]()#;?]{20})[[\]()#;?]+/g, '$1'),
  ).replace(/\r{1,2}\n/g, '\n');

/** Runs a program, given by its full path, and waits for its end. */
export function runProgram(exe: string, args: readonly string[], opts: ProgramOptions): Promise<RunResult> {
  const maxChars = opts.maxChars ?? 64 * 1024;
  const env = opts.env ?? process.env;
  return new Promise((resolve) => {
    let output = '';
    let truncated = false;
    let timedOut = false;
    let stopped = false;
    let settled = false;

    // no input: a command that waits for some (python, npm init) reads its end at once instead of hanging the turn
    const stdin = opts.input === undefined ? 'ignore' : 'pipe';
    // outside Windows it gets a process group of its own, so killTree reaches everything it started
    const child = spawn(exe, args, { cwd: opts.cwd, windowsHide: true, env, detached: !IS_WINDOWS, stdio: [stdin, 'pipe', 'pipe'] });
    child.stdin?.on('error', () => undefined); // it ended before it had read everything: the exit code says so
    child.stdin?.end(opts.input);

    const finish = (result: Partial<RunResult> & { exitCode: number | null }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(afterExit);
      opts.signal.removeEventListener('abort', onAbort);
      // cut off, it starts within a line, and what is left of a secret there looks like none. All of it can also be one long line
      const whole = truncated ? output.replace(/^[^\n]{0,1000}\n/, '') : output;
      resolve({ output: plainText(whole), truncated, timedOut, stopped, ...result });
    };

    /** One decoder per stream: a character split across chunks must not mix with the other stream. */
    const reader = (): ((chunk: Buffer) => void) => {
      const decoder = new TextDecoder('utf-8');
      return (chunk) => {
        const text = decoder.decode(chunk, { stream: true });
        output += text;
        if (output.length > maxChars) {
          output = output.slice(output.length - maxChars);
          truncated = true;
        }
        opts.onOutput?.(text);
      };
    };
    child.stdout?.on('data', reader());
    child.stderr?.on('data', reader());

    const onAbort = (): void => {
      stopped = true;
      if (child.pid) killTree(child.pid);
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    if (opts.signal.aborted) onAbort();

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, opts.timeoutMs);

    // A process the command left running (Start-Process, `x &`) can hold the output open after the
    // shell has exited, and Stop can't reach it by the shell's id. 'close' would wait for it, so the
    // result counts a second after the shell's exit; a normal 'close' comes first.
    let afterExit: ReturnType<typeof setTimeout> | undefined;
    child.on('exit', (code) => {
      if (settled) return;
      afterExit = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ exitCode: code });
      }, 1000);
    });
    child.on('error', (e) => finish({ exitCode: null, error: `Couldn't start ${exe}: ${e.message}` }));
    child.on('close', (code) => finish({ exitCode: code }));
  });
}
