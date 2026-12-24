import type { ChatMessage, ToolCall } from '../providers/types';
import type { Mode } from '../ui/protocol';
import { announcesWork, APPLY_NUDGE, looksLikePlan, NUDGE } from './prompts';
import { normalizeToolName, parseLenient } from './validate';

/** A message in the conversation plus what AutomCode keeps about it. */
export type ConvMessage = ChatMessage & {
  /** one line that replaces an old tool result when the history is trimmed */
  summary?: string;
  /** the thread item an assistant message belongs to */
  itemId?: string;
  /** a request the user typed, as opposed to a nudge or a note: compaction keeps the latest two */
  request?: boolean;
  /** the summary that replaced older turns (context/compact.ts) */
  compacted?: boolean;
};

export interface ModelReply {
  status: 'done' | 'stopped' | 'error';
  /** the reply without thinking and tool blocks */
  text: string;
  calls: ToolCall[];
}

export interface ToolRun {
  content: string;
  summary: string;
  /** counts toward the correction-retry limit */
  failed: boolean;
  /** the user turned down a change, or pressed Stop */
  endTurn: boolean;
}

/** What one turn needs from the session (ARCHITECTURE.md, section 9). */
export interface TurnHost {
  readonly mode: Mode;
  readonly signal: AbortSignal;
  readonly maxIterations: number;
  toolsOn(): boolean;
  /** streams one reply into the thread and records it in the conversation */
  callModel(): Promise<ModelReply>;
  runTool(call: ToolCall): Promise<ToolRun>;
  remember(message: ConvMessage): void;
  /** a card with Continue / Stop here */
  pause(text: string): Promise<'continue' | 'stop'>;
  planCard(): void;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** OpenAI-compatible servers send the arguments as JSON text. */
function parsedArgs(args: unknown): unknown {
  if (typeof args !== 'string') return args;
  try {
    return parseLenient(args);
  } catch {
    return args.trim();
  }
}

/** Two calls with the same signature ask for the same thing, however the model wrote them. */
export function callSignature(call: Pick<ToolCall, 'name' | 'args'>): string {
  return `${normalizeToolName(call.name)}:${stable(parsedArgs(call.args))}`;
}

const firstLine = (s: string): string => s.replace(/^Error:\s*/, '').split('\n')[0].slice(0, 200);

/**
 * One user turn: model call, tools, model call… until the model answers without a tool call.
 * Guards: an iteration limit, at most 2 automatic retries after failed calls, a pause after
 * 3 identical calls in a row, and one nudge when a Build or Diag reply only announces work, or a Build
 * reply only shows code.
 */
export async function runTurn(h: TurnHost): Promise<void> {
  let calls = 0;
  let limit = h.maxIterations;
  let failures = 0;
  let lastProblem = '';
  let nudged = false;
  let toolRan = false;
  const recent: string[] = [];

  for (;;) {
    if (h.signal.aborted) return;
    if (calls >= limit) {
      if ((await h.pause(`The model has been called ${calls} times for this request.`)) !== 'continue') return;
      limit = calls + h.maxIterations;
    }
    calls++;
    const reply = await h.callModel();
    if (reply.status !== 'done') return;

    if (reply.calls.length === 0) {
      let nudge: string | undefined;
      if ((h.mode === 'build' || h.mode === 'diag') && announcesWork(reply.text)) nudge = NUDGE;
      else if (h.mode === 'build' && !toolRan && reply.text.includes('```')) nudge = APPLY_NUDGE;
      if (nudge && h.toolsOn() && !nudged) {
        nudged = true;
        h.remember({ role: 'user', content: nudge });
        continue;
      }
      if (h.mode === 'plan' && looksLikePlan(reply.text)) h.planCard();
      return;
    }

    toolRan = true;
    let end = false;
    let failedHere = false;
    for (const call of reply.calls) {
      if (end || h.signal.aborted) {
        const why = h.signal.aborted ? 'the user pressed Stop' : 'the user turned down an earlier step';
        h.remember({ role: 'tool', callId: call.id, name: call.name, content: `Not run: ${why}.`, summary: `${call.name} · not run` });
        continue;
      }
      const run = await h.runTool(call);
      h.remember({ role: 'tool', callId: call.id, name: call.name, content: run.content, summary: run.summary });
      if (run.failed) {
        // the model sees the errors of one reply together, so they count as one try
        if (!failedHere) failures++;
        failedHere = true;
        lastProblem = run.content;
      } else {
        failures = 0;
        failedHere = false;
      }
      if (run.endTurn) end = true;
      recent.push(callSignature(call));
      if (recent.length > 3) recent.shift();
    }
    if (end || h.signal.aborted) return;

    if (failures >= 3) {
      if ((await h.pause(`The model's last ${failures} tries failed. Last problem: ${firstLine(lastProblem)}`)) !== 'continue') return;
      failures = 0;
    }
    if (recent.length === 3 && recent.every((s) => s === recent[0])) {
      if ((await h.pause('The model made the same tool call three times in a row.')) !== 'continue') return;
      recent.length = 0;
    }
  }
}
