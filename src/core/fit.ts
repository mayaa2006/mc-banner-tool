import { blend, BH, BW, PX, type Access, type Banner, type Layer, type Pattern, type PatternSet } from './banner.ts';
import { rgbToLab } from './color.ts';
import { bannerLook } from './likeness.ts';
import type { Target } from './target.ts';

export interface FitOptions {
  maxLayers: number;
  /** Which patterns may be used: loom only, plus easily crafted items, or everything. */
  access: Access;
  /** Pull of lines against colour: 0 ignores lines, 1.5 is the default, 4 is nearly line art. */
  lines?: number;
  /** Partial stacks kept while building up, and rounds of shake-up-and-improve after. */
  beam: number;
  rounds: number;
  /** Alternatives to return for matching up seams. */
  keep: number;
  seed?: number;
  /** Fixed choices: a base colour, and layers by position. */
  locked?: { base?: number; layers?: (Layer | null)[] };
}
export interface Fitted extends Banner { score: number }

const CELL = 4, CW = BW / CELL, CH = BH / CELL;
const cellOf = Uint8Array.from({ length: PX }, (_, i) => ((i / BW / CELL) | 0) * CW + (((i % BW) / CELL) | 0));
/** How much the blurred view counts next to pixel-by-pixel colour. */
const BLUR = 0.15;
/** Pull of the real picture, seen from afar, against the simplified goal. */
const LOOK = 40;
/** Default pull of lines against colour: a missing or stray line outweighs a wrong pixel. */
export const LINES = 1.5;
/**
 * Colour distance at which a pixel is as good as wrong. Beyond it errors level off, so the
 * search commits to one right colour instead of hedging with a grey halfway between two.
 */
const TOL2 = 0.2 ** 2;
const miss = (d2: number) => d2 / (1 + d2 / TOL2);
/** Each layer has to earn its dye: fraction of the target's own variation. */
const LAYER_COST = 0.001;

interface Search {
  set: PatternSet;
  t: Target;
  usable: number[];
  cellWeight: Float64Array;
  lines: Float32Array;
  wide: Float32Array;
  layerCost: number;
  lineWeight: number;
  look: (lab: Float32Array) => number;
}

/**
 * Busy patterns. They offer a scrap of line nearly everywhere, which fools any score that looks
 * for lines, but reads as noise. Allowed only where the picture has that very texture.
 */
const TEXTURED = ['bricks', 'small_stripes', 'flower', 'globe', 'guster', 'flow', 'creeper', 'skull', 'mojang', 'piglin'];
function belongs(p: Pattern, wide: Float32Array): boolean {
  const on = new Uint8Array(PX);
  p.idx.forEach((i, k) => { on[i] = p.alpha[k] > 0.5 ? 1 : 0; });
  let all = 0, hit = 0;
  for (let i = 0; i < PX; i++) {
    if (i % BW < BW - 1 && on[i] !== on[i + 1]) { all++; hit += wide[i * 2]; }
    if (i < PX - BW && on[i] !== on[i + BW]) { all++; hit += wide[i * 2 + 1]; }
  }
  return hit / all > 0.7;
}

function prepare(set: PatternSet, t: Target, access: Access, lineWeight: number): Search {
  const ok: Access[] = access === 'free' ? ['free'] : access === 'craft' ? ['free', 'craft'] : ['free', 'craft', 'rare'];
  const cellWeight = new Float64Array(CW * CH), mean = [0, 0, 0];
  let total = 0;
  for (let i = 0; i < PX; i++) {
    cellWeight[cellOf[i]] += t.weight[i];
    total += t.weight[i];
    for (let c = 0; c < 3; c++) mean[c] += t.weight[i] * t.lab[i * 3 + c];
  }
  let variation = 0;
  for (let i = 0; i < PX; i++) {
    let d2 = 0;
    for (let c = 0; c < 3; c++) d2 += (t.lab[i * 3 + c] - mean[c] / total) ** 2;
    variation += t.weight[i] * miss(d2);
  }
  const lines = edges(t.lab, new Float32Array(PX * 2)), wide = widen(lines, new Float32Array(PX * 2));
  const usable = set.patterns.map((_, i) => i).filter((i) => ok.includes(set.patterns[i].access)
    // Fades have no outline, so they are out when lines come first.
    && !(lineWeight >= 1 && set.patterns[i].id.startsWith('gradient'))
    && (!TEXTURED.includes(set.patterns[i].id) || belongs(set.patterns[i], wide)));
  return { set, t, usable, cellWeight, lineWeight, look: bannerLook(t.photo, t.stake), lines, wide, layerCost: LAYER_COST * variation + 1e-6 * total };
}

