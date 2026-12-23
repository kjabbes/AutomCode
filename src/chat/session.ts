import { randomUUID } from 'node:crypto';
import { systemPrompt } from '../agent/prompts';
import { NetFetch, checkUrl } from '../net/guard';
import { createProvider, discover } from '../providers/discovery';
import { OllamaProvider } from '../providers/ollama';
import { ApiStyle, ChatMessage, Endpoint, ModelInfo, Provider } from '../providers/types';
import { stripThinking } from '../shared/think';
import { ChatMessageView, MessageStatus, Mode, ServerStatus } from '../ui/protocol';

export interface SessionSettings {
  serverUrl: string;
  apiStyle: ApiStyle | 'auto';
  model: string;
  contextWindow: number;
  temperature: number;
  timeoutSec: number;
  allowedHosts: readonly string[];
}

/** What the session tells the UI. */
export interface SessionEvents {
  status(status: ServerStatus): void;
  messageStart(message: ChatMessageView): void;
  messageDelta(id: string, delta: string): void;
  messageEnd(id: string, status: MessageStatus, error?: string, note?: string): void;
  messageRemoved(id: string): void;
  busy(busy: boolean): void;
  cleared(): void;
}

export interface SessionDeps {
  net: NetFetch;
  settings(): SessionSettings;
  /** stored API keys by base URL */
  apiKeys(): Promise<Record<string, string>>;
  log(message: string): void;
}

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

/**
 * One chat: server connection, model choice, message history, streaming and Stop.
 * Has no VS Code dependency, so tests can drive it against the mock server.
 */
export class ChatSession {
  private _status: ServerStatus = { state: 'searching' };
  private _models: ModelInfo[] = [];
  private _messages: ChatMessageView[] = [];
  private provider?: Provider;
  private model?: string;
  private controller?: AbortController;
  private discoverySeq = 0;
  private checkedContext = new Set<string>();
  private events?: SessionEvents;

  constructor(private readonly deps: SessionDeps) {}

  attach(events: SessionEvents): void {
    this.events = events;
  }

  get status(): ServerStatus {
    return { ...this._status };
  }
  get messages(): ChatMessageView[] {
    return this._messages.map((m) => ({ ...m }));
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

  private setStatus(status: ServerStatus): void {
    this._status = status;
    this.events?.status({ ...status });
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
    this.applyModel(s.model, problem);
  }

  /** Called when the model setting changes. */
  setModel(preferred: string): void {
    if (this._status.state !== 'connected' || !this.provider) return;
    this.applyModel(preferred);
  }

  private applyModel(preferred: string, problem?: string): void {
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
  }

  async send(text: string, mode: Mode): Promise<void> {
    const content = text.trim();
    if (!content || this.controller) return;
    const user: ChatMessageView = { id: randomUUID(), role: 'user', text: content, status: 'done', mode };
    this._messages.push(user);
    this.events?.messageStart({ ...user });
    await this.generate(mode);
  }

  /** Runs the last user message again, replacing a failed or stopped reply. */
  async retry(mode: Mode): Promise<void> {
    if (this.controller) return;
    const last = this._messages[this._messages.length - 1];
    if (last?.role === 'assistant' && (last.status === 'error' || last.status === 'stopped')) {
      this._messages.pop();
      this.events?.messageRemoved(last.id);
    }
    if (this._messages[this._messages.length - 1]?.role !== 'user') return;
    await this.generate(mode);
  }

  stop(): void {
    this.controller?.abort();
  }

  newChat(): void {
    this.stop();
    this._messages = [];
    this.events?.cleared();
  }

  /** History for the model: thinking stripped, failed replies dropped, roles alternating. */
  history(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const m of this._messages) {
      if (m.status === 'streaming' || (m.role === 'assistant' && m.status === 'error')) continue;
      const content = m.role === 'assistant' ? stripThinking(m.text).text.trim() : m.text;
      if (!content) continue;
      const last = out[out.length - 1];
      if (last?.role === m.role) last.content += `\n\n${content}`;
      else out.push({ role: m.role, content });
    }
    while (out.length > 0 && out[0].role !== 'user') out.shift();
    return out;
  }

  private async generate(mode: Mode): Promise<void> {
    const provider = this.provider;
    const model = this.model;
    const s = this.deps.settings();
    const history = this.history();
    const reply: ChatMessageView = { id: randomUUID(), role: 'assistant', text: '', status: 'streaming', mode };
    this._messages.push(reply);
    this.events?.messageStart({ ...reply });

    const controller = new AbortController();
    this.controller = controller;
    this.events?.busy(true);
    const started = Date.now();
    let status: MessageStatus = 'done';
    let error: string | undefined;
    let note: string | undefined;
    let usage = '';

    try {
      if (!provider) throw new Error('No LLM server is connected.');
      if (!model) throw new Error(this._status.problem ?? 'No model is selected.');
      const events = provider.chat(
        {
          model,
          system: systemPrompt(mode),
          messages: history,
          temperature: s.temperature,
          contextWindow: s.contextWindow,
          idleMs: s.timeoutSec * 1000,
        },
        controller.signal,
      );
      for await (const ev of events) {
        if (ev.type === 'text') {
          reply.text += ev.delta;
          this.events?.messageDelta(reply.id, ev.delta);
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
      status = controller.signal.aborted ? 'stopped' : 'error';
      error = status === 'error' ? messageOf(e) : undefined;
    } finally {
      reply.status = status;
      reply.error = error;
      reply.note = note;
      if (this.controller === controller) this.controller = undefined;
      this.events?.messageEnd(reply.id, status, error, note);
      this.events?.busy(false);
      this.deps.log(`Reply ${status} after ${Date.now() - started} ms${usage}${error ? `: ${error}` : ''}`);
    }

    if (status === 'done' && model && provider instanceof OllamaProvider) {
      void this.checkOllamaContext(provider, model, s.contextWindow);
    }
  }

  /** After the first reply: does the loaded model really have the requested context, and does it fit the GPU? */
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
