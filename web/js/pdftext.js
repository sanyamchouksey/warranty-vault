// PDF -> text lines, in the browser, with pdf.js (loaded only when first needed).
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let loading;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PDFJS;
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER; resolve(window.pdfjsLib); };
    s.onerror = () => reject(new Error('Could not load the PDF reader. Check your connection and try again.'));
    document.head.appendChild(s);
  });
  return loading;
}

export class LockedPdfError extends Error {
  constructor(wrongPassword) { super(wrongPassword ? 'That password did not open the PDF.' : 'This PDF is password-protected.'); this.wrongPassword = wrongPassword; }
}

/**
 * Returns the PDF's text with one line per visual row, which is what the line-based
 * item reader needs (pdf.js returns fragments; we regroup them by their y position).
 */
export async function pdfToText(bytes, password) {
  const pdfjs = await loadPdfJs();
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data: bytes.slice(0), password, isEvalSupported: false }).promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new LockedPdfError(e.code === 2);
    throw e;
  }
  const pages = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 15); i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const rows = new Map();
    for (const it of content.items) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push({ x: it.transform[4], s: it.str });
    }
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0])
      .map(([, parts]) => parts.sort((a, b) => a.x - b.x).map((p) => p.s.trim()).join(' ').replace(/\s+/g, ' '));
    pages.push(lines.join('\n'));
  }
  return pages.join('\n');
}
