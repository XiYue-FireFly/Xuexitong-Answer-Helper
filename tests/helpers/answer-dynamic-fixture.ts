export type DynamicCase = { id: string; phase?: 'capture' | 'target' | 'bubble'; mutation?: string; stop?: 'propagation' | 'immediate'; safe?: 'button' | 'radio' | 'checkbox' | 'label' | 'div' | 'span'; cancel?: boolean; event?: 'click' | 'mousedown' };
export const DYNAMIC_ANSWER_CASES: DynamicCase[] = [];
for (const phase of ['capture', 'target', 'bubble'] as const) for (const mutation of ['submit', 'reset', 'missing', 'invalid']) for (const stop of [undefined, 'propagation', 'immediate'] as const) {
  DYNAMIC_ANSWER_CASES.push({ id: `${phase}-${mutation}-${stop || 'open'}`, phase, mutation, stop });
}
for (const phase of ['capture', 'target', 'bubble'] as const) for (const mutation of ['label-submit', 'label-reset', 'input-submit', 'input-reset', 'form-submit', 'form-reset']) {
  DYNAMIC_ANSWER_CASES.push({ id: `${phase}-${mutation}-immediate`, phase, mutation, stop: 'immediate' });
}
DYNAMIC_ANSWER_CASES.push({ id: 'mousedown-submit', phase: 'target', mutation: 'submit', event: 'mousedown' });
for (const safe of ['button', 'radio', 'checkbox', 'label', 'div', 'span'] as const) for (const stop of [undefined, 'propagation', 'immediate'] as const) {
  DYNAMIC_ANSWER_CASES.push({ id: `safe-${safe}-${stop || 'open'}`, safe, stop });
}
for (const safe of ['radio', 'checkbox', 'label'] as const) DYNAMIC_ANSWER_CASES.push({ id: `cancel-${safe}`, safe, cancel: true });

/** Runs only on owned synthetic pages; native default listeners count before
 * preventing submission so a rejected function cannot hide an activation. */
export function prepareDynamicAnswerCase(scenario: DynamicCase) {
  const marker = '<span id="optA" class="num_option" data="A" qid="1234">A</span>. Apple';
  let option = `<button id="control" type="button">${marker}</button>`;
  if (scenario.mutation?.startsWith('label-') || scenario.safe === 'label') option = `<label id="label" for="radio">${marker}</label><input id="radio" type="radio" name="choice" value="A" qid="1234">`;
  if (scenario.mutation?.startsWith('input-') || scenario.safe === 'radio' || scenario.safe === 'checkbox') option = `<label>A. Apple<input id="optA" type="${scenario.safe === 'checkbox' ? 'checkbox' : 'radio'}" name="choice" value="A" data="A" qid="1234" class="num_option"></label>`;
  if (scenario.safe === 'div') option = `<div class="answerBg" data="A" qid="1234">${marker}</div>`;
  if (scenario.safe === 'span') option = marker;
  document.body.innerHTML = `<form id="outside" action="/submit-sink"><input id="sentinel" value="keep"></form><form id="form" action="/submit-sink"><section id="q" qid="1234" qtype="0"><input id="answer1234" type="hidden">${option}<div id="optB" class="answerBg" data="B" qid="1234"><span class="num_option" data="B">B</span>. Banana</div></section></form><input id="external-submit" type="submit" form="outside"><input id="external-reset" type="reset" form="outside">`;
  const record = { submit: 0, reset: 0, directSubmit: 0, callbacks: [] as { defaultPrevented: boolean; checked?: boolean; target: string; type: string }[], input: 0, change: 0 };
  (window as any).qDynamic = record;
  for (const form of Array.from(document.forms)) {
    form.addEventListener('submit', event => { record.submit++; event.preventDefault(); });
    form.addEventListener('reset', event => { record.reset++; event.preventDefault(); });
  }
  HTMLFormElement.prototype.submit = HTMLFormElement.prototype.requestSubmit = () => { record.directSubmit++; };
  const target = document.querySelector('#optA')!;
  const listenAt = scenario.phase === 'capture' ? document.querySelector('#q')! : scenario.phase === 'bubble' ? document.querySelector('#form')! : scenario.mutation?.startsWith('label-') ? document.querySelector('#label')! : target;
  listenAt.addEventListener(scenario.event || 'click', event => {
    const input = target.matches('input') ? target as HTMLInputElement : document.querySelector<HTMLInputElement>('#radio');
    record.callbacks.push({ defaultPrevented: event.defaultPrevented, checked: input?.checked, target: (event.target as Element).id, type: event.type });
    // Check this before the mutation, just as a framework consumer might.
    if (event.defaultPrevented) return;
    if (scenario.stop === 'propagation') event.stopPropagation();
    if (scenario.stop === 'immediate') event.stopImmediatePropagation();
    const control = document.querySelector<HTMLButtonElement>('#control');
    if (scenario.mutation === 'missing') control!.removeAttribute('type');
    else if (scenario.mutation === 'invalid') control!.setAttribute('type', 'invalid');
    else if (scenario.mutation === 'submit' || scenario.mutation === 'reset') control!.type = scenario.mutation;
    else if (scenario.mutation?.startsWith('label-')) document.querySelector('#label')!.setAttribute('for', 'external-' + scenario.mutation.slice(6));
    else if (scenario.mutation?.startsWith('input-')) (target as HTMLInputElement).type = scenario.mutation.slice(6);
    else if (scenario.mutation?.startsWith('form-')) { control!.setAttribute('form', 'outside'); control!.type = scenario.mutation.slice(5) as 'submit' | 'reset'; }
    if (scenario.cancel) event.preventDefault();
  }, { capture: scenario.phase === 'capture', once: true });
  const input = target.matches('input') ? target : document.querySelector('#radio');
  input?.addEventListener('input', () => record.input++);
  input?.addEventListener('change', () => record.change++);
  return { targetId: 'optA', record };
}
