import type { Banner, PatternSet } from './banner.ts';
import { DYES } from './color.ts';

export interface Step { text: string; item: string | null }

export function loomSteps(set: PatternSet, b: Banner): Step[] {
  return b.layers.map((l) => {
    const p = set.patterns[l.pattern];
    return { text: `${DYES[l.color].name} ${p.name}`, item: p.item };
  });
}

const layers = (set: PatternSet, b: Banner) =>
  b.layers.map((l) => `{pattern:${set.patterns[l.pattern].id},color:${DYES[l.color].id}}`).join(',');

/** Works in Java 1.20.5 and later. Usually past the 256 characters chat accepts, so it needs a command block. */
export const giveCommand = (set: PatternSet, b: Banner) =>
  `/give @p ${DYES[b.base].id}_banner[banner_patterns=[${layers(set, b)}]]`;

/** Hangs the whole design on a wall: stand facing north, with the wall one block in front of the banners. */
export function placeCommands(set: PatternSet, banners: Banner[], cols: number): string[] {
  const rows = Math.ceil(banners.length / cols);
  return banners.map((b, i) => {
    // A wall banner hangs from its block down into the one below, so rows are two blocks apart.
    const x = (i % cols) - Math.floor((cols - 1) / 2), y = 1 + (rows - 1 - Math.floor(i / cols)) * 2;
    return `/setblock ~${x || ''} ~${y} ~-2 ${DYES[b.base].id}_wall_banner[facing=south]{patterns:[${layers(set, b)}]}`;
  });
}

export function shoppingList(set: PatternSet, banners: Banner[]) {
  const dyes = new Map<string, number>(), blank = new Map<string, number>(), items = new Set<string>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const b of banners) {
    inc(blank, `${DYES[b.base].name} Banner`);
    for (const l of b.layers) {
      inc(dyes, `${DYES[l.color].name} Dye`);
      const item = set.patterns[l.pattern].item;
      if (item) items.add(item);
    }
  }
  const list = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  return { banners: list(blank), dyes: list(dyes), items: [...items] };
}
