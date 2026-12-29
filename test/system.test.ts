import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closest, missingCommands, missingNames } from '../src/diag/lookup';
import { commandList, COMMANDS, commandsLike, parseSystem } from '../src/diag/system';
import { chat, checks, replies, results, rows, RUN, script, sent, WINDOWS } from './diag-chat';

/** Diag looks which system it is on before anything else runs, and which commands that system has. */

test('what a check prints says which system it is, whatever else is around it', () => {
  assert.deepEqual(parseSystem('System: Microsoft Windows 11 Pro 10.0.26100\nShell: PowerShell 5.1\nAdministrator: False'), {
    family: 'windows', name: 'Windows 11 Pro 10.0.26100', shell: 'PowerShell 5.1', admin: false,
  });
  assert.deepEqual(parseSystem('Welcome to web01!\nSystem: Ubuntu 24.04.1 LTS\nKernel: Linux 6.8.0\nShell: sh\nAdministrator: True\nCommands: systemctl ip\n'), {
    family: 'linux', name: 'Ubuntu 24.04.1 LTS', shell: 'sh', admin: true, commands: ['systemctl', 'ip'],
  });
  assert.equal(parseSystem('System: macOS 15.2\nKernel: Darwin 24.2.0\nShell: sh\nAdministrator: False\nCommands:')?.family, 'macos');
  assert.equal(parseSystem('System: FreeBSD 14.1\nKernel: FreeBSD 14.1\nShell: sh')?.family, 'unix');
  for (const other of ['', 'System:\nShell: sh', "'sh' is not recognized as an internal or external command", 'System: MINGW64_NT-10.0\nKernel: MINGW64_NT-10.0\nShell: sh']) assert.equal(parseSystem(other), undefined, other);
});

test('the examples for a computer only have commands that were found there', () => {
  const nas = commandList('linux', ['ifconfig', 'docker']);
  assert.match(nas, /^- Disks: df -h$/m);
  assert.match(nas, /^- Containers: docker ps -a; docker logs --tail 50 NAME$/m);
  assert.doesNotMatch(nas, /systemctl|journalctl|lsblk|\bip\b|\bss\b/);
  assert.match(commandList('linux'), /- Services: systemctl --failed --no-pager; /);
  assert.match(commandList('macos'), /launchctl/);
  assert.match(commandList('windows'), /Get-CimInstance Win32_Service/);
});

test('for a broken script, the commands that fit are the ones with the command it used last, if possible with the same argument', () => {
  const like = (script: string, commands = commandList('windows')): string[] => commandsLike(script, commands).split('\n').map((l) => /^- (.*?):/.exec(l)?.[1] ?? l);
  assert.deepEqual(like("Get-Volume | ft; Get-WinEvent -FilterHashtable @{LogName='System'} | Where-Object {$_.Id -in 1001,1002"), ['One service, and its errors', 'Why a service stopped', 'Errors and crashes, each kind once']);
  assert.deepEqual(like('Get-WinEvent -LogName System; Get-Volume | Format-Table @{n='), ['Disks']);
  assert.deepEqual(like('{"purpose": "x", "script": "Get-CimInstance Win32_OperatingSystem | Fo'), ['Memory and the last start']);
  assert.deepEqual(like("$s = Get-CimInstance Win32_Service | Where-Object {$_.Name -in 'a','b'"), ['Stopped services (ExitCode 0 is normal, Windows starts many only when needed)', 'One service, and its errors']);
  assert.deepEqual(like('Get-CimInstance -ClassName Win32_Fan |'), ['Stopped services (ExitCode 0 is normal, Windows starts many only when needed)', 'One service, and its errors', 'Memory and the last start', 'Network'], 'without such an argument, all with the command');
  assert.deepEqual(like('journalctl -u nginx --since "1 hour', commandList('linux')), ['Why a service stopped']);
  assert.deepEqual(like('sudo lsblk -o', commandList('linux')), ['Disks'], 'any part of a line counts');
  assert.deepEqual(like('Get-Printer | Format-List'), [''], 'nothing fits');
  assert.deepEqual(like('Get-Volume', 'My own notes, no list'), ['']);
});

