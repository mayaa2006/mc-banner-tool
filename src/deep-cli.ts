// npm run deep -- picture.png [--layers 16] [--minutes 5] [--rare 1] [--lines 1] [--dyes "0=white 1=yellow"] [--old] [--from out/found.json] [--goals folder] [--breed 3] [--out out]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { loadPatterns, MAX_LAYERS, MODDED_LAYERS, renderWall } from './core/banner.ts';
import { DYES, labToRgb } from './core/color.ts';
import { deepViews, drawnView, dyeViews, type DeepOptions, type DeepResult } from './core/deep.ts';
import { giveCommand, loomSteps, oldGiveCommand } from './core/export.ts';
import { plan, WORK_SIZE } from './core/pipeline.ts';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    layers: { type: 'string', default: '16' }, minutes: { type: 'string', default: '5' }, rare: { type: 'string', default: '1' }, lines: { type: 'string', default: '1' },
    steps: { type: 'string', default: '6' }, seed: { type: 'string', default: '1' }, detail: { type: 'string', default: '0.7' },
    dyes: { type: 'string', default: '' }, from: { type: 'string', default: '' }, goals: { type: 'string', default: '' }, breed: { type: 'string', default: '0' }, old: { type: 'boolean', default: false }, out: { type: 'string', default: 'out' },
  },
});
const fail = (m: string): never => { console.error(m); process.exit(1); };
const number = (name: 'layers' | 'minutes' | 'rare' | 'lines' | 'steps' | 'seed' | 'detail' | 'breed', low: number, high: number) => {
  const x = Number(v[name]);
  return x >= low && x <= high ? x : fail(`--${name} must be from ${low} to ${high}`);
};
if (!positionals[0]) fail('Usage: npm run deep -- picture.png [--layers 16] [--minutes 5] [--out out]');
const maxLayers = Math.round(number('layers', 1, MODDED_LAYERS)), minutes = number('minutes', 0, 600), rare = number('rare', 0, 2), lines = number('lines', 0, 10);
const steps = Math.round(number('steps', 0.01, 200) * 1e6), detail = number('detail', 0, 1), breed = number('breed', 0, 600);
let seed = Math.round(number('seed', 0, 1e6));
const path = new URL('../public/patterns.json', import.meta.url);
if (!existsSync(path)) fail('Run "npm run setup" first to download the banner patterns.');
const file = JSON.parse(readFileSync(path, 'utf8')), set = loadPatterns(file);

const { data, info } = await sharp(positionals[0]).rotate().resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const picture = { width: info.width, height: info.height, data }, chosen: Record<number, number> = {};
for (const part of v.dyes.split(/[\s,]+/).filter(Boolean)) {
  const [n, id] = part.split('='), dye = DYES.findIndex((d) => d.id === id);
  if (!(Number(n) >= 0) || dye < 0) fail(`--dyes: "${part}" should look like 0=light_blue`);
  chosen[Number(n)] = dye;
}
const { swatches } = plan(set, picture, 1, 1, detail, { mode: 'stretch', fadeBackground: true }, chosen);
console.log(swatches.map((s, i) => `${i}: rgb(${labToRgb(...s.lab)}) -> ${DYES[s.dye].name}`).join('\n'));
// Goals drawn by hand (20x40 PNGs, opacity = importance) take the picture's place. The search picks whichever it can match best.
const drawn = v.goals ? await Promise.all(readdirSync(v.goals).filter((f) => f.endsWith('.png')).sort().slice(0, 256).map(async (f) => {
  const g = await sharp(`${v.goals}/${f}`).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (g.info.width !== 20 || g.info.height !== 40) fail(`${f} must be 20 by 40 pixels`);
  return drawnView(set, g.data, Number(/-h([\d.]+)\.png$/.exec(f)?.[1] ?? 0));
})) : [];
const views = drawn.length ? drawn.map((d) => d.view) : dyeViews(set, deepViews(picture), swatches, rare);
const dyes = [...new Set(drawn.length ? drawn.flatMap((d) => d.dyes) : swatches.map((s) => s.dye))];
// Fades would let it blend everything to mud; the newest two patterns are left out on request.
const allowed = set.patterns.map((_, i) => i).filter((i) => !set.patterns[i].id.startsWith('gradient') && !(v.old && ['flow', 'guster'].includes(set.patterns[i].id)));

