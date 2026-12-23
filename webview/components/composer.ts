import type { Mode } from '../../src/ui/protocol';
import { h } from '../dom';
import { icon } from '../icons';

export interface ComposerActions {
  onSend(text: string): void;
  onStop(): void;
  onMode(mode: Mode): void;
  onAuto(auto: boolean): void;
  onDraft(text: string): void;
}

const MODES: { id: Mode; label: string; hint: string; placeholder: string }[] = [
  { id: 'ask', label: 'Ask', hint: 'Ask: questions and explanations, no changes', placeholder: 'Ask about your code…' },
  { id: 'plan', label: 'Plan', hint: 'Plan: a step-by-step plan before any code', placeholder: 'Describe what you want to plan…' },
  { id: 'build', label: 'Build', hint: 'Build: write the code', placeholder: 'Describe what to build…' },
];

const MAX_LINES_HEIGHT = 0.4; // of the view height

/** The raised input card: (chips), text field, and the footer with @, modes, Manual/Auto and Send/Stop. */
export class Composer {
  readonly el: HTMLElement;
  private readonly card: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly modeButtons = new Map<Mode, HTMLButtonElement>();
  private readonly autoButton: HTMLButtonElement;
  private mode: Mode = 'ask';
  private auto = false;
  private busy = false;
  private ready = false;

  constructor(private readonly actions: ComposerActions) {
    this.input = h('textarea', { rows: 1, 'aria-label': 'Message', spellcheck: 'true' });
    this.input.addEventListener('input', () => {
      this.autosize();
      this.refreshSend();
      this.actions.onDraft(this.input.value);
    });
    this.input.addEventListener('keydown', (ev) => this.onKey(ev));

    const pin = h(
      'button',
      { class: 'icon-btn', type: 'button', disabled: true, title: 'Pin files and folders (coming in Phase 3)', 'aria-label': 'Pin files and folders' },
      icon('at'),
    );

    const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Mode' });
    for (const m of MODES) {
      const btn = h('button', { class: 'mode-btn', type: 'button', title: m.hint, 'aria-pressed': 'false', onclick: () => this.setMode(m.id, true) }, m.label);
      this.modeButtons.set(m.id, btn);
      modes.append(btn);
    }

    this.autoButton = h(
      'button',
      {
        class: 'auto-toggle',
        type: 'button',
        'aria-pressed': 'false',
        title: 'Manual: every file change and command waits for your OK. Auto: edits and safe commands run on their own. (Tools arrive in Phase 3.)',
        onclick: () => this.setAuto(!this.auto, true),
      },
      'Manual',
    );

    this.send = h('button', { class: 'send', type: 'button', onclick: () => this.onSendClick() });

    this.card = h(
      'div',
      { class: 'composer' },
      this.input,
      h('div', { class: 'composer-foot' }, h('div', { class: 'foot-left' }, pin, modes, this.autoButton), this.send),
    );
    this.card.addEventListener('click', (ev) => {
      if (ev.target === this.card) this.input.focus();
    });
    this.el = h('div', { class: 'composer-wrap' }, this.card);
    this.setMode('ask', false);
    this.setAuto(false, false);
    this.refreshSend();
  }

  focus(): void {
    this.input.focus();
  }

  setDraft(text: string): void {
    this.input.value = text;
    this.autosize();
    this.refreshSend();
  }

  /** Sets the mode and puts text into the field, e.g. from a quick action. */
  prefill(mode: Mode, text: string): void {
    this.setMode(mode, true);
    this.setDraft(text);
    this.actions.onDraft(text);
    this.input.focus();
    this.input.setSelectionRange(text.length, text.length);
  }

  setMode(mode: Mode, notify: boolean): void {
    this.mode = mode;
    for (const [id, btn] of this.modeButtons) btn.setAttribute('aria-pressed', String(id === mode));
    this.input.placeholder = MODES.find((m) => m.id === mode)?.placeholder ?? '';
    if (notify) this.actions.onMode(mode);
  }

  setAuto(auto: boolean, notify: boolean): void {
    this.auto = auto;
    this.autoButton.setAttribute('aria-pressed', String(auto));
    this.autoButton.textContent = auto ? 'Auto' : 'Manual';
    this.card.classList.toggle('auto', auto);
    if (notify) this.actions.onAuto(auto);
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.refreshSend();
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    this.refreshSend();
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!this.busy) this.submit();
    } else if (ev.key === 'Escape' && this.busy) {
      ev.preventDefault();
      this.actions.onStop();
    }
  }

  private onSendClick(): void {
    if (this.busy) this.actions.onStop();
    else this.submit();
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text || !this.ready) return;
    this.actions.onSend(text);
    this.setDraft('');
    this.actions.onDraft('');
  }

  private refreshSend(): void {
    this.send.replaceChildren(icon(this.busy ? 'stop' : 'arrowUp'));
    this.send.classList.toggle('stop', this.busy);
    const label = this.busy ? 'Stop' : 'Send';
    this.send.setAttribute('aria-label', label);
    this.send.title = this.busy ? 'Stop (Esc)' : this.ready ? 'Send (Enter)' : 'No model available';
    this.send.disabled = !this.busy && (!this.ready || this.input.value.trim() === '');
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    const max = Math.max(120, window.innerHeight * MAX_LINES_HEIGHT);
    this.input.style.height = `${Math.min(this.input.scrollHeight, max)}px`;
  }
}
