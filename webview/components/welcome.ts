import type { Mode, ServerStatus } from '../../src/ui/protocol';
import { h } from '../dom';
import { icon, IconName } from '../icons';

export interface WelcomeActions {
  onQuick(mode: Mode, prefill: string): void;
  onPick(): void;
  onFindServer(): void;
  onOpenSettings(): void;
  onSelectModel(): void;
}

const QUICK: { icon: IconName; label: string; mode: Mode; prefill: string }[] = [
  { icon: 'help', label: 'Explain code', mode: 'ask', prefill: 'Explain this code:\n\n' },
  { icon: 'list', label: 'Plan a feature', mode: 'plan', prefill: 'Plan a feature: ' },
  { icon: 'code', label: 'Write code', mode: 'build', prefill: 'Write ' },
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

  function card(heading: string, text: string, buttons: HTMLElement[], hint?: Node): HTMLElement {
    return h('div', { class: 'card' }, h('h2', null, heading), h('p', null, text), h('div', { class: 'actions' }, ...buttons), hint ?? null);
  }

  function update(s: ServerStatus): void {
    title.textContent = greeting();
    body.replaceChildren();

    if (s.state === 'searching') {
      body.append(h('div', { class: 'searching' }, h('span', { class: 'dot pulse' }), 'Looking for an LLM server…'));
      return;
    }

    if (s.state === 'offline') {
      const text = s.problem ?? `Nothing answered on ${hostList(s.probed)}. Start Ollama, LM Studio or llama.cpp, or set the server address.`;
      const hint = h(
        'p',
        { class: 'hint' },
        'Using Ollama? Start it with ',
        h('code', null, 'OLLAMA_NO_CLOUD=1'),
        ' so no model can run in its cloud.',
      );
      body.append(
        card(
          'No LLM server found',
          text,
          [
            h('button', { class: 'btn-primary', type: 'button', onclick: () => actions.onFindServer() }, icon('refresh'), 'Search again'),
            h('button', { class: 'btn-ghost', type: 'button', onclick: () => actions.onOpenSettings() }, icon('settings'), 'Settings'),
          ],
          hint,
        ),
      );
      return;
    }

    if (!s.model) {
      body.append(
        card('No model to use', s.problem ?? 'The server has no usable model.', [
          h('button', { class: 'btn-primary', type: 'button', onclick: () => actions.onSelectModel() }, icon('model'), 'Choose model'),
          h('button', { class: 'btn-ghost', type: 'button', onclick: () => actions.onFindServer() }, icon('refresh'), 'Search again'),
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
  }

  return { el, update };
}
