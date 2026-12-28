import { BH, BW, GAP_X, GAP_Y, PX, wallSize, type PatternSet } from './banner.ts';
import { labToRgb } from './color.ts';
import type { Region, VectorImage } from './simplify.ts';

export type FitMode = 'stretch' | 'contain' | 'cover';
/** What one banner should look like. */
export interface Target {
  /** Three values per pixel. */
  lab: Float32Array;
  weight: Float32Array;
  /** Like weight, but not faded in flat areas: a line where none belongs is as bad as a missing one. */
  care: Float32Array;
  /** Dyes worth trying: those in this part of the picture. */
  dyes: number[];
}
export interface WallTarget { w: number; h: number; lab: Float32Array; weight: Float32Array; care: Float32Array }
export interface TargetOptions {
  mode: FitMode;
  /** Care less about plain areas in the picture's corners. */
  fadeBackground: boolean;
  /** Painted priority, 0-1 per cell, stretched over the source picture. */
  mask?: { width: number; height: number; data: Float32Array };
}

export interface Swatch { lab: Region['lab']; area: number; dye: number }

/**
 * Groups the picture's colours and gives each a dye, chosen together so that colours that
 * look different stay different: sand and gold should not both turn yellow.
 */
export function matchDyes(v: VectorImage, set: PatternSet): { swatches: Swatch[]; of: number[] } {
  const swatches: Swatch[] = [];
  const of = v.regions.map((r) => {
    let k = swatches.findIndex((s) => dist(s.lab, r.lab) < 0.06);
    if (k < 0) k = swatches.push({ lab: [...r.lab], area: 0, dye: 0 }) - 1;
    const s = swatches[k], t = r.area / (s.area + r.area);
    s.lab = s.lab.map((x, c) => x + t * (r.lab[c] - x)) as Region['lab'];
    s.area += r.area;
    return k;
  });
  const dyes = dyeLabs(set), total = swatches.reduce((a, s) => a + s.area, 0), size = swatches.map((s) => Math.sqrt(s.area / total));
  // Lightness and hue matter more than exact saturation: a muted blue should become blue, not grey.
  const own = swatches.map((s) => dyes.map((d) => {
    const cs = Math.hypot(s.lab[1], s.lab[2]), cd = Math.hypot(d[1], d[2]);
    const hue = 2 * Math.sqrt(cs * cd) * Math.sin(Math.abs(angle(s.lab, d)) / 2);
    const sat = cd - cs;
    return (s.lab[0] - d[0]) ** 2 + 1.5 * hue ** 2 + (sat > 0 ? 0.5 : 1) * sat ** 2;
  }));
  const cost = (i: number, d: number) => {
    let e = size[i] * own[i][d];
    swatches.forEach((q, j) => {
      if (j === i) return;
      const lost = Math.max(0, Math.min(0.35, dist(swatches[i].lab, q.lab)) - dist(dyes[d], dyes[q.dye]));
      e += 5 * size[i] * size[j] * lost ** 2;
    });
    return e;
  };
  const best = (f: (d: number) => number) => dyes.reduce((b, _, d) => (f(d) < f(b) ? d : b), 0);
  swatches.forEach((s, i) => { s.dye = best((d) => own[i][d]); });
  for (let pass = 0; pass < 10; pass++) swatches.forEach((s, i) => { s.dye = best((d) => cost(i, d)); });
  return { swatches, of };
}

const angle = (a: number[], b: number[]) => {
  const d = Math.atan2(a[2], a[1]) - Math.atan2(b[2], b[1]);
  return Math.atan2(Math.sin(d), Math.cos(d));
};

/** Average colour of a plain banner in each dye. */
export const dyeLabs = (set: PatternSet) =>
  set.baseLab.map((l) => [0, 1, 2].map((c) => { let s = 0; for (let i = c; i < l.length; i += 3) s += l[i]; return (s * 3) / l.length; }) as Region['lab']);

