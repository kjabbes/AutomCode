// Finds network and process code in source files. It reads tokens, not lines, so comments, strings,
// template expressions, regular expressions and every line-terminator form are handled the way
// JavaScript handles them. Used by scripts/check-network.mjs and test/network-scan.test.ts.
//
// A static check can't catch every way to reach the network, such as a name built by joining strings
// at run time. It catches the forms that are written in source: the modules, the globals and the
// loaders listed below. The real guarantee is structural: src/net/guard.ts is the only place that
// connects, and src/exec/run.ts the only place that starts a process.

/** Modules that open a connection (the leading "node:" is optional). */
export const NETWORK_MODULES = new Set(['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'undici', 'inspector']);
/** Modules that start a process. */
export const PROCESS_MODULES = new Set(['child_process', 'cluster']);
/** Globals that connect: fetch, WebSocket and friends, reached by name, through globalThis or as a string. */
export const NETWORK_GLOBALS = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'sendBeacon']);
/** Ways to load a module without an import or a literal require. */
export const LOADERS = new Set(['createRequire', 'getBuiltinModule', 'binding', 'dlopen']);

const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const isTerminator = (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';

/**
 * Splits source text into tokens: { t: 'id' | 'str' | 'p' | 'num' | 'regex', v, line }.
 * Comments are dropped; a string or template gives a 'str' token with its text; a regular expression
 * gives 'regex' (its text is not needed); any other character gives a 'p' token.
 */
export function tokenize(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let last = null;
  // one entry per open `${`: the brace depth inside that expression
  const expressions = [];

  const add = (t, v) => {
    last = { t, v, line };
    tokens.push(last);
  };

  // reads template text from i up to a closing backtick, or up to `${` which opens an expression
  const readTemplate = () => {
    let text = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        text += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '`') {
        i++;
        add('str', text);
        return;
      }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        expressions.push(0);
        add('str', text);
        return;
      }
      if (isTerminator(c) && !(c === '\n' && src[i - 1] === '\r')) line++;
      text += c;
      i++;
    }
    add('str', text);
  };

  while (i < n) {
    const c = src[i];
    if (isTerminator(c)) {
      if (!(c === '\n' && src[i - 1] === '\r')) line++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\f' || c === '\v' || c === '\u00a0' || c === '\ufeff') {
      i++;
      continue;
    }
    // inside a `${ }`, braces are counted; the brace that closes the expression returns to the template text
    if (expressions.length > 0) {
      if (c === '{') {
        expressions[expressions.length - 1]++;
      } else if (c === '}') {
        if (expressions[expressions.length - 1] === 0) {
          expressions.pop();
          i++;
          readTemplate();
          continue;
        }
        expressions[expressions.length - 1]--;
      }
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && !isTerminator(src[i])) i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) if (isTerminator(src[k]) && !(src[k] === '\n' && src[k - 1] === '\r')) line++;
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let text = '';
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') {
          text += src[i + 1] ?? '';
          i += 2;
          continue;
        }
        text += src[i];
        i++;
      }
      i++;
      add('str', text);
      continue;
    }
    if (c === '`') {
      i++;
      readTemplate();
      continue;
    }
    if (c === '/') {
      // a regular expression where an operand may start: after an operator, a keyword or at the start
      const regexAllowed =
        last === null || (last.t === 'p' && !')]}'.includes(last.v)) || (last.t === 'id' && REGEX_AFTER_KEYWORD.has(last.v));
      if (regexAllowed) {
        i++;
        let inClass = false;
        while (i < n && !isTerminator(src[i])) {
          const d = src[i];
          if (d === '\\') {
            i += 2;
            continue;
          }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          i++;
        }
        i++;
        while (i < n && /[A-Za-z]/.test(src[i])) i++;
        add('regex', '');
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j])) j++;
      add('id', src.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j])) j++;
      add('num', '');
      i = j;
      continue;
    }
    add('p', c);
    i++;
  }
  return tokens;
}

/**
 * The problems in one file. `allow` says what the file may do: { network: true } for the network
 * guard, { processes: true } for the one place that starts processes.
 * Returns [{ line, what }].
 */
export function findProblems(src, allow = {}) {
  const tokens = tokenize(src);
  const problems = [];
  const report = (line, what) => problems.push({ line, what });
  const moduleName = (v) => v.replace(/^node:/, '');

  tokens.forEach((tok, k) => {
    if (tok.t === 'str') {
      const prev = tokens[k - 1];
      const prev2 = tokens[k - 2];
      // a module name is the string after `from`, `import`, or `require(` / `import(`: 'http' as an error code is not one
      const specifier =
        (prev?.t === 'id' && (prev.v === 'from' || prev.v === 'import')) ||
        (prev?.t === 'p' && prev.v === '(' && prev2?.t === 'id' && (prev2.v === 'require' || prev2.v === 'import'));
      const name = moduleName(tok.v);
      if (specifier && NETWORK_MODULES.has(name) && !allow.network) report(tok.line, `loads the network module "${name}"`);
      if (specifier && PROCESS_MODULES.has(name) && !allow.processes) report(tok.line, `loads "${name}", which starts processes`);
      // globalThis['fetch'] and the like: a global or loader named in brackets
      const indexed = prev?.t === 'p' && prev.v === '[';
      if (indexed && NETWORK_GLOBALS.has(tok.v) && !allow.network) report(tok.line, `reaches "${tok.v}" through a string`);
      if (indexed && LOADERS.has(tok.v)) report(tok.line, `reaches "${tok.v}" through a string`);
    }
    if (tok.t !== 'id') return;
    if (NETWORK_GLOBALS.has(tok.v) && !allow.network) report(tok.line, `uses ${tok.v}`);
    if (LOADERS.has(tok.v)) report(tok.line, `uses ${tok.v}, which loads modules around the checks`);
    if ((tok.v === 'require' || tok.v === 'import') && tokens[k + 1]?.t === 'p' && tokens[k + 1].v === '(') {
      // require(name) or import(name) must name the module in the source, so the check can see it
      if (tokens[k + 2]?.t !== 'str') report(tok.line, `${tok.v}() with a name computed at run time`);
    }
  });
  return problems;
}
