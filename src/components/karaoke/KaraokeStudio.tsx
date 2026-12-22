import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Heart,
  Mic,
  Puzzle,
  BookOpen,
  Repeat,
  RotateCcw,
  Volume2,
  X,
  Loader2,
  Sparkles,
  Search,
  SlidersHorizontal,
  Check,
  Key,
  LogIn,
  Zap,
  Pencil,
  Globe2,
  Lock,
  Wand2,
  FileText,
  Clock,
  CheckCircle2,
  AlertCircle,
  Flag,
  Users,
  ChevronDown,
  ChevronUp,
  Hand,
} from 'lucide-react';
import { auth } from '../../firebase';
import { getFirebaseAuthHeaders, isUserSignedIn, openLoginModal } from '../../services/authHeaders';
import {
  applyServerByokUsageSnapshot,
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getStoredByokKey,
} from '../../services/byokService';
import {
  applyServerSubscriptionSnapshot,
  getTotalCredits,
  loadUserSubscription,
} from '../../services/subscriptionService';
import { translateBasic } from '../../services/translatorService';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from '../ByokQuotaFallbackModal';
import {
  KaraokeLine,
  KaraokeSongData,
  LrcCandidate,
  WordExplainResult,
} from '../../types/karaoke';
import { allCNVocab, allENVocab } from '../../data/vocabData';
import SaveToWordbookButton from '../wordbook/SaveToWordbookButton';
import { isAdminEmail } from '../../types/subscription';
import {
  deletePersonalKaraokeOverride,
  explainKaraokeWord,
  getGlobalCachedSong,
  loadSongSyncOffset,
  mergeKaraokeAiTranslationsToCommunity,
  publishToCommunityIndex,
  recordKaraokeHistory,
  saveGlobalCachedSong,
  savePersonalKaraokeOverride,
  saveSongSyncOffset,
  searchAlternativeLrcVersions,
  translateKaraokeLines,
  translateKaraokeSong,
  TranslatedLinePatch,
} from '../../services/karaokeService';
import {
  analyzeKaraokeSongTranslationStatus,
  checkSongCommunityEligibility,
  detectNeedsSmartSplit,
  getKaraokeLanguageMeta,
  hasSongWordSync,
  isMainKaraokeLanguage,
  normalizeCommunityLineText,
  parsePastedLyricsToLines,
  recalculateLineEndTimes,
  smartSplitLongLyrics,
} from '../../utils/karaokeUtils';
import YouTubeKaraokePlayer, { YouTubePlayerHandle } from './YouTubeKaraokePlayer';
import KaraokeLyricsView from './KaraokeLyricsView';
import KaraokeTimingEditor from './KaraokeTimingEditor';
import KaraokeGapFillQuiz from './KaraokeGapFillQuiz';
import KaraokeVocabDeck from './KaraokeVocabDeck';
import KaraokeReportModal from './KaraokeReportModal';
import KaraokePartyBar from './KaraokePartyBar';
import type { KaraokePartyController } from './useKaraokePartyRoom';
import { YouTubeSnipNotice } from '../snip/YouTubeSnipNotice';

type StudioMode = 'sing' | 'edit' | 'quiz' | 'vocab';

interface KaraokeStudioProps {
  song: KaraokeSongData;
  communityBaseSong?: KaraokeSongData;
  isFavorite: boolean;
  isInCommunity?: boolean;
  byokNotice?: string | null;
  party?: KaraokePartyController;
  onHostInviteWithSong?: (song: KaraokeSongData) => void;
  onToggleFavorite: () => void;
  onBack: () => void;
  onSongUpdated?: (updatedSong: KaraokeSongData) => void;
}

function parseLrcLinesClient(lrcText: string, durationSec = 240): Array<{ timeSec: number; endSec: number; text: string }> {
  const entries: Array<{ timeSec: number; text: string }> = [];
  for (const row of (lrcText || '').split(/\r?\n/)) {
    const matches = [...row.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const text = row.replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const fracStr = m[3] || '0';
      const frac = fracStr.length === 3 ? parseInt(fracStr, 10) / 1000 : parseInt(fracStr.padEnd(2, '0'), 10) / 100;
      entries.push({ timeSec: Math.round((min * 60 + sec + frac) * 100) / 100, text });
    }
  }
  entries.sort((a, b) => a.timeSec - b.timeSec);
  return entries.map((e, idx) => {
    const next = idx < entries.length - 1 ? entries[idx + 1].timeSec : Math.max(e.timeSec + 4, durationSec);
    return {
      timeSec: e.timeSec,
      endSec: Math.round(Math.max(e.timeSec + 0.8, Math.min(next, e.timeSec + 12)) * 100) / 100,
      text: e.text,
    };
  });
}

