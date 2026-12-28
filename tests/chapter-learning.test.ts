import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { chapterState, connectChapterPanel } from '../src/platform/chapterLearning';
import { appStore } from '../src/store/appStore';
import { extractMArg, flattenChapterData, runChaoxingMainTask, sortChapterData } from '../electron/preload-webview/chaoxing-chapter-api';
import { callPageHook } from '../electron/preload-webview/page-bridge';

vi.mock('../electron/preload-webview/page-bridge', () => ({ callPageHook: vi.fn() }));

const url = 'https://course.test/learn?courseid=3&chapterId=1';
const state = { url, title: '第一章', videos: [], audios: [], chapters: [], taskPoints: [], running: true, lastMessage: '播放中' };
const reply = { success: true, data: state };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(callPageHook).mockReset();
});

describe('chapter parsing and read-only status', () => {
  it('keeps the input unchanged on repeated scans and handles cycles and orphans once', () => {
    const nodes = [
      { id: 'child', name: 'child', parentnodeid: 'parent' }, { id: 'first', name: 'first' },
      { id: 'parent', name: 'parent' }, { id: 'left', name: 'left', parentnodeid: 'right' },
      { id: 'right', name: 'right', parentnodeid: 'left' }, { id: 'orphan', name: 'orphan', parentnodeid: 'absent' }
    ];
    const scan = () => flattenChapterData(sortChapterData(nodes)).map(node => node.id);
    expect(scan()).toEqual(['first', 'parent', 'child', 'right', 'left', 'orphan']);
    expect(scan()).toEqual(scan());
    expect(nodes[2]).not.toHaveProperty('children');
  });

  it('parses nested JSON and quoted closing braces without evaluating scripts', () => {
    const data = { defaults: { title: '}; "' }, attachments: [{ type: 'document', property: { name: '};' } }] };
    expect(extractMArg(`var mArg = ${JSON.stringify(data)} ;`)).toEqual(data);
    expect(extractMArg('mArg = {"name": window.alert(1)};')).toBeNull();
  });

  it.each([null, {}, { id: {} }, { id: { unfinishcount: -1 } }, { another: { unfinishcount: 0 } }, { id: { unfinishcount: '2' } }])('only accepts complete status data %j', async status => {
    const course = { data: [{ course: { data: [{ knowledge: { data: [{ id: 'id', name: 'chapter' }] } }] } }] };
    vi.mocked(callPageHook).mockResolvedValueOnce({ requestId: '1', ok: true, data: JSON.stringify(course) })
      .mockResolvedValueOnce({ requestId: '2', ok: true, data: JSON.stringify(status) });
    const onStatus = vi.fn();
    const success = await runChaoxingMainTask({ courseid: '3', clazzid: '1', userid: '4', cpi: '2' },
      { autoAnswer: true, unlockMode: true, autoRead: true, autoVideo: true }, { isRunning: () => true, onLog: vi.fn(), onStatus });
    expect(success).toBe(status != null && 'id' in status && 'unfinishcount' in status.id && status.id.unfinishcount === '2');
    expect(onStatus).toHaveBeenCalledTimes(success ? 1 : 0);
    expect(vi.mocked(callPageHook).mock.calls.map(([action]) => action.kind)).toEqual(['cxGetCourseChapter', 'cxGetChapterList']);
  });
});

describe('chapter host lifecycle', () => {
  it('disables unsafe legacy preferences even after restoring or editing saved settings', () => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() });
    const original = appStore.getState().settings;
    try {
      appStore.updateSettings({ chapterAutoAnswerQuestions: true, chapterUnlockMode: true, chapterRateHack: true,
        chapterAutoReadDocument: true, chapterVideoSpeed: Infinity, chapterFaceRecognition: false });
      expect(appStore.getState().settings).toMatchObject({ chapterAutoAnswerQuestions: false, chapterUnlockMode: false,
        chapterRateHack: false, chapterAutoReadDocument: false, chapterVideoSpeed: 1, chapterFaceRecognition: true });
    } finally { appStore.updateSettings(original); }
  });

  it('rejects a different URL and filters malformed media before rendering nested data', () => {
    expect(() => chapterState(reply, url + '2')).toThrow();
    expect(chapterState({ success: true, data: { ...state, videos: [null, { playbackRate: 'bad' }] } }, url))
      .toMatchObject({ title: '第一章', running: true, videos: [] });
  });

  it('keeps an explicit retry after an options change while a manual start is in flight', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    vi.spyOn(appStore, 'setChapterLearning').mockImplementation(() => {});
    const send = vi.fn().mockResolvedValue(reply);
    const dispose = connectChapterPanel(url, 'doc-1', send);
    const act = (action: string, autoPlay: boolean) => window.dispatchEvent(Object.assign(new Event('studypilot:chapter-learning-action'),
      { detail: { action, options: { autoPlay } } }));
    act('start', false);
    act('set-options', true);
    act('start', true);
    act('start', true);
    expect(send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ action: 'start', options: { autoPlay: true } });
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('coalesces starts, interrupts in-flight polls and ignores late results after stop or disposal', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    const update = vi.spyOn(appStore, 'setChapterLearning').mockImplementation(() => {});
    const send = vi.fn().mockResolvedValueOnce(reply);
    const dispose = connectChapterPanel(url, 'doc-1', send);
    const act = (action: string) => window.dispatchEvent(Object.assign(new Event('studypilot:chapter-learning-action'), { detail: { action } }));
    act('start'); act('start');
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ expectedUrl: url, documentId: 'doc-1' });
    let finish!: (value: unknown) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(6000);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValueOnce({ success: true, data: { ...state, running: false } });
    act('stop'); finish(reply);
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0].sequence).toBeGreaterThan(send.mock.calls[1][0].sequence);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ running: false }));
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(reply);
    act('start'); dispose(); finish(reply);
    await vi.advanceTimersByTimeAsync(5000);
    expect(update).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });
});

