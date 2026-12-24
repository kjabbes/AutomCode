import * as vscode from 'vscode';
import type { ChatSession } from '../chat/session';

export const INSTRUCTIONS_SCHEME = 'automcode-instructions';

/**
 * The instructions behind the names in /skills. The user's own SKILL.md opens as the file it is. A mode's
 * text and a built-in skill open as read-only documents: the first is generated, and an update replaces
 * the second. The document holds nothing itself, it asks the session for the name in its address.
 */
export class InstructionDocs implements vscode.TextDocumentContentProvider {
  constructor(private readonly session: ChatSession) {}

  register(): vscode.Disposable {
    return vscode.workspace.registerTextDocumentContentProvider(INSTRUCTIONS_SCHEME, this);
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const found = await this.session.instructionsOf(uri.path.replace(/^\/|\.md$/g, ''));
    return found && 'text' in found ? found.text : '';
  }

  /** The name comes from the chat page: only a mode or a skill that is there opens. */
  async open(name: string): Promise<void> {
    const found = await this.session.instructionsOf(name);
    if (!found) {
      void vscode.window.showWarningMessage(`/${name} isn't there any more. Type /skills to see what is.`);
      return;
    }
    const uri = 'file' in found ? vscode.Uri.file(found.file) : vscode.Uri.from({ scheme: INSTRUCTIONS_SCHEME, path: `/${name}.md` });
    await vscode.window.showTextDocument(uri, { preview: true });
  }
}
