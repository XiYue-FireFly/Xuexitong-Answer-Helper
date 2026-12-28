import type { AnswerApplyPayload, QuestionOptionTarget } from './types';
import { appliedAnswerFor, rememberAppliedAnswer } from './applied-answer-store';
import { answerAliases, compareTwoStrings, judgementValueFromElement, judgementValueFromOptionTarget, judgementValueFromText, parseJudgementValueStable } from './answer-matcher';
import { reportWebviewError } from './bridge';
import { cleanText, cssEscape, dispatchInput, isVisible, normalizeText, optionLetter, selectedClassHit, selectorFor, uniqueElements } from './dom-utils';
import { dispatchUserClick } from './interaction';
import { callPageHook } from './page-bridge';
import { QUESTION_EDITOR_CHROME_SELECTOR } from './question-reference';
import { extractOptionTargets, nearestClickableOption, optionTargetFromElement, readQuestionTypeHint } from './question-extractor';

function fallbackAnswerTargets(payload: AnswerApplyPayload): QuestionOptionTarget[] {
  const root = questionRootForPayload(payload);
  const targets = extractOptionTargets(root);
  if (targets.length > 0) return targets;

  return (payload.question?.options || []).map((option, index) => ({
    label: option.match(/^\s*([A-Z])\s*[.\s:：、．。)]/i)?.[1]?.toUpperCase() || optionLetter(index),
    text: option
  }));
}

function questionRootForPayload(payload: AnswerApplyPayload) {
  if (payload.question?.selector) {
    const root = document.querySelector(payload.question.selector) as HTMLElement | null;
    if (root && root !== document.body && document.querySelectorAll(payload.question.selector).length === 1) return root;
  }
  // A stale/missing question selector must never broaden a write to the page.
  throw new Error('本题定位已失效，请重新抓取题目。');
}

class UnsafeAnswerInteractionError extends Error {}

function dangerousControl(element: Element) {
  const tag = element.tagName.toLowerCase();
  // DOM .type reflects HTML's missing/invalid-value default. A form= owner
  // can be outside this question, so ancestry alone cannot identify the owner.
  if (tag === 'button') return String((element as HTMLButtonElement).type || element.getAttribute('type') || '').toLowerCase() !== 'button';
  if (tag === 'input') return ['submit', 'reset', 'image'].includes(String((element as HTMLInputElement).type || element.getAttribute('type') || '').toLowerCase());
  return false;
}

export function isSafeAnswerActivation(element: Element, root: HTMLElement): boolean {
  if (!root || root.isConnected === false || !root.contains(element) || element.tagName.toLowerCase() === 'form') return false;
  const seen = new Set<Element>();
  const inspect = (node: Element): boolean => {
    for (let current: Element | null = node; current; current = current.parentElement) {
      if (seen.has(current)) continue;
      seen.add(current);
      if (dangerousControl(current)) return false;
      if (current.tagName.toLowerCase() === 'label') {
        const id = current.getAttribute('for');
        const doc = current.ownerDocument || document;
        const control = (current as HTMLLabelElement).control || (id
          ? doc.getElementById?.(id)
          : current.querySelector('button, input:not([type="hidden"]), select, textarea'));
        if (control && (!root.contains(control) || !inspect(control))) return false;
      }
    }
    return true;
  };
  // An ancestor form itself does not activate on an ordinary option click.
  return inspect(element);
}

function assertAnswerActivation(element: Element, root: HTMLElement) {
  if (!isSafeAnswerActivation(element, root)) throw new UnsafeAnswerInteractionError('本题目标可能触发表单提交/重置或已失效，已拒绝操作。');
}

function clickAnswerElement(element: HTMLElement, root: HTMLElement) {
  assertAnswerActivation(element, root);
  dispatchUserClick(element, () => assertAnswerActivation(element, root));
}

function dispatchAnswerInput(element: HTMLElement, root: HTMLElement) {
  dispatchInput(element, () => assertAnswerActivation(element, root));
}

function qidForPayload(payload: AnswerApplyPayload) {
  const root = questionRootForPayload(payload);
  const normalizeQid = (value: string | null | undefined) => {
    const normalized = cleanText(value || '');
    return /^\d{4,}$/.test(normalized) ? normalized : '';
  };
  const isBroadRoot = root === document.body;
  const hiddenAnswers = Array.from(root.querySelectorAll<HTMLInputElement>('input[id^="answer"], input[name^="answer"]'));
  const hiddenAnswer = !isBroadRoot || hiddenAnswers.length === 1 ? hiddenAnswers[0] : null;
  const hiddenMatch = hiddenAnswer?.id?.match(/^answer(.+)$/i)?.[1] ||
    hiddenAnswer?.name?.match(/^answer(.+)$/i)?.[1] ||
    '';
  const uniqueDescendantQid = (attribute: 'qid' | 'questionid') => {
    const values = Array.from(root.querySelectorAll(`[${attribute}]`))
      .map((element) => normalizeQid(element.getAttribute(attribute)))
      .filter(Boolean);
    const unique = Array.from(new Set(values));
    return !isBroadRoot || unique.length === 1 ? unique[0] || '' : '';
  };
  const candidates = [
    root.getAttribute('qid'),
    root.getAttribute('questionid'),
    uniqueDescendantQid('qid'),
    uniqueDescendantQid('questionid'),
    !isBroadRoot || root.querySelectorAll('input[name="questionId"]').length === 1
      ? root.querySelector<HTMLInputElement>('input[name="questionId"]')?.value
      : '',
    hiddenMatch,
    root.getAttribute('data')
  ];
  return candidates.map(normalizeQid).find(Boolean) || '';
}

function optionTargetByLabel(payload: AnswerApplyPayload, label: string): QuestionOptionTarget | null {
  const savedTarget = (payload.question?.optionTargets || [])
    .find((target) => target.label.normalize('NFKC').toUpperCase() === label.toUpperCase());
  if (savedTarget) return savedTarget;

  const root = questionRootForPayload(payload);
  const qid = qidForPayload(payload);
  const upper = label.toUpperCase();
  // 带本题 qid 的选择器允许 document 级回退；不含 qid 的宽泛选择器禁止 document 级回退，
  // 否则多题页面会命中第一道题的同名选项导致串题错填
  const pinnedSelectors = [
    qid ? `[qid="${cssEscape(qid)}"][data="${cssEscape(upper)}"]` : '',
    qid ? `.choice${cssEscape(qid)}[data="${cssEscape(upper)}"]` : '',
    qid ? `[questionid="${cssEscape(qid)}"][data="${cssEscape(upper)}"]` : ''
  ].filter(Boolean);
  const broadSelectors = [
    `[data="${cssEscape(upper)}"][qid]`,
    `[data="${cssEscape(upper)}"][questionid]`,
    `[aria-label^="${cssEscape(upper)}"]`,
    `[aria-label*="${cssEscape(upper)}."]`
  ];

  const qidOfElement = (element: HTMLElement) => {
    const holder = element.closest('[qid], [questionid]');
    return cleanText(holder?.getAttribute('qid') || holder?.getAttribute('questionid') || '');
  };

  for (const selector of pinnedSelectors) {
    const element = (root.querySelector(selector) || document.querySelector(selector)) as HTMLElement | null;
    if (element) return optionTargetFromElement(element, upper.charCodeAt(0) - 65);
  }
  for (const selector of broadSelectors) {
    const element = root.querySelector(selector) as HTMLElement | null;
    if (!element) continue;
    // 校验命中元素的 qid 与当前题目一致，避免同页其他题目的选项被误用
    if (qid && qidOfElement(element) && qidOfElement(element) !== qid) continue;
    return optionTargetFromElement(element, upper.charCodeAt(0) - 65);
  }

  const index = upper.charCodeAt(0) - 65;
  const options = extractOptionTargets(root);
  return options[index] || null;
}

