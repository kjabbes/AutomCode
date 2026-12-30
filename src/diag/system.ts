import { IS_WINDOWS } from '../context/paths';
import type { There } from '../exec/remote';

/**
 * Which system a computer runs (ARCHITECTURE.md, section 11). Diag finds that out with a script of its own
 * before anything else runs there, because the right commands depend on it: once per chat for this PC, and
 * once for each other computer.
 */
export type Family = 'windows' | 'macos' | 'linux' | 'unix';

/** The family of this PC: the instructions of Diag are written before any check has run. */
export const FAMILY_HERE: Family = IS_WINDOWS ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : 'unix';

export interface SystemInfo {
  family: Family;
  /** "Windows 11 Pro 10.0.26100", "Ubuntu 24.04.1 LTS" */
  name: string;
  /** what scripts for it are written in: "PowerShell 5.1", "sh" */
  shell: string;
  /** administrator or root; undefined when the check couldn't tell */
  admin?: boolean;
  /** which of LOOKED_FOR are there; missing on Windows */
  commands?: string[];
}

/** A computer whose system is known. */
export interface Computer {
  /** missing for this PC */
  there?: There;
  system: SystemInfo;
}

const WINDOWS_CHECK = `# Which system is this? AutomCode looks before it runs anything else. This only reads.
$os = try { Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 10 -ErrorAction Stop } catch { $null }
"System: $(if ($os) { "$($os.Caption) $($os.Version)" } else { [Environment]::OSVersion.VersionString })"
"Shell: PowerShell $($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)"
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
"Administrator: $($me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"`;

/** Commands that a Linux or macOS computer can have or not. */
const LOOKED_FOR = ['systemctl', 'journalctl', 'service', 'launchctl', 'log', 'ip', 'ss', 'ifconfig', 'netstat', 'lsof', 'lsblk', 'diskutil', 'free', 'vm_stat', 'docker', 'podman'];

const UNIX_CHECK = `# Which system is this? AutomCode looks before it runs anything else. This only reads.
case $(uname -s) in
  Darwin) name="macOS $(sw_vers -productVersion)" ;;
  Linux) name=$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | tr -d '"') ;;
esac
echo "System: \${name:-$(uname -sr)}"
echo "Kernel: $(uname -sr)"
echo "Shell: sh"
echo "Administrator: $(if [ "$(id -u)" = 0 ]; then echo True; else echo False; fi)"
for c in ${LOOKED_FOR.join(' ')}; do
  if command -v "$c" >/dev/null 2>&1; then found="$found $c"; fi
done
echo "Commands:$found"`;

/** The script that finds out the system. */
export const systemCheck = (windows: boolean): string => (windows ? WINDOWS_CHECK : UNIX_CHECK);

/** Reads what the check printed. Undefined when it isn't the system the check was for, such as an sh on Windows. */
export function parseSystem(output: string): SystemInfo | undefined {
  const field = (key: string): string => new RegExp(`^${key}: *(\\S.*)$`, 'm').exec(output)?.[1].trim().slice(0, 120) ?? '';
  const name = field('System').replace(/^Microsoft /, '');
  const shell = field('Shell');
  const kernel = field('Kernel');
  if (!name || !shell || /^(?:MINGW|MSYS|CYGWIN|Windows)/i.test(kernel)) return undefined;
  const family = shell !== 'sh' ? 'windows' : /^Darwin/.test(kernel) ? 'macos' : /^Linux/.test(kernel) ? 'linux' : 'unix';
  const admin = { True: true, False: false }[field('Administrator')];
  return { family, name, shell, admin, ...(family === 'windows' ? {} : { commands: field('Commands').split(' ').filter(Boolean) }) };
}

const rights = (s: SystemInfo): string | undefined => (s.admin === undefined ? undefined : !s.admin ? 'standard user' : s.family === 'windows' ? 'administrator' : 'root');

/** "Windows 11 Pro 10.0.26100 · PowerShell 5.1 · standard user", for the row in the chat. */
export const systemLabel = (s: SystemInfo): string => [s.name, s.shell, rights(s)].filter(Boolean).join(' · ');

/** The same for the <local_environment> block. */
export const systemLine = (s: SystemInfo): string => [`OS: ${s.name}`, `Shell: ${s.shell}`, rights(s) && `Rights: ${rights(s)}`].filter(Boolean).join(' | ');

