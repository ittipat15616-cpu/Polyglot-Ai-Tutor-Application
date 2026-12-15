import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  Clock,
  FileText,
  FileUp,
  Loader2,
  Merge,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { CinemaLine, CINEMA_CHUNK_DURATION_SEC } from '../../types/cinema';
import { KaraokeLine } from '../../types/karaoke';
import {
  countWordSyncedLines,
  detectNeedsSmartSplit,
  formatKaraokeTimestamp,
  hasLineWordSync,
  parseKaraokeTimestampInput,
  parsePastedLyricsToLines,
  recalculateLineEndTimes,
  smartSplitLongLyrics,
} from '../../utils/karaokeUtils';
import { parseSrtOrVtt, summarizeSubtitlePackCost } from '../../utils/cinemaUtils';
import KaraokeWordSyncPanel from '../karaoke/KaraokeWordSyncPanel';

interface CinemaTimingEditorProps {
  language: string;
  durationSec: number;
  chunkIndex: number;
  initialLines: CinemaLine[];
  currentTimeSec: number;
  isPlaying: boolean;
  playbackRate: number;
  isTranslating?: boolean;
  initialFocusIndex?: number;
  initialEditorTab?: 'line' | 'word';
  translatingLineIndices?: Set<number>;
  getPreciseTimeSec: () => number;
  onSeekTo: (sec: number, autoPlay?: boolean) => void;
  onTogglePlay: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onSaveLines: (lines: CinemaLine[]) => void;
  onSaveAndTranslateAi: (lines: CinemaLine[]) => void;
  onTranslateSingleDraftLine?: (lineIdx: number, allDraftLines: CinemaLine[]) => void;
  onClose: () => void;
}

function cinemaLinesToKaraokeLines(lines: CinemaLine[]): KaraokeLine[] {
  return lines.map((l, idx) => ({
    index: idx,
    timeSec: Number.isFinite(l.startSec) ? l.startSec : -1,
    endSec: Number.isFinite(l.endSec) ? l.endSec : -1,
    text: l.text,
    reading: l.reading || l.pinyin || undefined,
    pinyin: l.pinyin || undefined,
    thaiTranslation: l.thaiTranslation || '',
    words: l.words,
  }));
}

function karaokeLinesToCinemaLines(
  kLines: KaraokeLine[],
  prevCinemaLines: CinemaLine[],
  chunkIndex: number,
  durationSec: number
): CinemaLine[] {
  const fallbackEnd = Math.max(durationSec || 300, 60);
  const finalized = recalculateLineEndTimes(kLines, fallbackEnd, false);
  const prevByTextAndTime = new Map<string, CinemaLine>();
  const prevByText = new Map<string, CinemaLine>();
  for (const pl of prevCinemaLines) {
    const tk = pl.text.trim().toLowerCase();
    prevByTextAndTime.set(`${Math.round((pl.startSec || 0) * 2)}_${tk}`, pl);
    if (tk && !prevByText.has(tk)) prevByText.set(tk, pl);
  }
  return finalized
    .map((kl, idx) => {
      const safeStart =
        Number.isFinite(kl.timeSec) && kl.timeSec >= 0
          ? Math.round(kl.timeSec * 100) / 100
          : Math.round((idx * 3) * 100) / 100;
      const safeEnd =
        Number.isFinite(kl.endSec) && kl.endSec > safeStart
          ? Math.round(kl.endSec * 100) / 100
          : Math.round((safeStart + 3) * 100) / 100;
      const tk = kl.text.trim().toLowerCase();
      const prev =
        prevByTextAndTime.get(`${Math.round(safeStart * 2)}_${tk}`) ||
        prevByText.get(tk);

      return {
        id: prev?.id || `c${chunkIndex}_m_${idx}_${Math.round(safeStart * 10)}_${Date.now().toString(36).slice(-3)}`,
        index: idx,
        startSec: safeStart,
        endSec: safeEnd,
        speaker: prev?.speaker,
        text: kl.text.trim(),
        reading: kl.reading !== undefined ? kl.reading : prev?.reading,
        pinyin: kl.pinyin !== undefined ? kl.pinyin : prev?.pinyin,
        thaiTranslation: kl.thaiTranslation !== undefined ? kl.thaiTranslation : prev?.thaiTranslation ?? '',
        slangNote: prev?.slangNote,
        words: kl.words,
      };
    })
    .filter((l) => l.text.length > 0);
}

