import path from 'node:path';
import * as vscode from 'vscode';
import { ChatSession } from './chat/session';
import { isInside } from './context/paths';
import { walk } from './context/tree';
import { pruneCheckpoints } from './edits/checkpoints';
import { ApiKeyStore } from './keys';
import { createGuardedFetch } from './net/guard';
import { normalizeBaseUrl } from './providers/http';
import { readSettings, readWorkspace } from './settings';
import type { HostHooks } from './tools/execute';
import { DiffDocs } from './ui/diffDocs';
import { ChatView } from './ui/view';

const samePath = (a: string, b: string): boolean => isInside(a, b) && isInside(b, a);

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('AutomCode', { log: true });
  const keys = new ApiKeyStore(context.secrets);
  const net = createGuardedFetch(() => readSettings().allowedHosts);
  const storageDir = context.globalStorageUri.fsPath;
  const session = new ChatSession({
    net,
    settings: readSettings,
    apiKeys: () => keys.all(),
    log: (m) => log.info(m),
    workspace: readWorkspace,
    storageDir,
    hooks: editorHooks(),
  });
  const diffs = new DiffDocs();

  const openSettings = async (): Promise<void> => {
    await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:kjabbes.automcode');
  };
  const focusView = async (): Promise<void> => {
    await vscode.commands.executeCommand(`${ChatView.viewId}.focus`);
  };

  const openDiff = async (id: string): Promise<void> => {
    const change = session.diffFor(id);
    if (!change) return;
    const item = session.items.find((i) => i.id === id);
    const pending = item?.kind === 'tool' && item.state === 'waiting';
    await diffs.open(id, vscode.workspace.asRelativePath(change.file, false), change.before, change.after, pending);
  };

  /** Only files the chat showed (tool rows and pins) open from the webview. */
  const openFile = async (file: string): Promise<void> => {
    const known = session.items.some((i) => i.kind === 'tool' && i.path !== undefined && samePath(i.path, file)) || session.pinList.some((p) => samePath(p.path, file));
    if (!known) return;
    const uri = vscode.Uri.file(file);
    try {
      const st = await vscode.workspace.fs.stat(uri);
      if (st.type & vscode.FileType.Directory) await vscode.commands.executeCommand('revealInExplorer', uri);
      else await vscode.window.showTextDocument(uri, { preview: true });
    } catch {
      void vscode.window.showWarningMessage(`${vscode.workspace.asRelativePath(file, false)} doesn't exist any more.`);
    }
  };

  /** Apply or Reject from the diff editor's title bar. */
  const decideFromEditor = (choice: 'apply' | 'reject') => (uri?: vscode.Uri): void => {
    const id = DiffDocs.idOf(uri ?? vscode.window.activeTextEditor?.document.uri);
    if (!id) return;
    if (session.decide(id, choice)) void diffs.close(id);
    else {
      void vscode.window.showInformationMessage('This change is no longer waiting for a decision.');
      void diffs.close(id);
    }
  };

  const view = new ChatView(context.extensionUri, session, {
    selectModel: () => selectModel(session, openSettings),
    openSettings,
    openLink,
    openDiff,
    openFile,
    pickFiles: () => pickFiles(session),
    showFocus: () => showFocus(session),
    decided: (id) => void diffs.close(id),
  });
  session.attach(view);

  context.subscriptions.push(
    log,
    diffs.register(),
    vscode.window.registerWebviewViewProvider(ChatView.viewId, view),
    vscode.commands.registerCommand('automcode.newChat', async () => {
      session.newChat();
      await focusView();
    }),
    vscode.commands.registerCommand('automcode.selectModel', () => selectModel(session, openSettings)),
    vscode.commands.registerCommand('automcode.findServer', () => session.findServer()),
    vscode.commands.registerCommand('automcode.setApiKey', () => setApiKey(session, keys)),
    vscode.commands.registerCommand('automcode.clearApiKey', () => clearApiKey(session, keys)),
    vscode.commands.registerCommand('automcode.addToChat', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
      const picked = uris?.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : [];
      const files = picked.filter((u) => u.scheme === 'file').map((u) => u.fsPath);
      if (files.length === 0) {
        void vscode.window.showInformationMessage('AutomCode can only pin files and folders on this computer.');
        return;
      }
      await session.addPins(files);
      await focusView();
    }),
    vscode.commands.registerCommand('automcode.undo', () => session.undoLast()),
    vscode.commands.registerCommand('automcode.applyEdit', decideFromEditor('apply')),
    vscode.commands.registerCommand('automcode.rejectEdit', decideFromEditor('reject')),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('automcode.server') || e.affectsConfiguration('automcode.network')) {
        void session.findServer();
      } else if (e.affectsConfiguration('automcode.model')) {
        void session.setModel(readSettings().model);
      }
      if (e.affectsConfiguration('automcode.agent.textToolFallback')) session.refreshToolsNote();
      if (e.affectsConfiguration('automcode.appearance')) view.postAppearance();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => session.refreshToolsNote()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => session.refreshToolsNote()),
  );

  void pruneCheckpoints(storageDir).catch((e: unknown) => log.warn(`Couldn't clean up old checkpoints: ${String(e)}`));
  void session.findServer();
}

