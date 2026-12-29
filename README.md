# Banner Maker

Turns a picture into Minecraft (Java Edition) banner patterns, for one banner or a wall of them.

## Start

Needs Node 22.18 or later.

```
npm install
npm run setup    # downloads Minecraft from Mojang and extracts the banner textures
npm run dev      # open the address it prints
```

`npm run setup -- 1.21.4` uses another game version. The textures belong to Mojang, so they stay on
your machine and are not in this repository. Don't publish a built copy that contains them.

From the command line:

```
npm run cli -- picture.png --grid 2x2 --out out
```

| Option | Values (default first) |
| --- | --- |
| `--grid` | best fit up to 4 banners, or `COLSxROWS` |
| `--detail` | `0.5`; 0 is bold shapes only, 1 keeps the most |
| `--lines` | `1.5`; 0 scores colour only, 4 is almost line art |
| `--pick` | `1`; which of the finished layouts to write the recipe for |
| `--fit` | `stretch`, `contain`, `cover` |
| `--patterns` | `craft` (loom and easily crafted), `free` (loom only), `rare` (all) |
| `--effort` | `normal`, `fast`, `best` |
| `--layers` | `6` (survival limit), up to 16 with commands |

### One banner, as close as it gets

```
npm run deep -- picture.png --layers 16 --minutes 5 --out out
```

Spends minutes on a single banner, using all patterns, and compares every pixel with the real picture.
`--layers` goes up to 64, but **the unmodded game draws only the first 16**. Mods that merely raise the loom
limit, such as Infinite Banner Patterns, do not change that; "Limitless" Banners (26.1 and later) does,
once `maxPatterns` in its `limitless-banners.json` is raised from 16.
`--dyes "0=white 1=yellow"` overrides the colour choices it prints, `--rare` (default 1) says how much small,
unusual colours count, `--from out/found.json`
improves on earlier results, for instance with more layers, `--breed 5` spends five more
minutes splicing the best attempts together, `--goals folder` aims at 20x40 pictures you drew yourself (opacity
says how much a pixel matters; several files let the search pick the easiest), and `--old` keeps to patterns that exist in 1.20.4 and earlier.

## How it works

1. **Simplify** (`src/core/simplify.ts`): group colours, drop specks, keep long thin lines, trace to polygons.
2. **Goal** (`src/core/target.ts`): give each colour a dye and keep only the few shapes per banner that
   layers can draw. Long outlines and rare accent colours rank highest.
3. **Search** (`src/core/pipeline.ts`, `src/core/fit.ts`): try many small shifts, zooms and bends of the
   picture so shapes land where patterns are, then finish the best. Lines in the right place count ahead of
   area in the right colour, and every candidate is compared with the original picture as seen from a
   distance (`src/core/likeness.ts`). Busy patterns such as bricks are used only where the picture has
   that texture, and fades only when lines are turned down.
4. **Export** (`src/core/export.ts`): loom steps, shopping list and commands (Java 1.20.5 or later).

`npm test` runs the tests (after `npm run setup`).

`src/core/deep.c` is the inner loop of the deep search. After changing it, run `scripts/build-deep.sh`.