function judgementTargets(payload: AnswerApplyPayload, targets: QuestionOptionTarget[]) {
  const answerValue = judgementValueFromText(`${payload.answer || ''} ${(payload.matchedOptions || []).join(' ')}`);
  if (!answerValue) return [];

  const semantic = targets.filter((target) => judgementValueFromText(target.text) === answerValue);
  if (semantic.length > 0) return semantic.slice(0, 1);

  const qid = qidForPayload(payload);
  if (qid) {
    const values = answerValue === 'true'
      ? ['true', '1', 'Y', 'YES', 'T', 'right', 'correct']
      : ['false', '0', 'N', 'NO', 'F', 'wrong', 'incorrect'];
    for (const value of values) {
      const selector = `[qid="${cssEscape(qid)}"][data="${cssEscape(value)}"], [qid="${cssEscape(qid)}"][value="${cssEscape(value)}"], [questionid="${cssEscape(qid)}"][data="${cssEscape(value)}"]`;
      const element = document.querySelector(selector) as HTMLElement | null;
      if (element) return [optionTargetFromElement(element, answerValue === 'true' ? 0 : 1)];
    }
  }

  if (targets.length === 2) return [targets[answerValue === 'true' ? 0 : 1]];
  return [];
}

function answerOptionContainer(element: HTMLElement) {
  return (element.closest([
    '.answerBg',
    '.workTextWrap',
    '[qid][qtype]',
    '[questionid][qtype]',
    '[role="radio"]',
    '[role="checkbox"]',
    'label',
    'li'
  ].join(',')) as HTMLElement | null) || element;
}

function pickJudgementTargets(payload: AnswerApplyPayload, targets: QuestionOptionTarget[]) {
  const answerValue = parseJudgementValueStable(`${payload.answer || ''} ${(payload.matchedOptions || []).join(' ')}`);
  if (!answerValue) throw new Error('无法确定判断题答案，请手动核对。');

  const semantic = targets.filter((target) => judgementValueFromOptionTarget(target) === answerValue);
  if (semantic.length > 0) return semantic.slice(0, 1);

  const qid = qidForPayload(payload);
  if (qid) {
    const root = questionRootForPayload(payload);
    const values = answerValue === 'true'
      ? ['true', '1', 'Y', 'YES', 'T', 'right', 'correct', '\u6b63\u786e', '\u5bf9']
      : ['false', '0', 'N', 'NO', 'F', 'wrong', 'incorrect', '\u9519\u8bef', '\u9519'];
    for (const value of values) {
      const selector = [
        `[qid="${cssEscape(qid)}"][data="${cssEscape(value)}"]`,
        `[qid="${cssEscape(qid)}"][value="${cssEscape(value)}"]`,
        `[questionid="${cssEscape(qid)}"][data="${cssEscape(value)}"]`,
        `[qid="${cssEscape(qid)}"] .num_option[data="${cssEscape(value)}"]`,
        `[qid="${cssEscape(qid)}"] .num_option_dx[data="${cssEscape(value)}"]`,
        `.choice${cssEscape(qid)}[data="${cssEscape(value)}"]`,
        `.choice${cssEscape(qid)} .num_option[data="${cssEscape(value)}"]`,
        `.choice${cssEscape(qid)} .num_option_dx[data="${cssEscape(value)}"]`
      ].join(',');
      const element = (root.querySelector(selector) || document.querySelector(selector)) as HTMLElement | null;
      if (element) return [optionTargetFromElement(answerOptionContainer(element), answerValue === 'true' ? 0 : 1)];
    }
  }

  if (targets.length === 2) return [targets[answerValue === 'true' ? 0 : 1]];
  return [];
}

function qtypeForPayload(payload: AnswerApplyPayload) {
  const root = questionRootForPayload(payload);
  return root.getAttribute('qtype') || root.querySelector('[qtype]')?.getAttribute('qtype') || '';
}

function hasExplicitJudgementType(payload: AnswerApplyPayload) {
  const qtype = qtypeForPayload(payload);
  return payload.question?.type === 'judgement' || qtype === '3';
}

function isJudgementPayload(payload: AnswerApplyPayload, targets: QuestionOptionTarget[] = []) {
  if (hasExplicitJudgementType(payload)) return true;
  if (payload.question?.type === 'multiple' || isMultipleChoicePayload(payload)) return false;
  if (payload.question?.type === 'single' || qtypeForPayload(payload) === '0') return false;
  const meaningfulTargets = targets.filter((target) => target.value || target.text);
  if (meaningfulTargets.length !== 2) return false;
  const values = meaningfulTargets.map(judgementValueFromOptionTarget);
  return values.includes('true') && values.includes('false');
}

function isMultipleChoicePayload(payload: AnswerApplyPayload) {
  const qtype = qtypeForPayload(payload);
  return payload.question?.type === 'multiple' || qtype === '1' || qtype === '21';
}

function normalizeChoiceLabels(labels: string[], allowMultiple: boolean) {
  const unique = Array.from(new Set(labels
    .map((label) => String(label || '').normalize('NFKC').trim().toUpperCase())
    .filter((label) => /^[A-Z]$/.test(label))));
  return unique;
}

function labelsFromAnswerText(text: string, allowMultiple: boolean) {
  const value = String(text || '').normalize('NFKC').trim();
  const labels: string[] = [];
  // “紧凑字母串即答案标签”需要同时满足：
  // 1. 剥离“答案：”前缀后的原文本即全大写（AI 答“AC”是大写；“decade/facade/be”等英文单词通常小写或首字母大写，排除）；
  // 2. 多字母仅多选题可用（单选题不可能有“AC”答案）；
  // 避免英文短答案被拆成一串选项标签乱点
  const compactRaw = value
    .replace(/^\s*(?:答案|参考答案|正确答案|选项|选择)\s*[:：]?\s*/i, '')
    .replace(/\s+/g, '');
  const compact = /^[A-Z]{1,26}$/.test(compactRaw) && (compactRaw.length === 1 || allowMultiple)
    ? compactRaw
    : '';
  if (compact) {
    labels.push(...compact.split(''));
  } else {
    // 零宽断言边界：消费型边界会让“A、C”只提取到 A（分隔符被上一个匹配吃掉）
    labels.push(...Array.from(value.matchAll(/(?:(?<=答案)|(?<=选项)|(?<=选择)|(?<![A-Za-z]))([A-Z])(?![A-Za-z])/gi))
      .map((match) => match[1]));
  }
  return normalizeChoiceLabels(labels, allowMultiple);
}

