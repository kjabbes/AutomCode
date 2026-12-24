import { runOwnPowerShell, type RunOptions } from '../exec/run';

/**
 * Models invent commands, such as Get-WinService, parameters, such as Get-Date -Days, and properties, such as
 * FreeSpace of Get-Volume. AutomCode finds that out before anything runs, and names what does exist, so the
 * model corrects the script in one step (ARCHITECTURE.md, section 11).
 */
export interface MissingCommand {
  name: string;
  /** the commands that come closest, the best one first */
  similar: string[];
}

/**
 * Each line has a name, then words to look for. A pattern finds what the modules on this PC have, and
 * loads none of them. Only a name that no module has is looked for as it is: that finds programs.
 */
const LOOK_UP = `
foreach ($line in [Console]::In.ReadToEnd().Split([char]10)) {
  $name, $words = $line.Split(' ')
  if ((Get-Command ($name -replace '.$', '[$0]') -ErrorAction Ignore) -or (Get-Command $name -ErrorAction Ignore)) { continue }
  $near = foreach ($word in $words) { Get-Command "$($name.Split('-')[0])-*$word*" -CommandType Cmdlet, Function -ErrorAction Ignore }
  "$name $($near.Name)"
}
`;

/** Long enough for a slow PC. When a lookup fails, the script goes its way without it. */
const LOOK_UP_TIMEOUT_MS = 30_000;
/** Nothing else of a script goes to the lookup. */
const CMDLET = /^[a-z]+-[a-z]\w*$/i;

/** The words of a cmdlet's noun without a plural s: "Win" and "Service" for Get-WinServices. Shorter ones say nothing. */
const wordsOf = (name: string): string[] =>
  (name.slice(name.indexOf('-') + 1).match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).map((w) => w.replace(/(?<=[a-z])s$/, '')).filter((w) => w.length > 2);

/** The names that have most in common with these words: Get-Service comes before Get-NetFirewallServiceFilter. */
export function closest(words: readonly string[], names: readonly string[]): string[] {
  const nounOf = (name: string): string => name.slice(name.indexOf('-') + 1).toLowerCase();
  const inCommon = (name: string): number => words.filter((w) => nounOf(name).includes(w.toLowerCase())).join('').length;
  const share = (name: string): number => inCommon(name) / nounOf(name).length;
  return [...new Set(names)].sort((a, b) => share(b) - share(a) || inCommon(b) - inCommon(a) || a.length - b.length).slice(0, 3);
}

/** The cmdlets of these that this PC doesn't have. None when the lookup fails: then PowerShell itself says it. */
export async function missingCommands(names: readonly string[], opts: Pick<RunOptions, 'shell' | 'signal'>): Promise<MissingCommand[]> {
  const cmdlets = [...new Set(names)].filter((n) => CMDLET.test(n));
  if (cmdlets.length === 0) return [];
  const input = cmdlets.map((n) => [n, ...wordsOf(n)].join(' ')).join('\n');
  const out = await runOwnPowerShell(LOOK_UP, input, { ...opts, timeoutMs: LOOK_UP_TIMEOUT_MS });
  return (out ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, ...near] = line.split(' ').filter(Boolean);
      return { name, similar: closest(wordsOf(name), near) };
    });
}

/** Names in a script that don't exist where they are used. */
export interface MissingNames {
  /** the command that has no such parameters; without it, the names are properties */
  command?: string;
  names: string[];
  /** what there is, the likeliest first */
  known: string[];
}

/**
 * Asks PowerShell which parameters its commands don't have, and its completion what it would offer in place of
 * each property name. Both know that from the commands, types and classes on this PC: nothing of the script
 * runs, but the modules of its commands are loaded, so only a script that the check rated as reading only comes
 * here. The script arrives as Base64 over stdin. Completion also sees the variables of this code, so their
 * names start with "ac".
 */
