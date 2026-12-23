import type { Mode, RecordsInfo, ServerStatus } from '../../src/ui/protocol';
import { h } from '../dom';
import { icon, IconName } from '../icons';

export interface WelcomeActions {
  onQuick(mode: Mode, prefill: string): void;
  onPick(): void;
  onFindServer(): void;
  onAddServer(): void;
  onSetApiKey(): void;
  onOpenSettings(): void;
  onSelectModel(): void;
  onOpenTranscript(): void;
}

const QUICK: { icon: IconName; label: string; mode: Mode; prefill: string }[] = [
  { icon: 'help', label: 'Explain code', mode: 'ask', prefill: 'Explain this code:\n\n' },
  { icon: 'list', label: 'Plan a feature', mode: 'plan', prefill: 'Plan a feature: ' },
  { icon: 'code', label: 'Write code', mode: 'build', prefill: 'Write ' },
  { icon: 'search', label: 'Find problems', mode: 'diag', prefill: 'Find problems: ' },
];

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning.';
  if (hour < 18) return 'Good afternoon.';
  return 'Good evening.';
}

function hostList(probed: string[] = []): string {
  return probed.map((p) => p.replace(/^https?:\/\//, '')).join(', ');
}

/** The empty chat: a quiet greeting plus quick actions, or what to do when no server is found. */
export function createWelcome(actions: WelcomeActions) {
  const title = h('h1', { class: 'greet' });
  const body = h('div', { class: 'welcome-body' });
  const el = h('div', { class: 'welcome' }, title, h('p', { class: 'sub' }, 'What are we working on?'), body);
  let status: ServerStatus = { state: 'searching' };
  let records: RecordsInfo = { transcript: false, last: false };

  /** A problem can name several servers, one per line. */
  function card(heading: string, text: string, buttons: HTMLElement[], hint?: Node): HTMLElement {
    const lines = text.split('\n').map((line) => h('p', null, line));
    return h('div', { class: 'card' }, h('h2', null, heading), ...lines, h('div', { class: 'actions' }, ...buttons), hint ?? null);
  }

  const button = (primary: boolean, ico: IconName, label: string, onclick: () => void): HTMLElement =>
    h('button', { class: primary ? 'btn-primary' : 'btn-ghost', type: 'button', onclick }, icon(ico), label);

  /** "Open last transcript" works without a server, so it is offered in every state. */
  function lastTranscriptRow(): HTMLElement | null {
    if (!records.last) return null;
    return h(
      'div',
      { class: 'quick quick-after' },
      h('button', { class: 'quick-row', type: 'button', onclick: () => actions.onOpenTranscript() }, icon('transcript'), h('span', null, 'Open last transcript')),
    );
  }

  function update(s: ServerStatus): void {
    status = s;
    title.textContent = greeting();
    body.replaceChildren();
    render(s);
    const last = lastTranscriptRow();
    if (last) {
      // with the quick actions it joins their list; under a card it gets its own
      const quick = body.querySelector('.quick:not(.quick-after)');
      if (quick) quick.append(...last.children);
      else body.append(last);
    }
  }

  function setRecords(next: RecordsInfo): void {
    records = next;
    update(status);
  }

  function render(s: ServerStatus): void {
    if (s.state === 'searching') {
      body.append(h('div', { class: 'searching' }, h('span', { class: 'dot pulse' }), 'Looking for an LLM server…'));
      return;
    }

    if (s.state === 'offline') {
      const text = s.problem ?? `Nothing answered on ${hostList(s.probed)}. Start Ollama, LM Studio or llama.cpp, or add your server.`;
      const hint = h(
        'p',
        { class: 'hint' },
        'Using Ollama? Start it with ',
        h('code', null, 'OLLAMA_NO_CLOUD=1'),
        ' so no model can run in its cloud.',
      );
      const buttons = s.needsKey
        ? [
            button(true, 'key', 'Set API key', () => actions.onSetApiKey()),
            button(false, 'refresh', 'Search again', () => actions.onFindServer()),
            button(false, 'settings', 'Settings', () => actions.onOpenSettings()),
          ]
        : [
            button(true, 'refresh', 'Search again', () => actions.onFindServer()),
            button(false, 'plus', 'Add server', () => actions.onAddServer()),
            button(false, 'settings', 'Settings', () => actions.onOpenSettings()),
          ];
      body.append(card(s.needsKey ? 'The server needs an API key' : 'No LLM server found', text, buttons, s.needsKey ? undefined : hint));
      return;
    }

    if (!s.model) {
      body.append(
        card('No model to use', s.problem ?? 'The server has no usable model.', [
          button(true, 'model', 'Choose model', () => actions.onSelectModel()),
          button(false, 'refresh', 'Search again', () => actions.onFindServer()),
        ]),
      );
      return;
    }

    const list = h('div', { class: 'quick' });
    list.append(h('button', { class: 'quick-row', type: 'button', onclick: () => actions.onPick() }, icon('pin'), h('span', null, 'Pin files or folders')));
    for (const q of QUICK) {
      list.append(
        h('button', { class: 'quick-row', type: 'button', onclick: () => actions.onQuick(q.mode, q.prefill) }, icon(q.icon), h('span', null, q.label)),
      );
    }
    body.append(list);
    if (s.blockedCount) {
      body.append(h('p', { class: 'hint' }, `${s.blockedCount} cloud model${s.blockedCount > 1 ? 's are' : ' is'} hidden: AutomCode only uses models that run on your server.`));
    }
    // other servers that don't work right now
    for (const w of s.warnings ?? []) body.append(h('p', { class: 'hint warn-hint' }, icon('alert'), h('span', null, w)));
    if (s.needsKey) {
      body.append(h('p', { class: 'hint' }, h('button', { class: 'text-btn', type: 'button', onclick: () => actions.onSetApiKey() }, `Set the API key for ${s.needsKey}`)));
    }
  }

  return { el, update, setRecords };
}
