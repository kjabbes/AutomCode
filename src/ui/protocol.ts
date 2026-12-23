/**
 * Messages between the extension host and the chat webview. Imported by both sides,
 * so this file must not import anything.
 */

export type Mode = 'ask' | 'plan' | 'build';
export type EndpointKind = 'loopback' | 'lan' | 'remote';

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

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status: MessageStatus;
  mode?: Mode;
  error?: string;
  note?: string;
}

export interface Appearance {
  look: 'claude' | 'vscode';
  font: 'sans' | 'serif';
}

export type HostToView =
  | { type: 'snapshot'; status: ServerStatus; messages: ChatMessageView[]; appearance: Appearance; busy: boolean }
  | { type: 'status'; status: ServerStatus }
  | { type: 'appearance'; appearance: Appearance }
  | { type: 'messageStart'; message: ChatMessageView }
  | { type: 'messageDelta'; id: string; delta: string }
  | { type: 'messageEnd'; id: string; status: MessageStatus; error?: string; note?: string }
  | { type: 'messageRemoved'; id: string }
  | { type: 'busy'; busy: boolean }
  | { type: 'cleared' };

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
  | { type: 'openLink'; url: string };
