import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { purposeOf, type ToolArgs } from '../agent/validate';
import type { ChatFolder, SavedScript } from '../diag/folder';
import { missingCommands, missingNames } from '../diag/lookup';
import { foundNothing, shortErrors, squeeze, squeezeWideTables, unshown } from '../diag/output';
import { asVerdict, rateScript, ScriptPlace, unchecked } from '../diag/rate';
import { commandsLike, commandsOf, Computer, knownComputer, parseSystem, systemCheck, systemLabel, systemText } from '../diag/system';
import { behindWildcard, IS_WINDOWS, isInside, placeOfWord, realPathOrUndefined, samePath } from '../context/paths';
import { isEverything } from '../context/place';
import { placesAway } from '../context/share';
import { charsThatFit } from '../context/tokens';
import { countLines } from '../edits/text';
import { namelessContent, namesGit, onlyReading, workingTrees } from '../exec/git';
import { allowsReading, behindOption, besideOwn, classifyCommand, classifyDiagCommand, diagPolicyOf, isGitView, PathCheck, tokenize, Verdict, withoutCd } from '../exec/policy';
import { computerIn, connectionProblem, runThere, There, Via } from '../exec/remote';
import { plainText, psQuoted, runCommand, RunResult, shQuoted, systemVariables } from '../exec/run';
import { maskSecrets, maskTexts } from '../secrets/filter';
import { fail, isOutcome, resolvePath, statOrUndefined, stopped, titleText, type ToolEnv, type ToolOutcome } from './env';

/** The tools that start something: a command, a script of Diag, and the check of a system (ARCHITECTURE.md, sections 11 and 12). */

const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

/** The system check takes a second here. Another computer has to be reached first. */
const CHECK_TIMEOUT_MS = 30_000;

const CHECK_THERE_TIMEOUT_MS = 60_000;

/** A running command shows this much of the end of its output. */
const LIVE_CHARS = 8000;

/** A row keeps this much of the output. */
const DETAIL_CHARS = 20_000;

/** The output of a script that is kept in its file, in bytes. */
const MAX_SCRIPT_OUTPUT = 1024 * 1024;

/** The end of a command's output that is kept while it runs, in characters: far more than the model gets, because padding goes first. */
const MAX_COMMAND_OUTPUT = 512 * 1024;

/** Where a command runs: the folder the model names, else the chat's project. */
async function commandFolder(folder: string | undefined, env: ToolEnv): Promise<string | ToolOutcome> {
  const { place } = env;
  if (folder === undefined || isEverything(folder)) return place.main;
  // a project needs no question, also when only a part of it is pinned: build and test commands start at its root
  const meant = place.resolve(folder);
  if ('abs' in meant && place.projects.some((p) => samePath(p, meant.abs))) return meant.abs;
  const r = await resolvePath(folder, env, 'change');
  return isOutcome(r) ? r : r.abs;
}

/** Where a command or a script runs, for the check of it. In a `foreign` folder it asks anyway, and Git doesn't start before the answer. */
function placeOf(text: string, cwd: string, foreign: boolean, env: ToolEnv) {
  const guards = (p: string, real?: string): boolean => env.brains?.guards(p, real) === true;
  const trees = once(workingTrees);
  const git = env.brains !== undefined && namesGit(text);
  return {
    base: cwd,
    inside: (p: string): boolean => env.focus.containsLexically(p),
    realPath: once(realPathOrUndefined),
    namelessContent: foreign ? undefined : namelessContent,
    guards(p: string, real?: string): boolean {
      // behind a link, an old Git takes the repository around the link (gitAsks)
      const shown = git && real !== undefined ? [...trees(real), ...trees(p)] : [];
      // all are asked: for a model inside, that is noted
      return [guards(p, real), ...shown.map((tree) => guards(tree))].includes(true);
    },
  } satisfies ScriptPlace & PathCheck;
}

/** Remembers each answer. In a line with a hundred wildcards, each one leads to the same links, and looking them up again took seconds. */
function once<T>(look: (p: string) => T): (p: string) => T {
  const found = new Map<string, T>();
  return (p) => {
    if (!found.has(p)) found.set(p, look(p));
    return found.get(p) as T;
  };
}

