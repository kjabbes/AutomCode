import { IS_WINDOWS } from '../context/paths';
import { type ChatMessage, joinUser, type ToolSpec } from '../providers/types';
import { maskedLine } from '../secrets/filter';
import type { ToolName } from '../shared/protocol';
import { functionTag, inCodeBlock } from '../shared/think';
import { specsFor, TOOL_NAMES } from './tools';
import { normalizeToolName, parseLenient } from './validate';

/**
 * The text tool format, for models without native tool calling: the tools are described in the
 * system prompt, and the model answers with one fenced block:
 *
 *   ```tool
 *   {"name": "read_file", "arguments": {"path": "src/app.ts"}}
 *   ```
 */
export const TEXT_TOOL_MARKER = '```tool';

function signature({ name, parameters }: ToolSpec): string {
  const params = parameters as { properties?: Record<string, unknown>; required?: string[] };
  const req = new Set(params.required ?? []);
  const args = Object.keys(params.properties ?? {}).map((p) => (req.has(p) ? p : `${p}?`));
  return `${name}(${args.join(', ')})`;
}

/** `folders`: as for specsFor. */
export function textToolPrompt(names: readonly ToolName[], folders: readonly string[] = []): string {
  return [
    'You can use these tools:',
    ...specsFor(names, folders).map((t) => `- ${signature(t)}: ${t.description}`),
    '',
    'To use a tool, end your reply with exactly one block like this and nothing after it:',
    `${TEXT_TOOL_MARKER}`,
    `{"name": "read_file", "arguments": {"path": "${folders.length > 0 ? `${folders[0]}/` : ''}src/app.ts"}}`,
    '```',
    'replace_in_file takes "edits": [{"search": "...", "replace": "..."}]. The result comes back in the next message.',
    ...(names.includes('run_diag_script') ? [`Instead of calling run_diag_script you can write only the script, in one \`\`\`${IS_WINDOWS ? 'powershell' : 'sh'} block.`] : []),
    'When you are done, answer without a tool block.',
  ].join('\n');
}

/** What the model writes with these tools, when no path says it. */
const WRITES: Record<string, string> = { run_command: ' a command', run_diag_script: ' a script', save_page: ' the page' };

/**
 * What a running reply says while the model writes a call: nothing of the call shows before its end, and a whole file can take
 * minutes. It changes once a second, and a call that takes no longer isn't worth a word. `written`: the arguments so far, or
 * the block in the text.
 */
export function progressOf(now = Date.now): (written: () => string, tool?: string) => string | undefined {
  let told: number | undefined;
  return (written, tool = '') => {
    told ??= now();
    if (now() - told < 1000) return undefined;
    told = now();
    const args = written();
    if (!args) return undefined;
    const file = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args)?.[1].replace(/\\\\/g, '\\');
    const lines = args.match(/\\n|\n/g)?.length ?? 0;
    return `Writing${file ? ` ${maskedLine(file, 80)}` : (WRITES[tool] ?? '')}…${lines > 1 ? ` ${lines} lines` : ''}`;
  };
}

export interface ParsedText {
  /** the reply without the tool blocks */
  visible: string;
  calls: { name: string; args: unknown }[];
}

type RawCall = { name: string; args: unknown };

/**
 * The call in a parsed value: name, tool or function.name, with arguments, args, parameters or
 * function.arguments. Outside a ```tool block (`strict`) only a known tool with an object of
 * arguments counts, so ordinary JSON in an answer stays text.
 */
function callOf(value: unknown, strict: boolean): RawCall | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  const fn = o.function && typeof o.function === 'object' ? (o.function as Record<string, unknown>) : undefined;
  const name = [o.name, o.tool, fn?.name].find((n): n is string => typeof n === 'string');
  if (!name) return undefined;
  let args = o.arguments ?? o.args ?? o.parameters ?? fn?.arguments ?? fn?.parameters;
  if (typeof args === 'string') {
    try {
      args = parseLenient(args);
    } catch {
      // validateCall says the arguments aren't valid JSON
    }
  }
  if (strict && (!TOOL_NAMES.has(normalizeToolName(name)) || !args || typeof args !== 'object' || Array.isArray(args))) return undefined;
  return { name, args: args ?? {} };
}

function tryCall(raw: string, strict: boolean): RawCall | undefined {
  try {
    return callOf(parseLenient(raw), strict);
  } catch {
    return undefined;
  }
}

/** <parameter=path>src/app.ts</parameter>, with the value on lines of its own or not. Models lose the word at times, <=path>, or the end tag. */
const PARAMETER = /<(?:parameter)?=([\w.-]+)>\r?\n?([\s\S]*?)\r?\n?(?:<\/parameter>|(?=\n[ \t]*<parameter=)|$)/g;

/** The arguments between the two tags of a call: a tag for each, or one JSON object. Undefined when anything else is in there. */
function argumentsIn(body: string): object | undefined {
  if (body.replace(PARAMETER, '').trim() === '') return Object.fromEntries([...body.matchAll(PARAMETER)].map(([, key, value]) => [key, value]));
  if (!/^\s*\{[\s\S]*\}\s*$/.test(body)) return undefined;
  try {
    return parseLenient(body) as object;
  } catch {
    return undefined;
  }
}

