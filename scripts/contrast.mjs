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
  for (const m of css.slice(start, end).matchAll(/--([\w-]+):\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)\s*;/g)) {
    tokens[m[1]] = { rgb: [m[2], m[3], m[4]].map(Number), alpha: Number(m[5]) };
  }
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

/** A token, or "tint@base": a translucent tint drawn over a solid surface. */
function solid(t, name) {
  const [tint, base] = name.split('@');
  if (!base) return typeof t[name] === 'string' ? t[name] : undefined;
  const top = t[tint];
  const under = t[base];
  if (!top || typeof top === 'string' || typeof under !== 'string') return undefined;
  const rgb = [1, 3, 5].map((i) => parseInt(under.slice(i, i + 2), 16));
  const mixed = rgb.map((c, i) => Math.round(top.rgb[i] * top.alpha + c * (1 - top.alpha)));
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

const TEXT_SURFACES = ['bg', 'surface-1', 'surface-2'];
// every surface text can sit on, hover included; the status colours were only checked on two
const TEXT_AND_HOVER = [...TEXT_SURFACES, 'surface-hover'];
const CHECKS = [
  ['text', TEXT_AND_HOVER, 7, 'body text'],
  ['text-muted', TEXT_AND_HOVER, 4.5, 'muted text'],
  // 3:1 is the design target for meta text. It is below the 4.5:1 that WCAG asks for small text,
  // so the open accessibility item in ARCHITECTURE.md (section 19.1) stays open until it is decided
  ['text-faint', TEXT_SURFACES, 3, 'meta text'],
  ['accent-text', TEXT_AND_HOVER, 4.5, 'links'],
  ['accent', TEXT_SURFACES, 3, 'accent icons and lines'],
  ['on-accent', ['accent', 'accent-hover'], 4.5, 'text on accent buttons'],
  ['success', TEXT_AND_HOVER, 4.5, 'status text'],
  ['danger', TEXT_AND_HOVER, 4.5, 'status text'],
  ['warn', TEXT_AND_HOVER, 4.5, 'status text'],
  ['seg-active-text', ['seg-active'], 7, 'active mode'],
  ...['keyword', 'string', 'number', 'comment', 'function', 'type', 'attr', 'meta'].map((s) => [`syn-${s}`, ['surface-1'], 4.5, 'code']),
  ['text', ['diff-add-bg@bg', 'diff-del-bg@bg'], 7, 'changed lines in the diff preview'],
  ['success', ['diff-add-bg@bg'], 4.5, 'the + of added lines'],
  ['danger', ['diff-del-bg@bg'], 4.5, 'the − of removed lines'],
  ['accent-text', ['accent-soft@surface-1', 'accent-soft@surface-2'], 4.5, 'Auto toggle and tags'],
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
      const fgColor = solid(t, fg);
      const bgColor = solid(t, bg);
      if (!fgColor || !bgColor) {
        console.error(`${theme}: missing token --${fgColor ? bg : fg}`);
        failures++;
        continue;
      }
      const r = ratio(fgColor, bgColor);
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
