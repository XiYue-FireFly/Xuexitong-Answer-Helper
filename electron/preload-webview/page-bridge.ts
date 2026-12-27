// 页面上下文桥：preload 运行在隔离世界（contextIsolation=yes），
// 页面自身的全局函数（setBlankAnswer/UE.getEditor 等）对 preload 不可见，
// 直接 `window.xxx` 调用恒为 undefined（死代码）。
// 本模块把调用转发给注入页面上下文的脚本执行，通过 CustomEvent 双向通信。
//
// 请求体为字符串 JSON，结果统一回传 { requestId, ok, data?, error? }。
//
// 注：章节学习功能已移除，本桥仅保留答题填入同步与字体反爬解码所需的钩子。

type PageBridgeAction =
  | { kind: 'syncCompletion'; qid: string; value: string }
  | { kind: 'syncJudgement'; qid: string; value: string }
  | { kind: 'syncChoice'; qid: string; values: string[] }
  | { kind: 'applyRateHack'; playbackRate: number }
  | { kind: 'tryNextChapter' }
  | { kind: 'tryUnlockChapter'; courseId: string; chapterId: string; clazzId: string }
  | { kind: 'pptNext' }
  | { kind: 'finishJob' }
  | { kind: 'readGoto'; target: string }
  | { kind: 'cxGetCourseChapter'; courseId: string; clazzId: string }
  | { kind: 'cxGetChapterList'; courseid: string; clazzid: string; nodes: string; userid: string; cpi: string }
  | { kind: 'cxGetChapterInfo'; id: string; courseid: string }
  | { kind: 'cxGetChapterDetail'; courseid: string; clazzid: string; knowledgeid: string; num: string; cpi: string }
  | { kind: 'cxUploadStudyLog'; courseid: string; clazzid: string; knowledgeid: string; cpi: string }
  | { kind: 'cxDocStudy'; jobid: string; knowledgeid: string; courseid: string; clazzid: string; jtoken: string }
  | { kind: 'cxVideoStudy'; reportUrl: string; dtoken: string; data: Record<string, unknown> }
  | { kind: 'cxGetVideoConfig'; objectId: string }
  | { kind: 'cxUnlockChapter'; courseid: string; clazzid: string; knowledgeid: string; userid: string; cpi: string }
  | { kind: 'cxGetEnc'; clazzid: string; uid: string; jobid: string; objectId: string; playingTime: number; duration: number }
  | { kind: 'cxReadTtfList'; urls: string[] };

interface PageBridgeResult {
  requestId: string;
  ok: boolean;
  action?: string;
  detail?: string;
  data?: unknown;
  error?: string;
}

let installed = false;
let requestSeq = 0;
const pending = new Map<string, (result: PageBridgeResult) => void>();

