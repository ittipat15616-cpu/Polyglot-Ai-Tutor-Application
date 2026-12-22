import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FileUp,
  Globe2,
  Hand,
  Loader2,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { auth } from '../../firebase';
import { isAdminEmail } from '../../types/subscription';
import {
  CINEMA_CHUNK_DURATION_SEC,
  CinemaBookmark,
  CinemaCacheManifestEntry,
  CinemaChunkData,
  CinemaLine,
  CinemaRawCaptionLine,
  CinemaVideoSession,
  CinemaWordExplainResult,
} from '../../types/cinema';
import {
  extractAudioChunkFromLocalFile,
  formatChunkRangeLabel,
  formatTimeMMSS,
  groupRawCaptionsByChunk,
  parsePlainScriptToCaptions,
  parseSrtOrVtt,
  saveLocalMp4ChunkCache,
  summarizeSubtitlePackCost,
} from '../../utils/cinemaUtils';
import {
  alignReadingTokensToWordTimings,
  formatKaraokeTimestamp,
  getKaraokeLanguageMeta,
  isMainKaraokeLanguage,
  isMeaningfulLyricLine,
  KARAOKE_LANGUAGE_OPTIONS,
  normalizeCommunityLineText,
  parseKaraokeTimestampInput,
  tokenizeLineForWordSync,
} from '../../utils/karaokeUtils';
import {
  deleteCinemaBookmark,
  deletePersonalCinemaOverride,
  explainCinemaWord,
  loadCinemaBookmarks,
  mergeCinemaAiTranslationsToCommunity,
  publishCinemaToCommunity,
  recordCinemaHistory,
  saveCinemaBookmark,
  saveCinemaEditedChunks,
  saveLocalMp4ClipSummary,
  savePersonalCinemaOverride,
  summarizeCinemaClip,
  transcribeCinemaAudioChunk,
  transcribeCinemaYouTubeChunk,
  translateCinemaChunk,
} from '../../services/cinemaService';
import {
  consumeByokFreeQuota,
  getByokQuotaStatus,
} from '../../services/byokService';
import {
  deductCredit,
  getTotalCredits,
  loadUserSubscription,
} from '../../services/subscriptionService';
import { YouTubeSnipNotice } from '../snip/YouTubeSnipNotice';
import CinemaTimingEditor from './CinemaTimingEditor';
import CinemaPracticeLab from './CinemaPracticeLab';
import CinemaDiscussTab from './CinemaDiscussTab';
import {
  getCachedWordbookEntries,
  makeWordbookId,
  normalizeWordbookLang,
  removeWordFromWordbook,
  saveWordToWordbook,
  syncWordbookWithFirestore,
} from '../../services/wordbookService';
import { WordbookEntry } from '../../types/wordbook';
import {
  cleanCinemaWord,
  computeWordByWordDiff,
  findSavedSrsWordsInClip,
  findSrsMatchForToken,
  normalizeWordKey,
  SpeechOrDictationDiffResult,
} from '../../utils/cinemaPracticeUtils';
import { getFirebaseAuthHeaders, openLoginModal } from '../../services/authHeaders';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from '../ByokQuotaFallbackModal';

interface CinemaStudioProps {
  session: CinemaVideoSession;
  isCommunityPublished?: boolean;
  communityCreatedByUid?: string;
  communityBaseChunks?: Record<number, CinemaChunkData>;
  onCommunityUpdated?: (manifestEntry?: CinemaCacheManifestEntry) => void;
  onBack: () => void;
  onSessionUpdated: (next: CinemaVideoSession, manifestEntry?: CinemaCacheManifestEntry) => void;
  onOpenLiveMic: () => void;
  onAskAI?: (prompt: string) => void;
  onNavigateTab?: (tab: string) => void;
}

type StudioTab = 'dialogue' | 'practice' | 'discuss' | 'expressions' | 'bookmarks' | 'editor';

const SPEED_OPTIONS = [0.5, 0.75, 0.9, 1, 1.25];

function loadYouTubeIframeApi(): Promise<void> {
  return new Promise((resolve) => {
    if ((window as any).YT && (window as any).YT.Player) {
      resolve();
      return;
    }
    const existingScript = document.getElementById('yt-iframe-api-script');
    const prevCallback = (window as any).onYouTubeIframeAPIReady;
    (window as any).onYouTubeIframeAPIReady = () => {
      if (typeof prevCallback === 'function') prevCallback();
      resolve();
    };
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.id = 'yt-iframe-api-script';
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    }
  });
}

function buildLineTokenTimings(line: CinemaLine, language: string) {
  const start = Math.max(0, line.startSec);
  const end = Math.max(start + 0.6, line.endSec);

  const hasCustomWords =
    Array.isArray(line.words) &&
    line.words.length > 0 &&
    line.words.some((w) => Number.isFinite(w.startSec) && w.startSec >= 0);

  let wordTimings: Array<{ text: string; startSec: number; endSec: number }>;
  if (hasCustomWords && line.words) {
    wordTimings = line.words.map((w, idx) => {
      const ws = Number.isFinite(w.startSec) && w.startSec >= 0 ? w.startSec : start;
      const nextWord = line.words?.[idx + 1];
      const we =
        Number.isFinite(w.endSec) && w.endSec > ws
          ? w.endSec
          : nextWord && Number.isFinite(nextWord.startSec) && nextWord.startSec > ws
          ? nextWord.startSec
          : Math.max(ws + 0.25, end);
      return { text: w.text, startSec: ws, endSec: we };
    });
  } else {
    const tokens = tokenizeLineForWordSync(line.text, language);
    const dur = end - start;
    const totalWeight = tokens.reduce((acc, tok) => acc + Math.max(1, tok.trim().length), 0) || 1;
    let cursor = start;
    wordTimings = tokens.map((tok) => {
      const w = Math.max(1, tok.trim().length);
      const segDur = (dur * w) / totalWeight;
      const item = {
        text: tok,
        startSec: cursor,
        endSec: cursor + segDur,
      };
      cursor += segDur;
      return item;
    });
  }

  const readingStr = line.reading || line.pinyin || '';
  const readingTimings = readingStr
    ? alignReadingTokensToWordTimings(readingStr, wordTimings, language)
    : [];
  return { wordTimings, readingTimings };
}

function tokenSweepProgress(nowSec: number, startSec: number, endSec: number): number {
  if (nowSec <= startSec) return 0;
  if (nowSec >= endSec) return 100;
  const span = Math.max(0.05, endSec - startSec);
  return Math.max(0, Math.min(100, ((nowSec - startSec) / span) * 100));
}