test('of the commands with similar names, the closest come first', () => {
  assert.deepEqual(closest(['Win', 'Service'], ['Get-NetFirewallServiceFilter', 'Get-VMIntegrationService', 'Get-WinEvent', 'Get-Service', 'Get-Service']), ['Get-Service', 'Get-WinEvent', 'Get-VMIntegrationService']);
  assert.deepEqual(closest(['Event', 'Log'], ['Get-Event', 'Get-EventLog', 'Get-AppxLog']), ['Get-EventLog', 'Get-Event', 'Get-AppxLog']);
  assert.deepEqual(closest(['Port'], []), []);
});

test('the lookup finds what exists, and only takes the names of cmdlets', WINDOWS, async () => {
  const missing = await missingCommands(['Get-Service', 'Get-WinService', 'Get-WinService', 'Get-NetIPConfiguration', 'Restart-Servic', 'Get-*', "Get-X'; calc", 'ipconfig'], { shell: 'powershell', signal: new AbortController().signal });
  assert.deepEqual(missing.map((m) => [m.name, m.similar[0]]), [['Get-WinService', 'Get-Service'], ['Restart-Servic', 'Restart-Service']]);
});

const HERE = { shell: 'powershell', signal: new AbortController().signal } as const;

test('the lookup names the properties that the objects of a script do not have, and what they have', WINDOWS, async () => {
  const wrong: [string, string[], string][] = [
    ["Get-Volume | Where-Object { $_.DriveLetter -eq 'C' } | Format-List FreeSpace, FileSystem, TotalCapacity", ['FreeSpace', 'TotalCapacity'], 'SizeRemaining'],
    // calculated columns would show 0
    ["Get-CimInstance Win32_LogicalDisk | Select-Object -First 3 | Format-Table DeviceID, @{n='Free';e={[math]::Round($_.Free/1GB)}}", ['Free'], 'FreeSpace'],
    ["$services = Get-CimInstance Win32_Service -Filter \"StartMode='Auto'\"\nforeach ($s in $services) { \"$($s.Name): $($s.ExitCode) $($s.StartType)\" }", ['StartType'], 'StartMode'],
    ["$os = Get-CimInstance Win32_OperatingSystem\n$os.FreeMemory / 1MB; $os.TotalMemory / 1MB", ['FreeMemory', 'TotalMemory'], 'FreePhysicalMemory'],
    ["Get-Service | ? { $_.State -eq 'Stopped' -and $_.StartType -eq 'Automatic' } | select Name, ExitCode", ['ExitCode', 'State'], 'Status'],
    // the object is that of the command before, not that of the first one, and a filter, a sort and Select-Object -First pass it on
    ["Get-Disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter } | Sort-Object Size | ForEach-Object { \"$($_.DriveLetter): $($_.FreeSpace.ToString('N0'))\" }", ['FreeSpace'], 'SizeRemaining'],
    ['foreach ($v in Get-Partition | Get-Volume | Select-Object -First 3) { $v.FreeSpace }', ['FreeSpace'], 'SizeRemaining'],
    // in a catch it's another object, but not behind it, in front of the cases of a switch and in a pipe inside
    ['Get-Service | ForEach-Object { $s = $_; try { $s.State } catch { $_.Exception.Message }; $_.Startup }', ['Startup', 'State'], 'Status'],
    ["Get-Service | ForEach-Object { switch ($_.State) { 'Running' { Get-Process | ForEach-Object { $_.WorkingSet64 } } } }", ['State'], 'Status'],
    ['Get-Volume | ForEach-Object { $_ | Select-Object DriveLetter, FreeSpace }', ['FreeSpace'], 'SizeRemaining'],
  ];
  const found = await Promise.all(wrong.map(([text]) => missingNames(text, HERE)));
  wrong.forEach(([text, names, known], i) => {
    assert.deepEqual(found[i].map((f) => [...f.names].sort()), [names], text);
    assert.ok(found[i][0].known.includes(known) && found[i][0].known.length <= 40, text);
    assert.ok(!found[i][0].known.includes('CimClass'), 'what helps no script is left out');
  });
});

