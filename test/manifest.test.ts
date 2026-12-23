import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';

interface Manifest {
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
    configuration: { properties: Record<string, { default?: unknown; scope?: string }> };
  };
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const props = pkg.contributes.configuration.properties;

test('the default command lists in package.json match the code', () => {
  assert.deepEqual(props['automcode.auto.safeCommands'].default, DEFAULT_SAFE_COMMANDS);
  assert.deepEqual(props['automcode.auto.deniedCommands'].default, DEFAULT_DENIED_COMMANDS);
});

test('settings that could widen access are machine-scoped, so a workspace cannot set them', () => {
  for (const key of ['servers', 'server.url', 'server.apiStyle', 'network.allowedHosts', 'auto.scope', 'auto.safeCommands', 'auto.deniedCommands', 'exec.shell']) {
    assert.equal(props[`automcode.${key}`]?.scope, 'machine', key);
  }
});

test('the server entry schema lists every field the code reads', () => {
  const items = (props['automcode.servers'] as { items?: { properties?: Record<string, unknown> } }).items;
  assert.deepEqual(Object.keys(items?.properties ?? {}).sort(), ['apiStyle', 'contextWindow', 'model', 'name', 'temperature', 'url']);
  const src = readFileSync('src/providers/servers.ts', 'utf8');
  for (const field of Object.keys(items?.properties ?? {})) assert.match(src, new RegExp(`o\\.${field}\\b`), field);
});

test('every contributed command is registered, and every menu entry is a command', () => {
  const src = readFileSync('src/extension.ts', 'utf8');
  const commands = pkg.contributes.commands.map((c) => c.command);
  for (const c of commands) assert.ok(src.includes(`registerCommand('${c}'`), c);
  for (const [menu, entries] of Object.entries(pkg.contributes.menus)) {
    for (const e of entries) assert.ok(commands.includes(e.command), `${menu}: ${e.command}`);
  }
});

test('Apply and Reject only show on a proposed change', () => {
  const scheme = /PROPOSED_SCHEME = '([\w-]+)'/.exec(readFileSync('src/ui/diffDocs.ts', 'utf8'))?.[1];
  assert.equal(scheme, 'automcode-proposed');
  for (const e of pkg.contributes.menus['editor/title']) assert.equal(e.when, `resourceScheme == ${scheme}`, e.command);
});

test('every setting the code reads is contributed', () => {
  const src = readFileSync('src/settings.ts', 'utf8');
  const keys = [...src.matchAll(/c\.get(?:<[^>]+>)?\('([\w.]+)'/g)].map((m) => `automcode.${m[1]}`);
  assert.ok(keys.length >= 15, `found ${keys.length}`);
  for (const key of keys) assert.ok(props[key], key);
});
