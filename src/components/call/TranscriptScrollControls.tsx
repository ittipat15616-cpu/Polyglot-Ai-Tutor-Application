import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, Hand } from 'lucide-react';

export type TranscriptScrollMode = 'auto' | 'free';

interface UseTranscriptAutoScrollOptions {
  /** Changes whenever new messages arrive or a streaming message grows. */
  contentKey: string | number;
  /** Number of rendered messages (used for unseen count & empty reset). */
  messageCount: number;
  /** Whether the scroll container is currently mounted & visible. */
  enabled?: boolean;
  /** Pixel tolerance from bottom considered "at latest message". */
  bottomThreshold?: number;
}

export interface UseTranscriptAutoScrollResult {
  containerRef: React.RefObject<HTMLDivElement | null>;
  scrollMode: TranscriptScrollMode;
  isAwayFromBottom: boolean;
  unseenCount: number;
  showJumpButton: boolean;
  selectAutoMode: () => void;
  selectFreeMode: () => void;
  jumpToLatest: () => void;
  handleScroll: () => void;
  handleWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  handleTouchStart: () => void;
}

/**
 * Shared Karaoke-style 2-mode transcript scroll controller for all AI call views.
 * - Strictly isolated to containerRef (NEVER calls scrollIntoView or scrolls the outer page).
 * - Default mode is 'auto' (keeps focus on latest message at bottom).
 * - Switches to 'free' when user clicks Free mode OR manually scrolls upward.
 * - Automatically returns to 'auto' when user manually scrolls back to the bottom OR clicks Jump-to-Latest.
 */
export function useTranscriptAutoScroll({
  contentKey,
  messageCount,
  enabled = true,
  bottomThreshold = 48,
}: UseTranscriptAutoScrollOptions): UseTranscriptAutoScrollResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollMode, setScrollMode] = useState<TranscriptScrollMode>('auto');
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  const [unseenCount, setUnseenCount] = useState(0);

  const scrollModeRef = useRef<TranscriptScrollMode>('auto');
  const isProgrammaticRef = useRef<boolean>(false);
  const programmaticTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const lastMessageCountRef = useRef<number>(messageCount);
  const wasEnabledRef = useRef<boolean>(enabled);

  const clearProgrammaticTimers = useCallback(() => {
    if (programmaticTimerRef.current !== null) {
      window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const markProgrammatic = useCallback(
    (durationMs: number) => {
      clearProgrammaticTimers();
      isProgrammaticRef.current = true;
      programmaticTimerRef.current = window.setTimeout(() => {
        isProgrammaticRef.current = false;
        programmaticTimerRef.current = null;
      }, durationMs);
    },
    [clearProgrammaticTimers]
  );

  useEffect(() => {
    return () => {
      clearProgrammaticTimers();
    };
  }, [clearProgrammaticTimers]);

  const snapToBottomInstant = useCallback(() => {
    const box = containerRef.current;
    if (!box) return;
    markProgrammatic(140);
    box.scrollTop = box.scrollHeight;
  }, [markProgrammatic]);

  // Handle message additions / streaming updates
  useEffect(() => {
    if (messageCount === 0) {
      lastMessageCountRef.current = 0;
      scrollModeRef.current = 'auto';
      setScrollMode('auto');
      setIsAwayFromBottom(false);
      setUnseenCount(0);
      return;
    }

    const delta = messageCount - lastMessageCountRef.current;
    if (delta > 0 && scrollModeRef.current === 'free') {
      setUnseenCount((prev) => prev + delta);
    }
    lastMessageCountRef.current = messageCount;

    if (!enabled) return;
    const box = containerRef.current;
    if (!box) return;

    if (scrollModeRef.current === 'auto') {
      snapToBottomInstant();
      setIsAwayFromBottom(false);
      setUnseenCount(0);
      const raf = window.requestAnimationFrame(() => {
        if (scrollModeRef.current === 'auto' && containerRef.current) {
          markProgrammatic(140);
          containerRef.current.scrollTop = containerRef.current.scrollHeight;
        }
      });
      return () => window.cancelAnimationFrame(raf);
    } else {
      const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
      if (dist > bottomThreshold) {
        setIsAwayFromBottom(true);
      }
    }
  }, [contentKey, messageCount, enabled, bottomThreshold, snapToBottomInstant, markProgrammatic]);

  // Snap cleanly to latest when pane becomes visible again while in auto mode
  useEffect(() => {
    if (enabled && !wasEnabledRef.current && scrollModeRef.current === 'auto') {
      const raf = window.requestAnimationFrame(() => {
        snapToBottomInstant();
        setIsAwayFromBottom(false);
        setUnseenCount(0);
      });
      wasEnabledRef.current = enabled;
      return () => window.cancelAnimationFrame(raf);
    }
    wasEnabledRef.current = enabled;
  }, [enabled, snapToBottomInstant]);

  const jumpToLatest = useCallback(() => {
    scrollModeRef.current = 'auto';
    setScrollMode('auto');
    setIsAwayFromBottom(false);
    setUnseenCount(0);

    const box = containerRef.current;
    if (!box) return;

    markProgrammatic(460);
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });

    // Ensure exact bottom alignment if streaming text grew during the smooth animation
    settleTimerRef.current = window.setTimeout(() => {
      if (scrollModeRef.current === 'auto' && containerRef.current) {
        markProgrammatic(120);
        containerRef.current.scrollTop = containerRef.current.scrollHeight;
      }
      settleTimerRef.current = null;
    }, 440);
  }, [markProgrammatic]);

  const selectFreeMode = useCallback(() => {
    clearProgrammaticTimers();
    isProgrammaticRef.current = false;
    scrollModeRef.current = 'free';
    setScrollMode('free');
  }, [clearProgrammaticTimers]);

  const handleScroll = useCallback(() => {
    if (isProgrammaticRef.current) return;
    const box = containerRef.current;
    if (!box) return;

    const hasOverflow = box.scrollHeight > box.clientHeight + 8;
    if (!hasOverflow) {
      setIsAwayFromBottom(false);
      return;
    }

    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (dist <= bottomThreshold) {
      // User manually scrolled back down to the latest message -> resume auto-scroll
      setIsAwayFromBottom(false);
      setUnseenCount(0);
      if (scrollModeRef.current !== 'auto') {
        scrollModeRef.current = 'auto';
        setScrollMode('auto');
      }
    } else {
      // User scrolled away from bottom -> switch to free-scroll
      setIsAwayFromBottom(true);
      if (scrollModeRef.current !== 'free') {
        scrollModeRef.current = 'free';
        setScrollMode('free');
      }
    }
  }, [bottomThreshold]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.deltaY < 0 && isProgrammaticRef.current) {
        // User immediately wins if they wheel upward during a smooth scroll
        clearProgrammaticTimers();
        isProgrammaticRef.current = false;
      }
    },
    [clearProgrammaticTimers]
  );

  const handleTouchStart = useCallback(() => {
    if (isProgrammaticRef.current) {
      clearProgrammaticTimers();
      isProgrammaticRef.current = false;
    }
  }, [clearProgrammaticTimers]);

  const showJumpButton = messageCount > 0 && (scrollMode === 'free' || isAwayFromBottom);

  return {
    containerRef,
    scrollMode,
    isAwayFromBottom,
    unseenCount,
    showJumpButton,
    selectAutoMode: jumpToLatest,
    selectFreeMode,
    jumpToLatest,
    handleScroll,
    handleWheel,
    handleTouchStart,
  };
}

