import * as vscode from 'vscode';
import { ChatSession } from './chat/session';
import { ApiKeyStore } from './keys';
import { createGuardedFetch } from './net/guard';
import { normalizeBaseUrl } from './providers/http';
import { readSettings } from './settings';
import { ChatView } from './ui/view';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('AutomCode', { log: true });
  const keys = new ApiKeyStore(context.secrets);
  const net = createGuardedFetch(() => readSettings().allowedHosts);
  const session = new ChatSession({
    net,
    settings: readSettings,
    apiKeys: () => keys.all(),
    log: (m) => log.info(m),
  });

  const openSettings = async (): Promise<void> => {
    await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:kjabbes.automcode');
  };

  const view = new ChatView(context.extensionUri, session, {
    selectModel: () => selectModel(session, openSettings),
    openSettings,
    openLink,
  });
  session.attach(view);

  context.subscriptions.push(
    log,
    vscode.window.registerWebviewViewProvider(ChatView.viewId, view),
    vscode.commands.registerCommand('automcode.newChat', async () => {
      session.newChat();
      await vscode.commands.executeCommand(`${ChatView.viewId}.focus`);
    }),
    vscode.commands.registerCommand('automcode.selectModel', () => selectModel(session, openSettings)),
    vscode.commands.registerCommand('automcode.findServer', () => session.findServer()),
    vscode.commands.registerCommand('automcode.setApiKey', () => setApiKey(session, keys)),
    vscode.commands.registerCommand('automcode.clearApiKey', () => clearApiKey(session, keys)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('automcode.server') || e.affectsConfiguration('automcode.network')) {
        void session.findServer();
      } else if (e.affectsConfiguration('automcode.model')) {
        session.setModel(readSettings().model);
      }
      if (e.affectsConfiguration('automcode.appearance')) view.postAppearance();
    }),
  );

  void session.findServer();
}

export function deactivate(): void {
  // nothing to clean up: requests are tied to the session's AbortController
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
