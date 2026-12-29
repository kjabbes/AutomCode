import * as vscode from 'vscode';
import type { ChatEntry } from '../chat/saved';
import type { ChatSession } from '../chat/session';
import { MODE_LABEL } from '../shared/protocol';
import { clock, day } from '../transcript/slug';

type ChatRow = vscode.QuickPickItem & { file: string; id?: string };

const DELETE: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete this chat, with the pictures pasted into it and its diagnostic file. Its transcript stays.' };

/** In a label, $(name) is an icon, but in the title of a chat it is PowerShell. */
const withoutIcons = (title: string): string => title.replace(/\$\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\)/g, '\\$&');

/** "today 14:40", "yesterday 09:12", "2026-12-20 18:03" */
function when(ms: number): string {
  const now = new Date();
  const at = new Date(ms);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const date = day(at) === day(now) ? 'today' : day(at) === day(yesterday) ? 'yesterday' : day(at);
  return `${date} ${clock(at)}`;
}

/** How a list shows a chat. */
export const chatRow = (c: ChatEntry): { label: string; description: string } => ({ label: withoutIcons(c.title), description: `${MODE_LABEL[c.mode]} · ${when(c.updated)}` });

/** Lists this project's earlier chats and opens the picked one. Returns true when one was opened. */
export async function showHistory(session: ChatSession): Promise<boolean> {
  const chats = await session.savedChats();
  if (chats.length === 0) {
    void vscode.window.showInformationMessage('There are no earlier chats in this project yet.');
    return false;
  }
  const qp = vscode.window.createQuickPick<ChatRow>();
  qp.title = 'AutomCode: Chat History';
  qp.placeholder = 'Pick a chat to go on with it';
  qp.matchOnDescription = true;
  qp.keepScrollPosition = true;
  qp.items = chats.map((c) => ({ ...chatRow(c), buttons: [DELETE], file: c.file, id: c.id }));
  qp.onDidTriggerItemButton(async ({ item }) => {
    try {
      await session.deleteChat(item);
    } catch (e) {
      void vscode.window.showWarningMessage(`Couldn't delete the chat: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    qp.items = qp.items.filter((i) => i.file !== item.file);
    if (qp.items.length === 0) qp.hide();
  });
  const picked = new Promise<ChatRow | undefined>((resolve) => {
    qp.onDidAccept(() => resolve(qp.selectedItems[0]));
    qp.onDidHide(() => resolve(undefined));
  });
  qp.show();
  const chat = await picked;
  qp.dispose();
  if (!chat) return false;
  const problem = await session.openChat(chat.file);
  if (problem) void vscode.window.showWarningMessage(problem);
  return !problem;
}
