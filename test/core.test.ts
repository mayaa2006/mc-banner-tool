import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { loadPatterns, PX, renderBanner, renderWall, type Banner } from '../src/core/banner.ts';
import { DYES, rgbToLab } from '../src/core/color.ts';
import { deepSearch, deepViews, drawnView, dyeViews } from '../src/core/deep.ts';
import { giveCommand, oldGiveCommand, placeCommands, shoppingList } from '../src/core/export.ts';
import { colorMatch, EFFORT, fitBanner, lineMatch, matchSeams, scoreBanner, shareDesigns } from '../src/core/fit.ts';
import { perform, plan, solve } from '../src/core/pipeline.ts';
import { likeness } from '../src/core/likeness.ts';
import { simplify, type Picture } from '../src/core/simplify.ts';
import { makeSource, suggestGrids, wallTarget, type Target, type TargetOptions } from '../src/core/target.ts';

const file = new URL('../public/patterns.json', import.meta.url);
if (!existsSync(file)) throw new Error('Run "npm run setup" before the tests.');
const set = loadPatterns(JSON.parse(readFileSync(file, 'utf8')));
const dye = (id: string) => DYES.findIndex((d) => d.id === id);
const layer = (id: string, color: string) => ({ pattern: set.patterns.findIndex((p) => p.id === id), color: dye(color) });

const draw = (width: number, height: number, f: (x: number, y: number) => number): Picture => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const c = f(i % width, Math.floor(i / width));
    data.set([c >> 16, (c >> 8) & 255, c & 255, 255], i * 4);
  }
  return { width, height, data };
};
const place = (pic: Picture, cols: number, rows: number, opt: TargetOptions, detail = 0.5, unit = 5) => {
  const v = simplify(pic, detail, unit);
  return { v, wall: wallTarget(makeSource(v, pic, cols, rows, opt), cols, rows, opt.mode) };
};
const targetOf = (b: Banner): Target => {
  const rgb = renderBanner(set, b), lab = new Float32Array(PX * 3), one = new Float32Array(PX).fill(1);
  for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab, i * 3);
  return { lab, photo: lab, stake: one, weight: one, care: one, dyes: [...new Set([b.base, ...b.layers.map((l) => l.color)])] };
};

test('all 42 patterns load; layers cover and tint as in the game', () => {
  expect(set.patterns).toHaveLength(42);
  expect(set.patterns.filter((p) => p.access === 'free')).toHaveLength(32);
  const px = renderBanner(set, { base: dye('white'), layers: [layer('stripe_left', 'red')] });
  const at = (x: number, y: number) => [...px.slice((y * 20 + x) * 3, (y * 20 + x) * 3 + 3)];
  expect(at(2, 20)[1]).toBeLessThan(60); // red on the viewer's left
  expect(at(17, 20)[1]).toBeGreaterThan(200);
});

test('gaps between wall banners stay see-through', () => {
  const b = { base: 0, layers: [] }, r = renderWall(set, [b, b, b, b], 2);
  expect([r.width, r.height]).toEqual([44, 88]);
  expect(r.data[(10 * 44 + 21) * 4 + 3]).toBe(0);
  expect(r.data[(10 * 44 + 25) * 4 + 3]).toBe(255);
});

test.each<[string, Banner]>([
  ['three layers', { base: dye('white'), layers: [layer('half_horizontal', 'blue'), layer('rhombus', 'red'), layer('border', 'black')] }],
  ['six layers', { base: dye('yellow'), layers: [layer('stripe_bottom', 'red'), layer('cross', 'blue'), layer('triangle_top', 'white'), layer('circle', 'red'), layer('stripe_left', 'blue'), layer('triangles_bottom', 'white')] }],
])('recovers a real banner: %s', (_, b) => {
  const t = targetOf(b), [best] = fitBanner(set, t, { maxLayers: 6, access: 'craft', keep: 4, ...EFFORT.fast });
  expect(lineMatch(set, t, best)).toBeGreaterThan(0.95);
  expect(colorMatch(set, t, best)).toBeGreaterThan(0.95);
}, 60000);

test('getting lines right beats covering more area in the right colour', () => {
  // A thin blue cross on yellow. Plain yellow has more matching area than a slightly shifted cross has.
  const t = targetOf({ base: dye('yellow'), layers: [layer('straight_cross', 'blue')] });
  const plain = { base: dye('yellow'), layers: [] };
  const outlined = { base: dye('yellow'), layers: [layer('straight_cross', 'red')] };
  expect(scoreBanner(set, t, outlined)).toBeLessThan(scoreBanner(set, t, plain));
});

