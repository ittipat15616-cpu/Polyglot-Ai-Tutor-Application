import { getFirebaseAuthHeaders } from '../services/authHeaders';
import { formatExtractedSnipText } from './snipTextFormatter';

export interface SnipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SnipPoint {
  x: number;
  y: number;
}

export type SnipShapeMode = 'rect' | 'lasso';

export type SnipCaptureMode = 'dom_text' | 'image_ocr' | 'youtube_blocked' | 'empty';

export interface SnipCaptureResult {
  mode: SnipCaptureMode;
  shapeMode: SnipShapeMode;
  extractedText: string;
  imageBase64?: string;
  imagePreviewUrl?: string;
  capturedSourceLabel: string;
  hitsYouTubeIframe: boolean;
  hasTaintedMedia: boolean;
}

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'HEAD',
  'META',
  'LINK',
  'OPTION',
]);

// Cache untainted proxied images in memory so repeat snips on the same document page are instant
const untaintedImageCache = new Map<string, HTMLImageElement>();
const untaintedImagePromises = new Map<string, Promise<HTMLImageElement | null>>();

function rectsIntersect(a: DOMRect | SnipRect, b: SnipRect, pad = 0): boolean {
  const aRight = a.left + a.width;
  const aBottom = a.top + a.height;
  const bRight = b.left + b.width + pad;
  const bBottom = b.top + b.height + pad;
  const bLeft = b.left - pad;
  const bTop = b.top - pad;
  return aRight > bLeft && a.left < bRight && aBottom > bTop && a.top < bBottom;
}

function isPointInPolygon(px: number, py: number, polygon: SnipPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Checks whether a character's bounding box falls inside the user's rectangle or lasso polygon.
 * Uses generous sample points so tight drags or hand-drawn circles around a word capture cleanly.
 */
function isCharRectInSelection(
  cr: DOMRect,
  rect: SnipRect,
  lassoPoints?: SnipPoint[]
): boolean {
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;

  if (lassoPoints && lassoPoints.length >= 3) {
    // Quick bounding-box reject first
    if (!rectsIntersect(cr, rect, 4)) return false;
    // Check center + 4 inner inset points so circling slightly across tall/short letters still catches them
    const dx = Math.min(3, cr.width * 0.25);
    const dy = Math.min(3, cr.height * 0.25);
    return (
      isPointInPolygon(cx, cy, lassoPoints) ||
      isPointInPolygon(cx - dx, cy, lassoPoints) ||
      isPointInPolygon(cx + dx, cy, lassoPoints) ||
      isPointInPolygon(cx, cy - dy, lassoPoints) ||
      isPointInPolygon(cx, cy + dy, lassoPoints)
    );
  }

  // Rectangle mode: allow generous 3px margin OR >= 35% area overlap with selection rect
  const pad = 3;
  if (
    cx >= rect.left - pad &&
    cx <= rect.left + rect.width + pad &&
    cy >= rect.top - pad &&
    cy <= rect.top + rect.height + pad
  ) {
    return true;
  }

  const interW = Math.min(cr.right, rect.left + rect.width) - Math.max(cr.left, rect.left);
  const interH = Math.min(cr.bottom, rect.top + rect.height) - Math.max(cr.top, rect.top);
  if (interW > 0 && interH > 0) {
    const charArea = Math.max(1, cr.width * cr.height);
    return (interW * interH) / charArea >= 0.35;
  }

  return false;
}

function isInsideSnipUi(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest('[data-snip-ui="true"]'));
}

function isAnnotationOverlayEl(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(el.closest('[data-snip-annotation-canvas="true"]'));
}

function isVisuallyHiddenSrOnly(el: Element, style: CSSStyleDeclaration): boolean {
  if (el.classList.contains('sr-only')) return true;
  if (style.clip === 'rect(0px, 0px, 0px, 0px)') return true;
  if (style.clipPath && style.clipPath.includes('inset(50%)')) return true;
  const r = el.getBoundingClientRect();
  if (r.width <= 1.5 && r.height <= 1.5 && style.overflow === 'hidden') return true;
  return false;
}

function isElementVisible(el: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    if (cur.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (parseFloat(style.opacity || '1') <= 0) return false;
    if (isVisuallyHiddenSrOnly(cur, style)) return false;
    cur = cur.parentElement;
  }
  return true;
}

