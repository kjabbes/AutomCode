import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSensitiveFile, MASK, maskSecrets, maskSecretsKeepingLines } from '../src/secrets/filter';

test('files that typically hold secrets are recognized', () => {
  for (const name of ['.env', '.env.local', 'config/.env.production', 'server.pem', 'tls.key', 'cert.pfx', 'id_rsa', 'id_ed25519.pub', 'credentials.json', 'secrets.yaml', '.npmrc', '.netrc', 'vault.kdbx', 'C:\\proj\\.git-credentials']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['.env.example', '.env.sample', '.env.template', 'app.ts', 'keyboard.ts', 'monkey.json', 'README.md', 'tokens.css', 'secret-santa.md']) {
    assert.equal(isSensitiveFile(name), false, name);
  }
});

test('names Windows opens as a secret file count as that file', () => {
  // "key.pem." and "key.pem " open key.pem; "key.pem::$DATA" is its content stream
  for (const name of ['key.pem.', 'credentials.json ', '.env. .', 'C:\\proj\\id_rsa.', 'x.pem::$DATA', '.env::$DATA', '.npmrc:stream', 'secrets.yaml. ::$DATA']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['notes.txt.', 'app.ts::$DATA', 'keyboard.ts ']) assert.equal(isSensitiveFile(name), false, name);
});

const masked = (text: string): string => maskSecrets(text).text;

test('well-known token formats are masked, keeping the prefix', () => {
  assert.equal(masked('key AKIAIOSFODNN7EXAMPLE here'), `key AKIA${MASK} here`);
  assert.equal(masked('ghp_1234567890abcdefghijABCDEFGHIJ1234'), `ghp_${MASK}`);
  assert.equal(masked('github_pat_11ABCDEFG0123456789_abcdefghijklmnop'), `github_pat_${MASK}`);
  assert.equal(masked('sk-proj-abcdefghijklmnop1234'), `sk-proj-${MASK}`);
  assert.equal(masked('xoxb-1234567890-abcdefghij'), `xoxb-${MASK}`);
  assert.equal(masked('AIzaSyA1234567890abcdefghijklmnopqrstu'), `AIza${MASK}`);
  assert.equal(masked('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'), `eyJ${MASK}`);
});

test('private key blocks are masked whole', () => {
  const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEA1234', 'abcd', '-----END RSA PRIVATE KEY-----'].join('\n');
  assert.equal(masked(pem), `-----BEGIN RSA PRIVATE KEY-----${MASK}-----END RSA PRIVATE KEY-----`);
});

test('credentials in URLs and connection strings are masked', () => {
  assert.equal(masked('postgres://admin:s3cr3t-pass@db.local:5432/app'), `postgres://admin:${MASK}@db.local:5432/app`);
  assert.equal(masked('Server=db;User Id=sa;Password=Pa55w0rd!;Encrypt=true'), `Server=db;User Id=sa;Password=${MASK};Encrypt=true`);
});

test('.env and YAML values are masked, the keys stay', () => {
  const env = ['API_KEY=abcd1234efgh5678', 'export GITHUB_TOKEN=tok_9876543210', 'DB_PASSWORD: hunter2-secret', 'DEBUG=true', 'PORT=8080'].join('\n');
  const out = maskSecrets(env);
  assert.equal(out.text, [`API_KEY=${MASK}`, `export GITHUB_TOKEN=${MASK}`, `DB_PASSWORD: ${MASK}`, 'DEBUG=true', 'PORT=8080'].join('\n'));
  assert.equal(out.count, 3);
});

test('quoted literals assigned to secret-looking names are masked', () => {
  assert.equal(masked('const apiKey = "abcd1234efgh";'), `const apiKey = "${MASK}";`);
  assert.equal(masked("password: 'correct horse battery'"), `password: '${MASK}'`);
});

test('JSON keys, DB_PASS-style keys, Bearer tokens and signed URLs are masked', () => {
  assert.equal(masked('{"password": "hunter22xy", "name": "ann"}'), `{"password": "${MASK}", "name": "ann"}`);
  assert.equal(masked('{"token":"abcdef123456"}'), `{"token":"${MASK}"}`);
  assert.equal(masked('DB_PASS=hunter2'), `DB_PASS=${MASK}`);
  assert.equal(masked('Authorization: Bearer abcdef123456ghij'), `Authorization: Bearer ${MASK}`);
  assert.equal(masked('https://api.example.com/v1?token=abcdef123456&page=2'), `https://api.example.com/v1?token=${MASK}&page=2`);
  // prose and words that only contain "pass" stay readable
  assert.equal(masked('Bearer authentication, bypass: true, passenger: Ann'), 'Bearer authentication, bypass: true, passenger: Ann');
});

test('ordinary code stays readable', () => {
  const code = [
    'const token = getToken();',
    'function setPassword(password: string) {}',
    'secret: process.env.API_SECRET,',
    'apiKey: string;',
    'max_tokens: 4096',
    'password = ${DB_PASSWORD}',
    'API_KEY=<your-key-here>',
    'token: required',
    "const passwordField = 'pw';",
  ].join('\n');
  const out = maskSecrets(code);
  assert.equal(out.text, code);
  assert.equal(out.count, 0);
});

