// Shared receipt Print (browser dialog) and one-tap Download PDF (print-parity capture) pipeline.
// Used by Youth Admission, Kids Admission, and Payment/Monthly/Upgrade Receipts.

let activeRestore = null;
let html2canvasLoader = null;
let jsPdfLoader = null;
let activeDownloadInFlight = false;

function sanitizeFileSegment(raw, fallback = '') {
  const cleaned = String(raw ?? '')
    .replace(/[\\/:*?"<>|]+/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return cleaned || fallback;
}

/**
 * Formats a clean suggested filename base (without .pdf suffix).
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

function waitIncompleteImages(stageEl, timeoutMs = 4000) {
  if (!stageEl || typeof stageEl.querySelectorAll !== 'function') return null;
  const pending = Array.from(stageEl.querySelectorAll('img')).filter((img) => !img.complete || img.naturalWidth === 0);
  if (!pending.length) return null;
  return Promise.all(
    pending.map((img) => new Promise((resolve) => {
      if (img.complete && img.naturalWidth > 0) { resolve(); return; }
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
 * Triggers the browser's native Print dialog (print on paper or Save as PDF).
 * Never displays a "Choose Save as PDF" hint toast.
 */
export function printReceipt({
  receiptNo = '',
  studentName = '',
  fallback = 'Receipt',
  stageEl = null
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
    window.addEventListener('afterprint', onAfterPrint, { once: true });
    try {
      window.print();
    } finally {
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

// Keep alias export in case any legacy caller imports it cleanly
export { printReceipt as printOrSaveReceiptPdf };

function loadExternalScript(primarySrc, fallbackSrc) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = primarySrc;
    s.onload = resolve;
    s.onerror = () => {
      if (fallbackSrc) {
        const fb = document.createElement('script');
        fb.src = fallbackSrc;
        fb.onload = resolve;
        fb.onerror = () => reject(new Error(`Failed to load ${primarySrc} and ${fallbackSrc}`));
        document.head.appendChild(fb);
      } else {
        reject(new Error(`Failed to load ${primarySrc}`));
      }
    };
    document.head.appendChild(s);
  });
}

async function ensurePdfLibraries() {
  if (typeof window === 'undefined') throw new Error('Window unavailable');
  if (!window.html2canvas) {
    if (!html2canvasLoader) {
      html2canvasLoader = loadExternalScript(
        '/vendor/archive/html2canvas.min.js?v=1.8.225',
        'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'
      ).catch((e) => { html2canvasLoader = null; throw e; });
    }
    await html2canvasLoader;
  }
  if (!window.jspdf || !window.jspdf.jsPDF) {
    if (!jsPdfLoader) {
      jsPdfLoader = loadExternalScript(
        '/vendor/jspdf.umd.min.js?v=1.8.225',
        'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'
      ).catch((e) => { jsPdfLoader = null; throw e; });
    }
    await jsPdfLoader;
  }
  if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) {
    throw new Error('PDF libraries failed to initialize');
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function resolveStorageBlob(srcUrl, storage) {
  if (!storage || !srcUrl) return null;
  try {
    const { ref: storageRef, getBlob } = await import('https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js');
    // Extract object path from Firebase Storage download URL (v0/b/<bucket>/o/<encodedPath>)
    const m = String(srcUrl).match(/\/o\/([^?]+)/);
    if (!m) return null;
    const objectPath = decodeURIComponent(m[1]);
    return await getBlob(storageRef(storage, objectPath));
  } catch (_) {
    return null;
  }
}

async function resolveSrcToDataUrl(src, storage) {
  if (!src) return '';
  if (src.startsWith('data:')) return src;

  try {
    const res = await fetch(src, { mode: 'cors' });
    if (res.ok) {
      const blob = await res.blob();
      return await blobToDataUrl(blob);
    }
  } catch (_) { /* fall through to Storage SDK / canvas fallback */ }

  try {
    const resSame = await fetch(src);
    if (resSame.ok) {
      const blob = await resSame.blob();
      return await blobToDataUrl(blob);
    }
  } catch (_) { /* non-fatal */ }

  const stBlob = await resolveStorageBlob(src, storage);
  if (stBlob) {
    return await blobToDataUrl(stBlob);
  }

  return src;
}

function loadDecodedImage(src) {
  return new Promise((resolve) => {
    const im = new Image();
    if (/^https?:\/\//i.test(src)) {
      im.crossOrigin = 'anonymous';
    }
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok ? im : null);
    };
    const timer = setTimeout(() => finish(false), 5000);
    im.onload = () => { clearTimeout(timer); finish(true); };
    im.onerror = () => { clearTimeout(timer); finish(false); };
    im.src = src;
  });
}

/**
 * Inlines external/Storage/relative images inside a cloned receipt page as data URLs and bakes
 * CSS `object-fit: cover|contain` at 3x pixel density onto <canvas> so html2canvas renders
 * student photos, signatures, and logos cleanly with zero aspect distortion or CORS canvas taint.
 */
async function prepareCloneImages(clonePage, storage, renderScale = 3) {
  const imgs = Array.from(clonePage.querySelectorAll('img'));
  await Promise.all(imgs.map(async (img) => {
    const rawSrc = img.getAttribute('src') || img.currentSrc || '';
    if (!rawSrc) return;
    let safeSrc = await resolveSrcToDataUrl(rawSrc, storage);
    if (!safeSrc) return;

    const loaded = await loadDecodedImage(safeSrc);
    if (!loaded || !loaded.naturalWidth || !loaded.naturalHeight) {
      img.src = safeSrc;
      return;
    }

    const cs = getComputedStyle(img);
    const fit = cs.objectFit;
    const rect = img.getBoundingClientRect();
    const dw = Math.round(rect.width);
    const dh = Math.round(rect.height);

    if (dw > 0 && dh > 0 && (fit === 'cover' || fit === 'contain')) {
      try {
        const cw = Math.max(2, dw * renderScale);
        const ch = Math.max(2, dh * renderScale);
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const iw = loaded.naturalWidth;
        const ih = loaded.naturalHeight;
        const ir = iw / ih;
        const cr = cw / ch;

        if (fit === 'cover') {
          let sx = 0, sy = 0, sw = iw, sh = ih;
          if (ir > cr) {
            sw = ih * cr;
            sx = (iw - sw) / 2;
          } else {
            sh = iw / cr;
            sy = (ih - sh) / 2;
          }
          ctx.drawImage(loaded, sx, sy, sw, sh, 0, 0, cw, ch);
        } else {
          // contain
          let dx = 0, dy = 0, bw = cw, bh = ch;
          if (ir > cr) {
            bh = cw / ir;
            dy = (ch - bh) / 2;
          } else {
            bw = ch * ir;
            dx = (cw - bw) / 2;
          }
          ctx.drawImage(loaded, 0, 0, iw, ih, dx, dy, bw, bh);
        }
        safeSrc = canvas.toDataURL('image/png');
        img.style.objectFit = 'fill';
      } catch (_) {
        // Fallback to raw data URL if canvas draw fails
      }
    }

    img.src = safeSrc;
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => { });
    }
  }));
}

