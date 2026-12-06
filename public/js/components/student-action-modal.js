// Shared modal UI helpers for all Student 3-dot action pop-ups (Youth + Unique Kids).
// Matches Payment pop-up width/header, enforces unified Title Case subtitle, exact field/row spacing,
// 6px semantic alerts & hints, full-width min-88px textareas, and permanently pinned modal footer.
import { openPopup } from './modal.js?v=1.8.221';
import { formatPersonName } from '../utils/formatter.js?v=1.8.221';

function elMk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * Formats "<Student Name in Title Case> • <Student ID> • <Course/Level> · <Batch>"
 * so CSS can truncate ONLY the course/level segment with an ellipsis while keeping
 * Student Name, Student ID, and Batch visible (and exposing the full string in `title`).
 */
export function formatStudentActionSubtitle(student, { courseName = '', batchName = '' } = {}) {
  const s = student || {};
  const namePart = formatPersonName(s.name || '') || 'Student';
  const idPart = String(s.studentId || '').trim();
  const cPart = String(courseName || s.courseLevelName || s.courseName || s.courseCode || '').trim();
  const bPart = String(batchName || s.batchName || '').trim();
  const headFixed = [namePart, idPart].filter(Boolean).join(' • ');

  if (cPart && bPart) {
    const leftPrefix = headFixed ? `${headFixed} • ` : '';
    const rightSuffix = ` · ${bPart}`;
    return { leftPrefix, courseText: cPart, rightSuffix, fullText: `${leftPrefix}${cPart}${rightSuffix}` };
  }
  if (cPart) {
    const leftPrefix = headFixed ? `${headFixed} • ` : '';
    return { leftPrefix, courseText: cPart, rightSuffix: '', fullText: `${leftPrefix}${cPart}` };
  }
  if (bPart) {
    const full = headFixed ? `${headFixed} · ${bPart}` : bPart;
    return { leftPrefix: full, courseText: '', rightSuffix: '', fullText: full };
  }
  return { leftPrefix: headFixed || 'Student', courseText: '', rightSuffix: '', fullText: headFixed || 'Student' };
}

export function setModalStudentSubtitle(subEl, student, opts = {}) {
  if (!subEl) return;
  const parts = formatStudentActionSubtitle(student, opts);
  subEl.classList.add('sm-sub');
  subEl.setAttribute('title', parts.fullText);
  subEl.textContent = '';

  if (parts.leftPrefix) {
    subEl.appendChild(elMk('span', 'sm-sub-fixed', parts.leftPrefix));
  }
  if (parts.courseText) {
    const cSpan = elMk('span', 'sm-sub-course', parts.courseText);
    cSpan.setAttribute('title', parts.fullText);
    subEl.appendChild(cSpan);
  }
  if (parts.rightSuffix) {
    subEl.appendChild(elMk('span', 'sm-sub-fixed', parts.rightSuffix));
  }
}

export function openStudentActionModal({
  title = '',
  subtitle = '',
  student = null,
  courseName = '',
  batchName = '',
  icon = '',
  tone = 'default',
  onClose,
  saving
} = {}) {
  const usePlainSub = !student && subtitle;
  const popup = openPopup({
    title,
    subtitle: usePlainSub ? subtitle : ' ',
    icon,
    tone,
    wide: true,
    modalClass: 'sm-modal',
    onClose,
    saving
  });

  if (student && popup.subEl) {
    setModalStudentSubtitle(popup.subEl, student, { courseName, batchName });
  } else if (usePlainSub && popup.subEl) {
    popup.subEl.setAttribute('title', subtitle);
  }

  const form = elMk('div', 'sm-form');
  popup.container.appendChild(form);

  function refreshIcons() {
    if (typeof lucide !== 'undefined') lucide.createIcons({ nodes: [popup.box] });
  }

  function setStudentSubtitle(nextStudent, nextOpts = {}) {
    if (!popup.subEl) return;
    if (nextStudent) {
      setModalStudentSubtitle(popup.subEl, nextStudent, nextOpts);
    } else if (subtitle) {
      popup.subEl.classList.remove('sm-sub');
      popup.subEl.textContent = subtitle;
      popup.subEl.setAttribute('title', subtitle);
    }
  }

  return {
    ...popup,
    form,
    refreshIcons,
    setStudentSubtitle
  };
}

export function smAlert(html, { tone = 'warning', icon = '' } = {}) {
  const ic = icon || (tone === 'danger' ? 'alert-octagon' : (tone === 'info' ? 'info' : (tone === 'success' ? 'check-circle' : 'alert-triangle')));
  const box = elMk('div', `sm-alert pk-alert ${tone}`);
  box.setAttribute('role', 'status');
  const iconEl = document.createElement('i');
  iconEl.setAttribute('data-lucide', ic);
  const msg = elMk('div', 'sm-alert-text');
  msg.innerHTML = html;
  box.append(iconEl, msg);
  return box;
}

