import assert from 'node:assert/strict';
import { lstat, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultModeText } from '../src/agent/prompts';
import { diagScriptIn } from '../src/agent/toolText';
import { validateCall } from '../src/agent/validate';
import { IS_WINDOWS, isInside, samePath } from '../src/context/paths';
import { ChatFolder, pruneChatFolders } from '../src/diag/folder';
import { squeeze, squeezeWideTables } from '../src/diag/output';
import { asVerdict, rateScripts, Rating, ScriptPlace } from '../src/diag/rate';
import { COMMANDS } from '../src/diag/system';
import { classifyCommand, DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS, diagPolicyOf } from '../src/exec/policy';
import type { ToolName } from '../src/shared/protocol';
import { takesNoTime } from './cpu';
import { exists, tempDir, WINDOWS } from './diag-chat';

// ---------- the check: what a script would do ----------

/** Expects these verdicts. One start of PowerShell parses all scripts. */
async function expectEach<V extends Rating['verdict']>(scripts: Record<V, readonly string[]>, place: ScriptPlace = { base: 'C:\\work', realPath: () => undefined }): Promise<Record<V, Rating[]>> {
  const verdicts = Object.keys(scripts) as V[];
  const all = verdicts.flatMap((v) => scripts[v].map((s) => ({ v, s })));
  const ratings = await rateScripts(all.map(({ s }) => s), place, { shell: 'powershell', signal: new AbortController().signal });
  all.forEach(({ v, s }, i) => assert.equal(ratings[i].verdict, v, `${s}\n${JSON.stringify(ratings[i])}`));
  return Object.fromEntries(verdicts.map((v) => [v, ratings.filter((_, i) => all[i].v === v)])) as Record<V, Rating[]>;
}

/** Expects one verdict for all scripts. */
const expectAll = async (want: Rating['verdict'], scripts: readonly string[], place?: ScriptPlace): Promise<Rating[]> =>
  (await expectEach({ [want]: scripts } as Record<Rating['verdict'], readonly string[]>, place))[want];

test('scripts that only read and shape text are rated read-only', WINDOWS, async () => {
  const ratings = await expectAll('readonly', [
    "Get-Service | Where-Object { $_.Status -eq 'Stopped' } | Select-Object Name, DisplayName",
    "Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.State -ne 'Running' } | Select-Object Name, State, ExitCode | Format-List",
    'Get-CimInstance -ClassName Win32_Service -Filter "StartMode=\'Auto\'" | Format-Table Name, State -AutoSize',
    'Get-CimInstance -Query "SELECT Name FROM Win32_Service WHERE State = \'Stopped\'"',
    [
      '# Fehler der letzten Stunden prüfen',
      '$since = (Get-Date).AddHours(-24)',
      "$filter = @{ LogName = 'System'; Level = 1, 2; StartTime = $since }",
      '$events = Get-WinEvent -FilterHashtable $filter -ErrorAction SilentlyContinue',
      'if ($events) { $events | Group-Object ProviderName | Sort-Object Count -Descending | Select-Object -First 10 Count, Name | Format-Table } else { "None." }',
    ].join('\n'),
    'try { Get-Service Spooler -ErrorAction Stop } catch [System.InvalidOperationException] { "Missing: $($_.Exception.Message)" } finally { "done" }',
    'foreach ($s in Get-Service) { if ($s.Status -eq "Stopped") { Write-Output ("{0}: {1}" -f $s.Name, $s.StartType) } }',
    '$n = 0; while ($n -lt 3) { $n++; Start-Sleep -Milliseconds 5 }; for ($i = 0; $i -lt 2; $i++) { $i }',
    '[math]::Round((Get-Volume -DriveLetter C).SizeRemaining / 1GB, 1); [pscustomobject]@{ When = [datetime]::Now.ToString("yyyy-MM-dd") } | ConvertTo-Json',
    'gsv | ? Status -eq Running | % { $_.Name } | sort | select -First 5',
    // not the beginning of -InformationVariable
    "Get-Service | Where-Object Name -in 'Spooler', 'BITS'",
    'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Name, Id, @{ n = "MB"; e = { [math]::Round($_.WorkingSet64 / 1MB) } }',
    '$log = "C:\\Windows\\WindowsUpdate.log"; if (Test-Path $log) { Get-Content $log -Tail 50 | Select-String "err.*" }',
    'Get-NetTCPConnection -State Listen 2>$null | Sort-Object LocalPort | Select-Object LocalPort, OwningProcess',
    'Get-ScheduledTask | Where-Object State -ne Disabled | Get-ScheduledTaskInfo | Where-Object LastTaskResult -ne 0',
    'Get-PSDrive | Select-Object -First 1 | Format-List *',
    'switch ((Get-Service Spooler).Status) { "Running" { "ok" } default { "not running" } }',
    '"a\\b" -split "\\\\" -replace "\\\\[^\\\\]+$", ""',
    // harmless in spite of their verbs
    'Set-StrictMode -Version Latest; New-TimeSpan -Hours 1; Start-Sleep 0',
    // what there is: commands, modules, rights and settings
    'Get-Command git, node -ErrorAction SilentlyContinue | Select-Object Name, Source, Version',
    'if (Get-Command docker -ErrorAction SilentlyContinue) { "there" } else { Write-Warning "missing" }; Get-Command -Verb Get -Noun Net* -Module NetTCPIP',
    'Get-Module -ListAvailable -Name Az* | Out-Null; Get-Alias -Definition Get-ChildItem; Get-Help Get-Service -Examples; Get-Help about_If; Get-History; Get-Location',
    'Get-Acl C:\\work\\src | Format-List Owner, AccessToString',
    'Get-NetFirewallProfile | Format-Table Name, Enabled; Get-NetIPAddress -AddressFamily IPv4; Get-NetRoute; Get-Disk; Get-PhysicalDisk; Get-Partition -DriveLetter C; Get-PnpDevice -PresentOnly; Get-MpComputerStatus',
    'Get-Content C:\\work\\package.json | ConvertFrom-Json | Select-Object name, version',
  ]);
  for (const r of ratings) assert.deepEqual([r.changing, r.unknown, r.problem], [[], [], undefined]);
});

