import { systemVariable } from '../exec/run';
import type { ScriptNode } from './parse';

/**
 * What an expression in a script for PowerShell can stand for, as far as the script itself tells (ARCHITECTURE.md, section 12):
 * a text, or an object that a command found on this PC, by the name of that command. One of its properties stands behind a dot,
 * as in `get-childitem.fullname`. Whether a value is harmless isn't said here, but in rate.ts.
 */
export interface Known {
  text?: string;
  from?: string;
}

/** A value on a command line, with the parameter in front of it. */
export interface Value {
  parameter?: string;
  node: ScriptNode;
}

/** So many parts of a script are looked at for all its values, and so many within one another. No real script needs that, and no other one holds up VS Code. */
const MAX_STEPS = 10_000;
const MAX_DEPTH = 200;

/** Variables PowerShell sets by itself, so an assignment in the script doesn't tell their value. */
export const AUTOMATIC_VARIABLES: ReadonlySet<string> = new Set([
  '_', 'args', 'error', 'false', 'foreach', 'home', 'host', 'input', 'lastexitcode', 'matches', 'myinvocation', 'null', 'pid', 'profile', 'psboundparameters',
  'pscmdlet', 'pscommandpath', 'pshome', 'psitem', 'psscriptroot', 'psversiontable', 'pwd', 'stacktrace', 'switch', 'this', 'true',
]);

/** The two aliases of modules that models use. PowerShell loads those modules only when a script runs. */
const MODULE_ALIASES = new Map([['gcim', 'Get-CimInstance'], ['gip', 'Get-NetIPConfiguration']]);

/** Names compare without case. Both ways, because some letters share only their capital: µ and μ. */
export const fold = (s: string): string => s.toUpperCase().toLowerCase();

/** The name of a command, and not its alias. */
export const realName = (n: ScriptNode): string => MODULE_ALIASES.get((n.props.Name ?? '').toLowerCase()) ?? n.props.Real ?? '';
export const commandName = (n: ScriptNode): string => realName(n).toLowerCase();

/** The name alone: $variable:x is $x, and $script:x can be it. */
export const variableName = (n: ScriptNode): string => fold(n.props.Variable ?? '').replace(/^(?:variable:)?(?:(?:script|global|local|private):)?/, '');

/** The value of $env:USERPROFILE and of the others that the system sets. Any other one can hold a key. */
export function systemValue(n: ScriptNode): string | undefined {
  const [, name] = /^env:([\w()]+)$/i.exec(n.props.Variable ?? '') ?? [];
  return name && systemVariable(name);
}

/** A script as PowerShell's parser sees it. */
export class Script {
  /** what the script assigns to each variable: the value of a plain `=`, or undefined for every other way */
  private readonly writes = new Map<string, (ScriptNode | undefined)[]>();
  private steps = 0;
  private depth = 0;

  constructor(
    private readonly text: string,
    private readonly nodes: readonly ScriptNode[],
  ) {
    for (const n of nodes) this.collectWrites(n);
  }

  // ---------- its nodes ----------

  one(n: ScriptNode, property: string): ScriptNode | undefined {
    return this.nodes[n.refs[property]?.[0] ?? -1];
  }

  all(n: ScriptNode, property: string): ScriptNode[] {
    return (n.refs[property] ?? []).map((i) => this.nodes[i]);
  }

  /** A node as it is written in the script. */
  written(n: ScriptNode): string {
    return this.text.slice(n.start, n.end);
  }

  /** The left side of an assignment, without a type in front of it. */
  assigned(n: ScriptNode): ScriptNode | undefined {
    const left = this.one(n, 'Left');
    return left?.type === 'ConvertExpressionAst' ? this.one(left, 'Child') : left;
  }

  /** What stands in front of a command in its pipe. */
  before(command: ScriptNode): ScriptNode | undefined {
    const elements = this.all(this.nodes[command.parent], 'PipelineElements');
    return elements[elements.indexOf(command) - 1];
  }

