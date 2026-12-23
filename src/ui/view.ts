import * as vscode from 'vscode';
import { ChatSession, SessionEvents } from '../chat/session';
import { readAppearance } from '../settings';
import { renderHtml } from './html';
import { HostToView, Mode, Pin, ServerStatus, ThreadItem, ViewToHost } from './protocol';

export interface ViewActions {
  selectModel(): Promise<void>;
  addServer(): Promise<void>;
  setApiKey(): Promise<void>;
  openSettings(): Promise<void>;
  openLink(url: string): Promise<void>;
  openDiff(id: string): Promise<void>;
  openFile(path: string): Promise<void>;
  pickFiles(): Promise<void>;
  showFocus(): Promise<void>;
  /** after a card decision, e.g. to close the diff editor of that change */
  decided(id: string): void;
}

const MODES: readonly Mode[] = ['ask', 'plan', 'build'];

function asMode(value: unknown): Mode {
  return MODES.includes(value as Mode) ? (value as Mode) : 'ask';
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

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
          items: this.session.items,
          appearance: readAppearance(),
          busy: this.session.busy,
          pins: this.session.pinList,
          auto: this.session.auto,
          toolsNotes: this.session.toolsNotes(),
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
      case 'addServer':
        void this.actions.addServer();
        break;
      case 'setApiKey':
        void this.actions.setApiKey();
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
      case 'decide': {
        const id = str(m.id);
        const choice = str(m.choice);
        if (id && choice && this.session.decide(id, choice, str(m.text))) this.actions.decided(id);
        break;
      }
      case 'undo':
        if (str(m.id)) void this.session.undo(m.id);
        break;
      case 'openDiff':
        if (str(m.id)) void this.actions.openDiff(m.id);
        break;
      case 'openFile':
        if (str(m.path)) void this.actions.openFile(m.path);
        break;
      case 'setAuto':
        this.session.setAuto(m.auto === true);
        break;
      case 'pickFiles':
        void this.actions.pickFiles();
        break;
      case 'unpin':
        if (str(m.path)) this.session.removePin(m.path);
        break;
      case 'showFocus':
        void this.actions.showFocus();
        break;
    }
  }

  // SessionEvents

  status(status: ServerStatus): void {
    this.post({ type: 'status', status });
  }
  itemAdd(item: ThreadItem): void {
    this.post({ type: 'itemAdd', item });
  }
  itemUpdate(item: ThreadItem): void {
    this.post({ type: 'itemUpdate', item });
  }
  itemDelta(id: string, delta: string): void {
    this.post({ type: 'itemDelta', id, delta });
  }
  itemRemove(id: string): void {
    this.post({ type: 'itemRemove', id });
  }
  busy(busy: boolean): void {
    this.post({ type: 'busy', busy });
  }
  cleared(): void {
    this.post({ type: 'cleared' });
  }
  pins(pins: Pin[]): void {
    this.post({ type: 'pins', pins });
  }
  auto(auto: boolean): void {
    this.post({ type: 'auto', auto });
  }
  mode(mode: Mode): void {
    this.post({ type: 'mode', mode });
  }
  toolsNotes(notes: Partial<Record<Mode, string>>): void {
    this.post({ type: 'toolsNotes', notes });
  }
}
