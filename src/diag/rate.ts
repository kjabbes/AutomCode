import os from 'node:os';
import path from 'node:path';
import { behindWildcard, IS_WINDOWS, isInside, pathProblem, placeOfWord, placesOf } from '../context/paths';
import { classifyCommand, CommandPolicy, deniedIn, DIAG_POLICY, isRemoteParameter, notToCheck, PathCheck, tokenize, Verdict, withoutEnding } from '../exec/policy';
import { DIAG_SYSTEM_COMMANDS, entryFor, LISTED_PROGRAMS, SHOWS_NAMES } from '../exec/reads';
import type { RunOptions } from '../exec/run';
import { pipesIn } from '../exec/sh';
import { isSensitiveFile } from '../secrets/files';
import { cut, oneLine } from '../shared/text';
import { Parsed, parsePowerShell, ScriptNode } from './parse';
import { AUTOMATIC_VARIABLES, commandName, fold, Known, realName, Script, systemValue, Value, variableName } from './values';

/**
 * What a diagnostic script would do (ARCHITECTURE.md, section 12), or several commands in one line. It decides whether
 * Auto runs the script without asking, and what the card points out. The check works from lists of what is known to be
 * harmless: anything that isn't on them is unknown, and asks. It can miss something, so no text calls a script safe.
 */
export interface Rating {
  verdict: 'readonly' | 'changing' | 'unknown';
  /** commands that change something, for the card */
  changing: string[];
  /** everything that isn't known to be harmless, for the card */
  unknown: string[];
  /** why the script couldn't be checked at all */
  problem?: string;
  /** it has a syntax error, so it can't run */
  broken?: boolean;
  /** cmdlets that aren't on the lists here: models invent some, so diag/lookup.ts looks whether they exist */
  unfamiliar?: string[];
  /** variables that a script which only reads uses and nothing sets, without their $ */
  unset?: string[];
  /** the paths it names outside the focus */
  outside?: string[];
}

/** A script with more parts isn't checked: that would hold up VS Code. The longest one that a model wrote for the tests had 429. */
const MAX_PARTS = 5_000;

/** The rating of a script that can't be checked. */
export const unchecked = (problem: string, broken?: boolean): Rating => ({ verdict: 'unknown', changing: [], unknown: [], problem, broken });

/** Where a script runs, for the paths in it. */
export interface ScriptPlace {
  base: string;
  /** the real path of an existing file: a link or a short name can lead to a file with secrets */
  realPath(p: string): string | undefined;
  /** what a word of Git stands for: its ID can lead there too */
  namelessContent?: PathCheck['namelessContent'];
  /** true when a path lies in the focus. Missing when none counts */
  inside?(p: string): boolean;
  /** outside the focus, only what is in a file counts, and not its name: a script looks at the whole PC */
  everywhere?: boolean;
  /** true when notes that the model may not have are at or around this path. `real`: its real path */
  guards?(p: string, real?: string): boolean;
  /** what asks because the user wants it, and whether a look at the PC does too, as in Build (default: DIAG_POLICY) */
  policy?: CommandPolicy;
  /** a script for PowerShell, else for sh (default: the shell of this system) */
  windows?: boolean;
}

const lower = (names: readonly string[]): Set<string> => new Set(names.map((n) => n.toLowerCase()));

/** A part of the script as a card shows it. */
const short = (part: string): string => cut(oneLine(part), 80);

/** Commands that only read. Every name is written out: Format-* would let Format-Volume through. */
const READERS = lower([
  ...DIAG_SYSTEM_COMMANDS,
  'Get-Date',
  'Get-Content',
  'Get-ChildItem',
  'Get-Item',
  'Get-ItemProperty',
  'Get-Acl',
  'Get-FileHash',
  'Get-CimInstance',
  'Get-Command',
  'Get-Module',
  'Get-Alias',
  'Get-Help',
  'Get-History',
  'Get-Location',
  'Test-Path',
  'Select-String',
]);

/** Commands that only shape or show what they are given, and the three that are harmless in spite of their verb. */
const SHAPERS = lower([
  'Where-Object',
  'ForEach-Object',
  'Select-Object',
  'Sort-Object',
  'Group-Object',
  'Measure-Object',
  'Compare-Object',
  'Format-Table',
  'Format-List',
  'Out-String',
  'Out-Null',
  'ConvertTo-Json',
  'ConvertTo-Csv',
  'ConvertFrom-Json',
  'ConvertFrom-Csv',
  'Write-Output',
  'Write-Host',
  'Write-Warning',
  'Write-Error',
  'Set-StrictMode',
  'New-TimeSpan',
  'Start-Sleep',
]);

/**
 * Programs that only show something, each with all that may stand behind its name, as it is written in the script:
 * `ipconfig /release` changes something, `netstat -a` asks the network for names, and a variable never fits. Git, Node and
 * Python are on the list for single commands (exec/reads.ts).
 */
