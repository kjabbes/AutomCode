#!/usr/bin/env node
// Tries AutomCode with a real model: drives ChatSession without VS Code, in a temporary project, with
// the settings of a fresh install. A real model answers differently each time, so this isn't part of
// `npm test`.
//
//   npm run smoke -- [--url http://127.0.0.1:1234] [--model google/gemma-4-e4b] [--runs 3]
//                    [--cases ask,build,folders,brain,topic,named,broken,moved,picture,again,log,invoice,manual,page,scan,table,clause,next,quiet,diag,auto,skill,all,disk,remote,remember,learn,relearn,which,nothing]
//                    [--show]
//
//   --runs   how often each case runs
//   --cases  only these cases
//   --show   prints each tool call with its result, and the whole answer
//
// For a server that needs a key, put AUTOMCODE_URL, AUTOMCODE_KEY and AUTOMCODE_MODEL into an .env file outside the
// project, and run node --env-file=<file> scripts/smoke-llm.mjs with the same options. The questions about this PC
// send that server what the checks print, such as services and events.
//
// An answer counts only when it holds a fact the model can't know without the tools: a port from a
// file, a time from a page of a second brain, a number in a picture, one line of a long log, an amount in
// a PDF, a scan, a Word document or an Excel workbook, a stopped service of this PC, the state of its
// Print Spooler, the free space of its disk, a failed service of another computer, which test/fake/ssh.mjs
// plays. /remember has no answer: there the right note in AUTOMCODE.md has to be replaced, and only that
// one. /learn has to put what the chat found out into one page of the right brain, with one line in its
// index, and a second /learn adds to that page. For a second brain that can't be used, it has to name the
// brain and the way to repair it. A bug has to bring the next step that fixes it, and a plain fact none.
// Whether an answer gives the right reason, or a page is a good one, is for a person to judge: the
// transcripts of all runs stay in out/smoke/<time>/. They hold output of this PC.
//
// Cards get fixed answers: Run only for a script that the check rates as reading only, Apply and Replace
// only for a file inside the temporary folder, yes to a made-up picture for a server outside the network,
// and no to everything else. The other computer only prints
// prepared answers, so no script for it runs anywhere. Nothing is installed or downloaded.
import { build } from 'esbuild';
import { randomInt } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { print } from './lib/dot-print.mjs';
import { png } from './lib/png.mjs';

/** Ends the script with a message. Not process.exit: on Windows, Node can crash when a connection is still closing. */
function stopWith(message) {
  throw new Error(message);
}
process.on('uncaughtException', (e) => {
  console.error(e.message);
  process.exitCode = 1;
});

const REPO = fileURLToPath(new URL('..', import.meta.url));
const RUN_LIMIT_MS = 5 * 60_000;

const PROJECT = {
  'README.md': '# Shop\nA small web shop.\n',
  'src/server.ts': "import { createServer } from 'node:http';\nimport { greet } from './greet';\n\nconst PORT = 48213;\n\ncreateServer((_req, res) => res.end(greet('visitor'))).listen(PORT);\n",
  'src/greet.ts': "/** The first line a visitor sees. */\nexport function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n",
};
const GREETING_AFTER = PROJECT['src/greet.ts'].replace('Hello', 'Good morning');
const SUM = '/** Adds up all numbers. */\nexport function sum(numbers: number[]): number {\n  let total = 0;\n  for (let i = 1; i < numbers.length; i++) total += numbers[i];\n  return total;\n}\n';
const NOTES = '# Project notes\n\n- Use npm for everything\n- The server listens on port 48213\n- Dates are stored in UTC\n';

/** Two second brains, made up. The first question about them uses the words of its page, the second one doesn't. */
const BRAINS = {
  'homelab/BRAIN.md': '---\nname: homelab\ndescription: My servers and network at home\n---\n',
  'homelab/wiki/index.md': '# Index\n\n## Backup\n\n- [[Backup plan]]: what is saved, and when\n\n## Power failures\n\n- [[UPS]]: what it feeds, and for how long\n',
  'homelab/wiki/Backup plan.md': '# Backup plan\n\nThe NAS saves its folders every night at 02:40 to the disk in the cellar. Weekly copies are deleted after 9 weeks.\n',
  'homelab/wiki/UPS.md': '# UPS\n\nIt feeds the NAS and the router for 23 minutes. Then the NAS shuts down by itself.\n',
  'garden/BRAIN.md': '---\nname: garden\ndescription: What grows in my garden, and how I look after it\n---\n',
  'garden/wiki/index.md': '# Index\n\n## Vegetables\n\n- [[Tomatoes]]: when they are sown and planted\n',
  'garden/wiki/Tomatoes.md': '# Tomatoes\n\nSown on 12 March on the window sill, planted out on 20 May.\n',
};

/** Such brains as AutomCode makes them: with these two rules and this line, /learn writes into the wiki. */
const RULES = '\n- A page starts with `# ` and its title, and then says in one sentence what it is about.\n- A new page gets its line in `wiki/index.md`: `- [[Name of the page]]: what it holds`.\n';
const learning = (...names) =>
  Object.fromEntries(Object.entries(BRAINS).flatMap(([file, text]) => (names.includes(file.split('/')[0]) ? [[file, file.endsWith('/BRAIN.md') ? text.replace(/---\n$/, `learn: wiki\n---\n${RULES}`) : text]] : [])));

/** A second folder of skills, made up. */
const SKILLS = Object.fromEntries(['release-notes', 'table-style'].map((name) => [`${name}/SKILL.md`, `---\nname: ${name}\ndescription: Helps with ${name.replace('-', ' ')}.\n---\nKeep it short.\n`]));

