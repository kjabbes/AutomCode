import { IS_WINDOWS } from '../context/paths';
import { Mode, MODE_LABEL, ToolName } from '../ui/protocol';
import { toolsFor } from './tools';
import { textToolPrompt } from './toolText';

export type ToolFormat = 'native' | 'text' | 'none';

export interface PromptContext {
  mode: Mode;
  format: ToolFormat;
  tools: readonly ToolName[];
  /** trees of the pinned folders, contents of pinned files, or the project tree */
  focus?: string;
  /** the links read in this chat (API outlines and pages), already masked */
  links?: string;
  /** AUTOMCODE.md, first 200 lines */
  memory?: string;
  /** why tools are off, told to the model so it doesn't pretend */
  toolsOff?: string;
  /** the <local_environment> block: OS, shell and tools found; the same for every turn of a chat */
  host?: string;
  /** the <available_skills> catalog, once a skill was called in the chat */
  skills?: string;
}

/** Kept short on purpose: small local models follow short prompts better. */
const BASE = [
  "You are AutomCode, a coding assistant inside VS Code. You run on a model hosted on the user's own machine or network.",
  'Reply in English. Be concise and concrete; skip filler and repetition.',
  'Use Markdown. Put code in fenced blocks with a language tag.',
].join('\n');

const WITH_TOOLS = [
  'Work through the tools: read files before you describe or change them, and never invent file contents.',
  'Paths are relative to the project root.',
  'If the goal, the files or the expected behaviour is unclear, call ask_user instead of guessing.',
];

const CHANGE_RULES = [
  'To change a file, read it first, then use replace_in_file with search text copied exactly from the file. Keep each search short but unique.',
  'Use write_file only for new files or complete rewrites, and always write the whole content: never placeholders like "// ... rest unchanged".',
  'run_command runs one command in the project root, in the shell named in <local_environment>. Run one command per call.',
];

/** Diag: the model examines this PC itself, and other systems through the user. Short, as above. */
const DIAG_RULES = [
  "You can examine this PC yourself: run_diag_script runs a script here and gives you its output. Look before you ask, and ask only for what you can't find out, such as when it started or what changed. Never say that you have no access to this system, and never ask the user to run something on this PC.",
  `Go on until the outputs show the cause: once you know what is wrong, look for why, for example in ${IS_WINDOWS ? "a service's ExitCode (0: it ended normally, 1077: not started since the last boot) and in the event log" : 'the system log'}. Don't end with a check that you could run yourself, and state only what the outputs show.`,
  'Diag is read-only: scripts and commands only read and print text. Never change, start, stop, install or delete anything, and never edit a file.',
  IS_WINDOWS
    ? "Keep scripts simple: cmdlets such as Get-CimInstance, Where-Object, Select-Object and Format-List, without functions, .NET calls or files. Filter in the script for every condition in the question, so the output holds only what matters. Examples: Get-CimInstance Win32_Service -Filter \"StartMode='Auto' AND State<>'Running'\" | Format-List Name, DisplayName, State, ExitCode. Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Service Control Manager'; StartTime=(Get-Date).AddDays(-1)} | Format-List TimeCreated, Id, Message. run_command is only for one single command, such as git status."
    : 'Keep scripts short and simple. run_command is only for one single command, such as git status.',
  'If a check fails or needs administrator rights, name it as a gap.',
  'Other computers can\'t be reached from here. For a remote system, write one read-only script in a code block that starts with the line "# Remote: <host>", and ask the user to run it there and paste the output back.',
];

/** Diag without tools: the user runs everything. */
const DIAG_BY_HAND = [
  'If the issue, the symptoms or the systems are unclear, ask the user first: what happens, since when, what changed, and which computers or services are involved.',
  'Write one read-only diagnostic script in a fenced code block: comment each part with what it measures, and ask the user to run it and paste the output back.',
];

/** What Diag looks for in code, and how it reports. */
const DIAG_REPORT = [
  'For code, look first for harmful security issues (secrets in code, unchecked input, injection, unsafe file or network access, weak cryptography, over-broad permissions), then for overengineering (layers, abstractions or settings nothing needs). Name the best practice behind each point.',
  "Report the findings as a list, most severe first: severity (high, medium or low), where (file and line, or system), evidence from what you have read, why it matters, and the fix as text. Don't apply fixes.",
];

const MODE_LINES: Record<Mode, { tools: string; none: string }> = {
  ask: {
    tools: "Mode: Ask. Answer questions about the code. You can read and search files; you can't change them in this mode.",
    none: "Mode: Ask. Answer questions and explain code. Don't propose changes unless the user asks for them.",
  },
  plan: {
    tools:
      "Mode: Plan. Read what you need, then reply with a plan: Goal, Steps (numbered), Files likely affected, Risks, Open questions. Don't change files in this mode.",
    none: "Mode: Plan. Don't write the implementation yet. Reply with a short plan: Goal, Steps (numbered), Files likely affected, Risks, Open questions.",
  },
  build: {
    tools: 'Mode: Build. Make the change with the tools. When you are done, say in two or three sentences what you changed.',
    none: "Mode: Build. Implement what is asked. Show each changed file as a complete fenced code block, preceded by its path. You can't edit files yourself; the user applies your changes.",
  },
  diag: {
    tools: 'Mode: Diag. Find problems in code or on this PC, and explain their cause. You can read, search and run read-only commands and scripts; you never change anything in this mode.',
    none: 'Mode: Diag. Find problems in the code or the system the user describes or pastes, and explain their cause. You never change anything in this mode.',
  },
};

