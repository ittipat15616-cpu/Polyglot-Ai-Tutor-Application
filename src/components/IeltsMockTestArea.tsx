import React, { useState, useEffect, useRef } from 'react';
import { ChevronLeft, Clock, FileText, Headphones, Edit3, Mic, CheckCircle, ChevronRight, Send, Key, LogIn } from 'lucide-react';
import { getFirebaseStorageUrl } from '../utils/firebaseStorage';
import DocumentGallery from './DocumentGallery';
import PdfViewer from './PdfViewer';
import IeltsAnswerSheet from './IeltsAnswerSheet';
import IeltsMockTestResult from './IeltsMockTestResult';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from './ByokQuotaFallbackModal';
import { gradeIeltsExam, IeltsGradeResult } from '../utils/ieltsGrading';
import { gradeWritingTask, gradeSpeaking, AiGradingResult } from '../utils/AiGradingService';
import { saveMockTestResult, WritingEvaluationItem } from '../services/userPersistence';
import { applyServerSubscriptionSnapshot, deductCredit, loadUserSubscription } from '../services/subscriptionService';
import { auth } from '../firebase';
import { openLoginModal } from '../services/authHeaders';
import {
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getStoredByokKey,
  syncByokDailyUsageWithFirestore,
} from '../services/byokService';

interface IeltsMockTestAreaProps {
  examId: string; // e.g. "IELTS_Mock_1"
  initialSkill?: Skill;
  onBack: () => void;
}

type Skill = 'listening' | 'reading' | 'writing' | 'speaking';

const SPEAKING_TRACKS = [
  { p: 1, q: 1 }, { p: 1, q: 2 }, { p: 1, q: 3 }, { p: 1, q: 4 },
  { p: 2, q: 1 },
  { p: 3, q: 1 }, { p: 3, q: 2 }, { p: 3, q: 3 }, { p: 3, q: 4 }
];

