import { labToRgb, rgbToLab } from './color.ts';

export interface Picture { width: number; height: number; data: Uint8Array | Uint8ClampedArray }
export interface Region {
  /** Closed outlines in working-pixel coordinates [x0, y0, x1, y1, ...]; holes included, fill even-odd. */
  loops: number[][];
  lab: [number, number, number];
  area: number;
  /** Touches the frame and matches the colour of the picture's corners. */
  background: boolean;
}
export interface VectorImage { width: number; height: number; regions: Region[] }

/**
 * Reduces a picture to a few flat-coloured polygons.
 * @param detail 0 (bold shapes only) to 1 (keep nearly everything a banner pixel can show)
 * @param unit working pixels per banner pixel, so "small" means small on the banner
 */
export function simplify(img: Picture, detail: number, unit: number): VectorImage {
  const { width: w, height: h } = img, n = w * h;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = img.data[i * 4 + 3] / 255; // see-through areas count as white
    rgbToLab(...([0, 1, 2].map((c) => img.data[i * 4 + c] * a + 255 * (1 - a)) as [number, number, number]), lab, i * 3);
  }
  let labels = cluster(lab, n, Math.round(5 + detail * 13));
  const r = Math.max(1, Math.round(unit * (0.75 - 0.6 * detail)));
  const raw = labels;
  for (let i = 0; i < 2; i++) labels = majority(labels, w, h, r);
  const lines = findLines(raw, labels, lab, w, h, unit, unit * (9 - 6 * detail));
  labels = labels.map((l, i) => (lines[i] >= 0 ? lines[i] : l));
  const { comp, count } = mergeSmall(labels, lab, w, h, unit * unit * (14 * (1 - detail) ** 2 + 1), lines);

  // A shape's colour comes from pixels that had it all along, not ones the clean-up handed it.
  const sum = new Float64Array(count * 4), areas = new Float64Array(count), native = new Uint32Array(count);
  for (let i = 0; i < n; i++) { areas[comp[i]]++; if (raw[i] === labels[i]) native[comp[i]]++; }
  const counts = (i: number) => raw[i] === labels[i] || !native[comp[i]];
  for (let i = 0; i < n; i++) {
    if (!counts(i)) continue;
    const c = comp[i] * 4;
    sum[c] += lab[i * 3]; sum[c + 1] += lab[i * 3 + 1]; sum[c + 2] += lab[i * 3 + 2]; sum[c + 3]++;
  }
  const mean = Array.from({ length: count }, (_, c) => [0, 1, 2].map((k) => sum[c * 4 + k] / sum[c * 4 + 3]));
  const core = new Float64Array(count * 4);
  for (let i = 0; i < n; i++) {
    if (!counts(i)) continue;
    const c = comp[i], m = mean[c];
    const d = Math.hypot(lab[i * 3] - m[0], lab[i * 3 + 1] - m[1], lab[i * 3 + 2] - m[2]);
    const wt = 1 / (0.0004 + d * d);
    for (let k = 0; k < 3; k++) core[c * 4 + k] += wt * lab[i * 3 + k];
    core[c * 4 + 3] += wt;
  }

  const corners = [0, w - 1, n - w, n - 1].map((i) => comp[i]);
  const loops = trace(comp, w, h, count, unit * (0.5 - 0.35 * detail));
  const regions = loops.map((ls, c): Region => ({
    loops: ls,
    lab: [0, 1, 2].map((k) => core[c * 4 + k] / core[c * 4 + 3]) as Region['lab'],
    area: areas[c],
    background: corners.includes(c),
  }));
  return { width: w, height: h, regions: regions.sort((a, b) => b.area - a.area) };
}

