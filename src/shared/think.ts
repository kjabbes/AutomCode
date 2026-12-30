import { commandIn, modeIn } from './slash';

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

/** Whether this place in a reply is in a code block: a call there is an example. */
export const inCodeBlock = (text: string, at: number): boolean => (text.slice(0, Math.max(at, 0)).match(/^[ \t]*```/gm)?.length ?? 0) % 2 === 1;

/**
 * Where a line begins with <function=…>, a call that the server didn't understand, or with what a server left of it:
 * =read_file> and then an argument, or the end. -1 for none.
 */
export function functionTag(text: string): number {
  const at = text.search(/^[ \t]*(?:<function=[\w.-]+>|<?(?:function)?=[\w.-]+>\s*<(?:(?:parameter)?=|\/function>))/m);
  return inCodeBlock(text, at) ? -1 : at;
}

/**
 * Models without native tools call them in a ```tool block (see agent/toolText.ts).
 * The block is cut from what people see, also while it is still streaming.
 */
export function stripToolBlocks(text: string): string {
  const starts = [text.search(/```tool\b|<tool_call>/), functionTag(text)].filter((at) => at >= 0);
  return starts.length > 0 ? text.slice(0, Math.min(...starts)).trimEnd() : text;
}

/** What the chat shows of a reply: no thinking, no tool blocks. */
export function visibleText(raw: string): { text: string; thinking: boolean } {
  const { text, thinking } = stripThinking(raw);
  return { text: stripToolBlocks(text), thinking };
}

/** The tool block that a reply ends with, as far as it is written; empty without one. */
export function toolBlockIn(raw: string): string {
  const { text } = stripThinking(raw);
  return text.slice(stripToolBlocks(text).length);
}

/** More than the 12 words that the model is asked for need. */
const MAX_NEXT = 160;
const NEXT_LINE = /^(?:[-*>]\s+)?([*_]*)next(?: step)?([*_]*):([*_]*)(.*)$/i;
/** "none", "Nothing else is needed.", or no word at all */
const NO_STEP = /^[^\p{L}\p{N}]*(?:(?:none|nothing|n\/a|no (?:next|further|more|other|action|suggestion))\b.*)?$/iu;
/** The model speaks here, not the user: "I'll fix it.", "Let me know if…", "You can now…", "Shall I…?" */
const MODELS_VOICE = /^(?:I(?:['’]ll|['’]m| will| can| could)|let me|you)\b|\?$/i;

/**
 * Takes the next step off the end of a reply: its last line, "Next: …", which nextRule() in agent/prompts.ts
 * asks for. `next` is the message the user can send for it, and missing when the line says that there is none.
 * What the user couldn't send as it stands stays in the text. That includes a "/" with anything but a mode or
 * "learn" behind it, and characters that nobody sees: the model may have the line from a file or a web page.
 */
export function splitNext(reply: string): { text: string; next?: string } {
  const whole = reply.trimEnd();
  const start = whole.lastIndexOf('\n') + 1;
  const [, before, behind, after, rest] = NEXT_LINE.exec(whole.slice(start).trim()) ?? [];
  if (rest === undefined) return { text: reply };
  const text = whole.slice(0, start).trimEnd();
  let next = rest.replaceAll('`', '').trim();
  // **Next: …** as a whole
  if (before && !behind && !after && next.endsWith(before)) next = next.slice(0, -before.length).trim();
  next = /^["“]([^"“”]*)["”]$/.exec(next)?.[1].trim() ?? next;
  if (NO_STEP.test(next)) return { text };
  const command = commandIn(next);
  const starts = !next.startsWith('/') || Boolean(modeIn(next)?.rest) || (command?.name === 'learn' && command.text !== '');
  const usable = next.length <= MAX_NEXT && !MODELS_VOICE.test(next) && !/\p{C}/u.test(next) && starts;
  return usable ? { text, next } : { text: reply };
}

/** While a reply streams: without a last line that may become the next step, so that it doesn't show for a moment. */
export function hideNext(reply: string): string {
  return reply.replace(/(?:^|\n)[ \t]*(?:[-*>][ \t]+)?[*_]*next(?: step)?[*_]*(?::.*)?\s*$/i, '');
}