function isOpaqueBackgroundColor(bg: string): boolean {
  if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return false;
  const match = bg.match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!match) return true;
  const alpha = match[1] === undefined ? 1 : parseFloat(match[1]);
  return alpha >= 0.35;
}

/**
 * Verifies that a viewport point (cx, cy) belonging to `targetEl` is:
 * 1) Inside the visible viewport
 * 2) Not clipped out by any scrollable/hidden ancestor container
 * 3) Not genuinely occluded by an opaque modal, dialog, or unrelated card on top of it
 *
 * Uses `document.elementsFromPoint()` instead of single `elementFromPoint()` so transparent
 * annotation canvases, pointer-events wrappers, and sibling badges NEVER block capture.
 */
function isPointActuallyVisibleOnElement(cx: number, cy: number, targetEl: Element): boolean {
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
    return false;
  }

  // 1. Check ancestor overflow clipping (prevents scrolled-out content from leaking into capture)
  let ancestor = targetEl.parentElement;
  while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
    const st = window.getComputedStyle(ancestor);
    const clipsX = st.overflowX !== 'visible' && st.overflowX !== '';
    const clipsY = st.overflowY !== 'visible' && st.overflowY !== '';
    if (clipsX || clipsY) {
      const ar = ancestor.getBoundingClientRect();
      if (clipsX && (cx < ar.left - 2 || cx > ar.right + 2)) return false;
      if (clipsY && (cy < ar.top - 2 || cy > ar.bottom + 2)) return false;
    }
    ancestor = ancestor.parentElement;
  }

  // 2. Walk full hit-test stack top-down
  const stack =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(cx, cy)
      : (() => {
          const single = document.elementFromPoint(cx, cy);
          return single ? [single] : [];
        })();

  if (stack.length === 0) return false;

  const targetPdfPage = targetEl.closest('.react-pdf__Page, .pdfViewer, [data-page-number]');

  for (const el of stack) {
    // Ignore our own Snip UI or transparent annotation canvases on top of documents
    if (isInsideSnipUi(el) || isAnnotationOverlayEl(el)) continue;

    // Reached our target element (or descendant/ancestor wrapping it)
    if (el === targetEl || targetEl.contains(el) || el.contains(targetEl)) {
      return true;
    }

    // Same PDF page layer (e.g. react-pdf textLayer / annotationLayer over canvas)
    if (targetPdfPage && targetPdfPage.contains(el)) {
      return true;
    }

    // Check if this unrelated element sitting ABOVE targetEl actually occludes it visually
    const st = window.getComputedStyle(el);
    if (
      st.pointerEvents === 'none' ||
      st.visibility === 'hidden' ||
      parseFloat(st.opacity || '1') <= 0.05
    ) {
      continue;
    }

    const hasOpaqueVisual =
      isOpaqueBackgroundColor(st.backgroundColor) ||
      (st.backgroundImage && st.backgroundImage !== 'none') ||
      el.tagName === 'IMG' ||
      el.tagName === 'VIDEO' ||
      el.tagName === 'IFRAME';

    if (hasOpaqueVisual) {
      // Truly occluded by an opaque element on top (such as an open fullscreen modal or header)
      return false;
    }
  }

  return false;
}

function isCjkChar(ch: string): boolean {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(ch);
}

function isThaiChar(ch: string): boolean {
  return /[\u0e00-\u0e7f]/.test(ch);
}

function isClosingPunctuation(ch: string): boolean {
  return /^[,.;:!?)\]}%'"”’。，、！？；：）］】》」』]$/.test(ch);
}

function isCombiningMark(ch: string): boolean {
  // Thai vowels/tone marks + Unicode combining diacritics
  return /[\u0300-\u036f\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/.test(ch);
}

function cleanExtractedString(raw: string): string {
  return formatExtractedSnipText(raw);
}

function looksLikeGarbledPdfFontMap(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return false;
  let badCount = 0;
  for (let i = 0; i < compact.length; i++) {
    const code = compact.charCodeAt(i);
    if (
      code === 0xfffd ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code < 32 && code !== 10 && code !== 13 && code !== 9)
    ) {
      badCount++;
    }
  }
  return badCount / compact.length > 0.15;
}