/** What Windows says about an exit code, such as "The request is not supported" for 50. A small model makes a meaning up. */
const MEANING = "@{n='Meaning';e={([ComponentModel.Win32Exception][int]$_.ExitCode).Message}}";

/**
 * Commands that fit a system, by task. Small models follow examples much better than rules, and invent
 * commands without them. Every one only reads, prints little, and calculates sizes and times, because small
 * models do that badly. They stay short: in one of 500 characters, a small model mixed up the brackets, or it
 * wrote its own script instead.
 */
export const COMMANDS: Record<Family, Record<string, string>> = {
  windows: {
    // without the fact in the name, a model goes on to find out why each of them stopped, one script after another
    'Stopped services (ExitCode 0 is normal, Windows starts many only when needed)': `Get-CimInstance Win32_Service -Filter "StartMode='Auto' AND State<>'Running'" | Format-Table Name, DisplayName, State, ExitCode, ${MEANING}`,
    // people give the name they see, and that is the display name: Print Spooler, not Spooler. The events have it too
    'One service, and its errors': `Get-CimInstance Win32_Service | Where-Object {$_.DisplayName -like '*NAME*' -or $_.Name -eq 'NAME'} | Format-List Name, DisplayName, State, StartMode, StartName, ExitCode, ${MEANING}; Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Service Control Manager'; Level=1,2; StartTime=(Get-Date).AddDays(-7)} | Where-Object {$_.Message -like '*NAME*'} | Format-List TimeCreated, Id, Message`,
    // a service often fails at the last start of the PC, and that can be days ago
    'Why a service stopped': `Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Service Control Manager'; Level=1,2; StartTime=(Get-Date).AddDays(-7)} -MaxEvents 20 | Format-List TimeCreated, Id, Message`,
    // each kind once: in a list, the same warning with its long message comes again and again, and the errors are lost behind it
    'Errors and crashes, each kind once': `Get-WinEvent -FilterHashtable @{LogName='System','Application'; Level=1,2; StartTime=(Get-Date).AddDays(-1)} -MaxEvents 500 | Group-Object ProviderName, Id | Sort-Object Count -Descending | Format-List Count, Name, @{n='Last';e={$_.Group[0].TimeCreated}}, @{n='Message';e={$_.Group[0].Message}}`,
    Disks: "Get-Volume | Format-Table DriveLetter, @{n='FreeGB';e={[int]($_.SizeRemaining/1GB)}}, @{n='SizeGB';e={[int]($_.Size/1GB)}}, @{n='FreePercent';e={[int](100*$_.SizeRemaining/$_.Size)}}",
    Processes: "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 | Format-Table Name, Id, @{n='MB';e={[int]($_.WorkingSet64/1MB)}}, @{n='CPUSeconds';e={$_.CPU}}",
    // Windows gives the memory in KB
    'Memory and the last start': "Get-CimInstance Win32_OperatingSystem | Format-List LastBootUpTime, @{n='DaysRunning';e={((Get-Date)-$_.LastBootUpTime).TotalDays}}, @{n='FreeGB';e={$_.FreePhysicalMemory*1KB/1GB}}, @{n='TotalGB';e={$_.TotalVisibleMemorySize*1KB/1GB}}",
    // Get-NetIPConfiguration takes seconds, and hides the DNS servers in objects
    Network: "Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=TRUE' | Format-List Description, IPAddress, DefaultIPGateway, DNSServerSearchOrder",
    'Open ports': 'Get-NetTCPConnection -State Listen | Format-Table LocalAddress, LocalPort, OwningProcess',
    Updates: 'Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 10',
  },
  linux: {
    Services: 'systemctl --failed --no-pager; systemctl status NAME --no-pager',
    'Why a service stopped': 'journalctl -u NAME -n 50 --no-pager',
    Errors: 'journalctl -p err --since "24 hours ago" -n 30 --no-pager',
    Disks: 'df -h; lsblk',
    Processes: 'ps -eo pid,user,%cpu,%mem,comm --sort=-%cpu | head -n 11',
    'Memory and the last start': 'free -h; uptime',
    Network: 'ip -brief addr',
    'Open ports': 'ss -tuln',
    Containers: 'docker ps -a; docker logs --tail 50 NAME',
  },
  macos: {
    Services: 'launchctl list | grep NAME; launchctl print system/LABEL',
    'Why a service stopped': `log show --last 1h --style compact --predicate 'process == "NAME"' | tail -n 50`,
    Disks: 'df -h; diskutil list',
    Processes: 'ps -Aco pid,user,%cpu,%mem,comm -r | head -n 11',
    'Memory and the last start': 'vm_stat; uptime',
    Network: 'ifconfig',
    'Open ports': 'lsof -nP -iTCP -sTCP:LISTEN',
  },
  unix: { Disks: 'df -h', Processes: 'ps -A | head -n 15', 'The last start': 'uptime', Network: 'ifconfig; netstat -an' },
};

