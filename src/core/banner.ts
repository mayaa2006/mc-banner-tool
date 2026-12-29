import { DYES, dyeRgb, rgbToLab } from './color.ts';

export const BW = 20, BH = 40, PX = BW * BH;
/** Bare wall between neighbouring wall banners, in banner pixels (the flag is drawn at 2/3 scale). */
export const GAP_X = 4, GAP_Y = 8;
export const SURVIVAL_LAYERS = 6;
/** The unmodded game stops drawing layers after this many, even for banners made with commands. */
export const MAX_LAYERS = 16;
/** The most this tool will use, for games with a mod that lifts the drawing limit. */
export const MODDED_LAYERS = 64;

export type Access = 'free' | 'craft' | 'rare';
export interface PatternFile {
  version: string;
  base: string;
  patterns: { id: string; name: string; item: string | null; access: Access; rgba: string }[];
}
export interface Pattern {
  id: string;
  name: string;
  item: string | null;
  access: Access;
  /** Pixels the pattern touches, with their opacity. */
  idx: Uint16Array;
  alpha: Float32Array;
  /** Per dye: tinted sRGB (0-255) and Lab, three values per entry of idx. */
  rgb: Float32Array[];
  lab: Float32Array[];
}
export interface PatternSet {
  version: string;
  patterns: Pattern[];
  /** Per dye: the plain banner, three values per pixel. */
  baseRgb: Float32Array[];
  baseLab: Float32Array[];
}
export interface Layer { pattern: number; color: number }
export interface Banner { base: number; layers: Layer[] }

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function tint(rgba: Uint8Array, idx: ArrayLike<number>) {
  const rgb: Float32Array[] = [], lab: Float32Array[] = [];
  for (let d = 0; d < DYES.length; d++) {
    const t = dyeRgb(d), r = new Float32Array(idx.length * 3), l = new Float32Array(idx.length * 3);
    for (let k = 0; k < idx.length; k++) {
      for (let c = 0; c < 3; c++) r[k * 3 + c] = (rgba[idx[k] * 4 + c] * t[c]) / 255;
      rgbToLab(r[k * 3], r[k * 3 + 1], r[k * 3 + 2], l, k * 3);
    }
    rgb.push(r);
    lab.push(l);
  }
  return { rgb, lab };
}

export function loadPatterns(file: PatternFile): PatternSet {
  const base = tint(bytes(file.base), Uint16Array.from({ length: PX }, (_, i) => i));
  const patterns = file.patterns.map(({ rgba, ...meta }) => {
    const data = bytes(rgba);
    const idx = Uint16Array.from({ length: PX }, (_, i) => i).filter((i) => data[i * 4 + 3] > 0);
    return { ...meta, idx, alpha: Float32Array.from(idx, (i) => data[i * 4 + 3] / 255), ...tint(data, idx) };
  });
  return { version: file.version, patterns, baseRgb: base.rgb, baseLab: base.lab };
}

/** Draws a banner as the game does (past 16 layers, only with a mod): tinted layers, alpha blended in sRGB. Returns 0-255 RGB floats. */
export function renderBanner(set: PatternSet, b: Banner): Float32Array {
  const out = set.baseRgb[b.base].slice();
  for (const { pattern, color } of b.layers) blend(out, set.patterns[pattern], color);
  return out;
}

export function blend(out: Float32Array, p: Pattern, color: number): void {
  const rgb = p.rgb[color];
  for (let k = 0; k < p.idx.length; k++) {
    const o = p.idx[k] * 3, a = p.alpha[k];
    out[o] += a * (rgb[k * 3] - out[o]);
    out[o + 1] += a * (rgb[k * 3 + 1] - out[o + 1]);
    out[o + 2] += a * (rgb[k * 3 + 2] - out[o + 2]);
  }
}

export const wallSize = (cols: number, rows: number) => ({
  w: cols * BW + (cols - 1) * GAP_X,
  h: rows * BH + (rows - 1) * GAP_Y,
});

/** RGBA picture of the banners as they hang, with see-through gaps. Banners run left to right, top to bottom. */
export function renderWall(set: PatternSet, banners: Banner[], cols: number, scale = 1) {
  const rows = Math.ceil(banners.length / cols), size = wallSize(cols, rows);
  const w = size.w * scale, h = size.h * scale, data = new Uint8ClampedArray(w * h * 4);
  banners.forEach((b, i) => {
    const px = renderBanner(set, b);
    const ox = (i % cols) * (BW + GAP_X) * scale, oy = Math.floor(i / cols) * (BH + GAP_Y) * scale;
    for (let y = 0; y < BH * scale; y++)
      for (let x = 0; x < BW * scale; x++) {
        const s = (Math.floor(y / scale) * BW + Math.floor(x / scale)) * 3, o = ((oy + y) * w + ox + x) * 4;
        data[o] = px[s]; data[o + 1] = px[s + 1]; data[o + 2] = px[s + 2]; data[o + 3] = 255;
      }
  });
  return { width: w, height: h, data };
}
