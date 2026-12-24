import type { Mode, Pin } from '../../src/ui/protocol';
import { h, setHidden } from '../dom';
import { icon, IconName } from '../icons';

export interface ComposerActions {
  onSend(text: string): void;
  onStop(): void;
  onMode(mode: Mode): void;
  onAuto(auto: boolean): void;
  onSkills(on: boolean): void;
  onUnpinSkill(name: string): void;
  onDraft(text: string): void;
  onPick(): void;
  onUnpin(path: string): void;
  onOpenPin(path: string): void;
}

const MODES: { id: Mode; label: string; hint: string; placeholder: string }[] = [
  { id: 'ask', label: 'Ask', hint: 'Ask: questions and explanations. AutomCode reads, but changes nothing.', placeholder: 'Ask about your code…' },
  { id: 'plan', label: 'Plan', hint: 'Plan: a step-by-step plan before any code', placeholder: 'Describe what you want to plan…' },
  { id: 'build', label: 'Build', hint: 'Build: change files and run commands', placeholder: 'Describe what to build…' },
  { id: 'diag', label: 'Diag', hint: 'Diag: find problems in code or on this PC. Reads files and runs checks; a script that could change something always asks.', placeholder: 'Describe the problem, or what to check…' },
];

/** The slash commands; the host runs them (chat/session.ts, slashCommand). */
const SLASH: { cmd: string; hint: string; icon: IconName }[] = [
  { cmd: '/compact', hint: 'Summarise older turns to free context', icon: 'compact' },
  { cmd: '/handoff', hint: 'Write a handoff document', icon: 'handoff' },
  { cmd: '/new', hint: 'Start a new chat', icon: 'plus' },
  { cmd: '/undo', hint: 'Undo the last change', icon: 'undo' },
];

/** A slash command runs without a model, so it works while no server answers. */
const isSlash = (text: string): boolean => SLASH.some((s) => s.cmd === text.trim().toLowerCase());

const MANUAL_HINT = 'Manual: every file change and command waits for your OK. Click for Auto.';
const AUTO_HINT = 'Auto: changes inside the focus, safe commands and, in Diag, scripts that only read run without asking. Click for Manual.';

const MAX_LINES_HEIGHT = 0.4; // of the view height

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  return n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
}

/** The raised input card: chips, text field, and the footer with @, modes and Skills on the left, Auto (Ⓐ) and Send/Stop on the right. */
export class Composer {
  readonly el: HTMLElement;
  private readonly card: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly note: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  private readonly modeButtons = new Map<Mode, HTMLButtonElement>();
  private readonly autoButton: HTMLButtonElement;
  private readonly skillsButton: HTMLButtonElement;
  private readonly skillChips: HTMLElement;
  private skills = false;
  /** the slash menu above the text field while it holds "/" and part of a command */
  private readonly menu: HTMLElement;
  private menuItems: { cmd: string; el: HTMLElement }[] = [];
  private menuIndex = -1;
  private mode: Mode = 'ask';
  private auto = false;
  private busy = false;
  private ready = false;
  private pinCount = 0;
  /** where an "@" was typed that opened the picker; removed once something is picked */
  private pendingAt = -1;

  constructor(private readonly actions: ComposerActions) {
    this.input = h('textarea', { rows: 1, 'aria-label': 'Message', spellcheck: 'true', 'aria-autocomplete': 'list', 'aria-controls': 'slash-menu', 'aria-expanded': 'false' });
    this.input.addEventListener('input', (ev) => this.onInput(ev as InputEvent));
    this.input.addEventListener('keydown', (ev) => this.onKey(ev));
    this.input.addEventListener('blur', () => this.closeSlash());
    this.menu = h('div', { class: 'slash-menu hidden', id: 'slash-menu', role: 'listbox', 'aria-label': 'Commands' });

    const pin = h(
      'button',
      { class: 'icon-btn', type: 'button', title: 'Pin files and folders (@)', 'aria-label': 'Pin files and folders', onclick: () => this.actions.onPick() },
      icon('at'),
    );

    const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Mode' });
    for (const m of MODES) {
      const btn = h('button', { class: 'mode-btn', type: 'button', title: m.hint, 'aria-pressed': 'false', onclick: () => this.setMode(m.id, true) }, m.label);
      this.modeButtons.set(m.id, btn);
      modes.append(btn);
    }

    this.autoButton = h('button', { class: 'auto-toggle', type: 'button', 'aria-label': 'Auto', 'aria-pressed': 'false', onclick: () => this.actions.onAuto(!this.auto) }, icon('auto'));
    this.skillsButton = h('button', { class: 'skills-toggle', type: 'button', 'aria-pressed': 'true', onclick: () => this.actions.onSkills(!this.skills) }, 'Skills');
    this.skillChips = h('div', { class: 'chips', role: 'list', 'aria-label': 'Skills picked with @' });

    this.send = h('button', { class: 'send', type: 'button', onclick: () => this.onSendClick() });
    this.chips = h('div', { class: 'chips', role: 'list', 'aria-label': 'Pinned files and folders' });
    this.note = h('div', { class: 'tools-note', role: 'status' });

    this.card = h(
      'div',
      { class: 'composer' },
      this.menu,
      this.chips,
      this.skillChips,
      this.input,
      h('div', { class: 'composer-foot' }, h('div', { class: 'foot-left' }, pin, modes, this.skillsButton), h('div', { class: 'foot-right' }, this.autoButton, this.send)),
    );
    this.card.addEventListener('click', (ev) => {
      if (ev.target === this.card) this.input.focus();
    });
    this.el = h('div', { class: 'composer-wrap' }, this.note, this.card);
    this.setMode('ask', false);
    this.setAuto(false);
    this.setPins([]);
    this.setNote(undefined);
    this.refreshSend();
  }

