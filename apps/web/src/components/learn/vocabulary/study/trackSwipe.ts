const SWIPE_DISTANCE = 80;

export function trackSwipe(
  element: HTMLElement,
  onRate: (rating: 'KNOWN' | 'UNKNOWN') => void
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let start: { x: number; y: number; id?: number } | null = null;

  function clearPreview() {
    delete element.dataset.direction;
    delete element.dataset.dragProgress;
  }

  function reset() {
    start = null;
    clearPreview();
  }

  function interactive(target: EventTarget | null) {
    return (
      target instanceof Element &&
      target.closest('button, input, textarea, select, a, [data-swipe-ignore]')
    );
  }

  function move(x: number, y: number) {
    if (!start) return false;
    const dx = x - start.x;
    const dy = Math.abs(y - start.y);
    if (Math.max(Math.abs(dx), dy) < 10) {
      clearPreview();
      return false;
    }
    if (Math.abs(dx) <= dy * 1.5) {
      reset();
      return false;
    }
    const direction = dx > 0 ? 'right' : 'left';
    const progress = String(Math.min(1, Math.abs(dx) / SWIPE_DISTANCE));
    if (element.dataset.direction !== direction) element.dataset.direction = direction;
    if (element.dataset.dragProgress !== progress) element.dataset.dragProgress = progress;
    return true;
  }

  function down(event: PointerEvent) {
    if (event.isPrimary === false || event.button !== 0 || interactive(event.target)) {
      reset();
      return;
    }
    // Capture the release even if the pointer moves beyond the card's edge.
    if (event.isTrusted) element.setPointerCapture?.(event.pointerId);
    start = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function release(event: PointerEvent) {
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = Math.abs(event.clientY - start.y);
    reset();
    if (Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > dy * 1.5)
      onRate(dx > 0 ? 'KNOWN' : 'UNKNOWN');
  }

  // Only pointerup commits a rating. Touch events keep horizontal drags out of
  // browser navigation while leaving vertical scrolling and pinch zoom alone.
  function touchStart(event: TouchEvent) {
    if (event.touches.length !== 1 || interactive(event.target)) {
      reset();
      return;
    }
    const point = event.touches[0]!;
    start = { id: start?.id, x: point.clientX, y: point.clientY };
  }

  function touchMove(event: TouchEvent) {
    if (event.touches.length !== 1) {
      reset();
      return;
    }
    const point = event.touches[0]!;
    if (move(point.clientX, point.clientY) && event.cancelable) event.preventDefault();
  }

  // A second finger may land outside the card.
  element.ownerDocument.addEventListener(
    'pointerdown',
    (event) => {
      if (start && event.pointerId !== start.id) reset();
    },
    { capture: true, signal }
  );
  element.addEventListener('pointerdown', down, { signal });
  element.addEventListener(
    'pointermove',
    (event) => {
      if (start?.id === event.pointerId) move(event.clientX, event.clientY);
    },
    { signal }
  );
  element.addEventListener('pointerup', release, { signal });
  element.addEventListener('pointercancel', reset, { signal });
  element.addEventListener('lostpointercapture', reset, { signal });
  element.addEventListener('touchstart', touchStart, { passive: true, signal });
  element.addEventListener('touchmove', touchMove, { passive: false, signal });
  element.addEventListener('touchcancel', reset, { signal });
  element.addEventListener(
    'touchend',
    () => {
      if (start?.id === undefined) reset();
    },
    { signal }
  );
  return () => {
    controller.abort();
    reset();
  };
}
