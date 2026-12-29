import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikePlan } from '../src/agent/prompts';
import { parseLenient } from '../src/agent/validate';
import { isAllAttached, isAllBrains } from '../src/context/place';
import { squeeze } from '../src/diag/output';
import { plainText } from '../src/exec/run';
import { htmlToText } from '../src/page/html';
import { cpuMs } from './cpu';

// On a long row of the same characters, a search pattern can run for seconds, or forever, and VS Code stands still meanwhile
// with all its extensions. Such a row can come from a model, a web page or a program. The rules that mask secrets have a test
// of their own (secrets.test.ts), and so have the tools (tools.test.ts) and the second brains (brains.test.ts).

/** Each took between two seconds and a minute before its pattern was changed, or would with a simpler one. */
const ROWS: [string, () => unknown][] = [
  // small models double the backslashes of a path with each new try
  ['backslashes in a path', () => isAllAttached(`${'\\'.repeat(30)}server`)],
  ['slashes in a path', () => isAllBrains(`${'/'.repeat(30)}server`)],
  ['empty lines in a reply', () => looksLikePlan('\n'.repeat(60_000))],
  ['spaces in the call of a tool', () => assert.throws(() => parseLenient(`\`\`\`json${' '.repeat(3000)}x`))],
  ['spaces in <pre>', () => htmlToText(`<pre>a${' '.repeat(80_000)}b</pre>`, 'https://example.com/')],
  ['spaces in the output of a script', () => squeeze(`a${' '.repeat(60_000)}b`)],
  ['line ends in the output of a program', () => plainText(`${'\r'.repeat(100_000)}${'\0'.repeat(100_000)}${'a\0'.repeat(50_000)}`)],
];

for (const [name, run] of ROWS) {
  test(`a long row is read in no time: ${name}`, () => {
    const from = cpuMs();
    run();
    const ms = cpuMs() - from;
    assert.ok(ms < 1000, `${Math.round(ms)} ms`);
  });
}
