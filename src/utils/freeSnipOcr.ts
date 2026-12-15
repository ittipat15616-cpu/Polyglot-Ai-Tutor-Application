import { createWorker, PSM, Worker } from 'tesseract.js';
import { formatExtractedSnipText } from './snipTextFormatter';

export type FreeOcrLangHint = 'EN' | 'CN' | 'TH' | 'JP' | 'KR';

function mapHintToTesseractLang(hint: FreeOcrLangHint): string {
  switch (hint) {
    case 'CN':
      return 'chi_sim+eng';
    case 'TH':
      return 'tha+eng';
    case 'JP':
      return 'jpn+eng';
    case 'KR':
      return 'kor+eng';
    case 'EN':
    default:
      return 'eng';
  }
}

// Keep one warm Tesseract worker per language pack so repeat snips finish quickly completely FREE
const workerPromises = new Map<string, Promise<Worker>>();

async function getTesseractWorker(langSpec: string): Promise<Worker> {
  const existing = workerPromises.get(langSpec);
  if (existing) return existing;

  const p = (async () => {
    const worker = await createWorker(langSpec, 1, {
      logger: () => {
        // Silent in production
      },
    });
    return worker;
  })();

  workerPromises.set(langSpec, p);
  p.catch(() => {
    workerPromises.delete(langSpec);
  });
  return p;
}

interface PreparedOcrVariants {
  /** Sharpened, percentile-contrast-stretched grayscale (best for crisp/anti-aliased text & CJK/Thai) */
  sharpenedGrayUrl: string;
  /** Otsu adaptive soft-binarized B&W (best for tinted/highlighted backgrounds & faint scans) */
  otsuBwUrl: string;
  /** Primary Page Segmentation Mode tailored to trimmed ink dimensions */
  primaryPsm: PSM;
  /** Secondary fallback PSM if primary confidence is low */
  secondaryPsm: PSM;
  /** Whether the crop looks like a single short word */
  isLikelySingleWord: boolean;
}

/**
 * Computes the optimal Otsu threshold (0..255) separating dark text ink from lighter background.
 */
function computeOtsuThreshold(grayValues: Uint8Array): number {
  const hist = new Uint32Array(256);
  const total = grayValues.length;
  if (total === 0) return 145;

  for (let i = 0; i < total; i++) {
    hist[grayValues[i]]++;
  }

  let sumAll = 0;
  for (let t = 0; t < 256; t++) {
    sumAll += t * hist[t];
  }

  let sumBg = 0;
  let weightBg = 0;
  let maxVariance = -1;
  let bestThreshold = 145;

  for (let t = 0; t < 256; t++) {
    weightBg += hist[t];
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;

    sumBg += t * hist[t];
    const meanBg = sumBg / weightBg;
    const meanFg = (sumAll - sumBg) / weightFg;
    const diff = meanBg - meanFg;
    const betweenVar = weightBg * weightFg * diff * diff;
    if (betweenVar > maxVariance) {
      maxVariance = betweenVar;
      bestThreshold = t;
    }
  }

  return Math.max(60, Math.min(220, bestThreshold));
}

/**
 * Applies a fast 3x3 unsharp-mask kernel to crisp up slightly blurry/upscaled glyph strokes.
 */
function applyUnsharpMask(gray: Uint8Array, w: number, h: number, amount = 0.65): Uint8Array {
  const out = new Uint8Array(gray.length);
  for (let y = 0; y < h; y++) {
    const yPrev = y > 0 ? y - 1 : 0;
    const yNext = y < h - 1 ? y + 1 : h - 1;
    const rowOff = y * w;
    const prevOff = yPrev * w;
    const nextOff = yNext * w;

    for (let x = 0; x < w; x++) {
      const xPrev = x > 0 ? x - 1 : 0;
      const xNext = x < w - 1 ? x + 1 : w - 1;
      const center = gray[rowOff + x];

      // 3x3 box-blur approximation of Gaussian blur
      const blur =
        (gray[prevOff + xPrev] +
          gray[prevOff + x] * 2 +
          gray[prevOff + xNext] +
          gray[rowOff + xPrev] * 2 +
          center * 4 +
          gray[rowOff + xNext] * 2 +
          gray[nextOff + xPrev] +
          gray[nextOff + x] * 2 +
          gray[nextOff + xNext]) /
        16;

      const sharpened = center + amount * (center - blur);
      out[rowOff + x] = sharpened < 0 ? 0 : sharpened > 255 ? 255 : Math.round(sharpened);
    }
  }
  return out;
}