declare const nativeChapter: {
  renew(key: string, url: string, documentId: string): boolean;
  dispatch(key: string, command: Record<string, unknown>): any;
};

let browser: Browser | undefined;
afterAll(async () => { await browser?.close(); });

async function chapterPage(mobile = false) {
  browser ??= await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage(mobile ? { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', hasTouch: true } : {});
  if (!mobile) await installChapter(page);
  return page;
}

it('opens chapter learning from compact settings, scans the active Android tab and returns', async () => {
  const page = await chapterPage(true);
  try {
    const bundle = await build({ entryPoints: ['src/main.tsx'], bundle: true, write: false, format: 'esm', jsx: 'automatic',
      outdir: 'dist', define: { 'process.env.NODE_ENV': '"production"' } });
    const fixture = readFileSync('tests/helpers/mobile-chapter.html', 'utf8');
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/src/main.tsx') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text });
      if (path === '/mobile') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture });
      return route.abort();
    });
    page.setDefaultTimeout(5000);
    await page.goto('https://fixture.test/mobile');
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css'))!.text });
    await page.locator('nav [data-tool="settings"]').click();
    expect(await page.locator('nav [data-tool]').count()).toBe(3);
    const entry = page.getByRole('group', { name: '更多工具' }).getByRole('button', { name: '章节学习' });
    await entry.click();
    expect(await page.locator('.mobile-tool-heading strong').textContent()).toBe('章节学习');
    const scan = page.getByRole('button', { name: '扫描章节' });
    await scan.click();
    await page.getByText('页面：第一章扫描结果', { exact: true }).waitFor();
    await page.getByRole('button', { name: '返回设置' }).click();
    await entry.waitFor();
    expect(await scan.isVisible()).toBe(false);
  } finally { await page.close(); }
}, 30000);

async function installChapter(page: Page) {
  const bundle = await build({ entryPoints: ['src/android-webview-bridge.ts'], bundle: true, write: false, format: 'iife', globalName: '__spBridge',
    plugins: [{ name: 'android', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'android' }));
      builder.onLoad({ filter: /.*/, namespace: 'android' }, () => ({ contents: 'export const ipcRenderer={sendToHost(){},on(){},send(){}};' }));
    } }] });
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  await session.send('Page.addScriptToEvaluateOnNewDocument', { source: `const nativeChapter = (() => {
    "use strict";
    ${bundle.outputFiles[0].text}
    return __spBridge.createChapterHost('native-key', 'native-history-key');
  })();` });
}

