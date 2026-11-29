import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {execFileSync} from 'node:child_process';
if(process.argv.includes('--help')){console.log('node scripts/check-dock-contrast.mjs [--out-dir directory] [--quick | --smoke] [--assert]\nReal Chromium current-component glyph/background pixel pairs: 3 viewports x 2 themes x 2 renderers x 2 readability modes x 3 backgrounds x 3 levels.');process.exit(0);}
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
// Pixel-pair method adapted from the Hop5 independent test fixture. This run is
// developer verification of current source, with its own profile and evidence.
const root=process.cwd(), out=path.resolve(process.argv.includes('--out-dir')?process.argv[process.argv.indexOf('--out-dir')+1]:'.hifox-task/crud/trailblazer-fullstack/kfxz-7/rework-1/browser');
fs.mkdirSync(out,{recursive:true});
const evidence={F:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),diff:execFileSync('git',['diff','--stat'],{encoding:'utf8'}),producer:'trailblazer-rework-1',source:'isolated real Chromium; current source React components, real CSS/WebGL; synthetic backdrop and native capture adapter, NOT native host or external site',started:new Date().toISOString(),checks:[],colors:[],console:[]};
const save=()=>fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(evidence,null,2));
function pngDecode(buffer){
  let off=8,w,h,bpp,parts=[];
  while(off<buffer.length){const n=buffer.readUInt32BE(off),type=buffer.toString('ascii',off+4,off+8),d=buffer.subarray(off+8,off+8+n);if(type==='IHDR'){w=d.readUInt32BE(0);h=d.readUInt32BE(4);assert.equal(d[8],8);bpp=d[9]===6?4:d[9]===2?3:0;assert.ok(bpp);}if(type==='IDAT')parts.push(d);off+=n+12;}
  const raw=zlib.inflateSync(Buffer.concat(parts)),stride=w*bpp,pix=Buffer.alloc(stride*h);let p=0;
  const paeth=(a,b,c)=>{let q=a+b-c,pa=Math.abs(q-a),pb=Math.abs(q-b),pc=Math.abs(q-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
  for(let y=0;y<h;y++){const f=raw[p++];for(let x=0;x<stride;x++){let a=x>=bpp?pix[y*stride+x-bpp]:0,b=y?pix[(y-1)*stride+x]:0,c=y&&x>=bpp?pix[(y-1)*stride+x-bpp]:0;pix[y*stride+x]=(raw[p++]+(f===0?0:f===1?a:f===2?b:f===3?Math.floor((a+b)/2):paeth(a,b,c)))&255;}}
  return {w,h,rgb:(x,y)=>[...pix.subarray((y*w+x)*bpp,(y*w+x)*bpp+3)]};
}
const luminance=rgb=>rgb.map(v=>v/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{let x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
const entry=`
import React,{useRef,useState,useEffect} from 'react';import{createRoot}from'react-dom/client';
import{DockSettings}from'./src/components/DockSettings';import{MobileToolDock}from'./src/components/MobileToolDock';
import{liquidGlassStore,createDefaultLiquidGlassSettings,resolveDockGlassOpticsProfile,exportLiquidGlassJson}from'./src/desktop/liquidGlassStore';
import{installLiquidGlassRuntime}from'./src/desktop/liquidGlassRuntime';
import{applyAnswerV2}from'./electron/preload-webview/answer-applier';
window.qa={store:liquidGlassStore,defaults:createDefaultLiquidGlassSettings,profile:resolveDockGlassOpticsProfile,exportJson:exportLiquidGlassJson,apply:applyAnswerV2,captures:0,bg:'white',bounds:[]};
window.addEventListener('studypilot:dock-bounds-changed',e=>window.qa.bounds.push(e.detail));
const source={available:async()=>true,capture:async rect=>{window.qa.captures++;let c=document.createElement('canvas');c.width=Math.ceil(rect.width);c.height=Math.ceil(rect.height);const ctx=c.getContext('2d');for(let y=0;y<c.height;y+=8)for(let x=0;x<c.width;x+=8){ctx.fillStyle=window.qa.bg==='checker'?((Math.floor((x+rect.x)/8)+Math.floor((y+rect.y)/8))%2?'black':'white'):window.qa.bg;ctx.fillRect(x,y,8,8);}return{dataUrl:c.toDataURL(),bounds:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};}};
function App(){const nav=useRef(null),[collapsed,setCollapsed]=useState(true),[theme,setTheme]=useState('dark');const mobile=innerWidth<600;
useEffect(()=>{const o=new MutationObserver(()=>setTheme(document.documentElement.dataset.theme||'dark'));o.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});window.qa.collapse=setCollapsed;return()=>o.disconnect();},[]);
return React.createElement('main',{className:mobile?'mobile-shell':'desktop-shell','data-theme':theme},
React.createElement('div',{id:'scene-backdrop'}),
React.createElement('header',{className:mobile?'mobile-header':'app-header'},React.createElement('span',{className:'qa-header-label'},'测试标题 Header'),React.createElement('button',{id:'toggle-settings',onClick:()=>{const e=document.getElementById('settings-panel');e.hidden=!e.hidden;}},'设置面板'),React.createElement('button',{id:'qa-collapse',onClick:()=>setCollapsed(true)},'收起')),
React.createElement('div',{className:mobile?'qa-surface mobile-sheet is-open':'qa-surface desktop-tool-content'},React.createElement('section',{className:'glass-panel qa-card'},React.createElement('p',{className:'qa-body-label'},'普通正文 Body'),React.createElement('p',{className:'qa-secondary-label'},'辅助正文 Secondary'),React.createElement('p',{className:'qa-muted-label'},'次级说明 Muted'))),
React.createElement('aside',{id:'settings-panel',className:'desktop-tool-content'},React.createElement(DockSettings)),
React.createElement(MobileToolDock,{activeTab:'automation',panelOpen:false,navRef:nav,onSelect:()=>{},collapsed,onExpand:()=>setCollapsed(false),compact:mobile,theme,glassSource:source}));}
createRoot(document.getElementById('app')).render(React.createElement(App));installLiquidGlassRuntime();`;
const bundle=await build({stdin:{resolveDir:root,contents:entry,loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'isolated-electron',setup(b){b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'qa'}));b.onLoad({filter:/.*/,namespace:'qa'},()=>({contents:'export const ipcRenderer={sendToHost(){},on(){},send(){}}'}));}}]});
fs.writeFileSync(path.join(out,'component-bundle.js'),bundle.outputFiles[0].contents);
const css=['src/mobile/dock.css','src/components/dockAdaptive.css','src/desktop/liquidGlassTheme.css'].map(p=>fs.readFileSync(path.join(root,p),'utf8')).join('\n');
const html=`<!doctype html><html data-theme="dark"><meta charset="utf-8"><style>body{margin:0;font:14px sans-serif}main{position:relative;width:100vw;height:100vh;overflow:hidden}#scene-backdrop{position:absolute;inset:0;background:white}.app-header,.mobile-header{position:absolute;top:0;left:0;right:0;height:80px;z-index:10;display:flex;gap:12px;align-items:center}.qa-surface{position:absolute;left:20px;top:110px;width:260px;z-index:1}.qa-card{padding:16px}.qa-body-label{color:var(--lg-ink-primary)}.qa-secondary-label{color:var(--lg-ink-secondary)}.qa-muted-label{color:var(--lg-ink-muted)}#settings-panel{position:absolute;top:82px;right:0;bottom:0;width:min(310px,90vw);overflow:auto;z-index:1000;background:var(--bg-panel-solid);color:var(--lg-ink-primary);padding:10px;box-sizing:border-box}#settings-panel[hidden]{display:none}</style><style>${css}</style><body><div id="app"></div></body></html>`;
const browser=await chromium.launch({channel:'msedge',headless:true});evidence.browser=browser.version();
async function check(page,id,context,fn){const rec={id,context,time:new Date().toISOString()};try{rec.actual=await fn();rec.status='PASS';}catch(e){rec.status='FAIL';rec.error=String(e.stack||e);await page.screenshot({path:path.join(out,`${context}-${id}-FAIL.png`),fullPage:true}).catch(()=>{});}evidence.checks.push(rec);save();console.log(id,context,rec.status,rec.error?.split('\n')[0]||'');return rec;}
const state=page=>page.evaluate(()=>window.qa.store.getSnapshot());
async function range(page,selector,value){const loc=page.locator(selector);await loc.fill(String(value));await loc.dispatchEvent('input');}
async function frames(page,n=3){await page.evaluate(n=>new Promise(resolve=>{let k=0;function tick(){if(++k>=n)resolve();else requestAnimationFrame(tick)}requestAnimationFrame(tick)}),n);}
try{
 for(const viewport of [{width:1440,height:900},{width:390,height:844},{width:320,height:568}]){
  const label=`${viewport.width}x${viewport.height}`,context=await browser.newContext({viewport,reducedMotion:'reduce',deviceScaleFactor:1});
  await context.tracing.start({screenshots:true,snapshots:true,sources:false});
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>{evidence.console.push({label,error:String(e)});save();});
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:html}));
  async function load(){await page.goto('https://kfxz7-fixture.test/qa');await page.addScriptTag({content:bundle.outputFiles[0].text});await page.locator('#studypilot-liquid-glass-settings').waitFor();}
  await load();
  // Real raster sampling: hide only glyphs, retaining actual layout, gradients, veil and backdrop.
  await page.evaluate(()=>{document.getElementById('settings-panel').hidden=true;window.qa.collapse(false);});await frames(page);
  for(const theme of ['light','dark'])for(const mode of (process.argv.includes('--smoke')?['gpu']:['css','gpu']))for(const readability of ['stable','adaptive'])for(const bg of ['white','black','checker'])for(const v of (process.argv.includes('--quick')||process.argv.includes('--smoke')?[0]:[0,.5,1])){
   const previousCapture=await page.evaluate(()=>window.qa.captures);
   await page.evaluate(({theme,mode,bg,v,readability})=>{document.documentElement.dataset.theme=theme;window.qa.bg=bg;const e=document.getElementById('scene-backdrop');e.style.background=bg==='checker'?'repeating-conic-gradient(white 0% 25%,black 0% 50%) 0 0/16px 16px':bg;window.qa.store.update(s=>({...s,enabled:true,preset:'custom',readabilityMode:readability,progress:.5,androidCompatGlass:mode==='css',scenes:{dock:true,topChrome:true,sheetsAndCards:true,popupsAndMenus:true,footerBar:true},advanced:{...s.advanced,blurStrength:v,contentReadability:v,refractionIntensity:v,chromaticAberration:v,saturationBoost:v}}));}, {theme,mode,bg,v,readability});
   if(mode==='gpu')await page.waitForFunction(before=>window.qa.captures>=before+2&&document.querySelector('.mobile-tabs__track')?.dataset.optics==='gpu',previousCapture,{timeout:8000});else await page.waitForFunction(()=>document.querySelector('.mobile-tabs__track')?.dataset.optics==='css');await frames(page,5);await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
   const navEdge=await page.evaluate(()=>{const el=document.querySelector('.adaptive-dock'),r=el.getBoundingClientRect(),s=getComputedStyle(el);return {x:r.x,y:r.y+r.height/2,inside:s.borderLeftColor.match(/[\d.]+/g).slice(0,3).map(Number),outside:s.outlineColor.match(/[\d.]+/g).slice(0,3).map(Number)};});
   const selectors=['.mobile-tab__content > span'];
   const targets=await page.evaluate(selectors=>selectors.flatMap(sel=>[...document.querySelectorAll(sel)].flatMap((el,i)=>{const s=getComputedStyle(el),r=el.getBoundingClientRect();if(r.width<=0||r.height<=0)return[];const rgb=s.color.match(/[\d.]+/g)?.slice(0,3).map(Number);el.dataset.qaSample=`sample-${sel}-${i}`;el.style.setProperty('-webkit-text-fill-color','transparent','important');el.dataset.qaTextShadow=el.style.textShadow;el.style.textShadow='none';return[{selector:sel,index:i,rect:{x:r.x,y:r.y,width:r.width,height:r.height},fg:rgb,fontSize:s.fontSize,fontWeight:s.fontWeight}];})),selectors);
   await page.evaluate(()=>{document.querySelectorAll('.mobile-tab__lens span').forEach(e=>e.style.setProperty('-webkit-text-fill-color','transparent','important'));document.querySelectorAll('.mobile-tab svg').forEach(e=>{e.dataset.qaVisibility=e.style.visibility;e.style.visibility='hidden';});});
   const buffer=await page.screenshot(),png=pngDecode(buffer);let failed=false;const samples=[];
   for(const target of targets){let worst=Infinity,worstBg;const r=target.rect;for(let y=Math.max(0,Math.ceil(r.y+2));y<Math.min(png.h,r.y+r.height-2);y+=3)for(let x=Math.max(0,Math.ceil(r.x+2));x<Math.min(png.w,r.x+r.width-2);x+=3){const b=png.rgb(x,y),ratio=contrast(target.fg,b);if(ratio<worst){worst=ratio;worstBg=b;}}if(!Number.isFinite(worst))continue;const large=parseFloat(target.fontSize)>=24||(parseFloat(target.fontSize)>=18.667&&Number(target.fontWeight)>=700),minimum=large?3:4.5;const pass=worst>=minimum;failed||=!pass;samples.push({...target,background:worstBg,ratio:worst,minimum,pass});}
   await page.evaluate(()=>{document.querySelectorAll('[data-qa-sample]').forEach(e=>{e.style.removeProperty('-webkit-text-fill-color');e.style.textShadow=e.dataset.qaTextShadow||'';delete e.dataset.qaTextShadow;delete e.dataset.qaSample;});document.querySelectorAll('.mobile-tab__lens span').forEach(e=>e.style.removeProperty('-webkit-text-fill-color'));document.querySelectorAll('.mobile-tab svg').forEach(e=>{e.style.visibility=e.dataset.qaVisibility||'';delete e.dataset.qaVisibility;});});
   const pixel=(x,y)=>png.rgb(Math.max(0,Math.min(png.w-1,Math.floor(x))),Math.max(0,Math.min(png.h-1,Math.floor(y))));
   const nearest=(target,points)=>points.reduce((best,point)=>{const rgb=pixel(point,navEdge.y),distance=rgb.reduce((sum,value,i)=>sum+(value-target[i])**2,0);return !best||distance<best.distance?{rgb,distance,x:point}:best;},null);
   const innerStroke=nearest(navEdge.inside,[0,.5,1,1.5].map(offset=>navEdge.x+offset));
   const outerStroke=nearest(navEdge.outside,[-1,-1.5,-2,-2.5,-3].map(offset=>navEdge.x+offset));
   const navigationBorder={name:'dock dual-stroke boundary',inner:innerStroke,outer:outerStroke,ratio:contrast(innerStroke.rgb,outerStroke.rgb),minimum:4.5};navigationBorder.pass=navigationBorder.ratio>=4.5;
   failed ||= !navigationBorder.pass;
   const info=await page.evaluate(()=>({optics:document.querySelector('.mobile-tabs__track')?.dataset.optics,captures:window.qa.captures,rootTheme:document.documentElement.dataset.lgTheme,shellTheme:document.querySelector('main')?.dataset.theme}));
   assert.equal(info.optics,mode);assert.equal(info.rootTheme,theme);assert.equal(info.shellTheme,theme);assert.ok(samples.length>=3);
   const record={viewport,theme,mode,readability,bg,v,info,samples,navigationBorder,status:failed?'FAIL':'PASS'};evidence.colors.push(record);
   if(failed||bg==='checker'&&v===0){const file=`color-${label}-${theme}-${mode}-${readability}-${bg}-${v}.png`;fs.writeFileSync(path.join(out,file.replace('.png','-background.png')),buffer);await page.screenshot({path:path.join(out,file)});record.screenshot=file;}
   save();
  }
  await context.tracing.stop();await context.close();console.log('viewport complete',label);save();
 }
}finally{await browser.close();evidence.ended=new Date().toISOString();save();}

const failures=evidence.colors.filter(row=>row.status==='FAIL');const minimum=Math.min(...evidence.colors.flatMap(row=>row.samples.map(sample=>sample.ratio)));console.log(JSON.stringify({combos:evidence.colors.length,failures:failures.length,minimum,navigationMinimum:Math.min(...evidence.colors.map(row=>row.navigationBorder.ratio))}));if(process.argv.includes('--assert')&&(failures.length||evidence.console.length||evidence.colors.length!==(process.argv.includes('--smoke')?36:process.argv.includes('--quick')?72:216)))process.exitCode=1;
