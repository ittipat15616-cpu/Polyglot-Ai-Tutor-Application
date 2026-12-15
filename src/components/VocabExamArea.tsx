import { saveVocabTestResult, loadVocabTestResultsHistory, VocabTestResultRecord } from "../services/userPersistence";
import { isWordSavedInWordbook, normalizeWordbookLang, saveWordToWordbook } from "../services/wordbookService";
import { deductCredit, loadUserSubscription, getTotalCredits } from "../services/subscriptionService";
import {
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getStoredByokKey,
  syncByokDailyUsageWithFirestore,
} from "../services/byokService";
import { auth } from '../firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { getFirebaseAuthHeaders, isUserSignedIn, openLoginModal } from '../services/authHeaders';
import React, { useState, useEffect, useRef } from 'react';
import { History, X, Award, FileSignature, Play, Settings, ArrowRight, CheckCircle, XCircle, RotateCcw, Volume2, VolumeX, Sliders, Languages, Key, Lock, LogIn, Info, BookMarked, Check } from 'lucide-react';
import { allCNVocab, allENVocab, VocabWord } from '../data/vocabData';
import AnnotationToolbar, { AnnotationState } from './AnnotationToolbar';
import AnnotatableArea from './AnnotatableArea';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from './ByokQuotaFallbackModal';

interface VocabExamAreaProps {
  activeLang: 'EN' | 'CN' | 'TH';
  onAskAI?: (prompt: string) => void;
}

type ExamState = 'SETUP' | 'TESTING' | 'RESULT';

interface Answer {
  wordId: string;
  userWord: string;
  userTranslation: string;
  isWordCorrect?: boolean;
  isTranslationCorrect?: boolean;
}

