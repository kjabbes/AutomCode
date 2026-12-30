/**
 * Which files hold secrets, by their name (ARCHITECTURE.md, section 15). They need the user's OK before anything of them is
 * sent. What a text holds is the matter of filter.ts.
 */

/**
 * The files that typically hold secrets, by name: `*` stands for any characters and `?` for one, and what has a folder
 * in front counts only in that folder. Git gets the same list (secretFilesForGit), so a new name goes only in here.
 */
const SECRET_FILES = [
  '.env*', '*.pem', '*.key', '*.pfx', '*.p12', '*key*.p8', '*.kdbx', '*.keystore', '*.jks', '*.ppk', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*',
  'credentials', 'credentials*.json', 'credentials.toml', 'secret.?*', 'secrets.?*', '.npmrc', '.netrc', '_netrc', '.pgpass', 'pgpass.conf', '.git-credentials',
  '.pypirc', '.my.cnf', '.dockercfg', '*htpasswd', '.vault?pass*', '*vault?pass*.txt', '.vault-token', 'rclone.conf', 'wp-config.php', '*.tfstate*',
  'unattend.xml', 'autounattend.xml',
  '.aws/credentials', '.aws/config', '.kube/config', '.docker/config.json',
];
/** Those of them that are only templates, without values. */
const TEMPLATES = ['.env*.example', '.env*.sample', '.env*.template', '.env*.dist'];

/** Fits "folder/name" for each name of a list. */
const anyOf = (names: readonly string[]): RegExp =>
  new RegExp(`(?:^|/)(?:${names.map((n) => n.replace(/\./g, '\\.').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('|')})$`, 'i');
const SECRET_FILE = anyOf(SECRET_FILES);
const TEMPLATE = anyOf(TEMPLATES);
const SECRET_FOLDER = anyOf(SECRET_FILES.filter((n) => n.includes('/')).map((n) => n.slice(0, n.indexOf('/'))));

/**
 * True for a file that may hold secrets, by its name.
 * Windows opens `key.pem.`, `key.pem ` and `key.pem::$DATA` as key.pem, so the name also counts
 * without a stream suffix and without trailing dots and spaces. git names a file of a commit
 * after a colon (`HEAD~1:.env`, `:.env`), so the part after the last colon counts too. AutomCode's
 * own copies for Undo hold whole files as they were, with their secrets (edits/checkpoints.ts).
 */
export function isSensitiveFile(path: string): boolean {
  if (/(?:^|[\\/])\.automcode[\\/]cache[\\/]checkpoints[\\/]/i.test(path)) return true;
  const parts = path.split(/[\\/]/);
  const name = parts.pop() ?? '';
  const afterColon = (s: string): string => s.slice(s.lastIndexOf(':') + 1);
  const folder = afterColon(parts.pop() ?? '');
  const names = [name, name.split(':')[0], afterColon(name)].flatMap((n) => [n, n.replace(/(?<![. ])[. ]+$/, '')]);
  return names.some((n) => SECRET_FILE.test(`${folder}/${n}`) && !TEMPLATE.test(n));
}

/** True for a folder that makes a file in it one with secrets: config is one only in .kube or .aws. */
export const isSecretFolder = (path: string): boolean => SECRET_FOLDER.test(path.replace(/\\/g, '/'));

/**
 * The same files as attributes for Git (exec/git.ts): of these, `git diff`, `show` and `log` then say that they changed,
 * and not how. On some systems Git tells .env from .ENV, so each letter stands there in both sizes, and a name with a folder
 * fits only from the top of a repository, unless it has `**` in front.
 */
export function secretFilesForGit(): string {
  const line = (name: string, attribute: string): string =>
    `${name.includes('/') ? '**/' : ''}${name.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)} ${attribute}\n`;
  return [...SECRET_FILES.map((n) => line(n, '-diff')), ...TEMPLATES.map((n) => line(n, '!diff'))].join('');
}
