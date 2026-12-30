import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isInside, placeOfWord, realPathOrUndefined, samePath } from '../context/paths';
import { cacheFolder, makeFolder } from '../home';
import { isSecretFolder, secretFilesForGit } from '../secrets/filter';
import { writeAtomic } from '../transcript/writer';
import { askGit, isThere, programFolders, shQuoted } from './run';

/**
 * What Git does on top of its command (ARCHITECTURE.md, section 12). Even `git status` starts the programs that the settings
 * of a repository name, and `git diff` shows the lines of every file, also of one with secrets. So changes of such settings
 * ask, a few options and names ask, and a command that only reads gets the environment below.
 */

/** The options of Git itself that have their value in the next word. */
const WITH_VALUE = /^(?:-[cC]|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source))$/;

/** Takes a command of Git apart: `git --no-pager diff -w` is a diff, and `git stash show -p` a stash show. Undefined for another program. */
function partsOf(tokens: readonly string[]): { own: readonly string[]; name: string; rest: readonly string[] } | undefined {
  if (!/^git$/i.test(tokens[0] ?? '')) return undefined;
  let at = 1;
  while (tokens[at]?.startsWith('-')) at += WITH_VALUE.test(tokens[at]) ? 2 : 1;
  const words = /^stash$/i.test(tokens[at] ?? '') ? 2 : 1;
  return { own: tokens.slice(1, at), name: tokens.slice(at, at + words).join(' ').toLowerCase(), rest: tokens.slice(at + words) };
}

/** The folder that a command of Git works in, and takes names from: -C can name another one. As it is written, because link/.. can be any folder. */
export const gitFolder = (tokens: readonly string[], base: string): string =>
  partsOf(tokens)?.own.reduce((dir, t, i, own) => (own[i - 1] === '-C' ? placeOfWord(t, dir, false) : dir), base) ?? base;

/** Whether Git would show what is in files, and whether it would compare them. */
export const gitShows = (tokens: readonly string[]): boolean => /^(?:status|diff|log|show|reflog|stash (?:list|show))$/.test(partsOf(tokens)?.name ?? '');
export const gitDiffs = (tokens: readonly string[]): boolean => partsOf(tokens)?.name === 'diff';

/** The commands that print with a format. */
const FORMATS = /^(?:blame|branch|for-each-ref|log|reflog|rev-list|shortlog|show|stash (?:list|show)|tag)$/;

/**
 * The words of a command that can name a file. A format of Git can't, so a [ or * in it is no wildcard: --format="* %s [%h]".
 * Behind a --, where the options of Git end, --format=x/../.env does name one.
 */
export function canNameFiles(tokens: readonly string[]): readonly string[] {
  const git = partsOf(tokens);
  if (!git || !FORMATS.test(git.name)) return tokens.slice(1);
  const end = git.rest.indexOf('--');
  return [...git.own, ...git.rest.filter((t, i) => (end >= 0 && i > end) || !/^--(?:pretty|format|date|sort)=/.test(t))];
}

/** What a card says of a word that shows a file, and the rules, which go by names, can't see which one. */
const nameless = (word: string): string => `${word} can show a file without its name, and it may be one with secrets.`;