interface TranscriptScrollModeToggleProps {
  scrollMode: TranscriptScrollMode;
  onSelectAuto: () => void;
  onSelectFree: () => void;
  theme?: 'light' | 'dark';
  compact?: boolean;
}

export const TranscriptScrollModeToggle: React.FC<TranscriptScrollModeToggleProps> = ({
  scrollMode,
  onSelectAuto,
  onSelectFree,
  theme = 'light',
  compact = false,
}) => {
  const isDark = theme === 'dark';
  const paddingClass = compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1 text-[11px]';
  const iconClass = compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0';

  return (
    <div
      role="group"
      aria-label="โหมดการเลื่อนบทพูด"
      className={`inline-flex items-center p-0.5 rounded-lg border shrink-0 ${
        isDark
          ? 'bg-slate-800/90 border-slate-700'
          : 'bg-slate-100 border-slate-200/80'
      }`}
    >
      <button
        type="button"
        onClick={onSelectAuto}
        aria-pressed={scrollMode === 'auto'}
        className={`inline-flex items-center gap-1 rounded-md font-semibold transition-all whitespace-nowrap cursor-pointer ${paddingClass} ${
          scrollMode === 'auto'
            ? isDark
              ? 'bg-indigo-500 text-white shadow-xs'
              : 'bg-white text-indigo-700 shadow-xs'
            : isDark
            ? 'text-slate-300 hover:text-white'
            : 'text-slate-600 hover:text-slate-900'
        }`}
        title="เลื่อนตามข้อความล่าสุดอัตโนมัติ"
      >
        <ArrowDownToLine className={iconClass} />
        <span>เลื่อนอัตโนมัติ</span>
      </button>
      <button
        type="button"
        onClick={onSelectFree}
        aria-pressed={scrollMode === 'free'}
        className={`inline-flex items-center gap-1 rounded-md font-semibold transition-all whitespace-nowrap cursor-pointer ${paddingClass} ${
          scrollMode === 'free'
            ? isDark
              ? 'bg-amber-500 text-slate-950 shadow-xs'
              : 'bg-white text-amber-700 shadow-xs'
            : isDark
            ? 'text-slate-300 hover:text-white'
            : 'text-slate-600 hover:text-slate-900'
        }`}
        title="เลื่อนดูบทพูดย้อนหลังได้อย่างอิสระ"
      >
        <Hand className={iconClass} />
        <span>เลื่อนอิสระ</span>
      </button>
    </div>
  );
};

interface JumpToLatestButtonProps {
  visible: boolean;
  unseenCount?: number;
  onClick: () => void;
  theme?: 'light' | 'dark';
}

export const JumpToLatestButton: React.FC<JumpToLatestButtonProps> = ({
  visible,
  unseenCount = 0,
  onClick,
  theme = 'light',
}) => {
  if (!visible) return null;
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={onClick}
      className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold shadow-lg transition-all hover:scale-[1.02] active:scale-[0.98] whitespace-nowrap cursor-pointer ${
        isDark
          ? 'bg-indigo-500 hover:bg-indigo-400 text-white border border-indigo-300/40'
          : 'bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-500/40'
      }`}
    >
      <ArrowDown className="w-3.5 h-3.5 shrink-0" />
      <span>กลับไปข้อความล่าสุด</span>
      {unseenCount > 0 && (
        <span
          className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
            isDark ? 'bg-white/20 text-white' : 'bg-white/25 text-white'
          }`}
        >
          +{unseenCount}
        </span>
      )}
    </button>
  );
};
