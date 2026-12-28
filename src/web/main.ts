import { loadPatterns, renderWall, type Access, type Layer, type PatternFile, type PatternSet } from '../core/banner.ts';
import { DYES, labToRgb } from '../core/color.ts';
import { giveCommand, placeCommands, shoppingList } from '../core/export.ts';
import { EFFORT, scoreBanner, type FitOptions, type Fitted } from '../core/fit.ts';
import { likeness } from '../core/likeness.ts';
import { solve, WORK_SIZE, type Solved, type Wanted } from '../core/pipeline.ts';
import type { Picture } from '../core/simplify.ts';
import { suggestGrids, targetPicture, type FitMode } from '../core/target.ts';
import type { Job, Planned } from './worker.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const say = (text: string) => { $('status').textContent = text; };

// --- Workers --------------------------------------------------------------------
type Call = { resolve: (v: any) => void; reject: (e: Error) => void; onProgress?: (p: number) => void };
class Pool {
  private free: Worker[] = [];
  private queue: { job: Job; call: Call }[] = [];
  private live = new Map<number, Call>();
  private next = 0;
  private all: Worker[] = [];
  constructor(private file: PatternFile, readonly size: number) { this.start(); }
  private start() {
    this.free = [];
    for (let i = 0; i < this.size; i++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => {
        const call = this.live.get(data.id);
        if ('progress' in data) return call?.onProgress?.(data.progress);
        this.live.delete(data.id);
        if (data.error) call?.reject(new Error(data.error)); else call?.resolve(data.result);
        this.free.push(w);
        this.pump();
      };
      w.postMessage({ id: -1, job: { kind: 'load', file: this.file } });
      this.all.push(w);
    }
  }
  private pump() {
    while (this.free.length && this.queue.length) {
      const w = this.free.pop()!, { job, call } = this.queue.shift()!, id = this.next++;
      this.live.set(id, call);
      w.postMessage({ id, job });
    }
  }
  run<T>(job: Job, onProgress?: (p: number) => void): Promise<T> {
    return new Promise((resolve, reject) => { this.queue.push({ job, call: { resolve, reject, onProgress } }); this.pump(); });
  }
  /** Drops all work under way. */
  reset() {
    this.all.forEach((w) => w.terminate());
    this.all = []; this.queue = []; this.live.clear();
    this.start();
  }
}

// --- State ----------------------------------------------------------------------
let set: PatternSet, pool: Pool;
let picture: Picture | null = null, planned: Planned | null = null;
let solved: Solved | null = null, banners: Fitted[] = [], locks: boolean[][] = [], doneCols = 1;
let dyes: Record<number, number> = {};
let mask: { width: number; height: number; data: Float32Array } | null = null;
let run = 0; // increases whenever earlier work stops mattering
let busy = false;

const grid = () => ({ cols: clamp(input('cols')), rows: clamp(input('rows')) });
const clamp = (el: HTMLInputElement) => Math.max(1, Math.min(12, Math.round(+el.value) || 1));

function show(canvas: HTMLCanvasElement, p: { width: number; height: number; data: Uint8ClampedArray }) {
  canvas.width = p.width; canvas.height = p.height;
  const image = new ImageData(p.width, p.height);
  image.data.set(p.data);
  canvas.getContext('2d')!.putImageData(image, 0, 0);
}

// --- Picture --------------------------------------------------------------------
async function openFile(file: File | undefined) {
  if (!file) return;
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { return say('That file could not be read as a picture. Try a PNG or JPG.'); }
  const k = Math.min(1, WORK_SIZE / Math.max(bmp.width, bmp.height));
  const c = $<HTMLCanvasElement>('source'), g = c.getContext('2d', { willReadFrequently: true })!;
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  picture = { width: c.width, height: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
  const paint = $<HTMLCanvasElement>('paint');
  paint.width = c.width; paint.height = c.height;
  mask = null; dyes = {};
  $('clearMask').hidden = true;
  $('dropText').textContent = file.name;
  $('empty').hidden = true; $('work').hidden = false;
  $<HTMLFieldSetElement>('controls').disabled = false;
  const picks = suggestGrids(c.width, c.height, 6).slice(0, 4), best = suggestGrids(c.width, c.height, 4)[0];
  $('grids').replaceChildren(...picks.map((p) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = `${p.cols} × ${p.rows}`; b.dataset.grid = `${p.cols}x${p.rows}`;
    b.onclick = () => { setGrid(p.cols, p.rows); replan(); };
    return b;
  }));
  setGrid(best.cols, best.rows);
  await replan();
}

