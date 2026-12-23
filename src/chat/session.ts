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
import { checkUrl, NetFetch } from '../net/guard';
import { createProvider, discover } from '../providers/discovery';
import { OllamaProvider } from '../providers/ollama';
import { ApiStyle, ChatMessage, Endpoint, isNoToolsError, ModelInfo, Provider, ToolCall } from '../providers/types';
import { isSensitiveFile, maskSecrets } from '../secrets/filter';
import { stripThinking, visibleText } from '../shared/think';
import { Decision, executeTool, HostHooks, ToolEnv, ToolOutcome, toolTitle } from '../tools/execute';
import {
  Approval,
  AssistantItem,
  CardItem,
  CHOICES,
  Mode,
  NoticeItem,
  Pin,
  ServerStatus,
  ThreadItem,
  ToolItem,
} from '../ui/protocol';

export interface SessionSettings {
  serverUrl: string;
  apiStyle: ApiStyle | 'auto';
  model: string;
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
  toolsNote(note: string | undefined): void;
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
}

type PendingKind = keyof typeof CHOICES;

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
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
  private _models: ModelInfo[] = [];
  private _items: ThreadItem[] = [];
  private conversation: ConvMessage[] = [];
  private provider?: Provider;
  private model?: string;
  private controller?: AbortController;
  private discoverySeq = 0;
  private checkedContext = new Set<string>();
  private events?: Partial<SessionEvents>;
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

  get status(): ServerStatus {
    return { ...this._status };
  }
  get items(): ThreadItem[] {
    return clone(this._items);
  }
  get models(): ModelInfo[] {
    return [...this._models];
  }
  get currentModel(): string | undefined {
    return this.model;
  }
  get endpoint(): Endpoint | undefined {
    return this.provider?.endpoint;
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

  /** Probes for a server (configured URL or default loopback ports) and picks a model. */
  async findServer(): Promise<void> {
    const seq = ++this.discoverySeq;
    this.setStatus({ state: 'searching' });
    const s = this.deps.settings();
    const keys = await this.deps.apiKeys();
    const outcome = await discover(this.deps.net, { url: s.serverUrl, apiStyle: s.apiStyle, keyFor: (b) => keys[b] });
    if (seq !== this.discoverySeq) return;

    if (!outcome.endpoint) {
      this.provider = undefined;
      this._models = [];
      this.model = undefined;
      this.deps.log(`No LLM server found. Probed ${outcome.probed.join(', ')}${outcome.error ? `: ${outcome.error}` : ''}`);
      this.setStatus({ state: 'offline', probed: outcome.probed, problem: outcome.error });
      return;
    }

    const endpoint = outcome.endpoint;
    this.provider = createProvider(endpoint, this.deps.net, keys[endpoint.baseUrl]);
    let problem: string | undefined;
    try {
      this._models = await this.provider.listModels(AbortSignal.timeout(5000));
    } catch (e) {
      this._models = [];
      problem = `Couldn't list the server's models: ${messageOf(e)}`;
    }
    if (seq !== this.discoverySeq) return;
    this.deps.log(`Connected to ${endpoint.baseUrl} (${endpoint.flavor}); ${this._models.length} model(s).`);
    await this.applyModel(s.model, problem);
  }

  /** Called when the model setting changes. */
  async setModel(preferred: string): Promise<void> {
    if (this._status.state !== 'connected' || !this.provider) return;
    await this.applyModel(preferred);
  }

  private async applyModel(preferred: string, problem?: string): Promise<void> {
    const endpoint = this.provider?.endpoint;
    if (!endpoint) return;
    const local = this._models.filter((m) => !m.remote);
    const blockedCount = this._models.length - local.length;
    let model: string | undefined;

    if (preferred) {
      const found = this._models.find((m) => m.id === preferred);
      if (found?.remote) this.deps.log(`${preferred} is a cloud model; AutomCode won't use it.`);
      else if (found || this._models.length === 0) model = preferred; // a server that can't list models: trust the setting
      else this.deps.log(`The server has no model called ${preferred}; using another one.`);
    }
    model ??= local[0]?.id;
    if (!model && !problem) {
      problem =
        blockedCount > 0
          ? "This server only offers cloud models, and AutomCode won't send your code to the cloud."
          : 'The server has no models yet. Load or pull one, then try again.';
    }
    this.model = model;
    if (model) await this.detectTools(model);
    this.setStatus({
      state: 'connected',
      kind: checkUrl(endpoint.baseUrl, this.deps.settings().allowedHosts).kind,
      host: hostOf(endpoint.baseUrl),
      flavor: endpoint.flavor,
      model,
      modelCount: local.length,
      blockedCount,
      problem: model ? undefined : problem,
    });
    this.refreshToolsNote();
  }

  private toolKey(model: string): string {
    return `${this.provider?.endpoint.baseUrl ?? ''}|${model}`;
  }

  /** Asks the server whether the model takes tool definitions (Ollama knows; others can't say). */
  private async detectTools(model: string): Promise<void> {
    const key = this.toolKey(model);
    if (!this.provider || this.toolSupport.has(key)) return;
    try {
      const supported = await this.provider.supportsTools(model, AbortSignal.timeout(3000));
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

  private toolFormat(): ToolFormat {
    if (this.toolsOffReason()) return 'none';
    if (this.model && this.toolSupport.get(this.toolKey(this.model)) === false) return this.deps.settings().textToolFallback ? 'text' : 'none';
    return 'native';
  }

  /** Why the tools are off or limited, for the UI and the model. */
  toolsNote(): string | undefined {
    const off = this.toolsOffReason();
    if (off) return off;
    const m = this.model;
    if (m && this.toolSupport.get(this.toolKey(m)) === false) {
      return this.deps.settings().textToolFallback
        ? `${m} has no native tool support, so it calls the tools in text form.`
        : `${m} can't use tools, so AutomCode only chats with it. Turn on automcode.agent.textToolFallback or pick another model.`;
    }
    return undefined;
  }

  refreshToolsNote(): void {
    this.events?.toolsNote?.(this.toolsNote());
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
    this.events?.pins?.(this.pinList);
  }

  async addPins(paths: readonly string[]): Promise<void> {
    let added = false;
    for (const raw of paths) {
      const abs = path.resolve(raw);
      if (this.pins.some((p) => samePath(p, abs))) continue;
      const st = await stat(abs).catch(() => undefined);
      if (!st) continue;
      this.pins.push(abs);
      this.pinInfo.set(abs, { kind: st.isDirectory() ? 'folder' : 'file' });
      added = true;
    }
    if (!added) return;
    this.emitPins();
    await this.estimatePins();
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
    this.events?.pins?.(this.pinList);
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

  private async buildSystemPrompt(mode: Mode, format: ToolFormat): Promise<string> {
    const ctx: PromptContext = { mode, format, tools: toolsFor(mode) };
    if (format === 'none') {
      ctx.toolsOff = this.toolsNote();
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
    try {
      if (!this.provider || !this.model) {
        const item: AssistantItem = {
          kind: 'assistant',
          id: randomUUID(),
          text: '',
          status: 'error',
          mode,
          error: !this.provider ? 'No LLM server is connected.' : (this._status.problem ?? 'No model is selected.'),
        };
        this.add(item);
        return;
      }
      const s = this.deps.settings();
      const host: TurnHost = {
        mode,
        signal: controller.signal,
        maxIterations: s.maxIterations,
        toolsOn: () => this.toolFormat() !== 'none',
        callModel: async () => {
          const reply = await this.callModel(mode, controller.signal);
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
    const s = this.deps.settings();
    if (lastDone && this.model && this.provider instanceof OllamaProvider) {
      void this.checkOllamaContext(this.provider, this.model, s.contextWindow);
    }
  }

  private uniqueCallId(id: string): string {
    let v = id && !this.usedCallIds.has(id) ? id : `call_${++this.callSeq}`;
    while (this.usedCallIds.has(v)) v = `call_${++this.callSeq}`;
    this.usedCallIds.add(v);
    return v;
  }

  /** Streams one reply into a new assistant item and records it in the conversation. */
  private async callModel(mode: Mode, signal: AbortSignal, mayRetry = true): Promise<ModelReply> {
    const provider = this.provider as Provider;
    const model = this.model as string;
    const s = this.deps.settings();
    const format = this.toolFormat();
    const names = toolsFor(mode);
    const system = await this.buildSystemPrompt(mode, format);
    const history = this.history();
    const item: AssistantItem = { kind: 'assistant', id: randomUUID(), text: '', status: 'streaming', mode };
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
          temperature: s.temperature,
          contextWindow: s.contextWindow,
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
      this.toolSupport.set(this.toolKey(model), false);
      this.deps.log(`${model} doesn't support native tools; ${s.textToolFallback ? 'using the text tool format' : 'continuing without tools'}.`);
      this.remove(item.id);
      this.refreshToolsNote();
      return this.callModel(mode, signal, false);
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
  private async checkOllamaContext(provider: OllamaProvider, model: string, requested: number): Promise<void> {
    if (this.checkedContext.has(model)) return;
    this.checkedContext.add(model);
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
