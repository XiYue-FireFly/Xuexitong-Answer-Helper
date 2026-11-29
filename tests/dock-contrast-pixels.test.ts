import { it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

it('F-KFXZ7-001: real GPU glyph/background pixel pairs and dock borders meet AA on all three viewports', async () => {
  const output = '.hifox-task/crud/trailblazer-fullstack/kfxz-7/rework-1/vitest-pixels';
  const script = fileURLToPath(new URL('../scripts/check-dock-contrast.mjs', import.meta.url));
  await promisify(execFile)(process.execPath, [script, '--out-dir', output, '--smoke', '--assert'], { windowsHide: true, timeout: 150000, maxBuffer: 2 * 1024 * 1024 });
  const result = JSON.parse(readFileSync(`${output}/results.json`, 'utf8'));
  expect(result.colors).toHaveLength(36);
  expect(result.console).toEqual([]);
  expect(result.colors.every((row: any) => row.info.optics === 'gpu' && row.samples.length >= 3 && row.samples.every((sample: any) => sample.ratio >= 4.5) && row.navigationBorder.ratio >= 4.5)).toBe(true);
}, 180000);
