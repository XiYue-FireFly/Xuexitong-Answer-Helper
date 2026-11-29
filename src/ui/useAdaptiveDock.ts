import { useEffect, useReducer, useRef } from 'react';
import { NativeWebView } from '../platform/nativeWebViewPlugin';
import { dockReducer, initialDockState } from './dockState';
import { consumeDockScrollSnapshot, dockScrollSnapshotScript } from './dockScrollBridge';

type ScrollCursor = ReturnType<typeof consumeDockScrollSnapshot>['cursor'];
type Guest = HTMLElement & { executeJavaScript?: (script: string) => Promise<unknown> };
const activeGuest = () => document.querySelector<Guest>('webview[data-active-browser="true"]');

export function useAdaptiveDock(mobile: boolean, running: boolean, panelOpen: boolean, enabled: boolean, onStart: () => void) {
  const [state, dispatch] = useReducer(dockReducer, initialDockState);
  const latest = useRef({ panelOpen, onStart, running });
  const cursor = useRef<ScrollCursor>();
  if ((panelOpen || running) && cursor.current) cursor.current.blocked = true;
  latest.current = { panelOpen, onStart, running };

  useEffect(() => {
    dispatch({ type: 'running', value: running });
    if (running) latest.current.onStart();
  }, [running]);

  useEffect(() => {
    if (!enabled) {
      if (!latest.current.running) dispatch({ type: 'expand' });
      return;
    }
    cursor.current = undefined;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (!document.hidden) {
          const source = mobile ? (await NativeWebView.listTabs()).activeTabId : activeGuest();
          const result = typeof source === 'string'
            ? (await NativeWebView.executeScript(dockScrollSnapshotScript, source)).result
            : await source?.executeJavaScript?.(dockScrollSnapshotScript);
          const snapshot = typeof result === 'string' ? JSON.parse(result) : result;
          if (!disposed && (mobile || source === activeGuest()) && snapshot
            && Number.isSafeInteger(snapshot.lastSeq) && typeof snapshot.docToken === 'string'
            && Array.isArray(snapshot.events)) {
            const blocked = latest.current.panelOpen || latest.current.running;
            const consumed = consumeDockScrollSnapshot(cursor.current, snapshot, source, blocked);
            cursor.current = consumed.cursor;
            if (consumed.reset && !blocked) dispatch({ type: 'expand' });
            for (const event of consumed.events) {
              dispatch({ type: 'scroll', y: event.y, delta: event.delta, panelOpen: false });
            }
          }
        }
      } catch {
        // A guest can detach or replace its document during a sample.
      }
      if (!disposed) timer = setTimeout(poll, 160);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [mobile, enabled]);
  return { collapsed: state.collapsed, expand: () => dispatch({ type: 'expand' }) };
}
