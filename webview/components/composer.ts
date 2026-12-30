import { Attachment, Mode, MODE_LABEL, MODES, Pin, SkillEntry } from '../../src/shared/protocol';
import { atRows, atWord, commandIn, MODE_HINT, rowToSelect, SlashRow, slashRows, slashWord } from '../../src/shared/slash';
import { h, setHidden } from '../dom';
import { icon } from '../icons';
import { fileCard } from './fileCard';

export interface ComposerActions {
  onSend(text: string): void;
  onStop(): void;
  onMode(mode: Mode): void;
  onAuto(auto: boolean): void;
  /** the slash menu opened: the skills are read again */
  onListSkills(): void;
  /** the same behind "@", with the second brains */
  onListBrains(): void;
  onDraft(text: string): void;
  onUnpin(path: string): void;
  onOpenPin(path: string): void;
  /** a dialog for files that go with the message */
  onAttach(): void;
  onDetach(id: string): void;
}

const PLACEHOLDER: Record<Mode, string> = {
  ask: 'Ask about your code…',
  plan: 'Describe what you want to plan…',
  build: 'Describe what to build…',
  diag: 'Describe the problem, or what to check…',
};

/** A command, or a mode's name alone, runs without a model, so it works while no server answers. A skill needs one, and so does /learn. */
const isCommand = (text: string): boolean => (commandIn(text)?.name ?? 'learn') !== 'learn';

const MANUAL_HINT = 'Manual: every file change and command waits for your OK. Click for Auto.';
const AUTO_HINT = 'Auto: changes inside the focus, safe commands and, in Diag, scripts that only read run without asking. Click for Manual.';

const MAX_LINES_HEIGHT = 0.4; // of the view height

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  return n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
}

/** The raised input card: pins, attached files, text field, and the footer with the modes on the left, Auto (Ⓐ) and Send/Stop on the right. */
export class Composer {
  readonly el: HTMLElement;
  private readonly card: HTMLElement;
  private readonly chips: HTMLElement;
  /** what goes with the message; the host keeps the list */
  private readonly files: HTMLElement;
  private readonly note: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  /** "Tab" next to the suggested next step: what the key does, and a button for the mouse */
  private readonly nextKey: HTMLButtonElement;
  private readonly send: HTMLButtonElement;
  private readonly modeButtons = new Map<Mode, HTMLButtonElement>();
  private readonly autoButton: HTMLButtonElement;
  /** the slash menu above the text field while it holds "/" and part of a name, or has an "@" with one in front of the cursor */
  private readonly menu: HTMLElement;
  private menuItems: { row: SlashRow; el: HTMLElement }[] = [];
  private menuIndex = -1;
  /** what the menu lists as skills, and as second brains; the host sends it when the menu opens */
  private skills: SkillEntry[] = [];
  private brains: SkillEntry[] = [];
  /** the "/" or "@" that the menu is for (see `word`): a list that arrives now belongs into it */
  private typing?: string;
  /** Esc closed the menu for it */
  private escaped = false;
  private mode: Mode = 'ask';
  /** the next step that the latest reply suggests */
  private next?: string;
  private auto = false;
  private busy = false;

