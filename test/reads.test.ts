import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isInside } from '../src/context/paths';
import { asVerdict, rateScript, type Rating } from '../src/diag/rate';
import { COMMANDS } from '../src/diag/system';
import { besideOwn, classifyCommand, classifyDiagCommand, DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS, diagPolicyOf, tokenize, type Verdict, withoutCd } from '../src/exec/policy';
import { entryFor, readOnlyForms } from '../src/exec/reads';
import { pipesIn } from '../src/exec/sh';

// AutomCode's own list of commands that only read (src/exec/reads.ts), by the rules of each shell. They work from the text alone,
// so all of this runs on every system. What the commands really do is in exec.test.ts and tools.test.ts.

const base = path.resolve('/work/project');
const policy = { safe: DEFAULT_SAFE_COMMANDS, denied: DEFAULT_DENIED_COMMANDS };
const place = (windows: boolean) => ({ base, inside: (p: string) => isInside(p, base), windows });
const inBuild = (c: string, windows: boolean): Verdict => classifyCommand(c, policy, place(windows));
const inDiag = (c: string, windows: boolean): Verdict => classifyDiagCommand(c, place(windows));

/** For each entry of the list, forms that run without a card, and forms of the same program that ask. */
type Examples = Record<string, [runs: string[], asks: string[]]>;

const EVERYWHERE: Examples = {
  'git blame': [
    ['git blame src/app.ts', 'git blame -L 3,5 src/app.ts', 'git blame -w -M HEAD~2 -- src/app.ts', 'git blame --date=format:%Y-%m-%d -s src/app.ts', 'git blame -L :main src/app.ts'],
    ['git blame .env', 'git blame ../x.ts', 'git blame --contents=.env src/app.ts', 'git blame --contents x src/app.ts', 'git blame -S revs src/app.ts', 'git blame --ignore-revs-file=x src/app.ts'],
  ],
  'git branch': [
    ['git branch', 'git branch -vv', 'git branch -avv', 'git branch --show-current', 'git branch --all --sort=-committerdate', 'git branch "--format=%(refname:short) %(upstream)"'],
    ['git branch x', 'git branch -v x', 'git branch -m x', 'git branch -f x HEAD~1', 'git branch -u origin/main', 'git branch --edit-description', 'git branch "--format=%(raw)"', 'git branch "--format=%(signature)"'],
  ],
  'git branch -a': [['git branch -a', 'git branch -a --merged main', 'git branch -a -v --sort=-committerdate'], ['git branch -a -m x', 'git branch -a --merged -d x', 'git branch -a "--format=%(raw)"']],
  'git branch -r': [['git branch -r', 'git branch -r --contains HEAD~2', 'git branch -r --list origin/dev'], ['git branch -r -d origin/dev', 'git branch -r --edit-description']],
  'git branch --contains': [['git branch --contains HEAD~2', 'git branch --contains v1.0 -a'], ['git branch --contains HEAD --edit-description', 'git branch --contains x -f y']],
  'git branch --list': [['git branch --list', 'git branch --list -a feature'], ['git branch --list --no-list -m x']],
  'git branch --merged': [['git branch --merged', 'git branch --merged main'], ['git branch --merged main -m x']],
  'git branch --no-merged': [['git branch --no-merged main -r'], ['git branch --no-merged main -u x']],
  'git check-ignore': [['git check-ignore -v notes.txt', 'git check-ignore node_modules dist'], ['git check-ignore --stdin', 'git check-ignore ../x']],
  'git config user.email': [['git config user.email'], ['git config user.email ann@example.com', 'git config --unset user.email']],
  'git config user.name': [['git config user.name'], ['git config user.name Ann', 'git config --global user.name Ann', 'git config core.pager x']],
  'git describe': [['git describe --tags --always --dirty'], []],
  'git diff': [['git diff --stat HEAD~2 -- src'], ['git diff --output=x', 'git diff -a', 'git difftool']],
  'git for-each-ref': [
    ['git for-each-ref refs/heads', 'git for-each-ref --count=5 --sort=-creatordate "--format=%(*objectname) %(subject) [%(refname:short)]" refs/tags'],
    ['git for-each-ref --stdin', 'git for-each-ref "--format=%(raw)"', 'git for-each-ref "--format=%(*raw)" refs/tags', 'git for-each-ref "--format=%(contents:signature)"'],
  ],
  'git log': [['git log --oneline -5', 'git log -p -- src/app.ts'], ['git log --output=x', 'git log -p -- .env']],
  'git ls-files': [
    ['git ls-files', 'git ls-files -o --exclude-standard', 'git ls-files -s src'],
    ['git ls-files -X x', 'git ls-files --exclude-from=x', 'git ls-files --with-tree=x', 'git ls-files --recurse-submodules'],
  ],
  'git reflog': [
    ['git reflog', 'git reflog -5', 'git reflog show "--format=%h [%gd] %gs"', 'git reflog "HEAD@{1}"'],
    ['git reflog -p -a', 'git reflog expire --all', 'git reflog delete "HEAD@{1}"', 'git reflog drop --all', 'git reflog -5 expire'],
  ],
  'git remote': [['git remote', 'git remote -v'], ['git remote show origin', 'git remote update', 'git remote -v update', 'git remote prune origin', 'git remote add x ../x']],
  'git rev-list': [['git rev-list --count HEAD', 'git rev-list -3 "--format=* %h [%an]" HEAD', 'git rev-list --left-right --count main...dev'], ['git rev-list --stdin']],
  'git rev-parse': [['git rev-parse --abbrev-ref HEAD'], []],
  'git shortlog': [['git shortlog -sn HEAD', 'git shortlog "--format=* [%h] %s" -5 HEAD'], ['git shortlog --output=x HEAD']],
  'git show': [['git show --stat HEAD~1', 'git show HEAD:src/app.ts'], ['git show HEAD:.env', 'git show --stdin']],
  'git stash list': [['git stash list', 'git stash list "--format=%gd [%cr] %s"'], ['git stash list -p --text', 'git stash', 'git stash push', 'git stash pop', 'git stash drop', 'git stash clear', 'git stash save list', 'git stash -m list', 'git stash branch list']],
  'git stash show': [['git stash show', 'git stash show -p', 'git stash show --stat "stash@{1}"', 'git stash show -U5 1'], ['git stash show -p -a', 'git stash show "x\'; id; \'"', 'git stash show "-p --output=x"', 'git stash show main', 'git stash show --output=x', 'git stash apply', 'git stash store x']],
  'git status': [['git status', 'git status -sb'], []],
  'git tag': [
    ['git tag', 'git tag -n3', 'git tag --sort=version:refname', 'git tag "--format=%(refname:short) [%(objecttype)]"'],
    ['git tag v2', 'git tag -a v2', 'git tag -n3 v2', 'git tag -d v1', 'git tag -f v1', 'git tag -v v1', 'git tag "--format=%(raw)"', 'git tag "--format=%(contents:signature)"'],
  ],
  'git tag --list': [['git tag --list', 'git tag --list v1 --sort=-creatordate'], ['git tag --list -d v1', 'git tag --list "--format=%(raw)"']],
  'git tag -l': [['git tag -l', 'git tag -l -n1 v1'], ['git tag -l -f v1', 'git tag -l -F x v1', 'git tag -l --file=x']],
  'git --version': [['git --version'], ['git --exec-path=x --version', 'git --version x']],
  'node --check': [['node --check src/app.js'], ['node --check --require ./x.js src/app.js', 'node --check -r ./x.js src/app.js', 'node --check ../x.js', 'node src/app.js']],
  'node --version': [['node --version'], ['node --version src/app.js', 'node --version --run test']],
  'node -v': [['node -v'], ['node -v -e 1']],
  'python --version': [['python --version'], ['python --version x.py', 'python x.py', 'python -c 1']],
  'python -V': [['python -V'], ['python -v', 'python -V x.py', 'python -Vc 1']],
  'python3 --version': [['python3 --version'], ['python3 --version x.py', 'python3 -m http.server']],
  'python3 -V': [['python3 -V'], ['python3 -v', 'python3 -V x.py']],
};