interface TextSegment {
  text: string;
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function extractDomTextInSelection(rect: SnipRect, lassoPoints?: SnipPoint[]): string {
  if (typeof document === 'undefined') return '';

  const segments: TextSegment[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();

  let node: Node | null = walker.nextNode();
  while (node) {
    const textNode = node as Text;
    const raw = textNode.nodeValue || '';
    if (raw.trim().length > 0) {
      const parentEl = textNode.parentElement;
      if (
        parentEl &&
        !SKIP_TAGS.has(parentEl.tagName) &&
        !isInsideSnipUi(parentEl) &&
        isElementVisible(parentEl)
      ) {
        try {
          range.selectNodeContents(textNode);
          const nodeRect = range.getBoundingClientRect();
          if (nodeRect.width > 0 && nodeRect.height > 0 && rectsIntersect(nodeRect, rect, 4)) {
            let runText = '';
            let runLeft = Infinity;
            let runTop = Infinity;
            let runRight = -Infinity;
            let runBottom = -Infinity;
            let lastBaseIncluded = false;

            const flushRun = () => {
              const cleaned = runText.replace(/[ \t]+/g, ' ');
              if (cleaned.trim().length > 0 && Number.isFinite(runLeft)) {
                segments.push({
                  text: cleaned,
                  top: runTop,
                  left: runLeft,
                  bottom: runBottom,
                  right: runRight,
                });
              }
              runText = '';
              runLeft = Infinity;
              runTop = Infinity;
              runRight = -Infinity;
              runBottom = -Infinity;
            };

            const len = raw.length;
            for (let i = 0; i < len; ) {
              // Keep UTF-16 surrogate pairs & trailing combining marks grouped with their base character
              const cp = raw.codePointAt(i) ?? raw.charCodeAt(i);
              let endIdx = i + (cp > 0xffff ? 2 : 1);
              while (endIdx < len && isCombiningMark(raw[endIdx])) {
                endIdx += 1;
              }
              const cluster = raw.slice(i, endIdx);
              i = endIdx;

              // Pure combining mark at start of node: inherit previous inclusion
              if (cluster.length === 1 && isCombiningMark(cluster)) {
                if (lastBaseIncluded) runText += cluster;
                continue;
              }

              range.setStart(textNode, endIdx - cluster.length);
              range.setEnd(textNode, endIdx);
              const cr = range.getBoundingClientRect();
              if (cr.width === 0 && cr.height === 0) {
                if (/\s/.test(cluster) && runText.length > 0 && !runText.endsWith(' ')) {
                  runText += ' ';
                }
                continue;
              }

              const cx = cr.left + cr.width / 2;
              const cy = cr.top + cr.height / 2;
              const insideSel = isCharRectInSelection(cr, rect, lassoPoints);

              if (insideSel && isPointActuallyVisibleOnElement(cx, cy, parentEl)) {
                if (
                  runText.length > 0 &&
                  Math.abs(cr.top - runTop) > Math.max(11, cr.height * 0.72)
                ) {
                  flushRun();
                }
                runText += cluster;
                runLeft = Math.min(runLeft, cr.left);
                runTop = Math.min(runTop, cr.top);
                runRight = Math.max(runRight, cr.right);
                runBottom = Math.max(runBottom, cr.bottom);
                lastBaseIncluded = true;
              } else {
                lastBaseIncluded = false;
                if (runText.length > 0) {
                  flushRun();
                }
              }
            }
            flushRun();
          }
        } catch {
          // Ignore detached/unmeasurable text nodes
        }
      }
    }
    node = walker.nextNode();
  }

  // Fallback for visible <input> / <textarea> content if no visible text nodes matched
  if (segments.length === 0) {
    const inputs = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[type="text"], input[type="search"], input:not([type]), textarea'
    );
    inputs.forEach((input) => {
      if (isInsideSnipUi(input) || !isElementVisible(input)) return;
      const val = (input.value || '').trim();
      if (!val) return;
      const r = input.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && rectsIntersect(r, rect)) {
        const il = Math.max(rect.left, r.left);
        const it = Math.max(rect.top, r.top);
        const ir = Math.min(rect.left + rect.width, r.right);
        const ib = Math.min(rect.top + rect.height, r.bottom);
        const cx = (il + ir) / 2;
        const cy = (it + ib) / 2;
        if (isPointActuallyVisibleOnElement(cx, cy, input)) {
          segments.push({
            text: val,
            top: r.top,
            left: r.left,
            bottom: r.bottom,
            right: r.right,
          });
        }
      }
    });
  }

