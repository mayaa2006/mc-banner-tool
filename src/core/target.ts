import { BH, BW, GAP_X, GAP_Y, PX, wallSize, type PatternSet } from './banner.ts';
import { labToRgb, rgbToLab } from './color.ts';
import type { Picture, Region, VectorImage } from './simplify.ts';

export type FitMode = 'stretch' | 'contain' | 'cover';
/** What one banner should look like. */
export interface Target {
  /** Three values per pixel. */
  lab: Float32Array;
  weight: Float32Array;
  /** Like weight, but not faded in flat areas: a line where none belongs is as bad as a missing one. */
  care: Float32Array;
  /** The real picture here, for judging the finished look. */
  photo: Float32Array;
  stake: Float32Array;
  /** Dyes worth trying: those in this part of the picture. */
  dyes: number[];
}
export interface WallTarget {
  w: number; h: number; lab: Float32Array; weight: Float32Array; care: Float32Array;
  /** The real picture, placed the same way. */
  photo: Float32Array;
  /** How much each pixel matters when judging the finished look. */
  stake: Float32Array;
  /** Share of the wall the picture does not reach. */
  lost: number;
  /** How much of the picture's sides fell off the wall, beyond a thin margin. */
  cut: number;
}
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
    return (s.lab[0] - d[0]) ** 2 + 3 * hue ** 2 + (sat > 0 ? 0.5 : 2.5) * sat ** 2;
  }));
  const cost = (i: number, d: number) => {
    let e = size[i] * own[i][d];
    swatches.forEach((q, j) => {
      if (j === i) return;
      const lost = Math.max(0, Math.min(0.35, dist(swatches[i].lab, q.lab)) - dist(dyes[d], dyes[q.dye]));
      e += 60 * size[i] ** 2 * size[j] ** 2 * lost ** 2;
    });
    return e;
  };
  const best = (f: (d: number) => number) => dyes.reduce((b, _, d) => (f(d) < f(b) ? d : b), 0);
  const settle = () => { for (let pass = 0; pass < 6; pass++) swatches.forEach((s, i) => { s.dye = best((d) => cost(i, d)); }); };
  // Colours settle one at a time and can get stuck, so start from every pairing of the two biggest.
  const big = swatches.map((_, i) => i).sort((a, b) => size[b] - size[a]).slice(0, 2);
  let found: number[] = [], low = Infinity;
  for (let k = 0; k < dyes.length ** 2; k++) {
    swatches.forEach((s, i) => { s.dye = best((d) => own[i][d]); });
    big.forEach((i, n) => { swatches[i].dye = n ? k % dyes.length : (k / dyes.length) | 0; });
    settle();
    const e = swatches.reduce((sum, s, i) => sum + cost(i, s.dye) + size[i] * own[i][s.dye], 0);
    if (e < low) { low = e; found = swatches.map((s) => s.dye); }
  }
  swatches.forEach((s, i) => { s.dye = found[i]; });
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
const FLAT = 0.5;
const SS = 4; // samples per banner pixel, each way

/** Everything about a picture that placing it on banners needs. Plain data, so it can be sent to workers. */
export interface Source {
  /** Size of the maps below. */
  w: number; h: number;
  /** Shape number at each point. */
  owner: Int16Array;
  /** The picture itself, unsimplified. */
  photo: Float32Array;
  mask: Float32Array | null;
  /** Per shape: its dye's colour, and whether it is just leftover corner. */
  labs: Region['lab'][];
  leftover: boolean[];
  /** Width over height of the picture. */
  aspect: number;
}

/** Nudges to how the picture sits, so that its shapes land where patterns are. All zero means as is. */
export interface Placement {
  /** Shift, as a fraction of the wall. */ dx: number; dy: number;
  /** Extra zoom; 0.05 is 5% larger. */ zx: number; zy: number;
  /** Bend: moves the picture's centre lines without moving its edges. */ bx: number; by: number;
}
export const AS_IS: Placement = { dx: 0, dy: 0, zx: 0, zy: 0, bx: 0, by: 0 };

