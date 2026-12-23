/**
 * Reasoning models wrap their thinking in <think>…</think>. It is never shown and
 * never sent back to the model. Shared by the extension host and the webview.
 */
export function stripThinking(raw: string): { text: string; thinking: boolean } {
  let text = raw.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
  const open = text.indexOf('<think>');
  if (open >= 0) return { text: text.slice(0, open), thinking: true };
  return { text, thinking: false };
}
