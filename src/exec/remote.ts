import { hostname } from 'node:os';
import { maskSecrets } from '../secrets/filter';
import { oneLine } from '../shared/text';
import { notStarted, psQuoted, runCommand, runProgram, sshPath, type RunOptions, type RunResult } from './run';

/**
 * Runs a script on another computer, as the user (ARCHITECTURE.md, section 12): over SSH with the user's
 * own key or agent, or with PowerShell remoting as the user who is signed in to Windows. Both are programs
 * of the system, so what works in the user's terminal works here. AutomCode has no password and asks for none.
 */
export type Via = 'ssh' | 'winrm';

/** Another computer, and the way to it that the user chose. */
export interface There {
  name: string;
  via: Via;
}

/** What models write for the computer they are on. */
const HERE = /^(?:\.|localhost|127\.0\.0\.1|::1|local|(?:(?:this|the|my|local|current)[ _-]?)?(?:pc|computer|machine|system|host|environment|device)|none|null)?$/i;
/** host, user@host, DOMAIN\user@host, each with a port if need be, or an IPv6 address. No other character reaches a command line. */
const NAME = /^(?:\w[\w.\\-]*@)?(?:\w(?:[\w.-]*\w)?(?::\d{1,5})?|[\da-f]*:[\da-f:.]+)$/i;

/** The computer a model names: no name stands for this PC. */
export function computerIn(given: string | undefined): { name?: string } | { problem: string } {
  const name = (given ?? '').trim();
  if (HERE.test(name) || name.toLowerCase() === hostname().toLowerCase()) return {};
  if (NAME.test(name)) return { name };
  return { problem: `"${name.slice(0, 80)}" isn't the name of a computer. Give only the name, such as web01 or user@web01. For this PC, leave computer out.` };
}

/**
 * No terminal, no forwarding of the agent, of windows or of ports, and no question: not for a password,
 * and not whether an unknown key is right.
 */
const SSH_OPTIONS = ['-T', '-a', '-x', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ClearAllForwardings=yes', '-o', 'LogLevel=ERROR'];

/**
 * What a Windows computer starts for a script that comes over SSH. The script arrives as Base64 through
 * stdin: a command line there holds 8,191 characters, and cmd and PowerShell quote in different ways. All
 * output is text in one stream, or Windows PowerShell 5.1 writes the errors as XML.
 */
const RECEIVE = [
  '$ProgressPreference = "SilentlyContinue"',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))',
  '$global:LASTEXITCODE = 0',
  '& { & ([scriptblock]::Create($text)) } *>&1 | Out-String -Stream -Width 400',
  'exit $global:LASTEXITCODE',
].join('\n');

/** PowerShell remoting: the file is read here and runs there. */
export const remotingCommand = (name: string, file: string): string =>
  `Invoke-Command -ComputerName ${psQuoted(name)} -FilePath ${psQuoted(file)} -HideComputerName -SessionOption (New-PSSessionOption -OpenTimeout 20000) 6>&1`;

export interface RemoteScript {
  script: string;
  /** the same script in the chat's folder */
  file: string;
  /** a PowerShell script for Windows, else one for sh */
  windows: boolean;
}

/** Runs a script on another computer. `ssh`: the program to start instead of ssh, with its first arguments. */
export async function runThere(at: There, { script, file, windows }: RemoteScript, opts: RunOptions, ssh?: readonly string[]): Promise<RunResult> {
  if (at.via === 'winrm') return runCommand(remotingCommand(at.name, file), { ...opts, readable: true });
  const own = sshPath();
  const [exe, ...first] = ssh ?? (own ? [own] : []);
  if (!exe) return notStarted('There is no ssh program on this PC.');
  const command = windows ? `powershell -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(RECEIVE, 'utf16le').toString('base64')}` : 'sh -s';
  // sh reads the whole block before it starts, so no command in it can take the rest of the script for its input
  const input = windows ? Buffer.from(script, 'utf8').toString('base64') : `{\n${script.replace(/\r\n/g, '\n')}\n} </dev/null\n`;
  const target = /^[^:]+:\d+$/.test(at.name) ? `ssh://${at.name}` : at.name;
  return runProgram(exe, [...first, ...SSH_OPTIONS, '--', target, command], { ...opts, input });
}

/** Why the connection itself failed, with what the user can do about it; undefined when it worked. */
export function connectionProblem(at: There, res: RunResult): string | undefined {
  if (res.error) return res.error;
  // what the script printed before is in there too. Masked first: on one line, or cut, a secret looks like none
  const output = maskSecrets(res.output).text;
  if (at.via === 'winrm') {
    // the id of the error is the same in every language of Windows
    if (!output.includes('PSSessionStateBroken')) return undefined;
    // its first sentences say what is wrong, the others where to read more
    const why = oneLine(output.split(/\n[^\S\n]+\+ /)[0]);
    return `${/^.{1,300}\.(?= |$)/.exec(why)?.[0] ?? said(why)} PowerShell remoting has to be on there (Enable-PSRemoting), and your Windows account needs the right to use it.`;
  }
  if (res.exitCode !== 255) return undefined; // ssh's own code for its errors
  // the ssh of Windows says nothing when a connection is refused
  if (!output.trim()) return 'Most likely no SSH server answers there. Many Windows computers only have PowerShell remoting.';
  const why = said(output);
  if (/host key|host identification/i.test(why)) return `${why} Connect once in a terminal with "ssh ${at.name}" and check the key.`;
  if (/permission denied|authentication/i.test(why)) return `${why} AutomCode never asks for a password: "ssh ${at.name}" has to work in a terminal without one, with a key or an agent.`;
  return why;
}

/** The end of an error message on one line, as a sentence. */
function said(text: string): string {
  const line = oneLine(text).slice(-400);
  return /[.!?]$/.test(line) ? line : `${line}.`;
}