function labelsFromPayload(payload: AnswerApplyPayload) {
  const allowMultiple = isMultipleChoicePayload(payload);
  const explicitLabels = normalizeChoiceLabels(payload.choiceLabels || [], allowMultiple);
  if (explicitLabels.length > 0) return explicitLabels;
  return labelsFromAnswerText(payload.answer || '', allowMultiple);
}

function answerValuesFromTargets(targets: QuestionOptionTarget[], allowMultiple: boolean) {
  const values = targets
    .map((target) => cleanText(target.value || target.label).toUpperCase())
    .filter(Boolean);
  const unique = Array.from(new Set(values));
  return allowMultiple ? unique.slice().sort() : unique.slice(0, 1);
}

function textScore(answer: string, option: string) {
  const answerValues = answerAliases(answer);
  const optionValues = answerAliases(option);
  let best = 0;
  for (const answerValue of answerValues) {
    for (const optionValue of optionValues) {
      if (!answerValue || !optionValue) continue;
      if (answerValue === optionValue) best = Math.max(best, 100);
      if (answerValue.includes(optionValue) || optionValue.includes(answerValue)) {
        best = Math.max(best, Math.min(answerValue.length, optionValue.length) / Math.max(answerValue.length, optionValue.length));
      }
      best = Math.max(best, compareTwoStrings(answerValue, optionValue));
    }
  }
  return best;
}

function pickAnswerTargets(payload: AnswerApplyPayload) {
  const question = payload.question;
  const scannedTargets = fallbackAnswerTargets(payload);
  const savedTargets = question?.optionTargets || [];
  const targets = [...scannedTargets, ...savedTargets]
    .filter((target, index, all) => all.findIndex((item) => `${item.label}:${item.text}:${item.selector || item.inputSelector || ''}` === `${target.label}:${target.text}:${target.selector || target.inputSelector || ''}`) === index)
    .sort((left, right) => Number(Boolean(right.inputSelector)) - Number(Boolean(left.inputSelector)));
  const judgementSelected = isJudgementPayload(payload, targets) ? pickJudgementTargets(payload, targets) : [];
  if (judgementSelected.length > 0) return judgementSelected;
  const labelSet = new Set(labelsFromPayload(payload));

  let selected: QuestionOptionTarget[] = [];
  if (labelSet.size > 0) {
    selected = Array.from(labelSet)
      .map((label) => optionTargetByLabel(payload, label))
      .filter(Boolean) as QuestionOptionTarget[];
  }
  if (selected.length === 0) {
    selected = targets.filter((target) => labelSet.has(target.label.normalize('NFKC').toUpperCase()));
  }
  if (selected.length === 0 && labelSet.size > 0 && targets.length > 0) {
    selected = Array.from(labelSet)
      .map((label) => targets[label.charCodeAt(0) - 65])
      .filter(Boolean) as QuestionOptionTarget[];
  }
  if (selected.length === 0) {
    const answerCandidates = answerPartsFromPayload(payload);
    const scored = targets
      .map((target) => ({
        target,
        score: Math.max(...answerCandidates.map((answer) => textScore(String(answer), target.text)), 0)
      }))
      .sort((left, right) => right.score - left.score);
    const best = scored[0];
    if (best && best.score >= 0.42) {
      // 多选题按答案片段数选取所有达阈值选项，避免多选退化成单选
      if (isMultipleChoicePayload(payload) && answerCandidates.length > 1) {
        const threshold = Math.max(0.42, best.score * 0.6);
        const picks = scored.filter((item) => item.score >= threshold);
        const wanted = Math.min(answerCandidates.length, picks.length);
        selected = picks.slice(0, Math.max(1, wanted)).map((item) => item.target);
      } else {
        selected = [best.target];
      }
    }
  }

  return selected;
}

function shouldRewritePageSelection(payload: AnswerApplyPayload, targets: QuestionOptionTarget[]) {
  if (isJudgementPayload(payload, targets)) return true;
  if (!targets.some((target) => target.selector || target.inputSelector || target.clickSelector)) return true;
  const requestedLabels = labelsFromPayload(payload);
  if (requestedLabels.length === 0) return true;
  const selectedLabels = targets.map((target) => target.label.normalize('NFKC').toUpperCase());
  return !requestedLabels.every((label) => selectedLabels.includes(label.toUpperCase()));
}

function answerPartsFromPayload(payload: AnswerApplyPayload) {
  return [
    payload.answer,
    ...(payload.matchedOptions || []),
    ...String(payload.answer || '').split(/[、,，;；\n/]+/g)
  ].map((item) => cleanText(item)).filter(Boolean);
}

function isFillQuestion(payload: AnswerApplyPayload) {
  const root = questionRootForPayload(payload);
  const hasFields = collectCompletionFields(root).length > 0;
  return payload.question?.type === 'completion' || payload.question?.type === 'essay' || (hasFields && extractOptionTargets(root).length === 0);
}

const COMPLETION_FIELD_SELECTOR = 'textarea, input[type="text"], input:not([type]), [contenteditable="true"]';

/**
 * UEditor and several Chaoxing pages put the actual editable body in a same-
 * origin iframe. querySelector on the question root cannot cross that frame,
 * so the old completion path incorrectly reported that no blank input existed.
 */
function collectCompletionFields(root: HTMLElement) {
  const fields: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const add = (element: HTMLElement | null) => {
    if (element && !seen.has(element)) {
      seen.add(element);
      fields.push(element);
    }
  };
  const scanDocument = (doc: Document) => {
    doc.querySelectorAll(COMPLETION_FIELD_SELECTOR).forEach((element) => add(element as HTMLElement));
    const body = doc.body;
    if (body && (body.isContentEditable || doc.designMode === 'on')) add(body);
    doc.querySelectorAll('iframe').forEach((frame) => {
      try {
        if (frame.contentDocument) scanDocument(frame.contentDocument);
      } catch {
        // Cross-origin editor frames cannot be inspected; retain the normal
        // DOM fallback for those pages.
      }
    });
  };
  root.querySelectorAll(COMPLETION_FIELD_SELECTOR).forEach((element) => add(element as HTMLElement));
  root.querySelectorAll('iframe').forEach((frame) => {
    try {
      if (frame.contentDocument) scanDocument(frame.contentDocument);
    } catch {
      // Ignore inaccessible frames.
    }
  });
  return fields.filter(isCompletionField);
}

