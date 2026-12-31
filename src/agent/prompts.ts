import { IS_WINDOWS } from '../context/paths';
import { listed, type Place } from '../context/place';
import { commandList, FAMILY_HERE, scriptStyle } from '../diag/system';
import { Mode, MODE_LABEL, ToolName } from '../shared/protocol';
import { MODE_HINT } from '../shared/slash';
import { toolsFor } from './tools';
import { textToolPrompt } from './toolText';

export type ToolFormat = 'native' | 'text' | 'none';

/** What the model is told in a mode: with tools, and when it can't use any. */
export interface ModeText {
  tools: string;
  none: string;
  /** commands by task. They go in front of the latest question, because small models follow what stands there */
  commands?: string;
}

export interface PromptContext {
  mode: Mode;
  /** the mode's text from the user's skills folder; missing: the one AutomCode comes with */
  text?: ModeText;
  format: ToolFormat;
  tools: readonly ToolName[];
  /** where the chat works */
  place?: Place;
  /** trees of the pinned folders, contents of pinned files, or the project tree */
  focus?: string;
  /** the links read in this chat (API outlines and pages), already masked */
  links?: string;
  /** the project notes with their heading, first 200 lines */
  memory?: string;
  /** why tools are off, told to the model so it doesn't pretend */
  toolsOff?: string;
  /** the <local_environment> block: OS, shell and tools found; the same for every turn of a chat */
  host?: string;
  /** the folders AutomCode reads skills from */
  skillPlaces?: string;
  /** the <available_skills> catalog, once a skill was called in the chat */
  skills?: string;
  /** the user's second brains, and what each of them holds */
  brains?: string;
  /** the files the user attached before, which the model can open again */
  attached?: string;
  /** ask for the next step at the end of the answer. `changes`: Build has its tools here, so it can carry out a change */
  suggestNext?: { changes: boolean };
}

/** Kept short on purpose: small local models follow short prompts better. */
const BASE = [
  'You are AutomCode, a coding assistant inside VS Code.',
  'Reply in English, unless the project notes ask for another language. Be concise and concrete; skip filler and repetition.',
  'Use Markdown. Put code in fenced blocks with a language tag.',
  'The user picks the mode: Ask answers, Plan plans, Build changes files and runs commands, Diag runs checks that change nothing. Only the user can send /brains (connects folders with notes, the "second brains"), /learn (saves a page there) and /remember (saves a rule for this project).',
  "You don't know more about AutomCode's own features: when the user asks about them, say so and point to its page in VS Code's Extensions view.",
].join('\n');

const WITH_TOOLS = [
  'Work through the tools: read files before you describe or change them, and never invent file contents.',
  'If the goal, the files or the expected behaviour is unclear, call ask_user instead of guessing.',
];

const CHANGE_RULES = [
  'To change a file, read it first, then use replace_in_file with search text copied exactly from the file. Keep each search short but unique.',
  'Use write_file only for new files or complete rewrites, and always write the whole content: never placeholders like "// ... rest unchanged".',
  'run_command runs one command per call, in the shell named in <local_environment>.',
];

/** Build, with a second brain: its rules are in a file of their own, and models didn't look there by themselves. */
const BRAIN_RULES = 'Before you add or change a page of a brain, read its brains/<name>/BRAIN.md: it has the rules for the pages.';

/** Diag: the model examines this PC and other computers itself. Short, as above. */
const DIAG_RULES = [
  "You can examine this PC yourself: run_diag_script runs a script here as the user and gives you its output. Look before you ask, and ask only for what you can't find out, such as when it started or what changed. Never say that you have no access to this system, and never ask the user to run something on this PC.",
  `Go on until the outputs show the cause: once you know what is wrong, look for why, as in ${IS_WINDOWS ? "a service's ExitCode and the event log" : 'the system log'}. Don't end with a check you could run yourself, and state only what the outputs show.`,
  'Diag is read-only: scripts and commands only read and print text. Never change, start, stop, install or delete anything, and never edit a file.',
  'If a check fails or needs administrator rights, name it as a gap.',
  'For another computer, call check_system with its name first: the right commands depend on its system. Then call run_diag_script with that name as computer.',
  `<local_environment> names the system of this PC. ${scriptStyle(FAMILY_HERE)} Start from the commands that come with the question.`,
];