const LOOK_IN = String.raw`
$acText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
$acRoot = [Management.Automation.Language.Parser]::ParseInput($acText, [ref]$null, [ref]$null)
function Find-Node($acType) { $acRoot.FindAll({ $args[0].GetType().Name -eq $acType }, $true) }
function Get-Around($acNode, $acType) {
  do { $acNode = $acNode.Parent } while ($acNode -and $acNode.GetType().Name -ne $acType)
  $acNode
}
function Show-Names($acFound) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress $acFound))) }
function Show-Place($acNames, $acCode, $acAt) {
  $acKnown = try {
    foreach ($acMatch in [Management.Automation.CommandCompletion]::CompleteInput($acCode, $acAt, $null).CompletionMatches) { if ($acMatch.ResultType -eq 'Property') { $acMatch.CompletionText } }
  } catch { }
  if ($acKnown) { Show-Names @{ names = @($acNames); known = @($acKnown) } }
}
function Show-Gap($acNames, $acExtent) {
  Show-Place $acNames $acText.Remove($acExtent.StartOffset, $acExtent.EndOffset - $acExtent.StartOffset) $acExtent.StartOffset
}

# parameters, and the commands that take names of properties
$acPlaces = @{}
foreach ($acCommand in Find-Node 'CommandAst') {
  $acName = "$($acCommand.GetCommandName())"
  $acBinding = [Management.Automation.Language.StaticParameterBinder]::BindCommand($acCommand)
  $acWrong = @(foreach ($acError in $acBinding.BindingExceptions.Values) { if ($acError.BindingException.ErrorId -eq 'NamedParameterNotFound') { $acError.CommandElement.ParameterName } })
  if ($acWrong) {
    $acCommon = [Management.Automation.Cmdlet]::CommonParameters + [Management.Automation.Cmdlet]::OptionalCommonParameters
    Show-Names @{ command = $acName; names = $acWrong; known = @((Get-Command $acName).Parameters.Keys | Where-Object { $_ -notin $acCommon }) }
  }
  if ($acName -notmatch '^(?:(?:select|sort|where|group|measure)(?:-object)?|\?|f[tl]|format-(?:table|list))$') { continue }
  $acBound = $acBinding.BoundParameters
  $acTakes = foreach ($acKey in 'Property', 'ExpandProperty') { if ($acBound.ContainsKey($acKey)) { $acBound[$acKey].Value } }
  foreach ($acValue in $acTakes) {
    $acParts = if ($acValue.GetType().Name -eq 'ArrayLiteralAst') { $acValue.Elements } else { $acValue }
    $acPlaces[$acCommand] = @{ Extent = $acValue.Extent; Names = @(foreach ($acPart in $acParts) { if ($acPart.GetType().Name -eq 'StringConstantExpressionAst') { $acPart.Value } }) }
  }
  # Select-Object -First 5 passes the objects on, but completion loses track of them: a filter of the same length doesn't
  if (!$acTakes -and $acName -like 'select*') {
    $acLength = $acCommand.Extent.EndOffset - $acCommand.Extent.StartOffset
    $acText = $acText.Remove($acCommand.Extent.StartOffset, $acLength).Insert($acCommand.Extent.StartOffset, '?{1}'.PadRight($acLength))
  }
}

# $object.Name
$acWrites = @(Find-Node 'AssignmentStatementAst' | ForEach-Object { "$($_.Left)" -replace '^.*\]' }) + @(Find-Node 'ForEachStatementAst' | ForEach-Object { "$($_.Variable)" })
foreach ($acMember in Find-Node 'MemberExpressionAst') {
  if ($acMember.Static -or $acMember.Member.GetType().Name -ne 'StringConstantExpressionAst') { continue }
  $acName = $acMember.Member.Value
  $acOwner = "$($acMember.Expression)"
  if ($acOwner -in '$_', '$PSItem') {
    # a calculated column, as in @{n='GB';e={$_.Size/1GB}}: completion only knows what the command itself takes.
    # Only the block that is the value itself: in a pipe inside it, $_ is another object
    $acBlock = Get-Around $acMember 'ScriptBlockExpressionAst'
    $acTable = if ($acBlock) { $acBlock.Parent.Parent.Parent }
    $acPlace = if ($acTable -is [Management.Automation.Language.HashtableAst]) { $acPlaces[(Get-Around $acTable 'CommandAst')] }
    if ($acPlace) { $acPlace.Names += $acName; continue }
  } elseif (@($acWrites -eq $acOwner).Count -gt 1) {
    continue # which value it has is only known when the script runs
  }
  $acLoop = $acMember
  do { $acLoop = Get-Around $acLoop 'ForEachStatementAst' } while ($acLoop -and "$($acLoop.Variable)" -ne $acOwner)
  if ($acLoop) {
    $acHead = $acText.Substring(0, $acLoop.Extent.StartOffset) + $acLoop.Condition.Extent.Text + ' | ForEach-Object { $_.'
    Show-Place $acName $acHead $acHead.Length
  } else {
    Show-Gap $acName $acMember.Member.Extent
  }
}
foreach ($acPlace in $acPlaces.Values) { if ($acPlace.Names) { Show-Gap $acPlace.Names $acPlace.Extent } }
`;

