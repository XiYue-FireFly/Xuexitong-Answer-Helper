import { describe, expect, it } from 'vitest';
import { dockBounds } from '../src/ui/dockState';
import { DOCK_COLLAPSE_ANCHORS, DOCK_EDGES, sanitizeDockPreferences, updateDockPreferences, reloadDockPreferences } from '../src/ui/dockPreferences';
import { createDefaultLiquidGlassSettings, resolveDockGlassOpticsProfile, LIQUID_GLASS_ADVANCED_KEYS, updateLiquidGlassAdvanced } from '../src/desktop/liquidGlassStore';
import { computeCanvasBackbufferSize, resolveGlassUniformValues } from '../src/mobile/glassRenderer';
import { computeLiquidGlassCssVars } from '../src/desktop/liquidGlassRuntime';

describe('KFXZ7 received dock/glass changes C01/C02/C04', () => {
  for (const edge of DOCK_EDGES) for (const anchor of DOCK_COLLAPSE_ANCHORS) {
    it(`positions ${anchor} on ${edge} independently of expanded geometry`, () => {
      const area = { x: 10, y: 90, width: 400, height: 600 };
      const position = { anchor, offset: { xRatio: .25, yRatio: .75 } };
      const rect = dockBounds(edge, true, 7, area, position);
      expect(rect.left).toBeGreaterThanOrEqual(24); expect(rect.top).toBeGreaterThanOrEqual(104);
      expect(rect.left + rect.width).toBeLessThanOrEqual(396); expect(rect.top + rect.height).toBeLessThanOrEqual(676);
      if (anchor === 'top-left') expect([rect.left, rect.top]).toEqual([24, 104]);
      if (anchor === 'bottom-right') expect([rect.left, rect.top]).toEqual([334, 614]);
      if (anchor === 'auto') expect(rect).toEqual(dockBounds(edge, true, 7, area));
      expect(dockBounds(edge, false, 7, area, position)).toEqual(dockBounds(edge, false, 7, area));
    });
  }
  for (const width of [0, 1, 20, 60]) it(`clamps custom coordinates inside a tiny ${width}px area`, () => {
    const rect = dockBounds('bottom', true, 7, { x: 13, y: 29, width, height: width }, { anchor: 'custom', offset: { xRatio: 1, yRatio: 1 } });
    expect(rect.width).toBeGreaterThanOrEqual(0); expect(rect.height).toBeGreaterThanOrEqual(0);
    expect(rect.left).toBeGreaterThanOrEqual(13); expect(rect.top).toBeGreaterThanOrEqual(29);
    expect(rect.left + rect.width).toBeLessThanOrEqual(13 + width); expect(rect.top + rect.height).toBeLessThanOrEqual(29 + width);
  });
  it('sanitizes read and write entries, preserves legacy defaults and survives rejected storage', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) || null, setItem: (key: string, value: string) => { data.set(key, value); } } as Storage;
    expect(sanitizeDockPreferences({ edge: 'right' })).toMatchObject({ collapseAnchor: 'auto', collapseOffset: { xRatio: 0, yRatio: 1 } });
    updateDockPreferences({ collapseAnchor: 'custom', collapseOffset: { xRatio: -2, yRatio: 5 } }, storage);
    expect(reloadDockPreferences(storage).collapseOffset).toEqual({ xRatio: 0, yRatio: 1 });
    expect(updateDockPreferences({ collapseOffset: { xRatio: NaN, yRatio: Infinity } }, storage).collapseOffset).toEqual({ xRatio: 0, yRatio: 1 });
    expect(updateDockPreferences({ collapseAnchor: 'top-right' }, { ...storage, setItem: () => { throw Error('quota'); } }).collapseAnchor).toBe('top-right');
    reloadDockPreferences({ ...storage, getItem: () => '{broken' });
  });
  it('feeds the same normalized optical sliders to GPU and CSS, and gates GPU on settings', () => {
    const defaults = createDefaultLiquidGlassSettings();
    for (const theme of ['light', 'dark'] as const) for (const key of LIQUID_GLASS_ADVANCED_KEYS) for (const value of [0, .5, 1]) {
      const settings = updateLiquidGlassAdvanced(defaults, { [key]: value });
      const profile = resolveDockGlassOpticsProfile(settings, theme);
      const uniforms = resolveGlassUniformValues({ x: 0, width: 60, lift: 0, stretch: 0, light: 0, dark: theme === 'dark', originX: 0, originY: 0, optics: profile });
      expect(uniforms.tint).toEqual(profile.tint); expect(profile.tintRgb).toEqual(theme === 'light' ? [241, 248, 255] : [14, 25, 45]);
      if (key !== 'headerBlurExtent') expect(uniforms[key]).toBe(value);
      expect(parseFloat(computeLiquidGlassCssVars(settings)['--lg-blur-px'])).toBeGreaterThan(0);
    }
    for (const settings of [{ ...defaults, enabled: false }, { ...defaults, scenes: { ...defaults.scenes, dock: false } }, { ...defaults, androidCompatGlass: true }]) expect(resolveDockGlassOpticsProfile(settings, 'dark').useGpu).toBe(false);
  });
  it('keeps the backbuffer during shrink frames and resizes after motion or growth', () => {
    for (const width of [599, 450, 300, 62]) expect(computeCanvasBackbufferSize(600, 90, width, 86, true)).toEqual({ width: 600, height: 90, resized: false });
    expect(computeCanvasBackbufferSize(600, 90, 62, 86, false)).toEqual({ width: 62, height: 86, resized: true });
    const grow = computeCanvasBackbufferSize(62, 86, 1400, 90, true);
    expect(grow.width).toBeGreaterThanOrEqual(1400); expect(grow.height).toBeGreaterThanOrEqual(90);
  });
});
