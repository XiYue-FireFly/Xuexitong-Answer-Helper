type ScrollSample = { frameId: string; targetId: number; kind: 'scroll' | 'reset'; y: number; delta: number };
export type DockScrollEvent = ScrollSample & { seq: number };
export type DockScrollSnapshot = { docToken: string; lastSeq: number; events: DockScrollEvent[] };
type ScrollCursor = { source: unknown; docToken: string; lastSeenSeq: number; blocked: boolean };

// Kept self-contained so the same implementation can run in each guest realm
// without imports, a preload channel, or the page's eval permissions.
function createDockScrollRuntime() {
  const childKey = '__studyPilotDockScrollChild';
  const topKey = '__studyPilotDockScrollCollector';
  const frameIdPattern = /^[A-Za-z0-9_-]{4,40}$/;
  const clampDelta = (value: number) => Math.max(-80, Math.min(80, value));
  const token = () => 'dock_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
  type BridgeWindow = Window & {
    [childKey]?: () => void;
    [topKey]?: () => DockScrollSnapshot;
  };

  function observeScroll(scope: Window, frameId: string, publish: (sample: ScrollSample) => void) {
    const doc = scope.document;
    const rootY = () => Math.max(scope.scrollY || 0, doc.scrollingElement?.scrollTop || 0,
      doc.documentElement?.scrollTop || 0, doc.body?.scrollTop || 0);
    const positions = new WeakMap<EventTarget, { id: number; y: number }>();
    positions.set(doc, { id: 0, y: rootY() });
    let nextId = 1;
    const onScroll = (event: Event) => {
      if (scope.top !== scope && (scope.innerWidth < 120 || scope.innerHeight < 120)) return;
      const target = event.target;
      const root = target === doc || target === scope || target === doc.documentElement || target === doc.body;
      // nodeType works when a same-origin child uses another DOM realm.
      const element = target && (target as Node).nodeType === 1 ? target as Element : null;
      if (!root && (!element || element.clientHeight < 120 || element.clientWidth < 120
        || element.scrollHeight <= element.clientHeight + 24)) return;
      const key = root ? doc : element!;
      const y = root ? rootY() : Math.max(0, element!.scrollTop);
      if (!Number.isFinite(y)) return;
      const previous = positions.get(key) ?? { id: nextId++, y: 0 };
      positions.set(key, { id: previous.id, y });
      if (y !== previous.y) publish({ frameId, targetId: previous.id, kind: 'scroll', y, delta: clampDelta(y - previous.y) });
    };
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    scope.addEventListener('scroll', onScroll, { passive: true });
    const removeWindowListener = scope.removeEventListener.bind(scope);
    return () => {
      doc.removeEventListener('scroll', onScroll, true);
      removeWindowListener('scroll', onScroll);
    };
  }

  function installChild(scope: BridgeWindow, report?: (sample: ScrollSample) => void): () => void {
    if (!scope.top || scope.top === scope) return () => {};
    if (typeof scope[childKey] === 'function') return scope[childKey]!;
    const top = scope.top;
    const frameId = token();
    const publish = report ?? (sample => top.postMessage({ __studyPilotDockScroll: 1, ...sample }, '*'));
    let hasScrolled = false;
    let disposed = false;
    const removeWindowListener = scope.removeEventListener.bind(scope);
    const stop = observeScroll(scope, frameId, sample => {
      hasScrolled = true;
      publish(sample);
    });
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      stop();
      removeWindowListener('pagehide', onHide);
      try {
        if (scope[childKey] === dispose) delete scope[childKey];
      } catch {
        // The old WindowProxy can already point at a cross-origin document.
      }
      if (hasScrolled) publish({ frameId, targetId: 0, kind: 'reset', y: 0, delta: 0 });
    };
    const onHide = (event: PageTransitionEvent) => {
      dispose();
      if (event.persisted) scope.addEventListener('pageshow', () => installChild(scope, report), { once: true });
    };
    scope.addEventListener('pagehide', onHide, { once: true });
    scope[childKey] = dispose;
    return dispose;
  }

  function readTop(scope: BridgeWindow): DockScrollSnapshot {
    if (typeof scope[topKey] === 'function') return scope[topKey]!();
    const docToken = token();
    const events: DockScrollEvent[] = [];
    let lastSeq = 0;
    let activeFrameId: string | undefined;
    let activeSource: Window | undefined;
    const record = (sample: ScrollSample, source: Window) => {
      if (sample.kind === 'reset') {
        if (sample.frameId !== activeFrameId || source !== activeSource) return;
        activeFrameId = undefined;
        activeSource = undefined;
      } else {
        activeFrameId = sample.frameId;
        activeSource = source;
      }
      events.push({ ...sample, seq: ++lastSeq });
      if (events.length > 64) events.shift();
    };
    observeScroll(scope, docToken, sample => record(sample, scope));
    scope.addEventListener('message', event => {
      const source = event.source as Window | null;
      const data = event.data;
      if (!event.isTrusted || !source || source === scope || data?.__studyPilotDockScroll !== 1) return;
      if (typeof data.frameId !== 'string' || !frameIdPattern.test(data.frameId)
        || !Number.isSafeInteger(data.targetId) || data.targetId < 0
        || !Number.isFinite(data.y) || data.y < 0 || !Number.isFinite(data.delta)) return;
      if (data.kind === 'scroll' && source.top === scope) {
        record({ frameId: data.frameId, targetId: data.targetId, kind: 'scroll', y: data.y, delta: clampDelta(data.delta) }, source);
      } else if (data.kind === 'reset') {
        record({ frameId: data.frameId, targetId: data.targetId, kind: 'reset', y: 0, delta: 0 }, source);
      }
    });

    // Follow same-origin documents, not WindowProxy identity, which survives
    // iframe navigation. A host-installed collector takes precedence if present.
    const observed = new WeakSet<Document>();
    const frames = new Map<HTMLIFrameElement, { doc: Document; dispose: () => void }>();
    const scan = () => {
      const seen = new Set<HTMLIFrameElement>();
      const visit = (doc: Document) => {
        if (!observed.has(doc)) {
          observed.add(doc);
          doc.addEventListener('load', onFrameLoad, true);
          const observer = new MutationObserver(queueScan);
          observer.observe(doc, { childList: true, subtree: true });
          if (doc !== scope.document) doc.defaultView?.addEventListener('pagehide', () => {
            observer.disconnect();
            doc.removeEventListener('load', onFrameLoad, true);
            observed.delete(doc);
          }, { once: true });
        }
        for (const frame of doc.querySelectorAll('iframe')) {
          seen.add(frame);
          const child = frame.contentWindow as BridgeWindow | null;
          const childDoc = frame.contentDocument;
          const old = frames.get(frame);
          if (old && old.doc !== childDoc) { old.dispose(); frames.delete(frame); }
          if (!child || !childDoc) continue;
          try {
            if (!frames.has(frame) && !child[childKey]) {
              const dispose = installChild(child, sample => record(sample, child));
              frames.set(frame, { doc: childDoc, dispose });
            }
            visit(childDoc);
          } catch {
            // Navigation can replace the iframe with a cross-origin document.
          }
        }
      };
      visit(scope.document);
      for (const [frame, entry] of frames) if (!seen.has(frame)) {
        entry.dispose();
        frames.delete(frame);
      }
    };
    let scanQueued = false;
    function onFrameLoad(event: Event) {
      const frame = event.target as HTMLIFrameElement | null;
      if (frame?.localName !== 'iframe') return;
      const changed = frame.contentWindow;
      // A cross-origin navigation can discard pagehide messages with the old
      // document. The embedding document still observes the iframe load.
      if (changed && activeFrameId) {
        for (let current: Window | null | undefined = activeSource; current && current !== scope; current = current.parent) {
          if (current === changed) {
            record({ frameId: activeFrameId, targetId: 0, kind: 'reset', y: 0, delta: 0 }, activeSource!);
            break;
          }
          if (current.parent === current) break;
        }
      }
      queueScan();
    }
    function queueScan() {
      if (scanQueued) return;
      scanQueued = true;
      queueMicrotask(() => { scanQueued = false; scan(); });
    }
    scan();
    scope[topKey] = () => {
      if (activeSource && activeSource !== scope && (activeSource.closed || activeSource.top !== scope) && activeFrameId) {
        record({ frameId: activeFrameId, targetId: 0, kind: 'reset', y: 0, delta: 0 }, activeSource);
      }
      return { docToken, lastSeq, events: events.slice() };
    };
    return scope[topKey]!();
  }

  return { installChild, readTop };
}

const runtime = createDockScrollRuntime();
export function installDockScrollChildBridge(scope: Window = window) { return runtime.installChild(scope); }
export function readDockScrollSnapshot(scope: Window = window) { return runtime.readTop(scope); }
export const dockScrollChildScript = '(' + createDockScrollRuntime.toString() + ')().installChild(window); void 0';
export const dockScrollSnapshotScript = '(' + createDockScrollRuntime.toString() + ')().readTop(window)';

export function consumeDockScrollSnapshot(
  previous: ScrollCursor | undefined,
  snapshot: DockScrollSnapshot,
  source: unknown,
  blocked: boolean,
) {
  const reset = !previous || source !== previous.source || snapshot.docToken !== previous.docToken;
  const cursor = { source, docToken: snapshot.docToken, lastSeenSeq: snapshot.lastSeq, blocked };
  const events = reset || blocked || previous.blocked ? [] : snapshot.events.filter(event => event.seq > previous.lastSeenSeq);
  return { cursor, events, reset };
}
