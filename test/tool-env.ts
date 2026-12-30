import { Focus } from '../src/context/paths';
import { Place } from '../src/context/place';
import { readDocument } from '../src/documents/read';
import { CheckpointStore } from '../src/edits/checkpoints';
import type { ToolEnv } from '../src/tools/execute';

/** What a tool gets in Manual mode with the whole project in focus, and what the test gives it. `home`: a folder for AutomCode's own files. */
export async function toolEnvFor(root: string, home: string, own: Pick<ToolEnv, 'ask'> & Partial<ToolEnv>): Promise<ToolEnv> {
  const place = own.place ?? new Place({ pins: [], roots: [root] });
  return {
    resultChars: 40_000,
    place,
    trusted: true,
    skills: [],
    focus: await Focus.create([root]),
    denied: [],
    auto: false,
    autoScope: 'editsAndSafeCommands',
    policy: { safe: [], denied: [] },
    home,
    readOnly: false,
    computers: new Map(),
    commands: '',
    doubted: new Set(),
    refused: new Set(),
    links: new Map(),
    seen: [],
    inSight: [],
    changed: [],
    chatHosts: new Set(),
    written: [],
    allowedHosts: [],
    shell: 'powershell',
    excludes: [],
    newFileEol: '\n',
    signal: new AbortController().signal,
    checkpoints: new CheckpointStore(home),
    hooks: {},
    update: () => undefined,
    addToFocus: async () => ({ place, focus: await Focus.create([root]) }),
    rememberDiff: () => undefined,
    // as the chat reads them, but without a thread
    documents: { read: (data, format) => readDocument(data, format) },
    ...own,
  };
}