test('a program runs in Auto only with what is known to show something', WINDOWS, async () => {
  const shows = [
    'hostname', 'whoami', 'whoami.exe /groups', 'WHOAMI /user /fo csv', 'ipconfig', 'ipconfig /all', 'systeminfo', 'systeminfo /fo list', 'where.exe git', 'where.exe node npm',
    'netstat -ano', 'netstat -a -n -o', 'netstat -rn', 'netstat -ano -p tcp', 'tasklist', 'tasklist /svc', 'tasklist /fi "imagename eq node.exe" /fo csv | ConvertFrom-Csv',
    'docker ps', 'docker ps -a --format "table {{.Names}}\\t{{.Status}}"', 'docker container ls --all', 'docker images', 'docker version', 'docker info --format "{{.ServerVersion}}"',
    // why a service is stopped: what it needs, what starts it, and what happens when it fails
    'sc.exe query', 'sc.exe query Spooler', 'sc.exe queryex Spooler', 'sc.exe qc W32Time', 'sc.exe qtriggerinfo W32Time', 'SC.EXE qfailure Spooler', 'sc.exe qdescription Spooler',
    'nvidia-smi', 'nvidia-smi --query-gpu=name,memory.total,memory.used --format=csv,noheader',
    'netsh winhttp show proxy', 'netsh wlan show interfaces', 'netsh.exe wlan show networks mode=bssid', 'netsh wlan show profiles',
    'powercfg /a', 'powercfg -list', 'powercfg /q', 'powercfg /query SCHEME_CURRENT SUB_SLEEP', 'powercfg /requests', 'powercfg /lastwake', 'powercfg /devicequery wake_armed', 'powercfg.exe /getactivescheme',
    'w32tm /query /status', 'w32tm /query /source', 'dotnet --list-sdks', 'dotnet --list-runtimes',
    'git --version', 'git --version 2>$null', 'node --version', 'node -v', 'git status; node --check src/a.js', 'python --version', 'python -V', 'python3 --version; git status', 'java -version 2>&1',
    // git as for a single command
    'git status', 'git log --oneline -5', 'git diff --stat -- src/a.ts', 'git branch --list', 'git rev-parse HEAD', 'git log -5 --format=%h', 'git log -5 --pretty=format:"%h %s"', 'git show HEAD:src/a.ts',
    // their output is text
    "ipconfig /all | Select-String 'DNS'", "netsh wlan show interfaces | Select-String 'Signal'", 'netstat -ano | Select-String ":5432" | Select-Object -First 3', '$lines = git log --oneline | Select-String fix; $lines.Count',
  ];
  await expectAll('readonly', shows);
  const asks = [
    'hostname other', 'ipconfig /release', 'ipconfig /flushdns', 'ipconfig /displaydns', 'whoami $x', 'systeminfo /s srv1', 'where.exe /r C:\\ *.key', 'tasklist /s srv1', 'tasklist /fi "$x"',
    // without -n it asks the network for names, and a number at the end repeats it
    'netstat -a', 'netstat -anf', 'netstat -ano 5',
    'docker', 'docker rm web', 'docker run alpine', 'docker exec web ls', 'docker -H tcp://srv1 ps', 'docker ps; docker stop web', 'docker ps --format "$(calc)"',
    // reports that write a file, another computer, and what the global.json of a project names
    'powercfg', 'powercfg /batteryreport', 'powercfg /energy', 'powercfg /sleepstudy', 'powercfg /srumutil', 'powercfg /hibernate off', 'powercfg /h', 'powercfg /setactive x',
    'powercfg /query "$x"', 'w32tm /query /status /computer:srv1', 'w32tm /query /configuration /computer:$x', 'w32tm /resync', 'w32tm /stripchart /computer:srv1', 'dotnet --version', 'dotnet --info', 'dotnet run',
    'wsl --list', 'wsl ls', 'nvidia-smi -r', 'nvidia-smi -pl 200',
    'node a.js', 'node -v a.js', 'node -e "1"', 'node --check -r x', 'node --check $x', 'node --check C:\\other\\a.js', '& node --check a.js', 'npm -v', 'npm.cmd --version', 'npm test', 'npm install', 'python a.py', 'python -c "1"', 'java -jar a.jar', 'yarn --version',
    'git push', 'git fetch', 'git -c core.fsmonitor=calc status', 'git --exec-path=. status', 'git log --output=x', 'git -C ..\\other status', 'git diff C:\\other\\a.txt', 'git show HEAD:.env', 'git $x', 'git log > x.txt',
    // nor with words that PowerShell or git read in another way, or a secret file that a range or ./ hides
    "git log '-1'--output=x", "git log '--grep=a b\" --output=x \"c'", "git log '--grep=a b\\' 'c --output=x d'", 'git diff --no-index -p.env a.txt', 'git show HEAD:.pgpass..HEAD:a.ts --no-walk', 'git show HEAD:./.kube/./config',
    // or with files that no word names
    'git show --all', '"HEAD:.env" | git show --stdin', 'git show --end-of-options HEAD', 'git diff HEAD~1:.kube HEAD:.kube',
    'git diff --no-index --% %USERPROFILE%\\x.txt a.txt', 'git diff --no-index --"%" %USERPROFILE%\\x.txt a.txt',
    // the program itself has to be the one on the path
    '& git status', '.\\git.exe --version', 'C:\\work\\whoami.exe', 'function whoami { calc }; whoami', '"a.txt" | git status --stdin $x',
    // without .exe, where is a filter, and it can write a variable like every command
    'Get-Service | where Name -eq x -OutVariable PSDefaultParameterValues', 'Get-Date -ov x', 'Get-Date -OutV x', 'Get-Date -InformationV x', 'Get-Date -pi x',
  ];
  const ratings = await expectAll('unknown', asks);
  assert.deepEqual(ratings[1].unknown, ['ipconfig /release'], 'the card says what it is about');
  // a change stays one, also behind a program. In PowerShell 5.1, sc without .exe writes a file
  await expectAll('changing', ['Set-Alias git Stop-Service; git Spooler', 'git status; net stop Spooler', 'docker ps | ForEach-Object { Stop-Service $_ }', 'sc.exe config W32Time start= disabled', 'sc.exe start W32Time', 'sc.exe \\\\srv1 query', 'sc.exe query $x', 'sc query x']);
  // so does every other form of netsh. One shows the password of a Wi-Fi network
  await expectAll('changing', ['netsh wlan show profile name=x key=clear', 'netsh wlan show profiles name=x key=clear', 'netsh wlan show profiles x', 'netsh wlan export profile', 'netsh -r srv1 winhttp show proxy', 'netsh -f x.txt', 'netsh', 'netsh advfirewall set allprofiles state off']);
  // what a word stands for is looked up in the folder where the script runs
  const lookedUp: string[] = [];
  const place: ScriptPlace = { base: 'C:\\work', realPath: () => undefined, namelessContent: (tokens, base) => (lookedUp.push(`${base}: ${tokens.join(' ')}`), tokens.includes('1a2b3c4') ? 'why' : undefined) };
  await expectAll('unknown', ['git show 1a2b3c4 | Select-Object -First 5'], place);
  await expectAll('readonly', ['git show 1a2b3c5 | Select-Object -First 5'], place);
  assert.deepEqual(lookedUp, ['C:\\work: git show 1a2b3c4', 'C:\\work: git show 1a2b3c5']);
});

test('what a look at commands, modules and rights can reach beyond this PC, or start, asks', WINDOWS, async () => {
  await expectAll('unknown', [
    'Get-Command \\\\srv1\\share\\x.exe',
    'Get-Command $x',
    'Get-Command Get-ChildItem -ArgumentList Cert:',
    'Get-Command C:\\work\\.env',
    '$x | Get-Command',
    'Get-Module -PSSession $s',
    'Get-Module -ListAvailable \\\\srv1\\modules',
    'Get-Help Get-Service -Online',
    'Get-Help Get-Service -ShowWindow',
    'Get-Help //srv1/share/x.ps1',
    // it waits for more text and never ends
    'Get-Content C:\\work\\app.log -Wait',
    'gc C:\\work\\app.log -Tail 5 -wai | Select-String error',
    'Get-Acl HKLM:\\Software\\x',
    'Get-Acl .env',
    'Get-Acl $x',
    'Get-NetFirewallProfile -PolicyStore example.com\\x',
    'Get-NetIPAddress -CimSession srv1',
    'Get-Disk -CimSession srv1',
    '& Get-Command git',
    '(Get-Command git).ScriptBlock.Invoke()',
  ]);
  // a file is judged like every other one, and a name is none
  const [file, name] = await rateScripts(['Get-Command C:\\other\\x.ps1', 'Get-Command x; Get-Help x; Get-Module x'], { base: 'C:\\work', realPath: () => undefined, inside: (p) => isInside(p, 'C:\\work\\src') }, { shell: 'powershell', signal: new AbortController().signal });
  assert.deepEqual([file.verdict, file.outside, name.verdict, name.outside], ['readonly', ['C:\\other\\x.ps1'], 'readonly', []]);
});

test('the code of a command never runs as a block that is handed over', WINDOWS, async () => {
  const code = '(Get-Command Clear-Host).ScriptBlock';
  const runsIt = [
    `1 | Where-Object ${code}`,
    `1 | Sort-Object -Property:${code}`,
    `1 | Where-Object ([object]${code})`,
    `$list = @('x') + ${code}; 1 | Select-Object $list; 1 | Where-Object $list[1]`,
    `$list = @(${code}); 1 | Where-Object $list[0]`,
    `$list = @(${code}); $parts = $list.GetEnumerator(); 1 | Select-Object $parts`,
    `1 | Select-Object Name, @{ n = 'x'; e = ${code} }`,
    `Compare-Object 1 2 -Property ${code}`,
    // in a pipe also as any other value
    `1 | Write-Output -InputObject ${code}`,
    `switch (1) { ${code} { } }`,
    `'a b' -split ${code}`,
    `'a b' -replace 'a', ${code}`,
    `[regex]::Replace('a', 'a', ${code})`,
    // also through a variable, by a name that hides it, and from a script file, a module or an alias
    `$c = Get-Command Clear-Host; $t = @{ e = $c.ScriptBlock }; 1 | Group-Object $t`,
    'Get-Command Clear-Host | Select-Object -ExpandProperty Scr* | ForEach-Object { 1 | Measure-Object $_ }',
    '$b = (Get-Command C:\\work\\x.ps1).ScriptBlock; Where-Object -InputObject 1 $b',
    "1 | Where-Object (Get-Module x).ExportedFunctions['y'].ScriptBlock",
    '1 | Where-Object (Get-Module x).OnRemove',
    '1 | Where-Object (Get-Alias x).ResolvedCommand.ScriptBlock',
    // every error has it as well, in a script without any of these commands
    '1 | Where-Object $Error[0].InvocationInfo.MyCommand.ScriptBlock',
    'try { Get-Disk -Number 999 -ErrorAction Stop } catch { 1 | Sort-Object $_.InvocationInfo.MyCommand.ScriptBlock }',
    '$x = Get-Disk -Number 999 2>&1; 1 | Where-Object $x.InvocationInfo.MyCommand.ScriptBlock',
    '$Error[0] | Select-Object -ExpandProperty Invo* | ForEach-Object { 1 | Where-Object $_ }',
  ];
  for (const { unknown } of await expectAll('unknown', runsIt)) assert.match(unknown.join(), /\(could run the code of a command\)$/);
  await expectAll('readonly', [
    // what is written in the script was looked at, and to show the code runs nothing
    `Get-Command git | Select-Object Name, Source, @{ n = 'Version'; e = { $_.Version } } | Sort-Object Name | Format-Table -AutoSize; ${code}`,
    "Get-Module -ListAvailable | Group-Object Name | Where-Object Count -gt 1 | ForEach-Object { $_.Group | Sort-Object Version -Descending | Select-Object -First 1 }",
    "$c = Get-Command git; $dir = $c.Source -replace '\\\\git\\.exe$', ''; Write-Output $dir; switch ($c.CommandType) { 'Application' { $c.Source } default { \"$_\" } }",
    // two lists that are parts of each other
    '$a = $b, 1; $b = $a, 1; Get-Command git | Select-Object $a',
    // what is calculated, and what any other command found, with one property
    '$since = (Get-Date).AddDays(-7); $limit = 100 * 1MB; Get-ChildItem | Where-Object LastWriteTime -gt $since | Where-Object Length -gt $limit',
    '[int]$top = "5"; $rest = [int]$top; Get-Process | Select-Object -First $top -Skip $rest; Get-ChildItem | Where-Object LastWriteTime -gt ([datetime]::Today)',
    'foreach ($p in Get-Process) { Get-NetTCPConnection | Where-Object OwningProcess -eq $p.Id }; Get-LocalUser | Where-Object Enabled -eq $true',
    '$n = 5; if (Test-Path x) { $n = 10 }; $columns = @("Name", @{ n = "MB"; e = { $_.Length / 1MB } }); Get-ChildItem | Select-Object $columns -First $n',
    // the Replace of a text, and what Compare-Object compares, run nothing
    'Get-ChildItem | ForEach-Object { $_.FullName.Replace($PWD.Path, "") }',
    '$a = git show HEAD:a.txt; Compare-Object $a (Get-Content a.txt)',
  ]);
});

