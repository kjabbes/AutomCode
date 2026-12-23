import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { checkUrl, classifyHost, createGuardedFetch, isAllowlisted } from '../src/net/guard';

const host = (url: string): string => new URL(url).hostname;

test('loopback hosts', () => {
  for (const url of ['http://localhost:1', 'http://127.0.0.1', 'http://127.8.9.10', 'http://[::1]', 'http://0.0.0.0', 'http://[::ffff:127.0.0.1]']) {
    assert.equal(classifyHost(host(url)), 'loopback', url);
  }
});

test('LAN hosts', () => {
  for (const url of [
    'http://10.0.0.5',
    'http://172.16.0.1',
    'http://172.31.255.255',
    'http://192.168.1.20',
    'http://169.254.1.1',
    'http://[fd00::1]',
    'http://[fe80::1]',
    'http://nas.local',
    'http://myserver',
    'http://router.lan',
    'http://box.home.arpa',
  ]) {
    assert.equal(classifyHost(host(url)), 'lan', url);
  }
});

test('public hosts', () => {
  for (const url of ['http://172.32.0.1', 'http://8.8.8.8', 'http://example.com', 'https://llm.example.com', 'http://[2001:db8::1]', 'http://[::ffff:8.8.8.8]']) {
    assert.equal(classifyHost(host(url)), 'remote', url);
  }
});

test('loopback is always allowed', () => {
  assert.equal(checkUrl('http://127.0.0.1:11434/api/tags', []).ok, true);
  assert.equal(checkUrl('https://localhost:1234/v1/models', []).ok, true);
});

test('a LAN host needs an allowlist entry, with a matching port if one is given', () => {
  const url = 'http://192.168.1.20:11434/api/tags';
  assert.equal(checkUrl(url, []).ok, false);
  assert.equal(checkUrl(url, ['192.168.1.20']).ok, true);
  assert.equal(checkUrl(url, ['192.168.1.20:11434']).ok, true);
  assert.equal(checkUrl(url, ['192.168.1.20:8080']).ok, false);
  assert.equal(checkUrl(url, ['192.168.1.21']).ok, false);
});

test('a public host needs an allowlist entry and https', () => {
  assert.equal(checkUrl('https://llm.example.com/v1/models', []).ok, false);
  assert.match(checkUrl('http://llm.example.com/v1/models', ['llm.example.com']).reason ?? '', /https/);
  assert.equal(checkUrl('https://llm.example.com/v1/models', ['llm.example.com']).ok, true);
  assert.equal(checkUrl('https://LLM.Example.com/v1/models', ['llm.example.com']).ok, true);
});

test('only http and https', () => {
  assert.equal(checkUrl('ftp://127.0.0.1/', []).ok, false);
  assert.equal(checkUrl('file:///c:/secret.txt', []).ok, false);
  assert.equal(checkUrl('not a url', []).ok, false);
});

test('allowlist entries may be full URLs', () => {
  assert.equal(isAllowlisted(new URL('https://llm.example.com/v1'), ['https://llm.example.com']), true);
  assert.equal(isAllowlisted(new URL('https://llm.example.com/v1'), ['http://llm.example.com']), false);
});

test('the guarded fetch refuses a blocked host before connecting', async () => {
  const guarded = createGuardedFetch(() => []);
  await assert.rejects(guarded('http://203.0.113.5:11434/api/tags'), { name: 'NetworkBlockedError' });
});

test('a redirect to another host is refused before it can get the key or the prompt', async () => {
  const seen: string[] = [];
  const other = http.createServer((req, res) => {
    seen.push(String(req.headers.authorization ?? ''));
    res.writeHead(200);
    res.end('{}');
  });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  const otherPort = (other.address() as AddressInfo).port;
  const server = http.createServer((_req, res) => {
    // same machine, other port: a different host for this check, though loopback is always allowed
    res.writeHead(307, { location: `http://127.0.0.1:${otherPort}/v1/chat/completions` });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const guarded = createGuardedFetch(() => []);
    await assert.rejects(
      guarded(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer test-key' },
        body: '{"messages":[]}',
      }),
      { name: 'NetworkBlockedError', message: /redirects to 127\.0\.0\.1:\d+/ },
    );
    assert.deepEqual(seen, [], 'the other server never received the request');
  } finally {
    server.close();
    other.close();
  }
});

test('the guarded fetch checks every redirect target', async () => {
  const server = http.createServer((_req, res) => {
    // the same host, but not HTTP: the next hop's check refuses it
    res.writeHead(302, { location: `ftp://127.0.0.1:${(server.address() as AddressInfo).port}/collect` });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const guarded = createGuardedFetch(() => []);
    await assert.rejects(guarded(`http://127.0.0.1:${port}/`), { name: 'NetworkBlockedError' });
  } finally {
    server.close();
  }
});
