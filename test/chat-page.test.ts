import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import type { Webview } from 'vscode';
import { renderHtml } from '../src/ui/html';
import type { Check } from './chat-page';
import { Uri } from './fake/vscode';

// The real chat page in a browser without a window. What it checks is in chat-page.ts, which runs in the page.

const BROWSERS = [
  process.env.CHROME_PATH ?? '',
  ...['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].flatMap((name) => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((exe) => path.join(process.env[name] ?? '', exe))),
  ...['Google Chrome', 'Microsoft Edge', 'Chromium'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`),
  ...['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => `/usr/bin/${name}`),
  '/snap/bin/chromium',
];
const browser = BROWSERS.find((p) => p && existsSync(p));
const PAGE = 'out/test/page';

async function runInBrowser(exe: string): Promise<Check[]> {
  const webview = { cspSource: "'self'", asWebviewUri: (u: Uri) => `/${path.posix.basename(u.path)}` } as unknown as Webview;
  const html = renderHtml(webview, Uri.file(process.cwd()) as never, { look: 'claude', font: 'sans', nextStep: true });
  const profile = await mkdtemp(path.join(tmpdir(), 'automcode-page-'));
  let done: (form: string) => void = () => undefined;
  const form = new Promise<string>((resolve) => (done = resolve));
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') return done(await text(req));
    const file = path.basename(req.url ?? '');
    const type = { '': 'text/html', 'chat-page.js': 'text/javascript', 'webview.js': 'text/javascript', 'webview.css': 'text/css' }[file];
    if (!type) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': type });
    // the checks come first: they stand in for VS Code, which the page's own script asks for at once
    res.end(file ? await readFile(path.join(PAGE, file)) : html.replace(/<script (nonce="\w+")/, '<script $1 src="/chat-page.js"></script>\n$&'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  // a profile of its own, no question about a keychain, and no way to any other computer
  const args = ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--password-store=basic', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--window-size=420,700'];
  const child = spawn(exe, [...args, `http://127.0.0.1:${port}/`], { stdio: 'ignore' });
  const ended = new Promise<void>((resolve) => child.once('close', () => resolve()).once('error', () => resolve()));
  try {
    const result = await Promise.race([form, ended]);
    assert.ok(result, `${exe} ended without a result`);
    return JSON.parse(new URLSearchParams(result).get('checks') ?? '[]') as Check[];
  } finally {
    child.kill();
    await ended;
    server.closeAllConnections();
    server.close();
    // the browser's other processes let go of it a moment later
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}

test('the chat page in a browser', { skip: browser ? false : 'no Edge, Chrome or Chromium here', timeout: 120_000 }, async (t) => {
  for (const { name, got, want } of await runInBrowser(browser ?? '')) await t.test(name, () => assert.deepEqual(got, want));
});
