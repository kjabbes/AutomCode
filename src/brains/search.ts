/**
 * Which pages share words with a message: BM25 in memory, so no model is asked and nothing is indexed on
 * disk. How the numbers in here were found is in HISTORY.md, "Second brains".
 */

/** Words that say nothing about a topic. Notes are often in the user's own language, so German ones are in here too. */
const FILLER = new Set(
  (
    'the and for from with into about this that these those there here what which who whom whose where when why how did does done are was were been being ' +
    'can could should would will shall may might must have has had not but you your our their its his her him she they them than then also just only some any ' +
    'all each every more most much many very too out off over under again want wants need needs make makes made use used using get gets got give gives let like ' +
    'yes now please long ' +
    'der die das den dem des ein eine einen einem einer eines und oder aber wenn dann denn ist sind war waren wird werden wurde wurden kann können konnte soll ' +
    'sollen sollte muss müssen darf dürfen hat haben hatte mit von vom für auf aus bei beim als auch nicht kein keine keinen nach über unter zwischen durch ' +
    'ohne gegen seit dass damit noch nur mehr sehr sich sie ihr ihre ihren sein seine wie was wer wen wem wann warum wieso wozu welche welcher welches welchen ' +
    'gibt gab geht ich mich mir mein meine meinen wir uns unser unsere dich dir dein deine man hier dort dies diese dieser dieses diesen zum zur mache machen ' +
    'macht viel viele alle alles schon mach jetzt bitte lange'
  ).split(' '),
);

/** The most lines a message gets. */
const MAX_HITS = 8;
/** With a pasted block in the message, the lines for its own words, and for the block. */
const MAX_OWN = 5;
const MAX_PASTED = 3;
/**
 * A page needs this share of what one would get that is full of all the words. A small brain knows few of the
 * words that people use, so there less is enough: the share grows with the number of pages, up to this many.
 */
const MIN_SHARE = 0.2;
const MANY_PAGES = 200;
/** Of a long message, the first words of this many different ones count. */
const MAX_WORDS = 300;
/** The words of the message before count a quarter, so "and how often?" still finds the page. Of a long one, only the first. */
const BEFORE_WEIGHT = 0.25;
const MAX_BEFORE = 40;
/** A word of this length also counts inside a longer one: "backup" in "backups" and in "Backupplan". */
const PART_LENGTH = 5;

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How often each word stands in a text, added to what was counted before. In a heading, a word counts several times. */
export function countWords(text: string, times = 1, counted: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const counts = new Map(counted);
  for (const w of wordsIn(text)) counts.set(w, (counts.get(w) ?? 0) + times);
  return counts;
}

/** The words of a message that can say something about its topic, each once. */
function topicWords(text: string, max: number): string[] {
  return [...new Set(wordsIn(text))].filter((w) => w.length >= 3 && !FILLER.has(w)).slice(0, max);
}

/**
 * How well two titles fit each other, from 0 to 1. They have to share more than half of the words of the shorter one:
 * "Backup of the NAS" and "NAS backups" can mean one page, "Docker volumes" and "Docker networks" don't.
 */
export function likeness(a: string, b: string): number {
  const [few, many] = [topicWords(a, MAX_WORDS), topicWords(b, MAX_WORDS)].sort((x, y) => x.length - y.length);
  const same = (x: string, y: string): boolean => x === y || (Math.min(x.length, y.length) >= PART_LENGTH && (x.includes(y) || y.includes(x)));
  const shared = few.filter((w) => many.some((m) => same(w, m))).length;
  return shared * 2 > few.length ? shared / many.length : 0;
}

/** Whether a heading has no word that isn't in the title: "Backups of my NAS" above "NAS backups". A number always counts. */
export function saysNoMore(heading: string, title: string): boolean {
  const known = new Set(wordsIn(title));
  return wordsIn(heading).every((w) => known.has(w) || FILLER.has(w) || /^\D{1,2}$/.test(w));
}

export interface Hit<P> {
  page: P;
  /** the words of the message that led to it, the one that counts most first */
  words: string[];
}

