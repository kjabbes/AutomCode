import { stat } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { Brain, BrainHead, brainNameFrom, BrainReader, HEAD_FILE, isBrainName, readHead } from '../brains/brain';
import { createBrain } from '../brains/connect';
import { expandFolder, samePath } from '../context/paths';

/** A brain by its key in the setting; the last row, which adds one, has none. */
type Row = vscode.QuickPickItem & { folder?: string; on?: boolean };

const OPEN: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: `Open ${HEAD_FILE}: its name, what it holds and its rules` };
const DISCONNECT: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('close'), tooltip: 'Disconnect. The folder and its files stay.' };
const ADD: Row = { label: '$(add) Add a brain…', description: 'a folder with your own notes on one topic, new or existing' };

const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('automcode');
/** automcode.brains: each folder, and whether chats look into it. */
const connected = (): Record<string, unknown> => ({ ...config().get<Record<string, unknown>>('brains') });
const write = async (brains: Record<string, unknown>): Promise<void> => void (await config().update('brains', brains, vscode.ConfigurationTarget.Global));
const folderOf = (key: string): string => expandFolder(key) ?? key;
const openHead = async (dir: string): Promise<void> => void (await vscode.window.showTextDocument(vscode.Uri.file(path.join(dir, HEAD_FILE)), { preview: true }));

const pages = (n: number): string => `${n} ${n === 1 ? 'page' : 'pages'}`;

function about(brain: Brain): string {
  const unlisted = brain.pages.filter((p) => !p.listed).length;
  const local = brain.pages.filter((p) => p.local).length;
  return [pages(brain.pages.length), unlisted > 0 && `${unlisted} not in the index`, local > 0 && `${local} ${local === 1 ? 'stays' : 'stay'} in your network`].filter(Boolean).join(' · ');
}

/** The brains that are on come first when they are read: of two with the same name, the other one has the problem. */
async function rows(reader: BrainReader): Promise<Row[]> {
  const list = Object.entries(connected()).map(([folder, on]) => ({ folder, on: on === true, dir: folderOf(folder) }));
  const { brains, problems } = await reader.read([...list.filter((x) => x.on), ...list.filter((x) => !x.on)].map((x) => x.dir));
  const brainRows = list.map(({ folder, on, dir }): Row => {
    const brain = brains.find((b) => b.dir === dir);
    const problem = problems.find((p) => p.dir === dir)?.problem ?? 'it is listed twice';
    return {
      label: `${!brain ? '$(warning)' : on ? '$(pass-filled)' : '$(circle-large-outline)'} ${brain?.name ?? path.basename(dir)}`,
      description: brain ? `${on ? 'on' : 'off'} · ${about(brain)}` : `isn't used: ${problem}`,
      detail: [brain?.description, dir].filter(Boolean).join(' — '),
      buttons: [OPEN, DISCONNECT],
      folder,
      on,
    };
  });
  return [...brainRows, ADD];
}

/** Lists the second brains. A click switches one on or off, and the list stays open. */
export async function manageBrains(): Promise<void> {
  const reader = new BrainReader();
  const qp = vscode.window.createQuickPick<Row>();
  qp.title = 'AutomCode: Second Brains';
  qp.placeholder = 'Pick a brain to switch it on or off. Chats look into the ones that are on';
  qp.matchOnDescription = true;
  qp.keepScrollPosition = true;
  const change = async (folder: string, on?: boolean): Promise<void> => {
    const { [folder]: _, ...others } = connected();
    await write(on === undefined ? others : { ...connected(), [folder]: on });
    qp.items = await rows(reader);
  };
  qp.onDidAccept(async () => {
    const [row] = qp.selectedItems;
    if (!row) return;
    if (row.folder !== undefined) return change(row.folder, !row.on);
    qp.hide();
    await addBrain();
  });
  qp.onDidTriggerItemButton(async ({ item, button }) => {
    if (item.folder === undefined) return;
    if (button === DISCONNECT) return change(item.folder);
    qp.hide();
    await openHead(folderOf(item.folder)).catch(() => vscode.window.showWarningMessage(`There is no ${HEAD_FILE} in ${folderOf(item.folder as string)}.`));
  });
  qp.onDidHide(() => qp.dispose());
  qp.items = await rows(reader);
  qp.show();
}

/** Connects a folder. What it needs to be a brain is created, and nothing that is there is changed. */
async function addBrain(): Promise<void> {
  const [uri] = (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'AutomCode: Choose the Folder of the Brain', openLabel: 'Use This Folder' })) ?? [];
  if (!uri) return;
  const dir = uri.fsPath;
  const there = await readHead(dir);
  if ('problem' in there && (await stat(path.join(dir, HEAD_FILE)).catch(() => undefined))) {
    const fix = await vscode.window.showWarningMessage(`This brain can't be used yet: ${there.problem}.`, `Open ${HEAD_FILE}`);
    return fix ? openHead(dir) : undefined;
  }
  const head = 'problem' in there ? await askHead(dir) : there;
  if (!head) return;
  let made: string[];
  try {
    made = await createBrain(dir, head);
  } catch (e) {
    return void vscode.window.showWarningMessage(`Couldn't create the brain in ${dir}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const brains = connected();
  await write({ ...brains, [Object.keys(brains).find((k) => samePath(folderOf(k), dir)) ?? dir]: true });

  const [brain] = (await new BrainReader().read([dir])).brains;
  const count = brain?.pages.length ?? 0;
  const say = [
    `Connected the brain ${head.name}${count > 0 ? ` with ${pages(count)}` : ''}.`,
    made.length > 0 && `New in the folder: ${made.join(', ')}.`,
    count === 0 && 'It has no pages yet: chats read the Markdown files in its wiki folder.',
  ];
  if (await vscode.window.showInformationMessage(say.filter(Boolean).join(' '), `Open ${HEAD_FILE}`)) await openHead(dir);
}

/** The name and the description of a folder that is no brain yet. Undefined when the user closes a question. */
async function askHead(dir: string): Promise<Pick<BrainHead, 'name' | 'description'> | undefined> {
  const taken = (await new BrainReader().read(Object.keys(connected()).map(folderOf))).brains.map((b) => b.name.toLowerCase());
  const title = 'AutomCode: New Brain';
  const name = await vscode.window.showInputBox({
    title: `${title} (1 of 2)`,
    prompt: 'A short name. Models find its pages as brains/<name>/…',
    value: brainNameFrom(dir),
    validateInput: (v) => (!isBrainName(v.trim()) ? 'Letters, digits, - and _, at most 40' : taken.includes(v.trim().toLowerCase()) ? 'Another brain has this name' : undefined),
  });
  if (!name) return undefined;
  const description = await vscode.window.showInputBox({
    title: `${title} (2 of 2)`,
    prompt: `What does it hold? One sentence, so a model knows when to look here. AutomCode then adds what is missing in the folder: ${HEAD_FILE}, inbox, raw and wiki.`,
    placeHolder: 'My servers and network at home',
  });
  return description === undefined ? undefined : { name: name.trim(), description: description.trim() };
}
