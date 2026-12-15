import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  Clock,
  FileText,
  Globe2,
  Loader2,
  Lock,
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
import { KaraokeLine, KaraokeSongData } from '../../types/karaoke';
import { TranslatedLinePatch } from '../../services/karaokeService';
import {
  analyzeKaraokeSongTranslationStatus,
  countWordSyncedLines,
  detectNeedsSmartSplit,
  formatKaraokeTimestamp,
  getLineTranslationGaps,
  hasLineWordSync,
  parseKaraokeTimestampInput,
  parsePastedLyricsToLines,
  recalculateLineEndTimes,
  smartSplitLongLyrics,
} from '../../utils/karaokeUtils';
import KaraokeWordSyncPanel from './KaraokeWordSyncPanel';

interface KaraokeTimingEditorProps {
  song: KaraokeSongData;
  currentTimeSec: number;
  syncOffsetSec: number;
  isPlaying: boolean;
  playbackRate: number;
  isCreator: boolean;
  initialFocusLineIndex?: number | null;
  initialSyncTab?: 'line' | 'word';
  isSaving?: boolean;
  translatingLineIndices?: Set<number>;
  getPreciseTimeSec: () => number;
  onSeekTo: (sec: number) => void;
  onTogglePlay: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onSavePersonal: (lines: KaraokeLine[], isSynced: boolean) => Promise<void> | void;
  onSaveAndPublishCommunity?: (lines: KaraokeLine[], isSynced: boolean) => Promise<void> | void;
  onSaveAndTranslateAi?: (lines: KaraokeLine[], isSynced: boolean) => Promise<void> | void;
  onTranslateLines?: (
    targetIndices: number[],
    currentLines: KaraokeLine[],
    onApplied: (patches: TranslatedLinePatch[]) => void
  ) => Promise<void> | void;
  onCancel: () => void;
}

