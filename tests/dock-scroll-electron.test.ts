import { it, expect } from 'vitest';
import { _electron } from 'playwright-core';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

async function serve(html: (url: string) => string) {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html(req.url || '/'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture socket missing');
  return { server, url: 'http://127.0.0.1:' + address.port };
}

function close(server: Server) {
  server.closeAllConnections();
  return new Promise<void>(resolve => server.close(() => resolve()));
}

it('collapses the real Electron Dock on cross-origin scroll, resets on navigation and ignores tiny frames', async () => {
  const output = process.env.DOCK_SCROLL_EVIDENCE_DIR;
  const scratchBase = path.join(process.cwd(), 'node_modules', '.cache');
  await mkdir(scratchBase, { recursive: true });
  const scratch = await mkdtemp(path.join(scratchBase, 'dock-scroll-test-'));
  const child = await serve(url => `<!doctype html><style>
    body{margin:0;min-height:2800px;background:#f0f4fa}
    .scroller{width:320px;height:180px;overflow:auto;display:inline-block;margin:8px}
    .scroller div{height:1100px;background:linear-gradient(#aaccff,#eef)}
    </style><h1>Owned fixture ${url}</h1>
    <div id="one" class="scroller"><div>Container one</div></div>
    <div id="two" class="scroller"><div>Container two</div></div>
    <div id="small" class="scroller" style="width:100px"><div>Small</div></div>
    ${url === '/page2' ? '<iframe id="nested" src="/nested" width="400" height="220"></iframe>' : ''}`);
  const shell = await serve(url => url === '/same-origin'
    ? '<!doctype html><style>body{min-height:250vh}</style>Same-source child'
    : `<!doctype html><style>body{height:100vh;margin:0;overflow:hidden}iframe{border:0}</style>
      <iframe id="course" src="${child.url}/page1" width="800" height="500"></iframe>
      <iframe src="${child.url}/tiny" width="1" height="1"></iframe>`);
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  const steps: string[] = [];
  const pageErrors: string[] = [];
  try {
    const appDir = path.join(scratch, 'app'), userData = path.join(scratch, 'profile');
    await mkdir(userData, { recursive: true });
    await mkdir(appDir, { recursive: true });
    await writeFile(path.join(appDir, 'package.json'), await readFile('package.json'));
    const home = shell.url + '/';
    const settings = { mockModeUrl: home, allowRealPageAutomation: true };
    await writeFile(path.join(userData, 'studypilot_db.json'), JSON.stringify({ settings, history: [], knowledgeBase: [] }));
    execFileSync(process.execPath, [require.resolve('vite/package.json').replace(/package\.json$/, 'bin/vite.js'),
      'build', '--outDir', path.join(appDir, 'dist')], { stdio: 'pipe', timeout: 90_000 });
    await build({
      entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/preload-webview.ts'],
      outdir: path.join(appDir, 'dist-electron'), bundle: true, platform: 'node', target: 'node20',
      format: 'cjs', packages: 'external',
    });
    // The unpackaged Electron warning logger tries to parse the relative
    // script URL in the file: shell. Same-origin policy remains enabled.
    const env = {
      ...process.env, NODE_ENV: 'production', ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      APPDATA: path.join(scratch, 'Roaming'), LOCALAPPDATA: path.join(scratch, 'Local'),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: require('electron'), args: [appDir, '--user-data-dir=' + userData], env });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => pageErrors.push(error.stack || String(error)));
    await page.locator('.desktop-shell').waitFor();
    await page.evaluate(settings => {
      localStorage.setItem('studypilot_start_notice_v2', '1');
      localStorage.setItem('studypilot_settings_v3', JSON.stringify(settings));
    }, settings);
    await page.reload();
    const webview = page.locator('webview[data-active-browser="true"]');
    await webview.waitFor();
    await page.locator('.browser-address input').fill(home);
    await page.locator('.browser-address input').press('Enter');
    await page.waitForFunction(url => {
      try { return (document.querySelector('webview[data-active-browser="true"]') as any)?.getURL() === url; }
      catch { return false; }
    }, home);
    const id = await webview.evaluate(view => (view as any).getWebContentsId());
    const execute = (url: string, code: string) => app!.evaluate(async ({ webContents }, input) => {
      const guest = webContents.fromId(input.id);
      const frame = guest?.mainFrame.framesInSubtree.find(candidate => candidate.url === input.url);
      return frame ? { found: true, value: await frame.executeJavaScript(input.code) } : { found: false };
    }, { id, url, code });
    const evaluate = async (url: string, code: string) => {
      let result: Awaited<ReturnType<typeof execute>>;
      await expect.poll(async () => {
        result = await execute(url, 'document.readyState');
        return result.found ? result.value : '';
      }, { timeout: 10_000 }).toBe('complete');
      result = await execute(url, code);
      expect(result.found).toBe(true);
      return result.value;
    };
    const dock = page.locator('.adaptive-dock');
    const collapsed = () => dock.evaluate(node => node.classList.contains('is-collapsed'));
    const expectDock = async (value: boolean, step: string) => {
      await expect.poll(collapsed, { timeout: 4500, message: step }).toBe(value);
      steps.push(step);
    };
    const scroll = (url: string, y: number, target?: string) => evaluate(url,
      target ? `document.querySelector('#${target}').scrollTop = ${y}` : `window.scrollTo(0, ${y})`);
    const first = child.url + '/page1', second = child.url + '/page2';
    expect(await evaluate(home, '({ y: scrollY, crossOrigin: document.querySelector("#course").contentDocument === null })'))
      .toEqual({ y: 0, crossOrigin: true });
    await expectDock(false, 'shell starts expanded');
    await scroll(first, 500);
    await expectDock(true, 'cross-origin child scroll collapses Dock');
    if (output) await page.screenshot({ path: path.join(output, 'cross-origin-collapsed.png') });
    await scroll(first, 0);
    await expectDock(false, 'cross-origin child return to top expands Dock');
    await scroll(first, 500);
    await expectDock(true, 'old inner page collapses again');
    await evaluate(home, `document.querySelector('#course').src = ${JSON.stringify(second)}`);
    await evaluate(second, 'scrollY');
    await expectDock(false, 'active child navigation resets Dock');
    await scroll(second, 90);
    await expectDock(true, 'new inner page scroll collapses Dock');
    await scroll(second, 0);
    await expectDock(false, 'second page return to top expands Dock');
    await scroll(second, 500, 'one');
    await expectDock(true, 'first overflow container scroll collapses Dock');
    await scroll(second, 0, 'one');
    await expectDock(false, 'first overflow container returns to top');
    await scroll(second, 90, 'two');
    await expectDock(true, 'different overflow container uses its own delta');
    await scroll(second, 0, 'two');
    await expectDock(false, 'second overflow container returns to top');
    await scroll(child.url + '/nested', 125);
    await expectDock(true, 'nested child reports directly to top');
    await scroll(child.url + '/nested', 0);
    await expectDock(false, 'nested child return to top expands Dock');
    await scroll(child.url + '/tiny', 700);
    await scroll(second, 700, 'small');
    await evaluate(home, 'new Promise(resolve => setTimeout(resolve, 350))');
    await expectDock(false, 'tiny iframe and small overflow do not collapse Dock');
    await evaluate(home, 'const frame = document.createElement("iframe"); frame.srcdoc = "<body style=height:2000px>Same-origin dynamic frame"; frame.width = 400; frame.height = 240; document.body.appendChild(frame); void 0');
    await scroll('about:srcdoc', 120);
    await expectDock(true, 'dynamic same-origin srcdoc scroll collapses Dock');
    await scroll('about:srcdoc', 0);
    await expectDock(false, 'dynamic same-origin srcdoc return to top expands Dock');
    expect(pageErrors).toEqual([]);
  } finally {
    try {
      if (output) await writeFile(path.join(output, 'electron-scroll-results.json'), JSON.stringify({ steps, pageErrors }, null, 2));
      await app?.close();
    } finally {
      await Promise.all([close(shell.server), close(child.server)]);
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}, 150_000);
