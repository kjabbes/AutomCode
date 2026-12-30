/**
 * The pieces of a script for sh, as far as the check follows it (ARCHITECTURE.md, section 12): a text in quotes, what is left out,
 * what ends a command, and a sign that can do more. In double quotes, $ and ` are such signs, and \ in front of $ ` " \ or a line
 * break. HEAD@{1} and v1^{commit} are words of Git. A comment is left out, and so is where messages go: 2>&1 and >/dev/null write
 * no file. Only a space, a tab and a line break stand between words: with \s, a comment could begin where sh sees none.
 * `counts` is what find may start: it shows sizes, names and numbers of lines.
 */
const PIECES =
  /'[^'\n]*'|"(?:[^"\\$`\n]|\\[^"\\$`\n])*"|(?<=[@^])\{\w*\}|\\(?<bracket>[()])|(?<counts>(?<=[ \t])-exec (?:ls|wc)(?: -\w+)* \{\} (?:\+|\\;)(?![^ \t\n;|&]))|(?<left>(?<![^ \t\n;|&])(?:#[^\n]*|[12]?>(?:&[12]|[ \t]*\/dev\/null)(?![^ \t\n;|&])))|(?<end>&&|\|\|?|[;\n])|(?<sign>"[^\\$`]*[\\$`]|[&<>(){}$`\\'"\r])|[^]/g;

/**
 * The pipes of a script for sh that has them one after another, each with its commands as they stand there: in all of its words, a
 * program gets what the check sees, apart from wildcards. At a sign that can do more, as in a variable or a loop, it gives up.
 */
export function pipesIn(script: string): { pipes: string[][]; sign?: string } {
  const pipes = [['']];
  for (const { 0: piece, groups = {} } of script.matchAll(PIECES)) {
    const pipe = pipes[pipes.length - 1];
    const at = pipe.length - 1;
    if (groups.sign || (groups.counts && !/^[ \t]*find /.test(pipe[at]))) return { pipes: [], sign: groups.sign?.slice(-1) ?? '{' };
    if (groups.end === '|') pipe.push('');
    else if (groups.end) pipes.push(['']);
    // find -ls prints such lines too, and \( is the same as '('
    else pipe[at] += groups.counts ? '-ls' : groups.bracket ? `'${groups.bracket}'` : groups.left ? ' ' : piece;
  }
  return { pipes: pipes.map((pipe) => pipe.filter((c) => /[^ \t]/.test(c))).filter((pipe) => pipe.length > 0) };
}
