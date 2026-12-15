import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Grid,
  HelpCircle,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  SkipForward,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  PLACEMENT_SKILL_META,
  PLACEMENT_TARGET_SETS_PER_LANG,
  PlacementAnswerMap,
  PlacementAttemptRecord,
  PlacementLang,
  PlacementSet,
  getLevelMeta,
  getSeriesNumberForSet,
} from '../../types/placement';
import {
  getAvailablePlacementSeries,
  getAvailableSetNumbers,
  getPlacementSetCatalog,
  loadPlacementSet,
} from '../../data/placement';
import {
  buildPlacementProgressSummary,
  computeCrossSetConfidence,
  evaluatePlacementAttempt,
  formatElapsedTime,
} from '../../utils/placementScoring';
import {
  deletePlacementAttempt,
  loadPlacementAttempts,
  savePlacementAttempt,
} from '../../services/placementService';
import { PlacementProgressChart } from './PlacementProgressChart';

interface PlacementTestAreaProps {
  activeLang: PlacementLang;
  currentUserId?: string | null;
}

type PlacementViewMode = 'hub' | 'exam' | 'report';
type ReviewFilter = 'all' | 'wrong' | 'skipped' | 'correct';
type SetStatusFilter = 'all' | 'todo' | 'done';

const CHOICE_LETTERS = ['A', 'B', 'C', 'D'] as const;