export function makeSource(v: VectorImage, img: Picture, cols: number, rows: number, opt: TargetOptions): Source {
  const size = wallSize(cols, rows), w = size.w * SS, h = size.h * SS, owner = new Int16Array(w * h).fill(-1);
  const kx = w / v.width, ky = h / v.height;
  v.regions.forEach((r, id) => {
    const rowsX: number[][] = Array.from({ length: h }, () => []);
    for (const l of r.loops)
      for (let i = 0; i < l.length; i += 2) {
        const j = (i + 2) % l.length, x0 = l[i] * kx, y0 = l[i + 1] * ky, x1 = l[j] * kx, y1 = l[j + 1] * ky;
        if (y0 === y1) continue;
        const lo = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5)), hi = Math.min(h - 1, Math.ceil(Math.max(y0, y1) - 0.5) - 1);
        for (let y = lo; y <= hi; y++) rowsX[y].push(x0 + ((y + 0.5 - y0) / (y1 - y0)) * (x1 - x0));
      }
    rowsX.forEach((xs, y) => {
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2)
        for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x < Math.min(w, xs[i + 1] - 0.5); x++) owner[y * w + x] = id;
    });
  });
  // The picture at the same size, averaged over whatever each point covers.
  const photo = new Float32Array(w * h * 3), count = new Uint16Array(w * h), lab = [0, 0, 0];
  for (let y = 0; y < Math.max(h, img.height); y++) for (let x = 0; x < Math.max(w, img.width); x++) {
    const W = Math.max(w, img.width), H = Math.max(h, img.height);
    const s = (((y * img.height) / H | 0) * img.width + ((x * img.width) / W | 0)) * 4, o = ((y * h) / H | 0) * w + ((x * w) / W | 0);
    const a = img.data[s + 3] / 255, c = (k: number) => img.data[s + k] * a + 255 * (1 - a);
    rgbToLab(c(0), c(1), c(2), lab);
    for (let k = 0; k < 3; k++) photo[o * 3 + k] += lab[k];
    count[o]++;
  }
  for (let i = 0; i < photo.length; i++) photo[i] /= count[(i / 3) | 0] || 1;
  let mask: Float32Array | null = null;
  if (opt.mask) {
    const m = opt.mask;
    mask = Float32Array.from({ length: w * h }, (_, i) => m.data[((((i / w) | 0) * m.height) / h | 0) * m.width + (((i % w) * m.width) / w | 0)]);
  }
  // A sliver of colour in the corners is leftover; anything bigger is a real background.
  const total = v.regions.reduce((s, r) => s + r.area, 0);
  const leftover = v.regions.map((r) => opt.fadeBackground && r.background
    && v.regions.reduce((s, q) => s + (q.background && dist(q.lab, r.lab) < 0.1 ? q.area : 0), 0) < total * 0.12);
  return { w, h, owner, photo, mask, labs: v.regions.map((r) => r.lab), leftover, aspect: v.width / v.height };
}

/** Where on the picture (0-1) each wall coordinate (0-1) looks, along one axis. */
function lookup(n: number, span: number, shift: number, zoom: number, bend: number): Float32Array {
  return Float32Array.from({ length: n * SS }, (_, i) => {
    const t = ((i + 0.5) / (n * SS) - 0.5 - shift) / (span * (1 + zoom)) + 0.5, mid = 0.5 + bend;
    return t < 0.5 ? (t / 0.5) * mid : mid + ((t - 0.5) / 0.5) * (1 - mid);
  });
}

/**
 * Draws the shapes at banner resolution.
 * @param budget most shapes to keep on any one banner; the least important ones melt into their surroundings
 */
