import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findProblems } from '../scripts/lib/network-scan.mjs';

/** The lines the scan reports for a source text, with the file's allowances. */
const lines = (src: string, allow: { network?: boolean; processes?: boolean } = {}): number[] =>
  findProblems(src, allow).map((p: { line: number }) => p.line);

test('a module, global or loader that connects or starts a process is reported where it is written', () => {
  // the forms the review reproduced: spacing, globalThis, templates, comments and line breaks that hid them
  const cases: [string, number][] = [
    ["import http from 'node:http';", 1],
    ['const r = await fetch(url);', 1],
    ["const f = globalThis['fetch']; f(url);", 1],
    ["const cp = require ('node:child_process');", 1],
    ["import{execSync}from'node:child_process'", 1],
    ["const d = require('dns');", 1],
    ['const mod = require(name);', 1],
    ["import('node:net').then(() => 0);", 1],
    ['createRequire(import.meta.url);', 1],
    ["process.binding('tcp_wrap');", 1],
    ["process.getBuiltinModule('net');", 1],
    ['new WebSocket("ws://x");', 1],
    ["module.require('https');", 1],
    ['/*\n*/ fetch(x);', 2],
    ['// setup\rfetch(x);', 2],
    ['// setup\u2028fetch(x);', 2],
    ['const s = `${fetch(u)}`;', 1],
    ["const re = /'/; fetch(x);", 1],
  ];
  for (const [src, line] of cases) assert.deepEqual(lines(src), [line], src);
});

test('a template expression with braces is read as code', () => {
  assert.deepEqual(lines('const t = `a ${ {k: 1}.k } ${fetch(u)}`;'), [1]);
});

test('a division sign is not taken for the start of a regular expression', () => {
  assert.deepEqual(lines("const r = a / b; import h from 'node:http';"), [1]);
});

test('ordinary text, comments, strings and regular expressions are not reported', () => {
  const clean = [
    "const scheme = url.protocol === 'http:';",
    "const code = 'http';",
    "throw new ProviderError('x', 'http', 500);",
    "const net = 'netflix';",
    '// import http from "node:http"',
    '/* fetch(url) */ const a = 1;',
    'const s = "fetch(url)";',
    'const re = /fetch\\(/;',
    'const avg = total / count; const note = "/* not a comment";',
  ];
  for (const src of clean) assert.deepEqual(lines(src), [], src);
});

test('the network guard may connect and run may start processes, nothing else', () => {
  assert.deepEqual(lines("const r = await fetch(url); import http from 'node:http';", { network: true }), []);
  assert.deepEqual(lines("import { spawn } from 'node:child_process';", { processes: true }), []);
  assert.deepEqual(lines("import { spawn } from 'node:child_process';"), [1]);
});