/**
 * The form of Qwen and others: <function=read_file>, a tag for each argument, </function>. The server passes it on as
 * text when it is broken. If something can't be read here either, or the end is missing, the model hears that.
 */
function functionCall(text: string): ParsedText | undefined {
  const at = functionTag(text);
  const [call = '', name = ''] = at < 0 ? [] : (/<?(?:function)?=([\w.-]+)>[\s\S]*/.exec(text.slice(at)) ?? []);
  if (!TOOL_NAMES.has(normalizeToolName(name))) return undefined;
  const body = call.slice(call.indexOf('>') + 1);
  // the last end counts, because a file can hold such tags as well, or the one in front of a second call
  const [last, next] = [body.lastIndexOf('</function>'), body.search(/<\/function>\s*(?:<\/?tool_call>\s*)*<function=/)];
  const first = next < 0 || body.slice(0, next).includes('<function=') ? undefined : argumentsIn(body.slice(0, next));
  const args = first ?? (last < 0 ? undefined : argumentsIn(body.slice(0, last))) ?? call;
  return { visible: text.slice(0, at).replace(/<tool_call>\s*$/, '').trim(), calls: [{ name, args }] };
}

/** A reply that ends like a call, and there is no such tool, or the server took away too much to know it. The model hears that nothing ran. */
function lostCall(text: string): ParsedText | undefined {
  const at = /<\/(?:function|tool_call)>$/.test(text) ? text.search(/^.*<\/?(?:function|parameter|tool_call)\b/m) : -1;
  if (at < 0 || inCodeBlock(text, at)) return undefined;
  const args = text.slice(at);
  const [, tag, name = tag ?? 'invalid'] = /<function=([\w-]+)>|"(?:name|tool)"\s*:\s*"([\w-]+)"/.exec(args) ?? [];
  return { visible: text.slice(0, at).trim(), calls: [{ name, args }] };
}

/**
 * Finds the first tool call in a reply: a ```tool block, a ```json block shaped like a call,
 * <tool_call> or <function=…> tags, or a reply that is one JSON object. Only that call runs; everything
 * after it is dropped, so an invented "[Result of …]" or a second block never counts. A fence inside a
 * string (a README) doesn't end a block.
 */
export function parseTextToolCalls(text: string): ParsedText {
  for (const m of text.matchAll(/```(tool|json)\b[ \t]*\r?\n?/g)) {
    const strict = m[1] !== 'tool';
    const visible = text.slice(0, m.index).trim();
    const body = text.slice(m.index + m[0].length);
    const call = tryCall(body, strict);
    if (call) return { visible, calls: [call] };
    if (strict) continue;
    // a broken ```tool block: its name if it can be found, so the model hears what was wrong
    const [args] = body.split('```', 1);
    const name = /"(?:name|tool)"\s*:\s*"([^"]+)"/.exec(args)?.[1] ?? 'invalid';
    return { visible, calls: [{ name, args }] };
  }
  const called = functionCall(text);
  if (called) return called;
  const tag = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/.exec(text);
  const tagged = tag ? tryCall(tag[1], true) : undefined;
  if (tag && tagged) return { visible: text.slice(0, tag.index).trim(), calls: [tagged] };
  const whole = text.trim();
  const bare = whole.startsWith('{') && whole.endsWith('}') ? tryCall(whole, true) : undefined;
  if (bare) return { visible: '', calls: [bare] };
  return lostCall(whole) ?? { visible: whole, calls: [] };
}

const SCRIPT_BLOCK = new RegExp(String.raw`^[ \t]*\`\`\`(?:${IS_WINDOWS ? 'powershell|pwsh|ps1' : 'sh|bash'})\b[^\n]*\n([\s\S]*?)\n[ \t]*\`\`\`[ \t]*$`, 'gim');

/**
 * Many local models write a diagnostic script into their answer instead of calling run_diag_script. A
 * reply with exactly one block in the script language of this PC stands for the call, unless its first
 * line says "# Remote: <host>": that one is for the user to run elsewhere.
 */
export function diagScriptIn(text: string): { visible: string; script: string } | undefined {
  const [block, ...more] = text.matchAll(SCRIPT_BLOCK);
  const script = block?.[1].trimEnd();
  if (!script || more.length > 0 || /^\s*#\s*Remote:/i.test(script)) return undefined;
  return { visible: `${text.slice(0, block.index)}${text.slice(block.index + block[0].length)}`.trim(), script };
}

/** The conversation for a model without tool messages: calls as ```tool blocks, results as user messages. */
export function toTextConversation(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const push = (m: ChatMessage): void => {
    const last = out[out.length - 1];
    if (last?.role === 'user' && m.role === 'user') joinUser(last, m);
    else if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else out.push({ ...m });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push({ role: 'user', content: `[Result of ${m.name}]\n${m.content}` });
    } else if (m.role === 'assistant') {
      const blocks = (m.toolCalls ?? []).map((c) => `${TEXT_TOOL_MARKER}\n${JSON.stringify({ name: c.name, arguments: c.args })}\n\`\`\``);
      push({ role: 'assistant', content: [m.content, ...blocks].filter(Boolean).join('\n\n') });
    } else {
      push(m);
    }
  }
  return out;
}
