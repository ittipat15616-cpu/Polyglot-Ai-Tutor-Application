import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Compass,
  Flame,
  Flag,
  GraduationCap,
  Headphones,
  HelpCircle,
  Map as MapIcon,
  MessageSquare,
  Music,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import {
  computeStreakFromDates,
  createStudyPlanV2,
  DailyMissionItem,
  deleteStudyPlanV2,
  DURATION_OPTIONS,
  generateDailyMissions,
  generateRoadmapPhases,
  getCoachRecommendation,
  getLocalDateKey,
  getPlanElapsedInfo,
  GOAL_OPTIONS,
  GoalOptionConfig,
  loadStudyPlanV2,
  loadTodayActivitySnapshot,
  PACE_OPTIONS,
  saveStudyPlanV2,
  StudyDurationWeeks,
  StudyGoalId,
  StudyPaceMinutes,
  StudyPlanLang,
  StudyPlanV2,
  StudyStyleId,
  STYLE_OPTIONS,
  TodayActivitySnapshot,
  toggleMissionManualCheck,
} from '../services/studyPlanService';
import { showConfirm } from './AppDialogProvider';
import { openTutorialGuide } from '../utils/tutorialContext';

interface LearningPlanModalProps {
  onClose: () => void;
  activeLang: 'EN' | 'CN' | 'TH';
  onNavigate: (tab: string) => void;
  onSelectLang?: (lang: 'EN' | 'CN') => void;
}

type WorkspaceTab = 'today' | 'roadmap' | 'settings';

function normalizePlanLang(lang: 'EN' | 'CN' | 'TH'): StudyPlanLang {
  return lang === 'CN' ? 'CN' : 'EN';
}

function getGoalIcon(goalId: StudyGoalId) {
  switch (goalId) {
    case 'en_ielts':
    case 'en_toeic':
    case 'cn_hsk':
      return GraduationCap;
    case 'en_conversation':
    case 'cn_conversation':
      return MessageSquare;
    case 'cn_immersion':
      return Music;
    default:
      return BookOpen;
  }
}

