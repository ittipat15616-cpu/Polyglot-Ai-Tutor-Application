import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Film,
  Globe,
  Heart,
  History,
  Key,
  Loader2,
  Lock,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Trash2,
  Upload,
  Users,
  X,
  Youtube,
} from 'lucide-react';
import {
  CINEMA_CATEGORY_META,
  CURATED_CINEMA_CLIPS,
} from '../../data/cinema/curatedClips';
import {
  CINEMA_CHUNK_DURATION_SEC,
  CinemaCacheManifestEntry,
  CinemaCacheStatus,
  CinemaCategory,
  CinemaChunkData,
  CinemaDifficulty,
  CinemaFavorite,
  CinemaHistoryItem,
  CinemaRawCaptionLine,
  CinemaResolveResponse,
  CinemaSearchResult,
  CinemaVideoSession,
} from '../../types/cinema';
import {
  deleteCinemaCommunityClip,
  deleteCinemaHistoryItem,
  loadCinemaCacheManifest,
  loadCinemaCommunityClips,
  loadCinemaFavorites,
  loadCinemaHistory,
  loadLocalMp4ClipSummary,
  loadPersonalCinemaOverride,
  makeClientCinemaVideoKey,
  mergeCinemaChunksWithPersonalOverride,
  resolveCinemaVideo,
  searchCinemaYouTube,
  toggleCinemaFavorite,
} from '../../services/cinemaService';
import {
  formatTimeMMSS,
  groupRawCaptionsByChunk,
  loadLocalMp4ChunksCache,
  makeLocalMp4VideoKey,
  parseSrtOrVtt,
  probeLocalVideoDuration,
} from '../../utils/cinemaUtils';
import {
  getKaraokeLanguageMeta,
  isMainKaraokeLanguage,
  OTHER_LANGUAGE_OPTIONS,
} from '../../utils/karaokeUtils';
import {
  getByokQuotaStatus,
  getResetTimeLabelThai,
  syncByokDailyUsageWithFirestore,
} from '../../services/byokService';
import { auth } from '../../firebase';
import { isAdminEmail } from '../../types/subscription';
import CinemaStudio from './CinemaStudio';
import CinemaNoCcModal from './CinemaNoCcModal';
import CinemaLiveMicModal from './CinemaLiveMicModal';

interface CinemaAreaProps {
  activeLang: 'EN' | 'CN' | 'TH';
  onAskAI?: (prompt: string) => void;
  onNavigateTab?: (tab: string) => void;
  hasFullPageAccess?: boolean;
  onOpenSubscription?: (tab?: 'tiers' | 'lifetime') => void;
}

type CinemaLobbyTab = 'curated' | 'community' | 'youtube' | 'local_mp4' | 'favorites' | 'history';
type CinemaHubMode = 'main' | 'other';

