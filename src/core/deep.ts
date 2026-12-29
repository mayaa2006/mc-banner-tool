import { BH, BW, PX, type Banner, type PatternSet } from './banner.ts';
import { rgbToLab } from './color.ts';
import { WASM } from './deep.wasm.ts';
import type { Picture } from './simplify.ts';

/**
 * A long search for one banner. Unlike the quick search it has no simplified goal: every pixel
 * and outline is compared with the real picture, shrunk to the size of a banner. deep.c does the work.
 */
export interface View {
  dx: number; dy: number; zx: number; zy: number; lab: Float32Array;
  /** How much each pixel matters. */
  heed?: Float32Array;
  /** The same, but used as is: for goals drawn by hand. */
  exact?: Float32Array;
  /** Handicap for this view, 0 for none. */
  handicap?: number;
}
export interface DeepOptions {
  maxLayers: number;
  /** Pattern numbers that may be used. */
  allowed: number[];
  /** Dyes that may be used; all when left out. */
  dyes?: number[];
  /** Weight of outlines against plain colour. */
  lines: number;
  steps: number;
  seed: number;
  start?: Banner;
  view?: number;
  /** Two banners to splice and use as the start. */
  parents?: [DeepResult, DeepResult];
  /** Starting and final temperature. */
  hot?: number;
  cold?: number;
}
export interface DeepResult { banner: Banner; loss: number; view: number }

/** The picture as a banner-sized Lab image, keeping the main colour of each pixel, for a few tiny shifts and zooms. */
export function deepViews(img: Picture, reach = 0.02): View[] {
  const { width: W, height: H, data } = img, lab = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const a = data[i * 4 + 3] / 255, c = (k: number) => data[i * 4 + k] * a + 255 * (1 - a);
    rgbToLab(c(0), c(1), c(2), lab, i * 3);
  }
  const out: View[] = [], S = 6;
  for (const zy of [0, -reach, reach]) for (const zx of [0, -reach, reach]) for (const dy of [0, -reach, reach]) for (const dx of [0, -reach, reach]) {
    const o = new Float32Array(PX * 3), cell = new Float32Array(S * S * 3);
    for (let p = 0; p < PX; p++) {
      for (let k = 0; k < S * S; k++) {
        const x = (p % BW) * S + (k % S), y = ((p / BW) | 0) * S + ((k / S) | 0);
        const u = ((x + 0.5) / (BW * S) - 0.5) / (1 + zx) + 0.5 - dx, v = ((y + 0.5) / (BH * S) - 0.5) / (1 + zy) + 0.5 - dy;
        const s = (Math.max(0, Math.min(H - 1, (v * H) | 0)) * W + Math.max(0, Math.min(W - 1, (u * W) | 0))) * 3;
        for (let c = 0; c < 3; c++) cell[k * 3 + c] = lab[s + c];
      }
      main(cell, o, p * 3);
    }
    out.push({ dx, dy, zx, zy, lab: o });
  }
  return out;
}

/** Repaints the views in dyes, so a grey halfway between two colours is a miss, not a compromise. */
export function dyeViews(set: PatternSet, views: View[], swatches: { lab: ArrayLike<number>; dye: number }[], rare = 1): View[] {
  const flat = set.baseLab.map((l) => [0, 1, 2].map((c) => { let t = 0; for (let i = 0; i < PX; i++) t += l[i * 3 + c] / PX; return t; }));
  return views.map((v) => {
    const lab = new Float32Array(PX * 3), dyes = new Uint8Array(PX), count = new Float32Array(16);
    for (let i = 0; i < PX; i++) {
      let near = Infinity, dye = 0;
      for (const s of swatches) {
        const e = (s.lab[0] - v.lab[i * 3]) ** 2 + (s.lab[1] - v.lab[i * 3 + 1]) ** 2 + (s.lab[2] - v.lab[i * 3 + 2]) ** 2;
        if (e < near) { near = e; dye = s.dye; }
      }
      lab.set(flat[dye], i * 3);
      dyes[i] = dye;
      count[dye]++;
    }
    // A red sun a few pixels wide says more about a picture than as many pixels of background.
    return { ...v, lab, heed: Float32Array.from(dyes, (d) => (PX / Math.max(count[d], 6)) ** rare) };
  });
}

