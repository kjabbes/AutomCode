/**
 * Stands in for the vscode module in the tests: esbuild.mjs points `import 'vscode'` here. It has
 * only what AutomCode uses. Settings come from package.json's defaults, then `config`; the answers
 * to pickers, inputs and messages come from `ui`.
 */
import { readFileSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

type Listener<T> = (e: T) => unknown;

export class Disposable {
  constructor(private readonly undo: () => void = () => undefined) {}
  static from(...parts: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => parts.forEach((p) => p.dispose()));
  }
  dispose(): void {
    this.undo();
  }
}

export class EventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>();
  readonly event = (listener: Listener<T>): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => void this.listeners.delete(listener));
  };
  fire(e: T): void {
    for (const l of [...this.listeners]) l(e);
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly path: string,
    readonly query: string,
    readonly authority = '',
  ) {}
  static file(p: string): Uri {
    // of a network path, the server is the authority. A URL can't do that: it drops the name localhost
    const [, server, rest] = /^\\\\([^\\]+)(\\.*)$/.exec(p) ?? [];
    return server ? new Uri('file', rest.replaceAll('\\', '/'), '', server) : new Uri('file', pathToFileURL(p).pathname, '');
  }
  static from(o: { scheme: string; path?: string; query?: string }): Uri {
    return new Uri(o.scheme, o.path ?? '', o.query ?? '');
  }
  static parse(s: string): Uri {
    const u = new URL(s);
    return new Uri(u.protocol.slice(0, -1), u.pathname, u.search.slice(1), u.host);
  }
  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(base.scheme, path.posix.join(base.path, ...parts), base.query, base.authority);
  }
  get fsPath(): string {
    if (this.scheme !== 'file') return this.path;
    return this.authority ? `\\\\${this.authority}${this.path.replaceAll('/', '\\')}` : fileURLToPath(`file://${this.path}`);
  }
  toString(): string {
    return `${this.scheme}:${this.authority && `//${this.authority}`}${this.path}${this.query ? `?${this.query}` : ''}`;
  }
}

export const version = '1.151.1';
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 } as const;
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as const;
export const QuickPickItemKind = { Separator: -1, Default: 0 } as const;
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 } as const;
export const InputBoxValidationSeverity = { Info: 1, Warning: 2, Error: 3 } as const;
export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;
export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 } as const;
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 } as const;

export class ThemeIcon {
  static readonly File = new ThemeIcon('file');
  static readonly Folder = new ThemeIcon('folder');
  constructor(readonly id: string) {}
}
export class TreeItem {
  constructor(
    readonly label: string,
    readonly collapsibleState: number,
  ) {}
}
export class TabInputTextDiff {
  constructor(
    readonly original: Uri,
    readonly modified: Uri,
  ) {}
}

// ---------- settings ----------

type Settings = Record<string, unknown>;
/** What package.json says of each setting, by full name. */
export const contributed: Record<string, { default?: unknown; pattern?: string }> = Object.assign(
  {},
  ...(JSON.parse(readFileSync('package.json', 'utf8')) as { contributes: { configuration: { properties: object }[] } }).contributes.configuration.map((group) => group.properties),
);

/** The user's and the workspace's settings by full name, e.g. 'automcode.model'. */
export const config: { user: Settings; workspace: Settings } = { user: {}, workspace: {} };

const isObject = (v: unknown): v is Settings => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Settings of VS Code that can differ per folder. */
const PER_FOLDER = new Set(['files.exclude']);

function getConfiguration(section: string, scope?: Uri | null) {
  const at = (key: string): string => `${section}.${key}`;
  const inspect = (key: string) => ({
    key: at(key),
    defaultValue: contributed[at(key)]?.default,
    globalValue: config.user[at(key)],
    workspaceValue: config.workspace[at(key)],
  });
  return {
    inspect,
    // a workspace value wins; objects are merged, as VS Code does
    get(key: string, fallback?: unknown): unknown {
      if (scope === undefined && PER_FOLDER.has(at(key))) throw new Error(`VS Code logs a warning when ${at(key)} is read without a folder or null`);
      const { defaultValue, globalValue, workspaceValue } = inspect(key);
      const set = [defaultValue, globalValue, workspaceValue].filter((v) => v !== undefined);
      if (set.length === 0) return fallback;
      return set.every(isObject) ? Object.assign({}, ...set) : set[set.length - 1];
    },
    async update(key: string, value: unknown, target: number): Promise<void> {
      const store = target === ConfigurationTarget.Workspace ? config.workspace : config.user;
      if (value === undefined) delete store[at(key)];
      else store[at(key)] = value;
      events.configuration.fire({ affectsConfiguration: (s: string) => at(key) === s || at(key).startsWith(`${s}.`) });
    },
  };
}