const CinemaArea: React.FC<CinemaAreaProps> = ({
  activeLang,
  onAskAI,
  onNavigateTab,
  hasFullPageAccess = true,
  onOpenSubscription,
}) => {
  const isChineseMode = activeLang === 'CN';
  const currentLang = isChineseMode ? 'zh' : 'en';

  // Main EN/CN Hub vs Dedicated "Other Languages" Hub (mirrors Karaoke's Other Languages Hub)
  const [hubMode, setHubMode] = useState<CinemaHubMode>('main');
  const isOtherHub = hubMode === 'other';
  const [selectedOtherLangTab, setSelectedOtherLangTab] = useState<string>('all');
  const [selectedOtherImportLang, setSelectedOtherImportLang] = useState<string>('auto');
  const [customOtherLangLabel, setCustomOtherLangLabel] = useState<string>('');

  const [lobbyTab, setLobbyTab] = useState<CinemaLobbyTab>(
    hasFullPageAccess ? 'curated' : 'community'
  );
  const [categoryFilter, setCategoryFilter] = useState<'all' | CinemaCategory>('all');
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | CinemaDifficulty>('all');
  const [cacheFilter, setCacheFilter] = useState<'all' | CinemaCacheStatus>('all');
  const [searchInput, setSearchInput] = useState('');
  const [ccOnlySearch, setCcOnlySearch] = useState(false);

  // Data state
  const [cacheManifest, setCacheManifest] = useState<Record<string, CinemaCacheManifestEntry>>({});
  const [communityClips, setCommunityClips] = useState<CinemaCacheManifestEntry[]>([]);
  const [favorites, setFavorites] = useState<CinemaFavorite[]>([]);
  const [history, setHistory] = useState<CinemaHistoryItem[]>([]);
  const [ytResults, setYtResults] = useState<CinemaSearchResult[]>([]);
  const [ytFilteredOut, setYtFilteredOut] = useState(0);
  const [isSearchingYt, setIsSearchingYt] = useState(false);
  const [ytError, setYtError] = useState<string | null>(null);

  // Active Theater Session
  const [activeSession, setActiveSession] = useState<CinemaVideoSession | null>(null);
  const [activeSessionMeta, setActiveSessionMeta] = useState<{
    isCommunityPublished: boolean;
    communityCreatedByUid?: string;
    communityBaseChunks: Record<number, CinemaChunkData>;
  }>({ isCommunityPublished: false, communityBaseChunks: {} });
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Modals: 4-Way No-CC Recovery & Live Mic Caption
  const [noCcTarget, setNoCcTarget] = useState<CinemaResolveResponse | null>(null);
  const [showLiveMicModal, setShowLiveMicModal] = useState(false);

  // Local MP4 uploader refs
  const mp4FileInputRef = useRef<HTMLInputElement | null>(null);
  const mp4SrtInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingMp4SrtLines, setPendingMp4SrtLines] = useState<CinemaRawCaptionLine[] | null>(null);
  const [pendingMp4SrtName, setPendingMp4SrtName] = useState<string | null>(null);

  // BYOK quota & auth permissions for Community clip moderation (Owner / Admin / Uploader)
  const [cinemaByokQuota, setCinemaByokQuota] = useState(() => getByokQuotaStatus('cinema_translate'));
  const [mp4ByokQuota, setMp4ByokQuota] = useState(() => getByokQuotaStatus('video_subtitle'));
  const [isAdminUser, setIsAdminUser] = useState<boolean>(() => isAdminEmail(auth.currentUser?.email));
  const [currentUserUid, setCurrentUserUid] = useState<string>(() => auth.currentUser?.uid || '');
  const [pendingDeleteClip, setPendingDeleteClip] = useState<CinemaCacheManifestEntry | null>(null);
  const [isDeletingClip, setIsDeletingClip] = useState(false);
  const [deleteClipError, setDeleteClipError] = useState<string | null>(null);
  const [pendingDeleteHistoryItem, setPendingDeleteHistoryItem] = useState<CinemaHistoryItem | null>(null);
  const [isDeletingHistoryItem, setIsDeletingHistoryItem] = useState(false);

  useEffect(() => {
    const refreshQuotas = () => {
      setCinemaByokQuota(getByokQuotaStatus('cinema_translate'));
      setMp4ByokQuota(getByokQuotaStatus('video_subtitle'));
    };
    const syncAuthPerms = () => {
      setIsAdminUser(isAdminEmail(auth.currentUser?.email));
      setCurrentUserUid(auth.currentUser?.uid || '');
    };
    syncAuthPerms();
    const unsubAuth = auth.onAuthStateChanged(() => syncAuthPerms());

    syncByokDailyUsageWithFirestore().then(refreshQuotas);
    loadCinemaCacheManifest().then((m) => setCacheManifest((prev) => ({ ...prev, ...m })));
    loadCinemaCommunityClips().then((items) => {
      setCommunityClips(items);
      setCacheManifest((prev) => {
        const next = { ...prev };
        for (const item of items) {
          const existing = next[item.videoKey];
          if (!existing || (item.updatedAt || 0) >= (existing.updatedAt || 0)) {
            next[item.videoKey] = item;
          }
        }
        return next;
      });
    });
    loadCinemaFavorites().then(setFavorites);
    loadCinemaHistory().then(setHistory);

    window.addEventListener('byok_key_updated', refreshQuotas);
    window.addEventListener('byok_quota_updated', refreshQuotas);
    window.addEventListener('subscription_updated', syncAuthPerms);
    return () => {
      unsubAuth();
      window.removeEventListener('byok_key_updated', refreshQuotas);
      window.removeEventListener('byok_quota_updated', refreshQuotas);
      window.removeEventListener('subscription_updated', syncAuthPerms);
    };
  }, []);

  // Reset filters cleanly on language switch
  useEffect(() => {
    setActiveSession(null);
    setHubMode('main');
    setSelectedOtherLangTab('all');
    setCategoryFilter('all');
    setDifficultyFilter('all');
    setCacheFilter('all');
    setYtResults([]);
    setYtError(null);
    setLoadError(null);
    setLobbyTab(hasFullPageAccess ? 'curated' : 'community');
  }, [currentLang, hasFullPageAccess]);

  const toggleHubMode = (next: CinemaHubMode) => {
    setHubMode(next);
    setSearchInput('');
    setYtResults([]);
    setYtError(null);
    setLoadError(null);
    setSelectedOtherLangTab('all');
    setLobbyTab(next === 'other' || !hasFullPageAccess ? 'community' : 'curated');
  };

  const favoriteKeySet = useMemo(() => new Set(favorites.map((f) => f.videoKey)), [favorites]);

  const handleConfirmDeleteCommunityClip = async () => {
    if (!pendingDeleteClip || isDeletingClip) return;
    setIsDeletingClip(true);
    setDeleteClipError(null);
    const res = await deleteCinemaCommunityClip(pendingDeleteClip.videoKey);
    setIsDeletingClip(false);
    if (res.ok) {
      const removedKey = pendingDeleteClip.videoKey;
      setCommunityClips((prev) => prev.filter((c) => c.videoKey !== removedKey));
      setPendingDeleteClip(null);
    } else {
      setDeleteClipError(res.error || 'ไม่สามารถลบคลิปนี้ได้');
    }
  };

  const handleConfirmDeleteHistoryItem = async () => {
    if (!pendingDeleteHistoryItem || isDeletingHistoryItem) return;
    setIsDeletingHistoryItem(true);
    const removedKey = pendingDeleteHistoryItem.videoKey;
    const ok = await deleteCinemaHistoryItem(removedKey);
    setIsDeletingHistoryItem(false);
    if (ok) {
      setHistory((prev) => prev.filter((h) => h.videoKey !== removedKey));
      setPendingDeleteHistoryItem(null);
    }
  };

  const getClipCacheInfo = (
    videoId: string,
    durationSec: number
  ): {
    status: CinemaCacheStatus;
    cachedCount: number;
    totalChunks: number;
    translatedLineCount?: number;
    totalLineCount?: number;
  } => {
    const key = makeClientCinemaVideoKey(videoId);
    const entry = cacheManifest[key];
    const defaultTotal = Math.max(1, Math.ceil((durationSec || 300) / CINEMA_CHUNK_DURATION_SEC));
    if (!entry || entry.cachedChunkIndices.length === 0) {
      return { status: 'uncached', cachedCount: 0, totalChunks: defaultTotal };
    }
    const total = Math.max(1, entry.totalChunks || defaultTotal);
    const isComplete =
      entry.status === 'complete' ||
      entry.cachedChunkIndices.length >= total ||
      Boolean(entry.totalLineCount && entry.totalLineCount > 0 && (entry.translatedLineCount || 0) >= entry.totalLineCount);
    return {
      status: isComplete ? 'complete' : 'partial',
      cachedCount: entry.cachedChunkIndices.length,
      totalChunks: total,
      translatedLineCount: entry.translatedLineCount,
      totalLineCount: entry.totalLineCount,
    };
  };

  const filteredCuratedClips = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return CURATED_CINEMA_CLIPS.filter((clip) => {
      if (clip.language !== currentLang) return false;
      if (categoryFilter !== 'all' && clip.category !== categoryFilter) return false;
      if (difficultyFilter !== 'all' && clip.difficulty !== difficultyFilter) return false;
      if (cacheFilter !== 'all') {
        const info = getClipCacheInfo(clip.videoId, clip.durationSec);
        if (info.status !== cacheFilter) return false;
      }
      if (q) {
        const hay = `${clip.title} ${clip.channel} ${clip.descriptionTh} ${clip.levelBadge}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [currentLang, categoryFilter, difficultyFilter, cacheFilter, cacheManifest, searchInput]);

  // All community clips belonging to the Other Languages Hub (anything other than EN / ZH)
  const otherLangCommunityClips = useMemo(
    () => communityClips.filter((clip) => !isMainKaraokeLanguage(clip.language)),
    [communityClips]
  );

  // Dynamically auto-generated language category tabs from real community clips
  const otherLangDynamicTabs = useMemo(() => {
    const counts = new Map<string, { code: string; label: string; shortCode: string; count: number }>();
    for (const clip of otherLangCommunityClips) {
      const meta = getKaraokeLanguageMeta(clip.language, clip.languageLabel);
      const key = meta.code === 'other' && clip.languageLabel ? `other:${clip.languageLabel}` : meta.code;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, {
          code: key,
          label: meta.labelTh,
          shortCode: meta.shortCode,
          count: 1,
        });
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [otherLangCommunityClips]);

  const langCommunityClips = useMemo(() => {
    if (isOtherHub) {
      if (selectedOtherLangTab === 'all') return otherLangCommunityClips;
      return otherLangCommunityClips.filter((clip) => {
        const meta = getKaraokeLanguageMeta(clip.language, clip.languageLabel);
        const key = meta.code === 'other' && clip.languageLabel ? `other:${clip.languageLabel}` : meta.code;
        return key === selectedOtherLangTab;
      });
    }
    return communityClips.filter((clip) => clip.language === currentLang);
  }, [communityClips, currentLang, isOtherHub, otherLangCommunityClips, selectedOtherLangTab]);

  const filteredCommunityClips = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return langCommunityClips.filter((clip) => {
      if (cacheFilter !== 'all' && clip.status !== cacheFilter) return false;
      if (q && !`${clip.title || ''} ${clip.channel || ''} ${clip.languageLabel || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [langCommunityClips, cacheFilter, searchInput]);

  const filteredFavorites = useMemo(
    () =>
      favorites.filter((f) =>
        isOtherHub ? !isMainKaraokeLanguage(f.language) : f.language === currentLang
      ),
    [favorites, currentLang, isOtherHub]
  );

  const filteredHistory = useMemo(
    () =>
      history.filter((h) =>
        isOtherHub ? !isMainKaraokeLanguage(h.language) : h.language === currentLang
      ),
    [history, currentLang, isOtherHub]
  );

  const getImportLanguageParams = (forLocalMp4 = false): { language: string; languageLabel?: string } => {
    if (!isOtherHub) {
      return { language: currentLang, languageLabel: undefined };
    }
    if (selectedOtherImportLang === 'auto') {
      return forLocalMp4
        ? { language: 'ja', languageLabel: getKaraokeLanguageMeta('ja').labelTh }
        : { language: 'auto', languageLabel: undefined };
    }
    const meta = getKaraokeLanguageMeta(selectedOtherImportLang, customOtherLangLabel);
    return {
      language: meta.code,
      languageLabel: meta.labelTh,
    };
  };

  const buildSessionFromResolve = (
    res: CinemaResolveResponse,
    overrideRawCaptions?: CinemaRawCaptionLine[],
    resumeTimeSec?: number
  ): CinemaVideoSession => {
    const rawByChunk = overrideRawCaptions
      ? groupRawCaptionsByChunk(overrideRawCaptions, res.totalChunks)
      : res.rawCaptionsByChunk || {};
    return {
      videoKey: res.videoKey,
      sourceType: 'youtube',
      videoId: res.videoId,
      curatedId: res.curatedId,
      title: res.title,
      channel: res.channel,
      language: res.language,
      languageLabel: res.languageLabel,
      category: res.category,
      thumbnailUrl: res.thumbnailUrl,
      durationSec: res.durationSec,
      totalChunks: res.totalChunks,
      cachedChunkIndices: res.cachedChunkIndices,
      cacheStatus: res.cacheStatus,
      hasCaptions: Boolean(overrideRawCaptions?.length || res.hasCaptions),
      captionLangs: res.captionLangs,
      captionFetchStatus: res.captionFetchStatus,
      captionFetchMessage: res.captionFetchMessage,
      chunks: res.chunks || {},
      rawCaptionsByChunk: rawByChunk,
      clipSummary: res.clipSummary,
      resumeTimeSec,
      updatedAt: Date.now(),
    };
  };

  const openYouTubeClip = async (params: {
    videoId: string;
    curatedId?: string;
    title?: string;
    channel?: string;
    category?: CinemaCategory;
    language?: string;
    languageLabel?: string;
    resumeTimeSec?: number;
  }) => {
    setLoadError(null);
    setLoadingStage(`กำลังตรวจสอบแคชและซับไตเติลของ "${params.title || 'วิดีโอ'}"...`);
    try {
      const importLang = getImportLanguageParams(false);
      const resolved = await resolveCinemaVideo({
        videoId: params.videoId,
        curatedId: params.curatedId,
        language: params.language || importLang.language,
        languageLabel: params.languageLabel || importLang.languageLabel,
        category: params.category || 'shorts',
        title: params.title,
        channel: params.channel,
      });

      // Load authoritative Community chunks + user's cloud personal override + local cache
      const [personalOverride, localSyncedChunks] = await Promise.all([
        loadPersonalCinemaOverride(resolved.videoKey).catch(() => null),
        loadLocalMp4ChunksCache(resolved.videoKey).catch(() => ({})),
      ]);

      const authoritativeBaseChunks: Record<number, CinemaChunkData> = resolved.chunks || {};
      const isCommunityClip = Boolean(
        resolved.isCommunityPublished ||
          communityClips.some((c) => c.videoKey === resolved.videoKey)
      );
      const hasCloudOverride = Boolean(
        personalOverride && Object.keys(personalOverride.chunks || {}).length > 0
      );

      let mergedChunks: Record<number, CinemaChunkData> = {};
      if (isCommunityClip) {
        // Community clip: preserve authoritative Community baseChunks and layer user's cloud personal override cleanly
        mergedChunks = mergeCinemaChunksWithPersonalOverride(
          authoritativeBaseChunks,
          personalOverride
        );
      } else {
        // Non-community clip: smart-merge remote chunks, cloud personal override, and local cached chunks
        const remoteWithOverride = mergeCinemaChunksWithPersonalOverride(
          authoritativeBaseChunks,
          personalOverride
        );
        const allChunkKeys = new Set<number>([
          ...Object.keys(remoteWithOverride || {}).map(Number),
          ...Object.keys(localSyncedChunks || {}).map(Number),
        ]);
        const countTranslated = (lines?: import('../../types/cinema').CinemaLine[]) =>
          (lines || []).filter((l) => String(l?.thaiTranslation || '').trim().length > 0).length;

        for (const idx of allChunkKeys) {
          if (!Number.isInteger(idx) || idx < 0) continue;
          const remoteCh = remoteWithOverride?.[idx];
          const localCh = localSyncedChunks?.[idx];
          if (remoteCh && !localCh) {
            mergedChunks[idx] = remoteCh;
          } else if (!remoteCh && localCh) {
            mergedChunks[idx] = localCh;
          } else if (remoteCh && localCh) {
            const remoteTr = countTranslated(remoteCh.lines);
            const localTr = countTranslated(localCh.lines);
            const pickLocal =
              localTr > remoteTr ||
              (localTr === remoteTr && (localCh.updatedAt || 0) > (remoteCh.updatedAt || 0));
            const primary = pickLocal ? localCh : remoteCh;
            const secondary = pickLocal ? remoteCh : localCh;
            const secByText = new Map<string, import('../../types/cinema').CinemaLine>();
            for (const sl of secondary.lines || []) {
              const k = String(sl.text || '').trim().toLowerCase();
              if (k && String(sl.thaiTranslation || '').trim()) {
                if (!secByText.has(k)) secByText.set(k, sl);
              }
            }
            mergedChunks[idx] = {
              ...primary,
              lines: (primary.lines || []).map((pl) => {
                if (String(pl.thaiTranslation || '').trim()) return pl;
                const match = secByText.get(String(pl.text || '').trim().toLowerCase());
                if (!match) return pl;
                return {
                  ...pl,
                  thaiTranslation: match.thaiTranslation || pl.thaiTranslation,
                  reading: pl.reading || match.reading,
                  pinyin: pl.pinyin || match.pinyin,
                };
              }),
            };
          }
        }
      }

      const mergedIndices = Object.keys(mergedChunks)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => a - b);

      const mergedAllLines = mergedIndices.flatMap((idx) => mergedChunks[idx]?.lines || []);
      const nonEmptyMerged = mergedAllLines.filter((l) => String(l.text || '').trim().length > 0);
      const translatedMerged = nonEmptyMerged.filter(
        (l) => String(l.thaiTranslation || '').trim().length > 0
      );
      const hasUntranslatedRaw = Object.keys(resolved.rawCaptionsByChunk || {}).some(
        (k) => !mergedChunks[Number(k)] && (resolved.rawCaptionsByChunk?.[Number(k)]?.length || 0) > 0
      );
      const isMergedComplete =
        nonEmptyMerged.length > 0 &&
        translatedMerged.length >= nonEmptyMerged.length &&
        !hasUntranslatedRaw;

      const session = buildSessionFromResolve(
        {
          ...resolved,
          chunks: mergedChunks,
          cachedChunkIndices: mergedIndices,
          cacheStatus:
            translatedMerged.length === 0
              ? 'uncached'
              : isMergedComplete
              ? 'complete'
              : 'partial',
        },
        undefined,
        params.resumeTimeSec
      );
      session.hasPersonalOverride = hasCloudOverride;
      setActiveSessionMeta({
        isCommunityPublished: isCommunityClip,
        communityCreatedByUid: resolved.createdByUid,
        communityBaseChunks: authoritativeBaseChunks,
      });
      setActiveSession(session);
    } catch (err: any) {
      setLoadError(err?.message || 'ไม่สามารถโหลดวิดีโอนี้ได้ กรุณาลองใหม่อีกครั้งครับ');
    } finally {
      setLoadingStage(null);
    }
  };

  const handleYouTubeSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!hasFullPageAccess) {
      setLobbyTab('youtube');
      return;
    }
    const q = searchInput.trim();
    if (!q) return;

    setLobbyTab('youtube');
    setIsSearchingYt(true);
    setYtError(null);
    try {
      const importLang = getImportLanguageParams(false);
      const data = await searchCinemaYouTube({
        queryText: q,
        ccOnly: ccOnlySearch,
        lang: importLang.language === 'auto' ? '' : importLang.language,
      });
      setYtResults(data.results);
      setYtFilteredOut(data.filteredOutCount || 0);
      if (data.isDirectUrl && data.results.length === 1) {
        const item = data.results[0];
        await openYouTubeClip({
          videoId: item.videoId,
          title: item.title,
          channel: item.channel,
          language: importLang.language,
          languageLabel: importLang.languageLabel,
        });
      }
    } catch (err: any) {
      setYtError(err?.message || 'ค้นหาคลิปจาก YouTube ไม่สำเร็จ');
    } finally {
      setIsSearchingYt(false);
    }
  };

  const handleSelectLocalMp4 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadError(null);
    setLoadingStage(`กำลังเตรียมไฟล์ "${file.name}" บนเครื่องของคุณ (ไม่อัปโหลดไฟล์เต็ม)...`);
    try {
      const durationSec = await probeLocalVideoDuration(file);
      const totalChunks = Math.max(1, Math.ceil(durationSec / CINEMA_CHUNK_DURATION_SEC));
      const videoKey = makeLocalMp4VideoKey(file);
      const cachedChunks = await loadLocalMp4ChunksCache(videoKey);
      const cachedIndices = Object.keys(cachedChunks)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => a - b);

      const rawByChunk = pendingMp4SrtLines
        ? groupRawCaptionsByChunk(pendingMp4SrtLines, totalChunks)
        : {};

      const mp4Lang = getImportLanguageParams(true);
      const objectUrl = URL.createObjectURL(file);
      const session: CinemaVideoSession = {
        videoKey,
        sourceType: 'local_mp4',
        localObjectUrl: objectUrl,
        localFileName: file.name,
        localFile: file,
        title: file.name.replace(/\.[^.]+$/, ''),
        channel: 'ไฟล์ในเครื่องของคุณ (Local MP4)',
        language: mp4Lang.language,
        languageLabel: mp4Lang.languageLabel,
        category: 'movies',
        thumbnailUrl: '',
        durationSec,
        totalChunks,
        cachedChunkIndices: cachedIndices,
        cacheStatus:
          cachedIndices.length === 0
            ? 'uncached'
            : cachedIndices.length >= totalChunks
            ? 'complete'
            : 'partial',
        hasCaptions: Boolean(pendingMp4SrtLines?.length),
        chunks: cachedChunks,
        rawCaptionsByChunk: rawByChunk,
        clipSummary: loadLocalMp4ClipSummary(videoKey) || undefined,
        updatedAt: Date.now(),
      };
      setPendingMp4SrtLines(null);
      setPendingMp4SrtName(null);
      setActiveSession(session);
    } catch (err: any) {
      setLoadError(err?.message || 'ไม่สามารถเปิดไฟล์วิดีโอนี้ได้ครับ');
    } finally {
      setLoadingStage(null);
      if (mp4FileInputRef.current) mp4FileInputRef.current.value = '';
    }
  };

  const handleSelectOptionalMp4Srt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSrtOrVtt(text);
      if (parsed.length > 0) {
        setPendingMp4SrtLines(parsed);
        setPendingMp4SrtName(`${file.name} (${parsed.length} บรรทัด)`);
      } else {
        setLoadError('ไม่พบบรรทัดซับไตเติลในไฟล์ .srt/.vtt ที่เลือกครับ');
      }
    } catch {
      setLoadError('ไม่สามารถอ่านไฟล์ซับนี้ได้ครับ');
    }
  };

  const handleToggleFav = async (fav: CinemaFavorite) => {
    const cur = favoriteKeySet.has(fav.videoKey);
    const next = await toggleCinemaFavorite(fav, cur);
    setFavorites((prev) =>
      next ? [fav, ...prev.filter((x) => x.videoKey !== fav.videoKey)] : prev.filter((x) => x.videoKey !== fav.videoKey)
    );
  };

  // Render Cinema Theater Studio when a clip is active
  if (activeSession) {
    return (
      <>
        <CinemaStudio
          session={activeSession}
          isCommunityPublished={activeSessionMeta.isCommunityPublished}
          communityCreatedByUid={activeSessionMeta.communityCreatedByUid}
          communityBaseChunks={activeSessionMeta.communityBaseChunks}
          onCommunityUpdated={(entry) => {
            if (!entry) return;
            setActiveSessionMeta((prev) => ({
              ...prev,
              isCommunityPublished: true,
              communityCreatedByUid: prev.communityCreatedByUid || entry.createdByUid,
            }));
            setCacheManifest((prev) => ({ ...prev, [entry.videoKey]: entry }));
            if (!entry.curatedId && entry.videoId) {
              setCommunityClips((prev) => {
                const idx = prev.findIndex((c) => c.videoKey === entry.videoKey);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = {
                    ...prev[idx],
                    ...entry,
                    createdByUid: prev[idx].createdByUid || entry.createdByUid,
                  };
                  return next;
                }
                return [entry, ...prev];
              });
            }
          }}
          onBack={() => {
            if (activeSession.localObjectUrl) {
              try {
                URL.revokeObjectURL(activeSession.localObjectUrl);
              } catch {}
            }
            setActiveSession(null);
            loadCinemaHistory().then(setHistory);
            loadCinemaCacheManifest().then((m) => setCacheManifest((prev) => ({ ...prev, ...m })));
            loadCinemaCommunityClips().then((items) => {
              setCommunityClips(items);
              setCacheManifest((prev) => {
                const next = { ...prev };
                for (const item of items) {
                  const cur = next[item.videoKey];
                  if (!cur || (item.updatedAt || 0) >= (cur.updatedAt || 0)) {
                    next[item.videoKey] = item;
                  }
                }
                return next;
              });
            });
          }}
          onSessionUpdated={(nextSession, manifestEntry) => {
            setActiveSession(nextSession);
            if (manifestEntry) {
              setCacheManifest((prev) => ({ ...prev, [manifestEntry.videoKey]: manifestEntry }));
              if (activeSessionMeta.isCommunityPublished && !manifestEntry.curatedId && manifestEntry.videoId) {
                setCommunityClips((prev) => {
                  const idx = prev.findIndex((c) => c.videoKey === manifestEntry.videoKey);
                  if (idx >= 0) {
                    const next = [...prev];
                    next[idx] = {
                      ...prev[idx],
                      ...manifestEntry,
                      createdByUid: prev[idx].createdByUid || manifestEntry.createdByUid,
                    };
                    return next;
                  }
                  return prev;
                });
              }
            }
          }}
          onOpenLiveMic={() => setShowLiveMicModal(true)}
          onAskAI={onAskAI}
          onNavigateTab={onNavigateTab}
        />
        <CinemaLiveMicModal
          isOpen={showLiveMicModal}
          language={activeSession.language}
          onClose={() => setShowLiveMicModal(false)}
        />
      </>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-5 py-5 space-y-5">
      {/* Hidden local MP4 picker usable from anywhere (including 4-Way No-CC modal) */}
      <input
        ref={mp4FileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/*,audio/*"
        onChange={handleSelectLocalMp4}
        className="hidden"
      />

      {/* Hero / Search Header Card */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-12 h-12 rounded-2xl text-white flex items-center justify-center shrink-0 shadow-xs ${
                isOtherHub ? 'bg-teal-600' : 'bg-sky-600'
              }`}
            >
              {isOtherHub ? <Globe size={24} /> : <Film size={24} />}
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                {isOtherHub
                  ? 'โรงหนังภาษาอื่นๆ'
                  : `โรงหนังภาษา ${isChineseMode ? '(ภาษาจีน)' : '(ภาษาอังกฤษ)'}`}
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5 leading-relaxed">
                {isOtherHub
                  ? 'รวมภาพยนตร์ อนิเมะ ซีรีส์ และคลิปภาษาอื่นๆ (ญี่ปุ่น เกาหลี ฝรั่งเศส สเปน เยอรมัน ฯลฯ) พร้อมบทพูดวิ่งตามเสียง คำอ่าน และคำแปลไทย'
                  : 'ฝึกภาษาจากภาพยนตร์ การ์ตูน และคลิปสั้น พร้อมบทพูดวิ่งตามเสียงแบบคาราโอเกะ คำอ่าน และคำแปลไทยต่อเนื่องทั้งคลิป'}
              </p>
            </div>
          </div>

          <div className="flex flex-col items-stretch lg:items-end gap-2.5 shrink-0">
            {isOtherHub ? (
              <button
                type="button"
                onClick={() => toggleHubMode('main')}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-xs transition-all cursor-pointer"
              >
                <ArrowLeft size={14} />
                <span>กลับหน้าโรงหนังภาษา {isChineseMode ? 'จีน (CN)' : 'อังกฤษ (EN)'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => toggleHubMode('other')}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs transition-all cursor-pointer"
              >
                <Globe size={14} />
                <span>เข้าสู่หน้าโรงหนังภาษาอื่นๆ</span>
                {otherLangCommunityClips.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-white/20 text-[10px] font-extrabold tabular-nums">
                    {otherLangCommunityClips.length}
                  </span>
                )}
                <ArrowRight size={14} />
              </button>
            )}

            {/* Cache-Only Free & BYOK Policy Strip */}
            <div
              className={`rounded-2xl border px-3.5 py-2 flex items-center gap-2.5 text-xs ${
                cinemaByokQuota.hasKey
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <div
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                  cinemaByokQuota.hasKey ? 'bg-emerald-600 text-white' : 'bg-sky-100 text-sky-700'
                }`}
              >
                {cinemaByokQuota.hasKey ? <Key size={15} /> : <Sparkles size={15} />}
              </div>
              <div className="leading-snug">
                <div className="font-bold">
                  ซับที่แปลแล้วในแคช: <span className="text-emerald-700">ดูฟรี 0 เครดิต</span>
                </div>
                {cinemaByokQuota.hasKey ? (
                  <div className="text-[11px] text-emerald-800 tabular-nums">
                    BYOK แปลซับเหลือ <strong>{cinemaByokQuota.remaining}/{cinemaByokQuota.limit} ชุด</strong> (≤60 บรรทัด/ชุด) · ถอดเสียง MP4 เหลือ <strong>{mp4ByokQuota.remaining}/{mp4ByokQuota.limit}</strong> (รีเซ็ต {getResetTimeLabelThai()})
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                    <span>แปลซับ 1 เครดิต/ชุด (≤60 บรรทัด) · ถอดเสียง MP4 5 เครดิต/5 นาที</span>
                    <button
                      type="button"
                      onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                      className="text-sky-600 font-bold hover:underline"
                    >
                      เชื่อม BYOK ฟรี
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* YouTube Search / Direct URL Bar with CC-Only Filter */}
        <form onSubmit={handleYouTubeSearch} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={
                  isOtherHub
                    ? 'ค้นหาอนิเมะ ซีรีส์ญี่ปุ่น เกาหลี ฝรั่งเศส สเปน หรือวางลิงก์ YouTube (เช่น Japanese vlog, K-Drama scene, https://youtu.be/...)'
                    : isChineseMode
                    ? 'ค้นหาคลิปหนัง การ์ตูน ซีรีส์จีน หรือวางลิงก์ YouTube (เช่น Peppa Pig Mandarin, TEDxTaipei...)'
                    : 'ค้นหาฉากหนัง การ์ตูน TED-Ed Vlog หรือวางลิงก์ YouTube (เช่น Pixar short, Friends scene, https://youtu.be/...)'
                }
                className="w-full min-h-[46px] pl-10 pr-10 py-2.5 rounded-2xl bg-slate-50 border border-slate-200 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:bg-white transition-all"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                >
                  <X size={16} />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!searchInput.trim() || isSearchingYt}
              className={`min-h-[46px] px-5 py-2.5 rounded-2xl disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shrink-0 transition-colors ${
                isOtherHub ? 'bg-teal-600 hover:bg-teal-700' : 'bg-sky-600 hover:bg-sky-700'
              }`}
            >
              {isSearchingYt ? <Loader2 size={17} className="animate-spin" /> : <Youtube size={17} />}
              <span>ค้นหาบน YouTube</span>
            </button>
          </div>

          {isOtherHub && (
            <div className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-teal-50/70 border border-teal-200/80 px-3.5 py-2 text-xs">
              <div className="inline-flex items-center gap-1.5 font-bold text-teal-900 shrink-0">
                <Globe size={14} className="text-teal-700" />
                <span>ภาษาของคลิปที่นำเข้า:</span>
              </div>
              <select
                value={selectedOtherImportLang}
                onChange={(e) => setSelectedOtherImportLang(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-white border border-teal-200 font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value="auto">ตรวจจับภาษาอัตโนมัติ (แนะนำสำหรับ YouTube)</option>
                {OTHER_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.labelTh} ({opt.shortCode})
                  </option>
                ))}
              </select>
              {selectedOtherImportLang === 'other' && (
                <input
                  type="text"
                  value={customOtherLangLabel}
                  onChange={(e) => setCustomOtherLangLabel(e.target.value)}
                  placeholder="ระบุชื่อภาษา (เช่น อาหรับ, ดัตช์...)"
                  maxLength={36}
                  className="px-3 py-1.5 rounded-xl bg-white border border-teal-200 text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              )}
              <span className="text-[11px] text-teal-800">
                สามารถเปลี่ยนภาษาได้ภายหลังในหน้าเล่นคลิปเช่นกันครับ
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none font-semibold">
              <input
                type="checkbox"
                checked={ccOnlySearch}
                onChange={(e) => setCcOnlySearch(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
              />
              <Subtitles size={14} className={isOtherHub ? 'text-teal-600' : 'text-sky-600'} />
              <span>แสดงเฉพาะคลิปที่มีซับในคลังแคชพร้อมเรียนฟรีแล้ว</span>
            </label>

            <button
              type="button"
              onClick={() => setLobbyTab('local_mp4')}
              className={`font-bold hover:underline inline-flex items-center gap-1 ${
                isOtherHub ? 'text-teal-700' : 'text-sky-700'
              }`}
            >
              <Upload size={13} />
              <span>มีไฟล์หนัง/คลิป MP4 ในเครื่อง? เปิดเรียนตรงนี้</span>
            </button>
          </div>
        </form>

        {loadError && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between gap-2">
            <span>{loadError}</span>
            <button type="button" onClick={() => setLoadError(null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </div>

      {/* Lobby Navigation Tabs */}
      <div className="inline-flex bg-white p-1 rounded-2xl border border-slate-200 shadow-2xs overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setLobbyTab('community')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'community'
              ? isOtherHub
                ? 'bg-teal-600 text-white'
                : 'bg-emerald-600 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users size={14} />
          <span>
            คลังชุมชน (ฟรี · {isOtherHub ? otherLangCommunityClips.length : filteredCommunityClips.length})
          </span>
        </button>
        {!isOtherHub && (
          <button
            type="button"
            onClick={() => setLobbyTab('curated')}
            className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
              lobbyTab === 'curated' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Film size={14} />}
            <span>คลังคลิปแนะนำ ({CURATED_CINEMA_CLIPS.filter((c) => c.language === currentLang).length})</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setLobbyTab('youtube')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'youtube' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Youtube size={14} />}
          <span>ค้นหา YouTube {ytResults.length > 0 ? `(${ytResults.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('local_mp4')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'local_mp4' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Upload size={14} />}
          <span>เปิดไฟล์ MP4 ในเครื่อง</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('favorites')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'favorites'
              ? isOtherHub
                ? 'bg-teal-600 text-white'
                : 'bg-sky-600 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Heart size={14} />
          <span>คลิปโปรด ({filteredFavorites.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('history')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'history'
              ? isOtherHub
                ? 'bg-teal-600 text-white'
                : 'bg-sky-600 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <History size={14} />
          <span>ดูต่อ / ประวัติ ({filteredHistory.length})</span>
        </button>
      </div>

      {/* Member-Only Upgrade Gate for Free Tier on Curated / YouTube Search / Local MP4 */}
      {!hasFullPageAccess && (lobbyTab === 'curated' || lobbyTab === 'youtube' || lobbyTab === 'local_mp4') && (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 sm:p-10 text-center max-w-2xl mx-auto space-y-4 shadow-2xs">
          <div className="w-14 h-14 rounded-2xl bg-sky-50 border border-sky-200 text-sky-600 flex items-center justify-center mx-auto">
            <Lock size={26} />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-extrabold text-slate-900">
              ฟีเจอร์นี้สำหรับสมาชิกแพ็กเกจ — คลังชุมชนเปิดให้ดูฟรีทุกคน!
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
              ผู้ใช้แพ็กเกจฟรีสามารถเข้าดูและฝึกภาษาจาก <strong className="text-emerald-700">คลังชุมชน</strong> ได้ฟรี 0 เครดิต (และใช้เครดิต/BYOK แปลเพิ่มเติมได้) หากต้องการนำเข้าคลิป YouTube ใหม่ คลังคลิปแนะนำ หรือถอดเสียงไฟล์ MP4 ในเครื่อง กรุณาอัปเกรดสมาชิกครับ
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setLobbyTab('community')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Users size={15} />
              <span>ไปที่คลังชุมชน (ดูฟรี)</span>
            </button>
            {onOpenSubscription && (
              <button
                type="button"
                onClick={() => onOpenSubscription('tiers')}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles size={15} />
                <span>ดูแพ็กเกจสมาชิก</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* TAB 1: CURATED CLIPS (Main Hub Only — never shown in Other Languages Hub) */}
      {hasFullPageAccess && !isOtherHub && lobbyTab === 'curated' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5 text-slate-500 font-bold">
              <SlidersHorizontal size={14} />
              <span>ตัวกรอง:</span>
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as any)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700"
            >
              <option value="all">ทุกหมวดหมู่</option>
              {(Object.keys(CINEMA_CATEGORY_META) as CinemaCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CINEMA_CATEGORY_META[cat].labelTh}
                </option>
              ))}
            </select>

            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value as any)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700"
            >
              <option value="all">ทุกระดับความยาก</option>
              <option value="beginner">ระดับเริ่มต้น</option>
              <option value="intermediate">ระดับปานกลาง</option>
              <option value="advanced">ระดับท้าทาย</option>
            </select>

            <select
              value={cacheFilter}
              onChange={(e) => setCacheFilter(e.target.value as any)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700"
            >
              <option value="all">สถานะการแปลทั้งหมด</option>
              <option value="complete">แปลครบแล้ว · ดูฟรี</option>
              <option value="partial">แปลแล้วบางส่วน · ใช้ส่วนที่มีฟรี</option>
              <option value="uncached">ยังไม่เคยแปล · 1 เครดิต/ชุดซับ</option>
            </select>

            <span className="ml-auto text-slate-400 font-medium tabular-nums">
              แสดง {filteredCuratedClips.length} คลิป
            </span>
          </div>

          {filteredCuratedClips.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center space-y-2">
              <p className="text-sm font-bold text-slate-700">ไม่พบคลิปที่ตรงกับตัวกรองในขณะนี้</p>
              <button
                type="button"
                onClick={() => {
                  setCategoryFilter('all');
                  setDifficultyFilter('all');
                  setCacheFilter('all');
                  setSearchInput('');
                }}
                className="text-xs font-bold text-sky-600 hover:underline"
              >
                ล้างตัวกรองทั้งหมด
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredCuratedClips.map((clip) => {
                const videoKey = makeClientCinemaVideoKey(clip.videoId);
                const info = getClipCacheInfo(clip.videoId, clip.durationSec);
                const isFav = favoriteKeySet.has(videoKey);

                return (
                  <div
                    key={clip.id}
                    onClick={() =>
                      void openYouTubeClip({
                        videoId: clip.videoId,
                        curatedId: clip.id,
                        title: clip.title,
                        channel: clip.channel,
                        category: clip.category,
                        language: clip.language,
                      })
                    }
                    className="group bg-white rounded-2xl border border-slate-200 hover:border-sky-300 hover:shadow-md overflow-hidden cursor-pointer transition-all flex flex-col"
                  >
                    <div className="relative aspect-video bg-slate-100 overflow-hidden">
                      <img
                        src={clip.thumbnailUrl}
                        alt={clip.title}
                        className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-300"
                        loading="lazy"
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[11px] font-mono font-bold tabular-nums">
                        {clip.durationLabel}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleFav({
                            videoKey,
                            videoId: clip.videoId,
                            curatedId: clip.id,
                            title: clip.title,
                            channel: clip.channel,
                            language: clip.language,
                            category: clip.category,
                            thumbnailUrl: clip.thumbnailUrl,
                            durationSec: clip.durationSec,
                            addedAt: Date.now(),
                          });
                        }}
                        className={`absolute top-2 right-2 w-8 h-8 rounded-lg flex items-center justify-center backdrop-blur-xs transition-colors ${
                          isFav
                            ? 'bg-rose-500 text-white'
                            : 'bg-slate-900/50 text-white/85 hover:bg-rose-500'
                        }`}
                        title={isFav ? 'นำออกจากคลิปโปรด' : 'เก็บเป็นคลิปโปรด'}
                      >
                        <Heart size={14} fill={isFav ? 'currentColor' : 'none'} />
                      </button>
                    </div>

                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-500 flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-700">{clip.levelBadge}</span>
                          <span>·</span>
                          <span>{CINEMA_CATEGORY_META[clip.category].shortTh}</span>
                          <span>·</span>
                          <span>{clip.durationLabel}</span>
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 group-hover:text-sky-700 line-clamp-2 leading-snug">
                          {clip.title}
                        </h3>
                        <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                          {clip.descriptionTh}
                        </p>
                      </div>

                      <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                        <div className="text-[11px] font-bold tabular-nums min-w-0">
                          {info.status === 'complete' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <CheckCircle2 size={13} className="shrink-0" />
                              <span>แปลครบแล้ว · ดูฟรี</span>
                            </span>
                          ) : info.status === 'partial' ? (
                            <span className="inline-flex items-center gap-1 text-amber-700">
                              <Clock size={13} className="shrink-0" />
                              <span>แปลแล้วบางส่วน · ใช้ส่วนที่มีฟรี</span>
                            </span>
                          ) : (
                            <span className="text-slate-500 font-semibold">
                              ยังไม่เคยแปล · 1 เครดิต/ชุดซับ
                            </span>
                          )}
                        </div>
                        <span className="font-extrabold text-sky-600 inline-flex items-center gap-1 shrink-0">
                          <Play size={12} fill="currentColor" />
                          <span>{info.status === 'uncached' ? 'เปิดเรียน' : 'ดูฟรี'}</span>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: COMMUNITY CACHED CLIPS */}
      {lobbyTab === 'community' && (
        <div className="space-y-4">
          {/* Dynamic Language Category Tabs inside Other Languages Hub */}
          {isOtherHub && otherLangDynamicTabs.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-2 flex items-center gap-1.5 overflow-x-auto">
              <button
                type="button"
                onClick={() => setSelectedOtherLangTab('all')}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all tabular-nums ${
                  selectedOtherLangTab === 'all'
                    ? 'bg-teal-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                ทั้งหมด ({otherLangCommunityClips.length})
              </button>
              {otherLangDynamicTabs.map((tab) => (
                <button
                  key={tab.code}
                  type="button"
                  onClick={() => setSelectedOtherLangTab(tab.code)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all tabular-nums ${
                    selectedOtherLangTab === tab.code
                      ? 'bg-teal-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              ))}
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-xs text-slate-600 flex items-center justify-between gap-3 flex-wrap">
            <span>
              {isOtherHub ? (
                <>
                  รวมคลิปภาษาอื่นๆ ที่สมาชิกแชร์ไว้ในคลังชุมชน —{' '}
                  <strong className="text-teal-700">ดูและฝึกได้ฟรี 0 เครดิตทุกคน</strong> (ระบบสร้างหมวดหมู่ภาษาให้อัตโนมัติเมื่อมีคลิปใหม่)
                </>
              ) : (
                <>
                  รวมคลิป YouTube ที่สมาชิกเคยแชร์ไว้ในระบบแล้ว —{' '}
                  <strong className="text-emerald-700">ช่วงที่มีแคชดูฟรี 0 เครดิตทุกคน</strong> (คลิปที่แปลยังไม่ครบ สามารถใช้ช่วงที่มีฟรีและแปลช่วงที่เหลือต่อได้)
                </>
              )}
            </span>
          </div>

          {filteredCommunityClips.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2.5">
              {isOtherHub ? (
                <Globe size={34} className="mx-auto text-teal-300" />
              ) : (
                <Users size={34} className="mx-auto text-slate-300" />
              )}
              <p className="text-sm font-bold text-slate-700">
                {isOtherHub
                  ? 'ยังไม่มีคลิปภาษาอื่นๆ ในคลังชุมชน — มาเป็นคนแรกที่นำเข้าคลิปญี่ปุ่น เกาหลี ฝรั่งเศส ฯลฯ จาก YouTube ได้เลย!'
                  : `ยังไม่มีคลิป${isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}ในคลังชุมชน`}
              </p>
              <p className="text-xs text-slate-500">
                ค้นหาคลิป YouTube ด้านบนแล้วกดแชร์ลงชุมชน เพื่อแบ่งปันให้ทุกคนเรียนฟรีได้เลยครับ
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredCommunityClips.map((item) => {
                const canDeleteItem = Boolean(
                  isAdminUser || (currentUserUid && item.createdByUid && item.createdByUid === currentUserUid)
                );
                const langMeta = getKaraokeLanguageMeta(item.language, item.languageLabel);
                const liveInfo = item.videoId
                  ? getClipCacheInfo(item.videoId, item.durationSec)
                  : {
                      status: item.status,
                      cachedCount: item.cachedChunkIndices.length,
                      totalChunks: item.totalChunks,
                      translatedLineCount: item.translatedLineCount,
                      totalLineCount: item.totalLineCount,
                    };
                const trLines = liveInfo.translatedLineCount ?? item.translatedLineCount ?? 0;
                const totLines = liveInfo.totalLineCount ?? item.totalLineCount ?? 0;
                const effectiveStatus: CinemaCacheStatus =
                  liveInfo.status === 'complete' ||
                  item.status === 'complete' ||
                  (totLines > 0 && trLines >= totLines)
                    ? 'complete'
                    : trLines > 0
                    ? 'partial'
                    : 'uncached';

                return (
                  <div
                    key={item.videoKey}
                    onClick={() =>
                      item.videoId &&
                      void openYouTubeClip({
                        videoId: item.videoId,
                        title: item.title,
                        channel: item.channel,
                        category: item.category,
                        language: item.language,
                        languageLabel: item.languageLabel,
                      })
                    }
                    className={`group bg-white rounded-2xl border border-slate-200 hover:shadow-md overflow-hidden cursor-pointer transition-all flex flex-col ${
                      isOtherHub ? 'hover:border-teal-400' : 'hover:border-emerald-400'
                    }`}
                  >
                    <div className="relative aspect-video bg-slate-100">
                      {item.thumbnailUrl && (
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title || 'Video'}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      )}
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[11px] font-mono font-bold tabular-nums">
                        {formatTimeMMSS(item.durationSec)}
                      </span>
                    </div>
                    <div className="p-4 flex-1 flex flex-col justify-between gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3
                            className={`text-sm font-extrabold text-slate-900 line-clamp-2 ${
                              isOtherHub ? 'group-hover:text-teal-700' : 'group-hover:text-emerald-700'
                            }`}
                          >
                            {item.title || item.videoId}
                          </h3>
                          <p className="text-xs text-slate-500 truncate mt-0.5">
                            {item.channel}
                            {isOtherHub ? ` · ${langMeta.labelTh}` : ''}
                          </p>
                        </div>
                        {canDeleteItem && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteClipError(null);
                              setPendingDeleteClip(item);
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0 cursor-pointer"
                            title="ลบคลิปนี้ออกจากหน้าชุมชน"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] font-bold tabular-nums gap-2">
                        {effectiveStatus === 'complete' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <CheckCircle2 size={13} /> แปลครบแล้ว · ดูฟรี
                          </span>
                        ) : effectiveStatus === 'partial' && totLines > 0 ? (
                          <span className="inline-flex items-center gap-1 text-amber-700">
                            <Clock size={13} /> แปลบางส่วน {Math.min(trLines, totLines)}/{totLines} ท่อน · ดูฟรี
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-600">
                            <Subtitles size={13} /> ยังไม่มีคำแปล{totLines > 0 ? ` (${totLines} ท่อน)` : ''} · กดแปล AI เพิ่มได้
                          </span>
                        )}
                        <span className="text-sky-600 shrink-0">เปิดเลย</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: YOUTUBE SEARCH RESULTS */}
      {hasFullPageAccess && lobbyTab === 'youtube' && (
        <div className="space-y-4">
          {ytError && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {ytError}
            </div>
          )}

          {ytFilteredOut > 0 && ccOnlySearch && (
            <div className="rounded-2xl bg-sky-50 border border-sky-200 px-4 py-2.5 text-xs text-sky-900 flex items-center justify-between gap-2">
              <span>ซ่อนคลิปที่ยังไม่เคยแคชออกไป {ytFilteredOut} คลิป (แสดงเฉพาะคลิปที่มีซับพร้อมใช้ฟรี)</span>
              <button
                type="button"
                onClick={() => {
                  setCcOnlySearch(false);
                  setTimeout(() => void handleYouTubeSearch(), 50);
                }}
                className="font-bold text-sky-700 hover:underline shrink-0"
              >
                แสดงทั้งหมด
              </button>
            </div>
          )}

          {isSearchingYt ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 flex flex-col items-center gap-3 text-center">
              <Loader2 size={28} className="animate-spin text-sky-600" />
              <p className="text-sm font-bold text-slate-700">กำลังค้นหาคลิปบน YouTube...</p>
            </div>
          ) : ytResults.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
              <Youtube size={36} className="mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-700">
                พิมพ์ชื่อหนัง การ์ตูน ซีรีส์ หรือวางลิงก์ YouTube ด้านบนแล้วกดค้นหา
              </p>
              <p className="text-xs text-slate-500">
                กดเปิดคลิปที่ต้องการ ระบบจะดึงซับไตเติลจาก YouTube อัตโนมัติและแคชไว้ให้เรียนฟรีตลอดไป
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {ytResults.map((item) => (
                <div
                  key={item.videoId}
                  onClick={() => {
                    const importLang = getImportLanguageParams(false);
                    void openYouTubeClip({
                      videoId: item.videoId,
                      title: item.title,
                      channel: item.channel,
                      language: importLang.language,
                      languageLabel: importLang.languageLabel,
                    });
                  }}
                  className="group bg-white rounded-2xl border border-slate-200 hover:border-sky-300 hover:shadow-md overflow-hidden cursor-pointer transition-all flex flex-col"
                >
                  <div className="relative aspect-video bg-slate-100">
                    <img
                      src={item.thumbnailUrl}
                      alt={item.title}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                    {item.durationLabel && (
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[11px] font-mono font-bold tabular-nums">
                        {item.durationLabel}
                      </span>
                    )}
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between gap-2.5">
                    <div className="space-y-1">
                      <div className="text-[11px] font-bold flex items-center gap-1.5 flex-wrap">
                        {item.hasCaptions === true ? (
                          <span className="text-emerald-700 inline-flex items-center gap-1">
                            <Subtitles size={12} /> มีซับในคลังแล้ว · โหลดฟรี
                          </span>
                        ) : item.hasCaptions === false ? (
                          <span className="text-amber-700">ไม่มีซับ CC (รองรับ AI ถอดเสียง / SRT)</span>
                        ) : (
                          <span className="text-sky-700 inline-flex items-center gap-1">
                            <Subtitles size={12} /> ดึงซับอัตโนมัติเมื่อกดเปิด
                          </span>
                        )}
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-500 tabular-nums">{item.durationLabel}</span>
                      </div>
                      <h3 className="text-sm font-bold text-slate-900 line-clamp-2 group-hover:text-sky-700">
                        {item.title}
                      </h3>
                      <p className="text-xs text-slate-500 truncate">{item.channel}</p>
                    </div>
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] font-bold tabular-nums">
                      {item.cacheStatus === 'complete' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 size={12} /> แปลครบแล้ว · ดูฟรี
                        </span>
                      ) : item.cacheStatus === 'partial' ? (
                        <span className="inline-flex items-center gap-1 text-amber-700">
                          <Clock size={12} /> แปลบางส่วน · ใช้ส่วนที่มีฟรี
                        </span>
                      ) : (
                        <span className="text-slate-500 font-semibold">
                          ยังไม่เคยแปล · 1 เครดิต/ชุดซับ
                        </span>
                      )}
                      <span className="text-sky-600">เปิดเลย</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: LOCAL MP4 STUDIO LAUNCHER */}
      {hasFullPageAccess && lobbyTab === 'local_mp4' && (
        <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 max-w-2xl mx-auto text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-sky-50 border border-sky-100 text-sky-600 flex items-center justify-center mx-auto">
            <Upload size={28} />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-extrabold text-slate-900">
              เปิดไฟล์วิดีโอ MP4 / MOV ในเครื่องของคุณ
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
              วิดีโอเล่นตรงจากเครื่องคุณทันที (ไม่อัปโหลดไฟล์เต็ม ไม่เปลืองเน็ต):
              หากแนบไฟล์ซับ <strong>.srt/.vtt</strong> แปลต่อเนื่องทั้งเรื่องเพียง <strong>1 เครดิต/ชุดซับ (≤60 บรรทัด)</strong> —
              หากไม่มีซับ ระบบแบ่งช่วงละ 5 นาทีเพื่อตัดเฉพาะเสียงส่งให้ AI ถอดเสียง+แปลไทย <strong>5 เครดิต/ช่วง</strong> (หรือ BYOK 1 ช่วง/รอบ) และแคชไว้ในเครื่องเพื่อเปิดซ้ำฟรีตลอดไป!
            </p>
          </div>

          <input
            ref={mp4SrtInputRef}
            type="file"
            accept=".srt,.vtt"
            onChange={handleSelectOptionalMp4Srt}
            className="hidden"
          />

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => mp4SrtInputRef.current?.click()}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-2"
            >
              <Subtitles size={16} />
              <span>
                {pendingMp4SrtName ? `ซับที่เลือก: ${pendingMp4SrtName}` : 'แนบไฟล์ซับ .SRT / .VTT (ไม่บังคับ)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => mp4FileInputRef.current?.click()}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2"
            >
              <Film size={16} />
              <span>เลือกไฟล์วิดีโอ MP4 จากเครื่อง</span>
            </button>
          </div>
        </div>
      )}

      {/* TAB 5: FAVORITES */}
      {lobbyTab === 'favorites' && (
        <div>
          {filteredFavorites.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
              <Heart size={34} className="mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-700">
                ยังไม่มีคลิปโปรด{isOtherHub ? 'ภาษาอื่นๆ' : isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}
              </p>
              <p className="text-xs text-slate-500">กดรูปหัวใจบนการ์ดคลิปเพื่อเก็บไว้ฝึกซ้ำได้ง่ายๆ ครับ</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredFavorites.map((fav) => {
                const langMeta = getKaraokeLanguageMeta(fav.language, fav.languageLabel);
                return (
                  <div
                    key={fav.videoKey}
                    onClick={() =>
                      fav.videoId &&
                      void openYouTubeClip({
                        videoId: fav.videoId,
                        curatedId: fav.curatedId,
                        title: fav.title,
                        channel: fav.channel,
                        category: fav.category,
                        language: fav.language,
                        languageLabel: fav.languageLabel,
                      })
                    }
                    className="bg-white rounded-2xl border border-slate-200 hover:border-sky-300 p-4 cursor-pointer flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 truncate">{fav.title}</div>
                      <div className="text-xs text-slate-500 truncate">
                        {fav.channel}
                        {isOtherHub ? ` · ${langMeta.labelTh}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleFav(fav);
                      }}
                      className="p-2 rounded-xl bg-rose-50 text-rose-500 shrink-0"
                    >
                      <Heart size={15} fill="currentColor" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: RESUME / HISTORY */}
      {lobbyTab === 'history' && (
        <div>
          {filteredHistory.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
              <History size={34} className="mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-700">
                ยังไม่มีประวัติการดูโรงหนัง{isOtherHub ? 'ภาษาอื่นๆ' : isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}
              </p>
              <p className="text-xs text-slate-500">ระบบจะจำวินาทีล่าสุดให้อัตโนมัติเพื่อให้คุณกดดูต่อได้ทันที</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredHistory.map((item) => {
                const langMeta = getKaraokeLanguageMeta(item.language, item.languageLabel);
                return (
                  <div
                    key={item.videoKey}
                    onClick={() => {
                      if (item.sourceType === 'youtube' && item.videoId) {
                        void openYouTubeClip({
                          videoId: item.videoId,
                          curatedId: item.curatedId,
                          title: item.title,
                          channel: item.channel,
                          category: item.category,
                          language: item.language,
                          languageLabel: item.languageLabel,
                          resumeTimeSec: item.resumeTimeSec,
                        });
                      } else {
                        setLobbyTab('local_mp4');
                      }
                    }}
                    className="group bg-white rounded-2xl border border-slate-200 hover:border-sky-300 p-4 cursor-pointer space-y-1.5 transition-all"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-extrabold text-slate-900 truncate group-hover:text-sky-700">
                          {item.title}
                        </div>
                        <div className="text-xs text-slate-500 truncate">
                          {item.channel}
                          {isOtherHub ? ` · ${langMeta.labelTh}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDeleteHistoryItem(item);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors shrink-0 cursor-pointer"
                        title="ลบคลิปนี้ออกจากประวัติการดู"
                        aria-label="ลบคลิปนี้ออกจากประวัติการดู"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                    <div className="text-[11px] font-bold text-sky-700 tabular-nums pt-1">
                      ดูต่อจากนาทีที่ {formatTimeMMSS(item.resumeTimeSec)} / {formatTimeMMSS(item.durationSec)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Loading Overlay */}
      {loadingStage && (
        <div className="fixed inset-0 z-[80] bg-white/85 backdrop-blur-xs flex items-center justify-center p-6">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xl p-7 max-w-sm w-full text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-sky-50 border border-sky-100 text-sky-600 flex items-center justify-center">
              <Loader2 size={24} className="animate-spin" />
            </div>
            <h3 className="text-sm font-extrabold text-slate-900">กำลังเตรียมโรงหนังภาษา</h3>
            <p className="text-xs text-slate-500 leading-relaxed">{loadingStage}</p>
          </div>
        </div>
      )}

      {/* 4-Way Mobile/iPad No-CC Recovery Sheet */}
      <CinemaNoCcModal
        isOpen={Boolean(noCcTarget)}
        videoTitle={noCcTarget?.title || ''}
        durationSec={noCcTarget?.durationSec || 300}
        similarCcClips={noCcTarget?.similarCcClips || []}
        onClose={() => setNoCcTarget(null)}
        onSelectSimilarClip={(clip) => {
          setNoCcTarget(null);
          void openYouTubeClip({
            videoId: clip.videoId,
            curatedId: clip.id,
            title: clip.title,
            channel: clip.channel,
            category: clip.category,
            language: clip.language,
          });
        }}
        onImportCaptions={(lines) => {
          if (!noCcTarget) return;
          const session = buildSessionFromResolve(noCcTarget, lines);
          setNoCcTarget(null);
          setActiveSession(session);
        }}
        onSwitchToLocalMp4={() => {
          setNoCcTarget(null);
          setLobbyTab('local_mp4');
          setTimeout(() => mp4FileInputRef.current?.click(), 120);
        }}
        onOpenLiveMicCaption={() => {
          setNoCcTarget(null);
          setShowLiveMicModal(true);
        }}
      />

      {/* Live Mic Caption Modal */}
      <CinemaLiveMicModal
        isOpen={showLiveMicModal}
        language={isOtherHub ? (selectedOtherImportLang === 'auto' ? 'ja' : selectedOtherImportLang) : currentLang}
        onClose={() => setShowLiveMicModal(false)}
      />

      {/* 2-Step Community Clip Delete Confirmation Modal */}
      {pendingDeleteClip && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isDeletingClip) {
              setPendingDeleteClip(null);
            }
          }}
        >
          <div className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">
                  ลบคลิปนี้ออกจากหน้าชุมชน?
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  คลิป <strong className="text-slate-800">{pendingDeleteClip.title || pendingDeleteClip.videoId}</strong> จะถูกนำออกจากรายการคลังชุมชนทันที
                </p>
              </div>
            </div>

            {deleteClipError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
                {deleteClipError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingClip}
                onClick={() => setPendingDeleteClip(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                ย้อนกลับ
              </button>
              <button
                type="button"
                disabled={isDeletingClip}
                onClick={() => void handleConfirmDeleteCommunityClip()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                {isDeletingClip ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                <span>ลบคลิปนี้</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2-Step History Item Delete Confirmation Modal (preserves translations & sync!) */}
      {pendingDeleteHistoryItem && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isDeletingHistoryItem) {
              setPendingDeleteHistoryItem(null);
            }
          }}
        >
          <div className="w-full max-w-sm rounded-3xl bg-white border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">
                  ลบคลิปนี้ออกจากประวัติการดู?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  คลิป <strong className="text-slate-900">{pendingDeleteHistoryItem.title}</strong> จะถูกลบออกจากรายการประวัติของบัญชีคุณเท่านั้น
                </p>
                <p className="text-[11px] text-emerald-700 mt-2 leading-relaxed font-medium">
                  ข้อมูลคำแปลและเวลาซิงค์ที่เคยทำไว้จะยังคงอยู่ในระบบ หากนำคลิปเดิมกลับมาเปิดอีกครั้งจะดึงข้อมูลเดิมกลับมาให้ทันทีครับ
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingHistoryItem}
                onClick={() => setPendingDeleteHistoryItem(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                ย้อนกลับ
              </button>
              <button
                type="button"
                disabled={isDeletingHistoryItem}
                onClick={() => void handleConfirmDeleteHistoryItem()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                {isDeletingHistoryItem ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                <span>ลบออกจากประวัติ</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CinemaArea;
