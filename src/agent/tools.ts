import { IS_WINDOWS } from '../context/paths';
import type { ToolSpec } from '../providers/types';
import type { Mode, ToolName } from '../shared/protocol';

/** The card shows this first, so that the user knows what a step is for without reading the code. */
const PURPOSE = 'What it does and why, for the user: one short sentence in plain words';

/** Short descriptions on purpose: small models follow short tool lists better. */
export const TOOL_SPECS: Record<ToolName, ToolSpec> = {
  read_file: {
    name: 'read_file',
    description: 'Read a file: text, or the text of a PDF, Word, Excel or PowerPoint file. Returns at most 400 lines; use offset to read further.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, relative to the project root' },
        offset: { type: 'integer', description: 'First line to read, starting at 1' },
        limit: { type: 'integer', description: 'Number of lines to read (max 400)' },
      },
      required: ['path'],
    },
  },
  read_skill: {
    name: 'read_skill',
    description:
      "Read a skill (see <available_skills>): its full instructions, or one file of it (references, assets or scripts) with path. Read only; never runs anything.",
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The skill name from <available_skills>' },
        path: { type: 'string', description: 'Optional: a file in the skill, such as references/api.md' },
      },
      required: ['name'],
    },
  },
  list_files: {
    name: 'list_files',
    description: 'List files and folders as a tree. Ignored and build folders are left out.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder, relative to the project root. Default: every folder you work in' },
        depth: { type: 'integer', description: 'Levels to show, 1 to 4. Default: 2' },
      },
    },
  },
  search_code: {
    name: 'search_code',
    description: 'Search file contents. Returns matching lines as path:line: text, at most 50.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to find (case-insensitive), or a regular expression if regex is true' },
        path: { type: 'string', description: 'Folder or file to search in, relative to the project root. Default: every folder you work in' },
        regex: { type: 'boolean', description: 'Treat query as a regular expression' },
      },
      required: ['query'],
    },
  },
  ask_user: {
    name: 'ask_user',
    description: 'Ask the user a question when the goal, the files or the expected behaviour is unclear. Offer 2 to 4 short options.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' }, description: '2 to 4 short answers' },
        recommended: { type: 'string', description: 'The option you recommend, if any' },
      },
      required: ['question', 'options'],
    },
  },
  read_link: {
    name: 'read_link',
    description:
      'Read a link the user gave: an API description (OpenAPI or Swagger JSON), a web page, or a text document. For an API add operation, schema or filter. For a page add part (a number), section (a heading) or find (a word or phrase). With only the link you get the overview, and part 1 of a page.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The link. Can be left out when one link is read in this chat' },
        operation: { type: 'string', description: 'API only: one endpoint, "GET /pets/{id}", or its operationId' },
        schema: { type: 'string', description: 'API only: one data type by name, e.g. "Pet"' },
        filter: { type: 'string', description: 'API only: the endpoints whose path, method, tag or summary contain this text' },
        part: { type: 'integer', description: 'Page only: a part of the page, numbered from 1' },
        section: { type: 'string', description: 'Page only: a heading of the page' },
        find: { type: 'string', description: 'Page only: a word or phrase; returns where it is in the page' },
      },
    },
  },
  replace_in_file: {
    name: 'replace_in_file',
    description:
      'Change part of a file. Each edit replaces one exact piece of the file: copy the search text from read_file output and include enough lines to match once.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: { search: { type: 'string' }, replace: { type: 'string' } },
            required: ['search', 'replace'],
          },
        },
      },
      required: ['path', 'edits'],
    },
  },
  write_file: {
    name: 'write_file',
    description: 'Create a file, or replace a whole file. Write the complete content: never leave out code with placeholders.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  delete_file: {
    name: 'delete_file',
    description: 'Delete a file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  run_command: {
    name: 'run_command',
    description: 'Run one command in the project root and get its output and exit code. Run one command per call.',
    parameters: {
      type: 'object',
      properties: { purpose: { type: 'string', description: PURPOSE }, command: { type: 'string' } },
      required: ['purpose', 'command'],
    },
  },
  run_diag_script: {
    name: 'run_diag_script',
    description: `Run a ${IS_WINDOWS ? 'PowerShell' : 'shell (sh)'} script on this PC to examine it: services, processes, event logs, disks, network, settings. Returns the exit code and the output. The script only reads and prints text; the user may have to approve it.`,
    parameters: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: PURPOSE },
        script: {
          type: 'string',
          description: IS_WINDOWS ? 'The complete script. Print long values, such as event messages, with Format-List. Write paths in full' : 'The complete script',
        },
        computer: { type: 'string', description: 'Only for another computer, after check_system: its name. The script is then written for its system. Leave it out for this PC' },
      },
      required: ['purpose', 'script'],
    },
  },
  check_system: {
    name: 'check_system',
    description: 'Connect to another computer that the user named, and find out which system it runs. Always do this before you write a script for it. This PC is checked already.',
    parameters: {
      type: 'object',
      properties: { computer: { type: 'string', description: 'Its name as the user gave it: a host name, an address, or user@host' } },
      required: ['computer'],
    },
  },
  save_page: {
    name: 'save_page',
    description: "Save one page in the user's second brain. AutomCode names the file, puts the title, the summary and the sources into it, and adds its line to the index. The user sees the whole page first.",
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'What the page is about, in 2 to 6 words' },
        summary: { type: 'string', description: 'One sentence that says what the page holds' },
        content: { type: 'string', description: 'The text of the page in Markdown, without the title and the summary' },
        topic: { type: 'string', description: "One of the brain's topics when one fits, else a new one in one or two words" },
        sources: { type: 'array', items: { type: 'string' }, description: 'The files and links of this chat that the text is based on' },
        brain: { type: 'string', description: 'The name of the brain' },
      },
      required: ['title', 'summary', 'content'],
    },
  },
};

