// npm run cli -- picture.png [--grid 2x2] [--detail 0.5] [--fit stretch|contain|cover]
//   [--patterns free|craft|rare] [--effort fast|normal|best] [--layers 6] [--lines 1.5] [--pick 1] [--out out]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { loadPatterns, MAX_LAYERS, renderWall, type Access } from './core/banner.ts';
import { giveCommand, loomSteps, placeCommands, shoppingList } from './core/export.ts';
import { LINES } from './core/fit.ts';
import { plan, solve, WORK_SIZE, type Task, type Wanted } from './core/pipeline.ts';
import { toSvg } from './core/simplify.ts';
import { suggestGrids, targetPicture, type FitMode } from './core/target.ts';
import { DYES, labToRgb } from './core/color.ts';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    grid: { type: 'string' }, detail: { type: 'string', default: '0.5' }, fit: { type: 'string', default: 'stretch' },
    patterns: { type: 'string', default: 'craft' }, effort: { type: 'string', default: 'normal' },
    layers: { type: 'string', default: '6' }, lines: { type: 'string', default: String(LINES) }, pick: { type: 'string', default: '1' }, out: { type: 'string', default: 'out' },
  },
});
const fail = (m: string): never => { console.error(m); process.exit(1); };
const pick = <T extends string>(name: string, value: string, all: readonly T[]): T =>
  all.includes(value as T) ? (value as T) : fail(`--${name} must be one of: ${all.join(', ')}`);

if (!positionals[0]) fail('Usage: npm run cli -- picture.png [--grid 2x2] [--detail 0.5] [--out out]');
const file = new URL('../public/patterns.json', import.meta.url);
if (!existsSync(file)) fail('Run "npm run setup" first to download the banner patterns.');
const patternFile = JSON.parse(readFileSync(file, 'utf8')), set = loadPatterns(patternFile);

const { data, info } = await sharp(positionals[0]).rotate()
  .resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', withoutEnlargement: true })
  .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const best = suggestGrids(info.width, info.height, 4)[0];
const [cols, rows] = (v.grid ?? `${best.cols}x${best.rows}`).split('x').map(Number);
if (!(cols > 0 && rows > 0 && cols * rows <= 64)) fail('--grid must look like 2x2, up to 64 banners');
const detail = Number(v.detail), maxLayers = Number(v.layers);
if (!(detail >= 0 && detail <= 1)) fail('--detail must be from 0 to 1');
if (!(Number.isInteger(maxLayers) && maxLayers >= 1 && maxLayers <= MAX_LAYERS)) fail(`--layers must be 1 to ${MAX_LAYERS}`);

const lineWeight = Number(v.lines);
if (!(lineWeight >= 0 && lineWeight <= 10)) fail('--lines must be from 0 (colour only) to 10');

const want: Wanted = {
  cols, rows, maxLayers, lines: lineWeight, mode: pick<FitMode>('fit', v.fit, ['stretch', 'contain', 'cover']),
  access: pick<Access>('patterns', v.patterns, ['free', 'craft', 'rare']), effort: pick('effort', v.effort, ['fast', 'normal', 'best']),
};
const { vector, swatches, source } = plan(set, { width: info.width, height: info.height, data }, cols, rows, detail, { mode: want.mode, fadeBackground: true });

const size = availableParallelism(), waiting: { task: Task; done: (r: any) => void }[] = [], idle: Worker[] = [], active = new Map<Worker, (r: any) => void>();
const next = () => {
  while (idle.length && waiting.length) {
    const w = idle.pop()!, { task, done } = waiting.shift()!;
    active.set(w, done);
    w.postMessage({ id: 0, task });
  }
};
const pool = Array.from({ length: size }, () => {
  const w = new Worker(new URL('./cli-worker.ts', import.meta.url), { workerData: patternFile });
  w.on('message', ({ result }) => { active.get(w)!(result); idle.push(w); next(); });
  w.on('error', (e) => { throw e; });
  idle.push(w);
  return w;
});
const layouts = await solve(set, source, want, size, (task) => new Promise((done) => { waiting.push({ task, done }); next(); }));
await Promise.all(pool.map((w) => w.terminate()));
const choice = Math.max(1, Math.min(layouts.length, Math.round(Number(v.pick)) || 1)), { banners, wall, likeness, at } = layouts[choice - 1];
console.log(`Using layout ${choice} of ${layouts.length}; compare banners-1.png onwards and choose another with --pick`);
const pct = (x: number) => `${Math.round(100 * x)}%`;
console.log(`Likeness to the picture from afar: ${pct(likeness)}, moved ${[at.dx, at.dy].map(pct).join(' / ')}, zoomed ${[at.zx, at.zy].map(pct).join(' / ')}, bent ${[at.bx, at.by].map(pct).join(' / ')}`);

mkdirSync(v.out, { recursive: true });
const png = (p: { width: number; height: number; data: Uint8ClampedArray }, name: string, scale: number) =>
  sharp(p.data, { raw: { width: p.width, height: p.height, channels: 4 } })
    .resize(p.width * scale, p.height * scale, { kernel: 'nearest' }).png().toFile(`${v.out}/${name}.png`);
await png(renderWall(set, banners, cols), 'banners', 10);
for (const [i, l] of layouts.entries()) await png(renderWall(set, l.banners, cols), `banners-${i + 1}`, 10);
await png(targetPicture(wall), 'target', 10);
writeFileSync(`${v.out}/simplified.svg`, toSvg(vector));

console.log(swatches.map((s) => `rgb(${labToRgb(...s.lab)}) -> ${DYES[s.dye].name}`).join('\n'));
const text: string[] = [];
banners.forEach((b, i) => {
  text.push(`Banner ${i + 1} (row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}): start with a ${DYES[b.base].name} Banner`);
  loomSteps(set, b).forEach((s, j) => text.push(`  ${j + 1}. ${s.text}${s.item ? ` (needs ${s.item})` : ''}`));
  text.push(`  ${giveCommand(set, b)}`, '');
});
const shop = shoppingList(set, banners);
text.push('Shopping list', ...[...shop.banners, ...shop.dyes].map((x) => `  ${x.count} x ${x.name}`), ...shop.items.map((x) => `  1 x ${x}`),
  '', 'Commands are too long for chat, so paste each into a command block.', 'To hang them all, run these from the same command block, with a wall 3 blocks north of it:', ...placeCommands(set, banners, cols));
writeFileSync(`${v.out}/recipe.txt`, text.join('\n') + '\n');
console.log(`\n${text.join('\n')}\n\nSaved to ${v.out}/`);