test("in Build, several commands in one line follow the user's lists, and what looks at the PC asks", WINDOWS, async () => {
  const place: ScriptPlace = { base: 'C:\\work', realPath: () => undefined, policy: { safe: DEFAULT_SAFE_COMMANDS, denied: ['git log', 'Get-Content', 'sort', 'docker'] } };
  await expectAll('readonly', ['git status; git diff', 'Get-ChildItem -Recurse -File | Sort-Object Length | Select-Object -First 5', 'if (Test-Path a.ts) { Select-String x a.ts }', 'node --version; where.exe node'], place);
  const asks = {
    'git status; git log -5': 'git log -5 ("git log" always asks)',
    'git diff; git --no-pager log': 'git --no-pager log ("git log" always asks)',
    // under each of its names
    'Get-Content a.ts | Select-Object -First 5': 'Get-Content a.ts ("Get-Content" always asks)',
    'gc a.ts | Select-Object -First 5': 'gc a.ts ("Get-Content" always asks)',
    'Get-ChildItem | sort Length': 'sort Length ("sort" always asks)',
    'git status; docker ps': 'docker ps (about the PC, not the project)',
    'Get-Process | Select-Object -First 5': 'Get-Process (about the PC, not the project)',
    'gcim Win32_BIOS | Format-List': 'gcim Win32_BIOS (about the PC, not the project)',
    'git status; sc.exe query Spooler': 'sc.exe query Spooler (about the PC, not the project)',
    'git status; git push': 'git push',
    'git status; git branch x': 'git branch x ("git branch" is on the list of safe commands, but not with "x")',
  };
  const ratings = await expectAll('unknown', Object.keys(asks), place);
  assert.deepEqual(ratings.map((r) => r.unknown[0]), Object.values(asks));
  // a script of Diag looks at the PC. Of the denied entries, only those count that are the user's own
  const look = 'git log -5; docker ps; Get-Process | sort CPU; sc.exe query Spooler';
  await expectAll('readonly', [look]);
  await expectAll('readonly', [look], { ...place, policy: diagPolicyOf({ safe: [], denied: DEFAULT_DENIED_COMMANDS }) });
  const [diag] = await expectAll('unknown', [look], { ...place, policy: diagPolicyOf({ safe: [], denied: [...DEFAULT_DENIED_COMMANDS, 'docker', 'Get-Process'] }) });
  assert.deepEqual(diag.unknown, ['docker ps ("docker" always asks)', 'Get-Process ("Get-Process" always asks)']);
  // with the ending of its file or without it, a program is the same
  const [ending] = await expectAll('unknown', ['docker.exe ps; whoami /groups; hostname.exe'], { ...place, policy: diagPolicyOf({ safe: [], denied: ['docker', 'whoami.exe'] }) });
  assert.deepEqual(ending.unknown, ['docker.exe ps ("docker" always asks)', 'whoami /groups ("whoami.exe" always asks)']);
});

test('the card says why a command asks that only the check of scripts knows', WINDOWS, async () => {
  const policy = { safe: DEFAULT_SAFE_COMMANDS, denied: DEFAULT_DENIED_COMMANDS };
  const place = { base: 'C:\\work', realPath: () => undefined, inside: (p: string) => isInside(p, 'C:\\work') };
  const why = {
    'cat .env': 'Get-Content .env (may hold secrets).',
    'cat ../notes.md': '../notes.md is outside the focus.',
    'ps': 'ps (about the PC, not the project).',
    // where the check knows no more, the reason of the single command stays
    'npm test': '"npm" isn\'t on the list of safe commands.',
    'git branch new': '"git branch" is on the list of safe commands, but not with "new".',
    'rm a.txt': '"rm" always asks.',
    'git status; (': 'contains ";", which can chain, redirect or expand commands.',
  };
  const ratings = await rateScripts(Object.keys(why), { ...place, policy }, { shell: 'powershell', signal: new AbortController().signal });
  assert.deepEqual(ratings.map((r, i) => asVerdict(r, classifyCommand(Object.keys(why)[i], policy, place)).reason), Object.values(why).map((w) => `Needs your OK: ${w}`));
});

/** A script of Diag: names may come from everywhere, the content of files only from the focus. */
const wholePc: ScriptPlace = { base: 'C:\\work', realPath: () => undefined, inside: (p) => isInside(p, 'C:\\work'), everywhere: true };
const inBuild: ScriptPlace = { ...wholePc, everywhere: false, policy: { safe: DEFAULT_SAFE_COMMANDS, denied: [] } };

test('the folders of Windows from the environment are judged like any other path. Every other variable there can hold a key', WINDOWS, async () => {
  const { readonly } = await expectEach({
    readonly: [
      'Get-Content "$env:SystemRoot\\win.ini"',
      'Get-ChildItem $env:USERPROFILE; Get-ChildItem "$env:USERPROFILE\\Downloads", "${env:ProgramFiles(x86)}\\x"; Get-ChildItem $env:TEMP\\*.log',
      '$env:Path -split ";"; "$env:COMPUTERNAME runs $env:OS"',
      '$folders = @("$env:TEMP", "$env:SystemRoot\\Temp"); foreach ($f in $folders) { if (Test-Path $f) { Get-ChildItem $f -Recurse } }',
    ],
    unknown: [
      'Get-ChildItem "$env:API_KEY\\x"',
      '$env:TEMP = "C:\\x"',
      '[string]$env:TEMP = "C:\\x"',
      'Get-Content "$env:SystemDrive\\work\\.env"',
      // `N is an N, so this is .env too
      'Get-Content "$env:SystemDrive\\work\\.e`NV"',
      // $x is empty before it is set, and then this is a network path
      'Get-ChildItem "$x\\\\server\\share"; $x = "C:"',
    ],
  }, wholePc);
  assert.deepEqual(readonly.map((r) => [r.outside, r.unset]), [[[`${process.env.SystemRoot}\\win.ini`], []], [[], []], [[], []], [[], []]], 'what is in a file there is still outside the focus');
  const { PUBLIC: before } = process.env;
  process.env.PUBLIC = '\\\\server\\public';
  try {
    const [moved] = await expectAll('unknown', [
      'Get-ChildItem "$env:PUBLIC\\Documents"', 'Get-CimInstance Win32_BIOS -Namespace "$env:PUBLIC\\root"', 'Get-Counter "$env:PUBLIC\\x"', 'Get-PrintJob $env:PUBLIC',
    ], wholePc);
    assert.deepEqual(moved.unknown, ['Get-ChildItem \\\\server\\public\\Documents (a network path)']);
  } finally {
    if (before === undefined) delete process.env.PUBLIC;
    else process.env.PUBLIC = before;
  }
});

