import * as vscode from 'vscode';
import { ChatSession, SessionEvents } from '../chat/session';
import { readAppearance } from '../settings';
import { renderHtml } from './html';
import { ChatMessageView, HostToView, MessageStatus, Mode, ServerStatus, ViewToHost } from './protocol';

export interface ViewActions {
  selectModel(): Promise<void>;
  openSettings(): Promise<void>;
  openLink(url: string): Promise<void>;
}

const MODES: readonly Mode[] = ['ask', 'plan', 'build'];

function asMode(value: unknown): Mode {
  return MODES.includes(value as Mode) ? (value as Mode) : 'ask';
}

/** The sidebar chat. Forwards session events to the webview and webview actions to the session. */
export class ChatView implements vscode.WebviewViewProvider, SessionEvents {
  static readonly viewId = 'automcode.chat';
  private view?: vscode.WebviewView;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly session: ChatSession,
    private readonly actions: ViewActions,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist'), vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = renderHtml(view.webview, this.extensionUri, readAppearance());
    view.webview.onDidReceiveMessage((m: ViewToHost) => this.handle(m));
    view.onDidDispose(() => {
      this.view = undefined;
    });
  }

  postAppearance(): void {
    this.post({ type: 'appearance', appearance: readAppearance() });
  }

  private post(message: HostToView): void {
    if (this.view) void this.view.webview.postMessage(message);
  }

  private handle(m: ViewToHost): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'ready':
        this.post({
          type: 'snapshot',
          status: this.session.status,
          messages: this.session.messages,
          appearance: readAppearance(),
          busy: this.session.busy,
        });
        break;
      case 'send':
        if (typeof m.text === 'string') void this.session.send(m.text, asMode(m.mode));
        break;
      case 'retry':
        void this.session.retry(asMode(m.mode));
        break;
      case 'stop':
        this.session.stop();
        break;
      case 'newChat':
        this.session.newChat();
        break;
      case 'selectModel':
        void this.actions.selectModel();
        break;
      case 'findServer':
        void this.session.findServer();
        break;
      case 'openSettings':
        void this.actions.openSettings();
        break;
      case 'copy':
        if (typeof m.text === 'string') void vscode.env.clipboard.writeText(m.text);
        break;
      case 'openLink':
        if (typeof m.url === 'string') void this.actions.openLink(m.url);
        break;
    }
  }

  // SessionEvents

  status(status: ServerStatus): void {
    this.post({ type: 'status', status });
  }
  messageStart(message: ChatMessageView): void {
    this.post({ type: 'messageStart', message });
  }
  messageDelta(id: string, delta: string): void {
    this.post({ type: 'messageDelta', id, delta });
  }
  messageEnd(id: string, status: MessageStatus, error?: string, note?: string): void {
    this.post({ type: 'messageEnd', id, status, error, note });
  }
  messageRemoved(id: string): void {
    this.post({ type: 'messageRemoved', id });
  }
  busy(busy: boolean): void {
    this.post({ type: 'busy', busy });
  }
  cleared(): void {
    this.post({ type: 'cleared' });
  }
}
