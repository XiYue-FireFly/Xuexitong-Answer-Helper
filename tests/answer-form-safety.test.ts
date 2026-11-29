import { it, expect } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

it('F-KFXZ7-002: extracted options never activate submit/reset controls, labels or associated forms', async () => {
  const bundle = await build({ stdin: { contents: `export {applyAnswerV2} from './electron/preload-webview/answer-applier'; export {extractOptionTargets} from './electron/preload-webview/question-extractor'; export {parseWebAnswer,optionPairs} from './src/webAI/protocol';`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'fixture', plugins: [{ name: 'isolated-host', setup(builder) {
    if (process.env.ANSWER_SAFETY_BASELINE_REF) builder.onLoad({ filter: /(?:answer-applier|interaction|protocol|dom-utils)\.ts$/ }, args => ({ contents: execFileSync('git', ['show', `${process.env.ANSWER_SAFETY_BASELINE_REF}:${path.relative(process.cwd(), args.path).replaceAll('\\', '/')}`], { encoding: 'utf8' }), loader: 'ts', resolveDir: path.dirname(args.path) }));
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const ipcRenderer={sendToHost(){},on(){},send(){}};' }));
  } }] });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const records: any[] = [];
  try {
    const page = await browser.newPage(); let requests = 0;
    await page.route('**/*', route => { if (route.request().url().includes('submit-sink')) requests++; return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }); });
    await page.goto('https://owned-fixture.invalid/answer'); await page.addScriptTag({ content: bundle.outputFiles[0].text });
    for (const kind of ['submit-span', 'submit-svg', 'default-button', 'invalid-button', 'reset-span', 'form-submit', 'form-reset', 'input-submit', 'input-reset', 'input-image', 'label-submit', 'label-reset', 'label-image', 'local-label-submit', 'local-label-reset', 'mutate-control', 'detach-root', 'safe-button', 'safe-form-button', 'safe-label-radio', 'safe-div', 'safe-span']) {
      const record = await page.evaluate(async kind => {
        const marker = '<span id="optA" class="num_option" data="A" qid="1234">A</span>. Apple';
        let option = marker, external = '', mutate = false;
        if (kind === 'submit-span') option = `<button type="submit">${marker}</button>`;
        if (kind === 'submit-svg') option = '<button type="submit"><svg id="optA" class="num_option" data="A" qid="1234" width="20" height="20"><text>A</text></svg>. Apple</button>';
        if (kind === 'default-button') option = `<button>${marker}</button>`;
        if (kind === 'invalid-button') option = `<button type="bogus">${marker}</button>`;
        if (kind === 'reset-span') option = `<button type="reset">${marker}</button>`;
        if (kind.startsWith('form-')) option = `<button type="${kind.endsWith('reset') ? 'reset' : 'submit'}" form="outside">${marker}</button>`;
        if (kind.startsWith('input-')) option = `<label>A. Apple<input id="optA" class="num_option" data="A" qid="1234" type="${kind.slice(6)}" value="A" alt="A. Apple"></label>`;
        if (kind.startsWith('label-')) { option = `<label for="activated">${marker}</label>`; external = `<input id="activated" type="${kind.slice(6)}" form="outside" value="action">`; }
        if (kind.startsWith('local-label-')) option = `<label for="activated">${marker}</label><input id="activated" type="${kind.slice(12)}" form="outside" value="action">`;
        if (kind === 'mutate-control') { option = `<button id="changes" type="button">${marker}</button>`; mutate = true; }
        if (kind === 'detach-root') option = `<button id="detaches" type="button">${marker}</button>`;
        if (kind === 'safe-button' || kind === 'safe-form-button') option = `<button type="button" ${kind === 'safe-form-button' ? 'form="outside"' : ''}>${marker}</button>`;
        if (kind === 'safe-label-radio') option = `<label for="option-radio">${marker}</label><input id="option-radio" type="radio" value="A" qid="1234" hidden>`;
        if (kind === 'safe-div') option = `<div class="answerBg" data="A" qid="1234">${marker}</div>`;
        document.body.innerHTML = `<form id="outside" action="/submit-sink"><input id="sentinel" value="keep"></form><form id="form" action="/submit-sink"><section id="q" qid="1234" qtype="0"><input id="answer1234" type="hidden">${option}<div id="optB" class="answerBg" data="B" qid="1234"><span class="num_option" data="B">B</span>. Banana</div></section></form>${external}`;
        let submits = 0, resets = 0, directSubmits = 0;
        document.querySelectorAll('form').forEach(form => { form.addEventListener('submit', event => { submits++; event.preventDefault(); }); form.addEventListener('reset', event => { resets++; event.preventDefault(); }); });
        HTMLFormElement.prototype.submit = () => { directSubmits++; };
        if (mutate) document.querySelector('#changes')!.addEventListener('mousedown', () => document.querySelector('#changes')!.setAttribute('type', 'submit'));
        if (kind === 'detach-root') document.querySelector('#detaches')!.addEventListener('mousedown', () => document.querySelector('#q')!.remove());
        const api = (window as any).fixture;
        const extracted = api.extractOptionTargets(document.querySelector('#q'));
        if (kind !== 'input-image' && extracted.length < 2) throw Error('Expected real extraction for ' + kind);
        const targets = extracted.length >= 2 ? extracted : [{ label: 'A', text: 'A. Apple', value: 'A', selector: '#optA' }, { label: 'B', text: 'B. Banana', value: 'B', selector: '#optB' }];
        const question = { id: 'guard', hash: 'guard', type: 'single', question: 'Synthetic choice', options: targets.map((t: any) => t.text), optionTargets: targets, source: 'webview', capturedAt: 0, selector: '#q' };
        const chosen = api.optionPairs(question).find((entry: any) => entry.label === 'A');
        if (!chosen) throw Error('fixture did not extract option A: ' + JSON.stringify(extracted));
        const preview = api.parseWebAnswer(JSON.stringify({ requestId: 'guard', answers: [{ id: 'q1', answer: chosen.text, choiceLabels: ['A'], matchedOptions: [chosen.text], confidence: .9 }] }), { requestId: 'guard', questions: [question] }, 'fixture');
        if (preview.items.length !== 1) throw Error('fixture parser rejected ' + kind + ': ' + JSON.stringify({ errors: preview.errors, extracted }));
        const result = await api.applyAnswerV2({ ...preview.items[0].answer, question });
        return { kind, targetSource: extracted.length >= 2 ? 'actual extraction' : 'captured target for unsupported image control', extracted, parserItems: preview.items.length, result, submits, resets, directSubmits, hidden: (document.querySelector('#answer1234') as HTMLInputElement | null)?.value || '', sentinel: (document.querySelector('#sentinel') as HTMLInputElement).value };
      }, kind);
      records.push(record);
    }
    const out = '.hifox-task/crud/trailblazer-fullstack/kfxz-7/rework-2'; mkdirSync(out, { recursive: true });
    const label = process.env.ANSWER_SAFETY_BASELINE_REF ? 'dom-baseline-regression' : 'dom-regression';
    writeFileSync(`${out}/${label}.json`, JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), testedSourceRef: process.env.ANSWER_SAFETY_BASELINE_REF || 'working source', source: 'actual extractor -> parser -> applier; isolated Chromium; only Electron host stub', requests, records }, null, 2));
    await page.screenshot({ path: `${out}/dom-regression.png` });
    expect(records.every(row => row.submits === 0 && row.resets === 0 && row.directSubmits === 0), JSON.stringify(records.filter(row => row.submits || row.resets || row.directSubmits))).toBe(true);
    expect(requests).toBe(0); expect(records.every(row => row.sentinel === 'keep')).toBe(true);
    for (const row of records.filter(row => row.kind.startsWith('safe-'))) { expect(row.result.success, JSON.stringify(row)).toBe(true); expect(row.hidden).toBe('A'); }
    for (const row of records.filter(row => !row.kind.startsWith('safe-'))) expect(row.result.success, JSON.stringify(row)).toBe(false);
  } finally { await browser.close(); }
}, 120000);
