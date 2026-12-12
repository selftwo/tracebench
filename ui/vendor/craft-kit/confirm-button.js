/* @craft-kit/primitives v0.3 — In-place armed destructive confirmation (Anomaly ConfirmButton) */

export function createConfirmButton({
  container = null,
  label = 'Delete',
  armedLabel = 'Confirm delete',
  armDurationMs = 4000,
  tone = 'danger',
  className = '',
  disabled = false,
  onConfirm,
  onArm,
  onDisarm,
} = {}) {
  let state = 'idle';
  let timer = null;
  let element = null;
  let textEl = null;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function syncDom() {
    if (!element) return;
    element.setAttribute('data-confirm-state', state);
    element.setAttribute('aria-pressed', state === 'armed' ? 'true' : 'false');
    element.style.setProperty('--ck-arm-ms', `${armDurationMs}ms`);
    if (textEl) {
      textEl.textContent = state === 'armed' ? armedLabel : label;
    }
  }

  function disarm(reason = 'manual') {
    if (state !== 'armed') return false;
    clearTimer();
    state = 'idle';
    syncDom();
    if (typeof onDisarm === 'function') {
      onDisarm(reason);
    }
    return true;
  }

  function arm() {
    if (disabled) return false;
    clearTimer();
    state = 'armed';
    syncDom();
    if (typeof onArm === 'function') {
      onArm();
    }
    if (Number.isFinite(armDurationMs) && armDurationMs > 0) {
      timer = setTimeout(() => {
        timer = null;
        disarm('timeout');
      }, armDurationMs);
    }
    return true;
  }

  function click() {
    if (disabled) return state;
    if (state === 'armed') {
      clearTimer();
      state = 'idle';
      syncDom();
      if (typeof onConfirm === 'function') {
        onConfirm();
      }
      return 'confirmed';
    }
    arm();
    return state;
  }

  function handleKeydown(event) {
    if (event.key === 'Escape' && state === 'armed') {
      event.preventDefault();
      event.stopPropagation();
      disarm('escape');
    }
  }

  function handleBlur() {
    if (state === 'armed') {
      disarm('blur');
    }
  }

  if (typeof document !== 'undefined') {
    element = document.createElement('button');
    element.type = 'button';
    element.className = ['btn', 'ck-confirm-btn', tone === 'danger' ? 'btn-danger' : '', className]
      .filter(Boolean)
      .join(' ');
    element.disabled = Boolean(disabled);
    element.setAttribute('data-confirm-state', state);
    element.setAttribute('data-tone', tone);
    element.setAttribute('aria-live', 'polite');
    element.style.setProperty('--ck-arm-ms', `${armDurationMs}ms`);

    const progress = document.createElement('span');
    progress.className = 'ck-confirm-progress';
    progress.setAttribute('aria-hidden', 'true');

    textEl = document.createElement('span');
    textEl.className = 'ck-confirm-label';
    textEl.textContent = label;

    element.append(progress, textEl);
    element.addEventListener('click', click);
    element.addEventListener('keydown', handleKeydown);
    element.addEventListener('blur', handleBlur);

    if (container && typeof container.appendChild === 'function') {
      container.appendChild(element);
    }
  }

  return {
    element,
    getState: () => state,
    isArmed: () => state === 'armed',
    arm,
    disarm,
    click,
    setDisabled(nextDisabled) {
      disabled = Boolean(nextDisabled);
      if (disabled) disarm('disabled');
      if (element) element.disabled = disabled;
    },
    destroy() {
      clearTimer();
      if (element) {
        element.removeEventListener('click', click);
        element.removeEventListener('keydown', handleKeydown);
        element.removeEventListener('blur', handleBlur);
        if (element.parentNode) {
          element.parentNode.removeChild(element);
        }
      }
      element = null;
      textEl = null;
    },
  };
}
