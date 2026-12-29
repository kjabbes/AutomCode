import * as vscode from 'vscode';
import { SessionSettings, WorkspaceInfo } from './chat/session';
import { expandFolder, samePath } from './context/paths';
import { DEFAULT_DENIED_COMMANDS, DEFAULT_SAFE_COMMANDS } from './exec/policy';
import { API_STYLES, ApiStyleSetting, readModeModels, readSummaryModel } from './providers/servers';
import { Appearance } from './shared/protocol';

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

function stringList(value: unknown, fallback: readonly string[]): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [...fallback];
}

/** The folders that are switched on, or off, in a setting such as { "D:/Brains/homelab": true }, each once. */
function foldersIn(value: unknown, wanted: boolean): string[] {
  const all = value && typeof value === 'object' ? Object.entries(value).flatMap(([folder, on]) => ((on === true) === wanted ? (expandFolder(folder) ?? []) : [])) : [];
  return all.filter((f, i) => all.findIndex((g) => samePath(f, g)) === i);
}

/**
 * The server, network, Auto and shell settings are machine-scoped in package.json, so a
 * workspace's .vscode/settings.json can't redirect AutomCode or widen what Auto may do.
 * automcode.model and automcode.models may differ per workspace: they only choose among the
 * configured servers.
 */
export function readSettings(): SessionSettings {
  const c = vscode.workspace.getConfiguration('automcode');
  const style = c.get<string>('server.apiStyle', 'auto');
  const servers = c.get<unknown>('servers');
  return {
    servers: Array.isArray(servers) ? servers : [],
    serverUrl: (c.get<string>('server.url', '') ?? '').trim(),
    apiStyle: (API_STYLES as readonly string[]).includes(style) ? (style as ApiStyleSetting) : 'auto',
    model: (c.get<string>('model', '') ?? '').trim(),
    models: readModeModels(c.get<unknown>('models')),
    contextWindow: Math.round(clamp(c.get('contextWindow'), 2048, 1_048_576, 32768)),
    temperature: clamp(c.get('temperature'), 0, 2, 0.2),
    timeoutSec: clamp(c.get('timeoutSec'), 10, 3600, 120),
    allowedHosts: stringList(c.get('network.allowedHosts'), []),
    autoScope: c.get<string>('auto.scope') === 'edits' ? 'edits' : 'editsAndSafeCommands',
    safeCommands: stringList(c.get('auto.safeCommands'), DEFAULT_SAFE_COMMANDS),
    deniedCommands: stringList(c.get('auto.deniedCommands'), DEFAULT_DENIED_COMMANDS),
    shell: c.get<string>('exec.shell') === 'pwsh' ? 'pwsh' : 'powershell',
    maxIterations: Math.round(clamp(c.get('agent.maxIterations'), 1, 200, 25)),
    suggestNextStep: c.get<unknown>('suggestNextStep') !== false,
    diagnostics: c.get<unknown>('diagnostics') === true,
    transcriptsFolder: (c.get<string>('transcripts.folder', '') ?? '').trim(),
    skillsFolder: expandFolder(c.get<string>('skills.folder', '') ?? '') ?? '',
    brains: foldersIn(c.get<unknown>('brains'), true),
    brainsOff: foldersIn(c.get<unknown>('brains'), false),
    summaryModel: readSummaryModel(c.get<unknown>('models')),
    hiddenModels: stringList(c.get('hiddenModels'), []),
  };
}

/** Workspace folders on disk, trust, files.exclude and the line ending for new files. */
export function readWorkspace(): WorkspaceInfo {
  // null asks for the value of the whole window: files.exclude can differ per folder, and VS Code logs a warning when neither is said
  const files = vscode.workspace.getConfiguration('files', null);
  const excludes = files.get<Record<string, unknown>>('exclude') ?? {};
  const eol = files.get<string>('eol', 'auto');
  return {
    roots: (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath),
    trusted: vscode.workspace.isTrusted,
    excludes: Object.entries(excludes)
      .filter(([, on]) => on === true)
      .map(([glob]) => glob),
    newFileEol: eol === '\r\n' ? '\r\n' : eol === '\n' ? '\n' : process.platform === 'win32' ? '\r\n' : '\n',
  };
}

const DAYS = { D: 1, W: 7, M: 30 };

/**
 * For how many days the cache folder keeps things: "10D", "2W" or "3M". Undefined when the setting says
 * something else, because a typing error must not delete anything.
 */
export function readCacheDays(): number | undefined {
  const c = vscode.workspace.getConfiguration('automcode');
  const [, count, unit] = /^([1-9]\d{0,2}):?([DWM])$/i.exec(String(c.get<unknown>('cache.keep'))) ?? [];
  return count ? Number(count) * DAYS[unit.toUpperCase() as keyof typeof DAYS] : undefined;
}

export type ChatLocation = 'secondarySideBar' | 'primarySideBar';

/** Where the chat and the Focus view live; package.json shows one pair of views per location. */
export function readLocation(): ChatLocation {
  const c = vscode.workspace.getConfiguration('automcode');
  return c.get<string>('location') === 'primarySideBar' ? 'primarySideBar' : 'secondarySideBar';
}

export function readAppearance(): Appearance {
  const c = vscode.workspace.getConfiguration('automcode');
  return {
    look: c.get<string>('appearance.theme') === 'vscode' ? 'vscode' : 'claude',
    font: c.get<string>('appearance.font') === 'serif' ? 'serif' : 'sans',
    nextStep: c.get<unknown>('suggestNextStep') !== false,
  };
}