export function toSvg(v: VectorImage): string {
  const paths = v.regions.map((r) => {
    const [R, G, B] = labToRgb(...r.lab), fill = `rgb(${R},${G},${B})`;
    const d = r.loops.map((l) => {
      let s = '';
      for (let i = 0; i < l.length; i += 2) s += `${i ? 'L' : 'M'}${+l[i].toFixed(1)} ${+l[i + 1].toFixed(1)}`;
      return s + 'Z';
    }).join('');
    return `<path fill="${fill}" stroke="${fill}" stroke-width=".4" fill-rule="evenodd" d="${d}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${v.width} ${v.height}">${paths.join('')}</svg>`;
}

/** k-means in Lab with deterministic farthest-point seeding; near-identical clusters are joined. */
function cluster(lab: Float32Array, n: number, k: number): Int32Array {
  const step = Math.max(1, Math.floor(n / 20000)), pts: number[] = [];
  for (let i = 0; i < n; i += step) pts.push(i);
  const d2 = (i: number, c: number[]) =>
    (lab[i * 3] - c[0]) ** 2 + (lab[i * 3 + 1] - c[1]) ** 2 + (lab[i * 3 + 2] - c[2]) ** 2;
  let seed = 1;
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const at = (i: number) => [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
  let centers = [at(pts[pts.length >> 1])];
  const near = pts.map((i) => d2(i, centers[0]));
  while (centers.length < k) {
    let t = rand() * near.reduce((a, b) => a + b, 0), j = 0;
    if (t < 1e-9) break;
    while (j < pts.length - 1 && (t -= near[j]) > 0) j++;
    const c = at(pts[j]);
    centers.push(c);
    pts.forEach((i, q) => { near[q] = Math.min(near[q], d2(i, c)); });
  }
  const closest = (i: number) => {
    let best = 0, bd = Infinity;
    for (let c = 0; c < centers.length; c++) { const d = d2(i, centers[c]); if (d < bd) { bd = d; best = c; } }
    return best;
  };
  for (let it = 0; it < 12; it++) {
    const s = centers.map(() => [0, 0, 0, 0]);
    for (const i of pts) { const c = s[closest(i)]; c[0] += lab[i * 3]; c[1] += lab[i * 3 + 1]; c[2] += lab[i * 3 + 2]; c[3]++; }
    centers = centers.map((c, j) => (s[j][3] ? [s[j][0] / s[j][3], s[j][1] / s[j][3], s[j][2] / s[j][3]] : c));
  }
  const alias = centers.map((_, i) => i);
  for (let i = 0; i < centers.length; i++)
    for (let j = 0; j < i; j++)
      if (alias[j] === j && Math.hypot(...centers[i].map((v, q) => v - centers[j][q])) < 0.05) { alias[i] = j; break; }
  return Int32Array.from({ length: n }, (_, i) => alias[closest(i)]);
}

/** Replaces each label with the commonest one in the surrounding square: wipes out thin lines, keeps edges. */
function majority(labels: Int32Array, w: number, h: number, r: number): Int32Array {
  const k = labels.reduce((a, b) => Math.max(a, b), 0) + 1, out = new Int32Array(labels.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r), cnt = new Int32Array(k);
    const column = (x: number, s: number) => { for (let q = y0; q <= y1; q++) cnt[labels[q * w + x]] += s; };
    for (let x = 0; x < Math.min(r, w); x++) column(x, 1);
    for (let x = 0; x < w; x++) {
      if (x + r < w) column(x + r, 1);
      if (x - r - 1 >= 0) column(x - r - 1, -1);
      let best = labels[y * w + x];
      for (let c = 0; c < k; c++) if (cnt[c] > cnt[best]) best = c;
      out[y * w + x] = best;
    }
  }
  return out;
}

/**
 * Finds long thin strokes that the clean-up wiped out, thickened to about one banner pixel so
 * they survive. Hairlines much thinner than that are skipped: those are usually ink outlines
 * around a shape whose own edge is already kept.
 */
function findLines(raw: Int32Array, clean: Int32Array, lab: Float32Array, w: number, h: number, unit: number, minLength: number): Int32Array {
  const n = w * h, out = new Int32Array(n).fill(-1), k = raw.reduce((a, b) => Math.max(a, b), 0) + 1;
  const mean = Array.from({ length: k }, () => [0, 0, 0, 0]);
  for (let i = 0; i < n; i++) { const m = mean[raw[i]]; for (let c = 0; c < 3; c++) m[c] += lab[i * 3 + c]; m[3]++; }
  const contrast = (a: number, b: number) => Math.hypot(...[0, 1, 2].map((c) => mean[a][c] / mean[a][3] - mean[b][c] / mean[b][3]));
  const thin = Math.max(1, Math.round(unit * 0.12)), half = Math.max(1, Math.round(unit / 2)), gap = Math.round(unit * 0.6);
  // Scan along rows (horizontal strokes), then along columns (vertical ones).
  for (const [len, across, step, side] of [[w, h, 1, w], [h, w, w, 1]]) {
    const hit = new Uint8Array(n);
    for (let q = 0; q < across; q++) for (let p = 0; p < len; p++) {
      const i = q * side + p * step, l = raw[i];
      if (clean[i] === l || contrast(l, clean[i]) < 0.15) continue;
      let t = 1;
      for (let d = 1; q - d >= 0 && raw[i - d * side] === l && t <= unit * 1.6; d++) t++;
      for (let d = 1; q + d < across && raw[i + d * side] === l && t <= unit * 1.6; d++) t++;
      if (t > thin && t <= unit * 1.6) hit[i] = 1;
    }
    // Follow each stroke along its length, letting it wander sideways and skip small breaks.
    const used = new Uint8Array(n);
    for (let p0 = 0; p0 < len; p0++) for (let q0 = 0; q0 < across; q0++) {
      const s = q0 * side + p0 * step;
      if (!hit[s] || used[s]) continue;
      const path: [number, number][] = [];
      let q = q0, miss = 0;
      for (let p = p0; p < len && miss <= gap; p++) {
        let at = -1;
        for (let d = 0; d <= 2 && at < 0; d++) for (const e of [q - d, q + d])
          if (e >= 0 && e < across && hit[e * side + p * step] && raw[e * side + p * step] === raw[s]) { at = e; break; }
        if (at < 0) { miss++; continue; }
        miss = 0;
        // Settle on the middle of the stroke.
        let a = at, b = at;
        const own = (e: number) => e >= 0 && e < across && raw[e * side + p * step] === raw[s];
        while (own(a - 1) && at - a < unit * 2) a--;
        while (own(b + 1) && b - at < unit * 2) b++;
        for (let e = a; e <= b; e++) used[e * side + p * step] = 1;
        q = (a + b) >> 1;
        path.push([p, q]);
      }
      if (path.length < minLength || path.length < 0.7 * (path[path.length - 1][0] - p0 + 1)) continue;
      // Nearly level or upright strokes become exactly so: a one-pixel wobble looks like a break.
      const mids = path.map((c) => c[1]).sort((a, b) => a - b), mid = mids[mids.length >> 1];
      const straight = mids[Math.floor(mids.length * 0.95)] - mids[Math.floor(mids.length * 0.05)] < unit * 1.5;
      path.forEach(([p, own], j) => {
        const m = straight ? mid : own;
        // Bridge the breaks so the line stays whole.
        const end = path[j + 1]?.[0] ?? p + 1;
        for (let x = p; x < end; x++) for (let e = Math.max(0, m - half); e < Math.min(across, m + half); e++) out[e * side + x * step] = raw[s];
      });
    }
  }
  return out;
}

/** Splits labels into connected areas and folds small ones into the neighbour they blend with best. */
function mergeSmall(labels: Int32Array, lab: Float32Array, w: number, h: number, minArea: number, lines: Int32Array) {
  const n = w * h, comp = new Int32Array(n).fill(-1), stack: number[] = [];
  const area: number[] = [], color: number[][] = [], line: number[] = [];
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0) continue;
    const id = area.length, sum = [0, 0, 0];
    let a = 0, onLine = 0;
    comp[s] = id; stack.push(s);
    while (stack.length) {
      const i = stack.pop()!, x = i % w;
      a++;
      if (lines[i] >= 0) onLine++;
      for (let c = 0; c < 3; c++) sum[c] += lab[i * 3 + c];
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < n && comp[j] < 0 && labels[j] === labels[s]) { comp[j] = id; stack.push(j); }
    }
    area.push(a); line.push(onLine / a); color.push(sum.map((v) => v / a));
  }
  const adj = area.map(() => new Map<number, number>());
  const link = (a: number, b: number) => {
    if (a === b) return;
    adj[a].set(b, (adj[a].get(b) ?? 0) + 1); adj[b].set(a, (adj[b].get(a) ?? 0) + 1);
  };
  for (let i = 0; i < n; i++) {
    if ((i + 1) % w) link(comp[i], comp[i + 1]);
    if (i + w < n) link(comp[i], comp[i + w]);
  }
  const parent = area.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const queue = area.map((_, i) => i).filter((i) => area[i] < minArea && line[i] < 0.5).sort((a, b) => area[a] - area[b]);
  for (const id of queue) {
    if (parent[id] !== id || area[id] >= minArea || !adj[id].size) continue;
    let best = -1, score = -1;
    for (const [o, border] of adj[id]) {
      const d = Math.hypot(...color[id].map((v, c) => v - color[o][c]));
      const s = border / (0.08 + d);
      if (s > score) { score = s; best = o; }
    }
    parent[id] = best;
    // The big area keeps its colour unless the two are of similar size.
    if (area[id] > area[best]) color[best] = color[id];
    area[best] += area[id];
    for (const [o, border] of adj[id]) {
      adj[o].delete(id);
      if (o === best) continue;
      adj[o].set(best, (adj[o].get(best) ?? 0) + border);
      adj[best].set(o, (adj[best].get(o) ?? 0) + border);
    }
    // It may still be small: put it back at the end of the line.
    if (area[best] < minArea) queue.push(best);
  }
  const index = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const root = find(comp[i]);
    if (!index.has(root)) index.set(root, index.size);
    comp[i] = index.get(root)!;
  }
  return { comp, count: index.size };
}

