import type { ChatMessage, ToolSpec } from '../providers/types';

/** The rough rule for English and code. The server's own count corrects it per model (TokenMeter). */
export const CHARS_PER_TOKEN = 4;

/**
 * The room a text takes in the context, as the length of prose with as many tokens, and never less than its own.
 * Models read numbers digit by digit and most signs one by one: a table of sizes and IDs takes up to three times
 * as much as its length says.
 */
export function weight(text: string): number {
  const digits = text.match(/\d/g)?.length ?? 0;
  const signs = text.match(/[^\w\s]/g)?.length ?? 0;
  return Math.max(text.length, Math.ceil(4 * digits + 3 * signs + 0.8 * (text.length - digits - signs)));
}

/** How many characters at the start of a text, or at its end, take the room of `chars` characters of prose. */
export function charsThatFit(text: string, chars: number, atEnd = false): number {
  let n = Math.min(text.length, chars);
  for (;;) {
    const w = weight(atEnd ? text.slice(text.length - n) : text.slice(0, n));
    if (w <= chars) return n;
    n = Math.floor((n * chars) / w);
  }
}

/**
 * Characters a message adds to a request: its text, its tool calls and a little framing. What a tool or the user brings in,
 * such as a file, counts by its weight, and a picture by its tokens.
 */
export function messageChars(m: ChatMessage): number {
  let n = (m.role === 'assistant' ? m.content.length : weight(m.content)) + 12;
  if (m.role === 'assistant') {
    for (const c of m.toolCalls ?? []) n += c.name.length + (typeof c.args === 'string' ? c.args.length : (JSON.stringify(c.args ?? {}) ?? '').length) + 24;
  }
  if (m.role === 'tool') n += m.name.length + 24;
  if (m.role === 'user') for (const p of m.pictures ?? []) n += p.tokens * CHARS_PER_TOKEN;
  return n;
}

/** Characters of a whole request: system prompt, messages and tool definitions. */
export function promptChars(system: string, messages: readonly ChatMessage[], tools?: readonly ToolSpec[]): number {
  let n = system.length;
  for (const m of messages) n += messageChars(m);
  if (tools?.length) n += JSON.stringify(tools).length;
  return n;
}

/**
 * Token counts: characters / 4 until the server reports how many tokens a prompt really had.
 * From then on the estimate for that model is scaled by the ratio, within sensible bounds.
 */
export class TokenMeter {
  private readonly ratios = new Map<string, number>();

  /** The server counted `input` tokens for a request of `chars` characters. Small requests teach too little. */
  calibrate(key: string, chars: number, input: number | undefined): void {
    if (chars < 800 || input === undefined || !(input > 0)) return;
    const ratio = input / (chars / CHARS_PER_TOKEN);
    this.ratios.set(key, Math.min(3, Math.max(1 / 3, ratio)));
  }

  /** True once the server's count corrected the estimate for this model. */
  calibrated(key: string): boolean {
    return this.ratios.has(key);
  }

  tokens(key: string, chars: number): number {
    return Math.ceil((chars / CHARS_PER_TOKEN) * (this.ratios.get(key) ?? 1));
  }
}

