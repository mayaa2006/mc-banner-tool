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
| `--fit` | `stretch`, `contain`, `cover` |
| `--patterns` | `craft` (loom and easily crafted), `free` (loom only), `rare` (all) |
| `--effort` | `normal`, `fast`, `best` |
| `--layers` | `6` (survival limit), up to 16 with commands |

## How it works

1. **Simplify** (`src/core/simplify.ts`): group colours, drop specks, keep long thin lines, trace to polygons.
2. **Goal** (`src/core/target.ts`): give each colour a dye, draw the shapes at banner resolution including
   the bare wall between banners, and weight pixels near lines highest.
3. **Search** (`src/core/fit.ts`): build layer stacks, then repeatedly swap, move and recolour layers. The
   score puts lines in the right place ahead of area in the right colour. Finally, pick the combination of
   banners that lines up best across the gaps.
4. **Export** (`src/core/export.ts`): loom steps, shopping list and commands (Java 1.20.5 or later).

`npm test` runs the tests (after `npm run setup`).