test('the lookup names the parameters that a command does not have, and what it has', WINDOWS, async () => {
  const text = [
    '$since = Get-Date -Days 1 -Hour 0',
    "Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$since} -MaxEvents 5 -Newest 3 | Sort-Object TimeCreated -Latest",
    // these are right: a short form, names that depend on the path, and a program
    'Get-ChildItem C:\\Windows -File -Dir | sort Length -d; Get-Content C:\\Windows\\win.ini -Raw; ipconfig /all; Get-Process -ea 0',
    // and so are these, where the path is only known when the script runs
    'Get-ChildItem "$env:TEMP" -File -ad; gci "C:\\Windows\\Sys*" -Dir; foreach ($store in \'Cert:\\LocalMachine\\My\') { Get-ChildItem $store -ExpiringInDays 30 }',
  ].join('\n');
  const found = await missingNames(text, HERE);
  assert.deepEqual(found.map((f) => [f.command, f.names]), [['Get-Date', ['Days']], ['Get-WinEvent', ['Newest']], ['Sort-Object', ['Latest']]]);
  assert.equal(found[0].known[0], 'Day', 'the likeliest first');
  for (const common of ['Verbose', 'ErrorAction', 'WhatIf', 'ComputerName', 'Credential']) assert.ok(found.every((f) => !f.known.includes(common)), common);
});

