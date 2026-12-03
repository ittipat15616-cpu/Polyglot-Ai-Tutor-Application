import React, { useState, useEffect, useRef } from 'react';
import { ChevronLeft, Clock, Send, Key, LogIn } from 'lucide-react';
import { auth } from '../firebase';
import { openLoginModal } from '../services/authHeaders';
import { saveMockTestResult } from '../services/userPersistence';
import { logMistakesBatch } from '../services/mistakeService';
import { applyServerSubscriptionSnapshot, deductCredit, loadUserSubscription } from '../services/subscriptionService';
import {
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getStoredByokKey,
  syncByokDailyUsageWithFirestore,
} from '../services/byokService';
import DocumentGallery from './DocumentGallery';
import AnswerSheet from './AnswerSheet';
import MockTestResult, { TestResultData } from './MockTestResult';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from './ByokQuotaFallbackModal';
import { hskStructures } from '../data/hskTestStructures';
import { gradeExam, doesHskExamNeedAi } from '../utils/gradeExam';

interface MockTestAreaProps {
  level: string; // e.g. HSK1
  examId: string; // e.g. H10901
  videoId?: string;
  onExit: () => void;
}

export default function MockTestArea({ level, examId, videoId, onExit }: MockTestAreaProps) {
  const structure = hskStructures[level];
  const [timeLeft, setTimeLeft] = useState(structure?.totalTimeMinutes * 60 || 0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<TestResultData | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const answersRef = useRef(answers);
  const [byokQuota, setByokQuota] = useState(() => getByokQuotaStatus('mock_test'));
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [usedByokInResult, setUsedByokInResult] = useState(false);
  const [fallbackModal, setFallbackModal] = useState<{ open: boolean; reason: QuotaFallbackReason }>({
    open: false,
    reason: 'byok_daily_exhausted',
  });

  useEffect(() => {
    const refresh = () => setByokQuota(getByokQuotaStatus('mock_test'));
    syncByokDailyUsageWithFirestore().then(refresh);
    window.addEventListener('byok_key_updated', refresh);
    window.addEventListener('byok_quota_updated', refresh);
    return () => {
      window.removeEventListener('byok_key_updated', refresh);
      window.removeEventListener('byok_quota_updated', refresh);
    };
  }, []);

  const hidePagesCount: Record<string, number> = {
    HSK1: 0,
    HSK2: 0,
    HSK3: 0,
    HSK4: 0,
    HSK5: 0,
    HSK6: 0,
  };
  const hideCount = hidePagesCount[level] ?? 4;

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  // Timer logic
  useEffect(() => {
    if (!structure || isSubmitting || result || !hasStarted) return;

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          handleSubmit(); // Auto submit
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [structure, isSubmitting, result, hasStarted]);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handleAnswerChange = (qNum: string, ans: string) => {
    setAnswers(prev => ({ ...prev, [qNum]: ans }));
  };

  const handleSubmit = async (forceUseCredits = false) => {
    if (!structure) return;
    setErrorBanner(null);
    setNeedsLogin(false);

    const needsAi = doesHskExamNeedAi(level, answersRef.current);
    if (needsAi && !auth.currentUser) {
      setNeedsLogin(true);
      setErrorBanner('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนส่งพาร์ทเขียนให้ AI ตรวจหรือใช้สิทธิ์ BYOK ครับ');
      return;
    }

    const quota = getByokQuotaStatus('mock_test');
    const byokKey = getStoredByokKey();
    const shouldTryByok = needsAi && !forceUseCredits && quota.hasKey && quota.canUseFree && Boolean(byokKey);

    if (needsAi && !shouldTryByok) {
      if (!forceUseCredits && quota.hasKey && !quota.canUseFree) {
        setFallbackModal({ open: true, reason: 'byok_daily_exhausted' });
        return;
      }
      // Check & deduct credit (3 credits for AI exam grading)
      const { success } = await deductCredit('mock_test');
      if (!success) {
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
    }

    setIsSubmitting(true);

    try {
      const resultData = await gradeExam(
        level,
        examId,
        answersRef.current,
        shouldTryByok ? { useByokQuota: true, byokKey } : undefined
      );

      if (shouldTryByok) {
        await consumeByokFreeQuota('mock_test');
        setByokQuota(getByokQuotaStatus('mock_test'));
        setUsedByokInResult(true);
      } else {
        if (needsAi) {
          const serverSub = (resultData as any)?.subscription;
          if (serverSub) {
            applyServerSubscriptionSnapshot(serverSub);
          } else {
            void loadUserSubscription(true);
          }
        }
        setUsedByokInResult(false);
      }

      setResult(resultData);
      await saveMockTestResult({
        examId,
        title: `ข้อสอบจำลอง ${level} (${examId})`,
        lang: 'CN',
        level,
        part: 'Full Exam',
        score: resultData.totalScore,
        maxScore: resultData.maxScore,
        isPass: resultData.isPass,
        resultsBreakdown: resultData.results,
        createdAt: Date.now()
      });

      // Auto-capture wrong attempted HSK mock test items into Smart Mistake Notebook
      const wrongItems = (resultData.results || []).filter((r) => !r.isCorrect);
      const attemptedWrong = wrongItems.filter((r) => (r.userAnswer || '').trim() !== '');
      const toCapture = (attemptedWrong.length > 0 ? attemptedWrong : wrongItems.slice(0, 10)).slice(0, 35);
      if (toCapture.length > 0) {
        logMistakesBatch(
          toCapture.map((r) => ({
            lang: 'CN' as const,
            source: 'mock_test' as const,
            sourceLabel: `จำลองสอบ ${level} (${examId})`,
            prompt: `ข้อสอบจำลอง ${level} ชุด ${examId} • ข้อที่ ${r.questionNumber}`,
            userWrongAnswer: r.userAnswer || '(ไม่ได้ตอบ)',
            correctAnswer: r.correctAnswer || '',
            explanationTh: r.explanationThai,
          }))
        ).catch(() => {});
      }
    } catch (err: any) {
      console.error(err);
      if (needsAi && !shouldTryByok) {
        void loadUserSubscription(true);
      }
      if (err?.status === 402 || err?.insufficientCredits) {
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
      if (err?.authRequired || (err?.status === 401 && !err?.byokInvalidKey)) {
        setNeedsLogin(true);
        setErrorBanner(err?.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้ AI ตรวจข้อสอบ');
        return;
      }
      if (shouldTryByok && (err?.byokQuotaExhausted || err?.byokInvalidKey || err?.status === 429)) {
        setFallbackModal({ open: true, reason: 'byok_google_429' });
        return;
      }
      setErrorBanner(err?.message || 'เกิดข้อผิดพลาดในการตรวจข้อสอบ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmSubmit = () => {
    setShowConfirmModal(true);
  };

  if (!structure) {
    return <div className="p-8">ไม่พบโครงสร้างข้อสอบสำหรับระดับนี้</div>;
  }

  if (result) {
    return (
      <MockTestResult
        structure={structure}
        resultData={result}
        usedByok={usedByokInResult}
        byokQuota={byokQuota}
        onClose={onExit}
      />
    );
  }

  const isLowTime = timeLeft < 300; // less than 5 minutes

  return (
    <div className="fixed inset-0 z-50 bg-white flex flex-col md:flex-row h-full w-full pb-[70px] md:pb-[70px]">
      {/* Loading Overlay */}
      {isSubmitting && (
        <div className="absolute inset-0 z-[60] bg-white/80 backdrop-blur-sm flex flex-col items-center justify-center">
          <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-indigo-600 mb-4"></div>
          <h2 className="text-xl font-bold text-gray-800">กำลังให้ AI ตรวจข้อสอบ...</h2>
          <p className="text-gray-500 mt-2">อาจใช้เวลาสักครู่ กรุณารอสักนิดครับ</p>
        </div>
      )}

      {/* Start Exam Overlay */}
      {!hasStarted && !isSubmitting && !result && (
        <div className="absolute inset-0 z-[55] bg-white/60 backdrop-blur-md flex flex-col items-center justify-center">
          <div className="bg-white p-8 rounded-3xl shadow-2xl max-w-md w-full text-center border border-gray-100 flex flex-col items-center">
            <div className="w-20 h-20 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center mb-6">
              <Clock size={40} />
            </div>
            <h2 className="text-2xl font-black text-gray-800 mb-2">พร้อมทำข้อสอบหรือยัง?</h2>
            <p className="text-gray-500 mb-8">
              เมื่อกดเริ่มทำข้อสอบ ระบบจะเริ่มจับเวลาและแสดงเนื้อหาข้อสอบ คุณจะไม่สามารถหยุดเวลาได้จนกว่าจะส่งข้อสอบ
            </p>
            <button
              id="tutorial-cn-mock-start-btn"
              onClick={() => setHasStarted(true)}
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl shadow-lg transition-transform hover:scale-105"
            >
              เริ่มทำข้อสอบทันที
            </button>
            <button
              onClick={onExit}
              className="mt-4 text-gray-400 hover:text-gray-600 font-medium"
            >
              ย้อนกลับ
            </button>
          </div>
        </div>
      )}

      {/* Left side: Document Viewer */}
      <div className="flex-1 h-1/2 md:h-full border-b md:border-b-0 md:border-r border-gray-200 relative flex flex-col bg-gray-50">
        <div className="bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-4">
          <button onClick={onExit} className="p-2 hover:bg-gray-100 rounded-lg text-gray-600 transition-colors">
            <ChevronLeft size={24} />
          </button>
          <h2 className="font-bold text-gray-800">เอกสารข้อสอบ: {examId}</h2>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm font-medium text-gray-500">ซ่อนหน้าเฉลยแล้ว</span>
          </div>
        </div>

        <div className="flex-1 overflow-hidden relative">
          {/* Use dynamic hideCount to not cut off Reading/Writing sections in lower level tests */}
          <DocumentGallery 
            type="hsk" 
            folder={level.replace('HSK', 'H')} 
            prefix={examId} 
            hideLastNPages={hideCount} 
            hideDownload={true} 
            prependNode={
              videoId ? (
                <div id="tutorial-cn-mock-yt-player" className="w-full aspect-video rounded-xl overflow-hidden bg-gray-900 shadow-md border border-gray-200 shrink-0">
                  <iframe 
                    width="100%" 
                    height="100%"
                    src={`https://www.youtube.com/embed/${videoId}`} 
                    title="YouTube video player" 
                    frameBorder="0" 
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" 
                    allowFullScreen
                  ></iframe>
                </div>
              ) : undefined
            }
          />
        </div>
      </div>

      {/* Right side: Answer Sheet */}
      <div className="w-full md:w-[450px] lg:w-[500px] h-[55vh] md:h-full shrink-0 md:shrink flex flex-col bg-white pb-20 md:pb-0 z-10 border-t md:border-t-0 md:border-l border-gray-200">
        <div className="bg-white border-b border-gray-200 p-4 flex flex-col gap-2 shrink-0 shadow-sm z-10">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-black text-xl text-gray-800">กระดาษคำตอบ</h2>
            {byokQuota.hasKey && (
              <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                byokQuota.canUseFree
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}>
                <Key size={12} />
                {byokQuota.canUseFree ? `BYOK ฟรี ${byokQuota.remaining}/${byokQuota.limit}` : 'BYOK ครบโควตาวันนี้'}
              </span>
            )}
          </div>
          {errorBanner && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
              <span>{errorBanner}</span>
              {needsLogin && (
                <button
                  type="button"
                  onClick={() => openLoginModal()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold shrink-0 cursor-pointer"
                >
                  <LogIn size={12} /> เข้าสู่ระบบ
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 md:p-6 bg-gray-50">
          <AnswerSheet structure={structure} answers={answers} onAnswerChange={handleAnswerChange} />
        </div>

        <div className="p-4 bg-white border-t border-gray-200 shrink-0 flex items-center gap-3">
          <div className={`flex-1 flex flex-col justify-center items-center px-2 py-3 rounded-xl border-2 ${isLowTime ? 'border-red-200 bg-red-50 text-red-600 animate-pulse' : 'border-indigo-100 bg-indigo-50 text-indigo-700'}`}>
            <div className="flex items-center gap-1.5 font-black text-lg md:text-xl">
              <Clock size={20} />
              <span className="tracking-wide">{formatTime(timeLeft)}</span>
            </div>
          </div>
          <button 
            onClick={confirmSubmit}
            className="flex-[2] flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl shadow-md transition-all hover:shadow-lg active:scale-95"
          >
            <Send size={20} />
            ส่งข้อสอบ
          </button>
        </div>
      </div>

      {/* Confirm Submit Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-sm w-full p-6 space-y-4">
            <h3 className="text-lg font-bold text-slate-900">ยืนยันการส่งข้อสอบ?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              เมื่อส่งข้อสอบแล้วระบบจะตรวจคำตอบทันที{' '}
              {doesHskExamNeedAi(level, answersRef.current)
                ? byokQuota.canUseFree
                  ? `(ใช้สิทธิ์ฟรี BYOK เหลือ ${byokQuota.remaining}/${byokQuota.limit} วันนี้ • 0 เครดิต)`
                  : '(ตรวจพาร์ทเขียนด้วย AI ใช้ 3 เครดิต)'
                : '(ตรวจพาร์ทฟัง/อ่านอัตโนมัติฟรี 0 เครดิต)'}
            </p>
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm"
              >
                ทำต่อ
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowConfirmModal(false);
                  handleSubmit(false);
                }}
                className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm"
              >
                ส่งข้อสอบเลย
              </button>
            </div>
          </div>
        </div>
      )}

      <ByokQuotaFallbackModal
        isOpen={fallbackModal.open}
        onClose={() => setFallbackModal((prev) => ({ ...prev, open: false }))}
        feature="mock_test"
        reason={fallbackModal.reason}
        creditCost={3}
        isBusy={isSubmitting}
        onUseCredits={() => {
          setFallbackModal((prev) => ({ ...prev, open: false }));
          handleSubmit(true);
        }}
      />
    </div>
  );
}
