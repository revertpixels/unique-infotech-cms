// fr-kpis.js — Shared KPI strip renderer matching Dashboard .rc-stat-strip across Youth & Kids.

/**
 * Mounts KPI cards using one unified Dashboard .rc-scope > .rc-stat-strip design
 * for both Youth ('youth') and Unique Kids ('school'), with per-cell semantic colour classes.
 */
export function mountFrKpiStrip(containerEl, { items }) {
  if (!containerEl || !Array.isArray(items)) return;
  containerEl.textContent = '';
  containerEl.className = 'rc-scope fr-kpi-strip-host';

  const strip = document.createElement('div');
  strip.className = 'rc-stat-strip fr-stat-strip';

  items.forEach((item) => {
    const cell = document.createElement('div');
    cell.className = `rc-stat-cell${item.colorCls ? ` ${item.colorCls}` : ''}`;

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
  if (typeof lucide !== 'undefined') lucide.createIcons({ root: containerEl });
}

/**
 * Toggles danger styling (.is-danger) on Overdue / Unpaid KPI value & chip.
 */
export function setFrKpiDanger(valEl, subEl, isDanger) {
  if (valEl) valEl.classList.toggle('is-danger', Boolean(isDanger));
  if (subEl && subEl.classList.contains('rc-chip')) {
    subEl.classList.toggle('is-danger', Boolean(isDanger));
  }
}