/** Why a command of Git asks, although it is one that only reads. `base`: the folder it runs in. */
export function gitAsks(tokens: readonly string[], base: string): string | undefined {
  const git = partsOf(tokens);
  if (!git) return undefined;
  const { own, name, rest } = git;
  // -c sets the configuration, and another repository brings its own
  const config = own.find((t) => /^(?:-c$|--config-env|--exec-path|--git-dir)/.test(t));
  if (config) return `git ${config} can name a program to run.`;
  if (tokens.includes('--help')) return '--help opens the manual in another program.';
  // behind a link, an old Git looks for the repository above the path as it is written, and a newer one above the real one
  const at = gitFolder(tokens, base);
  const dir = path.resolve(at);
  const dirs = [dir, realPathOrUndefined(at) ?? dir];
  if (dirs.some((d) => inBareRepository(d))) return 'it runs in a Git repository without .git, whose settings can name programs to run.';
  // the options of one letter, also several in a word: -wa. Behind -S and -G comes a text to look for
  const letters = rest.map((t) => /^-(?![SG])\w+/.exec(t)?.[0] ?? '').join('');
  // -O<file> reads an order file, which can be outside the focus
  if (letters.includes('O')) return '-O reads an order file.';
  // behind --end-of-options or --default, a word such as --format=… is a name, and --stdin takes names from a pipe
  const names = rest.find((t) => /^--(?:default|end-of-options|stdin)$/.test(t));
  if (names) return nameless(names);
  // a tag can be on the content of a file, and the index has the content of every file
  const many = /^(?:diff|show)$/.test(name) && rest.find((t) => /^--(?:all|alternate-refs|glob|indexed-objects|reflog|remotes|tags)(?:=|$)/.test(t));
  if (many) return nameless(many);
  // after `git branch --list`, --no-list and its short forms make -D or -m count again
  const change = name === 'branch' && rest.find((t) => /^--no-l/.test(t));
  if (change) return `${change} lets git branch change branches.`;
  if (!gitShows(tokens)) return undefined;
  // in a repository that is .kube itself, .kube/config is only config for Git
  const top = dirs.map(topOf).find(isSecretFolder);
  if (top) return `${path.basename(top)} is a repository of its own, and what Git shows of it may contain secrets.`;
  if (letters.includes('L')) return '-L also shows what a file held under an old name, such as .env.';
  // the filter knows lines as they are in a file, and not password=[-old-]{+new+} (section 15)
  const look = rest.find((t) => /^--(?:word-(?!diff=(?:color|none)$)|line-|output-i)/.test(t));
  if (look) return `${look} changes how a line looks, and a secret in it could show.`;
  // of two folders, git diff also takes --bin for --binary. And in a submodule, the name of .kube/config can be only config
  const all = name !== 'status' && (letters.includes('a') ? '-a' : rest.find((t) => /^--(?:text|bi(?:n\w*)?|submodule=diff)$/.test(t)));
  return all ? `${all} also shows what is in files that may hold secrets.` : undefined;
}

/** The top folder of the repository around this one, or of the drive. */
const topOf = (dir: string): string => (isThere(path.join(dir, '.git')) || path.dirname(dir) === dir ? dir : topOf(path.dirname(dir)));

const orNothing = <T>(look: () => T, nothing: T): T => {
  try {
    return look();
  } catch {
    return nothing;
  }
};
const textIn = (file: string): string => orNothing(() => readFileSync(file, 'utf8').trim(), '');

/**
 * The folders whose files Git can show here: all of the repository, also what lies next to the open folder, and the other working
 * trees that `git worktree` has made of it, because all of them have the same commits. None where there is no repository.
 */
export function workingTrees(dir: string): readonly string[] {
  const top = topOf(dir);
  const git = path.join(top, '.git');
  if (!isThere(git)) return [];
  // in such a tree, .git is a file that says where the repository is: gitdir: /home/me/shop/.git/worktrees/fix
  const shared = path.resolve(top, /^gitdir: (.+)[\\/]worktrees[\\/]/.exec(textIn(git))?.[1] ?? '.git');
  const added = path.join(shared, 'worktrees');
  const others = orNothing(() => readdirSync(added), []).map((name) => path.resolve(added, name, textIn(path.join(added, name, 'gitdir')), '..'));
  return [top, ...(path.basename(shared) === '.git' ? [path.dirname(shared)] : []), ...others];
}

