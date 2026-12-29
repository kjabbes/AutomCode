import type { ContextInfo } from '../../src/shared/protocol';
import { h, setHidden } from '../dom';
import { formatTokens } from './composer';

export interface ContextLineActions {
  onCompact(): void;
}

/** From here the Compact link shows; from WARN_AT the line takes the warn colour (ARCHITECTURE.md, section 14). */
const COMPACT_AT = 70;
const WARN_AT = 90;

/**
 * The thin line above the composer: how full the model's context is. Hidden until the chat has a reply
 * or a refusal as too long; the tooltip says how the number was found and what the server reported about the model.
 */
export function createContextLine(actions: ContextLineActions) {
  const fill = h('span', { class: 'ctx-fill' });
  const bar = h('span', { class: 'ctx-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  const compact = h('button', { class: 'text-btn ctx-compact', type: 'button', onclick: () => actions.onCompact() }, 'Compact');
  const pct = h('span', { class: 'ctx-pct', 'aria-hidden': 'true' });
  const el = h('div', { class: 'ctx-line' }, bar, compact, pct);
  let info: ContextInfo | undefined;
  let busy = false;

  function render(): void {
    setHidden(el, !info);
    if (!info) return;
    const p = info.size > 0 ? Math.min(100, Math.round((info.used / info.size) * 100)) : 0;
    const about = info.estimated ? '≈' : '';
    fill.style.setProperty('width', `${p}%`);
    el.classList.toggle('warn', p >= WARN_AT);
    pct.textContent = `${p} %`;
    bar.setAttribute('aria-valuenow', String(p));
    bar.setAttribute('aria-valuetext', `Context ${p} % full: ${about}${formatTokens(info.used)} of ${formatTokens(info.size)} tokens`);
    setHidden(compact, !(p >= COMPACT_AT && info.canCompact));
    compact.disabled = busy;
    compact.title = busy ? 'Compact once the reply is finished' : 'Summarise the older turns to free space. The chat and the transcript keep everything.';
    const lines = [
      `Context: ${about}${formatTokens(info.used)} of ${formatTokens(info.size)} tokens (${p} %).`,
      info.estimated ? "Estimated from the text; the server's own count corrects it after replies." : "Based on the server's own count.",
    ];
    if (info.memory) lines.push('The project notes are loaded.');
    lines.push(...info.notes);
    lines.push('From 85 %, AutomCode summarises the older turns by itself.');
    el.title = lines.join('\n');
  }

  render();
  return {
    el,
    set(next: ContextInfo | undefined): void {
      info = next;
      render();
    },
    setBusy(next: boolean): void {
      busy = next;
      render();
    },
  };
}
