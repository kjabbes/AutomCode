/**
 * AutomCode's own list of commands that only read (ARCHITECTURE.md, section 12). In automcode.auto.safeCommands, the entry
 * READ_ONLY stands for it. It is fixed here, so Diag can go by it too.
 *
 * On the left is how a command starts, and on the right how each word behind that has to look. What doesn't fit asks,
 * because it can write, delete or start something, reach the network, read a file that it doesn't name, show the
 * environment or how other programs were started, or never end. Which files a word may name is checked in policy.ts.
 */
export type Forms = Readonly<Record<string, RegExp>>;

export const READ_ONLY = 'read-only commands';

const ANY = /^/;
/** Only as it stands: `hostname x` gives the PC a new name. */
const ALONE = /(?!)/;
/** These options, and every word that is none: a name, a number or a text. */
const only = (options: string): RegExp => new RegExp(`^(?:${options}|[^-].*|)$`);

/** How Git prints and sorts names. With raw it prints the text of a file that a tag is on, and for a signature it starts a program. */
const LIST = '--(?:format|sort)=(?!.*(?:raw|signature)).+';
/** Behind an option that only fits a list, Git makes no branch: a name there says which ones to list. */
const BRANCHES = only(`-[arv]+|--(?:all|contains|list|merged|no-merged|remotes|verbose)|${LIST}`);

const EVERYWHERE: Forms = {
  'git blame': only('--|-[bceflnpstwCM]+\\d*|-L.*|--(?:date=.+|(?:line-)?porcelain|show-\\w+)'),
  // with a name behind it, git branch makes a branch, and git tag a tag
  'git branch': new RegExp(`^(?:-[arv]+|--(?:all|remotes|verbose|show-current)|${LIST})$`),
  'git branch -a': BRANCHES,
  'git branch -r': BRANCHES,
  'git branch --contains': BRANCHES,
  'git branch --list': ANY,
  'git branch --merged': BRANCHES,
  'git branch --no-merged': BRANCHES,
  'git check-ignore': ANY,
  'git config user.email': ALONE,
  'git config user.name': ALONE,
  'git describe': ANY,
  'git diff': ANY,
  'git for-each-ref': only(`--count=\\d+|${LIST}`),
  'git log': ANY,
  'git ls-files': only('--|-[cdikmostuvz]+|--(?:cached|deleted|directory|eol|error-unmatch|exclude-standard|full-name|ignored|modified|others|stage)'),
  // git reflog expire and delete take entries away
  'git reflog': /^(?:-.*|show|HEAD.*)$/,
  'git remote': /^(?:-v+|--verbose)$/,
  'git rev-list': ANY,
  'git rev-parse': ANY,
  'git shortlog': ANY,
  'git show': ANY,
  'git stash list': ANY,
  // before Git 2.22 this is a script, and it runs what a ' in a word lets through
  'git stash show': /^(?:-[-\w=]*|stash@\{\d+\}|\d+)$/,
  'git status': ANY,
  'git tag': new RegExp(`^(?:-n\\d*|${LIST})$`),
  'git tag --list': only(`-n\\d*|${LIST}`),
  'git tag -l': only(`-n\\d*|${LIST}`),
  'git --version': ALONE,
  // it looks for mistakes in the file and doesn't run it. A word with a - could load another one
  'node --check': /^[^-]/,
  // npm --version isn't here: a project's .npmrc can name the npm that answers
  'node --version': ALONE,
  'node -v': ALONE,
  'python --version': ALONE,
  'python -V': ALONE,
  'python3 --version': ALONE,
  'python3 -V': ALONE,
};
/** The programs in it. The check of a script for PowerShell knows others itself, and asks this list about these. */
export const LISTED_PROGRAMS: ReadonlySet<string> = new Set(Object.keys(EVERYWHERE).map((start) => start.split(' ')[0]));

/** With -Wait it never ends. PowerShell takes any beginning of the name that fits no other parameter. */
const NO_WAIT = /^(?!-wai)/i;

/** Those that a model sends most. The check of scripts (diag/rate.ts) knows the others, and takes half a second. */
const POWERSHELL: Forms = {
  dir: ANY,
  'Get-ChildItem': ANY,
  'Get-Content': NO_WAIT,
  ls: ANY,
  'Select-String': ANY,
  type: NO_WAIT,
};

/** With one of these, grep shows only names and numbers, so -r may read every file. In front of it stand only letters without a value: -rel looks for an l. */
const COUNTS = '-[abEFGhHiInoPrsvwx]*[cLlq][aAbBcCeEFGhHiIlLmnoPqrsvwx]*\\d*';
const COUNTING = new RegExp(`^${COUNTS}$`);