export const KaraokeTimingEditor: React.FC<KaraokeTimingEditorProps> = ({
  song,
  currentTimeSec,
  syncOffsetSec,
  isPlaying,
  playbackRate,
  isCreator,
  initialFocusLineIndex = null,
  initialSyncTab = 'line',
  isSaving = false,
  translatingLineIndices,
  getPreciseTimeSec,
  onSeekTo,
  onTogglePlay,
  onChangePlaybackRate,
  onSavePersonal,
  onSaveAndPublishCommunity,
  onSaveAndTranslateAi,
  onTranslateLines,
  onCancel,
}) => {
  const [editorTab, setEditorTab] = useState<'line' | 'word'>(initialSyncTab);
  const [draftLines, setDraftLines] = useState<KaraokeLine[]>(() =>
    (song.lines || []).map((l, idx) => ({ ...l, index: idx }))
  );
  const [selectedIndex, setSelectedIndex] = useState<number>(() => {
    if (
      typeof initialFocusLineIndex === 'number' &&
      initialFocusLineIndex >= 0 &&
      initialFocusLineIndex < (song.lines?.length || 0)
    ) {
      return initialFocusLineIndex;
    }
    return 0;
  });
  const [timeInputs, setTimeInputs] = useState<Record<number, string>>({});
  const [justSyncedIndex, setJustSyncedIndex] = useState<number | null>(null);
  const [showPasteBox, setShowPasteBox] = useState<boolean>((song.lines?.length || 0) === 0);
  const [pasteText, setPasteText] = useState<string>('');
  const [stripSectionHeaders, setStripSectionHeaders] = useState<boolean>(true);
  const [editorHint, setEditorHint] = useState<string | null>(null);

  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const justSyncedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setEditorTab(initialSyncTab);
  }, [initialSyncTab]);

  // Sync focus when caller jumps to a specific line
  useEffect(() => {
    if (
      typeof initialFocusLineIndex === 'number' &&
      initialFocusLineIndex >= 0 &&
      initialFocusLineIndex < draftLines.length
    ) {
      setSelectedIndex(initialFocusLineIndex);
      setTimeout(() => {
        rowRefs.current[initialFocusLineIndex]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }, [initialFocusLineIndex]);

  const effectiveLiveTimeSec = useMemo(() => {
    return Math.max(0, Math.round((currentTimeSec + syncOffsetSec) * 100) / 100);
  }, [currentTimeSec, syncOffsetSec]);

  const eligibility = useMemo(
    () => analyzeKaraokeSongTranslationStatus({ lines: draftLines, language: song.language }),
    [draftLines, song.language]
  );

  const incompleteIndexSet = useMemo(
    () => new Set<number>(eligibility.incompleteLineIndices),
    [eligibility.incompleteLineIndices]
  );

  const missingThaiSet = useMemo(
    () => new Set<number>(eligibility.missingTranslationIndices),
    [eligibility.missingTranslationIndices]
  );

  const isTranslatingAnyIncomplete = useMemo(
    () =>
      Boolean(
        translatingLineIndices &&
          eligibility.incompleteLineIndices.some((idx) => translatingLineIndices.has(idx))
      ),
    [translatingLineIndices, eligibility.incompleteLineIndices]
  );

  const handleTriggerTranslate = (targetIndices: number[]) => {
    if (!onTranslateLines || targetIndices.length === 0) return;
    void onTranslateLines(targetIndices, draftLines, (patches) => {
      if (!patches.length) return;
      const patchMap = new Map<number, TranslatedLinePatch>();
      for (const p of patches) patchMap.set(p.index, p);
      setDraftLines((prev) =>
        prev.map((line, i) => {
          const patch = patchMap.get(i);
          if (!patch) return line;
          const nextReading = patch.reading || line.reading || line.pinyin || '';
          return {
            ...line,
            thaiTranslation: patch.thaiTranslation || line.thaiTranslation || '',
            reading: nextReading || undefined,
            pinyin: song.language === 'zh' ? patch.pinyin || nextReading || line.pinyin : line.pinyin,
          };
        })
      );
      setEditorHint(
        patches.length === 1
          ? `AI แปลท่อนที่ #${patches[0].index + 1} เรียบร้อยแล้วครับ (กดบันทึกด้านล่างเพื่อเก็บข้อมูล)`
          : `AI แปลเพิ่มให้เรียบร้อย ${patches.length} ท่อนแล้วครับ (กดบันทึกด้านล่างเพื่อเก็บข้อมูล)`
      );
    });
  };

  const hasAnySyncedTime = useMemo(
    () => draftLines.some((l) => Number.isFinite(l.timeSec) && l.timeSec >= 0),
    [draftLines]
  );

  const wordSyncedLineCount = useMemo(() => countWordSyncedLines(draftLines), [draftLines]);

  const needsSmartSplit = useMemo(() => detectNeedsSmartSplit(pasteText), [pasteText]);
  const pastePreviewCount = useMemo(() => {
    if (!pasteText.trim()) return 0;
    return parsePastedLyricsToLines(pasteText, {
      fallbackDuration: song.durationSec || 240,
      stripSectionHeaders,
      autoSplitLongLines: false,
    }).lines.length;
  }, [pasteText, stripSectionHeaders, song.durationSec]);

  const flashSyncedRow = (idx: number) => {
    setJustSyncedIndex(idx);
    if (justSyncedTimerRef.current) clearTimeout(justSyncedTimerRef.current);
    justSyncedTimerRef.current = setTimeout(() => {
      setJustSyncedIndex(null);
    }, 900);
  };

  // Direct-line timestamp capture: stamps current video time onto ANY chosen row immediately
  const stampTimeOnLine = (targetIdx: number, advanceCursor = false) => {
    const liveSec = Math.max(0, Math.round((getPreciseTimeSec() + syncOffsetSec) * 100) / 100);
    setDraftLines((prev) => {
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = prev.map((line, i) =>
        i === targetIdx ? { ...line, timeSec: liveSec } : line
      );
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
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

  // Spacebar continuous Tap-to-Sync shortcut for Line Sync mode only (Word Sync owns its own shortcuts)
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
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target as HTMLElement)?.isContentEditable) {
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
      const base = line.timeSec >= 0 ? line.timeSec : effectiveLiveTimeSec;
      const updated = Math.max(0, Math.round((base + delta) * 100) / 100);
      const next = prev.map((l, i) => (i === idx ? { ...l, timeSec: updated } : l));
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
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
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
    });
  };

  const handleUpdateLineText = (idx: number, text: string) => {
    setDraftLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        const keepWords =
          Array.isArray(l.words) && l.words.map((w) => w.text).join('') === text
            ? l.words
            : undefined;
        return { ...l, text, words: keepWords };
      })
    );
  };

  const handleSplitLine = (idx: number) => {
    setDraftLines((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const raw = target.text.trim();
      if (raw.length < 4) return prev;

      // Find cleanest split point near center (comma, space, or midpoint for CJK)
      const mid = Math.floor(raw.length / 2);
      let splitPos = -1;
      for (let offset = 0; offset <= Math.floor(raw.length / 3); offset++) {
        if (raw[mid + offset] === ' ' || raw[mid + offset] === ',' || raw[mid + offset] === '，') {
          splitPos = mid + offset + (raw[mid + offset] === ' ' ? 0 : 1);
          break;
        }
        if (mid - offset > 0 && (raw[mid - offset] === ' ' || raw[mid - offset] === ',' || raw[mid - offset] === '，')) {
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
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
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
        pinyin: song.language === 'zh' ? mergedReading || undefined : cur.pinyin,
        endSec: nxt.endSec > cur.timeSec ? nxt.endSec : cur.endSec,
        words: undefined,
      });
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
    });
    setEditorHint('รวมท่อนกับบรรทัดถัดไปเรียบร้อยแล้วครับ');
  };

  const handleDeleteLine = (idx: number) => {
    setDraftLines((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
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
      return recalculateLineEndTimes(next, song.durationSec || 240, false);
    });
    const newIdx = typeof afterIdx === 'number' ? afterIdx + 1 : draftLines.length;
    setSelectedIndex(newIdx);
    setTimeout(() => {
      rowRefs.current[newIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  };

  const handleSortByTime = () => {
    setDraftLines((prev) => recalculateLineEndTimes(prev, song.durationSec || 240, true));
    setTimeInputs({});
    setEditorHint('จัดเรียงท่อนตามเวลาจากน้อยไปมากแล้วครับ');
  };

  const handleSmartSplitPaste = () => {
    const split = smartSplitLongLyrics(pasteText, { stripSectionHeaders });
    setPasteText(split);
    setEditorHint('จัดแบ่งท่อนอัตโนมัติเรียบร้อย (ฟรี 0 เครดิต)');
  };

  const handleApplyPastedLyrics = () => {
    const parsed = parsePastedLyricsToLines(pasteText, {
      fallbackDuration: song.durationSec || 240,
      stripSectionHeaders,
      autoSplitLongLines: false,
    });
    if (parsed.lines.length === 0) return;

    // Preserve any matching existing translations/readings automatically
    const existingMap = new Map<string, KaraokeLine>();
    for (const oldLine of draftLines) {
      const key = oldLine.text.toLowerCase().replace(/\s+/g, '');
      if (key) existingMap.set(key, oldLine);
    }

    const merged = parsed.lines.map((line, idx) => {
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
    setEditorHint(`นำเข้าเนื้อร้องใหม่ ${merged.length} ท่อนเรียบร้อยแล้วครับ`);
  };

  const prepareFinalLines = (): { lines: KaraokeLine[]; isSynced: boolean } => {
    const cleaned = draftLines
      .map((l) => ({ ...l, text: l.text.trim() }))
      .filter((l) => l.text.length > 0);
    const synced = cleaned.some((l) => Number.isFinite(l.timeSec) && l.timeSec >= 0);
    const finalized = recalculateLineEndTimes(cleaned, song.durationSec || 240, false);
    return { lines: finalized, isSynced: synced };
  };

  return (
    <div className="h-full flex flex-col bg-slate-50/40">
      {/* Top Mode Segmented Switcher: Line Sync vs Word-by-Word Karaoke Sync */}
      <div className="px-3.5 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="inline-flex items-center bg-slate-100 border border-slate-200 rounded-xl p-0.5">
          <button
            type="button"
            onClick={() => setEditorTab('line')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all ${
              editorTab === 'line'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ซิงค์ทีละท่อน / แก้เนื้อ
          </button>
          <button
            type="button"
            onClick={() => setEditorTab('word')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all ${
              editorTab === 'word'
                ? 'bg-indigo-600 text-white shadow-2xs'
                : 'text-slate-600 hover:text-indigo-700'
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
              className="text-emerald-600 hover:text-emerald-800 shrink-0"
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {editorTab === 'word' ? (
        <KaraokeWordSyncPanel
          lines={draftLines}
          language={song.language}
          durationSec={song.durationSec || 240}
          selectedLineIndex={selectedIndex}
          currentTimeSec={currentTimeSec}
          syncOffsetSec={syncOffsetSec}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          getPreciseTimeSec={getPreciseTimeSec}
          onSelectLine={setSelectedIndex}
          onUpdateLines={setDraftLines}
          onSeekTo={onSeekTo}
          onTogglePlay={onTogglePlay}
          onChangePlaybackRate={onChangePlaybackRate}
          onHint={setEditorHint}
        />
      ) : (
        <>
      {/* Sticky Top Live Tap-to-Sync Workbench Header */}
      <div className="px-4 py-3 border-b border-slate-200 bg-white space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 text-white font-mono text-xs font-extrabold tabular-nums">
              <Clock size={13} className="text-emerald-400" />
              <span>{formatKaraokeTimestamp(effectiveLiveTimeSec, true)}</span>
            </div>

            <button
              type="button"
              onClick={onTogglePlay}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
              title={isPlaying ? 'หยุดเพลงชั่วคราว' : 'เล่นเพลงต่อ'}
            >
              {isPlaying ? <Pause size={13} /> : <Play size={13} fill="currentColor" />}
              <span className="hidden sm:inline">{isPlaying ? 'หยุด' : 'เล่น'}</span>
            </button>

            <button
              type="button"
              onClick={() => onSeekTo(Math.max(0, currentTimeSec - 3))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
              title="ย้อนคลิปกลับ 3 วินาทีเพื่อจับจังหวะใหม่"
            >
              <RotateCcw size={12} />
              <span>-3 วิ</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowPasteBox((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition-colors ${
                showPasteBox
                  ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <FileText size={12} />
              <span>วางเนื้อใหม่</span>
            </button>
            <button
              type="button"
              onClick={handleSortByTime}
              disabled={!hasAnySyncedTime}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-bold disabled:opacity-40 transition-colors"
              title="เรียงลำดับท่อนตามเวลา"
            >
              <ArrowDownUp size={12} />
              <span className="hidden sm:inline">เรียงตามเวลา</span>
            </button>
          </div>
        </div>

        {/* Continuous Spacebar Sync + Direct-Line Guidance Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50/70 border border-indigo-100 rounded-xl px-3 py-2">
          <div className="text-[11px] text-indigo-900 leading-snug">
            <span className="font-extrabold">ซิงก์เฉพาะท่อนที่ต้องการได้ทันที:</span> กดปุ่ม{' '}
            <span className="font-bold text-indigo-700">“ซิงก์ตอนนี้”</span> หลังท่อนไหนก็ได้ (เช่น ท่อน 5, 8, 13)
            หรือกด <span className="font-bold">Spacebar</span> เพื่อซิงก์ไล่ทีละท่อนต่อจากท่อนที่เลือก (#{selectedIndex + 1})
          </div>
          <button
            type="button"
            disabled={draftLines.length === 0}
            onClick={() => stampTimeOnLine(selectedIndex, true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-40 text-white text-xs font-extrabold shadow-xs transition-all shrink-0"
          >
            <Clock size={13} />
            <span>ซิงก์ท่อน #{selectedIndex + 1} แล้วไปต่อ (Space)</span>
          </button>
        </div>

        {/* Incomplete Lines Detection & 1-Click Batch Translate Strip */}
        {onTranslateLines && eligibility.incompleteLineIndices.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50/90 border border-amber-200 rounded-xl px-3 py-2">
            <div className="text-[11px] text-amber-950 leading-snug">
              <span className="font-extrabold">
                ตรวจพบ {eligibility.incompleteLineIndices.length} ท่อนที่ยังแปลไม่ครบ
              </span>{' '}
              <span className="text-amber-800">
                (ท่อน{' '}
                {eligibility.incompleteLineIndices
                  .slice(0, 6)
                  .map((i) => `#${i + 1}`)
                  .join(', ')}
                {eligibility.incompleteLineIndices.length > 6
                  ? ` และอีก ${eligibility.incompleteLineIndices.length - 6} ท่อน`
                  : ''}
                )
              </span>
            </div>
            <button
              type="button"
              disabled={isTranslatingAnyIncomplete || isSaving}
              onClick={() => handleTriggerTranslate(eligibility.incompleteLineIndices)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold shadow-xs transition-all shrink-0"
            >
              {isTranslatingAnyIncomplete ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Sparkles size={13} />
              )}
              <span>
                แปลท่อนที่ยังไม่แปลทั้งหมด ({eligibility.incompleteLineIndices.length} ท่อน)
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Paste / Replace Lyrics Box */}
      {showPasteBox && (
        <div className="p-4 border-b border-slate-200 bg-slate-50 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-extrabold text-slate-800">
              วางเนื้อเพลงทั้งหมด (รองรับทั้งข้อความธรรมดาและ LRC แบบ [01:24])
            </label>
            <span className="text-[11px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md">
              แบ่งได้ {pastePreviewCount} ท่อน
            </span>
          </div>

          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={5}
            placeholder="วางเนื้อเพลงที่นี่ (1 บรรทัด = 1 ท่อน)... ถ้าก๊อปมาเป็นก้อนยาวๆ กดปุ่มจัดแบ่งท่อนอัตโนมัติได้เลยครับ"
            className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 font-semibold cursor-pointer select-none">
              <input
                type="checkbox"
                checked={stripSectionHeaders}
                onChange={(e) => setStripSectionHeaders(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>ตัดหัวข้อ [Verse] / [Chorus] ออกอัตโนมัติ</span>
            </label>

            <div className="flex items-center gap-2">
              {(needsSmartSplit || pasteText.trim().length > 60) && (
                <button
                  type="button"
                  onClick={handleSmartSplitPaste}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                    needsSmartSplit
                      ? 'bg-amber-500 border-amber-500 text-white hover:bg-amber-600 shadow-2xs'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Wand2 size={13} />
                  <span>จัดแบ่งท่อนอัตโนมัติ (ฟรี)</span>
                </button>
              )}
              <button
                type="button"
                disabled={pastePreviewCount === 0}
                onClick={handleApplyPastedLyrics}
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white text-xs font-bold"
              >
                <Check size={13} />
                <span>นำเข้า {pastePreviewCount} ท่อน</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scrollable Editable Lyric Lines List */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2">
        {draftLines.length === 0 ? (
          <div className="text-center py-10 text-slate-400 text-xs space-y-2">
            <p className="font-bold text-slate-600">ยังไม่มีบรรทัดเนื้อเพลง</p>
            <p>วางเนื้อเพลงในช่องด้านบน หรือกด “+ เพิ่มท่อน” ด้านล่างเพื่อเริ่มพิมพ์ได้เลยครับ</p>
          </div>
        ) : (
          draftLines.map((line, idx) => {
            const isSelected = idx === selectedIndex;
            const isJustSynced = idx === justSyncedIndex;
            const lineGaps = getLineTranslationGaps(line);
            const isIncomplete = incompleteIndexSet.has(idx);
            const isMissingThai = missingThaiSet.has(idx);
            const isTranslatingThis = Boolean(translatingLineIndices?.has(idx));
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
                className={`rounded-2xl border p-2.5 sm:p-3 transition-all ${
                  isJustSynced
                    ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                    : isSelected
                    ? 'bg-white border-indigo-400 shadow-xs ring-2 ring-indigo-100'
                    : isIncomplete
                    ? 'bg-amber-50/30 border-amber-200 hover:border-amber-300'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  {/* Line number badge */}
                  <span
                    className={`inline-flex items-center justify-center min-w-[26px] h-6 px-1.5 rounded-lg text-[11px] font-extrabold ${
                      isSelected
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    #{idx + 1}
                  </span>

                  {/* Per-line translation status badge */}
                  {lineGaps.isMeaningful && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                        isMissingThai
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : isIncomplete
                          ? 'bg-sky-50 text-sky-800 border-sky-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {isMissingThai ? 'ยังไม่แปล' : isIncomplete ? 'ขาดคำอ่าน' : '✓ แปลแล้ว'}
                    </span>
                  )}

                  {/* Direct-Line 1-Click Tap-to-Sync Button */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      stampTimeOnLine(idx, false);
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold transition-all active:scale-95 ${
                      isJustSynced
                        ? 'bg-emerald-600 text-white'
                        : 'bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200'
                    }`}
                    title="จับเวลาปัจจุบันของคลิป YouTube ใส่ท่อนนี้ทันที"
                  >
                    {isJustSynced ? <Check size={12} /> : <Clock size={12} />}
                    <span>{isJustSynced ? 'ซิงก์แล้ว!' : 'ซิงก์ตอนนี้'}</span>
                  </button>

                  {/* Quick Jump to Word-by-Word Sync for this exact line */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedIndex(idx);
                      setEditorTab('word');
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                      hasLineWordSync(line)
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                        : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-200 hover:text-indigo-700'
                    }`}
                    title="เปิดหน้าเคาะซิงค์ทีละคำสำหรับท่อนนี้"
                  >
                    {hasLineWordSync(line) && <Check size={11} />}
                    <span>{hasLineWordSync(line) ? 'รายคำแล้ว' : 'ซิงค์รายคำ'}</span>
                  </button>

                  {/* Manual mm:ss.d timestamp input + nudge + preview seek */}
                  <div
                    className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg px-1.5 py-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleNudgeLineTime(idx, -0.1)}
                      className="px-1 text-[11px] font-bold text-slate-500 hover:text-indigo-700"
                      title="ถอยเวลาลง 0.1 วิ"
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
                      className="w-16 text-center font-mono text-[11px] font-bold text-slate-800 bg-white border border-slate-200 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      aria-label={`เวลาของท่อนที่ ${idx + 1}`}
                    />
                    <button
                      type="button"
                      onClick={() => handleNudgeLineTime(idx, 0.1)}
                      className="px-1 text-[11px] font-bold text-slate-500 hover:text-indigo-700"
                      title="เพิ่มเวลาขึ้น 0.1 วิ"
                    >
                      +0.1
                    </button>
                    {line.timeSec >= 0 && (
                      <button
                        type="button"
                        onClick={() => onSeekTo(Math.max(0, line.timeSec - syncOffsetSec))}
                        className="p-1 text-indigo-600 hover:bg-indigo-50 rounded"
                        title="กระโดดไปฟังเวลาของท่อนนี้"
                      >
                        <Play size={11} fill="currentColor" />
                      </button>
                    )}
                  </div>

                  {/* Per-line AI translate button + line structure micro-actions */}
                  <div
                    className="flex items-center gap-1 ml-auto"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {onTranslateLines && line.text.trim().length > 0 && (
                      <button
                        type="button"
                        disabled={isTranslatingThis || isSaving}
                        onClick={() => handleTriggerTranslate([idx])}
                        title={
                          isIncomplete
                            ? 'ให้ AI แปลไทยและใส่คำอ่านเฉพาะท่อนนี้'
                            : 'ให้ AI แปลท่อนนี้ใหม่ (กรณีแก้ข้อความท่อนนี้แล้ว)'
                        }
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-all disabled:opacity-50 ${
                          isIncomplete
                            ? 'bg-amber-500 hover:bg-amber-600 border-amber-500 text-white shadow-2xs'
                            : 'bg-slate-50 hover:bg-indigo-50 border-slate-200 hover:border-indigo-200 text-slate-600 hover:text-indigo-700'
                        }`}
                      >
                        {isTranslatingThis ? (
                          <Loader2 size={11} className="animate-spin" />
                        ) : (
                          <Sparkles size={11} />
                        )}
                        <span>
                          {isTranslatingThis
                            ? 'กำลังแปล...'
                            : isIncomplete
                            ? 'แปลท่อนนี้'
                            : 'แปลใหม่'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSplitLine(idx)}
                      disabled={line.text.trim().length < 4}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-30 transition-colors"
                      title="แยกท่อนนี้ออกเป็น 2 บรรทัด"
                    >
                      <Scissors size={13} />
                    </button>
                    {idx < draftLines.length - 1 && (
                      <button
                        type="button"
                        onClick={() => handleMergeWithNext(idx)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                        title="รวมกับท่อนถัดไป"
                      >
                        <Merge size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleAddLine(idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 transition-colors"
                      title="แทรกท่อนใหม่ด้านล่าง"
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLine(idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                      title="ลบท่อนนี้"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                {/* Editable lyric text */}
                <input
                  type="text"
                  value={line.text}
                  onChange={(e) => handleUpdateLineText(idx, e.target.value)}
                  onFocus={() => setSelectedIndex(idx)}
                  placeholder="พิมพ์เนื้อเพลงท่อนนี้..."
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-50 focus:bg-white border border-slate-200 focus:border-indigo-400 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                />

                {/* Preview of existing reading & translation */}
                {(line.reading || line.pinyin || line.thaiTranslation) && (
                  <div className="mt-1.5 px-1 space-y-0.5 text-[11px] text-slate-500">
                    {(line.reading || line.pinyin) && (
                      <div className="text-indigo-600/80 font-medium truncate">
                        คำอ่าน: {line.reading || line.pinyin}
                      </div>
                    )}
                    {line.thaiTranslation && (
                      <div className="truncate">แปลไทย: {line.thaiTranslation}</div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

        <button
          type="button"
          onClick={() => handleAddLine()}
          className="w-full py-2.5 rounded-2xl border-2 border-dashed border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40 text-xs font-bold text-slate-500 hover:text-indigo-700 inline-flex items-center justify-center gap-1.5 transition-colors"
        >
          <Plus size={14} />
          <span>เพิ่มท่อนใหม่ท้ายเพลง</span>
        </button>
      </div>
        </>
      )}

      {/* Role-Aware Sticky Footer Save Bar (compact in Word-Sync mode to maximize phone lyrics height) */}
      <div
        className={`border-t border-slate-200 bg-white shrink-0 ${
          editorTab === 'word' ? 'px-3 py-2 space-y-1.5' : 'p-3.5 sm:p-4 space-y-2'
        }`}
      >
        {editorTab !== 'word' && (isCreator ? (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
            {eligibility.canPublishToCommunity ? (
              <>
                <Globe2 size={13} className="text-emerald-600 shrink-0" />
                <span>
                  คุณเป็นผู้นำเข้าเพลงนี้ — เลือกบันทึกส่วนตัว หรืออัปเดต/แชร์ลงชุมชนได้ทันที
                </span>
              </>
            ) : (
              <>
                <Lock size={13} className="text-amber-600 shrink-0" />
                <span>
                  แชร์ลงชุมชนได้เมื่อมีอย่างน้อย 4 ท่อน พร้อมคำแปลไทยและคำอ่านครบแล้วเท่านั้น
                </span>
              </>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
            <Lock size={13} className="text-indigo-600 shrink-0" />
            <span>
              การปรับเวลาและเนื้อร้องนี้จะบันทึกเฉพาะในบัญชีของคุณ ไม่กระทบเวอร์ชันชุมชนครับ
            </span>
          </div>
        ))}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
          >
            ยกเลิก
          </button>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              disabled={isSaving || draftLines.filter((l) => l.text.trim()).length === 0}
              onClick={() => {
                const { lines, isSynced } = prepareFinalLines();
                void onSavePersonal(lines, isSynced);
              }}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold border transition-all disabled:opacity-40 ${
                isCreator && eligibility.canPublishToCommunity
                  ? 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  : 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700 shadow-xs'
              }`}
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>{isCreator ? 'บันทึกส่วนตัว' : 'บันทึกเฉพาะบัญชีของฉัน'}</span>
            </button>

            {isCreator && eligibility.canPublishToCommunity && onSaveAndPublishCommunity && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  const { lines, isSynced } = prepareFinalLines();
                  void onSaveAndPublishCommunity(lines, isSynced);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-extrabold shadow-xs transition-all"
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Globe2 size={14} />}
                <span>{song.isPublishedToCommunity ? 'อัปเดตลงชุมชน' : 'แชร์ลงชุมชนเลย'}</span>
              </button>
            )}

            {isCreator && !eligibility.canPublishToCommunity && onSaveAndTranslateAi && (
              <button
                type="button"
                disabled={isSaving || draftLines.filter((l) => l.text.trim()).length < 4}
                onClick={() => {
                  const { lines, isSynced } = prepareFinalLines();
                  void onSaveAndTranslateAi(lines, isSynced);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-extrabold shadow-xs transition-all"
              >
                <Sparkles size={14} />
                <span>
                  {eligibility.isTranslated
                    ? 'ให้ AI เพิ่มคำอ่านเพื่อแชร์ชุมชน'
                    : 'ให้ AI แปล+คำอ่านเพื่อแชร์ชุมชน'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default KaraokeTimingEditor;