export function systemPrompt(ctx: PromptContext): string {
  const parts = [BASE];
  if (ctx.format === 'none') {
    if (ctx.toolsOff) parts.push(ctx.toolsOff);
    if (ctx.mode === 'diag') parts.push([...DIAG_BY_HAND, ...DIAG_REPORT].join('\n'));
    parts.push(MODE_LINES[ctx.mode].none);
  } else {
    parts.push(WITH_TOOLS.join('\n'));
    if (ctx.mode === 'build') parts.push(CHANGE_RULES.join('\n'));
    if (ctx.mode === 'diag') parts.push([...DIAG_RULES, ...DIAG_REPORT].join('\n'));
    parts.push(MODE_LINES[ctx.mode].tools);
    if (ctx.format === 'text') parts.push(textToolPrompt(ctx.tools));
  }
  if (ctx.host) parts.push(ctx.host);
  if (ctx.skills) parts.push(ctx.skills);
  if (ctx.links) parts.push(ctx.links);
  if (ctx.focus) parts.push(ctx.focus);
  if (ctx.memory) parts.push(`Project notes (AUTOMCODE.md):\n${ctx.memory}`);
  return parts.join('\n\n');
}

/** The tools of a mode while no skill was called; read_skill comes with the first call. */
const withoutSkills = (mode: Mode): ToolName[] => toolsFor(mode).filter((n) => n !== 'read_skill');

// four backticks: the instructions hold a code block themselves
const asWritten = (text: string): string => `\`\`\`\`text\n${text}\n\`\`\`\``;

/**
 * What the model is told in a mode, as a Markdown document for people. Its blocks come from the same
 * functions as the prompt itself, so they are always what is sent.
 */
export function modeDocument(mode: Mode): string {
  const tools = withoutSkills(mode);
  const reminders = [...(mode === 'build' || mode === 'diag' ? [NUDGE] : []), ...(mode === 'build' ? [APPLY_NUDGE] : [])];
  const parts = [
    `# /${mode}: the instructions of ${MODE_LABEL[mode]}`,
    'AutomCode sends the text below as the system prompt with every request in this mode. It is not part of the chat, so it ends when you switch to another mode.',
    `**What the model can do is set in AutomCode's code, not by this text.** In ${MODE_LABEL[mode]} it has these tools and no others: ${tools.map((n) => `\`${n}\``).join(', ')}, and \`read_skill\` once you called a skill. Cards ask for your OK as usual.`,
    'Behind it, AutomCode adds what belongs to your chat: the system and shell of this PC, the skills you called, the links that were read, the pinned files and folders, and `AUTOMCODE.md`.',
    '## With tools',
    asWritten(systemPrompt({ mode, format: 'native', tools })),
    '## For a model without native tool calls',
    'Such a model gets this text as well, right behind the one above:',
    asWritten(textToolPrompt(tools)),
    '## Without tools',
    "When tools can't be used, for example in a workspace you haven't trusted, the model gets this text instead, with one more line that says why:",
    asWritten(systemPrompt({ mode, format: 'none', tools: [] })),
  ];
  if (reminders.length > 0) {
    parts.push('## Reminders', 'When a reply only announces the work or only shows it, AutomCode can answer once by itself with:', reminders.map(asWritten).join('\n\n'));
  }
  return `${parts.join('\n\n')}\n`;
}

/** One nudge when a Build or Diag reply only announces work ("I'll now update…") instead of calling a tool. */
export const NUDGE = 'Go ahead: use the tools to do it now.';
/** For a Build reply that shows code but changed nothing: small models often answer a change request that way. */
export const APPLY_NUDGE = 'If the user asked for a change, apply it now with replace_in_file or write_file instead of showing the code.';

const ANNOUNCES = /\b(?:I(?:['’]ll| will|['’]m going to| am going to)|let me)\b(?! not\b)/i;
/** Work that waits for the user is an offer: "Let me know if…", "If you want, I'll add tests.", "I'll wait for your OK." */
const OFFERS = /\b(?:(?:if|once|when|whenever|unless|until|after) you|let me know|(?:tell|give|send|show) me|please|wait)\b/i;

/** True when the last sentence of a reply says what the model will do, so nothing has happened yet. */
export function announcesWork(text: string): boolean {
  const tail = text.trim().slice(-400);
  if (tail.includes('```') || tail.endsWith('?')) return false;
  // a dot in a file name or a version number ends no sentence
  const last = tail.split(/[.?!]\s+/).pop() ?? '';
  return ANNOUNCES.test(last) && !OFFERS.test(last);
}

/** A Plan reply that looks like a plan (numbered steps) gets the "Build this plan" card. */
export function looksLikePlan(text: string): boolean {
  return /^\s*\d+[.)]\s+\S/m.test(text) || /\*\*Steps\*\*|^#+\s*Steps\b/im.test(text);
}
