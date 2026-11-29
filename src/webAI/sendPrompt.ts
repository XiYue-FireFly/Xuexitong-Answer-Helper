import type { WebPageState } from './browserBridge';

export class WebAISendError extends Error {}
export type SendGuard = { forbidden: boolean; clicks: number; lastClick: number; identity?: string; started?: number };
export const WEB_SEND_POLICY = { totalMs: 180000, readyMs: 15000, cooldownMs: 2500, maxExtraClicks: 3 } as const;

// This mutable guard belongs to (requestId, session, aiTab), including retries.
export async function sendWebPrompt(options: {
  inspect: () => Promise<WebPageState>; send: () => Promise<WebPageState>;
  wait: () => Promise<void>; checkCancelled: () => void;
  onManualSend: (message: string) => void; baseline: string;
  requireAttachmentReceipt?: boolean; now?: () => number; guard?: SendGuard;
}) {
  const now = options.now || Date.now;
  const guard = options.guard || { forbidden: false, clicks: 0, lastClick: -Infinity };
  if (!guard.clicks && !guard.forbidden) guard.started = now();
  guard.started ??= now();
  let notified = false, reason = '', readySince: number | null = null;
  const observe = (state: WebPageState) => {
    const consumed = state.draftConsumed === true || state.ready && state.inputText === '' && !state.attachmentState && !state.promptReady;
    if (state.busy || state.generationState === 'running' || state.sentReceipt || consumed || state.sendUncertain) guard.forbidden = true;
    if (guard.clicks && (!state.ready || state.inputText === undefined || state.draftIdentity !== guard.identity || state.promptReady !== true)) guard.forbidden = true;
    return state.sentReceipt === true || state.ready && state.inputText?.trim() === '' && !state.attachmentState &&
      !options.requireAttachmentReceipt && (state.busy || Boolean(state.text && state.text !== options.baseline));
  };
  await options.wait();
  while (now() - guard.started < WEB_SEND_POLICY.totalMs) {
    options.checkCancelled();
    let state: WebPageState;
    try { state = await options.inspect(); }
    catch (error) { guard.forbidden = true; options.checkCancelled(); throw new WebAISendError('无法确认发送状态：' + (error as Error).message); }
    options.checkCancelled();
    if (observe(state)) return state;
    if (state.attachmentState === 'failed') throw new WebAISendError('附件上传失败，请在当前网页重试上传后点击“重试”。');
    if (state.attachmentState === 'pending' || state.pendingUpload || state.buttonDisabled) { readySince = null; await options.wait(); continue; }
    readySince ??= now();
    guard.identity ??= state.draftIdentity;
    const sameDraft = Boolean(guard.identity && state.draftIdentity === guard.identity && state.promptReady === true &&
      state.ready && !state.busy && state.generationState !== 'running' && state.sentReceipt === false &&
      state.buttonDisabled === false && state.pendingUpload === false);
    const canClick = !guard.forbidden && state.ready && state.inputText !== undefined && (!guard.clicks || sameDraft && guard.clicks <= WEB_SEND_POLICY.maxExtraClicks && now() - guard.lastClick >= WEB_SEND_POLICY.cooldownMs);
    if (canClick && now() - readySince < WEB_SEND_POLICY.readyMs) {
      try {
        const result = await options.send();
        if (result.attempted) { guard.clicks++; guard.lastClick = now(); }
        if (observe(result)) return result;
        if (result.attachmentState === 'pending' || result.pendingUpload || result.buttonDisabled || !result.attempted && /禁用|启用|disabled|pending/i.test(result.reason || '')) readySince = null;
        reason = result.reason || reason;
      } catch (error) {
        // A lost click/key acknowledgement may follow a successful submission.
        guard.forbidden = true; reason = (error as Error).message;
      }
      options.checkCancelled();
    }
    if (readySince !== null && now() - readySince >= WEB_SEND_POLICY.readyMs && !notified) {
      notified = true; options.onManualSend((reason || '尚未确认发送成功。') + '请检查当前网页，确认后将自动检测并提取回答。');
    }
    await options.wait();
  }
  throw new WebAISendError('未确认提示词已发送，已保留当前网页和提示词。请检查网页后点击“重试”。');
}
