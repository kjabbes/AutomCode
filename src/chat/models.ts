import { classifyHost, type NetFetch } from '../net/guard';
import type { Where } from '../problems';
import { createProvider, discoverLocal, probeServer } from '../providers/discovery';
import { type ApiLocation, isHidden, modelsOf, planRoutes, readServers, resolveRef, type RouteChoice, type RoutePlan, type ServerConfig, type ServerEntry, type ServerView } from '../providers/servers';
import { LEAST_REPLY } from '../providers/anthropic';
import { fieldsFor, readTemplates, type Template, templateFor } from '../providers/templates';
import { contextOverflow, type Endpoint, isInvalid, isNoPicturesError, isNoSystemRoleError, isNoToolsError, type ModelInfo, optionalFields, type Provider, ProviderError, refusedField } from '../providers/types';
import { type EndpointKind, type Mode, type ModelRoute, MODES, type ServerStatus } from '../shared/protocol';
import { messageOf } from '../shared/text';

// The servers, the model of each mode, and what the servers' answers taught about their models (ARCHITECTURE.md,
// section 8). It knows no chat: what a chat does with all this is in session.ts.

/** The settings that say which servers there are, and which model a mode gets. The servers come from automcode.servers, or the older single server.url. */
export interface ModelSettings extends ServerConfig {
  /** the default model: a model name or a server name; empty means the first server's */
  model: string;
  /** automcode.models: a model or server name per mode */
  models: Partial<Record<Mode, string>>;
  contextWindow: number;
  /** automcode.hiddenModels: left out of the pickers, and never chosen automatically */
  hiddenModels: readonly string[];
}

export interface ModelsDeps {
  net: NetFetch;
  settings(): ModelSettings;
  /** stored API keys by base URL */
  apiKeys(): Promise<Record<string, string>>;
  /** AutomCode's own folder, with the templates of the APIs */
  home: string;
  /** loopback ports to search when no server is configured, for tests; else the templates name the addresses */
  ports?: readonly number[];
}

/** A server as the model picker and the key commands see it. */
export interface ServerSummary extends ServerView {
  baseUrl: string;
  host: string;
  kind: EndpointKind;
  problem?: string;
  needsKey: boolean;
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

export interface ServerState extends Connection {
  entry: ServerEntry;
}

/** The server and model of one turn: chosen when the turn starts, so a Build loop never switches. */
export interface Route {
  server: ServerState;
  provider: Provider;
  model: string;
  routed: boolean;
  note?: string;
}

/** What a server and one of its models are known by. */
type ModelOn = Pick<Route, 'provider' | 'model'>;

/** What a server's answers taught about a model it has loaded. */
interface Load {
  /** the context size asked for when this was learned; it says nothing about another size */
  requested: number;
  contextLength?: number;
  notes: string[];
}

/** Everything that a server's answers taught about one of its models, until "Find server" starts over. */
interface Learned {
  /** whether it takes tool definitions; undefined as long as nobody knows */
  tools?: boolean;
  /** whether it sees pictures, from what Ollama says and from what other servers took or refused */
  sees?: boolean;
  /** the pictures that the server refused, each alone in its request, with the status. The answers didn't say why */
  refused: Map<string, number>;
  /** its chat template has no system role: the instructions go into the first user message */
  noSystemRole?: boolean;
  /** the fields of a request that it refused: null leaves one out */
  fields: Record<string, unknown>;
  /** the context sizes that the server was asked about after a reply */
  checked: Set<number>;
  load?: Load;
}

/** A request that a server refused: its answer, and what was in the request. */
interface Refused {
  error?: string;
  cause?: unknown;
  /** it had tool definitions */
  tools?: boolean;
  /** the pictures in it, the latest last */
  pictures?: readonly string[];
  /** how many tokens AutomCode counted for its prompt, unless that was shortened for this reason already */
  counted?: number;
}

/** How a refused request goes to the server once more, and why. */
export interface Again {
  /** for the log */
  why: string;
  /** about pictures, for the chat: the request goes without them */
  say?: string;
  /** the one picture that goes with it after all */
  keep?: string;
  /** a picture that was refused alone, in words that say nothing: the next reply shows whether it was the reason */
  suspect?: string;
  /** the prompt has to get shorter first */
  shorten?: true;
  /** this form was a guess: takes back what was learned, when the request fails in that form too */
  undo?: () => void;
}

/** The longest reply to ask for, where the API wants a number, and the least: the room beside a long prompt is only an estimate. */
const [MOST_REPLY, LEAST_ROOM] = [16_000, 1024];

/** With a server down, a message looks for it again at most this often (ms), so typing doesn't wait on a probe each time. */
const REPROBE_MS = 30_000;

/** Servers found on loopback ports are named by what they are: ollama, lmstudio, ollama-11435. */
function discoveredEntries(found: Endpoint[]): ServerEntry[] {
  const taken = new Set<string>();
  return found.map((endpoint) => {
    let name: string = endpoint.flavor;
    if (taken.has(name)) name = `${name}-${new URL(endpoint.baseUrl).port}`;
    taken.add(name);
    return { name, baseUrl: endpoint.baseUrl, apiPrefix: endpoint.apiPrefix ?? '/v1', apiStyle: 'auto', styleFixed: false };
  });
}

export class Models {
  private _status: ServerStatus = { state: 'searching' };
  private _source: 'servers' | 'url' | 'discover' = 'discover';
  private servers: ServerState[] = [];
  private plan: RoutePlan = { modes: {} };
  private probed: string[] = [];
  private configProblems: string[] = [];
  private discoverySeq = 0;
  private routeSeq = 0;
  /** the running search, so a message sent meanwhile waits for it */
  private searching?: Promise<void>;
  /** when the last search finished */
  private probedAt = 0;
  /** the templates of the known APIs, as last read */
  private _apis: readonly Template[] = [];
  private apisText?: string;
  /** why the user's file with them can't be used */
  private _apisProblem?: string;
  /** by keyOf() */
  private readonly learned = new Map<string, Learned>();

