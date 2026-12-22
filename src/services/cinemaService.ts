import {
  collection,
  deleteDoc,
  doc,
  getDoc,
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
  CinemaUserOverride,
  CinemaWordExplainResult,
} from '../types/cinema';
import { applyServerByokUsageSnapshot, getStoredByokKey } from './byokService';
import { applyServerSubscriptionSnapshot } from './subscriptionService';
import { getFirebaseAuthHeaders, openLoginModal } from './authHeaders';

const LOCAL_HISTORY_KEY = 'cinema_history_v1';
const LOCAL_FAVORITES_KEY = 'cinema_favorites_v1';
const LOCAL_BOOKMARKS_KEY = 'cinema_bookmarks_v1';
const CINEMA_OVERRIDE_LOCAL_PREFIX = 'cinema_user_override_v1_';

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
  languageLabel?: string;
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
  videoKey?: string;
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
      videoKey: params.videoKey,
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

export async function saveCinemaEditedChunks(params: {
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
  chunks: CinemaChunkData[];
  translatedLineCount: number;
  totalLineCount: number;
  isAllTranslated: boolean;
}): Promise<{ ok: boolean; manifestEntry?: CinemaCacheManifestEntry; error?: string }> {
  try {
    const res = await fetch('/api/cinema/save-chunks', {
      method: 'POST',
      headers: await getFirebaseAuthHeaders(),
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'ไม่สามารถบันทึกบทพูดลงระบบได้' };
    }
    return { ok: true, manifestEntry: data?.manifestEntry };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้' };
  }
}