test('the lookup has nothing against a correct script, or one whose objects it does not know', WINDOWS, async () => {
  const right = [
    ...Object.values(COMMANDS.windows),
    "Get-Volume | Where-Object DriveLetter -eq 'C' | Select-Object DriveLetter, @{n='FreeGB';e={[math]::Round($_.SizeRemaining/1GB)}} | Sort-Object FreeGB | Format-Table DriveLetter, FreeGB",
    "$stopped = Get-Service | Where-Object Status -eq 'Stopped'; $stopped.Count; foreach ($s in $stopped) { $s.StartType }; foreach ($s in Get-CimInstance Win32_Service) { $s.State }",
    'Get-Process -IncludeUserName | Group-Object UserName | Sort-Object Count -Descending | Select-Object Count, Name',
    'if ($env:A) { $x = Get-Service } else { $x = Get-CimInstance Win32_Service }; $x.State',
    'Get-ChildItem C:\\Windows | Where-Object { -not $_.PSIsContainer } | Sort-Object Length | Select-Object -Last 3 | Select-Object Name, Length, PSPath',
    '$up = (Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime; "$($up.Days) days, $($up.TotalHours) hours"',
    'Get-HotFix | Select-Object HotFixID, InstalledBy; Get-ScheduledTask | Get-ScheduledTaskInfo | Select-Object TaskName, LastTaskResult; Get-WinEvent -LogName System -MaxEvents 1 | Select-Object RecordId',
    "$h = @{ Free = 1 }; $h.Free; $o = [pscustomobject]@{ Used = 2 }; $o.Used; $PSVersionTable.PSVersion.Major; try { Get-Service Nope } catch { $_.Exception.Message }",
    "Get-CimInstance Win32_PhysicalMemory | Measure-Object Capacity -Sum | Select-Object Sum; Get-CimInstance -Query 'SELECT * FROM Win32_Service' | Select-Object ExitCode",
    // names that a module adds to its objects
    'Get-PnpDevice | Where-Object Problem | Select-Object FriendlyName, InstanceId, Class; Get-Disk | Select-Object DiskNumber; Get-Partition | ForEach-Object { $_.Type }',
    // classes that completion doesn't know: it offers what every CIM object has, what an array has and what a module adds
    'Get-PnpDevice | Get-PnpDeviceProperty | Select-Object KeyName, Data; Get-VpnConnection | Select-Object Name, ServerAddress; Get-NetworkSwitchVlan | Select-Object Name, VLANID',
    // $_ is what the command before gives, not what the first one of the pipe gives
    'Get-Process | Group-Object Name | Where-Object Count -gt 5 | ForEach-Object { $g = $_; $_.Group | ForEach-Object { "$($g.Values) $($_.Id)" } }',
    'Get-ScheduledTask | Where-Object State -eq Ready | Get-ScheduledTaskInfo | Where-Object { $_.LastTaskResult } | Sort-Object LastRunTime | ForEach-Object { $_ | Select-Object LastRunTime }',
    'foreach ($info in Get-ScheduledTask | Get-ScheduledTaskInfo) { $info.LastTaskResult }; Get-ChildItem C:\\Windows -File | Get-FileHash | Where-Object { $_.Hash -like "A*" }',
    "Get-Volume | Select-Object DriveLetter, @{n='FreeGB';e={$_.SizeRemaining/1GB}} | Where-Object { $_.FreeGB -lt 10 }; Get-Process | ForEach-Object { [pscustomobject]@{ MB = $_.WorkingSet64/1MB } } | Where-Object { $_.MB -gt 9 }",
    // $_ in a catch, a trap and a case of a switch
    'Get-Service | ForEach-Object { trap { $_.FullyQualifiedErrorId; continue } try { $_.Name } catch { $e = $_; $e.InvocationInfo; $PSItem.Exception.Message } }',
    'Get-Service | ForEach-Object { switch (Get-Date) { default { $_.DayOfWeek } } }',
  ];
  // three starts of PowerShell instead of one for each
  const thirds = [0, 1, 2].map((n) => right.filter((_, i) => i % 3 === n));
  for (const found of await Promise.all(thirds.map((texts) => missingNames(texts.join('\n'), HERE)))) assert.deepEqual(found, []);
  // From a variable, completion takes any path for one of files. Each has its own start: one of these paths means that nothing is said about files in the whole script
  const elsewhere = [
    "$paths = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Get-ItemProperty $paths | Where-Object { $_.DisplayName } | Select-Object DisplayName, DisplayVersion",
    "foreach ($key in 'Registry::HKEY_CURRENT_USER\\Software') { Get-ChildItem $key | ForEach-Object { $_.Property } }",
    "foreach ($store in 'Cert:\\LocalMachine\\My') { Get-ChildItem $store | Where-Object { $_.NotAfter -lt (Get-Date) } | Select-Object Subject, Thumbprint }",
    'Get-ChildItem $env:USERPROFILE\\Downloads | Get-Item -Stream Zone.Identifier | Select-Object FileName, Stream',
  ];
  for (const found of await Promise.all(elsewhere.map((text) => missingNames(text, HERE)))) assert.deepEqual(found, []);
  assert.deepEqual((await missingNames('$path = "$env:TEMP\\*"; Get-ItemProperty $path | Where-Object { $_.Size }; "Size: \\"; [IO.File]::Exists($path)', HERE)).map((f) => f.names), [['Size']]);
  // in a pipe inside a calculated column, $_ is what that pipe brings, and is looked up there
  const inner = (name: string): string => `$e = Get-WinEvent -LogName System -MaxEvents 5; Get-CimInstance Win32_Service | Format-List Name, @{n='Event';e={$e | ForEach-Object { $_.${name} }}}`;
  assert.deepEqual(await missingNames(inner('TimeCreated'), HERE), []);
  assert.deepEqual((await missingNames(inner('ExitCod'), HERE)).map((f) => f.names), [], 'what an event has is not known, so nothing is said');
  // the variables of the lookup itself are no part of a script
  assert.deepEqual(await missingNames('$acMember = Get-Service Spooler; $acMember.Status; $acText.Status', HERE), []);
});

