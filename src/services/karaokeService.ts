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
  where,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  CommunityKaraokeSong,
  KaraokeCacheManifestEntry,
  KaraokeFavorite,
  KaraokeHistoryItem,
  KaraokeLanguage,
  KaraokeLine,
  KaraokeSongData,
  KaraokeUserOverride,
  LrcCandidate,
  WordExplainResult,
  YouTubeSearchResult,
} from '../types/karaoke';
import {
  checkSongCommunityEligibility,
  getKaraokeLanguageMeta,
  hasSongWordSync,
  normalizeKaraokeLanguage,
} from '../utils/karaokeUtils';
import { applyServerByokUsageSnapshot, getStoredByokKey } from './byokService';
import { applyServerSubscriptionSnapshot } from './subscriptionService';
import { getFirebaseAuthHeaders, openLoginModal } from './authHeaders';

const OFFSET_LOCAL_PREFIX = 'karaoke_sync_offset_v1_';
const OVERRIDE_LOCAL_PREFIX = 'karaoke_user_override_v1_';
const CACHED_KEYS_LOCAL = 'karaoke_known_cached_keys_v2';

export function makeClientSongCacheKey(params: { curatedId?: string; videoId?: string }): string {
  if (params.curatedId && /^[a-zA-Z0-9_-]+$/.test(params.curatedId)) {
    return `curated_v2_${params.curatedId}`;
  }
  if (params.videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(params.videoId)) {
    return `yt_${params.videoId}`;
  }
  return `yt_${Date.now()}`;
}

function rememberCachedKeyLocally(songKey: string) {
  try {
    const raw = localStorage.getItem(CACHED_KEYS_LOCAL);
    const set = new Set<string>(raw ? JSON.parse(raw) : []);
    set.add(songKey);
    localStorage.setItem(CACHED_KEYS_LOCAL, JSON.stringify(Array.from(set).slice(-300)));
  } catch {}
}