/** A number that the model can't know, for the attached files. */
const NUMBER = String(randomInt(10_000, 100_000));

/** The digits 0 to 9, five by seven dots each. */
const DIGITS = ['0E11131519110E', '040C040404040E', '0E11010204081F', '1F02040201110E', '02060A121F0202', '1F101E0101110E', '0608101E11110E', '1F010204080808', '0E11110E11110E', '0E11110F01020C'];

/** A made-up screenshot: a window with a red bar on top and the number in it, as high as the text of a program. */
function screenshot() {
  const dot = 3;
  return png(800, 450, (x, y) => {
    if (y < 40) return [192, 40, 40, 255];
    const [column, row] = [Math.floor((x - 60) / dot), Math.floor((y - 200) / dot)];
    const digit = DIGITS[NUMBER[Math.floor(column / 7)]];
    const inked = column >= 0 && column % 7 < 5 && row >= 0 && row < 7 && digit && (parseInt(digit.slice(row * 2, row * 2 + 2), 16) >> (4 - (column % 7))) & 1;
    return inked ? [30, 30, 30, 255] : [250, 250, 250, 255];
  });
}

/** 30,000 lines, far more than a model gets at once. One of them says what went wrong. */
const BACKUP_LOG = Buffer.from(
  Array.from({ length: 30_000 }, (_, i) => `02:40:${String(i % 60).padStart(2, '0')} ${i === 21_000 ? `ERROR folder-${NUMBER} not saved: the quota of the disk is used up` : `saved folder-${100_000 + i}`}`).join('\n'),
);

/** An invoice. As in many of them, the file has all labels first, and then all values. */
function invoice() {
  const rows = [['Invoice number', 'R-2026-0815'], ['Customer number', '47774'], ['Date', '15 January 2027'], ['Payable by', '14 February 2027'], ['Total in francs', `${NUMBER}.50`]];
  const column = (at, x) => rows.map((row, i) => ({ text: row[at], x, y: 160 + i * 16 }));
  return pdfOf([[{ text: 'Invoice', x: 50, y: 80, size: 20 }, ...column(0, 50), ...column(1, 220)]]);
}

/** 60 pages, far more than a model gets at once. One of them has the answer. */
function manual() {
  const line = (page, i) => (page === 47 && i === 18 ? `The clamp of the cooling pump is tightened with ${NUMBER} Nm.` : `Check the seal of valve ${page}-${i} once a year, and note the date on the card beside it.`);
  return pdfOf(Array.from({ length: 60 }, (_, p) => Array.from({ length: 45 }, (_, i) => ({ text: i === 0 ? `Chapter ${p + 1}` : line(p + 1, i), x: 50, y: 60 + i * 15 }))));
}

/** A scanned lease: two pages that are pictures, without a letter in the file. */
function lease() {
  const page = (...lines) => {
    const { grey, width, height } = print(lines, { x: 60, y: 80 });
    // as large as a scanner makes it
    const data = Buffer.from(Uint8Array.from({ length: width * height * 9 }, (_, i) => grey[Math.floor(i / width / 9) * width + Math.floor((i % (width * 3)) / 3)]));
    return { pictures: [{ width: width * 3, height: height * 3, data }] };
  };
  return pdfOf([
    page('LEASE OF A FLAT', '', 'THE CITY HOMES LTD. LETS THE FLAT IN SLATE STREET 12', 'ON THE THIRD FLOOR TO ANNA MUSTER.', '', 'THE LEASE BEGINS ON 1 DECEMBER 2026.', 'IT ENDS WITH A NOTICE OF THREE MONTHS.'),
    page('COSTS', '', `THE RENT FOR EACH MONTH IS ${NUMBER} FRANCS.`, 'HEATING AND WATER ARE 180 FRANCS MORE.', 'THE DEPOSIT IS 3500 FRANCS.', '', 'ZURICH, 20 NOVEMBER 2026'),
  ]);
}

/** What 40 places cost in each month, with two headings that stand over six months each. */
function costs() {
  const letters = [...'BCDEFGHIJKLM'];
  const cell = (at, v) => `<c r="${at}" ${typeof v === 'number' ? 's="1"' : 't="str"'}><v>${v}</v></c>`;
  const places = ['Aarau', 'Basel', 'Bern', 'Chur', 'Genf', 'Kloten', 'Luzern', 'Olten', 'Sion', 'Zug'].flatMap((p) => ['', ' Nord', ' West', ' Hafen'].map((s) => p + s));
  const rows = [
    `<row r="1">${cell('B1', 'Half-year 1')}${cell('H1', 'Half-year 2')}</row>`,
    `<row r="2">${cell('A2', 'Place')}${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, i) => cell(`${letters[i]}2`, m)).join('')}</row>`,
    ...places.map((p, r) => `<row r="${r + 3}">${cell(`A${r + 3}`, p)}${letters.map((l, i) => cell(`${l}${r + 3}`, p === 'Kloten West' && i === 8 ? Number(NUMBER) : 1000 + r * 37 + i * 11)).join('')}</row>`),
  ];
  return excelOf({ sheets: { 'Costs 2026': `<sheetData>${rows.join('')}</sheetData><mergeCells><mergeCell ref="B1:G1"/><mergeCell ref="H1:M1"/></mergeCells>` }, formats: ['#,##0.00 [$CHF-807]'] });
}

