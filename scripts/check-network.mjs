// Fails if any source file other than src/net/guard.ts can open a network connection, or if a file
// other than src/exec/run.ts starts a child process. A child process runs a command outside the
// network guard and the approval policy, so the one place that starts them must stay the only one.
// The scan reads tokens (scripts/lib/network-scan.mjs), so comments, strings, templates and line
// breaks can't hide a call. Part of `npm test`; see ARCHITECTURE.md, section 7.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { findProblems } from './lib/network-scan.mjs';

const ROOTS = ['src', 'webview'];
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NETWORK_ALLOWED = new Set([join('src', 'net', 'guard.ts')]);
const PROCESS_ALLOWED = new Set([join('src', 'exec', 'run.ts')]);

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (SOURCE.test(name)) yield path;
  }
}

const problems = [];
let scanned = 0;
for (const root of ROOTS) {
  for (const file of files(root)) {
    const rel = relative('.', file);
    scanned++;
    const allow = { network: NETWORK_ALLOWED.has(rel), processes: PROCESS_ALLOWED.has(rel) };
    for (const p of findProblems(readFileSync(file, 'utf8'), allow)) problems.push(`${rel}:${p.line}: ${p.what}`);
  }
}

if (problems.length > 0) {
  console.error('Network access outside src/net/guard.ts, or a child process outside src/exec/run.ts:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check-network: ${scanned} files, only src/net/guard.ts opens connections and only src/exec/run.ts starts processes.`);
