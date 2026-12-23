// Fails if any source file other than src/net/guard.ts can open a network connection.
// Part of `npm test`; see ARCHITECTURE.md, section 7.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['src', 'webview'];
const ALLOWED = new Set([join('src', 'net', 'guard.ts')]);
const RULES = [
  [/\bfetch\s*\(/, 'fetch('],
  [/\b(?:https?|http2)\.(?:request|get|connect)\s*\(/, 'http/https request'],
  [/\b(?:net|tls)\.(?:connect|createConnection)\s*\(/, 'net/tls connection'],
  [/\bnew\s+(?:WebSocket|EventSource)\b/, 'WebSocket/EventSource'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bsendBeacon\b/, 'sendBeacon'],
  [/\bfrom\s+['"](?:node:)?(?:https?|http2|net|tls|dgram|undici)['"]/, 'import of a network module'],
  [/\brequire\(\s*['"](?:node:)?(?:https?|http2|net|tls|dgram|undici)['"]\s*\)/, 'require of a network module'],
  [/\bimport\(\s*['"](?:node:)?(?:https?|http2|net|tls|dgram|undici)['"]\s*\)/, 'dynamic import of a network module'],
];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(ts|mts|js|mjs)$/.test(name)) yield path;
  }
}

const problems = [];
let scanned = 0;
for (const root of ROOTS) {
  for (const file of files(root)) {
    const rel = relative('.', file);
    scanned++;
    if (ALLOWED.has(rel)) continue;
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        const code = line.trim();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
        for (const [pattern, what] of RULES) {
          if (pattern.test(line)) problems.push(`${rel}:${i + 1}: ${what}: ${code}`);
        }
      });
  }
}

if (problems.length > 0) {
  console.error('Network access outside src/net/guard.ts:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check-network: ${scanned} files, only src/net/guard.ts opens connections.`);
