import * as vscode from 'vscode';
import type { ChatSession, ServerSummary } from '../chat/session';
import type { ApiKeyStore } from '../keys';
import { checkUrl, classifyHost, createGuardedFetch } from '../net/guard';
import { createProvider, probeServer, ProbeOutcome, ProbeTarget } from '../providers/discovery';
import { allowedHostsFor, parseServerUrl, readServers, resolveRef, ServerView } from '../providers/servers';
import type { ModelInfo } from '../providers/types';
import { readSettings } from '../settings';
import { type Mode, MODE_LABEL, MODES } from './protocol';

export interface ServerCommandDeps {
  session: ChatSession;
  keys: ApiKeyStore;
  openSettings(): Promise<void>;
}

const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('automcode');

type ModelItem = vscode.QuickPickItem & {
  server?: ServerSummary;
  modelId?: string;
  cloud?: boolean;
  action?: 'find' | 'settings' | 'add' | 'key';
};

/** The header's picker: the models of every server, grouped by server. Picking one sets the default. */
export async function selectModel(d: ServerCommandDeps): Promise<void> {
  const status = d.session.status;
  const list = d.session.serverList;
  const several = list.length > 1;
  const routes = status.routes ?? {};
  const tags = (server: string, model: string): string[] => {
    const out = status.server === server && status.model === model ? ['default'] : [];
    for (const mode of MODES) {
      const r = routes[mode];
      if (r?.routed && r.server === server && r.model === model) out.push(MODE_LABEL[mode]);
    }
    return out;
  };

  const items: ModelItem[] = [];
  for (const s of list) {
    if (several) items.push({ label: `${s.name} · ${s.kind === 'remote' ? `Remote · ${s.host}` : s.host}`, kind: vscode.QuickPickItemKind.Separator });
    if (!s.connected) {
      items.push(
        s.needsKey
          ? { label: `$(key) Set the API key for ${s.name}`, detail: s.problem, action: 'key', server: s }
          : { label: `$(warning) ${s.name} isn't connected`, detail: s.problem, action: 'find', server: s },
      );
      continue;
    }
    const models: ModelInfo[] = [...s.models];
    if (s.model && !models.some((m) => m.id === s.model)) models.unshift({ id: s.model, remote: false, detail: 'set in automcode.servers' });
    if (models.length === 0) {
      items.push({ label: '$(info) No model list', detail: `Name the model as "model" in the automcode.servers entry of ${s.name}.`, action: 'settings' });
    }
    for (const m of models) {
      const t = tags(s.name, m.id);
      items.push({
        label: m.remote ? `$(cloud) ${m.id}` : m.id,
        description: t.length ? t.join(' · ') : m.detail,
        detail: m.remote ? "Runs in the cloud, so AutomCode won't use it." : undefined,
        server: s,
        modelId: m.id,
        cloud: m.remote,
      });
    }
  }
  if (items.length > 0) items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  items.push(
    { label: '$(add) Add LLM server…', action: 'add' },
    { label: '$(refresh) Find LLM servers again', action: 'find' },
    { label: '$(gear) Open AutomCode settings', action: 'settings' },
  );
  const routed = MODES.some((m) => routes[m]?.routed);
  const pick = await vscode.window.showQuickPick(items, {
    title: 'AutomCode: Select Model',
    placeHolder: list.length === 0 ? 'No LLM server connected' : `The default model for every mode${routed ? ' without its own in automcode.models' : ''}`,
    matchOnDescription: true,
  });
  if (!pick) return;
  if (pick.action === 'add') return addServer(d);
  if (pick.action === 'key') return setApiKey(d, pick.server);
  if (pick.action === 'find') return d.session.findServer();
  if (pick.action === 'settings') return d.openSettings();
  if (pick.cloud) {
    void vscode.window.showWarningMessage(`${pick.modelId} runs in the cloud. AutomCode only uses models that run on your server.`);
    return;
  }
  if (pick.server && pick.modelId) await setDefault(list, pick.server, pick.modelId);
}

/**
 * Writes automcode.model: the model name when that finds this server, else the server's name
 * when this is its model. A model name always means the first server that has it.
 */
async function setDefault(list: ServerSummary[], server: ServerSummary, model: string): Promise<void> {
  const views: ServerView[] = list;
  const index = list.indexOf(server);
  const byModel = resolveRef(model, views);
  const byName = resolveRef(server.name, views);
  let value = model;
  if (!(byModel.ok && byModel.index === index) && byName.ok && byName.index === index && byName.model === model) value = server.name;
  else if (!(byModel.ok && byModel.index === index)) {
    const first = byModel.ok ? list[byModel.index].name : 'another server';
    void vscode.window.showInformationMessage(
      `${model} is also on ${first}, which comes first in automcode.servers, so AutomCode uses that copy. To use the one on ${server.name}, set "model": "${model}" in its entry, then choose ${server.name} again.`,
    );
  }
  await writeChoice(value);
}

