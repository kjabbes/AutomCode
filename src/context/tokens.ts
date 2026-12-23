import type { ChatMessage, ToolSpec } from '../providers/types';

/** The rough rule for English and code. The server's own count corrects it per model (TokenMeter). */
export const CHARS_PER_TOKEN = 4;

/** Characters a message adds to a request: its text, its tool calls and a little framing. */
export function messageChars(m: ChatMessage): number {
  let n = m.content.length + 12;
  if (m.role === 'assistant') {
    for (const c of m.toolCalls ?? []) n += c.name.length + (typeof c.args === 'string' ? c.args.length : (JSON.stringify(c.args ?? {}) ?? '').length) + 24;
  }
  if (m.role === 'tool') n += m.name.length + 24;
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

/** How full the context is, in whole percent. */
export function percentOf(used: number, size: number): number {
  return size > 0 ? Math.min(100, Math.round((used / size) * 100)) : 0;
}