  if (segments.length === 0) return '';

  // Sort segments in natural reading order (lines top-to-bottom, tokens left-to-right)
  segments.sort((a, b) => {
    const lineTolerance = Math.max(8, Math.min(a.bottom - a.top, b.bottom - b.top) * 0.6);
    if (Math.abs(a.top - b.top) <= lineTolerance) {
      return a.left - b.left;
    }
    return a.top - b.top;
  });

  // Group into visual lines
  const lines: TextSegment[][] = [];
  for (const seg of segments) {
    const lastLine = lines[lines.length - 1];
    if (!lastLine) {
      lines.push([seg]);
      continue;
    }
    const ref = lastLine[0];
    const lineTolerance = Math.max(8, Math.min(ref.bottom - ref.top, seg.bottom - seg.top) * 0.65);
    if (Math.abs(seg.top - ref.top) <= lineTolerance) {
      lastLine.push(seg);
    } else {
      lines.push([seg]);
    }
  }

  const joinedLines = lines
    .map((line) => {
      line.sort((a, b) => a.left - b.left);
      let out = '';
      let prevRight = -Infinity;
      for (const seg of line) {
        const piece = seg.text.trim();
        if (!piece) continue;
        if (!out) {
          out = piece;
        } else {
          const prevChar = out[out.length - 1];
          const nextChar = piece[0];
          const gapPx = seg.left - prevRight;
          const bothCjk = isCjkChar(prevChar) && isCjkChar(nextChar);
          const bothThai = isThaiChar(prevChar) && isThaiChar(nextChar);
          if (
            (bothCjk && gapPx < 10) ||
            (bothThai && gapPx < 8) ||
            (isClosingPunctuation(nextChar) && gapPx < 6) ||
            gapPx <= 2
          ) {
            out += piece;
          } else {
            out += ' ' + piece;
          }
        }
        prevRight = seg.right;
      }
      return out.trim();
    })
    .filter(Boolean);

  return cleanExtractedString(joinedLines.join('\n'));
}

function getRenderedMediaBox(
  elRect: DOMRect,
  naturalW: number,
  naturalH: number,
  objectFit: string
): { left: number; top: number; width: number; height: number } {
  if (naturalW <= 0 || naturalH <= 0 || objectFit === 'fill') {
    return { left: elRect.left, top: elRect.top, width: elRect.width, height: elRect.height };
  }
  const elRatio = elRect.width / Math.max(1, elRect.height);
  const natRatio = naturalW / naturalH;

  if (objectFit === 'contain' || objectFit === 'scale-down') {
    if (natRatio > elRatio) {
      const h = elRect.width / natRatio;
      return {
        left: elRect.left,
        top: elRect.top + (elRect.height - h) / 2,
        width: elRect.width,
        height: h,
      };
    }
    const w = elRect.height * natRatio;
    return {
      left: elRect.left + (elRect.width - w) / 2,
      top: elRect.top,
      width: w,
      height: elRect.height,
    };
  }

  if (objectFit === 'cover') {
    if (natRatio > elRatio) {
      const w = elRect.height * natRatio;
      return {
        left: elRect.left - (w - elRect.width) / 2,
        top: elRect.top,
        width: w,
        height: elRect.height,
      };
    }
    const h = elRect.width / natRatio;
    return {
      left: elRect.left,
      top: elRect.top - (h - elRect.height) / 2,
      width: elRect.width,
      height: h,
    };
  }

  return { left: elRect.left, top: elRect.top, width: elRect.width, height: elRect.height };
}

/**
 * Loads an untainted HTMLImageElement via our authenticated /api/snip/image-proxy
 * (or anonymous CORS fallback) so Firebase Storage document images can be cropped cleanly onto canvas.
 */
