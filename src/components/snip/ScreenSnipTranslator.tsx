import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crop, Lasso, Loader2, ShieldAlert, SquareDashed, X } from 'lucide-react';
import {
  captureScreenRegion,
  SnipCaptureResult,
  SnipPoint,
  SnipRect,
  SnipShapeMode,
} from '../../utils/screenSnipCapture';
import { ScreenSnipPopup } from './ScreenSnipPopup';

interface ScreenSnipTranslatorProps {
  activeTab: string;
  activeLang: 'EN' | 'CN' | 'TH';
  hasStarted: boolean;
  /** Incremented by the top-header trigger button in App.tsx */
  openTrigger?: number;
}

export const SNIP_EXAM_LOCKED_TABS = new Set(['placement', 'mocktests', 'vocab_exam']);
const SHAPE_STORAGE_KEY = 'polyglot_snip_shape_mode_v1';
const OPEN_SNIP_EVENT = 'polyglot:open-snip-translate';
const MIN_DRAG_PX = 10;

/**
 * Triggers the global Screen Snip Translator from anywhere in the app
 * (including Fullscreen Document portals). Automatically shows the Exam Lock
 * warning modal if called while on a Mock Exam / Assessment tab.
 */
export function triggerScreenSnipTranslate(preferredShape?: SnipShapeMode): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OPEN_SNIP_EVENT, {
      detail: { shapeMode: preferredShape },
    })
  );
}

/**
 * Clean, unobtrusive button for Fullscreen Document headers & toolbars.
 */
export const FullscreenSnipButton: React.FC<{
  variant?: 'light' | 'dark' | 'circle';
  className?: string;
}> = ({ variant = 'light', className = '' }) => {
  if (variant === 'circle') {
    return (
      <button
        type="button"
        data-snip-ui="true"
        onClick={() => triggerScreenSnipTranslate()}
        title="วาดกรอบ / วงแปลคำศัพท์ (ฟรี)"
        className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-full shadow-lg bg-sky-600 hover:bg-sky-700 text-white border border-sky-500 text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${className}`}
      >
        <Crop size={16} className="shrink-0" />
        <span>วาดกรอบแปล</span>
      </button>
    );
  }

  if (variant === 'dark') {
    return (
      <button
        type="button"
        data-snip-ui="true"
        onClick={() => triggerScreenSnipTranslate()}
        title="วาดกรอบหรือวงคำเพื่อแปลทันที (Alt+T)"
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs sm:text-sm font-bold shadow-sm border border-sky-400/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${className}`}
      >
        <Crop size={15} className="shrink-0" />
        <span>วาดกรอบแปล</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-snip-ui="true"
      onClick={() => triggerScreenSnipTranslate()}
      title="วาดกรอบหรือวงคำเพื่อแปลทันที (Alt+T)"
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs sm:text-sm shadow-xs border border-sky-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${className}`}
    >
      <Crop size={15} className="shrink-0" />
      <span>วาดกรอบแปล</span>
    </button>
  );
};

function loadSavedShapeMode(): SnipShapeMode {
  try {
    const raw = localStorage.getItem(SHAPE_STORAGE_KEY);
    if (raw === 'lasso' || raw === 'rect') return raw;
  } catch {
    // Ignore storage failures
  }
  return 'rect';
}

function buildLassoSvgPath(points: SnipPoint[]): string {
  if (points.length === 0) return '';
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)}`;
  }
  return d;
}

