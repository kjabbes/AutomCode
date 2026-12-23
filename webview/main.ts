import type { Appearance, HostToView, Mode, Pin, RecordsInfo, ServerStatus, ViewToHost } from '../src/ui/protocol';
import { Composer } from './components/composer';
import { createContextLine } from './components/contextLine';
import { createDropZone } from './components/dropZone';
import { createHeader } from './components/header';
import { Thread } from './components/thread';
import { createWelcome } from './components/welcome';
import { h, setHidden } from './dom';

/** What survives the view being hidden and shown again (the host keeps the thread, pins and Auto). */
interface UiState {
  mode: Mode;
  draft: string;
}

const MODES: readonly Mode[] = ['ask', 'plan', 'build', 'diag'];

const vscode = acquireVsCodeApi<UiState>();
const saved = vscode.getState();
const ui: UiState = {
  mode: saved && MODES.includes(saved.mode) ? saved.mode : 'ask',
  draft: typeof saved?.draft === 'string' ? saved.draft : '',
};
let status: ServerStatus = { state: 'searching' };
let busy = false;
/** why tools are off or limited, per mode */
let toolsNotes: Partial<Record<Mode, string>> = {};
let records: RecordsInfo = { transcript: false, last: false };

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
  onFocus: () => post({ type: 'showFocus' }),
  onTranscript: () => post({ type: 'openTranscript' }),
  onHandoff: () => post({ type: 'createHandoff' }),
});

const contextLine = createContextLine({ onCompact: () => post({ type: 'compact' }) });

const composer = new Composer({
  onSend: (text) => {
    stickToBottom = true;
    post({ type: 'send', text, mode: ui.mode });
  },
  onStop: () => post({ type: 'stop' }),
  onMode: (mode) => {
    ui.mode = mode;
    persist();
    // each mode can have its own model, so the header and the tools note follow the mode
    header.update(status, mode);
    composer.setNote(toolsNotes[mode]);
  },
  onAuto: (auto) => post({ type: 'setAuto', auto }),
  onSkills: (on) => post({ type: 'setSkills', on }),
  onUnpinSkill: (name) => post({ type: 'unpinSkill', name }),
  onDraft: (draft) => {
    ui.draft = draft;
    persist();
  },
  onPick: () => post({ type: 'pickFiles' }),
  onUnpin: (path) => post({ type: 'unpin', path }),
  onOpenPin: (path) => post({ type: 'openFile', path }),
});

const thread = new Thread({
  onRetry: () => post({ type: 'retry', mode: ui.mode }),
  onCopy: (text) => post({ type: 'copy', text }),
  onLink: (url) => post({ type: 'openLink', url }),
  onDecide: (id, choice, text) => post({ type: 'decide', id, choice, text }),
  onUndo: (id) => post({ type: 'undo', id }),
  onOpenDiff: (id) => post({ type: 'openDiff', id }),
  onOpenFile: (path) => post({ type: 'openFile', path }),
  onRendered: keepBottom,
});

const welcome = createWelcome({
  onQuick: (mode, prefill) => composer.prefill(mode, prefill),
  onPick: () => post({ type: 'pickFiles' }),
  onFindServer: () => post({ type: 'findServer' }),
  onAddServer: () => post({ type: 'addServer' }),
  onSetApiKey: () => post({ type: 'setApiKey' }),
  onOpenSettings: () => post({ type: 'openSettings' }),
  onSelectModel: () => post({ type: 'selectModel' }),
  onOpenTranscript: () => post({ type: 'openTranscript' }),
});

const dropZone = createDropZone((items) => post({ type: 'drop', uris: items.uris, paths: items.paths }));

scroller.append(welcome.el, thread.el);
document.getElementById('app')?.append(header.el, scroller, contextLine.el, composer.el);
document.body.append(dropZone);

composer.setMode(ui.mode, false);
composer.setDraft(ui.draft);

function showWelcomeIfEmpty(): void {
  setHidden(welcome.el, !thread.isEmpty);
  setHidden(thread.el, thread.isEmpty);
  applyChatState();
}

function applyChatState(): void {
  header.setChat({ empty: thread.isEmpty, busy, transcript: records.transcript });
}

function applyRecords(next: RecordsInfo): void {
  records = next;
  welcome.setRecords(next);
  applyChatState();
}

function applyStatus(next: ServerStatus): void {
  status = next;
  header.update(next, ui.mode);
  welcome.update(next);
  // offline or without a model, a message still goes: the chat looks for the server again and says what's wrong
  composer.setReady(next.state !== 'searching');
}

function applyToolsNotes(notes: Partial<Record<Mode, string>>): void {
  toolsNotes = notes;
  composer.setNote(notes[ui.mode]);
}

function applyAppearance(a: Appearance): void {
  document.body.dataset.look = a.look;
  document.body.dataset.font = a.font;
}

function applyBusy(next: boolean): void {
  busy = next;
  composer.setBusy(next);
  thread.setBusy(next);
  contextLine.setBusy(next);
  applyChatState();
}

function applyPins(pins: Pin[]): void {
  composer.setPins(pins);
  header.setPins(pins);
}

window.addEventListener('message', (event: MessageEvent<HostToView>) => {
  const m = event.data;
  switch (m.type) {
    case 'snapshot':
      applyAppearance(m.appearance);
      applyStatus(m.status);
      thread.set(m.items);
      showWelcomeIfEmpty();
      applyBusy(m.busy);
      applyPins(m.pins);
      composer.setAuto(m.auto);
      composer.setSkills(m.skills);
      composer.setSkillPins(m.skillPins);
      applyToolsNotes(m.toolsNotes ?? {});
      contextLine.set(m.context);
      applyRecords(m.records ?? { transcript: false, last: false });
      stickToBottom = true;
      keepBottom();
      break;
    case 'status':
      applyStatus(m.status);
      break;
    case 'appearance':
      applyAppearance(m.appearance);
      break;
    case 'itemAdd':
      thread.add(m.item);
      showWelcomeIfEmpty();
      break;
    case 'itemUpdate':
      thread.update(m.item);
      showWelcomeIfEmpty();
      break;
    case 'itemDelta':
      thread.delta(m.id, m.delta);
      break;
    case 'itemRemove':
      thread.remove(m.id);
      showWelcomeIfEmpty();
      break;
    case 'busy':
      applyBusy(m.busy);
      break;
    case 'cleared':
      thread.clear();
      showWelcomeIfEmpty();
      composer.focus();
      break;
    case 'pins':
      applyPins(m.pins);
      break;
    case 'auto':
      composer.setAuto(m.auto);
      break;
    case 'skills':
      composer.setSkills(m.on);
      composer.setSkillPins(m.pins);
      break;
    case 'mode':
      composer.setMode(m.mode, true);
      break;
    case 'toolsNotes':
      applyToolsNotes(m.notes);
      break;
    case 'context':
      contextLine.set(m.context);
      break;
    case 'records':
      applyRecords(m.records);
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