function dispatchEditorInput(element: HTMLElement) {
  const EventCtor = element.ownerDocument.defaultView?.Event || Event;
  element.dispatchEvent(new EventCtor('input', { bubbles: true }));
  element.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

function formatRichTextAnswer(element: HTMLElement, value: string) {
  const doc = element.ownerDocument;
  const lines = String(value || '').replace(/\r\n?/g, '\n').split('\n');
  const ordered = lines.length > 0 && lines.every((line) => !line.trim() || /^\s*\d+[.、)]\s+/.test(line));
  const unordered = lines.length > 0 && lines.every((line) => !line.trim() || /^\s*[-*•·]\s+/.test(line));
  element.replaceChildren();

  if (ordered || unordered) {
    const list = doc.createElement(ordered ? 'ol' : 'ul');
    lines.filter((line) => line.trim()).forEach((line) => {
      const item = doc.createElement('li');
      item.textContent = line.replace(/^\s*(?:\d+[.、)]|[-*•·])\s+/, '');
      list.appendChild(item);
    });
    element.appendChild(list);
    return;
  }

  lines.forEach((line, index) => {
    const paragraph = doc.createElement('p');
    // Keep the requested two-character first-line indent as actual text so it
    // survives UEditor serialization and answer verification.
    paragraph.textContent = `${index === 0 && !/^[\s\u3000]/.test(line) ? '　　' : ''}${line}`;
    element.appendChild(paragraph);
  });
}

function fillElementValue(element: HTMLElement, value: string) {
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    // React 受控组件：只能用原型 native setter + input 事件。
    // 再写一次 element.value 会走 React 包装过的 setter 更新其 value tracker，
    // 随后 dispatchEvent(input) 被 React 判定为“值未变化”而不触发 onChange（DOM 显示已填但 state 未同步，提交还原）
    const nativeSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    if (nativeSetter) nativeSetter.call(element, value);
    else element.value = value;
  } else if (element.isContentEditable || element.ownerDocument.designMode === 'on') {
    formatRichTextAnswer(element, value);
  }
  dispatchEditorInput(element);
  const EventCtor = element.ownerDocument.defaultView?.Event || Event;
  element.dispatchEvent(new EventCtor('blur', { bubbles: true }));
}

function isCompletionField(element: HTMLElement) {
  if (element.closest(QUESTION_EDITOR_CHROME_SELECTOR)) return false;
  if (!isVisible(element)) return false;
  if (element instanceof HTMLInputElement) {
    const type = (element.getAttribute('type') || 'text').toLowerCase();
    if (['hidden', 'button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'password'].includes(type)) return false;
    const nameText = `${element.name || ''} ${element.id || ''} ${element.className || ''} ${element.placeholder || ''}`;
    if (/(search|keyword|captcha|verify|phone|mobile|email|username|password|token)/i.test(nameText)) return false;
  }
  const disabled = (element as HTMLInputElement | HTMLTextAreaElement).disabled || element.getAttribute('aria-disabled') === 'true';
  const readOnly = (element as HTMLInputElement | HTMLTextAreaElement).readOnly || element.getAttribute('readonly') !== null;
  return !disabled && !readOnly;
}

function cleanCompletionValue(rawValue: string) {
  let value = String(rawValue || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^(?:答案|参考答案|填空答案)\s*[:：]\s*/i, '')
    .replace(/\s*(?:解析|分析|说明)\s*[:：][\s\S]*$/i, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  // Remove transport-only blank lines while preserving meaningful leading
  // indentation (for example the required two-character paragraph indent).
  value = value.replace(/^\n+|\n+$/g, '').replace(/[ \t]+$/g, '');
  return value;
}

function completionValuesFromPayload(payload: AnswerApplyPayload, fieldCount = 1) {
  // A prose answer is one value. Semicolons, numbered paragraphs and words
  // such as "说明" belong to the answer, not to a list of separate blanks.
  if (fieldCount === 1 || payload.question?.type === 'essay') {
    const value = String(payload.answer || (payload.matchedOptions || []).join('\n')).replace(/\r\n?/g, '\n');
    return value.trim() ? [value] : [];
  }
  const raw = [
    payload.answer,
    ...(payload.matchedOptions || [])
  ].map((item) => cleanCompletionValue(item)).filter(Boolean).join('\n');
  // Web AI uses ## as the unambiguous blank separator. Do this before the
  // legacy numbered/comma parsing so punctuation and paragraph formatting in
  // an answer are preserved exactly as the user/model supplied them.
  const hashSeparated = raw
    // Only trim ASCII transport spaces around ##. Full-width spaces after a
    // separator can be intentional first-line indentation and must survive.
    .split(/[ \t]*##[ \t]*/g)
    .map((part) => cleanCompletionValue(part));
  if (hashSeparated.length > 1 && hashSeparated.some(Boolean)) return hashSeparated;
  // 空序号识别必须避开小数：
  // - “第1空: xxx / 1空 xxx”要求带“空/题”关键字；
  // - “1: xxx / 1、xxx”使用非点分隔符；
  // - “1. xxx”要求点号后跟空白（“1.5”小数点后紧跟数字，不匹配）
  const explicit = Array.from(raw.matchAll(/(?:第?\s*(\d+)\s*(?:空|题)|blank\s*(\d+))\s*[:：.、)]?\s*([^\n;；|]+)|(?:^|[\n;；|]\s*)(\d+)\s*[:：、)]\s*([^\n;；|]+)|(?:^|[\n;；|]\s*)(\d+)\.\s+([^\n;；|]+)/gi))
    .map((match) => cleanCompletionValue(match[3] || match[5] || match[7] || ''))
    .filter(Boolean);
  if (explicit.length > 0) return explicit;

  // 行首序号剥离同样避开小数：仅“第N空/题”、非点分隔符、或“N. ”（点后空白）才剥离
  const stripLeadingIndex = (part: string) => cleanCompletionValue(part)
    .replace(/^第?\d+\s*[空题]\s*[:：.、)]?\s*/, '')
    .replace(/^\d+\s*[:：、)]\s*/, '')
    .replace(/^\d+\.\s+/, '');
  const parts = raw
    .split(fieldCount > 1 ? /(?:\n|;|；|\|)/g : /(?:;|；|\|)/g)
    .map(stripLeadingIndex)
    .filter(Boolean);
  if (parts.length > 1) return parts;

  const commaParts = raw
    .split(/[,，、]/g)
    .map(stripLeadingIndex)
    .filter(Boolean);
  if (commaParts.length > 1 && commaParts.every((part) => part.length <= 40)) return commaParts;

  return [cleanCompletionValue(payload.answer || raw || '')].filter(Boolean);
}

function completionFieldValue(element: HTMLElement) {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.value;
  const doc = element.ownerDocument;
  const listText = Array.from(element.querySelectorAll('ol, ul')).map((list) => {
    const ordered = list.tagName.toLowerCase() === 'ol';
    return Array.from(list.querySelectorAll(':scope > li'))
      .map((item, index) => `${ordered ? `${index + 1}. ` : '• '}${item.textContent || ''}`)
      .join('\n');
  });
  if (listText.length > 0) return listText.join('\n');
  const paragraphs = Array.from(element.querySelectorAll(':scope > p'));
  if (paragraphs.length > 0) return paragraphs.map((paragraph) => paragraph.textContent || '').join('\n');
  return doc.body === element ? element.textContent || '' : element.textContent || '';
}

