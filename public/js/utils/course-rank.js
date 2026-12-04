// course-rank.js — Unique Kids Level rank (`levelNumber`), uniqueness checks, and upgrade-only rules.
// Strictly for Unique Kids (`ctx === 'school'`). Youth Centre is session-based and does NOT use levelNumber.

import { isCourseActive } from './session-rules.js?v=1.8.209';

export const LEVEL_NUMBER_HELP_TEXT = 'Each level must have a different number. Higher number = higher level. Upgrades can only go to a higher number.';
export const MISSING_LEVEL_NUMBERS_ERROR = 'Set level numbers in Courses & Packages first.';
export const NO_HIGHER_COURSE_ERROR = 'No higher course available to upgrade to.';

export class DuplicateLevelNumberError extends Error {
  constructor(message, { levelNumber, conflict } = {}) {
    super(message);
    this.name = 'DuplicateLevelNumberError';
    this.code = 'duplicate-level-number';
    this.levelNumber = levelNumber;
    this.conflict = conflict || null;
  }
}

export function kidsLevelRankLockId(levelNumber) {
  return `kids_level_rank_${levelNumber}`;
}

export function isKidsLevelDoc(course) {
  return Boolean(course && course.ctx === 'school');
}

/**
 * Parses a whole positive integer rank (1, 2, 3 ...) from a Kids level doc or raw input value.
 * Returns null if missing, empty, non-integer, zero, or negative.
 */