/** Diag without tools: the user runs everything. */
const DIAG_BY_HAND = [
  'If the issue, the symptoms or the systems are unclear, ask the user first: what happens, since when, what changed, and which computers or services are involved.',
  'Write one read-only diagnostic script in a fenced code block, for the system it will run on: <local_environment> names the one of this PC; for another computer, ask which system it runs. Comment each part with what it measures, and ask the user to run it and paste the output back.',
];

/** What Diag looks for in code, and how it reports. */
const DIAG_REPORT = [
  'Make the answer readable at a glance. First the result in one or two sentences. Then, if there are several items, a table with at most 10 rows and only the columns that matter; say how many more there are. Then the cause, and the fix as text. Write sizes in GB and times as people do, and never paste raw output.',
  'For code, look first for harmful security issues (secrets in code, unchecked input, injection, unsafe file or network access, weak cryptography, over-broad permissions), then for overengineering (layers, abstractions or settings nothing needs). Name the best practice behind each point.',
  "Report findings in code as a list, most severe first: severity (high, medium or low), where (file and line), evidence from what you have read, why it matters, and the fix as text. Don't apply fixes.",
];

const MODE_LINES: Record<Mode, { tools: string; none: string }> = {
  ask: {
    tools: "Mode: Ask. Answer questions about the code. You can read and search files; you can't change them in this mode, nor run commands. When only a command can answer, such as one of Git, say that the mode Diag can run it.",
    none: "Mode: Ask. Answer questions and explain code. Don't propose changes unless the user asks for them.",
  },
  plan: {
    tools:
      "Mode: Plan. Read what you need, then reply with a plan: Goal, Steps (numbered), Files likely affected, Risks, Open questions. Don't change files in this mode. The user starts the work with the button \"Build this plan\" below your reply, so don't offer to start it, and name no other mode.",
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

/** The instructions AutomCode comes with. */
export function defaultModeText(mode: Mode): ModeText {
  const tools = [BASE, WITH_TOOLS.join('\n')];
  const none = [BASE];
  if (mode === 'build') tools.push(CHANGE_RULES.join('\n'));
  if (mode === 'diag') {
    tools.push([...DIAG_RULES, ...DIAG_REPORT].join('\n'));
    none.push([...DIAG_BY_HAND, ...DIAG_REPORT].join('\n'));
  }
  tools.push(MODE_LINES[mode].tools);
  none.push(MODE_LINES[mode].none);
  return { tools: tools.join('\n\n'), none: none.join('\n\n'), ...(mode === 'diag' ? { commands: commandList(FAMILY_HERE) } : {}) };
}

/** A question with the commands in front of it. */
export const withCommands = (commands: string, question: string): string =>
  `[Commands that work on this PC, by task. Take the one that fits as it is:\n${commands}]\n\n${question}`;

/** A brain that /learn can write into. */
export interface LearnBrain {
  name: string;
  description: string;
  /** some that it has, to write like them */
  pages: readonly string[];
  /** what the user has added to the rules in its BRAIN.md */
  rules: string;
}

/** What /learn puts in front of the message, which can say itself what to save. What the model doesn't need to do, such as the line in the index, isn't in here. */
export function learnRequest(brains: readonly LearnBrain[], saysWhat: boolean): string {
  const like = (b: LearnBrain): string => (b.pages.length > 0 ? ` (it has pages such as ${b.pages.map((p) => `"${p}"`).join(' and ')})` : '');
  const more = (b: LearnBrain): string => b.rules && `. The user's rules for its pages:\n${b.rules.replace(/^/gm, '  ')}`;
  const about = brains.map((b) => `${b.name}${b.description && `: ${b.description}`}${like(b)}${more(b)}`);
  return `[With /learn, the user wants to keep knowledge from this chat as one page in a second brain, so that later chats have it. Call save_page once: it is allowed in every mode.
- Save ${saysWhat ? 'what the user names behind /learn' : 'what this chat found out and what stays useful: above all what the user told you, decisions with their reasons, and what solved a problem. What only stands in a file of the project needs no page: it can be read there'}.
- Take it only from this chat and from what you read for it, and name these files and links as sources. Add nothing from your general knowledge, and don't guess.
- Write for somebody who doesn't know this chat and reads the page in a year: the exact names, paths, values, commands and dates, short and in a clear order.
- If the brain has a page about the same thing, take the title of that page: AutomCode then adds your text to it, or links the two. Link other pages of the brain that belong to this: [[Name of the page]].
- Mark what is only your idea as the suggestion of a model, and say what nobody has checked.
- Leave out passwords and keys.
- Title, summary and content are in the language of the brain's pages. If it has none yet, they are in the language in which the user writes.
- If nothing in this chat is worth a page, don't call save_page: answer "Nothing to save:" and why.
${brains.length > 1 ? `These are the brains. Choose the one that fits, and give its name as brain:\n${about.map((a) => `- ${a}`).join('\n')}` : `The brain is ${about[0]}`}]`;
}

/**
 * The same as a SKILL.md for the skills folder, where the user can read and change it. What a mode may do
 * isn't in there on purpose: that is toolsFor() and the cards, and a comment in the file says so.
 */
export function modeFile(mode: Mode): string {
  const label = MODE_LABEL[mode];
  const text = defaultModeText(mode);
  return `---
name: ${mode}
description: ${MODE_HINT[mode]}
# The instructions of AutomCode's ${label} mode. The model gets the text under "With tools" with every message
# in ${label}, or the one under "Without tools" when it can't use tools. You can change ${text.commands ? 'all of it' : 'both'}.
${text.commands ? '# The commands go in front of your latest question, because small models follow best what stands there.\n' : ''}# What ${label} may do is set in AutomCode itself, and no text in here changes it: it has the tools
# ${toolsFor(mode).join(', ')},
# and asks for your OK as usual.
# An update of AutomCode renews this file unless you changed it. Delete it to get the original back.
---

# With tools

${text.tools}

# Without tools

${text.none}
${text.commands ? `\n# Commands for this PC\n\n${text.commands}\n` : ''}`;
}

/**
 * Where the model works and how it writes a path. This isn't in the mode's text, which the user can change:
 * it depends on what is open and pinned, and the tools count on it.
 */
export function placeText(place: Place, tools: readonly ToolName[]): string {
  if (place.projects.length === 0) return 'No folder is open, so there are no project files.';
  const main = place.name(place.main);
  const folders = place.folders.map((f) => `${place.show(f)}/`);
  const several = folders.length > 1;
  const commands = tools.includes('run_command');
  const say: string[] = [];
  if (place.named) {
    const before = place.worked.filter((w) => !place.projects.includes(w)).map((w) => `${place.name(w)}/`);
    say.push(`You work in ${several ? 'these folders: ' : 'the folder '}${listed(folders)}. Start every path with the folder's name, for example ${main}/README.md.`);
    if (commands) say.push(`Commands run in ${main}/${place.projects.length > 1 ? ' unless you name another folder' : ''}.`);
    if (before.length > 0) say.push(`Earlier, this chat worked in ${listed(before)}.`);
  } else if (folders.includes('./')) {
    say.push(`You work in the folder ${main}. Every path is relative to this folder${commands ? ', and commands run in it' : ''}.`);
  } else {
    say.push(`You work in ${listed(folders)} of the project ${main}. Every path is relative to ${main}${commands ? ', and commands run there' : ''}.`);
  }
  // Diag looks at the whole PC
  if (!tools.includes('run_diag_script')) say.push(`Stay in ${several ? 'these folders' : 'this folder'} unless the user asks for something outside ${several ? 'them' : 'it'}.`);
  return say.join(' ');
}

/**
 * Asks for the line that splitNext() in shared/think.ts takes off the reply. It isn't in the mode's text for
 * the same reason as above: the chat counts on its form, and a setting switches it off. The wording was
 * measured against others (HISTORY.md, "The next step"): the last sentence keeps out tips such as running
 * tests that aren't there, and without the project notes, a rule in them for the end of a reply got lost.
 * The sentence about offers came later: a model that ended with "Would you like me to…?" left the line out.
 * Diag names /diag too, because further checks were sent to Build without it.
 */
export function nextRule(mode: Mode, changes: boolean): string {
  const how = !changes
    ? ' Nothing can be changed in this chat: suggest a further check or nothing, never a change.'
    : mode === 'build' ? ''
    : mode === 'diag' ? " This mode can't change files, so start it with /build when the step changes something, and with /diag when it only checks something."
    : " This mode can't change files or run commands, so start it with /build when the step changes something, and with /diag when it only looks something up with a command.";
  return [
    'When your final answer leaves one step open that clearly follows from it, such as a fix or the option you recommend, add that step as the very last line, below any ending that the project notes ask for, in exactly this form:',
    'Next: <the message the user would send to get it done>',
    `Write it as the user's own short order of at most 12 words, and name the file or command it is about, one that you have seen.${how}`,
    'The line replaces an offer in your text: never end with "Would you like me to ...?" or "Let me know if ...".',
    "Leave the line out when the user only wanted to know something, when you need an answer from the user first, or when the work is done: don't suggest tests, commits or checks that nobody mentioned.",
  ].join('\n');
}

export function systemPrompt(ctx: PromptContext): string {
  const text = ctx.text ?? defaultModeText(ctx.mode);
  const parts: string[] = [];
  if (ctx.format === 'none') {
    parts.push(text.none);
    if (ctx.toolsOff) parts.push(ctx.toolsOff);
  } else {
    parts.push(text.tools);
    if (ctx.format === 'text') parts.push(textToolPrompt(ctx.tools, ctx.place?.prefixes));
  }
  if (ctx.host) parts.push(ctx.host);
  if (ctx.skillPlaces) parts.push(ctx.skillPlaces);
  if (ctx.skills) parts.push(ctx.skills);
  if (ctx.brains) parts.push(ctx.mode === 'build' ? `${ctx.brains}\n${BRAIN_RULES}` : ctx.brains);
  if (ctx.attached) parts.push(ctx.attached);
  if (ctx.links) parts.push(ctx.links);
  if (ctx.place && ctx.format !== 'none') parts.push(placeText(ctx.place, ctx.tools));
  if (ctx.focus) parts.push(ctx.focus);
  if (ctx.memory) parts.push(ctx.memory);
  if (ctx.suggestNext) parts.push(nextRule(ctx.mode, ctx.suggestNext.changes));
  return parts.join('\n\n');
}

/** One nudge when a Build or Diag reply only announces work ("I'll now update…") instead of calling a tool. */
export const NUDGE = 'Go ahead: use the tools to do it now.';
/** For a reply without a visible word: a small model sometimes ends with only a thought. */
export const ANSWER_NUDGE = 'Your reply was empty. Answer now, from what you have found.';
/** For a Build reply that shows code but changed nothing: small models often answer a change request that way. */
export const APPLY_NUDGE = 'If the user asked for a change, make it now with replace_in_file or write_file. If they only asked a question, such as why, how or what it would look like, change nothing and answer only: No change.';
/** Up to six lines for a shell. */
const TO_TYPE = /```(?:powershell|pwsh|ps1|bash|zsh|sh|shell|console|terminal|cmd|bat|batch)\b(?:[^\n]*\n){1,7}?[ \t]*```/gi;
/** True when a reply shows code that can be a change. A few lines for a shell are what the user can type. */
export const showsCode = (text: string): boolean => text.replace(TO_TYPE, '').includes('```');

/** For a reply to /learn that saved nothing: small models write the page as text, or say that they have saved it. */
export const LEARN_NUDGE = 'No page is saved yet. Call save_page now, or answer "Nothing to save:" and why.';
/** True when a model answers /learn with the words above. */
export const savesNothing = (reply: string): boolean => /^\W*nothing to save\b/i.test(reply);

/** Goes with a picture that read_file opened. Only a user message can hold one, and to a small model that looks like a new request. */
export const OPENED = 'This is what you opened with read_file. Go on with my request.';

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
  return /^[^\S\r\n\u2028\u2029]*\d+[.)]\s+\S/m.test(text) || /\*\*Steps\*\*|^#+\s*Steps\b/im.test(text);
}
