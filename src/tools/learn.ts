import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ToolArgs } from '../agent/validate';
import { Brain, entryLink, INBOX, INDEX, splitHead, WIKI } from '../brains/brain';
import { rulesOf } from '../brains/connect';
import type { BrainGate } from '../brains/gate';
import { likeness, saysNoMore } from '../brains/search';
import { isInside, samePath, withoutHome } from '../context/paths';
import { listed } from '../context/place';
import { type Added, readIfExists } from '../edits/checkpoints';
import { decodeText, toLf } from '../edits/text';
import { linksIn } from '../link/read';
import { isOwnProblem } from '../problems';
import { isSensitiveFile, maskSecrets } from '../secrets/filter';
import { cut, firstOf, messageOf, oneLine, plural } from '../shared/text';
import { closeFences } from '../transcript/record';
import { day } from '../transcript/slug';
import { type Change, fail, proposeChange, settleUnsaved, stopped, type ToolEnv, type ToolOutcome, writeChange } from './execute';

/**
 * /learn: saves what a chat found out as a page in a second brain (ARCHITECTURE.md, section 14.2). The model writes
 * the text. The name of the file, the title, the line in the index, the source and the tag of local notes come from
 * here, because models forgot or doubled them. Each page has a card, in Auto too, and one Undo.
 */

const MAX_TITLE = 100;
/** In the index. The page has all of it. */
const MAX_SUMMARY = 200;
/** In characters. With a date in front, every system still takes it as the name of a file, whatever the letters. */
const MAX_NAME = 60;
const MAX_SOURCES = 10;
/** How the last line of a page begins, which says where it comes from. */
const FROM = '_AutomCode chat, ';

const same = (a: string, b: string): boolean => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
/** How well a title fits another one, up to 1: 2 when it is the same, and 0 when it is about something else. */
const fit = (a: string, b: string): number => (same(a, b) ? 2 : likeness(a, b));
const nameOf = (file: string): string => path.basename(file).replace(/\.md$/i, '');

// ---------- the page ----------

/** Names that Windows keeps for devices, and files of a wiki that are no page. */
const TAKEN = /^(?:con|prn|aux|nul|com\d|lpt\d|index|log)(?:\.|$)/i;

