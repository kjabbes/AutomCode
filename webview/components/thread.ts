import { type Approval, type AssistantItem, type CardItem, type DiffLine, FLAG_LABEL, isWaiting, type NoteFlag, type NoticeItem, type RowTool, type ThreadItem, type ToolItem } from '../../src/shared/protocol';
import { plural } from '../../src/shared/text';
import { hideNext, visibleText } from '../../src/shared/think';
import { h, setHidden } from '../dom';
import { icon, IconName } from '../icons';
import { renderMarkdown } from '../markdown';
import { fileCard } from './fileCard';

export interface ThreadActions {
  onRetry(): void;
  onEditTemplates(): void;
  onCopy(text: string): void;
  onLink(url: string): void;
  onDecide(id: string, choice: string, text?: string): void;
  onUndo(id: string): void;
  onOpenDiff(id: string): void;
  onOpenFile(path: string): void;
  onOpenSkillsFolder(): void;
  /** a mode or a skill in the list of /skills */
  onOpenInstructions(name: string): void;
  /** called after content changed, so the view can keep the bottom in sight */
  onRendered(): void;
}

const TOOL_ICONS: Record<RowTool, IconName> = {
  read_file: 'file',
  list_files: 'folder',
  search_code: 'search',
  ask_user: 'help',
  read_link: 'globe',
  read_skill: 'list',
  replace_in_file: 'edit',
  write_file: 'edit',
  delete_file: 'trash',
  run_command: 'terminal',
  run_diag_script: 'terminal',
  remember: 'bookmark',
  check_system: 'computer',
  save_page: 'library',
  read_scan: 'file',
  unknown: 'alert',
};

/** Rows whose file can be opened from the row. */
const OPENS_FILE = new Set<RowTool>(['read_file', 'replace_in_file', 'write_file', 'run_diag_script', 'check_system', 'save_page', 'remember', 'read_scan']);

/** What the button for the file is called where the title doesn't name it. */
const OPEN_LABEL: Partial<Record<RowTool, string>> = { run_diag_script: 'Open the script', check_system: 'Open the script', remember: 'Open the notes', read_scan: 'Open the text' };

const STATE_WORDS: Partial<Record<ToolItem['state'], string>> = {
  waiting: 'waiting for you',
  stopped: 'stopped',
  undone: 'undone',
};

interface ToolParts {
  toggle: HTMLButtonElement;
  chev: HTMLElement;
  ico: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  actions: HTMLElement;
  purpose: HTMLElement;
  details: HTMLElement;
  card: HTMLElement;
  /** what the card shows now, so updates don't rebuild it (and lose typed text) */
  cardKey: string;
  /** the same for the buttons of the row, which would lose the keyboard focus */
  actionsKey: string;
}

interface Node {
  item: ThreadItem;
  el: HTMLElement;
  body?: HTMLElement;
  foot?: HTMLElement;
  /** what the user attached */
  files?: HTMLElement;
  tool?: ToolParts;
}

/** The thread: messages, tool rows with their cards, plan and pause cards, notices. */
export class Thread {
  readonly el = h('div', { class: 'thread', role: 'log', 'aria-live': 'off' });
  private readonly announcer = h('div', { class: 'sr-only', 'aria-live': 'polite' });
  private readonly nodes = new Map<string, Node>();
  private readonly dirty = new Set<string>();
  private readonly expanded = new Set<string>();
  private frame = 0;
  private busy = false;

  constructor(private readonly actions: ThreadActions) {
    this.el.append(this.announcer);
    this.el.addEventListener('click', (ev) => this.onClick(ev));
  }

  get isEmpty(): boolean {
    return this.nodes.size === 0;
  }

  get items(): ThreadItem[] {
    return [...this.nodes.values()].map((node) => node.item);
  }

  /** The next step that the latest reply suggests; none once something came after that reply. */
  get next(): string | undefined {
    const last = this.items.at(-1);
    return last?.kind === 'assistant' ? last.next : undefined;
  }

  /** True while a card stops the turn. */
  get atCard(): boolean {
    return this.items.some(isWaiting);
  }

