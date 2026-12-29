import type { ToolItem } from '../../src/shared/protocol';
import { plural } from '../../src/shared/text';
import { h, setHidden } from '../dom';
import { icon } from '../icons';

/** The line below the chat that takes back all changes since the latest message. A single one has its Undo in its row. */
export function createUndoLine(onUndoAll: () => void) {
  const text = h('span');
  const title = 'Put the files back the way they were before your latest message. Files that only a command changed stay as they are.';
  const el = h('div', { class: 'undo-line hidden' }, text, h('button', { class: 'text-btn in-row', type: 'button', title, onclick: onUndoAll }, icon('undo'), 'Undo all'));
  return {
    el,
    set(steps: readonly ToolItem[]): void {
      text.textContent = `${plural(steps.length, 'change')} in ${plural(new Set(steps.map((s) => s.path)).size, 'file')}`;
      setHidden(el, steps.length < 2);
    },
  };
}