export default function VocabExamArea({ activeLang }: VocabExamAreaProps) {
  const [examState, setExamState] = useState<ExamState>('SETUP');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [scopeRange, setScopeRange] = useState('1-20');
  
  const [examWords, setExamWords] = useState<VocabWord[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  
  // Timer state
  const [timeLeft, setTimeLeft] = useState(30);
  
  const [annotationState, setAnnotationState] = useState<AnnotationState>({
    activeTool: 'none',
    size: 4,
    color: '#3b82f6',
    fontSize: 24,
    fontFamily: 'Arial, sans-serif'
  });
  const [clearTrigger, setClearTrigger] = useState(0);
  const [isAIGrading, setIsAIGrading] = useState(false);
  const [savedSrsIds, setSavedSrsIds] = useState<Record<string, boolean>>({});
  const [isSavingAllSrs, setIsSavingAllSrs] = useState(false);

  const lang = activeLang === 'CN' ? 'CN' : 'EN';
  const wordbookLang = normalizeWordbookLang(lang);
  const fullVocab = lang === 'CN' ? allCNVocab : allENVocab;
  const levels = ['ALL', ...Array.from(new Set(fullVocab.map(v => v.level)))];

  const isWordInSrs = (word: VocabWord) =>
    Boolean(savedSrsIds[word.id]) || isWordSavedInWordbook(wordbookLang, word.word);

  const handleSaveSingleWordToSrs = async (word: VocabWord) => {
    try {
      await saveWordToWordbook({
        lang: wordbookLang,
        word: word.word,
        reading: lang === 'CN' ? word.pinyin : word.phonetic,
        meaningTh: word.translations.join(', '),
        source: 'vocab_exam',
        sourceLabel: `สอบศัพท์ (${levelFilter === 'ALL' ? lang : levelFilter})`,
      });
      setSavedSrsIds((prev) => ({ ...prev, [word.id]: true }));
    } catch (err) {
      console.error('Failed to save missed word to SRS:', err);
    }
  };

  const handleSaveAllMissedToSrs = async (missedList: VocabWord[]) => {
    if (missedList.length === 0 || isSavingAllSrs) return;
    setIsSavingAllSrs(true);
    try {
      const nextSaved: Record<string, boolean> = {};
      for (const w of missedList) {
        await saveWordToWordbook({
          lang: wordbookLang,
          word: w.word,
          reading: lang === 'CN' ? w.pinyin : w.phonetic,
          meaningTh: w.translations.join(', '),
          source: 'vocab_exam',
          sourceLabel: `สอบศัพท์ (${levelFilter === 'ALL' ? lang : levelFilter})`,
        });
        nextSaved[w.id] = true;
      }
      setSavedSrsIds((prev) => ({ ...prev, ...nextSaved }));
    } catch (err) {
      console.error('Failed to save all missed words to SRS:', err);
    } finally {
      setIsSavingAllSrs(false);
    }
  };

  const filteredWords = levelFilter === 'ALL' ? fullVocab : fullVocab.filter(v => v.level === levelFilter);

  const [selectedVoice, setSelectedVoice] = useState(lang === 'CN' ? 'zh-CN-XiaoxiaoNeural' : 'en-US-ChristopherNeural');
  const [speakingRate, setSpeakingRate] = useState('default');
  const [autoRepeat, setAutoRepeat] = useState(false);
  const [history, setHistory] = useState<VocabTestResultRecord[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [byokQuota, setByokQuota] = useState(() => getByokQuotaStatus('vocab_exam'));
  const [isSignedIn, setIsSignedIn] = useState<boolean>(() => Boolean(auth.currentUser));
  const [needsLoginMsg, setNeedsLoginMsg] = useState(false);
  const [gradingNotice, setGradingNotice] = useState<{
    type: 'byok' | 'credits' | 'local_no_trans' | 'fallback_error';
    text: string;
  } | null>(null);
  const [fallbackModal, setFallbackModal] = useState<{ open: boolean; reason: QuotaFallbackReason }>({
    open: false,
    reason: 'byok_daily_exhausted',
  });

  useEffect(() => {
    const refreshQuota = () => {
      setIsSignedIn(Boolean(auth.currentUser));
      setByokQuota(getByokQuotaStatus('vocab_exam'));
    };
    syncByokDailyUsageWithFirestore().then(refreshQuota);
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setIsSignedIn(Boolean(user));
      if (user) setNeedsLoginMsg(false);
      refreshQuota();
    });
    window.addEventListener('byok_key_updated', refreshQuota);
    window.addEventListener('byok_quota_updated', refreshQuota);
    return () => {
      unsubAuth();
      window.removeEventListener('byok_key_updated', refreshQuota);
      window.removeEventListener('byok_quota_updated', refreshQuota);
    };
  }, []);

  const fetchHistory = async () => {
    const list = await loadVocabTestResultsHistory();
    setHistory(list);
  };
  useEffect(() => {
    fetchHistory();
  }, []);

  useEffect(() => {
    setSelectedVoice(lang === 'CN' ? 'zh-CN-XiaoxiaoNeural' : 'en-US-ChristopherNeural');
  }, [lang]);

  let parsedStart = 0;
  let parsedEnd = filteredWords.length;
  try {
    const parts = scopeRange.split('-');
    if (parts.length === 2) {
      parsedStart = Math.max(0, parseInt(parts[0]) - 1);
      parsedEnd = Math.max(parsedStart, parseInt(parts[1]));
    } else if (parts.length === 1 && parts[0].trim() !== '') {
      parsedEnd = parseInt(parts[0]);
    }
  } catch(e) {}

  if (isNaN(parsedStart)) parsedStart = 0;
  if (isNaN(parsedEnd)) parsedEnd = filteredWords.length;

  const estimatedCount = Math.max(0, Math.min(filteredWords.length - parsedStart, parsedEnd - parsedStart));

  // Ref for timer
  const timerRef = useRef<any>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const speakWord = async (wordText: string, customRateParam?: string) => {
    // Cancel any current built-in speech synthesis or custom audio playback
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
      } catch (e) {}
    }

    const rate = customRateParam || speakingRate;

    const playAudioWithRetry = async (textToPlay: string, rateVal: string, isSecondPlay = false) => {
      if (!isUserSignedIn()) {
        playLocalFallback(textToPlay, rateVal);
        return false;
      }
      try {
        const response = await fetch('/api/synthesize', {
          method: 'POST',
          headers: await getFirebaseAuthHeaders(),
          body: JSON.stringify({ 
            text: textToPlay, 
            lang: lang === 'CN' ? 'CN' : 'EN',
            voice: selectedVoice,
            rate: rateVal
          })
        });
        if (!response.ok) {
          throw new Error(`TTS HTTP ${response.status}`);
        }
        const data = await response.json();
        if (data.audio) {
          const audio = new Audio(`data:audio/mp3;base64,${data.audio}`);
          audioRef.current = audio;
          await audio.play();
          
          // If autoRepeat is true and this is the first play, wait for this audio to end and play again
          if (autoRepeat && !isSecondPlay && !customRateParam) {
            audio.onended = () => {
              setTimeout(() => {
                playAudioWithRetry(textToPlay, rateVal, true);
              }, 1200);
            };
          }
          return true;
        } else {
          throw new Error('No audio data received');
        }
      } catch (e) {
        console.error('TTS error', e);
        playLocalFallback(textToPlay, rateVal);
        return false;
      }
    };

    await playAudioWithRetry(wordText, rate);
  };

  const playLocalFallback = (text: string, rateVal: string) => {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang === 'CN' ? 'zh-CN' : 'en-US';
        
        // Map rate value to speech synthesis rate (0.1 to 10)
        if (rateVal === '-15%' || rateVal === '-20%') {
          utterance.rate = 0.8;
        } else if (rateVal === '-30%' || rateVal === '-35%') {
          utterance.rate = 0.65;
        } else {
          utterance.rate = 1.0;
        }
        
        window.speechSynthesis.speak(utterance);
        
        if (autoRepeat) {
          utterance.onend = () => {
            setTimeout(() => {
              const utterance2 = new SpeechSynthesisUtterance(text);
              utterance2.lang = lang === 'CN' ? 'zh-CN' : 'en-US';
              if (rateVal === '-15%' || rateVal === '-20%') {
                utterance2.rate = 0.8;
              } else if (rateVal === '-30%' || rateVal === '-35%') {
                utterance2.rate = 0.65;
              } else {
                utterance2.rate = 1.0;
              }
              window.speechSynthesis.speak(utterance2);
            }, 1200);
          };
        }
      } catch (err) {
        console.error('Fallback speech synthesis failed', err);
      }
    }
  };

  const startExam = async () => {
    if (!auth.currentUser) {
      setNeedsLoginMsg(true);
      return;
    }
    setNeedsLoginMsg(false);
    setGradingNotice(null);

    // Filter by level
    const filtered = levelFilter === 'ALL' ? fullVocab : fullVocab.filter(v => v.level === levelFilter);
    
    // Parse scope (e.g. 1-20)
    let start = 0, end = filtered.length;
    try {
      const parts = scopeRange.split('-');
      if (parts.length === 2) {
        start = Math.max(0, parseInt(parts[0]) - 1);
        end = Math.max(start, parseInt(parts[1]));
      } else if (parts.length === 1 && parts[0].trim() !== '') {
        end = parseInt(parts[0]);
      }
    } catch(e) {}
    
    if (isNaN(start)) start = 0;
    if (isNaN(end)) end = filtered.length;
    
    let scopeWords = filtered.slice(start, end);
    // Randomize
    scopeWords = scopeWords.sort(() => Math.random() - 0.5);
    
    // Take all words in range (previously limited to 20 words)
    const finalWords = scopeWords;

    if (finalWords.length === 0) {
      console.warn("ไม่มีคำศัพท์ในช่วงที่เลือกครับ");
      return;
    }

    // Check BYOK free daily quota OR credit balance before starting
    const latestQuota = getByokQuotaStatus('vocab_exam');
    setByokQuota(latestQuota);
    if (!latestQuota.canUseFree) {
      try {
        const subState = await loadUserSubscription();
        if (getTotalCredits(subState) < 1) {
          setFallbackModal({
            open: true,
            reason: 'insufficient_credits',
          });
          return;
        }
      } catch (e) {
        console.error('Check credit error:', e);
      }
    }
    
    setExamWords(finalWords);
    setCurrentIndex(0);
    setAnswers({});
    setTimeLeft(30);
    setExamState('TESTING');
    
    // Start first word
    speakWord(finalWords[0].word);
  };

  // Timer effect
  useEffect(() => {
    if (examState === 'TESTING') {
      timerRef.current = setInterval(() => {
        setTimeLeft((prev) => prev - 1);
      }, 1000);
    }
    return () => clearInterval(timerRef.current);
  }, [examState]);

  useEffect(() => {
    if (timeLeft <= 0 && examState === 'TESTING') {
      handleNextWord();
    }
  }, [timeLeft, examState]);

  const handleNextWord = () => {
    if (currentIndex < examWords.length - 1) {
      const nextIdx = currentIndex + 1;
      setCurrentIndex(nextIdx);
      setTimeLeft(30);
      speakWord(examWords[nextIdx].word);
    } else {
      finishExam();
    }
  };

  const toggleOverrideTranslation = (wordId: string) => {
    setAnswers(prev => ({
      ...prev,
      [wordId]: {
        ...prev[wordId],
        isTranslationCorrect: true
      }
    }));
  };

  const finishExam = async (forceUseCredits = false) => {
    clearInterval(timerRef.current);

    if (!auth.currentUser) {
      setNeedsLoginMsg(true);
      return;
    }

    const preliminaryAnswers: Record<string, Answer> = {};
    let evaluatedAnswers: Record<string, Answer> = {};
    const apiPayload: any[] = [];
    
    examWords.forEach(word => {
      const userAns = answers[word.id] || { wordId: word.id, userWord: '', userTranslation: '' };
      const isWordCorrect = userAns.userWord.trim().toLowerCase() === word.word.trim().toLowerCase();
      
      preliminaryAnswers[word.id] = {
        ...userAns,
        isWordCorrect,
        isTranslationCorrect: false
      };

      if (userAns.userTranslation.trim() !== '') {
        apiPayload.push({
          wordId: word.id,
          targetWord: word.word,
          officialTranslations: word.translations,
          userTranslation: userAns.userTranslation.trim()
        });
      }
    });

    const quota = getByokQuotaStatus('vocab_exam');
    const byokKey = getStoredByokKey();
    const shouldTryByok = !forceUseCredits && quota.hasKey && quota.canUseFree && Boolean(byokKey);

    if (apiPayload.length > 0 && !shouldTryByok) {
      if (!forceUseCredits && quota.hasKey && !quota.canUseFree) {
        setFallbackModal({ open: true, reason: 'byok_daily_exhausted' });
        return;
      }

      // Deduct 1 credit for submitting vocab exam via server paid key
      const { success } = await deductCredit('vocab_exam');
      if (!success) {
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
    }
    
    setAnswers(preliminaryAnswers);
    setIsAIGrading(true);
    let abortedForFallback = false;

    try {
      if (apiPayload.length > 0) {
        const response = await fetch('/api/grade-vocab', {
          method: 'POST',
          headers: await getFirebaseAuthHeaders(),
          body: JSON.stringify({
            answers: apiPayload,
            lang,
            useByokQuota: shouldTryByok,
            byokKey: shouldTryByok ? byokKey : null,
          })
        });
        if (!response.ok) {
          const errBody = await response.json().catch(() => ({}));
          if (!shouldTryByok) {
            void loadUserSubscription(true);
          }
          if (response.status === 402 || errBody.insufficientCredits) {
            abortedForFallback = true;
            setFallbackModal({ open: true, reason: 'insufficient_credits' });
            return;
          }
          if (response.status === 401 || errBody.authRequired) {
            abortedForFallback = true;
            setNeedsLoginMsg(true);
            return;
          }
          if (shouldTryByok && (response.status === 429 || errBody.byokQuotaExhausted || errBody.byokInvalidKey)) {
            abortedForFallback = true;
            setFallbackModal({ open: true, reason: 'byok_google_429' });
            return;
          }
          if (shouldTryByok && (response.status === 503 || response.status === 504 || errBody.serviceUnavailable)) {
            abortedForFallback = true;
            setFallbackModal({ open: true, reason: 'byok_google_503' });
            return;
          }
          throw new Error(errBody.error || "HTTP " + response.status);
        }
        const aiResults = await response.json();

        if (shouldTryByok) {
          await consumeByokFreeQuota('vocab_exam');
          const nextQuota = getByokQuotaStatus('vocab_exam');
          setByokQuota(nextQuota);
          setGradingNotice({
            type: 'byok',
            text: `ตรวจคำแปลด้วย AI สำเร็จ (สิทธิ์ฟรี BYOK) • สิทธิ์สอบศัพท์${nextQuota.currentCycleNounThai}เหลือ ${nextQuota.remaining}/${nextQuota.limit} ครั้ง`,
          });
        } else {
          void loadUserSubscription(true);
          setGradingNotice({
            type: 'credits',
            text: 'ตรวจคำแปลด้วย AI สำเร็จ (หัก 1 เครดิต)',
          });
        }
        
        const finalAnswers = { ...preliminaryAnswers };
        if (Array.isArray(aiResults)) {
          aiResults.forEach(res => {
            if (finalAnswers[res.wordId]) {
              finalAnswers[res.wordId].isTranslationCorrect = res.isTranslationCorrect;
            }
          });
        }
        setAnswers(finalAnswers);
        evaluatedAnswers = finalAnswers;
      } else {
        evaluatedAnswers = preliminaryAnswers;
        setGradingNotice({
          type: 'local_no_trans',
          text: 'ไม่ได้พิมพ์คำแปลภาษาไทย จึงตรวจเฉพาะการสะกดคำอัตโนมัติ (ไม่หักสิทธิ์ BYOK หรือเครดิต)',
        });
      }
    } catch (e) {
      console.error("AI grading failed", e);
      if (apiPayload.length > 0 && !shouldTryByok) {
        void loadUserSubscription(true);
      }
      const fallbackAnswers = { ...preliminaryAnswers };
      examWords.forEach(w => {
         const userT = (fallbackAnswers[w.id]?.userTranslation || '').trim().toLowerCase();
         if (userT) {
           fallbackAnswers[w.id].isTranslationCorrect = w.translations.some(t => {
             const cleanT = t.trim().toLowerCase();
             if (cleanT.includes(userT) || userT.includes(cleanT)) return true;
             
             const prefixes = /^(การ|ความ|ที่|จะ|น่า|ให้|ถูก|โดน|ผู้|นัก|เครื่อง|ของ)/g;
             const suffixes = /(ๆ|แล้ว|เลย|มาก|ที่สุด|ขึ้น|ลง|ไป|มา|อย่าง)$/g;
             const userCore = userT.replace(prefixes, '').replace(suffixes, '').trim();
             const cleanCore = cleanT.replace(prefixes, '').replace(suffixes, '').trim();
             
             if (userCore.length >= 2 && cleanCore.includes(userCore)) return true;
             if (cleanCore.length >= 2 && userCore.includes(cleanCore)) return true;
             
             return false;
           });
         }
      });
      setAnswers(fallbackAnswers);
      evaluatedAnswers = fallbackAnswers;
      const errReason = e instanceof Error && e.message ? ` (${e.message.slice(0, 120)})` : '';
      setGradingNotice({
        type: 'fallback_error',
        text: `เชื่อมต่อ AI ตรวจคำแปลไม่สำเร็จชั่วคราว${errReason} จึงใช้การตรวจคำแปลเบื้องต้นแทน (ไม่ได้หักสิทธิ์ BYOK)`,
      });
    } finally {
      setIsAIGrading(false);
      if (!abortedForFallback) {
        setExamState('RESULT');
        
        let finalCorrectWords = 0;
        let finalCorrectTrans = 0;
        const items: any[] = [];
        examWords.forEach(w => {
          const ans = evaluatedAnswers[w.id];
          if (ans?.isWordCorrect) finalCorrectWords++;
          if (ans?.isTranslationCorrect) finalCorrectTrans++;
          items.push({
            wordId: w.id,
            targetWord: w.word,
            targetTranslation: w.translations[0] || '',
            userWord: ans?.userWord || '',
            userTranslation: ans?.userTranslation || '',
            isWordCorrect: !!ans?.isWordCorrect,
            isTranslationCorrect: !!ans?.isTranslationCorrect
          });
        });
        saveVocabTestResult({
          lang,
          levelFilter,
          scopeRange,
          correctWords: finalCorrectWords,
          correctTrans: finalCorrectTrans,
          totalQuestions: examWords.length,
          items,
          createdAt: Date.now()
        });
      }
    }
  };

  const currentWordObj = examWords[currentIndex];
  const currentAnswer = currentWordObj ? (answers[currentWordObj.id] || { wordId: currentWordObj.id, userWord: '', userTranslation: '' }) : null;

  const handleAnswerChange = (field: 'userWord' | 'userTranslation', value: string) => {
    if (!currentWordObj) return;
    setAnswers({
      ...answers,
      [currentWordObj.id]: {
        ...(answers[currentWordObj.id] || { wordId: currentWordObj.id, userWord: '', userTranslation: '' }),
        [field]: value
      }
    });
  };

  // Calculate scores for Result page
  const totalQuestions = examWords.length;
  let correctWords = 0;
  let correctTrans = 0;
  
  if (examState === 'RESULT') {
    examWords.forEach(word => {
      if (answers[word.id]?.isWordCorrect) correctWords++;
      if (answers[word.id]?.isTranslationCorrect) correctTrans++;
    });
  }

  return (
    <div className="flex flex-col h-full w-full relative">
      
      <div className="fixed bottom-24 right-4 z-50 pointer-events-none flex flex-col items-end">
        <div className="pointer-events-auto">
          <AnnotationToolbar
            state={annotationState}
            onChange={setAnnotationState}
            onClear={() => setClearTrigger(prev => prev + 1)}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto pt-6 px-4 pb-32">
        {examState === 'SETUP' && (
          <div className="max-w-5xl mx-auto flex justify-end mb-4">
             <button
                id="tutorial-vocab-exam-history-btn"
                onClick={async () => {
                  await fetchHistory();
                  setShowHistoryModal(true);
                }}
                className="flex items-center gap-2 px-4 py-2 bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold rounded-2xl shadow-sm hover:bg-indigo-100 transition-all text-sm"
              >
                <History size={18} /> ประวัติการสอบศัพท์ล่าสุด (30 ครั้ง)
              </button>
          </div>
        )}
        <div className="max-w-5xl mx-auto flex flex-col md:flex-row gap-6 h-full min-h-[500px]">
          
          {/* Sidebar */}
          {examState === 'SETUP' && (
            <div className="w-full md:w-64 shrink-0 flex flex-col gap-4">
              <div className="bg-white/80 backdrop-blur-md p-5 rounded-2xl shadow-sm border border-white/50">
                <div className="flex items-center gap-2 mb-4 text-indigo-700 font-bold">
                  <Settings size={20} />
                  <h3>ตั้งค่าการสอบ</h3>
                </div>
                
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-600 mb-2">ระดับคำศัพท์</label>
                  <select 
                    id="tutorial-exam-level-filter"
                    value={levelFilter}
                    onChange={(e) => setLevelFilter(e.target.value)}
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {levels.map(l => (
                      <option key={l} value={l}>{l === 'ALL' ? 'ทั้งหมด' : l}</option>
                    ))}
                  </select>
                </div>
                
                <div id="tutorial-exam-word-range" className="mb-4">
                  <label className="block text-sm font-medium text-gray-600 mb-2">
                    ช่วงคำที่สอบ (มีทั้งหมด {filteredWords.length} คำ)
                  </label>
                  <input 
                    type="text" 
                    value={scopeRange}
                    onChange={(e) => setScopeRange(e.target.value)}
                    placeholder={`1-${filteredWords.length}`}
                    className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="text-xs text-gray-400 mt-1">ระบุ เช่น 1-50 หรือ 1-{filteredWords.length}</p>
                </div>

                <div className="border-t border-gray-100 my-4 pt-4">
                  <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">ตั้งค่าเสียงออกเสียง</h4>
                  
                  <div className="mb-3">
                    <label className="block text-xs font-medium text-gray-500 mb-1 flex items-center gap-1">
                      <Languages size={12} />
                      ผู้พูด & สำเนียง
                    </label>
                    <select 
                      id="tutorial-exam-voice-select"
                      value={selectedVoice}
                      onChange={(e) => setSelectedVoice(e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {lang === 'CN' ? (
                        <>
                          <option value="zh-CN-XiaoxiaoNeural">👩 Xiaoxiao (หญิง - มาตรฐาน)</option>
                          <option value="zh-CN-YunyangNeural">👨 Yunyang (ชาย - คมชัด/เป็นธรรมชาติ)</option>
                        </>
                      ) : (
                        <>
                          <option value="en-US-ChristopherNeural">👨 Christopher (ชาย - คมชัดมาตรฐาน)</option>
                          <option value="en-US-GuyNeural">👨 Guy (ชาย - นุ่มนวล)</option>
                          <option value="en-US-JennyNeural">👩 Jenny (หญิง - คมชัด)</option>
                          <option value="en-US-AriaNeural">👩 Aria (หญิง - สดใส)</option>
                          <option value="en-GB-SoniaNeural">👩 Sonia (หญิง - บริติช UK)</option>
                        </>
                      )}
                    </select>
                  </div>

                  <div className="mb-3">
                    <label className="block text-xs font-medium text-gray-500 mb-1 flex items-center gap-1">
                      <Sliders size={12} />
                      ความเร็วเริ่มต้น
                    </label>
                    <select 
                      id="tutorial-exam-speed-select"
                      value={speakingRate}
                      onChange={(e) => setSpeakingRate(e.target.value)}
                      className="w-full bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="default">ปกติ (100%)</option>
                      <option value="-15%">ช้าเล็กน้อย (85%)</option>
                      <option value="-30%">ช้าลงมาก (70%)</option>
                    </select>
                  </div>

                  <div className="mb-1">
                    <label id="tutorial-exam-auto-repeat" className="flex items-center gap-2 cursor-pointer py-1 select-none">
                      <input 
                        type="checkbox"
                        checked={autoRepeat}
                        onChange={(e) => setAutoRepeat(e.target.checked)}
                        className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 h-3.5 w-3.5"
                      />
                      <span className="text-xs font-medium text-gray-600">ออกเสียง 2 รอบอัตโนมัติ</span>
                    </label>
                    <p className="text-[10px] text-gray-400 ml-5.5">เว้นช่องไฟ 1.2 วินาทีระหว่างรอบ</p>
                  </div>
                </div>

                <div id="tutorial-vocab-exam-byok-strip">
                  {!isSignedIn ? (
                    <div className="mb-3 p-3 rounded-xl border border-rose-200 bg-rose-50/90 text-xs text-rose-800 space-y-2">
                      <div className="flex items-start gap-1.5 font-semibold">
                        <Lock size={14} className="shrink-0 mt-0.5 text-rose-600" />
                        <span>กรุณาเข้าสู่ระบบด้วย Google ก่อนเริ่มสอบศัพท์ (ระบบใช้ AI ตรวจคำแปล)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openLoginModal()}
                        className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <LogIn size={14} /> เข้าสู่ระบบด้วย Google
                      </button>
                    </div>
                  ) : byokQuota.hasKey ? (
                    <div className={`mb-3 px-3 py-2 rounded-xl border flex items-center justify-between text-xs ${
                      byokQuota.canUseFree
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}>
                      <span className="flex items-center gap-1.5 font-semibold">
                        <Key size={13} />
                        {byokQuota.canUseFree ? `สิทธิ์ฟรี BYOK ${byokQuota.currentCycleNounThai}` : `ครบสิทธิ์ฟรี BYOK ${byokQuota.currentCycleNounThai}`}
                      </span>
                      <span className="font-bold px-2 py-0.5 rounded-md bg-white/80">
                        {byokQuota.canUseFree
                          ? `ฟรี! เหลือ ${byokQuota.remaining}/${byokQuota.limit}`
                          : `เหลือ 0/${byokQuota.limit} (1 เครดิต)`}
                      </span>
                    </div>
                  ) : (
                    <div className="mb-3 px-3 py-2 bg-amber-50 border border-amber-200/80 rounded-xl flex items-center justify-between text-xs text-amber-800">
                      <span className="flex items-center gap-1.5 font-medium">
                        ⚡ ค่าส่งตรวจข้อสอบ
                      </span>
                      <span className="font-bold bg-amber-200/80 px-2 py-0.5 rounded-md text-amber-900">
                        1 เครดิต / ครั้ง
                      </span>
                    </div>
                  )}
                </div>

                {needsLoginMsg && isSignedIn === false && (
                  <div className="mb-3 text-[11px] font-semibold text-rose-700 text-center">
                    ต้องเข้าสู่ระบบก่อนจึงจะเริ่มสอบหรือใช้ BYOK ได้ครับ
                  </div>
                )}

                <button 
                  id="tutorial-exam-start-btn"
                  onClick={startExam}
                  className={`w-full flex items-center justify-center gap-2 font-bold py-3 rounded-xl transition-all shadow-sm hover:shadow active:scale-[0.99] ${
                    !isSignedIn
                      ? 'bg-slate-300 text-slate-600 hover:bg-slate-400/80'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                  }`}
                >
                  <Play size={18} /> เริ่มสอบ ({estimatedCount} คำ)
                </button>
              </div>
            </div>
          )}

          {/* Main Area */}
          <div className="flex-1 flex flex-col h-full min-h-[400px]">
            {isAIGrading && (
              <div className="w-full h-full flex flex-col items-center justify-center bg-white/80 backdrop-blur-sm rounded-2xl shadow-sm border border-white/50 p-6 md:p-12 relative">
                 <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-b-4 border-indigo-600 mb-4"></div>
                 <h2 className="text-2xl font-bold text-indigo-700">กำลังให้ AI ตรวจคำแปล...</h2>
                 <p className="text-gray-500 mt-2">โปรดรอสักครู่ ระบบกำลังพิจารณาความหมาย</p>
              </div>
            )}

            {!isAIGrading && examState === 'SETUP' && (
              <AnnotatableArea
                id={`vocab_exam_scratchpad_${lang}`}
                annotationState={annotationState}
                clearTrigger={clearTrigger}
                isActive={annotationState.activeTool !== 'none'}
                className="w-full h-full min-h-[500px] bg-white/60 backdrop-blur-sm rounded-2xl shadow-sm border border-white/50 flex flex-col"
              >
                <div className="p-8 h-full flex flex-col items-center justify-center text-center opacity-40 select-none">
                  <FileSignature size={64} className="text-gray-400 mb-4" />
                  <h2 className="text-2xl font-bold text-gray-500 mb-2">กระดานทด (Scratchpad)</h2>
                  <p className="max-w-md">พื้นที่นี้ให้คุณสามารถใช้แถบเครื่องมือด้านบนเพื่อวาดเขียน พิมพ์ หรือทดเลขได้อย่างอิสระ เมื่อพร้อมแล้ว กด "เริ่มสอบ" ที่เมนูด้านซ้ายได้เลยครับ</p>
                </div>
              </AnnotatableArea>
            )}

            {!isAIGrading && examState === 'TESTING' && currentWordObj && (
              <div className="w-full h-full flex flex-col items-center justify-center bg-white/80 backdrop-blur-sm rounded-2xl shadow-sm border border-white/50 p-6 md:p-12 relative">
                
                {/* Timer & Progress */}
                <div className="absolute top-6 left-6 flex items-center gap-2.5 flex-wrap">
                  <span className="text-sm font-medium text-gray-500">
                    ข้อ {currentIndex + 1} / {examWords.length}
                  </span>
                  {byokQuota.hasKey && (
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                      byokQuota.canUseFree
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-amber-50 border-amber-200 text-amber-700'
                    }`}>
                      <Key size={11} />
                      BYOK เหลือ {byokQuota.remaining}/{byokQuota.limit} {byokQuota.currentCycleNounThai}
                    </span>
                  )}
                </div>
                <div className={`absolute top-6 right-6 text-2xl font-bold ${timeLeft <= 5 ? 'text-red-500' : 'text-indigo-600'}`}>
                  00:{timeLeft.toString().padStart(2, '0')}
                </div>
                
                <div className="w-full max-w-lg">
                  <div className="flex flex-col items-center mb-8">
                    <span className="text-xs font-semibold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full mb-3">
                      เลือกวิธีฟังเพื่อช่วยสะกดคำศัพท์ให้ชัดเจนขึ้น 🔊
                    </span>
                    
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      {/* Normal Speed */}
                      <button 
                        onClick={() => speakWord(currentWordObj.word, 'default')}
                        className="flex items-center gap-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold px-4 py-2.5 rounded-xl border border-indigo-200 shadow-sm transition-all active:scale-95 text-xs"
                        title="ฟังความเร็วปกติ"
                      >
                        <Volume2 size={16} />
                        <span>ฟังปกติ</span>
                      </button>

                      {/* Slow Speed (Turtle 🐢) */}
                      <button 
                        id="tutorial-vocab-exam-slow-btn"
                        onClick={() => speakWord(currentWordObj.word, '-25%')}
                        className="flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 font-bold px-4 py-2.5 rounded-xl border border-amber-200 shadow-sm transition-all active:scale-95 text-xs"
                        title="ฟังความเร็วช้าพิเศษ 🐢"
                      >
                        <span className="text-base leading-none">🐢</span>
                        <span>ฟังช้าๆ (Slow)</span>
                      </button>

                      {/* Repeat Twice */}
                      <button 
                        onClick={async () => {
                          speakWord(currentWordObj.word, 'default');
                          setTimeout(() => {
                            speakWord(currentWordObj.word, 'default');
                          }, 1500);
                        }}
                        className="flex items-center gap-1.5 bg-sky-50 hover:bg-sky-100 text-sky-700 font-bold px-4 py-2.5 rounded-xl border border-sky-200 shadow-sm transition-all active:scale-95 text-xs"
                        title="ฟังซ้ำ 2 รอบติดกัน"
                      >
                        <RotateCcw size={14} />
                        <span>ฟังซ้ำ 2 รอบ</span>
                      </button>
                    </div>
                  </div>
                  
                  <div className="bg-yellow-50 text-yellow-800 text-xs p-3 rounded-lg border border-yellow-200 mb-6 text-center">
                    <b>หมายเหตุ:</b> หากคำศัพท์มีคำแปลหลายคำ ให้เขียนคำแปลอันไหนก็ได้มา 1 อันเท่านั้น
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">คำศัพท์</label>
                      <input 
                        type="text"
                        value={currentAnswer?.userWord || ''}
                        onChange={(e) => handleAnswerChange('userWord', e.target.value)}
                        placeholder={lang === 'CN' ? 'พิมพ์ตัวจีน...' : 'Type English word...'}
                        className="w-full text-xl p-4 bg-white border-2 border-gray-200 rounded-xl focus:outline-none focus:border-indigo-500"
                        autoFocus
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">คำแปล</label>
                      <input 
                        type="text"
                        value={currentAnswer?.userTranslation || ''}
                        onChange={(e) => handleAnswerChange('userTranslation', e.target.value)}
                        placeholder="พิมพ์คำแปลภาษาไทย..."
                        className="w-full text-xl p-4 bg-white border-2 border-gray-200 rounded-xl focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  {needsLoginMsg && (
                    <div className="mt-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
                      <span>กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนส่งคำตอบให้ AI ตรวจ</span>
                      <button
                        type="button"
                        onClick={() => openLoginModal()}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold shrink-0 cursor-pointer"
                      >
                        เข้าสู่ระบบ
                      </button>
                    </div>
                  )}

                  <div className="mt-8 flex justify-end">
                    <button 
                      onClick={handleNextWord}
                      className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 py-3 rounded-xl transition-all shadow-md hover:shadow-lg active:scale-95"
                    >
                      {currentIndex === examWords.length - 1 ? (
                        <>
                          <span>
                            {byokQuota.canUseFree
                              ? `ส่งคำตอบ (ฟรี BYOK · เหลือ ${byokQuota.remaining}/${byokQuota.limit})`
                              : 'ส่งคำตอบ (ใช้ 1 เครดิต ⚡)'}
                          </span>
                          <ArrowRight size={20} />
                        </>
                      ) : (
                        <>
                          <span>ข้อถัดไป</span>
                          <ArrowRight size={20} />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {!isAIGrading && examState === 'RESULT' && (
              <div className="w-full bg-white/80 backdrop-blur-sm rounded-2xl shadow-sm border border-white/50 p-6 md:p-8">
                <div className="text-center mb-8">
                  <h2 className="text-3xl font-bold text-gray-800 mb-2">สรุปผลการสอบ</h2>
                  <div className="flex justify-center gap-8 mt-6">
                    <div className="bg-green-50 text-green-700 px-6 py-4 rounded-2xl border border-green-200 flex flex-col items-center">
                      <span className="text-sm font-medium mb-1">ศัพท์ถูก</span>
                      <span className="text-4xl font-black">{correctWords}<span className="text-lg text-green-600/70">/{totalQuestions}</span></span>
                    </div>
                    <div className="bg-blue-50 text-blue-700 px-6 py-4 rounded-2xl border border-blue-200 flex flex-col items-center">
                      <span className="text-sm font-medium mb-1">แปลถูก</span>
                      <span className="text-4xl font-black">{correctTrans}<span className="text-lg text-blue-600/70">/{totalQuestions}</span></span>
                    </div>
                  </div>

                  {/* Live BYOK Quota & Grading Notice */}
                  {(gradingNotice || byokQuota.hasKey) && (
                    <div className="mt-5 max-w-xl mx-auto flex flex-col items-center gap-2">
                      {gradingNotice && (
                        <div className={`w-full px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 ${
                          gradingNotice.type === 'byok'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : gradingNotice.type === 'fallback_error'
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}>
                          {gradingNotice.type === 'byok' ? <Key size={15} className="shrink-0 text-emerald-600" /> : <Info size={15} className="shrink-0" />}
                          <span>{gradingNotice.text}</span>
                        </div>
                      )}
                      {byokQuota.hasKey && (
                        <div className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border text-xs font-bold ${
                          byokQuota.canUseFree
                            ? 'bg-emerald-50/90 border-emerald-200 text-emerald-800'
                            : 'bg-amber-50/90 border-amber-200 text-amber-800'
                        }`}>
                          <Key size={13} />
                          <span>
                            สิทธิ์ฟรี BYOK สอบศัพท์{byokQuota.currentCycleNounThai}: เหลือ {byokQuota.remaining}/{byokQuota.limit} ครั้ง ({byokQuota.cadenceLabelThai})
                            {!byokQuota.canUseFree && ' — ครบโควตารอบนี้แล้ว (ใช้ต่อได้ด้วย 1 เครดิต/ครั้ง)'}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {(() => {
                    const missedWords = examWords.filter(
                      (w) => !answers[w.id]?.isWordCorrect || !answers[w.id]?.isTranslationCorrect
                    );
                    const unsavedMissed = missedWords.filter((w) => !isWordInSrs(w));
                    return (
                      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                        {missedWords.length > 0 && (
                          <button
                            type="button"
                            disabled={unsavedMissed.length === 0 || isSavingAllSrs}
                            onClick={() => handleSaveAllMissedToSrs(unsavedMissed)}
                            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                              unsavedMissed.length === 0
                                ? 'bg-emerald-50 border border-emerald-200 text-emerald-700 cursor-default'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                            }`}
                          >
                            {unsavedMissed.length === 0 ? (
                              <>
                                <Check size={16} />
                                <span>ส่งคำที่ตอบผิดเข้าสมุดศัพท์ SRS ครบแล้ว ({missedWords.length} คำ)</span>
                              </>
                            ) : (
                              <>
                                <BookMarked size={16} />
                                <span>
                                  {isSavingAllSrs
                                    ? 'กำลังบันทึกเข้าสมุดศัพท์ SRS...'
                                    : `ส่งคำที่ตอบผิดเข้าสมุดศัพท์ SRS (${unsavedMissed.length} คำ)`}
                                </span>
                              </>
                            )}
                          </button>
                        )}

                        <button
                          onClick={() => {
                            setGradingNotice(null);
                            setSavedSrsIds({});
                            setExamState('SETUP');
                          }}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 transition-colors cursor-pointer"
                        >
                          <RotateCcw size={16} /> สอบใหม่อีกครั้ง
                        </button>
                      </div>
                    );
                  })()}
                </div>

                <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-2">
                  {examWords.map((word, i) => {
                    const userAns = answers[word.id];
                    const isMissed = !userAns?.isWordCorrect || !userAns?.isTranslationCorrect;
                    const alreadyInSrs = isWordInSrs(word);
                    return (
                      <div key={word.id} className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm flex flex-col md:flex-row gap-4 justify-between items-center">
                        <div className="flex items-start gap-4 min-w-[200px] w-full md:w-auto">
                           <span className="text-gray-400 font-bold w-6 text-right pt-0.5">{i+1}.</span>
                           <div className="flex-1">
                             <div className="text-xl font-bold text-gray-800">{word.word}</div>
                             <div className="text-sm text-gray-500">{lang === 'CN' ? word.pinyin : word.phonetic}</div>
                             {isMissed && (
                               <button
                                 type="button"
                                 disabled={alreadyInSrs}
                                 onClick={() => handleSaveSingleWordToSrs(word)}
                                 className={`mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                                   alreadyInSrs
                                     ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                     : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 cursor-pointer'
                                 }`}
                               >
                                 {alreadyInSrs ? (
                                   <>
                                     <Check size={12} /> อยู่ในสมุด SRS แล้ว
                                   </>
                                 ) : (
                                   <>
                                     <BookMarked size={12} /> + สมุดศัพท์ SRS
                                   </>
                                 )}
                               </button>
                             )}
                           </div>
                        </div>
                        
                        <div className="flex-1 grid grid-cols-2 gap-4 w-full">
                           {/* Word checking */}
                           <div className={`p-3 rounded-lg border ${userAns?.isWordCorrect ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
                              <div className="text-xs text-gray-500 mb-1">คำตอบ (ศัพท์)</div>
                              <div className="flex items-center justify-between">
                                 <span className={!userAns?.userWord ? 'text-gray-400 italic' : 'text-gray-800 font-medium'}>
                                   {userAns?.userWord || 'ไม่ได้ตอบ'}
                                 </span>
                                 {userAns?.isWordCorrect ? <CheckCircle size={18} className="text-green-500"/> : <XCircle size={18} className="text-red-500"/>}
                              </div>
                           </div>

                           {/* Translation checking */}
                           <div className={`p-3 rounded-lg border ${userAns?.isTranslationCorrect ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
                              <div className="text-xs text-gray-500 mb-1">คำตอบ (แปล)</div>
                              <div className="flex items-center justify-between">
                                 <span className={!userAns?.userTranslation ? 'text-gray-400 italic' : 'text-gray-800 font-medium'}>
                                   {userAns?.userTranslation || 'ไม่ได้ตอบ'}
                                 </span>
                                 {userAns?.isTranslationCorrect ? <CheckCircle size={18} className="text-green-500"/> : <XCircle size={18} className="text-red-500"/>}
                              </div>
                              {!userAns?.isTranslationCorrect && (
                                <div className="mt-2 flex flex-col gap-2">
                                  <div className="text-xs text-green-600">
                                    เฉลย: {word.translations.join(', ')}
                                  </div>
                                  {userAns?.userTranslation && (
                                    <button
                                      onClick={() => toggleOverrideTranslation(word.id)}
                                      className="text-xs bg-gray-200 hover:bg-gray-300 text-gray-700 py-1 px-2 rounded w-fit transition-colors pointer-events-auto"
                                    >
                                      ความหมายนี้ฉันถูก (Override)
                                    </button>
                                  )}
                                </div>
                              )}
                           </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {/* History Modal */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 border-b border-gray-100 flex items-center justify-between bg-indigo-50/50">
              <div className="flex items-center gap-3">
                <div className="p-3 bg-indigo-600 text-white rounded-2xl">
                  <Award size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-extrabold text-slate-900">ประวัติการสอบศัพท์</h3>
                  <p className="text-xs text-slate-500">เก็บสถิติสูงสุด 30 ครั้งล่าสุด</p>
                </div>
              </div>
              <button onClick={() => setShowHistoryModal(false)} className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-all">
                <X size={20} />
              </button>
            </div>
            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              {history.length === 0 ? (
                <div className="text-center py-12 text-gray-400">
                  <History size={48} className="mx-auto mb-3 opacity-40" />
                  <p className="font-bold text-gray-600">ยังไม่มีประวัติการสอบ</p>
                  <p className="text-xs text-gray-400 mt-1">เมื่อทำสอบศัพท์เสร็จ ผลสอบจะถูกเก็บบันทึกทันที</p>
                </div>
              ) : (
                history.map((rec) => (
                  <details key={rec.id} className="bg-slate-50 rounded-2xl border border-slate-100 flex flex-col group overflow-hidden">
                    <summary className="p-4 flex flex-col gap-3 cursor-pointer select-none outline-none">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-1 bg-indigo-100 text-indigo-800 text-xs font-black rounded-lg uppercase">
                            {rec.lang} : {rec.levelFilter} ({rec.scopeRange})
                          </span>
                          <span className="text-xs text-gray-400 font-medium">
                            {new Date(rec.createdAt).toLocaleString('th-TH')}
                          </span>
                        </div>
                        <span className="text-xs font-bold text-gray-500">จำนวน {rec.totalQuestions} คำ</span>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div className="bg-green-50 text-green-700 px-3 py-2 rounded-xl flex justify-between items-center">
                           <span className="text-sm font-medium">ศัพท์ถูก</span>
                           <span className="font-black">{rec.correctWords}</span>
                        </div>
                        <div className="bg-blue-50 text-blue-700 px-3 py-2 rounded-xl flex justify-between items-center">
                           <span className="text-sm font-medium">แปลถูก</span>
                           <span className="font-black">{rec.correctTrans}</span>
                        </div>
                      </div>
                      <div className="text-center mt-2 text-xs text-indigo-500 font-medium group-open:hidden">
                        คลิกเพื่อดูรายละเอียด ▾
                      </div>
                      <div className="text-center mt-2 text-xs text-indigo-500 font-medium hidden group-open:block">
                        ซ่อนรายละเอียด ▴
                      </div>
                    </summary>
                    <div className="px-4 pb-4 border-t border-slate-100 bg-white space-y-2 pt-3">
                      {rec.items && rec.items.map((item, i) => (
                         <div key={item.wordId} className="flex justify-between items-center p-2 rounded-lg bg-slate-50/50 text-sm">
                            <div className="font-medium text-slate-800 w-1/3 truncate">{item.targetWord}</div>
                            <div className="w-1/3 flex items-center justify-center">
                               <span className={`px-2 py-0.5 rounded text-xs ${item.isWordCorrect ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                  ศัพท์ {item.isWordCorrect ? '✔️' : '❌'}
                               </span>
                            </div>
                            <div className="w-1/3 flex items-center justify-end">
                               <span className={`px-2 py-0.5 rounded text-xs ${item.isTranslationCorrect ? 'bg-blue-100 text-blue-700' : 'bg-red-100 text-red-700'}`}>
                                  แปล {item.isTranslationCorrect ? '✔️' : '❌'}
                               </span>
                            </div>
                         </div>
                      ))}
                    </div>
                  </details>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      <ByokQuotaFallbackModal
        isOpen={fallbackModal.open}
        onClose={() => setFallbackModal((prev) => ({ ...prev, open: false }))}
        feature="vocab_exam"
        reason={fallbackModal.reason}
        creditCost={1}
        isBusy={isAIGrading}
        onUseCredits={() => {
          setFallbackModal((prev) => ({ ...prev, open: false }));
          if (examState === 'TESTING') {
            finishExam(true);
          }
        }}
        onRetryByok={
          fallbackModal.reason === 'byok_google_503'
            ? () => {
                setFallbackModal((prev) => ({ ...prev, open: false }));
                if (examState === 'TESTING') {
                  finishExam(false);
                }
              }
            : undefined
        }
      />
    </div>
  );
}
