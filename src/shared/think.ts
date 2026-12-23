/**
 * Reasoning models wrap their thinking in <think>…</think>. It is never shown and
 * never sent back to the model. Shared by the extension host and the webview.
 */
export function stripThinking(raw: string): { text: string; thinking: boolean } {
  let text = raw;
  // a server without a reasoning parser drops the opening tag: everything before a lone </think> is thinking
  const close = text.indexOf('</think>');
  const first = text.indexOf('<think>');
  if (close >= 0 && (first < 0 || first > close)) text = text.slice(close + 8).replace(/^\s+/, '');
  text = text.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
  const open = text.indexOf('<think>');
  if (open >= 0) return { text: text.slice(0, open), thinking: true };
  return { text, thinking: false };
}

/**
 * Models without native tools call them in a ```tool block (see agent/toolText.ts).
 * The block is cut from what people see, also while it is still streaming.
 */
export function stripToolBlocks(text: string): string {
  const start = text.search(/```tool\b|<tool_call>/);
  return start >= 0 ? text.slice(0, start).trimEnd() : text;
}

/** What the chat shows of a reply: no thinking, no tool blocks. */
export function visibleText(raw: string): { text: string; thinking: boolean } {
  const { text, thinking } = stripThinking(raw);
  return { text: stripToolBlocks(text), thinking };
}
