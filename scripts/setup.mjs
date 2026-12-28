// Downloads the Minecraft Java client from Mojang and extracts the banner
// pattern textures to public/patterns.json. Usage: npm run setup [-- 1.21.4]
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { PNG } from 'pngjs';

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const TEX = 'assets/minecraft/textures/entity/banner/';
const W = 20, H = 40;

// Patterns that need a pattern item in the loom, and how you get the item.
const ITEMS = {
  bricks: ['Field Masoned Banner Pattern', 'craft'],
  curly_border: ['Bordure Indented Banner Pattern', 'craft'],
  flower: ['Flower Charge Banner Pattern', 'craft'],
  creeper: ['Creeper Charge Banner Pattern', 'rare'],
  skull: ['Skull Charge Banner Pattern', 'rare'],
  mojang: ['Thing Banner Pattern', 'rare'],
  globe: ['Globe Banner Pattern', 'rare'],
  piglin: ['Snout Banner Pattern', 'rare'],
  flow: ['Flow Banner Pattern', 'rare'],
  guster: ['Guster Banner Pattern', 'rare'],
};

const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} fetching ${url}`);
  return new Uint8Array(await r.arrayBuffer());
};
const json = async (url) => JSON.parse(strFromU8(await get(url)));

const manifest = await json(MANIFEST);
const want = process.argv[2] ?? manifest.latest.release;
const entry = manifest.versions.find((v) => v.id === want);
if (!entry) throw new Error(`Unknown Minecraft version ${want}`);
const { downloads } = await json(entry.url);
console.log(`Downloading Minecraft ${want} (${(downloads.client.size / 1e6).toFixed(0)} MB)...`);
const jar = await get(downloads.client.url);
if (createHash('sha1').update(jar).digest('hex') !== downloads.client.sha1) throw new Error('Checksum mismatch');

const LANG = 'assets/minecraft/lang/en_us.json';
const files = unzipSync(jar, { filter: (f) => f.name === LANG || (f.name.startsWith(TEX) && f.name.endsWith('.png')) });
const lang = JSON.parse(strFromU8(files[LANG]));

// The visible front of the flag is the 20x40 block at (1,1) of the 64x64 texture.
const face = (name) => {
  const png = PNG.sync.read(Buffer.from(files[`${TEX}${name}.png`]));
  if (png.width !== 64 || png.height !== 64) throw new Error(`Unexpected size for ${name}`);
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) png.data.copy(out, y * W * 4, ((y + 1) * 64 + 1) * 4, ((y + 1) * 64 + 1 + W) * 4);
  return out.toString('base64');
};

const ids = Object.keys(files)
  .filter((f) => f.startsWith(TEX))
  .map((f) => f.slice(TEX.length, -4))
  .filter((id) => id !== 'base' && id !== 'banner_base')
  .sort();
const patterns = ids.map((id) => ({
  id,
  name: (lang[`block.minecraft.banner.${id}.red`] ?? id).replace(/^Red /, ''),
  item: ITEMS[id]?.[0] ?? null,
  access: ITEMS[id]?.[1] ?? 'free',
  rgba: face(id),
}));
mkdirSync('public', { recursive: true });
writeFileSync('public/patterns.json', JSON.stringify({ version: want, base: face('base'), patterns }));
console.log(`Wrote ${patterns.length} patterns to public/patterns.json`);