  constructor(private readonly actions: ComposerActions) {
    this.input = h('textarea', { rows: 1, 'aria-label': 'Message', spellcheck: 'true', 'aria-autocomplete': 'list', 'aria-controls': 'slash-menu', 'aria-expanded': 'false' });
    this.input.addEventListener('input', () => this.onInput());
    this.input.addEventListener('keydown', (ev) => this.onKey(ev));
    this.input.addEventListener('blur', () => this.closeSlash());
    // a key or the mouse can move the cursor away from the "@"; then Enter sends again
    document.addEventListener('selectionchange', () => {
      if (this.typing && this.word !== this.typing) this.closeSlash();
    });
    this.nextKey = h('button', { class: 'next-key', type: 'button', title: 'Use the suggested next step (Tab)', 'aria-label': 'Use the suggested next step', onclick: () => this.takeNext() }, 'Tab');
    this.menu = h('div', { class: 'slash-menu hidden', id: 'slash-menu', role: 'listbox', 'aria-label': 'Modes, commands, skills and second brains' });

    const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Mode' });
    for (const m of MODES) {
      const btn = h('button', { class: 'mode-btn', type: 'button', title: `${MODE_LABEL[m]}: ${MODE_HINT[m]}`, 'aria-pressed': 'false', onclick: () => this.setMode(m, true) }, MODE_LABEL[m]);
      this.modeButtons.set(m, btn);
      modes.append(btn);
    }

    this.autoButton = h('button', { class: 'auto-toggle', type: 'button', 'aria-label': 'Auto', 'aria-pressed': 'false', onclick: () => this.actions.onAuto(!this.auto) }, icon('auto'));
    this.send = h('button', { class: 'send', type: 'button', onclick: () => this.onSendClick() });
    this.chips = h('div', { class: 'chips', role: 'list', 'aria-label': 'Pinned files and folders' });
    this.files = h('div', { class: 'files', role: 'list', 'aria-label': 'Attached files' });
    const clip = h('button', { class: 'icon-btn clip', type: 'button', title: 'Attach files. You can also paste them, or drop them with Shift held', 'aria-label': 'Attach files', onclick: () => this.actions.onAttach() }, icon('clip'));
    this.note = h('div', { class: 'tools-note', role: 'status' });

    this.card = h(
      'div',
      { class: 'composer' },
      this.menu,
      this.chips,
      this.files,
      h('div', { class: 'composer-field' }, this.input, this.nextKey, clip),
      h('div', { class: 'composer-foot' }, h('div', { class: 'foot-left' }, modes), h('div', { class: 'foot-right' }, this.autoButton, this.send)),
    );
    this.card.addEventListener('click', (ev) => {
      if (ev.target === this.card) this.input.focus();
    });
    this.el = h('div', { class: 'composer-wrap' }, this.note, this.card);
    this.setMode('ask', false);
    this.setAuto(false);
    this.setPins([]);
    this.setFiles([]);
    this.setNote(undefined);
    this.refreshSend();
  }

  focus(): void {
    this.input.focus();
  }

  setDraft(text: string): void {
    this.input.value = text;
    this.closeSlash();
    this.showNext();
    this.refreshSend();
  }

  /** Makes this the field's text as if the part that is new had been typed, so Ctrl+Z takes it back. The cursor goes behind it. */
  private fill(text: string, cursor = text.length): void {
    const { value } = this.input;
    let same = 0;
    while (same < cursor && value[same] === text[same]) same++;
    this.input.focus();
    this.input.setSelectionRange(same, value.length - text.length + cursor);
    document.execCommand('insertText', false, text.slice(same, cursor));
    this.closeSlash();
  }

  /** Sets the mode and puts text into the field, e.g. from a quick action. */
  prefill(mode: Mode, text: string): void {
    this.setMode(mode, true);
    this.fill(text);
  }

  setMode(mode: Mode, notify: boolean): void {
    this.mode = mode;
    for (const [id, btn] of this.modeButtons) btn.setAttribute('aria-pressed', String(id === mode));
    this.showNext();
    if (notify) this.actions.onMode(mode);
  }

  /** The skills for the slash menu. An open menu shows the news and keeps its selection. */
  setSkills(skills: SkillEntry[]): void {
    this.skills = skills;
    if (this.typing) this.showSlash(false);
  }

