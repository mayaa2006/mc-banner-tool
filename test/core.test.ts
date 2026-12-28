import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { loadPatterns, PX, renderBanner, renderWall, type Banner } from '../src/core/banner.ts';
import { DYES, rgbToLab } from '../src/core/color.ts';
import { giveCommand, placeCommands, shoppingList } from '../src/core/export.ts';
import { colorMatch, EFFORT, fitBanner, lineMatch, matchSeams, scoreBanner, shareDesigns } from '../src/core/fit.ts';
import { plan } from '../src/core/pipeline.ts';
import { simplify, type Picture } from '../src/core/simplify.ts';
import { suggestGrids, wallTarget, type Target } from '../src/core/target.ts';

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
const targetOf = (b: Banner): Target => {
  const rgb = renderBanner(set, b), lab = new Float32Array(PX * 3), one = new Float32Array(PX).fill(1);
  for (let i = 0; i < PX; i++) rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], lab, i * 3);
  return { lab, weight: one, care: one, dyes: [...new Set([b.base, ...b.layers.map((l) => l.color)])] };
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
  const v = simplify(pic, 0.5, 5);
  expect(v.regions).toHaveLength(3);
  const wall = wallTarget(v, 2, 2, { mode: 'stretch', fadeBackground: false });
  expect(Math.min(...wall.weight)).toBeGreaterThan(0.15); // uncovered points would get 0.1 or less
});

test('only small leftover corners are ignored, not a real background', () => {
  const corner = (r: number) => {
    const v = simplify(draw(200, 400, (x, y) => (x + y < r ? 0x000000 : 0xf0c040)), 0.5, 9);
    return wallTarget(v, 1, 1, { mode: 'stretch', fadeBackground: true }).care[0];
  };
  expect(corner(80)).toBeLessThan(0.3);
  expect(corner(300)).toBeGreaterThanOrEqual(1);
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
  expect(giveCommand(set, b)).toBe('/give @s minecraft:white_banner[minecraft:banner_patterns=[{pattern:"minecraft:bricks",color:"light_blue"}]] 1');
  expect(placeCommands(set, [b, b, b, b], 2)[3]).toContain('/setblock ~1 ~1 ~-2 minecraft:white_wall_banner[facing=south]');
  expect(shoppingList(set, [b, b])).toEqual({ banners: [{ name: 'White Banner', count: 2 }], dyes: [{ name: 'Light Blue Dye', count: 2 }], items: ['Field Masoned Banner Pattern'] });
});

test('mirrored pictures can share a mirrored design', () => {
  const left = { base: dye('white'), layers: [layer('stripe_left', 'red'), layer('half_vertical', 'blue'), layer('diagonal_up_left', 'black'), layer('stripe_downright', 'red')] };
  const right = { base: dye('white'), layers: [layer('stripe_right', 'red'), layer('half_vertical_right', 'blue'), layer('diagonal_up_right', 'black'), layer('stripe_downleft', 'red')] };
  const plain = { base: dye('white'), layers: [], score: 99 };
  const [, best] = shareDesigns(set, [targetOf(left), targetOf(right)], [[{ ...left, score: 0 }], [plain]]);
  expect(best[0].layers).toEqual(right.layers);
});
