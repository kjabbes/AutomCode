/**
 * Thin line icons, drawn as inline SVG (24×24 view box, 1.5 px stroke, round caps).
 * Built with createElementNS, so no markup strings and nothing loaded from outside.
 */

const circle = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

const PATHS = {
  arrowUp: ['M12 19V5.5', 'M6.5 11 12 5.5l5.5 5.5'],
  // the Auto toggle: an A in a circle
  auto: [circle(12, 12, 9), 'M8.5 16.5 12 7.5l3.5 9', 'M9.8 13.2h4.4'],
  plus: ['M12 5v14', 'M5 12h14'],
  history: [circle(12, 12, 9), 'M12 7v5l3.5 2'],
  chevronDown: ['m7.5 10 4.5 4.5 4.5-4.5'],
  globe: [circle(12, 12, 9), 'M3 12h18', 'M12 3c2.4 2.6 3.7 5.6 3.7 9s-1.3 6.4-3.7 9', 'M12 3c-2.4 2.6-3.7 5.6-3.7 9s1.3 6.4 3.7 9'],
  book: ['M6.5 4H19v13H6.5A1.5 1.5 0 0 0 5 18.5v-13A1.5 1.5 0 0 1 6.5 4z', 'M5 18.5A1.5 1.5 0 0 0 6.5 20H19v-3'],
  help: [circle(12, 12, 9), 'M9.6 9.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.4 2.2-2.4 3.8', 'M12 17.3h.01'],
  list: ['M9.5 6.5h10.5', 'M9.5 12h10.5', 'M9.5 17.5h10.5', 'M4.5 6.5h.01', 'M4.5 12h.01', 'M4.5 17.5h.01'],
  code: ['m8.5 7.5-5 4.5 5 4.5', 'm15.5 7.5 5 4.5-5 4.5', 'm13.5 5-3 14'],
  alert: ['M10.3 4.9 2.9 17.9a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.9a2 2 0 0 0-3.4 0z', 'M12 10v3.5', 'M12 17h.01'],
  refresh: ['M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9', 'M19.5 4.5V9H15'],
  settings: ['M4 7h9', 'M17 7h3', circle(15, 7, 2), 'M4 17h3', 'M11 17h9', circle(9, 17, 2)],
  model: ['M12 3.5 19.5 7.8v8.4L12 20.5l-7.5-4.3V7.8z', 'M4.5 7.8 12 12l7.5-4.2', 'M12 12v8.5'],
  file: ['M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z', 'M14 3.5V8h4.5'],
  folder: ['M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z'],
  search: [circle(11, 11, 6), 'm15.5 15.5 4.5 4.5'],
  terminal: ['M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z', 'm7.5 10 2.5 2-2.5 2', 'M12.5 14.5h4'],
  computer: ['M4.5 5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M12 16v3.5', 'M8.5 19.5h7'],
  edit: ['M4 20l1.2-4.6L15.6 5a1.8 1.8 0 0 1 2.6 0l.8.8a1.8 1.8 0 0 1 0 2.6L8.6 18.8z', 'M13.8 6.8l3.4 3.4'],
  trash: ['M4.5 7h15', 'M9.5 7V5.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7', 'M6.5 7l.8 11.6a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  close: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
  undo: ['M9 14.5 4.5 10 9 5.5', 'M4.5 10h10a5 5 0 0 1 0 10H11'],
  chevronRight: ['m10 7.5 4.5 4.5-4.5 4.5'],
  diff: ['M4.5 5.5h6v13h-6z', 'M13.5 5.5h6v13h-6z', 'M6.5 10h2', 'M15.5 10h2', 'M16.5 9v2'],
  lock: ['M7.5 10.5V8a4.5 4.5 0 0 1 9 0v2.5', 'M5.5 10.5h13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z'],
  key: [circle(8, 16, 3.5), 'M10.5 13.5 19.5 4.5', 'm16.5 7.5 2.5 2.5', 'm14 10 1.8 1.8'],
  clip: ['m17.5 8-7.6 7.6a1.9 1.9 0 0 0 2.7 2.7l7-7a4 4 0 0 0-5.7-5.7l-7 7a6.1 6.1 0 0 0 8.7 8.7l4.9-5'],
  picture: ['M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', circle(8.8, 9.8, 1.6), 'm4.5 17.5 4.7-4.3 3 2.6 3.6-4 4 4.2'],
  pin: ['M9 4.5h6', 'M10 4.5v5.5l-3 3.5h10l-3-3.5V4.5', 'M12 13.5v6'],
  info: [circle(12, 12, 9), 'M12 11v5.5', 'M12 7.8h.01'],
  send: ['M5 12h13', 'm13 6.5 5.5 5.5-5.5 5.5'],
  transcript: ['M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z', 'M14 3.5V8h4.5', 'M8.5 12.5h7', 'M8.5 16h5'],
  handoff: ['M12 14.5V4', 'M8 7.5 12 3.5l4 4', 'M5.5 12.5V18a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-5.5'],
  compact: ['M5 8h14', 'M5 12h14', 'M5 16h9'],
  library: ['M4.5 4.5H8v15H4.5z', 'M8 4.5h3.5v15H8z', 'm14 5.4 3.2-.9 3.8 14.1-3.2.9z'],
  bookmark: ['M8 4h8a1.5 1.5 0 0 1 1.5 1.5V20L12 16l-5.5 4V5.5A1.5 1.5 0 0 1 8 4z'],
} as const;

const FILLED = {
  stop: 'M8.5 7h7a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z',
} as const;

export type IconName = keyof typeof PATHS | keyof typeof FILLED;

const SVG_NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName, className = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `svg-icon ${className}`.trim());
  if (name in FILLED) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', FILLED[name as keyof typeof FILLED]);
    path.setAttribute('fill', 'currentColor');
    svg.append(path);
    return svg;
  }
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of PATHS[name as keyof typeof PATHS]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
