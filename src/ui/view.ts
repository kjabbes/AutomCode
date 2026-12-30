import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ChatSession } from '../chat/session';
import type { Where } from '../problems';
import type { Picture } from '../providers/types';
import { readAppearance } from '../settings';
import type { DroppedItems } from '../shared/dropData';
import { HostToView, Mode, MODES, PictureLimits, ViewToHost } from '../shared/protocol';
import { asDroppedItems, asFiles, asPicture } from './drops';
import { renderHtml } from './html';

export interface ViewActions {
  selectModel(mode: Mode): Promise<void>;
  addServer(): Promise<void>;
  setApiKey(): Promise<void>;
  openSettings(): Promise<void>;
  /** the file with the API templates, in an editor */
  editTemplates(): Promise<void>;
  openLink(url: string): Promise<void>;
  openDiff(id: string): Promise<void>;
  openFile(path: string): Promise<void>;
  pickFiles(): Promise<void>;
  showFocus(): Promise<void>;
  /** files and folders dropped on the chat, as the webview read them: not yet checked */
  drop(items: DroppedItems): Promise<void>;
  /** a dialog for files that go with the next message */
  pickAttachments(): Promise<void>;
  /** after a card decision, e.g. to close the diff editor of that change */
  decided(id: string): void;
  /** the list of earlier chats, to open one */
  showHistory(): Promise<void>;
  openTranscript(): Promise<void>;
  createHandoff(): Promise<void>;
  /** the instructions of a mode or a skill, by its name */
  openInstructions(name: string): Promise<void>;
  openSkillsFolder(): Promise<void>;
  /** an error for the problem log; what the page sends isn't checked yet */
  problem(where: Where, error: unknown): void;
}

function asMode(value: unknown): Mode {
  return MODES.includes(value as Mode) ? (value as Mode) : 'ask';
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A picture is converted in a fraction of a second. A page that doesn't answer for so long (ms) has a problem. */
const CONVERT_MS = 10_000;

/**
 * The chat. Forwards session events to the webview and webview actions to the session. One provider
 * serves both chat views: package.json shows the one for the Primary or the Secondary Side Bar,
 * following automcode.location, and a view that was open before a move may still be alive.
 */
export class ChatView implements vscode.WebviewViewProvider {
  static readonly viewIds = { primarySideBar: 'automcode.chat', secondarySideBar: 'automcode.chatSecondary' } as const;
  /**
   * Stands in for the chat in the Activity Bar's container while the chat is in the Secondary Side Bar,
   * so the AutomCode icon stays: VS Code hides an extension's container once none of its views shows.
   */
  static readonly launcherId = 'automcode.launcher';
  private readonly views = new Map<string, vscode.WebviewView>();
  /** the pictures that a page is converting */
  private readonly converting = new Map<string, (made?: { picture?: Picture }) => void>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly session: ChatSession,
    private readonly actions: ViewActions,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.views.set(view.viewType, view);
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    view.webview.html = renderHtml(view.webview, this.extensionUri, readAppearance());
    view.webview.onDidReceiveMessage((m: ViewToHost) => {
      try {
        this.handle(m, view);
      } catch (e) {
        this.actions.problem('page message', e);
        throw e;
      }
    });
    view.onDidDispose(() => {
      if (this.views.get(view.viewType) === view) this.views.delete(view.viewType);
    });
  }

  /** True when the chat view with this ID is on screen. */
  isShown(viewId: string): boolean {
    return this.views.get(viewId)?.visible === true;
  }

  /** The number at the icon of the chat; undefined takes it away. VS Code 1.106 keeps the old one then, and shows none for a 0. */
  set badge(badge: vscode.ViewBadge | undefined) {
    for (const view of this.views.values()) view.badge = badge ?? { value: 0, tooltip: '' };
  }

  postAppearance(): void {
    this.post({ type: 'appearance', appearance: readAppearance() });
  }

  /** Sends a message to every open chat view; the session's events come through here. */
  post(message: HostToView): void {
    for (const view of this.views.values()) void view.webview.postMessage(message);
  }

  /** Has the page convert a picture, or make it smaller, because Node.js can't. Undefined when no page is in view to do it. */
  convert(data: Buffer, limits: PictureLimits): Promise<{ picture?: Picture } | undefined> {
    const view = [...this.views.values()].find((v) => v.visible);
    if (!view) return Promise.resolve(undefined);
    const id = randomUUID();
    return new Promise((resolve) => {
      const finish = (made?: { picture?: Picture }): void => {
        clearTimeout(timer);
        this.converting.delete(id);
        resolve(made);
      };
      const timer = setTimeout(finish, CONVERT_MS);
      this.converting.set(id, finish);
      // a copy, because VS Code would send a Buffer as a list of numbers
      const message: HostToView = { type: 'convert', id, data: new Uint8Array(data), limits };
      void view.webview.postMessage(message).then((sent) => sent || finish());
    });
  }

  private handle(m: ViewToHost, from: vscode.WebviewView): void {
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'ready':
        void from.webview.postMessage({
          type: 'snapshot',
          status: this.session.status,
          items: this.session.items,
          appearance: readAppearance(),
          busy: this.session.busy,
          pins: this.session.pinList,
          auto: this.session.auto,
          skills: this.session.skillList,
          toolsNotes: this.session.toolsNotes(),
          context: this.session.context,
          records: this.session.records,
          attachments: this.session.attachments,
        } satisfies HostToView);
        void this.session.listSkills();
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
      case 'showHistory':
        void this.actions.showHistory();
        break;
      case 'selectModel':
        void this.actions.selectModel(asMode(m.mode));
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
      case 'editTemplates':
        void this.actions.editTemplates();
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
      case 'undoAll':
        void this.session.undoAll();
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
      case 'listSkills':
        void this.session.listSkills();
        break;
      case 'listBrains':
        void this.session.listBrains();
        break;
      case 'openSkillsFolder':
        void this.actions.openSkillsFolder();
        break;
      case 'openInstructions':
        if (str(m.name)) void this.actions.openInstructions(m.name);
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
      case 'drop': {
        const items = asDroppedItems(m.uris, m.paths);
        if (items) void this.actions.drop(items);
        break;
      }
      case 'attach':
        this.session.attachData(asFiles(m.files), m.pasted === true);
        break;
      case 'pickAttachments':
        void this.actions.pickAttachments();
        break;
      case 'detach':
        if (str(m.id)) this.session.detach(m.id);
        break;
      case 'converted':
        this.converting.get(str(m.id) ?? '')?.({ picture: asPicture(m.picture) });
        break;
      case 'openTranscript':
        void this.actions.openTranscript();
        break;
      case 'createHandoff':
        void this.actions.createHandoff();
        break;
      case 'compact':
        void this.session.compact();
        break;
      case 'problem':
        this.actions.problem('chat page', m.error);
        break;
    }
  }
}
