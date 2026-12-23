import type { ChatMessage } from '../providers/types';
import type { ToolName } from '../ui/protocol';
import { TOOL_SPECS } from './tools';
import { parseLenient } from './validate';

/**
 * The text tool format, for models without native tool calling (setting agent.textToolFallback).
 * The tools are described in the system prompt; the model answers with one fenced block:
 *
 *   ```tool
 *   {"name": "read_file", "arguments": {"path": "src/app.ts"}}
 *   ```
 */
export const TEXT_TOOL_MARKER = '```tool';

function signature(name: ToolName): string {
  const params = TOOL_SPECS[name].parameters as { properties?: Record<string, unknown>; required?: string[] };
  const req = new Set(params.required ?? []);
  const args = Object.keys(params.properties ?? {}).map((p) => (req.has(p) ? p : `${p}?`));
  return `${name}(${args.join(', ')})`;
}

export function textToolPrompt(names: readonly ToolName[]): string {
  return [
    'You can use these tools:',
    ...names.map((n) => `- ${signature(n)}: ${TOOL_SPECS[n].description}`),
    '',
    'To use a tool, end your reply with exactly one block like this and nothing after it:',
    `${TEXT_TOOL_MARKER}`,
    '{"name": "read_file", "arguments": {"path": "src/app.ts"}}',
    '```',
    'replace_in_file takes "edits": [{"search": "...", "replace": "..."}]. The result comes back in the next message.',
    'When you are done, answer without a tool block.',
  ].join('\n');
}

export interface ParsedText {
  /** the reply without the tool blocks */
  visible: string;
  calls: { name: string; args: unknown }[];
}

/** Finds ```tool blocks (and ```json blocks shaped like a tool call) in a reply. */
export function parseTextToolCalls(text: string): ParsedText {
  const calls: { name: string; args: unknown }[] = [];
  let visible = text;
  const re = /```(tool|json)[ \t]*\r?\n([\s\S]*?)(?:```|$)/g;
  for (const m of text.matchAll(re)) {
    const tagged = m[1] === 'tool';
    let value: unknown;
    try {
      value = parseLenient(m[2]);
    } catch {
      if (tagged) {
        calls.push({ name: 'invalid', args: m[2] });
        visible = visible.replace(m[0], '');
      }
      continue;
    }
    const obj = value as { name?: unknown; tool?: unknown; arguments?: unknown; args?: unknown; parameters?: unknown };
    const name = typeof obj?.name === 'string' ? obj.name : typeof obj?.tool === 'string' ? obj.tool : undefined;
    if (!name || (!tagged && obj.arguments === undefined)) continue;
    calls.push({ name, args: obj.arguments ?? obj.args ?? obj.parameters ?? {} });
    visible = visible.replace(m[0], '');
  }
  return { visible: visible.trim(), calls };
}

/** The conversation for a model without tool messages: calls as ```tool blocks, results as user messages. */
export function toTextConversation(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const push = (m: ChatMessage): void => {
    const last = out[out.length - 1];
    if (last && last.role === m.role && m.role !== 'tool' && last.role !== 'tool') last.content += `\n\n${m.content}`;
    else out.push({ ...m });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push({ role: 'user', content: `[Result of ${m.name}]\n${m.content}` });
    } else if (m.role === 'assistant') {
      const blocks = (m.toolCalls ?? []).map((c) => `${TEXT_TOOL_MARKER}\n${JSON.stringify({ name: c.name, arguments: c.args })}\n\`\`\``);
      push({ role: 'assistant', content: [m.content, ...blocks].filter(Boolean).join('\n\n') });
    } else {
      push({ role: 'user', content: m.content });
    }
  }
  return out;
}
