#!/usr/bin/env node
// Looks into the finished package before it is published: does it hold what it should and nothing else?
//
//   npm run check-package [-- <file.vsix>]      without a file: automcode-<version>.vsix
//
// The Marketplace takes a version only once, so what is wrong in it stays there. DEVELOPMENT.md has the steps of a release.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { inflateRawSync } from 'node:zlib';

const { version, name, publisher } = JSON.parse(readFileSync('package.json', 'utf8'));
const file = process.argv[2] ?? `${name}-${version}.vsix`;

const OWN = ['package.json', 'readme.md', 'changelog.md', 'GUIDE.md', 'LICENSE.txt', 'media/icon.png', 'media/automcode.svg', 'dist/extension.js', 'dist/documents.js', 'dist/webview.js', 'dist/webview.css', 'dist/licenses.txt'];
const SKILLS = readdirSync('examples/skills', { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `${e.parentPath}/${e.name}`.replaceAll('\\', '/'));
/** Each has to be there, and nothing else. */
const EXPECTED = ['[Content_Types].xml', 'extension.vsixmanifest', ...[...OWN, ...SKILLS].map((f) => `extension/${f}`)];

/** The files in a ZIP file, by name. */
function unzip(data) {
  const files = new Map();
  let at = data.readUInt32LE(data.lastIndexOf('PK\x05\x06', undefined, 'latin1') + 16);
  while (data.readUInt32LE(at) === 0x02014b50) {
    const [long, extra, comment] = [28, 30, 32].map((o) => data.readUInt16LE(at + o));
    const start = data.readUInt32LE(at + 42);
    const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28);
    const packed = data.subarray(from, from + data.readUInt32LE(at + 20));
    files.set(data.toString('utf8', at + 46, at + 46 + long), data.readUInt16LE(at + 10) ? inflateRawSync(packed) : packed);
    at += 46 + long + extra + comment;
  }
  return files;
}

const git = (...args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

const files = unzip(readFileSync(file));
const text = (path) => files.get(path)?.toString('utf8') ?? '';
const problems = [];
const expect = (what, found) => void (found.length > 0 && problems.push(`${what}: ${found.join(', ')}`));

expect('files that don\'t belong in it', [...files.keys()].filter((f) => !EXPECTED.includes(f)));
expect('missing', EXPECTED.filter((f) => !files.has(f)));

const inside = JSON.parse(text('extension/package.json') || '{}');
if (inside.version !== version || inside.publisher !== publisher) problems.push(`it is ${inside.publisher}.${inside.name} ${inside.version}, not ${publisher}.${name} ${version}`);
if (/PreRelease/i.test(text('extension.vsixmanifest'))) problems.push('it is marked as a pre-release');
const [newest] = /^## .+$/m.exec(text('extension/changelog.md')) ?? ['nothing'];
if (newest !== `## ${version}`) problems.push(`its changelog starts with "${newest}", not with "## ${version}"`);

// built from what is committed, for the users and not for debugging
expect('changes that aren\'t committed', git('status', '--porcelain').split('\n').filter(Boolean));
expect('not the build of this folder', ['extension.js', 'documents.js', 'webview.js', 'webview.css'].filter((f) => !existsSync(`dist/${f}`) || !files.get(`extension/dist/${f}`)?.equals(readFileSync(`dist/${f}`))));
expect('source maps', [...files].filter(([f, data]) => /\.(?:js|css)$/.test(f) && data.includes('sourceMappingURL=')).map(([f]) => f));

// traces of the PC that built it, and keys
const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');
const traces = { 'your home folder': homedir(), 'your user name': userInfo().username, 'the name of this PC': hostname(), 'your e-mail address': git('config', 'user.email') };
const looks = [...Object.entries(traces).filter(([, s]) => s.length > 3).map(([what, s]) => [what, word(s)]), ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[\w+/]/g]];
for (const [f, data] of files) {
  if (f.endsWith('.png')) continue;
  const all = data.toString('utf8');
  for (const [what, pattern] of looks) expect(`${what} in ${f}`, [...all.matchAll(pattern)].map((m) => `line ${all.slice(0, m.index).split('\n').length}`));
}

if (problems.length > 0) {
  console.error(`${file} is not ready:`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check-package: ${file} holds the ${files.size} files that belong in it, built from ${git('rev-parse', '--short', 'HEAD') || 'this folder'}, without traces of this PC.`);
