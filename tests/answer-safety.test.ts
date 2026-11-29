import { describe, expect, it, vi } from 'vitest';
import { parseWebAnswer, buildWebPrompt, type AnswerItem } from '../src/webAI/protocol';
import { WebAIController } from '../src/webAI/WebAIController';
import { appStore, type QuestionItem } from '../src/store/appStore';

const question: QuestionItem = { id: 'guard', hash: 'guard', question: 'Synthetic judgement', type: 'judgement', options: [], source: 'webview', capturedAt: 0 };
describe('F-KFXZ7-003 closed judgement tokens and import contract', () => {
  it.each(['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', '__defineGetter__', 'toLocaleString'])('rejects prototype property %s', answer => {
    const preview = parseWebAnswer(JSON.stringify({ requestId: 'safe', answers: [{ id: 'q1', answer, confidence: .9 }] }), { requestId: 'safe', questions: [question] }, 'fixture');
    expect(preview.items).toEqual([]); expect(preview.automatic).toBe(false);
    expect(preview.diagnostics[0].classification).toBe('invalid');
  });
  it('does not read inherited question-type rules or reference dictionary entries', () => {
    const prompt = buildWebPrompt({ requestId: 'safe', questions: [{ ...question, type: 'constructor' as any, context: 'own context' }], references: Object.create({ guard: { inherited: 'must not enter prompt' } }) });
    expect(prompt).toContain('own context'); expect(prompt).not.toContain('must not enter prompt'); expect(prompt).toContain('未知题型');
  });
  it.each([['true', 'true'], ['T', 'true'], ['正确', 'true'], ['对', 'true'], ['√', 'true'], ['correct', 'true'], ['right', 'true'], [true, 'true'], ['false', 'false'], ['F', 'false'], ['错误', 'false'], ['错', 'false'], ['×', 'false'], ['incorrect', 'false'], ['wrong', 'false'], [false, 'false']])('preserves legal complete token %s', (answer, expected) => {
    const preview = parseWebAnswer(JSON.stringify({ requestId: 'safe', answers: [{ id: 'q1', answer, confidence: .9 }] }), { requestId: 'safe', questions: [question] }, 'fixture');
    expect(preview.items[0]?.answer.answer).toBe(expected); expect(typeof preview.items[0]?.answer.answer).toBe('string');
  });
  it.each([Object, {}, undefined, 'constructor'])('rejects invalid judgement import before any store mutation: %s', value => {
    const upsertQuestionBank = vi.fn(), setAnswerForQuestion = vi.fn();
    const controller = new WebAIController({ store: { ...appStore, getState: appStore.getState.bind(appStore), upsertQuestionBank, setAnswerForQuestion } });
    const item = { question, answer: { answer: value } } as unknown as AnswerItem;
    expect(() => (controller as any).importItems([item])).toThrow();
    expect(upsertQuestionBank).not.toHaveBeenCalled(); expect(setAnswerForQuestion).not.toHaveBeenCalled();
  });
  it('validates the entire batch before importing any valid leading row', () => {
    const upsertQuestionBank = vi.fn(), setAnswerForQuestion = vi.fn();
    const controller = new WebAIController({ store: { ...appStore, getState: appStore.getState.bind(appStore), upsertQuestionBank, setAnswerForQuestion } });
    const valid = { question, answer: { answer: 'true' } } as AnswerItem;
    expect(() => (controller as any).importItems([valid, { ...valid, answer: { answer: {} } }])).toThrow();
    expect(upsertQuestionBank).not.toHaveBeenCalled();
    (controller as any).importItems([valid]); expect(upsertQuestionBank).toHaveBeenCalledOnce(); expect(setAnswerForQuestion).toHaveBeenCalledOnce();
  });
});