async function loadUntaintedImageForSrc(src: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  if (untaintedImageCache.has(src)) {
    return untaintedImageCache.get(src)!;
  }
  const pending = untaintedImagePromises.get(src);
  if (pending) return pending;

  const task = (async (): Promise<HTMLImageElement | null> => {
    try {
      // 1. Try authenticated same-origin server proxy for external HTTPS images (e.g. Firebase Storage)
      if (/^https:\/\//i.test(src)) {
        const headers = await getFirebaseAuthHeaders().catch(() => ({} as Record<string, string>));
        const res = await fetch(`/api/snip/image-proxy?url=${encodeURIComponent(src)}`, {
          method: 'GET',
          headers,
        });
        if (res.ok) {
          const blob = await res.blob();
          const objUrl = URL.createObjectURL(blob);
          const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
            const img = new Image();
            img.onload = () => {
              URL.revokeObjectURL(objUrl);
              resolve(img);
            };
            img.onerror = () => {
              URL.revokeObjectURL(objUrl);
              resolve(null);
            };
            img.src = objUrl;
          });
          if (loaded) {
            // Cap cache at 24 document pages to stay lean in memory
            if (untaintedImageCache.size >= 24) {
              const firstKey = untaintedImageCache.keys().next().value;
              if (firstKey) untaintedImageCache.delete(firstKey);
            }
            untaintedImageCache.set(src, loaded);
            return loaded;
          }
        }
      }

      // 2. Fallback: try direct CORS anonymous image fetch
      const corsLoaded = await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });
      if (corsLoaded) {
        untaintedImageCache.set(src, corsLoaded);
        return corsLoaded;
      }
      return null;
    } catch {
      return null;
    } finally {
      untaintedImagePromises.delete(src);
    }
  })();

  untaintedImagePromises.set(src, task);
  return task;
}

/**
 * Checks whether a canvas actually has visible non-white/non-transparent content
 * so we never treat a blank annotation canvas as a captured document image.
 */
function canvasHasVisibleContent(canvas: HTMLCanvasElement): boolean {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width <= 0 || canvas.height <= 0) return false;
    const sampleW = Math.min(canvas.width, 64);
    const sampleH = Math.min(canvas.height, 64);
    const probe = document.createElement('canvas');
    probe.width = sampleW;
    probe.height = sampleH;
    const pctx = probe.getContext('2d');
    if (!pctx) return true;
    pctx.drawImage(canvas, 0, 0, sampleW, sampleH);
    const data = pctx.getImageData(0, 0, sampleW, sampleH).data;
    let nonBlank = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 15) continue;
      // Check if pixel differs from pure white (255,255,255)
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
        nonBlank++;
        if (nonBlank >= 8) return true;
      }
    }
    return false;
  } catch {
    // If tainted, it definitely has cross-origin content
    return true;
  }
}