export const CinemaTimingEditor: React.FC<CinemaTimingEditorProps> = ({
  language,
  durationSec,
  chunkIndex,
  initialLines,
  currentTimeSec,
  isPlaying,
  playbackRate,
  isTranslating = false,
  initialFocusIndex,
  initialEditorTab = 'line',
  translatingLineIndices,
  getPreciseTimeSec,
  onSeekTo,
  onTogglePlay,
  onChangePlaybackRate,
  onSaveLines,
  onSaveAndTranslateAi,
  onTranslateSingleDraftLine,
  onClose,
}) => {
  const [editorTab, setEditorTab] = useState<'line' | 'word'>(initialEditorTab);
  const [draftLines, setDraftLines] = useState<KaraokeLine[]>(() =>
    cinemaLinesToKaraokeLines(initialLines)
  );
  const [selectedIndex, setSelectedIndex] = useState<number>(() => {
    if (typeof initialFocusIndex === 'number' && initialFocusIndex >= 0) {
      return Math.min(Math.max(0, initialLines.length - 1), initialFocusIndex);
    }
    return 0;
  });
  const [timeInputs, setTimeInputs] = useState<Record<number, string>>({});
  const [justSyncedIndex, setJustSyncedIndex] = useState<number | null>(null);
  const [showPasteBox, setShowPasteBox] = useState<boolean>(initialLines.length === 0);
  const [pasteText, setPasteText] = useState<string>('');
  const [editorHint, setEditorHint] = useState<string | null>(null);

  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const srtFileRef = useRef<HTMLInputElement | null>(null);
  const justSyncedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof initialFocusIndex === 'number' && initialFocusIndex >= 0 && editorTab === 'line') {
      const clamped = Math.min(Math.max(0, draftLines.length - 1), initialFocusIndex);
      setSelectedIndex(clamped);
      setTimeout(() => {
        rowRefs.current[clamped]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }, [initialFocusIndex, editorTab]);

  const safeDuration = Math.max(durationSec || 300, (chunkIndex + 1) * CINEMA_CHUNK_DURATION_SEC);

  const wordSyncedLineCount = useMemo(() => countWordSyncedLines(draftLines), [draftLines]);
  const hasAnySyncedTime = useMemo(
    () => draftLines.some((l) => Number.isFinite(l.timeSec) && l.timeSec >= 0),
    [draftLines]
  );

  const needsSmartSplit = useMemo(() => detectNeedsSmartSplit(pasteText), [pasteText]);
  const pastePreviewCount = useMemo(() => {
    const trimmed = pasteText.trim();
    if (!trimmed) return 0;
    if (trimmed.includes('-->')) {
      return parseSrtOrVtt(trimmed).length;
    }
    return parsePastedLyricsToLines(trimmed, {
      fallbackDuration: safeDuration,
      stripSectionHeaders: true,
      autoSplitLongLines: false,
    }).lines.length;
  }, [pasteText, safeDuration]);

  const flashSyncedRow = (idx: number) => {
    setJustSyncedIndex(idx);
    if (justSyncedTimerRef.current) clearTimeout(justSyncedTimerRef.current);
    justSyncedTimerRef.current = setTimeout(() => {
      setJustSyncedIndex(null);
    }, 900);
  };

  const stampTimeOnLine = (targetIdx: number, advanceCursor = false) => {
    const liveSec = Math.max(0, Math.round(getPreciseTimeSec() * 100) / 100);
    setDraftLines((prev) => {
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = prev.map((line, i) =>
        i === targetIdx ? { ...line, timeSec: liveSec } : line
      );
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    setTimeInputs((prev) => {
      const next = { ...prev };
      delete next[targetIdx];
      return next;
    });
    flashSyncedRow(targetIdx);

    if (advanceCursor) {
      const nextIdx = Math.min(draftLines.length - 1, targetIdx + 1);
      setSelectedIndex(nextIdx);
      setTimeout(() => {
        rowRefs.current[nextIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 40);
    } else {
      setSelectedIndex(targetIdx);
    }
  };

  // Spacebar continuous Tap-to-Sync shortcut in Line Sync mode
  const stampRef = useRef(stampTimeOnLine);
  stampRef.current = stampTimeOnLine;
  const selectedRef = useRef(selectedIndex);
  selectedRef.current = selectedIndex;
  const draftLenRef = useRef(draftLines.length);
  draftLenRef.current = draftLines.length;
  const editorTabRef = useRef(editorTab);
  editorTabRef.current = editorTab;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editorTabRef.current !== 'line') return;
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      if (draftLenRef.current === 0) return;
      e.preventDefault();
      stampRef.current(selectedRef.current, true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleNudgeLineTime = (idx: number, delta: number) => {
    setDraftLines((prev) => {
      const line = prev[idx];
      if (!line) return prev;
      const base = line.timeSec >= 0 ? line.timeSec : Math.max(0, currentTimeSec);
      const updated = Math.max(0, Math.round((base + delta) * 100) / 100);
      const next = prev.map((l, i) => (i === idx ? { ...l, timeSec: updated } : l));
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    setTimeInputs((prev) => {
      const next = { ...prev };
      delete next[idx];
      return next;
    });
  };

  const handleCommitTimeInput = (idx: number, raw: string) => {
    const parsed = parseKaraokeTimestampInput(raw);
    setTimeInputs((prev) => {
      const next = { ...prev };
      delete next[idx];
      return next;
    });
    if (parsed === null) return;
    setDraftLines((prev) => {
      const next = prev.map((l, i) => (i === idx ? { ...l, timeSec: parsed } : l));
      return recalculateLineEndTimes(next, safeDuration, false);
    });
  };

  const handleUpdateLineField = (
    idx: number,
    field: 'text' | 'reading' | 'thaiTranslation',
    value: string
  ) => {
    setDraftLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        if (field === 'text') {
          const keepWords =
            Array.isArray(l.words) && l.words.map((w) => w.text).join('') === value
              ? l.words
              : undefined;
          return { ...l, text: value, words: keepWords };
        }
        if (field === 'reading') {
          return {
            ...l,
            reading: value,
            pinyin: language === 'zh' ? value : l.pinyin,
          };
        }
        return { ...l, thaiTranslation: value };
      })
    );
  };

  const handleSplitLine = (idx: number) => {
    setDraftLines((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const raw = target.text.trim();
      if (raw.length < 4) return prev;

      const mid = Math.floor(raw.length / 2);
      let splitPos = -1;
      for (let offset = 0; offset <= Math.floor(raw.length / 3); offset++) {
        if (raw[mid + offset] === ' ' || raw[mid + offset] === ',' || raw[mid + offset] === '，') {
          splitPos = mid + offset + (raw[mid + offset] === ' ' ? 0 : 1);
          break;
        }
        if (
          mid - offset > 0 &&
          (raw[mid - offset] === ' ' || raw[mid - offset] === ',' || raw[mid - offset] === '，')
        ) {
          splitPos = mid - offset + (raw[mid - offset] === ' ' ? 0 : 1);
          break;
        }
      }
      if (splitPos <= 0 || splitPos >= raw.length) splitPos = mid;

      const partA = raw.slice(0, splitPos).trim();
      const partB = raw.slice(splitPos).trim();
      if (!partA || !partB) return prev;

      const midTime =
        target.timeSec >= 0 && target.endSec > target.timeSec
          ? Math.round(((target.timeSec + target.endSec) / 2) * 100) / 100
          : target.timeSec >= 0
          ? Math.round((target.timeSec + 2) * 100) / 100
          : -1;

      const next = [...prev];
      next.splice(
        idx,
        1,
        { ...target, text: partA, words: undefined },
        {
          index: idx + 1,
          timeSec: midTime,
          endSec: target.endSec,
          text: partB,
          reading: '',
          thaiTranslation: '',
        }
      );
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    setEditorHint('แยกท่อนเรียบร้อยแล้วครับ');
  };

  const handleMergeWithNext = (idx: number) => {
    setDraftLines((prev) => {
      if (idx < 0 || idx >= prev.length - 1) return prev;
      const cur = prev[idx];
      const nxt = prev[idx + 1];
      const mergedText = `${cur.text.trim()} ${nxt.text.trim()}`.trim();
      const mergedThai = [cur.thaiTranslation, nxt.thaiTranslation].filter(Boolean).join(' ').trim();
      const mergedReading = [cur.reading || cur.pinyin, nxt.reading || nxt.pinyin]
        .filter(Boolean)
        .join(' ')
        .trim();

      const next = [...prev];
      next.splice(idx, 2, {
        ...cur,
        text: mergedText,
        thaiTranslation: mergedThai,
        reading: mergedReading || undefined,
        pinyin: language === 'zh' ? mergedReading || undefined : cur.pinyin,
        endSec: nxt.endSec > cur.timeSec ? nxt.endSec : cur.endSec,
        words: undefined,
      });
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    setEditorHint('รวมท่อนกับบรรทัดถัดไปเรียบร้อยแล้วครับ');
  };

  const handleDeleteLine = (idx: number) => {
    setDraftLines((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    setSelectedIndex((prev) => Math.max(0, Math.min(prev, draftLines.length - 2)));
  };

  const handleAddLine = (afterIdx?: number) => {
    setDraftLines((prev) => {
      const insertAt = typeof afterIdx === 'number' ? afterIdx + 1 : prev.length;
      const newLine: KaraokeLine = {
        index: insertAt,
        timeSec: -1,
        endSec: -1,
        text: '',
        thaiTranslation: '',
      };
      const next = [...prev];
      next.splice(insertAt, 0, newLine);
      return recalculateLineEndTimes(next, safeDuration, false);
    });
    const newIdx = typeof afterIdx === 'number' ? afterIdx + 1 : draftLines.length;
    setSelectedIndex(newIdx);
    setTimeout(() => {
      rowRefs.current[newIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  };

  const handleSortByTime = () => {
    setDraftLines((prev) => recalculateLineEndTimes(prev, safeDuration, true));
    setTimeInputs({});
    setEditorHint('จัดเรียงบทพูดตามเวลาเรียบร้อยแล้วครับ');
  };

  const handleSrtFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      setPasteText(raw);
      setEditorHint(`โหลดไฟล์ "${file.name}" เรียบร้อย — กดปุ่มนำเข้าด้านล่างเพื่อเริ่มซิงค์ได้เลยครับ`);
    } catch {
      setEditorHint('ไม่สามารถอ่านไฟล์นี้ได้ครับ');
    } finally {
      if (srtFileRef.current) srtFileRef.current.value = '';
    }
  };

  const handleApplyPastedScript = () => {
    const trimmed = pasteText.trim();
    if (!trimmed) return;

    let incoming: KaraokeLine[] = [];
    if (trimmed.includes('-->')) {
      const srtLines = parseSrtOrVtt(trimmed);
      incoming = srtLines.map((s, idx) => ({
        index: idx,
        timeSec: s.startSec,
        endSec: s.endSec,
        text: s.text,
        thaiTranslation: '',
      }));
    } else {
      const parsed = parsePastedLyricsToLines(trimmed, {
        fallbackDuration: safeDuration,
        stripSectionHeaders: true,
        autoSplitLongLines: false,
      });
      incoming = parsed.lines;
    }

    if (incoming.length === 0) return;

    // Preserve matching translations/readings/word timings
    const existingMap = new Map<string, KaraokeLine>();
    for (const oldLine of draftLines) {
      const key = oldLine.text.toLowerCase().replace(/\s+/g, '');
      if (key) existingMap.set(key, oldLine);
    }

    const merged = incoming.map((line, idx) => {
      const matched = existingMap.get(line.text.toLowerCase().replace(/\s+/g, ''));
      const preserveWords =
        matched?.words && matched.words.map((w) => w.text).join('') === line.text
          ? matched.words
          : undefined;
      return {
        ...line,
        index: idx,
        reading: matched?.reading,
        pinyin: matched?.pinyin,
        thaiTranslation: matched?.thaiTranslation || '',
        ...(preserveWords ? { words: preserveWords } : {}),
      };
    });

    setDraftLines(merged);
    setSelectedIndex(0);
    setTimeInputs({});
    setShowPasteBox(false);
    setEditorHint(`นำเข้าบทพูด ${merged.length} ท่อนแล้ว — กดเล่นคลิปแล้วกด Spacebar หรือ "ซิงก์ตอนนี้" ได้เลยครับ`);
  };

  const buildOutputLines = (): CinemaLine[] =>
    karaokeLinesToCinemaLines(draftLines, initialLines, chunkIndex, safeDuration);

  const validLines = useMemo(
    () => draftLines.filter((l) => l.text.trim().length > 0),
    [draftLines]
  );
  const validLineCount = validLines.length;
  const untranslatedPackInfo = useMemo(() => {
    const missing = validLines.filter((l) => !(l.thaiTranslation || '').trim());
    return summarizeSubtitlePackCost(missing.length > 0 ? missing : validLines);
  }, [validLines]);

  return (
    <div className="flex-1 flex flex-col min-h-[420px] bg-slate-50/40 overflow-hidden">
      {/* Top Mode Switcher: Line Sync vs Word-by-Word Karaoke Sweep */}
      <div className="px-3.5 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex items-center bg-slate-100 border border-slate-200 rounded-xl p-0.5">
          <button
            type="button"
            onClick={() => setEditorTab('line')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
              editorTab === 'line'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ซิงค์ทีละท่อน / ใส่ซับเอง
          </button>
          <button
            type="button"
            onClick={() => setEditorTab('word')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
              editorTab === 'word'
                ? 'bg-sky-600 text-white shadow-2xs'
                : 'text-slate-600 hover:text-sky-700'
            }`}
          >
            ซิงค์ทีละคำ (Karaoke Sweep){wordSyncedLineCount > 0 ? ` · ${wordSyncedLineCount}` : ''}
          </button>
        </div>

        {editorHint && (
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 max-w-full">
            <span className="truncate">{editorHint}</span>
            <button
              type="button"
              onClick={() => setEditorHint(null)}
              className="text-emerald-600 hover:text-emerald-800 shrink-0 cursor-pointer"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {editorTab === 'word' ? (
        <KaraokeWordSyncPanel
          lines={draftLines}
          language={language}
          durationSec={safeDuration}
          selectedLineIndex={selectedIndex}
          currentTimeSec={currentTimeSec}
          syncOffsetSec={0}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          getPreciseTimeSec={getPreciseTimeSec}
          onSelectLine={setSelectedIndex}
          onUpdateLines={setDraftLines}
          onSeekTo={(sec) => onSeekTo(sec, true)}
          onTogglePlay={onTogglePlay}
          onChangePlaybackRate={onChangePlaybackRate}
          onHint={setEditorHint}
        />
      ) : (
        <>
          {/* Sticky Top Live Tap-to-Sync Controls */}
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-white space-y-2 shrink-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 text-white font-mono text-xs font-extrabold tabular-nums">
                  <Clock size={13} className="text-emerald-400" />
                  <span>{formatKaraokeTimestamp(currentTimeSec, true)}</span>
                </div>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                >
                  {isPlaying ? <Pause size={13} /> : <Play size={13} fill="currentColor" />}
                  <span>{isPlaying ? 'หยุด' : 'เล่น'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onSeekTo(Math.max(0, currentTimeSec - 3), isPlaying)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                  title="ย้อนคลิปกลับ 3 วินาที"
                >
                  <RotateCcw size={12} />
                  <span>-3 วิ</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowPasteBox((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition-colors cursor-pointer ${
                    showPasteBox
                      ? 'bg-sky-50 border-sky-200 text-sky-700'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <FileText size={12} />
                  <span>วางซับ / นำเข้า .SRT</span>
                </button>
                <button
                  type="button"
                  onClick={handleSortByTime}
                  disabled={!hasAnySyncedTime}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-bold disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <ArrowDownUp size={12} />
                  <span className="hidden sm:inline">เรียงตามเวลา</span>
                </button>
              </div>
            </div>

            {draftLines.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-sky-50/75 border border-sky-100 rounded-xl px-3 py-2">
                <div className="text-[11px] text-sky-950 leading-snug">
                  กด <strong>Spacebar</strong> หรือปุ่ม <strong>ซิงก์ตอนนี้</strong> ขณะคลิปเล่นเพื่อจับเวลาท่อนที่ #{selectedIndex + 1}
                </div>
                <button
                  type="button"
                  onClick={() => stampTimeOnLine(selectedIndex, true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 active:scale-[0.98] text-white text-xs font-extrabold shadow-xs transition-all shrink-0 cursor-pointer"
                >
                  <Clock size={13} />
                  <span>ซิงก์ท่อน #{selectedIndex + 1} แล้วไปต่อ (Space)</span>
                </button>
              </div>
            )}
          </div>

          {/* Paste / Import .SRT Box */}
          {showPasteBox && (
            <div className="p-3.5 border-b border-slate-200 bg-slate-50 space-y-2.5 shrink-0">
              <input
                ref={srtFileRef}
                type="file"
                accept=".srt,.vtt,.txt,.lrc"
                onChange={handleSrtFileImport}
                className="hidden"
              />
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-xs font-extrabold text-slate-800">
                  วางบทพูด / ซับไตเติล (1 บรรทัด = 1 ท่อน รองรับ .SRT / .VTT / LRC)
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => srtFileRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:border-sky-400 text-slate-700 text-[11px] font-bold cursor-pointer"
                  >
                    <FileUp size={12} />
                    <span>นำเข้าไฟล์ .SRT/.VTT</span>
                  </button>
                  <span className="text-[11px] font-bold text-sky-700">
                    แบ่งได้ {pastePreviewCount} ท่อน
                  </span>
                </div>
              </div>

              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={4}
                placeholder="วางบทพูดภาษาอังกฤษหรือจีนที่นี่ (เช่น ทีละบรรทัด หรือก๊อปข้อความจากไฟล์ .srt มาวางได้เลย)..."
                className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500 resize-y"
              />

              <div className="flex flex-wrap items-center justify-end gap-2">
                {(needsSmartSplit || pasteText.trim().length > 60) && !pasteText.includes('-->') && (
                  <button
                    type="button"
                    onClick={() => {
                      setPasteText(smartSplitLongLyrics(pasteText, { stripSectionHeaders: true }));
                      setEditorHint('จัดแบ่งท่อนอัตโนมัติเรียบร้อย (ฟรี)');
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    <Wand2 size={13} />
                    <span>จัดแบ่งท่อนอัตโนมัติ (ฟรี)</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={pastePreviewCount === 0}
                  onClick={handleApplyPastedScript}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                >
                  <Check size={13} />
                  <span>นำเข้า {pastePreviewCount} ท่อนเพื่อซิงค์เวลา</span>
                </button>
              </div>
            </div>
          )}

          {/* Scrollable Editable Subtitle Lines List */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {draftLines.length === 0 ? (
              <div className="text-center py-8 text-slate-500 text-xs space-y-2">
                <p className="font-bold text-slate-700">ยังไม่มีบทพูดในคลิปนี้</p>
                <p>วางซับ/บทพูดในช่องด้านบน หรือกด “+ เพิ่มท่อนใหม่” ด้านล่างเพื่อเริ่มพิมพ์และซิงค์เวลาไปพร้อมกับคลิปได้เลยครับ</p>
              </div>
            ) : (
              draftLines.map((line, idx) => {
                const isSelected = idx === selectedIndex;
                const isJustSynced = idx === justSyncedIndex;
                const timeDisplay =
                  timeInputs[idx] !== undefined
                    ? timeInputs[idx]
                    : line.timeSec >= 0
                    ? formatKaraokeTimestamp(line.timeSec, true)
                    : '--:--';

                return (
                  <div
                    key={idx}
                    ref={(el) => {
                      rowRefs.current[idx] = el;
                    }}
                    onClick={() => setSelectedIndex(idx)}
                    className={`rounded-2xl border p-2.5 transition-all space-y-1.5 ${
                      isJustSynced
                        ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                        : isSelected
                        ? 'bg-white border-sky-400 shadow-xs ring-2 ring-sky-100'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center justify-center min-w-[26px] h-6 px-1.5 rounded-lg text-[11px] font-extrabold ${
                          isSelected ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        #{idx + 1}
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          stampTimeOnLine(idx, false);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-all active:scale-95 cursor-pointer ${
                          isJustSynced
                            ? 'bg-emerald-600 text-white'
                            : 'bg-sky-50 hover:bg-sky-600 text-sky-700 hover:text-white border border-sky-200'
                        }`}
                      >
                        {isJustSynced ? <Check size={12} /> : <Clock size={12} />}
                        <span>{isJustSynced ? 'ซิงก์แล้ว!' : 'ซิงก์ตอนนี้'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIndex(idx);
                          setEditorTab('word');
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                          hasLineWordSync(line)
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-sky-300 hover:text-sky-700'
                        }`}
                      >
                        {hasLineWordSync(line) && <Check size={11} />}
                        <span>{hasLineWordSync(line) ? 'รายคำแล้ว' : 'ซิงค์รายคำ'}</span>
                      </button>

                      <div
                        className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg px-1.5 py-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handleNudgeLineTime(idx, -0.1)}
                          className="px-1 text-[11px] font-bold text-slate-500 hover:text-sky-700 cursor-pointer"
                        >
                          -0.1
                        </button>
                        <input
                          type="text"
                          value={timeDisplay}
                          onChange={(e) =>
                            setTimeInputs((prev) => ({ ...prev, [idx]: e.target.value }))
                          }
                          onBlur={(e) => handleCommitTimeInput(idx, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              handleCommitTimeInput(idx, (e.target as HTMLInputElement).value);
                              (e.target as HTMLInputElement).blur();
                            }
                          }}
                          className="w-16 text-center font-mono text-[11px] font-bold text-slate-800 bg-white border border-slate-200 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-sky-500"
                          aria-label={`เวลาท่อนที่ ${idx + 1}`}
                        />
                        <button
                          type="button"
                          onClick={() => handleNudgeLineTime(idx, 0.1)}
                          className="px-1 text-[11px] font-bold text-slate-500 hover:text-sky-700 cursor-pointer"
                        >
                          +0.1
                        </button>
                        {line.timeSec >= 0 && (
                          <button
                            type="button"
                            onClick={() => onSeekTo(Math.max(0, line.timeSec), true)}
                            className="p-1 text-sky-600 hover:bg-sky-50 rounded cursor-pointer"
                            title="ข้ามไปเล่นท่อนนี้"
                          >
                            <Play size={11} fill="currentColor" />
                          </button>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-0.5 ml-auto"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handleSplitLine(idx)}
                          disabled={line.text.trim().length < 4}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50 disabled:opacity-30 cursor-pointer"
                          title="แยกท่อน"
                        >
                          <Scissors size={13} />
                        </button>
                        {idx < draftLines.length - 1 && (
                          <button
                            type="button"
                            onClick={() => handleMergeWithNext(idx)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50 cursor-pointer"
                            title="รวมกับท่อนถัดไป"
                          >
                            <Merge size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleAddLine(idx)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                          title="แทรกท่อนใหม่"
                        >
                          <Plus size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteLine(idx)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="ลบท่อนนี้"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <input
                      type="text"
                      value={line.text}
                      onChange={(e) => handleUpdateLineField(idx, 'text', e.target.value)}
                      onFocus={() => setSelectedIndex(idx)}
                      placeholder="พิมพ์บทพูดต้นฉบับท่อนนี้..."
                      className="w-full px-3 py-1.5 rounded-xl bg-slate-50 focus:bg-white border border-slate-200 focus:border-sky-400 text-sm font-semibold text-slate-900 focus:outline-none"
                    />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={line.reading || line.pinyin || ''}
                        onChange={(e) => handleUpdateLineField(idx, 'reading', e.target.value)}
                        onFocus={() => setSelectedIndex(idx)}
                        placeholder="คำอ่าน / พินอิน (ไม่บังคับ)"
                        className="w-full px-2.5 py-1 rounded-lg bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-sky-400 text-xs text-sky-700 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={line.thaiTranslation || ''}
                        onChange={(e) => handleUpdateLineField(idx, 'thaiTranslation', e.target.value)}
                        onFocus={() => setSelectedIndex(idx)}
                        placeholder="คำแปลไทย (ไม่บังคับ หรือกดให้ AI แปล)"
                        className="w-full px-2.5 py-1 rounded-lg bg-slate-50/70 focus:bg-white border border-slate-200 focus:border-sky-400 text-xs text-slate-700 focus:outline-none"
                      />
                    </div>

                    {onTranslateSingleDraftLine && line.text.trim().length > 0 && (
                      <div className="flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          disabled={isTranslating || Boolean(translatingLineIndices?.has(idx))}
                          onClick={() => onTranslateSingleDraftLine(idx, buildOutputLines())}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-500 text-amber-800 hover:text-white border border-amber-200 hover:border-amber-500 text-[11px] font-bold transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {translatingLineIndices?.has(idx) ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Sparkles size={11} />
                          )}
                          <span>
                            {translatingLineIndices?.has(idx)
                              ? 'กำลังแปลท่อนนี้...'
                              : !(line.thaiTranslation || '').trim()
                              ? 'ยังไม่มีคำแปล · แปลท่อนนี้'
                              : !(line.reading || line.pinyin || '').trim()
                              ? 'ขาดคำอ่าน · แปลท่อนนี้'
                              : 'ให้ AI แปลท่อนนี้ใหม่'}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            <button
              type="button"
              onClick={() => handleAddLine()}
              className="w-full py-2.5 rounded-2xl border-2 border-dashed border-slate-200 hover:border-sky-300 hover:bg-sky-50/40 text-xs font-bold text-slate-500 hover:text-sky-700 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus size={14} />
              <span>เพิ่มท่อนใหม่</span>
            </button>
          </div>
        </>
      )}

      {/* Sticky Footer Save & Optional AI Translate Bar */}
      <div className="px-3.5 py-3 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
        >
          ปิดตัวแก้ไข
        </button>

        <div className="flex flex-wrap items-center gap-2 ml-auto">
          <button
            type="button"
            disabled={validLineCount === 0 || isTranslating}
            onClick={() => onSaveLines(buildOutputLines())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <Save size={14} />
            <span>บันทึกซับ & เวลาซิงค์ (ฟรี)</span>
          </button>

          <button
            type="button"
            disabled={validLineCount === 0 || isTranslating}
            onClick={() => onSaveAndTranslateAi(buildOutputLines())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-bold disabled:opacity-40 transition-colors cursor-pointer"
          >
            {isTranslating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
            <span>
              แปลไทย + คำอ่านด้วย AI
              {untranslatedPackInfo.packCount > 0
                ? ` (${untranslatedPackInfo.packCount} ชุด · ${untranslatedPackInfo.creditCost} เครดิต / BYOK)`
                : ''}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default CinemaTimingEditor;
