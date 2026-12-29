import { type Appearance, type HostToView, latestChanges, MAX_FILE_BYTES, MAX_FILES, type Mode, MODES, type Pin, type RecordsInfo, type ServerStatus, type ViewToHost } from '../src/shared/protocol';
import { Composer } from './components/composer';
import { createContextLine } from './components/contextLine';
import { createDropZone } from './components/dropZone';
import { createHeader } from './components/header';
import { Thread } from './components/thread';
import { createUndoLine } from './components/undoLine';
import { createWelcome } from './components/welcome';
import { h, setHidden } from './dom';
import { convert } from './pictures';

/** What survives the view being hidden and shown again (the host keeps the thread, pins and Auto). */
interface UiState {
  mode: Mode;
  draft: string;
}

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
/** the setting: the text field may show the next step */
let nextStep = true;

const post = (message: ViewToHost): void => vscode.postMessage(message);
/** Errors in this page's own code go into the problem log. */
const report = (e: unknown): void => {
  if (e instanceof Error) post({ type: 'problem', error: { name: e.name, message: e.message, stack: e.stack } });
};
addEventListener('error', (ev) => report(ev.error));
addEventListener('unhandledrejection', (ev) => report(ev.reason));
const persist = (): void => vscode.setState(ui);

/** Hands files to the host, which says why one can't go with the message. What is too large, or a folder, comes without data. */
async function attach(files: File[], pasted: boolean): Promise<void> {
  const read = files.map(async (file, i) => {
    const data = i < MAX_FILES && file.size <= MAX_FILE_BYTES ? await file.arrayBuffer().catch(() => undefined) : undefined;
    return { name: file.name, size: file.size, data: data && new Uint8Array(data) };
  });
  post({ type: 'attach', files: await Promise.all(read), pasted });
}

const scroller = h('div', { class: 'scroll' });
let stickToBottom = true;
/** the height that `stickToBottom` goes by */
let room = 0;
const atEnd = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
scroller.addEventListener('scroll', () => {
  // with less room the end moves away too, although nobody has scrolled
  if (scroller.clientHeight === room) stickToBottom = atEnd();
  showWaiting();
});
/** The end of the chat stays in view, unless the user has scrolled up. The start page stays at its top. */
const keepBottom = (): void => {
  if (stickToBottom && !thread.isEmpty) scroller.scrollTop = scroller.scrollHeight;
  showWaiting();
};
/** Leads to a card that waits further down. The chat itself stays where the user reads. */
const toCard = h('button', { class: 'btn-primary to-card hidden', type: 'button', onclick: () => ((stickToBottom = true), keepBottom()) }, 'Waiting for you ↓');
const showWaiting = (): void => setHidden(toCard, stickToBottom || !thread.atCard);
// files, pins and a long text make the message field taller, and it takes that from the chat
new ResizeObserver(() => {
  room = scroller.clientHeight;
  stickToBottom ||= atEnd();
  keepBottom();
}).observe(scroller);

const header = createHeader({
  onStatus: () => post(status.state === 'offline' ? { type: 'findServer' } : { type: 'selectModel', mode: ui.mode }),
  onNewChat: () => post({ type: 'newChat' }),
  onHistory: () => post({ type: 'showHistory' }),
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
  onListSkills: () => post({ type: 'listSkills' }),
  onListBrains: () => post({ type: 'listBrains' }),
  onDraft: (draft) => {
    ui.draft = draft;
    persist();
  },
  onUnpin: (path) => post({ type: 'unpin', path }),
  onOpenPin: (path) => post({ type: 'openFile', path }),
  onAttach: () => post({ type: 'pickAttachments' }),
  onDetach: (id) => post({ type: 'detach', id }),
});

const thread = new Thread({
  onRetry: () => post({ type: 'retry', mode: ui.mode }),
  onEditTemplates: () => post({ type: 'editTemplates' }),
  onCopy: (text) => post({ type: 'copy', text }),
  onLink: (url) => post({ type: 'openLink', url }),
  onDecide: (id, choice, text) => post({ type: 'decide', id, choice, text }),
  onUndo: (id) => post({ type: 'undo', id }),
  onOpenDiff: (id) => post({ type: 'openDiff', id }),
  onOpenFile: (path) => post({ type: 'openFile', path }),
  onOpenSkillsFolder: () => post({ type: 'openSkillsFolder' }),
  onOpenInstructions: (name) => post({ type: 'openInstructions', name }),
  onRendered: keepBottom,
});

const undoLine = createUndoLine(() => post({ type: 'undoAll' }));

const welcome = createWelcome({
  onQuick: (mode, prefill) => composer.prefill(mode, prefill),
  onPick: () => post({ type: 'pickFiles' }),
  onFindServer: () => post({ type: 'findServer' }),
  onAddServer: () => post({ type: 'addServer' }),
  onSetApiKey: () => post({ type: 'setApiKey' }),
  onOpenSettings: () => post({ type: 'openSettings' }),
  onSelectModel: () => post({ type: 'selectModel', mode: ui.mode }),
  onOpenTranscript: () => post({ type: 'openTranscript' }),
});

const dropZone = createDropZone(
  (items) => post({ type: 'drop', uris: items.uris, paths: items.paths }),
  (files) => void attach(files, false),
);

scroller.append(welcome.el, thread.el, undoLine.el, toCard);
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
  composer.setNext(busy || !nextStep ? undefined : thread.next);
  undoLine.set(busy ? [] : latestChanges(thread.items));
  keepBottom();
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

}

function applyToolsNotes(notes: Partial<Record<Mode, string>>): void {
  toolsNotes = notes;
  composer.setNote(notes[ui.mode]);
}

function applyAppearance(a: Appearance): void {
  document.body.dataset.look = a.look;
  document.body.dataset.font = a.font;
  nextStep = a.nextStep;
  applyChatState();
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
      applyToolsNotes(m.toolsNotes);
      contextLine.set(m.context);
      applyRecords(m.records);
      composer.setFiles(m.attachments);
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
    case 'chat':
      stickToBottom = true; // an earlier chat opens at its end
      thread.set(m.items);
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
      composer.setSkills(m.skills);
      break;
    case 'brains':
      composer.setBrains(m.brains);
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
    case 'attachments':
      composer.setFiles(m.files);
      break;
    case 'convert':
      void convert(m.data, m.limits).then((picture) => post({ type: 'converted', id: m.id, picture }));
      break;
  }
});

document.addEventListener('paste', (ev) => {
  const files = Array.from(ev.clipboardData?.files ?? []);
  const names = files.map((f) => f.name.normalize());
  const text = ev.clipboardData?.getData('text/plain').normalize() ?? '';
  // cells from a spreadsheet come as text and as a picture of them: the text is what the user means. With files, macOS adds only their names
  if (files.length === 0 || text.split(/[\r\n]+/).some((line) => line.trim() && !names.includes(line.trim()))) return;
  ev.preventDefault();
  void attach(files, true);
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && busy) post({ type: 'stop' });
});

showWelcomeIfEmpty();
applyStatus(status);
post({ type: 'ready' });
composer.focus();