const CinemaStudio: React.FC<CinemaStudioProps> = ({
  session: initialSession,
  isCommunityPublished: initialCommunityPublished = false,
  communityCreatedByUid: initialCommunityCreatedByUid,
  communityBaseChunks: initialCommunityBaseChunks,
  onCommunityUpdated,
  onBack,
  onSessionUpdated,
  onOpenLiveMic,
  onAskAI,
  onNavigateTab,
}) => {
  const [session, setSession] = useState<CinemaVideoSession>(initialSession);
  const [activeTab, setActiveTab] = useState<StudioTab>('dialogue');
  const [isCommunityPublished, setIsCommunityPublished] = useState<boolean>(
    Boolean(initialCommunityPublished)
  );
  const [communityCreatorUid, setCommunityCreatorUid] = useState<string | undefined>(
    initialCommunityCreatedByUid
  );
  const [communityBaseChunks, setCommunityBaseChunks] = useState<Record<number, CinemaChunkData>>(
    () => initialCommunityBaseChunks || initialSession.chunks
  );
  const [isPublishingCommunity, setIsPublishingCommunity] = useState(false);
  const [isPushingAiTranslations, setIsPushingAiTranslations] = useState(false);
  const [isResettingPersonal, setIsResettingPersonal] = useState(false);

  const currentUid = auth.currentUser?.uid;
  const isAdmin = isAdminEmail(auth.currentUser?.email);
  const isCreatorOrAdmin = Boolean(
    isAdmin ||
      (!isCommunityPublished && !communityCreatorUid) ||
      (currentUid && communityCreatorUid && currentUid === communityCreatorUid)
  );
  const canShareToCommunity = Boolean(
    session.sourceType === 'youtube' && !session.curatedId && session.videoId
  );

  // Playback state
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(initialSession.resumeTimeSec || 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [autoPausePerLine, setAutoPausePerLine] = useState(false);
  const [loopLineId, setLoopLineId] = useState<string | null>(null);
  const [abLoop, setAbLoop] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const [blurThai, setBlurThai] = useState(false);
  const [revealedLineIds, setRevealedLineIds] = useState<Set<string>>(new Set());

  // Chunk unlock state
  const [selectedChunkIdx, setSelectedChunkIdx] = useState<number>(() => {
    const firstCached = initialSession.cachedChunkIndices[0];
    return typeof firstCached === 'number' ? firstCached : 0;
  });
  const [unlockingChunkIdx, setUnlockingChunkIdx] = useState<number | null>(null);
  const [unlockProgressText, setUnlockProgressText] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(null);

  // SRT/Script inline import drawer for uncached chunks
  const [showSrtImporter, setShowSrtImporter] = useState(false);
  const [pasteScriptText, setPasteScriptText] = useState('');
  const srtFileInputRef = useRef<HTMLInputElement | null>(null);

  // Karaoke-style Dialogue Scroll Mode ('auto' centered focus vs 'free' manual scroll)
  const [scrollMode, setScrollMode] = useState<'auto' | 'free'>('auto');
  const [userScrolling, setUserScrolling] = useState(false);
  const dialogueScrollRef = useRef<HTMLDivElement | null>(null);
  const lineElRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const userScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Inline Quick Edit, Quick Time Sync & Targeted Line Translation state
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [editingLineDraft, setEditingLineDraft] = useState<{
    text: string;
    reading: string;
    thaiTranslation: string;
  }>({ text: '', reading: '', thaiTranslation: '' });
  const [editingTimeLineId, setEditingTimeLineId] = useState<string | null>(null);
  const [editingTimeValue, setEditingTimeValue] = useState<string>('');
  const [editingTimeError, setEditingTimeError] = useState<string | null>(null);
  const [translatingLineIds, setTranslatingLineIds] = useState<Set<string>>(new Set());
  const [editorDeepLink, setEditorDeepLink] = useState<{
    focusIndex?: number;
    tab: 'line' | 'word';
    nonce: number;
  }>({ tab: 'line', nonce: 0 });

  // Instant One-Tap Word Dictionary & AI Scene Inspector Drawer
  const [wordInspector, setWordInspector] = useState<{
    word: string;
    reading?: string;
    line: CinemaLine;
    quickMeaningTh: string;
    quickLoading: boolean;
    aiLoading: boolean;
    result: CinemaWordExplainResult | null;
    error: string | null;
    savedToWordbook: boolean;
    existingSrsEntry: WordbookEntry | null;
  } | null>(null);
  const quickTranslateCacheRef = useRef<
    Map<string, { meaningTh: string; reading?: string }>
  >(new Map());

  // Live SRS Wordbook entries for subtitle highlighting & clip discussion
  const wordbookLang = useMemo(
    () => normalizeWordbookLang(session.language),
    [session.language]
  );
  const [srsEntries, setSrsEntries] = useState<WordbookEntry[]>(() =>
    getCachedWordbookEntries(normalizeWordbookLang(initialSession.language))
  );
  const [highlightSrsInSubs, setHighlightSrsInSubs] = useState(true);

  useEffect(() => {
    const refreshSrs = () => setSrsEntries(getCachedWordbookEntries(wordbookLang));
    refreshSrs();
    syncWordbookWithFirestore().then(refreshSrs).catch(() => {});
    window.addEventListener('wordbook_updated', refreshSrs);
    return () => window.removeEventListener('wordbook_updated', refreshSrs);
  }, [wordbookLang]);

  const savedSrsMap = useMemo(() => {
    const map = new Map<string, WordbookEntry>();
    for (const entry of srsEntries) {
      const k = normalizeWordKey(entry.word);
      if (k && !map.has(k)) map.set(k, entry);
    }
    return map;
  }, [srsEntries]);

  // Bookmarks
  const [bookmarks, setBookmarks] = useState<CinemaBookmark[]>([]);
  const [savedExpressions, setSavedExpressions] = useState<Set<string>>(new Set());

  // Shadowing Coach (Web Speech Recognition per-line with Word-by-Word Diff)
  const [shadowingLineId, setShadowingLineId] = useState<string | null>(null);
  const [shadowingResult, setShadowingResult] = useState<{
    lineId: string;
    transcript: string;
    score: number;
    diff: SpeechOrDictationDiffResult;
  } | null>(null);
  const speechRecRef = useRef<any>(null);

  // Segment auto-stop ref (for Practice Lab Dictation, Cloze, and Guided Shadowing)
  const segmentStopRef = useRef<{
    startSec: number;
    endSec: number;
    armedAt: number;
    seenInsideWindow: boolean;
    restoreRate?: number;
    onEnded?: () => void;
  } | null>(null);

  // BYOK / Credit confirmation modal
  const [quotaModal, setQuotaModal] = useState<{
    open: boolean;
    feature: 'cinema_translate' | 'cinema_summary' | 'video_subtitle' | 'karaoke_explain';
    creditCost: number;
    reason: QuotaFallbackReason;
    action: (() => void) | null;
    retryByokAction?: (() => void) | null;
  }>({
    open: false,
    feature: 'cinema_translate',
    creditCost: 1,
    reason: 'no_byok_credit_confirm',
    action: null,
    retryByokAction: null,
  });

  // Live BYOK quota snapshots for cinema_translate (5 packs/cycle) & cinema_summary (10 clips/cycle)
  const [translateByokQuota, setTranslateByokQuota] = useState(() =>
    getByokQuotaStatus('cinema_translate')
  );
  const [summaryByokQuota, setSummaryByokQuota] = useState(() =>
    getByokQuotaStatus('cinema_summary')
  );
  const [isSummarizingClip, setIsSummarizingClip] = useState(false);
  const [summarizeError, setSummarizeError] = useState<string | null>(null);

  const refreshTranslateByokQuota = useCallback(() => {
    setTranslateByokQuota(getByokQuotaStatus('cinema_translate'));
    setSummaryByokQuota(getByokQuotaStatus('cinema_summary'));
  }, []);

  useEffect(() => {
    window.addEventListener('byok_key_updated', refreshTranslateByokQuota);
    window.addEventListener('byok_quota_updated', refreshTranslateByokQuota);
    return () => {
      window.removeEventListener('byok_key_updated', refreshTranslateByokQuota);
      window.removeEventListener('byok_quota_updated', refreshTranslateByokQuota);
    };
  }, [refreshTranslateByokQuota]);

  // Player refs
  const ytContainerId = useMemo(
    () => `cinema-yt-player-${Math.random().toString(36).slice(2, 9)}`,
    []
  );
  const ytPlayerRef = useRef<any>(null);
  const htmlVideoRef = useRef<HTMLVideoElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastPausedLineIdRef = useRef<string | null>(null);
  const activeLineElRef = useRef<HTMLDivElement | null>(null);
  const lastHistorySaveRef = useRef<number>(0);

  // High-precision monotonic clock interpolation refs (eliminates YouTube ~250ms stepping & freezes instantly on pause)
  const clockAnchorVideoSecRef = useRef<number>(initialSession.resumeTimeSec || 0);
  const clockAnchorPerfMsRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() : Date.now()
  );
  const lastRawYtSecRef = useRef<number>(initialSession.resumeTimeSec || 0);
  const lastEmittedTimeRef = useRef<number>(initialSession.resumeTimeSec || 0);
  const playbackRateRef = useRef<number>(1);
  const wasPlayingRef = useRef<boolean>(false);

  const resetClockAnchor = useCallback((sec: number) => {
    const safeSec = Math.max(0, Number.isFinite(sec) ? sec : 0);
    clockAnchorVideoSecRef.current = safeSec;
    clockAnchorPerfMsRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    lastRawYtSecRef.current = safeSec;
    lastEmittedTimeRef.current = safeSec;
  }, []);

  // Sync external session updates
  useEffect(() => {
    setSession(initialSession);
  }, [initialSession]);

  // Load bookmarks
  useEffect(() => {
    loadCinemaBookmarks().then((all) => {
      setBookmarks(all.filter((b) => b.videoKey === session.videoKey));
    });
  }, [session.videoKey]);

  // All translated lines across cached chunks, sorted by startSec
  const allCachedLines = useMemo(() => {
    const out: CinemaLine[] = [];
    const sortedChunkIndices = Object.keys(session.chunks)
      .map(Number)
      .sort((a, b) => a - b);
    for (const idx of sortedChunkIndices) {
      const ch = session.chunks[idx];
      if (ch && Array.isArray(ch.lines)) {
        out.push(...ch.lines);
      }
    }
    return out.sort((a, b) => a.startSec - b.startSec);
  }, [session.chunks]);

  // All raw caption lines across the entire video (YouTube CC or imported SRT)
  const allRawSubtitleLines = useMemo(() => {
    const out: CinemaRawCaptionLine[] = [];
    const rawMap = session.rawCaptionsByChunk || {};
    for (const idx of Object.keys(rawMap).map(Number).sort((a, b) => a - b)) {
      const arr = rawMap[idx];
      if (Array.isArray(arr)) out.push(...arr);
    }
    return out.sort((a, b) => a.startSec - b.startSec);
  }, [session.rawCaptionsByChunk]);

  // Unified full-video lines: merges translated/manual lines with any remaining untranslated raw captions seamlessly (no 5-min split!)
  const unifiedLines = useMemo<CinemaLine[]>(() => {
    const normKey = (t: string) => t.toLowerCase().replace(/[\s\p{P}]+/gu, '').trim();

    // First deduplicate cached lines themselves (prefer translated/reading-bearing entries when timestamps collide)
    const dedupedCached: CinemaLine[] = [];
    for (const cl of allCachedLines) {
      const k = normKey(cl.text);
      const dupIdx = dedupedCached.findIndex(
        (existing) =>
          Math.abs(existing.startSec - cl.startSec) <= 0.65 &&
          (normKey(existing.text) === k || !existing.thaiTranslation?.trim() || !cl.thaiTranslation?.trim())
      );
      if (dupIdx >= 0) {
        const existing = dedupedCached[dupIdx];
        const existingScore =
          (existing.thaiTranslation?.trim() ? 2 : 0) +
          ((existing.reading || existing.pinyin)?.trim() ? 1 : 0);
        const incomingScore =
          (cl.thaiTranslation?.trim() ? 2 : 0) + ((cl.reading || cl.pinyin)?.trim() ? 1 : 0);
        if (incomingScore > existingScore) {
          dedupedCached[dupIdx] = cl;
        }
      } else {
        dedupedCached.push(cl);
      }
    }

    const cachedByKey = new Map<string, CinemaLine>();
    for (const cl of dedupedCached) {
      const k = normKey(cl.text);
      if (k && !cachedByKey.has(k)) cachedByKey.set(k, cl);
    }

    const merged: CinemaLine[] = [...dedupedCached];
    const usedKeys = new Set(
      dedupedCached.map((l) => `${Math.round(l.startSec * 2)}_${normKey(l.text)}`)
    );
    const usedTextKeys = new Set(dedupedCached.map((l) => normKey(l.text)));

    for (let i = 0; i < allRawSubtitleLines.length; i++) {
      const raw = allRawSubtitleLines[i];
      const tk = normKey(raw.text);
      const exactKey = `${Math.round(raw.startSec * 2)}_${tk}`;
      const hasNearbyCached = dedupedCached.some(
        (cl) => Math.abs(cl.startSec - raw.startSec) <= 0.65
      );
      if (
        usedKeys.has(exactKey) ||
        (tk && usedTextKeys.has(tk) && cachedByKey.has(tk)) ||
        hasNearbyCached
      ) {
        continue;
      }
      usedKeys.add(exactKey);
      merged.push({
        id: `raw_${i}_${Math.round(raw.startSec * 10)}`,
        index: merged.length,
        startSec: raw.startSec,
        endSec: raw.endSec,
        speaker: raw.speaker,
        text: raw.text,
        thaiTranslation: '',
      });
    }

    return merged
      .sort((a, b) => a.startSec - b.startSec)
      .map((l, idx) => ({ ...l, index: idx }));
  }, [allCachedLines, allRawSubtitleLines]);

  // Karaoke-style complete translation & reading gap detection across the clip
  const cinemaTranslationAnalysis = useMemo(() => {
    const meaningfulLines = unifiedLines.filter((l) => isMeaningfulLyricLine(l.text));
    const hasNonDash = (v?: string) => {
      const s = String(v || '').trim();
      return s.length > 0 && !/^[-–—.…\s]+$/.test(s);
    };

    const hasAnyThai = meaningfulLines.some((l) => hasNonDash(l.thaiTranslation));
    const hasThaiScriptReading = meaningfulLines.some((l) =>
      /[\u0E00-\u0E7F]/.test(String(l.reading || ''))
    );
    const hasAnyReading = meaningfulLines.some((l) => hasNonDash(l.reading || l.pinyin));
    const requiresReading =
      hasAnyReading || (session.language !== 'th' && (hasAnyThai || session.language !== 'en'));

    const incompleteItems: Array<{
      line: CinemaLine;
      idx: number;
      missingThai: boolean;
      missingReading: boolean;
    }> = [];
    const incompleteById = new Map<string, { missingThai: boolean; missingReading: boolean }>();

    unifiedLines.forEach((line, idx) => {
      if (!isMeaningfulLyricLine(line.text)) return;
      const missingThai = !hasNonDash(line.thaiTranslation);
      const rawReading = String(line.reading || line.pinyin || '').trim();
      const readingIsUnconvertedLatinCopy =
        hasThaiScriptReading &&
        session.language === 'en' &&
        rawReading.toLowerCase() === line.text.trim().toLowerCase();
      const missingReading =
        requiresReading && (!hasNonDash(rawReading) || readingIsUnconvertedLatinCopy);

      if (missingThai || missingReading) {
        const info = { missingThai, missingReading };
        incompleteItems.push({ line, idx, ...info });
        incompleteById.set(line.id, info);
      }
    });

    const missingThaiOnlyLines = incompleteItems
      .filter((item) => item.missingThai)
      .map((item) => item.line);
    const allIncompleteLines = incompleteItems.map((item) => item.line);
    const translatedCount = meaningfulLines.length - missingThaiOnlyLines.length;
    const isComplete =
      meaningfulLines.length > 0 && incompleteItems.length === 0 && translatedCount > 0;

    return {
      meaningfulCount: meaningfulLines.length,
      translatedCount,
      hasAnyThai,
      incompleteItems,
      incompleteById,
      allIncompleteLines,
      missingThaiOnlyLines,
      isComplete,
    };
  }, [unifiedLines, session.language]);

  const untranslatedLines = cinemaTranslationAnalysis.allIncompleteLines;

  const packSummary = useMemo(
    () => summarizeSubtitlePackCost(untranslatedLines),
    [untranslatedLines]
  );

  const translatedLineCount = cinemaTranslationAnalysis.translatedCount;

  // Show 5-minute segment switcher ONLY for local MP4 OR YouTube videos without native CC/manual subs
  // that use AI chunk transcription. YouTube with CC/manual subs stays seamless without 5-min chunks.
  const hasManualOrSrtSubs = useMemo(() => {
    if (allRawSubtitleLines.length > 0) return true;
    return Object.values(session.chunks).some(
      (ch) =>
        ch &&
        ch.lines.length > 0 &&
        ch.sourceMethod !== 'mp4_transcribe' &&
        ch.sourceMethod !== 'gemini_youtube'
    );
  }, [allRawSubtitleLines.length, session.chunks]);

  const showMp4AudioChunkBar = session.sourceType === 'local_mp4' && !hasManualOrSrtSubs;
  const showYouTubeAiFallbackChunkBar =
    session.sourceType === 'youtube' && Boolean(session.videoId) && !hasManualOrSrtSubs;
  const isChunkedAiAudioMode = showMp4AudioChunkBar || showYouTubeAiFallbackChunkBar;

  // All key expressions across cached chunks
  const allKeyExpressions = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<CinemaChunkData['keyExpressions'][number] & { chunkIndex: number }> = [];
    for (const idx of Object.keys(session.chunks).map(Number).sort((a, b) => a - b)) {
      const ch = session.chunks[idx];
      for (const expr of ch?.keyExpressions || []) {
        const key = expr.expression.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ ...expr, chunkIndex: idx });
        }
      }
    }
    return out;
  }, [session.chunks]);

  // SRS words from the user's notebook that appear in this clip
  const savedWordsInClip = useMemo(
    () => findSavedSrsWordsInClip(unifiedLines, session.language, srsEntries),
    [unifiedLines, session.language, srsEntries]
  );

  // Current 5-min chunk based on playback position (used only for MP4 AI audio transcription)
  const currentPlayingChunkIdx = useMemo(
    () =>
      Math.max(
        0,
        Math.min(
          session.totalChunks - 1,
          Math.floor(currentTimeSec / CINEMA_CHUNK_DURATION_SEC)
        )
      ),
    [currentTimeSec, session.totalChunks]
  );

  useEffect(() => {
    if (isChunkedAiAudioMode && isPlaying && currentPlayingChunkIdx !== selectedChunkIdx) {
      setSelectedChunkIdx(currentPlayingChunkIdx);
    }
  }, [isChunkedAiAudioMode, currentPlayingChunkIdx, isPlaying]);

  const activeChunk = session.chunks[selectedChunkIdx] || null;
  const displayLines = isChunkedAiAudioMode ? (activeChunk?.lines || []) : unifiedLines;

  const activeLine = useMemo(() => {
    const list = displayLines.length > 0 ? displayLines : unifiedLines;
    for (let i = list.length - 1; i >= 0; i--) {
      if (currentTimeSec >= list[i].startSec - 0.15 && currentTimeSec <= list[i].endSec + 0.35) {
        return list[i];
      }
    }
    return null;
  }, [displayLines, unifiedLines, currentTimeSec]);

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    };
  }, []);

  // Center the active line strictly inside the dialogue pane (never scrolls outer page) — exact Karaoke behavior
  const centerLineInDialogue = useCallback(
    (lineId: string, behavior: ScrollBehavior = 'smooth') => {
      const el = lineElRefs.current[lineId];
      const container = dialogueScrollRef.current;
      if (!el || !container) return;
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const elTopInScroll = elRect.top - containerRect.top + container.scrollTop;
      const targetTop = elTopInScroll - (container.clientHeight - el.clientHeight) / 2;
      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior,
      });
    },
    []
  );

  useEffect(() => {
    if (
      activeTab !== 'dialogue' ||
      scrollMode !== 'auto' ||
      userScrolling ||
      !activeLine ||
      editingLineId !== null ||
      editingTimeLineId !== null
    ) {
      return;
    }
    centerLineInDialogue(activeLine.id, 'smooth');
  }, [
    activeLine?.id,
    activeTab,
    scrollMode,
    userScrolling,
    editingLineId,
    editingTimeLineId,
    centerLineInDialogue,
  ]);

  const handleManualDialogueScroll = () => {
    if (scrollMode === 'free') return;
    setUserScrolling(true);
    if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    userScrollTimerRef.current = setTimeout(() => {
      setUserScrolling(false);
    }, 3800);
  };

  const scrollBackToActiveDialogue = (switchToAuto = false) => {
    if (switchToAuto) setScrollMode('auto');
    setUserScrolling(false);
    if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    if (activeLine) {
      centerLineInDialogue(activeLine.id, 'smooth');
    }
  };

  // Unified Player Control Helpers
  const seekTo = useCallback(
    (sec: number, autoPlay = false, preserveSegmentStop = false) => {
      const clamped = Math.max(0, Math.min(session.durationSec || 7200, sec));
      if (!preserveSegmentStop) {
        segmentStopRef.current = null;
      }
      resetClockAnchor(clamped);
      setCurrentTimeSec(clamped);
      lastPausedLineIdRef.current = null;
      if (session.sourceType === 'youtube' && ytPlayerRef.current?.seekTo) {
        ytPlayerRef.current.seekTo(clamped, true);
        if (autoPlay) ytPlayerRef.current.playVideo?.();
      } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
        htmlVideoRef.current.currentTime = clamped;
        if (autoPlay) htmlVideoRef.current.play().catch(() => {});
      }
    },
    [session.sourceType, session.durationSec, resetClockAnchor]
  );

  const getPreciseTimeSec = useCallback((): number => {
    if (session.sourceType === 'youtube' && ytPlayerRef.current?.getCurrentTime) {
      if (wasPlayingRef.current) {
        return lastEmittedTimeRef.current;
      }
      const t = Number(ytPlayerRef.current.getCurrentTime());
      if (Number.isFinite(t) && t >= 0) return t;
    } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
      const t = Number(htmlVideoRef.current.currentTime);
      if (Number.isFinite(t) && t >= 0) return t;
    }
    return lastEmittedTimeRef.current || currentTimeSec;
  }, [session.sourceType, currentTimeSec]);

  const togglePlayPause = useCallback(() => {
    segmentStopRef.current = null;
    if (session.sourceType === 'youtube' && ytPlayerRef.current) {
      const state = ytPlayerRef.current.getPlayerState?.();
      if (state === 1) ytPlayerRef.current.pauseVideo?.();
      else ytPlayerRef.current.playVideo?.();
    } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
      if (htmlVideoRef.current.paused) htmlVideoRef.current.play().catch(() => {});
      else htmlVideoRef.current.pause();
    }
  }, [session.sourceType]);

  const pausePlayback = useCallback(() => {
    if (session.sourceType === 'youtube' && ytPlayerRef.current) {
      ytPlayerRef.current.pauseVideo?.();
    } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
      htmlVideoRef.current.pause();
    }
  }, [session.sourceType]);

  const applyPlaybackRate = useCallback(
    (rate: number) => {
      const safeRate = rate > 0 ? rate : 1;
      resetClockAnchor(lastEmittedTimeRef.current);
      playbackRateRef.current = safeRate;
      setPlaybackRate(safeRate);
      if (session.sourceType === 'youtube' && ytPlayerRef.current?.setPlaybackRate) {
        ytPlayerRef.current.setPlaybackRate(safeRate);
      } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
        htmlVideoRef.current.playbackRate = safeRate;
      }
    },
    [session.sourceType, resetClockAnchor]
  );

  // Precision segment playback for Dictation, Cloze, and Guided Shadowing
  const playLineSegment = useCallback(
    (
      startSec: number,
      endSec: number,
      rateOverride?: number,
      onEnded?: () => void
    ) => {
      const targetStart = Math.max(0, startSec - 0.08);
      const targetEnd = Math.max(targetStart + 0.6, endSec + 0.15);
      const prevRate = playbackRate;
      if (typeof rateOverride === 'number' && rateOverride > 0) {
        applyPlaybackRate(rateOverride);
      }
      segmentStopRef.current = {
        startSec: targetStart,
        endSec: targetEnd,
        armedAt: Date.now(),
        seenInsideWindow: false,
        restoreRate:
          typeof rateOverride === 'number' && rateOverride !== prevRate ? prevRate : undefined,
        onEnded,
      };
      setLoopLineId(null);
      seekTo(targetStart, true, true);
    },
    [applyPlaybackRate, playbackRate, seekTo]
  );

  // Initialize YouTube IFrame Player when sourceType === 'youtube'
  useEffect(() => {
    if (session.sourceType !== 'youtube' || !session.videoId) return;
    let destroyed = false;

    loadYouTubeIframeApi().then(() => {
      if (destroyed) return;
      const YT = (window as any).YT;
      if (!YT?.Player) return;
      try {
        ytPlayerRef.current = new YT.Player(ytContainerId, {
          videoId: session.videoId,
          playerVars: {
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            cc_load_policy: 0,
            start: Math.floor(session.resumeTimeSec || 0),
          },
          events: {
            onReady: (ev: any) => {
              if (destroyed) return;
              const realDur = Number(ev.target.getDuration?.() || 0);
              if (realDur > 20 && Math.abs(realDur - session.durationSec) > 10) {
                const nextTotal = Math.max(1, Math.ceil(realDur / CINEMA_CHUNK_DURATION_SEC));
                setSession((prev) => ({
                  ...prev,
                  durationSec: Math.round(realDur),
                  totalChunks: Math.max(prev.totalChunks, nextTotal),
                }));
              }
            },
            onStateChange: (ev: any) => {
              if (destroyed) return;
              const playing = ev.data === 1;
              setIsPlaying(playing);
              wasPlayingRef.current = playing;
              try {
                const rawSec = Number(ev.target.getCurrentTime?.());
                if (Number.isFinite(rawSec) && rawSec >= 0) {
                  // When pausing, avoid tiny backwards visual jump if rawSec is within 0.25s of last emitted time
                  const frozenSec =
                    !playing && Math.abs(rawSec - lastEmittedTimeRef.current) < 0.25
                      ? lastEmittedTimeRef.current
                      : rawSec;
                  resetClockAnchor(frozenSec);
                  setCurrentTimeSec(frozenSec);
                }
              } catch {}
            },
          },
        });
      } catch {}
    });

    return () => {
      destroyed = true;
      try {
        ytPlayerRef.current?.destroy?.();
      } catch {}
      ytPlayerRef.current = null;
    };
  }, [session.sourceType, session.videoId, ytContainerId, resetClockAnchor]);

  // 60fps Smooth Monotonic Sync Loop + Auto-Pause + Loop Line + A-B Loop + Periodic Resume History Save
  useEffect(() => {
    const tick = () => {
      const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let t = lastEmittedTimeRef.current;
      let playingNow = wasPlayingRef.current;

      if (session.sourceType === 'youtube' && ytPlayerRef.current?.getCurrentTime) {
        const rawYt = Number(ytPlayerRef.current.getCurrentTime());
        const ytState = ytPlayerRef.current.getPlayerState?.();
        playingNow = ytState === 1;

        if (Number.isFinite(rawYt) && rawYt >= 0) {
          if (!playingNow) {
            // Video paused/buffering -> freeze immediately (only snap if user scrubbed slider while paused)
            if (wasPlayingRef.current) {
              const frozen =
                Math.abs(rawYt - lastEmittedTimeRef.current) < 0.25
                  ? lastEmittedTimeRef.current
                  : rawYt;
              resetClockAnchor(frozen);
              t = frozen;
            } else if (Math.abs(rawYt - lastRawYtSecRef.current) > 0.08) {
              resetClockAnchor(rawYt);
              t = rawYt;
            } else {
              t = lastEmittedTimeRef.current;
            }
          } else {
            // Playing -> smooth 60fps monotonic extrapolation between YouTube's stepped ~250ms ticks
            if (!wasPlayingRef.current) {
              const resumeBase =
                Math.abs(rawYt - lastEmittedTimeRef.current) < 0.25
                  ? lastEmittedTimeRef.current
                  : rawYt;
              clockAnchorVideoSecRef.current = resumeBase;
              clockAnchorPerfMsRef.current = perfNow;
              lastRawYtSecRef.current = rawYt;
              lastEmittedTimeRef.current = resumeBase;
              t = resumeBase;
            } else {
              const rate = playbackRateRef.current || 1;
              const elapsedSec = Math.max(0, (perfNow - clockAnchorPerfMsRef.current) / 1000);
              const predicted = clockAnchorVideoSecRef.current + elapsedSec * rate;
              const ytTicked = Math.abs(rawYt - lastRawYtSecRef.current) > 0.001;
              const drift = rawYt - predicted;

              if (Math.abs(drift) > 0.45) {
                // Seek or buffer stall -> snap cleanly to YouTube truth
                clockAnchorVideoSecRef.current = rawYt;
                clockAnchorPerfMsRef.current = perfNow;
                lastRawYtSecRef.current = rawYt;
                lastEmittedTimeRef.current = rawYt;
                t = rawYt;
              } else if (ytTicked) {
                // Gently blend forward without EVER moving backwards
                const blended = Math.max(lastEmittedTimeRef.current, predicted + drift * 0.25);
                clockAnchorVideoSecRef.current = blended;
                clockAnchorPerfMsRef.current = perfNow;
                lastRawYtSecRef.current = rawYt;
                lastEmittedTimeRef.current = blended;
                t = blended;
              } else {
                const maxAhead = rawYt + 0.45 * Math.max(1, rate);
                const nextT = Math.max(lastEmittedTimeRef.current, Math.min(predicted, maxAhead));
                lastEmittedTimeRef.current = nextT;
                t = nextT;
              }
            }
          }
        }
        wasPlayingRef.current = playingNow;
      } else if (session.sourceType === 'local_mp4' && htmlVideoRef.current) {
        const videoTime = htmlVideoRef.current.currentTime || 0;
        playingNow = !htmlVideoRef.current.paused;
        wasPlayingRef.current = playingNow;
        lastEmittedTimeRef.current = videoTime;
        t = videoTime;
      }

      setCurrentTimeSec((prev) => (Math.abs(prev - t) > 0.0005 ? t : prev));

      // Handle A-B loop
      if (playingNow && abLoop.a !== null && abLoop.b !== null && abLoop.b > abLoop.a + 0.5) {
        if (t >= abLoop.b) {
          seekTo(abLoop.a, true);
        }
      }

      // Handle Practice Lab precision segment playback stop
      // Wait until the player actually seeks into the target window (or >1.2s elapsed)
      // so stale YouTube getCurrentTime() values from before seekTo() never abort playback early.
      if (playingNow && segmentStopRef.current) {
        const seg = segmentStopRef.current;
        if (!seg.seenInsideWindow && t >= seg.startSec - 1.0 && t < seg.endSec - 0.05) {
          seg.seenInsideWindow = true;
        }
        const canTriggerEnd = seg.seenInsideWindow || Date.now() - seg.armedAt > 1200;
        if (canTriggerEnd && t >= seg.endSec) {
          segmentStopRef.current = null;
          pausePlayback();
          if (typeof seg.restoreRate === 'number') {
            applyPlaybackRate(seg.restoreRate);
          }
          if (seg.onEnded) {
            seg.onEnded();
          }
        }
      }

      // Handle Single-Line Loop
      if (playingNow && loopLineId) {
        const target = unifiedLines.find((l) => l.id === loopLineId);
        if (target && t >= target.endSec) {
          seekTo(target.startSec, true);
        }
      }

      // Handle Auto-Pause per line
      if (playingNow && autoPausePerLine && !loopLineId && !segmentStopRef.current) {
        const hit = unifiedLines.find(
          (l) => t >= l.endSec - 0.08 && t <= l.endSec + 0.28 && lastPausedLineIdRef.current !== l.id
        );
        if (hit) {
          lastPausedLineIdRef.current = hit.id;
          pausePlayback();
        }
      }

      // Save resume timestamp every 12 seconds while playing
      const now = Date.now();
      if (playingNow && now - lastHistorySaveRef.current > 12_000) {
        lastHistorySaveRef.current = now;
        void recordCinemaHistory({
          videoKey: session.videoKey,
          sourceType: session.sourceType,
          videoId: session.videoId,
          curatedId: session.curatedId,
          title: session.title,
          channel: session.channel,
          language: session.language,
          languageLabel: session.languageLabel,
          category: session.category,
          thumbnailUrl: session.thumbnailUrl,
          durationSec: session.durationSec,
          resumeTimeSec: Math.floor(t),
          lastWatchedAt: now,
          watchCount: 1,
        });
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [
    session.sourceType,
    session.videoKey,
    session.videoId,
    session.curatedId,
    session.title,
    session.channel,
    session.language,
    session.languageLabel,
    session.category,
    session.thumbnailUrl,
    session.durationSec,
    abLoop,
    loopLineId,
    autoPausePerLine,
    unifiedLines,
    seekTo,
    pausePlayback,
    applyPlaybackRate,
  ]);

  // Save final resume timestamp when leaving studio
  const handleBackWithSave = () => {
    pausePlayback();
    void recordCinemaHistory({
      videoKey: session.videoKey,
      sourceType: session.sourceType,
      videoId: session.videoId,
      curatedId: session.curatedId,
      title: session.title,
      channel: session.channel,
      language: session.language,
      languageLabel: session.languageLabel,
      category: session.category,
      thumbnailUrl: session.thumbnailUrl,
      durationSec: session.durationSec,
      resumeTimeSec: Math.floor(currentTimeSec),
      lastWatchedAt: Date.now(),
      watchCount: 1,
    });
    onBack();
  };

  // =========================================================================
  // Unlocking an Uncached 5-Min Chunk (Translate CC/SRT OR Transcribe MP4)
  // =========================================================================

  const applyUnlockedChunk = async (
    chunk: CinemaChunkData,
    manifestEntry?: CinemaCacheManifestEntry
  ) => {
    const prevChunk = session.chunks[chunk.chunkIndex];
    let mergedChunk = chunk;
    if (prevChunk?.lines?.length) {
      const prevWordsByText = new Map<string, CinemaLine['words']>();
      for (const pl of prevChunk.lines) {
        if (pl.words && pl.words.length > 0) {
          prevWordsByText.set(pl.text.trim().toLowerCase(), pl.words);
        }
      }
      if (prevWordsByText.size > 0) {
        mergedChunk = {
          ...chunk,
          lines: chunk.lines.map((l) => {
            const matchedWords = prevWordsByText.get(l.text.trim().toLowerCase());
            return matchedWords ? { ...l, words: matchedWords } : l;
          }),
        };
      }
    }

    if (session.sourceType === 'local_mp4' || prevChunk) {
      await saveLocalMp4ChunkCache(session.videoKey, mergedChunk).catch(() => {});
    }
    const nextChunks = { ...session.chunks, [mergedChunk.chunkIndex]: mergedChunk };
    const nextIndices = Array.from(
      new Set([...session.cachedChunkIndices, mergedChunk.chunkIndex])
    ).sort((a, b) => a - b);
    const nextStatus =
      nextIndices.length >= session.totalChunks ? 'complete' : 'partial';

    const nextSession: CinemaVideoSession = {
      ...session,
      chunks: nextChunks,
      cachedChunkIndices: nextIndices,
      cacheStatus: nextStatus,
      updatedAt: Date.now(),
    };
    setSession(nextSession);
    onSessionUpdated(nextSession, manifestEntry);
    setSelectedChunkIdx(mergedChunk.chunkIndex);
    seekTo(mergedChunk.startSec, false);
  };

  const mergeTranslatedLinesIntoSession = async (
    baseSession: CinemaVideoSession,
    translatedLines: CinemaLine[],
    newKeyExpressions: CinemaChunkData['keyExpressions'],
    sourceMethod: 'youtube_cc' | 'srt_import' | 'script_paste',
    manifestEntry?: CinemaCacheManifestEntry
  ): Promise<CinemaVideoSession> => {
    const normKey = (t: string) => t.toLowerCase().replace(/[\s\p{P}]+/gu, '').trim();
    const prevWordsByText = new Map<string, CinemaLine['words']>();
    for (const ch of Object.values(baseSession.chunks)) {
      for (const pl of ch?.lines || []) {
        if (pl.words && pl.words.length > 0) {
          prevWordsByText.set(normKey(pl.text), pl.words);
        }
      }
    }

    const totalChunksSafe = Math.max(1, baseSession.totalChunks);
    const bucketMap = new Map<number, CinemaLine[]>();
    for (const l of translatedLines) {
      const matchedWords = prevWordsByText.get(normKey(l.text));
      const enriched = matchedWords ? { ...l, words: matchedWords } : l;
      const bIdx = Math.max(
        0,
        Math.min(totalChunksSafe - 1, Math.floor(enriched.startSec / CINEMA_CHUNK_DURATION_SEC))
      );
      if (!bucketMap.has(bIdx)) bucketMap.set(bIdx, []);
      bucketMap.get(bIdx)!.push(enriched);
    }

    const nextChunks: Record<number, CinemaChunkData> = { ...baseSession.chunks };
    const now = Date.now();
    let exprAttached = false;

    for (const [bIdx, incomingLines] of bucketMap.entries()) {
      const existing = nextChunks[bIdx];
      const byKey = new Map<string, CinemaLine>();
      for (const pl of existing?.lines || []) {
        byKey.set(`${Math.round(pl.startSec * 2)}_${normKey(pl.text)}`, pl);
      }
      for (const nl of incomingLines) {
        // Also replace any matching untranslated line that had the same text
        for (const [ek, ev] of byKey.entries()) {
          if (normKey(ev.text) === normKey(nl.text) && !(ev.thaiTranslation || '').trim()) {
            byKey.delete(ek);
          }
        }
        byKey.set(`${Math.round(nl.startSec * 2)}_${normKey(nl.text)}`, nl);
      }
      const mergedLines = Array.from(byKey.values())
        .sort((a, b) => a.startSec - b.startSec)
        .map((l, idx) => ({ ...l, index: idx }));

      const mergedExprs = [...(existing?.keyExpressions || [])];
      if (!exprAttached && newKeyExpressions.length > 0) {
        exprAttached = true;
        const seen = new Set(mergedExprs.map((e) => e.expression.toLowerCase()));
        for (const ke of newKeyExpressions) {
          if (!seen.has(ke.expression.toLowerCase())) {
            seen.add(ke.expression.toLowerCase());
            mergedExprs.push(ke);
          }
        }
      }

      const bStart = bIdx * CINEMA_CHUNK_DURATION_SEC;
      const bEnd = Math.min(Math.max(bStart + 10, baseSession.durationSec || bStart + 300), bStart + CINEMA_CHUNK_DURATION_SEC);
      const updatedChunk: CinemaChunkData = {
        chunkIndex: bIdx,
        startSec: bStart,
        endSec: bEnd,
        lines: mergedLines,
        keyExpressions: mergedExprs.slice(0, 14),
        sourceMethod: existing?.sourceMethod || sourceMethod,
        cachedAt: existing?.cachedAt || now,
        updatedAt: now,
      };
      nextChunks[bIdx] = updatedChunk;
      await saveLocalMp4ChunkCache(baseSession.videoKey, updatedChunk).catch(() => {});
    }

    const nextIndices = Array.from(
      new Set([...baseSession.cachedChunkIndices, ...Object.keys(nextChunks).map(Number)])
    ).sort((a, b) => a - b);

    // Compute live real-time translation coverage across all cached + remaining raw lines
    const allMergedLines: CinemaLine[] = [];
    for (const idx of nextIndices) {
      const ch = nextChunks[idx];
      if (ch?.lines?.length) allMergedLines.push(...ch.lines);
    }
    const hasNonDash = (v?: string) => {
      const s = String(v || '').trim();
      return s.length > 0 && !/^[-–—.…\s]+$/.test(s);
    };
    const translatedKeys = new Set(
      allMergedLines
        .filter((l) => hasNonDash(l.thaiTranslation))
        .map((l) => `${Math.round((l.startSec || 0) * 2)}_${normKey(l.text)}`)
    );
    const remainingRawCount = Object.values(baseSession.rawCaptionsByChunk || {})
      .flat()
      .filter((r) => {
        if (!isMeaningfulLyricLine(r.text)) return false;
        const rk = `${Math.round((r.startSec || 0) * 2)}_${normKey(r.text)}`;
        return !translatedKeys.has(rk);
      }).length;
    const meaningfulCachedLines = allMergedLines.filter((l) => isMeaningfulLyricLine(l.text));
    const translatedCachedCount = meaningfulCachedLines.filter((l) =>
      hasNonDash(l.thaiTranslation)
    ).length;
    const totalMeaningfulCount = meaningfulCachedLines.length + remainingRawCount;
    const isAllTranslated =
      totalMeaningfulCount > 0 &&
      remainingRawCount === 0 &&
      translatedCachedCount >= meaningfulCachedLines.length;
    const nextCacheStatus: CinemaVideoSession['cacheStatus'] =
      isAllTranslated || nextIndices.length >= totalChunksSafe
        ? 'complete'
        : nextIndices.length > 0
        ? 'partial'
        : 'uncached';

    const nextSession: CinemaVideoSession = {
      ...baseSession,
      chunks: nextChunks,
      cachedChunkIndices: nextIndices,
      cacheStatus: nextCacheStatus,
      hasCaptions: true,
      hasPersonalOverride: isCommunityPublished ? true : baseSession.hasPersonalOverride,
      updatedAt: now,
    };

    const manifestStatus: 'complete' | 'partial' =
      nextCacheStatus === 'complete' ? 'complete' : 'partial';

    let liveManifestEntry: CinemaCacheManifestEntry | undefined = manifestEntry
      ? {
          ...manifestEntry,
          cachedChunkIndices: nextIndices,
          totalChunks: totalChunksSafe,
          translatedLineCount: translatedCachedCount,
          totalLineCount: totalMeaningfulCount,
          status: manifestStatus,
          updatedAt: now,
        }
      : {
          videoKey: baseSession.videoKey,
          videoId: baseSession.videoId,
          curatedId: baseSession.curatedId,
          title: baseSession.title,
          channel: baseSession.channel,
          language: baseSession.language,
          durationSec: baseSession.durationSec,
          cachedChunkIndices: nextIndices,
          totalChunks: totalChunksSafe,
          translatedLineCount: translatedCachedCount,
          totalLineCount: totalMeaningfulCount,
          status: manifestStatus,
          updatedAt: now,
        };

    // Route persistence strictly:
    // - Published Community clips save user's session to their cloud personal override (users/{uid}/cinema_overrides/{videoKey})
    //   and NEVER mutate Community until the user explicitly clicks "อัปเดตคำแปลลงชุมชน" (AI-only) or Creator clicks "อัปเดตเนื้อหาลงชุมชน".
    // - Unpublished YouTube clips cache to global cinema_videos when fully translated (not published to cinema_community).
    if (baseSession.sourceType === 'youtube') {
      if (isCommunityPublished) {
        await savePersonalCinemaOverride({
          videoKey: baseSession.videoKey,
          videoId: baseSession.videoId,
          curatedId: baseSession.curatedId,
          title: baseSession.title,
          channel: baseSession.channel,
          language: baseSession.language,
          languageLabel: baseSession.languageLabel,
          category: baseSession.category,
          thumbnailUrl: baseSession.thumbnailUrl,
          durationSec: baseSession.durationSec,
          totalChunks: totalChunksSafe,
          chunks: nextChunks,
        }).catch(() => {});
        liveManifestEntry = undefined;
      } else if (isAllTranslated && isCreatorOrAdmin) {
        try {
          const persisted = await saveCinemaEditedChunks({
            videoKey: baseSession.videoKey,
            videoId: baseSession.videoId,
            curatedId: baseSession.curatedId,
            title: baseSession.title,
            channel: baseSession.channel,
            language: baseSession.language,
            languageLabel: baseSession.languageLabel,
            category: baseSession.category,
            thumbnailUrl: baseSession.thumbnailUrl,
            durationSec: baseSession.durationSec,
            totalChunks: totalChunksSafe,
            chunks: Object.values(nextChunks),
            translatedLineCount: translatedCachedCount,
            totalLineCount: totalMeaningfulCount,
            isAllTranslated: true,
          });
          if (persisted?.manifestEntry) {
            liveManifestEntry = persisted.manifestEntry;
          }
        } catch {
          // Non-fatal: local IndexedDB & session state already updated
        }
      }
    }

    setSession(nextSession);
    onSessionUpdated(nextSession, liveManifestEntry);
    return nextSession;
  };

  const persistEditedLineList = async (
    editedLines: CinemaLine[],
    options?: {
      switchToDialogue?: boolean;
      noticeText?: string;
      baseSession?: CinemaVideoSession;
    }
  ): Promise<CinemaVideoSession> => {
    const base = options?.baseSession || session;
    const now = Date.now();
    const totalChunksSafe = Math.max(1, base.totalChunks);

    // Sort chronologically & normalize non-overlapping endSec cleanly
    const sorted = [...editedLines]
      .sort((a, b) => (a.startSec || 0) - (b.startSec || 0))
      .map((l, idx, arr) => {
        const startSec = Math.max(0, Math.round((l.startSec || 0) * 100) / 100);
        const nextLine = arr[idx + 1];
        let endSec =
          typeof l.endSec === 'number' && Number.isFinite(l.endSec) && l.endSec > startSec + 0.25
            ? Math.round(l.endSec * 100) / 100
            : Math.round((startSec + 3.2) * 100) / 100;
        if (nextLine && typeof nextLine.startSec === 'number') {
          const nextStart = Math.max(0, nextLine.startSec);
          if (endSec > nextStart - 0.05) {
            endSec = Math.max(
              Math.round((startSec + 0.45) * 100) / 100,
              Math.round((nextStart - 0.05) * 100) / 100
            );
          }
        }
        return {
          ...l,
          startSec,
          endSec,
        };
      });

    const nextChunks: Record<number, CinemaChunkData> = {};

    // Distribute full-video edited lines into time buckets seamlessly
    for (const l of sorted) {
      const bIdx = Math.max(
        0,
        Math.min(totalChunksSafe - 1, Math.floor((l.startSec || 0) / CINEMA_CHUNK_DURATION_SEC))
      );
      if (!nextChunks[bIdx]) {
        const existing = base.chunks[bIdx];
        const bStart = bIdx * CINEMA_CHUNK_DURATION_SEC;
        const bEnd = Math.min(
          Math.max(bStart + 10, base.durationSec || bStart + 300),
          bStart + CINEMA_CHUNK_DURATION_SEC
        );
        nextChunks[bIdx] = {
          chunkIndex: bIdx,
          startSec: bStart,
          endSec: bEnd,
          lines: [],
          keyExpressions: existing?.keyExpressions || [],
          sourceMethod: existing?.sourceMethod || 'script_paste',
          cachedAt: existing?.cachedAt || now,
          updatedAt: now,
        };
      }
      nextChunks[bIdx].lines.push(l);
    }

    for (const ch of Object.values(nextChunks)) {
      ch.lines = ch.lines
        .sort((a, b) => a.startSec - b.startSec)
        .map((l, idx) => ({ ...l, index: idx }));
      await saveLocalMp4ChunkCache(base.videoKey, ch).catch(() => {});
    }

    const nextIndices = Object.keys(nextChunks).map(Number).sort((a, b) => a - b);

    // Compute accurate real-time translation status across all meaningful lines
    const hasNonDash = (v?: string) => {
      const s = String(v || '').trim();
      return s.length > 0 && !/^[-–—.…\s]+$/.test(s);
    };
    const meaningfulSorted = sorted.filter((l) => isMeaningfulLyricLine(l.text));
    const translatedSortedCount = meaningfulSorted.filter((l) =>
      hasNonDash(l.thaiTranslation)
    ).length;
    const isAllTranslated =
      meaningfulSorted.length > 0 && translatedSortedCount >= meaningfulSorted.length;
    const nextCacheStatus: CinemaVideoSession['cacheStatus'] =
      isAllTranslated || nextIndices.length >= totalChunksSafe
        ? 'complete'
        : nextIndices.length > 0
        ? 'partial'
        : 'uncached';

    // Clear rawCaptionsByChunk so deleted, edited, or translated lines NEVER resurrect duplicate raw lines
    const nextSession: CinemaVideoSession = {
      ...base,
      chunks: nextChunks,
      rawCaptionsByChunk: {},
      cachedChunkIndices: nextIndices,
      cacheStatus: nextCacheStatus,
      hasCaptions: sorted.length > 0,
      hasPersonalOverride:
        base.sourceType === 'youtube' ? true : base.hasPersonalOverride,
      updatedAt: now,
    };

    const manifestStatus: 'complete' | 'partial' =
      nextCacheStatus === 'complete' ? 'complete' : 'partial';

    let liveManifestEntry: CinemaCacheManifestEntry | undefined =
      !isCommunityPublished && nextIndices.length > 0
        ? {
            videoKey: base.videoKey,
            videoId: base.videoId,
            curatedId: base.curatedId,
            title: base.title,
            channel: base.channel,
            language: base.language,
            durationSec: base.durationSec,
            cachedChunkIndices: nextIndices,
            totalChunks: totalChunksSafe,
            translatedLineCount: translatedSortedCount,
            totalLineCount: meaningfulSorted.length,
            status: manifestStatus,
            updatedAt: now,
          }
        : undefined;

    // Persist edits cleanly:
    // - Always save user's cloud personal override (users/{uid}/cinema_overrides/{videoKey}) so edits sync across devices!
    // - Only write to global cinema_videos when the clip is NOT yet published to Community (and user is creator/admin);
    //   published Community clips are NEVER mutated by manual edits unless Creator/Admin clicks "อัปเดตเนื้อหาลงชุมชน".
    if (base.sourceType === 'youtube' && Object.keys(nextChunks).length > 0) {
      await savePersonalCinemaOverride({
        videoKey: base.videoKey,
        videoId: base.videoId,
        curatedId: base.curatedId,
        title: base.title,
        channel: base.channel,
        language: base.language,
        languageLabel: base.languageLabel,
        category: base.category,
        thumbnailUrl: base.thumbnailUrl,
        durationSec: base.durationSec,
        totalChunks: totalChunksSafe,
        chunks: nextChunks,
      }).catch(() => {});

      if (!isCommunityPublished && isCreatorOrAdmin) {
        try {
          const persisted = await saveCinemaEditedChunks({
            videoKey: base.videoKey,
            videoId: base.videoId,
            curatedId: base.curatedId,
            title: base.title,
            channel: base.channel,
            language: base.language,
            languageLabel: base.languageLabel,
            category: base.category,
            thumbnailUrl: base.thumbnailUrl,
            durationSec: base.durationSec,
            totalChunks: totalChunksSafe,
            chunks: Object.values(nextChunks),
            translatedLineCount: translatedSortedCount,
            totalLineCount: meaningfulSorted.length,
            isAllTranslated,
          });
          if (persisted?.manifestEntry) {
            liveManifestEntry = persisted.manifestEntry;
          }
        } catch {
          // Non-fatal: cloud personal override & local IndexedDB already persisted
        }
      }
    }

    setSession(nextSession);
    onSessionUpdated(nextSession, liveManifestEntry);
    if (options?.switchToDialogue) {
      setActiveTab('dialogue');
    }
    if (options?.noticeText) {
      setStudioNotice({
        type: 'success',
        text: options.noticeText,
      });
    }
    return nextSession;
  };

  const handleSaveManualEditorLines = async (editedLines: CinemaLine[]): Promise<CinemaVideoSession> => {
    return persistEditedLineList(editedLines, {
      switchToDialogue: true,
      noticeText: `บันทึกบทพูดและเวลาซิงค์ทั้งหมด ${editedLines.length} ท่อนเรียบร้อยแล้ว (ฟรี 0 เครดิต) กดเล่นคลิปเพื่อดูไฮไลต์วิ่งตามเสียงได้เลยครับ`,
    });
  };

  // Translate ONLY the specific target line(s) (single pressed line OR all missing/incomplete lines)
  const handleTranslateSpecificCinemaLines = async (
    targetLines: CinemaLine[],
    baseLinesOverride?: CinemaLine[],
    forcePaidCredits = false
  ) => {
    const cleanTargets = targetLines.filter((l) => (l.text || '').trim().length > 0);
    if (cleanTargets.length === 0) {
      setStudioNotice({
        type: 'info',
        text: 'กรุณาพิมพ์ข้อความบทพูดก่อนกดแปลด้วย AI ครับ',
      });
      return;
    }

    // Group target CinemaLines into safe packs (<= 60 lines and <= 2,500 chars each, preserving exact IDs)
    const linePacks: CinemaLine[][] = [];
    let currentPack: CinemaLine[] = [];
    let currentChars = 0;
    for (const line of cleanTargets) {
      const len = (line.text || '').trim().length;
      if (
        currentPack.length > 0 &&
        (currentPack.length >= 60 || currentChars + len > 2500)
      ) {
        linePacks.push(currentPack);
        currentPack = [];
        currentChars = 0;
      }
      currentPack.push(line);
      currentChars += len;
    }
    if (currentPack.length > 0) linePacks.push(currentPack);

    const packCount = linePacks.length;
    const quota = getByokQuotaStatus('cinema_translate');
    refreshTranslateByokQuota();

    let mode: 'byok_free' | 'paid_credits' = 'paid_credits';
    if (!forcePaidCredits && quota.hasKey && quota.remaining >= packCount) {
      mode = 'byok_free';
    } else if (!forcePaidCredits) {
      setQuotaModal({
        open: true,
        feature: 'cinema_translate',
        creditCost: packCount,
        reason: quota.hasKey ? 'byok_daily_exhausted' : 'no_byok_credit_confirm',
        action: () => void handleTranslateSpecificCinemaLines(cleanTargets, baseLinesOverride, true),
      });
      return;
    } else {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < packCount) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: packCount,
          reason: 'insufficient_credits',
          action: () => void handleTranslateSpecificCinemaLines(cleanTargets, baseLinesOverride, true),
        });
        return;
      }
    }

    const allTargetIds = cleanTargets.map((l) => l.id);
    setTranslatingLineIds((prev) => {
      const next = new Set(prev);
      allTargetIds.forEach((id) => next.add(id));
      return next;
    });
    setUnlockingChunkIdx(0);
    setStudioNotice(null);

    let workingLines: CinemaLine[] = (baseLinesOverride || unifiedLines).map((l) => ({ ...l }));
    let workingSession: CinemaVideoSession = session;
    let completedPacks = 0;
    let translatedCount = 0;

    try {
      for (let pIdx = 0; pIdx < linePacks.length; pIdx++) {
        const pack = linePacks[pIdx];
        setUnlockProgressText(
          packCount === 1 && pack.length === 1
            ? 'กำลังแปลบทพูดท่อนนี้ด้วย AI...'
            : `กำลังแปลเสริมชุดที่ ${pIdx + 1}/${packCount} (${pack.length} ท่อน)...`
        );

        if (mode === 'paid_credits') {
          await deductCredit('cinema_translate');
        }

        const firstChunkIdx = Math.max(
          0,
          Math.floor((pack[0]?.startSec || 0) / CINEMA_CHUNK_DURATION_SEC)
        );
        const rawPack: CinemaRawCaptionLine[] = pack.map((l) => ({
          startSec: l.startSec,
          endSec: l.endSec,
          text: l.text,
          speaker: l.speaker,
        }));

        const res = await translateCinemaChunk({
          videoKey: workingSession.videoKey,
          videoId: workingSession.videoId,
          curatedId: workingSession.curatedId,
          title: workingSession.title,
          channel: workingSession.channel,
          language: workingSession.language,
          languageLabel: workingSession.languageLabel,
          category: workingSession.category,
          thumbnailUrl: workingSession.thumbnailUrl,
          durationSec: workingSession.durationSec,
          totalChunks: workingSession.totalChunks,
          chunkIndex: firstChunkIdx,
          packIndex: pIdx,
          packMode: true,
          rawLines: rawPack,
          sourceMethod: 'script_paste',
          useByokQuota: mode === 'byok_free',
          skipGlobalCache: true,
        });

        if (mode === 'byok_free' && !res.cached && !res.byokUsage) {
          await consumeByokFreeQuota('cinema_translate');
        }

        const returnedLines = res.lines || res.chunk?.lines || [];
        const patchById = new Map<string, CinemaLine>();
        pack.forEach((orig, idx) => {
          const tr = returnedLines[idx];
          if (!tr) return;
          patchById.set(orig.id, {
            ...orig,
            text: orig.text.trim() ? orig.text : tr.text,
            reading: tr.reading || tr.pinyin || orig.reading,
            pinyin: tr.pinyin || orig.pinyin,
            thaiTranslation: tr.thaiTranslation || orig.thaiTranslation,
            slangNote: tr.slangNote || orig.slangNote,
            aiProof: tr.aiProof || orig.aiProof,
          });
        });

        workingLines = workingLines.map((l) => patchById.get(l.id) || l);
        workingSession = await persistEditedLineList(workingLines, {
          baseSession: workingSession,
        });
        completedPacks += 1;
        translatedCount += patchById.size;
        refreshTranslateByokQuota();
      }

      setStudioNotice({
        type: 'success',
        text:
          cleanTargets.length === 1
            ? 'แปลบทพูดและเติมคำอ่านสำหรับท่อนนี้เรียบร้อยแล้วครับ'
            : `แปลเสริมและเติมคำอ่านสำเร็จ ${translatedCount} ท่อนเรียบร้อยแล้วครับ`,
      });
    } catch (err: any) {
      if (mode === 'paid_credits') void loadUserSubscription(true);
      refreshTranslateByokQuota();
      const remainingLines = linePacks.slice(completedPacks).flat();
      const remainingCost = Math.max(1, linePacks.length - completedPacks);

      if (err?.insufficientCredits || err?.status === 402) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: remainingCost,
          reason: 'insufficient_credits',
          action: () => void handleTranslateSpecificCinemaLines(remainingLines, workingLines, true),
        });
      } else if (
        mode === 'byok_free' &&
        (err?.byokDailyExhausted || err?.byokQuotaExhausted || err?.byokInvalidKey)
      ) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: remainingCost,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () => void handleTranslateSpecificCinemaLines(remainingLines, workingLines, true),
        });
      } else {
        setStudioNotice({
          type: 'error',
          text: err?.message || 'ไม่สามารถแปลท่อนบทพูดได้ กรุณาลองใหม่อีกครั้งครับ',
        });
      }
    } finally {
      setTranslatingLineIds((prev) => {
        const next = new Set(prev);
        allTargetIds.forEach((id) => next.delete(id));
        return next;
      });
      setUnlockingChunkIdx(null);
      setUnlockProgressText(null);
    }
  };

  const handleQuickUpdateLineTime = async (lineId: string, newStartSec: number) => {
    const clampedStart = Math.max(0, Math.round(newStartSec * 100) / 100);
    const nextLines = unifiedLines.map((l) => {
      if (l.id !== lineId) return l;
      const delta = clampedStart - l.startSec;
      const shiftedWords = l.words?.map((wt) => ({
        ...wt,
        startSec: Math.max(0, Math.round((wt.startSec + delta) * 100) / 100),
        endSec: Math.max(0.05, Math.round((wt.endSec + delta) * 100) / 100),
      }));
      const nextEnd = Math.max(
        Math.round((clampedStart + 0.5) * 100) / 100,
        Math.round((l.endSec + delta) * 100) / 100
      );
      return {
        ...l,
        startSec: clampedStart,
        endSec: nextEnd,
        words: shiftedWords,
      };
    });
    await persistEditedLineList(nextLines);
  };

  const openQuickTimeEditorForLine = (line: CinemaLine) => {
    if (editingTimeLineId === line.id) {
      setEditingTimeLineId(null);
      return;
    }
    setEditingLineId(null);
    setEditingTimeLineId(line.id);
    setEditingTimeValue(formatKaraokeTimestamp(line.startSec, true));
    setEditingTimeError(null);
  };

  const applyQuickTimeInputForLine = (lineId: string) => {
    const parsed = parseKaraokeTimestampInput(editingTimeValue);
    if (parsed === null) {
      setEditingTimeError('กรุณาใส่เวลาแบบ mm:ss หรือ mm:ss.d เช่น 01:24.5');
      return;
    }
    setEditingTimeError(null);
    setEditingTimeLineId(null);
    void handleQuickUpdateLineTime(lineId, parsed);
  };

  const openInlineLineEditor = (line: CinemaLine) => {
    if (editingLineId === line.id) {
      setEditingLineId(null);
      return;
    }
    setEditingTimeLineId(null);
    setEditingLineId(line.id);
    setEditingLineDraft({
      text: line.text || '',
      reading: line.reading || line.pinyin || '',
      thaiTranslation: line.thaiTranslation || '',
    });
  };

  const handleSaveInlineLineEdit = async (lineId: string, alsoTranslateAi = false) => {
    const trimmedText = editingLineDraft.text.trim();
    if (!trimmedText) {
      setStudioNotice({
        type: 'error',
        text: 'กรุณาพิมพ์ข้อความบทพูดก่อนบันทึก หรือกดปุ่มลบหากต้องการนำท่อนนี้ออกครับ',
      });
      return;
    }

    const trimmedReading = editingLineDraft.reading.trim();
    const trimmedThai = editingLineDraft.thaiTranslation.trim();
    let updatedTarget: CinemaLine | null = null;

    const nextLines = unifiedLines.map((l) => {
      if (l.id !== lineId) return l;
      const textChanged = l.text.trim() !== trimmedText;
      const nextLine: CinemaLine = {
        ...l,
        text: trimmedText,
        reading: trimmedReading || undefined,
        pinyin: session.language === 'zh' ? trimmedReading || undefined : l.pinyin,
        thaiTranslation: trimmedThai,
        // Manual edits invalidate any prior AI translation proof so manual text can never be pushed via AI-only merge
        aiProof: undefined,
        // Clear stale word timings if text was edited so sweep timing recalculates cleanly
        words: textChanged ? undefined : l.words,
      };
      updatedTarget = nextLine;
      return nextLine;
    });

    setEditingLineId(null);
    await persistEditedLineList(nextLines, {
      noticeText: alsoTranslateAi ? undefined : 'บันทึกการแก้ไขบทพูดเรียบร้อยแล้วครับ',
    });

    if (alsoTranslateAi && updatedTarget) {
      void handleTranslateSpecificCinemaLines([updatedTarget], nextLines);
    }
  };

  const handleDeleteDialogueLine = async (lineId: string) => {
    const nextLines = unifiedLines.filter((l) => l.id !== lineId);
    if (editingLineId === lineId) setEditingLineId(null);
    if (editingTimeLineId === lineId) setEditingTimeLineId(null);
    if (loopLineId === lineId) setLoopLineId(null);
    await persistEditedLineList(nextLines, {
      noticeText: 'ลบท่อนบทพูดเรียบร้อยแล้วครับ',
    });
  };

  const handleInsertDialogueLine = async (afterLineId?: string) => {
    const anchor = afterLineId ? unifiedLines.find((l) => l.id === afterLineId) : null;
    const startSec = anchor
      ? Math.round(((anchor.endSec || anchor.startSec + 2.5) + 0.05) * 100) / 100
      : Math.max(0, Math.round(getPreciseTimeSec() * 100) / 100);
    const newLine: CinemaLine = {
      id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      index: unifiedLines.length,
      startSec,
      endSec: Math.round((startSec + 3) * 100) / 100,
      text: '',
      thaiTranslation: '',
    };
    const nextLines = [...unifiedLines, newLine];
    await persistEditedLineList(nextLines);
    setEditingTimeLineId(null);
    setEditingLineId(newLine.id);
    setEditingLineDraft({ text: '', reading: '', thaiTranslation: '' });
    setTimeout(() => centerLineInDialogue(newLine.id, 'smooth'), 60);
  };

  const openEditorAtLine = (lineIdx: number, tab: 'line' | 'word') => {
    setEditingLineId(null);
    setEditingTimeLineId(null);
    setEditorDeepLink((prev) => ({
      focusIndex: lineIdx,
      tab,
      nonce: prev.nonce + 1,
    }));
    setActiveTab('editor');
  };

  const handleSaveAndTranslateEditorLines = async (editedLines: CinemaLine[]) => {
    await handleSaveManualEditorLines(editedLines);
    const needsReadingLang = !['en', 'th'].includes((session.language || '').toLowerCase());
    const missing = editedLines.filter((l) => {
      if (!isMeaningfulLyricLine(l.text || '')) return false;
      const noThai = !(l.thaiTranslation || '').trim();
      const noReading = needsReadingLang && !((l.reading || l.pinyin || '').trim());
      return noThai || noReading;
    });
    const targets = missing.length > 0 ? missing : editedLines.filter((l) => (l.text || '').trim().length > 0);
    if (targets.length > 0) {
      void handleTranslateSpecificCinemaLines(targets, editedLines);
    }
  };

  const executeTranslateSubtitlePacks = async (
    packs: CinemaRawCaptionLine[][],
    mode: 'byok_free' | 'paid_credits',
    sourceMethod: 'youtube_cc' | 'srt_import' | 'script_paste',
    baseSessionOverride?: CinemaVideoSession
  ) => {
    if (packs.length === 0) return;

    const totalPackCount = packs.length;
    if (mode === 'paid_credits') {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < totalPackCount) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: totalPackCount,
          reason: 'insufficient_credits',
          action: () => void executeTranslateSubtitlePacks(packs, 'paid_credits', sourceMethod, baseSessionOverride),
        });
        return;
      }
    }

    setUnlockingChunkIdx(0);
    setStudioNotice(null);

    let workingSession = baseSessionOverride || session;
    let completedPacks = 0;
    let cachedPacks = 0;
    let totalTranslatedLines = 0;

    try {
      for (let pIdx = 0; pIdx < packs.length; pIdx++) {
        const pack = packs[pIdx];
        setUnlockProgressText(
          `กำลังแปลชุดที่ ${pIdx + 1}/${packs.length} (${pack.length} บรรทัด · Flash-Lite)...`
        );

        if (mode === 'paid_credits') {
          await deductCredit('cinema_translate');
        }

        const firstChunkIdx = Math.max(
          0,
          Math.floor((pack[0]?.startSec || 0) / CINEMA_CHUNK_DURATION_SEC)
        );

        const res = await translateCinemaChunk({
          videoKey: workingSession.videoKey,
          videoId: workingSession.videoId,
          curatedId: workingSession.curatedId,
          title: workingSession.title,
          channel: workingSession.channel,
          language: workingSession.language,
          languageLabel: workingSession.languageLabel,
          category: workingSession.category,
          thumbnailUrl: workingSession.thumbnailUrl,
          durationSec: workingSession.durationSec,
          totalChunks: workingSession.totalChunks,
          chunkIndex: firstChunkIdx,
          packIndex: pIdx,
          packMode: true,
          rawLines: pack,
          sourceMethod,
          useByokQuota: mode === 'byok_free',
          skipGlobalCache: workingSession.sourceType === 'local_mp4' || isCommunityPublished,
        });

        if (mode === 'byok_free' && !res.cached && !res.byokUsage) {
          await consumeByokFreeQuota('cinema_translate');
        }

        const returnedLines = res.lines || res.chunk?.lines || [];
        const returnedExprs = res.keyExpressions || res.chunk?.keyExpressions || [];
        workingSession = await mergeTranslatedLinesIntoSession(
          workingSession,
          returnedLines,
          returnedExprs,
          sourceMethod,
          res.manifestEntry
        );
        completedPacks += 1;
        if (res.cached) cachedPacks += 1;
        totalTranslatedLines += returnedLines.length;
        refreshTranslateByokQuota();
      }

      setShowSrtImporter(false);
      setStudioNotice({
        type: 'success',
        text:
          cachedPacks === completedPacks
            ? `โหลดคำแปล ${totalTranslatedLines} บรรทัดจากคลังแคชฟรี (0 เครดิต) เรียบร้อยครับ`
            : `แปลบทพูดสำเร็จ ${totalTranslatedLines} บรรทัด (${completedPacks} ชุดซับ) และบันทึกเข้าคลังแคชให้ดูซ้ำฟรีแล้วครับ`,
      });
    } catch (err: any) {
      if (mode === 'paid_credits') void loadUserSubscription(true);
      refreshTranslateByokQuota();
      const remainingPacks = packs.slice(completedPacks);
      const remainingCost = Math.max(1, remainingPacks.length);

      if (err?.insufficientCredits || err?.status === 402) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: remainingCost,
          reason: 'insufficient_credits',
          action: () =>
            void executeTranslateSubtitlePacks(remainingPacks, 'paid_credits', sourceMethod, workingSession),
        });
      } else if (
        mode === 'byok_free' &&
        (err?.byokDailyExhausted || err?.byokQuotaExhausted || err?.byokInvalidKey)
      ) {
        setQuotaModal({
          open: true,
          feature: 'cinema_translate',
          creditCost: remainingCost,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () =>
            void executeTranslateSubtitlePacks(remainingPacks, 'paid_credits', sourceMethod, workingSession),
        });
      } else {
        setStudioNotice({
          type: 'error',
          text:
            completedPacks > 0
              ? `แปลสำเร็จไปแล้ว ${completedPacks}/${packs.length} ชุด (บันทึกไว้แล้ว) แต่ชุดถัดไปขัดข้อง: ${err?.message || 'กรุณาลองกดแปลส่วนที่เหลืออีกครั้งครับ'}`
              : err?.message || 'ไม่สามารถแปลชุดซับนี้ได้ กรุณาลองใหม่อีกครั้งครับ',
        });
      }
    } finally {
      setUnlockingChunkIdx(null);
      setUnlockProgressText(null);
    }
  };

  const requestTranslateSubtitles = (
    linesToTranslate: CinemaRawCaptionLine[],
    sourceMethod: 'youtube_cc' | 'srt_import' | 'script_paste',
    preferredMode?: 'byok_partial' | 'paid_all',
    baseSessionOverride?: CinemaVideoSession
  ) => {
    const summary = summarizeSubtitlePackCost(linesToTranslate);
    if (summary.packCount === 0) {
      setStudioNotice({
        type: 'info',
        text: 'ยังไม่มีข้อความซับที่ต้องแปลครับ คุณสามารถกด "ใส่ซับ / ซิงค์เวลา" เพื่อวางบทพูดเองได้เลย',
      });
      return;
    }

    const quota = getByokQuotaStatus('cinema_translate');
    refreshTranslateByokQuota();

    if (preferredMode === 'byok_partial' && quota.hasKey && quota.remaining > 0) {
      const slicePacks = summary.packs.slice(0, quota.remaining);
      void executeTranslateSubtitlePacks(slicePacks, 'byok_free', sourceMethod, baseSessionOverride);
      return;
    }

    if (preferredMode !== 'paid_all' && quota.hasKey && quota.remaining >= summary.packCount) {
      void executeTranslateSubtitlePacks(summary.packs, 'byok_free', sourceMethod, baseSessionOverride);
      return;
    }

    setQuotaModal({
      open: true,
      feature: 'cinema_translate',
      creditCost: summary.creditCost,
      reason:
        preferredMode === 'paid_all'
          ? 'no_byok_credit_confirm'
          : quota.hasKey
          ? 'byok_daily_exhausted'
          : 'no_byok_credit_confirm',
      action: () =>
        void executeTranslateSubtitlePacks(summary.packs, 'paid_credits', sourceMethod, baseSessionOverride),
    });
  };

  const executeTranscribeMp4Chunk = async (
    chunkIdx: number,
    mode: 'byok_free' | 'paid_credits'
  ) => {
    if (!session.localFile) {
      setStudioNotice({
        type: 'error',
        text: 'กรุณาเลือกไฟล์ MP4 จากเครื่องใหม่อีกครั้งเพื่อสกัดเสียงช่วงนี้ครับ',
      });
      return;
    }

    if (mode === 'paid_credits') {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < 5) {
        setQuotaModal({
          open: true,
          feature: 'video_subtitle',
          creditCost: 5,
          reason: 'insufficient_credits',
          action: () => void executeTranscribeMp4Chunk(chunkIdx, 'paid_credits'),
        });
        return;
      }
      await deductCredit('video_subtitle');
    }

    setUnlockingChunkIdx(chunkIdx);
    setStudioNotice(null);

    try {
      setUnlockProgressText(
        `กำลังตัดเฉพาะเสียงช่วงที่ ${chunkIdx + 1} (${formatChunkRangeLabel(chunkIdx, session.durationSec)}) บนเครื่องของคุณ...`
      );
      const sliced = await extractAudioChunkFromLocalFile(
        session.localFile,
        chunkIdx,
        session.durationSec
      );

      setUnlockProgressText(
        `กำลังให้ AI ถอดเสียง แยกผู้พูด ใส่คำอ่าน และแปลไทยช่วงที่ ${chunkIdx + 1}...`
      );
      const res = await transcribeCinemaAudioChunk({
        audioBase64: sliced.audioBase64,
        mimeType: sliced.mimeType,
        chunkIndex: chunkIdx,
        chunkStartSec: sliced.chunkStartSec,
        chunkDurationSec: sliced.chunkDurationSec,
        language: session.language,
        languageLabel: session.languageLabel,
        title: session.title,
        useByokQuota: mode === 'byok_free',
      });

      if (mode === 'byok_free' && !res.byokUsage) {
        await consumeByokFreeQuota('video_subtitle');
      }

      await applyUnlockedChunk(res.chunk);
      setStudioNotice({
        type: 'success',
        text: `ถอดเสียงและแปลช่วงที่ ${chunkIdx + 1} สำเร็จแล้ว (แคชไว้ในเครื่องเพื่อเปิดซ้ำฟรี 0 เครดิต!)`,
      });
    } catch (err: any) {
      if (mode === 'paid_credits') void loadUserSubscription(true);
      if (err?.insufficientCredits || err?.status === 402) {
        setQuotaModal({
          open: true,
          feature: 'video_subtitle',
          creditCost: 5,
          reason: 'insufficient_credits',
          action: () => void executeTranscribeMp4Chunk(chunkIdx, 'paid_credits'),
        });
      } else if (mode === 'byok_free' && (err?.byokDailyExhausted || err?.byokQuotaExhausted || err?.byokInvalidKey)) {
        setQuotaModal({
          open: true,
          feature: 'video_subtitle',
          creditCost: 5,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () => void executeTranscribeMp4Chunk(chunkIdx, 'paid_credits'),
        });
      } else {
        setStudioNotice({
          type: 'error',
          text: err?.message || 'ไม่สามารถถอดเสียงช่วงนี้ได้ กรุณาลองใหม่อีกครั้งครับ',
        });
      }
    } finally {
      setUnlockingChunkIdx(null);
      setUnlockProgressText(null);
    }
  };

  const executeTranscribeYouTubeChunk = async (
    chunkIdx: number,
    paidWithCredits = false
  ) => {
    if (!session.videoId) {
      setStudioNotice({
        type: 'error',
        text: 'ไม่พบรหัสวิดีโอ YouTube สำหรับให้ AI ถอดเสียงครับ',
      });
      return;
    }

    setUnlockingChunkIdx(chunkIdx);
    setStudioNotice(null);
    setUnlockProgressText(
      `กำลังให้ AI ฟังและถอดบทพูด + แปลไทยจากลิงก์ YouTube ช่วงที่ ${chunkIdx + 1} (${formatChunkRangeLabel(chunkIdx, session.durationSec)})...`
    );

    try {
      const res = await transcribeCinemaYouTubeChunk({
        videoKey: session.videoKey,
        videoId: session.videoId,
        curatedId: session.curatedId,
        title: session.title,
        channel: session.channel,
        language: session.language,
        languageLabel: session.languageLabel,
        category: session.category,
        thumbnailUrl: session.thumbnailUrl,
        durationSec: session.durationSec,
        totalChunks: session.totalChunks,
        chunkIndex: chunkIdx,
        paidWithCredits,
      });

      await applyUnlockedChunk(res.chunk, res.manifestEntry);
      refreshTranslateByokQuota();
      setStudioNotice({
        type: 'success',
        text: res.cached
          ? `โหลดบทพูดช่วงที่ ${chunkIdx + 1} จากคลังแคชฟรี (0 เครดิต) เรียบร้อยครับ`
          : `AI ถอดบทพูดและแปลไทยช่วงที่ ${chunkIdx + 1} สำเร็จแล้ว พร้อมบันทึกเข้าคลังแคชให้ทุกคนเปิดดูซ้ำฟรีตลอดไปครับ`,
      });
    } catch (err: any) {
      if (paidWithCredits) void loadUserSubscription(true);
      refreshTranslateByokQuota();
      if (err?.insufficientCredits || err?.status === 402) {
        setQuotaModal({
          open: true,
          feature: 'video_subtitle',
          creditCost: 5,
          reason: 'insufficient_credits',
          action: () => void executeTranscribeYouTubeChunk(chunkIdx, true),
          retryByokAction: null,
        });
      } else if (
        !paidWithCredits &&
        (err?.byokRequired ||
          err?.byokDailyExhausted ||
          err?.byokQuotaExhausted ||
          err?.byokInvalidKey ||
          err?.serviceUnavailable)
      ) {
        setQuotaModal({
          open: true,
          feature: 'video_subtitle',
          creditCost: 5,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.serviceUnavailable
            ? 'byok_google_503'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () => void executeTranscribeYouTubeChunk(chunkIdx, true),
          retryByokAction: err?.serviceUnavailable
            ? () => void executeTranscribeYouTubeChunk(chunkIdx, false)
            : null,
        });
      } else {
        setStudioNotice({
          type: 'error',
          text:
            err?.message ||
            'ไม่สามารถให้ AI ถอดเสียงจากลิงก์ YouTube ช่วงนี้ได้ คุณสามารถวางบทพูดหรือนำเข้าไฟล์ .SRT เองได้ฟรีครับ',
        });
      }
    } finally {
      setUnlockingChunkIdx(null);
      setUnlockProgressText(null);
    }
  };

  const requestUnlockChunk = (
    chunkIdx: number,
    overrideRawLines?: CinemaRawCaptionLine[],
    overrideMethod?: 'youtube_cc' | 'srt_import' | 'script_paste'
  ) => {
    const rawLines = overrideRawLines || session.rawCaptionsByChunk?.[chunkIdx] || [];
    const willTranscribeAudio = session.sourceType === 'local_mp4' && rawLines.length === 0;

    if (willTranscribeAudio) {
      const quota = getByokQuotaStatus('video_subtitle');
      if (quota.hasKey && quota.canUseFree) {
        void executeTranscribeMp4Chunk(chunkIdx, 'byok_free');
        return;
      }
      setQuotaModal({
        open: true,
        feature: 'video_subtitle',
        creditCost: 5,
        reason: quota.hasKey ? 'byok_daily_exhausted' : 'no_byok_credit_confirm',
        action: () => void executeTranscribeMp4Chunk(chunkIdx, 'paid_credits'),
      });
      return;
    }

    if (rawLines.length === 0) {
      setShowSrtImporter(true);
      setStudioNotice({
        type: 'info',
        text: 'คลิปนี้ยังไม่มีซับไตเติล กรุณานำเข้าไฟล์ .srt/.vtt หรือวางบทพูดในแท็บ "ใส่ซับ / ซิงค์เวลา" ครับ',
      });
      return;
    }

    requestTranslateSubtitles(rawLines, overrideMethod || 'youtube_cc');
  };

  // Handle inline SRT/Script import inside studio (seamless full-video import!)
  const handleInlineSrtFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSrtOrVtt(text);
      if (parsed.length === 0) {
        setStudioNotice({ type: 'error', text: 'ไม่พบข้อความซับในไฟล์ .srt/.vtt นี้ครับ' });
        return;
      }
      const grouped = groupRawCaptionsByChunk(parsed, Math.max(1, session.totalChunks));
      const nextSession: CinemaVideoSession = {
        ...session,
        rawCaptionsByChunk: grouped,
        hasCaptions: true,
      };
      setSession(nextSession);
      setShowSrtImporter(false);
      requestTranslateSubtitles(parsed, 'srt_import', undefined, nextSession);
    } catch {
      setStudioNotice({ type: 'error', text: 'ไม่สามารถอ่านไฟล์ซับนี้ได้ครับ' });
    }
  };

  const handleInlineScriptSubmit = () => {
    const trimmed = pasteScriptText.trim();
    if (!trimmed) return;
    const parsed = trimmed.includes('-->')
      ? parseSrtOrVtt(trimmed)
      : parsePlainScriptToCaptions(trimmed, 0, Math.max(60, session.durationSec || 300));
    if (parsed.length === 0) return;
    const grouped = groupRawCaptionsByChunk(parsed, Math.max(1, session.totalChunks));
    const nextSession: CinemaVideoSession = {
      ...session,
      rawCaptionsByChunk: grouped,
      hasCaptions: true,
    };
    setSession(nextSession);
    setShowSrtImporter(false);
    requestTranslateSubtitles(
      parsed,
      trimmed.includes('-->') ? 'srt_import' : 'script_paste',
      undefined,
      nextSession
    );
  };

  // =========================================================================
  // Instant FREE One-Tap Word Dictionary + SRS Save + Optional AI Scene Deep Dive
  // =========================================================================

  const getBcp47ForCinemaLang = (lang: string): string => {
    const code = String(lang || '').trim().toLowerCase();
    const map: Record<string, string> = {
      zh: 'zh-CN',
      ja: 'ja-JP',
      ko: 'ko-KR',
      fr: 'fr-FR',
      es: 'es-ES',
      de: 'de-DE',
      vi: 'vi-VN',
      id: 'id-ID',
      it: 'it-IT',
      pt: 'pt-BR',
      ru: 'ru-RU',
      hi: 'hi-IN',
      th: 'th-TH',
      en: 'en-US',
    };
    return map[code] || 'en-US';
  };

  const speakWordTts = (text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = getBcp47ForCinemaLang(session.language);
      utter.rate = 0.9;
      window.speechSynthesis.speak(utter);
    } catch {}
  };

  const extractReadingForToken = (cleanWord: string, line: CinemaLine): string | undefined => {
    const { wordTimings, readingTimings } = buildLineTokenTimings(line, session.language);
    if (readingTimings.length === 0) return undefined;
    const matchIdx = wordTimings.findIndex(
      (w) => normalizeWordKey(w.text) === normalizeWordKey(cleanWord)
    );
    if (matchIdx >= 0 && readingTimings[matchIdx]?.text) {
      return readingTimings[matchIdx].text;
    }
    return undefined;
  };

  const handleOpenWordPopup = async (rawToken: string, line: CinemaLine) => {
    const clean = cleanCinemaWord(rawToken);
    if (!clean) return;
    pausePlayback();

    const srsHit = findSrsMatchForToken(clean, line.text, session.language, savedSrsMap);
    const lookupWord = srsHit ? srsHit.word : clean;
    const cacheKey = `${session.language}:${lookupWord.toLowerCase()}`;
    const cached = quickTranslateCacheRef.current.get(cacheKey);
    const alignedReading =
      srsHit?.reading || cached?.reading || extractReadingForToken(lookupWord, line);
    const cachedMeaning = srsHit?.meaningTh || cached?.meaningTh || '';

    setWordInspector({
      word: lookupWord,
      reading: alignedReading,
      line,
      quickMeaningTh: cachedMeaning,
      quickLoading: !cachedMeaning,
      aiLoading: false,
      result: null,
      error: null,
      savedToWordbook: Boolean(srsHit),
      existingSrsEntry: srsHit,
    });

    if (cachedMeaning) return;

    try {
      const headers = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/translate/basic', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: lookupWord,
          sourceLang:
            session.language === 'zh'
              ? 'CN'
              : session.language === 'en'
              ? 'EN'
              : session.language === 'ja'
              ? 'JP'
              : session.language === 'ko'
              ? 'KR'
              : 'AUTO',
          targetLang: 'TH',
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        openLoginModal();
        setWordInspector((prev) =>
          prev && prev.word === lookupWord
            ? {
                ...prev,
                quickLoading: false,
                error: data?.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานระบบแปลคำศัพท์ครับ',
              }
            : prev
        );
        return;
      }
      const translated = String(data?.translatedText || '').trim();
      const apiReading = String(data?.sourceReading || '').trim() || undefined;
      if (translated) {
        quickTranslateCacheRef.current.set(cacheKey, {
          meaningTh: translated,
          reading: apiReading || alignedReading,
        });
      }
      setWordInspector((prev) =>
        prev && prev.word === lookupWord
          ? {
              ...prev,
              reading: prev.reading || apiReading,
              quickMeaningTh: prev.quickMeaningTh || translated,
              quickLoading: false,
              error: !resp.ok ? data?.error || 'ไม่สามารถแปลคำนี้ได้ชั่วคราว' : prev.error,
            }
          : prev
      );
    } catch {
      setWordInspector((prev) =>
        prev && prev.word === lookupWord ? { ...prev, quickLoading: false } : prev
      );
    }
  };

  const handleDeepDiveAiWord = async (paidWithCredits = false) => {
    if (!wordInspector) return;
    const targetWord = wordInspector.word;
    const targetLine = wordInspector.line;

    setWordInspector((prev) =>
      prev ? { ...prev, aiLoading: true, error: null } : null
    );

    try {
      const res = await explainCinemaWord({
        word: targetWord,
        lineText: targetLine.text,
        language: session.language,
        title: session.title,
        videoKey: session.videoKey,
        paidWithCredits,
      });
      setWordInspector((prev) =>
        prev && prev.word === targetWord
          ? {
              ...prev,
              reading: res.reading || prev.reading,
              quickMeaningTh: res.sceneMeaningTh || prev.quickMeaningTh,
              aiLoading: false,
              result: res,
              error: null,
            }
          : prev
      );
    } catch (err: any) {
      if (
        !paidWithCredits &&
        (err?.byokRequired || err?.byokDailyExhausted || err?.byokQuotaExhausted || err?.byokInvalidKey)
      ) {
        setWordInspector((prev) => (prev ? { ...prev, aiLoading: false } : null));
        setQuotaModal({
          open: true,
          feature: 'karaoke_explain',
          creditCost: 1,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () => void handleDeepDiveAiWord(true),
        });
        return;
      }
      setWordInspector((prev) =>
        prev
          ? {
              ...prev,
              aiLoading: false,
              error: err?.message || 'ไม่สามารถวิเคราะห์คำศัพท์นี้ด้วย AI ได้ในขณะนี้ครับ',
            }
          : null
      );
    }
  };

  const handleSummarizeClip = async (paidWithCredits = false) => {
    if (isSummarizingClip) return;
    if (unifiedLines.length < 2) {
      setSummarizeError(
        'คลิปนี้ยังไม่มีบทพูด/ซับไตเติลเพียงพอสำหรับสรุปครับ กรุณาโหลดซับไตเติลหรือวางสคริปต์ก่อนนะครับ'
      );
      return;
    }

    setIsSummarizingClip(true);
    setSummarizeError(null);
    try {
      const compactLines = unifiedLines.map((l) => ({
        startSec: l.startSec,
        text: l.text,
        speaker: l.speaker,
      }));
      const res = await summarizeCinemaClip({
        videoKey: session.videoKey,
        videoId: session.videoId,
        title: session.title,
        channel: session.channel,
        language: session.language,
        durationSec: session.durationSec,
        lines: compactLines,
        paidWithCredits,
        skipGlobalCache: session.sourceType === 'local_mp4',
      });

      if (session.sourceType === 'local_mp4') {
        saveLocalMp4ClipSummary(session.videoKey, res.summary);
      }

      const nextSession: CinemaVideoSession = {
        ...session,
        clipSummary: res.summary,
        updatedAt: Date.now(),
      };
      setSession(nextSession);
      onSessionUpdated(nextSession);
      refreshTranslateByokQuota();
      setStudioNotice({
        type: 'success',
        text: res.cached
          ? 'โหลดบทสรุปทั้งคลิปจากคลังแคชฟรี (0 เครดิต) พร้อมคุยกับอาจารย์ AI แล้วครับ'
          : 'สรุปเนื้อหาทั้งคลิปสำเร็จและแคชเก็บไว้แล้ว! ครั้งต่อไปใช้คุยกับอาจารย์ AI ซ้ำได้ฟรีตลอดไปครับ',
      });
    } catch (err: any) {
      refreshTranslateByokQuota();
      if (err?.insufficientCredits || err?.status === 402) {
        setQuotaModal({
          open: true,
          feature: 'cinema_summary',
          creditCost: 1,
          reason: 'insufficient_credits',
          action: () => void handleSummarizeClip(true),
          retryByokAction: null,
        });
      } else if (
        !paidWithCredits &&
        (err?.byokRequired ||
          err?.byokDailyExhausted ||
          err?.byokQuotaExhausted ||
          err?.byokInvalidKey ||
          err?.serviceUnavailable)
      ) {
        setQuotaModal({
          open: true,
          feature: 'cinema_summary',
          creditCost: 1,
          reason: err?.byokDailyExhausted
            ? 'byok_daily_exhausted'
            : err?.serviceUnavailable
            ? 'byok_google_503'
            : err?.byokQuotaExhausted
            ? 'byok_google_429'
            : 'no_byok_credit_confirm',
          action: () => void handleSummarizeClip(true),
          retryByokAction: err?.serviceUnavailable ? () => void handleSummarizeClip(false) : null,
        });
      } else {
        setSummarizeError(
          err?.message || 'ไม่สามารถสรุปเนื้อหาคลิปนี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ'
        );
      }
    } finally {
      setIsSummarizingClip(false);
    }
  };

  const handleSaveInspectedWord = async () => {
    if (!wordInspector) return;
    const r = wordInspector.result;
    const tsLabel = formatTimeMMSS(wordInspector.line.startSec);
    const meaning =
      wordInspector.quickMeaningTh.trim() ||
      r?.sceneMeaningTh ||
      r?.literalMeaningTh ||
      'คำศัพท์จากคลิปโรงหนังภาษา';

    const noteParts = [`เวลา ${tsLabel} ในคลิป`];
    if (r?.registerTh) noteParts.push(r.registerTh);
    if (r?.usageTipTh) noteParts.push(r.usageTipTh);

    const saved = await saveWordToWordbook({
      lang: wordbookLang,
      word: r?.word || wordInspector.word,
      reading: r?.reading || wordInspector.reading,
      meaningTh: meaning,
      example: wordInspector.line.text,
      exampleTh: wordInspector.line.thaiTranslation || undefined,
      note: noteParts.join(' · '),
      source: 'cinema',
      sourceLabel: `${session.title.slice(0, 50)} (${tsLabel})`,
    });
    setWordInspector((prev) =>
      prev ? { ...prev, savedToWordbook: true, existingSrsEntry: saved } : null
    );
  };

  const handleRemoveInspectedWordFromSrs = async () => {
    if (!wordInspector) return;
    const id = wordInspector.existingSrsEntry?.id || makeWordbookId(wordbookLang, wordInspector.word);
    await removeWordFromWordbook(id);
    setWordInspector((prev) =>
      prev ? { ...prev, savedToWordbook: false, existingSrsEntry: null } : null
    );
  };

  const handleSaveExpressionToWordbook = async (
    expr: CinemaChunkData['keyExpressions'][number]
  ) => {
    await saveWordToWordbook({
      lang: normalizeWordbookLang(session.language),
      word: expr.expression,
      reading: expr.reading,
      meaningTh: expr.meaningTh,
      example: expr.exampleLine,
      note: [expr.registerTh, expr.usageTipTh].filter(Boolean).join(' · '),
      source: 'cinema',
      sourceLabel: `โรงหนังภาษา: ${session.title.slice(0, 60)}`,
    });
    setSavedExpressions((prev) => new Set(prev).add(expr.expression));
  };

  // =========================================================================
  // Quote Bookmarks & Shadowing Coach
  // =========================================================================

  const bookmarkedLineKeys = useMemo(
    () => new Set(bookmarks.map((b) => `${b.videoKey}_${Math.round(b.startSec * 10)}`)),
    [bookmarks]
  );

  const handleToggleBookmarkLine = async (line: CinemaLine) => {
    const id = `${session.videoKey}_${Math.round(line.startSec * 10)}`;
    if (bookmarkedLineKeys.has(id)) {
      await deleteCinemaBookmark(id);
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    } else {
      const bm: CinemaBookmark = {
        id,
        videoKey: session.videoKey,
        videoId: session.videoId,
        title: session.title,
        language: session.language,
        startSec: line.startSec,
        endSec: line.endSec,
        speaker: line.speaker,
        text: line.text,
        reading: line.reading || line.pinyin,
        thaiTranslation: line.thaiTranslation,
        slangNote: line.slangNote,
        createdAt: Date.now(),
      };
      await saveCinemaBookmark(bm);
      setBookmarks((prev) => [bm, ...prev.filter((b) => b.id !== id)]);
    }
  };

  const startShadowingLine = (line: CinemaLine) => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setStudioNotice({
        type: 'info',
        text: 'เบราว์เซอร์นี้ไม่รองรับการตรวจเสียงพูด Shadowing อัตโนมัติ (แนะนำ Chrome หรือ Safari รุ่นล่าสุดครับ)',
      });
      return;
    }

    if (shadowingLineId === line.id) {
      try {
        speechRecRef.current?.stop();
      } catch {}
      setShadowingLineId(null);
      return;
    }

    pausePlayback();
    try {
      speechRecRef.current?.stop();
    } catch {}

    const rec = new SpeechRec();
    rec.lang = getBcp47ForCinemaLang(session.language);
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    speechRecRef.current = rec;
    setShadowingLineId(line.id);
    setShadowingResult(null);

    rec.onresult = (ev: any) => {
      const transcript = String(ev?.results?.[0]?.[0]?.transcript || '').trim();
      const diff = computeWordByWordDiff(line.text, transcript, session.language);
      setShadowingResult({ lineId: line.id, transcript, score: diff.score, diff });
      setShadowingLineId(null);
    };
    rec.onerror = () => {
      setShadowingLineId(null);
    };
    rec.onend = () => {
      setShadowingLineId(null);
    };
    rec.start();
  };

  const chunkIndicesArray = useMemo(
    () => Array.from({ length: session.totalChunks }, (_, i) => i),
    [session.totalChunks]
  );

  const meaningfulUnifiedCount = useMemo(
    () => unifiedLines.filter((l) => isMeaningfulLyricLine(l.text || '')).length,
    [unifiedLines]
  );

  const communityTranslatedNormSet = useMemo(() => {
    const set = new Set<string>();
    for (const ch of Object.values(communityBaseChunks || {})) {
      for (const l of ch?.lines || []) {
        const norm = normalizeCommunityLineText(l.text || '');
        const th = String(l.thaiTranslation || '').trim();
        if (norm && th && !/^[-–—.…\s]+$/.test(th)) {
          set.add(norm);
        }
      }
    }
    return set;
  }, [communityBaseChunks]);

  const pushableAiTranslations = useMemo(() => {
    if (!isCommunityPublished || !canShareToCommunity) return [];
    const seen = new Set<string>();
    const list: Array<{
      chunkIndex: number;
      originalText: string;
      thaiTranslation: string;
      reading?: string;
      pinyin?: string;
      slangNote?: string;
      aiProof: string;
    }> = [];
    for (const [k, ch] of Object.entries(session.chunks || {})) {
      const chunkIndex = Number(k);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || !ch?.lines?.length) continue;
      for (const line of ch.lines) {
        const aiProof = typeof line.aiProof === 'string' ? line.aiProof.trim() : '';
        const thaiTranslation = String(line.thaiTranslation || '').trim();
        const norm = normalizeCommunityLineText(line.text || '');
        if (!aiProof || !thaiTranslation || !norm) continue;
        if (communityTranslatedNormSet.has(norm) || seen.has(norm)) continue;
        seen.add(norm);
        list.push({
          chunkIndex,
          originalText: line.text,
          thaiTranslation,
          reading: line.reading,
          pinyin: line.pinyin,
          slangNote: line.slangNote,
          aiProof,
        });
      }
    }
    return list;
  }, [isCommunityPublished, canShareToCommunity, session.chunks, communityTranslatedNormSet]);

  const handlePublishCinemaToCommunity = async () => {
    if (!canShareToCommunity || !session.videoId) return;
    if (meaningfulUnifiedCount < 1) {
      setStudioNotice({
        type: 'info',
        text: 'ต้องมีบทพูด/ซับไตเติลอย่างน้อย 1 ท่อนก่อนแชร์ลงชุมชนครับ (กด "ใส่ซับ / ซิงค์เวลา" เพื่อวางบทพูดได้เลย)',
      });
      return;
    }

    setIsPublishingCommunity(true);
    setStudioNotice(null);
    try {
      const now = Date.now();
      const totalChunksSafe = Math.max(1, session.totalChunks);
      const bucketMap: Record<number, CinemaChunkData> = {};

      for (const line of unifiedLines) {
        const bIdx = Math.max(
          0,
          Math.min(totalChunksSafe - 1, Math.floor((line.startSec || 0) / CINEMA_CHUNK_DURATION_SEC))
        );
        if (!bucketMap[bIdx]) {
          const existing = session.chunks[bIdx];
          const bStart = bIdx * CINEMA_CHUNK_DURATION_SEC;
          const bEnd = Math.min(
            Math.max(bStart + 10, session.durationSec || bStart + 300),
            bStart + CINEMA_CHUNK_DURATION_SEC
          );
          bucketMap[bIdx] = {
            chunkIndex: bIdx,
            startSec: bStart,
            endSec: bEnd,
            lines: [],
            keyExpressions: existing?.keyExpressions || [],
            sourceMethod: existing?.sourceMethod || 'youtube_cc',
            cachedAt: existing?.cachedAt || now,
            updatedAt: now,
          };
        }
        bucketMap[bIdx].lines.push(line);
      }

      const chunksToPublish = Object.values(bucketMap)
        .sort((a, b) => a.chunkIndex - b.chunkIndex)
        .map((ch) => ({
          ...ch,
          lines: ch.lines
            .sort((a, b) => a.startSec - b.startSec)
            .map((l, idx) => ({ ...l, index: idx })),
        }));

      const res = await publishCinemaToCommunity({
        videoKey: session.videoKey,
        videoId: session.videoId,
        title: session.title,
        channel: session.channel,
        language: session.language,
        languageLabel: session.languageLabel,
        category: session.category,
        thumbnailUrl: session.thumbnailUrl,
        durationSec: session.durationSec,
        totalChunks: totalChunksSafe,
        chunks: chunksToPublish,
      });

      if (!res.ok) {
        setStudioNotice({
          type: 'error',
          text: res.error || 'ไม่สามารถแชร์คลิปลงชุมชนได้',
        });
        return;
      }

      const publishedChunksMap: Record<number, CinemaChunkData> = {};
      for (const ch of chunksToPublish) {
        publishedChunksMap[ch.chunkIndex] = ch;
      }
      const nextSession: CinemaVideoSession = {
        ...session,
        chunks: publishedChunksMap,
        cachedChunkIndices: Object.keys(publishedChunksMap)
          .map(Number)
          .sort((a, b) => a - b),
        hasPersonalOverride: false,
        updatedAt: now,
      };
      await deletePersonalCinemaOverride(session.videoKey).catch(() => {});
      setIsCommunityPublished(true);
      setCommunityCreatorUid(res.createdByUid || currentUid);
      setCommunityBaseChunks(publishedChunksMap);
      setSession(nextSession);
      onSessionUpdated(nextSession, res.manifestEntry);
      onCommunityUpdated?.(res.manifestEntry);
      setStudioNotice({
        type: 'success',
        text: isCommunityPublished
          ? 'อัปเดตเนื้อหาและเวลาของคลิปนี้ลงหน้าชุมชนเรียบร้อยแล้วครับ!'
          : 'แชร์คลิปนี้ลงหน้าชุมชนเรียบร้อยแล้ว! เพื่อนๆ สามารถเปิดดูและช่วยแปลเพิ่มเติมด้วย AI ได้เลยครับ',
      });
    } finally {
      setIsPublishingCommunity(false);
    }
  };

  const handlePushAiTranslationsToCommunity = async () => {
    if (!isCommunityPublished || pushableAiTranslations.length === 0) return;
    setIsPushingAiTranslations(true);
    setStudioNotice(null);
    try {
      const res = await mergeCinemaAiTranslationsToCommunity({
        videoKey: session.videoKey,
        translations: pushableAiTranslations,
      });
      if (!res.ok) {
        setStudioNotice({
          type: 'error',
          text: res.error || 'ไม่สามารถอัปเดตคำแปลลงชุมชนได้',
        });
        return;
      }

      const pushedNorms = new Set(
        pushableAiTranslations.map((t) => normalizeCommunityLineText(t.originalText))
      );
      if (res.chunks) {
        setCommunityBaseChunks(res.chunks);
      }
      // Clear aiProof on pushed lines so the button accurately resets to 0
      const cleanedChunks: Record<number, CinemaChunkData> = {};
      for (const [k, ch] of Object.entries(session.chunks || {})) {
        const idx = Number(k);
        if (!ch) continue;
        cleanedChunks[idx] = {
          ...ch,
          lines: (ch.lines || []).map((l) =>
            pushedNorms.has(normalizeCommunityLineText(l.text || ''))
              ? { ...l, aiProof: undefined }
              : l
          ),
        };
      }
      const nextSession: CinemaVideoSession = {
        ...session,
        chunks: cleanedChunks,
        updatedAt: Date.now(),
      };
      setSession(nextSession);
      onSessionUpdated(nextSession, res.manifestEntry);
      onCommunityUpdated?.(res.manifestEntry);
      setStudioNotice({
        type: 'success',
        text:
          res.addedCount > 0
            ? `อัปเดตคำแปล AI ลงชุมชนเพิ่ม +${res.addedCount} ท่อนเรียบร้อยแล้วครับ (เติมเฉพาะท่อนที่ยังไม่มีคำแปล ไม่ทับของเดิมและไม่เปลี่ยนเวลา/เนื้อร้องของชุมชน)`
            : 'ท่อนที่เลือกมีคำแปลในชุมชนครบอยู่แล้วครับ (ไม่ทับของเดิม)',
      });
    } finally {
      setIsPushingAiTranslations(false);
    }
  };

  const handleResetToCommunityVersion = async () => {
    if (!isCommunityPublished) return;
    setIsResettingPersonal(true);
    try {
      await deletePersonalCinemaOverride(session.videoKey);
      const nextIndices = Object.keys(communityBaseChunks)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => a - b);
      const nextSession: CinemaVideoSession = {
        ...session,
        chunks: communityBaseChunks,
        cachedChunkIndices: nextIndices,
        hasPersonalOverride: false,
        updatedAt: Date.now(),
      };
      setSession(nextSession);
      onSessionUpdated(nextSession);
      setStudioNotice({
        type: 'info',
        text: 'รีเซ็ตกลับเป็นเวอร์ชันชุมชนเรียบร้อยแล้วครับ',
      });
    } finally {
      setIsResettingPersonal(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-5 py-4 space-y-4">
      {/* Compact Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleBackWithSave}
            className="min-h-[44px] px-3.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 transition-colors"
          >
            <ArrowLeft size={16} />
            <span>กลับคลังโรงหนัง</span>
          </button>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
              {session.title}
            </h2>
            <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap tabular-nums">
              <span className="truncate max-w-[180px]">{session.channel}</span>
              <span>·</span>
              <span>{formatTimeMMSS(session.durationSec)}</span>
              {!session.curatedId && (!isCommunityPublished || isCreatorOrAdmin) ? (
                <>
                  <span>·</span>
                  <select
                    aria-label="ภาษาของคลิป"
                    value={session.language}
                    onChange={(e) => {
                      const nextLang = e.target.value;
                      const nextMeta = getKaraokeLanguageMeta(nextLang);
                      const nextSession: CinemaVideoSession = {
                        ...session,
                        language: nextLang,
                        languageLabel:
                          nextLang === 'other'
                            ? session.languageLabel || nextMeta.labelTh
                            : undefined,
                        updatedAt: Date.now(),
                      };
                      setSession(nextSession);
                      onSessionUpdated(nextSession);
                    }}
                    className="bg-transparent border border-slate-200 hover:border-slate-300 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-slate-700 focus:outline-none focus:border-teal-500 cursor-pointer"
                  >
                    {KARAOKE_LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        ภาษา{opt.labelTh}
                      </option>
                    ))}
                  </select>
                </>
              ) : !isMainKaraokeLanguage(session.language) ? (
                <>
                  <span>·</span>
                  <span className="text-teal-700 font-bold">
                    ภาษา{getKaraokeLanguageMeta(session.language, session.languageLabel).labelTh}
                  </span>
                </>
              ) : null}
              <span>·</span>
              {isChunkedAiAudioMode ? (
                session.cacheStatus === 'complete' ? (
                  <span className="text-emerald-700 font-bold inline-flex items-center gap-1">
                    <CheckCircle2 size={12} /> ถอดเสียงครบทุกช่วง ({session.cachedChunkIndices.length}/{session.totalChunks}) · ดูซ้ำฟรี
                  </span>
                ) : (
                  <span className="text-slate-600 font-semibold">
                    {showMp4AudioChunkBar
                      ? 'MP4 ถอดเสียงทีละ 5 นาที (5 เครดิต/ช่วง หรือ BYOK)'
                      : 'โหมด AI ถอดเสียง YouTube ทีละ 5 นาที / หรือใส่ซับ .SRT เองฟรี'}
                  </span>
                )
              ) : unifiedLines.length > 0 && untranslatedLines.length === 0 ? (
                <span className="text-emerald-700 font-bold inline-flex items-center gap-1">
                  <CheckCircle2 size={12} /> แปลครบ {unifiedLines.length} บรรทัด · ดูฟรี
                </span>
              ) : translatedLineCount > 0 ? (
                <span className="text-amber-700 font-bold inline-flex items-center gap-1">
                  <Clock size={12} /> แปลแล้ว {translatedLineCount}/{unifiedLines.length} บรรทัด · ส่วนที่มีดูฟรี
                </span>
              ) : unifiedLines.length > 0 ? (
                <span className="text-slate-600 font-semibold">
                  พบซับ {unifiedLines.length} บรรทัด ({packSummary.packCount} ชุด · 1 เครดิต/ชุด หรือ BYOK)
                </span>
              ) : (
                <span className="text-slate-600 font-semibold">
                  พร้อมเล่นทันที · ใส่ซับเองและซิงค์เวลาได้ฟรี
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canShareToCommunity && (
            <>
              {!isCommunityPublished ? (
                <button
                  type="button"
                  disabled={isPublishingCommunity || meaningfulUnifiedCount < 1}
                  onClick={() => void handlePublishCinemaToCommunity()}
                  title={
                    meaningfulUnifiedCount < 1
                      ? 'ต้องมีบทพูดอย่างน้อย 1 ท่อนก่อนแชร์ลงชุมชน'
                      : 'แชร์คลิปนี้ลงหน้าชุมชน (ไม่ว่าแปลแล้วหรือยังไม่แปล)'
                  }
                  className="min-h-[44px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  {isPublishingCommunity ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Globe2 size={15} />
                  )}
                  <span>แชร์ลงชุมชน</span>
                </button>
              ) : isCreatorOrAdmin ? (
                <button
                  type="button"
                  disabled={isPublishingCommunity || meaningfulUnifiedCount < 1}
                  onClick={() => void handlePublishCinemaToCommunity()}
                  title="เจ้าของคลิปเดิมหรือ Admin สามารถอัปเดตเนื้อหา/เวลาลงชุมชนได้"
                  className="min-h-[44px] px-3.5 rounded-xl bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 disabled:opacity-50 text-emerald-800 text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  {isPublishingCommunity ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Globe2 size={15} />
                  )}
                  <span>อัปเดตเนื้อหาลงชุมชน</span>
                </button>
              ) : (
                <span className="min-h-[38px] px-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold inline-flex items-center gap-1.5">
                  <Globe2 size={14} />
                  <span>อยู่ในชุมชนแล้ว</span>
                </span>
              )}

              {isCommunityPublished && pushableAiTranslations.length > 0 && (
                <button
                  type="button"
                  disabled={isPushingAiTranslations}
                  onClick={() => void handlePushAiTranslationsToCommunity()}
                  title="เติมเฉพาะคำแปลที่แปลด้วย AI ของระบบในท่อนที่ชุมชนยังไม่มีคำแปล (ไม่ทับของเดิมและไม่แก้เวลา/เนื้อ)"
                  className="min-h-[44px] px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
                >
                  {isPushingAiTranslations ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <span>อัปเดตคำแปลลงชุมชน (+{pushableAiTranslations.length} ท่อน)</span>
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => setActiveTab((cur) => (cur === 'editor' ? 'dialogue' : 'editor'))}
            className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
              activeTab === 'editor'
                ? 'bg-sky-600 border-sky-600 text-white'
                : 'bg-white border-slate-200 hover:border-sky-400 text-slate-700'
            }`}
          >
            <SlidersHorizontal size={15} />
            <span>{activeTab === 'editor' ? 'กลับหน้าบทพูด' : 'ใส่ซับ / ซิงค์เวลา'}</span>
          </button>
        </div>
      </div>

      {/* Personal Cloud Override Banner (keeps personal edits synced across devices without affecting Community) */}
      {session.hasPersonalOverride && isCommunityPublished && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 text-amber-900">
          <div className="flex items-center gap-2 min-w-0">
            <Lock size={14} className="shrink-0 text-amber-600" />
            <span className="font-semibold">
              กำลังแสดงเวอร์ชันส่วนตัวในบัญชีของคุณ (ซิงค์เปิดได้ทุกเครื่อง · การแก้เวลา/เนื้อส่วนตัวจะไม่กระทบชุมชน)
            </span>
          </div>
          <button
            type="button"
            disabled={isResettingPersonal}
            onClick={() => void handleResetToCommunityVersion()}
            className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
          >
            {isResettingPersonal ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <RotateCcw size={12} />
            )}
            <span>รีเซ็ตกลับเป็นเวอร์ชันชุมชน</span>
          </button>
        </div>
      )}

      {/* Studio Notification Strip */}
      {studioNotice && (
        <div
          className={`rounded-2xl border px-4 py-3 text-xs flex items-center justify-between gap-2 ${
            studioNotice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : studioNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-sky-50 border-sky-200 text-sky-900'
          }`}
        >
          <span className="font-semibold">{studioNotice.text}</span>
          <button
            type="button"
            onClick={() => setStudioNotice(null)}
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Main Two-Zone Cinema Theater Sandbox */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT ZONE (60% -> 7/12): Video Stage + Segment Timeline + Playback Controls */}
        <div className="lg:col-span-7 space-y-3">
          {/* Video Stage */}
          <div className="bg-slate-950 rounded-2xl overflow-hidden shadow-md border border-slate-800">
            <div className="relative aspect-video w-full bg-black">
              {session.sourceType === 'youtube' ? (
                <div id={ytContainerId} className="w-full h-full" />
              ) : (
                <video
                  ref={htmlVideoRef}
                  src={session.localObjectUrl}
                  controls
                  playsInline
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 5) {
                      const nextTotal = Math.max(1, Math.ceil(dur / CINEMA_CHUNK_DURATION_SEC));
                      setSession((prev) => ({
                        ...prev,
                        durationSec: Math.round(dur),
                        totalChunks: Math.max(prev.totalChunks, nextTotal),
                      }));
                    }
                  }}
                  className="w-full h-full object-contain"
                />
              )}
            </div>

            {session.sourceType === 'youtube' && (
              <div className="px-3 py-2 bg-slate-950 border-t border-slate-800/80">
                <YouTubeSnipNotice variant="dark" />
              </div>
            )}

            {/* Active Karaoke-Style Live Subtitle Bar Underneath Video */}
            <div className="px-4 py-3.5 bg-slate-900 border-t border-slate-800 min-h-[88px] flex flex-col justify-center">
              {activeLine ? (
                <div className="space-y-1 text-center">
                  {activeLine.speaker && (
                    <div className="text-[11px] font-bold text-sky-400 tracking-wide">
                      {activeLine.speaker}
                    </div>
                  )}
                  {(() => {
                    const { wordTimings, readingTimings } = buildLineTokenTimings(
                      activeLine,
                      session.language
                    );
                    return (
                      <>
                        {readingTimings.length > 0 && (
                          <div className="text-xs sm:text-sm font-medium leading-relaxed flex flex-wrap justify-center gap-x-1">
                            {readingTimings.map((rt, idx) => {
                              const pct = tokenSweepProgress(currentTimeSec, rt.startSec, rt.endSec);
                              return (
                                <span
                                  key={idx}
                                  className="inline-block bg-clip-text text-transparent transition-none"
                                  style={{
                                    backgroundImage: `linear-gradient(90deg, #38BDF8 ${pct}%, #94A3B8 ${pct}%)`,
                                  }}
                                >
                                  {rt.text}
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <div className="text-base sm:text-lg font-extrabold leading-snug flex flex-wrap justify-center">
                          {wordTimings.map((wt, idx) => {
                            const pct = tokenSweepProgress(currentTimeSec, wt.startSec, wt.endSec);
                            const matchWs = wt.text.match(/^([\s\S]*?)(\s*)$/);
                            const coreText = matchWs ? matchWs[1] : wt.text;
                            const trailWs = matchWs ? matchWs[2] : '';
                            const clickable = cleanCinemaWord(wt.text).length > 0;
                            const srsMatch =
                              highlightSrsInSubs && clickable
                                ? findSrsMatchForToken(
                                    wt.text,
                                    activeLine.text,
                                    session.language,
                                    savedSrsMap
                                  )
                                : null;
                            return (
                              <span key={idx} className="inline-flex items-baseline">
                                <button
                                  type="button"
                                  disabled={!clickable}
                                  onClick={() => clickable && void handleOpenWordPopup(wt.text, activeLine)}
                                  className={`inline-block whitespace-pre bg-clip-text text-transparent transition-none ${
                                    clickable ? 'hover:underline cursor-pointer' : 'cursor-default'
                                  } ${
                                    srsMatch
                                      ? 'border-b-2 border-amber-400/90 pb-0.5'
                                      : ''
                                  }`}
                                  style={{
                                    backgroundImage: srsMatch
                                      ? `linear-gradient(90deg, #FBBF24 ${pct}%, #FDE68A ${pct}%)`
                                      : `linear-gradient(90deg, #38BDF8 ${pct}%, #F8FAFC ${pct}%)`,
                                  }}
                                  title={
                                    srsMatch
                                      ? `อยู่ในสมุด SRS: ${srsMatch.meaningTh} (แตะเพื่อดูรายละเอียด)`
                                      : clickable
                                      ? 'แตะเพื่อแปลคำนี้และบันทึกเข้าสมุด SRS ฟรี'
                                      : undefined
                                  }
                                >
                                  {coreText}
                                </button>
                                {trailWs && (
                                  <span className="whitespace-pre select-none" aria-hidden="true">
                                    {trailWs}
                                  </span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </>
                    );
                  })()}
                  {activeLine.thaiTranslation && (
                    <div
                      onClick={() => {
                        if (blurThai) {
                          setRevealedLineIds((prev) => new Set(prev).add(activeLine.id));
                        }
                      }}
                      className={`text-xs sm:text-sm text-slate-300 pt-0.5 transition-all ${
                        blurThai && !revealedLineIds.has(activeLine.id)
                          ? 'blur-xs select-none cursor-pointer hover:blur-none'
                          : ''
                      }`}
                    >
                      {activeLine.thaiTranslation}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center text-xs text-slate-400">
                  {displayLines.length > 0
                    ? 'กดเล่นวิดีโอหรือแตะบทพูดด้านขวาเพื่อฝึกฟังและพูดตามทีละประโยค'
                    : isChunkedAiAudioMode
                    ? `ช่วงที่ ${selectedChunkIdx + 1} (${formatChunkRangeLabel(selectedChunkIdx, session.durationSec)}) ยังไม่ได้ถอดเสียง — กดให้ AI ถอดเสียงด้านขวา (5 เครดิต / BYOK) หรือใส่ซับเองฟรี`
                    : 'กดเล่นวิดีโอได้เลย — หรือกด "ใส่ซับ / ซิงค์เวลา" ด้านขวาเพื่อวางบทพูดและซิงค์แบบคาราโอเกะฟรี'}
                </div>
              )}
            </div>
          </div>

          {/* Playback & Learning Controls Bar (Mobile >=44px hitboxes) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={togglePlayPause}
              className="min-h-[44px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors"
            >
              {isPlaying ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
              <span>{isPlaying ? 'หยุด' : 'เล่น'}</span>
            </button>

            <button
              type="button"
              onClick={() => seekTo(Math.max(0, currentTimeSec - 5), isPlaying)}
              className="min-h-[44px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1"
              title="ย้อนหลัง 5 วินาที"
            >
              <RotateCcw size={14} />
              <span className="tabular-nums">-5วิ</span>
            </button>

            {/* Speed Selector */}
            <div className="inline-flex items-center bg-slate-100 rounded-xl p-1">
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => applyPlaybackRate(sp)}
                  className={`min-h-[36px] px-2 rounded-lg text-[11px] font-bold tabular-nums transition-colors ${
                    playbackRate === sp
                      ? 'bg-white text-sky-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setAutoPausePerLine((v) => !v)}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 ${
                autoPausePerLine
                  ? 'bg-sky-50 border-sky-300 text-sky-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
              title="หยุดอัตโนมัติทุกจบประโยคเพื่อให้คุณฝึกพูดตาม"
            >
              <Pause size={13} />
              <span>หยุดทีละประโยค</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBlurThai((v) => !v);
                setRevealedLineIds(new Set());
              }}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 ${
                blurThai
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {blurThai ? <EyeOff size={14} /> : <Eye size={14} />}
              <span>{blurThai ? 'โหมดทายคำแปล (แตะเพื่อเฉลย)' : 'ซ่อนแปลไทย'}</span>
            </button>

            {/* A-B Loop */}
            <button
              type="button"
              onClick={() => {
                if (abLoop.a === null) {
                  setAbLoop({ a: currentTimeSec, b: null });
                } else if (abLoop.b === null) {
                  if (currentTimeSec > abLoop.a + 0.8) {
                    setAbLoop({ a: abLoop.a, b: currentTimeSec });
                    seekTo(abLoop.a, true);
                  }
                } else {
                  setAbLoop({ a: null, b: null });
                }
              }}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 tabular-nums ${
                abLoop.a !== null
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Repeat size={14} />
              <span>
                {abLoop.a === null
                  ? 'วน A–B'
                  : abLoop.b === null
                  ? `จุด A (${formatTimeMMSS(abLoop.a)}) → ตั้งจุด B`
                  : `วน ${formatTimeMMSS(abLoop.a)}–${formatTimeMMSS(abLoop.b)} (ล้าง)`}
              </span>
            </button>
          </div>

          {/* 5-Minute Segment Timeline Bar — Shown for Local MP4 OR multi-chunk YouTube AI fallback */}
          {(showMp4AudioChunkBar || (showYouTubeAiFallbackChunkBar && session.totalChunks > 1)) && (
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-extrabold text-slate-900">
                  {showMp4AudioChunkBar
                    ? `เลือกช่วงถอดเสียง MP4 ทีละ 5 นาที (${session.cachedChunkIndices.length}/${session.totalChunks} ช่วงพร้อมใช้ฟรี)`
                    : `เลือกช่วงให้ AI ถอดเสียง YouTube ทีละ 5 นาที (${session.cachedChunkIndices.length}/${session.totalChunks} ช่วงพร้อมใช้ฟรี)`}
                </span>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  เวลาปัจจุบัน {formatTimeMMSS(currentTimeSec)}
                </span>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {chunkIndicesArray.map((idx) => {
                  const isCached = Boolean(session.chunks[idx]);
                  const isSelected = selectedChunkIdx === idx;
                  const isUnlocking = unlockingChunkIdx === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setSelectedChunkIdx(idx);
                        if (isCached) {
                          seekTo(idx * CINEMA_CHUNK_DURATION_SEC, false);
                        }
                      }}
                      className={`shrink-0 min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all tabular-nums ${
                        isSelected
                          ? isCached
                            ? 'bg-sky-50 border-sky-400 text-sky-950 ring-1 ring-sky-300'
                            : 'bg-slate-900 border-slate-900 text-white'
                          : isCached
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900 hover:border-emerald-400'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <div className="text-[11px] font-extrabold flex items-center gap-1.5">
                        {isUnlocking ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : isCached ? (
                          <CheckCircle2 size={12} className={isSelected ? 'text-sky-600' : 'text-emerald-600'} />
                        ) : (
                          <Lock size={11} className="opacity-70" />
                        )}
                        <span>ช่วง {idx + 1}</span>
                      </div>
                      <div className="text-[10px] opacity-80 mt-0.5">
                        {formatChunkRangeLabel(idx, session.durationSec)} · {isCached ? 'ฟรี' : '5 เครดิต'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT ZONE (40% -> 5/12): Dialogue Sync, Expressions, Quiz & Bookmarks */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-2xs flex flex-col overflow-hidden lg:max-h-[calc(100vh-140px)]">
          {/* Study Tabs */}
          <div className="px-3 pt-3 pb-2 border-b border-slate-200 flex items-center gap-1 overflow-x-auto bg-slate-50/60 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('dialogue')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'dialogue'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              บทพูด ({displayLines.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('practice')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1 cursor-pointer ${
                activeTab === 'practice'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              <Mic size={13} />
              <span>ฝึกฟัง-พูด</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('discuss')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1 cursor-pointer ${
                activeTab === 'discuss'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              <MessageSquare size={13} />
              <span>คุยจากคลิป</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('expressions')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'expressions'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              สำนวน ({allKeyExpressions.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bookmarks')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeTab === 'bookmarks'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              คั่นไว้ ({bookmarks.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1 cursor-pointer ${
                activeTab === 'editor'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 hover:bg-slate-200/60'
              }`}
            >
              <SlidersHorizontal size={13} />
              <span>ซิงค์ซับ</span>
            </button>
          </div>

          {/* TAB 1: DIALOGUE SYNC (Karaoke-Style Auto/Free Scroll, Center Focus, Inline Edit & Missing-Line Detection) */}
          {activeTab === 'dialogue' && (
            <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Top Scroll-Mode & Quick-Add Bar (exact Karaoke parity) */}
              {displayLines.length > 0 && (
                <div className="px-3.5 py-2 border-b border-slate-100 bg-slate-50/90 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {cinemaTranslationAnalysis.isComplete ? (
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                        <CheckCircle2 size={11} />
                        <span>แปลครบทุกท่อน ({cinemaTranslationAnalysis.meaningfulCount}/{cinemaTranslationAnalysis.meaningfulCount})</span>
                      </span>
                    ) : cinemaTranslationAnalysis.hasAnyThai &&
                      cinemaTranslationAnalysis.incompleteItems.length > 0 ? (
                      <span className="inline-flex items-center gap-1 font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                        <Sparkles size={11} />
                        <span>ขาด {cinemaTranslationAnalysis.incompleteItems.length} ท่อน</span>
                      </span>
                    ) : (
                      <span className="truncate">แตะเวลาเพื่อซิงก์ · แตะดินสอเพื่อแก้ไข</span>
                    )}
                  </div>

                  <div className="inline-flex items-center bg-white border border-slate-200 rounded-xl p-0.5 shadow-2xs shrink-0">
                    <button
                      type="button"
                      onClick={() => scrollBackToActiveDialogue(true)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        scrollMode === 'auto'
                          ? 'bg-sky-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="เลื่อนบทพูดตามท่อนปัจจุบันอัตโนมัติให้อยู่กลางจอ"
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
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                        scrollMode === 'free'
                          ? 'bg-slate-900 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="เลื่อนดูบทพูดเองได้อิสระโดยไม่ดึงกลับอัตโนมัติ"
                    >
                      <Hand size={11} />
                      <span>เลื่อนดูอิสระ</span>
                    </button>
                  </div>
                </div>
              )}

              <div
                ref={dialogueScrollRef}
                onWheel={handleManualDialogueScroll}
                onTouchMove={handleManualDialogueScroll}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain scroll-smooth p-3.5 space-y-2.5 min-h-[380px]"
              >
                {displayLines.length > 0 ? (
                  <>
                    {/* Case A: Partially Translated / Missing-Lines Detection Banner (exact Karaoke parity) */}
                    {!showMp4AudioChunkBar &&
                      cinemaTranslationAnalysis.hasAnyThai &&
                      cinemaTranslationAnalysis.incompleteItems.length > 0 && (
                        <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-3 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5 text-xs text-amber-950">
                              <div className="font-extrabold flex items-center gap-1.5">
                                <Sparkles size={13} className="text-amber-600 shrink-0" />
                                <span>
                                  ตรวจพบ {cinemaTranslationAnalysis.incompleteItems.length} ท่อนที่ยังแปลหรือคำอ่านไม่ครบ
                                </span>
                              </div>
                              <div className="text-[11px] text-amber-900/90 leading-snug">
                                (ท่อน{' '}
                                {cinemaTranslationAnalysis.incompleteItems
                                  .slice(0, 5)
                                  .map((item) => `#${item.idx + 1}`)
                                  .join(', ')}
                                {cinemaTranslationAnalysis.incompleteItems.length > 5
                                  ? ` และอีก ${cinemaTranslationAnalysis.incompleteItems.length - 5} ท่อน`
                                  : ''}
                                ) — กดแปลเฉพาะท่อนที่ขาดได้ทันทีโดยไม่ต้องแปลใหม่ทั้งคลิป
                              </div>
                            </div>
                            {unlockingChunkIdx !== null && (
                              <Loader2 size={15} className="animate-spin text-amber-600 shrink-0 mt-0.5" />
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={unlockingChunkIdx !== null}
                            onClick={() =>
                              void handleTranslateSpecificCinemaLines(
                                cinemaTranslationAnalysis.allIncompleteLines
                              )
                            }
                            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {unlockingChunkIdx !== null ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Sparkles size={13} />
                            )}
                            <span>
                              แปลเฉพาะท่อนที่ยังไม่ครบทั้งหมด ({cinemaTranslationAnalysis.incompleteItems.length} ท่อน ·{' '}
                              {packSummary.packCount} ชุด)
                            </span>
                          </button>
                        </div>
                      )}

                    {/* Case B: Full Subtitle-Pack Translation Banner (when 0 lines translated yet) */}
                    {!showMp4AudioChunkBar &&
                      !cinemaTranslationAnalysis.hasAnyThai &&
                      packSummary.packCount > 0 && (
                        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5">
                              <div className="text-xs font-extrabold text-indigo-950">
                                พบซับที่ยังไม่แปล {packSummary.lineCount} บรรทัด ({packSummary.packCount} ชุดซับ)
                              </div>
                              <div className="text-[11px] text-indigo-800/90 leading-snug">
                                {unlockProgressText ||
                                  'คิดตามปริมาณซับจริง 1 เครดิต/ชุด (≤60 บรรทัด / 2,500 ตัวอักษร) หรือใช้โควต้า BYOK ฟรี 5 ชุด/รอบ'}
                              </div>
                            </div>
                            {unlockingChunkIdx !== null && (
                              <Loader2 size={16} className="animate-spin text-indigo-600 shrink-0 mt-0.5" />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {translateByokQuota.hasKey &&
                            translateByokQuota.remaining > 0 &&
                            translateByokQuota.remaining < packSummary.packCount ? (
                              <>
                                <button
                                  type="button"
                                  disabled={unlockingChunkIdx !== null}
                                  onClick={() =>
                                    requestTranslateSubtitles(
                                      untranslatedLines.map((l) => ({
                                        startSec: l.startSec,
                                        endSec: l.endSec,
                                        text: l.text,
                                        speaker: l.speaker,
                                      })),
                                      allRawSubtitleLines.length > 0 ? 'youtube_cc' : 'script_paste',
                                      'byok_partial'
                                    )
                                  }
                                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <Sparkles size={13} />
                                  <span>
                                    แปลตาม BYOK ที่เหลือ (
                                    {packSummary.packs
                                      .slice(0, translateByokQuota.remaining)
                                      .reduce((s, p) => s + p.length, 0)}{' '}
                                    บรรทัดแรก · ฟรี {translateByokQuota.remaining}/{translateByokQuota.limit} ชุด)
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={unlockingChunkIdx !== null}
                                  onClick={() =>
                                    requestTranslateSubtitles(
                                      untranslatedLines.map((l) => ({
                                        startSec: l.startSec,
                                        endSec: l.endSec,
                                        text: l.text,
                                        speaker: l.speaker,
                                      })),
                                      allRawSubtitleLines.length > 0 ? 'youtube_cc' : 'script_paste',
                                      'paid_all'
                                    )
                                  }
                                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-100 border border-indigo-300 disabled:opacity-50 text-indigo-900 text-[11px] font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <span>
                                    แปลทั้งหมด {packSummary.lineCount} บรรทัด ({packSummary.creditCost} เครดิต)
                                  </span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={unlockingChunkIdx !== null}
                                onClick={() =>
                                  requestTranslateSubtitles(
                                    untranslatedLines.map((l) => ({
                                      startSec: l.startSec,
                                      endSec: l.endSec,
                                      text: l.text,
                                      speaker: l.speaker,
                                    })),
                                    allRawSubtitleLines.length > 0 ? 'youtube_cc' : 'script_paste'
                                  )
                                }
                                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                {unlockingChunkIdx !== null ? (
                                  <Loader2 size={14} className="animate-spin" />
                                ) : (
                                  <Sparkles size={14} />
                                )}
                                <span>
                                  {translateByokQuota.hasKey && translateByokQuota.remaining >= packSummary.packCount
                                    ? `แปลทั้งหมด ${packSummary.lineCount} บรรทัดด้วย BYOK (ฟรี ${packSummary.packCount}/${translateByokQuota.limit} ชุด)`
                                    : `แปลทั้งหมด ${packSummary.lineCount} บรรทัดด้วย AI (${packSummary.creditCost} เครดิต)`}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pb-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>แตะคำใดก็ได้เพื่อแปล &amp; เก็บลงสมุด SRS ฟรี</span>
                        {savedWordsInClip.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => setHighlightSrsInSubs((v) => !v)}
                              className={`font-bold cursor-pointer ${
                                highlightSrsInSubs ? 'text-amber-700' : 'text-slate-400'
                              }`}
                              title="คลิกเพื่อเปิด/ปิดไฮไลต์คำจากสมุด SRS บนซับ"
                            >
                              ไฮไลต์ศัพท์ SRS ({savedWordsInClip.length})
                            </button>
                          </>
                        )}
                      </div>
                      {onNavigateTab && (
                        <button
                          type="button"
                          onClick={() => onNavigateTab('study_hub')}
                          className="font-bold text-sky-700 hover:underline shrink-0 cursor-pointer"
                        >
                          เปิดสมุด SRS
                        </button>
                      )}
                    </div>

                    {displayLines.map((line, lineIdx) => {
                      const isActive = activeLine?.id === line.id;
                      const isLooping = loopLineId === line.id;
                      const bmId = `${session.videoKey}_${Math.round(line.startSec * 10)}`;
                      const isBookmarked = bookmarkedLineKeys.has(bmId);
                      const isShadowing = shadowingLineId === line.id;
                      const isEditingThisLine = editingLineId === line.id;
                      const isEditingThisTime = editingTimeLineId === line.id;
                      const incompleteInfo = cinemaTranslationAnalysis.incompleteById.get(line.id);
                      const isTranslatingThisLine = translatingLineIds.has(line.id);
                      const { wordTimings, readingTimings } = buildLineTokenTimings(line, session.language);
                      // Compute silky 0..100% progress bar synced to exact line transition timestamp
                      let lineSweepPct = 0;
                      if (isActive) {
                        const nextLine = displayLines[lineIdx + 1];
                        const visualStart = Math.max(0, line.startSec - 0.15);
                        const nextSwitchSec = nextLine
                          ? Math.max(visualStart + 0.35, nextLine.startSec - 0.15)
                          : Math.max(visualStart + 0.6, line.endSec);
                        const visualEnd = nextLine
                          ? nextSwitchSec - line.endSec > 1.2
                            ? Math.max(visualStart + 0.4, line.endSec)
                            : nextSwitchSec
                          : Math.max(visualStart + 0.6, line.endSec);
                        const span = Math.max(0.35, visualEnd - visualStart);
                        lineSweepPct = Math.max(
                          0,
                          Math.min(100, ((currentTimeSec - visualStart) / span) * 100)
                        );
                      }

                      return (
                        <div
                          key={line.id}
                          ref={(el) => {
                            lineElRefs.current[line.id] = el;
                            if (isActive) activeLineElRef.current = el;
                          }}
                          onClick={() => {
                            if (!isEditingThisLine && !isEditingThisTime) {
                              seekTo(line.startSec, true);
                            }
                          }}
                          className={`relative rounded-2xl border p-3.5 cursor-pointer transition-all space-y-1.5 ${
                            isActive
                              ? 'bg-sky-50/90 border-sky-300 shadow-xs'
                              : isEditingThisLine
                              ? 'bg-indigo-50/40 border-indigo-300 shadow-xs'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {isActive && (
                            <div className="absolute left-0 top-2.5 bottom-2.5 w-1 rounded-r-full bg-sky-600" />
                          )}

                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <div
                              className="relative flex items-center gap-1.5 min-w-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => openQuickTimeEditorForLine(line)}
                                title="แตะเพื่อแก้เวลาท่อนนี้ หรือซิงก์ตามคลิปทันที"
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-mono text-[11px] font-bold border transition-all tabular-nums cursor-pointer ${
                                  isEditingThisTime
                                    ? 'bg-sky-600 border-sky-600 text-white shadow-xs'
                                    : 'bg-slate-50 border-slate-200/80 hover:border-sky-300 hover:bg-sky-50 text-slate-500 hover:text-sky-700'
                                }`}
                              >
                                <Clock size={10} className="opacity-80" />
                                <span>{formatTimeMMSS(line.startSec)}</span>
                              </button>
                              <span className="text-[10px] font-mono text-slate-400">#{lineIdx + 1}</span>
                              {line.speaker && (
                                <>
                                  <span>·</span>
                                  <span className="font-bold text-sky-700 truncate">{line.speaker}</span>
                                </>
                              )}

                              {/* Inline Quick Time Sync Popover (exact Karaoke parity) */}
                              {isEditingThisTime && (
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  className="absolute left-0 top-7 z-30 w-64 rounded-2xl bg-white border border-slate-200 shadow-xl p-3 space-y-2.5 text-left"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-extrabold text-slate-800">
                                      แก้เวลาท่อนที่ #{lineIdx + 1}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setEditingTimeLineId(null)}
                                      className="p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                                    >
                                      <X size={13} />
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      const liveSec = Math.max(0, Math.round(getPreciseTimeSec() * 100) / 100);
                                      setEditingTimeLineId(null);
                                      void handleQuickUpdateLineTime(line.id, liveSec);
                                    }}
                                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold shadow-xs transition-all cursor-pointer"
                                  >
                                    <Clock size={13} />
                                    <span>ซิงก์ตอนนี้ ({formatKaraokeTimestamp(Math.max(0, currentTimeSec), true)})</span>
                                  </button>

                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={editingTimeValue}
                                      onChange={(e) => {
                                        setEditingTimeValue(e.target.value);
                                        setEditingTimeError(null);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') applyQuickTimeInputForLine(line.id);
                                        if (e.key === 'Escape') setEditingTimeLineId(null);
                                      }}
                                      placeholder="01:24.5"
                                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-mono text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => applyQuickTimeInputForLine(line.id)}
                                      className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 cursor-pointer"
                                    >
                                      <Check size={14} />
                                    </button>
                                  </div>

                                  {editingTimeError && (
                                    <p className="text-[10px] font-semibold text-rose-600">{editingTimeError}</p>
                                  )}

                                  <div className="grid grid-cols-4 gap-1">
                                    {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                                      <button
                                        key={delta}
                                        type="button"
                                        onClick={() => {
                                          const next = Math.max(0, Math.round((line.startSec + delta) * 100) / 100);
                                          setEditingTimeValue(formatKaraokeTimestamp(next, true));
                                          void handleQuickUpdateLineTime(line.id, next);
                                        }}
                                        className="py-1 rounded-lg bg-slate-100 hover:bg-sky-50 text-slate-700 hover:text-sky-700 text-[10px] font-bold transition-colors cursor-pointer"
                                      >
                                        {delta > 0 ? `+${delta}s` : `${delta}s`}
                                      </button>
                                    ))}
                                  </div>

                                  <div className="pt-1.5 border-t border-slate-100 flex flex-col gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openEditorAtLine(lineIdx, 'word')}
                                      className="w-full inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-[11px] font-extrabold text-sky-700 cursor-pointer"
                                    >
                                      <Sparkles size={11} />
                                      <span>เคาะซิงค์ทีละคำสำหรับท่อนนี้</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openEditorAtLine(lineIdx, 'line')}
                                      className="w-full inline-flex items-center justify-center gap-1 text-[11px] font-bold text-slate-600 hover:text-sky-700 cursor-pointer"
                                    >
                                      <Pencil size={11} />
                                      <span>เปิดโหมดแก้ไขเต็ม / จับเวลาหลายท่อน</span>
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>

                            <div
                              className="flex items-center gap-0.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => openInlineLineEditor(line)}
                                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                  isEditingThisLine
                                    ? 'bg-indigo-600 text-white'
                                    : 'text-slate-400 hover:text-indigo-700 hover:bg-indigo-50'
                                }`}
                                title="แก้ไข / เพิ่ม / ลบท่อนบทพูดนี้"
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setLoopLineId((cur) => (cur === line.id ? null : line.id));
                                  seekTo(line.startSec, true);
                                }}
                                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                  isLooping
                                    ? 'bg-sky-600 text-white'
                                    : 'text-slate-400 hover:text-sky-700 hover:bg-slate-100'
                                }`}
                                title="วนซ้ำประโยคนี้"
                              >
                                <Repeat size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => startShadowingLine(line)}
                                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                  isShadowing
                                    ? 'bg-rose-600 text-white animate-pulse'
                                    : 'text-slate-400 hover:text-rose-600 hover:bg-slate-100'
                                }`}
                                title="ฝึกพูดตามประโยคนี้ (Shadowing)"
                              >
                                {isShadowing ? <MicOff size={13} /> : <Mic size={13} />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleBookmarkLine(line)}
                                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                  isBookmarked
                                    ? 'text-amber-600 bg-amber-50'
                                    : 'text-slate-400 hover:text-amber-600 hover:bg-slate-100'
                                }`}
                                title="คั่นประโยคเด็ดไว้ทบทวน"
                              >
                                {isBookmarked ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}
                              </button>
                            </div>
                          </div>

                          {/* Inline Line Editor Drawer (Edit text / reading / Thai / Insert / Delete / Translate) */}
                          {isEditingThisLine && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="rounded-xl bg-white border border-indigo-200 p-2.5 space-y-2 shadow-xs"
                            >
                              <div className="space-y-1.5">
                                <input
                                  type="text"
                                  value={editingLineDraft.text}
                                  onChange={(e) =>
                                    setEditingLineDraft((d) => ({ ...d, text: e.target.value }))
                                  }
                                  placeholder="บทพูดต้นฉบับ..."
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 focus:bg-white border border-slate-200 focus:border-indigo-400 text-xs font-bold text-slate-900 focus:outline-none"
                                />
                                <input
                                  type="text"
                                  value={editingLineDraft.reading}
                                  onChange={(e) =>
                                    setEditingLineDraft((d) => ({ ...d, reading: e.target.value }))
                                  }
                                  placeholder="คำอ่าน / พินอิน..."
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 focus:bg-white border border-slate-200 focus:border-indigo-400 text-xs text-sky-700 focus:outline-none"
                                />
                                <input
                                  type="text"
                                  value={editingLineDraft.thaiTranslation}
                                  onChange={(e) =>
                                    setEditingLineDraft((d) => ({
                                      ...d,
                                      thaiTranslation: e.target.value,
                                    }))
                                  }
                                  placeholder="คำแปลไทย..."
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 focus:bg-white border border-slate-200 focus:border-indigo-400 text-xs text-slate-700 focus:outline-none"
                                />
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveInlineLineEdit(line.id, false)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-extrabold cursor-pointer"
                                  >
                                    <Save size={12} />
                                    <span>บันทึก (ฟรี)</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={unlockingChunkIdx !== null}
                                    onClick={() => void handleSaveInlineLineEdit(line.id, true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-[11px] font-extrabold disabled:opacity-50 cursor-pointer"
                                  >
                                    <Sparkles size={12} />
                                    <span>บันทึก &amp; แปลท่อนนี้</span>
                                  </button>
                                </div>

                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleInsertDialogueLine(line.id)}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-bold cursor-pointer"
                                    title="แทรกท่อนใหม่ด้านล่างท่อนนี้"
                                  >
                                    <Plus size={12} />
                                    <span>แทรกท่อน</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteDialogueLine(line.id)}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold cursor-pointer"
                                    title="ลบท่อนนี้"
                                  >
                                    <Trash2 size={12} />
                                    <span>ลบ</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingLineId(null)}
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                                    title="ปิด"
                                  >
                                    <X size={13} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                        {/* Reading / Pinyin Row with Smooth Blue Sweep */}
                        {readingTimings.length > 0 && (
                          <div className="text-xs font-medium leading-relaxed flex flex-wrap gap-x-1">
                            {readingTimings.map((rt, rIdx) => {
                              const pct = isActive
                                ? tokenSweepProgress(currentTimeSec, rt.startSec, rt.endSec)
                                : 0;
                              return (
                                <span
                                  key={rIdx}
                                  className={isActive ? 'bg-clip-text text-transparent' : 'text-sky-700'}
                                  style={
                                    isActive
                                      ? {
                                          backgroundImage: `linear-gradient(90deg, #0284C7 ${pct}%, #64748B ${pct}%)`,
                                        }
                                      : undefined
                                  }
                                >
                                  {rt.text}
                                </span>
                              );
                            })}
                          </div>
                        )}

                        {/* Spoken Line with Clickable Words, SRS Highlighting & Smooth Blue Sweep */}
                        <div
                          className="text-sm font-extrabold leading-snug flex flex-wrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {wordTimings.map((wt, wIdx) => {
                            const pct = isActive
                              ? tokenSweepProgress(currentTimeSec, wt.startSec, wt.endSec)
                              : 0;
                            const matchWs = wt.text.match(/^([\s\S]*?)(\s*)$/);
                            const coreText = matchWs ? matchWs[1] : wt.text;
                            const trailWs = matchWs ? matchWs[2] : '';
                            const clean = cleanCinemaWord(wt.text);
                            const srsMatch =
                              highlightSrsInSubs && clean
                                ? findSrsMatchForToken(
                                    wt.text,
                                    line.text,
                                    session.language,
                                    savedSrsMap
                                  )
                                : null;
                            return (
                              <span key={wIdx} className="inline-flex items-baseline">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (clean) void handleOpenWordPopup(wt.text, line);
                                    else seekTo(line.startSec, true);
                                  }}
                                  title={
                                    srsMatch
                                      ? `คำในสมุด SRS: ${srsMatch.meaningTh}`
                                      : clean
                                      ? 'แตะเพื่อแปลและบันทึกเข้าสมุด SRS'
                                      : undefined
                                  }
                                  className={`text-left whitespace-pre ${
                                    srsMatch
                                      ? 'bg-amber-100/90 text-amber-950 border-b-2 border-amber-400 rounded-sm px-0.5 hover:bg-amber-200/80'
                                      : isActive
                                      ? 'bg-clip-text text-transparent'
                                      : 'text-slate-900 hover:text-sky-700'
                                  } ${clean ? 'hover:underline cursor-pointer' : ''}`}
                                  style={
                                    isActive && !srsMatch
                                      ? {
                                          backgroundImage: `linear-gradient(90deg, #0284C7 ${pct}%, #0F172A ${pct}%)`,
                                        }
                                      : undefined
                                  }
                                >
                                  {coreText}
                                </button>
                                {trailWs && (
                                  <span className="whitespace-pre select-none" aria-hidden="true">
                                    {trailWs}
                                  </span>
                                )}
                              </span>
                            );
                          })}
                        </div>

                        {/* Thai Translation */}
                        {line.thaiTranslation && (
                          <div
                            onClick={(e) => {
                              if (blurThai) {
                                e.stopPropagation();
                                setRevealedLineIds((prev) => new Set(prev).add(line.id));
                              }
                            }}
                            className={`text-xs text-slate-600 leading-relaxed ${
                              blurThai && !revealedLineIds.has(line.id)
                                ? 'blur-xs select-none'
                                : ''
                            }`}
                          >
                            {line.thaiTranslation}
                          </div>
                        )}

                        {/* Slang / Cultural Note */}
                        {line.slangNote && (
                          <div className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200/70 rounded-xl px-2.5 py-1.5 leading-relaxed">
                            <span className="font-bold">เกร็ดภาษาในฉาก:</span> {line.slangNote}
                          </div>
                        )}

                        {/* Shadowing Result Feedback with Word-by-Word Diff */}
                        {shadowingResult?.lineId === line.id && (
                          <div
                            className="text-[11px] rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 space-y-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 truncate">
                                <span className="text-slate-500">คุณพูดว่า: </span>
                                <span className="font-bold text-slate-800">
                                  {shadowingResult.transcript}
                                </span>
                              </div>
                              <span
                                className={`font-extrabold tabular-nums shrink-0 ${
                                  shadowingResult.score >= 75
                                    ? 'text-emerald-700'
                                    : shadowingResult.score >= 45
                                    ? 'text-amber-700'
                                    : 'text-rose-600'
                                }`}
                              >
                                {shadowingResult.score}%
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {shadowingResult.diff.tokens.map((tok, tIdx) => (
                                <span
                                  key={tIdx}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold inline-flex items-center gap-0.5 ${
                                    tok.matched
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                                  }`}
                                >
                                  {tok.matched ? <Check size={9} /> : <X size={9} />}
                                  <span>{tok.target}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Per-Line Single-Sentence AI Translate CTA (exact Karaoke parity when translation/reading is missing) */}
                          {incompleteInfo && !isEditingThisLine && (
                            <div
                              className="pt-1 flex items-center gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={isTranslatingThisLine || unlockingChunkIdx !== null}
                                onClick={() => void handleTranslateSpecificCinemaLines([line])}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-500 text-amber-800 hover:text-white border border-amber-200 hover:border-amber-500 text-[11px] font-bold transition-all disabled:opacity-60 cursor-pointer"
                              >
                                {isTranslatingThisLine ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Sparkles size={11} />
                                )}
                                <span>
                                  {isTranslatingThisLine
                                    ? 'กำลังแปลท่อนนี้...'
                                    : incompleteInfo.missingThai
                                    ? 'ยังไม่มีคำแปล • แปลท่อนนี้'
                                    : 'ขาดคำอ่าน • แปลท่อนนี้'}
                                </span>
                              </button>
                            </div>
                          )}

                          {/* Silky-smooth GPU-accelerated 60fps active-line progress bar (starts on empty track, reaches 100% right at transition, freezes immediately on pause) */}
                          {isActive && (
                            <div className="w-full h-1.5 bg-slate-200/85 rounded-full overflow-hidden mt-2">
                              <div
                                className="h-full w-full rounded-full bg-sky-500 will-change-transform"
                                style={{
                                  transform: `scaleX(${Math.max(0, Math.min(1, lineSweepPct / 100))})`,
                                  transformOrigin: 'left center',
                                }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Quick Add New Dialogue Line + Bottom Padding so Final Lines Center Cleanly */}
                    <button
                      type="button"
                      onClick={() => void handleInsertDialogueLine()}
                      className="w-full py-2.5 rounded-2xl border-2 border-dashed border-slate-200 hover:border-sky-300 hover:bg-sky-50/40 text-xs font-bold text-slate-500 hover:text-sky-700 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Plus size={14} />
                      <span>เพิ่มบทพูดท่อนใหม่ที่เวลาปัจจุบัน ({formatTimeMMSS(currentTimeSec)})</span>
                    </button>
                    <div className="h-24" />
                  </>
                ) : (
                /* Empty Dialogue Panel (No subtitles yet OR MP4 chunk needs transcription) */
                <div className="p-5 text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-sky-50 border border-sky-100 text-sky-600 flex items-center justify-center mx-auto">
                    {unlockingChunkIdx !== null ? (
                      <Loader2 size={24} className="animate-spin" />
                    ) : (
                      <Sparkles size={24} />
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <h3 className="text-sm font-extrabold text-slate-900">
                      {showMp4AudioChunkBar
                        ? `ช่วงที่ ${selectedChunkIdx + 1} (${formatChunkRangeLabel(selectedChunkIdx, session.durationSec)}) ยังไม่ได้ถอดเสียง`
                        : showYouTubeAiFallbackChunkBar && session.totalChunks > 1
                        ? `ช่วงที่ ${selectedChunkIdx + 1} (${formatChunkRangeLabel(selectedChunkIdx, session.durationSec)}) ยังไม่มีซับไตเติล`
                        : 'คลิปนี้ยังไม่มีซับไตเติลอัตโนมัติ'}
                    </h3>

                    {showYouTubeAiFallbackChunkBar && session.captionFetchMessage && !unlockProgressText && (
                      <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 max-w-sm mx-auto leading-relaxed">
                        {session.captionFetchMessage}
                      </div>
                    )}

                    <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                      {unlockProgressText ||
                        (showMp4AudioChunkBar
                          ? 'กดถอดเสียงอัตโนมัติช่วง 5 นาทีนี้ (5 เครดิต หรือ BYOK 1 ช่วง/รอบ) หรือใส่ซับ/นำเข้าไฟล์ .SRT เองแบบคาราโอเกะได้เลยครับ'
                          : showYouTubeAiFallbackChunkBar
                          ? 'เลือกให้ AI ถอดบทพูดและแปลไทยจากลิงก์ YouTube ช่วงนี้ได้เลย (แคชเก็บไว้ให้ดูซ้ำฟรีตลอดไป) หรือวางบทพูด/นำเข้าไฟล์ .SRT เองได้ฟรีครับ'
                          : 'กดเล่นวิดีโอทางซ้ายเพื่อดูได้ทันที — หรือวางซับ/นำเข้าไฟล์ .SRT แล้วซิงค์เวลาแบบคาราโอเกะได้ฟรี (แปลไทยด้วย AI เพียง 1 เครดิต/ชุดซับ ≤60 บรรทัด หรือ BYOK 5 ชุด/รอบ)')}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2 max-w-xs mx-auto">
                    {showYouTubeAiFallbackChunkBar && (
                      <button
                        type="button"
                        disabled={unlockingChunkIdx !== null}
                        onClick={() => void executeTranscribeYouTubeChunk(selectedChunkIdx, false)}
                        className="min-h-[44px] px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        {unlockingChunkIdx === selectedChunkIdx ? (
                          <Loader2 size={16} className="animate-spin" />
                        ) : (
                          <Sparkles size={16} />
                        )}
                        <span>
                          ให้ AI ถอดบทพูด + แปลไทยช่วงนี้ ({formatChunkRangeLabel(selectedChunkIdx, session.durationSec)}) · BYOK / 5 เครดิต
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setActiveTab('editor')}
                      className={`min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                        showYouTubeAiFallbackChunkBar
                          ? 'bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-800'
                          : 'bg-sky-600 hover:bg-sky-700 text-white'
                      }`}
                    >
                      <SlidersHorizontal size={15} />
                      <span>ใส่ซับเอง & ซิงค์เวลาแบบคาราโอเกะ (ฟรี)</span>
                    </button>

                    {showMp4AudioChunkBar && (
                      <button
                        type="button"
                        disabled={unlockingChunkIdx !== null}
                        onClick={() => requestUnlockChunk(selectedChunkIdx)}
                        className="min-h-[44px] px-4 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 disabled:opacity-50 text-indigo-800 text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        {unlockingChunkIdx === selectedChunkIdx ? (
                          <Loader2 size={16} className="animate-spin" />
                        ) : (
                          <Sparkles size={16} />
                        )}
                        <span>ถอดเสียง + แปลช่วง 5 นาทีนี้ (5 เครดิต / BYOK)</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowSrtImporter((v) => !v)}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <FileUp size={15} />
                      <span>นำเข้าไฟล์ .SRT/.VTT แล้วแปลทันที</span>
                    </button>
                  </div>

                  {showSrtImporter && (
                    <div className="text-left rounded-2xl border border-slate-200 p-3.5 bg-slate-50 space-y-2.5 mt-3">
                      <input
                        ref={srtFileInputRef}
                        type="file"
                        accept=".srt,.vtt,.txt"
                        onChange={handleInlineSrtFile}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => srtFileInputRef.current?.click()}
                        className="w-full min-h-[44px] rounded-xl bg-white border border-slate-300 hover:border-sky-400 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        เลือกไฟล์ซับ (.srt / .vtt) จากเครื่อง
                      </button>
                      <textarea
                        value={pasteScriptText}
                        onChange={(e) => setPasteScriptText(e.target.value)}
                        rows={4}
                        placeholder="หรือวางบทพูดทีละบรรทัดตรงนี้..."
                        className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500"
                      />
                      <button
                        type="button"
                        disabled={!pasteScriptText.trim() || unlockingChunkIdx !== null}
                        onClick={handleInlineScriptSubmit}
                        className="w-full min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-bold cursor-pointer"
                      >
                        แปลบทพูดที่วาง (1 เครดิต/ชุด ≤60 บรรทัด หรือ BYOK)
                      </button>
                    </div>
                  )}
                </div>
              )}
              </div>

              {/* Floating Return-to-Active-Line Button (exact Karaoke parity) */}
              {(scrollMode === 'free' || userScrolling) && activeLine && (
                <button
                  type="button"
                  onClick={() => scrollBackToActiveDialogue(false)}
                  className="absolute bottom-4 right-4 z-20 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold shadow-lg hover:bg-slate-800 transition-all cursor-pointer"
                >
                  <ArrowDownCircle size={15} />
                  <span>กลับไปท่อนปัจจุบัน</span>
                </button>
              )}
            </div>
          )}

          {/* TAB 1B: KARAOKE-STYLE MANUAL SUBTITLE & LINE/WORD TIMING EDITOR (FULL VIDEO SEAMLESS) */}
          {activeTab === 'editor' && (
            <CinemaTimingEditor
              key={`${session.videoKey}_full_${unifiedLines.length}_${editorDeepLink.nonce}`}
              language={session.language}
              durationSec={session.durationSec}
              chunkIndex={0}
              initialLines={unifiedLines}
              currentTimeSec={currentTimeSec}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              isTranslating={unlockingChunkIdx !== null}
              initialFocusIndex={editorDeepLink.focusIndex}
              initialEditorTab={editorDeepLink.tab}
              translatingLineIndices={
                new Set(
                  unifiedLines
                    .map((l, idx) => (translatingLineIds.has(l.id) ? idx : -1))
                    .filter((idx) => idx >= 0)
                )
              }
              getPreciseTimeSec={getPreciseTimeSec}
              onSeekTo={seekTo}
              onTogglePlay={togglePlayPause}
              onChangePlaybackRate={applyPlaybackRate}
              onSaveLines={(lines) => void handleSaveManualEditorLines(lines)}
              onSaveAndTranslateAi={(lines) => void handleSaveAndTranslateEditorLines(lines)}
              onTranslateSingleDraftLine={(lineIdx, allDraftLines) => {
                const target = allDraftLines[lineIdx];
                if (target) {
                  void handleTranslateSpecificCinemaLines([target], allDraftLines);
                }
              }}
              onClose={() => setActiveTab('dialogue')}
            />
          )}

          {/* TAB 2: SCENE EXPRESSIONS DECK */}
          {activeTab === 'expressions' && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-[380px]">
              {allKeyExpressions.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 space-y-2">
                  <BookOpen size={28} className="mx-auto text-slate-300" />
                  <p className="font-bold text-slate-700">ยังไม่มีคลังสำนวนในคลิปนี้</p>
                  <p>ปลดล็อกบทพูดอย่างน้อย 1 ช่วง เพื่อให้ AI สกัดสำนวนและสแลงเด่นจากฉากให้อัตโนมัติครับ</p>
                </div>
              ) : (
                allKeyExpressions.map((expr, idx) => {
                  const isSaved = savedExpressions.has(expr.expression);
                  return (
                    <div
                      key={`${expr.expression}_${idx}`}
                      className="rounded-2xl border border-slate-200 p-3.5 space-y-1.5 bg-white"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-extrabold text-slate-900">
                            {expr.expression}
                          </div>
                          {expr.reading && (
                            <div className="text-xs text-sky-700 font-medium">{expr.reading}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleSaveExpressionToWordbook(expr)}
                          className={`min-h-[36px] px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 shrink-0 transition-colors ${
                            isSaved
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-sky-50 hover:bg-sky-100 text-sky-700'
                          }`}
                        >
                          {isSaved ? <Check size={12} /> : <BookOpen size={12} />}
                          <span>{isSaved ? 'บันทึกแล้ว' : 'เก็บลงสมุดศัพท์'}</span>
                        </button>
                      </div>
                      <div className="text-xs font-bold text-slate-800">
                        {expr.meaningTh}
                        {expr.registerTh && (
                          <span className="text-slate-400 font-medium"> · {expr.registerTh}</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 italic">“{expr.exampleLine}”</div>
                      {expr.usageTipTh && (
                        <div className="text-[11px] text-slate-600 pt-0.5">{expr.usageTipTh}</div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 3: PRACTICE LAB (DICTATION + CLOZE + GUIDED SHADOWING — 0 CREDITS!) */}
          {activeTab === 'practice' && (
            <CinemaPracticeLab
              lines={displayLines}
              language={session.language}
              playbackRate={playbackRate}
              savedSrsMap={savedSrsMap}
              onPlaySegment={playLineSegment}
              onPausePlayback={pausePlayback}
              onTapWord={(word, line) => void handleOpenWordPopup(word, line)}
            />
          )}

          {/* TAB 3B: DISCUSS THIS VIDEO WITH AI TUTOR */}
          {activeTab === 'discuss' && (
            <CinemaDiscussTab
              session={session}
              lines={displayLines}
              totalAvailableTranscriptLines={unifiedLines.length}
              expressions={allKeyExpressions}
              savedWordsInClip={savedWordsInClip}
              clipSummary={session.clipSummary}
              isSummarizingClip={isSummarizingClip}
              summarizeError={summarizeError}
              summaryByokQuota={summaryByokQuota}
              onSummarizeClip={() => void handleSummarizeClip(false)}
              onDiscussWithAiTutor={onAskAI}
              onOpenSrsWordbook={onNavigateTab ? () => onNavigateTab('study_hub') : undefined}
            />
          )}

          {/* TAB 4: BOOKMARKED QUOTES */}
          {activeTab === 'bookmarks' && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 min-h-[380px]">
              {bookmarks.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 space-y-2">
                  <Bookmark size={28} className="mx-auto text-slate-300" />
                  <p className="font-bold text-slate-700">ยังไม่มีประโยคที่คั่นไว้ในคลิปนี้</p>
                  <p>กดไอคอนที่คั่นหนังสือบนบรรทัดบทพูดที่ชอบ เพื่อเก็บไว้กดฟังย้อนหลังได้ทันทีครับ</p>
                </div>
              ) : (
                bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    onClick={() => seekTo(bm.startSec, true)}
                    className="rounded-2xl border border-slate-200 hover:border-sky-300 p-3.5 cursor-pointer space-y-1 bg-white"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-mono font-bold text-sky-700 tabular-nums">
                        {formatTimeMMSS(bm.startSec)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteCinemaBookmark(bm.id);
                          setBookmarks((prev) => prev.filter((x) => x.id !== bm.id));
                        }}
                        className="text-slate-400 hover:text-rose-600 p-1"
                        title="ลบที่คั่น"
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <div className="text-sm font-bold text-slate-900">{bm.text}</div>
                    {bm.reading && <div className="text-xs text-sky-700">{bm.reading}</div>}
                    <div className="text-xs text-slate-600">{bm.thaiTranslation}</div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Instant FREE One-Tap Word Dictionary & SRS Saver Modal */}
      {wordInspector && (
        <div
          className="fixed inset-0 z-[80] bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setWordInspector(null)}
        >
          <div
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl border border-slate-200 shadow-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header: Word + Reading + TTS + Close */}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xl font-extrabold text-slate-900">
                    {wordInspector.word}
                  </span>
                  <button
                    type="button"
                    onClick={() => speakWordTts(wordInspector.word)}
                    className="w-8 h-8 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 flex items-center justify-center cursor-pointer"
                    title="ฟังเสียงอ่านคำนี้"
                  >
                    <Volume2 size={15} />
                  </button>
                </div>
                {wordInspector.reading && (
                  <div className="text-xs font-semibold text-sky-700 mt-0.5">
                    {wordInspector.reading}
                  </div>
                )}
                {wordInspector.savedToWordbook && (
                  <div className="text-[11px] font-bold text-amber-700 mt-1">
                    อยู่ในสมุดคำศัพท์ SRS ของคุณแล้ว
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setWordInspector(null)}
                className="w-9 h-9 rounded-xl text-slate-400 hover:bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Instant Free Translation Box (Editable before saving to SRS) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-bold text-slate-700">คำแปลภาษาไทย (แปลด่วนฟรี)</span>
                {wordInspector.quickLoading && (
                  <span className="inline-flex items-center gap-1 text-sky-700 font-semibold">
                    <Loader2 size={11} className="animate-spin" /> กำลังแปล...
                  </span>
                )}
              </div>
              <input
                type="text"
                value={wordInspector.quickMeaningTh}
                onChange={(e) =>
                  setWordInspector((prev) =>
                    prev ? { ...prev, quickMeaningTh: e.target.value } : null
                  )
                }
                placeholder={
                  wordInspector.quickLoading
                    ? 'กำลังดึงคำแปล...'
                    : 'พิมพ์หรือแก้ไขคำแปลไทยก่อนบันทึกลงสมุด SRS'
                }
                className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 focus:bg-white px-3 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            {/* Clip Context Card (Sentence + Thai + Timestamp) */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                <span className="font-bold text-slate-700">
                  บริบทจากคลิป · {formatTimeMMSS(wordInspector.line.startSec)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    playLineSegment(
                      wordInspector.line.startSec,
                      wordInspector.line.endSec,
                      1
                    );
                  }}
                  className="font-bold text-sky-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Play size={11} fill="currentColor" />
                  <span>ฟังฉากนี้</span>
                </button>
              </div>
              <div className="text-xs font-bold text-slate-900 leading-relaxed">
                “{wordInspector.line.text}”
              </div>
              {wordInspector.line.thaiTranslation && (
                <div className="text-xs text-slate-600 leading-relaxed">
                  {wordInspector.line.thaiTranslation}
                </div>
              )}
            </div>

            {/* Primary 1-Tap Save / Update SRS Button */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveInspectedWord()}
                className={`flex-1 min-h-[44px] px-4 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                  wordInspector.savedToWordbook
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-sky-600 hover:bg-sky-700 text-white'
                }`}
              >
                {wordInspector.savedToWordbook ? <Check size={15} /> : <BookOpen size={15} />}
                <span>
                  {wordInspector.savedToWordbook
                    ? 'อัปเดตคำนี้ในสมุด SRS'
                    : 'บันทึกเข้าสมุด SRS พร้อมประโยคจากคลิป'}
                </span>
              </button>
              {wordInspector.savedToWordbook && (
                <button
                  type="button"
                  onClick={() => void handleRemoveInspectedWordFromSrs()}
                  className="min-h-[44px] px-3 rounded-xl border border-slate-200 hover:border-rose-300 hover:bg-rose-50 text-slate-500 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                  title="ลบออกจากสมุด SRS"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>

            {/* Optional AI Slang & Nuance Deep Dive (On-Demand) */}
            <div className="pt-2 border-t border-slate-200 space-y-2.5">
              {!wordInspector.result ? (
                <>
                  <button
                    type="button"
                    disabled={wordInspector.aiLoading}
                    onClick={() => void handleDeepDiveAiWord(false)}
                    className="w-full min-h-[42px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    {wordInspector.aiLoading ? (
                      <Loader2 size={15} className="animate-spin text-sky-600" />
                    ) : (
                      <Sparkles size={14} className="text-sky-600" />
                    )}
                    <span>
                      {wordInspector.aiLoading
                        ? 'กำลังวิเคราะห์สแลงและบริบทฉากนี้...'
                        : 'เจาะลึกสแลง & บริบทฉากนี้ด้วย AI (1 เครดิต / BYOK)'}
                    </span>
                  </button>
                  {wordInspector.error && (
                    <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
                      {wordInspector.error}
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="rounded-xl bg-sky-50 border border-sky-200 p-3 space-y-1">
                    <div className="font-bold text-sky-900">
                      ความหมายจริงในฉากนี้ · {wordInspector.result.registerTh}
                    </div>
                    <div className="text-sm font-extrabold text-slate-900">
                      {wordInspector.result.sceneMeaningTh}
                    </div>
                  </div>
                  <div className="space-y-1 text-slate-700">
                    <div>
                      <span className="font-bold text-slate-900">ความหมายตรงตัว: </span>
                      {wordInspector.result.literalMeaningTh}
                    </div>
                    <div>
                      <span className="font-bold text-slate-900">วิธีใช้แบบเจ้าของภาษา: </span>
                      {wordInspector.result.usageTipTh}
                    </div>
                    {wordInspector.result.example && (
                      <div className="text-slate-500 italic pt-0.5">
                        ตัวอย่างเพิ่ม: {wordInspector.result.example}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* BYOK / Credits Confirmation Modal */}
      <ByokQuotaFallbackModal
        isOpen={quotaModal.open}
        onClose={() =>
          setQuotaModal((prev) => ({
            ...prev,
            open: false,
            action: null,
            retryByokAction: null,
          }))
        }
        feature={quotaModal.feature}
        reason={quotaModal.reason}
        creditCost={quotaModal.creditCost}
        isBusy={unlockingChunkIdx !== null || isSummarizingClip}
        onUseCredits={() => {
          const fn = quotaModal.action;
          setQuotaModal((prev) => ({
            ...prev,
            open: false,
            action: null,
            retryByokAction: null,
          }));
          if (fn) fn();
        }}
        onRetryByok={
          quotaModal.retryByokAction
            ? () => {
                const retryFn = quotaModal.retryByokAction;
                setQuotaModal((prev) => ({
                  ...prev,
                  open: false,
                  action: null,
                  retryByokAction: null,
                }));
                if (retryFn) retryFn();
              }
            : undefined
        }
      />
    </div>
  );
};

export default CinemaStudio;