it('isolates chapter playback from page messages, tests, hidden controls and stale play promises', async () => {
  const page = await chapterPage();
  try {
    const requests: string[] = [];
    await page.route('**/*', route => {
      requests.push(route.request().url());
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<video width="400" height="250"></video>
        <div class="job unfinished">视频</div><div class="reader"><button class="finish">完成</button></div>
        <div id="playTopic-dialog"><button>提交</button></div><div class="chapter current"><a href="${url}">第一章</a></div>
        <div class="chapter"><a href="?courseid=3&chapterId=2">第二章</a></div>` });
    });
    await page.goto(url);
    expect(await page.evaluate(() => nativeChapter.renew('native-key', location.href, 'page-one'))).toBe(true);
    const result = await page.evaluate(async () => {
      let sequence = 0;
      const dispatch = (command: Record<string, unknown>) => nativeChapter.dispatch('native-key', command);
      let documentId = 'page-one';
      const command = (action: string) => dispatch({ action, expectedUrl: location.href, sequence: ++sequence, documentId, expiresAt: Date.now() + 5000,
        options: { autoAnswerQuestions: true, autoReadDocument: true, unlockMode: true, rateHack: true, playbackRate: 16, autoNext: true } }).data;
      const media = document.querySelector('video')!;
      let count = 0, clicks = 0;
      let rejectPlay!: () => void;
      media.play = () => { count++; return new Promise((_, reject) => { rejectPlay = () => reject(new Error('cancelled')); }); };
      document.addEventListener('click', () => clicks++);
      const exposed = ['__spBridge', 'nativeChapter', '__studyPilotChapterDocument', '__studyPilotChapterCommand', '__studyPilotStopChapter'].filter(name => name in window);
      (window as any).__studyPilotChapterDocument = 'page-one';
      const forged = { action: 'start', documentId: 'page-one', expectedUrl: location.href, sequence: Number.MAX_SAFE_INTEGER, expiresAt: Date.now() + 5000 };
      (window as any).__studyPilotChapterCommand?.(forged);
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'studypilot', type: 'chapter-frame-command', action: 'play' } }));
      window.dispatchEvent(new CustomEvent('studypilot:chapter-learning-command', { detail: forged }));
      for (const kind of ['finishJob', 'cxUnlockChapter', 'cxVideoStudy', 'cxDocStudy', 'cxUploadStudyLog', 'applyRateHack']) {
        window.dispatchEvent(new CustomEvent('studypilot:page-bridge-call', { detail: { requestId: kind, action: { kind } } }));
      }
      const quiz = command('start');
      document.querySelector('#playTopic-dialog')!.remove();
      const forgedStart = nativeChapter.dispatch('page-one', forged);
      const scan = command('scan');
      command('start'); command('start');
      (window as any).__studyPilotStopChapter?.();
      window.dispatchEvent(new Event('pagehide'));
      const forgedGeneration = nativeChapter.renew('page-one', location.href, 'fake');
      const forgedStop = nativeChapter.dispatch('page-one', { ...forged, action: 'stop' });
      const active = command('scan').running;
      const stale = rejectPlay;
      const stopped = command('stop').running;
      const late = { action: 'start', expectedUrl: location.href, documentId: 'page-one', sequence: sequence - 1, expiresAt: Date.now() + 5000 };
      const wrongPage = dispatch({ ...late, documentId: 'previous', sequence: sequence + 1 });
      let rejected = 0;
      for (const message of [late, { ...late, sequence: sequence + 1, expiresAt: Date.now() - 1 },
        { ...late, sequence: sequence + 1, expectedUrl: location.href + '9' }]) {
        try { dispatch(message); } catch { rejected++; }
      }
      command('start'); stale();
      await Promise.resolve();
      const restart = command('scan');
      const original = location.href;
      let pauses = 0;
      media.pause = () => { pauses++; };
      history.pushState({}, '', '?courseid=3&chapterId=2');
      history.replaceState({}, '', original);
      const staleNavigation = dispatch(forged);
      documentId = 'page-two';
      nativeChapter.renew('native-key', location.href, documentId);
      const changed = command('scan');
      const lateNavigation = dispatch(forged);
      command('start');
      history.replaceState({ section: 3 }, '', location.href);
      const sameUrl = dispatch({ ...forged, documentId });
      nativeChapter.renew('native-key', location.href, 'page-three');
      const oldGeneration = dispatch({ ...forged, documentId });
      documentId = 'page-three';
      const fresh = command('scan');
      return { count, clicks, quiz, scan, restart, changed, rate: media.playbackRate, rejected, wrongPage, pauses,
        exposed, active, stopped, staleNavigation, lateNavigation, sameUrl, oldGeneration, fresh, forgedGeneration, forgedStart, forgedStop };
    });
    expect(result).toMatchObject({ count: 3, clicks: 0, rate: 2, rejected: 3, wrongPage: null, quiz: { running: false }, restart: { running: true }, changed: { running: false },
      pauses: 2, exposed: [], active: true, stopped: false, staleNavigation: null, lateNavigation: null, sameUrl: null, oldGeneration: null, fresh: { running: false } });
    expect(result).toMatchObject({ forgedGeneration: false, forgedStart: null, forgedStop: null });
    expect(result.scan).toMatchObject({ running: false, allTasksCompleted: false, documentReaders: 1, taskPoints: [{ completed: false }], nextChapter: { title: '第二章' } });
    expect(requests.filter(value => value !== url && !value.endsWith('/favicon.ico'))).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('requires unambiguous task-local completion when a real audio track ends', async () => {
  const page = await chapterPage();
  const wav = Buffer.alloc(844, 128);
  Buffer.from('524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000', 'hex').copy(wav);
  const next = url.replace('chapterId=1', 'chapterId=2');
  const requests: string[] = [];
  try {
    await page.route('**/*', route => {
      if (route.request().isNavigationRequest()) requests.push(route.request().url());
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<audio controls src="data:audio/wav;base64,${wav.toString('base64')}"></audio>
        <main></main><div class="chapter current"><a href="${url}">第一章</a></div><div class="chapter"><a href="${next}">第二章</a></div>` });
    });
    await page.goto(url);
    const cases = [
      '', '<div class="job unfinished">2026/01/01</div>', '<div class="job">2026/01/01</div>',
      '<div class="job"><h3>课程 2/2，100%</h3></div>', '<div class="job"><span class="finished">子项</span></div>',
      '<div class="job"><div class="job completed">子任务</div></div>',
      '<div class="job unfinished completed"><span class="progress-num">1/1</span></div>',
      '<div class="job completed" data-progress="1/2"></div>', '<div class="job"><span class="progress">2026/01/01</span></div>',
      '<div class="job"><span class="progress">2/1</span></div>'
    ];
    const results = await page.evaluate(async cases => {
      nativeChapter.renew('native-key', location.href, 'audio');
      let sequence = 0;
      const command = (action: string) => nativeChapter.dispatch('native-key', { action, expectedUrl: location.href, sequence: ++sequence,
        documentId: 'audio', expiresAt: Date.now() + 5000, options: { autoNext: true } }).data;
      const media = document.querySelector('audio')!;
      const results = [];
      for (const markup of cases) {
        document.querySelector('main')!.innerHTML = markup;
        media.currentTime = 0;
        const state = command('start');
        const ended = new Promise<boolean>(resolve => media.addEventListener('ended', event => resolve(event.isTrusted), { once: true }));
        results.push([state.running, state.allTasksCompleted, await ended, command('scan').running]);
      }
      document.querySelector('main')!.innerHTML = '<div class="job"><span class="progress-num">2 / 2</span></div><div class="job" data-progress="100%"></div>';
      media.currentTime = 0;
      return { results, complete: command('start').allTasksCompleted };
    }, cases);
    expect(results.results).toEqual(cases.map(() => [true, false, true, false]));
    expect(results.complete).toBe(true);
    await page.waitForURL(next, { timeout: 4000 });
    expect(requests).toEqual([url, next]);
  } finally { await page.close(); }
}, 25000);