  /** The values on a command line, each with its parameter, and all parameters. */
  wordsOf(command: ScriptNode): { values: Value[]; parameters: string[] } {
    const values: Value[] = [];
    const parameters: string[] = [];
    let parameter: string | undefined;
    for (const e of this.all(command, 'CommandElements').slice(1)) {
      if (e.type !== 'CommandParameterAst') {
        values.push({ parameter, node: e });
        parameter = undefined;
        continue;
      }
      parameters.push(e.props.ParameterName);
      parameter = fold(e.props.ParameterName);
      const attached = this.one(e, 'Argument');
      if (!attached) continue;
      values.push({ parameter, node: attached });
      parameter = undefined;
    }
    return { values, parameters };
  }

  // ---------- what they stand for ----------

  /** All that an expression can stand for, each part of a list by itself; undefined when only running the script would tell. */
  known(n: ScriptNode | undefined): Known[] | undefined {
    if (!n || this.depth === MAX_DEPTH || ++this.steps > MAX_STEPS) return undefined;
    this.depth++;
    const values = this.look(n);
    this.depth--;
    return values;
  }

  /** The texts an expression can stand for; undefined when it can be something else too. */
  constants(n: ScriptNode | undefined): string[] | undefined {
    const texts = this.known(n)?.map((k) => k.text);
    return texts?.every((t) => t !== undefined) ? texts : undefined;
  }

  /** Looks through parentheses, and through a variable that the script sets exactly once. */
  resolve(n: ScriptNode | undefined, depth = 0): ScriptNode | undefined {
    if (!n || depth > 10) return undefined;
    switch (n.type) {
      case 'ParenExpressionAst':
        return this.resolve(this.one(n, 'Pipeline'), depth + 1);
      case 'PipelineAst': {
        const parts = this.all(n, 'PipelineElements');
        return parts.length === 1 ? this.resolve(parts[0], depth + 1) : undefined;
      }
      case 'CommandExpressionAst':
        return this.resolve(this.one(n, 'Expression'), depth + 1);
      case 'VariableExpressionAst': {
        const name = variableName(n);
        const writes = this.writes.get(name) ?? [];
        if (n.props.Drive || n.props.Splatted === 'True' || AUTOMATIC_VARIABLES.has(name) || writes.length !== 1) return undefined;
        return this.resolve(writes[0], depth + 1);
      }
      default:
        return n;
    }
  }

  /** A variable with a table that the script makes itself: every plain = gives it one. */
  isOwnTable(n: ScriptNode | undefined): boolean {
    const made = n?.type === 'VariableExpressionAst' ? this.writes.get(variableName(n)) : undefined;
    return made?.[0] !== undefined && made.every((value) => !value || this.resolve(value)?.type === 'HashtableAst');
  }

  private collectWrites(n: ScriptNode): void {
    let target: ScriptNode | undefined;
    let value: ScriptNode | undefined;
    if (n.type === 'AssignmentStatementAst') {
      const left = this.one(n, 'Left');
      target = this.assigned(n);
      // a type in front converts the value, so it stands for it: [string] joins an array to one text
      if (n.props.Operator === 'Equals') value = target === left ? this.one(n, 'Right') : left;
    } else if (n.type === 'ForEachStatementAst') {
      target = this.one(n, 'Variable');
      value = this.one(n, 'Condition');
    } else if (n.type === 'UnaryExpressionAst' && /PlusPlus|MinusMinus/.test(n.props.TokenKind)) {
      target = this.one(n, 'Child');
    }
    // $table[…] = … leaves the table as another one than the script wrote
    if (target?.type === 'IndexExpressionAst') [target, value] = [this.one(target, 'Target'), undefined];
    if (target?.type !== 'VariableExpressionAst') return;
    const name = variableName(target);
    this.writes.set(name, [...(this.writes.get(name) ?? []), value]);
  }