const POWERSHELL: Examples = {
  dir: [['dir src'], ['dir ..', 'dir *.env']],
  'Get-ChildItem': [['Get-ChildItem -Recurse -File src'], ['Get-ChildItem Env:']],
  'Get-Content': [['Get-Content src/app.ts -Tail 20'], ['Get-Content app.log -Wait', 'Get-Content -wai app.log -Tail 5', 'Get-Content -Wait:x app.log', 'Get-Content .env']],
  ls: [['ls -Force'], ['ls ../x']],
  'Select-String': [['Select-String -Path src/app.ts -Pattern "a.b"'], ['Select-String -Path src/* -Pattern x', 'Select-String x .env']],
  type: [['type README.md'], ['type app.log -Wait', 'type .env']],
};

const SH: Examples = {
  cat: [['cat README.md', 'cat -n src/app.ts README.md'], ['cat .env', 'cat ../x', 'cat ~/x', 'cat src/*.ts', 'cat .e?v', 'cat config/id_rsa']],
  'command -v': [['command -v node'], ['command node x.js', 'command -p -v node', 'command -v -- node']],
  dir: [['dir src', 'dir *.md'], ['dir /etc']],
  du: [['du -sh .', 'du -ah --max-depth=1 src', 'du -hd1', 'du -sh ./*', 'du -sh .[!.]*'], ['du --files0-from=x', 'du -X x .', 'du -sh *', 'du -sh ./*/*', 'du -sh .*']],
  echo: [['echo "--- /etc ~ * https://x::y ---"', "echo 'costs $5; no `more`'"], ['echo *', 'echo $HOME', 'echo "$HOME"', 'echo `id`', 'echo x > a.txt', 'echo ~x > a.txt']],
  file: [['file -b src/logo.png', 'file --mime-type src/logo.png', 'file src/*'], ['file *', "file ''*", 'file "-"*', 'file -f list', 'file -bf list', 'file -m x src', 'file -C', 'file -z x.gz', 'file .env']],
  find: [
    ['find . -name "*.ts" -not -path "./node_modules/*"', 'find src -type f -size +10k -printf "%s %p\\n"', 'find . "(" -iname a -o -name b ")" -mtime -1 -print', 'find . -maxdepth 2 -type d -empty'],
    ['find . -delete', 'find . -name x -ok ls ";"', 'find . -exec cat {} +', 'find . -fprint x', 'find . -fls x', 'find -files0-from x', 'find -f x', 'find -L .', 'find .. -name x', 'find . -name *.ts'],
  ],
  grep: [
    ['grep -n "a.*b" src/app.ts', 'grep -c TODO src/app.ts', 'grep -e a -e "[b]" src/app.ts', 'grep -A3 -B 3 x src/app.ts', "grep -E 'https?://x|std::vector|TODO: ' src/app.ts", 'grep --color=never -il x README.md',
      // names and numbers only
      'grep -rl TODO src', 'grep -rc --include="*.js" TODO src', 'grep -rliE "a|b" --exclude-dir=node_modules .', 'grep -lr x .', 'grep -rle x .', 'grep -rq x .', 'grep -rL x .', 'grep -c x *', 'grep -l x src/*.js'],
    // behind one of these letters stands its value: -rel looks for an l
    ['grep -rel x .', 'grep -rnec x .', 'grep -rA1c x .', 'grep -rm1l x .', 'grep -rlf list .', 'grep -Rl x .', 'grep -r --include="*.js" x .', 'grep --exclude-from=list -rl x .', 'grep -n x *', 'grep -rl x ..', 'grep -c x ../*',
      'grep -r x .', 'grep -rn x src', 'grep -nR x .', 'grep --recursive x .', 'grep -d recurse x .', 'grep --directories=recurse x .', 'grep -f list src/app.ts', 'grep -nf list src/app.ts', 'grep --file=list src/app.ts', 'grep x .env', 'grep x src/*'],
  ],
  head: [['head -5 README.md', 'head -n 20 src/app.ts', 'head --lines=3 README.md'], ['head .env', 'head -n 5 ../x']],
  hostname: [['hostname'], ['hostname x', 'hostname -F x']],
  ls: [['ls', 'ls -la src', 'ls *', 'ls -la *.md src/*.js', 'ls -d .[!.]*', 'ls -d */'], ['ls ..', 'ls ~', 'ls .*', 'ls .?', 'ls ..*', 'ls src/.*/x', 'ls [.]*', 'ls */..', 'ls */../x', 'ls */x', 'ls src/a*/*.js', 'ls ../*', "ls '.'*", 'ls "src"/*', 'ls .env', 'ls *(id)']],
  pwd: [['pwd', 'pwd -P'], ['pwd ..']],
  sort: [
    ['sort -u names.txt', 'sort -t, -k2nr names.txt', 'sort -k 1,1 -n names.txt'],
    ['sort -o x names.txt', 'sort -uo x names.txt', 'sort --output=x names.txt', 'sort --compress-program=x names.txt', 'sort --files0-from=x', 'sort -T .. names.txt'],
  ],
  stat: [['stat README.md', 'stat -c %s README.md', 'stat -c "%n %s" *'], ['stat ../x']],
  tail: [
    ['tail -n 20 app.log', 'tail -n +20 app.log', 'tail +5 app.log', 'tail -20 app.log'],
    ['tail -f app.log', 'tail -F app.log', 'tail -5f app.log', 'tail -n5f app.log', 'tail +5f app.log', 'tail -qf app.log', 'tail --follow app.log', 'tail -n 5 --follow=name app.log', 'tail --retry app.log'],
  ],
  type: [['type node'], ['type ../x']],
  uname: [['uname', 'uname -a'], ['uname x']],
  uniq: [['uniq -c', 'uniq -f1'], ['uniq a b', 'uniq a']],
  wc: [['wc -l src/app.ts README.md', 'wc -l src/*.ts', 'wc -l ./*'], ['wc --files0-from=list', 'wc -l .env', 'wc -l *', 'wc -l *.ts', "wc -l src/*.ts ''*", 'wc -l ?x']],
  which: [['which -a node'], ['which --skip-alias node']],
  whoami: [['whoami'], ['whoami x']],
  'xargs -0 wc': [['xargs -0 wc -l'], ['xargs -0 wc x', 'xargs -0 cat', 'xargs -0 -n 1 wc -l']],
  'xargs wc': [['xargs wc -l'], ['xargs wc README.md', 'xargs wc --files0-from=x', 'xargs cat', 'xargs', 'xargs -n 1 wc -l', 'xargs -a list wc -l']],
};

