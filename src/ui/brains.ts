import { stat } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { Brain, BrainHead, brainNameFrom, BrainReader, hasTag, HEAD_FILE, isBrainName, readHead, tagsFrom } from '../brains/brain';
import { brokenHead, createBrain, repairHead } from '../brains/connect';
import { expandFolder, samePath } from '../context/paths';
import { plural } from '../shared/text';
import { canReach, showFile } from './share';

/** A brain by its key in the setting; the last row, which adds one, has none. `blocked`: VS Code blocks its server. `repair`: its BRAIN.md is missing or broken. */
type Row = vscode.QuickPickItem & { folder?: string; on?: boolean; blocked?: boolean; repair?: boolean };
/** Notes what went wrong, on top of the message that the user sees. */
type Failed = (text: string, e: unknown) => void;

const OPEN: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: `Open ${HEAD_FILE}: its name, what it holds and its rules` };
const DISCONNECT: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('close'), tooltip: 'Disconnect. The folder and its files stay.' };
const REPAIR = 'Repair…';
const ADD: Row = { label: '$(add) Add a brain…', description: 'a folder with your own notes on one topic, new or existing' };

const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('automcode');
/** automcode.brains: each folder, and whether chats look into it. */
const connected = (): Record<string, unknown> => ({ ...config().get<Record<string, unknown>>('brains') });
const write = async (brains: Record<string, unknown>): Promise<void> => void (await config().update('brains', brains, vscode.ConfigurationTarget.Global));
const folderOf = (key: string): string => expandFolder(key) ?? key;
const headOnDisk = (dir: string): Promise<boolean> => stat(path.join(dir, HEAD_FILE)).then(() => true, () => false);
const openHead = (dir: string): Promise<void> => showFile(path.join(dir, HEAD_FILE), `There is no ${HEAD_FILE} in ${dir}.`);

const stay = (n: number, what = `${n}`): string => `${what} ${n === 1 ? 'stays' : 'stay'} in your network`;
const localIn = (brain: Brain | undefined): number => brain?.pages.filter((p) => p.local).length ?? 0;

function about(brain: Brain): string {
  const unlisted = brain.pages.filter((p) => !p.listed).length;
  const local = localIn(brain);
  return [plural(brain.pages.length, 'page'), unlisted > 0 && `${unlisted} not in the index`, local > 0 && stay(local)].filter(Boolean).join(' · ');
}

/** The brains that are on come first when they are read: of two with the same name, the other one has the problem. */
async function rows(reader: BrainReader): Promise<Row[]> {
  const list = Object.entries(connected()).map(([folder, on]) => ({ folder, on: on === true, dir: folderOf(folder) }));
  const { brains, others } = await reader.read([...list.filter((x) => x.on), ...list.filter((x) => !x.on)].map((x) => x.dir));
  const brainRows = list.map(({ folder, on, dir }): Row => {
    const brain = brains.find((b) => b.dir === dir);
    const { problem = 'it is listed twice', away, repair } = others.find((o) => o.brain.dir === dir)?.fault ?? {};
    return {
      label: `${!brain ? '$(warning)' : on ? '$(pass-filled)' : '$(circle-large-outline)'} ${brain?.name ?? path.basename(dir)}`,
      description: brain ? `${on ? 'on' : 'off'} · ${about(brain)}` : `${repair ? 'click to repair it' : "isn't used"}: ${problem}`,
      detail: [brain?.description, dir].filter(Boolean).join(' — '),
      buttons: [OPEN, DISCONNECT],
      folder,
      on,
      blocked: away === 'blocked',
      repair,
    };
  });
  return [...brainRows, ADD];
}

/** Lists the second brains. A click switches one on or off, and the list stays open. On one that can't be used, it helps with what is wrong. */
export async function manageBrains(failed: Failed): Promise<void> {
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
    if (row.folder !== undefined && !row.blocked && !row.repair) return change(row.folder, !row.on);
    qp.hide();
    if (row.folder === undefined) return addBrain(failed);
    if (row.repair) return connect(folderOf(row.folder), failed);
    if (await canReach(folderOf(row.folder))) await write({ ...connected(), [row.folder]: true });
    await manageBrains(failed);
  });
  qp.onDidTriggerItemButton(async ({ item, button }) => {
    if (item.folder === undefined) return;
    if (button === DISCONNECT) return change(item.folder);
    qp.hide();
    await openHead(folderOf(item.folder));
  });
  qp.onDidHide(() => qp.dispose());
  // reading takes a while when a folder is on a slow network, or on one that doesn't answer
  qp.busy = true;
  qp.show();
  qp.items = await rows(reader);
  qp.busy = false;
}

/** Asks for a folder and connects it. */
async function addBrain(failed: Failed): Promise<void> {
  const [uri] = (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'AutomCode: Choose the Folder of the Brain', openLabel: 'Use This Folder' })) ?? [];
  if (!uri) return;
  const dir = uri.fsPath;
  if (!(await canReach(dir))) return;
  const there = await readHead(dir);
  if ('problem' in there && (await headOnDisk(dir))) {
    const choice = await vscode.window.showWarningMessage(`This brain can't be used yet: ${there.problem}.`, REPAIR, `Open ${HEAD_FILE}`);
    if (choice !== REPAIR) return choice ? openHead(dir) : undefined;
  }
  await connect(dir, failed);
}

