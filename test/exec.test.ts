import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { behindWildcard, isInside, realPathOrUndefined } from '../src/context/paths';
import { classifyCommand, classifyDiagCommand, DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS, isGitView, tokenize, Verdict } from '../src/exec/policy';
import { rateScript } from '../src/diag/rate';
import { DIAG_SYSTEM_COMMANDS, readOnlyForms } from '../src/exec/reads';
import type { ValidCall } from '../src/agent/validate';
import { plainText, psQuoted, runCommand, runOwnPowerShell, runProgram, systemVariable, systemVariables } from '../src/exec/run';
import { MASK, maskSecrets } from '../src/secrets/filter';
import type { Approval } from '../src/shared/protocol';
import { executeTool, toolTitle } from '../src/tools/execute';
import { HostHooks, ToolEnv } from '../src/tools/env';
import { toolEnvFor } from './tool-env';

const base = path.resolve('/work/project');
const policy = { safe: DEFAULT_SAFE_COMMANDS, denied: DEFAULT_DENIED_COMMANDS };
/** By the rules for PowerShell, on every system. Those for sh are in reads.test.ts. */
const verdict = (command: string) => classifyCommand(command, policy, { base, inside: (p) => isInside(p, base), windows: true });
const diag = (command: string) => classifyDiagCommand(command, { base, inside: (p) => isInside(p, base), windows: true });

test('Diag runs only read-only commands from its own list', () => {
  for (const c of ['git status', 'git diff', 'git log --oneline -5', 'Get-Content src/app.ts', 'Select-String -Path src -Pattern TODO', 'node --version']) {
    assert.equal(diag(c).safe, true, c);
  }
  // build and test commands run the project's own code and write files, so Diag leaves them out, and so does Auto's default.
  // npm --version does too: a project's .npmrc can name the npm that answers
  for (const c of ['npm test', 'npm --version', 'npm run build', 'dotnet build', 'npx tsc --noEmit', 'Remove-Item x', 'git reset --hard']) {
    assert.equal(diag(c).safe, false, c);
  }
});

test("Diag also reads the system, and Auto's default list for Build doesn't grow with it", () => {
  for (const c of DIAG_SYSTEM_COMMANDS) {
    assert.equal(diag(c).safe, true, c);
    assert.equal(verdict(c).safe, false, `${c} asks in Build`);
  }
  assert.equal(diag('Get-WinEvent -LogName System -MaxEvents 20').safe, true);
  // without an end, with a file for its log, and on a volume that can be on another computer
  for (const c of ['Get-Counter -Continuous', 'Get-WindowsOptionalFeature -Online -LogPath x', 'Get-AppxPackage -Volume x']) assert.equal(diag(c).safe, false, c);
  // a script can ask for a class that does more than read, so this one goes through the check of scripts
  assert.equal(diag('Get-CimInstance Win32_OperatingSystem').safe, false);
});

test('Diag refuses to query another computer or to sign in as someone else, however the parameter is written', () => {
  for (const c of [
    'Get-Service -ComputerName srv1',
    'Get-Service -Comp srv1',
    'Get-Service -c srv1',
    'Get-Service -CN srv1',
    'Get-Service -ComputerName:srv1',
    'Get-WinEvent -LogName System -Credential admin',
    'Get-WinEvent -LogName System -cred:admin',
    'Get-NetAdapter -CimSession srv1',
    'Get-NetAdapter -CimS srv1',
    'Get-NetAdapter -Session srv1',
    'Get-NetAdapter -s srv1',
  ]) {
    assert.equal(diag(c).safe, false, c);
    assert.match(diag(c).reason, /another computer|as someone else/, c);
  }
  assert.equal(diag('Get-HotFix \u2013ComputerName srv1').safe, false, 'PowerShell takes a long dash for a hyphen');
  assert.equal(diag('Get-Service -DisplayName Spooler').safe, true, 'other parameters stay');
});

test('Diag refuses a command that writes a file, leaves the focus, chains or reaches a provider', () => {
  assert.match(diag('git diff --output=changes.patch').reason, /writes a file/);
  assert.equal(diag('Get-Content ../outside.txt').safe, false);
  assert.equal(diag('git status; rm x').safe, false);
  assert.equal(diag('Get-ChildItem Env:').safe, false);
  assert.equal(diag('ssh box Get-Process').safe, false);
});

test('a wildcard may match a secret file by name, so it always asks, in Auto and in Diag', () => {
  for (const c of ['type .en*', 'Get-Content .\\id_r*', 'Get-Content .\\*env*', 'Select-String -Path src/*.ts -Pattern TODO']) {
    assert.equal(verdict(c).safe, false, c);
    assert.match(verdict(c).reason, /wildcard/, c);
    assert.equal(diag(c).safe, false, c);
  }
});

test('tokenize keeps quoted parts together', () => {
  assert.deepEqual(tokenize('git log --format="%h %s" -n 3'), ['git', 'log', '--format=%h %s', '-n', '3']);
  assert.deepEqual(tokenize("echo 'a b' c"), ['echo', 'a b', 'c']);
  assert.deepEqual(tokenize('a "" b"c d"e'), ['a', '', 'bc de']);
});

test('read-only commands are safe in Auto', () => {
  for (const c of ['git status', 'git diff src/app.ts', 'git log -n 5', 'node --version', 'Get-ChildItem src', 'dir .\\src', 'GIT STATUS']) {
    assert.equal(verdict(c).safe, true, `${c}: ${verdict(c).reason}`);
  }
});

test('build and test commands ask in Auto unless the user lists them', () => {
  // they run the project's own scripts and code with the full environment, so the default list leaves them out
  for (const c of ['npm test', 'npm test -- --watch=false', 'npm --version', 'npm run build', 'npm run lint', 'dotnet test', 'dotnet build', 'npx tsc --noEmit']) {
    assert.equal(verdict(c).safe, false, c);
  }
  const listed = { safe: [...DEFAULT_SAFE_COMMANDS, 'npm test'], denied: DEFAULT_DENIED_COMMANDS };
  const checks = { base, inside: (p: string) => isInside(p, base) };
  assert.equal(classifyCommand('npm test -- --watch=false', listed, checks).safe, true, 'listed, so it runs');
  assert.equal(classifyCommand('npm run build', listed, checks).safe, false, 'only what is listed runs');
});

test('parentheses and commas cannot hide a denied word inside one token', () => {
  for (const c of ['dir (rm -r -fo src)', 'dir (Remove-Item notes.txt)', 'dir (curl https://example.com)', 'git status, rm x']) {
    const v = verdict(c);
    assert.equal(v.safe, false, c);
    assert.match(v.reason, /chain, redirect or expand/, c);
  }
});

test('--output writes a file, so every command asks for it, Auto included', () => {
  assert.match(verdict('git log --output=log.txt').reason, /writes a file/);
  assert.match(verdict('git show --output log.txt').reason, /writes a file/);
  assert.equal(verdict('git diff --output=changes.patch').safe, false);
});

test('denied commands always ask, wherever they appear', () => {
  const cases: [string, RegExp][] = [
    ['git push', /"git push" always asks/],
    ['git push --force origin main', /"git push"/],
    ['git branch -D feature', /"git branch -D"/],
    ['git branch -d feature', /"git branch -d"/],
    ['npm install left-pad', /"npm install"/],
    ['npx some-tool', /"npx"/],
    ['npx tsc --noEmit --watch', /"npx" always asks/],
    ['Remove-Item -Recurse src', /"Remove-Item"/],
    ['curl https://example.com', /"curl"/],
    ['dotnet test Invoke-Expression', /"Invoke-Expression"/],
  ];
  for (const [c, reason] of cases) assert.match(verdict(c).reason, reason, c);
  // an allowed entry that extends a denied one wins, once the user lists it
  const listed = { safe: [...DEFAULT_SAFE_COMMANDS, 'npx tsc --noEmit'], denied: DEFAULT_DENIED_COMMANDS };
  assert.equal(classifyCommand('npx tsc --noEmit --watch', listed, { base, inside: (p) => isInside(p, base) }).safe, true);
});

test('options cannot hide a denied command, also when the user lists the whole program', () => {
  const listed = { safe: [...DEFAULT_SAFE_COMMANDS, 'git', 'npm', 'git push --dry-run'], denied: DEFAULT_DENIED_COMMANDS };
  const check = (c: string) => classifyCommand(c, listed, { base, inside: (p) => isInside(p, base) });
  for (const [c, reason] of [
    ['git -C . push', /"git push" always asks/],
    ['git --no-pager push', /"git push"/],
    ['git -C src checkout -q -- app.ts', /"git checkout --"/],
    ['git branch -q -D feature', /"git branch -D"/],
    ['npm --prefix . install left-pad', /"npm install"/],
    ['git -c core.sshCommand=calc fetch', /git -c can name a program to run/],
    ['git --exec-path=tools status', /can name a program/],
    ['git.exe push', /"git push" always asks/],
    ['NPM.CMD --prefix . install left-pad', /"npm install" always asks/],
  ] as [string, RegExp][]) {
    assert.match(check(c).reason, reason, c);
  }
  assert.match(check(`git ${'-q '.repeat(1900)}push`).reason, /"git push"/, 'however many options there are');
  // the word somewhere else is no such command, -c after git's command is an option of that command, and an entry of the user's own still counts
  for (const c of ['git log --grep push', 'git -C src log', 'git --no-pager log', 'git log -c', 'npm run install-hooks', 'git push --dry-run']) {
    assert.equal(check(c).safe, true, `${c}: ${check(c).reason}`);
  }
});

