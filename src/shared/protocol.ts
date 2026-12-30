/**
 * Messages between the extension host and the chat webview. Imported by both sides,
 * so this file must not import anything.
 */

export const MODES = ['ask', 'plan', 'build', 'diag'] as const;
export type Mode = (typeof MODES)[number];
export const MODE_LABEL: Record<Mode, string> = { ask: 'Ask', plan: 'Plan', build: 'Build', diag: 'Diag' };
export type EndpointKind = 'loopback' | 'lan' | 'remote';

export type ToolName =
  | 'read_file'
  | 'list_files'
  | 'search_code'
  | 'ask_user'
  | 'read_link'
  | 'read_skill'
  | 'replace_in_file'
  | 'write_file'
  | 'delete_file'
  | 'run_command'
  | 'run_diag_script'
  | 'check_system'
  | 'save_page';

/** What a tool row stands for: a tool of the model, a note of /remember, a scan that the model writes down, or 'unknown' for a call AutomCode couldn't make sense of. */
export type RowTool = ToolName | 'remember' | 'read_scan' | 'unknown';

/** Why an older project note doesn't fit next to a new one. */
export type NoteFlag = 'reversed' | 'outdated' | 'same';
export const FLAG_LABEL: Record<NoteFlag, string> = { reversed: 'Says the opposite', outdated: 'Out of date', same: 'Says the same' };

/** Which server and model answer in a mode. */
export interface ModelRoute {
  /** the server's name, e.g. "local" or "gpu" */
  server: string;
  /** host[:port] of the server */
  host: string;
  kind: EndpointKind;
  /** ollama | lmstudio | llamacpp | openai | anthropic */
  flavor: string;
  model: string;
  /** the mode has its own model (automcode.models), different from the default */
  routed?: boolean;
  /** why this isn't the model the settings ask for */
  note?: string;
}

/** The top-level fields describe the default model and its server. */
export interface ServerStatus {
  state: 'searching' | 'connected' | 'offline';
  kind?: EndpointKind;
  /** host[:port] of the server */
  host?: string;
  /** the server's name */
  server?: string;
  /** ollama | lmstudio | llamacpp | openai | anthropic */
  flavor?: string;
  model?: string;
  /** cloud models the servers offer that AutomCode refuses */
  blockedCount?: number;
  /** base URLs that were probed (offline state) */
  probed?: string[];
  /** a problem to show, e.g. why no server answered or why no model is usable */
  problem?: string;
  /** the model of each mode */
  routes?: Partial<Record<Mode, ModelRoute>>;
  servers?: { connected: number; total: number };
  /** servers or entries that couldn't be used while others work */
  warnings?: string[];
  /** a server that answered "unauthorized", by name: the view offers to set its key */
  needsKey?: string;
}

export type MessageStatus = 'streaming' | 'done' | 'stopped' | 'error';

/** The largest file AutomCode reads, for a tool or for a message. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** As many files go with one message. */
export const MAX_FILES = 10;

/** A file that goes with a message. */
export interface FileChip {
  label: string;
  /** "PNG picture, 1920×1080", "text file, 340 lines" */
  what: string;
  picture?: true;
  /** a small version of a picture, as base64 of a PNG or a JPEG */
  thumb?: string;
}

/** One in the message field, which goes with the next message. */
export interface Attachment extends FileChip {
  id: string;
}

export interface UserItem {
  kind: 'user';
  id: string;
  text: string;
  mode: Mode;
  /** what the user attached; without a path until AutomCode has filed it away */
  files?: (FileChip & { path?: string })[];
}

export interface AssistantItem {
  kind: 'assistant';
  id: string;
  text: string;
  status: MessageStatus;
  mode: Mode;
  error?: string;
  /** the server refused what the request holds, which the template of its API can change */
  refused?: boolean;
  note?: string;
  /** the user has the answer already, and the model is asked whether to change something too: nothing of this text shows */
  quiet?: boolean;
  /** what the model writes just now, while nothing of it shows. It changes every second, so nobody reads it out */
  progress?: string;
  /** the model that wrote it and its server */
  model?: string;
  server?: string;
  /** written by a mode's own model rather than the default: the reply names it */
  routed?: boolean;
  /** the next step it suggests, as the message the user would send */
  next?: string;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'gap';
  text: string;
}