/**
 * Replaces inline <svg> icons in the cloned page with data-URI <img> elements using resolved
 * computed stroke/fill/color/size so html2canvas renders vector icons identically to Chrome Print.
 */
async function bakeCloneSvgsToImages(clonePage) {
  const svgs = Array.from(clonePage.querySelectorAll('svg'));
  await Promise.all(svgs.map(async (svg) => {
    const cs = getComputedStyle(svg);
    const rect = svg.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || parseFloat(cs.width) || 16));
    const h = Math.max(1, Math.round(rect.height || parseFloat(cs.height) || 16));

    const svgClone = svg.cloneNode(true);
    svgClone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svgClone.setAttribute('width', String(w));
    svgClone.setAttribute('height', String(h));

    const color = cs.color || '#333b84';
    const stroke = cs.stroke && cs.stroke !== 'none' ? cs.stroke : color;
    const fill = cs.fill || 'none';
    const strokeWidth = cs.strokeWidth || '2';
    const strokeLinecap = cs.strokeLinecap || 'round';
    const strokeLinejoin = cs.strokeLinejoin || 'round';

    svgClone.setAttribute('fill', fill);
    svgClone.setAttribute('stroke', stroke === 'currentColor' ? color : stroke);
    svgClone.setAttribute('stroke-width', strokeWidth);
    svgClone.setAttribute('stroke-linecap', strokeLinecap);
    svgClone.setAttribute('stroke-linejoin', strokeLinejoin);

    const xml = new XMLSerializer().serializeToString(svgClone);
    const dataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);

    const img = document.createElement('img');
    img.src = dataUri;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    const cls = svg.getAttribute('class');
    if (cls) img.className = cls;
    img.style.width = `${w}px`;
    img.style.height = `${h}px`;
    img.style.display = cs.display === 'none' ? 'none' : 'inline-block';
    img.style.flex = 'none';
    img.style.verticalAlign = cs.verticalAlign || 'middle';
    if (cs.margin) img.style.margin = cs.margin;

    await loadDecodedImage(dataUri);
    svg.replaceWith(img);
  }));
}

