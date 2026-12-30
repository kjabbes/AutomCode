import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isSensitiveFile, secretFilesForGit } from '../src/secrets/files';
import { countMasked, errorLine, MASK, maskedLine, maskSecrets, maskSecretsKeepingLines } from '../src/secrets/filter';
import { takesNoTime } from './cpu';

test('files that typically hold secrets are recognized', () => {
  for (const name of ['.env', '.env.local', 'config/.env.production', 'server.pem', 'tls.key', 'cert.pfx', 'id_rsa', 'id_ed25519.pub', 'credentials.json', 'secrets.yaml', '.npmrc', '.netrc', 'vault.kdbx', 'C:\\proj\\.git-credentials', 'server.ppk', 'C:\\Users\\me\\.kube\\config', 'deploy/.docker/config.json', '.aws/config', 'AuthKey_ABC123.p8', '.cargo/credentials.toml', 'site/.htpasswd', '.vault_pass.txt', 'vault-password.txt', 'wp-config.php', 'infra/terraform.tfstate.backup', 'C:\\Users\\me\\_netrc', 'C:\\Windows\\Panther\\unattend.xml']) {
    assert.equal(isSensitiveFile(name), true, name);
  }
  for (const name of ['.env.example', '.env.sample', '.env.template', 'app.ts', 'keyboard.ts', 'monkey.json', 'README.md', 'tokens.css', 'secret-santa.md', 'games/jump.p8', '.git/config', 'kube/config', 'docker/config.json', '.docker/daemon.json']) {
    assert.equal(isSensitiveFile(name), false, name);
  }
});