function setGrid(cols: number, rows: number) {
  input('cols').value = String(cols); input('rows').value = String(rows);
  markGrid();
}
function markGrid() {
  const { cols, rows } = grid();
  for (const b of $('grids').children as HTMLCollectionOf<HTMLElement>) b.setAttribute('aria-pressed', String(b.dataset.grid === `${cols}x${rows}`));
}

/** Redraws shapes and goal. Finished banners no longer match them, so they are cleared. */
async function replan() {
  if (!picture) return;
  const mine = ++run;
  if (busy) { pool.reset(); setBusy(false); }
  markGrid();
  say('Simplifying…');
  const { cols, rows } = grid();
  try {
    const p = await pool.run<Planned>({
      kind: 'plan', img: picture, cols, rows, detail: +input('detail').value, dyes,
      opt: { mode: $<HTMLSelectElement>('mode').value as FitMode, fadeBackground: input('fade').checked, mask: mask ?? undefined },
    });
    if (mine !== run) return;
    planned = p;
  } catch (e) { return say(`Could not simplify the picture. ${(e as Error).message}`); }
  banners = []; locks = []; solved = null;
  $('recipes').hidden = true; $('layoutBox').hidden = true; $('match').textContent = '';
  $('svg').innerHTML = planned.svg; // built from numbers only
  show($('goal'), planned.goal);
  show($('result'), { width: planned.goal.width, height: planned.goal.height, data: new Uint8ClampedArray(planned.goal.data.length) });
  $('swatches').replaceChildren(...planned.swatches.map((s, i) => {
    const l = document.createElement('label'), chip = document.createElement('i');
    l.className = 'swatch';
    chip.style.background = `rgb(${labToRgb(...s.lab)})`;
    l.append(chip, '→', select(DYES.map((d) => d.name), s.dye, `Dye for colour ${i + 1}`, (v) => { dyes[i] = v; replan(); }));
    return l;
  }));
  say('Ready.');
}

function select(names: string[], value: number, label: string, change: (v: number) => void) {
  const el = document.createElement('select');
  el.setAttribute('aria-label', label);
  names.forEach((n, i) => el.add(new Option(n, String(i), false, i === value)));
  el.onchange = () => change(+el.value);
  return el;
}

// --- Fitting --------------------------------------------------------------------
const options = (): FitOptions => ({
  maxLayers: +$<HTMLSelectElement>('layers').value,
  access: $<HTMLSelectElement>('access').value as Access,
  lines: +input('lines').value,
  keep: 12,
  ...EFFORT[$<HTMLSelectElement>('effort').value as keyof typeof EFFORT],
});
function setBusy(on: boolean) {
  busy = on;
  $('go').textContent = on ? 'Stop' : 'Make banners';
  $('bar').hidden = !on;
}

async function make() {
  if (busy) { run++; pool.reset(); setBusy(false); return say('Stopped.'); }
  if (!planned) return;
  const mine = ++run, { cols, rows } = grid(), started = performance.now(), bar = $<HTMLProgressElement>('bar');
  const { maxLayers, access, lines } = options();
  const want: Wanted = {
    cols, rows, maxLayers, access, lines: lines!, mode: $<HTMLSelectElement>('mode').value as FitMode,
    effort: $<HTMLSelectElement>('effort').value as Wanted['effort'],
  };
  bar.value = 0;
  setBusy(true);
  say('Trying ways to place the picture…');
  try {
    const found = await solve(set, planned.source, want, pool.size, (task, onProgress) => pool.run(task, onProgress), (p) => {
      if (mine !== run) return;
      bar.value = p;
      if (p >= 0.5) say('Finishing the best ones…');
    });
    if (mine !== run) return;
    doneCols = cols;
    $('layoutBox').hidden = false;
    $('layouts').replaceChildren(...found.map((l, i) => {
      const b = document.createElement('button'), c = document.createElement('canvas');
      c.className = 'wall';
      show(c, renderWall(set, l.banners, cols));
      b.append(c, `Layout ${i + 1}, ${Math.round(100 * l.likeness)}%`);
      b.onclick = () => { if (!busy) useLayout(found, i); };
      return b;
    }));
    useLayout(found, 0);
    say(`Done in ${((performance.now() - started) / 1000).toFixed(0)} seconds.`);
  } catch (e) { if (mine === run) say(`The search failed. ${(e as Error).message}`); }
  if (mine === run) setBusy(false);
}