export function wallTarget(src: Source, cols: number, rows: number, mode: FitMode, at: Placement = AS_IS, budget = 5): WallTarget {
  const { w, h } = wallSize(cols, rows), ratio = src.aspect / (w / h);
  const spanX = mode === 'stretch' ? 1 : mode === 'contain' ? Math.min(1, ratio) : Math.max(1, ratio);
  const spanY = mode === 'stretch' ? 1 : mode === 'contain' ? Math.min(1, 1 / ratio) : Math.max(1, 1 / ratio);
  const us = lookup(w, spanX, at.dx, at.zx, at.bx), vs = lookup(h, spanY, at.dy, at.zy, at.by);
  const ids = new Int16Array(w * h), photo = new Float32Array(w * h * 3), mark = new Float32Array(w * h), votes = new Map<number, number>();
  const over = (m: Float32Array) => Math.max(0, m[0] - 0.025) + Math.max(0, 1 - m[m.length - 1] - 0.025);
  const cut = mode === 'cover' ? 0 : over(us) + over(vs);
  const corner = src.owner[0];
  let lost = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * w + x;
    votes.clear();
    for (let q = 0; q < SS; q++) for (let p = 0; p < SS; p++) {
      const u = us[x * SS + p], v = vs[y * SS + q], outside = u < 0 || v < 0 || u >= 1 || v >= 1;
      const s = (Math.max(0, Math.min(src.h - 1, (v * src.h) | 0))) * src.w + Math.max(0, Math.min(src.w - 1, (u * src.w) | 0));
      const id = outside ? -1 : src.owner[s];
      votes.set(id, (votes.get(id) ?? 0) + 1);
      for (let c = 0; c < 3; c++) photo[o * 3 + c] += src.photo[s * 3 + c] / (SS * SS);
      if (src.mask && !outside) mark[o] += src.mask[s] / (SS * SS);
    }
    // The shape covering most of the pixel. Averaging would invent in-between colours along outlines.
    let best = -1, n = 0;
    for (const [id, k] of votes) if (k > n) { n = k; best = id; }
    ids[o] = best;
    if (best < 0) lost++;
  }
  const colorOf = (id: number) => src.labs[id < 0 ? corner : id];
  const lab = new Float32Array(w * h * 3), care = new Float32Array(w * h);
  const share = new Map<number[], number>();
  for (const id of ids) share.set(colorOf(id), (share.get(colorOf(id)) ?? 0) + 1 / (w * h));
  // A rare colour is what the eye goes to: one red disc in a blue and gold scene.
  const accent = (id: number) => {
    let s = 0;
    for (const [c, n] of share) if (dist(c, colorOf(id)) < 0.05) s += n;
    return s < 0.12 ? 1.8 : 1;
  };
  const accents = src.labs.map((_, id) => accent(id));
  const minor = (id: number) => (id < 0 ? 0.1 : src.leftover[id] ? 0.2 : accents[id]);
  /** Shares out attention so every shape gets a say; else a small sun is worth less than a sliver of sky. */
  const attention = (out: Float32Array) => {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const cell: number[] = [], area = new Map<number, number>();
      for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) cell.push((r * (BH + GAP_Y) + y) * w + c * (BW + GAP_X) + x);
      for (const i of cell) area.set(ids[i], (area.get(ids[i]) ?? 0) + 1);
      let sum = 0;
      for (const i of cell) { out[i] = (ids[i] < 0 || src.leftover[ids[i]] ? PX : area.get(ids[i])!) ** -0.4; sum += out[i]; }
      for (const i of cell) out[i] *= (PX / sum) * minor(ids[i]) * (1 + 4 * mark[i]);
    }
  };
  const reduce = (n: number) => {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) keepBest(ids, w, c * (BW + GAP_X), r * (BH + GAP_Y), colorOf, minor, mark, n);
  };
  // What matters is settled before shapes are dropped, so that dropping one cannot hide its loss.
  const stake = new Float32Array(w * h);
  reduce(24);
  attention(stake);
  reduce(budget);
  for (let i = 0; i < w * h; i++) lab.set(colorOf(ids[i]), i * 3);
  attention(care);
  const weight = care.slice();
  emphasizeLines(lab, weight, w, h);
  return { w, h, lab, weight, care, photo, stake, lost: lost / (w * h), cut };
}

