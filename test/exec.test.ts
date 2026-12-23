import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { isInside } from '../src/context/paths';
import { classifyCommand, classifyDiagCommand, DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS, tokenize } from '../src/exec/policy';
import { runCommand } from '../src/exec/run';

const base = path.resolve('/work/project');
const policy = { safe: DEFAULT_SAFE_COMMANDS, denied: DEFAULT_DENIED_COMMANDS };
const verdict = (command: string) => classifyCommand(command, policy, { base, inside: (p) => isInside(p, base) });
const diag = (command: string) => classifyDiagCommand(command, { base, inside: (p) => isInside(p, base) });

test('Diag runs only read-only commands from its own list', () => {
  for (const c of ['git status', 'git diff', 'git log --oneline -5', 'Get-Content src/app.ts', 'Select-String -Path src -Pattern TODO', 'node --version']) {
    assert.equal(diag(c).safe, true, c);
  }
  // build and test commands write files, so Diag leaves them out, though Auto allows them
  for (const c of ['npm test', 'npm run build', 'dotnet build', 'npx tsc --noEmit', 'Remove-Item x', 'git reset --hard']) {
    assert.equal(diag(c).safe, false, c);
  }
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

test('read-only, build and test commands are safe', () => {
  for (const c of ['npm test', 'npm test -- --watch=false', 'npm run build', 'git status', 'git diff src/app.ts', 'git log -n 5', 'npx tsc --noEmit', 'dotnet test', 'node --version', 'Get-ChildItem src', 'dir .\\src', 'GIT STATUS']) {
    assert.equal(verdict(c).safe, true, `${c}: ${verdict(c).reason}`);
  }
});

test('denied commands always ask, wherever they appear', () => {
  const cases: [string, RegExp][] = [
    ['git push', /"git push" always asks/],
    ['git push --force origin main', /"git push"/],
    ['git branch -D feature', /"git branch -D"/],
    ['git branch -d feature', /"git branch -d"/],
    ['npm install left-pad', /"npm install"/],
    ['npx some-tool', /"npx"/],
    ['npx tsc --noEmit --watch', /safe/i],
    ['Remove-Item -Recurse src', /"Remove-Item"/],
    ['curl https://example.com', /"curl"/],
    ['dotnet test Invoke-Expression', /"Invoke-Expression"/],
  ];
  for (const [c, reason] of cases) assert.match(verdict(c).reason, reason, c);
  assert.equal(verdict('npx tsc --noEmit --watch').safe, true, 'an allowed entry that extends a denied one wins');
});

test('chaining, redirection and expansion always ask', () => {
  for (const c of ['npm test; git push', 'npm test && git push', 'npm test || echo x', 'npm test | Out-File x', 'npm run build > out.txt', 'npm test < in.txt', 'git log $(whoami)', 'git status `whoami`', 'git status @(1,2)', 'git status ${env:PATH}', 'npm test\ngit push']) {
    const v = verdict(c);
    assert.equal(v.safe, false, c);
    assert.match(v.reason, /chain, redirect or expand/, c);
  }
});

test('paths outside the focus, URLs, the home folder and secret files ask', () => {
  assert.match(verdict('Get-Content ..\\..\\other\\file.txt').reason, /outside the focus/);
  assert.match(verdict('git diff --output=../x.patch').reason, /outside the focus/);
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
  const onDisk = (command: string) => classifyCommand(command, policy, { base, inside: (p) => isInside(p, base), realPath: (p) => disk[p] });
  assert.match(onDisk('type CREDEN~1.JSO').reason, /CREDEN~1\.JSO is credentials\.json, which may contain secrets/);
  assert.match(onDisk('Get-Content notes.txt').reason, /notes\.txt leads to .*secret\.txt, outside the focus/);
  for (const c of ['Get-Content package.json', 'dir docs', 'git log HEAD~1', 'git status']) assert.equal(onDisk(c).safe, true, `${c}: ${onDisk(c).reason}`);
  assert.equal(classifyDiagCommand('type CREDEN~1.JSO', { base, inside: (p) => isInside(p, base), realPath: (p) => disk[p] }).safe, false, 'Diag too');
});

const windowsOnly = { skip: process.platform !== 'win32' && 'Windows paths and PowerShell' };

test('a drive path outside the focus asks', windowsOnly, () => {
  assert.match(verdict('type C:\\Windows\\win.ini').reason, /outside the focus/);
  assert.match(verdict('dir D:\\').reason, /outside the focus/);
});

test('quotes, the colon syntax and PowerShell drives cannot sneak past the checks', windowsOnly, () => {
  assert.match(verdict('git diff --output="../../x.patch"').reason, /outside the focus/);
  assert.match(verdict("git diff --output='..\\..\\x.patch'").reason, /outside the focus/);
  assert.match(verdict('Get-Content -Path:..\\..\\secret.txt').reason, /outside the focus/);
  assert.match(verdict('Get-ChildItem Env:').reason, /PowerShell drive/);
  assert.match(verdict('Get-Content env:API_KEY').reason, /PowerShell drive/);
  assert.match(verdict('Get-ChildItem HKLM:\\SOFTWARE').reason, /PowerShell drive/);
  assert.match(verdict('Get-Content Microsoft.PowerShell.Core\\FileSystem::C:\\x.txt').reason, /PowerShell drive or provider/);
  assert.equal(verdict('Get-Content -Path:src\\app.ts').safe, true);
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
  assert.equal(path.resolve(cwd).toLowerCase(), path.resolve(dir).toLowerCase());
  assert.equal(text, 'grüße ✓');
});

test("the command's own exit code is reported", windowsOnly, async () => {
  const r = await run('node -e "process.exit(3)"');
  assert.equal(r.exitCode, 3);
  const failed = await run('Get-Item C:\\does-not-exist-automcode');
  assert.equal(failed.exitCode, 1);
  assert.match(failed.output, /does-not-exist-automcode/);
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

test('live output arrives while the command runs', async () => {
  const chunks: string[] = [];
  await run('node -e "console.log(\'first\'); setTimeout(() => console.log(\'second\'), 300)"', { onOutput: (t) => chunks.push(t) });
  assert.match(chunks.join(''), /first\nsecond/);
});
