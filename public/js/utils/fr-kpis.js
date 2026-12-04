// fr-kpis.js — Shared KPI strip renderer matching Dashboard KPI cards on Payment History & Pending & Overdue.

/**
 * Mounts KPI cards matching the active section Dashboard:
 * - Youth ('youth'): joined .rc-scope > .rc-stat-strip with mixed-case labels & .rc-chip sub badges
 * - Kids ('school'): individual .lp-stats.cols-5.fr-kids-kpis cards matching Unique Kids Dashboard
 */
export function mountFrKpiStrip(containerEl, { isSchool, items }) {
  if (!containerEl || !Array.isArray(items)) return;
  containerEl.textContent = '';

  if (isSchool) {
    containerEl.className = 'lp-stats cols-5 fr-kids-kpis';
    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = `lp-stat ${item.kidsTone || 'teal'}`;

      const icWrap = document.createElement('div');
      icWrap.className = 'lp-stat-ic';
      const ic = document.createElement('i');
      ic.setAttribute('data-lucide', item.icon || 'activity');
      icWrap.appendChild(ic);

      const txt = document.createElement('div');
      txt.className = 'lp-stat-txt';

      const lbl = document.createElement('span');
      lbl.className = 'lp-stat-label';
      lbl.textContent = item.label || '';

      const val = document.createElement('span');
      val.className = 'lp-stat-value';
      if (item.valId) val.id = item.valId;
      val.textContent = '—';

      const sub = document.createElement('span');
      sub.className = 'lp-stat-sub';
      if (item.subId) sub.id = item.subId;
      sub.textContent = item.defaultSub || '';

      txt.append(lbl, val, sub);
      card.append(icWrap, txt);
      containerEl.appendChild(card);
    });
  } else {
    containerEl.className = 'rc-scope fr-kpi-strip-host';
    const strip = document.createElement('div');
    strip.className = 'rc-stat-strip fr-stat-strip';

    items.forEach((item) => {
      const cell = document.createElement('div');
      cell.className = 'rc-stat-cell';

      const icWrap = document.createElement('span');
      icWrap.className = 'rc-stat-ic';
      const ic = document.createElement('i');
      ic.setAttribute('data-lucide', item.icon || 'activity');
      icWrap.appendChild(ic);

      const lbl = document.createElement('span');
      lbl.className = 'rc-stat-label';
      lbl.textContent = item.label || '';

      const val = document.createElement('div');
      val.className = 'rc-stat-val';
      if (item.valId) val.id = item.valId;
      val.textContent = '—';

      const meta = document.createElement('div');
      meta.className = 'rc-stat-meta';
      const chip = document.createElement('span');
      chip.className = 'rc-chip';
      if (item.subId) chip.id = item.subId;
      chip.textContent = item.defaultSub || '';
      meta.appendChild(chip);

      cell.append(icWrap, lbl, val, meta);
      strip.appendChild(cell);
    });

    containerEl.appendChild(strip);
  }

  if (typeof lucide !== 'undefined') lucide.createIcons({ root: containerEl });
}

/**
 * Toggles Youth Dashboard danger styling (.is-danger) on Overdue KPI value & chip.
 */
export function setFrKpiDanger(valEl, subEl, isDanger) {
  if (valEl) valEl.classList.toggle('is-danger', Boolean(isDanger));
  if (subEl && subEl.classList.contains('rc-chip')) {
    subEl.classList.toggle('is-danger', Boolean(isDanger));
  }
}
