import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ConvMessage, ModelReply, runTurn, ToolRun, TurnHost } from '../agent/loop';
import { PromptContext, systemPrompt, ToolFormat } from '../agent/prompts';
import { TOOL_SPECS, toolsFor } from '../agent/tools';
import { parseTextToolCalls, toTextConversation } from '../agent/toolText';
import { validateCall } from '../agent/validate';
import { displayPath, Focus, isInside } from '../context/paths';
import { isBinaryBuffer, renderTree, walk } from '../context/tree';
import { CheckpointStore } from '../edits/checkpoints';
import { toLf } from '../edits/text';
import { classifyHost, NetFetch } from '../net/guard';
import { createProvider, discoverLocal, probeServer } from '../providers/discovery';
import { ApiStyleSetting, MODES, planRoutes, readServers, RouteChoice, RoutePlan, ServerConfig, ServerEntry, ServerView } from '../providers/servers';
import { ChatMessage, Endpoint, isNoToolsError, ModelInfo, Provider, ToolCall } from '../providers/types';
import { isSensitiveFile, maskSecrets } from '../secrets/filter';
import { stripThinking, visibleText } from '../shared/think';
import { Decision, executeTool, HostHooks, ToolEnv, ToolOutcome, toolTitle } from '../tools/execute';
import {
  Approval,
  AssistantItem,
  CardItem,
  CHOICES,
  EndpointKind,
  Mode,
  ModelRoute,
  NoticeItem,
  Pin,
  ServerStatus,
  ThreadItem,
  ToolItem,
} from '../ui/protocol';

/** The server settings come from ServerConfig: automcode.servers, or the older single server.url. */
export interface SessionSettings extends ServerConfig {
  /** the default model: a model name or a server name; empty means the first server's */
  model: string;
  /** automcode.models: a model or server name per mode */
  models: Partial<Record<Mode, string>>;
  contextWindow: number;
  temperature: number;
  timeoutSec: number;
  allowedHosts: readonly string[];
  autoScope: 'edits' | 'editsAndSafeCommands';
  safeCommands: readonly string[];
  deniedCommands: readonly string[];
  shell: 'powershell' | 'pwsh';
  maxIterations: number;
  textToolFallback: boolean;
}

export interface WorkspaceInfo {
  /** workspace folders on disk */
  roots: string[];
  trusted: boolean;
  /** files.exclude patterns that are switched on */
  excludes: string[];
  newFileEol: '\n' | '\r\n';
}

/** What the session tells the UI. */
export interface SessionEvents {
  status(status: ServerStatus): void;
  itemAdd(item: ThreadItem): void;
  itemUpdate(item: ThreadItem): void;
  itemDelta(id: string, delta: string): void;
  itemRemove(id: string): void;
  busy(busy: boolean): void;
  cleared(): void;
  pins(pins: Pin[]): void;
  auto(auto: boolean): void;
  mode(mode: Mode): void;
  toolsNotes(notes: Partial<Record<Mode, string>>): void;
}

export interface SessionDeps {
  net: NetFetch;
  settings(): SessionSettings;
  /** stored API keys by base URL */
  apiKeys(): Promise<Record<string, string>>;
  log(message: string): void;
  workspace(): WorkspaceInfo;
  /** where checkpoints go (VS Code's global storage); never inside the workspace */
  storageDir: string;
  hooks?: HostHooks;
  /** loopback ports to search when no server is configured; tests set their own */
  ports?: readonly number[];
}

/** A server as the model picker and the key commands see it. */
export interface ServerSummary {
  name: string;
  /** as configured; for a server found by discovery, its base URL */
  url: string;
  baseUrl: string;
  host: string;
  kind: EndpointKind;
  flavor?: string;
  connected: boolean;
  problem?: string;
  needsKey: boolean;
  models: ModelInfo[];
  /** the model its entry names */
  model?: string;
  listed: boolean;
  /** set in the entry; 'auto' when AutomCode detects it */
  apiStyle: ApiStyleSetting;
  /** found on a loopback port, not configured */
  discovered: boolean;
}

interface Connection {
  provider?: Provider;
  models: ModelInfo[];
  /** false when the server couldn't list its models */
  listed: boolean;
  /** why it isn't connected, or why its model list is missing */
  problem?: string;
  needsKey: boolean;
}

interface ServerState extends Connection {
  entry: ServerEntry;
  discovered: boolean;
}

/** The server and model of one turn: chosen when the turn starts, so a Build loop never switches. */
interface Route {
  server: ServerState;
  provider: Provider;
  model: string;
  routed: boolean;
  note?: string;
}

const viewOf = (x: ServerState): ServerView => ({ name: x.entry.name, connected: Boolean(x.provider), model: x.entry.model, models: x.models, listed: x.listed });

/** Servers found on loopback ports are named by what they are: ollama, lmstudio, ollama-11435. */
function discoveredEntries(found: Endpoint[]): ServerEntry[] {
  const taken = new Set<string>();
  return found.map((endpoint) => {
    let name: string = endpoint.flavor;
    if (taken.has(name)) name = `${name}-${new URL(endpoint.baseUrl).port}`;
    taken.add(name);
    return { name, url: endpoint.baseUrl, baseUrl: endpoint.baseUrl, apiPrefix: endpoint.apiPrefix ?? '/v1', apiStyle: 'auto', styleFixed: false };
  });
}