/** What a tool waits for. The webview shows it as a card under the tool row. */
export type Approval =
  /** `notes`: what else happens with the change, or what to know about it */
  | { type: 'edit'; path: string; isNew: boolean; added: number; removed: number; diff: DiffLine[]; notes?: string[] }
  | { type: 'delete'; path: string; lines: number }
  /** the command exactly as it would run. `purpose`: what it does and why, in the model's words */
  | { type: 'command'; purpose?: string; command: string; cwd: string; reason: string }
  /** a script Diag wants to run, exactly as it would run, and what the check found in it (diag/rate.ts). Without `computer` it runs on this PC. `outside`: what it reads outside the focus. For a command, `folder` is where it runs */
  | { type: 'script'; purpose: string; script: string; changing: string[]; unknown: string[]; problem?: string; computer?: string; folder?: string; outside?: string[] }
  /** another computer, before AutomCode contacts it for the first time in a chat, and the ways to reach it from here */
  | { type: 'connect'; computer: string; ways: ('ssh' | 'winrm')[] }
  /** outside the focus. `full`: the whole path. `works`: where the chat works. `add`: what "Add to focus" pins. `deny`: the folder that "Deny" covers, unless it is only this path */
  | { type: 'outside'; path: string; full: string; works: string; add?: string; deny?: string; outsideWorkspace: boolean }
  | { type: 'sensitive'; path: string }
  | { type: 'unsaved'; path: string }
  /** older project notes that the new one of /remember corrects */
  | { type: 'notes'; path: string; note: string; old: { text: string; why: NoteFlag }[] }
  | { type: 'question'; question: string; options: string[]; recommended?: string }
  /** a link, before AutomCode contacts its host. given: the user wrote it, or it stands on a page read in this chat; without that the model chose it */
  | { type: 'network'; url: string; host: string; kind: EndpointKind; given: boolean };

/** The choices each card offers; the host accepts nothing else. */
export const CHOICES = {
  edit: ['apply', 'reject'],
  delete: ['delete', 'keep'],
  command: ['run', 'reject'],
  script: ['run', 'reject'],
  connect: ['ssh', 'winrm', 'deny'],
  outside: ['once', 'add', 'deny'],
  sensitive: ['send', 'skip'],
  unsaved: ['save', 'cancel'],
  notes: ['apply', 'both', 'reject'],
  network: ['once', 'chat', 'deny'],
  question: ['answer'],
  plan: ['build', 'keep'],
  pause: ['continue', 'stop'],
  /** no card, but the button of a scan that is being read */
  scan: ['enough'],
} as const;

/** The items of a card that are still ticked: the answer names their places, such as "0,2". Without a text, all are. */
export const ticked = <T>(items: readonly T[], text: string | undefined): T[] => items.filter((_, i) => text === undefined || text.split(',').includes(String(i)));

export type ToolState = 'running' | 'waiting' | 'done' | 'error' | 'rejected' | 'stopped' | 'undone';

export interface ToolItem {
  kind: 'tool';
  id: string;
  tool: RowTool;
  /** "Read src/app.ts" */
  title: string;
  /** of a command or a script: what it is for, in the model's words, if the title doesn't say all of it */
  purpose?: string;
  /** "142 lines", "+12 −4", "exit 0" */
  meta?: string;
  state: ToolState;
  /** shown as a card while state is 'waiting' */
  approval?: Approval;
  /** expandable text: output, errors, the answer to a question */
  details?: string;
  /** secrets masked in what the model got */
  masked?: number;
  /** a file the row can open */
  path?: string;
  undo?: 'available' | 'done';
  /** the change can be shown in a diff editor */
  diff?: boolean;
  /** it reads the pages of a scan, and "Answer now" goes on with the ones it has by then */
  enough?: true;
}