export function parseLevelNumber(courseOrValue) {
  const raw = (courseOrValue && typeof courseOrValue === 'object')
    ? courseOrValue.levelNumber
    : courseOrValue;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return null;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export function hasValidLevelNumber(courseOrValue) {
  return parseLevelNumber(courseOrValue) !== null;
}

/**
 * Validates the user-entered Level number field on Create/Edit Unique Kids Level.
 * Returns { ok, value, error }.
 */
export function validateLevelNumberInput(raw) {
  const str = String(raw ?? '').trim();
  if (!str) {
    return { ok: false, value: null, error: 'Level number is required (whole number 1 or higher).' };
  }
  if (!/^\d+$/.test(str)) {
    return { ok: false, value: null, error: 'Enter a whole number 1 or higher (1, 2, 3 ...).' };
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 1) {
    return { ok: false, value: null, error: 'Enter a whole number 1 or higher (1, 2, 3 ...).' };
  }
  return { ok: true, value: n, error: '' };
}

/**
 * Finds another Unique Kids level (active OR inactive) already using `levelNumber`.
 * Keeping the same number when editing `excludeId` is allowed.
 */
export function findDuplicateLevelNumber(levelNumber, levels = [], { excludeId = null } = {}) {
  const targetNum = parseLevelNumber(levelNumber);
  if (targetNum === null) return null;
  for (const lvl of (levels || [])) {
    if (!isKidsLevelDoc(lvl)) continue;
    if (excludeId && lvl.id === excludeId) continue;
    if (parseLevelNumber(lvl) === targetNum) return lvl;
  }
  return null;
}

export function formatDuplicateLevelNumberError(levelNumber, conflictLevel) {
  const conflictName = String(
    conflictLevel?.name || conflictLevel?.courseLevelName || conflictLevel?.id || 'another level'
  ).trim();
  return `Level number ${levelNumber} is already used by ${conflictName}. Choose another number.`;
}

/**
 * Validates both positive integer format AND uniqueness across all Unique Kids levels (active & inactive).
 * Returns { ok, value, error, conflict }.
 */
export function validateKidsLevelNumberUnique(raw, levels = [], { excludeId = null } = {}) {
  const fmt = validateLevelNumberInput(raw);
  if (!fmt.ok) return { ...fmt, conflict: null };
  const conflict = findDuplicateLevelNumber(fmt.value, levels, { excludeId });
  if (conflict) {
    return {
      ok: false,
      value: fmt.value,
      error: formatDuplicateLevelNumberError(fmt.value, conflict),
      conflict
    };
  }
  return { ok: true, value: fmt.value, error: '', conflict: null };
}

/**
 * Returns Unique Kids levels (`ctx === 'school'`) that do not yet have a valid levelNumber.
 */
export function coursesMissingLevelNumber(levelsList = []) {
  return (levelsList || []).filter((c) => isKidsLevelDoc(c) && !hasValidLevelNumber(c));
}

export function formatMissingLevelNumberBanner(count) {
  const n = Math.max(0, Number(count || 0));
  if (n <= 0) return '';
  return `Set a level number for ${n} ${n === 1 ? 'course' : 'courses'} to enable upgrades.`;
}

/**
 * Validates a proposed Unique Kids level upgrade at UI or save/transaction time.
 * Both levels must be Unique Kids (`ctx === 'school'`), both must carry valid unique levelNumbers,
 * and targetLevel.levelNumber must be strictly greater than currentLevel.levelNumber.
 */
export function validateCourseUpgrade(currentLevel, targetLevel) {
  if (!currentLevel) {
    return { ok: false, code: 'missing_current', error: MISSING_LEVEL_NUMBERS_ERROR };
  }
  if (!targetLevel) {
    return { ok: false, code: 'missing_target', error: 'Select the destination level.' };
  }
  if (!isKidsLevelDoc(currentLevel) || !isKidsLevelDoc(targetLevel)) {
    return { ok: false, code: 'kids_only', error: 'Level upgrades apply to Unique Kids levels only.' };
  }
  const curRank = parseLevelNumber(currentLevel);
  const tgtRank = parseLevelNumber(targetLevel);
  if (curRank === null || tgtRank === null) {
    return { ok: false, code: 'missing_level_number', error: MISSING_LEVEL_NUMBERS_ERROR };
  }
  if (tgtRank === curRank) {
    return {
      ok: false,
      code: 'equal_rank',
      error: `Cannot upgrade to a level with the same level number (${tgtRank}). Upgrades can only go to a higher number.`
    };
  }
  if (tgtRank < curRank) {
    return {
      ok: false,
      code: 'downgrade',
      error: `Cannot downgrade from level ${curRank} to level ${tgtRank}. Upgrades can only go to a higher number.`
    };
  }
  return { ok: true, code: 'ok', fromRank: curRank, toRank: tgtRank, error: '' };
}

/**
 * Filters candidate Unique Kids levels for the Upgrade dropdown:
 * - Unique Kids (`ctx === 'school'`) active levels only (excluding student's current level)
 * - Only levels with levelNumber > currentLevel.levelNumber (lower & missing hidden)
 */
export function getUpgradeTargetCourses({ currentCourse, courses = [] } = {}) {
  if (!isKidsLevelDoc(currentCourse)) {
    return {
      allowed: false,
      code: 'missing_level_number',
      reason: MISSING_LEVEL_NUMBERS_ERROR,
      options: []
    };
  }
  const curRank = parseLevelNumber(currentCourse);
  if (curRank === null) {
    return {
      allowed: false,
      code: 'missing_level_number',
      reason: MISSING_LEVEL_NUMBERS_ERROR,
      options: []
    };
  }

  const schoolActive = (courses || []).filter((c) => {
    if (!isKidsLevelDoc(c)) return false;
    if (!isCourseActive(c)) return false;
    if (currentCourse.id && c.id === currentCourse.id) return false;
    return true;
  });

  const unnumberedCount = schoolActive.filter((c) => parseLevelNumber(c) === null).length;
  const higher = schoolActive
    .filter((c) => {
      const r = parseLevelNumber(c);
      return r !== null && r > curRank;
    })
    .sort((a, b) => {
      const diff = parseLevelNumber(a) - parseLevelNumber(b);
      if (diff !== 0) return diff;
      return String(a.name || a.code || '').localeCompare(String(b.name || b.code || ''), undefined, { numeric: true });
    });

  if (higher.length === 0) {
    if (unnumberedCount > 0) {
      return {
        allowed: false,
        code: 'missing_level_number',
        reason: MISSING_LEVEL_NUMBERS_ERROR,
        options: []
      };
    }
    return {
      allowed: false,
      code: 'no_higher_course',
      reason: NO_HIGHER_COURSE_ERROR,
      options: []
    };
  }

  return {
    allowed: true,
    code: 'ok',
    reason: '',
    currentRank: curRank,
    options: higher
  };
}

/**
 * Atomically saves a Unique Kids level (`ctx === 'school'`) inside a Firestore transaction,
 * acquiring an exclusive rank-lock doc (`counters/kids_level_rank_<N>`) so concurrent admins
 * cannot save two levels with the same `levelNumber`.
 */
export async function saveKidsLevelTx({ db, fs, editId = null, data }) {
  const { doc, collection, query, where, getDocs, runTransaction, serverTimestamp } = fs;
  if (!data || data.ctx !== 'school') {
    throw new Error('Only Unique Kids levels use level numbers.');
  }
  const lnRes = validateLevelNumberInput(data.levelNumber);
  if (!lnRes.ok) throw new Error(lnRes.error);
  const newNum = lnRes.value;

  const targetRef = editId ? doc(db, 'courses', editId) : doc(collection(db, 'courses'));
  const targetId = targetRef.id;

  // Catch any existing duplicate on levels seeded/imported without rank-lock docs yet.
  const existingSnap = await getDocs(query(collection(db, 'courses'), where('ctx', '==', 'school')));
  const existingLevels = existingSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const preCheck = validateKidsLevelNumberUnique(newNum, existingLevels, { excludeId: editId });
  if (!preCheck.ok) {
    throw new DuplicateLevelNumberError(preCheck.error, { levelNumber: newNum, conflict: preCheck.conflict });
  }

  const newLockRef = doc(db, 'counters', kidsLevelRankLockId(newNum));

  await runTransaction(db, async (tx) => {
    const targetSnap = editId ? await tx.get(targetRef) : null;
    const oldNum = (targetSnap && targetSnap.exists()) ? parseLevelNumber(targetSnap.data()) : null;
    const newLockSnap = await tx.get(newLockRef);

    if (newLockSnap.exists()) {
      const lockData = newLockSnap.data() || {};
      const holderId = lockData.courseId || '';
      if (holderId && holderId !== targetId) {
        const holderSnap = await tx.get(doc(db, 'courses', holderId));
        if (holderSnap.exists()) {
          const holder = { id: holderSnap.id, ...holderSnap.data() };
          if (isKidsLevelDoc(holder) && parseLevelNumber(holder) === newNum) {
            throw new DuplicateLevelNumberError(
              formatDuplicateLevelNumberError(newNum, holder),
              { levelNumber: newNum, conflict: holder }
            );
          }
        }
      }
    }

    let oldLockRef = null;
    let oldLockSnap = null;
    if (oldNum !== null && oldNum !== newNum) {
      oldLockRef = doc(db, 'counters', kidsLevelRankLockId(oldNum));
      oldLockSnap = await tx.get(oldLockRef);
    }

    const payload = Object.assign({}, data, {
      ctx: 'school',
      levelNumber: newNum,
      updatedAt: serverTimestamp(),
      ...(editId ? {} : { createdAt: serverTimestamp() })
    });

    if (editId) tx.update(targetRef, payload);
    else tx.set(targetRef, payload);

    tx.set(newLockRef, {
      type: 'kids_level_rank',
      ctx: 'school',
      levelNumber: newNum,
      courseId: targetId,
      courseName: payload.name || targetId,
      updatedAt: serverTimestamp()
    });

    if (oldLockRef && oldLockSnap && oldLockSnap.exists() && oldLockSnap.data()?.courseId === targetId) {
      tx.delete(oldLockRef);
    }
  });

  return { id: targetId, levelNumber: newNum, wasEdit: Boolean(editId) };
}

/**
 * Deletes a Unique Kids level and releases its rank-lock doc inside a transaction if held by this level.
 */
export async function deleteKidsLevelTx({ db, fs, level }) {
  const { doc, runTransaction } = fs;
  const levelId = level?.id;
  if (!levelId) return;
  const courseRef = doc(db, 'courses', levelId);
  const rankNum = parseLevelNumber(level);
  if (rankNum === null) {
    await runTransaction(db, async (tx) => {
      tx.delete(courseRef);
    });
    return;
  }
  const lockRef = doc(db, 'counters', kidsLevelRankLockId(rankNum));
  await runTransaction(db, async (tx) => {
    const lockSnap = await tx.get(lockRef);
    tx.delete(courseRef);
    if (lockSnap.exists() && lockSnap.data()?.courseId === levelId) {
      tx.delete(lockRef);
    }
  });
}