type PendingKind = keyof typeof CHOICES;

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const samePath = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a);
const clone = <T>(v: T): T => structuredClone(v);

/**
 * One chat: server connection, model choice, the thread the user sees, the conversation the
 * model sees, tools with their approvals, pins and Undo. Has no VS Code dependency, so tests
 * drive it against the mock server and a temporary folder.
 */
export class ChatSession {
  private _status: ServerStatus = { state: 'searching' };
  private _items: ThreadItem[] = [];
  private conversation: ConvMessage[] = [];
  private servers: ServerState[] = [];
  private plan: RoutePlan = { modes: {} };
  private source: 'servers' | 'url' | 'discover' = 'discover';
  private probed: string[] = [];
  private configProblems: string[] = [];
  /** route notes already shown in this chat; cleared when the routes change */
  private readonly shownNotes = new Set<string>();
  private controller?: AbortController;
  private discoverySeq = 0;
  private checkedContext = new Set<string>();
  private events?: Partial<SessionEvents>;
  /** more listeners for pin changes, such as the Focus view next to the chat */
  private readonly pinListeners = new Set<(pins: Pin[]) => void>();
  private _auto = false;
  private pins: string[] = [];
  private readonly pinInfo = new Map<string, { kind: 'file' | 'folder'; tokens?: number }>();
  private readonly pending = new Map<string, { kind: PendingKind; finish(d: Decision): void }>();
  private readonly diffs = new Map<string, { file: string; before: string; after: string }>();
  private readonly checkpointOf = new Map<string, string>();
  private readonly toolSupport = new Map<string, boolean>();
  private readonly usedCallIds = new Set<string>();
  private callSeq = 0;
  private notes: string[] = [];
  private checkpoints: CheckpointStore;
  private turnCache?: { focus?: string; memory?: string };

  constructor(private readonly deps: SessionDeps) {
    this.checkpoints = new CheckpointStore(deps.storageDir);
  }

  attach(events: Partial<SessionEvents>): void {
    this.events = events;
  }

  /** Calls `listener` with the pins whenever they or their token estimates change. */
  onPins(listener: (pins: Pin[]) => void): { dispose(): void } {
    this.pinListeners.add(listener);
    return { dispose: () => void this.pinListeners.delete(listener) };
  }

  get status(): ServerStatus {
    return { ...this._status };
  }
  get items(): ThreadItem[] {
    return clone(this._items);
  }
  /** the default model */
  get currentModel(): string | undefined {
    return this.plan.default?.model;
  }
  /** where the servers came from: automcode.servers, automcode.server.url, or loopback discovery */
  get serverSource(): 'servers' | 'url' | 'discover' {
    return this.source;
  }
  get serverList(): ServerSummary[] {
    return this.servers.map((x) => ({
      name: x.entry.name,
      url: x.entry.url,
      baseUrl: x.entry.baseUrl,
      host: this.where(x).host,
      kind: this.where(x).kind,
      flavor: x.provider?.endpoint.flavor,
      connected: Boolean(x.provider),
      problem: x.problem,
      needsKey: x.needsKey,
      models: [...x.models],
      model: x.entry.model,
      listed: x.listed,
      apiStyle: x.entry.styleFixed ? x.entry.apiStyle : 'auto',
      discovered: x.discovered,
    }));
  }
  get busy(): boolean {
    return this.controller !== undefined;
  }
  get auto(): boolean {
    return this._auto;
  }

  // ---------- server and model ----------

  private setStatus(status: ServerStatus): void {
    this._status = status;
    this.events?.status?.({ ...status });
  }

  /**
   * Connects to the configured servers, or with none configured to every server on the usual
   * loopback ports, and chooses the model of each mode.
   */
  async findServer(): Promise<void> {
    const seq = ++this.discoverySeq;
    this.setStatus({ state: 'searching' });
    const s = this.deps.settings();
    const keys = await this.deps.apiKeys();
    const list = readServers(s);
    let states: ServerState[];
    let probed: string[];
    if (list.source === 'discover') {
      const local = await discoverLocal(this.deps.net, { ports: this.deps.ports, keyFor: (b) => keys[b] });
      const entries = discoveredEntries(local.found);
      probed = local.probed;
      states = await Promise.all(
        local.found.map(async (endpoint, i) => ({ entry: entries[i], discovered: true, ...(await this.listModels(endpoint, keys[endpoint.baseUrl])) })),
      );
    } else {
      probed = list.entries.map((e) => e.baseUrl);
      states = await this.connectAll(list.entries, keys);
    }
    if (seq !== this.discoverySeq) return;

    this.servers = states;
    this.source = list.source;
    this.probed = probed;
    this.configProblems = list.problems;
    for (const p of list.problems) this.deps.log(p);
    for (const x of states) {
      this.deps.log(
        x.provider
          ? `Connected to ${x.entry.name} (${x.entry.baseUrl}, ${x.provider.endpoint.flavor} API: ${x.provider.endpoint.style}); ${x.listed ? `${x.models.length} model(s)` : 'no model list'}.`
          : `${x.entry.name} (${x.entry.baseUrl}): ${x.problem ?? "didn't answer."}`,
      );
    }
    if (states.length === 0 && list.source === 'discover') this.deps.log(`No LLM server found. Probed ${probed.join(', ')}.`);
    await this.applyRoutes(seq);
  }