/** A goal drawn by hand: 20x40 RGBA, where opacity says how much each pixel matters. */
export function drawnView(set: PatternSet, rgba: ArrayLike<number>, handicap = 0): { view: View; dyes: number[] } {
  const flat = set.baseLab.map((l) => [0, 1, 2].map((c) => { let t = 0; for (let i = 0; i < PX; i++) t += l[i * 3 + c] / PX; return t; }));
  const lab = new Float32Array(PX * 3), exact = new Float32Array(PX), one = [0, 0, 0], used = new Set<number>();
  for (let i = 0; i < PX; i++) {
    rgbToLab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], one);
    const far = flat.map((f) => (f[0] - one[0]) ** 2 + (f[1] - one[1]) ** 2 + (f[2] - one[2]) ** 2), dye = far.indexOf(Math.min(...far));
    lab.set(flat[dye], i * 3);
    exact[i] = rgba[i * 4 + 3] / 255 + 0.002;
    used.add(dye);
  }
  return { view: { dx: 0, dy: 0, zx: 0, zy: 0, lab, exact, handicap }, dyes: [...used] };
}

/** The commonest colour in a pixel's patch. A plain average would turn thin lines and borders to mud. */
function main(cell: Float32Array, out: Float32Array, at: number): void {
  let best = -1, from = 0;
  for (let i = 0; i < cell.length; i += 3) {
    let n = 0;
    for (let j = 0; j < cell.length; j += 3) n += Math.exp(-((cell[i] - cell[j]) ** 2 + (cell[i + 1] - cell[j + 1]) ** 2 + (cell[i + 2] - cell[j + 2]) ** 2) / 0.02);
    if (n > best) { best = n; from = i; }
  }
  let t = 0;
  const m = [0, 0, 0];
  for (let j = 0; j < cell.length; j += 3) {
    const g = Math.exp(-((cell[from] - cell[j]) ** 2 + (cell[from + 1] - cell[j + 1]) ** 2 + (cell[from + 2] - cell[j + 2]) ** 2) / 0.02);
    t += g;
    for (let c = 0; c < 3; c++) m[c] += g * cell[j + c];
  }
  for (let c = 0; c < 3; c++) out[at + c] = m[c] / t;
}

/** How much each pixel counts: half shared evenly, half to figures and rare colours. */
function weigh({ lab, heed, exact }: View, asked?: Float32Array): Float32Array {
  if (exact) { const t = exact.reduce((a, b) => a + b, 0); return exact.map((x) => x / t); }
  const wide = lab.slice(), out = new Float32Array(PX);
  for (let k = 0; k < 6; k++) smooth(wide);
  let sum = 0;
  for (let i = 0; i < PX; i++) {
    out[i] = (0.2 + Math.min(0.4, Math.hypot(lab[i * 3] - wide[i * 3], lab[i * 3 + 1] - wide[i * 3 + 1], lab[i * 3 + 2] - wide[i * 3 + 2]))) * (heed?.[i] ?? 1) * (asked?.[i] ?? 1);
    sum += out[i];
  }
  return out.map((x) => 0.5 / PX + (0.5 * x) / sum);
}

const buf = new Float32Array(PX * 3);
/** A 1-2-1 blur both ways, in place. */
function smooth(a: Float32Array): void {
  for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) for (let c = 0; c < 3; c++) {
    const o = (y * BW + x) * 3 + c;
    buf[o] = 0.5 * a[o] + 0.25 * (a[x ? o - 3 : o] + a[x < BW - 1 ? o + 3 : o]);
  }
  const R = BW * 3, last = PX * 3 - R;
  for (let o = 0; o < PX * 3; o++) a[o] = 0.5 * buf[o] + 0.25 * (buf[o >= R ? o - R : o] + buf[o < last ? o + R : o]);
}

