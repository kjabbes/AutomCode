import path from 'node:path';
import { Unreadable } from './text';
import { attr, childrenOf, type El, parseXml } from './xml';
import { Zip } from './zip';

export interface Link {
  /** what it leads to, in one word: styles, worksheet, slide, comments */
  type: string;
  path: string;
}

/** An Office document: parts in a ZIP that point to each other. */
export class OfficeFile {
  private readonly zip: Zip;
  /** the part with the document itself */
  readonly main: string;

  constructor(data: Buffer) {
    this.zip = new Zip(data);
    const main = this.links('').find((l) => l.type === 'officeDocument');
    if (!main) throw new Unreadable();
    this.main = main.path;
  }

  text(part: string): string | undefined {
    return this.zip.read(part);
  }

  /** The root element of a part. Undefined when the document has no such part. */
  xml(part: string | undefined): El | undefined {
    const text = part === undefined ? undefined : this.text(part);
    return text === undefined ? undefined : parseXml(text);
  }

  /** The parts that a part points to, with the id by which it names them. */
  links(from: string): (Link & { id: string })[] {
    const { dir, base } = path.posix.parse(from);
    return childrenOf(this.xml(path.posix.join(dir, '_rels', `${base}.rels`)), 'Relationship').map((r) => ({
      id: attr(r, 'Id') ?? '',
      type: (attr(r, 'Type') ?? '').split('/').pop() ?? '',
      path: path.posix.resolve('/', dir, attr(r, 'Target') ?? ''),
    }));
  }

  /** The first part of a type that the document points to. */
  part(type: string, from = this.main): El | undefined {
    return this.xml(this.links(from).find((l) => l.type === type)?.path);
  }
}
