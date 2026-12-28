import type { ChapterLearningCommand, ChapterLearningOptions, TaskPoint } from './types';
import { cleanText, isVisible, uniqueBy } from './dom-utils';

interface ChapterFrameContext {
  window: Window;
  document: Document;
  label: string;
  url: string;
  depth: number;
}

interface ChapterVideoEntry {
  video: HTMLVideoElement;
  frame: ChapterFrameContext;
  index: number;
}

interface ChapterAudioEntry {
  audio: HTMLAudioElement;
  frame: ChapterFrameContext;
  index: number;
}

type ChapterMediaElement = HTMLVideoElement | HTMLAudioElement;
type ChapterMediaEntry = ChapterVideoEntry | ChapterAudioEntry;

interface ChapterCandidate {
  title: string;
  url: string;
  active: boolean;
  completed?: boolean;
  element?: HTMLElement;
}

type ChapterPlatform = 'chaoxing' | 'zhihuishu' | 'icve' | 'icourse163' | 'yuketang' | 'generic';

const ACTIVE_CHAPTER_SELECTOR = '.current_play,.activeNode,.active,.current,.cur,.selected,.is-active,.is-current,.active-file';
const COMPLETED_CHAPTER_SELECTOR = '.time_icofinish,.isFinish,.finish-icon,.icon-yuanquangou,.jobFinish,.finished,.complete,.completed,label.success';
const TASK_SELECTOR = [
  '.jobItem', '.job', '[id^="job"]', '.jobTodo', '.jobFinish', '.clearfix.video', '.resources-item', '.child-main',
  '.leaf-item', '.chapter-content-second', '.source-icon', '.s_point[itemtype]', '.s_pointerct', '.docBox',
  '.j-unitslist li', '.u-questionItem', '.chapter-list li', '[class*="leaf"]', '[itemtype]'
].join(',');
const READER_SELECTOR = '.reader,.document-reader,#reader,.ppt-reader,.pdf-reader,.ux-pdf-reader,.ux-h5pdfreader_container';
const CHAPTER_ITEM_SELECTOR = '.resource-box .resources-item,.resources-item,.clearfix.video,.child-main,.chapter-content-second,.source-icon,.el-tree-node,.leaf-item,.catalog_item,.chapterItem,.chapter,.knowledge';

function safeFrameContexts(rootWindow: Window = window, depth = 0, label = '当前页面'): ChapterFrameContext[] {
  const contexts: ChapterFrameContext[] = [];
  try {
    contexts.push({
      window: rootWindow,
      document: rootWindow.document,
      label,
      url: rootWindow.location.href,
      depth
    });
  } catch {
    return contexts;
  }

  if (depth >= 4) return contexts;
  let frames: HTMLIFrameElement[] = [];
  try {
    frames = Array.from(rootWindow.document.querySelectorAll('iframe, frame')) as HTMLIFrameElement[];
  } catch {
    return contexts;
  }

  frames.forEach((frame, index) => {
    try {
      const childWindow = frame.contentWindow;
      const childDocument = frame.contentDocument || childWindow?.document;
      if (!childWindow || !childDocument || childWindow.location.origin !== window.location.origin || !isVisible(frame)) return;
      const frameTitle = cleanText(frame.getAttribute('title') || frame.getAttribute('name') || frame.id || `iframe ${index + 1}`);
      contexts.push(...safeFrameContexts(childWindow, depth + 1, frameTitle || `iframe ${index + 1}`));
    } catch {
      return;
    }
  });

  return contexts;
}

function collectChapterVideos() {
  const entries: ChapterVideoEntry[] = [];
  const seen = new WeakSet<HTMLVideoElement>();
  for (const frame of safeFrameContexts()) {
    let videos: HTMLVideoElement[] = [];
    try {
      videos = Array.from(frame.document.querySelectorAll('video')) as HTMLVideoElement[];
    } catch {
      continue;
    }
    for (const video of videos) {
      if (seen.has(video)) continue;
      if (!isVisible(video) && video.readyState <= 0 && !video.currentSrc && !video.src) continue;
      seen.add(video);
      entries.push({ video, frame, index: entries.length });
    }
  }
  return entries;
}

function collectChapterAudios() {
  const entries: ChapterAudioEntry[] = [];
  const seen = new WeakSet<HTMLAudioElement>();
  for (const frame of safeFrameContexts()) {
    let audios: HTMLAudioElement[] = [];
    try {
      audios = Array.from(frame.document.querySelectorAll('audio')) as HTMLAudioElement[];
    } catch {
      continue;
    }
    for (const audio of audios) {
      if (seen.has(audio)) continue;
      if (!isVisible(audio) && audio.readyState <= 0 && !audio.currentSrc && !audio.src) continue;
      seen.add(audio);
      entries.push({ audio, frame, index: entries.length });
    }
  }
  return entries;
}