/** On top in Diag, outside Windows. */
const SH_SYSTEM: Examples = {
  df: [['df -h', 'df -h -x tmpfs'], ['df --output=source']],
  'diskutil list': [['diskutil list', 'diskutil list external'], ['diskutil eraseDisk x y z']],
  'docker images': [['docker images --digests'], ['docker image rm x']],
  'docker info': [['docker info "--format={{.ServerVersion}}"'], ['docker inspect x']],
  'docker ps': [['docker ps -a --format "{{.Names}}: {{.Status}}"'], ['docker ps -a --no-trunc', 'docker logs x', 'docker run x', 'docker exec x sh', 'docker rm x']],
  'docker version': [['docker version --format "{{.Server.Version}}"'], ['docker -H tcp://x version']],
  'docker --version': [['docker --version'], ['docker --version ps']],
  free: [['free -h'], ['free -s 1', 'free -hs1', 'free -c 5']],
  id: [['id', 'id -un'], ['id ann']],
  ifconfig: [['ifconfig', 'ifconfig -a'], ['ifconfig en0 down', 'ifconfig en0 10.0.0.2']],
  'ip a': [['ip a', 'ip a show'], ['ip a add 10.0.0.2/8 dev x', 'ip a a 10.0.0.2/8 dev x', 'ip a flush dev x']],
  ip: [['ip -brief addr', 'ip -4 route show', 'ip -s link'], ['ip link set x down', 'ip addr a 10.0.0.2/8', 'ip route add x', 'ip r d x', 'ip -batch x', 'ip monitor', 'ip netns exec x sh']],
  journalctl: [
    ['journalctl -u ssh -n 50 --no-pager', 'journalctl -p err --since "24 hours ago" --no-pager', 'journalctl -b -1 -r'],
    ['journalctl -f', 'journalctl -fu ssh', 'journalctl --follow', 'journalctl --vacuum-time=1d', 'journalctl --rotate', 'journalctl --flush', 'journalctl -D ..', 'journalctl --file=x', 'journalctl --setup-keys'],
  ],
  'launchctl list': [['launchctl list'], ['launchctl list x', 'launchctl print system/x', 'launchctl load x', 'launchctl kickstart -k x']],
  'log show': [["log show --last 1h --style compact --predicate 'process == \"cron\"'"], ['log stream', 'log erase --all', 'log collect', 'log show x.logarchive --mach-continuous-time']],
  lsblk: [['lsblk', 'lsblk -o NAME,SIZE,MOUNTPOINT'], ['lsblk --sysroot ..']],
  'lsof -nP': [['lsof -nP -iTCP -sTCP:LISTEN', 'lsof -nP -i:8080', 'lsof -nP -i :8080'], ['lsof', 'lsof -i', 'lsof -p 12', 'lsof -nP -r 5', 'lsof -nP +D .', 'lsof -nP -i @example.com']],
  lspci: [['lspci -nn', 'lspci -v -s 01:00.0'], ['lspci -A x', 'lspci -Q', 'lspci -i x']],
  'netstat -an': [['netstat -an'], ['netstat -a', 'netstat -an -c', 'netstat -an 5']],
  'ps -Aco': [['ps -Aco pid,user,%cpu,%mem,comm -r'], ['ps -Aco pid,command', 'ps -Aco pid,comm -E']],
  'ps -Ao': [['ps -Ao pid=,ucomm'], ['ps -A', 'ps -Ao pid,command']],
  'ps -Axo': [['ps -Axo pid,rss,comm -m'], ['ps -Axo pid,args']],
  'ps -axo': [['ps -axo pid,etime,comm'], ['ps aux', 'ps -axeo pid,comm', 'ps -axo pid,comm -E', 'ps -axo pid,comm e']],
  'ps -eo': [['ps -eo pid,user,%cpu,%mem,comm --sort=-%cpu'], ['ps -Eo pid,comm', 'ps -eo pid,args', 'ps -eo pid,cmd', 'ps -eo environ', 'ps -eo pid,comm e', 'ps -ef']],
  ss: [['ss -tulpn', "ss -tlnp 'sport = :8080'"], ['ss -K dst 10.0.0.2', 'ss -tK', 'ss -E', 'ss -F x', 'ss -tD x', 'ss -r']],
  sw_vers: [['sw_vers', 'sw_vers -productVersion'], []],
  'systemctl --failed': [['systemctl --failed --no-pager'], ['systemctl --failed --host=x', 'systemctl --failed -H x']],
  'systemctl is-active': [['systemctl is-active ssh nginx.service'], ['systemctl is-active -H x ssh', 'systemctl restart ssh', 'systemctl stop ssh', 'systemctl show ssh', 'systemctl status ssh', 'systemctl edit ssh']],
  'systemctl is-enabled': [['systemctl is-enabled ssh'], ['systemctl is-enabled -H x ssh', 'systemctl enable ssh']],
  'systemctl is-failed': [['systemctl is-failed ssh --quiet'], ['systemctl is-failed -H x ssh', 'systemctl reset-failed ssh']],
  'systemctl list-timers': [['systemctl list-timers --all --no-pager'], ['systemctl list-timers --root=x']],
  'systemctl list-unit-files': [['systemctl list-unit-files --state=enabled'], ['systemctl list-unit-files -M x']],
  'systemctl list-units': [['systemctl list-units --type=service --state=running --no-pager'], ['systemctl list-units --image=x']],
  system_profiler: [['system_profiler SPHardwareDataType', 'system_profiler -json SPDisplaysDataType'], []],
  uptime: [['uptime', 'uptime -p'], []],
  vm_stat: [['vm_stat'], ['vm_stat 5']],
};