/**
 * High-accuracy zero-cost image preprocessing pipeline:
 * 1) Dark-mode auto-detection & inversion (turns light-on-dark slides/UI into crisp black-on-white)
 * 2) Ink bounding-box trimming (removes blank margins so scaling & PSM target the actual text)
 * 3) Optimal height-aware bicubic upscaling + 36px clean white border padding
 * 4) Generates BOTH Sharpened Percentile-Stretched Grayscale (Variant A) and Otsu Adaptive B&W (Variant B)
 */
async function preprocessImageForOcrVariants(dataUrl: string): Promise<PreparedOcrVariants> {
  const fallback: PreparedOcrVariants = {
    sharpenedGrayUrl: dataUrl,
    otsuBwUrl: dataUrl,
    primaryPsm: PSM.SINGLE_BLOCK,
    secondaryPsm: PSM.SINGLE_LINE,
    isLikelySingleWord: false,
  };

  if (typeof document === 'undefined') return fallback;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const srcW = Math.max(1, img.naturalWidth || img.width);
        const srcH = Math.max(1, img.naturalHeight || img.height);

        // Step 1: Read raw source pixels
        const rawCanvas = document.createElement('canvas');
        rawCanvas.width = srcW;
        rawCanvas.height = srcH;
        const rawCtx = rawCanvas.getContext('2d');
        if (!rawCtx) {
          resolve(fallback);
          return;
        }
        rawCtx.fillStyle = '#ffffff';
        rawCtx.fillRect(0, 0, srcW, srcH);
        rawCtx.drawImage(img, 0, 0, srcW, srcH);
        const rawImg = rawCtx.getImageData(0, 0, srcW, srcH);
        const rd = rawImg.data;

        // Step 2: Detect dark-mode / light-text-on-dark-background via border pixel median luminance
        const borderSamples: number[] = [];
        const stepX = Math.max(1, Math.floor(srcW / 60));
        const stepY = Math.max(1, Math.floor(srcH / 60));
        for (let x = 0; x < srcW; x += stepX) {
          for (const y of [0, Math.min(2, srcH - 1), srcH - 1, Math.max(0, srcH - 3)]) {
            const idx = (y * srcW + x) * 4;
            borderSamples.push(0.299 * rd[idx] + 0.587 * rd[idx + 1] + 0.114 * rd[idx + 2]);
          }
        }
        for (let y = 0; y < srcH; y += stepY) {
          for (const x of [0, Math.min(2, srcW - 1), srcW - 1, Math.max(0, srcW - 3)]) {
            const idx = (y * srcW + x) * 4;
            borderSamples.push(0.299 * rd[idx] + 0.587 * rd[idx + 1] + 0.114 * rd[idx + 2]);
          }
        }
        borderSamples.sort((a, b) => a - b);
        const medianBorderLuma =
          borderSamples.length > 0 ? borderSamples[Math.floor(borderSamples.length / 2)] : 255;
        const shouldInvert = medianBorderLuma < 118;

        // Build normalized grayscale map (dark ink on light background)
        const rawGray = new Uint8Array(srcW * srcH);
        for (let i = 0, p = 0; i < rd.length; i += 4, p++) {
          let luma = 0.299 * rd[i] + 0.587 * rd[i + 1] + 0.114 * rd[i + 2];
          if (shouldInvert) luma = 255 - luma;
          rawGray[p] = luma < 0 ? 0 : luma > 255 ? 255 : Math.round(luma);
        }

        // Write normalized grayscale back onto rawCanvas so clean bicubic resampling preserves inversion
        for (let i = 0, p = 0; i < rd.length; i += 4, p++) {
          const g = rawGray[p];
          rd[i] = g;
          rd[i + 1] = g;
          rd[i + 2] = g;
          rd[i + 3] = 255;
        }
        rawCtx.putImageData(rawImg, 0, 0);

        // Step 3: Auto-trim empty margins around real dark ink pixels
        const bgRef = shouldInvert ? 255 - medianBorderLuma : medianBorderLuma;
        const inkCutoff = Math.min(228, Math.max(120, bgRef - 26));
        let minX = srcW;
        let minY = srcH;
        let maxX = -1;
        let maxY = -1;

        for (let y = 0; y < srcH; y++) {
          const rowOff = y * srcW;
          for (let x = 0; x < srcW; x++) {
            if (rawGray[rowOff + x] < inkCutoff) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        const hasValidInkBox = maxX > minX + 2 && maxY > minY + 2;
        const margin = 6;
        const cropX = hasValidInkBox ? Math.max(0, minX - margin) : 0;
        const cropY = hasValidInkBox ? Math.max(0, minY - margin) : 0;
        const cropW = hasValidInkBox
          ? Math.min(srcW - cropX, maxX - cropX + margin + 1)
          : srcW;
        const cropH = hasValidInkBox
          ? Math.min(srcH - cropY, maxY - cropY + margin + 1)
          : srcH;

        // Step 4: Choose optimal upscale factor so glyph x-height hits Tesseract's sweet spot (~36-70px)
        const inkH = hasValidInkBox ? maxY - minY + 1 : srcH;
        const inkW = hasValidInkBox ? maxX - minX + 1 : srcW;
        const aspect = inkW / Math.max(1, inkH);

        let scale = 1;
        if (inkH < 36) scale = Math.min(4.5, 110 / Math.max(12, inkH));
        else if (inkH < 72) scale = Math.min(3.2, 135 / inkH);
        else if (inkH < 130) scale = 1.9;
        else if (Math.min(cropW, cropH) < 260) scale = 1.45;

        const MAX_DIM = 2200;
        const pad = 36;
        let scaledW = Math.max(1, Math.round(cropW * scale));
        let scaledH = Math.max(1, Math.round(cropH * scale));
        if (scaledW > MAX_DIM - pad * 2 || scaledH > MAX_DIM - pad * 2) {
          const shrink = Math.min((MAX_DIM - pad * 2) / scaledW, (MAX_DIM - pad * 2) / scaledH);
          scaledW = Math.max(1, Math.round(scaledW * shrink));
          scaledH = Math.max(1, Math.round(scaledH * shrink));
        }

        const outW = scaledW + pad * 2;
        const outH = scaledH + pad * 2;

        // Render trimmed + upscaled grayscale onto working canvas
        const workCanvas = document.createElement('canvas');
        workCanvas.width = outW;
        workCanvas.height = outH;
        const wCtx = workCanvas.getContext('2d');
        if (!wCtx) {
          resolve(fallback);
          return;
        }
        wCtx.fillStyle = '#ffffff';
        wCtx.fillRect(0, 0, outW, outH);
        wCtx.imageSmoothingEnabled = true;
        wCtx.imageSmoothingQuality = 'high';
        wCtx.drawImage(rawCanvas, cropX, cropY, cropW, cropH, pad, pad, scaledW, scaledH);

        const workImg = wCtx.getImageData(0, 0, outW, outH);
        const wd = workImg.data;
        const scaledGray = new Uint8Array(outW * outH);
        for (let i = 0, p = 0; i < wd.length; i += 4, p++) {
          scaledGray[p] = wd[i];
        }

        // Compute percentile bounds on inner ink region (excluding white border padding)
        const innerHist = new Uint32Array(256);
        let innerCount = 0;
        for (let y = pad; y < outH - pad; y++) {
          const rowOff = y * outW;
          for (let x = pad; x < outW - pad; x++) {
            innerHist[scaledGray[rowOff + x]]++;
            innerCount++;
          }
        }
        const findPercentile = (pct: number): number => {
          const target = Math.floor(innerCount * pct);
          let acc = 0;
          for (let v = 0; v < 256; v++) {
            acc += innerHist[v];
            if (acc >= target) return v;
          }
          return 255;
        };
        const lowP = Math.min(140, findPercentile(0.03));
        const highP = Math.max(lowP + 35, findPercentile(0.9));
        const range = Math.max(1, highP - lowP);

        // Variant A: Unsharp-masked + percentile contrast stretched grayscale
        const sharpened = applyUnsharpMask(scaledGray, outW, outH, 0.7);
        const varAData = new Uint8ClampedArray(wd.length);
        for (let p = 0, i = 0; p < sharpened.length; p++, i += 4) {
          const stretched = ((sharpened[p] - lowP) / range) * 255;
          const v = stretched <= 0 ? 0 : stretched >= 255 ? 255 : Math.round(stretched);
          varAData[i] = v;
          varAData[i + 1] = v;
          varAData[i + 2] = v;
          varAData[i + 3] = 255;
        }
        wCtx.putImageData(new ImageData(varAData, outW, outH), 0, 0);
        const sharpenedGrayUrl = workCanvas.toDataURL('image/png');

        // Variant B: Otsu adaptive soft-binarized crisp black-on-white
        const innerPixels = new Uint8Array(innerCount);
        let ip = 0;
        for (let y = pad; y < outH - pad; y++) {
          const rowOff = y * outW;
          for (let x = pad; x < outW - pad; x++) {
            innerPixels[ip++] = sharpened[rowOff + x];
          }
        }
        const otsuT = computeOtsuThreshold(innerPixels);
        const varBData = new Uint8ClampedArray(wd.length);
        const lowBand = otsuT - 10;
        const highBand = otsuT + 14;
        for (let p = 0, i = 0; p < sharpened.length; p++, i += 4) {
          const g = sharpened[p];
          let v: number;
          if (g <= lowBand) v = 0;
          else if (g >= highBand) v = 255;
          else v = Math.round(((g - lowBand) / (highBand - lowBand)) * 255);
          varBData[i] = v;
          varBData[i + 1] = v;
          varBData[i + 2] = v;
          varBData[i + 3] = 255;
        }
        wCtx.putImageData(new ImageData(varBData, outW, outH), 0, 0);
        const otsuBwUrl = workCanvas.toDataURL('image/png');

        // Step 5: Aspect-ratio-aware Page Segmentation Mode
        const isLikelySingleWord = inkH <= 90 && aspect <= 3.3;
        const isLikelySingleLine =
          (inkH <= 95 && aspect > 2.2) || (inkH <= 64 && aspect >= 0.8);

        const primaryPsm = isLikelySingleLine ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK;
        const secondaryPsm = isLikelySingleWord
          ? PSM.SINGLE_WORD
          : isLikelySingleLine
          ? PSM.SINGLE_BLOCK
          : PSM.SINGLE_LINE;

        resolve({
          sharpenedGrayUrl,
          otsuBwUrl,
          primaryPsm,
          secondaryPsm,
          isLikelySingleWord,
        });
      } catch {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = dataUrl;
  });
}

