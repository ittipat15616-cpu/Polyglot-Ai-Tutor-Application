import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Music,
  Search,
  Heart,
  History,
  Play,
  Sparkles,
  Key,
  CheckCircle2,
  Loader2,
  Youtube,
  X,
  SlidersHorizontal,
  Trophy,
  Users,
  Flame,
  Clock,
  Trash2,
  LogIn,
  Globe,
  ArrowRight,
  ArrowLeft,
  Lock,
} from 'lucide-react';
import {
  CURATED_SONGS,
  KARAOKE_DIFFICULTY_LABELS,
  KARAOKE_MOOD_LABELS,
} from '../../data/karaoke/curatedSongs';
import {
  CommunityKaraokeSong,
  CuratedSong,
  KaraokeCacheManifestEntry,
  KaraokeCacheStatus,
  KaraokeDifficulty,
  KaraokeFavorite,
  KaraokeHistoryItem,
  KaraokeLanguage,
  KaraokeLine,
  KaraokeMood,
  KaraokeSongData,
  KaraokeUserOverride,
  YouTubeSearchResult,
} from '../../types/karaoke';
import {
  buildFreeLocalSong,
  deleteCommunityKaraokeSong,
  deleteKaraokeHistoryItem,
  loadCommunityKaraokeSongs,
  loadKaraokeCacheManifest,
  loadKaraokeFavorites,
  loadKaraokeHistory,
  loadPersonalKaraokeSongs,
  makeClientSongCacheKey,
  ResolveKaraokeResult,
  resolveKaraokeSong,
  savePersonalKaraokeOverride,
  searchAlternativeLrcVersions,
  searchYouTubeSongs,
  toggleKaraokeFavorite,
  translateKaraokeSong,
} from '../../services/karaokeService';
import {
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getResetTimeLabelThai,
  syncByokDailyUsageWithFirestore,
} from '../../services/byokService';
import { deductCredit, loadUserSubscription } from '../../services/subscriptionService';
import { auth } from '../../firebase';
import { openLoginModal } from '../../services/authHeaders';
import { isAdminEmail } from '../../types/subscription';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from '../ByokQuotaFallbackModal';
import KaraokeStudio from './KaraokeStudio';
import KaraokeImportChooserModal from './KaraokeImportChooserModal';
import KaraokePartyLobby from './KaraokePartyLobby';
import { useKaraokePartyRoom } from './useKaraokePartyRoom';
import { emitTutorialContext } from '../../utils/tutorialContext';
import {
  analyzeKaraokeSongTranslationStatus,
  getKaraokeLanguageMeta,
  isMainKaraokeLanguage,
  parsePastedLyricsToLines,
} from '../../utils/karaokeUtils';

interface KaraokeAreaProps {
  activeLang: 'EN' | 'CN' | 'TH';
  initialRoomCode?: string | null;
  onConsumedInitialRoom?: () => void;
  hasFullPageAccess?: boolean;
  onOpenSubscription?: (tab?: 'tiers' | 'lifetime') => void;
}

type LobbyTab = 'curated' | 'community' | 'youtube' | 'party' | 'personal' | 'favorites' | 'history';
type HubMode = 'main' | 'other';

