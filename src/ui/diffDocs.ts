import * as vscode from 'vscode';

export const ORIGINAL_SCHEME = 'automcode-orig';
/** right side of a change that waits for Apply or Reject; the editor title shows both buttons */
export const PROPOSED_SCHEME = 'automcode-proposed';
/** right side of a change that was already applied */
export const APPLIED_SCHEME = 'automcode-applied';

const SCHEMES = [ORIGINAL_SCHEME, PROPOSED_SCHEME, APPLIED_SCHEME];

/**
 * Both sides of the diff editor are read-only virtual documents, so saving can't accept a change
 * by accident. Apply and Reject live on the card in the chat and in the editor title bar.
 */
export class DiffDocs implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  register(): vscode.Disposable {
    return vscode.Disposable.from(...SCHEMES.map((s) => vscode.workspace.registerTextDocumentContentProvider(s, this)), this.changed);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) ?? '';
  }

  async open(id: string, rel: string, before: string, after: string, pending: boolean): Promise<void> {
    const docPath = `/${rel.replace(/\\/g, '/').replace(/^\/+/, '')}`;
    const left = vscode.Uri.from({ scheme: ORIGINAL_SCHEME, path: docPath, query: `id=${id}` });
    const right = vscode.Uri.from({ scheme: pending ? PROPOSED_SCHEME : APPLIED_SCHEME, path: docPath, query: `id=${id}` });
    this.docs.set(left.toString(), before);
    this.docs.set(right.toString(), after);
    this.changed.fire(left);
    this.changed.fire(right);
    const title = `${rel} ↔ ${pending ? 'proposed change' : 'applied change'}`;
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }

  /** The tool item id of one of our diff documents. */
  static idOf(uri: vscode.Uri | undefined): string | undefined {
    if (!uri || !SCHEMES.includes(uri.scheme)) return undefined;
    return new URLSearchParams(uri.query).get('id') ?? undefined;
  }

  /** Closes the diff editors that show the change with this id and forgets their text. */
  async close(id: string): Promise<void> {
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputTextDiff && DiffDocs.idOf(t.input.modified) === id);
    for (const key of [...this.docs.keys()]) {
      if (DiffDocs.idOf(vscode.Uri.parse(key)) === id) this.docs.delete(key);
    }
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs, true);
  }
}
