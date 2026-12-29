import type { FileChip } from '../../src/shared/protocol';
import { h } from '../dom';
import { icon } from '../icons';
import { drawThumb } from '../pictures';

/** A file that goes with a message: in the message field, where it can be removed, and in the message, where a click opens it. */
export function fileCard(file: FileChip, { onOpen, onRemove }: { onOpen?: () => void; onRemove?: () => void }): HTMLElement {
  const body = [
    h('span', { class: 'file-pic', 'aria-hidden': 'true' }, file.thumb ? drawThumb(file.thumb) : icon(file.picture ? 'picture' : 'file')),
    h('span', { class: 'file-text' }, h('span', { class: 'file-name' }, file.label), h('span', { class: 'file-what' }, file.what)),
  ];
  return h(
    'span',
    { class: 'file-card', role: 'listitem', title: `${file.label}\n${file.what}` },
    onOpen ? h('button', { class: 'file-open', type: 'button', title: `Open ${file.label}`, onclick: onOpen }, ...body) : h('span', { class: 'file-open' }, ...body),
    onRemove && h('button', { class: 'chip-x', type: 'button', title: `Remove ${file.label}`, 'aria-label': `Remove ${file.label}`, onclick: onRemove }, icon('close')),
  );
}