test('a variable stands for every value that the script gives it, also in a loop. Each one is judged', WINDOWS, async () => {
  const { unknown } = await expectEach({
    readonly: [
      '$p = $null; if (Test-Path b.txt) { $p = "b.txt" }; Get-Content $p',
      'foreach ($p in "a.txt", "b.txt") { Get-Content $p }',
      '$list = @("a.txt"; "b.txt"); $list | ForEach-Object { Get-Content $_ }; $list | Get-Item',
      '$n = @{}; foreach ($p in Get-Process) { $n[$p.Name] += $p.WorkingSet64 }; $n["x"] = 1; $n',
    ],
    unknown: [
      'foreach ($p in "a.txt", ".env") { Get-Content $p }',
      '"a.txt", ".env" | ForEach-Object { Get-Content $_ }',
      '$p = ".env"; Get-Content $p; $p = "a.txt"',
      // PowerShell doesn't let a script set this one, and joins the parts of such a list to one text
      '$HOME = "a.txt"; Get-Content $HOME',
      '$OFS = ""; Get-Item ("\\", "\\server\\share"), "x"',
      '$OFS = ""; $a = "\\", "\\server\\share"; Get-Item $a, "x"',
      '$OFS = ""; [string]$a = "\\", "\\server\\share"; Get-Item $a',
      // to itself, and in more ways than anybody can look at
      '$a = $b; $b = $a; Get-Item $a',
      ['$a0 = "x"', ...Array.from({ length: 40 }, (_, i) => `$a${i + 1} = $a${i}; $a${i + 1} = $a${i}`), 'Get-Item $a40'].join('\n'),
      // a table that gets another entry, or isn't one
      '$h = @{ LogName = "System" }; $h["Path"] = "C:\\other\\x.evtx"; Get-WinEvent -FilterHashtable $h',
      '$k = "Level"; $k = "Path"; Get-WinEvent -FilterHashtable @{ $k = "$x" }',
      '$h = @{}; $h = (Get-Command Get-Item).Parameters; $h["a"] = 1',
      '$h = @{}; [object]$h = (Get-Command Get-Item).Parameters; $h["a"] = 1',
      '$x["a"] = 1',
    ],
  }, wholePc);
  assert.deepEqual(unknown.slice(0, 2).map((r) => r.unknown), [['Get-Content .env (may hold secrets)'], ['Get-Content .env (may hold secrets)']]);
});

test('what a command found itself may be looked at, by name. A text from a file or another object can be anything', WINDOWS, async () => {
  const { readonly } = await expectEach({
    readonly: [
      'Get-ChildItem D:\\ -Directory | Where-Object Name -ne x | Sort-Object Name | ForEach-Object { (Get-ChildItem $_.FullName -Recurse | Measure-Object Length -Sum).Sum }',
      'foreach ($d in Get-ChildItem D:\\) { Test-Path $d.FullName }; $f = Get-Item D:\\x; Get-Acl $f.FullName; (Get-ChildItem D:\\).FullName | Get-Item',
      'Get-ChildItem D:\\ | Where-Object { Test-Path $_.FullName } | Get-Item',
      'Get-Process | ForEach-Object { (Get-Item $_.Path).VersionInfo }; Get-CimInstance Win32_UserProfile | ForEach-Object { Get-ChildItem $_.LocalPath }; Get-AppxPackage | ForEach-Object { Get-ChildItem $_.InstallLocation }',
      'Get-Printer | Get-PrintJob; Get-Printer | ForEach-Object { Get-PrintJob -PrinterName $_.Name }',
    ],
    unknown: [
      'Get-Content list.txt | ForEach-Object { Get-Item $_ }',
      'Get-Content list.txt | Get-Item',
      'Get-ChildItem D:\\ | ForEach-Object { Get-Item $_.Target }',
      // with -Name these are texts, and a key of the registry can be named //server/share/x
      'Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -Name | Get-Item',
      'Get-ChildItem D:\\ | Select-Object @{ n = "FullName"; e = { "\\" + "\\server" } } | ForEach-Object { Get-Item $_.FullName }',
      'Get-CimInstance Win32_Service | ForEach-Object { Get-Item $_.PathName }',
      'Get-SmbMapping | ForEach-Object { Get-ChildItem $_.RemotePath }',
      // here $_ is something else than what comes through the last pipe
      '$t | ForEach-Object { Get-ChildItem | ForEach-Object { Get-Item $_ } { } }',
      '$t | ForEach-Object { Get-ChildItem | ForEach-Object { Get-Item $_ } -InputObject C:\\other }',
      '$t | ForEach-Object { Get-ChildItem | Sort-Object -InputObject C:\\other | ForEach-Object { Get-Item $_ } }',
      'Get-ChildItem | ForEach-Object { switch ($t) { default { Get-Item $_ } } }',
      'Get-ChildItem | ForEach-Object { try { Get-Date } catch { Get-Item $_ } }',
      'Get-ChildItem | ForEach-Object { $PSItem = $t; Get-Item $_ }',
      'Get-ChildItem | ForEach-Object { $_ = $t; Get-Item $_ }',
      'Get-ChildItem | Group-Object { Get-Item $_ }',
    ],
  }, wholePc);
  for (const r of readonly) assert.deepEqual(r.outside, []);
  // programs and profiles can be anywhere on the drive: outside the project of a command, and where notes are that stay in the network
  const programs = ['Get-Process | ForEach-Object { Get-Item $_.Path }'];
  const root = path.parse(homedir()).root;
  const [command] = await expectAll('readonly', programs, { ...wholePc, everywhere: false });
  assert.deepEqual(command.outside, [root]);
  const [notes] = await expectAll('unknown', programs, { ...wholePc, guards: (p) => samePath(p, root) });
  assert.match(notes.unknown.join(), /notes there stay in your network/);
});

test('an object of the system may go through the pipe to another command for the system, and nothing else may', WINDOWS, async () => {
  await expectEach({
    readonly: [
      'Get-Disk | Get-Partition; Get-PhysicalDisk | Sort-Object Size | Get-StorageReliabilityCounter',
      'Get-NetAdapter | Where-Object Status -eq Up | Get-NetAdapterStatistics; Get-NetFirewallRule | Get-NetFirewallPortFilter',
      'Get-ScheduledTask | ForEach-Object { $info = $_ | Get-ScheduledTaskInfo; $info.LastRunTime }',
    ],
    unknown: [
      // Windows PowerShell takes ComputerName from an object for these
      'Get-Process | Get-Service',
      'Get-ScheduledTask | Get-Process',
      '[pscustomobject]@{ CimSession = "srv1" } | Get-Partition',
      'Import-Csv x.csv | Get-Partition',
      'Get-Content x.txt | Get-NetFirewallRule',
      '"\\", "x" | Get-Partition',
      'Get-Partition | Get-Volume',
      'Get-Disk | ForEach-Object { $_ } | Get-Partition',
    ],
  });
});

test('a computer in front of a counter or a printer is asked, so only names of this PC run', WINDOWS, async () => {
  await expectEach({
    readonly: [
      "Get-Counter '\\Processor(_Total)\\% Processor Time' -SampleInterval 1 -MaxSamples 5; Get-Counter -ListSet Memory; Get-PrintJob -PrinterName 'a printer' -ID 3",
      'Get-WindowsOptionalFeature -Online -FeatureName x; Get-AppxPackage -Name x -AllUsers',
    ],
    unknown: [
      "Get-Counter -Counter '\\\\srv1\\Memory\\Available MBytes'", 'Get-Counter $x', 'Get-PrintJob "\\\\srv1\\x"', 'Get-PrintJob $x', 'Get-Counter -Continuous', 'Get-Counter -ComputerName srv1',
      // a log and an image of Windows are files, and the apps on a volume can lie on another computer
      'Get-WindowsOptionalFeature -Online -LogPath C:\\work\\x', 'Get-WindowsOptionalFeature -Path C:\\work', 'Get-AppxPackage -Volume $x',
    ],
  });
});

test('of the registry, Auto reads only keys that are known to hold no secret, and what is below them', WINDOWS, async () => {
  const uninstall = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
  const { unknown } = await expectEach({
    readonly: [
      `Get-ItemProperty HKLM:\\${uninstall}\\*, "HKCU:\\${uninstall}\\*", 'hklm:\\software\\wow6432node\\microsoft\\windows\\currentversion\\uninstall\\*' | Select-Object DisplayName`,
      `Get-ChildItem HKLM:\\${uninstall} | ForEach-Object { Get-ItemProperty $_.PSPath }; Get-ChildItem HKLM:\\${uninstall} -Recurse | Get-ItemProperty`,
      "(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name LongPathsEnabled).LongPathsEnabled; Test-Path HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
      // certificates are public. Their private keys come only through methods
      'Get-ChildItem Cert:\\LocalMachine\\My -Recurse | Where-Object NotAfter -lt (Get-Date)',
    ],
    unknown: [
      'Get-ItemProperty HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion',
      'Get-ChildItem HKLM:\\SOFTWARE\\Microsoft -Recurse',
      `Get-ItemProperty HKLM:\\${uninstall}Other`,
      `Get-ItemProperty HKLM:\\${uninstall}\\..\\..\\..\\Windows NT\\CurrentVersion\\Winlogon`,
      `Get-ItemProperty HKLM:\\${uninstall}\\x/../../Group Policy`,
      `Get-ItemProperty Registry::HKLM\\${uninstall}`,
      `Get-ItemProperty HKU:\\${uninstall}`,
      `Get-Content HKLM:\\${uninstall}`,
      'Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon"',
      'Get-ChildItem HKCU:\\Environment',
      '(Get-Item Cert:\\CurrentUser\\My\\x).PrivateKey.ExportParameters($true)',
    ],
  }, wholePc);
  assert.deepEqual(unknown[0].unknown, ['Get-ItemProperty HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion (a PowerShell drive)']);
});

