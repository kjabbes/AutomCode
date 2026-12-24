import { existsSync } from 'node:fs';
import path from 'node:path';
import { SystemInfo, systemLine } from '../diag/system';

/**
 * What the model may know about this machine: the OS, the shell, which of a short list of
 * tools are on PATH, and the date. Names only: no usernames, paths, versions or environment values. The check
 * looks for files; it starts no process. Once Diag has checked the system, its version and the
 * user's rights are known too.
 */
export const HOST_TOOLS = ['git', 'node', 'npm', 'python', 'dotnet', 'ssh', 'curl', 'docker', 'sqlcmd', 'psql', 'mysql', 'sqlite3', 'pwsh', 'az'];

const OS_NAMES: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

/** The names of HOST_TOOLS that have an executable in a PATH folder. On Windows the PATHEXT extensions count. */
export function findTools(
  names: readonly string[] = HOST_TOOLS,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)] : [''];
  return names.filter((name) => dirs.some((dir) => exts.some((ext) => existsSync(path.join(dir, name + ext)))));
}

/** A model can't know the date, and without it takes an error of last week for one of today. No time: that would make each prompt a new one for the server. */
export const today = (): string => new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

/** The <local_environment> block for the system prompt. The shell is the one commands run in. */
export function hostBlock(shell: string, tools: readonly string[], platform: NodeJS.Platform = process.platform, system?: SystemInfo, day = today()): string {
  const os = system ? systemLine(system) : `OS: ${OS_NAMES[platform] ?? platform} | Shell: ${platform === 'win32' ? shell : 'sh'}`;
  return `<local_environment>\n${os} | Tools found: ${tools.length ? tools.join(', ') : 'none of the usual ones'} | Today: ${day}\n</local_environment>`;
}
