import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync } from 'node:fs';

describe('KFXZ7 desktop and mobile position controls', () => {
  it('persists ten anchors, drags the collapsed capsule without expanding and supports keyboard expansion', async () => {
    const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `import React,{useRef,useState} from 'react'; import {createRoot} from 'react-dom/client'; import {DockSettings} from './src/components/DockSettings'; import {MobileToolDock} from './src/components/MobileToolDock'; import './src/desktop/liquidGlassRuntime'; function Fixture(){ const nav=useRef(null); const [collapsed,setCollapsed]=useState(true); const mobile=innerWidth<600; return React.createElement('main',{className:mobile?'mobile-shell':'desktop-shell','data-theme':'dark',style:{position:'relative',height:'100vh',width:'100vw'}},React.createElement('header',{className:'mobile-header',style:{height:80}},React.createElement('button',{id:'collapse',onClick:()=>setCollapsed(true)},'收起')),React.createElement('aside',{style:{position:'absolute',right:0,top:80,width:240,maxHeight:'60vh',overflow:'auto',background:'#0e192d',zIndex:1}},React.createElement(DockSettings)),React.createElement(MobileToolDock,{activeTab:'automation',panelOpen:false,navRef:nav,onSelect:()=>{},collapsed,onExpand:()=>setCollapsed(false),compact:mobile,theme:'dark',glassSource:{available:async()=>false,capture:async()=>({dataUrl:'',bounds:{x:0,y:0,width:1,height:1}})}}));}createRoot(document.getElementById('app')).render(React.createElement(Fixture));` }, bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' } });
    const css = ['src/mobile/dock.css', 'src/components/dockAdaptive.css', 'src/desktop/liquidGlassTheme.css'].map(file => readFileSync(file, 'utf8')).join('\n');
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const evidence: unknown[] = [];
    try {
      for (const viewport of [{ width: 1100, height: 850 }, { width: 412, height: 915 }]) {
        const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
        await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><style>body{margin:0;color:#f2f7ff;font-family:sans-serif} ${css}</style></head><body><div id="app"></div></body></html>` }));
        await page.goto('https://fixture.test/dock'); await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const capsule = page.locator('.dock-answer'); await capsule.waitFor({ state: 'visible' });
        const buttons = page.locator('.dock-settings__collapse-grid button');
        expect(await buttons.count()).toBe(10);
        for (let index = 0; index < 10; index++) {
          await buttons.nth(index).click();
          await page.waitForFunction(() => document.querySelector('.dock-settings__collapse-grid button[aria-pressed="true"]'));
          const bounds = await page.locator('.adaptive-dock').boundingBox();
          expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.y).toBeGreaterThanOrEqual(80);
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
        }
        const start = await capsule.boundingBox();
        await page.mouse.move(start!.x + 30, start!.y + 30); await page.mouse.down();
        await page.mouse.move(100, 450, { steps: 8 }); await page.mouse.up();
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('studypilot_dock_ui_v1') || '{}').collapseAnchor === 'custom');
        expect(await page.locator('.adaptive-dock.is-collapsed').count()).toBe(1);
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('studypilot_dock_ui_v1')!));
        await page.reload(); await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await capsule.waitFor({ state: 'visible' });
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem('studypilot_dock_ui_v1')!))).toEqual(stored);
        await capsule.focus(); await page.keyboard.press('Enter');
        await page.waitForFunction(() => !document.querySelector('.adaptive-dock')!.classList.contains('is-collapsed'));
        await page.locator('#collapse').click(); await capsule.waitFor({ state: 'visible' });
        const bounds = await capsule.boundingBox();
        await page.mouse.move(bounds!.x + 25, bounds!.y + 25); await page.mouse.down();
        await page.mouse.move(80, 520); await capsule.dispatchEvent('pointercancel'); await page.mouse.up();
        expect(await page.locator('.adaptive-dock.is-collapsed').count()).toBe(1);
        await page.screenshot({ path: `.hifox-task/crud/trailblazer-fullstack/kfxz-7/dock-${viewport.width}.png` });
        evidence.push({ viewport, anchors: 10, stored, dragClickSuppressed: true, keyboardExpanded: true, cancelStayedCollapsed: true });
        await page.close();
      }
      writeFileSync('.hifox-task/crud/trailblazer-fullstack/kfxz-7/dock-ui-evidence.json', JSON.stringify(evidence, null, 2));
    } finally { await browser.close(); }
  }, 60000);
});
