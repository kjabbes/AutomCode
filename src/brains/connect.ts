import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BrainHead, HEAD_FILE, INDEX, WIKI } from './brain';

/**
 * The structure of a new brain: sources stay in raw/ as they came, wiki/ holds what was learned from them, and
 * the index keeps it easy to find. BRAIN.md has the rules, for people and for models that write in it.
 */

const PRIVATE = '# Pages with this tag never go to a model outside your network';

const headFile = ({ name, description, localOnly }: BrainHead): string => `---
name: ${name}
description: ${JSON.stringify(description)}
${localOnly.length > 0 ? `${PRIVATE}:\nlocal-only: ${localOnly.join(', ')}` : `${PRIVATE}. Take the "# " away to use it, or name another tag:\n# local-only: private`}
---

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
- A page starts with \`# \` and its title, and then says in one sentence what it is about.
- Related pages are linked: \`[[Name of the page]]\`.
- A fact names its source: a file in \`raw/\`, a link, or who said it and when.
- What a model suggested is marked as a suggestion, not as a decision of the user.
- What turned out to be wrong is corrected where it stands.
- A new page gets its line in \`wiki/index.md\`: \`- [[Name of the page]]: what it holds\`.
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
  for (const folder of ['inbox', 'raw', WIKI]) if (await mkdir(path.join(dir, folder), { recursive: true })) made.push(`${folder}/`);
  const files = [
    [HEAD_FILE, headFile(head)],
    [`${WIKI}/${INDEX}`, INDEX_FILE],
  ];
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
