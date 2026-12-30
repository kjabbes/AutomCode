import * as vscode from 'vscode';
import type { ServerSummary } from '../chat/models';
import type { ChatSession } from '../chat/session';
import type { ApiKeyStore } from '../keys';
import { checkUrl, classifyHost, createGuardedFetch } from '../net/guard';
import { createProvider, probeServer, ProbeOutcome, ProbeTarget } from '../providers/discovery';
import { allowedHostsFor, defaultModelOf, isHidden, modelsOf, parseServerUrl, planRoutes, readServers, resolveRef, type ServerEntry, uniqueName } from '../providers/servers';
import { blanksOf, fillBlanks, type Template } from '../providers/templates';
import { type ModelInfo, sameModel } from '../providers/types';
import { readSettings } from '../settings';
import { type Mode, MODE_LABEL, MODES } from '../shared/protocol';
import { messageOf, plural } from '../shared/text';
import { Change, config, references, setModel, Slot, SLOT_LABEL, SLOTS, unsetModel, writeHidden, writeModels } from './modelSettings';

export interface ServerCommandDeps {
  session: ChatSession;
  keys: ApiKeyStore;
  openSettings(): Promise<void>;
}

type ModelItem = vscode.QuickPickItem & {
  server?: ServerSummary;
  modelId?: string;
  cloud?: boolean;
  /** of the row "All N models": the whole list */
  all?: readonly ModelInfo[];
  action?: 'find' | 'settings' | 'add' | 'key' | 'assign' | 'manage';
};

const separator = (label = ''): vscode.QuickPickItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
const placeText = (s: ServerSummary): string => (s.kind === 'remote' ? `Remote · ${s.host}` : s.host);
const groupOf = (s: ServerSummary): vscode.QuickPickItem => separator(`${s.name} · ${placeText(s)}`);

/** What uses a server's model now: "default · Diag". */
function usedAs(session: ChatSession, server: ServerSummary, model: string): string {
  const status = session.status;
  const out = status.server === server.name && status.model === model ? ['default'] : [];
  for (const mode of MODES) {
    const r = status.routes?.[mode];
    if (r?.routed && r.server === server.name && r.model === model) out.push(MODE_LABEL[mode]);
  }
  return out.join(' · ');
}

/** An online API can list hundreds of models. Of more than this many, a picker shows those in use, and one row for the rest. */
const MANY = 30;

function modelItems(session: ChatSession, server: ServerSummary, models: readonly ModelInfo[], whole = false): ModelItem[] {
  const item = (m: ModelInfo): ModelItem => ({
    label: m.remote ? `$(cloud) ${m.id}` : m.id,
    description: usedAs(session, server, m.id) || m.detail,
    detail: m.remote ? "Runs in the cloud, so AutomCode won't use it." : undefined,
    server,
    modelId: m.id,
    cloud: m.remote,
  });
  if (whole || models.length <= MANY) return models.map(item);
  const near = models.filter((m) => m.id === server.model || usedAs(session, server, m.id));
  return [...near.map(item), { label: `$(list-unordered) All ${models.length} models of ${server.name}…`, server, all: models }];
}

/** Shows a list with models. Its row "All N models" leads to a list of its own. */
async function pickItem<T extends ModelItem>(session: ChatSession, items: T[], options: vscode.QuickPickOptions): Promise<T | ModelItem | undefined> {
  const pick = await vscode.window.showQuickPick(items, { ...options, matchOnDescription: true });
  if (!pick?.all || !pick.server) return pick;
  return vscode.window.showQuickPick(modelItems(session, pick.server, pick.all, true), { ...options, placeHolder: `The models of ${pick.server.name}: type a part of the name`, matchOnDescription: true });
}