const SHOWING_PROGRAMS = new Map([
  ['docker', /^(?:--version|(?:version|info|ps|images|(?:container|image|network|volume) ls)(?: (?:-a|--all|-q|--no-trunc|--format (?:json|(["'])[^"'`$]*\1)))*)$/],
  ['dotnet', /^--list-(?:runtimes|sdks)$/],
  ['hostname', /^$/],
  ['ipconfig', /^(?:\/all)?$/i],
  ['java', /^--?version$/],
  ['netstat', /^(?=.*-\w*n)-[abenoqrst]+(?: -[abenoqrst]+)*(?: -p (?:tcp|udp)(?:v6)?)?$/i],
  // wlan show profile name=x key=clear shows a password
  ['netsh', /^(?:winhttp show proxy|wlan show (?:interfaces|networks(?: mode=bssid)?|profiles))$/i],
  ['nvidia-smi', /^(?:-L|-q|--query-(?:gpu|compute-apps)=[\w.,]+ --format=[\w,]+)?$/],
  // its reports write a file
  ['powercfg', /^[-/](?:a|devicequery \w+|getactivescheme|l|lastwake|list|q(?:uery)?(?: \w[\w-]*){0,3}|requests|waketimers)$/i],
  ['sc', /^(?:query(?:ex)?|qc|qdescription|qfailure|qtriggerinfo)(?: [\w.-]+)?$/i],
  ['systeminfo', /^(?:\/fo (?:csv|list|table)(?: \/nh)?)?$/i],
  ['tasklist', /^(?:(?:^| )\/(?:svc|v|nh|fo (?:csv|list|table)|fi (["'])[\w .*-]+\1))*$/i],
  // /computer:x asks another one
  ['w32tm', /^\/query \/(?:configuration|source|status)$/i],
  ['where', /^[\w.-]+(?: [\w.-]+)*$/],
  ['whoami', /^(?:\/(?:all|groups|priv|user)(?: \/fo (?:csv|list|table)(?: \/nh)?)?)?$/i],
]);
/** How the list has a program; one with a folder in front isn't on it. */
const programOf = (name: string): string => withoutEnding(name).toLowerCase();
const isShowing = (program: string): boolean => SHOWING_PROGRAMS.has(program) || LISTED_PROGRAMS.has(program);

/** Those that look at the PC and not at a project. */
const FOR_THE_SYSTEM = lower([...DIAG_SYSTEM_COMMANDS, 'Get-CimInstance', 'docker', 'ipconfig', 'netsh', 'netstat', 'nvidia-smi', 'powercfg', 'sc', 'systeminfo', 'tasklist', 'w32tm']);

/** A command with one of these verbs changes something. */
const CHANGING_VERBS = lower([
  'Add', 'Block', 'Clear', 'Copy', 'Disable', 'Dismount', 'Enable', 'Grant', 'Initialize', 'Install', 'Mount', 'Move', 'New', 'Optimize', 'Register', 'Remove',
  'Rename', 'Repair', 'Reset', 'Resize', 'Restart', 'Restore', 'Resume', 'Revoke', 'Set', 'Start', 'Stop', 'Suspend', 'Unblock', 'Uninstall', 'Unregister', 'Update',
]);
const CHANGING_COMMANDS = lower(['Format-Volume']);
/** These change nothing on the PC, but can run any code: unknown. */
const OPEN_COMMANDS = lower(['Add-Member', 'Add-Type', 'New-Object']);

/** An option of cscript and wscript, such as //nologo: it begins like a network path. These are the ones that `cscript //?` lists. */
const SCRIPT_HOST_OPTION = /^\/\/(?:[?bdisux]|(?:no)?logo|(?:e|h|job|t):[^\\/]+)$/i;

/** The operators that search with the text behind them. Where-Object has -match and -like as parameters too. */
const SEARCHES = /^[ci]?(?:(?:not)?(?:match|like)|replace|split)$/i;

/** Programs that change the PC, whatever their arguments say. */
const CHANGING_PROGRAMS = lower([
  'attrib', 'bcdedit', 'cacls', 'chkdsk', 'choco', 'del', 'diskpart', 'dism', 'erase', 'format', 'gpupdate', 'icacls', 'logoff', 'msiexec', 'net', 'net1', 'netsh',
  'pnputil', 'rd', 'reg', 'regedit', 'regsvr32', 'ren', 'rmdir', 'sc', 'schtasks', 'scoop', 'setx', 'sfc', 'shutdown', 'takeown', 'taskkill', 'vssadmin', 'wbadmin',
  'winget', 'wusa',
]);

/** Parts of a script that do nothing by themselves; what is inside them is checked on its own. */
const HARMLESS_NODES = new Set([
  'ArrayExpressionAst', 'ArrayLiteralAst', 'BreakStatementAst', 'CatchClauseAst', 'CommandExpressionAst', 'CommandParameterAst', 'ConstantExpressionAst',
  'ContinueStatementAst', 'ConvertExpressionAst', 'DoUntilStatementAst', 'DoWhileStatementAst', 'ExitStatementAst', 'ForStatementAst', 'HashtableAst',
  'IfStatementAst', 'IndexExpressionAst', 'MergingRedirectionAst', 'ParenExpressionAst', 'ReturnStatementAst', 'ScriptBlockExpressionAst', 'StatementBlockAst',
  'SubExpressionAst', 'TernaryExpressionAst', 'ThrowStatementAst', 'TryStatementAst', 'WhileStatementAst',
]);

/** Types whose static methods only calculate. Without "System." and "[]". */
const CALCULATING_TYPES = [
  'bool', 'boolean', 'byte', 'char', 'datetime', 'datetimeoffset', 'decimal', 'double', 'float', 'guid', 'int', 'int16', 'int32', 'int64', 'long', 'math', 'sbyte',
  'single', 'string', 'timespan', 'uint', 'uint16', 'uint32', 'uint64', 'ulong', 'version', 'management.managementdatetimeconverter',
];
/** Types that are harmless to convert to; Win32Exception turns the number of an error into its text. [array]::Copy changes an array in place, so their static methods aren't. */
const HARMLESS_TYPES = new Set([...CALCULATING_TYPES, 'array', 'componentmodel.win32exception', 'hashtable', 'object', 'ordered', 'pscustomobject', 'psobject', 'regex', 'void', 'xml']);
/** The static methods that are harmless, as "type" or "type::method". */
const HARMLESS_STATICS = new Set([...CALCULATING_TYPES, ...['escape', 'ismatch', 'match', 'matches', 'replace', 'split', 'unescape'].map((m) => `regex::${m}`)]);

/** Methods that only calculate, whatever object they are called on. Replace is missing: on a file it overwrites another one. */
const HARMLESS_METHODS = lower([
  'AddDays', 'AddHours', 'AddMilliseconds', 'AddMinutes', 'AddMonths', 'AddSeconds', 'AddYears', 'CompareTo', 'Contains', 'ContainsKey', 'EndsWith', 'Equals',
  'GetEnumerator', 'GetType', 'IndexOf', 'LastIndexOf', 'PadLeft', 'PadRight', 'Split', 'StartsWith', 'Substring', 'Subtract', 'ToLocalTime', 'ToLongDateString',
  'ToLongTimeString', 'ToLower', 'ToLowerInvariant', 'ToShortDateString', 'ToShortTimeString', 'ToString', 'ToUniversalTime', 'ToUpper', 'ToUpperInvariant', 'ToXml',
  'Trim', 'TrimEnd', 'TrimStart',
]);

/** What these find has code in a property: a function or a script file in ScriptBlock, and a module in OnRemove. */
const HANDS_OUT_CODE = lower(['Get-Command', 'Get-Module']);
/** They run a block that they get as a value. Compare-Object does so only behind -Property. */
const RUNS_BLOCKS = lower(['ForEach-Object', 'Format-List', 'Format-Table', 'Group-Object', 'Measure-Object', 'Select-Object', 'Sort-Object', 'Where-Object']);

/** With one of these in a script, a command can exist once it runs. */
const BRINGS_COMMANDS = lower(['Add-PSSnapin', 'Import-Module', 'Install-Module', 'Invoke-Expression', 'New-Alias', 'New-Item', 'Set-Alias', 'Set-Content', 'Set-Item']);

/** Variables that change what later commands do, or that run code. */
const POWERFUL_VARIABLES = lower(['PSDefaultParameterValues', 'ExecutionContext']);

/** The other variables that PowerShell sets, besides the ones that end in "Preference". */
const PRESET_VARIABLES = lower([
  '?', '$', '^', 'EnabledExperimentalFeatures', 'Event', 'EventArgs', 'EventSubscriber', 'FormatEnumerationLimit', 'IsCoreCLR', 'IsLinux', 'IsMacOS', 'IsWindows',
  'NestedPromptLevel', 'OFS', 'OutputEncoding', 'PSCulture', 'PSEdition', 'PSSenderInfo', 'PSSessionOption', 'PSStyle', 'PSUICulture', 'Sender', 'ShellId',
]);

/** -OutVariable and its like write a variable by its name, past every other check. A shorter -in or -err could be -InformationAction or -ErrorAction too, so PowerShell refuses it. */
const WRITES_VARIABLE = /^(?:[eiopw]v$|(?:error|information|out|warning)v|pi)/;

/** Every command takes these, and their values name nothing. */
const COMMON_VALUES = ['erroraction', 'ea', 'warningaction', 'wa', 'informationaction', 'infa'];

/** Commands that take paths, with the parameters that take something else: every other value counts as a path. */
const PATH_COMMANDS: Record<string, readonly string[]> = {
  'get-content': ['delimiter', 'encoding', 'exclude', 'filter', 'first', 'head', 'include', 'last', 'readcount', 'tail', 'totalcount'],
  'get-childitem': ['attributes', 'depth', 'exclude', 'filter', 'include'],
  'get-item': ['exclude', 'filter', 'include'],
  'get-itemproperty': ['exclude', 'filter', 'include', 'name'],
  'get-acl': ['exclude', 'filter', 'include'],
  'get-filehash': ['algorithm'],
  // \\server\printer asks that computer, and a counter can have one in front too
  'get-counter': ['listset', 'maxsamples', 'sampleinterval'],
  'get-printjob': ['id'],
  'get-command': [],
  'get-help': [],
  'get-module': [],
  'test-path': ['exclude', 'filter', 'include', 'newerthan', 'olderthan', 'pathtype'],
  'select-string': ['context', 'culture', 'encoding', 'exclude', 'include', 'pattern'],
  'get-volume': ['driveletter', 'filesystemlabel'],
};
/** These show what is in a file: the last three the text of a script, its help, and what the manifest of a module says. */
const READS_CONTENT = new Set(['get-content', 'select-string', 'get-command', 'get-help', 'get-module']);
/** These take names of commands and modules too. Only what has a folder or a drive in front is a path. */
const TAKES_NAMES = new Set(['get-command', 'get-help', 'get-module']);
/** Parameters that open a window or the browser, or run a part of the command that is asked about. For the commands of exec/reads.ts, their forms say which ones ask. */
const DOES_MORE: Record<string, RegExp> = { 'get-help': /^(?:on|s)/, 'get-command': /^ar/ };

/**
 * Objects that a command found and that stand for a path or a printer, or have one in a property, each with the folder to judge in its place:
 * a script can't make up what is found. Where Get-ChildItem and Get-Item look is judged there. Programs, apps and profiles can be anywhere on the drive.
 */
const FOUND = new Map([
  ...[...['get-childitem', 'get-item'].flatMap((c) => [c, `${c}.fullname`, `${c}.pspath`]), 'get-printer', 'get-printer.name'].map((c) => [c, ''] as const),
  ...['get-appxpackage.installlocation', 'get-ciminstance.localpath', 'get-process.path'].map((c) => [c, path.parse(os.homedir()).root] as const),
]);
/** These may take the objects of the other commands for the system from the pipe: none of their parameters that do so names a computer, a session or a file. */
const TAKES_OBJECTS = lower([
  'Get-NetAdapterStatistics', 'Get-NetFirewallApplicationFilter', 'Get-NetFirewallPortFilter', 'Get-NetFirewallRule', 'Get-Partition', 'Get-ScheduledTaskInfo',
  'Get-StorageReliabilityCounter',
]);
const SYSTEM_COMMANDS = lower(DIAG_SYSTEM_COMMANDS);

/**
 * Keys of the registry that hold no secret, and neither does any key below them. Others do: Winlogon can have the password of an
 * automatic sign-in, Services the environment of a service, and Windows NT\CurrentVersion the product key.
 */
const HARMLESS_KEYS = [
  'Keyboard Layout',
  'SOFTWARE\\Microsoft\\NET Framework Setup\\NDP',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update',
  'SYSTEM\\CurrentControlSet\\Control\\CrashControl',
  'SYSTEM\\CurrentControlSet\\Control\\DeviceGuard',
  'SYSTEM\\CurrentControlSet\\Control\\FileSystem',
  'SYSTEM\\CurrentControlSet\\Control\\Keyboard Layouts',
  'SYSTEM\\CurrentControlSet\\Control\\Power',
  'SYSTEM\\CurrentControlSet\\Control\\SecureBoot',
  'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power',
  'SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation',
  'SYSTEM\\CurrentControlSet\\Services\\W32Time',
].map((key) => key.toLowerCase());

/** One of these keys, or the certificates. A slash, or a part that begins with a dot, could lead out of the key. */
function isHarmlessKey(p: string): boolean {
  const key = /^hk(?:lm|cu):\\(?!.*(?:\/|\\\.))(.*)$/.exec(p.toLowerCase())?.[1].replace(/^software\\wow6432node\\/, 'software\\');
  return /^cert:/i.test(p) || HARMLESS_KEYS.some((k) => key === k || key?.startsWith(`${k}\\`));
}

/**
 * CIM classes that only read. Asking for Win32_Product repairs every installed program on the way, and so do
 * the classes related to it, such as CIM_Product; Win32_PingStatus reaches the network; Win32_Environment
 * holds what Env: does. So this is a list of the known ones too.
 */
const CIM_CLASSES = lower([
  ...[
    'BaseBoard', 'Battery', 'BIOS', 'BootConfiguration', 'CacheMemory', 'CDROMDrive', 'ComputerSystem', 'ComputerSystemProduct', 'CurrentTime', 'DependentService',
    'DesktopMonitor', 'DiskDrive', 'DiskDriveToDiskPartition', 'DiskPartition', 'Fan', 'IDEController', 'Keyboard', 'LocalTime', 'LogicalDisk',
    'LogicalDiskToPartition', 'LogonSession', 'MappedLogicalDisk', 'MemoryDevice', 'MotherboardDevice', 'NetworkAdapter', 'NetworkAdapterConfiguration',
    'NetworkConnection', 'NetworkProtocol', 'NTEventlogFile', 'NTLogEvent', 'OnBoardDevice', 'OperatingSystem', 'OptionalFeature', 'OSRecoveryConfiguration',
    'PageFileSetting', 'PageFileUsage', 'PhysicalMedia', 'PhysicalMemory', 'PhysicalMemoryArray', 'PnPEntity', 'PnPSignedDriver', 'PointingDevice', 'Printer',
    'PrinterDriver', 'PrintJob', 'Process', 'Processor', 'QuickFixEngineering', 'ReliabilityRecords', 'ReliabilityStabilityMetrics', 'SCSIController', 'Service',
    'Share', 'ShadowCopy', 'SoundDevice', 'StartupCommand', 'SystemDriver', 'SystemEnclosure', 'SystemServices', 'SystemSlot', 'TemperatureProbe', 'Thread',
    'TimeZone', 'USBController', 'USBControllerDevice', 'USBHub', 'UserProfile', 'UTCTime', 'VideoController', 'VoltageProbe', 'Volume', 'WinSAT',
  ].map((n) => `Win32_${n}`),
  'MSFT_Disk', 'MSFT_MpComputerStatus', 'MSFT_NetAdapter', 'MSFT_NetIPAddress', 'MSFT_NetTCPConnection', 'MSFT_Partition', 'MSFT_PhysicalDisk',
  'MSFT_ScheduledTask', 'MSFT_StorageReliabilityCounter', 'MSFT_Volume', 'AntiVirusProduct', 'FirewallProduct', 'MSAcpi_ThermalZoneTemperature',
  'MSStorageDriver_FailurePredictStatus', 'BatteryCycleCount', 'BatteryFullChargedCapacity', 'BatteryStaticData', 'BatteryStatus',
  'Msvm_ComputerSystem', 'SoftwareLicensingProduct', 'WmiMonitorBasicDisplayParams', 'WmiMonitorConnectionParams', 'WmiMonitorID',
]);
const isReadingClass = (name: string): boolean => CIM_CLASSES.has(name.toLowerCase()) || /^win32_perf(?:formatted|raw)data_\w+$/i.test(name);

/** The parameters of Get-CimInstance whose values change nothing about what is asked. */
const CIM_VALUES = new Set(['filter', 'property', 'operationtimeoutsec', 'querydialect', ...COMMON_VALUES]);
const EVENT_VALUES = new Set(['maxevents', 'logname', 'providername', 'listlog', 'listprovider', 'filterxpath', ...COMMON_VALUES]);

const typeName = (s: string): string => fold(s).replace(/(?:\[,*\])+$/, '').replace(/^system\./, '');

function changesSomething(command: string): boolean {
  // PowerShell takes the longer Unicode dashes for a hyphen; a module or a folder can stand in front
  const name = fold(command).replace(/[\u2013\u2014\u2015]/g, '-').replace(/^.*[\\/]/, '').replace(/\.(?:exe|com|cmd|bat)$/, '');
  if (SHAPERS.has(name) || OPEN_COMMANDS.has(name)) return false;
  const verb = /^([a-z]+)-/.exec(name)?.[1] ?? '';
  return CHANGING_VERBS.has(verb) || CHANGING_COMMANDS.has(name) || CHANGING_PROGRAMS.has(name);
}

class Check {
  readonly changing = new Set<string>();
  readonly unknown = new Set<string>();
  readonly outside = new Set<string>();
  /** nodes that are reported as a whole, such as a function: what is inside isn't listed as unknown again */
  private readonly whole = new Set<number>();
  private readonly script: Script;
  private readonly policy: CommandPolicy;

  constructor(
    text: string,
    private readonly nodes: readonly ScriptNode[],
    private readonly place: ScriptPlace,
  ) {
    this.policy = place.policy ?? DIAG_POLICY;
    this.script = new Script(text, nodes);
    nodes.forEach((n, i) => this.judge(n, i));
  }

  /** The cmdlets that aren't on the lists; none when the script could bring them along: with a function, an alias, a module or another script. */
  unfamiliar(): string[] {
    const brings = (n: ScriptNode): boolean =>
      n.type === 'FunctionDefinitionAst' || n.props.InvocationOperator === 'Dot' || Boolean(n.props.Drive) || BRINGS_COMMANDS.has((n.props.Real ?? '').toLowerCase());
    if (this.nodes.some(brings)) return [];
    const names = this.nodes.map((n) => n.props.Real ?? '').filter((name) => name.includes('-') && !READERS.has(name.toLowerCase()) && !SHAPERS.has(name.toLowerCase()));
    return [...new Set(names)];
  }

  /**
   * Variables that are read, but set nowhere. PowerShell takes them for empty: $_Size, which lost the dot of
   * $_.Size, shows nothing. Only for a script that just reads, because every other way to set one asks.
   */
  unset(): string[] {
    const uses = this.nodes.flatMap((n, i) => (n.type === 'VariableExpressionAst' && !n.props.Drive ? [{ n, i, name: variableName(n) }] : []));
    const set = new Set(uses.filter(({ i }) => this.isSet(i)).map(({ name }) => name));
    const ownWords = (name: string): boolean => AUTOMATIC_VARIABLES.has(name) || PRESET_VARIABLES.has(name) || name.endsWith('preference');
    return [...new Set(uses.filter(({ name }) => !set.has(name) && !ownWords(name)).map(({ n }) => n.props.Variable))];
  }

  /** This variable gets a value here: on the left of an assignment, in the head of a loop, or with ++. */
  private isSet(i: number): boolean {
    for (let child = i, at = this.nodes[i].parent; at >= 0; child = at, at = this.nodes[at].parent) {
      const { type, refs, props } = this.nodes[at];
      if (type === 'AssignmentStatementAst') return refs.Left?.[0] === child;
      if (type === 'ForEachStatementAst') return refs.Variable?.[0] === child;
      if (type === 'UnaryExpressionAst' && /PlusPlus|MinusMinus/.test(props.TokenKind)) return true;
    }
    return false;
  }

  private text(n: ScriptNode | undefined): string {
    return n ? short(this.script.written(n)) : '';
  }

  private insideWhole(n: ScriptNode): boolean {
    for (let i = n.parent; i >= 0; i = this.nodes[i].parent) if (this.whole.has(i)) return true;
    return false;
  }

  private ask(n: ScriptNode, label: string, why?: string): void {
    if (!this.insideWhole(n)) this.unknown.add(why ? `${label} (${why})` : label);
  }

  // ---------- one part of the script ----------

  private judge(n: ScriptNode, i: number): void {
    if (HARMLESS_NODES.has(n.type)) return;
    switch (n.type) {
      case 'CommandAst':
        return this.judgeCommand(n);
      case 'ScriptBlockAst':
        if (n.props.ScriptRequirements !== undefined) this.ask(n, '#Requires');
        if (n.refs.UsingStatements?.length) this.ask(n, 'using');
        return;
      case 'NamedBlockAst':
        if (n.props.Unnamed !== 'True') this.ask(n, `${n.props.BlockKind.toLowerCase()} { }`);
        return;
      case 'PipelineAst':
      case 'PipelineChainAst': // && and || of PowerShell 7
        if (n.props.Background === 'True') this.ask(n, `${this.text(n)} &`, 'runs in the background');
        return;
      case 'AssignmentStatementAst':
        if (!this.isOwn(this.script.assigned(n))) this.ask(n, `${this.text(this.script.one(n, 'Left'))} = …`);
        return;
      case 'UnaryExpressionAst':
        if (/PlusPlus|MinusMinus/.test(n.props.TokenKind) && this.script.one(n, 'Child')?.type !== 'VariableExpressionAst') this.ask(n, this.text(n));
        return;
      case 'BinaryExpressionAst':
        // 'text' -as 'wmiclass' makes an object of any type the text names
        if (/^(?:As|Is|IsNot)$/.test(n.props.Operator) && this.script.one(n, 'Right')?.type !== 'TypeExpressionAst') this.ask(n, this.text(n));
        if (/(?:split|replace)$/i.test(n.props.Operator)) this.judgeBlocks(n, this.script.all(n, 'Right'));
        return;
      case 'VariableExpressionAst':
        if (n.props.Drive && (!this.policy.system || this.isSet(i) || systemValue(n) === undefined)) this.ask(n, this.text(n), 'a PowerShell drive');
        else if (n.props.Splatted === 'True') this.ask(n, this.text(n), 'hides its parameters');
        else if (POWERFUL_VARIABLES.has(variableName(n))) this.ask(n, this.text(n));
        return;
      case 'StringConstantExpressionAst':
      case 'ExpandableStringExpressionAst': {
        // \\server or \\$server, but not a pattern such as '\\[^\\]+$'
        const value = n.props.Value ?? '';
        if (/^\s*[\\/]{2}[\p{L}\p{N}_.?$]/u.test(value) && !SCRIPT_HOST_OPTION.test(value) && !this.onlySearches(i)) this.ask(n, this.text(n), 'a network path');
        return;
      }
      case 'TypeExpressionAst':
      case 'TypeConstraintAst':
        // catch [Some.Exception] only compares
        if (this.nodes[n.parent]?.type !== 'CatchClauseAst' && !HARMLESS_TYPES.has(typeName(n.props.TypeName))) this.ask(n, `[${n.props.TypeName}]`);
        return;
      case 'MemberExpressionAst':
        // $x::Name on an object reaches the static members of its type
        if (this.script.one(n, 'Member')?.type !== 'StringConstantExpressionAst' || (n.props.Static === 'True' && this.script.one(n, 'Expression')?.type !== 'TypeExpressionAst')) {
          this.ask(n, this.text(n));
        }
        return;
      case 'InvokeMemberExpressionAst': {
        const member = this.script.one(n, 'Member');
        const method = fold(member?.props.Value ?? '');
        const calculates = n.props.Static === 'True' ? this.harmlessStatic(n, method) : HARMLESS_METHODS.has(method) || (method === 'replace' && this.isText(this.script.one(n, 'Expression')));
        if (member?.type !== 'StringConstantExpressionAst' || !calculates) this.ask(n, this.text(n));
        // [regex]::Replace asks a block what to put in
        else if (n.props.Static === 'True' && method === 'replace') this.judgeBlocks(n, this.script.all(n, 'Arguments'));
        return;
      }
      case 'SwitchStatementAst':
        if (/File|Parallel/.test(n.props.Flags ?? '')) this.ask(n, 'switch -File');
        // a condition and what follows from it, by turns
        this.judgeBlocks(n, this.script.all(n, 'Clauses').filter((_, at) => at % 2 === 0));
        return;
      case 'ForEachStatementAst':
        if ((n.props.Flags ?? 'None') !== 'None') this.ask(n, 'foreach -Parallel');
        return;
      case 'FileRedirectionAst': {
        const to = this.script.one(n, 'Location');
        if (to?.type !== 'VariableExpressionAst' || variableName(to) !== 'null') this.ask(n, this.text(n), 'writes a file');
        return;
      }
      default:
        // functions, parameters, classes and whatever a later PowerShell adds
        this.ask(n, n.type === 'FunctionDefinitionAst' ? `function ${n.props.Name}` : this.text(n));
        this.whole.add(i);
    }
  }

  /** A variable, or an entry in a table that the script made. */
  private isOwn(n: ScriptNode | undefined): boolean {
    return n?.type === 'IndexExpressionAst' ? this.script.isOwnTable(this.script.one(n, 'Target')) : n?.type === 'VariableExpressionAst';
  }

  /**
   * Where PowerShell runs a block, the code of a command may not stand: `1 | Where-Object (Get-Command x).ScriptBlock` runs x.
   * Every error has some too, in $Error[0].InvocationInfo.MyCommand, so this looks at each script and not only at those with Get-Command.
   */
  private judgeBlocks(n: ScriptNode, places: readonly ScriptNode[]): void {
    if (!places.every((v) => this.isNoCode(v))) this.ask(n, this.text(n), 'could run the code of a command');
  }

  /** It stands in the script, it is calculated, or a command found it, by itself or with one property. */
  private isNoCode(node: ScriptNode | undefined, seen = new Set<ScriptNode>()): boolean {
    const isFound = ([command, ...properties]: readonly string[]): boolean => READERS.has(command) && !HANDS_OUT_CODE.has(command) && properties.length < 2;
    if (this.script.known(node)?.every((k) => k.text !== undefined || isFound(k.from?.split('.') ?? []))) return true;
    const n = this.script.resolve(node);
    // through variables, a list can be a part of itself
    if (!n || seen.has(n)) return n !== undefined;
    seen.add(n);
    switch (n.type) {
      case 'ExpandableStringExpressionAst':
      case 'ScriptBlockExpressionAst':
        return true;
      case 'ConvertExpressionAst':
        return CALCULATING_TYPES.includes(typeName(this.script.one(n, 'Type')?.props.TypeName ?? ''));
      case 'InvokeMemberExpressionAst': // the ones that don't ask by themselves calculate. This one hands out the parts of a list
        return fold(this.script.one(n, 'Member')?.props.Value ?? '') !== 'getenumerator';
      case 'MemberExpressionAst': // [datetime]::Today
        return n.props.Static === 'True';
      case 'ArrayExpressionAst':
      case 'ArrayLiteralAst':
      case 'BinaryExpressionAst':
      case 'HashtableAst':
      case 'StatementBlockAst':
        return Object.values(n.refs).flat().every((part) => this.isNoCode(this.nodes[part], seen));
      default:
        return false;
    }
  }

  /** A text for sure, and no file: $_.FullName.Replace('C:\work\', '') changes nothing. */
  private isText(n: ScriptNode | undefined): boolean {
    return this.script.known(n)?.every((k) => k.text !== undefined || /^get-(?:child)?item\.fullname$/.test(k.from ?? '')) === true;
  }

  private harmlessStatic(n: ScriptNode, method: string): boolean {
    const type = this.script.one(n, 'Expression');
    if (type?.type !== 'TypeExpressionAst') return false;
    const name = typeName(type.props.TypeName);
    return HARMLESS_STATICS.has(name) || HARMLESS_STATICS.has(`${name}::${method}`);
  }

  /** An XPath such as '//book' and a pattern such as '\\Temp\\' begin like a network path. A text is one of them where nothing else fits, and in a variable that goes nowhere else. */
  private onlySearches(i: number): boolean {
    // in $x = '//book' an expression stands between the text and the assignment
    const set = this.nodes[this.nodes[this.nodes[i].parent].parent];
    const target = set?.type === 'AssignmentStatementAst' ? this.script.assigned(set) : undefined;
    if (!target) return this.takesSearch(i);
    const name = variableName(target);
    const uses = this.nodes.flatMap((n, at) => (n.type === 'VariableExpressionAst' && variableName(n) === name && !this.isSet(at) ? [at] : []));
    return uses.length > 0 && uses.every((at) => this.takesSearch(at));
  }

  /** Only an XPath or a pattern fits at this place, so nothing can open what stands there as a path. */
  private takesSearch(i: number): boolean {
    const n = this.nodes[this.nodes[i].parent];
    switch (n.type) {
      case 'InvokeMemberExpressionAst':
        return /^select(?:nodes|singlenode)$/i.test(this.script.one(n, 'Member')?.props.Value ?? '') && n.refs.Arguments?.[0] === i;
      case 'BinaryExpressionAst':
        return SEARCHES.test(n.props.Operator) && n.refs.Right[0] === i;
      case 'ArrayLiteralAst':
        // the second part of -replace is what it puts in, and that can be a path
        return (n.refs.Elements[0] === i || this.nodes[n.parent].type === 'CommandAst') && this.takesSearch(this.nodes[i].parent);
      case 'CommandAst': {
        const at = n.refs.CommandElements.indexOf(i);
        const parameter = this.nodes[n.refs.CommandElements[at - 1]]?.props.ParameterName ?? '';
        const command = n.props.Real?.toLowerCase();
        // Select-String has its pattern first. When it is named elsewhere, a path comes first, and judgePaths looks at that
        if (command === 'select-string') return at === 1 || /^patt/i.test(parameter);
        return command === 'where-object' ? SEARCHES.test(parameter) : command === 'select-xml' && /^xp/i.test(parameter);
      }
      default:
        return false;
    }
  }

  // ---------- commands ----------

  private judgeCommand(n: ScriptNode): void {
    const operator = { Ampersand: '& ', Dot: '. ' }[n.props.InvocationOperator] ?? '';
    const { Name: name } = n.props;
    if (name === undefined) return this.ask(n, operator + this.text(this.script.all(n, 'CommandElements')[0]));
    const real = realName(n);
    const label = `${operator}${name}${real.toLowerCase() === name.toLowerCase() ? '' : ` (${real})`}`;
    if (!this.policy.system && FOR_THE_SYSTEM.has(programOf(real))) return this.ask(n, this.text(n), 'about the PC, not the project');
    const denied = this.denied(n, [name, real]);
    const program = isShowing(programOf(real));
    const why = denied ?? (program && !operator ? this.whyMore(n, programOf(real)) : '');
    if (why === undefined) return;
    const key = real.toLowerCase();
    const { values, parameters: shown } = this.script.wordsOf(n);
    const parameters = shown.map(fold);
    if (changesSomething(real)) return void this.changing.add(label);
    if (denied || program) return this.ask(n, this.text(n), why);
    if (operator || (!READERS.has(key) && !SHAPERS.has(key))) return this.ask(n, label);

    parameters.forEach((p, i) => {
      if (isRemoteParameter(p)) this.ask(n, `${real} -${shown[i]}`, 'another computer or another user');
      else if (WRITES_VARIABLE.test(p)) this.ask(n, `${real} -${shown[i]}`, 'writes a variable');
      else if (DOES_MORE[key]?.test(p) || entryFor([real, `-${p}`], true, true)?.misfit) this.ask(n, `${real} -${shown[i]}`);
    });
    // behind another one in a pipe, every command runs a block to get a value from it
    if (this.script.before(n) || RUNS_BLOCKS.has(key)) this.judgeBlocks(n, values.map((v) => v.node));
    else if (key === 'compare-object') this.judgeBlocks(n, values.flatMap((v) => (v.parameter?.startsWith('p') ? [v.node] : [])));
    // the pattern comes first, unless it has its name
    if (key === 'select-string' && values[0]?.node === this.script.all(n, 'CommandElements')[1] && !parameters.some((p) => /^patt/.test(p))) values.shift();

    if (READERS.has(key) && !this.inputIsPlain(n, real)) this.ask(n, real, 'takes its input from the pipeline');
    if (parameters.some((p) => isRemoteParameter(p) || WRITES_VARIABLE.test(p))) return; // reported, and no value makes it better
    if (key === 'foreach-object') this.judgeForEach(n, values, parameters);
    else if (key in PATH_COMMANDS) this.judgePaths(n, real, values);
    else if (key === 'get-winevent') this.judgeEvents(n, values);
    else if (key === 'get-ciminstance') this.judgeCim(n, values);
  }

  /** Whether the user has this command on the list of what always asks, under one of its names. */
  private denied(n: ScriptNode, names: readonly string[]): string | undefined {
    const rest = this.script.all(n, 'CommandElements').slice(1).map((e) => e.props.Value ?? this.script.written(e));
    const entry = names.map((name) => deniedIn([name, ...rest], this.policy.denied)).find(Boolean);
    return entry && `"${entry}" always asks`;
  }

  /**
   * Why a program can do more than show something: undefined when it is on the list above with all its words, or the rules for a
   * single command let it through. Without a reason, its name says enough.
   */
  private whyMore(n: ScriptNode, program: string): string | undefined {
    const rest = this.script.all(n, 'CommandElements').slice(1).map((e) => this.script.written(e)).join(' ');
    return SHOWING_PROGRAMS.get(program)?.test(rest) ? undefined : whyNot(`${program} ${rest}`, DIAG_POLICY, forGit(this.place, true));
  }

  /**
   * An object from the pipeline can bring parameters along, such as ComputerName or Path. So a command that reads comes first in
   * its pipeline, except where the input can only be text, a path that was looked at, or an object that such a command made itself.
   */
  private inputIsPlain(n: ScriptNode, command: string): boolean {
    const before = this.script.before(n);
    if (!before) return true;
    const key = command.toLowerCase();
    const last = commandName(before);
    if (key === 'select-string') return ['get-content', 'out-string'].includes(last) || isShowing(programOf(last));
    const input = this.script.known(before);
    if (TAKES_OBJECTS.has(key)) return input?.every((k) => SYSTEM_COMMANDS.has(k.from ?? '')) === true;
    return key in PATH_COMMANDS && this.judgeKnown(n, command, input, this.showsContent(n, key));
  }

  /**
   * Whether the content of the files counts, and not only their names. A checksum or a number of lines says as little as a name. But to get
   * it from files anywhere on the PC, a script reads them all, and that downloads each one that is only in the cloud.
   */
  private showsContent(n: ScriptNode, key: string): boolean {
    const asNumber = key === 'get-filehash' || (key === 'get-content' && this.isCounted(n));
    return asNumber ? this.place.everywhere === true : READS_CONTENT.has(key);
  }

  /** `Get-Content x | Measure-Object -Line` and (Get-Content x).Count show as little of a file as its name does. */
  private isCounted(n: ScriptNode): boolean {
    // with -Delimiter, the count would tell whether a text is in the file
    if (this.script.wordsOf(n).parameters.some((p) => /^d/i.test(p))) return false;
    const elements = this.script.all(this.nodes[n.parent], 'PipelineElements');
    const next = elements[elements.indexOf(n) + 1];
    if (next) {
      const { values, parameters } = this.script.wordsOf(next);
      // -Maximum and -Minimum print a line
      return commandName(next) === 'measure-object' && values.length === 0 && parameters.every((p) => /^(?:line|word|character|ignorewhitespace)$/i.test(p));
    }
    let i = this.nodes[n.parent].parent;
    while (/^(?:ParenExpression|ArrayExpression|StatementBlock)Ast$/.test(this.nodes[i].type)) i = this.nodes[i].parent;
    return this.nodes[i].type === 'MemberExpressionAst' && /^(?:count|length)$/i.test(this.script.one(this.nodes[i], 'Member')?.props.Value ?? '');
  }

  /** ForEach-Object takes blocks; a name in their place can call a method, as in `ForEach-Object Kill`. */
  private judgeForEach(n: ScriptNode, values: readonly Value[], parameters: readonly string[]): void {
    const named = parameters.find((p) => !['begin', 'process', 'end', 'inputobject', ...COMMON_VALUES].includes(p));
    if (named) return this.ask(n, `ForEach-Object -${named}`);
    for (const v of values) {
      if (v.node.type === 'ScriptBlockExpressionAst' || (v.parameter && ['inputobject', ...COMMON_VALUES].includes(v.parameter))) continue;
      this.ask(n, `ForEach-Object ${this.text(v.node)}`);
    }
  }

  private judgePaths(n: ScriptNode, command: string, values: readonly Value[]): void {
    const key = command.toLowerCase();
    for (const v of values) {
      // in PowerShell 7, a filter such as ..\x\* leads out of the folder
      if (v.parameter === 'filter' && !this.script.constants(v.node)?.every((filter) => !/[\\/]/.test(filter))) this.ask(n, `${command} -Filter ${this.text(v.node)}`, 'it can lead out of the folder');
      if (v.parameter && [...PATH_COMMANDS[key], ...COMMON_VALUES].includes(v.parameter)) continue;
      this.judgePath(n, command, v.node, this.showsContent(n, key));
    }
  }

  private judgePath(n: ScriptNode, command: string, node: ScriptNode, content: boolean): void {
    if (!this.judgeKnown(n, command, this.script.known(node), content)) this.ask(n, `${command} ${this.text(node)}`, 'the path is only known when it runs');
  }

  /** Judges each path that a value can stand for. False when only running the script would tell one, or when it shows the content of a file that nobody named. */
  private judgeKnown(n: ScriptNode, command: string, paths: readonly Known[] | undefined, content: boolean): boolean {
    const key = command.toLowerCase();
    for (const { text, from } of paths ?? []) {
      const p = text ?? (content ? undefined : FOUND.get(from ?? ''));
      if (p === undefined) return false;
      if (!p || (TAKES_NAMES.has(key) && !/[\\/:]/.test(p)) || (!content && this.policy.system && isHarmlessKey(p))) continue;
      const why = this.pathProblem(p, content);
      if (why) this.ask(n, `${command} ${p}`, why);
      else if (content || !this.place.everywhere) [p, ...behindWildcard(p, this.place.base)].filter((x) => this.isOutside(x)).forEach((x) => this.outside.add(x));
    }
    return paths !== undefined;
  }

  private absolute(p: string): string {
    return placeOfWord(p, this.place.base, true);
  }

  private isOutside(p: string): boolean {
    const { place } = this;
    const abs = this.absolute(p);
    return place.inside !== undefined && !(place.inside(abs) && place.inside(place.realPath(abs) ?? abs));
  }

  private pathProblem(p: string, content: boolean): string | undefined {
    if (/^[\\/]{2}/.test(p)) return 'a network path';
    if (p.includes('::') || /^[^\\/:]{2,}:/.test(p)) return 'a PowerShell drive';
    const abs = this.absolute(p);
    const real = this.place.realPath(abs);
    if (isSensitiveFile(p) || (real && isSensitiveFile(real))) return 'may hold secrets';
    if (placesOf([p], this.place.base, true).some((x) => this.place.guards?.(x, this.place.realPath(x)))) return 'notes there stay in your network';
    // the wildcard rule of the command check: `.en*` reads .env
    if (content && /[*?[\]]/.test(p)) return 'a wildcard can match files with secrets';
    return pathProblem(p, { windows: true }) ? 'an unusual path' : undefined;
  }

  private judgeEvents(n: ScriptNode, values: readonly Value[]): void {
    for (const v of values) {
      if (v.parameter && EVENT_VALUES.has(v.parameter)) continue;
      const value = this.script.resolve(v.node);
      if (value?.type !== 'HashtableAst') {
        // XML can name a file or another computer
        if (v.parameter && 'filterxml'.startsWith(v.parameter)) this.ask(n, 'Get-WinEvent -FilterXml');
        else this.judgePath(n, 'Get-WinEvent', v.node, true);
        continue;
      }
      const pairs = this.script.all(value, 'KeyValuePairs');
      for (let i = 0; i < pairs.length; i += 2) {
        const keys = this.script.constants(pairs[i]);
        if (!keys) this.ask(n, `Get-WinEvent ${this.text(pairs[i])}`);
        else if (keys.some((key) => /^path$/i.test(key))) this.judgePath(n, 'Get-WinEvent', pairs[i + 1], true);
      }
    }
  }

  private judgeCim(n: ScriptNode, values: readonly Value[]): void {
    let known = false;
    for (const v of values) {
      const p = v.parameter;
      if (p && CIM_VALUES.has(p)) continue;
      const text = this.script.constants(v.node);
      if (p === 'namespace') {
        // \\server\root\cimv2 asks that computer
        if (!text || text.some((t) => /^[\\/]{2}/.test(t))) this.ask(n, `Get-CimInstance -Namespace ${this.text(v.node)}`);
        continue;
      }
      // the class comes by name, by position, or in a query
      const query = p === 'query';
      const names = query ? text?.map((t) => /^\s*select\s[\w\s,*]*\sfrom\s+(\w+)/i.exec(t)?.[1] ?? '') : text;
      const byName = p === undefined || query || p === 'keyonly' || p === 'shallow' || (p.length > 1 && 'classname'.startsWith(p));
      if (byName && names?.length === 1 && isReadingClass(names[0])) known = true;
      else return this.ask(n, `Get-CimInstance ${this.text(v.node)}`);
    }
    if (!known) this.ask(n, 'Get-CimInstance', 'without a class');
  }
}

/** The paths of Git stay in the folder where it runs, because the notes and the Git settings there were looked at. The user can have opened it through a link. */
const forGit = ({ base, inside, realPath, namelessContent }: ScriptPlace, windows: boolean): PathCheck => ({
  base, realPath, namelessContent, windows, inside: (p) => [base, realPath(base) ?? base].some((dir) => isInside(p, dir)) && (inside?.(p) ?? true),
});

/** Why AutomCode's own list doesn't let a command through: undefined when it does, and without a reason when it doesn't have it. */
function whyNot(command: string, policy: CommandPolicy, place: PathCheck): string | undefined {
  // before a look at the folder of git -C, which can be on a server that is off
  if (!entryFor(tokenize(command), place.windows === true, policy.system)) return '';
  const { safe, reads, reason } = classifyCommand(command, policy, place);
  if (safe) return reads ? undefined : '';
  return reason.replace(/^Needs your OK: |\.$/g, '');
}

export function rateParsed(script: string, parsed: Parsed, place: ScriptPlace): Rating {
  if (!parsed.ok) return unchecked(parsed.problem, parsed.broken);
  if (parsed.nodes.length > MAX_PARTS) return unchecked('It is too long to check.');
  const check = new Check(script, parsed.nodes, place);
  const changing = [...check.changing];
  const unknown = [...check.unknown];
  const verdict = changing.length > 0 ? 'changing' : unknown.length > 0 ? 'unknown' : 'readonly';
  return { verdict, changing, unknown, unfamiliar: check.unfamiliar(), unset: verdict === 'readonly' ? check.unset() : [], outside: [...check.outside] };
}

/** For sh there is no parser here. So its commands may only stand one after another or in a pipe, and each has to be on the list of those that only read. */
function rateSh(script: string, place: ScriptPlace): Rating {
  const unread = notToCheck(script);
  if (unread) return unchecked(`It ${unread}`);
  const { pipes, sign } = pipesIn(script);
  if (sign) return unchecked(`"${sign}" can do more in sh than AutomCode can follow, so read this one.`);
  const { base, inside, realPath, everywhere, guards, policy = DIAG_POLICY } = place;
  const unknown: string[] = [];
  const outside = new Set<string>();
  for (const pipe of pipes) {
    // whether the pipe brings only whole paths, as find prints them. Any other word could be an option of wc, such as --files0-from=.env
    let paths = false;
    for (const command of pipe) {
      const [name, ...rest] = tokenize(command);
      const seen = (p: string): boolean => {
        if (inside && !inside(p) && !(everywhere && SHOWS_NAMES.test(name))) outside.add(p);
        return true;
      };
      const notes = placesOf(rest, base, false).some((p) => guards?.(p, realPath(p)));
      const why = notes ? 'notes there stay in your network' : name === 'xargs' && !paths ? 'it can get other words than paths' : whyNot(command, policy, name === 'git' ? forGit(place, false) : { base, realPath, windows: false, inside: seen });
      if (why !== undefined) unknown.push(why ? `${short(command)} (${why})` : short(command));
      paths = name === 'find' ? !rest.some((t) => /^-(?:ls|printf)$/.test(t)) : paths && /^(?:head|sort)$/.test(name) && rest.every((t) => /^-\w+$/.test(t));
    }
  }
  return { verdict: unknown.length > 0 ? 'unknown' : 'readonly', changing: [], unknown, outside: [...outside] };
}

/** Rates scripts without running them. When the check itself fails, all are unknown. */
export async function rateScripts(scripts: readonly string[], place: ScriptPlace, opts: Pick<RunOptions, 'shell' | 'signal'>): Promise<Rating[]> {
  if (!(place.windows ?? IS_WINDOWS)) return scripts.map((s) => rateSh(s, place));
  const parsed = await parsePowerShell(scripts, opts);
  return scripts.map((s, i) => (parsed ? rateParsed(s, parsed[i], place) : unchecked(IS_WINDOWS ? "The check didn't finish." : 'It can check a script for PowerShell only on Windows, so read this one.')));
}

export async function rateScript(script: string, place: ScriptPlace, opts: Pick<RunOptions, 'shell' | 'signal'>): Promise<Rating> {
  return (await rateScripts([script], place, opts))[0];
}

/** What the rating says of a command that isn't safe as a single one. When it can be several, the reason names the first that asks. */
export function asVerdict({ verdict, changing, unknown, outside = [], problem }: Rating, single: Verdict): Verdict {
  if (verdict === 'readonly' && outside.length === 0) return { safe: true, reads: true, reason: 'Safe: it only reads.' };
  if (verdict === 'readonly') return { safe: false, reads: true, reason: `Needs your OK: ${outside[0]} is outside the focus.` };
  const [first = ''] = unknown;
  // behind some of them, the reason stands in brackets
  const told = changing.length === 0 && first.endsWith(')');
  if (problem || !(single.several || (single.unlisted && told))) return single;
  const why = changing.length > 0 ? `${changing[0]} changes something` : told ? first : `in a line like this, only commands that just read run without it, and ${first} isn't one`;
  return { safe: false, reason: `Needs your OK: ${why}.` };
}
