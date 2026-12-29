import * as vscode from 'vscode';
import type { ChatSession } from '../chat/session';
import type { KeptFile } from '../context/attached';
import { pinLabel } from '../context/paths';
import { parseUriList } from '../shared/dropData';
import type { Attachment, Pin } from '../shared/protocol';
import { localPaths } from './drops';

/** The Focus view sits under the chat, in the Primary or the Secondary Side Bar. */
export const FOCUS_VIEW_IDS = { primarySideBar: 'automcode.focus', secondarySideBar: 'automcode.focusSecondary' } as const;

export const NOT_LOCAL = 'AutomCode can only pin files and folders on this computer.';

/** A pin, or below the pins the group of attached files: the ones in the message field, and the ones that AutomCode keeps. */
export type FocusRow = Pin | typeof HINT | typeof GROUP | Attachment | KeptFile;
/**
 * Stands there while nothing is pinned. A row, because VS Code takes drops on the rows of a tree and in the space below
 * them, but neither on the message of a view nor on its welcome content.
 */
const HINT = 'hint';
const GROUP = 'attached';

/**
 * The pins as a native list, and below them the files the user attached, which the model can look up again. Unlike the
 * chat webview, a tree view always takes drops: VS Code hands it every dragged file and folder as text/uri-list, from the
 * Explorer, editor tabs and the operating system alike. Pins dropped here may lie outside the workspace, as with
 * "Add to Chat".
 */
export class FocusTree implements vscode.TreeDataProvider<FocusRow>, vscode.TreeDragAndDropController<FocusRow>, vscode.Disposable {
  readonly dropMimeTypes = ['text/uri-list'];
  readonly dragMimeTypes: readonly string[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly views: vscode.TreeView<FocusRow>[];
  private readonly subscriptions: { dispose(): void }[];

  constructor(
    private readonly session: ChatSession,
    private readonly roots: () => readonly string[],
  ) {
    this.views = Object.values(FOCUS_VIEW_IDS).map((id) =>
      vscode.window.createTreeView(id, { treeDataProvider: this, dragAndDropController: this, canSelectMany: true }),
    );
    this.subscriptions = [session.onPins(() => this.update()), session.onFiles(() => this.update())];
    this.update();
  }

  /** What is selected in the Focus view on screen, for the Delete key. */
  get selection(): readonly FocusRow[] {
    return this.views.find((v) => v.visible)?.selection ?? [];
  }

  /** Workspace folders changed: labels are relative to them. */
  refresh(): void {
    this.changed.fire();
  }

  private update(): void {
    void vscode.commands.executeCommand('setContext', 'automcode.hasPins', this.session.pinList.length > 0);
    this.changed.fire();
  }

  getChildren(row?: FocusRow): FocusRow[] {
    const files = [...this.session.attachments, ...this.session.keptFiles];
    if (row === GROUP) return files;
    if (row) return [];
    const pins = this.session.pinList;
    return [...(pins.length > 0 ? pins : [HINT as typeof HINT]), ...(files.length > 0 ? [GROUP as typeof GROUP] : [])];
  }

  getTreeItem(row: FocusRow): vscode.TreeItem {
    if (row === HINT) return this.hintItem();
    if (row === GROUP) return groupItem();
    return 'kind' in row ? this.pinItem(row) : 'path' in row ? keptItem(row) : waitingItem(row);
  }

  /** Unpins, takes a file out of the message field, or deletes AutomCode's copy of one. */
  async remove(rows: readonly FocusRow[]): Promise<void> {
    for (const row of rows) {
      if (typeof row === 'string') continue;
      if ('kind' in row) this.session.removePin(row.path);
      else if ('path' in row) await this.session.removeKept(row.path);
      else this.session.detach(row.id);
    }
  }

  /** What the focus is without pins, and how to change that. */
  private hintItem(): vscode.TreeItem {
    const item = new vscode.TreeItem(this.roots().length > 0 ? 'Whole workspace' : 'No folder open', vscode.TreeItemCollapsibleState.None);
    item.id = HINT;
    item.iconPath = new vscode.ThemeIcon('root-folder');
    item.description = 'drop a folder or a file here';
    item.tooltip = 'A folder: AutomCode works in it. A file with text: the model gets its text with each message. Pictures, PDFs and other files go with your next message.';
    item.command = { command: 'automcode.pickFiles', title: 'Pin Files or Folders…' };
    return item;
  }

  private pinItem(pin: Pin): vscode.TreeItem {
    const uri = vscode.Uri.file(pin.path);
    const item = new vscode.TreeItem(pinLabel(pin.path, pin.kind, this.roots()), vscode.TreeItemCollapsibleState.None);
    item.id = pin.path;
    item.resourceUri = uri;
    item.iconPath = pin.kind === 'folder' ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
    item.description = pin.tokens ? `≈${pin.tokens.toLocaleString('en-US')} tokens` : undefined;
    item.tooltip = pin.path;
    item.contextValue = 'automcode.pin';
    item.command =
      pin.kind === 'folder'
        ? { command: 'revealInExplorer', title: 'Reveal in Explorer View', arguments: [uri] }
        : { command: 'vscode.open', title: 'Open', arguments: [uri, { preview: true }] };
    return item;
  }

  async handleDrop(_target: FocusRow | undefined, data: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
    const text = await data.get('text/uri-list')?.asString();
    if (!text || token.isCancellationRequested) return;
    const { paths, refused } = localPaths({ uris: parseUriList(text), paths: [] });
    if (paths.length > 0) await this.session.pinOrAttach(paths);
    if (refused > 0) void vscode.window.showInformationMessage(NOT_LOCAL);
  }

  dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    for (const v of this.views) v.dispose();
    this.changed.dispose();
  }
}

function groupItem(): vscode.TreeItem {
  const item = new vscode.TreeItem('Attached files', vscode.TreeItemCollapsibleState.Expanded);
  item.id = GROUP;
  item.tooltip = 'The model knows these files by name in every chat of this project, and opens one when it needs it. Pictures you paste belong to their chat.';
  return item;
}

function waitingItem(file: Attachment): vscode.TreeItem {
  const item = new vscode.TreeItem(file.label, vscode.TreeItemCollapsibleState.None);
  item.id = file.id;
  item.iconPath = vscode.ThemeIcon.File;
  item.description = 'goes with your next message';
  item.tooltip = `${file.label}\n${file.what}`;
  item.contextValue = 'automcode.waiting';
  return item;
}

function keptItem(file: KeptFile): vscode.TreeItem {
  const uri = vscode.Uri.file(file.path);
  const item = new vscode.TreeItem(file.name, vscode.TreeItemCollapsibleState.None);
  item.id = `${GROUP}:${file.path}`; // it can be pinned too
  item.resourceUri = uri;
  item.iconPath = vscode.ThemeIcon.File;
  item.description = [file.what, file.added.slice(0, 10)].filter(Boolean).join(' · ');
  item.tooltip = [file.path, file.about && `Attached with: ${file.about}`].filter(Boolean).join('\n');
  item.contextValue = 'automcode.attached';
  item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, { preview: true }] };
  return item;
}