export interface CardItem {
  kind: 'card';
  id: string;
  card: 'plan' | 'pause';
  text?: string;
  /** the second brains that the user named for the plan */
  brains?: string[];
  state: 'open' | 'closed';
  choice?: string;
}

/** A mode or a skill in the list of /skills. */
export interface NoticeEntry {
  /** the heading it stands under */
  group: 'Modes' | 'Skills';
  /** without the "/" */
  name: string;
  hint: string;
}

/** A quiet line from AutomCode itself, e.g. "Undid the change to src/a.ts." */
export interface NoticeItem {
  kind: 'notice';
  id: string;
  text: string;
  /** more below the line, as Markdown, e.g. the summary that replaced older turns */
  details?: string;
  /** the details stay closed behind this text until it is clicked, e.g. "Show the summary" */
  label?: string;
  /** what /skills lists: a click on a name opens its instructions */
  entries?: NoticeEntry[];
  /** a button that shows AutomCode's skills folder */
  action?: 'openSkillsFolder';
  /** it goes away again by itself, such as when a busy server is asked once more */
  passing?: true;
}

export type ThreadItem = UserItem | AssistantItem | ToolItem | CardItem | NoticeItem;

/** A card that stops the turn until the user answers. A finished plan doesn't: it can wait. */
export const isWaiting = (item: ThreadItem): boolean => (item.kind === 'tool' && item.state === 'waiting') || (item.kind === 'card' && item.card === 'pause' && item.state === 'open');

/** The steps whose changes can be taken back, in their order. */
export const undoable = (items: readonly ThreadItem[]): ToolItem[] => items.filter((i): i is ToolItem => i.kind === 'tool' && i.undo === 'available');

/** What "Undo all" takes back: the changes since the latest message. The notes of /remember stay, because they are the user's own. */
export const latestChanges = (items: readonly ThreadItem[]): ToolItem[] =>
  undoable(items.slice(items.map((i) => i.kind).lastIndexOf('user') + 1)).filter((i) => i.tool !== 'remember');

export interface Pin {
  path: string;
  label: string;
  kind: 'file' | 'folder';
  /** rough size in tokens of what the pin adds to the context */
  tokens?: number;
}

export interface Appearance {
  look: 'claude' | 'vscode';
  font: 'sans' | 'serif';
  /** the text field may show the next step that a reply suggests; also for a chat from before the setting changed */
  nextStep: boolean;
}

/** How full the model's context is, for the context line above the composer. */
export interface ContextInfo {
  /** tokens the next request would take */
  used: number;
  /** the model's context size in tokens */
  size: number;
  /** true until the server's own count corrected the estimate */
  estimated: boolean;
  /** the project notes are part of the system prompt */
  memory: boolean;
  /** what the server reported about the loaded model, e.g. a smaller context than requested */
  notes: string[];
  /** there are older turns that compaction can summarise */
  canCompact: boolean;
}

/** The transcript files the header and the welcome view can open. */
export interface RecordsInfo {
  /** this chat has a transcript (from its first message on) */
  transcript: boolean;
  /** an earlier transcript exists */
  last: boolean;
}

/** A skill in the slash menu, or a second brain in the one behind "@". */
export interface SkillEntry {
  name: string;
  description: string;
}

export interface ViewState {
  status: ServerStatus;
  items: ThreadItem[];
  appearance: Appearance;
  busy: boolean;
  pins: Pin[];
  auto: boolean;
  /** the skills for the slash menu, by name */
  skills: SkillEntry[];
  /** per mode: why tools are off or limited, if they are */
  toolsNotes: Partial<Record<Mode, string>>;
  /** missing until the chat's first reply */
  context?: ContextInfo;
  records: RecordsInfo;
  /** the files in the message field */
  attachments: Attachment[];
}