/** The same shapes in banner colours. */
export function recolor(v: VectorImage, of: number[], swatches: Swatch[], set: PatternSet): VectorImage {
  const dyes = dyeLabs(set);
  return { ...v, regions: v.regions.map((r, i) => ({ ...r, lab: dyes[swatches[of[i]].dye] })) };
}

/** Weight of a flat area's middle, where the pixels along lines have 1. */
const FLAT = 0.3;
const SS = 4; // samples per banner pixel, each way

/** Where the picture lands on the wall: wall = picture * scale + offset. */
export function placement(vw: number, vh: number, w: number, h: number, mode: FitMode) {
  let sx = w / vw, sy = h / vh;
  if (mode !== 'stretch') sx = sy = mode === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
  return { sx, sy, ox: (w - vw * sx) / 2, oy: (h - vh * sy) / 2 };
}

/** Draws the vector shapes at banner resolution and decides how much each pixel matters. */
export function wallTarget(v: VectorImage, cols: number, rows: number, opt: TargetOptions): WallTarget {
  const { w, h } = wallSize(cols, rows), p = placement(v.width, v.height, w, h, opt.mode);
  const W = w * SS, H = h * SS, owner = new Int32Array(W * H).fill(-1);
  v.regions.forEach((r, id) => {
    const edges: number[][] = [];
    for (const l of r.loops)
      for (let i = 0; i < l.length; i += 2) {
        const j = (i + 2) % l.length, y0 = (l[i + 1] * p.sy + p.oy) * SS, y1 = (l[j + 1] * p.sy + p.oy) * SS;
        if (y0 !== y1) edges.push([(l[i] * p.sx + p.ox) * SS, y0, (l[j] * p.sx + p.ox) * SS, y1]);
      }
    const rowsX: number[][] = Array.from({ length: H }, () => []);
    for (const [x0, y0, x1, y1] of edges) {
      const lo = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5)), hi = Math.min(H - 1, Math.ceil(Math.max(y0, y1) - 0.5) - 1);
      for (let y = lo; y <= hi; y++) rowsX[y].push(x0 + ((y + 0.5 - y0) / (y1 - y0)) * (x1 - x0));
    }
    rowsX.forEach((xs, y) => {
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2)
        for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x < Math.min(W, xs[i + 1] - 0.5); x++) owner[y * W + x] = id;
    });
  });

  // Shapes that stand out from the picture's overall colour matter more, and small ones need a louder voice.
  const total = v.regions.reduce((s, r) => s + r.area, 0);
  // A sliver of colour in the corners is leftover; anything bigger is a real background.
  const leftover = (r: Region) => opt.fadeBackground && r.background
    && v.regions.reduce((s, q) => s + (q.background && dist(q.lab, r.lab) < 0.1 ? q.area : 0), 0) < total * 0.12;
  const importance = v.regions.map((r) => {
    if (leftover(r)) return 0.2;
    const contrast = v.regions.reduce((s, q) => s + q.area * dist(r.lab, q.lab), 0) / total;
    return 1 + 0.5 * Math.min(1, 2.3 * contrast * Math.min(1, 0.03 / (r.area / total)));
  });

  const lab = new Float32Array(w * h * 3), weight = new Float32Array(w * h);
  const fill = (v.regions.find((r) => r.background) ?? v.regions[0]).lab;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * w + x;
    // Take the colour covering most of the pixel. Averaging would invent in-between colours
    // along every outline, and the search would spend dyes trying to match them.
    const votes = new Map<number, number>();
    for (let q = 0; q < SS * SS; q++) {
      const id = owner[(y * SS + ((q / SS) | 0)) * W + x * SS + (q % SS)];
      votes.set(id, (votes.get(id) ?? 0) + 1);
    }
    const id = [...votes].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    lab.set(id < 0 ? fill : v.regions[id].lab, o * 3);
    let imp = id < 0 ? 0.1 : importance[id];
    if (opt.mask) {
      const u = ((x + 0.5 - p.ox) / p.sx) / v.width, t = ((y + 0.5 - p.oy) / p.sy) / v.height;
      if (u >= 0 && t >= 0 && u < 1 && t < 1)
        imp *= 1 + 5 * opt.mask.data[((t * opt.mask.height) | 0) * opt.mask.width + ((u * opt.mask.width) | 0)];
    }
    weight[o] = imp;
  }
  const care = weight.slice();
  emphasizeLines(lab, weight, w, h);
  return { w, h, lab, weight, care };
}

