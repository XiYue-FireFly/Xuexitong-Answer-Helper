import { describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  consumeDockScrollSnapshot, dockScrollChildScript, dockScrollSnapshotScript,
  installDockScrollChildBridge, readDockScrollSnapshot, type DockScrollEvent,
} from '../src/ui/dockScrollBridge';
import { dockReducer, initialDockState } from '../src/ui/dockState';

function browserWindow() {
  const scope = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    documentElement: { scrollTop: 0 }, body: { scrollTop: 0 }, scrollingElement: { scrollTop: 0 },
    querySelectorAll: () => [],
  });
  const win = Object.assign(scope, {
    document, scrollY: 0, innerWidth: 1000, innerHeight: 700,
    postMessage: vi.fn(), top: scope, closed: false,
  });
  return { win, document, scope: win as unknown as Window };
}

function emit(target: EventTarget, type: string, fields: Record<string, unknown> = {}) {
  const event = new Event(type);
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
}

const scrollElement = (y = 0, w = 200, h = 240, scrollHeight = 2000) => ({
  nodeType: 1, scrollTop: y, clientWidth: w, clientHeight: h, scrollHeight,
});
const nativeScroll = (doc: EventTarget, target: unknown) => emit(doc, 'scroll', { target });

describe('R8 scroll collection', () => {
  it('normalizes root aliases, tracks element identities and keeps ordered deltas', () => {
    const { win, document, scope } = browserWindow();
    win.scrollY = 500;
    vi.stubGlobal('MutationObserver', class { observe() {} });
    try {
      const first = readDockScrollSnapshot(scope);
      win.scrollY = 460;
      nativeScroll(document, document.documentElement);
      nativeScroll(document, document.body);
      const one = scrollElement(500), two = scrollElement(90);
      nativeScroll(document, one);
      nativeScroll(document, two);
      one.scrollTop = 480;
      nativeScroll(document, one);
      const next = readDockScrollSnapshot(scope);
      expect(next.docToken).toBe(first.docToken);
      expect(next.lastSeq).toBe(4);
      expect(next.events.map(({ seq, targetId, y, delta }) => [seq, targetId, y, delta])).toEqual([
        [1, 0, 460, -40], [2, 1, 500, 80], [3, 2, 90, 80], [4, 1, 480, -20],
      ]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('collects only scroll from useful areas, and resets only after real activity', () => {
    const { win, document, scope } = browserWindow();
    const top = browserWindow().win;
    win.top = top;
    win.scrollY = 1000;
    const release = installDockScrollChildBridge(scope);
    expect(installDockScrollChildBridge(scope)).toBe(release);
    nativeScroll(document, scrollElement(200, 119));
    nativeScroll(document, scrollElement(200, 200, 119));
    nativeScroll(document, scrollElement(200, 200, 240, 264));
    win.innerWidth = 1;
    win.scrollY = 960;
    nativeScroll(document, document);
    expect(top.postMessage).not.toHaveBeenCalled();
    win.innerWidth = 500;
    nativeScroll(document, document);
    expect(top.postMessage).toHaveBeenCalledExactlyOnceWith({
      __studyPilotDockScroll: 1, frameId: expect.stringMatching(/^[A-Za-z0-9_-]{4,40}$/),
      targetId: 0, kind: 'scroll', y: 960, delta: -40,
    }, '*');
    emit(win, 'pagehide');
    release();
    expect(top.postMessage).toHaveBeenCalledTimes(2);
    expect(top.postMessage.mock.lastCall?.[0]).toMatchObject({ kind: 'reset', y: 0, delta: 0 });
    const idle = browserWindow();
    idle.win.top = top;
    installDockScrollChildBridge(idle.scope);
    emit(idle.win, 'pagehide');
    expect(top.postMessage).toHaveBeenCalledTimes(2);
  });

  it('validates messages, binds reset to active frame and sender, and bounds queue to 64', () => {
    const { win, scope } = browserWindow();
    vi.stubGlobal('MutationObserver', class { observe() {} });
    try {
      readDockScrollSnapshot(scope);
      const sender = { top: win, closed: false }, another = { top: win, closed: false };
      const valid = { __studyPilotDockScroll: 1, frameId: 'frame_1', targetId: 0, kind: 'scroll', y: 90, delta: 999 };
      const post = (data: unknown, source: unknown = sender, isTrusted = true) => emit(win, 'message', { data, source, isTrusted });
      post(valid, win);
      post(valid, null);
      post(valid, {}, false);
      post(valid, { top: {} });
      for (const change of [{ frameId: 'x!' }, { targetId: -1 }, { targetId: 1.5 },
        { targetId: Number.MAX_SAFE_INTEGER + 1 }, { y: NaN }, { y: '90' }, { y: -1 }, { delta: Infinity },
        { __studyPilotDockScroll: true }, { kind: 'other' }]) post({ ...valid, ...change });
      expect(readDockScrollSnapshot(scope).events).toEqual([]);
      for (let i = 0; i < 70; i++) post({ ...valid, y: i + 90 });
      post({ ...valid, kind: 'reset' }, another);
      post({ ...valid, frameId: 'frame_2', kind: 'reset' });
      post({ ...valid, kind: 'reset' });
      const events = readDockScrollSnapshot(scope).events;
      expect(events).toHaveLength(64);
      expect(events[0]).toMatchObject({ seq: 8, delta: 80 });
      expect(events.at(-1)).toEqual({ seq: 71, frameId: 'frame_1', targetId: 0, kind: 'reset', y: 0, delta: 0 });
    } finally { vi.unstubAllGlobals(); }
  });

  it('serializes both sides without relying on an imported function in the guest', () => {
    const { win, document } = browserWindow();
    const child = browserWindow();
    child.win.top = win;
    runInNewContext(dockScrollChildScript, { window: child.win, WeakMap });
    child.win.scrollY = 100;
    nativeScroll(child.document, child.document);
    expect(win.postMessage).toHaveBeenCalledOnce();
    const context = { window: win, WeakMap, MutationObserver: class { observe() {} } };
    const first = runInNewContext(dockScrollSnapshotScript, context);
    win.scrollY = 80;
    nativeScroll(document, document);
    expect(runInNewContext(dockScrollSnapshotScript, context)).toMatchObject({ docToken: first.docToken, lastSeq: 1 });
  });
});

describe('R8 scroll consumption', () => {
  const scroll = (seq: number, y: number, delta: number, targetId = 0): DockScrollEvent => ({
    seq, frameId: 'frame_a', targetId, kind: 'scroll', y, delta,
  });
  const snapshot = (events: DockScrollEvent[], docToken = 'doc_a') => ({ docToken, events, lastSeq: events.at(-1)?.seq ?? 0 });
  const feed = (events: DockScrollEvent[]) => events.reduce((state, { y, delta }) =>
    dockReducer(state, { type: 'scroll', y, delta, panelOpen: false }), initialDockState);

  it('uses the event delta across container switches and preserves intermediate top and descent events', () => {
    const base = consumeDockScrollSnapshot(undefined, snapshot([scroll(1, 500, 80)]), 'tab', false);
    const switched = consumeDockScrollSnapshot(base.cursor, snapshot([
      scroll(1, 500, 80), scroll(2, 90, 80, 1),
    ]), 'tab', false);
    expect(feed(switched.events).collapsed).toBe(true);
    const next = consumeDockScrollSnapshot(base.cursor, snapshot([
      scroll(1, 500, 80), scroll(2, 0, -80), scroll(3, 40, 20, 1), scroll(4, 55, 15, 1),
    ]), 'tab', false);
    expect(next.events.map(({ seq, delta }) => [seq, delta])).toEqual([[2, -80], [3, 20], [4, 15]]);
    expect(feed(next.events).collapsed).toBe(true);
  });

  it('consumes blocked samples and discards the first queued sample after closing the panel', () => {
    const base = consumeDockScrollSnapshot(undefined, snapshot([]), 'tab', false);
    const open = consumeDockScrollSnapshot(base.cursor, snapshot([scroll(1, 60, 60)]), 'tab', true);
    const close = consumeDockScrollSnapshot(open.cursor, snapshot([scroll(2, 190, 60)]), 'tab', false);
    expect(open.events).toEqual([]);
    expect(close.events).toEqual([]);
    const after = consumeDockScrollSnapshot(close.cursor, snapshot([scroll(3, 240, 50)]), 'tab', false);
    expect(after.events).toHaveLength(1);
  });

  it('restores a fresh cursor when the active tab or top document changes', () => {
    const base = consumeDockScrollSnapshot(undefined, snapshot([scroll(10, 100, 80)]), 'tab', false);
    const nav = consumeDockScrollSnapshot(base.cursor, snapshot([], 'doc_b'), 'tab', false);
    expect(nav).toMatchObject({ reset: true, events: [], cursor: { lastSeenSeq: 0 } });
    const after = consumeDockScrollSnapshot(nav.cursor, snapshot([scroll(1, 90, 80)], 'doc_b'), 'tab', false);
    expect(after.events).toHaveLength(1);
    const tab = consumeDockScrollSnapshot(after.cursor, snapshot([scroll(9, 90, 80)], 'doc_c'), 'another', false);
    expect(tab).toMatchObject({ reset: true, events: [] });
  });
});
