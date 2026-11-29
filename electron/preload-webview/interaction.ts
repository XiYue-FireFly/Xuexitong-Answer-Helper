type ClickPoint = { bubbles: boolean; cancelable: boolean; view: Window; clientX: number; clientY: number };

/** Notify page click listeners without granting arbitrary HTML form activation.
 * A generic click Event has no MouseEvent activation behavior. After listeners
 * return (even stopImmediatePropagation), validate again and perform only the
 * harmless radio/checkbox or label default. Do not pre-cancel the event: page
 * listeners see defaultPrevented=false and may cancel safe selection normally. */
function dispatchAnswerClick(element: HTMLElement, point: ClickPoint, verify: () => void) {
  verify();
  const doc = element.ownerDocument, scope = doc.defaultView || window;
  const activation = element.closest('input, button, label, a, area, select, textarea, summary') as HTMLElement | null;
  const input = activation?.tagName.toLowerCase() === 'input' ? activation as HTMLInputElement : null;
  const selects = Boolean(input && !input.disabled && ['radio', 'checkbox'].includes(input.type));
  const group = input?.type === 'radio' && input.name ? Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    .filter(peer => peer.name === input.name && peer.form === input.form && peer.getRootNode() === input.getRootNode()) : input ? [input] : [];
  const previous = group.map(peer => ({ peer, checked: peer.checked }));
  const indeterminate = input?.indeterminate;
  const checkedSetter = Object.getOwnPropertyDescriptor(scope.HTMLInputElement.prototype, 'checked')!.set!;
  const setChecked = (peer: HTMLInputElement, checked: boolean) => checkedSetter.call(peer, checked);
  const restore = () => {
    previous.forEach(({ peer }) => setChecked(peer, false));
    previous.forEach(({ peer, checked }) => { if (checked) setChecked(peer, true); });
    if (input && indeterminate !== undefined) input.indeterminate = indeterminate;
  };
  const changed = selects && (input!.type === 'checkbox' || !input!.checked);
  if (selects) {
    setChecked(input!, input!.type === 'checkbox' ? !input!.checked : true);
    if (input!.type === 'checkbox') input!.indeterminate = false;
  }
  const event = new scope.Event('click', { bubbles: true, cancelable: true, composed: true });
  // Preserve coordinate/modifier data consumed by normal DOM/framework handlers.
  Object.defineProperties(event, Object.fromEntries(Object.entries({ view: scope, detail: 0,
    clientX: point.clientX, clientY: point.clientY, screenX: 0, screenY: 0,
    button: 0, buttons: 0, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
    relatedTarget: null, getModifierState: () => false }).map(([key, value]) => [key, { value }])));
  try {
    verify();
    element.dispatchEvent(event);
    verify();
    if (event.defaultPrevented) { if (selects) restore(); return; }
    if (selects && changed) {
      verify(); input!.dispatchEvent(new scope.Event('input', { bubbles: true, composed: true }));
      verify(); input!.dispatchEvent(new scope.Event('change', { bubbles: true }));
    } else if (activation?.tagName.toLowerCase() === 'label') {
      const label = activation as HTMLLabelElement;
      const control = label.control;
      if (control && !control.matches(':disabled')) {
        verify();
        dispatchAnswerClick(control, point, verify);
      }
    }
  } catch (error) { if (selects) restore(); throw error; }
}

export function dispatchUserClick(element: HTMLElement, beforeDispatch?: () => void) {
  const pageAny = window as any;
  pageAny.__studyPilotApplyingAnswerUntil = Math.max(
    Number(pageAny.__studyPilotApplyingAnswerUntil || 0),
    Date.now() + 800
  );
  try {
    const rect = element.getBoundingClientRect();
    const clientX = Math.max(0, rect.left + rect.width / 2);
    const clientY = Math.max(0, rect.top + rect.height / 2);
    const base = { bubbles: true, cancelable: true, view: window, clientX, clientY };
    const pointerBase = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const dispatch = (event: Event) => { beforeDispatch?.(); element.dispatchEvent(event); };
    if (typeof PointerEvent !== 'undefined') {
      dispatch(new PointerEvent('pointerover', pointerBase));
      dispatch(new PointerEvent('pointerenter', pointerBase));
    }
    dispatch(new MouseEvent('mouseover', base));
    dispatch(new MouseEvent('mouseenter', base));
    if (typeof PointerEvent !== 'undefined') dispatch(new PointerEvent('pointerdown', pointerBase));
    dispatch(new MouseEvent('mousedown', base));
    if (typeof PointerEvent !== 'undefined') dispatch(new PointerEvent('pointerup', pointerBase));
    dispatch(new MouseEvent('mouseup', base));
    if (beforeDispatch) dispatchAnswerClick(element, base, beforeDispatch);
    else dispatch(new MouseEvent('click', base));
    dispatch(new Event('change', { bubbles: true }));
  } finally {
    pageAny.__studyPilotApplyingAnswerUntil = Math.max(
      Number(pageAny.__studyPilotApplyingAnswerUntil || 0),
      Date.now() + 500
    );
  }
}