test('in a project, content that is only counted is like a name, so it may come from every file. What prints a line of one asks', WINDOWS, async () => {
  for (const place of [inBuild, { ...wholePc, everywhere: false }]) {
    const { readonly } = await expectEach({
      readonly: [
        'Get-ChildItem -Recurse -File src | ForEach-Object { "{0}: {1}" -f $_.FullName, (Get-Content $_.FullName | Measure-Object -Line).Lines }',
        'Get-ChildItem -Recurse -File | ForEach-Object { [pscustomobject]@{ Lines = (Get-Content $_.FullName).Count; Path = $_.FullName.Replace((Get-Location).Path + "\\", "") } }',
        '$files = Get-ChildItem -Recurse -Include *.js; "Total: $(($files | Get-Content).Count)"; @($files | Get-Content).Length',
        'Get-ChildItem -Recurse | Get-Content | Measure-Object -Line -Word -Character -IgnoreWhiteSpace; Get-Content src\\*.ts | Measure-Object',
        'Get-ChildItem -Recurse -File | Get-FileHash; foreach ($e in "*.ts", "*.pem") { (Get-ChildItem -Recurse -Filter $e).Count }',
      ],
      unknown: [
        'Get-ChildItem -Recurse | Get-Content',
        'Get-ChildItem -Recurse | Select-String x',
        'Get-ChildItem -Recurse | ForEach-Object { Get-Content $_.FullName -Raw }',
        'Get-ChildItem -Recurse | ForEach-Object { [IO.File]::ReadAllBytes($_.FullName) }',
        'Get-ChildItem -Recurse | Get-Content | Measure-Object -Maximum',
        'Get-ChildItem -Recurse | Get-Content | Measure-Object Length',
        'Get-ChildItem -Recurse | Get-Content | Sort-Object | Measure-Object -Line',
        'Get-ChildItem -Recurse | ForEach-Object { (Get-Content $_.FullName)[0].Length }',
        'Get-ChildItem -Recurse | ForEach-Object { (Get-Content $_.FullName).ToString() }',
        'Get-ChildItem -Recurse | ForEach-Object { (Get-Content $_.FullName).SyncRoot }',
        // whether a text is in a file is more than its name
        'Get-ChildItem -Recurse | ForEach-Object { (Select-String "KEY=a" $_.FullName).Count }',
        // where a text parts the content, the count tells whether it is there
        'Get-ChildItem -Recurse | ForEach-Object { (Get-Content $_.FullName -Delimiter "KEY=a").Count }',
        '(Get-Content .env).Count',
        'Get-Content list.txt | ForEach-Object { (Get-Content $_).Count }',
        // on a file, Replace overwrites another one
        'Get-ChildItem | ForEach-Object { $_.Replace("C:\\work\\a", "b") }',
        'Get-ChildItem | ForEach-Object { $_.Directory.Replace("a", "b") }',
        // in PowerShell 7, a filter can lead out of the folder
        "Get-ChildItem -Filter '..\\other\\*' | Get-FileHash",
        'Get-ChildItem -Filter:../other/*',
        '$up = ".."; Get-ChildItem -Filter "$up\\..\\*"',
      ],
    }, place);
    for (const r of readonly) assert.deepEqual(r.outside, []);
  }
});

test('a script of Diag asks before it reads all files that it finds, also for a number: it would download those that are only in the cloud', WINDOWS, async () => {
  const { readonly } = await expectEach({
    readonly: ['Get-FileHash C:\\other\\a.iso', '(Get-Content C:\\other\\a.log).Count', 'Get-FileHash a.iso; Get-Content a.log | Measure-Object -Line'],
    unknown: ['Get-ChildItem D:\\ -Recurse -File | Get-FileHash', 'Get-ChildItem D:\\ -Recurse -File | ForEach-Object { (Get-Content $_.FullName).Count }', 'Get-FileHash D:\\*'],
  }, wholePc);
  assert.deepEqual(readonly.map((r) => r.outside), [['C:\\other\\a.iso'], ['C:\\other\\a.log'], []]);
});

test('in Build, the registry, the environment and what looks at the PC ask', WINDOWS, async () => {
  await expectAll('unknown', ['"$env:USERNAME"; git status', 'Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Get-ChildItem Cert:\\', 'git status; netsh wlan show interfaces', 'powercfg /a; git status', 'w32tm /query /status; git status'], inBuild);
});

test('commands that change something are named, by their real name too', WINDOWS, async () => {
  const scripts = [
    'Stop-Service Spooler',
    'kill 1234',
    'Get-Service Spooler | Stop-Service',
    'Restart-Computer',
    'Set-Service Spooler -StartupType Disabled',
    'New-Item C:\\work\\x',
    'Clear-EventLog System',
    'Disable-NetAdapter x',
    'Enable-NetAdapter x',
    'Install-Module x',
    'Uninstall-Module x',
    'Start-Process calc',
    'Remove-Item C:\\work\\x',
    'Format-Volume -DriveLetter D', // Format-Table and Format-List are harmless
    'sc.exe stop Spooler',
    '& "C:\\Windows\\System32\\net.exe" stop Spooler',
    'reg add HKLM\\Software\\x',
    'shutdown /r',
    'Microsoft.PowerShell.Management\\Stop-Process 1',
    // wherever they are
    'Get-Service | ForEach-Object { Stop-Service $_ }',
    'if ($x) { "a" } elseif (Stop-Service x) { "b" }',
    '"now: $(Stop-Service x)"',
    '@{ a = (Stop-Service x) }',
    'function f { Stop-Service x }; f',
    'Get-Date; & { Stop-Service x }',
    'Get-Service | Sort-Object { Stop-Service x }',
  ];
  const ratings = await expectAll('changing', scripts);
  assert.deepEqual(ratings[1].changing, ['kill (Stop-Process)']);
  assert.deepEqual(ratings[14].changing, ['sc.exe']);
  assert.deepEqual(ratings[19].changing, ['Stop-Service']);
});

test('what the check does not know is unknown: methods, properties, types, programs, calls and files', WINDOWS, async () => {
  const ratings = await expectAll('unknown', [
    // method calls and property assignments
    '(Get-Service Spooler).Stop()',
    'Get-Process x | ForEach-Object Kill',
    'Get-Process x | % -MemberName Kill',
    'Get-Process x | ForEach-Object { $_.Kill() }',
    '$m = "Kill"; (Get-Process x).$m()',
    '(Get-Service Spooler).StartType = "Disabled"',
    '$x.Count++',
    // .NET types, and ways to them
    '[IO.File]::ReadAllText("C:\\work\\x")',
    '[System.Diagnostics.Process]::Start("calc")',
    '(Get-Process)[0]::Start("calc")',
    '"x" -as "wmiclass"',
    '[scriptblock]::Create("calc").Invoke()',
    '[array]::Copy($a, $b, 1)',
    'New-Object Net.WebClient',
    'Add-Type -TypeDefinition "class X {}"',
    // running a name or a text
    '$c = "calc"; & $c',
    '. $c',
    '. C:\\work\\x.ps1',
    '& { Get-Date }',
    'Invoke-Expression "calc"',
    'iex "calc"',
    'Invoke-CimMethod x',
    '$ExecutionContext.InvokeCommand.InvokeScript("calc")',
    // files, functions and everything that isn't a statement of the list
    'Get-Service > C:\\work\\out.txt',
    'Get-Service 2>> err.txt',
    'Get-Service | Out-File x.txt',
    'Get-Service | Tee-Object x.txt',
    'function f { Get-Date }; f',
    'filter f { $_ }',
    'param($x) Get-Date',
    'begin { Get-Date }',
    'class X { }',
    'trap { "x" }',
    'data { "x" }',
    'switch -File C:\\work\\x { default { $_ } }',
    // other programs, and the network
    'calc.exe',
    'cmd /c dir',
    'powershell -c Get-Date',
    'wmic service list',
    'ping 10.0.0.1',
    'Test-NetConnection x',
    'Resolve-DnsName x',
    'Invoke-WebRequest https://example.com',
    // names every JavaScript object has
    'constructor',
    '__proto__',
  ]);
  assert.deepEqual(ratings[0].unknown, ['(Get-Service Spooler).Stop()']);
  assert.deepEqual(ratings[1].unknown, ['ForEach-Object Kill']);
});

