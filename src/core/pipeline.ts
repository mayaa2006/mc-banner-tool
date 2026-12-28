import { wallSize, type PatternSet } from './banner.ts';
import { simplify, type Picture } from './simplify.ts';
import { matchDyes, recolor, splitTarget, wallTarget, type TargetOptions } from './target.ts';

/** Longest side a picture should be reduced to before simplifying. */
export const WORK_SIZE = 800;

/** Everything before the pattern search: picture, to vector shapes, to dye colours, to one target per banner. */
export function plan(
  set: PatternSet, img: Picture, cols: number, rows: number, detail: number, opt: TargetOptions,
  /** Dye picked by hand for a colour, by swatch number. */
  dyes: Record<number, number> = {},
) {
  const { w, h } = wallSize(cols, rows);
  const vector = simplify(img, detail, Math.max(1, Math.sqrt((img.width * img.height) / (w * h))));
  const { swatches, of } = matchDyes(vector, set);
  swatches.forEach((s, i) => { s.dye = dyes[i] ?? s.dye; });
  const wall = wallTarget(recolor(vector, of, swatches, set), cols, rows, opt);
  return { vector, swatches, wall, targets: splitTarget(wall, cols, rows, set) };
}
