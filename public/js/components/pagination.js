// pagination.js — Shared Jump-to pagination bar for Students, Pending & Overdue, Batches, and Payment History (Youth & Kids).
import { scrollElementBelowTopbar } from '../utils/dom-scroll.js?v=1.8.205';

export const PAGINATION_PAGE_SIZE = 10;

let jumpInputSeq = 0;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('en-IN');
}

/**
 * Renders the shared pagination bar into `container`.
 * Shows ONLY when `totalItems > pageSize` (default `pageSize = 10`).
 * Layout:
 *   LEFT:   "Showing 21–30 of 1,000"
 *   MIDDLE: "Jump to [ 3 ] of 100"
 *   RIGHT:  Previous and Next round icon buttons
 * Automatically scrolls to the top of the table container when the user changes page.
 */
export function renderPagination(container, opts) {
  if (!container) return;
  const o = opts || {};
  const pageSize = Math.max(1, Math.trunc(Number(o.pageSize) || PAGINATION_PAGE_SIZE));
  const totalItems = Math.max(0, Math.trunc(Number(o.totalItems) || 0));
  const onPageChange = typeof o.onPageChange === 'function' ? o.onPageChange : () => {};

  container.innerHTML = '';

  if (totalItems <= pageSize) {
    container.hidden = true;
    container.classList.remove('has-pagination');
    return;
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(Number(o.page) || 1)));
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, totalItems);

  container.hidden = false;
  container.classList.add('has-pagination');

  const bar = el('div', 'pgn-bar');
  bar.setAttribute('role', 'navigation');
  bar.setAttribute('aria-label', 'Table pagination');

  // LEFT: Showing X–Y of N
  const summary = el('div', 'pgn-summary', `Showing ${fmtNum(from)}\u2013${fmtNum(to)} of ${fmtNum(totalItems)}`);
  bar.appendChild(summary);

  function resolveScrollTarget() {
    if (typeof o.scrollTarget === 'function') return o.scrollTarget();
    if (o.scrollTarget && o.scrollTarget.nodeType === 1) return o.scrollTarget;
    if (typeof o.scrollTarget === 'string' && typeof document !== 'undefined') return document.querySelector(o.scrollTarget);
    return (typeof container.closest === 'function' ? container.closest('.adm-table-card, .lp-card, .sk-table-card') : null) || container.parentElement || container.parentNode;
  }

  function goToPage(nextPage) {
    const targetPage = Math.min(totalPages, Math.max(1, Math.trunc(Number(nextPage) || 1)));
    if (targetPage === page) return;
    onPageChange(targetPage);
    const scrollEl = resolveScrollTarget();
    if (scrollEl) {
      scrollElementBelowTopbar(scrollEl, { extraGap: 16, behavior: 'smooth' });
    }
  }

  // MIDDLE: Jump to [ P ] of T
  const jump = el('div', 'pgn-jump');
  const inpId = 'pgn-jump-input-' + (++jumpInputSeq);
  const lbl = el('label', 'pgn-jump-label', 'Jump to');
  lbl.setAttribute('for', inpId);

  const inp = el('input', 'pgn-jump-input');
  inp.id = inpId;
  inp.type = 'number';
  inp.min = '1';
  inp.max = String(totalPages);
  inp.step = '1';
  inp.inputMode = 'numeric';
  inp.value = String(page);
  inp.setAttribute('aria-label', `Page number of ${fmtNum(totalPages)}`);

  const ofSpan = el('span', 'pgn-jump-of', `of ${fmtNum(totalPages)}`);
  jump.append(lbl, inp, ofSpan);
  bar.appendChild(jump);

  let jumpHandled = false;
  function commitJump() {
    if (jumpHandled || inp.isConnected === false) return;
    const raw = String(inp.value ?? '').trim();
    let parsed;
    if (!raw || inp.validity?.badInput) {
      parsed = 1;
    } else {
      const n = Number(raw);
      parsed = Number.isFinite(n) ? Math.trunc(n) : 1;
    }
    const clamped = Math.min(totalPages, Math.max(1, parsed));
    inp.value = String(clamped);
    if (clamped !== page) {
      jumpHandled = true;
      goToPage(clamped);
    }
  }

  inp.addEventListener('focus', () => {
    try { inp.select(); } catch (_) {}
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitJump();
    }
  });
  inp.addEventListener('change', commitJump);
  inp.addEventListener('blur', commitJump);

  // RIGHT: Previous and Next round icon buttons
  const arrows = el('div', 'pgn-arrows');
  const prevBtn = el('button', 'pgn-arrow pgn-prev');
  prevBtn.type = 'button';
  prevBtn.disabled = page <= 1;
  prevBtn.setAttribute('aria-label', 'Previous page');
  prevBtn.title = 'Previous page';
  const prevIc = el('i');
  prevIc.setAttribute('data-lucide', 'chevron-left');
  prevBtn.appendChild(prevIc);
  prevBtn.addEventListener('click', () => {
    if (page > 1) goToPage(page - 1);
  });

  const nextBtn = el('button', 'pgn-arrow pgn-next');
  nextBtn.type = 'button';
  nextBtn.disabled = page >= totalPages;
  nextBtn.setAttribute('aria-label', 'Next page');
  nextBtn.title = 'Next page';
  const nextIc = el('i');
  nextIc.setAttribute('data-lucide', 'chevron-right');
  nextBtn.appendChild(nextIc);
  nextBtn.addEventListener('click', () => {
    if (page < totalPages) goToPage(page + 1);
  });

  arrows.append(prevBtn, nextBtn);
  bar.appendChild(arrows);
  container.appendChild(bar);

  if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
    lucide.createIcons();
  }
}