export const PlacementTestArea: React.FC<PlacementTestAreaProps> = ({
  activeLang,
  currentUserId,
}) => {
  const [viewMode, setViewMode] = useState<PlacementViewMode>('hub');
  const [selectedLang, setSelectedLang] = useState<PlacementLang>(activeLang);
  const [attempts, setAttempts] = useState<PlacementAttemptRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(true);

  // Hub series browser & filter state
  const [selectedSeriesNum, setSelectedSeriesNum] = useState<number>(1);
  const [statusFilter, setStatusFilter] = useState<SetStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Async lazy-loaded set state (exam & report)
  const [activeSetNumber, setActiveSetNumber] = useState<number>(1);
  const [activeSet, setActiveSet] = useState<PlacementSet | null>(null);
  const [reportSet, setReportSet] = useState<PlacementSet | null>(null);
  const [loadingSet, setLoadingSet] = useState<boolean>(false);
  const [loadingSetError, setLoadingSetError] = useState<string | null>(null);
  const loadRequestIdRef = useRef<number>(0);

  // Active exam state
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [answersMap, setAnswersMap] = useState<PlacementAnswerMap>({});
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [showNavGrid, setShowNavGrid] = useState<boolean>(false);
  const [showSubmitModal, setShowSubmitModal] = useState<boolean>(false);
  const [showExitModal, setShowExitModal] = useState<boolean>(false);

  // Report state
  const [activeReportAttempt, setActiveReportAttempt] =
    useState<PlacementAttemptRecord | null>(null);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [deletingAttemptId, setDeletingAttemptId] = useState<string | null>(null);

  const containerTopRef = useRef<HTMLDivElement | null>(null);

  // Sync language switcher when parent activeLang changes (only when not mid-exam)
  useEffect(() => {
    if (viewMode !== 'exam') {
      setSelectedLang(activeLang);
    }
  }, [activeLang, viewMode]);

  // Load saved placement attempts (localStorage + Firestore)
  useEffect(() => {
    let mounted = true;
    setLoadingHistory(true);
    loadPlacementAttempts()
      .then((list) => {
        if (mounted) {
          setAttempts(list);
          setLoadingHistory(false);
        }
      })
      .catch(() => {
        if (mounted) setLoadingHistory(false);
      });
    return () => {
      mounted = false;
    };
  }, [currentUserId]);

  // Gentle elapsed timer (untimed, reference only; pauses while loading set)
  useEffect(() => {
    if (viewMode !== 'exam' || loadingSet || !activeSet) return;
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [viewMode, loadingSet, activeSet]);

  const isCN = selectedLang === 'CN';
  const catalog = useMemo(
    () => getPlacementSetCatalog(selectedLang),
    [selectedLang]
  );
  const availableSetNumbers = useMemo(
    () => getAvailableSetNumbers(selectedLang),
    [selectedLang]
  );
  const availableSeries = useMemo(
    () => getAvailablePlacementSeries(selectedLang),
    [selectedLang]
  );

  const currentQuestion = activeSet?.questions[currentIndex];

  const langAttempts = useMemo(
    () => attempts.filter((a) => a.lang === selectedLang),
    [attempts, selectedLang]
  );

  const confidence = useMemo(
    () => computeCrossSetConfidence(selectedLang, attempts, availableSetNumbers),
    [selectedLang, attempts, availableSetNumbers]
  );

  const progressSummary = useMemo(
    () => buildPlacementProgressSummary(selectedLang, attempts),
    [selectedLang, attempts]
  );

  // Keep selectedSeriesNum valid when switching language or after updates
  useEffect(() => {
    if (availableSeries.length === 0) return;
    const hasCurrent = availableSeries.some(
      (s) => s.seriesNumber === selectedSeriesNum
    );
    if (!hasCurrent) {
      const targetSeries = confidence.nextRecommendedSet
        ? getSeriesNumberForSet(confidence.nextRecommendedSet)
        : availableSeries[0].seriesNumber;
      const valid = availableSeries.some((s) => s.seriesNumber === targetSeries)
        ? targetSeries
        : availableSeries[0].seriesNumber;
      setSelectedSeriesNum(valid);
    }
  }, [availableSeries, selectedSeriesNum, confidence.nextRecommendedSet]);

  const handleSwitchLang = (lang: PlacementLang) => {
    if (lang === selectedLang) return;
    setSelectedLang(lang);
    setSearchQuery('');
    setStatusFilter('all');
    const nextSeriesList = getAvailablePlacementSeries(lang);
    const nextAvailNums = getAvailableSetNumbers(lang);
    const nextConf = computeCrossSetConfidence(lang, attempts, nextAvailNums);
    const preferredSeries = nextConf.nextRecommendedSet
      ? getSeriesNumberForSet(nextConf.nextRecommendedSet)
      : nextSeriesList[0]?.seriesNumber ?? 1;
    setSelectedSeriesNum(
      nextSeriesList.some((s) => s.seriesNumber === preferredSeries)
        ? preferredSeries
        : nextSeriesList[0]?.seriesNumber ?? 1
    );
  };

  // Theme tokens (60% slate-50 canvas, 30% white cards, 10% indigo/rose accent)
  const accentPrimaryBtn = isCN
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-indigo-600 hover:bg-indigo-700 text-white';
  const accentSoftBg = isCN ? 'bg-rose-50 text-rose-700' : 'bg-indigo-50 text-indigo-700';
  const accentText = isCN ? 'text-rose-600' : 'text-indigo-600';
  const accentBorderSelected = isCN
    ? 'border-rose-600 bg-rose-50/60 ring-1 ring-rose-600'
    : 'border-indigo-600 bg-indigo-50/60 ring-1 ring-indigo-600';
  const accentBarFill = isCN ? 'bg-rose-600' : 'bg-indigo-600';

  const scrollToTop = () => {
    containerTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleStartSet = async (setNum: number, langOverride?: PlacementLang) => {
    const targetLang = langOverride ?? selectedLang;
    if (langOverride && langOverride !== selectedLang) {
      setSelectedLang(langOverride);
    }
    const reqId = ++loadRequestIdRef.current;
    setActiveSetNumber(setNum);
    setActiveSet(null);
    setCurrentIndex(0);
    setAnswersMap({});
    setElapsedSec(0);
    setShowNavGrid(false);
    setShowSubmitModal(false);
    setShowExitModal(false);
    setLoadingSetError(null);
    setLoadingSet(true);
    setViewMode('exam');
    scrollToTop();

    try {
      const loaded = await loadPlacementSet(targetLang, setNum);
      if (loadRequestIdRef.current !== reqId) return;
      setActiveSet(loaded);
      setLoadingSet(false);
    } catch (err: any) {
      if (loadRequestIdRef.current !== reqId) return;
      setLoadingSetError(
        err?.message || 'ไม่สามารถโหลดชุดข้อสอบได้ กรุณาลองใหม่อีกครั้ง'
      );
      setLoadingSet(false);
    }
  };

  const handleOpenReport = async (attempt: PlacementAttemptRecord) => {
    const reqId = ++loadRequestIdRef.current;
    setSelectedLang(attempt.lang);
    setActiveSetNumber(attempt.setNumber);
    setActiveReportAttempt(attempt);
    setReportSet(null);
    setReviewFilter('all');
    setLoadingSetError(null);
    setLoadingSet(true);
    setViewMode('report');
    scrollToTop();

    try {
      const loaded = await loadPlacementSet(attempt.lang, attempt.setNumber);
      if (loadRequestIdRef.current !== reqId) return;
      setReportSet(loaded);
      setLoadingSet(false);
    } catch (err: any) {
      if (loadRequestIdRef.current !== reqId) return;
      setLoadingSetError(
        err?.message || 'ไม่สามารถโหลดเฉลยชุดข้อสอบนี้ได้ กรุณาลองใหม่อีกครั้ง'
      );
      setLoadingSet(false);
    }
  };

  const handleSelectOption = (optionIndex: number) => {
    if (!currentQuestion) return;
    setAnswersMap((prev) => ({
      ...prev,
      [currentQuestion.id]: optionIndex,
    }));
  };

  const handleMarkSkipped = () => {
    if (!currentQuestion || !activeSet) return;
    setAnswersMap((prev) => ({
      ...prev,
      [currentQuestion.id]: 'skipped',
    }));
    if (currentIndex < activeSet.questions.length - 1) {
      setCurrentIndex((i) => i + 1);
    }
  };

  const handleSubmitExam = async () => {
    if (!activeSet) return;
    const evaluation = evaluatePlacementAttempt(
      selectedLang,
      activeSet.questions,
      answersMap
    );

    const attemptId = `${selectedLang.toLowerCase()}_s${activeSet.setNumber}_${Date.now()}`;
    const record: PlacementAttemptRecord = {
      id: attemptId,
      lang: selectedLang,
      setNumber: activeSet.setNumber,
      recommendedLevel: evaluation.recommendedLevel,
      tierIndex: evaluation.tierIndex,
      weightedScore: evaluation.weightedScore,
      rawCorrect: evaluation.rawCorrect,
      rawWrong: evaluation.rawWrong,
      rawSkipped: evaluation.rawSkipped,
      elapsedSec,
      tierScores: evaluation.tierScores,
      skillScores: evaluation.skillScores,
      guessingFlag: evaluation.guessingFlag,
      answersMap: { ...answersMap },
      createdAt: new Date().toISOString(),
    };

    setAttempts((prev) => [record, ...prev]);
    setActiveReportAttempt(record);
    setReportSet(activeSet);
    setReviewFilter('all');
    setShowSubmitModal(false);
    setLoadingSet(false);
    setLoadingSetError(null);
    setViewMode('report');
    scrollToTop();

    await savePlacementAttempt(record);
  };

  const handleDeleteAttempt = async (attemptId: string) => {
    setDeletingAttemptId(attemptId);
    await deletePlacementAttempt(attemptId);
    setAttempts((prev) => prev.filter((a) => a.id !== attemptId));
    if (activeReportAttempt?.id === attemptId) {
      setActiveReportAttempt(null);
      setReportSet(null);
      setViewMode('hub');
    }
    setDeletingAttemptId(null);
  };

  // Keyboard shortcuts during active exam (1-4 / A-D, S to skip, ArrowLeft/Right, Enter)
  useEffect(() => {
    if (viewMode !== 'exam' || showSubmitModal || showExitModal || !activeSet) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === '1' || key === 'a') {
        e.preventDefault();
        handleSelectOption(0);
      } else if (key === '2' || key === 'b') {
        e.preventDefault();
        handleSelectOption(1);
      } else if (key === '3' || key === 'c') {
        e.preventDefault();
        handleSelectOption(2);
      } else if (key === '4' || key === 'd') {
        e.preventDefault();
        handleSelectOption(3);
      } else if (key === 's') {
        e.preventDefault();
        handleMarkSkipped();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCurrentIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        if (currentIndex < activeSet.questions.length - 1) {
          e.preventDefault();
          setCurrentIndex((i) => i + 1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          setShowSubmitModal(true);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Derived exam progress stats
  const examProgressStats = useMemo(() => {
    let answered = 0;
    let skipped = 0;
    let untouched = 0;
    if (!activeSet) return { answered, skipped, untouched };
    for (const q of activeSet.questions) {
      const v = answersMap[q.id];
      if (v === undefined) untouched += 1;
      else if (v === 'skipped') skipped += 1;
      else answered += 1;
    }
    return { answered, skipped, untouched };
  }, [activeSet, answersMap]);

  // Report evaluation re-computed from activeReportAttempt + lazily loaded reportSet
  const reportDetails = useMemo(() => {
    if (!activeReportAttempt || !reportSet) return null;
    const evalObj = evaluatePlacementAttempt(
      activeReportAttempt.lang,
      reportSet.questions,
      activeReportAttempt.answersMap
    );
    const levelMeta = getLevelMeta(
      activeReportAttempt.lang,
      activeReportAttempt.tierIndex
    );
    return { setObj: reportSet, evalObj, levelMeta };
  }, [activeReportAttempt, reportSet]);

  // Filtered sets for the Series Browser
  const activeSeriesEntry = useMemo(
    () =>
      availableSeries.find((s) => s.seriesNumber === selectedSeriesNum) ??
      availableSeries[0] ??
      null,
    [availableSeries, selectedSeriesNum]
  );

  const filteredSets = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    // When searching, search across ALL verified sets of the language; otherwise show current series
    const sourceList = trimmed
      ? catalog
      : activeSeriesEntry?.sets ?? [];

    return sourceList.filter((item) => {
      const done = Boolean(confidence.latestPerSet[item.setNumber]);
      if (statusFilter === 'todo' && done) return false;
      if (statusFilter === 'done' && !done) return false;

      if (trimmed) {
        const numMatch =
          String(item.setNumber) === trimmed ||
          `ชุดที่ ${item.setNumber}`.includes(trimmed) ||
          `ชุด ${item.setNumber}`.includes(trimmed);
        const textMatch =
          item.titleTh.toLowerCase().includes(trimmed) ||
          item.subtitleTh.toLowerCase().includes(trimmed) ||
          item.focusThemeTh.toLowerCase().includes(trimmed);
        return numMatch || textMatch;
      }
      return true;
    });
  }, [catalog, activeSeriesEntry, searchQuery, statusFilter, confidence.latestPerSet]);

  // =========================================================================
  // RENDER: VIEW A — PLACEMENT HUB (100-SET SCALABLE + LONGITUDINAL TRACKER)
  // =========================================================================
  if (viewMode === 'hub') {
    const verifiedMeta =
      confidence.verifiedTierIndex !== null
        ? getLevelMeta(
            selectedLang,
            confidence.verifiedTierIndex as 1 | 2 | 3 | 4 | 5 | 6
          )
        : null;

    // Recent-5-sets strip (either latest 5 tested sets or first 5 available if none tested)
    const comparisonSetNumbers =
      confidence.recentSetNumbers.length > 0
        ? [...confidence.recentSetNumbers].reverse()
        : availableSetNumbers.slice(0, 5);

    const releasedCount = catalog.length;

    return (
      <div
        ref={containerTopRef}
        className="w-full min-h-full bg-slate-50 text-slate-900 pb-14"
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7 space-y-6">
          {/* Header & Language Switcher */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-500">
                <span>แบบทดสอบวัดระดับและติดตามพัฒนาการ</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums font-semibold text-slate-700">
                  พร้อมสอบแล้ว {releasedCount} / {PLACEMENT_TARGET_SETS_PER_LANG} ชุด
                </span>
                <span aria-hidden="true">·</span>
                <span>ฟรีทุกชุด</span>
              </div>
              <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                วัดระดับภาษา{isCN ? 'จีน (HSK 1–6)' : 'อังกฤษ (CEFR A1–C2)'}
              </h1>
              <p className="mt-1.5 text-sm text-slate-600 max-w-2xl leading-relaxed">
                ข้อสอบไต่ระดับชุดละ 30 ข้อ ครบ 6 ระดับและ 6 ทักษะมาตรฐานเดียวกันทุกชุด
                กลับมาสอบซ้ำเป็นระยะเพื่อดูพัฒนาการจริงโดยไม่เจอโจทย์ซ้ำ
              </p>
            </div>

            {/* Language Segmented Control */}
            <div className="inline-flex self-start sm:self-auto rounded-xl bg-white border border-slate-200 p-1 shadow-xs shrink-0">
              <button
                type="button"
                onClick={() => handleSwitchLang('EN')}
                className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
                  selectedLang === 'EN'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                อังกฤษ (CEFR)
              </button>
              <button
                type="button"
                onClick={() => handleSwitchLang('CN')}
                className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
                  selectedLang === 'CN'
                    ? 'bg-rose-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                จีน (HSK)
              </button>
            </div>
          </div>

          {/* Verified Level & Next Unfinished Set CTA Card */}
          <section className="rounded-2xl bg-white border border-slate-200 shadow-xs p-5 sm:p-6">
            {loadingHistory ? (
              <div className="py-6 text-sm text-slate-500">
                กำลังโหลดประวัติการวัดระดับ...
              </div>
            ) : confidence.status === 'none' ? (
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="space-y-2 max-w-2xl">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <ClipboardCheck className={`w-5 h-5 ${accentText}`} />
                    <span>ยังไม่เคยทำแบบทดสอบวัดระดับภาษา{isCN ? 'จีน' : 'อังกฤษ'}</span>
                  </div>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    เริ่มจากชุดที่ 1 เพื่อบันทึกจุดตั้งต้นของคุณ ระบบจะค่อยๆ ไล่ระดับจาก{' '}
                    {isCN
                      ? 'HSK 1 ถึง HSK 6 (มีพินอินเฉพาะ HSK 1–2 ตามมาตรฐานจริง)'
                      : 'A1 ถึง C2'}{' '}
                    หากข้อไหนไม่แน่ใจให้กดข้ามเพื่อผลที่แม่นยำที่สุด
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleStartSet(confidence.nextRecommendedSet ?? 1)}
                  className={`inline-flex items-center justify-center gap-2 shrink-0 min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition-colors ${accentPrimaryBtn}`}
                >
                  <span>เริ่มทำชุดที่ {confidence.nextRecommendedSet ?? 1} (30 ข้อ)</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-5">
                  <div className="flex items-start gap-4">
                    <div
                      className={`shrink-0 min-w-[78px] h-[78px] rounded-2xl flex flex-col items-center justify-center px-3 ${accentSoftBg}`}
                    >
                      <span className="text-[11px] font-semibold tracking-wide opacity-80">
                        ระดับปัจจุบัน
                      </span>
                      <span className="text-2xl font-extrabold tracking-tight tabular-nums leading-tight">
                        {confidence.verifiedLevel}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-500">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                          {confidence.status === 'verified' ? (
                            <ShieldCheck className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <BarChart3 className={`w-4 h-4 ${accentText}`} />
                          )}
                          {confidence.summaryTitleTh}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          ทำแล้ว {confidence.completedSetNumbers.length}/{releasedCount} ชุดที่เปิดสอบ
                        </span>
                      </div>
                      {verifiedMeta && (
                        <p className="text-sm font-medium text-slate-900">
                          {verifiedMeta.titleTh}
                        </p>
                      )}
                      <p className="text-sm text-slate-600 leading-relaxed">
                        {confidence.summaryDetailTh}
                      </p>
                    </div>
                  </div>

                  {confidence.nextRecommendedSet !== null ? (
                    <button
                      type="button"
                      onClick={() => handleStartSet(confidence.nextRecommendedSet!)}
                      className={`inline-flex items-center justify-center gap-2 shrink-0 min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition-colors ${accentPrimaryBtn}`}
                    >
                      <span>เริ่มชุดถัดไป (ชุดที่ {confidence.nextRecommendedSet})</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <span className="text-xs font-semibold text-emerald-700 shrink-0 self-start md:self-center">
                      ทำครบทุกชุดที่เปิดสอบแล้ว
                    </span>
                  )}
                </div>

                {/* Recent Sets Quick Strip (Latest up to 5 completed sets) */}
                {comparisonSetNumbers.length > 0 && (
                  <div className="pt-4 border-t border-slate-100">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <p className="text-xs font-semibold text-slate-500">
                        ผลสอบล่าสุด ({comparisonSetNumbers.length} ชุดหลังสุดที่ใช้ยืนยันระดับปัจจุบัน)
                      </p>
                      <span className="text-xs text-slate-400">
                        คลิกเพื่อดูเฉลยย้อนหลัง
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      {comparisonSetNumbers.map((setNum) => {
                        const rec = confidence.latestPerSet[setNum];
                        return (
                          <button
                            key={setNum}
                            type="button"
                            onClick={() =>
                              rec ? handleOpenReport(rec) : handleStartSet(setNum)
                            }
                            className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                              rec
                                ? 'bg-slate-50/70 border-slate-200 hover:border-slate-300'
                                : 'bg-white border-dashed border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="text-[11px] font-medium text-slate-500 tabular-nums">
                              ชุดที่ {setNum}
                            </div>
                            {rec ? (
                              <>
                                <div
                                  className={`mt-0.5 text-base font-bold tabular-nums ${accentText}`}
                                >
                                  {rec.recommendedLevel}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums">
                                  ถูก {rec.rawCorrect}/30 · {rec.weightedScore}%
                                </div>
                              </>
                            ) : (
                              <div className="mt-1 text-xs text-slate-400">
                                ยังไม่ทำ
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Longitudinal Progress Timeline Chart */}
          {!loadingHistory && progressSummary.totalAttempts > 0 && (
            <PlacementProgressChart
              lang={selectedLang}
              summary={progressSummary}
              nextRecommendedSet={confidence.nextRecommendedSet}
              onStartSet={(setNum) => handleStartSet(setNum)}
              onOpenReport={handleOpenReport}
            />
          )}

          {/* 10-Set Series Browser (Only QA-Verified Released Sets Shown) */}
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  เลือกชุดข้อสอบวัดระดับตามซีรีส์
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  แสดงเฉพาะชุดที่ตรวจคุณภาพผ่านมาตรฐาน 12 ข้อแล้ว ({releasedCount} จากเป้าหมาย {PLACEMENT_TARGET_SETS_PER_LANG} ชุด · ชุดละ 30 ข้อ)
                </p>
              </div>
            </div>

            {/* Series Tabs (Only Released Series Shown) */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
              {availableSeries.map((series) => {
                const isSelected = series.seriesNumber === activeSeriesEntry?.seriesNumber && !searchQuery.trim();
                const doneInSeries = series.sets.filter(
                  (s) => Boolean(confidence.latestPerSet[s.setNumber])
                ).length;
                return (
                  <button
                    key={series.seriesNumber}
                    type="button"
                    onClick={() => {
                      setSelectedSeriesNum(series.seriesNumber);
                      setSearchQuery('');
                    }}
                    className={`shrink-0 inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-semibold whitespace-nowrap transition-colors ${
                      isSelected
                        ? isCN
                          ? 'bg-rose-600 border-rose-600 text-white'
                          : 'bg-indigo-600 border-indigo-600 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                    }`}
                  >
                    <span>ซีรีส์ {series.seriesNumber}</span>
                    <span className="opacity-80 tabular-nums">
                      ({series.shortTitleTh})
                    </span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        isSelected ? 'text-white/90' : 'text-slate-400'
                      }`}
                    >
                      · {doneInSeries}/{series.sets.length}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Active Series Description + Filter & Search Toolbar */}
            <div className="rounded-2xl bg-white border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="min-w-0">
                {searchQuery.trim() ? (
                  <div className="text-sm font-semibold text-slate-900">
                    ผลการค้นหา “{searchQuery.trim()}” ({filteredSets.length} ชุด)
                  </div>
                ) : activeSeriesEntry ? (
                  <>
                    <div className="text-sm font-bold text-slate-900">
                      {activeSeriesEntry.titleTh}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {activeSeriesEntry.themeDescTh}
                    </p>
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {/* Status Segmented Filter */}
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100">
                  {(
                    [
                      { id: 'all', label: 'ทั้งหมด' },
                      { id: 'todo', label: 'ยังไม่ทำ' },
                      { id: 'done', label: 'ทำแล้ว' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setStatusFilter(tab.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                        statusFilter === tab.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Search Input */}
                <div className="relative flex-1 sm:flex-initial sm:w-48">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ค้นหาเลขชุด หรือหัวข้อ..."
                    aria-label="ค้นหาชุดข้อสอบ"
                    className="w-full min-h-[36px] pl-8 pr-7 py-1.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-slate-400 transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="ล้างคำค้นหา"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Sets Grid */}
            {filteredSets.length === 0 ? (
              <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700">
                  ไม่พบชุดข้อสอบที่ตรงกับตัวกรองที่เลือก
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setSearchQuery('');
                  }}
                  className="text-xs font-semibold text-slate-600 underline hover:text-slate-900"
                >
                  ล้างตัวกรองทั้งหมด
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredSets.map((s) => {
                  const latest = confidence.latestPerSet[s.setNumber];
                  return (
                    <div
                      key={s.id}
                      className="rounded-2xl bg-white border border-slate-200 p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                          <span className="font-semibold text-slate-700 tabular-nums">
                            ชุดที่ {s.setNumber} · {isCN ? 'HSK 1–6' : 'CEFR A1–C2'} · 30 ข้อ
                          </span>
                          {latest ? (
                            <span className={`font-semibold tabular-nums ${accentText}`}>
                              ผลล่าสุด: {latest.recommendedLevel} ({latest.rawCorrect}/30)
                            </span>
                          ) : (
                            <span className="text-slate-400">ยังไม่เคยทำ</span>
                          )}
                        </div>

                        <h3 className="text-base font-bold text-slate-900">
                          {s.titleTh}
                        </h3>
                        <p className="text-sm text-slate-600 leading-relaxed">
                          {s.subtitleTh}
                        </p>
                        <p className="text-xs text-slate-500">{s.focusThemeTh}</p>
                      </div>

                      <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                        {latest ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenReport(latest)}
                              className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-slate-900 min-h-[40px] px-3 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap"
                            >
                              <BarChart3 className="w-4 h-4" />
                              <span>ดูผลวิเคราะห์ & เฉลย</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartSet(s.setNumber)}
                              className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900 min-h-[40px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 transition-colors whitespace-nowrap"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>ทำใหม่</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleStartSet(s.setNumber)}
                            className={`w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap ${accentPrimaryBtn}`}
                          >
                            <span>เริ่มทำชุดที่ {s.setNumber}</span>
                            <ArrowRight className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Compact Methodology Note + Recent History */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-2xl bg-white border border-slate-200 p-5 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <BookOpen className={`w-4 h-4 ${accentText}`} />
                <span>เกณฑ์การประเมินแบบสถาบันภาษา</span>
              </h3>
              <ul className="space-y-2 text-xs sm:text-sm text-slate-600 leading-relaxed">
                <li>
                  • <strong className="text-slate-800">ไต่ระดับ 6 ขั้นมาตรฐานทุกชุด:</strong>{' '}
                  ข้อ 1–30 แบ่งเป็น 6 ระดับ ระดับละ 5 ข้อ จึงเทียบผลพัฒนาการข้ามเวลาได้อย่างเที่ยงตรง
                </li>
                <li>
                  • <strong className="text-slate-800">สะท้อนระดับปัจจุบันจริง:</strong>{' '}
                  ระบบคำนวณระดับยืนยันจาก 5 ชุดล่าสุด เพื่อให้คะแนนพัฒนาการใหม่ไม่ถูกคะแนนเก่าดึงลง
                </li>
                <li>
                  • <strong className="text-slate-800">ลดการเดาสุ่มด้วยปุ่มข้าม:</strong>{' '}
                  กด “ไม่แน่ใจ / ข้ามข้อนี้” ได้ตลอดโดยไม่ถูกนับเป็นการเดาผิด
                </li>
                {isCN && (
                  <li>
                    • <strong className="text-slate-800">มาตรฐาน HSK จริง:</strong>{' '}
                    แสดงพินอินเฉพาะข้อสอบระดับ HSK 1–2 ส่วน HSK 3–6 แสดงตัวอักษรจีนล้วน (และเปิดพินอินครบทุกข้อในหน้าเฉลย)
                  </li>
                )}
              </ul>
            </section>

            <section className="rounded-2xl bg-white border border-slate-200 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  ประวัติการสอบล่าสุด ({isCN ? 'ภาษาจีน' : 'ภาษาอังกฤษ'})
                </h3>
                <span className="text-xs text-slate-400 tabular-nums">
                  {langAttempts.length} ครั้ง
                </span>
              </div>

              {langAttempts.length === 0 ? (
                <p className="text-xs sm:text-sm text-slate-500 py-2">
                  ยังไม่มีประวัติการทำแบบทดสอบในภาษานี้
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto pr-1">
                  {langAttempts.slice(0, 15).map((item) => {
                    const dateStr = new Date(item.createdAt).toLocaleDateString(
                      'th-TH',
                      { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
                    );
                    return (
                      <div
                        key={item.id}
                        className="py-2.5 flex items-center justify-between gap-2"
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenReport(item)}
                          className="flex-1 text-left hover:opacity-80 transition-opacity"
                        >
                          <div className="flex items-center gap-2 text-sm">
                            <span className={`font-bold tabular-nums ${accentText}`}>
                              {item.recommendedLevel}
                            </span>
                            <span className="text-slate-700 font-medium tabular-nums">
                              ชุดที่ {item.setNumber}
                            </span>
                            <span className="text-xs text-slate-500 tabular-nums">
                              ถูก {item.rawCorrect}/30 · {item.weightedScore}%
                            </span>
                          </div>
                          <div className="text-xs text-slate-400 tabular-nums">
                            {dateStr} · ใช้เวลา {formatElapsedTime(item.elapsedSec)}
                          </div>
                        </button>
                        <button
                          type="button"
                          disabled={deletingAttemptId === item.id}
                          onClick={() => handleDeleteAttempt(item.id)}
                          aria-label="ลบประวัติการสอบนี้"
                          className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // LOADING / ERROR STATE FOR LAZY-LOADED EXAM OR REPORT SET
  // =========================================================================
  if (loadingSet) {
    return (
      <div
        ref={containerTopRef}
        className="w-full min-h-[60vh] bg-slate-50 flex items-center justify-center px-4"
      >
        <div className="rounded-2xl bg-white border border-slate-200 px-8 py-7 text-center space-y-3 max-w-sm w-full">
          <Loader2 className={`w-7 h-7 animate-spin mx-auto ${accentText}`} />
          <div className="text-sm font-semibold text-slate-900">
            กำลังโหลดข้อสอบชุดที่ {activeSetNumber}...
          </div>
          <p className="text-xs text-slate-500">
            กำลังเตรียมโจทย์มาตรฐาน 30 ข้อสำหรับคุณ
          </p>
        </div>
      </div>
    );
  }

  if (loadingSetError) {
    return (
      <div
        ref={containerTopRef}
        className="w-full min-h-[60vh] bg-slate-50 flex items-center justify-center px-4"
      >
        <div className="rounded-2xl bg-white border border-slate-200 p-6 text-center space-y-4 max-w-md w-full">
          <AlertCircle className="w-8 h-8 text-rose-600 mx-auto" />
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              ไม่สามารถโหลดชุดข้อสอบได้
            </h2>
            <p className="text-sm text-slate-600">{loadingSetError}</p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => setViewMode('hub')}
              className="flex-1 min-h-[42px] px-4 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              กลับหน้าเลือกชุด
            </button>
            <button
              type="button"
              onClick={() => {
                if (viewMode === 'report' && activeReportAttempt) {
                  handleOpenReport(activeReportAttempt);
                } else {
                  handleStartSet(activeSetNumber);
                }
              }}
              className={`flex-1 min-h-[42px] px-4 rounded-xl text-sm font-semibold ${accentPrimaryBtn}`}
            >
              ลองโหลดใหม่
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // RENDER: VIEW B — ACTIVE EXAM (FOCUSED SINGLE-QUESTION STAGE)
  // =========================================================================
  if (viewMode === 'exam' && activeSet && currentQuestion) {
    const selectedVal = answersMap[currentQuestion.id];
    const showPinyinInExam = isCN && currentQuestion.tierIndex <= 2;
    const skillMeta = PLACEMENT_SKILL_META[currentQuestion.skill];
    const isLastQuestion = currentIndex === activeSet.questions.length - 1;
    const tierLabels = isCN
      ? ['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5', 'HSK 6']
      : ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

    return (
      <div
        ref={containerTopRef}
        className="w-full min-h-full bg-slate-50 text-slate-900 pb-12"
      >
        {/* Slim Sticky Exam Header */}
        <div className="sticky top-0 z-20 bg-white/95 backdrop-blur-xs border-b border-slate-200">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                if (examProgressStats.answered + examProgressStats.skipped > 0) {
                  setShowExitModal(true);
                } else {
                  setViewMode('hub');
                }
              }}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 min-h-[38px] px-2.5 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">ออกจากการสอบ</span>
            </button>

            <div className="text-center">
              <div className="text-xs font-semibold text-slate-800">
                {isCN ? 'วัดระดับภาษาจีน' : 'วัดระดับภาษาอังกฤษ'} · ชุดที่ {activeSet.setNumber}
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                ข้อ {currentIndex + 1} / {activeSet.questions.length} · ตอบแล้ว{' '}
                {examProgressStats.answered} · ข้าม {examProgressStats.skipped}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 tabular-nums px-2.5 py-1.5 rounded-lg bg-slate-100"
                title="เวลาที่ใช้ไป (ไม่บังคับจับเวลา)"
              >
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                <span>{formatElapsedTime(elapsedSec)}</span>
              </div>

              <button
                type="button"
                onClick={() => setShowNavGrid((v) => !v)}
                aria-label="เปิดแผนที่ข้อสอบ 1-30"
                className={`inline-flex items-center gap-1.5 text-xs font-semibold min-h-[36px] px-3 rounded-lg border transition-colors ${
                  showNavGrid
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Grid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">ข้อ 1–30</span>
              </button>
            </div>
          </div>

          {/* 6-Tier Staircase Progress Strip */}
          <div className="max-w-3xl mx-auto px-4 sm:px-6 pb-2.5">
            <div className="grid grid-cols-6 gap-1.5">
              {tierLabels.map((label, idx) => {
                const tierNum = idx + 1;
                const isCurrentTier = currentQuestion.tierIndex === tierNum;
                const isPastTier = currentQuestion.tierIndex > tierNum;
                return (
                  <div key={label} className="space-y-1">
                    <div
                      className={`h-1.5 rounded-full transition-colors ${
                        isCurrentTier
                          ? accentBarFill
                          : isPastTier
                          ? isCN
                            ? 'bg-rose-200'
                            : 'bg-indigo-200'
                          : 'bg-slate-200'
                      }`}
                    />
                    <div
                      className={`text-[10px] text-center font-semibold tabular-nums ${
                        isCurrentTier ? accentText : 'text-slate-400'
                      }`}
                    >
                      {label}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Collapsible 1-30 Question Navigator Grid */}
        {showNavGrid && (
          <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-4">
            <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  เลือกข้ามไปยังข้อที่ต้องการ (1–30)
                </span>
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(true)}
                  className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${accentPrimaryBtn}`}
                >
                  ส่งข้อสอบตอนนี้
                </button>
              </div>
              <div className="grid grid-cols-6 sm:grid-cols-10 gap-1.5">
                {activeSet.questions.map((q, idx) => {
                  const ans = answersMap[q.id];
                  const isCur = idx === currentIndex;
                  let cellClass =
                    'bg-white border-slate-200 text-slate-600 hover:bg-slate-50';
                  if (ans === 'skipped') {
                    cellClass =
                      'bg-amber-50 border-amber-300 text-amber-800';
                  } else if (typeof ans === 'number') {
                    cellClass = isCN
                      ? 'bg-rose-50 border-rose-300 text-rose-800'
                      : 'bg-indigo-50 border-indigo-300 text-indigo-800';
                  }
                  if (isCur) {
                    cellClass = 'bg-slate-900 border-slate-900 text-white';
                  }
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setCurrentIndex(idx);
                        setShowNavGrid(false);
                      }}
                      className={`h-9 rounded-lg border text-xs font-semibold tabular-nums transition-colors ${cellClass}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Focused Single-Question Card */}
        <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7">
          <div className="rounded-2xl bg-white border border-slate-200 shadow-xs p-5 sm:p-8 space-y-6">
            {/* Unboxed Metadata Line */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <div className="flex flex-wrap items-center gap-1.5 font-medium">
                <span className="font-bold text-slate-900 tabular-nums">
                  ข้อที่ {currentQuestion.questionNumber} / 30
                </span>
                <span>·</span>
                <span className={`font-semibold ${accentText}`}>
                  ระดับ {currentQuestion.levelCode}
                </span>
                <span>·</span>
                <span>{skillMeta.labelTh}</span>
              </div>

              {isCN && currentQuestion.tierIndex >= 3 && (
                <span className="text-[11px] text-slate-400">
                  มาตรฐาน HSK 3–6 · ไม่แสดงพินอินระหว่างสอบ
                </span>
              )}
            </div>

            {/* Optional Micro-Reading / Dialogue Context Box */}
            {currentQuestion.contextPassage && (
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-1.5">
                <p
                  className={`text-slate-800 whitespace-pre-line leading-relaxed ${
                    isCN
                      ? 'text-[18px] sm:text-[20px] font-medium'
                      : 'text-[15px] sm:text-base'
                  }`}
                >
                  {currentQuestion.contextPassage}
                </p>
                {showPinyinInExam && currentQuestion.contextPinyin && (
                  <p className="text-xs sm:text-sm text-slate-500 leading-relaxed">
                    {currentQuestion.contextPinyin}
                  </p>
                )}
              </div>
            )}

            {/* Question Stem */}
            <div className="space-y-1.5">
              <h2
                className={`font-semibold text-slate-900 leading-relaxed ${
                  isCN
                    ? 'text-[20px] sm:text-[22px]'
                    : 'text-lg sm:text-[20px]'
                }`}
              >
                {currentQuestion.prompt}
              </h2>
              {showPinyinInExam && currentQuestion.pinyin && (
                <p className="text-sm text-slate-500">{currentQuestion.pinyin}</p>
              )}
            </div>

            {/* 4 Choice Buttons */}
            <div className="space-y-2.5">
              {currentQuestion.options.map((opt, idx) => {
                const isSelected = selectedVal === idx;
                const optPinyin =
                  showPinyinInExam && currentQuestion.optionsPinyin
                    ? currentQuestion.optionsPinyin[idx]
                    : null;

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSelectOption(idx)}
                    className={`w-full text-left rounded-xl border px-4 py-3.5 min-h-[54px] flex items-start gap-3.5 transition-colors ${
                      isSelected
                        ? accentBorderSelected
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'
                    }`}
                  >
                    <span
                      className={`shrink-0 w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center mt-0.5 transition-colors ${
                        isSelected
                          ? isCN
                            ? 'bg-rose-600 text-white'
                            : 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {CHOICE_LETTERS[idx]}
                    </span>
                    <span className="flex-1 space-y-0.5">
                      <span
                        className={`block text-slate-900 leading-snug ${
                          isCN
                            ? 'text-[18px] sm:text-[19px] font-medium'
                            : 'text-[15px] sm:text-base font-medium'
                        }`}
                      >
                        {opt}
                      </span>
                      {optPinyin && (
                        <span className="block text-xs text-slate-500">
                          {optPinyin}
                        </span>
                      )}
                    </span>
                    {isSelected && (
                      <Check className={`w-5 h-5 shrink-0 mt-1 ${accentText}`} />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Dedicated Unsure / Skip Anti-Guessing Action */}
            <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleMarkSkipped}
                className={`inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border text-sm font-medium transition-colors ${
                  selectedVal === 'skipped'
                    ? 'border-amber-400 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <SkipForward className="w-4 h-4" />
                <span>
                  {selectedVal === 'skipped'
                    ? 'ทำเครื่องหมายไว้ว่า "ไม่แน่ใจ / ข้ามแล้ว"'
                    : 'ไม่แน่ใจ / ข้ามข้อนี้'}
                </span>
              </button>

              <span className="text-xs text-slate-400">
                กดข้ามได้ทันทีหากไม่รู้จริง เพื่อป้องกันการเดาสุ่มทำให้ผลคลาดเคลื่อน
              </span>
            </div>

            {/* Prev / Next / Submit Footer */}
            <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={currentIndex === 0}
                onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>ข้อก่อนหน้า</span>
              </button>

              <div className="hidden sm:block text-xs text-slate-400">
                คีย์ลัด: A–D เลือกคำตอบ · S ข้าม · Enter ถัดไป
              </div>

              {isLastQuestion ? (
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(true)}
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold transition-colors ${accentPrimaryBtn}`}
                >
                  <span>ส่งคำตอบและดูผล</span>
                  <CheckCircle2 className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setCurrentIndex((i) =>
                      Math.min(activeSet.questions.length - 1, i + 1)
                    )
                  }
                  className={`inline-flex items-center gap-1.5 min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold transition-colors ${accentPrimaryBtn}`}
                >
                  <span>ข้อถัดไป</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Submit Confirmation Modal */}
        {showSubmitModal && (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    ยืนยันการส่งแบบทดสอบชุดที่ {activeSet.setNumber}
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    ระบบจะประเมินระดับแนะนำและแสดงเฉลยละเอียดครบทั้ง 30 ข้อทันที
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl bg-slate-50 border border-slate-200 py-3 px-2">
                  <div className="text-lg font-bold text-slate-900 tabular-nums">
                    {examProgressStats.answered}
                  </div>
                  <div className="text-xs text-slate-500">เลือกคำตอบ</div>
                </div>
                <div className="rounded-xl bg-amber-50/70 border border-amber-200 py-3 px-2">
                  <div className="text-lg font-bold text-amber-800 tabular-nums">
                    {examProgressStats.skipped}
                  </div>
                  <div className="text-xs text-amber-700">กดข้าม</div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200 py-3 px-2">
                  <div className="text-lg font-bold text-slate-700 tabular-nums">
                    {examProgressStats.untouched}
                  </div>
                  <div className="text-xs text-slate-500">ยังไม่เลือก</div>
                </div>
              </div>

              {examProgressStats.untouched > 0 && (
                <p className="text-xs text-slate-500 leading-relaxed">
                  หมายเหตุ: ข้อที่ยังไม่เลือกจำนวน {examProgressStats.untouched} ข้อ
                  จะถูกนับเหมือนการกดข้าม (ไม่นับเป็นการเดาผิด)
                </p>
              )}

              <div className="flex flex-col-reverse sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  กลับไปตรวจคำตอบ
                </button>
                <button
                  type="button"
                  onClick={handleSubmitExam}
                  className={`flex-1 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${accentPrimaryBtn}`}
                >
                  ยืนยันและดูผลทันที
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Exit Confirmation Modal */}
        {showExitModal && (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-xl p-6 space-y-4">
              <h3 className="text-base font-bold text-slate-900">
                ต้องการออกจากการสอบตอนนี้หรือไม่?
              </h3>
              <p className="text-sm text-slate-600">
                คำตอบที่ทำค้างไว้ในชุดนี้จะไม่ถูกบันทึกจนกว่าจะกดส่งข้อสอบ
              </p>
              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowExitModal(false)}
                  className="flex-1 min-h-[42px] rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  ทำต่อ
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowExitModal(false);
                    setViewMode('hub');
                  }}
                  className="flex-1 min-h-[42px] rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
                >
                  ออกจากชุดนี้
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER: VIEW C — DIAGNOSTIC REPORT & ANSWER REVIEW
  // =========================================================================
  if (viewMode === 'report' && activeReportAttempt && reportDetails) {
    const { setObj, evalObj, levelMeta } = reportDetails;
    const isReportCN = activeReportAttempt.lang === 'CN';
    const reportAccentText = isReportCN ? 'text-rose-600' : 'text-indigo-600';
    const reportAccentBg = isReportCN
      ? 'bg-rose-50 text-rose-700'
      : 'bg-indigo-50 text-indigo-700';
    const reportAccentBar = isReportCN ? 'bg-rose-600' : 'bg-indigo-600';
    const reportAccentBtn = isReportCN
      ? 'bg-rose-600 hover:bg-rose-700 text-white'
      : 'bg-indigo-600 hover:bg-indigo-700 text-white';

    const reportAvailableNums = getAvailableSetNumbers(activeReportAttempt.lang);
    const reportConfidence = computeCrossSetConfidence(
      activeReportAttempt.lang,
      attempts,
      reportAvailableNums
    );

    const filteredReviewQuestions = setObj.questions.filter((q) => {
      const ans = activeReportAttempt.answersMap[q.id];
      const isSkipped = ans === undefined || ans === 'skipped';
      const isCorrect = !isSkipped && ans === q.correctIndex;
      const isWrong = !isSkipped && ans !== q.correctIndex;

      if (reviewFilter === 'wrong') return isWrong;
      if (reviewFilter === 'skipped') return isSkipped;
      if (reviewFilter === 'correct') return isCorrect;
      return true;
    });

    return (
      <div
        ref={containerTopRef}
        className="w-full min-h-full bg-slate-50 text-slate-900 pb-14"
      >
        <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7 space-y-6">
          {/* Top Breadcrumb Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setViewMode('hub')}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900 min-h-[40px] px-3 -ml-3 rounded-xl hover:bg-white transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>กลับหน้าเลือกชุดข้อสอบ</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  handleStartSet(
                    activeReportAttempt.setNumber,
                    activeReportAttempt.lang
                  )
                }
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 min-h-[40px] px-3.5 rounded-xl transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                <span>ทำชุดที่ {activeReportAttempt.setNumber} ใหม่</span>
              </button>
              {reportConfidence.nextRecommendedSet !== null && (
                <button
                  type="button"
                  onClick={() =>
                    handleStartSet(
                      reportConfidence.nextRecommendedSet!,
                      activeReportAttempt.lang
                    )
                  }
                  className={`inline-flex items-center gap-1.5 text-sm font-semibold min-h-[40px] px-4 rounded-xl transition-colors ${reportAccentBtn}`}
                >
                  <span>ทำชุดที่ {reportConfidence.nextRecommendedSet} ต่อ</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Recommended Level Hero Card */}
          <section className="rounded-2xl bg-white border border-slate-200 shadow-xs p-6 sm:p-8 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-5">
              <div
                className={`shrink-0 w-24 h-24 sm:w-28 sm:h-28 rounded-2xl flex flex-col items-center justify-center ${reportAccentBg}`}
              >
                <span className="text-[11px] font-semibold uppercase tracking-wide opacity-80">
                  ระดับแนะนำ
                </span>
                <span className="text-3xl sm:text-4xl font-extrabold tracking-tight tabular-nums leading-tight">
                  {activeReportAttempt.recommendedLevel}
                </span>
              </div>

              <div className="space-y-1.5 flex-1">
                <div className="text-xs font-medium text-slate-500">
                  ผลการวัดระดับภาษา{isReportCN ? 'จีน' : 'อังกฤษ'} · ชุดที่{' '}
                  {activeReportAttempt.setNumber} ({setObj.titleTh})
                </div>
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                  {levelMeta.titleTh}
                </h1>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {levelMeta.canDoTh}
                </p>
              </div>
            </div>

            {/* Key Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-slate-100">
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <div className="text-xs text-slate-500">ตอบถูกต้อง</div>
                <div className="mt-0.5 text-xl font-bold text-emerald-700 tabular-nums">
                  {evalObj.rawCorrect}{' '}
                  <span className="text-xs font-normal text-slate-400">/ 30</span>
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <div className="text-xs text-slate-500">ตอบผิด</div>
                <div className="mt-0.5 text-xl font-bold text-rose-600 tabular-nums">
                  {evalObj.rawWrong}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <div className="text-xs text-slate-500">ไม่แน่ใจ / ข้าม</div>
                <div className="mt-0.5 text-xl font-bold text-amber-700 tabular-nums">
                  {evalObj.rawSkipped}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 px-4 py-3">
                <div className="text-xs text-slate-500">เวลาที่ใช้</div>
                <div className="mt-0.5 text-xl font-bold text-slate-800 tabular-nums">
                  {formatElapsedTime(activeReportAttempt.elapsedSec)}
                </div>
              </div>
            </div>

            {/* Study Advice & Non-Linking Assurance */}
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-1.5">
              <div className="text-xs font-bold text-slate-800">
                คำแนะนำการเริ่มเรียนในแอป
              </div>
              <p className="text-sm text-slate-700 leading-relaxed">
                {levelMeta.studyAdviceTh}
              </p>
              <p className="text-xs text-slate-500">
                * ผลสอบนี้เป็นเพียงแนวทางแนะนำ คุณสามารถเลือกเรียนระดับใดก็ได้ในหน้าบทเรียน คำศัพท์ หรือแผนการเรียนอย่างอิสระเสมอ
              </p>
            </div>

            {/* Anti-Guessing Insight Notice (only if anomaly detected) */}
            {evalObj.guessingFlag && evalObj.guessingNoteTh && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-xs font-bold text-amber-900">
                    หมายเหตุการวิเคราะห์ความสม่ำเสมอของคำตอบ
                  </div>
                  <p className="text-xs sm:text-sm text-amber-800 leading-relaxed">
                    {evalObj.guessingNoteTh}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* 6-Tier Staircase + 6-Skill Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 6-Tier Staircase Accuracy */}
            <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  คะแนนรายระดับ (ไต่ระดับ 6 ขั้น)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  ผ่านเกณฑ์ฐานระดับเมื่อตอบถูกอย่างน้อย 3 จาก 5 ข้อ
                </p>
              </div>

              <div className="space-y-3">
                {evalObj.tierScores.map((tier) => {
                  const pct = Math.round((tier.correct / Math.max(1, tier.total)) * 100);
                  return (
                    <div key={tier.tierIndex} className="space-y-1">
                      <div className="flex items-center justify-between text-xs sm:text-sm">
                        <span className="font-semibold text-slate-800">
                          {tier.levelCode}
                        </span>
                        <span className="text-slate-600 tabular-nums">
                          ถูก {tier.correct}/{tier.total}
                          {tier.skipped > 0 ? ` · ข้าม ${tier.skipped}` : ''}
                          {' · '}
                          <span
                            className={
                              tier.passed
                                ? 'font-semibold text-emerald-700'
                                : 'text-slate-400'
                            }
                          >
                            {tier.passed ? 'ผ่านฐาน' : 'ยังไม่ผ่านฐาน'}
                          </span>
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            tier.passed ? reportAccentBar : 'bg-slate-300'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 6-Skill Diagnostic Breakdown */}
            <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  จุดแข็งและทักษะที่ควรเสริม (6 ด้าน)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  วิเคราะห์จากโครงสร้างข้อสอบทั้ง 30 ข้อในชุดนี้
                </p>
              </div>

              <div className="space-y-3">
                {evalObj.skillScores.map((sk) => (
                  <div key={sk.skill} className="space-y-1">
                    <div className="flex items-center justify-between text-xs sm:text-sm">
                      <span className="font-medium text-slate-800">
                        {sk.labelTh}
                      </span>
                      <span className="text-slate-600 tabular-nums font-medium">
                        {sk.correct}/{sk.total} ({sk.accuracyPct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          sk.accuracyPct >= 70
                            ? 'bg-emerald-500'
                            : sk.accuracyPct >= 40
                            ? reportAccentBar
                            : 'bg-amber-400'
                        }`}
                        style={{ width: `${sk.accuracyPct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Cross-Set Verification Nudge */}
          <section className="rounded-2xl bg-white border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <ShieldCheck className={`w-4 h-4 ${reportAccentText}`} />
                <span>{reportConfidence.summaryTitleTh}</span>
              </div>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {reportConfidence.summaryDetailTh}
              </p>
            </div>
            {reportConfidence.nextRecommendedSet && (
              <button
                type="button"
                onClick={() =>
                  handleStartSet(reportConfidence.nextRecommendedSet!)
                }
                className={`shrink-0 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${reportAccentBtn}`}
              >
                <span>ทำชุดที่ {reportConfidence.nextRecommendedSet} เพื่อยืนยันระดับ</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </section>

          {/* 30-Question Pedagogical Answer Review */}
          <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  เฉลยละเอียดครบทั้ง 30 ข้อ
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isReportCN
                    ? 'แสดงพินอินและคำอธิบายภาษาไทยครบทุกข้อ (รวมถึงข้อ HSK 3–6)'
                    : 'แสดงคำอธิบายหลักไวยากรณ์และเหตุผลการเลือกคำตอบครบทุกข้อ'}
                </p>
              </div>

              {/* Filter Tabs */}
              <div className="inline-flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `ทั้งหมด (${setObj.questions.length})` },
                    { id: 'wrong', label: `ตอบผิด (${evalObj.rawWrong})` },
                    { id: 'skipped', label: `ข้าม (${evalObj.rawSkipped})` },
                    { id: 'correct', label: `ตอบถูก (${evalObj.rawCorrect})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setReviewFilter(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold tabular-nums transition-colors ${
                      reviewFilter === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredReviewQuestions.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                ไม่มีข้อสอบในหมวดที่เลือก
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {filteredReviewQuestions.map((q) => {
                  const ans = activeReportAttempt.answersMap[q.id];
                  const isSkipped = ans === undefined || ans === 'skipped';
                  const isCorrect = !isSkipped && ans === q.correctIndex;
                  const skillLabel = PLACEMENT_SKILL_META[q.skill].labelTh;

                  return (
                    <article key={q.id} className="py-5 first:pt-2 last:pb-1 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 text-slate-500 font-medium">
                          <span className="font-bold text-slate-900 tabular-nums">
                            ข้อ {q.questionNumber}
                          </span>
                          <span>·</span>
                          <span className={`font-semibold ${reportAccentText}`}>
                            {q.levelCode}
                          </span>
                          <span>·</span>
                          <span>{skillLabel}</span>
                        </div>

                        <span
                          className={`inline-flex items-center gap-1 font-semibold ${
                            isCorrect
                              ? 'text-emerald-700'
                              : isSkipped
                              ? 'text-amber-700'
                              : 'text-rose-600'
                          }`}
                        >
                          {isCorrect ? (
                            <>
                              <CheckCircle2 className="w-4 h-4" />
                              <span>ตอบถูก</span>
                            </>
                          ) : isSkipped ? (
                            <>
                              <HelpCircle className="w-4 h-4" />
                              <span>ข้ามข้อนี้</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="w-4 h-4" />
                              <span>ตอบผิด</span>
                            </>
                          )}
                        </span>
                      </div>

                      {q.contextPassage && (
                        <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3.5 space-y-1">
                          <p
                            className={`text-slate-800 whitespace-pre-line ${
                              isReportCN ? 'text-base' : 'text-sm'
                            }`}
                          >
                            {q.contextPassage}
                          </p>
                          {isReportCN && q.contextPinyin && (
                            <p className="text-xs text-slate-500">
                              {q.contextPinyin}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="space-y-1">
                        <p
                          className={`font-semibold text-slate-900 ${
                            isReportCN ? 'text-[17px]' : 'text-[15px]'
                          }`}
                        >
                          {q.prompt}
                        </p>
                        {isReportCN && q.pinyin && (
                          <p className="text-xs text-slate-500">{q.pinyin}</p>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                        {q.options.map((opt, idx) => {
                          const isChoiceCorrect = idx === q.correctIndex;
                          const isUserChoice = !isSkipped && ans === idx;
                          let style = 'border-slate-200 bg-white text-slate-700';
                          if (isChoiceCorrect) {
                            style =
                              'border-emerald-300 bg-emerald-50/70 text-emerald-950 font-medium';
                          } else if (isUserChoice) {
                            style =
                              'border-rose-300 bg-rose-50/70 text-rose-900';
                          }
                          return (
                            <div
                              key={idx}
                              className={`rounded-xl border px-3.5 py-2.5 flex items-start gap-2.5 ${style}`}
                            >
                              <span className="text-xs font-bold mt-0.5 opacity-80">
                                {CHOICE_LETTERS[idx]}.
                              </span>
                              <div className="flex-1 space-y-0.5">
                                <div className={isReportCN ? 'text-[15px]' : 'text-sm'}>
                                  {opt}
                                </div>
                                {isReportCN && q.optionsPinyin?.[idx] && (
                                  <div className="text-xs opacity-75">
                                    {q.optionsPinyin[idx]}
                                  </div>
                                )}
                              </div>
                              {isChoiceCorrect && (
                                <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                              )}
                              {isUserChoice && !isChoiceCorrect && (
                                <X className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs sm:text-sm text-slate-700 leading-relaxed">
                        <span className="font-semibold text-slate-900">
                          คำอธิบาย:{' '}
                        </span>
                        {q.explanationTh}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  return null;
};
