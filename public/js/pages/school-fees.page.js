// school-fees.page.js — Unique Kids Collect Fees page (Pay Fees style).
// Searches Kids students cleanly via `ensureKidsStudentsAndBreaks` and loads ONLY the
// selected student's bills, breaks, and payments on demand.

import { db } from '../config/firebase-config.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { showToast } from '../components/toast.js?v=1.8.223';
import { getRoleTitle } from '../services/user-directory.service.js?v=1.8.223';
import { formatINR, formatDateIN, formatPersonName } from '../utils/formatter.js?v=1.8.223';
import { formatCourseOption } from '../utils/entity-labels.js?v=1.8.223';
import { localToday, monthSeq } from '../utils/school-lifecycle.js?v=1.8.223';
import { firstMonthlyMonth } from '../utils/school-receipt.js?v=1.8.223';
import { getStudentPhotoSrc } from '../utils/student-media.js?v=1.8.223';
import { markRouteScrollHandled } from '../utils/dom-scroll.js?v=1.8.223';
import { openPaymentPopup } from '../components/payment-popup.js?v=1.8.223';
import {
  addMonthsYM,
  ymRange,
  daysLate,
  dueDateForMonth,
  computeLateFee,
  formatShortMonthYear,
  formatBreakPeriod,
  formatBreakStatusText,
  isBreakOverdueReturn,
  resolveEffectiveBreakMonthRange,
  syncOpenKidsBills
} from '../utils/school-billing.js?v=1.8.223';
import { formatKidsLateFineRuleText, formatKidsBillingScheduleBadge } from '../utils/kids-billing-rules.js?v=1.8.223';
import {
  ensureReferenceData,
  getCachedReferenceData,
  scopeReferenceDataByCtx,
  ensureKidsStudentsAndBreaks,
  getCachedKidsDataset,
  fetchSingleStudentKidsBillsAndBreaks,
  fetchSingleStudentKidsPayments,
  patchKidsStudentInWarmCaches,
  isCacheStale,
  scheduleDelayedSkeleton
} from '../services/report.service.js?v=1.8.223';

let cleanupPage = null;
export function unmount() { if (cleanupPage) cleanupPage(); cleanupPage = null; }

const studentPhotoCache = new Map();

function $(id) { return document.getElementById(id); }
function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function rupees(n) { return Math.round(Number(n || 0) * 100) / 100; }

async function getKidsStudentPhoto(student) {
  if (!student || !student.id) return '';
  const direct = getStudentPhotoSrc(student, null);
  if (direct) return direct;
  if (studentPhotoCache.has(student.id)) {
    return studentPhotoCache.get(student.id);
  }
  const p = (async () => {
    try {
      const snap = await getDoc(doc(db, 'students', student.id, 'docs', 'photo'));
      if (snap.exists()) {
        return getStudentPhotoSrc(student, { photo: { id: snap.id, ...snap.data() } }) || '';
      }
    } catch (_) {}
    return '';
  })();
  studentPhotoCache.set(student.id, p);
  const url = await p;
  studentPhotoCache.set(student.id, url);
  return url;
}

function isStudentMatchingQuery(s, qRaw) {
  const q = qRaw.trim();
  if (!q) return false;
  const digits = q.replace(/\D/g, '');
  const sid = String(s.studentId || '').toLowerCase();
  const name = String(s.name || '').toLowerCase();
  const phoneDigits = String(s.phone || '').replace(/\D/g, '');
  const altDigits = String(s.altPhone || s.guardianPhone || '').replace(/\D/g, '');

  if (digits.length >= 3 && /^\d+$/.test(q)) {
    return sid.includes(digits) || phoneDigits.includes(digits) || altDigits.includes(digits);
  }
  const lower = q.toLowerCase();
  return name.includes(lower) || sid.includes(lower) || phoneDigits.includes(lower);
}

function statusSortRank(st) {
  const low = String(st || 'active').toLowerCase();
  if (low === 'active') return 0;
  if (low === 'break') return 1;
  return 2;
}