  /** Called when automcode.model or automcode.models changes: chooses the models again. */
  async reroute(): Promise<void> {
    if (this._status.state !== 'connected') return;
    await this.applyRoutes(this.discoverySeq);
  }

  /** Entries that share an address and API are probed once and share the model list. */
  private async connectAll(entries: ServerEntry[], keys: Record<string, string>): Promise<ServerState[]> {
    const shared = new Map<string, Promise<Connection>>();
    return Promise.all(
      entries.map(async (entry) => {
        const id = `${entry.baseUrl}|${entry.apiPrefix}|${entry.apiStyle}|${entry.styleFixed}`;
        let connection = shared.get(id);
        if (!connection) {
          connection = this.connect(entry, keys[entry.baseUrl]);
          shared.set(id, connection);
        }
        return { entry, discovered: false, ...(await connection) };
      }),
    );
  }

  private async connect(entry: ServerEntry, key: string | undefined): Promise<Connection> {
    const probe = await probeServer(this.deps.net, entry, { key });
    if (!probe.endpoint) return { models: [], listed: false, problem: probe.problem, needsKey: probe.needsKey === true };
    return this.listModels(probe.endpoint, key);
  }

  private async listModels(endpoint: Endpoint, key: string | undefined): Promise<Connection> {
    const provider = createProvider(endpoint, this.deps.net, key);
    try {
      return { provider, models: await provider.listModels(AbortSignal.timeout(5000)), listed: true, needsKey: false };
    } catch (e) {
      return { provider, models: [], listed: false, needsKey: false, problem: `Couldn't get the model list: ${messageOf(e)}` };
    }
  }

  private async applyRoutes(seq: number): Promise<void> {
    const s = this.deps.settings();
    const plan = planRoutes(this.servers.map(viewOf), s.model, s.models);
    const choices = [plan.default, ...Object.values(plan.modes)].filter((c): c is RouteChoice => c !== undefined);
    for (const c of choices) {
      const provider = this.servers[c.index]?.provider;
      if (provider) await this.detectTools(provider, c.model);
    }
    if (seq !== this.discoverySeq) return;
    this.plan = plan;
    this.shownNotes.clear();
    for (const note of new Set(choices.flatMap((c) => (c.note ? [c.note] : [])))) this.deps.log(note);
    this.setStatus(this.composeStatus());
    this.refreshToolsNotes();
  }

  private where(x: ServerState): { server: string; host: string; kind: EndpointKind; flavor: string } {
    const url = new URL(x.entry.baseUrl);
    return { server: x.entry.name, host: url.host, kind: classifyHost(url.hostname), flavor: x.provider?.endpoint.flavor ?? '' };
  }

  private routeInfo(c: RouteChoice): ModelRoute {
    const route: ModelRoute = { ...this.where(this.servers[c.index]), model: c.model };
    if (c.routed) route.routed = true;
    if (c.note) route.note = c.note;
    return route;
  }

  private composeStatus(): ServerStatus {
    const several = this.servers.length > 1;
    const failed = this.servers.filter((x) => !x.provider);
    const warnings = [...this.configProblems, ...failed.map((x) => (several ? `${x.entry.name}: ` : '') + (x.problem ?? "didn't answer."))];
    const needsKey = this.servers.find((x) => x.needsKey)?.entry.name;
    const connected = this.servers.filter((x) => x.provider);
    if (connected.length === 0) {
      const offline: ServerStatus = { state: 'offline', probed: this.probed };
      if (warnings.length) offline.problem = warnings.join('\n');
      if (needsKey) offline.needsKey = needsKey;
      return offline;
    }
    const def = this.plan.default;
    const main = def ? this.servers[def.index] : connected[0];
    let modelCount = 0;
    let blockedCount = 0;
    const counted = new Set<ModelInfo[]>(); // entries that share a server share its list
    for (const x of connected) {
      if (counted.has(x.models)) continue;
      counted.add(x.models);
      modelCount += x.models.filter((m) => !m.remote).length;
      blockedCount += x.models.filter((m) => m.remote).length;
    }
    const routes: Partial<Record<Mode, ModelRoute>> = {};
    for (const mode of MODES) {
      const c = this.plan.modes[mode];
      if (c) routes[mode] = this.routeInfo(c);
    }
    const status: ServerStatus = {
      state: 'connected',
      ...this.where(main),
      model: def?.model,
      modelCount,
      blockedCount,
      problem: def ? undefined : this.noModelProblem(connected),
      routes,
      servers: { connected: connected.length, total: this.servers.length },
    };
    if (warnings.length) status.warnings = warnings;
    if (needsKey) status.needsKey = needsKey;
    return status;
  }

  private noModelProblem(connected: ServerState[]): string {
    const unlisted = connected.find((x) => !x.listed);
    if (unlisted) {
      const why = (unlisted.problem ?? `${this.where(unlisted).host} didn't send a model list`).replace(/[.!?]?$/, '.');
      return `${why} Name the model in automcode.model, or as "model" in the server's automcode.servers entry.`;
    }
    const several = connected.length > 1;
    if (connected.some((x) => x.models.length > 0)) {
      return several
        ? "These servers only offer cloud models, and AutomCode won't send your code to the cloud."
        : "This server only offers cloud models, and AutomCode won't send your code to the cloud.";
    }
    return several ? 'The servers have no models yet. Load or pull one, then try again.' : 'The server has no models yet. Load or pull one, then try again.';
  }

