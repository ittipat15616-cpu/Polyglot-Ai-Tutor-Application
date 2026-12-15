import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Film,
  Heart,
  History,
  Key,
  Loader2,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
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
  CinemaDifficulty,
  CinemaFavorite,
  CinemaHistoryItem,
  CinemaRawCaptionLine,
  CinemaResolveResponse,
  CinemaSearchResult,
  CinemaVideoSession,
} from '../../types/cinema';
import {
  loadCinemaCacheManifest,
  loadCinemaCommunityClips,
  loadCinemaFavorites,
  loadCinemaHistory,
  loadLocalMp4ClipSummary,
  makeClientCinemaVideoKey,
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
  getByokQuotaStatus,
  getResetTimeLabelThai,
  syncByokDailyUsageWithFirestore,
} from '../../services/byokService';
import CinemaStudio from './CinemaStudio';
import CinemaNoCcModal from './CinemaNoCcModal';
import CinemaLiveMicModal from './CinemaLiveMicModal';

interface CinemaAreaProps {
  activeLang: 'EN' | 'CN' | 'TH';
  onAskAI?: (prompt: string) => void;
  onNavigateTab?: (tab: string) => void;
}

type CinemaLobbyTab = 'curated' | 'community' | 'youtube' | 'local_mp4' | 'favorites' | 'history';