  constructor(
    private readonly deps: ModelsDeps,
    private readonly log: (message: string) => void,
    /** hears of an error that can be a problem of AutomCode itself */
    private readonly check: (where: Where, e: unknown) => void,
    /** hears of each new status, and after a choice of models also what there is to say about them */
    private readonly changed: (status: ServerStatus, notes?: ReadonlySet<string>) => void,
  ) {}

  get status(): ServerStatus {
    return { ...this._status };
  }
  /** where the servers came from: automcode.servers, automcode.server.url, or loopback discovery */
  get source(): 'servers' | 'url' | 'discover' {
    return this._source;
  }
  get list(): ServerSummary[] {
    return this.views().map((view, i) => {
      const x = this.servers[i];
      return { ...view, baseUrl: x.entry.baseUrl, host: this.where(x).host, kind: this.where(x).kind, problem: x.problem, needsKey: x.needsKey };
    });
  }
  /** The servers as the choice of a model sees them. */
  private views(): ServerView[] {
    const hidden = this.deps.settings().hiddenModels;
    return this.servers.map((x) => ({ name: x.entry.name, connected: Boolean(x.provider), model: x.entry.model, models: x.models, listed: x.listed, hidden }));
  }

  get apis(): readonly Template[] {
    return this._apis;
  }
  /** Why the user's file with the templates can't be used. AutomCode's own count then. */
  get apisProblem(): string | undefined {
    return this._apisProblem;
  }

  /** Reads the templates of the APIs again. After a change, everything about the models is learned anew. True when there was one. */
  async readApis(): Promise<boolean> {
    const found = await readTemplates(this.deps.home);
    if (found.log) this.log(found.log);
    if (found.problem && found.problem !== this._apisProblem) this.log(`Couldn't use the API templates: ${found.problem}`);
    this._apis = found.apis;
    this._apisProblem = found.problem;
    if (found.text === this.apisText) return false;
    this.apisText = found.text;
    if (found.unwritten) {
      this.log(`Couldn't write the API templates: ${messageOf(found.unwritten)}`);
      this.check('api templates', found.unwritten);
    }
    this.forget();
    return true;
  }

  where(x: ServerState): { server: string; host: string; kind: EndpointKind; flavor: string } {
    const url = new URL(x.entry.baseUrl);
    return { server: x.entry.name, host: url.host, kind: classifyHost(url.hostname), flavor: x.provider?.endpoint.flavor ?? '' };
  }

  /** The hosts of the servers that aren't on this PC. */
  remoteHosts(): string[] {
    return this.servers.flatMap((s) => {
      const { host, hostname } = new URL(s.entry.baseUrl);
      return classifyHost(hostname) === 'loopback' ? [] : [host, hostname];
    });
  }

  // ---------- finding the servers ----------

