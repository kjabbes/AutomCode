import { runOwnPowerShell, type RunOptions } from '../exec/run';

/**
 * One node of a script's syntax tree, as PowerShell's own parser sees it. `props` has the node's
 * properties by PowerShell's names, as text; a property that is a node, or a list of nodes, is in `refs`
 * as the positions of those nodes in the list.
 */
export interface ScriptNode {
  /** CommandAst, AssignmentStatementAst, … */
  type: string;
  /** the node around it; -1 for the script itself */
  parent: number;
  /** where its text is in the script */
  start: number;
  end: number;
  props: Record<string, string>;
  refs: Record<string, number[]>;
}

export type Parsed =
  | { ok: true; nodes: ScriptNode[] }
  /** `broken`: a syntax error, so PowerShell wouldn't run it either */
  | { ok: false; problem: string; broken?: boolean };

/**
 * Describes scripts, one node per line, every value in Base64. ParseInput only reads the text: nothing of
 * it runs. Each script arrives as one line of Base64 over stdin, never as a part of this code. With module
 * loading off, a name in a script can't load anything either. An alias is looked up here, because
 * PowerShell 5.1 and 7 have different ones.
 */
const DESCRIBE = `
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$utf8 = [Text.UTF8Encoding]::new($false)
$out = [Text.StringBuilder]::new()
$newline = [char]10
$ast = [Management.Automation.Language.Ast]
$skip = 'Parent', 'Extent', 'ErrorPosition', 'StaticType'
function Put($key, $value) {
  [void]$out.Append(' ').Append($key).Append(':').Append([Convert]::ToBase64String($utf8.GetBytes([string]$value)))
}
function Real($name) {
  for ($i = 0; $i -lt 5; $i++) {
    $alias = $ExecutionContext.InvokeCommand.GetCommand($name, 'Alias')
    if ($null -eq $alias) { break }
    $name = $alias.Definition
  }
  $name
}
foreach ($line in [Console]::In.ReadToEnd().Split($newline)) {
  if ($line.Trim() -eq '') { continue }
  $text = $utf8.GetString([Convert]::FromBase64String($line.Trim()))
  $tokens = $null
  $errors = $null
  $root = [Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
  if ($errors.Count -gt 0) {
    [void]$out.Append('error')
    Put 'message' $errors[0].Message
    Put 'line' $errors[0].Extent.StartLineNumber
    Put 'start' $errors[0].Extent.StartOffset
    Put 'end' $errors[0].Extent.EndOffset
    [void]$out.Append($newline).Append('end').Append($newline)
    continue
  }
  $nodes = @($root.FindAll({ $true }, $true))
  $at = [Collections.Generic.Dictionary[Management.Automation.Language.Ast, int]]::new()
  foreach ($n in $nodes) { $at[$n] = $at.Count }
  foreach ($n in $nodes) {
    [void]$out.Append($n.GetType().Name)
    Put 'parent' $(if ($null -eq $n.Parent) { -1 } else { $at[$n.Parent] })
    Put 'start' $n.Extent.StartOffset
    Put 'end' $n.Extent.EndOffset
    if ($n -is [Management.Automation.Language.CommandAst]) {
      $name = $n.GetCommandName()
      if ($name) {
        Put 'Name' $name
        Put 'Real' (Real $name)
      }
    }
    foreach ($p in $n.GetType().GetProperties()) {
      if ($skip -contains $p.Name) { continue }
      $v = $p.GetValue($n, $null)
      if ($null -eq $v) { continue }
      if ($v -is $ast) {
        Put "@$($p.Name)" $at[$v]
      } elseif ($v -is [Management.Automation.VariablePath]) {
        Put 'Variable' $v.UserPath
        Put 'Drive' $v.DriveName
      } elseif ($v -is [Management.Automation.Language.ITypeName]) {
        Put $p.Name $v.FullName
      } elseif ($v -is [Collections.IEnumerable] -and $v -isnot [string]) {
        $list = foreach ($e in $v) {
          if ($e -is $ast) { $at[$e] } elseif ($e.Item1 -is $ast) { $at[$e.Item1]; $at[$e.Item2] }
        }
        Put "@$($p.Name)" ($list -join ',')
      } else {
        Put $p.Name $v
      }
    }
    [void]$out.Append($newline)
  }
  [void]$out.Append('end').Append($newline)
}
[Console]::Out.Write($out.ToString())
`;

