import { randomUUID } from 'node:crypto';
import type { ConvMessage } from '../agent/loop';
import type { KeptFile, MessageFile } from '../context/attached';
import { ChatFolder } from '../diag/folder';
import type { Computer, SystemInfo } from '../diag/system';
import { CheckpointStore } from '../edits/checkpoints';
import { cacheFolder, scriptsFolder } from '../home';
import type { LoadedLink } from '../link/classify';
import type { Picture } from '../providers/types';
import type { CHOICES, ThreadItem } from '../shared/protocol';
import type { Decision } from '../tools/execute';
import type { RecordRoot } from '../transcript/location';
import type { SessionRecord } from '../transcript/record';
import type { RecordFile } from '../transcript/writer';
import type { SavedChat } from './saved';

/**
 * One chat: what the user sees, what the model knows, and everything else that ends with it. New chat and
 * opening an earlier chat put another one in its place, while its last turn may still end: that turn goes on
 * writing to this one. So whatever belongs to a chat is a field in here, and not one of ChatSession.
 * It only holds the data; what happens with it is in session.ts.
 */
export class Chat {
  // ---------- saved with the chat: a new field here goes into toSave() and from() too ----------

  /** the thread the user sees */
  items: ThreadItem[] = [];
  /** the conversation the model sees */
  conversation: ConvMessage[] = [];
  /** what the model hears with the next message */
  notes: string[] = [];
  pins: string[] = [];
  /** the projects the model was told about, so an older path still leads there */
  worked: string[] = [];
  /** the copy for Undo of each change, by its row */
  checkpointOf = new Map<string, string>();
  /** the skills called with /name: the model may read them again */
  calledSkills = new Set<string>();
  /** the scripts that ran: one that comes back in a code block isn't offered again */
  ranScripts = new Set<string>();
  /** the notes in here that stay in the user's network: a model there read them, and one outside gets them only with an OK */
  localNotes = new Set<string>();

  // ---------- its files, from the first message on ----------

  record?: SessionRecord;
  /** the transcript */
  recordFile?: RecordFile;
  recordPlace?: RecordRoot;
  /** the entry in the history, as long as the transcript */
  chatFile?: RecordFile;
  /** the folder next to it for the pictures that are pasted into the chat */
  pictureFolder?: string;

  // ---------- only as long as it is open ----------

  auto = false;
  /** the folders the user denied since the last message */
  denied: string[] = [];
  /** the cards that wait for an answer, by the id of their item */
  readonly pending = new Map<string, { kind: keyof typeof CHOICES; finish(d: Decision): void; inAuto?(): string | undefined }>();
  /** both versions of each change, for the diff editor */
  readonly diffs = new Map<string, { file: string; before: string; after: string }>();
  readonly usedCallIds = new Set<string>();
  /** the links read, by address: API descriptions and web pages */
  readonly links = new Map<string, LoadedLink>();
  /** hosts the user allowed with "Allow for this chat" */
  readonly chatHosts = new Set<string>();
  /** servers outside the user's network that may have this chat with its local notes */
  readonly sharedWith = new Set<string>();
  /** servers outside the user's network that may have pictures from this chat */
  readonly picturesTo = new Set<string>();
  /** the pictures that the model sees in the current turn, by path, the latest last */
  readonly pictures = new Map<string, Picture>();
  /** the pictures it has just opened with read_file: they go into a message behind the results of that step */
  readonly opened: MessageFile[] = [];
  /** the files attached before, for the system prompt. Listed once for these folders and this kind of server, so that the prompt stays the same: a server then doesn't read the chat again */
  attachedIndex?: { key: string; files: KeptFile[] };
  /** message and link pairs already offered, so Retry doesn't ask again */
  readonly linkAsked = new Set<string>();
  /** route notes already shown; one that no longer applies is forgotten */
  readonly shownNotes = new Set<string>();
  /** the computers whose system is known, by name in small letters, this PC under '' */
  readonly computers = new Map<string, Computer>();
  /** the scripts that went back to the model once, because of names that don't exist */
  readonly doubted = new Set<string>();
  /** the shell in which the system of this PC was checked */
  checkedIn?: string;
  /** the other computer that the latest check or script was for; missing for this PC */
  elsewhere?: string;
  /** the <local_environment> block, computed once per shell, system check and day so the system prompt stays the same */
  hostText?: { shell: string; system?: SystemInfo; day: string; text: string };
  /** the last request to the model, for the context line */
  lastPrompt?: { key: string; systemChars: number; toolsChars: number; size: number; requested: number; memory: boolean };

  /** the copies for Undo, in the cache */
  readonly checkpoints: CheckpointStore;
  /** its own folder in the cache: Diag's scripts and their output */
  readonly scratch: ChatFolder;

  /** `home` is AutomCode's own folder, and `id` names the chat's folders in its cache. */
  constructor(
    home: string,
    readonly id: string = randomUUID(),
  ) {
    this.checkpoints = new CheckpointStore(cacheFolder(home), id);
    this.scratch = new ChatFolder(scriptsFolder(home), id);
  }

  /** For renderChat: the record and the files' places come with it there. */
  toSave(): Omit<SavedChat, 'record' | 'place' | 'transcript'> {
    const { id, items, conversation, notes, pins, worked } = this;
    return { id, items, conversation, notes, pins, worked, checkpoints: [...this.checkpointOf], skills: [...this.calledSkills], scripts: [...this.ranScripts], localNotes: [...this.localNotes] };
  }

  /** A saved chat, to go on with it. Without its pins: they are pinned again, if they still exist. */
  static from(home: string, saved: SavedChat): Chat {
    const chat = new Chat(home, saved.id);
    chat.items = saved.items;
    chat.conversation = saved.conversation;
    chat.notes = saved.notes;
    chat.worked = saved.worked ?? [];
    chat.checkpointOf = new Map(saved.checkpoints);
    chat.calledSkills = new Set(saved.skills);
    chat.ranScripts = new Set(saved.scripts);
    chat.localNotes = new Set(saved.localNotes);
    for (const m of saved.conversation) if (m.role === 'assistant') for (const c of m.toolCalls ?? []) chat.usedCallIds.add(c.id);
    return chat;
  }
}