/** Sets the default model, or one mode's, where it counts: a value the workspace has wins over the user's. */
async function writeChoice(value: string, mode?: Mode): Promise<void> {
  const c = config();
  const target = (inWorkspace: boolean) => (inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  if (!mode) return c.update('model', value, target(c.inspect('model')?.workspaceValue !== undefined));
  const models = c.inspect<Record<string, unknown>>('models');
  const inWorkspace = models?.workspaceValue?.[mode] !== undefined;
  await c.update('models', { ...(inWorkspace ? models?.workspaceValue : models?.globalValue), [mode]: value }, target(inWorkspace));
}

const warnedPlainHttp = new Set<string>();

/**
 * A key sent over plain http can be read by anyone on the network who sees the traffic, so the user
 * hears it once per server, before typing the key. The key is still accepted: LAN servers often
 * have no https (section 8). Loopback never leaves the PC, so it gets no warning.
 */
function warnPlainHttp(baseUrl: string): void {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || classifyHost(url.hostname) === 'loopback' || warnedPlainHttp.has(url.host)) return;
  warnedPlainHttp.add(url.host);
  void vscode.window.showWarningMessage(
    `The key for ${url.host} goes over plain http, so anyone on that network who can see the traffic can read it. Use https, or keep the server on this PC.`,
  );
}

async function askKey(name: string, host: string, baseUrl: string): Promise<string | undefined> {
  warnPlainHttp(baseUrl);
  const key = await vscode.window.showInputBox({
    title: `AutomCode: API key for ${name === host ? host : `${name} (${host})`}`,
    prompt: "Kept in VS Code's secret storage and sent only to this server.",
    password: true,
    ignoreFocusOut: true,
  });
  return key?.trim() || undefined;
}

/** Stores a key for a server: the one that asked for it, the only one, or the one you pick. */
export async function setApiKey(d: ServerCommandDeps, preferred?: ServerSummary): Promise<void> {
  const list = d.session.serverList;
  let target = preferred;
  if (!target) {
    const needing = list.filter((s) => s.needsKey);
    if (needing.length === 1) target = needing[0];
    else if (list.length === 1) target = list[0];
    else if (list.length === 0) {
      const choice = await vscode.window.showInformationMessage('No LLM server is set up yet. Add one; AutomCode asks for its key if it needs one.', 'Add LLM Server');
      if (choice) await addServer(d);
      return;
    } else {
      const pick = await vscode.window.showQuickPick(
        list.map((s) => ({ label: s.name, description: s.host, detail: s.needsKey ? 'Needs an API key' : undefined, server: s })),
        { title: 'AutomCode: Set API Key', placeHolder: 'Which server is the key for?' },
      );
      if (!pick) return;
      target = pick.server;
    }
  }
  const key = await askKey(target.name, target.host, target.baseUrl);
  if (!key) return;
  await d.keys.set(target.baseUrl, key);
  await d.session.findServer();
}

export async function clearApiKey(d: ServerCommandDeps): Promise<void> {
  const stored = Object.keys(await d.keys.all());
  if (stored.length === 0) {
    void vscode.window.showInformationMessage('No API keys are stored.');
    return;
  }
  const base = await vscode.window.showQuickPick(stored, { title: 'AutomCode: Clear API Key' });
  if (!base) return;
  await d.keys.delete(base);
  await d.session.findServer();
}

function connecting<T>(host: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `AutomCode: connecting to ${host}…` }, task);
}

type UseItem = vscode.QuickPickItem & { use: 'default' | Mode | 'none' };

/**
 * Asks for a URL (as the server's docs give it), the API key if the server wants one, and the model,
 * then adds the server to automcode.servers. Nothing is written before the last step, the key included.
 */
