import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  CinemaBookmark,
  CinemaCacheManifestEntry,
  CinemaCategory,
  CinemaChunkData,
  CinemaChunkSourceMethod,
  CinemaClipSummary,
  CinemaFavorite,
  CinemaHistoryItem,
  CinemaLanguage,
  CinemaLine,
  CinemaRawCaptionLine,
  CinemaResolveResponse,
  CinemaSearchResult,
  CinemaWordExplainResult,
} from '../types/cinema';
import { applyServerByokUsageSnapshot, getStoredByokKey } from './byokService';
import { applyServerSubscriptionSnapshot } from './subscriptionService';
import { getFirebaseAuthHeaders, openLoginModal } from './authHeaders';

const LOCAL_HISTORY_KEY = 'cinema_history_v1';
const LOCAL_FAVORITES_KEY = 'cinema_favorites_v1';
const LOCAL_BOOKMARKS_KEY = 'cinema_bookmarks_v1';

export function makeClientCinemaVideoKey(videoId: string): string {
  return `yt_${videoId}`;
}

// =========================================================================
// Backend API Wrappers
// =========================================================================

export async function loadCinemaCacheManifest(): Promise<
  Record<string, CinemaCacheManifestEntry>
> {
  try {
    const res = await fetch('/api/cinema/cache-manifest');
    if (res.ok) {
      const data = await res.json();
      if (data?.manifest && typeof data.manifest === 'object') {
        return data.manifest as Record<string, CinemaCacheManifestEntry>;
      }
    }
  } catch {}
  return {};
}