/** Exact score: true blending, colour + blurred view + outlines. Lower is better. */
export function scoreBanner(set: PatternSet, t: Target, b: Banner): number {
  return exact(prepare(set, t, 'rare', LINES), b);
}

/** Cost of using the very same layer twice running, which only sharpens an edge a little. */
const REPEAT = 0.4;
const repeats = (b: Banner) => b.layers.filter((l, i) => i && l.pattern === b.layers[i - 1].pattern && l.color === b.layers[i - 1].color).length;
/** Cost of each little patch of colour, in wrong pixels: a design should be a few clear shapes. */
const SCRAP = 6;
const seenBuf = new Uint8Array(PX), stackBuf = new Int16Array(PX * 4);
/** Counts patches too small to read as shapes. */
function scraps(lab: Float32Array): number {
  seenBuf.fill(0);
  let count = 0;
  for (let s = 0; s < PX; s++) {
    if (seenBuf[s]) continue;
    let top = 0, size = 0;
    stackBuf[top++] = s; seenBuf[s] = 1;
    while (top) {
      const i = stackBuf[--top], x = i % BW;
      size++;
      for (let d = 0; d < 4; d++) {
        const j = d === 0 ? (x ? i - 1 : -1) : d === 1 ? (x < BW - 1 ? i + 1 : -1) : d === 2 ? i - BW : i + BW;
        if (j < 0 || j >= PX || seenBuf[j]) continue;
        const a = i * 3, b = j * 3;
        if ((lab[a] - lab[b]) ** 2 + (lab[a + 1] - lab[b + 1]) ** 2 + (lab[a + 2] - lab[b + 2]) ** 2 < 0.02) { seenBuf[j] = 1; stackBuf[top++] = j; }
      }
    }
    if (size < 16) count += 1 - size / 32;
  }
  return count;
}

const labBuf = new Float32Array(PX * 3), stepBuf = new Float32Array(PX * 2), wideBuf = new Float32Array(PX * 2), rowBuf = new Float32Array(PX * 2);
/** Lines, whatever their colour: for each pixel, how sharp the step is to its right and lower neighbour. Faint steps count for almost nothing. */
function edges(lab: Float32Array, out: Float32Array): Float32Array {
  for (let i = 0; i < PX; i++) for (let v = 0; v < 2; v++) {
    const j = i + (v ? BW : 1);
    let d2 = 0;
    if (v ? j < PX : j % BW) for (let c = 0; c < 3; c++) d2 += (lab[i * 3 + c] - lab[j * 3 + c]) ** 2;
    out[i * 2 + v] = d2 ** 2 / (d2 ** 2 + TOL2 ** 2);
  }
  return out;
}
/** Strongest line within one pixel, for each direction separately. */
function widen(m: Float32Array, out: Float32Array): Float32Array {
  for (let i = 0; i < PX * 2; i++) {
    const x = (i >> 1) % BW;
    let t = m[i];
    if (x > 0 && m[i - 2] > t) t = m[i - 2];
    if (x < BW - 1 && m[i + 2] > t) t = m[i + 2];
    rowBuf[i] = t;
  }
  for (let i = 0; i < PX * 2; i++) {
    let t = rowBuf[i];
    if (i >= BW * 2 && rowBuf[i - BW * 2] > t) t = rowBuf[i - BW * 2];
    if (i < (PX - BW) * 2 && rowBuf[i + BW * 2] > t) t = rowBuf[i + BW * 2];
    out[i] = t;
  }
  return out;
}

/** Share of pixels showing the right dye colour, 0-1. For checking results. */
export function colorMatch(set: PatternSet, t: Target, b: Banner): number {
  const rgb = set.baseRgb[b.base].slice(), lab = [0, 0, 0];
  for (const l of b.layers) blend(rgb, set.patterns[l.pattern], l.color);
  let hit = 0, all = 0;
  for (let i = 0; i < PX; i++) {
    rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab);
    all += t.care[i];
    if (Math.hypot(...lab.map((v, c) => v - t.lab[i * 3 + c])) < 0.15) hit += t.care[i];
  }
  return hit / all;
}

