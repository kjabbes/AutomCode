import { stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { ProblemLog } from '../problems';

const ON_GITHUB = 'Report on GitHub';
const IN_FOLDER = 'Show in Folder';

/** An issue on GitHub can hold 65,536 characters. */
const MAX_CHARS = 60_000;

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

/**
 * "Report a Problem": opens the problem log, so that the user reads all of it before anything leaves this PC. Then it
 * goes into the clipboard, for a new issue in the browser, or the file shows in its folder, to send it another way.
 */
export async function reportProblem(problems: ProblemLog, issues: string): Promise<void> {
  await problems.flush();
  const file = vscode.Uri.file(problems.file);
  const there = await stat(problems.file).then(() => true, () => false);
  const editor = there ? await vscode.window.showTextDocument(file, { preview: true }) : undefined;
  const pick = there
    ? await vscode.window.showInformationMessage(`Read the file first, and delete what you don't want to hand on. "${ON_GITHUB}" copies it and opens a new issue in your browser: paste it there. Everyone can see an issue.`, ON_GITHUB, IN_FOLDER)
    : await vscode.window.showInformationMessage(`AutomCode has noted no problem of its own. If something else went wrong, "${ON_GITHUB}" copies a few questions and opens a new issue in your browser: paste them there. Everyone can see an issue.`, ON_GITHUB);
  if (pick === IN_FOLDER) await vscode.commands.executeCommand('revealFileInOS', file);
  if (pick !== ON_GITHUB) return;
  // the text of the editor, not of the file: what the user deleted there counts, saved or not
  await vscode.env.clipboard.writeText(issueText(editor?.document.getText() ?? '', problems.about));
  await vscode.env.openExternal(vscode.Uri.parse(`${issues}/new`));
}
