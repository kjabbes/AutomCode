import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { IS_WINDOWS } from '../src/context/paths';
import { Computer, knownComputer, parseSystem, systemCheck, SystemInfo } from '../src/diag/system';
import { computerIn, connectionProblem, remotingCommand } from '../src/exec/remote';
import { runCommand, runProgram, RunResult } from '../src/exec/run';
import type { Approval } from '../src/shared/protocol';
import { block, chat, checks, replies, results, rows, script, tempDir, WINDOWS } from './diag-chat';

/** Diag on another computer. test/fake/ssh.mjs stands in for ssh, and starts the commands on this PC. */

/** A real sh plays the Linux and the macOS computer; on Windows it is the one of Git. */
const SH = IS_WINDOWS ? `${process.env.ProgramFiles}\\Git\\usr\\bin\\sh.exe` : '/bin/sh';
const UNIX = { skip: !existsSync(SH) };
const running = { cwd: process.cwd(), timeoutMs: 30_000, signal: new AbortController().signal };

/** The computers that test/fake/ssh.mjs plays. */
async function network() {
  const folder = await tempDir('ssh');
  const program = async (system: string, name: string, line: string): Promise<void> => {
    const file = path.join(folder, system, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `#!/bin/sh\n${line}\n`);
    await chmod(file, 0o755);
  };
  await program('linux', 'uname', '[ "$1" = -s ] && echo Linux || echo Linux 6.8.0');
  await program('linux', 'systemctl', 'echo "nginx.service failed"');
  await program('macos', 'uname', '[ "$1" = -s ] && echo Darwin || echo Darwin 24.2.0');
  await program('macos', 'sw_vers', 'echo 15.2');
  await writeFile(path.join(folder, 'sh.txt'), SH);
  await writeFile(path.join(folder, 'denied.txt'), 'me@denied: Permission denied (publickey,password).\r\n');
  await writeFile(path.join(folder, 'newkey.txt'), 'No ED25519 host key is known for newkey and you have requested strict checking.\r\nHost key verification failed.\r\n');
  /** what ssh was started with */
  const calls = async (): Promise<{ options: string[]; target: string; command: string; rest: string[] }[]> =>
    (await readFile(path.join(folder, 'calls.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ssh: [process.execPath, path.resolve('test/fake/ssh.mjs'), folder], calls };
}

/** Connects over SSH, and runs every script. */
const YES = (card: Approval): string => (card.type === 'connect' ? 'ssh' : 'run');

test('models name this PC in many ways; anything else has to be the name of a computer', () => {
  for (const here of [undefined, '', ' ', '.', 'localhost', '127.0.0.1', '::1', 'this PC', 'This computer', 'my-pc', 'local machine', 'local_environment', 'current device', 'none', hostname(), hostname().toUpperCase()]) assert.deepEqual(computerIn(here), {}, String(here));
  for (const there of ['web01', 'web01.example.com', '192.168.1.20', 'admin@web01', 'CORP\\admin@web01', 'web01:2222', 'fe80::1', ' nas ']) assert.deepEqual(computerIn(there), { name: there.trim() }, there);
  // the name goes to a command line: nothing may look like an option, a second command or another address
  for (const bad of ['-oProxyCommand=calc', 'web01; calc', 'web01 & calc', '$(calc)', "web01'", 'web01"', 'a@-b', '-l@web01', 'https://web01', '\\\\web01\\share', 'web01/x', 'the web server', 'web01\ncalc']) {
    const at = computerIn(bad);
    assert.ok('problem' in at && at.problem.includes("isn't the name of a computer"), bad);
  }
});

test('a computer that was reached with a user name is also found without it', () => {
  const system: SystemInfo = { family: 'linux', name: 'x', shell: 'sh' };
  const web: Computer = { there: { name: 'Admin@Web01', via: 'ssh' }, system };
  const known = new Map<string, Computer>([['', { system }], ['admin@web01', web]]);
  assert.deepEqual([knownComputer(known, 'ADMIN@web01'), knownComputer(known, 'web01'), knownComputer(known)?.system], [web, web, system]);
  // as another user it is another connection
  assert.deepEqual([knownComputer(known, 'root@web01'), knownComputer(known, 'eb01')], [undefined, undefined]);
});

test('an sh on a Windows computer does not make it Linux', { skip: UNIX.skip || !IS_WINDOWS }, async () => {
  const res = await runProgram(SH, ['-c', systemCheck(false)], { ...running, env: { ...process.env, PATH: path.dirname(SH), Path: undefined } });
  assert.match(res.output, /^Shell: sh$/m);
  assert.equal(parseSystem(res.output), undefined);
});

test('a Linux computer: a card for the connection, the check, then a script with the commands of that system', UNIX, async () => {
  const { ssh, calls } = await network();
  const { session, cards, files } = await chat({ ssh, auto: true, decide: YES });
  await session.send(`system web01\n${script('systemctl --failed\ncat', 'Looks for failed services', 'web01')}`, 'diag');
  assert.deepEqual(cards, [
    { type: 'connect', computer: 'web01', ways: IS_WINDOWS ? ['ssh', 'winrm'] : ['ssh'] },
    { type: 'script', purpose: 'Looks for failed services', script: 'systemctl --failed\ncat', changing: [], unknown: [], problem: undefined, computer: 'web01' },
  ]);
  const check = checks(session).at(-1);
  assert.equal(check?.title, 'System check: web01');
  assert.match(check?.meta ?? '', IS_WINDOWS ? /^Linux 6\.8\.0 · sh · standard user$/ : / · sh · /);
  assert.ok(check?.path?.endsWith('system-web01.sh'));
  assert.match(results()[0], /^web01 runs .* Found there: systemctl/);
  assert.match(results()[0], /call run_diag_script with computer "web01"\.\n[\s\S]*\n- Services: systemctl --failed --no-pager/);
  // cat reads its input to the end: the rest of the script must not be in there
  assert.equal(results()[1], 'Exit code 0 on web01\nnginx.service failed');
  assert.equal(rows(session)[0].title, 'Script on web01: Looks for failed services');
  assert.ok((await files()).some((f) => f.endsWith('01-looks-for-failed-services.sh')));
  const transcript = await readFile((await session.transcriptFile()) ?? '', 'utf8');
  assert.match(transcript, /Connect to web01 → SSH/);
  assert.match(transcript, /Script on web01 "Looks for failed services" → Run/);

  // no terminal, no agent there, no password, and nothing behind the command
  const [first] = await calls();
  assert.deepEqual([first.target, first.command, first.rest], ['web01', 'sh', []]);
  for (const option of ['-T', '-a', '-x', 'BatchMode=yes', 'ClearAllForwardings=yes']) assert.ok(first.options.includes(option), option);

  session.newChat();
  cards.length = 0;
  await session.send('system web01', 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['connect'], 'a new chat asks again');
});

test('a Mac is a Mac, and a port is no part of its name', UNIX, async () => {
  const { ssh, calls } = await network();
  const { session } = await chat({ ssh, decide: YES });
  await session.send('system mac1:2222', 'diag');
  assert.match(checks(session).at(-1)?.meta ?? '', /^macOS 15\.2 · sh · /);
  assert.equal((await calls())[0].target, 'ssh://mac1:2222');
  assert.match(results()[0], /runs macOS 15\.2\./);
});

test('a script for a computer that was not checked yet waits: the check comes first, and the model writes it again', UNIX, async () => {
  const { ssh, calls } = await network();
  const { session, cards } = await chat({ ssh, decide: YES });
  await session.send(script('Get-Service', 'Lists services', 'web01'), 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['connect']);
  const [row] = rows(session);
  assert.deepEqual([row.title, row.state], ['System check: web01', 'done']);
  assert.match(results()[0], /^Your script didn't run yet, because the system had to be checked first\. web01 runs /);
  await session.send(script('echo again', 'Says something', 'WEB01'), 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['connect', 'script']);
  assert.equal(results().at(-1), 'Exit code 0 on web01\nagain');
  assert.equal((await calls()).length, 2);
});

test('a Windows computer over SSH: PowerShell after sh, checked scripts, and a card for each one in Auto too', WINDOWS, async () => {
  const { ssh, calls } = await network();
  const { session, cards } = await chat({ ssh, auto: true, decide: YES });
  const text = "Write-Host '--- Größe ---'\n[pscustomobject]@{ Name = 'a'; Size = '5 €' }\nGet-Item C:\\does-not-exist-here\ncmd /c 'exit 5'";
  await session.send(['system me@win01', script('Get-Date -Format yyyy', 'Reads the year', 'win01'), script(text, 'Prints a table', 'win01'), script('Stop-Service Spooler -WhatIf', 'Tries to stop it', 'win01')].join('\n'), 'diag');
  assert.deepEqual(cards[0], { type: 'connect', computer: 'me@win01', ways: ['ssh'] }, 'PowerShell remoting takes no other user');
  assert.match(checks(session).at(-1)?.meta ?? '', /^Windows .* · PowerShell \d\.\d · /);
  assert.deepEqual(cards.slice(1).map((c) => (c.type === 'script' ? [c.computer, c.changing] : c.type)), [['me@win01', []], ['me@win01', []], ['me@win01', ['Stop-Service']]]);
  const [, year, table] = results();
  assert.match(year, /^Exit code 0 on me@win01\n20\d\d$/);
  assert.match(table, /^Exit code 5 on me@win01\n--- Größe ---\n\nName Size\n---- ----\na {4}5 €\n[\s\S]*does-not-exist-here/);
  assert.doesNotMatch(table, /CLIXML|_x000D_/);
  assert.deepEqual((await calls()).slice(0, 3).map((c) => c.command), ['sh', 'powershell', 'powershell']);
});

test('a computer that cannot be reached: the reason, what helps, and the way by hand', async () => {
  const { ssh } = await network();
  for (const [name, why] of [
    ['nowhere', /Could not resolve hostname nowhere/],
    ['denied', /Permission denied .* "ssh denied" has to work in a terminal without one/],
    ['newkey', /Host key verification failed\. Connect once in a terminal with "ssh newkey"/],
  ] as [string, RegExp][]) {
    const { session } = await chat({ ssh, decide: YES });
    await session.send(`system ${name}`, 'diag');
    const row = checks(session).at(-1);
    assert.deepEqual([row?.state, row?.meta], ['error', 'not connected'], name);
    assert.match(row?.details ?? '', why);
    assert.match(results()[0], why);
    assert.ok(results()[0].includes(`"# Remote: ${name}"`));
    assert.match(replies(session).at(-1)?.text ?? '', /^Done\./, 'the model goes on');
  }
});

test('without the OK of the user nothing connects, and Stop ends an attempt', async () => {
  const { ssh, calls } = await network();
  const no = await chat({ ssh, auto: true, decide: () => 'deny' });
  await no.session.send(`system web01\n${script('uptime', 'x', 'WEB01')}`, 'diag');
  assert.deepEqual(no.cards.map((c) => c.type), ['connect'], 'the model asks twice, the user is asked once');
  assert.deepEqual(await calls(), []);
  assert.equal(results().length, 2);
  for (const result of results()) assert.match(result, /^The user didn't allow a connection to web01\. To examine this PC, leave computer out\. For web01: .*"# Remote: web01"/i);
  await no.session.send('system web01', 'diag');
  assert.equal(no.cards.length, 2, 'the next message asks again');

  const { session } = await chat({ ssh, decide: YES });
  const turn = session.send('system silent', 'diag');
  const until = Date.now() + 20_000;
  while ((await calls()).length === 0) {
    assert.ok(Date.now() < until, 'it connects');
    await new Promise((r) => setTimeout(r, 20));
  }
  const stopped = Date.now();
  session.stop();
  await turn;
  assert.ok(Date.now() - stopped < 5000);
  assert.equal(checks(session).at(-1)?.state, 'stopped');
});

test('a script in a reply after the check of another computer is for that one, or stays text', { skip: UNIX.skip || !IS_WINDOWS }, async () => {
  const { ssh } = await network();
  const { session, cards } = await chat({ ssh, decide: (c) => (c.type === 'connect' ? (c.computer === 'web02' ? 'deny' : 'ssh') : 'run') });
  const scriptCards = async (text: string): Promise<(string | undefined)[]> => {
    cards.length = 0;
    await session.send(text, 'diag');
    return cards.flatMap((c) => (c.type === 'script' ? [c.computer] : []));
  };
  await session.send('system win01', 'diag');
  assert.deepEqual(await scriptCards(block('Get-Date -Format yyyy')), ['win01']);
  for (const name of ['web01', 'web02']) {
    await session.send(`system ${name}`, 'diag');
    assert.deepEqual(await scriptCards(block('Get-Date -Format MM')), [], name);
    assert.match(replies(session).at(-1)?.text ?? '', /```powershell/, name);
  }
  await session.send('system localhost', 'diag');
  assert.deepEqual(await scriptCards(block('Get-Date -Format dd')), [undefined], 'this PC again');
});

test('PowerShell remoting runs the file there as the signed-in user', WINDOWS, async () => {
  const file = path.join(await tempDir("O'Neil’s"), 'look.ps1');
  await writeFile(file, "\uFEFFWrite-Host 'Größe'\n'5 €'");
  // no second computer here: a function takes the place of the command, says what it got, and runs the file
  const stand = 'function Invoke-Command($ComputerName, $FilePath, [switch]$HideComputerName, $SessionOption) { "$ComputerName, $($SessionOption.OpenTimeout.TotalSeconds) s"; & $FilePath }';
  const res = await runCommand(`${stand}\n${remotingCommand('web01', file)}`, { ...running, shell: 'powershell', readable: true });
  assert.equal(res.output.trim(), 'web01, 20 s\nGröße\n5 €');
});

test('a failed connection is told apart from a script that fails', () => {
  const res = (output: string, exitCode: number): RunResult => ({ output, exitCode, truncated: false, timedOut: false, stopped: false });
  const winrm = { name: 'web01', via: 'winrm' as const };
  const refused = [
    '[web01] Connecting to remote server web01 failed with the following error message : The client cannot connect ',
    'to the destination specified in the request. Verify that the service on the destination is running and is accepting ',
    'requests. Consult the logs and documentation for the WS-Management service running on the destination, most commonly ',
    'IIS or WinRM. If the destination is the WinRM service, run the following command on the destination to analyze it.',
    '    + CategoryInfo          : OpenError: (web01:String) [], PSRemotingTransportException',
    '    + FullyQualifiedErrorId : CannotConnect,PSSessionStateBroken',
  ].join('\n');
  assert.match(connectionProblem(winrm, res(refused, 1)) ?? '', /^\[web01\] Connecting .* and is accepting requests\. PowerShell remoting has to be on there/);
  assert.equal(connectionProblem(winrm, res('Get-Item : Cannot find path', 1)), undefined);
  const ssh = { name: 'web01', via: 'ssh' as const };
  assert.equal(connectionProblem(ssh, res('ssh: connect to host web01 port 22: Connection refused\n', 255)), 'ssh: connect to host web01 port 22: Connection refused.');
  assert.match(connectionProblem(ssh, res('', 255)) ?? '', /no SSH server answers there/);
  assert.equal(connectionProblem(ssh, res('Permission denied', 1)), undefined);
  assert.equal(connectionProblem(ssh, { ...res('', 0), exitCode: null, error: 'There is no ssh program on this PC.' }), 'There is no ssh program on this PC.');
  // a script can print something before the connection breaks, or end with 255 itself
  const secret = 'port: 80\npassword: hunter2hunter2\n';
  assert.equal(connectionProblem(ssh, res(`${secret}client_loop: send disconnect: Connection reset\r\n`, 255)), 'port: 80 password: «masked» client_loop: send disconnect: Connection reset.');
  assert.equal(connectionProblem(ssh, res(`ghp_${'a1b2'.repeat(9)} ${'x'.repeat(385)}`, 255)), `ghp_«masked» ${'x'.repeat(385)}.`, 'where the cut goes through a token');
  assert.match(connectionProblem(winrm, res(secret + refused, 1)) ?? '', /^port: 80 password: «masked» \[web01\] Connecting/);
});
