import { describe, expect, it } from 'vitest';
import { trayIconBitmap, trayIconSizes } from './tray-icon';

const pixel = (bitmap: Uint8Array, size: number, x: number, y: number) => [
  ...bitmap.subarray((y * size + x) * 4, (y * size + x) * 4 + 4),
];

describe('the tray icon', () => {
  it('draws the white mark on the brand colour, with see-through corners', () => {
    const size = 32;
    const icon = trayIconBitmap(size, 'colour');
    expect(icon).toHaveLength(size * size * 4);
    // A corner is outside the rounded square.
    expect(pixel(icon, size, 0, 0)).toEqual([0, 0, 0, 0]);
    // Between the lines: the brand colour (blue, green, red, alpha).
    expect(pixel(icon, size, 13, 12)).toEqual([0x66, 0x6b, 0x0e, 255]);
    // On the full-strength right-hand thread: white.
    expect(pixel(icon, size, 20, 13)).toEqual([255, 255, 255, 255]);
  });

  it('draws the mark alone in black for the macOS menu bar', () => {
    const size = 36;
    const icon = trayIconBitmap(size, 'template');
    for (let at = 0; at < icon.length; at += 4) {
      expect(icon[at]! + icon[at + 1]! + icon[at + 2]!).toBe(0);
    }
    // Nothing in the corner, solid on a full-strength thread, fainter on a soft one.
    expect(pixel(icon, size, 0, 0)[3]).toBe(0);
    expect(pixel(icon, size, 24, 14)[3]).toBe(255);
    const soft = pixel(icon, size, 12, 14)[3]!;
    expect(soft).toBeGreaterThan(100);
    expect(soft).toBeLessThan(200);
  });

  it('never has a colour stronger than its alpha', () => {
    const icon = trayIconBitmap(24, 'colour');
    for (let at = 0; at < icon.length; at += 4) {
      expect(Math.max(icon[at]!, icon[at + 1]!, icon[at + 2]!)).toBeLessThanOrEqual(icon[at + 3]!);
    }
  });

  it('refuses sizes that make no sense', () => {
    expect(() => trayIconBitmap(4, 'colour')).toThrow(RangeError);
    expect(() => trayIconBitmap(16.5, 'colour')).toThrow(RangeError);
    expect(() => trayIconBitmap(1024, 'template')).toThrow(RangeError);
  });

  it('offers the sizes each system draws at', () => {
    expect(trayIconSizes('darwin')).toEqual([
      [18, 1],
      [36, 2],
    ]);
    expect(trayIconSizes('win32').map(([size]) => size)).toEqual([16, 24, 32]);
    expect(trayIconSizes('linux')).toEqual([[24, 1]]);
  });
});
