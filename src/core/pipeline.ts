import { wallSize, type Access, type Banner, type PatternSet } from './banner.ts';
import { EFFORT, fitBanner, lookOf, matchSeams, shareDesigns, type FitOptions, type Fitted } from './fit.ts';
import { likeness } from './likeness.ts';
import { simplify, type Picture, type VectorImage } from './simplify.ts';
import { AS_IS, copyCell, makeSource, matchDyes, recolor, splitTarget, wallTarget, type FitMode, type Placement, type Source, type Swatch, type Target, type TargetOptions, type WallTarget } from './target.ts';

/** Longest side a picture should be reduced to before simplifying. */
export const WORK_SIZE = 800;

export interface Plan { vector: VectorImage; swatches: Swatch[]; source: Source; wall: WallTarget; targets: Target[] }

/** Everything before the pattern search: picture, to vector shapes, to dye colours, to a first goal. */
export function plan(
  set: PatternSet, img: Picture, cols: number, rows: number, detail: number, opt: TargetOptions,
  /** Dye picked by hand for a colour, by swatch number. */
  dyes: Record<number, number> = {},
): Plan {
  const { w, h } = wallSize(cols, rows);
  const vector = simplify(img, detail, Math.max(1, Math.sqrt((img.width * img.height) / (w * h))));
  const { swatches, of } = matchDyes(vector, set);
  swatches.forEach((s, i) => { s.dye = dyes[i] ?? s.dye; });
  const source = makeSource(recolor(vector, of, swatches, set), img, cols, rows, opt);
  const wall = wallTarget(source, cols, rows, opt.mode);
  return { vector, swatches, source, wall, targets: splitTarget(wall, cols, rows, set) };
}

export interface Choice { at: Placement; budget: number; score: number }
export interface Wanted { cols: number; rows: number; mode: FitMode; maxLayers: number; access: Access; lines: number; effort: 'fast' | 'normal' | 'best' }

/** Work a worker can do. */
export type Task =
  | { kind: 'probe'; source: Source; choices: Omit<Choice, 'score'>[]; want: Wanted; careful?: boolean }
  | { kind: 'fit'; target: Target; options: FitOptions };

export function perform(set: PatternSet, t: Task, onProgress?: (p: number) => void): Choice[] | Fitted[] {
  if (t.kind === 'fit') return fitBanner(set, t.target, t.options, onProgress);
  const { cols, rows, mode, maxLayers, access, lines } = t.want;
  return t.choices.map((c) => {
    const wall = wallTarget(t.source, cols, rows, mode, c.at, c.budget);
    const banners = splitTarget(wall, cols, rows, set).map((g) => fitBanner(set, g, { maxLayers, access, lines, keep: 1, ...(t.careful ? EFFORT.trial : EFFORT.probe) })[0]);
    return { ...c, score: worth(set, wall, banners, cols, c.at) };
  });
}

/** Likeness, less a little for bending the picture or leaving bare edges. */
function worth(set: PatternSet, wall: WallTarget, banners: Banner[], cols: number, p: Placement) {
  const bend = Math.abs(p.zx - p.zy) + 1.5 * (Math.abs(p.bx) + Math.abs(p.by)) + 0.5 * (Math.abs(p.dx) + Math.abs(p.dy)) + Math.max(0, p.zx) + Math.max(0, p.zy);
  return likeness(set, wall, banners, cols) - 0.08 * bend - 0.5 * wall.lost - 4 * wall.cut;
}

const EFFORTS = { fast: { probes: 64, trials: 4, finals: 2 }, normal: { probes: 192, trials: 9, finals: 3 }, best: { probes: 512, trials: 32, finals: 5 } };
/** Furthest each nudge may go. The whole picture stays in view, give or take a thin edge. */
const REACH: Placement = { dx: 0.05, dy: 0.05, zx: 0.04, zy: 0.04, bx: 0.06, by: 0.06 };
/** Shapes to keep per banner: more layers can draw more of them. */
const budgets = (layers: number) => [0.5, 0.67, 0.84, 1.17].map((k) => Math.max(2, Math.round(k * layers)));

export interface Solved { banners: Fitted[]; wall: WallTarget; targets: Target[]; likeness: number; at: Placement; budget: number }

/**
 * The whole search. Tries many ways to place the picture and how many shapes to keep, finishes
 * the most promising few, and returns them with the most picture-like first.
 * @param run does one task, typically in a worker
 */