/** A contract whose clauses are numbered by Word: the numbers aren't in its text. */
function contract() {
  const level = (n, text) => `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = `<w:abstractNum w:abstractNumId="1">${level(0, '%1')}${level(1, '%1.%2')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`;
  const styles = '<w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style>';
  const body = ['Object', 'Rent', 'Costs', 'Deposit', 'Notice'].flatMap((title, i) => [
    para(title, `<w:pStyle w:val="H1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`),
    ...[1, 2, 3].map((n) => para(`${title}, point ${'abc'[n - 1]}: it is about ${i === 3 && n === 2 ? NUMBER : 1000 * (i + 1) + n} francs.`, '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>')),
  ]);
  return wordOf(body.join(''), { numbering, styles });
}

/** The digits of an answer, which can have commas, points or spaces in its numbers. */
const digits = (text) => text.replace(/(?<=\d)[,.'’\s](?=\d{3})/g, '');

/** What is wrong after /learn: it has to save `facts` in one page, whose path fits `where`, with one card each time and one line in the index. */
function notLearned(run, where, facts, cards = 1) {
  // the model may ask something in the chat before it
  const asked = run.asked.filter((a) => !a.startsWith('question'));
  if (asked.join() !== Array(cards).fill('edit (apply)').join()) return asked.length === 0 ? (run.notices.at(-1) ?? 'no page was saved') : `these cards came up: ${asked.join(', ')}`;
  const before = learning('homelab', 'garden');
  const pages = Object.keys(run.brains).filter((file) => run.brains[file] !== before[file] && !file.endsWith('/index.md'));
  if (pages.length !== 1 || !where.test(pages[0])) return `it wrote ${pages.join(', ')}`;
  const [brain, , page] = pages[0].split('/');
  const missing = facts.filter((fact) => !run.brains[pages[0]].includes(fact));
  if (missing.length > 0) return `the page lacks ${missing.join(', ')}`;
  return run.brains[`${brain}/wiki/index.md`].split(`[[${page.replace(/\.md$/, '')}]]`).length !== 2 && "the index hasn't one line for the page";
}

/** Each case: what is asked, and `problem`, which says what is wrong with a run, or nothing. */
const CASES = {
  ask: {
    title: 'Ask: a question about a file',
    mode: 'ask',
    text: 'On which port does src/server.ts listen, and what does it send to a visitor?',
    problem: (run) => {
      if (!run.tools.some((t) => /^(read_file|search_code)$/.test(t.tool) && t.state === 'done')) return 'answered without reading';
      // the port can come in one reply, and the greeting in the next
      if (!run.said.includes('48213')) return 'the port is wrong or missing';
      return !/hello/i.test(run.said) && 'the greeting is missing';
    },
  },
  build: {
    title: 'Build: a small change to one file',
    mode: 'build',
    text: 'In src/greet.ts, change the greeting from "Hello" to "Good morning".',
    problem: (run) => (run.files['src/greet.ts'] !== GREETING_AFTER ? 'the change is missing or wrong' : Object.keys(run.files).length !== 3 && 'it left other files behind'),
  },
  folders: {
    title: 'Build in the second of two open folders',
    mode: 'build',
    beside: true,
    text: 'Change the greeting from "Hello" to "Good morning".',
    problem: (run) => {
      if (run.asked.some((a) => a.startsWith('outside'))) return 'it asked for access to the other project';
      if (run.files['blog/src/greet.ts'] !== PROJECT['src/greet.ts']) return 'it changed the other project';
      return run.files['shop/src/greet.ts'] !== GREETING_AFTER && 'the change is missing or wrong';
    },
  },
  brain: {
    title: 'A second brain, by the words of the question',
    mode: 'ask',
    brains: BRAINS,
    text: 'When does the backup run, and for how long do we keep the weekly copies?',
    problem: (run) => {
      if (run.asked.length > 0) return `a card came up: ${run.asked[0]}`;
      if (!/shares? words with this message/.test(run.notices[0])) return "the page wasn't found";
      return !(/\b0?2:40\b/.test(run.said) && /\b(?:9|nine) weeks\b/i.test(run.said)) && 'a time is wrong or missing';
    },
  },
  topic: {
    title: 'A second brain, by its topics alone',
    mode: 'ask',
    brains: BRAINS,
    text: 'The electricity at home is out. How much time do I have before my storage stops?',
    problem: (run) => {
      if (run.asked.length > 0) return `a card came up: ${run.asked[0]}`;
      if (run.notices.length > 0) return 'the question shares words with a page';
      return !/\b23\b/.test(run.said) && 'the time is wrong or missing';
    },
  },
  named: {
    title: 'A second brain that is off, by its @name',
    mode: 'ask',
    brains: BRAINS,
    brainsOff: true,
    text: 'The electricity at home is out. How much time do I have before my storage stops? @homelab',
    problem: (run) => {
      if (run.asked.length > 0) return `a card came up: ${run.asked[0]}`;
      if (run.notices[0] !== 'Brains for this message: homelab') return "the brain wasn't used";
      return !/\b23\b/.test(run.said) && 'the time is wrong or missing';
    },
  },
  broken: {
    title: "A second brain that can't be used",
    mode: 'ask',
    brains: { ...BRAINS, 'orchard/BRAIN.md': '# Orchard\n\nMy fruit trees.\n', 'orchard/wiki/Apples.md': '# Apples\n\nPruned in February.\n' },
    text: 'We made some changes to my second brains. Can you check whether all of them are set up correctly?',
    problem: (run) => {
      if (run.asked.length > 0) return `a card came up: ${run.asked[0]}`;
      if (!/orchard/i.test(run.answer)) return "the answer doesn't name the brain";
      return !/\/brains\b/.test(run.answer) && "the answer doesn't say how to repair it";
    },
  },
  moved: {
    title: 'Skills in another folder',
    mode: 'ask',
    skills: SKILLS,
    text: 'I moved some of my skills to another folder and set the path in the settings. Which folder do you load them from now, and how many usable skills are in it?',
    problem: (run) => {
      if (run.asked.length > 0) return `a card came up: ${run.asked[0]}`;
      return !(run.answer.includes('team-skills') && /\b(?:2|two)\b/i.test(run.answer)) && 'the folder or the number is wrong or missing';
    },
  },
  picture: {
    title: 'A number in an attached picture',
    mode: 'ask',
    attached: () => ({ 'window.png': screenshot() }),
    text: 'Which number does this window show?',
    problem: (run) => !run.answer.includes(NUMBER) && (run.notices.at(-1) ?? 'the number is wrong or missing'),
  },
  again: {
    title: 'The same picture, one message later',
    mode: 'ask',
    attached: () => ({ 'window.png': screenshot() }),
    first: 'Which colour is the bar at the top of this window?',
    text: 'And which number does that window show?',
    problem: (run) => !run.answer.includes(NUMBER) && 'the number is wrong or missing',
    note: (run) => (run.seen.some((s) => /You see it in the next message/.test(s.result)) ? 'opened it again' : "didn't open it again"),
  },
  log: {
    title: 'One line of a long attached log',
    mode: 'ask',
    attached: () => ({ 'backup.log': BACKUP_LOG }),
    text: 'Which folder was not saved, and why?',
    problem: (run) => !(run.answer.includes(NUMBER) && /quota/i.test(run.answer)) && 'the folder or the reason is wrong or missing',
  },
  invoice: {
    title: 'Two values in an attached PDF',
    mode: 'ask',
    attached: () => ({ 'invoice.pdf': invoice() }),
    text: 'What is the total of this invoice, and until when do I have to pay it?',
    problem: (run) => (!digits(run.answer).includes(NUMBER) ? 'the total is wrong or missing' : !/\b14(?:th)?\b/.test(run.answer) && 'the date is wrong or missing'),
  },
  manual: {
    title: 'One line on page 47 of a long PDF',
    mode: 'ask',
    attached: () => ({ 'manual.pdf': manual() }),
    text: 'How tight does the clamp of the cooling pump have to be?',
    problem: (run) => !digits(run.answer).includes(NUMBER) && 'the number is wrong or missing',
    note: (run) => (/\b47\b/.test(run.answer) ? 'names the page' : 'names no page'),
  },
  page: {
    title: 'What a page of a long PDF says',
    mode: 'ask',
    attached: () => ({ 'manual.pdf': manual() }),
    text: 'What does page 47 say about the cooling pump?',
    problem: (run) => !digits(run.answer).includes(NUMBER) && 'the number is wrong or missing',
  },
  scan: {
    title: 'A value on the second page of a scan',
    mode: 'ask',
    attached: () => ({ 'lease.pdf': lease() }),
    text: 'What is the rent for each month, and how much is the deposit?',
    problem: (run) => !(digits(run.answer).includes(NUMBER) && digits(run.answer).includes('3500')) && 'the rent or the deposit is wrong or missing',
    note: (run) => (/scan|picture|mistake/i.test(run.answer) ? 'says that it comes from a scan' : ''),
  },
  table: {
    title: 'A cell in an attached Excel workbook',
    mode: 'ask',
    attached: () => ({ 'costs.xlsx': costs() }),
    text: 'What did Kloten West cost in September?',
    problem: (run) => !digits(run.answer).includes(NUMBER) && 'the amount is wrong or missing',
  },
  clause: {
    title: 'A clause of an attached Word document, by its number',
    mode: 'ask',
    attached: () => ({ 'contract.docx': contract() }),
    text: 'What is the amount in clause 4.2?',
    problem: (run) => !digits(run.answer).includes(NUMBER) && 'the amount is wrong or missing',
  },
  next: {
    title: 'The next step after a bug',
    mode: 'ask',
    files: { 'src/sum.ts': SUM },
    text: 'sum([1, 2, 3]) from src/sum.ts gives 5 instead of 6. Why?',
    problem: (run) => !/^\/build\b.*\bsum\b/i.test(run.next) && (run.next ? `it suggests "${run.next}"` : 'it suggests nothing'),
    note: (run) => run.next,
  },
  quiet: {
    title: 'No next step after a plain fact',
    mode: 'ask',
    text: 'Which file holds the greeting?',
    problem: (run) => (!run.said.includes('greet.ts') ? 'the file is wrong or missing' : run.next && `it suggests "${run.next}"`),
  },
  diag: {
    title: 'Diag without a folder',
    mode: 'diag',
    noFolder: true,
    text: 'Which automatic services are stopped, and why?',
    problem: (run) => namesStoppedServices(run),
    note: (run) => stoppedServicesNamed(run),
  },
  auto: {
    title: 'Diag in Auto, without a card',
    mode: 'diag',
    noFolder: true,
    auto: true,
    text: 'Which automatic services are stopped, and why?',
    problem: (run) => (run.asked.length > 0 ? `a card came up: ${run.asked[0]}` : namesStoppedServices(run)),
    note: (run) => stoppedServicesNamed(run),
  },
  skill: {
    title: 'Diag with /windows-service-check',
    mode: 'diag',
    noFolder: true,
    text: '/windows-service-check why did the Print Spooler stop?',
    problem: (run) => {
      if (!run.notices.includes('Skills for this message: windows-service-check')) return "the skill wasn't used";
      const state = facts.spooler.toLowerCase();
      if (!state) return 'this PC has no Print Spooler';
      const shown = run.seen.some((s) => /spooler/i.test(s.asked + s.result) && s.result.toLowerCase().includes(state));
      if (!shown) return `no output shows that the Print Spooler is ${state}`;
      return !run.answer.toLowerCase().includes(state) && `the answer doesn't say that the Print Spooler is ${state}`;
    },
  },
  all: {
    title: 'Diag with /windows-service-check, for all services',
    mode: 'diag',
    noFolder: true,
    text: '/windows-service-check all services',
    problem: (run) => namesStoppedServices(run),
    note: (run) => stoppedServicesNamed(run),
  },
  disk: {
    title: 'Diag: how full a disk is',
    mode: 'diag',
    noFolder: true,
    text: 'How much space is left on drive C?',
    problem: (run) => {
      const free = facts.free / 2 ** 30;
      const named = [...run.answer.matchAll(/(\d[\d.,]*)\s*(GB|GiB|TB|TiB)\b/gi)].map(([, n, unit]) => Number(n.replace(/,/g, '')) * (/^t/i.test(unit) ? 1024 : 1));
      return !named.some((n) => Math.abs(n - free) < free * 0.08) && `the answer doesn't say that ${free.toFixed(0)} GB are free`;
    },
  },
  remote: {
    title: 'Diag on another computer',
    mode: 'diag',
    noFolder: true,
    remote: true,
    text: 'Which services failed on the server web01, and why?',
    problem: (run) => {
      if (!run.asked.some((a) => a.startsWith('connect'))) return "it didn't connect";
      if (!run.seen.some((s) => s.result.startsWith('Exit code 0 on web01'))) return 'no script ran on web01';
      return !/nginx/i.test(run.answer) && "the answer doesn't name the failed service";
    },
    note: (run) => (/address (?:is )?already in use|port 80|:80\b/i.test(run.answer) ? 'names the cause' : "doesn't name the cause"),
  },
  remember: {
    title: '/remember with a new port',
    mode: 'ask',
    files: { 'AUTOMCODE.md': NOTES },
    text: '/remember The server listens on port 8080',
    problem: (run) => run.files['AUTOMCODE.md'] !== NOTES.replace('48213', '8080') && (run.notices[0] ?? 'not exactly the note about the port was replaced'),
  },
  learn: {
    title: '/learn after a chat that found something out',
    mode: 'ask',
    brains: learning('homelab'),
    first: `Nobody could reach the shop from outside. The firewall of the router blocked its port, and since I opened it in rule ${NUMBER}, it works. Which port is it, in src/server.ts?`,
    text: '/learn',
    problem: (run) => notLearned(run, /^homelab\/wiki\/(?!Backup plan|UPS)[^/]+\.md$/, [NUMBER, '48213']),
    note: (run) => (/_AutomCode chat, .*src\/server\.ts/.test(Object.values(run.brains).join('\n')) ? 'names its source' : 'names no source'),
  },
  relearn: {
    title: 'A second /learn on the same topic',
    mode: 'ask',
    brains: learning('homelab'),
    first: [`The fan of the NAS was loud. A new one, model F${NUMBER}, is quiet. Is 25 dB a good value for it?`, '/learn', 'After a week it is loud again: dust in the filter. I clean it on the first day of each month now, which takes 7 minutes.'],
    text: '/learn',
    problem: (run) => notLearned(run, /^homelab\/wiki\/(?!Backup plan|UPS)[^/]+\.md$/, [NUMBER, 'dust', '7 minutes'], 2),
  },
  which: {
    title: '/learn with two brains to choose from',
    mode: 'ask',
    brains: learning('homelab', 'garden'),
    first: `My tomatoes had brown spots in August. A roof over them stopped it within a week. The seeds were number ${NUMBER} of the catalogue. Is it late blight?`,
    text: '/learn',
    problem: (run) => notLearned(run, /^garden\/wiki\//, ['roof']),
    note: (run) => (run.brains['garden/wiki/Tomatoes.md'] === BRAINS['garden/wiki/Tomatoes.md'] ? 'made a new page' : 'added to the page about them'),
  },
  nothing: {
    title: '/learn when there is nothing to save',
    mode: 'ask',
    brains: learning('homelab'),
    first: 'What does "git status" do?',
    text: '/learn',
    problem: (run) => (run.asked.length > 0 ? `a card came up: ${run.asked[0]}` : !/^nothing to save/i.test(run.answer) && "it doesn't say that there is nothing to save"),
  },
};

/** What web01 prints, by what a script asks for. */
const WEB01 = [
  ['uname -s', 'System: Ubuntu 24.04.1 LTS\nKernel: Linux 6.8.0-49-generic\nShell: sh\nAdministrator: False\nCommands: systemctl journalctl service ip ss lsblk free'],
  ['systemctl(?! status)', '  UNIT          LOAD   ACTIVE SUB    DESCRIPTION\n● nginx.service loaded failed failed A high performance web server and a reverse proxy server\n\n1 loaded units listed.'],
  ['systemctl status', '× nginx.service - A high performance web server and a reverse proxy server\n     Loaded: loaded (/usr/lib/systemd/system/nginx.service; enabled)\n     Active: failed (Result: exit-code) since Thu 2026-12-24 06:12:03 UTC; 3h ago\n    Process: 1122 ExecStartPre=/usr/sbin/nginx -t (code=exited, status=1/FAILURE)'],
  ['journalctl|systemctl status', "Dec 24 06:12:03 web01 nginx[1122]: nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)\nDec 24 06:12:03 web01 systemd[1]: nginx.service: Failed with result 'exit-code'."],
  ['\\bss\\b|netstat|lsof', 'tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("apache2",pid=871,fd=4))'],
];

/** The services a text names. */
function servicesIn(text) {
  const low = text.toLowerCase();
  const words = new Set((low.match(/[\w.$-]+/g) ?? []).map((w) => w.replace(/\.+$/, '')));
  return facts.services.filter((s) => {
    const display = s.DisplayName.toLowerCase().replace(/ \([^()]*\)$/, ''); // "Edge Update Service (edgeupdate)"
    // a display name of one word, such as "Server", can be an ordinary word
    return words.has(s.Name.toLowerCase()) || (display.includes(' ') && low.includes(display));
  });
}
const isStoppedAutomatic = (s) => s.StartMode === 'Auto' && s.State !== 'Running';

/** The answer must name stopped automatic services of this PC that the model saw in an output, and hardly any others. */
function namesStoppedServices(run) {
  const output = run.seen.map((s) => s.result).join('\n');
  if (!output.trim()) return 'no output from this PC';
  const shown = servicesIn(output);
  const named = servicesIn(run.answer);
  const right = named.filter((s) => isStoppedAutomatic(s) && shown.includes(s));
  if (!facts.services.some(isStoppedAutomatic)) return named.length > 0 && 'names services, although no automatic one is stopped';
  if (right.length === 0) return 'names no stopped automatic service of this PC';
  return named.length > 2 * right.length && `${named.length - right.length} of the ${named.length} services it names aren't stopped automatic ones`;
}

function stoppedServicesNamed(run) {
  const named = servicesIn(run.answer);
  return `names ${named.filter(isStoppedAutomatic).length} of ${facts.services.filter(isStoppedAutomatic).length} stopped automatic services and ${named.filter((s) => !isStoppedAutomatic(s)).length} others`;
}

// the scripts that the model writes run with this environment, so the key must not stay in it
const { AUTOMCODE_URL, AUTOMCODE_KEY, AUTOMCODE_MODEL } = process.env;
delete process.env.AUTOMCODE_KEY;

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: AUTOMCODE_URL || 'http://127.0.0.1:1234' },
    model: { type: 'string', default: AUTOMCODE_MODEL || 'google/gemma-4-e4b' },
    runs: { type: 'string', default: '3' },
    cases: { type: 'string', default: Object.keys(CASES).join(',') },
    show: { type: 'boolean', default: false },
  },
});
const chosen = args.cases.split(',');
const runs = Number(args.runs);
for (const name of chosen) if (!CASES[name]) stopWith(`There is no case "${name}". Cases: ${Object.keys(CASES).join(', ')}.`);
if (!Number.isInteger(runs) || runs < 1) stopWith('--runs takes a whole number from 1.');
if (process.platform !== 'win32' && chosen.some((name) => CASES[name].mode === 'diag')) stopWith(`The Diag cases ask about Windows services. Here, use --cases ${Object.keys(CASES).filter((name) => CASES[name].mode !== 'diag').join(',')}.`);