function completionFieldMatches(element: HTMLElement, expected: string) {
  const rich = !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement);
  const lines = String(expected || '').replace(/\r\n?/g, '\n').split('\n');
  const ordered = lines.length > 0 && lines.every((line) => !line.trim() || /^\s*\d+[.、)]\s+/.test(line));
  const unordered = lines.length > 0 && lines.every((line) => !line.trim() || /^\s*[-*•·]\s+/.test(line));
  const expectedValue = rich && ordered
    ? lines.filter((line) => line.trim()).map((line, index) => `${index + 1}. ${line.replace(/^\s*\d+[.、)]\s+/, '')}`).join('\n')
    : rich && unordered
      ? lines.filter((line) => line.trim()).map((line) => `• ${line.replace(/^\s*[-*•·]\s+/, '')}`).join('\n')
      : rich && !/^\s|\u3000/.test(expected)
        ? `　　${expected}`
        : expected;
  const actual = completionFieldValue(element);
  const normalizeLineEndings = (value: string) => String(value || '').replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ').split('\n').map(line => line.replace(/\u3000/g, '  ').replace(/[ \t]+$/g, '')).join('\n');
  if (!actual.trim() || !expectedValue.trim()) return false;
  if (normalizeLineEndings(actual) === normalizeLineEndings(expectedValue)) return true;
  return false;
}

function rewriteCompletionFields(fields: HTMLElement[], values: string[], sourceFields = fields) {
  fields.forEach((field) => {
    const index = sourceFields.indexOf(field);
    fillElementValue(field, values[index >= 0 ? index : 0] ?? values[0] ?? '');
  });
}

function syncCompletionAnswerWithPage(qid: string, values: string[]) {
  if (!qid) return;
  const value = values.join('|');
  // 页面钩子（setBlankAnswer/UE/answerContentChange）在隔离世界不可见，
  // 经页面上下文桥调用；桥不可用或页面无对应函数时仅靠 DOM/隐藏字段兜底
  void callPageHook({ kind: 'syncCompletion', qid, value }).then((result) => {
    if (result && !result.ok && result.detail) {
      reportWebviewError('webview:completion-page-sync-failed', {
        level: 'warn',
        message: '页面填空同步钩子执行失败，已保留可见输入框内容。',
        details: { qid, error: result.detail }
      });
    }
  });
}

function applyCompletionAnswer(payload: AnswerApplyPayload) {
  const root = questionRootForPayload(payload);
  const fields = collectCompletionFields(root);
  if (fields.length === 0) return { success: false, error: '未找到可填写的填空输入框。' };

  const values = completionValuesFromPayload(payload, fields.length);
  if (values.length === 0) return { success: false, error: '填空答案为空，未执行填入。' };
  rewriteCompletionFields(fields, values);

  const qid = qidForPayload(payload);
  if (qid) {
    const hiddenAnswer = root.querySelector(`#answer${cssEscape(qid)}`) as HTMLInputElement | null;
    if (hiddenAnswer) {
      hiddenAnswer.value = values.join('|');
      dispatchAnswerInput(hiddenAnswer, root);
    }
  }

  syncCompletionAnswerWithPage(qid, values);

  const failedFields = fields.filter((field, index) => {
    const expected = values[index] ?? values[0] ?? '';
    return !completionFieldMatches(field, expected);
  });
  if (failedFields.length > 0) {
    // Some controlled editors overwrite the first native setter call in the
    // next microtask. One bounded retry handles that race without touching the
    // surrounding answer-selection pipeline.
    rewriteCompletionFields(failedFields, values, fields);
    const stillFailed = fields.filter((field, index) => !completionFieldMatches(field, values[index] ?? values[0] ?? ''));
    if (stillFailed.length > 0) {
      return { success: false, error: `填空答案写入后校验失败：${stillFailed.length} 个输入框未保持目标值。`, values, retryable: true };
    }
  }

  const warning = fields.length > values.length ? `答案数量少于空格数量，已将第一个答案复用到剩余 ${fields.length - values.length} 个空。` : '';
  if (warning) {
    reportWebviewError('webview:completion-answer-count-mismatch', {
      level: 'warn',
      message: warning,
      details: { fieldCount: fields.length, valueCount: values.length, qid }
    });
  }

  return {
    success: true,
    message: warning || `已填入 ${Math.min(fields.length, values.length)} 个填空答案。`,
    values
  };
}