/** What a text names that can be on a server, whatever stands around it: the drives of Windows, and elsewhere every folder. The checks go by the name of a network path. */
const farPlaces = (text: string): string[] =>
  IS_WINDOWS ? (text.match(/(?<![\w$])[a-z]:(?![\w:])/gi) ?? []).map((drive) => `${drive}\\`) : tokenize(text).flatMap((t) => /(?:^|=)(\/.*)/.exec(t)?.[1] ?? []);

export async function runCommandTool(args: ToolArgs['run_command'], env: ToolEnv): Promise<ToolOutcome> {
  const cwd = await commandFolder(args.folder, env);
  if (typeof cwd !== 'string') return cwd;
  const { place } = env;
  if (!(await statOrUndefined(cwd))?.isDirectory()) return fail(`${place.show(cwd)} isn't a folder, so the command didn't run.`, 'not found');
  const written = args.command;
  args = { ...args, command: withoutCd(written, cwd) };
  const temporary = place.projects.length === 0 && samePath(cwd, place.main);
  // VS Code's trust is for the workspace. Elsewhere, even git status can start a program that the folder's own settings name
  const foreign = !temporary && !place.inWorkspace(cwd);
  const folder = temporary ? "this chat's temporary folder" : foreign ? cwd : place.name(cwd);
  const where = placeOf(args.command, cwd, foreign, env);
  const words = tokenize(args.command).map(behindOption);
  const named = words.map((t) => placeOfWord(t, cwd));
  // a command can print a note in more ways than one, such as git diff, so what counts is where it can look
  const places = [cwd, ...env.focus.roots, ...named];
  const far = farPlaces(args.command);
  const off = await placesAway([...places, ...far]);
  const lost = [...named, ...far].find((p) => off.has(p));
  let verdict: Verdict;
  if (lost) verdict = { safe: false, reason: `Needs your OK: ${lost} can't be reached.` };
  else verdict = env.readOnly ? classifyDiagCommand(args.command, where, diagPolicyOf(env.policy)) : classifyCommand(args.command, env.policy, where);
  if (env.readOnly) {
    // models often send a pipe here, so what only reads goes the way of a script. The rest is refused without a card
    if (!verdict.safe) return runDiagScriptTool({ purpose: args.purpose ?? purposeOf(args.command), script: args.command }, env, { verdict, cwd, folder, foreign });
  } else if (!lost && !verdict.safe && env.denied.length === 0 && allowsReading(env.policy)) {
    // it can still be several commands that only read, or one that only the check of scripts knows
    const left = besideOwn(args.command, env.policy, where);
    if (left !== '') {
      env.update({ meta: 'checking…' });
      const rating = await rateScript(left ?? args.command, { ...where, policy: env.policy }, { shell: env.shell, signal: env.signal });
      if (env.signal.aborted) return stopped();
      // the shell would refuse it too, so there is nothing to ask the user: the model corrects it
      if (rating.broken) return { ...fail(`Nothing ran: the command has a syntax error. ${rating.problem}`, 'syntax error'), details: `${rating.problem}\n\n${args.command}` };
      verdict = asVerdict(rating, verdict);
    }
    // it runs as the user's own command does alone, with the whole environment
    if (left === '' || (left && verdict.safe)) verdict = { safe: true, reason: 'Safe: your own list has it.' };
  }
  if (foreign && verdict.safe) verdict = { ...verdict, safe: false, reason: 'Needs your OK: the folder is outside the workspace.' };
  // a wildcard also finds links, and they lead somewhere else
  const linked = words.filter((_w, i) => !off.has(named[i])).flatMap((w) => behindWildcard(w, cwd)).map((w) => placeOfWord(w, cwd));
  const guarded = [...new Set([...places, ...linked])].filter((p) => where.guards(p, off.has(p) ? undefined : where.realPath(p)));
  if (guarded.length > 0) verdict = { ...verdict, safe: false, reason: `${verdict.safe ? 'Needs your OK: it' : `${verdict.reason} It`} can print notes that stay in your network, and the model runs outside it.` };
  const mayInAuto = (): boolean => env.autoScope === 'editsAndSafeCommands' && verdict.safe;
  env.trace?.('May this command run without a card?', () => `${env.auto && mayInAuto() ? 'Yes' : 'No'}. Auto is ${env.auto ? 'on' : 'off'}, automcode.auto.scope is ${env.autoScope}. ${verdict.reason}`);
  // the title is one masked line of what the model wrote, cut when it is long, and with the answer the card is gone: then the
  // opened row shows what ran
  const all = titleText(written) === written ? undefined : args.command;
  const inRow = (text: string): string => (all === undefined ? text : withOutput(all, text));
  if (!env.auto || !mayInAuto()) {
    // not masked: the user approves what runs, and a part that looks like a secret could be the harmful one
    const { command } = args;
    const purpose = args.purpose && maskSecrets(args.purpose).text;
    env.update({ meta: undefined }); // the check is over
    const d = await env.ask({ type: 'command', purpose, command, cwd: folder, reason: verdict.reason }, () => (mayInAuto() ? 'run' : undefined));
    if (d.choice === 'stop') return stopped();
    if (d.choice !== 'run') return { content: "The user didn't run this command.", state: 'rejected', meta: 'not run', details: all, endTurn: true };
  }
  const live = liveOutput(env, inRow);
  const reads = !lost && (verdict.reads || isGitView(args.command, where));
  env.update({ meta: 'running…' });
  const res = await runCommand(args.command, {
    cwd,
    shell: env.shell,
    timeoutMs: COMMAND_TIMEOUT_MS,
    signal: env.signal,
    maxChars: MAX_COMMAND_OUTPUT,
    readable: true,
    env: reads ? await onlyReading(env.home) : undefined,
    onOutput: live.add,
  });
  live.end();
  if (res.error) return fail(res.error);
  // masked first, then cut to the result budget: the model gets the end, and no secret half-masked
  const masked = maskSecrets(squeezeWideTables(res.output.trimEnd()));
  const room = charsThatFit(masked.text, env.resultChars, true);
  const output = masked.text.slice(masked.text.length - room) || '(no output)';
  const details = inRow(masked.text.slice(-DETAIL_CHARS) || '(no output)');
  const note = res.truncated || masked.text.length > room ? ' (only the end of the output is shown)' : '';
  if (res.stopped) return { content: `Stopped by the user. Output so far:\n${output}`, state: 'stopped', meta: 'stopped', details, masked: masked.count };
  if (res.timedOut) {
    return { content: `The command didn't finish within ${COMMAND_TIMEOUT_MS / 60000} minutes and was stopped. Output so far${note}:\n${output}`, state: 'error', meta: 'timed out', details, masked: masked.count };
  }
  return { content: `Exit code ${res.exitCode ?? 'unknown'}${note}\n${output}${reads ? heldBack(output) : ''}`, state: 'done', meta: `exit ${res.exitCode ?? '?'}`, details, masked: masked.count };
}