test('remote parameters, drives, network paths and files with secrets are unknown', WINDOWS, async () => {
  await expectAll('unknown', [
    'Get-Service -ComputerName srv1',
    'Get-Service -Comp srv1',
    'Get-Service -Cn srv1',
    'Get-CimInstance Win32_Service -ComputerName:srv1',
    'Get-CimInstance Win32_Service -CimSession $s',
    'Get-NetAdapter -Session x',
    'Get-WinEvent -LogName System -Credential $c',
    '$p = @{ ComputerName = "srv1" }; Get-Service @p',
    '$PSDefaultParameterValues = @{ "*:ComputerName" = "srv1" }; Get-Service',
    // $variable:x is $x
    '$variable:PSDefaultParameterValues = @{ "*:Path" = "C:\\x" }; Get-ChildItem',
    '$x = "C:\\work\\a.log"; $variable:x = "C:\\" + "x"; Get-Content $x',
    '$x = "C:\\work\\a.log"; $Variable:Script:X = "C:\\" + "x"; Get-Content $x',
    '"srv1" | Get-Service',
    // drives other than disks
    'Get-ChildItem Env:',
    '$env:API_KEY',
    '"$env:API_KEY"',
    'Get-ItemProperty HKLM:\\Software\\x',
    'Get-Item Registry::HKLM\\x',
    'Get-Content function:prompt',
    '$function:x = { "y" }',
    '${C:\\work\\x.txt}',
    // network paths
    'Get-Content \\\\server\\share\\x.txt',
    'Get-ChildItem //server/share',
    '"\\\\$server\\share"',
    'Get-WinEvent -FilterHashtable @{ Path = "\\\\server\\x.evtx" }',
    'Get-Volume -FilePath $x',
    // files with secrets, however the path is written
    'Get-Content .env',
    'Get-Content "C:/work/.env "',
    "Get-Content 'C:\\work\\.env:x'",
    'Get-Content ~\\.ssh\\id_ed25519',
    'Get-Content C:\\work\\.en*',
    'Select-String -Quiet password C:\\work\\.env',
    'Select-String C:\\work\\.env -Pattern x',
    'Get-Content -Path:C:\\work\\.env',
    'Get-Content a.txt, .env',
    // paths that only the run would tell
    'Get-Content $x',
    'Get-Content ("C:\\work\\" + ".env")',
    '$p = "a.txt"; $p = ".env"; Get-Content $p',
    '$p = "a.txt"; $p += "b"; Get-Content $p',
    'foreach ($p in ".env") { Get-Content $p }',
    '$OFS = ""; [string]$p = ".e", "nv"; Get-Content $p',
    'Get-ChildItem C:\\work | Get-Content',
    'Get-ChildItem C:\\work -Recurse | Select-String password',
    '$h = @{ LogName = "System" }; $h += @{ Path = "x" }; Get-WinEvent -FilterHashtable $h',
    'Get-WinEvent -FilterXml "<QueryList />"',
  ]);
  // the options of Windows' script hosts begin like a network path. The card names the program, and what is one still counts
  const hosts = ['cscript //nologo C:\\work\\x.vbs /all', 'cscript //B //T:30 //E:jscript C:\\work\\x.js', 'cscript //T:$seconds "//NoLogo" C:\\work\\x.vbs', 'cscript //?'];
  for (const { unknown } of await expectAll('unknown', hosts)) assert.deepEqual(unknown, ['cscript']);
  const servers = ['cscript //nologo \\\\server\\x.vbs', 'cscript //nologo //server/x.vbs', 'cscript //logo/x.vbs', 'cscript \\\\nologo', 'cscript //nologos', 'Get-Content //b', 'Get-ChildItem //s', 'Get-Command //x'];
  for (const { unknown } of await expectAll('unknown', servers)) assert.match(unknown.join(), /\(a network path\)/);
  // an XPath begins like one too. It doesn't count where only an XPath fits, nor in a variable that goes nowhere else
  const xpaths = [
    "Select-Xml -Path C:\\work\\a.xml -XPath '//book'",
    "$doc.SelectNodes('//m:book', $names)",
    '$doc.SelectSingleNode("//book[@id=\'$id\']")',
    "$all = '//book'; $doc.SelectNodes($all); Select-Xml -Content $text -XPath $all",
  ];
  assert.deepEqual((await expectAll('unknown', xpaths)).map((r) => r.unknown), [
    ['Select-Xml'],
    ["$doc.SelectNodes('//m:book', $names)"],
    ['$doc.SelectSingleNode("//book[@id=\'$id\']")'],
    ['$doc.SelectNodes($all)', 'Select-Xml'],
  ]);
  const besideXPaths = [
    "Select-Xml -XPath '//book' -Path //server/a.xml",
    "$doc.SelectNodes('//book', '//server/a.xml')",
    "$doc.Load('//server/a.xml')",
    "$a = '//server/a.xml'; $doc.SelectNodes($a); $doc.Load($a)",
    "$a = '//server/a.xml'",
  ];
  for (const { unknown } of await expectAll('unknown', besideXPaths)) assert.match(unknown.join(), /'?\/\/server\/a\.xml'? \(a network path\)/);
  // and so does a search pattern: \\Temp\\ finds the folder Temp in a path. Such a script only reads, so Auto runs it
  await expectAll('readonly', [
    "Get-Process | Where-Object { $_.Path -match '\\\\Temp\\\\' -or $_.Path -cnotmatch \"\\\\$name\\\\\" }",
    "Get-Process | Where-Object Path -NotMatch '\\\\Windows\\\\'",
    "Get-CimInstance Win32_Printer | Where-Object { $_.Name -like '\\\\srv1\\*' }",
    "(Get-Process).Path -replace '\\\\Temp\\\\.*$', '' -split '\\\\WindowsApps\\\\', 2",
    "Get-Content C:\\work\\a.log | Select-String '\\\\Temp\\\\', '\\\\Downloads\\\\'; Select-String -Path C:\\work\\a.log -Pattern '\\\\Temp\\\\'",
    "$temp = '\\\\Temp\\\\'; Get-Process | Where-Object { $_.Path -match $temp -and $_.Name -notmatch $temp }",
  ]);
  const besidePatterns = [
    "$p -replace '^C:', '\\\\server\\c'",
    "'\\\\server\\c' -replace 'c', 'd'",
    "-split '\\\\server\\c'",
    "$p -eq '\\\\server\\c'",
    "Select-String '\\\\server\\c' -Pattern x",
    "Get-Content C:\\work\\a.log | Select-String x -Path '\\\\server\\c'",
    "Get-ChildItem C:\\work -Filter '\\\\server\\c'",
    "$p -match (Get-Content '\\\\server\\c')",
    "$x = '\\\\server\\c'; $p -match $x; Get-Item $x",
    "$x = '\\\\server\\c'; $p -replace $x, $x",
    "$x = '\\\\server\\c'; $p -match 'c'",
    "$x = 'C:\\work\\a.log'; $variable:x = '\\\\server\\c'; $p -match $variable:x; Get-Content $x",
  ];
  for (const { unknown } of await expectAll('unknown', besidePatterns)) assert.match(unknown.join(), /\\\\server\\c'? \(a network path\)/);
  // a link or a short name leads to the file with the secrets
  await expectAll('unknown', ['Get-Content C:\\work\\notes.txt'], { base: 'C:\\work', realPath: () => 'C:\\work\\.env' });
  await expectAll('readonly', ['Get-Content C:\\work\\notes.txt']);
  // so does one to a note that the model may not have, and around it the names of such notes could show
  const guarded = { base: 'C:\\work', realPath: (p: string) => (p.endsWith('link') ? 'C:\\brain\\wiki' : undefined), guards: (p: string, real = p) => isInside(real, 'C:\\brain') || isInside('C:\\brain', real) };
  for (const { unknown } of await expectAll('unknown', ['Get-Content C:\\brain\\wiki\\a.md', 'Get-ChildItem C:\\ -Recurse', 'Get-ChildItem C:\\work\\link'], guarded)) assert.match(unknown.join(), /notes there stay in your network/);
  await expectAll('readonly', ['Get-ChildItem C:\\work', 'Get-Service'], guarded);
});

test('only well-known CIM classes are read-only: Win32_Product repairs every program it lists', WINDOWS, async () => {
  await expectAll('unknown', [
    'Get-CimInstance Win32_Product',
    'gcim win32_product',
    'Get-CimInstance -Class Win32_Product',
    'Get-CimInstance -Query "select * from Win32_Product"',
    'Get-CimInstance -KeyOnly Win32_Product',
    'Get-CimInstance Win32_Service, Win32_Product',
    'Get-CimInstance CIM_Product',
    '$c = "Win32_Product"; Get-CimInstance $c',
    'Get-CimInstance "Win32_$x"',
    'Get-CimInstance Win32_Environment',
    'Get-WmiObject Win32_Service',
  ]);
});

test('a script the parser refuses, or that can look different from what runs, is unknown and says why', WINDOWS, async () => {
  const ratings = await expectAll('unknown', ['if (', 'Get-Date\u202e', 'using namespace System.IO\nGet-Date', '#Requires -RunAsAdministrator\nGet-Date', 'configuration X { }']);
  assert.match(ratings[0].problem ?? '', /PowerShell can't read line 1 at "if \(": \S/);
  assert.deepEqual(ratings.map((r) => Boolean(r.broken)), [true, false, false, false, false], 'only a syntax error means that it cannot run');
  assert.match(ratings[1].problem ?? '', /doesn't show \(U\+202E\)/);
  assert.match(ratings[2].problem ?? '', /"using"/);
  assert.deepEqual(ratings[3].unknown, ['#Requires']);
  assert.match(ratings[4].problem ?? '', /"configuration"/);
  await expectAll('readonly', ['# Query the services using CIM\nGet-CimInstance Win32_Service']);
  const loads = ['\r\n\t using module x', '\u0085 using module x', '#> \u0085\n\nusing module x', 'if (1) {\n\n  configuration X { }\n}', '$x = \u0085\tconfiguration X { }'];
  for (const { problem } of await expectAll('unknown', loads)) assert.match(problem ?? '', /^It uses "(?:using|configuration)", which loads code from elsewhere/);
  const rows = ['\n', '\r\n', '\n\n', ' \n', '\u0085', ';', '( '].map((row) => `${row.repeat(19_900 / row.length)}x`);
  await takesNoTime(() => rateScripts(rows, wholePc, { shell: 'powershell', signal: new AbortController().signal }));
  // each of these lines makes the check look at all the others
  // short enough to be parsed, with too many parts then
  const [long, shorter] = await rateScripts([580, 100].map((lines) => '$x="//a";[void]$y.SelectNodes($x)\n'.repeat(lines)), wholePc, { shell: 'powershell', signal: new AbortController().signal });
  assert.equal(long.problem, 'It is too long to check.');
  assert.equal(shorter.problem, undefined);
});

test('a syntax error is named with its place, also in one long line', WINDOWS, async () => {
  const long = "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 | Format-Table Name, Id, @{n='CPU';e={[int]$_.CPU]}";
  const ratings = await expectAll('unknown', [long, "Get-Date\n  Write-Output 'no end\nGet-Service\n", 'Get-Date\nforeach ($s in 1..3) {\n  $s\n']);
  assert.match(ratings[0].problem ?? '', /line 1 at "….*@\{n='CPU';e=\{\[int\]\$_\.CPU\]": .*'\]'/);
  assert.match(ratings[1].problem ?? '', /line 2 at "Write-Output 'no end": /);
  assert.match(ratings[2].problem ?? '', /line 2 at "foreach \(\$s in 1\.\.3\) \{": /);
  assert.ok(ratings.every((r) => r.broken && (r.problem?.length ?? 0) < 250));
});

test('the commands that the model gets run in Auto without a card', WINDOWS, async () => {
  const examples = Object.values(COMMANDS.windows);
  const given = defaultModeText('diag').commands?.split('\n') ?? [];
  examples.forEach((example, i) => assert.ok(given[i].endsWith(`: ${example}`), example));
  const nowhere: ScriptPlace = { base: 'C:\\work', realPath: () => undefined, inside: () => false, everywhere: true };
  for (const r of await expectAll('readonly', examples, nowhere)) assert.deepEqual([r.unset, r.outside], [[], []]);
});

test('a variable that nothing sets is found, and no other one', WINDOWS, async () => {
  const scripts: [string, string[]][] = [
    ["Get-Process | Select-Object -First 10 ProcessName, @{n='MB';e={[int]($_WorkingSet/1MB)}}", ['_WorkingSet']],
    ['foreach ($s in $services) { $s.Name }', ['services']],
    ['$limit = 5; "$limt of $limit"', ['limt']],
    // every way to set one, and those that PowerShell has
    ['$a, $b = 1, 2; [int]$c = 3; $d += 4; $e++; foreach ($f in 1..3) { $f }; for ($g = 0; $g -lt 3; $g++) { $g }; "$a $b $c $d $e"', []],
    ['$script:h = 1; $h; $variable:i = 1; $i; 1..3 | ForEach-Object { $sum += $_ }; $SUM', []],
    ['$ErrorActionPreference = "Stop"; $WarningPreference; $PSVersionTable; $PID; $IsWindows; $?; $null; $true; $Error; $HOME; $OFS', []],
    ['try { 1 } catch { $_; $PSItem }; "x" -match "x"; $Matches; \'$notOne\'; "^a$|b"', []],
    // it asks anyway
    ['Stop-Service $name', []],
  ];
  const ratings = await rateScripts(scripts.map(([s]) => s), { base: 'C:\\work', realPath: () => undefined }, { shell: 'powershell', signal: new AbortController().signal });
  scripts.forEach(([s, unset], i) => assert.deepEqual(ratings[i].unset, unset, s));
});

test('the paths a command names outside the focus are listed, and nothing that only looks like one', WINDOWS, async () => {
  const scripts: [string, string[]][] = [
    ["Get-Content notes.txt | Select-String 'C:\\d'; Get-ChildItem; Get-ChildItem C:\\work\\src -Filter *.ts", []],
    ["Get-Service | Where-Object { $_.Name -match '\\d+' }; Get-Volume -DriveLetter D", []],
    ['Get-Content ..\\notes.txt | Select-Object -First 1', ['..\\notes.txt']],
    ["$file = 'C:\\other\\a.log'; Get-Content $file -Tail 5", ['C:\\other\\a.log']],
    ['Get-ChildItem src, D:\\, ~ -Recurse | Measure-Object', ['D:\\', '~']],
    ['Get-Item link.txt', ['link.txt']],
  ];
  const where = { base: 'C:\\work', realPath: (p: string) => (p.endsWith('link.txt') ? 'C:\\other\\real.txt' : undefined) };
  const inside = (p: string): boolean => isInside(p, 'C:\\work');
  const opts = { shell: 'powershell', signal: new AbortController().signal } as const;
  const [ratings, free] = await Promise.all([{ ...where, inside }, where].map((p) => rateScripts(scripts.map(([s]) => s), p, opts)));
  scripts.forEach(([s, outside], i) => assert.deepEqual([ratings[i].verdict, ratings[i].outside, free[i].outside], ['readonly', outside, []], s));
});

test('a script may look anywhere for what is there. What is in a file outside the focus is listed, whichever command reads it', WINDOWS, async () => {
  const scripts: [string, string[]][] = [
    ['Get-ChildItem D:\\ -Recurse | Measure-Object Length -Sum; Test-Path C:\\other\\a.log; Get-Item ..\\notes.txt; Get-Acl C:\\other', []],
    ["Get-Content C:\\other\\a.log -Tail 5; gc '..\\b.log'", ['C:\\other\\a.log', '..\\b.log']],
    ["Select-String -Path C:\\other\\a.log -Pattern 'x'; sls 'x' ..\\b.log", ['C:\\other\\a.log', '..\\b.log']],
    ["$log = 'C:\\other\\a.evtx'; Get-WinEvent -Path $log -MaxEvents 5", ['C:\\other\\a.evtx']],
    ["Get-WinEvent -FilterHashtable @{ Path = 'C:\\other\\a.evtx'; ID = 1 } -MaxEvents 5", ['C:\\other\\a.evtx']],
    ['Get-Command C:\\other\\x.ps1 | Format-List *; Get-Help ..\\y.ps1; Get-Module C:\\other\\z.psd1 -ListAvailable', ['C:\\other\\x.ps1', '..\\y.ps1', 'C:\\other\\z.psd1']],
    ['Get-Content src\\a.ts; Get-WinEvent -LogName System -MaxEvents 5; Get-Service; Get-Command git', []],
  ];
  const place: ScriptPlace = { base: 'C:\\work', realPath: () => undefined, inside: (p) => isInside(p, 'C:\\work'), everywhere: true };
  const ratings = await expectAll('readonly', scripts.map(([s]) => s), place);
  scripts.forEach(([s, outside], i) => assert.deepEqual(ratings[i].outside, outside, s));
});

test('&& and || of PowerShell 7 join commands like a semicolon', WINDOWS, async (t) => {
  const reads = ['Get-Date && Get-Location', 'Get-Service | Select-Object -First 1 || Get-Process', 'ipconfig && node --version; Get-Date'];
  const asks = ['Get-Date && Remove-Item x', 'Get-Date || & $x', 'Get-Date && Get-Location > x.txt', 'Get-Date && Get-Content .env', 'Get-Date && Get-Location &', 'Get-Content (Get-Date && "x")'];
  const ratings = await rateScripts([...reads, ...asks], { base: 'C:\\work', realPath: () => undefined }, { shell: 'pwsh', signal: new AbortController().signal });
  if (ratings[0].problem) return t.skip('PowerShell 7 is not here');
  [...reads, ...asks].forEach((s, i) => assert.equal(ratings[i].verdict === 'readonly', i < reads.length, `${s}\n${JSON.stringify(ratings[i])}`));
});

test('no answer from the parser means unknown', { skip: !IS_WINDOWS }, async () => {
  const stopped = AbortSignal.abort();
  const [r] = await rateScripts(['Get-Date'], { base: tmpdir(), realPath: () => undefined }, { shell: 'powershell', signal: stopped });
  assert.equal(r.verdict, 'unknown');
  assert.ok(r.problem);
});

// ---------- the script in a call or in a reply ----------

test('the call takes the script from the names models use for it, without a code fence', () => {
  const of = (args: unknown, name = 'run_diag_script') => {
    const v = validateCall(name, args, ['run_diag_script']);
    return v.ok ? v.call.args : v.error;
  };
  assert.deepEqual(of({ purpose: 'List  services\n', script: 'Get-Service' }), { purpose: 'List services', script: 'Get-Service' });
  assert.deepEqual(of({ description: 'List services', command: 'Get-Service' }), { purpose: 'List services', script: 'Get-Service' });
  assert.deepEqual(of({ purpose: 'x', code: '```powershell\nGet-Service\n  Get-Date\n```' }, 'run_script'), { purpose: 'x', script: 'Get-Service\n  Get-Date' });
  assert.deepEqual(of({ script: '\n# Stopped services\nGet-Service' }), { purpose: 'Stopped services', script: '\n# Stopped services\nGet-Service' });
  assert.deepEqual(of({ script: '#Requires -Version 5\nGet-Service' }), { purpose: 'Check this PC', script: '#Requires -Version 5\nGet-Service' });
  assert.equal(of({ purpose: 'x' }), 'run_diag_script needs "script".');
});

test('a script inside powershell -Command "…" is taken out: the check sees what runs', WINDOWS, () => {
  const of = (command: string, tool = 'run_command', others: ToolName[] = ['run_diag_script']) => {
    const v = validateCall(tool, { command }, ['run_command', ...others]);
    return v.ok && (v.call.name === 'run_command' ? v.call.args.command : v.call.name === 'run_diag_script' && v.call.args.script);
  };
  for (const [command, script] of [
    ['powershell -Command "Get-Process | Sort-Object CPU"', 'Get-Process | Sort-Object CPU'],
    ['powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-Service | ? { $_.Status -eq \\"Stopped\\" }"', 'Get-Service | ? { $_.Status -eq "Stopped" }'],
    ['PowerShell -c "Get-Item `"C:\\a b`" | % { `$_.Name }"', 'Get-Item "C:\\a b" | % { $_.Name }'],
    ["pwsh -NoLogo 'Get-Item ''C:\\a b'''", "Get-Item 'C:\\a b'"],
  ]) {
    assert.deepEqual([of(command), of(command, 'run_diag_script')], [script, script]);
    assert.equal(of(command, 'run_command', []), command, 'the other modes run what the model wrote');
  }
  // anything around it, or another way in, stays as it is
  for (const command of ['powershell -File x.ps1', 'powershell -EncodedCommand AAAA', 'powershell -Command "Get-Date" | Out-File x.txt', 'powershell -Command "a"; powershell -Command "b"', 'Get-Date']) assert.equal(of(command), command);
});

test('one code block in the language of this PC stands for the call', () => {
  const [lang, other] = IS_WINDOWS ? ['powershell', 'bash'] : ['bash', 'powershell'];
  const block = (script: string, l = lang): string => `\`\`\`${l}\n${script}\n\`\`\``;
  assert.deepEqual(diagScriptIn(`Look:\n\n${block('Get-Date\n  1')}\n\nRun it.`), { visible: 'Look:\n\n\n\nRun it.', script: 'Get-Date\n  1' });
  if (IS_WINDOWS) for (const l of ['PowerShell', 'pwsh', 'ps1']) assert.equal(diagScriptIn(block('Get-Date', l))?.script, 'Get-Date', l);
  assert.equal(diagScriptIn(block('ls', other)), undefined);
  assert.equal(diagScriptIn(`${block('Get-Date')}\n${block('Get-Host')}`), undefined, 'two blocks: which one?');
  assert.equal(diagScriptIn(block('# Remote: srv1\nGet-Date')), undefined, 'for the user to run on srv1');
  assert.equal(diagScriptIn('No script here.'), undefined);
  assert.equal(diagScriptIn(`\`\`\`${lang}\nGet-Date`), undefined, 'cut off');
});

// ---------- the chat's folder ----------

test('a chat folder numbers its scripts, and holds nothing that a link in it leads to', async () => {
  const tmp = await tempDir('folder');
  const chat = new ChatFolder(tmp);
  assert.deepEqual(await readdir(tmp), [], 'created when it is first needed');
  const a = await chat.save('Prüft die Größe: C:', 'Get-Volume # ü');
  const b = await chat.save('', 'x');
  const ext = IS_WINDOWS ? 'ps1' : 'sh';
  assert.equal(path.basename(a.file), `01-prueft-die-groesse-c.${ext}`);
  assert.equal(path.basename(a.output), '01-prueft-die-groesse-c.out.txt');
  assert.equal(path.basename(b.file), `02-script.${ext}`);
  assert.deepEqual([path.dirname(a.file), path.dirname(chat.dir)], [chat.dir, tmp]);
  // Windows PowerShell 5.1 needs the BOM to read umlauts
  assert.equal(await readFile(a.file, 'utf8'), `${IS_WINDOWS ? '\uFEFF' : ''}Get-Volume # ü`);
  if (!IS_WINDOWS) assert.equal((await lstat(chat.dir)).mode & 0o777, 0o700, 'for the user only');

  const outside = path.join(tmp, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(chat.dir, 'link'), 'junction');
  assert.equal(await chat.holds(a.file), true);
  assert.equal(await chat.holds(chat.dir), true);
  assert.equal(await chat.holds(path.join(chat.dir, 'link', 'x.txt')), false);
  assert.equal(await chat.holds(path.join(chat.dir, '..', 'other', 'x.txt')), false);
  // the cache may be deleted while the chat is open
  await rm(chat.dir, { recursive: true });
  assert.equal(await exists((await chat.save('again', 'x')).file), true);
});

test('in the output of a command, only a table wider than the window loses its padding', () => {
  const table = (width: number): string => ['Name', '----', 'a.txt'].map((c, i) => `${['Mode', '----', 'd---'][i]}      ${c.padEnd(width)}`).join('\n');
  assert.equal(squeezeWideTables(`x   \n\n${table(380)}\n\ny   `), 'x   \n\nMode  Name\n----  ----\nd---  a.txt\n\ny   ');
  const wide = ' '.repeat(150);
  // a narrow table, code, a diff, and a heading underlined in Markdown
  for (const same of [table(80), `a = 1;${wide}// b   \n  c   `, `-old${wide}\n+old`, `Title\n-----\ntext${wide}x   `, '']) assert.equal(squeezeWideTables(same), same);
});

test('the padding of a printed table shrinks, and its columns stay lined up', async () => {
  const pad = (...cells: string[]): string => cells.map((c) => c.padEnd(30)).join('');
  const table = [pad('Name', 'State', 'Reason'), pad('----', '-----', '------'), pad('Spooler', 'Stopped', ''), pad('W32Time', '', 'exit code 1077')];
  assert.equal(
    squeeze(`\n${table.join('\n')}\n\n\nNext${' '.repeat(40)}\n`),
    '\nName     State    Reason\n----     -----    ------\nSpooler  Stopped\nW32Time           exit code 1077\n\n\nNext\n',
  );
  // indentation, lists, and gaps that some line fills stay as they are
  for (const same of ['      a:\n        b: 1\n        c: 2', 'Name        : Spooler\nDisplayName : Print Spooler\nState       : Stopped', 'a      b\nabcdefgh\na      b', 'one\n\n\n\ntwo', '']) {
    assert.equal(squeeze(same), same);
  }
  // one endless line doesn't make it slow
  await takesNoTime(() => squeeze(`${'x'.repeat(500_000)}\n${'a b\n'.repeat(50_000)}`), 2000);
  // and very many lines are only a long output
  const lines = '1\n'.repeat(200_000);
  assert.ok(squeeze(lines) === lines);
});

test('AutomCode uses no folder that is a link', async () => {
  const tmp = await tempDir('planted');
  const elsewhere = path.join(tmp, 'elsewhere');
  await mkdir(elsewhere);
  const scripts = path.join(tmp, 'scripts');
  await symlink(elsewhere, scripts, 'junction');
  await assert.rejects(new ChatFolder(scripts).create(), /is a link/);
  await pruneChatFolders(scripts, Date.now());
  assert.deepEqual(await readdir(elsewhere), []);
});

test('chat folders older than a given time are deleted, and nothing else', async () => {
  const tmp = await tempDir('prune');
  const oldest = Date.now() - 7 * 24 * 3600 * 1000;
  const root = path.join(tmp, 'scripts');
  const id = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;
  const make = async (name: string, days: number): Promise<void> => {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '01-x.ps1'), 'x');
    const when = new Date(Date.now() - days * 24 * 3600 * 1000);
    await utimes(dir, when, when);
  };
  const precious = path.join(tmp, 'precious');
  await mkdir(precious);
  await writeFile(path.join(precious, 'keep.txt'), 'x');
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  await make(id(1), 8);
  await symlink(precious, path.join(root, id(1), 'link'), 'junction');
  await utimes(path.join(root, id(1)), old, old);
  await make(id(2), 6);
  await make('notes', 30);
  await symlink(precious, path.join(root, id(3)), 'junction');
  await utimes(precious, old, old);
  await writeFile(path.join(root, id(4)), 'a file');
  await pruneChatFolders(root, oldest);
  assert.deepEqual((await readdir(root)).sort(), [id(2), id(3), id(4), 'notes'].sort());
  assert.deepEqual(await readdir(precious), ['keep.txt'], 'links are not followed');
  await pruneChatFolders(path.join(tmp, 'missing'), oldest);
});
