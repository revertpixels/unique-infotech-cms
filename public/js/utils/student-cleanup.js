// student-cleanup.js — Shared inactive-student filtering, activity computation,
// pre-delete JSON/CSV backup download, bulk Drop, and safe Super Admin purge
// across Youth Centre (#/students) and Unique Kids (#/school-students).

import {
  collection,
  getDocs,
  query,
  where,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { ref as storageRef, deleteObject } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js';
import { showToast } from '../components/toast.js?v=1.8.221';
import { createDatePicker } from '../components/ui-datepicker.js?v=1.8.221';
import {
  openStudentActionModal,
  smAlert,
  smField,
  smTextarea,
  smTypeConfirm,
  smButtons,
  smNote
} from '../components/student-action-modal.js?v=1.8.221';
import { formatINR, formatDateIN, formatPersonName } from './formatter.js?v=1.8.221';
import { todayISO } from './session-rules.js?v=1.8.221';
import { computeKidsStudentDues } from './school-billing.js?v=1.8.221';
import { downloadCsv } from '../services/report.service.js?v=1.8.221';

export const ACTIVITY_FILTER_OPTIONS = [
  { value: 'all', label: 'All activity', icon: 'activity' },
  { value: '3m', label: 'Inactive 3+ months', icon: 'clock' },
  { value: '6m', label: 'Inactive 6+ months', icon: 'clock' },
  { value: '12m', label: 'Inactive 12+ months', icon: 'clock' }
];

const INACTIVE_MONTHS = {
  '3m': 3,
  '6m': 6,
  '12m': 12
};

function toISODate(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const m = val.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : '';
  }
  if (typeof val?.toDate === 'function') {
    try {
      return toISODate(val.toDate().toISOString());
    } catch (_) {
      return '';
    }
  }
  if (typeof val?.seconds === 'number') {
    try {
      return new Date(val.seconds * 1000).toISOString().slice(0, 10);
    } catch (_) {
      return '';
    }
  }
  return '';
}

export function subtractMonthsISO(isoDate, months) {
  const base = toISODate(isoDate) || todayISO();
  const [y, m, d] = base.split('-').map(Number);
  if (!y || !m || !d) return base;
  const targetTotalMonths = y * 12 + (m - 1) - Number(months || 0);
  const ny = Math.floor(targetTotalMonths / 12);
  const nm = ((targetTotalMonths % 12) + 12) % 12;
  const maxDay = new Date(ny, nm + 1, 0).getDate();
  const nd = Math.min(d, maxDay);
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

function monthsBetweenApprox(fromISO, toISO) {
  if (!fromISO || !toISO || fromISO >= toISO) return 0;
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  let diff = (y2 - y1) * 12 + (m2 - m1);
  if (d2 < d1) diff -= 1;
  return Math.max(0, diff);
}

function daysBetweenISO(fromISO, toISO) {
  if (!fromISO || !toISO) return 0;
  const t1 = Date.parse(fromISO + 'T00:00:00Z');
  const t2 = Date.parse(toISO + 'T00:00:00Z');
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.round((t2 - t1) / 86400000));
}

