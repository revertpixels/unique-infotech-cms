// school-billing.js — Monthly bill generation, late fees, and payment allocation
// for Unique Kids (ongoing, session-independent billing).
//
// Canonical bill identity: studentId + month (YYYY-MM). Idempotent generation.
// Fixed billing rules come strictly from KIDS_BILLING_RULES (monthly, due 10th, Rs 1/day late fine).
//
// Money: rupees with 2 decimals; integer paise for comparisons.

import { db } from '../config/firebase-config.js';
import {
  collection, getDocs, query, where, doc, getDoc, addDoc, updateDoc, serverTimestamp,
  runTransaction, writeBatch, arrayUnion
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { showToast } from '../components/toast.js?v=1.8.218';
import { formatINR } from '../utils/formatter.js?v=1.8.218';
import { localToday, monthSeq, nextMonth, previousMonth } from './school-lifecycle.js?v=1.8.218';
import { firstMonthlyMonth } from './school-receipt.js?v=1.8.218';
import { fineFor } from './session-rules.js?v=1.8.218';
import { validateCourseUpgrade } from './course-rank.js?v=1.8.218';
import { readReceiptNo, writeCounter } from '../services/admission.service.js?v=1.8.218';
import {
  KIDS_BILLING_RULES,
  formatKidsLateFineRuleText,
  fixedKidsDueDateForMonth
} from './kids-billing-rules.js?v=1.8.218';

const BILLS_COL = 'bills';
const PAYMENTS_COL = 'payments';
const WAIVERS_COL = 'waivers';
const BREAKS_COL = 'breaks';
const ENROLMENTS_COL = 'enrolments';
const STUDENTS_COL = 'students';
const COURSES_COL = 'courses';

export { KIDS_BILLING_RULES, formatKidsLateFineRuleText };

function rupees(n) { return Math.round(Number(n || 0) * 100) / 100; }

// ---------- calendar YYYY-MM helpers ----------

export function addMonthsYM(ym, delta) {
  if (!ym) return '';
  const m = /^(\d{4})-(\d{2})/.exec(String(ym));
  if (!m) return '';
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + Number(delta || 0);
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return ny + '-' + String(nm).padStart(2, '0');
}

export function ymRange(fromYM, toYM) {
  const out = [];
  if (!fromYM || !toYM) return out;
  let cur = String(fromYM).slice(0, 7);
  const end = String(toYM).slice(0, 7);
  let guard = 0;
  while (cur && monthSeq(cur) <= monthSeq(end) && guard < 120) {
    out.push(cur);
    cur = addMonthsYM(cur, 1);
    guard += 1;
  }
  return out;
}

export function formatLongMonthYear(ym) {
  if (!ym || !/^\d{4}-\d{2}/.test(String(ym))) return String(ym || '');
  const parts = String(ym).slice(0, 7).split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, 1));
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(dt);
}

export function formatShortMonthYear(ym) {
  if (!ym || !/^\d{4}-\d{2}/.test(String(ym))) return String(ym || '');
  const parts = String(ym).slice(0, 7).split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, 1));
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(dt);
}

export function formatBreakPeriod(fromYM, toYM) {
  const a = String(fromYM || '').slice(0, 7);
  const b = String(toYM || '').slice(0, 7);
  if (!a && !b) return '-';
  if (!b || a === b) return formatShortMonthYear(a || b);
  if (!a) return formatShortMonthYear(b);
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  const m1Short = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short' }).format(new Date(Date.UTC(y1, m1 - 1, 1)));
  const m2Short = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short' }).format(new Date(Date.UTC(y2, m2 - 1, 1)));
  if (y1 === y2) return `${m1Short}-${m2Short} ${y1}`;
  return `${m1Short} ${y1}-${m2Short} ${y2}`;
}

export function kidsPaymentPillClass(typeCode) {
  const t = String(typeCode || '').toUpperCase().trim();
  if (t === 'WA') return 'waived';
  if (t === 'UPGRADE') return 'sky';
  if (t === 'KIDS_MONTHLY') return 'paid';
  if (t === 'AD') return 'neutral';
  return 'sky';
}

export function formatKidsBillPillLabel(item = {}) {
  const ym = String(item.month || '').slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(ym)) {
    return `Monthly fee - ${formatShortMonthYear(ym)}`;
  }
  const ml = String(item.monthLabel || '').trim();
  return ml ? `Monthly fee - ${ml}` : 'Monthly fee';
}

export const KIDS_EXTRA_ITEM_TYPES = [
  { value: 'kit', label: 'Kit' },
  { value: 'material', label: 'Study material' },
  { value: 'other', label: 'Other' }
];

const EXTRA_ITEM_LABELS = {
  kit: 'Kit',
  material: 'Study material',
  other: 'Other'
};

export function formatExtraItemTypeLabel(type) {
  const key = String(type || 'other').toLowerCase().trim();
  return EXTRA_ITEM_LABELS[key] || 'Other';
}

export function normalizeExtraItems(items = []) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const rawType = String(raw.type || 'kit').toLowerCase().trim();
    const type = EXTRA_ITEM_LABELS[rawType] ? rawType : 'other';
    const name = String(raw.name || '').trim().slice(0, 80);
    const amount = rupees(raw.amount || 0);
    if (!name || !(amount > 0)) continue;
    out.push({ type, name, amount });
  }
  return out;
}

export function sumExtraItemsTotal(items = []) {
  return rupees(normalizeExtraItems(items).reduce((sum, it) => sum + rupees(it.amount), 0));
}

export function formatExtraItemsSummary(items = []) {
  const clean = normalizeExtraItems(items);
  if (!clean.length) return '';
  return clean.map((it) => `${formatExtraItemTypeLabel(it.type)}: ${it.name} (${formatINR(it.amount)})`).join(', ');
}

export function formatKidsPaymentForLabel({ type, month, months, allocations, extraItems } = {}) {
  const t = String(type || '').toUpperCase().trim();
  const rawList = [];
  if (Array.isArray(months)) rawList.push(...months);
  if (Array.isArray(allocations)) {
    for (const a of allocations) {
      if (a && a.month) rawList.push(a.month);
    }
  }
  if (month) rawList.push(month);
  const validMonths = Array.from(new Set(
    rawList.map((m) => String(m || '').slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m))
  )).sort((a, b) => monthSeq(a) - monthSeq(b));
  const cleanExtra = normalizeExtraItems(extraItems);
  const extraCount = cleanExtra.length;
  const extraSuffix = extraCount > 0 ? ` + ${extraCount} ${extraCount === 1 ? 'item' : 'items'}` : '';
  const extraTipLines = cleanExtra.map((it) => `${formatExtraItemTypeLabel(it.type)} — ${it.name} (${formatINR(it.amount)})`);

  if (t === 'AD') {
    return { label: 'Admission fee', tooltip: 'Admission fee', pillClass: 'neutral', monthsList: validMonths };
  }
  if (t === 'UPGRADE') {
    return { label: 'Level upgrade', tooltip: 'Level upgrade', pillClass: 'sky', monthsList: validMonths };
  }
  if (t === 'WA') {
    const fullList = validMonths.map(formatShortMonthYear).join(', ');
    return {
      label: 'Late fee waiver',
      tooltip: fullList ? `Late fee waiver (${fullList})` : 'Late fee waiver',
      pillClass: 'waived',
      monthsList: validMonths
    };
  }
  if (t === 'KIDS_MONTHLY') {
    let baseLabel = 'Monthly fee';
    let baseTooltip = 'Monthly fee';
    if (validMonths.length === 1) {
      const mText = formatShortMonthYear(validMonths[0]);
      baseLabel = extraCount > 0 ? 'Monthly fee' : `Monthly fee - ${mText}`;
      baseTooltip = `Monthly fee - ${mText}`;
    } else if (validMonths.length > 1) {
      const fullList = validMonths.map(formatShortMonthYear).join(', ');
      const isContinuous = validMonths.every((m, idx) => idx === 0 || monthSeq(m) === monthSeq(validMonths[idx - 1]) + 1);
      baseLabel = isContinuous
        ? (extraCount > 0 ? `Monthly fee (${validMonths.length} mo)` : `Monthly fee - ${formatBreakPeriod(validMonths[0], validMonths[validMonths.length - 1])}`)
        : `Monthly fee - ${validMonths.length} months`;
      baseTooltip = fullList;
    }
    const label = `${baseLabel}${extraSuffix}`;
    const tooltip = extraTipLines.length ? [baseTooltip, ...extraTipLines].join('\n') : baseTooltip;
    return {
      label,
      tooltip,
      pillClass: 'paid',
      monthsList: validMonths
    };
  }
  const fallback = t || 'Fee payment';
  return { label: fallback, tooltip: fallback, pillClass: 'sky', monthsList: validMonths };
}

export function formatBreakStatusText(studentOrBreak, asOfDate) {
  const fromYM = studentOrBreak?.startMonth || studentOrBreak?.breakFrom || '';
  const toYM = studentOrBreak?.plannedEndMonth || studentOrBreak?.endMonth || studentOrBreak?.breakTo || '';
  const period = (fromYM || toYM) ? ` (${formatBreakPeriod(fromYM, toYM)})` : '';
  if (isBreakOverdueReturn(studentOrBreak, asOfDate)) {
    return `On Break${period} · Rejoin overdue`;
  }
  return `On Break${period}`;
}

// Compute allowed start month and explanatory message under Rule 1 & Rule 3:
// Breaks ALWAYS start from the NEXT month or later; current month can never become a break month.
export function computeStartBreakRange({ requestDate, today } = {}) {
  const todayStr = today || localToday();
  const currentYM = todayStr.slice(0, 7);
  const reqYM = (requestDate && /^\d{4}-\d{2}/.test(requestDate)) ? requestDate.slice(0, 7) : currentYM;
  const anchorYM = reqYM > currentYM ? reqYM : currentYM;
  const minStartMonth = addMonthsYM(currentYM, 1);
  const autoStartMonth = addMonthsYM(anchorYM, 1);
  const anchorLabel = formatLongMonthYear(anchorYM);
  const startLabel = formatShortMonthYear(autoStartMonth);
  const notice = `${anchorLabel} is charged in full; break starts ${startLabel}`;
  return { currentYM, anchorYM, minStartMonth, autoStartMonth, notice };
}

export function isBreakOverdueReturn(record, asOfDate) {
  if (!record) return false;
  const st = String(record.status || '').toLowerCase().trim();
  const isOngoingBreak = (st === 'break' || st === 'active' || st === 'approved') && !record.actualReturnDate && !record.actualReturnMonth;
  if (!isOngoingBreak) return false;
  const endYM = String(record.plannedEndMonth || record.endMonth || record.breakTo || '').slice(0, 7);
  if (!endYM) return false;
  const curYM = String(asOfDate || localToday()).slice(0, 7);
  return curYM > endYM;
}

export function isOngoingBreakRecord(br) {
  if (!br) return false;
  const st = String(br.status || '').toLowerCase().trim();
  return (st === 'active' || st === 'approved') && !br.actualReturnDate && !br.actualReturnMonth;
}

function isBreakRejoinedInMonth(br, curYM) {
  if (!br || !curYM) return false;
  if (isOngoingBreakRecord(br) || String(br.status || '').toLowerCase() !== 'completed') return false;
  const retM = String(br.actualReturnMonth || '').slice(0, 7);
  const resM = String(br.resumedAtISO || '').slice(0, 7);
  return retM === curYM || resM === curYM;
}

// Single source of truth for Unique Kids breaks across Break Management and Dashboard.
// Filters strictly to non-deleted `ctx === 'school'` students and deduplicates synthetic fallbacks.
export function normalizeKidsBreaks({ students = [], breaks = [], asOfDate } = {}) {
  const today = String(asOfDate || localToday()).slice(0, 10);
  const eligibleStudents = (students || []).filter((s) =>
    s && (!s.ctx || s.ctx === 'school') && String(s.status || 'active').toLowerCase() !== 'deleted'
  );
  const byDocId = new Map();
  const byCode = new Map();
  eligibleStudents.forEach((s) => {
    if (s.id) byDocId.set(s.id, s);
    if (s.studentId) byCode.set(String(s.studentId), s);
  });

  const seenIds = new Set();
  const hasActiveStudentDocId = new Set();
  const normalized = [];

  for (const raw of (breaks || [])) {
    if (!raw || (raw.ctx && raw.ctx !== 'school')) continue;
    if (raw.id && seenIds.has(raw.id)) continue;
    const stu = byDocId.get(raw.studentId)
      || (raw.studentCode ? byCode.get(String(raw.studentCode)) : null)
      || (raw.studentId ? byCode.get(String(raw.studentId)) : null)
      || null;
    if (!stu) continue; // exclude orphan or deleted-student break records

    if (raw.id) seenIds.add(raw.id);
    const stuSt = String(stu.status || 'active').toLowerCase();
    const stuPermanentlyClosed = ['ended', 'completed', 'dropped'].includes(stuSt);
    let rec = { ...raw, _student: stu };
    if (isOngoingBreakRecord(rec) && stuPermanentlyClosed) {
      rec = { ...rec, status: 'completed' };
    }
    if (isOngoingBreakRecord(rec)) {
      if (hasActiveStudentDocId.has(stu.id)) continue;
      hasActiveStudentDocId.add(stu.id);
    }
    rec._isOngoing = isOngoingBreakRecord(rec);
    rec._isOverdue = rec._isOngoing && isBreakOverdueReturn(rec, today);
    normalized.push(rec);
  }

  for (const stu of eligibleStudents) {
    if (String(stu.status || 'active').toLowerCase() === 'break' && !hasActiveStudentDocId.has(stu.id)) {
      hasActiveStudentDocId.add(stu.id);
      const syn = {
        id: 'legacy-' + stu.id,
        ctx: 'school',
        studentId: stu.id,
        studentCode: stu.studentId || '',
        studentName: stu.name || '',
        startMonth: stu.breakFrom || '',
        endMonth: stu.breakTo || '',
        plannedEndMonth: stu.breakTo || '',
        reason: stu.breakReason || 'Student break',
        status: 'active',
        startedBy: stu.breakStartedBy || '',
        _synthetic: true,
        _student: stu,
        _isOngoing: true,
        _isOverdue: false
      };
      syn._isOverdue = isBreakOverdueReturn(syn, today);
      normalized.push(syn);
    }
  }

  normalized.sort((a, b) => {
    const ao = a._isOngoing ? 0 : 1;
    const bo = b._isOngoing ? 0 : 1;
    if (ao !== bo) return ao - bo;
    return String(b.startMonth || '').localeCompare(String(a.startMonth || ''));
  });
  return normalized;
}

