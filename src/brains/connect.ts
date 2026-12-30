import { isUtf8 } from 'node:buffer';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeText, encodeText, TextFile, toLf } from '../edits/text';
import { cut, oneLine } from '../shared/text';
import { parseSkill } from '../skills/skills';
import { Brain, BrainHead, brainNameFrom, HEAD_FILE, headOf, INBOX, INDEX, localOnlyIn, splitHead, tagsFrom, WIKI } from './brain';

/**
 * The structure of a new brain: sources stay in raw/ as they came, wiki/ holds what was learned from them, and
 * the index keeps it easy to find. BRAIN.md has the rules, for people and for models that write in it.
 */

const PRIVATE = '# Pages with this tag never go to a model outside your network';

/** The top of a BRAIN.md. `more`: other lines that the user has in there. */
const header = ({ name, description, localOnly }: BrainHead, more = ''): string => `---
name: ${name}
description: ${JSON.stringify(description)}
${localOnly.length > 0 ? `${PRIVATE}:\nlocal-only: ${localOnly.join(', ')}` : `${PRIVATE}. Take the "# " away to use it, or name another tag:\n# local-only: private`}
${more}---
`;

/** What /learn does with a new page (tools/learn.ts). Every BRAIN.md that AutomCode has written holds these two lines. */
const TITLE_RULE = '- A page starts with `# ` and its title, and then says in one sentence what it is about.';
const INDEX_RULE = '- A new page gets its line in `wiki/index.md`: `- [[Name of the page]]: what it holds`.';

/** Two lines as they were before 0.14.0. */
const OLDER = ['| `wiki/log.md` | What was added or changed, and when |', `${INDEX_RULE} Every change gets one in \`wiki/log.md\`.`];

/**
 * What a BRAIN.md says, and what the user has `added` to the text that AutomCode wrote. That is missing when /learn can't know
 * what a page needs: the brain has `other` rules altogether, in there or for another program, or none at all.
 */
export async function rulesOf(brain: Pick<Brain, 'dir' | 'name' | 'description'>): Promise<{ text: string; added?: string; other?: string }> {
  const text = await readFile(path.join(brain.dir, HEAD_FILE), 'utf8').then(toLf, () => '');
  const { body } = splitHead(text);
  const programs = await Promise.all(['CLAUDE.md', 'AGENTS.md'].map((name) => stat(path.join(brain.dir, name)).then(() => true, () => false)));
  if (programs.includes(true) || ![TITLE_RULE, INDEX_RULE].every((rule) => text.includes(rule))) {
    return { text, other: programs.includes(true) || body.trim() ? 'has rules of its own' : 'has no rules for its pages' };
  }
  const ours = [...rules(brain).split('\n'), ...OLDER];
  return { text, added: body.split('\n').filter((line) => line.trim() && !ours.includes(line)).join('\n') };
}

const rules = ({ name, description }: Pick<BrainHead, 'name' | 'description'>): string => `
# ${name}

${description || 'What this brain is about.'}

| Where | What |
|---|---|
| \`inbox/\` | New notes and files that aren't sorted yet |
| \`raw/\` | Sources as they came. They are never changed |
| \`wiki/\` | What was learned from them: a page for each topic. Chats look only in here |
| \`wiki/index.md\` | A line for each page, below a heading for its topic |

## Rules for the pages

- A page has one topic. Add to a page before you start another one about the same thing.
${TITLE_RULE}
- Related pages are linked: \`[[Name of the page]]\`.
- A fact names its source: a file in \`raw/\`, a link, or who said it and when.
- What a model suggested is marked as a suggestion, not as a decision of the user.
- What turned out to be wrong is corrected where it stands.
${INDEX_RULE}
`;

const INDEX_FILE = `# Index

<!-- A line for each page, below a heading for its topic. The headings are what AutomCode tells a model about this brain.

## Name of the topic

- [[Name of the page]]: what it holds
-->
`;

