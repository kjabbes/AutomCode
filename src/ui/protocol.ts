/**
 * Messages between the extension host and the chat webview. Imported by both sides,
 * so this file must not import anything.
 */

export type Mode = 'ask' | 'plan' | 'build';
export type EndpointKind = 'loopback' | 'lan' | 'remote';

export type ToolName =
  | 'read_file'
  | 'list_files'
  | 'search_code'
  | 'ask_user'
  | 'replace_in_file'
  | 'write_file'
  | 'delete_file'
  | 'run_command';

export interface ServerStatus {
  state: 'searching' | 'connected' | 'offline';
  kind?: EndpointKind;
  /** host[:port] of the server */
  host?: string;
  /** ollama | lmstudio | llamacpp | openai | anthropic */
  flavor?: string;
  model?: string;
  /** number of usable (local) models */
  modelCount?: number;
  /** cloud models the server offers that AutomCode refuses */
  blockedCount?: number;
  /** base URLs that were probed (offline state) */
  probed?: string[];
  /** a problem to show, e.g. why discovery failed or why no model is usable */
  problem?: string;
}

export type MessageStatus = 'streaming' | 'done' | 'stopped' | 'error';

export interface UserItem {
  kind: 'user';
  id: string;
  text: string;
  mode: Mode;
}

export interface AssistantItem {
  kind: 'assistant';
  id: string;
  text: string;
  status: MessageStatus;
  mode: Mode;
  error?: string;
  note?: string;
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'gap';
  text: string;
}

/** What a tool waits for. The webview shows it as a card under the tool row. */
export type Approval =
  | { type: 'edit'; path: string; isNew: boolean; added: number; removed: number; diff: DiffLine[] }
  | { type: 'delete'; path: string; lines: number }
  | { type: 'command'; command: string; cwd: string; reason: string }
  | { type: 'outside'; path: string; outsideWorkspace: boolean }
  | { type: 'sensitive'; path: string }
  | { type: 'unsaved'; path: string }
  | { type: 'question'; question: string; options: string[]; recommended?: string };

/** The choices each card offers; the host accepts nothing else. */
export const CHOICES = {
  edit: ['apply', 'reject'],
  delete: ['delete', 'keep'],
  command: ['run', 'reject'],
  outside: ['once', 'add', 'deny'],
  sensitive: ['send', 'skip'],
  unsaved: ['save', 'cancel'],
  question: ['answer'],
  plan: ['build', 'keep'],
  pause: ['continue', 'stop'],
} as const;

export type ToolState = 'running' | 'waiting' | 'done' | 'error' | 'rejected' | 'stopped' | 'undone';

export interface ToolItem {
  kind: 'tool';
  id: string;
  /** 'unknown' for a call AutomCode couldn't make sense of */
  tool: ToolName | 'unknown';
  /** "Read src/app.ts" */
  title: string;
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
}

export interface CardItem {
  kind: 'card';
  id: string;
  card: 'plan' | 'pause';
  text?: string;
  state: 'open' | 'closed';
  choice?: string;
}

/** A quiet line from AutomCode itself, e.g. "Undid the change to src/a.ts." */
export interface NoticeItem {
  kind: 'notice';
  id: string;
  text: string;
}

export type ThreadItem = UserItem | AssistantItem | ToolItem | CardItem | NoticeItem;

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
}

export interface ViewState {
  status: ServerStatus;
  items: ThreadItem[];
  appearance: Appearance;
  busy: boolean;
  pins: Pin[];
  auto: boolean;
  /** why tools are off or limited, if they are */
  toolsNote?: string;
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
  | { type: 'cleared' }
  | { type: 'pins'; pins: Pin[] }
  | { type: 'auto'; auto: boolean }
  | { type: 'mode'; mode: Mode }
  | { type: 'toolsNote'; note?: string };

export type ViewToHost =
  | { type: 'ready' }
  | { type: 'send'; text: string; mode: Mode }
  | { type: 'stop' }
  | { type: 'retry'; mode: Mode }
  | { type: 'newChat' }
  | { type: 'selectModel' }
  | { type: 'findServer' }
  | { type: 'openSettings' }
  | { type: 'copy'; text: string }
  | { type: 'openLink'; url: string }
  | { type: 'decide'; id: string; choice: string; text?: string }
  | { type: 'undo'; id: string }
  | { type: 'openDiff'; id: string }
  | { type: 'openFile'; path: string }
  | { type: 'setAuto'; auto: boolean }
  | { type: 'pickFiles' }
  | { type: 'unpin'; path: string }
  | { type: 'showFocus' };
