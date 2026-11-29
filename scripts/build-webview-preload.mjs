import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await mkdir(path.join(root, 'dist-electron'), { recursive: true });

// Main imports the same pure DOM scroll collector used by the other hosts.
// Bundle the entries into their existing ASAR paths after TypeScript checks.
await build({
  absWorkingDir: root,
  entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/inject.ts'],
  outdir: path.join(root, 'dist-electron'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  packages: 'external',
  logLevel: 'info'
});

await build({
  entryPoints: [path.join(root, 'electron', 'preload-webview.ts')],
  outfile: path.join(root, 'dist-electron', 'preload-webview.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'info'
});
