// Shared print / Save-as-PDF pipeline for all live receipt pages (Youth & Kids).
// Both "Print" and "Download PDF" use identical HTML, print CSS, and window.print().

let activeRestore = null;

function sanitizeFileSegment(raw, fallback = '') {
  const cleaned = String(raw ?? '')
    .replace(/[\\/:*?"<>|]+/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return cleaned || fallback;
}

/**
 * Formats a clean suggested filename base (without .pdf suffix, since Chrome/Edge/Android
 * append .pdf automatically when saving via "Save as PDF").
 */
export function buildReceiptPdfTitle({ receiptNo = '', studentName = '', fallback = 'Receipt' } = {}) {
  const safeNo = sanitizeFileSegment(receiptNo, sanitizeFileSegment(fallback, 'Receipt'));
  const safeName = sanitizeFileSegment(studentName, '');
  return safeName ? `Receipt_${safeNo}_${safeName}` : `Receipt_${safeNo}`;
}

/**
 * Restores any pending temporary print document.title immediately (e.g. on route unmount).
 */
export function cancelPendingReceiptPrintTitleRestore() {
  if (typeof activeRestore === 'function') {
    const fn = activeRestore;
    activeRestore = null;
    fn();
  }
}

function waitIncompleteImages(stageEl, timeoutMs = 2000) {
  if (!stageEl || typeof stageEl.querySelectorAll !== 'function') return null;
  const pending = Array.from(stageEl.querySelectorAll('img')).filter((img) => !img.complete);
  if (!pending.length) return null;
  return Promise.all(
    pending.map((img) => new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(finish, timeoutMs);
      img.addEventListener('load', finish, { once: true });
      img.addEventListener('error', finish, { once: true });
    }))
  );
}

/**
 * Triggers the browser's native Print / Save-as-PDF dialog using the live receipt DOM and
 * print CSS. Temporarily sets document.title to the formatted receipt filename and restores
 * it after printing finishes. Optionally displays a non-printing Save-as-PDF hint toast.
 */
export function printOrSaveReceiptPdf({
  receiptNo = '',
  studentName = '',
  fallback = 'Receipt',
  stageEl = null,
  asDownload = false,
  showToastFn = null
} = {}) {
  cancelPendingReceiptPrintTitleRestore();

  const originalTitle = document.title;
  const targetTitle = buildReceiptPdfTitle({ receiptNo, studentName, fallback });
  let restored = false;
  let timerId = 0;

  const restore = () => {
    if (restored) return;
    restored = true;
    clearTimeout(timerId);
    window.removeEventListener('afterprint', onAfterPrint);
    if (document.title === targetTitle) {
      document.title = originalTitle;
    }
    if (activeRestore === restore) {
      activeRestore = null;
    }
  };

  function onAfterPrint() {
    restore();
  }

  activeRestore = restore;

  const invokePrint = () => {
    document.title = targetTitle;
    if (asDownload && typeof showToastFn === 'function') {
      showToastFn({ type: 'info', message: "Choose 'Save as PDF' as the destination." });
    }
    window.addEventListener('afterprint', onAfterPrint, { once: true });
    try {
      window.print();
    } finally {
      // Fallback for mobile/Android browsers where window.print() returns before the spooler reads title
      timerId = window.setTimeout(restore, 1800);
    }
  };

  const imgPromise = waitIncompleteImages(stageEl);
  if (imgPromise) {
    return imgPromise.then(invokePrint);
  }
  invokePrint();
  return undefined;
}
