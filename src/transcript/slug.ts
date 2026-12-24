import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { maskSecrets } from '../secrets/filter';

/** Letters that NFKD doesn't split into a base letter and a mark. German first, as the brief asks. */
const FOLD: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th' };

const MAX_WORDS = 5;
const MAX_LENGTH = 40;

/**
 * The file name part from the first prompt (ARCHITECTURE.md, section 16): lower case, ä→ae ö→oe
 * ü→ue ß→ss, other accents dropped, anything but ASCII letters and digits turned into "-", at most
 * 5 words and 40 characters. Secrets are masked first, so a pasted key never ends up in a file name.
 */
export function slugify(text: string, fallback = 'session'): string {
  const folded = maskSecrets(text)
    .text.toLowerCase()
    .normalize('NFC')
    .replace(/[äöüßæœøłđðþ]/g, (c) => FOLD[c] ?? c)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  const words = folded
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
  let slug = '';
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > MAX_LENGTH) {
      if (!slug) slug = word.slice(0, MAX_LENGTH);
      break;
    }
    slug = next;
  }
  return slug || fallback;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** 2026-12-23 */
export function day(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 14:30 */
export function clock(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 2026-12-23_1430, the start of every transcript and handoff file name. */
export function fileStamp(d: Date): string {
  return `${day(d)}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/**
 * Creates `dir/stem.md`, or `stem-2.md`, `stem-3.md`… when the name is taken, and returns its path.
 * The file is created exclusively, so two VS Code windows never write to the same one.
 */
export async function claimFile(dir: string, stem: string, ext = '.md'): Promise<string> {
  await mkdir(dir, { recursive: true });
  for (let n = 1; n <= 999; n++) {
    const file = path.join(dir, `${stem}${n === 1 ? '' : `-${n}`}${ext}`);
    try {
      const handle = await open(file, 'wx');
      await handle.close();
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`There are too many files called ${stem} in ${dir}.`);
}