/** Long enough for a slow PC to start PowerShell. */
const PARSE_TIMEOUT_MS = 30_000;

/**
 * The parser itself loads modules and assemblies for these two, before anything runs. `using` comes first
 * in a script, `configuration` can start any statement; a comment that begins with the word asks for nothing.
 */
const LOADS = /(?:^|[;\r\n\u0085]|#>)[\s\u0085]*(using)(?![\w-])|(?:^|[;\r\n\u0085=({&|]|#>)[\s\u0085]*(configuration)(?![\w-])/im;
/** Characters that don't show, or that turn the reading direction: the script could look different from what runs. */
const INVISIBLE = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/u;

/** Why a script isn't given to the parser at all. */
function notForParser(script: string): string | undefined {
  const hidden = INVISIBLE.exec(script);
  if (hidden) {
    const code = (hidden[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
    return `It has a character that doesn't show (U+${code}), so it can look different from what runs.`;
  }
  const loads = LOADS.exec(script);
  return loads ? `It uses "${(loads[1] ?? loads[2]).toLowerCase()}", which loads code from elsewhere.` : undefined;
}

const decode = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8');

function readNode(line: string): ScriptNode {
  const [type, ...fields] = line.split(' ');
  const node: ScriptNode = { type, parent: -1, start: 0, end: 0, props: {}, refs: {} };
  for (const field of fields) {
    const colon = field.indexOf(':');
    const key = field.slice(0, colon);
    const value = decode(field.slice(colon + 1));
    if (key === 'parent' || key === 'start' || key === 'end') node[key] = Number(value);
    else if (key.startsWith('@')) node.refs[key.slice(1)] = value === '' ? [] : value.split(',').map(Number);
    else node.props[key] = value;
  }
  return node;
}

/** An error with the text in front of it: "line 1" says little about a script that is one long line. */
function placeOf(script: string, start: number, end: number): string {
  const before = script.slice(0, start).split('\n').at(-1)?.trimStart() ?? '';
  const text = `${before.length > 50 ? `…${before.slice(-50)}` : before}${script.slice(start, end).split('\n')[0].slice(0, 20)}`;
  return text ? ` at "${text}"` : '';
}

/**
 * Parses PowerShell scripts without running them. `undefined` when PowerShell can't be started, or
 * doesn't answer: then nothing is known about the scripts.
 */
export async function parsePowerShell(scripts: readonly string[], opts: Pick<RunOptions, 'shell' | 'signal'>): Promise<Parsed[] | undefined> {
  const refused = scripts.map(notForParser);
  const sent = scripts.filter((_, i) => refused[i] === undefined);
  const parsed: Parsed[] = [];
  if (sent.length > 0) {
    // an empty script would be an empty line
    const input = sent.map((s) => Buffer.from(s || ' ', 'utf8').toString('base64')).join('\n');
    const out = await runOwnPowerShell(DESCRIBE, input, { ...opts, timeoutMs: PARSE_TIMEOUT_MS });
    if (out === undefined) return undefined;
    let nodes: ScriptNode[] = [];
    let problem: string | undefined;
    for (const line of out.split('\n')) {
      if (line === 'end') {
        parsed.push(problem === undefined ? { ok: true, nodes } : { ok: false, problem, broken: true });
        nodes = [];
        problem = undefined;
      } else if (line.startsWith('error ')) {
        const { props, start, end } = readNode(line);
        problem = `PowerShell can't read line ${props.line}${placeOf(sent[parsed.length], start, end)}: ${props.message}`;
      } else if (line !== '') {
        nodes.push(readNode(line));
      }
    }
    if (parsed.length !== sent.length) return undefined;
  }
  let next = 0;
  return refused.map((problem) => (problem === undefined ? parsed[next++] : { ok: false, problem }));
}
