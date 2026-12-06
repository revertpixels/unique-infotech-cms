// payment-popup.js — Single Shared Payment Popup for Student Profile and Pay Fees
import { auth } from '../config/firebase-config.js';
import { openPopup } from './modal.js?v=1.8.224';
import { createSelect } from './ui-select.js?v=1.8.224';
import { formatINR, formatDateIN } from '../utils/formatter.js?v=1.8.224';
import { formatCourseOption } from '../utils/entity-labels.js?v=1.8.224';
import { todayISO } from '../utils/session-rules.js?v=1.8.224';
import { getCachedSessions, loadSessions } from '../core/sessions.js?v=1.8.224';
import { getRoleTitle, resolveUserDisplay } from '../services/user-directory.service.js?v=1.8.224';
import { showToast } from './toast.js?v=1.8.224';
import { playPaymentSuccessSound } from '../utils/sound.js?v=1.8.224';
import {
  recordPayment,
  recordAdmissionWithPayment,
  fetchStudentPayments,
  calculateLateFee,
  isInstallmentPaid,
  isAdmissionFeePaid,
  isMaterialFeePaid,
  canCollectExamFee
} from '../services/payment.service.js?v=1.8.224';
import {
  computeLateFee,
  formatShortMonthYear,
  fetchOpenKidsBillsForStudent,
  recordKidsBillPayment,
  recordKidsAllBillsPayment,
  formatExtraItemTypeLabel,
  normalizeExtraItems,
  sumExtraItemsTotal
} from '../utils/school-billing.js?v=1.8.224';

function formatDateTime(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '-';
  const day = String(dt.getDate()).padStart(2, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[dt.getMonth()];
  const year = dt.getFullYear();
  let hours = dt.getHours();
  const minutes = String(dt.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${day} ${month} ${year}, ${hours}:${minutes} ${ampm}`;
}

/**
 * Redesigned "Payment recorded" modal dialog with Open receipt, Print, Done actions.
 */
export function promptOpenReceipt({
  studentDocId,
  paymentId,
  receiptNo,
  student,
  forText,
  amount,
  lateFee,
  extraItems = [],
  extraItemsTotal = 0,
  totalPaid,
  mode,
  txnId,
  date,
  from = 'pay-fees'
}) {
  const prevFocus = document.activeElement;

  const back = document.createElement('div');
  back.className = 'ui-modal-back pf-success-back';

  const modal = document.createElement('div');
  modal.className = 'ui-modal pf-success-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    back.remove();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (_) {}
    }
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  back.addEventListener('click', (e) => {
    if (e.target === back) close();
  });
  document.addEventListener('keydown', onKey);

  // Close X button in top right
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pf-success-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.innerHTML = '<i data-lucide="x"></i>';
  closeBtn.onclick = () => close();

  // Green check icon with subtle emerald halo
  const iconWrap = document.createElement('div');
  iconWrap.className = 'pf-success-icon-wrap';
  iconWrap.innerHTML = '<i data-lucide="check"></i>';

  const title = document.createElement('h3');
  title.className = 'pf-success-title';
  title.textContent = 'Payment Recorded!';

  const subtitle = document.createElement('p');
  subtitle.className = 'pf-success-subtitle';
  subtitle.textContent = 'Receipt generated & student ledger updated.';

  // Summary box
  const summary = document.createElement('div');
  summary.className = 'pf-success-summary';

  function addRow(label, valueHtml) {
    const row = document.createElement('div');
    row.className = 'pf-success-row';
    const lbl = document.createElement('span');
    lbl.className = 'pf-success-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'pf-success-val';
    val.innerHTML = valueHtml;
    row.append(lbl, val);
    summary.appendChild(row);
  }

  const stName = student?.name || 'Student';
  const stId = student?.studentId || '';
  const modeVal = (mode || 'Cash').toUpperCase();
  const modeClass = (mode || 'cash').toLowerCase();

  // Receipt No with monospace badge
  addRow(
    'Receipt No.',
    `<span style="font-family:monospace; font-weight:700; color:#3730A3; background:#EEF2FF; border:1px solid #E0E7FF; padding:2px 8px; border-radius:6px; font-size:12px;">${receiptNo || '—'}</span>`
  );

  // Student name and ID
  addRow(
    'Student',
    `<span class="font-semibold">${stName}</span>${stId ? ` <span style="font-weight:400; color:var(--text-mute, #64748b); font-size:12px;">(${stId})</span>` : ''}`
  );

  // For / Fee Head
  addRow('Fee Head', forText || 'Fee payment');

  // Scheduled amount
  addRow('Amount', `<span class="font-semibold">${formatINR(amount)}</span>`);

  // Extra items (if any — Kids monthly bills only)
  const cleanExtraSummary = normalizeExtraItems(extraItems);
  const extraSumVal = Number(extraItemsTotal || sumExtraItemsTotal(cleanExtraSummary));
  if (cleanExtraSummary.length) {
    const itemsHtml = cleanExtraSummary
      .map((it) => `<div style="font-size:12px;">${escapePopupHtml(formatExtraItemTypeLabel(it.type))} — ${escapePopupHtml(it.name)}: <strong>${formatINR(it.amount)}</strong></div>`)
      .join('');
    addRow(`Extra Items (${cleanExtraSummary.length})`, `<div>${itemsHtml}${cleanExtraSummary.length > 1 ? `<div style="font-size:12px; margin-top:2px;">Subtotal: <strong>${formatINR(extraSumVal)}</strong></div>` : ''}</div>`);
  }

  // Late fee (if any)
  if (lateFee > 0) {
    addRow('Late Fee', `<span style="color:var(--danger, #dc2626); font-weight:600;">+ ${formatINR(lateFee)}</span>`);
  }

  // Payment Mode
  addRow(
    'Payment Mode',
    `<span class="la-mode ${modeClass}">${modeVal}</span>${txnId ? ` <span style="font-size:11.5px; color:var(--text-mute, #64748b); font-family:monospace;">(${txnId})</span>` : ''}`
  );

  // Date & Time
  addRow('Date & Time', `<span style="color:var(--text-mute, #64748b); font-size:12px;">${formatDateTime(date || new Date())}</span>`);

  // Divider
  const divider = document.createElement('div');
  divider.style.borderTop = '1px dashed var(--border, #cbd5e1)';
  divider.style.margin = '4px 0 2px';
  summary.appendChild(divider);

  // Total Paid
  const totalRow = document.createElement('div');
  totalRow.className = 'pf-success-row is-total-row';
  totalRow.style.alignItems = 'baseline';
  const totalLbl = document.createElement('span');
  totalLbl.className = 'pf-success-label';
  totalLbl.style.fontSize = '14px';
  totalLbl.style.fontWeight = '700';
  totalLbl.style.color = 'var(--text, #0f172a)';
  totalLbl.textContent = 'Total Paid';
  const totalVal = document.createElement('span');
  totalVal.className = 'pf-success-val is-total';
  totalVal.style.fontSize = '18px';
  totalVal.style.fontWeight = '800';
  totalVal.style.color = 'var(--success, #16a34a)';
  totalVal.textContent = formatINR(totalPaid);
  totalRow.append(totalLbl, totalVal);
  summary.appendChild(totalRow);

  // Actions
  const actions = document.createElement('div');
  actions.className = 'pf-success-actions';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'ui-btn primary';
  openBtn.style.flex = '1.2';
  openBtn.innerHTML = '<i data-lucide="receipt"></i><span>Open Receipt</span>';
  openBtn.onclick = () => {
    close();
    if (from === 'school-admissions') {
      location.hash = `#/school-admissions/${studentDocId}/receipt`;
    } else if (from === 'admissions') {
      location.hash = `#/admissions/${studentDocId}/receipt`;
    } else {
      location.hash = `#/payments/${studentDocId}/${paymentId}/receipt?from=${from}`;
    }
  };

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.className = 'ui-btn ghost';
  printBtn.style.flex = '0.9';
  printBtn.innerHTML = '<i data-lucide="printer"></i><span>Print</span>';
  printBtn.onclick = () => {
    close();
    if (from === 'school-admissions') {
      location.hash = `#/school-admissions/${studentDocId}/receipt?print=1`;
    } else if (from === 'admissions') {
      location.hash = `#/admissions/${studentDocId}/receipt?print=1`;
    } else {
      location.hash = `#/payments/${studentDocId}/${paymentId}/receipt?from=${from}&print=1`;
    }
  };

  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'ui-btn ghost';
  doneBtn.style.flex = '0.8';
  doneBtn.textContent = 'Done';
  doneBtn.onclick = () => {
    close();
  };

  actions.append(openBtn, printBtn, doneBtn);

  modal.append(closeBtn, iconWrap, title, subtitle, summary, actions);
  back.appendChild(modal);
  document.body.appendChild(back);

  if (typeof lucide !== 'undefined') lucide.createIcons();
  openBtn.focus();
}

function escapePopupHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Shared New Admission success modal for BOTH Youth Centre and Unique Kids
 * (Paid and No-payment). Always opens above the already-rendered receipt / slip preview.
 */
export function promptAdmissionSuccess({
  ctx = 'youth',
  studentDocId,
  studentId = '',
  studentName = 'Student',
  courseName = '',
  feeHeadLabel = '',
  receiptNo = '',
  amount = 0,
  mode = 'cash',
  txnId = '',
  isNoPayment = false,
  noPaymentReasonLabel = '',
  monthlyFee = 0,
  firstMonthlyMonthLabel = '',
  date = new Date()
}) {
  const prevFocus = document.activeElement;
  const back = document.createElement('div');
  back.className = 'ui-modal-back pf-success-back';

  const modal = document.createElement('div');
  modal.className = 'ui-modal pf-success-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    back.remove();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (_) {}
    }
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  back.addEventListener('click', (e) => {
    if (e.target === back) close();
  });
  document.addEventListener('keydown', onKey);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pf-success-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.innerHTML = '<i data-lucide="x"></i>';
  closeBtn.onclick = () => close();

  const iconWrap = document.createElement('div');
  iconWrap.className = 'pf-success-icon-wrap is-animated';
  iconWrap.innerHTML = '<i data-lucide="check"></i>';

  const title = document.createElement('h3');
  title.className = 'pf-success-title';
  title.textContent = 'Admission Successful!';

  const subtitle = document.createElement('p');
  subtitle.className = 'pf-success-subtitle';
  subtitle.textContent = isNoPayment
    ? 'Admission recorded & admission slip ready in the background.'
    : 'Admission recorded & receipt preview ready in the background.';

  const summary = document.createElement('div');
  summary.className = 'pf-success-summary';

  function addRow(label, valueHtml) {
    const row = document.createElement('div');
    row.className = 'pf-success-row';
    const lbl = document.createElement('span');
    lbl.className = 'pf-success-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'pf-success-val';
    val.innerHTML = valueHtml;
    row.append(lbl, val);
    summary.appendChild(row);
  }

  addRow(
    isNoPayment ? 'Slip No.' : 'Receipt No.',
    `<span style="font-family:monospace; font-weight:700; color:#3730A3; background:#EEF2FF; border:1px solid #E0E7FF; padding:2px 8px; border-radius:6px; font-size:12px;">${escapePopupHtml(receiptNo || '—')}</span>`
  );
  addRow(
    'Student',
    `<span class="font-semibold">${escapePopupHtml(studentName || 'Student')}</span>${studentId ? ` <span style="font-weight:400; color:var(--text-mute, #64748b); font-size:12px;">(${escapePopupHtml(studentId)})</span>` : ''}`
  );

  if (ctx === 'school') {
    const lvlDisplay = formatCourseOption({ name: courseName }, '') || feeHeadLabel || 'Unique Kids';
    addRow('Level', escapePopupHtml(isNoPayment ? lvlDisplay : (feeHeadLabel ? `${lvlDisplay} (${feeHeadLabel})` : lvlDisplay)));
  } else {
    const headDisplay = [feeHeadLabel || 'Admission Fee', formatCourseOption({ name: courseName }, '')].filter(Boolean).join(' · ');
    addRow('Fee Head', escapePopupHtml(headDisplay));
  }

  if (isNoPayment) {
    addRow(
      'Amount',
      `<span style="display:inline-block;background:#FFF7ED;border:1px dashed #FB923C;color:#C2410C;padding:2px 9px;border-radius:9px;font-size:12px;font-weight:600;">&#8377;0 (No payment) &ndash; ${escapePopupHtml(noPaymentReasonLabel || 'Exempt')}</span>`
    );
    addRow(
      'Monthly',
      `Monthly ${formatINR(Number(monthlyFee || 0))}${firstMonthlyMonthLabel ? ` from <strong>${escapePopupHtml(firstMonthlyMonthLabel)}</strong>` : ''}`
    );
  } else {
    addRow(
      'Amount Paid',
      `<span class="font-semibold" style="color:var(--success,#16a34a); font-size:15px; font-weight:700;">${formatINR(amount)}</span>`
    );
    const modeVal = (mode || 'Cash').toUpperCase();
    const modeClass = (mode || 'cash').toLowerCase();
    addRow(
      'Payment Mode',
      `<span class="la-mode ${escapePopupHtml(modeClass)}">${escapePopupHtml(modeVal)}</span>${txnId ? ` <span style="font-size:11.5px; color:var(--text-mute, #64748b); font-family:monospace;">(${escapePopupHtml(txnId)})</span>` : ''}`
    );
  }

  addRow(
    'Date',
    `<span style="color:var(--text-mute, #64748b); font-size:12px;">${formatDateTime(date || new Date())}</span>`
  );

  const actions = document.createElement('div');
  actions.className = 'pf-success-actions';

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.className = 'ui-btn primary';
  printBtn.style.flex = '1.15';
  printBtn.innerHTML = `<i data-lucide="printer"></i><span>${isNoPayment ? 'Print slip' : 'Print receipt'}</span>`;
  printBtn.onclick = async () => {
    close();
    const sheetSel = ctx === 'school' ? '#uk-sheet .uk-page' : '#ar-sheet .ar-page';
    const loaderSel = ctx === 'school' ? '#uk-loading' : '#ar-loading';
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const sheetReady = document.querySelector(sheetSel);
      const loader = document.querySelector(loaderSel);
      if (sheetReady && (!loader || loader.hidden)) break;
      await new Promise((r) => setTimeout(r, 60));
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const printTrigger = document.getElementById(ctx === 'school' ? 'uk-print' : 'ar-print') || document.getElementById('mpr-print');
    if (printTrigger) printTrigger.click();
    else window.print();
  };

  const anotherBtn = document.createElement('button');
  anotherBtn.type = 'button';
  anotherBtn.className = 'ui-btn ghost';
  anotherBtn.style.flex = '1.1';
  anotherBtn.innerHTML = '<i data-lucide="user-plus"></i><span>Admit another</span>';
  anotherBtn.onclick = () => {
    close();
    location.hash = ctx === 'school' ? '#/school-students?new=1' : '#/students?new=1';
  };

  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'ui-btn ghost';
  doneBtn.style.flex = '0.85';
  doneBtn.innerHTML = '<i data-lucide="check"></i><span>Done</span>';
  doneBtn.onclick = () => close();

  actions.append(printBtn, anotherBtn, doneBtn);

  modal.append(closeBtn, iconWrap, title, subtitle, summary, actions);
  back.appendChild(modal);
  document.body.appendChild(back);

  if (typeof lucide !== 'undefined') lucide.createIcons();
  printBtn.focus();
}

/**
 * Opens the single shared Record / Collect Payment popup.
 *
 * Rules:
 * - Super Admin: waive checkbox is ALWAYS rendered in DOM.
 *   - If late fine == 0: disabled = true (greyed, cannot tick).
 *   - If late fine > 0: disabled = false. If ticked, reason box is required and fine becomes 0.
 * - Branch Head: waive checkbox and reason box are NOT rendered in DOM at all.
 * - Payment fields read-only for EVERYONE:
 *   - Date is fixed to todayISO(), cannot be edited.
 *   - Amount, late fine, scheduled items are display-only.
 *   - Full due amount must be paid.
 */