export default function IeltsMockTestArea({ examId, initialSkill, onBack }: IeltsMockTestAreaProps) {
  const [activeSkill, setActiveSkill] = useState<Skill | null>(null);
  const [timeLeft, setTimeLeft] = useState(0);
  const [speakingTrackIdx, setSpeakingTrackIdx] = useState(0);
  
  const [hasStarted, setHasStarted] = useState(false);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const [result, setResult] = useState<IeltsGradeResult | AiGradingResult | null>(null);
  const answersRef = useRef(answers);
  const [byokQuota, setByokQuota] = useState(() => getByokQuotaStatus('mock_test'));
  const [usedByokInResult, setUsedByokInResult] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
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

  // Normalize examId from "IELTS_Mock_1" to "IELTS_Mock_Test_1"
  const normalizedExamId = examId.replace('IELTS_Mock_', 'IELTS_Mock_Test_');
  const isSet1 = normalizedExamId === 'IELTS_Mock_Test_1';

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    if (initialSkill && !activeSkill) {
      startSkill(initialSkill);
    }
  }, [initialSkill]);

  useEffect(() => {
    let timer: any;
    if (activeSkill && timeLeft > 0 && hasStarted && !isSubmitting && !result) {
      timer = setInterval(() => {
        setTimeLeft((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            handleSubmit();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [activeSkill, timeLeft, hasStarted, isSubmitting, result]);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const startSkill = (skill: Skill) => {
    setActiveSkill(skill);
    setSpeakingTrackIdx(0);
    setHasStarted(false); // Reset so they have to click Start
    setResult(null);
    setAnswers({});
    setUsedByokInResult(false);
    setErrorMessage(null);
    setNeedsLogin(false);
    
    if (skill === 'reading' || skill === 'writing') setTimeLeft(60 * 60);
    if (skill === 'listening') setTimeLeft(40 * 60);
    if (skill === 'speaking') setTimeLeft(15 * 60);
  };

  
  const [recordedTracks, setRecordedTracks] = useState<Record<number, boolean>>({});

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      mediaRecorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        answersRef.current[`speakingAudio_${speakingTrackIdx}`] = audioBlob;
        setRecordedTracks(prev => ({ ...prev, [speakingTrackIdx]: true }));
      };
      mediaRecorder.start();
      setIsRecording(true);
    } catch (e) {
      console.error(e);
      setErrorMessage('ไม่สามารถเข้าถึงไมโครโฟนได้ กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
      setIsRecording(false);
    }
  };

  const handleAnswerChange = (qNum: string, ans: string) => {
    setAnswers(prev => ({ ...prev, [qNum]: ans }));
  };

  const handleSubmit = async (forceUseCredits = false) => {
    if (!activeSkill) return;
    setErrorMessage(null);
    setNeedsLogin(false);

    const isAiSkill = activeSkill === 'writing' || activeSkill === 'speaking';

    if (isAiSkill && !auth.currentUser) {
      setNeedsLogin(true);
      setErrorMessage('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนให้ AI ตรวจข้อสอบ IELTS (Writing / Speaking) หรือใช้สิทธิ์ BYOK ครับ');
      return;
    }

    if (activeSkill === 'speaking') {
      const speakingKeys = Object.keys(answersRef.current).filter(k => k.startsWith('speakingAudio_'));
      if (speakingKeys.length === 0) {
        setErrorMessage('กรุณากดปุ่มไมโครโฟนเพื่อบันทึกเสียงตอบคำถามอย่างน้อย 1 ข้อก่อนกดส่งข้อสอบครับ');
        return;
      }
    }

    const quota = getByokQuotaStatus('mock_test');
    const byokKey = getStoredByokKey();
    const shouldTryByok = isAiSkill && !forceUseCredits && quota.hasKey && quota.canUseFree && Boolean(byokKey);

    if (isAiSkill && !shouldTryByok) {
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
      let finalResult: any;
      if (activeSkill === 'listening' || activeSkill === 'reading') {
        finalResult = await gradeIeltsExam(normalizedExamId, activeSkill, answersRef.current);
      } else if (activeSkill === 'writing') {
        finalResult = await gradeWritingTask(
          answersRef.current['task1'] || '',
          answersRef.current['task2'] || '',
          normalizedExamId,
          shouldTryByok ? { useByokQuota: true, byokKey } : undefined
        );
      } else if (activeSkill === 'speaking') {
        const speakingKeys = Object.keys(answersRef.current).filter(k => k.startsWith('speakingAudio_'));
        const audioBlobs = speakingKeys.map(k => answersRef.current[k] as Blob);
        finalResult = await gradeSpeaking(
          audioBlobs,
          normalizedExamId,
          shouldTryByok ? { useByokQuota: true, byokKey } : undefined
        );
      }

      if (shouldTryByok) {
        await consumeByokFreeQuota('mock_test');
        setByokQuota(getByokQuotaStatus('mock_test'));
      } else if (isAiSkill) {
        const serverSub = (finalResult as any)?.subscription;
        if (serverSub) {
          applyServerSubscriptionSnapshot(serverSub);
        } else {
          void loadUserSubscription(true);
        }
      }
      setUsedByokInResult(shouldTryByok);

      setResult(finalResult as any);

      const writingEvaluations: WritingEvaluationItem[] = [];
      if (activeSkill === 'writing') {
        const t1 = String(answersRef.current['task1'] || '').trim();
        const t2 = String(answersRef.current['task2'] || '').trim();
        if (t1) {
          writingEvaluations.push({
            itemLabel: 'IELTS Writing Task 1',
            questionNumber: 'task1',
            promptHint: 'Academic Writing Task 1',
            studentAnswer: t1,
            aiFeedback: '',
          });
        }
        if (t2) {
          writingEvaluations.push({
            itemLabel: 'IELTS Writing Task 2',
            questionNumber: 'task2',
            promptHint: 'Academic Writing Task 2 (Essay)',
            studentAnswer: t2,
            aiFeedback: '',
          });
        }
      }

      await saveMockTestResult({
        examId: normalizedExamId,
        title: `จำลองสอบ IELTS (${normalizedExamId.replace(/_/g, ' ')})`,
        lang: 'EN',
        level: 'IELTS',
        part: activeSkill.toUpperCase(),
        score: finalResult.bandScore || finalResult.rawScore || 0,
        maxScore: activeSkill === 'writing' || activeSkill === 'speaking' ? 9.0 : finalResult.totalQuestions || 9.0,
        isPass: (finalResult.bandScore || 0) >= 6.0,
        hasAiWriting: activeSkill === 'writing',
        writingEvaluations: writingEvaluations.length > 0 ? writingEvaluations : undefined,
        aiFeedback: finalResult.feedback,
        strengths: finalResult.strengths,
        weaknesses: finalResult.weaknesses,
        createdAt: Date.now()
      });
    } catch (err: any) {
      console.error(err);
      if (isAiSkill && !shouldTryByok) {
        void loadUserSubscription(true);
      }
      if (err?.status === 402 || err?.insufficientCredits) {
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
      if (err?.authRequired || (err?.status === 401 && !err?.byokInvalidKey)) {
        setNeedsLogin(true);
        setErrorMessage(err?.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนให้ AI ตรวจข้อสอบครับ');
        return;
      }
      if (shouldTryByok && (err?.byokQuotaExhausted || err?.byokInvalidKey || err?.status === 429)) {
        setFallbackModal({ open: true, reason: 'byok_google_429' });
        return;
      }
      if (shouldTryByok && (err?.serviceUnavailable || err?.status === 503 || err?.status === 504)) {
        setFallbackModal({ open: true, reason: 'byok_google_503' });
        return;
      }
      setErrorMessage(err?.message || 'เกิดข้อผิดพลาดในการตรวจข้อสอบ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmSubmit = () => {
    setShowConfirmModal(true);
  };

  if (!activeSkill) {
    return (
      <div className="flex flex-col h-full w-full max-w-5xl mx-auto pb-10">
        <button onClick={onBack} className="flex items-center gap-2 text-indigo-600 font-medium hover:text-indigo-700 transition-colors mb-6 self-start">
          <ChevronLeft size={20} /> ย้อนกลับไปหน้ารวมข้อสอบ
        </button>
        
        <div className="bg-white rounded-3xl p-8 shadow-sm border border-gray-100 text-center">
          <h1 className="text-3xl font-bold text-gray-900 mb-4">{normalizedExamId.replace(/_/g, ' ')}</h1>
          <p className="text-gray-600 mb-6 max-w-2xl mx-auto">ยินดีต้อนรับเข้าสู่ระบบจำลองสอบ IELTS แบบ Computer-based โปรดเลือกทักษะที่ต้องการเริ่มต้นสอบ</p>
          {byokQuota.hasKey && (
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold mb-6">
              <Key size={14} className="text-emerald-600 shrink-0" />
              <span>
                สิทธิ์ฟรี BYOK ตรวจข้อสอบ AI (Writing / Speaking) {byokQuota.currentCycleNounThai}: เหลือ {byokQuota.remaining}/{byokQuota.limit} ครั้ง ({byokQuota.cadenceLabelThai})
              </span>
            </div>
          )}
          
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              id="tutorial-mock-listening-skill"
              onClick={() => startSkill('listening')}
              className="p-6 rounded-2xl border-2 border-indigo-100 hover:border-indigo-500 hover:bg-indigo-50 transition-all group flex flex-col items-center"
            >
              <div className="w-16 h-16 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Headphones size={32} />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Listening</h3>
              <p className="text-sm text-gray-500">40 Questions • 40 Mins</p>
            </button>

            <button onClick={() => startSkill('reading')} className="p-6 rounded-2xl border-2 border-emerald-100 hover:border-emerald-500 hover:bg-emerald-50 transition-all group flex flex-col items-center">
              <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <FileText size={32} />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Reading</h3>
              <p className="text-sm text-gray-500">40 Questions • 60 Mins</p>
            </button>

            <button onClick={() => startSkill('writing')} className="p-6 rounded-2xl border-2 border-amber-100 hover:border-amber-500 hover:bg-amber-50 transition-all group flex flex-col items-center">
              <div className="w-16 h-16 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Edit3 size={32} />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Writing</h3>
              <p className="text-sm text-gray-500">2 Tasks • 60 Mins</p>
            </button>

            <button onClick={() => startSkill('speaking')} className="p-6 rounded-2xl border-2 border-rose-100 hover:border-rose-500 hover:bg-rose-50 transition-all group flex flex-col items-center">
              <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Mic size={32} />
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Speaking</h3>
              <p className="text-sm text-gray-500">3 Parts • 15 Mins</p>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Start Exam Overlay (Early Return to avoid scrolling)
  if (!hasStarted && !isSubmitting && !result) {
    return (
      <div className="flex flex-col h-full w-full max-w-5xl mx-auto pb-10 items-center justify-center min-h-[60vh]">
        <div className="bg-white p-8 rounded-3xl shadow-sm border border-gray-100 max-w-md w-full text-center flex flex-col items-center">
          <div className="w-20 h-20 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center mb-6">
            <Clock size={40} />
          </div>
          <h2 className="text-2xl font-black text-gray-800 mb-2">พร้อมทำข้อสอบหรือยัง?</h2>
          <p className="text-gray-500 mb-8">
            เมื่อกดเริ่มทำข้อสอบ {activeSkill.toUpperCase()} ระบบจะเริ่มจับเวลา คุณจะไม่สามารถหยุดเวลาได้จนกว่าจะส่งข้อสอบ
          </p>
          <button
            id="tutorial-mock-start-btn"
            onClick={() => setHasStarted(true)}
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl shadow-lg transition-transform hover:scale-105"
          >
            เริ่มทำข้อสอบทันที
          </button>
          <button
            onClick={() => setActiveSkill(null)}
            className="mt-4 text-gray-400 hover:text-gray-600 font-medium"
          >
            ย้อนกลับ
          </button>
        </div>
      </div>
    );
  }

  if (result) {
    return (
      <IeltsMockTestResult
        examId={normalizedExamId}
        skill={activeSkill}
        resultData={result}
        usedByok={usedByokInResult}
        byokQuota={byokQuota}
        onClose={() => setActiveSkill(null)}
      />
    );
  }

  // Audio configuration
  
    
  let currentAudioUrl = '';
  let audioLabel = '';
  const hasAudio = activeSkill === 'listening' || activeSkill === 'speaking';

  if (activeSkill === 'listening') {
    currentAudioUrl = getFirebaseStorageUrl(`IELTS_Mock_Tests/${normalizedExamId}/Listening_Full_Audio.mp3`);
    audioLabel = 'Listening Audio';
  } else if (activeSkill === 'speaking') {
    const track = SPEAKING_TRACKS[speakingTrackIdx];
    const isUppercaseSet = isSet1 || 
                           normalizedExamId === 'IELTS_Mock_Test_2' || 
                           normalizedExamId === 'IELTS_Mock_Test_5' || 
                           normalizedExamId === 'IELTS_Mock_Test_6' || 
                           normalizedExamId === 'IELTS_Mock_Test_7';
    const fileName = isUppercaseSet 
      ? `Speaking_Part${track.p}_Q${track.q}.mp3` 
      : `speaking_part${track.p}_q${track.q}.mp3`;
    currentAudioUrl = getFirebaseStorageUrl(`IELTS_Mock_Tests/${normalizedExamId}/${fileName}`);
    audioLabel = `Speaking Part ${track.p} - Q${track.q}`;
  }

  const handleNextSpeakingTrack = () => {
    if (speakingTrackIdx < SPEAKING_TRACKS.length - 1) {
      setSpeakingTrackIdx(speakingTrackIdx + 1);
    }
  };

  const handlePrevSpeakingTrack = () => {
    if (speakingTrackIdx > 0) {
      setSpeakingTrackIdx(speakingTrackIdx - 1);
    }
  };

const READING_MOCK_CUTOFFS: Record<string, number> = {
  'IELTS_Mock_Test_1': 13,  // Cutoff from page 14 (keep pages 1..13)
  'IELTS_Mock_Test_2': 16,  // Cutoff from page 17 (keep pages 1..16)
  'IELTS_Mock_Test_3': 16,  // Cutoff from page 17 (keep pages 1..16)
  'IELTS_Mock_Test_4': 14,  // Cutoff from page 15 (keep pages 1..14)
  'IELTS_Mock_Test_5': 16,  // Cutoff from page 17 (keep pages 1..16)
  'IELTS_Mock_Test_6': 15,  // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_7': 14,  // Cutoff from page 15 (keep pages 1..14)
  'IELTS_Mock_Test_8': 14,  // Cutoff from page 15 (keep pages 1..14)
  'IELTS_Mock_Test_9': 15,  // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_10': 12, // Cutoff from page 13 (keep pages 1..12)
  'IELTS_Mock_Test_11': 14, // Cutoff from page 15 (keep pages 1..14)
  'IELTS_Mock_Test_12': 15, // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_13': 16, // Cutoff from page 17 (keep pages 1..16)
  'IELTS_Mock_Test_14': 15, // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_15': 16, // Cutoff from page 17 (keep pages 1..16)
  'IELTS_Mock_Test_16': 13, // Cutoff from page 14 (keep pages 1..13)
  'IELTS_Mock_Test_17': 15, // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_18': 15, // Cutoff from page 16 (keep pages 1..15)
  'IELTS_Mock_Test_19': 13, // Cutoff from page 14 (keep pages 1..13)
  'IELTS_Mock_Test_20': 14, // Cutoff from page 15 (keep pages 1..14)
};

const LISTENING_MOCK_CUTOFFS: Record<string, number> = {
  'IELTS_Mock_Test_1': 6,  // Cutoff from page 7 (keep pages 1..6)
  'IELTS_Mock_Test_2': 5,  // Cutoff from page 6 (keep pages 1..5)
  'IELTS_Mock_Test_3': 7,  // Cutoff from page 8 (keep pages 1..7)
  'IELTS_Mock_Test_4': 9,  // Cutoff from page 10 (keep pages 1..9)
  'IELTS_Mock_Test_5': 6,  // Cutoff from page 7 (keep pages 1..6)
  'IELTS_Mock_Test_6': 8,  // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_7': 8,  // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_8': 9,  // Cutoff from page 10 (keep pages 1..9)
  'IELTS_Mock_Test_9': 8,  // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_10': 7, // Cutoff from page 8 (keep pages 1..7)
  'IELTS_Mock_Test_11': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_12': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_13': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_14': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_15': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_16': 7, // Cutoff from page 8 (keep pages 1..7)
  'IELTS_Mock_Test_17': 7, // Cutoff from page 8 (keep pages 1..7)
  'IELTS_Mock_Test_18': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_19': 8, // Cutoff from page 9 (keep pages 1..8)
  'IELTS_Mock_Test_20': 7, // Cutoff from page 8 (keep pages 1..7)
};

const WRITING_SPECIFIC_PAGES: number[] = [1, 3];

  const isLowTime = timeLeft < 300; // less than 5 minutes

  // Determine how many pages to hide for Listening/Reading (hiding answer keys at the end)
  const pdfFileName = activeSkill ? `${activeSkill.charAt(0).toUpperCase() + activeSkill.slice(1).toLowerCase()}_Full.pdf` : '';
  const pdfUrl = activeSkill ? getFirebaseStorageUrl(`IELTS_Mock_Tests/${normalizedExamId}/${pdfFileName}`) : '';
  
  const pagesToHide = 0;
  const mockMaxKeep = activeSkill === 'reading' 
    ? READING_MOCK_CUTOFFS[normalizedExamId] 
    : (activeSkill === 'listening' ? LISTENING_MOCK_CUTOFFS[normalizedExamId] : undefined);
  const writingSpecificPages = activeSkill === 'writing' ? WRITING_SPECIFIC_PAGES : undefined;
  const cropLastPageHalf = activeSkill === 'reading' && normalizedExamId === 'IELTS_Mock_Test_19';

  return (
    <div className="flex flex-col h-[calc(100vh-120px)] w-full max-w-7xl mx-auto relative bg-white">
      
      {/* Submitting Overlay */}
      {isSubmitting && (
        <div className="absolute inset-0 z-[60] bg-white/80 backdrop-blur-sm flex flex-col items-center justify-center">
          <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-indigo-600 mb-4"></div>
          <h2 className="text-xl font-bold text-gray-800">กำลังตรวจข้อสอบ...</h2>
          <p className="text-gray-500 mt-2">อาจใช้เวลาสักครู่ กรุณารอสักนิดครับ</p>
        </div>
      )}

      {/* Top Bar */}
      <div className="flex flex-col bg-white px-4 sm:px-6 py-3 sm:py-4 rounded-t-2xl border-b border-gray-200 gap-2.5 sm:gap-3">
        <div className="flex items-center justify-between w-full gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button 
              onClick={() => setActiveSkill(null)} 
              className="p-1 text-gray-400 hover:text-gray-800 transition-colors shrink-0"
              title="ย้อนกลับ"
            >
              <ChevronLeft size={22} />
            </button>
            <h2 className="text-sm sm:text-lg font-bold text-gray-900 capitalize truncate max-w-[150px] sm:max-w-xs md:max-w-none">
              {normalizedExamId.replace(/_/g, ' ')} - {activeSkill}
            </h2>
          </div>

          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            <div className={`flex items-center gap-1.5 font-mono text-xs sm:text-base font-bold px-2 sm:px-3 py-1 sm:py-1.5 rounded-lg bg-gray-50 border border-gray-200 ${isLowTime ? 'text-red-600 border-red-200 animate-pulse' : 'text-gray-800'}`}>
              <Clock size={16} />
              <span>{formatTime(timeLeft)}</span>
            </div>
            <button 
              onClick={confirmSubmit}
              className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 sm:px-5 py-1.5 sm:py-2 rounded-xl text-xs sm:text-sm font-bold transition-colors flex items-center gap-1.5 shadow-xs shrink-0"
            >
              <Send size={15} />
              <span>ส่งข้อสอบ</span>
            </button>
          </div>
        </div>
        
        {/* Dedicated Audio Player Bar (Guaranteed full width on mobile) */}
        {hasAudio && activeSkill === 'listening' && (
          <div id="tutorial-mock-audio-play" className="w-full bg-indigo-50/90 border border-indigo-100 px-3 sm:px-4 py-2 rounded-xl flex items-center gap-2 sm:gap-3 shadow-xs">
            <div className="flex items-center gap-1.5 shrink-0">
              <Headphones size={16} className="text-indigo-600 shrink-0" />
              <span className="text-xs sm:text-sm font-bold text-indigo-900 whitespace-nowrap">{audioLabel}:</span>
            </div>
            <audio 
              controls 
              className="w-full h-8 outline-none flex-1 min-w-0" 
              src={currentAudioUrl}
              key={currentAudioUrl}
            />
          </div>
        )}
      </div>

      {/* Speaking specific layout */}
      {activeSkill === 'speaking' ? (
        <div className="flex-1 bg-white rounded-b-2xl border-x border-b border-gray-200 flex flex-col items-center justify-center p-8">
           <div className="max-w-xl w-full bg-rose-50 border border-rose-100 rounded-3xl p-10 flex flex-col items-center text-center">
              {byokQuota.hasKey && (
                <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold border mb-4 ${
                  byokQuota.canUseFree
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}>
                  <Key size={13} />
                  {byokQuota.canUseFree
                    ? `BYOK ฟรีตรวจ Speaking เหลือ ${byokQuota.remaining}/${byokQuota.limit} ครั้ง${byokQuota.currentCycleNounThai}`
                    : `BYOK ครบโควตา${byokQuota.currentCycleNounThai} (เหลือ 0/${byokQuota.limit})`}
                </span>
              )}
              <h3 className="text-2xl font-bold text-rose-900 mb-6">{audioLabel}</h3>
              <p className="text-rose-700 mb-8">Listen to the examiner and then record your answer.</p>
              
              <div className="w-full mb-10">
                <audio 
                  controls 
                  className="w-full outline-none" 
                  src={currentAudioUrl}
                  key={currentAudioUrl}
                />
              </div>

              <div className="flex flex-col items-center gap-3">
                <button onClick={isRecording ? stopRecording : startRecording} className={`w-24 h-24 ${isRecording ? "bg-red-500 animate-pulse" : "bg-rose-600"} text-white rounded-full flex items-center justify-center hover:scale-105 transition-all shadow-lg active:scale-95`}>
                  <Mic size={48} />
                </button>
                <span className="text-rose-600 font-bold">{isRecording ? "กดเพื่อหยุดบันทึกเสียง" : "กดปุ่มไมค์เพื่อเริ่มพูดตอบ"}</span>

                {recordedTracks[speakingTrackIdx] && (
                  <div className="flex items-center gap-1.5 px-4 py-1.5 bg-emerald-50 text-emerald-700 font-bold rounded-full text-xs border border-emerald-200 mt-1">
                    <CheckCircle size={16} /> บันทึกเสียงข้อนี้เรียบร้อยแล้ว (Saved)
                  </div>
                )}
              </div>

              <div className="flex items-center gap-4 mt-12">
                {speakingTrackIdx > 0 && (
                  <button
                    onClick={handlePrevSpeakingTrack}
                    className="flex items-center gap-2 text-rose-600 font-bold hover:text-rose-800 transition-colors bg-white px-6 py-2 rounded-full shadow-sm border border-rose-100"
                  >
                    <ChevronLeft size={20} /> ย้อนกลับ
                  </button>
                )}
                {speakingTrackIdx < SPEAKING_TRACKS.length - 1 && (
                  <button
                    onClick={handleNextSpeakingTrack}
                    className="flex items-center gap-2 text-rose-600 font-bold hover:text-rose-800 transition-colors bg-white px-6 py-2 rounded-full shadow-sm border border-rose-100"
                  >
                    Next Question <ChevronRight size={20} />
                  </button>
                )}
              </div>
           </div>
        </div>
      ) : (
        /* Split Content for Listening/Reading/Writing */
        <div className="flex-1 flex flex-col md:flex-row min-h-0 bg-gray-50 rounded-b-2xl border-x border-b border-gray-200">
          {/* Left Side: Document */}
          <div className="w-full md:w-1/2 flex-1 md:flex-none md:h-full border-b md:border-b-0 md:border-r border-gray-200 bg-gray-100 flex flex-col overflow-hidden relative">
            <div className="h-full bg-white relative">
              <DocumentGallery 
                type="ielts" 
                folder={`${normalizedExamId}/${activeSkill.charAt(0).toUpperCase() + activeSkill.slice(1).toLowerCase()}_Full`}
                prefix="page" 
                enableAnnotation={true}
                hideLastNPages={pagesToHide}
                maxPagesToKeep={mockMaxKeep}
                specificPagesToKeep={writingSpecificPages}
                cropLastPageHalf={cropLastPageHalf}
              />
            </div>
          </div>

          {/* Right Side: Answer Sheet */}
          <div className="w-full md:w-1/2 flex-1 md:flex-none md:h-full p-6 overflow-y-auto custom-scrollbar bg-white shadow-inner">
            <h3 className="text-lg font-bold text-indigo-900 border-b pb-2 mb-6 sticky top-0 bg-white/90 backdrop-blur-sm z-10 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><Edit3 size={20} /> กระดาษคำตอบ</span>
              {activeSkill === 'writing' && byokQuota.hasKey && (
                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-bold border ${
                  byokQuota.canUseFree
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}>
                  <Key size={12} />
                  {byokQuota.canUseFree ? `BYOK ฟรี ${byokQuota.remaining}/${byokQuota.limit}` : `BYOK ครบโควตา${byokQuota.currentCycleNounThai}`}
                </span>
              )}
            </h3>
            {errorMessage && (
              <div className="mb-4 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <span>{errorMessage}</span>
                {needsLogin && (
                  <button
                    type="button"
                    onClick={() => openLoginModal()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shrink-0"
                  >
                    <LogIn size={13} />
                    <span>เข้าสู่ระบบด้วย Google</span>
                  </button>
                )}
              </div>
            )}
            <IeltsAnswerSheet skill={activeSkill} answers={answers} onAnswerChange={handleAnswerChange} />
          </div>
        </div>
      )}

      {activeSkill === 'speaking' && errorMessage && (
        <div className="mt-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-center gap-3">
          <span>{errorMessage}</span>
          {needsLogin && (
            <button
              type="button"
              onClick={() => openLoginModal()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shrink-0"
            >
              <LogIn size={13} />
              <span>เข้าสู่ระบบด้วย Google</span>
            </button>
          )}
        </div>
      )}

      {/* Confirm Submit Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-sm w-full p-6 space-y-4">
            <h3 className="text-lg font-bold text-slate-900">ยืนยันการส่งข้อสอบ IELTS?</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              {activeSkill === 'writing' || activeSkill === 'speaking'
                ? byokQuota.canUseFree
                  ? `ระบบจะใช้สิทธิ์ฟรี BYOK (เหลือ ${byokQuota.remaining}/${byokQuota.limit} ครั้ง${byokQuota.currentCycleNounThai} • 0 เครดิต) ในการตรวจข้อสอบ`
                  : 'ระบบจะใช้ 3 เครดิตในการตรวจข้อสอบด้วย AI'
                : 'พาร์ท Listening / Reading ตรวจเฉลยอัตโนมัติฟรี 0 เครดิต'}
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
        onRetryByok={
          fallbackModal.reason === 'byok_google_503'
            ? () => {
                setFallbackModal((prev) => ({ ...prev, open: false }));
                handleSubmit(false);
              }
            : undefined
        }
      />
    </div>
  );
}