function mediaDuration(media: ChapterMediaElement) {
  return Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
}

function mediaCurrentTime(media: ChapterMediaElement) {
  return Number.isFinite(media.currentTime) && media.currentTime > 0 ? media.currentTime : 0;
}

function isMediaEnded(media: ChapterMediaElement) {
  return media.ended;
}

function mediaArea(media: ChapterMediaElement) {
  const rect = media.getBoundingClientRect();
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

function mediaScore(entry: ChapterMediaEntry) {
  const media = 'video' in entry ? entry.video : entry.audio;
  const duration = mediaDuration(media);
  const area = mediaArea(media);
  let score = 0;
  if (!isMediaEnded(media)) score += 3000;
  if (!media.paused) score += 2500;
  if (mediaCurrentTime(media) > 0) score += 800;
  if (duration > 0) score += 600;
  if (media.readyState >= 2) score += 400;
  if (media.currentSrc || media.src) score += 300;
  score += Math.min(area / 100, 1000);
  score -= entry.frame.depth * 80;
  return score;
}

function isUsablePrimaryMedia(media: ChapterMediaElement) {
  let element: Element = media;
  let { left, top, right, bottom } = media.getBoundingClientRect();
  let opacity = 1;
  while (element.isConnected) {
    const view = element.ownerDocument.defaultView;
    if (!view || view.document.hidden || view.document !== element.ownerDocument) return false;
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(view.innerWidth, right);
    bottom = Math.min(view.innerHeight, bottom);
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      opacity *= Number(style.opacity);
      if (opacity <= 0.01 || style.display === 'none' || style.visibility !== 'visible' || style.contentVisibility === 'hidden') return false;
      if (node === element || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
      const bounds = node.getBoundingClientRect();
      if (style.overflowX !== 'visible') {
        left = Math.max(left, bounds.left);
        right = Math.min(right, bounds.right);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top, bounds.top);
        bottom = Math.min(bottom, bounds.bottom);
      }
    }
    if (left >= right || top >= bottom) return false;
    if (view === window) return true;
    const frame = view.frameElement as HTMLIFrameElement | null;
    if (!frame || frame.contentDocument !== view.document || !frame.offsetWidth || !frame.offsetHeight) return false;
    const rect = frame.getBoundingClientRect();
    const scaleX = rect.width / frame.offsetWidth;
    const scaleY = rect.height / frame.offsetHeight;
    left = rect.left + (frame.clientLeft + left) * scaleX;
    right = rect.left + (frame.clientLeft + right) * scaleX;
    top = rect.top + (frame.clientTop + top) * scaleY;
    bottom = rect.top + (frame.clientTop + bottom) * scaleY;
    element = frame;
  }
  return false;
}

function sortMediaEntries<T extends ChapterMediaEntry>(entries: T[]) {
  return entries.slice().sort((left, right) => mediaScore(right) - mediaScore(left));
}

function chapterLinkText(anchor: HTMLAnchorElement) {
  return cleanText(
    anchor.innerText ||
    anchor.textContent ||
    anchor.getAttribute('title') ||
    anchor.href
  ).slice(0, 120);
}

function elementLinkText(element: HTMLElement) {
  return cleanText(
    element.innerText ||
    element.textContent ||
    element.getAttribute('title') ||
    element.getAttribute('aria-label') ||
    ''
  ).slice(0, 120);
}

function isBlockedInternalTabUrl(value: string) {
  try {
    const url = new URL(value);
    return url.origin !== window.location.origin || !!url.username || !!url.password ||
      /(?:submit|save|\/work\/|\/exam|\/job\/|\/log\/|\/study-knowledge\/|\/ananas\/|(?:^|[?&])(?:url|redirect|returnurl|next)=)/i.test(decodeURIComponent(url.pathname + url.search));
  } catch { return true; }
}