  /**
   * Connects to the configured servers, or with none configured to every server on the usual
   * loopback ports, and chooses the model of each mode. What was learned about their models is
   * learned again: the user may have loaded one with more context, or updated a server.
   */
  find(): Promise<void> {
    return this.search(true);
  }

  private async search(relearn: boolean): Promise<void> {
    const run = this.discover(relearn);
    this.searching = run;
    try {
      await run;
    } finally {
      if (this.searching === run) this.searching = undefined;
      this.probedAt = Date.now();
    }
  }

  /**
   * Before a turn: waits for a search that is still running, and looks again when the mode has no
   * model, or when a server is down and the last search is a while ago. A server started after
   * VS Code, or one that came back, is found without "Find server".
   */
  async reconnectIfNeeded(mode: Mode): Promise<void> {
    if (await this.searchDone()) return;
    const down = this.servers.some((x) => !x.provider);
    if (!this.routeFor(mode) || (down && Date.now() - this.probedAt > REPROBE_MS)) await this.search(false);
  }

  /** Waits until no search is running, also when a newer one replaces the first. False when none was. */
  private async searchDone(): Promise<boolean> {
    if (!this.searching) return false;
    while (this.searching) await this.searching;
    return true;
  }

  private async discover(relearn: boolean): Promise<void> {
    const seq = ++this.discoverySeq;
    this.setStatus({ state: 'searching' });
    const s = this.deps.settings();
    const keys = await this.deps.apiKeys().catch((e: unknown) => {
      this.log(`Couldn't read the stored API keys: ${messageOf(e)}. Looking for servers without them.`);
      return {} as Record<string, string>;
    });
    await this.readApis();
    const list = readServers(s);
    let states: ServerState[];
    let probed: string[];
    if (list.source === 'discover') {
      const local = await discoverLocal(this.deps.net, this.usualPlaces(), { keyFor: (b) => keys[b] });
      const entries = discoveredEntries(local.found);
      probed = local.probed;
      states = await Promise.all(
        local.found.map(async (endpoint, i) => ({ entry: entries[i], ...(await this.listModels(endpoint, keys[endpoint.baseUrl])) })),
      );
    } else {
      probed = list.entries.map((e) => e.baseUrl);
      states = await this.connectAll(list.entries, keys);
    }
    if (seq !== this.discoverySeq) return;

    if (relearn) {
      this.forget();
    } else {
      // a server that was down may be a restarted one, so it is learned again too
      const wasUp = new Set(this.servers.filter((x) => x.provider).map((x) => x.entry.baseUrl));
      for (const x of states) if (x.provider && !wasUp.has(x.entry.baseUrl)) this.forget(x.entry.baseUrl);
    }
    this.servers = states;
    this._source = list.source;
    this.probed = probed;
    this.configProblems = list.problems;
    for (const p of list.problems) this.log(p);
    for (const x of states) {
      this.log(
        x.provider
          ? `Connected to ${x.entry.name} (${x.entry.baseUrl}, ${x.provider.endpoint.flavor} API: ${x.provider.endpoint.style}); ${x.listed ? `${x.models.length} model(s)` : 'no model list'}.`
          : `${x.entry.name} (${x.entry.baseUrl}): ${x.problem ?? "didn't answer."}`,
      );
    }
    if (states.length === 0 && list.source === 'discover') this.log(`No LLM server found. Probed ${probed.join(', ')}.`);
    await this.applyRoutes(seq);
  }

  private usualPlaces(): ApiLocation[] {
    return this.deps.ports?.map((port) => ({ baseUrl: `http://127.0.0.1:${port}`, apiPrefix: '/v1' })) ?? this._apis.flatMap((t) => (t.search ? [t.at] : []));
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
        return { entry, ...(await connection) };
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
      // what the server answered says nothing here: a wrong address can answer anything
      if (!(e instanceof ProviderError)) this.check('model list', e);
      return { provider, models: [], listed: false, needsKey: false, problem: `Couldn't get the model list: ${messageOf(e)}` };
    }
  }

  // ---------- the model of each mode ----------

  /** Called when automcode.model, automcode.models or automcode.hiddenModels changes: chooses the models again. */
  async reroute(): Promise<void> {
    await this.searchDone(); // it may have read the settings before the change
    if (this._status.state !== 'connected') return;
    await this.applyRoutes(this.discoverySeq);
  }

