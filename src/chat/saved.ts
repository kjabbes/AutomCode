import { randomUUID } from 'node:crypto';
import { open, readdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { ConvMessage } from '../agent/loop';
import { CHAT_ID } from '../diag/folder';
import type { ToolCall } from '../providers/types';
import { maskSecrets } from '../secrets/filter';
import type { RecordRoot } from '../transcript/location';
import type { SavedRecord, SessionRecord } from '../transcript/record';
import { type Mode, MODES, type ThreadItem } from '../ui/protocol';

/**
 * Chats on disk, to open them again (ARCHITECTURE.md, section 16). A file has two lines of JSON: what
 * the history shows, so that a list reads only the start of each file, and then the chat.
 */

/** Goes up when older files can't be read any more: the history leaves those out. */
const VERSION = 1;
/** More than a first line ever takes. */
const HEAD_BYTES = 2048;
const TITLE_CHARS = 100;

export interface ChatHead {
  /** names the folder with its pictures; missing in older chats, which have none */
  id?: string;
  /** the first message, on one line */
  title: string;
  /** the mode of the latest message */
  mode: Mode;
  /** when the chat last changed, in ms */
  updated: number;
}

export interface ChatEntry extends ChatHead {
  file: string;
}

/** Everything it takes to go on with a chat. */
export interface SavedChat {
  /** names its folders in the cache: the copies for Undo, and Diag's scripts */
  id: string;
  items: ThreadItem[];
  conversation: ConvMessage[];
  /** what the model hears with the next message */
  notes: string[];
  pins: string[];
  /** the projects the chat worked in; missing in older chats */
  worked?: string[];
  /** the copy for Undo of each change, by its row */
  checkpoints: [string, string][];
  /** the skills the chat called */
  skills: string[];
  /** the scripts that ran */
  scripts: string[];
  /** the notes in it that stay in the user's network; missing in older chats */
  localNotes?: string[];
  record: SavedRecord;
  place: RecordRoot;
  /** missing when it couldn't be written */
  transcript?: string;
}

/** Ids, paths and small pictures have to stay as they are. */
const NOT_MASKED = new Set(['id', 'itemId', 'callId', 'path', 'dir', 'transcript', 'thumb']);

/** Masks each text by itself: a rule that takes the rest of a line would take the end of the JSON with it. */
const masked = (key: string, value: unknown): unknown => (typeof value === 'string' && !NOT_MASKED.has(key) ? maskSecrets(value).text : value);

/** Masked before the cut, which could leave a part of a secret that no rule recognises. */
function titleOf(text: string): string {
  const t = maskSecrets(text).text.replace(/\s+/g, ' ').trim();
  return t.length > TITLE_CHARS ? `${t.slice(0, TITLE_CHARS - 1)}…` : t;
}

export function renderChat(chat: Omit<SavedChat, 'record'> & { record: SessionRecord }): string {
  const messages = chat.items.filter((i) => i.kind === 'user');
  const head: ChatHead = { id: chat.id, title: titleOf(messages[0]?.text ?? ''), mode: messages.at(-1)?.mode ?? 'ask', updated: Date.now() };
  return `${JSON.stringify({ version: VERSION, ...head }, masked)}\n${JSON.stringify(chat, masked)}\n`;
}

function headIn(line: string): ChatHead | undefined {
  try {
    const { version, id, title, mode, updated } = JSON.parse(line) as ChatHead & { version: number };
    if (version !== VERSION || typeof title !== 'string' || !MODES.includes(mode) || !Number.isFinite(updated)) return undefined;
    return { ...(id !== undefined && CHAT_ID.test(id) ? { id } : {}), title, mode, updated };
  } catch {
    return undefined;
  }
}

async function readHead(file: string): Promise<ChatHead | undefined> {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return headIn(buffer.toString('utf8', 0, bytesRead).split('\n', 1)[0]);
  } finally {
    await handle.close();
  }
}

/** The chats in these folders, the latest first. A file that is no chat, or one of another version, is left out. */
export async function listChats(dirs: readonly string[]): Promise<ChatEntry[]> {
  const inDir = async (dir: string): Promise<(ChatEntry | undefined)[]> => {
    const names = await readdir(dir).catch(() => [] as string[]);
    return Promise.all(
      names
        .filter((n) => n.endsWith('.json'))
        .map(async (n) => {
          const file = path.join(dir, n);
          const head = await readHead(file).catch(() => undefined);
          return head && { file, ...head };
        }),
    );
  };
  const all = (await Promise.all(dirs.map(inDir))).flat();
  return all.filter((c) => c !== undefined).sort((a, b) => b.updated - a.updated);
}

/** Nothing runs or waits in a chat that is opened again, except a plan that can still be built. */
function atRest(item: ThreadItem): ThreadItem {
  switch (item.kind) {
    case 'assistant':
      return item.status === 'streaming' ? { ...item, status: 'stopped' } : item;
    case 'tool': {
      // both versions of a change were only in memory, so there is no diff to open
      const { approval, diff, enough, ...row } = item;
      return row.state === 'running' || row.state === 'waiting' ? { ...row, state: 'stopped' } : row;
    }
    case 'card':
      return item.card === 'pause' && item.state === 'open' ? { ...item, state: 'closed', choice: 'stop' } : item;
    default:
      return item;
  }
}

/** Servers refuse a tool call without a result, which is what a turn leaves behind that VS Code's end cut off. */
function withResults(conversation: readonly ConvMessage[]): ConvMessage[] {
  const out: ConvMessage[] = [];
  let open: ToolCall[] = [];
  const answer = (): void => {
    for (const c of open) out.push({ role: 'tool', callId: c.id, name: c.name, content: 'No result: the chat was closed before this step ended.', summary: `${c.name} · no result` });
    open = [];
  };
  for (const m of conversation) {
    if (m.role === 'tool') open = open.filter((c) => c.id !== m.callId);
    else answer();
    out.push(m);
    if (m.role === 'assistant') open = [...(m.toolCalls ?? [])];
  }
  answer();
  return out;
}

/** Throws when the file is gone or damaged. */
export async function readChat(file: string): Promise<SavedChat> {
  const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'ENOENT' ? new Error('its file is gone. Another window may have opened it.') : e;
  });
  const [head, body] = text.split('\n');
  let chat: SavedChat | undefined;
  try {
    if (headIn(head)) chat = JSON.parse(body) as SavedChat;
  } catch {
    // damaged, as below
  }
  const whole = chat && CHAT_ID.test(chat.id) && [chat.items, chat.conversation, chat.notes, chat.pins, chat.worked ?? [], chat.checkpoints, chat.skills, chat.scripts, chat.localNotes ?? []].every(Array.isArray);
  if (!chat || !whole) throw new Error('its file is damaged.');
  return { ...chat, items: chat.items.map(atRest), conversation: withResults(chat.conversation) };
}

export const newChatFile = (dir: string): string => path.join(dir, `${randomUUID()}.json`);

/**
 * Gives the file of a chat that is opened another name. A second window that still has this chat open
 * then writes a file of its own again, so neither loses what the other adds. A file that is held by
 * something, such as a virus scanner, keeps its name.
 */
export async function takeOver(file: string): Promise<string> {
  const own = newChatFile(path.dirname(file));
  return rename(file, own).then(
    () => own,
    () => file,
  );
}