/**
 * Turns the area map into polygons. Outlines are cut where three areas meet, and each
 * piece is simplified once in a fixed direction, so neighbours share exact edges with no cracks.
 */
function trace(comp: Int32Array, w: number, h: number, count: number, eps: number): number[][][] {
  const W = w + 1, at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : comp[y * w + x]);
  // Directions: 0 right, 1 down, 2 left, 3 up; the area is on the right-hand side of travel.
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const inside = (c: number, x: number, y: number, d: number) => {
    const [rx, ry, lx, ly] = [[0, 0, 0, -1], [-1, 0, 0, 0], [-1, -1, -1, 0], [0, -1, -1, -1]][d];
    return at(x + rx, y + ry) === c && at(x + lx, y + ly) !== c;
  };
  const junction = (v: number) => {
    const x = v % W, y = (v / W) | 0;
    const s = [at(x - 1, y - 1), at(x, y - 1), at(x, y), at(x - 1, y)];
    return s.filter((q, i) => q !== s[(i + 1) % 4]).length > 2 || ((x === 0 || x === w) && (y === 0 || y === h));
  };
  const cache = new Map<string, number[]>();
  const simplifyArc = (arc: number[]): number[] => {
    // Same arc seen from the other side comes reversed: pick one direction for both.
    const a = arc[0], b = arc[arc.length - 1];
    const flip = a > b || (a === b && arc[1] > arc[arc.length - 2]);
    const v = flip ? [...arc].reverse() : arc, key = `${v[0]},${v[1]},${v[v.length - 1]},${v[v.length - 2]}`;
    let s = cache.get(key);
    if (!s) cache.set(key, (s = douglasPeucker(v, W, eps)));
    return flip ? [...s].reverse() : s;
  };
  const seen = new Uint8Array(W * (h + 1) * 4), out: number[][][] = Array.from({ length: count }, () => []);
  for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) for (let d = 0; d < 4; d += 2) {
    const c = d === 0 ? at(x, y) : at(x - 1, y - 1);
    if (c < 0 || seen[(y * W + x) * 4 + d] || !inside(c, x, y, d)) continue;
    const loop: number[] = [];
    let cx = x, cy = y, dir = d;
    while (!seen[(cy * W + cx) * 4 + dir]) {
      seen[(cy * W + cx) * 4 + dir] = 1;
      loop.push(cy * W + cx);
      cx += DX[dir]; cy += DY[dir];
      for (const t of [1, 0, 3]) if (inside(c, cx, cy, (dir + t) % 4)) { dir = (dir + t) % 4; break; }
    }
    const cuts = loop.map((v, i) => (junction(v) ? i : -1)).filter((i) => i >= 0);
    if (!cuts.length) {
      // No shared corners: cut at two far-apart points both sides will agree on.
      let a = 0;
      loop.forEach((v, i) => { if (v < loop[a]) a = i; });
      const dist = (v: number) => ((v % W) - (loop[a] % W)) ** 2 + (((v / W) | 0) - ((loop[a] / W) | 0)) ** 2;
      let b = a;
      loop.forEach((v, i) => { if (dist(v) > dist(loop[b]) || (dist(v) === dist(loop[b]) && v < loop[b])) b = i; });
      cuts.push(...[a, b].sort((p, q) => p - q));
    }
    const pts: number[] = [];
    cuts.forEach((s, i) => {
      const e = cuts[(i + 1) % cuts.length], arc = [loop[s]];
      for (let j = (s + 1) % loop.length; ; j = (j + 1) % loop.length) { arc.push(loop[j]); if (j === e) break; }
      for (const v of simplifyArc(arc).slice(0, -1)) pts.push(v % W, (v / W) | 0);
    });
    if (pts.length >= 6) out[c].push(pts);
  }
  return out;
}

function douglasPeucker(v: number[], W: number, eps: number): number[] {
  const keep = new Uint8Array(v.length);
  keep[0] = keep[v.length - 1] = 1;
  const stack = [[0, v.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = v[a] % W, ay = (v[a] / W) | 0, dx = (v[b] % W) - ax, dy = ((v[b] / W) | 0) - ay, len = Math.hypot(dx, dy);
    let far = -1, fd = eps;
    for (let i = a + 1; i < b; i++) {
      const px = (v[i] % W) - ax, py = ((v[i] / W) | 0) - ay;
      const d = len ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
      if (d > fd) { fd = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return v.filter((_, i) => keep[i]);
}