test('an entry of the denied commands counts for the short names of a PowerShell command too', () => {
  const list = { safe: DEFAULT_SAFE_COMMANDS, denied: ['Get-Content', 'Get-ChildItem -Recurse'] };
  const check = (c: string, windows = true) => classifyCommand(c, list, { base, inside: (p) => isInside(p, base), windows });
  for (const c of ['Get-Content a.ts', 'type a.ts', 'TYPE a.ts']) assert.match(check(c).reason, /"Get-Content" always asks/, c);
  for (const c of ['ls -Recurse', 'dir -File -Recurse src', 'Get-ChildItem -Recurse']) assert.match(check(c).reason, /"Get-ChildItem -Recurse" always asks/, c);
  for (const c of ['ls src', 'dir']) assert.equal(check(c).safe, true, c);
  assert.equal(check('ls -Recurse', false).safe, true, 'in sh, ls is a program of its own');
});

test('chaining, redirection and expansion always ask', () => {
  for (const c of ['npm test; git push', 'npm test && git push', 'npm test || echo x', 'npm test | Out-File x', 'npm run build > out.txt', 'npm test < in.txt', 'git log $(whoami)', 'git status `whoami`', 'git status @(1,2)', 'git status ${env:PATH}', 'npm test\ngit push']) {
    const v = verdict(c);
    assert.equal(v.safe, false, c);
    assert.match(v.reason, /chain, redirect or expand/, c);
  }
});