async function captureOverlappingMediaInSelection(
  rect: SnipRect,
  lassoPoints?: SnipPoint[]
): Promise<{
  imageBase64?: string;
  imagePreviewUrl?: string;
  sourceKind: 'pdf_or_canvas' | 'video' | 'image' | null;
  hasTaintedMedia: boolean;
}> {
  if (typeof document === 'undefined') {
    return { sourceKind: null, hasTaintedMedia: false };
  }

  const mediaElements = Array.from(
    document.querySelectorAll<HTMLCanvasElement | HTMLImageElement | HTMLVideoElement>(
      'canvas, img, video'
    )
  ).filter((el) => {
    if (isInsideSnipUi(el) || isAnnotationOverlayEl(el) || !isElementVisible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12) return false;
    if (!rectsIntersect(r, rect)) return false;

    const il = Math.max(rect.left, r.left);
    const it = Math.max(rect.top, r.top);
    const ir = Math.min(rect.left + rect.width, r.right);
    const ib = Math.min(rect.top + rect.height, r.bottom);
    const cx = (il + ir) / 2;
    const cy = (it + ib) / 2;
    return isPointActuallyVisibleOnElement(cx, cy, el);
  });

  if (mediaElements.length === 0) {
    return { sourceKind: null, hasTaintedMedia: false };
  }

  // Measure the native source pixel density of overlapping media so zoomed-out PDFs/textbook images
  // keep their full original crisp resolution (crucial for accurate free on-device OCR!)
  let maxNativeDensity = 1;
  for (const el of mediaElements) {
    const elRect = el.getBoundingClientRect();
    let natW = 0;
    let natH = 0;
    if (el instanceof HTMLCanvasElement) {
      natW = el.width;
      natH = el.height;
    } else if (el instanceof HTMLImageElement) {
      natW = el.naturalWidth;
      natH = el.naturalHeight;
    } else if (el instanceof HTMLVideoElement) {
      natW = el.videoWidth;
      natH = el.videoHeight;
    }
    if (natW > 0 && natH > 0 && elRect.width > 0 && elRect.height > 0) {
      const style = window.getComputedStyle(el);
      const rendered = getRenderedMediaBox(elRect, natW, natH, style.objectFit || 'fill');
      const density = Math.max(
        natW / Math.max(1, rendered.width),
        natH / Math.max(1, rendered.height)
      );
      if (Number.isFinite(density)) {
        maxNativeDensity = Math.max(maxNativeDensity, density);
      }
    }
  }

  const baseDpr = Math.max(window.devicePixelRatio || 1, Math.min(rect.width, rect.height) < 120 ? 2.5 : 2);
  const captureScale = Math.min(5, Math.max(baseDpr, maxNativeDensity));
  const MAX_DIM = 2200;
  let targetW = Math.max(1, Math.round(rect.width * captureScale));
  let targetH = Math.max(1, Math.round(rect.height * captureScale));
  if (targetW > MAX_DIM || targetH > MAX_DIM) {
    const shrink = Math.min(MAX_DIM / targetW, MAX_DIM / targetH);
    targetW = Math.max(1, Math.round(targetW * shrink));
    targetH = Math.max(1, Math.round(targetH * shrink));
  }
  const scaleX = targetW / Math.max(1, rect.width);
  const scaleY = targetH / Math.max(1, rect.height);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetW;
  outCanvas.height = targetH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return { sourceKind: null, hasTaintedMedia: false };

  const resetOutCanvas = () => {
    outCanvas.width = targetW;
    outCanvas.height = targetH;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
  };
  resetOutCanvas();

  let drewCount = 0;
  let hasTaintedMedia = false;
  let sourceKind: 'pdf_or_canvas' | 'video' | 'image' | null = null;

  for (const el of mediaElements) {
    const elRect = el.getBoundingClientRect();
    let naturalW = 0;
    let naturalH = 0;
    let kind: 'pdf_or_canvas' | 'video' | 'image' = 'image';

    if (el instanceof HTMLCanvasElement) {
      if (el.width <= 0 || el.height <= 0) continue;
      if (!canvasHasVisibleContent(el)) continue;
      naturalW = el.width;
      naturalH = el.height;
      kind = 'pdf_or_canvas';
    } else if (el instanceof HTMLImageElement) {
      if (!el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) continue;
      naturalW = el.naturalWidth;
      naturalH = el.naturalHeight;
      kind = 'image';
    } else if (el instanceof HTMLVideoElement) {
      if (el.readyState < 2 || el.videoWidth === 0 || el.videoHeight === 0) continue;
      naturalW = el.videoWidth;
      naturalH = el.videoHeight;
      kind = 'video';
    }

    if (naturalW <= 0 || naturalH <= 0) continue;

    const style = window.getComputedStyle(el);
    const rendered = getRenderedMediaBox(elRect, naturalW, naturalH, style.objectFit || 'fill');

    const clipLeft = Math.max(rect.left, elRect.left, rendered.left);
    const clipTop = Math.max(rect.top, elRect.top, rendered.top);
    const clipRight = Math.min(
      rect.left + rect.width,
      elRect.right,
      rendered.left + rendered.width
    );
    const clipBottom = Math.min(
      rect.top + rect.height,
      elRect.bottom,
      rendered.top + rendered.height
    );

    const interW = clipRight - clipLeft;
    const interH = clipBottom - clipTop;
    if (interW <= 1 || interH <= 1) continue;

    const sx = ((clipLeft - rendered.left) / rendered.width) * naturalW;
    const sy = ((clipTop - rendered.top) / rendered.height) * naturalH;
    const sw = (interW / rendered.width) * naturalW;
    const sh = (interH / rendered.height) * naturalH;

    const dx = (clipLeft - rect.left) * scaleX;
    const dy = (clipTop - rect.top) * scaleY;
    const dw = interW * scaleX;
    const dh = interH * scaleY;

    const drawSource = (source: CanvasImageSource, srcW: number, srcH: number): boolean => {
      const adjSx = ((clipLeft - rendered.left) / rendered.width) * srcW;
      const adjSy = ((clipTop - rendered.top) / rendered.height) * srcH;
      const adjSw = (interW / rendered.width) * srcW;
      const adjSh = (interH / rendered.height) * srcH;

      // Test on a scratch canvas first so a tainted image never ruins already-drawn elements
      const scratch = document.createElement('canvas');
      scratch.width = targetW;
      scratch.height = targetH;
      const sctx = scratch.getContext('2d');
      if (!sctx) return false;
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      try {
        sctx.drawImage(source, adjSx, adjSy, adjSw, adjSh, dx, dy, dw, dh);
        scratch.toDataURL('image/png');
        ctx.drawImage(scratch, 0, 0);
        return true;
      } catch {
        return false;
      }
    };

    if (drawSource(el, naturalW, naturalH)) {
      drewCount++;
      sourceKind = kind;
    } else if (el instanceof HTMLImageElement && (el.currentSrc || el.src)) {
      // Seamlessly fetch an untainted copy via /api/snip/image-proxy (instant on cache hit!)
      const cleanImg = await loadUntaintedImageForSrc(el.currentSrc || el.src);
      if (cleanImg && cleanImg.naturalWidth > 0 && cleanImg.naturalHeight > 0) {
        if (drawSource(cleanImg, cleanImg.naturalWidth, cleanImg.naturalHeight)) {
          drewCount++;
          sourceKind = kind;
        } else {
          hasTaintedMedia = true;
        }
      } else {
        hasTaintedMedia = true;
      }
    } else {
      hasTaintedMedia = true;
    }
  }

  if (drewCount === 0) {
    return { sourceKind: null, hasTaintedMedia };
  }

  // If user circled with Lasso mode, mask outside the polygon to crisp white so OCR ONLY reads circled text!
  if (lassoPoints && lassoPoints.length >= 3) {
    const masked = document.createElement('canvas');
    masked.width = targetW;
    masked.height = targetH;
    const mctx = masked.getContext('2d');
    if (mctx) {
      mctx.fillStyle = '#ffffff';
      mctx.fillRect(0, 0, targetW, targetH);
      mctx.save();
      mctx.beginPath();
      lassoPoints.forEach((pt, idx) => {
        const mx = (pt.x - rect.left) * scaleX;
        const my = (pt.y - rect.top) * scaleY;
        if (idx === 0) mctx.moveTo(mx, my);
        else mctx.lineTo(mx, my);
      });
      mctx.closePath();
      mctx.clip();
      mctx.drawImage(outCanvas, 0, 0);
      mctx.restore();
      resetOutCanvas();
      ctx.drawImage(masked, 0, 0);
    }
  }

  // Verify the final cropped canvas isn't completely blank white
  if (!canvasHasVisibleContent(outCanvas)) {
    return { sourceKind: null, hasTaintedMedia };
  }

  try {
    // Export lossless PNG for Free on-device OCR (zero JPEG compression ringing around text strokes)
    const losslessPngUrl = outCanvas.toDataURL('image/png');

    // Keep compact JPEG (max 1440px) for optional AI Vision upload
    let aiBase64 = '';
    const AI_MAX_DIM = 1440;
    if (targetW > AI_MAX_DIM || targetH > AI_MAX_DIM) {
      const shrink = Math.min(AI_MAX_DIM / targetW, AI_MAX_DIM / targetH);
      const aiCanvas = document.createElement('canvas');
      aiCanvas.width = Math.max(1, Math.round(targetW * shrink));
      aiCanvas.height = Math.max(1, Math.round(targetH * shrink));
      const aiCtx = aiCanvas.getContext('2d');
      if (aiCtx) {
        aiCtx.imageSmoothingEnabled = true;
        aiCtx.imageSmoothingQuality = 'high';
        aiCtx.fillStyle = '#ffffff';
        aiCtx.fillRect(0, 0, aiCanvas.width, aiCanvas.height);
        aiCtx.drawImage(outCanvas, 0, 0, aiCanvas.width, aiCanvas.height);
        aiBase64 = aiCanvas.toDataURL('image/jpeg', 0.9).split(',')[1] || '';
      }
    }
    if (!aiBase64) {
      aiBase64 = outCanvas.toDataURL('image/jpeg', 0.9).split(',')[1] || '';
    }
    if (!aiBase64) return { sourceKind: null, hasTaintedMedia };
    return {
      imageBase64: aiBase64,
      imagePreviewUrl: losslessPngUrl,
      sourceKind,
      hasTaintedMedia,
    };
  } catch {
    return { sourceKind: null, hasTaintedMedia: true };
  }
}