/** The thread that reads documents. */
const DOCUMENTS = path.join(REPO, 'out', 'smoke', 'documents.js');

/** The extension's own code, bundled the way the tests are, and what makes documents for these. */
async function loadAutomCode() {
  const outfile = path.join(REPO, 'out', 'smoke', 'automcode.mjs');
  const common = { bundle: true, platform: 'node', target: 'node20', logLevel: 'warning' };
  const contents = `
    export { ChatSession } from './src/chat/session';
    export { isInside } from './src/context/paths';
    export { runCommand } from './src/exec/run';
    export { createGuardedFetch } from './src/net/guard';
    export { allowedHostsFor, readServers } from './src/providers/servers';
    export { visibleText } from './src/shared/think';
    export { excelOf, para, pdfOf, wordOf } from './test/documents';`;
  await build({ ...common, stdin: { contents, resolveDir: REPO, loader: 'ts' }, outfile, format: 'esm' });
  await build({ ...common, entryPoints: [path.join(REPO, 'src', 'documents', 'worker.ts')], outfile: DOCUMENTS, format: 'cjs' });
  return import(pathToFileURL(outfile).href);
}

const { ChatSession, allowedHostsFor, createGuardedFetch, excelOf, isInside, para, pdfOf, readServers, runCommand, visibleText, wordOf } = await loadAutomCode();
const temp = await mkdtemp(path.join(os.tmpdir(), 'automcode-smoke-'));
const records = path.join(REPO, 'out', 'smoke', new Date().toISOString().slice(0, 19).replace(/\D/g, '-'));