  /** The same for the second brains. */
  setBrains(brains: SkillEntry[]): void {
    this.brains = brains;
    if (this.typing) this.showSlash(false);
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


  /** Why the tools are off or limited; hidden when they work. */
  setNote(note: string | undefined): void {
    this.note.replaceChildren(note ? icon('info') : '', note ? h('span', null, note) : '');
    setHidden(this.note, !note);
  }

  setPins(pins: Pin[]): void {
    const chip = (p: Pin): HTMLElement => {
      const tokens = p.tokens ? h('span', { class: 'chip-tokens' }, `≈${formatTokens(p.tokens)}`) : '';
      return h(
        'span',
        { class: 'chip', role: 'listitem', title: p.path },
        h('button', { class: 'chip-open', type: 'button', title: `Open ${p.path}`, onclick: () => this.actions.onOpenPin(p.path) }, icon(p.kind === 'folder' ? 'folder' : 'file'), h('span', { class: 'chip-label' }, p.label), tokens),
        h('button', { class: 'chip-x', type: 'button', title: `Unpin ${p.label}`, 'aria-label': `Unpin ${p.label}`, onclick: () => this.actions.onUnpin(p.path) }, icon('close')),
      );
    };
    this.fillList(this.chips, pins.map(chip));
  }

  setFiles(files: Attachment[]): void {
    this.fillList(this.files, files.map((f) => fileCard(f, { onRemove: () => this.actions.onDetach(f.id) })));
    this.refreshSend();
  }

  /** The pins or the files. A long list scrolls, and a new entry comes last, so then its end comes into view. */
  private fillList(list: HTMLElement, entries: HTMLElement[]): void {
    const more = entries.length > list.childElementCount;
    list.replaceChildren(...entries);
    setHidden(list, entries.length === 0);
    if (more) list.scrollTop = list.scrollHeight;
  }

  private onInput(): void {
    this.showNext();
    this.refreshSend();
    this.updateSlash();
    this.actions.onDraft(this.input.value);
  }

  // ---------- the next step ----------

  /** The next step that the latest reply suggests; undefined for none. */
  setNext(next: string | undefined): void {
    if (next === this.next) return;
    this.next = next;
    this.showNext();
  }

  /** It stands in the empty field, in place of the mode's hint. */
  private showNext(): void {
    const offered = this.next !== undefined && this.input.value === '';
    this.input.placeholder = this.next ?? PLACEHOLDER[this.mode];
    this.card.classList.toggle('offers-next', offered);
    setHidden(this.nextKey, !offered);
    this.autosize();
  }

  /** Puts it into the field, for the user to change or send. False when none is offered. */
  private takeNext(): boolean {
    if (this.next === undefined || this.input.value !== '') return false;
    this.fill(this.next);
    return true;
  }

  // ---------- slash menu ----------

  private get slashOpen(): boolean {
    return this.menuItems.length > 0;
  }

  /** What the menu can be for: "/" with part of a name in the field, or an "@" with one in front of the cursor, such as "@12" for the one in that place. */
  private get word(): string | undefined {
    const { value, selectionStart } = this.input;
    if (slashWord(value) !== undefined) return '/';
    const at = atWord(value, selectionStart);
    return at && `@${at.from}`;
  }

  /** After typing: opens, filters or closes the menu. The skills are read again each time "/" is typed, and the brains with each "@". */
  private updateSlash(): void {
    const { word } = this;
    if (word !== this.typing) {
      this.typing = word;
      this.escaped = false;
      if (word === '/') this.actions.onListSkills();
      else if (word) this.actions.onListBrains();
    }
    this.showSlash(true);
  }

  /** The modes, commands and skills that fit what stands in the field, in three groups, or the second brains that fit the "@" in front of the cursor. */
  private showSlash(typed: boolean): void {
    const { value, selectionStart } = this.input;
    const rows = this.escaped ? [] : [...slashRows(value, this.skills), ...atRows(value, selectionStart, this.brains)];
    if (rows.length === 0) {
      this.hideSlash();
      return;
    }
    const before = this.menuItems[this.menuIndex]?.row.label;
    const kept = typed ? -1 : rows.findIndex((r) => r.label === before);
    this.menuItems = rows.map((row, i) => {
      const el = h(
        'div',
        { class: 'slash-item', role: 'option', id: `slash-${i}`, 'aria-selected': 'false', title: `${row.label}\n${row.hint}` },
        icon(row.icon),
        h('span', { class: 'slash-cmd' }, row.label),
        h('span', { class: 'slash-hint' }, row.hint),
      );
      // keep the focus in the text field, so the menu doesn't close before the click
      el.addEventListener('mousedown', (ev) => ev.preventDefault());
      el.addEventListener('click', () => this.pickSlash(i));
      // a row that opens or scrolls under a resting mouse isn't chosen by it
      el.addEventListener('mousemove', (ev) => {
        if (ev.movementX !== 0 || ev.movementY !== 0) this.selectSlash(i);
      });
      return { row, el };
    });
    this.menu.replaceChildren(
      ...(['Modes', 'Commands', 'Skills', 'Second brains'] as const).flatMap((name) => {
        const items = this.menuItems.filter((x) => x.row.group === name).map((x) => x.el);
        return items.length > 0 ? [h('div', { class: 'slash-group', role: 'group', 'aria-label': name }, h('div', { class: 'slash-head', 'aria-hidden': 'true' }, name), ...items)] : [];
      }),
    );
    setHidden(this.menu, false);
    this.input.setAttribute('aria-expanded', 'true');
    this.menuIndex = -1;
    this.selectSlash(kept >= 0 ? kept : rowToSelect(rows, value.slice(0, selectionStart), before));
  }

  private selectSlash(i: number): void {
    if (i === this.menuIndex) return;
    this.menuIndex = i;
    this.menuItems.forEach((x, j) => x.el.setAttribute('aria-selected', String(j === i)));
    this.menuItems[i]?.el.scrollIntoView({ block: 'nearest' });
    this.input.setAttribute('aria-activedescendant', `slash-${i}`);
  }

  /** Takes the menu away until the user types on. */
  private closeSlash(): void {
    this.typing = undefined;
    this.hideSlash();
  }

  private hideSlash(): void {
    if (!this.slashOpen) return;
    this.menuItems = [];
    this.menuIndex = -1;
    this.menu.replaceChildren();
    setHidden(this.menu, true);
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  /**
   * Puts the row's text into the field, with the cursor behind it. `run` sends a mode or a
   * command right away; a skill waits for the user's request.
   */
  private pickSlash(i: number, run = true): void {
    const row = this.menuItems[i]?.row;
    if (!row) return;
    this.fill(row.text, row.cursor);
    if (row.act === 'run' && run && !this.busy) this.submit();
  }

  /** Arrow keys move, Enter chooses, Tab completes and Esc closes. True when the key was the menu's. */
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
        this.escaped = true; // until another "/" or "@" is typed: this one can be plain text
        this.hideSlash();
        break;
      default:
        return false;
    }
    ev.preventDefault();
    return true;
  }