export function getLocalKnownCachedKeys(): Set<string> {
  try {
    const raw = localStorage.getItem(CACHED_KEYS_LOCAL);
    return new Set<string>(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set<string>();
  }
}

function sanitizeLineForFirestore(line: KaraokeLine, idx: number): KaraokeLine {
  const clean: KaraokeLine = {
    index: idx,
    timeSec: Number.isFinite(Number(line.timeSec)) ? Math.round(Number(line.timeSec) * 100) / 100 : -1,
    endSec: Number.isFinite(Number(line.endSec)) ? Math.round(Number(line.endSec) * 100) / 100 : -1,
    text: String(line.text || '').slice(0, 400),
    thaiTranslation: String(line.thaiTranslation || '').slice(0, 500),
  };
  if (line.reading) clean.reading = String(line.reading).slice(0, 400);
  if (line.pinyin) clean.pinyin = String(line.pinyin).slice(0, 400);
  if (Array.isArray(line.words) && line.words.length > 0) {
    const sanitizedWords = line.words.slice(0, 80).map((w) => ({
      text: String(w.text || '').slice(0, 60),
      startSec: Number.isFinite(Number(w.startSec))
        ? Math.min(3600, Math.max(-1, Math.round(Number(w.startSec) * 100) / 100))
        : -1,
      endSec: Number.isFinite(Number(w.endSec))
        ? Math.min(3600, Math.max(-1, Math.round(Number(w.endSec) * 100) / 100))
        : -1,
    }));
    if (sanitizedWords.some((w) => w.startSec >= 0)) {
      clean.words = sanitizedWords;
    }
  }
  return clean;
}

// =========================================================================
// Global Shared Song Cache & Community Index
// =========================================================================

/**
 * Fetch cached song directly from Firestore Global Song Cache (/karaoke_songs/{songKey})
 */
export async function getGlobalCachedSong(songKey: string): Promise<KaraokeSongData | null> {
  if (!db || !songKey) return null;
  try {
    const songRef = doc(db, 'karaoke_songs', songKey);
    const snap = await getDoc(songRef);
    if (snap.exists()) {
      const data = snap.data() as KaraokeSongData;
      if (data?.videoId && Array.isArray(data.lines) && data.lines.length > 0) {
        rememberCachedKeyLocally(songKey);
        const eligibility = checkSongCommunityEligibility(data);
        let isPublishedToCommunity = Boolean(data.isPublishedToCommunity);
        // For legacy community songs saved before isPublishedToCommunity existed on /karaoke_songs,
        // verify whether the song is already live in /karaoke_community_index.
        if (!data.curatedId && !isPublishedToCommunity) {
          try {
            const commSnap = await getDoc(doc(db, 'karaoke_community_index', songKey));
            if (commSnap.exists() && commSnap.data()?.isPublic === true) {
              isPublishedToCommunity = true;
            }
          } catch {
            // Non-critical lookup
          }
        }
        return {
          ...data,
          hasWordSync: Boolean(data.hasWordSync || hasSongWordSync(data.lines)),
          hasTranslation: eligibility.hasTranslation,
          hasReading: eligibility.hasReading,
          isPublishedToCommunity,
        };
      }
    }
  } catch (err) {
    console.warn('[Karaoke] Global cache read skipped:', err);
  }
  return null;
}

/**
 * Save translated song into Firestore Global Song Cache (/karaoke_songs/{songKey})
 * Only publishes to /karaoke_community_index when explicitly allowed AND song has both Thai translation + reading.
 */
export async function saveGlobalCachedSong(
  song: KaraokeSongData,
  options?: { publishToCommunity?: boolean }
): Promise<{ ok: boolean; publishedToCommunity: boolean; error?: string }> {
  rememberCachedKeyLocally(song.songKey);
  if (!db || !auth.currentUser) {
    return { ok: false, publishedToCommunity: false, error: 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนบันทึกข้อมูล' };
  }

  const eligibility = checkSongCommunityEligibility(song);
  const safeLang = normalizeKaraokeLanguage(song.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, song.languageLabel);
  const wantCommunity = options?.publishToCommunity !== false && !song.curatedId;

  try {
    const songRef = doc(db, 'karaoke_songs', song.songKey);
    const existingSnap = await getDoc(songRef);
    const existingData = existingSnap.exists() ? (existingSnap.data() as KaraokeSongData) : null;
    const now = Date.now();

    const payload: Record<string, any> = {
      songKey: song.songKey,
      videoId: song.videoId,
      alternativeVideoIds: (song.alternativeVideoIds || []).slice(0, 5),
      title: song.title.slice(0, 200),
      artist: song.artist.slice(0, 200),
      language: safeLang,
      languageLabel: langMeta.labelTh.slice(0, 40),
      thumbnailUrl: (song.thumbnailUrl || `https://i.ytimg.com/vi/${song.videoId}/hqdefault.jpg`).slice(0, 400),
      durationSec: Math.min(3600, Math.max(0, Number(song.durationSec) || 240)),
      isSynced: Boolean(song.isSynced),
      hasWordSync: hasSongWordSync(song.lines),
      lrcSource: song.lrcSource || 'lrclib',
      hasTranslation: eligibility.hasTranslation,
      hasReading: eligibility.hasReading,
      isPublishedToCommunity: Boolean(wantCommunity && eligibility.canPublishToCommunity),
      lines: (song.lines || []).slice(0, 180).map((l, idx) => sanitizeLineForFirestore(l, idx)),
      vocabDeck: (song.vocabDeck || []).slice(0, 12),
      cachedAt: existingData?.cachedAt || song.cachedAt || now,
      updatedAt: now,
      createdByUid: existingData?.createdByUid || song.createdByUid || auth.currentUser.uid,
    };
    if (song.curatedId) payload.curatedId = song.curatedId;
    if (song.difficulty) payload.difficulty = song.difficulty;

    await setDoc(songRef, payload, { merge: true });

    let publishedToCommunity = false;
    if (wantCommunity && eligibility.canPublishToCommunity) {
      const pubRes = await publishToCommunityIndex({
        ...song,
        language: safeLang,
        languageLabel: langMeta.labelTh,
        hasTranslation: eligibility.hasTranslation,
        hasReading: eligibility.hasReading,
        createdByUid: payload.createdByUid,
      });
      publishedToCommunity = pubRes.ok;
    }

    return { ok: true, publishedToCommunity };
  } catch (err: any) {
    console.warn('[Karaoke] Global cache Firestore write skipped:', err);
    return {
      ok: false,
      publishedToCommunity: false,
      error: err?.message || 'ไม่สามารถบันทึกเพลงลงคลังกลางได้ (อาจไม่มีสิทธิ์แก้ไขเพลงของผู้อื่น)',
    };
  }
}

/**
 * Explicitly publish or update a creator's song in the public Community Library.
 * RULE:
 * - Song MUST have >= 1 meaningful lyric line (translation is OPTIONAL; other users can later contribute AI translations).
 * - Only the original creator (or admin) can create/update the community version's text/timing.
 */
export async function publishToCommunityIndex(
  song: KaraokeSongData
): Promise<{ ok: boolean; error?: string }> {
  if (!db || !auth.currentUser) {
    return { ok: false, error: 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนแชร์เพลงลงคลังชุมชนครับ' };
  }
  if (song.curatedId) {
    return { ok: false, error: 'เพลงแนะนำอยู่ในคลังหลักของระบบแล้ว' };
  }

  const eligibility = checkSongCommunityEligibility(song);
  if (!eligibility.canPublishToCommunity) {
    return {
      ok: false,
      error: 'ก่อนแชร์เพลงลงชุมชน ต้องมีเนื้อร้องอย่างน้อย 1 ท่อนก่อนนะครับ',
    };
  }

  const safeLang = normalizeKaraokeLanguage(song.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, song.languageLabel);

  try {
    // 1. Ensure /karaoke_songs/{songKey} is updated with latest creator lines/timing/translations
    const songRef = doc(db, 'karaoke_songs', song.songKey);
    const existingSongSnap = await getDoc(songRef);
    const existingSong = existingSongSnap.exists() ? (existingSongSnap.data() as KaraokeSongData) : null;
    const now = Date.now();

    const songHasWordSync = hasSongWordSync(song.lines);
    const songPayload: Record<string, any> = {
      songKey: song.songKey,
      videoId: song.videoId,
      alternativeVideoIds: (song.alternativeVideoIds || []).slice(0, 5),
      title: song.title.slice(0, 200),
      artist: song.artist.slice(0, 200),
      language: safeLang,
      languageLabel: langMeta.labelTh.slice(0, 40),
      thumbnailUrl: (song.thumbnailUrl || `https://i.ytimg.com/vi/${song.videoId}/hqdefault.jpg`).slice(0, 400),
      durationSec: Math.min(3600, Math.max(0, Number(song.durationSec) || 240)),
      isSynced: Boolean(song.isSynced),
      hasWordSync: songHasWordSync,
      lrcSource: song.lrcSource || 'manual',
      hasTranslation: eligibility.hasTranslation,
      hasReading: eligibility.hasReading,
      isPublishedToCommunity: true,
      lines: song.lines.slice(0, 180).map((l, idx) => sanitizeLineForFirestore(l, idx)),
      vocabDeck: (song.vocabDeck || []).slice(0, 12),
      cachedAt: existingSong?.cachedAt || song.cachedAt || now,
      updatedAt: now,
      createdByUid: existingSong?.createdByUid || auth.currentUser.uid,
    };
    if (song.difficulty) songPayload.difficulty = song.difficulty;

    await setDoc(songRef, songPayload, { merge: true });

    // 2. Write /karaoke_community_index/{songKey}
    const indexRef = doc(db, 'karaoke_community_index', song.songKey);
    const existingIdxSnap = await getDoc(indexRef);
    const safeDuration = Math.min(1800, Math.max(0, Number(song.durationSec) || 240));
    const safeLineCount = Math.min(200, song.lines.length);
    const safeVocabCount = Math.min(20, (song.vocabDeck || []).length);

    if (existingIdxSnap.exists()) {
      const prev = existingIdxSnap.data() as CommunityKaraokeSong;
      await setDoc(
        indexRef,
        {
          songKey: prev.songKey,
          videoId: prev.videoId,
          title: song.title.slice(0, 200),
          artist: song.artist.slice(0, 200),
          language: safeLang,
          languageLabel: langMeta.labelTh.slice(0, 40),
          thumbnailUrl: (song.thumbnailUrl || prev.thumbnailUrl || '').slice(0, 400),
          durationSec: prev.durationSec ?? safeDuration,
          lineCount: safeLineCount,
          vocabCount: safeVocabCount,
          isSynced: Boolean(song.isSynced),
          hasWordSync: songHasWordSync,
          hasTranslation: eligibility.hasTranslation,
          hasReading: eligibility.hasReading,
          isPublic: prev.isPublic,
          playCount: prev.playCount || 1,
          addedAt: prev.addedAt || now,
          updatedAt: now,
          createdByUid: prev.createdByUid || auth.currentUser.uid,
        },
        { merge: true }
      );
    } else {
      const indexPayload: CommunityKaraokeSong = {
        songKey: song.songKey,
        videoId: song.videoId,
        title: song.title.slice(0, 200),
        artist: song.artist.slice(0, 200),
        language: safeLang,
        languageLabel: langMeta.labelTh.slice(0, 40),
        thumbnailUrl: (song.thumbnailUrl || `https://i.ytimg.com/vi/${song.videoId}/hqdefault.jpg`).slice(0, 400),
        durationSec: safeDuration,
        lineCount: safeLineCount,
        vocabCount: safeVocabCount,
        isSynced: Boolean(song.isSynced),
        hasWordSync: songHasWordSync,
        hasTranslation: eligibility.hasTranslation,
        hasReading: eligibility.hasReading,
        isPublic: true,
        playCount: 1,
        addedAt: now,
        updatedAt: now,
        createdByUid: auth.currentUser.uid,
      };
      await setDoc(indexRef, indexPayload);
    }

    rememberCachedKeyLocally(song.songKey);
    return { ok: true };
  } catch (err: any) {
    console.warn('[Karaoke] Community index publish failed:', err);
    return {
      ok: false,
      error: 'ไม่สามารถอัปเดตเวอร์ชันชุมชนได้ (เฉพาะผู้นำเข้าเพลงต้นฉบับหรือ Admin เท่านั้นที่แก้เนื้อ/เวลาของชุมชนได้)',
    };
  }
}

/**
 * Load lightweight public Community Karaoke songs (explicit isPublic == true query matching security rules)
 */
export async function loadCommunityKaraokeSongs(): Promise<CommunityKaraokeSong[]> {
  if (!db) return [];
  try {
    const q = query(
      collection(db, 'karaoke_community_index'),
      where('isPublic', '==', true),
      limit(150)
    );
    const snap = await getDocs(q);
    const items = snap.docs
      .map((d) => d.data() as CommunityKaraokeSong)
      .filter((item) => item && item.songKey && item.videoId && item.lineCount >= 1);
    items.forEach((item) => rememberCachedKeyLocally(item.songKey));
    return items.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  } catch (err) {
    console.warn('[Karaoke] Load community songs failed:', err);
    return [];
  }
}

/**
 * Gently increment playCount (+1) on a community song when sung
 */
export async function incrementCommunityPlayCount(songKey: string): Promise<void> {
  if (!db || !auth.currentUser || !songKey || songKey.startsWith('curated_')) return;
  try {
    const ref = doc(db, 'karaoke_community_index', songKey);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const prev = snap.data() as CommunityKaraokeSong;
    await setDoc(
      ref,
      {
        ...prev,
        playCount: (Number(prev.playCount) || 1) + 1,
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  } catch {
    // Non-critical analytics update
  }
}

/**
 * Admin moderation: remove a song from the public Community Library listing
 */
export async function deleteCommunityKaraokeSong(songKey: string): Promise<boolean> {
  if (!db || !auth.currentUser || !songKey) return false;
  try {
    await deleteDoc(doc(db, 'karaoke_community_index', songKey));
    return true;
  } catch (err) {
    console.warn('[Karaoke] Delete community song failed:', err);
    return false;
  }
}

/**
 * Load 3-state cache manifest (complete / partial) from server + local storage
 */
export async function loadKaraokeCacheManifest(): Promise<{
  keys: Set<string>;
  manifest: Record<string, KaraokeCacheManifestEntry>;
}> {
  const keys = getLocalKnownCachedKeys();
  const manifest: Record<string, KaraokeCacheManifestEntry> = {};
  try {
    const res = await fetch('/api/karaoke/cached-keys');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.keys)) {
        data.keys.forEach((k: string) => keys.add(k));
      }
      if (data.manifest && typeof data.manifest === 'object') {
        Object.assign(manifest, data.manifest);
      }
    }
  } catch {}
  return { keys, manifest };
}

/**
 * Load known cached song keys from server memory + local storage + Firestore
 */
export async function loadKnownCachedSongKeys(): Promise<Set<string>> {
  const { keys } = await loadKaraokeCacheManifest();
  return keys;
}

// =========================================================================
// Strictly Per-Account Personal Overrides & Private Free Songs
// (/users/{uid}/karaoke_overrides/{songKey} + LocalStorage guest fallback)
// =========================================================================

export async function loadPersonalKaraokeOverride(songKey: string): Promise<KaraokeUserOverride | null> {
  if (!songKey) return null;

  let localOverride: KaraokeUserOverride | null = null;
  try {
    const raw = localStorage.getItem(`${OVERRIDE_LOCAL_PREFIX}${songKey}`);
    if (raw) localOverride = JSON.parse(raw) as KaraokeUserOverride;
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return localOverride;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'karaoke_overrides', songKey));
    if (snap.exists()) {
      const cloudData = snap.data() as KaraokeUserOverride;
      try {
        localStorage.setItem(`${OVERRIDE_LOCAL_PREFIX}${songKey}`, JSON.stringify(cloudData));
      } catch {}
      return cloudData;
    }
  } catch (err) {
    console.warn('[Karaoke] Personal override load skipped:', err);
  }

  return localOverride;
}