/** Share of lines that agree within a pixel, 0-1 (F-score, ignoring colour). For checking results. */
export function lineMatch(set: PatternSet, t: Target, b: Banner): number {
  const rgb = set.baseRgb[b.base].slice(), lab = new Float32Array(PX * 3);
  for (const l of b.layers) blend(rgb, set.patterns[l.pattern], l.color);
  for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab, i * 3);
  const make = () => new Float32Array(PX * 2), a = edges(t.lab, make()), o = edges(lab, make());
  const found = (from: Float32Array, to: Float32Array) => {
    const wide = widen(to, make());
    let hit = 0, all = 0;
    from.forEach((v, q) => { hit += Math.min(v, wide[q]); all += v; });
    return all ? hit / all : 1;
  };
  const r = found(a, o), p = found(o, a);
  return r + p ? (2 * r * p) / (r + p) : 0;
}
function exact(s: Search, b: Banner): number {
  const rgb = s.set.baseRgb[b.base].slice();
  for (const l of b.layers) blend(rgb, s.set.patterns[l.pattern], l.color);
  for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], labBuf, i * 3);
  const { lab, weight } = s.t, cells = new Float64Array(CW * CH * 3);
  let e = 0;
  for (let i = 0; i < PX; i++) {
    const w = weight[i];
    let own = 0;
    for (let c = 0; c < 3; c++) {
      const d = labBuf[i * 3 + c] - lab[i * 3 + c];
      own += d * d;
      cells[cellOf[i] * 3 + c] += w * d;
    }
    e += w * miss(own);
  }
  // A line counts as right if there is one within a pixel, running the same way.
  edges(labBuf, stepBuf);
  widen(stepBuf, wideBuf);
  let wrong = 0;
  for (let q = 0; q < PX * 2; q++) {
    const missing = s.lines[q] * (1 - wideBuf[q]), extra = stepBuf[q] * (1 - s.wide[q]);
    wrong += s.t.care[q >> 1] * (missing + extra);
  }
  e += s.lineWeight * TOL2 * wrong;
  for (let j = 0; j < CW * CH; j++)
    if (s.cellWeight[j]) for (let c = 0; c < 3; c++) e += (BLUR * cells[j * 3 + c] ** 2) / s.cellWeight[j];
  return e + LOOK * (1 - s.look(labBuf)) + SCRAP * TOL2 * scraps(labBuf) + s.layerCost * b.layers.length + REPEAT * repeats(b);
}

// --- Fast approximate scoring -------------------------------------------------
// Blending in Lab instead of sRGB makes the effect of changing one layer cheap to
// compute: only that pattern's pixels matter, seen through whatever lies above them.

/** Lab picture of a stack. */
function paint(set: PatternSet, base: number, layers: Layer[]): Float32Array {
  const out = set.baseLab[base].slice();
  for (const l of layers) blendLab(out, set.patterns[l.pattern], l.color);
  return out;
}
function blendLab(out: Float32Array, p: Pattern, color: number) {
  const lab = p.lab[color];
  for (let k = 0; k < p.idx.length; k++) {
    const o = p.idx[k] * 3, a = p.alpha[k];
    for (let c = 0; c < 3; c++) out[o + c] += a * (lab[k * 3 + c] - out[o + c]);
  }
}
/** What the given layers do to anything beneath them: out = see * below + add. */
function overlay(set: PatternSet, layers: Layer[]) {
  const see = new Float32Array(PX).fill(1), add = new Float32Array(PX * 3);
  for (const l of layers) {
    const p = set.patterns[l.pattern], lab = p.lab[l.color];
    for (let k = 0; k < p.idx.length; k++) {
      const i = p.idx[k], a = p.alpha[k];
      see[i] *= 1 - a;
      for (let c = 0; c < 3; c++) add[i * 3 + c] = add[i * 3 + c] * (1 - a) + a * lab[k * 3 + c];
    }
  }
  return { see, add };
}