export type HostToView =
  | ({ type: 'snapshot' } & ViewState)
  | { type: 'status'; status: ServerStatus }
  | { type: 'appearance'; appearance: Appearance }
  | { type: 'itemAdd'; item: ThreadItem }
  | { type: 'itemUpdate'; item: ThreadItem }
  | { type: 'itemDelta'; id: string; delta: string }
  | { type: 'itemRemove'; id: string }
  | { type: 'busy'; busy: boolean }
  /** another chat is open: an earlier one with its items, or a new one without any */
  | { type: 'chat'; items: ThreadItem[] }
  | { type: 'pins'; pins: Pin[] }
  | { type: 'auto'; auto: boolean }
  | { type: 'skills'; skills: SkillEntry[] }
  | { type: 'brains'; brains: SkillEntry[] }
  | { type: 'mode'; mode: Mode }
  | { type: 'toolsNotes'; notes: Partial<Record<Mode, string>> }
  | { type: 'context'; context?: ContextInfo }
  | { type: 'records'; records: RecordsInfo }
  | { type: 'attachments'; files: Attachment[] }
  /** a picture that has to be smaller, or a PNG or JPEG: the page can do that, Node.js can't. It answers with `converted` */
  | { type: 'convert'; id: string; data: Uint8Array; limits: PictureLimits };

/** What the session tells the views: every message except the ones the view builds itself. */
export type SessionEvent = Exclude<HostToView, { type: 'snapshot' | 'appearance' | 'convert' }>;

/** How large a picture may be. Above `maxBytes` it becomes a JPEG. */
export interface PictureLimits {
  maxSide: number;
  maxPixels: number;
  maxBytes: number;
}

/** A picture as the page made it. */
export interface Converted {
  mime: 'image/png' | 'image/jpeg';
  data: Uint8Array;
  width: number;
  height: number;
}

export type ViewToHost =
  | { type: 'ready' }
  | { type: 'send'; text: string; mode: Mode }
  | { type: 'stop' }
  | { type: 'retry'; mode: Mode }
  | { type: 'newChat' }
  /** the list of earlier chats, to open one */
  | { type: 'showHistory' }
  /** the header's picker, for the model that answers in this mode */
  | { type: 'selectModel'; mode: Mode }
  | { type: 'findServer' }
  | { type: 'addServer' }
  | { type: 'setApiKey' }
  | { type: 'openSettings' }
  /** the file with the API templates */
  | { type: 'editTemplates' }
  | { type: 'copy'; text: string }
  | { type: 'openLink'; url: string }
  | { type: 'decide'; id: string; choice: string; text?: string }
  | { type: 'undo'; id: string }
  /** all changes since the latest message */
  | { type: 'undoAll' }
  | { type: 'openDiff'; id: string }
  | { type: 'openFile'; path: string }
  | { type: 'setAuto'; auto: boolean }
  /** the slash menu opened: read the skills again */
  | { type: 'listSkills' }
  /** "@" was typed: the second brains for its menu */
  | { type: 'listBrains' }
  | { type: 'openSkillsFolder' }
  /** a name in the list of /skills: open the mode's or the skill's instructions */
  | { type: 'openInstructions'; name: string }
  | { type: 'pickFiles' }
  | { type: 'unpin'; path: string }
  | { type: 'showFocus' }
  /** files and folders dropped on the chat; the host pins those inside the workspace */
  | { type: 'drop'; uris: string[]; paths: string[] }
  /** files pasted into the chat, or dropped on it from the file manager. A page gets no paths from there, only what the files hold. It leaves out what is too large */
  | { type: 'attach'; files: { name: string; size: number; data?: Uint8Array }[]; pasted: boolean }
  | { type: 'pickAttachments' }
  /** takes one out of the message field again */
  | { type: 'detach'; id: string }
  /** the answer to `convert`: no picture when the page can't read it either */
  | { type: 'converted'; id: string; picture?: Converted }
  /** this chat's transcript, or the last one while the chat is empty */
  | { type: 'openTranscript' }
  | { type: 'createHandoff' }
  | { type: 'compact' }
  /** an error in the page's own code, for the problem log */
  | { type: 'problem'; error: { name?: string; message?: string; stack?: string } };
