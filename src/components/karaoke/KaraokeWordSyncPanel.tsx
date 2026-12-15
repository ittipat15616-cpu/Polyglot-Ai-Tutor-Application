import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  CornerUpLeft,
  Pause,
  Play,
  RotateCcw,
  Square,
  Zap,
} from 'lucide-react';
import { KaraokeLanguage, KaraokeLine, KaraokeWordTiming } from '../../types/karaoke';
import {
  buildInitialWordTimings,
  countWordSyncedLines,
  formatKaraokeTimestamp,
  hasLineWordSync,
  isMainKaraokeLanguage,
  recalculateLineEndTimes,
  recalculateWordTimingsOnLine,
  tokenizeReadingForAlignment,
} from '../../utils/karaokeUtils';

interface KaraokeWordSyncPanelProps {
  lines: KaraokeLine[];
  language: KaraokeLanguage;
  durationSec: number;
  selectedLineIndex: number;
  currentTimeSec: number;
  syncOffsetSec: number;
  isPlaying: boolean;
  playbackRate: number;
  getPreciseTimeSec: () => number;
  onSelectLine: (idx: number) => void;
  onUpdateLines: React.Dispatch<React.SetStateAction<KaraokeLine[]>>;
  onSeekTo: (sec: number) => void;
  onTogglePlay: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onHint?: (msg: string) => void;
}

const SPEED_PRESETS = [0.5, 0.75, 1] as const;

