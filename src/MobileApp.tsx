import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AIPanel } from './components/AIPanel';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { BugReportPanel } from './components/BugReportPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { KnowledgeBase } from './components/KnowledgeBase';
import { SettingsPanel } from './components/SettingsPanel';
import { TokenUsagePanel } from './components/TokenUsagePanel';
import { TutorialPanel } from './components/TutorialPanel';
import { ChapterLearningPanel } from './components/ChapterLearningPanel';
import { MobileToolDock, DOCK_BOUNDS_CHANGED_EVENT, type MobileToolTab } from './components/MobileToolDock';
import { useDockPreferences } from './ui/dockPreferences';
import { useAdaptiveDock } from './ui/useAdaptiveDock';
import { continuousCapture } from './mobile/continuousCapture';
import { useToolDissolve } from './mobile/useToolDissolve';
import { useBackgroundTask } from './mobile/useBackgroundTask';
import { TaskStatus } from './platform/taskStatusPlugin';
import { appStore, useAppStore } from './store/appStore';
import { getPlatformAPI } from './platform';
import { startAndroidBrowser } from './platform/androidBrowser';
import { webAISessions } from './webAI/WebAISessionManager';
import { NativeWebView, type NativeBrowserState } from './platform/nativeWebViewPlugin';
import {
  ArrowLeft, ArrowRight, ChevronDown, ChevronUp,
  Globe, Moon, Plus, RefreshCw, Sun, X,
} from 'lucide-react';

const HOME_URL = 'https://i.chaoxing.com';

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return HOME_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // bare hostname or search query
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(trimmed)) return `https://${trimmed}`;
  return `https://www.baidu.com/s?wd=${encodeURIComponent(trimmed)}`;
}