  /** Shows a whole chat. The page goes to its end only afterwards: once per item, that took seconds in a long chat. */
  set(items: ThreadItem[]): void {
    this.clear();
    for (const item of items) this.append(item);
  }

  clear(): void {
    for (const node of this.nodes.values()) node.el.remove();
    this.nodes.clear();
    this.dirty.clear();
    this.expanded.clear();
    this.actions.onRendered();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    for (const node of this.nodes.values()) {
      if (node.item.kind === 'card' && node.item.card === 'plan' && node.item.state === 'open') this.render(node);
    }
  }

  add(item: ThreadItem): void {
    this.append(item);
    if (item.kind === 'notice' && item.passing) this.announcer.textContent = item.text; // later there is nothing left to read
    this.actions.onRendered();
  }

  /** Items come straight from a host message, so the thread may keep and change them. */
  private append(item: ThreadItem): void {
    const node = this.create(item);
    this.nodes.set(item.id, node);
    // the announcer stays the last child: the stylesheet's Retry rule counts on it
    this.el.insertBefore(node.el, this.announcer);
    this.render(node);
  }

  update(item: ThreadItem): void {
    const node = this.nodes.get(item.id);
    if (!node) {
      this.add(item);
      return;
    }
    const before = node.item;
    node.item = item;
    this.dirty.delete(item.id);
    this.render(node);
    this.announce(before, node.item);
    this.actions.onRendered();
  }

  delta(id: string, delta: string): void {
    const node = this.nodes.get(id);
    if (!node || node.item.kind !== 'assistant') return;
    node.item.text += delta;
    this.schedule(id);
  }

  remove(id: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    node.el.remove();
    this.nodes.delete(id);
    this.expanded.delete(id);
    this.actions.onRendered();
  }

  private announce(before: ThreadItem, after: ThreadItem): void {
    if (after.kind === 'assistant' && before.kind === 'assistant' && before.status === 'streaming') {
      if (after.status === 'done') this.announcer.textContent = after.next ? `Reply finished. Suggested next step: ${after.next}. In the empty message field, Tab takes it.` : 'Reply finished.';
      else if (after.status === 'error') this.announcer.textContent = `Error: ${after.error ?? ''}`;
      else if (after.note) this.announcer.textContent = after.note;
    } else if (after.kind === 'tool' && after.state === 'waiting' && after.approval && (before.kind !== 'tool' || before.state !== 'waiting')) {
      this.announcer.textContent = `AutomCode is waiting for you: ${after.title}.`;
    }
  }

