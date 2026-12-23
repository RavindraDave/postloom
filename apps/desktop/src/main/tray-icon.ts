/**
 * The Postloom mark for the tray (Windows, Linux) and the menu bar (macOS),
 * drawn here so no picture file has to travel with the app.
 *
 * - `colour`: the white mark on the brand colour, like the app icon.
 * - `template`: the mark alone in black. macOS recolours such "template"
 *   pictures itself for light and dark menu bars.
 */
export type TrayIconStyle = 'colour' | 'template';

/** The brand colour of the app icon (#0E6B66). */
const BRAND = { r: 0x0e, g: 0x6b, b: 0x66 };

/** The mark's strokes on a 24-unit grid (as in LoomMark.tsx): x1, y1, x2, y2, opacity. */
const STROKES: readonly (readonly [number, number, number, number, number])[] = [
  [4, 7, 20, 7, 1],
  [4, 12, 20, 12, 0.55],
  [4, 17, 20, 17, 1],
  [8, 4, 8, 20, 0.55],
  [16, 4, 16, 20, 1],
];

/** How many sample points per pixel, each way, to smooth the edges. */
const SAMPLES = 4;

function distanceToStroke(x: number, y: number, [x1, y1, x2, y2]: (typeof STROKES)[number]) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const along = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + along * dx), y - (y1 + along * dy));
}

/** Whether a point (in pixels) is inside the icon's rounded square. */
function insideTile(x: number, y: number, size: number): boolean {
  const radius = size * 0.22;
  const nearestX = Math.max(radius, Math.min(size - radius, x));
  const nearestY = Math.max(radius, Math.min(size - radius, y));
  return Math.hypot(x - nearestX, y - nearestY) <= radius;
}

/**
 * The icon as `size` × `size` pixels: four bytes each, blue, green, red,
 * alpha, with the colours already multiplied by the alpha (what Electron's
 * `nativeImage.createFromBitmap` takes).
 */
export function trayIconBitmap(size: number, style: TrayIconStyle): Uint8Array {
  if (!Number.isInteger(size) || size < 8 || size > 256) throw new RangeError('size');
  const pixels = new Uint8Array(size * size * 4);
  // The mark fills the template picture; on the colour tile it keeps a margin.
  const share = style === 'colour' ? 0.8 : 1;
  const scale = (size * share) / 24;
  const offset = (size - 24 * scale) / 2;
  // Thin lines vanish at tray sizes, so they are drawn a little heavier than in the app icon.
  const halfWidth = 1.25;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let tile = 0;
      let mark = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = px + (sx + 0.5) / SAMPLES;
          const y = py + (sy + 0.5) / SAMPLES;
          if (style === 'colour' && insideTile(x, y, size)) tile += 1;
          const gx = (x - offset) / scale;
          const gy = (y - offset) / scale;
          let strongest = 0;
          for (const stroke of STROKES) {
            if (distanceToStroke(gx, gy, stroke) <= halfWidth) {
              strongest = Math.max(strongest, stroke[4]);
            }
          }
          mark += strongest;
        }
      }
      const points = SAMPLES * SAMPLES;
      const markAlpha = mark / points;
      const at = (py * size + px) * 4;
      if (style === 'template') {
        // Black with alpha: the colour bytes stay 0.
        pixels[at + 3] = Math.round(markAlpha * 255);
        continue;
      }
      const tileAlpha = tile / points;
      // White mark over the brand colour, inside the tile only.
      const white = Math.min(markAlpha, tileAlpha);
      const blend = (channel: number) => Math.round(channel * (tileAlpha - white) + 255 * white);
      pixels[at] = blend(BRAND.b);
      pixels[at + 1] = blend(BRAND.g);
      pixels[at + 2] = blend(BRAND.r);
      pixels[at + 3] = Math.round(tileAlpha * 255);
    }
  }
  return pixels;
}

/** The sizes each system draws its tray or menu-bar icon at: [pixels, scale factor]. */
export function trayIconSizes(platform: 'win32' | 'darwin' | 'linux'): [number, number][] {
  if (platform === 'darwin') {
    return [
      [18, 1],
      [36, 2],
    ];
  }
  if (platform === 'win32') {
    return [
      [16, 1],
      [24, 1.5],
      [32, 2],
    ];
  }
  return [[24, 1]];
}