  private async applyRoutes(seq: number): Promise<void> {
    const run = ++this.routeSeq;
    const s = this.deps.settings();
    const plan = planRoutes(this.views(), s.model, s.models);
    const choices = [plan.default, ...Object.values(plan.modes)].filter((c): c is RouteChoice => c !== undefined);
    for (const c of choices) {
      const provider = this.servers[c.index]?.provider;
      if (provider) await this.detectAbilities({ provider, model: c.model });
    }
    // a newer search or a newer choice counts, however long the servers took to answer
    if (seq !== this.discoverySeq || run !== this.routeSeq) return;
    this.plan = plan;
    const notes = new Set(choices.flatMap((c) => (c.note ? [c.note] : [])));
    for (const note of notes) this.log(note);
    this.setStatus(this.composeStatus(), notes);
  }

  routeFor(mode: Mode): Route | undefined {
    const c = this.plan.modes[mode];
    const server = c ? this.servers[c.index] : undefined;
    if (!c || !server?.provider) return undefined;
    return { server, provider: server.provider, model: c.model, routed: c.routed === true, note: c.note };
  }

  /** The model or server that a setting names. Without a route it isn't available, and `problem` can say why. */
  routeOf(ref: string): { route?: Route; problem?: string } {
    const r = resolveRef(ref, this.views());
    if (!r.ok) return { problem: r.problem };
    const server = this.servers[r.index];
    return server?.provider ? { route: { server, provider: server.provider, model: r.model, routed: true } } : {};
  }

  // ---------- the status, and why there is no model ----------

