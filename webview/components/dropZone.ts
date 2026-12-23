import { type DroppedItems, isResourceDrag, readDrop } from '../../src/shared/dropData';
import { h } from '../dom';
import { icon } from '../icons';

/**
 * Drop files and folders from VS Code's Explorer or editor tabs on the chat to pin them.
 *
 * VS Code hands a drag that starts in its own window to a webview only while Shift is held, and on
 * some systems not even then; the Focus view under the chat always takes it. Files dragged from the
 * operating system are left to VS Code, which opens them in an editor: a webview can't see their paths.
 */
export function createDropZone(onDrop: (items: DroppedItems) => void): HTMLElement {
  const zone = h(
    'div',
    { class: 'drop-zone', 'aria-hidden': 'true' },
    h('div', { class: 'drop-card' }, icon('pin'), h('span', { class: 'drop-title' }, 'Drop to add to the focus'), h('span', { class: 'drop-hint' }, 'Files and folders from this workspace')),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    clearTimeout(timer);
    zone.classList.remove('on');
  };
  // a drag's data types can be read while it moves; its data only on drop
  const ours = (e: DragEvent): e is DragEvent & { dataTransfer: DataTransfer } => e.dataTransfer !== null && isResourceDrag(e.dataTransfer.types);

  const over = (e: DragEvent): void => {
    if (!ours(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    zone.classList.add('on');
    clearTimeout(timer);
    // dragover repeats while the pointer is over the view, so a pause means the drag has gone
    timer = setTimeout(hide, 300);
  };
  document.addEventListener('dragenter', over);
  document.addEventListener('dragover', over);
  document.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) hide();
  });
  document.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    hide();
    const data = e.dataTransfer;
    const items = readDrop(Array.from(data.types), (type) => data.getData(type));
    if (items.uris.length > 0 || items.paths.length > 0) onDrop(items);
  });
  return zone;
}