export async function solve(
  set: PatternSet, source: Source, want: Wanted, workers: number,
  run: (t: Task, onProgress?: (p: number) => void) => Promise<Choice[] | Fitted[]>, onProgress: (p: number) => void = () => {},
): Promise<Solved[]> {
  const { cols, rows, mode, maxLayers, access, lines } = want, { probes, trials, finals } = EFFORTS[want.effort];
  let seed = 11;
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const nudge = (from: Placement, size: number) => {
    const out = { ...from };
    for (const k of Object.keys(REACH) as (keyof Placement)[]) out[k] = Math.max(-REACH[k], Math.min(REACH[k], from[k] + rand() * REACH[k] * size));
    return out;
  };
  const probe = async (choices: Omit<Choice, 'score'>[], from: number, to: number, careful = false) => {
    const size = careful ? 1 : Math.max(1, Math.ceil(choices.length / (workers * 4))), parts = [];
    let done = 0;
    for (let i = 0; i < choices.length; i += size) parts.push(run({ kind: 'probe', source, choices: choices.slice(i, i + size), want, careful }).then((r) => {
      done += size; onProgress(from + (to - from) * Math.min(1, done / choices.length));
      return r as Choice[];
    }));
    return (await Promise.all(parts)).flat();
  };
  const wide = budgets(maxLayers).flatMap((budget) => Array.from({ length: probes / 8 }, (_, i) => ({ at: i ? nudge(AS_IS, 1) : AS_IS, budget })));
  let all = await probe(wide, 0, 0.2);
  const top = () => all.sort((a, b) => b.score - a.score);
  // Then look closer around the leaders.
  for (const [k, size] of [[0, 0.35], [1, 0.15]]) {
    const leaders = top().slice(0, 8);
    all = all.concat(await probe(Array.from({ length: probes / 4 }, (_, i) => ({ at: nudge(leaders[i % 8].at, size), budget: leaders[i % 8].budget })), 0.2 + k * 0.05, 0.25 + k * 0.05));
  }
  const far = (a: Choice, b: Choice) => (Object.keys(REACH) as (keyof Placement)[]).some((k) => Math.abs(a.at[k] - b.at[k]) > REACH[k] * 0.3);
  const distinct = (list: Choice[], n: number) => {
    const out: Choice[] = [];
    for (const c of list) if (out.length < n && out.every((p) => far(p, c))) out.push(c);
    return out;
  };
  // Quick guesses are rough, so give the best few different placements a proper trial, then finish the winners.
  const tried = await probe(distinct(top(), trials), 0.3, 0.5, true);
  const picks = distinct(tried.sort((a, b) => b.score - a.score), finals);
  const VARIANTS = 2, part = new Array(picks.length * VARIANTS * cols * rows).fill(0);
  const options: FitOptions = { maxLayers, access, lines, keep: 12, ...EFFORT[want.effort] };
  const finished = await Promise.all(picks.map(async (c, n) => {
    // A plain banner is best with few shapes, a busy one with more: try both and let each choose.
    const tries = await Promise.all([c.budget, c.budget + Math.max(2, Math.round(maxLayers / 3))].map(async (budget, k) => {
      const wall = wallTarget(source, cols, rows, mode, c.at, budget), targets = splitTarget(wall, cols, rows, set);
      const fits = await Promise.all(targets.map((target, i) => run({ kind: 'fit', target, options }, (p) => {
        part[(n * VARIANTS + k) * targets.length + i] = p;
        onProgress(0.5 + (0.5 * part.reduce((a, b) => a + b, 0)) / part.length);
      }) as Promise<Fitted[]>));
      return { wall, targets, fits, looks: fits.map((f, i) => lookOf(set, targets[i], f[0])) };
    }));
    const from = tries[0].looks.map((a, i) => (tries[1].looks[i] > a ? tries[1] : tries[0]));
    const wall = from.every((f) => f === tries[1]) ? tries[1].wall : tries[0].wall;
    from.forEach((f, i) => { if (f.wall !== wall) copyCell(f.wall, wall, i, cols); });
    const targets = from.map((f, i) => f.targets[i]);
    const banners = matchSeams(set, targets, shareDesigns(set, targets, from.map((f, i) => f.fits[i]), lines), cols);
    return { banners, wall, targets, likeness: likeness(set, wall, banners, cols), at: c.at, budget: c.budget, worth: worth(set, wall, banners, cols, c.at) };
  }));
  onProgress(1);
  return finished.sort((a, b) => b.worth - a.worth);
}