const CinemaArea: React.FC<CinemaAreaProps> = ({ activeLang, onAskAI, onNavigateTab }) => {
  const isChineseMode = activeLang === 'CN';
  const currentLang = isChineseMode ? 'zh' : 'en';

  const [lobbyTab, setLobbyTab] = useState<CinemaLobbyTab>('curated');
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

  // BYOK quota display
  const [cinemaByokQuota, setCinemaByokQuota] = useState(() => getByokQuotaStatus('cinema_translate'));
  const [mp4ByokQuota, setMp4ByokQuota] = useState(() => getByokQuotaStatus('video_subtitle'));

  useEffect(() => {
    const refreshQuotas = () => {
      setCinemaByokQuota(getByokQuotaStatus('cinema_translate'));
      setMp4ByokQuota(getByokQuotaStatus('video_subtitle'));
    };
    syncByokDailyUsageWithFirestore().then(refreshQuotas);
    loadCinemaCacheManifest().then((m) => setCacheManifest((prev) => ({ ...prev, ...m })));
    loadCinemaCommunityClips().then((items) => {
      setCommunityClips(items);
      setCacheManifest((prev) => {
        const next = { ...prev };
        for (const item of items) {
          if (!next[item.videoKey]) next[item.videoKey] = item;
        }
        return next;
      });
    });
    loadCinemaFavorites().then(setFavorites);
    loadCinemaHistory().then(setHistory);

    window.addEventListener('byok_key_updated', refreshQuotas);
    window.addEventListener('byok_quota_updated', refreshQuotas);
    return () => {
      window.removeEventListener('byok_key_updated', refreshQuotas);
      window.removeEventListener('byok_quota_updated', refreshQuotas);
    };
  }, []);

  // Reset filters cleanly on language switch
  useEffect(() => {
    setActiveSession(null);
    setCategoryFilter('all');
    setDifficultyFilter('all');
    setCacheFilter('all');
    setYtResults([]);
    setYtError(null);
    setLoadError(null);
  }, [currentLang]);

  const favoriteKeySet = useMemo(() => new Set(favorites.map((f) => f.videoKey)), [favorites]);

  const getClipCacheInfo = (
    videoId: string,
    durationSec: number
  ): { status: CinemaCacheStatus; cachedCount: number; totalChunks: number } => {
    const key = makeClientCinemaVideoKey(videoId);
    const entry = cacheManifest[key];
    const defaultTotal = Math.max(1, Math.ceil((durationSec || 300) / CINEMA_CHUNK_DURATION_SEC));
    if (!entry || entry.cachedChunkIndices.length === 0) {
      return { status: 'uncached', cachedCount: 0, totalChunks: defaultTotal };
    }
    const total = Math.max(1, entry.totalChunks || defaultTotal);
    return {
      status: entry.cachedChunkIndices.length >= total ? 'complete' : 'partial',
      cachedCount: entry.cachedChunkIndices.length,
      totalChunks: total,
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

  const filteredCommunityClips = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return communityClips.filter((clip) => {
      if (clip.language !== currentLang) return false;
      if (cacheFilter !== 'all' && clip.status !== cacheFilter) return false;
      if (q && !`${clip.title || ''} ${clip.channel || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [communityClips, currentLang, cacheFilter, searchInput]);

  const filteredFavorites = useMemo(
    () => favorites.filter((f) => f.language === currentLang),
    [favorites, currentLang]
  );

  const filteredHistory = useMemo(
    () => history.filter((h) => h.language === currentLang),
    [history, currentLang]
  );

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
    resumeTimeSec?: number;
  }) => {
    setLoadError(null);
    setLoadingStage(`กำลังตรวจสอบแคชและซับไตเติลของ "${params.title || 'วิดีโอ'}"...`);
    try {
      const resolved = await resolveCinemaVideo({
        videoId: params.videoId,
        curatedId: params.curatedId,
        language: params.language || currentLang,
        category: params.category || 'shorts',
        title: params.title,
        channel: params.channel,
      });

      // Always open CinemaStudio immediately so the user can watch/play the video right away,
      // even if YouTube has no auto-captions (users can paste & sync subtitles/words like Karaoke).
      const localSyncedChunks = await loadLocalMp4ChunksCache(resolved.videoKey).catch(() => ({}));
      const mergedChunks = { ...(resolved.chunks || {}), ...localSyncedChunks };
      const mergedIndices = Array.from(
        new Set([
          ...resolved.cachedChunkIndices,
          ...Object.keys(localSyncedChunks)
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 0),
        ])
      ).sort((a, b) => a - b);

      const session = buildSessionFromResolve(
        {
          ...resolved,
          chunks: mergedChunks,
          cachedChunkIndices: mergedIndices,
          cacheStatus:
            mergedIndices.length === 0
              ? 'uncached'
              : mergedIndices.length >= resolved.totalChunks
              ? 'complete'
              : 'partial',
        },
        undefined,
        params.resumeTimeSec
      );
      setActiveSession(session);
    } catch (err: any) {
      setLoadError(err?.message || 'ไม่สามารถโหลดวิดีโอนี้ได้ กรุณาลองใหม่อีกครั้งครับ');
    } finally {
      setLoadingStage(null);
    }
  };

  const handleYouTubeSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;

    setLobbyTab('youtube');
    setIsSearchingYt(true);
    setYtError(null);
    try {
      const data = await searchCinemaYouTube({
        queryText: q,
        ccOnly: ccOnlySearch,
        lang: currentLang,
      });
      setYtResults(data.results);
      setYtFilteredOut(data.filteredOutCount || 0);
      if (data.isDirectUrl && data.results.length === 1) {
        const item = data.results[0];
        await openYouTubeClip({
          videoId: item.videoId,
          title: item.title,
          channel: item.channel,
          language: currentLang,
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

      const objectUrl = URL.createObjectURL(file);
      const session: CinemaVideoSession = {
        videoKey,
        sourceType: 'local_mp4',
        localObjectUrl: objectUrl,
        localFileName: file.name,
        localFile: file,
        title: file.name.replace(/\.[^.]+$/, ''),
        channel: 'ไฟล์ในเครื่องของคุณ (Local MP4)',
        language: currentLang,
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
          onBack={() => {
            if (activeSession.localObjectUrl) {
              try {
                URL.revokeObjectURL(activeSession.localObjectUrl);
              } catch {}
            }
            setActiveSession(null);
            loadCinemaHistory().then(setHistory);
            loadCinemaCacheManifest().then((m) => setCacheManifest((prev) => ({ ...prev, ...m })));
          }}
          onSessionUpdated={(nextSession, manifestEntry) => {
            setActiveSession(nextSession);
            if (manifestEntry) {
              setCacheManifest((prev) => ({ ...prev, [manifestEntry.videoKey]: manifestEntry }));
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
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Film size={24} />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                โรงหนังภาษา {isChineseMode ? '(ภาษาจีน)' : '(ภาษาอังกฤษ)'}
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5 leading-relaxed">
                ฝึกภาษาจากภาพยนตร์ การ์ตูน และคลิปสั้น พร้อมบทพูดวิ่งตามเสียงแบบคาราโอเกะ คำอ่าน และคำแปลไทยต่อเนื่องทั้งคลิป
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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
                  isChineseMode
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
              className="min-h-[46px] px-5 py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shrink-0 transition-colors"
            >
              {isSearchingYt ? <Loader2 size={17} className="animate-spin" /> : <Youtube size={17} />}
              <span>ค้นหาบน YouTube</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none font-semibold">
              <input
                type="checkbox"
                checked={ccOnlySearch}
                onChange={(e) => setCcOnlySearch(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
              />
              <Subtitles size={14} className="text-sky-600" />
              <span>แสดงเฉพาะคลิปที่มีซับในคลังแคชพร้อมเรียนฟรีแล้ว</span>
            </label>

            <button
              type="button"
              onClick={() => setLobbyTab('local_mp4')}
              className="text-sky-700 font-bold hover:underline inline-flex items-center gap-1"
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
          onClick={() => setLobbyTab('curated')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'curated' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Film size={14} />
          <span>คลังคลิปแนะนำ ({CURATED_CINEMA_CLIPS.filter((c) => c.language === currentLang).length})</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('community')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'community' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users size={14} />
          <span>คลังชุมชน ({filteredCommunityClips.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('youtube')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'youtube' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Youtube size={14} />
          <span>ค้นหา YouTube {ytResults.length > 0 ? `(${ytResults.length})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('local_mp4')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'local_mp4' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Upload size={14} />
          <span>เปิดไฟล์ MP4 ในเครื่อง</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('favorites')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'favorites' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Heart size={14} />
          <span>คลิปโปรด ({filteredFavorites.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setLobbyTab('history')}
          className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 transition-all ${
            lobbyTab === 'history' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <History size={14} />
          <span>ดูต่อ / ประวัติ ({filteredHistory.length})</span>
        </button>
      </div>

      {/* TAB 1: CURATED CLIPS */}
      {lobbyTab === 'curated' && (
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
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-xs text-slate-600 flex items-center justify-between gap-3 flex-wrap">
            <span>
              รวมคลิป YouTube ที่สมาชิกเคยแปลเก็บไว้ในระบบแล้ว — <strong className="text-emerald-700">ช่วงที่มีแคชดูฟรี 0 เครดิตทุกคน</strong> (คลิปที่แปลยังไม่ครบ สามารถใช้ช่วงที่มีฟรีและแปลช่วงที่เหลือต่อได้)
            </span>
          </div>

          {filteredCommunityClips.length === 0 ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center space-y-2">
              <Users size={34} className="mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-700">
                ยังไม่มีคลิป{isChineseMode ? 'ภาษาจีน' : 'ภาษาอังกฤษ'}ในคลังชุมชน
              </p>
              <p className="text-xs text-slate-500">
                ค้นหาคลิป YouTube ด้านบนแล้วแปลช่วงแรก เพื่อแบ่งปันให้ทุกคนเรียนฟรีได้เลยครับ
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredCommunityClips.map((item) => (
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
                    })
                  }
                  className="group bg-white rounded-2xl border border-slate-200 hover:border-emerald-400 hover:shadow-md overflow-hidden cursor-pointer transition-all flex flex-col"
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
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900 line-clamp-2 group-hover:text-emerald-700">
                        {item.title || item.videoId}
                      </h3>
                      <p className="text-xs text-slate-500 truncate mt-0.5">{item.channel}</p>
                    </div>
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] font-bold tabular-nums">
                      {item.status === 'complete' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <CheckCircle2 size={13} /> แปลครบแล้ว · ดูฟรี
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700">
                          <Clock size={13} /> แปลบางส่วน ({item.cachedChunkIndices.length}/{item.totalChunks} ช่วง) · ใช้ส่วนที่มีฟรี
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

      {/* TAB 3: YOUTUBE SEARCH RESULTS */}
      {lobbyTab === 'youtube' && (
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
                  onClick={() =>
                    void openYouTubeClip({
                      videoId: item.videoId,
                      title: item.title,
                      channel: item.channel,
                      language: currentLang,
                    })
                  }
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
      {lobbyTab === 'local_mp4' && (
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
              <p className="text-sm font-bold text-slate-700">ยังไม่มีคลิปโปรด</p>
              <p className="text-xs text-slate-500">กดรูปหัวใจบนการ์ดคลิปเพื่อเก็บไว้ฝึกซ้ำได้ง่ายๆ ครับ</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredFavorites.map((fav) => (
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
                    })
                  }
                  className="bg-white rounded-2xl border border-slate-200 hover:border-sky-300 p-4 cursor-pointer flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 truncate">{fav.title}</div>
                    <div className="text-xs text-slate-500 truncate">{fav.channel}</div>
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
              ))}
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
              <p className="text-sm font-bold text-slate-700">ยังไม่มีประวัติการดูโรงหนังภาษา</p>
              <p className="text-xs text-slate-500">ระบบจะจำวินาทีล่าสุดให้อัตโนมัติเพื่อให้คุณกดดูต่อได้ทันที</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredHistory.map((item) => (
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
                        resumeTimeSec: item.resumeTimeSec,
                      });
                    } else {
                      setLobbyTab('local_mp4');
                    }
                  }}
                  className="bg-white rounded-2xl border border-slate-200 hover:border-sky-300 p-4 cursor-pointer space-y-1.5"
                >
                  <div className="text-sm font-extrabold text-slate-900 truncate">{item.title}</div>
                  <div className="text-xs text-slate-500 truncate">{item.channel}</div>
                  <div className="text-[11px] font-bold text-sky-700 tabular-nums pt-1">
                    ดูต่อจากนาทีที่ {formatTimeMMSS(item.resumeTimeSec)} / {formatTimeMMSS(item.durationSec)}
                  </div>
                </div>
              ))}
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
        language={currentLang}
        onClose={() => setShowLiveMicModal(false)}
      />
    </div>
  );
};

export default CinemaArea;
