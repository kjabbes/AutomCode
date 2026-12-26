import * as vscode from 'vscode';
import { outOfReach, serverOf } from '../context/share';

// VS Code opens files on a network server only after the user has allowed it, because Windows signs in there by itself
// (ARCHITECTURE.md, section 14.3). Its list is the setting security.allowedUNCHosts. AutomCode adds to it only what the
// user has just said yes to.

/** The servers the user has allowed. What a workspace says doesn't count. */
function allowedServers(): string[] {
  const list = vscode.workspace.getConfiguration('security').inspect<unknown>('allowedUNCHosts')?.globalValue;
  return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [];
}

/**
 * VS Code reads its list only when it starts, and hands it to the process that all extensions run in. What the user has
 * allowed since then gets there with this, so AutomCode can use it without a restart.
 */
export function useAllowedServers(): void {
  const { uncHostAllowlist } = process as { uncHostAllowlist?: Set<string> };
  for (const server of allowedServers()) uncHostAllowlist?.add(server.toLowerCase());
}

/** Asks whether to allow a server. False when the user doesn't want that. */
async function allowServer(server: string): Promise<boolean> {
  const allow = `Allow ${server}`;
  const detail = `Allow it only if you trust this server. AutomCode then adds ${server} to the VS Code setting security.allowedUNCHosts, which counts for all extensions.`;
  if ((await vscode.window.showWarningMessage(`VS Code blocks files on the server ${server} until you allow it.`, { modal: true, detail }, allow)) !== allow) return false;
  // when this returns, extension.ts has heard of the change and called useAllowedServers
  await vscode.workspace.getConfiguration('security').update('allowedUNCHosts', [...allowedServers(), server], vscode.ConfigurationTarget.Global);
  return true;
}

/** Whether a file or folder can be used now. Asks for its server if VS Code blocks it, and tells the user what else is in the way. */
export async function canReach(p: string): Promise<boolean> {
  const server = serverOf(p) ?? '';
  let state = await outOfReach(p);
  if (state === 'blocked') {
    if (!(await allowServer(server))) return false;
    state = await outOfReach(p);
  }
  if (state === 'away') void vscode.window.showWarningMessage(`${p} can't be reached right now.`);
  if (state === 'blocked') void vscode.window.showWarningMessage(`VS Code allows ${server} once it has started again. Close all its windows, open it, and try again.`);
  return !state;
}

/** Shows a file in an editor or a folder in the Explorer, or says why that doesn't work. `gone`: what to say when it isn't there. */
export async function showFile(file: string, gone = `${vscode.workspace.asRelativePath(file)} doesn't exist any more.`): Promise<void> {
  if (!(await canReach(file))) return;
  const uri = vscode.Uri.file(file);
  try {
    const st = await vscode.workspace.fs.stat(uri);
    if (st.type & vscode.FileType.Directory) await vscode.commands.executeCommand('revealInExplorer', uri);
    else {
      await vscode.window.showTextDocument(uri, { preview: true }).then(undefined, (e: unknown) => {
        if (String(e).includes('allowedUNCHosts')) throw e;
        return vscode.commands.executeCommand('vscode.open', uri, { preview: true }); // a picture, or another file without text
      });
    }
  } catch (e) {
    // the editors are in another process of VS Code, which gets to know an allowed server only after a restart
    const restart = `VS Code opens files on ${serverOf(file)} in an editor only after you restart it. AutomCode can use them already.`;
    void vscode.window.showWarningMessage(String(e).includes('allowedUNCHosts') ? restart : gone);
  }
}