/** The names of all tools. */
export const TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(TOOL_SPECS));

/** The same tool where paths start with a folder's name: its path says so, and run_command takes a folder when there are several. */
function withNames(spec: ToolSpec, folders: readonly string[]): ToolSpec {
  const parameters = structuredClone(spec.parameters) as { properties: Record<string, { type: string; description?: string; enum?: string[] }> };
  const { path } = parameters.properties;
  const from = "starting with the folder's name";
  if (path) path.description = path.description?.replace('relative to the project root', from) ?? `File path, ${from}`;
  if (spec.name === 'run_command' && folders.length > 1) {
    parameters.properties.folder = { type: 'string', enum: [...folders], description: `The folder to run it in. Default: ${folders[0]}` };
  }
  return { ...spec, description: spec.description.replace('the project root', folders.length > 1 ? 'a project folder' : folders[0]), parameters };
}

/** The tools as the model gets them. `folders`: the names of the projects, when paths start with them (context/place.ts). */
export function specsFor(names: readonly ToolName[], folders: readonly string[] = []): ToolSpec[] {
  return names.map((n) => (folders.length > 0 ? withNames(TOOL_SPECS[n], folders) : TOOL_SPECS[n]));
}

/** What every mode can do. Only for /learn, save_page comes to them (chat/session.ts). */
export const READ_TOOLS: ToolName[] = ['read_file', 'list_files', 'search_code', 'ask_user', 'read_link', 'read_skill'];
const BUILD_TOOLS: ToolName[] = [...READ_TOOLS, 'replace_in_file', 'write_file', 'delete_file', 'run_command'];

/**
 * Ask and Plan only read; Build can change files and run commands. Diag reads, runs single commands from
 * AutomCode's own list in exec/reads.ts (classifyDiagCommand), and is the only mode with
 * run_diag_script, where the user decides about everything but reading, and the only one that reaches
 * another computer. It never gets the write tools.
 */
export function toolsFor(mode: Mode): ToolName[] {
  if (mode === 'build') return BUILD_TOOLS;
  if (mode === 'diag') return [...READ_TOOLS, 'run_command', 'run_diag_script', 'check_system'];
  return READ_TOOLS;
}

export const CHANGING_TOOLS = new Set<ToolName>(['replace_in_file', 'write_file', 'delete_file', 'run_command', 'run_diag_script', 'save_page']);
