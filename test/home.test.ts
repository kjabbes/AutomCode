import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { defaultModeText, modeFile, systemPrompt } from '../src/agent/prompts';
import { toolsFor } from '../src/agent/tools';
import { textToolPrompt } from '../src/agent/toolText';
import { IS_WINDOWS } from '../src/context/paths';
import { cacheFolder, homeFolder, problemsFile, projectFolder, scriptsFolder, skillsFolder } from '../src/home';
import { MODES } from '../src/shared/protocol';
import { defaultFiles, installDefaults } from '../src/skills/defaults';
import { readMode, scanSkills } from '../src/skills/skills';

const temps: string[] = [];
after(async () => {
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-home-'));
  temps.push(dir);
  return dir;
}

// ---------- the layout ----------

test('everything is in one folder: what every project uses, what one project has, and a cache', () => {
  const before = process.env.LOCALAPPDATA;
  try {
    process.env.LOCALAPPDATA = path.join(tmpdir(), 'local');
    assert.equal(homeFolder(), path.join(tmpdir(), 'local', '.automcode'));
    delete process.env.LOCALAPPDATA;
    assert.ok(homeFolder().endsWith(IS_WINDOWS ? '\\AppData\\Local\\.automcode' : '/.local/share/.automcode'), homeFolder());
  } finally {
    if (before !== undefined) process.env.LOCALAPPDATA = before;
  }
  const at = path.join(tmpdir(), 'home');
  assert.deepEqual([skillsFolder(at), cacheFolder(at), scriptsFolder(at), problemsFile(at)], ['skills', 'cache', path.join('cache', 'scripts'), path.join('cache', 'logs', 'problems.log')].map((p) => path.join(at, p)));
});

test('a project has a folder with its name, and shares it with no other project of that name', () => {
  const at = (project?: string): string => path.relative(path.join(tmpdir(), 'projects'), projectFolder(tmpdir(), project));
  const web = path.join(tmpdir(), 'a', 'web');
  assert.match(at(web), /^web-[0-9a-f]{6}$/);
  assert.equal(at(web + path.sep), at(web));
  assert.notEqual(at(path.join(tmpdir(), 'b', 'web')), at(web));
  assert.equal(at(), 'no-project');
  if (!IS_WINDOWS) return;
  assert.equal(at('c:\\Dev\\web').slice(-6), at('C:\\dev\\web').slice(-6), 'VS Code writes the drive in either case');
  assert.match(at('D:\\'), /^D-[0-9a-f]{6}$/);
});

// ---------- the default files ----------

test('a default file is written, renewed by an update, kept once the user changed it, and back after it was deleted', async () => {
  const folder = path.join(await tempDir(), 'skills');
  const read = (rel: string): Promise<string> => readFile(path.join(folder, rel), 'utf8');
  await installDefaults(folder, new Map([['a/SKILL.md', 'A1'], ['a/references/x.md', 'X1'], ['b/SKILL.md', 'B1']]));
  assert.deepEqual([await read('a/SKILL.md'), await read('a/references/x.md'), await read('b/SKILL.md')], ['A1', 'X1', 'B1']);

  await writeFile(path.join(folder, 'b', 'SKILL.md'), 'mine');
  const update = new Map([['a/SKILL.md', 'A2'], ['a/references/x.md', 'X1'], ['b/SKILL.md', 'B2'], ['c/SKILL.md', 'C2']]);
  await installDefaults(folder, update);
  assert.deepEqual([await read('a/SKILL.md'), await read('b/SKILL.md'), await read('c/SKILL.md')], ['A2', 'mine', 'C2']);

  await rm(path.join(folder, 'a'), { recursive: true });
  await rm(path.join(folder, 'b'), { recursive: true });
  await installDefaults(folder, update);
  assert.deepEqual([await read('a/SKILL.md'), await read('b/SKILL.md')], ['A2', 'B2']);
  assert.deepEqual((await readdir(folder)).sort(), ['.defaults.json', 'a', 'b', 'c'], 'nothing is left behind');
});

test('a skill of the user with the name of a new default one stays, also when the notes are lost or broken', async () => {
  const folder = await tempDir();
  await mkdir(path.join(folder, 'a'));
  await writeFile(path.join(folder, 'a', 'SKILL.md'), 'mine');
  for (const notes of ['', 'no JSON', '[]', 'null']) {
    await writeFile(path.join(folder, '.defaults.json'), notes);
    await installDefaults(folder, new Map([['a/SKILL.md', 'A1']]));
    assert.equal(await readFile(path.join(folder, 'a', 'SKILL.md'), 'utf8'), 'mine', notes);
  }
});

test('the defaults are the modes and every file of the skills that come with AutomCode', async () => {
  const files = await defaultFiles(path.resolve('examples/skills'));
  assert.deepEqual([...files.keys()].sort(), ['ask/SKILL.md', 'build/SKILL.md', 'diag/SKILL.md', 'plan/SKILL.md', 'windows-service-check/SKILL.md']);
  const folder = await tempDir();
  await installDefaults(folder, files);
  const { skills, problems } = await scanSkills(folder, true);
  assert.deepEqual([skills.map((s) => s.name), problems], [['windows-service-check'], []], 'the modes are no skills');
});

// ---------- a mode as a file ----------

test("a mode's file holds word for word what the model is told, and names the tools the code gives the mode", async () => {
  const folder = await tempDir();
  await installDefaults(folder, await defaultFiles());
  for (const mode of MODES) {
    assert.deepEqual(await readMode(folder, mode), defaultModeText(mode), mode);
    const file = modeFile(mode);
    const tools = toolsFor(mode);
    const native = systemPrompt({ mode, format: 'native', tools });
    assert.ok(file.includes(`\n# With tools\n\n${native}\n`), mode);
    const { commands } = defaultModeText(mode);
    assert.equal(Boolean(commands), mode === 'diag');
    assert.ok(file.endsWith(`\n# Without tools\n\n${systemPrompt({ mode, format: 'none', tools: [] })}\n${commands ? `\n# Commands for this PC\n\n${commands}\n` : ''}`), mode);
    assert.equal(systemPrompt({ mode, format: 'text', tools }), `${native}\n\n${textToolPrompt(tools)}`, 'a model without tool calls also gets the way to write them');
    assert.ok(file.includes(`\n# ${tools.join(', ')},\n`), mode);
  }
});

test("a mode's file can hold one text for both cases, and says why when it can't be used", async () => {
  const folder = await tempDir();
  const read = async (body: string, head = 'name: plan\ndescription: x') => {
    await mkdir(path.join(folder, 'plan'), { recursive: true });
    await writeFile(path.join(folder, 'plan', 'SKILL.md'), `---\n${head}\n---\n${body}`);
    return readMode(folder, 'plan');
  };
  assert.equal(await readMode(folder, 'plan'), undefined, 'no file');
  assert.deepEqual(await read('Plan it.\r\n\r\nIn steps.\r\n'), { tools: 'Plan it.\n\nIn steps.', none: 'Plan it.\n\nIn steps.' });
  assert.deepEqual(await read('\n## with tools\nA\n\n# Steps\nB\n\n## Without Tools\n\nC\n'), { tools: 'A\n\n# Steps\nB', none: 'C' });
  assert.deepEqual(await read('# With tools\n\nA\n\n# Without tools\n'), { tools: 'A', none: 'A' });
  assert.deepEqual(await read('# Commands for this PC\n- Disks: df -h\n\n# With tools\nA'), { tools: 'A', none: 'A', commands: '- Disks: df -h' }, 'in any order');
  assert.deepEqual(await read('A\n\n# Commands for this PC\n'), { tools: 'A', none: 'A' }, 'no commands');
  assert.deepEqual(await read('# With tools\n\n# Without tools\n\n'), { problem: 'no text below the frontmatter' });
  assert.deepEqual(await read('A', 'name: build\ndescription: x'), { problem: 'name "build" is not the folder name "plan"' });
  assert.deepEqual(await read('A', 'name: plan'), { problem: 'no description' });
  const long = await read('x'.repeat(20_000));
  assert.ok(long && 'tools' in long && long.tools.length < 16_100, 'capped like a skill');

  const elsewhere = await tempDir();
  await writeFile(path.join(elsewhere, 'SKILL.md'), '---\nname: ask\ndescription: x\n---\nA');
  await symlink(elsewhere, path.join(folder, 'ask'), 'junction');
  assert.match(JSON.stringify(await readMode(folder, 'ask')), /a link/);
});