/** Error of a stack as it stands, plus what slot() needs to price changes to it. */
const acc = new Float64Array(CW * CH * 3);
class Slot {
  readonly res = new Float32Array(PX * 3);
  readonly cells = new Float64Array(CW * CH * 3);
  /** Present error of each pixel. */
  readonly own = new Float32Array(PX);
  error = 0;
  private readonly s: Search;
  private readonly below: Float32Array;
  private readonly see: Float32Array | null;
  constructor(s: Search, below: Float32Array, see: Float32Array | null, add: Float32Array | null) {
    this.s = s; this.below = below; this.see = see;
    const { lab, weight } = s.t;
    for (let i = 0; i < PX; i++) {
      const v = see ? see[i] : 1;
      let d2 = 0;
      for (let c = 0; c < 3; c++) {
        const o = i * 3 + c, d = (add ? v * below[o] + add[o] : below[o]) - lab[o];
        this.res[o] = d;
        d2 += d * d;
        this.cells[cellOf[i] * 3 + c] += weight[i] * d;
      }
      this.own[i] = miss(d2);
      this.error += weight[i] * this.own[i];
    }
    for (let j = 0; j < CW * CH; j++)
      if (s.cellWeight[j]) for (let c = 0; c < 3; c++) this.error += (BLUR * this.cells[j * 3 + c] ** 2) / s.cellWeight[j];
  }
  /** Change in error from putting this layer here. */
  delta(p: Pattern, color: number): number {
    const { res, own, below, see, cells } = this, w = this.s.t.weight, cw = this.s.cellWeight, lab = p.lab[color];
    acc.fill(0);
    let e = 0;
    for (let k = 0, n = p.idx.length; k < n; k++) {
      const i = p.idx[k], a = see ? p.alpha[k] * see[i] : p.alpha[k];
      if (a === 0) continue;
      const o = i * 3, q = k * 3, g = cellOf[i] * 3, wi = w[i];
      const d0 = a * (lab[q] - below[o]), d1 = a * (lab[q + 1] - below[o + 1]), d2 = a * (lab[q + 2] - below[o + 2]);
      const r0 = res[o] + d0, r1 = res[o + 1] + d1, r2 = res[o + 2] + d2, n2 = r0 * r0 + r1 * r1 + r2 * r2;
      e += wi * (n2 / (1 + n2 / TOL2) - own[i]);
      acc[g] += wi * d0; acc[g + 1] += wi * d1; acc[g + 2] += wi * d2;
    }
    for (let j = 0; j < CW * CH; j++) {
      const f = BLUR / (cw[j] || 1);
      for (let c = j * 3; c < j * 3 + 3; c++) e += f * acc[c] * (2 * cells[c] + acc[c]);
    }
    return e;
  }
}

interface State { base: number; layers: Layer[]; error: number }

function beamSearch(s: Search, o: FitOptions, bases: number[]): State[] {
  let states: State[] = bases.map((base) => ({ base, layers: [], error: new Slot(s, s.set.baseLab[base], null, null).error }));
  let done = [...states];
  for (let depth = 0; depth < o.maxLayers; depth++) {
    const fixed = o.locked?.layers?.[depth];
    const next: { from: State; layer: Layer; error: number }[] = [];
    for (const st of states) {
      const slot = new Slot(s, paint(s.set, st.base, st.layers), null, null), mine: typeof next = [];
      for (const pattern of fixed ? [fixed.pattern] : s.usable)
        for (const color of fixed ? [fixed.color] : s.t.dyes) {
          mine.push({ from: st, layer: { pattern, color }, error: slot.error + slot.delta(s.set.patterns[pattern], color) + s.layerCost });
        }
      // Limit children per parent so the kept stacks stay varied.
      mine.sort((a, b) => a.error - b.error);
      next.push(...mine.slice(0, 24));
    }
    next.sort((a, b) => a.error - b.error);
    states = [];
    const seen = new Set<string>();
    for (const n of next) {
      const key = n.error.toFixed(5);
      if (seen.has(key)) continue; // same picture reached by another order
      seen.add(key);
      states.push({ base: n.from.base, layers: [...n.from.layers, n.layer], error: n.error });
      if (states.length >= o.beam) break;
    }
    done = done.concat(states.slice(0, 8));
  }
  const need = (o.locked?.layers ?? []).reduce((m, l, i) => (l ? i + 1 : m), 0);
  return done.filter((d) => d.layers.length >= need).sort((a, b) => a.error - b.error);
}