/** The parts of an example that work on a computer with these commands. */
const working = (example: string, found: readonly string[]): string =>
  example.split('; ').filter((c) => !LOOKED_FOR.includes(c.split(' ')[0]) || found.includes(c.split(' ')[0])).join('; ');

const STYLE: Record<'windows' | 'other', string> = {
  windows: 'Keep scripts as simple as the commands you are given: only cmdlets, no functions, .NET calls or files. Use only commands and properties that you know exist, and calculate in the script.',
  // the check of scripts can't follow more in sh (exec/sh.ts), so with more, the script asks in Auto
  other: 'Keep scripts short and simple, for sh: one command after another, without variables, loops or conditions. Use only commands that exist there.',
};

/** How to write a script for a system. */
export const scriptStyle = (family: Family): string =>
  `${STYLE[family === 'windows' ? 'windows' : 'other']} Filter in the script for every condition in the question, so the output holds only what matters.`;

/** The commands of a system by task, a line for each. With `found`, only the ones that are there. */
export function commandList(family: Family, found: readonly string[] = LOOKED_FOR): string {
  return Object.entries(COMMANDS[family])
    .map(([task, example]) => [task, family === 'windows' ? example : working(example, found)])
    .filter(([, example]) => example)
    .map(([task, example]) => `- ${task}: ${example}`)
    .join('\n');
}

/** The commands the model was given for a computer: for this PC the ones from the instructions of Diag, which the user can change. */
export const commandsOf = (computer: Computer | undefined, here: string): string =>
  computer?.there ? commandList(computer.system.family, computer.system.commands) : here;

/** What the parts of such a line start with, a command and its first argument: "Get-WinEvent -LogName" and "Get-Service" for "- Task: Get-WinEvent -LogName …; Get-Service". */
const startsOf = (line: string): string[] =>
  line.replace(/^- .*?: /, '').split('; ').flatMap((part) => /^([a-z][\w.:\\/-]*(?: \S+)?)(?= |$)/i.exec(part)?.[1] ?? []);

/**
 * The lines of such a list that fit the command a script used last: those with the same first argument, such as
 * the class of Get-CimInstance, or else all with that command. A broken script gets them in the answer: in front
 * of its next step, a small model takes over the right command, and hardly from further away (ARCHITECTURE.md,
 * section 11).
 */
export function commandsLike(script: string, commands: string): string {
  const lines = commands.split('\n').map((line) => ({ line, starts: startsOf(line) }));
  const last = Math.max(-1, ...lines.flatMap((l) => l.starts.map((s) => script.lastIndexOf(s.split(' ')[0]))));
  if (last < 0) return '';
  const sameCommand = lines.filter((l) => l.starts.some((s) => script.startsWith(s.split(' ')[0], last)));
  const sameArgument = sameCommand.filter((l) => l.starts.some((s) => script.startsWith(s, last)));
  return (sameArgument.length > 0 ? sameArgument : sameCommand).map((l) => l.line).join('\n');
}

/** What the model learns about a computer. This PC is in its instructions already, with the commands. */
export function systemText({ there, system }: Computer): string {
  if (!there) return `This PC runs ${system.name}. Scripts for it are written in ${system.shell}.`;
  return [
    `${there.name} runs ${system.name}.${system.admin === false ? ' The user has no administrator rights there.' : ''}${system.commands?.length ? ` Found there: ${system.commands.join(', ')}.` : ''}`,
    `Now write the script in ${system.shell} and call run_diag_script with computer "${there.name}".`,
    `${scriptStyle(system.family)} Commands that fit, by task:`,
    commandList(system.family, system.commands),
  ].join('\n');
}

/** A computer whose system is known, by its name, or this PC without one. One that was reached as admin@web01 is also found as web01. */
export function knownComputer(computers: ReadonlyMap<string, Computer>, name = ''): Computer | undefined {
  const key = name.toLowerCase();
  return computers.get(key) ?? [...computers.values()].find((c) => c.there?.name.toLowerCase().endsWith(`@${key}`));
}
