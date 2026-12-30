import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { readOnlyForms } from '../src/exec/reads';
import { loadSkill, scanSkills } from '../src/skills/skills';

/** The documents users read, against the code: what they name must exist, and what they show must work. */
const read = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const manifest = JSON.parse(read('package.json'));
/** The groups of the Settings editor. */
const groups: { title: string; order: number; properties: Record<string, { type: string }> }[] = manifest.contributes.configuration;
const settings: Record<string, { type: string }> = Object.assign({}, ...groups.map((g) => g.properties));
const commands: { command: string; category?: string; title: string }[] = manifest.contributes.commands;
/** GitHub's anchor of each heading. */
const anchors = (file: string): Set<string> => {
  const headings = [...read(file).replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#+ (.+)$/gm)];
  return new Set(headings.map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')));
};

test('every default skill can be used and is in the .vsix', async () => {
  const { skills, problems } = await scanSkills(path.resolve('examples/skills'));
  assert.deepEqual(problems, []);
  assert.ok(skills.length > 0);
  // the later line wins in .vscodeignore, as in .gitignore
  const ignored = read('.vscodeignore').split('\n');
  assert.ok(ignored.indexOf('!examples/skills/**') > ignored.indexOf('examples/**'));
  assert.match(read('src/extension.ts'), /defaultSkills: vscode\.Uri\.joinPath\(context\.extensionUri, 'examples', 'skills'\)\.fsPath/);
});

test('the skill that comes with AutomCode loads, and so does the one that the README shows', async () => {
  const skill = await loadSkill(path.resolve('examples/skills/windows-service-check'), 'windows-service-check');
  assert.ok('name' in skill, JSON.stringify(skill));
  assert.match(skill.description, /^Find out why a Windows service stopped or doesn't start\. Use when /);
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-docs-'));
  try {
    await writeFile(path.join(dir, 'SKILL.md'), /^```markdown\n([\s\S]*?)^```$/m.exec(read('README.md'))?.[1] ?? '');
    const shown = await loadSkill(dir, 'code-review');
    assert.ok('name' in shown, JSON.stringify(shown));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the index of the README has every section, and every feature says how to set it up', () => {
  const text = read('README.md');
  const index = text.split('\n## Index\n')[1].split('\n## ')[0];
  const listed = [...index.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(listed.sort(), [...anchors('README.md')].filter((a) => a !== 'automcode' && a !== 'index').sort());
  // GitHub, the Marketplace and VS Code make the same anchor only of plain words
  for (const [, heading] of text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#+ (.+)$/gm)) assert.match(heading, /^[\w -]+$/);
  // the last part, Help, has no features; a section with parts of its own says it in each of them
  const sections = text.split('\n## Help\n')[0].split(/^### /m).slice(1).map((s) => s.split(/^#### /m));
  const features = sections.flatMap((parts) => (parts.length > 1 ? parts.slice(1) : parts));
  assert.ok(features.length > 20);
  for (const feature of features) assert.match(feature, /^\*\*Set up/m, feature.split('\n')[0]);
});

test('every setting and command that the documents name exists', () => {
  const known = new Set([...Object.keys(settings), ...commands.map((c) => c.command)]);
  const titles = new Set(commands.map((c) => `${c.category}: ${c.title}`));
  for (const [file, least] of [['README.md', 5], ['GUIDE.md', 5], ['DEVELOPMENT.md', 1]] as const) {
    const text = read(file);
    const names = [...text.matchAll(/(?<![\w.])automcode\.[\w.]*\w/g)].map((m) => m[0]);
    assert.ok(names.length > least, file);
    for (const name of names) assert.ok(known.has(name), `${file}: ${name}`);
    for (const [, title] of text.matchAll(/\*\*(AutomCode: [^*]+)\*\*/g)) assert.ok(titles.has(title), `${file}: ${title}`);
  }
});

test('the guide lists every setting, in the groups that VS Code shows', () => {
  const parts = read('GUIDE.md').split('\n## 9. Settings\n')[1].split(/^### /m).slice(1);
  const listed = parts.map((part) => [part.split('\n')[0], [...part.matchAll(/^\| `([\w.]+)` \|/gm)].map((m) => `automcode.${m[1]}`)]);
  assert.deepEqual(listed, groups.map((g) => [g.title, Object.keys(g.properties)]));
  assert.deepEqual(groups.map((g) => g.order), groups.map((_, i) => i + 1));
  assert.equal(groups.flatMap((g) => Object.keys(g.properties)).length, Object.keys(settings).length, 'each one is in one group');
});

test('the README, the guide and the changelog name the version of the package', () => {
  const { version } = manifest;
  for (const file of ['README.md', 'GUIDE.md']) {
    assert.deepEqual([...read(file).matchAll(/current version is (\d+\.\d+\.\d+)/g)].map((m) => m[1]), [version], file);
  }
  assert.ok(read('CHANGELOG.md').includes(`\n## ${version}\n`), 'CHANGELOG.md');
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual([lock.version, lock.packages[''].version], [version, version], 'package-lock.json');
});

test('the settings in the README and the guide can be pasted as they are', () => {
  const kind = (v: unknown): string => (Array.isArray(v) ? 'array' : typeof v);
  for (const file of ['README.md', 'GUIDE.md']) {
    const snippets = [...read(file).matchAll(/^```jsonc\n([\s\S]*?)^```/gm)].map((m) => m[1].replace(/^\/\/.*$/gm, ''));
    assert.ok(snippets.length > 0, file);
    for (const snippet of snippets) {
      for (const [name, value] of Object.entries(JSON.parse(`{${snippet}}`))) assert.equal(kind(value), settings[name]?.type, `${file}: ${name}`);
    }
  }
  // the list replaces the built-in one, so the snippet must not lose any of its commands
  const auto = /"automcode\.auto\.safeCommands": (\[[^\]]*\])/.exec(read('GUIDE.md'))?.[1] ?? '[]';
  assert.deepEqual(JSON.parse(auto), [...DEFAULT_SAFE_COMMANDS, 'npm test']);
});

test('the guide names every command that Auto runs by itself, for each system', () => {
  const [all, windows, sh] = [...read('GUIDE.md').matchAll(/^\| (?:All|Windows|macOS and Linux) \| (`.*) \|$/gm)].map((row) => [...row[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  // git branch --merged is a form of git branch
  const names = (onWindows: boolean): string[] => [...new Set(Object.keys(readOnlyForms(onWindows)).map((s) => s.replace(/^(git [a-z-]+(?: [a-z-]+)?) -.*$/, '$1')))];
  assert.deepEqual([...all, ...sh].sort(), names(false).sort());
  assert.deepEqual(names(true).filter((n) => ![...all, ...windows].includes(n)), []);
});

test('links between the documents lead to a file and a heading that exist', () => {
  for (const file of ['README.md', 'GUIDE.md', 'DEVELOPMENT.md', 'ARCHITECTURE.md', 'HISTORY.md', 'RESEARCH.md', 'CHANGELOG.md']) {
    for (const [, target] of read(file).matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
      const [to, anchor] = target.split('#');
      assert.ok(!to || existsSync(to), `${file}: ${target}`);
      if (anchor) assert.ok(anchors(to || file).has(anchor), `${file}: ${target}`);
    }
  }
});

test('every entry of HISTORY.md that a comment names is there, and section 22 of ARCHITECTURE.md gets no new one', () => {
  const history = read('HISTORY.md');
  const files = ['src', 'webview', 'scripts', 'test'].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((file) => `${dir}/${file}`));
  // the trees in ARCHITECTURE.md name entries like a comment does, because a link doesn't work there
  for (const file of ['ARCHITECTURE.md', ...files.filter((f) => /\.(?:ts|mjs)$/.test(f))]) {
    for (const [, entry] of read(file).matchAll(/HISTORY\.md,[\s/*]+"([^"]+)"/g)) assert.ok(history.includes(`\n### ${entry} (`), `${file}: ${entry}`);
  }
  assert.doesNotMatch(read('ARCHITECTURE.md').split('\n## 22. ')[1].split('\n## ')[0], /^###/m, 'a new entry goes to the end of HISTORY.md');
});

test('the package leaves out the examples, the sources and the tests', () => {
  const ignored = new Set(read('.vscodeignore').split('\n'));
  for (const line of ['examples/**', 'src/**', 'webview/**', 'test/**', 'out/**', 'scripts/**', 'node_modules/**', 'ARCHITECTURE.md', 'DEVELOPMENT.md', 'HISTORY.md', 'RESEARCH.md']) assert.ok(ignored.has(line), line);
  // VS Code loads the README's pictures from GitHub
  const pictures = [...read('README.md').matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(pictures.length > 1);
  for (const picture of pictures) assert.ok(ignored.has(picture), picture);
});
