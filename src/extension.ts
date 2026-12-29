import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { ChatSession } from './chat/session';
import { folderLabel, samePath } from './context/paths';
import { walk } from './context/tree';
import { pruneChatFolders } from './diag/folder';
import { pruneCheckpoints } from './edits/checkpoints';
import { cacheFolder, homeFolder, problemsFile, scriptsFolder, skillsFolder } from './home';
import { ApiKeyStore } from './keys';
import { createGuardedFetch } from './net/guard';
import { ProblemLog } from './problems';
import { allowedHostsFor } from './providers/servers';
import { ChatLocation, readCacheDays, readLocation, readSettings, readWorkspace } from './settings';
import type { DroppedItems } from './shared/dropData';
import type { HostHooks } from './tools/execute';
import { manageBrains } from './ui/brains';
import { DiffDocs } from './ui/diffDocs';
import { byWorkspace, localPaths } from './ui/drops';
import { type FocusRow, FocusTree, NOT_LOCAL } from './ui/focusView';
import { showHistory } from './ui/history';
import { reportProblem } from './ui/report';
import { addServer, assignModels, clearApiKey, editTemplates, manageLlms, selectModel, ServerCommandDeps, setApiKey } from './ui/serverCommands';
import { canReach, showFile, useAllowedServers } from './ui/share';
import { ChatView } from './ui/view';