const N = 48;

/** Sets up the compiled search for a picture. Each call to the result is one full attempt. */
export function deepSearch(set: PatternSet, views: View[], heed?: Float32Array): (o: DeepOptions) => DeepResult {
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0)))).exports as Record<string, any>;
  const floats = (p: string, n: number) => new Float32Array(wasm.memory.buffer, wasm[p](), n), ints = (p: string, n: number) => new Int32Array(wasm.memory.buffer, wasm[p](), n);
  // Pixels take four numbers each in there, the last one unused.
  const base = floats('p_base', 16 * PX * 4), tint = floats('p_tint', 64 * 16 * PX * 4), alpha = floats('p_alpha', 64 * PX), table = floats('p_table', N ** 3 * 4);
  for (let d = 0; d < 16; d++) for (let i = 0; i < PX * 3; i++) base[(d * PX + ((i / 3) | 0)) * 4 + (i % 3)] = set.baseRgb[d][i];
  set.patterns.forEach((p, n) => p.idx.forEach((i, k) => {
    alpha[n * PX + i] = p.alpha[k];
    for (let d = 0; d < 16; d++) for (let c = 0; c < 3; c++) tint[((n * 16 + d) * PX + i) * 4 + c] = p.rgb[d][k * 3 + c];
  }));
  for (let r = 0, o = 0; r < N; r++) for (let g = 0; g < N; g++) for (let b = 0; b < N; b++, o += 4) rgbToLab((r * 255) / (N - 1), (g * 255) / (N - 1), (b * 255) / (N - 1), table, o);
  const goal = floats('p_goal', 256 * PX * 4), weight = floats('p_weight', 256 * PX), penalty = floats('p_penalty', 256), slots = ints('p_slots', 66);
  views.forEach((v, n) => {
    for (let i = 0; i < PX * 3; i++) goal[(n * PX + ((i / 3) | 0)) * 4 + (i % 3)] = v.lab[i];
    weight.set(weigh(v, heed), n * PX);
    penalty[n] = 1 + (v.handicap ?? 0) + 0.4 * (Math.abs(v.zx) + Math.abs(v.zy) + 0.5 * Math.abs(v.dx) + 0.5 * Math.abs(v.dy));
  });
  return (o) => {
    const dyes = o.dyes ?? Array.from({ length: 16 }, (_, i) => i);
    ints('p_allowed', 64).set(o.allowed);
    ints('p_dyes', 16).set(dyes);
    if (o.parents) {
      const spot = ints('p_parents', 132);
      o.parents.forEach((p, n) => {
        spot[n * 66] = p.banner.base;
        spot[n * 66 + 1] = p.view;
        p.banner.layers.forEach((l, k) => { spot[n * 66 + 2 + k] = l.pattern * 16 + l.color; });
      });
      wasm.cross(o.maxLayers, o.parents[0].banner.layers.length, o.parents[1].banner.layers.length, o.lines, 60000, o.seed);
    } else if (o.start) {
      slots.fill(-1);
      slots[0] = o.start.base;
      slots[1] = o.view ?? 0;
      o.start.layers.forEach((l, k) => { slots[k + 2] = l.pattern * 16 + l.color; });
    }
    const loss: number = wasm.run(o.maxLayers, o.allowed.length, dyes.length, views.length, o.lines, o.steps, o.seed, o.start || o.parents ? 1 : 0, o.hot ?? 0.02, o.cold ?? 0.0004);
    const layers = Array.from(slots.subarray(2, 2 + o.maxLayers)).filter((x) => x >= 0).map((x) => ({ pattern: x >> 4, color: x & 15 }));
    return { banner: { base: slots[0], layers }, loss, view: slots[1] };
  };
}