// ---------- what the user does ----------

type Item = { label: string } & Record<string, unknown>;
type Options = { title?: string; placeHolder?: string; prompt?: string } & Record<string, unknown>;

/** Answers for the dialogs, and what they showed. Each answer defaults to closing the dialog. */
export const ui = {
  pick: (_items: Item[], _options: Options): Item | Item[] | undefined => undefined,
  input: (_options: Options): string | undefined => undefined,
  /** what the dialog for files and folders returns */
  open: (_options: Options): Uri[] | undefined => undefined,
  /** the button pressed on a message */
  button: (_message: string, _buttons: string[]): string | undefined => undefined,
  messages: [] as string[],
  /** commands the extension ran, with their arguments */
  ran: [] as unknown[][],
  /** what the user made of a file in its editor without saving it */
  edited: undefined as string | undefined,
  /** warnings in the output channel */
  warned: [] as string[],
};

export const events = {
  configuration: new EventEmitter<{ affectsConfiguration(section: string): boolean }>(),
  folders: new EventEmitter<void>(),
  trusted: new EventEmitter<void>(),
  diagnostics: new EventEmitter<{ uris: Uri[] }>(),
};

/** Everything back to a fresh window with one trusted folder, or none. */
export function reset(folder?: string): void {
  config.user = {};
  config.workspace = {};
  ui.pick = () => undefined;
  ui.input = () => undefined;
  ui.open = () => undefined;
  ui.button = () => undefined;
  ui.messages = [];
  ui.ran = [];
  ui.edited = undefined;
  ui.warned = [];
  workspace.workspaceFolders = folder ? [{ uri: Uri.file(folder), name: path.basename(folder), index: 0 }] : undefined;
  workspace.isTrusted = true;
  quickPicks.length = 0;
  registered.clear();
}

/** Notes the text with the detail of a modal one, and presses the button the test chooses. */
async function message(text: string, ...rest: unknown[]): Promise<string | undefined> {
  const detail = rest.find(isObject)?.detail;
  const all = typeof detail === 'string' ? `${text}\n${detail}` : text;
  ui.messages.push(all);
  return ui.button(all, rest.filter((r): r is string => typeof r === 'string'));
}

/** A picker made with createQuickPick: the test accepts or hides it, or presses the button of a row. */
export class QuickPick {
  title = '';
  placeholder = '';
  canSelectMany = false;
  matchOnDescription = false;
  keepScrollPosition = false;
  busy = false;
  items: Item[] = [];
  selectedItems: Item[] = [];
  activeItems: Item[] = [];
  shown = false;
  private readonly accepted = new EventEmitter<void>();
  private readonly hidden = new EventEmitter<void>();
  private readonly pressed = new EventEmitter<{ item: Item; button: unknown }>();
  readonly onDidAccept = this.accepted.event;
  readonly onDidHide = this.hidden.event;
  readonly onDidTriggerItemButton = this.pressed.event;
  show(): void {
    this.shown = true;
  }
  accept(...labels: string[]): void {
    this.selectedItems = this.items.filter((i) => labels.includes(i.label));
    this.accepted.fire();
  }
  /** the first button of a row, or the one with this index */
  press(label: string, index = 0): void {
    for (const item of this.items) if (item.label === label) this.pressed.fire({ item, button: (item.buttons as unknown[] | undefined)?.[index] });
  }
  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.hidden.fire();
  }
  dispose(): void {
    this.hide();
  }
}
/** the pickers shown so far */
export const quickPicks: QuickPick[] = [];
/** the commands the extension registered */
export const registered = new Map<string, (...args: never[]) => unknown>();