export default function MobileApp() {
  useBackgroundTask();
  const { settings, status, logs, liveRunning, batchRunning, livePaused } = useAppStore();
  const [activeTab, setActiveTab] = useState<MobileToolTab>('automation');
  // Keep mounted editors and their subscriptions, without rendering all seven
  // large trees again for each movement/selection of the floating controls.
  const toolPages = useMemo(() => ({ automation: <AIPanel />, snapshot: <KnowledgeBase />, tokens: <TokenUsagePanel />,
    history: <HistoryPanel />, bugs: <BugReportPanel />, tutorial: <TutorialPanel />, chapter: <ChapterLearningPanel />, settings: <SettingsPanel /> }), []);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelPresent, setPanelPresent] = useState(false);
  const chapterPollingTabs = useRef(new Set<string>());
  const chapterEventCursors = useRef(new Map<string, { url: string; id: number }>());
  const blockBrowser = panelOpen || panelPresent;

  const togglePanel = (open: boolean) => setPanelOpen(open);
  const [backdrop, setBackdrop] = useState('');
  const [browserUrl, setBrowserUrl] = useState(HOME_URL);
  const [browserTitle, setBrowserTitle] = useState('学习通');
  const [urlInput, setUrlInput] = useState(HOME_URL);
  const [urlEditing, setUrlEditing] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [browserTabs, setBrowserTabs] = useState<NativeBrowserState[]>([]);
  const [activeBrowserTab, setActiveBrowserTab] = useState('study');
  const sessions = useSyncExternalStore(webAISessions.subscribe, webAISessions.getSnapshot);
  const workflow = useSyncExternalStore(sessions.controller.subscribe, sessions.controller.getSnapshot);
  const headerRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const lastNativeLayout = useRef('');
  const dissolveCanvas = useRef<HTMLCanvasElement>(null);
  const toolMotion = useToolDissolve(sheetRef, dissolveCanvas);
  const dismissPanel = () => {
    if (toolMotion.dissolving) { toolMotion.cancel(); setPanelOpen(false); }
    else void toolMotion.run('close', () => setPanelOpen(false));
  };
  const dockPreferences = useDockPreferences();
  const automaticRunning = (liveRunning && !livePaused) || batchRunning
    || (workflow.flow === 'automatic' && workflow.busy && !workflow.paused) || sessions.sessions.some(session => {
    const task = session.controller.getSnapshot(); return task.flow === 'automatic' && task.busy && !task.paused;
  });
  const dock = useAdaptiveDock(true, automaticRunning, panelOpen, dockPreferences.autoCollapse, () => {
    toolMotion.cancel(); setPanelOpen(false);
  });
  useEffect(() => {
    const openTool = (event: Event) => {
      const tab = (event as CustomEvent).detail as MobileToolTab;
      if (!['tokens', 'history', 'bugs', 'tutorial', 'settings'].includes(tab)) return;
      toolMotion.cancel(); dock.expand(); setActiveTab(tab); setPanelOpen(true);
    };
    window.addEventListener('studypilot:open-tool', openTool);
    return () => window.removeEventListener('studypilot:open-tool', openTool);
  }, []);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const outsideGesture = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    sheetRef.current?.toggleAttribute('inert', !panelOpen);
    if (panelOpen) { setPanelPresent(true); return; }
    sheetRef.current?.classList.remove('is-dissolving');
    // Keep interception until the visual close finishes, including rapid reversals.
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => setPanelPresent(false), reduced ? 0 : 300);
    return () => clearTimeout(timer);
  }, [panelOpen]);

  // Auto-collapse panel when AI answering / automation starts
  const prevStatusRef = useRef(status);
  useEffect(() => {
    const wasIdle = !['calling_ai', 'executing'].includes(prevStatusRef.current);
    const isActive = ['calling_ai', 'executing'].includes(status);
    if (wasIdle && isActive && panelOpen) {
      toolMotion.cancel();
      togglePanel(false);
    }
    prevStatusRef.current = status;
  }, [status]);

  // Theme
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.body.dataset.theme = settings.theme;
    document.body.classList.add('mobile-ui');
    return () => {
      delete document.documentElement.dataset.theme;
      delete document.body.dataset.theme;
      document.body.classList.remove('mobile-ui');
    };
  }, [settings.theme]);

  useEffect(() => startAndroidBrowser(), []);

  useEffect(() => {
    const show = () => {
      void TaskStatus.consumeOpenTask().catch(() => undefined);
      const running = webAISessions.getSnapshot().sessions.find(session => session.controller.getSnapshot().busy);
      if (running) webAISessions.select(running.id);
      toolMotion.cancel(); setActiveTab('automation'); setPanelOpen(true); setUrlEditing(false);
    };
    window.addEventListener('studypilot:show-task', show);
    void TaskStatus.consumeOpenTask().then(result => { if (result.open) show(); }).catch(() => undefined);
    return () => window.removeEventListener('studypilot:show-task', show);
  }, []);

  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const update = async () => {
      const request = ++revision;
      try {
        const result = await NativeWebView.listTabs();
        if (disposed || request !== revision) return;
        setBrowserTabs(result.tabs);
        setActiveBrowserTab(result.activeTabId);
        const state = result.tabs.find(tab => tab.tabId === result.activeTabId);
        if (!state) return;
        setBrowserUrl(state.url);
        setBrowserTitle(state.title || state.url);
        setCanGoBack(state.canGoBack);
        setCanGoForward(state.canGoForward);
        if (!state.loading && /^https?:/.test(state.url)) webAISessions.selectForTab({ tabId: state.tabId, url: state.url }, state.title);
      } catch (error) { console.error(error); }
    };
    const listener = NativeWebView.onNavigationChanged(update);
    void update();
    return () => { disposed = true; void listener.then(handle => handle.remove()); };
  }, []);

  useEffect(() => {
    if (['sending', 'applying'].includes(workflow.phase)) { toolMotion.cancel(); setPanelOpen(false); }
  }, [workflow.phase]);

  useEffect(() => {
    const show = () => { toolMotion.cancel(); setPanelOpen(false); setUrlEditing(false); };
    window.addEventListener('studypilot:show-source', show);
    return () => window.removeEventListener('studypilot:show-source', show);
  }, []);

  useEffect(() => {
    headerRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeBrowserTab]);

  useEffect(() => {
    if (!urlEditing) setUrlInput(browserUrl);
  }, [browserUrl, urlEditing]);

  useEffect(() => {
    if (!panelOpen) return;
    let cancelled = false;
    let foreground = true;
    let revision = 0;
    const capture = async () => {
      const request = ++revision;
      await NativeWebView.captureBackdrop().then(result => {
        if (!cancelled && request === revision && result.dataUrl) setBackdrop(result.dataUrl);
      }).catch(() => undefined);
    };
    const captures = continuousCapture(capture, 1000, 1500);
    const visibility = () => { ++revision; captures.setVisible(foreground && !document.hidden); };
    const nativeVisibility = NativeWebView.onVisibilityChanged(state => { foreground = state.visible; visibility(); });
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => { cancelled = true; ++revision; captures.dispose(); void nativeVisibility.then(listener => listener.remove()); document.removeEventListener('visibilitychange', visibility); };
  }, [panelOpen, browserUrl, activeBrowserTab]);

  useLayoutEffect(() => {
    let frame = 0;
    let movingUntil = performance.now() + 480;
    const updateLayout = () => {
      const header = headerRef.current?.getBoundingClientRect();
      const tabs = tabsRef.current?.getBoundingClientRect();
      const sheet = sheetRef.current;
      if (!header || !tabs || !sheet) return;
      const tabInset = dockPreferences.edge === 'bottom' && !dock.collapsed ? Math.max(0, window.innerHeight - tabs.top) : 78;
      document.documentElement.style.setProperty('--mobile-header-height', `${header.height}px`);
      document.documentElement.style.setProperty('--mobile-tab-height', `${tabInset}px`);
      document.documentElement.style.setProperty('--mobile-viewport-height', `${window.innerHeight}px`);
      const payload = {
        headerHeight: Math.ceil(header.height), tabHeight: Math.ceil(tabInset),
        dockBounds: { x: tabs.x, y: tabs.y, width: tabs.width, height: tabs.height },
        modalOpen: Boolean(document.querySelector('dialog[open]')),
        panelOpen: blockBrowser,
        theme: settings.theme,
      };
      const signature = JSON.stringify(payload);
      if (signature !== lastNativeLayout.current) {
        lastNativeLayout.current = signature;
        void NativeWebView.setLayout(payload).catch(() => {
          if (lastNativeLayout.current === signature) lastNativeLayout.current = '';
        });
      }
      if (performance.now() < movingUntil) frame = requestAnimationFrame(updateLayout);
    };
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateLayout);
    };
    const moving = () => { movingUntil = performance.now() + 480; measure(); };
    tabsRef.current?.addEventListener('transitionrun', moving);
    const observer = new ResizeObserver(measure);
    [headerRef.current, tabsRef.current, sheetRef.current].forEach(el => el && observer.observe(el));
    const mutations = new MutationObserver(measure);
    mutations.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open'] });
    window.addEventListener('resize', measure);
    window.addEventListener(DOCK_BOUNDS_CHANGED_EVENT, measure);
    window.visualViewport?.addEventListener('resize', measure);
    updateLayout();
    return () => {
      cancelAnimationFrame(frame); observer.disconnect(); mutations.disconnect();
      tabsRef.current?.removeEventListener('transitionrun', moving);
      window.removeEventListener('resize', measure);
      window.removeEventListener(DOCK_BOUNDS_CHANGED_EVENT, measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, [panelOpen, blockBrowser, dockPreferences.edge, dockPreferences.collapseAnchor, dockPreferences.collapseOffset.xRatio, dockPreferences.collapseOffset.yRatio, dock.collapsed, settings.theme]);

  const navigate = (url: string) => {
    const normalized = normalizeUrl(url);
    setUrlInput(normalized);
    setUrlEditing(false);
    void NativeWebView.loadUrl(normalized).catch(error => appStore.setStatus('error', error.message));
  };
  const browserAction = (operation: Promise<unknown>) => void operation.catch(error => appStore.setStatus('error', error.message));
  const closeBrowserTab = async (id: string) => {
    if (webAISessions.runningForTab(id)) return;
    await NativeWebView.closeTab(id);
    for (const session of webAISessions.getSnapshot().sessions) {
      if (session.source.tabId === id) webAISessions.disposeSession(session.id);
    }
  };

  useEffect(() => {
    const run = (event: string, resultChannel: string, detail: Record<string, unknown>, tabId = activeBrowserTab) =>
      NativeWebView.dispatchBridgeEvent({ event, resultChannel, detail, tabId });
    const onChapterAction = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      if (!['scan', 'start', 'pause', 'play', 'stop', 'set-options'].includes(detail.action)) return;
      void run('studypilot:chapter-learning-command', 'studypilot:chapter-learning-command-result', detail)
        .catch(error => appStore.setStatus('error', error.message));
    };
    const onExtract = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      void NativeWebView.getState(detail.targetTabId).then(state => {
        if (detail.expectedUrl && state.url !== detail.expectedUrl) throw new Error('原题页面已跳转，请重新抓题。');
        return run('studypilot:android-extract', 'studypilot:android-extract-result', {}, detail.targetTabId || activeBrowserTab);
      })
        .then(result => detail.onComplete?.(result))
        .catch(error => detail.onComplete?.({ success: false, error: error.message }));
    };
    const onApply = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      void (async () => {
        for (const item of detail.items || []) {
          if (detail.expectedUrl && (await NativeWebView.getState(detail.targetTabId)).url !== detail.expectedUrl) {
            throw new Error('原题页面已跳转，已停止填入。');
          }
          const result = await run('studypilot:android-apply', 'studypilot:android-apply-result', {
            payload: { questionHash: item.question.hash, answer: item.answer.answer,
              choiceLabels: item.answer.choiceLabels, matchedOptions: item.answer.matchedOptions, question: item.question }
          }, detail.targetTabId || activeBrowserTab);
          if (!result?.success) throw new Error(result?.error || '答案填入失败。');
        }
        detail.onComplete?.({ success: true, message: `已填入 ${detail.items?.length || 0} 道题。` });
      })().catch(error => detail.onComplete?.({ success: false, error: error.message }));
    };
    const onExamNext = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      void run('studypilot:android-exam-next', 'studypilot:android-exam-next-result', {})
        .then(result => detail.onComplete?.(result))
        .catch(error => detail.onComplete?.({ success: false, error: error.message }));
    };
    const onChapterAutoAnswer = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      void NativeWebView.executeScript(`window.dispatchEvent(new CustomEvent('studypilot:chapter-auto-answer-result',{detail:${JSON.stringify(detail)}}))`, detail.targetTabId || activeBrowserTab);
    };
    window.addEventListener('studypilot:chapter-learning-action', onChapterAction);
    window.addEventListener('studypilot:extract-question-request', onExtract);
    window.addEventListener('studypilot:apply-answers', onApply);
    window.addEventListener('studypilot:exam-next-question', onExamNext);
    window.addEventListener('studypilot:chapter-auto-answer-complete', onChapterAutoAnswer);
    return () => {
      window.removeEventListener('studypilot:chapter-learning-action', onChapterAction);
      window.removeEventListener('studypilot:extract-question-request', onExtract);
      window.removeEventListener('studypilot:apply-answers', onApply);
      window.removeEventListener('studypilot:exam-next-question', onExamNext);
      window.removeEventListener('studypilot:chapter-auto-answer-complete', onChapterAutoAnswer);
    };
  }, [activeBrowserTab]);

  useEffect(() => {
    let disposed = false;
    chapterPollingTabs.current.add(activeBrowserTab);
    const poll = async () => {
      for (const tabId of chapterPollingTabs.current) {
        try {
          const result = await NativeWebView.executeScript(`({url:location.href,events:window.__studyPilotChapterEvents||[]})`, tabId);
          const state = result?.result;
          if (!state || disposed) continue;
          const previous = chapterEventCursors.current.get(tabId);
          const cursor = previous && previous.url === state.url ? previous.id : 0;
          const events = (Array.isArray(state.events) ? state.events : []).filter((item: any) => Number(item.id) > cursor);
          if (events.length) chapterEventCursors.current.set(tabId, { url: state.url, id: Math.max(...events.map((item: any) => Number(item.id) || 0)) });
          else chapterEventCursors.current.set(tabId, { url: state.url, id: cursor });
          for (const item of events) {
          if (item.channel === 'studypilot:chapter-learning-result') {
            const value = item.payload || {};
            if (value.success === false) { appStore.setStatus('error', value.error || '章节学习操作失败。'); continue; }
            appStore.setChapterLearning({ ...value, url: value.url || state.url, title: value.title || '', videos: value.videos || [],
              audios: value.audios || [], chapters: value.chapters || [], activeChapterIndex: value.activeChapterIndex ?? -1,
              taskPoints: value.taskPoints || [], documentReaders: Number(value.documentReaders) || 0,
              allTasksCompleted: Boolean(value.allTasksCompleted), lastMessage: value.lastMessage || '章节学习状态已更新。',
              updatedAt: Number(value.updatedAt) || Date.now(), running: Boolean(value.running) });
          } else if (item.channel === 'studypilot:chapter-auto-answer') {
            window.dispatchEvent(new CustomEvent('studypilot:chapter-auto-answer', {
              detail: { ...item.payload, targetTabId: tabId }
            }));
          }
          }
        } catch { /* A tab may close while native navigation updates. */ }
        if (disposed) return;
      }
    };
    const timer = window.setInterval(() => { void poll(); }, 1000);
    void poll();
    return () => { disposed = true; window.clearInterval(timer); };
  }, [activeBrowserTab]);

  const statusColor = status === 'error' ? '#ef4444' : status === 'done' ? '#10b981' : status === 'executing' ? '#f59e0b' : '#6366f1';

  return (
    <div data-theme={settings.theme} className="mobile-shell" data-dock-edge={dockPreferences.edge}>

      {/* ── Top browser nav bar ── */}
      <header ref={headerRef} className={`mobile-header${urlEditing ? ' is-editing' : ''}`}>
        <div className="mobile-header__nav">
          <button aria-label="后退" className="mobile-nav-btn" onClick={() => NativeWebView.goBack()} disabled={!canGoBack}>
            <ArrowLeft size={16} />
          </button>
          <button aria-label="前进" className="mobile-nav-btn" onClick={() => NativeWebView.goForward()} disabled={!canGoForward}>
            <ArrowRight size={16} />
          </button>

          {urlEditing ? (
            <input
              ref={urlInputRef}
              className="mobile-url-input"
              value={urlInput}
              onChange={e => setUrlInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') navigate(urlInput); if (e.key === 'Escape') { setUrlEditing(false); setUrlInput(browserUrl); } }}
              onBlur={() => { setUrlEditing(false); setUrlInput(browserUrl); }}
              autoFocus
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
            />
          ) : (
            <div
              className="mobile-url-bar"
              onClick={() => { setUrlEditing(true); setUrlInput(browserUrl); setTimeout(() => urlInputRef.current?.select(), 50); }}
            >
              <Globe size={11} />
              <span>{browserTitle || browserUrl}</span>
            </div>
          )}

          <button aria-label="刷新" className="mobile-nav-btn" onClick={() => NativeWebView.reload()}>
            <RefreshCw size={15} />
          </button>
          <button className="mobile-nav-btn" aria-label="切换明暗主题" onClick={() => appStore.updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>
            {settings.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <span className="mobile-status-dot" style={{ background: statusColor }} />
        </div>
        <nav className="mobile-browser-tabs" aria-label="浏览器标签页">
          <div className="mobile-browser-tabs__list" role="tablist">
            {browserTabs.map(tab => {
              const running = sessions.sessions.some(session => session.controller.getSnapshot().busy &&
                (session.source.tabId === tab.tabId || session.controller.getSnapshot().aiTab?.id === tab.tabId));
              return <div key={tab.tabId} className={`mobile-browser-tab${tab.tabId === activeBrowserTab ? ' is-active' : ''}`}>
                <button role="tab" aria-selected={tab.tabId === activeBrowserTab}
                  onClick={() => browserAction(NativeWebView.focusTab(tab.tabId))}>
                  <Globe size={12} /><span>{tab.title || tab.url || '新标签页'}</span>
                </button>
                <button className="mobile-browser-tab__close" aria-label={`关闭标签页 ${tab.title || tab.url}`}
                  title={running ? '答题任务正在使用此标签页' : '关闭标签页'} disabled={browserTabs.length < 2 || running}
                  onClick={() => browserAction(closeBrowserTab(tab.tabId))}><X size={13} /></button>
              </div>;
            })}
          </div>
          <button className="mobile-nav-btn" aria-label="新建浏览器标签页" onClick={() => browserAction(NativeWebView.createTab(HOME_URL))}><Plus size={18} /></button>
        </nav>
      </header>

      <button type="button" className={`mobile-dismiss${blockBrowser ? ' is-active' : ''}`}
        aria-label="收起工具面板" aria-hidden={!blockBrowser} tabIndex={blockBrowser ? 0 : -1}
        onPointerDown={event => { outsideGesture.current = { x: event.clientX, y: event.clientY, moved: false }; }}
        onPointerMove={event => {
          const gesture = outsideGesture.current;
          if (gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) gesture.moved = true;
        }}
        onPointerCancel={() => { outsideGesture.current = null; }}
        onContextMenu={event => event.preventDefault()}
        onClick={event => {
          if ((event.detail === 0 || outsideGesture.current?.moved === false) && !document.querySelector('dialog[open]')) dismissPanel();
          outsideGesture.current = null;
        }} />

      <MobileToolDock compact collapsed={dock.collapsed} onExpand={dock.expand} navRef={tabsRef} activeTab={activeTab} panelOpen={panelOpen} theme={settings.theme}
        onSelect={(tab, gesture) => {
          dock.expand();
          if (gesture === 'drag') { toolMotion.cancel(); setActiveTab(tab); setPanelOpen(true); }
          else if (tab === activeTab && panelOpen) {
            if (toolMotion.closing) toolMotion.cancel();
            else dismissPanel();
          }
          else if (panelOpen) void toolMotion.run('switch', () => setActiveTab(tab));
          else { toolMotion.cancel(); setActiveTab(tab); setPanelOpen(true); }
        }} />

      <canvas ref={dissolveCanvas} className="mobile-dissolve" aria-hidden="true" />

      <aside id="mobile-tool-panel" ref={sheetRef} className={`mobile-sheet${panelOpen ? ' is-open' : ''}`} aria-hidden={!panelOpen}
        onTransitionEnd={event => {
          if (event.target === event.currentTarget && event.propertyName === 'transform' && !panelOpen) setPanelPresent(false);
        }}>
        {backdrop && <img className="mobile-sheet__backdrop" src={backdrop} alt="" aria-hidden="true" />}
        <div className="mobile-sheet__tint" />
        <div className="mobile-sheet__handle" aria-hidden="true" />
        {['tokens','history','bugs','tutorial'].includes(activeTab) && <div className="mobile-tool-heading">
          <strong>{({ tokens: 'Token 用量', history: '运行记录', bugs: '错误报告', tutorial: '使用教程' } as Record<string,string>)[activeTab]}</strong>
          <button type="button" onClick={() => { toolMotion.cancel(); setActiveTab('settings'); }}><ArrowLeft size={16} />返回设置</button>
        </div>}
        <main className="mobile-main">
          <AnnouncementBanner />
          <div hidden={activeTab !== 'automation'}>{toolPages.automation}</div>
          <div hidden={activeTab !== 'snapshot'}>{toolPages.snapshot}</div>
          <div hidden={activeTab !== 'tokens'}>{toolPages.tokens}</div>
          <div hidden={activeTab !== 'history'}>{toolPages.history}</div>
          <div hidden={activeTab !== 'bugs'}>{toolPages.bugs}</div>
          <div hidden={activeTab !== 'tutorial'}>{toolPages.tutorial}</div>
          <div hidden={activeTab !== 'chapter'}>{toolPages.chapter}</div>
          <div hidden={activeTab !== 'settings'}>{toolPages.settings}</div>

          <div className="mobile-logs-toggle" onClick={() => setLogsExpanded(v => !v)}>
            <span>{logsExpanded ? '收起日志' : '展开日志'}</span>
            {logsExpanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </div>
          {logsExpanded && (
            <div className="mobile-logs">
              {logs.slice(-40).map(log => (
                <div key={log.id} className="mobile-logs__row">
                  <span className="mobile-logs__ts">[{log.timestamp}]</span>
                  <span className={`mobile-logs__lvl mobile-logs__lvl--${log.level}`}>{log.level}</span>
                  <span className="mobile-logs__msg">{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </main>
      </aside>
    </div>
  );
}