/** The title of a page as the name of its file and of its links, on every system. Empty when it has no letter or digit. */
export function pageName(title: string): string {
  const plain = oneLine(title.normalize('NFC').replace(/[\\/:*?"<>|[\]#^%]|\p{C}/gu, ' '));
  const name = firstOf(plain.replace(/\.md$/i, '').replace(/^[\s.]+/, ''), MAX_NAME).replace(/[\s.]+$/, '');
  if (!/[\p{L}\p{N}]/u.test(name)) return '';
  // Secrets.md would count as a file with secrets: each look at it would ask, and no search would find it
  return TAKEN.test(name) || isSensitiveFile(`${name}.md`) ? `About ${name}` : name;
}

/**
 * The text without what AutomCode puts around it: a heading that only says the title again, and at the end the line about the
 * source, which models copy from other pages. The header above it only counts at the very top of a file, and has keys such
 * as tags: a list or a "Note:" between two lines is text.
 */
function withoutFrame(content: string, title: string): { header: string; text: string } {
  const { head, body } = splitHead(content);
  const isHeader = /^(?:[a-z]|Tags:)/m.test(head) && head.split('\n').every((l) => /^(?:[\w-]+:|- |\s|$)/.test(l));
  const own = (isHeader ? body : content).trim().replace(/^# (.*)\n*/, (line, heading: string) => (saysNoMore(heading, title) ? '' : line));
  const end = own.lastIndexOf('\n') + 1;
  const text = own.startsWith(FROM, end) ? own.slice(0, end).trimEnd() : own;
  return { header: isHeader ? `---\n${head}---` : '', text };
}

interface PageText {
  title: string;
  summary: string;
  content: string;
  /** a line below the summary: a link to the page that this is for, and the tag of local notes */
  marks: string;
  /** the last line: where this comes from */
  source: string;
}

/** The text of a new page: its title and its summary once, also when the content has them too. */
export function pageText({ title, summary, content, marks, source }: PageText): string {
  const { header, text } = withoutFrame(content, title);
  const end = text.search(/\n\s*\n|$/);
  const body = same(oneLine(text.slice(0, end)), summary) ? text.slice(end).replace(/^\s*\n/, '') : text;
  return `${[header, `# ${title}`, summary, marks, closeFences(body), source].filter(Boolean).join('\n\n')}\n`;
}

/**
 * How much of a text the page ends with already. Small models write the page once more and go on below it, so what the end of
 * the page and the beginning of the text have in common isn't new. The same words elsewhere on the page can be about something else.
 */
function commonPart(page: string, text: string): number {
  const said = (paragraph: string): string[] => (paragraph.trim().startsWith(FROM) ? [] : [oneLine(paragraph)].filter(Boolean));
  const there = page.split(/\n\s*\n/).flatMap(said);
  const coming: string[] = [];
  let [at, common] = [0, 0];
  // the pieces are a paragraph, the empty lines behind it, the next paragraph, and so on
  for (const [i, piece] of text.split(/(\n\s*\n)/).entries()) {
    at += piece.length;
    if (i % 2 === 0) coming.push(...said(piece));
    const from = there.length - coming.length;
    if (coming.length > 0 && coming.every((p, n) => p === there[from + n])) common = at;
  }
  return common;
}

/** A page with a new part at its end. Undefined when it says all of that already. */
export function withPart(page: string, { title, content, marks, source }: Omit<PageText, 'summary'>, date: string): string | undefined {
  const { text } = withoutFrame(content, title);
  // whole words: "Port: 80" is new on a page with "Port: 8080"
  if (!text || ` ${oneLine(page)} `.includes(` ${oneLine(text)} `)) return undefined;
  const common = commonPart(page, text);
  // what goes on where the page ends has its heading there
  const heading = common > 0 || /^#{1,6}\s/.test(text) ? '' : `## ${date}`;
  return `${[closeFences(page.trimEnd()), heading, marks, closeFences(text.slice(common)), source].filter(Boolean).join('\n\n')}\n`;
}

/** The sources that this chat really had: what it read, and what the user gave it. Small models make up others. A page of the same brain is a link, and `own` is no source of itself. */
function realSources(named: readonly string[], brain: Brain, own: string | undefined, env: ToolEnv): string[] {
  const links = new Set([...env.links.keys(), ...env.written.flatMap(linksIn)]);
  const real = named.flatMap((raw) => {
    const link = linksIn(raw).at(0);
    if (link) return links.has(link) ? [`<${link}>`] : [];
    // "src/a.ts:12-40" means the file
    const said = raw.replace(/[`'"[\]]/g, '').replace(/:\d[\d\s,:-]*$/, '').trim();
    const meant = env.place.resolve(said);
    const file = env.seen.find((f) => ('abs' in meant && samePath(f, meant.abs)) || same(path.basename(f), said) || same(nameOf(f), said));
    if (!file || (own && samePath(file, own)) || samePath(file, brain.indexFile)) return [];
    if (brain.pages.some((p) => samePath(p.file, file))) return [`[[${nameOf(file)}]]`];
    const name = isInside(file, brain.dir) ? path.relative(brain.dir, file).split(path.sep).join('/') : (env.place.name(file) ?? file);
    return [`\`${path.isAbsolute(name) ? withoutHome(name) : name}\``];
  });
  return [...new Set(real)].slice(0, MAX_SOURCES);
}

// ---------- its line in the index ----------

const headingOf = (line: string): string | undefined => /^#{1,6}\s+(.*?)[\s#]*$/.exec(line)?.[1];
const LIST_MARK = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** A topic is the same whatever pictures, tags and capital letters its heading has. */
const topicOf = (heading: string): string => oneLine(heading.replace(/(?<!\S)#\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')).toLowerCase();

/** Without what would lead to another page, begin a new cell of a table, or hide what stands below it. */
const plainText = (text: string): string => oneLine(text.replace(/[[\]|]|<!--|-->/g, ' ')).replace(/^[\s#]+/, '');

/** A row of a table like this one, with the link in the same column and the summary in the next. */
function rowLike(row: string, link: string, about: string): string {
  const cells = row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/);
  const column = Math.max(0, cells.findIndex((c) => /\]\]|\]\(/.test(c)));
  const alone = column === cells.length - 1;
  return `| ${cells.map((_, i) => (i === column ? (alone ? `${link}: ${about}` : link) : i === column + 1 ? about : '')).join(' | ')} |`;
}

/**
 * An index with the line of a new page: below the heading of its topic, behind the last line there, and in the form of
 * the lines that it has. A topic without a heading gets one at the end. All other characters stay as they are.
 */
export function withEntry(index: string, page: string, about: string, topic = '', tag = ''): { after: string; added: Omit<Added, 'path'>; below: string } {
  const eol = index.includes('\r\n') ? '\r\n' : '\n';
  const raw = index.split('\n');
  // a new index has an example in a comment, which is neither a heading nor a line
  const lines = index.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.trimEnd());
  const [says, heading] = [plainText(about), plainText(topic)];
  const wanted = topicOf(heading);
  const at = wanted ? lines.findIndex((l) => topicOf(headingOf(l) ?? '') === wanted) : -1;
  const next = lines.findIndex((l, i) => at >= 0 && i > at && headingOf(l) !== undefined);
  const end = next < 0 ? lines.length : next;
  const isNew = at < 0 && wanted !== '';
  const entries = isNew ? [] : lines.flatMap((l, i) => (i > at && i < end && entryLink(l) !== undefined ? [i] : []));

  const link = `[[${page}]]`;
  const like = entries.length > 0 ? lines[entries[0]] : '';
  const mark = LIST_MARK.exec(like)?.[0] ?? '- ';
  const line = like.trimStart().startsWith('|') ? rowLike(like, link, says) : `${mark}${link}: ${says}`;

  let behind = entries.at(-1) ?? end - 1;
  // what belongs to the last line goes on up to an empty one
  if (entries.length > 0) while (behind + 1 < end && lines[behind + 1] !== '') behind++;
  // without a line, it is the last text of the topic, or of the whole index, where a comment counts too
  else while (behind >= 0 && !(at < 0 ? raw : lines)[behind].trim()) behind--;
  const text = (behind < 0 ? '' : entries.length > 0 ? eol : eol + eol) + (isNew ? `## ${heading}${tag && ` #${tag}`}${eol}${eol}` : '') + line;
  // right behind the last character of that line, before its own line end
  const place = behind < 0 ? 0 : raw.slice(0, behind + 1).join('\n').replace(/\r$/, '').length;
  return {
    after: index.slice(0, place) + text + index.slice(place),
    added: { text, line: line.slice(0, line.indexOf(link) + link.length) },
    below: isNew ? heading : (headingOf(lines[at] ?? '') ?? ''),
  };
}

// ---------- the pages that are there ----------

/** What a new page can be like: a page of the wiki, or a note in the inbox. */
interface Known {
  file: string;
  title: string;
  /** as a link names it: without the date that a note in the inbox has in front */
  name: string;
  /** see fit() */
  fit: number;
}

/** The notes in the inbox, if the page goes there, and the pages that the model may know of: those that it can be like, the best fit first. */
async function alike(title: string, brain: Brain, brains: BrainGate, inbox: string | undefined): Promise<Known[]> {
  const name = pageName(title);
  const notes = inbox ? (await readdir(inbox).catch(() => [])).filter((f) => /\.md$/i.test(f)) : [];
  const known = [
    ...notes.map((f) => ({ file: path.join(inbox ?? '', f), name: nameOf(f).replace(/^\d{4}-\d{2}-\d{2} /, '') })).map((n) => ({ ...n, title: n.name })),
    ...brains.pagesOf(brain).map((p) => ({ file: p.file, name: nameOf(p.file), title: p.title })),
  ];
  return known
    .map((k) => ({ ...k, fit: Math.max(fit(title, k.title), fit(name, k.name)) }))
    .filter((k) => k.fit > 0)
    .sort((a, b) => b.fit - a.fit);
}

/** What the model may have of a page's text. In the inbox, that is only what /learn wrote: read_file would ask the user about any other file there. */
async function textFor(file: string, brains: BrainGate): Promise<string | undefined> {
  const read = decodeText((await readIfExists(file)) ?? Buffer.alloc(0));
  if (!read.ok || !((await brains.isOpen(file, false)) || read.text.includes(`\n${FROM}`))) return undefined;
  const text = await brains.pass(file, read.text);
  return text === undefined ? undefined : maskSecrets(text).text;
}

// ---------- saving ----------

/** A name that no brain has is often misspelt, so the user reads it again. */
const called = (names: readonly string[] = []): string => (names.length > 0 ? ` called ${names.join(' or ')}` : '');

/** Why no brain can take a page of this chat, for the user. `local`: the chat has notes that stay in the network, or is about to get some. */
export function noTaker(brains: BrainGate | undefined, local = brains?.holdsLocal): string | undefined {
  if (brains?.takers(local).length) return undefined;
  const names = (brains?.meant ?? []).map((b) => b.name);
  if (names.length === 0) return `No page was saved, because no second brain${called(brains?.names)} can be used. Type /brains to see yours.`;
  return `No page was saved: this chat can hold notes that stay in your network, and ${listed(names)} ${names.length > 1 ? 'have' : 'has'} no tag that keeps a page there. To give a brain one, write "local-only: private" into the header of its BRAIN.md.`;
}

/** The turn ends with this, because the model can't help it. */
const notSaved = (notice: string): ToolOutcome => ({ content: 'Nothing was saved.', state: 'error', meta: 'not saved', details: notice, notice, endTurn: true });

export async function savePage(args: ToolArgs['save_page'], env: ToolEnv): Promise<ToolOutcome> {
  try {
    return await save(args, env);
  } catch (e) {
    if (isOwnProblem(e, env.home)) throw e; // the chat notes it, as for every other tool
    return notSaved(`The page wasn't saved: ${messageOf(e)}`);
  }
}

async function save(args: ToolArgs['save_page'], env: ToolEnv): Promise<ToolOutcome> {
  const { brains, place } = env;
  const nobody = noTaker(brains);
  if (!brains || nobody) return notSaved(nobody ?? '');
  const takers = brains.takers();
  // "brains/homelab" and "@homelab" mean it too
  const named = args.brain?.match(/[\p{L}\p{N}_-]+/gu)?.find((name) => brains.stateOf(name));
  /** its server can go away at any time, also while the card is open */
  const lost = (name: string): ToolOutcome | undefined => {
    const fault = brains.faultOf(name);
    return fault && notSaved(`The page wasn't saved, because ${name} can't be used: ${fault.problem}.`);
  };
  const brain = named ? takers.find((b) => same(b.name, named)) : takers.length === 1 ? takers[0] : undefined;
  if (!brain) {
    // a page for a brain that can't be used any more is for no other one, unless the user has named that
    const gone = named && brains.mentioned.length === 0 && lost(named);
    return gone || fail(`${named ? `This page can't go to ${named}. ` : ''}Say in "brain" which of these gets it: ${takers.map((b) => b.name).join(', ')}.`, 'which brain?');
  }

  let secrets = 0;
  const clean = (text = ''): string => {
    const masked = maskSecrets(toLf(text).trim());
    secrets += masked.count;
    return masked.text;
  };
  const title = cut(oneLine(clean(args.title)).replace(/^#+ /, ''), MAX_TITLE);
  const summary = oneLine(clean(args.summary));
  const topic = cut(oneLine(clean(args.topic)), MAX_TITLE);
  const content = clean(args.content);
  const name = pageName(title);
  if (!name) return fail('The title needs letters or digits, because the file gets its name from it.', 'invalid title');

  // a page has to follow the rules of its brain, and AutomCode only knows its own
  const other = brain.index === undefined ? `has no ${WIKI}/${INDEX}` : (await rulesOf(brain)).added === undefined ? 'has rules of its own' : undefined;
  const inbox = other || brain.learn !== 'wiki' ? path.join(brain.dir, INBOX) : undefined;

  /** The text goes to the end of such a page. One in the wiki stays as it is when the brain only gets notes. */
  const goesOn = (file: string): boolean => !inbox || samePath(path.dirname(file), inbox);
  /** the page with the same title, once the model has its text */
  let twin: Known | undefined;
  for (const like of await alike(title, brain, brains, inbox)) {
    // after the first one, only a page with the same title goes back too: the model has said that it means its own
    if (like.fit < 2 && brains.sentBack.size > 0) break;
    if (brains.sentBack.has(like.file)) {
      twin = like;
      break;
    }
    const text = await textFor(like.file, brains);
    if (text === undefined) continue;
    brains.sentBack.add(like.file);
    const [yes, no] = like.fit === 2 ? ['this title', 'take another title'] : [`the title "${like.title}"`, 'call it again with your own title'];
    return {
      content: `Not saved yet, because there is a page like it: ${place.show(like.file)}\nIf yours is about the same, call save_page again with ${yes}, and with only what is new as content: AutomCode ${goesOn(like.file) ? 'adds it to that page' : 'saves it as a note that links to that page'}. If not, ${no}.\n\nThis is that page:\n${text}`,
      state: 'rejected',
      meta: `there is ${place.label(like.file)} already`,
    };
  }

  /** the page that gets the text at its end */
  const target = twin && goesOn(twin.file) ? twin.file : undefined;
  const date = day(new Date());
  const file = target ?? (inbox ? path.join(inbox, `${date} ${name}.md`) : path.join(brain.dir, WIKI, `${name}.md`));
  const before = await readIfExists(file);
  // it is one that the model may not know of, or no page
  if (!target && (before || (!inbox && brain.pageOf(name)))) return fail(`Another file is called ${path.basename(file)} already. Take another title.`, 'name taken');
  const format = before ? decodeText(before) : ({ ok: true, text: '', eol: env.newFileEol, bom: false } as const);
  if (!format.ok) return notSaved(`The page wasn't saved. ${place.label(file)}: ${format.reason}`);

  const from = realSources(args.sources ?? [], brain, target, env);
  const source = clean(`${FROM}${date}${from.length > 0 ? `: ${from.join(', ')}` : ''}_`);
  const written = (tag?: string): string | undefined => {
    const marks = [!target && twin && `[[${twin.name}]]`, tag && `#${tag}`].filter(Boolean).join(' ');
    return target ? withPart(format.text, { title, content, marks, source }, date) : pageText({ title, summary, content, marks, source });
  };
  const tag = brains.holdsLocal || brain.isLocal(content) ? brain.localOnly[0] : '';
  const plain = written();
  if (plain === undefined) return { content: `${place.show(file)} says all of this already, so nothing was changed.`, state: 'done', meta: 'nothing new', endTurn: true };
  const afterText = tag && !brain.isLocal(plain) ? (written(tag) ?? plain) : plain;
  if (tag && !brain.isLocal(afterText)) return notSaved(`The page wasn't saved: it has to stay in your network, and "${tag}" in the header of ${brain.name}'s BRAIN.md can't be written as a #tag.`);

  const change: Change = { abs: file, rel: place.show(file), label: place.label(file), before, beforeText: format.text, afterText, format };
  const index = brain.indexFile;
  /** The index as it is now, with the line of the page. Undefined when it needs none. */
  const indexed = async (): Promise<({ old: Buffer } & ReturnType<typeof withEntry>) | undefined> => {
    if (target || inbox) return undefined;
    const old = await readFile(index);
    const read = decodeText(old);
    if (!read.ok) throw new Error(`${place.label(index)}: ${read.reason}`);
    return brain.lists(`${name}.md`, read.text.split('\n')) ? undefined : { old, ...withEntry(old.toString('utf8'), name, cut(summary, MAX_SUMMARY), topic, tag) };
  };
  const planned = await indexed();
  const chats = `Chats don't look into ${INBOX}/. They find this once it is in the wiki.`;
  const toInbox = !inbox ? undefined : other ? `This brain ${other}, so its pages go to ${INBOX}/. ${chats}` : `${chats} With "learn: wiki" in the header of BRAIN.md, /learn writes there itself.`;
  const notes = [
    brains.unknown.length > 0 && `No second brain${called(brains.unknown)} can be used.`,
    planned && `Its line in the index${planned.below && `, below "${planned.below}"`}: ${planned.added.text.split('\n').at(-1)?.replace(LIST_MARK, '')}`,
    toInbox,
    afterText !== plain && `It gets the tag #${tag}, which keeps it in your network, because this chat can hold notes that stay there.`,
    secrets > 0 && `${plural(secrets, 'value')} that looked like a secret ${secrets === 1 ? 'is' : 'are'} masked.`,
  ].filter((n): n is string => Boolean(n));

  const sum = proposeChange(change, env, Infinity);
  env.update({ title: `Save ${change.label}` });
  // without a choice for Auto, the card also stays open when the user switches Auto on
  const d = await env.ask({ type: 'edit', path: change.label, isNew: !before, added: sum.added, removed: sum.removed, diff: sum.preview, notes });
  if (d.choice === 'stop') return stopped();
  if (d.choice !== 'apply') return { content: 'The user rejected the page. Nothing was saved. You can only save it when the user sends /learn: if they want it in another way, say that they can send /learn with what should be different.', state: 'rejected', meta: 'not saved', endTurn: true };

  // the card can have been open for long: the brain can be out of reach by now, and its index can have changed
  await brains.look();
  const away = lost(brain.name);
  if (away) return away;
  const unsaved = planned && (await settleUnsaved({ abs: index, rel: place.show(index), label: place.label(index) }, env));
  if (unsaved) return unsaved;
  const entry = await indexed();
  const done = await writeChange(change, 'Call save_page again.', env, entry && { path: index, ...entry.added });
  if ('state' in done) return done;
  if (entry) {
    await writeFile(index, entry.after).catch(async (e: unknown) => {
      // nobody would find a page without its line, and the index can be half written
      await Promise.allSettled([unlink(file), writeFile(index, entry.old)]);
      throw e;
    });
  }
  await brains.pass(file, afterText); // the chat has the text of this note, so it counts as read
  return { content: `Saved as ${change.rel}${entry ? ', with its line in the index' : ''}.${inbox ? ` ${chats}` : ''} When the user wants to add something and you can't change files, say that they can send /learn with it.`, state: 'done', meta: sum.meta, checkpoint: done.checkpoint, endTurn: true };
}