/**
 * Scores an OCR candidate by combining Tesseract's word confidence with the ratio of
 * real meaningful script characters vs noisy OCR artifacts (pipes, stray symbols, underscores).
 */
function scoreOcrCandidate(text: string, confidence: number): number {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return -1;

  const meaningfulMatches =
    compact.match(/[A-Za-z0-9\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g) ||
    [];
  const meaningfulRatio = meaningfulMatches.length / compact.length;

  // Strongly penalize pure symbol noise like "| _ ~ ="
  if (meaningfulMatches.length === 0) return -1;

  // Mild length bonus so a full cleanly read phrase beats a truncated 1-letter hallucination
  const lengthFactor = Math.min(1, 0.72 + Math.min(meaningfulMatches.length, 10) * 0.028);
  return confidence * (0.45 + 0.55 * meaningfulRatio) * lengthFactor;
}

export interface FreeOcrResult {
  text: string;
  confidence: number;
  langSpecUsed: string;
}

/**
 * 100% Free High-Accuracy On-Device OCR via Tesseract.js (0 AI credits, 0 BYOK quota).
 * Uses native-DPI lossless input, dark-mode inversion, ink auto-trim, unsharp sharpening,
 * Otsu adaptive binarization, and multi-pass PSM best-score selection.
 */
export async function runFreeClientOcr(
  imageDataUrl: string,
  langHint: FreeOcrLangHint
): Promise<FreeOcrResult> {
  const langSpec = mapHintToTesseractLang(langHint);
  const variants = await preprocessImageForOcrVariants(imageDataUrl);
  const worker = await getTesseractWorker(langSpec);

  const runPass = async (
    imgUrl: string,
    psm: PSM
  ): Promise<{ text: string; confidence: number; score: number }> => {
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: '1',
    });
    const res = await worker.recognize(imgUrl);
    const raw = res?.data?.text || '';
    const cleaned = formatExtractedSnipText(raw);
    const conf = typeof res?.data?.confidence === 'number' ? res.data.confidence : 0;
    return {
      text: cleaned,
      confidence: conf,
      score: scoreOcrCandidate(cleaned, conf),
    };
  };

  // Pass 1: Sharpened soft-contrast grayscale with geometry-matched PSM (fastest & best on clean screens/PDFs)
  let best = await runPass(variants.sharpenedGrayUrl, variants.primaryPsm);

  // Fast exit when Pass 1 is already razor-sharp & high-confidence
  if (best.confidence >= 82 && best.text.length >= 2 && best.score >= 70) {
    return {
      text: best.text,
      confidence: best.confidence,
      langSpecUsed: langSpec,
    };
  }

  // Pass 2: Otsu adaptive B&W (rescues tinted backgrounds, highlights, low-contrast scans)
  const pass2 = await runPass(variants.otsuBwUrl, variants.primaryPsm);
  if (pass2.score > best.score) {
    best = pass2;
  }

  // Pass 3: Secondary PSM fallback (e.g. SINGLE_WORD for tiny isolated words or SINGLE_BLOCK vs SINGLE_LINE)
  if (best.confidence < 72 || !best.text) {
    const pass3 = await runPass(
      pass2.score >= best.score ? variants.otsuBwUrl : variants.sharpenedGrayUrl,
      variants.secondaryPsm
    );
    if (pass3.score > best.score) {
      best = pass3;
    }
  }

  return {
    text: best.text,
    confidence: best.confidence,
    langSpecUsed: langSpec,
  };
}
