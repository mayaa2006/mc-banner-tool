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

// Short names from before Java 1.20.5. Flow and Guster did not exist yet.
const OLD: Record<string, string> = {
  border: 'bo', bricks: 'bri', circle: 'mc', creeper: 'cre', cross: 'cr', curly_border: 'cbo', diagonal_left: 'ld', diagonal_right: 'rud',
  diagonal_up_left: 'lud', diagonal_up_right: 'rd', flower: 'flo', globe: 'glb', gradient: 'gra', gradient_up: 'gru', half_horizontal: 'hh',
  half_horizontal_bottom: 'hhb', half_vertical: 'vh', half_vertical_right: 'vhr', mojang: 'moj', piglin: 'pig', rhombus: 'mr', skull: 'sku',
  small_stripes: 'ss', square_bottom_left: 'bl', square_bottom_right: 'br', square_top_left: 'tl', square_top_right: 'tr', straight_cross: 'sc',
  stripe_bottom: 'bs', stripe_center: 'cs', stripe_downleft: 'dls', stripe_downright: 'drs', stripe_left: 'ls', stripe_middle: 'ms',
  stripe_right: 'rs', stripe_top: 'ts', triangle_bottom: 'bt', triangle_top: 'tt', triangles_bottom: 'bts', triangles_top: 'tts',
};
/** For Java 1.20.4 and earlier; null if the banner uses a pattern from later. */
export function oldGiveCommand(set: PatternSet, b: Banner): string | null {
  const codes = b.layers.map((l) => OLD[set.patterns[l.pattern].id]);
  if (codes.some((c) => !c)) return null;
  return `/give @p ${DYES[b.base].id}_banner{BlockEntityTag:{Patterns:[${codes.map((c, i) => `{Pattern:"${c}",Color:${b.layers[i].color}}`).join(',')}]}}`;
}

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