// Earlier results to improve on: heated only a little, so their design survives.
const starts: DeepResult[] = v.from ? v.from.split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8'))) : [], warm = [0.003, 0.006, 0.01, 0.015];
let turn = 0;
const found: DeepResult[] = [], started = Date.now();
await Promise.all(Array.from({ length: availableParallelism() }, () => new Promise<void>((done, failed) => {
  const w = new Worker(new URL('./deep-worker.ts', import.meta.url), { workerData: { file, views } });
  let last = Date.now();
  const go = () => {
    const n = turn++, start = starts[n % (starts.length || 1)];
    const extra = start ? { start: { ...start.banner, layers: start.banner.layers.slice(0, maxLayers) }, view: start.view, hot: warm[Math.floor(n / starts.length) % warm.length] } : { hot: 0.03 };
    w.postMessage({ maxLayers, allowed, dyes, lines, steps, seed: seed++, ...extra } satisfies DeepOptions);
  };
  w.on('error', failed);
  w.on('message', (r: DeepResult) => {
    found.push(r);
    const now = Date.now(), took = now - last;
    last = now;
    console.log(`Attempt ${found.length}: ${r.loss.toFixed(4)} with ${r.banner.layers.length} layers (lower is better), ${Math.round((now - started) / 1000)}s`);
    if (now - started + took < minutes * 60000) go(); else w.terminate().then(() => done());
  });
  go();
})));
found.sort((a, b) => a.loss - b.loss);
// Attempts often get different parts right: splice them, refine the offspring, keep the fittest.
if (breed) {
  let parents = found.slice(), births = 0;
  const t0 = Date.now(), chance = () => Math.random();
  const trim = () => { parents = parents.sort((a, b) => a.loss - b.loss).filter((r, i, l) => i === 0 || r.loss > l[i - 1].loss + 1e-4).slice(0, 24); };
  trim();
  await Promise.all(Array.from({ length: availableParallelism() }, () => new Promise<void>((done, failed) => {
    const w = new Worker(new URL('./deep-worker.ts', import.meta.url), { workerData: { file, views } });
    const go = () => {
      const a = Math.floor(parents.length * chance() ** 1.5);
      let b = Math.floor(parents.length * chance());
      if (b === a) b = (a + 1) % parents.length;
      w.postMessage({ maxLayers, allowed, dyes, lines, steps: Math.round(steps / 8), seed: seed++, parents: [parents[a], parents[b]], hot: [0.001, 0.003, 0.006, 0.012][births++ % 4] } satisfies DeepOptions);
    };
    w.on('error', failed);
    w.on('message', (r: DeepResult) => {
      found.push(r);
      if (r.loss < parents[0].loss - 1e-5) console.log(`Offspring ${births}: ${r.loss.toFixed(4)} with ${r.banner.layers.length} layers, ${Math.round((Date.now() - t0) / 1000)}s`);
      parents.push(r);
      trim();
      if (Date.now() - t0 < breed * 60000) go(); else w.terminate().then(() => done());
    });
    go();
  })));
  found.sort((a, b) => a.loss - b.loss);
}
const best = found.filter((r, i) => i === 0 || r.loss > found[i - 1].loss + 1e-5).slice(0, 6);

mkdirSync(v.out, { recursive: true });
const save = (p: { width: number; height: number; data: Uint8ClampedArray | Uint8Array }, channels: 3 | 4, name: string) =>
  sharp(p.data, { raw: { width: p.width, height: p.height, channels } }).resize(p.width * 20, p.height * 20, { kernel: 'nearest' }).png().toFile(`${v.out}/${name}.png`);
const goal = views[best[0].view].lab;
await save({ width: 20, height: 40, data: Uint8Array.from(Array.from({ length: 800 }, (_, i) => labToRgb(goal[i * 3], goal[i * 3 + 1], goal[i * 3 + 2])).flat()) }, 3, 'goal');
const text: string[] = [];
for (const [i, { banner, loss }] of best.entries()) {
  await save(renderWall(set, [banner], 1), 4, `banner-${i + 1}`);
  text.push(`Banner ${i + 1} (${loss.toFixed(4)}, ${banner.layers.length} layers): start with a ${DYES[banner.base].name} Banner`,
    ...loomSteps(set, banner).map((s, j) => `  ${j + 1}. ${s.text}${s.item ? ` (needs ${s.item})` : ''}`),
    '', 'Java 1.20.5 and later:', giveCommand(set, banner), '', 'Java 1.20.4 and earlier:', oldGiveCommand(set, banner) ?? 'Uses a newer pattern. Search again with --old.', '');
}
if (maxLayers > MAX_LAYERS) text.push(`The unmodded game draws only the first ${MAX_LAYERS} layers, so a mod must lift the drawing limit.`);
text.push('Paste commands into a command block; they are too long for chat.');
writeFileSync(`${v.out}/recipe.txt`, text.join('\n') + '\n');
writeFileSync(`${v.out}/found.json`, JSON.stringify(best));
console.log(`Saved the best ${best.length} to ${v.out}/`);