/**
 * Connects a folder. What it needs to be a brain is created, and nothing that is there is changed, except the header of
 * a BRAIN.md that can't be used.
 */
async function connect(dir: string, failed: Failed): Promise<void> {
  const there = await readHead(dir);
  const broken = 'problem' in there && (await headOnDisk(dir));
  let head: BrainHead | undefined;
  let made: string[];
  try {
    head = 'problem' in there ? await askHead(dir, broken ? await brokenHead(dir) : undefined) : there;
    if (!head) return;
    const wrong = broken && (await repairHead(dir, head));
    if (wrong) {
      const open = await vscode.window.showWarningMessage(`AutomCode can't repair this brain, because its other text is in the way: ${wrong}. Nothing was changed.`, `Open ${HEAD_FILE}`);
      return open ? openHead(dir) : undefined;
    }
    made = await createBrain(dir, head);
  } catch (e) {
    const text = `Couldn't ${broken ? 'repair' : 'create'} the brain in ${dir}: ${e instanceof Error ? e.message : String(e)}`;
    failed(text, e);
    return void vscode.window.showWarningMessage(text);
  }
  const brains = connected();
  await write({ ...brains, [Object.keys(brains).find((k) => samePath(folderOf(k), dir)) ?? dir]: true });

  const [brain] = (await new BrainReader().read([dir])).brains;
  const count = brain?.pages.length ?? 0;
  const local = localIn(brain);
  const say = [
    `Connected the brain ${head.name}${count > 0 ? ` with ${plural(count, 'page')}` : ''}.`,
    local > 0 && `${stay(local)}.`,
    broken && `${HEAD_FILE} has a new header, and its other text is as it was.`,
    made.length > 0 && `New in the folder: ${made.join(', ')}.`,
    count === 0 && 'It has no pages yet: chats read the Markdown files in its wiki folder.',
  ];
  if (await vscode.window.showInformationMessage(say.filter(Boolean).join(' '), `Open ${HEAD_FILE}`)) await openHead(dir);
}

/** What BRAIN.md gets in a folder that is no brain yet, or again: `old` is what its broken one says. Undefined when the user closes a question. */
async function askHead(dir: string, old?: BrainHead): Promise<BrainHead | undefined> {
  // read while the user types: a folder in the network can take a while
  const tags = new BrainReader().read([dir]).then(({ others }) => others.flatMap((o) => o.brain.pages.map((p) => p.tags)), () => []);
  const taken = (await new BrainReader().read(Object.keys(connected()).map(folderOf))).brains.map((b) => b.name.toLowerCase());
  const title = `AutomCode: ${old ? 'Repair' : 'New'} Brain`;
  const name = await vscode.window.showInputBox({
    title: `${title} (1 of 3)`,
    prompt: 'A short name. Models find its pages as brains/<name>/…',
    value: old?.name ?? brainNameFrom(dir),
    validateInput: (v) => (!isBrainName(v.trim()) ? 'Letters, digits, - and _, at most 40' : taken.includes(v.trim().toLowerCase()) ? 'Another brain has this name' : undefined),
  });
  if (!name) return undefined;
  const description = await vscode.window.showInputBox({
    title: `${title} (2 of 3)`,
    prompt: `What does it hold? One sentence, so a model knows when to look here. AutomCode then ${old ? `writes the header of ${HEAD_FILE} anew and keeps its other text` : `adds what is missing in the folder: ${HEAD_FILE}, inbox, raw and wiki`}.`,
    value: old?.description,
    placeHolder: 'My servers and network at home',
  });
  if (description === undefined) return undefined;
  const localOnly = await askPrivate(`${title} (3 of 3)`, await tags, old?.localOnly);
  return localOnly && { name: name.trim(), description: description.trim(), localOnly };
}

/** The tag of the notes that must not leave the network, and how many pages have it. `tags`: those of each page. `old`: what BRAIN.md had. */
async function askPrivate(title: string, tags: readonly (readonly string[])[], old: readonly string[] = []): Promise<string[] | undefined> {
  const tell = (wanted: readonly string[]): string => {
    const n = tags.filter((t) => hasTag(wanted, t)).length;
    return wanted.length === 0 ? 'Without a tag, every page can go to the model you use.' : n === 0 ? 'No page has it yet.' : `${stay(n, plural(n, 'page'))}.`;
  };
  // "private" in many languages, but not "privately". It is only a start: the user sees it and the number of pages
  const likely = old.length > 0 ? old : [...new Set(tags.flat().map((t) => t.split('/')[0]))].filter((t) => /^priv(?:at|ad|é)\p{L}{0,2}$/u.test(t));
  const typed = await vscode.window.showInputBox({
    title,
    prompt: `Notes with this tag never go to a model outside your network. ${tell(likely)}`,
    value: likely.join(', '),
    placeHolder: 'private',
    validateInput: (v) => {
      const wanted = tagsFrom(v);
      return wanted ? { message: tell(wanted), severity: vscode.InputBoxValidationSeverity.Info } : 'The name of a tag, such as private. Several: private, health';
    },
  });
  return typed === undefined ? undefined : tagsFrom(typed);
}