function useLayout(found: Solved[], n: number) {
  solved = found[n];
  banners = [...solved.banners];
  locks = banners.map((b) => b.layers.map(() => false));
  show($('goal'), targetPicture(solved.wall));
  [...$('layouts').children].forEach((el, i) => el.setAttribute('aria-pressed', String(i === n)));
  draw();
}

/** Searches one banner again, keeping its locked layers. */
async function redo(i: number) {
  if (busy || !solved) return;
  const mine = ++run, b = banners[i];
  setBusy(true);
  say(`Searching banner ${i + 1} again…`);
  const locked = { layers: b.layers.map((l, j) => (locks[i][j] ? { ...l } : null)) };
  const bar = $<HTMLProgressElement>('bar');
  try {
    const [best] = await pool.run<Fitted[]>({ kind: 'fit', target: solved.targets[i], options: { ...options(), locked, seed: 1 + Math.floor(Math.random() * 1e6) } }, (p) => { if (mine === run) bar.value = p; });
    if (mine !== run) return;
    banners[i] = best;
    locks[i] = best.layers.map((_, j) => !!locked.layers[j]);
    draw();
    say(`Banner ${i + 1} updated.`);
  } catch (e) { if (mine === run) say(`The search failed. ${(e as Error).message}`); }
  if (mine === run) setBusy(false);
}

// --- Results --------------------------------------------------------------------
function draw() {
  show($('result'), renderWall(set, banners, doneCols));
  $('match').textContent = `Looks ${Math.round(100 * likeness(set, solved!.wall, banners, doneCols))}% like the picture from a distance`;
  const shop = shoppingList(set, banners);
  $('shop').textContent = [...shop.banners, ...shop.dyes].map((x) => `${x.count} ${x.name}`).concat(shop.items).join(', ');
  $('recipes').hidden = false;
  $('cards').replaceChildren(...banners.map(card));
}

function card(b: Fitted, i: number): HTMLElement {
  const el = document.createElement('article'), c = document.createElement('canvas'), body = document.createElement('div');
  el.className = 'card';
  show(c, renderWall(set, [b], 1));
  const h = document.createElement('h3');
  h.textContent = banners.length > 1 ? `Row ${Math.floor(i / doneCols) + 1}, column ${(i % doneCols) + 1}` : 'Banner';
  const list = document.createElement('ol');
  const change = (layers: Layer[], base = b.base) => {
    banners[i] = { base, layers, score: scoreBanner(set, solved!.targets[i], { base, layers }) };
    draw();
  };
  const row = (...parts: (Node | string)[]) => { const li = document.createElement('li'); li.append(...parts); return li; };
  const names = DYES.map((d) => d.name);
  list.append(row(select(names, b.base, 'Banner colour', (v) => change(b.layers, v)), 'Blank banner'));
  b.layers.forEach((l, j) => {
    const lock = document.createElement('button'), p = set.patterns[l.pattern];
    lock.className = 'lock'; lock.textContent = 'Keep'; lock.setAttribute('aria-pressed', String(locks[i][j]));
    lock.title = 'Keep this layer when searching again';
    lock.onclick = () => { locks[i][j] = !locks[i][j]; lock.setAttribute('aria-pressed', String(locks[i][j])); };
    const set1 = (next: Layer) => { locks[i][j] = true; change(b.layers.map((q, k) => (k === j ? next : q))); };
    const pattern = select(set.patterns.map((q) => q.name + (q.item ? ' (item)' : '')), l.pattern, `Layer ${j + 1} pattern`, (v) => set1({ ...l, pattern: v }));
    if (p.item) pattern.title = `Needs ${p.item}`;
    list.append(row(select(names, l.color, `Layer ${j + 1} dye`, (v) => set1({ ...l, color: v })), pattern, lock));
  });
  const actions = document.createElement('div');
  actions.className = 'row';
  const again = document.createElement('button'), copy = document.createElement('button');
  again.textContent = 'Search again'; again.onclick = () => redo(i);
  copy.textContent = 'Copy command'; copy.onclick = () => copyText(giveCommand(set, b), copy);
  actions.append(again, copy);
  body.append(h, list, actions);
  el.append(c, body);
  return el;
}