export async function savePersonalKaraokeOverride(
  song: KaraokeSongData,
  options?: { isPrivateSong?: boolean; syncOffsetSec?: number }
): Promise<boolean> {
  if (!song?.songKey || !song?.videoId) return false;

  const safeLang = normalizeKaraokeLanguage(song.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, song.languageLabel);
  const eligibility = checkSongCommunityEligibility(song);
  const now = Date.now();
  const uid = auth.currentUser?.uid;

  const payload: KaraokeUserOverride = {
    songKey: song.songKey,
    videoId: song.videoId,
    title: song.title.slice(0, 200),
    artist: song.artist.slice(0, 200),
    language: safeLang,
    languageLabel: langMeta.labelTh.slice(0, 40),
    thumbnailUrl: (song.thumbnailUrl || `https://i.ytimg.com/vi/${song.videoId}/hqdefault.jpg`).slice(0, 400),
    durationSec: Math.min(3600, Math.max(0, Number(song.durationSec) || 240)),
    isSynced: Boolean(song.isSynced),
    hasWordSync: hasSongWordSync(song.lines),
    lrcSource: song.lrcSource || 'manual',
    hasTranslation: eligibility.hasTranslation,
    hasReading: eligibility.hasReading,
    isPrivateSong: Boolean(options?.isPrivateSong ?? song.isPrivateSong),
    lines: (song.lines || []).slice(0, 200).map((l, idx) => sanitizeLineForFirestore(l, idx)),
    vocabDeck: (song.vocabDeck || []).slice(0, 20),
    createdAt: song.cachedAt || now,
    updatedAt: now,
  };
  if (song.curatedId) payload.curatedId = song.curatedId;
  if (typeof options?.syncOffsetSec === 'number' && Number.isFinite(options.syncOffsetSec)) {
    payload.syncOffsetSec = Math.max(-60, Math.min(60, Math.round(options.syncOffsetSec * 10) / 10));
  }
  if (uid) payload.createdByUid = uid;

  try {
    localStorage.setItem(`${OVERRIDE_LOCAL_PREFIX}${song.songKey}`, JSON.stringify(payload));
  } catch {}

  if (!uid || !db) return true;

  try {
    await setDoc(doc(db, 'users', uid, 'karaoke_overrides', song.songKey), payload, { merge: true });
    return true;
  } catch (err) {
    console.warn('[Karaoke] Personal override Firestore save failed:', err);
    return false;
  }
}