  private schedule(id: string): void {
    this.dirty.add(id);
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      for (const dirtyId of this.dirty) {
        const node = this.nodes.get(dirtyId);
        if (node) this.render(node);
      }
      this.dirty.clear();
      this.actions.onRendered();
    });
  }

  // ---------- building ----------

  private create(item: ThreadItem): Node {
    switch (item.kind) {
      case 'user': {
        const files = h('div', { class: 'files', role: 'list', 'aria-label': 'Attached files' });
        const body = h('div', { class: 'bubble' });
        return { item, el: h('div', { class: 'msg user' }, files, body), body, files };
      }
      case 'assistant': {
        const body = h('div', { class: 'md' });
        const foot = h('div', { class: 'msg-foot' });
        return { item, el: h('div', { class: 'msg assistant' }, body, foot), body, foot };
      }
      case 'tool':
        return this.createTool(item);
      case 'card':
        return { item, el: h('div', { class: 'flow-card' }) };
      case 'notice':
        return { item, el: h('div', { class: 'notice-line', role: 'note' }) };
    }
  }

  private createTool(item: ToolItem): Node {
    const chev = h('span', { class: 'tool-chev', 'aria-hidden': 'true' }, icon('chevronRight'));
    const ico = h('span', { class: 'tool-ico', 'aria-hidden': 'true' });
    const title = h('span', { class: 'tool-title' });
    const meta = h('span', { class: 'tool-meta' });
    const toggle = h('button', { class: 'tool-toggle', type: 'button' }, chev, ico, title, meta);
    toggle.addEventListener('click', () => {
      const id = item.id;
      if (this.expanded.has(id)) this.expanded.delete(id);
      else this.expanded.add(id);
      const node = this.nodes.get(id);
      if (node) this.render(node);
    });
    const actions = h('span', { class: 'tool-actions' });
    const purpose = h('p', { class: 'tool-purpose' });
    const details = h('pre', { class: 'tool-details' });
    const card = h('div', { class: 'approval-slot' });
    const el = h('div', { class: 'tool' }, h('div', { class: 'tool-head' }, toggle, actions), purpose, details, card);
    return { item, el, tool: { toggle, chev, ico, title, meta, actions, purpose, details, card, cardKey: '', actionsKey: '' } };
  }

  // ---------- rendering ----------

  private render(node: Node): void {
    const item = node.item;
    switch (item.kind) {
      case 'user':
        (node.body as HTMLElement).textContent = item.text;
        node.files?.replaceChildren(...(item.files ?? []).map((f) => fileCard(f, { onOpen: f.path === undefined ? undefined : () => this.actions.onOpenFile(f.path as string) })));
        return;
      case 'assistant':
        this.renderAssistant(node, item);
        return;
      case 'tool':
        this.renderTool(node, item);
        return;
      case 'card':
        this.renderCard(node, item);
        return;
      case 'notice':
        this.renderNotice(node, item);
        return;
    }
  }

  /**
   * A notice can carry more: the summary that replaced older turns opens on click, and /skills lists the
   * modes and skills, each a button that opens its instructions, and shows their folder.
   */
  private renderNotice(node: Node, n: NoticeItem): void {
    const parts = [h('span', null, n.text)];
    for (const group of new Set(n.entries?.map((e) => e.group))) {
      const rows = (n.entries ?? []).filter((e) => e.group === group).map((e) =>
        h(
          'li',
          null,
          h('button', { class: 'text-btn entry-name', type: 'button', title: `Open the instructions of /${e.name}`, onclick: () => this.actions.onOpenInstructions(e.name) }, `/${e.name}`),
          h('span', { class: 'entry-hint' }, e.hint),
        ),
      );
      parts.push(h('div', { class: 'entry-head' }, group), h('ul', { class: 'entries', 'aria-label': group }, ...rows));
    }
    if (n.details) {
      const body = h('div', { class: 'md notice-md' });
      body.innerHTML = renderMarkdown(n.details);
      parts.push(n.label ? h('details', { class: 'notice-details' }, h('summary', null, n.label), body) : body);
    }
    if (n.action === 'openSkillsFolder') {
      parts.push(h('button', { class: 'text-btn', type: 'button', onclick: () => this.actions.onOpenSkillsFolder() }, 'Open the skills folder'));
    }
    node.el.replaceChildren(icon('info'), h('div', { class: 'notice-body' }, ...parts));
  }

  private renderAssistant(node: Node, m: AssistantItem): void {
    const { text: visible, thinking } = visibleText(m.text);
    // the host takes the next step off once the reply is finished
    const text = m.quiet ? '' : m.status === 'streaming' ? hideNext(visible) : visible;
    const body = node.body as HTMLElement;
    const next = h('template');
    next.innerHTML = text.trim() ? renderMarkdown(text) : '';
    patch(body, next.content);
    const foot = node.foot as HTMLElement;
    foot.replaceChildren();

    if (m.status === 'streaming') {
      foot.append(h('span', { class: 'stream-dot', 'aria-hidden': 'true' }));
      // a note before the end: the server is busy, and when AutomCode asks it again
      const sign = m.note ?? m.progress ?? (thinking && !text.trim() ? 'Thinking…' : undefined);
      if (sign) foot.append(h('span', { class: 'meta' }, sign));
      return;
    }
    // a mode with its own model names it, so a plan from another model is easy to tell apart
    if (m.routed && m.model) foot.append(h('span', { class: 'meta', title: `Written by ${m.model}${m.server ? ` on ${m.server}` : ''}` }, m.server ? `${m.model} · ${m.server}` : m.model));
    if (m.status === 'stopped') foot.append(h('span', { class: 'meta' }, 'Stopped'));
    if (m.status === 'done' && !text.trim() && !m.note) foot.append(h('span', { class: 'meta' }, 'The model sent an empty reply.'));
    if (m.note) foot.append(h('span', { class: 'meta' }, m.note));
    if (m.status === 'stopped') foot.append(this.retryButton());
    if (m.status !== 'error' && text.trim()) foot.append(h('button', { class: 'text-btn copy', type: 'button', title: 'Copy the whole reply', onclick: (ev) => this.copy(ev.currentTarget as Element, text) }, 'Copy'));
    if (m.status === 'error') {
      foot.append(
        h(
          'div',
          { class: 'notice danger', role: 'alert' },
          icon('alert'),
          h('span', { class: 'notice-text' }, m.error ?? 'Something went wrong.'),
          h(
            'span',
            { class: 'notice-actions retry' },
            m.refused &&
              h(
                'button',
                { class: 'text-btn', type: 'button', title: 'Opens the file that says what AutomCode sends to each API. Change it, save it, then press Retry', onclick: () => this.actions.onEditTemplates() },
                'Edit template',
              ),
            this.retryButton(),
          ),
        ),
      );
    }
  }

  private retryButton(): HTMLButtonElement {
    return h('button', { class: 'text-btn retry', type: 'button', onclick: () => this.actions.onRetry() }, 'Retry');
  }

  private renderTool(node: Node, t: ToolItem): void {
    const p = node.tool as ToolParts;
    node.el.className = `tool ${t.state}${t.enough ? ' two-lines' : ''}`;
    p.ico.replaceChildren(icon(TOOL_ICONS[t.tool] ?? 'alert'));
    // the card says it as long as it is open
    const purpose = t.state === 'waiting' ? undefined : t.purpose;
    // the verb, the folders and the file: where the row is too narrow, only the folders are cut. Very short ones need no more room than "…"
    const cut = /^(\S+ )(.{4,})([\\/][^\\/]+)$/.exec(t.title)?.slice(1);
    const parts = cut && t.path?.endsWith(cut[2].slice(1)) ? cut : undefined;
    p.title.classList.toggle('in-parts', Boolean(parts));
    p.title.replaceChildren(...(parts ?? [t.title]).map((part) => h('span', null, part)));
    p.title.title = [purpose, t.path ?? t.title].filter(Boolean).join('\n');

    const stateWord = STATE_WORDS[t.state];
    const words = [t.meta, stateWord !== t.meta ? stateWord : undefined].filter((w): w is string => Boolean(w));
    p.meta.replaceChildren(words.join(' · '));
    if (t.masked) p.meta.append(h('span', { class: 'masked', title: 'Values that looked like secrets were masked before the model saw them' }, icon('lock'), plural(t.masked, 'secret') + ' masked'));
    // The meta is the first thing cut in a narrow sidebar; the tooltip keeps it readable.
    p.meta.title = [...words, t.masked ? `${plural(t.masked, 'secret')} masked` : ''].filter(Boolean).join(' · ');
    // from the parts of the title, a screen reader would get a path with blanks in it
    p.toggle.setAttribute('aria-label', `${t.title} ${p.meta.title}`.trim());

    const hasDetails = Boolean(t.details || purpose);
    const open = hasDetails && this.expanded.has(t.id);
    p.toggle.disabled = !hasDetails;
    p.toggle.setAttribute('aria-expanded', String(open));
    if (!hasDetails) p.toggle.removeAttribute('aria-expanded');
    p.chev.classList.toggle('open', open);
    p.chev.classList.toggle('none', !hasDetails);
    setHidden(p.purpose, !open || !purpose);
    p.purpose.textContent = purpose ?? '';
    setHidden(p.details, !open || !t.details);
    if (open && p.details.textContent !== (t.details ?? '')) {
      const stick = p.details.scrollHeight - p.details.scrollTop - p.details.clientHeight < 24;
      p.details.textContent = t.details ?? '';
      if (stick) p.details.scrollTop = p.details.scrollHeight;
    }

    const done = t.state !== 'waiting' && t.state !== 'running';
    const file = OPENS_FILE.has(t.tool) && t.state !== 'error' && (t.tool === 'read_file' || done) ? t.path : undefined;
    const diff = t.diff && t.state !== 'error';
    const actionsKey = JSON.stringify([file, diff, t.undo, t.enough]);
    if (actionsKey !== p.actionsKey) {
      p.actionsKey = actionsKey;
      p.actions.replaceChildren();
      if (t.enough) {
        const answer = h('button', { class: 'text-btn in-row', type: 'button', title: 'Answer with the pages that are read by now' }, 'Answer now');
        // like the buttons of a card, it takes one click
        answer.addEventListener('click', () => {
          answer.disabled = true;
          this.actions.onDecide(t.id, 'enough');
        });
        p.actions.append(answer);
      }
      if (file) p.actions.append(this.rowButton('file', OPEN_LABEL[t.tool] ?? `Open ${t.title.replace(/^\S+\s/, '')}`, () => this.actions.onOpenFile(file)));
      if (diff) p.actions.append(this.rowButton('diff', 'Open diff', () => this.actions.onOpenDiff(t.id)));
      if (t.undo === 'available') {
        p.actions.append(h('button', { class: 'text-btn in-row', type: 'button', title: 'Put the file back the way it was before this step', onclick: () => this.actions.onUndo(t.id) }, icon('undo'), 'Undo'));
      }
    }

    const key = t.state === 'waiting' && t.approval ? JSON.stringify(t.approval) : '';
    if (key !== p.cardKey) {
      p.cardKey = key;
      p.card.replaceChildren(key && t.approval ? this.approvalCard(t, t.approval) : '');
    }
  }

  private rowButton(name: IconName, label: string, onclick: () => void): HTMLButtonElement {
    return h('button', { class: 'icon-btn row-btn', type: 'button', title: label, 'aria-label': label, onclick }, icon(name));
  }

  // ---------- cards ----------

  /** Buttons that answer the card. After a click they wait for the host's update. */
  private choice(id: string, label: string, choice: string, primary = false, text?: () => string | undefined): HTMLButtonElement {
    const btn = h('button', { class: primary ? 'btn-primary' : 'btn-ghost', type: 'button' }, label);
    btn.addEventListener('click', () => {
      const value = text?.();
      if (text && !value) return;
      btn.closest('.approval, .flow-card')?.querySelectorAll('button, input').forEach((b) => ((b as HTMLButtonElement).disabled = true));
      this.actions.onDecide(id, choice, value);
    });
    return btn;
  }

  private approvalCard(t: ToolItem, a: Approval): HTMLElement {
    const card = h('div', { class: 'approval', role: 'group', 'aria-label': 'Waiting for your decision' });
    const head = (text: string, extra?: string): HTMLElement => h('div', { class: 'approval-head' }, h('span', { class: 'approval-title' }, text), extra ? h('span', { class: 'approval-meta' }, extra) : null);
    const row = (...buttons: HTMLElement[]): HTMLElement => h('div', { class: 'actions' }, ...buttons);
    const note = (text: string): HTMLElement => h('p', { class: 'approval-note' }, text);
    const purpose = (text: string): HTMLElement => h('p', { class: 'approval-purpose' }, text);

    switch (a.type) {
      case 'edit': {
        card.append(
          head(a.isNew ? `Create ${a.path}?` : `Change ${a.path}?`, a.isNew ? plural(a.added, 'line') : `+${a.added} −${a.removed}`),
          diffPreview(a.diff, a.notes !== undefined),
          ...(a.notes ?? []).map((n) => note(n)),
          row(
            this.choice(t.id, a.isNew ? 'Create' : 'Apply', 'apply', true),
            h('button', { class: 'btn-ghost', type: 'button', onclick: () => this.actions.onOpenDiff(t.id) }, icon('diff'), 'Open diff'),
            this.choice(t.id, 'Reject', 'reject'),
          ),
        );
        break;
      }
      case 'delete':
        card.append(
          head(`Delete ${a.path}?`, a.lines ? plural(a.lines, 'line') : undefined),
          note('You can undo this afterwards.'),
          row(this.choice(t.id, 'Delete', 'delete', true), this.choice(t.id, 'Keep', 'keep')),
        );
        break;
      case 'command':
        card.append(
          head('Run this command?'),
          a.purpose ? purpose(a.purpose) : note("The model didn't say what this is for."),
          h('pre', { class: 'approval-cmd' }, h('code', null, a.command)),
          note(`In ${a.cwd}. ${a.reason}`),
          row(this.choice(t.id, 'Run', 'run', true), this.choice(t.id, 'Reject', 'reject')),
        );
        break;
      case 'script':
        card.append(
          head(`Run this script on ${a.computer ?? 'this PC'}?`, plural(a.script.split('\n').length, 'line')),
          purpose(a.purpose),
          h('pre', { class: 'approval-cmd script', role: 'group', 'aria-label': 'The script', tabindex: 0 }, h('code', null, a.script)),
          ...scriptFindings(a),
          note(a.computer ? `It runs on ${a.computer}, with the rights you have there.` : `It runs on this PC${a.folder ? `, in ${a.folder},` : ''} with your rights.`),
          row(this.choice(t.id, 'Run', 'run', true), this.choice(t.id, 'Reject', 'reject')),
        );
        break;
      case 'connect': {
        const both = a.ways.length > 1;
        card.append(
          head(`Connect to ${a.computer}?`),
          note('AutomCode signs in there as you and runs a short check that only reads: which system is it? Every script after that asks you first.'),
          note(`${both ? 'SSH uses your own key, PowerShell remoting your Windows account.' : 'SSH uses your own key.'} AutomCode never asks for a password.`),
          row(
            ...a.ways.map((way) => this.choice(t.id, way === 'winrm' ? 'PowerShell remoting' : both ? 'SSH' : 'Connect with SSH', way, way === 'ssh')),
            this.choice(t.id, "Don't connect", 'deny'),
          ),
        );
        break;
      }
      case 'outside':
        card.append(
          head('Allow access outside the focus?'),
          h('pre', { class: 'approval-cmd' }, h('code', null, a.full)),
          note(
            [a.works && `The chat works in ${a.works}.`, a.outsideWorkspace && 'This is outside the workspace.', a.deny && `Deny covers all of ${a.deny} until your next message.`]
              .filter(Boolean)
              .join(' '),
          ),
          row(
            this.choice(t.id, 'Allow once', 'once', true),
            ...(a.add ? [this.addButton(t.id, a.add)] : []),
            this.choice(t.id, 'Deny', 'deny'),
          ),
        );
        break;
      case 'sensitive':
        card.append(
          head(`Share ${a.path} with the model?`),
          note('It may contain passwords or keys. Values that look like secrets are masked either way.'),
          row(this.choice(t.id, 'Share', 'send', true), this.choice(t.id, 'Skip', 'skip')),
        );
        break;
      case 'unsaved':
        card.append(
          head(`Save ${a.path} first?`),
          note('It has unsaved changes in the editor. AutomCode saves them before it changes the file, so nothing is lost.'),
          row(this.choice(t.id, 'Save and go on', 'save', true), this.choice(t.id, 'Cancel', 'cancel')),
        );
        break;
      case 'notes': {
        // of several, each can be left out: the model can be wrong about one
        const boxes = a.old.length > 1 ? a.old.map(() => h('input', { type: 'checkbox', checked: true })) : [];
        const replace = this.choice(t.id, 'Replace', 'apply', true, boxes.length ? () => boxes.flatMap((b, i) => (b.checked ? [i] : [])).join(',') : undefined);
        for (const b of boxes) b.addEventListener('change', () => (replace.disabled = !boxes.some((x) => x.checked)));
        const old = a.old.map((o, i) => ({ why: o.why, el: boxes[i] ? h('label', null, boxes[i], h('span', null, o.text)) : o.text }));
        card.append(
          head(boxes.length ? 'Replace these older notes?' : 'Replace this older note?'),
          ...(Object.keys(FLAG_LABEL) as NoteFlag[]).flatMap((why) => findings(FLAG_LABEL[why], old.filter((o) => o.why === why).map((o) => o.el))),
          ...findings('New note', [a.note]),
          row(replace, this.choice(t.id, boxes.length ? 'Keep all' : 'Keep both', 'both'), this.choice(t.id, 'Cancel', 'reject')),
        );
        break;
      }
      case 'network': {
        const reach =
          a.kind === 'remote'
            ? 'A public address. AutomCode sends one GET request to this link and reads the answer. It sends nothing else, and no key.'
            : a.kind === 'lan'
              ? 'An address on your local network. One GET request, nothing else.'
              : 'This computer. One GET request, nothing else.';
        card.append(
          head('Read this link?'),
          h('pre', { class: 'approval-cmd' }, h('code', null, a.url)),
          note(reach),
          ...(a.given ? [] : [note("The model chose this address: it isn't in your messages or on a page read in this chat.")]),
          row(this.choice(t.id, 'Read once', 'once', true), ...(a.given ? [this.choice(t.id, 'Allow for this chat', 'chat')] : []), this.choice(t.id, "Don't read", 'deny')),
        );
        break;
      }
      case 'question':
        card.append(this.questionCard(t.id, a));
        break;
      default:
        a satisfies never; // a new kind of card needs a case here
    }
    return card;
  }

  /** "Add web/ to focus": a long name is cut, the words around it stay. */
  private addButton(id: string, name: string): HTMLButtonElement {
    const btn = this.choice(id, '', 'add');
    btn.title = `Add ${name} to focus`;
    btn.append('Add ', h('span', { class: 'pin-name' }, name), ' to focus');
    return btn;
  }

  private questionCard(id: string, a: Extract<Approval, { type: 'question' }>): HTMLElement {
    const wrap = h('div', { class: 'question' }, h('p', { class: 'approval-title' }, a.question));
    const options = a.recommended && !a.options.includes(a.recommended) ? [a.recommended, ...a.options] : a.options;
    if (options.length) {
      const list = h('div', { class: 'q-options' });
      for (const opt of options) {
        const btn = this.choice(id, '', 'answer', false, () => opt);
        btn.className = 'q-option';
        btn.replaceChildren(h('span', { class: 'q-text' }, opt), opt === a.recommended ? h('span', { class: 'tag' }, 'Recommended') : '');
        list.append(btn);
      }
      wrap.append(list);
    }
    const input = h('input', { class: 'q-input', type: 'text', placeholder: options.length ? 'Something else…' : 'Your answer', 'aria-label': 'Your answer' });
    const send = this.choice(id, '', 'answer', false, () => input.value.trim() || undefined);
    send.className = 'icon-btn q-send';
    send.setAttribute('aria-label', 'Send answer');
    send.title = 'Send answer (Enter)';
    send.append(icon('send'));
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        send.click();
      }
    });
    wrap.append(h('div', { class: 'q-other' }, input, send));
    return wrap;
  }

  private renderCard(node: Node, c: CardItem): void {
    node.el.className = `flow-card ${c.card} ${c.state}`;
    if (c.card === 'plan') {
      if (c.state === 'open') {
        const build = this.choice(c.id, 'Build this plan', 'build', true);
        const keep = this.choice(c.id, 'Keep planning', 'keep');
        build.disabled = this.busy;
        if (this.busy) build.title = 'Wait until the reply is finished';
        node.el.replaceChildren(h('p', { class: 'approval-title' }, 'Ready to build this plan?'), h('div', { class: 'actions' }, build, keep));
      } else {
        node.el.replaceChildren(h('p', { class: 'card-done' }, icon(c.choice === 'build' ? 'check' : 'list'), c.choice === 'build' ? 'Building the plan.' : 'Kept planning.'));
      }
      return;
    }
    if (c.state === 'open') {
      node.el.replaceChildren(
        h('p', { class: 'approval-title' }, c.text ?? 'AutomCode paused.'),
        h('p', { class: 'approval-note' }, 'Go on with this request?'),
        h('div', { class: 'actions' }, this.choice(c.id, 'Continue', 'continue', true), this.choice(c.id, 'Stop', 'stop')),
      );
    } else {
      node.el.replaceChildren(h('p', { class: 'card-done' }, icon('info'), `${c.text ?? 'Paused.'} ${c.choice === 'continue' ? 'Continued.' : 'Stopped here.'}`));
    }
  }

  /** Copies the text, and the button says so for a moment. */
  private copy(button: Element, text: string): void {
    this.actions.onCopy(text);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy'), 1200);
  }

  private onClick(ev: Event): void {
    const target = ev.target as HTMLElement;
    const copy = target.closest('.code-copy');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('code');
      if (code) this.copy(copy, code.textContent ?? '');
      return;
    }
    const link = target.closest('a.link') as HTMLAnchorElement | null;
    if (link) {
      ev.preventDefault();
      const href = link.dataset.href;
      if (href) this.actions.onLink(href);
    }
  }
}