  private routeFor(mode: Mode): Route | undefined {
    const c = this.plan.modes[mode];
    const server = c ? this.servers[c.index] : undefined;
    if (!c || !server?.provider) return undefined;
    return { server, provider: server.provider, model: c.model, routed: c.routed === true, note: c.note };
  }

  private toolKey(provider: Provider, model: string): string {
    const ep = provider.endpoint;
    return `${ep.baseUrl}${ep.apiPrefix ?? ''}|${ep.style}|${model}`;
  }

  /** Asks the server whether the model takes tool definitions (Ollama knows; others can't say). */
  private async detectTools(provider: Provider, model: string): Promise<void> {
    const key = this.toolKey(provider, model);
    if (this.toolSupport.has(key)) return;
    try {
      const supported = await provider.supportsTools(model, AbortSignal.timeout(3000));
      if (supported !== undefined) this.toolSupport.set(key, supported);
    } catch {
      // unknown: try native tools and switch if the server refuses them
    }
  }

  // ---------- tools on or off ----------

  private toolsOffReason(): string | undefined {
    const ws = this.deps.workspace();
    if (ws.roots.length === 0) return "No folder is open, so AutomCode can't read or change files. Open a folder to use the tools.";
    if (!ws.trusted) return "This workspace isn't trusted, so AutomCode's tools are off. Trust the workspace to let it read and change files.";
    return undefined;
  }

  private toolFormat(route: Route | undefined): ToolFormat {
    if (this.toolsOffReason()) return 'none';
    if (route && this.toolSupport.get(this.toolKey(route.provider, route.model)) === false) return this.deps.settings().textToolFallback ? 'text' : 'none';
    return 'native';
  }

  /** Why the tools are off or limited for this route, for the UI and the model. */
  private noteFor(route: Route | undefined): string | undefined {
    const off = this.toolsOffReason();
    if (off) return off;
    if (route && this.toolSupport.get(this.toolKey(route.provider, route.model)) === false) {
      const m = route.model;
      return this.deps.settings().textToolFallback
        ? `${m} has no native tool support, so it calls the tools in text form.`
        : `${m} can't use tools, so AutomCode only chats with it. Turn on automcode.agent.textToolFallback or pick another model.`;
    }
    return undefined;
  }

  /** Why the tools are off or limited in a mode. */
  toolsNote(mode: Mode): string | undefined {
    return this.noteFor(this.routeFor(mode));
  }

  toolsNotes(): Partial<Record<Mode, string>> {
    const notes: Partial<Record<Mode, string>> = {};
    for (const mode of MODES) {
      const note = this.toolsNote(mode);
      if (note) notes[mode] = note;
    }
    return notes;
  }

  refreshToolsNotes(): void {
    this.events?.toolsNotes?.(this.toolsNotes());
  }

  // ---------- thread ----------

  private add(item: ThreadItem): void {
    this._items.push(item);
    this.events?.itemAdd?.(clone(item));
  }

  private update(item: ThreadItem): void {
    this.events?.itemUpdate?.(clone(item));
  }

  private remove(id: string): void {
    const i = this._items.findIndex((x) => x.id === id);
    if (i < 0) return;
    this._items.splice(i, 1);
    this.events?.itemRemove?.(id);
  }

  private notice(text: string): void {
    const item: NoticeItem = { kind: 'notice', id: randomUUID(), text };
    this.add(item);
  }

  private remember(message: ConvMessage): void {
    this.conversation.push(message);
  }

  /**
   * The conversation for the model: tool output older than the last 3 user turns shrinks to one
   * line, neighbouring user messages merge, and it always starts with a user message.
   */
  history(): ChatMessage[] {
    const conv = this.conversation;
    let users = 0;
    let cut = 0;
    for (let i = conv.length - 1; i >= 0; i--) {
      if (conv[i].role === 'user' && ++users === 3) {
        cut = i;
        break;
      }
    }
    const out: ChatMessage[] = [];
    conv.forEach((m, i) => {
      let msg: ChatMessage;
      if (m.role === 'tool') {
        const old = i < cut && m.summary;
        msg = { role: 'tool', callId: m.callId, name: m.name, content: old ? `[${m.summary} · output removed to save space]` : m.content };
      } else if (m.role === 'assistant') {
        msg = m.toolCalls?.length ? { role: 'assistant', content: m.content, toolCalls: m.toolCalls } : { role: 'assistant', content: m.content };
      } else {
        msg = { role: 'user', content: m.content };
      }
      const last = out[out.length - 1];
      if (msg.role === 'user' && last?.role === 'user') last.content += `\n\n${msg.content}`;
      else if (msg.role === 'assistant' && last?.role === 'assistant' && !last.toolCalls && !msg.toolCalls) last.content += `\n\n${msg.content}`;
      else out.push(msg);
    });
    while (out.length > 0 && out[0].role !== 'user') out.shift();
    return out;
  }

  // ---------- user actions ----------

