import { spawn } from 'node:child_process';
import { IS_WINDOWS } from '../context/paths';

export interface RunOptions {
  cwd: string;
  shell: 'powershell' | 'pwsh';
  timeoutMs: number;
  signal: AbortSignal;
  /** keep at most this much of the end of the output (default 64 KB) */
  maxChars?: number;
  onOutput?(text: string): void;
}

export interface RunResult {
  exitCode: number | null;
  output: string;
  /** the start of the output was dropped */
  truncated: boolean;
  timedOut: boolean;
  stopped: boolean;
  /** the shell couldn't be started */
  error?: string;
}

/**
 * The script PowerShell runs: UTF-8 output, then the command, then the command's own exit code
 * (powershell -Command only reports 0 or 1 otherwise).
 */
function powershellScript(command: string): string {
  return [
    '$ProgressPreference = "SilentlyContinue"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    '$global:LASTEXITCODE = $null',
    command,
    '$__automcodeOk = $?',
    'if ($null -ne $global:LASTEXITCODE) { exit $global:LASTEXITCODE } elseif ($__automcodeOk) { exit 0 } else { exit 1 }',
  ].join('\n');
}

function killTree(pid: number): void {
  if (IS_WINDOWS) {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/**
 * Runs one command in a fresh shell, without the terminal (shell integration is missing for
 * Windows PowerShell 5.1). On Windows the command is passed with -EncodedCommand, so no quoting
 * can go wrong; the execution policy allows local scripts like npm.ps1 for this process only.
 */
export function runCommand(command: string, opts: RunOptions): Promise<RunResult> {
  const maxChars = opts.maxChars ?? 64 * 1024;
  return new Promise((resolve) => {
    let output = '';
    let truncated = false;
    let timedOut = false;
    let stopped = false;
    let settled = false;

    const exe = opts.shell === 'pwsh' ? 'pwsh.exe' : 'powershell.exe';
    // no input: a command that waits for some (python, npm init) reads its end at once instead of hanging the turn
    const stdio: ['ignore', 'pipe', 'pipe'] = ['ignore', 'pipe', 'pipe'];
    const child = IS_WINDOWS
      ? spawn(
          exe,
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'RemoteSigned',
            '-EncodedCommand',
            Buffer.from(powershellScript(command), 'utf16le').toString('base64'),
          ],
          { cwd: opts.cwd, windowsHide: true, env: process.env, stdio },
        )
      : spawn('/bin/sh', ['-c', command], { cwd: opts.cwd, env: process.env, detached: true, stdio });

    const finish = (result: Partial<RunResult> & { exitCode: number | null }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(afterExit);
      opts.signal.removeEventListener('abort', onAbort);
      // a CRLF split across two chunks survives the per-chunk replace
      resolve({ output: output.replace(/\r\n/g, '\n'), truncated, timedOut, stopped, ...result });
    };

    /** One decoder per stream: a character split across chunks must not mix with the other stream. */
    const reader = (): ((chunk: Buffer) => void) => {
      const decoder = new TextDecoder('utf-8');
      return (chunk) => {
        const text = decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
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
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ exitCode: code });
      }, 1000);
    });
    child.on('error', (e) => finish({ exitCode: null, error: `Couldn't start ${IS_WINDOWS ? exe : '/bin/sh'}: ${e.message}` }));
    child.on('close', (code) => finish({ exitCode: code }));
  });
}