/**
 * Completion doesn't know every object. Its list is complete for a CIM class, which has more than the three
 * properties of every CIM object, and for services, processes, drives, files and entries of an event log,
 * each known here by a property that only they have. Every other list says nothing.
 */
const COMPLETE = ['CanPauseAndContinue', 'WorkingSet64', 'DisplayRoot', 'DirectoryName', 'EntryType'];
const isComplete = (known: readonly string[]): boolean => (known.includes('CimClass') ? known.length > 3 : COMPLETE.some((p) => known.includes(p)));
/** Every object has the first two, Get-Process -IncludeUserName adds the third, and files have PSPath and the like. A pattern names none. */
const ALWAYS = /^(?:Count|Length|UserName|PS\w+)$|[*?[]/i;
/** Properties and parameters that help no script. */
const NOISE = /^(?:Cim(?:Class|InstanceProperties|SystemProperties|Session)|PS\w+|__\w+|PassThrough\w+|Container|Site|AsJob|ThrottleLimit|ComputerName|Credential)$/;
const MAX_KNOWN = 40;

/** The words of a name, without a plural s: "free" and "space" for FreeSpace. */
const partsOf = (name: string): string[] => (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []).filter((w) => w.length > 2).map((w) => w.toLowerCase().replace(/s$/, ''));

/** The parameters that a script gives to commands that don't have them, and the properties it reads that its objects don't have. None when that can't be said. */
export async function missingNames(script: string, opts: Pick<RunOptions, 'shell' | 'signal'>): Promise<MissingNames[]> {
  if (!/[.|]|\s-[a-z]/i.test(script)) return []; // it has neither
  const out = await runOwnPowerShell(LOOK_IN, Buffer.from(script, 'utf8').toString('base64'), { ...opts, timeoutMs: LOOK_UP_TIMEOUT_MS });
  const found = new Map<string, MissingNames>();
  for (const line of (out ?? '').split(/\r?\n/).filter(Boolean)) {
    const { command, names, known } = JSON.parse(Buffer.from(line, 'base64').toString('utf8')) as MissingNames;
    if (!command && !isComplete(known)) continue;
    const has = new Set(known.map((k) => k.toLowerCase()));
    const missing = command ? names : names.filter((n) => !ALWAYS.test(n) && !has.has(n.toLowerCase()));
    if (missing.length === 0) continue;
    const key = [command, ...known].join();
    found.set(key, { command, names: [...new Set([...(found.get(key)?.names ?? []), ...missing])], known });
  }
  return [...found.values()].map(({ command, names, known }) => {
    const words = names.flatMap(partsOf);
    const likely = (name: string): number => words.filter((w) => name.toLowerCase().includes(w)).length;
    return { command, names, known: known.filter((k) => !NOISE.test(k)).sort((a, b) => likely(b) - likely(a)).slice(0, MAX_KNOWN) };
  });
}