export const KaraokeWordSyncPanel: React.FC<KaraokeWordSyncPanelProps> = ({
  lines,
  language,
  durationSec,
  selectedLineIndex,
  currentTimeSec,
  syncOffsetSec,
  isPlaying,
  playbackRate,
  getPreciseTimeSec,
  onSelectLine,
  onUpdateLines,
  onSeekTo,
  onTogglePlay,
  onChangePlaybackRate,
  onHint,
}) => {
  const safeLineIdx = Math.max(0, Math.min(selectedLineIndex, Math.max(0, lines.length - 1)));
  const isChinese = language === 'zh';
  const isOtherLang = !isMainKaraokeLanguage(language);

  // Pre-build normalized word arrays for ALL lines so the continuous scrolling lyrics view
  // renders every single word/character inline and smoothly flows from line to line.
  const allLineWords = useMemo<KaraokeWordTiming[][]>(
    () => lines.map((line) => buildInitialWordTimings(line, language)),
    [lines, language]
  );

  const activeLine = lines[safeLineIdx] || null;
  const activeWords = allLineWords[safeLineIdx] || [];

  // Focused word index inside safeLineIdx waiting for the next single-button tap
  const [wordCursor, setWordCursor] = useState<number>(() => {
    const words = allLineWords[safeLineIdx] || [];
    const firstUnstamped = words.findIndex((w) => !Number.isFinite(w.startSec) || w.startSec < 0);
    return firstUnstamped >= 0 ? firstUnstamped : 0;
  });
  const [autoRewindOnUndo, setAutoRewindOnUndo] = useState<boolean>(true);
  const [tapPulse, setTapPulse] = useState<number>(0);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lineRowRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const skipNextAutoCursorRef = useRef<boolean>(false);
  const cursorRef = useRef<{ lineIdx: number; wordIdx: number }>({
    lineIdx: safeLineIdx,
    wordIdx: wordCursor,
  });
  cursorRef.current = { lineIdx: safeLineIdx, wordIdx: wordCursor };

  const syncedLinesCount = useMemo(() => countWordSyncedLines(lines), [lines]);
  const liveEffectiveSec = Math.max(0, currentTimeSec + syncOffsetSec);

  // Smoothly center the active line inside the internal scrolling lyrics container (never scrolls outer page)
  const centerLineInScroll = useCallback((idx: number, behavior: ScrollBehavior = 'smooth') => {
    const el = lineRowRefs.current[idx];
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
  }, []);

  // When selectedLineIndex changes externally (e.g. from editor open), place cursor on first unstamped word
  // unless an explicit jump/tap already set the exact target wordCursor.
  useEffect(() => {
    if (skipNextAutoCursorRef.current) {
      skipNextAutoCursorRef.current = false;
    } else {
      const words = allLineWords[safeLineIdx] || [];
      const firstUnstamped = words.findIndex((w) => !Number.isFinite(w.startSec) || w.startSec < 0);
      const nextW = firstUnstamped >= 0 ? firstUnstamped : 0;
      cursorRef.current = { lineIdx: safeLineIdx, wordIdx: nextW };
      setWordCursor(nextW);
    }

    // Center active line smoothly inside the lyrics viewport
    requestAnimationFrame(() => {
      centerLineInScroll(safeLineIdx, 'smooth');
    });
  }, [safeLineIdx, centerLineInScroll]);

  // Keep wordCursor clamped if a line's token count changes
  useEffect(() => {
    if (activeWords.length > 0 && wordCursor >= activeWords.length) {
      const clamped = activeWords.length - 1;
      cursorRef.current = { lineIdx: safeLineIdx, wordIdx: clamped };
      setWordCursor(clamped);
    }
  }, [activeWords.length, safeLineIdx, wordCursor]);

  const jumpCursorTo = useCallback(
    (targetLineIdx: number, targetWordIdx: number) => {
      const clampedLine = Math.max(0, Math.min(targetLineIdx, Math.max(0, lines.length - 1)));
      const targetWords = allLineWords[clampedLine] || [];
      const clampedWord = Math.max(0, Math.min(targetWordIdx, Math.max(0, targetWords.length - 1)));
      cursorRef.current = { lineIdx: clampedLine, wordIdx: clampedWord };
      if (clampedLine !== safeLineIdx) {
        skipNextAutoCursorRef.current = true;
        onSelectLine(clampedLine);
      }
      setWordCursor(clampedWord);
      requestAnimationFrame(() => {
        centerLineInScroll(clampedLine, 'smooth');
      });
    },
    [allLineWords, centerLineInScroll, lines.length, onSelectLine, safeLineIdx]
  );

  const getNextLineStartSec = useCallback(
    (lineIdx: number, allLines: KaraokeLine[]): number | undefined => {
      for (let i = lineIdx + 1; i < allLines.length; i++) {
        const t = allLines[i].timeSec;
        if (Number.isFinite(t) && t >= 0) return t;
      }
      return undefined;
    },
    []
  );

  // Commit updated words for a line and keep line.timeSec / line.endSec automatically synchronized
  const commitWordsForLine = useCallback(
    (
      targetLineIdx: number,
      mutator: (
        words: KaraokeWordTiming[],
        line: KaraokeLine,
        allLines: KaraokeLine[]
      ) => { words: KaraokeWordTiming[]; explicitEndIndex?: number; prevLineSealSec?: number }
    ) => {
      onUpdateLines((prev) => {
        if (targetLineIdx < 0 || targetLineIdx >= prev.length) return prev;
        const targetLine = prev[targetLineIdx];
        const baseWords = buildInitialWordTimings(targetLine, language);
        const { words: rawUpdated, explicitEndIndex, prevLineSealSec } = mutator(
          baseWords,
          targetLine,
          prev
        );
        const nextLineStart = getNextLineStartSec(targetLineIdx, prev);
        const finalizedWords = recalculateWordTimingsOnLine(
          rawUpdated,
          nextLineStart,
          explicitEndIndex
        );

        const firstStamped = finalizedWords.find((w) => w.startSec >= 0);
        const hasAnyStamped = Boolean(firstStamped);

        const nextLines = prev.map((l, idx) => {
          // When stamping word #0 of a new line, neatly cap the previous line's last word endSec if it extends past this new line
          if (
            typeof prevLineSealSec === 'number' &&
            idx === targetLineIdx - 1 &&
            Array.isArray(l.words) &&
            l.words.length > 0
          ) {
            const sealedPrevWords = recalculateWordTimingsOnLine(l.words, prevLineSealSec);
            return { ...l, words: sealedPrevWords };
          }
          if (idx !== targetLineIdx) return l;
          return {
            ...l,
            timeSec: firstStamped ? firstStamped.startSec : l.timeSec,
            words: hasAnyStamped ? finalizedWords : undefined,
          };
        });

        return recalculateLineEndTimes(nextLines, durationSec || 240, false);
      });
    },
    [durationSec, getNextLineStartSec, language, onUpdateLines]
  );

  // =========================================================================
  // CORE SINGLE-BUTTON TAP ACTION
  // 1 tap -> stamps current focused word -> advances to next word immediately
  // If last word of line -> stamps it -> jumps immediately to word #0 of next line & auto-scrolls!
  // =========================================================================
  const handleSingleTapStamp = useCallback(() => {
    const curLineIdx = Math.max(0, Math.min(cursorRef.current.lineIdx, lines.length - 1));
    const curWords = allLineWords[curLineIdx] || [];
    if (curWords.length === 0) return;

    const rawPrecise = getPreciseTimeSec();
    const stampSec = Math.max(0, Math.round((rawPrecise + syncOffsetSec) * 100) / 100);
    const clampedCursor = Math.max(0, Math.min(cursorRef.current.wordIdx, curWords.length - 1));

    setTapPulse((c) => c + 1);

    commitWordsForLine(curLineIdx, (words) => {
      const next = words.map((w) => ({ ...w }));
      // Keep monotonic timestamps within the line
      let safeStamp = stampSec;
      for (let i = clampedCursor - 1; i >= 0; i--) {
        if (next[i].startSec >= 0) {
          if (safeStamp <= next[i].startSec + 0.04) {
            safeStamp = Math.round((next[i].startSec + 0.06) * 100) / 100;
          }
          break;
        }
      }

      next[clampedCursor] = {
        ...next[clampedCursor],
        startSec: safeStamp,
        endSec: -1,
      };

      // Close previous word's endSec smoothly at this new word's startSec unless sealed earlier
      if (clampedCursor > 0 && next[clampedCursor - 1].startSec >= 0) {
        const prevWord = next[clampedCursor - 1];
        if (prevWord.endSec <= prevWord.startSec || prevWord.endSec > safeStamp) {
          prevWord.endSec = safeStamp;
        }
      }

      return {
        words: next,
        prevLineSealSec: clampedCursor === 0 ? safeStamp : undefined,
      };
    });

    // Immediately advance focus to next word, or seamlessly to first word of next line!
    if (clampedCursor < curWords.length - 1) {
      const nextWordIdx = clampedCursor + 1;
      cursorRef.current = { lineIdx: curLineIdx, wordIdx: nextWordIdx };
      setWordCursor(nextWordIdx);
    } else if (curLineIdx < lines.length - 1) {
      // Find next non-empty line
      let nextLineIdx = curLineIdx + 1;
      while (nextLineIdx < lines.length - 1 && (allLineWords[nextLineIdx]?.length || 0) === 0) {
        nextLineIdx += 1;
      }
      cursorRef.current = { lineIdx: nextLineIdx, wordIdx: 0 };
      skipNextAutoCursorRef.current = true;
      onSelectLine(nextLineIdx);
      setWordCursor(0);
    } else {
      onHint?.('ซิงค์ครบจนถึงคำสุดท้ายของเพลงแล้วครับ กดบันทึกด้านล่างได้เลย');
    }
  }, [
    allLineWords,
    commitWordsForLine,
    getPreciseTimeSec,
    lines.length,
    onHint,
    onSelectLine,
    syncOffsetSec,
  ]);

  // Seal endSec of the last stamped word before a pause / instrumental solo
  const handleEndLastWord = useCallback(() => {
    const rawPrecise = getPreciseTimeSec();
    const endStamp = Math.max(0, Math.round((rawPrecise + syncOffsetSec) * 100) / 100);

    // Prefer the word right before current cursor; if cursor is at 0, seal the last word of previous line!
    let targetLineIdx = safeLineIdx;
    let targetWordIdx = wordCursor - 1;

    if (targetWordIdx < 0) {
      if (safeLineIdx > 0) {
        const prevWords = allLineWords[safeLineIdx - 1] || [];
        for (let i = prevWords.length - 1; i >= 0; i--) {
          if (prevWords[i].startSec >= 0) {
            targetLineIdx = safeLineIdx - 1;
            targetWordIdx = i;
            break;
          }
        }
      }
    } else {
      while (targetWordIdx >= 0 && activeWords[targetWordIdx]?.startSec < 0) {
        targetWordIdx -= 1;
      }
    }

    if (targetWordIdx < 0) return;

    commitWordsForLine(targetLineIdx, (words) => {
      const next = words.map((w) => ({ ...w }));
      const target = next[targetWordIdx];
      if (!target || target.startSec < 0) return { words: next };
      next[targetWordIdx] = { ...target, endSec: Math.max(target.startSec + 0.08, endStamp) };
      return { words: next, explicitEndIndex: targetWordIdx };
    });

    const wordLabel = (allLineWords[targetLineIdx]?.[targetWordIdx]?.text || '').trim();
    onHint?.(`จบคำ “${wordLabel}” ที่ ${formatKaraokeTimestamp(endStamp, true)}`);
  }, [activeWords, allLineWords, commitWordsForLine, getPreciseTimeSec, onHint, safeLineIdx, syncOffsetSec, wordCursor]);

  // Undo 1 Word seamlessly (even across line boundaries!) + optional -2s video rewind
  const handleUndoWord = useCallback(() => {
    if (lines.length === 0) return;

    let undoLineIdx = safeLineIdx;
    let undoWordIdx = wordCursor - 1;

    if (undoWordIdx < 0) {
      if (activeWords[0]?.startSec >= 0) {
        undoWordIdx = 0;
      } else if (safeLineIdx > 0) {
        undoLineIdx = safeLineIdx - 1;
        const prevWords = allLineWords[undoLineIdx] || [];
        undoWordIdx = Math.max(0, prevWords.length - 1);
      } else {
        return;
      }
    }

    commitWordsForLine(undoLineIdx, (words) => {
      const next = words.map((w) => ({ ...w }));
      if (undoWordIdx >= 0 && undoWordIdx < next.length) {
        next[undoWordIdx] = { ...next[undoWordIdx], startSec: -1, endSec: -1 };
      }
      return { words: next };
    });

    jumpCursorTo(undoLineIdx, undoWordIdx);

    if (autoRewindOnUndo) {
      onSeekTo(Math.max(0, getPreciseTimeSec() - 2));
    }
  }, [
    activeWords,
    allLineWords,
    autoRewindOnUndo,
    commitWordsForLine,
    getPreciseTimeSec,
    jumpCursorTo,
    lines.length,
    onSeekTo,
    safeLineIdx,
    wordCursor,
  ]);

  // Reset current line's word timings & jump back to word #0
  const handleResetCurrentLine = useCallback(() => {
    if (!activeLine) return;
    onUpdateLines((prev) =>
      prev.map((l, idx) => (idx === safeLineIdx ? { ...l, words: undefined } : l))
    );
    setWordCursor(0);
    if (activeLine.timeSec >= 0) {
      onSeekTo(Math.max(0, activeLine.timeSec - syncOffsetSec - 1.5));
    }
    onHint?.(`ล้างเวลารายคำของท่อน #${safeLineIdx + 1} แล้ว`);
  }, [activeLine, onHint, onSeekTo, onUpdateLines, safeLineIdx, syncOffsetSec]);

  // Keyboard shortcuts for desktop users (Space / J / F = Tap, E = End word, Z / Backspace = Undo, R = Reset line)
  const tapRef = useRef(handleSingleTapStamp);
  tapRef.current = handleSingleTapStamp;
  const endRef = useRef(handleEndLastWord);
  endRef.current = handleEndLastWord;
  const undoRef = useRef(handleUndoWord);
  undoRef.current = handleUndoWord;
  const resetRef = useRef(handleResetCurrentLine);
  resetRef.current = handleResetCurrentLine;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      if (e.code === 'Space' || e.code === 'KeyJ' || e.code === 'KeyF') {
        if (e.repeat) return;
        e.preventDefault();
        tapRef.current();
      } else if (e.code === 'KeyE') {
        if (e.repeat) return;
        e.preventDefault();
        endRef.current();
      } else if (e.code === 'Backspace' || e.code === 'KeyZ') {
        if (e.repeat) return;
        e.preventDefault();
        undoRef.current();
      } else if (e.code === 'KeyR' && !e.metaKey && !e.ctrlKey) {
        if (e.repeat) return;
        e.preventDefault();
        resetRef.current();
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        jumpCursorTo(Math.max(0, safeLineIdx - 1), 0);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        jumpCursorTo(Math.min(lines.length - 1, safeLineIdx + 1), 0);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [jumpCursorTo, lines.length, safeLineIdx]);

  if (lines.length === 0 || !activeLine) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-500 space-y-2">
        <p className="text-sm font-bold text-slate-700">ยังไม่มีบรรทัดเนื้อเพลงสำหรับซิงค์รายคำ</p>
        <p className="text-xs">สลับไปแท็บ “ซิงค์ทีละท่อน” เพื่อวางหรือเพิ่มเนื้อเพลงก่อนนะครับ</p>
      </div>
    );
  }

  const targetWordObj = activeWords[Math.min(wordCursor, Math.max(0, activeWords.length - 1))];
  const targetWordLabel = targetWordObj ? targetWordObj.text.trim() || targetWordObj.text : '';

  const accentBtnBg = isChinese
    ? 'bg-rose-600 hover:bg-rose-700 active:bg-rose-800'
    : isOtherLang
    ? 'bg-teal-600 hover:bg-teal-700 active:bg-teal-800'
    : 'bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800';
  const focusTokenBg = isChinese
    ? 'bg-rose-600 text-white'
    : isOtherLang
    ? 'bg-teal-600 text-white'
    : 'bg-indigo-600 text-white';
  const activeRowBg = isChinese
    ? 'bg-rose-50/90 border-rose-200'
    : isOtherLang
    ? 'bg-teal-50/90 border-teal-200'
    : 'bg-indigo-50/90 border-indigo-200';
  const activeBarColor = isChinese ? 'bg-rose-500' : isOtherLang ? 'bg-teal-600' : 'bg-indigo-600';
  const stampedColor = isChinese ? 'text-rose-700' : isOtherLang ? 'text-teal-700' : 'text-indigo-700';

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white overflow-hidden">
      {/* Compact 1-Row Control Strip: Time, Play/Pause, -3s, Speed 0.5x/0.75x/1x, Reset Line, Progress */}
      <div className="px-2.5 sm:px-3.5 py-1.5 border-b border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1 flex-wrap">
          <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 text-white font-mono text-[11px] font-extrabold tabular-nums">
            <Clock size={11} className="text-emerald-400" />
            <span>{formatKaraokeTimestamp(liveEffectiveSec, true)}</span>
          </div>

          <button
            type="button"
            onClick={onTogglePlay}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-800 text-[11px] font-bold transition-colors"
            title={isPlaying ? 'หยุดเพลงชั่วคราว' : 'เล่นเพลง'}
          >
            {isPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
            <span className="hidden sm:inline">{isPlaying ? 'หยุด' : 'เล่น'}</span>
          </button>

          <button
            type="button"
            onClick={() => onSeekTo(Math.max(0, getPreciseTimeSec() - 3))}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-bold transition-colors"
            title="ย้อนคลิปกลับ 3 วินาที"
          >
            <RotateCcw size={11} />
            <span>-3วิ</span>
          </button>

          {/* Speed Presets: 0.5x / 0.75x / 1x */}
          <div className="inline-flex items-center bg-white border border-slate-200 rounded-lg p-0.5">
            {SPEED_PRESETS.map((rate) => {
              const active = Math.abs(playbackRate - rate) < 0.01;
              return (
                <button
                  key={rate}
                  type="button"
                  onClick={() => onChangePlaybackRate(rate)}
                  className={`px-1.5 py-0.5 rounded-md text-[11px] font-extrabold tabular-nums transition-all ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {rate === 1 ? '1x' : `${rate}x`}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => setAutoRewindOnUndo((v) => !v)}
            className={`px-2 py-0.5 rounded-md font-bold border transition-colors ${
              autoRewindOnUndo
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-white border-slate-200 text-slate-500'
            }`}
            title="เมื่อกดย้อน 1 คำ ให้ถอยวิดีโอกลับ 2 วินาทีอัตโนมัติ"
          >
            {autoRewindOnUndo ? '✓ ย้อนคำถอย -2วิ' : 'ย้อนคำไม่ถอยคลิป'}
          </button>

          <button
            type="button"
            onClick={handleResetCurrentLine}
            className="px-2 py-0.5 rounded-md bg-white border border-slate-200 hover:border-rose-200 hover:text-rose-700 text-slate-600 font-bold transition-colors"
            title="ล้างเวลารายคำเฉพาะท่อนปัจจุบัน (R)"
          >
            ล้างท่อน #{safeLineIdx + 1}
          </button>

          <span className="font-bold text-slate-600 tabular-nums hidden sm:inline">
            {syncedLinesCount}/{lines.length} ท่อน
          </span>
        </div>
      </div>

      {/* Continuous Multi-Line Auto-Scrolling Lyrics View (just like normal Karaoke Lyrics!) */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-5 py-3 space-y-1.5 scroll-smooth"
      >
        {lines.map((line, lineIdx) => {
          const isCurrentLine = lineIdx === safeLineIdx;
          const isPastLine = lineIdx < safeLineIdx;
          const words = allLineWords[lineIdx] || [];
          const lineHasSync = hasLineWordSync(line);
          const allWordsStamped = words.length > 0 && words.every((w) => w.startSec >= 0);

          return (
            <div
              key={`${line.index}_${lineIdx}`}
              ref={(el) => {
                lineRowRefs.current[lineIdx] = el;
              }}
              onClick={() => {
                if (!isCurrentLine) {
                  const firstUnstamped = words.findIndex((w) => w.startSec < 0);
                  jumpCursorTo(lineIdx, firstUnstamped >= 0 ? firstUnstamped : 0);
                }
              }}
              className={`relative rounded-xl border px-3 sm:px-4 py-2 transition-all cursor-pointer select-none ${
                isCurrentLine
                  ? `${activeRowBg} shadow-xs`
                  : 'bg-white border-transparent hover:border-slate-200 hover:bg-slate-50/70'
              }`}
            >
              {/* Subtle left focus bar on active line */}
              {isCurrentLine && (
                <div className={`absolute left-0 top-2 bottom-2 w-1 rounded-r-full ${activeBarColor}`} />
              )}

              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0 space-y-0.5">
                  {/* Reading / Pinyin row on active tapping line with synced sky-blue syllable highlight */}
                  {isCurrentLine && (line.reading || line.pinyin) && (() => {
                    const readingStr = line.reading || line.pinyin || '';
                    const rTokens = tokenizeReadingForAlignment(readingStr, language, words.length);
                    const totalW = Math.max(1, words.length);
                    const totalR = Math.max(1, rTokens.length);
                    const mappedFocusStart = Math.floor((wordCursor * totalR) / totalW);
                    const mappedFocusEnd = Math.max(
                      mappedFocusStart + 1,
                      Math.ceil(((wordCursor + 1) * totalR) / totalW)
                    );
                    return (
                      <div className="text-[11px] sm:text-xs font-semibold leading-snug">
                        {rTokens.map((rt, rIdx) => {
                          const isFocusedReading = rIdx >= mappedFocusStart && rIdx < mappedFocusEnd;
                          const isPassedReading = rIdx < mappedFocusStart;
                          return (
                            <span
                              key={rIdx}
                              className={
                                isFocusedReading
                                  ? 'text-sky-600 font-extrabold underline decoration-sky-400 underline-offset-2'
                                  : isPassedReading
                                  ? 'text-sky-600/80'
                                  : 'text-slate-400'
                              }
                            >
                              {rt}
                            </span>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* Natural inline lyric text where each word/character is highlighted in real time */}
                  <div
                    className={`leading-relaxed break-words ${
                      isCurrentLine
                        ? isChinese
                          ? 'text-lg sm:text-xl font-extrabold text-slate-900'
                          : 'text-base sm:text-lg font-extrabold text-slate-900'
                        : isPastLine
                        ? 'text-sm sm:text-[15px] font-semibold text-slate-400'
                        : 'text-sm sm:text-[15px] font-semibold text-slate-700'
                    }`}
                  >
                    {words.length > 0 ? (
                      words.map((w, wIdx) => {
                        const isWaitingFocus = isCurrentLine && wIdx === wordCursor;
                        const isStamped = w.startSec >= 0;

                        return (
                          <span
                            key={wIdx}
                            onClick={(e) => {
                              e.stopPropagation();
                              jumpCursorTo(lineIdx, wIdx);
                            }}
                            title={
                              isStamped
                                ? `ซิงค์แล้วที่ ${formatKaraokeTimestamp(w.startSec, true)} (แตะเพื่อเริ่มเคาะใหม่จากคำนี้)`
                                : 'แตะเพื่อย้ายจุดรอเคาะมาที่คำนี้'
                            }
                            className={`inline transition-colors duration-100 ${
                              isWaitingFocus
                                ? `${focusTokenBg} rounded-md px-1 py-0.5 shadow-2xs ring-2 ring-offset-1 ring-indigo-300/80`
                                : isCurrentLine && isStamped
                                ? `${stampedColor}`
                                : isCurrentLine
                                ? 'text-slate-700 hover:bg-white/70 rounded'
                                : isStamped
                                ? 'text-emerald-700/85'
                                : ''
                            }`}
                          >
                            {w.text}
                          </span>
                        );
                      })
                    ) : (
                      <span>{line.text}</span>
                    )}
                  </div>
                </div>

                {/* Compact Right Line Number & Sync Check */}
                <div className="flex items-center gap-1 shrink-0 pt-0.5 font-mono text-[10px] tabular-nums">
                  {allWordsStamped ? (
                    <span className="inline-flex items-center gap-0.5 text-emerald-700 font-bold">
                      <Check size={11} />
                      <span>#{lineIdx + 1}</span>
                    </span>
                  ) : (
                    <span className={isCurrentLine ? 'font-extrabold text-slate-700' : 'text-slate-400'}>
                      #{lineIdx + 1}
                    </span>
                  )}
                  {lineHasSync && line.timeSec >= 0 && (
                    <span className="text-slate-400 hidden sm:inline">
                      {formatKaraokeTimestamp(line.timeSec)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Bottom spacer so final lines scroll comfortably to center */}
        <div className="h-24" />
      </div>

      {/* Pinned Single-Button Thumb-Zone Tap Dock (Zero-lag onPointerDown) */}
      <div className="px-2.5 sm:px-3.5 py-2 border-t border-slate-200 bg-white flex items-stretch gap-2 shrink-0">
        {/* Compact Undo 1 Word button on left */}
        <button
          type="button"
          onClick={handleUndoWord}
          className="min-w-[54px] sm:min-w-[74px] min-h-[56px] px-2 rounded-2xl bg-amber-50 hover:bg-amber-100 active:scale-[0.97] border border-amber-200 text-amber-900 flex flex-col items-center justify-center gap-0.5 transition-all touch-manipulation shrink-0"
          title="ย้อนกลับ 1 คำ (Backspace / Z)"
        >
          <CornerUpLeft size={16} />
          <span className="text-[10px] font-extrabold leading-none">ย้อนคำ</span>
        </button>

        {/* THE ONE BIG PRIMARY TAP BUTTON — stamps focused word & immediately focuses next word / next line */}
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleSingleTapStamp();
          }}
          className={`flex-1 min-w-0 min-h-[56px] sm:min-h-[62px] rounded-2xl ${accentBtnBg} text-white px-3.5 sm:px-5 py-2 shadow-sm active:scale-[0.985] transition-transform flex items-center justify-between gap-2 select-none touch-manipulation cursor-pointer`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Zap size={17} />
            </div>
            <div className="text-left min-w-0">
              <div className="text-[10px] sm:text-[11px] font-semibold text-white/80 leading-tight truncate">
                {!isPlaying
                  ? 'กดเล่นเพลงแล้วเคาะปุ่มนี้ทีละคำ (Space)'
                  : 'เคาะซิงค์คำนี้ (กดรัวต่อเนื่องได้ทั้งเพลง)'}
              </div>
              <div className="text-base sm:text-lg font-extrabold leading-tight truncate">
                {targetWordLabel ? `“${targetWordLabel}”` : 'เคาะคำถัดไป'}
              </div>
            </div>
          </div>

          <div
            key={tapPulse}
            className="text-right shrink-0 font-mono text-[11px] font-extrabold text-white/95 tabular-nums leading-tight"
          >
            <div>ท่อน #{safeLineIdx + 1}</div>
            <div className="text-[10px] text-white/80">
              คำ {Math.min(wordCursor + 1, activeWords.length)}/{activeWords.length}
            </div>
          </div>
        </button>

        {/* Compact End-Word / Instrumental Break button on right */}
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleEndLastWord();
          }}
          className="min-w-[54px] sm:min-w-[74px] min-h-[56px] px-2 rounded-2xl bg-slate-100 hover:bg-slate-200 active:scale-[0.97] border border-slate-200 text-slate-700 flex flex-col items-center justify-center gap-0.5 transition-all touch-manipulation shrink-0"
          title="จบคำล่าสุดก่อนช่วงเว้นดนตรี (E)"
        >
          <Square size={13} fill="currentColor" />
          <span className="text-[10px] font-extrabold leading-none">จบคำ</span>
        </button>
      </div>
    </div>
  );
};

export default KaraokeWordSyncPanel;
