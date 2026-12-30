import { runOwnPowerShell, type RunOptions } from '../exec/run';

/**
 * Models invent commands, such as Get-WinService, parameters, such as Get-Date -Days, and properties, such as
 * FreeSpace of Get-Volume. AutomCode finds that out before anything runs, and names what does exist, so the
 * model corrects the script in one step (ARCHITECTURE.md, section 12).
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
function Get-Around($acNode, $acTypes) {
  do { $acNode = $acNode.Parent } while ($acNode -and $acNode.GetType().Name -notin $acTypes)
  $acNode
}
# where the command starts that decides what comes to this place of a pipe: a filter and a sort pass their objects on
function Get-Start($acPipe, $acAt) {
  do { $acAt-- } while ($acAt -gt 0 -and $acText.Substring($acPipe[$acAt].Extent.StartOffset) -match '^(?:\?|where|sort)')
  $acPipe[[Math]::Max($acAt, 0)].Extent.StartOffset
}
# The script up to this node. Windows PowerShell takes $_ for what the first command of a pipe gives, so in every
# pipe around the node, the commands before the one that decides are left out
function Get-Head($acNode) {
  $acHead = $acText.Substring(0, $acNode.Extent.StartOffset)
  while ($acNode = Get-Around $acNode 'CommandAst') {
    $acPipe = $acNode.Parent.PipelineElements
    $acFrom = $acPipe[0].Extent.StartOffset
    $acHead = $acHead.Remove($acFrom, (Get-Start $acPipe $acPipe.IndexOf($acNode)) - $acFrom)
  }
  $acHead
}
function Show-Names($acFound) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress $acFound))) }
# what completion offers at the end of this text, and which of these names it doesn't
function Show-Place($acNames, $acHead) {
  $acKnown = try {
    foreach ($acMatch in [Management.Automation.CommandCompletion]::CompleteInput($acHead, $acHead.Length, $null).CompletionMatches) { if ($acMatch.ResultType -eq 'Property') { $acMatch.CompletionText } }
  } catch { }
  # what a module adds to its CIM objects, such as FriendlyName of Get-PnpDevice, and what Get-Service of PowerShell 7 adds: completion leaves most of it out
  $acAdded = @((Get-TypeData 'Microsoft.Management.Infrastructure.CimInstance#*').Members.Keys)
  if ($PSVersionTable.PSVersion.Major -gt 5 -and $acKnown -contains 'CanPauseAndContinue') { $acAdded += 'StartupType', 'BinaryPathName', 'Description', 'DelayedAutoStart' }
  if ($acKnown) { Show-Names @{ names = @($acNames | Where-Object { $_ -notin $acAdded }); known = @($acKnown); own = @($acKnown | Where-Object { $_ -notin $acAdded }).Count } }
}

# in a catch, a trap and a case of a switch, $_ isn't the object of the pipe, and Windows PowerShell doesn't know that. $? has no properties
foreach ($acVariable in Find-Node 'VariableExpressionAst') {
  if ("$acVariable" -notin '$_', '$PSItem') { continue }
  $acBlock = $acVariable
  do { $acBlock = Get-Around $acBlock 'ScriptBlockExpressionAst', 'CatchClauseAst', 'TrapStatementAst', 'SwitchStatementAst' } while ($acBlock.Condition.Extent.EndOffset -ge $acVariable.Extent.EndOffset)
  if ($acBlock -and $acBlock.GetType().Name -ne 'ScriptBlockExpressionAst') { $acText = $acText.Remove($acVariable.Extent.StartOffset + 1, 1).Insert($acVariable.Extent.StartOffset + 1, '?') }
}

# parameters, and the commands that take names of properties
$acPlaces = @{}
foreach ($acCommand in Find-Node 'CommandAst') {
  $acName = "$($acCommand.GetCommandName())"
  $acBinding = [Management.Automation.Language.StaticParameterBinder]::BindCommand($acCommand)
  $acWrong = @(foreach ($acError in $acBinding.BindingExceptions.Values) { if ($acError.BindingException.ErrorId -eq 'NamedParameterNotFound') { $acError.CommandElement.ParameterName } })
  if ($acWrong) {
    $acCommon = [Management.Automation.Cmdlet]::CommonParameters + [Management.Automation.Cmdlet]::OptionalCommonParameters
    $acReal = @((Get-Command $acName).ResolvedCommandName; $acName) -ne $null | Select-Object -First 1
    # what a command takes only for files or certificates, such as -File of Get-ChildItem, isn't seen when the path is no plain text
    $acHas = foreach ($acPath in '.', 'Cert:\') { (Get-Command $acReal -ArgumentList $acPath).Parameters.Values | ForEach-Object { $_.Name; $_.Aliases } }
    Show-Names @{ command = $acName; names = @($acWrong | Where-Object { !($acHas -like "$_*") }); known = @((Get-Command $acReal).Parameters.Keys | Where-Object { $_ -notin $acCommon }) }
  }
  if ($acName -notmatch '^(?:(?:select|sort|where|group|measure)(?:-object)?|\?|f[tl]|format-(?:table|list))$') { continue }
  $acBound = $acBinding.BoundParameters
  $acTakes = foreach ($acKey in 'Property', 'ExpandProperty') { if ($acBound.ContainsKey($acKey)) { $acBound[$acKey].Value } }
  foreach ($acValue in $acTakes) {
    $acParts = if ($acValue.GetType().Name -eq 'ArrayLiteralAst') { $acValue.Elements } else { $acValue }
    $acPlaces[$acCommand] = @{ Node = $acValue; Names = @(foreach ($acPart in $acParts) { if ($acPart.GetType().Name -eq 'StringConstantExpressionAst') { $acPart.Value } }) }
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
    $acPipe = $acLoop.Condition.PipelineElements
    $acStart = Get-Start $acPipe $acPipe.Count
    Show-Place $acName ((Get-Head $acLoop) + $acText.Substring($acStart, $acLoop.Condition.Extent.EndOffset - $acStart) + ' | ForEach-Object { $_.')
  } else {
    Show-Place $acName (Get-Head $acMember.Member)
  }
}
foreach ($acPlace in $acPlaces.Values) { if ($acPlace.Names) { Show-Place $acPlace.Names (Get-Head $acPlace.Node) } }
`;

/** What LOOK_IN writes for each place. */
interface Place extends MissingNames {
  /** how many of the known properties are the object's own, without what a module adds */
  own?: number;
}

/**
 * Completion doesn't know every object. Its list is complete for a CIM class with more properties of its own than
 * the three of every CIM object, and for services, processes, drives, files and entries of an event log, each
 * known here by a property that only they have. Every other list says nothing, and neither does one of a CIM
 * object and an array (SyncRoot): so it looks when completion doesn't know the class.
 */
const COMPLETE = ['CanPauseAndContinue', 'WorkingSet64', 'DisplayRoot', 'DirectoryName', 'EntryType'];
/** Something else than files: a path such as HKLM:\ or Cert:\, or the streams of a file. When the path comes from a variable, completion takes these for files. */
const NO_FILES = /\b[a-z]\w+:[\\:]|\s-Stream\b/i;
const isComplete = ({ known, own = 0 }: Place, script: string): boolean =>
  known.includes('CimClass') ? own > 3 && !known.includes('SyncRoot') : COMPLETE.some((p) => known.includes(p)) && !(known.includes('DirectoryName') && NO_FILES.test(script));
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
    const place = JSON.parse(Buffer.from(line, 'base64').toString('utf8')) as Place;
    const { command, names, known } = place;
    if (!command && !isComplete(place, script)) continue;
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