  async send(text: string, mode: Mode): Promise<void> {
    const content = text.trim();
    if (!content || this.controller) return;
    if (await this.slashCommand(content)) return;
    this.add({ kind: 'user', id: randomUUID(), text: content, mode });
    const notes = this.notes.splice(0);
    this.remember({ role: 'user', content: notes.length ? `${notes.map((n) => `[${n}]`).join('\n')}\n\n${content}` : content });
    await this.turn(mode);
  }

  private async slashCommand(text: string): Promise<boolean> {
    const cmd = /^\/(\w+)\s*$/.exec(text)?.[1]?.toLowerCase();
    if (cmd === 'undo') {
      await this.undoLast();
      return true;
    }
    if (cmd === 'new') {
      this.newChat();
      return true;
    }
    if (cmd === 'compact' || cmd === 'handoff') {
      this.notice(`/${cmd} arrives in Phase 4.`);
      return true;
    }
    return false;
  }

  /** Runs the last request again, replacing a failed or stopped reply. */
  async retry(mode: Mode): Promise<void> {
    if (this.controller) return;
    const last = this._items[this._items.length - 1];
    if (last?.kind === 'assistant' && (last.status === 'error' || last.status === 'stopped')) {
      this.remove(last.id);
      const conv = this.conversation[this.conversation.length - 1];
      if (conv?.role === 'assistant' && conv.itemId === last.id) this.conversation.pop();
    }
    const lastConv = this.conversation[this.conversation.length - 1];
    if (!lastConv || lastConv.role === 'assistant') return;
    await this.turn(mode);
  }

  stop(): void {
    this.controller?.abort();
  }

  newChat(): void {
    this.stop();
    for (const [id, p] of this.pending) {
      if (p.kind === 'plan') this.pending.delete(id);
    }
    this._items = [];
    this.conversation = [];
    this.notes = [];
    this.diffs.clear();
    this.checkpointOf.clear();
    this.usedCallIds.clear();
    this.checkpoints = new CheckpointStore(this.deps.storageDir);
    this.setAuto(false);
    this.events?.cleared?.();
  }

  setAuto(auto: boolean): void {
    this._auto = auto;
    this.events?.auto?.(auto);
  }

