import type { ToolSpec } from '../providers/types';
import type { Mode, ToolName } from '../ui/protocol';

/** Short descriptions on purpose: small models follow short tool lists better. */
export const TOOL_SPECS: Record<ToolName, ToolSpec> = {
  read_file: {
    name: 'read_file',
    description: 'Read a text file. Returns at most 400 lines; use offset to read further.',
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
  list_files: {
    name: 'list_files',
    description: 'List files and folders as a tree. Ignored and build folders are left out.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder, relative to the project root. Default: the root' },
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
        path: { type: 'string', description: 'Folder or file to search in. Default: the whole focus' },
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
    description: 'Run one command in the project root (Windows PowerShell) and get its output and exit code. Run one command per call.',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  },
};

const READ_TOOLS: ToolName[] = ['read_file', 'list_files', 'search_code', 'ask_user'];
const ALL_TOOLS: ToolName[] = [...READ_TOOLS, 'replace_in_file', 'write_file', 'delete_file', 'run_command'];

/** Ask and Plan only read; Build can change files and run commands. */
export function toolsFor(mode: Mode): ToolName[] {
  return mode === 'build' ? ALL_TOOLS : READ_TOOLS;
}

export const CHANGING_TOOLS = new Set<ToolName>(['replace_in_file', 'write_file', 'delete_file', 'run_command']);