export async function mount({ container, profile, ctx }) {
  const school = ctx === 'school';
  if (!school) {
    showToast({ type: 'error', message: 'Kids Fees is only available in Unique Kids.' });
    return;
  }
  const isSuper = profile && profile.role === 'superadmin';
  if (!isSuper) {
    showToast({ type: 'error', message: `Kids Fees is restricted to ${getRoleTitle('superadmin')}.` });
    return;
  }

  // ---------- page state ----------
  let students = [];
  let allBreaks = [];
  let currentBills = [];
  let currentBreaks = [];
  let currentPayments = [];
  let currentBillsLoading = false;
  let levels = [];
  let coursesById = {};
  let currentStudent = null;
  let alive = true;
  let currentSuggestions = [];
  let highlightedIndex = -1;
  let selfRefreshingStudentId = '';

  function paintLateRuleText() {
    const ruleTxt = formatKidsLateFineRuleText();
    const badge = $('sf-billing-badge');
    if (badge) badge.textContent = formatKidsBillingScheduleBadge();
    const ruleBadge = $('sf-late-rule-badge');
    if (ruleBadge) ruleBadge.textContent = ruleTxt;
    const ruleSub = $('sf-late-rule-sub');
    if (ruleSub) ruleSub.textContent = ruleTxt;
  }
  paintLateRuleText();

  function findStudentByKey(key, code = '') {
    return students.find((x) =>
      x.id === key ||
      (code && x.studentId === code) ||
      (x.studentId && x.studentId === key)
    ) || null;
  }

  function resolvePaymentIdForBill(b, stu) {
    if (b?.lastPaymentId) return b.lastPaymentId;
    const keys = new Set([stu?.id, stu?.studentId, b?.studentId, b?.studentCode].filter(Boolean));
    const match = currentPayments.find((p) => {
      if (!p) return false;
      if (p.studentDocId && p.studentDocId !== stu?.id && !keys.has(p.studentId)) return false;
      if (b.id && (p.billId === b.id || (Array.isArray(p.billIds) && p.billIds.includes(b.id)))) return true;
      if (b.receiptNo && p.receiptNo === b.receiptNo) return true;
      return b.month && p.month === b.month;
    });
    return match?.id || 'latest';
  }

  function applyStudentsAndMeta(meta, data) {
    const scoped = scopeReferenceDataByCtx(meta || {}, 'school');
    students = (data?.studentsList || []).filter((s) => s.status !== 'deleted');
    allBreaks = (data?.breaks || []).slice();
    levels = (scoped.coursesList || []).filter((c) => (c.status || 'active') === 'active');
    coursesById = {};
    (scoped.coursesList || []).forEach((c) => { coursesById[c.id] = c; });

    if (currentStudent) {
      const updated = findStudentByKey(currentStudent.id, currentStudent.studentId);
      if (updated) currentStudent = updated;
    }
  }

  async function load({ forceRefresh = false, background = false } = {}) {
    if (!forceRefresh) {
      const cachedMeta = getCachedReferenceData(profile);
      const cachedDs = getCachedKidsDataset();
      const cachedSB = window.APP_CACHE?.financialReports?.kidsStudentsBreaks || null;
      const warmStudents = cachedDs || cachedSB;
      if (cachedMeta && warmStudents) {
        applyStudentsAndMeta(cachedMeta, warmStudents);
        if (!background && (isCacheStale(cachedMeta) || isCacheStale(warmStudents))) {
          load({ forceRefresh: true, background: true }).catch(() => {});
        }
        return;
      }
    }

    try {
      const [meta, sbData] = await Promise.all([
        ensureReferenceData({ forceRefresh, profile }),
        ensureKidsStudentsAndBreaks({ profile, forceRefresh })
      ]);
      if (!alive) return;
      applyStudentsAndMeta(meta, sbData);
      const inp = $('sf-search-input');
      const panel = $('sf-panel');
      if (inp && inp.value.trim() && (!panel || panel.hidden) && document.activeElement === inp) {
        inp.dispatchEvent(new Event('input'));
      }
    } catch (e) {
      if (!background && alive) {
        console.error('[school-fees] load failed', e);
        showToast({ type: 'error', message: 'Could not load students (' + (e.code || 'error') + ').' });
      }
    }
  }

  const onMutated = async (ev) => {
    if (!alive) return;
    const detail = ev?.detail || {};
    const reason = String(detail.reason || '');
    if (reason.startsWith('youth') || reason === 'payment:record' || reason === 'admission:payment') return;
    if (reason === 'kids:payment' && detail.studentDocId && detail.studentDocId === selfRefreshingStudentId) {
      return;
    }
    await load({ forceRefresh: reason !== 'kids:payment', background: true });
    if (currentStudent && (!detail.studentDocId || detail.studentDocId === currentStudent.id)) {
      await loadSingleStudentData(currentStudent, { syncCurrentMonth: false });
    }
  };
  window.addEventListener('uic:data-mutated', onMutated);
  window.addEventListener('uic:meta-mutated', onMutated);

  // ---------- Search Dropdown & Matching ----------
  function closeSearchDropdown() {
    const dd = $('sf-search-dropdown');
    if (dd) {
      dd.hidden = true;
      dd.textContent = '';
    }
    currentSuggestions = [];
    highlightedIndex = -1;
  }

  function updateSuggestionHighlight() {
    const dd = $('sf-search-dropdown');
    if (!dd) return;
    dd.querySelectorAll('.pf-suggest-item').forEach((item, idx) => {
      if (idx === highlightedIndex) {
        item.classList.add('is-selected');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.classList.remove('is-selected');
      }
    });
  }

  function renderSearchDropdown(matches) {
    const dd = $('sf-search-dropdown');
    if (!dd) return;
    dd.textContent = '';
    currentSuggestions = matches.slice(0, 10);
    highlightedIndex = -1;

    if (!currentSuggestions.length) {
      closeSearchDropdown();
      return;
    }

    currentSuggestions.forEach((st, idx) => {
      const item = mk('div', 'pf-suggest-item');
      item.dataset.index = String(idx);

      const avatar = mk('div', 'pf-suggest-avatar');
      avatar.textContent = (st.name || 'ST').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
      getKidsStudentPhoto(st).then((url) => {
        if (url && avatar.isConnected) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = st.name || '';
          img.onload = () => {
            if (avatar.isConnected) {
              avatar.textContent = '';
              avatar.appendChild(img);
            }
          };
        }
      });

      const info = mk('div', 'pf-suggest-info');
      const top = mk('div', 'pf-suggest-top');
      const name = mk('span', 'pf-suggest-name', formatPersonName(st.name || 'Unnamed'));
      const id = mk('span', 'pf-suggest-id', st.studentId || st.id);
      top.append(name, id);

      const sub = mk('div', 'pf-suggest-sub');
      const lvlName = formatCourseOption(coursesById[st.courseId] || { name: st.courseLevelName || st.courseName }, '—');
      const crs = mk('span', '', lvlName);
      const dot = mk('span', 'pf-suggest-dot', '•');
      const bch = mk('span', '', st.batchName || 'Standard');
      sub.append(crs, dot, bch);
      if ((st.status || '').toLowerCase() === 'break') {
        sub.append(mk('span', 'pf-suggest-dot', '•'), mk('span', '', 'On Break'));
      }

      info.append(top, sub);
      item.append(avatar, info);

      item.addEventListener('mouseenter', () => {
        highlightedIndex = idx;
        updateSuggestionHighlight();
      });
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const input = $('sf-search-input');
        if (input) input.value = st.studentId || st.name || '';
        closeSearchDropdown();
        openStudentPanel(st);
      });
      dd.appendChild(item);
    });

    dd.hidden = false;
  }

  function findMatchingStudents(term) {
    const clean = term.trim();
    if (!clean) return [];
    return students
      .filter((s) => isStudentMatchingQuery(s, clean))
      .sort((a, b) => {
        const sr = statusSortRank(a.status) - statusSortRank(b.status);
        if (sr !== 0) return sr;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
  }

  function resetSearchResults() {
    currentStudent = null;
    $('sf-panel').hidden = true;
    $('sf-multi-card').hidden = true;
    $('sf-search-empty').hidden = true;
    closeSearchDropdown();
    try {
      if (location.hash.startsWith('#/school-fees')) {
        history.replaceState(null, '', '#/school-fees');
      }
    } catch (_) {}
  }

  function executeSearch() {
    const inp = $('sf-search-input');
    const term = (inp ? inp.value : '').trim();
    if (!term) {
      showToast({ type: 'warning', message: 'Enter a student name, Student ID or phone number.' });
      return;
    }

    const matches = findMatchingStudents(term);
    if (!matches.length) {
      $('sf-panel').hidden = true;
      $('sf-multi-card').hidden = true;
      const es = $('sf-search-empty');
      if (es) {
        es.hidden = false;
        $('sf-search-empty-title').textContent = 'No student found';
        $('sf-search-empty-msg').textContent = `No Unique Kids student matches "${term}".`;
      }
      if (typeof lucide !== 'undefined') lucide.createIcons();
      return;
    }

    $('sf-search-empty').hidden = true;
    const exactId = matches.find((s) => String(s.studentId || '').toLowerCase() === term.toLowerCase());
    if (matches.length === 1 || exactId) {
      $('sf-multi-card').hidden = true;
      openStudentPanel(exactId || matches[0]);
      return;
    }

    $('sf-panel').hidden = true;
    renderMultiStudentList(matches);
  }

  function renderMultiStudentList(matches) {
    const card = $('sf-multi-card');
    const list = $('sf-multi-list');
    const cnt = $('sf-multi-count');
    card.hidden = false;
    cnt.textContent = String(matches.length);
    list.textContent = '';

    matches.forEach((st) => {
      const item = mk('div', 'pf-student-choice');
      const avatar = mk('div', 'pf-choice-avatar');
      avatar.textContent = (st.name || 'ST').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
      getKidsStudentPhoto(st).then((url) => {
        if (url && avatar.isConnected) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = st.name || '';
          img.onload = () => {
            if (avatar.isConnected) {
              avatar.textContent = '';
              avatar.appendChild(img);
            }
          };
        }
      });

      const body = mk('div', 'pf-choice-body');
      const lvlName = formatCourseOption(coursesById[st.courseId] || { name: st.courseLevelName || st.courseName }, 'Level');
      body.appendChild(mk('div', 'pf-choice-name', formatPersonName(st.name || 'Unnamed')));
      const meta = mk('div', 'pf-choice-meta');
      const statusTxt = (st.status || '').toLowerCase() === 'break'
        ? ` • ${formatBreakStatusText(st)}`
        : '';
      meta.innerHTML =
        `<span><strong>ID:</strong> ${esc(st.studentId || '—')} &nbsp;|&nbsp; <strong>Phone:</strong> ${esc(st.phone || '—')}</span>` +
        `<span>${esc(lvlName)} &bull; ${esc(st.batchName || 'Batch')}${esc(statusTxt)}</span>`;
      body.appendChild(meta);

      const act = mk('div', 'pf-choice-action');
      act.innerHTML = '<i data-lucide="chevron-right"></i>';
      item.append(avatar, body, act);
      item.addEventListener('click', () => {
        card.hidden = true;
        openStudentPanel(st);
      });
      list.appendChild(item);
    });
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  // ---------- Build Student Month-Wise Bills List (incl. greyed Break months) ----------
  function getStudentBreakMonthsSet(student) {
    const keys = new Set([student.id, student.studentId].filter(Boolean));
    const map = new Map(); // ym -> reason/break period
    const addRange = (fromYM, toYM, brObj) => {
      if (!fromYM || !toYM) return;
      ymRange(fromYM, toYM).forEach((ym) => {
        if (!map.has(ym)) map.set(ym, brObj);
      });
    };

    const breakList = currentBreaks.length ? currentBreaks : allBreaks;
    const stBreaks = breakList.filter((br) => keys.has(br.studentId) || (br.studentCode && keys.has(br.studentCode)));
    stBreaks.forEach((br) => {
      const st = String(br.status || '').toLowerCase().trim();
      if (st === 'active' || st === 'approved') {
        addRange(br.startMonth, br.plannedEndMonth || br.endMonth, br);
      } else if (st === 'completed') {
        const eff = resolveEffectiveBreakMonthRange(br);
        if (eff) addRange(eff.from, eff.to, br);
      }
    });

    if ((student.status || '').toLowerCase() === 'break' && student.breakFrom) {
      addRange(student.breakFrom, student.breakTo || student.breakFrom, {
        startMonth: student.breakFrom,
        plannedEndMonth: student.breakTo || student.breakFrom,
        reason: student.breakReason || 'Student break'
      });
    }
    return map;
  }

  function buildStudentMonthRows(student) {
    const keys = new Set([student.id, student.studentId].filter(Boolean));
    const stuBills = currentBills.filter((b) => keys.has(b.studentId));
    const breakMonthMap = getStudentBreakMonthsSet(student);
    const byMonth = new Map();

    stuBills.forEach((b) => {
      if (!b.month) return;
      const brInfo = breakMonthMap.get(b.month);
      const st = String(b.status || 'unpaid').toLowerCase();
      // If inside an active/completed break and unpaid untouched, treat as break-waived
      if (brInfo && st === 'unpaid' && !(Number(b.paidAmount || 0) > 0)) {
        byMonth.set(b.month, {
          ...b,
          status: 'break-waived',
          monthlyFee: 0,
          _breakInfo: brInfo
        });
      } else {
        byMonth.set(b.month, { ...b, _breakInfo: brInfo || null });
      }
    });

    // Ensure break months (including future planned break months like Jan-Mar 2027)
    // appear cleanly as greyed "Break - no fee" rows even when no bill doc was created.
    breakMonthMap.forEach((brInfo, ym) => {
      if (!byMonth.has(ym)) {
        byMonth.set(ym, {
          id: `break_${student.id}_${ym}`,
          studentId: student.id,
          month: ym,
          monthlyFee: 0,
          paidAmount: 0,
          status: 'break-waived',
          _syntheticBreak: true,
          _breakInfo: brInfo
        });
      }
    });

    return Array.from(byMonth.values()).sort((a, b) => monthSeq(a.month) - monthSeq(b.month));
  }

  async function loadSingleStudentData(student, { syncCurrentMonth = isSuper } = {}) {
    if (!student || !student.id) return;
    const targetId = student.id;
    const keys = new Set([student.id, student.studentId].filter(Boolean));
    const cachedDs = getCachedKidsDataset();
    if (cachedDs && !currentBills.length) {
      currentBills = (cachedDs.bills || []).filter((b) => keys.has(b.studentId));
      currentBreaks = (cachedDs.breaks || []).filter((br) => keys.has(br.studentId) || (br.studentCode && keys.has(br.studentCode)));
      currentBillsLoading = false;
      renderStudentPanel();
    } else if (!currentBills.length) {
      currentBillsLoading = true;
      renderStudentPanel();
    }

    try {
      const [{ bills: stuBills, breaks: stuBreaks }, stuPayments, stSnap] = await Promise.all([
        fetchSingleStudentKidsBillsAndBreaks(student.id, student.studentId || ''),
        fetchSingleStudentKidsPayments(student.id, student.studentId || ''),
        getDoc(doc(db, 'students', student.id)).catch(() => null)
      ]);
      if (!alive || !currentStudent || currentStudent.id !== targetId) return;

      const freshStu = (stSnap && stSnap.exists()) ? { id: stSnap.id, ...stSnap.data() } : student;
      const resolvedBills = stuBills.slice();
      if (syncCurrentMonth) {
        try {
          const created = await syncOpenKidsBills(db, {
            students: [freshStu],
            bills: resolvedBills,
            breaks: stuBreaks,
            asOfDate: localToday()
          });
          if (created && created.length) {
            created.forEach((b) => {
              if (b?.id && !resolvedBills.some((x) => x.id === b.id)) resolvedBills.push(b);
            });
          }
        } catch (_) {}
      }

      if (!alive || !currentStudent || currentStudent.id !== targetId) return;
      currentStudent = freshStu;
      const idx = students.findIndex((x) => x.id === freshStu.id);
      if (idx >= 0) students[idx] = freshStu;
      currentBills = resolvedBills;
      currentBreaks = stuBreaks;
      currentPayments = stuPayments;
      currentBillsLoading = false;
      renderStudentPanel();
    } catch (err) {
      currentBillsLoading = false;
      if (alive && currentStudent && currentStudent.id === targetId) renderStudentPanel();
      console.warn('[school-fees] single student load failed', err);
    }
  }

  async function refreshAfterCollect(student) {
    if (!alive || !student?.id) return;
    selfRefreshingStudentId = student.id;
    try {
      await patchKidsStudentInWarmCaches(student.id, { profile });
    } catch (_) {}
    await loadSingleStudentData(student, { syncCurrentMonth: false });
    selfRefreshingStudentId = '';
  }

  function openStudentPanel(student) {
    currentStudent = student;
    currentBills = [];
    currentBreaks = [];
    currentPayments = [];
    closeSearchDropdown();
    try {
      const targetHash = `#/school-fees?student=${encodeURIComponent(student.id)}`;
      if (location.hash !== targetHash) history.replaceState(null, '', targetHash);
    } catch (_) {}
    $('sf-multi-card').hidden = true;
    $('sf-search-empty').hidden = true;
    $('sf-panel').hidden = false;
    renderStudentPanel();
    loadSingleStudentData(student, { syncCurrentMonth: isSuper });
  }

  function renderStudentPanel() {
    const s = currentStudent;
    if (!s) return;

    const lvlName = formatCourseOption(coursesById[s.courseId] || { name: s.courseLevelName || s.courseName }, '—');
    const sfNameEl = $('sf-student-name');
    if (sfNameEl) {
      sfNameEl.textContent = '';
      const disp = formatPersonName(s.name || 'Unnamed');
      if (s.id) {
        const link = document.createElement('a');
        link.className = 'fr-student-link';
        link.href = '#/students/' + encodeURIComponent(s.id);
        link.textContent = disp;
        link.title = 'Open student profile';
        sfNameEl.appendChild(link);
      } else {
        sfNameEl.textContent = disp;
      }
    }
    $('sf-student-id').textContent = s.studentId || s.id || '—';
    $('sf-level-name').textContent = lvlName;
    $('sf-batch-name').textContent = s.batchName || '—';
    $('sf-phone-text').textContent = s.phone || '—';

    const statusEl = $('sf-student-status');
    const stLow = String(s.status || 'active').toLowerCase();
    const today = localToday();
    if (stLow === 'break') {
      const keys = new Set([s.id, s.studentId].filter(Boolean));
      const breakList = currentBreaks.length ? currentBreaks : allBreaks;
      const ongoingBr = breakList.find((b) =>
        (keys.has(b.studentId) || (b.studentCode && keys.has(b.studentCode))) &&
        ['active', 'approved'].includes(String(b.status || '').toLowerCase()) &&
        !b.actualReturnDate
      );
      const fromYM = ongoingBr?.startMonth || s.breakFrom || '';
      const toYM = ongoingBr?.plannedEndMonth || ongoingBr?.endMonth || s.breakTo || fromYM;
      const periodText = fromYM ? formatBreakPeriod(fromYM, toYM) : '';
      const isOvd = isBreakOverdueReturn(ongoingBr || s, today);
      statusEl.textContent = periodText
        ? (isOvd ? `On Break (${periodText}) · Rejoin overdue` : `On Break (${periodText})`)
        : 'On Break';
      statusEl.className = 'pill ' + (isOvd ? 'break-overdue' : 'break');
    } else if (stLow === 'active') {
      statusEl.textContent = 'Active';
      statusEl.className = 'pill up';
    } else {
      const cap = stLow.charAt(0).toUpperCase() + stLow.slice(1);
      statusEl.textContent = cap;
      statusEl.className = 'pill ' + (stLow === 'dropped' ? 'inactive' : 'completed');
    }

    // Photo / Initials
    const avatarText = $('sf-avatar-text');
    const avatarImg = $('sf-avatar-img');
    avatarText.textContent = (s.name || 'ST').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    avatarText.hidden = false;
    avatarImg.hidden = true;
    avatarImg.src = '';
    const thisId = s.id;
    getKidsStudentPhoto(s).then((url) => {
      if (currentStudent && currentStudent.id === thisId && url && avatarImg.isConnected) {
        avatarImg.onload = () => {
          if (currentStudent && currentStudent.id === thisId) {
            avatarImg.hidden = false;
            avatarText.hidden = true;
          }
        };
        avatarImg.onerror = () => {
          avatarImg.hidden = true;
          avatarText.hidden = false;
        };
        avatarImg.src = url;
      }
    });

    const rows = buildStudentMonthRows(s);
    const payableBills = rows.filter((b) => ['unpaid', 'partial'].includes(String(b.status || 'unpaid').toLowerCase()));
    const paidRows = rows.filter((b) => String(b.status || '').toLowerCase() === 'paid');

    const totalBaseDue = rupees(payableBills.reduce((sum, b) => (
      sum + Math.max(0, rupees(b.monthlyFee || 0) - rupees(b.paidAmount || 0) - rupees(b.waivedAmount || 0))
    ), 0));
    const totalLateDue = rupees(payableBills.reduce((sum, b) => sum + computeLateFee(b, today), 0));
    const totalPaidSum = rupees(paidRows.reduce((sum, b) => sum + rupees(b.paidAmount || b.monthlyFee || 0), 0));

    const startMonthYM = s.firstMonthlyMonth || firstMonthlyMonth(s.admissionDate);
    $('sf-m-rate').textContent = formatINR(Number(s.monthlyFee || 0));
    $('sf-m-start').textContent = startMonthYM ? `From ${formatShortMonthYear(startMonthYM)}` : 'Ongoing billing';
    $('sf-m-paid').textContent = formatINR(totalPaidSum);
    $('sf-m-paid-count').textContent = `${paidRows.length} month${paidRows.length === 1 ? '' : 's'} settled`;
    $('sf-m-due').textContent = formatINR(totalBaseDue);
    $('sf-m-due-count').textContent = `${payableBills.length} bill${payableBills.length === 1 ? '' : 's'} unpaid`;
    $('sf-m-late').textContent = formatINR(totalLateDue);
    paintLateRuleText();

    const billsCountEl = $('sf-bills-count');
    if (billsCountEl) billsCountEl.textContent = `${rows.length} month${rows.length === 1 ? '' : 's'}`;

    const collectAllBtn = $('sf-btn-collect-all');
    const collectAllLbl = $('sf-btn-collect-all-lbl');
    if (collectAllBtn) {
      if (payableBills.length > 0) {
        collectAllBtn.hidden = false;
        if (collectAllLbl) {
          collectAllLbl.textContent = payableBills.length > 1
            ? `Collect all due (${formatINR(totalBaseDue + totalLateDue)})`
            : `Collect due (${formatINR(totalBaseDue + totalLateDue)})`;
        }
        collectAllBtn.onclick = () => {
          openPaymentPopup({
            student: { ...s, ctx: 'school' },
            profile,
            preselectedOption: payableBills.length > 1 ? 'BILL_ALL' : undefined,
            preselectedBillId: payableBills.length === 1 ? payableBills[0].id : '',
            bills: payableBills,
            from: 'school-fees',
            onSuccess: () => refreshAfterCollect(s)
          });
        };
      } else {
        collectAllBtn.hidden = true;
      }
    }

    const tbody = $('sf-student-bills-tbody');
    if (tbody) {
      tbody.textContent = '';
      if (!rows.length) {
        const tr = mk('tr');
        const msg = currentBillsLoading
          ? 'Loading monthly bills...'
          : (startMonthYM
            ? `No monthly bills due yet. Monthly billing starts ${formatShortMonthYear(startMonthYM)}.`
            : 'No monthly bills generated for this student yet.');
        const td = mk('td', 'text-mute text-center', msg);
        td.colSpan = 6;
        td.style.padding = '18px 12px';
        tr.appendChild(td);
        tbody.appendChild(tr);
      } else {
        rows.forEach((b) => {
          const st = String(b.status || 'unpaid').toLowerCase();
          const tr = mk('tr', st === 'break-waived' ? 'sf-row-break' : '');
          const monthLabel = formatShortMonthYear(b.month) || b.month || '—';

          // Month
          const tdMonth = mk('td');
          tdMonth.dataset.label = 'Month';
          const monthVal = mk('div', 'pf-td-val');
          monthVal.appendChild(mk('strong', '', monthLabel));
          if (st === 'unpaid' || st === 'partial') {
            const effDue = dueDateForMonth(b.month) || b.dueDate;
            if (effDue) monthVal.appendChild(mk('div', 'pf-status-sub', `Due ${formatDateIN(effDue)}`));
          } else if (st === 'break-waived' && b._breakInfo?.startMonth) {
            monthVal.appendChild(mk('div', 'pf-status-sub', `Break (${formatBreakPeriod(b._breakInfo.startMonth, b._breakInfo.plannedEndMonth || b._breakInfo.endMonth)})`));
          } else if (b.dueDate) {
            monthVal.appendChild(mk('div', 'pf-status-sub', `Due ${formatDateIN(b.dueDate)}`));
          }
          tdMonth.appendChild(monthVal);

          // Fee
          const tdFee = mk('td', 'num');
          tdFee.dataset.label = 'Fee';
          tdFee.textContent = st === 'break-waived' ? '₹0.00' : formatINR(b.monthlyFee || 0);

          // Late fine
          const dl = (st === 'unpaid' || st === 'partial') ? daysLate(b.month, today) : 0;
          const lateNow = (st === 'unpaid' || st === 'partial') ? computeLateFee(b, today) : 0;
          const tdLate = mk('td', 'num');
          tdLate.dataset.label = 'Late fine';
          if (st === 'break-waived' || st === 'stopped' || st === 'cancelled') {
            tdLate.className = 'num text-mute';
            tdLate.textContent = '—';
          } else if (st === 'paid') {
            if (b.waived) {
              tdLate.innerHTML = '<span class="text-mute">Waived</span>';
            } else {
              const pLate = Number(b.lateFee || 0);
              tdLate.textContent = formatINR(pLate);
              if (pLate <= 0) tdLate.classList.add('text-mute');
            }
          } else {
            tdLate.textContent = formatINR(lateNow);
            if (lateNow > 0) tdLate.className = 'num text-danger font-semibold';
            else tdLate.classList.add('text-mute');
          }

          // Status
          const tdSt = mk('td');
          tdSt.dataset.label = 'Status';
          const stVal = mk('div', 'pf-td-val');
          if (st === 'paid') {
            stVal.innerHTML = '<span class="uk-pill active">Paid</span>';
          } else if (st === 'break-waived') {
            stVal.innerHTML = '<span class="uk-pill break-grey">Break - no fee</span>';
          } else if (st === 'stopped' || st === 'cancelled') {
            stVal.innerHTML = '<span class="uk-pill completed">Stopped</span>';
          } else if (dl > 0) {
            stVal.innerHTML = `<span class="uk-pill overdue">Overdue</span><div class="pf-status-sub">${dl} day${dl === 1 ? '' : 's'} late</div>`;
          } else if (st === 'partial') {
            stVal.innerHTML = '<span class="uk-pill unpaid">Partial</span>';
          } else {
            stVal.innerHTML = '<span class="uk-pill unpaid">Unpaid</span>';
          }
          tdSt.appendChild(stVal);

          // Receipt no.
          const tdRcpt = mk('td');
          tdRcpt.dataset.label = 'Receipt no.';
          if (st === 'paid' && b.receiptNo) {
            const pId = resolvePaymentIdForBill(b, s);
            const rLink = mk('a', 'pf-receipt-link sf-rcpt-code', b.receiptNo);
            rLink.href = `#/payments/${encodeURIComponent(s.id)}/${encodeURIComponent(pId)}/receipt?from=school-fees`;
            tdRcpt.appendChild(rLink);
          } else {
            tdRcpt.innerHTML = '<span class="text-mute">—</span>';
          }

          // Action
          const tdAct = mk('td', 'act');
          tdAct.dataset.label = 'Action';
          if (st === 'unpaid' || st === 'partial') {
            const btn = mk('button', 'ui-btn primary sm pf-btn-collect');
            btn.type = 'button';
            btn.innerHTML = '<i data-lucide="wallet"></i><span>Collect</span>';
            btn.addEventListener('click', () => {
              openPaymentPopup({
                student: { ...s, ctx: 'school' },
                profile,
                preselectedBillId: b.id,
                bills: payableBills,
                from: 'school-fees',
                onSuccess: () => refreshAfterCollect(s)
              });
            });
            tdAct.appendChild(btn);
          } else if (st === 'paid') {
            const pId = resolvePaymentIdForBill(b, s);
            const rBtn = mk('button', 'ui-btn ghost sm pf-btn-receipt');
            rBtn.type = 'button';
            rBtn.innerHTML = '<i data-lucide="receipt"></i><span>Receipt</span>';
            rBtn.addEventListener('click', () => {
              location.hash = `#/payments/${encodeURIComponent(s.id)}/${encodeURIComponent(pId)}/receipt?from=school-fees`;
            });
            tdAct.appendChild(rBtn);
          } else if (st === 'break-waived') {
            tdAct.appendChild(mk('span', 'sf-break-locked', 'No fee'));
          } else {
            tdAct.appendChild(mk('span', 'text-mute', '—'));
          }

          tr.append(tdMonth, tdFee, tdLate, tdSt, tdRcpt, tdAct);
          tbody.appendChild(tr);
        });
      }
    }

    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  // ---------- Bind Events ----------
  const searchInput = $('sf-search-input');
  const searchBtn = $('sf-search-btn');
  const clearBtn = $('sf-search-clear');

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      const val = searchInput.value.trim();
      if (clearBtn) clearBtn.hidden = !val;
      if (!val) {
        closeSearchDropdown();
        return;
      }
      renderSearchDropdown(findMatchingStudents(val));
    });

    searchInput.addEventListener('keydown', (e) => {
      const dd = $('sf-search-dropdown');
      const isOpen = dd && !dd.hidden && currentSuggestions.length > 0;
      if (e.key === 'ArrowDown') {
        if (isOpen) {
          e.preventDefault();
          highlightedIndex = (highlightedIndex + 1) % currentSuggestions.length;
          updateSuggestionHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        if (isOpen) {
          e.preventDefault();
          highlightedIndex = (highlightedIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
          updateSuggestionHighlight();
        }
      } else if (e.key === 'Escape') {
        closeSearchDropdown();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (isOpen && highlightedIndex >= 0 && currentSuggestions[highlightedIndex]) {
          const chosen = currentSuggestions[highlightedIndex];
          searchInput.value = chosen.studentId || chosen.name || '';
          closeSearchDropdown();
          openStudentPanel(chosen);
        } else {
          closeSearchDropdown();
          executeSearch();
        }
      }
    });
  }

  const onOutsideClick = (e) => {
    const wrap = container ? container.querySelector('.pf-search-input-wrap') : document.querySelector('#sf-collect-view .pf-search-input-wrap');
    if (wrap && !wrap.contains(e.target)) closeSearchDropdown();
  };
  document.addEventListener('click', onOutsideClick);

  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      closeSearchDropdown();
      executeSearch();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      clearBtn.hidden = true;
      resetSearchResults();
    });
  }

  const copyBtn = $('sf-btn-copy-id');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      if (currentStudent?.studentId) {
        navigator.clipboard?.writeText(currentStudent.studentId).then(() => {
          showToast({ type: 'success', message: 'Student ID copied: ' + currentStudent.studentId });
        }).catch(() => {});
      }
    });
  }

  const profileBtn = $('sf-btn-view-profile');
  if (profileBtn) {
    profileBtn.addEventListener('click', () => {
      if (currentStudent?.id) location.hash = '#/students/' + encodeURIComponent(currentStudent.id);
    });
  }

  const allPayBtn = $('sf-btn-all-payments');
  if (allPayBtn) {
    allPayBtn.addEventListener('click', () => {
      if (currentStudent?.id) location.hash = '#/students/' + encodeURIComponent(currentStudent.id) + '?tab=payments';
    });
  }

  cleanupPage = () => {
    alive = false;
    window.removeEventListener('uic:data-mutated', onMutated);
    window.removeEventListener('uic:meta-mutated', onMutated);
    document.removeEventListener('click', onOutsideClick);
  };

  await load();

  // Deep-link ?student=<id>
  const qIdx = (location.hash || '').indexOf('?');
  let openedDirect = false;
  if (qIdx !== -1) {
    const params = new URLSearchParams(location.hash.slice(qIdx));
    const stParam = params.get('student');
    if (stParam) {
      let targetStu = findStudentByKey(stParam);
      if (!targetStu) {
        try {
          const snap = await getDoc(doc(db, 'students', stParam));
          if (snap.exists() && snap.data()?.ctx === 'school') {
            targetStu = { id: snap.id, ...snap.data() };
          }
        } catch (_) {}
      }
      if (targetStu) {
        openedDirect = true;
        if (searchInput) {
          searchInput.value = targetStu.studentId || targetStu.name || '';
          if (clearBtn) clearBtn.hidden = false;
        }
        markRouteScrollHandled();
        openStudentPanel(targetStu);
      }
    }
  }
  if (!openedDirect) {
    requestAnimationFrame(() => {
      if (searchInput && searchInput.focus) searchInput.focus({ preventScroll: true });
    });
  }
  if (typeof lucide !== 'undefined') lucide.createIcons();
}
