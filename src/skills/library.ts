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

/** Reads every source. Nothing is kept, so a new or changed skill counts at once. */
export async function readLibrary(sources: readonly SkillSource[]): Promise<SkillLibrary> {
  // the modes are in AutomCode's own folder only; anywhere else their names are taken
  const scans = await Promise.all(sources.map(async (source) => ({ source, scan: await scanSkills(source.folder, source.id === 'home') })));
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
