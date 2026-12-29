import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isInside, realPathOrUndefined } from '../context/paths';
import { cacheFolder, makeFolder } from '../home';
import { secretFilesForGit } from '../secrets/filter';
import { writeAtomic } from '../transcript/writer';
import { isThere } from './run';

/**
 * What Git does on top of its command (ARCHITECTURE.md, section 12). Even `git status` starts the programs that the settings
 * of a repository name, and `git diff` shows the lines of every file, also of one with secrets. So changes of such settings
 * ask, a few options ask, and a command that only reads gets the environment below.
 */

/** The options of Git itself that have their value in the next word. */
const WITH_VALUE = /^(?:-[cC]|--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source))$/;

/** Takes a command of Git apart: `git --no-pager diff -w` is a diff. Undefined for another program. */
function partsOf(tokens: readonly string[]): { own: readonly string[]; name: string; rest: readonly string[] } | undefined {
  if (!/^git$/i.test(tokens[0] ?? '')) return undefined;
  let at = 1;
  while (tokens[at]?.startsWith('-')) at += WITH_VALUE.test(tokens[at]) ? 2 : 1;
  return { own: tokens.slice(1, at), name: (tokens[at] ?? '').toLowerCase(), rest: tokens.slice(at + 1) };
}

/** Whether Git would show what is in files. */
export const gitShows = (tokens: readonly string[]): boolean => /^(?:status|diff|log|show)$/.test(partsOf(tokens)?.name ?? '');

/**
 * The words of a command that can name a file. A format of git log, show or branch can't, so a [ or * in it is no wildcard:
 * --format="* %s [%h]". It is one only up to the first -- or --end-of-options, where the options of Git end. Behind that,
 * --format=x/../.env names a file, and so does --format=x-1-g<commit>:.env, because x-1-g<commit> is a commit.
 */
export function canNameFiles(tokens: readonly string[]): readonly string[] {
  const git = partsOf(tokens);
  if (!git || !/^(?:log|show|branch)$/.test(git.name)) return tokens.slice(1);
  const end = git.rest.findIndex((t) => /^--(?:end-of-options)?$/.test(t));
  return [...git.own, ...git.rest.filter((t, i) => (end >= 0 && i > end) || !/^--(?:pretty|format|date)=/.test(t))];
}

/** Why a command of Git asks, although it is one that only reads. `base`: the folder it runs in. */
export function gitAsks(tokens: readonly string[], base: string): string | undefined {
  const git = partsOf(tokens);
  if (!git) return undefined;
  const { own, name, rest } = git;
  // -c sets the configuration, and another repository brings its own
  const config = own.find((t) => /^(?:-c$|--config-env|--exec-path|--git-dir)/.test(t));
  if (config) return `git ${config} can name a program to run.`;
  // behind a link, an old Git looks for the repository above the path as it is written, and a newer one above the real one
  const dir = own.reduce((d, t, i) => (own[i - 1] === '-C' ? path.resolve(d, t) : d), base);
  if ([dir, realPathOrUndefined(dir) ?? dir].some((d) => inBareRepository(d))) return 'it runs in a Git repository without .git, whose settings can name programs to run.';
  // -O<file> reads an order file, which can be outside the focus
  if (rest.some((t) => /^-O/.test(t))) return '-O reads an order file.';
  // after `git branch --list`, --no-list and its short forms make -D or -m count again
  const change = name === 'branch' && rest.find((t) => /^--no-l/.test(t));
  if (change) return `${change} lets git branch change branches.`;
  // -a can stand between other letters: -wa. Behind -S, -G and -L comes a text to look for
  const all = gitShows(tokens) && name !== 'status' && rest.find((t) => /^(?:--text|--binary|-(?![SGL])\w*a\w*)$/.test(t));
  return all ? `${all} also shows what is in files that may hold secrets.` : undefined;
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

/** What belongs to .git and .vscode, a workspace file, and the two files of Git that can stand in a project: one can show secret files in a diff again. */
const SETTINGS = /(?:^|[\\/])\.(?:(?:git|vscode)(?:[\\/].*)?|gitattributes|gitconfig)$|\.code-workspace$/iu;

/**
 * Whether a change of this file can make Git or VS Code start a program. `rel`: its path in the project. A Mac can leave out
 * characters that don't show, and takes a long s for an s, so such names count too.
 */
export const isToolSetting = (abs: string, rel: string): boolean => SETTINGS.test(rel.replace(/\p{Default_Ignorable_Code_Point}/gu, '')) || inBareRepository(path.dirname(abs), abs);

/**
 * The environment for a command that only reads: Git says of a file that may hold secrets only that it changed, and runs no
 * hooks. Git hands on what `git -c` says in the same variable, so every version of it knows the variable, and it counts more
 * than the settings of a repository.
 */
export async function onlyReading(home: string, env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const file = path.join(cacheFolder(home), 'gitattributes');
  const text = secretFilesForGit();
  if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) {
    await makeFolder(path.dirname(file));
    await writeAtomic(file, text);
  }
  const set = (setting: string): string => `'${setting.replace(/'/g, "'\\''")}'`;
  return { ...env, GIT_CONFIG_PARAMETERS: [env.GIT_CONFIG_PARAMETERS, set(`core.attributesFile=${file}`), set('core.hooksPath=/dev/null')].filter(Boolean).join(' ') };
}