const PAGE_BRIDGE_SOURCE = `
(function () {
  if (window.__studyPilotPageBridgeInstalled) return;
  window.__studyPilotPageBridgeInstalled = true;
  function report(requestId, ok, action, detail) {
    window.dispatchEvent(new CustomEvent('studypilot:page-bridge-result', {
      detail: { requestId: requestId, ok: ok, action: action || '', detail: detail || '' }
    }));
  }
  function eachWindow(fn) {
    var queue = [window], seen = [], guard = 0;
    while (queue.length && guard++ < 200) {
      var current = queue.shift();
      if (!current || seen.indexOf(current) >= 0) continue;
      seen.push(current);
      try { fn(current); } catch (e) {}
      try { for (var i = 0; i < current.frames.length; i++) queue.push(current.frames[i]); } catch (e) {}
    }
  }
  function findWindowWith(test) {
    var found = null;
    eachWindow(function (candidate) { if (!found && test(candidate)) found = candidate; });
    return found;
  }
  function cxWindow() { return findWindowWith(function (candidate) { return candidate.ServerHost && candidate.ServerHost.mooc1Domain; }) || window; }
  function cxText(url, options, reportData) {
    fetch(url, options || { credentials: 'include' }).then(function (response) { return response.text(); })
      .then(function (text) { reportData(true, text); }).catch(function (error) { reportData(false, null, String(error)); });
  }
  window.addEventListener('studypilot:page-bridge-call', function (event) {
    var payload = event.detail || {};
    var requestId = payload.requestId || '';
    var action = payload.action || {};
    function reportData(ok, data, err) {
      window.dispatchEvent(new CustomEvent('studypilot:page-bridge-result', {
        detail: { requestId: requestId, ok: !!ok, data: data, error: err || '' }
      }));
    }
    try {
      switch (action.kind) {
        case 'syncCompletion': {
          var called = [];
          ['setBlankAnswer', 'setClozeTextAnswer', 'fillBlank'].forEach(function (name) {
            if (typeof window[name] === 'function') {
              try { window[name](action.qid, action.value); called.push(name); } catch (e) {}
            }
          });
          // UEditor 填空同步
          try {
            if (window.UE && typeof window.UE.getEditor === 'function') {
              var editor = window.UE.getEditor('editor' + action.qid) || window.UE.getEditor(action.qid);
              if (editor && typeof editor.setContent === 'function') {
                editor.setContent(action.value);
                called.push('UE');
              }
            }
          } catch (e) {}
          if (typeof window.answerContentChange === 'function') {
            try { window.answerContentChange(); called.push('answerContentChange'); } catch (e) {}
          }
          report(requestId, called.length > 0, 'syncCompletion', called.join(','));
          break;
        }
        case 'syncJudgement': {
          var jCalled = [];
          if (typeof window.loadAnswerSheet === 'function') {
            try { window.loadAnswerSheet(action.qid); jCalled.push('loadAnswerSheet'); } catch (e) {}
          }
          if (typeof window.answerContentChange === 'function') {
            try { window.answerContentChange(); jCalled.push('answerContentChange'); } catch (e) {}
          }
          report(requestId, jCalled.length > 0, 'syncJudgement', jCalled.join(','));
          break;
        }
        case 'syncChoice': {
          var cCalled = [];
          // Selection was already applied through click + DOM reconciliation.
          // addChoice/addMultipleChoice toggle an element; calling them again
          // with qid strings can switch answers or turn a single into a multi.
          if (typeof window.loadAnswerSheet === 'function') {
            try { window.loadAnswerSheet(action.qid); cCalled.push('loadAnswerSheet'); } catch (e) {}
          }
          if (typeof window.answerContentChange === 'function') {
            try { window.answerContentChange(); cCalled.push('answerContentChange'); } catch (e) {}
          }
          report(requestId, cCalled.length > 0, 'syncChoice', cCalled.join(','));
          break;
        }
        case 'applyRateHack': {
          var rate = Number(action.playbackRate);
          if (!(rate > 0)) { reportData(false, null, 'invalid-playback-rate'); break; }
          var changed = 0;
          eachWindow(function (current) {
            try { Array.prototype.forEach.call(current.document.querySelectorAll('video,audio'), function (media) { media.playbackRate = rate; changed++; }); } catch (e) {}
            try { if (current.videojs && current.videojs.players) Object.keys(current.videojs.players).forEach(function (key) { var player = current.videojs.players[key]; if (player && typeof player.playbackRate === 'function') player.playbackRate(rate); }); } catch (e) {}
          });
          reportData(changed > 0, changed, changed ? '' : 'no-media');
          break;
        }
        case 'tryNextChapter': {
          try {
            var next = document.querySelector('.nodeItem.r i, .nextChapter, [data-action="next-chapter"]');
            if (next && typeof next.click === 'function') { next.click(); reportData(true, 'dom-next'); break; }
            if (typeof window.PCount !== 'undefined' && typeof window.PCount.next === 'function') {
              var course = document.querySelector('#curCourseId'), chapter = document.querySelector('#curChapterId'), clazz = document.querySelector('#curClazzId');
              if (course && chapter && clazz) { window.PCount.next(String(document.querySelectorAll('#prev_tab .prev_ul li').length), chapter.value, course.value, clazz.value, ''); reportData(true, 'PCount.next'); break; }
            }
            reportData(false, null, 'no-next-chapter');
          } catch (e) { reportData(false, null, String(e)); }
          break;
        }
        case 'tryUnlockChapter': {
          try {
            var unlockWindow = cxWindow(), unlockDomain = unlockWindow.ServerHost && unlockWindow.ServerHost.mooc1Domain;
            if (!unlockDomain) { reportData(false, null, 'no-ServerHost'); break; }
            var unlockUrl = unlockDomain + '/job/submitstudy?node=' + encodeURIComponent(action.chapterId) + '&userid=' + encodeURIComponent(unlockWindow.uid || '') + '&clazzid=' + encodeURIComponent(action.clazzId) + '&courseid=' + encodeURIComponent(action.courseId) + '&personid=&view=json';
            cxText(unlockUrl, { credentials: 'include' }, reportData);
          } catch (e) { reportData(false, null, String(e)); }
          break;
        }
        case 'pptNext': {
          var pptWindow = findWindowWith(function (candidate) { return typeof candidate.swiperNext === 'function'; });
          if (pptWindow) { try { pptWindow.swiperNext(); reportData(true, 'swiperNext'); } catch (e) { reportData(false, null, String(e)); } }
          else reportData(false, null, 'no-swiperNext');
          break;
        }
        case 'finishJob': {
          var jobWindow = findWindowWith(function (candidate) { return typeof candidate.finishJob === 'function'; });
          if (jobWindow) { try { jobWindow.finishJob(); reportData(true, 'finishJob'); } catch (e) { reportData(false, null, String(e)); } }
          else reportData(false, null, 'no-finishJob');
          break;
        }
        case 'readGoto': {
          var readWindow = findWindowWith(function (candidate) { return candidate.readweb && typeof candidate.readweb.goto === 'function'; });
          if (readWindow) { try { readWindow.readweb.goto(action.target || 'epage'); reportData(true, 'readweb.goto'); } catch (e) { reportData(false, null, String(e)); } }
          else reportData(false, null, 'no-readweb');
          break;
        }
        case 'cxGetCourseChapter': {
          var courseWindow = cxWindow(), courseDomain = courseWindow.ServerHost.mooc1Domain;
          var courseUrl = courseDomain + '/gas/clazz?id=' + encodeURIComponent(action.clazzId) + '&personid=' + encodeURIComponent(action.courseId) + '&fields=id,bbsid,classscore,isstart,allowdownload,chatid,name,state,isfiled,visiblescore,begindate,coursesetting.fields(id,courseid,hiddencoursecover,coursefacecheck),course.fields(id,name,infocontent,objectid,app,bulletformat,mappingcourseid,imageurl,teacherfactor,jobcount,knowledge.fields(id,name,indexOrder,parentnodeid,status,layer,label,jobcount,begintime,endtime,attachment.fields(id,type,objectid,extension).type(video)))&view=json';
          cxText(courseUrl, { credentials: 'include' }, reportData);
          break;
        }
        case 'cxGetChapterList': {
          var listWindow = cxWindow(), listBody = new URLSearchParams();
          listBody.set('view', 'json'); listBody.set('nodes', action.nodes); listBody.set('clazzid', action.clazzid); listBody.set('userid', action.userid); listBody.set('cpi', action.cpi); listBody.set('courseid', action.courseid); listBody.set('time', String(Date.now()));
          cxText(listWindow.ServerHost.mooc1Domain + '/job/myjobsnodesmap', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: listBody.toString() }, reportData);
          break;
        }
        case 'cxGetChapterInfo': {
          var infoWindow = cxWindow(), infoParams = new URLSearchParams();
          infoParams.set('id', action.id); infoParams.set('courseid', action.courseid); infoParams.set('fields', 'id,parentnodeid,indexorder,label,layer,name,begintime,createtime,lastmodifytime,status,jobUnfinishedCount,clickcount,openlock,card.fields(id,knowledgeid,title,knowledgeTitile,description,cardorder).contentcard(all)'); infoParams.set('view', 'json');
          cxText(infoWindow.ServerHost.mooc1Domain + '/gas/knowledge?' + infoParams.toString(), { credentials: 'include' }, reportData);
          break;
        }
        case 'cxGetChapterDetail': {
          var detailWindow = cxWindow(), detailUrl = detailWindow.ServerHost.mooc1Domain + '/knowledge/cards?clazzid=' + encodeURIComponent(action.clazzid) + '&courseid=' + encodeURIComponent(action.courseid) + '&knowledgeid=' + encodeURIComponent(action.knowledgeid) + '&num=' + encodeURIComponent(action.num) + '&cpi=' + encodeURIComponent(action.cpi) + '&ut=s&v=20160407-1';
          cxText(detailUrl, { credentials: 'include' }, reportData);
          break;
        }
        case 'cxUploadStudyLog': {
          var logWindow = cxWindow(), logUrl = location.origin + '/mooc2-ans/mycourse/studentcourse?courseid=' + encodeURIComponent(action.courseid) + '&clazzid=' + encodeURIComponent(action.clazzid) + '&cpi=' + encodeURIComponent(action.cpi) + '&ut=s&t=' + Date.now();
          fetch(logUrl, { credentials: 'include' }).then(function (response) { return response.text(); }).then(function (html) { var match = html.match(/encode=([\\w]+)/); if (!match) throw new Error('no-encode'); var domain = (logWindow.ServerHost && logWindow.ServerHost.moocTJDomain) || 'https://stat2-ans.chaoxing.com'; return fetch(domain + '/log/setlog?personid=' + encodeURIComponent(action.cpi) + '&courseId=' + encodeURIComponent(action.courseid) + '&classId=' + encodeURIComponent(action.clazzid) + '&encode=' + encodeURIComponent(match[1]) + '&chapterId=' + encodeURIComponent(action.knowledgeid) + '&_=' + Date.now(), { credentials: 'include' }); }).then(function (response) { return response.text(); }).then(function (text) { reportData(true, text); }).catch(function (error) { reportData(false, null, String(error)); });
          break;
        }
        case 'cxDocStudy': {
          var docWindow = cxWindow(), docUrl = docWindow.ServerHost.mooc1Domain + '/ananas/job/document?jobid=' + encodeURIComponent(action.jobid) + '&knowledgeid=' + encodeURIComponent(action.knowledgeid) + '&courseid=' + encodeURIComponent(action.courseid) + '&clazzid=' + encodeURIComponent(action.clazzid) + '&jtoken=' + encodeURIComponent(action.jtoken) + '&_dc=' + Date.now();
          cxText(docUrl, { credentials: 'include' }, reportData);
          break;
        }
        case 'cxVideoStudy': {
          try { var videoUrl = new URL(action.reportUrl, location.href); if (!/multimedia\\/log/i.test(videoUrl.pathname) || !/chaoxing|xuexi365|mooc1|mooc2|gdhkmooc|hnsyu|hlju/i.test(videoUrl.hostname)) { reportData(false, null, 'reportUrl-not-chaoxing'); break; } cxText(videoUrl.origin + videoUrl.pathname + '/' + encodeURIComponent(action.dtoken) + '?' + new URLSearchParams(action.data).toString(), { credentials: 'include' }, reportData); } catch (e) { reportData(false, null, String(e)); }
          break;
        }
        case 'cxGetVideoConfig': {
          var videoWindow = cxWindow();
          cxText(videoWindow.ServerHost.mooc1Domain + '/ananas/status/' + encodeURIComponent(action.objectId) + '?k=&flag=normal&_dc=' + Date.now(), { credentials: 'include' }, reportData);
          break;
        }
        case 'cxUnlockChapter': {
          var unlockCxWindow = cxWindow(), unlockCxUrl = unlockCxWindow.ServerHost.mooc1Domain + '/job/submitstudy?node=' + encodeURIComponent(action.knowledgeid) + '&userid=' + encodeURIComponent(unlockCxWindow.uid || action.userid || '') + '&clazzid=' + encodeURIComponent(action.clazzid) + '&courseid=' + encodeURIComponent(action.courseid) + '&personid=' + encodeURIComponent(action.cpi) + '&view=json';
          cxText(unlockCxUrl, { credentials: 'include' }, reportData);
          break;
        }
        case 'cxGetEnc': {
          var encWindow = findWindowWith(function (candidate) { return typeof candidate.md5 === 'function'; }) || window;
          if (typeof encWindow.md5 !== 'function') { reportData(false, null, 'no-md5'); break; }
          var raw = '[' + action.clazzid + '][' + action.uid + '][' + action.jobid + '][' + action.objectId + '][' + (action.playingTime * 1000) + '][d_yHJ!$pdA~5][' + (action.duration * 1000) + '][0_' + action.duration + ']';
          reportData(true, encWindow.md5(raw));
          break;
        }
        case 'cxReadTtfList': {
          // 串行尝试字体映射表 URL，命中即返回 JSON
          // 字体表是公开静态资源，用 credentials:'omit' 避免把超星 cookie 发给第三方域
          (function readNext(i) {
            if (i >= action.urls.length) { reportData(false, null, 'all-ttf-failed'); return; }
            fetch(action.urls[i], { credentials: 'omit' })
              .then(function (r) { return r.text(); })
              .then(function (text) {
                try { JSON.parse(text); reportData(true, text); }
                catch (e) { readNext(i + 1); }
              })
              .catch(function () { readNext(i + 1); });
          })(0);
          break;
        }
        default:
          report(requestId, false, '', 'unknown-kind');
      }
    } catch (error) {
      report(requestId, false, action.kind || '', String(error));
    }
  });
})();
`;