test('each entry of the list runs in the forms that only read, and asks in the others', () => {
  for (const [windows, examples] of [[true, { ...EVERYWHERE, ...POWERSHELL }], [false, { ...EVERYWHERE, ...SH }]] as const) {
    for (const [start, [runs, asks]] of Object.entries(examples)) {
      for (const c of runs) {
        assert.equal(entryFor(tokenize(c), windows)?.start, start, c);
        for (const v of [inBuild(c, windows), inDiag(c, windows)]) assert.deepEqual([v.safe, v.reads], [true, true], `${c}: ${v.reason}`);
      }
      for (const c of asks) for (const v of [inBuild(c, windows), inDiag(c, windows)]) assert.equal(v.safe, false, c);
    }
    // whoever adds an entry adds an example
    assert.deepEqual(Object.keys(readOnlyForms(windows)).sort(), Object.keys(examples).sort());
  }
});

test('outside Windows, Diag may ask the system too, and Build may not', () => {
  for (const [start, [runs, asks]] of Object.entries(SH_SYSTEM)) {
    for (const c of runs) {
      assert.equal(entryFor(tokenize(c), false, true)?.start, start, c);
      assert.equal(inDiag(c, false).safe, true, `${c}: ${inDiag(c, false).reason}`);
      assert.equal(inBuild(c, false).safe, false, c);
    }
    for (const c of asks) assert.equal(inDiag(c, false).safe, false, c);
  }
  assert.deepEqual(Object.keys(readOnlyForms(false, true)).sort(), Object.keys({ ...EVERYWHERE, ...SH, ...SH_SYSTEM }).sort());
});

test('what one shell knows says nothing about the other: there, the same name can be a program of the project', () => {
  for (const c of ['cat README.md', 'pwd', 'whoami', 'grep x a.ts', 'find . -name x']) assert.equal(inBuild(c, true).safe, false, c);
  for (const c of ['Get-Content README.md', 'Get-ChildItem', 'Get-Service', 'LS', 'Cat README.md']) assert.equal(inDiag(c, false).safe, false, c);
  for (const c of ['GIT status', 'get-content README.md', 'DIR src']) assert.equal(inBuild(c, true).safe, true, c);
  assert.equal(inBuild('git branch -A', true).safe, false, 'in an option, case counts everywhere');
});

test('the card names the word that is not on the list', () => {
  assert.equal(inBuild('read-only commands', true).reason, 'Needs your OK: "read-only" isn\'t on the list of safe commands.');
  assert.equal(inBuild('git branch feature', true).reason, 'Needs your OK: "git branch" is on the list of safe commands, but not with "feature".');
  assert.equal(inBuild('tail -f app.log', false).reason, 'Needs your OK: "tail" is on the list of safe commands, but not with "-f".');
  assert.equal(inBuild('git merge x', false).reason, 'Needs your OK: "git merge" isn\'t on the list of safe commands.');
  assert.equal(inBuild('wc -l "my docs"/*.md', false).reason, 'Needs your OK: "my docs"/*.md has a wildcard, so this check can\'t see which files it takes.');
});

