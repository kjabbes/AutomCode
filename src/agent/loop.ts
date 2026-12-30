import type { NamedIndex } from '../brains/gate';
import type { MessageFile } from '../context/attached';
import type { ChatMessage, ToolCall } from '../providers/types';
import { errorLine } from '../secrets/filter';
import type { Mode } from '../shared/protocol';
import { announcesWork, ANSWER_NUDGE, APPLY_NUDGE, looksLikePlan, NUDGE, showsCode } from './prompts';
import { READ_TOOLS } from './tools';
import { normalizeToolName, parseLenient } from './validate';

/** A message in the conversation plus what AutomCode keeps about it. */
export type ConvMessage = ChatMessage & {
  /** one line that replaces an old tool result when the history is trimmed */
  summary?: string;
  /** the file whose text the model has with this result: read_file showed it, or write_file has written it */
  path?: string;
  /** the thread item an assistant message belongs to */
  itemId?: string;
  /** a request the user typed, as opposed to a nudge or a note: compaction keeps the latest two, or only the latest */
  request?: boolean;
  /** the summary that replaced older turns (context/compact.ts) */
  compacted?: boolean;
  /** what the user attached to it, or the pictures that the model opened. They stand in front of its content */
  files?: MessageFile[];
  /** the index of each second brain that it names. It stands there too */
  indexes?: NamedIndex[];
};

export interface ModelReply {
  status: 'done' | 'stopped' | 'error';
  /** the reply without thinking, tool blocks and the next step it suggests */
  text: string;
  calls: ToolCall[];
  /** the output limit ended it, or AutomCode did, because the model repeated itself */
  cut?: boolean;
}

export interface ToolRun {
  content: string;
  summary: string;
  /** the file whose text the model has now */
  path?: string;
  /** counts toward the correction-retry limit */
  failed: boolean;
  /** the user turned down a change, or pressed Stop. Or /learn has saved its page, or can't */
  endTurn: boolean;
  /** a check that found nothing */
  empty?: boolean;
}

/** What one turn needs from the session (ARCHITECTURE.md, section 9). */
export interface TurnHost {
  readonly mode: Mode;
  readonly signal: AbortSignal;
  readonly maxIterations: number;
  toolsOn(): boolean;
  /** streams one reply into the thread and records it in the conversation. `quiet`: the user has the answer already, so only a tool call counts */
  callModel(quiet: boolean): Promise<ModelReply>;
  /** `again`: the model has got the same result twice in this turn, so it gets a hint instead */
  runTool(call: ToolCall, again: boolean): Promise<ToolRun>;
  remember(message: ConvMessage): void;
  /** what is still missing when the model wants to end the turn with this reply */
  leftToDo(said: string): Promise<string | undefined>;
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

/** OpenAI-compatible servers send the arguments as JSON text. Repairs small mistakes; text that isn't JSON stays text. */
export function parsedArgs(args: unknown): unknown {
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

/**
 * After a small model has found the answer, it often goes on looking for more, until that first output has to
 * give way to the empty ones.
 */
const foundNothingAgain = (times: number): string =>
  `[${times} checks in a row found nothing. If the outputs above answer the question, answer now, and say what you couldn't find.]`;

/** The same for any model that has the answer and goes on to details: each further check can be a card for the user. */
const MANY_CHECKS = 3;
const manyChecks = (times: number): string => `[${times} checks so far. If the outputs above answer the question, answer now, and say what stays open.]`;

/**
 * One user turn: model call, tools, model call… until the model answers without a tool call.
 * Guards: an iteration limit, at most 2 automatic retries after failed calls, a pause after
 * 3 identical calls in a row, a hint instead of the third identical read, a reminder to answer from the
 * third check of Diag on, and one nudge when a Build or Diag reply only announces work, a Build reply only
 * shows code, or something is left to do. Code can be all that the user asked for, so that nudge is a quiet one.
 */
export async function runTurn(h: TurnHost): Promise<void> {
  let calls = 0;
  let limit = h.maxIterations;
  let failures = 0;
  let lastProblem = '';
  let nudged = false;
  let quiet = false;
  let toolRan = false;
  let checks = 0;
  let emptyChecks = 0;
  const recent: string[] = [];
  /** how often each thing was read since the last step that wasn't a read */
  const reads = new Map<string, number>();

  for (;;) {
    if (h.signal.aborted) return;
    if (calls >= limit) {
      if ((await h.pause(`The model has been called ${calls} times for this request.`)) !== 'continue') return;
      limit = calls + h.maxIterations;
    }
    calls++;
    const reply = await h.callModel(quiet);
    if (reply.status !== 'done' || (quiet && reply.calls.length === 0)) return;

    if (reply.calls.length === 0) {
      const empty = !reply.text.trim();
      let nudge: string | undefined;
      if (empty) nudge = ANSWER_NUDGE;
      else if (reply.cut) nudge = undefined; // the next one would be as long again
      else if ((h.mode === 'build' || h.mode === 'diag') && announcesWork(reply.text)) nudge = NUDGE;
      else if (h.mode === 'build' && !toolRan && showsCode(reply.text)) nudge = APPLY_NUDGE;
      else nudge = await h.leftToDo(reply.text);
      if (nudge && (empty || h.toolsOn()) && !nudged) {
        nudged = true;
        quiet = nudge === APPLY_NUDGE;
        h.remember({ role: 'user', content: nudge });
        continue;
      }
      if (h.mode === 'plan' && looksLikePlan(reply.text)) h.planCard();
      return;
    }

    toolRan = true;
    quiet = false;
    let end = false;
    let failedHere = false;
    for (const call of reply.calls) {
      if (end || h.signal.aborted) {
        const why = h.signal.aborted ? 'the user pressed Stop' : 'an earlier step ended the turn';
        h.remember({ role: 'tool', callId: call.id, name: call.name, content: `Not run: ${why}.`, summary: `${call.name} · not run` });
        continue;
      }
      const signature = callSignature(call);
      if (!READ_TOOLS.some((t) => t === normalizeToolName(call.name))) reads.clear();
      const times = reads.get(signature) ?? 0;
      reads.set(signature, times + 1);
      const run = await h.runTool(call, times >= 2);
      if (h.mode === 'diag' && !run.failed && /^run_/.test(normalizeToolName(call.name))) checks++;
      emptyChecks = run.empty ? emptyChecks + 1 : 0;
      const hint = emptyChecks > 1 ? foundNothingAgain(emptyChecks) : checks >= MANY_CHECKS && !run.failed ? manyChecks(checks) : '';
      h.remember({ role: 'tool', callId: call.id, name: call.name, content: hint ? `${run.content}\n${hint}` : run.content, summary: run.summary, path: run.path });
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
      recent.push(signature);
      if (recent.length > 3) recent.shift();
    }
    if (end || h.signal.aborted) return;

    if (failures >= 3) {
      if ((await h.pause(`The model's last ${failures} tries failed. Last problem: ${errorLine(lastProblem)}`)) !== 'continue') return;
      failures = 0;
    }
    if (recent.length === 3 && recent.every((s) => s === recent[0])) {
      if ((await h.pause('The model made the same tool call three times in a row.')) !== 'continue') return;
      recent.length = 0;
    }
  }
}