export const KaraokeStudio: React.FC<KaraokeStudioProps> = ({
  song,
  communityBaseSong,
  isFavorite,
  isInCommunity = false,
  byokNotice,
  party,
  onHostInviteWithSong,
  onToggleFavorite,
  onBack,
  onSongUpdated,
}) => {
  const playerRef = useRef<YouTubePlayerHandle | null>(null);
  const [currentSong, setCurrentSong] = useState<KaraokeSongData>(song);
  const [communityBaseLines, setCommunityBaseLines] = useState<KaraokeLine[]>(
    () => communityBaseSong?.lines || song.lines
  );
  const [isPushingAiTranslations, setIsPushingAiTranslations] = useState<boolean>(false);
  const [mode, setMode] = useState<StudioMode>('sing');
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(0);
  const [showThai, setShowThai] = useState<boolean>(true);
  const [showReading, setShowReading] = useState<boolean>(true);
  const [loopLineIndex, setLoopLineIndex] = useState<number | null>(null);
  const [lyricsScrollMode, setLyricsScrollMode] = useState<'auto' | 'free'>('auto');
  const [showByokBanner, setShowByokBanner] = useState<boolean>(Boolean(byokNotice));

  // Responsive Landscape & Collapsible Controls Layout State
  const [viewportMode, setViewportMode] = useState<{
    isLandscapeSplit: boolean;
    isCompactLandscape: boolean;
  }>(() => {
    if (typeof window === 'undefined') {
      return { isLandscapeSplit: false, isCompactLandscape: false };
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isLandscape = w > h;
    return {
      isLandscapeSplit: w >= 1024 || (isLandscape && w >= 560),
      isCompactLandscape: isLandscape && w >= 560 && h <= 540,
    };
  });
  const [controlsExpanded, setControlsExpanded] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const isCompact = window.innerWidth > window.innerHeight && window.innerHeight <= 540;
    return !isCompact;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateViewport = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const isLandscape = w > h;
      const isCompact = isLandscape && w >= 560 && h <= 540;
      setViewportMode((prev) => {
        const nextSplit = w >= 1024 || (isLandscape && w >= 560);
        if (prev.isLandscapeSplit === nextSplit && prev.isCompactLandscape === isCompact) {
          return prev;
        }
        if (isCompact && !prev.isCompactLandscape) {
          setControlsExpanded(false);
        }
        return { isLandscapeSplit: nextSplit, isCompactLandscape: isCompact };
      });
    };
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
    };
  }, []);

  const { isLandscapeSplit, isCompactLandscape } = viewportMode;

  // Editor, Community Share, AI Upgrade & Personal Override States
  const [editorFocusLineIndex, setEditorFocusLineIndex] = useState<number | null>(null);
  const [editorInitialTab, setEditorInitialTab] = useState<'line' | 'word'>('line');
  const [isSavingLyrics, setIsSavingLyrics] = useState<boolean>(false);
  const [isPublishingCommunity, setIsPublishingCommunity] = useState<boolean>(false);
  const [isUpgradingAi, setIsUpgradingAi] = useState<boolean>(false);
  const [isResettingPersonal, setIsResettingPersonal] = useState<boolean>(false);
  const [studioToast, setStudioToast] = useState<{
    type: 'success' | 'info' | 'error';
    message: string;
    showCreatorPublishAction?: boolean;
  } | null>(null);

  // Empty-Lyrics Studio Paste Workbench State (for playable clips with 0 lyrics)
  const [emptyPasteText, setEmptyPasteText] = useState<string>('');
  const [emptyStripHeaders, setEmptyStripHeaders] = useState<boolean>(true);

  // Tap-to-Explain Popover State
  const [wordTapMode, setWordTapMode] = useState<'free' | 'ai'>('free');
  const [selectedWord, setSelectedWord] = useState<{ word: string; lineText: string } | null>(null);
  const [wordExplain, setWordExplain] = useState<WordExplainResult | null>(null);
  const [isWordExplainAi, setIsWordExplainAi] = useState<boolean>(false);
  const [wordExplainNeedsLogin, setWordExplainNeedsLogin] = useState<boolean>(false);
  const [wordExplainNeedsByok, setWordExplainNeedsByok] = useState<boolean>(false);
  const [explainQuota, setExplainQuota] = useState(() => getByokQuotaStatus('karaoke_explain'));
  const wordExplainCacheRef = useRef<Map<string, WordExplainResult>>(new Map());
  const lastAiExplainAtRef = useRef<number>(0);
  const [isExplainingWord, setIsExplainingWord] = useState<boolean>(false);
  const [isSpeakingWord, setIsSpeakingWord] = useState<boolean>(false);
  const [translatingLineIndices, setTranslatingLineIndices] = useState<Set<number>>(new Set());
  const [creditFallbackModal, setCreditFallbackModal] = useState<{
    isOpen: boolean;
    feature: 'karaoke_explain' | 'karaoke_translate';
    reason: QuotaFallbackReason;
    creditCost: number;
    word?: string;
    lineText?: string;
    pendingLines?: KaraokeLine[];
    publishAfter?: boolean;
    translateLinesJob?: {
      targetIndices: number[];
      sourceLines: KaraokeLine[];
      onApplied?: (patches: TranslatedLinePatch[]) => void;
    };
  } | null>(null);
  const [isCreditFallbackBusy, setIsCreditFallbackBusy] = useState<boolean>(false);

  // Alternative LRC Version Modal
  const [showLrcPicker, setShowLrcPicker] = useState<boolean>(false);
  const [lrcQuery, setLrcQuery] = useState<string>(`${song.title} ${song.artist}`);
  const [lrcCandidates, setLrcCandidates] = useState<LrcCandidate[]>([]);
  const [isLoadingLrc, setIsLoadingLrc] = useState<boolean>(false);
  const [isRetranslatingLrc, setIsRetranslatingLrc] = useState<boolean>(false);
  const [showReportModal, setShowReportModal] = useState<boolean>(false);

  const isChinese = currentSong.language === 'zh';
  const isOtherLang = !isMainKaraokeLanguage(currentSong.language);
  const langMeta = useMemo(
    () => getKaraokeLanguageMeta(currentSong.language, currentSong.languageLabel),
    [currentSong.language, currentSong.languageLabel]
  );
  const eligibility = useMemo(
    () => analyzeKaraokeSongTranslationStatus(currentSong),
    [currentSong]
  );
  const incompleteLineSet = useMemo(
    () => new Set<number>(eligibility.incompleteLineIndices),
    [eligibility.incompleteLineIndices]
  );
  const isAlreadyInCommunity = Boolean(currentSong.isPublishedToCommunity || isInCommunity);
  const hasAnyReading = useMemo(
    () => currentSong.lines.some((l) => Boolean((l.reading && l.reading.trim()) || (l.pinyin && l.pinyin.trim()))),
    [currentSong.lines]
  );
  const isCreator = useMemo(() => {
    const user = auth.currentUser;
    if (!user || currentSong.curatedId) return false;
    if (isAdminEmail(user.email)) return true;
    return !currentSong.createdByUid || currentSong.createdByUid === user.uid;
  }, [currentSong.curatedId, currentSong.createdByUid]);

  const emptyPasteNeedsSplit = useMemo(() => detectNeedsSmartSplit(emptyPasteText), [emptyPasteText]);
  const emptyPastePreviewCount = useMemo(() => {
    if (!emptyPasteText.trim()) return 0;
    return parsePastedLyricsToLines(emptyPasteText, {
      fallbackDuration: currentSong.durationSec || 240,
      stripSectionHeaders: emptyStripHeaders,
      autoSplitLongLines: false,
    }).lines.length;
  }, [emptyPasteText, emptyStripHeaders, currentSong.durationSec]);

  useEffect(() => {
    setShowByokBanner(Boolean(byokNotice));
  }, [byokNotice]);

  const communityTranslatedNormSet = useMemo(() => {
    const set = new Set<string>();
    for (const l of communityBaseLines || []) {
      const norm = normalizeCommunityLineText(l.text || '');
      const th = String(l.thaiTranslation || '').trim();
      if (norm && th && !/^[-–—.…\s]+$/.test(th)) {
        set.add(norm);
      }
    }
    return set;
  }, [communityBaseLines]);

  const pushableAiTranslations = useMemo(() => {
    if (!isAlreadyInCommunity || currentSong.curatedId) return [];
    const seen = new Set<string>();
    const items: Array<{
      index: number;
      originalText: string;
      thaiTranslation: string;
      reading?: string;
      pinyin?: string;
      aiProof: string;
    }> = [];
    currentSong.lines.forEach((line, idx) => {
      const aiProof = typeof line.aiProof === 'string' ? line.aiProof.trim() : '';
      const thaiTranslation = String(line.thaiTranslation || '').trim();
      const norm = normalizeCommunityLineText(line.text || '');
      if (!aiProof || !thaiTranslation || !norm) return;
      if (communityTranslatedNormSet.has(norm) || seen.has(norm)) return;
      seen.add(norm);
      items.push({
        index: idx,
        originalText: line.text,
        thaiTranslation,
        reading: line.reading,
        pinyin: line.pinyin,
        aiProof,
      });
    });
    return items;
  }, [isAlreadyInCommunity, currentSong.curatedId, currentSong.lines, communityTranslatedNormSet]);

  // Load saved per-song sync offset + record history on mount
  useEffect(() => {
    setCurrentSong(song);
    setCommunityBaseLines(communityBaseSong?.lines || song.lines);
    setLoopLineIndex(null);
    setCurrentTimeSec(0);
    setMode('sing');
    setEditorFocusLineIndex(null);
    setEditorInitialTab('line');
    setEmptyPasteText('');
    setStudioToast(null);
    setLrcQuery(`${song.title.replace(/\([^)]*\)/g, '').trim()} ${song.artist.replace(/\([^)]*\)/g, '').trim()}`.trim());
    loadSongSyncOffset(song.videoId).then((saved) => setSyncOffsetSec(saved));
    recordKaraokeHistory(song).catch(() => {});
  }, [song.songKey]);

  const effectiveTimeSec = currentTimeSec + syncOffsetSec;

  // Compute active synced lyric line index
  const activeLineIndex = useMemo(() => {
    if (!currentSong.isSynced || currentSong.lines.length === 0) return -1;
    let active = -1;
    for (let i = 0; i < currentSong.lines.length; i++) {
      const t = currentSong.lines[i].timeSec;
      if (t >= 0 && effectiveTimeSec >= t - 0.15) {
        active = i;
      } else if (t > effectiveTimeSec) {
        break;
      }
    }
    return active;
  }, [currentSong.lines, currentSong.isSynced, effectiveTimeSec]);

  // Handle time updates & single-line loop bounce
  const loopLineRef = useRef<number | null>(null);
  loopLineRef.current = loopLineIndex;
  const linesRef = useRef<KaraokeLine[]>(currentSong.lines);
  linesRef.current = currentSong.lines;
  const offsetRef = useRef<number>(syncOffsetSec);
  offsetRef.current = syncOffsetSec;

  const playbackRateRef = useRef<number>(playbackRate);
  playbackRateRef.current = playbackRate;
  const activeLineIdxRef = useRef<number>(activeLineIndex);
  activeLineIdxRef.current = activeLineIndex;
  const partyRef = useRef<KaraokePartyController | undefined>(party);
  partyRef.current = party;
  const lastHostSyncAtRef = useRef<number>(0);
  const lastHostPlayingRef = useRef<boolean | null>(null);

  const handleTimeUpdate = useCallback((timeSec: number, playing: boolean) => {
    setCurrentTimeSec(timeSec);
    setIsPlaying(playing);
    const loopIdx = loopLineRef.current;
    if (playing && loopIdx !== null) {
      const targetLine = linesRef.current[loopIdx];
      if (targetLine && targetLine.timeSec >= 0) {
        const eff = timeSec + offsetRef.current;
        if (eff >= targetLine.endSec - 0.08) {
          const seekTarget = Math.max(0, targetLine.timeSec - offsetRef.current);
          playerRef.current?.seekTo(seekTarget, true);
        }
      }
    }

    // Host broadcasts playback state to Karaoke Party friends (immediate on play/pause, throttled 1.2s while playing)
    const p = partyRef.current;
    if (p?.room && p.isHost) {
      const now = Date.now();
      const stateChanged = lastHostPlayingRef.current !== playing;
      if (stateChanged || now - lastHostSyncAtRef.current >= 1200) {
        lastHostPlayingRef.current = playing;
        lastHostSyncAtRef.current = now;
        p.syncPlayback({
          isPlaying: playing,
          timeSec,
          playbackRate: playbackRateRef.current,
          currentLineIdx: activeLineIdxRef.current,
        });
      }
    }
  }, []);

  // Broadcast speed change immediately when Host adjusts playbackRate
  useEffect(() => {
    const p = partyRef.current;
    if (p?.room && p.isHost) {
      p.syncPlayback({
        isPlaying,
        timeSec: playerRef.current?.getCurrentTime() ?? currentTimeSec,
        playbackRate,
        currentLineIdx: activeLineIndex,
      });
    }
  }, [playbackRate]);

  // Friend sync: follow Host's latest playback state smoothly (drift tolerance 1.8s)
  const syncNowToHost = useCallback(() => {
    const pb = partyRef.current?.latestPlayback;
    if (!pb || !playerRef.current) return;
    if (pb.playbackRate && pb.playbackRate !== playbackRateRef.current) {
      setPlaybackRate(pb.playbackRate);
      playerRef.current.setPlaybackRate(pb.playbackRate);
    }
    const elapsedSinceUpdate = pb.isPlaying ? Math.max(0, (Date.now() - pb.updatedAt) / 1000) : 0;
    const targetSec = Math.max(0, pb.timeSec + elapsedSinceUpdate * (pb.playbackRate || 1));
    playerRef.current.seekTo(targetSec, pb.isPlaying);
    if (!pb.isPlaying) {
      playerRef.current.pause();
    }
  }, []);

  useEffect(() => {
    if (!party?.room || party.isHost || !party.latestPlayback) return;
    if (party.room.karaoke.isChangingSong) {
      playerRef.current?.pause();
      return;
    }
    const pb = party.latestPlayback;
    if (!playerRef.current) return;
    if (pb.playbackRate && pb.playbackRate !== playbackRateRef.current) {
      setPlaybackRate(pb.playbackRate);
      playerRef.current.setPlaybackRate(pb.playbackRate);
    }
    const elapsedSinceUpdate = pb.isPlaying ? Math.max(0, (Date.now() - pb.updatedAt) / 1000) : 0;
    const targetSec = Math.max(0, pb.timeSec + elapsedSinceUpdate * (pb.playbackRate || 1));
    const localSec = playerRef.current.getCurrentTime();
    if (Math.abs(localSec - targetSec) > 1.8) {
      playerRef.current.seekTo(targetSec, pb.isPlaying);
      if (!pb.isPlaying) playerRef.current.pause();
    } else if (pb.isPlaying && !isPlaying) {
      playerRef.current.play();
    } else if (!pb.isPlaying && isPlaying) {
      playerRef.current.pause();
    }
  }, [
    party?.room?.code,
    party?.room?.karaoke.isChangingSong,
    party?.isHost,
    party?.latestPlayback,
  ]);

  const adjustOffset = (delta: number) => {
    setSyncOffsetSec((prev) => {
      const next = Math.round((prev + delta) * 10) / 10;
      saveSongSyncOffset(currentSong.videoId, next);
      return next;
    });
  };

  const resetOffset = () => {
    setSyncOffsetSec(0);
    saveSongSyncOffset(currentSong.videoId, 0);
  };

  const handleLineClick = (line: KaraokeLine) => {
    if (!currentSong.isSynced || line.timeSec < 0) return;
    const seekSec = Math.max(0, line.timeSec - syncOffsetSec);
    playerRef.current?.seekTo(seekSec, true);
    if (party?.room && party.isHost) {
      lastHostSyncAtRef.current = Date.now();
      party.syncPlayback({
        isPlaying: true,
        timeSec: seekSec,
        playbackRate: playbackRateRef.current,
        currentLineIdx: line.index,
      });
    }
  };

  const handleToggleLoopLine = (idx: number) => {
    setLoopLineIndex((prev) => {
      if (prev === idx) return null;
      const line = currentSong.lines[idx];
      if (line && line.timeSec >= 0) {
        playerRef.current?.seekTo(Math.max(0, line.timeSec - syncOffsetSec), true);
      }
      return idx;
    });
  };

  // Instant local/free lookup helper (0 credit, 0 BYOK quota)
  const fetchFreeWordLookup = async (cleanWord: string, lineText: string) => {
    setWordExplainNeedsLogin(false);
    setWordExplainNeedsByok(false);
    setIsWordExplainAi(false);

    // 1. Check pre-extracted Song Vocab Deck first (instant 0-cost)
    const deckHit = currentSong.vocabDeck?.find(
      (v) => v.word.toLowerCase() === cleanWord.toLowerCase() || v.word.includes(cleanWord)
    );
    if (deckHit) {
      setWordExplain({
        word: deckHit.word,
        reading: deckHit.reading,
        meaningTh: deckHit.meaningTh,
        contextExplanationTh: deckHit.noteTh || 'คำศัพท์เด่นที่พบบ่อยในเพลงนี้ (พจนานุกรมฟรี 0 เครดิต)',
        example: deckHit.exampleLine,
      });
      return;
    }

    // 2. Check app's built-in local dictionary (allCNVocab / allENVocab) — instant 0-cost
    const dict = isChinese ? allCNVocab : allENVocab;
    const dictHit = dict.find((item) => item.word.toLowerCase() === cleanWord.toLowerCase());
    if (dictHit) {
      setWordExplain({
        word: dictHit.word,
        reading: isChinese ? dictHit.pinyin : dictHit.phonetic,
        meaningTh: dictHit.translations.join(', '),
        contextExplanationTh: `คำศัพท์ระดับ ${dictHit.level} จากคลังคำศัพท์ในระบบ (พจนานุกรมฟรี 0 เครดิต)`,
      });
      return;
    }

    // 3. Free basic translation lookup (0 Baht, 0 credit, works for any word)
    const freeCacheKey = `free::${currentSong.language}::${cleanWord.toLowerCase()}`;
    const freeCached = wordExplainCacheRef.current.get(freeCacheKey);
    if (freeCached) {
      setWordExplain(freeCached);
      return;
    }

    setIsExplainingWord(true);
    try {
      const detectedWordLang = /[\u4E00-\u9FFF]/.test(cleanWord)
        ? 'CN'
        : /[a-zA-Z]/.test(cleanWord)
        ? 'EN'
        : isChinese
        ? 'CN'
        : 'EN';
      const basicRes = await translateBasic({
        text: cleanWord,
        sourceLang: detectedWordLang,
        targetLang: 'TH',
      });
      const freeResult: WordExplainResult = {
        word: cleanWord,
        reading: basicRes.sourceReading || undefined,
        meaningTh: basicRes.translatedText || cleanWord,
        contextExplanationTh:
          'แปลคำศัพท์แบบพื้นฐานฟรี (0 เครดิต) — กดปุ่ม "ใช้ AI อธิบายลึก" หากต้องการดูคำอธิบายบริบทและสำนวนในท่อนนี้',
      };
      wordExplainCacheRef.current.set(freeCacheKey, freeResult);
      setWordExplain(freeResult);
    } catch {
      setWordExplain({
        word: cleanWord,
        meaningTh: 'ไม่สามารถแปลคำนี้ชั่วคราว',
        contextExplanationTh:
          'กรุณาลองแตะคำนี้อีกครั้ง หรือกด "ใช้ AI อธิบายลึก" เพื่อดูความหมายและบริบทในท่อนเพลงนี้ครับ',
      });
    } finally {
      setIsExplainingWord(false);
    }
  };

  // Handle lyric word tap respecting selected tap mode
  const handleWordTap = (rawWord: string, lineText: string) => {
    const cleanWord = rawWord.replace(/^['".,!?;:()]+|['".,!?;:()]+$/g, '').trim();
    if (!cleanWord) return;
    setSelectedWord({ word: cleanWord, lineText });
    setWordExplain(null);
    setWordExplainNeedsLogin(false);
    setWordExplainNeedsByok(false);
    setIsExplainingWord(false);

    if (wordTapMode === 'ai') {
      // Check cached AI result first; otherwise run AI explain directly
      const aiCacheKey = `ai::${currentSong.language}::${cleanWord.toLowerCase()}::${lineText.trim().slice(0, 60)}`;
      const aiCached = wordExplainCacheRef.current.get(aiCacheKey);
      if (aiCached) {
        setIsWordExplainAi(true);
        setWordExplain(aiCached);
        return;
      }
      void fetchAiWordExplanation(cleanWord, lineText, false);
      return;
    }

    // Free mode: instant dict / free translation (0 credit, 0 BYOK quota)
    void fetchFreeWordLookup(cleanWord, lineText);
  };

  const fetchAiWordExplanation = async (word: string, lineText: string, paidWithCredits = false) => {
    setWordExplainNeedsLogin(false);
    setWordExplainNeedsByok(false);

    if (!auth.currentUser) {
      setWordExplainNeedsLogin(true);
      setIsWordExplainAi(false);
      setWordExplain({
        word,
        meaningTh: 'ต้องเข้าสู่ระบบด้วย Google ก่อนใช้ AI อธิบายคำศัพท์',
        contextExplanationTh:
          'กรุณาเข้าสู่ระบบด้วยบัญชี Google เพื่อเปิดใช้งานผู้ช่วย AI อธิบายบริบทคำศัพท์ (แบบฟรี 0 เครดิตยังใช้งานได้ทันที)',
      });
      return;
    }

    // 1. Instant 0-cost session cache if user tapped the exact same word + line before
    const aiCacheKey = `ai::${currentSong.language}::${word.toLowerCase()}::${lineText.trim().slice(0, 60)}`;
    const cachedHit = wordExplainCacheRef.current.get(aiCacheKey);
    if (cachedHit) {
      setIsWordExplainAi(true);
      setWordExplain(cachedHit);
      setCreditFallbackModal(null);
      return;
    }

    const latestQuota = getByokQuotaStatus('karaoke_explain');
    setExplainQuota(latestQuota);

    if (!paidWithCredits) {
      // Check BYOK availability / daily quota — if missing or exhausted, offer 1-credit fallback modal
      if (!latestQuota.hasKey || !getStoredByokKey()) {
        setWordExplainNeedsByok(true);
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'no_byok_credit_confirm',
          creditCost: 1,
          word,
          lineText,
        });
        return;
      }

      if (!latestQuota.canUseFree) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'byok_daily_exhausted',
          creditCost: 1,
          word,
          lineText,
        });
        return;
      }

      // Short 2.5s cooldown to keep well below Google 15 RPM limit on free BYOK
      const elapsedMs = Date.now() - lastAiExplainAtRef.current;
      if (elapsedMs < 2500) {
        const waitSec = Math.ceil((2500 - elapsedMs) / 1000);
        setWordExplain({
          word,
          meaningTh: `กรุณารอสักครู่ (${waitSec} วินาที)`,
          contextExplanationTh: 'เว้นจังหวะสั้นๆ เพื่อป้องกันการชนลิมิตความเร็วต่อนาที (RPM) ของคีย์ฟรี Google AI Studio แล้วแตะอีกครั้งได้เลยครับ',
        });
        return;
      }
      lastAiExplainAtRef.current = Date.now();
    } else {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < 1) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'insufficient_credits',
          creditCost: 1,
          word,
          lineText,
        });
        return;
      }
      setIsCreditFallbackBusy(true);
    }

    setIsExplainingWord(true);
    try {
      const res: any = await explainKaraokeWord(word, lineText, currentSong.language, {
        paidWithCredits,
        songKey: currentSong.songKey,
      });
      wordExplainCacheRef.current.set(aiCacheKey, res);
      if (paidWithCredits) {
        if (res?.subscription) {
          applyServerSubscriptionSnapshot(res.subscription);
        } else {
          await loadUserSubscription(true);
        }
      } else {
        if (res?.byokUsage) {
          applyServerByokUsageSnapshot(res.byokUsage);
        } else {
          await consumeByokFreeQuota('karaoke_explain');
        }
        setExplainQuota(getByokQuotaStatus('karaoke_explain'));
      }
      setIsWordExplainAi(true);
      setWordExplain(res);
      setCreditFallbackModal(null);
    } catch (err: any) {
      if (err?.subscription) {
        applyServerSubscriptionSnapshot(err.subscription);
      } else if (paidWithCredits) {
        void loadUserSubscription(true);
      }
      if (err?.authRequired || err?.status === 401) {
        setWordExplainNeedsLogin(true);
        setWordExplain({
          word,
          meaningTh: 'ต้องเข้าสู่ระบบด้วย Google ก่อนใช้ AI อธิบายคำศัพท์',
          contextExplanationTh:
            err?.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google เพื่อเปิดใช้งานผู้ช่วย AI อธิบายคำศัพท์ครับ',
        });
      } else if (!paidWithCredits && (err?.byokRequired || err?.byokInvalidKey)) {
        setWordExplainNeedsByok(true);
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'no_byok_credit_confirm',
          creditCost: 1,
          word,
          lineText,
        });
      } else if (!paidWithCredits && (err?.byokQuotaExhausted || err?.status === 429)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: err?.byokDailyExhausted ? 'byok_daily_exhausted' : 'byok_google_429',
          creditCost: 1,
          word,
          lineText,
        });
      } else if (!paidWithCredits && (err?.serviceUnavailable || err?.status === 503 || err?.status === 504)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'byok_google_503',
          creditCost: 1,
          word,
          lineText,
        });
      } else {
        setWordExplain({
          word,
          meaningTh: 'ไม่สามารถโหลดคำอธิบาย AI ได้ชั่วคราว',
          contextExplanationTh: err?.message || 'กรุณาลองใหม่อีกครั้ง หรือกดดูแบบพจนานุกรมฟรี (0 เครดิต)',
        });
      }
    } finally {
      setIsExplainingWord(false);
      setIsCreditFallbackBusy(false);
    }
  };

  // =========================================================================
  // Quick Timestamp Edit, Full Editor Save, Personal Override Reset,
  // Creator Community Share & 1-Click AI Translation Upgrade
  // =========================================================================

  const handleQuickUpdateLineTime = async (lineIndex: number, newTimeSec: number) => {
    if (lineIndex < 0 || lineIndex >= currentSong.lines.length) return;
    const nextRaw = currentSong.lines.map((l, idx) =>
      idx === lineIndex ? { ...l, timeSec: newTimeSec } : l
    );
    const recalculated = recalculateLineEndTimes(nextRaw, currentSong.durationSec || 240, false);
    const updatedSong: KaraokeSongData = {
      ...currentSong,
      lines: recalculated,
      isSynced: true,
      hasPersonalOverride: !currentSong.isPrivateSong ? true : currentSong.hasPersonalOverride,
      updatedAt: Date.now(),
    };
    setCurrentSong(updatedSong);
    onSongUpdated?.(updatedSong);

    await savePersonalKaraokeOverride(updatedSong, {
      isPrivateSong: Boolean(updatedSong.isPrivateSong),
      syncOffsetSec,
    });

    setStudioToast({
      type: 'success',
      message: isCreator && eligibility.canPublishToCommunity
        ? `ปรับเวลาท่อน #${lineIndex + 1} แล้ว (บันทึกส่วนตัวแล้ว)`
        : `ปรับเวลาท่อน #${lineIndex + 1} และบันทึกเฉพาะบัญชีของคุณแล้วครับ`,
      showCreatorPublishAction: Boolean(isCreator && eligibility.canPublishToCommunity),
    });
  };

  const handleSavePersonalLines = async (lines: KaraokeLine[], isSynced: boolean) => {
    setIsSavingLyrics(true);
    try {
      // Preserve aiProof ONLY for lines whose text & thaiTranslation were NOT manually altered
      const prevProofByPair = new Map<string, string>();
      for (const pl of currentSong.lines) {
        if (pl.aiProof) {
          prevProofByPair.set(
            `${normalizeCommunityLineText(pl.text)}::${String(pl.thaiTranslation || '').trim()}`,
            pl.aiProof
          );
        }
      }
      const sanitizedEditedLines = lines.map((l) => {
        const key = `${normalizeCommunityLineText(l.text)}::${String(l.thaiTranslation || '').trim()}`;
        const keptProof = prevProofByPair.get(key);
        return keptProof ? { ...l, aiProof: keptProof } : { ...l, aiProof: undefined };
      });
      const nextEligibility = checkSongCommunityEligibility({
        lines: sanitizedEditedLines,
        language: currentSong.language,
      });
      const wordSynced = hasSongWordSync(sanitizedEditedLines);
      const updatedSong: KaraokeSongData = {
        ...currentSong,
        lines: sanitizedEditedLines,
        isSynced: isSynced || wordSynced,
        hasWordSync: wordSynced,
        lrcSource: currentSong.lrcSource === 'none' ? 'manual' : currentSong.lrcSource,
        hasTranslation: nextEligibility.hasTranslation,
        hasReading: nextEligibility.hasReading,
        hasPersonalOverride: !currentSong.isPrivateSong ? true : currentSong.hasPersonalOverride,
        updatedAt: Date.now(),
      };
      await savePersonalKaraokeOverride(updatedSong, {
        isPrivateSong: Boolean(updatedSong.isPrivateSong),
        syncOffsetSec,
      });
      setCurrentSong(updatedSong);
      onSongUpdated?.(updatedSong);
      setMode('sing');
      setStudioToast({
        type: 'success',
        message: wordSynced
          ? 'บันทึกเวลารายคำ (Karaoke Sweep) และเนื้อร้องในบัญชีของคุณเรียบร้อยแล้วครับ'
          : 'บันทึกเนื้อร้องและเวลาเฉพาะในบัญชีของคุณเรียบร้อยแล้วครับ',
        showCreatorPublishAction: Boolean(isCreator && nextEligibility.canPublishToCommunity),
      });
    } finally {
      setIsSavingLyrics(false);
    }
  };

  const handleSaveAndPublishCommunity = async (lines: KaraokeLine[], isSynced: boolean) => {
    if (!auth.currentUser) {
      openLoginModal();
      return;
    }
    setIsSavingLyrics(true);
    setIsPublishingCommunity(true);
    try {
      const nextEligibility = checkSongCommunityEligibility({
        lines,
        language: currentSong.language,
      });
      if (!nextEligibility.canPublishToCommunity) {
        setStudioToast({
          type: 'error',
          message: 'ก่อนแชร์ลงชุมชน ต้องมีเนื้อร้องอย่างน้อย 1 ท่อนก่อนครับ',
        });
        return;
      }

      const wordSynced = hasSongWordSync(lines);
      const candidateSong: KaraokeSongData = {
        ...currentSong,
        lines,
        isSynced: isSynced || wordSynced,
        hasWordSync: wordSynced,
        lrcSource: currentSong.lrcSource === 'none' ? 'manual' : currentSong.lrcSource,
        hasTranslation: nextEligibility.hasTranslation,
        hasReading: nextEligibility.hasReading,
        isPrivateSong: false,
        isPublishedToCommunity: true,
        hasPersonalOverride: false,
        createdByUid: currentSong.createdByUid || auth.currentUser.uid,
        updatedAt: Date.now(),
      };

      const pubRes = await publishToCommunityIndex(candidateSong);
      if (!pubRes.ok) {
        setStudioToast({
          type: 'error',
          message: pubRes.error || 'ไม่สามารถแชร์ลงชุมชนได้ในขณะนี้',
        });
        return;
      }

      // Community version is now up-to-date, so remove redundant private override
      await deletePersonalKaraokeOverride(candidateSong.songKey);
      setCommunityBaseLines(candidateSong.lines);
      setCurrentSong(candidateSong);
      onSongUpdated?.(candidateSong);
      setMode('sing');
      setStudioToast({
        type: 'success',
        message: wordSynced
          ? 'แชร์เพลงพร้อมซิงค์รายคำ (Karaoke Sweep) ลงคลังชุมชนเรียบร้อยแล้วครับ!'
          : 'แชร์ / อัปเดตเวอร์ชันเพลงนี้ลงคลังชุมชนเรียบร้อยแล้วครับ!',
      });
    } finally {
      setIsSavingLyrics(false);
      setIsPublishingCommunity(false);
    }
  };

  const handlePublishCurrentSongToCommunity = async () => {
    await handleSaveAndPublishCommunity(currentSong.lines, currentSong.isSynced);
  };

  const handlePushAiTranslationsToCommunity = async () => {
    if (!isAlreadyInCommunity || pushableAiTranslations.length === 0) return;
    setIsPushingAiTranslations(true);
    try {
      const res = await mergeKaraokeAiTranslationsToCommunity({
        songKey: currentSong.songKey,
        translations: pushableAiTranslations,
      });
      if (!res.ok) {
        setStudioToast({
          type: 'error',
          message: res.error || 'ไม่สามารถอัปเดตคำแปลลงชุมชนได้',
        });
        return;
      }

      const pushedNorms = new Set(
        pushableAiTranslations.map((t) => normalizeCommunityLineText(t.originalText))
      );
      if (res.song?.lines) {
        setCommunityBaseLines(res.song.lines);
      }
      const cleanedLines = currentSong.lines.map((l) =>
        pushedNorms.has(normalizeCommunityLineText(l.text || ''))
          ? { ...l, aiProof: undefined }
          : l
      );
      const nextSong: KaraokeSongData = {
        ...currentSong,
        lines: cleanedLines,
        updatedAt: Date.now(),
      };
      setCurrentSong(nextSong);
      onSongUpdated?.(nextSong);
      setStudioToast({
        type: 'success',
        message:
          res.addedCount > 0
            ? `อัปเดตคำแปล AI ลงชุมชนเพิ่ม +${res.addedCount} ท่อนเรียบร้อยแล้วครับ (เติมเฉพาะท่อนที่ยังไม่มีคำแปล ไม่ทับของเดิมและไม่เปลี่ยนเวลา/เนื้อร้องของชุมชน)`
            : 'ท่อนที่เลือกมีคำแปลในชุมชนครบอยู่แล้วครับ (ไม่ทับของเดิม)',
      });
    } finally {
      setIsPushingAiTranslations(false);
    }
  };

  const handleResetPersonalOverride = async () => {
    setIsResettingPersonal(true);
    try {
      await deletePersonalKaraokeOverride(currentSong.songKey);
      resetOffset();
      const freshGlobal = await getGlobalCachedSong(currentSong.songKey);
      if (freshGlobal) {
        const restored: KaraokeSongData = {
          ...freshGlobal,
          hasPersonalOverride: false,
        };
        setCommunityBaseLines(freshGlobal.lines);
        setCurrentSong(restored);
        onSongUpdated?.(restored);
        setStudioToast({
          type: 'info',
          message: 'รีเซ็ตเนื้อเพลงและเวลากลับเป็นเวอร์ชันเริ่มต้นของระบบเรียบร้อยแล้วครับ',
        });
      } else {
        setCurrentSong((prev) => ({ ...prev, hasPersonalOverride: false }));
        setStudioToast({
          type: 'info',
          message: 'รีเซ็ตค่าปรับแต่งส่วนตัวเรียบร้อยแล้วครับ',
        });
      }
    } finally {
      setIsResettingPersonal(false);
    }
  };

  const handleAiTranslateCurrentSong = async (
    linesOverride?: KaraokeLine[],
    paidWithCredits = false,
    publishAfter = false
  ) => {
    if (!auth.currentUser) {
      openLoginModal();
      return;
    }

    const sourceLines = (linesOverride || currentSong.lines)
      .map((l, idx) => ({ ...l, index: idx, text: l.text.trim() }))
      .filter((l) => l.text.length > 0);

    if (sourceLines.length === 0) {
      setStudioToast({ type: 'error', message: 'กรุณาวางเนื้อร้องอย่างน้อย 1 ท่อนก่อนให้ AI แปลครับ' });
      return;
    }

    const quota = getByokQuotaStatus('karaoke_translate');
    if (!paidWithCredits) {
      if (!quota.hasKey || !getStoredByokKey()) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: 'no_byok_credit_confirm',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
        return;
      }
      if (!quota.canUseFree) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: 'byok_daily_exhausted',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
        return;
      }
    } else {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < 2) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: 'insufficient_credits',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
        return;
      }
      setIsCreditFallbackBusy(true);
    }

    setIsUpgradingAi(true);
    try {
      const isSyncedNow = sourceLines.some((l) => Number.isFinite(l.timeSec) && l.timeSec >= 0);
      const result = await translateKaraokeSong({
        resolved: {
          songKey: currentSong.songKey,
          curatedId: currentSong.curatedId,
          videoId: currentSong.videoId,
          alternativeVideoIds: currentSong.alternativeVideoIds || [],
          title: currentSong.title,
          artist: currentSong.artist,
          language: currentSong.language,
          languageLabel: currentSong.languageLabel,
          thumbnailUrl: currentSong.thumbnailUrl,
          durationSec: currentSong.durationSec || 240,
          isSynced: isSyncedNow,
          lrcSource: currentSong.lrcSource === 'none' ? 'manual' : currentSong.lrcSource,
          rawLines: sourceLines.map((l, idx) => ({
            index: idx,
            timeSec: l.timeSec,
            endSec: l.endSec,
            text: l.text,
          })),
          lrcCandidates: [],
        },
        difficulty: currentSong.difficulty,
        useByokQuota: !paidWithCredits,
        isCurated: Boolean(currentSong.curatedId),
        forceRetranslate: true,
        publishToCommunity: Boolean(publishAfter && isCreator && !isAlreadyInCommunity),
      });

      if (result?.song) {
        // Preserve any previously tap-synced word timings when line text matches
        const mergedTranslatedLines = (result.song.lines || []).map((line, i) => {
          const orig = sourceLines[i];
          if (orig?.words && orig.words.length > 0 && orig.text.trim() === line.text.trim()) {
            return { ...line, words: orig.words };
          }
          return line;
        });
        const wordSynced = hasSongWordSync(mergedTranslatedLines);
        const keepCommunityFlag = Boolean(result.publishedToCommunity || isAlreadyInCommunity);
        const nextSong: KaraokeSongData = {
          ...result.song,
          lines: mergedTranslatedLines,
          hasWordSync: wordSynced,
          isPublishedToCommunity: keepCommunityFlag,
          isPrivateSong: !keepCommunityFlag && !result.song.curatedId,
          hasPersonalOverride: isAlreadyInCommunity ? true : result.song.hasPersonalOverride,
        };
        if (wordSynced || isAlreadyInCommunity) {
          await savePersonalKaraokeOverride(nextSong, {
            isPrivateSong: nextSong.isPrivateSong,
            syncOffsetSec,
          });
        }
        setCurrentSong(nextSong);
        onSongUpdated?.(nextSong);
        setShowThai(true);
        setShowReading(true);
        setMode('sing');
        setCreditFallbackModal(null);
        setStudioToast({
          type: 'success',
          message: result.publishedToCommunity
            ? 'AI แปลไทย + ใส่คำอ่านครบ และแชร์ลงคลังชุมชนเรียบร้อยแล้วครับ!'
            : isAlreadyInCommunity
            ? 'AI แปลไทย + ใส่คำอ่านเรียบร้อย! กดปุ่ม "อัปเดตคำแปลลงชุมชน" ด้านบนเพื่อเติมคำแปลให้เพื่อนๆ ได้เลยครับ'
            : 'AI แปลไทย + ใส่คำอ่านเรียบร้อย! คุณสามารถปรับเวลาเพิ่มเติม หรือกดแชร์ลงชุมชนได้ทันทีครับ',
        });
      }
    } catch (err: any) {
      if (!paidWithCredits && (err?.byokInvalidKey || err?.status === 401)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: 'no_byok_credit_confirm',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
      } else if (!paidWithCredits && (err?.byokQuotaExhausted || err?.status === 429)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: err?.byokDailyExhausted ? 'byok_daily_exhausted' : 'byok_google_429',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
      } else if (!paidWithCredits && (err?.serviceUnavailable || err?.status === 503 || err?.status === 504)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_translate',
          reason: 'byok_google_503',
          creditCost: 2,
          pendingLines: sourceLines,
          publishAfter,
        });
      } else {
        setStudioToast({
          type: 'error',
          message: err?.message || 'ไม่สามารถให้ AI แปลเนื้อเพลงได้ในขณะนี้',
        });
      }
    } finally {
      setIsUpgradingAi(false);
      setIsCreditFallbackBusy(false);
    }
  };

  const handleTranslateSpecificLines = async (
    targetIndices: number[],
    sourceLines: KaraokeLine[],
    paidWithCredits = false,
    onApplied?: (patches: TranslatedLinePatch[]) => void
  ) => {
    if (!auth.currentUser) {
      openLoginModal();
      return;
    }

    const validTargets = Array.from(new Set(targetIndices))
      .filter((idx) => idx >= 0 && idx < sourceLines.length && sourceLines[idx]?.text?.trim().length > 0)
      .sort((a, b) => a - b)
      .slice(0, 80);

    if (validTargets.length === 0) {
      setStudioToast({ type: 'error', message: 'ไม่พบข้อความเนื้อเพลงในท่อนที่ต้องการแปลครับ' });
      return;
    }

    const quota = getByokQuotaStatus('karaoke_explain');
    if (!paidWithCredits) {
      if (!quota.hasKey || !getStoredByokKey()) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'no_byok_credit_confirm',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
        return;
      }
      if (!quota.canUseFree) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'byok_daily_exhausted',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
        return;
      }
    } else {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < 1) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'insufficient_credits',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
        return;
      }
      setIsCreditFallbackBusy(true);
    }

    setTranslatingLineIndices((prev) => {
      const next = new Set(prev);
      for (const idx of validTargets) next.add(idx);
      return next;
    });

    try {
      const res = await translateKaraokeLines({
        songKey: currentSong.songKey,
        title: currentSong.title,
        artist: currentSong.artist,
        language: currentSong.language,
        languageLabel: currentSong.languageLabel,
        lines: validTargets.map((idx) => ({
          index: idx,
          text: sourceLines[idx].text.trim(),
        })),
        paidWithCredits,
        skipGlobalCache: isAlreadyInCommunity,
      });

      const patches = res.translations || [];
      setCreditFallbackModal(null);

      if (onApplied) {
        onApplied(patches);
      } else if (patches.length > 0) {
        const patchMap = new Map<number, TranslatedLinePatch>();
        for (const p of patches) patchMap.set(p.index, p);

        const patchedLines = currentSong.lines.map((line, i) => {
          const patch = patchMap.get(i);
          if (!patch) return line;
          const nextReading = patch.reading || line.reading || line.pinyin || '';
          return {
            ...line,
            thaiTranslation: patch.thaiTranslation || line.thaiTranslation || '',
            reading: nextReading || undefined,
            pinyin: isChinese ? patch.pinyin || nextReading || line.pinyin : line.pinyin,
            aiProof: patch.aiProof || line.aiProof,
          };
        });

        const nextEligibility = analyzeKaraokeSongTranslationStatus({
          lines: patchedLines,
          language: currentSong.language,
        });

        const updatedSong: KaraokeSongData = {
          ...currentSong,
          lines: patchedLines,
          hasTranslation: nextEligibility.hasTranslation,
          hasReading: nextEligibility.hasReading,
          hasPersonalOverride: true,
          updatedAt: Date.now(),
        };

        await savePersonalKaraokeOverride(updatedSong, {
          isPrivateSong: updatedSong.isPrivateSong,
          syncOffsetSec,
        });
        // Unpublished creator songs cache globally; published Community songs update via explicit AI-only merge button or Creator publish
        if (!isAlreadyInCommunity && (isCreator || isAdminEmail(auth.currentUser?.email))) {
          await saveGlobalCachedSong(updatedSong, {
            publishToCommunity: false,
          }).catch(() => {});
        }
        setCurrentSong(updatedSong);
        onSongUpdated?.(updatedSong);
        setShowThai(true);
        setShowReading(true);
        setStudioToast({
          type: 'success',
          message:
            patches.length === 1
              ? `AI แปลท่อนที่ #${patches[0].index + 1} เรียบร้อยแล้วครับ`
              : `AI แปลท่อนที่ขาดให้ครบเรียบร้อยแล้ว (${patches.length} ท่อน) ครับ`,
          showCreatorPublishAction: Boolean(isCreator && !isAlreadyInCommunity && nextEligibility.canPublishToCommunity),
        });
      }
    } catch (err: any) {
      if (!paidWithCredits && (err?.byokInvalidKey || err?.status === 401)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'no_byok_credit_confirm',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
      } else if (!paidWithCredits && (err?.byokQuotaExhausted || err?.status === 429)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: err?.byokDailyExhausted ? 'byok_daily_exhausted' : 'byok_google_429',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
      } else if (!paidWithCredits && (err?.serviceUnavailable || err?.status === 503 || err?.status === 504)) {
        setCreditFallbackModal({
          isOpen: true,
          feature: 'karaoke_explain',
          reason: 'byok_google_503',
          creditCost: 1,
          translateLinesJob: { targetIndices: validTargets, sourceLines, onApplied },
        });
      } else {
        setStudioToast({
          type: 'error',
          message: err?.message || 'ไม่สามารถให้ AI แปลท่อนที่เลือกได้ในขณะนี้',
        });
      }
    } finally {
      setTranslatingLineIndices((prev) => {
        const next = new Set(prev);
        for (const idx of validTargets) next.delete(idx);
        return next;
      });
      setExplainQuota(getByokQuotaStatus('karaoke_explain'));
      setIsCreditFallbackBusy(false);
    }
  };

  const handleApplyEmptyLyrics = async (runAiAfter: boolean) => {
    const parsed = parsePastedLyricsToLines(emptyPasteText, {
      fallbackDuration: currentSong.durationSec || 240,
      stripSectionHeaders: emptyStripHeaders,
      autoSplitLongLines: false,
    });
    if (parsed.lines.length === 0) return;

    const updatedSong: KaraokeSongData = {
      ...currentSong,
      lines: parsed.lines,
      isSynced: parsed.isSynced,
      lrcSource: 'manual',
      isPrivateSong: true,
      isPublishedToCommunity: false,
      updatedAt: Date.now(),
    };
    setCurrentSong(updatedSong);
    onSongUpdated?.(updatedSong);
    await savePersonalKaraokeOverride(updatedSong, { isPrivateSong: true, syncOffsetSec });

    if (runAiAfter) {
      await handleAiTranslateCurrentSong(parsed.lines, false, false);
    } else {
      setStudioToast({
        type: 'success',
        message: `บันทึกเนื้อร้องฟรี ${parsed.lines.length} ท่อนในบัญชีส่วนตัวแล้วครับ`,
      });
    }
  };

  const speechLocaleMap: Record<string, string> = {
    en: 'en-US',
    zh: 'zh-CN',
    ja: 'ja-JP',
    ko: 'ko-KR',
    th: 'th-TH',
    fr: 'fr-FR',
    es: 'es-ES',
    de: 'de-DE',
    vi: 'vi-VN',
    id: 'id-ID',
    it: 'it-IT',
    pt: 'pt-PT',
    ru: 'ru-RU',
    hi: 'hi-IN',
    ar: 'ar-SA',
  };

  const speakTappedWord = async (text: string) => {
    setIsSpeakingWord(true);
    if (isUserSignedIn() && (currentSong.language === 'en' || currentSong.language === 'zh')) {
      try {
        const voice = isChinese ? 'zh-CN-XiaoxiaoNeural' : 'en-US-JennyNeural';
        const res = await fetch('/api/synthesize', {
          method: 'POST',
          headers: await getFirebaseAuthHeaders(),
          body: JSON.stringify({ text, lang: isChinese ? 'CN' : 'EN', voice }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.audio) {
            const audio = new Audio(`data:audio/mpeg;base64,${data.audio}`);
            audio.onended = () => setIsSpeakingWord(false);
            audio.onerror = () => setIsSpeakingWord(false);
            await audio.play();
            return;
          }
        }
      } catch {}
    }
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = speechLocaleMap[currentSong.language] || 'en-US';
      u.onend = () => setIsSpeakingWord(false);
      u.onerror = () => setIsSpeakingWord(false);
      window.speechSynthesis.speak(u);
    } catch {
      setIsSpeakingWord(false);
    }
  };

  const handleOpenLrcPicker = async () => {
    setShowLrcPicker(true);
    if (lrcCandidates.length === 0) {
      await handleSearchLrc();
    }
  };

  const handleSearchLrc = async () => {
    if (!lrcQuery.trim()) return;
    setIsLoadingLrc(true);
    try {
      const list = await searchAlternativeLrcVersions(lrcQuery.trim(), '', {
        language: currentSong.language,
        durationSec: currentSong.durationSec,
      });
      setLrcCandidates(list);
    } finally {
      setIsLoadingLrc(false);
    }
  };

  const applyAlternativeLrcTiming = async (cand: LrcCandidate) => {
    if (!cand.syncedLyrics) return;
    const parsed = parseLrcLinesClient(cand.syncedLyrics, cand.duration || currentSong.durationSec);
    if (parsed.length === 0) return;

    // Remap existing Thai translations & Pinyin by matching normalized text first (0 AI cost when lyrics match)
    const existingMap = new Map<string, KaraokeLine>();
    for (const oldLine of currentSong.lines) {
      existingMap.set(oldLine.text.toLowerCase().replace(/\s+/g, ''), oldLine);
    }

    let missingTranslationCount = 0;
    const updatedLines: KaraokeLine[] = parsed.map((p, idx) => {
      const norm = p.text.toLowerCase().replace(/\s+/g, '');
      const matched = existingMap.get(norm);
      const thai = matched?.thaiTranslation || '';
      if (!thai) missingTranslationCount++;
      return {
        index: idx,
        timeSec: p.timeSec,
        endSec: p.endSec,
        text: p.text,
        reading: matched?.reading,
        pinyin: matched?.pinyin,
        thaiTranslation: thai,
      };
    });

    const nextSong: KaraokeSongData = {
      ...currentSong,
      durationSec: cand.duration || currentSong.durationSec,
      isSynced: true,
      lrcSource: 'lrclib',
      lines: updatedLines,
      hasPersonalOverride: !currentSong.isPrivateSong ? true : currentSong.hasPersonalOverride,
      updatedAt: Date.now(),
    };
    setSyncOffsetSec(0);
    saveSongSyncOffset(currentSong.videoId, 0);
    setCurrentSong(nextSong);
    onSongUpdated?.(nextSong);
    setShowLrcPicker(false);
    await savePersonalKaraokeOverride(nextSong, {
      isPrivateSong: Boolean(nextSong.isPrivateSong),
      syncOffsetSec: 0,
    });

    // If many lines lack Thai translation (e.g., switched from a wrong LRC to the correct song), auto-retranslate cleanly (signed-in only)
    if (missingTranslationCount / updatedLines.length > 0.3 && auth.currentUser && getStoredByokKey()) {
      setIsRetranslatingLrc(true);
      try {
        const result = await translateKaraokeSong({
          resolved: {
            songKey: currentSong.songKey,
            curatedId: currentSong.curatedId,
            videoId: currentSong.videoId,
            alternativeVideoIds: currentSong.alternativeVideoIds || [],
            title: currentSong.title,
            artist: currentSong.artist,
            language: currentSong.language,
            languageLabel: currentSong.languageLabel,
            thumbnailUrl: currentSong.thumbnailUrl,
            durationSec: cand.duration || currentSong.durationSec,
            isSynced: true,
            lrcSource: 'lrclib',
            rawLines: parsed.map((p, idx) => ({
              index: idx,
              timeSec: p.timeSec,
              endSec: p.endSec,
              text: p.text,
            })),
            lrcCandidates: [],
          },
          difficulty: currentSong.difficulty,
          useByokQuota: true,
          isCurated: Boolean(currentSong.curatedId),
          forceRetranslate: true,
          publishToCommunity: Boolean(isCreator && currentSong.isPublishedToCommunity),
        });
        if (result?.song) {
          setCurrentSong(result.song);
          onSongUpdated?.(result.song);
        }
      } catch (err) {
        console.warn('[Karaoke] Auto-retranslate after LRC switch skipped:', err);
      } finally {
        setIsRetranslatingLrc(false);
      }
    }
  };

  const isWaitingForHostSong = Boolean(
    party?.room && !party.isHost && party.room.karaoke.isChangingSong
  );

  return (
    <div
      className={`min-h-0 flex flex-col bg-slate-50 overflow-hidden ${
        isLandscapeSplit
          ? 'fixed inset-0 z-40 h-[100dvh] w-screen rounded-none border-0'
          : 'h-full rounded-2xl border border-slate-200 shadow-xs'
      }`}
    >
      {(isRetranslatingLrc || isUpgradingAi) && (
        <div className="bg-indigo-600 text-white text-xs font-bold px-4 py-1.5 flex items-center justify-center gap-2 shrink-0">
          <Loader2 size={14} className="animate-spin" />
          <span>กำลังให้ AI แปลภาษาไทยและสร้าง{langMeta.readingLabelTh}ให้ครบทุกท่อน...</span>
        </div>
      )}
      {/* Top Studio Bar (Slim 1-row bar in landscape so YouTube + 5-7 lyric lines fill viewport height) */}
      <div
        className={`bg-white border-b border-slate-200 flex items-center justify-between gap-2 sm:gap-3 shrink-0 ${
          isCompactLandscape
            ? 'px-2.5 py-1'
            : isLandscapeSplit
            ? 'px-4 py-1.5'
            : 'px-4 sm:px-6 py-2.5 sm:py-3'
        }`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className={`inline-flex items-center gap-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors shrink-0 ${
              isCompactLandscape ? 'px-2.5 py-1.5' : 'px-3 py-2'
            }`}
          >
            <ArrowLeft size={15} />
            <span className={isCompactLandscape ? 'hidden lg:inline' : 'hidden sm:inline'}>คลังเพลง</span>
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2
                className={`font-extrabold text-slate-900 truncate ${
                  isCompactLandscape ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'
                }`}
              >
                {currentSong.title}
              </h2>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border shrink-0 ${
                  isChinese
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : isOtherLang
                    ? 'bg-teal-50 text-teal-700 border-teal-200'
                    : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                }`}
              >
                {langMeta.labelTh}
              </span>
              {!isCompactLandscape &&
                (isAlreadyInCommunity && !currentSong.curatedId ? (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                    <Globe2 size={10} />
                    ชุมชน
                  </span>
                ) : eligibility.isTranslated ? (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
                    <Check size={10} />
                    แปลไทยแล้ว
                  </span>
                ) : currentSong.lines.length > 0 ? (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                    ยังไม่แปล (ฟรี)
                  </span>
                ) : null)}
            </div>
            {!isCompactLandscape && (
              <p className="text-xs text-slate-500 truncate">{currentSong.artist}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!party?.room && onHostInviteWithSong && (
            <button
              type="button"
              disabled={party?.connecting}
              onClick={() => onHostInviteWithSong(currentSong)}
              className={`inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition-all disabled:opacity-50 whitespace-nowrap ${
                isCompactLandscape ? 'px-2.5 py-1.5' : 'px-3 py-2'
              }`}
            >
              {party?.connecting ? <Loader2 size={14} className="animate-spin" /> : <Users size={14} />}
              <span className={isCompactLandscape ? 'hidden md:inline' : 'hidden sm:inline'}>
                ชวนเพื่อนร้องเพลงนี้
              </span>
              <span className={isCompactLandscape ? 'md:hidden' : 'sm:hidden'}>ร้องกับเพื่อน</span>
            </button>
          )}
          {isCreator && eligibility.canPublishToCommunity && !isAlreadyInCommunity && (
            <button
              type="button"
              disabled={isPublishingCommunity}
              onClick={() => void handlePublishCurrentSongToCommunity()}
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition-all disabled:opacity-50 ${
                isCompactLandscape ? 'px-2.5 py-1.5' : 'px-3 py-2'
              }`}
            >
              {isPublishingCommunity ? <Loader2 size={14} className="animate-spin" /> : <Globe2 size={14} />}
              <span>แชร์ลงชุมชน</span>
            </button>
          )}
          {isAlreadyInCommunity && !currentSong.curatedId && pushableAiTranslations.length > 0 && (
            <button
              type="button"
              disabled={isPushingAiTranslations}
              onClick={() => void handlePushAiTranslationsToCommunity()}
              title="เติมเฉพาะคำแปลที่แปลด้วย AI ของระบบในท่อนที่ชุมชนยังไม่มีคำแปล (ไม่ทับของเดิมและไม่เปลี่ยนเวลา/เนื้อร้อง)"
              className={`inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition-all disabled:opacity-50 whitespace-nowrap ${
                isCompactLandscape ? 'px-2.5 py-1.5' : 'px-3 py-2'
              }`}
            >
              {isPushingAiTranslations ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Sparkles size={14} />
              )}
              <span>อัปเดตคำแปลลงชุมชน (+{pushableAiTranslations.length} ท่อน)</span>
            </button>
          )}
          {isAlreadyInCommunity && !currentSong.curatedId && !isCompactLandscape && (
            <button
              type="button"
              onClick={() => {
                if (!isUserSignedIn()) {
                  openLoginModal();
                  return;
                }
                setShowReportModal(true);
              }}
              title="แจ้งปัญหาหรือแจ้งลิขสิทธิ์เพลงชุมชน"
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 text-slate-500 text-xs font-bold transition-all"
            >
              <Flag size={14} />
              <span className="hidden md:inline">รายงาน</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`inline-flex items-center gap-1.5 rounded-xl border text-xs font-bold transition-all ${
              isCompactLandscape ? 'px-2.5 py-1.5' : 'px-3 py-2'
            } ${
              isFavorite
                ? 'bg-rose-50 border-rose-200 text-rose-600'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Heart size={15} fill={isFavorite ? 'currentColor' : 'none'} />
            <span className={isCompactLandscape ? 'hidden lg:inline' : 'hidden sm:inline'}>
              {isFavorite ? 'เพลงโปรดแล้ว' : 'บันทึกโปรด'}
            </span>
          </button>
        </div>
      </div>

      {/* Co-op Karaoke Party Live Sync & Duet Bar */}
      {party?.room && (
        <KaraokePartyBar
          party={party}
          lines={currentSong.lines}
          activeLineIndex={activeLineIndex}
          onSyncNowToHost={syncNowToHost}
          onHostChangeSong={onBack}
        />
      )}

      {/* Live BYOK Remaining Quota Banner after fresh translation */}
      {showByokBanner && byokNotice && (
        <div className="bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 py-2 flex items-center justify-between gap-2 text-xs text-emerald-900 font-bold shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Key size={14} className="text-emerald-600 shrink-0" />
            <span className="truncate">{byokNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowByokBanner(false)}
            className="p-1 rounded-lg text-emerald-600 hover:bg-emerald-100 shrink-0"
            aria-label="ปิดแถบแจ้งเตือน"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Action Toast Feedback Banner */}
      {studioToast && (
        <div
          className={`border-b px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-bold shrink-0 ${
            studioToast.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : studioToast.type === 'info'
              ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {studioToast.type === 'error' ? (
              <AlertCircle size={14} className="shrink-0" />
            ) : (
              <CheckCircle2 size={14} className="shrink-0" />
            )}
            <span>{studioToast.message}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {studioToast.showCreatorPublishAction && (
              <button
                type="button"
                disabled={isPublishingCommunity}
                onClick={() => void handlePublishCurrentSongToCommunity()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold"
              >
                <Globe2 size={12} />
                <span>อัปเดตลงชุมชนด้วย</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setStudioToast(null)}
              className="p-1 rounded-lg opacity-70 hover:opacity-100"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Personal Override Indicator + 1-Click Reset Banner (hidden on ultra-short phone landscape to preserve video height) */}
      {!isCompactLandscape && currentSong.hasPersonalOverride && !currentSong.isPrivateSong && (
        <div className="bg-amber-50/90 border-b border-amber-200 px-4 sm:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 shrink-0">
          <div className="flex items-center gap-1.5 font-semibold">
            <Lock size={13} className="text-amber-600 shrink-0" />
            <span>กำลังใช้ฉบับปรับแต่งส่วนตัวของคุณ (บันทึกเฉพาะบัญชีนี้ ไม่กระทบเวอร์ชันชุมชน)</span>
          </div>
          <button
            type="button"
            disabled={isResettingPersonal}
            onClick={() => void handleResetPersonalOverride()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold transition-colors"
          >
            {isResettingPersonal ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
            <span>รีเซ็ตค่าเริ่มต้น</span>
          </button>
        </div>
      )}

      {/* Smart Translation-Status Aware Studio Action Banner (condensed/hidden on ultra-short phone landscape) */}
      {!isCompactLandscape && currentSong.lines.length > 0 && !eligibility.isTranslated ? (
        <div className="bg-indigo-50/80 border-b border-indigo-200 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950 shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles size={14} className="text-indigo-600 shrink-0" />
            <span className="font-semibold">
              เพลงนี้ยังไม่มีคำแปล — สามารถ <span className="font-extrabold">ให้ AI แปลไทยและใส่{langMeta.readingLabelTh}</span> ได้ทุกเมื่อ
              {isCreator && !currentSong.curatedId && !isAlreadyInCommunity
                ? ' หรือกดแชร์ลงชุมชนได้เลยเพื่อให้เพื่อนๆ ช่วยแปลเพิ่มเติม'
                : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isCreator && eligibility.canPublishToCommunity && !currentSong.curatedId && !isAlreadyInCommunity && (
              <button
                type="button"
                disabled={isPublishingCommunity}
                onClick={() => void handlePublishCurrentSongToCommunity()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-2xs transition-all shrink-0"
              >
                {isPublishingCommunity ? <Loader2 size={13} className="animate-spin" /> : <Globe2 size={13} />}
                <span>แชร์ลงชุมชนเลย</span>
              </button>
            )}
            <button
              type="button"
              disabled={isUpgradingAi}
              onClick={() => void handleAiTranslateCurrentSong()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-2xs transition-all shrink-0"
            >
              {isUpgradingAi ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              <span>ให้ AI แปลไทย & ใส่{langMeta.readingLabelTh}</span>
            </button>
          </div>
        </div>
      ) : !isCompactLandscape &&
        currentSong.lines.length > 0 &&
        eligibility.isTranslated &&
        !eligibility.canPublishToCommunity &&
        isCreator &&
        !currentSong.curatedId &&
        !isAlreadyInCommunity ? (
        <div className="bg-amber-50/80 border-b border-amber-200 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles size={14} className="text-amber-600 shrink-0" />
            <span className="font-semibold">
              เพลงนี้ <span className="font-extrabold">แปลภาษาไทยแล้ว</span> แต่ยังไม่มี{langMeta.readingLabelTh}ครบทุกท่อน — เพิ่ม{langMeta.readingLabelTh}ก่อนจึงจะแชร์ลงชุมชนได้
            </span>
          </div>
          <button
            type="button"
            disabled={isUpgradingAi}
            onClick={() => void handleAiTranslateCurrentSong()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold shadow-2xs transition-all shrink-0"
          >
            {isUpgradingAi ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            <span>ให้ AI เพิ่ม{langMeta.readingLabelTh}ให้ครบ</span>
          </button>
        </div>
      ) : (
        !isCompactLandscape &&
        isCreator &&
        eligibility.canPublishToCommunity &&
        !currentSong.curatedId &&
        !isAlreadyInCommunity && (
          <div className="bg-emerald-50/80 border-b border-emerald-200 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950 shrink-0">
            <div className="flex items-center gap-2">
              <Globe2 size={14} className="text-emerald-600 shrink-0" />
              <span className="font-semibold">
                เพลงนี้แปลเรียบร้อยแล้ว — คุณสามารถปรับเวลาเพิ่มเติมก่อน หรือแชร์ลงคลังชุมชนได้เลย
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMode('edit')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100 text-xs font-bold"
              >
                <Clock size={12} />
                <span>ปรับเวลาก่อน</span>
              </button>
              <button
                type="button"
                disabled={isPublishingCommunity}
                onClick={() => void handlePublishCurrentSongToCommunity()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-2xs"
              >
                {isPublishingCommunity ? <Loader2 size={12} className="animate-spin" /> : <Globe2 size={12} />}
                <span>แชร์ลงชุมชนเลย</span>
              </button>
            </div>
          </div>
        )
      )}

      {/* Partial Missing-Lines Detection Banner */}
      {!isCompactLandscape &&
        mode === 'sing' &&
        currentSong.lines.length > 0 &&
        eligibility.isTranslated &&
        eligibility.incompleteLineIndices.length > 0 &&
        !(
          !eligibility.canPublishToCommunity &&
          isCreator &&
          !currentSong.curatedId &&
          !isAlreadyInCommunity
        ) && (
          <div className="bg-amber-50/90 border-b border-amber-200 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shrink-0">
            <div className="flex items-center gap-2">
              <Sparkles size={14} className="text-amber-600 shrink-0" />
              <span className="font-semibold">
                ตรวจพบ{' '}
                <span className="font-extrabold">
                  {eligibility.incompleteLineIndices.length} ท่อนที่ยังแปลไม่ครบ
                </span>{' '}
                (ท่อน{' '}
                {eligibility.incompleteLineIndices
                  .slice(0, 5)
                  .map((i) => `#${i + 1}`)
                  .join(', ')}
                {eligibility.incompleteLineIndices.length > 5
                  ? ` และอีก ${eligibility.incompleteLineIndices.length - 5} ท่อน`
                  : ''}
                ) — กดแปลเฉพาะท่อนที่ขาดได้ทันทีโดยไม่ต้องแปลใหม่ทั้งเพลง
              </span>
            </div>
            <button
              type="button"
              disabled={eligibility.incompleteLineIndices.some((i) => translatingLineIndices.has(i))}
              onClick={() =>
                void handleTranslateSpecificLines(
                  eligibility.incompleteLineIndices,
                  currentSong.lines,
                  false
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold shadow-2xs transition-all shrink-0"
            >
              {eligibility.incompleteLineIndices.some((i) => translatingLineIndices.has(i)) ? (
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

      {/* Main Two-Zone Studio Workspace (Strictly Viewport-Locked so ONLY Lyrics Pane Scrolls) */}
      <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
        {isWaitingForHostSong && (
          <div className="absolute inset-0 z-30 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-6">
            <div className="max-w-md w-full rounded-3xl bg-white border border-indigo-200 shadow-2xl p-6 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto">
                <Loader2 size={28} className="animate-spin" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">
                Host กำลังเปลี่ยนเพลงใหม่ กรุณารอสักครู่...
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                เมื่อ {party?.room?.hostName || 'Host'} เลือกเพลงใหม่เรียบร้อยแล้ว หน้าจอของคุณจะเข้าสู่เพลงใหม่ให้อัตโนมัติทันทีครับ
                ระหว่างรอคุณยังสามารถพิมพ์แชทขอเพลง กดเชียร์ หรือเปิดไมค์คุยกับเพื่อนด้านบนได้ตามปกติ
              </p>
            </div>
          </div>
        )}

      <div
        className={`flex-1 min-h-0 grid overflow-hidden ${
          isLandscapeSplit
            ? isCompactLandscape
              ? 'grid-cols-12 gap-2 p-1.5'
              : 'grid-cols-12 gap-3.5 lg:gap-4 p-2.5 lg:p-3.5'
            : 'grid-cols-1 gap-0'
        }`}
      >
        {/* LEFT ZONE: Full 16:9 Height-Fitted YouTube Video (100% visible without scrolling) + Collapsible Controls */}
        <div
          className={`min-h-0 flex flex-col ${
            isLandscapeSplit
              ? isCompactLandscape
                ? 'col-span-5 gap-1.5 p-0 bg-transparent border-b-0 overflow-hidden'
                : 'col-span-5 gap-2.5 p-0 bg-transparent border-b-0 overflow-hidden'
              : 'max-h-[44%] gap-2.5 p-3 sm:p-4 bg-white border-b border-slate-200 overflow-y-auto overscroll-contain'
          }`}
        >
          <div
            className={
              isLandscapeSplit
                ? 'flex-1 min-h-[120px] w-full flex items-center justify-center [container-type:size]'
                : 'w-full shrink-0'
            }
          >
            <YouTubeKaraokePlayer
              ref={playerRef}
              videoId={currentSong.videoId}
              alternativeVideoIds={currentSong.alternativeVideoIds}
              playbackRate={playbackRate}
              onTimeUpdate={handleTimeUpdate}
              onPlayStateChange={setIsPlaying}
              compact={isCompactLandscape}
              fitContainer={isLandscapeSplit}
            />
          </div>

          <YouTubeSnipNotice className="shrink-0" />

          <div
            className={
              isLandscapeSplit
                ? 'shrink-0 max-h-[46%] overflow-y-auto overscroll-contain space-y-2'
                : 'space-y-2.5'
            }
          >
          {/* Compact Quick Controls Bar + Collapsible Fine-Tune Drawer */}
          <div
            id="tutorial-karaoke-studio-controls"
            className={`bg-white border border-slate-200 shadow-2xs shrink-0 ${
              isCompactLandscape ? 'rounded-xl p-1.5 space-y-1.5' : 'rounded-2xl p-2.5 sm:p-3 space-y-2'
            }`}
          >
            {/* Always-Visible 1-Row Quick Strip: Speed + Display Toggles + Expand/Collapse Button */}
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                {!isCompactLandscape && (
                  <span className="text-[11px] font-bold text-slate-500 mr-0.5">ความเร็ว:</span>
                )}
                {[0.75, 0.85, 1].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setPlaybackRate(rate)}
                    className={`rounded-lg font-bold border transition-all cursor-pointer ${
                      isCompactLandscape ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                    } ${
                      playbackRate === rate
                        ? 'bg-indigo-600 border-indigo-600 text-white shadow-2xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 flex-wrap">
                {eligibility.hasTranslation && (
                  <button
                    type="button"
                    onClick={() => setShowThai((v) => !v)}
                    className={`rounded-lg font-bold border transition-all cursor-pointer ${
                      isCompactLandscape ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                    } ${
                      showThai
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}
                  >
                    {showThai ? '✓ แปลไทย' : 'แปลไทย'}
                  </button>
                )}
                {hasAnyReading && (
                  <button
                    type="button"
                    onClick={() => setShowReading((v) => !v)}
                    className={`rounded-lg font-bold border transition-all cursor-pointer ${
                      isCompactLandscape ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                    } ${
                      showReading
                        ? isChinese
                          ? 'bg-rose-50 border-rose-200 text-rose-700'
                          : isOtherLang
                          ? 'bg-teal-50 border-teal-200 text-teal-700'
                          : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                        : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}
                  >
                    {showReading ? `✓ ${langMeta.readingLabelTh}` : langMeta.readingLabelTh}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setControlsExpanded((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border font-bold transition-all cursor-pointer ${
                    isCompactLandscape ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
                  } ${
                    controlsExpanded
                      ? 'bg-slate-800 border-slate-800 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                  title={controlsExpanded ? 'ซ่อนแถบควบคุมละเอียด' : 'แสดงแถบปรับจังหวะและวนซ้ำ'}
                >
                  <SlidersHorizontal size={11} />
                  <span>{controlsExpanded ? 'ซ่อนแถบควบคุม' : 'ปรับควบคุม'}</span>
                  {controlsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              </div>
            </div>

            {/* Collapsible Fine Controls: Sync Offset, Loop Line, Edit & LRC Version */}
            {controlsExpanded && (
              <>
                {currentSong.isSynced && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs">
                      <SlidersHorizontal size={13} className="text-slate-400" />
                      <span className="font-bold text-slate-600">ปรับจังหวะเนื้อเพลง:</span>
                      <span className="font-mono font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md tabular-nums">
                        {syncOffsetSec > 0 ? `+${syncOffsetSec.toFixed(1)}s` : `${syncOffsetSec.toFixed(1)}s`}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustOffset(-0.5)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-slate-700"
                        title="เนื้อเพลงช้าลง 0.5 วินาที"
                      >
                        -0.5s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustOffset(-0.1)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-slate-700"
                      >
                        -0.1s
                      </button>
                      {syncOffsetSec !== 0 && (
                        <button
                          type="button"
                          onClick={resetOffset}
                          className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500"
                          title="รีเซ็ตจังหวะเป็น 0.0s"
                        >
                          <RotateCcw size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => adjustOffset(0.1)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-slate-700"
                      >
                        +0.1s
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustOffset(0.5)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-slate-700"
                        title="เนื้อเพลงเร็วขึ้น 0.5 วินาที"
                      >
                        +0.5s
                      </button>
                    </div>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  {loopLineIndex !== null ? (
                    <button
                      type="button"
                      onClick={() => setLoopLineIndex(null)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-bold"
                    >
                      <Repeat size={13} />
                      <span>กำลังวนซ้ำบรรทัดที่ {loopLineIndex + 1} (แตะเพื่อปิด)</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={activeLineIndex < 0}
                      onClick={() => activeLineIndex >= 0 && handleToggleLoopLine(activeLineIndex)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-amber-50 border border-slate-200 text-slate-600 hover:text-amber-800 font-semibold disabled:opacity-40 transition-colors"
                    >
                      <Repeat size={13} />
                      <span>วนซ้ำท่อนปัจจุบัน</span>
                    </button>
                  )}

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setEditorFocusLineIndex(activeLineIndex >= 0 ? activeLineIndex : 0);
                        setMode((m) => (m === 'edit' ? 'sing' : 'edit'));
                      }}
                      className="inline-flex items-center gap-1 text-slate-700 hover:text-indigo-700 font-bold"
                    >
                      <Pencil size={12} />
                      <span>{mode === 'edit' ? 'กลับโหมดร้อง' : 'แก้เนื้อ / จับเวลา'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenLrcPicker}
                      className="text-indigo-600 hover:text-indigo-800 font-bold hover:underline"
                    >
                      เปลี่ยนเวอร์ชัน LRC
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Tap-to-Explain Word Card (shown inline on desktop below controls when a word is tapped) */}
          {selectedWord && (
            <div className="bg-white rounded-2xl border-2 border-indigo-200 p-4 shadow-sm space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-base font-extrabold text-slate-900">{selectedWord.word}</span>
                  {wordExplain?.reading && (
                    <span className={`text-xs font-bold ${isChinese ? 'text-rose-600' : 'text-indigo-600'}`}>
                      {wordExplain.reading}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => speakTappedWord(selectedWord.word)}
                    disabled={isSpeakingWord}
                    className="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700"
                    title="ฟังเสียงอ่าน"
                  >
                    {isSpeakingWord ? <Loader2 size={14} className="animate-spin" /> : <Volume2 size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedWord(null)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              {isExplainingWord ? (
                <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                  <Loader2 size={14} className="animate-spin text-indigo-600" />
                  <span>กำลังอธิบายความหมายในบริบทของเพลง...</span>
                </div>
              ) : wordExplain ? (
                <div className="space-y-1.5 text-xs">
                  <div className="text-sm font-bold text-indigo-900">{wordExplain.meaningTh}</div>
                  <p className="text-slate-600 leading-relaxed">{wordExplain.contextExplanationTh}</p>
                  {wordExplain.example && (
                    <p className="text-slate-500 italic pt-1 border-t border-slate-100">
                      ตัวอย่าง: {wordExplain.example}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    {wordExplainNeedsLogin ? (
                      <button
                        type="button"
                        onClick={() => openLoginModal()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs"
                      >
                        <LogIn size={13} />
                        <span>เข้าสู่ระบบด้วย Google</span>
                      </button>
                    ) : (
                      <SaveToWordbookButton
                        word={selectedWord.word}
                        lang={isChinese ? 'CN' : 'EN'}
                        meaningTh={wordExplain.meaningTh}
                        reading={wordExplain.reading}
                        example={wordExplain.example || selectedWord.lineText}
                        source="karaoke"
                        sourceLabel={`เพลง ${currentSong.title}`}
                        size="xs"
                        compactLabel
                      />
                    )}

                    {/* Explicit 2-button choice: Free Dict vs AI Context (BYOK or 1 credit) */}
                    <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => void fetchFreeWordLookup(selectedWord.word, selectedWord.lineText)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                          !isWordExplainAi && !wordExplainNeedsLogin
                            ? 'bg-emerald-600 border-emerald-600 text-white shadow-2xs'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-emerald-50 hover:text-emerald-700'
                        }`}
                      >
                        <BookOpen size={12} />
                        <span>แบบฟรี (0 เครดิต)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void fetchAiWordExplanation(selectedWord.word, selectedWord.lineText, false)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                          isWordExplainAi
                            ? 'bg-indigo-600 border-indigo-600 text-white shadow-2xs'
                            : 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                        }`}
                      >
                        <Sparkles size={12} />
                        <span>
                          {explainQuota.hasKey && explainQuota.canUseFree
                            ? `ใช้ AI อธิบายลึก (BYOK ${explainQuota.remaining}/${explainQuota.limit})`
                            : 'ใช้ AI อธิบายลึก (BYOK / 1 เครดิต)'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void fetchFreeWordLookup(selectedWord.word, selectedWord.lineText)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold"
                  >
                    <BookOpen size={12} />
                    <span>ดูแบบฟรี (0 เครดิต)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fetchAiWordExplanation(selectedWord.word, selectedWord.lineText, false)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-bold"
                  >
                    <Sparkles size={12} />
                    <span>ใช้ AI อธิบายลึก (BYOK / 1 เครดิต)</span>
                  </button>
                </div>
              )}
            </div>
          )}
          </div>
        </div>

        {/* RIGHT ZONE: Spacious Lyrics / Quiz / Vocab Studio Panel (5-7+ Full Lyric Lines in Landscape) */}
        <div
          className={`flex-1 min-h-0 flex flex-col bg-white border-slate-200 overflow-hidden ${
            isLandscapeSplit
              ? isCompactLandscape
                ? 'col-span-7 rounded-xl border shadow-xs'
                : 'col-span-7 rounded-2xl border shadow-sm'
              : ''
          }`}
        >
          {/* Single Slim Mode Switcher + Merged Scroll Mode & Tap-to-Explain Bar */}
          <div
            className={`border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-1.5 shrink-0 ${
              isCompactLandscape
                ? 'px-2 py-1'
                : isLandscapeSplit
                ? 'px-3 py-1.5'
                : 'px-4 py-2.5'
            }`}
          >
            <div
              id="tutorial-karaoke-studio-modes"
              className="flex items-center gap-1 flex-1 sm:flex-none overflow-x-auto"
            >
              <button
                type="button"
                onClick={() => setMode('sing')}
                className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-lg font-bold transition-all shrink-0 ${
                  isCompactLandscape
                    ? 'px-2 py-1 text-[11px]'
                    : isLandscapeSplit
                    ? 'px-2.5 py-1.5 text-xs'
                    : 'px-3.5 py-2 text-xs'
                } ${
                  mode === 'sing'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Mic size={isCompactLandscape ? 11 : 13} />
                <span>{isCompactLandscape ? 'ร้อง' : 'ร้องเพลง'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorFocusLineIndex(activeLineIndex >= 0 ? activeLineIndex : 0);
                  setMode('edit');
                }}
                className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-lg font-bold transition-all shrink-0 ${
                  isCompactLandscape
                    ? 'px-2 py-1 text-[11px]'
                    : isLandscapeSplit
                    ? 'px-2.5 py-1.5 text-xs'
                    : 'px-3.5 py-2 text-xs'
                } ${
                  mode === 'edit'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Pencil size={isCompactLandscape ? 11 : 12} />
                <span>{isCompactLandscape ? 'แก้เนื้อ' : 'แก้เนื้อ / จับเวลา'}</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('quiz')}
                className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-lg font-bold transition-all shrink-0 ${
                  isCompactLandscape
                    ? 'px-2 py-1 text-[11px]'
                    : isLandscapeSplit
                    ? 'px-2.5 py-1.5 text-xs'
                    : 'px-3.5 py-2 text-xs'
                } ${
                  mode === 'quiz'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Puzzle size={isCompactLandscape ? 11 : 13} />
                <span>Quiz</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('vocab')}
                className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-lg font-bold transition-all shrink-0 ${
                  isCompactLandscape
                    ? 'px-2 py-1 text-[11px]'
                    : isLandscapeSplit
                    ? 'px-2.5 py-1.5 text-xs'
                    : 'px-3.5 py-2 text-xs'
                } ${
                  mode === 'vocab'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <BookOpen size={isCompactLandscape ? 11 : 13} />
                <span>ศัพท์ ({currentSong.vocabDeck?.length || 0})</span>
              </button>
            </div>

            {mode === 'sing' && currentSong.lines.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {/* Merged Auto-Center vs Free-Scroll toggle (saves full header row in landscape) */}
                {isLandscapeSplit && (
                  <div className="inline-flex items-center bg-slate-100 border border-slate-200 rounded-lg p-0.5">
                    <button
                      type="button"
                      onClick={() => setLyricsScrollMode('auto')}
                      className={`inline-flex items-center gap-1 rounded-md font-bold transition-all cursor-pointer ${
                        isCompactLandscape ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
                      } ${
                        lyricsScrollMode === 'auto'
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="เลื่อนเนื้อเพลงตามท่อนปัจจุบันอัตโนมัติให้อยู่กลางจอ"
                    >
                      <Lock size={10} />
                      <span>อัตโนมัติ</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLyricsScrollMode('free')}
                      className={`inline-flex items-center gap-1 rounded-md font-bold transition-all cursor-pointer ${
                        isCompactLandscape ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
                      } ${
                        lyricsScrollMode === 'free'
                          ? 'bg-slate-900 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                      title="เลื่อนดูเนื้อเพลงเองได้อิสระ"
                    >
                      <Hand size={10} />
                      <span>อิสระ</span>
                    </button>
                  </div>
                )}

                <div
                  id="tutorial-karaoke-studio-wordtap"
                  className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200"
                >
                  <span className="text-[10px] font-bold text-slate-500 px-1.5 hidden xl:inline">
                    แตะคำ:
                  </span>
                  <button
                    type="button"
                    onClick={() => setWordTapMode('free')}
                    className={`inline-flex items-center gap-1 rounded-md font-bold transition-all ${
                      isCompactLandscape ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
                    } ${
                      wordTapMode === 'free'
                        ? 'bg-white text-emerald-700 shadow-2xs border border-emerald-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <BookOpen size={10} />
                    <span>ฟรี</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setWordTapMode('ai')}
                    className={`inline-flex items-center gap-1 rounded-md font-bold transition-all ${
                      isCompactLandscape ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
                    } ${
                      wordTapMode === 'ai'
                        ? 'bg-indigo-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-indigo-700'
                    }`}
                  >
                    <Zap size={10} />
                    <span>{isCompactLandscape ? 'AI' : 'ใช้ AI'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Active Mode Content */}
          <div
            id="tutorial-karaoke-studio-workspace"
            className="flex-1 min-h-0 overflow-hidden"
          >
            {mode === 'sing' && currentSong.lines.length === 0 && (
              <div className="h-full overflow-y-auto p-5 sm:p-6 flex flex-col gap-4">
                <div className="rounded-2xl bg-indigo-50/70 border border-indigo-200 p-4 flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                    <FileText size={20} />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-sm font-extrabold text-slate-900">
                      เล่นคลิป YouTube ได้เลย — และวางเนื้อเพลงเพิ่มเองได้ทันที!
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      เพลงนี้ยังไม่มีเนื้อร้องอัตโนมัติในฐานข้อมูล คุณสามารถก๊อปปี้เนื้อเพลงมาวางด้านล่าง (รองรับทั้งข้อความยาวๆ และไฟล์ LRC แบบ [01:24]) เพื่อร้องแบบฟรี 100% หรือให้ AI แปลไทยและใส่{langMeta.readingLabelTh}ได้เลยครับ
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-extrabold text-slate-800">
                      วางเนื้อเพลงที่นี่ (1 บรรทัด = 1 ท่อน)
                    </label>
                    <span className="text-[11px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md">
                      แบ่งได้ {emptyPastePreviewCount} ท่อน
                    </span>
                  </div>

                  <textarea
                    value={emptyPasteText}
                    onChange={(e) => setEmptyPasteText(e.target.value)}
                    rows={9}
                    placeholder="วางเนื้อเพลงทั้งหมดที่นี่... หากก๊อปมาเป็นข้อความยาวติดกัน สามารถกดปุ่ม 'จัดแบ่งท่อนอัตโนมัติ' ด้านล่างได้ฟรีครับ"
                    className="w-full px-4 py-3 rounded-2xl bg-slate-50 focus:bg-white border border-slate-200 focus:border-indigo-400 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-100 resize-y"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 font-semibold cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={emptyStripHeaders}
                        onChange={(e) => setEmptyStripHeaders(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>ตัดหัวข้อ [Verse] / [Chorus] ออกอัตโนมัติ</span>
                    </label>

                    {(emptyPasteNeedsSplit || emptyPasteText.trim().length > 60) && (
                      <button
                        type="button"
                        onClick={() =>
                          setEmptyPasteText(
                            smartSplitLongLyrics(emptyPasteText, {
                              stripSectionHeaders: emptyStripHeaders,
                            })
                          )
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                          emptyPasteNeedsSplit
                            ? 'bg-amber-500 border-amber-500 text-white hover:bg-amber-600 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Wand2 size={13} />
                        <span>จัดแบ่งท่อนอัตโนมัติ (ฟรี 0 เครดิต)</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    disabled={emptyPastePreviewCount === 0 || isUpgradingAi}
                    onClick={() => void handleApplyEmptyLyrics(false)}
                    className="px-4 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-900 text-xs font-extrabold border border-slate-200 flex flex-col items-center justify-center gap-0.5 transition-all"
                  >
                    <span>บันทึกเนื้อร้องเฉยๆ (ฟรี 100%)</span>
                    <span className="text-[10px] font-medium text-slate-500">
                      0 เครดิต • บันทึกเฉพาะบัญชีส่วนตัว
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={emptyPastePreviewCount === 0 || isUpgradingAi}
                    onClick={() => void handleApplyEmptyLyrics(true)}
                    className="px-4 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold shadow-sm flex flex-col items-center justify-center gap-0.5 transition-all"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Sparkles size={14} />
                      <span>บันทึก + ให้ AI แปลไทย & ใส่{langMeta.readingLabelTh}</span>
                    </span>
                    <span className="text-[10px] font-medium text-indigo-100">
                      ใช้โควตา BYOK ฟรี หรือ 2 เครดิต • พร้อมแชร์ชุมชน
                    </span>
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-100 text-center">
                  <button
                    type="button"
                    onClick={handleOpenLrcPicker}
                    className="text-xs font-bold text-indigo-600 hover:text-indigo-800 hover:underline"
                  >
                    หรือลองค้นหาเนื้อเพลงแบบระบุเวลาจากฐานข้อมูล LRCLIB ด้วยชื่ออื่น
                  </button>
                </div>
              </div>
            )}

            {mode === 'sing' && currentSong.lines.length > 0 && (
              <KaraokeLyricsView
                lines={currentSong.lines}
                language={currentSong.language}
                isSynced={currentSong.isSynced}
                effectiveTimeSec={effectiveTimeSec}
                activeLineIndex={activeLineIndex}
                loopLineIndex={loopLineIndex}
                showThai={showThai}
                showPinyin={showReading}
                showReading={showReading}
                duetMode={Boolean(party?.room?.karaoke.duetMode)}
                myRoleSlot={party?.myRoleSlot || 'audience'}
                onLineClick={handleLineClick}
                onToggleLoopLine={handleToggleLoopLine}
                onWordTap={handleWordTap}
                onQuickUpdateLineTime={(lineIdx, newTime) =>
                  void handleQuickUpdateLineTime(lineIdx, newTime)
                }
                onOpenFullEditor={(focusIdx, initialTab) => {
                  setEditorFocusLineIndex(focusIdx ?? 0);
                  setEditorInitialTab(initialTab || 'line');
                  setMode('edit');
                }}
                incompleteLineIndices={eligibility.isTranslated ? incompleteLineSet : undefined}
                translatingLineIndices={translatingLineIndices}
                onTranslateSingleLine={(lineIdx) =>
                  void handleTranslateSpecificLines([lineIdx], currentSong.lines, false)
                }
                densityMode={
                  isCompactLandscape
                    ? 'compact_landscape'
                    : isLandscapeSplit
                    ? 'landscape'
                    : 'default'
                }
                scrollMode={lyricsScrollMode}
                onScrollModeChange={setLyricsScrollMode}
                hideHeaderBar={isLandscapeSplit}
              />
            )}

            {mode === 'edit' && (
              <KaraokeTimingEditor
                song={
                  isAlreadyInCommunity && !currentSong.isPublishedToCommunity
                    ? { ...currentSong, isPublishedToCommunity: true }
                    : currentSong
                }
                currentTimeSec={currentTimeSec}
                syncOffsetSec={syncOffsetSec}
                isPlaying={isPlaying}
                playbackRate={playbackRate}
                isCreator={isCreator}
                initialFocusLineIndex={editorFocusLineIndex}
                initialSyncTab={editorInitialTab}
                isSaving={isSavingLyrics || isPublishingCommunity}
                translatingLineIndices={translatingLineIndices}
                getPreciseTimeSec={() => playerRef.current?.getPreciseCurrentTime() ?? currentTimeSec}
                onSeekTo={(sec) => playerRef.current?.seekTo(sec, true)}
                onTogglePlay={() => playerRef.current?.togglePlay()}
                onChangePlaybackRate={(rate) => {
                  setPlaybackRate(rate);
                  playerRef.current?.setPlaybackRate(rate);
                }}
                onSavePersonal={handleSavePersonalLines}
                onSaveAndPublishCommunity={handleSaveAndPublishCommunity}
                onSaveAndTranslateAi={async (lines, isSynced) => {
                  await handleSavePersonalLines(lines, isSynced);
                  await handleAiTranslateCurrentSong(lines, false, false);
                }}
                onTranslateLines={(indices, lines, onApplied) =>
                  handleTranslateSpecificLines(indices, lines, false, onApplied)
                }
                onCancel={() => setMode('sing')}
              />
            )}

            {mode === 'quiz' && (
              <KaraokeGapFillQuiz
                lines={currentSong.lines}
                language={currentSong.language}
                onSeekToLine={(t) => playerRef.current?.seekTo(Math.max(0, t - syncOffsetSec), true)}
                onQuizComplete={(score, total) => {
                  recordKaraokeHistory(currentSong, { score, total }).catch(() => {});
                }}
              />
            )}

            {mode === 'vocab' && (
              <KaraokeVocabDeck
                vocabDeck={currentSong.vocabDeck || []}
                lines={currentSong.lines}
                language={currentSong.language}
                songTitle={currentSong.title}
                onSeekToTime={(t) => {
                  setMode('sing');
                  playerRef.current?.seekTo(Math.max(0, t - syncOffsetSec), true);
                }}
              />
            )}
          </div>
        </div>
      </div>
      </div>

      {/* Alternative LRC Version Picker Modal */}
      {showLrcPicker && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-lg w-full max-h-[82vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">เปลี่ยนเวอร์ชันจังหวะเนื้อเพลง (LRC)</h3>
                <p className="text-xs text-slate-500">เลือกเวอร์ชันที่ความยาวใกล้เคียงกับวิดีโอ YouTube ที่สุด (ฟรี 0 เครดิต)</p>
              </div>
              <button
                type="button"
                onClick={() => setShowLrcPicker(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 border-b border-slate-100 flex gap-2">
              <input
                type="text"
                value={lrcQuery}
                onChange={(e) => setLrcQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSearchLrc()}
                placeholder="พิมพ์ชื่อเพลง + ชื่อนักร้อง..."
                className="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={handleSearchLrc}
                disabled={isLoadingLrc}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs inline-flex items-center gap-1.5"
              >
                {isLoadingLrc ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                <span>ค้นหา</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {lrcCandidates.length === 0 && !isLoadingLrc && (
                <p className="text-center text-xs text-slate-400 py-8">ไม่พบเวอร์ชันเนื้อเพลง ลองพิมพ์เฉพาะชื่อเพลงสั้นๆ ครับ</p>
              )}
              {lrcCandidates.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  disabled={!cand.hasSynced}
                  onClick={() => applyAlternativeLrcTiming(cand)}
                  className="w-full text-left p-3.5 rounded-2xl border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40 transition-all flex items-center justify-between gap-3 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">{cand.trackName}</div>
                    <div className="text-xs text-slate-500 truncate">
                      {cand.artistName} {cand.duration ? `• ${Math.floor(cand.duration / 60)}:${String(cand.duration % 60).padStart(2, '0')}` : ''}
                    </div>
                  </div>
                  {cand.hasSynced ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold shrink-0">
                      <Check size={12} /> Synced
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400 shrink-0">ไม่ระบุเวลา</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Credit / BYOK Quota Fallback Modal (Tap-to-Explain 1 cr & Studio AI Translate 2 cr) */}
      {creditFallbackModal && (
        <ByokQuotaFallbackModal
          isOpen={creditFallbackModal.isOpen}
          onClose={() => {
            if (!isCreditFallbackBusy) setCreditFallbackModal(null);
          }}
          feature={creditFallbackModal.feature}
          reason={creditFallbackModal.reason}
          creditCost={creditFallbackModal.creditCost}
          isBusy={isCreditFallbackBusy}
          onUseCredits={() => {
            if (!creditFallbackModal) return;
            if (creditFallbackModal.translateLinesJob) {
              void handleTranslateSpecificLines(
                creditFallbackModal.translateLinesJob.targetIndices,
                creditFallbackModal.translateLinesJob.sourceLines,
                true,
                creditFallbackModal.translateLinesJob.onApplied
              );
            } else if (creditFallbackModal.feature === 'karaoke_translate') {
              void handleAiTranslateCurrentSong(
                creditFallbackModal.pendingLines,
                true,
                Boolean(creditFallbackModal.publishAfter)
              );
            } else if (creditFallbackModal.word && creditFallbackModal.lineText !== undefined) {
              void fetchAiWordExplanation(
                creditFallbackModal.word,
                creditFallbackModal.lineText,
                true
              );
            }
          }}
          onRetryByok={
            creditFallbackModal.reason === 'byok_google_503'
              ? () => {
                  const snapshot = creditFallbackModal;
                  setCreditFallbackModal(null);
                  if (snapshot.translateLinesJob) {
                    void handleTranslateSpecificLines(
                      snapshot.translateLinesJob.targetIndices,
                      snapshot.translateLinesJob.sourceLines,
                      false,
                      snapshot.translateLinesJob.onApplied
                    );
                  } else if (snapshot.feature === 'karaoke_translate') {
                    void handleAiTranslateCurrentSong(
                      snapshot.pendingLines,
                      false,
                      Boolean(snapshot.publishAfter)
                    );
                  } else if (snapshot.word && snapshot.lineText !== undefined) {
                    void fetchAiWordExplanation(snapshot.word, snapshot.lineText, false);
                  }
                }
              : undefined
          }
        />
      )}

      {/* Community Song Report / Takedown Modal */}
      <KaraokeReportModal
        isOpen={showReportModal}
        songKey={currentSong.songKey}
        songTitle={currentSong.title}
        artist={currentSong.artist}
        onClose={() => setShowReportModal(false)}
      />
    </div>
  );
};

export default KaraokeStudio;