export const ScreenSnipTranslator: React.FC<ScreenSnipTranslatorProps> = ({
  activeTab,
  activeLang,
  hasStarted,
  openTrigger = 0,
}) => {
  const isExamLockedPage = SNIP_EXAM_LOCKED_TABS.has(activeTab);
  const isBlockedOnCurrentPage = !hasStarted || isExamLockedPage;

  const [shapeMode, setShapeMode] = useState<SnipShapeMode>(loadSavedShapeMode);
  const [isSelecting, setIsSelecting] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [dragRect, setDragRect] = useState<SnipRect | null>(null);
  const [lassoPoints, setLassoPoints] = useState<SnipPoint[]>([]);
  const [dragHint, setDragHint] = useState<string | null>(null);
  const [captureResult, setCaptureResult] = useState<SnipCaptureResult | null>(null);
  const [showExamLockNotice, setShowExamLockNotice] = useState(false);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const startPointRef = useRef<SnipPoint | null>(null);
  const lassoPointsRef = useRef<SnipPoint[]>([]);
  const activePointerIdRef = useRef<number | null>(null);
  const lastOpenTriggerRef = useRef<number>(openTrigger);

  const updateShapeMode = useCallback((next: SnipShapeMode) => {
    setShapeMode(next);
    setDragHint(null);
    setDragRect(null);
    setLassoPoints([]);
    lassoPointsRef.current = [];
    try {
      localStorage.setItem(SHAPE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Immediately reset any active selection/popup whenever entering an exam tab or leaving main app
  useEffect(() => {
    if (isBlockedOnCurrentPage) {
      setIsSelecting(false);
      setIsCapturing(false);
      setDragRect(null);
      setLassoPoints([]);
      lassoPointsRef.current = [];
      setDragHint(null);
      setCaptureResult(null);
      startPointRef.current = null;
      activePointerIdRef.current = null;
    } else {
      setShowExamLockNotice(false);
    }
  }, [isBlockedOnCurrentPage]);

  const startSelecting = useCallback(
    (overrideShape?: SnipShapeMode) => {
      if (!hasStarted) return;
      if (isExamLockedPage) {
        setShowExamLockNotice(true);
        return;
      }
      if (overrideShape) {
        updateShapeMode(overrideShape);
      }
      setCaptureResult(null);
      setDragRect(null);
      setLassoPoints([]);
      lassoPointsRef.current = [];
      setDragHint(null);
      setIsSelecting(true);
    },
    [hasStarted, isExamLockedPage, updateShapeMode]
  );

  const cancelSelecting = useCallback(() => {
    setIsSelecting(false);
    setIsCapturing(false);
    setDragRect(null);
    setLassoPoints([]);
    lassoPointsRef.current = [];
    setDragHint(null);
    startPointRef.current = null;
    activePointerIdRef.current = null;
  }, []);

  // Open selection mode (or show Exam Lock warning) when user clicks the top header button
  useEffect(() => {
    if (openTrigger > lastOpenTriggerRef.current) {
      lastOpenTriggerRef.current = openTrigger;
      startSelecting();
    }
  }, [openTrigger, startSelecting]);

  // Listen for global open triggers from Fullscreen Document viewers
  useEffect(() => {
    const onGlobalOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ shapeMode?: SnipShapeMode }>)?.detail;
      startSelecting(detail?.shapeMode);
    };
    window.addEventListener(OPEN_SNIP_EVENT, onGlobalOpen);
    return () => window.removeEventListener(OPEN_SNIP_EVENT, onGlobalOpen);
  }, [startSelecting]);

  // Global keyboard shortcuts (Alt+T to start snip or show exam lock notice; Escape to cancel; Tab to toggle shape while selecting)
  useEffect(() => {
    if (!hasStarted) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (showExamLockNotice && e.key === 'Escape') {
        e.preventDefault();
        setShowExamLockNotice(false);
        return;
      }
      if (isSelecting && e.key === 'Escape') {
        e.preventDefault();
        cancelSelecting();
        return;
      }
      if (isSelecting && e.key === 'Tab') {
        e.preventDefault();
        updateShapeMode(shapeMode === 'rect' ? 'lasso' : 'rect');
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 't') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          (e.target as HTMLElement | null)?.isContentEditable
        ) {
          return;
        }
        e.preventDefault();
        if (isExamLockedPage) {
          setShowExamLockNotice(true);
          return;
        }
        if (isSelecting) {
          cancelSelecting();
        } else {
          startSelecting();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    cancelSelecting,
    hasStarted,
    isExamLockedPage,
    isSelecting,
    shapeMode,
    showExamLockNotice,
    startSelecting,
    updateShapeMode,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isCapturing) return;
    if ((e.target as HTMLElement).closest('[data-snip-toolbar="true"]')) {
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
    const cx = Math.max(0, Math.min(window.innerWidth, e.clientX));
    const cy = Math.max(0, Math.min(window.innerHeight, e.clientY));

    activePointerIdRef.current = e.pointerId;
    startPointRef.current = { x: cx, y: cy };
    setDragHint(null);

    if (shapeMode === 'lasso') {
      const initPts = [{ x: cx, y: cy }];
      lassoPointsRef.current = initPts;
      setLassoPoints(initPts);
      setDragRect(null);
    } else {
      setDragRect({ left: cx, top: cy, width: 0, height: 0 });
      setLassoPoints([]);
      lassoPointsRef.current = [];
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !startPointRef.current) return;
    e.preventDefault();

    const cx = Math.max(0, Math.min(window.innerWidth, e.clientX));
    const cy = Math.max(0, Math.min(window.innerHeight, e.clientY));

    if (shapeMode === 'lasso') {
      const pts = lassoPointsRef.current;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(cx - last.x, cy - last.y) >= 4) {
        const nextPts = [...pts, { x: cx, y: cy }];
        lassoPointsRef.current = nextPts;
        setLassoPoints(nextPts);
      }
    } else {
      const sx = startPointRef.current.x;
      const sy = startPointRef.current.y;
      setDragRect({
        left: Math.min(sx, cx),
        top: Math.min(sy, cy),
        width: Math.abs(cx - sx),
        height: Math.abs(cy - sy),
      });
    }
  };

  const finishSelection = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !startPointRef.current) return;
    e.preventDefault();

    const cx = Math.max(0, Math.min(window.innerWidth, e.clientX));
    const cy = Math.max(0, Math.min(window.innerHeight, e.clientY));
    const sx = startPointRef.current.x;
    const sy = startPointRef.current.y;

    let finalRect: SnipRect;
    let finalLasso: SnipPoint[] | undefined;

    if (shapeMode === 'lasso') {
      const pts = [...lassoPointsRef.current, { x: cx, y: cy }];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      finalRect = {
        left: minX,
        top: minY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      };
      finalLasso = pts;
    } else {
      finalRect = {
        left: Math.min(sx, cx),
        top: Math.min(sy, cy),
        width: Math.abs(cx - sx),
        height: Math.abs(cy - sy),
      };
    }

    startPointRef.current = null;
    activePointerIdRef.current = null;
    setDragRect(null);
    setLassoPoints([]);
    lassoPointsRef.current = [];

    if (
      finalRect.width < MIN_DRAG_PX ||
      finalRect.height < MIN_DRAG_PX ||
      (shapeMode === 'lasso' && (!finalLasso || finalLasso.length < 4))
    ) {
      setDragHint(
        shapeMode === 'lasso'
          ? 'ลากเส้นวงรอบคำหรือประโยคที่ต้องการแปลให้ครบพื้นที่'
          : 'ลากกรอบสี่เหลี่ยมคลุมข้อความหรือภาพที่ต้องการแปล'
      );
      return;
    }

    setIsCapturing(true);

    // Hide overlay synchronously so hit-testing sees the TRUE topmost visible DOM/media beneath it
    const overlayEl = overlayRef.current;
    if (overlayEl) {
      overlayEl.style.visibility = 'hidden';
      overlayEl.style.pointerEvents = 'none';
    }

    try {
      const result = await captureScreenRegion(finalRect, {
        shapeMode,
        lassoPoints: finalLasso,
      });
      setIsSelecting(false);
      setDragHint(null);
      setCaptureResult(result);
    } finally {
      if (overlayEl) {
        overlayEl.style.visibility = '';
        overlayEl.style.pointerEvents = '';
      }
      setIsCapturing(false);
    }
  };

  if (!hasStarted || typeof document === 'undefined') {
    return null;
  }

  const examContextLabel =
    activeTab === 'placement'
      ? 'หน้าวัดระดับภาษา'
      : activeTab === 'vocab_exam'
      ? 'หน้าสอบคำศัพท์'
      : 'หน้าจำลองสอบ';

  const lassoPathD = shapeMode === 'lasso' ? buildLassoSvgPath(lassoPoints) : '';

  const content = (
    <>
      {/* Full-Screen Selection Overlay (Portaled above Fullscreen Document modals) */}
      {isSelecting && !isExamLockedPage && (
        <div
          ref={overlayRef}
          data-snip-ui="true"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => void finishSelection(e)}
          onPointerCancel={cancelSelecting}
          className="fixed inset-0 z-[1000010] bg-slate-950/28 cursor-crosshair select-none touch-none"
        >
          {/* Floating Top Instruction & Mode Switcher Bar */}
          <div
            data-snip-toolbar="true"
            className="fixed top-[max(env(safe-area-inset-top),14px)] left-1/2 -translate-x-1/2 z-[1000012] max-w-[95vw] flex flex-wrap items-center justify-center gap-2 sm:gap-2.5 px-3 sm:px-4 py-2 rounded-2xl bg-slate-900/95 text-white border border-slate-700/90 shadow-2xl backdrop-blur-md"
          >
            {/* Segmented Mode Switcher: Box vs White-Dashed Lasso */}
            <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-800 border border-slate-700 shrink-0">
              <button
                type="button"
                onClick={() => updateShapeMode('rect')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  shapeMode === 'rect'
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <SquareDashed size={13} />
                <span>ครอบสี่เหลี่ยม</span>
              </button>
              <button
                type="button"
                onClick={() => updateShapeMode('lasso')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  shapeMode === 'lasso'
                    ? 'bg-sky-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Lasso size={13} />
                <span>วงอิสระ</span>
              </button>
            </div>

            <span className="text-xs font-semibold text-slate-200 leading-snug text-center hidden md:inline">
              {dragHint ||
                (shapeMode === 'lasso'
                  ? 'ลากวงเส้นปะสีขาวรอบคำหรือประโยคที่ต้องการแปล'
                  : 'ลากกรอบสี่เหลี่ยมคลุมคำหรือประโยคที่ต้องการแปล')}
            </span>

            {dragHint && (
              <span className="text-[11px] font-semibold text-amber-300 md:hidden w-full text-center">
                {dragHint}
              </span>
            )}

            <button
              type="button"
              onClick={cancelSelecting}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-colors cursor-pointer shrink-0 min-h-[32px]"
            >
              <X size={14} />
              <span>ยกเลิก</span>
            </button>
          </div>

          {/* Mode 1: Rectangle Selection Marquee (Exact original style preserved) */}
          {shapeMode === 'rect' && dragRect && dragRect.width > 2 && dragRect.height > 2 && (
            <div
              style={{
                left: `${dragRect.left}px`,
                top: `${dragRect.top}px`,
                width: `${dragRect.width}px`,
                height: `${dragRect.height}px`,
              }}
              className="fixed pointer-events-none border-2 border-sky-500 bg-sky-400/15 shadow-[0_0_0_9999px_rgba(15,23,42,0.18)] rounded-sm"
            >
              <div className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-bold tabular-nums whitespace-nowrap">
                {Math.round(dragRect.width)} × {Math.round(dragRect.height)}
              </div>
            </div>
          )}

          {/* Mode 2: Freehand Lasso Selection (Crisp White Dashed Line with subtle shadow for readability on light & dark documents) */}
          {shapeMode === 'lasso' && lassoPoints.length >= 2 && (
            <svg
              className="fixed inset-0 w-full h-full pointer-events-none"
              xmlns="http://www.w3.org/2000/svg"
            >
              {/* Soft translucent highlight inside the circled loop */}
              <path
                d={`${lassoPathD} Z`}
                fill="rgba(255, 255, 255, 0.14)"
                stroke="none"
              />
              {/* Subtle dark halo behind dashed white stroke so white dashes stay ultra-clear even on white PDF pages */}
              <path
                d={lassoPathD}
                fill="none"
                stroke="rgba(15, 23, 42, 0.55)"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="8 6"
              />
              {/* Primary White Dashed Lasso Stroke */}
              <path
                d={lassoPathD}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="8 6"
              />
              {/* Faint closing guide line back to start point */}
              {lassoPoints.length >= 3 && (
                <line
                  x1={lassoPoints[lassoPoints.length - 1].x}
                  y1={lassoPoints[lassoPoints.length - 1].y}
                  x2={lassoPoints[0].x}
                  y2={lassoPoints[0].y}
                  stroke="rgba(255, 255, 255, 0.55)"
                  strokeWidth="1.5"
                  strokeDasharray="4 5"
                />
              )}
              {/* Start point anchor dot */}
              <circle
                cx={lassoPoints[0].x}
                cy={lassoPoints[0].y}
                r="4"
                fill="#FFFFFF"
                stroke="#0F172A"
                strokeWidth="1.5"
              />
            </svg>
          )}
        </div>
      )}

      {/* Brief Capturing Indicator while untainting cross-origin document image */}
      {isCapturing && (
        <div
          data-snip-ui="true"
          className="fixed inset-0 z-[1000015] flex items-center justify-center pointer-events-none"
        >
          <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-slate-900/92 text-white text-xs sm:text-sm font-bold shadow-2xl border border-slate-700">
            <Loader2 size={16} className="animate-spin text-sky-400" />
            <span>กำลังจับข้อความและภาพจากพื้นที่ที่เลือก...</span>
          </div>
        </div>
      )}

      {/* Editable Free-First Translation Result Popup */}
      {captureResult && !isExamLockedPage && (
        <ScreenSnipPopup
          capture={captureResult}
          activeAppLang={activeLang}
          currentShapeMode={shapeMode}
          onChangeShapeMode={updateShapeMode}
          onClose={() => setCaptureResult(null)}
          onResnip={(nextShape) => startSelecting(nextShape)}
        />
      )}

      {/* Professional Exam Integrity Lock Modal (shown when user clicks locked snip button or Alt+T on Mock Exam / Assessment pages) */}
      {showExamLockNotice && (
        <div
          data-snip-ui="true"
          className="fixed inset-0 z-[1000040] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setShowExamLockNotice(false);
            }
          }}
        >
          <div className="w-full max-w-md rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="p-6 space-y-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                  <ShieldAlert size={22} />
                </div>
                <div className="space-y-1 min-w-0">
                  <h3 className="text-base font-extrabold text-slate-900 leading-snug">
                    จำกัดการใช้งานเครื่องมือแปลใน{examContextLabel}
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                    เพื่อความเที่ยงตรงในการประเมินผล และช่วยให้ผู้เรียนได้วัดระดับความรู้ความสามารถทางภาษาของตนเองอย่างแท้จริง ระบบจึงปิดใช้งานฟีเจอร์วาดกรอบ/วงแปลคำศัพท์ชั่วคราวใน{examContextLabel}ครับ
                  </p>
                </div>
              </div>

              <div className="rounded-2xl bg-slate-50 border border-slate-200/80 px-4 py-3 text-xs text-slate-600 leading-relaxed">
                คุณสามารถใช้งานฟีเจอร์วาดกรอบและวงแปลได้ตามปกติในหน้าบทเรียน คลังข้อสอบฝึกหัด โหมดดูเอกสารเต็มจอ โรงหนังภาษา และหน้าฝึกฝนอื่น ๆ ครับ
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowExamLockNotice(false)}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold transition-colors cursor-pointer min-h-[40px]"
                >
                  รับทราบ
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  return createPortal(content, document.body);
};

export default ScreenSnipTranslator;