/** The header's picker: the models of every server, grouped by server. Picking one sets the default, or the model of this mode when it has one of its own. */
export async function selectModel(d: ServerCommandDeps, mode?: Mode): Promise<void> {
  // by the settings: a model of its own that is the same as the default, or isn't there, counts too
  const slot = references().find((r) => r.slot === mode)?.slot ?? 'default';
  const list = d.session.serverList;
  const items: ModelItem[] = [];
  for (const s of list) {
    if (list.length > 1) items.push(groupOf(s));
    if (!s.connected) {
      items.push(
        s.needsKey
          ? { label: `$(key) Set the API key for ${s.name}`, detail: s.problem, action: 'key', server: s }
          : { label: `$(warning) ${s.name} isn't connected`, detail: s.problem, action: 'find', server: s },
      );
      continue;
    }
    const models = modelsOf(s);
    const shown = models.filter((m) => !isHidden(s, m.id));
    if (models.length === 0) {
      items.push({ label: '$(info) No model list', detail: `Name the model as "model" in the automcode.servers entry of ${s.name}.`, action: 'settings' });
    } else if (shown.length === 0) {
      items.push({ label: `$(info) Every model of ${s.name} is hidden`, detail: 'Manage LLMs shows them again.', action: 'manage' });
    }
    items.push(...modelItems(d.session, s, shown));
  }
  if (items.length > 0) items.push(separator());
  items.push(
    { label: '$(checklist) Assign models to modes…', description: 'a model of its own for Diag, for example', action: 'assign' },
    { label: '$(edit) Manage LLMs…', description: 'change a server, hide models', action: 'manage' },
    { label: '$(add) Add LLM server…', action: 'add' },
    { label: '$(refresh) Find LLM servers again', action: 'find' },
    { label: '$(gear) Open AutomCode settings', action: 'settings' },
  );
  const routed = MODES.some((m) => d.session.status.routes?.[m]?.routed);
  const pick = await pickItem(d.session, items, {
    title: 'AutomCode: Select Model',
    placeHolder:
      list.length === 0
        ? 'No LLM server connected'
        : slot === 'default'
          ? `The default model for every mode${routed ? ' without its own in automcode.models' : ''}`
          : `The model for ${SLOT_LABEL[slot]}. The other modes keep theirs`,
  });
  if (!pick) return;
  if (pick.action === 'assign') return assignModels(d);
  if (pick.action === 'manage') return manageLlms(d);
  if (pick.action === 'add') return addServer(d);
  if (pick.action === 'key') return setApiKey(d, pick.server);
  if (pick.action === 'find') return d.session.findServer();
  if (pick.action === 'settings') return d.openSettings();
  if (pick.cloud) {
    void vscode.window.showWarningMessage(`${pick.modelId} runs in the cloud. AutomCode only uses models that run on your server.`);
    return;
  }
  if (pick.server && pick.modelId) await writeModels([setModel(slot, nameFor(list, pick.server, pick.modelId))]);
}

/**
 * How the settings name a server's model: by the model's name when that finds this server, else by the
 * server's name when this is its model. A model name always means the first server that has it.
 */
function nameFor(list: readonly ServerSummary[], server: ServerSummary, model: string): string {
  const index = list.indexOf(server);
  const byModel = resolveRef(model, list);
  if (byModel.ok && byModel.index === index) return model;
  const byName = resolveRef(server.name, list);
  if (byName.ok && byName.index === index && byName.model === model) return server.name;
  const first = byModel.ok ? list[byModel.index].name : 'another server';
  void vscode.window.showInformationMessage(
    `${model} is also on ${first}, which comes first in automcode.servers, so AutomCode uses that copy. To use the one on ${server.name}, set "model": "${model}" in its entry, then choose ${server.name} again.`,
  );
  return model;
}

type Choice = { server: ServerSummary; model: string };

/** The models of a server that a mode can get. */
const offered = (s: ServerSummary): ModelInfo[] => (s.connected ? modelsOf(s).filter((m) => !m.remote && !isHidden(s, m.id)) : []);

/** Asks for a model of the connected servers, or for none: `none` is the last item. Undefined when the list is closed. */
async function pickModel(d: ServerCommandDeps, list: readonly ServerSummary[], options: { title: string; placeHolder: string }, none: vscode.QuickPickItem): Promise<Choice | 'none' | undefined> {
  const items: ModelItem[] = [];
  for (const s of list) {
    const models = offered(s);
    if (models.length > 0 && list.length > 1) items.push(groupOf(s));
    items.push(...modelItems(d.session, s, models));
  }
  if (items.length > 0) items.push(separator());
  items.push(none);
  const pick = await pickItem(d.session, items, options);
  if (!pick) return undefined;
  return pick.server && pick.modelId ? { server: pick.server, model: pick.modelId } : 'none';
}