it('checks nested viewport clipping, retries a manual start once and stops when hidden', async () => {
  const page = await chapterPage();
  try {
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      const body = path === '/nested' ? '<div><video width="160" height="90"></video></div>'
        : `<div><iframe width="440" height="240" src="${path === '/learn' ? '/frame' : '/nested'}"></iframe></div>`;
      return route.fulfill({ contentType: 'text/html', body });
    });
    await page.goto(url);
    const result = await page.evaluate(async () => {
      nativeChapter.renew('native-key', location.href, 'frames');
      const outer = document.querySelector('iframe')!;
      const inner = outer.contentDocument!.querySelector('iframe')!;
      const media = inner.contentDocument!.querySelector('video')!;
      let starts = 0, pauses = 0, sequence = 0;
      let finish!: () => void;
      media.play = () => { starts++; return new Promise(resolve => { finish = resolve; }); };
      media.pause = () => { pauses++; };
      const command = (action: string, autoPlay = true) => nativeChapter.dispatch('native-key', { action, expectedUrl: location.href,
        sequence: ++sequence, documentId: 'frames', expiresAt: Date.now() + 5000, options: { autoPlay } }).data.running;
      const hidden = [];
      for (const [node, style] of [[media.parentElement!, 'opacity:0'], [media, 'position:absolute;left:1500px'],
        [inner, 'opacity:0'], [outer.parentElement!, 'display:none'], [outer, 'position:absolute;left:-320px'],
        [media.parentElement!, 'overflow:hidden;height:0']] as const) {
        node.style.cssText = style;
        hidden.push(command('start'));
        node.style.cssText = '';
      }
      const waiting = command('start', false);
      command('set-options');
      const before = starts;
      command('start'); command('start');
      const pending = starts;
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      command('start');
      outer.parentElement!.style.opacity = '0';
      await new Promise(resolve => setTimeout(resolve, 1250));
      const monitored = pauses;
      finish();
      await Promise.resolve();
      return { hidden, waiting, before, pending, starts, monitored, running: command('scan') };
    });
    expect(result).toEqual({ hidden: Array(6).fill(false), waiting: true, before: 0, pending: 1, starts: 2, monitored: 1, running: false });
  } finally { await page.close(); }
}, 20000);