type Badge = { value: number; tooltip: string };
/** A webview view as VS Code hands it over: `receive` is what the page sends, `posted` what it gets. */
export function webviewView(viewType: string) {
  const received = new EventEmitter<unknown>();
  const closed = new EventEmitter<void>();
  const posted: { type: string }[] = [];
  const webview = {
    options: {},
    html: '',
    cspSource: 'vscode-resource:',
    asWebviewUri: (u: Uri) => u,
    onDidReceiveMessage: received.event,
    postMessage: async (m: { type: string }) => posted.push(m) > 0,
  };
  return { view: { viewType, visible: true, badge: undefined as Badge | undefined, webview, onDidDispose: closed.event }, receive: (m: unknown) => received.fire(m), posted };
}
/** the chat views' providers, by view id */
export const webviews = new Map<string, { resolveWebviewView(view: unknown): void }>();

interface TreeOptions {
  treeDataProvider: { getChildren(row?: unknown): unknown[]; getTreeItem(row: unknown): TreeItem & Record<string, unknown> };
  dragAndDropController: { handleDrop(target: unknown, data: unknown, token: unknown): Promise<void> };
}
/** The list views by id: what the extension gave VS Code to fill them, and the view that it got. */
export const trees = new Map<string, TreeOptions & { view: { visible: boolean; selection: unknown[]; badge?: Badge } }>();

const treeView = (id: string, options: TreeOptions) => {
  const view = { visible: false, selection: [] as unknown[], badge: undefined as Badge | undefined, onDidChangeVisibility: new EventEmitter<void>().event, dispose: () => void trees.delete(id) };
  trees.set(id, { ...options, view });
  return view;
};

export const window = {
  activeTextEditor: undefined as { document: { uri: Uri } } | undefined,
  tabGroups: { all: [], close: async () => true },
  showQuickPick: async (items: Item[], options: Options = {}) => ui.pick(items, options),
  showInputBox: async (options: Options = {}) => ui.input(options),
  showOpenDialog: async (options: Options = {}) => ui.open(options),
  showInformationMessage: message,
  showWarningMessage: message,
  showErrorMessage: message,
  showTextDocument: async (uri: Uri) => {
    ui.ran.push(['showTextDocument', uri.fsPath]);
    return { document: { uri, getText: () => ui.edited ?? readFileSync(uri.fsPath, 'utf8') } };
  },
  withProgress: async <T>(_options: unknown, task: () => Promise<T>) => task(),
  createQuickPick: () => {
    const qp = new QuickPick();
    quickPicks.push(qp);
    return qp;
  },
  createOutputChannel: () => ({ info: () => undefined, warn: (text: string) => void ui.warned.push(text), dispose: () => undefined }),
  createTreeView: treeView,
  registerWebviewViewProvider: (id: string, provider: { resolveWebviewView(view: unknown): void }) => {
    webviews.set(id, provider);
    return new Disposable(() => void webviews.delete(id));
  },
};

export const workspace = {
  workspaceFolders: undefined as { uri: Uri; name: string; index: number }[] | undefined,
  isTrusted: true,
  textDocuments: [] as { uri: Uri; isDirty: boolean; save(): Promise<boolean> }[],
  getConfiguration,
  asRelativePath: (p: string | Uri) => path.basename(typeof p === 'string' ? p : p.fsPath),
  openTextDocument: async (uri: Uri) => ({ uri }),
  registerTextDocumentContentProvider: () => new Disposable(),
  onDidChangeConfiguration: events.configuration.event,
  onDidChangeWorkspaceFolders: events.folders.event,
  onDidGrantWorkspaceTrust: events.trusted.event,
  fs: {
    stat: async (uri: Uri) => ({ type: (await stat(uri.fsPath)).isDirectory() ? FileType.Directory : FileType.File }),
    delete: async (uri: Uri, options: { useTrash?: boolean; recursive?: boolean } = {}) => {
      await rm(uri.fsPath, { recursive: options.recursive });
      ui.ran.push(['delete', uri.fsPath, options]);
    },
  },
};

export const commands = {
  registerCommand: (id: string, run: (...args: never[]) => unknown) => {
    registered.set(id, run);
    return new Disposable(() => void registered.delete(id));
  },
  executeCommand: async (id: string, ...args: unknown[]) => void ui.ran.push([id, ...args]),
};

export const languages = {
  getDiagnostics: () => [],
  onDidChangeDiagnostics: events.diagnostics.event,
};

export const env = {
  clipboard: { writeText: async (text: string) => void ui.ran.push(['copy', text]) },
  openExternal: async (uri: Uri) => ui.ran.push(['openExternal', uri.toString()]) > 0,
};
