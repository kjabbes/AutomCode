import { scanSkills, SkillMeta, SkillScan } from './skills';

/**
 * Where skills come from. A skill is only a folder with a SKILL.md, so a new one needs no code: the menu,
 * /skills, /name and read_skill find it in its source. A further source is one more entry in skillSources().
 */
export interface SkillSource {
  id: 'own' | 'built-in';
  /** the heading in /skills */
  title: string;
  /** one folder per skill; empty when there is none */
  folder: string;
  /** its files open read-only, because an update of AutomCode replaces them */
  readOnly: boolean;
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
export function skillSources(ownFolder: string, builtInFolder: string): SkillSource[] {
  return [
    { id: 'own', title: 'Your skills', folder: ownFolder, readOnly: false },
    { id: 'built-in', title: 'Built-in skills', folder: builtInFolder, readOnly: true },
  ];
}

/** Reads every source. Nothing is kept, so a new or changed skill counts at once. */
export async function readLibrary(sources: readonly SkillSource[]): Promise<SkillLibrary> {
  const scans = await Promise.all(sources.map(async (source) => ({ source, scan: await scanSkills(source.folder) })));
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