/**
 * Directly generates a high-resolution A4 PDF from the exact print layout and styles of the receipt,
 * saving Receipt_<ReceiptNo>_<StudentName>.pdf straight to Downloads with zero print dialog.
 */
export async function downloadReceiptPdf({
  receiptNo = '',
  studentName = '',
  fallback = 'Receipt',
  rootEl = null,
  pageSelector = '.ar-page',
  buttonEl = null,
  showToastFn = null,
  isStillActiveFn = null,
  storage = null
} = {}) {
  if (activeDownloadInFlight) return;
  if (!rootEl) return;

  activeDownloadInFlight = true;
  const origHtml = buttonEl ? buttonEl.innerHTML : '';
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.innerHTML = '<span class="ui-btn-spin" aria-hidden="true"></span> Downloading...';
  }

  let captureHost = null;
  try {
    await ensurePdfLibraries();
    try {
      if (document.fonts) {
        await Promise.allSettled([
          document.fonts.ready,
          document.fonts.load('600 13px "Libre Franklin"'),
          document.fonts.load('700 18px "Libre Franklin"'),
          document.fonts.load('800 28px "Libre Franklin"'),
          document.fonts.load('400 12.5px "IBM Plex Sans"'),
          document.fonts.load('500 12.5px "IBM Plex Sans"'),
          document.fonts.load('600 12.5px "IBM Plex Sans"')
        ]);
      }
    } catch (_) { /* non-fatal */ }

    const imgWait = waitIncompleteImages(rootEl);
    if (imgWait) await imgWait;

    if (typeof isStillActiveFn === 'function' && !isStillActiveFn()) return;

    let sourcePages = [];
    if (typeof rootEl.matches === 'function' && rootEl.matches(pageSelector)) {
      sourcePages = [rootEl];
    } else {
      sourcePages = Array.from(rootEl.querySelectorAll(pageSelector));
    }
    if (!sourcePages.length) {
      throw new Error('No receipt pages found to export');
    }

    // Attach capture sandbox inside the same receipt wrapper so all CSS vars/selectors apply identically
    const scopeHost = rootEl.closest('.ar-receipt-page, .uk-receipt-page, .mpr-wrap') || document.body;
    captureHost = document.createElement('div');
    captureHost.className = 'rcpt-print-clone-host';
    captureHost.setAttribute('data-rcpt-capture-host', '1');
    scopeHost.appendChild(captureHost);

    // Ensure html2canvas FontMetrics (which appends its 1x1 GIF into live document.body) is not hit by reset.css `img { display: block }`
    let docStyleFix = document.getElementById('rcpt-h2c-baseline-fix');
    if (!docStyleFix) {
      docStyleFix = document.createElement('style');
      docStyleFix.id = 'rcpt-h2c-baseline-fix';
      docStyleFix.textContent = 'img[src^="data:image/gif;base64,R0lGODlhAQABAI"] { display: inline !important; max-width: none !important; }';
      document.head.appendChild(docStyleFix);
    }

    const RENDER_SCALE = 3;
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true
    });

    for (let i = 0; i < sourcePages.length; i++) {
      if (typeof isStillActiveFn === 'function' && !isStillActiveFn()) return;

      const srcPage = sourcePages[i];
      const clonePage = srcPage.cloneNode(true);
      clonePage.removeAttribute('id');
      clonePage.classList.add('rcpt-print-clone-page');
      // Enforce exact A4 print dimensions without screen border/shadow/scale transform
      clonePage.style.transform = 'none';
      clonePage.style.transformOrigin = 'top left';
      clonePage.style.margin = '0';
      clonePage.style.border = '0';
      clonePage.style.boxShadow = 'none';
      clonePage.style.width = '794px';
      if (srcPage.classList.contains('mpr-page')) {
        clonePage.style.minHeight = '1122px';
        clonePage.style.height = 'auto';
      } else {
        clonePage.style.height = '1122px';
      }

      captureHost.innerHTML = '';
      captureHost.appendChild(clonePage);

      await prepareCloneImages(clonePage, storage, RENDER_SCALE);
      await bakeCloneSvgsToImages(clonePage);

      const capW = Math.round(clonePage.offsetWidth || 794);
      const capH = Math.max(1122, Math.round(clonePage.scrollHeight || clonePage.offsetHeight || 1122));
      clonePage.style.height = `${capH}px`;

      const canvas = await window.html2canvas(clonePage, {
        scale: RENDER_SCALE,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#ffffff',
        width: capW,
        height: capH,
        windowWidth: capW,
        windowHeight: capH,
        scrollX: 0,
        scrollY: 0,
        logging: false,
        onclone: (clonedDoc) => {
          const fix = clonedDoc.createElement('style');
          fix.textContent = 'img[src^="data:image/gif;base64,R0lGODlh"] { display: inline !important; max-width: none !important; }';
          clonedDoc.head.appendChild(fix);
          const ch = clonedDoc.querySelector('[data-rcpt-capture-host="1"]');
          if (ch) {
            ch.style.left = '0';
            ch.style.top = '0';
          }
          if (clonedDoc.documentElement) clonedDoc.documentElement.scrollTop = 0;
          if (clonedDoc.body) clonedDoc.body.scrollTop = 0;
        }
      });

      const imgData = canvas.toDataURL('image/png');
      if (i > 0) {
        pdf.addPage('a4', 'portrait');
      }
      // Match A4 portrait 210x297mm print sheet cleanly (scaling height proportionally only if page expanded slightly past 1122px)
      const targetMmH = capH > 1126 ? (210 * capH) / capW : 297;
      pdf.addImage(imgData, 'PNG', 0, 0, 210, Math.min(297, targetMmH), undefined, 'MEDIUM');
    }

    if (typeof isStillActiveFn === 'function' && !isStillActiveFn()) return;

    const fileBase = buildReceiptPdfTitle({ receiptNo, studentName, fallback });
    const filename = `${fileBase}.pdf`;
    pdf.save(filename);

    if (typeof showToastFn === 'function') {
      showToastFn({ type: 'success', message: `Downloaded ${filename}` });
    }
  } catch (err) {
    if (typeof isStillActiveFn === 'function' && !isStillActiveFn()) return;
    console.error('[receipt-pdf] Download PDF failed', err);
    if (typeof showToastFn === 'function') {
      showToastFn({ type: 'error', message: 'Could not download receipt PDF. Please try again.' });
    }
  } finally {
    const fixEl = document.getElementById('rcpt-h2c-baseline-fix');
    if (fixEl && fixEl.parentNode) fixEl.parentNode.removeChild(fixEl);
    if (captureHost && captureHost.parentNode) {
      captureHost.parentNode.removeChild(captureHost);
    }
    activeDownloadInFlight = false;
    if (buttonEl && buttonEl.isConnected) {
      buttonEl.disabled = false;
      buttonEl.innerHTML = origHtml;
      if (typeof lucide !== 'undefined') lucide.createIcons();
    }
  }
}
