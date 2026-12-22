import React, { useEffect, useRef, useState } from 'react';
import { KaraokeLanguage, KaraokeLine } from '../../types/karaoke';
import {
  Repeat,
  ArrowDownCircle,
  Sparkles,
  Clock,
  Check,
  X,
  Pencil,
  Loader2,
  Lock,
  Hand,
} from 'lucide-react';
import {
  alignReadingTokensToWordTimings,
  formatKaraokeTimestamp,
  hasLineWordSync,
  hasSongWordSync,
  isMainKaraokeLanguage,
  parseKaraokeTimestampInput,
} from '../../utils/karaokeUtils';
import { getDuetTurnForLine } from './KaraokePartyBar';

interface KaraokeLyricsViewProps {
  lines: KaraokeLine[];
  language: KaraokeLanguage;
  isSynced: boolean;
  effectiveTimeSec: number;
  activeLineIndex: number;
  loopLineIndex: number | null;
  showThai: boolean;
  showPinyin: boolean;
  showReading?: boolean;
  duetMode?: boolean;
  myRoleSlot?: 'A' | 'B' | 'audience';
  onLineClick: (line: KaraokeLine) => void;
  onToggleLoopLine: (lineIndex: number) => void;
  onWordTap: (word: string, lineText: string) => void;
  onQuickUpdateLineTime?: (lineIndex: number, newTimeSec: number) => void;
  onOpenFullEditor?: (focusLineIndex?: number, initialTab?: 'line' | 'word') => void;
  incompleteLineIndices?: Set<number>;
  translatingLineIndices?: Set<number>;
  onTranslateSingleLine?: (lineIndex: number) => void;
  densityMode?: 'default' | 'landscape' | 'compact_landscape';
  scrollMode?: 'auto' | 'free';
  onScrollModeChange?: (mode: 'auto' | 'free') => void;
  hideHeaderBar?: boolean;
}

/**
 * Unicode-aware multi-language lyric tokenizer so learners in EN, ZH, JA, KO, TH, FR, ES, DE, VI, RU, etc.
 * can tap any word or readable chunk for instant explanations.
 */
function tokenizeLine(text: string, language: KaraokeLanguage): Array<{ token: string; clickable: boolean }> {
  if (!text) return [];
  const parts: Array<{ token: string; clickable: boolean }> = [];

  if (language === 'zh') {
    const regex = /([\u4E00-\u9FFF]+|[a-zA-Z0-9']+|[^\u4E00-\u9FFFa-zA-Z0-9']+)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const seg = m[0];
      if (/^[\u4E00-\u9FFF]+$/.test(seg)) {
        for (let i = 0; i < seg.length; i += 2) {
          parts.push({ token: seg.slice(i, i + 2), clickable: true });
        }
      } else if (/^[a-zA-Z0-9']+$/.test(seg)) {
        parts.push({ token: seg, clickable: true });
      } else {
        parts.push({ token: seg, clickable: false });
      }
    }
    return parts;
  }

  if (language === 'ja') {
    // Group Kanji, Katakana, Hiragana, or Latin runs cleanly for comfortable tapping
    const regex =
      /([\u4E00-\u9FFF]+|[\u30A0-\u30FFー]+|[\u3040-\u309F]+|[a-zA-Z0-9']+|[^\u4E00-\u9FFF\u30A0-\u30FFー\u3040-\u309Fa-zA-Z0-9']+)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const seg = m[0];
      if (/^[\u4E00-\u9FFF]+$/.test(seg)) {
        for (let i = 0; i < seg.length; i += 2) {
          parts.push({ token: seg.slice(i, i + 2), clickable: true });
        }
      } else if (/^[\u30A0-\u30FFー]+$/.test(seg)) {
        parts.push({ token: seg, clickable: true });
      } else if (/^[\u3040-\u309F]+$/.test(seg)) {
        if (seg.length <= 4) {
          parts.push({ token: seg, clickable: true });
        } else {
          for (let i = 0; i < seg.length; i += 3) {
            parts.push({ token: seg.slice(i, i + 3), clickable: true });
          }
        }
      } else if (/^[a-zA-Z0-9']+$/.test(seg)) {
        parts.push({ token: seg, clickable: true });
      } else {
        parts.push({ token: seg, clickable: false });
      }
    }
    return parts;
  }

  // General Unicode-aware word tokenization (covers EN, KO, TH, FR, ES, DE, VI, RU, AR, HI, etc.)
  const regex = /([\p{L}\p{M}0-9'’-]+|[^\p{L}\p{M}0-9'’-]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const seg = m[0];
    const isWord = /\p{L}/u.test(seg);
    parts.push({ token: seg, clickable: isWord });
  }
  return parts;
}

