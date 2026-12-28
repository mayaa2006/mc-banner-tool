import { BH, BW, GAP_X, GAP_Y, renderBanner, type Banner, type PatternSet } from './banner.ts';
import { rgbToLab } from './color.ts';
import type { WallTarget } from './target.ts';

/**
 * How much the finished banners look like the real picture from a few steps away, 0 to 1.
 * Compares shapes and outlines after blurring, so scattered scraps of line earn nothing.
 */
export function likeness(set: PatternSet, wall: WallTarget, banners: Banner[], cols: number): number {
  const { w, h, photo, stake } = wall, n = w * h, valid = new Float32Array(n), made = new Float32Array(n * 3);
  banners.forEach((b, k) => {
    const rgb = renderBanner(set, b), ox = (k % cols) * (BW + GAP_X), oy = Math.floor(k / cols) * (BH + GAP_Y);
    for (let i = 0; i < BW * BH; i++) {
      const o = (oy + ((i / BW) | 0)) * w + ox + (i % BW);
      valid[o] = 1;
      rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], made, o * 3);
    }
  });
  let total = 0;
  for (const sigma of [1.2, 2.5]) {
    const norm = blur(valid, w, h, sigma, 1), a = blur(cut(photo, valid), w, h, sigma, 3), b = blur(cut(made, valid), w, h, sigma, 3);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { a[i * 3 + c] /= norm[i] || 1; b[i * 3 + c] /= norm[i] || 1; }
    // Correlation of shapes in light and colour, both near by and across the wall, then of outlines.
    total += 0.25 * local(a, b, valid, stake, w, h, 3, 4) + 0.25 * local(a, b, valid, stake, w, h, 3, 12)
      + 0.5 * local(outline(a, valid, w, h), outline(b, valid, w, h), valid, stake, w, h, 1, 5);
  }
  return Math.max(0, total / 2);
}

const cut = (a: Float32Array, valid: Float32Array) => a.map((v, i) => v * valid[(i / 3) | 0]);

/** Structural similarity over windows of the given size. */
function local(a: Float32Array, b: Float32Array, valid: Float32Array, stake: Float32Array, w: number, h: number, ch: number, sigma: number): number {
  const n = w * h, norm = blur(valid, w, h, sigma, 1), num = new Float32Array(n), den = new Float32Array(n);
  const m = (f: (i: number) => number) => {
    const q = new Float32Array(n * ch);
    for (let i = 0; i < n * ch; i++) q[i] = f(i) * valid[(i / ch) | 0];
    return blur(q, w, h, sigma, ch);
  };
  const ma = m((i) => a[i]), mb = m((i) => b[i]), aa = m((i) => a[i] * a[i]), bb = m((i) => b[i] * b[i]), ab = m((i) => a[i] * b[i]);
  for (let i = 0; i < n * ch; i++) {
    const p = (i / ch) | 0, k = norm[p] || 1, x = ma[i] / k, y = mb[i] / k;
    num[p] += 2 * (ab[i] / k - x * y);
    den[p] += aa[i] / k - x * x + bb[i] / k - y * y;
  }
  let s = 0, t = 0;
  // Busy places count for more than flat ones, where there is nothing to get right.
  for (let i = 0; i < n; i++) if (valid[i]) { const g = stake[i] * Math.sqrt(den[i] + 1e-4); s += (g * (num[i] + 1e-3)) / (den[i] + 1e-3); t += g; }
  return s / t;
}

function outline(a: Float32Array, valid: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let s = 0;
    for (const j of [x < w - 1 ? i + 1 : -1, y < h - 1 ? i + w : -1])
      if (j >= 0 && valid[i] && valid[j]) for (let c = 0; c < 3; c++) s += (a[i * 3 + c] - a[j * 3 + c]) ** 2;
    out[i] = Math.sqrt(s);
  }
  return out;
}

function blur(a: Float32Array, w: number, h: number, sigma: number, ch: number): Float32Array {
  // Three box blurs come close to a bell curve, at a cost that does not grow with its width.
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  let src = a;
  for (let pass = 0; pass < 3; pass++) for (const [len, lines, step, side] of [[w, h, 1, w], [h, w, w, 1]]) {
    const out = new Float32Array(src.length);
    for (let q = 0; q < lines; q++) for (let c = 0; c < ch; c++) {
      let t = 0;
      const at = (p: number) => (q * side + p * step) * ch + c;
      for (let p = 0; p < Math.min(r, len); p++) t += src[at(p)];
      for (let p = 0; p < len; p++) {
        if (p + r < len) t += src[at(p + r)];
        if (p - r - 1 >= 0) t -= src[at(p - r - 1)];
        out[at(p)] = t / (2 * r + 1);
      }
    }
    src = out;
  }
  return src;
}

