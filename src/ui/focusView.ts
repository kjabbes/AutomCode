import * as vscode from 'vscode';
import type { ChatSession } from '../chat/session';
import { pinLabel } from '../context/paths';
import { parseUriList } from '../shared/dropData';
import { localPaths } from './drops';
import type { Pin } from './protocol';

/** The Focus view sits under the chat, in the Primary or the Secondary Side Bar. */
export const FOCUS_VIEW_IDS = { primarySideBar: 'automcode.focus', secondarySideBar: 'automcode.focusSecondary' } as const;

export const NOT_LOCAL = 'AutomCode can only pin files and folders on this computer.';

/**
 * Shown while nothing is pinned. A message rather than viewsWelcome: VS Code hides the tree behind
 * welcome content, and welcome content takes no drops.
 */
const EMPTY = 'Drop a folder here to keep AutomCode in it, or a file to give the model its text: from the Explorer, an editor tab or your file manager. Without pins, the focus is the whole workspace.';

/**
 * The pins as a native list. Unlike the chat webview, a tree view always takes drops: VS Code hands it
 * every dragged file and folder as text/uri-list, from the Explorer, editor tabs and the operating
 * system alike. Pins dropped here may lie outside the workspace, as with "Add to Chat".
 */
export class FocusTree implements vscode.TreeDataProvider<Pin>, vscode.TreeDragAndDropController<Pin>, vscode.Disposable {
  readonly dropMimeTypes = ['text/uri-list'];
  readonly dragMimeTypes: readonly string[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly views: vscode.TreeView<Pin>[];
  private readonly subscription: { dispose(): void };

  constructor(
    private readonly session: ChatSession,
    private readonly roots: () => readonly string[],
  ) {
    this.views = Object.values(FOCUS_VIEW_IDS).map((id) =>
      vscode.window.createTreeView(id, { treeDataProvider: this, dragAndDropController: this, canSelectMany: true }),
    );
    this.subscription = session.onPins((pins) => this.update(pins));
    this.update(session.pinList);
  }

  /** The pins selected in the Focus view on screen, for the Delete key. */
  get selection(): readonly Pin[] {
    return this.views.find((v) => v.visible)?.selection ?? [];
  }

  /** Workspace folders changed: labels are relative to them. */
  refresh(): void {
    this.changed.fire();
  }

  private update(pins: readonly Pin[]): void {
    for (const v of this.views) v.message = pins.length === 0 ? EMPTY : undefined;
    void vscode.commands.executeCommand('setContext', 'automcode.hasPins', pins.length > 0);
    this.changed.fire();
  }

  getChildren(element?: Pin): Pin[] {
    return element ? [] : this.session.pinList;
  }

  getTreeItem(pin: Pin): vscode.TreeItem {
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

  async handleDrop(_target: Pin | undefined, data: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
    const text = await data.get('text/uri-list')?.asString();
    if (!text || token.isCancellationRequested) return;
    const { paths, refused } = localPaths({ uris: parseUriList(text), paths: [] });
    if (paths.length > 0) await this.session.addPins(paths);
    if (refused > 0) void vscode.window.showInformationMessage(NOT_LOCAL);
  }

  dispose(): void {
    this.subscription.dispose();
    for (const v of this.views) v.dispose();
    this.changed.dispose();
  }
}
