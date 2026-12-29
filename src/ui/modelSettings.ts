import * as vscode from 'vscode';
import { sameModel } from '../providers/types';
import { readSettings } from '../settings';
import { type Mode, MODE_LABEL, MODES } from '../shared/protocol';

/** What can have a model of its own: the default (automcode.model), each mode and the summaries (automcode.models). */
export type Slot = 'default' | Mode | 'summary';
export const SLOTS: readonly Slot[] = ['default', ...MODES, 'summary'];
export const SLOT_LABEL: Record<Slot, string> = { default: 'Default', ...MODE_LABEL, summary: 'Summaries' };

export const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('automcode');

/** The user's settings and the workspace's. A value in the workspace wins. */
const PLACES = ['workspaceValue', 'globalValue'] as const;
type Place = (typeof PLACES)[number];
const targetOf = (place: Place): vscode.ConfigurationTarget => (place === 'workspaceValue' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);

function valueAt(slot: Slot, place: Place): unknown {
  const c = config();
  return slot === 'default' ? c.inspect('model')?.[place] : c.inspect<Record<string, unknown>>('models')?.[place]?.[slot];
}

/** One slot in one place; without a value its key goes. */
export interface Change {
  slot: Slot;
  place: Place;
  value?: string;
}

/** Every model or server that automcode.model and automcode.models name, in both places. */
export function references(): (Change & { value: string })[] {
  return SLOTS.flatMap((slot) =>
    PLACES.flatMap((place) => {
      const value = valueAt(slot, place);
      return typeof value === 'string' && value.trim() ? [{ slot, place, value: value.trim() }] : [];
    }),
  );
}

export async function writeModels(changes: readonly Change[]): Promise<void> {
  for (const place of PLACES) {
    const here = changes.filter((x) => x.place === place);
    const main = here.find((x) => x.slot === 'default');
    if (main) await config().update('model', main.value, targetOf(place));
    const rest = here.filter((x) => x.slot !== 'default');
    if (rest.length === 0) continue;
    const models = { ...config().inspect<Record<string, unknown>>('models')?.[place], ...Object.fromEntries(rest.map((x) => [x.slot, x.value])) };
    const kept = Object.entries(models).filter(([, value]) => value !== undefined);
    await config().update('models', kept.length > 0 ? Object.fromEntries(kept) : undefined, targetOf(place));
  }
}

/** A model for a slot, written where it counts: in the workspace when that has a value of its own. */
export const setModel = (slot: Slot, value: string): Change => ({ slot, place: valueAt(slot, 'workspaceValue') !== undefined ? 'workspaceValue' : 'globalValue', value });

/** No model of its own: the key goes in both places, because the other one would count then. */
export const unsetModel = (slot: Slot): Change[] => PLACES.filter((place) => valueAt(slot, place) !== undefined).map((place) => ({ slot, place }));

/** Puts models on automcode.hiddenModels, and takes others off. */
export async function writeHidden(hide: readonly string[], show: readonly string[]): Promise<void> {
  const others = readSettings().hiddenModels.filter((m) => ![...hide, ...show].some((x) => sameModel(m, x)));
  const next = [...others, ...hide];
  await config().update('hiddenModels', next.length > 0 ? next : undefined, vscode.ConfigurationTarget.Global);
}