/** What AutomCode picks by itself, or falls back to, for the text of an item. */
function defaultOf(list: readonly ServerSummary[], ref: string): string {
  const c = planRoutes(list, ref, {}).default;
  return c ? `${c.model} on ${list[c.index].name}` : 'no model';
}

/** A model of its own for the default, a mode or the summaries: automcode.model and automcode.models without settings.json. */
export async function assignModels(d: ServerCommandDeps): Promise<void> {
  const title = 'AutomCode: Assign Models to Modes';
  const { status, serverList: list } = d.session;
  const { model, summaryModel } = readSettings();
  const own = new Set(references().map((r) => r.slot));
  const current = (slot: Slot): { description: string; detail?: string } => {
    if (slot === 'summary') {
      if (!summaryModel) return { description: 'the model of the latest request' };
      const r = resolveRef(summaryModel, list);
      return r.ok ? { description: `${r.model} on ${list[r.index].name}` } : { description: 'the model of the latest request', detail: `Set to "${summaryModel}", which isn't available: ${r.problem}.` };
    }
    const route = slot === 'default' ? status : status.routes?.[slot];
    const text = route?.model ? `${route.model} on ${route.server}` : 'no model';
    if (slot === 'default') return { description: text };
    return own.has(slot) ? { description: text, detail: status.routes?.[slot]?.note } : { description: `the default: ${text}` };
  };
  const pick = await vscode.window.showQuickPick(
    SLOTS.map((slot) => ({ label: SLOT_LABEL[slot], ...current(slot), slot })),
    { title, placeHolder: 'Choose what gets a model of its own' },
  );
  if (!pick) return;
  const { slot } = pick;
  const none: Record<'default' | 'summary' | 'mode', vscode.QuickPickItem> = {
    default: { label: 'Let AutomCode choose', description: `the first server's model: ${defaultOf(list, '')}` },
    summary: { label: 'Use the default', description: 'the model of the latest request' },
    mode: { label: 'Use the default', description: defaultOf(list, model) },
  };
  const what = slot === 'default' ? 'for every mode without its own' : slot === 'summary' ? 'to write summaries and compare notes' : `for ${SLOT_LABEL[slot]}`;
  const choice = await pickModel(d, list, { title: `${title}: ${SLOT_LABEL[slot]}`, placeHolder: `Choose the model ${what}` }, none[slot === 'default' || slot === 'summary' ? slot : 'mode']);
  if (choice) await writeModels(choice === 'none' ? unsetModel(slot) : [setModel(slot, nameFor(list, choice.server, choice.model))]);
}

/** Something that leaves AutomCode's lists: models that get hidden, or a server that gets removed. */
interface Going {
  title: string;
  name: string;
  /** the servers once it is gone */
  after: ServerSummary[];
  /** true when a server's model, in use now, is what goes */
  uses(server: ServerSummary, model: string): boolean;
  /** true when a setting means it although nothing answers to that name now */
  named(value: string): boolean;
}

/**
 * Names the modes that use what goes, and asks which model they use instead, so no setting keeps a
 * name that means nothing any more. Undefined when the user closes the list: then nothing changes.
 */
async function replace(d: ServerCommandDeps, going: Going): Promise<{ changes: Change[]; text?: string; noneLeft?: boolean } | undefined> {
  const { status, serverList: list } = d.session;
  const old = references().filter(({ value }) => {
    const r = resolveRef(value, list);
    return r.ok ? going.uses(list[r.index], r.model) : going.named(value);
  });
  const slots = new Set(old.map((r) => r.slot));
  const main = list.find((s) => s.name === status.server);
  if (main && status.model && going.uses(main, status.model)) slots.add('default');
  if (slots.size === 0) return { changes: [] };

  const names = SLOTS.filter((s) => slots.has(s)).map((s) => SLOT_LABEL[s]);
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  const use = names.length === 1 && !slots.has('summary') ? 'uses' : 'use';
  const without = old.map(({ slot, place }) => ({ slot, place }));
  if (!going.after.some((s) => offered(s).length > 0)) return { changes: without, text: `${who} ${use} ${going.name}, and no other model is available now.`, noneLeft: true };

  const fallback = defaultOf(going.after, slots.has('default') ? '' : readSettings().model);
  const choice = await pickModel(
    d,
    going.after,
    { title: going.title, placeHolder: `${who} ${use} ${going.name}. Choose the model to use instead` },
    slots.has('default') ? { label: 'Let AutomCode choose', description: `the first server's model: ${fallback}` } : { label: 'Use the default', description: fallback },
  );
  if (!choice) return undefined;
  if (choice === 'none') return { changes: without, text: `${who} then ${use} ${fallback}.` };
  const value = nameFor(going.after, choice.server, choice.model);
  const changes: Change[] = without.map((x) => ({ ...x, value }));
  if (slots.has('default') && !changes.some((x) => x.slot === 'default')) changes.push(setModel('default', value));
  return { changes, text: `${who} then ${use} ${choice.model} on ${choice.server.name}.` };
}