test('obeys layer limit, allowed patterns and locks', () => {
  const t = targetOf({ base: dye('white'), layers: [layer('creeper', 'green'), layer('border', 'red')] });
  const lock = layer('stripe_top', 'black');
  const [b] = fitBanner(set, t, { maxLayers: 3, access: 'free', keep: 2, ...EFFORT.fast, locked: { base: dye('blue'), layers: [null, lock] } });
  expect(b.base).toBe(dye('blue'));
  expect(b.layers[1]).toEqual(lock);
  expect(b.layers.length).toBeLessThanOrEqual(3);
  expect(b.layers.every((l) => set.patterns[l.pattern].access === 'free')).toBe(true);
}, 30000);

test('simplified shapes share edges: every point is covered', () => {
  const pic = draw(200, 300, (x, y) => (Math.hypot(x - 90, y - 100) < 50 ? 0xc02020 : y > 180 + x / 5 ? 0x2040c0 : 0xf0e0b0));
  const { v, wall } = place(pic, 2, 2, { mode: 'stretch', fadeBackground: false });
  expect(v.regions).toHaveLength(3);
  expect(wall.lost).toBe(0);
});

test('only small leftover corners are ignored, not a real background', () => {
  const corner = (r: number) => {
    const { stake } = place(draw(200, 400, (x, y) => (x + y < r ? 0x000000 : 0xf0c040)), 1, 1, { mode: 'stretch', fadeBackground: true }, 0.5, 9).wall;
    return stake[0] / stake[stake.length - 1];
  };
  expect(corner(80)).toBeLessThan(0.6);
  expect(corner(300)).toBeGreaterThan(0.9);
});

test('thin long lines survive simplification', () => {
  const pic = draw(400, 800, (_, y) => (Math.abs(y - 400) < 3 ? 0x2040c0 : 0xf0c040));
  const v = simplify(pic, 0.3, 10); // the line is about half a banner pixel thick
  expect(v.regions.some((r) => r.lab[2] < 0 && r.area > 2000)).toBe(true);
});

test('one-colour picture works, and seams pick one stack per banner', () => {
  const p = plan(set, draw(60, 120, () => 0xb02e26), 2, 1, 0.5, { mode: 'stretch', fadeBackground: true });
  const fits = p.targets.map((t) => fitBanner(set, t, { maxLayers: 6, access: 'free', keep: 3, ...EFFORT.fast }));
  const out = matchSeams(set, p.targets, fits, 2);
  expect(out).toHaveLength(2);
  expect(DYES[out[0].base].id).toBe('red');
  expect(out[0].layers).toHaveLength(0);
}, 30000);

test('grids and exports', () => {
  expect(suggestGrids(666, 1071, 4)[0]).toMatchObject({ cols: 2, rows: 2 });
  expect(suggestGrids(1000, 480, 4)[0]).toMatchObject({ cols: 4, rows: 1 });
  const b = { base: dye('white'), layers: [layer('bricks', 'light_blue')] };
  expect(giveCommand(set, b)).toBe('/give @p white_banner[banner_patterns=[{pattern:bricks,color:light_blue}]]');
  expect(placeCommands(set, [b, b, b, b], 2)[3]).toContain('/setblock ~1 ~1 ~-2 white_wall_banner[facing=south]');
  expect(shoppingList(set, [b, b])).toEqual({ banners: [{ name: 'White Banner', count: 2 }], dyes: [{ name: 'Light Blue Dye', count: 2 }], items: ['Field Masoned Banner Pattern'] });
});

test('mirrored pictures can share a mirrored design', () => {
  const left = { base: dye('white'), layers: [layer('stripe_left', 'red'), layer('half_vertical', 'blue'), layer('diagonal_up_left', 'black'), layer('stripe_downright', 'red')] };
  const right = { base: dye('white'), layers: [layer('stripe_right', 'red'), layer('half_vertical_right', 'blue'), layer('diagonal_up_right', 'black'), layer('stripe_downleft', 'red')] };
  const plain = { base: dye('white'), layers: [], score: 99 };
  const [, best] = shareDesigns(set, [targetOf(left), targetOf(right)], [[{ ...left, score: 0 }], [plain]]);
  expect(best[0].layers).toEqual(right.layers);
});