/** The session of the window and its problem log, so deactivate can write what is left. */
let active: { session: ChatSession; problems: ProblemLog } | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('AutomCode', { log: true });
  const keys = new ApiKeyStore(context.secrets);
  // configured servers count as allowed: they are machine-scoped user settings, like the allowlist
  const net = createGuardedFetch(() => allowedHostsFor(readSettings()));
  const home = homeFolder();
  const { version, bugs } = context.extension.packageJSON as { version: string; bugs: { url: string } };
  const source = context.extensionMode === vscode.ExtensionMode.Production ? '' : ' from source';
  const about = `AutomCode ${version}${source} · VS Code ${vscode.version} · ${process.platform} ${os.release()} ${process.arch}`;
  const problems = new ProblemLog(problemsFile(home), about, path.basename(context.extensionUri.fsPath), (m) => log.warn(m));
  useAllowedServers();
  const openBrains = (): Promise<void> =>
    manageBrains((text, e) => {
      log.warn(text);
      problems.add('command', e);
    });
  const session = new ChatSession({
    net,
    settings: readSettings,
    apiKeys: () => keys.all(),
    log: (m) => log.info(m),
    about,
    problem: (where, e) => problems.add(where, e),
    workspace: readWorkspace,
    home,
    defaultSkills: vscode.Uri.joinPath(context.extensionUri, 'examples', 'skills').fsPath,
    documentThread: vscode.Uri.joinPath(context.extensionUri, 'dist', 'documents.js').fsPath,
    hooks: {
      ...editorHooks(),
      openRecord: (file, kind) => openRecord(file, kind),
      manageBrains: openBrains,
      convertPicture: (data, limits) => view.convert(data, limits),
      trash: async (file) => vscode.workspace.fs.delete(vscode.Uri.file(file), { recursive: true, useTrash: true }),
    },
  });
  active = { session, problems };
  const diffs = new DiffDocs();

  const openSettings = async (): Promise<void> => {
    // the ID comes from the manifest: publisher.name
    await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`);
  };
  const servers: ServerCommandDeps = { session, keys, openSettings };
  /** Shows the chat where automcode.location puts it. Right after a move, VS Code may not show that view yet. */
  const focusView = async (): Promise<void> => {
    const id = ChatView.viewIds[readLocation()];
    for (let attempt = 0; attempt < 6; attempt++) {
      await Promise.resolve(vscode.commands.executeCommand(`${id}.focus`)).catch(() => undefined);
      if (view.isShown(id)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  const moveChat = async (to: ChatLocation): Promise<void> => {
    if (readLocation() !== to) {
      const c = vscode.workspace.getConfiguration('automcode');
      // a workspace value wins over the user setting, so change the one that counts
      const target = c.inspect('location')?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await c.update('location', to, target);
    }
    await focusView();
  };

  /** Dropped on the chat: the webview read the drop, so only paths inside the workspace count (see drops.ts). */
  const dropOnChat = async (items: DroppedItems): Promise<void> => {
    const { paths, refused } = localPaths(items);
    if (paths.length === 0) {
      if (refused > 0) void vscode.window.showInformationMessage(NOT_LOCAL);
      return;
    }
    const roots = readWorkspace().roots;
    const { inside, outside } = roots.length > 0 ? await byWorkspace(paths, roots) : { inside: [], outside: paths };
    if (inside.length > 0) await session.pinOrAttach(inside);
    if (outside.length > 0) {
      const one = outside.length === 1;
      const them = one ? 'it' : 'them';
      const what = one ? path.basename(outside[0]) : `${outside.length} items`;
      const why = roots.length > 0 ? `${what} ${one ? 'is' : 'are'} outside the workspace, so the chat didn't pin ${them}.` : `No folder is open, so the chat didn't pin ${what}.`;
      void vscode.window.showInformationMessage(`${why} To pin ${them} anyway, drop ${them} on the Focus view or use Add to Chat.`);
    }
  };

  const openDiff = async (id: string): Promise<void> => {
    const change = session.diffFor(id);
    if (!change) return;
    const item = session.items.find((i) => i.id === id);
    const pending = item?.kind === 'tool' && item.state === 'waiting';
    await diffs.open(id, vscode.workspace.asRelativePath(change.file), change.before, change.after, pending);
  };

  /** Only files the chat shows open from the webview: tool rows, pins, and what was attached. */
  const openFile = async (file: string): Promise<void> => {
    const shown = session.items.flatMap((i) => (i.kind === 'tool' ? [i.path] : i.kind === 'user' ? (i.files ?? []).map((f) => f.path) : []));
    if ([...shown, ...session.pinList.map((p) => p.path)].some((p) => p !== undefined && samePath(p, file))) await showFile(file);
  };

  /** Files for the next message. */
  const attach = async (paths: readonly string[]): Promise<void> => {
    const files: string[] = [];
    for (const p of paths) if (await canReach(p)) files.push(p);
    if (files.length === 0) return;
    await focusView(); // the files show there, and only a page in view makes the small pictures
    await session.attachFiles(files);
  };
  const pickAttachments = async (): Promise<void> => {
    const picked = await vscode.window.showOpenDialog({ title: 'AutomCode: Attach Files', openLabel: 'Attach', canSelectMany: true });
    await attach((picked ?? []).map((uri) => uri.fsPath));
  };

  /** The SKILL.md of a mode or a skill. The name comes from the chat page: only one that is there opens. */
  const openInstructions = async (name: string): Promise<void> => {
    const file = await session.instructionsOf(name);
    const gone = `/${name} isn't there any more. Type /skills to see what is.`;
    if (file) await showFile(file, gone);
    else void vscode.window.showWarningMessage(gone);
  };

  /** The command shows the folder around a path, so it gets one that is in the skills folder: a new skill goes next to it. */
  const openSkillsFolder = async (): Promise<void> => {
    await session.listSkills(); // creates the folder again if it was deleted
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(skillsFolder(home), 'ask')));
  };

  /** A transcript opens as a preview; a new handoff stays open for editing and offers to start a chat with it. */
  async function openRecord(file: string, kind: 'transcript' | 'handoff'): Promise<void> {
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: kind === 'transcript' });
    if (kind !== 'handoff') return;
    const pick = await vscode.window.showInformationMessage(`AutomCode wrote ${path.basename(file)}. Start a new chat with it as context?`, 'Use as Context');
    if (pick === 'Use as Context') await useAsContext(vscode.Uri.file(file));
  }

  const chatHistory = async (): Promise<void> => {
    if (await showHistory(session)) await focusView();
  };

  const openTranscript = async (): Promise<void> => {
    const file = await session.transcriptFile();
    if (file) await openRecord(file, 'transcript');
    else void vscode.window.showInformationMessage('There is no transcript yet. AutomCode starts one with the first message of a chat.');
  };

  const createHandoff = async (): Promise<void> => {
    await focusView(); // the chat shows the work, and its Stop button cancels it
    const result = await session.createHandoff();
    if (result.file) await openRecord(result.file, 'handoff');
    else if (result.problem) void vscode.window.showInformationMessage(result.problem);
  };

  /** "Use as Context" on a transcript or handoff: a new chat with the file pinned. */
  async function useAsContext(uri?: vscode.Uri): Promise<void> {
    const target = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!target || target.scheme !== 'file') return;
    if (session.busy) {
      void vscode.window.showInformationMessage('Wait until the reply is finished, or stop it, then try again.');
      return;
    }
    // the chat reads the file from disk, so edits to the handoff count
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString());
    if (doc?.isDirty) await doc.save();
    session.newChat();
    await session.useAsContext(target.fsPath);
    await focusView();
  }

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
    selectModel: (mode) => selectModel(servers, mode),
    addServer: () => addServer(servers),
    setApiKey: () => setApiKey(servers),
    openSettings,
    editTemplates: () => editTemplates(servers),
    openLink,
    openDiff,
    openFile,
    pickFiles: () => pickFiles(session),
    showFocus: () => showFocus(session),
    drop: dropOnChat,
    pickAttachments,
    decided: (id) => void diffs.close(id),
    showHistory: chatHistory,
    openTranscript,
    createHandoff,
    openInstructions,
    openSkillsFolder,
    problem: (where, e) => problems.add(where, e),
  });
  const focusTree = new FocusTree(session, () => readWorkspace().roots);
  // The AutomCode icon in the Activity Bar opens this empty view while the chat is on the right. Its
  // welcome content says where the chat is; showing the view opens the chat there, so one click is enough.
  // VS Code reports the view's visibility right after the tree registers, so this works too when the
  // click is what activated the extension.
  const launcher = vscode.window.createTreeView<vscode.TreeItem>(ChatView.launcherId, {
    treeDataProvider: { getChildren: () => [], getTreeItem: (item) => item },
  });
  session.attach((event) => {
    view.post(event);
    if (event.type === 'itemDelta') return;
    // the icon shows that a card waits, also while another view covers the chat
    launcher.badge = view.badge = session.atCard ? { value: 1, tooltip: 'Waiting for you' } : undefined;
  });
  const openFromLauncher = (): void => {
    if (launcher.visible && readLocation() === 'secondarySideBar') void focusView();
  };

  /** VS Code tells the user when a command fails; the problem log gets the error too. */
  const registerCommand = (id: string, run: (...args: never[]) => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(id, async (...args: never[]) => {
      try {
        return await run(...args);
      } catch (e) {
        problems.add('command', e);
        throw e;
      }
    });

  /** What a command of the Focus view is for. Inline button or context menu: the row, or the selection it belongs to; Delete key: the selection. */
  const rowsFor = (row?: FocusRow, selected?: readonly FocusRow[]): readonly FocusRow[] => {
    const id = (r: FocusRow): unknown => focusTree.getTreeItem(r).id;
    return row ? (selected?.some((s) => id(s) === id(row)) ? selected : [row]) : focusTree.selection;
  };
  const removeRows = (row?: FocusRow, selected?: readonly FocusRow[]): Promise<void> => focusTree.remove(rowsFor(row, selected));

  // what fails in work that nobody waits for: a promise, or the callback of a timer or a process
  const inBackground = (e: unknown): void => problems.add('background', e);
  process.on('unhandledRejection', inBackground);
  process.on('uncaughtExceptionMonitor', inBackground);

  context.subscriptions.push(
    { dispose: () => process.off('unhandledRejection', inBackground).off('uncaughtExceptionMonitor', inBackground) },
    log,
    diffs.register(),
    focusTree,
    launcher,
    launcher.onDidChangeVisibility(openFromLauncher),
    vscode.window.registerWebviewViewProvider(ChatView.viewIds.primarySideBar, view),
    vscode.window.registerWebviewViewProvider(ChatView.viewIds.secondarySideBar, view),
    registerCommand('automcode.openChat', focusView),
    registerCommand('automcode.moveToSecondarySideBar', () => moveChat('secondarySideBar')),
    registerCommand('automcode.moveToPrimarySideBar', () => moveChat('primarySideBar')),
    registerCommand('automcode.newChat', async () => {
      session.newChat();
      await focusView();
    }),
    registerCommand('automcode.chatHistory', chatHistory),
    registerCommand('automcode.pickFiles', () => pickFiles(session)),
    registerCommand('automcode.attachFiles', pickAttachments),
    registerCommand('automcode.attachAgain', (row?: FocusRow, selected?: readonly FocusRow[]) => attach(rowsFor(row, selected).flatMap((r) => (typeof r === 'object' && 'added' in r ? [r.path] : [])))),
    registerCommand('automcode.removeAttached', removeRows),
    registerCommand('automcode.unpin', removeRows),
    registerCommand('automcode.clearPins', () => session.clearPins()),
    registerCommand('automcode.selectModel', () => selectModel(servers)),
    registerCommand('automcode.assignModels', () => assignModels(servers)),
    registerCommand('automcode.manageLlms', () => manageLlms(servers)),
    registerCommand('automcode.editTemplates', () => editTemplates(servers)),
    registerCommand('automcode.brains', openBrains),
    registerCommand('automcode.findServer', () => session.findServer()),
    registerCommand('automcode.addServer', () => addServer(servers)),
    registerCommand('automcode.setApiKey', () => setApiKey(servers)),
    registerCommand('automcode.clearApiKey', () => clearApiKey(servers)),
    registerCommand('automcode.addToChat', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
      const picked = uris?.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : [];
      const files = picked.filter((u) => u.scheme === 'file').map((u) => u.fsPath);
      if (files.length === 0) {
        void vscode.window.showInformationMessage(NOT_LOCAL);
        return;
      }
      await focusView(); // first: only a page in view makes the small pictures
      await session.pinOrAttach(files);
    }),
    registerCommand('automcode.undo', () => session.undoLast()),
    registerCommand('automcode.applyEdit', decideFromEditor('apply')),
    registerCommand('automcode.rejectEdit', decideFromEditor('reject')),
    registerCommand('automcode.openTranscript', openTranscript),
    registerCommand('automcode.createHandoff', createHandoff),
    registerCommand('automcode.compact', async () => {
      await focusView();
      await session.compact();
    }),
    registerCommand('automcode.useAsContext', (uri?: vscode.Uri) => useAsContext(uri)),
    registerCommand('automcode.reportProblem', () => reportProblem(problems, bugs.url, session)),
    // the last transcript lives where the pins point
    session.onPins(() => void session.refreshRecords()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (['automcode.servers', 'automcode.server', 'automcode.network'].some((k) => e.affectsConfiguration(k))) {
        void session.findServer();
      } else if (['automcode.model', 'automcode.models', 'automcode.hiddenModels'].some((k) => e.affectsConfiguration(k))) {
        void session.reroute();
      }
      if (['automcode.appearance', 'automcode.suggestNextStep'].some((k) => e.affectsConfiguration(k))) view.postAppearance();
      if (e.affectsConfiguration('automcode.transcripts')) void session.refreshRecords();
      if (e.affectsConfiguration('automcode.brains')) session.refreshToolsNotes(); // with a brain, Ask and Plan have tools without a folder
      if (e.affectsConfiguration('security.allowedUNCHosts')) useAllowedServers();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void session.refreshKept();
      session.refreshToolsNotes();
      focusTree.refresh();
      void session.refreshRecords();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      session.refreshToolsNotes();
      void session.estimatePins();
      void session.refreshRecords();
    }),
  );

  const notCleaned = (what: string) => (e: unknown): void => {
    log.warn(`Couldn't clean up old ${what}: ${String(e)}`);
    problems.add('cleanup', e);
  };
  // until 0.11.0, the problem log was one folder further up. A window that still runs that version can write it again
  problems.takeIn(path.join(cacheFolder(home), 'problems.log'));
  const days = readCacheDays();
  if (days) {
    const oldest = Date.now() - days * 24 * 3600 * 1000;
    problems.prune(oldest);
    void session.diagnostics.prune(oldest).catch(notCleaned('diagnostics'));
    // before 0.7.0, checkpoints were in VS Code's storage and the scripts in the temp folder: what is left there goes too
    for (const cache of [cacheFolder(home), context.globalStorageUri.fsPath]) {
      void pruneCheckpoints(cache, oldest).catch(notCleaned('checkpoints'));
    }
    for (const scripts of [scriptsFolder(home), path.join(os.tmpdir(), 'automcode')]) {
      void pruneChatFolders(scripts, oldest).catch(notCleaned('scripts of Diag'));
    }
  } else {
    log.warn('Nothing old is deleted: "automcode.cache.keep" has to be a number and D, W or M, such as 10D, 2W or 3M.');
  }
  void session.listSkills(); // the skills folder and its default files are there from the start
  void session.findServer();
  void session.refreshRecords();
  void session.refreshKept();
}