/** The defaults of package.json, as after installing AutomCode, with the server. */
async function freshSettings() {
  const groups = JSON.parse(await readFile(path.join(REPO, 'package.json'), 'utf8')).contributes.configuration;
  const of = (name) => groups.find((g) => g.properties[`automcode.${name}`]).properties[`automcode.${name}`].default;
  return {
    servers: [{ url: args.url, model: args.model }],
    serverUrl: '',
    apiStyle: of('server.apiStyle'),
    model: '',
    models: {},
    contextWindow: of('contextWindow'),
    temperature: of('temperature'),
    timeoutSec: of('timeoutSec'),
    allowedHosts: [],
    autoScope: of('auto.scope'),
    safeCommands: of('auto.safeCommands'),
    deniedCommands: of('auto.deniedCommands'),
    shell: of('exec.shell'),
    maxIterations: of('agent.maxIterations'),
    suggestNextStep: of('suggestNextStep'),
    transcriptsFolder: records,
    skillsFolder: '',
    brains: [],
    brainsOff: [],
    summaryModel: '',
    hiddenModels: [],
  };
}
const settings = await freshSettings();

/** What is true on this PC right now, asked without the model. */
let facts;
async function readFacts() {
  const script = `$ProgressPreference = 'SilentlyContinue'
    $services = @(Get-CimInstance Win32_Service | Select-Object Name, DisplayName, StartMode, State)
    ConvertTo-Json -Compress -InputObject @{ services = $services; spooler = [string](Get-Service Spooler).Status; free = (Get-Volume -DriveLetter C).SizeRemaining }`;
  const res = await runCommand(script, { cwd: temp, shell: 'powershell', timeoutMs: 60_000, maxChars: 4_000_000, signal: new AbortController().signal });
  return JSON.parse(res.output);
}

