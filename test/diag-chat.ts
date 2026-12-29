import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { startMockServer } from '../scripts/mock-llm.mjs';
import { ChatSession, SessionSettings, WorkspaceInfo } from '../src/chat/session';
import { IS_WINDOWS } from '../src/context/paths';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from '../src/exec/policy';
import { scriptsFolder } from '../src/home';
import { createGuardedFetch } from '../src/net/guard';
import type { Approval, AssistantItem, ToolItem } from '../src/shared/protocol';
import { THREAD } from './documents';

/**
 * What the tests of Diag share: a chat with the mock server, and folders that are gone at the end. The chats
 * start PowerShell many times, so their tests are in several files, which run at the same time.
 */

/** PowerShell scripts only run on Windows, like the other command tests. */
export const WINDOWS = { skip: !IS_WINDOWS };
const temps: string[] = [];
export let mock: Awaited<ReturnType<typeof startMockServer>>;

before(async () => {
  mock = await startMockServer({ port: 0, quiet: true, tokenDelayMs: 0, busySeconds: 0.01 });
});
after(async () => {
  await mock.close();
  // a chat may still be saving its last step
  await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })));
});

export async function tempDir(name: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `automcode-diag-${name}-`));
  temps.push(dir);
  return dir;
}

export const exists = (p: string): Promise<boolean> => access(p).then(
  () => true,
  () => false,
);

export interface ChatOptions {
  root?: string;
  trusted?: boolean;
  auto?: boolean;
  settings?: Partial<SessionSettings>;
  /** AutomCode's own folder; a new one when missing */
  home?: string;
  /** gets the problems of AutomCode itself; without it, one ends the test */
  problems?: string[];
  /** starts in place of ssh */
  ssh?: readonly string[];
  /** answers the cards; undefined leaves one open */
  decide?(card: Approval, session: ChatSession): string | undefined;
}

export async function chat(o: ChatOptions = {}) {
  const settings: SessionSettings = {
    servers: [], serverUrl: mock.url, apiStyle: 'auto', model: '', models: {}, contextWindow: 8192, temperature: 0.2, timeoutSec: 30, allowedHosts: [],
    autoScope: 'editsAndSafeCommands', safeCommands: DEFAULT_SAFE_COMMANDS, deniedCommands: DEFAULT_DENIED_COMMANDS, shell: 'powershell', maxIterations: 25,
    suggestNextStep: true, diagnostics: false, transcriptsFolder: '', skillsFolder: '', brains: [], brainsOff: [], summaryModel: '', hiddenModels: [], ...o.settings,
  };
  const workspace: WorkspaceInfo = { roots: o.root ? [o.root] : [], trusted: o.trusted ?? true, excludes: [], newFileEol: '\n' };
  const cards: Approval[] = [];
  const home = o.home ?? (await tempDir('chat'));
  const scripts = scriptsFolder(home);
  const session = new ChatSession({
    net: createGuardedFetch(() => [new URL(mock.url).host]),
    settings: () => settings,
    apiKeys: async () => ({}),
    log: () => undefined,
    problem: (where, e) => {
      if (!o.problems) throw new Error(`${where}: ${String(e)}`);
      o.problems.push(`${where}: ${String(e)}`);
    },
    workspace: () => workspace,
    home,
    documentThread: THREAD,
    ssh: o.ssh,
  });
  session.attach((e) => {
    if (e.type !== 'itemUpdate' || e.item.kind !== 'tool' || e.item.state !== 'waiting' || !e.item.approval) return;
    const { id, approval } = e.item;
    cards.push(approval);
    const choice = o.decide?.(approval, session);
    if (choice) setTimeout(() => session.decide(id, choice), 0);
  });
  await session.findServer();
  session.setAuto(o.auto ?? false);
  /** the files of this chat's folder, without the ones of the system check */
  const files = async (): Promise<string[]> => {
    const dirs = await readdir(scripts).catch(() => []);
    const all = await Promise.all(dirs.map(async (d) => (await readdir(path.join(scripts, d))).filter((f) => !f.startsWith('system-')).map((f) => path.join(scripts, d, f))));
    return all.flat();
  };
  return { session, cards, settings, workspace, scripts, files };
}

export const RUN = (): string => 'run';
/** Without the system check that every Diag chat starts with (test/system.test.ts). */
export const rows = (s: ChatSession): ToolItem[] => s.items.filter((i): i is ToolItem => i.kind === 'tool' && i.tool !== 'check_system');
export const replies = (s: ChatSession): AssistantItem[] => s.items.filter((i): i is AssistantItem => i.kind === 'assistant');
export const script = (text: string, purpose = 'Look at this PC', computer?: string): string => `script ${JSON.stringify({ purpose, script: text, computer })}`;
export const block = (text: string): string => `block ${JSON.stringify({ script: text })}`;
/** The system checks: the one of this PC, and those of other computers. */
export const checks = (s: ChatSession): ToolItem[] => s.items.filter((i): i is ToolItem => i.kind === 'tool' && i.tool === 'check_system');
/** What the tools gave the model in this chat. */
export const results = (): string[] => mock.stats.bodies.at(-1)?.messages.filter((m: { role: string }) => m.role === 'tool').map((m: { content: string }) => m.content);
/** Everything the model was sent in the latest request. */
export const sent = (): string => JSON.stringify(mock.stats.bodies.at(-1));
export const offered = (): string[] => ((mock.stats.bodies.at(-1)?.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
