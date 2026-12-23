import type { Appearance, ChatMessageView, HostToView, Mode, ServerStatus, ViewToHost } from '../src/ui/protocol';
import { Composer } from './components/composer';
import { createHeader } from './components/header';
import { Thread } from './components/thread';
import { createWelcome } from './components/welcome';
import { h, setHidden } from './dom';

/** What survives the view being hidden and shown again (the host keeps the messages). */
interface UiState {
  mode: Mode;
  auto: boolean;
  draft: string;
}

const vscode = acquireVsCodeApi<UiState>();
const saved = vscode.getState();
const ui: UiState = {
  mode: saved?.mode ?? 'ask',
  auto: saved?.auto ?? false,
  draft: saved?.draft ?? '',
};
let status: ServerStatus = { state: 'searching' };
let busy = false;

const post = (message: ViewToHost): void => vscode.postMessage(message);
const persist = (): void => vscode.setState(ui);

const scroller = h('div', { class: 'scroll' });
let stickToBottom = true;
scroller.addEventListener('scroll', () => {
  stickToBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
});
const keepBottom = (): void => {
  if (stickToBottom) scroller.scrollTop = scroller.scrollHeight;
};

const header = createHeader({
  onStatus: () => post(status.state === 'offline' ? { type: 'findServer' } : { type: 'selectModel' }),
  onNewChat: () => post({ type: 'newChat' }),
});

const composer = new Composer({
  onSend: (text) => {
    stickToBottom = true;
    post({ type: 'send', text, mode: ui.mode });
  },
  onStop: () => post({ type: 'stop' }),
  onMode: (mode) => {
    ui.mode = mode;
    persist();
  },
  onAuto: (auto) => {
    ui.auto = auto;
    persist();
  },
  onDraft: (draft) => {
    ui.draft = draft;
    persist();
  },
});

const thread = new Thread({
  onRetry: () => post({ type: 'retry', mode: ui.mode }),
  onCopy: (text) => post({ type: 'copy', text }),
  onLink: (url) => post({ type: 'openLink', url }),
  onRendered: keepBottom,
});

const welcome = createWelcome({
  onQuick: (mode, prefill) => composer.prefill(mode, prefill),
  onFindServer: () => post({ type: 'findServer' }),
  onOpenSettings: () => post({ type: 'openSettings' }),
  onSelectModel: () => post({ type: 'selectModel' }),
});

scroller.append(welcome.el, thread.el);
document.getElementById('app')?.append(header.el, scroller, composer.el);

composer.setMode(ui.mode, false);
composer.setAuto(ui.auto, false);
composer.setDraft(ui.draft);

function showWelcomeIfEmpty(): void {
  setHidden(welcome.el, !thread.isEmpty);
  setHidden(thread.el, thread.isEmpty);
}

function applyStatus(next: ServerStatus): void {
  status = next;
  header.update(next);
  welcome.update(next);
  composer.setReady(next.state === 'connected' && Boolean(next.model));
}

function applyAppearance(a: Appearance): void {
  document.body.dataset.look = a.look;
  document.body.dataset.font = a.font;
}

function setMessages(messages: ChatMessageView[]): void {
  thread.set(messages);
  showWelcomeIfEmpty();
}

window.addEventListener('message', (event: MessageEvent<HostToView>) => {
  const m = event.data;
  switch (m.type) {
    case 'snapshot':
      applyAppearance(m.appearance);
      applyStatus(m.status);
      setMessages(m.messages);
      busy = m.busy;
      composer.setBusy(m.busy);
      stickToBottom = true;
      keepBottom();
      break;
    case 'status':
      applyStatus(m.status);
      break;
    case 'appearance':
      applyAppearance(m.appearance);
      break;
    case 'messageStart':
      thread.add(m.message);
      showWelcomeIfEmpty();
      break;
    case 'messageDelta':
      thread.delta(m.id, m.delta);
      break;
    case 'messageEnd':
      thread.end(m.id, m.status, m.error, m.note);
      break;
    case 'messageRemoved':
      thread.remove(m.id);
      showWelcomeIfEmpty();
      break;
    case 'busy':
      busy = m.busy;
      composer.setBusy(m.busy);
      break;
    case 'cleared':
      thread.clear();
      showWelcomeIfEmpty();
      composer.focus();
      break;
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && busy) post({ type: 'stop' });
});

showWelcomeIfEmpty();
applyStatus(status);
post({ type: 'ready' });
composer.focus();
