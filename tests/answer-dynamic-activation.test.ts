import { it, expect } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

it('F-KFXZ7-002: same-click mutations cannot activate forms; safe callbacks and input defaults remain intact', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `export {applyAnswerV2,isSafeAnswerActivation} from './electron/preload-webview/answer-applier'; export {dispatchUserClick} from './electron/preload-webview/interaction';export {extractOptionTargets} from './electron/preload-webview/question-extractor';export {parseWebAnswer,optionPairs} from './src/webAI/protocol';export {DYNAMIC_ANSWER_CASES,prepareDynamicAnswerCase} from './tests/helpers/answer-dynamic-fixture';` }, bundle: true, write: false, format: 'iife', globalName: 'fixture', plugins: [{ name: 'isolated-host', setup(builder) {
    if (process.env.ANSWER_DYNAMIC_BASELINE_REF) builder.onLoad({ filter: /(?:answer-applier|interaction)\.ts$/ }, args => ({ contents: execFileSync('git', ['show', `${process.env.ANSWER_DYNAMIC_BASELINE_REF}:${path.relative(process.cwd(), args.path).replaceAll('\\', '/')}`], { encoding: 'utf8' }), loader: 'ts', resolveDir: path.dirname(args.path) }));
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const ipcRenderer={sendToHost(){},on(){},send(){}};' }));
  } }] });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const records: any[] = []; let requests = 0;
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => { if (route.request().url().includes('submit-sink')) requests++; return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }); });
    await page.goto('https://owned-fixture.invalid/dynamic'); await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const cases = await page.evaluate(() => (window as any).fixture.DYNAMIC_ANSWER_CASES);
    for (const scenario of cases) {
      const row = await page.evaluate(async scenario => {
        const api = (window as any).fixture; api.prepareDynamicAnswerCase(scenario);
        const root = document.querySelector('#q')!, element = document.querySelector('#optA')!;
        // Raw guarded dispatch proves that input preactivation/default selection
        // and defaultPrevented-sensitive callbacks work without applier repair.
        if (scenario.safe || scenario.cancel) {
          let error = '';
          try { api.dispatchUserClick(element, () => { if (!api.isSafeAnswerActivation(element, root)) throw Error('unsafe target'); }); } catch (e) { error = String(e); }
          return { scenario, ...(window as any).qDynamic, error, checked: (element.matches('input') ? element : document.querySelector('#radio'))?.checked, hidden: '', result: null };
        }
        const extracted = api.extractOptionTargets(root);
        const question = { id: 'owned', hash: 'owned', question: 'Synthetic choice', type: 'single', selector: '#q', options: extracted.map((x: any) => x.text), optionTargets: extracted, source: 'webview', capturedAt: 0 };
        const selected = api.optionPairs(question).find((x: any) => x.label === 'A');
        const preview = api.parseWebAnswer(JSON.stringify({ requestId: 'dynamic', answers: [{ id: 'q1', answer: selected.text, choiceLabels: ['A'], matchedOptions: [selected.text], confidence: .9 }] }), { requestId: 'dynamic', questions: [question] }, 'fixture');
        if (preview.items.length !== 1) throw Error('fixture parser rejected ' + scenario.id + ': ' + JSON.stringify(preview.errors));
        const result = await api.applyAnswerV2({ ...preview.items[0].answer, question });
        return { scenario, extracted, ...(window as any).qDynamic, result, hidden: (document.querySelector('#answer1234') as HTMLInputElement).value };
      }, scenario);
      records.push(row);
    }
    const writeback: any[] = [];
    for (const scenario of cases.filter((row: any) => row.safe && !row.cancel && !row.stop)) {
      writeback.push(await page.evaluate(async scenario => {
        const api = (window as any).fixture; api.prepareDynamicAnswerCase(scenario);
        const targets = api.extractOptionTargets(document.querySelector('#q'));
        const question = { id: 'safe', hash: 'safe', question: 'Safe choice', type: 'single', selector: '#q', options: targets.map((row: any) => row.text), optionTargets: targets, source: 'webview', capturedAt: 0 };
        const answer = api.optionPairs(question).find((row: any) => row.label === 'A').text;
        const parsed = api.parseWebAnswer(JSON.stringify({ requestId: 'safe', answers: [{ id: 'q1', answer, choiceLabels: ['A'], matchedOptions: [answer], confidence: .9 }] }), { requestId: 'safe', questions: [question] }, 'fixture');
        if (parsed.items.length !== 1) throw Error('Safe parser failure ' + scenario.id);
        const result = await api.applyAnswerV2({ ...parsed.items[0].answer, question });
        return { scenario, result, ...(window as any).qDynamic, hidden: (document.querySelector('#answer1234') as HTMLInputElement).value };
      }, scenario));
    }
    const nativeComparisons = await page.evaluate(() => {
      const api = (window as any).fixture, comparisons = [];
      for (const kind of ['radio', 'checkbox', 'label']) for (const cancel of [false, true]) for (const checked of [false, true]) {
        const execute = (guarded: boolean) => {
          document.body.innerHTML = `<form><section id="q"><input id="a" type="${kind === 'checkbox' ? 'checkbox' : 'radio'}" name="group"><input id="b" type="radio" name="group" checked><label id="l" for="a">A</label></section></form>`;
          const root = document.querySelector('#q')!, input = document.querySelector('#a') as HTMLInputElement, peer = document.querySelector('#b') as HTMLInputElement;
          input.checked = checked;
          const element = kind === 'label' ? document.querySelector('#l') as HTMLElement : input;
          const observed: any[] = [];
          element.addEventListener('click', event => { observed.push({ defaultPrevented: event.defaultPrevented, checked: input.checked, peer: peer.checked }); if (cancel) event.preventDefault(); }, { once: true });
          let inputEvents = 0, changes = 0;
          input.addEventListener('input', () => inputEvents++); input.addEventListener('change', () => changes++);
          if (guarded) api.dispatchUserClick(element, () => { if (!api.isSafeAnswerActivation(element, root)) throw Error('unsafe'); });
          else { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); element.dispatchEvent(new Event('change', { bubbles: true })); }
          return { checked: input.checked, peer: peer.checked, observed, inputEvents, changes };
        };
        comparisons.push({ kind, cancel, checked, native: execute(false), guarded: execute(true) });
      }
      return comparisons;
    });
    const out = '.hifox-task/crud/trailblazer-fullstack/kfxz-7/rework-3'; mkdirSync(out, { recursive: true });
    const name = process.env.ANSWER_DYNAMIC_BASELINE_REF ? 'dynamic-red-results' : 'dynamic-current-results';
    writeFileSync(`${out}/${name}.json`, JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), testedSourceRef: process.env.ANSWER_DYNAMIC_BASELINE_REF || 'current source', requests, records, writeback, nativeComparisons }, null, 2));
    await page.screenshot({ path: `${out}/${name}.png` });
    expect(records.filter(x => x.submit || x.reset || x.directSubmit), 'default activation must never occur').toEqual([]);
    expect(requests).toBe(0);
    for (const row of nativeComparisons) expect(row.guarded, JSON.stringify(row)).toEqual(row.native);
    for (const row of writeback) { expect(row.result.success, row.scenario.id).toBe(true); expect(row.hidden).toBe('A'); expect([row.submit, row.reset, row.directSubmit]).toEqual([0, 0, 0]); }
    for (const row of records) {
      expect(row.callbacks.length, row.scenario.id).toBeGreaterThan(0);
      expect(row.callbacks[0].defaultPrevented, row.scenario.id).toBe(false);
      if (row.scenario.mutation) { expect(row.result.success, row.scenario.id).toBe(false); expect(row.hidden).toBe(''); }
      else {
        expect(row.error, row.scenario.id).toBe('');
        if (['radio', 'checkbox', 'label'].includes(row.scenario.safe)) {
          expect(row.checked, row.scenario.id).toBe(!row.scenario.cancel);
          if (row.scenario.safe !== 'label') expect(row.callbacks[0].checked, row.scenario.id).toBe(true);
          expect(row.input, row.scenario.id).toBe(row.scenario.cancel ? 0 : 1);
          const changes = row.scenario.safe === 'label' ? (row.scenario.cancel ? 0 : 1) : (row.scenario.cancel ? 1 : 2);
          expect(row.change, row.scenario.id).toBe(changes); // direct dispatch keeps its existing compatibility change
        }
      }
    }
  } finally { await browser.close(); }
}, 180000);