export async function searchCinemaYouTube(params: {
  queryText: string;
  ccOnly?: boolean;
  lang?: CinemaLanguage;
}): Promise<{
  isDirectUrl: boolean;
  results: CinemaSearchResult[];
  filteredOutCount?: number;
}> {
  const qs = new URLSearchParams({
    q: params.queryText.trim(),
    ccOnly: params.ccOnly ? 'true' : 'false',
    lang: params.lang || '',
  });
  const res = await fetch(`/api/cinema/search?${qs.toString()}`, {
    headers: await getFirebaseAuthHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    openLoginModal();
    throw new Error(data.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนค้นหาคลิปโรงหนังภาษาครับ');
  }
  if (!res.ok) throw new Error(data.error || 'ค้นหาคลิปจาก YouTube ไม่สำเร็จ');
  return {
    isDirectUrl: Boolean(data.isDirectUrl),
    results: Array.isArray(data.results) ? data.results : [],
    filteredOutCount: Number(data.filteredOutCount) || 0,
  };
}

export async function resolveCinemaVideo(params: {
  videoId?: string;
  curatedId?: string;
  language?: CinemaLanguage;
  category?: CinemaCategory;
  title?: string;
  channel?: string;
}): Promise<CinemaResolveResponse> {
  const res = await fetch('/api/cinema/resolve', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    openLoginModal();
    throw new Error(data.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเปิดคลิปครับ');
  }
  if (!res.ok) throw new Error(data.error || 'ไม่สามารถโหลดข้อมูลคลิปได้');
  return data as CinemaResolveResponse;
}

function buildTypedAiError(res: Response, data: any, wasByok: boolean, fallbackMsg: string) {
  const err: any = new Error(data?.error || fallbackMsg);
  err.status = res.status;
  err.insufficientCredits = Boolean(data?.insufficientCredits || res.status === 402);
  err.byokInvalidKey = Boolean(data?.byokInvalidKey);
  err.byokDailyExhausted = Boolean(data?.byokDailyExhausted);
  err.authRequired = Boolean(data?.authRequired || (res.status === 401 && !data?.byokInvalidKey));
  err.byokRequired = Boolean(data?.byokRequired || res.status === 403);
  err.byokQuotaExhausted = Boolean(data?.byokQuotaExhausted || (wasByok && res.status === 429));
  err.serviceUnavailable = Boolean(data?.serviceUnavailable || res.status === 503 || res.status === 504);
  return err;
}

export async function translateCinemaChunk(params: {
  videoKey: string;
  videoId?: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  totalChunks: number;
  chunkIndex: number;
  packIndex?: number;
  packMode?: boolean;
  rawLines: CinemaRawCaptionLine[];
  sourceMethod: CinemaChunkSourceMethod;
  useByokQuota: boolean;
  skipGlobalCache?: boolean;
}): Promise<{
  cached: boolean;
  lines?: CinemaLine[];
  keyExpressions?: CinemaChunkData['keyExpressions'];
  chunk: CinemaChunkData;
  updatedChunks?: Record<number, CinemaChunkData>;
  manifestEntry?: CinemaCacheManifestEntry;
  usedByok?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const byokKey = params.useByokQuota ? getStoredByokKey() : null;
  const res = await fetch('/api/cinema/translate-chunk', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      ...params,
      byokKey: byokKey || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw buildTypedAiError(res, data, params.useByokQuota, 'ไม่สามารถแปลชุดซับนี้ได้');
  }
  if (data.subscription) applyServerSubscriptionSnapshot(data.subscription);
  if (data.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
  return data;
}

export async function transcribeCinemaAudioChunk(params: {
  audioBase64: string;
  mimeType: string;
  chunkIndex: number;
  chunkStartSec: number;
  chunkDurationSec: number;
  language: CinemaLanguage;
  languageLabel?: string;
  title: string;
  useByokQuota: boolean;
}): Promise<{
  chunk: CinemaChunkData;
  usedByok?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const byokKey = params.useByokQuota ? getStoredByokKey() : null;
  const res = await fetch('/api/cinema/transcribe-chunk', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      ...params,
      byokKey: byokKey || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw buildTypedAiError(res, data, params.useByokQuota, 'ไม่สามารถถอดเสียงวิดีโอช่วงนี้ได้');
  }
  if (data.subscription) applyServerSubscriptionSnapshot(data.subscription);
  if (data.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
  return data;
}

export async function transcribeCinemaYouTubeChunk(params: {
  videoKey: string;
  videoId: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  totalChunks: number;
  chunkIndex: number;
  paidWithCredits?: boolean;
}): Promise<{
  cached: boolean;
  chunk: CinemaChunkData;
  manifestEntry?: CinemaCacheManifestEntry;
  usedByok?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const paidWithCredits = Boolean(params.paidWithCredits);
  const byokKey = paidWithCredits ? null : getStoredByokKey();
  const res = await fetch('/api/cinema/transcribe-youtube-chunk', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      ...params,
      paidWithCredits,
      byokKey: byokKey || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !data?.byokInvalidKey) {
    openLoginModal();
  }
  if (!res.ok) {
    throw buildTypedAiError(
      res,
      data,
      !paidWithCredits,
      'ไม่สามารถให้ AI ถอดบทพูดจากลิงก์ YouTube ช่วงนี้ได้'
    );
  }
  if (data.subscription) applyServerSubscriptionSnapshot(data.subscription);
  if (data.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
  return data;
}

export async function explainCinemaWord(params: {
  word: string;
  lineText: string;
  language: CinemaLanguage;
  title?: string;
  paidWithCredits?: boolean;
}): Promise<CinemaWordExplainResult> {
  const paidWithCredits = Boolean(params.paidWithCredits);
  const byokKey = paidWithCredits ? null : getStoredByokKey();
  const res = await fetch('/api/cinema/explain-word', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      word: params.word,
      lineText: params.lineText,
      language: params.language,
      title: params.title,
      byokKey: byokKey || undefined,
      paidWithCredits,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw buildTypedAiError(res, data, !paidWithCredits, 'ไม่สามารถอธิบายคำศัพท์นี้ได้');
  }
  if (data.subscription) applyServerSubscriptionSnapshot(data.subscription);
  if (data.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
  return data as CinemaWordExplainResult;
}

const LOCAL_MP4_SUMMARY_PREFIX = 'cinema_mp4_summary_v1_';

export function loadLocalMp4ClipSummary(videoKey: string): CinemaClipSummary | null {
  if (typeof window === 'undefined' || !videoKey) return null;
  try {
    const raw = localStorage.getItem(`${LOCAL_MP4_SUMMARY_PREFIX}${videoKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CinemaClipSummary;
    if (parsed?.summaryTh && parsed?.summaryTargetLang) return parsed;
  } catch {}
  return null;
}

export function saveLocalMp4ClipSummary(videoKey: string, summary: CinemaClipSummary): void {
  if (typeof window === 'undefined' || !videoKey) return;
  try {
    localStorage.setItem(`${LOCAL_MP4_SUMMARY_PREFIX}${videoKey}`, JSON.stringify(summary));
  } catch {}
}

export async function summarizeCinemaClip(params: {
  videoKey: string;
  videoId?: string;
  title: string;
  channel?: string;
  language: CinemaLanguage;
  durationSec?: number;
  lines: Array<{ startSec: number; text: string; speaker?: string }>;
  paidWithCredits?: boolean;
  skipGlobalCache?: boolean;
}): Promise<{
  cached: boolean;
  summary: CinemaClipSummary;
  usedByok?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const paidWithCredits = Boolean(params.paidWithCredits);
  const byokKey = paidWithCredits ? null : getStoredByokKey();
  const res = await fetch('/api/cinema/summarize-clip', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      videoKey: params.videoKey,
      videoId: params.videoId,
      title: params.title,
      channel: params.channel,
      language: params.language,
      durationSec: params.durationSec,
      lines: params.lines,
      skipGlobalCache: params.skipGlobalCache,
      paidWithCredits,
      byokKey: byokKey || undefined,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !data?.byokInvalidKey) {
    openLoginModal();
  }
  if (!res.ok) {
    throw buildTypedAiError(res, data, !paidWithCredits, 'ไม่สามารถสรุปเนื้อหาคลิปนี้ได้');
  }
  if (data.subscription) applyServerSubscriptionSnapshot(data.subscription);
  if (data.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
  return data;
}

// =========================================================================
// Community Index, History, Favorites & Quote Bookmarks
// =========================================================================

export async function loadCinemaCommunityClips(): Promise<CinemaCacheManifestEntry[]> {
  if (!db) return [];
  try {
    const q = query(
      collection(db, 'cinema_community'),
      orderBy('updatedAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    const items: CinemaCacheManifestEntry[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data() as any;
      if (d?.isPublic && d?.videoId && Array.isArray(d?.cachedChunkIndices) && d.cachedChunkIndices.length > 0) {
        const total = Math.max(1, Number(d.totalChunks) || 1);
        items.push({
          videoKey: docSnap.id,
          videoId: d.videoId,
          status: d.cachedChunkIndices.length >= total ? 'complete' : 'partial',
          cachedChunkIndices: d.cachedChunkIndices,
          totalChunks: total,
          durationSec: Number(d.durationSec) || 300,
          language: String(d.language || 'en'),
          languageLabel: d.languageLabel,
          category: (d.category || 'shorts') as CinemaCategory,
          title: d.title,
          channel: d.channel,
          thumbnailUrl: d.thumbnailUrl,
          playCount: Number(d.playCount) || 1,
          updatedAt: Number(d.updatedAt) || Date.now(),
        });
      }
    });
    return items;
  } catch {
    return [];
  }
}

export async function loadCinemaHistory(): Promise<CinemaHistoryItem[]> {
  const uid = auth.currentUser?.uid;
  if (!uid || !db) {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || '[]');
    } catch {
      return [];
    }
  }
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'cinema_history'), orderBy('lastWatchedAt', 'desc'), limit(40))
    );
    const items: CinemaHistoryItem[] = [];
    snap.forEach((d) => items.push(d.data() as CinemaHistoryItem));
    return items;
  } catch {
    return [];
  }
}

export async function recordCinemaHistory(item: CinemaHistoryItem): Promise<void> {
  const uid = auth.currentUser?.uid;
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    const prev: CinemaHistoryItem[] = raw ? JSON.parse(raw) : [];
    const next = [item, ...prev.filter((x) => x.videoKey !== item.videoKey)].slice(0, 40);
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
  } catch {}

  if (!uid || !db) return;
  try {
    const payload: Record<string, any> = {
      videoKey: item.videoKey.slice(0, 128),
      sourceType: item.sourceType,
      title: item.title.slice(0, 200),
      channel: item.channel.slice(0, 160),
      language: item.language.slice(0, 12),
      category: item.category,
      thumbnailUrl: (item.thumbnailUrl || '').slice(0, 400),
      durationSec: Math.min(21600, Math.max(0, Math.round(item.durationSec || 0))),
      resumeTimeSec: Math.min(21600, Math.max(0, Math.round(item.resumeTimeSec || 0))),
      lastWatchedAt: Date.now(),
      watchCount: Math.max(1, item.watchCount || 1),
    };
    if (item.videoId) payload.videoId = item.videoId.slice(0, 32);
    if (item.curatedId) payload.curatedId = item.curatedId.slice(0, 64);
    if (item.languageLabel) payload.languageLabel = item.languageLabel.slice(0, 40);

    await setDoc(doc(db, 'users', uid, 'cinema_history', item.videoKey), payload, { merge: true });
  } catch {}
}

export async function loadCinemaFavorites(): Promise<CinemaFavorite[]> {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_FAVORITES_KEY) || '[]');
  } catch {
    return [];
  }
}

export async function toggleCinemaFavorite(
  fav: CinemaFavorite,
  currentlyFav: boolean
): Promise<boolean> {
  try {
    const prev = await loadCinemaFavorites();
    const next = currentlyFav
      ? prev.filter((x) => x.videoKey !== fav.videoKey)
      : [fav, ...prev.filter((x) => x.videoKey !== fav.videoKey)].slice(0, 60);
    localStorage.setItem(LOCAL_FAVORITES_KEY, JSON.stringify(next));
    return !currentlyFav;
  } catch {
    return !currentlyFav;
  }
}

export async function loadCinemaBookmarks(): Promise<CinemaBookmark[]> {
  const uid = auth.currentUser?.uid;
  if (!uid || !db) {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_BOOKMARKS_KEY) || '[]');
    } catch {
      return [];
    }
  }
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'cinema_bookmarks'), orderBy('createdAt', 'desc'), limit(80))
    );
    const items: CinemaBookmark[] = [];
    snap.forEach((d) => items.push(d.data() as CinemaBookmark));
    return items;
  } catch {
    return [];
  }
}

export async function saveCinemaBookmark(bm: CinemaBookmark): Promise<void> {
  const uid = auth.currentUser?.uid;
  try {
    const raw = localStorage.getItem(LOCAL_BOOKMARKS_KEY);
    const prev: CinemaBookmark[] = raw ? JSON.parse(raw) : [];
    const next = [bm, ...prev.filter((x) => x.id !== bm.id)].slice(0, 80);
    localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(next));
  } catch {}

  if (!uid || !db) return;
  try {
    const payload: Record<string, any> = {
      id: bm.id.slice(0, 128),
      videoKey: bm.videoKey.slice(0, 128),
      title: bm.title.slice(0, 200),
      language: bm.language.slice(0, 12),
      startSec: Math.max(0, Number(bm.startSec) || 0),
      endSec: Math.max(0, Number(bm.endSec) || 0),
      text: bm.text.slice(0, 400),
      thaiTranslation: bm.thaiTranslation.slice(0, 500),
      createdAt: bm.createdAt || Date.now(),
    };
    if (bm.videoId) payload.videoId = bm.videoId.slice(0, 32);
    if (bm.speaker) payload.speaker = bm.speaker.slice(0, 40);
    if (bm.reading) payload.reading = bm.reading.slice(0, 420);
    if (bm.slangNote) payload.slangNote = bm.slangNote.slice(0, 260);

    await setDoc(doc(db, 'users', uid, 'cinema_bookmarks', bm.id), payload, { merge: true });
  } catch {}
}

export async function deleteCinemaBookmark(bookmarkId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  try {
    const raw = localStorage.getItem(LOCAL_BOOKMARKS_KEY);
    const prev: CinemaBookmark[] = raw ? JSON.parse(raw) : [];
    localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(prev.filter((x) => x.id !== bookmarkId)));
  } catch {}

  if (!uid || !db) return;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cinema_bookmarks', bookmarkId));
  } catch {}
}
