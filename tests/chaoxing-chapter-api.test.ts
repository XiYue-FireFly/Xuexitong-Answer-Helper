import { afterEach, describe, expect, it, vi } from 'vitest';

const callPageHook = vi.hoisted(() => vi.fn());

vi.mock('../electron/preload-webview/page-bridge', () => ({ callPageHook }));
vi.mock('../electron/preload-webview/bridge', () => ({ reportWebviewError: vi.fn() }));

import {
  chapterNotOpened,
  extractMArg,
  flattenChapterData,
  runChaoxingMainTask,
  sortChapterData
} from '../electron/preload-webview/chaoxing-chapter-api';

afterEach(() => callPageHook.mockReset());

describe('Chaoxing chapter parsing', () => {
  it('orders nested chapter nodes while preserving sibling order', () => {
    const tree = sortChapterData([
      { id: 'child-2', name: 'Second', parentnodeid: 'parent' },
      { id: 'parent', name: 'Parent' },
      { id: 'child-1', name: 'First', parentnodeid: 'parent' }
    ]);

    expect(flattenChapterData(tree).map(({ id }) => id)).toEqual(['parent', 'child-2', 'child-1']);
  });

  it('extracts task defaults and attachments from chapter detail', () => {
    expect(extractMArg('const mArg = {"defaults":{"courseid":"c1"},"attachments":[{"type":"document"}]};'))
      .toEqual({ defaults: { courseid: 'c1' }, attachments: [{ type: 'document' }] });
    expect(extractMArg('const mArg = {broken};')).toBeNull();
  });

  it('detects chapters that are not open', () => {
    expect(chapterNotOpened('当前章节未开放')).toBe(true);
    expect(chapterNotOpened('章节内容')).toBe(false);
  });
});

describe('Chaoxing chapter task status', () => {
  it('falls back when the chapter task status request fails instead of reporting no work', async () => {
    const courseResponse = {
      data: [{ course: { data: [{ name: 'Course', knowledge: { data: [{ id: 'chapter-1', name: 'Chapter' }] } }] } }]
    };
    callPageHook
      .mockResolvedValueOnce({ ok: true, data: JSON.stringify(courseResponse) })
      .mockResolvedValueOnce({ ok: false, error: 'request failed' });
    const onLog = vi.fn();

    const handled = await runChaoxingMainTask(
      { courseid: 'course', clazzid: 'class', cpi: 'cpi', userid: 'user' },
      {},
      { sleep: vi.fn(), onLog, onStatus: vi.fn(), isRunning: () => true }
    );

    expect(handled).toBe(false);
    expect(onLog).toHaveBeenCalledWith(expect.stringContaining('回退'), 'error');
  });
});