function normalizeChapterCandidateUrl(rawValue: string, baseUrl = window.location.href) {
  const raw = String(rawValue || '').trim();
  if (!raw || /^javascript:/i.test(raw)) return '';
  try {
    const url = new URL(raw, baseUrl).toString();
    if (!/^https?:\/\//i.test(url) || isBlockedInternalTabUrl(url)) return '';
    return url;
  } catch {
    return '';
  }
}

function comparableChapterUrl(rawValue: string) {
  try {
    const url = new URL(rawValue, window.location.href);
    ['t', '_', 'timestamp', 'rand'].forEach((name) => url.searchParams.delete(name));
    return `${url.origin}${url.pathname}?${url.searchParams.toString()}`.replace(/\?$/, '').split('#')[0];
  } catch {
    return String(rawValue || '').split('#')[0];
  }
}

function chapterIdentity(rawValue: string) {
  try {
    const url = new URL(rawValue, window.location.href);
    const id = url.searchParams.get('chapterId') ||
      url.searchParams.get('chapterid') ||
      url.searchParams.get('knowledgeId') ||
      url.searchParams.get('knowledgeid') ||
      url.searchParams.get('leafId') ||
      url.searchParams.get('leafid') ||
      url.searchParams.get('unitId') ||
      url.searchParams.get('unitid') ||
      url.searchParams.get('coursewareId') ||
      url.searchParams.get('coursewareid') ||
      url.searchParams.get('cellId') ||
      url.searchParams.get('cellid');
    return id ? `chapter:${id}` : comparableChapterUrl(url.toString());
  } catch {
    return comparableChapterUrl(rawValue);
  }
}

function urlFromInlineHandler(value: string) {
  const inline = String(value || '');
  const direct = inline.match(/https?:\/\/[^\s"'<>\\)]+/i)?.[0] ||
    inline.match(/['"]((?:\/|\.\.?\/)?(?:mycourse|mooc1|mooc2|mooc2-ans|study-knowledge)\/[^'"]+)['"]/i)?.[1];
  if (direct) return normalizeChapterCandidateUrl(direct);

  const chapterId = inline.match(/(?:chapterId|chapterid|knowledgeId|knowledgeid)\s*[:=,]\s*['"]?(\d+)/i)?.[1];
  if (!chapterId) return '';
  try {
    const current = new URL(window.location.href);
    current.searchParams.set('chapterId', chapterId);
    current.searchParams.set('t', String(Date.now()));
    return current.toString();
  } catch {
    return '';
  }
}

function chapterUrlFromElement(element: HTMLElement) {
  if (element instanceof HTMLAnchorElement) {
    return normalizeChapterCandidateUrl(element.href || element.getAttribute('href') || '');
  }

  const attrs = [
    'href',
    'data-url',
    'data-href',
    'url',
    'link',
    'data-link',
    'data-chapter-url'
  ];
  for (const name of attrs) {
    const url = normalizeChapterCandidateUrl(element.getAttribute(name) || '');
    if (url) return url;
  }

  const inlineUrl = urlFromInlineHandler(element.getAttribute('onclick') || String((element as any).onclick || ''));
  if (inlineUrl) return inlineUrl;

  const chapterId = element.getAttribute('chapterId') ||
    element.getAttribute('chapterid') ||
    element.getAttribute('data-chapterid') ||
    element.getAttribute('data-chapter-id') ||
    element.getAttribute('knowledgeId') ||
    element.getAttribute('knowledgeid') ||
    element.getAttribute('data-knowledgeid');
  if (chapterId) {
    try {
      const current = new URL(window.location.href);
      current.searchParams.set('chapterId', chapterId);
      current.searchParams.set('t', String(Date.now()));
      return current.toString();
    } catch {
      return '';
    }
  }

  return '';
}

function isElementActiveChapter(element: HTMLElement) {
  const classText = String(element.className || '');
  if (/(^|\s)(current_play|activeNode|active|current|cur|selected|is-active|is-current|active-file)(\s|$)/i.test(classText)) return true;
  return Boolean(element.closest(ACTIVE_CHAPTER_SELECTOR));
}

function isElementCompletedChapter(element: HTMLElement) {
  if (element.matches('.unfinished,.incomplete,.uncompleted,.not-finished,.pending,.jobTodo,.locked,[aria-disabled="true"]')) return false;
  let complete = element.matches(`${COMPLETED_CHAPTER_SELECTOR},.finish,.done,.已完成`);
  for (const attribute of ['data-completed', 'data-finished', 'data-status']) {
    const status = element.getAttribute(attribute);
    if (status === null) continue;
    if (!/^(?:true|complete|completed|finished|done|已完成)$/i.test(status.trim())) return false;
    complete = true;
  }
  const progress = [element.getAttribute('data-progress')];
  for (const field of Array.from(element.children)) {
    if (field.matches(TASK_SELECTOR)) continue;
    if (field.matches('.unfinished,.incomplete,.pending,.jobTodo')) return false;
    if (field.matches('.progress-num,.progress') && !field.childElementCount) progress.push(field.textContent);
  }
  for (const value of progress) {
    if (value === null) continue;
    const text = value.trim();
    if (!/^100\s*%$/.test(text) && !/^([1-9]\d*)\s*\/\s*\1$/.test(text)) return false;
    complete = true;
  }
  return complete;
}

function titleFromChapterElement(element: HTMLElement) {
  const titleNode = element.querySelector('.file-name,.catalogue_title,.chapter-title,.title,.name,.text,.resource-name,.resource-title') as HTMLElement | null;
  return cleanText(
    titleNode?.innerText ||
    titleNode?.textContent ||
    element.getAttribute('title') ||
    element.getAttribute('aria-label') ||
    element.innerText ||
    element.textContent ||
    ''
  ).slice(0, 120);
}

function generatedChapterNodeUrl(frame: ChapterFrameContext, element: HTMLElement, index: number) {
  const seed = cleanText(`${titleFromChapterElement(element)} ${element.className || ''}`).slice(0, 80);
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  return `${(frame.url || window.location.href).split('#')[0]}#studypilot-chapter-${frame.depth}-${index}-${Math.abs(hash)}`;
}

function detectChapterPlatform(): ChapterPlatform {
  const host = location.hostname.toLowerCase();
  const href = location.href.toLowerCase();
  if (host.includes('zhihuishu.com')) return 'zhihuishu';
  if (host.includes('icve.com.cn') || host.includes('zjy2.icve.com.cn') || host.includes('zyk.icve.com.cn')) return 'icve';
  if (host.includes('icourse163.org') || host.includes('icourse163.com') || href.includes('icourse163')) return 'icourse163';
  if (host.includes('yuketang.cn')) return 'yuketang';
  if (host.includes('chaoxing.com') || host.includes('xuexi365.com') || host.includes('mooc1') || host.includes('mooc2')) return 'chaoxing';
  return 'generic';
}

function collectElementsAsChapterItems(selector: string, marker: RegExp, fallbackPrefix: string): ChapterCandidate[] {
  const items: ChapterCandidate[] = [];
  const seen = new WeakSet<HTMLElement>();
  for (const frame of safeFrameContexts()) {
    let elements: HTMLElement[] = [];
    try {
      elements = Array.from(frame.document.querySelectorAll(selector)) as HTMLElement[];
    } catch {
      continue;
    }

    for (const element of elements) {
      if (seen.has(element) || !isVisible(element)) continue;
      seen.add(element);
      const text = titleFromChapterElement(element) || elementLinkText(element);
      const haystack = `${text} ${element.className || ''} ${element.id || ''} ${element.getAttribute('href') || ''} ${element.getAttribute('onclick') || ''}`;
      if (!marker.test(haystack)) continue;
      const childLink = element.querySelector('a[href],[onclick],[data-url],[data-href]') as HTMLElement | null;
      const directUrl = chapterUrlFromElement(element) || (childLink ? chapterUrlFromElement(childLink) : '');
      const url = directUrl || generatedChapterNodeUrl(frame, element, items.length);
      items.push({
        title: text || `${fallbackPrefix} ${items.length + 1}`,
        url,
        active: isElementActiveChapter(element),
        completed: isElementCompletedChapter(element),
        element
      });
    }
  }
  return uniqueBy(items, (item) => item.url).slice(0, 120);
}

function collectIcveChapterItems() {
  return collectElementsAsChapterItems(
    [
      '.h_cells a',
      '.s_point[itemtype]',
      '.s_point',
      '.s_pointerct',
      '.tabsel',
      '.tabsel.seled',
      '.cells a',
      '.directory a',
      '.courseware-item',
      '.courseware-list li',
      '.res-item',
      '[itemtype]',
      '[data-cell-id]',
      '[data-courseware-id]'
    ].join(','),
    /(s_point|s_pointerct|h_cells|courseware|directory|cell|itemtype|video|audio|doc|ppt|pdf|resource|learn|study|chapter|finish|complete)/i,
    'ICVE'
  );
}

function collectIcourse163ChapterItems() {
  return collectElementsAsChapterItems(
    [
      '.j-unitslist li',
      '.j-lesson',
      '.j-unit',
      '.unit-name',
      '.j-up',
      '.u-learnLesson',
      '.f-cb',
      '[data-unitid]',
      '[data-lessonid]'
    ].join(','),
    /(j-unitslist|lesson|unit|u-icon-video|u-icon-doc|u-icon-discuss|u-icon-test|current|learn|video|doc|quiz|test|finish|complete)/i,
    'iCourse'
  );
}

function collectYuketangChapterItems() {
  return collectElementsAsChapterItems(
    [
      '.chapter-list li',
      '.chapter-list [class*="leaf"]',
      '.study-content__container [class*="leaf"]',
      '.study-unit',
      '.leaf-detail',
      '.leaf-item',
      '[class*="chapter"]',
      '[class*="leaf"]',
      '[data-leaf-id]'
    ].join(','),
    /(chapter|leaf|study|video|homework|exam|quiz|forum|finish|complete|schedule|current|active)/i,
    'Yuketang'
  );
}

function collectZhihuishuChapterItems() {
  return collectElementsAsChapterItems(
    [
      '.clearfix.video',
      '.resources-item',
      '.resource-box',
      '.current_play',
      '.videoLi',
      '.catalogue_item',
      '.learning_catalogue_item',
      '.file-item',
      '.tree-node',
      '.source-icon',
      '.child-main'
    ].join(','),
    /(current_play|resources-item|video|resource|catalogue|file|tree|source|finish|complete|chapter|lesson)/i,
    'Zhihuishu'
  );
}

function collectPlatformChapterItems(platform = detectChapterPlatform()) {
  if (platform === 'icve') return collectIcveChapterItems();
  if (platform === 'icourse163') return collectIcourse163ChapterItems();
  if (platform === 'yuketang') return collectYuketangChapterItems();
  if (platform === 'zhihuishu') return collectZhihuishuChapterItems();
  return [];
}

function collectChaoxingChapterItems(): ChapterCandidate[] {
  const items: ChapterCandidate[] = [];
  const seen = new WeakSet<HTMLElement>();

  for (const frame of safeFrameContexts()) {
    let elements: HTMLElement[] = [];
    try {
      elements = Array.from(frame.document.querySelectorAll(CHAPTER_ITEM_SELECTOR)) as HTMLElement[];
    } catch {
      continue;
    }

    for (const element of elements) {
      if (seen.has(element) || !isVisible(element)) continue;
      seen.add(element);
      const marker = `${element.className || ''} ${element.id || ''} ${element.textContent || ''}`;
      if (!/(current_play|activeNode|resources-item|clearfix|chapter|knowledge|catalog|video|resource|source|child|leaf|task|course|progress|finish)/i.test(marker)) continue;

      const childLink = element.querySelector('a[href],[onclick],[data-url],[data-href]') as HTMLElement | null;
      const directUrl = chapterUrlFromElement(element) || (childLink ? chapterUrlFromElement(childLink) : '');
      const url = directUrl || generatedChapterNodeUrl(frame, element, items.length);
      const item = {
        title: titleFromChapterElement(element) || `Chapter ${items.length + 1}`,
        url,
        active: isElementActiveChapter(element),
        completed: isElementCompletedChapter(element),
        element
      };
      items.push(item);
    }
  }

  return uniqueBy(items, (item) => item.url).slice(0, 120);
}

function isLikelyChapterAnchor(anchor: HTMLAnchorElement) {
  const text = chapterLinkText(anchor);
  const haystack = `${text} ${anchor.href} ${anchor.className || ''} ${anchor.getAttribute('onclick') || ''}`;
  if (!anchor.href || isBlockedInternalTabUrl(anchor.href)) return false;
  if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js)(?:[?#]|$)/i.test(anchor.href)) return false;
  return /(章节|任务点|视频|学习|第\s*\d+|chapter|knowledge|course|clazz|mooc|ans|jobid|courseid|clazzid)/i.test(haystack);
}

function collectChapterLinks() {
  const chaoxingItems = collectChaoxingChapterItems();
  const platformItems = collectPlatformChapterItems();
  const candidates = safeFrameContexts()
    .flatMap((frame) => {
      try {
        return Array.from(frame.document.querySelectorAll([
          'a[href]',
          '[onclick]',
          '[chapterId]',
          '[chapterid]',
          '[knowledgeId]',
          '[knowledgeid]',
          '[data-chapterid]',
          '[data-chapter-id]',
          '[data-knowledgeid]',
          '[data-url]',
          '[data-href]',
          '[data-leaf-id]',
          '[data-unitid]',
          '[data-lessonid]',
          '[data-cell-id]',
          '[data-courseware-id]',
          '.chapter',
          '.chapterItem',
          '.catalog_item',
          '.knowledge',
          '.j-unitslist li',
          '.chapter-list li',
          '.s_point',
          '.s_pointerct',
          '.h_cells a'
        ].join(','))) as HTMLElement[];
      } catch {
        return [];
      }
    });
  const currentUrl = comparableChapterUrl(window.location.href);
  const currentIdentity = chapterIdentity(window.location.href);
  const linksFromAnchors = uniqueBy<ChapterCandidate>(
    candidates
      .filter((element) => isVisible(element) && (element instanceof HTMLAnchorElement ? isLikelyChapterAnchor(element) : true))
      .map((element) => {
        const url = chapterUrlFromElement(element);
        if (!url) return null;
        const text = element instanceof HTMLAnchorElement ? chapterLinkText(element) : elementLinkText(element);
        const haystack = `${text} ${url} ${element.className || ''} ${element.getAttribute('onclick') || ''}`;
        if (!/(章节|任务点|视频|学习|第\s*\d+|chapter|knowledge|course|clazz|mooc|ans|jobid|courseid|clazzid|chapterId|knowledgeId)/i.test(haystack)) return null;
        const active = comparableChapterUrl(url) === currentUrl ||
          chapterIdentity(url) === currentIdentity ||
          /(^|\s)(active|current|on|cur|selected)(\s|$)/i.test(String(element.className || '')) ||
          Boolean(element.closest('.active,.current,.on,.cur,.selected'));
        return {
          title: text || url,
          url,
          active,
          element
        };
      })
    .filter((item) => item !== null),
    (item) => item.url
  ).slice(0, 80);

  const links = uniqueBy<ChapterCandidate>([
    ...chaoxingItems,
    ...platformItems,
    ...linksFromAnchors
  ], (item) => item.url).slice(0, 120);

  let activeChapterIndex = links.findIndex((item) => item.active);
  if (activeChapterIndex < 0) {
    activeChapterIndex = links.findIndex((item) => !item.url.includes('#studypilot-chapter-') && (comparableChapterUrl(item.url) === currentUrl || chapterIdentity(item.url) === currentIdentity));
  }
  const nextChapter = activeChapterIndex >= 0 ? links[activeChapterIndex + 1] : undefined;
  return {
    target: nextChapter,
    links: links.map((item) => ({ title: item.title, url: item.url, active: item.active })),
    activeChapterIndex,
    nextChapter: nextChapter ? { title: nextChapter.title, url: nextChapter.url, active: nextChapter.active } : undefined
  };
}

function collectTaskPoints(): TaskPoint[] {
  const taskPoints: TaskPoint[] = [];

  for (const frame of safeFrameContexts()) {
    try {
      const doc = frame.document;

      const jobElements = Array.from(doc.querySelectorAll<HTMLElement>(TASK_SELECTOR));
      for (const element of jobElements) {
        const classText = element.className || '';
        const completed = isElementCompletedChapter(element);
        const title = cleanText(element.getAttribute('title') || element.textContent || '任务点');

        let type: TaskPoint['type'] = 'unknown';
        if (/video|视频|mp4/i.test(title + classText)) type = 'video';
        else if (/document|文档|doc|ppt|pdf/i.test(title + classText)) type = 'document';
        else if (/audio|音频|mp3/i.test(title + classText)) type = 'audio';
        else if (/work|作业|homework/i.test(title + classText)) type = 'work';
        else if (/exam|考试|test/i.test(title + classText)) type = 'exam';

        taskPoints.push({ type, title, completed, element });
      }

      const iframes = Array.from(doc.querySelectorAll('iframe')) as HTMLIFrameElement[];
      for (const iframe of iframes) {
        try {
          const iframeDoc = iframe.contentDocument;
          if (!iframeDoc || !isVisible(iframe) || iframe.contentWindow?.location.origin !== window.location.origin) continue;

          for (const reader of Array.from(iframeDoc.querySelectorAll<HTMLElement>(READER_SELECTOR))) {
            const title = cleanText(iframe.getAttribute('title') || '文档阅读');
            const completed = isElementCompletedChapter(reader);
            taskPoints.push({ type: 'document', title, completed, iframe });
          }

          for (const video of Array.from(iframeDoc.querySelectorAll('video'))) {
            const completed = video.ended;
            const title = cleanText(iframe.getAttribute('title') || '视频播放');
            taskPoints.push({ type: 'video', title, completed, iframe });
          }
        } catch {
          // Cross-origin iframe
        }
      }
    } catch {
      // Frame access error
    }
  }

  return taskPoints;
}

type Playback = {
  url: string;
  media: ChapterMediaElement;
  options: Required<ChapterLearningOptions>;
  controller: AbortController;
  started: boolean;
  starting: boolean;
};

let playback: Playback | undefined;
let lastMessage = '';
let lastSequence = 0;

function playbackOptions(input?: ChapterLearningOptions): Required<ChapterLearningOptions> {
  const rate = input?.playbackRate;
  return {
    autoNext: input?.autoNext === true,
    autoPlay: input?.autoPlay !== false,
    muted: input?.muted === true,
    playbackRate: typeof rate === 'number' && Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1
  };
}

function manualStep() {
  for (const frame of safeFrameContexts()) {
    const visible = (selector: string) => Array.from(frame.document.querySelectorAll<HTMLElement>(selector)).some(isVisible);
    if (visible('#fcqrimg[src],.chapterVideoFaceMaskDiv,.face-recognition')) return '请手动完成身份验证后重新开始。';
    if (visible('#playTopic-dialog,#videoquiz-submit,.ans-videoquiz,.ai-test-question-wrapper,.ai-class-exercise-dialog,.topic-dialog,.u-questionItem,.questionLi,.singleQuestionDiv,[class*="questionBody"],[class*="quiz"],iframe[src*="/work/"],iframe[src*="/exam/"]')) return '请手动完成测验后重新开始。';
    if (/章节未开放|章节尚未开放|章节未解锁/.test(frame.document.body?.innerText || '')) return '章节未开放，请查看课程要求。';
  }
  return '';
}

export function stopChapterLearning(message = '已停止章节学习辅助。') {
  const current = playback;
  playback = undefined;
  lastMessage = message;
  if (!current) return;
  current.controller.abort();
  current.media.pause();
}

function stillCurrent(current: Playback) {
  if (playback !== current) return false;
  if (current.url !== window.location.href || document.hidden ||
      !safeFrameContexts().some(frame => frame.document === current.media.ownerDocument) || !isUsablePrimaryMedia(current.media)) {
    stopChapterLearning('页面或播放器已切换，请重新开始。');
    return false;
  }
  const blocked = manualStep();
  if (blocked) stopChapterLearning(blocked);
  return !blocked;
}

function nextChapterUrl(target?: ChapterCandidate) {
  const element = target?.element;
  if (!target || !element || !element.isConnected || element.ownerDocument !== document || !isVisible(element)) return;
  const anchor = element.matches('a[href]') ? element : element.querySelector('a[href]');
  if (!(anchor instanceof HTMLAnchorElement) || !isVisible(anchor) || anchor.href !== target.url ||
      anchor.closest('form,[onclick],[download],[disabled],[aria-disabled="true"],.disabled,.locked,.lock') ||
      /未开放|未解锁|锁定/.test(target.title) || isBlockedInternalTabUrl(anchor.href)) return;
  const source = new URL(window.location.href);
  const next = new URL(anchor.href);
  if (next.pathname !== source.pathname || next.hash || source.protocol !== 'https:') return;
  const keys = ['chapterId', 'chapterid', 'knowledgeId', 'knowledgeid', 'leafId', 'unitId', 'coursewareId', 'cellId'];
  const identifiers = keys.filter(key => source.searchParams.has(key) || next.searchParams.has(key));
  if (identifiers.length !== 1) return;
  const key = identifiers[0];
  const id = next.searchParams.get(key);
  if (!id || !/^\d+$/.test(id) || !/^\d+$/.test(source.searchParams.get(key) || '') ||
      source.searchParams.get(key) === id || source.searchParams.getAll(key).length !== 1 || next.searchParams.getAll(key).length !== 1) return;
  if (!['courseid', 'courseId', 'clazzid', 'clazzId'].some(name => source.searchParams.get(name))) return;
  source.searchParams.set(key, id);
  if (comparableChapterUrl(source.href) !== comparableChapterUrl(next.href)) return;
  return source.href;
}

function startPlayback(media: ChapterMediaElement, options: Required<ChapterLearningOptions>) {
  const current: Playback = { media, url: window.location.href, options, controller: new AbortController(), started: !media.paused, starting: false };
  playback = current;
  const { signal } = current.controller;
  const stop = (event: Event) => {
    if (event.isTrusted && playback === current) stopChapterLearning('页面已切换，请重新开始。');
  };
  for (const name of ['pagehide', 'popstate', 'hashchange']) window.addEventListener(name, stop, { signal });
  document.addEventListener('visibilitychange', event => { if (document.hidden) stop(event); }, { signal });
  const monitor = window.setInterval(() => stillCurrent(current), 1000);
  signal.addEventListener('abort', () => window.clearInterval(monitor), { once: true });
  media.addEventListener('playing', event => {
    if (event.isTrusted && stillCurrent(current)) current.started = true;
  }, { signal });
  media.addEventListener('ended', event => {
    if (!event.isTrusted || !current.started || !media.ended || !stillCurrent(current)) return;
    const unfinished = [...collectChapterVideos().map(entry => entry.video), ...collectChapterAudios().map(entry => entry.audio)]
      .some(item => item !== media && !item.ended && isUsablePrimaryMedia(item));
    const tasks = collectTaskPoints();
    const destination = current.options.autoNext && !unfinished && tasks.length > 0 && tasks.every(point => point.completed)
      ? nextChapterUrl(collectChapterLinks().target) : undefined;
    stopChapterLearning(destination ? '正在打开下一章节。' : '播放已结束，请检查当前章节。');
    if (destination && current.url === window.location.href) window.location.assign(destination);
  }, { signal });
  requestPlayback(current);
}

function requestPlayback(current: Playback) {
  const { media, controller: { signal } } = current;
  if (!current.options.autoPlay || current.starting || !media.paused || !stillCurrent(current)) return;
  current.starting = true;
  const deadline = window.setTimeout(() => {
    if (playback === current && current.starting) stopChapterLearning('播放超时，请在页面中手动播放。');
  }, 8000);
  const cancel = () => window.clearTimeout(deadline);
  signal.addEventListener('abort', cancel, { once: true });
  Promise.resolve(media.play()).then(() => {
    if (stillCurrent(current)) current.started = true;
  }, () => {
    if (playback === current) stopChapterLearning('播放器需要手动启动，请点击播放后重试。');
  }).finally(() => {
    current.starting = false;
    cancel();
    signal.removeEventListener('abort', cancel);
  });
}

function mediaInfo(entry: ChapterMediaEntry) {
  const media = 'video' in entry ? entry.video : entry.audio;
  return { index: entry.index, frame: entry.frame.label, duration: mediaDuration(media), currentTime: mediaCurrentTime(media),
    paused: media.paused, muted: media.muted, playbackRate: media.playbackRate, ended: media.ended };
}

export function handleChapterLearningCommand(command: ChapterLearningCommand) {
  if (window.top !== window || !/^https?:$/.test(window.location.protocol) ||
      command?.expectedUrl !== window.location.href || !Number.isSafeInteger(command.expiresAt) ||
      Number(command.expiresAt) <= Date.now() || !Number.isSafeInteger(command.sequence) || Number(command.sequence) <= lastSequence) {
    throw new Error('原章节页面已切换或请求已过期。');
  }
  const { action } = command;
  if (!['scan', 'start', 'play', 'set-options', 'pause', 'stop'].includes(action)) throw new Error('无效章节操作。');
  lastSequence = Number(command.sequence);
  if (playback) stillCurrent(playback);
  const videos = sortMediaEntries(collectChapterVideos());
  const audios = sortMediaEntries(collectChapterAudios());
  const primary = sortMediaEntries<ChapterMediaEntry>([...videos, ...audios])
    .map(entry => 'video' in entry ? entry.video : entry.audio)
    .find(media => isUsablePrimaryMedia(media) && !media.ended);
  if (action === 'pause' || action === 'stop') {
    if (action === 'pause' && !playback) primary?.pause();
    stopChapterLearning(action === 'pause' ? '已暂停当前媒体。' : '已停止章节学习辅助。');
  } else if (action !== 'scan') {
    const options = playbackOptions(command.options);
    const media = playback?.media || primary;
    const blocked = manualStep();
    if (blocked || document.hidden || !media) {
      stopChapterLearning(blocked || '未找到可播放的可见媒体，请在课程页面中手动查看。');
    } else {
      try {
        media.muted = options.muted;
        media.playbackRate = options.playbackRate;
        if (playback) {
          playback.options = options;
          if (action !== 'set-options') requestPlayback(playback);
        } else if (action !== 'set-options') startPlayback(media, options);
        else lastMessage = '已应用播放设置。';
      } catch (error) {
        stopChapterLearning();
        throw error;
      }
    }
  }
  const chapters = collectChapterLinks();
  const tasks = collectTaskPoints();
  const taskPoints = tasks.slice(0, 200).map(({ type, title, completed }) => ({ type, title: title.slice(0, 200), completed }));
  const documentReaders = safeFrameContexts().filter(frame => frame.document.querySelector(`${READER_SELECTOR},.docBox`)).length;
  const message = playback ? (playback.media.paused ? '等待媒体播放，可在页面中手动启动。' : '正在播放当前章节。') : lastMessage || '已扫描当前章节。';
  return { success: true, data: {
    url: window.location.href, title: document.title || window.location.href,
    videos: videos.map(mediaInfo), audios: audios.map(mediaInfo), chapters: chapters.links,
    activeChapterIndex: chapters.activeChapterIndex, nextChapter: chapters.nextChapter, taskPoints, documentReaders,
    allTasksCompleted: tasks.length > 0 && tasks.every(point => point.completed),
    running: Boolean(playback), lastMessage: message, updatedAt: Date.now()
  } };
}