export async function deletePersonalKaraokeOverride(songKey: string): Promise<boolean> {
  if (!songKey) return false;
  try {
    localStorage.removeItem(`${OVERRIDE_LOCAL_PREFIX}${songKey}`);
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return true;
  try {
    await deleteDoc(doc(db, 'users', uid, 'karaoke_overrides', songKey));
    return true;
  } catch (err) {
    console.warn('[Karaoke] Personal override delete failed:', err);
    return false;
  }
}

export async function loadPersonalKaraokeSongs(): Promise<KaraokeUserOverride[]> {
  const uid = auth.currentUser?.uid;
  if (!uid || !db) return [];
  try {
    const q = query(
      collection(db, 'users', uid, 'karaoke_overrides'),
      orderBy('updatedAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as KaraokeUserOverride);
  } catch (err) {
    console.warn('[Karaoke] Load personal overrides failed:', err);
    return [];
  }
}

export function mergeSongWithPersonalOverride(
  baseSong: KaraokeSongData,
  override: KaraokeUserOverride | null
): KaraokeSongData {
  if (!override) return baseSong;
  const mergedLanguage = override.language || baseSong.language;
  const baseLines = Array.isArray(baseSong.lines) ? baseSong.lines : [];
  const overrideLines = Array.isArray(override.lines) ? override.lines : [];

  const countTranslated = (arr: KaraokeLine[]) =>
    arr.filter((l) => String(l?.thaiTranslation || '').trim().length > 0).length;

  // Build quick lookup from baseSong lines by normalized lyric text & index so translations are NEVER lost
  const baseByText = new Map<string, KaraokeLine>();
  for (const bl of baseLines) {
    const key = String(bl?.text || '').trim().toLowerCase();
    if (key && (String(bl?.thaiTranslation || '').trim() || String(bl?.reading || bl?.pinyin || '').trim())) {
      if (!baseByText.has(key)) baseByText.set(key, bl);
    }
  }

  let mergedLines: KaraokeLine[];
  if (overrideLines.length === 0) {
    mergedLines = baseLines;
  } else if (
    (baseSong.updatedAt || 0) > (override.updatedAt || 0) &&
    countTranslated(baseLines) > countTranslated(overrideLines)
  ) {
    // Global cache is newer AND has more translated lines than an older override: preserve override's translations too
    const overrideByText = new Map<string, KaraokeLine>();
    for (const ol of overrideLines) {
      const key = String(ol?.text || '').trim().toLowerCase();
      if (key && (String(ol?.thaiTranslation || '').trim() || String(ol?.reading || ol?.pinyin || '').trim())) {
        if (!overrideByText.has(key)) overrideByText.set(key, ol);
      }
    }
    mergedLines = baseLines.map((bl, idx) => {
      const match =
        (overrideLines[idx] &&
          String(overrideLines[idx].text || '').trim().toLowerCase() ===
            String(bl.text || '').trim().toLowerCase()
          ? overrideLines[idx]
          : null) || overrideByText.get(String(bl.text || '').trim().toLowerCase());
      if (!match) return bl;
      return {
        ...bl,
        thaiTranslation: bl.thaiTranslation?.trim() ? bl.thaiTranslation : match.thaiTranslation || '',
        reading: bl.reading?.trim() ? bl.reading : match.reading,
        pinyin: bl.pinyin?.trim() ? bl.pinyin : match.pinyin,
      };
    });
  } else {
    // Use override lines, backfilling any missing translation/reading from baseSong so nothing ever disappears
    mergedLines = overrideLines.map((ol, idx) => {
      const match =
        (baseLines[idx] &&
          String(baseLines[idx].text || '').trim().toLowerCase() ===
            String(ol.text || '').trim().toLowerCase()
          ? baseLines[idx]
          : null) || baseByText.get(String(ol.text || '').trim().toLowerCase());
      if (!match) return ol;
      return {
        ...ol,
        thaiTranslation: ol.thaiTranslation?.trim() ? ol.thaiTranslation : match.thaiTranslation || '',
        reading: ol.reading?.trim() ? ol.reading : match.reading,
        pinyin: ol.pinyin?.trim() ? ol.pinyin : match.pinyin,
      };
    });
  }

  const eligibility = checkSongCommunityEligibility({
    lines: mergedLines,
    language: mergedLanguage,
  });

  return {
    ...baseSong,
    title: override.title || baseSong.title,
    artist: override.artist || baseSong.artist,
    language: mergedLanguage,
    languageLabel: override.languageLabel || baseSong.languageLabel,
    isSynced: override.isSynced,
    hasWordSync: Boolean(override.hasWordSync || hasSongWordSync(mergedLines)),
    lrcSource: override.lrcSource || baseSong.lrcSource,
    lines: mergedLines,
    vocabDeck:
      Array.isArray(override.vocabDeck) && override.vocabDeck.length > 0
        ? override.vocabDeck
        : baseSong.vocabDeck,
    hasTranslation: eligibility.hasTranslation,
    hasReading: eligibility.hasReading,
    hasPersonalOverride: true,
    updatedAt: Math.max(override.updatedAt || 0, baseSong.updatedAt || 0),
  };
}

/**
 * Construct a 100% FREE private lyrics-only (or no-lyrics) song with ZERO AI call, ZERO credits, ZERO BYOK quota.
 */
export function buildFreeLocalSong(params: {
  songKey?: string;
  curatedId?: string;
  videoId: string;
  alternativeVideoIds?: string[];
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  thumbnailUrl?: string;
  durationSec?: number;
  lines: KaraokeLine[];
  isSynced: boolean;
  lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
}): KaraokeSongData {
  const safeLang = normalizeKaraokeLanguage(params.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, params.languageLabel);
  const now = Date.now();
  const uid = auth.currentUser?.uid;
  const eligibility = checkSongCommunityEligibility({
    lines: params.lines,
    language: safeLang,
  });

  return {
    songKey: params.songKey || makeClientSongCacheKey({ curatedId: params.curatedId, videoId: params.videoId }),
    curatedId: params.curatedId,
    videoId: params.videoId,
    alternativeVideoIds: params.alternativeVideoIds || [],
    title: params.title || 'YouTube Song',
    artist: params.artist || 'YouTube',
    language: safeLang,
    languageLabel: langMeta.labelTh,
    thumbnailUrl: params.thumbnailUrl || `https://i.ytimg.com/vi/${params.videoId}/hqdefault.jpg`,
    durationSec: Number(params.durationSec) || 240,
    isSynced: Boolean(params.isSynced),
    lrcSource: params.lrcSource,
    hasTranslation: eligibility.hasTranslation,
    hasReading: eligibility.hasReading,
    isPublishedToCommunity: false,
    isPrivateSong: true,
    hasPersonalOverride: false,
    lines: params.lines.map((l, idx) => sanitizeLineForFirestore(l, idx)),
    vocabDeck: [],
    playCount: 1,
    cachedAt: now,
    updatedAt: now,
    createdByUid: uid,
  };
}

// =========================================================================
// User Favorites / History / Sync Offsets (under /users/{uid}/...)
// =========================================================================

export async function loadKaraokeFavorites(): Promise<KaraokeFavorite[]> {
  const uid = auth.currentUser?.uid;
  if (!uid || !db) {
    try {
      const raw = localStorage.getItem('karaoke_favorites_guest');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
  try {
    const q = query(
      collection(db, 'users', uid, 'karaoke_favorites'),
      orderBy('addedAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as KaraokeFavorite);
  } catch (err) {
    console.warn('[Karaoke] Load favorites failed:', err);
    return [];
  }
}

export async function toggleKaraokeFavorite(fav: KaraokeFavorite, currentlyFav: boolean): Promise<boolean> {
  const safeLang = normalizeKaraokeLanguage(fav.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, fav.languageLabel);
  const cleanFav: KaraokeFavorite = {
    ...fav,
    language: safeLang,
    languageLabel: langMeta.labelTh,
  };

  const uid = auth.currentUser?.uid;
  if (!uid || !db) {
    try {
      const raw = localStorage.getItem('karaoke_favorites_guest');
      const list: KaraokeFavorite[] = raw ? JSON.parse(raw) : [];
      const next = currentlyFav
        ? list.filter((x) => x.songKey !== cleanFav.songKey)
        : [cleanFav, ...list.filter((x) => x.songKey !== cleanFav.songKey)];
      localStorage.setItem('karaoke_favorites_guest', JSON.stringify(next));
    } catch {}
    return !currentlyFav;
  }
  try {
    const ref = doc(db, 'users', uid, 'karaoke_favorites', cleanFav.songKey);
    if (currentlyFav) {
      await deleteDoc(ref);
      return false;
    } else {
      const payload: Record<string, any> = {
        songKey: cleanFav.songKey,
        title: cleanFav.title.slice(0, 200),
        artist: cleanFav.artist.slice(0, 200),
        language: safeLang,
        languageLabel: langMeta.labelTh.slice(0, 40),
        addedAt: Date.now(),
      };
      if (cleanFav.curatedId) payload.curatedId = cleanFav.curatedId;
      if (cleanFav.videoId) payload.videoId = cleanFav.videoId;
      if (cleanFav.thumbnailUrl) payload.thumbnailUrl = cleanFav.thumbnailUrl.slice(0, 400);
      await setDoc(ref, payload, { merge: true });
      return true;
    }
  } catch (err) {
    console.warn('[Karaoke] Toggle favorite failed:', err);
    return currentlyFav;
  }
}

export async function loadKaraokeHistory(): Promise<KaraokeHistoryItem[]> {
  const uid = auth.currentUser?.uid;
  if (!uid || !db) {
    try {
      const raw = localStorage.getItem('karaoke_history_guest');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
  try {
    const q = query(
      collection(db, 'users', uid, 'karaoke_history'),
      orderBy('lastPlayedAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as KaraokeHistoryItem);
  } catch (err) {
    console.warn('[Karaoke] Load history failed:', err);
    return [];
  }
}

export async function recordKaraokeHistory(
  song: KaraokeSongData,
  quizResult?: { score: number; total: number }
): Promise<void> {
  const safeLang = normalizeKaraokeLanguage(song.language, 'other');
  const langMeta = getKaraokeLanguageMeta(safeLang, song.languageLabel);
  const uid = auth.currentUser?.uid;
  const baseItem: KaraokeHistoryItem = {
    songKey: song.songKey,
    curatedId: song.curatedId,
    videoId: song.videoId,
    title: song.title,
    artist: song.artist,
    language: safeLang,
    languageLabel: langMeta.labelTh,
    thumbnailUrl: song.thumbnailUrl,
    lastPlayedAt: Date.now(),
    playCount: 1,
    ...(quizResult ? { bestQuizScore: quizResult.score, bestQuizTotal: quizResult.total } : {}),
  };

  if (!uid || !db) {
    try {
      const raw = localStorage.getItem('karaoke_history_guest');
      const list: KaraokeHistoryItem[] = raw ? JSON.parse(raw) : [];
      const prev = list.find((x) => x.songKey === song.songKey);
      const merged: KaraokeHistoryItem = {
        ...baseItem,
        playCount: (prev?.playCount || 0) + (quizResult ? 0 : 1),
        bestQuizScore:
          quizResult
            ? Math.max(prev?.bestQuizScore || 0, quizResult.score)
            : prev?.bestQuizScore,
        bestQuizTotal: quizResult ? quizResult.total : prev?.bestQuizTotal,
      };
      const next = [merged, ...list.filter((x) => x.songKey !== song.songKey)].slice(0, 60);
      localStorage.setItem('karaoke_history_guest', JSON.stringify(next));
    } catch {}
    return;
  }

  try {
    const ref = doc(db, 'users', uid, 'karaoke_history', song.songKey);
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as KaraokeHistoryItem) : null;
    const merged: Record<string, any> = {
      songKey: song.songKey,
      videoId: song.videoId,
      title: song.title.slice(0, 200),
      artist: song.artist.slice(0, 200),
      language: safeLang,
      languageLabel: langMeta.labelTh.slice(0, 40),
      thumbnailUrl: (song.thumbnailUrl || '').slice(0, 400),
      lastPlayedAt: Date.now(),
      playCount: (prev?.playCount || 0) + (quizResult ? 0 : 1),
    };
    if (song.curatedId) merged.curatedId = song.curatedId;
    if (quizResult) {
      merged.bestQuizScore = Math.max(prev?.bestQuizScore || 0, quizResult.score);
      merged.bestQuizTotal = quizResult.total;
    } else if (prev?.bestQuizScore !== undefined) {
      merged.bestQuizScore = prev.bestQuizScore;
      merged.bestQuizTotal = prev.bestQuizTotal;
    }
    await setDoc(ref, merged, { merge: true });
    if (!song.curatedId && !song.isPrivateSong && !quizResult) {
      incrementCommunityPlayCount(song.songKey).catch(() => {});
    }
  } catch (err) {
    console.warn('[Karaoke] Record history failed:', err);
  }
}

/**
 * Remove a song ONLY from the user's play history list (localStorage + Firestore karaoke_history).
 * Strictly preserves global song cache, community index, personal karaoke_overrides, and karaoke_offsets
 * so re-opening or re-importing the same song restores all previous translation and sync work automatically.
 */
export async function deleteKaraokeHistoryItem(songKey: string): Promise<boolean> {
  if (!songKey) return false;
  try {
    const raw = localStorage.getItem('karaoke_history_guest');
    if (raw) {
      const list: KaraokeHistoryItem[] = JSON.parse(raw);
      const next = list.filter((x) => x.songKey !== songKey);
      localStorage.setItem('karaoke_history_guest', JSON.stringify(next));
    }
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return true;
  try {
    await deleteDoc(doc(db, 'users', uid, 'karaoke_history', songKey));
    return true;
  } catch (err) {
    console.warn('[Karaoke] Delete history item failed:', err);
    return false;
  }
}

export async function loadSongSyncOffset(videoId: string): Promise<number> {
  if (!videoId) return 0;
  let localVal = 0;
  try {
    const raw = localStorage.getItem(`${OFFSET_LOCAL_PREFIX}${videoId}`);
    if (raw !== null) localVal = Number(raw) || 0;
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return localVal;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'karaoke_offsets', videoId));
    if (snap.exists()) {
      const val = Number(snap.data()?.offsetSec) || 0;
      localStorage.setItem(`${OFFSET_LOCAL_PREFIX}${videoId}`, String(val));
      return val;
    }
  } catch {}
  return localVal;
}

export async function saveSongSyncOffset(videoId: string, offsetSec: number): Promise<void> {
  if (!videoId) return;
  const rounded = Math.max(-60, Math.min(60, Math.round(offsetSec * 10) / 10));
  try {
    localStorage.setItem(`${OFFSET_LOCAL_PREFIX}${videoId}`, String(rounded));
  } catch {}

  const uid = auth.currentUser?.uid;
  if (!uid || !db) return;
  try {
    await setDoc(
      doc(db, 'users', uid, 'karaoke_offsets', videoId),
      { videoId, offsetSec: rounded, updatedAt: Date.now() },
      { merge: true }
    );
  } catch {}
}

// =========================================================================
// Backend API Calls
// =========================================================================

export async function searchYouTubeSongs(queryText: string): Promise<{
  isDirectUrl: boolean;
  results: YouTubeSearchResult[];
}> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch(`/api/karaoke/search?q=${encodeURIComponent(queryText.trim())}`, {
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    openLoginModal();
    throw new Error(data.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนค้นหาเพลงคาราโอเกะครับ');
  }
  if (!res.ok) throw new Error(data.error || 'ค้นหาเพลงไม่สำเร็จ');
  return {
    isDirectUrl: Boolean(data.isDirectUrl),
    results: Array.isArray(data.results) ? data.results : [],
  };
}

export interface ResolveKaraokeResult {
  cached: boolean;
  song?: KaraokeSongData;
  communityBaseSong?: KaraokeSongData;
  resolved?: {
    songKey: string;
    curatedId?: string;
    videoId: string;
    alternativeVideoIds: string[];
    title: string;
    artist: string;
    language: KaraokeLanguage;
    languageLabel?: string;
    thumbnailUrl: string;
    durationSec: number;
    isSynced: boolean;
    lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
    rawLines: Array<{ index: number; timeSec: number; endSec: number; text: string }>;
    lrcCandidates: LrcCandidate[];
  };
}

export async function resolveKaraokeSong(params: {
  curatedId?: string;
  videoId?: string;
  verifiedVideoId?: string;
  backupVideoIds?: string[];
  verifiedLrcId?: number;
  title?: string;
  artist?: string;
  searchQuery?: string;
  lrcTitle?: string;
  lrcArtist?: string;
  language?: KaraokeLanguage;
}): Promise<ResolveKaraokeResult> {
  // 1. Check Firestore Global Song Cache + Personal Override FIRST
  const expectedKey = makeClientSongCacheKey({
    curatedId: params.curatedId,
    videoId: params.videoId,
  });

  if (params.curatedId || params.videoId) {
    const [cloudCached, personalOverride] = await Promise.all([
      getGlobalCachedSong(expectedKey),
      loadPersonalKaraokeOverride(expectedKey),
    ]);

    if (cloudCached) {
      return {
        cached: true,
        song: mergeSongWithPersonalOverride(cloudCached, personalOverride),
        communityBaseSong: cloudCached,
      };
    }

    // If user previously saved a private lyrics-only or no-lyrics song under their own account, reopen it instantly!
    if (personalOverride && personalOverride.isPrivateSong) {
      const eligibility = checkSongCommunityEligibility({
        lines: personalOverride.lines,
        language: personalOverride.language,
      });
      return {
        cached: true,
        song: {
          songKey: personalOverride.songKey,
          curatedId: personalOverride.curatedId,
          videoId: personalOverride.videoId,
          title: personalOverride.title,
          artist: personalOverride.artist,
          language: personalOverride.language,
          languageLabel: personalOverride.languageLabel,
          thumbnailUrl: personalOverride.thumbnailUrl,
          durationSec: personalOverride.durationSec || 240,
          isSynced: personalOverride.isSynced,
          hasWordSync: Boolean(personalOverride.hasWordSync || hasSongWordSync(personalOverride.lines)),
          lrcSource: personalOverride.lrcSource || 'manual',
          hasTranslation: eligibility.hasTranslation,
          hasReading: eligibility.hasReading,
          isPublishedToCommunity: false,
          isPrivateSong: true,
          hasPersonalOverride: true,
          lines: personalOverride.lines || [],
          vocabDeck: personalOverride.vocabDeck || [],
          cachedAt: personalOverride.createdAt || personalOverride.updatedAt,
          updatedAt: personalOverride.updatedAt,
          createdByUid: personalOverride.createdByUid || auth.currentUser?.uid,
        },
      };
    }
  }

  // 2. Call server to resolve YouTube + LRCLIB + check server cache
  const res = await fetch('/api/karaoke/resolve', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    openLoginModal();
    throw new Error(data.error || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนโหลดเพลงคาราโอเกะครับ');
  }
  if (!res.ok) throw new Error(data.error || 'ไม่สามารถโหลดข้อมูลเพลงได้');

  if (data.cached && data.song) {
    rememberCachedKeyLocally(data.song.songKey);
    const personalOverride = await loadPersonalKaraokeOverride(data.song.songKey);
    return {
      cached: true,
      song: mergeSongWithPersonalOverride(data.song, personalOverride),
      communityBaseSong: data.song,
    };
  }

  // Also check Firestore using resolved videoId key
  if (data.resolved?.songKey && data.resolved.songKey !== expectedKey) {
    const [cloudCached2, personalOverride2] = await Promise.all([
      getGlobalCachedSong(data.resolved.songKey),
      loadPersonalKaraokeOverride(data.resolved.songKey),
    ]);
    if (cloudCached2) {
      return {
        cached: true,
        song: mergeSongWithPersonalOverride(cloudCached2, personalOverride2),
        communityBaseSong: cloudCached2,
      };
    }
  }

  return data;
}

export async function translateKaraokeSong(params: {
  resolved: NonNullable<ResolveKaraokeResult['resolved']>;
  difficulty?: 'beginner' | 'intermediate' | 'advanced';
  useByokQuota: boolean;
  isCurated?: boolean;
  forceRetranslate?: boolean;
  publishToCommunity?: boolean;
}): Promise<{
  song: KaraokeSongData;
  cached: boolean;
  usedByok: boolean;
  isCuratedFree?: boolean;
  publishedToCommunity?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const byokKey = params.useByokQuota ? getStoredByokKey() : null;
  const wantPublish = params.publishToCommunity !== false;

  const res = await fetch('/api/karaoke/translate', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      ...params.resolved,
      difficulty: params.difficulty,
      useByokQuota: params.useByokQuota,
      byokKey,
      forceRetranslate: Boolean(params.forceRetranslate),
      skipGlobalCacheWrite: !wantPublish && !params.isCurated,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'ไม่สามารถแปลเนื้อเพลงได้');
    err.status = res.status;
    err.byokInvalidKey = Boolean(data.byokInvalidKey);
    err.byokDailyExhausted = Boolean(data.byokDailyExhausted);
    err.authRequired = Boolean(data.authRequired || (res.status === 401 && !data.byokInvalidKey));
    err.byokQuotaExhausted =
      typeof data.byokQuotaExhausted === 'boolean'
        ? data.byokQuotaExhausted
        : Boolean(params.useByokQuota && res.status === 429);
    err.serviceUnavailable = Boolean(data.serviceUnavailable || res.status === 503 || res.status === 504);
    err.timedOut = Boolean(data.timedOut || res.status === 504);
    throw err;
  }

  if (data.subscription) {
    applyServerSubscriptionSnapshot(data.subscription);
  }
  if (data.byokUsage) {
    applyServerByokUsageSnapshot(data.byokUsage);
  }

  let publishedToCommunity = false;
  if (data.song) {
    if (wantPublish || params.isCurated) {
      const saveRes = await saveGlobalCachedSong(data.song, {
        publishToCommunity: wantPublish && !params.isCurated,
      });
      publishedToCommunity = saveRes.publishedToCommunity;
      data.song.isPublishedToCommunity = publishedToCommunity;
    } else {
      // Creator chose to inspect/sync before sharing -> save to their private layer first!
      data.song.isPrivateSong = true;
      data.song.isPublishedToCommunity = false;
      await savePersonalKaraokeOverride(data.song, { isPrivateSong: true });
    }
  }
  return { ...data, publishedToCommunity };
}

export async function searchAlternativeLrcVersions(
  title: string,
  artist: string,
  options?: { language?: KaraokeLanguage; durationSec?: number }
): Promise<LrcCandidate[]> {
  const res = await fetch('/api/karaoke/lrc-search', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      title,
      artist,
      language: options?.language,
      durationSec: options?.durationSec,
    }),
  });
  if (res.status === 401) {
    openLoginModal();
    return [];
  }
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data.candidates) ? data.candidates : [];
}

export async function explainKaraokeWord(
  word: string,
  lineText: string,
  language: KaraokeLanguage,
  options?: { paidWithCredits?: boolean; songKey?: string }
): Promise<WordExplainResult> {
  const paidWithCredits = Boolean(options?.paidWithCredits);
  const byokKey = paidWithCredits ? null : getStoredByokKey();
  const res = await fetch('/api/karaoke/explain-word', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      word,
      lineText,
      language,
      songKey: options?.songKey || undefined,
      byokKey: byokKey || undefined,
      paidWithCredits,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'ไม่สามารถอธิบายคำศัพท์ได้');
    err.status = res.status;
    err.byokInvalidKey = Boolean(data.byokInvalidKey);
    err.byokDailyExhausted = Boolean(data.byokDailyExhausted);
    err.authRequired = Boolean(data.authRequired || (res.status === 401 && !data.byokInvalidKey));
    err.byokRequired = Boolean(data.byokRequired || res.status === 403);
    err.byokQuotaExhausted = Boolean(data.byokQuotaExhausted || (!paidWithCredits && res.status === 429));
    err.serviceUnavailable = Boolean(data.serviceUnavailable || res.status === 503 || res.status === 504);
    err.timedOut = Boolean(data.timedOut || res.status === 504);
    if (data.subscription) err.subscription = data.subscription;
    throw err;
  }
  return data;
}

export interface TranslatedLinePatch {
  index: number;
  thaiTranslation: string;
  reading: string;
  pinyin?: string;
  aiProof?: string;
}

export async function translateKaraokeLines(params: {
  songKey?: string;
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  lines: Array<{ index: number; text: string }>;
  paidWithCredits?: boolean;
  skipGlobalCache?: boolean;
}): Promise<{
  translations: TranslatedLinePatch[];
  cacheEntry?: KaraokeCacheManifestEntry;
  usedByok?: boolean;
  subscription?: any;
  byokUsage?: any;
}> {
  const paidWithCredits = Boolean(params.paidWithCredits);
  const byokKey = paidWithCredits ? null : getStoredByokKey();
  const res = await fetch('/api/karaoke/translate-lines', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      songKey: params.songKey || undefined,
      title: params.title,
      artist: params.artist,
      language: params.language,
      languageLabel: params.languageLabel,
      lines: params.lines,
      byokKey: byokKey || undefined,
      paidWithCredits,
      skipGlobalCache: Boolean(params.skipGlobalCache),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'ไม่สามารถแปลท่อนเพลงได้');
    err.status = res.status;
    err.byokInvalidKey = Boolean(data.byokInvalidKey);
    err.byokDailyExhausted = Boolean(data.byokDailyExhausted);
    err.authRequired = Boolean(data.authRequired || (res.status === 401 && !data.byokInvalidKey));
    err.byokRequired = Boolean(data.byokRequired || res.status === 403);
    err.byokQuotaExhausted = Boolean(data.byokQuotaExhausted || (!paidWithCredits && res.status === 429));
    err.serviceUnavailable = Boolean(data.serviceUnavailable || res.status === 503 || res.status === 504);
    err.timedOut = Boolean(data.timedOut || res.status === 504);
    if (data.subscription) err.subscription = data.subscription;
    throw err;
  }
  if (data.subscription) {
    applyServerSubscriptionSnapshot(data.subscription);
  }
  if (data.byokUsage) {
    applyServerByokUsageSnapshot(data.byokUsage);
  }
  return {
    translations: Array.isArray(data.translations) ? data.translations : [],
    cacheEntry: data.cacheEntry,
    usedByok: Boolean(data.usedByok),
    subscription: data.subscription,
    byokUsage: data.byokUsage,
  };
}

export async function mergeKaraokeAiTranslationsToCommunity(params: {
  songKey: string;
  translations: Array<{
    index: number;
    originalText: string;
    thaiTranslation: string;
    reading?: string;
    pinyin?: string;
    aiProof: string;
  }>;
}): Promise<{
  ok: boolean;
  addedCount: number;
  skippedExistingCount?: number;
  song?: KaraokeSongData;
  cacheEntry?: KaraokeCacheManifestEntry;
  error?: string;
}> {
  try {
    const res = await fetch('/api/karaoke/community/merge-ai-translations', {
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
      song: data?.song,
      cacheEntry: data?.cacheEntry,
    };
  } catch (err: any) {
    return {
      ok: false,
      addedCount: 0,
      error: err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้',
    };
  }
}
