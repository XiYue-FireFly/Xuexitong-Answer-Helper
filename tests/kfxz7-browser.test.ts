import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

describe('KFXZ7 isolated real DOM C03/C072', () => {
  it('preserves scoped essay/rich content, safely falls back to Z, and observes upload UI without submitting', async () => {
    const bundle = await build({ stdin: { contents: `export { applyAnswerV2 } from './electron/preload-webview/answer-applier'; export { webPageAction } from './src/webAI/browserBridge'; export { composerTextMatches } from './src/webAI/composerText';`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife', globalName: 'fixture', plugins: [{ name: 'isolated-host', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const ipcRenderer = { sendToHost() {}, on() {}, send() {} };' }));
    } }] });
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
      const page = await browser.newPage();
      await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
      await page.goto('https://chat.deepseek.com/kfxz7-fixture');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const result = await page.evaluate(async () => {
        const api = (window as any).fixture;
        let submits = 0, execution = 0;
        document.addEventListener('submit', event => { submits++; event.preventDefault(); }, true);
        HTMLFormElement.prototype.submit = HTMLFormElement.prototype.requestSubmit = () => { submits++; };
        (window as any).unexpectedCode = () => { execution++; };
        document.body.insertAdjacentHTML('beforeend', '<form><input id="search" value="keep"><section id="q1" qid="1234" qtype="4"><div id="editor" contenteditable="true"></div><input id="answer1234" type="hidden"><div class="edui-editor-toolbarbox"><input id="font" value="16"></div></section><section id="q2" qid="5678" qtype="4"><textarea>other question</textarea></section></form>');
        const answer = '　　完整段落 <img src=x onerror="unexpectedCode()">\n第二段 ## 保留';
        const payload = { questionHash: 'first', answer, question: { hash: 'first', type: 'essay', selector: '#q1', options: [] } };
        const essay = await api.applyAnswerV2(payload);
        const editorText = document.querySelector('#editor')!.textContent;
        const stale = await api.applyAnswerV2({ ...payload, question: { ...payload.question, selector: '#gone' } });
        const other = (document.querySelector('#q2 textarea') as HTMLTextAreaElement).value;
        const preserved = [(document.querySelector('#search') as HTMLInputElement).value, (document.querySelector('#font') as HTMLInputElement).value];
        document.body.insertAdjacentHTML('beforeend', '<section id="choice" qid="9999" qtype="0"><input id="answer9999" type="hidden"><div id="optA" class="answerBg" data="A" qid="9999"><span class="num_option" data="A">A</span>Apple</div><div id="optZ" class="answerBg" data="Z" qid="9999"><span class="num_option" data="Z">Z</span>Zebra</div></section>');
        // Exercise the exception branch with one unambiguous target only.
        (document.querySelector('#optZ') as HTMLElement).dispatchEvent = () => { throw new Error('fixture click unavailable'); };
        const choice = await api.applyAnswerV2({ questionHash: 'z', answer: 'Zebra', choiceLabels: ['Z'], matchedOptions: ['Zebra'], question: { hash: 'z', type: 'single', selector: '#choice', options: ['A. Apple', 'Z. Zebra'], optionTargets: [{ label: 'A', text: 'Apple', value: 'A', selector: '#optA' }, { label: 'Z', text: 'Zebra', value: 'Z', selector: '#optZ' }] } });
        document.body.insertAdjacentHTML('beforeend', '<form id="composer"><div data-file-name="image.png"><svg class="spin"><circle r="4"></circle></svg><span>image.png</span></div><textarea id="chat-input" placeholder="chat">prompt</textarea><button type="button" aria-label="发送" style="cursor:not-allowed;opacity:.4">send</button></form>');
        const upload = api.webPageAction('inspect', 'deepseek', 'prompt', 0, api.composerTextMatches);
        const disabledSend = api.webPageAction('send', 'deepseek', 'prompt', 0, api.composerTextMatches);
        return { essay, editorText, stale, other, preserved, choice, hidden: (document.querySelector('#answer9999') as HTMLInputElement).value,
          selected: document.querySelector('#optZ .num_option')!.classList.contains('check_answer'), upload, disabledSend, submits, execution };
      });
      expect(result.essay.success, JSON.stringify(result)).toBe(true);
      expect(result.editorText).toContain('完整段落 <img'); expect(result.editorText).toContain('第二段 ## 保留');
      expect(result.stale.success).toBe(false); expect(result.other).toBe('other question'); expect(result.preserved).toEqual(['keep', '16']);
      expect(result.choice.success, JSON.stringify(result)).toBe(true); expect(result.hidden).toBe('Z'); expect(result.selected).toBe(true);
      expect(result.upload).toMatchObject({ attachmentState: 'pending', buttonDisabled: true, pendingUpload: true });
      expect(result.disabledSend.attempted).toBe(false); expect(result.submits).toBe(0); expect(result.execution).toBe(0);
      const dir = '.hifox-task/crud/trailblazer-fullstack/kfxz-7'; mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/browser-evidence.json`, JSON.stringify(result, null, 2));
      await page.screenshot({ path: `${dir}/browser-evidence.png`, fullPage: true });
    } finally { await browser.close(); }
  }, 60000);
});