export function deactivate(): void {
  // nothing to clean up: requests and commands are tied to the session's AbortController
}

function openDocument(file: string): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, file));
}

/** Resolves once the file's diagnostics have been quiet for 300 ms, or after `maxMs`. */
function diagnosticsSettled(uri: vscode.Uri, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      sub.dispose();
      clearTimeout(cap);
      clearTimeout(quiet);
      resolve();
    };
    const cap = setTimeout(done, maxMs);
    const sub = vscode.languages.onDidChangeDiagnostics((e) => {
      if (!e.uris.some((u) => u.toString() === uri.toString())) return;
      clearTimeout(quiet);
      quiet = setTimeout(done, 300);
    });
  });
}

/** What only the editor knows: unsaved changes, diagnostics and modal questions. */
function editorHooks(): HostHooks {
  return {
    isDirty: (file) => openDocument(file)?.isDirty === true,
    save: async (file) => (await openDocument(file)?.save()) === true,
    errors: async (file, settle) => {
      const uri = vscode.Uri.file(file);
      if (settle) {
        const settled = diagnosticsSettled(uri, 1500);
        // a language server only checks files that are open as documents
        await Promise.resolve(vscode.workspace.openTextDocument(uri)).catch(() => undefined);
        await settled;
      }
      return vscode.languages
        .getDiagnostics(uri)
        .filter((d) => d.severity === vscode.DiagnosticSeverity.Error)
        .map((d) => `line ${d.range.start.line + 1}: ${d.message.split('\n')[0]}`);
    },
    confirm: async (message, action) => (await vscode.window.showWarningMessage(message, { modal: true }, action)) === action,
  };
}

type PathItem = vscode.QuickPickItem & { file: string };

/** The @ button: pick files and folders of the workspace to pin. */
async function pickFiles(session: ChatSession): Promise<void> {
  const ws = readWorkspace();
  if (ws.roots.length === 0) {
    void vscode.window.showInformationMessage('Open a folder first, then pin files or folders from it.');
    return;
  }
  const qp = vscode.window.createQuickPick<PathItem>();
  qp.title = 'AutomCode: Pin to Chat';
  qp.placeholder = 'Type to filter, pick files or folders, then press Enter';
  qp.canSelectMany = true;
  qp.matchOnDescription = true;
  qp.busy = true;
  qp.show();
  const pinned = session.pinList;
  const items: PathItem[] = [];
  for (const root of ws.roots) {
    const prefix = ws.roots.length > 1 ? `${path.basename(root)}/` : '';
    if (ws.roots.length > 1) items.push({ label: `${path.basename(root)}/`, description: 'workspace folder', file: root, iconPath: vscode.ThemeIcon.Folder });
    const result = await walk(root, { maxDepth: 12, maxEntries: 5000, excludes: ws.excludes }).catch(() => undefined);
    for (const e of result?.entries ?? []) {
      const file = path.join(root, ...e.rel.split('/'));
      items.push({
        label: `${prefix}${e.rel}${e.dir ? '/' : ''}`,
        description: pinned.some((p) => samePath(p.path, file)) ? 'pinned' : undefined,
        file,
        iconPath: e.dir ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File,
      });
    }
  }
  qp.items = items;
  qp.busy = false;
  const chosen = await new Promise<readonly PathItem[]>((resolve) => {
    qp.onDidAccept(() => resolve(qp.selectedItems.length > 0 ? qp.selectedItems : qp.activeItems));
    qp.onDidHide(() => resolve([]));
  });
  qp.dispose();
  if (chosen.length > 0) await session.addPins(chosen.map((i) => i.file));
}

type FocusItem = vscode.QuickPickItem & { file?: string; action?: 'pick' | 'clear' };