/** Whether a command or script may run Git. A shell also does that for g"i"t, and PowerShell for g`it. */
export const namesGit = (text: string): boolean => [text, text.replace(/["'`\\]/g, '')].some((t) => /\bgit\b/i.test(t));

/** These show nothing of a file that they don't name, whatever their words stand for. */
const ONLY_NAMED = /^(?:branch|log|rev-parse|status)$/;
/** The ID of a folder with nothing in it. A diff with it shows all files, with their whole names. */
const EMPTY = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Why a command of Git asks because of what a word in it stands for: `git show 1a2b3c4` prints the .env of an old commit if
 * that is the ID of its content, and a tag can stand for the same. With the ID of a folder, a diff gives only the names in it.
 * No rule by name sees that, so Git itself is asked, and only what it takes for a commit, or for nothing, passes.
 */
export function namelessContent(tokens: readonly string[], base: string): string | undefined {
  const git = partsOf(tokens);
  if (!git || ONLY_NAMED.test(git.name)) return undefined;
  // behind a --, git diff and show take each word for a path. But --decorate-refs takes a -- for its value
  const end = gitShows(tokens) ? git.rest.findIndex((t, i) => t === '--' && !git.rest[i - 1]?.startsWith('--decorate-refs')) : -1;
  // each side of a..b, without a ^ in front and what follows a colon, and the ID in v1-2-g1a2b3c4, which git describe writes
  const sides = git.rest.filter((t, i) => !t.startsWith('-') && (end < 0 || i < end)).flatMap((t) => t.split(/^\^|\.{2,}/));
  const words = [...new Set(sides.flatMap((s) => [s.split(':')[0], /-g([\da-f]+)$/i.exec(s)?.[1] ?? '']))].filter(Boolean);
  if (words.length === 0) return undefined;
  // to an empty line, every repository says "missing" without a look at any object. So without any answer there is no
  // repository, and each word can only be a path
  const answer = askGit([...git.own, 'cat-file', '--batch-check=%(objecttype)'], `\n${words.map((w) => `${w}^{}\n`).join('')}`, base);
  if (answer === '') return undefined;
  const types = answer?.split('\n').slice(1) ?? [];
  // what is missing under its whole ID can still come from the server when the command runs
  const passes = (word: string, type = ''): boolean => type === 'commit' || word === EMPTY || (type.endsWith(' missing') && !/^[\da-f]{40,64}$/i.test(word));
  const at = words.findIndex((w, i) => !passes(w, types[i]));
  if (at < 0) return undefined;
  return types[at] ? nameless(words[at]) : `Git didn't say what ${words[at]} stands for, and it may be a file with secrets.`;
}

/**
 * Whether Git takes this folder, or one above it, for a repository although there is no .git: HEAD and objects are enough, or
 * HEAD and commondir. A model can write such a folder and a clone can bring one along, and then its settings count.
 * `coming`: a file that is about to be written.
 */
export function inBareRepository(dir: string, coming?: string): boolean {
  const has = (name: string): boolean => isThere(path.join(dir, name)) || (coming !== undefined && isInside(coming, path.join(dir, name)));
  if (has('HEAD') && (has('objects') || has('commondir'))) return true;
  const above = path.dirname(dir);
  return !has('.git') && above !== dir && inBareRepository(above, coming);
}

/**
 * What belongs to .git and .vscode, a workspace file, and the two files of Git that can stand in a project: one can show secret
 * files in a diff again. And node_modules, whose programs run with npx or npm, and where Git shows nobody a change.
 */
const SETTINGS = /(?:^|[\\/])(?:\.(?:(?:git|vscode)(?:[\\/].*)?|gitattributes|gitconfig)|node_modules[\\/].*)$|\.code-workspace$/iu;

/**
 * Whether a change of this file can make Git or VS Code start a program, or a command start another one: in one of the folders of
 * PATH (`inPath`), as a project's own Python has it, a new git.cmd would run as git. `rel`: its path in the project. A Mac can leave
 * out characters that don't show, and takes a long s for an s, so such names count too.
 */
export const isToolSetting = (abs: string, rel: string, inPath: readonly string[]): boolean =>
  SETTINGS.test(rel.replace(/\p{Default_Ignorable_Code_Point}/gu, '')) || inBareRepository(path.dirname(abs), abs) || inPath.some((d) => samePath(d, path.dirname(abs)));

/**
 * The environment for a command that only reads: Git says of a file that may hold secrets only that it changed, and runs no
 * hooks. Git hands on what `git -c` says in the same variable, so every version of it knows the variable, and it counts more
 * than the settings of a repository. And no program of the project runs in place of a real one: a folder such as
 * ./node_modules/.bin is left out of PATH, and a batch file, as pyenv has one for python, doesn't look into the working folder.
 */
export async function onlyReading(home: string, env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const file = path.join(cacheFolder(home), 'gitattributes');
  const text = secretFilesForGit();
  if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) {
    await makeFolder(path.dirname(file));
    await writeAtomic(file, text);
  }
  // below a file there can be no hook. With /dev/null, some versions of Git for Windows print a warning each time
  const settings = [`core.attributesFile=${file}`, `core.hooksPath=${file}`, 'diff.submodule=short'].map(shQuoted);
  return { ...env, PATH: programFolders(env).join(path.delimiter) || undefined, NoDefaultCurrentDirectoryInExePath: '1', GIT_CONFIG_PARAMETERS: [env.GIT_CONFIG_PARAMETERS, ...settings].filter(Boolean).join(' ') };
}