export function summarizeKidsBreaks({ students = [], breaks = [], asOfDate } = {}) {
  const today = String(asOfDate || localToday()).slice(0, 10);
  const curYM = today.slice(0, 7);
  const normalizedBreaks = normalizeKidsBreaks({ students, breaks, asOfDate: today });
  const ongoingBreaks = normalizedBreaks.filter((b) => b._isOngoing);
  const overdueBreaks = ongoingBreaks.filter((b) => b._isOverdue);
  const withinPeriodBreaks = ongoingBreaks.filter((b) => !b._isOverdue);
  const completedBreaks = normalizedBreaks.filter((b) => !b._isOngoing && String(b.status || '').toLowerCase() === 'completed');
  const rejoinedThisMonthBreaks = completedBreaks.filter((b) => isBreakRejoinedInMonth(b, curYM));
  return {
    asOfDate: today,
    normalizedBreaks,
    ongoingBreaks,
    withinPeriodBreaks,
    overdueBreaks,
    completedBreaks,
    rejoinedThisMonthBreaks,
    onBreakCount: ongoingBreaks.length,
    notRejoinedCount: overdueBreaks.length,
    withinPeriodCount: withinPeriodBreaks.length,
    completedCount: completedBreaks.length,
    rejoinedThisMonthCount: rejoinedThisMonthBreaks.length,
    totalCount: normalizedBreaks.length
  };
}

// Allowed options and default for "First monthly billing month" dropdown (Kids Admissions & Upgrades):
// - Only TWO options are allowed: next month (+1) or month after next (+2) from anchor date.
// - Full / Difference payment -> default is month after next (+2 months; gap month in between).
// - No payment -> default is next month (+1 month).
export function computeBillingStartBounds({ anchorDate, today, paymentMode = 'full', mode = 'admission' } = {}) {
  const refDate = anchorDate || today || localToday();
  const anchorYM = String(refDate).slice(0, 7);
  const nextMonthYM = addMonthsYM(anchorYM, 1);
  const afterNextMonthYM = addMonthsYM(anchorYM, 2);
  const modeKey = String(paymentMode || 'full').toLowerCase().trim();
  const defaultYM = modeKey === 'none' ? nextMonthYM : afterNextMonthYM;
  return {
    anchorYM,
    mode,
    paymentMode: modeKey,
    nextMonthYM,
    afterNextMonthYM,
    options: [nextMonthYM, afterNextMonthYM],
    defaultYM,
    minYM: nextMonthYM,
    maxYM: afterNextMonthYM
  };
}

// ---------- bill month helpers ----------

// Is a given month a "billing month" (opened on the 1st)?
// A month is billable once we reach its 1st day.
export function monthIsOpen(monthISO) {
  const today = localToday();
  return monthSeq(monthISO) <= monthSeq(today);
}

// Due date for a month: fixed via KIDS_BILLING_RULES (YYYY-MM-10)
export function dueDateForMonth(monthISO) {
  return fixedKidsDueDateForMonth(monthISO);
}

function fmtMonthLabel(monthISO) {
  if (!monthISO) return '';
  const m = /^(\d{4})-(\d{2})/.exec(String(monthISO));
  if (!m) return String(monthISO);
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(dt);
}

// Days late for a given month (as of asOfDate or today in org timezone).
// 0 = on or before KIDS_BILLING_RULES.dueDay (10th); 1+ = calendar days after due day.
export function daysLate(monthISO, asOfDate) {
  if (!monthISO) return 0;
  const today = asOfDate || localToday();
  const due = dueDateForMonth(monthISO);
  return fineFor(due, today);
}

// ---------- bill generation ----------

// Generate bills for a student from startMonth to endMonth (inclusive), skipping
// break months and already-existing bills. Idempotent.
// Returns array of created bill refs.
export async function generateStudentBills(tx, {
  studentId, studentCode = '', enrolmentId = '', courseId = '', courseName = '', courseLevelName = '',
  batchId = '', batchName = '', monthlyFee = 0, startMonth, endMonth, breakMonths = new Set()
}) {
  const existing = await getDocs(query(collection(db, 'bills'),
    where('studentId', '==', studentId),
    where('month', '>=', startMonth),
    where('month', '<=', endMonth)));
  const existingMonths = new Set(existing.docs.map(d => d.data().month));
  if (studentCode && studentCode !== studentId) {
    const existingCode = await getDocs(query(collection(db, 'bills'),
      where('studentId', '==', studentCode),
      where('month', '>=', startMonth),
      where('month', '<=', endMonth)));
    existingCode.docs.forEach(d => existingMonths.add(d.data().month));
  }

  const created = [];
  let m = startMonth;
  while (monthSeq(m) <= monthSeq(endMonth)) {
    if (breakMonths.has(m)) { m = nextMonth(m); continue; }
    if (existingMonths.has(m)) { m = nextMonth(m); continue; }
    if (!monthIsOpen(m)) { m = nextMonth(m); continue; } // don't bill future months before opening

    const billId = `${studentId}_${m}`;
    const billRef = doc(db, BILLS_COL, billId);
    const billObj = {
      id: billRef.id, ctx: 'school', studentId, ...(studentCode ? { studentCode } : {}),
      enrolmentId, courseId, courseName, courseLevelName,
      batchId, batchName, month: m, monthlyFee: rupees(monthlyFee),
      status: 'unpaid', dueDate: dueDateForMonth(m),
      lateFee: 0, paidAmount: 0,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    };
    tx.set(billRef, billObj);
    created.push(billObj);
    m = nextMonth(m);
  }
  return created;
}

// Compute late fee for an unpaid or partial bill as of today (0 for paid/stopped/break-waived).
export function computeLateFee(bill, asOfDate) {
  if (!bill) return 0;
  const st = String(bill.status || 'unpaid').toLowerCase();
  if (st !== 'unpaid' && st !== 'partial') return 0;
  const lateFinePerDay = KIDS_BILLING_RULES.lateFinePerDay;
  if (lateFinePerDay <= 0) return 0;
  const dl = daysLate(bill.month, asOfDate);
  return dl > 0 ? rupees(dl * lateFinePerDay) : 0;
}

// ---------- payment recording ----------

// Record a payment against a bill. Handles allocation (bill first, then oldest unpaid).
// Returns { paymentId, allocations: [{billId, amount, lateFeeCovered}] }.
export async function recordPayment(tx, {
  studentId, amount, receivedDate, receivedBy, receivedByName = '', receivedByDesignation = '',
  mode = 'cash', txnId = '', remarks = '', allocation = 'auto'
}) {
  amount = rupees(amount);
  const cleanMode = String(mode || 'cash').toLowerCase().trim() || 'cash';
  const cleanTxn = cleanMode !== 'cash' ? String(txnId || '').trim() : '';
  const cleanRemarks = String(remarks || '').trim();
  let remaining = amount;
  const allocations = [];

  // Get all unpaid/partially-paid bills for this student, oldest first
  const billsSnap = await getDocs(query(collection(db, BILLS_COL),
    where('studentId', '==', studentId),
    where('status', 'in', ['unpaid', 'partial'])));
  const bills = billsSnap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => monthSeq(a.month) - monthSeq(b.month));

  for (const bill of bills) {
    if (remaining <= 0) break;
    const billLate = computeLateFee(bill);
    const billDue = Math.max(0, rupees(bill.monthlyFee) + billLate - rupees(bill.waivedAmount || 0));
    const billRemaining = rupees(billDue) - rupees(bill.paidAmount || 0);
    if (billRemaining <= 0) continue;
    const payThis = Math.min(remaining, billRemaining);
    const lateCovered = Math.min(payThis, billLate);
    const feeCovered = payThis - lateCovered;

    const allocRef = doc(collection(db, PAYMENTS_COL));
    tx.set(allocRef, {
      id: allocRef.id, ctx: 'school', studentId, billId: bill.id, month: bill.month,
      amount: rupees(payThis), lateFeeCovered: rupees(lateCovered),
      feeCovered: rupees(feeCovered), mode: cleanMode,
      ...(cleanTxn ? { txnId: cleanTxn } : { txnId: '' }),
      ...(cleanRemarks ? { remarks: cleanRemarks } : {}),
      receivedDate, receivedBy,
      ...(receivedByName ? { receivedByName } : {}),
      ...(receivedByDesignation ? { recordedByDesignation: receivedByDesignation } : {}),
      createdAt: serverTimestamp()
    });

    const newPaid = rupees(bill.paidAmount || 0) + payThis;
    const newStatus = newPaid >= billDue ? 'paid' : 'partial';
    tx.update(doc(db, BILLS_COL, bill.id), {
      paidAmount: rupees(newPaid), status: newStatus, paymentMode: cleanMode,
      ...(cleanTxn ? { txnId: cleanTxn } : {}),
      updatedAt: serverTimestamp()
    });

    allocations.push({
      billId: bill.id, month: bill.month, amount: rupees(payThis),
      lateFeeCovered: rupees(lateCovered), feeCovered: rupees(feeCovered)
    });
    remaining = rupees(remaining - payThis);
  }

  const payRef = doc(collection(db, PAYMENTS_COL));
  tx.set(payRef, {
    id: payRef.id, ctx: 'school', studentId, totalAmount: amount, receivedDate, receivedBy,
    mode: cleanMode, txnId: cleanTxn, ...(cleanRemarks ? { remarks: cleanRemarks } : {}),
    ...(receivedByName ? { receivedByName } : {}),
    ...(receivedByDesignation ? { recordedByDesignation: receivedByDesignation } : {}),
    allocations: allocations.map(a => ({ billId: a.billId, amount: a.amount })),
    createdAt: serverTimestamp()
  });

  return { paymentId: payRef.id, allocations, remaining: rupees(remaining) };
}

/**
 * Fetches unpaid/partial Unique Kids monthly bills for a student sorted oldest first.
 */
export async function fetchOpenKidsBillsForStudent(student) {
  if (!student) return [];
  const keys = [...new Set([student.id, student.studentId].filter(Boolean))];
  const bills = [];
  for (const k of keys) {
    const snap = await getDocs(query(
      collection(db, BILLS_COL),
      where('studentId', '==', k),
      where('status', 'in', ['unpaid', 'partial'])
    )).catch(() => null);
    if (snap) {
      snap.docs.forEach((d) => {
        if (!bills.some((x) => x.id === d.id)) bills.push({ id: d.id, ...d.data() });
      });
    }
  }
  return bills.sort((a, b) => monthSeq(a.month) - monthSeq(b.month));
}

/**
 * Atomically records payment for a specific Unique Kids monthly bill inside a Firestore transaction,
 * generating a sequential Kids receipt number (`UK<YY>MN-<CENTRE>-<NNNN>`), saving payment mode +
 * transaction ID, handling optional Super Admin late-fine waiver, and updating bill status.
 */
