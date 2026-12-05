// kids-billing-rules.js — Fixed billing rules for Unique Kids (single source of truth).
// Not configurable via Organisation settings; any legacy kidsLateFinePerDay / kidsDueDay
// fields saved on settings/org_config are ignored in code.
// Monthly fee amounts remain per-level in Courses & Packages.

export const KIDS_BILLING_RULES = Object.freeze({
  billingCycle: 'monthly',
  billsPerMonth: 1,
  billOpenDay: 1,
  billOpenOrdinal: '1st',
  dueDay: 10,
  dueDayPadded: '10',
  dueDayOrdinal: '10th',
  lateFinePerDay: 1
});

/** Returns fixed Kids late-fine rule text, e.g. "Late fine ₹1/day after the 10th". */
export function formatKidsLateFineRuleText() {
  const rate = KIDS_BILLING_RULES.lateFinePerDay;
  const rateStr = Number.isInteger(rate) ? String(rate) : rate.toFixed(2);
  return `Late fine ₹${rateStr}/day after the ${KIDS_BILLING_RULES.dueDayOrdinal}`;
}

/** Returns fixed Kids billing schedule badge text, e.g. "Monthly (1st open · due 10th)". */
export function formatKidsBillingScheduleBadge() {
  return `Monthly (${KIDS_BILLING_RULES.billOpenOrdinal} open · due ${KIDS_BILLING_RULES.dueDayOrdinal})`;
}

/** Returns fixed Kids monthly payment window text, e.g. "1st–10th". */
export function formatKidsPaymentWindow() {
  return `${KIDS_BILLING_RULES.billOpenOrdinal}–${KIDS_BILLING_RULES.dueDayOrdinal}`;
}

/** Returns YYYY-MM-DD due date string for a billing month using KIDS_BILLING_RULES.dueDay. */
export function fixedKidsDueDateForMonth(monthISO) {
  if (!monthISO) return '';
  return `${String(monthISO).slice(0, 7)}-${KIDS_BILLING_RULES.dueDayPadded}`;
}