/** Repeatedly makes the best single change (swap, move, recolour, add or drop a layer) until none helps. */
function improve(s: Search, o: FitOptions, st: State, passes = 30): State {
  const lockedAt = (i: number) => !!o.locked?.layers?.[i], anyLock = !!o.locked?.layers?.some(Boolean);
  let cur = st;
  for (let pass = 0; pass < passes; pass++) {
    const start = cur.error;
    if (o.locked?.base === undefined) {
      const { see, add } = overlay(s.set, cur.layers);
      for (const base of s.t.dyes) {
        const error = new Slot(s, s.set.baseLab[base], see, add).error + s.layerCost * cur.layers.length;
        if (error < cur.error - 1e-7) cur = { ...cur, base, error };
      }
    }
    // Take out layer r (or none, if there is room) and try every pattern in every position.
    for (let r = cur.layers.length < o.maxLayers ? -1 : 0; r < cur.layers.length; r++) {
      if (r >= 0 && lockedAt(r)) continue;
      const rest = cur.layers.filter((_, i) => i !== r);
      let best = cur;
      for (let at = 0; at <= rest.length; at++) {
        // With locks, positions must not shift: only same-place swaps, or adding on top.
        if (anyLock && at !== (r < 0 ? rest.length : r)) continue;
        // In tall stacks a layer rarely needs to travel far; trying every place would take minutes.
        if (o.maxLayers > 8 && r >= 0 && Math.abs(at - r) > 1 && at !== rest.length) continue;
        const { see, add } = overlay(s.set, rest.slice(at)), below = paint(s.set, cur.base, rest.slice(0, at));
        const slot = new Slot(s, below, see, add);
        if (at === 0 && r >= 0 && !anyLock) {
          const error = slot.error + s.layerCost * rest.length;
          if (error < best.error - 1e-7) best = { base: cur.base, layers: rest, error };
        }
        for (const pattern of s.usable)
          for (const color of s.t.dyes) {
            const error = slot.error + slot.delta(s.set.patterns[pattern], color) + s.layerCost * (rest.length + 1);
            if (error < best.error - 1e-7)
              best = { base: cur.base, layers: [...rest.slice(0, at), { pattern, color }, ...rest.slice(at)], error };
          }
      }
      cur = best;
    }
    if (cur.error > start - 1e-6) break;
  }
  return cur;
}

/** Climbs by the exact score, which also sees lines. */
function polish(s: Search, o: FitOptions, b: Banner): Fitted {
  let cur: Fitted = { base: b.base, layers: b.layers, score: exact(s, b) };
  for (let pass = 0; pass < 4; pass++) {
    const start = cur.score;
    const consider = (base: number, layers: Layer[]) => {
      const score = exact(s, { base, layers });
      if (score < cur.score - 1e-7) cur = { base, layers, score };
    };
    if (o.locked?.base === undefined) for (const c of s.t.dyes) consider(c, cur.layers);
    for (let i = 0; i < cur.layers.length; i++) {
      if (o.locked?.layers?.[i]) continue;
      if (!o.locked?.layers?.some(Boolean)) consider(cur.base, cur.layers.filter((_, j) => j !== i));
      if (i >= cur.layers.length) break;
      const before = cur;
      // The fast score picks the shortlist; the exact one decides.
      const rest = before.layers, { see, add } = overlay(s.set, rest.slice(i + 1));
      const slot = new Slot(s, paint(s.set, before.base, rest.slice(0, i)), see, add);
      s.usable
        .flatMap((pattern) => s.t.dyes.map((color) => ({ pattern, color, d: slot.delta(s.set.patterns[pattern], color) })))
        .sort((x, y) => x.d - y.d).slice(0, 40)
        .forEach(({ pattern, color }) => consider(before.base, rest.map((l, j) => (j === i ? { pattern, color } : l))));
    }
    if (cur.score > start - 1e-6) break;
  }
  return cur;
}

