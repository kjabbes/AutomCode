import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSensitiveFile, MASK, maskSecrets } from '../src/secrets/filter';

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
