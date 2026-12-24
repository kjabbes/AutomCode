import assert from 'node:assert/strict';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { systemPrompt } from '../src/agent/prompts';
import { diagScriptIn } from '../src/agent/toolText';
import { validateCall } from '../src/agent/validate';
import { ChatSession, SessionSettings, WorkspaceInfo } from '../src/chat/session';
import { IS_WINDOWS } from '../src/context/paths';
import { ChatFolder, pruneChatFolders } from '../src/diag/folder';
import { squeeze, squeezeWideTables } from '../src/diag/output';
import { rateScripts, Rating } from '../src/diag/rate';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { scriptsFolder } from '../src/home';
import { createGuardedFetch } from '../src/net/guard';
import { MASK } from '../src/secrets/filter';
import type { Approval, AssistantItem, Mode, ToolItem } from '../src/ui/protocol';

/** PowerShell scripts only run on Windows, like the other command tests. */
const WINDOWS = { skip: !IS_WINDOWS };
const temps: string[] = [];
let mock: Awaited<ReturnType<typeof startMockServer>>;

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0 });
});
after(async () => {
  await mock.close();
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `automcode-diag-${name}-`));
  temps.push(dir);
  return dir;
}

const exists = (p: string): Promise<boolean> => access(p).then(
  () => true,
  () => false,
);

// ---------- the check: what a script would do ----------

/** Expects one verdict for all scripts. One start of PowerShell parses them all. */
async function expectAll(want: Rating['verdict'], scripts: readonly string[], place = { base: 'C:\\work', realPath: (): string | undefined => undefined }): Promise<Rating[]> {
  const ratings = await rateScripts(scripts, place, { shell: 'powershell', signal: new AbortController().signal });
  scripts.forEach((s, i) => assert.equal(ratings[i].verdict, want, `${s}\n${JSON.stringify(ratings[i])}`));
  return ratings;
}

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
    'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Name, Id, @{ n = "MB"; e = { [math]::Round($_.WorkingSet64 / 1MB) } }',
    '$log = "C:\\Windows\\WindowsUpdate.log"; if (Test-Path $log) { Get-Content $log -Tail 50 | Select-String "err.*" }',
    'Get-NetTCPConnection -State Listen 2>$null | Sort-Object LocalPort | Select-Object LocalPort, OwningProcess',
    'Get-ScheduledTask | Where-Object State -ne Disabled | Get-ScheduledTaskInfo | Where-Object LastTaskResult -ne 0',
    'switch ((Get-Service Spooler).Status) { "Running" { "ok" } default { "not running" } }',
    '"a\\b" -split "\\\\" -replace "\\\\[^\\\\]+$", ""',
    // harmless in spite of their verbs
    'Set-StrictMode -Version Latest; New-TimeSpan -Hours 1; Start-Sleep 0',
  ]);
  for (const r of ratings) assert.deepEqual([r.changing, r.unknown, r.problem], [[], [], undefined]);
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
    '$h = @{}; $h["a"] = 1',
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
    '"srv1" | Get-Service',
    // drives other than disks
    'Get-ChildItem Env:',
    '$env:PATH',
    '"$env:PATH"',
    'Get-ChildItem Cert:\\LocalMachine\\My',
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
  // a link or a short name leads to the file with the secrets
  await expectAll('unknown', ['Get-Content C:\\work\\notes.txt'], { base: 'C:\\work', realPath: () => 'C:\\work\\.env' });
  await expectAll('readonly', ['Get-Content C:\\work\\notes.txt']);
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
  assert.match(ratings[0].problem ?? '', /PowerShell can't read line 1: \S/);
  assert.deepEqual(ratings.map((r) => Boolean(r.broken)), [true, false, false, false, false], 'only a syntax error means that it cannot run');
  assert.match(ratings[1].problem ?? '', /doesn't show \(U\+202E\)/);
  assert.match(ratings[2].problem ?? '', /"using"/);
  assert.deepEqual(ratings[3].unknown, ['#Requires']);
  assert.match(ratings[4].problem ?? '', /"configuration"/);
  await expectAll('readonly', ['# Query the services using CIM\nGet-CimInstance Win32_Service']);
});

