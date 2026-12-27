import { describe, expect, it, vi } from 'vitest';
import { downloadCloudQuestionBank, listCloudQuestionBanks } from '../src/platform/cloudQuestionBank';

describe('Android cloud question bank protocol', () => {
  it('returns manifest banks using the Electron response contract', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      banks: [{ id: 'math', path: 'banks/math.json' }], updatedAt: '2026-01-01'
    }), { status: 200 }));
    const result = await listCloudQuestionBanks('github', fetcher);
    expect(fetcher).toHaveBeenCalledWith('https://raw.githubusercontent.com/XiYue-FireFly/Xuexitong-Answer-Helper-Question-bank/main/manifest.json');
    expect(result).toEqual({ success: true, source: 'GitHub', banks: [{ id: 'math', path: 'banks/math.json' }], updatedAt: '2026-01-01' });
  });

  it('downloads a path and parses entries and metadata rather than returning raw content', async () => {
    const entry = { question: '问题', answer: '答案' };
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ entries: [entry], meta: { count: 1 } }), { status: 200 }));
    const result = await downloadCloudQuestionBank({ source: 'gitee', path: 'banks/sample.json' }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('https://gitee.com/SunandMoon-FireFly/xuexitong-answer-helper-question-bank/raw/main/banks/sample.json');
    expect(result).toEqual({ success: true, source: 'Gitee', entries: [entry], meta: { count: 1 } });
  });

  it('rejects invalid bank paths and HTTP failures', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 404 }));
    await expect(downloadCloudQuestionBank({ path: '../secret.json' }, fetcher)).resolves.toMatchObject({ success: false });
    await expect(downloadCloudQuestionBank({ path: 'banks/missing.json' }, fetcher)).resolves.toMatchObject({ success: false, error: expect.stringContaining('404') });
  });
});
