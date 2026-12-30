import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikePlan } from '../src/agent/prompts';
import { parseTextToolCalls } from '../src/agent/toolText';
import { validateCall } from '../src/agent/validate';
import { entryLink, localOnlyIn, withBreaks } from '../src/brains/brain';
import { notesIn, sameNote } from '../src/context/notes';
import { behindWildcard, pathProblem, realPathOrUndefined } from '../src/context/paths';
import { isAllAttached, isAllBrains } from '../src/context/place';
import { foundNothing, squeeze } from '../src/diag/output';
import { joinLines, tableLines } from '../src/documents/text';
import { parseXml } from '../src/documents/xml';
import { classifyDiagCommand, withoutCd } from '../src/exec/policy';
import { connectionProblem } from '../src/exec/remote';
import { plainText } from '../src/exec/run';
import { pipesIn } from '../src/exec/sh';
import { htmlToText } from '../src/page/html';
import { headingsOf } from '../src/page/page';
import { isSensitiveFile } from '../src/secrets/files';
import { maskSecretsKeepingLines } from '../src/secrets/filter';
import { renderMarkdown } from '../webview/markdown';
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
  ['the start of a line', () => ['\r', '\u2028', ' '].map((sign) => [looksLikePlan(sign.repeat(100_000)), localOnlyIn(sign.repeat(100_000)), foundNothing(`${sign.repeat(100_000)}x`)])],
  ['the end of a name', () => [' ', '.', ':'].map((sign) => [pathProblem(`a${sign.repeat(900)}b`, { windows: true }), isSensitiveFile(`a${sign.repeat(100_000)}b\n`), sameNote(`a${sign.repeat(100_000)}b`, 'a')])],
  ['a sign for any letters behind a long name', () => behindWildcard(`${'a'.repeat(100_000)}*b`, '.')],
  ['blanks in a list from the model', () => [' ', '\r'].map((sign) => validateCall('ask_user', { question: 'Which one?', options: `a${sign.repeat(100_000)}b` }, ['ask_user']))],
  ['empty lines before a connection breaks off', () => connectionProblem({ via: 'winrm', name: 'pc' }, { output: `${'\n'.repeat(100_000)}PSSessionStateBroken`, exitCode: 1, truncated: false, timedOut: false, stopped: false })],
  ['the end of a row in a document', () => [tableLines([['a', ...Array(30_000).fill(''), 'b']]), joinLines(`a${' '.repeat(100_000)}b`)]],
  ['headings', () => [headingsOf([`# ${' '.repeat(100_000)}`, `# a${' '.repeat(100_000)}b`]), notesIn(`# a${' '.repeat(100_000)}b`), notesIn(`# a${' #'.repeat(50_000)}b`), notesIn(`#${' '.repeat(30_000)}${'a '.repeat(30_000)}\ra`)]],
  ['links in the index of a second brain', () => ['['.repeat(200_000), '[[a#'.repeat(50_000), '[a](<'.repeat(80_000), '[a](<b>'.repeat(20_000), `[a](${' '.repeat(200_000)}`].map((links) => entryLink(`- ${links})`))],
  ['lines in the index of a second brain', () => withBreaks('\na'.repeat(30_000), '\na'.repeat(30_000))],
  ['< without an end in a page', () => ['<a'.repeat(200_000), `<${'a'.repeat(400_000)}`].map(page)],
  ['a damaged Office file', () => ['<', '</a', '<a "'].map((sign) => assert.throws(() => parseXml(sign.repeat(50_000))))],
  ['a code for a colour without an end', () => plainText(`\x1b[${';#'.repeat(100_000)}`)],
  ['a long word in a block of code', () => ['a', '.'].map((sign) => renderMarkdown(`\`\`\`powershell\n${sign.repeat(100_000)}\n\`\`\``))],
  ['lists in lists', () => assert.match(renderMarkdown(`**Files**\n\n${'- '.repeat(8_000)}<x>`), /^<p>\*\*Files\*\*<br><br>- - .* - &lt;x&gt;<\/p>$/)],
  // the rules that mask secrets look at each cell of a table (test/secrets.test.ts has more of them)
  ['a login in base64', () => maskSecretsKeepingLines(`auth: ${Buffer.from(`a${':!'.repeat(3000)}${' '.repeat(3000)}\0`).toString('base64')}`)],
  ['tokens of a bot', () => maskSecretsKeepingLines('M0-AA-'.repeat(30_000))],
  ['spaces in a cell of a table', () => maskSecretsKeepingLines(`a | x${' '.repeat(100_000)}y | b`)],
  ['line ends in the output of a program', () => plainText(`${'\r'.repeat(100_000)}${'\0'.repeat(100_000)}${'a\0'.repeat(50_000)}`)],
];

for (const [name, run] of ROWS) {
  test(`a long text is read in no time: ${name}`, () => takesNoTime(run));
}
