import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isSensitiveFile, MASK, maskKeyBlocks, maskSecrets, maskSecretsKeepingLines, secretFilesForGit } from '../src/secrets/filter';
import { cpuMs } from './cpu';

test('files that typically hold secrets are recognized', () => {
  for (const name of ['.env', '.env.local', 'config/.env.production', 'server.pem', 'tls.key', 'cert.pfx', 'id_rsa', 'id_ed25519.pub', 'credentials.json', 'secrets.yaml', '.npmrc', '.netrc', 'vault.kdbx', 'C:\\proj\\.git-credentials', 'server.ppk', 'C:\\Users\\me\\.kube\\config', 'deploy/.docker/config.json', '.aws/config']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['.env.example', '.env.sample', '.env.template', 'app.ts', 'keyboard.ts', 'monkey.json', 'README.md', 'tokens.css', 'secret-santa.md', '.git/config', 'kube/config', 'docker/config.json', '.docker/daemon.json']) {
    assert.equal(isSensitiveFile(name), false, name);
  }
});

test('Git gets the same list, and reads it the same way, in small and large letters', async () => {
  const names = [
    ...['.env', '.env.local', 'config/.env.production', '.ENV', 'server.pem', 'TLS.KEY', 'a/cert.pfx', 'cert.p12', 'vault.kdbx', 'my.keystore', 'my.jks', 'login.ppk', 'id_rsa', 'a/b/id_ed25519.pub', 'id_ecdsa', 'id_dsa'],
    ...['credentials', 'credentials.json', 'credentials-prod.json', 'secret.txt', 'Secrets.yaml', '.npmrc', '.netrc', '.pgpass', '.git-credentials', '.pypirc', '.my.cnf', '.dockercfg', '.aws/credentials', 'home/.aws/config', '.kube/config', 'a/b/.kube/Config', '.docker/config.json'],
    // and what only looks like one
    ...['.env.example', 'config/.env.local.sample', '.env.template', '.ENV.DIST', 'app.ts', 'env.ts', 'x.env', 'keyboard.ts', 'monkey.json', 'secrets', 'secret.', 'secret-santa.md', 'credentials.md', 'aws/config', 'kube/config', '.kube/config.md', 'a.kube/config', 'docker/config.json', 'config.json'],
  ];
  const dir = await mkdtemp(path.join(tmpdir(), 'automcode-list-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    await writeFile(path.join(dir, 'list'), secretFilesForGit());
    for (const ignorecase of [true, false]) {
      const out = execFileSync('git', ['-C', dir, '-c', `core.attributesFile=${path.join(dir, 'list')}`, '-c', `core.ignorecase=${ignorecase}`, 'check-attr', 'diff', '--', ...names], { encoding: 'utf8' });
      const held = [...out.matchAll(/^(.*): diff: unset$/gm)].map((m) => m[1]);
      assert.deepEqual(held, names.filter(isSensitiveFile), `core.ignorecase=${ignorecase}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the copies for Undo count as secret files: they hold whole files, unmasked', () => {
  for (const name of ['C:\\Users\\me\\AppData\\Local\\.automcode\\cache\\checkpoints\\chat\\1.json', '/home/me/.local/share/.automcode/cache/checkpoints/chat/1.json', '.automcode/cache/checkpoints/chat/1.json']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['.automcode/skills/ask/SKILL.md', '.automcode/cache/scripts/chat/01-disk.output.txt', 'src/cache/checkpoints/1.json']) assert.equal(isSensitiveFile(name), false, name);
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

test('a password may hold quotes, brackets, commas, a # or a ;: it is masked whole', () => {
  const cases: [string, string][] = [
    // a .env file: all that follows the = is the value
    ['DB_PASSWORD=p@ss;word1', `DB_PASSWORD=${MASK}`],
    ['PASSWORD=p@ss;word1', `PASSWORD=${MASK}`],
    ["PASSWORD=it's-secret", `PASSWORD=${MASK}`],
    ['DB_PASSWORD=abc#def,ghi(1)', `DB_PASSWORD=${MASK}`],
    ['DB_PASSWORD=(abc)x!', `DB_PASSWORD=${MASK}`],
    ['DB_PASSWORD=xY7(k)', `DB_PASSWORD=${MASK}`],
    ['DB_PASSWORD=$ecret!23', `DB_PASSWORD=${MASK}`],
    ['API_KEY=a;b;c;d # prod', `API_KEY=${MASK} # prod`],
    ['.env:1:API_KEY=a;b;c;d', `.env:1:API_KEY=${MASK}`],
    ['+DB_PASSWORD=p@ss;word1', `+DB_PASSWORD=${MASK}`],
    ['db.password=ab,cd;ef', `db.password=${MASK}`],
    ['password=$2b$10$abcdefghijk', `password=${MASK}`],
    ['password = xY7(k9', `password = ${MASK}`],
    ['password: p@ss;word1', `password: ${MASK}`],
    ["password: abc'def123", `password: ${MASK}`],
    ['API_TOKEN: ab;cd,ef', `API_TOKEN: ${MASK}`],
    // in quotes, with the other quote or an escaped one inside
    [`"password": "it's-secret-1"`, `"password": "${MASK}"`],
    [`{"password": "abc\\"def-ghi", "n": 1}`, `{"password": "${MASK}", "n": 1}`],
    [`password = "pa'ss1234"`, `password = "${MASK}"`],
    [`password: 'don\\'t-tell-1',`, `password: '${MASK}',`],
    [`$password = "C:\\dir\\"`, `$password = "${MASK}"`],
    // JSON inside a JSON string, as in a log
    ['{"body": "{\\"password\\": \\"hunter22xy\\"}"}', `{"body": "{\\"password\\": \\"${MASK}\\"}"}`],
    // a command inside a string, where each quote has a backslash: a tool call, a script of package.json
    ['{"command": "$env:DB_PASSWORD=\\"it\'s-secret-1\\"; npm test"}', `{"command": "$env:DB_PASSWORD=\\"${MASK}\\"; npm test"}`],
    ['{"args": "{\\"command\\": \\"API_TOKEN=\\\\\\"abcd1234\\\\\\" node x\\"}"}', `{"args": "{\\"command\\": \\"API_TOKEN=\\\\\\"${MASK}\\\\\\" node x\\"}"}`],
    ['"Password=\\"hunter22xy\\";Server=db"', `"Password=\\"${MASK}\\";Server=db"`],
    // connection strings end a value at the ;
    ['Password=xY(7;Server=db', `Password=${MASK};Server=db`],
    ['"Password=xY(7;Server=db"', `"Password=${MASK};Server=db"`],
    ['Server=db;Password=xY(7;Encrypt=true', `Server=db;Password=${MASK};Encrypt=true`],
    ['user=me password=hunter22, dbname=x', `user=me password=${MASK}`],
    // KEY=value inside a line
    ['docker run -e DB_PASSWORD=hunter22 app', `docker run -e DB_PASSWORD=${MASK} app`],
    ['set "API_KEY=abcd1234"', `set "API_KEY=${MASK}"`],
    ['Environment=API_TOKEN=abcd1234', `Environment=API_TOKEN=${MASK}`],
    ['terraform apply -var password=hunter22xy', `terraform apply -var password=${MASK}`],
    [`write('.env', 'API_KEY=abcd1234\\nDEBUG=true\\n')`, `write('.env', 'API_KEY=${MASK}\\nDEBUG=true\\n')`],
    [`write('.env', 'DEBUG=true\\nAPI_KEY=abcd1234\\n')`, `write('.env', 'DEBUG=true\\nAPI_KEY=${MASK}\\n')`],
  ];
  for (const [text, expected] of cases) assert.equal(masked(text), expected, text);
  assert.equal(maskSecrets('DB_PASSWORD=p@ss;word1').count, 1);
  assert.equal(maskSecrets('a\nAPI_KEY=abcd1234\n').count, 1, 'one line is one secret, whichever rule finds it');
});

test('code that handles a password stays readable: a masked line could not be edited any more', () => {
  const readable = [
    'const password = getPassword();',
    'const password = await hash(input.password);',
    'const password = req.body.password;',
    'const password = await prompt({',
    'this.password = password;',
    'self.password = password',
    'self.token = token',
    'user.password = hashedPassword;',
    'password = get_password()',
    'password = request.form["password"]',
    'password=os.environ["DB_PW"],',
    'login(password=pw, user=x)',
    'api_key = api_key',
    'token = token2;',
    'if (user.password === password) {',
    'if (password == null) return;',
    'string password = args[1];',
    '$password = Read-Host -AsSecureString',
    "$password = $_POST['password'];",
    'password := getPassword()',
    'password: string | null',
    'password: Promise<string>',
    'password: user.password',
    'password: z.string().min(8),',
    'password: (v) => v.length > 8,',
    "apiKey: config.get('key').value",
    'DB_PASSWORD: config.password,',
    'DB_PASSWORD = settings.DB_PASSWORD',
    'SECRET_KEY=config("SECRET_KEY")',
    'client(url, API_KEY=API_KEY)',
    'client(url, API_KEY=os.environ["API_KEY"], timeout=5)',
    'DB_PASSWORD=${DB_PW}',
    'DB_PASSWORD=$DB_PW',
    'TOKEN=$(cat token.txt)',
    'UPDATE users SET password = ?, salt = ? WHERE id = ?',
    'UPDATE users SET password = :password WHERE id = 1',
    'WHERE password = @Password AND x = 1',
    'Password: 8+ characters, one digit',
    'PWD=/home/me/app',
    // a string put together: the quotes with a backslash hold no password
    'var where = "password=\\"" + password + "\\"";',
    'string.Format("password=\\"{0}\\"", password)',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
  // a word without any sign of code can be the password
  for (const text of ['password = supersecret', 'password: supersecret', 'password=hunter22xy', 'DB_PASSWORD=my_password', 'PWD=hunter22']) {
    assert.match(masked(text), /«masked»$/, text);
  }
  assert.equal(masked('password = supersecret; // todo'), `password = ${MASK}; // todo`);
});

test('a private key in a search keeps its line count: the body lines are masked, the numbering holds', () => {
  const pem = 'x\n-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBg\nabcd\n-----END RSA PRIVATE KEY-----\ny';
  assert.equal(
    maskSecretsKeepingLines(pem),
    `x\n-----BEGIN RSA PRIVATE KEY-----\n${MASK}\n${MASK}\n-----END RSA PRIVATE KEY-----\ny`,
  );
});

test('the end of a private key is masked too when its start is missing', () => {
  // Get-Content key.txt -Tail 4, or the last 64 KB of a long output
  const tail = 'listening on port 5432\nc2VjcmV0LWtleS1ib2R5LWxpbmUtMQ==\nabcd\n-----END PRIVATE KEY-----\ndone';
  assert.equal(masked(tail), `listening on port 5432\n${MASK}\n${MASK}\n-----END PRIVATE KEY-----\ndone`);
  assert.equal(maskSecrets(tail).count, 1, 'one key');
  assert.equal(maskSecretsKeepingLines(tail), masked(tail));
  // a hunk of git diff that begins inside the key
  assert.equal(masked('-c2VjcmV0LWtleS1ib2R5\n+QUJDREVGR0hJSktMTU5P\n -----END RSA PRIVATE KEY-----'), `${MASK}\n${MASK}\n -----END RSA PRIVATE KEY-----`);
  // a public certificate isn't a secret, and neither is the text above an END line
  for (const text of ['c2VjcmV0LWtleS1ib2R5\n-----END CERTIFICATE-----', 'The file ends with:\n-----END PRIVATE KEY-----']) assert.equal(masked(text), text);
});

test('maskKeyBlocks masks only the key blocks of a whole file, line by line', () => {
  const file = `API_KEY=abcd1234efgh\n-----BEGIN PRIVATE KEY-----\nc2VjcmV0LWtleQ==\nabcd\n-----END PRIVATE KEY-----\n`;
  assert.equal(maskKeyBlocks(file), `API_KEY=abcd1234efgh\n-----BEGIN PRIVATE KEY-----\n${MASK}\n${MASK}\n-----END PRIVATE KEY-----\n`);
});

test('a very long line is masked in no time, whatever it holds', () => {
  // one line of a hostile or generated file must not hang VS Code; these shapes took minutes at this size
  const parts = ['x-key-', 'X-Key', 'a+b.c-', 'token[1]', 'API_KEY=a #', '-----BEGIN PRIVATE KEY-----', 'c2VjcmV0'];
  parts.push('password=a;', 'password = a,', 'token:"', `"token": 'a\\`, 'API_KEY=a ', 'password: a|');
  const lines = parts.map((part): [string, string] => [part, part.repeat(Math.ceil(300_000 / part.length))]);
  // a value that is one long run of the same mark
  for (const mark of [',', ' ', ';', '(', '\\', '|', '"']) lines.push([`a run of ${mark}`, `password = a${mark.repeat(300_000)}x`], [`: and a run of ${mark}`, `token: a${mark.repeat(300_000)}x`]);
  for (const [part, line] of lines) {
    const from = cpuMs();
    maskSecrets(line);
    maskSecretsKeepingLines(`${line}\n-----END PRIVATE KEY-----`);
    const ms = cpuMs() - from;
    assert.ok(ms < 5000, `${part}: ${Math.round(ms)} ms`);
  }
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