/** Finds the best layer stacks for one banner, best first. */
export function fitBanner(set: PatternSet, t: Target, o: FitOptions, onProgress?: (done: number) => void): Fitted[] {
  const s = prepare(set, t, o.access, o.lines ?? LINES);
  let seed = o.seed ?? 7;
  const rand = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
  const bases = o.locked?.base !== undefined ? [o.locked.base] : t.dyes;
  const pool = new Map<string, State>();
  const keep = (st: State) => { const k = st.error.toFixed(5); if (!pool.has(k)) pool.set(k, st); return st; };

  const starts = beamSearch(s, o, bases);
  // Different base colours lead to very different designs, so start from several.
  if (o.rounds === 0) return starts.slice(0, 1).map((b) => { const st = improve(s, o, b, 2); return { base: st.base, layers: st.layers, score: st.error }; });
  const leads: State[] = [];
  for (const st of starts) if (leads.length < 5 && !leads.some((l) => l.base === st.base)) leads.push(st);
  leads.forEach((l) => keep(improve(s, o, l)));
  let cur = [...pool.values()].sort((a, b) => a.error - b.error)[0], best = cur;
  for (let r = 0; r < o.rounds; r++) {
    onProgress?.((0.4 * r) / o.rounds);
    // Shake: scramble a couple of layers, then climb back down.
    const layers = [...cur.layers];
    for (let q = 0; q < 1 + rand(3) && layers.length; q++) {
      const i = rand(layers.length);
      if (!o.locked?.layers?.[i]) layers[i] = { pattern: s.usable[rand(s.usable.length)], color: t.dyes[rand(t.dyes.length)] };
    }
    const error = new Slot(s, paint(set, cur.base, layers), null, null).error + s.layerCost * layers.length;
    const tried = keep(improve(s, o, { base: cur.base, layers, error }));
    if (tried.error < cur.error * 1.01) cur = tried;
    if (tried.error < best.error) best = tried;
    else if (r % 12 === 11) cur = best;
  }
  const finalists = [...pool.values()].sort((a, b) => a.error - b.error).slice(0, Math.max(o.keep, 8));
  const out = new Map<string, Fitted>();
  finalists.forEach((f, i) => {
    const b: Fitted = i < 4 ? polish(s, o, f) : { base: f.base, layers: f.layers, score: exact(s, f) };
    out.set(b.score.toFixed(6), b);
  });
  // Shake up the leader and climb again, now judged by lines as well.
  let lead = [...out.values()].reduce((a, b) => (b.score < a.score ? b : a));
  for (let r = 0; r < o.rounds; r++) {
    onProgress?.(0.4 + (0.6 * r) / o.rounds);
    const layers = [...lead.layers];
    if (layers.length < o.maxLayers) layers.push({ pattern: s.usable[rand(s.usable.length)], color: t.dyes[rand(t.dyes.length)] });
    for (let q = 0; q < 1 + rand(2) && layers.length; q++) {
      const i = rand(layers.length), j = rand(layers.length);
      if (o.locked?.layers?.[i] || o.locked?.layers?.[j]) continue;
      if (rand(3) === 0) [layers[i], layers[j]] = [layers[j], layers[i]];
      else layers[i] = { pattern: s.usable[rand(s.usable.length)], color: t.dyes[rand(t.dyes.length)] };
    }
    const b = polish(s, o, { base: lead.base, layers });
    out.set(b.score.toFixed(6), b);
    if (b.score < lead.score) lead = b;
  }
  onProgress?.(1);
  return [...out.values()].sort((a, b) => a.score - b.score).slice(0, o.keep);
}

/** The same stack seen in a mirror, or null if it uses a pattern with no mirror twin. */
function mirror(set: PatternSet, b: Banner): Banner | null {
  const swap: Record<string, string> = { left: 'right', right: 'left', downleft: 'downright', downright: 'downleft' };
  const lopsided = ['flow', 'globe', 'mojang', 'bricks'];
  const layers: Layer[] = [];
  for (const l of b.layers) {
    const id = set.patterns[l.pattern].id;
    if (lopsided.includes(id)) return null;
    const twin = id === 'half_vertical' ? 'half_vertical_right' : id === 'half_vertical_right' ? 'half_vertical'
      : id.split('_').map((w) => swap[w] ?? w).join('_');
    layers.push({ pattern: set.patterns.findIndex((p) => p.id === twin), color: l.color });
  }
  return { base: b.base, layers };
}

/**
 * Offers every banner its neighbours' designs too, as they are and mirrored. Repeating and
 * symmetrical pictures then come out repeating and symmetrical.
 */
export function shareDesigns(set: PatternSet, targets: Target[], options: Fitted[][], lines = LINES): Fitted[][] {
  return options.map((own, i) => {
    const s = prepare(set, targets[i], 'rare', lines), out = [...own];
    options.forEach((list, j) => {
      for (const b of list) for (const c of [j === i ? null : b, mirror(set, b)])
        if (c) out.push({ base: c.base, layers: c.layers, score: exact(s, c) });
    });
    return out.sort((a, b) => a.score - b.score).slice(0, own.length + 6);
  });
}