/** Writes the last steps of the chat; VS Code waits for it while the window closes. */
export async function deactivate(): Promise<void> {
  await active?.session.flushRecords();
  await active?.problems.flush();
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

/** The most files and folders the picker lists per workspace folder. */
const MAX_LISTED = 5000;

/** Pick files and folders of the workspace to pin. */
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
  // Esc also ends the search for files, and Enter counts once the list is there
  const closed = new AbortController();
  const picked = new Promise<readonly PathItem[]>((resolve) => {
    qp.onDidAccept(() => {
      if (!qp.busy) resolve(qp.selectedItems.length > 0 ? qp.selectedItems : qp.activeItems);
    });
    qp.onDidHide(() => {
      closed.abort();
      resolve([]);
    });
  });
  qp.show();
  const pinned = session.pinList;
  const items: PathItem[] = [];
  for (const root of ws.roots) {
    const prefix = ws.roots.length > 1 ? folderLabel(root) : '';
    if (prefix) items.push({ label: prefix, description: 'workspace folder', file: root, iconPath: vscode.ThemeIcon.Folder });
    const result = await walk(root, { maxDepth: 12, maxEntries: MAX_LISTED, excludes: ws.excludes, signal: closed.signal }).catch(() => undefined);
    if (closed.signal.aborted) break;
    if (result && result.more > 0) {
      qp.placeholder = `Only the first ${MAX_LISTED.toLocaleString('en-US')} files and folders are listed. For others, use Add to Chat in the Explorer.`;
    }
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
  if (!closed.signal.aborted) {
    qp.items = items;
    qp.busy = false;
  }
  const chosen = await picked;
  qp.dispose();
  if (chosen.length > 0) await session.pinOrAttach(chosen.map((i) => i.file));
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
    : roots.map((r) => ({ label: folderLabel(r), description: 'workspace folder', iconPath: vscode.ThemeIcon.Folder }));
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(add) Pin files or folders…', action: 'pick' });
  if (pins.length) items.push({ label: '$(clear-all) Unpin all', action: 'clear' });
  const pick = await vscode.window.showQuickPick(items, {
    title: `AutomCode: Focus (${pins.some((p) => p.kind === 'folder') ? 'pinned' : pins.length ? 'the whole project, with pinned files' : 'the whole workspace, nothing pinned'})`,
    placeHolder: 'AutomCode reads and changes files here without asking you for access',
  });
  if (!pick) return;
  if (pick.action === 'pick') return pickFiles(session);
  if (pick.action === 'clear') return session.clearPins();
  if (pick.file) await showFile(pick.file);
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
