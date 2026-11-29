import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerElement } from './helpers/answer-dom';
import { isSafeAnswerActivation } from '../electron/preload-webview/answer-applier';

vi.mock('../electron/preload-webview/bridge', () => ({ reportWebviewError: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());
const safe = (element: AnswerElement, root: AnswerElement) => isSafeAnswerActivation(element as unknown as Element, root as unknown as HTMLElement);
describe('answer activation policy', () => {
  it.each(['submit', 'reset', '', 'bogus', ' button '])('rejects button effective type %s at any ancestor depth', type => {
    const root = new AnswerElement('SECTION');
    const leaf = new AnswerElement('SPAN'); root.append(new AnswerElement('BUTTON', type ? { type } : {}).append(new AnswerElement('DIV').append(leaf)));
    expect(safe(leaf, root)).toBe(false);
  });
  it.each(['submit', 'reset', 'image'])('rejects input activation and label association for %s', type => {
    const root = new AnswerElement('SECTION'), input = new AnswerElement('INPUT', { id: 'control', type, form: 'external' });
    const leaf = new AnswerElement('SPAN'); root.append(new AnswerElement('LABEL', { for: 'control' }).append(leaf), input);
    vi.stubGlobal('document', { getElementById: () => input });
    expect(safe(input, root)).toBe(false); expect(safe(leaf, root)).toBe(false);
  });
  it('rejects an otherwise safe label control outside this question', () => {
    const root = new AnswerElement('SECTION'), leaf = new AnswerElement('SPAN'); root.append(new AnswerElement('LABEL', { for: 'elsewhere' }).append(leaf));
    vi.stubGlobal('document', { getElementById: () => new AnswerElement('INPUT', { type: 'checkbox' }) });
    expect(safe(leaf, root)).toBe(false);
  });
  it('allows ordinary options in a form and type=button with an external form owner', () => {
    const form = new AnswerElement('FORM'), root = new AnswerElement('SECTION'), leaf = new AnswerElement('SPAN');
    form.append(root.append(new AnswerElement('BUTTON', { type: 'button', form: 'external' }).append(leaf)));
    expect(safe(leaf, root)).toBe(true); expect(safe(form, form)).toBe(false);
    root.children = []; root.append(leaf); expect(safe(leaf, root)).toBe(true);
  });
  it('rejects moved or detached question targets', () => {
    const root = new AnswerElement('SECTION'), leaf = new AnswerElement('SPAN');
    expect(safe(leaf, root)).toBe(false); root.append(leaf); Object.assign(root, { isConnected: false }); expect(safe(leaf, root)).toBe(false);
  });
});