export async function recordKidsBillPayment({
  studentDoc,
  bill,
  mode = 'cash',
  txnId = '',
  remarks = '',
  waived = false,
  waiverReason = '',
  extraItems = [],
  paymentDate,
  userEmail = '',
  userName = '',
  userDesignation = '',
  userRole = ''
} = {}) {
  if (!studentDoc || !studentDoc.id) throw new Error('Student record is required.');
  if (!bill || !bill.id) throw new Error('Select a monthly bill to pay.');

  const cleanExtra = normalizeExtraItems(extraItems);
  const extraItemsTotal = sumExtraItemsTotal(cleanExtra);
  const payDate = paymentDate || localToday();
  const cleanMode = String(mode || 'cash').toLowerCase().trim() || 'cash';
  const cleanTxn = cleanMode !== 'cash' ? String(txnId || '').trim() : '';
  const cleanRemarks = String(remarks || '').trim();
  const cleanEmail = String(userEmail || '').toLowerCase().trim();
  const cleanWaiverReason = waived ? String(waiverReason || '').trim() : '';
  if (waived && !cleanWaiverReason) throw new Error('Waiver reason is required to waive late fine.');

  return runTransaction(db, async (tx) => {
    const billRef = doc(db, BILLS_COL, bill.id);
    const liveBillSnap = await tx.get(billRef);
    if (!liveBillSnap.exists()) throw new Error('Monthly bill no longer exists.');
    const liveBill = { id: liveBillSnap.id, ...liveBillSnap.data() };
    const st = String(liveBill.status || 'unpaid').toLowerCase();
    if (st === 'break-waived') {
      throw new Error('Break months carry ₹0 fee and cannot be collected.');
    }
    if (st !== 'unpaid' && st !== 'partial') {
      throw new Error('This monthly bill has already been settled.');
    }

    // Unique Kids operates exclusively at Head Office; always use fixed 'HO' for new receipts.
    const centreCode = 'HO';
    const rc = await readReceiptNo(tx, { org: 'school', type: 'MN', branchCode: centreCode, date: payDate });

    const monthlyFee = rupees(liveBill.monthlyFee || 0);
    const priorPaid = rupees(liveBill.paidAmount || 0);
    const priorWaived = rupees(liveBill.waivedAmount || 0);
    const baseRemaining = Math.max(0, rupees(monthlyFee - priorPaid - priorWaived));
    const computedLate = computeLateFee(liveBill, payDate);
    const waivedAmt = (waived && computedLate > 0) ? rupees(computedLate) : 0;
    const latePaid = (waived && computedLate > 0) ? 0 : rupees(computedLate);
    const billPaidNow = rupees(baseRemaining + latePaid);
    const totalPaid = rupees(billPaidNow + extraItemsTotal);
    if (totalPaid <= 0 && waivedAmt <= 0) {
      throw new Error('Nothing due for this monthly bill.');
    }

    const allocRef = doc(collection(db, PAYMENTS_COL));
    writeCounter(tx, rc.ref, rc.next, { org: 'school', type: 'MN', branchCode: centreCode, date: payDate });

    tx.set(allocRef, {
      id: allocRef.id,
      ctx: 'school',
      type: 'KIDS_MONTHLY',
      studentId: studentDoc.id,
      studentDocId: studentDoc.id,
      ...(studentDoc.studentId ? { studentCode: studentDoc.studentId } : {}),
      ...(liveBill.courseId || studentDoc.courseId ? { courseId: liveBill.courseId || studentDoc.courseId } : {}),
      ...(liveBill.courseLevelName || liveBill.courseName || studentDoc.courseName ? { courseName: liveBill.courseLevelName || liveBill.courseName || studentDoc.courseName } : {}),
      billId: liveBill.id,
      month: liveBill.month || '',
      receiptNo: rc.receiptNo,
      receiptCentreCode: centreCode,
      amount: totalPaid,
      totalAmount: totalPaid,
      feeCovered: baseRemaining,
      lateFeeCovered: latePaid,
      ...(cleanExtra.length ? { extraItems: cleanExtra, extraItemsTotal } : {}),
      lateFeeWaived: waivedAmt,
      waived: waivedAmt > 0,
      waiverReason: cleanWaiverReason,
      mode: cleanMode,
      txnId: cleanTxn,
      remarks: cleanRemarks || (liveBill.month ? `Monthly fee (${liveBill.month})` : 'Monthly fee'),
      receivedDate: payDate,
      receivedBy: cleanEmail,
      ...(userName ? { receivedByName: userName } : {}),
      ...(userDesignation ? { recordedByDesignation: userDesignation } : {}),
      ...(userRole ? { receivedByRole: userRole } : {}),
      createdAt: serverTimestamp()
    });

    tx.update(billRef, {
      ctx: 'school',
      paidAmount: rupees(priorPaid + billPaidNow),
      lateFee: rupees(latePaid),
      ...(waivedAmt > 0 ? { lateFeeWaived: rupees((liveBill.lateFeeWaived || 0) + waivedAmt), waived: true, waiverReason: cleanWaiverReason } : {}),
      status: 'paid',
      receiptNo: rc.receiptNo,
      lastPaymentId: allocRef.id,
      paymentMode: cleanMode,
      txnId: cleanTxn,
      updatedAt: serverTimestamp(),
      updatedBy: cleanEmail
    });

    if (waivedAmt > 0) {
      const waiverRef = doc(collection(db, WAIVERS_COL));
      tx.set(waiverRef, {
        id: waiverRef.id,
        ctx: 'school',
        studentId: studentDoc.id,
        ...(studentDoc.studentId ? { studentCode: studentDoc.studentId } : {}),
        billId: liveBill.id,
        month: liveBill.month || '',
        amount: waivedAmt,
        reason: cleanWaiverReason,
        receiptNo: rc.receiptNo,
        waivedBy: cleanEmail,
        ...(userName ? { waivedByName: userName } : {}),
        ...(userDesignation ? { waivedByDesignation: userDesignation } : {}),
        ...(userRole ? { waivedByRole: userRole } : {}),
        waivedAt: payDate,
        createdAt: serverTimestamp()
      });
    }

    return {
      studentDocId: studentDoc.id,
      paymentId: allocRef.id,
      billId: liveBill.id,
      month: liveBill.month || '',
      receiptNo: rc.receiptNo,
      feeCovered: baseRemaining,
      lateFeePaid: latePaid,
      lateFeeWaived: waivedAmt,
      extraItems: cleanExtra,
      extraItemsTotal,
      totalPaid,
      mode: cleanMode,
      txnId: cleanTxn
    };
  });
}

/**
 * Atomically records payment across multiple open Unique Kids monthly bills under one
 * sequential Kids receipt (`UK<YY>MN-HO-<NNNN>`), updating all bills inside one transaction.
 */
export async function recordKidsAllBillsPayment({
  studentDoc,
  bills = [],
  mode = 'cash',
  txnId = '',
  remarks = '',
  waived = false,
  waiverReason = '',
  extraItems = [],
  paymentDate,
  userEmail = '',
  userName = '',
  userDesignation = '',
  userRole = ''
} = {}) {
  if (!studentDoc || !studentDoc.id) throw new Error('Student record is required.');
  const targetBills = (Array.isArray(bills) ? bills : [])
    .filter((b) => b && b.id)
    .slice()
    .sort((a, b) => monthSeq(a.month) - monthSeq(b.month));
  if (!targetBills.length) throw new Error('No open monthly bills selected.');
  if (targetBills.length === 1) {
    const single = await recordKidsBillPayment({
      studentDoc,
      bill: targetBills[0],
      mode,
      txnId,
      remarks,
      waived,
      waiverReason,
      extraItems,
      paymentDate,
      userEmail,
      userName,
      userDesignation,
      userRole
    });
    return { ...single, billIds: [single.billId], months: single.month ? [single.month] : [] };
  }

  const cleanExtra = normalizeExtraItems(extraItems);
  const extraItemsTotal = sumExtraItemsTotal(cleanExtra);
  const payDate = paymentDate || localToday();
  const cleanMode = String(mode || 'cash').toLowerCase().trim() || 'cash';
  const cleanTxn = cleanMode !== 'cash' ? String(txnId || '').trim() : '';
  const cleanRemarks = String(remarks || '').trim();
  const cleanEmail = String(userEmail || '').toLowerCase().trim();
  const cleanWaiverReason = waived ? String(waiverReason || '').trim() : '';
  if (waived && !cleanWaiverReason) throw new Error('Waiver reason is required to waive late fine.');

  return runTransaction(db, async (tx) => {
    const liveBills = [];
    for (const b of targetBills) {
      const bRef = doc(db, BILLS_COL, b.id);
      const snap = await tx.get(bRef);
      if (!snap.exists()) throw new Error(`Monthly bill ${b.month || b.id} no longer exists.`);
      const data = { id: snap.id, _ref: bRef, ...snap.data() };
      const st = String(data.status || 'unpaid').toLowerCase();
      if (st === 'break-waived') {
        throw new Error(`Break month (${formatShortMonthYear(data.month) || data.id}) carries ₹0 fee and cannot be collected.`);
      }
      if (st !== 'unpaid' && st !== 'partial') {
        throw new Error(`Bill for ${formatShortMonthYear(data.month) || data.id} has already been settled.`);
      }
      liveBills.push(data);
    }

    const centreCode = 'HO';
    const rc = await readReceiptNo(tx, { org: 'school', type: 'MN', branchCode: centreCode, date: payDate });

    let totalFeeCovered = 0;
    let totalLatePaid = 0;
    let totalLateWaived = 0;
    const allocations = [];
    const waiverPayloads = [];
    const billUpdates = [];

    for (const lb of liveBills) {
      const monthlyFee = rupees(lb.monthlyFee || 0);
      const priorPaid = rupees(lb.paidAmount || 0);
      const priorWaived = rupees(lb.waivedAmount || 0);
      const baseRem = Math.max(0, rupees(monthlyFee - priorPaid - priorWaived));
      const compLate = computeLateFee(lb, payDate);
      const bWaived = (waived && compLate > 0) ? rupees(compLate) : 0;
      const bLatePaid = (waived && compLate > 0) ? 0 : rupees(compLate);
      const bPaidNow = rupees(baseRem + bLatePaid);

      totalFeeCovered = rupees(totalFeeCovered + baseRem);
      totalLatePaid = rupees(totalLatePaid + bLatePaid);
      totalLateWaived = rupees(totalLateWaived + bWaived);

      allocations.push({
        billId: lb.id,
        month: lb.month || '',
        monthlyFee,
        feeCovered: baseRem,
        lateFeeCovered: bLatePaid,
        lateFeeWaived: bWaived,
        amountPaid: bPaidNow
      });

      billUpdates.push({
        ref: lb._ref,
        priorPaid,
        bPaidNow,
        bLatePaid,
        bWaived,
        priorWaivedField: rupees(lb.lateFeeWaived || 0)
      });

      if (bWaived > 0) {
        waiverPayloads.push({ billId: lb.id, month: lb.month || '', amount: bWaived });
      }
    }

    const totalPaid = rupees(totalFeeCovered + totalLatePaid + extraItemsTotal);
    if (totalPaid <= 0 && totalLateWaived <= 0) {
      throw new Error('Nothing due for the selected monthly bills.');
    }

    const months = liveBills.map((lb) => lb.month).filter(Boolean);
    const periodLabel = months.length > 1
      ? `${formatShortMonthYear(months[0])} – ${formatShortMonthYear(months[months.length - 1])}`
      : (formatShortMonthYear(months[0]) || 'Monthly bills');

    const payRef = doc(collection(db, PAYMENTS_COL));
    writeCounter(tx, rc.ref, rc.next, { org: 'school', type: 'MN', branchCode: centreCode, date: payDate });

    tx.set(payRef, {
      id: payRef.id,
      ctx: 'school',
      type: 'KIDS_MONTHLY',
      studentId: studentDoc.id,
      studentDocId: studentDoc.id,
      ...(studentDoc.studentId ? { studentCode: studentDoc.studentId } : {}),
      ...(liveBills[0]?.courseId || studentDoc.courseId ? { courseId: liveBills[0]?.courseId || studentDoc.courseId } : {}),
      ...(liveBills[0]?.courseLevelName || liveBills[0]?.courseName || studentDoc.courseName ? { courseName: liveBills[0]?.courseLevelName || liveBills[0]?.courseName || studentDoc.courseName } : {}),
      billIds: liveBills.map((lb) => lb.id),
      months,
      allocations,
      receiptNo: rc.receiptNo,
      receiptCentreCode: centreCode,
      amount: totalPaid,
      totalAmount: totalPaid,
      feeCovered: totalFeeCovered,
      lateFeeCovered: totalLatePaid,
      ...(cleanExtra.length ? { extraItems: cleanExtra, extraItemsTotal } : {}),
      lateFeeWaived: totalLateWaived,
      waived: totalLateWaived > 0,
      waiverReason: cleanWaiverReason,
      mode: cleanMode,
      txnId: cleanTxn,
      remarks: cleanRemarks || `Monthly fees (${periodLabel})`,
      receivedDate: payDate,
      receivedBy: cleanEmail,
      ...(userName ? { receivedByName: userName } : {}),
      ...(userDesignation ? { recordedByDesignation: userDesignation } : {}),
      ...(userRole ? { receivedByRole: userRole } : {}),
      createdAt: serverTimestamp()
    });

    for (const u of billUpdates) {
      tx.update(u.ref, {
        ctx: 'school',
        paidAmount: rupees(u.priorPaid + u.bPaidNow),
        lateFee: u.bLatePaid,
        ...(u.bWaived > 0 ? { lateFeeWaived: rupees(u.priorWaivedField + u.bWaived), waived: true, waiverReason: cleanWaiverReason } : {}),
        status: 'paid',
        receiptNo: rc.receiptNo,
        lastPaymentId: payRef.id,
        paymentMode: cleanMode,
        txnId: cleanTxn,
        updatedAt: serverTimestamp(),
        updatedBy: cleanEmail
      });
    }

    for (const wp of waiverPayloads) {
      const wRef = doc(collection(db, WAIVERS_COL));
      tx.set(wRef, {
        id: wRef.id,
        ctx: 'school',
        studentId: studentDoc.id,
        ...(studentDoc.studentId ? { studentCode: studentDoc.studentId } : {}),
        billId: wp.billId,
        month: wp.month,
        amount: wp.amount,
        reason: cleanWaiverReason,
        receiptNo: rc.receiptNo,
        waivedBy: cleanEmail,
        ...(userName ? { waivedByName: userName } : {}),
        ...(userDesignation ? { waivedByDesignation: userDesignation } : {}),
        ...(userRole ? { waivedByRole: userRole } : {}),
        waivedAt: payDate,
        createdAt: serverTimestamp()
      });
    }

    return {
      studentDocId: studentDoc.id,
      paymentId: payRef.id,
      billIds: liveBills.map((lb) => lb.id),
      months,
      month: months.length === 1 ? months[0] : '',
      allocations,
      receiptNo: rc.receiptNo,
      feeCovered: totalFeeCovered,
      lateFeePaid: totalLatePaid,
      lateFeeWaived: totalLateWaived,
      totalPaid,
      mode: cleanMode,
      txnId: cleanTxn
    };
  });
}

// ---------- overdue listing ----------

// Get all overdue unpaid bills for a student (with late fee computed).
export async function getOverdueBills(studentId) {
  const snap = await getDocs(query(collection(db, BILLS_COL),
    where('studentId', '==', studentId),
    where('status', 'in', ['unpaid', 'partial'])));
  const bills = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return bills.filter(b => daysLate(b.month) > 0).map(b => ({
    ...b, lateFee: computeLateFee(b), totalDue: rupees(b.monthlyFee) + computeLateFee(b),
    daysLate: daysLate(b.month)
  }));
}

// ---------- waiver ----------

