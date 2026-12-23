import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * What the model may know about this machine: the OS, the shell and which of a short list of
 * tools are on PATH. Names only: no usernames, paths, versions or environment values. The check
 * looks for files; it starts no process.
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

/** The <local_environment> block for the system prompt. The shell is the one commands run in. */
export function hostBlock(shell: string, tools: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const os = OS_NAMES[platform] ?? platform;
  const runShell = platform === 'win32' ? shell : 'sh';
  return `<local_environment>\nOS: ${os} | Shell: ${runShell} (run_command runs one command in it) | Tools found: ${tools.length ? tools.join(', ') : 'none of the usual ones'}\n</local_environment>`;
}
