// entity-labels.js — Single shared display-label helper for Course / Level, Branch, Batch, Collector, and Session.
// UI-only formatting helper: never changes Firestore IDs, values, or filter matching keys.

/**
 * Converts ALL-CAPS strings (with >= 4 letters) to clean Title Case while leaving mixed case intact.
 */
export function formatEntityTitle(text) {
  const s = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return '';
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 4 && s === s.toUpperCase()) {
    return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return s;
}

/**
 * Formats an entity for dropdown options and closed select boxes: "Full name (CODE)",
 * or "Full name" when no code exists (e.g. Unique Kids levels) or code equals name.
 */
export function formatNameWithCode(fullName, code, fallback = '') {
  const cleanName = formatEntityTitle(fullName);
  const cleanCode = String(code ?? '').trim();

  if (!cleanName && !cleanCode) return fallback;
  if (!cleanName) return cleanCode;
  if (!cleanCode) return cleanName;
  if (cleanName.toLowerCase() === cleanCode.toLowerCase()) return cleanName;

  const escCode = cleanCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\(${escCode}\\)$`, 'i').test(cleanName)) {
    return cleanName;
  }
  return `${cleanName} (${cleanCode})`;
}

// =========================================================================
// COURSE / LEVEL
// =========================================================================

export function extractCourseFields(item = {}) {
  const obj = item || {};
  const code = String(obj.courseCode || obj.code || '').trim();
  const rawName = obj.courseLevelName || obj.courseName || obj.levelName || obj.name || obj.level || '';
  const name = formatEntityTitle(rawName);
  return { code, name };
}

/**
 * Dropdown / closed box label: "Diploma in Desktop Publishing (DDTP)" or "Full name" when uncoded.
 */
export function formatCourseOption(courseOrItem, fallback = 'Course') {
  const { code, name } = extractCourseFields(courseOrItem);
  return formatNameWithCode(name, code, fallback);
}

/**
 * Structured display model for table cells, tooltips, and badges:
 * - primaryText: bold CODE when coded (e.g. "DDTP"), or Full name when uncoded (Kids levels)
 * - fullLabel: "Full name (CODE)" or "Full name"
 * - tooltip: fullLabel
 */
export function formatCourseCell(courseOrItem, fallback = '—') {
  const { code, name } = extractCourseFields(courseOrItem);
  const fullLabel = formatNameWithCode(name, code, fallback);
  const hasCode = Boolean(code);
  const primaryText = hasCode ? code : (name || fallback);
  const tooltip = fullLabel !== fallback ? fullLabel : '';
  return {
    code,
    name: name || code || fallback,
    fullLabel,
    primaryText,
    hasCode,
    tooltip
  };
}

/**
 * Renders comma-joined course list for Batches table cells (Youth: bold codes + full tooltip;
 * Kids / uncoded levels: full name(s) with tooltip).
 */
export function formatBatchesCourseSummary(batch, coursesList = [], { maxCodes = 3 } = {}) {
  if (!batch) return { text: '—', tooltip: '', hasCodes: false };
  if (batch.allCourses) return { text: 'All courses', tooltip: 'All active courses', hasCodes: false };
  const ids = Array.isArray(batch.courseIds) && batch.courseIds.length
    ? batch.courseIds
    : (batch.courseId ? [batch.courseId] : []);
  if (!ids.length) return { text: '—', tooltip: '', hasCodes: false };

  const byId = {};
  (coursesList || []).forEach((c) => { if (c && c.id) byId[c.id] = c; });

  const resolved = ids.map((id) => {
    const c = byId[id];
    if (!c) return { primary: id, full: id, hasCode: false };
    const m = formatCourseCell(c, id);
    return { primary: m.primaryText, full: m.fullLabel, hasCode: m.hasCode };
  });

  const shown = resolved.slice(0, maxCodes).map((r) => r.primary);
  const extra = resolved.length > maxCodes ? ` +${resolved.length - maxCodes}` : '';
  return {
    text: shown.join(', ') + extra,
    tooltip: resolved.map((r) => r.full).join('\n'),
    hasCodes: resolved.some((r) => r.hasCode)
  };
}

// =========================================================================
// BRANCH
// =========================================================================

export function extractBranchFields(item = {}) {
  const obj = item || {};
  const code = String(obj.branchCode || obj.code || obj.shortCode || '').trim();
  const rawName = obj.branchName || obj.name || (code.toUpperCase() === 'HO' || obj.id === 'HO' ? 'Head Office' : '');
  const name = formatEntityTitle(rawName);
  return { code, name };
}

/**
 * Branch dropdown / closed box / pill label: "Head Office (HO)" or "Full name".
 */
export function formatBranchOption(branchOrItem, fallback = 'Branch') {
  const { code, name } = extractBranchFields(branchOrItem);
  return formatNameWithCode(name, code, fallback);
}

export function formatBranchCell(branchOrItem, fallback = '—') {
  const { code, name } = extractBranchFields(branchOrItem);
  const fullLabel = formatNameWithCode(name, code, fallback);
  const hasCode = Boolean(code);
  const primaryText = hasCode ? code : (name || fallback);
  return {
    code,
    name: name || code || fallback,
    fullLabel,
    primaryText,
    hasCode,
    tooltip: fullLabel !== fallback ? fullLabel : ''
  };
}

// =========================================================================
// BATCH
// =========================================================================

export function formatBatchOption(batchOrItem, fallback = 'Batch') {
  const obj = batchOrItem || {};
  const code = String(obj.batchCode || obj.code || '').trim();
  const name = formatEntityTitle(obj.batchName || obj.name || '');
  return formatNameWithCode(name, code, fallback);
}

export function formatBatchCell(batchOrItem, fallback = '—') {
  const obj = batchOrItem || {};
  const code = String(obj.batchCode || obj.code || '').trim();
  const name = formatEntityTitle(obj.batchName || obj.name || '');
  const fullLabel = formatNameWithCode(name, code, fallback);
  return {
    code,
    name: name || code || fallback,
    fullLabel,
    tooltip: fullLabel !== fallback ? fullLabel : ''
  };
}

// =========================================================================
// COLLECTOR / STAFF
// =========================================================================

export function formatCollectorLabel({ name = '', email = '', designation = '', fallback = 'User' } = {}) {
  const cleanName = formatEntityTitle(name);
  const cleanDesig = formatEntityTitle(designation);
  const cleanEmail = String(email || '').trim();
  const displayName = cleanName || cleanEmail || fallback;
  const fullLabel = cleanDesig && cleanName
    ? `${cleanName} (${cleanDesig})`
    : displayName;
  const tooltipParts = [fullLabel];
  if (cleanEmail && cleanEmail !== fullLabel && !fullLabel.includes(cleanEmail)) {
    tooltipParts.push(cleanEmail);
  }
  return {
    name: displayName,
    designation: cleanDesig,
    email: cleanEmail,
    fullLabel,
    tableText: displayName,
    tooltip: tooltipParts.join(' · ')
  };
}

// =========================================================================
// SESSION
// =========================================================================

export function formatSessionLabel(sessionOrItem, fallback = 'Session') {
  const obj = sessionOrItem || {};
  const name = String(obj.name || obj.sessionName || obj.id || '').trim();
  return name || fallback;
}