test('a property that does not exist goes back to the model once, before the card and before Auto runs anything', WINDOWS, async () => {
  const { session, cards, files } = await chat({ decide: RUN });
  const wrong = 'Get-PSDrive | Select-Object Name, FreeSpace';
  await session.send(script(wrong), 'diag');
  const [row] = rows(session);
  assert.deepEqual([cards.length, row.state, row.meta], [0, 'error', 'unknown name']);
  assert.match(row.details ?? '', /^The script reads FreeSpace, which these objects don't have\. They have Free, .*\bUsed\b.*\.\n\nGet-PSDrive \|/);
  assert.match(sent(), /Nothing ran\. The script reads FreeSpace, .* Correct the script and call run_diag_script again\./);
  assert.deepEqual(await files(), []);
  // sent again as it is, it runs: a name can be right after all
  await session.send(script(wrong), 'diag');
  assert.deepEqual([cards.map((c) => c.type), rows(session)[1].meta], [['script'], 'exit 0']);
});

test('a variable that nothing sets goes back too, such as $_Size without its dot', WINDOWS, async () => {
  const { session, cards } = await chat({ auto: true });
  await session.send(script("Get-Process | Select-Object -First 3 Name, @{n='MB';e={[int]($_WorkingSet64/1MB)}}, @{n='Limit';e={$limit}}"), 'diag');
  const [row] = rows(session);
  assert.deepEqual([cards.length, row.state, row.meta], [0, 'error', 'unknown name']);
  assert.match(sent(), /Nothing ran\. \$_WorkingSet64 is empty: a dot is missing in \$_\.WorkingSet64\. The script reads \$limit, but never sets it\. Correct the script/);
});

test('a cmdlet that this PC does not have goes back to the model: no card, and nothing runs', WINDOWS, async () => {
  const { session, cards, files } = await chat({ auto: true, decide: () => 'reject' });
  await session.send(script("Get-WinService | Where-Object { $_.State -eq 'Stopped' } | Format-List Name"), 'diag');
  const [row] = rows(session);
  assert.deepEqual([cards.length, row.state, row.meta], [0, 'error', 'unknown command']);
  assert.match(row.details ?? '', /^This PC has no command Get-WinService\. It has Get-Service, .*\n\nGet-WinService \|/);
  assert.match(sent(), /Nothing ran\. This PC has no command Get-WinService\. It has Get-Service, .* Correct the script and call run_diag_script again\./);
  assert.match(replies(session).at(-1)?.text ?? '', /^Done\./, 'the model goes on');
  assert.deepEqual(await files(), []);
  // a script can bring a command along
  await session.send(script('function Get-Thing { 1 }\nGet-Thing'), 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['script']);
});

test('Diag checks the system of this PC before the first answer, once per chat, and the model knows the result', WINDOWS, async () => {
  const { session, cards } = await chat();
  await session.send('hello', 'ask');
  assert.equal(checks(session).length, 0, 'the other modes run nothing');
  await session.send('Is everything all right?', 'diag');
  const [check] = checks(session);
  assert.deepEqual([check.title, check.state, cards.length], ['System check: this PC', 'done', 0]);
  assert.match(check.meta ?? '', /^Windows .* · PowerShell 5\.1 · (?:standard user|administrator)$/);
  assert.ok(check.path?.endsWith('system-this-pc.ps1'));
  assert.deepEqual(session.items.slice(-3).map((i) => i.kind), ['user', 'tool', 'assistant']);
  assert.match(sent(), /<local_environment>\\nOS: Windows [^|]+ \| Shell: PowerShell 5\.1 \| Rights: [^|]+ \| Tools found: /);

  await session.send('system localhost', 'diag');
  assert.equal(checks(session).length, 2);
  assert.equal(checks(session)[1].path, undefined, 'the answer is known: no second script');
  assert.match(results()[0], /^This PC runs Windows .* written in PowerShell 5\.1\.$/);

  session.newChat();
  await session.send('hello', 'diag');
  assert.equal(checks(session).length, 1);
});

test('Diag goes on when the check of this PC fails', WINDOWS, async () => {
  const { PATH } = process.env;
  process.env.PATH = '';
  try {
    const { session } = await chat({ settings: { shell: 'pwsh' } });
    await session.send('hello', 'diag');
    await session.send('hello again', 'diag');
    assert.deepEqual(checks(session).map((c) => c.state), ['error'], 'tried once');
    assert.match(checks(session)[0].details ?? '', /^Couldn't start pwsh\.exe/);
    assert.match(sent(), /<local_environment>\\nOS: Windows \| Shell: pwsh \| Tools found: /);
    assert.equal(replies(session).at(-1)?.status, 'done');
  } finally {
    process.env.PATH = PATH;
  }
});
