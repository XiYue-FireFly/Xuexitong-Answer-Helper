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
    dispatch(new MouseEvent('click', base));
    dispatch(new Event('change', { bubbles: true }));
  } finally {
    pageAny.__studyPilotApplyingAnswerUntil = Math.max(
      Number(pageAny.__studyPilotApplyingAnswerUntil || 0),
      Date.now() + 500
    );
  }
}