/** For the model, which would tell the user that .env is a binary file: behind what Git prints with onlyReading. */
const heldBack = (output: string): string =>
  /Binary files .+ differ$|\| +Bin \d+ -> \d+ bytes$|^-\t-\t/m.test(output) ? '\n[A file that may hold secrets counts as binary here. read_file asks the user before it shows one.]' : '';

/** Shows the end of a running command's output on its row, four times a second at most. */
function liveOutput(env: ToolEnv, details: (output: string) => string): { add(text: string): void; end(): void } {
  let live = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    timer = undefined;
    // masked first, then cut: of a secret cut in two, the second half would show
    env.update({ details: details(maskSecrets(plainText(live)).text.slice(-LIVE_CHARS)) });
  };
  return {
    add: (text) => {
      live = (live + text).slice(-8 * LIVE_CHARS);
      timer ??= setTimeout(flush, 250);
    },
    end: () => clearTimeout(timer),
  };
}

/**
 * For the model. PowerShell says nothing when a script filters by a property that doesn't exist, and models
 * invent some. Those of this PC were looked up before; of another computer nothing is known.
 */
const noOutput = (there: boolean): string =>
  `(no output: nothing matched${there ? ", or the script filters by a property that doesn't exist. Format-List * on one object shows the real ones" : ''})`;

