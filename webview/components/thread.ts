import type { ChatMessageView, MessageStatus } from '../../src/ui/protocol';
import { stripThinking } from '../../src/shared/think';
import { h, setHidden } from '../dom';
import { icon } from '../icons';
import { renderMarkdown } from '../markdown';

export interface ThreadActions {
  onRetry(): void;
  onCopy(text: string): void;
  onLink(url: string): void;
  /** called after content changed, so the view can keep the bottom in sight */
  onRendered(): void;
}

interface Node {
  message: ChatMessageView;
  el: HTMLElement;
  body: HTMLElement;
  foot?: HTMLElement;
}

/** The message list. Streaming updates are batched per animation frame. */
export class Thread {
  readonly el = h('div', { class: 'thread', role: 'log', 'aria-live': 'off' });
  private readonly announcer = h('div', { class: 'sr-only', 'aria-live': 'polite' });
  private readonly nodes = new Map<string, Node>();
  private readonly dirty = new Set<string>();
  private frame = 0;

  constructor(private readonly actions: ThreadActions) {
    this.el.append(this.announcer);
    this.el.addEventListener('click', (ev) => this.onClick(ev));
  }

  get isEmpty(): boolean {
    return this.nodes.size === 0;
  }

  set(messages: ChatMessageView[]): void {
    this.clear();
    for (const m of messages) this.add(m);
  }

  clear(): void {
    for (const node of this.nodes.values()) node.el.remove();
    this.nodes.clear();
    this.dirty.clear();
  }

  add(message: ChatMessageView): void {
    const m = { ...message };
    let node: Node;
    if (m.role === 'user') {
      const body = h('div', { class: 'bubble' });
      body.textContent = m.text;
      node = { message: m, el: h('div', { class: 'msg user' }, body), body };
    } else {
      const body = h('div', { class: 'md' });
      const foot = h('div', { class: 'msg-foot' });
      node = { message: m, el: h('div', { class: 'msg assistant' }, body, foot), body, foot };
    }
    this.nodes.set(m.id, node);
    this.el.insertBefore(node.el, this.announcer);
    if (m.role === 'assistant') this.renderAssistant(node);
    this.refreshRetry();
    this.actions.onRendered();
  }

  delta(id: string, delta: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    node.message.text += delta;
    this.schedule(id);
  }

  end(id: string, status: MessageStatus, error?: string, note?: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    Object.assign(node.message, { status, error, note });
    this.dirty.delete(id);
    this.renderAssistant(node);
    this.refreshRetry();
    if (status === 'done') this.announcer.textContent = 'Reply finished.';
    else if (status === 'error') this.announcer.textContent = `Error: ${error ?? ''}`;
    this.actions.onRendered();
  }

  remove(id: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    node.el.remove();
    this.nodes.delete(id);
    this.refreshRetry();
  }

  private schedule(id: string): void {
    this.dirty.add(id);
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      for (const dirtyId of this.dirty) {
        const node = this.nodes.get(dirtyId);
        if (node) this.renderAssistant(node);
      }
      this.dirty.clear();
      this.actions.onRendered();
    });
  }

  private renderAssistant(node: Node): void {
    const m = node.message;
    const { text, thinking } = stripThinking(m.text);
    node.body.innerHTML = text.trim() ? renderMarkdown(text) : '';
    const foot = node.foot as HTMLElement;
    foot.replaceChildren();

    if (m.status === 'streaming') {
      foot.append(h('span', { class: 'stream-dot', 'aria-hidden': 'true' }));
      if (thinking && !text.trim()) foot.append(h('span', { class: 'meta' }, 'Thinking…'));
      return;
    }
    if (m.status === 'stopped') foot.append(h('span', { class: 'meta' }, 'Stopped'));
    if (m.status === 'done' && !text.trim()) foot.append(h('span', { class: 'meta' }, 'The model sent an empty reply.'));
    if (m.note) foot.append(h('span', { class: 'meta' }, m.note));
    if (m.status === 'error') {
      foot.append(
        h(
          'div',
          { class: 'notice danger', role: 'alert' },
          icon('alert'),
          h('span', { class: 'notice-text' }, m.error ?? 'Something went wrong.'),
          h('button', { class: 'text-btn retry', type: 'button', onclick: () => this.actions.onRetry() }, 'Retry'),
        ),
      );
    }
  }

  /** Only the last reply can be retried. */
  private refreshRetry(): void {
    const ids = [...this.nodes.keys()];
    const lastId = ids[ids.length - 1];
    for (const [id, node] of this.nodes) {
      const retry = node.foot?.querySelector('.retry');
      if (retry) setHidden(retry, id !== lastId);
    }
  }

  private onClick(ev: Event): void {
    const target = ev.target as HTMLElement;
    const copy = target.closest('.code-copy');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('code');
      if (code) {
        this.actions.onCopy(code.textContent ?? '');
        copy.textContent = 'Copied';
        setTimeout(() => {
          copy.textContent = 'Copy';
        }, 1200);
      }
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