function detectYouTubeIframeOverlap(rect: SnipRect): boolean {
  if (typeof document === 'undefined') return false;
  const iframes = document.querySelectorAll<HTMLIFrameElement>('iframe');
  for (const frame of Array.from(iframes)) {
    if (isInsideSnipUi(frame) || !isElementVisible(frame)) continue;
    const src = (frame.getAttribute('src') || frame.src || '').toLowerCase();
    const isYoutube =
      src.includes('youtube.com') ||
      src.includes('youtu.be') ||
      src.includes('youtube-nocookie.com') ||
      Boolean(frame.closest('[data-youtube-player="true"]'));
    if (!isYoutube) continue;

    const r = frame.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const interLeft = Math.max(rect.left, r.left);
    const interTop = Math.max(rect.top, r.top);
    const interRight = Math.min(rect.left + rect.width, r.right);
    const interBottom = Math.min(rect.top + rect.height, r.bottom);
    if (interRight > interLeft && interBottom > interTop) {
      const cx = (interLeft + interRight) / 2;
      const cy = (interTop + interBottom) / 2;
      if (isPointActuallyVisibleOnElement(cx, cy, frame)) {
        return true;
      }
    }
  }
  return false;
}

export async function captureScreenRegion(
  rect: SnipRect,
  options?: { shapeMode?: SnipShapeMode; lassoPoints?: SnipPoint[] }
): Promise<SnipCaptureResult> {
  const shapeMode: SnipShapeMode = options?.shapeMode || 'rect';
  const lassoPoints = shapeMode === 'lasso' ? options?.lassoPoints : undefined;

  const rawDomText = extractDomTextInSelection(rect, lassoPoints);
  const media = await captureOverlappingMediaInSelection(rect, lassoPoints);
  const hitsYouTubeIframe = detectYouTubeIframeOverlap(rect);

  const isGarbled = looksLikeGarbledPdfFontMap(rawDomText);
  const extractedText = isGarbled ? '' : rawDomText;

  const sourceLabelFromMedia =
    media.sourceKind === 'pdf_or_canvas'
      ? 'เอกสาร PDF / ภาพหน้าจอ'
      : media.sourceKind === 'video'
      ? 'เฟรมวิดีโอในเครื่อง'
      : media.sourceKind === 'image'
      ? 'ภาพเอกสาร / รูปภาพบนหน้าจอ'
      : 'ข้อความบนหน้าจอ';

  if (extractedText.length >= 1) {
    return {
      mode: 'dom_text',
      shapeMode,
      extractedText,
      imageBase64: media.imageBase64,
      imagePreviewUrl: media.imagePreviewUrl,
      capturedSourceLabel: media.imageBase64
        ? `${sourceLabelFromMedia} (ข้อความ)`
        : 'ข้อความบนหน้าจอ',
      hitsYouTubeIframe,
      hasTaintedMedia: media.hasTaintedMedia,
    };
  }

  if (media.imageBase64) {
    return {
      mode: 'image_ocr',
      shapeMode,
      extractedText: '',
      imageBase64: media.imageBase64,
      imagePreviewUrl: media.imagePreviewUrl,
      capturedSourceLabel: sourceLabelFromMedia,
      hitsYouTubeIframe,
      hasTaintedMedia: media.hasTaintedMedia,
    };
  }

  if (hitsYouTubeIframe) {
    return {
      mode: 'youtube_blocked',
      shapeMode,
      extractedText: '',
      capturedSourceLabel: 'วิดีโอ YouTube',
      hitsYouTubeIframe: true,
      hasTaintedMedia: media.hasTaintedMedia,
    };
  }

  return {
    mode: 'empty',
    shapeMode,
    extractedText: '',
    capturedSourceLabel: 'พื้นที่ว่าง',
    hitsYouTubeIframe: false,
    hasTaintedMedia: media.hasTaintedMedia,
  };
}