/** For the model: an output without the values would be filled with made-up ones. */
const objectShown = (name: string): string =>
  `\n[The output shows objects such as ${name} in place of values. Don't guess the values: read them in the script with a calculated column, as in @{n='DNS';e={$_.DNSServer.ServerAddresses}}.]`;

/** The start of a long output, up to the end of a line, and a note about the rest. */
function startOf(text: string, maxChars: number, rest: (nextLine: number) => string): string {
  if (text.length <= maxChars) return text || '(no output)';
  const end = text.lastIndexOf('\n', maxChars);
  const shown = text.slice(0, end > 0 ? end : maxChars);
  const lines = countLines(shown);
  return `${shown}\n[Not complete: only lines 1-${lines} of ${countLines(text)} are shown. ${rest(lines + 1)}]`;
}

/** A script and what it printed, for its row. */
const withOutput = (script: string, output: string, title = 'Output'): string => `${script}\n\n── ${title} ──\n${output}`;

interface ScriptRun {
  /** another computer; without it, the script runs on this PC */
  there?: There;
  /** a PowerShell script, else one for sh */
  windows: boolean;
  /** where it starts on this PC */
  cwd: string;
  timeoutMs: number;
  /** nobody approved it */
  alone?: boolean;
  /** the check found that it only reads */
  reads?: boolean;
}

/**
 * Runs a saved script as the user, on this PC or on another computer, and keeps its output next to it. The
 * output is masked first and cut later: no secret ends up half-masked in the file or in the result.
 */
async function runScript(script: string, saved: SavedScript, { there, windows, cwd, timeoutMs, alone, reads }: ScriptRun, scratch: ChatFolder, env: ToolEnv): Promise<{ res: RunResult; text: string; masked: number; empty: boolean }> {
  const live = liveOutput(env, (output) => withOutput(script, output));
  const variables = alone ? systemVariables() : undefined;
  const opts = { cwd, shell: env.shell, timeoutMs, signal: env.signal, maxChars: MAX_SCRIPT_OUTPUT, onOutput: live.add };
  const res = there
    ? await runThere(there, { script, file: saved.file, windows }, opts, env.ssh)
    : // Write-Host prints at once, while PowerShell holds a table back to measure its columns: without 6>&1,
      // which puts both into one stream, the headings would come before all tables.
      await runCommand(IS_WINDOWS ? `& ${psQuoted(saved.file)} 6>&1` : `sh ${shQuoted(saved.file)}`, { ...opts, readable: true, env: reads ? await onlyReading(env.home, variables) : variables });
  live.end();
  const printed = squeeze(res.output.trimEnd());
  const masked = maskSecrets(windows ? shortErrors(printed) : printed);
  if (!res.error) {
    const bytes = Buffer.from(masked.text, 'utf8');
    await scratch.create(); // the script may have removed it
    await writeFile(saved.output, bytes.length > MAX_SCRIPT_OUTPUT ? bytes.subarray(0, MAX_SCRIPT_OUTPUT) : bytes, { mode: 0o600 });
  }
  return { res, text: masked.text, masked: masked.count, empty: foundNothing(printed) };
}

/** What Diag can still do for a computer that it can't reach. */
const byHand = (name: string): string =>
  `Write one read-only script for it in a code block that starts with the line "# Remote: ${name}", and ask the user to run it there and paste the output back. If you don't know which system it runs, ask that first.`;

/**
 * check_system: which system a computer runs, once per chat (ARCHITECTURE.md, section 11). The right commands
 * depend on it, so Diag starts with this PC, and a script for another computer waits for the check. Another
 * computer is contacted only after the user has chosen how, on a card.
 */
