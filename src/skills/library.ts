import { withoutHome } from '../context/paths';
import { noSkillsReason, plain, scanSkills, SkillMeta, SkillScan, skippedText } from './skills';

/**
 * Where skills come from. A skill is only a folder with a SKILL.md, so a new one needs no code: the menu,
 * /skills, /name and read_skill find it in its source. A further source is one more entry in skillSources().
 */
export interface SkillSource {
  id: 'setting' | 'home';
  /** one folder per skill; empty when there is none */
  folder: string;
}

export interface Skill extends SkillMeta {
  source: SkillSource;
}

/** What the sources hold right now. */
export interface SkillLibrary {
  /** what "/" can call, by name */
  skills: Skill[];
  scans: { source: SkillSource; scan: SkillScan }[];
}

/**
 * The sources, the strongest first: of two skills with the same name, the first one counts. A workspace
 * is no source on purpose, because a project must not bring its own instructions.
 */
export function skillSources(settingFolder: string, homeFolder: string): SkillSource[] {
  return [
    { id: 'setting', folder: settingFolder },
    { id: 'home', folder: homeFolder },
  ];
}

/** Folders that didn't answer in time and are still being read. */
const late = new Set<string>();

/**
 * Reads a folder, but waits no longer than a second: one on a network share that can't be reached took 33 s to
 * fail. It isn't read again meanwhile, because each read holds one of the few threads that Node.js has for files.
 */
async function scanInTime(folder: string, modes: boolean): Promise<SkillScan> {
  const slow: SkillScan = { folder: 'slow', skills: [], problems: [] };
  if (late.has(folder)) return slow;
  const scan = scanSkills(folder, modes);
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<SkillScan>((resolve) => {
    timer = setTimeout(() => {
      late.add(folder);
      const answered = (): boolean => late.delete(folder);
      scan.then(answered, answered);
      resolve(slow);
    }, 1000);
  });
  return Promise.race([scan, limit]).finally(() => clearTimeout(timer));
}

/** Reads every source. Nothing is kept, so a new or changed skill counts at once. `inTime`: without a folder that takes too long. */
export async function readLibrary(sources: readonly SkillSource[], inTime = false): Promise<SkillLibrary> {
  const read = inTime ? scanInTime : scanSkills;
  // the modes are in AutomCode's own folder only; anywhere else their names are taken
  const scans = await Promise.all(sources.map(async (source) => ({ source, scan: await read(source.folder, source.id === 'home') })));
  const byName = new Map<string, Skill>();
  for (const { source, scan } of scans) {
    for (const skill of scan.skills) if (!byName.has(skill.name)) byName.set(skill.name, { ...skill, source });
  }
  return { skills: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), scans };
}

/** Why a folder with this name is no usable skill, as "name: reason", unless a stronger source has a usable one. */
export function problemWith(library: SkillLibrary, name: string): string | undefined {
  for (const { scan } of library.scans) {
    if (scan.skills.some((s) => s.name === name)) return undefined;
    const problem = scan.problems.find((p) => p.startsWith(`${name}: `));
    if (problem) return problem;
  }
  return undefined;
}

/** What the model is told about a folder that wasn't read. */
const NOT_READ = {
  missing: "this folder doesn't exist or can't be reached",
  unreadable: "this folder can't be read",
  slow: "this folder didn't answer within a second; a network folder can be slow or out of reach",
};

/**
 * What the model is told in every chat: which folders AutomCode reads skills from, and what came of it. Without
 * this, it looks for the folder on the disk and takes AutomCode's own for the only one. No names of skills are
 * in it, because the model must not pick one by itself.
 */
export function skillPlaces(library: SkillLibrary): string {
  const count = (n: number): string => `${n} usable ${n === 1 ? 'skill' : 'skills'}`;
  const places = library.scans.map(({ source, scan }) => {
    if (scan.folder === 'unset') return '- no second folder: the VS Code setting automcode.skills.folder is empty or not an absolute path';
    const found = scan.folder === 'read' ? count(scan.skills.length) + (scan.problems.length > 0 ? `, ${scan.problems.length} skipped` : '') : NOT_READ[scan.folder];
    return `- ${withoutHome(source.folder)} (${source.id === 'home' ? "AutomCode's own folder, also with the modes" : 'from the VS Code setting automcode.skills.folder'}): ${found}`;
  });
  return [
    'AutomCode reads skills from these folders, anew for every message:',
    ...places,
    'Only the user calls a skill, with / and its name. /skills lists all of them, and why one was skipped.',
  ].join('\n');
}

/** What /skills says below its list, as Markdown: where the skills are, and what in the folders isn't used. */
export function folderNotes(library: SkillLibrary): string {
  const notes: string[] = [];
  for (const { source, scan } of [...library.scans].reverse()) {
    const why = noSkillsReason(source.folder, scan);
    const about = source.id === 'home' ? `They are in ${source.folder}. A folder with a SKILL.md that you add there is a new skill.` : why && `${why[0].toUpperCase()}${why.slice(1)}.`;
    if (about) notes.push(plain(about));
    const skipped = skippedText(about ? undefined : source.folder, scan);
    if (skipped) notes.push(skipped);
  }
  return notes.join('\n\n');
}