test('scattered brickwork does not pass for a picture with lines', () => {
  // An arch-like picture: blue surround, pale middle. The old score was fooled by bricks here.
  const pic = draw(200, 400, (x, y) => (x < 68 || x > 132 || y < 135 ? 0x3c44aa : 0xf4f0e0));
  const { wall } = place(pic, 1, 1, { mode: 'stretch', fadeBackground: true });
  const arch = { base: dye('white'), layers: [layer('stripe_left', 'blue'), layer('stripe_right', 'blue'), layer('stripe_top', 'blue')] };
  const bricks = { base: dye('white'), layers: [layer('bricks', 'blue')] };
  expect(likeness(set, wall, [arch], 1)).toBeGreaterThan(likeness(set, wall, [bricks], 1) + 0.3);
});

test('placement search moves a disc onto the circle pattern, and avoids busy patterns', async () => {
  const pic = draw(200, 400, (x, y) => (Math.hypot(x - 100, y - 185) < 56 ? 0xb02e26 : 0xf4f0e0));
  const want = { cols: 1, rows: 1, mode: 'stretch', maxLayers: 6, access: 'craft', lines: 1.5, effort: 'fast' } as const;
  const p = plan(set, pic, 1, 1, 0.5, { mode: 'stretch', fadeBackground: true });
  const [s] = await solve(set, p.source, want, 1, async (t) => perform(set, t));
  expect(s.likeness).toBeGreaterThan(0.8);
  expect(s.banners[0].layers.map((l) => set.patterns[l.pattern].id)).toContain('circle');
}, 60000);

test('the deep search keeps to its limits, scores what it returns and finds a simple banner', () => {
  const rgb = renderBanner(set, { base: dye('white'), layers: [layer('triangle_bottom', 'blue'), layer('stripe_top', 'red')] });
  const pic = draw(100, 200, (x, y) => { const o = (((y / 5) | 0) * 20 + ((x / 5) | 0)) * 3; return ((rgb[o] | 0) << 16) | ((rgb[o + 1] | 0) << 8) | (rgb[o + 2] | 0); });
  const lab = (id: string) => { const m = [0, 0, 0], h = DYES[dye(id)].hex; rgbToLab(h >> 16, (h >> 8) & 255, h & 255, m); return { lab: m, dye: dye(id) }; };
  const search = deepSearch(set, dyeViews(set, deepViews(pic), ['white', 'blue', 'red'].map(lab)));
  const o = { maxLayers: 4, allowed: set.patterns.map((_, i) => i), dyes: [dye('white'), dye('blue'), dye('red')], lines: 1, steps: 60000, seed: 3 };
  const a = search(o), again = search({ ...o, steps: 1, start: a.banner, view: a.view, hot: 1e-6, cold: 1e-7 });
  expect(a.banner.layers.length).toBeLessThanOrEqual(4);
  expect(again.loss).toBeCloseTo(a.loss, 4);
  const made = renderBanner(set, a.banner);
  let off = 0;
  for (let i = 0; i < PX; i++) if (Math.hypot(made[i * 3] - rgb[i * 3], made[i * 3 + 1] - rgb[i * 3 + 1], made[i * 3 + 2] - rgb[i * 3 + 2]) > 60) off++;
  expect(off / PX).toBeLessThan(0.04);
}, 60000);

test('splicing two banners combines what each got right', () => {
  const rgb = renderBanner(set, { base: dye('white'), layers: [layer('stripe_top', 'red'), layer('stripe_bottom', 'blue')] });
  const { view, dyes } = drawnView(set, Float32Array.from({ length: PX * 4 }, (_, i) => (i % 4 === 3 ? 255 : rgb[((i / 4) | 0) * 3 + (i % 4)])));
  const half = (l: ReturnType<typeof layer>) => ({ banner: { base: dye('white'), layers: [l] }, loss: 1, view: 0 });
  const child = deepSearch(set, [view])({ maxLayers: 40, allowed: [0], dyes, lines: 1, steps: 1, seed: 1, hot: 1e-6, cold: 1e-7, parents: [half(layer('stripe_top', 'red')), half(layer('stripe_bottom', 'blue'))] });
  expect(child.banner.layers).toEqual(expect.arrayContaining([layer('stripe_top', 'red'), layer('stripe_bottom', 'blue')]));
  expect(child.loss).toBeLessThan(0.05);
}, 60000);

test('commands for older versions use the short pattern names', () => {
  expect(oldGiveCommand(set, { base: dye('white'), layers: [layer('bricks', 'light_blue')] })).toBe('/give @p white_banner{BlockEntityTag:{Patterns:[{Pattern:"bri",Color:3}]}}');
  expect(oldGiveCommand(set, { base: dye('white'), layers: [layer('flow', 'red')] })).toBeNull();
});
