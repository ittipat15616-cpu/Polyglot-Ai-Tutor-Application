import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  HelpCircle,
  Keyboard,
  Lightbulb,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { CinemaLine } from '../../types/cinema';
import { WordbookEntry } from '../../types/wordbook';
import { formatTimeMMSS } from '../../utils/cinemaUtils';
import {
  buildClozeQuestions,
  computeWordByWordDiff,
  SpeechOrDictationDiffResult,
} from '../../utils/cinemaPracticeUtils';

type PracticeMode = 'dictation' | 'cloze' | 'shadowing';

interface CinemaPracticeLabProps {
  lines: CinemaLine[];
  language: string;
  playbackRate: number;
  savedSrsMap: Map<string, WordbookEntry>;
  onPlaySegment: (
    startSec: number,
    endSec: number,
    rateOverride?: number,
    onEnded?: () => void
  ) => void;
  onPausePlayback: () => void;
  onTapWord: (word: string, line: CinemaLine) => void;
}

const CinemaPracticeLab: React.FC<CinemaPracticeLabProps> = ({
  lines,
  language,
  playbackRate,
  savedSrsMap,
  onPlaySegment,
  onPausePlayback,
  onTapWord,
}) => {
  const [mode, setMode] = useState<PracticeMode>('dictation');
  const [currentIdx, setCurrentIdx] = useState(0);

  // --- Mode 1: Dictation State ---
  const [dictInput, setDictInput] = useState('');
  const [dictDiff, setDictDiff] = useState<SpeechOrDictationDiffResult | null>(null);
  const [dictShowAnswer, setDictShowAnswer] = useState(false);
  const [dictShowThai, setDictShowThai] = useState(true);
  const [dictHintCount, setDictHintCount] = useState(0);
  const [completedDictIds, setCompletedDictIds] = useState<Set<string>>(new Set());

  // --- Mode 2: Cloze State ---
  const [clozeInputMode, setClozeInputMode] = useState<'bank' | 'type'>('bank');
  const [clozeAnswers, setClozeAnswers] = useState<Record<string, string>>({});
  const [clozeTypedInputs, setClozeTypedInputs] = useState<Record<string, string>>({});

  // --- Mode 3: Guided Shadowing State ---
  const [shadowIdx, setShadowIdx] = useState(0);
  const [shadowRate, setShadowRate] = useState<number>(0.9);
  const [shadowAutoRecord, setShadowAutoRecord] = useState(false);
  const [shadowStep, setShadowStep] = useState<'idle' | 'listening_clip' | 'recording' | 'reviewed'>('idle');
  const [shadowInterim, setShadowInterim] = useState('');
  const [shadowTranscript, setShadowTranscript] = useState('');
  const [shadowDiff, setShadowDiff] = useState<SpeechOrDictationDiffResult | null>(null);
  const [shadowError, setShadowError] = useState<string | null>(null);
  const [shadowScores, setShadowScores] = useState<Record<string, number>>({});
  const speechRecRef = useRef<any>(null);

  const practiceLines = useMemo(
    () => lines.filter((l) => l.text.trim().length >= 3),
    [lines]
  );

  // Clamp indices when lines change
  useEffect(() => {
    if (currentIdx >= practiceLines.length && practiceLines.length > 0) {
      setCurrentIdx(0);
    }
    if (shadowIdx >= practiceLines.length && practiceLines.length > 0) {
      setShadowIdx(0);
    }
  }, [practiceLines.length, currentIdx, shadowIdx]);

  // Clean up mic recognition on unmount or mode switch
  const stopShadowMic = useCallback(() => {
    try {
      speechRecRef.current?.stop();
    } catch {}
    speechRecRef.current = null;
  }, []);

  useEffect(() => {
    return () => stopShadowMic();
  }, [stopShadowMic]);

  useEffect(() => {
    if (mode !== 'shadowing') {
      stopShadowMic();
      if (shadowStep === 'recording') setShadowStep('idle');
    }
  }, [mode, stopShadowMic, shadowStep]);

  const currentDictLine = practiceLines[currentIdx] || null;
  const currentShadowLine = practiceLines[shadowIdx] || null;

  const clozeQuestions = useMemo(
    () => buildClozeQuestions(practiceLines, language, savedSrsMap, 12),
    [practiceLines, language, savedSrsMap]
  );

  // Reset per-line Dictation inputs when stepping
  const goToDictLine = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(practiceLines.length - 1, nextIndex));
    setCurrentIdx(clamped);
    setDictInput('');
    setDictDiff(null);
    setDictShowAnswer(false);
    setDictHintCount(0);
    const target = practiceLines[clamped];
    if (target) {
      onPlaySegment(target.startSec, target.endSec, playbackRate);
    }
  };

  const handleCheckDictation = () => {
    if (!currentDictLine || !dictInput.trim()) return;
    const res = computeWordByWordDiff(currentDictLine.text, dictInput, language);
    setDictDiff(res);
    if (res.score >= 80) {
      setCompletedDictIds((prev) => new Set(prev).add(currentDictLine.id));
    }
  };

  const handleRevealHint = () => {
    if (!currentDictLine) return;
    const isZh = language === 'zh' || /[\u4e00-\u9fff]/.test(currentDictLine.text);
    const units = isZh
      ? Array.from(currentDictLine.text.trim())
      : currentDictLine.text.trim().split(/\s+/);
    const nextCount = Math.min(units.length, dictHintCount + (isZh ? 2 : 1));
    setDictHintCount(nextCount);
    const hintPrefix = isZh ? units.slice(0, nextCount).join('') : units.slice(0, nextCount).join(' ');
    setDictInput(hintPrefix + (isZh ? '' : ' '));
  };

  // --- Guided Shadowing Mic ---
  const startShadowRecording = useCallback(
    (targetLine: CinemaLine) => {
      const SpeechRec =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRec) {
        setShadowError(
          'เบราว์เซอร์นี้ไม่รองรับการตรวจเสียงพูดอัตโนมัติ (แนะนำ Chrome หรือ Safari รุ่นล่าสุดครับ)'
        );
        setShadowStep('idle');
        return;
      }

      onPausePlayback();
      stopShadowMic();
      setShadowError(null);
      setShadowInterim('');
      setShadowTranscript('');
      setShadowDiff(null);

      const rec = new SpeechRec();
      rec.lang =
        language === 'zh'
          ? 'zh-CN'
          : language === 'ja'
          ? 'ja-JP'
          : language === 'ko'
          ? 'ko-KR'
          : 'en-US';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      speechRecRef.current = rec;
      setShadowStep('recording');

      let finalText = '';
      rec.onresult = (ev: any) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const piece = String(ev.results[i][0]?.transcript || '');
          if (ev.results[i].isFinal) {
            finalText += (finalText ? ' ' : '') + piece;
          } else {
            interim += piece;
          }
        }
        setShadowInterim(interim.trim());
        const combined = (finalText || interim).trim();
        if (combined) {
          setShadowTranscript(combined);
        }
      };

      rec.onerror = (ev: any) => {
        if (ev?.error === 'not-allowed') {
          setShadowError('กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์เพื่อฝึกพูดตามครับ');
        } else if (ev?.error !== 'aborted') {
          setShadowError('ไม่ได้ยินเสียงพูด ลองกดพูดใหม่อีกครั้งนะครับ');
        }
        setShadowStep('idle');
      };

      rec.onend = () => {
        const spoken = (finalText || '').trim();
        speechRecRef.current = null;
        if (spoken) {
          const diff = computeWordByWordDiff(targetLine.text, spoken, language);
          setShadowTranscript(spoken);
          setShadowDiff(diff);
          setShadowScores((prev) => ({
            ...prev,
            [targetLine.id]: Math.max(prev[targetLine.id] || 0, diff.score),
          }));
          setShadowStep('reviewed');
        } else {
          setShadowStep((cur) => (cur === 'recording' ? 'idle' : cur));
        }
      };

      try {
        rec.start();
      } catch {
        setShadowError('ไม่สามารถเปิดไมโครโฟนได้ในขณะนี้ครับ');
        setShadowStep('idle');
      }
    },
    [language, onPausePlayback, stopShadowMic]
  );

  const playShadowSample = (targetLine: CinemaLine, rateOverride?: number) => {
    stopShadowMic();
    setShadowError(null);
    setShadowStep('listening_clip');
    onPlaySegment(targetLine.startSec, targetLine.endSec, rateOverride ?? shadowRate, () => {
      if (shadowAutoRecord) {
        startShadowRecording(targetLine);
      } else {
        setShadowStep('idle');
      }
    });
  };

  const goToShadowLine = (nextIndex: number, autoPlay = true) => {
    stopShadowMic();
    const clamped = Math.max(0, Math.min(practiceLines.length - 1, nextIndex));
    setShadowIdx(clamped);
    setShadowInterim('');
    setShadowTranscript('');
    setShadowDiff(null);
    setShadowError(null);
    setShadowStep('idle');
    const target = practiceLines[clamped];
    if (target && autoPlay) {
      playShadowSample(target);
    }
  };

  const shadowAvgScore = useMemo(() => {
    const vals = Object.values(shadowScores);
    if (vals.length === 0) return null;
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }, [shadowScores]);

  if (practiceLines.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto p-6 text-center space-y-3 min-h-[380px] flex flex-col items-center justify-center">
        <HelpCircle size={28} className="text-slate-300" />
        <div className="text-sm font-extrabold text-slate-800">
          ยังไม่มีบทพูดสำหรับฝึกฟัง-พูด
        </div>
        <p className="text-xs text-slate-500 max-w-xs leading-relaxed">
          เปิดคลิปที่มีซับไตเติล หรือใส่ซับในแท็บ “ใส่ซับ / ซิงค์เวลา” ระบบจะสร้างแบบฝึก Dictation, เติมคำ Cloze และ Shadowing ให้ฝึกฟรีทันทีครับ
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 min-h-[380px]">
      {/* Mode Switcher — Segmented Control */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl">
        <button
          type="button"
          onClick={() => setMode('dictation')}
          className={`min-h-[40px] px-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
            mode === 'dictation'
              ? 'bg-white text-sky-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Keyboard size={14} />
          <span>พิมพ์ตามเสียง</span>
        </button>
        <button
          type="button"
          onClick={() => setMode('cloze')}
          className={`min-h-[40px] px-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
            mode === 'cloze'
              ? 'bg-white text-sky-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Sparkles size={14} />
          <span>เติมคำ Cloze</span>
        </button>
        <button
          type="button"
          onClick={() => setMode('shadowing')}
          className={`min-h-[40px] px-2 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
            mode === 'shadowing'
              ? 'bg-white text-sky-700 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Mic size={14} />
          <span>พูดตามทีละคำ</span>
        </button>
      </div>

      {/* ================================================================= */}
      {/* MODE 1: DICTATION (ฟังแล้วพิมพ์ตามทีละประโยค — 0 เครดิต)          */}
      {/* ================================================================= */}
      {mode === 'dictation' && currentDictLine && (
        <div className="space-y-3">
          {/* Clean Unboxed Metadata Row */}
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-slate-800">
                ประโยค {currentIdx + 1} / {practiceLines.length}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatTimeMMSS(currentDictLine.startSec)}</span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-700 font-semibold">
                ผ่านแล้ว {completedDictIds.size}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentIdx === 0}
                onClick={() => goToDictLine(currentIdx - 1)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
                title="ประโยคก่อนหน้า"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                disabled={currentIdx >= practiceLines.length - 1}
                onClick={() => goToDictLine(currentIdx + 1)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
                title="ประโยคถัดไป"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          {/* Listening Action Card */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onPlaySegment(currentDictLine.startSec, currentDictLine.endSec, 1)
                }
                className="min-h-[42px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Volume2 size={15} />
                <span>ฟังประโยคนี้</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onPlaySegment(currentDictLine.startSec, currentDictLine.endSec, 0.75)
                }
                className="min-h-[42px] px-3.5 rounded-xl bg-white border border-slate-200 hover:border-sky-300 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 tabular-nums cursor-pointer"
              >
                <RotateCcw size={13} />
                <span>ฟังช้า 0.75x</span>
              </button>
              <button
                type="button"
                onClick={handleRevealHint}
                className="min-h-[42px] px-3 rounded-xl bg-white border border-slate-200 hover:border-amber-300 text-amber-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Lightbulb size={13} />
                <span>ใบ้ 1 คำ</span>
              </button>
              {currentDictLine.thaiTranslation && (
                <button
                  type="button"
                  onClick={() => setDictShowThai((v) => !v)}
                  className="min-h-[42px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  {dictShowThai ? <EyeOff size={13} /> : <Eye size={13} />}
                  <span>{dictShowThai ? 'ซ่อนแปลไทย' : 'ดูแปลไทย'}</span>
                </button>
              )}
            </div>

            {dictShowThai && currentDictLine.thaiTranslation && (
              <div className="text-xs text-slate-600 leading-relaxed pt-0.5">
                ความหมาย: <span className="font-semibold text-slate-800">{currentDictLine.thaiTranslation}</span>
              </div>
            )}

            <textarea
              value={dictInput}
              onChange={(e) => {
                setDictInput(e.target.value);
                if (dictDiff) setDictDiff(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleCheckDictation();
                }
              }}
              rows={3}
              placeholder={
                language === 'zh'
                  ? 'ฟังเสียงจากคลิปแล้วพิมพ์ประโยคภาษาจีนที่ได้ยิน... (กด Enter เพื่อตรวจ)'
                  : 'ฟังเสียงจากคลิปแล้วพิมพ์ประโยคภาษาอังกฤษที่ได้ยิน... (กด Enter เพื่อตรวจ)'
              }
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!dictInput.trim()}
                  onClick={handleCheckDictation}
                  className="min-h-[42px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check size={15} />
                  <span>ตรวจคำตอบ</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDictShowAnswer((v) => !v)}
                  className="min-h-[42px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  {dictShowAnswer ? 'ซ่อนเฉลย' : 'ดูเฉลย'}
                </button>
              </div>
              <button
                type="button"
                disabled={currentIdx >= practiceLines.length - 1}
                onClick={() => goToDictLine(currentIdx + 1)}
                className="min-h-[42px] px-3.5 rounded-xl bg-sky-50 hover:bg-sky-100 disabled:opacity-40 text-sky-800 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer"
              >
                <span>ประโยคถัดไป</span>
                <ChevronRight size={15} />
              </button>
            </div>
          </div>

          {/* Word-by-Word Diff Result */}
          {dictDiff && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold">
                  {dictDiff.score >= 80 ? (
                    <CheckCircle2 size={16} className="text-emerald-600" />
                  ) : (
                    <X size={16} className="text-rose-600" />
                  )}
                  <span
                    className={
                      dictDiff.score >= 80
                        ? 'text-emerald-800'
                        : dictDiff.score >= 50
                        ? 'text-amber-800'
                        : 'text-rose-700'
                    }
                  >
                    {dictDiff.score >= 80
                      ? 'แม่นยำยอดเยี่ยม!'
                      : dictDiff.score >= 50
                      ? 'ใกล้เคียงแล้ว ลองเช็กคำที่ขาดดูครับ'
                      : 'ลองกดฟังช้า 0.75x แล้วพิมพ์ใหม่อีกครั้ง'}
                  </span>
                </div>
                <span className="text-sm font-extrabold text-slate-900 tabular-nums">
                  {dictDiff.score}% ({dictDiff.matchedCount}/{dictDiff.totalCount})
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5 leading-relaxed">
                {dictDiff.tokens.map((tok, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onTapWord(tok.target, currentDictLine)}
                    title="แตะคำนี้เพื่อแปลและบันทึกเข้าสมุด SRS"
                    className={`px-2 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 border transition-colors cursor-pointer ${
                      tok.matched
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900 hover:bg-emerald-100'
                        : 'bg-rose-50 border-rose-200 text-rose-800 hover:bg-rose-100'
                    }`}
                  >
                    {tok.matched ? (
                      <Check size={11} className="text-emerald-600 shrink-0" />
                    ) : (
                      <X size={11} className="text-rose-600 shrink-0" />
                    )}
                    <span>{tok.target}</span>
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-slate-500">
                แตะที่คำใดก็ได้ด้านบนเพื่อเปิดพจนานุกรมและบันทึกเข้าสมุด SRS ทันที
              </div>
            </div>
          )}

          {/* Full Answer Reveal */}
          {dictShowAnswer && (
            <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3.5 space-y-1.5">
              <div className="text-[11px] font-bold text-sky-800">เฉลยประโยคเต็ม (แตะคำเพื่อบันทึก SRS)</div>
              <div className="text-sm font-extrabold text-slate-900 leading-snug">
                {currentDictLine.text}
              </div>
              {(currentDictLine.reading || currentDictLine.pinyin) && (
                <div className="text-xs text-sky-700 font-medium">
                  {currentDictLine.reading || currentDictLine.pinyin}
                </div>
              )}
              {currentDictLine.thaiTranslation && (
                <div className="text-xs text-slate-600">{currentDictLine.thaiTranslation}</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 2: CLOZE (ฟังแล้วเติมคำที่หายไป — เลือกคำหรือพิมพ์เอง)      */}
      {/* ================================================================= */}
      {mode === 'cloze' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              แบบฝึกฟังเติมคำ {clozeQuestions.length} ข้อ · เน้นคำจากสมุด SRS ของคุณ
            </span>
            <div className="inline-flex items-center bg-slate-100 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => setClozeInputMode('bank')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  clozeInputMode === 'bank'
                    ? 'bg-white text-sky-700 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                เลือกคำตอบ
              </button>
              <button
                type="button"
                onClick={() => setClozeInputMode('type')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  clozeInputMode === 'type'
                    ? 'bg-white text-sky-700 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                พิมพ์เติมเอง
              </button>
            </div>
          </div>

          {clozeQuestions.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              บทพูดในคลิปนี้สั้นเกินกว่าจะสร้างช่องว่างเติมคำ ลองใช้โหมดพิมพ์ตามเสียงหรือพูดตามได้เลยครับ
            </div>
          ) : (
            clozeQuestions.map((q, idx) => {
              const picked = clozeAnswers[q.id];
              const isCorrect =
                picked && picked.trim().toLowerCase() === q.answer.trim().toLowerCase();
              const typedVal = clozeTypedInputs[q.id] || '';

              return (
                <div
                  key={q.id}
                  className="rounded-2xl border border-slate-200 p-3.5 space-y-2.5 bg-white"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] text-slate-500 tabular-nums flex items-center gap-1.5">
                      <span className="font-extrabold text-slate-700">ข้อ {idx + 1}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTimeMMSS(q.line.startSec)}</span>
                      {q.isFromSrs && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-700 font-bold">คำจากสมุด SRS</span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onPlaySegment(q.line.startSec, q.line.endSec, 0.75)}
                        className="min-h-[34px] px-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold tabular-nums cursor-pointer"
                        title="ฟังช้า 0.75x"
                      >
                        0.75x
                      </button>
                      <button
                        type="button"
                        onClick={() => onPlaySegment(q.line.startSec, q.line.endSec, 1)}
                        className="min-h-[34px] px-2.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Volume2 size={13} />
                        <span>ฟังฉาก</span>
                      </button>
                    </div>
                  </div>

                  <div className="text-sm font-bold text-slate-900 leading-relaxed">
                    <span>{q.beforeBlank}</span>
                    {picked ? (
                      <button
                        type="button"
                        onClick={() => onTapWord(q.answer, q.line)}
                        title="แตะเพื่อดูความหมายและบันทึก SRS"
                        className={`mx-1 px-2 py-0.5 rounded-lg border font-extrabold cursor-pointer ${
                          isCorrect
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-amber-50 border-amber-300 text-amber-900'
                        }`}
                      >
                        {q.answer}
                      </button>
                    ) : (
                      <span className="mx-1 px-3 py-0.5 rounded-lg bg-slate-100 border border-dashed border-slate-400 text-slate-400 font-mono text-xs">
                        _____
                      </span>
                    )}
                    <span>{q.afterBlank}</span>
                  </div>

                  {q.line.thaiTranslation && (
                    <div className="text-xs text-slate-500">{q.line.thaiTranslation}</div>
                  )}

                  {clozeInputMode === 'bank' ? (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      {q.options.map((opt) => {
                        const isPicked = picked === opt;
                        const isRight = opt === q.answer;
                        let cls =
                          'bg-slate-50 border-slate-200 text-slate-800 hover:border-sky-400';
                        if (picked) {
                          if (isRight)
                            cls =
                              'bg-emerald-50 border-emerald-400 text-emerald-900 font-extrabold';
                          else if (isPicked)
                            cls = 'bg-rose-50 border-rose-400 text-rose-800';
                        }
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() =>
                              setClozeAnswers((prev) => ({ ...prev, [q.id]: opt }))
                            }
                            className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer inline-flex items-center justify-center gap-1.5 ${cls}`}
                          >
                            {picked && isRight && <Check size={13} className="text-emerald-600" />}
                            {picked && isPicked && !isRight && (
                              <X size={13} className="text-rose-600" />
                            )}
                            <span>{opt}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={typedVal}
                        onChange={(e) =>
                          setClozeTypedInputs((prev) => ({
                            ...prev,
                            [q.id]: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && typedVal.trim()) {
                            setClozeAnswers((prev) => ({
                              ...prev,
                              [q.id]: typedVal.trim(),
                            }));
                          }
                        }}
                        placeholder="พิมพ์คำที่หายไป..."
                        className="flex-1 min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
                      />
                      <button
                        type="button"
                        disabled={!typedVal.trim()}
                        onClick={() =>
                          setClozeAnswers((prev) => ({
                            ...prev,
                            [q.id]: typedVal.trim(),
                          }))
                        }
                        className="min-h-[40px] px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                      >
                        ตรวจ
                      </button>
                    </div>
                  )}

                  {picked && (
                    <div className="flex items-center justify-between gap-2 text-[11px] pt-0.5">
                      <span
                        className={`font-bold ${
                          isCorrect ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {isCorrect
                          ? 'ถูกต้องครับ!'
                          : `คำตอบที่ถูกต้องคือ "${q.answer}"`}
                      </span>
                      <button
                        type="button"
                        onClick={() => onTapWord(q.answer, q.line)}
                        className="font-bold text-sky-700 hover:underline cursor-pointer"
                      >
                        ดูความหมาย & เก็บลง SRS
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 3: GUIDED SHADOWING FLOW (ฟังต้นฉบับ -> พูดตาม -> Diff ทีละคำ) */}
      {/* ================================================================= */}
      {mode === 'shadowing' && currentShadowLine && (
        <div className="space-y-3">
          {/* Progress & Navigation Header */}
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-bold text-slate-800">
                ประโยค {shadowIdx + 1} / {practiceLines.length}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatTimeMMSS(currentShadowLine.startSec)}</span>
              {shadowAvgScore !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-bold text-sky-700">
                    เฉลี่ย {shadowAvgScore}%
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={shadowIdx === 0}
                onClick={() => goToShadowLine(shadowIdx - 1, false)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                disabled={shadowIdx >= practiceLines.length - 1}
                onClick={() => goToShadowLine(shadowIdx + 1, false)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center text-slate-700 cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          {/* 3-Step Guided Indicator */}
          <div className="grid grid-cols-3 gap-1.5 text-[11px] font-bold text-center">
            <div
              className={`py-1.5 px-2 rounded-lg border ${
                shadowStep === 'listening_clip'
                  ? 'bg-sky-50 border-sky-300 text-sky-800'
                  : 'bg-slate-50 border-slate-200 text-slate-500'
              }`}
            >
              1. ฟังต้นฉบับ
            </div>
            <div
              className={`py-1.5 px-2 rounded-lg border ${
                shadowStep === 'recording'
                  ? 'bg-rose-50 border-rose-300 text-rose-700'
                  : 'bg-slate-50 border-slate-200 text-slate-500'
              }`}
            >
              2. พูดตาม
            </div>
            <div
              className={`py-1.5 px-2 rounded-lg border ${
                shadowStep === 'reviewed'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-slate-50 border-slate-200 text-slate-500'
              }`}
            >
              3. ตรวจทีละคำ
            </div>
          </div>

          {/* Target Sentence Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5">
            {currentShadowLine.speaker && (
              <div className="text-[11px] font-bold text-sky-700">
                {currentShadowLine.speaker}
              </div>
            )}
            {(currentShadowLine.reading || currentShadowLine.pinyin) && (
              <div className="text-xs font-medium text-sky-700">
                {currentShadowLine.reading || currentShadowLine.pinyin}
              </div>
            )}
            <div className="text-base font-extrabold text-slate-900 leading-relaxed">
              {currentShadowLine.text}
            </div>
            {currentShadowLine.thaiTranslation && (
              <div className="text-xs text-slate-600">
                {currentShadowLine.thaiTranslation}
              </div>
            )}

            {/* Speed & Auto-Record Settings */}
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 text-[11px]">
                <span className="text-slate-500 font-semibold">ความเร็ว:</span>
                {[0.75, 0.9, 1].map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => setShadowRate(sp)}
                    className={`px-2 py-1 rounded-md font-bold tabular-nums cursor-pointer ${
                      shadowRate === sp
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={shadowAutoRecord}
                  onChange={(e) => setShadowAutoRecord(e.target.checked)}
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>เปิดไมค์อัตโนมัติหลังคลิปพูดจบ</span>
              </label>
            </div>
          </div>

          {/* Primary Shadowing Controls */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => playShadowSample(currentShadowLine)}
              className="min-h-[46px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Play size={15} fill="currentColor" />
              <span>ฟังต้นฉบับ ({shadowRate}x)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (shadowStep === 'recording') {
                  stopShadowMic();
                  setShadowStep('idle');
                } else {
                  startShadowRecording(currentShadowLine);
                }
              }}
              className={`min-h-[46px] px-4 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                shadowStep === 'recording'
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
            >
              {shadowStep === 'recording' ? <MicOff size={15} /> : <Mic size={15} />}
              <span>{shadowStep === 'recording' ? 'หยุดอัดเสียง' : 'กดพูดตาม'}</span>
            </button>
          </div>

          {/* Live Interim Speech Display */}
          {shadowStep === 'recording' && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-3.5 text-xs space-y-1">
              <div className="font-extrabold text-rose-700 flex items-center gap-1.5">
                <Mic size={14} />
                <span>กำลังฟังเสียงคุณพูดตาม...</span>
              </div>
              <div className="text-slate-800 font-semibold min-h-[20px]">
                {shadowInterim || shadowTranscript || 'พูดประโยคด้านบนได้เลยครับ'}
              </div>
            </div>
          )}

          {shadowError && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
              {shadowError}
            </div>
          )}

          {/* Word-by-Word Shadowing Diff Feedback */}
          {shadowDiff && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold">
                  {shadowDiff.score >= 75 ? (
                    <CheckCircle2 size={16} className="text-emerald-600" />
                  ) : (
                    <RotateCcw size={15} className="text-amber-600" />
                  )}
                  <span
                    className={
                      shadowDiff.score >= 75
                        ? 'text-emerald-800'
                        : shadowDiff.score >= 45
                        ? 'text-amber-800'
                        : 'text-rose-700'
                    }
                  >
                    {shadowDiff.score >= 75
                      ? 'ออกเสียงชัดมาก! ไปประโยคถัดไปได้เลย'
                      : 'ลองสังเกตคำสีแดงแล้วกดฟังซ้ำอีกรอบครับ'}
                  </span>
                </div>
                <span className="text-base font-extrabold text-slate-900 tabular-nums">
                  {shadowDiff.score}%
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {shadowDiff.tokens.map((tok, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onTapWord(tok.target, currentShadowLine)}
                    title="แตะคำนี้เพื่อดูความหมายและบันทึก SRS"
                    className={`px-2 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 border cursor-pointer ${
                      tok.matched
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    {tok.matched ? (
                      <Check size={11} className="text-emerald-600 shrink-0" />
                    ) : (
                      <X size={11} className="text-rose-600 shrink-0" />
                    )}
                    <span>{tok.target}</span>
                  </button>
                ))}
              </div>

              <div className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3 py-2">
                <span className="text-slate-500">เสียงที่ระบบจับได้: </span>
                <span className="font-bold text-slate-900">{shadowTranscript}</span>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => playShadowSample(currentShadowLine)}
                  className="min-h-[40px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw size={13} />
                  <span>ฟังซ้ำแล้วพูดใหม่</span>
                </button>
                <button
                  type="button"
                  disabled={shadowIdx >= practiceLines.length - 1}
                  onClick={() => goToShadowLine(shadowIdx + 1, true)}
                  className="min-h-[40px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>ประโยคถัดไป</span>
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CinemaPracticeLab;
