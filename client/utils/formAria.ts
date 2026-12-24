export function initFormValidationAria(): () => void {
  const linkError = (el: HTMLElement, shown: boolean): void => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length > 0) {
      el.setAttribute('aria-describedby', ids.join(' '));
    } else {
      el.removeAttribute('aria-describedby');
    }
  };

  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.classList.add('visually-hidden');
  document.body.append(announcer);

  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let announcedField: HTMLElement | undefined;
  const flagged = new WeakSet<HTMLElement>();
  const announced = new WeakSet<HTMLElement>();
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirtyFallback = new WeakMap<HTMLElement, { interacted: boolean; blurred: boolean }>();

  const announceError = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const errorEl = document.getElementById(errorId);
    if (!errorEl) return;
    const labelText = el.labels?.[0]?.textContent?.trim() ?? '';
    const message = errorEl.textContent?.trim() ?? '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = labelText ? `${labelText}: ${message}` : message;
    }, 500);
  };

  const syncAria = (target: EventTarget | null, announce = false): void => {
    if (
      !(target instanceof HTMLInputElement) &&
      !(target instanceof HTMLSelectElement) &&
      !(target instanceof HTMLTextAreaElement)
    ) {
      return;
    }

    const isInvalid = supportsUserInvalid
      ? target.matches(':user-invalid')
      : target.classList.contains('user-invalid-fallback');

    if (isInvalid) {
      if (announce && !announced.has(target)) {
        announceError(target);
        announced.add(target);
      }
      target.setAttribute('aria-invalid', 'true');
      linkError(target, true);
      flagged.add(target);
    } else if (flagged.has(target) || target.getAttribute('aria-invalid') !== 'true') {
      target.setAttribute('aria-invalid', 'false');
      linkError(target, false);
      flagged.delete(target);
      announced.delete(target);
      if (announcedField === target) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  const onBlur = (event: FocusEvent): void => {
    const target = event.target;
    if (
      !supportsUserInvalid &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement)
    ) {
      const state = dirtyFallback.get(target) ?? { interacted: false, blurred: false };
      state.blurred = true;
      dirtyFallback.set(target, state);
      if (state.interacted) {
        target.classList.toggle('user-invalid-fallback', !target.validity.valid);
      }
    }
    syncAria(target, true);
  };

  const onInput = (event: Event): void => {
    const target = event.target;
    if (
      !supportsUserInvalid &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement)
    ) {
      const state = dirtyFallback.get(target) ?? { interacted: false, blurred: false };
      state.interacted = true;
      dirtyFallback.set(target, state);
      if (state.blurred) {
        target.classList.toggle('user-invalid-fallback', !target.validity.valid);
      }
    }
    if (target instanceof HTMLElement && target.hasAttribute('aria-invalid')) {
      syncAria(target);
    }
  };

  const onChange = (event: Event): void => {
    syncAria(event.target, true);
  };

  const onInvalid = (event: Event): void => {
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement
    ) {
      if (!supportsUserInvalid) {
        dirtyFallback.set(target, { interacted: true, blurred: true });
        target.classList.add('user-invalid-fallback');
      }
      announced.add(target);
      syncAria(target);
    }
  };

  const onReset = (event: Event): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    setTimeout(() => {
      for (const el of Array.from(form.elements)) {
        if (el instanceof HTMLElement) {
          el.classList.remove('user-invalid-fallback');
          dirtyFallback.delete(el);
          syncAria(el);
        }
      }
    });
  };

  document.addEventListener('blur', onBlur, true);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange, true);
  document.addEventListener('invalid', onInvalid, true);
  document.addEventListener('reset', onReset, true);

  return () => {
    clearTimeout(announceTimer);
    document.removeEventListener('blur', onBlur, true);
    document.removeEventListener('input', onInput);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('invalid', onInvalid, true);
    document.removeEventListener('reset', onReset, true);
    announcer.remove();
  };
}
