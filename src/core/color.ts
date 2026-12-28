/** Dye tints the game multiplies banner textures by (CommonColors.TEXTURE_TINT_COLORS). */
export const DYES = [
  { id: 'white', name: 'White', hex: 0xf9fffe },
  { id: 'orange', name: 'Orange', hex: 0xf9801d },
  { id: 'magenta', name: 'Magenta', hex: 0xc74ebd },
  { id: 'light_blue', name: 'Light Blue', hex: 0x3ab3da },
  { id: 'yellow', name: 'Yellow', hex: 0xfed83d },
  { id: 'lime', name: 'Lime', hex: 0x80c71f },
  { id: 'pink', name: 'Pink', hex: 0xf38baa },
  { id: 'gray', name: 'Gray', hex: 0x474f52 },
  { id: 'light_gray', name: 'Light Gray', hex: 0x9d9d97 },
  { id: 'cyan', name: 'Cyan', hex: 0x169c9c },
  { id: 'purple', name: 'Purple', hex: 0x8932b8 },
  { id: 'blue', name: 'Blue', hex: 0x3c44aa },
  { id: 'brown', name: 'Brown', hex: 0x835432 },
  { id: 'green', name: 'Green', hex: 0x5e7c16 },
  { id: 'red', name: 'Red', hex: 0xb02e26 },
  { id: 'black', name: 'Black', hex: 0x1d1d21 },
] as const;

export const dyeRgb = (i: number): [number, number, number] => {
  const h = DYES[i].hex;
  return [h >> 16, (h >> 8) & 255, h & 255];
};

/** Chroma is stretched so that hue mistakes cost about as much as lightness ones. */
export const CHROMA = 1.8;

const LIN = new Float64Array(256 * 16 + 1);
for (let i = 0; i < LIN.length; i++) {
  const c = i / (256 * 16) * (256 / 255);
  LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB (0-255, fractional allowed) to OKLab with stretched chroma, written to out[o..o+2]. */
export function rgbToLab(r: number, g: number, b: number, out: Float32Array | Float64Array | number[], o = 0): void {
  const R = LIN[(r * 16 + 0.5) | 0], G = LIN[(g * 16 + 0.5) | 0], B = LIN[(b * 16 + 0.5) | 0];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = CHROMA * (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s);
  out[o + 2] = CHROMA * (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);
}

export function labToRgb(L: number, A: number, B: number): [number, number, number] {
  const a = A / CHROMA, b = B / CHROMA;
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const g = (c: number) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  };
  return [
    g(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    g(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