  /** Enter sends, and Tab takes the next step into the empty field. Esc stops a reply through main.ts, which listens on the whole view. */
  private onKey(ev: KeyboardEvent): void {
    if (this.onSlashKey(ev)) return;
    if (ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey && this.takeNext()) ev.preventDefault();
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!this.busy) this.submit();
    }
  }

  private onSendClick(): void {
    if (this.busy) this.actions.onStop();
    else this.submit();
  }

  /** Files alone are a message too. */
  private get isEmpty(): boolean {
    return this.input.value.trim() === '' && this.files.childElementCount === 0;
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (this.isEmpty) return;
    this.actions.onSend(text);
    // the step belongs to the reply before this message; a command such as /build leaves it in place
    if (!isCommand(text)) this.next = undefined;
    this.setDraft('');
    this.actions.onDraft('');
  }

  private refreshSend(): void {
    const label = this.busy ? 'Stop' : 'Send';
    // a click on an icon that is replaced before the button is released gets lost
    if (this.send.getAttribute('aria-label') !== label) this.send.replaceChildren(icon(this.busy ? 'stop' : 'arrowUp'));
    this.send.setAttribute('aria-label', label);
    this.send.classList.toggle('stop', this.busy);
    this.send.title = this.busy ? 'Stop (Esc)' : 'Send (Enter)';
    this.send.disabled = !this.busy && this.isEmpty;
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    const max = Math.max(120, window.innerHeight * MAX_LINES_HEIGHT);
    this.input.style.height = `${Math.min(this.input.scrollHeight, max)}px`;
  }
}
