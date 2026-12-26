import { type DroppedItems, isResourceDrag, readDrop } from '../../src/shared/dropData';
import { h } from '../dom';
import { icon } from '../icons';

/**
 * Drop files and folders on the chat: from VS Code's Explorer or editor tabs to pin them, and files from the operating
 * system to attach them. From there a page gets no paths, only what the files hold.
 *
 * VS Code keeps a drag from its webviews unless Shift is held, once the drag starts in its window or passes another part of
 * it, and on some systems even with Shift; the Focus view under the chat always takes it.
 */
export function createDropZone(onDrop: (items: DroppedItems) => void, onFiles: (files: File[]) => void): HTMLElement {
  const title = h('span', { class: 'drop-title' });
  const hint = h('span', { class: 'drop-hint' });
  const card = h('div', { class: 'drop-card' });
  const zone = h('div', { class: 'drop-zone', 'aria-hidden': 'true' }, card);
  const show = (files: boolean): void => {
    title.textContent = files ? 'Drop to attach' : 'Drop to add to the focus';
    hint.textContent = files ? 'The files go with your next message' : 'Files and folders from this workspace';
    card.replaceChildren(icon(files ? 'clip' : 'pin'), title, hint);
    zone.classList.add('on');
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    clearTimeout(timer);
    zone.classList.remove('on');
  };
  // a drag's data types can be read while it moves; its data only on drop
  const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') === true;
  const ours = (e: DragEvent): e is DragEvent & { dataTransfer: DataTransfer } => e.dataTransfer !== null && (hasFiles(e) || isResourceDrag(e.dataTransfer.types));

  const over = (e: DragEvent): void => {
    if (!ours(e)) return;
    e.preventDefault();
    // files that come straight from another window: VS Code's part of this page would tell it to take the drag away
    if (hasFiles(e)) e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    show(hasFiles(e));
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
    if (hasFiles(e)) return onFiles(Array.from(data.files));
    const items = readDrop(Array.from(data.types), (type) => data.getData(type));
    if (items.uris.length > 0 || items.paths.length > 0) onDrop(items);
  });
  return zone;
}