/** GNU, BSD and busybox have different options, and here are those that are harmless in each of them. */
const SH: Forms = {
  cat: ANY,
  // without -v it starts what follows
  'command -v': /^\w[\w.+-]*$/,
  dir: ANY,
  du: only('-[achklmsx]*(?:d\\d*)?|--(?:max-depth(?:=\\d+)?|apparent-size)'),
  echo: ANY,
  file: only('-[bhikIL]+|--(?:brief|mime(?:-type|-encoding)?)'),
  find: only('-(?:a|and|o|or|not|maxdepth|mindepth|type|i?name|i?path|empty|size|newer|mtime|mmin|prune|print0?|printf|ls|\\d+\\w?)'),
  grep: only(`${COUNTS}|-[aAbBcCeEFGhHiIlLmnoPqsvwx]*\\d*|--colou?r(?:=\\w+)?|--(?:include|exclude|exclude-dir)=.+`),
  head: ANY,
  hostname: ALONE,
  ls: ANY,
  pwd: ANY,
  sort: only('-[bcdfghiMnrRsuV]*(?:[kt].*)?'),
  stat: ANY,
  tail: /^(?:-[cnqrv]*\+?\d*|--(?:bytes|lines)=\+?\d+|\+\d+|[^-+].*|)$/,
  type: ANY,
  uname: /^-[amnoprsv]+$/,
  // it writes to a second file that it gets
  uniq: /^-(?:[cdDiu]+|[fsw]\d+)$/,
  wc: only('-[clmLw]+'),
  which: only('-a'),
  whoami: ALONE,
  // only behind a find (rateSh in diag/rate.ts)
  'xargs wc': /^-[clmLw]+$/,
  'xargs -0 wc': /^-[clmLw]+$/,
};

/** What Diag may ask this PC on top. A script may use them too. */
export const DIAG_SYSTEM_COMMANDS: readonly string[] = [
  'Get-Service',
  'Get-Process',
  'Get-WinEvent',
  'Get-EventLog',
  'Get-HotFix',
  'Get-ComputerInfo',
  'Get-NetTCPConnection',
  'Get-NetIPConfiguration',
  'Get-NetIPAddress',
  'Get-NetRoute',
  'Get-NetAdapter',
  'Get-NetFirewallProfile',
  'Get-DnsClientServerAddress',
  'Get-Volume',
  'Get-Disk',
  'Get-PhysicalDisk',
  'Get-Partition',
  'Get-PSDrive',
  'Get-PnpDevice',
  'Get-MpComputerStatus',
  'Get-ScheduledTask',
  'Get-ScheduledTaskInfo',
  'Confirm-SecureBootUEFI', 'Export-ScheduledTask', 'Get-AppxPackage', 'Get-ComputerRestorePoint', 'Get-Counter', 'Get-Culture', 'Get-LocalGroupMember',
  'Get-LocalUser', 'Get-MpPreference', 'Get-MpThreatDetection', 'Get-NetAdapterBinding', 'Get-NetAdapterStatistics', 'Get-NetConnectionProfile',
  'Get-NetFirewallApplicationFilter', 'Get-NetFirewallPortFilter', 'Get-NetFirewallRule', 'Get-NetNeighbor', 'Get-NetUDPEndpoint', 'Get-Printer',
  'Get-PrintJob', 'Get-SmbConnection', 'Get-SmbMapping', 'Get-SmbServerConfiguration', 'Get-SmbShare', 'Get-SmbShareAccess', 'Get-StorageReliabilityCounter',
  'Get-TimeZone', 'Get-VpnConnection', 'Get-WinDefaultInputMethodOverride', 'Get-WindowsOptionalFeature', 'Get-WinHomeLocation', 'Get-WinSystemLocale',
  'Get-WinUserLanguageList',
];
const POWERSHELL_SYSTEM: Forms = {
  ...Object.fromEntries(DIAG_SYSTEM_COMMANDS.map((c) => [c, ANY])),
  // -Volume can be on another computer
  'Get-AppxPackage': /^(?!-v)/i,
  // with -Continuous it never ends
  'Get-Counter': /^(?!-con)/i,
  // it writes a log where -LogPath says, and unpacks into -ScratchDirectory. With -Path it looks into the image of another Windows
  'Get-WindowsOptionalFeature': /^(?!-[lpsw])/i,
};

/** The columns of ps without args and command, which show how each program was started, with a password in it or not. */
const COLUMN = '(?:pid|ppid|user|uid|[%p]cpu|[%p]mem|rss|vsz|u?comm|etimes?|time|l?start|stat|state|nice|pri|tty|nlwp)=?';
const PS = new RegExp(`^(?:${COLUMN}(?:,${COLUMN})*|-[mr]|--(?:sort=-?%?\\w+|no-headers?))$`);
const UNIT = /^(?:--(?:no-pager|quiet|user)|\w[\w@.:-]*)$/;
const UNITS = /^--(?:no-pager|no-legend|all|user|failed|(?:state|type)=[\w,-]+)$/;