/** Creates what a folder needs to be a brain. What is there stays as it is. Returns what is new. */
export async function createBrain(dir: string, head: BrainHead): Promise<string[]> {
  const made: string[] = [];
  for (const folder of [INBOX, 'raw', WIKI]) if (await mkdir(path.join(dir, folder), { recursive: true })) made.push(`${folder}/`);
  // on Linux, Index.md is another file than index.md
  const hasIndex = (await readdir(path.join(dir, WIKI))).some((name) => name.toLowerCase() === INDEX);
  const files = [[HEAD_FILE, header(head) + rules(head)], ...(hasIndex ? [] : [[`${WIKI}/${INDEX}`, INDEX_FILE]])];
  for (const [file, text] of files) {
    try {
      await writeFile(path.join(dir, file), text, { flag: 'wx' });
      made.push(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  return made;
}

// ---------- repair ----------

/** The lines of a header with its last "---", and of one without it: there, a "# " can be the title of the text. */
const CLOSED = /^((?:\n*[\w-]+:.*\n|(?:[ \t]+\S|- |#).*\n)*)\n*---[ \t]*(?:\n|$)/;
const OPEN = /^\n*((?:(?:[\w-]+:|[ \t]+\S|- |# (?:Pages with this tag|local-only)).*\n)*)/;
/** What AutomCode writes into a header: a key with the lines that belong to its value, or a comment. */
const OWN = /^(?:(?:name|description|local[-_ ]?only):.*\n(?:(?:[ \t]|- ).*\n|\n)*|# (?:Pages with this tag|local-only).*\n)/gim;

/**
 * The header of a BRAIN.md that can't be used, and all other text. Its lines can stand below an empty line or a title,
 * have only one "---" or none, or be in a code block, as models write them.
 */
function takeApart(text: string): { head: string; body: string } {
  for (const m of text.matchAll(/^(?:---[ \t]*\n)?/gm)) {
    if (m.index > 0 && !m[0]) continue;
    let before = text.slice(0, m.index);
    // further down, it is an example or a part of the text
    if (!before.split('\n').every((l) => /^(?:\s*$|#|```)/.test(l))) break;
    const rest = text.slice(m.index + m[0].length);
    const found = CLOSED.exec(rest) ?? OPEN.exec(rest);
    if (!found || found[1].search(OWN) < 0) continue;
    let after = rest.slice(found[0].length);
    if (/(?:^|\n)```.*\n$/.test(before)) {
      before = before.replace(/```.*\n$/, '');
      after = after.startsWith('```') ? after.replace(/^.*\n?/, '') : after.replace(/\n```\s*$/, '\n');
    }
    return { head: found[1], body: before + after };
  }
  return { head: '', body: text };
}

/** BRAIN.md in any encoding that Windows writes. */
async function readAny(dir: string): Promise<TextFile | undefined> {
  const buf = await readFile(path.join(dir, HEAD_FILE)).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!buf) return undefined;
  const encoding = buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : (buf[0] === 0xff && buf[1] === 0xfe) || buf[1] === 0 ? 'utf-16le' : isUtf8(buf) ? 'utf-8' : 'windows-1252';
  const file = decodeText(Buffer.from(new TextDecoder(encoding).decode(buf)));
  return file.ok ? { ...file, text: file.text.replace(/\n?$/, '\n') } : undefined;
}

/** What can still be read in a BRAIN.md that can't be used, so the user has less to type. Undefined without the file. */
export async function brokenHead(dir: string): Promise<BrainHead | undefined> {
  const file = await readAny(dir);
  if (!file) return undefined;
  const { head, body } = takeApart(file.text);
  const parsed = parseSkill(`---\n${head.replace(/^(?:name|description):/gim, (key) => key.toLowerCase())}---\n`);
  const { name = '', description = '' } = 'fields' in parsed ? parsed.fields : {};
  // without a header, the first sentence that is no title often says what the brain is about
  const about = head ? description : (body.split('\n').find((l) => /^[\p{L}\p{N}]/u.test(l)) ?? '');
  // in a text without a header, the lines below it aren't tags
  const tags = localOnlyIn(head || (/^local[-_ ]?only:.*/im.exec(body)?.[0] ?? ''));
  return { name: brainNameFrom(name || dir), description: cut(oneLine(about), 200), localOnly: tags.filter((t) => tagsFrom(t)?.length) };
}

/** Writes the header of a BRAIN.md anew, and keeps all other text of the file. Returns what is still wrong; then nothing is written. */
export async function repairHead(dir: string, head: BrainHead): Promise<string | undefined> {
  const file = await readAny(dir);
  if (!file) return undefined;
  const old = takeApart(file.text);
  const body = old.body.trim() ? `\n${old.body.replace(/^\n+/, '')}` : rules(head);
  const text = header(head, old.head.replace(OWN, '')) + body;
  const now = headOf(text, dir);
  if ('problem' in now) return now.problem;
  await writeFile(path.join(dir, HEAD_FILE), encodeText(text, { ...file, bom: false }));
  return undefined;
}