  private setStatus(status: ServerStatus, notes?: ReadonlySet<string>): void {
    this._status = status;
    this.changed({ ...status }, notes);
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
    let blockedCount = 0;
    const counted = new Set<ModelInfo[]>(); // entries that share a server share its list
    for (const x of connected) {
      if (counted.has(x.models)) continue;
      counted.add(x.models);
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
    if (this.views().some((v) => v.connected && modelsOf(v).some((m) => !m.remote && isHidden(v, m.id)))) {
      return 'Every model AutomCode could use is hidden. "AutomCode: Manage LLMs" shows one again.';
    }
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

  /** Why a turn has no model, after looking again: what was probed, and what to do. */
  noRouteProblem(): string {
    if (this.servers.some((x) => x.provider)) return this._status.problem ?? 'No model is selected.';
    const problem = this._status.state === 'offline' ? this._status.problem : undefined;
    if (this._status.state === 'offline' && this._status.needsKey) {
      return `${problem ?? `${this._status.needsKey} needs an API key.`}\nRun "AutomCode: Set API Key", then press Retry.`;
    }
    const retry = 'Press Retry once the server runs: AutomCode looks for it again.';
    if (problem) return `${problem}\n${retry}`;
    const hosts = this.probed.map((u) => {
      try {
        return new URL(u).host;
      } catch {
        return u;
      }
    });
    return `No LLM server answered${hosts.length ? ` on ${hosts.join(', ')}` : ''}. ${retry}`;
  }

  // ---------- what is known about a model ----------

  keyOf({ provider, model }: ModelOn): string {
    const ep = provider.endpoint;
    return `${ep.baseUrl}${ep.apiPrefix ?? ''}|${ep.style}|${model}`;
  }

  /** Not to be kept while waiting for something: "Find server" replaces it. */
  learnedOf(on: ModelOn): Learned {
    const key = this.keyOf(on);
    let known = this.learned.get(key);
    if (!known) this.learned.set(key, (known = { refused: new Map(), fields: {}, checked: new Set() }));
    return known;
  }

  /** Drops what was learned about the models of one server, or of all. */
  private forget(baseUrl?: string): void {
    for (const key of this.learned.keys()) {
      if (baseUrl === undefined || key.startsWith(`${baseUrl}/`) || key.startsWith(`${baseUrl}|`)) this.learned.delete(key);
    }
  }

  /** For a new chat: a model may be loaded with another context by now. */
  forgetLoads(): void {
    for (const known of this.learned.values()) {
      known.load = undefined;
      known.checked.clear();
    }
  }

  /** Asks the server whether the model takes tool definitions and sees pictures (Ollama knows; others can't say here). */
  private async detectAbilities(on: ModelOn): Promise<void> {
    if (this.learnedOf(on).tools !== undefined) return;
    try {
      const { tools, vision } = await on.provider.abilities(on.model, AbortSignal.timeout(3000));
      const known = this.learnedOf(on);
      if (tools !== undefined) known.tools = tools;
      if (vision !== undefined) known.sees = vision;
    } catch {
      // unknown: try it, and do without when the server refuses it
    }
  }

  /** Whether the model sees pictures. Undefined when its server doesn't say. */
  sees(route: Route): boolean | undefined {
    return this.learnedOf(route).sees ?? route.server.models.find((m) => m.id === route.model)?.vision;
  }

  wasRefused(route: Route, picture: string): boolean {
    return this.learnedOf(route).refused.has(picture);
  }

  /** The server took these pictures. */
  saw(route: Route, pictures: readonly string[] = []): void {
    const known = this.learnedOf(route);
    known.sees = true;
    for (const file of pictures) known.refused.delete(file);
  }

  /**
   * What a refused request says about the model: it is remembered, and the request goes there once more in another form.
   * Undefined when it says nothing of the kind.
   */
  learnFrom(route: Route, { error, cause, tools, pictures = [], counted }: Refused): Again | undefined {
    const { model } = route;
    const known = this.learnedOf(route);
    if (tools && isNoToolsError(error)) {
      known.tools = false;
      return { why: `${model} doesn't support native tools; using the text tool format.` };
    }
    if (isNoSystemRoleError(error) && !known.noSystemRole) {
      known.noSystemRole = true;
      return { why: `${model}'s chat template has no system role; its instructions go into the first user message.` };
    }
    if (pictures.length > 0 && isNoPicturesError(error)) {
      known.sees = false;
      return { why: `Asking ${model} again without the pictures.`, say: `${model} can't see pictures on this server, so it gets only their names.` };
    }
    const size = this.contextSizeOf(route);
    const tooLong = contextOverflow(error);
    const named = tooLong?.limit && tooLong.limit < size ? tooLong.limit : undefined;
    const { status: code = 0, sent = [] } = cause instanceof ProviderError ? cause : {};
    const invalid = isInvalid(cause);
    // the Messages API can't do without a limit for the reply
    const without = (field: string): unknown => (field === 'max_tokens' && route.provider.endpoint.style === 'anthropic' ? LEAST_REPLY : null);
    const field = invalid && !named ? refusedField(error, sent) : undefined;
    // that limit can also be what makes a request too long
    if (field && !(field in known.fields) && (!tooLong || field === 'max_tokens')) {
      known.fields[field] = without(field);
      return { why: `${model} refused the field "${field}", so AutomCode ${known.fields[field] === null ? 'leaves it out' : `sends ${LEAST_REPLY}`} from now on.` };
    }
    // the server may not have liked the picture, which it doesn't always say
    if (pictures.length > 0 && !tooLong && [400, 413, 415, 422].includes(code)) {
      const last = pictures[pictures.length - 1];
      // several can be too many for the server, so the last one gets a try of its own
      if (pictures.length > 1) return { why: `Asking ${model} again with the last picture only.`, say: `The server refused the request with ${pictures.length} pictures, so AutomCode asks again with the last one only.`, keep: last };
      known.refused.set(last, code);
      return { why: `Asking ${model} again without the pictures.`, say: 'The server refused the request with the picture, so AutomCode asks again without it.', suspect: last };
    }
    // Count with the size the server names, else with a quarter less, and no more than the refused prompt had. A prompt that
    // AutomCode counted as too long itself is as short as it gets: without a new size, its refusal says nothing, however often the user tries.
    if (tooLong && counted !== undefined && (named || counted < size)) {
      const limit = named ?? Math.min(counted, Math.floor(size * 0.75));
      const why = `${model} refused a prompt as too long for its context, so AutomCode counts with ${limit.toLocaleString('en-US')} tokens.`;
      known.load = { requested: this.contextWindowOf(route), contextLength: limit, notes: [...(this.loadOf(route)?.notes ?? []), why] };
      return { why, shorten: true };
    }
    // Any other words: the request goes once more with only what it needs, the tools as text. That stays if it works.
    const rest = optionalFields(sent).filter((name) => !(name in known.fields));
    if (invalid && !tooLong && (tools || rest.length > 0)) {
      const before = { tools: known.tools, fields: known.fields };
      if (tools) known.tools = false;
      known.fields = { ...known.fields, ...Object.fromEntries(rest.map((name) => [name, without(name)])) };
      known.refused.clear(); // a picture that was left out for the same words wasn't the reason
      return { why: `${model} refused the request, and AutomCode doesn't know why. It asks again with only what a request needs${tools ? ', and the tools as text' : ''}.`, undo: () => void Object.assign(known, before) };
    }
    return undefined;
  }

  /** What the model wants otherwise in the body of a request: what its template says, and what it refused. */
  fieldsOf(route: Route): Record<string, unknown> {
    return { ...fieldsFor(this.templateOf(route), route.model), ...this.learnedOf(route).fields };
  }

  templateOf(route: Route): Template | undefined {
    return templateFor(this._apis, route.provider.endpoint);
  }

  /** Why the model gets the tools in text form; undefined when it takes tool definitions, or nobody knows better yet. */
  toolsAsText(route: Route): string | undefined {
    if (this.learnedOf(route).tools === false) return `${route.model} has no native tool support, so it calls the tools in text form.`;
    return this.fieldsOf(route).tools === null ? `${route.model} calls the tools in text form, as the template of its API says.` : undefined;
  }

  /**
   * After the same request without a picture that the server had refused in words that say nothing. If that works, the picture
   * was the reason, and it doesn't go there again by itself. With a second one, the model counts as one that sees none, unless
   * it has seen one or its server says that it can. A picture that was too large (413) says nothing about the model. True when
   * it counts as one that sees none from now on.
   */
  judgeRefusal(route: Route, picture: string, worked: boolean): boolean {
    const known = this.learnedOf(route);
    if (!worked) known.refused.delete(picture);
    if (!worked || this.sees(route) || [...known.refused.values()].filter((status) => status !== 413).length < 2) return false;
    known.sees = false;
    return true;
  }

  // ---------- its context ----------

  /** What is sent as the requested context (num_ctx for Ollama). */
  contextWindowOf(route: Route): number {
    return route.server.entry.contextWindow ?? this.deps.settings().contextWindow;
  }

  /**
   * The context the model really has: the server entry's contextWindow, else what the server
   * reports for the model (vLLM), else the setting; less when the server loaded the model with less.
   */
  contextSizeOf(route: Route): number {
    const reported = route.server.models.find((m) => m.id === route.model)?.contextLength;
    const size = route.server.entry.contextWindow ?? reported ?? this.deps.settings().contextWindow;
    const loaded = this.loadOf(route)?.contextLength;
    return loaded && loaded < size ? loaded : size;
  }

  /** The longest reply to ask for after a prompt of so many tokens: what the list of models says, else what has room beside the prompt. */
  replySizeOf(route: Route, prompt: number): number {
    const listed = route.server.models.find((m) => m.id === route.model)?.maxReply;
    return Math.min(MOST_REPLY, listed ?? Math.max(LEAST_ROOM, Math.floor(this.contextSizeOf(route) - prompt * 1.1)));
  }

  /** What was learned about the loaded model, unless another context size is requested by now. */
  private loadOf(route: Route): Load | undefined {
    const { load } = this.learnedOf(route);
    return load?.requested === this.contextWindowOf(route) ? load : undefined;
  }

  /** What there is to say about the loaded model of a request, by its keyOf() and the context size it asked for. */
  loadNotes(key: string, requested: number): string[] {
    const load = this.learned.get(key)?.load;
    return load?.requested === requested ? [...load.notes] : [];
  }

  /** After a reply: does the loaded model really have the requested context, and does it fit the GPU? False when there is nothing new. */
  async checkContext(route: Route): Promise<boolean> {
    const { provider, model } = route;
    const requested = this.contextWindowOf(route); // a changed setting can load the model with another size
    if (!provider.loadedInfo || this.learnedOf(route).checked.has(requested)) return false;
    this.learnedOf(route).checked.add(requested);
    try {
      const info = await provider.loadedInfo(model, AbortSignal.timeout(3000));
      if (!info) {
        // not loaded (yet): look again after the next reply
        this.learnedOf(route).checked.delete(requested);
        return false;
      }
      // a size learned from a refusal stays, if it is smaller
      const before = this.loadOf(route);
      const seen: Load = { requested, contextLength: before?.contextLength, notes: [...(before?.notes ?? [])] };
      const n = (v: number): string => v.toLocaleString('en-US');
      if (info.contextLength && info.contextLength < requested) {
        seen.contextLength = Math.min(info.contextLength, seen.contextLength ?? info.contextLength);
        seen.notes.push(`${model} is loaded with a ${n(info.contextLength)}-token context, less than the ${n(requested)} requested.`);
      }
      if (info.partialOffload) seen.notes.push(`${model} doesn't fit into GPU memory completely, so replies are slower.`);
      for (const note of seen.notes.slice(before?.notes.length ?? 0)) this.log(note);
      this.learnedOf(route).load = seen;
      return true;
    } catch {
      return false; // informational only
    }
  }
}