// Apply a waiver to a bill (reduce outstanding amount). Cannot waive more than outstanding.
export async function applyWaiver(tx, { studentId, billId, amount, reason, waivedBy, waivedAt }) {
  const billRef = doc(db, BILLS_COL, billId);
  const snap = await tx.get(billRef);
  if (!snap.exists()) throw new Error('Bill not found.');
  const bill = snap.data();
  const outstanding = rupees(bill.monthlyFee) + computeLateFee(bill) - rupees(bill.paidAmount || 0);
  amount = rupees(amount);
  if (amount > outstanding) throw new Error('Cannot waive more than outstanding amount (?' + outstanding + ').');

  const waiverRef = doc(collection(db, WAIVERS_COL));
  tx.set(waiverRef, {
    id: waiverRef.id, studentId, billId, amount, reason,
    waivedBy, waivedAt, createdAt: serverTimestamp()
  });
  tx.update(billRef, {
    waivedAmount: rupees((bill.waivedAmount || 0) + amount),
    updatedAt: serverTimestamp(), updatedBy: waivedBy
  });
  return { waiverId: waiverRef.id, amount, remaining: rupees(outstanding - amount) };
}

// ---------- shared Pending & Ledger builders for Unique Kids ----------

export function isKidsStudentEligible(student) {
  if (!student) return false;
  const st = String(student.status || 'active').toLowerCase().trim();
  return st === 'active';
}

export function resolveEffectiveBreakMonthRange(br) {
  if (!br) return [];
  const st = String(br.status || '').toLowerCase().trim();
  const start = String(br.startMonth || br.breakFrom || '').slice(0, 7);
  const plannedEnd = String(br.plannedEndMonth || br.endMonth || br.breakTo || '').slice(0, 7);
  if (!start || !plannedEnd) return [];

  if (st === 'active' || st === 'approved') {
    return ymRange(start, plannedEnd);
  }
  if (st === 'completed') {
    const retM = String(br.actualReturnMonth || (br.actualReturnDate ? br.actualReturnDate.slice(0, 7) : '')).slice(0, 7);
    if (!retM) {
      const eff = String(br.effectiveEndMonth || plannedEnd).slice(0, 7);
      return monthSeq(eff) >= monthSeq(start) ? ymRange(start, eff) : [];
    }
    // Rejoin month itself is charged in FULL; all months from startMonth up to < rejoinMonth stay paused/unbilled.
    const lastPaused = addMonthsYM(retM, -1);
    if (monthSeq(lastPaused) < monthSeq(start)) return [];
    return ymRange(start, lastPaused);
  }
  return [];
}

export function buildApprovedBreakMonthsMap(breaks = []) {
  const byStudent = new Map();
  for (const br of (breaks || [])) {
    if (!br) continue;
    const months = resolveEffectiveBreakMonthRange(br);
    if (!months.length) continue;
    const keys = [br.studentId, br.studentCode].filter(Boolean);
    for (const key of keys) {
      if (!byStudent.has(key)) byStudent.set(key, new Set());
      const set = byStudent.get(key);
      for (const m of months) set.add(m);
    }
  }
  return byStudent;
}

export function computeKidsStudentDues(student, bills = [], breaks = [], asOfDate) {
  const today = asOfDate || localToday();
  const breakMap = buildApprovedBreakMonthsMap(breaks);
  const breakSet = new Set([
    ...(breakMap.get(student?.id) || []),
    ...(student?.studentId ? (breakMap.get(student.studentId) || []) : [])
  ]);
  const keys = new Set([student?.id, student?.studentId].filter(Boolean));
  let baseDue = 0;
  let lateFeeDue = 0;
  let billCount = 0;
  for (const b of (bills || [])) {
    if (!b || !keys.has(b.studentId)) continue;
    const st = String(b.status || 'unpaid').toLowerCase();
    if (st !== 'unpaid' && st !== 'partial') continue;
    if (breakSet.has(b.month)) continue;
    const fee = rupees(b.monthlyFee || 0);
    const paid = rupees(b.paidAmount || 0);
    const waived = rupees(b.waivedAmount || 0);
    const rem = Math.max(0, rupees(fee - paid - waived));
    const lf = computeLateFee(b, today);
    if (rem <= 0 && lf <= 0) continue;
    baseDue = rupees(baseDue + rem);
    lateFeeDue = rupees(lateFeeDue + lf);
    billCount += 1;
  }
  return {
    baseDue,
    lateFeeDue,
    totalDue: rupees(baseDue + lateFeeDue),
    billCount
  };
}

// Idempotently generate open monthly bills for active Kids students (`ctx === 'school'`).
// Never bills future months (> currentMonth), ended/completed/dropped students,
// students currently on break (even past plannedEndMonth), or months inside a break range.
export async function syncOpenKidsBills(dbInstance, {
  students = [],
  bills = [],
  breaks = [],
  asOfDate
} = {}) {
  const targetDb = dbInstance || db;
  const today = asOfDate || localToday();
  const currentMonth = today.slice(0, 7);
  const breakMap = buildApprovedBreakMonthsMap(breaks);

  const existingByStudentMonth = new Map();
  for (const b of (bills || [])) {
    if (!b || !b.studentId || !b.month) continue;
    if (!existingByStudentMonth.has(b.studentId)) existingByStudentMonth.set(b.studentId, new Set());
    existingByStudentMonth.get(b.studentId).add(b.month);
  }

  const newBills = [];
  for (const s of (students || [])) {
    if (!s || (s.ctx && s.ctx !== 'school')) continue;
    if (!isKidsStudentEligible(s)) continue; // skips 'break', 'ended', 'completed', 'dropped'

    const startMonth = s.firstMonthlyMonth || firstMonthlyMonth(s.admissionDate);
    if (!startMonth || !/^\d{4}-\d{2}$/.test(startMonth)) continue;
    if (monthSeq(startMonth) > monthSeq(currentMonth)) continue;

    const monthlyFee = rupees(s.monthlyFee || 0);
    const existingForStudent = new Set([
      ...(existingByStudentMonth.get(s.id) || []),
      ...(s.studentId ? (existingByStudentMonth.get(s.studentId) || []) : [])
    ]);
    const breakForStudent = new Set([
      ...(breakMap.get(s.id) || []),
      ...(s.studentId ? (breakMap.get(s.studentId) || []) : [])
    ]);

    let m = startMonth;
    let guard = 0;
    while (m && monthSeq(m) <= monthSeq(currentMonth) && guard < 120) {
      if (!existingForStudent.has(m) && !breakForStudent.has(m)) {
        const billId = `${s.id}_${m}`;
        const billRef = doc(targetDb, BILLS_COL, billId);
        newBills.push({
          ref: billRef,
          data: {
            id: billRef.id,
            ctx: 'school',
            studentId: s.id,
            ...(s.studentId ? { studentCode: s.studentId } : {}),
            enrolmentId: s.activeEnrolmentId || '',
            courseId: s.courseId || '',
            courseName: s.courseName || s.courseLevelName || '',
            courseLevelName: s.courseLevelName || s.courseName || '',
            batchId: s.batchId || '',
            batchName: s.batchName || '',
            month: m,
            monthlyFee,
            status: 'unpaid',
            dueDate: dueDateForMonth(m),
            lateFee: 0,
            paidAmount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          }
        });
        existingForStudent.add(m);
      }
      m = addMonthsYM(m, 1);
      guard += 1;
    }
  }

  if (newBills.length > 0) {
    for (let i = 0; i < newBills.length; i += 400) {
      const wb = writeBatch(targetDb);
      newBills.slice(i, i + 400).forEach((item) => wb.set(item.ref, item.data));
      await wb.commit();
    }
  }

  return newBills.map((x) => ({
    ...x.data,
    createdAt: { seconds: Math.floor(Date.now() / 1000) }
  }));
}

async function queryStudentDocs(targetDb, colName, student) {
  const keys = [...new Set([student.id, student.studentId].filter(Boolean))];
  const out = [];
  for (const k of keys) {
    const snap = await getDocs(query(collection(targetDb, colName), where('studentId', '==', k)));
    snap.docs.forEach((d) => {
      if (!out.some((x) => x.id === d.id)) out.push({ id: d.id, _ref: d.ref, ...d.data() });
    });
  }
  return out;
}