/** Within one banner, folds the least important shapes into whatever surrounds them until at most `budget` remain. */
function keepBest(ids: Int16Array, w: number, x0: number, y0: number, colorOf: (id: number) => number[], minor: (id: number) => number, mark: Float32Array, budget: number) {
  const at = (i: number) => (y0 + ((i / BW) | 0)) * w + x0 + (i % BW);
  // Touching areas of one colour are one shape to the eye.
  const part = new Int16Array(PX).fill(-1), shapes: { id: number; size: number; border: number; marked: number }[] = [];
  const same = (a: number, b: number) => a === b || dist(colorOf(a), colorOf(b)) < 0.02;
  for (let s = 0; s < PX; s++) {
    if (part[s] >= 0) continue;
    const k = shapes.push({ id: ids[at(s)], size: 0, border: 0, marked: 0 }) - 1, stack = [s], me = shapes[k];
    part[s] = k;
    while (stack.length) {
      const i = stack.pop()!, x = i % BW;
      me.size++; me.marked += mark[at(i)];
      for (const j of [x ? i - 1 : -1, x < BW - 1 ? i + 1 : -1, i - BW, i + BW]) {
        if (j < 0 || j >= PX) continue;
        const id = ids[at(j)];
        if (same(id, me.id)) { if (part[j] < 0) { part[j] = k; stack.push(j); } } else me.border += Math.min(0.5, dist(colorOf(id), colorOf(me.id)));
      }
    }
  }
  // Long contrasting outlines count most (lines over colour), then sheer size.
  const worth = shapes.map((s) => minor(s.id) * (s.border + 0.5 * Math.sqrt(s.size)) * Math.min(1, s.size / 24) * (1 + 3 * (s.marked / s.size)));
  const order = shapes.map((_, k) => k).sort((a, b) => worth[b] - worth[a]);
  const keep = new Set(order.filter((k, n) => n === 0 || (n < budget && shapes[k].size >= 10)));
  // Kept shapes grow into the holes evenly from all sides.
  let front: number[] = [];
  for (let i = 0; i < PX; i++) if (keep.has(part[i])) front.push(i);
  const filled = Uint8Array.from(part, (k) => (keep.has(k) ? 1 : 0));
  while (front.length) {
    const next: number[] = [];
    for (const i of front) {
      const x = i % BW;
      for (const j of [x ? i - 1 : -1, x < BW - 1 ? i + 1 : -1, i - BW, i + BW])
        if (j >= 0 && j < PX && !filled[j]) { filled[j] = 1; ids[at(j)] = ids[at(i)]; next.push(j); }
    }
    front = next;
  }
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

/** Shows one banner's part of a goal in another goal for the same placement. */
export function copyCell(from: WallTarget, to: WallTarget, i: number, cols: number) {
  const ox = (i % cols) * (BW + GAP_X), oy = Math.floor(i / cols) * (BH + GAP_Y);
  for (let y = oy; y < oy + BH; y++) to.lab.set(from.lab.subarray((y * from.w + ox) * 3, (y * from.w + ox + BW) * 3), (y * to.w + ox) * 3);
}

/** Cuts the wall into per-banner targets, dropping what falls in the gaps. */
export function splitTarget(t: WallTarget, cols: number, rows: number, set: PatternSet): Target[] {
  const all = dyeLabs(set);
  return Array.from({ length: cols * rows }, (_, i) => {
    const ox = (i % cols) * (BW + GAP_X), oy = Math.floor(i / cols) * (BH + GAP_Y);
    const lab = new Float32Array(PX * 3), photo = new Float32Array(PX * 3), weight = new Float32Array(PX), care = new Float32Array(PX), stake = new Float32Array(PX);
    for (let p = 0; p < PX; p++) {
      const s = (oy + ((p / BW) | 0)) * t.w + ox + (p % BW);
      weight[p] = t.weight[s];
      care[p] = t.care[s];
      stake[p] = t.stake[s];
      for (let c = 0; c < 3; c++) { lab[p * 3 + c] = t.lab[s * 3 + c]; photo[p * 3 + c] = t.photo[s * 3 + c]; }
    }
    const share = all.map(() => 0);
    for (let p = 0; p < PX; p++) share[nearest(all, lab.subarray(p * 3, p * 3 + 3))] += weight[p] / PX;
    const dyes = share.map((_, d) => d).filter((d) => share[d] > 0.005);
    return { lab, weight, care, photo, stake, dyes: dyes.length ? dyes : [nearest(all, lab.subarray(0, 3))] };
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