export const KaraokeLyricsView: React.FC<KaraokeLyricsViewProps> = ({
  lines,
  language,
  isSynced,
  effectiveTimeSec,
  activeLineIndex,
  loopLineIndex,
  showThai,
  showPinyin,
  showReading,
  duetMode = false,
  myRoleSlot = 'audience',
  onLineClick,
  onToggleLoopLine,
  onWordTap,
  onQuickUpdateLineTime,
  onOpenFullEditor,
  incompleteLineIndices,
  translatingLineIndices,
  onTranslateSingleLine,
  densityMode = 'default',
  scrollMode: controlledScrollMode,
  onScrollModeChange,
  hideHeaderBar = false,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});
  // Explicit 2-mode scroll toggle: 'auto' (auto-focus active line centered inside pane) vs 'free' (manual free scroll inside pane)
  const [internalScrollMode, setInternalScrollMode] = useState<'auto' | 'free'>('auto');
  const scrollMode = controlledScrollMode ?? internalScrollMode;
  const setScrollMode = (next: 'auto' | 'free') => {
    setInternalScrollMode(next);
    onScrollModeChange?.(next);
  };
  const [userScrolling, setUserScrolling] = useState(false);
  const userScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Inline quick timestamp editor popover state (opens when user clicks top-right mm:ss)
  const [editingTimeIdx, setEditingTimeIdx] = useState<number | null>(null);
  const [editingTimeValue, setEditingTimeValue] = useState<string>('');
  const [editingTimeError, setEditingTimeError] = useState<string | null>(null);

  const isChinese = language === 'zh';
  const isOtherLang = !isMainKaraokeLanguage(language);
  const displayReading = showReading !== undefined ? showReading : showPinyin;
  const isCompactLandscape = densityMode === 'compact_landscape';
  const isLandscapeDense = densityMode === 'landscape';

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    };
  }, []);

  const centerLineInContainer = (idx: number, behavior: ScrollBehavior = 'smooth') => {
    const el = lineRefs.current[idx];
    const container = scrollContainerRef.current;
    if (!el || !container) return;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const elTopInScroll = elRect.top - containerRect.top + container.scrollTop;
    const targetTop = elTopInScroll - (container.clientHeight - el.clientHeight) / 2;
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior,
    });
  };

  // Auto-scroll ONLY inside scrollContainerRef (NEVER scrolls outer page) centering the active line cleanly
  useEffect(() => {
    if (
      scrollMode !== 'auto' ||
      !isSynced ||
      activeLineIndex < 0 ||
      userScrolling ||
      editingTimeIdx !== null
    ) {
      return;
    }
    centerLineInContainer(activeLineIndex, 'smooth');
  }, [activeLineIndex, isSynced, scrollMode, userScrolling, editingTimeIdx, densityMode]);

  const handleManualScroll = () => {
    if (!isSynced || scrollMode === 'free') return;
    setUserScrolling(true);
    if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    userScrollTimerRef.current = setTimeout(() => {
      setUserScrolling(false);
    }, 3800);
  };

  const scrollBackToActive = (switchToAuto = false) => {
    if (switchToAuto) setScrollMode('auto');
    setUserScrolling(false);
    if (activeLineIndex >= 0) {
      centerLineInContainer(activeLineIndex, 'smooth');
    }
  };

  const openQuickTimeEditor = (idx: number, line: KaraokeLine) => {
    if (editingTimeIdx === idx) {
      setEditingTimeIdx(null);
      setEditingTimeError(null);
      return;
    }
    setEditingTimeIdx(idx);
    setEditingTimeValue(
      line.timeSec >= 0 ? formatKaraokeTimestamp(line.timeSec, true) : formatKaraokeTimestamp(Math.max(0, effectiveTimeSec), true)
    );
    setEditingTimeError(null);
  };

  const applyQuickTimeInput = (idx: number) => {
    const parsed = parseKaraokeTimestampInput(editingTimeValue);
    if (parsed === null || parsed < 0) {
      setEditingTimeError('รูปแบบเวลาไม่ถูกต้อง เช่น 01:24 หรือ 84.5');
      return;
    }
    onQuickUpdateLineTime?.(idx, parsed);
    setEditingTimeIdx(null);
    setEditingTimeError(null);
  };

  const applyQuickNudge = (idx: number, line: KaraokeLine, delta: number) => {
    const base = line.timeSec >= 0 ? line.timeSec : Math.max(0, effectiveTimeSec);
    const next = Math.max(0, Math.round((base + delta) * 100) / 100);
    setEditingTimeValue(formatKaraokeTimestamp(next, true));
    onQuickUpdateLineTime?.(idx, next);
  };

  const applyLiveTapSync = (idx: number) => {
    const liveSec = Math.max(0, Math.round(effectiveTimeSec * 100) / 100);
    onQuickUpdateLineTime?.(idx, liveSec);
    setEditingTimeIdx(null);
    setEditingTimeError(null);
  };

  if (lines.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-400">
        <p className="font-bold text-slate-600">ยังไม่มีเนื้อเพลงสำหรับเวอร์ชันนี้</p>
        <p className="text-xs mt-1">ลองวางเนื้อเพลงเอง หรือกดค้นหาเวอร์ชันเนื้อเพลงใหม่ได้เลยครับ</p>
      </div>
    );
  }

  const accentBg = isChinese
    ? 'bg-rose-50/90 border-rose-200/90'
    : isOtherLang
    ? 'bg-teal-50/90 border-teal-200/90'
    : 'bg-indigo-50/90 border-indigo-200/90';
  const accentBar = isChinese ? 'bg-rose-500' : isOtherLang ? 'bg-teal-600' : 'bg-indigo-600';
  const activeWordColor = isChinese ? 'text-rose-700' : isOtherLang ? 'text-teal-700' : 'text-indigo-700';
  const activeReadingColor = isChinese ? 'text-rose-600' : isOtherLang ? 'text-teal-600' : 'text-indigo-600';
  const sweepActiveHex = isChinese ? '#be123c' : isOtherLang ? '#0f766e' : '#4338ca';
  const sweepBaseHex = '#64748b';
  const readingSweepActiveHex = '#0284c7'; // Crisp sky-blue focus sweep for Pinyin / Reading row
  const readingSweepBaseHex = '#94a3b8';
  const songHasWordSync = hasSongWordSync(lines);

  return (
    <div className="relative h-full min-h-0 flex flex-col overflow-hidden">
      {/* Header bar: Explicit 2-Mode Scroll Switcher (hidden when merged into Studio bar in landscape) */}
      {!hideHeaderBar && (
        <div className="px-3.5 py-2 border-b border-slate-100 bg-slate-50/90 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles
              size={12}
              className={`shrink-0 ${
                isChinese ? 'text-rose-500' : isOtherLang ? 'text-teal-600' : 'text-indigo-500'
              }`}
            />
            <span className="truncate">
              {songHasWordSync
                ? 'ซิงค์ตรงทุกคำ • คลิกท่อนเพื่อข้ามเวลา • แตะคำศัพท์เพื่อแปล'
                : 'คลิกท่อนเพื่อข้ามเวลา • แตะคำศัพท์เพื่อแปล • แตะเวลาขวาบนเพื่อแก้จังหวะ'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isSynced && (
              <span className="font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                ยังไม่จับเวลา
              </span>
            )}
            <div className="inline-flex items-center bg-white border border-slate-200 rounded-xl p-0.5 shadow-2xs">
              <button
                type="button"
                onClick={() => scrollBackToActive(true)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                  scrollMode === 'auto'
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="เลื่อนเนื้อเพลงตามท่อนปัจจุบันอัตโนมัติในกรอบเนื้อเพลง"
              >
                <Lock size={11} />
                <span>เลื่อนตามอัตโนมัติ</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setScrollMode('free');
                  setUserScrolling(false);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                  scrollMode === 'free'
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="เลื่อนดูเนื้อเพลงเองได้อิสระโดยไม่ดึงกลับอัตโนมัติ"
              >
                <Hand size={11} />
                <span>เลื่อนดูอิสระ</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scrollable Lyrics Canvas (strictly internal scroll via min-h-0 flex-1 overflow-y-auto overscroll-contain) */}
      <div
        ref={scrollContainerRef}
        onWheel={handleManualScroll}
        onTouchMove={handleManualScroll}
        className={`flex-1 min-h-0 overflow-y-auto overscroll-contain scroll-smooth ${
          isCompactLandscape
            ? 'px-2 py-2 space-y-1'
            : isLandscapeDense
            ? 'px-3.5 py-3 space-y-1.5'
            : 'px-4 sm:px-6 py-5 space-y-2.5'
        }`}
      >
        {lines.map((line, idx) => {
          const isActive = isSynced && idx === activeLineIndex;
          const isNextUp = isSynced && activeLineIndex >= 0 && idx === activeLineIndex + 1;
          const isPast = isSynced && activeLineIndex >= 0 && idx < activeLineIndex;
          const isLooped = loopLineIndex === idx;
          const isEditingThisTime = editingTimeIdx === idx;
          const readingText = line.reading || line.pinyin || '';

          const lineTurn = duetMode ? getDuetTurnForLine(idx) : null;
          const isMyNextDuetTurn =
            duetMode &&
            isNextUp &&
            (lineTurn === 'DUET' ||
              (lineTurn === 'A' && myRoleSlot === 'A') ||
              (lineTurn === 'B' && myRoleSlot === 'B'));

          // Compute smooth 0..100% progress bar synced to the exact line-transition timestamp
          // so the bar starts cleanly at 0% on activation and hits 100% right before switching to the next line
          let sweepPct = 0;
          if (isActive && line.timeSec >= 0) {
            const visualStartSec = Math.max(0, line.timeSec - 0.15);
            let nextSwitchSec = -1;
            for (let j = idx + 1; j < lines.length; j++) {
              if (lines[j].timeSec > line.timeSec) {
                nextSwitchSec = Math.max(visualStartSec + 0.35, lines[j].timeSec - 0.15);
                break;
              }
            }
            const fallbackEnd = Math.max(visualStartSec + 0.6, line.endSec);
            const visualEndSec =
              nextSwitchSec > visualStartSec
                ? nextSwitchSec - fallbackEnd > 3.0
                  ? fallbackEnd
                  : nextSwitchSec
                : fallbackEnd;
            const dur = Math.max(0.35, visualEndSec - visualStartSec);
            sweepPct = Math.max(
              0,
              Math.min(100, ((effectiveTimeSec - visualStartSec) / dur) * 100)
            );
          }

          const lineHasWordSync = hasLineWordSync(line);
          const tokens = lineHasWordSync ? [] : tokenizeLine(line.text, language);

          return (
            <div
              key={`${line.index}_${idx}`}
              ref={(el) => {
                lineRefs.current[idx] = el;
              }}
              onClick={() => onLineClick(line)}
              className={`group relative border transition-all duration-200 cursor-pointer select-none ${
                isCompactLandscape
                  ? isActive
                    ? `rounded-xl px-2.5 py-1.5 ${accentBg} shadow-xs`
                    : 'rounded-xl px-2.5 py-1'
                  : isLandscapeDense
                  ? isActive
                    ? `rounded-2xl px-3.5 py-2 ${accentBg} shadow-xs`
                    : 'rounded-xl px-3.5 py-1.5'
                  : isActive
                  ? `rounded-2xl px-4 sm:px-5 py-3.5 ${accentBg} shadow-sm scale-[1.01]`
                  : 'rounded-2xl px-4 sm:px-5 py-3.5'
              } ${
                isActive
                  ? ''
                  : isMyNextDuetTurn
                  ? 'bg-amber-50/90 border-amber-300 shadow-2xs'
                  : isLooped
                  ? 'bg-amber-50/70 border-amber-200'
                  : 'bg-white border-transparent hover:border-slate-200 hover:bg-slate-50/80'
              }`}
            >
              {/* Left active indicator strip */}
              {isActive && (
                <div
                  className={`absolute left-0 w-1 rounded-r-full ${accentBar} ${
                    isCompactLandscape ? 'top-1.5 bottom-1.5' : 'top-2.5 bottom-2.5'
                  }`}
                />
              )}
              {!isActive && isMyNextDuetTurn && (
                <div className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-amber-500" />
              )}

              <div className="flex items-start justify-between gap-2">
                <div
                  className={`flex-1 min-w-0 ${
                    isCompactLandscape ? 'space-y-0.5' : isLandscapeDense ? 'space-y-0.5' : 'space-y-1'
                  }`}
                >
                  {/* Duet Singer Tag + 1-Line-Ahead Preparation Cue */}
                  {duetMode && lineTurn && (
                    <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold border ${
                          lineTurn === 'DUET'
                            ? 'bg-purple-50 text-purple-700 border-purple-200'
                            : lineTurn === 'A'
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        }`}
                      >
                        {lineTurn === 'DUET' ? 'ร้องพร้อมกัน (DUET)' : `นักร้อง ${lineTurn}`}
                      </span>
                      {isMyNextDuetTurn && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-500 text-white">
                          เตรียมตัว! ตาคุณท่อนถัดไป
                        </span>
                      )}
                    </div>
                  )}

                  {/* Reading / Pinyin / Romaji row above primary lyrics with synchronized 60fps sky-blue karaoke sweep */}
                  {displayReading && readingText && (
                    <div
                      className={`font-medium tracking-wide transition-colors ${
                        isCompactLandscape
                          ? isActive
                            ? 'text-[10.5px] leading-tight font-bold'
                            : 'text-[10px] leading-tight'
                          : isLandscapeDense
                          ? isActive
                            ? 'text-xs leading-tight font-bold'
                            : 'text-[11px] leading-tight'
                          : isActive
                          ? 'text-xs sm:text-sm leading-snug font-bold'
                          : 'text-xs sm:text-sm leading-snug'
                      } ${
                        isActive ? '' : isPast ? 'text-slate-400' : 'text-slate-500'
                      }`}
                    >
                      {isActive ? (
                        lineHasWordSync && line.words ? (
                          alignReadingTokensToWordTimings(readingText, line.words, language).map((rt, rIdx) => {
                            let rPct = 0;
                            if (rt.startSec >= 0) {
                              const rEnd = rt.endSec > rt.startSec ? rt.endSec : rt.startSec + 0.4;
                              if (effectiveTimeSec >= rEnd) {
                                rPct = 100;
                              } else if (effectiveTimeSec > rt.startSec) {
                                rPct = Math.max(
                                  0,
                                  Math.min(100, ((effectiveTimeSec - rt.startSec) / Math.max(0.06, rEnd - rt.startSec)) * 100)
                                );
                              }
                            }
                            return (
                              <span
                                key={rIdx}
                                style={{
                                  backgroundImage: `linear-gradient(90deg, ${readingSweepActiveHex} ${rPct.toFixed(1)}%, ${readingSweepBaseHex} ${rPct.toFixed(1)}%)`,
                                  WebkitBackgroundClip: 'text',
                                  backgroundClip: 'text',
                                  WebkitTextFillColor: 'transparent',
                                  color: 'transparent',
                                }}
                                className="inline"
                              >
                                {rt.text}
                              </span>
                            );
                          })
                        ) : (
                          <span
                            style={{
                              backgroundImage: `linear-gradient(90deg, ${readingSweepActiveHex} ${sweepPct.toFixed(1)}%, ${readingSweepBaseHex} ${sweepPct.toFixed(1)}%)`,
                              WebkitBackgroundClip: 'text',
                              backgroundClip: 'text',
                              WebkitTextFillColor: 'transparent',
                              color: 'transparent',
                            }}
                            className="inline"
                          >
                            {readingText}
                          </span>
                        )
                      ) : (
                        readingText
                      )}
                    </div>
                  )}

                  {/* Primary Lyric Text with clickable words & true 60fps per-word sweep (or line-level fallback) */}
                  <div
                    className={`transition-all duration-200 ${
                      isCompactLandscape
                        ? isActive
                          ? 'text-[14.5px] leading-snug font-extrabold text-slate-900'
                          : isPast
                          ? 'text-[12.5px] leading-tight font-semibold text-slate-400'
                          : 'text-[12.5px] leading-tight font-semibold text-slate-700'
                        : isLandscapeDense
                        ? isActive
                          ? 'text-[17px] leading-snug font-extrabold text-slate-900'
                          : isPast
                          ? 'text-[14px] leading-snug font-semibold text-slate-400'
                          : 'text-[14px] leading-snug font-semibold text-slate-700'
                        : isActive
                        ? 'text-lg sm:text-xl leading-relaxed font-extrabold text-slate-900'
                        : isPast
                        ? 'text-base sm:text-[17px] leading-relaxed font-semibold text-slate-400'
                        : 'text-base sm:text-[17px] leading-relaxed font-semibold text-slate-700'
                    }`}
                  >
                    {lineHasWordSync && line.words ? (
                      line.words.map((w, wIdx) => {
                        let wordPct = 0;
                        if (isActive && w.startSec >= 0) {
                          const end = w.endSec > w.startSec ? w.endSec : w.startSec + 0.5;
                          if (effectiveTimeSec >= end) {
                            wordPct = 100;
                          } else if (effectiveTimeSec > w.startSec) {
                            wordPct = Math.max(
                              0,
                              Math.min(100, ((effectiveTimeSec - w.startSec) / Math.max(0.06, end - w.startSec)) * 100)
                            );
                          }
                        }

                        const handleTapSyncedWord = (e: React.MouseEvent) => {
                          e.stopPropagation();
                          let lookupWord = w.text.trim();
                          // For single Chinese character tokens, pair with adjacent Hanzi when available for richer vocabulary explanation
                          if (isChinese && /^[\u4E00-\u9FFF]$/.test(lookupWord) && line.words) {
                            const nextTok = line.words[wIdx + 1]?.text?.trim() || '';
                            if (/^[\u4E00-\u9FFF]/.test(nextTok)) {
                              lookupWord = lookupWord + nextTok[0];
                            }
                          }
                          if (lookupWord) onWordTap(lookupWord, line.text);
                        };

                        return (
                          <span
                            key={wIdx}
                            onClick={handleTapSyncedWord}
                            title="แตะเพื่อดูคำอธิบายคำนี้"
                            style={
                              isActive
                                ? {
                                    backgroundImage: `linear-gradient(90deg, ${sweepActiveHex} ${wordPct.toFixed(1)}%, ${sweepBaseHex} ${wordPct.toFixed(1)}%)`,
                                    WebkitBackgroundClip: 'text',
                                    backgroundClip: 'text',
                                    WebkitTextFillColor: 'transparent',
                                    color: 'transparent',
                                  }
                                : undefined
                            }
                            className="inline hover:underline decoration-dotted underline-offset-4"
                          >
                            {w.text}
                          </span>
                        );
                      })
                    ) : (
                      tokens.map((part, tIdx) => {
                        if (!part.clickable) {
                          return <span key={tIdx}>{part.token}</span>;
                        }
                        const tokenProgress = tokens.length > 0 ? ((tIdx + 0.5) / tokens.length) * 100 : 0;
                        const isSwept = isActive && sweepPct >= tokenProgress;
                        return (
                          <span
                            key={tIdx}
                            onClick={(e) => {
                              e.stopPropagation();
                              onWordTap(part.token.trim(), line.text);
                            }}
                            title="แตะเพื่อดูคำอธิบายคำนี้"
                            className={`rounded px-0.5 transition-colors duration-150 ${
                              isSwept ? activeWordColor : ''
                            } hover:bg-white/90 hover:underline decoration-dotted underline-offset-4`}
                          >
                            {part.token}
                          </span>
                        );
                      })
                    )}
                  </div>

                  {/* Thai Translation row */}
                  {showThai && line.thaiTranslation && (
                    <div
                      className={`transition-colors ${
                        isCompactLandscape
                          ? isActive
                            ? 'text-[11px] leading-tight text-slate-700 font-medium'
                            : 'text-[10.5px] leading-tight'
                          : isLandscapeDense
                          ? isActive
                            ? 'text-xs leading-snug text-slate-700 font-medium'
                            : 'text-[11.5px] leading-tight'
                          : isActive
                          ? 'text-xs sm:text-sm leading-relaxed text-slate-700 font-medium'
                          : 'text-xs sm:text-sm leading-relaxed'
                      } ${isActive ? '' : isPast ? 'text-slate-400' : 'text-slate-500'}`}
                    >
                      {line.thaiTranslation}
                    </div>
                  )}

                  {/* Per-line 1-Click Translate button when this line is missing Thai translation or reading */}
                  {incompleteLineIndices?.has(idx) && onTranslateSingleLine && (
                    <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        disabled={Boolean(translatingLineIndices?.has(idx))}
                        onClick={() => onTranslateSingleLine(idx)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-500 text-amber-800 hover:text-white border border-amber-200 hover:border-amber-500 text-[11px] font-bold transition-all disabled:opacity-60"
                      >
                        {translatingLineIndices?.has(idx) ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Sparkles size={11} />
                        )}
                        <span>
                          {translatingLineIndices?.has(idx)
                            ? 'กำลังแปลท่อนนี้...'
                            : !line.thaiTranslation?.trim()
                            ? 'ยังไม่มีคำแปล • แปลท่อนนี้'
                            : 'ขาดคำอ่าน • แปลท่อนนี้'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Right meta: interactive timestamp button + loop button */}
                <div
                  className="relative flex flex-col items-end gap-1.5 shrink-0 pt-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {onQuickUpdateLineTime ? (
                    <button
                      type="button"
                      onClick={() => openQuickTimeEditor(idx, line)}
                      title="แตะเพื่อแก้เวลาท่อนนี้ หรือซิงก์ตามคลิปทันที"
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-mono text-[11px] font-bold border transition-all ${
                        isEditingThisTime
                          ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                          : line.timeSec >= 0
                          ? 'bg-white/80 border-transparent hover:border-indigo-200 hover:bg-indigo-50 text-slate-400 hover:text-indigo-700'
                          : 'bg-slate-50 border-slate-200 text-slate-400 hover:border-indigo-200 hover:text-indigo-700'
                      }`}
                    >
                      <Clock size={10} className="opacity-75" />
                      <span>{line.timeSec >= 0 ? formatKaraokeTimestamp(line.timeSec) : '--:--'}</span>
                    </button>
                  ) : (
                    isSynced &&
                    line.timeSec >= 0 && (
                      <span className="text-[11px] font-mono text-slate-400">
                        {formatKaraokeTimestamp(line.timeSec)}
                      </span>
                    )
                  )}

                  {isSynced && line.timeSec >= 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLoopLine(idx);
                      }}
                      title={isLooped ? 'ปิดการวนซ้ำท่อนนี้' : 'วนซ้ำเฉพาะท่อนนี้เพื่อฝึกออกเสียง'}
                      className={`p-1.5 rounded-lg border text-xs transition-all ${
                        isLooped
                          ? 'bg-amber-500 border-amber-500 text-white shadow-2xs'
                          : 'bg-white/80 border-slate-200 text-slate-400 opacity-70 group-hover:opacity-100 hover:text-indigo-600 hover:border-indigo-200'
                      }`}
                    >
                      <Repeat size={13} />
                    </button>
                  )}

                  {/* Inline Quick Timestamp Popover right at top-right of the line */}
                  {isEditingThisTime && onQuickUpdateLineTime && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-0 top-7 z-30 w-64 rounded-2xl bg-white border border-slate-200 shadow-xl p-3 space-y-2.5 text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-extrabold text-slate-800">
                          แก้เวลาท่อนที่ #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingTimeIdx(null)}
                          className="p-0.5 rounded text-slate-400 hover:text-slate-700"
                        >
                          <X size={13} />
                        </button>
                      </div>

                      {/* 1-Click Live Video Sync Button */}
                      <button
                        type="button"
                        onClick={() => applyLiveTapSync(idx)}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition-all"
                      >
                        <Clock size={13} />
                        <span>ซิงก์ตอนนี้ ({formatKaraokeTimestamp(Math.max(0, effectiveTimeSec), true)})</span>
                      </button>

                      {/* Direct mm:ss.d numeric input */}
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editingTimeValue}
                          onChange={(e) => {
                            setEditingTimeValue(e.target.value);
                            setEditingTimeError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') applyQuickTimeInput(idx);
                            if (e.key === 'Escape') setEditingTimeIdx(null);
                          }}
                          placeholder="01:24.5"
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-mono text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                        <button
                          type="button"
                          onClick={() => applyQuickTimeInput(idx)}
                          className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0"
                        >
                          <Check size={14} />
                        </button>
                      </div>

                      {editingTimeError && (
                        <p className="text-[10px] font-semibold text-rose-600">{editingTimeError}</p>
                      )}

                      {/* Quick fine-nudge controls */}
                      <div className="grid grid-cols-4 gap-1">
                        {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                          <button
                            key={delta}
                            type="button"
                            onClick={() => applyQuickNudge(idx, line, delta)}
                            className="py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 text-[10px] font-bold transition-colors"
                          >
                            {delta > 0 ? `+${delta}s` : `${delta}s`}
                          </button>
                        ))}
                      </div>

                      {onOpenFullEditor && (
                        <div className="pt-1.5 border-t border-slate-100 flex flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTimeIdx(null);
                              onOpenFullEditor(idx, 'word');
                            }}
                            className="w-full inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-[11px] font-extrabold text-indigo-700"
                          >
                            <Sparkles size={11} />
                            <span>เคาะซิงค์ทีละคำสำหรับท่อนนี้</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTimeIdx(null);
                              onOpenFullEditor(idx, 'line');
                            }}
                            className="w-full inline-flex items-center justify-center gap-1 text-[11px] font-bold text-slate-600 hover:text-indigo-700"
                          >
                            <Pencil size={11} />
                            <span>เปิดโหมดแก้ไขเต็ม / จับเวลาหลายท่อน</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Silky-smooth GPU-accelerated 60fps bottom progress sweep line on a clear empty track */}
              {isActive && (
                <div
                  className={`w-full bg-slate-200/85 rounded-full overflow-hidden ${
                    isCompactLandscape ? 'mt-1 h-[3px]' : isLandscapeDense ? 'mt-1.5 h-1.5' : 'mt-2.5 h-1.5'
                  }`}
                >
                  <div
                    className={`h-full w-full rounded-full will-change-transform ${accentBar}`}
                    style={{
                      transform: `scaleX(${Math.max(0, Math.min(1, sweepPct / 100))})`,
                      transformOrigin: 'left center',
                    }}
                  />
                </div>
              )}
            </div>
          );
        })}

        {/* Bottom padding so final lines center cleanly */}
        <div className={isCompactLandscape ? 'h-20' : 'h-28'} />
      </div>

      {/* Return to active line button when in Free Scroll mode or temporarily paused by wheel */}
      {isSynced && (scrollMode === 'free' || userScrolling) && activeLineIndex >= 0 && (
        <button
          type="button"
          onClick={() => scrollBackToActive(false)}
          className="absolute bottom-4 right-5 z-20 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold shadow-lg hover:bg-slate-800 transition-all"
        >
          <ArrowDownCircle size={15} />
          <span>กลับไปท่อนปัจจุบัน</span>
        </button>
      )}
    </div>
  );
};

export default KaraokeLyricsView;
