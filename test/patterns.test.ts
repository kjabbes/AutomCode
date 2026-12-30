import { test } from 'node:test';
import { looksLikePlan } from '../src/agent/prompts';
import { parseTextToolCalls } from '../src/agent/toolText';
import { realPathOrUndefined } from '../src/context/paths';
import { isAllAttached, isAllBrains } from '../src/context/place';
import { squeeze } from '../src/diag/output';
import { classifyDiagCommand, withoutCd } from '../src/exec/policy';
import { plainText } from '../src/exec/run';
import { pipesIn } from '../src/exec/sh';
import { htmlToText } from '../src/page/html';
import { maskSecretsKeepingLines } from '../src/secrets/filter';
import { takesNoTime } from './cpu';

// On a long row of the same characters, a search pattern can run for seconds, or forever. So can a function that reads the
// whole text again for each part of it. VS Code stands still meanwhile with all its extensions. Such a text can come from a
// model, a web page or a program. The rules that mask secrets have a test of their own (secrets.test.ts), and so have the
// tools (tools.test.ts) and the second brains (brains.test.ts).

const page = (html: string): unknown => htmlToText(html, 'https://example.com/');
const check = (command: string, windows: boolean): unknown => classifyDiagCommand(command, { base: '/work', inside: () => true, windows });

/** Each took between two seconds and a minute before it was changed, or would with a simpler pattern. */
const ROWS: [string, () => unknown][] = [
  // small models double the backslashes of a path with each new try
  ['backslashes in a path', () => isAllAttached(`${'\\'.repeat(30)}server`)],
  ['slashes in a path', () => isAllBrains(`${'/'.repeat(30)}server`)],
  ['empty lines in a reply', () => looksLikePlan('\n'.repeat(60_000))],
  ['blocks of JSON in a reply', () => parseTextToolCalls('```json\n{"status": "ok"}\n```\n'.repeat(500))],
  ['spaces in <pre>', () => page(`<pre>a${' '.repeat(80_000)}b</pre>`)],
  ['paragraphs of a page', () => page(`<p>${'text '.repeat(10)}</p>`.repeat(40_000))],
  ['rows of a table without end tags', () => page(`<table>${'<tr><td>name<td>value'.repeat(20_000)}</table>`)],
  ['paragraphs and line breaks in a table', () => ['<p>text</p>', '<br>', '<td>', '<td><p>text', '<table><tr><td><p>'].map((row) => page(`<table><tr><td>name<td>${row.repeat(30_000)}</table>`))],
  ['cells over many rows and columns', () => page(`<table>${`<tr>${'<td colspan=20 rowspan=1000>text'.repeat(100)}${'<tr><td>b'.repeat(999)}`.repeat(20)}</table>`)],
  ['links in a paragraph', () => page('<a href="/page">link</a> '.repeat(30_000))],
  ['end tags without a >', () => page('</a '.repeat(30_000))],
  ['spaces in the output of a script', () => squeeze(`a${' '.repeat(60_000)}b`)],
  ['colons in a command', () => check(`git log --grep="${'a:'.repeat(9_900)}"`, true)],
  ['brackets in a command', () => check(`git log --grep="${')'.repeat(19_900)}"`, false)],
  ['options in a command', () => check(`git log ${'-q '.repeat(1_990)}`, true)],
  ['columns of ps', () => check(`ps -eo ${'statetime'.repeat(40)}x`, false)],
  ['files in a command', () => [true, false].map((windows) => classifyDiagCommand(`type ${'package.json '.repeat(1_500)}`, { base: process.cwd(), inside: () => true, realPath: realPathOrUndefined, windows }))],
  ['spaces in a command', () => check(`ls${' '.repeat(19_900)}x`, false)],
  ['quotes and signs in a script for sh', () => ['""', '"a" ', "'", ' #', ' >/dev/null', '> ', '1>&2;', '@{1}', '| ls ', ' -exec wc', ' -exec wc -l', ' -exec ls {} +', '\\('].map((row) => pipesIn(`find . ${row.repeat(Math.ceil(19_900 / row.length))}x`))],
  ['the start of a command', () => ['\n', ' ', ' ;', '"', 'a'].map((row) => withoutCd(`cd ${row.repeat(100_000)}x`, '/work'))],
  // the rules that mask secrets look at each cell of a table (test/secrets.test.ts has more of them)
  ['spaces in a cell of a table', () => maskSecretsKeepingLines(`a | x${' '.repeat(100_000)}y | b`)],
  ['line ends in the output of a program', () => plainText(`${'\r'.repeat(100_000)}${'\0'.repeat(100_000)}${'a\0'.repeat(50_000)}`)],
];

for (const [name, run] of ROWS) {
  test(`a long text is read in no time: ${name}`, () => takesNoTime(run));
}
