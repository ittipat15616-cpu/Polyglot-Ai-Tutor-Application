import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Bot,
  Volume2,
  VolumeX,
  ArrowRight,
  ArrowLeft,
  X,
  Navigation,
  ChevronDown,
  Check,
  Compass,
  Info,
} from 'lucide-react';
import { TutorialStep, TutorialTopicOption } from '../../data/tutorialData';
import { playThaiTTS, stopThaiTTS } from '../../utils/audio';

interface TutorialOverlayProps {
  steps: TutorialStep[];
  isActive: boolean;
  onClose: () => void;
  activeTopicKey?: string;
  activeTopicTitle?: string;
  availableTopics?: TutorialTopicOption[];
  onSelectTopic?: (topicKey: string) => void;
  zIndexClass?: string;
}

export default function TutorialOverlay({
  steps,
  isActive,
  onClose,
  activeTopicKey,
  activeTopicTitle,
  availableTopics = [],
  onSelectTopic,
  zIndexClass = 'z-[70]',
}: TutorialOverlayProps) {
  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isTopicMenuOpen, setIsTopicMenuOpen] = useState<boolean>(false);
  const [timerSeconds, setTimerSeconds] = useState<number | null>(null);

  const lastStepAdvanceTimeRef = useRef<number>(0);
  const topicMenuRef = useRef<HTMLDivElement | null>(null);

  const currentStep = steps[currentStepIndex];

  const speakThai = (text: string) => {
    if (isMuted || !text) return;
    try {
      playThaiTTS(text);
    } catch (e) {
      console.log('Speech error:', e);
    }
  };

  // Compute bounding rect of target element (only if visibly rendered)
  const updateTargetPosition = () => {
    if (!currentStep || !currentStep.targetId) {
      setTargetRect(null);
      return;
    }
    const el = document.getElementById(currentStep.targetId);
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setTargetRect(rect);
        return;
      }
    }
    setTargetRect(null);
  };

  // Reset step & menu when overlay opens/closes or switches topic
  useEffect(() => {
    if (isActive) {
      setCurrentStepIndex(0);
      setIsTopicMenuOpen(false);
    } else {
      setIsTopicMenuOpen(false);
      stopThaiTTS();
    }
  }, [isActive, activeTopicKey]);

  // Clamp step index safely if steps array length shrinks
  useEffect(() => {
    if (steps.length > 0 && currentStepIndex >= steps.length) {
      setCurrentStepIndex(0);
    }
  }, [steps.length, currentStepIndex]);

  // Close topic menu when clicking outside
  useEffect(() => {
    if (!isTopicMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (topicMenuRef.current && !topicMenuRef.current.contains(e.target as Node)) {
        setIsTopicMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isTopicMenuOpen]);

  // Keyboard shortcuts: Escape to close, Left/Right to navigate
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if (e.key === 'Escape') {
        if (isTopicMenuOpen) {
          setIsTopicMenuOpen(false);
        } else {
          onClose();
        }
      } else if (e.key === 'ArrowRight') {
        setCurrentStepIndex((prev) => (prev < steps.length - 1 ? prev + 1 : prev));
      } else if (e.key === 'ArrowLeft') {
        setCurrentStepIndex((prev) => (prev > 0 ? prev - 1 : prev));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, isTopicMenuOpen, steps.length, onClose]);

  // Track target element position & trigger Thai TTS
  useEffect(() => {
    if (!isActive || !currentStep) return;

    if (currentStep.targetId) {
      const el = document.getElementById(currentStep.targetId);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
      }
    }

    updateTargetPosition();
    speakThai(currentStep.robotSpeech);

    let animationFrameId: number;
    const handleUpdate = () => {
      updateTargetPosition();
      animationFrameId = requestAnimationFrame(handleUpdate);
    };

    animationFrameId = requestAnimationFrame(handleUpdate);
    window.addEventListener('resize', updateTargetPosition);
    window.addEventListener('scroll', updateTargetPosition, true);

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', updateTargetPosition);
      window.removeEventListener('scroll', updateTargetPosition, true);
    };
  }, [isActive, currentStepIndex, activeTopicKey, isMuted]);

  // Initialize practice timer when step changes
  useEffect(() => {
    if (isActive && currentStep?.autoAdvanceTimer) {
      setTimerSeconds(currentStep.autoAdvanceTimer);
    } else {
      setTimerSeconds(null);
    }
  }, [isActive, currentStepIndex, activeTopicKey]);

  // Countdown tick
  useEffect(() => {
    if (timerSeconds === null || timerSeconds <= 0) return;
    const timeoutId = setTimeout(() => {
      setTimerSeconds((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearTimeout(timeoutId);
  }, [timerSeconds]);

  // Advance step when timer finishes
  useEffect(() => {
    if (timerSeconds === 0) {
      setTimerSeconds(null);
      setCurrentStepIndex((prev) => {
        if (prev < steps.length - 1) {
          return prev + 1;
        }
        onClose();
        return prev;
      });
    }
  }, [timerSeconds, steps.length, onClose]);

  // Hybrid interactivity: auto-advance on target click ONLY for click_to_advance (or legacy interactive) steps
  useEffect(() => {
    if (!isActive || !currentStep || !currentStep.targetId) return;

    const isClickToAdvance =
      currentStep.interactionMode === 'click_to_advance' ||
      (!currentStep.interactionMode && !currentStep.autoAdvanceTimer && !currentStep.requireManualNext);

    if (!isClickToAdvance) return;

    const el = document.getElementById(currentStep.targetId);
    if (!el) return;

    let advanceTimer: ReturnType<typeof setTimeout> | null = null;

    const handleTargetClick = () => {
      const now = Date.now();
      if (now - lastStepAdvanceTimeRef.current < 500) return;
      lastStepAdvanceTimeRef.current = now;

      if (advanceTimer) clearTimeout(advanceTimer);
      advanceTimer = setTimeout(() => {
        setCurrentStepIndex((prev) => {
          if (prev < steps.length - 1) return prev + 1;
          onClose();
          return prev;
        });
      }, 280);
    };

    el.addEventListener('click', handleTargetClick);
    return () => {
      el.removeEventListener('click', handleTargetClick);
      if (advanceTimer) clearTimeout(advanceTimer);
    };
  }, [isActive, currentStepIndex, steps.length, currentStep, activeTopicKey, onClose]);

  if (!isActive || !currentStep) return null;

  const isFirstStep = currentStepIndex === 0;
  const isLastStep = currentStepIndex === steps.length - 1;
  const isClickStep =
    currentStep.interactionMode === 'click_to_advance' ||
    (!currentStep.interactionMode && !currentStep.autoAdvanceTimer && !currentStep.requireManualNext);

  const pageTopics = availableTopics.filter((t) => t.group === 'page');
  const headerTopics = availableTopics.filter((t) => t.group === 'header');
  const canSwitchTopics = Boolean(onSelectTopic && availableTopics.length > 1);

  // Placement: center gracefully if target is unmounted, otherwise respect step placement
  const bannerPositionClass = !targetRect
    ? 'top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2'
    : currentStep.placement === 'bottom'
      ? 'bottom-20 md:bottom-10 left-1/2 -translate-x-1/2'
      : 'top-3 left-1/2 -translate-x-1/2';

  const currentTopicLabel =
    availableTopics.find((t) => t.key === activeTopicKey)?.label || activeTopicTitle || 'แนะนำการใช้งาน';

  return (
    <div
      data-tutorial-overlay="true"
      className={`fixed inset-0 ${zIndexClass} pointer-events-none overflow-hidden`}
    >
      {/* 1. SPOTLIGHT CUTOUT BACKDROP */}
      {targetRect ? (
        <div
          className="absolute inset-0 bg-slate-950/65 backdrop-blur-[2px] transition-all duration-200 pointer-events-none"
          style={{
            clipPath: `polygon(
              0% 0%,
              0% 100%,
              ${targetRect.left - 8}px 100%,
              ${targetRect.left - 8}px ${targetRect.top - 8}px,
              ${targetRect.right + 8}px ${targetRect.top - 8}px,
              ${targetRect.right + 8}px ${targetRect.bottom + 8}px,
              ${targetRect.left - 8}px ${targetRect.bottom + 8}px,
              ${targetRect.left - 8}px 100%,
              100% 100%,
              100% 0%
            )`,
          }}
        />
      ) : (
        <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[2px] pointer-events-none" />
      )}

      {/* 2. SPOTLIGHT BORDER OVER TARGET */}
      {targetRect && (
        <motion.div
          initial={{ scale: 1.06, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.2 }}
          key={`${activeTopicKey || 'default'}-${currentStep.targetId}-${currentStepIndex}`}
          style={{
            position: 'absolute',
            left: `${targetRect.left - 8}px`,
            top: `${targetRect.top - 8}px`,
            width: `${targetRect.width + 16}px`,
            height: `${targetRect.height + 16}px`,
          }}
          className="border-2 border-amber-400 rounded-2xl shadow-[0_0_24px_rgba(245,158,11,0.75)] pointer-events-none"
        />
      )}

      {/* 3. FLOATING ARROW POINTER */}
      {targetRect && (
        <motion.div
          initial={{ y: -8 }}
          animate={{ y: [0, -8, 0] }}
          transition={{ repeat: Infinity, duration: 1.25 }}
          style={{
            position: 'absolute',
            left: `${Math.min(Math.max(16, targetRect.left + targetRect.width / 2 - 14), window.innerWidth - 44)}px`,
            top: `${targetRect.top > 56 ? targetRect.top - 40 : targetRect.bottom + 14}px`,
          }}
          className="text-amber-400 drop-shadow-[0_0_10px_rgba(245,158,11,0.85)] pointer-events-none"
        >
          <Navigation
            size={26}
            className={`fill-amber-400 ${targetRect.top > 56 ? 'rotate-180' : ''}`}
          />
        </motion.div>
      )}

      {/* 4. TUTORIAL CARD + TOPIC SWITCHER */}
      <div className={`fixed ${bannerPositionClass} pointer-events-auto w-[92%] max-w-xl px-1`}>
        <AnimatePresence mode="wait">
          <motion.div
            key={`${activeTopicKey || 'default'}-${currentStepIndex}`}
            initial={{ opacity: 0, y: currentStep.placement === 'bottom' ? 14 : -14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: currentStep.placement === 'bottom' ? 10 : -10, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            className="bg-white/97 backdrop-blur-md shadow-2xl rounded-2xl p-4 border border-slate-200 flex flex-col gap-3 w-full relative"
          >
            {/* Header Row: Avatar, Topic Switcher / Step Counter, Controls */}
            <div className="flex items-center justify-between gap-2.5 pr-7">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 flex items-center justify-center shrink-0 shadow-sm">
                  <Bot size={19} className="text-white" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
                    <span className="font-bold text-indigo-700 tabular-nums shrink-0">
                      {currentStepIndex + 1} / {steps.length}
                    </span>
                    <span aria-hidden="true">·</span>

                    {canSwitchTopics ? (
                      <div className="relative min-w-0" ref={topicMenuRef}>
                        <button
                          type="button"
                          onClick={() => setIsTopicMenuOpen((o) => !o)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap max-w-[200px] sm:max-w-[260px]"
                          title="เปลี่ยนหัวข้อคำแนะนำ"
                        >
                          <Compass size={13} className="text-indigo-600 shrink-0" />
                          <span className="truncate">{currentTopicLabel}</span>
                          <ChevronDown
                            size={13}
                            className={`shrink-0 text-slate-400 transition-transform ${
                              isTopicMenuOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {isTopicMenuOpen && (
                          <div className="absolute left-0 top-full mt-2 w-72 max-h-72 overflow-y-auto bg-white rounded-xl shadow-2xl border border-slate-200 py-2 z-50">
                            {pageTopics.length > 0 && (
                              <div className="pb-1">
                                <div className="px-3 py-1 text-[11px] font-semibold text-slate-400">
                                  หัวข้อในหน้านี้
                                </div>
                                {pageTopics.map((topic) => {
                                  const selected = topic.key === activeTopicKey;
                                  return (
                                    <button
                                      key={topic.key}
                                      type="button"
                                      onClick={() => {
                                        onSelectTopic?.(topic.key);
                                        setIsTopicMenuOpen(false);
                                      }}
                                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                        selected
                                          ? 'bg-indigo-50 text-indigo-800 font-bold'
                                          : 'text-slate-700 hover:bg-slate-50 font-medium'
                                      }`}
                                    >
                                      <span className="truncate">{topic.label}</span>
                                      {selected && <Check size={14} className="text-indigo-600 shrink-0" />}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {headerTopics.length > 0 && (
                              <div className={pageTopics.length > 0 ? 'pt-1.5 mt-1 border-t border-slate-100' : ''}>
                                <div className="px-3 py-1 text-[11px] font-semibold text-slate-400">
                                  แถบเครื่องมือด้านบน & เริ่มต้นใช้งาน
                                </div>
                                {headerTopics.map((topic) => {
                                  const selected = topic.key === activeTopicKey;
                                  return (
                                    <button
                                      key={topic.key}
                                      type="button"
                                      onClick={() => {
                                        onSelectTopic?.(topic.key);
                                        setIsTopicMenuOpen(false);
                                      }}
                                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                        selected
                                          ? 'bg-indigo-50 text-indigo-800 font-bold'
                                          : 'text-slate-700 hover:bg-slate-50 font-medium'
                                      }`}
                                    >
                                      <span className="truncate">{topic.label}</span>
                                      {selected && <Check size={14} className="text-indigo-600 shrink-0" />}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="truncate text-slate-600 font-semibold">{currentTopicLabel}</span>
                    )}
                  </div>

                  <h3 className="text-sm font-bold text-slate-900 leading-snug truncate mt-0.5">
                    {currentStep.title}
                  </h3>
                </div>
              </div>

              {/* Mute TTS Toggle */}
              <button
                type="button"
                onClick={() => {
                  const nextMute = !isMuted;
                  setIsMuted(nextMute);
                  if (nextMute) {
                    stopThaiTTS();
                  } else {
                    speakThai(currentStep.robotSpeech);
                  }
                }}
                className={`p-2 rounded-lg border text-xs transition-colors shrink-0 cursor-pointer ${
                  isMuted
                    ? 'bg-slate-100 border-slate-200 text-slate-400 hover:text-slate-600'
                    : 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                }`}
                title={isMuted ? 'เปิดเสียงพากย์' : 'ปิดเสียงพากย์'}
              >
                {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
            </div>

            {/* Speech Content */}
            <div className="w-full bg-slate-50 rounded-xl px-3.5 py-3 border border-slate-100 space-y-2">
              <p className="text-sm text-slate-800 font-medium leading-relaxed">
                {currentStep.robotSpeech}
              </p>

              {/* Graceful hint when target button is not currently visible on screen */}
              {!targetRect && currentStep.fallbackHint && (
                <div className="flex items-start gap-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                  <Info size={14} className="shrink-0 mt-0.5 text-amber-600" />
                  <span>{currentStep.fallbackHint}</span>
                </div>
              )}

              {/* Action Hint / Countdown Metadata */}
              {(currentStep.actionHint || timerSeconds !== null) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/60 text-xs">
                  {currentStep.actionHint ? (
                    <span className="text-indigo-700 font-semibold">
                      {isClickStep && targetRect
                        ? `ลองกด: ${currentStep.actionHint} (หรือกด "ถัดไป")`
                        : currentStep.actionHint}
                    </span>
                  ) : (
                    <span />
                  )}
                  {timerSeconds !== null && (
                    <span className="font-bold text-amber-700 tabular-nums">
                      เหลือ {timerSeconds} วินาที
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Footer Row: Step Progress Dots + Prev / Next */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {steps.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setCurrentStepIndex(idx)}
                    aria-label={`ไปยังขั้นตอนที่ ${idx + 1}`}
                    className={`h-1.5 rounded-full transition-all cursor-pointer ${
                      idx === currentStepIndex
                        ? 'w-5 bg-indigo-600'
                        : idx < currentStepIndex
                          ? 'w-2 bg-indigo-300 hover:bg-indigo-400'
                          : 'w-2 bg-slate-200 hover:bg-slate-300'
                    }`}
                  />
                ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setCurrentStepIndex((prev) => Math.max(0, prev - 1))}
                  disabled={isFirstStep}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-35 text-slate-700 text-xs font-semibold transition-colors inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                >
                  <ArrowLeft size={13} /> ย้อนกลับ
                </button>

                {!isLastStep ? (
                  <button
                    type="button"
                    onClick={() => setCurrentStepIndex((prev) => Math.min(steps.length - 1, prev + 1))}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors inline-flex items-center gap-1 shadow-xs whitespace-nowrap cursor-pointer"
                  >
                    ถัดไป <ArrowRight size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shadow-xs whitespace-nowrap cursor-pointer"
                  >
                    เสร็จสิ้น
                  </button>
                )}
              </div>
            </div>

            {/* Close button top right */}
            <button
              type="button"
              onClick={onClose}
              className="absolute top-3 right-3 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              title="ปิดคำแนะนำ"
              aria-label="ปิดคำแนะนำ"
            >
              <X size={15} />
            </button>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
