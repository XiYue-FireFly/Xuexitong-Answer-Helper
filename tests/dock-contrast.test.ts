import { describe, expect, it } from 'vitest';
import { computeDockBackdropTones } from '../src/mobile/useDockGlass';
import { createDefaultLiquidGlassSettings, resolveDockGlassOpticsProfile } from '../src/desktop/liquidGlassStore';
import { dockRelativeLuminance, dockContrastRatio, guardDockComposite, type DockRgb } from '../src/mobile/dockContrast';

describe('F-KFXZ7-001 composite dock contrast', () => {
  it('selects dark ink for light glass over black after the material tint, not white ink for the source page', () => {
    const settings = createDefaultLiquidGlassSettings();
    settings.advanced.contentReadability = 0;
    const profile = resolveDockGlassOpticsProfile(settings, 'light');
    expect(computeDockBackdropTones(0, false, profile)).toMatchObject({ sceneTone: 'dark', backdropTone: 'light' });
  });
  it('keeps the final quantized material readable for every palette over extreme RGB mixtures', () => {
    const ink = { light: [[22, 46, 78], [9, 60, 143]], dark: [[240, 246, 255], [197, 227, 255], [240, 247, 255]] };
    for (const theme of ['light', 'dark'] as const) {
      for (const r of [0, .1, .25, .5, .75, 1]) for (const g of [0, .1, .25, .5, .75, 1]) for (const b of [0, .1, .25, .5, .75, 1]) {
        const background = guardDockComposite([r, g, b], theme === 'dark').map(value => Math.round(value * 255) / 255) as [number, number, number];
        for (const foreground of ink[theme]) expect(dockContrastRatio(foreground.map(value => value / 255) as unknown as DockRgb, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('compresses only unsafe luminance and retains scene variation instead of replacing it with a solid tint', () => {
    const light: DockRgb = [.8, .85, .95], dark: DockRgb = [.03, .06, .1];
    expect(guardDockComposite(light, false)).toEqual(light);
    expect(guardDockComposite(dark, true)).toEqual(dark);
    for (const polarity of [false, true]) {
      const black = guardDockComposite([0, 0, 0], polarity), white = guardDockComposite([1, 1, 1], polarity);
      expect(dockRelativeLuminance(white) - dockRelativeLuminance(black)).toBeGreaterThan(.05);
    }
  });
});
