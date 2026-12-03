// course-rank.js — Single source of truth for Course / Level rank (`levelNumber`) and upgrade-only enforcement.
// Applies uniformly to both Youth Centre courses and Unique Kids levels.

import { isCourseActive } from './session-rules.js?v=1.8.207';

export const LEVEL_NUMBER_HELP_TEXT = 'Higher number = higher course. Upgrades can only go to a higher number.';
export const MISSING_LEVEL_NUMBERS_ERROR = 'Set level numbers in Courses & Packages first.';
export const NO_HIGHER_COURSE_ERROR = 'No higher course available to upgrade to.';

/**
 * Parses a whole positive integer rank (1, 2, 3 ...) from a course doc or raw input value.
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
 * Validates the user-entered Level number field on Create/Edit Course or Level.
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

export function normalizeCourseSection(course, fallback = 'youth') {
  if (!course || typeof course !== 'object') return fallback;
  if (course.ctx === 'school') return 'school';
  if (course.ctx === 'youth') return 'youth';
  return fallback;
}

/**
 * Returns courses/levels in the given section that do not yet have a valid levelNumber.
 */
export function coursesMissingLevelNumber(coursesList = [], { ctx } = {}) {
  return (coursesList || []).filter((c) => {
    if (!c) return false;
    if (ctx && normalizeCourseSection(c, ctx) !== ctx) return false;
    return !hasValidLevelNumber(c);
  });
}

export function formatMissingLevelNumberBanner(count) {
  const n = Math.max(0, Number(count || 0));
  if (n <= 0) return '';
  return `Set a level number for ${n} ${n === 1 ? 'course' : 'courses'} to enable upgrades.`;
}

/**
 * Validates a proposed course/level upgrade at UI or save/transaction time.
 * Both currentCourse and targetCourse must belong to the same section and carry valid levelNumbers,
 * and targetCourse.levelNumber must be strictly greater than currentCourse.levelNumber.
 */
export function validateCourseUpgrade(currentCourse, targetCourse, { section } = {}) {
  if (!currentCourse) {
    return { ok: false, code: 'missing_current', error: MISSING_LEVEL_NUMBERS_ERROR };
  }
  if (!targetCourse) {
    return { ok: false, code: 'missing_target', error: 'Select the destination course.' };
  }
  const curSection = normalizeCourseSection(currentCourse, section || 'youth');
  const tgtSection = normalizeCourseSection(targetCourse, curSection);
  if (curSection !== tgtSection || (section && curSection !== section)) {
    return { ok: false, code: 'cross_section', error: 'Upgrades must stay within the same section.' };
  }
  const curRank = parseLevelNumber(currentCourse);
  const tgtRank = parseLevelNumber(targetCourse);
  if (curRank === null || tgtRank === null) {
    return { ok: false, code: 'missing_level_number', error: MISSING_LEVEL_NUMBERS_ERROR };
  }
  if (tgtRank === curRank) {
    return {
      ok: false,
      code: 'equal_rank',
      error: `Cannot upgrade to a course with the same level number (${tgtRank}). Upgrades can only go to a higher number.`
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
 * Filters candidate courses/levels for the upgrade dropdown:
 * - Same section only
 * - Active courses only (excluding student's current course)
 * - Only courses with levelNumber > currentCourse.levelNumber (lower & equal hidden)
 */
export function getUpgradeTargetCourses({ currentCourse, courses = [], section } = {}) {
  const targetSection = section || normalizeCourseSection(currentCourse, 'youth');
  const curRank = parseLevelNumber(currentCourse);
  if (curRank === null) {
    return {
      allowed: false,
      code: 'missing_level_number',
      reason: MISSING_LEVEL_NUMBERS_ERROR,
      options: []
    };
  }

  const sameSectionActive = (courses || []).filter((c) => {
    if (!c) return false;
    if (normalizeCourseSection(c, targetSection) !== targetSection) return false;
    if (!isCourseActive(c)) return false;
    if (currentCourse?.id && c.id === currentCourse.id) return false;
    return true;
  });

  const unnumberedCount = sameSectionActive.filter((c) => parseLevelNumber(c) === null).length;
  const higher = sameSectionActive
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