// --- Quick version for one banner, run many thousands of times inside the search ------
// Works on 2x2 blocks: exact outline positions are the line score's job, not this one's.
const HW = BW / 2, HH = BH / 2, HN = HW * HH, CH = 4;
const tmp = new Float32Array(HN * CH);
/** Box average of radius r, both ways, in place. Channels are kept side by side. */
function soften(a: Float32Array, r: number): void {
  for (let axis = 0; axis < 2; axis++) {
    const len = axis ? HH : HW, lines = axis ? HW : HH, step = (axis ? HW : 1) * CH, side = (axis ? 1 : HW) * CH;
    for (let q = 0; q < lines; q++) for (let c = 0; c < CH; c++) {
      const start = q * side + c;
      let t = 0, n = 0;
      for (let p = 0; p < r; p++) { t += a[start + p * step]; n++; }
      for (let p = 0; p < len; p++) {
        if (p + r < len) { t += a[start + (p + r) * step]; n++; }
        if (p - r - 1 >= 0) { t -= a[start + (p - r - 1) * step]; n--; }
        tmp[start + p * step] = t / n;
      }
    }
    a.set(tmp);
  }
}
/** Light, two of colour, and outline strength, seen from afar. */
function glance(lab: Float32Array, r: number, out: Float32Array): void {
  for (let y = 0; y < HH; y++) for (let x = 0; x < HW; x++) {
    const s = (y * 2 * BW + x * 2) * 3, o = (y * HW + x) * CH;
    for (let c = 0; c < 3; c++) out[o + c] = (lab[s + c] + lab[s + 3 + c] + lab[s + BW * 3 + c] + lab[s + BW * 3 + 3 + c]) / 4;
  }
  soften(out, r);
  for (let y = 0; y < HH; y++) for (let x = 0; x < HW; x++) {
    const o = (y * HW + x) * CH;
    let e = 0;
    for (let c = 0; c < 3; c++) {
      if (x < HW - 1) e += (out[o + c] - out[o + CH + c]) ** 2;
      if (y < HH - 1) e += (out[o + c] - out[o + HW * CH + c]) ** 2;
    }
    out[o + 3] = Math.sqrt(e);
  }
}

/** Like likeness(), for one banner. The picture's side is worked out once. */
export function bannerLook(photo: Float32Array, stake: Float32Array): (made: Float32Array) => number {
  const make = () => new Float32Array(HN * CH), WIN = 3;
  const heed = Float32Array.from({ length: HN }, (_, i) => {
    const s = ((i / HW) | 0) * 2 * BW + (i % HW) * 2;
    return (stake[s] + stake[s + 1] + stake[s + BW] + stake[s + BW + 1]) / 4;
  });
  const scales = [1, 2].map((r) => {
    const a = make();
    glance(photo, r, a);
    const ma = a.slice(), va = a.map((v) => v * v);
    soften(ma, WIN); soften(va, WIN);
    return { r, a, ma, va: va.map((v, i) => Math.max(0, v - ma[i] ** 2)) };
  });
  const b = make(), sq = make(), mix = make();
  return (made) => {
    let total = 0;
    for (const { r, a, ma, va } of scales) {
      glance(made, r, b);
      for (let i = 0; i < HN * CH; i++) { sq[i] = b[i] * b[i]; mix[i] = a[i] * b[i]; }
      soften(b, WIN); soften(sq, WIN); soften(mix, WIN);
      let s = 0, t = 0, es = 0, et = 0;
      for (let i = 0; i < HN; i++) {
        const o = i * CH, e = o + 3;
        let cov = 0, v = 0;
        for (let c = o; c < e; c++) { cov += 2 * (mix[c] - ma[c] * b[c]); v += va[c] + sq[c] - b[c] * b[c]; }
        const g = heed[i] * Math.sqrt(Math.max(0, v) + 1e-4), ev = va[e] + sq[e] - b[e] * b[e], eg = heed[i] * Math.sqrt(Math.max(0, ev) + 1e-5);
        s += (g * (cov + 1e-3)) / (v + 1e-3); t += g;
        es += (eg * (2 * (mix[e] - ma[e] * b[e]) + 1e-4)) / (ev + 1e-4); et += eg;
      }
      total += 0.5 * (s / t) + 0.5 * (es / et);
    }
    return total / scales.length;
  };
}