test('the examples in the prompt run in Auto without a card', WINDOWS, async () => {
  const examples = systemPrompt({ mode: 'diag', format: 'native', tools: [] }).match(/Get-\w+ .*? \| Format-List [\w, ]+/g) ?? [];
  assert.equal(examples.length, 2);
  await expectAll('readonly', examples);
});

test('no answer from the parser means unknown', async () => {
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

test('the padding of a printed table shrinks, and its columns stay lined up', () => {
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
  const started = Date.now();
  squeeze(`${'x'.repeat(500_000)}\n${'a b\n'.repeat(50_000)}`);
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
});

test('AutomCode uses no folder that is a link', async () => {
  const tmp = await tempDir('planted');
  const elsewhere = path.join(tmp, 'elsewhere');
  await mkdir(elsewhere);
  const scripts = path.join(tmp, 'scripts');
  await symlink(elsewhere, scripts, 'junction');
  await assert.rejects(new ChatFolder(scripts).create(), /is a link/);
  await pruneChatFolders(scripts);
  assert.deepEqual(await readdir(elsewhere), []);
});

test('chat folders older than a week are deleted, and nothing else', async () => {
  const tmp = await tempDir('prune');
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
  await pruneChatFolders(root);
  assert.deepEqual((await readdir(root)).sort(), [id(2), id(3), id(4), 'notes'].sort());
  assert.deepEqual(await readdir(precious), ['keep.txt'], 'links are not followed');
  await pruneChatFolders(path.join(tmp, 'missing'));
});

// ---------- in a chat ----------

interface ChatOptions {
  root?: string;
  trusted?: boolean;
  auto?: boolean;
  settings?: Partial<SessionSettings>;
  /** AutomCode's own folder; a new one when missing */
  home?: string;
  /** answers the cards; undefined leaves one open */
  decide?(card: Approval, session: ChatSession): string | undefined;
}

async function chat(o: ChatOptions = {}) {
  const settings: SessionSettings = {
    servers: [], serverUrl: mock.url, apiStyle: 'auto', model: '', models: {}, contextWindow: 8192, temperature: 0.2, timeoutSec: 30, allowedHosts: [],
    autoScope: 'editsAndSafeCommands', safeCommands: DEFAULT_SAFE_COMMANDS, deniedCommands: DEFAULT_DENIED_COMMANDS, shell: 'powershell', maxIterations: 25,
    transcriptsFolder: '', skillsFolder: '', summaryModel: '', hiddenModels: [], ...o.settings,
  };
  const workspace: WorkspaceInfo = { roots: o.root ? [o.root] : [], trusted: o.trusted ?? true, excludes: [], newFileEol: '\n' };
  const cards: Approval[] = [];
  const home = o.home ?? (await tempDir('chat'));
  const scripts = scriptsFolder(home);
  const session = new ChatSession({
    net: createGuardedFetch(() => [new URL(mock.url).host]),
    settings: () => settings,
    apiKeys: async () => ({}),
    log: () => undefined,
    workspace: () => workspace,
    home,
  });
  session.attach((e) => {
    if (e.type !== 'itemUpdate' || e.item.kind !== 'tool' || e.item.state !== 'waiting' || !e.item.approval) return;
    const { id, approval } = e.item;
    cards.push(approval);
    const choice = o.decide?.(approval, session);
    if (choice) setTimeout(() => session.decide(id, choice), 0);
  });
  await session.findServer();
  session.setAuto(o.auto ?? false);
  /** the files of this chat's folder, by name */
  const files = async (): Promise<string[]> => {
    const dirs = await readdir(scripts).catch(() => []);
    return (await Promise.all(dirs.map(async (d) => (await readdir(path.join(scripts, d))).map((f) => path.join(scripts, d, f))))).flat();
  };
  return { session, cards, settings, workspace, scripts, files };
}

const RUN = (): string => 'run';
const rows = (s: ChatSession): ToolItem[] => s.items.filter((i): i is ToolItem => i.kind === 'tool');
const replies = (s: ChatSession): AssistantItem[] => s.items.filter((i): i is AssistantItem => i.kind === 'assistant');
const script = (text: string, purpose = 'Look at this PC'): string => `script ${JSON.stringify({ purpose, script: text })}`;
const block = (text: string): string => `block ${JSON.stringify({ script: text })}`;
/** Everything the model was sent in the latest request. */
const sent = (): string => JSON.stringify(mock.stats.bodies.at(-1));
const offered = (): string[] => ((mock.stats.bodies.at(-1)?.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);

test('with no folder open, Diag examines this PC: card, run, answer from the output', WINDOWS, async () => {
  const text = '$n = 40 + 2\nWrite-Output "answer: $n"';
  for (const model of ['mock-coder:7b', 'mock-notools:1b']) {
    const { session, cards, files } = await chat({ decide: RUN, settings: { model } });
    assert.equal(session.toolsNote('ask')?.startsWith('No folder is open'), true, 'the other modes keep their rule');
    await session.send(script(text, 'Works out the answer'), 'diag');
    assert.deepEqual(cards, [{ type: 'script', purpose: 'Works out the answer', script: text, changing: [], unknown: [], problem: undefined }], model);
    const [row] = rows(session);
    assert.equal(row.title, 'Script: Works out the answer');
    assert.equal(row.state, 'done');
    assert.equal(row.meta, 'exit 0');
    assert.ok(row.details?.startsWith(text) && row.details.includes('answer: 42'), 'the row shows the script and the output');
    assert.match(sent(), /Exit code 0\\nanswer: 42/, model);
    assert.match(replies(session).at(-1)?.text ?? '', /^Done\./, model);
    assert.deepEqual((await files()).map((f) => path.basename(f)).sort(), ['01-works-out-the-answer.out.txt', '01-works-out-the-answer.ps1'], model);
  }
});

test('a script in a code block is offered like a call, and leaves the bubble', WINDOWS, async () => {
  const { session, cards } = await chat({ decide: RUN });
  await session.send(block('Write-Output "from the block"'), 'diag');
  assert.equal(cards[0]?.type === 'script' && cards[0].script, 'Write-Output "from the block"');
  assert.match(sent(), /from the block/);
  assert.equal(replies(session)[0].text, 'This script looks into it:\n\n\n\nRun it and paste the output here.');
  assert.match(replies(session).at(-1)?.text ?? '', /^Done\./);

  // the same script again stays text: it already ran in this chat
  await session.send(block('Write-Output  "from the block"'), 'diag');
  assert.equal(cards.length, 1);
  assert.match(replies(session).at(-1)?.text ?? '', /```powershell/);
  session.newChat();
  await session.send(block('Write-Output "from the block"'), 'diag');
  assert.equal(cards.length, 2, 'a new chat knows nothing of it');
});

test('a block for a remote system, a block with a fix, and a block outside Diag stay text', WINDOWS, async () => {
  for (const [text, mode] of [['# Remote: srv1\nGet-Service', 'diag'], ['Start-Service Spooler', 'diag'], ['Start-Service <name>', 'diag'], ['Get-Date', 'ask'], ['Get-Date', 'build']] as [string, Mode][]) {
    const { session, cards } = await chat({ root: await tempDir('project'), decide: RUN });
    await session.send(block(text), mode);
    assert.deepEqual([cards.length, rows(session).length], [0, 0], text);
    assert.match(replies(session)[0].text, /```powershell/, text);
  }
});

test('Auto runs a script that only reads without a card, and the transcript says so', WINDOWS, async () => {
  const { session, cards } = await chat({ auto: true });
  await session.send(script("Get-Service | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 1 | Out-String", 'Finds a running service'), 'diag');
  assert.equal(cards.length, 0);
  const [row] = rows(session);
  assert.equal(row.meta, 'exit 0');
  assert.match(row.details ?? '', /^Get-Service \| Where-Object/);
  assert.ok(row.path?.endsWith('01-finds-a-running-service.ps1'));
  const transcript = await readFile((await session.transcriptFile()) ?? '', 'utf8');
  assert.match(transcript, /- Script: Finds a running service · exit 0 · ran in Auto/);
});

test('Auto asks for a script that changes something, and for one it does not know', WINDOWS, async () => {
  const { session, cards, files } = await chat({ auto: true, decide: () => 'reject' });
  await session.send(script('Stop-Service Spooler -WhatIf'), 'diag');
  await session.send(script('(Get-Service Spooler).Stop()'), 'diag');
  await session.send(script('using namespace System.IO\nGet-Date'), 'diag');
  assert.deepEqual(
    cards.map((c) => (c.type === 'script' ? [c.changing, c.unknown, Boolean(c.problem)] : c.type)),
    [[['Stop-Service'], [], false], [[], ['(Get-Service Spooler).Stop()'], false], [[], [], true]],
  );
  assert.deepEqual(await files(), [], 'a rejected script leaves no file');
});

test('a script with a syntax error goes back to the model: no card, and nothing runs', WINDOWS, async () => {
  for (const auto of [false, true]) {
    const { session, cards, files } = await chat({ auto, decide: RUN });
    await session.send(script("Get-Date\nGet-WinEvent -FilterHashtable @{ LogName = 'System'; ID = 1; ID = 2 }"), 'diag');
    const [row] = rows(session);
    assert.deepEqual([cards.length, row.state, row.meta], [0, 'error', 'syntax error']);
    assert.match(row.details ?? '', /^PowerShell can't read line 2: .*'ID'.*\n\nGet-Date\n/);
    assert.match(sent(), /Nothing ran: the script has a syntax error\. PowerShell can't read line 2: .* Correct it and call run_diag_script again\./);
    assert.match(replies(session).at(-1)?.text ?? '', /^Done\./, 'the model goes on');
    assert.deepEqual(await files(), []);
  }
});

test('with auto.scope "edits" every script asks', WINDOWS, async () => {
  const { session, cards } = await chat({ auto: true, settings: { autoScope: 'edits' }, decide: RUN });
  await session.send(script('Get-Date'), 'diag');
  assert.equal(cards.length, 1);
  const transcript = await readFile((await session.transcriptFile()) ?? '', 'utf8');
  assert.doesNotMatch(transcript, /ran in Auto/);
  assert.match(transcript, /Script "Look at this PC" → Run/);
});

test('Reject ends the turn: nothing ran, no file, and the script stays readable', WINDOWS, async () => {
  const { session, files } = await chat({ decide: () => 'reject' });
  const before = mock.stats.bodies.length;
  await session.send(script('Get-Date'), 'diag');
  assert.equal(mock.stats.bodies.length, before + 1, 'the model is not asked again');
  const [row] = rows(session);
  assert.equal(row.state, 'rejected');
  assert.equal(row.details, 'Get-Date');
  assert.deepEqual(await files(), []);
});

test('Stop ends a running script', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  const turn = session.send(script('Write-Output "started"\nStart-Sleep 60\nWrite-Output "finished"'), 'diag');
  const until = Date.now() + 10_000;
  while (!rows(session)[0]?.details?.includes('── Output ──\nstarted')) {
    assert.ok(Date.now() < until, 'the output shows up while the script runs');
    await new Promise((r) => setTimeout(r, 20));
  }
  const stopped = Date.now();
  session.stop();
  await turn;
  assert.ok(Date.now() - stopped < 5000);
  const [row] = rows(session);
  assert.equal(row.state, 'stopped');
  assert.ok(row.details?.includes('started') && !row.details.includes('\nfinished'));
});

test('umlauts survive in script and output, in a folder with a space and an apostrophe', WINDOWS, async () => {
  const home = path.join(await tempDir('names'), "Jörg O'Neil’s files", '.automcode');
  const { session, files } = await chat({ home, decide: RUN });
  await session.send(script("Write-Output 'Größe: 5 €, 名前'"), 'diag');
  assert.match(sent(), /Exit code 0\\nGröße: 5 €, 名前/);
  const output = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  assert.equal(await readFile(output, 'utf8'), 'Größe: 5 €, 名前');
});

test('a small table at the end of a script is printed too', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  // PowerShell holds the first rows back to measure the columns: a script that ends at once would lose them
  await session.send(script("[pscustomobject]@{ Colour = 'blue'; Size = 42 }"), 'diag');
  assert.match(sent(), /Exit code 0\\n\\nColour Size\\n-+ -+\\nblue\s+42/);
  await session.send(script("[pscustomobject]@{ Colour = 'red'; Size = 43 }\ncmd /c 'exit 5'"), 'diag');
  assert.match(sent(), /Exit code 5\\n\\nColour Size\\n-+ -+\\nred\s+43/);
});

test('a script that finds nothing tells the model what else it can mean', WINDOWS, async () => {
  const { session } = await chat({ auto: true });
  // no error: PowerShell takes a property that doesn't exist for an empty one
  await session.send(script("Get-PSDrive | Where-Object { $_.NoSuchProperty -eq 'Fixed' }"), 'diag');
  assert.match(sent(), /Exit code 0\\n\(no output: nothing matched, or the script filters by a property that doesn't exist\./);
  assert.match(rows(session)[0].details ?? '', /──\n\(no output\)$/, 'the user reads it without the hint');
  await expectAll('readonly', ['Get-PSDrive | Select-Object -First 1 | Format-List *']);
});

test('each heading comes right before its table', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  const table = (name: string): string => `Write-Host '--- ${name} ---'\n[pscustomobject]@{ Name = 'row of ${name}'; Size = 1 }`;
  await session.send(script(`${table('One')}\n${table('Two')}\nWrite-Host 'End'`), 'diag');
  assert.match(sent(), /--- One ---\\n(?:(?!--- Two).)*row of One(?:(?!--- Two).)*\\n--- Two ---\\n(?:(?!End).)*row of Two(?:(?!End).)*\\nEnd/);
});

test('a wide table reaches the model with all its columns, and without its padding', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  // in a window of 120 characters, PowerShell cuts the text or leaves out the last column
  await session.send(script("1..2 | ForEach-Object { [pscustomobject]@{ Name = 'n' + $_; Text = 'x' * 150; Last = 'end' } } | Format-Table"), 'diag');
  assert.match(sent(), new RegExp(String.raw`n1 {3}x{150} end\\nn2 {3}x{150} end`));
});

test('secrets are masked in the result, in the row and in the file, but not in the card', WINDOWS, async () => {
  const secret = 'correct-horse-battery-staple-42';
  const { session, cards, files } = await chat({ decide: RUN });
  await session.send(script(`Write-Output "API_KEY=${secret.slice(0, 12)}$('${secret.slice(12)}')"`), 'diag');
  const output = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  assert.equal(await readFile(output, 'utf8'), `API_KEY=${MASK}`);
  const [row] = rows(session);
  assert.equal(row.masked, 1);
  assert.ok(row.details?.endsWith(`API_KEY=${MASK}`));
  assert.ok(!sent().includes(secret));
  assert.ok(cards[0]?.type === 'script' && cards[0].script.includes(secret.slice(0, 12)), 'the user approves what runs');
});

test('a script that nobody approved gets only the variables of Windows itself', WINDOWS, async () => {
  process.env.AUTOMCODE_TEST_VALUE = 'only-for-the-parent';
  try {
    // no drive and no type: a process as JSON lists the environment variables too
    const look = 'Get-Process -Id $PID | ConvertTo-Json -Depth 4 -WarningAction SilentlyContinue | Out-String | Select-String "only-for-the-parent", "SYSTEMROOT" -AllMatches | ForEach-Object { $_.Matches.Value }';
    const auto = await chat({ auto: true });
    await auto.session.send(script(look), 'diag');
    assert.equal(auto.cards.length, 0);
    assert.match(rows(auto.session)[0].details ?? '', /──\nSYSTEMROOT/i);
    assert.doesNotMatch((rows(auto.session)[0].details ?? '').split('──\n').at(-1) ?? '', /only-for-the-parent/);
    // an approved script sees what the user's own programs see
    const asked = await chat({ decide: RUN });
    await asked.session.send(script('$env:AUTOMCODE_TEST_VALUE'), 'diag');
    assert.match(rows(asked.session)[0].details ?? '', /──\nonly-for-the-parent$/);
  } finally {
    delete process.env.AUTOMCODE_TEST_VALUE;
  }
});

test('a long output is cut at a line, and the model reads on in the file without a card', WINDOWS, async () => {
  const root = await tempDir('project');
  const { session, cards, files } = await chat({ root, auto: true });
  await session.send([script('1..3000 | ForEach-Object { "line $_ of the output" }', 'Counts'), 'read 01-counts.out.txt', 'searchfile 01-counts.out.txt line 2999 '].join('\n'), 'diag');
  assert.deepEqual(cards, []);
  const results = mock.stats.bodies.at(-1)?.messages.filter((m: { role: string }) => m.role === 'tool').map((m: { content: string }) => m.content) as string[];
  const [, last, total, next] = /\n\[Not complete: only lines 1-(\d+) of (\d+) are shown\. .*read_file with path "01-counts\.out\.txt" and offset (\d+)/.exec(results[0]) ?? [];
  assert.equal(total, '3000');
  assert.equal(Number(next), Number(last) + 1);
  assert.ok(results[0].includes(`\nline ${last} of the output\n[Not complete`), 'cut at the end of a line');
  assert.ok(results[0].length <= 8192, 'the session has nothing left to cut');
  assert.match(results[1], /^01-counts\.out\.txt \(lines 1-\d+ of 3000\)/);
  assert.match(results[2], /line 2999 of the output/);
  assert.equal(rows(session)[1].path, (await files()).find((f) => f.endsWith('.out.txt')), 'the row opens the real file');
});

test("the read tools reach only this chat's folder, and no other mode does", WINDOWS, async () => {
  const root = await tempDir('project');
  const { session, cards, files, scripts } = await chat({ root, decide: (c) => (c.type === 'script' ? 'run' : 'deny') });
  await session.send(script('Get-Date'), 'diag');
  const mine = (await files()).find((f) => f.endsWith('.out.txt')) ?? '';
  const other = path.join(scripts, '00000009-0000-4000-8000-000000000000');
  await mkdir(other);
  await writeFile(path.join(other, 'x.txt'), 'of another chat');
  cards.length = 0;
  await session.send(`read ${mine}\nlist ${path.dirname(mine)}\nread ${path.join(other, 'x.txt')}`, 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['outside'], 'only the folder of another chat asks');
  assert.equal(rows(session).at(-1)?.state, 'rejected');
  cards.length = 0;
  await session.send(`read ${mine}`, 'ask');
  assert.deepEqual(cards.map((c) => c.type), ['outside']);
});

test('an untrusted workspace turns every tool off, in Diag too, and Build never gets the scripts', async () => {
  const root = await tempDir('project');
  for (const roots of [root, undefined]) {
    const { session, cards, files } = await chat({ root: roots, trusted: false, auto: true });
    assert.match(session.toolsNote('diag') ?? '', /isn't trusted/);
    await session.send(script('Get-Date'), 'diag');
    await session.send(block('Get-Date'), 'diag');
    assert.deepEqual([rows(session).length, cards.length, offered().length], [0, 0, 0]);
    assert.deepEqual(await files(), []);
  }
  const { session } = await chat({ root });
  await session.send(script('Get-Date'), 'build');
  assert.ok(offered().includes('run_command') && !offered().includes('run_diag_script'));
  assert.equal(rows(session).length, 0);
});

test('a policy that allows only signed scripts is reported, not worked around', WINDOWS, async () => {
  const { session, files } = await chat({ decide: RUN });
  // what PowerShell prints then; the policy itself can't be set for a test
  await session.send(script('"File $PSCommandPath cannot be loaded. It is not digitally signed. See about_Execution_Policies."; exit 1'), 'diag');
  const [row] = rows(session);
  assert.equal(row.state, 'error');
  assert.equal(row.meta, 'blocked by a policy');
  assert.match(row.details ?? '', /^Windows didn't run the script: a policy on this PC allows only signed scripts\./);
  assert.match(sent(), /doesn't work around it\. Tell the user/);
  assert.equal((await files()).length, 1, 'it was not tried in another way');
});

test('a script that fails gives its exit code and its errors as text', WINDOWS, async () => {
  const { session } = await chat({ decide: RUN });
  await session.send(script('Get-Item C:\\does-not-exist-here\nWrite-Output "after"\nexit 3'), 'diag');
  const details = rows(session)[0].details ?? '';
  assert.equal(rows(session)[0].meta, 'exit 3');
  assert.match(details, /does-not-exist-here[\s\S]*after$/);
  assert.doesNotMatch(details, /CLIXML|_x000D_/);
});

test('a Diag reply that only announces work gets the nudge', async () => {
  const { session } = await chat({ root: await tempDir('project') });
  await session.send('announce', 'diag');
  assert.deepEqual(rows(session).map((r) => r.tool), ['list_files']);
});