export function computeStudentLastActivity(student, {
  payments = [],
  bills = [],
  breaks = [],
  asOfDate = ''
} = {}) {
  const today = asOfDate || todayISO();
  const s = student || {};
  const candidates = [];
  const push = (rawDate, source) => {
    const iso = toISODate(rawDate);
    if (!iso) return;
    candidates.push({ date: iso, source });
  };

  push(s.admissionDate, 'Admission');
  push(s.paymentDate, 'Admission payment');
  push(s.fullPaidOn, 'Full payment');

  if (Array.isArray(s.feeSchedule)) {
    for (const it of s.feeSchedule) {
      if (it && (it.paid || it.paidOn || it.paidDate)) {
        push(it.paidOn || it.paidDate, 'Installment payment');
      }
    }
  }
  if (Array.isArray(s.packageHistory)) {
    for (const h of s.packageHistory) push(h?.at || h?.date, 'Level upgrade');
  }
  if (Array.isArray(s.courseHistory)) {
    for (const h of s.courseHistory) push(h?.recordedAt || h?.endDate, 'Course history');
  }
  if (Array.isArray(s.batchHistory)) {
    for (const h of s.batchHistory) push(h?.date || h?.at, 'Batch change');
  }
  if (Array.isArray(s.statusHistory)) {
    for (const h of s.statusHistory) push(h?.date || h?.at, 'Status update');
  }
  if (s.droppedAt || s.dropLastDay) push(s.dropLastDay || s.droppedAt, 'Dropped');
  if (s.completedAt || s.completionDate) push(s.completionDate || s.completedAt, 'Completed');
  if (s.breakFrom) push(`${String(s.breakFrom).slice(0, 7)}-01`, 'Break');

  for (const p of (payments || [])) {
    if (!p) continue;
    const matchDoc = p.studentDocId === s.id || p.studentId === s.id;
    const matchCode = Boolean(s.studentId && (p.studentId === s.studentId || p.studentCode === s.studentId))
      && (!s.sessionId || !p.sessionId || p.sessionId === s.sessionId);
    if (!matchDoc && !matchCode) continue;
    push(p.receivedDate || p.date || p.admissionDate || p.createdAt, 'Payment receipt');
  }

  for (const b of (bills || [])) {
    if (!b || (b.studentId !== s.id && (!s.studentId || b.studentId !== s.studentId))) continue;
    const st = String(b.status || '').toLowerCase();
    if (st === 'paid' || Number(b.paidAmount || 0) > 0) {
      const paidIso = toISODate(b.paidDate) || toISODate(b.updatedAt) || (b.month ? `${String(b.month).slice(0, 7)}-10` : '');
      push(paidIso, 'Monthly bill paid');
    }
  }

  for (const br of (breaks || [])) {
    if (!br) continue;
    const match = br.studentId === s.id || (s.studentId && (br.studentId === s.studentId || br.studentCode === s.studentId));
    if (!match) continue;
    if (br.actualReturnDate) push(br.actualReturnDate, 'Break return');
    else if (br.startMonth) push(`${String(br.startMonth).slice(0, 7)}-01`, 'Break started');
  }

  if (!candidates.length) {
    push(s.updatedAt || s.createdAt, 'Record saved');
  }

  candidates.sort((a, b) => a.date.localeCompare(b.date));
  const latest = candidates[candidates.length - 1] || { date: '', source: 'Unknown' };
  const monthsAgo = latest.date ? monthsBetweenApprox(latest.date, today) : 0;
  const daysAgo = latest.date ? daysBetweenISO(latest.date, today) : 0;
  let relLabel = 'Today';
  if (!latest.date) relLabel = 'No activity';
  else if (monthsAgo >= 12) {
    const yrs = Math.floor(monthsAgo / 12);
    const remMo = monthsAgo % 12;
    relLabel = remMo ? `${yrs}y ${remMo}m ago` : `${yrs}y ago`;
  } else if (monthsAgo >= 1) {
    relLabel = `${monthsAgo} mo ago`;
  } else if (daysAgo > 0) {
    relLabel = `${daysAgo}d ago`;
  }

  return {
    date: latest.date,
    source: latest.source,
    monthsAgo,
    daysAgo,
    relLabel
  };
}

export function isStudentInactiveForBucket(activityInfo, bucket, asOfDate = '') {
  const months = INACTIVE_MONTHS[bucket];
  if (!months) return true;
  if (!activityInfo || !activityInfo.date) return false;
  const cutoff = subtractMonthsISO(asOfDate || todayISO(), months);
  return activityInfo.date <= cutoff;
}

export function getStudentDueAmount(student, { bills = [], breaks = [], asOfDate = '' } = {}) {
  const s = student || {};
  if ((s.ctx || 'youth') === 'school') {
    const st = String(s.status || 'active').toLowerCase();
    if (st === 'dropped' || st === 'ended') return 0;
    return computeKidsStudentDues(s, bills, breaks, asOfDate).totalDue;
  }
  const st = String(s.status || 'active').toLowerCase();
  if (st === 'dropped' || st === 'archived') return 0;
  if (Number.isFinite(Number(s.balanceDue))) return Math.max(0, Number(s.balanceDue));
  return Math.max(0, Number(s.feeTotal || 0) - Number(s.paidAmount ?? s.totalPaid ?? 0));
}

export function exportStudentsSelectionCsv({
  studentsList = [],
  ctx = 'youth',
  courseNameOf = (s) => s.courseName || '',
  batchNameOf = (s) => s.batchName || '',
  branchOrSessionOf = (s) => s.sessionName || s.branchName || '',
  activityOf = () => ({ date: '', source: '' }),
  dueOf = () => 0
} = {}) {
  const isSchool = ctx === 'school';
  const headers = [
    'Student ID',
    'Student Name',
    'Guardian',
    'Phone',
    isSchool ? 'Level' : 'Course',
    'Batch',
    isSchool ? 'Branch' : 'Branch / Session',
    'Admission Date',
    'Status',
    'Current Due (INR)'
  ];
  if (isSchool) {
    headers.push('Last Activity Date', 'Last Activity Source');
  }
  const rows = studentsList.map((s) => {
    const row = [
      s.studentId || s.id || '',
      formatPersonName(s.name || '') || '',
      formatPersonName(s.guardianName || '') || '',
      s.phone || '',
      courseNameOf(s) || '',
      batchNameOf(s) || '',
      branchOrSessionOf(s) || '',
      s.admissionDate ? formatDateIN(s.admissionDate) : '',
      s.status || 'active',
      Number(dueOf(s) || 0)
    ];
    if (isSchool) {
      const act = activityOf(s) || {};
      row.push(act.date ? formatDateIN(act.date) : '', act.source || '');
    }
    return row;
  });
  downloadCsv(`students-selected-${isSchool ? 'kids' : 'youth'}-${todayISO()}.csv`, headers, rows);
}

function triggerBlobDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function escCsv(val) {
  const s = val == null ? '' : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function collectStudentPurgeSnapshot(db, student, ctx = 'youth') {
  const s = student || {};
  const isSchool = ctx === 'school' || s.ctx === 'school';
  const subcols = ['docs', 'payment', 'aadhaar', 'activity'];
  const subRefs = [];
  const docsMetadata = [];
  const storagePaths = [];
  const subPaymentDocs = [];

  for (const sc of subcols) {
    try {
      const snap = await getDocs(collection(db, 'students', s.id, sc));
      snap.docs.forEach((d) => {
        subRefs.push(d.ref);
        const data = d.data() || {};
        if (sc === 'docs') {
          const { data: rawDataUrl, ...rest } = data;
          if (typeof rest.storagePath === 'string' && rest.storagePath.trim()) {
            storagePaths.push(rest.storagePath.trim());
          }
          docsMetadata.push({
            id: d.id,
            ...rest,
            hasEmbeddedData: Boolean(rawDataUrl)
          });
        } else if (sc === 'payment') {
          subPaymentDocs.push({ id: d.id, ...data });
        }
      });
    } catch (_) { /* ignore missing/inaccessible subcollection */ }
  }

  const rootCols = ['bills', 'payments', 'waivers', 'breaks', 'transfers', 'enrolments'];
  const rootRefs = [];
  const rootRecords = {
    bills: [],
    payments: [...subPaymentDocs],
    waivers: [],
    breaks: [],
    transfers: [],
    enrolments: []
  };
  const seenRootPath = new Set();

  const matchesSafetyFilter = (data) => {
    if (!data) return false;
    if (isSchool) {
      if (data.ctx && data.ctx !== 'school') return false;
      if (data.studentDocId && data.studentDocId !== s.id) return false;
      return true;
    }
    if (data.studentDocId && data.studentDocId === s.id) return true;
    if (s.sessionId && data.sessionId) return data.sessionId === s.sessionId;
    return !s.sessionId;
  };

  for (const rc of rootCols) {
    try {
      const queriesToRun = [getDocs(query(collection(db, rc), where('studentId', '==', s.id)))];
      if (s.studentId && s.studentId !== s.id) {
        queriesToRun.push(getDocs(query(collection(db, rc), where('studentId', '==', s.studentId))));
      }
      const snaps = await Promise.all(queriesToRun);
      snaps.forEach((snap, qIdx) => {
        snap.docs.forEach((d) => {
          if (seenRootPath.has(d.ref.path)) return;
          const data = d.data() || {};
          if (qIdx > 0 && !matchesSafetyFilter(data)) return;
          seenRootPath.add(d.ref.path);
          rootRefs.push(d.ref);
          rootRecords[rc].push({ id: d.id, ...data });
        });
      });
    } catch (_) { /* non-fatal */ }
  }

  // Compute exact non-waiver payments count & rupee total removed from reports upon deletion
  const nonWaiverDocs = rootRecords.payments.filter((p) => {
    const t = String(p.type || '').toUpperCase().trim();
    if (t === 'WA' || t === 'WAIVER') return false;
    const amt = Number(p.totalAmount ?? p.actualAmountReceived ?? p.amount ?? 0);
    if (p.waived === true && amt <= 0) return false;
    return amt > 0;
  });
  let removedPaymentsCount = nonWaiverDocs.length;
  let removedPaymentsTotal = nonWaiverDocs.reduce((sum, p) => (
    sum + Number(p.totalAmount ?? p.actualAmountReceived ?? p.amount ?? 0)
  ), 0);
  if (isSchool && subPaymentDocs.length === 0) {
    const hasExplicitAdmDoc = nonWaiverDocs.some((p) => {
      const t = String(p.type || '').toUpperCase().trim();
      return t === 'AD' || t === 'FULL' || t === 'ADMISSION';
    });
    const inlineAdmAmt = Number(s.actualAmountReceived ?? s.receivedTotal ?? s.admissionFee ?? 0);
    const pMode = String(s.paymentMode || '').toLowerCase().trim();
    if (!hasExplicitAdmDoc && inlineAdmAmt > 0 && pMode !== 'none' && (s.receiptNo || s.paymentMode)) {
      removedPaymentsCount += 1;
      removedPaymentsTotal += inlineAdmAmt;
    }
  }

  return {
    student: { ...s },
    docsMetadata,
    storagePaths,
    rootRecords,
    subRefs,
    rootRefs,
    removedPaymentsCount,
    removedPaymentsTotal: Math.round(removedPaymentsTotal * 100) / 100
  };
}

export function downloadBackupBundle(snapshots = [], ctx = 'youth') {
  const isSchool = ctx === 'school';
  const slug = isSchool ? 'kids' : 'youth';
  const stamp = todayISO();
  const baseName = `backup-before-delete-${slug}-${snapshots.length}stu-${stamp}`;

  const jsonPayload = {
    exportedAt: new Date().toISOString(),
    ctx: isSchool ? 'school' : 'youth',
    count: snapshots.length,
    students: snapshots.map((sn) => ({
      student: sn.student,
      docsMetadata: sn.docsMetadata,
      bills: sn.rootRecords.bills,
      payments: sn.rootRecords.payments,
      waivers: sn.rootRecords.waivers,
      breaks: sn.rootRecords.breaks,
      enrolments: sn.rootRecords.enrolments,
      transfers: sn.rootRecords.transfers
    }))
  };
  const jsonFilename = `${baseName}.json`;
  triggerBlobDownload(jsonFilename, JSON.stringify(jsonPayload, null, 2), 'application/json;charset=utf-8;');

  const csvHeaders = [
    'Student Doc ID',
    'Student ID',
    'Name',
    'Guardian',
    'Phone',
    isSchool ? 'Level' : 'Course',
    'Batch',
    'Admission Date',
    'Status',
    'Payments Count',
    'Total Payments Amount (INR)',
    'Bills Count',
    'Breaks Count',
    'Docs Count',
    'Document Keys'
  ];
  const csvRows = snapshots.map((sn) => {
    const s = sn.student || {};
    const pays = sn.rootRecords.payments || [];
    const totalPaid = pays.reduce((sum, p) => sum + Number(p.totalAmount ?? p.actualAmountReceived ?? p.amount ?? 0), 0);
    return [
      s.id || '',
      s.studentId || '',
      s.name || '',
      s.guardianName || '',
      s.phone || '',
      s.courseName || s.courseLevelName || '',
      s.batchName || '',
      s.admissionDate || '',
      s.status || '',
      pays.length,
      totalPaid,
      (sn.rootRecords.bills || []).length,
      (sn.rootRecords.breaks || []).length,
      (sn.docsMetadata || []).length,
      (sn.docsMetadata || []).map((d) => d.id || d.name).filter(Boolean).join('; ')
    ];
  });
  const csvContent = '\uFEFF' + [csvHeaders.map(escCsv).join(','), ...csvRows.map((r) => r.map(escCsv).join(','))].join('\r\n');
  const csvFilename = `${baseName}.csv`;
  triggerBlobDownload(csvFilename, csvContent, 'text/csv;charset=utf-8;');

  return { jsonFilename, csvFilename };
}

async function deleteStudentStoragePaths(storage, s, extraPaths = []) {
  if (!storage || !s || !s.id) return;
  const paths = [
    `students/${s.id}/photo`,
    `students/${s.id}/signature`,
    `students/${s.id}/dobProof`,
    `students/${s.id}/marksheet`,
    `students/${s.id}/docs/photo`,
    `students/${s.id}/docs/signature`,
    `students/${s.id}/docs/dobProof`,
    `students/${s.id}/docs/marksheet`
  ];
  if (s.studentId && s.studentId !== s.id) {
    paths.push(`students/${s.studentId}/photo`, `students/${s.studentId}/signature`);
  }
  for (const ep of (extraPaths || [])) {
    if (ep && !paths.includes(ep)) paths.push(ep);
  }
  await Promise.allSettled(paths.map(async (p) => {
    try {
      await deleteObject(storageRef(storage, p));
    } catch (_) { /* ignore missing file */ }
  }));
}

export async function purgeCollectedStudent({
  db,
  storage = null,
  snapshot,
  ctx = 'youth',
  actorEmail = 'admin',
  mode = 'delete',
  reason = '',
  lastDay = '',
  bulkBatchId = ''
}) {
  const s = snapshot.student;
  const allRefs = [...(snapshot.subRefs || []), ...(snapshot.rootRefs || [])];
  const totalRecords = allRefs.length + 1;

  try {
    await addDoc(collection(db, 'deletionLog'), {
      ctx: ctx === 'school' ? 'school' : 'youth',
      type: mode,
      ...(bulkBatchId ? { bulkBatchId } : {}),
      studentDocId: s.id || '',
      studentCode: s.studentId || '',
      name: s.name || '',
      sessionName: s.sessionName || '',
      courseName: s.courseName || s.courseLevelName || '',
      branchName: s.branchName || '',
      reason: reason || '',
      lastDay: lastDay || '',
      recordsDeleted: totalRecords,
      by: actorEmail || 'admin',
      at: new Date().toISOString()
    });
  } catch (logErr) {
    console.warn('[student-cleanup] deletionLog failed', logErr);
  }

  try {
    await deleteStudentStoragePaths(storage, s, snapshot.storagePaths || []);
  } catch (_) { /* non-blocking */ }

  for (let i = 0; i < allRefs.length; i += 400) {
    try {
      const wb = writeBatch(db);
      allRefs.slice(i, i + 400).forEach((r) => wb.delete(r));
      await wb.commit();
    } catch (_) {
      await Promise.allSettled(allRefs.slice(i, i + 400).map((r) => deleteDoc(r)));
    }
  }

  await deleteDoc(doc(db, 'students', s.id));
  return totalRecords;
}

export async function openBulkDropModal({
  students = [],
  ctx = 'youth',
  db,
  actorEmail = 'admin',
  onDone = async () => {}
} = {}) {
  const isSchool = ctx === 'school';
  const eligible = students.filter((s) => {
    const st = String(s.status || 'active').toLowerCase();
    return st === 'active' || st === 'break';
  });
  if (!eligible.length) {
    showToast({ type: 'warning', message: 'None of the selected students are currently Active or On Break.' });
    return;
  }

  let saving = false;
  const popup = openStudentActionModal({
    title: `Drop ${eligible.length} Student${eligible.length === 1 ? '' : 's'}`,
    subtitle: `${isSchool ? 'Unique Kids' : 'Youth Centre'} • ${students.length - eligible.length > 0 ? `${students.length - eligible.length} already dropped/completed skipped` : 'All selected eligible'}`,
    icon: 'user-x',
    tone: 'danger',
    saving: () => saving
  });
  const c = popup.form;

  c.appendChild(smAlert(
    `Dropping stops future attendance and billing for <strong>${eligible.length}</strong> selected student${eligible.length === 1 ? '' : 's'}. Existing payments and history stay preserved.`,
    { tone: 'warning' }
  ));

  const listBox = document.createElement('div');
  listBox.className = 'adm-bulk-preview-list';
  listBox.innerHTML = eligible.slice(0, 8).map((s) =>
    `<div class="adm-bulk-preview-item"><span>${formatPersonName(s.name || 'Student')}</span><span class="font-mono text-mute">${s.studentId || s.id}</span></div>`
  ).join('') + (eligible.length > 8 ? `<div class="adm-bulk-preview-more">+ ${eligible.length - 8} more</div>` : '');
  c.appendChild(listBox);

  const dateHost = document.createElement('div');
  let lastDayPicker = null;
  let reasonTa = null;
  let okBtn = null;
  const check = () => {
    if (!okBtn) return;
    okBtn.disabled = saving || !(lastDayPicker && lastDayPicker.value) || !(reasonTa && reasonTa.value.trim());
  };

  lastDayPicker = createDatePicker(dateHost, {
    value: todayISO(),
    max: todayISO(),
    ariaLabel: 'Last day attended',
    onChange: () => check()
  });
  c.appendChild(smField('Last day attended', dateHost, { required: true }));

  const { wrap: reasonWrap, textarea } = smTextarea('Reason for bulk drop...');
  reasonTa = textarea;
  c.appendChild(smField('Reason for dropping', reasonWrap, { required: true }));
  reasonTa.addEventListener('input', check);

  const btns = smButtons(popup, `Drop ${eligible.length} Student${eligible.length === 1 ? '' : 's'}`, { icon: 'user-x', tone: 'danger' });
  okBtn = btns.okBtn;
  const { setSaving } = btns;
  check();
  popup.refreshIcons();

  okBtn.addEventListener('click', async () => {
    if (saving) return;
    saving = true;
    setSaving(true);
    const lastDay = lastDayPicker.value || todayISO();
    const reason = reasonTa.value.trim();
    const bulkBatchId = `bulk_drop_${Date.now()}`;
    try {
      for (const s of eligible) {
        await updateDoc(doc(db, 'students', s.id), {
          status: 'dropped',
          droppedAt: serverTimestamp(),
          dropReason: reason,
          dropLastDay: lastDay,
          updatedAt: serverTimestamp()
        });
        await addDoc(collection(db, 'deletionLog'), {
          ctx: isSchool ? 'school' : 'youth',
          type: 'bulk_drop',
          bulkBatchId,
          studentDocId: s.id || '',
          studentCode: s.studentId || '',
          name: s.name || '',
          sessionName: s.sessionName || '',
          courseName: s.courseName || s.courseLevelName || '',
          branchName: s.branchName || '',
          reason,
          lastDay,
          recordsDeleted: 0,
          by: actorEmail || 'admin',
          at: new Date().toISOString()
        }).catch(() => {});
      }
      window.dispatchEvent(new CustomEvent('uic:data-mutated', { detail: { reason: 'student:bulk-drop', count: eligible.length } }));
      showToast({ type: 'success', message: `${eligible.length} student${eligible.length === 1 ? '' : 's'} marked as Dropped.` });
      saving = false;
      setSaving(false);
      popup.close(true);
      await onDone();
    } catch (err) {
      console.error('[student-cleanup] bulk drop failed', err);
      showToast({ type: 'error', message: 'Bulk drop failed: ' + (err.message || 'error') });
      saving = false;
      setSaving(false);
      check();
    }
  });
}

export async function openDeleteStudentsModal({
  students = [],
  ctx = 'youth',
  db,
  storage = null,
  bills = [],
  breaks = [],
  actorEmail = 'admin',
  onDone = async () => {}
} = {}) {
  const list = (students || []).filter((s) => s && s.id);
  if (!list.length) return;
  const isSchool = ctx === 'school';
  const requiredPhrase = `DELETE ${list.length}`;

  let saving = false;
  const singleStu = list.length === 1 ? list[0] : null;
  const popup = openStudentActionModal({
    title: list.length === 1 ? 'Delete Permanently' : `Delete ${list.length} Students Permanently`,
    subtitle: singleStu ? '' : `${isSchool ? 'Unique Kids' : 'Youth Centre'} • ${list.length} selected records`,
    student: singleStu,
    courseName: singleStu ? (singleStu.courseName || singleStu.courseLevelName || '') : '',
    batchName: singleStu ? (singleStu.batchName || '') : '',
    icon: 'trash-2',
    tone: 'danger',
    saving: () => saving
  });
  const c = popup.form;

  const waitNote = smNote('Inspecting records, unpaid dues and backup data...', { tone: 'muted' });
  c.appendChild(waitNote);

  const btns = smButtons(
    popup,
    list.length === 1 ? 'Backup & Delete Permanently' : `Backup & Delete ${list.length}`,
    { icon: 'trash-2', tone: 'danger' }
  );
  const { okBtn, setSaving } = btns;
  okBtn.disabled = true;
  popup.refreshIcons();

  let snapshots = [];
  try {
    snapshots = await Promise.all(list.map((s) => collectStudentPurgeSnapshot(db, s, ctx)));
  } catch (err) {
    waitNote.textContent = 'Could not load complete records for deletion: ' + (err.message || 'error');
    return;
  }
  if (!c.isConnected) return;
  waitNote.remove();

  // Check unpaid dues across all target students
  const dueRows = list.map((s, idx) => {
    const snBills = snapshots[idx]?.rootRecords?.bills || [];
    const stuBills = snBills.length ? snBills : bills.filter((b) => b.studentId === s.id || (s.studentId && b.studentId === s.studentId));
    const dueAmt = isSchool
      ? computeKidsStudentDues(s, stuBills, breaks).totalDue
      : getStudentDueAmount(s);
    return { student: s, due: dueAmt };
  }).filter((x) => x.due > 0);

  if (dueRows.length) {
    const itemsHtml = dueRows.slice(0, 8)
      .map((x) => `<li><strong>${formatPersonName(x.student.name || 'Student')}</strong> (${x.student.studentId || x.student.id}) — Due <strong>${formatINR(x.due)}</strong></li>`)
      .join('') + (dueRows.length > 8 ? `<li>+ ${dueRows.length - 8} more with unpaid dues</li>` : '');
    c.appendChild(smAlert(
      `<strong>Unpaid dues warning (${dueRows.length} student${dueRows.length === 1 ? '' : 's'}):</strong><ul style="margin:6px 0 0 18px;padding:0;">${itemsHtml}</ul>`,
      { tone: 'warning' }
    ));
  }

  const totalPayments = snapshots.reduce((sum, sn) => sum + Number(sn.removedPaymentsCount ?? sn.rootRecords.payments?.length ?? 0), 0);
  const totalPaymentsAmount = Math.round(snapshots.reduce((sum, sn) => sum + Number(sn.removedPaymentsTotal || 0), 0) * 100) / 100;
  const totalBills = snapshots.reduce((sum, sn) => sum + (sn.rootRecords.bills?.length || 0), 0);
  const totalBreaks = snapshots.reduce((sum, sn) => sum + (sn.rootRecords.breaks?.length || 0), 0);
  const totalDocs = snapshots.reduce((sum, sn) => sum + (sn.docsMetadata?.length || 0), 0);
  const formattedRs = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(totalPaymentsAmount);

  c.appendChild(smAlert(
    `<strong>This also removes ${totalPayments} ${totalPayments === 1 ? 'payment' : 'payments'} totalling Rs ${formattedRs} from all reports. A backup file is downloaded first.</strong><br>` +
    `Permanent deletion also removes <strong>${list.length}</strong> student${list.length === 1 ? '' : 's'}, ` +
    `${totalBills} bill${totalBills === 1 ? '' : 's'}, ${totalBreaks} break${totalBreaks === 1 ? '' : 's'}, ` +
    `${totalDocs} doc record${totalDocs === 1 ? '' : 's'}, subcollections &amp; Storage files.`,
    { tone: 'danger' }
  ));

  const { wrap: confirmWrap, input: confirmInp } = smTypeConfirm(requiredPhrase);
  c.appendChild(smField(`Type ${requiredPhrase} to confirm`, confirmWrap, { required: true }));

  const check = () => {
    okBtn.disabled = saving || confirmInp.value.trim() !== requiredPhrase;
  };
  confirmInp.addEventListener('input', check);
  check();
  popup.refreshIcons();

  okBtn.addEventListener('click', async () => {
    if (saving || confirmInp.value.trim() !== requiredPhrase) return;
    saving = true;
    setSaving(true);
    try {
      const backupInfo = downloadBackupBundle(snapshots, ctx);
      await new Promise((r) => setTimeout(r, 120));

      const bulkBatchId = list.length > 1 ? `bulk_del_${Date.now()}` : '';
      const modeName = list.length > 1 ? 'bulk_delete' : 'delete';
      let totalDeletedRecords = 0;
      for (const sn of snapshots) {
        totalDeletedRecords += await purgeCollectedStudent({
          db,
          storage,
          snapshot: sn,
          ctx,
          actorEmail,
          mode: modeName,
          bulkBatchId
        });
      }

      window.dispatchEvent(new CustomEvent('uic:data-mutated', {
        detail: { reason: list.length > 1 ? 'student:bulk-purge' : 'student:purge', count: list.length }
      }));
      showToast({
        type: 'success',
        message: `Backup downloaded (${backupInfo.csvFilename}) & ${list.length} student${list.length === 1 ? '' : 's'} deleted (${totalDeletedRecords} records).`
      });
      saving = false;
      setSaving(false);
      popup.close(true);
      await onDone();
    } catch (err) {
      console.error('[student-cleanup] delete failed', err);
      showToast({ type: 'error', message: 'Deletion failed: ' + (err.message || 'error') });
      saving = false;
      setSaving(false);
      check();
    }
  });
}

/**
 * Shared selection-mode controller for Youth (#/students) and Kids (#/school-students).
 * Checkboxes stay hidden until toggled via the "Select students" icon button in the card header.
 * Selection persists across pages and clears automatically when search or filters change.
 */
export function createStudentSelectionController({
  ctx = 'youth',
  isSuper = false,
  toggleBtn = null,
  thCheck = null,
  selectAllEl = null,
  bulkBar = null,
  noteEl = null,
  tableEl = null,
  onRender = () => {},
  getExportOptions = () => ({}),
  getDropOptions = () => ({}),
  getDeleteOptions = () => ({})
} = {}) {
  let selectionMode = false;
  const selectedIds = new Set();
  let lastFilterSig = null;
  let clearedNote = '';
  let latestList = [];
  let latestPageList = [];

  function syncToggleUi() {
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-active', selectionMode);
      toggleBtn.setAttribute('aria-pressed', selectionMode ? 'true' : 'false');
      const tip = selectionMode ? 'Exit selection' : 'Select students';
      toggleBtn.title = tip;
      toggleBtn.setAttribute('aria-label', tip);
    }
    if (thCheck) thCheck.hidden = !selectionMode;
    if (tableEl) tableEl.classList.toggle('is-selecting', selectionMode);
  }

  function renderNote() {
    if (!noteEl) return;
    if (!clearedNote || !selectionMode) {
      noteEl.hidden = true;
      noteEl.textContent = '';
      return;
    }
    noteEl.hidden = false;
    noteEl.textContent = '';
    const msgWrap = document.createElement('span');
    msgWrap.className = 'adm-sel-note-msg';
    const ic = document.createElement('i');
    ic.setAttribute('data-lucide', 'info');
    const txt = document.createElement('span');
    txt.textContent = clearedNote;
    msgWrap.append(ic, txt);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'adm-sel-note-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notice');
    closeBtn.innerHTML = '&times;';
    closeBtn.onclick = () => {
      clearedNote = '';
      renderNote();
    };
    noteEl.append(msgWrap, closeBtn);
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function refreshBar({ list = latestList, pageList = latestPageList } = {}) {
    latestList = Array.isArray(list) ? list : [];
    latestPageList = Array.isArray(pageList) ? pageList : [];
    syncToggleUi();
    renderNote();

    const pageSelectedCount = latestPageList.filter((st) => selectedIds.has(st.id)).length;
    if (selectAllEl) {
      selectAllEl.disabled = !selectionMode || latestPageList.length === 0;
      selectAllEl.checked = selectionMode && latestPageList.length > 0 && pageSelectedCount === latestPageList.length;
      selectAllEl.indeterminate = selectionMode && pageSelectedCount > 0 && pageSelectedCount < latestPageList.length;
      selectAllEl.onchange = () => {
        if (!selectionMode) return;
        clearedNote = '';
        if (selectAllEl.checked) latestPageList.forEach((st) => selectedIds.add(st.id));
        else latestPageList.forEach((st) => selectedIds.delete(st.id));
        onRender();
      };
    }

    if (!bulkBar) return;
    const selStudents = selectionMode ? latestList.filter((st) => selectedIds.has(st.id)) : [];
    if (!selStudents.length) {
      bulkBar.hidden = true;
      bulkBar.textContent = '';
      return;
    }

    bulkBar.hidden = false;
    bulkBar.textContent = '';

    const infoDiv = document.createElement('div');
    infoDiv.className = 'adm-bulk-info';
    const countSpan = document.createElement('span');
    countSpan.className = 'adm-bulk-count';
    countSpan.textContent = `${selStudents.length} selected`;
    infoDiv.appendChild(countSpan);

    const allPageChecked = latestPageList.length > 0 && pageSelectedCount === latestPageList.length;
    if (allPageChecked && selStudents.length < latestList.length) {
      const matchBtn = document.createElement('button');
      matchBtn.type = 'button';
      matchBtn.id = 'adm-bulk-select-all-matching';
      matchBtn.className = 'adm-bulk-link';
      const matchLbl = document.createElement('span');
      matchLbl.className = 'adm-bulk-link-lbl';
      matchLbl.textContent = `Select all ${latestList.length} matching students`;
      matchBtn.appendChild(matchLbl);
      matchBtn.onclick = () => {
        clearedNote = '';
        latestList.forEach((st) => selectedIds.add(st.id));
        onRender();
      };
      infoDiv.appendChild(matchBtn);
    }

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = 'adm-bulk-clear';
    clearBtn.className = 'adm-bulk-link adm-bulk-clear-btn';
    clearBtn.innerHTML = '<svg class="adm-bulk-x-ic" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg><span class="adm-bulk-link-lbl">Clear</span>';
    clearBtn.onclick = () => {
      selectedIds.clear();
      clearedNote = '';
      onRender();
    };
    infoDiv.appendChild(clearBtn);

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'adm-bulk-actions';

    const csvBtn = document.createElement('button');
    csvBtn.type = 'button';
    csvBtn.id = 'adm-bulk-csv';
    csvBtn.className = 'ui-btn ghost sm';
    csvBtn.innerHTML = '<i data-lucide="download"></i><span>Export CSV</span>';
    csvBtn.onclick = () => exportStudentsSelectionCsv({
      studentsList: selStudents,
      ctx,
      ...getExportOptions()
    });
    actionsDiv.appendChild(csvBtn);

    if (isSuper) {
      const dropBtn = document.createElement('button');
      dropBtn.type = 'button';
      dropBtn.id = 'adm-bulk-drop';
      dropBtn.className = 'ui-btn ghost sm';
      dropBtn.innerHTML = '<i data-lucide="user-x"></i><span>Drop</span>';
      dropBtn.onclick = () => openBulkDropModal({
        students: selStudents,
        ctx,
        ...getDropOptions()
      });
      actionsDiv.appendChild(dropBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.id = 'adm-bulk-delete';
      delBtn.className = 'ui-btn danger sm';
      delBtn.innerHTML = '<i data-lucide="trash-2"></i><span>Delete permanently</span>';
      delBtn.onclick = () => openDeleteStudentsModal({
        students: selStudents,
        ctx,
        ...getDeleteOptions()
      });
      actionsDiv.appendChild(delBtn);
    }

    bulkBar.append(infoDiv, actionsDiv);
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  function setMode(next) {
    selectionMode = Boolean(next);
    clearedNote = '';
    if (!selectionMode) selectedIds.clear();
    syncToggleUi();
    onRender();
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => setMode(!selectionMode));
  }
  syncToggleUi();

  return {
    isMode: () => selectionMode,
    setMode,
    isSelected: (id) => selectedIds.has(id),
    clearSelection: () => {
      selectedIds.clear();
      clearedNote = '';
    },
    deleteId: (id) => selectedIds.delete(id),
    syncFilterSig: (sig) => {
      if (lastFilterSig === null) {
        lastFilterSig = sig;
        return;
      }
      if (sig !== lastFilterSig) {
        lastFilterSig = sig;
        if (selectedIds.size > 0) {
          selectedIds.clear();
          clearedNote = selectionMode ? 'Selection cleared because filters or search changed.' : '';
        } else {
          clearedNote = '';
        }
      }
    },
    setRowSelected: (id, checked) => {
      clearedNote = '';
      if (checked) selectedIds.add(id);
      else selectedIds.delete(id);
      latestPageList.forEach((st) => {
        const cb = tableEl?.querySelector(`.adm-row-check[data-sid="${CSS?.escape ? CSS.escape(st.id) : st.id}"]`);
        if (cb && cb.checked !== selectedIds.has(st.id)) cb.checked = selectedIds.has(st.id);
      });
      refreshBar();
    },
    refresh: refreshBar
  };
}