export async function addServer(d: ServerCommandDeps): Promise<void> {
  const title = 'AutomCode: Add LLM Server';
  const raw = await vscode.window.showInputBox({
    title,
    prompt: "The server's URL as its docs give it. AutomCode works out the API from it.",
    placeHolder: 'http://127.0.0.1:11434, https://llm.example.com/v1/chat/completions or …/v1/messages',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v.trim()) return undefined;
      const r = parseServerUrl(v);
      return 'error' in r ? r.error : undefined;
    },
  });
  const url = raw?.trim();
  if (!url) return;
  const location = parseServerUrl(url);
  if ('error' in location) return;
  const host = new URL(location.baseUrl).host;

  const s = readSettings();
  // the URL was typed in for this, so the guard lets its host through; https for public hosts still applies
  const allowed = [...allowedHostsFor(s), location.baseUrl];
  const blocked = checkUrl(location.baseUrl, allowed);
  if (!blocked.ok) {
    void vscode.window.showErrorMessage(blocked.reason ?? `AutomCode won't contact ${host}.`);
    return;
  }
  const net = createGuardedFetch(() => allowed);
  const target: ProbeTarget = { baseUrl: location.baseUrl, apiPrefix: location.apiPrefix, apiStyle: location.style ?? 'auto', styleFixed: false };
  let key: string | undefined = (await d.keys.all())[location.baseUrl];
  let probe: ProbeOutcome = await connecting(host, () => probeServer(net, target, { key }));
  let newKey: string | undefined;
  if (probe.needsKey) {
    newKey = await askKey(host, host, location.baseUrl);
    if (!newKey) return;
    key = newKey;
    probe = await connecting(host, () => probeServer(net, target, { key }));
  }

  let models: ModelInfo[] = [];
  let listed = false;
  if (probe.endpoint) {
    try {
      models = await createProvider(probe.endpoint, net, key).listModels(AbortSignal.timeout(5000));
      listed = true;
    } catch {
      // no model list: the entry has to name the model
    }
  } else if (probe.needsKey) {
    void vscode.window.showErrorMessage(`${probe.problem ?? `${host} refused the key.`} Nothing was added.`);
    return;
  } else {
    const choice = await vscode.window.showWarningMessage(`${probe.problem ?? `${host} didn't answer.`} Add it anyway?`, { modal: true }, 'Add Anyway');
    if (choice !== 'Add Anyway') return;
  }

  const local = models.filter((m) => !m.remote);
  let model: string | undefined;
  if (local.length > 0) {
    const pick = await vscode.window.showQuickPick([...local.map((m) => ({ label: m.id, description: m.detail, id: m.id })), { label: 'Decide later', description: 'use the first model the server lists', id: '' }], {
      title,
      placeHolder: `Which model should AutomCode use on ${host}?`,
      ignoreFocusOut: true,
    });
    if (!pick) return;
    model = pick.id || undefined;
  } else {
    // without a model list the server only works with a name; one that lists none yet, or isn't answering, can get it later
    const needed = probe.endpoint !== undefined && !listed;
    const why = !probe.endpoint ? `${host} isn't answering now.` : listed ? `${host} lists no local model yet.` : `${host} has no model list, so AutomCode needs the name.`;
    const typed = await vscode.window.showInputBox({
      title,
      prompt: `${why} Enter the model name as the server's docs give it.`,
      placeHolder: needed ? 'Model name' : 'Model name, or leave it empty to decide later',
      ignoreFocusOut: true,
      validateInput: (v) => (needed && !v.trim() ? 'A model name is needed.' : undefined),
    });
    if (typed === undefined) return;
    model = typed.trim() || undefined;
  }

  // what is there so far; with nothing configured, keep the servers that work now
  const c = config();
  const stored = c.inspect<unknown[]>('servers')?.globalValue;
  let entries: unknown[] = Array.isArray(stored) ? [...stored] : [];
  let fromServerUrl = false;
  if (entries.length === 0 && d.session.serverSource === 'discover') {
    entries = d.session.serverList.filter((x) => x.connected).map((x) => ({ url: x.baseUrl, name: x.name }));
  } else if (entries.length === 0 && d.session.serverSource === 'url' && s.serverUrl) {
    entries = [{ url: s.serverUrl, ...(s.apiStyle !== 'auto' ? { apiStyle: s.apiStyle } : {}) }];
    fromServerUrl = true;
  }
  const before = readServers({ servers: entries, serverUrl: '', apiStyle: 'auto' }).entries;
  const same = before.find((e) => e.baseUrl === location.baseUrl && e.apiPrefix === location.apiPrefix && e.model === model);
  if (same) {
    // adding it again is how some people fix a refused key, so the new key counts
    if (newKey) {
      await d.keys.set(location.baseUrl, newKey);
      await d.session.findServer();
    }
    void vscode.window.showInformationMessage(`This server is already in automcode.servers as ${same.name}.${newKey ? ' Its new API key is stored.' : ''}`);
    return;
  }
  const added = readServers({ servers: [...entries, { url, model }], serverUrl: '', apiStyle: 'auto' }).entries.at(-1);
  const name = added?.name ?? host;

  let use: UseItem['use'] = 'default';
  if (before.length > 0) {
    const options: UseItem[] = [
      { label: 'Every mode', description: 'make it the default', use: 'default' },
      ...MODES.map((m): UseItem => ({ label: `${MODE_LABEL[m]} mode`, description: 'the other modes keep their model', use: m })),
      { label: 'Only add it', description: 'choose it later in the model picker', use: 'none' },
    ];
    const pick = await vscode.window.showQuickPick(options, { title, placeHolder: `Which modes should use ${model ?? name}?`, ignoreFocusOut: true });
    if (!pick) return;
    use = pick.use;
  }

  const entry: Record<string, string> = { url };
  if (model) entry.model = model;
  entry.name = name;
  // the key first: the search that follows the new entry needs it
  if (newKey) await d.keys.set(location.baseUrl, newKey);
  await c.update('servers', [...entries, entry], vscode.ConfigurationTarget.Global);
  if (fromServerUrl) {
    await c.update('server.url', undefined, vscode.ConfigurationTarget.Global);
    await c.update('server.apiStyle', undefined, vscode.ConfigurationTarget.Global);
  }
  // the only server is the default by itself, unless a model set earlier says otherwise
  if (use === 'default') {
    if (before.length > 0 || s.model) await writeChoice(name);
  } else if (use !== 'none') {
    await writeChoice(name, use);
  }
  void vscode.window.showInformationMessage(`Added ${name}${model ? ` with ${model}` : ''} to automcode.servers.`);
}
