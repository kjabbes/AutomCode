import type { Pin, ServerStatus } from '../../src/ui/protocol';
import { h, setHidden } from '../dom';
import { icon } from '../icons';

export interface HeaderActions {
  onStatus(): void;
  onNewChat(): void;
  onFocus(): void;
}

/** Slim header: connection status (opens the model picker), the focus badge and New chat. */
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
  const el = h('header', { class: 'hdr' }, status, h('div', { class: 'hdr-actions' }, focus, newChat));

  function update(s: ServerStatus): void {
    const remote = s.state === 'connected' && s.kind === 'remote';
    status.classList.toggle('remote', remote);
    setHidden(globe, !remote);
    setHidden(dot, remote);
    dot.className = 'dot';
    model.textContent = '';

    if (s.state === 'searching') {
      dot.classList.add('pulse');
      label.textContent = 'Looking for a server…';
      status.title = 'Searching for an LLM server';
    } else if (s.state === 'offline') {
      label.textContent = 'No server';
      status.title = 'No LLM server found. Click to search again or open the settings.';
    } else if (remote) {
      label.textContent = `Remote · ${s.host ?? ''}`;
      status.title = `${s.model ?? 'No model'} on ${s.host}. This server is outside your network.`;
    } else {
      dot.classList.add(s.model ? 'ok' : 'warn');
      label.textContent = s.kind === 'lan' ? 'LAN · ' : 'Local · ';
      model.textContent = s.model ?? 'no model';
      status.title = `${s.model ?? 'No model'} on ${s.host} (${s.flavor}). Click to change the model.`;
    }
    status.setAttribute('aria-label', `${label.textContent}${model.textContent}. Choose a model.`);
  }

  /** "src/ +1": the focus when something is pinned; hidden while the focus is the whole workspace. */
  function setPins(pins: Pin[]): void {
    setHidden(focus, pins.length === 0);
    if (pins.length === 0) return;
    focusText.textContent = pins.length > 1 ? `${pins[0].label} +${pins.length - 1}` : pins[0].label;
    const names = pins.map((p) => p.label).join(', ');
    focus.title = `Focus: ${names}. AutomCode works here without asking for access. Click to change it.`;
    focus.setAttribute('aria-label', `Focus: ${names}. Change the focus.`);
  }

  setPins([]);
  return { el, update, setPins };
}
