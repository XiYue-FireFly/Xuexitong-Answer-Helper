import { callPageHook } from './page-bridge';

export interface CxChapterNode {
  children?: CxChapterNode[];
  id: string;
  name: string;
  label?: string;
  indexOrder?: number;
  parentnodeid?: string;
  layer?: number;
  status?: string;
  jobcount?: number;
  begintime?: string;
  endtime?: string;
}

export interface CxAttachment {
  type?: string;
  property?: Record<string, any>;
  objectId?: string;
  jobid?: string;
  jtoken?: string;
  otherInfo?: string;
  enc?: string;
}

export interface CxTaskDefaultConfig {
  ktoken?: string;
  cpi?: string;
  clazzId?: string;
  courseid?: string;
  reportUrl?: string;
  initdataUrl?: string;
  [key: string]: any;
}

export interface CxChapterRuntimeParams {
  courseid: string;
  clazzid: string;
  cpi: string;
  userid: string;
}

function safeJsonParse(text: unknown): any {
  try {
    return JSON.parse(String(text || ''));
  } catch {
    return null;
  }
}

async function bridgeText(action: Parameters<typeof callPageHook>[0], timeoutMs = 12000): Promise<string | null> {
  const res = await callPageHook(action, timeoutMs);
  if (!res || !res.ok) return null;
  return typeof res.data === 'string' ? res.data : String(res.data ?? '');
}

async function bridgeJson<T>(action: Parameters<typeof callPageHook>[0], timeoutMs = 12000): Promise<T | null> {
  const text = await bridgeText(action, timeoutMs);
  if (text == null) return null;
  const parsed = safeJsonParse(text);
  return parsed as T;
}

/** 拉取课程章节树（含 knowledge 列表与 jobcount） */
export async function getCourseChapter(courseId: string, clazzId: string) {
  return bridgeJson<any>({ kind: 'cxGetCourseChapter', courseId, clazzId });
}

/** 批量查询节点未完成数 */
export async function getChapterList(params: CxChapterRuntimeParams, nodes: string) {
  return bridgeJson<any>({
    kind: 'cxGetChapterList',
    courseid: params.courseid, clazzid: params.clazzid,
    nodes, userid: params.userid, cpi: params.cpi
  });
}

/** 拉取字体反爬映射表 JSON */
export async function readTtfList(urls: string[]): Promise<Record<string, string> | null> {
  const res = await callPageHook({ kind: 'cxReadTtfList', urls }, 10000);
  if (!res || !res.ok) return null;
  return safeJsonParse(res.data);
}

export function sortChapterData(data: CxChapterNode[]): CxChapterNode[] {
  const nodes = new Map<string, CxChapterNode>();
  for (const item of data) {
    if (item?.id == null || !String(item.id) || nodes.has(String(item.id))) continue;
    const { children, ...node } = item;
    nodes.set(String(item.id), node);
  }
  const roots: CxChapterNode[] = [];
  const visited = new Set<CxChapterNode>();
  const parents = new Map<CxChapterNode, CxChapterNode>();
  for (const node of nodes.values()) {
    const chain = new Set<CxChapterNode>();
    let current: CxChapterNode | undefined = node;
    while (current && !visited.has(current)) {
      chain.add(current);
      visited.add(current);
      const parent: CxChapterNode | undefined = current.parentnodeid == null ? undefined : nodes.get(String(current.parentnodeid));
      if (!parent || chain.has(parent)) break;
      parents.set(current, parent);
      current = parent;
    }
  }
  for (const node of nodes.values()) {
    const parent = parents.get(node);
    if (parent) (parent.children ??= []).push(node);
    else roots.push(node);
  }
  return roots;
}

export function flattenChapterData(tree: CxChapterNode[]): CxChapterNode[] {
  const pending = tree.slice().reverse();
  const seen = new Set<CxChapterNode>();
  const result: CxChapterNode[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    result.push(node);
    const children = node.children || [];
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  return result;
}

export function extractMArg(detail: string): { defaults: CxTaskDefaultConfig; attachments: CxAttachment[] } | null {
  const match = /\bmArg\s*=\s*\{/.exec(detail);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  let quoted = false;
  for (let index = start; index < detail.length; index++) {
    const char = detail[index];
    if (quoted && char === '\\') { index++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '{') depth++;
    if (char !== '}' || --depth !== 0) continue;
    const value = safeJsonParse(detail.slice(start, index + 1));
    if (!value) return null;
    return {
      defaults: value.defaults && typeof value.defaults === 'object' && !Array.isArray(value.defaults) ? value.defaults : {},
      attachments: Array.isArray(value.attachments) ? value.attachments.filter((item: unknown) => item && typeof item === 'object' && !Array.isArray(item)) : []
    };
  }
  return null;
}

export function chapterNotOpened(detail: string) {
  return /章节未开放|章节尚未开放|章节未解锁/.test(detail);
}

export interface CxMainTaskCallbacks {
  sleep?: (ms: number) => Promise<void>;
  onLog: (message: string, level?: 'info' | 'error') => void;
  onStatus: (message: string) => void;
  isRunning: () => boolean;
}

export async function runChaoxingMainTask(params: CxChapterRuntimeParams, _options: unknown, callbacks: CxMainTaskCallbacks) {
  if (!callbacks.isRunning()) return false;
  const fallback = () => {
    if (callbacks.isRunning()) callbacks.onLog('无法读取完整章节任务状态，回退到页面扫描。', 'error');
    return false;
  };
  try {
    const data = await getCourseChapter(params.courseid, params.clazzid);
    if (!callbacks.isRunning()) return false;
    const knowledge = data?.data?.[0]?.course?.data?.[0]?.knowledge?.data;
    if (!Array.isArray(knowledge) || !knowledge.length) return fallback();
    const chapters = flattenChapterData(sortChapterData(knowledge));
    if (chapters.length !== knowledge.length) return fallback();
    const status = await getChapterList(params, chapters.map(node => node.id).join(','));
    if (!callbacks.isRunning()) return false;
    if (!status || typeof status !== 'object' || Array.isArray(status)) return fallback();
    let remaining = 0;
    for (const node of chapters) {
      const count = status[node.id]?.unfinishcount;
      if (typeof count !== 'number' && !(typeof count === 'string' && /^\d+$/.test(count))) return fallback();
      if (!Number.isSafeInteger(Number(count)) || Number(count) < 0) return fallback();
      remaining += Number(count);
    }
    callbacks.onStatus(`已读取 ${chapters.length} 个章节，待完成 ${remaining} 个任务。`);
    return true;
  } catch {
    return fallback();
  }
}
