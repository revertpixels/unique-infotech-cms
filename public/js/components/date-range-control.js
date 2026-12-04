// date-range-control.js — Compact Date Range filter field with preset dropdown + anchored Custom From/To popover.
// Keeps filtering logic 100% identical to caller while keeping multi-filter rows on ONE clean horizontal line.

import { createSelect } from './ui-select.js?v=1.8.209';

function fmtShortDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d).padStart(2, '0')} ${months[m - 1] || ''}`;
}

function fmtLongDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d).padStart(2, '0')} ${months[m - 1] || ''} ${y}`;
}

export function createDateRangeFilter(host, {
  idPrefix = 'lp',
  label = 'Date range',
  ariaLabel = 'Filter by date range',
  options = [],
  value = 'all',
  dateFrom = '',
  dateTo = '',
  onPresetChange = () => {},
  onCustomChange = () => {}
} = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'lp-filter lp-filter-date';

  const lbl = document.createElement('span');
  lbl.className = 'lp-filter-label';
  lbl.textContent = label;

  const selHost = document.createElement('div');
  selHost.className = 'lp-filter-select';
  selHost.id = `${idPrefix}-date-preset-host`;

  // Anchored Custom From/To popover (preserves `<prefix>-custom-date-row`, `<prefix>-date-from`, `<prefix>-date-to`)
  const popover = document.createElement('div');
  popover.id = `${idPrefix}-custom-date-row`;
  popover.className = 'lp-date-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Custom date range');

  const popGrid = document.createElement('div');
  popGrid.className = 'lp-date-popover-grid';

  const fromCol = document.createElement('div');
  fromCol.className = 'lp-filter';
  const fromLbl = document.createElement('label');
  fromLbl.className = 'lp-filter-label';
  fromLbl.htmlFor = `${idPrefix}-date-from`;
  fromLbl.textContent = 'From';
  const fromInp = document.createElement('input');
  fromInp.id = `${idPrefix}-date-from`;
  fromInp.type = 'date';
  fromInp.className = 'ui-input lp-date-input';
  fromInp.value = dateFrom || '';
  fromCol.append(fromLbl, fromInp);

  const toCol = document.createElement('div');
  toCol.className = 'lp-filter';
  const toLbl = document.createElement('label');
  toLbl.className = 'lp-filter-label';
  toLbl.htmlFor = `${idPrefix}-date-to`;
  toLbl.textContent = 'To';
  const toInp = document.createElement('input');
  toInp.id = `${idPrefix}-date-to`;
  toInp.type = 'date';
  toInp.className = 'ui-input lp-date-input';
  toInp.value = dateTo || '';
  toCol.append(toLbl, toInp);

  popGrid.append(fromCol, toCol);

  const errEl = document.createElement('span');
  errEl.className = 'lp-date-err';
  errEl.hidden = true;

  const foot = document.createElement('div');
  foot.className = 'lp-date-popover-foot';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'ui-btn primary sm';
  doneBtn.textContent = 'Done';
  foot.appendChild(doneBtn);

  popover.append(popGrid, errEl, foot);
  wrap.append(lbl, selHost, popover);
  if (host) {
    host.textContent = '';
    host.appendChild(wrap);
  }

  let curPreset = value || 'all';
  let curFrom = dateFrom || '';
  let curTo = dateTo || '';

  function positionPopover() {
    const rect = wrap.getBoundingClientRect();
    const spaceRight = window.innerWidth - rect.left;
    popover.classList.toggle('align-right', spaceRight < 320);
  }

  function openPopover() {
    positionPopover();
    popover.hidden = false;
    wrap.classList.add('is-popover-open');
  }

  function closePopover() {
    popover.hidden = true;
    wrap.classList.remove('is-popover-open');
  }

  function syncSummaryLabel() {
    if (curPreset === 'custom' && (curFrom || curTo)) {
      const fShort = curFrom ? fmtShortDate(curFrom) : 'Start';
      const tShort = curTo ? fmtShortDate(curTo) : 'Today';
      const fLong = curFrom ? fmtLongDate(curFrom) : 'Start';
      const tLong = curTo ? fmtLongDate(curTo) : 'Today';
      sel.setCustomDisplay(`${fShort} – ${tShort}`, `Custom range: ${fLong} to ${tLong}`);
    } else {
      sel.setCustomDisplay('', '');
    }
  }

  const sel = createSelect(selHost, {
    options,
    value: curPreset,
    ariaLabel,
    onSelect: (val, { changed }) => {
      if (val === 'custom') {
        openPopover();
      } else {
        closePopover();
      }
      if (!changed && val === 'custom') {
        syncSummaryLabel();
      }
    },
    onChange: (val) => {
      curPreset = val || 'all';
      if (curPreset === 'custom') {
        openPopover();
      } else {
        closePopover();
      }
      syncSummaryLabel();
      onPresetChange(curPreset);
    }
  });

  function emitCustom() {
    curFrom = fromInp.value || '';
    curTo = toInp.value || '';
    if (curFrom && curTo && curTo < curFrom) {
      errEl.textContent = 'To date must be on or after From date.';
      errEl.hidden = false;
    } else {
      errEl.textContent = '';
      errEl.hidden = true;
    }
    syncSummaryLabel();
    onCustomChange({ dateFrom: curFrom, dateTo: curTo });
  }

  fromInp.addEventListener('change', emitCustom);
  toInp.addEventListener('change', emitCustom);
  doneBtn.addEventListener('click', () => closePopover());

  const onOutside = (e) => {
    if (!wrap.contains(e.target)) closePopover();
  };
  const onEsc = (e) => {
    if (e.key === 'Escape' && !popover.hidden) closePopover();
  };
  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('keydown', onEsc);

  syncSummaryLabel();

  return {
    el: wrap,
    fromInput: fromInp,
    toInput: toInp,
    popover,
    setOptions(opts) {
      sel.setOptions(opts);
      syncSummaryLabel();
    },
    setValue(presetVal, fromVal, toVal) {
      curPreset = presetVal || 'all';
      if (fromVal !== undefined) {
        curFrom = fromVal || '';
        fromInp.value = curFrom;
      }
      if (toVal !== undefined) {
        curTo = toVal || '';
        toInp.value = curTo;
      }
      sel.setValue(curPreset);
      if (curPreset !== 'custom') closePopover();
      errEl.textContent = '';
      errEl.hidden = true;
      syncSummaryLabel();
    },
    setError(msg) {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    },
    openPopover,
    closePopover,
    destroy() {
      document.removeEventListener('mousedown', onOutside, true);
      document.removeEventListener('keydown', onEsc);
    }
  };
}