  focus(): void {
    this.input.focus();
  }

  setDraft(text: string): void {
    this.input.value = text;
    this.closeSlash();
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

  /** The skills switch: off by default; turning it on asks the host for a skills folder when none is set. */
  setSkills(on: boolean): void {
    this.skills = on;
    this.skillsButton.setAttribute('aria-pressed', String(on));
    this.skillsButton.title = on ? 'Skills are on: the AI adds the skills that fit each message. Click to turn them off.' : 'Skills are off. Click to turn them on.';
    this.skillsButton.classList.toggle('on', on);
  }

  /** The skills picked with @: one chip each, with an x to unpin. */
  setSkillPins(names: string[]): void {
    if (names.length > this.skillChips.childElementCount) this.dropPendingAt();
    this.skillChips.replaceChildren();
    for (const name of names) {
      this.skillChips.append(
        h(
          'span',
          { class: 'chip', role: 'listitem', title: `Skill ${name}` },
          h('span', { class: 'chip-open' }, icon('list'), h('span', { class: 'chip-label' }, name)),
          h('button', { class: 'chip-x', type: 'button', title: `Unpin skill ${name}`, 'aria-label': `Unpin skill ${name}`, onclick: () => this.actions.onUnpinSkill(name) }, icon('close')),
        ),
      );
    }
    setHidden(this.skillChips, names.length === 0);
  }

  /** Auto lives in the host (it resets for every new chat); this only shows it. */
  setAuto(auto: boolean): void {
    this.auto = auto;
    this.autoButton.setAttribute('aria-pressed', String(auto));
    this.autoButton.title = auto ? AUTO_HINT : MANUAL_HINT;
    this.card.classList.toggle('auto', auto);
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.refreshSend();
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    this.refreshSend();
  }

  /** Why the tools are off or limited; hidden when they work. */
  setNote(note: string | undefined): void {
    this.note.replaceChildren(note ? icon('info') : '', note ? h('span', null, note) : '');
    setHidden(this.note, !note);
  }

  setPins(pins: Pin[]): void {
    if (pins.length > this.pinCount) this.dropPendingAt();
    this.pinCount = pins.length;
    this.chips.replaceChildren();
    for (const p of pins) {
      const tokens = p.tokens ? h('span', { class: 'chip-tokens' }, `≈${formatTokens(p.tokens)}`) : '';
      this.chips.append(
        h(
          'span',
          { class: 'chip', role: 'listitem', title: p.path },
          h('button', { class: 'chip-open', type: 'button', title: `Open ${p.path}`, onclick: () => this.actions.onOpenPin(p.path) }, icon(p.kind === 'folder' ? 'folder' : 'file'), h('span', { class: 'chip-label' }, p.label), tokens),
          h('button', { class: 'chip-x', type: 'button', title: `Unpin ${p.label}`, 'aria-label': `Unpin ${p.label}`, onclick: () => this.actions.onUnpin(p.path) }, icon('close')),
        ),
      );
    }
    setHidden(this.chips, pins.length === 0);
  }

  private onInput(ev: InputEvent): void {
    const at = this.input.selectionStart - 1;
    const typedAt = ev.inputType === 'insertText' && ev.data === '@' && (at === 0 || /\s/.test(this.input.value[at - 1] ?? ''));
    this.pendingAt = typedAt ? at : -1;
    this.autosize();
    this.refreshSend();
    this.updateSlash();
    this.actions.onDraft(this.input.value);
    if (typedAt) this.actions.onPick();
  }

  // ---------- slash menu ----------

  private get slashOpen(): boolean {
    return this.menuItems.length > 0;
  }

  /** Shows the commands that start with what was typed, while the field holds only "/" and a word. */
  private updateSlash(): void {
    const typed = /^\/(\w*)$/.exec(this.input.value)?.[1];
    const matches = typed === undefined ? [] : SLASH.filter((s) => s.cmd.startsWith(`/${typed.toLowerCase()}`));
    if (matches.length === 0) {
      this.closeSlash();
      return;
    }
    const keep = this.menuItems[this.menuIndex]?.cmd;
    this.menu.replaceChildren();
    this.menuItems = matches.map((s, i) => {
      const el = h('div', { class: 'slash-item', role: 'option', id: `slash-${i}`, 'aria-selected': 'false' }, icon(s.icon), h('span', { class: 'slash-cmd' }, s.cmd), h('span', { class: 'slash-hint' }, s.hint));
      // keep the focus in the text field, so the menu doesn't close before the click
      el.addEventListener('mousedown', (ev) => ev.preventDefault());
      el.addEventListener('click', () => this.pickSlash(i));
      el.addEventListener('mousemove', () => this.selectSlash(i));
      this.menu.append(el);
      return { cmd: s.cmd, el };
    });
    const again = this.menuItems.findIndex((x) => x.cmd === keep);
    this.selectSlash(again >= 0 ? again : 0);
    setHidden(this.menu, false);
    this.input.setAttribute('aria-expanded', 'true');
  }

  private selectSlash(i: number): void {
    if (i === this.menuIndex && this.menuItems[i]?.el.getAttribute('aria-selected') === 'true') return;
    this.menuIndex = i;
    this.menuItems.forEach((x, j) => x.el.setAttribute('aria-selected', String(j === i)));
    this.input.setAttribute('aria-activedescendant', `slash-${i}`);
  }

  private closeSlash(): void {
    if (!this.slashOpen) return;
    this.menuItems = [];
    this.menuIndex = -1;
    this.menu.replaceChildren();
    setHidden(this.menu, true);
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  /** Puts the command into the field; `run` sends it right away. */
  private pickSlash(i: number, run = true): void {
    const item = this.menuItems[i];
    if (!item) return;
    this.input.value = item.cmd;
    this.closeSlash();
    this.refreshSend();
    this.actions.onDraft(item.cmd);
    if (run && !this.busy) this.submit();
  }

  /** Arrow keys move, Enter runs, Tab completes and Esc closes. True when the key was the menu's. */
  private onSlashKey(ev: KeyboardEvent): boolean {
    if (!this.slashOpen || ev.isComposing) return false;
    const n = this.menuItems.length;
    switch (ev.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        this.selectSlash((this.menuIndex + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n);
        break;
      case 'Enter':
        if (ev.shiftKey) return false;
        this.pickSlash(this.menuIndex);
        break;
      case 'Tab':
        this.pickSlash(this.menuIndex, false);
        break;
      case 'Escape':
        ev.stopPropagation(); // Esc closes the menu here; it doesn't stop a reply
        this.closeSlash();
        break;
      default:
        return false;
    }
    ev.preventDefault();
    return true;
  }

  /** The "@" that opened the picker has done its job once a pin or a skill arrives. */
  private dropPendingAt(): void {
    const at = this.pendingAt;
    this.pendingAt = -1;
    if (at < 0 || this.input.value[at] !== '@') return;
    this.input.value = this.input.value.slice(0, at) + this.input.value.slice(at + 1);
    this.input.setSelectionRange(at, at);
    this.autosize();
    this.refreshSend();
    this.actions.onDraft(this.input.value);
  }

  /** Enter sends. Esc stops a reply through main.ts, which listens on the whole view. */
  private onKey(ev: KeyboardEvent): void {
    if (this.onSlashKey(ev)) return;
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!this.busy) this.submit();
    }
  }

  private onSendClick(): void {
    if (this.busy) this.actions.onStop();
    else this.submit();
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text || (!this.ready && !isSlash(text))) return;
    this.actions.onSend(text);
    this.pendingAt = -1;
    this.setDraft('');
    this.actions.onDraft('');
  }

  private refreshSend(): void {
    this.send.replaceChildren(icon(this.busy ? 'stop' : 'arrowUp'));
    this.send.classList.toggle('stop', this.busy);
    const label = this.busy ? 'Stop' : 'Send';
    this.send.setAttribute('aria-label', label);
    const slash = isSlash(this.input.value);
    this.send.title = this.busy ? 'Stop (Esc)' : this.ready || slash ? 'Send (Enter)' : 'Looking for an LLM server…';
    this.send.disabled = !this.busy && (this.input.value.trim() === '' || (!this.ready && !slash));
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    const max = Math.max(120, window.innerHeight * MAX_LINES_HEIGHT);
    this.input.style.height = `${Math.min(this.input.scrollHeight, max)}px`;
  }
}