async function copyText(text: string, button: HTMLElement) {
  const label = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; } catch { button.textContent = 'Copy blocked by browser'; }
  setTimeout(() => { button.textContent = label; }, 1500);
}

// --- Marking what matters -------------------------------------------------------
function setUpPainting() {
  const c = $<HTMLCanvasElement>('paint'), g = c.getContext('2d', { willReadFrequently: true })!;
  let last: [number, number] | null = null;
  const at = (e: PointerEvent): [number, number] => {
    const r = c.getBoundingClientRect(), k = Math.min(r.width / c.width, r.height / c.height); // object-fit: contain
    return [(e.clientX - r.left - (r.width - c.width * k) / 2) / k, (e.clientY - r.top - (r.height - c.height * k) / 2) / k];
  };
  const stroke = (p: [number, number]) => {
    g.strokeStyle = '#ff2fa0'; g.lineCap = 'round'; g.lineWidth = Math.max(c.width, c.height) / 16;
    g.beginPath(); g.moveTo(...(last ?? p)); g.lineTo(p[0] + 0.01, p[1]); g.stroke();
    last = p;
  };
  c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); stroke(at(e)); };
  c.onpointermove = (e) => { if (last) stroke(at(e)); };
  c.onpointerup = c.onpointercancel = () => {
    if (!last) return;
    last = null;
    const px = g.getImageData(0, 0, c.width, c.height).data;
    mask = { width: c.width, height: c.height, data: Float32Array.from({ length: c.width * c.height }, (_, i) => px[i * 4 + 3] / 255) };
    $('clearMask').hidden = false;
    replan();
  };
  $('clearMask').onclick = () => { g.clearRect(0, 0, c.width, c.height); mask = null; $('clearMask').hidden = true; replan(); };
}

// --- Start ----------------------------------------------------------------------
const labels = () => {
  $('detailOut').textContent = `${Math.round(+input('detail').value * 100)}%`;
  const l = +input('lines').value;
  $('linesOut').textContent = l === 0 ? 'Colour only' : l < 1 ? 'Mostly colour' : l < 3 ? 'Lines first' : 'Almost line art';
};
try {
  const res = await fetch('/patterns.json');
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error();
  const file: PatternFile = await res.json();
  set = loadPatterns(file);
  pool = new Pool(file, Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)));
  labels();
  setUpPainting();
  input('file').onchange = () => openFile(input('file').files?.[0]);
  const drop = $('drop');
  addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  addEventListener('dragleave', () => drop.classList.remove('over'));
  addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); openFile(e.dataTransfer?.files[0]); });
  addEventListener('paste', (e) => { if (e.clipboardData?.files.length) openFile(e.clipboardData.files[0]); });
  for (const id of ['cols', 'rows', 'mode', 'fade']) $(id).onchange = replan;
  // Colours are numbered per simplification, so hand-picked dyes only hold at one detail level.
  input('detail').onchange = () => { dyes = {}; replan(); };
  input('detail').oninput = input('lines').oninput = labels;
  $('go').onclick = make;
  $('copyPlace').onclick = () => copyText(placeCommands(set, banners, doneCols).join('\n'), $('copyPlace'));
  $('save').onclick = () => {
    const c = document.createElement('canvas');
    show(c, renderWall(set, banners, doneCols, 10));
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png'); a.download = 'banners.png'; a.click();
  };
} catch {
  input('file').disabled = true;
  say('Banner patterns are missing. Run "npm run setup", then reload.');
}
