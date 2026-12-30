import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { ChatSession } from '../src/chat/session';
import type { Approval, Mode, ToolItem } from '../src/shared/protocol';
import { block, chat, mock, offered, replies, rows, RUN, script, sent, tempDir, WINDOWS } from './diag-chat';

/** Scripts in a chat: which ones ask, which ones run, and what the model hears about it. */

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

test('while a card waits for the user, its row no longer says that the check runs', WINDOWS, async () => {
  const seen: unknown[] = [];
  const decide = (card: Approval, s: ChatSession): string => {
    seen.push([card.type, s.items.findLast((i): i is ToolItem => i.kind === 'tool')?.meta]);
    return card.type === 'connect' ? 'deny' : 'reject';
  };
  const { session } = await chat({ root: await tempDir('project'), decide });
  await session.send(script('Get-Date'), 'diag');
  await session.send(script('Get-Date', 'Look at it', 'srv1'), 'diag');
  await session.send('run git log --oneline | Get-Random', 'build');
  assert.deepEqual(seen, [['script', undefined], ['connect', undefined], ['command', undefined]]);
});

test('the row of a script says all that it is for only if the title had to cut it', WINDOWS, async () => {
  const whole = 'Finds the services that start with Windows but do not run at the moment, with the account that each of them uses';
  const { session, cards } = await chat({ decide: RUN });
  await session.send(`${script('Write-Output 1', whole)}\n${script('Write-Output 2', 'Counts them')}`, 'diag');
  assert.deepEqual(cards.map((c) => c.type === 'script' && c.purpose), [whole, 'Counts them']);
  assert.deepEqual(rows(session).map((r) => [r.title, r.purpose]), [[`Script: ${whole.slice(0, 79)}…`, whole], ['Script: Counts them', undefined]]);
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

test('switching Auto on runs the script of an open card if it only reads, and leaves every other card open', WINDOWS, async () => {
  const onCard = (_: unknown, s: { setAuto(auto: boolean): void }): undefined => void setTimeout(() => s.setAuto(true), 0);
  const reads = await chat({ decide: onCard });
  await reads.session.send(script('Get-Service | Select-Object -First 1 | Out-String', 'Finds a service'), 'diag');
  assert.deepEqual([reads.cards.length, rows(reads.session)[0].meta], [1, 'exit 0']);
  assert.match(await readFile((await reads.session.transcriptFile()) ?? '', 'utf8'), /Finds a service · exit 0 · ran in Auto[\s\S]*→ Run \(Auto switched on\)/);

  const changes = await chat({ decide: onCard });
  const turn = changes.session.send(script('Stop-Service Spooler -WhatIf'), 'diag');
  while (!changes.session.auto) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(rows(changes.session)[0].state, 'waiting');
  changes.session.stop();
  await turn;
  assert.deepEqual(await changes.files(), []);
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
    assert.match(row.details ?? '', /^PowerShell can't read line 2 at "….*; ID = 1; ID": .*'ID'.*\n\nGet-Date\n/);
    assert.match(sent(), /Nothing ran: the script has a syntax error\. PowerShell can't read line 2 at .* Correct it and call run_diag_script again\./);
    assert.match(replies(session).at(-1)?.text ?? '', /^Done\./, 'the model goes on');
    assert.deepEqual(await files(), []);
  }
});

test('a pipe that comes as a command goes the way of a script, in the project; the rest is still refused', WINDOWS, async () => {
  const root = await tempDir('project');
  await writeFile(path.join(root, 'notes.txt'), 'one\ntwo\nthree\n');
  const pipe = 'run Get-Content notes.txt | Select-Object -Last 1';
  const { session, cards, files } = await chat({ root, decide: RUN });
  await session.send(pipe, 'diag');
  assert.deepEqual(cards.map((c) => (c.type === 'script' ? [c.script, c.unknown] : c.type)), [['Get-Content notes.txt | Select-Object -Last 1', []]]);
  assert.deepEqual([rows(session)[0].title, rows(session)[0].meta], ['Run Get-Content notes.txt | Select-Object -Last 1', 'exit 0']);
  assert.match(sent(), /Exit code 0\\nthree/);
  assert.equal((await files()).length, 2, 'the script and its output are kept');

  session.setAuto(true);
  await session.send(pipe, 'diag');
  await session.send('run Get-Content notes.txt | Set-Content copy.txt', 'diag');
  assert.equal(cards.length, 1, 'in Auto, what only reads runs, and what writes is refused without a card');
  // small models wrap a pipe in a second PowerShell
  await session.send('run powershell -Command "Get-Content notes.txt | Select-Object -First 1"', 'diag');
  assert.match(sent(), /Exit code 0\\none/);
  await session.send('run powershell -Command "Get-Content notes.txt | Set-Content copy.txt"', 'diag');
  assert.equal(cards.length, 1);
  assert.deepEqual(rows(session).slice(1).map((r) => r.meta), ['exit 0', 'not in Diag', 'exit 0', 'not in Diag']);
  assert.equal(rows(session)[3].title, 'Run Get-Content notes.txt | Select-Object -First 1');
  const transcript = await readFile((await session.transcriptFile()) ?? '', 'utf8');
  assert.match(transcript, /- Run Get-Content notes\.txt \| Select-Object -Last 1 · exit 0 · ran in Auto/);
});

test('a pipe runs where a command would: in the pinned project, and outside the workspace only after a card', WINDOWS, async () => {
  const dir = await tempDir('folders');
  const [blog, shop, other] = ['blog', 'shop', 'other'].map((name) => path.join(dir, name));
  for (const folder of [blog, shop, other]) {
    await mkdir(folder);
    await writeFile(path.join(folder, 'notes.txt'), `from ${path.basename(folder)}\n`);
  }
  const pipe = 'Get-Content notes.txt | Select-Object -First 1';
  const { session, cards, workspace } = await chat({ root: blog, auto: true, decide: RUN });
  const folders = (): (string | undefined)[] => cards.map((c) => (c.type === 'script' ? c.folder : c.type));
  workspace.roots = [blog, shop];
  await session.addPins([shop]);
  await session.send(`run ${pipe}`, 'diag');
  assert.deepEqual([rows(session)[0].title, folders()], [`Run ${pipe} in shop`, []]);
  assert.match(sent(), /Exit code 0\\nfrom shop/);

  await session.addPins([other]);
  await session.send(`runin other ${pipe}`, 'diag');
  assert.deepEqual([rows(session)[1].title, folders()], [`Run ${pipe} in other`, [`${other} (outside the workspace)`]], 'also in Auto');
  assert.match(sent(), /Exit code 0\\nfrom other/);
  // Git isn't asked what a word stands for before the answer on the card. In the workspace it is, and there such a command is refused
  for (const folder of [shop, other]) execFileSync('git', ['init', '-q', folder]);
  const id = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: other, input: 'x', encoding: 'utf8' }).trim();
  await session.send(`runin other git show ${id} | Select-Object -First 1`, 'diag');
  assert.match(sent(), /Exit code 0\\nx/);
  await session.send(`runin shop git show ${id} | Select-Object -First 1`, 'diag');
  assert.match(sent(), /This one isn't allowed/);
  assert.deepEqual(folders(), Array(2).fill(`${other} (outside the workspace)`));
  session.setAuto(false);
  await session.send(`run ${pipe}`, 'diag');
  assert.equal(folders()[2], 'shop', 'the card names the folder');

  const alone = await chat({ decide: RUN });
  await alone.session.send('run Get-ChildItem | Select-Object -First 1', 'diag');
  assert.deepEqual(alone.cards.map((c) => c.type === 'script' && c.folder), ["this chat's temporary folder"]);
});

/** A project with a file next to it. */
async function besideProject(): Promise<{ root: string; file: string }> {
  const dir = await tempDir('beside');
  const root = path.join(dir, 'project');
  const file = path.join(dir, 'outside.txt');
  await mkdir(root);
  await writeFile(file, 'from outside\n');
  return { root, file };
}

test('in Auto nothing reads a file outside the focus without a card. Which files are there, a script finds out on the whole PC', WINDOWS, async () => {
  const { root, file } = await besideProject();
  const { session, cards } = await chat({ root, auto: true, decide: () => 'reject' });
  const outside = (): unknown[] => cards.splice(0).map((c) => c.type === 'script' && c.outside);
  await session.send('run Get-Content ../outside.txt', 'diag');
  await session.send('run Get-ChildItem .. | Select-Object -First 1', 'diag');
  await session.send(script(`Get-Content '${file}'`), 'diag');
  await session.send(script(`Select-String -Path '${file}' -Pattern 'from'`), 'diag');
  assert.deepEqual(outside(), [['../outside.txt'], ['..'], [file], [file]]);
  assert.doesNotMatch(sent(), /from outside/);
  // a chat without a project has no focus that a file could be in
  const alone = await chat({ auto: true, decide: () => 'reject' });
  await alone.session.send(`run Get-Content '${file}' | Select-Object -First 1`, 'diag');
  await alone.session.send(script(`Get-Content '${file}'`), 'diag');
  assert.deepEqual(alone.cards.map((c) => c.type === 'script' && c.outside), [[file], [file]]);

  await session.send(script(`Get-ChildItem '${path.dirname(file)}' | Select-Object Name; Test-Path '${file}'`), 'diag');
  assert.match(sent(), /Exit code 0\\n[^"]*outside\.txt/);
  await writeFile(path.join(root, 'inside.txt'), 'from inside\n');
  await session.send(script(`Get-Content '${path.join(root, 'inside.txt')}'`), 'diag');
  assert.match(sent(), /Exit code 0\\nfrom inside/);
  assert.deepEqual(outside(), [], 'both ran by themselves');
});

test('in Diag, git is refused in a folder whose settings came with the project, and shows no file with secrets', WINDOWS, async () => {
  const root = await tempDir('git');
  const git = (...args: string[]): string => execFileSync('git', ['-C', root, '-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  await mkdir(path.join(root, 'notes', 'objects'), { recursive: true });
  await writeFile(path.join(root, 'notes', 'HEAD'), 'ref: refs/heads/main\n');
  for (const [name, text] of [['.env', 'note: walrus\n'], ['a.txt', 'note: open\n']]) await writeFile(path.join(root, name), text);
  git('init', '-q');
  git('add', '-Af', '.env', 'a.txt');
  git('commit', '-qm', 'first');
  const { session, cards } = await chat({ root, auto: true, decide: RUN });
  await session.send('runin notes git status', 'diag');
  assert.match(sent(), /This one isn't allowed: it runs in a Git repository without \.git, whose settings can name programs to run\./);
  // a single command, and one that goes the way of a script
  for (const c of ['git show', 'git show | Select-Object -First 100']) {
    await session.send(`run ${c}`, 'diag');
    assert.match(sent(), /note: open/, c);
    assert.doesNotMatch(sent(), /walrus/, c);
    assert.match(sent(), /A file that may hold secrets counts as binary here/, c);
  }
  assert.deepEqual([cards.length, rows(session).map((r) => r.meta)], [0, ['not in Diag', 'exit 0', 'exit 0']]);
  // the ID of what is in .env doesn't name it, so both ways are closed. With the ID of a commit they are open
  const id = git('rev-parse', 'HEAD:.env').slice(0, 9);
  await session.send(`run git show ${id}`, 'diag');
  assert.match(sent(), new RegExp(`This one isn't allowed: ${id} can show a file without its name`));
  await session.send(`run git show ${id} | Select-Object -First 100`, 'diag');
  assert.match(sent(), new RegExp(`This one isn't allowed: git show ${id} \\(${id} can show a file without its name, and it may be one with secrets\\)\\. `));
  await session.send(`run git show ${git('rev-parse', 'HEAD').slice(0, 9)} | Select-Object -First 100`, 'diag');
  assert.match(sent(), /note: open/);
  assert.equal(cards.length, 0);
});

test('after a Deny every script asks until the next message, because it could read that folder too', WINDOWS, async () => {
  const { root } = await besideProject();
  const { session, cards } = await chat({ root, auto: true, decide: (card) => (card.type === 'outside' ? 'deny' : 'reject') });
  await session.send(`outside\n${script('Get-Date')}`, 'diag');
  assert.deepEqual(cards.map((c) => c.type), ['outside', 'script']);
  await session.send(script('Get-Date'), 'diag');
  assert.equal(cards.length, 2, 'the next message ends that');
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
  const until = Date.now() + 40_000;
  while (!rows(session)[0]?.details?.includes('── Output ──\nstarted')) {
    assert.ok(Date.now() < until, 'the output shows up while the script runs');
    await new Promise((r) => setTimeout(r, 20));
  }
  const stopped = Date.now();
  session.stop();
  await turn;
  assert.ok(Date.now() - stopped < 20_000, 'and not at the end of its 60 s');
  const [row] = rows(session);
  assert.equal(row.state, 'stopped');
  assert.ok(row.details?.includes('started') && !row.details.includes('\nfinished'));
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
  assert.equal((await files()).filter((f) => f.endsWith('.ps1')).length, 1, 'it was not tried in another way');
});

test('a Diag reply that only announces work gets the nudge', async () => {
  const { session } = await chat({ root: await tempDir('project') });
  await session.send('announce', 'diag');
  assert.deepEqual(rows(session).map((r) => r.tool), ['list_files']);
});
