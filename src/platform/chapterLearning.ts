import type { ChapterLearningCommand } from '../../electron/preload-webview/types';
import { appStore, type ChapterLearningState, type ChapterLinkInfo, type ChapterVideoInfo, type TaskPointInfo } from '../store/appStore';

type ChapterReply = Record<string, unknown>;
type ChapterRequest = (command: ChapterLearningCommand, cancelled: () => boolean) => Promise<ChapterReply>;
let sequence = 0;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function link(value: unknown): value is ChapterLinkInfo {
  return record(value) && typeof value.title === 'string' && typeof value.url === 'string' && typeof value.active === 'boolean';
}

function media(value: unknown): value is ChapterVideoInfo {
  return record(value) && Number.isSafeInteger(value.index) && Number.isFinite(value.duration) && Number.isFinite(value.currentTime)
    && Number.isFinite(value.playbackRate) && typeof value.paused === 'boolean' && typeof value.ended === 'boolean' && typeof value.muted === 'boolean';
}

function task(value: unknown): value is TaskPointInfo {
  return record(value) && typeof value.title === 'string' && typeof value.completed === 'boolean' && typeof value.type === 'string'
    && ['video', 'audio', 'document', 'work', 'exam', 'unknown'].includes(value.type);
}

export function chapterState(reply: ChapterReply, url: string): ChapterLearningState {
  if (reply?.success !== true) throw new Error(typeof reply?.error === 'string' ? reply.error : '章节学习操作失败。');
  const data = reply.data;
  if (!record(data) || data.url !== url || typeof data.title !== 'string' || typeof data.running !== 'boolean' ||
      typeof data.lastMessage !== 'string' || !Array.isArray(data.videos) || !Array.isArray(data.audios) ||
      !Array.isArray(data.chapters) || !Array.isArray(data.taskPoints)) throw new Error('章节状态无效或页面已切换。');
  const chapters = data.chapters.slice(0, 120).filter(link);
  const taskPoints = data.taskPoints.slice(0, 200).filter(task);
  return {
    url, title: data.title, running: data.running, lastMessage: data.lastMessage, chapters, taskPoints,
    videos: data.videos.slice(0, 100).filter(media), audios: data.audios.slice(0, 100).filter(media),
    activeChapterIndex: Number.isInteger(data.activeChapterIndex) ? Number(data.activeChapterIndex) : -1,
    nextChapter: link(data.nextChapter) ? data.nextChapter : undefined,
    documentReaders: Number.isSafeInteger(data.documentReaders) ? Number(data.documentReaders) : 0,
    allTasksCompleted: data.allTasksCompleted === true && taskPoints.length > 0 && taskPoints.every(point => point.completed),
    updatedAt: Number.isFinite(data.updatedAt) ? Number(data.updatedAt) : Date.now()
  };
}

export function connectChapterPanel(url: string, documentId: string | undefined, send: ChapterRequest) {
  let disposed = false;
  let revision = 0;
  let running = false;
  let pending: ChapterLearningCommand['action'] | undefined;
  let queued: ChapterLearningCommand | undefined;
  let timer: number | undefined;
  const request = (command: ChapterLearningCommand, cancelled: () => boolean) => {
    sequence = Math.max(sequence + 1, Date.now() * 1000);
    return send({ action: command.action, options: command.options, sequence, documentId, expectedUrl: url, expiresAt: Date.now() + 5000 }, cancelled);
  };
  const stop = () => { void request({ action: 'stop' }, () => false).catch(() => undefined); };

  const run = async (command: ChapterLearningCommand) => {
    if (disposed || !command || !['scan', 'start', 'play', 'pause', 'stop', 'set-options'].includes(command.action)) return;
    if (!documentId || !/^https?:\/\//i.test(url)) {
      appStore.setStatus('error', '请先打开课程并等待章节页面加载完成。');
      return;
    }
    const interrupt = command.action === 'stop' || command.action === 'pause';
    if (pending && !interrupt) {
      if (command.action === 'set-options' && queued) queued.options = command.options;
      else if (command.action !== 'scan' && (command.action === 'set-options' || pending !== command.action || queued?.action === 'set-options')) {
        queued = { ...command };
      }
      return;
    }
    if (interrupt) queued = undefined;
    window.clearTimeout(timer);
    const operation = ++revision;
    const cancelled = () => disposed || operation !== revision;
    pending = command.action;
    try {
      const reply = await request(command, cancelled);
      if (cancelled()) return;
      const state = chapterState(reply, url);
      running = state.running;
      appStore.setChapterLearning(state);
    } catch (error) {
      if (cancelled()) return;
      if (running || pending === 'start' || pending === 'play') stop();
      running = false;
      queued = undefined;
      appStore.setChapterLearning(null);
      appStore.setStatus('error', error instanceof Error ? error.message : '章节学习操作失败。');
    } finally {
      if (!cancelled()) {
        pending = undefined;
        const next = queued;
        queued = undefined;
        if (next) void run(next);
        else if (running) timer = window.setTimeout(() => { void run({ action: 'scan' }); }, 2000);
      }
    }
  };
  const listener = (event: Event) => { void run((event as CustomEvent).detail); };
  window.addEventListener('studypilot:chapter-learning-action', listener);
  return () => {
    disposed = true;
    window.removeEventListener('studypilot:chapter-learning-action', listener);
    window.clearTimeout(timer);
    if (running || pending === 'start' || pending === 'play') stop();
    appStore.setChapterLearning(null);
  };
}
