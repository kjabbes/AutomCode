import { type Mode, MODE_LABEL, type ModelRoute, type Pin, type ServerStatus } from '../../src/shared/protocol';
import { h, setHidden } from '../dom';
import { icon } from '../icons';

/** The route of the mode; a status without routes (no model) still names its server. */
function routeOf(s: ServerStatus, mode: Mode): (Partial<ModelRoute> & { model?: string }) | undefined {
  if (s.state !== 'connected') return undefined;
  return s.routes?.[mode] ?? { server: s.server, host: s.host, kind: s.kind, flavor: s.flavor, model: s.model };
}

export interface HeaderActions {
  onStatus(): void;
  onNewChat(): void;
  onHistory(): void;
  onFocus(): void;
  onTranscript(): void;
  onHandoff(): void;
}

/** What the Transcript and Handoff buttons depend on. */
export interface ChatState {
  /** nothing in the thread yet: the buttons hide, the welcome view offers the last transcript */
  empty: boolean;
  busy: boolean;
  /** the chat's transcript file exists */
  transcript: boolean;
}

/** Slim header: connection status (opens the model picker), the focus badge, Transcript, Handoff, Chat history and New chat. */
export function createHeader(actions: HeaderActions) {
  const dot = h('span', { class: 'dot' });
  const globe = icon('globe', 'globe');
  const label = h('span', { class: 'status-label' });
  const model = h('span', { class: 'status-model' });
  const text = h('span', { class: 'status-text' }, label, model);
  const status = h(
    'button',
    { class: 'status', type: 'button', onclick: () => actions.onStatus() },
    dot,
    globe,
    text,
    icon('chevronDown', 'chev'),
  );
  const focusText = h('span', { class: 'focus-text' });
  const focus = h('button', { class: 'focus-badge', type: 'button', onclick: () => actions.onFocus() }, icon('pin'), focusText);
  const newChat = h(
    'button',
    { class: 'icon-btn', type: 'button', title: 'New chat', 'aria-label': 'New chat', onclick: () => actions.onNewChat() },
    icon('plus'),
  );
  const history = h(
    'button',
    { class: 'icon-btn', type: 'button', title: 'Chat history', 'aria-label': 'Chat history', onclick: () => actions.onHistory() },
    icon('history'),
  );
  const transcript = h(
    'button',
    { class: 'icon-btn', type: 'button', title: 'Open the transcript of this chat', 'aria-label': 'Open the transcript', onclick: () => actions.onTranscript() },
    icon('transcript'),
  );
  const handoff = h(
    'button',
    { class: 'icon-btn', type: 'button', 'aria-label': 'Create a handoff document', onclick: () => actions.onHandoff() },
    icon('handoff'),
  );
  const el = h('header', { class: 'hdr' }, status, h('div', { class: 'hdr-actions' }, focus, transcript, handoff, history, newChat));

  /** Transcript and Handoff need a chat; a handoff waits for the reply to finish. */
  function setChat(c: ChatState): void {
    setHidden(transcript, c.empty);
    setHidden(handoff, c.empty);
    transcript.disabled = !c.transcript;
    handoff.disabled = c.busy || !c.transcript;
    handoff.title = c.busy
      ? 'Create a handoff once the reply is finished'
      : 'Create a handoff document: goal, approach, what was done, decisions and open points, for the next session';
  }

  /** Shows the server and model of the current mode; the Remote marker stays while a public host is in use. */
  function update(s: ServerStatus, mode: Mode): void {
    const r = routeOf(s, mode);
    const remote = r?.kind === 'remote';
    status.classList.toggle('remote', remote);
    dot.className = 'dot';
    setHidden(globe, !remote);
    setHidden(dot, remote);
    model.textContent = '';

    if (s.state === 'searching') {
      dot.classList.add('pulse');
      label.textContent = 'Looking for a server…';
      status.title = 'Searching for an LLM server';
    } else if (s.state === 'offline' || !r) {
      label.textContent = 'No server';
      status.title = 'No LLM server found. Click to search again or open the settings.';
    } else {
      const kind = r.kind === 'lan' ? 'LAN' : 'Local';
      // with several servers the name tells them apart, unless it only repeats the kind ("local")
      const several = (s.servers?.total ?? 1) > 1;
      const name = several && r.server && r.server.toLowerCase() !== kind.toLowerCase() ? `${r.server} · ` : '';
      dot.classList.add(r.model && !r.note ? 'ok' : 'warn');
      label.textContent = remote ? `Remote · ${r.host ?? ''} · ` : `${kind} · ${name}`;
      model.textContent = r.model ?? 'no model';
      const where = [r.server && r.server !== r.host ? r.server : '', r.host, r.flavor].filter(Boolean).join(', ');
      status.title = [
        `${MODE_LABEL[mode]}: ${r.model ?? 'no model'} on ${where}.`,
        r.routed ? `${MODE_LABEL[mode]} mode has its own model (automcode.models).` : '',
        r.note ?? '',
        remote ? 'This server is outside your network.' : '',
        'Click to change the model.',
      ]
        .filter(Boolean)
        .join(' ');
    }
    status.setAttribute('aria-label', `${label.textContent}${model.textContent}. Choose a model.`);
  }

  /** "src/ +1": what is pinned; hidden while nothing is. */
  function setPins(pins: Pin[]): void {
    setHidden(focus, pins.length === 0);
    if (pins.length === 0) return;
    focusText.textContent = pins.length > 1 ? `${pins[0].label} +${pins.length - 1}` : pins[0].label;
    const names = pins.map((p) => p.label).join(', ');
    const what = pins.some((p) => p.kind === 'folder')
      ? `Focus: ${names}. AutomCode works here without asking for access.`
      : `Pinned: ${names}. The model gets this text with every message. The focus is the whole project.`;
    focus.title = `${what} Click to change it.`;
    focus.setAttribute('aria-label', `${what} Change the focus.`);
  }

  setPins([]);
  setChat({ empty: true, busy: false, transcript: false });
  return { el, update, setPins, setChat };
}