export default function LearningPlanModal({
  onClose,
  activeLang,
  onNavigate,
  onSelectLang,
}: LearningPlanModalProps) {
  const [selectedLang, setSelectedLang] = useState<StudyPlanLang>(() =>
    normalizePlanLang(activeLang)
  );
  const [loading, setLoading] = useState(true);
  const [refreshingActivity, setRefreshingActivity] = useState(false);
  const [saving, setSaving] = useState(false);

  const [plan, setPlan] = useState<StudyPlanV2 | null>(null);
  const [hasLegacyPlan, setHasLegacyPlan] = useState(false);
  const [activity, setActivity] = useState<TodayActivitySnapshot | null>(null);
  const [activeView, setActiveView] = useState<WorkspaceTab>('today');

  // 3-Step Card Wizard state
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [draftGoalId, setDraftGoalId] = useState<StudyGoalId>('en_ielts');
  const [draftCurrentLevel, setDraftCurrentLevel] = useState<string>('Band 5.5');
  const [draftTargetLevel, setDraftTargetLevel] = useState<string>('Band 6.5');
  const [draftDurationWeeks, setDraftDurationWeeks] = useState<StudyDurationWeeks>(8);
  const [draftDailyMinutes, setDraftDailyMinutes] = useState<StudyPaceMinutes>(30);
  const [draftStyleId, setDraftStyleId] = useState<StudyStyleId>('balanced');

  const todayKey = useMemo(() => getLocalDateKey(), []);

  // Initialize wizard defaults when language changes
  const resetWizardDefaults = useCallback((lang: StudyPlanLang) => {
    const firstGoal = GOAL_OPTIONS[lang][0];
    setWizardStep(1);
    setDraftGoalId(firstGoal.id);
    setDraftCurrentLevel(firstGoal.defaultCurrent);
    setDraftTargetLevel(firstGoal.defaultTarget);
    setDraftDurationWeeks(8);
    setDraftDailyMinutes(30);
    setDraftStyleId('balanced');
  }, []);

  const loadForLanguage = useCallback(
    async (lang: StudyPlanLang) => {
      setLoading(true);
      try {
        const [planRes, actSnap] = await Promise.all([
          loadStudyPlanV2(lang),
          loadTodayActivitySnapshot(lang),
        ]);
        setPlan(planRes.plan);
        setHasLegacyPlan(planRes.hasLegacyPlan);
        setActivity(actSnap);
        if (!planRes.plan) {
          resetWizardDefaults(lang);
        } else {
          setActiveView('today');
        }
      } finally {
        setLoading(false);
      }
    },
    [resetWizardDefaults]
  );

  useEffect(() => {
    void loadForLanguage(selectedLang);
  }, [selectedLang, loadForLanguage]);

  // Close on Escape key (defer if modal-layer TutorialOverlay is open on top)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-tutorial-overlay="true"]')) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleRefreshActivity = async () => {
    setRefreshingActivity(true);
    try {
      const actSnap = await loadTodayActivitySnapshot(selectedLang);
      setActivity(actSnap);
    } finally {
      setRefreshingActivity(false);
    }
  };

  const handleSelectGoalCard = (goal: GoalOptionConfig) => {
    setDraftGoalId(goal.id);
    setDraftCurrentLevel(goal.defaultCurrent);
    setDraftTargetLevel(goal.defaultTarget);
  };

  const handleCreatePlan = async () => {
    setSaving(true);
    try {
      const created = createStudyPlanV2({
        lang: selectedLang,
        goalId: draftGoalId,
        currentLevel: draftCurrentLevel,
        targetLevel: draftTargetLevel,
        durationWeeks: draftDurationWeeks,
        dailyMinutes: draftDailyMinutes,
        styleId: draftStyleId,
      });
      const saved = await saveStudyPlanV2(created);
      setPlan(saved);
      setHasLegacyPlan(false);
      setActiveView('today');
    } finally {
      setSaving(false);
    }
  };

  const handleLaunchTab = (targetTab: string) => {
    if (onSelectLang && activeLang !== selectedLang) {
      onSelectLang(selectedLang);
    }
    onNavigate(targetTab);
    onClose();
  };

  const emptyActivity: TodayActivitySnapshot = useMemo(
    () =>
      activity || {
        lang: selectedLang,
        dateKey: todayKey,
        srsTotalWords: 0,
        srsDueToday: 0,
        srsReviewedToday: 0,
        mistakesActive: 0,
        mistakesPracticedToday: 0,
        flashcardSessionsToday: 0,
        readingSessionsToday: 0,
        shadowingCountToday: 0,
        karaokePlaysToday: 0,
        roleplaySessionsToday: 0,
        vocabExamsToday: 0,
        mockExamsToday: 0,
        vocabGamesToday: 0,
        realStreakDays: 0,
        realLongestStreakDays: 0,
      },
    [activity, selectedLang, todayKey]
  );

  const missions: DailyMissionItem[] = useMemo(() => {
    if (!plan) return [];
    return generateDailyMissions(plan, emptyActivity, todayKey);
  }, [plan, emptyActivity, todayKey]);

  const completedTodayCount = useMemo(
    () => missions.filter((m) => m.isCompleted).length,
    [missions]
  );

  const allDoneToday = missions.length > 0 && completedTodayCount === missions.length;

  // Combine plan's recorded completed dates + real app streak + today's auto/manual completion
  const effectiveStreak = useMemo(() => {
    if (!plan) return emptyActivity.realStreakDays;
    const mergedDates = new Set<string>(plan.completedDateKeys || []);
    if (allDoneToday) {
      mergedDates.add(todayKey);
    }
    const { currentStreak } = computeStreakFromDates(mergedDates, todayKey);
    return Math.max(currentStreak, emptyActivity.realStreakDays);
  }, [plan, allDoneToday, todayKey, emptyActivity.realStreakDays]);

  const elapsed = useMemo(
    () => (plan ? getPlanElapsedInfo(plan, todayKey) : null),
    [plan, todayKey]
  );

  const coachRecommendation = useMemo(() => {
    if (!plan) return null;
    return getCoachRecommendation(plan, missions, emptyActivity, effectiveStreak);
  }, [plan, missions, emptyActivity, effectiveStreak]);

  const roadmapPhases = useMemo(() => {
    if (!plan) return [];
    return generateRoadmapPhases(plan, todayKey);
  }, [plan, todayKey]);

  const handleToggleMission = async (mission: DailyMissionItem) => {
    if (!plan) return;
    // If auto-completed from real learning activity today and not manually checked,
    // clicking gives gentle feedback by toggling manual check too or keeping auto state clear.
    if (mission.autoCompleted && !mission.manualCompleted) {
      return;
    }
    const updated = await toggleMissionManualCheck(plan, mission.id, missions, todayKey);
    setPlan(updated);
  };

  const handleQuickUpdatePace = async (minutes: StudyPaceMinutes) => {
    if (!plan || plan.dailyMinutes === minutes) return;
    setSaving(true);
    try {
      const updated = await saveStudyPlanV2({ ...plan, dailyMinutes: minutes });
      setPlan(updated);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickUpdateStyle = async (styleId: StudyStyleId) => {
    if (!plan || plan.styleId === styleId) return;
    setSaving(true);
    try {
      const updated = await saveStudyPlanV2({ ...plan, styleId });
      setPlan(updated);
    } finally {
      setSaving(false);
    }
  };

  const handleResetProgress = async () => {
    if (!plan) return;
    const ok = await showConfirm({
      title: 'รีเซ็ตความคืบหน้าของแผนนี้?',
      message:
        'ระบบจะรีเซ็ตวันที่เริ่มต้น สัปดาห์ปัจจุบัน และรายการติ๊กภารกิจกลับไปเริ่มสัปดาห์ที่ 1 ใหม่ โดยยังคงเป้าหมายและเวลาเรียนเดิมไว้ (ประวัติการเรียนจริงในคลังศัพท์และข้อสอบจะไม่ถูกลบ)',
      confirmLabel: 'รีเซ็ตความคืบหน้า',
      cancelLabel: 'ยกเลิก',
      tone: 'warning',
    });
    if (!ok) return;

    setSaving(true);
    try {
      const resetPlan = await saveStudyPlanV2({
        ...plan,
        startedDateKey: todayKey,
        manualChecksByDate: {},
        completedDateKeys: [],
        streakCount: 0,
      });
      setPlan(resetPlan);
      setActiveView('today');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAndRecreate = async () => {
    const ok = await showConfirm({
      title: 'สร้างแผนเป้าหมายใหม่?',
      message: `ต้องการลบแผนภาษา${selectedLang === 'CN' ? 'จีน (CN)' : 'อังกฤษ (EN)'} ปัจจุบัน และกลับไปเลือกการ์ดตั้งค่าเป้าหมายใหม่หรือไม่?`,
      confirmLabel: 'เริ่มสร้างแผนใหม่',
      cancelLabel: 'ยกเลิก',
      tone: 'danger',
    });
    if (!ok) return;

    setSaving(true);
    try {
      await deleteStudyPlanV2(selectedLang);
      setPlan(null);
      setHasLegacyPlan(false);
      resetWizardDefaults(selectedLang);
    } finally {
      setSaving(false);
    }
  };

  const currentGoalConfig = useMemo(() => {
    const list = GOAL_OPTIONS[selectedLang];
    return list.find((g) => g.id === draftGoalId) || list[0];
  }, [selectedLang, draftGoalId]);

  const isCn = selectedLang === 'CN';
  const accentPrimaryBg = isCn
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-indigo-600 hover:bg-indigo-700 text-white';
  const accentSoftBg = isCn
    ? 'bg-rose-50/70 border-rose-200/80 text-rose-900'
    : 'bg-indigo-50/70 border-indigo-200/80 text-indigo-900';
  const accentText = isCn ? 'text-rose-700' : 'text-indigo-700';
  const accentBorderSelected = isCn
    ? 'border-rose-600 bg-rose-50/50 ring-1 ring-rose-600'
    : 'border-indigo-600 bg-indigo-50/50 ring-1 ring-indigo-600';

  const handleOpenTutorial = () => {
    const startKey = plan ? 'modal_learning_plan' : 'modal_learning_plan_wizard';
    openTutorialGuide(startKey, {
      modalLayer: true,
      topicKeys: plan
        ? ['modal_learning_plan', 'modal_learning_plan_wizard']
        : ['modal_learning_plan_wizard', 'modal_learning_plan'],
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/55 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="วางแผนการเรียน"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, y: 14, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ duration: 0.18 }}
        className="bg-white w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* ── TOP HEADER (clean, zero nested buttons) ── */}
        <div className="shrink-0 px-5 sm:px-6 py-4 border-b border-slate-200 bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isCn ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
              }`}
            >
              <Compass size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-tight truncate">
                วางแผนการเรียน
              </h2>
              <p className="text-xs text-slate-500 truncate">
                โค้ชรายวันแบบโต้ตอบและแผนที่เส้นทาง • ใช้งานฟรี 0 เครดิต
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Language Switcher inside modal */}
            <div
              id="tutorial-plan-lang-switcher"
              className="inline-flex items-center p-0.5 rounded-xl bg-slate-100 border border-slate-200"
            >
              {(['EN', 'CN'] as StudyPlanLang[]).map((langCode) => {
                const active = selectedLang === langCode;
                return (
                  <button
                    key={langCode}
                    type="button"
                    onClick={() => setSelectedLang(langCode)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {langCode === 'EN' ? '🇬🇧 อังกฤษ (EN)' : '🇨🇳 จีน (CN)'}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleOpenTutorial}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="แนะนำวิธีใช้หน้าวางแผนการเรียน"
              aria-label="แนะนำวิธีใช้หน้าวางแผนการเรียน"
            >
              <HelpCircle size={14} className="shrink-0" />
              <span className="hidden sm:inline">แนะนำวิธีใช้</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="ปิดหน้าต่างวางแผนการเรียน"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* ── MAIN SCROLLABLE BODY ── */}
        <div className="flex-1 overflow-y-auto bg-slate-50/70">
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-500">
              <RefreshCw size={24} className="animate-spin text-indigo-600" />
              <p className="text-sm font-medium">กำลังซิงก์แผนการเรียนและกิจกรรมวันนี้...</p>
            </div>
          ) : !plan ? (
            /* ============================================================
               STATE A: 3-STEP VISUAL CARD WIZARD (< 30 SECONDS, 0 AI COST)
               ============================================================ */
            <div className="p-5 sm:p-7 max-w-3xl mx-auto">
              {hasLegacyPlan && (
                <div className="mb-5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm flex items-start gap-2.5">
                  <Sparkles size={16} className="shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    ระบบวางแผนการเรียนอัปเกรดเป็นแบบโค้ชรายวันและแผนที่เส้นทางเวอร์ชันใหม่แล้ว กรุณาเลือกการ์ด 3 ขั้นตอนด้านล่างเพื่อสร้างแผนใหม่ที่เชื่อมกับกิจกรรมจริงในแอปได้ทันที
                  </span>
                </div>
              )}

              {/* 3-Step Progress Header */}
              <div id="tutorial-plan-wizard-steps" className="mb-6">
                <div className="flex items-center justify-between gap-2 mb-3">
                  {[
                    { step: 1 as const, label: '1. เลือกเป้าหมาย' },
                    { step: 2 as const, label: '2. ระดับและระยะเวลา' },
                    { step: 3 as const, label: '3. เวลาต่อวันและสไตล์' },
                  ].map((item) => {
                    const isDone = wizardStep > item.step;
                    const isCurrent = wizardStep === item.step;
                    return (
                      <button
                        key={item.step}
                        type="button"
                        onClick={() => {
                          if (item.step <= wizardStep) setWizardStep(item.step);
                        }}
                        className={`flex-1 text-left pb-2 border-b-2 transition-colors ${
                          isCurrent
                            ? isCn
                              ? 'border-rose-600 text-slate-900'
                              : 'border-indigo-600 text-slate-900'
                            : isDone
                            ? 'border-emerald-500 text-emerald-700 cursor-pointer'
                            : 'border-slate-200 text-slate-400 cursor-default'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold">
                          {isDone ? <Check size={14} className="shrink-0" /> : null}
                          <span className="truncate">{item.label}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div id="tutorial-plan-wizard-body">
              {/* STEP 1: GOAL CARD PICKER */}
              {wizardStep === 1 && (
                <div>
                  <div className="mb-5">
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      เป้าหมายหลักสำหรับภาษา{isCn ? 'จีน (CN)' : 'อังกฤษ (EN)'} ของคุณคืออะไร?
                    </h3>
                    <p className="text-sm text-slate-500 mt-1">
                      เลือก 1 เป้าหมายที่ตรงใจที่สุด โค้ชจะจัดภารกิจรายวันและแผนที่เส้นทางให้สอดคล้องอัตโนมัติ
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {GOAL_OPTIONS[selectedLang].map((goal) => {
                      const Icon = getGoalIcon(goal.id);
                      const selected = draftGoalId === goal.id;
                      return (
                        <button
                          key={goal.id}
                          type="button"
                          onClick={() => handleSelectGoalCard(goal)}
                          className={`text-left p-4 sm:p-5 rounded-xl border transition-all bg-white cursor-pointer flex flex-col justify-between gap-3 ${
                            selected
                              ? accentBorderSelected
                              : 'border-slate-200 hover:border-slate-300 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                selected
                                  ? isCn
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-indigo-600 text-white'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              <Icon size={20} />
                            </div>
                            <div className="flex items-center gap-2">
                              {goal.recommended && (
                                <span className={`text-xs font-semibold ${accentText}`}>
                                  ยอดนิยม
                                </span>
                              )}
                              <span
                                className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                                  selected
                                    ? isCn
                                      ? 'bg-rose-600 border-rose-600 text-white'
                                      : 'bg-indigo-600 border-indigo-600 text-white'
                                    : 'border-slate-300'
                                }`}
                              >
                                {selected && <Check size={12} strokeWidth={3} />}
                              </span>
                            </div>
                          </div>

                          <div>
                            <div className="text-sm sm:text-base font-bold text-slate-900">
                              {goal.shortTitleTh}
                            </div>
                            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                              {goal.descriptionTh}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* STEP 2: LEVEL & DURATION */}
              {wizardStep === 2 && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      ระดับปัจจุบัน → เป้าหมาย และกรอบเวลาที่ต้องการ
                    </h3>
                    <p className="text-sm text-slate-500 mt-1">
                      เป้าหมายที่เลือก: <span className="font-semibold text-slate-800">{currentGoalConfig.shortTitleTh}</span>
                    </p>
                  </div>

                  {/* Level selectors */}
                  <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-2">
                          ระดับปัจจุบันของคุณ
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {currentGoalConfig.levelOptions.map((lv) => {
                            const selected = draftCurrentLevel === lv;
                            return (
                              <button
                                key={lv}
                                type="button"
                                onClick={() => setDraftCurrentLevel(lv)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                  selected
                                    ? accentBorderSelected + ' text-slate-900'
                                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                {lv}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-2">
                          ระดับเป้าหมายที่อยากไปให้ถึง
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {currentGoalConfig.levelOptions.map((lv) => {
                            const selected = draftTargetLevel === lv;
                            return (
                              <button
                                key={lv}
                                type="button"
                                onClick={() => setDraftTargetLevel(lv)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                  selected
                                    ? accentBorderSelected + ' text-slate-900'
                                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                }`}
                              >
                                {lv}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Duration cards */}
                  <div>
                    <div className="text-xs font-semibold text-slate-600 mb-2.5">
                      เลือกระยะเวลาของแผนที่เส้นทาง
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {DURATION_OPTIONS.map((opt) => {
                        const selected = draftDurationWeeks === opt.weeks;
                        return (
                          <button
                            key={opt.weeks}
                            type="button"
                            onClick={() => setDraftDurationWeeks(opt.weeks)}
                            className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
                              selected
                                ? accentBorderSelected
                                : 'border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-base font-bold text-slate-900 tabular-nums">
                                {opt.labelTh}
                              </span>
                              <span className={`text-xs font-semibold ${selected ? accentText : 'text-slate-400'}`}>
                                {opt.tagTh}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                              {opt.descTh}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 3: DAILY TIME & STYLE */}
              {wizardStep === 3 && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      จังหวะเวลาต่อวันและสไตล์การเรียนที่ถนัด
                    </h3>
                    <p className="text-sm text-slate-500 mt-1">
                      สามารถปรับเปลี่ยนเวลาและสไตล์ได้ทุกเมื่อภายหลังโดยไม่เสียประวัติสตรีค
                    </p>
                  </div>

                  {/* Daily Minutes */}
                  <div>
                    <div className="text-xs font-semibold text-slate-600 mb-2.5">
                      เวลาที่สะดวกเรียนต่อวัน
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {PACE_OPTIONS.map((pace) => {
                        const selected = draftDailyMinutes === pace.minutes;
                        return (
                          <button
                            key={pace.minutes}
                            type="button"
                            onClick={() => setDraftDailyMinutes(pace.minutes)}
                            className={`text-left p-3.5 rounded-xl border bg-white transition-all cursor-pointer ${
                              selected
                                ? accentBorderSelected
                                : 'border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="text-sm font-bold text-slate-900 tabular-nums">
                              {pace.labelTh}
                            </div>
                            <div className={`text-xs font-semibold mt-0.5 ${selected ? accentText : 'text-slate-500'}`}>
                              {pace.tagTh}
                            </div>
                            <div className="text-xs text-slate-400 mt-1.5">
                              {pace.missionCountLabel}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Learning Style */}
                  <div>
                    <div className="text-xs font-semibold text-slate-600 mb-2.5">
                      สไตล์การจัดภารกิจที่ชอบ
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {STYLE_OPTIONS.map((style) => {
                        const selected = draftStyleId === style.id;
                        return (
                          <button
                            key={style.id}
                            type="button"
                            onClick={() => setDraftStyleId(style.id)}
                            className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
                              selected
                                ? accentBorderSelected
                                : 'border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="text-sm font-bold text-slate-900">
                              {style.labelTh}
                            </div>
                            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                              {style.descTh}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Instant Preview Summary */}
                  <div className={`rounded-xl border p-4 ${accentSoftBg}`}>
                    <div className="text-xs font-semibold uppercase tracking-wide opacity-75">
                      ตัวอย่างแผนของคุณ
                    </div>
                    <div className="mt-1 text-sm font-bold">
                      {currentGoalConfig.shortTitleTh} ({draftCurrentLevel} → {draftTargetLevel}) •{' '}
                      <span className="tabular-nums">{draftDurationWeeks} สัปดาห์</span> •{' '}
                      <span className="tabular-nums">{draftDailyMinutes} นาที/วัน</span>
                    </div>
                    <p className="mt-1 text-xs opacity-85">
                      ระบบจะจัดภารกิจรายวันแบบจับคู่กับเครื่องมือจริงในแอป และตรวจจับความคืบหน้าให้คุณอัตโนมัติทุกวัน
                    </p>
                  </div>
                </div>
              )}
              </div>

              {/* Wizard Footer Actions */}
              <div
                id="tutorial-plan-wizard-footer"
                className="mt-7 pt-4 border-t border-slate-200 flex items-center justify-between gap-3"
              >
                {wizardStep > 1 ? (
                  <button
                    type="button"
                    onClick={() => setWizardStep((s) => (s === 3 ? 2 : 1))}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <ArrowLeft size={16} />
                    ย้อนกลับ
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">
                    ใช้เวลาตั้งค่าไม่ถึง 30 วินาที
                  </span>
                )}

                {wizardStep < 3 ? (
                  <button
                    type="button"
                    onClick={() => setWizardStep((s) => (s === 1 ? 2 : 3))}
                    className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold shadow-xs transition-colors cursor-pointer ${accentPrimaryBg}`}
                  >
                    ถัดไป
                    <ArrowRight size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleCreatePlan}
                    className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60 ${accentPrimaryBg}`}
                  >
                    <Target size={16} />
                    {saving ? 'กำลังสร้างแผน...' : 'สร้างแผนและเริ่มภารกิจวันนี้'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* ============================================================
               STATE B: INTERACTIVE DAILY COACH & MILESTONE ROADMAP
               ============================================================ */
            <div className="p-5 sm:p-6 space-y-5">
              {/* Top Summary Strip */}
              <div id="tutorial-plan-summary" className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                      <Calendar size={14} className={accentText} />
                      <span>
                        สัปดาห์ที่{' '}
                        <span className="tabular-nums text-slate-800">
                          {elapsed?.weekNumber}/{elapsed?.totalWeeks}
                        </span>
                      </span>
                      <span className="text-slate-300">•</span>
                      <span>
                        {plan.currentLevel} → {plan.targetLevel}
                      </span>
                      <span className="text-slate-300">•</span>
                      <span className="tabular-nums">{plan.dailyMinutes} นาที/วัน</span>
                    </div>
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900 mt-1 truncate">
                      {plan.goalTitleTh}
                    </h3>
                  </div>

                  {/* 3 Clean Tabular-Nums Metrics */}
                  <div className="flex items-center gap-4 sm:gap-6 shrink-0 border-t md:border-t-0 pt-3 md:pt-0 border-slate-100">
                    <div>
                      <div className="text-[11px] font-medium text-slate-500">ภารกิจวันนี้</div>
                      <div className="text-lg font-bold text-slate-900 tabular-nums">
                        {completedTodayCount}/{missions.length}
                      </div>
                    </div>
                    <div className="h-8 w-px bg-slate-200" />
                    <div>
                      <div className="text-[11px] font-medium text-slate-500">เรียนต่อเนื่อง</div>
                      <div className="text-lg font-bold text-slate-900 tabular-nums inline-flex items-center gap-1">
                        <Flame size={16} className={effectiveStreak > 0 ? 'text-amber-500' : 'text-slate-300'} />
                        {effectiveStreak} วัน
                      </div>
                    </div>
                    <div className="h-8 w-px bg-slate-200" />
                    <div>
                      <div className="text-[11px] font-medium text-slate-500">เส้นทางรวม</div>
                      <div className="text-lg font-bold text-slate-900 tabular-nums">
                        {elapsed?.timelinePct || 0}%
                      </div>
                    </div>
                  </div>
                </div>

                {/* Segmented View Tabs + Sync Action */}
                <div
                  id="tutorial-plan-view-tabs"
                  className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200/80">
                    {(
                      [
                        { id: 'today', label: 'ภารกิจวันนี้', Icon: CheckCircle2 },
                        { id: 'roadmap', label: 'แผนที่เส้นทาง', Icon: MapIcon },
                        { id: 'settings', label: 'ปรับแต่งแผน', Icon: SlidersHorizontal },
                      ] as const
                    ).map(({ id, label, Icon }) => {
                      const active = activeView === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setActiveView(id)}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Icon size={15} className={active ? accentText : 'text-slate-400'} />
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {activeView === 'today' && (
                    <button
                      type="button"
                      onClick={handleRefreshActivity}
                      disabled={refreshingActivity}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw size={13} className={refreshingActivity ? 'animate-spin' : ''} />
                      ซิงก์กิจกรรมวันนี้
                    </button>
                  )}
                </div>
              </div>

              {/* ── TAB 1: INTERACTIVE DAILY COACH ── */}
              {activeView === 'today' && (
                <div className="space-y-4">
                  {/* Next-Action Coach Callout */}
                  {coachRecommendation && (
                    <div
                      id="tutorial-plan-coach"
                      className={`rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                        coachRecommendation.allDoneToday
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                          : accentSoftBg
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                            coachRecommendation.allDoneToday
                              ? 'bg-emerald-600 text-white'
                              : isCn
                              ? 'bg-rose-600 text-white'
                              : 'bg-indigo-600 text-white'
                          }`}
                        >
                          {coachRecommendation.allDoneToday ? (
                            <Trophy size={18} />
                          ) : (
                            <Sparkles size={18} />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold opacity-75">
                            {coachRecommendation.allDoneToday
                              ? 'สรุปจากโค้ชประจำวัน'
                              : 'แนะนำอันดับ 1 จากโค้ช'}
                          </div>
                          <div className="text-sm sm:text-base font-bold mt-0.5 leading-snug">
                            {coachRecommendation.headlineTh}
                          </div>
                          <p className="text-xs sm:text-sm opacity-85 mt-0.5 leading-relaxed">
                            {coachRecommendation.detailTh}
                          </p>
                        </div>
                      </div>

                      {coachRecommendation.targetTab && (
                        <button
                          type="button"
                          onClick={() => handleLaunchTab(coachRecommendation.targetTab!)}
                          className={`shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold shadow-xs transition-colors cursor-pointer ${
                            coachRecommendation.allDoneToday
                              ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                              : accentPrimaryBg
                          }`}
                        >
                          {coachRecommendation.ctaLabelTh}
                          <ArrowRight size={15} />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Daily Mission Queue */}
                  <div id="tutorial-plan-missions" className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                    <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">
                          รายการภารกิจวันนี้
                        </h4>
                        <p className="text-xs text-slate-500">
                          ติ๊กสำเร็จให้อัตโนมัติเมื่อทำกิจกรรมจริงในแอป หรือกดติ๊กเองได้ทุกข้อ
                        </p>
                      </div>
                      <div className="text-xs font-semibold text-slate-600 tabular-nums shrink-0 inline-flex items-center gap-1">
                        <Clock size={13} className="text-slate-400" />
                        รวม {plan.dailyMinutes} นาที
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100">
                      {missions.map((mission) => (
                        <div
                          key={mission.id}
                          className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 transition-colors ${
                            mission.isCompleted ? 'bg-emerald-50/30' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            {/* Hybrid Check Button */}
                            <button
                              type="button"
                              onClick={() => handleToggleMission(mission)}
                              disabled={mission.autoCompleted && !mission.manualCompleted}
                              aria-label={
                                mission.isCompleted
                                  ? `ยกเลิกเครื่องหมายสำเร็จ: ${mission.titleTh}`
                                  : `ทำเครื่องหมายสำเร็จ: ${mission.titleTh}`
                              }
                              title={
                                mission.autoCompleted
                                  ? 'ตรวจจับความสำเร็จอัตโนมัติจากการเรียนจริงวันนี้'
                                  : mission.manualCompleted
                                  ? 'กดเพื่อยกเลิกติ๊ก'
                                  : 'กดเพื่อติ๊กสำเร็จด้วยตนเอง'
                              }
                              className={`mt-0.5 w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                                mission.isCompleted
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'bg-white border-slate-300 text-transparent hover:border-indigo-500 cursor-pointer'
                              } ${
                                mission.autoCompleted && !mission.manualCompleted
                                  ? 'cursor-default'
                                  : 'cursor-pointer'
                              }`}
                            >
                              <Check size={14} strokeWidth={3} />
                            </button>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                                <span
                                  className={`text-sm font-bold leading-snug ${
                                    mission.isCompleted
                                      ? 'text-slate-500 line-through'
                                      : 'text-slate-900'
                                  }`}
                                >
                                  {mission.titleTh}
                                </span>
                                <span className="text-xs font-medium text-slate-400 tabular-nums">
                                  {mission.minutes} นาที
                                </span>
                              </div>

                              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                                {mission.subtitleTh}
                              </p>

                              {/* Explicit Icon + Text Status */}
                              {mission.autoCompleted && mission.autoReasonTh ? (
                                <div className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 size={13} className="shrink-0" />
                                  <span>{mission.autoReasonTh}</span>
                                </div>
                              ) : mission.manualCompleted ? (
                                <div className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 size={13} className="shrink-0" />
                                  <span>ติ๊กสำเร็จด้วยตนเองแล้ว</span>
                                </div>
                              ) : null}
                            </div>
                          </div>

                          {/* 1-Click Deep-Link Launch */}
                          <div className="flex items-center justify-end sm:justify-start pl-9 sm:pl-0 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleLaunchTab(mission.targetTab)}
                              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                                mission.isCompleted
                                  ? 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                                  : 'bg-slate-900 hover:bg-slate-800 text-white'
                              }`}
                            >
                              {mission.isCompleted ? 'ฝึกเพิ่ม' : mission.ctaLabelTh}
                              <ArrowRight size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* ── TAB 2: VISUAL MILESTONE ROADMAP ── */}
              {activeView === 'roadmap' && (
                <div id="tutorial-plan-roadmap" className="space-y-4">
                  {/* Overall Progress Track */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
                    <div className="flex items-center justify-between text-xs sm:text-sm mb-2">
                      <span className="font-bold text-slate-900">
                        ความคืบหน้าตลอดแผน {plan.durationWeeks} สัปดาห์
                      </span>
                      <span className="font-bold text-slate-700 tabular-nums">
                        วันที่ {elapsed?.dayNumber}/{elapsed?.totalDays} ({elapsed?.timelinePct}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          isCn ? 'bg-rose-600' : 'bg-indigo-600'
                        }`}
                        style={{ width: `${Math.max(4, elapsed?.timelinePct || 0)}%` }}
                      />
                    </div>
                  </div>

                  {/* 3 Phases & Weekly Checkpoints */}
                  <div className="space-y-4">
                    {roadmapPhases.map((phase) => (
                      <div
                        key={phase.phaseIndex}
                        className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
                      >
                        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60">
                          <div>
                            <div className="text-sm font-bold text-slate-900">
                              {phase.titleTh}
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5">{phase.subtitleTh}</p>
                          </div>
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 tabular-nums">
                            {phase.status === 'completed' ? (
                              <>
                                <CheckCircle2 size={14} className="text-emerald-600" />
                                <span className="text-emerald-700">ผ่านแล้ว • {phase.weekRangeLabel}</span>
                              </>
                            ) : phase.status === 'current' ? (
                              <>
                                <Flag size={14} className={accentText} />
                                <span className={accentText}>ช่วงปัจจุบัน • {phase.weekRangeLabel}</span>
                              </>
                            ) : (
                              <>
                                <Circle size={13} className="text-slate-400" />
                                <span>กำลังจะถึง • {phase.weekRangeLabel}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="p-4 sm:p-5 space-y-3">
                          {phase.weeks.map((wk) => {
                            const isCurrent = wk.status === 'current';
                            const isDone = wk.status === 'completed';
                            return (
                              <div
                                key={wk.weekNumber}
                                className={`rounded-xl border p-3.5 sm:p-4 transition-colors ${
                                  isCurrent
                                    ? accentSoftBg
                                    : isDone
                                    ? 'bg-emerald-50/30 border-emerald-200/70'
                                    : 'bg-white border-slate-200/80'
                                }`}
                              >
                                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                                  <div className="flex items-start gap-3 min-w-0">
                                    <div className="mt-0.5 shrink-0">
                                      {isDone ? (
                                        <CheckCircle2 size={18} className="text-emerald-600" />
                                      ) : isCurrent ? (
                                        <Flag size={18} className={accentText} />
                                      ) : (
                                        <Circle size={18} className="text-slate-300" />
                                      )}
                                    </div>
                                    <div className="min-w-0">
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                        <span className="text-xs font-bold uppercase tracking-wide text-slate-500 tabular-nums">
                                          สัปดาห์ที่ {wk.weekNumber}
                                        </span>
                                        <span className="text-slate-300">•</span>
                                        <span
                                          className={`text-xs font-semibold ${
                                            isDone
                                              ? 'text-emerald-700'
                                              : isCurrent
                                              ? accentText
                                              : 'text-slate-500'
                                          }`}
                                        >
                                          {isDone
                                            ? 'เสร็จสิ้นแล้ว'
                                            : isCurrent
                                            ? 'สัปดาห์ปัจจุบัน'
                                            : 'กำลังจะถึง'}
                                        </span>
                                      </div>
                                      <div className="text-sm font-bold text-slate-900 mt-0.5">
                                        {wk.titleTh}
                                      </div>
                                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                                        {wk.focusTh}
                                      </p>
                                      <p className="text-xs font-medium text-slate-700 mt-1.5">
                                        {wk.checkpointTh}
                                      </p>
                                    </div>
                                  </div>

                                  {isCurrent && (
                                    <button
                                      type="button"
                                      onClick={() => handleLaunchTab(wk.targetTab)}
                                      className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-xs transition-colors cursor-pointer ${accentPrimaryBg}`}
                                    >
                                      ทำเช็กพอยต์สัปดาห์นี้
                                      <ArrowRight size={13} />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ── TAB 3: QUICK PLAN SETTINGS & RESET ── */}
              {activeView === 'settings' && (
                <div id="tutorial-plan-settings" className="space-y-4">
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">
                        ปรับเวลาเรียนต่อวัน (บันทึกทันทีโดยไม่เสียสตรีค)
                      </h4>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3">
                        {PACE_OPTIONS.map((pace) => {
                          const selected = plan.dailyMinutes === pace.minutes;
                          return (
                            <button
                              key={pace.minutes}
                              type="button"
                              disabled={saving}
                              onClick={() => handleQuickUpdatePace(pace.minutes)}
                              className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                                selected
                                  ? accentBorderSelected
                                  : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="text-sm font-bold text-slate-900 tabular-nums">
                                {pace.labelTh}
                              </div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {pace.missionCountLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100">
                      <h4 className="text-sm font-bold text-slate-900">
                        ปรับสไตล์การจัดภารกิจประจำวัน
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3">
                        {STYLE_OPTIONS.map((style) => {
                          const selected = plan.styleId === style.id;
                          return (
                            <button
                              key={style.id}
                              type="button"
                              disabled={saving}
                              onClick={() => handleQuickUpdateStyle(style.id)}
                              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                                selected
                                  ? accentBorderSelected
                                  : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                                {style.id === 'listen_speak' && (
                                  <Headphones size={14} className="text-slate-500" />
                                )}
                                {style.labelTh}
                              </div>
                              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                                {style.descTh}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Plan Management / Reset */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5">
                    <h4 className="text-sm font-bold text-slate-900">จัดการแผนการเรียน</h4>
                    <p className="text-xs text-slate-500 mt-1">
                      การรีเซ็ตหรือสร้างแผนใหม่จะไม่ลบคำศัพท์ในสมุด SRS หรือประวัติคะแนนข้อสอบของคุณ
                    </p>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleResetProgress}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        <RotateCcw size={15} />
                        รีเซ็ตความคืบหน้าเริ่มสัปดาห์ที่ 1
                      </button>

                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleDeleteAndRecreate}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        <Trash2 size={15} />
                        ลบแผนนี้และสร้างเป้าหมายใหม่
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