export async function publishCinemaToCommunity(params: {
  videoKey: string;
  videoId: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  totalChunks: number;
  chunks: CinemaChunkData[];
}): Promise<{
  ok: boolean;
  manifestEntry?: CinemaCacheManifestEntry;
  createdByUid?: string;
  error?: string;
}> {
  try {
    const sanitizedChunks = params.chunks.map((c) => sanitizeCinemaChunkForStorage(c));
    const res = await fetch('/api/cinema/community/publish', {
      method: 'POST',
      headers: await getFirebaseAuthHeaders(),
      body: JSON.stringify({
        ...params,
        chunks: sanitizedChunks,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      openLoginModal();
      return { ok: false, error: data?.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนแชร์คลิปลงชุมชนครับ' };
    }
    if (!res.ok) {
      return { ok: false, error: data?.error || 'ไม่สามารถแชร์คลิปลงชุมชนได้' };
    }
    return {
      ok: true,
      manifestEntry: data?.manifestEntry,
      createdByUid: data?.createdByUid,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้' };
  }
}

export async function mergeCinemaAiTranslationsToCommunity(params: {
  videoKey: string;
  translations: Array<{
    chunkIndex: number;
    originalText: string;
    thaiTranslation: string;
    reading?: string;
    pinyin?: string;
    slangNote?: string;
    aiProof: string;
  }>;
}): Promise<{
  ok: boolean;
  addedCount: number;
  skippedExistingCount?: number;
  manifestEntry?: CinemaCacheManifestEntry;
  chunks?: Record<number, CinemaChunkData>;
  error?: string;
}> {
  try {
    const res = await fetch('/api/cinema/community/merge-ai-translations', {
      method: 'POST',
      headers: await getFirebaseAuthHeaders(),
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      openLoginModal();
      return {
        ok: false,
        addedCount: 0,
        error: data?.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนอัปเดตคำแปลลงชุมชนครับ',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        addedCount: 0,
        error: data?.error || 'ไม่สามารถอัปเดตคำแปลลงชุมชนได้',
      };
    }
    return {
      ok: true,
      addedCount: Number(data?.addedCount) || 0,
      skippedExistingCount: Number(data?.skippedExistingCount) || 0,
      manifestEntry: data?.manifestEntry,
      chunks: data?.chunks,
    };
  } catch (err: any) {
    return {
      ok: false,
      addedCount: 0,
      error: err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้',
    };
  }
}

function sanitizeCinemaLineForStorage(line: CinemaLine, idx: number): CinemaLine {
  const clean: CinemaLine = {
    id: String(line.id || `line_${idx}`).slice(0, 64),
    index: idx,
    startSec: Number.isFinite(Number(line.startSec))
      ? Math.max(0, Math.round(Number(line.startSec) * 100) / 100)
      : 0,
    endSec: Number.isFinite(Number(line.endSec))
      ? Math.max(0, Math.round(Number(line.endSec) * 100) / 100)
      : 0,
    text: String(line.text || '').slice(0, 500),
    thaiTranslation: String(line.thaiTranslation || '').slice(0, 600),
  };
  if (line.speaker) clean.speaker = String(line.speaker).slice(0, 48);
  if (line.reading) clean.reading = String(line.reading).slice(0, 450);
  if (line.pinyin) clean.pinyin = String(line.pinyin).slice(0, 450);
  if (line.slangNote) clean.slangNote = String(line.slangNote).slice(0, 300);
  if (line.aiProof) clean.aiProof = String(line.aiProof).slice(0, 128);
  if (Array.isArray(line.words) && line.words.length > 0) {
    const words = line.words.slice(0, 80).map((w) => ({
      text: String(w.text || '').slice(0, 60),
      startSec: Number.isFinite(Number(w.startSec))
        ? Math.min(21600, Math.max(-1, Math.round(Number(w.startSec) * 100) / 100))
        : -1,
      endSec: Number.isFinite(Number(w.endSec))
        ? Math.min(21600, Math.max(-1, Math.round(Number(w.endSec) * 100) / 100))
        : -1,
    }));
    if (words.some((w) => w.startSec >= 0)) clean.words = words;
  }
  return clean;
}

function sanitizeCinemaChunkForStorage(chunk: CinemaChunkData): CinemaChunkData {
  const now = Date.now();
  const clean: CinemaChunkData = {
    chunkIndex: Math.max(0, Math.floor(Number(chunk.chunkIndex) || 0)),
    startSec: Math.max(0, Number(chunk.startSec) || 0),
    endSec: Math.max(0, Number(chunk.endSec) || 0),
    lines: (chunk.lines || []).slice(0, 350).map((l, idx) => sanitizeCinemaLineForStorage(l, idx)),
    keyExpressions: (chunk.keyExpressions || []).slice(0, 12),
    sourceMethod: chunk.sourceMethod || 'script_paste',
    cachedAt: Number(chunk.cachedAt) || now,
    updatedAt: Number(chunk.updatedAt) || now,
  };
  if (chunk.createdByUid) clean.createdByUid = String(chunk.createdByUid).slice(0, 128);
  return clean;
}

// =========================================================================
// Strictly Per-Account Cloud Personal Overrides for Language Cinema
// (/users/{uid}/cinema_overrides/{videoKey} + localStorage fallback)
// =========================================================================

export async function loadPersonalCinemaOverride(
  videoKey: string
): Promise<CinemaUserOverride | null> {
  if (!videoKey || videoKey.startsWith('mp4_')) return null;

  let localOverride: CinemaUserOverride | null = null;
  try {
    const raw = localStorage.getItem(`${CINEMA_OVERRIDE_LOCAL_PREFIX}${videoKey}`);
    if (raw) localOverride = JSON.parse(raw) as CinemaUserOverride;
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return localOverride;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'cinema_overrides', videoKey));
    if (snap.exists()) {
      const cloudData = snap.data() as CinemaUserOverride;
      try {
        localStorage.setItem(`${CINEMA_OVERRIDE_LOCAL_PREFIX}${videoKey}`, JSON.stringify(cloudData));
      } catch {}
      return cloudData;
    }
  } catch (err) {
    console.warn('[Cinema] Personal override load skipped:', err);
  }

  return localOverride;
}

export async function savePersonalCinemaOverride(params: {
  videoKey: string;
  videoId?: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl?: string;
  durationSec: number;
  totalChunks: number;
  chunks: Record<number, CinemaChunkData>;
  syncOffsetSec?: number;
}): Promise<boolean> {
  if (!params.videoKey || params.videoKey.startsWith('mp4_')) return false;

  const uid = auth.currentUser?.uid;
  const now = Date.now();
  const cleanChunks: Record<number, CinemaChunkData> = {};
  for (const [k, chunk] of Object.entries(params.chunks || {})) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || !chunk) continue;
    cleanChunks[idx] = sanitizeCinemaChunkForStorage({ ...chunk, chunkIndex: idx });
  }

  const payload: CinemaUserOverride = {
    videoKey: params.videoKey.slice(0, 128),
    title: params.title.slice(0, 200),
    channel: params.channel.slice(0, 160),
    language: params.language,
    category: params.category,
    durationSec: Math.min(21600, Math.max(0, Math.round(params.durationSec || 0))),
    totalChunks: Math.max(1, Math.min(200, Math.round(params.totalChunks || 1))),
    chunks: cleanChunks,
    updatedAt: now,
  };
  if (params.videoId) payload.videoId = params.videoId.slice(0, 32);
  if (params.curatedId) payload.curatedId = params.curatedId.slice(0, 64);
  if (params.languageLabel) payload.languageLabel = params.languageLabel.slice(0, 40);
  if (params.thumbnailUrl) payload.thumbnailUrl = params.thumbnailUrl.slice(0, 400);
  if (typeof params.syncOffsetSec === 'number' && Number.isFinite(params.syncOffsetSec)) {
    payload.syncOffsetSec = Math.max(-60, Math.min(60, Math.round(params.syncOffsetSec * 10) / 10));
  }
  if (uid) payload.createdByUid = uid;

  try {
    localStorage.setItem(`${CINEMA_OVERRIDE_LOCAL_PREFIX}${params.videoKey}`, JSON.stringify(payload));
  } catch {}

  if (!uid || !db) return true;

  try {
    await setDoc(doc(db, 'users', uid, 'cinema_overrides', params.videoKey), payload, { merge: true });
    return true;
  } catch (err) {
    console.warn('[Cinema] Personal override Firestore save failed:', err);
    return false;
  }
}

export async function deletePersonalCinemaOverride(videoKey: string): Promise<boolean> {
  if (!videoKey) return false;
  try {
    localStorage.removeItem(`${CINEMA_OVERRIDE_LOCAL_PREFIX}${videoKey}`);
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return true;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cinema_overrides', videoKey));
    return true;
  } catch (err) {
    console.warn('[Cinema] Personal override delete failed:', err);
    return false;
  }
}

export function mergeCinemaChunksWithPersonalOverride(
  baseChunks: Record<number, CinemaChunkData>,
  override: CinemaUserOverride | null
): Record<number, CinemaChunkData> {
  if (!override || !override.chunks || Object.keys(override.chunks).length === 0) {
    return baseChunks;
  }

  // Index translated lines from authoritative Community baseChunks by normalized text
  const baseTranslatedByNorm = new Map<string, CinemaLine>();
  for (const chunk of Object.values(baseChunks || {})) {
    for (const line of chunk?.lines || []) {
      const norm = String(line?.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (norm && String(line?.thaiTranslation || '').trim() && !baseTranslatedByNorm.has(norm)) {
        baseTranslatedByNorm.set(norm, line);
      }
    }
  }

  const merged: Record<number, CinemaChunkData> = { ...baseChunks };
  for (const [k, rawChunk] of Object.entries(override.chunks)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || !rawChunk) continue;
    const mergedLines = (rawChunk.lines || []).map((line) => {
      if (String(line?.thaiTranslation || '').trim()) return line;
      const norm = String(line?.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const baseMatch = norm ? baseTranslatedByNorm.get(norm) : undefined;
      if (!baseMatch) return line;
      return {
        ...line,
        thaiTranslation: baseMatch.thaiTranslation || '',
        reading: line.reading || baseMatch.reading,
        pinyin: line.pinyin || baseMatch.pinyin,
        slangNote: line.slangNote || baseMatch.slangNote,
      };
    });
    merged[idx] = {
      ...rawChunk,
      chunkIndex: idx,
      lines: mergedLines,
    };
  }
  return merged;
}

export async function deleteCinemaCommunityClip(
  videoKey: string
): Promise<{ ok: boolean; error?: string }> {
  if (!videoKey) return { ok: false, error: 'ไม่พบรหัสคลิป' };
  try {
    const res = await fetch(`/api/cinema/community/${encodeURIComponent(videoKey)}`, {
      method: 'DELETE',
      headers: await getFirebaseAuthHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      return { ok: true };
    }
    // Fallback direct Firestore delete if server has no Admin SDK configured (rules enforce admin/creator)
    if (res.status >= 500 && db && auth.currentUser) {
      try {
        await deleteDoc(doc(db, 'cinema_community', videoKey));
        return { ok: true };
      } catch {}
    }
    return {
      ok: false,
      error: data?.error || 'ไม่สามารถลบคลิปออกจากหน้าชุมชนได้',
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'เกิดข้อผิดพลาดในการลบคลิป' };
  }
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
      const chunkIndices = Array.isArray(d?.cachedChunkIndices) ? d.cachedChunkIndices : [];
      const totalLineCount = Number(d?.totalLineCount) || 0;
      if (d?.isPublic && d?.videoId && (chunkIndices.length > 0 || totalLineCount > 0)) {
        const total = Math.max(1, Number(d.totalChunks) || 1);
        const translatedLineCount = Number(d.translatedLineCount) || 0;
        const isComplete =
          d.cacheStatus === 'complete' ||
          (totalLineCount > 0 && translatedLineCount >= totalLineCount);
        const status: 'complete' | 'partial' | 'uncached' = isComplete
          ? 'complete'
          : translatedLineCount > 0 || d.cacheStatus === 'partial'
          ? 'partial'
          : 'uncached';
        items.push({
          videoKey: docSnap.id,
          videoId: d.videoId,
          status,
          cachedChunkIndices: chunkIndices,
          totalChunks: total,
          translatedLineCount,
          totalLineCount: totalLineCount || undefined,
          durationSec: Number(d.durationSec) || 300,
          language: String(d.language || 'en'),
          languageLabel: d.languageLabel,
          category: (d.category || 'shorts') as CinemaCategory,
          title: d.title,
          channel: d.channel,
          thumbnailUrl: d.thumbnailUrl,
          playCount: Number(d.playCount) || 1,
          updatedAt: Number(d.updatedAt) || Date.now(),
          createdByUid: typeof d.createdByUid === 'string' ? d.createdByUid : undefined,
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

/**
 * Remove a clip ONLY from the user's watch history list (localStorage + Firestore cinema_history).
 * Strictly preserves all global/community caches, personal cloud cinema_overrides, and local MP4 synced/translated chunks
 * so re-opening the same clip later restores all previous translation and sync work automatically.
 */
export async function deleteCinemaHistoryItem(videoKey: string): Promise<boolean> {
  if (!videoKey) return false;
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    if (raw) {
      const prev: CinemaHistoryItem[] = JSON.parse(raw);
      const next = prev.filter((x) => x.videoKey !== videoKey);
      localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
    }
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return true;
  try {
    await deleteDoc(doc(db, 'users', uid, 'cinema_history', videoKey));
    return true;
  } catch (err) {
    console.warn('[Cinema] Delete history item failed:', err);
    return false;
  }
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