/**
 * The same outside Windows: the commands of diag/system.ts, in their usual forms. Four of those ask: systemctl status, launchctl
 * print and ps -A show how programs were started, and docker logs what they wrote.
 */
const SH_SYSTEM: Forms = {
  df: ANY,
  'diskutil list': ANY,
  'docker images': ANY,
  'docker info': ANY,
  // --no-trunc shows how the program in it was started
  'docker ps': only('-[aq]+|--(?:all|format(?:=.+)?)'),
  'docker version': ANY,
  'docker --version': ALONE,
  free: /^-[bghkmtw]+$/,
  id: /^-[gGnru]+$/,
  ifconfig: /^-[al]$/,
  // in any other place, a can be short for add
  'ip a': /^show$/,
  ip: /^(?:-(?:[46os]|br|brief)|addr|address|link|neigh|route|show)$/,
  journalctl: only('-[beknprux]*\\d*|--(?:no-pager|reverse|(?:lines|priority|since|unit|until)(?:=.+)?)'),
  'launchctl list': ALONE,
  'log show': only('--(?:last|style|predicate|info|debug|start|end)'),
  lsblk: ANY,
  // without -n it asks the network for names
  'lsof -nP': /^(?:-i(?:TCP|UDP)?(?::\d+)?|:\d+|-sTCP:LISTEN)$/,
  lspci: only('-[knsv]+'),
  'netstat -an': ALONE,
  'ps -Aco': PS,
  'ps -Ao': PS,
  'ps -Axo': PS,
  'ps -axo': PS,
  'ps -eo': PS,
  ss: /^(?:-[46aeHilmnopstuwx]+|[sd]port = :\d+)$/,
  sw_vers: ANY,
  'systemctl --failed': UNITS,
  'systemctl is-active': UNIT,
  'systemctl is-enabled': UNIT,
  'systemctl is-failed': UNIT,
  'systemctl list-timers': UNITS,
  'systemctl list-unit-files': UNITS,
  'systemctl list-units': UNITS,
  system_profiler: ANY,
  uptime: ANY,
  // with a number it never ends
  vm_stat: ALONE,
};

/** These show names, sizes, dates and counts, and nothing of what is in a file. So Diag lets them look outside the focus. */
export const SHOWS_NAMES = /^(?:df|dir|du|file|find|ls|stat|wc)$/;

/**
 * Where a wildcard can reach more than its folder and the links in there (behindWildcard). Behind one and a /, a name can be a
 * link again, and .* also stands for .., but .[!.]* doesn't. With a quote in the word, nobody looks closer.
 */
const GOES_FAR = /["']|[*?[\]][^*?[\]]*\/[^/]|(?:^|\/)(?:\[|\.{1,2}(?!\[!\.)[*?[])/;

/**
 * Whether a wildcard for sh may bring in every file, because the command shows nothing of what is in one. A name can begin with
 * a -, and wc --files0-from=.env and file -f.env do show it. So for these, something has to stand in front: src/*.js or ./*
 */
export const takesAnyFile = ([name, option]: readonly string[], word: string): boolean =>
  !GOES_FAR.test(word) && (/^(?:dir|ls|stat)$/.test(name) || (name === 'grep' && COUNTING.test(option)) || (/^(?:du|file|wc)$/.test(name) && /^[a-z\d./]/i.test(word)));

/** The list for one shell. `system`: with what Diag may ask the PC. */
export const readOnlyForms = (windows: boolean, system = false): Forms => ({
  ...EVERYWHERE,
  ...(windows ? POWERSHELL : SH),
  ...(system && (windows ? POWERSHELL_SYSTEM : SH_SYSTEM)),
});

/**
 * The entry that a command starts with, the longest one, and the first word behind it that doesn't fit. Case counts in sh, and
 * in options everywhere: on a Mac, ps -Eo shows the environment.
 */
export function entryFor(command: readonly string[], windows: boolean, system?: boolean): { start: string; misfit?: string } | undefined {
  const forms = readOnlyForms(windows, system);
  // some models always write git --no-pager diff. What a command prints goes into a pipe, so Git starts no pager anyway
  const tokens = /^git$/i.test(command[0] ?? '') && /^(?:-P|--no-pager)$/.test(command[1] ?? '') ? command.toSpliced(1, 1) : command;
  const same = (word: string, i: number): boolean => word === tokens[i] || (windows && !word.startsWith('-') && word.toLowerCase() === tokens[i]?.toLowerCase());
  const [start] = Object.keys(forms).filter((s) => s.split(' ').every(same)).sort((a, b) => b.length - a.length);
  return start === undefined ? undefined : { start, misfit: tokens.slice(start.split(' ').length).find((t) => !forms[start].test(t)) };
}