function applyAnswerDirectly(payload: AnswerApplyPayload, targets: QuestionOptionTarget[], clickSelected = true) {
  const answerText = `${payload.answer || ''} ${(payload.matchedOptions || []).join(' ')}`;
  const judgementValue = isJudgementPayload(payload, targets) ? parseJudgementValueStable(answerText) : null;

  const labels = judgementValue ? [] : (targets.length > 0 ? targets.map((target) => target.label.normalize('NFKC').toUpperCase()) : labelsFromPayload(payload));
  const qid = qidForPayload(payload);

  if (!qid || (!judgementValue && labels.length === 0)) {
    return false;
  }

  const root = questionRootForPayload(payload);
  const isJudgement = Boolean(judgementValue) || root.getAttribute('qtype') === '3' || Boolean(root.querySelector('[qtype="3"]'));
  for (const target of targets) for (const element of targetElementsFor(target)) assertAnswerActivation(element, root);
  for (const element of Array.from(root.querySelectorAll('.answerBg, .num_option, .num_option_dx, [role="radio"], [role="checkbox"]'))) assertAnswerActivation(element, root);
  // 判断题答案无法解析时不得用选项 labels（如 ['A','B']）兜底，
  // 否则隐藏答案字段会被写入“AB”并被持久化强制覆写页面值
  if (isJudgement && !judgementValue) {
    reportWebviewError('webview:judgement-answer-unresolved', {
      level: 'warn',
      message: '判断题答案无法解析为对/错，已跳过页面写入。',
      details: { qid, answer: payload.answer || '' }
    });
    return false;
  }
  const isMultiple = !isJudgement && (root.getAttribute('qtype') === '1' || Boolean(root.querySelector('[qtype="1"], [qtype="21"]')));
  const pageValues = !isJudgement && targets.length > 0
    ? answerValuesFromTargets(targets, isMultiple)
    : (isMultiple ? labels.slice().sort() : labels);
  const answer = isJudgement && judgementValue ? judgementValue : pageValues.join('');

  const hiddenAnswer = root.querySelector(`#answer${cssEscape(qid)}`) as HTMLInputElement | null;
  if (hiddenAnswer) {
    hiddenAnswer.value = answer;
    dispatchAnswerInput(hiddenAnswer, root);
  }

  rememberAppliedAnswer(qid, answer, labels);

  if (isJudgement) {
    reportWebviewError('webview:apply-answer-judgement', {
      level: 'info',
      message: `Applied judgement answer: ${answer}`,
      details: {
        qid,
        answer,
        hasHiddenAnswer: Boolean(hiddenAnswer),
        targets: targets.map((target) => ({
          label: target.label,
          value: target.value,
          text: target.text,
          selector: target.selector,
          inputSelector: target.inputSelector,
          clickSelector: target.clickSelector
        }))
      }
    });
  }

  const optionElements = uniqueElements(Array.from(root.querySelectorAll([
    `.choice${cssEscape(qid)}`,
    `[qid="${cssEscape(qid)}"]`,
    `[questionid="${cssEscape(qid)}"]`
  ].join(','))) as HTMLElement[]);
  const optionTargetElements = uniqueElements((payload.question?.optionTargets || targets)
    .flatMap((target) => optionElementsForTarget(target)));
  const allOptionElements = uniqueElements([...optionElements, ...optionTargetElements])
    .filter((element) => root.contains(element) && isSingleOptionElement(element));

  // 判断题特殊处理：优先使用 .answerBg 逻辑
  if (isJudgement) {
    const answerBgElements = Array.from(root.querySelectorAll('.answerBg')) as HTMLElement[];

    if (answerBgElements.length > 0) {
      for (const answerBg of answerBgElements) {
        const numOption = answerBg.querySelector('.num_option, .num_option_dx, [data]') as HTMLElement | null;
        if (!numOption) continue;

        const bgValue = judgementValueFromElement(answerBg);
        if (!bgValue) continue;

        const selected = bgValue === answer;
        const singleMarker = answerBg.querySelector('.num_option') as HTMLElement | null;
        const multiMarker = answerBg.querySelector('.num_option_dx') as HTMLElement | null;
        if (singleMarker) singleMarker.classList.toggle('check_answer', selected);
        if (multiMarker) multiMarker.classList.toggle('check_answer_dx', selected);
        answerBg.setAttribute('aria-checked', selected ? 'true' : 'false');

        if (selected && clickSelected) {
          answerBg.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
          clickAnswerElement(answerBg, root);
        }
      }

      // 页面数据模型同步钩子（loadAnswerSheet/answerContentChange）在隔离世界不可见，经页面桥调用
      void callPageHook({ kind: 'syncJudgement', qid, value: answer });
      return Boolean(hiddenAnswer || answerBgElements.length > 0);
    }
  }

  // 标准处理逻辑
  const isRadioGroup = !isMultiple;
  for (const option of allOptionElements) {
    const value = isJudgement ? judgementValueFromElement(option) : (option.getAttribute('data') || '').toUpperCase();
    const selected = isJudgement
      ? value === answer
      : targets.length > 0
        ? targets.some((target) => elementMatchesTarget(option, target))
        : labels.includes(String(value || '').toUpperCase());
    const input = option.matches('input[type="radio"], input[type="checkbox"]')
      ? option as HTMLInputElement
      : option.querySelector('input[type="radio"], input[type="checkbox"]') as HTMLInputElement | null;
    if (input) {
      // 仅对选中状态发生变化的 input 派发事件：
      // 部分平台在 radio change 处理器里直接“选中该项”，对未选中项广播 change 反而会选中错误项
      const changed = input.checked !== selected;
      input.checked = selected;
      if (selected) input.setAttribute('checked', 'checked');
      else input.removeAttribute('checked');
      if (changed && (!isRadioGroup || selected)) dispatchAnswerInput(input, root);
    }
    option.setAttribute('aria-checked', selected ? 'true' : 'false');
    option.setAttribute('aria-pressed', selected ? 'true' : 'false');
    const singleMarker = (option.matches('.num_option') ? option : option.querySelector('.num_option')) as HTMLElement | null;
    const multiMarker = (option.matches('.num_option_dx') ? option : option.querySelector('.num_option_dx')) as HTMLElement | null;
    if (singleMarker) singleMarker.classList.toggle('check_answer', selected && !isMultiple);
    if (multiMarker) multiMarker.classList.toggle('check_answer_dx', selected);
    // These site classes style the letter circle, never the entire option row.
    if (singleMarker !== option) option.classList.toggle('check_answer', false);
    if (multiMarker !== option) option.classList.toggle('check_answer_dx', false);
    if (selected && clickSelected) clickAnswerElement(option, root);
  }

  // 页面数据模型同步钩子经页面桥调用（隔离世界直接访问恒为 undefined）
  if (isJudgement) void callPageHook({ kind: 'syncJudgement', qid, value: answer });
  else void callPageHook({ kind: 'syncChoice', qid, values: labels });
  return Boolean(hiddenAnswer || allOptionElements.length > 0);
}

function ensureAppliedAnswerValue(payload: AnswerApplyPayload, targets: QuestionOptionTarget[]) {
  const answerText = `${payload.answer || ''} ${(payload.matchedOptions || []).join(' ')}`;
  const judgementValue = isJudgementPayload(payload, targets) ? parseJudgementValueStable(answerText) : null;
  const labels = judgementValue ? [] : (targets.length > 0 ? targets.map((target) => target.label.normalize('NFKC').toUpperCase()) : labelsFromPayload(payload));
  const pageValues = !judgementValue && targets.length > 0
    ? answerValuesFromTargets(targets, isMultipleChoicePayload(payload))
    : labels;
  const qid = qidForPayload(payload);
  if (!qid || (!judgementValue && pageValues.length === 0)) return true;

  const root = questionRootForPayload(payload);
  const isJudgement = Boolean(judgementValue) || root.getAttribute('qtype') === '3' || Boolean(root.querySelector('[qtype="3"]'));
  const isMultiple = !isJudgement && (root.getAttribute('qtype') === '1' || Boolean(root.querySelector('[qtype="1"], [qtype="21"]')));
  const expected = isJudgement && judgementValue ? judgementValue : (isMultiple ? pageValues.slice().sort() : pageValues).join('');
  const hiddenAnswer = root.querySelector(`#answer${cssEscape(qid)}`) as HTMLInputElement | null;
  if (!hiddenAnswer) {
    rememberAppliedAnswer(qid, expected, labels);
    return true;
  }

  if (hiddenAnswer.value !== expected) {
    const previous = hiddenAnswer.value;
    hiddenAnswer.value = expected;
    dispatchAnswerInput(hiddenAnswer, root);
    rememberAppliedAnswer(qid, expected, labels);
    reportWebviewError('webview:apply-answer-correct-hidden-value', {
      level: 'warn',
      message: `Corrected hidden answer value from ${previous || 'empty'} to ${expected}`,
      details: { qid, previous, expected, labels }
    });
  }

  return hiddenAnswer.value === expected;
}