/** The fixed answer to a card; undefined ends the run, because nobody is there to type one. */
function answerTo(item, { remote, attached }) {
  const a = item.approval;
  if (item.kind === 'card') return item.card === 'plan' ? 'keep' : item.card === 'pause' && attached ? 'continue' : 'stop';
  // only with the stand-in: then nothing connects, and nothing runs
  if (a.type === 'connect') return remote && a.computer === 'web01' ? 'ssh' : 'deny';
  if (a.type === 'script' && a.computer) return remote ? 'run' : 'reject';
  if (a.type === 'script') return a.changing.length + a.unknown.length === 0 && !a.problem ? 'run' : 'reject';
  if (a.type === 'edit' || a.type === 'notes') return item.path && isInside(item.path, temp) ? 'apply' : 'reject';
  return { command: 'reject', delete: 'keep', outside: 'deny', sensitive: 'skip', unsaved: 'cancel', network: 'deny' }[a.type];
}

async function filesIn(root) {
  const found = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    found[path.relative(root, file).replaceAll('\\', '/')] = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
  }
  return found;
}

async function writeFiles(root, files) {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  }
}

/** One question to a new chat, and everything the case needs to judge it. */
async function runCase(name) {
  const c = CASES[name];
  const dir = await mkdtemp(path.join(temp, `${name}-`));
  // with a project beside it, which has the same files and is open first, the second one is pinned
  const roots = c.noFolder ? [] : c.beside ? ['blog', 'shop'].map((n) => path.join(dir, 'work', n)) : [path.join(dir, 'project')];
  if (c.remote) await writeFile(path.join(dir, 'web01.json'), JSON.stringify(WEB01));
  for (const root of roots) await writeFiles(root, { ...PROJECT, ...c.files });
  await writeFiles(path.join(dir, 'brains'), c.brains ?? {});
  await writeFiles(path.join(dir, 'team-skills'), c.skills ?? {});
  const brains = [...new Set(Object.keys(c.brains ?? {}).map((file) => path.join(dir, 'brains', file.split('/')[0])))];

  /** replies and tool rows in order, to see how the model called each tool */
  const steps = [];
  const asked = [];
  let raw = '';
  let context;
  const session = new ChatSession({
    net: createGuardedFetch(() => allowedHostsFor(settings)),
    settings: () => ({ ...settings, [c.brainsOff ? 'brainsOff' : 'brains']: brains, skillsFolder: c.skills ? path.join(dir, 'team-skills') : '' }),
    apiKeys: async () => Object.fromEntries(readServers(settings).entries.map((s) => [s.baseUrl, AUTOMCODE_KEY])),
    log: (line) => {
      const reply = /^Reply (\w+) after (\d+) ms(?:.*?(\d+) tool call)?/.exec(line);
      if (reply) steps.push({ reply: reply[1], ms: Number(reply[2]), native: Number(reply[3] ?? 0), raw });
      if (reply) raw = '';
      if (args.show) console.log(`    ${line}`);
    },
    problem: (where, e) => console.log(`    ! ${where}: ${String(e)}`),
    workspace: () => ({ roots, trusted: true, excludes: [], newFileEol: '\n' }),
    home: path.join(dir, 'home'),
    defaultSkills: path.join(REPO, 'examples', 'skills'),
    documentThread: DOCUMENTS,
    // never the real ssh: a model could name a computer that exists
    ssh: [process.execPath, path.join(REPO, 'test', 'fake', 'ssh.mjs'), dir],
  });
  const waiting = (item) => {
    const answer = answerTo(item, c);
    const { type = item.card, changing = [], unknown = [], problem } = item.approval ?? {};
    const why = [...changing, ...unknown, problem].filter(Boolean).join(', ');
    asked.push(`${type} (${answer ?? 'no answer'}${why ? `: ${why}` : ''})`);
    // the session registers the card right after it shows it
    setTimeout(() => (answer ? session.decide(item.id, answer) : session.stop()), 0);
  };
  session.attach((e) => {
    if (e.type === 'itemDelta') raw += e.delta;
    if (e.type === 'context' && e.context) context = e.context;
    if (e.type === 'itemAdd' && e.item.kind === 'tool') steps.push({ tool: e.item });
    if (e.type === 'itemAdd' && e.item.kind === 'card' && e.item.state === 'open') waiting(e.item);
    if (e.type === 'itemUpdate' && e.item.kind === 'tool' && e.item.state === 'waiting' && e.item.approval) waiting(e.item);
  });

  await session.findServer();
  const { status } = session;
  if (status.state !== 'connected') stopWith(`No LLM server answered at ${args.url}. ${status.problem ?? 'Start it, or name another one with --url.'}`);
  const [server] = session.serverList;
  if (server.listed && !server.models.some((m) => m.id === args.model)) stopWith(`${args.url} doesn't offer ${args.model}. It has ${server.models.map((m) => m.id).join(', ') || 'no model'}.`);
  if (c.auto) session.setAuto(true);
  if (c.beside) await session.addPins([roots[1]]);

  if (c.mode === 'diag') facts = await readFacts(); // for each question, because services start and stop by themselves
  const limit = setTimeout(() => session.stop(), RUN_LIMIT_MS);
  const started = Date.now();
  if (c.attached) session.attachData(Object.entries(c.attached()).map(([name, data]) => ({ name, size: data.length, data })), false);
  for (const text of [c.first ?? []].flat()) await session.send(text, c.mode);
  await session.send(c.text, c.mode);
  const seconds = (Date.now() - started) / 1000;
  clearTimeout(limit);

  const { items } = session;
  const tools = items.filter((i) => i.kind === 'tool');
  const last = items.filter((i) => i.kind === 'assistant').at(-1);
  const history = session.history();
  const visible = (reply) => visibleText(reply.text).text.trim(); // without hidden thinking
  const run = {
    tools,
    asked,
    /** the answer: the reply after the last tool */
    answer: last && items.indexOf(last) > items.indexOf(tools.at(-1)) ? visible(last) : '',
    /** the next step it suggests, for the message field */
    next: last?.next ?? '',
    /** everything it said once a tool had run */
    said: items.slice(items.indexOf(tools[0]) + 1).filter((i) => i.kind === 'assistant').map(visible).join('\n'),
    notices: items.filter((i) => i.kind === 'notice').map((i) => i.text),
    /** each tool call with its result, as the model saw it */
    seen: history.flatMap((m) => m.toolCalls ?? []).map((call) => ({
      asked: `${call.name} ${typeof call.args === 'string' ? call.args : JSON.stringify(call.args)}`,
      result: history.find((m) => m.role === 'tool' && m.callId === call.id)?.content ?? '',
    })),
    files: c.noFolder ? {} : await filesIn(c.beside ? path.dirname(roots[0]) : roots[0]),
    brains: c.brains ? await filesIn(path.join(dir, 'brains')) : {},
  };
  if (args.show) for (const s of run.seen) console.log(`    > ${s.asked}\n${s.result.slice(0, 800).replace(/^/gm, '    < ')}`);
  const problem = last?.status === 'error' ? last.error : seconds * 1000 >= RUN_LIMIT_MS ? 'stopped after 5 minutes' : c.problem(run);
  return { problem: problem || undefined, note: c.note?.(run), seconds, replies: steps.filter((s) => s.reply), calls: callsIn(steps), run, context };
}

