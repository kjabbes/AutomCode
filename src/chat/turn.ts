import type { ModeText } from '../agent/prompts';
import type { BrainGate } from '../brains/gate';
import type { Skill } from '../skills/library';
import type { Route } from './models';

/**
 * What one turn has found out so far, and what the user said no to in it. Each turn starts with a new one, so
 * nothing has to be set back. The latest one stays until then: the context line and the notes about the tools look
 * at it between two turns too. Like Chat it only holds the data; what happens with it is in session.ts.
 */
export class Turn {
  /** the server and model that answer */
  route?: Route;
  /** the instructions of the mode, from the skills folder; undefined for the ones AutomCode comes with */
  modeText?: ModeText;
  /** the mode's commands, in front of the latest question; empty when it has none, or no tools */
  commands = '';
  /** the same for /learn. While it isn't empty, the model has save_page, and else never */
  learn = '';
  /** the skills the model may use: the ones this chat called with /name */
  catalog: Skill[] = [];
  /** where the skills are, for the model */
  skillPlaces?: string;
  /** the second brains, as the model may read them; missing when the tools are off */
  brains?: BrainGate;
  /** the message names a second brain */
  namesBrain = false;
  /** the pins and the project notes, within `room` characters. `key` names the place they were made for */
  context?: { key: string; room: number; focus?: string; memory?: string };
  /** the folders the user denied: no second card about them */
  readonly denied: string[] = [];
  /** the computers the user said no to, in small letters */
  readonly refused = new Set<string>();
  /**
   * The scanned pages that couldn't be read, by what is in their file, how many of them one after the other, and
   * whether one was read. `over` says why no other page is read; empty after "Answer now".
   */
  readonly scans: { readonly failed: Map<string, Set<number>>; inRow: number; any: boolean; over?: string } = { failed: new Map(), inRow: 0, any: false };
  /** a reply failed because its server didn't answer: look again once the turn is over */
  lostServer = false;
}