  /** A card's button. Returns false when the card isn't waiting or the choice doesn't fit it. */
  decide(id: string, choice: string, text?: string): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    if (!(CHOICES[p.kind] as readonly string[]).includes(choice)) return false;
    if (p.kind === 'question' && !text?.trim()) return false;
    if (p.kind === 'plan' && this.controller) return false;
    p.finish({ choice, text: text?.trim() });
    return true;
  }

  /** Both versions of a proposed or applied change, for the diff editor. */
  diffFor(id: string): { file: string; before: string; after: string } | undefined {
    return this.diffs.get(id);
  }

  async undo(id: string): Promise<void> {
    const item = this._items.find((i): i is ToolItem => i.id === id && i.kind === 'tool');
    const checkpoint = this.checkpointOf.get(id);
    if (!item || !checkpoint || item.undo !== 'available') return;
    const rel = item.path ? displayPath(item.path, this.base()) : 'the file';
    try {
      if (await this.checkpoints.changedSince(checkpoint)) {
        const ok = await this.deps.hooks?.confirm?.(`${rel} changed after this step. Undo anyway? The later changes to it are lost.`, 'Undo anyway');
        if (!ok) return;
      }
      await this.checkpoints.restore(checkpoint);
    } catch (e) {
      this.notice(`Couldn't undo the change to ${rel}: ${messageOf(e)}`);
      return;
    }
    item.undo = 'done';
    item.state = 'undone';
    this.update(item);
    this.notes.push(`The user undid your change to ${rel}; it is back to how it was before that step.`);
    this.deps.log(`Undid ${item.title}.`);
  }

  async undoLast(): Promise<void> {
    const last = [...this._items].reverse().find((i): i is ToolItem => i.kind === 'tool' && i.undo === 'available');
    if (!last) {
      this.notice('Nothing to undo.');
      return;
    }
    await this.undo(last.id);
  }

  // ---------- focus ----------

  private base(): string {
    return this.deps.workspace().roots[0] ?? process.cwd();
  }

  private focusRoots(): string[] {
    return this.pins.length > 0 ? [...this.pins] : this.deps.workspace().roots;
  }

  get pinList(): Pin[] {
    return this.pins.map((p) => {
      const info = this.pinInfo.get(p);
      const kind = info?.kind ?? 'folder';
      return { path: p, label: kind === 'folder' ? `${path.basename(p)}/` : path.basename(p), kind, tokens: info?.tokens };
    });
  }

  private emitPins(): void {
    this.turnCache = undefined;
    this.notifyPins();
  }

  private notifyPins(): void {
    const pins = this.pinList;
    this.events?.pins?.(pins);
    for (const listener of this.pinListeners) listener(pins);
  }

  /** Pins files and folders that exist; returns how many were new. */
  async addPins(paths: readonly string[]): Promise<number> {
    let added = 0;
    for (const raw of paths) {
      const abs = path.resolve(raw);
      if (this.pins.some((p) => samePath(p, abs))) continue;
      const st = await stat(abs).catch(() => undefined);
      if (!st) continue;
      this.pins.push(abs);
      this.pinInfo.set(abs, { kind: st.isDirectory() ? 'folder' : 'file' });
      added++;
    }
    if (added === 0) return 0;
    this.emitPins();
    await this.estimatePins();
    return added;
  }

  removePin(p: string): void {
    const i = this.pins.findIndex((x) => samePath(x, p));
    if (i < 0) return;
    this.pinInfo.delete(this.pins[i]);
    this.pins.splice(i, 1);
    this.emitPins();
  }

  clearPins(): void {
    this.pins = [];
    this.pinInfo.clear();
    this.emitPins();
  }

  /** "Add to focus": without pins the focus was every workspace folder, so those become pins first. */
  private async addToFocus(abs: string): Promise<void> {
    if (this.pins.length === 0) await this.addPins(this.deps.workspace().roots);
    await this.addPins([abs]);
  }

  private async estimatePins(): Promise<void> {
    const ws = this.deps.workspace();
    for (const p of this.pins) {
      const info = this.pinInfo.get(p);
      if (!info || info.tokens !== undefined) continue;
      try {
        if (info.kind === 'folder') {
          const tree = renderTree(await walk(p, { maxDepth: 4, maxEntries: 400, ignoreBase: ws.roots.find((r) => isInside(p, r)) ?? p, excludes: ws.excludes }));
          info.tokens = Math.ceil(tree.length / 4);
        } else {
          info.tokens = Math.ceil(Math.min((await stat(p)).size, 400 * 120) / 4);
        }
      } catch {
        info.tokens = 0;
      }
    }
    this.notifyPins();
  }

  /** What the pins add to the system prompt: trees for folders, content for files. */
  private async focusSummary(): Promise<string | undefined> {
    const ws = this.deps.workspace();
    const base = this.base();
    let left = 40_000;
    const parts: string[] = [];
    const add = (s: string): void => {
      if (left <= 0) return;
      const t = s.length > left ? `${s.slice(0, left)}\n[… cut to save space]` : s;
      parts.push(t);
      left -= t.length;
    };
    if (this.pins.length === 0) {
      for (const root of ws.roots.slice(0, 3)) {
        const r = await walk(root, { maxDepth: 2, maxEntries: 150, excludes: ws.excludes });
        const label = displayPath(root, base);
        add(renderTree(r, label === '.' ? './' : `${label}/`));
      }
      return parts.length ? `Project files (paths are relative to the project root):\n${parts.join('\n')}` : undefined;
    }
    for (const pin of this.pins) {
      const rel = displayPath(pin, base);
      if (this.pinInfo.get(pin)?.kind === 'folder') {
        const r = await walk(pin, { maxDepth: 4, maxEntries: 400, ignoreBase: ws.roots.find((x) => isInside(pin, x)) ?? pin, excludes: ws.excludes });
        add(renderTree(r, rel === '.' ? './' : `${rel}/`));
      } else if (isSensitiveFile(pin)) {
        add(`${rel} (may contain secrets: read it with read_file, and the user decides)`);
      } else {
        const buf = await readFile(pin).catch(() => undefined);
        if (!buf) continue;
        if (isBinaryBuffer(buf)) {
          add(`${rel} (binary file)`);
          continue;
        }
        const lines = toLf(buf.toString('utf8')).split('\n');
        const shown = maskSecrets(lines.slice(0, 400).join('\n')).text;
        add(`${rel}:\n\`\`\`\n${shown}\n\`\`\`${lines.length > 400 ? `\n[First 400 of ${lines.length} lines; read_file shows the rest.]` : ''}`);
      }
    }
    return `Focus: the user pinned these. Work inside them; anything else needs the user's OK.\n\n${parts.join('\n\n')}`;
  }

  /** AUTOMCODE.md in a pinned folder or the project root: the first 200 lines. */
  private async projectMemory(): Promise<string | undefined> {
    const dirs = [...this.pins.filter((p) => this.pinInfo.get(p)?.kind === 'folder'), this.base()];
    for (const dir of dirs) {
      try {
        const text = await readFile(path.join(dir, 'AUTOMCODE.md'), 'utf8');
        return maskSecrets(toLf(text).split('\n').slice(0, 200).join('\n')).text;
      } catch {
        // not there
      }
    }
    return undefined;
  }

  private async buildSystemPrompt(mode: Mode, format: ToolFormat, route: Route): Promise<string> {
    const ctx: PromptContext = { mode, format, tools: toolsFor(mode) };
    if (format === 'none') {
      ctx.toolsOff = this.noteFor(route);
    } else {
      this.turnCache ??= { focus: await this.focusSummary(), memory: await this.projectMemory() };
      ctx.focus = this.turnCache.focus;
      ctx.memory = this.turnCache.memory;
    }
    return systemPrompt(ctx);
  }

  // ---------- the turn ----------

  private async turn(mode: Mode): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    this.turnCache = undefined;
    this.events?.busy?.(true);
    let lastDone = false;
    const route = this.routeFor(mode);
    try {
      if (!route) {
        const item: AssistantItem = {
          kind: 'assistant',
          id: randomUUID(),
          text: '',
          status: 'error',
          mode,
          error: this.servers.some((x) => x.provider) ? (this._status.problem ?? 'No model is selected.') : 'No LLM server is connected.',
        };
        this.add(item);
        return;
      }
      if (route.note && !this.shownNotes.has(route.note)) {
        this.shownNotes.add(route.note);
        this.notice(route.note);
      }
      const s = this.deps.settings();
      const host: TurnHost = {
        mode,
        signal: controller.signal,
        maxIterations: s.maxIterations,
        toolsOn: () => this.toolFormat(route) !== 'none',
        callModel: async () => {
          const reply = await this.callModel(mode, route, controller.signal);
          lastDone = reply.status === 'done';
          return reply;
        },
        runTool: (call) => this.runTool(call, mode, controller.signal),
        remember: (m) => this.remember(m),
        pause: (text) => this.pause(text, controller.signal),
        planCard: () => this.planCard(),
      };
      await runTurn(host);
    } catch (e) {
      this.deps.log(`The turn failed: ${messageOf(e)}`);
      this.notice(`Something went wrong: ${messageOf(e)}`);
    } finally {
      if (this.controller === controller) this.controller = undefined;
      this.events?.busy?.(false);
    }
    if (lastDone && route) void this.checkContext(route);
  }

  private contextWindowOf(route: Route): number {
    return route.server.entry.contextWindow ?? this.deps.settings().contextWindow;
  }

  private uniqueCallId(id: string): string {
    let v = id && !this.usedCallIds.has(id) ? id : `call_${++this.callSeq}`;
    while (this.usedCallIds.has(v)) v = `call_${++this.callSeq}`;
    this.usedCallIds.add(v);
    return v;
  }

  /** Streams one reply into a new assistant item and records it in the conversation. */
  private async callModel(mode: Mode, route: Route, signal: AbortSignal, mayRetry = true): Promise<ModelReply> {
    const { provider, model } = route;
    const s = this.deps.settings();
    const format = this.toolFormat(route);
    const names = toolsFor(mode);
    const system = await this.buildSystemPrompt(mode, format, route);
    const history = this.history();
    const item: AssistantItem = { kind: 'assistant', id: randomUUID(), text: '', status: 'streaming', mode, model, server: route.server.entry.name };
    if (route.routed) item.routed = true;
    this.add(item);

    let raw = '';
    let calls: ToolCall[] = [];
    let status: ModelReply['status'] = 'done';
    let error: string | undefined;
    let note: string | undefined;
    let usage = '';
    const started = Date.now();
    try {
      const events = provider.chat(
        {
          model,
          system,
          messages: format === 'text' ? toTextConversation(history) : history,
          temperature: route.server.entry.temperature ?? s.temperature,
          contextWindow: this.contextWindowOf(route),
          idleMs: s.timeoutSec * 1000,
          tools: format === 'native' ? names.map((n) => TOOL_SPECS[n]) : undefined,
        },
        signal,
      );
      for await (const ev of events) {
        if (ev.type === 'text') {
          raw += ev.delta;
          item.text = raw;
          this.events?.itemDelta?.(item.id, ev.delta);
        } else if (ev.type === 'tool_call') {
          calls.push(ev.call);
        } else if (ev.type === 'usage') {
          usage = `, ${ev.input ?? '?'} tokens in, ${ev.output ?? '?'} out`;
        } else if (ev.reason === 'aborted') {
          status = 'stopped';
        } else if (ev.reason === 'error') {
          status = 'error';
          error = ev.message;
        } else if (ev.reason === 'length') {
          note = 'The reply stopped at the length limit.';
        }
      }
    } catch (e) {
      status = signal.aborted ? 'stopped' : 'error';
      error = status === 'error' ? messageOf(e) : undefined;
    }
    this.deps.log(`Reply ${status} after ${Date.now() - started} ms${usage}${calls.length ? `, ${calls.length} tool call(s)` : ''}${error ? `: ${error}` : ''}`);

    // the model can't take tool definitions: remember that and ask again without them
    if (status === 'error' && format === 'native' && mayRetry && isNoToolsError(error)) {
      this.toolSupport.set(this.toolKey(provider, model), false);
      this.deps.log(`${model} doesn't support native tools; ${s.textToolFallback ? 'using the text tool format' : 'continuing without tools'}.`);
      this.remove(item.id);
      this.refreshToolsNotes();
      return this.callModel(mode, route, signal, false);
    }

    let clean = visibleText(raw).text.trim();
    // text format, or a model that wrote a tool block although it had native tools
    const thought = stripThinking(raw).text;
    if (status === 'done' && calls.length === 0 && format !== 'none' && /```(?:tool|json)\b/.test(thought)) {
      const parsed = parseTextToolCalls(thought);
      if (parsed.calls.length > 0) {
        calls = parsed.calls.map((c) => ({ id: '', name: c.name, args: c.args }));
        clean = parsed.visible;
      }
    }
    if (status !== 'done') calls = [];
    calls = calls.map((c) => ({ ...c, id: this.uniqueCallId(c.id) }));

    if (status !== 'error' && clean === '' && calls.length > 0) {
      this.remove(item.id); // no empty bubble above the tool rows
    } else {
      item.status = status;
      item.error = error;
      item.note = note;
      this.update(item);
    }
    if ((status === 'done' && (clean || calls.length > 0)) || (status === 'stopped' && clean)) {
      this.remember({ role: 'assistant', content: clean, toolCalls: calls.length > 0 ? calls : undefined, itemId: item.id });
    }
    return { status, text: clean, calls };
  }

  private async runTool(call: ToolCall, mode: Mode, signal: AbortSignal): Promise<ToolRun> {
    const v = validateCall(call.name, call.args, toolsFor(mode));
    if (!v.ok) {
      const item: ToolItem = { kind: 'tool', id: randomUUID(), tool: 'unknown', title: call.name || 'Tool call', state: 'error', meta: 'invalid call', details: v.error };
      this.add(item);
      return { content: `Error: ${v.error}`, summary: `${call.name} · invalid call`, failed: true, endTurn: false };
    }
    const { title, path: file } = toolTitle(v.call, this.base());
    const item: ToolItem = { kind: 'tool', id: randomUUID(), tool: v.call.name, title, state: 'running', path: file };
    this.add(item);
    let outcome: ToolOutcome;
    try {
      outcome = await executeTool(v.call, await this.toolEnv(item, signal));
    } catch (e) {
      outcome = { content: `Error: ${messageOf(e)}`, state: 'error', meta: 'error', details: messageOf(e), failed: true };
    }
    item.state = outcome.state;
    item.meta = outcome.meta ?? item.meta;
    item.details = outcome.details ?? item.details;
    item.masked = outcome.masked || undefined;
    item.approval = undefined;
    if (outcome.checkpoint) {
      item.undo = 'available';
      this.checkpointOf.set(item.id, outcome.checkpoint);
    }
    this.update(item);
    return {
      content: outcome.content,
      summary: `${item.title} · ${outcome.meta ?? outcome.state}`,
      failed: Boolean(outcome.failed),
      endTurn: Boolean(outcome.endTurn) || outcome.state === 'stopped',
    };
  }

  private async toolEnv(item: ToolItem, signal: AbortSignal): Promise<ToolEnv> {
    const s = this.deps.settings();
    const ws = this.deps.workspace();
    return {
      base: this.base(),
      workspaceRoots: ws.roots,
      focus: await Focus.create(this.focusRoots()),
      auto: this._auto,
      autoScope: s.autoScope,
      policy: { safe: s.safeCommands, denied: s.deniedCommands },
      shell: s.shell,
      excludes: ws.excludes,
      newFileEol: ws.newFileEol,
      signal,
      checkpoints: this.checkpoints,
      hooks: this.deps.hooks ?? {},
      ask: (approval) => this.ask(item, approval, signal),
      update: (patch) => {
        Object.assign(item, patch);
        this.update(item);
      },
      addToFocus: (p) => this.addToFocus(p),
      rememberDiff: (file, before, after) => this.diffs.set(item.id, { file, before, after }),
    };
  }

  /** Shows a card on the tool row and waits. Stop answers every open card with "stop". */
  private ask(item: ToolItem, approval: Approval, signal: AbortSignal): Promise<Decision> {
    if (signal.aborted) return Promise.resolve({ choice: 'stop' });
    item.state = 'waiting';
    item.approval = approval;
    this.update(item);
    return new Promise((resolve) => {
      const finish = (d: Decision): void => {
        this.pending.delete(item.id);
        signal.removeEventListener('abort', onAbort);
        item.approval = undefined;
        item.state = d.choice === 'stop' ? 'stopped' : 'running';
        this.update(item);
        resolve(d);
      };
      const onAbort = (): void => finish({ choice: 'stop' });
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(item.id, { kind: approval.type, finish });
    });
  }

  private pause(text: string, signal: AbortSignal): Promise<'continue' | 'stop'> {
    const card: CardItem = { kind: 'card', id: randomUUID(), card: 'pause', text, state: 'open' };
    this.add(card);
    if (signal.aborted) return Promise.resolve('stop');
    return new Promise((resolve) => {
      const finish = (d: Decision): void => {
        this.pending.delete(card.id);
        signal.removeEventListener('abort', onAbort);
        card.state = 'closed';
        card.choice = d.choice === 'continue' ? 'continue' : 'stop';
        this.update(card);
        resolve(card.choice as 'continue' | 'stop');
      };
      const onAbort = (): void => finish({ choice: 'stop' });
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(card.id, { kind: 'pause', finish });
    });
  }

  /** "Build this plan" switches to Build and asks the model to carry out the plan above. */
  private planCard(): void {
    const card: CardItem = { kind: 'card', id: randomUUID(), card: 'plan', state: 'open' };
    this.add(card);
    this.pending.set(card.id, {
      kind: 'plan',
      finish: (d) => {
        this.pending.delete(card.id);
        card.state = 'closed';
        card.choice = d.choice;
        this.update(card);
        if (d.choice === 'build') {
          this.events?.mode?.('build');
          void this.send('Build the plan above.', 'build');
        }
      },
    });
  }

  /** After a reply: does the loaded model really have the requested context, and does it fit the GPU? */
  private async checkContext(route: Route): Promise<void> {
    const { provider, model } = route;
    const key = this.toolKey(provider, model);
    if (!provider.loadedInfo || this.checkedContext.has(key)) return;
    this.checkedContext.add(key);
    const requested = this.contextWindowOf(route);
    try {
      const info = await provider.loadedInfo(model, AbortSignal.timeout(3000));
      if (!info) return;
      if (info.contextLength && info.contextLength < requested) {
        this.deps.log(`${model} is loaded with a ${info.contextLength}-token context, smaller than the ${requested} requested.`);
      }
      if (info.partialOffload) this.deps.log(`${model} doesn't fit into GPU memory completely, so replies will be slower.`);
    } catch {
      // informational only
    }
  }
}