/** The focus badge: what AutomCode may work in without asking. */
async function showFocus(session: ChatSession): Promise<void> {
  const pins = session.pinList;
  const roots = readWorkspace().roots;
  const items: FocusItem[] = pins.length
    ? pins.map((p) => ({
        label: vscode.workspace.asRelativePath(p.path, roots.length > 1) + (p.kind === 'folder' ? '/' : ''),
        description: p.tokens ? `≈${p.tokens.toLocaleString('en-US')} tokens` : undefined,
        iconPath: p.kind === 'folder' ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File,
        file: p.path,
      }))
    : roots.map((r) => ({ label: `${path.basename(r)}/`, description: 'workspace folder', iconPath: vscode.ThemeIcon.Folder }));
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(add) Pin files or folders…', action: 'pick' });
  if (pins.length) items.push({ label: '$(clear-all) Unpin all', action: 'clear' });
  const pick = await vscode.window.showQuickPick(items, {
    title: pins.length ? 'AutomCode: Focus (pinned)' : 'AutomCode: Focus (the whole workspace, nothing pinned)',
    placeHolder: 'AutomCode reads and changes files here without asking you for access',
  });
  if (!pick) return;
  if (pick.action === 'pick') return pickFiles(session);
  if (pick.action === 'clear') return session.clearPins();
  if (pick.file) {
    const uri = vscode.Uri.file(pick.file);
    const st = await vscode.workspace.fs.stat(uri).then(undefined, () => undefined);
    if (st && st.type & vscode.FileType.Directory) await vscode.commands.executeCommand('revealInExplorer', uri);
    else if (st) await vscode.window.showTextDocument(uri, { preview: true });
  }
}

type ModelItem = vscode.QuickPickItem & { modelId?: string; cloud?: boolean; action?: 'find' | 'settings' };

async function selectModel(session: ChatSession, openSettings: () => Promise<void>): Promise<void> {
  const status = session.status;
  const items: ModelItem[] = session.models.map((m) => ({
    label: m.remote ? `$(cloud) ${m.id}` : m.id,
    description: m.id === session.currentModel ? 'in use' : m.detail,
    detail: m.remote ? "Runs in the cloud, so AutomCode won't use it." : undefined,
    modelId: m.id,
    cloud: m.remote,
  }));
  if (items.length > 0) items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  items.push(
    { label: '$(refresh) Find LLM server again', action: 'find' },
    { label: '$(gear) Open AutomCode settings', action: 'settings' },
  );
  const pick = await vscode.window.showQuickPick(items, {
    title: 'AutomCode: Select Model',
    placeHolder: status.host ? `Models on ${status.host}` : 'No LLM server connected',
  });
  if (!pick) return;
  if (pick.action === 'find') return session.findServer();
  if (pick.action === 'settings') return openSettings();
  if (pick.cloud) {
    void vscode.window.showWarningMessage(`${pick.modelId} runs in the cloud. AutomCode only uses models that run on your server.`);
    return;
  }
  if (pick.modelId) {
    await vscode.workspace.getConfiguration('automcode').update('model', pick.modelId, vscode.ConfigurationTarget.Global);
  }
}

async function setApiKey(session: ChatSession, keys: ApiKeyStore): Promise<void> {
  const configured = readSettings().serverUrl;
  const base = session.endpoint?.baseUrl ?? (configured ? normalizeBaseUrl(configured) : undefined);
  if (!base) {
    void vscode.window.showErrorMessage('Set automcode.server.url first, or connect to a server, then set its key.');
    return;
  }
  const key = await vscode.window.showInputBox({
    title: `AutomCode: API key for ${base}`,
    prompt: "Kept in VS Code's secret storage and sent only to this server.",
    password: true,
    ignoreFocusOut: true,
  });
  if (!key?.trim()) return;
  await keys.set(base, key.trim());
  await session.findServer();
}

async function clearApiKey(session: ChatSession, keys: ApiKeyStore): Promise<void> {
  const stored = Object.keys(await keys.all());
  if (stored.length === 0) {
    void vscode.window.showInformationMessage('No API keys are stored.');
    return;
  }
  const base = await vscode.window.showQuickPick(stored, { title: 'AutomCode: Clear API Key' });
  if (!base) return;
  await keys.delete(base);
  await session.findServer();
}

async function openLink(url: string): Promise<void> {
  let uri: vscode.Uri;
  try {
    uri = vscode.Uri.parse(url, true);
  } catch {
    return;
  }
  if (!['http', 'https', 'mailto'].includes(uri.scheme)) {
    void vscode.window.showWarningMessage(`AutomCode doesn't open ${uri.scheme}: links.`);
    return;
  }
  const choice = await vscode.window.showInformationMessage(`Open ${url} in your browser?`, { modal: true }, 'Open');
  if (choice === 'Open') await vscode.env.openExternal(uri);
}