  private look(n: ScriptNode): Known[] | undefined {
    switch (n.type) {
      case 'StringConstantExpressionAst':
      case 'ConstantExpressionAst':
        return [{ text: n.props.Value ?? '' }];
      case 'ExpandableStringExpressionAst':
        return this.textWithFolders(n);
      case 'VariableExpressionAst':
        return this.valueOf(n);
      case 'ParenExpressionAst':
        return this.known(this.one(n, 'Pipeline'));
      case 'CommandExpressionAst':
        return this.known(this.one(n, 'Expression'));
      case 'PipelineAst':
        return this.known(this.all(n, 'PipelineElements').at(-1));
      case 'CommandAst': {
        // with -Name it gives texts, and the name of a registry key can be a network path
        if (commandName(n) === 'get-childitem' && this.wordsOf(n).parameters.some((p) => /^n/i.test(p))) return undefined;
        // Where-Object and Sort-Object hand on what the pipe gives them
        const before = /^(?:where|sort)-object$/.test(commandName(n)) && !this.takesInput(n) ? this.before(n) : undefined;
        return before ? this.known(before) : [{ from: commandName(n) }];
      }
      case 'ArrayExpressionAst':
        return this.together(this.all(this.nodes[n.refs.SubExpression[0]], 'Statements'));
      case 'ArrayLiteralAst': {
        // of a list within a list, PowerShell joins the parts to one text
        const parts = this.all(n, 'Elements').map((e) => this.known(e));
        return parts.every((p) => p?.length === 1) ? parts.flatMap((p) => p ?? []) : undefined;
      }
      case 'MemberExpressionAst': {
        const member = this.one(n, 'Member');
        if (n.props.Static === 'True' || member?.type !== 'StringConstantExpressionAst') return undefined;
        const objects = this.known(this.one(n, 'Expression'));
        return objects?.every((k) => k.from) ? objects.map((k) => ({ from: `${k.from}.${fold(member.props.Value)}` })) : undefined;
      }
      default:
        return undefined;
    }
  }

  private together(nodes: readonly (ScriptNode | undefined)[]): Known[] | undefined {
    const parts = nodes.map((n) => this.known(n));
    return parts.every((p) => p !== undefined) ? parts.flat() : undefined;
  }

  /** Every value that the script gives a variable. Before that it is empty, and no path. */
  private valueOf(n: ScriptNode): Known[] | undefined {
    const name = variableName(n);
    const system = systemValue(n);
    if (system) return [{ text: system }];
    if (/^(?:false|null|true)$/.test(name)) return [{ text: name === 'null' ? '' : name }];
    if (name === '_') return this.fromPipe(n);
    const writes = this.writes.get(name);
    return !writes || n.props.Splatted === 'True' || AUTOMATIC_VARIABLES.has(name) ? undefined : this.together(writes);
  }

  /** A text with nothing but folders of the system in it, such as "$env:USERPROFILE\Downloads". Any other variable could be empty: "$x\\server\share" would be a network path. */
  private textWithFolders(n: ScriptNode): Known[] | undefined {
    const [start, end] = n.props.StringConstantType === 'BareWord' ? [n.start, n.end] : [n.start + 1, n.end - 1];
    // a ` or a doubled quote stands for something else, and then the value differs from the script
    if (this.text.slice(start, end) !== n.props.Value) return undefined;
    let text = '';
    let at = start;
    for (const part of this.all(n, 'NestedExpressions')) {
      const value = systemValue(part);
      if (value === undefined) return undefined;
      text += this.text.slice(at, part.start) + value;
      at = part.end;
    }
    return [{ text: text + this.text.slice(at, end) }];
  }

  /** With -InputObject, a command doesn't look at the pipe. */
  private takesInput(command: ScriptNode): boolean {
    return this.wordsOf(command).parameters.some((p) => /^inp/i.test(p));
  }

  /** What $_ stands for in the block of ForEach-Object or Where-Object: what the pipe gives them. */
  private fromPipe(n: ScriptNode): Known[] | undefined {
    let i = n.parent;
    while (i >= 0 && this.nodes[i].type !== 'ScriptBlockExpressionAst') {
      // there it is the value in question, or the error
      if (/^(?:SwitchStatement|CatchClause)Ast$/.test(this.nodes[i].type)) return undefined;
      i = this.nodes[i].parent;
    }
    const command = this.nodes[this.nodes[i]?.parent];
    if (!command || !/^(?:foreach|where)-object$/.test(commandName(command)) || this.takesInput(command) || this.writes.has('_') || this.writes.has('psitem')) return undefined;
    // the first of two blocks runs before the pipe
    if (this.wordsOf(command).values.filter((v) => v.node.type === 'ScriptBlockExpressionAst').length > 1) return undefined;
    return this.known(this.before(command));
  }
}