export async function openPaymentPopup({
  student,
  pendingAdmission,
  isAdmission = false,
  profile,
  preselectedOption,
  preselectedBillId = '',
  bills: preloadedBills = null,
  sessionsCache,
  activeSession,
  payments,
  from = 'pay-fees',
  onSuccess,
  onCancel
}) {
  const s = student;
  if (!s) return;
  const isSuper = profile?.role === 'superadmin';
  const isKids = s.ctx === 'school' || pendingAdmission?.org === 'school';
  if (isKids && preselectedOption === 'EX') {
    showToast({ type: 'error', message: 'Examination fee is not applicable for Unique Kids students.' });
    return;
  }
  const sched = Array.isArray(s.feeSchedule) ? s.feeSchedule : [];
  const snap = s?.feeSnapshot || {};
  const admFee = Number(snap.admission ?? s?.admissionFee ?? s?.dueAtAdmission?.admission ?? 0);
  const instFee = Number(snap.installment ?? s?.feeSnapshot?.installment ?? 0);
  const matFee = Number(snap.material ?? s?.materialFee ?? s?.studyMaterialFee ?? 0);

  let studentSess = null;
  let examElig = canCollectExamFee(s, null, []);
  let sessionExamFee = 0;
  let firstUnpaidInstNo = null;
  const typeOptions = [];

  if (isAdmission || pendingAdmission) {
    const pa = pendingAdmission || {};
    if (isKids) {
      const kAdmFee = Number(pa.admFee ?? admFee ?? 0);
      const pmLabel = pa.paymentMode === 'difference' ? 'Difference Payment' : 'Full Payment';
      const itemTitle = pa.isUpgrade ? 'Level Upgrade Fee' : 'Admission Fee';
      typeOptions.push({
        value: 'AD',
        label: `${itemTitle} (${pmLabel}) — ${formatINR(kAdmFee)}`,
        icon: pa.isUpgrade ? 'trending-up' : 'credit-card'
      });
    } else if (pa.isFull || s.paymentPlan === 'full') {
      const fullAmt = Number(pa.fullAmt || s.fullPaymentAmount || s.dueAtAdmission?.full || s.feeTotal || 0);
      const actualMatFee = Number(pa.matFee ?? s.dueAtAdmission?.material ?? matFee ?? 0);
      const totalFullCollection = fullAmt + actualMatFee;
      const matLabel = actualMatFee > 0 ? ` + Study Material (Rs ${formatINR(actualMatFee)})` : '';
      typeOptions.push({
        value: 'FULL',
        label: `Course Fee (Paid in Full: Rs ${formatINR(fullAmt)})${matLabel} — Total Rs ${formatINR(totalFullCollection)}`,
        icon: 'award'
      });
    } else {
      const admTotal = Number(pa.admFee ?? admFee) + Number(pa.matFee ?? matFee);
      const isWithMat = Number(pa.matFee ?? matFee) > 0;
      typeOptions.push({
        value: 'AD',
        label: `${isWithMat ? 'Admission & Material Fee' : 'Admission Fee'} — Rs ${formatINR(admTotal)}`,
        icon: 'credit-card'
      });
    }
  } else if (isKids) {
    let openBills = Array.isArray(preloadedBills)
      ? preloadedBills.filter((b) => ['unpaid', 'partial'].includes(String(b?.status || 'unpaid').toLowerCase()))
      : null;
    if (!openBills || !openBills.length) {
      openBills = await fetchOpenKidsBillsForStudent(s);
    }
    const sortedOpen = openBills.slice().sort((a, b) => String(a.month || '').localeCompare(String(b.month || '')));
    if (sortedOpen.length > 1) {
      const totalBaseDue = sortedOpen.reduce((sum, b) => (
        sum + Math.max(0, Math.round((Number(b.monthlyFee || 0) - Number(b.paidAmount || 0) - Number(b.waivedAmount || 0)) * 100) / 100)
      ), 0);
      const firstLbl = formatShortMonthYear(sortedOpen[0].month) || sortedOpen[0].month || '';
      const lastLbl = formatShortMonthYear(sortedOpen[sortedOpen.length - 1].month) || sortedOpen[sortedOpen.length - 1].month || '';
      typeOptions.push({
        value: 'BILL_ALL',
        label: `Collect All Due (${sortedOpen.length} months: ${firstLbl} – ${lastLbl}) — ${formatINR(totalBaseDue)}`,
        icon: 'layers',
        allBills: sortedOpen
      });
    }
    sortedOpen.forEach((b) => {
      const baseRem = Math.max(0, Math.round((Number(b.monthlyFee || 0) - Number(b.paidAmount || 0) - Number(b.waivedAmount || 0)) * 100) / 100);
      const mLabel = formatShortMonthYear(b.month) || b.month || 'Bill';
      typeOptions.push({
        value: 'BILL_' + b.id,
        label: `Monthly Fee (${mLabel}) — ${formatINR(baseRem)}`,
        icon: 'calendar',
        billObj: b
      });
    });
  } else {
    // Use provided payments or refresh fresh from Firestore
    let paymentsList = Array.isArray(payments) ? payments : [];
    try {
      const fresh = await fetchStudentPayments(s.id);
      if (fresh && Array.isArray(fresh)) {
        paymentsList = fresh;
      }
    } catch (_) {}

    // 0. Course Fee Paid in Full (if full payment plan and not yet paid)
    if (s.paymentPlan === 'full' && !s.fullPaid) {
      const fullAmt = Number(s.fullPaymentAmount || s.feeTotal || 0);
      typeOptions.push({
        value: 'FULL',
        label: `Course Fee (Paid in Full) — ${formatINR(fullAmt)}`,
        icon: 'award'
      });
    }

    // 1. Admission Fee (only if not full-payment plan, not yet collected, and amount > 0)
    if (s.paymentPlan !== 'full' && admFee > 0 && !isAdmissionFeePaid(admFee, paymentsList, s)) {
      typeOptions.push({
        value: 'AD',
        label: `Admission Fee — ${formatINR(admFee)}`,
        icon: 'credit-card'
      });
    }

    // 2. Study Material Fee (only if not full-payment plan, not yet collected, and amount > 0)
    if (s.paymentPlan !== 'full' && matFee > 0 && !isMaterialFeePaid(matFee, paymentsList, s)) {
      typeOptions.push({
        value: 'MAT',
        label: `Study Material Fee — ${formatINR(matFee)}`,
        icon: 'book-open'
      });
    }

    // 3. Installments (1..N) (only for installments plan, strictly sequential: oldest unpaid only)
    if (s.paymentPlan !== 'full') {
      const sortedUnpaid = sched
        .map((it) => ({ it, no: Number(it.no ?? it.installmentNo) }))
        .filter((x) => Number.isFinite(x.no) && x.no > 0 && !isInstallmentPaid(x.it, paymentsList, s))
        .sort((a, b) => a.no - b.no);
      const oldestUnpaid = sortedUnpaid[0];
      if (oldestUnpaid) {
        firstUnpaidInstNo = oldestUnpaid.no;
        typeOptions.push({
          value: 'IN_' + oldestUnpaid.no,
          label: `Installment ${oldestUnpaid.no} (${oldestUnpaid.it.month || 'Month ' + oldestUnpaid.no}) — ${formatINR(oldestUnpaid.it.amount || instFee)}`,
          icon: 'credit-card',
          schedItem: oldestUnpaid.it
        });
      }
    }

    // 4. Examination Fee — strict shared gate:
    // ONLY allowed if NOT Kids (ctx !== 'school'), session exists AND examFeeCollection.started === true,
    // session.examFeeCollection.fees[courseId] > 0, and NOT already paid.
    const findSession = (list) => {
      if (!Array.isArray(list)) return null;
      const sid = s.sessionId || '';
      const sName = (s.sessionName || '').toLowerCase().trim();
      return (sid && list.find((x) => x && x.id === sid))
        || (sName && list.find((x) => x && (x.name || '').toLowerCase().trim() === sName))
        || null;
    };
    if (activeSession && (!s.sessionId || activeSession.id === s.sessionId)) {
      studentSess = activeSession;
    } else if (Array.isArray(sessionsCache)) {
      studentSess = findSession(sessionsCache);
    } else if (sessionsCache && typeof sessionsCache === 'object') {
      studentSess = (s.sessionId && sessionsCache.byId?.[s.sessionId])
        || (s.sessionName && sessionsCache.byName?.[(s.sessionName || '').toLowerCase().trim()])
        || null;
    }
    if (!studentSess) {
      studentSess = findSession(getCachedSessions('youth'));
    }
    if (!studentSess && s.ctx !== 'school') {
      try {
        const loadedSess = await loadSessions('youth');
        studentSess = findSession(loadedSess);
      } catch (_) {}
    }

    examElig = canCollectExamFee(s, studentSess, paymentsList);
    sessionExamFee = examElig.allowed ? examElig.fee : 0;

    if (examElig.allowed) {
      typeOptions.push({
        value: 'EX',
        label: `Examination Fee — ${formatINR(sessionExamFee)}`,
        icon: 'award'
      });
    }

    if (preselectedOption === 'EX' && !examElig.allowed) {
      const msg = examElig.reasonCode === 'fee_not_set'
        ? `Exam fee not set for this course in this session. Contact ${getRoleTitle('superadmin')}.`
        : (examElig.reason || 'Examination fee collection is not available.');
      showToast({ type: 'error', message: msg });
      return;
    }

    if (preselectedOption && preselectedOption !== 'EX' &&
        preselectedOption !== 'FULL' && preselectedOption !== 'AD' && preselectedOption !== 'MAT') {
      const reqVal = String(preselectedOption).startsWith('IN_') ? String(preselectedOption) : ('IN_' + preselectedOption);
      const reqNo = Number(reqVal.slice(3));
      if (Number.isFinite(reqNo) && firstUnpaidInstNo != null && reqNo !== firstUnpaidInstNo) {
        const targetSchedItem = sched.find((it) => Number(it.no ?? it.installmentNo) === reqNo);
        if (targetSchedItem && !isInstallmentPaid(targetSchedItem, paymentsList, s)) {
          showToast({ type: 'error', message: `Pay Installment ${firstUnpaidInstNo} first.` });
          return;
        }
      }
    }
  }

  if (typeOptions.length === 0) {
    showToast({ type: 'info', message: 'All scheduled fees for this student have already been collected.' });
    return;
  }

  let initialTypeVal = typeOptions[0]?.value;
  if (isKids && preselectedOption === 'BILL_ALL') {
    const allOpt = typeOptions.find((o) => o.value === 'BILL_ALL');
    if (allOpt) initialTypeVal = 'BILL_ALL';
  } else if (isKids && preselectedBillId) {
    const foundBillOpt = typeOptions.find((o) => o.value === 'BILL_' + preselectedBillId);
    if (foundBillOpt) initialTypeVal = foundBillOpt.value;
  } else if (preselectedOption) {
    let targetVal = '';
    if (preselectedOption === 'FULL') targetVal = 'FULL';
    else if (preselectedOption === 'AD') targetVal = 'AD';
    else if (preselectedOption === 'MAT') targetVal = 'MAT';
    else if (preselectedOption === 'EX') targetVal = 'EX';
    else if (String(preselectedOption).startsWith('IN_')) targetVal = String(preselectedOption);
    else targetVal = 'IN_' + preselectedOption;

    const found = typeOptions.find(o => o.value === targetVal);
    if (found) {
      initialTypeVal = found.value;
    } else {
      showToast({ type: 'info', message: 'Selected fee item has already been collected.' });
    }
  }

  const courseCodeOrName = s.courseCode || s.courseName || pendingAdmission?.courseCode || pendingAdmission?.courseName || pendingAdmission?.studentData?.courseCode || pendingAdmission?.studentData?.courseName || '';
  const studentSubtitle = (isAdmission || pendingAdmission)
    ? `${s.name || 'New Student'} • ${courseCodeOrName || 'Admission'}`
    : `${s.name || 'Student'} • ${s.studentId || s.id || courseCodeOrName || 'Student'}`;

  let confirmedPayment = false;
  const popupTitle = pendingAdmission?.isUpgrade
    ? 'Collect Upgrade Fee'
    : ((isAdmission || pendingAdmission) ? 'Collect Admission Fee' : 'Record Payment');
  const popup = openPopup({
    title: popupTitle,
    subtitle: studentSubtitle,
    icon: 'wallet',
    wide: true,
    onClose: () => {
      if (!confirmedPayment && typeof onCancel === 'function') {
        onCancel();
      }
    }
  });

  const form = document.createElement('form');
  form.className = 'sp-modal-form';
  form.onsubmit = (e) => e.preventDefault();

  // Payment Type
  const typeGroup = document.createElement('div');
  typeGroup.className = 'ui-field';
  const typeLabelRow = document.createElement('div');
  typeLabelRow.className = 'ui-label-row';
  const typeLbl = document.createElement('label');
  typeLbl.className = 'ui-label';
  typeLbl.textContent = 'Payment Type ';
  const typeEm = document.createElement('em');
  typeEm.textContent = '*';
  typeLbl.appendChild(typeEm);
  typeLabelRow.appendChild(typeLbl);

  const typeHost = document.createElement('div');
  typeGroup.append(typeLabelRow, typeHost);

  const typeSel = createSelect(typeHost, {
    options: typeOptions,
    value: initialTypeVal,
    ariaLabel: 'Payment Type',
    onChange: () => recalculate()
  });

  // Summary box
  const infoBox = document.createElement('div');
  infoBox.className = 'sp-pay-summary-box';

  const cellSched = document.createElement('div');
  cellSched.className = 'sp-stat-col';
  cellSched.innerHTML = '<span class="sp-kv-label">Scheduled Fee</span><span class="sp-stat-val">Rs 0.00</span>';
  const baseValEl = cellSched.querySelector('.sp-stat-val');

  const cellFine = document.createElement('div');
  cellFine.className = 'sp-stat-col';
  cellFine.innerHTML = '<span class="sp-kv-label">Late Fine</span><span class="sp-stat-val">Rs 0.00</span>';
  const fineValEl = cellFine.querySelector('.sp-stat-val');

  const cellExtra = document.createElement('div');
  cellExtra.className = 'sp-stat-col';
  cellExtra.hidden = true;
  cellExtra.innerHTML = '<span class="sp-kv-label">Extra Items</span><span class="sp-stat-val">Rs 0.00</span>';
  const extraValEl = cellExtra.querySelector('.sp-stat-val');

  const cellTotal = document.createElement('div');
  cellTotal.className = 'sp-stat-col';
  cellTotal.innerHTML = '<span class="sp-kv-label">Total Payable</span><span class="sp-stat-val" style="font-weight:600;">Rs 0.00</span>';
  const totalValEl = cellTotal.querySelector('.sp-stat-val');

  infoBox.append(cellSched, cellFine, cellExtra, cellTotal);

  const amtInput = document.createElement('input');
  amtInput.type = 'hidden';
  const lateInput = document.createElement('input');
  lateInput.type = 'hidden';

  // Kids-only optional Extra Items builder (Kit / Study material / Other) on monthly bills
  const extraRowsState = [];
  const extraWrap = document.createElement('div');
  extraWrap.id = 'pk-extra-items-wrap';
  extraWrap.className = 'pk-extra-card';
  extraWrap.hidden = true;

  const extraHead = document.createElement('div');
  extraHead.className = 'pk-extra-head';
  const extraTitle = document.createElement('span');
  extraTitle.className = 'ui-label';
  extraTitle.innerHTML = 'Extra Items <span style="font-weight:500;color:var(--text-mute,#64748b);font-size:11.5px;">(Optional — Kit / Material)</span>';
  const addExtraBtn = document.createElement('button');
  addExtraBtn.type = 'button';
  addExtraBtn.id = 'pk-add-extra-btn';
  addExtraBtn.className = 'ui-btn ghost sm';
  addExtraBtn.innerHTML = '<i data-lucide="plus"></i><span>Add item (kit / material)</span>';
  extraHead.append(extraTitle, addExtraBtn);

  const extraRowsHost = document.createElement('div');
  extraRowsHost.id = 'pk-extra-rows';
  extraRowsHost.className = 'pk-extra-rows';
  const extraErr = document.createElement('div');
  extraErr.id = 'pk-extra-err';
  extraErr.className = 'ui-err';
  extraWrap.append(extraHead, extraRowsHost, extraErr);

  const EXTRA_TYPE_OPTIONS = [
    { value: 'kit', label: 'Kit', icon: 'package' },
    { value: 'material', label: 'Study material', icon: 'book-open' },
    { value: 'other', label: 'Other', icon: 'tag' }
  ];

  function addExtraItemRow() {
    const row = document.createElement('div');
    row.className = 'pk-extra-row';

    const typeHost = document.createElement('div');
    typeHost.className = 'pk-extra-type';

    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.className = 'ui-input pk-extra-name';
    nameInp.maxLength = 80;
    nameInp.placeholder = 'Item name';
    nameInp.setAttribute('aria-label', 'Item name');

    const priceInp = document.createElement('input');
    priceInp.type = 'number';
    priceInp.min = '1';
    priceInp.step = '1';
    priceInp.className = 'ui-input pk-extra-amt';
    priceInp.placeholder = 'Amount Rs';
    priceInp.setAttribute('aria-label', 'Item amount');

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ui-btn ghost sm pk-extra-del';
    delBtn.title = 'Remove item';
    delBtn.setAttribute('aria-label', 'Remove item');
    delBtn.innerHTML = '<i data-lucide="x"></i>';

    const stateObj = { row, typeSelect: typeHost, nameInp, priceInp };
    extraRowsState.push(stateObj);
    const onInput = () => {
      nameInp.classList.remove('is-invalid');
      priceInp.classList.remove('is-invalid');
      extraErr.textContent = '';
      recalculate();
    };
    const typeSel = createSelect(typeHost, {
      options: EXTRA_TYPE_OPTIONS,
      value: 'kit',
      ariaLabel: 'Item type',
      onChange: onInput
    });
    Object.defineProperty(typeHost, 'value', {
      get: () => typeSel.value || 'kit',
      set: (v) => { typeSel.setValue(v || 'kit'); },
      configurable: true
    });
    typeHost.addEventListener('change', onInput);
    nameInp.addEventListener('input', onInput);
    priceInp.addEventListener('input', onInput);
    delBtn.addEventListener('click', () => {
      const idx = extraRowsState.indexOf(stateObj);
      if (idx >= 0) extraRowsState.splice(idx, 1);
      row.remove();
      extraErr.textContent = '';
      recalculate();
    });

    row.append(typeHost, nameInp, priceInp, delBtn);
    extraRowsHost.appendChild(row);
    if (typeof lucide !== 'undefined') lucide.createIcons();
    nameInp.focus();
    recalculate();
  }
  addExtraBtn.addEventListener('click', () => addExtraItemRow());

  function readAndValidateExtraItems() {
    if (extraWrap.hidden || !extraRowsState.length) {
      return { ok: true, items: [] };
    }
    const items = [];
    for (const st of extraRowsState) {
      const name = st.nameInp.value.trim();
      const rawAmt = Number(st.priceInp.value);
      const amt = Math.round(rawAmt * 100) / 100;
      let bad = false;
      if (!name) {
        st.nameInp.classList.add('is-invalid');
        bad = true;
      }
      if (!Number.isFinite(amt) || amt <= 0) {
        st.priceInp.classList.add('is-invalid');
        bad = true;
      }
      if (bad) {
        extraErr.textContent = 'Enter a name and positive amount (> 0) for each extra item, or remove unused rows.';
        if (!name) st.nameInp.focus();
        else st.priceInp.focus();
        return { ok: false, items: [] };
      }
      items.push({ type: st.typeSelect.value || 'kit', name, amount: amt });
    }
    return { ok: true, items };
  }

  // Waive late fee option:
  // - Super Admin: Box is visible ONLY when late fine > 0. If fine == 0, hidden completely.
  //   When checked, reason dropdown is displayed and fine is waived (total drops).
  // - Branch Head: NOT rendered at all (omitted from DOM).
  let waiveGroup = null;
  let waiveCheckbox = null;
  let reasonSel = null;
  let rOtherInput = null;
  let rOtherWrap = null;
  let reasonWrap = null;
  let checkLabel = null;
  let checkText = null;

  function getWaiverReason() {
    if (!waiveCheckbox || !waiveCheckbox.checked) return '';
    const selVal = reasonSel?.value || '';
    if (selVal === 'Other Reason') {
      return rOtherInput?.value.trim() || '';
    }
    return selVal;
  }

  if (isSuper) {
    waiveGroup = document.createElement('div');
    waiveGroup.style.background = 'var(--warning-soft, #fffbeb)';
    waiveGroup.style.padding = '10px 14px';
    waiveGroup.style.borderRadius = 'var(--radius, 6px)';
    waiveGroup.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 35%, transparent)';
    waiveGroup.style.margin = '0';
    waiveGroup.style.marginTop = '-4px';
    waiveGroup.style.transition = 'background 0.2s ease, border-color 0.2s ease, opacity 0.2s ease';
    waiveGroup.hidden = true; // Hidden unless late fine > 0

    checkLabel = document.createElement('label');
    checkLabel.className = 'pk-check-row';
    checkLabel.style.margin = '0';
    checkLabel.style.display = 'flex';
    checkLabel.style.alignItems = 'center';
    checkLabel.style.gap = '8px';
    checkLabel.style.cursor = 'pointer';

    waiveCheckbox = document.createElement('input');
    waiveCheckbox.type = 'checkbox';

    checkText = document.createElement('span');
    checkText.className = 'font-semibold';
    checkText.style.fontSize = '13px';
    checkText.textContent = 'Waive late fee fine';

    checkLabel.append(waiveCheckbox, checkText);

    reasonWrap = document.createElement('div');
    reasonWrap.className = 'ui-field';
    reasonWrap.style.marginTop = '10px';
    reasonWrap.hidden = true;

    const rLabelRow = document.createElement('div');
    rLabelRow.className = 'ui-label-row';
    const rLbl = document.createElement('label');
    rLbl.className = 'ui-label';
    rLbl.textContent = 'Waiver Reason ';
    const rEm = document.createElement('em');
    rEm.textContent = '*';
    rLbl.appendChild(rEm);
    rLabelRow.appendChild(rLbl);

    const rSelectHost = document.createElement('div');

    rOtherWrap = document.createElement('div');
    rOtherWrap.className = 'ui-input-wrap';
    rOtherWrap.style.marginTop = '6px';
    rOtherWrap.hidden = true;

    rOtherInput = document.createElement('input');
    rOtherInput.type = 'text';
    rOtherInput.placeholder = 'Specify waiver reason...';
    rOtherInput.className = 'ui-input';
    rOtherInput.style.paddingLeft = '12px';
    rOtherWrap.appendChild(rOtherInput);

    const WAIVER_REASONS = [
      { value: '', label: 'Select reason...', icon: 'help-circle' },
      { value: 'Medical Emergency', label: 'Medical Emergency', icon: 'heart-pulse' },
      { value: 'Financial Hardship', label: 'Financial Hardship', icon: 'wallet' },
      { value: 'Technical / Banking Delay', label: 'Technical / Banking Delay', icon: 'clock' },
      { value: 'Administrative Approval', label: 'Administrative Approval', icon: 'shield-check' },
      { value: 'Other Reason', label: 'Other Reason (specify below)', icon: 'edit-3' }
    ];

    reasonSel = createSelect(rSelectHost, {
      options: WAIVER_REASONS,
      value: '',
      ariaLabel: 'Waiver Reason',
      onChange: (val) => {
        rOtherWrap.hidden = val !== 'Other Reason';
        if (val !== 'Other Reason') {
          rOtherInput.value = '';
        } else {
          rOtherInput.focus();
        }
      }
    });

    reasonWrap.append(rLabelRow, rSelectHost, rOtherWrap);

    waiveCheckbox.onchange = () => {
      reasonWrap.hidden = !waiveCheckbox.checked;
      if (!waiveCheckbox.checked) {
        if (reasonSel) reasonSel.value = '';
        if (rOtherInput) rOtherInput.value = '';
        if (rOtherWrap) rOtherWrap.hidden = true;
      }
      recalculate();
    };

    waiveGroup.append(checkLabel, reasonWrap);
  }

  // Payment Mode
  const modeGroup = document.createElement('div');
  modeGroup.className = 'ui-field';
  const modeLabelRow = document.createElement('div');
  modeLabelRow.className = 'ui-label-row';
  const modeLbl = document.createElement('label');
  modeLbl.className = 'ui-label';
  modeLbl.textContent = 'Payment Mode *';
  modeLabelRow.appendChild(modeLbl);
  const modeHost = document.createElement('div');
  modeGroup.append(modeLabelRow, modeHost);

  const MODE_OPTIONS = [
    { value: 'cash', label: 'Cash', icon: 'banknote' },
    { value: 'upi', label: 'UPI', icon: 'smartphone' },
    { value: 'card', label: 'Card', icon: 'credit-card' },
    { value: 'bank', label: 'Bank Transfer', icon: 'building' },
    { value: 'cheque', label: 'Cheque', icon: 'file-text' }
  ];

  // Transaction ID
  const txnGroup = document.createElement('div');
  txnGroup.className = 'ui-field';
  const txnLabelRow = document.createElement('div');
  txnLabelRow.className = 'ui-label-row';
  const txnLabel = document.createElement('label');
  txnLabel.className = 'ui-label';
  txnLabelRow.appendChild(txnLabel);
  const txnWrap = document.createElement('div');
  txnWrap.className = 'ui-input-wrap';
  const txnInput = document.createElement('input');
  txnInput.type = 'text';
  txnInput.className = 'ui-input';
  txnInput.style.paddingLeft = '12px';
  txnWrap.appendChild(txnInput);
  const txnErr = document.createElement('div');
  txnErr.className = 'ui-err';
  txnErr.style.minHeight = '16px';
  txnErr.style.fontSize = '12px';
  txnErr.style.color = 'var(--danger, #dc2626)';
  txnErr.style.marginTop = '4px';
  txnGroup.append(txnLabelRow, txnWrap, txnErr);

  txnInput.addEventListener('input', () => {
    if (txnInput.value.trim()) {
      txnWrap.classList.remove('is-invalid');
      txnErr.textContent = '';
    }
  });

  const onModeChange = (modeVal) => {
    const isCash = modeVal === 'cash';
    txnInput.disabled = isCash;
    txnInput.required = false;
    txnWrap.classList.remove('is-invalid');
    txnErr.textContent = '';
    if (isCash) {
      txnInput.value = '';
      txnLabel.innerHTML = 'Transaction / Reference ID <span style="font-weight: normal; color: var(--text-mute, #64748b); font-size: 11.5px;">(N/A for Cash)</span>';
      txnInput.placeholder = 'Not applicable for Cash payments';
      txnWrap.classList.add('is-disabled');
    } else {
      const mLabel = MODE_OPTIONS.find((m) => m.value === modeVal)?.label || modeVal.toUpperCase();
      txnLabel.innerHTML = 'Transaction / Reference ID <span style="font-weight: normal; color: var(--text-mute, #64748b); font-size: 11.5px;">(Optional)</span>';
      txnInput.placeholder = 'Optional (' + mLabel + ' Ref / TXN ID)';
      txnWrap.classList.remove('is-disabled');
    }
  };

  const modeSel = createSelect(modeHost, {
    options: MODE_OPTIONS,
    value: 'cash',
    ariaLabel: 'Payment Mode',
    onChange: onModeChange
  });

  onModeChange('cash');

  const modeTxnRow = document.createElement('div');
  modeTxnRow.className = 'sp-form-row-2';
  modeTxnRow.append(modeGroup, txnGroup);

  // Payment Date — Fixed to todayISO(), read-only / disabled for EVERYONE
  const dateGroup = document.createElement('div');
  dateGroup.className = 'ui-field';
  const dateLabelRow = document.createElement('div');
  dateLabelRow.className = 'ui-label-row';
  const dateLbl = document.createElement('label');
  dateLbl.className = 'ui-label';
  dateLbl.textContent = 'Payment Date *';
  dateLabelRow.appendChild(dateLbl);
  const dateWrap = document.createElement('div');
  dateWrap.className = 'ui-input-wrap is-disabled';
  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.className = 'ui-input';
  dateInput.style.paddingLeft = '12px';
  dateInput.value = todayISO();
  dateInput.disabled = true;
  dateInput.readOnly = true;
  dateInput.title = 'Payment date is fixed to today';
  dateWrap.appendChild(dateInput);
  dateGroup.append(dateLabelRow, dateWrap);

  // Remarks
  const remGroup = document.createElement('div');
  remGroup.className = 'ui-field';
  const remLabelRow = document.createElement('div');
  remLabelRow.className = 'ui-label-row';
  const remLbl = document.createElement('label');
  remLbl.className = 'ui-label';
  remLbl.textContent = 'Remarks / Note';
  remLabelRow.appendChild(remLbl);
  const remWrap = document.createElement('div');
  remWrap.className = 'ui-input-wrap top';
  const remInput = document.createElement('textarea');
  remInput.className = 'ui-input';
  remInput.rows = 3;
  remInput.style.padding = '8px 12px';
  remInput.style.height = '72px';
  remInput.style.minHeight = '72px';
  remInput.style.resize = 'vertical';
  remInput.placeholder = 'Optional notes';
  remWrap.appendChild(remInput);
  remGroup.append(remLabelRow, remWrap);

  function recalculate() {
    const val = typeSel.value;
    let baseAmt = 0;
    let fineAmt = 0;

    if (isAdmission || pendingAdmission) {
      const pa = pendingAdmission || {};
      if (isKids) {
        baseAmt = Number(pa.admFee ?? admFee ?? 0);
        fineAmt = 0;
      } else if (val === 'AD') {
        baseAmt = Number(pa.admFee ?? admFee) + Number(pa.matFee ?? matFee);
        fineAmt = 0;
      } else if (val === 'FULL') {
        const fullAmt = Number(pa.fullAmt || s.fullPaymentAmount || s.dueAtAdmission?.full || s.feeTotal || 0);
        const actualMatFee = Number(pa.matFee ?? s.dueAtAdmission?.material ?? matFee ?? 0);
        baseAmt = fullAmt + actualMatFee;
        fineAmt = 0;
      }
    } else if (val === 'BILL_ALL') {
      const allOpt = typeOptions.find((o) => o.value === 'BILL_ALL');
      const list = allOpt?.allBills || [];
      baseAmt = Math.round(list.reduce((sum, b) => (
        sum + Math.max(0, Number(b.monthlyFee || 0) - Number(b.paidAmount || 0) - Number(b.waivedAmount || 0))
      ), 0) * 100) / 100;
      fineAmt = Math.round(list.reduce((sum, b) => sum + computeLateFee(b), 0) * 100) / 100;
    } else if (val && val.startsWith('BILL_')) {
      const billOpt = typeOptions.find((o) => o.value === val);
      const b = billOpt?.billObj;
      baseAmt = b ? Math.max(0, Math.round((Number(b.monthlyFee || 0) - Number(b.paidAmount || 0) - Number(b.waivedAmount || 0)) * 100) / 100) : 0;
      fineAmt = b ? computeLateFee(b) : 0;
    } else if (val === 'AD') {
      baseAmt = admFee;
      fineAmt = 0;
    } else if (val === 'FULL') {
      const fullAmt = Number(s.fullPaymentAmount || s.dueAtAdmission?.full || s.feeTotal || 0);
      const actualMatFee = !s.materialPaid ? Number(s.dueAtAdmission?.material ?? matFee ?? 0) : 0;
      baseAmt = fullAmt + actualMatFee;
      fineAmt = 0;
    } else if (val === 'EX') {
      baseAmt = sessionExamFee;
      fineAmt = 0;
    } else if (val === 'MAT') {
      baseAmt = matFee;
      fineAmt = 0;
    } else if (val && val.startsWith('IN_')) {
      const instNo = Number(val.slice(3));
      const schedItem = sched.find(it => Number(it.no ?? it.installmentNo) === instNo);
      baseAmt = schedItem ? Number(schedItem.amount || instFee) : instFee;
      if (schedItem) {
        fineAmt = calculateLateFee(schedItem.due, todayISO());
      }
    }

    const accruedFine = fineAmt;
    let displayFine = fineAmt;
    if (isSuper && waiveCheckbox && waiveGroup) {
      if (accruedFine === 0) {
        waiveGroup.hidden = true;
        waiveCheckbox.disabled = true;
        waiveCheckbox.checked = false;
        if (reasonWrap) reasonWrap.hidden = true;
        if (reasonSel) reasonSel.value = '';
        if (rOtherInput) rOtherInput.value = '';
        if (rOtherWrap) rOtherWrap.hidden = true;
      } else {
        waiveGroup.hidden = false;
        waiveCheckbox.disabled = false;
        if (reasonWrap) reasonWrap.hidden = !waiveCheckbox.checked;
        if (waiveCheckbox.checked) {
          displayFine = 0;
        }
      }
    }

    const isKidsMonthlyChoice = Boolean(isKids && !isAdmission && !pendingAdmission && (val === 'BILL_ALL' || (val && val.startsWith('BILL_'))));
    extraWrap.hidden = !isKidsMonthlyChoice;
    const rawExtraSum = isKidsMonthlyChoice
      ? extraRowsState.reduce((sum, r) => {
        const v = Number(r.priceInp.value);
        return sum + (Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0);
      }, 0)
      : 0;
    cellExtra.hidden = !(isKidsMonthlyChoice && rawExtraSum > 0);
    infoBox.classList.toggle('has-extra', !cellExtra.hidden);
    extraValEl.textContent = formatINR(rawExtraSum);

    amtInput.value = baseAmt;
    lateInput.value = accruedFine;
    totalValEl.textContent = formatINR(baseAmt + displayFine + rawExtraSum);
    baseValEl.textContent = formatINR(baseAmt);
    fineValEl.textContent = formatINR(displayFine);
    if (displayFine > 0) {
      fineValEl.style.color = '#c92a2a';
    } else {
      fineValEl.style.color = 'inherit';
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  recalculate();

  form.append(typeGroup, infoBox, extraWrap, amtInput, lateInput);
  if (waiveGroup) form.appendChild(waiveGroup);
  form.append(modeTxnRow, dateGroup, remGroup);

  const footer = document.createElement('div');
  footer.className = 'adm-view-foot';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'ui-btn ghost';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => popup.close();

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'ui-btn primary';
  saveBtn.textContent = 'Confirm & Record Payment';

  footer.append(cancelBtn, saveBtn);
  popup.container.appendChild(form);
  popup.box.appendChild(footer);

  saveBtn.onclick = async () => {
    const waived = isSuper && !!(waiveCheckbox && waiveCheckbox.checked);
    const waiverReason = waived ? getWaiverReason() : '';

    if (waived && !waiverReason) {
      showToast({ type: 'error', message: 'Waiver reason is required to waive late fine.' });
      if (rOtherWrap && !rOtherWrap.hidden && rOtherInput) {
        rOtherInput.focus();
      }
      return;
    }

    const val = typeSel.value;
    if (!val || !typeOptions.some((o) => o.value === val)) {
      showToast({ type: 'error', message: 'Please select a valid payment type.' });
      return;
    }

    const isExam = val === 'EX';
    if (isExam && (isKids || !examElig.allowed || sessionExamFee <= 0)) {
      showToast({ type: 'error', message: examElig.reason || 'Examination fee collection is not available.' });
      return;
    }
    const isMat = val === 'MAT';
    const isAdm = val === 'AD';
    const isFull = val === 'FULL';
    const instNo = (isExam || isMat || isAdm || isFull) ? null : Number(val.slice(3));
    const payType = isExam ? 'EX' : (isMat ? 'MAT' : (isAdm ? 'AD' : (isFull ? 'FULL' : 'IN')));

    let schedItem = null;
    if (payType === 'IN') {
      schedItem = sched.find(it => Number(it.no ?? it.installmentNo) === instNo);
    }
    const monthLabel = schedItem?.month || (instNo != null ? `Month ${instNo}` : '');

    const baseAmount = Number(amtInput.value);
    const lateAmount = Number(lateInput.value);

    if (isAdmission || pendingAdmission) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i data-lucide="loader-2" class="spin"></i> Processing...';
      if (typeof lucide !== 'undefined') lucide.createIcons();

      try {
        const authEmail = auth?.currentUser?.email || profile?.email || '';
        const userDisp = resolveUserDisplay(authEmail, profile?.name, profile?.designation);
        if (isKids && typeof pendingAdmission?.onConfirmPayment === 'function') {
          const isUpgrade = Boolean(pendingAdmission.isUpgrade);
          const kidsRes = await pendingAdmission.onConfirmPayment({
            mode: modeSel.value,
            txnId: txnInput.value.trim(),
            remarks: remInput.value.trim(),
            paymentDate: todayISO()
          });
          showToast({
            type: 'success',
            message: isUpgrade
              ? ('Level upgraded! Receipt No: ' + (kidsRes.receiptNo || '-'))
              : ('Admission & payment recorded! Student ID: ' + kidsRes.studentId + ' | Receipt No: ' + kidsRes.receiptNo)
          });
          playPaymentSuccessSound();
          confirmedPayment = true;
          popup.close();
          if (isUpgrade) {
            promptOpenReceipt({
              studentDocId: kidsRes.id || kidsRes.studentDocId || s.id,
              paymentId: kidsRes.paymentId || 'latest',
              receiptNo: kidsRes.receiptNo,
              student: { name: s.name, studentId: kidsRes.studentId || s.studentId },
              forText: 'Level Upgrade (' + (pendingAdmission.courseName || 'Package') + ')',
              amount: baseAmount,
              lateFee: 0,
              totalPaid: baseAmount,
              mode: modeSel.value,
              txnId: txnInput.value.trim(),
              date: new Date(),
              from: from || 'profile'
            });
          } else {
            const kidsDocId = kidsRes.id || kidsRes.studentDocId || s.id;
            location.hash = '#/school-admissions/' + encodeURIComponent(kidsDocId) + '/receipt';
            promptAdmissionSuccess({
              ctx: 'school',
              studentDocId: kidsDocId,
              studentId: kidsRes.studentId || s.studentId || '',
              studentName: s.name,
              courseName: kidsRes.courseName || pendingAdmission.courseName || s.courseName || '',
              feeHeadLabel: pendingAdmission.paymentMode === 'difference' ? 'Admission Fee (Difference)' : 'Admission Fee',
              receiptNo: kidsRes.receiptNo,
              amount: baseAmount,
              mode: modeSel.value,
              txnId: txnInput.value.trim(),
              isNoPayment: false,
              date: new Date()
            });
          }
          if (typeof onSuccess === 'function') {
            try {
              await onSuccess({ ...kidsRes, mode: modeSel.value, txnId: txnInput.value.trim() });
            } catch (cbErr) {
              console.error('[payment-popup] post-admission refresh failed', cbErr);
            }
          }
          return;
        }
        const res = await recordAdmissionWithPayment({
          pendingAdmission,
          paymentParams: {
            mode: modeSel.value,
            txnId: txnInput.value.trim(),
            remarks: remInput.value.trim(),
            userEmail: authEmail,
            userName: userDisp.name || profile?.name || '',
            userDesignation: userDisp.designation || profile?.designation || '',
            userRole: profile?.role || '',
            branchId: profile?.branchId || pendingAdmission.branchId,
            branchCode: pendingAdmission.branchCode,
            branchName: pendingAdmission.branchName
          }
        });

        showToast({ type: 'success', message: 'Admission & payment recorded! Student ID: ' + res.studentId + ' | Receipt No: ' + res.receiptNo });
        playPaymentSuccessSound();
        confirmedPayment = true;
        popup.close();

        const forText = pendingAdmission.isFull
          ? (Number(pendingAdmission.matFee || 0) > 0 ? 'Course Fee (Paid in Full) & Study Material' : 'Course Fee (Paid in Full)')
          : (Number(pendingAdmission.matFee || 0) > 0 ? 'Admission & Material Fee' : 'Admission Fee');

        if (typeof onSuccess === 'function') {
          try {
            await onSuccess({ res, studentDocId: res.studentDocId, studentId: res.studentId, receiptNo: res.receiptNo, paymentId: res.paymentId });
          } catch (cbErr) {
            console.error('[payment-popup] post-admission refresh failed', cbErr);
          }
        }
        const expectedHash = '#/admissions/' + encodeURIComponent(res.studentDocId) + '/receipt';
        if (!location.hash.includes('/receipt')) {
          location.hash = expectedHash;
        }

        promptAdmissionSuccess({
          ctx: 'youth',
          studentDocId: res.studentDocId,
          studentId: res.studentId,
          studentName: s.name,
          courseName: pendingAdmission.studentData?.courseName || s.courseName || '',
          feeHeadLabel: forText,
          receiptNo: res.receiptNo,
          amount: res.totalPaid,
          mode: modeSel.value,
          txnId: txnInput.value.trim(),
          isNoPayment: false,
          date: new Date()
        });
      } catch (err) {
        console.error('[payment-popup] admission payment transaction failed', err);
        showToast({ type: 'error', message: 'Admission save failed: ' + (err.message || 'Transaction error') });
        saveBtn.disabled = false;
        saveBtn.textContent = 'Confirm & Record Payment';
        if (typeof lucide !== 'undefined') lucide.createIcons();
      }
      return;
    }

    if (isKids && (val === 'BILL_ALL' || val.startsWith('BILL_'))) {
      const extraCheck = readAndValidateExtraItems();
      if (!extraCheck.ok) {
        showToast({ type: 'error', message: extraErr.textContent || 'Check extra item fields.' });
        return;
      }
      const cleanExtraItems = extraCheck.items;

      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i data-lucide="loader-2" class="spin"></i> Processing...';
      if (typeof lucide !== 'undefined') lucide.createIcons();

      try {
        const authEmail = auth?.currentUser?.email || profile?.email || '';
        const userDisp = resolveUserDisplay(authEmail, profile?.name, profile?.designation);
        let kidsPayRes;
        let forText = '';
        if (val === 'BILL_ALL') {
          const allOpt = typeOptions.find((o) => o.value === 'BILL_ALL');
          const batchBills = allOpt?.allBills || [];
          kidsPayRes = await recordKidsAllBillsPayment({
            studentDoc: s,
            bills: batchBills,
            mode: modeSel.value,
            txnId: txnInput.value.trim(),
            remarks: remInput.value.trim(),
            waived,
            waiverReason,
            extraItems: cleanExtraItems,
            paymentDate: todayISO(),
            userEmail: authEmail,
            userName: userDisp.name || profile?.name || '',
            userDesignation: userDisp.designation || profile?.designation || '',
            userRole: profile?.role || ''
          });
          const ms = (kidsPayRes.months || []).slice().sort();
          const fLbl = ms.length ? (formatShortMonthYear(ms[0]) || ms[0]) : '';
          const lLbl = ms.length ? (formatShortMonthYear(ms[ms.length - 1]) || ms[ms.length - 1]) : '';
          forText = ms.length > 1 ? `Monthly Fees (${fLbl} – ${lLbl}, ${ms.length} months)` : `Monthly Fee (${fLbl || 'Monthly'})`;
        } else {
          const billOpt = typeOptions.find((o) => o.value === val);
          kidsPayRes = await recordKidsBillPayment({
            studentDoc: s,
            bill: billOpt?.billObj,
            mode: modeSel.value,
            txnId: txnInput.value.trim(),
            remarks: remInput.value.trim(),
            waived,
            waiverReason,
            extraItems: cleanExtraItems,
            paymentDate: todayISO(),
            userEmail: authEmail,
            userName: userDisp.name || profile?.name || '',
            userDesignation: userDisp.designation || profile?.designation || '',
            userRole: profile?.role || ''
          });
          const mText = formatShortMonthYear(kidsPayRes.month) || kidsPayRes.month || 'Monthly Fee';
          forText = `Monthly Fee (${mText})`;
        }
        if (cleanExtraItems.length) {
          forText += ` + ${cleanExtraItems.length} ${cleanExtraItems.length === 1 ? 'item' : 'items'}`;
        }
        window.dispatchEvent(new CustomEvent('uic:data-mutated', {
          detail: {
            reason: 'kids:payment',
            ctx: 'school',
            studentDocId: kidsPayRes.studentDocId || s.id || '',
            billId: kidsPayRes.billId || '',
            billIds: Array.isArray(kidsPayRes.billIds) ? kidsPayRes.billIds : (kidsPayRes.billId ? [kidsPayRes.billId] : []),
            receiptNo: kidsPayRes.receiptNo || ''
          }
        }));
        showToast({ type: 'success', message: 'Payment recorded! Receipt No: ' + kidsPayRes.receiptNo });
        playPaymentSuccessSound();
        confirmedPayment = true;
        popup.close();

        promptOpenReceipt({
          studentDocId: kidsPayRes.studentDocId || s.id,
          paymentId: kidsPayRes.paymentId,
          receiptNo: kidsPayRes.receiptNo,
          student: s,
          forText,
          amount: kidsPayRes.feeCovered,
          lateFee: kidsPayRes.lateFeePaid,
          extraItems: kidsPayRes.extraItems || [],
          extraItemsTotal: kidsPayRes.extraItemsTotal || 0,
          totalPaid: kidsPayRes.totalPaid,
          mode: modeSel.value,
          txnId: txnInput.value.trim(),
          date: new Date(),
          from
        });
        if (typeof onSuccess === 'function') {
          try {
            await onSuccess(kidsPayRes);
          } catch (cbErr) {
            console.error('[payment-popup] post-payment refresh failed', cbErr);
          }
        }
      } catch (err) {
        console.error('[payment-popup] kids monthly payment failed', err);
        showToast({ type: 'error', message: 'Payment failed: ' + (err.message || 'Transaction error') });
        saveBtn.disabled = false;
        saveBtn.textContent = 'Confirm & Record Payment';
        if (typeof lucide !== 'undefined') lucide.createIcons();
      }
      return;
    }

    saveBtn.disabled = true;
    saveBtn.innerHTML = '<i data-lucide="loader-2" class="spin"></i> Processing...';
    if (typeof lucide !== 'undefined') lucide.createIcons();

    try {
      const authEmail = auth?.currentUser?.email || profile?.email || '';
      const userDisp = resolveUserDisplay(authEmail, profile?.name, profile?.designation);
      const res = await recordPayment({
        studentDoc: s,
        session: studentSess,
        type: payType,
        installmentNo: instNo,
        month: monthLabel,
        amount: baseAmount,
        lateFeeAmount: lateAmount,
        mode: modeSel.value,
        txnId: txnInput.value.trim(),
        remarks: remInput.value.trim(),
        waived,
        waiverReason,
        paymentDate: todayISO(),
        userEmail: authEmail,
        userName: userDisp.name || profile?.name || '',
        userDesignation: userDisp.designation || profile?.designation || '',
        userRole: profile?.role || '',
        branchId: profile?.branchId || s.branchId,
        branchCode: s.branchCode || '',
        branchName: s.branchName || ''
      });

      showToast({ type: 'success', message: 'Payment recorded! Receipt No: ' + res.receiptNo });
      playPaymentSuccessSound();
      confirmedPayment = true;
      popup.close();

      const forText = isExam
        ? 'Board Examination Fee'
        : (isMat ? 'Study Material Fee' : (isAdm ? 'Admission Fee' : (isFull ? 'Course Fee (Paid in Full)' : `Installment ${instNo}${monthLabel ? ` - ${monthLabel}` : ''}`)));

      const actualLate = waived ? 0 : lateAmount;
      const totalPaid = baseAmount + actualLate;

      // Redesigned success dialog
      promptOpenReceipt({
        studentDocId: res.studentDocId || s.id,
        paymentId: res.paymentId,
        receiptNo: res.receiptNo,
        student: s,
        forText,
        amount: baseAmount,
        lateFee: actualLate,
        totalPaid,
        mode: modeSel.value,
        txnId: txnInput.value.trim(),
        date: new Date(),
        from
      });

      if (typeof onSuccess === 'function') {
        try {
          await onSuccess({ res, paymentId: res.paymentId, receiptNo: res.receiptNo });
        } catch (cbErr) {
          console.error('[payment-popup] post-payment refresh failed', cbErr);
        }
      }
    } catch (err) {
      console.error('[payment-popup] payment transaction failed', err);
      showToast({ type: 'error', message: 'Payment failed: ' + (err.message || 'Transaction error') });
      saveBtn.disabled = false;
      saveBtn.textContent = 'Confirm & Record Payment';
      if (typeof lucide !== 'undefined') lucide.createIcons();
    }
  };

  if (typeof lucide !== 'undefined') lucide.createIcons();
}