/** A server in Manage LLMs: the models in use on it, or why there are none. */
function serverItem(session: ChatSession, s: ServerSummary): ManageItem {
  if (!s.connected) return { label: `$(${s.needsKey ? 'key' : 'warning'}) ${s.name}`, description: s.needsKey ? 'needs an API key' : "isn't connected", detail: s.problem ?? placeText(s), server: s };
  const models = modelsOf(s);
  const used = models.flatMap((m) => {
    const as = usedAs(session, s, m.id);
    return as ? [`${m.id} (${as})`] : [];
  });
  return { label: s.name, description: used.join(', ') || defaultModelOf(s), detail: `${placeText(s)} · ${plural(models.length, 'model')}${hiddenOf(s)}`, server: s };
}

function hiddenOf(s: ServerSummary): string {
  const hidden = modelsOf(s).filter((m) => isHidden(s, m.id)).length;
  return hidden > 0 ? `, ${hidden} hidden` : '';
}

type ManageItem = vscode.QuickPickItem & { server?: ServerSummary; show?: string; action?: 'add' | 'templates' };

/** The servers, to change one of them; and the models hidden on a server that isn't there now. */
export async function manageLlms(d: ServerCommandDeps): Promise<void> {
  // the list comes back after a look at a server and after a change to the hidden models
  for (;;) {
    const list = d.session.serverList;
    const elsewhere = readSettings().hiddenModels.filter((h) => !list.some((s) => modelsOf(s).some((m) => sameModel(m.id, h))));
    const items: ManageItem[] = list.map((s) => serverItem(d.session, s));
    if (elsewhere.length > 0) items.push(separator('Hidden, and on no connected server'), ...elsewhere.map((show) => ({ label: `$(eye) Show again: ${show}`, show })));
    items.push(
      ...(items.length > 0 ? [separator()] : []),
      { label: '$(add) Add LLM server…', action: 'add' },
      { label: '$(edit) Edit API templates', description: 'the file with the addresses and special fields of the known APIs', action: 'templates' },
    );
    const pick = await vscode.window.showQuickPick(items, {
      title: 'AutomCode: Manage LLMs',
      placeHolder: list.length > 0 ? 'Choose a server to change its model, its key or the models AutomCode shows' : 'No LLM server is connected or set up',
      matchOnDescription: true,
    });
    if (!pick) return;
    if (pick.action === 'add') return addServer(d);
    if (pick.action === 'templates') return editTemplates(d);
    if (pick.show) await writeHidden([], [pick.show]);
    else if (pick.server && (await manageServer(d, pick.server))) return;
    await d.session.reroute();
  }
}

/** What can be changed about a server. False leads back to the list of servers. */
async function manageServer(d: ServerCommandDeps, s: ServerSummary): Promise<boolean> {
  const source = d.session.serverSource;
  const items: (vscode.QuickPickItem & { action: 'model' | 'shown' | 'key' | 'remove' | 'settings' })[] = [];
  if (source === 'servers') items.push({ label: '$(symbol-method) Change the model…', description: s.model ?? 'none fixed: the first one the server lists', action: 'model' });
  if (modelsOf(s).length > 0) items.push({ label: '$(eye) Choose the models AutomCode shows…', description: `${plural(modelsOf(s).length, 'model')}${hiddenOf(s)}`, action: 'shown' });
  items.push({ label: '$(key) Set the API key…', description: s.needsKey ? 'the server needs one' : undefined, action: 'key' });
  if (source === 'servers') items.push({ label: '$(trash) Remove the server…', action: 'remove' });
  if (source === 'url') items.push({ label: '$(gear) Set in automcode.server.url', description: 'open the settings', action: 'settings' });
  const pick = await vscode.window.showQuickPick(items, { title: `AutomCode: Manage ${s.name}`, placeHolder: placeText(s) });
  if (pick?.action === 'model') await changeModel(d, s);
  else if (pick?.action === 'key') await setApiKey(d, s);
  else if (pick?.action === 'remove') await removeServer(d, s);
  else if (pick?.action === 'settings') await d.openSettings();
  else {
    if (pick) await chooseShown(d, s);
    return false;
  }
  return true;
}