test('a list that a user already has allows what it did, and nothing more', () => {
  // the default until 0.18.1, which a user can have in the settings with an entry of their own
  const own = { safe: ['git status', 'git diff', 'git log', 'git show', 'git branch --list', 'git rev-parse', 'dir', 'ls', 'Get-ChildItem', 'Get-Content', 'type', 'Select-String', 'node --version', 'python --version', 'npm test'], denied: DEFAULT_DENIED_COMMANDS };
  for (const windows of [true, false]) {
    const check = (c: string): Verdict => classifyCommand(c, own, place(windows));
    for (const c of ['git status --short', 'git log --oneline -5', 'git show HEAD:src/app.ts', 'git branch --list -a', 'ls -la', 'dir src', 'type README.md', 'Get-Content README.md', 'node --version', 'npm test -- --watch=false']) {
      assert.deepEqual([check(c).safe, check(c).reads], [true, false], `${c}: ${check(c).reason}`);
    }
    for (const c of ['git branch', 'git branch -a', 'git blame src/app.ts', 'git stash list', 'cat README.md', 'pwd', 'git --version', 'git config user.name', 'read-only commands']) {
      assert.match(check(c).reason, /isn't on the list of safe commands\.$/, c);
    }
    // with several commands in one it asks, as it did
    for (const c of ['git status; git diff', 'git log -5 | cat', 'ls && ls src']) assert.match(check(c).reason, /which can chain, redirect or expand commands\.$/, c);
  }
  // the same list with the entry for AutomCode's own allows both
  const both = { ...own, safe: ['Read-Only Commands ', ...own.safe] };
  for (const c of ['git branch -a', 'npm test', 'cat README.md']) assert.equal(classifyCommand(c, both, place(false)).safe, true, c);
});

test('what always asks also asks when it is on the list', () => {
  const strict = { safe: DEFAULT_SAFE_COMMANDS, denied: ['git log', 'cat'] };
  for (const windows of [true, false]) assert.match(classifyCommand('git log -5', strict, place(windows)).reason, /"git log" always asks/);
  assert.match(classifyCommand('cat README.md', strict, place(false)).reason, /"cat" always asks/);
  assert.equal(classifyCommand('git status', strict, place(false)).safe, true);
});

// ---------- several commands for sh in one ----------

test('a script for sh is taken apart into its commands, as far as each is only a program with its words', () => {
  const parts: [script: string, commands: string[]][] = [
    ['git status', ['git status']],
    ['git status && git log -5 | head -3; ls || pwd\nwc -l a', ['git status ', ' git log -5 ', ' head -3', ' ls ', ' pwd', 'wc -l a']],
    // the signs of the shell are text in quotes
    [`echo "a; b | c && d > e # f" 'g; $h \`i\` "j'`, [`echo "a; b | c && d > e # f" 'g; $h \`i\` "j'`]],
    ['grep "a\\.b\\|c" x', ['grep "a\\.b\\|c" x']],
    // where messages go, and a comment, are left out. A # in a word begins none
    ['ls a 2>/dev/null', ['ls a  ']], ['ls a 2>&1 | head', ['ls a   ', ' head']], ['ls >/dev/null 2>&1; pwd', ['ls    ', ' pwd']], ['ls 1> /dev/null', ['ls  ']],
    ['ls # list; rm x\npwd', ['ls  ', 'pwd']], ['# "first\nls', [' ', 'ls'].slice(1)], ['ls a#b', ['ls a#b']], ['ls;#x', ['ls']], ['ls \u00a0#x; pwd', ['ls \u00a0#x', ' pwd']],
    ['git show HEAD@{1} v1^{commit}', ['git show HEAD@{1} v1^{commit}']],
    // find knows brackets, which are only words behind a \. What it may start stands for its -ls, which prints such lines too
    ['find . \\( -name a -o -name b \\) -print', ["find . '(' -name a -o -name b ')' -print"]], ['find . -exec wc -l {} + | sort', ['find . -ls ', ' sort']], ['find a -exec ls -l -h {} \\;; ls', ['find a -ls', ' ls']],
    ['', []], [' \t\n', []],
  ];
  for (const [script, commands] of parts) assert.deepEqual(pipesIn(script).pipes.flat(), commands, script);

  const signs: [script: string, sign: string][] = [
    ['ls $HOME', '$'], ['ls "$HOME"', '$'], ['ls "a $(id)"', '$'], ['ls `id`', '`'], ['ls "`id`"', '`'], ['(ls)', '('], ['{ ls; }', '{'], ['ls a{b,c}', '{'], ['ls {a}', '{'], ['ls }', '}'], ['ls )', ')'], ['ls \\\nx', '\\'], ['ls a\\ b', '\\'], ['ls "a\\"b"', '\\'], ['ls "a\\$b"', '\\'],
    ['ls > x', '>'], ['ls 2> x', '>'], ['ls >> x', '>'], ['ls 2>&1x', '>'], ['ls >/dev/nullx', '>'], ['ls > /dev/null/../x', '>'], ['ls x2>/dev/null', '>'], ['ls 3>&1', '>'], ['cat < x', '<'], ['cat <<E', '<'], ['ls & rm x', '&'], ['ls &> x', '&'],
    ["ls 'a", "'"], ['ls "a', '"'], ["ls 'a\nb'", "'"], ['ls "a\nb"', '"'], ['ls\r\npwd', '\r'], ['git show HEAD@{a b}', '{'],
    ['find . -exec cat {} +', '{'], ['find . -exec wc -l x {} +', '{'], ['find . -exec wc --files0-from=x {} +', '{'], ['find . -exec wc -l {} +x', '{'], ['find . -execdir wc -l {} +', '{'], ['find . -exec wc -l {} + -exec rm {} +', '{'], ['grep -exec wc {} + x', '{'], ['find . -exec rm x \\;', '\\'], ['cat \\*', '\\'],
  ];
  for (const [script, sign] of signs) assert.deepEqual(pipesIn(script), { pipes: [], sign }, script);
});

const how = { shell: 'powershell' as const, signal: new AbortController().signal };
const rate = (script: string, over = {}): Promise<Rating> => rateScript(script, { ...place(false), realPath: () => undefined, ...over }, how);

test('for sh, commands that only read may stand one after another or in a pipe. The first other one is named', async () => {
  for (const c of ['cat README.md | head -5', 'git status && git log --oneline -5', 'ls -la; echo "---"; cat package.json 2>/dev/null || echo "no package.json"', 'find . -name "*.ts" | sort | uniq -c | wc -l', '# all\ngit branch -a\ngit remote -v 2>&1', 'ls 2>&1']) {
    assert.deepEqual(await rate(c), { verdict: 'readonly', changing: [], unknown: [], outside: [] }, c);
  }
  const { unknown } = await rate('ls; rm -r x; cat .env; git push; tail -f app.log; find . -delete');
  assert.deepEqual(unknown, ['rm -r x', 'cat .env (.env may contain secrets)', 'git push', 'tail -f app.log ("tail" is on the list of safe commands, but not with "-f")', 'find . -delete ("find" is on the list of safe commands, but not with "-delete")']);
  // a word of the shell is no command of the list
  for (const c of ['if ls; then ls; fi', 'while ls; do ls; done', '! ls', 'exec ls', 'eval ls', 'PATH=. ls', 'time ls', '. ./x', 'sh -c ls', 'cd .. && ls']) assert.equal((await rate(c)).verdict, 'unknown', c);
  // what can't be taken apart says why, and a character that doesn't show comes first
  assert.match((await rate('ls $(id)')).problem ?? '', /^"\$" can do more in sh than AutomCode can follow/);
  assert.match((await rate('ls\u00a0;\u202e x')).problem ?? '', /doesn't show \(U\+202E\)/);
  assert.match((await rate('ls \u00a0; pwd')).unknown[0], /outside plain ASCII/, 'sh takes such a space for a part of a name');
});

test('for sh, wc may count what a find names, and xargs gets no other words', async () => {
  for (const c of ['find src -type f | xargs wc -l', 'find . -type f \\( -name "*.js" -o -name "*.md" \\) -not -path "./node_modules/*" | sort | xargs wc -l | sort -rn | head -5', 'find . -print0 | xargs -0 wc -lc', 'find . -type f | sort -r | head -20 | xargs wc -l', 'ls; find . -name "*.ts" -exec wc -l {} + | sort -n']) {
    assert.deepEqual((await rate(c)).unknown, [], c);
  }
  // each of these can bring a word that wc takes for an option, such as --files0-from=.env
  for (const c of ['echo x', 'git ls-files', 'cat list', 'ls', 'find . -printf %f', 'find . -type f "-printf" %f', 'find .\t-ls', 'find . -exec ls {} +', 'find . | head list', 'find . | sort -n 20', 'find . | tail -c18', 'find . | grep -v x', 'find . | cat list', 'find . | xargs wc -l', 'find . |\n', 'find .;', 'find . ||', 'ls |']) {
    assert.deepEqual((await rate(`${c}${/[\n;|]$/.test(c) ? '' : ' |'} xargs wc -l`)).unknown, ['xargs wc -l (it can get other words than paths)'], c);
  }
  assert.deepEqual((await rate('find . | xargs cat')).unknown, ['xargs cat']);
  // a wildcard behind a link goes where the link leads
  const outside = path.resolve('/elsewhere');
  const realPath = (p: string): string | undefined => (/docs\/?$/.test(p) ? outside : undefined);
  assert.deepEqual((await rate('ls docs/*; wc -l src/*.js', { realPath })).outside, [outside]);
  assert.match(classifyCommand('ls docs/*', policy, { ...place(false), realPath }).reason, /outside the focus/);
});

test('nobody looks closer at a very long line or script, so VS Code stays quick', async () => {
  let asked = 0;
  const namelessContent = ([name]: readonly string[]): undefined => void (asked += name === 'git' ? 1 : 0);
  const git = (n: number): string => Array.from({ length: n }, (_, i) => `git show HEAD~${i}`).join('; ');
  const long = [git(21), `ls ${'src '.repeat(2000)}`, 'ls;'.repeat(2000), `ls ${'src,'.repeat(2000)}src`, `ls${' | sort'.repeat(2000)}`, `ls ${'.'.repeat(20_000)}`];
  for (const windows of [true, false]) {
    const at = { ...place(windows), namelessContent };
    for (const c of long) {
      assert.equal((await rate(c, at)).problem, 'It is too long to check.', c.slice(0, 40));
      for (const check of [classifyCommand(c, policy, at), classifyDiagCommand(c, at)]) assert.equal(check.reason, 'Needs your OK: it is too long to check.', c.slice(0, 40));
    }
    assert.equal(besideOwn('npm test; '.repeat(1000) + 'npm test', { ...policy, safe: ['npm test'] }, at), undefined);
    assert.equal(classifyCommand(`ls ${'src '.repeat(1900)}`, policy, at).safe, true);
  }
  assert.equal(asked, 0, 'Git too stays out of it');
  assert.equal((await rate(git(20), { namelessContent })).verdict, 'readonly');
  assert.equal(asked, 20);
});

test('a cd to the folder where the command runs anyway is left out, and every other one stays', () => {
  const at = path.resolve('/work/my project');
  for (const c of [`cd "${at}" && npm test`, `cd '${at}'; npm test`, 'cd . && npm test', `Set-Location "${at}"\nnpm test`, ` cd   "${at}${path.sep}"  &&  npm test `, 'CD ./ ;npm test']) assert.equal(withoutCd(c, at), 'npm test', c);
  for (const c of ['cd src && ls', 'cd .. && ls', `cd ${at} && ls`, `cd "${at}" || ls`, `cd "${at}" | ls`, `cd "${at}"`, `cd "${at}";`, `cd "${at}" x; ls`, 'cd "$HOME"; ls', 'cd; ls', 'cd - && ls', 'cdx . && ls', 'ls; cd . && ls', '']) assert.equal(withoutCd(c, at), c, c);
});

test('for sh, files outside the focus and notes that stay in the network ask', async () => {
  assert.deepEqual((await rate('cat /etc/hosts; ls /etc; cat ../x')).outside, ['/etc/hosts', '/etc', '../x'].map((p) => path.resolve(base, p)));
  // a script of Diag looks at the whole PC. What is in a file still counts
  assert.deepEqual((await rate('ls /etc; du -sh /var; df -h /; cat /etc/hosts; find / -name x; wc -l /etc/passwd', { everywhere: true })).outside, [path.resolve('/etc/hosts')]);
  assert.match((await rate('git log -- /etc/x', { everywhere: true })).unknown[0], /outside the focus/, 'Git stays where it runs');
  const notes = path.join(base, 'notes');
  const guards = (p: string, real = p): boolean => isInside(real, notes);
  assert.deepEqual((await rate('ls; cat notes/a.md; ls link', { guards, realPath: (p: string) => (p.endsWith('link') ? notes : undefined) })).unknown, ['cat notes/a.md (notes there stay in your network)', 'ls link (notes there stay in your network)']);
  // docs leads to a folder in there, so docs/.. is the one with the notes
  const realPath = (p: string): string | undefined => (p === `${base}/docs/..` ? notes : undefined);
  assert.deepEqual((await rate('ls docs/..', { guards, realPath, everywhere: true })).unknown, ['ls docs/.. (notes there stay in your network)']);
  const atHome = (p: string, real = p): boolean => isInside(real, path.join(homedir(), 'notes'));
  assert.deepEqual((await rate('cat ~/notes/a.md', { guards: atHome })).unknown, ['cat ~/notes/a.md (notes there stay in your network)']);
});

test('Git in a line of several commands reads the files of a project that is opened through a link', async () => {
  const [link, real] = [path.join(base, 'link'), path.join(base, 'real')];
  const more = path.join(base, 'more', 'app.ts');
  const realPath = (p: string): string => (p.endsWith('out.ts') ? more : isInside(p, link) ? path.join(real, path.relative(link, p)) : p);
  const at = { base: link, realPath, inside: (p: string) => isInside(p, link) || isInside(p, real) || p === more, windows: false };
  const rated = async (c: string): Promise<string> => (await rateScript(c, at, { shell: 'powershell', signal: new AbortController().signal })).verdict;
  assert.equal(await rated('git log --oneline -3 -- src/app.ts; git blame src/app.ts'), 'readonly');
  assert.equal(await rated('git log --oneline -3; git blame src/out.ts'), 'unknown', 'another folder of the focus, where nobody looked at the settings of Git');
});

test("in Build, a chain follows the user's lists: what is denied there asks, and so does the system", async () => {
  const own = { safe: [...DEFAULT_SAFE_COMMANDS, 'npm test'], denied: [...DEFAULT_DENIED_COMMANDS, 'git log'] };
  const reason = async (c: string): Promise<string> => asVerdict(await rate(c, { policy: own }), classifyCommand(c, own, place(false))).reason;
  assert.equal(await reason('git status | head'), 'Safe: it only reads.');
  assert.equal(await reason('git status; git log'), 'Needs your OK: git log ("git log" always asks).');
  assert.equal(await reason('git status && npm test'), "Needs your OK: in a line like this, only commands that just read run without it, and npm test isn't one.");
  assert.equal(await reason('df -h; ls'), "Needs your OK: in a line like this, only commands that just read run without it, and df -h isn't one.");
  assert.equal(await reason('ls; cat /etc/hosts'), `Needs your OK: ${path.resolve('/etc/hosts')} is outside the focus.`);
  // alone, or when it can't be taken apart, the reason of the single command stays
  assert.equal(await reason('npm run build'), 'Needs your OK: "npm" isn\'t on the list of safe commands.');
  assert.equal(await reason('ls $HOME'), 'Needs your OK: contains "$", which sh reads in its own way.');
});

test("in Diag, the user's own denied entries ask too, alone and in a chain. The ones it comes with don't", async () => {
  const both = async (denied: readonly string[]): Promise<unknown[]> => {
    const policy = diagPolicyOf({ safe: [], denied });
    const { verdict, unknown } = await rate('journalctl -u ssh -n 20; docker ps | head', { policy });
    return [classifyDiagCommand('docker ps', place(false), policy).reason, verdict, unknown];
  };
  assert.deepEqual(await both(DEFAULT_DENIED_COMMANDS), [classifyDiagCommand('docker ps', place(false)).reason, 'readonly', []]);
  assert.deepEqual(await both([...DEFAULT_DENIED_COMMANDS, 'docker']), ['Needs your OK: "docker" always asks.', 'unknown', ['docker ps ("docker" always asks)']]);
});

test("entries of the user's own count in a line too, one after another or one with filters behind it", async () => {
  const moves = ['cd', 'chdir', 'sl', 'Set-Location', 'pushd', 'Push-Location', 'popd', 'Pop-Location'];
  const own = { safe: [...DEFAULT_SAFE_COMMANDS, 'npm test', 'npm run build', ...moves, 'git fetch', 'npx tsc'], denied: DEFAULT_DENIED_COMMANDS };
  for (const windows of [true, false]) {
    const left = (c: string): string | undefined => besideOwn(c, own, place(windows));
    for (const c of ['npm test 2>&1', 'npm run build; npm test', 'npm run build && npm test -- --watch=false 2>&1', 'npm test || npm run build', 'npm run build 2>&1\nnpm test', 'npm run build 2>&1 \r\nnpm test', 'npx tsc --noEmit 2>&1', 'npm run build; npm test -- -t "adds two" 2>&1']) assert.equal(left(c), '', c);
    // the check of scripts looks at the filters
    assert.equal(left('npm test 2>&1 | tail -40'), 'hostname | tail -40');
    assert.equal(left('npm test -- greet | grep -E "fail|pass" | rm x'), 'hostname | grep -E "fail|pass" | rm x');
    assert.equal(left('npm run build | npm test'), 'hostname | npm test');
    assert.equal(left('npm test -- -t "adds two" | tail -40'), 'hostname | tail -40');
    for (const c of [
      // nothing is piped into one, and it keeps the rules that it has alone
      'echo x | npm test', 'npm test .env | tail', 'npm test ../x | tail', 'npm test --output=x 2>&1', 'npm test > x', 'npm test 2>x | tail', 'npm test & npm run build', 'npm tests | tail', 'npm install; npm test', 'npx vite | tail', 'X=1 npm test | tail', 'npm test $(id) | tail', 'npm test *.js | tail',
      // Git would need its settings, also when the list has the command
      'npm test; git status', 'git fetch 2>&1', 'npm test | git diff', 'git fetch | tail', 'npm test | g"i"t diff', "npm test | 'git' diff", 'npm test | g`it diff',
      // behind it, a name can mean another file by now
      'cd web; cat config', ...moves.map((name) => `${name} web; npm test`), 'cd web && npm test -- config', 'cd web', 'popd; npm test -- config', 'npm test; ls', 'ls; npm test', 'npm test | tail; cat x', 'npm test | tail && cat x', 'npm test | tail\ncat x', 'npm test | cat a/b', 'npm test | cat a\\b', 'npm test | tail & cat x', 'npm test || cat x',
      // a quote goes on behind the sign, so sh runs one command there, with words that would ask
      'npm test "a | cat x"', "npm test 'a | tail", 'npm test "a; npm test | cat x"', 'npm test "; npm test " --prefix ../x', "npm test '; npm test ' .env", 'npm test "&& npm test " --output=x', 'npm "--foo=x; npm test" publish', 'npm test "\nnpm test " ~/x', `npm test "'; npm test '" ../x`, 'npm test "a" "; npm test " .env',
      // for sh, such a space belongs to the word
      'npm test x\u00a0| tail', 'npm run build\u00a0; npm test', 'npm test\u00a02>&1',
      '', ';', 'npm test |', 'ls',
    ]) assert.equal(left(c), undefined, c);
  }
  for (const [c, unknown] of [['hostname | tail -40', []], ['hostname | npm test', ['npm test']], ['hostname | rm x', ['rm x']]] as const) assert.deepEqual((await rate(c, { policy: own })).unknown, unknown, c);
  // what Get-Process prints has the environment of each program, also behind an entry for it
  const both = { safe: [...own.safe, 'Get-Process', 'gps', 'ps'], denied: DEFAULT_DENIED_COMMANDS };
  for (const c of ['Get-Process | Select-Object StartInfo', 'gps | fl *', 'ps; npm test']) assert.equal(besideOwn(c, both, place(true)), undefined, c);
  assert.equal(besideOwn('ps | grep node', both, place(false)), 'hostname | grep node');
  // the tools don't say which system it is
  assert.equal(besideOwn('ps; npm test', both, { ...place(true), windows: undefined }), process.platform === 'win32' ? undefined : '');
});

test("filters of PowerShell count behind an entry of the user's own", { skip: process.platform !== 'win32' }, async () => {
  const own = { safe: [...DEFAULT_SAFE_COMMANDS, 'npm test'], denied: DEFAULT_DENIED_COMMANDS };
  const at = { base: process.cwd(), inside: () => true, realPath: () => undefined, windows: true, policy: own };
  const checked = async (c: string): Promise<string[]> => {
    const { verdict, unknown, changing } = await rateScript(besideOwn(c, own, at) ?? c, at, { shell: 'powershell', signal: new AbortController().signal });
    return verdict === 'readonly' ? [] : [...unknown, ...changing];
  };
  for (const c of ['npm test 2>&1 | Select-String fail', "npm test 2>&1 | Select-String -Pattern 'fail|error' -Context 2,3 | Select-Object -Last 40", 'npm test | Select-Object -Last 20', 'npm test 2>&1 | Out-String', "npm test | Where-Object { $_ -match 'fail' } | Measure-Object"]) assert.deepEqual(await checked(c), [], c);
  for (const c of ['npm test | Set-Content x', 'npm test | Select-String fail | Out-File x', 'npm test | ForEach-Object { Remove-Item x }']) assert.notDeepEqual(await checked(c), [], c);
});

test('outside Windows, the commands that Diag suggests run in Auto without a card', async () => {
  const asks: string[] = [];
  for (const family of ['linux', 'macos', 'unix'] as const) {
    for (const c of Object.values(COMMANDS[family]).flatMap((line) => line.replaceAll('NAME', 'ssh').split('; '))) {
      if ((await rate(c, { everywhere: true })).verdict !== 'readonly') asks.push(c);
    }
  }
  // these show how programs were started, their environment, or what they wrote
  assert.deepEqual(asks, ['systemctl status ssh --no-pager', 'docker logs --tail 50 ssh', 'launchctl print system/LABEL', 'ps -A | head -n 15']);
});
