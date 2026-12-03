import { pdfjs } from 'react-pdf';

if (!pdfjs.GlobalWorkerOptions.workerSrc) {
  pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
}

export interface LoadedPdfMaterial {
  kind: 'pdf';
  fileName: string;
  fileSize: number;
  numPages: number;
  pdfDoc: any;
  currentPage: number;
  resumedFromSavedPage: boolean;
  currentPageText: string;
  extractedText: string;
  currentPageDataUrl: string;
  currentPageBase64: string;
}

export interface LoadedImageMaterial {
  kind: 'image';
  fileName: string;
  fileSize: number;
  numPages: 1;
  currentPage: 1;
  resumedFromSavedPage: false;
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg';
}

export type UploadedStudyMaterial = LoadedPdfMaterial | LoadedImageMaterial;

const PDF_BOOKMARK_STORAGE_KEY = 'polyglot_pdf_page_bookmarks_v1';

interface PdfBookmarkEntry {
  page: number;
  updatedAt: number;
}

function makePdfBookmarkKey(fileName: string, fileSize: number): string {
  return `${fileName.trim().toLowerCase()}::${fileSize}`;
}

export function getSavedPdfPage(fileName: string, fileSize: number, numPages: number): number | null {
  if (typeof window === 'undefined' || !fileName || numPages <= 1) return null;
  try {
    const raw = localStorage.getItem(PDF_BOOKMARK_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, PdfBookmarkEntry>;
    const key = makePdfBookmarkKey(fileName, fileSize);
    const entry = map?.[key];
    if (!entry || typeof entry.page !== 'number') return null;
    const clamped = Math.max(1, Math.min(Math.floor(entry.page), numPages));
    return clamped > 1 ? clamped : null;
  } catch {
    return null;
  }
}

export function savePdfPageBookmark(fileName: string, fileSize: number, pageNum: number): void {
  if (typeof window === 'undefined' || !fileName) return;
  try {
    const raw = localStorage.getItem(PDF_BOOKMARK_STORAGE_KEY);
    const map: Record<string, PdfBookmarkEntry> = raw ? JSON.parse(raw) : {};
    const key = makePdfBookmarkKey(fileName, fileSize);
    map[key] = { page: Math.max(1, Math.floor(pageNum)), updatedAt: Date.now() };
    // Keep bounded to the 50 most recent files
    const entries = Object.entries(map).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(0, 50));
    localStorage.setItem(PDF_BOOKMARK_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
}

export async function renderPdfPageToJpeg(
  pdfDoc: any,
  pageNum: number,
  maxWidth = 1150
): Promise<{ base64: string; dataUrl: string; mimeType: 'image/jpeg' }> {
  const safePage = Math.max(1, Math.min(pageNum, pdfDoc.numPages || 1));
  const page = await pdfDoc.getPage(safePage);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(2.0, Math.max(1.0, maxWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('ไม่สามารถสร้าง Canvas เพื่อแสดงหน้า PDF ได้');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  return { base64, dataUrl, mimeType: 'image/jpeg' };
}

export async function extractPdfPageText(pdfDoc: any, pageNum: number): Promise<string> {
  const safePage = Math.max(1, Math.min(pageNum, pdfDoc.numPages || 1));
  try {
    const page = await pdfDoc.getPage(safePage);
    const content = await page.getTextContent();
    return (content.items || [])
      .map((it: any) => (typeof it?.str === 'string' ? it.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 14_000);
  } catch {
    return '';
  }
}

export async function extractAndRenderPdfPage(
  pdfDoc: any,
  pageNum: number,
  maxWidth = 1150
): Promise<{
  page: number;
  text: string;
  base64: string;
  dataUrl: string;
  mimeType: 'image/jpeg';
}> {
  const safePage = Math.max(1, Math.min(pageNum, pdfDoc.numPages || 1));
  const [text, rendered] = await Promise.all([
    extractPdfPageText(pdfDoc, safePage),
    renderPdfPageToJpeg(pdfDoc, safePage, maxWidth),
  ]);
  return {
    page: safePage,
    text,
    base64: rendered.base64,
    dataUrl: rendered.dataUrl,
    mimeType: rendered.mimeType,
  };
}

/**
 * Unlimited-page on-demand PDF loader:
 * Reads ONLY the current page (or auto-resumed bookmarked page) immediately
 * so even 300+ page textbooks load in < 1 second without memory spikes.
 */
export async function loadPdfStudyMaterial(
  file: File,
  options?: { autoResumeBookmark?: boolean; startPage?: number }
): Promise<LoadedPdfMaterial> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;
  const numPages = Math.max(1, pdfDoc.numPages || 1);
  const fileName = file.name || 'document.pdf';
  const fileSize = file.size || arrayBuffer.byteLength || 0;

  let targetPage = 1;
  let resumedFromSavedPage = false;

  if (options?.startPage && options.startPage >= 1) {
    targetPage = Math.min(Math.floor(options.startPage), numPages);
  } else if (options?.autoResumeBookmark !== false) {
    const saved = getSavedPdfPage(fileName, fileSize, numPages);
    if (saved && saved > 1) {
      targetPage = saved;
      resumedFromSavedPage = true;
    }
  }

  const pageData = await extractAndRenderPdfPage(pdfDoc, targetPage);
  savePdfPageBookmark(fileName, fileSize, targetPage);

  return {
    kind: 'pdf',
    fileName,
    fileSize,
    numPages,
    pdfDoc,
    currentPage: targetPage,
    resumedFromSavedPage,
    currentPageText: pageData.text,
    extractedText: pageData.text ? `--- Page ${targetPage} of ${numPages} ---\n${pageData.text}` : '',
    currentPageDataUrl: pageData.dataUrl,
    currentPageBase64: pageData.base64,
  };
}

export async function loadImageStudyMaterial(
  file: File,
  maxWidth = 1280
): Promise<LoadedImageMaterial> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้'));
    reader.readAsDataURL(file);
  });

  const compressed = await new Promise<{ dataUrl: string; base64: string }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const ratio = img.width > maxWidth ? maxWidth / img.width : 1;
      const w = Math.max(1, Math.round(img.width * ratio));
      const h = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('ไม่สามารถประมวลผลรูปภาพได้'));
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const outUrl = canvas.toDataURL('image/jpeg', 0.85);
      resolve({
        dataUrl: outUrl,
        base64: outUrl.includes(',') ? outUrl.split(',')[1] : outUrl,
      });
    };
    img.onerror = () => reject(new Error('ไฟล์รูปภาพเสียหายหรือไม่รองรับ'));
    img.src = dataUrl;
  });

  return {
    kind: 'image',
    fileName: file.name || 'image.jpg',
    fileSize: file.size || 0,
    numPages: 1,
    currentPage: 1,
    resumedFromSavedPage: false,
    dataUrl: compressed.dataUrl,
    base64: compressed.base64,
    mimeType: 'image/jpeg',
  };
}