export function smSummaryBar(html) {
  const wrap = elMk('div', 'sm-summary-bar');
  const inner = elMk('div', 'sm-summary-bar-text');
  inner.innerHTML = html;
  wrap.appendChild(inner);
  return wrap;
}

export function smSummaryGrid(rows = []) {
  const grid = elMk('div', 'sm-summary-grid pk-info-grid-3');
  rows.forEach(([label, value, valCls]) => {
    const it = elMk('div', 'pk-info-item');
    it.appendChild(elMk('div', 'pk-info-label', label));
    it.appendChild(elMk('div', valCls || 'pk-info-val', String(value ?? '-')));
    grid.appendChild(it);
  });
  return grid;
}

export function smHelp(text = '', { tone = 'muted', extraClass = '' } = {}) {
  const cls = ['ui-help', 'sm-help', tone, extraClass].filter(Boolean).join(' ');
  return elMk('div', cls, text);
}

export function smNote(text = '', { tone = 'info', icon = '' } = {}) {
  const ic = icon || (tone === 'warning' ? 'alert-triangle' : (tone === 'danger' ? 'alert-octagon' : (tone === 'success' ? 'check-circle' : 'info')));
  const box = elMk('div', `sm-note-box ${tone}`);
  const iEl = document.createElement('i');
  iEl.setAttribute('data-lucide', ic);
  const sp = elMk('span', null, text);
  box.append(iEl, sp);
  return box;
}

export function smField(label, controlEl, { required = false, help = '', helpTone = 'muted', helpEl = null, extraClass = '' } = {}) {
  const w = elMk('div', ['ui-field', 'sm-field', extraClass].filter(Boolean).join(' '));
  const lr = elMk('div', 'ui-label-row');
  const lab = elMk('label', null, label);
  if (required) {
    lab.appendChild(elMk('em', null, '*'));
  }
  lr.appendChild(lab);
  w.append(lr, controlEl);
  if (helpEl) {
    w.appendChild(helpEl);
  } else if (help) {
    w.appendChild(smHelp(help, { tone: helpTone }));
  }
  return w;
}

export function smFieldRow(f1, f2) {
  const row = elMk('div', 'sm-row-2');
  row.append(f1, f2);
  return row;
}

export function smTextarea(placeholder = '') {
  const wrap = elMk('div', 'ui-input-wrap top');
  const ic = document.createElement('i');
  ic.setAttribute('data-lucide', 'file-text');
  const ta = document.createElement('textarea');
  ta.className = 'ui-input';
  ta.rows = 3;
  if (placeholder) ta.placeholder = placeholder;
  wrap.append(ic, ta);
  return { wrap, textarea: ta };
}

export function smTypeConfirm(targetId) {
  const wrap = elMk('div', 'ui-input-wrap');
  const ic = document.createElement('i');
  ic.setAttribute('data-lucide', 'key-round');
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'ui-input pk-confirm-id';
  inp.placeholder = targetId || '';
  inp.autocomplete = 'off';
  inp.addEventListener('input', () => {
    if (inp.value.trim() === String(targetId || '')) {
      inp.classList.add('matched');
    } else {
      inp.classList.remove('matched');
    }
  });
  wrap.append(ic, inp);
  return { wrap, input: inp };
}

export function smCheck(text) {
  const lab = elMk('label', 'sm-check-row pk-check-row');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  const sp = elMk('span', null, text);
  lab.append(cb, sp);
  return { lab, cb };
}

export function smButtons(popup, label, { icon = '', tone = 'default' } = {}) {
  const prevFoot = popup.box.querySelector(':scope > .adm-view-foot.sm-foot');
  if (prevFoot) prevFoot.remove();

  const foot = elMk('div', 'adm-view-foot sm-foot');
  const cancelBtn = elMk('button', 'ui-btn ghost', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => popup.close());

  const btnTone = tone === 'danger' ? 'danger' : (tone === 'success' ? 'success' : 'primary');
  const okBtn = elMk('button', 'ui-btn ' + btnTone);
  okBtn.type = 'button';
  okBtn.disabled = true;
  const originalHtml = icon ? `<i data-lucide="${icon}"></i><span>${label}</span>` : `<span>${label}</span>`;
  okBtn.innerHTML = originalHtml;

  foot.append(cancelBtn, okBtn);
  popup.box.appendChild(foot);
  if (typeof lucide !== 'undefined') lucide.createIcons({ nodes: [popup.box] });

  function setSaving(isSaving) {
    if (isSaving) {
      okBtn.disabled = true;
      cancelBtn.disabled = true;
      okBtn.innerHTML = '<i data-lucide="loader-2" class="spin"></i><span>Saving...</span>';
      if (typeof lucide !== 'undefined') lucide.createIcons({ nodes: [foot] });
    } else {
      okBtn.innerHTML = originalHtml;
      cancelBtn.disabled = false;
      if (typeof lucide !== 'undefined') lucide.createIcons({ nodes: [foot] });
    }
  }

  return { cancelBtn, okBtn, foot, setSaving };
}