/** Lines matter more than amounts of colour: weight falls off quickly away from any edge. */
function emphasizeLines(lab: Float32Array, weight: Float32Array, w: number, h: number) {
  const near = new Float32Array(w * h), R = 3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = lab.subarray(i * 3, i * 3 + 3);
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      if (x + dx >= w || y + dy >= h) continue;
      const j = i + dx + dy * w, s = Math.min(1, dist(a, lab.subarray(j * 3, j * 3 + 3)) / 0.25);
      if (s < 0.1) continue;
      for (let v = -R; v <= R + dy; v++) for (let u = -R; u <= R + dx; u++) {
        const X = x + u, Y = y + v;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const d = Math.hypot(u - dx / 2, v - dy / 2), o = Y * w + X;
        near[o] = Math.max(near[o], s * Math.exp(-(d * d) / 4));
      }
    }
  }
  for (let i = 0; i < w * h; i++) weight[i] *= FLAT + (1 - FLAT) * near[i];
}

const nearest = (all: number[][], c: ArrayLike<number>) => all.reduce((b, l, d) => (dist(l, c) < dist(all[b], c) ? d : b), 0);
const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Cuts the wall into per-banner targets, dropping what falls in the gaps. */
export function splitTarget(t: WallTarget, cols: number, rows: number, set: PatternSet): Target[] {
  const all = dyeLabs(set);
  return Array.from({ length: cols * rows }, (_, i) => {
    const ox = (i % cols) * (BW + GAP_X), oy = Math.floor(i / cols) * (BH + GAP_Y);
    const lab = new Float32Array(PX * 3), weight = new Float32Array(PX), care = new Float32Array(PX);
    for (let p = 0; p < PX; p++) {
      const s = (oy + ((p / BW) | 0)) * t.w + ox + (p % BW);
      weight[p] = t.weight[s];
      care[p] = t.care[s];
      for (let c = 0; c < 3; c++) lab[p * 3 + c] = t.lab[s * 3 + c];
    }
    const share = all.map(() => 0);
    for (let p = 0; p < PX; p++) share[nearest(all, lab.subarray(p * 3, p * 3 + 3))] += weight[p] / PX;
    const dyes = share.map((_, d) => d).filter((d) => share[d] > 0.005);
    return { lab, weight, care, dyes: dyes.length ? dyes : [nearest(all, lab.subarray(0, 3))] };
  });
}

export function targetPicture(t: WallTarget) {
  const data = new Uint8ClampedArray(t.w * t.h * 4);
  for (let i = 0; i < t.w * t.h; i++) {
    data.set(labToRgb(t.lab[i * 3], t.lab[i * 3 + 1], t.lab[i * 3 + 2]), i * 4);
    data[i * 4 + 3] = 255;
  }
  return { width: t.w, height: t.h, data };
}

/** Banner grids of at most `max` banners, best match to the picture's proportions first. */
export function suggestGrids(width: number, height: number, max: number) {
  const out: { cols: number; rows: number; stretch: number }[] = [];
  for (let cols = 1; cols <= max; cols++) for (let rows = 1; rows * cols <= max; rows++) {
    const s = wallSize(cols, rows), ratio = s.w / s.h / (width / height);
    out.push({ cols, rows, stretch: Math.max(ratio, 1 / ratio) });
  }
  // More banners is worth a little distortion.
  const cost = (g: (typeof out)[0]) => Math.log(g.stretch) - 0.12 * Math.log(g.cols * g.rows);
  return out.sort((a, b) => cost(a) - cost(b));
}
