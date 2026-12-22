import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkCheck,
  Check,
  Copy,
  Crop,
  Eye,
  EyeOff,
  Key,
  Lasso,
  Loader2,
  RefreshCw,
  ScanText,
  Sparkles,
  SquareDashed,
  Volume2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { SnipCaptureResult, SnipShapeMode } from '../../utils/screenSnipCapture';
import { FreeOcrLangHint, runFreeClientOcr } from '../../utils/freeSnipOcr';
import { formatExtractedSnipText } from '../../utils/snipTextFormatter';
import {
  addTranslatorHistory,
  isPhraseSaved,
  toggleSavedPhrase,
  translateBasic,
  translateDeepAi,
  translateImageAi,
  TranslatorAiError,
} from '../../services/translatorService';
import {
  DeepTranslateResponse,
  ImageTranslateResponse,
  TRANSLATOR_LANG_MAP,
  TRANSLATOR_LANGUAGES,
  TranslatorLang,
  VocabBreakdownItem,
} from '../../types/translator';
import { playTranslatorTTS } from '../../utils/audio';
import { VocabBreakdownCard } from '../translator/VocabBreakdownCard';
import { ByokQuotaFallbackModal, QuotaFallbackReason } from '../ByokQuotaFallbackModal';
import { openLoginModal } from '../../services/authHeaders';
import {
  getByokQuotaStatus,
  syncByokDailyUsageWithFirestore,
} from '../../services/byokService';
import { getTotalCredits, loadUserSubscription } from '../../services/subscriptionService';
import { auth } from '../../firebase';

interface ScreenSnipPopupProps {
  capture: SnipCaptureResult;
  activeAppLang: 'EN' | 'CN' | 'TH';
  currentShapeMode: SnipShapeMode;
  onChangeShapeMode: (mode: SnipShapeMode) => void;
  onClose: () => void;
  onResnip: (nextShape?: SnipShapeMode) => void;
}

const FREE_OCR_LANG_OPTIONS: Array<{ code: FreeOcrLangHint; label: string }> = [
  { code: 'EN', label: 'อังกฤษ (EN)' },
  { code: 'CN', label: 'จีน (CN)' },
  { code: 'TH', label: 'ไทย (TH)' },
  { code: 'JP', label: 'ญี่ปุ่น (JP)' },
  { code: 'KR', label: 'เกาหลี (KR)' },
];

function guessLangFromText(text: string): TranslatorLang {
  const sample = text.trim();
  if (!sample) return 'EN';
  if (/[\u0e00-\u0e7f]/.test(sample)) return 'TH';
  if (/[\u3040-\u30ff]/.test(sample)) return 'JP';
  if (/[\uac00-\ud7af]/.test(sample)) return 'KR';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'CN';
  return 'EN';
}

function isReadingUsefulForLang(
  reading: string | undefined,
  lang: TranslatorLang,
  rawText: string
): boolean {
  const clean = (reading || '').trim();
  if (!clean) return false;
  if (lang === 'TH') return false;
  if (clean.toLowerCase() === rawText.trim().toLowerCase()) return false;
  return true;
}

function getReadingLabelForLang(lang: TranslatorLang): string {
  switch (lang) {
    case 'CN':
      return 'พินอิน (Pinyin)';
    case 'EN':
      return 'สัทอักษร (Phonetics / IPA)';
    case 'JP':
      return 'คำอ่านโรมาจิ (Romaji)';
    case 'KR':
      return 'คำอ่านโรมัน (Romanization)';
    default:
      return 'คำอ่าน';
  }
}

