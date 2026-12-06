// Shared lazy pdfmake & image data-URL loader used by Financial Report PDF export (report.service.js).
// Note: Receipt downloads no longer use pdfmake; they use the shared print pipeline in receipt-print.js.

let pdfMakeLoader = null;

export function loadPdfMake() {
  if (typeof window !== 'undefined' && window.pdfMake && window.pdfMake.createPdf) {
    return Promise.resolve(window.pdfMake);
  }
  if (!pdfMakeLoader) {
    pdfMakeLoader = new Promise((resolve, reject) => {
      function loadScript(src, fallbackSrc) {
        return new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = src;
          s.onload = res;
          s.onerror = () => {
            if (fallbackSrc) {
              const fb = document.createElement('script');
              fb.src = fallbackSrc;
              fb.onload = res;
              fb.onerror = rej;
              document.head.appendChild(fb);
            } else {
              rej(new Error('Failed to load ' + src));
            }
          };
          document.head.appendChild(s);
        });
      }

      loadScript(
        'https://cdn.jsdelivr.net/npm/pdfmake@0.2.10/build/pdfmake.min.js',
        '/vendor/pdfmake.min.js'
      )
        .then(() =>
          loadScript(
            'https://cdn.jsdelivr.net/npm/pdfmake@0.2.10/build/vfs_fonts.js',
            '/vendor/vfs_fonts.js'
          )
        )
        .then(() => {
          if (typeof window !== 'undefined' && window.pdfMake) {
            resolve(window.pdfMake);
          } else {
            reject(new Error('pdfMake not found on window'));
          }
        })
        .catch((err) => {
          pdfMakeLoader = null;
          reject(err);
        });
    });
  }
  return pdfMakeLoader;
}

export async function urlToDataUrl(url) {
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (e) {
    console.warn('[pdf] urlToDataUrl failed for', url, e);
    return null;
  }
}