/** How like the real picture one banner looks, 0-1. */
export function lookOf(set: PatternSet, t: Target, b: Banner): number {
  const rgb = set.baseRgb[b.base].slice(), lab = new Float32Array(PX * 3);
  for (const l of b.layers) blend(rgb, set.patterns[l.pattern], l.color);
  for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab, i * 3);
  return bannerLook(t.photo, t.stake)(lab);
}

const SEAM = 1.2;
/** Picks one candidate per banner so that colours and lines carry on across the gaps. */
export function matchSeams(set: PatternSet, targets: Target[], options: Fitted[][], cols: number): Fitted[] {
  const pics = options.map((list) => list.map((b) => {
    const rgb = set.baseRgb[b.base].slice(), lab = new Float32Array(PX * 3);
    for (const l of b.layers) blend(rgb, set.patterns[l.pattern], l.color);
    for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab, i * 3);
    return lab;
  }));
  const seam = (a: number, ca: number, b: number, cb: number, vertical: boolean) => {
    let e = 0;
    for (let k = 0; k < (vertical ? BW : BH); k++) {
      const p = vertical ? (BH - 1) * BW + k : k * BW + BW - 1, q = vertical ? k : k * BW;
      const w = Math.min(targets[a].weight[p], targets[b].weight[q]);
      let d2 = 0;
      for (let c = 0; c < 3; c++) {
        const d = pics[a][ca][p * 3 + c] - pics[b][cb][q * 3 + c] - (targets[a].lab[p * 3 + c] - targets[b].lab[q * 3 + c]);
        d2 += d * d;
      }
      e += w * miss(d2);
    }
    return SEAM * e;
  };
  // Where the picture mirrors itself left to right, the banners should as well.
  const twin = (i: number) => i - (i % cols) + (cols - 1 - (i % cols));
  const flip = (p: number) => p - (p % BW) + (BW - 1 - (p % BW));
  const unlike = (a: Float32Array, b: Float32Array, w: Float32Array) => {
    let e = 0;
    for (let p = 0; p < PX; p++) {
      const q = flip(p) * 3, o = p * 3;
      e += w[p] * miss((a[o] - b[q]) ** 2 + (a[o + 1] - b[q + 1]) ** 2 + (a[o + 2] - b[q + 2]) ** 2);
    }
    return e;
  };
  const symmetry = targets.map((t, i) => {
    const j = twin(i), full = t.care.reduce((a, b) => a + b, 0) * TOL2;
    return j === i || j >= targets.length ? 0 : Math.max(0, 1 - (5 * unlike(t.lab, targets[j].lab, t.care)) / full);
  });
  const cost = (i: number, c: number, pick: number[]) => {
    let e = options[i][c].score;
    if (symmetry[i]) e += symmetry[i] * unlike(pics[i][c], pics[twin(i)][pick[twin(i)]], targets[i].care);
    if (i % cols) e += seam(i - 1, pick[i - 1], i, c, false);
    if (i % cols < cols - 1 && i + 1 < options.length) e += seam(i, c, i + 1, pick[i + 1], false);
    if (i >= cols) e += seam(i - cols, pick[i - cols], i, c, true);
    if (i + cols < options.length) e += seam(i, c, i + cols, pick[i + cols], true);
    return e;
  };
  const pick = options.map(() => 0);
  for (let pass = 0, moved = true; pass < 20 && moved; pass++) {
    moved = false;
    options.forEach((list, i) => {
      const costs = list.map((_, c) => cost(i, c, pick)), b = costs.indexOf(Math.min(...costs));
      if (costs[b] < costs[pick[i]] - 1e-9) { pick[i] = b; moved = true; }
    });
  }
  return options.map((list, i) => list[pick[i]]);
}

export const EFFORT = {
  /** For comparing many placements; never the final answer. */
  probe: { beam: 12, rounds: 0 },
  /** For choosing between the few best placements. */
  trial: { beam: 20, rounds: 1 },
  fast: { beam: 60, rounds: 4 },
  normal: { beam: 150, rounds: 14 },
  best: { beam: 300, rounds: 60 },
} as const;