export class WordSearch<P extends { words: ReadonlyMap<string, number> }> {
  /** the pages of each word, and how often it stands there */
  private readonly where = new Map<string, [page: number, times: number][]>();
  /** every word on a line of its own: one search in this text finds all words that contain another */
  private readonly vocabulary: string;
  /** the length of each page, measured against the average */
  private readonly lengths: number[];

  constructor(private readonly pages: readonly P[]) {
    const lengths = pages.map((page, i) => {
      let length = 0;
      for (const [word, times] of page.words) {
        length += times;
        const list = this.where.get(word);
        if (list) list.push([i, times]);
        else this.where.set(word, [[i, times]]);
      }
      return length;
    });
    const average = lengths.reduce((a, b) => a + b, 0) / pages.length || 1;
    this.lengths = lengths.map((n) => n / average);
    this.vocabulary = `\n${[...this.where.keys()].join('\n')}\n`;
  }

  /** The pages that have a word, and how often. */
  private pagesWith(word: string): Map<number, number> {
    const found = new Map<number, number>();
    const add = (known: string): void => {
      for (const [i, times] of this.where.get(known) ?? []) found.set(i, (found.get(i) ?? 0) + times);
    };
    if (word.length < PART_LENGTH) {
      add(word);
      return found;
    }
    for (let at = this.vocabulary.indexOf(word); at >= 0; ) {
      const end = this.vocabulary.indexOf('\n', at);
      add(this.vocabulary.slice(this.vocabulary.lastIndexOf('\n', at) + 1, end));
      at = this.vocabulary.indexOf(word, end);
    }
    return found;
  }

  /** The pages for these words, the best first, without the weak ones. */
  private rank(query: ReadonlyMap<string, number>, may: (page: P) => boolean): Hit<P>[] {
    const n = this.pages.length;
    const found = new Map<number, { score: number; words: [word: string, part: number][] }>();
    /** what a page would get that is full of all the words */
    let most = 0;
    for (const [word, weight] of query) {
      const pages = this.pagesWith(word);
      const rarity = weight * Math.log(1 + (n - pages.size + 0.5) / (pages.size + 0.5));
      most += rarity * 2.2;
      for (const [i, times] of pages) {
        if (!may(this.pages[i])) continue;
        const part = (rarity * times * 2.2) / (times + 1.2 * (0.25 + 0.75 * this.lengths[i]));
        const hit = found.get(i) ?? { score: 0, words: [] };
        hit.score += part;
        hit.words.push([word, part]);
        found.set(i, hit);
      }
    }
    const list = [...found].sort(([, a], [, b]) => b.score - a.score);
    const best = list[0]?.[1].score ?? 0;
    const share = MIN_SHARE * Math.min(1, Math.log(n + 1) / Math.log(MANY_PAGES));
    // as much as one word can give that no other page has is enough, however long the message is
    const oneRareWord = 0.9 * 2.2 * Math.log(1 + (n - 0.5) / 1.5);
    return list
      .filter(([, { score }]) => score >= best / 2 && (score >= share * most || score >= oneRareWord))
      .map(([i, { words }]) => ({ page: this.pages[i], words: words.sort((a, b) => b[1] - a[1]).map(([w]) => w) }));
  }

  /**
   * The pages that share words with a message, the best first. `before`: the message before it. `may`: which
   * pages count. A pasted code block is searched on its own, because its words would outweigh the question.
   */
  find(message: string, before = '', may: (page: P) => boolean = () => true): Hit<P>[] {
    if (this.pages.length === 0) return [];
    const block = /```[\s\S]*?(?:```|$)/g;
    const pasted = (message.match(block) ?? []).join('\n');
    const query = new Map(topicWords(before.replace(block, ' '), MAX_BEFORE).map((w) => [w, BEFORE_WEIGHT]));
    for (const w of topicWords(message.replace(block, ' '), MAX_WORDS)) query.set(w, 1);
    const own = this.rank(query, may).slice(0, MAX_HITS);
    if (!pasted) return own;
    const other = this.rank(new Map(topicWords(pasted, MAX_WORDS).map((w) => [w, 1])), may);
    const extra = other.filter((h) => !own.some((o) => o.page === h.page)).slice(0, MAX_PASTED);
    return [...own.slice(0, extra.length > 0 ? MAX_OWN : MAX_HITS), ...extra];
  }
}