/** The models of a server with a tick for each one that the pickers show. */
async function chooseShown(d: ServerCommandDeps, s: ServerSummary): Promise<void> {
  const items = modelsOf(s).map((m) => ({ label: m.id, description: usedAs(d.session, s, m.id) || m.detail, picked: !isHidden(s, m.id) }));
  const ticked = await vscode.window.showQuickPick(items, {
    title: `AutomCode: Models of ${s.name}`,
    placeHolder: "Untick the models you don't use. AutomCode never deletes a model on the server",
    canPickMany: true,
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  if (!ticked) return;
  const changed = items.filter((i) => i.picked !== ticked.includes(i));
  const hide = changed.filter((i) => i.picked).map((i) => i.label);
  const show = changed.filter((i) => !i.picked).map((i) => i.label);
  if (hide.length > 0 && !(await replaceHidden(d, hide, show))) return;
  if (changed.length > 0) await writeHidden(hide, show);
}

/** Asks for another model where one of these is in use. False when the user closes the question. */
async function replaceHidden(d: ServerCommandDeps, hide: string[], show: string[]): Promise<boolean> {
  const among = (names: string[], model: string): boolean => names.some((n) => sameModel(n, model));
  const what = hide.length === 1 ? hide[0] : `${hide.length} models`;
  const swap = await replace(d, {
    title: `AutomCode: Hide ${what}`,
    name: hide.length === 1 ? hide[0] : 'a model you hide',
    after: d.session.serverList.map((s) => ({ ...s, hidden: [...(s.hidden ?? []).filter((h) => !among(show, h)), ...hide] })),
    uses: (_server, used) => among(hide, used),
    named: (value) => among(hide, value),
  });
  if (!swap) return false;
  if (swap.noneLeft) {
    const sure = await vscode.window.showWarningMessage(`Hide ${what}?`, { modal: true, detail: `${swap.text} Manage LLMs can show ${hide.length === 1 ? 'it' : 'them'} again.` }, 'Hide');
    if (!sure) return false;
  }
  await writeModels(swap.changes);
  return true;
}

/** A server's entry in automcode.servers. Without one, the settings changed while a list was open, and the user hears it. */
function entryOf(server: ServerSummary): ServerEntry | undefined {
  const entry = readServers(readSettings()).entries.find((e) => e.index !== undefined && e.name === server.name && e.baseUrl === server.baseUrl);
  if (!entry) void vscode.window.showInformationMessage('automcode.servers has changed in the meantime. Open Manage LLMs again.');
  return entry;
}

/** Another model for a server's entry. What used the old one there uses the new one. */
async function changeModel(d: ServerCommandDeps, server: ServerSummary): Promise<void> {
  const why = server.connected ? `${server.host} has no model list, so AutomCode needs the name.` : `${server.name} isn't connected.`;
  const model = await askModel(`AutomCode: Change the Model of ${server.name}`, server.name, server.listed ? offered(server) : [], { why, needed: server.connected && !server.listed, value: server.model });
  const entry = model === undefined ? undefined : entryOf(server);
  if (!entry || (model || undefined) === entry.model) return;

  // a setting that names the old model means this server, so it names the server from now on
  const list = d.session.serverList;
  const old = defaultModelOf(server);
  const changes = references().filter(({ value }) => {
    const r = resolveRef(value, list);
    return r.ok ? list[r.index].name === server.name && r.model === old : server.model !== undefined && sameModel(value, server.model);
  });
  await writeModels(changes.map((c) => ({ ...c, value: server.name })));
  const servers = readSettings().servers.map((raw, i) => {
    if (i !== entry.index) return raw;
    const { model: _old, ...rest } = (typeof raw === 'string' ? { url: raw } : raw) as Record<string, unknown>;
    return { ...rest, ...(model ? { model } : {}), name: entry.name };
  });
  await config().update('servers', servers, vscode.ConfigurationTarget.Global);
  void vscode.window.showInformationMessage(`${server.name} now uses ${model || 'the first model it lists'}.`);
}

/** Takes a server off automcode.servers. Nothing is written before the last question is answered. */
async function removeServer(d: ServerCommandDeps, server: ServerSummary): Promise<void> {
  const s = readSettings();
  const { entries } = readServers(s);
  const going = entryOf(server);
  if (!going) return;
  const swap = await replace(d, {
    title: `AutomCode: Remove ${server.name}`,
    name: server.name,
    after: d.session.serverList.filter((x) => x.name !== server.name),
    uses: (x) => x.name === server.name,
    named: (value) => value.toLowerCase() === server.name.toLowerCase() || (server.model !== undefined && sameModel(value, server.model)),
  });
  if (!swap) return;

  // a name worked out from the host can change when another entry goes, so the ones in use now are written down
  const nameAt = new Map(entries.map((e) => [e.index, e.name]));
  const rest = s.servers.flatMap((raw, i) => {
    if (i === going.index) return [];
    const name = nameAt.get(i);
    return [name === undefined ? raw : { ...(typeof raw === 'string' ? { url: raw } : (raw as object)), name }];
  });
  const after = readServers({ ...s, servers: rest });
  const hasKey = (await d.keys.all())[going.baseUrl] !== undefined && !after.entries.some((e) => e.baseUrl === going.baseUrl);
  const detail = [
    'AutomCode only takes the server off its list. The server and its models stay as they are.',
    swap.text,
    rest.length === 0 && (after.source === 'url' ? `It is the last one on the list, so AutomCode then uses automcode.server.url (${s.serverUrl}).` : 'It is the last one on the list, so AutomCode then searches this PC again, and a server that runs here can reappear.'),
    hasKey && 'AutomCode has an API key for it, which no other server on the list uses.',
  ];
  const withKey = 'Remove and Delete Key';
  const choice = await vscode.window.showWarningMessage(
    `Remove ${server.name} (${server.host}) from AutomCode?`,
    { modal: true, detail: detail.filter(Boolean).join('\n\n') },
    'Remove',
    ...(hasKey ? [withKey] : []),
  );
  if (!choice) return;
  await writeModels(swap.changes);
  await config().update('servers', rest.length > 0 ? rest : undefined, vscode.ConfigurationTarget.Global);
  if (choice === withKey) await d.keys.delete(going.baseUrl);
  void vscode.window.showInformationMessage(`Removed ${server.name} from automcode.servers.`);
}

const warnedPlainHttp = new Set<string>();

/**
 * A key sent over plain http can be read by anyone on the network who sees the traffic, so the user
 * hears it once per server, before typing the key. The key is still accepted: LAN servers often
 * have no https (ARCHITECTURE.md, section 8). Loopback never leaves the PC, so it gets no warning.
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

const placeOf = (t: Template): 'loopback' | 'lan' | 'remote' => classifyHost(new URL(t.at.baseUrl).hostname);

/**
 * Asks for the model of a server: one of its list, or a name that is typed. An empty one stands for the first model it lists;
 * undefined when the question is closed.
 */
async function askModel(title: string, server: string, models: readonly ModelInfo[], without: { why: string; needed: boolean; value?: string }): Promise<string | undefined> {
  const listed = models.length > 0;
  if (listed) {
    const items: (vscode.QuickPickItem & { id?: string })[] = [
      ...models.map((m) => ({ label: m.id, description: m.detail, id: m.id })),
      { label: 'No fixed model', description: 'use the first one the server lists', id: '' },
      { label: '$(edit) Another name…', description: "a model that isn't in the list" },
    ];
    const pick = await vscode.window.showQuickPick(items, { title, placeHolder: `Which model should AutomCode use on ${server}?`, ignoreFocusOut: true });
    if (!pick || pick.id !== undefined) return pick?.id;
  }
  const needed = listed || without.needed;
  const typed = await vscode.window.showInputBox({
    title,
    prompt: `${listed ? '' : without.why} Enter the model name as the server's docs give it.`.trim(),
    placeHolder: needed ? 'Model name' : 'Model name, or leave it empty to decide later',
    value: without.value,
    ignoreFocusOut: true,
    validateInput: (v) => (needed && !v.trim() ? 'A model name is needed.' : undefined),
  });
  return typed?.trim();
}

/** Asks which API to add: one of the known ones, or another address, which is undefined here. */
async function pickApi(d: ServerCommandDeps, title: string): Promise<{ template?: Template } | undefined> {
  const { apis } = await d.session.readApis();
  const items: (vscode.QuickPickItem & { template?: Template })[] = [];
  for (const [place, label] of [['loopback', 'On this PC'], ['lan', 'In your network'], ['remote', 'Online: your code leaves this PC, and you need an API key']] as const) {
    const here = apis.filter((t) => placeOf(t) === place);
    if (here.length > 0) items.push(separator(label), ...here.map((template) => ({ label: template.name, description: template.url, detail: template.note, template })));
  }
  items.push(separator(), { label: '$(link) Another address…', description: "the URL from the server's docs" });
  const pick = await vscode.window.showQuickPick(items, { title, placeHolder: 'Which server or API do you want to add?', matchOnDescription: true, ignoreFocusOut: true });
  return pick && { template: pick.template };
}

/** The address of a known API, with what the user fills in for the names in braces. */
async function addressOf(template: Template, title: string): Promise<string | undefined> {
  const values: Record<string, string> = {};
  for (const name of blanksOf(template.url)) {
    const typed = await vscode.window.showInputBox({
      title: `${title}: ${template.name}`,
      prompt: `Enter the {${name}} of the address ${template.url}`,
      placeHolder: name,
      ignoreFocusOut: true,
      validateInput: (v) => (/^[\w-]*$/.test(v.trim()) ? undefined : 'Only this part of the address: letters, digits and hyphens.'),
    });
    if (!typed?.trim()) return undefined;
    values[name] = typed.trim();
  }
  return fillBlanks(template.url, (name) => values[name]);
}

function askAddress(title: string): Thenable<string | undefined> {
  return vscode.window.showInputBox({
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
}

/** Opens the file with the API templates in an editor. */
export async function editTemplates(d: ServerCommandDeps): Promise<void> {
  const { file } = await d.session.readApis();
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false }).then(undefined, (e: unknown) => {
    void vscode.window.showErrorMessage(`Couldn't open ${file}: ${messageOf(e)}`);
  });
}

type UseItem = vscode.QuickPickItem & { use: 'default' | Mode | 'none' };

/**
 * Asks for the API (a known one, or a URL as the server's docs give it), the API key if the server wants one, and the
 * model, then adds the server to automcode.servers. Nothing is written before the last step, the key included.
 */
export async function addServer(d: ServerCommandDeps): Promise<void> {
  const title = 'AutomCode: Add LLM Server';
  const api = await pickApi(d, title);
  if (!api) return;
  const { template } = api;
  const url = (await (template ? addressOf(template, title) : askAddress(title)))?.trim();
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
  const label = template?.name ?? host;
  let newKey: string | undefined;
  // an online API needs a key, also one that doesn't say so when it is asked for its models
  if (template && placeOf(template) === 'remote' && !key) {
    newKey = await askKey(label, host, location.baseUrl);
    if (!newKey) return;
    key = newKey;
  }
  let probe: ProbeOutcome = await connecting(host, () => probeServer(net, target, { key }));
  if (probe.needsKey && !newKey) {
    newKey = await askKey(label, host, location.baseUrl);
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

  const shown = models.filter((m) => !m.remote && !s.hiddenModels.some((h) => sameModel(h, m.id)));
  const local = shown.length > 0 ? shown : models.filter((m) => !m.remote);
  // without a model list the server only works with a name; one that lists none yet, or isn't answering, can get it later
  const why = !probe.endpoint ? `${host} isn't answering now.` : listed ? `${host} lists no local model yet.` : `${host} has no model list, so AutomCode needs the name.`;
  const chosen = await askModel(title, label, local, { why, needed: probe.endpoint !== undefined && !listed });
  if (chosen === undefined) return;
  const model = chosen || undefined;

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
  const name = template ? uniqueName(template.name, '', new Set(before.map((e) => e.name.toLowerCase()))) : (added?.name ?? host);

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
    if (before.length > 0 || s.model) await writeModels([setModel('default', name)]);
  } else if (use !== 'none') {
    await writeModels([setModel(use, name)]);
  }
  void vscode.window.showInformationMessage(`Added ${name}${model ? ` with ${model}` : ''} to automcode.servers.`);
}