export async function startKidsBreak({
  db: dbOverride,
  student,
  startMonth,
  plannedEndMonth,
  reason,
  actorEmail = 'admin',
  actorName = '',
  actorDesignation = '',
  asOfDate
} = {}) {
  const targetDb = dbOverride || db;
  if (!student || !student.id) throw new Error('Student record is required.');
  const curYM = String(asOfDate || localToday()).slice(0, 7);
  const minAllowedStart = addMonthsYM(curYM, 1);
  if (!startMonth || !/^\d{4}-\d{2}$/.test(startMonth)) throw new Error('Select a break start month.');
  if (monthSeq(startMonth) < monthSeq(minAllowedStart)) {
    throw new Error(`Break cannot start in the current or past month. Earliest start month is ${formatShortMonthYear(minAllowedStart)}.`);
  }
  if (!plannedEndMonth || !/^\d{4}-\d{2}$/.test(plannedEndMonth) || monthSeq(plannedEndMonth) < monthSeq(startMonth)) {
    throw new Error('Planned end month must be the same as or after start month.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Enter a reason for the break.');

  const [bills, existingBreaks] = await Promise.all([
    queryStudentDocs(targetDb, BILLS_COL, student),
    queryStudentDocs(targetDb, BREAKS_COL, student)
  ]);

  const activeExisting = existingBreaks.find((b) => ['active', 'approved'].includes(String(b.status || '').toLowerCase()) && !b.actualReturnDate);
  if (activeExisting || String(student.status || '').toLowerCase() === 'break') {
    throw new Error('Student already has an active break. Resume the existing break before starting another.');
  }

  const ymList = ymRange(startMonth, plannedEndMonth);
  const ymSet = new Set(ymList);
  const breakRef = doc(collection(targetDb, BREAKS_COL));
  const nowIso = new Date().toISOString();

  const wb = writeBatch(targetDb);
  let cancelledCount = 0;
  for (const b of bills) {
    if (ymSet.has(b.month) && String(b.status || '').toLowerCase() === 'unpaid' && !(Number(b.paidAmount || 0) > 0)) {
      wb.update(b._ref, {
        ctx: 'school',
        status: 'break-waived',
        breakId: breakRef.id,
        cancelReason: 'Student break: ' + cleanReason,
        stoppedAt: serverTimestamp(),
        stoppedBy: actorEmail,
        updatedAt: serverTimestamp()
      });
      cancelledCount += 1;
    }
  }

  const breakPayload = {
    id: breakRef.id,
    ctx: 'school',
    studentId: student.id,
    studentCode: student.studentId || '',
    studentName: student.name || '',
    startMonth,
    endMonth: plannedEndMonth,
    plannedEndMonth,
    effectiveEndMonth: plannedEndMonth,
    actualReturnDate: null,
    actualReturnMonth: null,
    endedEarly: false,
    reason: cleanReason,
    status: 'active',
    billsWaived: cancelledCount,
    startedBy: actorEmail,
    startedByName: actorName || '',
    startedByDesignation: actorDesignation || '',
    startedAtISO: nowIso,
    startedAt: serverTimestamp(),
    resumedBy: null,
    resumedAt: null,
    resumedAtISO: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  wb.set(breakRef, breakPayload);

  const histEntry = {
    breakId: breakRef.id,
    from: startMonth,
    to: plannedEndMonth,
    actualReturnDate: null,
    actualReturnMonth: null,
    reason: cleanReason,
    status: 'active',
    by: actorEmail,
    byName: actorName || '',
    at: nowIso,
    billsCancelled: cancelledCount
  };

  wb.update(doc(targetDb, STUDENTS_COL, student.id), {
    ...(student.ctx ? {} : { ctx: 'school' }),
    ...(student.branchId ? {} : { branchId: 'HO', branchName: 'Head Office' }),
    status: 'break',
    activeBreakId: breakRef.id,
    breakFrom: startMonth,
    breakTo: plannedEndMonth,
    breakReason: cleanReason,
    breakStartedBy: actorEmail,
    breakApprovedAt: serverTimestamp(),
    breakHistory: arrayUnion(histEntry),
    updatedAt: serverTimestamp(),
    updatedBy: actorEmail
  });

  await wb.commit();
  return { breakId: breakRef.id, breakDoc: breakPayload, billsWaived: cancelledCount };
}

export async function resumeKidsBreak({
  db: dbOverride,
  student,
  breakDoc = null,
  returnDate,
  actorEmail = 'admin',
  actorName = '',
  actorDesignation = '',
  asOfDate
} = {}) {
  const targetDb = dbOverride || db;
  if (!student || !student.id) throw new Error('Student record is required.');
  if (!returnDate || !/^\d{4}-\d{2}-\d{2}$/.test(returnDate)) throw new Error('Select a valid return date.');

  const rejoinMonth = returnDate.slice(0, 7);
  const currentMonth = String(asOfDate || localToday()).slice(0, 7);
  const nowIso = new Date().toISOString();

  const [bills, existingBreaks] = await Promise.all([
    queryStudentDocs(targetDb, BILLS_COL, student),
    queryStudentDocs(targetDb, BREAKS_COL, student)
  ]);

  const resolvedFromDb =
    (breakDoc?.id ? existingBreaks.find((b) => b.id === breakDoc.id) : null)
    || existingBreaks.find((b) => student.activeBreakId && b.id === student.activeBreakId)
    || existingBreaks.find((b) => ['active', 'approved'].includes(String(b.status || '').toLowerCase()) && !b.actualReturnDate)
    || null;
  const targetBreak = resolvedFromDb || breakDoc || null;
  const targetRef = targetBreak?._ref || (targetBreak?.id ? doc(targetDb, BREAKS_COL, targetBreak.id) : null);

  const startMonth = targetBreak?.startMonth || student.breakFrom || rejoinMonth;
  const plannedEnd = targetBreak?.plannedEndMonth || targetBreak?.endMonth || student.breakTo || rejoinMonth;
  const effectiveEndMonth = monthSeq(rejoinMonth) > monthSeq(startMonth) ? addMonthsYM(rejoinMonth, -1) : null;
  const endedEarly = monthSeq(rejoinMonth) <= monthSeq(plannedEnd);

  const wb = writeBatch(targetDb);

  if (targetRef) {
    wb.update(targetRef, {
      ctx: 'school',
      status: 'completed',
      actualReturnDate: returnDate,
      actualReturnMonth: rejoinMonth,
      effectiveEndMonth,
      endedEarly,
      resumedBy: actorEmail,
      resumedByName: actorName || '',
      resumedByDesignation: actorDesignation || '',
      resumedAtISO: nowIso,
      resumedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } else {
    const legacyRef = doc(collection(targetDb, BREAKS_COL));
    wb.set(legacyRef, {
      id: legacyRef.id,
      ctx: 'school',
      studentId: student.id,
      studentCode: student.studentId || '',
      studentName: student.name || '',
      startMonth,
      endMonth: plannedEnd,
      plannedEndMonth: plannedEnd,
      effectiveEndMonth,
      actualReturnDate: returnDate,
      actualReturnMonth: rejoinMonth,
      endedEarly,
      reason: student.breakReason || 'Student break',
      status: 'completed',
      startedBy: student.breakStartedBy || actorEmail,
      startedAtISO: null,
      resumedBy: actorEmail,
      resumedByName: actorName || '',
      resumedByDesignation: actorDesignation || '',
      resumedAtISO: nowIso,
      resumedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  // Restore any paused/cancelled break bills from rejoinMonth onward so rejoin month is billed in FULL.
  const touchedMonths = new Set();
  for (const b of bills) {
    touchedMonths.add(b.month);
    const st = String(b.status || '').toLowerCase();
    if (monthSeq(b.month) >= monthSeq(rejoinMonth) && (st === 'break-waived' || st === 'cancelled')) {
      wb.update(b._ref, {
        ctx: 'school',
        status: 'unpaid',
        cancelReason: null,
        breakId: null,
        stoppedAt: null,
        stoppedBy: null,
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail
      });
    }
  }

  // Create full monthly bills for any open months from rejoinMonth up to currentMonth missing a bill doc.
  const otherBreaks = existingBreaks.filter((b) => !targetBreak || b.id !== targetBreak.id);
  const otherBreakMap = buildApprovedBreakMonthsMap(otherBreaks);
  const skipOther = new Set([
    ...(otherBreakMap.get(student.id) || []),
    ...(student.studentId ? (otherBreakMap.get(student.studentId) || []) : [])
  ]);

  const createdMonths = [];
  if (monthSeq(rejoinMonth) <= monthSeq(currentMonth)) {
    let m = rejoinMonth;
    let guard = 0;
    while (m && monthSeq(m) <= monthSeq(currentMonth) && guard < 120) {
      if (!touchedMonths.has(m) && !skipOther.has(m)) {
        const billRef = doc(targetDb, BILLS_COL, `${student.id}_${m}`);
        wb.set(billRef, {
          id: billRef.id,
          ctx: 'school',
          studentId: student.id,
          ...(student.studentId ? { studentCode: student.studentId } : {}),
          enrolmentId: student.activeEnrolmentId || '',
          courseId: student.courseId || '',
          courseName: student.courseName || student.courseLevelName || '',
          courseLevelName: student.courseLevelName || student.courseName || '',
          batchId: student.batchId || '',
          batchName: student.batchName || '',
          month: m,
          monthlyFee: rupees(student.monthlyFee || 0),
          status: 'unpaid',
          dueDate: dueDateForMonth(m),
          lateFee: 0,
          paidAmount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        createdMonths.push(m);
      }
      m = addMonthsYM(m, 1);
      guard += 1;
    }
  }

  // Update breakHistory array cleanly if matching entry exists, else leave past entries intact and append completion detail
  const existingHist = Array.isArray(student.breakHistory) ? student.breakHistory.slice() : [];
  let matchedIdx = -1;
  for (let i = existingHist.length - 1; i >= 0; i--) {
    const h = existingHist[i];
    if ((targetBreak && h.breakId === targetBreak.id) || (!h.actualReturnDate && h.from === startMonth && h.to === plannedEnd)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx !== -1) {
    existingHist[matchedIdx] = {
      ...existingHist[matchedIdx],
      status: 'completed',
      actualReturnDate: returnDate,
      actualReturnMonth: rejoinMonth,
      effectiveEndMonth,
      endedEarly,
      resumedBy: actorEmail,
      resumedByName: actorName || '',
      resumedAt: nowIso
    };
  } else {
    existingHist.push({
      breakId: targetBreak?.id || null,
      from: startMonth,
      to: plannedEnd,
      actualReturnDate: returnDate,
      actualReturnMonth: rejoinMonth,
      effectiveEndMonth,
      endedEarly,
      reason: student.breakReason || targetBreak?.reason || 'Student break',
      status: 'completed',
      by: student.breakStartedBy || actorEmail,
      resumedBy: actorEmail,
      resumedByName: actorName || '',
      resumedAt: nowIso
    });
  }

  wb.update(doc(targetDb, STUDENTS_COL, student.id), {
    ...(student.ctx ? {} : { ctx: 'school' }),
    ...(student.branchId ? {} : { branchId: 'HO', branchName: 'Head Office' }),
    status: 'active',
    activeBreakId: null,
    breakFrom: null,
    breakTo: null,
    breakReason: null,
    breakReturnDate: returnDate,
    breakReturnMonth: rejoinMonth,
    breakResumedBy: actorEmail,
    breakResumedAt: serverTimestamp(),
    breakHistory: existingHist,
    updatedAt: serverTimestamp(),
    updatedBy: actorEmail
  });

  await wb.commit();
  return { rejoinMonth, endedEarly, effectiveEndMonth, createdMonths };
}

/**
 * Updates the planned end month for an ongoing Unique Kids break (future months only).
 */
export async function extendKidsBreak({
  db: dbOverride,
  student,
  breakDoc = null,
  newEndMonth,
  actorEmail = 'admin',
  actorName = '',
  actorDesignation = '',
  asOfDate
} = {}) {
  const targetDb = dbOverride || db;
  if (!student || !student.id) throw new Error('Student record is required.');
  if (!newEndMonth || !/^\d{4}-\d{2}$/.test(newEndMonth)) throw new Error('Select a valid planned end month.');

  const curYM = String(asOfDate || localToday()).slice(0, 7);
  const minFutureYM = addMonthsYM(curYM, 1);
  if (monthSeq(newEndMonth) < monthSeq(minFutureYM)) {
    throw new Error(`Only future months (from ${formatShortMonthYear(minFutureYM)} onward) can be chosen when extending a break.`);
  }

  const [bills, existingBreaks] = await Promise.all([
    queryStudentDocs(targetDb, BILLS_COL, student),
    queryStudentDocs(targetDb, BREAKS_COL, student)
  ]);

  const targetBreak =
    (breakDoc?.id ? existingBreaks.find((b) => b.id === breakDoc.id) : null)
    || existingBreaks.find((b) => student.activeBreakId && b.id === student.activeBreakId)
    || existingBreaks.find((b) => ['active', 'approved'].includes(String(b.status || '').toLowerCase()) && !b.actualReturnDate)
    || null;

  if (!targetBreak) {
    throw new Error('Active break record not found for this student.');
  }

  const startMonth = String(targetBreak.startMonth || student.breakFrom || '').slice(0, 7);
  const previousEndMonth = String(targetBreak.plannedEndMonth || targetBreak.endMonth || student.breakTo || '').slice(0, 7);
  if (startMonth && monthSeq(newEndMonth) < monthSeq(startMonth)) {
    throw new Error(`Planned end month must be on or after ${formatShortMonthYear(startMonth)}.`);
  }
  if (previousEndMonth && newEndMonth === previousEndMonth) {
    throw new Error('Select a different planned end month to update the break.');
  }

  const ymSet = new Set(startMonth ? ymRange(startMonth, newEndMonth) : [newEndMonth]);
  const nowIso = new Date().toISOString();
  const wb = writeBatch(targetDb);

  for (const b of bills) {
    const bStatus = String(b.status || '').toLowerCase();
    if (ymSet.has(b.month) && bStatus === 'unpaid' && !(Number(b.paidAmount || 0) > 0)) {
      wb.update(b._ref, {
        ctx: 'school',
        status: 'break-waived',
        breakId: targetBreak.id,
        cancelReason: 'Student break: ' + (targetBreak.reason || student.breakReason || 'Student break'),
        stoppedAt: serverTimestamp(),
        stoppedBy: actorEmail,
        updatedAt: serverTimestamp()
      });
    } else if (
      b.breakId === targetBreak.id &&
      bStatus === 'break-waived' &&
      monthSeq(b.month) > monthSeq(newEndMonth) &&
      monthSeq(b.month) <= monthSeq(curYM)
    ) {
      wb.update(b._ref, {
        ctx: 'school',
        status: 'unpaid',
        cancelReason: null,
        breakId: null,
        stoppedAt: null,
        stoppedBy: null,
        updatedAt: serverTimestamp(),
        updatedBy: actorEmail
      });
    }
  }

  const targetRef = targetBreak._ref || doc(targetDb, BREAKS_COL, targetBreak.id);
  wb.update(targetRef, {
    ctx: 'school',
    endMonth: newEndMonth,
    plannedEndMonth: newEndMonth,
    effectiveEndMonth: newEndMonth,
    extendedBy: actorEmail,
    extendedByName: actorName || '',
    extendedByDesignation: actorDesignation || '',
    extendedAtISO: nowIso,
    updatedAt: serverTimestamp()
  });

  const existingHist = Array.isArray(student.breakHistory) ? student.breakHistory.slice() : [];
  let matchedIdx = -1;
  for (let i = existingHist.length - 1; i >= 0; i--) {
    const h = existingHist[i];
    if ((targetBreak.id && h.breakId === targetBreak.id) || (!h.actualReturnDate && h.from === startMonth && h.to === previousEndMonth)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx !== -1) {
    existingHist[matchedIdx] = {
      ...existingHist[matchedIdx],
      to: newEndMonth,
      extendedBy: actorEmail,
      extendedAt: nowIso
    };
  }

  wb.update(doc(targetDb, STUDENTS_COL, student.id), {
    ...(student.ctx ? {} : { ctx: 'school' }),
    ...(student.branchId ? {} : { branchId: 'HO', branchName: 'Head Office' }),
    breakTo: newEndMonth,
    breakHistory: existingHist,
    updatedAt: serverTimestamp(),
    updatedBy: actorEmail
  });

  await wb.commit();
  return { breakId: targetBreak.id, startMonth, previousEndMonth, newEndMonth };
}

export async function upgradeKidsPackage({
  db: dbOverride,
  student,
  currentCourse,
  newCourse,
  newBatch,
  billingStartMonth,
  defaultStartMonth,
  paymentMode = 'difference',
  diffCharge = 0,
  mode = 'cash',
  txnId = '',
  remarks = '',
  noPaymentReason = '',
  noPaymentOther = '',
  actorEmail = 'admin',
  actorName = '',
  actorDesignation = '',
  actorRole = '',
  paidDate,
  asOfDate
} = {}) {
  const targetDb = dbOverride || db;
  if (!student || !student.id) throw new Error('Student record is required.');
  if (!newCourse || !newCourse.id) throw new Error('Select the destination level.');
  if (!newBatch || !newBatch.id) throw new Error('Select the destination batch.');
  if (!billingStartMonth || !/^\d{4}-\d{2}$/.test(billingStartMonth)) throw new Error('Select when the new monthly fee starts.');

  // Save-time enforcement: read live student & courses documents so tampered/stale UI state cannot downgrade or skip rank.
  const studentRef = doc(targetDb, STUDENTS_COL, student.id);
  const targetCourseRef = doc(targetDb, COURSES_COL, newCourse.id);
  const [liveStudentSnap, liveTargetCourseSnap] = await Promise.all([
    getDoc(studentRef).catch(() => null),
    getDoc(targetCourseRef).catch(() => null)
  ]);
  const liveStudent = (liveStudentSnap && liveStudentSnap.exists())
    ? { id: liveStudentSnap.id, ...liveStudentSnap.data() }
    : student;
  const curCourseId = liveStudent.courseId || student.courseId || '';
  const liveCurCourseSnap = curCourseId
    ? await getDoc(doc(targetDb, COURSES_COL, curCourseId)).catch(() => null)
    : null;
  const authCurCourse = (liveCurCourseSnap && liveCurCourseSnap.exists())
    ? { id: liveCurCourseSnap.id, ...liveCurCourseSnap.data() }
    : (currentCourse || null);
  const authNewCourse = (liveTargetCourseSnap && liveTargetCourseSnap.exists())
    ? { id: liveTargetCourseSnap.id, ...liveTargetCourseSnap.data() }
    : newCourse;

  const preRankCheck = validateCourseUpgrade(authCurCourse, authNewCourse);
  if (!preRankCheck.ok) throw new Error(preRankCheck.error);

  const effNewCourse = authNewCourse;
  const today = asOfDate || paidDate || localToday();
  const currentMonth = today.slice(0, 7);
  const newMonthly = rupees(effNewCourse.monthlyFee || 0);
  const prevPaid = rupees(liveStudent.actualAmountReceived ?? liveStudent.admissionFee ?? 0);
  const newConfiguredAdm = rupees(effNewCourse.admissionFee || 0);
  const charge = rupees(diffCharge || 0);
  const cleanMode = charge > 0 ? (String(mode || 'cash').toLowerCase().trim() || 'cash') : '';
  const cleanTxn = (charge > 0 && cleanMode !== 'cash') ? String(txnId || '').trim() : '';
  const cleanRemarks = String(remarks || '').trim();

  const [bills, enrols, breaks] = await Promise.all([
    queryStudentDocs(targetDb, BILLS_COL, student),
    queryStudentDocs(targetDb, ENROLMENTS_COL, student),
    queryStudentDocs(targetDb, BREAKS_COL, student)
  ]);

  const prevEndMonth = addMonthsYM(billingStartMonth, -1);
  const breakMap = buildApprovedBreakMonthsMap(breaks);
  const skipSet = new Set([
    ...(breakMap.get(student.id) || []),
    ...(student.studentId ? (breakMap.get(student.studentId) || []) : [])
  ]);
  const newEnrolRef = doc(collection(targetDb, ENROLMENTS_COL));
  const nowIso = new Date().toISOString();

  function applyUpgradeWrites(writer, { payRef = null, receiptNo = '', centreCode = '' } = {}) {
    for (const en of enrols) {
      if (String(en.status || '').toLowerCase() === 'active') {
        writer.update(en._ref, {
          status: 'upgraded',
          billingTo: prevEndMonth,
          upgradedAt: serverTimestamp(),
          upgradedBy: actorEmail,
          updatedAt: serverTimestamp()
        });
      }
    }

    writer.set(newEnrolRef, {
      id: newEnrolRef.id,
      ctx: 'school',
      studentId: student.id,
      studentCode: student.studentId || '',
      type: 'upgrade',
      courseId: newCourse.id,
      courseName: newCourse.name || newCourse.id,
      courseLevelName: newCourse.name || newCourse.id,
      batchId: newBatch.id,
      batchName: newBatch.name || newBatch.id,
      admissionFee: charge,
      monthlyFee: newMonthly,
      firstMonthlyMonth: billingStartMonth,
      defaultFirstMonthlyMonth: defaultStartMonth || billingStartMonth,
      firstMonthlyChangedFromDefault: Boolean(defaultStartMonth && billingStartMonth !== defaultStartMonth),
      billingFrom: billingStartMonth,
      billingTo: null,
      status: 'active',
      previousCourseId: student.courseId || '',
      previousCourseName: student.courseName || '',
      createdAt: serverTimestamp(),
      createdBy: actorEmail
    });

    // Update untouched unpaid bills from billingStartMonth onward to the new level & monthly fee (no double billing),
    // leaving earlier months untouched on the old package.
    const existingMonthSet = new Set();
    for (const b of bills) {
      existingMonthSet.add(b.month);
      if (monthSeq(b.month) >= monthSeq(billingStartMonth) && String(b.status || '').toLowerCase() === 'unpaid' && !(Number(b.paidAmount || 0) > 0)) {
        writer.update(b._ref, {
          ctx: 'school',
          enrolmentId: newEnrolRef.id,
          courseId: newCourse.id,
          courseName: newCourse.name || newCourse.id,
          courseLevelName: newCourse.name || newCourse.id,
          batchId: newBatch.id,
          batchName: newBatch.name || newBatch.id,
          monthlyFee: newMonthly,
          updatedAt: serverTimestamp(),
          updatedBy: actorEmail
        });
      }
    }

    // Generate open bills >= billingStartMonth up to currentMonth if active and not on break.
    if (isKidsStudentEligible(student) && monthSeq(billingStartMonth) <= monthSeq(currentMonth)) {
      let m = billingStartMonth;
      let guard = 0;
      while (m && monthSeq(m) <= monthSeq(currentMonth) && guard < 120) {
        if (!existingMonthSet.has(m) && !skipSet.has(m)) {
          const bRef = doc(targetDb, BILLS_COL, `${student.id}_${m}`);
          writer.set(bRef, {
            id: bRef.id,
            ctx: 'school',
            studentId: student.id,
            ...(student.studentId ? { studentCode: student.studentId } : {}),
            enrolmentId: newEnrolRef.id,
            courseId: newCourse.id,
            courseName: newCourse.name || newCourse.id,
            courseLevelName: newCourse.name || newCourse.id,
            batchId: newBatch.id,
            batchName: newBatch.name || newBatch.id,
            month: m,
            monthlyFee: newMonthly,
            status: 'unpaid',
            dueDate: dueDateForMonth(m),
            lateFee: 0,
            paidAmount: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
        m = addMonthsYM(m, 1);
        guard += 1;
      }
    }

    if (charge > 0 && payRef) {
      writer.set(payRef, {
        id: payRef.id,
        ctx: 'school',
        type: 'UPGRADE',
        studentId: student.id,
        studentDocId: student.id,
        studentCode: student.studentId || '',
        courseId: newCourse.id,
        courseName: newCourse.name || newCourse.id,
        receiptNo,
        receiptCentreCode: centreCode,
        amount: charge,
        feeCovered: charge,
        totalAmount: charge,
        paymentMode,
        mode: cleanMode,
        paymentMethod: cleanMode,
        txnId: cleanTxn,
        receivedDate: today,
        receivedBy: actorEmail,
        ...(actorName ? { receivedByName: actorName } : {}),
        ...(actorDesignation ? { recordedByDesignation: actorDesignation } : {}),
        ...(actorRole ? { receivedByRole: actorRole } : {}),
        remarks: cleanRemarks || `Level upgrade (${student.courseName || '-'} -> ${newCourse.name || newCourse.id})`,
        createdAt: serverTimestamp()
      });
    }

    const prevCourseId = liveStudent.courseId || student.courseId || '';
    const prevCourseName = liveStudent.courseName || liveStudent.courseLevelName || authCurCourse?.name || '';
    const prevStartYM = liveStudent.firstMonthlyMonth || firstMonthlyMonth(liveStudent.admissionDate) || '';
    const prevCourseBills = bills.filter((b) => {
      if (b.courseId && prevCourseId) return b.courseId === prevCourseId;
      if (prevStartYM && b.month && monthSeq(b.month) < monthSeq(billingStartMonth)) return true;
      return false;
    });
    const prevBillsPaid = rupees(prevCourseBills.reduce((sum, b) => sum + rupees(b.paidAmount || 0), 0));
    const prevBillsDue = rupees(prevCourseBills.reduce((sum, b) => {
      const st = String(b.status || '').toLowerCase();
      if (st !== 'unpaid' && st !== 'partial') return sum;
      return sum + Math.max(0, rupees(b.monthlyFee || 0) - rupees(b.paidAmount || 0) - rupees(b.waivedAmount || 0));
    }, 0));
    const prevActiveEnrol = enrols.find((e) => String(e.status || '').toLowerCase() === 'active');

    writer.update(doc(targetDb, STUDENTS_COL, student.id), {
      ...(student.ctx ? {} : { ctx: 'school' }),
      ...(student.branchId ? {} : { branchId: 'HO', branchName: 'Head Office' }),
      courseId: newCourse.id,
      courseName: newCourse.name || newCourse.id,
      courseLevelName: newCourse.name || newCourse.id,
      batchId: newBatch.id,
      batchName: newBatch.name || newBatch.id,
      monthlyFee: newMonthly,
      configuredAdmissionFee: newConfiguredAdm,
      firstMonthlyMonth: billingStartMonth,
      defaultFirstMonthlyMonth: defaultStartMonth || billingStartMonth,
      firstMonthlyChangedFromDefault: Boolean(defaultStartMonth && billingStartMonth !== defaultStartMonth),
      activeEnrolmentId: newEnrolRef.id,
      upgradeDifferencePaid: rupees(Number(student.upgradeDifferencePaid || 0) + charge),
      actualAmountReceived: rupees(prevPaid + charge),
      courseHistory: arrayUnion({
        courseId: prevCourseId,
        courseName: prevCourseName,
        levelNumber: authCurCourse?.levelNumber ?? liveStudent.levelNumber ?? null,
        batchId: liveStudent.batchId || student.batchId || '',
        batchName: liveStudent.batchName || student.batchName || '',
        startDate: prevStartYM || liveStudent.admissionDate || '',
        endDate: prevEndMonth || '',
        monthlyFee: rupees(liveStudent.monthlyFee || authCurCourse?.monthlyFee || 0),
        admissionFeePaid: prevPaid,
        paidTotal: rupees(prevPaid + prevBillsPaid),
        dueTotal: prevBillsDue,
        reason: 'upgraded',
        toCourseId: newCourse.id,
        toCourseName: newCourse.name || newCourse.id,
        enrolmentId: prevActiveEnrol?.id || liveStudent.activeEnrolmentId || '',
        recordedAt: nowIso
      }),
      packageHistory: arrayUnion({
        type: 'upgrade',
        fromCourseId: student.courseId || '',
        fromCourseName: student.courseName || '',
        toCourseId: newCourse.id,
        toCourseName: newCourse.name || newCourse.id,
        toBatchId: newBatch.id,
        toBatchName: newBatch.name || newBatch.id,
        newMonthlyFee: newMonthly,
        billingStartMonth,
        defaultStartMonth: defaultStartMonth || billingStartMonth,
        changedFromDefault: Boolean(defaultStartMonth && billingStartMonth !== defaultStartMonth),
        paymentMode,
        diffPaid: charge,
        ...(charge > 0 ? { mode: cleanMode, txnId: cleanTxn, receiptNo, paymentId: payRef?.id || '' } : {}),
        noPaymentReason: noPaymentReason || '',
        noPaymentOther: noPaymentOther || '',
        by: actorEmail,
        at: nowIso
      }),
      updatedAt: serverTimestamp(),
      updatedBy: actorEmail
    });
  }

  let paymentId = '';
  let receiptNo = '';

  if (charge > 0) {
    await runTransaction(targetDb, async (tx) => {
      const centreCode = 'HO';
      const [txStuSnap, txTargetSnap, rc] = await Promise.all([
        tx.get(studentRef),
        tx.get(targetCourseRef),
        readReceiptNo(tx, { org: 'school', type: 'UP', branchCode: centreCode, date: today })
      ]);
      const txStu = txStuSnap.exists() ? { id: txStuSnap.id, ...txStuSnap.data() } : liveStudent;
      const txCurId = txStu.courseId || curCourseId;
      const txCurSnap = txCurId ? await tx.get(doc(targetDb, COURSES_COL, txCurId)) : null;
      const txCurCourse = (txCurSnap && txCurSnap.exists()) ? { id: txCurSnap.id, ...txCurSnap.data() } : authCurCourse;
      const txTargetCourse = txTargetSnap.exists() ? { id: txTargetSnap.id, ...txTargetSnap.data() } : effNewCourse;
      const txRankCheck = validateCourseUpgrade(txCurCourse, txTargetCourse);
      if (!txRankCheck.ok) throw new Error(txRankCheck.error);
      const payRef = doc(collection(targetDb, PAYMENTS_COL));
      paymentId = payRef.id;
      receiptNo = rc.receiptNo;
      writeCounter(tx, rc.ref, rc.next, { org: 'school', type: 'UP', branchCode: centreCode, date: today });
      applyUpgradeWrites(tx, { payRef, receiptNo, centreCode });
    });
  } else {
    const wb = writeBatch(targetDb);
    applyUpgradeWrites(wb);
    await wb.commit();
  }

  return {
    enrolmentId: newEnrolRef.id,
    billingStartMonth,
    charge,
    paymentId,
    receiptNo,
    studentDocId: student.id,
    studentId: student.studentId || ''
  };
}

export function evaluateKidsPendingBills({ students = [], bills = [], breaks = [], asOfDate } = {}) {
  const today = asOfDate || localToday();
  const currentMonth = today.slice(0, 7);
  const byDocId = new Map();
  const byCode = new Map();
  for (const s of (students || [])) {
    if (s.id) byDocId.set(s.id, s);
    if (s.studentId) byCode.set(String(s.studentId), s);
  }
  const breakMap = buildApprovedBreakMonthsMap(breaks);

  const items = [];
  for (const bill of (bills || [])) {
    if (!bill) continue;
    const st = String(bill.status || 'unpaid').toLowerCase();
    if (st !== 'unpaid' && st !== 'partial') continue;

    const student = byDocId.get(bill.studentId) || byCode.get(String(bill.studentId || ''));
    if (student && !isKidsStudentEligible(student)) continue;
    if (!student) continue; // ignore orphan bills of deleted students

    const breakSet = breakMap.get(student.id) || breakMap.get(student.studentId);
    if (breakSet && breakSet.has(bill.month)) continue;

    const dueDate = dueDateForMonth(bill.month);
    const feeTotal = rupees(bill.monthlyFee || 0);
    const paidAmt = rupees(bill.paidAmount || 0);
    const waivedAmt = rupees(bill.waivedAmount || 0);
    const baseRemaining = Math.max(0, rupees(feeTotal - paidAmt - waivedAmt));
    const dl = daysLate(bill.month, today);
    const lf = computeLateFee(bill, today);

    if (baseRemaining <= 0 && lf <= 0) continue;

    let status = 'upcoming';
    if (today > dueDate && dl > 0) status = 'overdue';
    else if (bill.month <= currentMonth) status = 'due';

    items.push({
      ctx: 'school',
      billId: bill.id,
      studentDocId: student.id,
      studentId: student.studentId || student.id,
      studentName: student.name || 'Student',
      phone: student.phone || '',
      branchId: student.branchId || 'HO',
      branchCode: 'HO',
      branchName: student.branchName || 'Head Office',
      courseId: bill.courseId || student.courseId || '',
      courseName: bill.courseLevelName || bill.courseName || student.courseName || '',
      batchId: bill.batchId || student.batchId || '',
      batchName: bill.batchName || student.batchName || '',
      sessionId: '',
      sessionName: 'Monthly Billing',
      kind: 'KIDS_MONTHLY',
      whatIsDue: `Monthly Fee (${bill.month || ''})`,
      month: bill.month || '',
      dueDate,
      opens: bill.month ? bill.month + '-01' : dueDate,
      daysLate: status === 'overdue' ? dl : 0,
      lateFee: status === 'overdue' ? lf : 0,
      amount: baseRemaining,
      totalPayable: rupees(baseRemaining + (status === 'overdue' ? lf : 0)),
      status,
      bill,
      student
    });
  }
  return items;
}

export function buildKidsPaymentLedger({ students = [], admissionPayments = [], paymentsDocs = [], waiversDocs = [] } = {}) {
  const byDocId = new Map();
  const byCode = new Map();
  for (const s of (students || [])) {
    if (s.id) byDocId.set(s.id, s);
    if (s.studentId) byCode.set(String(s.studentId), s);
  }
  const resolveStudent = (p) => byDocId.get(p.studentDocId || p.studentId) || byCode.get(String(p.studentId || '')) || null;

  const entries = [];

  const toSec = (ts) => (ts?.seconds) || (typeof ts?.toMillis === 'function' ? Math.floor(ts.toMillis() / 1000) : 0);

  // 1. Kids admission payments (students/{id}/payment/payment)
  for (const ap of (admissionPayments || [])) {
    const s = resolveStudent(ap);
    if (!s) continue;
    const amt = rupees(ap.actualAmountReceived ?? ap.receivedTotal ?? ap.admissionFee ?? 0);
    if (amt <= 0) continue; // Free/no-payment exemptions are not money received
    const date = ap.admissionDate || s.admissionDate || '';
    entries.push({
      id: ap.id || 'adm-' + s.id,
      ctx: 'school',
      date,
      receiptNo: ap.receiptNo || s.receiptNo || '',
      studentDocId: s.id,
      studentId: s.studentId || s.id,
      studentName: s.name || 'Student',
      phone: s.phone || '',
      branchId: s.branchId || 'HO',
      branchCode: 'HO',
      branchName: s.branchName || 'Head Office',
      homeBranchId: s.branchId || 'HO',
      homeBranchCode: 'HO',
      homeBranchName: s.branchName || 'Head Office',
      collectedAtType: 'head_office',
      collectedAtBranchId: 'HO',
      collectedAtBranchCode: 'HO',
      collectedAtBranchName: 'Head Office',
      collectedByRole: String(ap.recordedByRole || '').toLowerCase(),
      isCrossBranch: false,
      courseId: s.courseId || '',
      courseName: s.courseLevelName || s.courseName || '',
      type: 'AD',
      typeLabel: formatKidsPaymentForLabel({ type: 'AD' }).label,
      typeTooltip: 'Admission fee',
      mode: String(ap.mode || ap.paymentMethod || ((ap.paymentMode === 'full' || ap.paymentMode === 'difference') ? 'cash' : (ap.paymentMode || 'cash'))).toLowerCase(),
      txnId: ap.txnId || '',
      amount: amt,
      lateFeePaid: 0,
      lateFeeWaived: 0,
      totalReceived: amt,
      isPureWaiver: false,
      recordedBy: (ap.createdBy || s.createdBy || '').toLowerCase(),
      recordedByName: ap.receivedByName || ap.recordedByName || '',
      recordedByDesignation: ap.recordedByDesignation || '',
      remarks: ap.paymentRemarks || ap.remarks || (ap.paymentMode === 'difference' ? 'Upgrade difference admission fee' : 'Admission fee'),
      receiptRoute: `#/school-admissions/${encodeURIComponent(s.id)}/receipt`,
      createdAtSec: toSec(ap.createdAt)
    });
  }

  // 2. Root `payments` collection (deduplicate allocation vs parent summary records)
  const allocs = [];
  const summaries = [];
  for (const p of (paymentsDocs || [])) {
    if (p.billId || p.month) allocs.push(p);
    else summaries.push(p);
  }
  const allocKeys = new Set(allocs.map(a => `${a.studentId || ''}|${a.receivedDate || ''}`));

  for (const a of allocs) {
    const s = resolveStudent(a);
    if (!s) continue;
    const extraItems = normalizeExtraItems(a.extraItems);
    const extraItemsTotal = a.extraItemsTotal != null ? rupees(a.extraItemsTotal) : sumExtraItemsTotal(extraItems);
    const lfPaid = rupees(a.lateFeeCovered || 0);
    const totalAmt = a.amount != null ? rupees(a.amount) : rupees(Number(a.feeCovered || 0) + lfPaid + extraItemsTotal);
    const feePart = a.feeCovered != null ? rupees(a.feeCovered) : Math.max(0, rupees(totalAmt - lfPaid - extraItemsTotal));
    const singleMeta = formatKidsPaymentForLabel({ type: 'KIDS_MONTHLY', month: a.month || '', extraItems });
    entries.push({
      id: a.id,
      ctx: 'school',
      billId: a.billId || '',
      month: a.month || '',
      billPeriod: a.month ? fmtMonthLabel(a.month) : '',
      dueDate: a.month ? dueDateForMonth(a.month) : '',
      date: a.receivedDate || '',
      receiptNo: a.receiptNo || '—',
      studentDocId: s.id,
      studentId: s.studentId || s.id,
      studentName: s.name || 'Student',
      phone: s.phone || '',
      branchId: s.branchId || 'HO',
      branchCode: 'HO',
      branchName: s.branchName || 'Head Office',
      homeBranchId: s.branchId || 'HO',
      homeBranchCode: 'HO',
      homeBranchName: s.branchName || 'Head Office',
      collectedAtType: 'head_office',
      collectedAtBranchId: 'HO',
      collectedAtBranchCode: 'HO',
      collectedAtBranchName: 'Head Office',
      collectedByRole: String(a.receivedByRole || a.recordedByRole || '').toLowerCase(),
      isCrossBranch: false,
      courseId: s.courseId || '',
      courseName: s.courseLevelName || s.courseName || '',
      type: 'KIDS_MONTHLY',
      typeLabel: singleMeta.label,
      typeTooltip: singleMeta.tooltip,
      mode: (a.mode || 'cash').toLowerCase(),
      txnId: a.txnId || '',
      amount: feePart,
      extraItems,
      extraItemsTotal,
      lateFeePaid: lfPaid,
      lateFeeWaived: 0,
      totalReceived: totalAmt,
      isPureWaiver: false,
      recordedBy: (a.receivedBy || '').toLowerCase(),
      recordedByName: a.receivedByName || a.recordedByName || '',
      recordedByDesignation: a.recordedByDesignation || '',
      remarks: a.remarks || (a.month ? `Month ${a.month}` : ''),
      receiptRoute: a.id ? `#/payments/${encodeURIComponent(s.id)}/${encodeURIComponent(a.id)}/receipt?from=school-payments` : `#/students/${encodeURIComponent(s.id)}?tab=payments`,
      createdAtSec: toSec(a.createdAt)
    });
  }

  const allocReceiptKeys = new Set(allocs.map(a => a.receiptNo).filter(Boolean));

  for (const p of summaries) {
    const isUpgrade = String(p.type || '').toUpperCase() === 'UPGRADE';
    const hasBatchMonths = Array.isArray(p.allocations) && p.allocations.length > 0 || (Array.isArray(p.billIds) && p.billIds.length > 0);
    if (!isUpgrade && p.receiptNo && allocReceiptKeys.has(p.receiptNo)) continue;
    if (!isUpgrade && !hasBatchMonths && allocKeys.has(`${p.studentId || ''}|${p.receivedDate || ''}`)) continue;
    const s = resolveStudent(p);
    if (!s) continue;
    const extraItems = normalizeExtraItems(p.extraItems);
    const extraItemsTotal = p.extraItemsTotal != null ? rupees(p.extraItemsTotal) : sumExtraItemsTotal(extraItems);
    const lfPaid = rupees(p.lateFeeCovered || 0);
    const waivedAmt = rupees(p.lateFeeWaived || 0);
    const totalAmt = rupees(p.totalAmount ?? p.amount ?? 0);
    const feePart = p.feeCovered != null ? rupees(p.feeCovered) : Math.max(0, rupees(totalAmt - lfPaid - extraItemsTotal));
    if (totalAmt <= 0 && waivedAmt <= 0) continue;
    const monthsList = Array.isArray(p.months) && p.months.length
      ? p.months
      : (Array.isArray(p.allocations) ? p.allocations.map((a) => a.month).filter(Boolean) : []);
    const sortedMonths = monthsList.slice().sort((a, b) => monthSeq(a) - monthSeq(b));
    const batchPeriod = sortedMonths.length > 1
      ? `${fmtMonthLabel(sortedMonths[0])} – ${fmtMonthLabel(sortedMonths[sortedMonths.length - 1])} (${sortedMonths.length} mo)`
      : (sortedMonths.length === 1 ? fmtMonthLabel(sortedMonths[0]) : '');
    const batchMeta = formatKidsPaymentForLabel({
      type: isUpgrade ? 'UPGRADE' : 'KIDS_MONTHLY',
      months: sortedMonths,
      allocations: Array.isArray(p.allocations) ? p.allocations : [],
      extraItems
    });
    entries.push({
      id: p.id,
      ctx: 'school',
      billIds: Array.isArray(p.billIds) ? p.billIds : [],
      months: sortedMonths,
      allocations: Array.isArray(p.allocations) ? p.allocations : [],
      billPeriod: batchPeriod,
      date: p.receivedDate || '',
      receiptNo: p.receiptNo || '—',
      studentDocId: s.id,
      studentId: s.studentId || s.id,
      studentName: s.name || 'Student',
      phone: s.phone || '',
      branchId: s.branchId || 'HO',
      branchCode: 'HO',
      branchName: s.branchName || 'Head Office',
      homeBranchId: s.branchId || 'HO',
      homeBranchCode: 'HO',
      homeBranchName: s.branchName || 'Head Office',
      collectedAtType: 'head_office',
      collectedAtBranchId: 'HO',
      collectedAtBranchCode: 'HO',
      collectedAtBranchName: 'Head Office',
      collectedByRole: String(p.receivedByRole || p.recordedByRole || '').toLowerCase(),
      isCrossBranch: false,
      courseId: p.courseId || s.courseId || '',
      courseName: p.courseName || s.courseLevelName || s.courseName || '',
      type: isUpgrade ? 'UPGRADE' : 'KIDS_MONTHLY',
      typeLabel: batchMeta.label,
      typeTooltip: batchMeta.tooltip,
      mode: String(p.mode || p.paymentMethod || 'cash').toLowerCase(),
      txnId: p.txnId || '',
      amount: feePart,
      extraItems,
      extraItemsTotal,
      lateFeePaid: lfPaid,
      lateFeeWaived: waivedAmt,
      totalReceived: totalAmt,
      isPureWaiver: false,
      recordedBy: (p.receivedBy || '').toLowerCase(),
      recordedByName: p.receivedByName || p.recordedByName || '',
      recordedByDesignation: p.recordedByDesignation || '',
      remarks: p.remarks || '',
      receiptRoute: (p.id && isUpgrade)
        ? `#/payments/${encodeURIComponent(s.id)}/${encodeURIComponent(p.id)}/receipt?from=school-payments`
        : (p.id
          ? `#/payments/${encodeURIComponent(s.id)}/${encodeURIComponent(p.id)}/receipt?from=school-payments`
          : `#/students/${encodeURIComponent(s.id)}?tab=payments`),
      createdAtSec: toSec(p.createdAt)
    });
  }

  // 3. Root `waivers` collection (shown as waivers, never counted as money received)
  for (const w of (waiversDocs || [])) {
    const s = resolveStudent(w);
    if (!s) continue;
    const wAmt = rupees(w.amount || 0);
    entries.push({
      id: 'waiv-' + w.id,
      ctx: 'school',
      billId: w.billId || '',
      month: w.month || '',
      billPeriod: w.month ? fmtMonthLabel(w.month) : '',
      dueDate: w.month ? dueDateForMonth(w.month) : '',
      date: w.waivedAt || '',
      receiptNo: 'WAIVER',
      studentDocId: s.id,
      studentId: s.studentId || s.id,
      studentName: s.name || 'Student',
      phone: s.phone || '',
      branchId: s.branchId || 'HO',
      branchCode: 'HO',
      branchName: s.branchName || 'Head Office',
      homeBranchId: s.branchId || 'HO',
      homeBranchCode: 'HO',
      homeBranchName: s.branchName || 'Head Office',
      collectedAtType: 'head_office',
      collectedAtBranchId: 'HO',
      collectedAtBranchCode: 'HO',
      collectedAtBranchName: 'Head Office',
      collectedByRole: String(w.waivedByRole || '').toLowerCase(),
      isCrossBranch: false,
      courseId: s.courseId || '',
      courseName: s.courseLevelName || s.courseName || '',
      type: 'WA',
      typeLabel: formatKidsPaymentForLabel({ type: 'WA', month: w.month || '' }).label,
      typeTooltip: formatKidsPaymentForLabel({ type: 'WA', month: w.month || '' }).tooltip,
      mode: 'waiver',
      txnId: '',
      amount: 0,
      lateFeePaid: 0,
      lateFeeWaived: wAmt,
      waiverReason: w.reason || 'Fee waiver',
      totalReceived: 0,
      isPureWaiver: true,
      recordedBy: (w.waivedBy || '').toLowerCase(),
      recordedByName: w.waivedByName || '',
      recordedByDesignation: w.waivedByDesignation || '',
      remarks: w.reason || 'Fee waiver',
      receiptRoute: `#/students/${encodeURIComponent(s.id)}?tab=payments`,
      createdAtSec: toSec(w.createdAt)
    });
  }

  return entries;
}

/**
 * Pure read-only reconstruction of a Unique Kids student's current and prior course records.
 * Combines additive `student.courseHistory[]` (v1.8.218+) with legacy `enrolments`,
 * `packageHistory[]` / `upgradeHistory[]`, and distinct `courseId` entries found in
 * `bills` and `payments` — never mutating or rewriting database records.
 */
export function buildKidsCourseHistory({
  student,
  enrolments = [],
  bills = [],
  payments = [],
  coursesById = {},
  batchesById = {},
  asOfDate = ''
} = {}) {
  if (!student) return { current: null, previous: [], all: [] };
  const today = asOfDate || localToday();
  const curCourseId = String(student.courseId || '').trim();
  const curCourseObj = coursesById[curCourseId] || null;
  const curBatchObj = batchesById[student.batchId] || null;
  const curCourseName = student.courseName || student.courseLevelName || curCourseObj?.name || '-';
  const curStart = student.firstMonthlyMonth || firstMonthlyMonth(student.admissionDate) || student.admissionDate || '';

  const previousMap = new Map();
  const upsertPrev = (raw = {}) => {
    const cid = String(raw.courseId || '').trim();
    const cname = String(raw.courseName || coursesById[cid]?.name || '').trim();
    if (!cid && !cname) return;
    // Skip exact duplicate of current unless explicitly recorded as an earlier historical entry
    const startKey = String(raw.startDate || '').slice(0, 7);
    const endKey = String(raw.endDate || '').slice(0, 7);
    const key = cid ? `c:${cid}:${startKey || endKey || 'hist'}` : `n:${cname.toLowerCase()}:${startKey || endKey || 'hist'}`;
    // Merge if same course represents the same enrolment stint across courseHistory / enrolments / packageHistory / bills
    const existing = Array.from(previousMap.values()).find((x) => {
      const sameCourse = cid ? (x.courseId === cid) : (!x.courseId && cname && x.courseName.toLowerCase() === cname.toLowerCase());
      if (!sameCourse) return false;
      const xStart = String(x.startDate || '').slice(0, 7);
      const xEnd = String(x.endDate || '').slice(0, 7);
      if (startKey && xStart && startKey === xStart) return true;
      if (endKey && xEnd && endKey === xEnd) return true;
      if (!startKey || !xStart) return true;
      // Fallback layers (packageHistory=3, bills=4) should merge into explicit courseHistory/enrolments within the same range
      if ((raw.sourcePriority || 5) > (x._prio || 99)) {
        const hi = xEnd || '9999-99';
        const lo = xStart || '0000-00';
        const rLo = startKey || '0000-00';
        const rHi = endKey || startKey || '9999-99';
        if (rLo <= hi && rHi >= lo) return true;
      }
      return false;
    });
    if (existing) {
      if (!existing.batchName && raw.batchName) existing.batchName = raw.batchName;
      if (!existing.batchId && raw.batchId) existing.batchId = raw.batchId;
      if (!existing.startDate && raw.startDate) existing.startDate = raw.startDate;
      if (!existing.endDate && raw.endDate) existing.endDate = raw.endDate;
      if (!existing.monthlyFee && raw.monthlyFee) existing.monthlyFee = rupees(raw.monthlyFee);
      if (!existing.admissionFeePaid && raw.admissionFeePaid) existing.admissionFeePaid = rupees(raw.admissionFeePaid);
      if (!existing.enrolmentId && raw.enrolmentId) existing.enrolmentId = raw.enrolmentId;
      if (!existing.toCourseId && raw.toCourseId) existing.toCourseId = raw.toCourseId;
      if (!existing.toCourseName && raw.toCourseName) existing.toCourseName = raw.toCourseName;
      if (raw.sourcePriority && raw.sourcePriority < (existing._prio || 99)) {
        existing._prio = raw.sourcePriority;
      }
      return;
    }
    const batchObj = raw.batchId ? (batchesById[raw.batchId] || null) : null;
    previousMap.set(key, {
      key,
      courseId: cid,
      courseName: cname || '-',
      levelNumber: raw.levelNumber ?? coursesById[cid]?.levelNumber ?? null,
      batchId: String(raw.batchId || '').trim(),
      batchName: raw.batchName || batchObj?.name || '-',
      startDate: raw.startDate || '',
      endDate: raw.endDate || '',
      monthlyFee: rupees(raw.monthlyFee ?? coursesById[cid]?.monthlyFee ?? 0),
      admissionFeePaid: rupees(raw.admissionFeePaid || 0),
      reason: raw.reason || 'upgraded',
      toCourseId: raw.toCourseId || '',
      toCourseName: raw.toCourseName || '',
      enrolmentId: raw.enrolmentId || '',
      recordedAt: raw.recordedAt || '',
      statusLabel: raw.reason === 'completed' ? 'Completed' : 'Upgraded',
      isCurrent: false,
      bills: [],
      payments: [],
      _prio: raw.sourcePriority || 5
    });
  };

  // 1. Explicit v1.8.218 courseHistory entries
  if (Array.isArray(student.courseHistory)) {
    for (const h of student.courseHistory) {
      upsertPrev({ ...h, sourcePriority: 1 });
    }
  }

  // 2. Historical enrolments (upgraded or different course)
  const sortedEnrols = (enrolments || []).slice().sort((a, b) =>
    String(a.billingFrom || a.createdAt || '').localeCompare(String(b.billingFrom || b.createdAt || ''))
  );
  for (const en of sortedEnrols) {
    const st = String(en.status || '').toLowerCase();
    if (st === 'upgraded' || (en.courseId && en.courseId !== curCourseId)) {
      upsertPrev({
        courseId: en.courseId || '',
        courseName: en.courseLevelName || en.courseName || '',
        batchId: en.batchId || '',
        batchName: en.batchName || '',
        startDate: en.billingFrom || student.admissionDate || '',
        endDate: en.billingTo || '',
        monthlyFee: en.monthlyFee,
        enrolmentId: en.id || '',
        reason: 'upgraded',
        sourcePriority: 2
      });
    }
  }

  // 3. Legacy packageHistory / upgradeHistory entries
  const legacyHist = Array.isArray(student.packageHistory) && student.packageHistory.length
    ? student.packageHistory
    : (Array.isArray(student.upgradeHistory) ? student.upgradeHistory : []);
  legacyHist.forEach((h, idx) => {
    if (!h) return;
    const fromCid = h.fromCourseId || '';
    const fromCname = h.fromCourseName || coursesById[fromCid]?.name || '';
    if (!fromCid && !fromCname) return;
    if (fromCid === curCourseId && !sortedEnrols.length && legacyHist.length === 1) return;
    const startBillM = h.billingStartMonth || h.firstMonthlyMonth || '';
    const endYM = /^\d{4}-\d{2}$/.test(startBillM) ? previousMonth(startBillM) : '';
    const prevStep = idx > 0 ? legacyHist[idx - 1] : null;
    upsertPrev({
      courseId: fromCid,
      courseName: fromCname,
      batchId: prevStep?.toBatchId || '',
      batchName: prevStep?.toBatchName || '',
      startDate: prevStep?.billingStartMonth || (idx === 0 ? (student.admissionDate || '') : ''),
      endDate: endYM,
      monthlyFee: prevStep?.newMonthlyFee ?? coursesById[fromCid]?.monthlyFee ?? 0,
      toCourseId: h.toCourseId || '',
      toCourseName: h.toCourseName || '',
      reason: 'upgraded',
      recordedAt: h.at || '',
      sourcePriority: 3
    });
  });

  // 4. Distinct older courseIds preserved directly on bills
  const prevBillsByCid = new Map();
  for (const b of (bills || [])) {
    if (!b || !b.courseId || b.courseId === curCourseId) continue;
    if (!prevBillsByCid.has(b.courseId)) prevBillsByCid.set(b.courseId, []);
    prevBillsByCid.get(b.courseId).push(b);
  }
  for (const [cid, list] of prevBillsByCid.entries()) {
    const sorted = list.slice().sort((a, b) => String(a.month || '').localeCompare(String(b.month || '')));
    const firstB = sorted[0] || {};
    const lastB = sorted[sorted.length - 1] || {};
    upsertPrev({
      courseId: cid,
      courseName: firstB.courseLevelName || firstB.courseName || coursesById[cid]?.name || cid,
      batchId: firstB.batchId || '',
      batchName: firstB.batchName || '',
      startDate: firstB.month || '',
      endDate: lastB.month || '',
      monthlyFee: firstB.monthlyFee,
      enrolmentId: firstB.enrolmentId || '',
      reason: 'upgraded',
      sourcePriority: 4
    });
  }

  const previous = Array.from(previousMap.values()).sort((a, b) =>
    String(a.startDate || a.recordedAt || '').localeCompare(String(b.startDate || b.recordedAt || ''))
  );

  const current = {
    key: 'current',
    courseId: curCourseId,
    courseName: curCourseName,
    levelNumber: curCourseObj?.levelNumber ?? student.levelNumber ?? null,
    batchId: student.batchId || '',
    batchName: student.batchName || curBatchObj?.name || '-',
    startDate: curStart,
    endDate: 'Ongoing',
    monthlyFee: rupees(student.monthlyFee || curCourseObj?.monthlyFee || 0),
    admissionFeePaid: rupees(student.actualAmountReceived ?? student.admissionFee ?? 0),
    reason: String(student.status || 'active').toLowerCase(),
    statusLabel: String(student.status || 'active').replace(/^./, (ch) => ch.toUpperCase()),
    isCurrent: true,
    bills: [],
    payments: []
  };

  // Helper: determine which course bucket a bill belongs to
  const assignBillBucket = (b) => {
    if (!b) return current;
    if (b.enrolmentId) {
      const byEn = previous.find((p) => p.enrolmentId && p.enrolmentId === b.enrolmentId);
      if (byEn) return byEn;
      if (student.activeEnrolmentId && b.enrolmentId === student.activeEnrolmentId) return current;
    }
    if (b.courseId) {
      const matchedPrev = previous.find((p) => p.courseId === b.courseId);
      if (matchedPrev && b.courseId !== curCourseId) return matchedPrev;
      if (b.courseId === curCourseId && (!b.month || !(/^\d{4}-\d{2}$/.test(curStart)) || monthSeq(b.month) >= monthSeq(curStart))) {
        return current;
      }
      if (matchedPrev) return matchedPrev;
    }
    if (b.month && /^\d{4}-\d{2}$/.test(b.month)) {
      const mSeq = monthSeq(b.month);
      for (const p of previous) {
        const sYM = String(p.startDate || '').slice(0, 7);
        const eYM = String(p.endDate || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(eYM) && mSeq <= monthSeq(eYM) && (!/^\d{4}-\d{2}$/.test(sYM) || mSeq >= monthSeq(sYM))) {
          return p;
        }
      }
    }
    return current;
  };

  for (const b of (bills || [])) {
    assignBillBucket(b).bills.push(b);
  }

  // Deduplicate root payments vs summary allocations before partitioning across courses
  const seenPayIds = new Set();
  const allPayments = [];
  for (const p of (payments || [])) {
    if (!p || !p.id) continue;
    if (seenPayIds.has(p.id)) continue;
    seenPayIds.add(p.id);
    allPayments.push(p);
  }

  const allBuckets = [...previous, current];
  const findBucketByBillId = (bid) => bid ? allBuckets.find((bk) => bk.bills.some((b) => b.id === bid)) : null;

  for (const p of allPayments) {
    let target = null;
    if (p.billId) target = findBucketByBillId(p.billId);
    if (!target && Array.isArray(p.billIds)) {
      for (const bid of p.billIds) {
        target = findBucketByBillId(bid);
        if (target) break;
      }
    }
    if (!target && p.courseId) {
      target = previous.find((pr) => pr.courseId === p.courseId) || (p.courseId === curCourseId ? current : null);
    }
    if (!target && (p.id === 'payment' || String(p.type || '').toUpperCase() === 'AD')) {
      target = previous.length ? previous[0] : current;
    }
    if (!target && p.month) {
      target = allBuckets.find((bk) => bk.bills.some((b) => b.month === p.month)) || null;
    }
    (target || current).payments.push(p);
  }

  // Compute accurate paid & unpaid balance totals per course entry
  for (const bk of allBuckets) {
    bk.bills.sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')));
    bk.payments.sort((a, b) => String(b.receivedDate || b.date || '').localeCompare(String(a.receivedDate || a.date || '')));
    const billsPaid = rupees(bk.bills.reduce((sum, b) => sum + rupees(b.paidAmount || 0), 0));
    const billsDue = rupees(bk.bills.reduce((sum, b) => {
      const st = String(b.status || '').toLowerCase();
      if (st !== 'unpaid' && st !== 'partial') return sum;
      const rem = Math.max(0, rupees(b.monthlyFee || 0) - rupees(b.paidAmount || 0) - rupees(b.waivedAmount || 0));
      const lf = computeLateFee(b, today);
      return sum + rem + lf;
    }, 0));
    const extraPaid = rupees(bk.payments.reduce((sum, p) => sum + rupees(p.extraItemsTotal ?? sumExtraItemsTotal(p.extraItems) ?? 0), 0));
    const admPaid = bk === (previous.length ? previous[0] : current)
      ? rupees(bk.admissionFeePaid || student.admissionFee || 0)
      : 0;
    const upgradePaid = rupees(bk.payments
      .filter((p) => String(p.type || '').toUpperCase() === 'UPGRADE')
      .reduce((sum, p) => sum + rupees(p.amount ?? p.totalAmount ?? 0), 0));
    bk.paidTotal = rupees(billsPaid + extraPaid + admPaid + upgradePaid);
    bk.dueTotal = billsDue;
    bk.paidBillsCount = bk.bills.filter((b) => String(b.status || '').toLowerCase() === 'paid').length;
    bk.openBillsCount = bk.bills.filter((b) => {
      const st = String(b.status || '').toLowerCase();
      return st === 'unpaid' || st === 'partial';
    }).length;
  }

  return { current, previous, all: [current, ...previous] };
}