function formatDurationBadge(sec?: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  if (!s) return '';
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

interface PendingTranslationJob {
  resolved: NonNullable<ResolveKaraokeResult['resolved']>;
  isCurated: boolean;
  difficulty?: KaraokeDifficulty;
  publishToCommunity?: boolean;
}

export const KaraokeArea: React.FC<KaraokeAreaProps> = ({
  activeLang,
  initialRoomCode,
  onConsumedInitialRoom,
  hasFullPageAccess = true,
  onOpenSubscription,
}) => {
  const currentLang: KaraokeLanguage = activeLang === 'CN' ? 'zh' : 'en';
  const isChineseMode = currentLang === 'zh';

  // Main EN/CN Hub vs Dedicated "Other Languages" Hub
  const [hubMode, setHubMode] = useState<HubMode>('main');
  const isOtherHub = hubMode === 'other';
  const [selectedOtherLangTab, setSelectedOtherLangTab] = useState<string>('all');

  const [lobbyTab, setLobbyTab] = useState<LobbyTab>(
    initialRoomCode ? 'party' : hasFullPageAccess ? 'curated' : 'community'
  );
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | KaraokeDifficulty>('all');
  const [moodFilter, setMoodFilter] = useState<'all' | KaraokeMood>('all');
  const [cacheFilter, setCacheFilter] = useState<'all' | KaraokeCacheStatus>('all');
  const [communitySort, setCommunitySort] = useState<'newest' | 'popular'>('newest');
  const [searchInput, setSearchInput] = useState('');

  // YouTube search state
  const [ytResults, setYtResults] = useState<YouTubeSearchResult[]>([]);
  const [isSearchingYt, setIsSearchingYt] = useState(false);
  const [ytError, setYtError] = useState<string | null>(null);

  // User data & global cache / community library / personal private songs
  const [cachedKeys, setCachedKeys] = useState<Set<string>>(new Set());
  const [cacheManifest, setCacheManifest] = useState<Record<string, KaraokeCacheManifestEntry>>({});
  const [communitySongs, setCommunitySongs] = useState<CommunityKaraokeSong[]>([]);
  const [personalOverrides, setPersonalOverrides] = useState<KaraokeUserOverride[]>([]);
  const [isLoadingCommunity, setIsLoadingCommunity] = useState<boolean>(true);
  const [favorites, setFavorites] = useState<KaraokeFavorite[]>([]);
  const [history, setHistory] = useState<KaraokeHistoryItem[]>([]);

  // Active Studio Song + authoritative Community base song for AI-only fill-missing diff
  const [activeSong, setActiveSong] = useState<KaraokeSongData | null>(null);
  const [activeCommunityBaseSong, setActiveCommunityBaseSong] = useState<KaraokeSongData | undefined>(undefined);

  // Co-op Karaoke Party Room Controller (persists cleanly across song switches)
  const party = useKaraokePartyRoom(isChineseMode ? 'CN' : 'EN', (syncedSong) => {
    setActiveSong(syncedSong);
  });

  // Auto-join deep-linked Karaoke Party Room (?tab=karaoke&karaokeRoom=CODE)
  const autoJoinedKaraokeRef = React.useRef<string>('');
  useEffect(() => {
    if (!initialRoomCode) return;
    setLobbyTab('party');
    if (party.currentUser && autoJoinedKaraokeRef.current !== initialRoomCode) {
      autoJoinedKaraokeRef.current = initialRoomCode;
      void party.joinRoom(initialRoomCode);
      onConsumedInitialRoom?.();
    }
  }, [initialRoomCode, party.currentUser, party.joinRoom, onConsumedInitialRoom]);

  // Open a song in Studio and (if Host is inside a Karaoke Party Room) broadcast it ONCE cleanly!
  const openSongInStudio = (song: KaraokeSongData, forceReload = false) => {
    setActiveSong(song);
    if (party.room && party.isHost) {
      party.setSong(song, forceReload);
    }
  };

  // Loading & Translation Pipeline State
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState<boolean>(false);
  const [studioByokNotice, setStudioByokNotice] = useState<string | null>(null);

  // Unified Import Mode Chooser Modal (for ANY uncached YouTube song — with or without LRCLIB lyrics!)
  const [importChooserJob, setImportChooserJob] = useState<PendingTranslationJob | null>(null);

  // BYOK Quota & Credit Fallback Modal
  const [byokQuota, setByokQuota] = useState(() => getByokQuotaStatus('karaoke_translate'));
  const [pendingCreditJob, setPendingCreditJob] = useState<PendingTranslationJob | null>(null);
  const [pendingByokRetryMode, setPendingByokRetryMode] = useState<'byok_free'>('byok_free');
  const [fallbackModal, setFallbackModal] = useState<{ open: boolean; reason: QuotaFallbackReason }>({
    open: false,
    reason: 'no_byok_credit_confirm',
  });

  // Strictly reset workspace when user switches top-bar language (EN <-> CN) unless in an active party room
  useEffect(() => {
    if (party.room) return;
    setActiveSong(null);
    setHubMode('main');
    setSearchInput('');
    setYtResults([]);
    setYtError(null);
    setLoadError(null);
    setNeedsLogin(false);
    setStudioByokNotice(null);
    setImportChooserJob(null);
    setDifficultyFilter('all');
    setMoodFilter('all');
    setCacheFilter('all');
    setLobbyTab(hasFullPageAccess ? 'curated' : 'community');
  }, [currentLang, hasFullPageAccess]);

  // Switch default tab cleanly when entering/leaving Other Languages Hub
  const toggleHubMode = (next: HubMode) => {
    setHubMode(next);
    setSearchInput('');
    setYtResults([]);
    setYtError(null);
    setLoadError(null);
    setSelectedOtherLangTab('all');
    setLobbyTab(next === 'other' || !hasFullPageAccess ? 'community' : 'curated');
  };

  useEffect(() => {
    emitTutorialContext('karaoke', activeSong ? 'studio' : 'lobby');
  }, [activeSong]);

  const refreshCommunitySongs = async () => {
    setIsLoadingCommunity(true);
    try {
      const items = await loadCommunityKaraokeSongs();
      setCommunitySongs(items);
      if (items.length > 0) {
        setCachedKeys((prev) => {
          const next = new Set(prev);
          items.forEach((s) => next.add(s.songKey));
          return next;
        });
        setCacheManifest((prev) => {
          const next = { ...prev };
          items.forEach((s) => {
            if (!next[s.songKey] && s.hasTranslation) {
              next[s.songKey] = {
                status: 'complete',
                translatedLines: s.lineCount || 1,
                totalLines: s.lineCount || 1,
              };
            }
          });
          return next;
        });
      }
    } finally {
      setIsLoadingCommunity(false);
    }
  };

  useEffect(() => {
    const refreshQuota = () => setByokQuota(getByokQuotaStatus('karaoke_translate'));
    syncByokDailyUsageWithFirestore().then(refreshQuota);
    loadKaraokeCacheManifest().then(({ keys, manifest }) => {
      setCachedKeys(keys);
      setCacheManifest((prev) => ({ ...prev, ...manifest }));
    });
    refreshCommunitySongs();
    loadKaraokeFavorites().then(setFavorites);
    loadKaraokeHistory().then(setHistory);
    loadPersonalKaraokeSongs().then((overrides) => {
      setPersonalOverrides(overrides);
      // Merge user's saved translated overrides into live manifest so lobby badges reflect real-time progress
      setCacheManifest((prev) => {
        const next = { ...prev };
        for (const ov of overrides) {
          if (!ov?.songKey || !Array.isArray(ov.lines) || ov.lines.length === 0) continue;
          const analysis = analyzeKaraokeSongTranslationStatus({
            lines: ov.lines,
            language: ov.language,
          });
          if (analysis.meaningfulLineCount === 0 || analysis.translatedCount === 0) continue;
          const isComplete =
            analysis.missingTranslationIndices.length === 0 &&
            analysis.translatedCount >= analysis.meaningfulLineCount;
          const existing = next[ov.songKey];
          if (
            !existing ||
            analysis.translatedCount > existing.translatedLines ||
            (isComplete && existing.status !== 'complete')
          ) {
            next[ov.songKey] = {
              status: isComplete ? 'complete' : 'partial',
              translatedLines: analysis.translatedCount,
              totalLines: analysis.meaningfulLineCount,
            };
          }
        }
        return next;
      });
    });

    window.addEventListener('byok_key_updated', refreshQuota);
    window.addEventListener('byok_quota_updated', refreshQuota);
    return () => {
      window.removeEventListener('byok_key_updated', refreshQuota);
      window.removeEventListener('byok_quota_updated', refreshQuota);
    };
  }, []);

  const [isAdminUser, setIsAdminUser] = useState<boolean>(() => isAdminEmail(auth.currentUser?.email));
  const [currentUserUid, setCurrentUserUid] = useState<string>(() => auth.currentUser?.uid || '');
  const [pendingDeleteSong, setPendingDeleteSong] = useState<CommunityKaraokeSong | null>(null);
  const [isDeletingCommunitySong, setIsDeletingCommunitySong] = useState(false);
  const [deleteCommunitySongError, setDeleteCommunitySongError] = useState<string | null>(null);
  const [pendingDeleteHistoryItem, setPendingDeleteHistoryItem] = useState<KaraokeHistoryItem | null>(null);
  const [isDeletingHistoryItem, setIsDeletingHistoryItem] = useState(false);

  useEffect(() => {
    const syncAdminFlag = () => {
      setIsAdminUser(isAdminEmail(auth.currentUser?.email));
      setCurrentUserUid(auth.currentUser?.uid || '');
    };
    syncAdminFlag();
    const unsubAuth = auth.onAuthStateChanged(() => syncAdminFlag());
    window.addEventListener('subscription_updated', syncAdminFlag);
    return () => {
      unsubAuth();
      window.removeEventListener('subscription_updated', syncAdminFlag);
    };
  }, []);

  const favoriteKeySet = useMemo(() => new Set(favorites.map((f) => f.songKey)), [favorites]);

  const totalCuratedForLang = useMemo(
    () => CURATED_SONGS.filter((s) => s.language === currentLang).length,
    [currentLang]
  );

  const getSongCacheInfo = (songKey: string): { status: KaraokeCacheStatus; translatedLines: number; totalLines: number } => {
    const entry = cacheManifest[songKey];
    if (entry) {
      return {
        status: entry.status,
        translatedLines: entry.translatedLines,
        totalLines: entry.totalLines,
      };
    }
    if (cachedKeys.has(songKey)) {
      return { status: 'complete', translatedLines: 0, totalLines: 0 };
    }
    return { status: 'uncached', translatedLines: 0, totalLines: 0 };
  };

  const filteredCuratedSongs = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return CURATED_SONGS.filter((song) => {
      if (song.language !== currentLang) return false;
      if (difficultyFilter !== 'all' && song.difficulty !== difficultyFilter) return false;
      if (moodFilter !== 'all' && song.mood !== moodFilter) return false;
      if (cacheFilter !== 'all') {
        const key = makeClientSongCacheKey({ curatedId: song.id });
        const info = getSongCacheInfo(key);
        if (info.status !== cacheFilter) return false;
      }
      if (q) {
        const hay = `${song.title} ${song.artist} ${song.lrcTitle} ${song.lrcArtist} ${song.learningTipTh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [currentLang, difficultyFilter, moodFilter, cacheFilter, cacheManifest, cachedKeys, searchInput]);

  // All community songs belonging to the Other Languages Hub (anything other than EN / ZH)
  const otherLangCommunitySongs = useMemo(
    () => communitySongs.filter((song) => !isMainKaraokeLanguage(song.language)),
    [communitySongs]
  );

  // Dynamically auto-generated language category tabs from real community songs
  const otherLangDynamicTabs = useMemo(() => {
    const counts = new Map<string, { code: string; label: string; shortCode: string; count: number }>();
    for (const song of otherLangCommunitySongs) {
      const meta = getKaraokeLanguageMeta(song.language, song.languageLabel);
      const key = meta.code === 'other' && song.languageLabel ? `other:${song.languageLabel}` : meta.code;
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
  }, [otherLangCommunitySongs]);

  const langCommunitySongs = useMemo(() => {
    if (isOtherHub) {
      if (selectedOtherLangTab === 'all') return otherLangCommunitySongs;
      return otherLangCommunitySongs.filter((song) => {
        const meta = getKaraokeLanguageMeta(song.language, song.languageLabel);
        const key = meta.code === 'other' && song.languageLabel ? `other:${song.languageLabel}` : meta.code;
        return key === selectedOtherLangTab;
      });
    }
    return communitySongs.filter((song) => song.language === currentLang);
  }, [communitySongs, currentLang, isOtherHub, otherLangCommunitySongs, selectedOtherLangTab]);

  const filteredCommunitySongs = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    const filtered = langCommunitySongs.filter((song) => {
      if (q) {
        const hay = `${song.title} ${song.artist} ${song.languageLabel || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) =>
      communitySort === 'popular'
        ? (b.playCount || 0) - (a.playCount || 0) || (b.addedAt || 0) - (a.addedAt || 0)
        : (b.addedAt || 0) - (a.addedAt || 0)
    );
  }, [langCommunitySongs, searchInput, communitySort]);

  const filteredPersonalSongs = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return personalOverrides.filter((item) => {
      const matchesHub = isOtherHub
        ? !isMainKaraokeLanguage(item.language)
        : item.language === currentLang;
      if (!matchesHub) return false;
      if (q && !`${item.title} ${item.artist}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [personalOverrides, isOtherHub, currentLang, searchInput]);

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

  const handleConfirmDeleteCommunitySong = async () => {
    if (!pendingDeleteSong || isDeletingCommunitySong) return;
    setIsDeletingCommunitySong(true);
    setDeleteCommunitySongError(null);
    const ok = await deleteCommunityKaraokeSong(pendingDeleteSong.songKey);
    setIsDeletingCommunitySong(false);
    if (ok) {
      const removedKey = pendingDeleteSong.songKey;
      setCommunitySongs((prev) => prev.filter((s) => s.songKey !== removedKey));
      setPendingDeleteSong(null);
    } else {
      setDeleteCommunitySongError('ไม่สามารถลบเพลงนี้ได้ (ลบได้เฉพาะเจ้าของระบบ แอดมิน หรือผู้ที่นำเข้าเพลงนี้)');
    }
  };

  const handleConfirmDeleteHistoryItem = async () => {
    if (!pendingDeleteHistoryItem || isDeletingHistoryItem) return;
    setIsDeletingHistoryItem(true);
    const removedKey = pendingDeleteHistoryItem.songKey;
    const ok = await deleteKaraokeHistoryItem(removedKey);
    setIsDeletingHistoryItem(false);
    if (ok) {
      setHistory((prev) => prev.filter((x) => x.songKey !== removedKey));
      setPendingDeleteHistoryItem(null);
    }
  };

  const handleToggleFav = async (fav: KaraokeFavorite) => {
    const currentlyFav = favoriteKeySet.has(fav.songKey);
    const nextState = await toggleKaraokeFavorite(fav, currentlyFav);
    setFavorites((prev) =>
      nextState ? [fav, ...prev.filter((x) => x.songKey !== fav.songKey)] : prev.filter((x) => x.songKey !== fav.songKey)
    );
  };

  // Search YouTube directly or resolve pasted YouTube URL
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
      const data = await searchYouTubeSongs(q);
      setYtResults(data.results);
      if (data.isDirectUrl && data.results.length === 1) {
        // User pasted a direct YouTube link -> open it immediately!
        const item = data.results[0];
        openYouTubeSong(item);
      }
    } catch (err: any) {
      setYtError(err?.message || 'ค้นหาเพลงจาก YouTube ไม่สำเร็จ');
    } finally {
      setIsSearchingYt(false);
    }
  };

  // Execute the actual Gemini translation step (strictly Cache-Only Free: BYOK quota OR 2 credits)
  const runTranslationJob = async (
    job: PendingTranslationJob,
    mode: 'byok_free' | 'paid_credits'
  ) => {
    setLoadError(null);
    setNeedsLogin(false);

    if (!auth.currentUser) {
      setLoadingStage(null);
      setNeedsLogin(true);
      setLoadError('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้ AI แปลเพลงใหม่หรือใช้สิทธิ์ BYOK ครับ');
      return;
    }

    if (mode === 'paid_credits') {
      const { success } = await deductCredit('karaoke_translate');
      if (!success) {
        setPendingCreditJob(job);
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
    }

    setLoadingStage('กำลังให้ AI แปลภาษาไทย คำอ่าน และสกัดคำศัพท์เด่นจากเพลงนี้...');
    try {
      const result = await translateKaraokeSong({
        resolved: job.resolved,
        difficulty: job.difficulty,
        useByokQuota: mode === 'byok_free',
        isCurated: job.isCurated,
        publishToCommunity: job.isCurated ? false : job.publishToCommunity !== false,
      });

      if (mode === 'byok_free' && !result.cached) {
        if (!result.byokUsage) {
          await consumeByokFreeQuota('karaoke_translate');
        }
        const nextQuota = getByokQuotaStatus('karaoke_translate');
        setByokQuota(nextQuota);
        setStudioByokNotice(
          `ใช้สิทธิ์ฟรี BYOK แปลเพลงใหม่สำเร็จ (0 เครดิต) • สิทธิ์แปลเพลงใหม่${nextQuota.currentCycleNounThai}เหลือ ${nextQuota.remaining}/${nextQuota.limit} เพลง`
        );
      } else {
        setStudioByokNotice(null);
        if (mode === 'paid_credits' && !result.subscription) {
          void loadUserSubscription(true);
        }
      }

      if (result.publishedToCommunity || job.isCurated) {
        const nonEmptyCount = (result.song.lines || []).filter((l) => l.text.trim().length > 0).length;
        const translatedCount = (result.song.lines || []).filter(
          (l) => l.text.trim().length > 0 && l.thaiTranslation.trim().length > 0
        ).length;
        setCachedKeys((prev) => {
          const next = new Set(prev);
          next.add(result.song.songKey);
          return next;
        });
        if (translatedCount > 0) {
          setCacheManifest((prev) => ({
            ...prev,
            [result.song.songKey]: {
              status: translatedCount >= nonEmptyCount ? 'complete' : 'partial',
              translatedLines: translatedCount,
              totalLines: nonEmptyCount,
            },
          }));
        }
      }
      openSongInStudio(result.song);
      loadKaraokeHistory().then(setHistory);
      loadPersonalKaraokeSongs().then(setPersonalOverrides);
      if (!job.isCurated && result.publishedToCommunity) {
        setTimeout(() => {
          refreshCommunitySongs().catch(() => {});
        }, 600);
      }
    } catch (err: any) {
      if (mode === 'paid_credits') {
        void loadUserSubscription(true);
      }
      if (err?.status === 402 || err?.insufficientCredits) {
        setPendingCreditJob(job);
        setFallbackModal({ open: true, reason: 'insufficient_credits' });
        return;
      }
      if (err?.authRequired || (err?.status === 401 && !err?.byokInvalidKey)) {
        setNeedsLogin(true);
        setLoadError(err?.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้ AI แปลเพลงใหม่ครับ');
        return;
      }
      if (mode === 'byok_free' && err?.byokInvalidKey) {
        setPendingCreditJob(job);
        setLoadError(
          err?.message ||
            'API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK หรือสลับใช้เครดิตในแอปครับ'
        );
        setFallbackModal({ open: true, reason: 'no_byok_credit_confirm' });
        return;
      }
      if (mode === 'byok_free' && err?.byokDailyExhausted) {
        setPendingCreditJob(job);
        setFallbackModal({ open: true, reason: 'byok_daily_exhausted' });
        return;
      }
      if (mode === 'byok_free' && (err?.byokQuotaExhausted || err?.status === 429)) {
        setPendingCreditJob(job);
        setFallbackModal({ open: true, reason: 'byok_google_429' });
        return;
      }
      if (mode === 'byok_free' && (err?.serviceUnavailable || err?.status === 503 || err?.status === 504)) {
        setPendingCreditJob(job);
        setPendingByokRetryMode('byok_free');
        setFallbackModal({ open: true, reason: 'byok_google_503' });
        return;
      }
      setLoadError(err?.message || 'ไม่สามารถแปลเพลงนี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setLoadingStage(null);
    }
  };

  // Start AI translation path after user explicitly picks AI mode (curated & non-curated follow identical Cache-Only Free rule)
  const startAiTranslationWithQuotaCheck = async (job: PendingTranslationJob) => {
    if (!auth.currentUser) {
      setLoadingStage(null);
      setNeedsLogin(true);
      setLoadError('เพลงนี้ยังไม่เคยแปลในระบบ กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนให้ AI แปลเพลงใหม่หรือใช้สิทธิ์ BYOK ครับ');
      return;
    }

    const quota = getByokQuotaStatus('karaoke_translate');

    if (quota.hasKey && quota.canUseFree) {
      await runTranslationJob(job, 'byok_free');
      return;
    }

    setLoadingStage(null);
    setPendingCreditJob(job);
    if (quota.hasKey && !quota.canUseFree) {
      setFallbackModal({ open: true, reason: 'byok_daily_exhausted' });
    } else {
      setFallbackModal({ open: true, reason: 'no_byok_credit_confirm' });
    }
  };

  // Decide flow once song metadata + LRC lines are resolved
  const proceedAfterResolve = async (job: PendingTranslationJob) => {
    // For non-curated YouTube imports: ALWAYS show the Import Mode Chooser so user can pick:
    // 1) 100% Free Lyrics-Only (or playable no-lyrics studio + manual lyric paste), OR
    // 2) AI Translation + Reading (with choice to publish immediately or fine-tune timing first)!
    if (!job.isCurated) {
      setLoadingStage(null);
      setImportChooserJob(job);
      return;
    }

    if (!job.resolved.rawLines || job.resolved.rawLines.length === 0) {
      setLoadingStage(null);
      setImportChooserJob(job);
      return;
    }

    await startAiTranslationWithQuotaCheck(job);
  };

  const openCuratedSong = async (song: CuratedSong) => {
    setLoadError(null);
    setNeedsLogin(false);
    setStudioByokNotice(null);
    setLoadingStage(`กำลังเปิดเพลง "${song.title}"...`);
    try {
      const res = await resolveKaraokeSong({
        curatedId: song.id,
        verifiedVideoId: song.verifiedVideoId,
        backupVideoIds: song.backupVideoIds,
        verifiedLrcId: song.verifiedLrcId,
        title: song.title,
        artist: song.artist,
        searchQuery: song.searchQuery,
        lrcTitle: song.lrcTitle,
        lrcArtist: song.lrcArtist,
        language: song.language,
      });

      if (res.cached && res.song) {
        setCachedKeys((prev) => new Set(prev).add(res.song!.songKey));
        setActiveCommunityBaseSong(res.communityBaseSong || null);
        openSongInStudio(res.song);
        setLoadingStage(null);
        return;
      }

      if (res.resolved) {
        await proceedAfterResolve({
          resolved: res.resolved,
          isCurated: true,
          difficulty: song.difficulty,
        });
      }
    } catch (err: any) {
      setLoadingStage(null);
      setLoadError(err?.message || 'ไม่สามารถโหลดเพลงนี้ได้ กรุณาลองใหม่อีกครั้ง');
    }
  };

  const openYouTubeSong = async (item: YouTubeSearchResult, forcedLang?: KaraokeLanguage) => {
    setLoadError(null);
    setNeedsLogin(false);
    setStudioByokNotice(null);
    setLoadingStage(`กำลังค้นหาเนื้อเพลงสำหรับ "${item.title}"...`);
    try {
      const res = await resolveKaraokeSong({
        videoId: item.videoId,
        title: item.title,
        artist: item.artist,
        language: forcedLang || (isOtherHub ? 'auto' : currentLang),
      });

      if (res.cached && res.song) {
        if (!res.song.isPrivateSong) {
          setCachedKeys((prev) => new Set(prev).add(res.song!.songKey));
        }
        setActiveCommunityBaseSong(res.communityBaseSong);
        openSongInStudio(res.song);
        setLoadingStage(null);
        return;
      }

      if (res.resolved) {
        await proceedAfterResolve({
          resolved: res.resolved,
          isCurated: false,
        });
      }
    } catch (err: any) {
      setLoadingStage(null);
      setLoadError(err?.message || 'ไม่สามารถโหลดเพลงนี้ได้ กรุณาลองใหม่อีกครั้ง');
    }
  };

  const openSavedRecord = async (rec: {
    songKey: string;
    curatedId?: string;
    videoId?: string;
    title: string;
    artist: string;
    language: KaraokeLanguage;
  }) => {
    if (rec.curatedId) {
      const found = CURATED_SONGS.find((s) => s.id === rec.curatedId);
      if (found) {
        await openCuratedSong(found);
        return;
      }
    }
    if (rec.videoId) {
      await openYouTubeSong(
        {
          videoId: rec.videoId,
          title: rec.title,
          artist: rec.artist,
          thumbnailUrl: `https://i.ytimg.com/vi/${rec.videoId}/hqdefault.jpg`,
          durationSec: 240,
          durationLabel: '',
        },
        rec.language
      );
    }
  };

  const handleChooserRetryLrc = async (queryText: string, language: KaraokeLanguage) => {
    if (!importChooserJob) return;
    const cands = await searchAlternativeLrcVersions(queryText, '', {
      language,
      durationSec: importChooserJob.resolved.durationSec,
    });
    const best = cands[0];
    if (!best) {
      setLoadError('ยังไม่พบเนื้อเพลงในฐานข้อมูล LRCLIB — คุณสามารถวางเนื้อเพลงเองหรือกดเข้าสตูดิโอเล่นคลิปได้เลยครับ');
      return;
    }

    const rawText = best.syncedLyrics || best.plainLyrics || '';
    const parsed = parsePastedLyricsToLines(rawText, {
      fallbackDuration: best.duration || importChooserJob.resolved.durationSec || 240,
      stripSectionHeaders: false,
    });

    setLoadError(null);
    setImportChooserJob({
      ...importChooserJob,
      resolved: {
        ...importChooserJob.resolved,
        language,
        isSynced: parsed.isSynced,
        lrcSource: parsed.isSynced ? 'lrclib' : 'plain',
        rawLines: parsed.lines.map((l, idx) => ({
          index: idx,
          timeSec: l.timeSec,
          endSec: l.endSec,
          text: l.text,
        })),
      },
    });
  };

  const handleOpenFreeFromChooser = async (params: {
    language: KaraokeLanguage;
    languageLabel: string;
    lines: KaraokeLine[];
    isSynced: boolean;
    lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
  }) => {
    if (!importChooserJob) return;
    const { resolved } = importChooserJob;
    const freeSong = buildFreeLocalSong({
      songKey: resolved.songKey,
      curatedId: resolved.curatedId,
      videoId: resolved.videoId,
      alternativeVideoIds: resolved.alternativeVideoIds,
      title: resolved.title,
      artist: resolved.artist,
      language: params.language,
      languageLabel: params.languageLabel,
      thumbnailUrl: resolved.thumbnailUrl,
      durationSec: resolved.durationSec,
      lines: params.lines,
      isSynced: params.isSynced,
      lrcSource: params.lrcSource,
    });
    setImportChooserJob(null);
    setStudioByokNotice(
      'เปิดใช้งานโหมดฟรี 100% (0 เครดิต · ไม่หักสิทธิ์ BYOK) — บันทึกเฉพาะบัญชีส่วนตัวของคุณ'
    );
    await savePersonalKaraokeOverride(freeSong, { isPrivateSong: true });
    loadPersonalKaraokeSongs().then(setPersonalOverrides);
    openSongInStudio(freeSong);
  };

  const handleRunAiFromChooser = async (params: {
    language: KaraokeLanguage;
    languageLabel: string;
    lines: KaraokeLine[];
    isSynced: boolean;
    lrcSource: 'lrclib' | 'manual' | 'plain';
    publishToCommunity: boolean;
  }) => {
    if (!importChooserJob) return;
    const updatedJob: PendingTranslationJob = {
      ...importChooserJob,
      publishToCommunity: params.publishToCommunity,
      resolved: {
        ...importChooserJob.resolved,
        language: params.language,
        languageLabel: params.languageLabel,
        isSynced: params.isSynced,
        lrcSource: params.lrcSource,
        rawLines: params.lines.map((l, idx) => ({
          index: idx,
          timeSec: l.timeSec,
          endSec: l.endSec,
          text: l.text,
        })),
      },
    };
    setImportChooserJob(null);
    await startAiTranslationWithQuotaCheck(updatedJob);
  };

  // Render Studio when a song is open
  if (activeSong) {
    const isAlreadyCommunitySong = communitySongs.some((c) => c.songKey === activeSong.songKey);
    return (
      <KaraokeStudio
        song={activeSong}
        communityBaseSong={activeCommunityBaseSong}
        isFavorite={favoriteKeySet.has(activeSong.songKey)}
        isInCommunity={isAlreadyCommunitySong}
        byokNotice={studioByokNotice}
        party={party}
        onHostInviteWithSong={(songToShare) => {
          void party.createRoom({
            title: `ร้องเพลง: ${songToShare.title}`,
            lang: songToShare.language === 'zh' ? 'CN' : 'EN',
            isPublic: true,
            initialSong: songToShare,
          });
        }}
        onToggleFavorite={() =>
          handleToggleFav({
            songKey: activeSong.songKey,
            curatedId: activeSong.curatedId,
            videoId: activeSong.videoId,
            title: activeSong.title,
            artist: activeSong.artist,
            language: activeSong.language,
            languageLabel: activeSong.languageLabel,
            thumbnailUrl: activeSong.thumbnailUrl,
            addedAt: Date.now(),
          })
        }
        onBack={() => {
          if (party.room) {
            if (party.isHost) {
              // Keep Host in the party room and put friends in "Host กำลังเปลี่ยนเพลง..." waiting state!
              party.setChangingSong(true);
            } else {
              party.leaveRoom();
            }
          }
          setActiveSong(null);
          setStudioByokNotice(null);
          setByokQuota(getByokQuotaStatus('karaoke_translate'));
          loadKaraokeHistory().then(setHistory);
          loadPersonalKaraokeSongs().then(setPersonalOverrides);
          loadKaraokeCacheManifest().then(({ keys, manifest }) => {
            setCachedKeys((prev) => new Set([...prev, ...keys]));
            setCacheManifest((prev) => {
              const next = { ...prev };
              for (const [k, entry] of Object.entries(manifest)) {
                const cur = next[k];
                if (
                  !cur ||
                  entry.translatedLines > cur.translatedLines ||
                  (entry.status === 'complete' && cur.status !== 'complete')
                ) {
                  next[k] = entry;
                }
              }
              return next;
            });
          });
          refreshCommunitySongs().catch(() => {});
        }}
        onSongUpdated={(updated) => {
          openSongInStudio(updated, true);
          // Real-time update of translation completion badge on lobby cards immediately!
          const liveAnalysis = analyzeKaraokeSongTranslationStatus({
            lines: updated.lines,
            language: updated.language,
          });
          if (liveAnalysis.meaningfulLineCount > 0 && liveAnalysis.translatedCount > 0) {
            const isComplete =
              liveAnalysis.missingTranslationIndices.length === 0 &&
              liveAnalysis.translatedCount >= liveAnalysis.meaningfulLineCount;
            setCacheManifest((prev) => ({
              ...prev,
              [updated.songKey]: {
                status: isComplete ? 'complete' : 'partial',
                translatedLines: liveAnalysis.translatedCount,
                totalLines: liveAnalysis.meaningfulLineCount,
              },
            }));
          }
          if (updated.isPublishedToCommunity) {
            setCachedKeys((prev) => new Set(prev).add(updated.songKey));
            refreshCommunitySongs().catch(() => {});
          }
          loadPersonalKaraokeSongs().then(setPersonalOverrides);
        }}
      />
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6 pb-20">
        {/* Host Changing Song Banner (keeps room alive while Host freely picks ANY song / ANY language!) */}
        {party.room && party.isHost && (
          <div className="sticky top-2 z-20 rounded-2xl bg-indigo-950 text-white border border-indigo-700 px-4 py-3 shadow-lg flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                <Music size={18} />
              </div>
              <div className="min-w-0 text-xs">
                <div className="font-extrabold flex items-center gap-2 flex-wrap">
                  <span>กำลังเลือกเพลงใหม่ให้ห้องปาร์ตี้ {party.room.code}</span>
                  <span className="px-2 py-0.5 rounded-md bg-white/15 text-amber-300 text-[10px]">
                    เพื่อนในห้อง {party.room.members.length} คนกำลังรออยู่
                  </span>
                </div>
                <p className="text-[11px] text-indigo-200 mt-0.5">
                  เลือกเพลงภาษาไหนก็ได้จากคลังเพลง ชุมชน หน้าเพลงภาษาอื่นๆ หรือค้นหาบน YouTube — ทันทีที่กดเปิดเพลง ทุกคนจะเข้าเพลงใหม่พร้อมกัน!
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {party.room.karaoke.activeSong && (
                <button
                  type="button"
                  onClick={() => {
                    party.setChangingSong(false);
                    setActiveSong(party.room!.karaoke.activeSong);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs transition-colors"
                >
                  กลับเข้าเพลงเดิม
                </button>
              )}
              <button
                type="button"
                onClick={party.leaveRoom}
                className="px-3 py-1.5 rounded-xl bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/40 text-rose-100 font-bold text-xs transition-colors"
              >
                ปิดห้อง
              </button>
            </div>
          </div>
        )}

        {/* Clean Light Hero Header */}
        <div className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-7 shadow-2xs space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div
                className={`w-12 h-12 rounded-2xl text-white flex items-center justify-center shadow-sm shrink-0 ${
                  isOtherHub ? 'bg-teal-600' : isChineseMode ? 'bg-rose-600' : 'bg-indigo-600'
                }`}
              >
                {isOtherHub ? <Globe size={24} /> : <Music size={24} />}
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                    {isOtherHub
                      ? 'คาราโอเกะเพลงภาษาอื่นๆ'
                      : isChineseMode
                      ? 'คาราโอเกะฝึกภาษาจีน'
                      : 'คาราโอเกะฝึกภาษาอังกฤษ'}
                  </h1>
                  <span
                    className={`px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold border ${
                      isOtherHub
                        ? 'bg-teal-50 text-teal-700 border-teal-200'
                        : isChineseMode
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    }`}
                  >
                    {isOtherHub ? '🌐 ญี่ปุ่น · เกาหลี · ทุกภาษา' : isChineseMode ? '🇨🇳 จีน (CN)' : '🇬🇧 อังกฤษ (EN)'}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                  {isOtherHub
                    ? 'รวมเพลงภาษาอื่นๆ จากชุมชน (ญี่ปุ่น เกาหลี ฝรั่งเศส สเปน ไทย ฯลฯ) และนำเข้าเพลงจาก YouTube พร้อมคำอ่านและคำแปลไทย'
                    : isChineseMode
                    ? 'ร้องตามเพลงจีนจาก YouTube พร้อมเนื้อร้องซิงก์เวลา พินอิน คำแปลไทย เกมเติมคำ และคลังศัพท์เด่นประจำเพลง'
                    : 'ร้องตามเพลงอังกฤษจาก YouTube พร้อมเนื้อร้องซิงก์เวลา คำแปลไทย เกมเติมคำ และคลังศัพท์เด่นประจำเพลง'}
                </p>
              </div>
            </div>

            {/* Right Column: Top-Right Switch Hub Button + BYOK Status Strip */}
            <div className="flex flex-col items-stretch lg:items-end gap-2.5 shrink-0">
              {isOtherHub ? (
                <button
                  type="button"
                  onClick={() => toggleHubMode('main')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-xs transition-all"
                >
                  <ArrowLeft size={14} />
                  <span>กลับหน้าคาราโอเกะ {isChineseMode ? 'จีน (CN)' : 'อังกฤษ (EN)'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => toggleHubMode('other')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs transition-all"
                >
                  <Globe size={14} />
                  <span>เข้าสู่หน้าเพลงภาษาอื่นๆ</span>
                  {otherLangCommunitySongs.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-md bg-white/20 text-[10px] font-extrabold tabular-nums">
                      {otherLangCommunitySongs.length}
                    </span>
                  )}
                  <ArrowRight size={14} />
                </button>
              )}

              {/* BYOK / Credit Policy Status Strip */}
              <div
                id="tutorial-karaoke-byok-strip"
                className={`rounded-2xl border px-4 py-2.5 flex items-center gap-3 shrink-0 ${
                  byokQuota.hasKey
                    ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    byokQuota.hasKey ? 'bg-emerald-600 text-white' : 'bg-indigo-100 text-indigo-600'
                  }`}
                >
                  {byokQuota.hasKey ? <Key size={16} /> : <Sparkles size={16} />}
                </div>
                <div className="text-xs leading-snug">
                  <div className="font-bold">
                    เพลงที่แปลไว้แล้วในระบบ:{' '}
                    <span className="text-emerald-700">ร้องฟรี 0 เครดิต</span>
                    {' · '}
                    <span className="text-slate-600 font-semibold">เพลงที่ยังไม่เคยแปลใช้สิทธิ์ปกติ</span>
                  </div>
                  {byokQuota.hasKey ? (
                    <div className="text-[11px] text-emerald-800 mt-0.5 tabular-nums">
                      BYOK แปลเพลงใหม่{byokQuota.currentCycleNounThai}: <strong>เหลือ {byokQuota.remaining}/{byokQuota.limit} เพลง</strong> (ครบสิทธิ์ใช้ 2 เครดิต · รีเซ็ต {getResetTimeLabelThai()})
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span>แปลเพลงที่ยังไม่เคยแปล 2 เครดิต/เพลง</span>
                      <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                        className="text-indigo-600 font-bold hover:underline"
                      >
                        หรือเชื่อม BYOK ฟรี {byokQuota.limit} เพลง/{byokQuota.perCycleUnitThai}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Search Curated OR Any YouTube Song / URL */}
          <form
            id="tutorial-karaoke-search"
            onSubmit={handleYouTubeSearch}
            className="flex flex-col sm:flex-row gap-2.5"
          >
            <div className="relative flex-1">
              <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={
                  isOtherHub
                    ? 'ค้นหาชื่อเพลงญี่ปุ่น เกาหลี ฝรั่งเศส สเปน ไทย หรือวางลิงก์ YouTube (เช่น Lemon Kenshi Yonezu, https://youtu.be/...)'
                    : isChineseMode
                    ? 'ค้นหาชื่อเพลงจีน / นักร้อง หรือวางลิงก์ YouTube (เช่น 月亮代表我的心, 周杰伦, https://youtu.be/...)'
                    : 'ค้นหาชื่อเพลงอังกฤษ / นักร้อง หรือวางลิงก์ YouTube (เช่น Perfect, Ed Sheeran, https://youtu.be/...)'
                }
                className="w-full pl-10 pr-10 py-3 rounded-2xl bg-slate-50 border border-slate-200 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all"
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
              className={`px-5 py-3 rounded-2xl disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-sm shadow-xs transition-all inline-flex items-center justify-center gap-2 shrink-0 ${
                isOtherHub ? 'bg-teal-600 hover:bg-teal-700' : 'bg-indigo-600 hover:bg-indigo-700'
              }`}
            >
              {isSearchingYt ? <Loader2 size={17} className="animate-spin" /> : <Youtube size={17} />}
              <span>ค้นหาบน YouTube</span>
            </button>
          </form>

          {loadError && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex flex-wrap items-center justify-between gap-2">
              <span className="flex-1 min-w-0">{loadError}</span>
              <div className="flex items-center gap-2 shrink-0">
                {needsLogin && (
                  <button
                    type="button"
                    onClick={() => openLoginModal()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs"
                  >
                    <LogIn size={13} />
                    <span>เข้าสู่ระบบด้วย Google</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setLoadError(null);
                    setNeedsLogin(false);
                  }}
                  className="text-rose-500 hover:text-rose-800"
                >
                  <X size={15} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            id="tutorial-karaoke-tabs"
            className="inline-flex bg-white p-1 rounded-2xl border border-slate-200 shadow-2xs overflow-x-auto max-w-full"
          >
            <button
              type="button"
              onClick={() => setLobbyTab('community')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                lobbyTab === 'community'
                  ? isOtherHub
                    ? 'bg-teal-600 text-white shadow-2xs'
                    : 'bg-emerald-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users size={14} />
              <span>
                เพลงจากชุมชน (ฟรี
                {(isOtherHub ? otherLangCommunitySongs.length : langCommunitySongs.length) > 0
                  ? ` · ${isOtherHub ? otherLangCommunitySongs.length : langCommunitySongs.length}`
                  : ''}
                )
              </span>
            </button>
            {!isOtherHub && (
              <button
                type="button"
                onClick={() => setLobbyTab('curated')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                  lobbyTab === 'curated'
                    ? isChineseMode
                      ? 'bg-rose-600 text-white shadow-2xs'
                      : 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Music size={14} />}
                <span>
                  {isChineseMode
                    ? `คลังเพลงฮิตจีน (${totalCuratedForLang})`
                    : `คลังเพลงฮิตอังกฤษ (${totalCuratedForLang})`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setLobbyTab('youtube')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                lobbyTab === 'youtube' ? 'bg-rose-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Youtube size={14} />}
              <span>ค้นหา YouTube {ytResults.length > 0 ? `(${ytResults.length})` : ''}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLobbyTab('party');
                if (hasFullPageAccess) void party.refreshPublicRooms();
              }}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                lobbyTab === 'party'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : party.room
                  ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {!hasFullPageAccess ? <Lock size={13} className="opacity-75" /> : <Users size={14} />}
              <span>
                ร้องกับเพื่อน
                {party.room
                  ? ` (ห้อง ${party.room.code})`
                  : party.publicRooms.length > 0
                  ? ` (${party.publicRooms.length})`
                  : ''}
              </span>
            </button>
            {filteredPersonalSongs.length > 0 && (
              <button
                type="button"
                onClick={() => setLobbyTab('personal')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                  lobbyTab === 'personal' ? 'bg-amber-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lock size={13} />
                <span>เพลงส่วนตัว ({filteredPersonalSongs.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setLobbyTab('favorites')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                lobbyTab === 'favorites'
                  ? isOtherHub
                    ? 'bg-teal-600 text-white shadow-2xs'
                    : isChineseMode
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Heart size={14} />
              <span>เพลงโปรด ({filteredFavorites.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setLobbyTab('history')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                lobbyTab === 'history'
                  ? isOtherHub
                    ? 'bg-teal-600 text-white shadow-2xs'
                    : isChineseMode
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History size={14} />
              <span>ประวัติ ({filteredHistory.length})</span>
            </button>
          </div>
        </div>

        {/* Active Karaoke Party Room Banner while Host is browsing songs */}
        {party.room && lobbyTab !== 'party' && (
          <div className="rounded-2xl border border-indigo-200 bg-indigo-50/90 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950">
            <div className="font-bold">
              🎤 กำลังอยู่ในห้องคาราโอเกะ <span className="font-mono text-indigo-700">{party.room.code}</span> ({party.room.members.length} คน) —{' '}
              {party.isHost
                ? 'คลิกเลือกเพลงด้านล่างเพื่อเปิดให้ทุกคนร้องพร้อมกันได้เลยครับ'
                : 'รอ Host เลือกเพลงให้ห้อง'}
            </div>
            <button
              type="button"
              onClick={() => setLobbyTab('party')}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-extrabold text-white"
            >
              จัดการห้องคาราโอเกะ
            </button>
          </div>
        )}

        {/* Member-Only Upgrade Gate for Free Tier on Curated / YouTube Search / Party */}
        {!hasFullPageAccess && (lobbyTab === 'curated' || lobbyTab === 'youtube' || lobbyTab === 'party') && (
          <div className="bg-white rounded-3xl border border-slate-200 p-8 sm:p-10 text-center max-w-2xl mx-auto space-y-4 shadow-2xs">
            <div className="w-14 h-14 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center mx-auto">
              <Lock size={26} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-extrabold text-slate-900">
                ส่วนนี้สำหรับสมาชิกแพ็กเกจ — เพลงจากชุมชนเปิดให้ร้องฟรีทุกคน!
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-lg mx-auto">
                ผู้ใช้แพ็กเกจฟรีสามารถเข้าฝึกและร้องเพลงจาก <strong className="text-emerald-700">เพลงจากชุมชน</strong> (ทั้ง EN / CN และภาษาอื่นๆ) ได้ฟรี 0 เครดิต หากต้องการคลังเพลงฮิต ค้นหาเพลง YouTube ใหม่ หรือห้องร้องกับเพื่อน กรุณาอัปเกรดสมาชิกครับ
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setLobbyTab('community')}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Users size={15} />
                <span>ไปหน้าเพลงจากชุมชน (ฟรี)</span>
              </button>
              {onOpenSubscription && (
                <button
                  type="button"
                  onClick={() => onOpenSubscription('tiers')}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles size={15} />
                  <span>ดูแพ็กเกจสมาชิก</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* CO-OP KARAOKE PARTY TAB */}
        {hasFullPageAccess && lobbyTab === 'party' && (
          <KaraokePartyLobby
            party={party}
            defaultLang={isChineseMode ? 'CN' : 'EN'}
            onPickSongInLibrary={() => setLobbyTab(isOtherHub ? 'community' : 'curated')}
          />
        )}

        {/* CURATED 50-SONG LIBRARY TAB (Main Hub Only — never shown in Other Languages Hub) */}
        {hasFullPageAccess && !isOtherHub && lobbyTab === 'curated' && (
          <div className="space-y-4">
            {/* Compact Difficulty & Mood Filter Row */}
            <div
              id="tutorial-karaoke-filters"
              className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex flex-wrap items-center gap-3 text-xs"
            >
              <div className="flex items-center gap-1.5 text-slate-500 font-bold">
                <SlidersHorizontal size={14} />
                <span>ตัวกรอง:</span>
              </div>

              <select
                value={difficultyFilter}
                onChange={(e) => setDifficultyFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">ทุกระดับความยาก</option>
                <option value="beginner">
                  {isChineseMode ? 'ระดับเริ่มต้น (HSK 1–2)' : 'ระดับเริ่มต้น (A1–A2)'}
                </option>
                <option value="intermediate">
                  {isChineseMode ? 'ระดับปานกลาง (HSK 3–4)' : 'ระดับปานกลาง (B1–B2)'}
                </option>
                <option value="advanced">
                  {isChineseMode ? 'ระดับท้าทาย (HSK 5–6)' : 'ระดับท้าทาย (C1)'}
                </option>
              </select>

              <select
                value={moodFilter}
                onChange={(e) => setMoodFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">ทุกแนวเพลง</option>
                {(Object.keys(KARAOKE_MOOD_LABELS) as KaraokeMood[]).map((m) => (
                  <option key={m} value={m}>
                    {KARAOKE_MOOD_LABELS[m].labelTh}
                  </option>
                ))}
              </select>

              <select
                value={cacheFilter}
                onChange={(e) => setCacheFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">สถานะการแปลทั้งหมด</option>
                <option value="complete">แปลครบแล้ว · ร้องฟรี</option>
                <option value="partial">แปลแล้วบางส่วน · ใช้ส่วนที่มีฟรี</option>
                <option value="uncached">ยังไม่เคยแปล · 2 เครดิต / BYOK</option>
              </select>

              <span className="ml-auto text-slate-400 font-medium tabular-nums">
                แสดง {filteredCuratedSongs.length} เพลง
              </span>
            </div>

            {/* Song Grid */}
            {filteredCuratedSongs.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center space-y-3">
                <p className="text-sm font-bold text-slate-700">ไม่พบเพลงในคลังแนะนำที่ตรงกับตัวกรองหรือคำค้นหา</p>
                {searchInput.trim() && (
                  <button
                    type="button"
                    onClick={() => handleYouTubeSearch()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs"
                  >
                    <Youtube size={15} />
                    <span>ค้นหา "{searchInput}" บน YouTube แทน</span>
                  </button>
                )}
              </div>
            ) : (
              <div
                id="tutorial-karaoke-song-grid"
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
              >
                {filteredCuratedSongs.map((song) => {
                  const songKey = makeClientSongCacheKey({ curatedId: song.id });
                  const cacheInfo = getSongCacheInfo(songKey);
                  const isFav = favoriteKeySet.has(songKey);
                  const isZh = song.language === 'zh';

                  return (
                    <div
                      key={song.id}
                      onClick={() => openCuratedSong(song)}
                      className="group bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 hover:shadow-md p-4 transition-all cursor-pointer flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 font-extrabold text-xs border ${
                                isZh
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              }`}
                            >
                              {isZh ? 'CN' : 'EN'}
                            </div>
                            <div className="min-w-0">
                              <h3 className="text-sm font-extrabold text-slate-900 group-hover:text-indigo-700 transition-colors truncate">
                                {song.title}
                              </h3>
                              <p className="text-xs text-slate-500 truncate">{song.artist}</p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFav({
                                songKey,
                                curatedId: song.id,
                                title: song.title,
                                artist: song.artist,
                                language: song.language,
                                addedAt: Date.now(),
                              });
                            }}
                            className={`p-1.5 rounded-lg transition-colors shrink-0 ${
                              isFav
                                ? 'text-rose-500 bg-rose-50'
                                : 'text-slate-300 hover:text-rose-500 hover:bg-slate-50'
                            }`}
                            title={isFav ? 'นำออกจากเพลงโปรด' : 'เพิ่มเป็นเพลงโปรด'}
                          >
                            <Heart size={16} fill={isFav ? 'currentColor' : 'none'} />
                          </button>
                        </div>

                        <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                          {song.learningTipTh}
                        </p>

                        <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-700">{song.levelBadge}</span>
                          <span>·</span>
                          <span>{KARAOKE_MOOD_LABELS[song.mood].labelTh}</span>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                        <div className="text-[11px] font-bold leading-snug min-w-0 tabular-nums">
                          {cacheInfo.status === 'complete' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <CheckCircle2 size={13} className="shrink-0" />
                              <span>แปลครบแล้ว · ร้องฟรี</span>
                            </span>
                          ) : cacheInfo.status === 'partial' ? (
                            <span className="inline-flex items-center gap-1 text-amber-700">
                              <Clock size={13} className="shrink-0" />
                              <span>
                                แปลบางส่วน ({cacheInfo.translatedLines}/{cacheInfo.totalLines} ท่อน) · ใช้ส่วนที่มีฟรี
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-500 font-semibold">
                              ยังไม่เคยแปล · 2 เครดิต / BYOK
                            </span>
                          )}
                        </div>

                        <span className="inline-flex items-center gap-1 text-xs font-extrabold text-indigo-600 group-hover:translate-x-0.5 transition-transform shrink-0">
                          <Play size={12} fill="currentColor" />
                          <span>{cacheInfo.status === 'uncached' ? 'แปลและร้อง' : 'ร้องเลย'}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* COMMUNITY LIBRARY TAB (EN/CN in Main Hub, OR Auto-Generated Dynamic Language Tabs in Other Languages Hub) */}
        {lobbyTab === 'community' && (
          <div className="space-y-4">
            {/* Dynamic Auto-Generated Language Category Tabs for Other Languages Hub */}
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
                  ทั้งหมด ({otherLangCommunitySongs.length})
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

            <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-slate-600">
                <Users size={15} className={isOtherHub ? 'text-teal-600 shrink-0' : 'text-emerald-600 shrink-0'} />
                <span>
                  รวมเพลงจาก YouTube ที่สมาชิกเพิ่มคำแปลไทยและคำอ่านครบแล้ว — <strong className="text-emerald-700">เปิดร้องฟรี 100% ทุกคน</strong>
                </span>
              </div>

              <div className="inline-flex bg-slate-100 p-0.5 rounded-xl border border-slate-200 shrink-0">
                <button
                  type="button"
                  onClick={() => setCommunitySort('newest')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition-all ${
                    communitySort === 'newest' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Clock size={12} />
                  <span>มาใหม่ล่าสุด</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCommunitySort('popular')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 transition-all ${
                    communitySort === 'popular' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Flame size={12} className="text-amber-500" />
                  <span>ยอดนิยม</span>
                </button>
              </div>
            </div>

            {isLoadingCommunity ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 flex flex-col items-center justify-center text-center gap-3">
                <Loader2 size={26} className="animate-spin text-emerald-600" />
                <p className="text-sm font-bold text-slate-700">กำลังโหลดคลังเพลงจากชุมชน...</p>
              </div>
            ) : filteredCommunitySongs.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-3">
                {isOtherHub ? (
                  <Globe size={36} className="mx-auto text-teal-300" />
                ) : (
                  <Users size={36} className="mx-auto text-slate-300" />
                )}
                <p className="text-sm font-bold text-slate-700">
                  {langCommunitySongs.length === 0
                    ? isOtherHub
                      ? 'ยังไม่มีเพลงภาษาอื่นๆ ในคลังชุมชน — มาเป็นคนแรกที่นำเข้าเพลงญี่ปุ่น เกาหลี ฝรั่งเศส ฯลฯ จาก YouTube ได้เลย!'
                      : `ยังไม่มีเพลง${isChineseMode ? 'จีน' : 'อังกฤษ'}จากชุมชนในขณะนี้ — มาเป็นคนแรกที่เพิ่มเพลงโปรดจาก YouTube ได้เลย!`
                    : 'ไม่พบเพลงจากชุมชนที่ตรงกับคำค้นหา'}
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  เพลงจาก YouTube ที่เพิ่มคำแปลไทยและคำอ่านด้วย AI ครบแล้ว ผู้นำเข้าสามารถแชร์เข้าคลังชุมชนเพื่อให้ทุกคนเปิดร้องฟรีตลอดไป (แท็บหมวดหมู่ภาษาจะสร้างให้อัตโนมัติครับ)
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (searchInput.trim()) {
                      handleYouTubeSearch();
                    } else {
                      setLobbyTab('youtube');
                    }
                  }}
                  className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-white font-bold text-xs shadow-xs ${
                    isOtherHub ? 'bg-teal-600 hover:bg-teal-700' : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  <Youtube size={15} />
                  <span>{searchInput.trim() ? `ค้นหา "${searchInput}" บน YouTube` : 'ไปค้นหาเพลงจาก YouTube'}</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredCommunitySongs.map((item) => {
                  const isFav = favoriteKeySet.has(item.songKey);
                  const langMeta = getKaraokeLanguageMeta(item.language, item.languageLabel);
                  const isZh = item.language === 'zh';
                  const isEn = item.language === 'en';
                  const durLabel = formatDurationBadge(item.durationSec);
                  const songManifest = cacheManifest[item.songKey];
                  const commStatus: KaraokeCacheStatus =
                    songManifest?.status === 'complete'
                      ? 'complete'
                      : songManifest?.status === 'partial'
                      ? 'partial'
                      : item.hasTranslation
                      ? 'complete'
                      : 'uncached';

                  return (
                    <div
                      key={item.songKey}
                      onClick={() =>
                        openYouTubeSong(
                          {
                            videoId: item.videoId,
                            title: item.title,
                            artist: item.artist,
                            thumbnailUrl: item.thumbnailUrl,
                            durationSec: item.durationSec,
                            durationLabel: durLabel,
                            isCached: true,
                            cachedSongKey: item.songKey,
                          },
                          item.language
                        )
                      }
                      className="group bg-white rounded-2xl border border-slate-200 hover:border-emerald-300 hover:shadow-md overflow-hidden transition-all cursor-pointer flex flex-col"
                    >
                      <div className="relative aspect-video bg-slate-100 overflow-hidden">
                        <img
                          src={item.thumbnailUrl || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`}
                          alt={item.title}
                          className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-300"
                          loading="lazy"
                        />
                        <div className="absolute top-2 left-2 flex items-center gap-1.5 flex-wrap">
                          {commStatus === 'complete' ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-bold inline-flex items-center gap-1 shadow-2xs">
                              <CheckCircle2 size={11} /> แปลครบแล้ว · ร้องฟรี
                            </span>
                          ) : commStatus === 'partial' ? (
                            <span className="px-2 py-0.5 rounded-md bg-amber-600 text-white text-[10px] font-bold inline-flex items-center gap-1 shadow-2xs tabular-nums">
                              <Clock size={11} /> แปลบางส่วน{' '}
                              {songManifest?.totalLines
                                ? `${songManifest.translatedLines}/${songManifest.totalLines}`
                                : ''}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-slate-800/90 text-white text-[10px] font-bold inline-flex items-center gap-1 shadow-2xs">
                              <Sparkles size={11} /> ยังไม่มีคำแปล · ร้องฟรี
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold shadow-2xs ${
                              isZh
                                ? 'bg-rose-600 text-white'
                                : isEn
                                ? 'bg-indigo-600 text-white'
                                : 'bg-teal-600 text-white'
                            }`}
                          >
                            {isOtherHub ? langMeta.labelTh : langMeta.shortCode}
                          </span>
                        </div>
                        {durLabel && (
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[11px] font-mono tabular-nums font-bold">
                            {durLabel}
                          </span>
                        )}
                      </div>

                      <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-sm font-extrabold text-slate-900 group-hover:text-emerald-700 transition-colors line-clamp-1">
                              {item.title}
                            </h3>
                            <p className="text-xs text-slate-500 truncate mt-0.5">{item.artist || 'YouTube'}</p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleFav({
                                  songKey: item.songKey,
                                  videoId: item.videoId,
                                  title: item.title,
                                  artist: item.artist,
                                  language: item.language,
                                  languageLabel: langMeta.labelTh,
                                  thumbnailUrl: item.thumbnailUrl,
                                  addedAt: Date.now(),
                                });
                              }}
                              className={`p-1.5 rounded-lg transition-colors ${
                                isFav
                                  ? 'text-rose-500 bg-rose-50'
                                  : 'text-slate-300 hover:text-rose-500 hover:bg-slate-50'
                              }`}
                              title={isFav ? 'นำออกจากเพลงโปรด' : 'เพิ่มเป็นเพลงโปรด'}
                            >
                              <Heart size={15} fill={isFav ? 'currentColor' : 'none'} />
                            </button>
                            {(isAdminUser ||
                              (currentUserUid &&
                                item.createdByUid &&
                                item.createdByUid === currentUserUid)) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeleteCommunitySongError(null);
                                  setPendingDeleteSong(item);
                                }}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                title="ลบเพลงนี้ออกจากหน้าชุมชน"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                          <div className="flex items-center gap-1.5">
                            <span>ร้องแล้ว {item.playCount || 1} ครั้ง</span>
                            <span>·</span>
                            <span>{item.lineCount} ท่อน</span>
                            {!item.isSynced && (
                              <>
                                <span>·</span>
                                <span className="text-amber-600 font-semibold">เนื้อธรรมดา</span>
                              </>
                            )}
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-extrabold text-emerald-700 group-hover:translate-x-0.5 transition-transform shrink-0">
                            <Play size={12} fill="currentColor" />
                            <span>ร้องเลย</span>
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

        {/* PERSONAL PRIVATE / EDITED SONGS TAB */}
        {lobbyTab === 'personal' && (
          <div className="space-y-4">
            <div className="bg-amber-50/70 rounded-2xl border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-center gap-2">
              <Lock size={14} className="text-amber-600 shrink-0" />
              <span>
                เพลงส่วนตัว (เนื้อร้องฟรี / เพลงที่ยังไม่แชร์ชุมชน / เพลงที่คุณปรับเวลาหรือแก้เนื้อร้องเก็บไว้เฉพาะบัญชีนี้)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredPersonalSongs.map((item) => {
                const langMeta = getKaraokeLanguageMeta(item.language, item.languageLabel);
                return (
                  <div
                    key={item.songKey}
                    onClick={() => openSavedRecord(item)}
                    className="group bg-white rounded-2xl border border-slate-200 hover:border-amber-300 hover:shadow-md p-4 cursor-pointer transition-all flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={item.thumbnailUrl || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`}
                        alt={item.title}
                        className="w-14 h-10 rounded-xl object-cover bg-slate-100 shrink-0"
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-extrabold text-slate-900 truncate group-hover:text-amber-700">
                          {item.title}
                        </h3>
                        <p className="text-xs text-slate-500 truncate">{item.artist}</p>
                      </div>
                    </div>
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span>
                        {langMeta.labelTh} · {item.lines?.length || 0} ท่อน ·{' '}
                        {item.hasTranslation && item.hasReading ? 'มีคำแปล+คำอ่าน' : 'เนื้อร้องฟรีส่วนตัว'}
                      </span>
                      <span className="font-extrabold text-amber-700 inline-flex items-center gap-1">
                        <Play size={11} fill="currentColor" /> เปิดเลย
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* YOUTUBE SEARCH TAB */}
        {hasFullPageAccess && lobbyTab === 'youtube' && (
          <div className="space-y-4">
            {ytError && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {ytError}
              </div>
            )}

            {isSearchingYt ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 flex flex-col items-center justify-center text-center gap-3">
                <Loader2 size={28} className="animate-spin text-indigo-600" />
                <p className="text-sm font-bold text-slate-700">กำลังค้นหาเพลงบน YouTube...</p>
              </div>
            ) : ytResults.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
                <Youtube size={36} className="mx-auto text-slate-300" />
                <p className="text-sm font-bold text-slate-700">พิมพ์ชื่อเพลงหรือวางลิงก์ YouTube ด้านบนแล้วกด "ค้นหาบน YouTube"</p>
                <p className="text-xs text-slate-500">
                  รองรับเพลงอังกฤษและเพลงจีนทุกเพลงบน YouTube พร้อมดึงเนื้อเพลง Synced Lyrics และแปลไทยให้อัตโนมัติ
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {ytResults.map((item) => {
                  const songKey = makeClientSongCacheKey({ videoId: item.videoId });
                  const localInfo = getSongCacheInfo(songKey);
                  const status: KaraokeCacheStatus =
                    item.cacheStatus || (item.isCached ? 'complete' : localInfo.status);
                  const translatedCount = item.translatedLines ?? localInfo.translatedLines;
                  const totalCount = item.totalLines ?? localInfo.totalLines;
                  return (
                    <div
                      key={item.videoId}
                      onClick={() => openYouTubeSong(item)}
                      className="group bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 hover:shadow-md overflow-hidden transition-all cursor-pointer flex flex-col"
                    >
                      <div className="relative aspect-video bg-slate-100 overflow-hidden">
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-300"
                          loading="lazy"
                        />
                        {item.durationLabel && (
                          <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[11px] font-mono font-bold tabular-nums">
                            {item.durationLabel}
                          </span>
                        )}
                      </div>
                      <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-slate-900 line-clamp-2 group-hover:text-indigo-700">
                            {item.title}
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5 truncate">{item.artist}</p>
                        </div>
                        <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs gap-2">
                          <span className="text-[11px] font-bold tabular-nums">
                            {status === 'complete' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700">
                                <CheckCircle2 size={12} /> แปลครบแล้ว · ร้องฟรี
                              </span>
                            ) : status === 'partial' ? (
                              <span className="inline-flex items-center gap-1 text-amber-700">
                                <Clock size={12} /> แปลบางส่วน ({translatedCount}/{totalCount} ท่อน) · ใช้ส่วนที่มีฟรี
                              </span>
                            ) : (
                              <span className="text-slate-500 font-semibold">
                                ยังไม่เคยแปล · 2 เครดิต / BYOK
                              </span>
                            )}
                          </span>
                          <span className="font-extrabold text-indigo-600 inline-flex items-center gap-1 shrink-0">
                            <Play size={12} fill="currentColor" /> เปิดเลย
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

        {/* FAVORITES TAB */}
        {lobbyTab === 'favorites' && (
          <div>
            {filteredFavorites.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
                <Heart size={36} className="mx-auto text-slate-300" />
                <p className="text-sm font-bold text-slate-700">
                  ยังไม่มีเพลงโปรด{isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}
                </p>
                <p className="text-xs text-slate-500">กดรูปหัวใจบนการ์ดเพลงหรือในห้องร้องเพลงเพื่อเก็บไว้ฝึกซ้ำได้ง่ายๆ</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredFavorites.map((fav) => (
                  <div
                    key={fav.songKey}
                    onClick={() => openSavedRecord(fav)}
                    className="bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 p-4 cursor-pointer transition-all flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 truncate">{fav.title}</div>
                      <div className="text-xs text-slate-500 truncate">{fav.artist}</div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleFav(fav);
                      }}
                      className="p-2 rounded-xl bg-rose-50 text-rose-500 hover:bg-rose-100 shrink-0"
                    >
                      <Heart size={15} fill="currentColor" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* HISTORY TAB */}
        {lobbyTab === 'history' && (
          <div>
            {filteredHistory.length === 0 ? (
              <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
                <History size={36} className="mx-auto text-slate-300" />
                <p className="text-sm font-bold text-slate-700">
                  ยังไม่มีประวัติการร้องเพลง{isOtherHub ? 'ภาษาอื่นๆ' : isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}
                </p>
                <p className="text-xs text-slate-500">
                  {isOtherHub
                    ? 'เลือกเพลงจากคลังชุมชนหรือนำเข้าจาก YouTube เพื่อเริ่มฝึกได้เลยครับ'
                    : `เลือกเพลงจากคลัง ${totalCuratedForLang} เพลงฮิต${isChineseMode ? 'จีน' : 'อังกฤษ'}แล้วลองร้องดูได้เลยครับ`}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredHistory.map((item) => {
                  const langMeta = getKaraokeLanguageMeta(item.language, item.languageLabel);
                  return (
                    <div
                      key={item.songKey}
                      onClick={() => openSavedRecord(item)}
                      className="group bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 p-4 cursor-pointer transition-all space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-slate-900 truncate group-hover:text-indigo-700">
                            {item.title}
                          </div>
                          <div className="text-xs text-slate-500 truncate">
                            {item.artist}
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
                          title="ลบเพลงนี้ออกจากประวัติการร้อง"
                          aria-label="ลบเพลงนี้ออกจากประวัติการร้อง"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 text-[11px] tabular-nums">
                        <span className="font-bold text-indigo-600">ร้อง {item.playCount} ครั้ง</span>
                        {item.bestQuizScore !== undefined && item.bestQuizTotal && (
                          <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                            <Trophy size={11} />
                            <span>Quiz สูงสุด: {item.bestQuizScore}/{item.bestQuizTotal}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Loading Progress Overlay */}
      {loadingStage && (
        <div className="fixed inset-0 z-[75] bg-white/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xl p-7 max-w-sm w-full space-y-4">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Loader2 size={28} className="animate-spin" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-extrabold text-slate-900">กำลังเตรียมห้องคาราโอเกะ</h3>
              <p className="text-xs text-slate-500 leading-relaxed">{loadingStage}</p>
            </div>
            <p className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-3 py-2">
              ระบบจะบันทึกคำแปลลงคลังชุมชนอัตโนมัติ เพื่อให้ทุกคนเปิดร้องซ้ำได้ทันทีฟรีตลอดไป!
            </p>
          </div>
        </div>
      )}

      {/* Unified Import Mode Chooser Modal (Free Lyrics-Only / Play No-Lyrics / Paste Lyrics / AI Translate+Reading) */}
      {importChooserJob && (
        <KaraokeImportChooserModal
          resolved={importChooserJob.resolved}
          isOtherLanguagesHub={isOtherHub}
          byokQuota={byokQuota}
          isBusy={Boolean(loadingStage)}
          onClose={() => setImportChooserJob(null)}
          onRetryLrcSearch={handleChooserRetryLrc}
          onOpenFreeLyricsOnly={handleOpenFreeFromChooser}
          onRunAiTranslate={handleRunAiFromChooser}
        />
      )}

      {/* BYOK Exhausted / 429 / 503 / Credit Confirmation Modal */}
      <ByokQuotaFallbackModal
        isOpen={fallbackModal.open}
        onClose={() => {
          setFallbackModal((prev) => ({ ...prev, open: false }));
          setPendingCreditJob(null);
        }}
        feature="karaoke_translate"
        reason={fallbackModal.reason}
        creditCost={2}
        isBusy={Boolean(loadingStage)}
        onUseCredits={() => {
          const job = pendingCreditJob;
          setFallbackModal((prev) => ({ ...prev, open: false }));
          setPendingCreditJob(null);
          if (job) {
            runTranslationJob(job, 'paid_credits');
          }
        }}
        onRetryByok={
          fallbackModal.reason === 'byok_google_503'
            ? () => {
                const job = pendingCreditJob;
                const retryMode = pendingByokRetryMode;
                setFallbackModal((prev) => ({ ...prev, open: false }));
                setPendingCreditJob(null);
                if (job) {
                  runTranslationJob(job, retryMode);
                }
              }
            : undefined
        }
      />

      {/* 2-Step Community Song Delete Confirmation Modal */}
      {pendingDeleteSong && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isDeletingCommunitySong) {
              setPendingDeleteSong(null);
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
                  เพลง <strong className="text-slate-800">{pendingDeleteSong.title}</strong> ({pendingDeleteSong.artist || 'YouTube'}) จะถูกนำออกจากรายการคลังชุมชนทันที
                </p>
              </div>
            </div>

            {deleteCommunitySongError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
                {deleteCommunitySongError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingCommunitySong}
                onClick={() => setPendingDeleteSong(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                ย้อนกลับ
              </button>
              <button
                type="button"
                disabled={isDeletingCommunitySong}
                onClick={() => void handleConfirmDeleteCommunitySong()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                {isDeletingCommunitySong ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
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
                  ลบเพลงนี้ออกจากประวัติการร้อง?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  เพลง <strong className="text-slate-900">{pendingDeleteHistoryItem.title}</strong> จะถูกลบออกจากรายการประวัติของบัญชีคุณเท่านั้น
                </p>
                <p className="text-[11px] text-emerald-700 mt-2 leading-relaxed font-medium">
                  ข้อมูลคำแปลและเวลาซิงค์ที่เคยทำไว้จะยังคงอยู่ในระบบ หากนำเพลงเดิมกลับมาเปิดอีกครั้งจะดึงข้อมูลเดิมกลับมาให้ทันทีครับ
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
                {isDeletingHistoryItem ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                <span>ลบออกจากประวัติ</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default KaraokeArea;
