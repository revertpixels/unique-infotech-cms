// dom-scroll.js — Shared sticky-topbar-aware smooth scroll and focus helpers.

let pendingRafA = 0;
let pendingRafB = 0;
let skipNextRouteResetScroll = false;

/**
 * Prevents the router's post-mount scroll reset from undoing an explicit scroll
 * requested during page mount (e.g. #/students?new=1 or #/school-fees?student=...).
 */
export function markRouteScrollHandled() {
  skipNextRouteResetScroll = true;
}

/**
 * Returns true once if a mounted page already scrolled the viewport intentionally.
 */
export function consumeRouteScrollHandled() {
  const skipped = skipNextRouteResetScroll;
  skipNextRouteResetScroll = false;
  return skipped;
}

/**
 * Cancels any pending two-frame smooth scroll scheduled by scrollElementBelowTopbar.
 */
export function cancelPendingScroll() {
  if (pendingRafA) cancelAnimationFrame(pendingRafA);
  if (pendingRafB) cancelAnimationFrame(pendingRafB);
  pendingRafA = 0;
  pendingRafB = 0;
}

/**
 * Computes the sticky topbar offset so target sections never land hidden underneath it.
 */
export function getTopbarScrollOffset(extraGap = 16) {
  if (typeof document === 'undefined') return extraGap;
  const topbar = document.querySelector('.topbar');
  const height = topbar ? Math.ceil(topbar.getBoundingClientRect().height) : 64;
  return Math.max(0, height) + extraGap;
}

/**
 * Focuses the first input field without letting browser native focus jump past the topbar.
 */
export function focusFirstFormField(el) {
  if (!el || typeof el.focus !== 'function' || el.disabled) return;
  try {
    el.focus({ preventScroll: true });
  } catch (_) {
    try { el.focus(); } catch (__) {}
  }
}

/**
 * Smoothly scrolls window so `el`'s top sits cleanly below the sticky topbar
 * on both desktop and mobile viewports.
 */
export function scrollElementBelowTopbar(el, { extraGap = 16, behavior = 'smooth', onComplete } = {}) {
  if (!el || typeof window === 'undefined') return;
  cancelPendingScroll();
  pendingRafA = requestAnimationFrame(() => {
    pendingRafA = 0;
    pendingRafB = requestAnimationFrame(() => {
      pendingRafB = 0;
      if (!el.isConnected) return;
      const offset = getTopbarScrollOffset(extraGap);
      const scrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
      const rect = el.getBoundingClientRect();
      const targetY = Math.max(0, Math.round(scrollY + rect.top - offset));
      window.scrollTo({ top: targetY, behavior });
      if (typeof onComplete === 'function') onComplete(targetY);
    });
  });
}

/**
 * Scales fixed 794px A4 receipt pages smoothly to fit narrow viewports on screen
 * without changing layout metrics on desktop (>= 794px stage width), print output,
 * or offscreen PDF exports. Returns a cleanup function for page unmount.
 */
export function setupReceiptResponsiveScale(stageEl, pageSelector) {
  if (!stageEl || typeof window === 'undefined') return () => {};
  const A4_WIDTH = 794;
  let rafId = 0;

  const ensureBoxes = () => {
    const pages = Array.from(stageEl.querySelectorAll(pageSelector));
    pages.forEach((p) => {
      if (p.parentElement && p.parentElement.classList.contains('rcpt-scale-box')) return;
      const box = document.createElement('div');
      box.className = 'rcpt-scale-box';
      p.parentNode.insertBefore(box, p);
      box.appendChild(p);
    });
    return pages;
  };

  const resetScale = () => {
    const pages = Array.from(stageEl.querySelectorAll(pageSelector));
    pages.forEach((p) => {
      p.style.transform = '';
      p.style.transformOrigin = '';
      p.style.margin = '';
      const box = p.parentElement;
      if (box && box.classList.contains('rcpt-scale-box')) {
        box.style.width = '';
        box.style.height = '';
        box.style.margin = '';
        box.style.overflow = '';
      }
    });
  };

  const applyScale = () => {
    if (!stageEl.isConnected) return;
    const pages = ensureBoxes();
    if (!pages.length) return;

    const cs = getComputedStyle(stageEl);
    const padX = parseFloat(cs.paddingLeft || '0') + parseFloat(cs.paddingRight || '0');
    const avail = Math.max(200, stageEl.clientWidth - padX - 4);
    const scale = Math.min(1, avail / A4_WIDTH);

    if (scale >= 0.999) {
      resetScale();
      return;
    }

    pages.forEach((p) => {
      const box = p.parentElement;
      if (!box || !box.classList.contains('rcpt-scale-box')) return;
      const natW = p.offsetWidth || A4_WIDTH;
      const natH = p.offsetHeight || 1122;
      box.style.width = `${Math.floor(natW * scale)}px`;
      box.style.height = `${Math.ceil(natH * scale)}px`;
      box.style.margin = '0 auto 14px';
      box.style.overflow = 'hidden';
      p.style.transform = `scale(${scale})`;
      p.style.transformOrigin = 'top left';
      p.style.margin = '0';
    });
  };

  const scheduleApply = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      applyScale();
    });
  };

  applyScale();
  scheduleApply();

  let ro = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(scheduleApply);
    ro.observe(stageEl);
  }
  const onResize = () => scheduleApply();
  const onBeforePrint = () => resetScale();
  const onAfterPrint = () => scheduleApply();
  window.addEventListener('resize', onResize);
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrint);

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (ro) ro.disconnect();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrint);
  };
}