export const ScreenSnipPopup: React.FC<ScreenSnipPopupProps> = ({
  capture,
  activeAppLang,
  currentShapeMode,
  onChangeShapeMode,
  onClose,
  onResnip,
}) => {
  const fallbackForeignLang: TranslatorLang = activeAppLang === 'CN' ? 'CN' : 'EN';
  const initialOcrHint: FreeOcrLangHint =
    activeAppLang === 'CN' ? 'CN' : activeAppLang === 'TH' ? 'TH' : 'EN';

  const initialGuessedSource = useMemo(
    () => (capture.extractedText ? guessLangFromText(capture.extractedText) : fallbackForeignLang),
    [capture.extractedText, fallbackForeignLang]
  );

  const [ocrLangHint, setOcrLangHint] = useState<FreeOcrLangHint>(initialOcrHint);
  const [editableText, setEditableText] = useState<string>(capture.extractedText || '');
  const [detectedSourceLang, setDetectedSourceLang] = useState<TranslatorLang>(initialGuessedSource);
  const [targetLang, setTargetLang] = useState<TranslatorLang>(
    initialGuessedSource === 'TH' ? fallbackForeignLang : 'TH'
  );

  const [translatedText, setTranslatedText] = useState<string>('');
  const [sourceReading, setSourceReading] = useState<string>('');
  const [targetReading, setTargetReading] = useState<string>('');
  const [thaiPhonetic, setThaiPhonetic] = useState<string>('');
  const [noteTh, setNoteTh] = useState<string>('');
  const [deepResult, setDeepResult] = useState<DeepTranslateResponse | null>(null);
  const [ocrResult, setOcrResult] = useState<ImageTranslateResponse | null>(null);
  const [vocabList, setVocabList] = useState<VocabBreakdownItem[]>([]);

  const [isRunningFreeOcr, setIsRunningFreeOcr] = useState(false);
  const [freeOcrFailedMsg, setFreeOcrFailedMsg] = useState<string | null>(null);
  const [isLoadingBasic, setIsLoadingBasic] = useState(false);
  const [isLoadingAi, setIsLoadingAi] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedReading, setCopiedReading] = useState(false);
  const [showEnglishPhonetics, setShowEnglishPhonetics] = useState(false);
  const [showTargetEnglishPhonetics, setShowTargetEnglishPhonetics] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const [isSaved, setIsSaved] = useState(false);
  const [showUnsavedGuard, setShowUnsavedGuard] = useState(false);
  const [pendingActionAfterGuard, setPendingActionAfterGuard] = useState<'close' | 'resnip'>(
    'close'
  );

  const [fallbackModalOpen, setFallbackModalOpen] = useState(false);
  const [fallbackReason, setFallbackReason] =
    useState<QuotaFallbackReason>('no_byok_credit_confirm');
  const [pendingAiKind, setPendingAiKind] = useState<'deep' | 'ocr' | null>(null);

  // Live BYOK quota snapshot (exact parity with Translator page: shared 'translate_ai' pool)
  const [aiQuota, setAiQuota] = useState(() => getByokQuotaStatus('translate_ai'));

  const hasAutoRunRef = useRef(false);

  const refreshAiQuota = useCallback(() => {
    setAiQuota(getByokQuotaStatus('translate_ai'));
  }, []);

  useEffect(() => {
    syncByokDailyUsageWithFirestore().then(refreshAiQuota).catch(() => {});
    window.addEventListener('byok_key_updated', refreshAiQuota);
    window.addEventListener('byok_quota_updated', refreshAiQuota);
    return () => {
      window.removeEventListener('byok_key_updated', refreshAiQuota);
      window.removeEventListener('byok_quota_updated', refreshAiQuota);
    };
  }, [refreshAiQuota]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const hasUnsavedResult = useMemo(() => {
    return Boolean(translatedText.trim().length > 0 && !isSaved);
  }, [translatedText, isSaved]);

  // 100% Free Basic Translation (/api/translate/basic — 0 credits, 0 BYOK quota)
  const runBasicTranslate = useCallback(
    async (textToTranslate: string, overrideTarget?: TranslatorLang) => {
      const clean = textToTranslate.trim();
      if (!clean) {
        setErrorMsg('กรุณาพิมพ์หรือวางข้อความที่ต้องการแปลก่อนครับ');
        return;
      }

      setIsLoadingBasic(true);
      setErrorMsg(null);
      setDeepResult(null);
      setShowEnglishPhonetics(false);
      setShowTargetEnglishPhonetics(false);

      try {
        const guessed = guessLangFromText(clean);
        let desiredTarget = overrideTarget || targetLang;
        if (!overrideTarget && guessed === 'TH' && desiredTarget === 'TH') {
          desiredTarget = fallbackForeignLang;
          setTargetLang(desiredTarget);
        }

        const res = await translateBasic({
          text: clean,
          sourceLang: 'AUTO',
          targetLang: desiredTarget,
        });

        let finalRes = res;
        let finalTarget = desiredTarget;

        if (res.detectedSourceLang === desiredTarget) {
          finalTarget = desiredTarget === 'TH' ? fallbackForeignLang : 'TH';
          setTargetLang(finalTarget);
          finalRes = await translateBasic({
            text: clean,
            sourceLang: res.detectedSourceLang,
            targetLang: finalTarget,
          });
        }

        const srcLang = finalRes.detectedSourceLang;
        const normalizedSrc =
          typeof finalRes.normalizedSourceText === 'string' && finalRes.normalizedSourceText.trim()
            ? finalRes.normalizedSourceText.trim()
            : clean;

        if (normalizedSrc !== clean) {
          setEditableText(normalizedSrc);
        }

        setDetectedSourceLang(srcLang);
        setTranslatedText(finalRes.translatedText || '');

        const cleanSrcReading =
          (srcLang === 'EN' || srcLang === 'CN' || srcLang === 'JP' || srcLang === 'KR') &&
          isReadingUsefulForLang(finalRes.sourceReading, srcLang, normalizedSrc)
            ? String(finalRes.sourceReading || '').trim()
            : '';
        const cleanTargetReading =
          (finalTarget === 'EN' ||
            finalTarget === 'CN' ||
            finalTarget === 'JP' ||
            finalTarget === 'KR') &&
          isReadingUsefulForLang(finalRes.reading, finalTarget, finalRes.translatedText || '')
            ? String(finalRes.reading || '').trim()
            : '';

        setSourceReading(cleanSrcReading);
        setTargetReading(cleanTargetReading);
        setThaiPhonetic('');
        setNoteTh('');
        setVocabList([]);
        setIsSaved(
          isPhraseSaved(srcLang, finalTarget, normalizedSrc, finalRes.translatedText || '')
        );
      } catch (err: any) {
        setErrorMsg(err?.message || 'ไม่สามารถแปลข้อความได้ในขณะนี้');
      } finally {
        setIsLoadingBasic(false);
      }
    },
    [fallbackForeignLang, targetLang]
  );

  // 100% Free On-Device OCR (Tesseract.js) -> immediately followed by Free Basic Translate!
  const runFreeOcrThenTranslate = useCallback(
    async (hint: FreeOcrLangHint) => {
      if (!capture.imagePreviewUrl) return;
      setIsRunningFreeOcr(true);
      setFreeOcrFailedMsg(null);
      setErrorMsg(null);
      try {
        const res = await runFreeClientOcr(capture.imagePreviewUrl, hint);
        if (res.text && res.text.trim().length > 0) {
          setEditableText(res.text.trim());
          setIsRunningFreeOcr(false);
          await runBasicTranslate(res.text.trim());
          return;
        }
        setFreeOcrFailedMsg(
          'ระบบสแกนฟรีอ่านข้อความจากภาพนี้ยังไม่ชัดเจน (อาจเป็นตัวอักษรขนาดเล็กหรือฟอนต์พิเศษ) — คุณสามารถเปลี่ยนภาษาสแกน ลองวาดกรอบให้ชิดคำมากขึ้น หรือกดปุ่ม "อ่านภาพด้วย AI" ด้านขวาได้ครับ'
        );
      } catch {
        setFreeOcrFailedMsg(
          'ไม่สามารถสแกนข้อความแบบฟรีจากภาพนี้ได้ชั่วคราว — ลองพิมพ์คำเองหรือกดปุ่ม "อ่านภาพด้วย AI" ได้ครับ'
        );
      } finally {
        setIsRunningFreeOcr(false);
      }
    },
    [capture.imagePreviewUrl, runBasicTranslate]
  );

  const handleAiError = useCallback(
    async (err: unknown, kind: 'deep' | 'ocr', paidWithCredits: boolean) => {
      refreshAiQuota();
      if (err instanceof TranslatorAiError) {
        if (err.authRequired) {
          openLoginModal();
          setErrorMsg(err.message);
          return;
        }
        if (!paidWithCredits && err.serviceUnavailable) {
          setPendingAiKind(kind);
          setFallbackReason('byok_google_503');
          setFallbackModalOpen(true);
          return;
        }
        if (!paidWithCredits && (err.byokQuotaExhausted || err.byokInvalidKey)) {
          setPendingAiKind(kind);
          setFallbackReason('byok_google_429');
          setFallbackModalOpen(true);
          return;
        }
        if (!paidWithCredits && err.byokRequired) {
          const sub = await loadUserSubscription();
          setPendingAiKind(kind);
          setFallbackReason(
            getTotalCredits(sub) >= 1 ? 'no_byok_credit_confirm' : 'insufficient_credits'
          );
          setFallbackModalOpen(true);
          return;
        }
        if (err.insufficientCredits) {
          setPendingAiKind(kind);
          setFallbackReason('insufficient_credits');
          setFallbackModalOpen(true);
          return;
        }
        setErrorMsg(err.message);
        return;
      }
      setErrorMsg((err as Error)?.message || 'ไม่สามารถประมวลผลด้วย AI ได้ในขณะนี้');
    },
    [refreshAiQuota]
  );

  const executeDeepAi = useCallback(
    async (paidWithCredits: boolean) => {
      const clean = editableText.trim();
      if (!clean) {
        setErrorMsg('กรุณากรอกข้อความก่อนวิเคราะห์ด้วย AI ครับ');
        return;
      }

      setIsLoadingAi(true);
      setErrorMsg(null);
      try {
        const res = await translateDeepAi({
          text: clean,
          sourceLang: 'AUTO',
          targetLang,
          tone: 'polite',
          paidWithCredits,
        });
        setDeepResult(res);
        setDetectedSourceLang(res.detectedSourceLang);
        setTranslatedText(res.translatedText || '');

        if (targetLang === 'TH') {
          setSourceReading(
            isReadingUsefulForLang(res.reading, res.detectedSourceLang, clean)
              ? String(res.reading || '').trim()
              : ''
          );
          setTargetReading('');
        } else {
          setSourceReading('');
          setTargetReading(
            isReadingUsefulForLang(res.reading, targetLang, res.translatedText || '')
              ? String(res.reading || '').trim()
              : ''
          );
        }
        setThaiPhonetic(res.thaiPhonetic || '');
        setNoteTh(res.toneNoteTh || '');
        setVocabList(res.breakdown || []);
        setIsSaved(
          isPhraseSaved(res.detectedSourceLang, targetLang, clean, res.translatedText || '')
        );
        refreshAiQuota();
        if (paidWithCredits) {
          showToast('วิเคราะห์ด้วย AI สำเร็จ (-1 เครดิต)');
        }
      } catch (err) {
        await handleAiError(err, 'deep', paidWithCredits);
      } finally {
        setIsLoadingAi(false);
      }
    },
    [editableText, handleAiError, refreshAiQuota, showToast, targetLang]
  );

  const executeImageOcrAi = useCallback(
    async (paidWithCredits: boolean) => {
      if (!capture.imageBase64) {
        setErrorMsg('ไม่พบภาพสำหรับสแกน OCR ในกรอบที่เลือก');
        return;
      }
      setIsLoadingAi(true);
      setErrorMsg(null);
      setFreeOcrFailedMsg(null);
      try {
        const res = await translateImageAi({
          imageBase64: capture.imageBase64,
          mimeType: 'image/jpeg',
          targetLang,
          imageContext: 'document',
          paidWithCredits,
        });
        setOcrResult(res);
        const extracted = (res.extractedText || '').trim();
        if (extracted) {
          setEditableText(extracted);
        }
        setDetectedSourceLang(res.detectedSourceLang);
        setTranslatedText(res.translatedSummary || '');
        const cleanReadings =
          res.items
            ?.map((it) => it.reading)
            .filter((r): r is string => Boolean(r && r.trim()))
            .join(' · ') || '';
        setSourceReading(res.detectedSourceLang !== 'TH' ? cleanReadings : '');
        setTargetReading('');
        setThaiPhonetic('');
        setNoteTh(res.culturalNoteTh || '');
        setVocabList(res.keyVocab || []);
        setIsSaved(
          isPhraseSaved(
            res.detectedSourceLang,
            targetLang,
            extracted || editableText,
            res.translatedSummary || ''
          )
        );
        refreshAiQuota();
        if (paidWithCredits) {
          showToast('อ่านและแปลจากภาพด้วย AI สำเร็จ (-1 เครดิต)');
        }
      } catch (err) {
        await handleAiError(err, 'ocr', paidWithCredits);
      } finally {
        setIsLoadingAi(false);
      }
    },
    [capture.imageBase64, editableText, handleAiError, refreshAiQuota, showToast, targetLang]
  );

  // Unified BYOK / Credits gate — IDENTICAL to Translator page (TextTranslatePanel & PhotoTranslatePanel)
  const requestAiAction = useCallback(
    async (kind: 'deep' | 'ocr') => {
      if (kind === 'deep' && !editableText.trim()) {
        setErrorMsg('กรุณากรอกข้อความก่อนวิเคราะห์ด้วย AI ครับ');
        return;
      }
      if (kind === 'ocr' && !capture.imageBase64) {
        setErrorMsg('ไม่พบภาพสำหรับสแกน OCR ในพื้นที่ที่เลือกครับ');
        return;
      }

      if (!auth.currentUser?.uid) {
        openLoginModal();
        setErrorMsg('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานโหมด AI (แปลพื้นฐานยังใช้ฟรีได้ทันทีครับ)');
        return;
      }

      await syncByokDailyUsageWithFirestore().catch(() => {});
      const quota = getByokQuotaStatus('translate_ai');
      setAiQuota(quota);

      if (quota.hasKey && quota.canUseFree) {
        if (kind === 'deep') await executeDeepAi(false);
        else await executeImageOcrAi(false);
        return;
      }

      setPendingAiKind(kind);
      if (quota.hasKey && !quota.canUseFree) {
        setFallbackReason('byok_daily_exhausted');
        setFallbackModalOpen(true);
        return;
      }

      const sub = await loadUserSubscription();
      setFallbackReason(
        getTotalCredits(sub) >= 1 ? 'no_byok_credit_confirm' : 'insufficient_credits'
      );
      setFallbackModalOpen(true);
    },
    [capture.imageBase64, editableText, executeDeepAi, executeImageOcrAi]
  );

  // AUTO-RUN: ALWAYS FREE FIRST! Never auto-spend AI quota or credits!
  useEffect(() => {
    if (hasAutoRunRef.current) return;
    hasAutoRunRef.current = true;

    if (capture.mode === 'dom_text' && capture.extractedText.trim()) {
      void runBasicTranslate(capture.extractedText);
    } else if (capture.mode === 'image_ocr' && capture.imagePreviewUrl) {
      void runFreeOcrThenTranslate(initialOcrHint);
    }
  }, [capture, initialOcrHint, runBasicTranslate, runFreeOcrThenTranslate]);

  const handleSaveTranslation = useCallback((): boolean => {
    const cleanSource = editableText.trim();
    const cleanTarget = translatedText.trim();
    if (!cleanSource || !cleanTarget) return false;

    const savedReading = sourceReading || targetReading || undefined;

    addTranslatorHistory({
      sourceLang: detectedSourceLang,
      targetLang,
      sourceText: cleanSource,
      translatedText: cleanTarget,
      reading: savedReading,
      thaiPhonetic: thaiPhonetic || undefined,
      tone: 'polite',
      isAiDeep: Boolean(deepResult || ocrResult),
    });

    if (!isPhraseSaved(detectedSourceLang, targetLang, cleanSource, cleanTarget)) {
      toggleSavedPhrase({
        sourceLang: detectedSourceLang,
        targetLang,
        sourceText: cleanSource,
        translatedText: cleanTarget,
        reading: savedReading,
        thaiPhonetic: thaiPhonetic || undefined,
        noteTh: noteTh || 'บันทึกจากการวาดกรอบแปลหน้าจอ',
      });
    }

    setIsSaved(true);
    showToast('บันทึกคำแปลลงประวัติและคลังโปรดแล้ว');
    return true;
  }, [
    deepResult,
    detectedSourceLang,
    editableText,
    noteTh,
    ocrResult,
    showToast,
    sourceReading,
    targetLang,
    targetReading,
    thaiPhonetic,
    translatedText,
  ]);

  const requestExit = useCallback(
    (action: 'close' | 'resnip') => {
      if (hasUnsavedResult) {
        setPendingActionAfterGuard(action);
        setShowUnsavedGuard(true);
        return;
      }
      if (action === 'resnip') {
        onResnip();
      } else {
        onClose();
      }
    },
    [hasUnsavedResult, onClose, onResnip]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (fallbackModalOpen) return;
      e.preventDefault();
      if (showUnsavedGuard) {
        setShowUnsavedGuard(false);
      } else {
        requestExit('close');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fallbackModalOpen, requestExit, showUnsavedGuard]);

  const handleSpeak = (text: string, lang: TranslatorLang, id: string) => {
    if (!text.trim()) return;
    setSpeakingId(id);
    playTranslatorTTS(text, lang, {
      onEnd: () => setSpeakingId((prev) => (prev === id ? null : prev)),
    });
  };

  const handleCopyTranslation = async () => {
    if (!translatedText.trim()) return;
    try {
      await navigator.clipboard.writeText(translatedText.trim());
      setCopied(true);
      showToast('คัดลอกคำแปลแล้ว');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('ไม่สามารถคัดลอกข้อความได้');
    }
  };

  const handleCopyReading = async () => {
    const readingVal = sourceReading.trim();
    if (!readingVal) return;
    try {
      await navigator.clipboard.writeText(readingVal);
      setCopiedReading(true);
      showToast('คัดลอกคำอ่านแล้ว');
      window.setTimeout(() => setCopiedReading(false), 1800);
    } catch {
      showToast('ไม่สามารถคัดลอกคำอ่านได้');
    }
  };

  const handleOrganizeSourceText = () => {
    const cleaned = formatExtractedSnipText(editableText);
    if (!cleaned) return;
    setEditableText(cleaned);
    setIsSaved(false);
    void runBasicTranslate(cleaned);
    showToast('จัดระเบียบการเว้นวรรคข้อความแล้ว');
  };

  const sourceMeta = TRANSLATOR_LANG_MAP[detectedSourceLang] || TRANSLATOR_LANG_MAP.EN;
  const targetMeta = TRANSLATOR_LANG_MAP[targetLang] || TRANSLATOR_LANG_MAP.TH;
  const isAiResultActive = Boolean(deepResult || ocrResult);

  return (
    <div
      data-snip-ui="true"
      className="fixed inset-0 z-[1000020] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          requestExit('close');
        }
      }}
    >
      <div className="relative w-full sm:max-w-xl max-h-[88vh] bg-white sm:rounded-3xl rounded-t-3xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        {/* Clean Header */}
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2 bg-white shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ScanText size={18} className="text-sky-600 shrink-0" />
              <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                {capture.shapeMode === 'lasso' ? 'แปลจากวงที่เลือก' : 'แปลจากกรอบที่เลือก'}
              </h2>
              <span
                className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md border shrink-0 ${
                  isAiResultActive
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                }`}
              >
                {isAiResultActive ? 'โหมด AI' : 'ฟรี 0 เครดิต'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {sourceMeta.labelTh} → {targetMeta.labelTh} · {capture.capturedSourceLabel}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => requestExit('resnip')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer min-h-[38px]"
            >
              {currentShapeMode === 'lasso' ? <Lasso size={14} /> : <Crop size={14} />}
              <span className="hidden sm:inline">เลือกใหม่</span>
            </button>

            <button
              type="button"
              onClick={handleSaveTranslation}
              disabled={!translatedText.trim()}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer min-h-[38px] disabled:opacity-40 disabled:cursor-not-allowed ${
                isSaved
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-sky-600 hover:bg-sky-700 text-white'
              }`}
            >
              {isSaved ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
              <span>{isSaved ? 'บันทึกแล้ว' : 'บันทึก'}</span>
            </button>

            <button
              type="button"
              onClick={() => requestExit('close')}
              aria-label="ปิดหน้าต่างแปลหน้าจอ"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer min-h-[38px] min-w-[38px] flex items-center justify-center"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Toast Banner */}
        {toastMsg && (
          <div className="px-5 py-2 bg-emerald-50 border-b border-emerald-100 text-emerald-800 text-xs font-semibold flex items-center gap-2 shrink-0">
            <Check size={14} className="shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {/* Calm, Airy Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Quick Shape Mode Switcher for next resnip */}
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-slate-100 border border-slate-200/80">
              <button
                type="button"
                onClick={() => onChangeShapeMode('rect')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  currentShapeMode === 'rect'
                    ? 'bg-white text-sky-700 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <SquareDashed size={12} />
                <span>ครอบสี่เหลี่ยม</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeShapeMode('lasso')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  currentShapeMode === 'lasso'
                    ? 'bg-white text-sky-700 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Lasso size={12} />
                <span>วงอิสระ</span>
              </button>
            </div>

            {/* Live AI Quota Status Badge (Exact parity with Translator page) */}
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
              {aiQuota.hasKey ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800">
                  <Key size={11} />
                  <span>
                    AI ฟรี BYOK: {aiQuota.remaining}/{aiQuota.limit}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-200 text-slate-600">
                  <Zap size={11} className="text-amber-500" />
                  <span>AI ใช้ 1 เครดิต (แปลปกติฟรี)</span>
                </span>
              )}
            </div>
          </div>

          {/* YouTube Blocked Friendly Explanation */}
          {capture.mode === 'youtube_blocked' && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/75 p-4 flex items-start gap-2.5">
              <AlertTriangle size={17} className="text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-bold text-amber-950">
                  ไม่สามารถจับข้อความที่ฝังในกรอบวิดีโอ YouTube โดยตรงได้
                </p>
                <p className="text-xs text-amber-800 leading-relaxed">
                  คุณสามารถวาดกรอบหรือวงที่ซับไตเติล บทพูด หรือเอกสารด้านนอกวิดีโอได้ตามปกติ หรือพิมพ์ข้อความลงในช่องด้านล่างเพื่อแปลฟรีได้ทันทีครับ
                </p>
              </div>
            </div>
          )}

          {/* Empty Selection Hint */}
          {capture.mode === 'empty' && !translatedText && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 leading-relaxed">
              ไม่พบข้อความหรือภาพที่อ่านได้ในพื้นที่ที่เลือก — ลองกด <strong>เลือกใหม่</strong> ให้คลุมคำชัดเจนขึ้น หรือพิมพ์คำที่ต้องการแปลลงด้านล่างได้เลยครับ
            </div>
          )}

          {/* Cropped Image Preview + Free OCR Re-scan & Optional AI OCR (never auto-charged!) */}
          {capture.imagePreviewUrl && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={capture.imagePreviewUrl}
                    alt="ภาพบริเวณที่เลือก"
                    className="h-14 max-w-[130px] object-contain rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800">ภาพจากพื้นที่ที่เลือก</div>
                    <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                      {isRunningFreeOcr
                        ? 'กำลังสแกนตัวอักษรแบบฟรีบนอุปกรณ์ (0 เครดิต)...'
                        : 'สแกนข้อความด้วยระบบฟรีแล้ว — หากฟอนต์อ่านยาก กดอ่านภาพด้วย AI ได้'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isLoadingAi || isRunningFreeOcr}
                  onClick={() => void requestAiAction('ocr')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-bold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {isLoadingAi ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <span>อ่านภาพ AI</span>
                </button>
              </div>

              {/* Free OCR Language Selector + Free Re-scan */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
                  <span className="font-semibold">ภาษาสแกนฟรี:</span>
                  <select
                    value={ocrLangHint}
                    onChange={(e) => {
                      const nextHint = e.target.value as FreeOcrLangHint;
                      setOcrLangHint(nextHint);
                      void runFreeOcrThenTranslate(nextHint);
                    }}
                    disabled={isRunningFreeOcr}
                    className="text-[11px] font-bold text-slate-700 bg-white border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-sky-500 cursor-pointer"
                  >
                    {FREE_OCR_LANG_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={isRunningFreeOcr}
                  onClick={() => void runFreeOcrThenTranslate(ocrLangHint)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isRunningFreeOcr ? (
                    <Loader2 size={12} className="animate-spin text-sky-600" />
                  ) : (
                    <RefreshCw size={12} />
                  )}
                  <span>สแกนข้อความใหม่ (ฟรี)</span>
                </button>
              </div>

              {freeOcrFailedMsg && (
                <div className="rounded-xl bg-amber-50 border border-amber-200/80 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
                  {freeOcrFailedMsg}
                </div>
              )}
            </div>
          )}

          {/* SECTION 1: Source Reading Box (ABOVE extracted text) + Editable Source Text */}
          <div className="space-y-2.5">
            {/* Dedicated Free Reading Box directly ABOVE extracted source text:
                - Chinese (CN) / JP / KR: ALWAYS shown immediately (Pinyin / Romaji / Romanization)
                - English (EN): Hidden by default behind a clean on-demand "ดู Phonetics" button */}
            {detectedSourceLang === 'EN' ? (
              (sourceReading || (targetLang === 'TH' && thaiPhonetic)) && (
                <div className="space-y-2">
                  {!showEnglishPhonetics ? (
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowEnglishPhonetics(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Eye size={13} />
                        <span>ดู Phonetics (คำอ่านภาษาอังกฤษ)</span>
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-indigo-800">
                          คำอ่าน · {getReadingLabelForLang('EN')}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {sourceReading && (
                            <button
                              type="button"
                              onClick={handleCopyReading}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/90 border border-indigo-200/80 text-indigo-700 hover:bg-indigo-100/70 text-[11px] font-semibold transition-colors cursor-pointer"
                            >
                              {copiedReading ? (
                                <Check size={11} className="text-emerald-600" />
                              ) : (
                                <Copy size={11} />
                              )}
                              <span>{copiedReading ? 'คัดลอกแล้ว' : 'คัดลอก'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setShowEnglishPhonetics(false)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/90 border border-slate-200 text-slate-600 hover:text-slate-900 text-[11px] font-semibold transition-colors cursor-pointer"
                          >
                            <EyeOff size={11} />
                            <span>ซ่อน</span>
                          </button>
                        </div>
                      </div>
                      {sourceReading && (
                        <div className="font-mono text-[13px] font-semibold text-indigo-950 leading-relaxed break-words select-text">
                          {sourceReading}
                        </div>
                      )}
                      {targetLang === 'TH' && thaiPhonetic && (
                        <div className="text-xs text-slate-600 leading-relaxed break-words pt-0.5 border-t border-indigo-200/50">
                          ออกเสียงไทย: {thaiPhonetic}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            ) : (
              (sourceReading ||
                (targetLang === 'TH' && thaiPhonetic) ||
                ((isLoadingBasic || isRunningFreeOcr) &&
                  editableText.trim().length > 0 &&
                  detectedSourceLang !== 'TH')) && (
                <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-indigo-800">
                      คำอ่าน · {getReadingLabelForLang(detectedSourceLang)}
                    </span>
                    {sourceReading && (
                      <button
                        type="button"
                        onClick={handleCopyReading}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/90 border border-indigo-200/80 text-indigo-700 hover:bg-indigo-100/70 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        {copiedReading ? (
                          <Check size={11} className="text-emerald-600" />
                        ) : (
                          <Copy size={11} />
                        )}
                        <span>{copiedReading ? 'คัดลอกแล้ว' : 'คัดลอกคำอ่าน'}</span>
                      </button>
                    )}
                  </div>

                  {sourceReading ? (
                    <div className="text-sm font-semibold text-indigo-950 leading-relaxed break-words select-text">
                      {sourceReading}
                    </div>
                  ) : isLoadingBasic || isRunningFreeOcr ? (
                    <div className="flex items-center gap-1.5 text-xs text-indigo-600 py-0.5">
                      <Loader2 size={12} className="animate-spin" />
                      <span>กำลังสร้างคำอ่าน (ฟรี)...</span>
                    </div>
                  ) : null}

                  {targetLang === 'TH' && thaiPhonetic && (
                    <div className="text-xs text-slate-600 leading-relaxed break-words pt-0.5 border-t border-indigo-200/50">
                      ออกเสียงไทย: {thaiPhonetic}
                    </div>
                  )}
                </div>
              )
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label htmlFor="snip-editable-source" className="text-xs font-bold text-slate-600">
                ข้อความต้นฉบับ (แก้ไขได้)
              </label>
              <div className="flex items-center gap-1.5 flex-wrap">
                {editableText.trim() && (
                  <>
                    <button
                      type="button"
                      onClick={handleOrganizeSourceText}
                      disabled={isLoadingBasic || isRunningFreeOcr}
                      title="จัดระเบียบเว้นวรรคและคำที่ถูกตัดบรรทัด (ฟรี)"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-sky-300 hover:text-sky-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <Wand2 size={12} />
                      <span>จัดระเบียบคำ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSpeak(editableText, detectedSourceLang, 'source')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                        speakingId === 'source'
                          ? 'bg-sky-600 text-white border-sky-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:border-sky-300 hover:text-sky-700'
                      }`}
                    >
                      <Volume2 size={13} />
                      <span>ฟังเสียง</span>
                    </button>
                  </>
                )}
                <select
                  aria-label="เลือกภาษาปลายทาง"
                  value={targetLang}
                  onChange={(e) => {
                    const nextLang = e.target.value as TranslatorLang;
                    setTargetLang(nextLang);
                    setIsSaved(false);
                    if (editableText.trim()) {
                      void runBasicTranslate(editableText, nextLang);
                    }
                  }}
                  className="text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-sky-500 cursor-pointer"
                >
                  {TRANSLATOR_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      แปลเป็น {l.labelTh}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <textarea
              id="snip-editable-source"
              rows={2}
              value={editableText}
              onChange={(e) => {
                setEditableText(e.target.value);
                setIsSaved(false);
              }}
              placeholder={
                isRunningFreeOcr
                  ? 'กำลังอ่านข้อความจากภาพแบบฟรี...'
                  : 'พิมพ์หรือแก้ไขคำศัพท์ / ประโยคที่ต้องการแปล...'
              }
              className="w-full rounded-2xl border border-slate-200 bg-slate-50/50 focus:bg-white focus:border-sky-500 focus:outline-none px-4 py-3 text-[15px] text-slate-900 font-semibold leading-relaxed resize-y"
            />

            {/* Action Row: Free Basic Translate FIRST + Optional Deep AI (BYOK / 1 Credit) */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={isLoadingBasic || isRunningFreeOcr || !editableText.trim()}
                onClick={() => void runBasicTranslate(editableText)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-45 min-h-[38px]"
              >
                {isLoadingBasic ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <RefreshCw size={14} />
                )}
                <span>แปลใหม่ (ฟรี)</span>
              </button>

              <button
                type="button"
                disabled={isLoadingAi || isRunningFreeOcr || !editableText.trim()}
                onClick={() => void requestAiAction('deep')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800 text-xs font-bold transition-colors cursor-pointer disabled:opacity-45 min-h-[38px]"
              >
                {isLoadingAi ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Sparkles size={14} />
                )}
                <span>เจาะลึกคำอ่าน &amp; คำศัพท์ (AI)</span>
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
              {errorMsg}
            </div>
          )}

          {/* SECTION 2: Clean Translation Result */}
          <div className="rounded-2xl border border-sky-200/80 bg-sky-50/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-sky-900">
                คำแปล ({targetMeta.labelTh})
              </span>
              {translatedText.trim() && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleSpeak(translatedText, targetLang, 'target')}
                    className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                      speakingId === 'target'
                        ? 'bg-sky-600 text-white border-sky-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:text-sky-700'
                    }`}
                    aria-label="ฟังเสียงคำแปล"
                  >
                    <Volume2 size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyTranslation}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:text-sky-700 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <Check size={13} className="text-emerald-600" />
                    ) : (
                      <Copy size={13} />
                    )}
                    <span>{copied ? 'คัดลอกแล้ว' : 'คัดลอก'}</span>
                  </button>
                </div>
              )}
            </div>

            {isRunningFreeOcr || isLoadingBasic || isLoadingAi ? (
              <div className="py-5 flex items-center justify-center gap-2 text-sm text-slate-600 font-medium">
                <Loader2 size={17} className="animate-spin text-sky-600" />
                <span>
                  {isRunningFreeOcr
                    ? 'กำลังสแกนข้อความจากภาพ (ฟรี 0 เครดิต)...'
                    : isLoadingAi
                    ? 'AI กำลังวิเคราะห์คำศัพท์...'
                    : 'กำลังแปลข้อความ (ฟรี)...'}
                </span>
              </div>
            ) : translatedText.trim() ? (
              <div className="space-y-1.5">
                <div className="text-base sm:text-lg font-bold text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                  {translatedText}
                </div>
                {targetReading &&
                  (targetLang === 'EN' ? (
                    showTargetEnglishPhonetics ? (
                      <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                        <div className="font-mono text-xs font-semibold text-sky-800 leading-relaxed break-words select-text">
                          {targetReading}
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowTargetEnglishPhonetics(false)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                        >
                          <EyeOff size={11} />
                          <span>ซ่อน Phonetics</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowTargetEnglishPhonetics(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-sky-200 text-sky-700 hover:bg-sky-50 text-[11px] font-bold transition-colors cursor-pointer"
                      >
                        <Eye size={12} />
                        <span>ดู Phonetics</span>
                      </button>
                    )
                  ) : (
                    <div className="text-sm font-medium text-sky-700 leading-relaxed break-words">
                      {targetReading}
                    </div>
                  ))}
                {targetLang !== 'TH' && thaiPhonetic && (
                  <div className="text-xs text-slate-500 leading-relaxed break-words">
                    ออกเสียงไทย: {thaiPhonetic}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                กดปุ่ม &ldquo;แปลใหม่ (ฟรี)&rdquo; เพื่อแสดงคำแปลที่นี่
              </p>
            )}

            {noteTh && (
              <div className="pt-2.5 border-t border-sky-200/60 text-xs text-slate-600 leading-relaxed">
                <strong className="text-slate-800">บริบทเพิ่มเติม: </strong>
                {noteTh}
              </div>
            )}
          </div>

          {/* AI Grammar Notes (when Deep AI was requested) */}
          {deepResult && deepResult.grammarNotes && deepResult.grammarNotes.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2">
              <div className="text-xs font-bold text-slate-800">โครงสร้างไวยากรณ์สำคัญ</div>
              <div className="divide-y divide-slate-100">
                {deepResult.grammarNotes.map((g, idx) => (
                  <div key={idx} className="py-2 first:pt-0 last:pb-0 space-y-0.5">
                    <div className="text-xs font-bold text-indigo-700">{g.pattern}</div>
                    <p className="text-xs text-slate-600 leading-relaxed">{g.explanationTh}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Extracted Key Vocabulary Cards */}
          {vocabList.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-slate-800">
                คำศัพท์สำคัญ ({vocabList.length} คำ)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {vocabList.map((item, idx) => (
                  <VocabBreakdownCard
                    key={`${item.word}_${idx}`}
                    item={item}
                    exampleSentence={editableText}
                    exampleTh={translatedText}
                    onNotify={showToast}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3-Choice Unsaved-Exit Confirmation Modal */}
      {showUnsavedGuard && (
        <div
          data-snip-ui="true"
          className="fixed inset-0 z-[1000030] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setShowUnsavedGuard(false);
            }
          }}
        >
          <div className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">คุณยังไม่ได้บันทึกคำแปลนี้</h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  ต้องการบันทึกคำแปลลงประวัติและคลังโปรดก่อนปิดหน้าต่างหรือไม่ครับ?
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  handleSaveTranslation();
                  setShowUnsavedGuard(false);
                  if (pendingActionAfterGuard === 'resnip') {
                    onResnip();
                  } else {
                    onClose();
                  }
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition-colors cursor-pointer min-h-[42px]"
              >
                บันทึกแล้วออก
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowUnsavedGuard(false);
                  if (pendingActionAfterGuard === 'resnip') {
                    onResnip();
                  } else {
                    onClose();
                  }
                }}
                className="w-full py-2.5 px-4 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-colors cursor-pointer min-h-[42px]"
              >
                ออกโดยไม่บันทึก
              </button>

              <button
                type="button"
                onClick={() => setShowUnsavedGuard(false)}
                className="w-full py-2.5 px-4 rounded-xl text-slate-600 hover:bg-slate-100 text-xs font-semibold transition-colors cursor-pointer min-h-[40px]"
              >
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BYOK / Credit Fallback Modal (Identical shared 'translate_ai' quota & 1-credit billing as Translator page) */}
      <ByokQuotaFallbackModal
        isOpen={fallbackModalOpen}
        onClose={() => setFallbackModalOpen(false)}
        feature="translate_ai"
        reason={fallbackReason}
        creditCost={1}
        isBusy={isLoadingAi}
        onUseCredits={() => {
          setFallbackModalOpen(false);
          if (pendingAiKind === 'ocr') {
            void executeImageOcrAi(true);
          } else if (pendingAiKind === 'deep') {
            void executeDeepAi(true);
          }
        }}
        onRetryByok={() => {
          setFallbackModalOpen(false);
          if (pendingAiKind === 'ocr') {
            void executeImageOcrAi(false);
          } else if (pendingAiKind === 'deep') {
            void executeDeepAi(false);
          }
        }}
      />
    </div>
  );
};

export default ScreenSnipPopup;