test('Git gets the same list, and reads it the same way, in small and large letters', async () => {
  const names = [
    ...['.env', '.env.local', 'config/.env.production', '.ENV', 'server.pem', 'TLS.KEY', 'a/cert.pfx', 'cert.p12', 'vault.kdbx', 'my.keystore', 'my.jks', 'login.ppk', 'id_rsa', 'a/b/id_ed25519.pub', 'id_ecdsa', 'id_dsa'],
    ...['credentials', 'credentials.json', 'credentials-prod.json', 'secret.txt', 'Secrets.yaml', '.npmrc', '.netrc', '.pgpass', '.git-credentials', '.pypirc', '.my.cnf', '.dockercfg', '.aws/credentials', 'home/.aws/config', '.kube/config', 'a/b/.kube/Config', '.docker/config.json'],
    ...['AuthKey_ABC123.p8', 'rsa_key.p8', 'credentials.toml', '_netrc', 'pgpass.conf', '.htpasswd', 'htpasswd', '.vault_pass', '.vault-password', '.vault_pass.txt', 'ansible-vault-pass.txt', '.vault-token', 'rclone.conf', 'wp-config.php', 'terraform.tfstate', 'a/prod.tfstate.backup', 'Unattend.xml', 'Autounattend.xml'],
    // and what only looks like one
    ...['.env.example', 'config/.env.local.sample', '.env.template', '.ENV.DIST', 'app.ts', 'env.ts', 'x.env', 'keyboard.ts', 'monkey.json', 'jump.p8', 'secrets', 'secret.', 'secret-santa.md', 'credentials.md', 'credentials.ts', 'htpasswd.ts', 'vault_pass.ts', 'vault-passkeys.md', 'wp-config-sample.php', 'main.tf', 'tfstate.go', 'my_netrc', 'aws/config', 'kube/config', '.kube/config.md', 'a.kube/config', 'docker/config.json', 'config.json'],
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
  assert.equal(masked(`AGE-SECRET-KEY-1${'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L'.repeat(2).slice(0, 58)}`), `AGE-SECRET-KEY-1${MASK}`);
  assert.equal(masked('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'), `eyJ${MASK}`);
  // put together here, because GitHub takes no file that seems to have one of these
  const part = (n: number): string => 'aB3dE6gH9k'.repeat(9).slice(0, n);
  for (const [lead, rest] of [['glpat-', part(20)], ['hvs.', part(90)], ['SG.', `${part(22)}.${part(43)}`], ['ya29.', `${part(30)}-${part(30)}`], ['pypi-AgE', part(60)], ['dop_v1_', part(64)], ['glsa_', `${part(32)}_0a1b2c3d`], ['tskey-auth-', `${part(17)}-${part(32)}`], ['ATATT3x', `${part(60)}=1A2B3C4D`], ['hf_', part(34)]]) {
    for (const text of [`${lead}${MASK}`, `token: x ${lead}${MASK}, y`]) assert.equal(masked(text.replace(MASK, rest)), text);
  }
  assert.equal(masked(`the bot has M${part(23)}.${part(6)}.${part(38)}`), `the bot has ${MASK}`);
  for (const text of ['hvs.is_a_name_of_a_method_here', 'SG.Tools.StringUtilities.Join', 'hf_model_name_without_digits_in_it', 'glpat-', 'My.Name.Space']) assert.equal(masked(text), text);
  // a dotted value is the name of something in code, unless a part of it is long and mixed
  for (const sign of [': ', '=', ' = ']) assert.equal(masked(`api_token${sign}v1.local.${part(24)}`), `api_token${sign}${MASK}`);
  for (const text of ['api_token: process.env.API_TOKEN_V2', 'password: process.env.DB_PASSWORD_2', 'const secret = import.meta.env.VITE_SECRET_2', 'api_key = config.auth2.ServiceAccountKeyOfProduction2', 'token = a1.b2.c3', 'token = crypto.sha256v1hash.digest']) assert.equal(masked(text), text);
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
    ['origin\thttps://ab12cd34ef56ab12cd34ef56@git.example.com/x.git (fetch)', `origin\thttps://${MASK}@git.example.com/x.git (fetch)`],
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
    'https://engineering-team-of-example@git.example.com/x.git',
    'https://example.com/?to=someone1234567890123456@example.com',
    'https://cdn.example.com/react-dom1234567890123456@18.2.0/x.js',
    '(`DB_PASS=`, `bypass`)',
    'Clients use Bearer OAuth2.0 flows.',
    'const SORT_KEY = "name";',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('what stands behind a pipe, or in an f-string, does not make a secret harmless', () => {
  for (const text of ['API_KEY=a1b2c3d4e5 | user=ann | read', 'password: Winter2026! | required', 'password: hunter2x | role: admin', 'token=a1b2c3d4|write']) assert.equal(masked(text), text.replace(/([:=] ?).*/, `$1${MASK}`), text);
  hides('Winter2026!', [`{"password":"${MASK}"}`, `DB_PASSWORD = f"${MASK}"`, `password = $"${MASK}"`, `login(password=f"${MASK}")`]);
  assert.equal(masked("password = f'Winter2026!{env}'"), `password = f'${MASK}'`);
  const readable = [
    "'password' => 'required|string|min:8|confirmed',", "'password' => 'nullable|max:255',", 'token = f"{user}.{time}"', 'token = f"Bearer {token}"', 'secret = f"projects/{project}/secrets/{name}"', 'password = $"{user}:{word}"', 'login(password=f"{user}-1", b=1)',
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
    ['Put `DB_PASSWORD=hunter22` into your `.env`.', `Put \`DB_PASSWORD=${MASK}\` into your \`.env\`.`],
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
    'passwort = dbPasswort',
    'kennwort = userKennwort',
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

/** Masks each text with this secret in place of its «masked». Masking the result again changes nothing. */
function hides(secret: string, texts: readonly string[]): void {
  for (const text of texts) for (const given of [text.replaceAll(MASK, () => secret), text]) assert.equal(masked(given), text, `${secret} in ${text}`);
}
/** Behind a sign any value is masked. Without one, only a value that looks like a secret. */
const WORD = 'correcthorse';
const SECRET = 'hunter2-xy';

test('a secret is masked behind whatever a tool puts in front of its line', () => {
  const fronts = [
    // grep, Select-String and git grep, with a line around the hit too
    ...['config/app.yaml:12:', 'config/app.yaml-13-', 'C:\\my app\\app.yaml:12:', 'HEAD~1:config/app.yaml:12:', 'config/app.yaml:', '12:', '12-', '> app.yaml:12:'],
    // cat -n, nl and PowerShell
    ...['    12\t', '    12  ', '12. ', '  12: '],
    // git blame, git diff, diff, and a text that quotes one
    ...['1a2b3c4d (Ann Lee 2026-12-30 10:00:00 +0100 12) ', '^1a2b3c4 app.yaml (Ann Lee 2026-12-30 10:00:00 +0100   12) ', '@@ -1,2 +1,3 @@ ', '+', '-', '!  ', '< ', '> ', '| ', '+  - '],
  ];
  // a setting in a comment
  fronts.push('# ', '#', '; ', '// ', '+  # ', 'app.ini:12:; ', '#### ', '| | | | | +');
  for (const front of fronts) {
    const lines = [`DB_PASSWORD=${MASK}`, `  password: ${MASK}`, `export API_TOKEN=${MASK}`, `$env:API_TOKEN=${MASK}`, `api-key = ${MASK}`, `MY_KEY: ${MASK} # old`, `//registry.npmjs.org/:_authToken=${MASK}`];
    for (const secret of [WORD, SECRET]) hides(secret, lines.map((line) => front + line));
  }
  // an ID of AWS has a sign too, and no secret behind it
  assert.equal(masked('arn:aws:secretsmanager:eu-west-1:123456789012:secret:prod/db-AbCdEf'), 'arn:aws:secretsmanager:eu-west-1:123456789012:secret:prod/db-AbCdEf');
});

test('a name on the line above its value counts behind what a tool puts in front of each line too', () => {
  const files = [
    `env:\n  - name: DB_PASSWORD\n    value: ${MASK}`,
    `variable "db_password" {\n  default = "${MASK}"\n}`,
    `password: |\n  ${MASK}`,
    `args:\n  - --password\n  - ${MASK}`,
  ];
  const fronts: ((line: number) => string)[] = [
    (n) => `1a2b3c4d (Ann Lee 2026-12-30 14:19:53 +0100 ${n}) `, (n) => `^0efbe28 ${n}) `, (n) => `1a2b3c4d src/my app.yaml (Ann Lee 2026-12-30 14:19:53 +0100 ${n}) `,
    (n) => `deploy.yaml:${n}:`, (n) => `C:\\my app\\deploy.yaml:${n}:`, (n) => `HEAD~1:deploy.yaml:${n}:`, (n) => `deploy.yaml${n === 2 ? ':' : '-'}${n}${n === 2 ? ':' : '-'}`, (n) => `${n === 2 ? '>' : ' '} deploy.yaml:${n}:`,
    (n) => `${n}:`, (n) => `${n}-`, (n) => `     ${n}\t`, () => 'Line       : ', () => '    "Line":  "',
  ];
  for (const file of files) for (const front of fronts) hides(SECRET, [file.split('\n').map((line, i) => front(i + 1) + line).join('\n')]);
  // in a diff, the name can stand on a line that stays, once for the old value and once for the new one
  hides(SECRET, [
    `@@ -1,3 +1,3 @@\n env:\n   - name: DB_PASSWORD\n-    value: ${MASK}\n+    value: ${MASK}`,
    `@@ -1,2 +1,2 @@\n password: |\n-  ${MASK}\n+  ${MASK}`, `@@ -0,0 +1,2 @@\n+password: |\n+  ${MASK}`,
    `| * commit 1a2b\n| | @@ -1,2 +1,2 @@\n| |  password: |\n| | -  ${MASK}\n| | +  ${MASK}\n|/\n|   @@ -1,2 +1,2 @@\n|    password: |\n|   +  ${MASK}`,
    // the graph gets wider further down
    `| @@ -1 +1 @@\n| -a\n| +b\n| | @@ -1,3 +1,3 @@\n| |  env:\n| |    - name: DB_PASSWORD\n| | -    value: ${MASK}\n| | +    value: ${MASK}`,
  ]);
  // the front of a line stays, and a private key counts once
  const pem = ['-----BEGIN PRIVATE KEY-----', 'MIIEowIBAAKCAQEAabcdefghijklmnopqrstuv', 'MIIEowIBAAKCAQEAabcdefghijklmnopqrstuw', '-----END PRIVATE KEY-----'];
  const blamed = pem.map((line, i) => `1a2b3c4d (Ann ${i + 1}) ${line}`).join('\n');
  assert.deepEqual(maskSecrets(blamed), { text: `1a2b3c4d (Ann 1) ${pem[0]}${MASK}${pem[3]}`, count: 1 });
  assert.equal(maskSecretsKeepingLines(blamed).split('\n')[2], `1a2b3c4d (Ann 3) ${MASK}`);
  const plain = ['app.ts:1:const a = 1;', '1a2b3c4d (Ann 1) const token = getToken();', '@@ -1 +1 @@\n-a: 1\n+a: 2'];
  for (const text of plain) assert.deepEqual(maskSecrets(text), { text, count: 0 });
});

test('the name can stand in one field and the value in the next, in both orders', () => {
  for (const secret of [WORD, SECRET]) {
    hides(secret, [
      // Kubernetes, CloudFormation, Azure and AWS
      `- name: DB_PASSWORD\n  value: ${MASK}\n- name: TZ\n  value: Europe/Zurich-2`,
      `- name: "DB_PASSWORD"\n  value: "${MASK}"`,
      `- value: "${MASK}"\n  name: DB_PASSWORD`,
      `- ParameterKey: DbPassword\n  ParameterValue: ${MASK}`,
      `{ "name": "DB_PASSWORD", "slotSetting": false, "value": "${MASK}" }`,
      `{\n  "value": "${MASK}",\n  "name": "DB_PASSWORD"\n}`,
      `{"body": "{\\"Key\\": \\"API_KEY\\", \\"Value\\": \\"${MASK}\\"}"}`,
      // .NET and HTML
      `<add key="Smtp:Password" value="${MASK}" />`,
      `<add value='${MASK}' key='DbPassword'/>`,
      // Format-List of PowerShell, Terraform
      `Name  : DB_PASSWORD\nValue : ${MASK}`,
      `variable "db_password" {\n  type    = string\n  default = "${MASK}"\n}`,
      // behind grep -n, and the old and the new value in git diff
      `12:- name: DB_PASSWORD\n13:  value: ${MASK}`,
      `   - name: DB_PASSWORD\n-    value: ${MASK}\n+    value: ${MASK}`,
      `   {"name": "DB_PASSWORD",\n-   "value": "${MASK}"\n+   "value": "${MASK}"`,
    ]);
  }
  hides(SECRET, [
    `<property><name>db.password</name><value>${MASK}</value></property>`, `<property name="hibernate.connection.password">${MASK}</property>`,
    `<entry key='db.password'>${MASK}</entry>\n<entry key='db.user'>app-1</entry>`, `<string name="maps_key" translatable="false">${MASK}</string>`,
  ]);
  const readable = [
    // the value belongs to another object, or it is a label or code
    '- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef: {name: db, key: password}\n- name: TZ\n  value: Europe/Zurich-2',
    '[{ "name": "DB_PASSWORD" }, { "name": "TZ", "value": "Europe/Zurich-2" }]',
    '- name: DB_PASSWORD\n  valueFrom: vault\n- name: TZ\n  value: Europe/Zurich-2',
    '<add key="DbPassword" />\n<add key="TZ" value="Europe/Zurich-2" />',
    '- name: password\n\n  value: first-1',
    '- name: TOKEN_TTL\n  value: 3600s',
    '<data name="Password"><value>Kennwort</value></data>', '<string name="password">Kennwort</string>', '<entry key="db.password">${db.password1}</entry>',
    '<string name="no_token">No token 1!</string>', '<param name="token">The token, 1 to 9</param>', '<input name="password"> user1-a',
    '{\n  name  = "DB_PASSWORD"\n  value = random_password.db.result\n}',
    'variable "db_password" {\n  type    = string\n  default = null\n}',
    "Token { type: 'String', value: '…' }",
    'name: "token", value: count + 1',
    '- name: DB_PASSWORD\n  value: ${DB_PASSWORD}',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('the signs of other languages stand between a name and a value too', () => {
  for (const secret of [WORD, SECRET]) {
    hides(secret, [
      `'password' => '${MASK}',`, `:password => "${MASK}"`, `password := "${MASK}"`, `config["password"] = "${MASK}"`, `password: str = "${MASK}"`, `let password: String = "${MASK}"`,
      `SECRET_KEY = b'${MASK}'`, `login(password=u'${MASK}')`, `$password = @"${MASK}"`,
      `<password>${MASK}</password>`, `<db:password kind="x">${MASK}</db:password>`, `<ns-1:ApiKey>${MASK}</ns-1:ApiKey>`,
      `<AdministratorPassword>\n  <Value>${MASK}</Value>`, `<Password><Value>${MASK}</Value></Password>`, `<keyMaterial>${MASK}</keyMaterial>`,
      `password: |\n  ${MASK}`, `api_key: >-\n    ${MASK}\nport: 1`, `+password: |\n+  ${MASK}`,
      `"SecretString": "${MASK}"`, `passphrase: "${MASK}"`, `wifi_psk = "${MASK}"`, `wifi_psk: ${MASK}`, `passcode: ${MASK}`, `secret_key_base: ${MASK}`, `signing-key: ${MASK}`, `private.key=${MASK}`,
      `Kennwort: ${MASK}`, `DB_PASSWORT=${MASK}`, `"contraseña": "${MASK}"`, `Contraseña = ${MASK}`, `mot de passe : ${MASK}`,
    ]);
  }
  assert.equal(masked('password=xY7(k)9'), `password=${MASK}`);
  assert.equal(masked('Kennwort: 4711\nContraseña: 4711'), `Kennwort: ${MASK}\nContraseña: ${MASK}`, 'a PIN');
  // the whole text of a secret in JSON inside JSON
  assert.equal(masked('"SecretString": "{\\"username\\":\\"ann\\",\\"password\\":\\"hunter2-xy\\"}"'), `"SecretString": "${MASK}"`);
  const readable = [
    'publicKeyToken="b77a5c561934e089"', '<publicKeyToken>b77a5c561934e089</publicKeyToken>', "x ? 'password' : 'other text'", 'password: f"{user}-{number}"', '$password = $"{user}-1"',
    '<password>string</password>', '<token>${env.TOKEN}</token>', '<secret>clientSecret</secret>',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('pass alone is a name only behind a sign, and only with a value that looks like a secret', () => {
  hides(SECRET, [
    `auth: { user: 'ann', pass: '${MASK}' }`, `{"user": "ann", "pass": "${MASK}"}`, `$config['pass'] = '${MASK}';`, `user=ann\npass=${MASK}`, `smtp:\n  pass: ${MASK}`, `12:mail.pass = ${MASK}`, `PASS=${MASK}`,
    `<Pass encoding="base64">${MASK}</Pass>`, `http://cam.example.com/?user=ann&pass=${MASK}`,
  ]);
  const readable = [
    'pass: 3', 'pass: 100%', 'step.pass: 100%', 'pass: true', "it('pass: test-1')", "pass: '12/12'", 'PASS: test_1', 'PASS src/a1.test.ts', 'pass = passes[0];', 'pass: account.pass,', "bypass: 'x1y2z3'", 'first-pass: x1y2z3', '<pass>render</pass>',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('a private key and a login are masked in base64 too, and so is the hash of a password behind its user', () => {
  const base64 = (text: string): string => Buffer.from(text).toString('base64');
  const pem = (kind: string): string => base64(`-----BEGIN ${kind}-----\nMIIEowIBAAKCAQEAq7Zp0c2VjcmV0\n-----END ${kind}-----\n`);
  for (const kind of ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'OPENSSH PRIVATE KEY']) hides(pem(kind), [`client-key-data: ${MASK}`, `"tls.key": "${MASK}"`]);
  hides(base64('{"auths":{"registry.example.com":{"auth":"eDp5"}}}'), [`  .dockerconfigjson: ${MASK}`]);
  hides(base64('ann:correcthorse'), [`{"registry.example.com": {"auth": "${MASK}"}}`, `"{\\"auth\\": \\"${MASK}\\"}"`, `_auth=${MASK}`, `//registry.example.com/:_auth = "${MASK}"`]);
  assert.equal(masked(`root:$6$salt1234$${'aB3.'.repeat(20)}:19000:0:99999:7:::`), `root:$6$${MASK}:19000:0:99999:7:::`);
  assert.equal(masked('ann:$apr1$salt1234$Zk3bQ1x9vK2pZk3bQ1x9vK'), `ann:$apr1$${MASK}`);
  const readable = [
    ...['CERTIFICATE', 'PUBLIC KEY', 'RSA PUBLIC KEY'].map((kind) => `certificate-authority-data: ${pem(kind)}`),
    '"auth": "basic"', 'auth: "azureActiveDirectory2"', `"auth": "${Buffer.from('\0\xffann:correct', 'latin1').toString('base64')}"`, 'auth = HTTPDigestAuth(name, x)', `hash = "$2b$12$${'aB3.'.repeat(13)}a"`, 'var this$1$1=this,reversedSequence=reverse(this)',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('a code for a colour between a name and its value hides nothing, and the codes go only then', () => {
  const log = '\x1b[32mok\x1b[0m started\n\x1b[36mpassword\x1b[0m=hunter2-xy';
  assert.deepEqual(maskSecrets(log), { text: `ok started\npassword=${MASK}`, count: 1 });
  assert.equal(maskSecretsKeepingLines(log), `ok started\npassword=${MASK}`);
  assert.equal(masked('\x1b[32mok\x1b[0m started\npassword=hunter2-xy'), `\x1b[32mok\x1b[0m started\npassword=${MASK}`);
  // grep gives colours to what it puts in front of each line
  const front = (n: number): string => `\x1b[35mapp.yaml\x1b[m\x1b[36m:\x1b[m${n}\x1b[36m:\x1b[m`;
  assert.equal(masked(`${front(1)}password: |\n${front(2)}  hunter2-xy`), `app.yaml:1:password: |\napp.yaml:2:  ${MASK}`);
});

test('what follows an option or a login is masked', () => {
  hides(SECRET, [
    `app --token ${MASK} --port 80`, `app --api-key=${MASK}`, `app -Password ${MASK}`, `app /pass:${MASK}`, `keytool -storepass ${MASK}`, `plink -pw ${MASK} host`,
    `args:\n  - --token\n  - ${MASK}`, `CMD ["app", "--token", "${MASK}"]`, `setProperty("api_key", "${MASK}")`,
    `docker login -u me -p ${MASK} registry.example.com`, `sshpass -p ${MASK} ssh host`, `sshpass -p${MASK} ssh host`, `mysql -u root -p${MASK} app`, `mysqldump -p${MASK} app`,
    `machine git.example.com login ann password ${MASK}`,
    `net use \\\\nas\\share ${MASK} /user:ann`, `net use Z: \\\\nas\\share /user:ann ${MASK} /persistent:no`,
  ]);
  // in quotes, any value
  for (const secret of [WORD, SECRET, 'two words']) {
    hides(secret, [
      `app --password "${MASK}" --port 80`, `Connect-App -Password '${MASK}'`, `storePassword "${MASK}"`,
      `CREATE USER app WITH PASSWORD '${MASK}';`, `CREATE USER app IDENTIFIED BY '${MASK}';`, `define('DB_PASSWORD', '${MASK}');`, `define( "AUTH_KEY", "${MASK}" );`,
      `ConvertTo-SecureString "${MASK}" -AsPlainText -Force`, `ConvertTo-SecureString -AsPlainText -String '${MASK}' -Force`,
    ]);
  }
  // a header whose name begins with X- is one in every place, and others are when the value looks like a secret
  for (const secret of [WORD, SECRET]) {
    hides(secret, [
      `curl -H "X-Api-Key: ${MASK}" https://api.example.com`, `curl -H X-Functions-Key:${MASK} https://api.example.com`, `http POST https://api.example.com x-auth-token:${MASK} a=1`,
      `run("curl -H \\"X-Api-Key: ${MASK}\\" https://api.example.com")`, `{ 'X-Functions-Key': '${MASK}' }`, `"{\\"X-Functions-Key\\": \\"${MASK}\\"}"`, `> X-Functions-Key: ${MASK}`,
    ]);
  }
  hides(SECRET, [`curl -H 'PRIVATE-TOKEN: ${MASK}' https://git.example.com`, `print('New password: ${MASK}\\n')`, `"{\\"text\\": \\"New password: ${MASK}\\"}"`]);
  hides('IQoJb3JpZ2lu12', [`https://b.example.com/a.txt?X-Amz-Security-Token=${MASK}&X-Amz-Date=20261230&X-Amz-Signature=${MASK}`]);
  hides('aB3;x(9)k', [`New password: ${MASK}`]);
  hides('ab12.cd34.ef56', [`{ "X-Api-Key": "${MASK}" }`]);
  const readable = [
    'Use --password without a value', '--password string   Password of the user', 'app --token $TOKEN', 'app --token "$TOKEN"', 'app --password <password>', 'app --token-file ./token-1.txt', 'app --token --port=8080', 'app --token /run/token-1', 'app --token ~/token-1', 'app --password @secret-1.txt', 'docker build --secret id=npmrc,src=npmrc-1.txt .',
    'POST /token HTTP/1.1', '127.0.0.1:51234 - "POST /reset-password HTTP/1.1" 200 OK', 'read -s -p "Enter password " PASS && echo "ok"', 'getpass("Enter password ") or "none given"', 'app --max-token 128000',
    'app --token ./token-1.txt', 'app --api-key 1.2.3', 'mysql -u root -p mydb2', 'docker run -p 8080:80 login', 'login -p 8022', 'net use Z: \\\\nas\\share1 /persistent:yes', '@click.option("--api-key", "api_key")', 'getItem("token", "name")',
    'MySQL has "identified by "squash" commands', '$secure = ConvertTo-SecureString $text -AsPlainText -Force', "headers = {'X-CSRFToken': token}", "{ 'X-Api-Key': process.env.API_KEY }", 'connect(API_KEY=None)', 'connect(API_KEY=None, SECRET_KEY=null);', "{ 'X-Functions-Key': getKey(name) }", 'curl -H "X-Api-Key: $API_KEY"', "print('--password: (hidden)')", "f.write('db_secret: secret\\n')", "f('password: Promise<string>')", 'echo "Password: $password"', `print(f'token: {token}\\n')`,
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('logins of curl and in addresses are masked, and fill-ins in them stay', () => {
  // a token in place of the user, with an empty password or a fill-in behind it
  const token = 'aB3dE6gH9kaB3dE6gH9k12';
  for (const rest of ['', ':', ':x-oauth-basic']) assert.equal(masked(`git clone https://${token}${rest}@git.example.com/a.git`), `git clone https://${MASK}${rest === ':x-oauth-basic' ? `:${MASK}` : rest}@git.example.com/a.git`);
  hides(SECRET, [`curl -u ann:${MASK} https://x`, `curl -u "ann:${MASK}" https://x`, `redis-cli -u redis://default:${MASK}@localhost:6379/0`]);
  const readable = [
    'curl -u ann:$PASS https://x', 'curl -u "ann:<password>" https://x', 'docker run -u 1000:1000 app', 'docker run -u "$(id -u):$(id -g)" app', 'date -u +%Y-%m-%dT%H:%M:%SZ', 'git push -u https://git.example.com/a.git',
    'postgres://ann:${DB_PASSWORD}@db/app', 'postgres://ann:<password>@db/app', 'https://%s:%s@db', 'https://ann:***@db', 'Authorization: Basic ${CREDENTIALS}', '"Authorization": "Bearer {{ token_of_the_service_account }}"',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('in a sentence, a table row or behind set, a value that looks like a secret is masked', () => {
  hides(SECRET, [
    `New password: ${MASK}`, `**API key:** ${MASK}`, `- Password: \`${MASK}\``, `The client secret: ${MASK}`, `AWS Secret Access Key: ${MASK}`, `    Key Content            : ${MASK}`, `Password:\u00a0${MASK}`,
    `DB_PASSWORD                    ${MASK}`, `  password ${MASK}`, `Set password ${MASK}`,
    `ansible_host=10.0.0.5 ansible_password=${MASK} ansible_port=22`, `vlan=1,authKey=${MASK},mtu=1500`,
  ]);
  for (const secret of ['12345678', 'HUNTER2026']) hides(secret, [`New password: ${MASK}`]);
  for (const secret of [WORD, SECRET]) hides(secret, [`ENV DB_PASSWORD ${MASK}`, `setenv API_TOKEN ${MASK}`, `set -gx API_KEY ${MASK}`, `set password "${MASK}"`, `12:setx API_TOKEN ${MASK}`, `setx DB_PASSWORD ${MASK} /M`, `setx DB_PASSWORD ${MASK} & echo ok`, `export DB_PASSWORD ${MASK} # note`, `export DB_PASSWORD ${MASK}; echo ok`, `setenv DB_PASSWORD ${MASK} | tee x`]);
  for (const secret of ["xY7(k9)'z", '(xY7)k9z']) hides(secret, [`setx DB_PASSWORD ${MASK}`]);
  const readable = [
    'Password: required', 'API key: see below', 'The token: a short text.', 'Set password policy', '- name: Set credential parameter', '  password varchar(255),', 'password required', 'Cm2Token        uint32',
    'Error: Missing secret: AUTH0_CLIENT_SECRET', 'Missing required API key: S3_KEY_ID', 'invalid credential: AADSTS50126', 'Unknown token: T_STRING2', 'Max token: 128000', 'max_input_token: 128000',
    'DB_PASSWORD    required', 'Set password policy 12 characters /M', 'kpasswd           464/tcp   # Kerberos (v5)', 'Password hash: sha256', 'Set API_KEY in your environment', '- CURLOPT_PASSWORD (10)', 'set string_key "$name"',
    'x = f(token=make_jwt(exp=now + 86400), n=1)', 'a=1;token=b2.Token.is(c)', 'if (token===this.token1&&b)', 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE1/20261230/eu-west-1/s3/aws4_request', '$ API_KEY=<your key> ./run', 'run API_KEY=[your key] now',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('in a table, the cells under a title such as Password are masked, and so is the value next to a secret name', () => {
  hides(SECRET, [
    // Markdown, also as a new file in git show, psql and mysql
    `| Name | Password |\n|------|:--------:|\n| NAS | \`${MASK}\` |\n| 5" disk | **${MASK}** |`,
    `+| Name | API key |\n+|---|---|\n+| NAS | ${MASK} |`,
    ` name | password \n------+----------\n nas  | ${MASK}\n(1 row)`,
    `+------+------------+\n| name | password   |\n+------+------------+\n| nas  | ${MASK} |\n+------+------------+`,
    // Get-ChildItem env: and Format-Table
    `Name                           Value\n----                           -----\nDB_PASSWORD                    ${MASK}\nGithubToken                    ${MASK}\nPATH                           C:\\Tools-1`,
    `\nUser Password   Port\n---- --------   ----\nann  ${MASK} 8080\n`,
    // numbers stand on the right there, so they begin left of their title
    `\n   Id Login Password   Port\n   -- ----- --------   ----\n 1001 ann   ${MASK} 8080\n20003 bob   ${MASK} 65001\nAll ids come from\nus`, `\nLogin  Password     Id\n-----  --------     --\nann    ${MASK}  1001\nbob    ${MASK} 1234567\neve9x            20003\n`,
    // CSV, where PowerShell writes a type above the titles, and a cell in quotes can hold a comma
    `name,password,note\nNAS,${MASK},old\nRouter,${MASK},"first, second"`,
    `#TYPE System.Management.Automation.PSCustomObject\n"Name","Password"\n"Lee, Ann","${MASK}"`,
    `name,password,note\nNAS,${MASK}\nRouter,${MASK},old,but works`,
    `text above\n\nname;client secret\nNAS;${MASK}`, `name\ttoken\nNAS\t${MASK}`,
  ]);
  assert.equal(masked('name,password\nNAS,"hunter2,xy"\n'), `name,password\nNAS,"${MASK}"\n`);
  const readable = [
    '| Option | Password |\n|---|---|\n| length | at least 8 |\n| old | yes |', '| Key | Value |\n|---|---|\n| port | 8080-1 |', 'Name  Value\n----  -----\nPATH  C:\\Tools-1', 'name,password\nNAS,12345\nPC,none',
    'import token, b1\nf(a1, b2)', 'a line\nname,password\nNAS,x-1-2-3',
    // the names of design tokens, numbers of tokens, and names of secrets
    '| Token | Value |\n|---|---|\n| duration-fast-01 | 70ms |\n| spacing-4 | 1rem |', 'model,input_token\nsmall,1280000', '| Secret | What for |\n|---|---|\n| `AUTH0_CLIENT_SECRET` | login |',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('in the tables that AutomCode makes of Excel, Word, PDF and web pages, the same cells are masked', () => {
  hides(SECRET, [
    `[Sheet "Logins"]\n | A | B | C\n1 | Server | User | Password\n2 | db1 | ann | ${MASK}\n3 (hidden) | db2 | bob | ${MASK}`,
    // a web page has empty lines between the rows, and a title stands above the next table
    `Name | API key\n\nNAS | ${MASK}\n\nRouter | ${MASK}\n\nOther things\n\nName | Size\nx1 | a1b2`,
    // the name in front of the value, also with an empty cell in between, and one row alone of a table in Markdown
    `Password | ${MASK}`, `4 | API key (old) |  | ${MASK} | since 2026`, `Server | db1 | db_password: | ${MASK}`, `+| Wi-Fi password | ${MASK} |`,
    `Zugang | Passwort | Notiz\nNAS | ${MASK} | neu`, `Kennwort | ${MASK}`, `Mot de passe | ${MASK}`,
    // a row with a name and its value has no titles for the next one
    `1 | Host | db1\n2 | Password | ${MASK}\n3 | IPv4 | 10.0.0.1\n4 | Port2 | 5432`,
  ]);
  const readable = [
    '1 | Server | Password\n2 | db1 | in the safe\n3 | db2 | 12345', '1 | Token | Costs\n2 | 128000 | 12.50', 'Password | required',
    ...['sha256', 'SHA-1', 'md5sum', 'utf-8', 'base64url', 'HS256', 'aes-256', 'oauth2', 'x509', 'argon2id', 'pbkdf2', 'ed25519'].map((coding) => `Password | ${coding}`),
    // code and commands
    "type A = 'token' | 'utf16'", "  | 'password'\n  | 'code2'", '  | StringToken\n  | Utf16Literal', 'cat token | base64 | tr -d x', 'f() -> Rsa1PrivateKey | Ed448PrivateKey: ...\nf() -> Rsa1PublicKey | Ed448PublicKey: ...', 'f() -> str | AccessToken\ng() -> str | Utf16Reader',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
  assert.deepEqual(maskSecrets('Password | sha256-x1'), { text: `Password | ${MASK}`, count: 1 }, 'more than the name of a coding');
});

test('a table can have any titles and headings, and a cell several lines or a name of its own', () => {
  // the sign in another title says nothing about the table
  for (const title of ["Nom d'utilisateur", 'Nom d’utilisateur', 'Lizenz [CHF]', 'Price ($)', 'Domain\\User', 'Login "admin"', 'User; since', 'User <mail>', 'User(s)', '**User**']) {
    hides(SECRET, [`System | ${title} | Password\nSAP | anna | ${MASK}`]);
  }
  // the name of the column, and the same as a name on the left
  for (const name of ['Passwords', 'Passwörter', 'Kennwörter', 'PW', 'Login/Passwort', 'Login / Passwort', "The domain's password", 'Password*', '**Password**', '\`db_password\`', 'API-Schlüssel', 'WLAN-Schlüssel', 'Zugangscode', 'MDP', 'Mots de passe', 'Recovery keys', 'BitLocker Recovery Key', 'Wiederherstellungsschlüssel']) {
    for (const secret of [SECRET, 'a1b2c3']) hides(secret, [`System | ${name}\nSAP | ${MASK}`, `${name} | ${MASK}`]);
  }
  // a longer name counts with a strong value only
  for (const name of ['Passwort Admin', 'Password for SAP', 'Mot de passe Wi-Fi', 'PW neu', 'Pass', 'Password_SAP', 'Password-SAP', 'Passwort #1', 'MDP admin', 'Reset password', 'No password']) {
    for (const strong of ['Winter2026!', 'correct2horse!', 'Keg54639']) hides(strong, [`${name} | ${MASK}`, `System | ${name}\nSAP | ${MASK}`, `| System | ${name} |\n|---|---|\n| SAP | ${MASK} |`, `System,${name}\nSAP,${MASK}`]);
    for (const other of ['1Password', 'ISO-27001', 'TEST-12', 'sha-9f2']) {
      for (const text of [`${name} | ${other}`, `| System | ${name} |\n|---|---|\n| SAP | ${other} |`]) assert.equal(masked(text), text);
    }
  }
  hides('Winter2026!', [`System | Passwort – neu\nSAP | ${MASK}`]);
  hides(SECRET, [
    // a heading between the rows, and a row that has only its first cell
    `System | User | Password\nSAP | anna | ${MASK}\nTest systems\nOther ones\nJira | bob | ${MASK}`,
    // a row below a title is no row of titles, also when its value is a plain word and can't be recognized
    `What for | User | Password\nSAP password | anna | summer\nJira password | bob | ${MASK}`,
    // but behind an empty line, another table can begin
    `System | User | Password\nSAP | anna | ${MASK}\n\nServer | API key | Since\ndb1 | ${MASK} | 2026-12-30`,
    // the lines of a cell stand in one row
    `System | User | Password\nSAP | anna / bob | ${MASK} / ${MASK}`, `System | User / Password\nSAP | anna / ${MASK}`,
    `SAP | Passwort: ${MASK} | old`, `SAP | Passwort:${MASK} | old`, `SAP | User: anna / API key: ${MASK} | old`, `User: anna / Password: ${MASK} | old`, `SAP | API-Schlüssel: ${MASK} | old`,
  ]);
  assert.equal(maskSecrets(`System | User | Password\nSAP | anna / bob | ${SECRET} / ${SECRET}`).count, 2);
  // behind a sign, any value counts there too, as on a line of its own
  hides(WORD, [`SAP | anna | Password: ${MASK}`, `SAP | User: anna / db_password=${MASK} | old`]);
  // the most common password has the form of a name
  hides('Password123', [`User | Password\nanna | ${MASK}\nbob | ${MASK}`]);
  assert.equal(masked('User | Password1 | Password2\nanna | old | older'), 'User | Password1 | Password2\nanna | old | older');
  hides(WORD, [`  14 │ password: ${MASK}`]); // bat
  // what is longer than a cell is code or a text, where " | " separates nothing
  const long = `x | password: ${'word1 '.repeat(60)}| y`;
  assert.equal(masked(long), long);
});

test('the titles of a table count until a text ends it, whatever stands between its rows', () => {
  hides(SECRET, [
    // a remark about a password, and a system that is named for one
    `System | User | Password | Note\nSAP | anna | ${MASK} |\nWiki | all |  | no password\nGit | bot |  | uses access token\nPassword Safe | all | \nVPN | bob | ${MASK} |`,
    `System | Password | Note\nWiki |  | no password\nSAP | ${MASK} | INC0012345`,
    // a heading with a date beside it, also with an empty line below
    `Passwords (IT) |  | As of 12/2026\nSystem | User | Password\nSAP | anna | ${MASK}`, `Passwords (IT) |  | As of 12/2026\n\nSystem | User | Password\nSAP | anna | ${MASK}`,
    // a second table with more columns, and one beside the first that begins lower
    `Wi-Fi | Password\nGuests | ${MASK}\nDevice | IP | User | Password\nRouter | 10.0.0.1 | anna | ${MASK}`,
    `System | Password\nSAP | ${MASK} |  | Device | Password\nVPN | ${MASK} |  | Router | ${MASK}`,
    // the next page of a PDF and the next slide, also with a heading between two gaps
    `[Page 1 of 2]\nSystem | User | Password\nSAP | anna | ${MASK}\n\n[Page 2 of 2]\nLogins, page 2\n\nVPN | bob | ${MASK}\n\nNetwork\nRouter | eve | ${MASK}`,
    `[Slide 1 of 2]\nSystem | Password\nSAP | ${MASK}\n\n[Slide 2 of 2, hidden]\n\nVPN | ${MASK}`,
    // a long row of a table in Word, whose first cell has two lines
    `System | User | Password\nSAP | anna | ${MASK}\n\nERP\nBern | bob | ${MASK}\n\nVPN | eve | ${MASK}`,
    // the names in the first column, with a value for each stage
    `Stage | Test | Int | Prod\nUser | anna | bob | eve\nPassword | ${MASK} | ${MASK} | ${MASK}\nServer | db1 | db22 | db33`,
  ]);
  const text = 'System | Password\nSAP | in the safe\n\nThe devices\n\nDevice | Serial number\nPrinter | 5CG1234XYZ';
  assert.equal(masked(text), text, 'a text of its own ends a table');
});

test('a strong password is found whatever sign it begins with, and among other words', () => {
  for (const strong of ['$aYmhg6jh%yY7e', '@1a3qA9iXnvS5q', 'w:bZ18GSvIpNEoq', '%Berlin2026', '~Berlin2026', '/50rnOimLPirr8PxF', '<Berlin2026!', '[Berlin2026!']) {
    hides(strong, [`System | User | Password\nSAP | anna | ${MASK}`, `Password | ${MASK}`, `| System | PW Admin |\n|---|---|\n| SAP | ${MASK} |`, `System,Password\nSAP,${MASK}`]);
  }
  hides('Winter2026!', [
    `System | User / Password\nSAP | anna, ${MASK}\nVPN | bob (${MASK})\nCRM | ${MASK} (old: ${MASK})\nERP | new ${MASK}, old ${MASK}`,
    // behind its name in a sentence, in a table or a note
    `SAP | Login eve, Passwort ${MASK} | old`, `Login eve, password ${MASK} (old), and a PIN`, `The Wi-Fi has the Kennwort ${MASK}, for all`, `User: eve MDP ${MASK}`,
  ]);
  const readable = [
    // fill-ins, paths and an address
    ...['<Password1>', '{{Password1}}', '${Db_Pass1}', '%DbPass1%', 'process.env.DB_PASSWORD_2', 'C:\\Tools\\App1', '/Users/Ann1/key', 'https://Help1.example.com/a', 'AES-256-gcm', 'Ctrl+Shift+F12'].map((value) => `Password | ${value}`),
    'Password | at least 12 characters, see ISO-27001 (4.2)', 'Password | in vault2.example.com, folder it-2026',
    // words behind the name in code and prose
    'password process.env.DB_PASSWORD_2', 'syn keyword netrcKeyword password nextgroup=netrcPassword', 'ansible-vault view --vault-password-file vault-password format_1_1_AES256.yml', '[{label:__("Password protected"),value:"password1",text:(0,$0.__)("Only visible")}]', 'def key(self) -> Ed448PrivateKey | X25519PrivateKey | X448PrivateKey: ...', 'a [password generator][1]', 'password SHA-256-encoded', 'the password is in KeePass2',
  ];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('the short name PW counts behind a sign when the value looks like a secret', () => {
  for (const secret of [SECRET, 'Winter2026!']) hides(secret, [`PW: ${MASK}`, `PW=${MASK}`, `pw = "${MASK}"`, `DB_PW=${MASK}`, `Login eve, PW: ${MASK}, since May`, `SAP | eve, PW: ${MASK} | old`, `mdp: ${MASK}`]);
  const readable = ['pw = hash(x)', 'pw: string', 'pw = hash2(x)', 'pw = args[1]', 'pw = user1.password', 'pw = pass2 + salt', 'pw = &fallback;', 'PW=pwd.${{ github.run_number }}', 'var pw=Y2().Buffer;', 'var Pw=class{constructor(t){this.a1=t}}', 'pw: "string"', 'pw = 100', 'PW: same as for SAP', '.wp-hide-pw:hover{padding:0 9px}', 'login(user, pw=pw)', 'mdp = GridWorld()'];
  for (const text of readable) assert.equal(masked(text), text, text);
});

test('dates, amounts and other ordinary things stay readable in a table, also next to the name of a secret', () => {
  const values = [
    '2026-12-30', '2026-12-30T10:00:00Z', '31/12/2026', '10:30', '15-20', '2026-2027', 'Q1/2027', 'KW52', '128,000', "128'000", '1,299.00', '€0.15', '12,50€', '12.5%', '1.2k', '0.35s', '350ms', '365d', '30min.', '90days', '16GiB',
    'v2.1.0-rc1', '2.1.0-beta.3', '12+', '100/day', '8200/tcp', 'tcp/443', '10.0.0.0/24', 'varchar(255)', 'char(60)', 'decimal(10,2)', 'Ctrl+Shift+K', 'Alt+1', 'Yes*', 'n/a*', 'x1',
    'WPA2-PSK', 'AES-256-GCM', 'HMAC-SHA256', 'base64-encoded', 'OAuth2.0', 'RFC6238', 'b2sum',
  ];
  for (const value of values) {
    for (const text of [`Reset password | ${value} | anna`, `Task | Password\nx | ${value}`, `| Task | Password |\n|---|---|\n| x | ${value} |`, `name,password\nx,"${value}"`]) assert.equal(masked(text), text, text);
  }
  // limits and prices of tokens, the names of design tokens and of standards
  for (const value of ['30,000/min', '8k/min', '1-2M', '3.00$', '1.5e6', '2x1M', 'text-2xl', 'heading1', 'NTLMv2', 'TLS1.3']) {
    for (const text of [`Model | Output tokens\nsmall | ${value}`, `| Tier | Token |\n|---|---|\n| 1 | ${value} |`]) assert.equal(masked(text), text, text);
  }
  // what stands next to a task
  for (const value of ['KB0010234', '+41441234567', 'it-help@example.com', 'PROJ-1235']) for (const task of ['Reset password', 'Forgot password', 'Lost token']) assert.equal(masked(`${task} | ${value}`), `${task} | ${value}`);
  // the numbers of articles and tickets next to a token or a key. Next to a password, they could be one
  for (const value of ['AB-88123', 'INC0012345', 'E1234']) assert.equal(masked(`API key | ${value}`), `API key | ${value}`);
  hides('WLAN2026', [`Password | ${MASK}`]);
  hides('Geheimnis*', [`Password | ${MASK}`]); // only a short word with a star, such as Yes*, has a note
});

test('more code and texts that only look like secrets stay readable', () => {
  const readable = [
    // a comparison without blanks, as in the code that a bundler makes
    'a.id===b.id&&a.credentials.password===b.credentials.password',
    // rights, rules, versions, numbers and types
    'id-token: write', "password: 'required|min:8'", "'password' => 'hashed',", '"registry-auth-token": "^3.0.1"', 'MY_KEY = 0x1F', 'password: bytes | bytearray', 'password: str = None', 'password: String!',
    // fill-ins
    'password: "[FILTERED]"', 'password: "#{secret}"', 'password = "%(password)s"', 'password: "%s"', 'password: !vault |', 'password: !Ref DbPassword', 'token: "https://auth.example.com/oauth/token"', 'token: "put-your-token-here"', 'password: "{0}"',
    `log("token: " + token + " of " + name)`,
    // parameters and arguments
    'def login(self, password=None):', 'with open_box(password=pw):', 'foreign_key: :post_id', 'password: password, user: user', 'token = $script:token',
    // expressions
    'password = prefix + name', 'password = a ? b : c', 'token = a if b else c()', 'token = a or b.c', 'password = lambda: read_it(x)', 'token = function (a) {', 'token: args[1]', 'secret = creds->token', 'password = IntPtr.Zero;', 'token = Token::Reader.new(x)', 'token = @client.fetch(x)', 'Credential = @{ User = $user }',
    'using System;\npassword = IntPtr.Zero;', 'token: function (a) {', 'var a=1;onPassword=null;onToken=null;', 'PWD: /home/me',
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

test('a private key is masked too where the text ends in the middle of it, and a BEGIN alone hides nothing', () => {
  const row = 'MIIEowIBAAKCAQEAq7Zp0c2VjcmV0LWtleS1ib2R5LWxpbmUtMQabcdefghijkl';
  const begin = '-----BEGIN RSA PRIVATE KEY-----';
  // the first lines of a file, one with a head, and what follows after an empty line
  assert.deepEqual(maskSecrets(`${begin}\n${row}\n${row}`), { text: `${begin}\n${MASK}\n${MASK}`, count: 1 });
  const head = `${begin}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0A1B2C3D\n\n`;
  assert.equal(masked(`${head}${row}\n${row}\n\ndone in 3 s`), `${head}${MASK}\n${MASK}\n\ndone in 3 s`);
  // behind what a tool puts there, from both ends: the number of a line stays
  for (const [first, second, kept = ''] of [['12:', '13-', '13-'], ['  12\t', '  13\t', '  13\t'], ['+', '+'], ['deploy/key.txt:12:', 'deploy/key.txt:13:', 'deploy/key.txt:13:']]) {
    assert.equal(masked(`${first}${begin}\n${second}${row}\n${second}${row}`), `${first}${begin}\n${kept}${MASK}\n${kept}${MASK}`, first);
    assert.equal(masked(`${first}${row}\n${second}-----END RSA PRIVATE KEY-----`), `${kept && first}${MASK}\n${second}-----END RSA PRIVATE KEY-----`, first);
  }
  // in one line of JSON
  assert.equal(masked(`{"type": "x", "private_key": "-----BEGIN PRIVATE KEY-----\\n${row}\\n${row}`), `{"type": "x", "private_key": "-----BEGIN PRIVATE KEY-----${MASK}`);
  const openVpn = '<tls-auth>\n-----BEGIN OpenVPN Static key V1-----\n';
  assert.equal(maskSecretsKeepingLines(`${openVpn}6acef03f62675b4b1bbd03e53b187727\n423cea742242106cb2916a8a4c829756\n-----END OpenVPN Static key V1-----\n</tls-auth>`), `${openVpn}${MASK}\n${MASK}\n-----END OpenVPN Static key V1-----\n</tls-auth>`);
  assert.equal(masked(`-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n${row}\n=abcd\n-----END PGP PRIVATE KEY BLOCK-----`), `-----BEGIN PGP PRIVATE KEY BLOCK-----${MASK}-----END PGP PRIVATE KEY BLOCK-----`);
  // what stands around a key stays, such as an ID below one in a single line
  const around = `It begins with ${begin}\nand ends later.\n"key": "${begin}${row}-----END RSA PRIVATE KEY-----",\n"id": "${'0123456789'.repeat(4)}"`;
  assert.equal(masked(around), around.replace(row, MASK));
  // a program that reads keys, and a text about them
  for (const text of [`case '${begin}':\n  break\ndefault:`, `if (!text.startsWith('${begin}')) return undefined;\nconst readTheKeyFromTheFile = () => 1;\nreturn text;`, `The file begins with\n${begin}\nand then the key follows.\nMore text.`]) assert.equal(masked(text), text);
});

test('several masked lines in a row count as one private key', () => {
  assert.equal(countMasked(`-----BEGIN PRIVATE KEY-----\n${MASK}\n${MASK}\n${MASK}\n-----END PRIVATE KEY-----\nAPI_KEY=${MASK}\n{"token": "${MASK}", "secret": "${MASK}"}`), 4);
  assert.equal(countMasked('no secret'), 0);
});

test('no rule changes the number of lines, whatever stands where', () => {
  const pieces = ['password', 'DB_PASSWORD', 'token', 'API key', 'name', 'value', 'default', 'key', 'set ', '--', '-p', '-u ', 'login ', 'Bearer ', 'Authorization', ':', '=', '=>', ' ', '\n', '\n', '\n  ', '"', "'", '\\"', '|', ',', '-', '+', '(', ')', '{', '}', '<', '>', '/', 'pass', '<value>', 'net use ', 'auth', '\x1b[0m', 'hunter2-xy', 'x1', 'ann:pw12@db', '---', ' | ', '\n12:', '\nab12 (Ann 3) ', '\n@@ -1 +1 @@\n', '-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', 'MIIEowIBAAKCAQEAabcdefghijklmnopqrstuv'];
  let seed = 7;
  const next = (n: number): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % n;
  };
  let hidden = 0;
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: 3 + next(16) }, () => pieces[next(pieces.length)]).join('');
    const out = maskSecretsKeepingLines(text);
    assert.equal(out.split('\n').length, text.split('\n').length, JSON.stringify(text));
    if (out !== text) hidden++;
  }
  assert.ok(hidden > 1000, `only ${hidden} texts held a secret`);
});

test('a very long line is masked in no time, whatever it holds', async () => {
  // one line of a hostile or generated file must not hang VS Code; these shapes took minutes at this size
  const parts = ['x-key-', 'X-', 'X-Key', 'a+b.c-', 'token[1]', 'API_KEY=a #', '-----BEGIN PRIVATE KEY-----', 'c2VjcmV0'];
  parts.push('password=a;', 'password = a,', 'token:"', `"token": 'a\\`, 'API_KEY=a ', 'password: a|');
  // a name and its value apart, tables, options, and what a tool puts in front
  parts.push('- name: DB_PASSWORD\n', 'name: a_KEY ', 'value="abcd" ', '| password |\n|---|---|\n', 'password | x1 | ', 'a:12:b\n', '1a2b (', 'a-1', 'a:', '@@ -1 +1 @@\n-password: |\n', 'a,token\n', '--token ', 'login ', '"password", ', '<password>', 'a:12:', 'API key: ', 'pass.', 'auth=', 'net use \\\\', 'LS0tLS1CRUdJTi', ':$6$', '\x1b[0m');
  const lines = parts.map((part): [string, string] => [part, part.repeat(Math.ceil(300_000 / part.length))]);
  // a value that is one long run of the same mark
  for (const mark of [',', ' ', ';', '(', '\\', '|', '"']) lines.push([`a run of ${mark}`, `password = a${mark.repeat(300_000)}x`], [`: and a run of ${mark}`, `token: a${mark.repeat(300_000)}x`]);
  // other names in front of a long run, and a bracket behind it
  for (const name of ['"password"', 'pw=', 'mdp: ', 'Passwort ']) for (const run of [' ', '0', 'a1']) lines.push([`${name} and a run of ${run}`, `${name}${run.repeat(300_000 / run.length)}(`]);
  // a line can also begin behind U+2028, a cell of a table can be long, and the dashes below the titles can go on and on
  for (const text of ['\u2028', 'An ordinary line.\u2028']) lines.push([JSON.stringify(text), text.repeat(300_000 / text.length)]);
  // 600,000 characters, because the titles and the rows count only together
  lines.push(['a long cell', `|password|\n|--|\n|a${' '.repeat(300_000)}b|`], ['dashes and short rows', `password\n${'-- '.repeat(50_000)}\n${'x1\n'.repeat(50_000)}`], ['a long title', `|${'token'.repeat(100_000)}|x|\n|--|--|\n${'|x1|y|\n'.repeat(75_000)}`]);
  // the name of a parameter in an address, and blanks below the BEGIN of a key
  lines.push(['& and a long name', `&${'APWD-U'.repeat(50_000)}`], ['BEGIN and blanks', `-----BEGIN PRIVATE KEY-----\n${' '.repeat(300_000)}x`]);
  lines.push(['JSON without line breaks', '{"name":"DB_PASSWORD","value":"Winter1!x"},'.repeat(24_000)]);
  for (const [part, line] of lines) {
    await takesNoTime(() => {
      maskSecrets(line);
      maskSecretsKeepingLines(`${line}\n-----END PRIVATE KEY-----`);
    }, 5000, part);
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
    ['-"password": "hunter22xy",', `-"password": "${MASK}",`],
  ];
  for (const [text, expected] of cases) assert.equal(masked(text), expected, text);
  // a diff of code and the diff's own header lines stay readable
  for (const text of ['+  token: getToken(),', '+const API_KEY = process.env.API_KEY;', '+++ b/.env', '--- a/.env', '+max_tokens: 4096']) {
    assert.equal(masked(text), text, text);
  }
});

test('one line of a list is cut after the masking, so nothing is left of a secret that stands there', () => {
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  assert.equal(maskedLine(`The  key is\n${token} here`, 60), `The key is ghp_${MASK} here`);
  assert.equal(maskedLine(`The key is ${token} here`, 26), `The key is ghp_${MASK} h…`);
  assert.equal(errorLine(`Error: ${'x'.repeat(170)} ${token}\nat line 3`), `${'x'.repeat(170)} ghp_${MASK}`);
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