export async function checkSystemTool({ computer }: ToolArgs['check_system'], env: ToolEnv): Promise<ToolOutcome> {
  const { scratch } = env;
  if (!scratch) return fail('Only Diag mode checks a system.', 'not in this mode');
  const at = computerIn(computer);
  if ('problem' in at) return fail(at.problem, 'not a name');
  const { name } = at;
  const known = knownComputer(env.computers, name);
  if (known) return { content: systemText(known), state: 'done', meta: systemLabel(known.system) };

  let there: There | undefined;
  if (name) {
    // PowerShell remoting signs in as the Windows user, so it can't take another one
    const ways: Via[] = IS_WINDOWS && !name.includes('@') ? ['ssh', 'winrm'] : ['ssh'];
    // a no counts for the whole turn: small models ask for the same computer again and again
    const d = env.refused.has(name.toLowerCase()) ? { choice: 'deny' } : await env.ask({ type: 'connect', computer: name, ways });
    if (d.choice === 'stop') return stopped();
    const via = ways.find((w) => w === d.choice);
    if (!via) {
      env.refused.add(name.toLowerCase());
      return { content: `The user didn't allow a connection to ${name}. To examine this PC, leave computer out. For ${name}: ${byHand(name)}`, state: 'rejected', meta: 'not connected' };
    }
    there = { name, via };
  }
  env.update({ meta: there ? 'connecting…' : 'checking…' });
  const timeoutMs = there ? CHECK_THERE_TIMEOUT_MS : CHECK_TIMEOUT_MS;
  let details = '';
  // over SSH nothing is known yet: a Windows computer has no sh, so PowerShell is the second try
  for (const windows of !there ? [IS_WINDOWS] : there.via === 'ssh' ? [false, true] : [true]) {
    const script = systemCheck(windows);
    const saved = await scratch.saveCheck(name ?? 'this PC', script, windows);
    env.update({ path: saved.file });
    const { res, text } = await runScript(script, saved, { there, windows, cwd: scratch.dir, timeoutMs, alone: true }, scratch, env);
    details = withOutput(script, text || '(no output)');
    if (res.stopped) return { ...stopped(), details };
    const problem = res.timedOut ? `It didn't answer within ${timeoutMs / 1000} seconds.` : there ? connectionProblem(there, res) : res.error;
    if (problem) {
      const why = name ? `AutomCode couldn't connect to ${name}. ${problem}` : problem;
      return { ...fail(name ? `${why} ${byHand(name)}` : why, name ? 'not connected' : 'error'), details: `${why}\n\n${details}` };
    }
    const system = parseSystem(res.output);
    if (system) {
      const found: Computer = { there, system };
      env.computers.set((name ?? '').toLowerCase(), found);
      return { content: systemText(found), state: 'done', meta: systemLabel(system), details };
    }
  }
  return { ...fail(`The check couldn't tell which system ${name ?? 'this PC'} runs.${name ? ` ${byHand(name)}` : ''}`, 'unknown system'), details };
}

/** A call of run_command that isn't on Diag's list of commands. */
interface OtherCommand {
  /** says why it isn't */
  verdict: Verdict;
  /** the folder it runs in, and its name for the card */
  cwd: string;
  folder: string;
  /** that is outside the workspace, where every command asks */
  foreign: boolean;
}

/**
 * run_diag_script: a script that examines a computer (ARCHITECTURE.md, section 11), this PC unless it names
 * another one. It is rated first. In Auto a script that only reads runs by itself on this PC; every other
 * one waits for the user, who sees all of it. What runs is a file with exactly the rated text; a script the
 * user turned down leaves none. A `command` runs here too, in its own folder, but only if it reads and
 * nothing else.
 */