test('secrets in the shapes the review found are masked, and the key or prefix stays', () => {
  const cases: [string, string][] = [
    ['MY_KEY=abcdef123456', `MY_KEY=${MASK}`],
    ['ENCRYPTION_KEY=abcdef123456', `ENCRYPTION_KEY=${MASK}`],
    ['API_KEY=abcdef123456 # prod', `API_KEY=${MASK} # prod`],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', `Authorization: Basic ${MASK}`],
    ['curl -u user:hunter22 https://x', `curl -u user:${MASK} https://x`],
    ['"X-Api-Key": "abcd1234efgh"', `"X-Api-Key": "${MASK}"`],
    ['DB_PASSWORD=123456', `DB_PASSWORD=${MASK}`],
    ['Server=db;Password=123456;', `Server=db;Password=${MASK};`],
    ['?client_secret=abcdef123456&x=1', `?client_secret=${MASK}&x=1`],
    ['?refresh_token=abcdef123456', `?refresh_token=${MASK}`],
    ['https://x.example/a?X-Amz-Signature=0123456789abcdef0123&y=1', `https://x.example/a?X-Amz-Signature=${MASK}&y=1`],
    ['Azure: AccountKey=abc123def456ghi789==;', `Azure: AccountKey=${MASK};`],
    ['postgres://:hunter22@db.local/app', `postgres://:${MASK}@db.local/app`],
    ['const k = "sk_live_fakeFake1234";', `const k = "sk_live_${MASK}";`],
    ['DB_PASS=hunter2', `DB_PASS=${MASK}`],
    ['API_KEY_1=abcdef123456', `API_KEY_1=${MASK}`],
    ['$env:API_KEY=abcdef123456', `$env:API_KEY=${MASK}`],
    ['set API_KEY abcdef123456', `set API_KEY ${MASK}`],
    ['.env:1:API_KEY=FAKE-ENV-VALUE-123', `.env:1:API_KEY=${MASK}`],
    ['password: 12345678', `password: ${MASK}`],
  ];
  for (const [text, expected] of cases) assert.equal(masked(text), expected, text);
});

test('code and prose that only look like secrets stay readable', () => {
  const readable = [
    '"js-tokens": "^4.0.0",',
    '"token_type": "Bearer",',
    '"tokenizer": "bert-base-uncased"',
    '{"passwordRequired": "Password is required"}',
    '{"secretary": "Jane Doe"}',
    'pass_threshold: 0.75',
    "$Pass = 'Failed'",
    'const pass = "hello";',
    "state.tracer.debug(state, 'rule', `pattern.${i}`, match ? 'pass' : 'error');",
    "type: hidden && !filePath ? 'password' : 'ok-value',",
    'const url = `https://api.example.com/v1/items?key=${API_KEY}`;',
    'https://api.example.com/items?sort=asc&key=name',
    'https://example.com/page?auth=true',
    '(`DB_PASS=`, `bypass`)',
    'Clients use Bearer OAuth2.0 flows.',
    'const SORT_KEY = "name";',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('a private key in a search keeps its line count: the body lines are masked, the numbering holds', () => {
  const pem = 'x\n-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg\nabcd\n-----END RSA PRIVATE KEY-----\ny';
  assert.equal(
    maskSecretsKeepingLines(pem),
    `x\n-----BEGIN RSA PRIVATE KEY-----\n${MASK}\n${MASK}\n-----END RSA PRIVATE KEY-----\ny`,
  );
});

test('KEY=value lines after a diff or list marker are masked: git diff, show and log -p run in Auto and Diag', () => {
  const cases: [string, string][] = [
    ['+DB_PASSWORD=hunter2secret', `+DB_PASSWORD=${MASK}`],
    ['-DB_PASSWORD=hunter2secret', `-DB_PASSWORD=${MASK}`],
    ['+ API_KEY: abcdef123456', `+ API_KEY: ${MASK}`],
    ['- POSTGRES_PASSWORD=hunter2secret', `- POSTGRES_PASSWORD=${MASK}`],
    ['+  - POSTGRES_PASSWORD=hunter2secret', `+  - POSTGRES_PASSWORD=${MASK}`],
    ['+export GITHUB_TOKEN=tok_9876543210', `+export GITHUB_TOKEN=${MASK}`],
    ['+    "password": "hunter22xy",', `+    "password": "${MASK}",`],
  ];
  for (const [text, expected] of cases) assert.equal(masked(text), expected, text);
  // a diff of code and the diff's own header lines stay readable
  for (const text of ['+  token: getToken(),', '+const API_KEY = process.env.API_KEY;', '+++ b/.env', '--- a/.env', '+max_tokens: 4096']) {
    assert.equal(masked(text), text, text);
  }
});

test("git's rev:path names a file after the colon, so HEAD~1:.env is a secret file too", () => {
  for (const name of ['HEAD~1:.env', ':.env', 'v1.0:.npmrc', 'main:config/.env', 'HEAD^:.aws/config', 'HEAD~2:.aws/credentials']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['HEAD~1:src/app.ts', 'HEAD:README.md', 'v1.0:.env.example']) assert.equal(isSensitiveFile(name), false, name);
});

test('a file that may hold credentials by its name is recognized, extension or not', () => {
  for (const name of ['.aws\\credentials', 'C:\\Users\\me\\.aws\\config', 'credentials', '.pypirc', '.my.cnf']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  assert.equal(isSensitiveFile('notes.md'), false);
});
