/** Which effect's zone is being placed on the canvas (one at a time). */
import type { FxLayer } from '../fx/types';
import { DEFAULT_ZONE } from '../fx/zone';
import { store } from './state';

let current: string | null = null;

/** The effect whose circle is on the canvas now, or null. */
export function zoneLayer(): FxLayer | null {
  if (!current) return null;
  for (const g of store.project.fx.groups) for (const l of g.layers) if (l.id === current) return l.zone ? l : null;
  return null;
}

/** Put an effect's circle on the canvas (giving it one if it has none), or take it off with null. */
export function editZone(layer: FxLayer | null): void {
  if (layer && !layer.zone) layer.zone = { ...DEFAULT_ZONE };
  current = layer?.id ?? null;
  if (layer && store.bypassFx) { store.bypassFx = false; store.emit('bypass'); } // "Show original" would hide what the zone does
  store.emit('zone:edit');
}
