import { withoutHome } from '../context/paths';
import { readOnce, within } from '../context/share';
import { plural } from '../shared/text';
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

/**
 * Reads every source. What was read isn't kept, so a new or changed skill counts at once. `inTime`: without the folder of the
 * setting when it takes too long, as on a network share. AutomCode's own is on this PC, like the chats, so it is only slow for a moment.
 */
export async function readLibrary(sources: readonly SkillSource[], inTime = false): Promise<SkillLibrary> {
  const scan = ({ id, folder }: SkillSource): Promise<SkillScan> => {
    // the modes are in AutomCode's own folder only; anywhere else their names are taken
    const read = readOnce(`skills ${id} ${folder}`, () => scanSkills(folder, id === 'home'));
    return inTime && id === 'setting' ? within(read, 1000, { folder: 'slow', skills: [], problems: [] }) : read.result;
  };
  const scans = await Promise.all(sources.map(async (source) => ({ source, scan: await scan(source) })));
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
  blocked: 'VS Code blocks the server of this folder until the user adds it to the VS Code setting security.allowedUNCHosts',
  slow: "this folder didn't answer within a second; a network folder can be slow or out of reach",
};

/**
 * What the model is told in every chat: which folders AutomCode reads skills from, and what came of it. Without
 * this, it looks for the folder on the disk and takes AutomCode's own for the only one. No names of skills are
 * in it, because the model must not pick one by itself.
 */
export function skillPlaces(library: SkillLibrary): string {
  const places = library.scans.map(({ source, scan }) => {
    if (scan.folder === 'unset') return '- no second folder: the VS Code setting automcode.skills.folder is empty or not an absolute path';
    const found = scan.folder === 'read' ? plural(scan.skills.length, 'usable skill') + (scan.problems.length > 0 ? `, ${scan.problems.length} skipped` : '') : NOT_READ[scan.folder];
    return `- ${withoutHome(source.folder)} (${source.id === 'home' ? "AutomCode's own folder, also with the modes" : 'from the VS Code setting automcode.skills.folder'}): ${found}`;
  });
  return [
    'AutomCode reads skills from these folders, anew for every message:',
    ...places,
    'These numbers are of this moment, so look into the folders only when the user wants to read or change a skill. Only the user calls one, with / and its name. /skills lists all of them, and why one was skipped.',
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