function isSingleOptionElement(element: HTMLElement) {
  if (element.matches('.num_option, .num_option_dx, .answerBg, .workTextWrap, input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')) return true;
  if (element.querySelector('.num_option, .num_option_dx, input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')) {
    const nestedOptions = element.querySelectorAll('.answerBg, .workTextWrap, input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
    return nestedOptions.length <= 1;
  }
  return false;
}

function optionElementsForTarget(target: QuestionOptionTarget) {
  const matched = targetElementsFor(target);
  const candidates = uniqueElements(matched.flatMap((element) => [
    element,
    answerOptionContainer(element),
    nearestClickableOption(element),
    element.closest('label') as HTMLElement | null,
    element.closest('li') as HTMLElement | null
  ]));
  return candidates.filter((element) => isSingleOptionElement(element) && elementMatchesTarget(element, target));
}

function selectedInsideSingleOption(element: HTMLElement) {
  if (element.matches('input[type="radio"], input[type="checkbox"]')) {
    return (element as HTMLInputElement).checked;
  }
  const input = element.querySelector('input[type="radio"], input[type="checkbox"]') as HTMLInputElement | null;
  if (input?.checked) return true;
  if (element.getAttribute('aria-checked') === 'true' || element.getAttribute('aria-pressed') === 'true') return true;
  if (selectedClassHit(element)) return true;
  if (!isSingleOptionElement(element)) return false;
  return Array.from(element.querySelectorAll('.num_option, .num_option_dx, [role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"]'))
    .some((child) => selectedClassHit(child as HTMLElement) ||
      child.getAttribute('aria-checked') === 'true' ||
      child.getAttribute('aria-pressed') === 'true' ||
      ((child as HTMLInputElement).checked === true));
}

function isElementSelected(element: HTMLElement, target: QuestionOptionTarget) {
  const targetOptions = optionElementsForTarget(target);
  const probes = targetOptions.length > 0
    ? targetOptions
    : (isSingleOptionElement(element) && elementMatchesTarget(element, target) ? [element] : []);
  return probes.some(selectedInsideSingleOption);
}

function answerStateSignature(element: HTMLElement) {
  const root = element.closest('[qid], [questionid], .questionLi, .question, .question-item, li') as HTMLElement | null;
  const classState = Array.from((root || element).querySelectorAll('*'))
    .filter((child) => selectedClassHit(child as HTMLElement) || child.getAttribute('aria-checked') === 'true' || child.getAttribute('aria-pressed') === 'true')
    .map((child) => selectorFor(child))
    .slice(0, 10)
    .join('|');
  const checkedState = Array.from((root || element).querySelectorAll('input[type="radio"], input[type="checkbox"]'))
    .map((input) => `${selectorFor(input)}:${(input as HTMLInputElement).checked}`)
    .join('|');
  return `${classState}|${checkedState}`;
}

function optionValueFromElement(element: HTMLElement) {
  const marker = element.matches('.num_option, .num_option_dx, [data], [value]')
    ? element
    : element.querySelector('.num_option, .num_option_dx, [data], [value]');
  const input = element.matches('input[type="radio"], input[type="checkbox"]')
    ? element as HTMLInputElement
    : element.querySelector('input[type="radio"], input[type="checkbox"]') as HTMLInputElement | null;
  return cleanText(
    marker?.getAttribute('data') ||
    marker?.getAttribute('value') ||
    input?.value ||
    element.getAttribute('data') ||
    element.getAttribute('value') ||
    ''
  );
}

function targetMatchScore(element: HTMLElement, target: QuestionOptionTarget) {
  let score = 0;
  const value = optionValueFromElement(element);
  const targetValue = cleanText(target.value || '');
  if (targetValue && value && value.toUpperCase() === targetValue.toUpperCase()) score += 100;

  const text = cleanText(element.textContent || '');
  const targetText = cleanText(target.text || '');
  if (targetText) {
    if (text === targetText) score += 90;
    else if (normalizeText(text) === normalizeText(targetText)) score += 80;
    else if (text.includes(targetText) && text.length <= targetText.length + 30) score += 45;
  }

  const optionCount = element.querySelectorAll('.answerBg, .workTextWrap, input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]').length;
  if (optionCount > 1) score -= 80;
  return score;
}

function targetElementsFor(target: QuestionOptionTarget) {
  const selectors = [target.inputSelector, target.clickSelector, target.selector].filter(Boolean) as string[];
  return uniqueElements(selectors.flatMap((selector) => {
    try {
      return Array.from(document.querySelectorAll(selector)) as HTMLElement[];
    } catch {
      return [];
    }
  }));
}

function elementMatchesTarget(element: HTMLElement, target: QuestionOptionTarget) {
  const targetElements = targetElementsFor(target).filter(targetElement =>
    isSingleOptionElement(targetElement) &&
    targetElement.querySelectorAll('.num_option, .num_option_dx').length <= 1 &&
    targetElement.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]').length <= 1);
  if (targetElements.length > 0) return targetElements.some(targetElement =>
    targetElement === element || targetElement.contains(element) || element.contains(targetElement));
  const value = optionValueFromElement(element).toUpperCase();
  const targetValue = cleanText(target.value || (/^[A-Z]$/.test(value) ? target.label : '')).toUpperCase();
  if (value && targetValue && value !== 'ON' && targetValue !== 'ON') return value === targetValue;
  const elementText = normalizeText(element.textContent || '');
  const targetText = normalizeText(target.text || '');
  return Boolean(targetText && elementText && elementText === targetText);
}

function expandOptionLikeElements(element: HTMLElement) {
  const descendants = Array.from(element.querySelectorAll([
    '.answerBg',
    '.workTextWrap',
    'input[type="radio"]',
    'input[type="checkbox"]',
    '[role="radio"]',
    '[role="checkbox"]',
    '[data]'
  ].join(','))) as HTMLElement[];
  return descendants.length > 1 ? descendants : [];
}

function resolveAnswerClickCandidates(target: QuestionOptionTarget) {
  const selectors = [target.inputSelector, target.clickSelector, target.selector].filter(Boolean) as string[];
  const matchedElements = selectors.flatMap((selector) => {
    try {
      return Array.from(document.querySelectorAll(selector)) as HTMLElement[];
    } catch {
      return [];
    }
  });
  const baseElements = uniqueElements([
    ...matchedElements,
    ...matchedElements.flatMap(expandOptionLikeElements)
  ]).sort((left, right) => targetMatchScore(right, target) - targetMatchScore(left, target));
  const candidates: Array<HTMLElement | null | undefined> = [];
  for (const element of baseElements) {
    if (!element) continue;
    candidates.push(answerOptionContainer(element));
    candidates.push(nearestClickableOption(element));
    candidates.push(element);
    candidates.push(element.closest('label') as HTMLElement | null);
    candidates.push(element.closest('[role="radio"], [role="checkbox"]') as HTMLElement | null);
    candidates.push(element.closest('li') as HTMLElement | null);
    candidates.push(element.querySelector('input[type="radio"], input[type="checkbox"]') as HTMLElement | null);
    candidates.push(element.querySelector('.num_option, .num_option_dx, .radio, .radio-box, [role="radio"], [role="checkbox"]') as HTMLElement | null);
    candidates.push(element.parentElement);
    candidates.push(element.parentElement?.parentElement);
  }
  return uniqueElements(candidates).filter(isVisible).slice(0, 12);
}

async function clickAnswerTarget(target: QuestionOptionTarget, root?: HTMLElement) {
  if (!root) throw new UnsafeAnswerInteractionError('缺少本题根，已拒绝点击。');
  for (const element of targetElementsFor(target)) assertAnswerActivation(element, root);
  const candidates = resolveAnswerClickCandidates(target).filter(element => (!root || root.contains(element)) &&
    isSafeAnswerActivation(element, root));
  if (candidates.length === 0) throw new Error(`Option not found: ${target.text}`);

  const pageAny = window as any;
  for (const element of candidates) {
    assertAnswerActivation(element, root);
    if (isElementSelected(element, target)) return;
    const before = answerStateSignature(element);
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    await new Promise((resolve) => setTimeout(resolve, 220));
    assertAnswerActivation(element, root);
    const qtype = element.getAttribute('qtype') || element.closest('[qtype]')?.getAttribute('qtype') || '';
    const actionElement = answerOptionContainer(element);
    element.focus();
    clickAnswerElement(element, root);
    if (element instanceof HTMLInputElement) {
      element.checked = true;
      dispatchAnswerInput(element, root);
    }
    const afterClick = answerStateSignature(element);
    if (typeof pageAny.addMultipleChoice === 'function' && (qtype === '1' || qtype === '21') && afterClick === before) {
      assertAnswerActivation(actionElement, root);
      pageAny.addMultipleChoice(actionElement);
    } else if (typeof pageAny.addChoice === 'function' && (qtype === '0' || qtype === '3') && afterClick === before) {
      assertAnswerActivation(actionElement, root);
      pageAny.addChoice(actionElement);
    }
    await new Promise((resolve) => setTimeout(resolve, 260));
    if (isElementSelected(element, target) || answerStateSignature(element) !== before) return;
  }
  throw new Error(`Option matched but was not selected: ${target.label}. ${target.text}`);
}

async function applyAnswer(payload: AnswerApplyPayload) {
  const targets = pickAnswerTargets(payload);
  if (targets.length === 0) {
    return { success: false, error: '未能在当前页面匹配到答案选项。请检查题目选项是否被正确抓取。' };
  }

  try {
    for (const target of targets) await clickAnswerTarget(target);
    return {
      success: true,
      message: `已命中 ${targets.map((target) => target.label).join('、')} 选项。`,
      labels: targets.map((target) => target.label),
      options: targets.map((target) => target.text)
    };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

async function applyScopedAnswer(payload: AnswerApplyPayload) {
  const originalRoot = questionRootForPayload(payload);
  if (isFillQuestion(payload)) {
    return applyCompletionAnswer(payload);
  }

  const targets = pickAnswerTargets(payload);

  if (targets.length === 0) {
    if (applyAnswerDirectly(payload, [])) {
      if (!ensureAppliedAnswerValue(payload, [])) {
        return { success: false, error: '答案字段校验失败，页面提交值与目标答案不一致。' };
      }
      return { success: true, message: `已通过页面答案字段填入 ${labelsFromPayload(payload).join('、')} 选项。` };
    }
    const candidates = fallbackAnswerTargets(payload).slice(0, 8);
    return {
      success: false,
      error: `未能匹配答案选项。答案：${payload.answer || '空'}；选项：${candidates.map((item) => `${item.label}.${item.text}`).join(' | ') || '未抓到'}；qid：${qidForPayload(payload) || '无'}`
    };
  }

  try {
    for (const target of targets) {
      await clickAnswerTarget(target, originalRoot);
      if (questionRootForPayload(payload) !== originalRoot) throw new Error('本题在写入时已变化。');
    }
    applyAnswerDirectly(payload, targets, false);
    if (!ensureAppliedAnswerValue(payload, targets)) {
      return { success: false, error: '答案字段校验失败，页面提交值与目标答案不一致。' };
    }
    return {
      success: true,
      message: `已命中 ${targets.map((target) => target.label).join('、')} 选项。`,
      labels: targets.map((target) => target.label),
      options: targets.map((target) => target.text)
    };
  } catch (error: any) {
    const root = questionRootForPayload(payload);
    if (error instanceof UnsafeAnswerInteractionError) return { success: false, error: error.message };
    if (root !== originalRoot) return { success: false, error: '本题在写入时已变化。' };
    const uniqueTargets = targets.every(target => {
      const elements = targetElementsFor(target).filter(element => root.contains(element));
      const options = uniqueElements(elements.map(answerOptionContainer));
      return options.length === 1 && isSingleOptionElement(options[0]);
    });
    if ((isJudgementPayload(payload, targets) || uniqueTargets) && applyAnswerDirectly(payload, targets, false)) {
      if (!ensureAppliedAnswerValue(payload, targets)) {
        return { success: false, error: '答案字段校验失败，页面提交值与目标答案不一致。' };
      }
      return { success: true, message: `已通过页面答案字段填入 ${labelsFromPayload(payload).join('、')} 选项。` };
    }
    return { success: false, error: error.message };
  }
}

export async function applyAnswerV2(payload: AnswerApplyPayload) {
  try {
    const root = questionRootForPayload(payload);
    if (!isMultipleChoicePayload(payload) && !isFillQuestion(payload) && !isJudgementPayload(payload) && labelsFromPayload(payload).length > 1) throw new Error('单选题答案不唯一。');
    for (const target of payload.question?.optionTargets || []) {
      if (targetElementsFor(target).some(element => !root.contains(element))) throw new Error('选项定位不属于本题。');
    }
    if (!isFillQuestion(payload)) {
      for (const marker of Array.from(root.querySelectorAll('.num_option, .num_option_dx, [role="radio"], [role="checkbox"]'))) assertAnswerActivation(marker, root);
      for (const target of pickAnswerTargets(payload)) for (const element of targetElementsFor(target)) assertAnswerActivation(element, root);
    }
    const result = await applyScopedAnswer(payload);
    if (result.success && !isFillQuestion(payload) && !isJudgementPayload(payload)) {
      if (questionRootForPayload(payload) !== root) throw new Error('本题在写入时已变化。');
      const targets = pickAnswerTargets(payload);
      const options = Array.from(root.querySelectorAll<HTMLElement>('.answerBg, .workTextWrap, .num_option, .num_option_dx, input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')).filter(isSingleOptionElement);
      if (!targets.length || !options.length || targets.some(target => !optionElementsForTarget(target).filter(element => root.contains(element)).some(selectedInsideSingleOption)) ||
        options.some(element => selectedInsideSingleOption(element) !== targets.some(target => elementMatchesTarget(element, target)))) {
        throw new Error('可见选中状态与目标答案不一致。');
      }
      if (!ensureAppliedAnswerValue(payload, targets)) throw new Error('隐藏答案与目标答案不一致。');
    }
    return result;
  } catch (error) { return { success: false, error: (error as Error).message }; }
}