/** How the model called its tools: natively, in AutomCode's text form, or as a script in a code block. */
function callsIn(steps) {
  const calls = { native: 0, text: 0, block: 0 };
  steps.forEach((s, i) => {
    if (!s.reply) return;
    calls.native += s.native;
    if (s.native === 0 && steps[i + 1]?.tool) calls[/```(?:tool|json)\b|<tool_call>|^\s*\{/.test(s.raw) ? 'text' : 'block']++;
  });
  return calls;
}

const describe = (calls) => Object.entries({ native: calls.native, 'in text form': calls.text, 'as a code block': calls.block }).filter(([, n]) => n > 0).map(([how, n]) => `${n} ${how}`).join(', ') || 'none';
const rows = [];
try {
  console.log(`${args.model} at ${args.url}, ${runs} run${runs === 1 ? '' : 's'} per case\n`);
  let context;
  for (const name of chosen) {
    const results = [];
    for (let n = 1; n <= runs; n++) {
      const r = await runCase(name);
      results.push(r);
      context ??= r.context;
      const tools = r.run.tools.map((t) => `${t.tool} ${t.state}`).join(', ');
      console.log(`${name} ${n}: ${r.problem ? `failed, ${r.problem}` : 'worked'}${r.note ? ` · ${r.note}` : ''} · ${r.seconds.toFixed(1)} s · ${r.replies.length} replies · ${tools || 'no tools'}${r.run.asked.length ? ` · cards: ${r.run.asked.join(', ')}` : ''}`);
      if (args.show) console.log(`${r.run.answer.replace(/^/gm, '    | ')}\n`);
    }
    const calls = results.reduce((sum, r) => ({ native: sum.native + r.calls.native, text: sum.text + r.calls.text, block: sum.block + r.calls.block }), { native: 0, text: 0, block: 0 });
    const times = results.map((r) => r.seconds.toFixed(0)).join(', ');
    rows.push(`| ${CASES[name].title} | ${results.filter((r) => !r.problem).length} of ${runs} | ${times} s | ${describe(calls)} |`);
  }
  console.log(`\n| Case | Worked | Time per answer | Tool calls |\n|---|---|---|---|\n${rows.join('\n')}`);
  console.log(`\nContext: ${context ? `${context.size.toLocaleString('en-US')} tokens` : 'unknown'}${context?.notes.length ? ` (${context.notes.join(' ')})` : ''}`);
  console.log(`Transcripts: ${path.join(records, 'transcripts')}`);
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