function injectPageBridge() {
  try {
    const script = document.createElement('script');
    script.textContent = PAGE_BRIDGE_SOURCE;
    (document.documentElement || document.head || document.body)?.appendChild(script);
    script.remove();
  } catch {
    // 注入失败时桥不可用，调用方按 ok=false 兜底
  }
}

export function installPageBridge() {
  if (installed) return;
  installed = true;
  window.addEventListener('studypilot:page-bridge-result' as any, ((event: CustomEvent) => {
    const detail = event.detail as PageBridgeResult | undefined;
    if (!detail?.requestId) return;
    const resolver = pending.get(detail.requestId);
    if (resolver) {
      pending.delete(detail.requestId);
      resolver(detail);
    }
  }) as EventListener);
  if (document.documentElement || document.head || document.body) injectPageBridge();
  else document.addEventListener('DOMContentLoaded', injectPageBridge, { once: true });
}

/** 调用页面上下文钩子；返回 null 表示桥不可用或页面无对应函数（调用方应走 DOM 兜底）。 */
export function callPageHook(action: PageBridgeAction, timeoutMs = 3000): Promise<PageBridgeResult | null> {
  installPageBridge();
  const requestId = `pb_${Date.now().toString(36)}_${(requestSeq += 1)}`;
  return new Promise((resolve) => {
    const timeoutId = window.setTimeout(() => {
      pending.delete(requestId);
      resolve(null);
    }, timeoutMs);
    pending.set(requestId, (result) => {
      window.clearTimeout(timeoutId);
      resolve(result);
    });
    window.dispatchEvent(new CustomEvent('studypilot:page-bridge-call', {
      detail: { requestId, action }
    }));
  });
}
