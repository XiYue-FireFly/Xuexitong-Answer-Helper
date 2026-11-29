import { describe, expect, it } from 'vitest';
import { parseWebAnswer, type WebBatch } from '../src/webAI/protocol';
import type { QuestionItem } from '../src/store/appStore';

const q = (i: number, type: QuestionItem['type'] = 'completion'): QuestionItem => ({ id: `id${i}`, hash: `h${i}`, question: `题${i}`, type, options: [], source: 'webview', capturedAt: 0 });
const row = (id: unknown, answer: unknown = '答案') => ({ id, answer, confidence: '0.9' });
const batch = (questions = [q(1)]): WebBatch => ({ requestId: 'exact-request', questions });
const reply = (answers: unknown[], requestId = 'exact-request') => JSON.stringify({ requestId, answers });

describe('KFXZ7 envelope and row contract C06/C07', () => {
  it('extracts balanced envelopes among braces, code blocks and escaped strings', () => {
    const text = '说明 {不是JSON} " prose\n```text\n{}\n```\n```json\n' + reply([row('Q01', '括号 } { [ 与 \\"')]) + '\n```\n说明 {}';
    const result = parseWebAnswer(text, batch(), 'fixture');
    expect(result.items).toHaveLength(1); expect(result.completeEnvelope).toBe(true);
  });
  it.each([' exact-request', 'EXACT-REQUEST', 'old'])('rejects nonexact request %s', request => {
    expect(parseWebAnswer(reply([row('q1')], request), batch(), 'fixture').items).toEqual([]);
  });
  it('rejects conflicting envelopes rather than picking the first/last', () => {
    const result = parseWebAnswer(reply([row('q1')]) + reply([row('q1', '另一答案')]), batch(), 'fixture', true);
    expect(result.items).toEqual([]); expect(result.continuationHashes).toEqual([]); expect(result.errors.join()).toContain('冲突');
  });
  it.each(['q1', 'Q1', 'q01', '1', 1])('normalizes finite question ID %s', id => {
    expect(parseWebAnswer(reply([row(id)]), batch(), 'fixture').items[0]?.question.hash).toBe('h1');
  });
  it('counts collisions after normalization even when rows have identical answers', () => {
    const result = parseWebAnswer(reply([row('q1'), row('Q01')]), batch(), 'fixture');
    expect(result.items).toEqual([]); expect(result.diagnostics[0].classification).toBe('duplicate_conflict');
  });
  it.each(['', '无答案', '暂无答案', '无法确定', '无法解答', '答案：无答案。'])('filters whole no-answer value %s before import', answer => {
    const result = parseWebAnswer(reply([row('q1', answer)]), batch(), 'fixture');
    expect(result.completeEnvelope).toBe(true); expect(result.items).toEqual([]); expect(result.diagnostics[0].classification).toBe('explicit_no_answer');
  });
  it('preserves a normal answer containing a no-answer phrase and records missing confidence', () => {
    const result = parseWebAnswer(reply([{ id: 'q1', answer: '无答案时应检查材料' }]), batch(), 'fixture');
    expect(result.items[0].answer.confidence).toBe(0); expect(result.automatic).toBe(false); expect(result.diagnostics[0].confidenceProvided).toBe(false);
  });
  it('classifies all five categories and emits only valid answers', () => {
    const result = parseWebAnswer(reply([row('q1'), row('q2', '无答案'), row('q3', 3), row('q4'), row('Q04')]), batch([1, 2, 3, 4, 5].map(i => q(i))), 'fixture');
    expect(result.diagnostics.map(item => item.classification)).toEqual(['valid', 'explicit_no_answer', 'invalid', 'duplicate_conflict', 'omitted']);
    expect(result.items.map(item => item.question.hash)).toEqual(['h1']); expect(result.continuationHashes).toEqual([]);
  });
  it('only continues unobserved tail after a contiguous complete prefix, including invalid/no-answer rows', () => {
    const text = '{"requestId":"exact-request","answers":[' + [row('q1'), row('q2', '无答案'), row('q3', 3)].map(JSON.stringify).join(',') + ',{"id":"q4","answer":"unfinished';
    const result = parseWebAnswer(text, batch([1, 2, 3, 4, 5].map(i => q(i))), 'fixture', true);
    expect(result.recoveredCount).toBe(3); expect(result.items).toHaveLength(1); expect(result.continuationHashes).toEqual(['h4', 'h5']);
  });
  it('does not infer a tail from out-of-order rows or a malformed closed envelope', () => {
    for (const text of ['{"requestId":"exact-request","answers":[' + JSON.stringify(row('q3')) + ',' + JSON.stringify(row('q1')) + ',{', '{"requestId":"exact-request","answers":[' + JSON.stringify(row('q1')) + ', invalid}']) {
      expect(parseWebAnswer(text, batch([q(1), q(2), q(3), q(4)]), 'fixture', true).continuationHashes).toEqual([]);
    }
  });
  it.each(['正确', '对', '√', 'T', true, '错误', '错', '×', 'F', false, 'incorrect'])('maps complete judgement token %s', token => {
    expect(parseWebAnswer(reply([row('q1', token)]), batch([q(1, 'judgement')]), 'fixture').items).toHaveLength(1);
  });
  it('rejects long negated judgement prose', () => {
    expect(parseWebAnswer(reply([row('q1', 'This is not correct')]), batch([q(1, 'judgement')]), 'fixture').items).toEqual([]);
  });
  it.each([NaN, Infinity, -1, 2, 'bad', ''])('rejects invalid confidence %s', confidence => {
    expect(parseWebAnswer(reply([{ ...row('q1'), confidence }]), batch(), 'fixture').items).toEqual([]);
  });
  it('recovers only exact unique option content and preserves decimal/sign/unit semantics', () => {
    const b = batch([{ ...q(1, 'single'), options: ['A. 51.2μs', 'B. 512μs', 'Z. -5cm'] }]);
    for (const fields of [{ matchedOptions: ['Ａ． 51.2μs'] }, { choiceLabels: ['Ｚ'] }]) {
      expect(parseWebAnswer(reply([{ ...row('q1'), ...fields }]), b, 'fixture').items).toHaveLength(1);
    }
    for (const fields of [{ choiceLabels: ['A'], matchedOptions: ['512μs'] }, { choiceLabels: ['A'], matchedOptions: ['B. 51.2μs'] }, { matchedOptions: ['+5cm'] }, { choiceLabels: ['A', 'B'] }]) {
      expect(parseWebAnswer(reply([{ ...row('q1'), ...fields }]), b, 'fixture').items).toEqual([]);
    }
  });
});
