import { stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { ChatSession } from '../chat/session';
import type { ProblemLog } from '../problems';
import { chatRow } from './history';

const ON_GITHUB = 'Report on GitHub';
const IN_FOLDER = 'Show in Folder';
const COPY_PATH = 'Copy Path';
const SWITCH_ON = 'Switch On Diagnostic Mode';

/** An issue on GitHub can hold 65,536 characters. */
const MAX_CHARS = 60_000;

const isOn = (): boolean => vscode.workspace.getConfiguration('automcode').get<unknown>('diagnostics') === true;

/** The text for a new issue. Of a long log, it has the latest entries. */
function issueText(log: string, about: string): string {
  const latest = log.length > MAX_CHARS ? log.slice(log.indexOf('\n\n', log.length - MAX_CHARS) + 2) : log;
  return [
    '**What did you do, and what happened?**\n\n',
    '**Which LLM server and which model?** (only if you want to name them)\n\n',
    `**Versions**\n${about}\n`,
    ...(latest ? [`**Problem log**\n\`\`\`text\n${latest.trim()}\n\`\`\`\n`] : []),
  ].join('\n');
}

/** The diagnostics of a chat hold its content, so they go to someone the user chooses, and never into an issue. */
async function handOnChat(file: string): Promise<void> {
  const uri = vscode.Uri.file(file);
  await vscode.window.showTextDocument(uri, { preview: true });
  const pick = await vscode.window.showInformationMessage(
    'This file can hold your messages, the replies, and parts of files and outputs. Read it before you hand it on. For a chat that works on the code of AutomCode, copy the path and say what went wrong.',
    COPY_PATH,
    IN_FOLDER,
  );
  if (pick === COPY_PATH) await vscode.env.clipboard.writeText(file);
  if (pick === IN_FOLDER) await vscode.commands.executeCommand('revealFileInOS', uri);
}

/**
 * What to report: a file of the diagnostic mode, or '' for the problem log. Undefined when the user closes the list. The
 * earlier chats are there too, because a new chat is open after each start of VS Code.
 */
async function chooseReport(session: Pick<ChatSession, 'diagnosticsFile' | 'diagnosedChats'>): Promise<string | undefined> {
  const open = await session.diagnosticsFile();
  const earlier = await session.diagnosedChats();
  if (!open && earlier.length === 0) return '';
  const items: (vscode.QuickPickItem & { file?: string })[] = [
    ...(open ? [{ label: 'This chat, step by step', detail: 'What AutomCode did and why, for a chat or a person that improves it. Holds what is in the chat.', file: open }] : []),
    { label: "AutomCode's own problems", detail: 'What broke inside AutomCode, for an issue on GitHub. Holds nothing from your chats.', file: '' },
    ...(earlier.length > 0 ? [{ label: 'Earlier chats, step by step', kind: vscode.QuickPickItemKind.Separator }] : []),
    ...earlier.map((c) => ({ ...chatRow(c), file: c.diagnostics })),
  ];
  return (await vscode.window.showQuickPick(items, { title: 'Report a Problem', placeHolder: 'What do you want to hand on?', matchOnDescription: true }))?.file;
}

/**
 * "Report a Problem": opens the problem log, so that the user reads all of it before anything leaves this PC. Then it
 * goes into the clipboard, for a new issue in the browser, or the file shows in its folder, to send it another way.
 */
export async function reportProblem(problems: ProblemLog, issues: string, session: Pick<ChatSession, 'diagnosticsFile' | 'diagnosedChats'>): Promise<void> {
  const chat = await chooseReport(session);
  if (chat) return handOnChat(chat);
  if (chat === undefined) return;
  await problems.flush();
  const file = vscode.Uri.file(problems.file);
  const there = await stat(problems.file).then(() => true, () => false);
  const editor = there ? await vscode.window.showTextDocument(file, { preview: true }) : undefined;
  const pick = there
    ? await vscode.window.showInformationMessage(`Read the file first, and delete what you don't want to hand on. "${ON_GITHUB}" copies it and opens a new issue in your browser: paste it there. Everyone can see an issue.`, ON_GITHUB, IN_FOLDER)
    : await vscode.window.showInformationMessage(`AutomCode has noted no problem of its own. If something else went wrong, "${ON_GITHUB}" copies a few questions and opens a new issue in your browser: paste them there. Everyone can see an issue.`, ON_GITHUB, ...(isOn() ? [] : [SWITCH_ON]));
  if (pick === IN_FOLDER) await vscode.commands.executeCommand('revealFileInOS', file);
  if (pick === SWITCH_ON) {
    await vscode.workspace.getConfiguration('automcode').update('diagnostics', true, vscode.ConfigurationTarget.Global);
    void vscode.window.showInformationMessage('The diagnostic mode is on. Send the message again, then run "AutomCode: Report a Problem" once more.');
  }
  if (pick !== ON_GITHUB) return;
  // the text of the editor, not of the file: what the user deleted there counts, saved or not
  await vscode.env.clipboard.writeText(issueText(editor?.document.getText() ?? '', problems.about));
  await vscode.env.openExternal(vscode.Uri.parse(`${issues}/new`));
}