export async function runDiagScriptTool({ purpose, script, computer }: ToolArgs['run_diag_script'], env: ToolEnv, command?: OtherCommand): Promise<ToolOutcome> {
  const { scratch } = env;
  if (!scratch) return fail('Scripts only run in Diag mode.', 'not in this mode');
  env.update({ meta: 'checking…', details: script });
  const at = computerIn(computer);
  if ('problem' in at) return { ...fail(at.problem, 'not a name'), details: script };
  const target = at.name ? knownComputer(env.computers, at.name) : undefined;
  if (at.name && !target) {
    // the script was written without knowing the system, so it waits: the model gets the commands that fit
    env.update({ title: `System check: ${at.name}`, meta: undefined, details: undefined });
    const check = await checkSystemTool({ computer: at.name }, env);
    return check.state === 'done' ? { ...check, content: `Your script didn't run yet, because the system had to be checked first. ${check.content}` } : check;
  }
  const there = target?.there;
  const windows = target ? target.system.family === 'windows' : IS_WINDOWS;
  const cwd = command?.cwd ?? scratch.dir;
  // nothing is known about the files of another computer, so a path there is judged by its name alone
  const paths: ScriptPlace = there
    ? { base: windows ? 'C:\\' : '/', realPath: () => undefined, windows }
    : {
        ...placeOf(script, cwd, command?.foreign === true, env),
        inside: (p) => env.focus.containsLexically(p) || isInside(p, scratch.dir),
        // a command belongs to the project. A script looks at the whole PC, and so does a command without a project
        everywhere: !command || env.place.projects.length === 0,
        policy: diagPolicyOf(env.policy),
      };
  const how = { shell: env.shell, signal: env.signal };
  const [away] = there ? [] : await placesAway(farPlaces(script));
  const rating = away ? unchecked(`${away} can't be reached.`) : await rateScript(script, paths, how);
  if (env.signal.aborted) return { ...stopped(), details: script };
  if (command && rating.verdict !== 'readonly') {
    const why = asVerdict(rating, command.verdict).reason.replace(/^Needs your OK: /, '');
    return fail(`In Diag, run_command only runs read-only commands. This one isn't allowed: ${why} For a check that only reads, use run_diag_script.`, 'not in Diag');
  }
  // PowerShell would refuse it too, so there is nothing to ask the user: the model corrects it
  if (rating.broken) {
    const like = commandsLike(script, commandsOf(target, env.commands));
    const how = like ? ` These commands work, so take the one that fits as it is:\n${like}` : '';
    return { ...fail(`Nothing ran: the script has a syntax error. ${rating.problem} Correct it and call run_diag_script again.${how}`, 'syntax error'), details: `${rating.problem}\n\n${script}` };
  }
  // the same for names that this PC doesn't have; those of another computer aren't known here
  const back = (why: string, meta: string): ToolOutcome => ({ ...fail(`Nothing ran. ${why} Correct the script and call run_diag_script again.`, meta), details: `${why}\n\n${script}` });
  const missing = there ? [] : await missingCommands(rating.unfamiliar ?? [], how);
  if (missing.length > 0) {
    return back(missing.map((m) => `This PC has no command ${m.name}.${m.similar.length ? ` It has ${m.similar.join(', ')}.` : ''}`).join(' '), 'unknown command');
  }
  // the same for parameters, variables and properties. PowerShell shows a variable or a property that doesn't exist
  // as empty, and calculates with it as 0. A script comes back once: when the model sends the same one again, it
  // runs, because the names could be right after all
  if (rating.verdict === 'readonly' && !env.doubted.has(script)) {
    const unset = (rating.unset ?? []).map((v) => (/^_\w/.test(v) ? `$${v} is empty: a dot is missing in $_.${v.slice(1)}.` : `The script reads $${v}, but never sets it.`));
    const gaps = (there ? [] : await missingNames(script, how)).map(({ command, names, known }) =>
      command
        ? `${command} has no parameter ${names.join(', ')}. It has ${known.join(', ')}.`
        : `The script reads ${names.join(', ')}, which these objects don't have. They have ${known.join(', ')}.`,
    );
    if (unset.length + gaps.length > 0) {
      env.doubted.add(script);
      return back([...unset, ...gaps].join(' '), 'unknown name');
    }
  }
  if (env.signal.aborted) return { ...stopped(), details: script };
  const { outside = [] } = rating;
  // without a path, a command looks at the folder it runs in, or where that leads
  const notes = paths.guards?.(cwd, paths.realPath(cwd)) === true;
  // after a Deny too: a script can reach that folder in more ways than the check of it sees
  const asks = there !== undefined || command?.foreign || notes || outside.length > 0 || env.denied.length > 0;
  const mayInAuto = (): boolean => !asks && env.autoScope === 'editsAndSafeCommands' && rating.verdict === 'readonly';
  let alone = env.auto && mayInAuto();
  env.trace?.('May this script run without a card?', () => `${alone ? 'Yes' : 'No'}. Auto is ${env.auto ? 'on' : 'off'}, automcode.auto.scope is ${env.autoScope}. The check of the script (src/diag/rate.ts) says:\n\n${JSON.stringify({ ...rating, otherComputer: there !== undefined, outsideWorkspace: command?.foreign === true, notesThatStay: notes, deniedFolders: env.denied.length }, maskTexts)}`);
  if (!alone) {
    // not masked: the user approves what runs, and a part that looks like a secret could be the harmful one
    const { changing, problem } = rating;
    const folder = command && (command.foreign ? `${command.folder} (outside the workspace)` : command.folder);
    const unknown = notes ? [...rating.unknown, `${folder ?? cwd}: notes there stay in your network`] : rating.unknown;
    env.update({ meta: undefined }); // the check is over
    const d = await env.ask({ type: 'script', purpose, script, changing, unknown, problem, ...(there && { computer: there.name }), ...(folder && { folder }), ...(outside.length > 0 && { outside }) }, () => (mayInAuto() ? 'run' : undefined));
    if (d.choice === 'stop') return { ...stopped(), details: script };
    if (d.choice !== 'run') return { content: "The user didn't run this script.", state: 'rejected', meta: 'not run', details: script, endTurn: true };
    alone = d.auto === true;
  }

  const saved = await scratch.save(purpose, script, windows);
  env.update({ meta: there ? `running on ${there.name}…` : 'running…', path: saved.file });
  const { res, ...out } = await runScript(script, saved, { there, windows, cwd, timeoutMs: COMMAND_TIMEOUT_MS, alone, reads: rating.verdict === 'readonly' }, scratch, env);
  const ran = alone ? 'auto' : 'asked';
  const lost = there && !res.stopped && !res.timedOut ? connectionProblem(there, res) : undefined;
  if (lost) {
    const why = `The connection to ${there?.name} failed. ${lost}`;
    return { ...fail(why, 'not connected'), details: `${why}\n\n${withOutput(script, out.text)}`, ran };
  }
  if (res.error) return { ...fail(res.error), ran };
  if (!there && res.exitCode !== 0 && /PSSecurityException|about_Execution_Policies/.test(res.output) && res.output.includes(path.basename(saved.file))) {
    const why = "Windows didn't run the script: a policy on this PC allows only signed scripts. AutomCode doesn't work around it.";
    return { ...fail(`${why} Tell the user. Single commands such as Get-Service still work with run_command.`, 'blocked by a policy'), details: `${why}\n\n${script}`, ran };
  }

  const note = res.truncated ? ' (the output was longer than 1 MB, so its start is missing)' : '';
  // room for the exit code and the notes, so the session doesn't cut the result a second time
  const object = windows ? unshown(out.text) : undefined;
  const hint = (object ? objectShown(object) : '') + (!there && rating.verdict === 'readonly' ? heldBack(out.text) : '');
  const output = out.text
    ? startOf(
        out.text,
        charsThatFit(out.text, Math.max(200, env.resultChars - 500 - hint.length)),
        (next) => `The rest can change the answer, so don't answer yet: filter more in the script and run it again, or read on: read_file with path "${path.basename(saved.output)}" and offset ${next}, or search_code with that path.`,
      ) + hint
    : windows ? noOutput(there !== undefined) : '(no output)';
  const shown = startOf(out.text, DETAIL_CHARS, () => `All of it is in ${saved.output}`);
  const result = { masked: out.masked, ran } as const;
  if (res.stopped) return { ...result, content: `Stopped by the user${note}. Output so far:\n${output}`, state: 'stopped', meta: 'stopped', details: withOutput(script, shown) };
  if (res.timedOut) {
    const why = `The script didn't finish within ${COMMAND_TIMEOUT_MS / 60000} minutes and was stopped.`;
    return { ...result, content: `${why} Output so far${note}:\n${output}`, state: 'error', meta: 'timed out', details: `${why}\n\n${withOutput(script, shown)}` };
  }
  const exit = res.exitCode ?? 'unknown';
  const where = there ? ` on ${there.name}` : '';
  return { ...result, empty: out.empty, content: `Exit code ${exit}${where}${note}\n${output}`, state: 'done', meta: `exit ${exit}`, details: withOutput(script, shown, `Output${where}, exit code ${exit}`) };
}