/**
 * Brings what the page shows up to date. A reply grows with every word, and what stays the same in it stays in the page:
 * a selection there would be gone otherwise, and so would a click between two words.
 */
function patch(shown: globalThis.Node, next: globalThis.Node): void {
  const nodes = [...next.childNodes];
  nodes.forEach((node, i) => {
    const old = shown.childNodes[i];
    if (!old) shown.appendChild(node);
    else if (old.isEqualNode(node)) return;
    else if (old instanceof Text && node instanceof Text && node.data.startsWith(old.data)) old.appendData(node.data.slice(old.length));
    else if (old instanceof Element && old.cloneNode().isEqualNode(node.cloneNode())) patch(old, node);
    else shown.replaceChild(node, old);
  });
  while (shown.childNodes.length > nodes.length) shown.lastChild?.remove();
}

/** A short list with its title on a card; nothing without items. */
function findings(title: string, items: readonly (string | HTMLElement)[]): HTMLElement[] {
  return items.length ? [h('p', { class: 'findings-title' }, title), h('ul', { class: 'findings' }, ...items.map((i) => h('li', null, i)))] : [];
}

/** What the check found in a script. The check can miss something, so nothing here says that a script is safe. */
function scriptFindings(a: Extract<Approval, { type: 'script' }>): HTMLElement[] {
  const list = (title: string, items: readonly string[]): HTMLElement[] => findings(title, items.map((i) => h('code', null, i)));
  if (a.problem) return [h('p', { class: 'approval-note' }, `AutomCode couldn't check the script. ${a.problem}`)];
  const found = [...list('Changes something', a.changing), ...list("AutomCode doesn't know what this does", a.unknown)];
  if (found.length === 0) found.push(h('p', { class: 'approval-note' }, 'The check found only commands that read. It can miss something, so read the script.'));
  return [...found, ...list('Outside the focus', a.outside ?? [])];
}

/** `prose`: long lines wrap, because it is a page to read and no code. */
function diffPreview(lines: DiffLine[], prose = false): HTMLElement {
  const inner = h('div', { class: 'diff-inner' });
  for (const l of lines) {
    if (l.kind === 'gap') {
      inner.append(h('div', { class: 'dl gap' }, l.text || '⋯'));
      continue;
    }
    const sign = l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' ';
    const sr = l.kind === 'add' ? 'added: ' : l.kind === 'del' ? 'removed: ' : '';
    inner.append(h('div', { class: `dl ${l.kind}` }, h('span', { class: 'sign', 'aria-hidden': 'true' }, sign), h('span', { class: 'code' }, sr ? h('span', { class: 'sr-only' }, sr) : '', l.text || ' ')));
  }
  return h('div', { class: prose ? 'diff prose' : 'diff', role: 'group', 'aria-label': 'Preview of the change', tabindex: 0 }, inner);
}
