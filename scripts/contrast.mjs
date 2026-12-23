// Checks the colour pairs in webview/styles/tokens.css against the WCAG 2 contrast targets
// in ARCHITECTURE.md, section 19.1. Part of `npm test`.
import { readFileSync } from 'node:fs';

const css = readFileSync('webview/styles/tokens.css', 'utf8');

function block(selector) {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Selector not found: ${selector}`);
  const end = css.indexOf('}', start);
  const tokens = {};
  for (const m of css.slice(start, end).matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) tokens[m[1]] = m[2];
  return tokens;
}

const channel = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_SURFACES = ['bg', 'surface-1', 'surface-2'];
const CHECKS = [
  ['text', [...TEXT_SURFACES, 'surface-hover'], 7, 'body text'],
  ['text-muted', TEXT_SURFACES, 4.5, 'muted text'],
  ['text-faint', TEXT_SURFACES, 3, 'meta text'],
  ['accent-text', TEXT_SURFACES, 4.5, 'links'],
  ['accent', TEXT_SURFACES, 3, 'accent icons and lines'],
  ['on-accent', ['accent', 'accent-hover'], 4.5, 'text on accent buttons'],
  ['success', ['bg', 'surface-1'], 4.5, 'status text'],
  ['danger', ['bg', 'surface-1'], 4.5, 'status text'],
  ['warn', ['bg', 'surface-1'], 4.5, 'status text'],
  ['seg-active-text', ['seg-active'], 7, 'active mode'],
  ...['keyword', 'string', 'number', 'comment', 'function', 'type', 'attr', 'meta'].map((s) => [`syn-${s}`, ['surface-1'], 4.5, 'code']),
];

const themes = {
  light: block('body[data-look="claude"]'),
  dark: block('body.vscode-dark[data-look="claude"]'),
};

let failures = 0;
let checked = 0;
for (const [theme, t] of Object.entries(themes)) {
  for (const [fg, backgrounds, min, what] of CHECKS) {
    for (const bg of backgrounds) {
      if (!t[fg] || !t[bg]) {
        console.error(`${theme}: missing token --${t[fg] ? bg : fg}`);
        failures++;
        continue;
      }
      const r = ratio(t[fg], t[bg]);
      checked++;
      if (r < min) {
        console.error(`${theme}: --${fg} on --${bg} is ${r.toFixed(2)}:1, needs ${min}:1 (${what})`);
        failures++;
      }
    }
  }
}

if (failures > 0) process.exit(1);
console.log(`contrast: ${checked} colour pairs meet their targets in light and dark.`);
