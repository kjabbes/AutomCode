import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { readAppearance, readCacheDays, readLocation, readSettings, readWorkspace } from '../src/settings';
import { config, reset, workspace } from './fake/vscode';

beforeEach(() => reset());

test('a fresh install reads the defaults of package.json', () => {
  assert.deepEqual(readSettings(), {
    servers: [],
    serverUrl: '',
    apiStyle: 'auto',
    model: '',
    models: {},
    contextWindow: 32768,
    temperature: 0.2,
    timeoutSec: 120,
    allowedHosts: [],
    autoScope: 'editsAndSafeCommands',
    safeCommands: DEFAULT_SAFE_COMMANDS,
    deniedCommands: DEFAULT_DENIED_COMMANDS,
    shell: 'powershell',
    maxIterations: 25,
    suggestNextStep: true, diagnostics: false,
    transcriptsFolder: '',
    skillsFolder: '',
    brains: [],
    brainsOff: [],
    summaryModel: '',
    hiddenModels: [],
  });
  assert.deepEqual([readLocation(), readAppearance()], ['secondarySideBar', { look: 'claude', font: 'sans', nextStep: true }]);
});

test('values out of range or of the wrong kind never reach the session', () => {
  config.user = {
    'automcode.servers': 'https://llm.example.com',
    'automcode.server.apiStyle': 'soap',
    'automcode.models': { plan: ' gpu ', ask: 7, review: 'x', summary: 'small' },
    'automcode.contextWindow': 100,
    'automcode.temperature': 'warm',
    'automcode.timeoutSec': 99_999,
    'automcode.auto.scope': 'everything',
    'automcode.auto.safeCommands': ['npm test', '', 5],
    'automcode.agent.maxIterations': 3.7,
    'automcode.suggestNextStep': 'no',
    'automcode.location': 'panel',
  };
  const s = readSettings();
  assert.deepEqual(
    [s.servers, s.apiStyle, s.models, s.summaryModel, s.contextWindow, s.temperature, s.timeoutSec, s.autoScope, s.safeCommands, s.maxIterations, s.suggestNextStep, readAppearance().nextStep],
    [[], 'auto', { plan: 'gpu' }, 'small', 2048, 0.2, 3600, 'editsAndSafeCommands', ['npm test'], 4, true, true],
  );
  assert.equal(readLocation(), 'secondarySideBar');
});

test('the skills folder may start with ~; a relative path is no folder, so the chat asks for one', () => {
  const folder = (value: string): string => {
    config.user['automcode.skills.folder'] = value;
    return readSettings().skillsFolder;
  };
  assert.equal(folder('~/skills'), path.join(os.homedir(), 'skills'));
  const abs = path.join(os.tmpdir(), 'skills');
  assert.equal(folder(` ${abs} `), abs);
  assert.equal(folder('skills'), '');
});

test('the brains that are switched on, and those that are off, each folder once', () => {
  const dir = path.join(os.tmpdir(), 'homelab');
  config.user['automcode.brains'] = { [dir]: true, '~/kitchen': true, [path.join(os.tmpdir(), 'off')]: false, [`${dir}${path.sep}`]: true, 'no/full/path': true, '~/word': 'yes' };
  assert.deepEqual(readSettings().brains, [dir, path.join(os.homedir(), 'kitchen')]);
  assert.deepEqual(readSettings().brainsOff, [path.join(os.tmpdir(), 'off'), path.join(os.homedir(), 'word')]);
  for (const wrong of [[dir], dir, null, true]) {
    config.user['automcode.brains'] = wrong;
    assert.deepEqual([readSettings().brains, readSettings().brainsOff], [[], []]);
  }
});

test('the cache keeps things for days, weeks or months, and VS Code marks what AutomCode does not understand', () => {
  assert.equal(readCacheDays(), 14, 'two weeks, unless the user says something else');
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { contributes: { configuration: { properties: Record<string, { pattern: string }> } } };
  const pattern = new RegExp(manifest.contributes.configuration.properties['automcode.cache.keep'].pattern);
  const days = (value: unknown): number | undefined => {
    config.user['automcode.cache.keep'] = value;
    return readCacheDays();
  };
  for (const [value, expected] of Object.entries({ '1D': 1, '10D': 10, '2W': 14, '3M': 90, '3m': 90, '14:D': 14, '999M': 29_970 })) {
    assert.deepEqual([days(value), pattern.test(value)], [expected, true], value);
  }
  for (const wrong of ['', '0D', '14', 'W', '2 weeks', '1.5M', '-1D', '1000D', '2W 3M', '2WD']) {
    assert.deepEqual([days(wrong), pattern.test(wrong)], [undefined, false], wrong);
  }
  for (const wrong of [14, null, true, ['2W', '3M'], {}]) assert.equal(days(wrong), undefined, String(wrong));
});

test('the workspace: folders on disk, trust, hidden files and the line ending of new files', () => {
  const root = path.join(os.tmpdir(), 'app');
  reset(root);
  workspace.isTrusted = false;
  config.workspace['files.exclude'] = { '**/.git': true, 'out': false };
  config.user['files.eol'] = '\n';
  assert.deepEqual(readWorkspace(), { roots: [root], trusted: false, excludes: ['**/.git'], newFileEol: '\n' });
});