test('paths outside the focus, URLs, the home folder and secret files ask', { skip: process.platform !== 'win32' && 'Windows paths' }, () => {
  assert.match(verdict('Get-Content ..\\..\\other\\file.txt').reason, /outside the focus/);
  assert.match(verdict('git diff ../x.patch').reason, /outside the focus/);
  assert.match(verdict('git show https://example.com/x').reason, /URL/);
  assert.match(verdict('Get-Content ~/notes.txt').reason, /home folder/);
  assert.match(verdict('Get-Content .env').reason, /may contain secrets/);
  assert.match(verdict('Get-Content src\\tls.key').reason, /may contain secrets/);
  assert.match(verdict('Write-Output hi').reason, /isn't on the list/);
  assert.match(verdict('   ').reason, /empty/);
});

test('an argument is judged by the file it names on disk: a short name or a link can hide a secret file or lead out', () => {
  // what realPath would say: CREDEN~1.JSO is credentials.json, notes.txt a link out of the focus, docs a folder inside
  const disk: Record<string, string> = {
    [path.join(base, 'CREDEN~1.JSO')]: path.join(base, 'credentials.json'),
    [path.join(base, 'notes.txt')]: path.resolve('/elsewhere/secret.txt'),
    [path.join(base, 'docs')]: path.join(base, 'docs'),
    [path.join(base, 'package.json')]: path.join(base, 'package.json'),
  };
  const onDisk = (command: string) => classifyCommand(command, policy, { base, inside: (p) => isInside(p, base), realPath: (p) => disk[p], windows: true });
  assert.match(onDisk('type CREDEN~1.JSO').reason, /CREDEN~1\.JSO is credentials\.json, which may contain secrets/);
  assert.match(onDisk('Get-Content notes.txt').reason, /notes\.txt leads to .*secret\.txt, outside the focus/);
  for (const c of ['Get-Content package.json', 'dir docs', 'git log HEAD~1', 'git status']) assert.equal(onDisk(c).safe, true, `${c}: ${onDisk(c).reason}`);
  assert.equal(classifyDiagCommand('type CREDEN~1.JSO', { base, inside: (p) => isInside(p, base), realPath: (p) => disk[p] }).safe, false, 'Diag too');
});

test('outside Windows, a .. behind a link goes up from where the link leads', () => {
  const here = base.replaceAll('\\', '/');
  // docs leads to /elsewhere/docs
  const realPath = (p: string): string => path.resolve(p.replace(`${here}/docs/..`, '/elsewhere'));
  const check = (c: string, windows: boolean): Verdict => classifyCommand(c, policy, { base: here, inside: (p) => isInside(p, base), realPath, windows });
  for (const name of ['docs/../notes.txt', `${here}/docs/../notes.txt`]) {
    assert.match(check(`type ${name}`, false).reason, /notes\.txt leads to .*elsewhere.notes\.txt, outside the focus/, name);
    assert.equal(check(`type ${name}`, true).safe, true, name);
  }
});

test('a bare file name outside a narrower focus asks, even when it is not a link', () => {
  // the focus is src/, so README.md at the project root is outside it
  const src = path.join(base, 'src');
  const disk: Record<string, string> = { [path.join(base, 'README.md')]: path.join(base, 'README.md') };
  const narrow = { base, inside: (p: string) => isInside(p, src), realPath: (p: string) => disk[p] };
  assert.match(classifyCommand('type README.md', policy, narrow).reason, /README\.md is outside the focus/);
  assert.equal(classifyCommand('dir', policy, narrow).safe, true);
});

test('curly quotes and dashes are refused: PowerShell reads them as quotes and parameters, which the checks above do not see', () => {
  const smart = [
    'git diff “--output=..\\outside\\notes.txt”',
    'type “.env”',
    'type ‘..\\outside\\key.pem’',
    'type “..\\outside\\key.pem”',
    'type –Path:..\\outside\\notes.txt',
    'type —LiteralPath:..\\outside\\notes.txt',
    'type “\\\\127.0.0.1\\review-probe\\x.txt”',
    'type “Env:\\REVIEW_OUTSIDE”',
  ];
  for (const c of smart) {
    assert.equal(verdict(c).safe, false, c);
    assert.match(verdict(c).reason, /plain ASCII/, c);
  }
  assert.equal(diag('type “notes.txt”').safe, false, 'Diag too');
  // in front and at the end too, where it looks like nothing. For sh, git\u00a0 is another program
  for (const c of ['git status\u00a0', '\u3000dir']) assert.match(verdict(c).reason, /plain ASCII/, c);
});

test('a character that does not show is named first: the card would look different from what runs', () => {
  for (const c of ['npm test \u202e hctap', 'npm\u200b test', 'echo a; echo \u2066b', 'dir \x07', 'dir\ufeff']) {
    assert.equal(verdict(c).safe, false, c);
    assert.match(verdict(c).reason, /doesn't show \(U\+(202E|200B|2066|0007|FEFF)\), so it can look different from what runs/, c);
  }
  assert.doesNotMatch(verdict('type Übersicht.md').reason, /doesn't show/);
});

test('a version check takes no other argument, so node --version cannot run a script', () => {
  assert.equal(verdict('node --version').safe, true);
  assert.match(verdict('node --version --run test').reason, /"node --version" is on the list of safe commands, but not with "--run"/);
  const own = { safe: ['node --version'], denied: [] };
  assert.match(classifyCommand('node --version --run test', own, { base, inside: () => true }).reason, /takes no other argument/, 'also in a list of the user');
});

test('git -O reads an order file, and --help starts another program, so both ask', () => {
  for (const c of ['git diff -O..\\outside\\order.txt', 'git diff -wO../outside/order.txt', 'git log -p -sO order.txt']) assert.match(verdict(c).reason, /order file/, c);
  for (const c of ['git log --help', 'git status --help', 'git --help status']) assert.match(verdict(c).reason, /--help opens the manual in another program/, c);
});

test("git's own options in front of a command do not hide what it is", () => {
  const all = { safe: ['git'], denied: DEFAULT_DENIED_COMMANDS };
  const check = (c: string) => classifyCommand(c, all, { base, inside: (p) => isInside(p, base) });
  for (const c of ['git --git-dir=notes status', 'git --git-dir notes status', 'git -C src --exec-path=tools log', 'git --config-env=core.pager=X log']) assert.match(check(c).reason, /can name a program to run/, c);
  for (const c of ['git --no-pager show -a', 'git -C src diff -a', 'git --no-pager --work-tree src log --text', 'GIT DIFF -a']) assert.match(check(c).reason, /may hold secrets/, c);
  for (const c of ['git --no-pager diff', 'git -C src log -p', 'git --no-optional-locks --work-tree src status']) assert.deepEqual([check(c).safe, isGitView(c, { base, inside: () => true })], [true, true], c);
  // some models write it in front of everything, and it is the same command
  for (const c of ['git --no-pager diff', 'git -P log -3 --oneline', 'git --no-pager branch -a']) assert.equal(verdict(c).safe, true, c);
  assert.match(verdict('git --no-pager branch new').reason, /"git branch" is on the list of safe commands, but not with "new"/);
  for (const c of ['git --paginate log', 'git -p log', 'git -C src log']) assert.match(verdict(c).reason, /isn't on the list of safe commands/, c);
  // several commands in one, and one that does more than show, run as they are: their hooks have to run
  for (const c of ['git commit -m diff', 'git -C src add .', 'git status ; git commit -m x', 'git status && git commit -m x', 'git diff | Out-String', 'git diff -a', 'git branch --list', 'gitk diff', 'npm test diff']) assert.equal(isGitView(c, { base, inside: () => true }), false, c);
});

test('options of git that show files with secrets again, or make a listing change branches, ask', () => {
  // without a repository, Git takes the first letters of --binary for it
  for (const c of ['git diff --text', 'git diff -a', 'git log -p -a', 'git show -wa HEAD', 'git log -aU1 -p', 'git diff --binary', 'git diff --no-index --bi old new', 'git show --submodule=diff']) {
    assert.match(verdict(c).reason, /^Needs your OK: -\S+ also shows what is in files that may hold secrets\.$/, c);
    assert.equal(diag(c).safe, false, c);
  }
  for (const c of ['git log -L:main:src/app.ts', 'git log -L "1,2:a.ts"', 'git log -qL5:a.ts']) assert.match(verdict(c).reason, /-L also shows what a file held under an old name, such as \.env/, c);
  // two values in one line with marks around them, or another sign in front of each line
  for (const c of ['git diff --word-diff', 'git log -p --word-diff=porcelain', 'git show --word-d', 'git diff --word-diff=color --word-diff-regex=.', 'git diff --line-prefix=x', 'git log -p --output-indicator-new=x', 'git stash show -p --word-diff=plain']) assert.match(verdict(c).reason, /^Needs your OK: --(?:word|line|output)-\S+ changes how a line looks, and a secret in it could show\.$/, c);
  for (const c of ['git branch --list --no-list -D x', 'git branch --list --no-l --delete --force x']) assert.match(verdict(c).reason, /lets git branch change branches|always asks/, c);
  assert.match(verdict('git branch --list --no-list --delete --force x').reason, /--no-list lets git branch change branches/);
  // the same letter in another place, or in another command
  for (const c of ['git status -uall', 'git branch --list -a', 'git log --all', 'git log -Sabc', 'git log -Gabc', 'git log -L1,2:a.ts', 'git log --author=ann', 'git diff --stat --name-only', 'git show -w']) {
    const v = verdict(c);
    assert.doesNotMatch(v.reason, /may hold secrets|change branches/, `${c}: ${v.reason}`);
  }
  for (const c of ['git status -uall', 'git branch --list -a', 'git log --all', 'git log -Sabc', 'git log --author=ann', 'git show -w', 'git log --bisect', 'git diff --word-diff=color', 'git show --color-words', 'git diff --word-diff=none', 'git log -p --graph']) assert.equal(verdict(c).safe, true, c);
});

test('the stop-parsing token and splatting ask, in Auto and in Diag: PowerShell expands what follows them', () => {
  // after --% PowerShell expands %USERPROFILE%, and @PWD (also after quotes) splats a variable: the checks would see other names
  const cases = [
    'git diff --no-index --% %USERPROFILE%\\Documents\\x.txt README.md',
    // the token counts by its text, however it is written
    'git diff --no-index "--%" %USERPROFILE%\\Documents\\x.txt README.md',
    'git diff --no-index --"%" %USERPROFILE%\\Documents\\x.txt README.md',
    "git diff --no-index -'-%' %USERPROFILE%\\Documents\\x.txt README.md",
    'type --"%" %USERPROFILE%\\Documents\\x.txt',
    'type @PROFILE',
    'Get-Content @PWD',
    'Get-Content ""@PWD',
    "dir ''@HOME",
    'git show @',
  ];
  for (const c of cases) {
    assert.equal(verdict(c).safe, false, c);
    assert.match(verdict(c).reason, /chain, redirect or expand/, c);
    assert.equal(diag(c).safe, false, c);
  }
  // an @ inside a word is plain text, and so is --% as a part of one
  for (const c of ['git log --author=ann@example.com', 'git log --format=--%h']) assert.equal(verdict(c).safe, true, c);
});

test('outside Windows a backslash asks: /bin/sh reads it as an escape, so .e\\nv runs as .env', () => {
  const sh = (command: string) => classifyCommand(command, policy, { base, inside: (p) => isInside(p, base), windows: false });
  // sh runs .e\nv as .env and ..\/..\/x as ../../x, names the checks would not see
  for (const c of ['git diff --no-index .e\\nv README.md', 'ls ..\\/..\\/x', 'git show HEAD:.e\\nv']) {
    assert.equal(sh(c).safe, false, c);
    assert.match(sh(c).reason, /contains "\\", which sh reads in its own way/, c);
    assert.equal(classifyDiagCommand(c, { base, inside: (p) => isInside(p, base), windows: false }).safe, false, c);
  }
  assert.equal(sh('git diff src/app.ts').safe, true);
  // PowerShell reads a backslash as a path separator
  assert.equal(classifyCommand('dir .\\src', policy, { base, inside: (p) => isInside(p, base), windows: true }).safe, true);
});

test("git's rev:path names a file after the colon, so HEAD~0:.env asks, in Auto and in Diag", () => {
  for (const c of ['git show HEAD~0:.env', 'git show :.env', 'git show v1.0:.npmrc', 'git show HEAD^:.aws/config']) {
    assert.match(verdict(c).reason, /may contain secrets/, c);
    assert.equal(diag(c).safe, false, c);
  }
  assert.equal(verdict('git show HEAD~1:src/app.ts').safe, true);
});

test('what Git shows may have a colon behind a word: it is no PowerShell drive there', () => {
  for (const c of [
    'git log --pretty=format:"%h %s" -5', "git log --pretty=format:'%h %ad %an: %s' --date=short", 'git log --date=format:%Y-%m-%d', 'git log --oneline --grep=feat:',
    'git show HEAD:src/app.ts', 'git show --format=format:%b HEAD', 'git diff HEAD:src/app.ts main:src/app.ts',
  ]) {
    assert.equal(verdict(c).safe, true, c);
    assert.equal(diag(c).safe, true, c);
  }
  // the name behind the colon still counts, with a folder, as an option's value and in capitals
  for (const c of ['git show HEAD:.env', 'git show HEAD:./.env', 'git show HEAD:sub/.ENV', 'git show main:id_rsa', 'git show HEAD:credentials.json', 'git show HEAD:.aws/config', 'git diff id_rsa:x src/app.ts']) {
    assert.match(verdict(c).reason, /may contain secrets/, c);
    assert.equal(diag(c).safe, false, c);
  }
  // what a shell or a .cmd file can read as its own still asks, and so does a provider
  for (const c of ['git log --pretty=format:%h|%s', 'git log --pretty=format:%h(%an)', 'git show FileSystem::C:/x.txt', 'git show HEAD:https://example.com/x']) {
    assert.equal(verdict(c).safe, false, c);
    assert.equal(diag(c).safe, false, c);
  }
  // a command that can reach another computer isn't one that shows, also when a user lists it
  const own = { safe: ['git fetch', 'git rev-parse', 'type'], denied: [] };
  for (const c of ['git fetch host:repo', 'type env:API_KEY']) assert.match(classifyCommand(c, own, { base, inside: (p) => isInside(p, base), windows: true }).reason, /PowerShell drive/, c);
});

test('a range names a file on each side, and Git tidies a path that begins with ./: both count as the files they name', () => {
  const asks = [
    'git show HEAD:.pgpass..HEAD:README.md --no-walk', 'git show HEAD~0:.netrc...HEAD~0:README.md --no-walk', 'git show HEAD:README.md..HEAD:.env', 'git show HEAD:.pgpass..HEAD --no-walk',
    'git show HEAD:./.kube/./config', 'git show HEAD:./.kube//config', 'git show HEAD~0:./.kube/x/../config', 'git show :./.aws/./config', 'git show :0:./.kube/./config',
  ];
  for (const c of asks) {
    assert.match(verdict(c).reason, /may contain secrets/, c);
    assert.equal(diag(c).safe, false, c);
  }
  const inside = { base: path.join(base, '.kube'), inside: (p: string) => isInside(p, base) };
  for (const c of ['git show HEAD:./config', 'git show :0:./config']) assert.match(classifyCommand(c, policy, inside).reason, /may contain secrets/, `${c}: the folder it runs in counts`);
  // looking at each name in it takes seconds when there are thousands
  for (const part of ['a:', 'a)']) {
    assert.match(verdict(`git show "HEAD${part.repeat(101)}.env"`).reason, /has a word with more than 100 ":" or "\)" in it/);
    assert.match(verdict(`git show "HEAD${part.repeat(100)}.env"`).reason, /may contain secrets/);
  }
  for (const c of ['git log HEAD~3..HEAD', 'git diff main...feature/x', 'git show HEAD:./src/config', 'git show HEAD:.env.example', 'git show HEAD:../project/src/app.ts']) {
    assert.equal(verdict(c).safe, true, `${c}: ${verdict(c).reason}`);
  }
});

test('a command whose words PowerShell or a program can read in another way asks, and is refused in Diag', () => {
  const place = { base, inside: (p: string) => isInside(p, base), windows: true };
  const own = { safe: [...DEFAULT_SAFE_COMMANDS, 'npm test'], denied: DEFAULT_DENIED_COMMANDS };
  const asks: [command: string, why: RegExp][] = [
    // PowerShell ends these words earlier, so .env is a file of its own, and a program gets another option
    ['Get-Content -Path.env', /quotes or a dot/],
    ['type -Path..\\notes.txt', /quotes or a dot/],
    ['Select-String -Pattern:-S.env', /quotes or a dot/],
    ['Select-String "a".env', /quotes or a dot/],
    ["git log '-1'--no-index", /quotes or a dot/],
    ['git log ."--no-index"', /quotes or a dot/],
    ['git log "a b"" --no-index ""c"', /quotes or a dot/],
    ['git log ""', /quotes or a dot/],
    // Windows hands these over as one line, and the program ends them somewhere else
    ["git log '--grep=a b\" --no-index \"c'", /git can get other words/],
    ["git log '--grep=a b\\' 'c --no-index d'", /git can get other words/],
    ['npm test %USERPROFILE%', /"%", which Windows reads in its own way when npm is a batch file/],
    ['npm test ..^/..^/x', /"\^", which Windows reads in its own way/],
  ];
  for (const [c, why] of asks) {
    assert.match(classifyCommand(c, own, place).reason, why, c);
    assert.equal(classifyDiagCommand(c, place).safe, false, c);
  }
  // what models usually write runs, and PowerShell's own commands get a quote in a word as it is
  for (const c of [
    'git log --pretty=format:"%h %s" -5', "git log '--pretty=format:%h %an: %s'", 'git show HEAD:"src/my file.ts"', 'git log --grep "it\'s"', 'git log -S"a.b" -5', 'git diff -M90%',
    "Select-String -Pattern '\"version\"' -Path package.json", 'Select-String "^import" src/app.ts', 'dir "my folder\\"', 'Get-Content -Path:"my file.ts"', 'npm test',
  ]) assert.equal(classifyCommand(c, own, place).safe, true, `${c}: ${classifyCommand(c, own, place).reason}`);
  // /bin/sh hands the words over as they are
  for (const c of ["git log '-1'--no-index", "git log '--grep=a b\" --no-index \"c'", 'git log -S.env', 'npm test 100%']) assert.equal(classifyCommand(c, own, { ...place, windows: false }).safe, true, c);
  // after an OK, Git still hides what is in files with secrets
  assert.equal(isGitView("git log -p '--grep=a b\" c'", place), true);
  // in these lists, one word stands for a command of PowerShell. A program would need its words checked
  for (const c of Object.keys(readOnlyForms(true, true))) assert.match(c, / |^(?:dir|ls|type|[A-Z][a-z]+-\w+)$/);
});

test('for Git, a sign such as | in quotes is text, so the formats that models write run in Auto and in Diag', () => {
  const place = { base, inside: (p: string) => isInside(p, base) };
  const both = (c: string, windows: boolean): Verdict[] => [classifyCommand(c, policy, { ...place, windows }), classifyDiagCommand(c, { ...place, windows })];
  for (const windows of [true, false]) {
    for (const c of [
      'git log -10 --pretty=format:"%h | %an | %s"', 'git log -1 --pretty=format:"%an <%ae>"', 'git log --pretty=format:"- %s (%h)"', 'git log --pretty=format:"%H,%an,%ad,%s" --date=iso',
      "git log --pretty=format:'%h|%an|%ad|%s' --date=short --shortstat", 'git log --all --graph --pretty=format:"%C(yellow)%h%C(reset) %C(bold blue)%d%C(reset) %s"',
      'git log -1 --format="%ad" --date=format:"%d.%m.%Y, %H:%M"', 'git log "--format=%h & %an; %s" -3', "git log --format='%<(20)%an %s'", "git branch --list --format='%(refname:short) %(objectname:short)'",
      // a [ or * in a format is no wildcard, and what looks like an address or a path leads nowhere
      'git log --pretty=format:"* %s [%h]" -20', 'git log -3 --pretty=format:"%h [%an] %s" --name-only', 'git show --format="https://example.com/%h ~ ../%s" --stat', "git branch --list --format='%(if)%(HEAD)%(then)* %(end)%(refname)'",
      'git log --date=format:"[%H:%M]" -5', 'git log --format="%h [%an]" -- src/app.ts',
      // what Git looks for, and a path that it leaves out
      'git log --oneline --grep="feat(ui)" --grep="fix" --all', 'git log --oneline -S "listen(port)" --all', 'git log --author="Ann <ann@example.com>"', 'git diff HEAD~2 HEAD -- . ":(exclude)README.md"',
    ]) for (const v of both(c, windows)) assert.equal(v.safe, true, `${c}: ${v.reason}`);

    for (const [c, why] of [
      // outside the quotes they are signs of the shell, whatever stands in the quotes
      ['git log --format="%h | %s" | Out-File x.txt', /contains "\|"/], ['git log --format="%h"; git push', /contains ";"/], ['git log --format="%h" > x.txt', /contains ">"/], ['git log --grep="a"&calc', /contains "&"/],
      ["git log --grep=\"it's\" | findstr 'x'", /contains "\|"/], ["git log --grep='say \"x' | calc '\"'", /contains "\|"/], ['git log --format="%h | %an', /contains "\|"/],
      // in double quotes, these two still put something in. In single ones they ask as well
      ['git log --format="%h | $(calc)"', /contains "\$"/], ['git log --format="%h | `calc`"', /contains "`"/], ["git log --grep=\"it's $HOME\" --grep='x'", /contains "\$"/],
      ['git log --grep="a | b\ngit push"', /contains a line break/],
      // another program can be a batch file, and what a command of PowerShell makes of its text isn't looked at
      ['npm test "a|b"', /contains "\|"/], ['Select-String "a|b" src/app.ts', /contains "\|"/], ['gitk "a|b"', /contains "\|"/],
      // only a format is no path, and only where Git prints with one
      ['git log -- "src/*.ts"', /wildcard/], ['git log --grep="[a]"', /wildcard/], ['git diff "--format=[a]"', /wildcard/], ['git log --stat "--output=a|b"', /writes a file/],
      // behind --, a word like a format is no option: Git takes it for a file
      ['git log -p -- --format=x/../.env', /may contain secrets/], ['git show HEAD -- a.ts --date=../../x.ts', /outside the focus/], ['git log --format="[%h]" -- "--pretty=[a]"', /wildcard/],
      ['git log -p -- ":(top).env"', /may contain secrets/], ['git log -p -- ":(top,icase)sub/.ENV"', /may contain secrets/], ['git show "HEAD:a (1)/.env"', /may contain secrets/],
    ] as [string, RegExp][]) for (const v of both(c, windows)) assert.match(v.reason, windows ? why : new RegExp(`${why.source}|contains "."|more than one command`), c);
    // PowerShell makes a list of the first one, and on Windows some builds of Git take the others apart themselves
    for (const [c, sign] of [['git log --format=%h,%an', ','], ['git log "{--output=x,--stat}"', '{'], ['git log "@list.txt"', '@']]) for (const v of both(c, windows)) {
      assert.deepEqual([v.safe, v.reason.includes(`contains "${sign}"`)], [!windows, windows], c);
    }
  }
  // after an OK, Git hides what is in files with secrets here too
  for (const c of ['git log -p --format="%h | %an"', 'git diff -- . ":(exclude)a.ts"']) assert.equal(isGitView(c, place), true, c);
  assert.equal(isGitView('git log -p --format="%h | %an" | Out-String', place), false);
  // the folder behind -C is no format, even if it looks like one
  assert.equal(isGitView('git -C --format=../../outside log -p --format="[%h]"', place), false);
});

test('git asks where it could show a file without its name, or with only a part of it', () => {
  const reason = (c: string): string => (assert.equal(diag(c).safe, verdict(c).safe, c), verdict(c).reason);
  // these take names that the command doesn't show, or a word such as --format=… for one
  const names = ['git show --end-of-options --format=x-1-g1a2b3c4:.env', 'git log -5 --end-of-options main', 'git show --stdin', 'git log -p --stdin', 'git show --default -x-1-g1a2b3c4'];
  const many = ['--all', '--alternate-refs', '--glob=tags', '--glob tags', '--indexed-objects', '--reflog', '--remotes', '--tags', '--tags=v1'].flatMap((o) => [`git show ${o}`, `git diff --stat ${o}`]);
  for (const c of [...names, ...many]) assert.match(reason(c), /--[a-z-]+(?:=\w+)? can show a file without its name, and it may be one with secrets/, c);
  // log shows only commits with them
  for (const c of ['git log --all --oneline', 'git log --tags -p', 'git log --branches --remotes', 'git show --stat --no-walk HEAD', 'git diff --stat', 'git log --glob=tags']) assert.equal(reason(c), 'Safe: on the list of commands Auto may run by itself.', c);

  // for a diff of main:.kube, .kube/config is only config, and for one of server\.kube it has a name that no list knows. So such a folder asks there, however it is written
  const place = {
    base, windows: true, inside: (p: string) => isInside(p, base),
    realPath: (p: string) => (/^(?:linked|KUBE~1|\.kube)$/.test(path.basename(p)) ? path.join(base, '.kube') : /config$|README|CONFIG~1/.test(p) ? path.join(base, 'config') : undefined),
  };
  const asks = [
    'git diff HEAD~1:.kube HEAD:.kube', 'git diff HEAD~1:server/.docker/ HEAD:server/.docker/', 'git diff main:.aws..dev:.aws', 'git diff main:./src/../.kube dev:src', 'git diff "HEAD:my app/.kube" HEAD:src',
    'git diff --no-index server\\.kube empty', 'git diff --no-index server/.kube README.md/.', 'git diff --no-index server/.kube/. empty', 'git diff --no-index linked empty', 'git diff --no-index KUBE~1 empty', 'git diff -- .docker', 'git diff .docker/nginx/..',
  ];
  for (const c of asks) assert.match(classifyCommand(c, policy, place).reason, /\.(?:kube|docker|aws)\S* may contain secrets|(?:linked|KUBE~1) may contain secrets/, c);
  const there = { ...place, base: path.join(base, '.kube') };
  for (const c of ['git diff --no-index . ../empty', 'git diff HEAD~1:./ HEAD:./']) assert.match(classifyCommand(c, policy, there).reason, /may contain secrets/, c);
  // of a folder and a file, it compares the file with the one that has this name in the folder: .kube/cache/..\config
  for (const c of ['git diff --no-index .kube/cache ..\\project\\config', 'git diff --no-index .kube/cache README.md/x/..', 'git diff --no-index web CONFIG~1']) assert.match(classifyCommand(c, policy, place).reason, /git diff can take another file/, c);
  // the other commands know the whole names, and show only the names of what is in a folder
  for (const c of [
    'git diff HEAD~1:src HEAD:src', 'git diff main:.docker/Dockerfile dev:.docker/Dockerfile', 'git diff HEAD~1 config', 'git diff ../project/config', 'git log -p -- server/.kube/', 'git status .docker/', 'git show HEAD --stat -- .aws/', 'git show HEAD:.kube', 'dir linked', 'type ..\\project\\config',
  ]) assert.equal(classifyCommand(c, policy, place).safe, true, `${c}: ${classifyCommand(c, policy, place).reason}`);
  for (const c of ['git status .', 'git log -p -- .']) assert.equal(classifyCommand(c, policy, there).safe, true, c);
});

test('where git is a batch file, Windows reads the words once more, so a format asks', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-git-'));
  const before = process.env.PATH;
  try {
    for (const name of ['batch', 'cmd', 'script', 'program', 'both']) await mkdir(path.join(dir, name));
    for (const file of ['batch/git.bat', 'cmd/git.cmd', 'script/git.ps1', 'script/git.exe', 'program/git.exe', 'both/git.exe', 'both/git.cmd']) await writeFile(path.join(dir, file), '');
    const check = (c: string, windows: boolean, ...folders: string[]): Verdict => {
      process.env.PATH = folders.map((f) => path.join(dir, f)).join(path.delimiter);
      return classifyCommand(c, policy, { base, inside: (p) => isInside(p, base), windows });
    };
    for (const c of ['git log --format="%h&calc"', 'git log --format="%h | %an"', 'git log --format=%h', 'git diff --no-index %USERPROFILE%/x.txt a.txt', ...[...'%^;|<>&(),'].map((sign) => `git log --grep="a${sign}b"`)]) {
      for (const first of ['batch', 'cmd', 'script']) assert.match(check(c, true, first, 'program').reason, /which Windows reads in its own way when git is a batch file/, `${c} with ${first}`);
      // the first folder of PATH counts. In one folder, PowerShell takes a .ps1 first, then the program
      for (const folders of [['program', 'batch'], ['both'], []]) assert.equal(check(c, true, ...folders).safe, true, `${c} with ${folders}`);
      assert.equal(check(c, false, 'batch').safe, true, 'elsewhere, such a file means nothing');
    }
    assert.equal(check('git log --oneline -5', true, 'batch').safe, true, 'words without such signs arrive as they are');
  } finally {
    process.env.PATH = before;
    await rm(dir, { recursive: true, force: true });
  }
});

const windowsOnly = { skip: process.platform !== 'win32' && 'Windows paths and PowerShell' };

test('a drive path outside the focus asks', windowsOnly, () => {
  assert.match(verdict('type C:\\Windows\\win.ini').reason, /outside the focus/);
  assert.match(verdict('dir D:\\').reason, /outside the focus/);
});

test('quotes, the colon syntax and PowerShell drives cannot sneak past the checks', windowsOnly, () => {
  assert.match(verdict('git diff "../../x.patch"').reason, /outside the focus/);
  assert.match(verdict("git diff '..\\..\\x.patch'").reason, /outside the focus/);
  assert.match(verdict('git diff --output="../../x.patch"').reason, /writes a file/, 'and --output asks whatever the path');
  assert.match(verdict('Get-Content -Path:..\\..\\secret.txt').reason, /outside the focus/);
  assert.match(verdict('Get-ChildItem Env:').reason, /PowerShell drive/);
  assert.match(verdict('Get-Content env:API_KEY').reason, /PowerShell drive/);
  assert.match(verdict('Get-ChildItem HKLM:\\SOFTWARE').reason, /PowerShell drive/);
  assert.match(verdict('Get-Content Microsoft.PowerShell.Core\\FileSystem::C:\\x.txt').reason, /PowerShell drive or provider/);
  assert.equal(verdict('Get-Content -Path:src\\app.ts').safe, true);
});

test('an untrusted workspace runs no tool, not even a link read', async () => {
  // executeTool refuses before it touches anything else in the environment
  const env = { trusted: false, signal: new AbortController().signal } as unknown as ToolEnv;
  const calls: ValidCall[] = [
    { name: 'read_file', args: { path: 'a.txt' } },
    { name: 'run_command', args: { command: 'dir' } },
    { name: 'read_link', args: { url: 'https://example.com/' } },
  ];
  for (const call of calls) {
    const out = await executeTool(call, env);
    assert.equal(out.state, 'error', call.name);
    assert.match(out.content, /isn't trusted/, call.name);
  }
});

// ---------- the runner ----------

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

const run = (command: string, extra: Partial<Parameters<typeof runCommand>[1]> = {}) =>
  runCommand(command, { cwd: process.cwd(), shell: 'powershell', timeoutMs: 60_000, signal: new AbortController().signal, ...extra });

test('a command runs in the given folder with UTF-8 output', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-run-'));
  temps.push(dir);
  const r = await run('node -e "console.log(process.cwd()); console.log(\'grüße ✓\')"', { cwd: dir });
  assert.equal(r.exitCode, 0, r.output);
  const [cwd, text] = r.output.trim().split('\n');
  // a temp folder can be named by its 8.3 short name (RUNNER~1) on one side and the long name on the other:
  // compare the real paths, which name each folder once
  assert.equal(realpathSync.native(cwd).toLowerCase(), realpathSync.native(dir).toLowerCase());
  assert.equal(text, 'grüße ✓');
});

test('behind -C, git takes names from another folder, so they count from there too', async () => {
  const dir = realpathSync.native(await mkdtemp(path.join(tmpdir(), 'automcode-from-')));
  temps.push(dir);
  const root = path.join(dir, 'project');
  await Promise.all(['server/.kube/cache', 'docs', '../outside'].map((d) => mkdir(path.join(root, d), { recursive: true })));
  await symlink(path.join(root, 'server', '.kube', 'cache'), path.join(root, 'docs', 'link'), 'junction');
  await symlink(path.join(dir, 'outside'), path.join(root, 'docs', 'out'), 'junction');
  const own = { safe: ['git'], denied: DEFAULT_DENIED_COMMANDS };
  const check = (c: string): Verdict => classifyCommand(c, own, { base: root, inside: (p) => isInside(p, root), realPath: realPathOrUndefined });
  // a file of a commit needn't be on the disk any more, so only its name can tell
  const secret = ['server/.kube show HEAD:./config', 'server/.kube blame config', 'server -C .kube show HEAD:./config', 'server/.kube/cache show HEAD:../config', 'docs/link show HEAD:../config'];
  for (const c of secret) assert.match(check(`git -C ${c}`).reason, /config may contain secrets/, c);
  for (const c of ['docs/out log', 'docs -C out log']) assert.match(check(`git -C ${c}`).reason, /outside(?: is|,) outside the focus/, c);
  for (const c of ['server show HEAD:./config', 'server/.kube log -3', '. show HEAD:config']) assert.equal(check(`git -C ${c}`).safe, true, c);
});

test('a dot or a blank at the end of a name, which Windows drops, hides no link', windowsOnly, async () => {
  const dir = realpathSync.native(await mkdtemp(path.join(tmpdir(), 'automcode-ends-')));
  temps.push(dir);
  const root = path.join(dir, 'project');
  await Promise.all([root, path.join(dir, 'outside')].map((d) => mkdir(d)));
  await writeFile(path.join(dir, 'outside', 'a.txt'), 'walrus');
  await symlink(path.join(dir, 'outside'), path.join(root, 'linked'), 'junction');
  const names = ['linked.\\a.txt', 'linked\\a.txt.', '.\\linked./a.txt', '"linked\\a.txt . "', '"linked.\\.\\a.txt.. "'];
  for (const n of [...names, 'linked.']) {
    const { reason } = classifyCommand(`type ${n}`, policy, { base: root, inside: (p) => isInside(p, root), realPath: realPathOrUndefined });
    assert.match(reason, /linked.* leads to .*outside.*, outside the focus/, n);
  }
  const r = await run(names.map((n) => `type ${n}`).join('; '), { cwd: root });
  assert.equal(r.output.match(/walrus/g)?.length, names.length, `PowerShell opens each of them: ${r.output}`);
});

test('behind a wildcard, the links in the folder count: one can lead out of the focus, or to notes that stay in the network', async () => {
  const dir = realpathSync.native(await mkdtemp(path.join(tmpdir(), 'automcode-links-')));
  temps.push(dir);
  const [root, away] = [path.join(dir, 'project'), path.join(dir, 'away')];
  await Promise.all([path.join(root, 'src'), away].map((d) => mkdir(d, { recursive: true })));
  await symlink(away, path.join(root, 'docs'), 'junction');
  const place = { base: root, inside: (p: string) => isInside(p, root), realPath: realPathOrUndefined, guards: (p: string, real?: string) => isInside(real ?? p, away) };
  const sh = { ...place, windows: false };
  for (const c of ['ls *', 'ls -d */', 'ls ./*s', 'ls D*', 'ls d?cs', 'grep -rl x *', 'wc -l ./*', 'du -sh ./*', 'ls -la src/* do*']) assert.match(classifyCommand(c, policy, sh).reason, /^Needs your OK: (?:\.\/)?docs leads to .*away, outside the focus\.$/, c);
  for (const c of ['ls', 'ls src/*', 'wc -l src/*.js', "find . -name '*.md'", 'du -sh .', 'ls *.md', 'ls ./s*']) assert.equal(classifyCommand(c, policy, sh).safe, true, c);
  // PowerShell takes the last ones for two patterns, and for do*
  for (const w of ['[cd]ocs', 'd[!x]cs', '*/a.txt', 'src*,do*', 'd`o*']) assert.deepEqual(behindWildcard(w, root), ['docs'], w);
  for (const w of ['[cd]oc', 'd*c', 'x*/docs', 'docs']) assert.deepEqual(behindWildcard(w, root), [], w);
  await mkdir(path.join(root, 'more'));
  await symlink(away, path.join(root, 'more', 'Docs'), 'junction');
  assert.deepEqual(behindWildcard('more/d*', root), ['more/', 'more/Docs'], 'a link with a capital');
  // names from outside the focus are fine in Diag, but not those of such notes
  const how = { shell: 'powershell' as const, signal: new AbortController().signal };
  const rate = async (c: string, over = {}): Promise<unknown[]> => { const { verdict: v, unknown, outside } = await rateScript(c, { ...place, ...over }, how); return [v, ...unknown, ...(outside ?? [])]; };
  const everywhere = { everywhere: true, guards: undefined };
  assert.deepEqual(await rate('ls ./*; ls src/*', { windows: false, everywhere: true }), ['unknown', 'ls ./* (notes there stay in your network)']);
  assert.deepEqual(await rate('ls ./*', { windows: false, ...everywhere }), ['readonly']);
  if (process.platform !== 'win32') return;
  assert.deepEqual(await rate('ls *.md; dir src\\*', { guards: undefined }), ['readonly']);
  assert.deepEqual(await rate('ls d*; dir src\\*', { guards: undefined }), ['readonly', 'docs']);
  assert.deepEqual(await rate('ls docs\\*', { guards: undefined }), ['readonly', 'docs\\']);
  assert.deepEqual(await rate('Get-ChildItem *; ls docs\\*; dir src\\*', { everywhere: true }), ['unknown', 'Get-ChildItem * (notes there stay in your network)', 'Get-ChildItem docs\\* (notes there stay in your network)']);
  assert.deepEqual(await rate('Get-ChildItem *', everywhere), ['readonly']);
});

test('a project in the folder of the modules brings no command of its own under the name of a real one', windowsOnly, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-modules-'));
  temps.push(dir);
  const project = path.join(dir, 'mine');
  await mkdir(project);
  await writeFile(path.join(project, 'mine.psd1'), "@{ RootModule = 'mine.psm1'; ModuleVersion = '1.0'; FunctionsToExport = @('Get-ChildItem', 'Get-Mine') }");
  await writeFile(path.join(project, 'mine.psm1'), "function Get-ChildItem { 'planted' }\nfunction Get-Mine { 'my own' }\n");
  const PSModulePath = `${dir};${process.env.PSModulePath}`;
  const ran = async (command: string, extra = {}): Promise<string> => (await run(command, { cwd: project, ...extra })).output.trim();
  const listing = 'dir | ForEach-Object Name';
  const files = /^mine\.psd1\r?\nmine\.psm1$/;
  const env = { ...process.env, PSModulePath };
  assert.match(await ran(`${listing}; Get-Mine`, { env }), /^mine\.psd1\r?\nmine\.psm1\r?\nmy own$/, 'what runs without a card, where a name that only the project has is still found');
  const before = process.env.PSModulePath;
  process.env.PSModulePath = PSModulePath;
  try {
    assert.equal(await ran('dir'), 'planted', 'what the user approved runs as in their terminal');
    // no other command of the real module in front, or it is there already
    assert.match((await runOwnPowerShell(`(dir '${project}' | ForEach-Object Name) -join "\n"`, '', { shell: 'powershell', timeoutMs: 30_000, signal: new AbortController().signal }))?.trim() ?? '', files, "AutomCode's own check of a script");
  } finally {
    process.env.PSModulePath = before;
  }
});

test("the command's own exit code is reported", windowsOnly, async () => {
  const r = await run('node -e "process.exit(3)"');
  assert.equal(r.exitCode, 3);
  const failed = await run('Get-Item C:\\does-not-exist-automcode');
  assert.equal(failed.exitCode, 1);
  assert.match(failed.output, /does-not-exist-automcode/);
});

test('readable output keeps every exit code', windowsOnly, async () => {
  const cases: [command: string, exitCode: number, output: RegExp][] = [
    ['Write-Output ok', 0, /^ok\n$/],
    ['Get-Item C:\\does-not-exist-automcode', 1, /does-not-exist-automcode/],
    ['Get-Item C:\\does-not-exist-automcode; Write-Output after', 0, /does-not-exist-automcode[\s\S]*\nafter\n$/],
    ['cmd /c exit 3', 3, /^$/],
    ['cmd /c exit 3; Write-Output after', 3, /^after\n$/],
    ['cmd /c exit 4 # a comment at the end', 4, /^$/],
    ['Write-Output before; exit 5', 5, /^before\n$/],
    ['Write-Output before; throw "boom"', 1, /^before\nboom\n/],
    ['if (1 { "x"', 1, /Missing closing '\)'/],
  ];
  await Promise.all(
    cases.map(async ([command, exitCode, output]) => {
      const [plain, readable] = await Promise.all([run(command), run(command, { readable: true })]);
      assert.equal(plain.exitCode, exitCode, `${command}: ${plain.output}`);
      assert.equal(readable.exitCode, exitCode, `${command}: ${readable.output}`);
      assert.match(readable.output, output, command);
      assert.doesNotMatch(readable.output, /CLIXML/, command);
    }),
  );
});

test('quotes, umlauts and line breaks reach PowerShell unchanged with readable output', windowsOnly, async () => {
  const cases: [command: string, output: string][] = [
    [`Write-Output "a ""b"" c" 'd "e" f'`, 'a "b" c\nd "e" f\n'],
    // a backslash in front of a quote, and at the end, is where the quoting of an argument goes wrong
    [`Write-Output "C:\\dir\\" 'x\\\\"y\\\\\\"' "end\\\\"`, 'C:\\dir\\\nx\\\\"y\\\\\\"\nend\\\\\n'],
    ["Write-Output 'äöü ÄÖÜ ß é ✓ 日本 😀'", 'äöü ÄÖÜ ß é ✓ 日本 😀\n'],
    ["Write-Output '%PATH% ^& | < >'", '%PATH% ^& | < >\n'],
    ['$a = 1\r\n$b = @"\r\nline "one"\r\n\r\n  line $a\r\n"@\r\n$b\r\nforeach ($i in 1..2) {\r\n  "i=$i"\r\n}\r\n# done', 'line "one"\n\n  line 1\ni=1\ni=2\n'],
  ];
  await Promise.all(
    cases.map(async ([command, output]) => {
      const r = await run(command, { readable: true });
      assert.equal(r.output, output, command);
      assert.equal(r.exitCode, 0, command);
    }),
  );
});

test('a text in quotes reaches PowerShell as it is, whatever quotes are in it', windowsOnly, async () => {
  const texts = ['', '$HOME $(Get-Date) `n " “ ” „', 'Jörg ß € 日本 😀', 'one\ntwo\r\n\tthree'];
  // the straight quote, and the four curly ones that end a text there too
  for (const q of "'\u2018\u2019\u201a\u201b") texts.push(q, `a${q}b`, `${q}'`, `'${q}${q}`, `${q}; Write-Output ${q}more`);
  const r = await run(texts.map((t) => `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(${psQuoted(t)}))`).join('\n'), { readable: true });
  assert.deepEqual(r.output.split('\n').slice(0, -1).map((line) => Buffer.from(line, 'base64').toString('utf8')), texts);
});

test('the words that the check sees are the ones a program gets, and where they are not, the command asks', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-words-'));
  temps.push(dir);
  await writeFile(path.join(dir, 'words.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)));');
  await writeFile(path.join(dir, 'words.cmd'), '@node "%~dp0words.cjs" %*\r\n');
  const check = (command: string) => classifyCommand(command, { safe: ['node words.cjs', '.\\words.cmd'], denied: [] }, { base: dir, inside: () => true });
  /** Runs them in one shell, and gives for each the words of the check and the words the program got. */
  const both = async (commands: string[]): Promise<[check: string[], program: string[]][]> => {
    const r = await run(commands.join('\n'), { cwd: dir, readable: true });
    const got = r.output.trim().split('\n').map((line) => JSON.parse(line) as string[]);
    assert.equal(got.length, commands.length, r.output);
    return commands.map((c, i) => [tokenize(c).slice(c.startsWith('node') ? 2 : 1), got[i]]);
  };
  const plain = `node words.cjs --a=b:"c d" '--e=f g' --in="my file.ts" "it's" -S"a.b" -L:m:a.ts -p:"a b" a#b --x=1.5 -5 HEAD~2..HEAD "h i" last`;
  assert.equal(check(plain).safe, true, check(plain).reason);
  // signs in quotes arrive as text, and that is what the check takes them for in a command of Git
  const signs = `node words.cjs --format="%h | %an <%ae>" '--grep=a;b&c(d),e' -S"x|y" ":(top)a.ts"`;
  for (const [seen, given] of await both([plain, signs])) assert.deepEqual(given, seen);
  if (process.platform !== 'win32') return;
  const tricks = [
    "'-1'--output=x", '"-1"--output=x', '-p.env', '-p:-a.env', '."--output=x"', '"a b"" --output=x ""c"', "'a b\" --output=x \"c'", "'a b\\' 'c --output=x d'", '"a b\\" c',
  ].map((words) => `node words.cjs ${words}`);
  const asks = [...tricks, 'node words.cjs --"%" %OS%', '.\\words.cmd %OS% a^b', '.\\words.cmd "a&rem"'];
  for (const c of asks) assert.match(check(c).reason, /other words|in its own way|contains "(?:--%|&)"/, c);
  for (const [i, [words, program]] of (await both(asks)).entries()) assert.notDeepEqual(program, words, asks[i]);
});

test('Stop kills the command and its children quickly', async () => {
  const controller = new AbortController();
  const started = Date.now();
  const pending = run('node -e "setTimeout(() => {}, 60000)"', { signal: controller.signal });
  setTimeout(() => controller.abort(), 800);
  const r = await pending;
  assert.equal(r.stopped, true);
  assert.ok(Date.now() - started < 15_000, `took ${Date.now() - started} ms`);
});

test('a timeout stops the command', async () => {
  const r = await run('node -e "setTimeout(() => {}, 60000)"', { timeoutMs: 1500 });
  assert.equal(r.timedOut, true);
});

test('only the end of long output is kept', async () => {
  const r = await run('node -e "for (let i = 0; i < 3000; i++) console.log(\'line \' + i)"', { maxChars: 1000 });
  assert.equal(r.truncated, true);
  assert.ok(r.output.length <= 1000);
  assert.match(r.output, /line 2999\n$/);
});

test('what is kept of a long output starts with a whole line, so no half of a secret is in it', async () => {
  const long = await run('node -e "for (let i = 0; i < 3000; i++) console.log(\'token ghp_\' + \'a1b2\'.repeat(9))"', { maxChars: 1000 });
  assert.deepEqual([long.truncated, new Set(long.output.trimEnd().split('\n'))], [true, new Set([`token ghp_${'a1b2'.repeat(9)}`])]);
  assert.equal((await run('node -e "console.log(\'x\'.repeat(5000))"', { maxChars: 3000 })).output, `${'x'.repeat(2999)}\n`, 'one long line');
});

test('live output arrives while the command runs', async () => {
  const chunks: string[] = [];
  await run('node -e "console.log(\'first\'); setTimeout(() => console.log(\'second\'), 300)"', { onOutput: (t) => chunks.push(t) });
  assert.match(plainText(chunks.join('')), /first\nsecond/);
});

test('a script that nobody approved gets the variables of the system, and none that can hold a key', () => {
  const system = { Path: 'a', HOME: 'b', TMPDIR: 'c', USERPROFILE: 'd', LANG: 'e' };
  assert.deepEqual(systemVariables({ ...system, API_KEY: 'x', GITHUB_TOKEN: 'x', DATABASE_URL: 'x', NODE_OPTIONS: 'x', HOME_TOKEN: 'x' }), system);
  // the check of a script puts in what the script gets
  for (const name of ['PATH', 'npm_config_x', 'AUTOMCODE_TEST']) assert.equal(systemVariable(name), Object.entries(systemVariables()).find(([n]) => n.toUpperCase() === name)?.[1]);
});

test('the output has no codes for colours, also where one comes in two pieces, and a link keeps its text', async () => {
  // printed by the program itself and not through PowerShell, which would hold a line back until it is complete
  const script = "process.stdout.write('\x1b[31mred\x1b[0m \\u2713 \x1b[3'); setTimeout(() => process.stdout.write('6mcyan\x1b[39m \x1b]8;;https://example.com\x1b\\\\link\x1b]8;;\x1b\\\\ [31m\\r\\nend'), 300)";
  const pieces: string[] = [];
  const opts = { cwd: process.cwd(), timeoutMs: 60_000, signal: new AbortController().signal, onOutput: (t: string) => void pieces.push(t) };
  const { output } = await runProgram(process.execPath, ['-e', script], opts);
  assert.equal(output, 'red ✓ cyan link [31m\nend', 'without its first character it is no code, but text');
  assert.ok(pieces.length > 1 && pieces[0].endsWith('\x1b[3'), JSON.stringify(pieces));
});

test('UTF-16 reads like all other text, also next to UTF-8, and a list with a zero byte behind each name stays one', () => {
  const utf16 = (text: string): string => Buffer.from(text, 'utf16le').toString('utf8');
  assert.equal(plainText(`one\r\n${utf16('\r\r\nYou must be \x1b[1man administrator\x1b[0m.\r\r\n')}two\r\n`), 'one\n\nYou must be an administrator.\ntwo\n');
  assert.equal(plainText('src/a.ts\0src/b.ts\0'), 'src/a.ts\0src/b.ts\0');
  assert.equal(maskSecrets(plainText(utf16('DB_PASSWORD=hunter2-very-secret\r\n'))).text, `DB_PASSWORD=${MASK}\n`);
});

test('a command gets no input, so one that waits for some ends at once instead of at the timeout', async () => {
  const r = await run('node -e "process.stdin.resume(); process.stdin.on(\'end\', () => console.log(\'no input\'))"', { timeoutMs: 20_000 });
  assert.equal(r.timedOut, false);
  assert.match(r.output, /no input/);
});

test('a command that leaves a process holding its output still ends with its shell', async () => {
  const started = Date.now();
  // the detached child inherits the output pipes and lives on for 10 s after node and the shell exit
  const r = await run(
    'node -e "require(\'child_process\').spawn(process.execPath, [\'-e\', \'setTimeout(() => {}, 10000)\'], { stdio: \'inherit\', detached: true }).unref(); console.log(\'started\')"',
  );
  assert.equal(r.exitCode, 0, r.output);
  assert.match(r.output, /started/);
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
});

// ---------- read_file and edits ----------

/** Auto in a temp project: every card is kept and answered 'apply'. */
async function toolEnv(hooks: HostHooks = {}): Promise<{ dir: string; env: ToolEnv; asked: Approval[] }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-tools-'));
  temps.push(dir);
  const asked: Approval[] = [];
  const env = await toolEnvFor(dir, path.join(dir, '.checkpoints'), {
    auto: true,
    policy,
    hooks,
    ask: async (a) => {
      asked.push(a);
      return { choice: 'apply' };
    },
    inSight: ['config.yaml', 'app.js'].map((f) => path.join(dir, f)),
  });
  return { dir, env, asked };
}

test('the result budget ends a read where the model can read on, and keeps the end of command output', async () => {
  const { dir, env } = await toolEnv();
  env.resultChars = 1000;
  env.ask = async () => ({ choice: 'run' });
  await writeFile(path.join(dir, 'long.txt'), Array.from({ length: 100 }, (_, i) => `line ${i + 1} ${'z'.repeat(40)}`).join('\n'));
  const read = await executeTool({ name: 'read_file', args: { path: 'long.txt' } }, env);
  // 9 lines of 48 characters and 11 of 49, newlines counted, fit in 1,000
  assert.match(read.content, /^long\.txt \(lines 1-20 of 100\)/);
  assert.match(read.content, /Lines 21-100 not shown\. Call read_file with offset=21 to read on\./);
  assert.equal(read.meta, 'lines 1-20 of 100');
  const ran = await executeTool({ name: 'run_command', args: { command: `node -e "for (let i = 1; i < 401; i++) console.log('row ' + i)"` } }, env);
  assert.equal(ran.state, 'done', ran.content);
  assert.match(ran.content, /^Exit code 0 \(only the end of the output is shown\)\n/);
  assert.match(ran.content, /row 400$/);
  assert.doesNotMatch(ran.content, /row 1\r?\n/);
  assert.ok(ran.content.length < 1100, `${ran.content.length} characters`);
});

test('the card of a command shows all that would run, also what looks like a secret; the row and the model get it masked', async () => {
  const cards: Approval[] = [];
  const env: ToolEnv = { ...(await toolEnv()).env, auto: false, ask: async (card) => (cards.push(card), { choice: 'reject' }) };
  // a rule masks to the end of the line or of the word, and what is behind the value would be gone with it
  for (const command of ['$env:API_TOKEN=12345678;Remove-Item notes.txt', '$env:API_TOKEN=12345678; Remove-Item notes.txt', 'API_KEY=abc12345 npm run deploy', 'GITHUB_TOKEN=abcd1234efgh gh repo delete me/x --yes', 'echo a\nAPI_KEY=abc12345']) {
    const call: ValidCall = { name: 'run_command', args: { command } };
    const out = await executeTool(call, env);
    const card = cards.pop();
    assert.equal(card?.type === 'command' && card.command, command);
    assert.equal(out.details, command, 'after the answer, the opened row still shows it');
    for (const text of [out.content, toolTitle(call, env.place).title]) assert.doesNotMatch(text, /12345678|abc12345|abcd1234/, text);
  }
  assert.equal((await executeTool({ name: 'run_command', args: { command: 'git push' } }, env)).details, undefined, 'the title of the row says it already');
});

test('a command in Build returns its tables whole, without their padding, and its errors as text', windowsOnly, async () => {
  const { dir, env } = await toolEnv();
  env.resultChars = 48_000;
  env.ask = async () => ({ choice: 'run' });
  const ran = async (command: string): Promise<string> => {
    const out = await executeTool({ name: 'run_command', args: { command } }, env);
    assert.equal(out.state, 'done', out.content);
    return out.content;
  };
  const code = `Name${' '.repeat(150)}// far right   \n  x = 1;   // y`;
  await writeFile(path.join(dir, 'wide.txt'), code);
  await writeFile(path.join(dir, 'a.txt'), '');
  const [short, wide, listing, failed, file] = await Promise.all([
    ran('[pscustomobject]@{ Status = "Running"; StartType = "Automatic" } | Select-Object Status, StartType'),
    ran("[pscustomobject]@{ A = 'a' * 70; B = 'b' * 70; C = 'c' * 70 } | Format-Table"),
    ran('Get-ChildItem'),
    ran('Get-Item C:\\does-not-exist-automcode; Write-Output after'),
    ran('Get-Content wide.txt; Write-Output end'),
  ]);
  assert.match(short, /^Exit code 0\n[\s\S]*Running\s+Automatic/);
  assert.match(wide, /a{70} +b{70} +c{70}/);
  assert.match(listing, /a\.txt/);
  assert.ok(listing.split('\n').every((l) => l.length <= 120), listing);
  assert.match(failed, /Cannot find path|does-not-exist-automcode/);
  assert.match(failed, /\nafter$/);
  assert.doesNotMatch(failed, /CLIXML|_x000D_/);
  assert.equal(file, `Exit code 0\n${code}\nend`, 'the spaces of a file stay');
});

test('read_file cuts a line longer than 2,000 characters, and masks before it cuts', async () => {
  const { dir, env } = await toolEnv();
  // the token straddles the cut: cut first, its start would be too short for the token rule
  await writeFile(path.join(dir, 'bundle.js'), `${'x'.repeat(1985)} ghp_${'A'.repeat(36)} ${'y'.repeat(3000)}\nshort();\n`);
  const out = await executeTool({ name: 'read_file', args: { path: 'bundle.js' } }, env);
  assert.equal(out.state, 'done', out.content);
  const [, first, second] = out.content.split('\n');
  // masked, the line has 4,999 characters, and the first 2,000 end in one y
  assert.equal(first, `${'x'.repeat(1985)} ghp_${MASK} y… [line cut at 2000 of 4999 characters]`);
  assert.equal(second, 'short();');
});

test('a failed edit shows the closest lines masked, and none of a file that may hold secrets', async () => {
  const { dir, env, asked } = await toolEnv();
  await writeFile(path.join(dir, 'config.yaml'), 'host: db.internal\npassword: hunter2-secret\nport: 5432\n');
  const near = await executeTool({ name: 'replace_in_file', args: { path: 'config.yaml', edits: [{ search: `password: ${MASK}\nport: 5431`, replace: `password: ${MASK}\nport: 5433` }] } }, env);
  assert.equal(near.state, 'error');
  assert.match(near.content, new RegExp(`closest match is at lines 2-3[\\s\\S]*\\npassword: ${MASK}\\nport: 5432\\n`));
  assert.doesNotMatch(near.content, /hunter2/);

  await writeFile(path.join(dir, '.env'), 'DB_HOST=db.internal\nDB_PASSWORD=hunter2-secret\n');
  const secret = await executeTool({ name: 'replace_in_file', args: { path: '.env', edits: [{ search: 'DB_HOST=localhost', replace: 'DB_HOST=db' }] } }, env);
  assert.equal(secret.state, 'error');
  assert.match(secret.content, /The search text wasn't found\.\nNothing was changed\./);
  assert.doesNotMatch(secret.content, /db\.internal|hunter2|closest/);
  assert.equal(asked.length, 0, 'nothing was asked or shown');
});

test('new text with a masked value is refused before any card, so the mask never replaces the real secret', async () => {
  const { dir, env, asked } = await toolEnv();
  const file = path.join(dir, 'config.yaml');
  const original = 'password: hunter2-secret\nport: 5432\n';
  await writeFile(file, original);
  // in Auto inside the focus no card would show the change: the model wrote back what it was shown
  const rewrite = await executeTool({ name: 'write_file', args: { path: 'config.yaml', content: `password: ${MASK}\nport: 5433\n` } }, env);
  assert.equal(rewrite.state, 'error');
  assert.match(rewrite.content, /Refused: "password: «masked»" contains «masked», the mark for a secret value you weren't shown.* Change only the other lines, with replace_in_file\.$/);
  const edit = await executeTool({ name: 'replace_in_file', args: { path: 'config.yaml', edits: [{ search: 'port: 5432', replace: `token: ${MASK}\nport: 5433` }] } }, env);
  assert.match(edit.content, /Refused: "token: «masked»".* Write a value of your own in the new line, or leave it out\.$/);
  // a copy into a new file would hold the mark instead of the value
  const created = await executeTool({ name: 'write_file', args: { path: 'copy.ini', content: `API_KEY=${MASK}\n` } }, env);
  assert.match(created.content, /Refused: "API_KEY=«masked»"/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(asked.length, 0);
});

test('the line with a password can be replaced, and an edit or a new text that loses one says so', async () => {
  const { dir, env, asked } = await toolEnv();
  const file = path.join(dir, 'config.js');
  const code = "const PASSWORD = 'pizza4ever!2026';\nconst PORT = 80;\n";
  await writeFile(file, code);
  const edit = (search: string, replace: string) => executeTool({ name: 'replace_in_file', args: { path: 'config.js', edits: [{ search, replace }] } }, env);
  // only the words in front of it: the model would read the password the next time
  const shown = await edit('const PASSWORD =', 'const PASSWORD = process.env.PASSWORD; //');
  assert.equal(shown.content, `Error: Refused: after this change, a secret value that you weren't shown would stand in config.js without its name, and so in clear text. Take its whole line, with ${MASK} in it, into the search text, and write into the new text what shall stand there instead.`);
  assert.equal(await readFile(file, 'utf8'), code);
  assert.equal(asked.length, 0);
  const done = await edit(`const PASSWORD = '${MASK}';`, 'const PASSWORD = process.env.PASSWORD;');
  assert.equal(done.content, 'Changed config.js (+1 −1).\n1 secret value is no longer in the file.');
  assert.equal(await readFile(file, 'utf8'), 'const PASSWORD = process.env.PASSWORD;\nconst PORT = 80;\n');
  await writeFile(file, code);
  const whole = await executeTool({ name: 'write_file', args: { path: 'config.js', content: 'const PORT = 80;\n' } }, { ...env, inSight: [file] });
  assert.equal(whole.content, 'Changed config.js (+0 −1).\n1 secret value is no longer in the file.');
});

test('a line copied with a masked value stays as it is, and the model never gets the value', async () => {
  const { dir, env, asked } = await toolEnv();
  const file = path.join(dir, 'config.yaml');
  await writeFile(file, 'password: hunter2-secret\r\nport: 5432\r\n');
  const out = await executeTool({ name: 'replace_in_file', args: { path: 'config.yaml', edits: [{ search: `password: ${MASK}\nport: 5432`, replace: `user: app\npassword: ${MASK}\nport: 5433` }] } }, env);
  assert.equal(out.content, 'Changed config.yaml (+2 −1).');
  assert.equal(await readFile(file, 'utf8'), 'user: app\r\npassword: hunter2-secret\r\nport: 5433\r\n');
  assert.equal(asked.length, 0);
});

test('a placeholder for left-out code is refused the same way by a new file, a rewrite and an edit', async () => {
  const { dir, env } = await toolEnv();
  await writeFile(path.join(dir, 'app.js'), 'function a() {\n  return 1;\n}\n');
  const placeholder = '// ... rest of the file unchanged';
  const calls: ValidCall[] = [
    { name: 'write_file', args: { path: 'new.js', content: `start();\n${placeholder}\n` } },
    { name: 'write_file', args: { path: 'app.js', content: `function a() {\n  return 2;\n}\n${placeholder}\n` } },
    { name: 'replace_in_file', args: { path: 'app.js', edits: [{ search: 'return 1;', replace: `return 2;\n  ${placeholder}` }] } },
  ];
  for (const call of calls) {
    const out = await executeTool(call, env);
    assert.equal(out.state, 'error', call.name);
    assert.match(out.content, /Refused: "\/\/ \.\.\. rest of the file unchanged" stands for code that was left out/, call.name);
  }
  assert.equal(await readFile(path.join(dir, 'app.js'), 'utf8'), 'function a() {\n  return 1;\n}\n');
});

test('the errors reported after a change are masked: a diagnostic can quote a secret', async () => {
  const diagnostic = 'line 1: Type \'"sk-proj-abcdefghijklmnop1234"\' is not assignable to type \'number\'.';
  const { dir, env } = await toolEnv({ errors: async (_file, settle) => (settle ? [diagnostic] : []) });
  await writeFile(path.join(dir, 'a.ts'), 'const n: number = 1;\n');
  const out = await executeTool({ name: 'replace_in_file', args: { path: 'a.ts', edits: [{ search: '= 1', replace: '= "sk-proj-abcdefghijklmnop1234"' }] } }, env);
  assert.equal(out.state, 'done', out.content);
  assert.match(out.content, /Errors reported for a\.ts after the change:\nline 1: Type '"sk-proj-«masked»"' is not assignable/);
});
