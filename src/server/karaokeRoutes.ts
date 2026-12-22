import express from "express";
import ytSearch from "yt-search";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  AiServiceUnavailableError,
  AiTimeoutError,
  ByokInvalidKeyError,
  ByokQuotaExhaustedError,
  formatAiRouteError,
  generateContentWithByokFallback,
  getErrorDiagnosticSummary,
  isQuotaOrRateLimitError,
  isTimeoutError,
  isTransientUnavailableError,
  safeParseGeminiJson,
} from "./byokGeminiHelper";
import { recordSystemErrorLog } from "./commercialRoutes";
import {
  extractBearerToken,
  requireFirebaseAuth,
  VerifiedAuthUser,
  verifyFirebaseIdToken,
} from "./authMiddleware";
import { reserveAiExecution } from "./aiBillingGuard";
import {
  hasServerFullPageAccess,
  isServerAdmin,
  loadEffectiveServerSubscription,
} from "./billingService";
import { aiHeavyRateLimiter, proxyRateLimiter } from "./rateLimiter";
import { BoundedLruCache } from "./lruCache";
import { CURATED_SONGS } from "../data/karaoke/curatedSongs";
import {
  analyzeKaraokeSongTranslationStatus,
  detectKaraokeLanguageFromText,
  getKaraokeLanguageMeta,
  normalizeKaraokeLanguage,
} from "../utils/karaokeUtils";
import {
  normalizeProofLineText,
  signAiTranslationProof,
  verifyAiTranslationProof,
} from "./aiProofUtils";

const CURATED_SONG_MAP = new Map(CURATED_SONGS.map((s) => [s.id, s]));

export interface RawLyricLine {
  index: number;
  timeSec: number;
  endSec: number;
  text: string;
}

export interface KaraokeSongRecord {
  songKey: string;
  curatedId?: string;
  videoId: string;
  alternativeVideoIds?: string[];
  title: string;
  artist: string;
  language: string;
  languageLabel?: string;
  difficulty?: "beginner" | "intermediate" | "advanced";
  thumbnailUrl: string;
  durationSec: number;
  isSynced: boolean;
  lrcSource: "lrclib" | "manual" | "plain" | "none";
  hasTranslation?: boolean;
  hasReading?: boolean;
  isPublishedToCommunity?: boolean;
  lines: Array<{
    index: number;
    timeSec: number;
    endSec: number;
    text: string;
    pinyin?: string;
    reading?: string;
    thaiTranslation: string;
  }>;
  vocabDeck: Array<{
    word: string;
    reading?: string;
    meaningTh: string;
    partOfSpeech?: string;
    exampleLine: string;
    noteTh?: string;
  }>;
  playCount?: number;
  cachedAt: number;
  updatedAt: number;
  createdByUid?: string;
}

// Bounded in-memory LRU+TTL caches (Firestore holds permanent song cache)
const YT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const karaokeMemoryCache = new BoundedLruCache<string, KaraokeSongRecord>({
  maxEntries: 250,
  ttlMs: 24 * 60 * 60 * 1000,
});
const ytResolveCache = new BoundedLruCache<string, any[]>({
  maxEntries: 400,
  ttlMs: YT_CACHE_TTL_MS,
});

export function makeSongCacheKey(params: { curatedId?: string; videoId?: string }): string {
  if (params.curatedId && /^[a-zA-Z0-9_-]+$/.test(params.curatedId)) {
    return `curated_v2_${params.curatedId}`;
  }
  if (params.videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(params.videoId)) {
    return `yt_${params.videoId}`;
  }
  return `yt_${Date.now()}`;
}

export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = (input || "").trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  const patterns = [
    /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|music\.youtube\.com\/watch\?.*v=)([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const match = trimmed.match(re);
    if (match?.[1]) return match[1];
  }
  return null;
}

function stripParentheticalThai(str: string): string {
  return (str || "")
    .replace(/\([^)]*[\u0E00-\u0E7F][^)]*\)/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/（[^）]*）/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSyncedLrc(lrcText: string, fallbackDuration = 240): RawLyricLine[] {
  const rawEntries: Array<{ timeSec: number; text: string }> = [];
  const rows = (lrcText || "").split(/\r?\n/);

  for (const row of rows) {
    const timeMatches = [...row.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (timeMatches.length === 0) continue;

    const lyricText = row
      .replace(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g, "")
      .trim();

    if (!lyricText) continue;
    // Skip common LRC metadata headers like "作词 : ..." or "作曲 : ..." only if very early (<2s)
    const isMetaCredit = /^(作词|作曲|编曲|制作人|演唱|词|曲|混音|母带|Lyricist|Composer|Arranger)\s*[:：]/i.test(
      lyricText
    );

    for (const m of timeMatches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const fracStr = m[3] || "0";
      const frac = fracStr.length === 3 ? parseInt(fracStr, 10) / 1000 : parseInt(fracStr.padEnd(2, "0"), 10) / 100;
      const timeSec = Math.round((min * 60 + sec + frac) * 100) / 100;
      if (isMetaCredit && timeSec < 12) continue;
      rawEntries.push({ timeSec, text: lyricText });
    }
  }

  rawEntries.sort((a, b) => a.timeSec - b.timeSec);

  return rawEntries.map((entry, idx) => {
    const nextTime =
      idx < rawEntries.length - 1
        ? rawEntries[idx + 1].timeSec
        : Math.max(entry.timeSec + 4, fallbackDuration);
    const endSec = Math.max(entry.timeSec + 0.8, Math.min(nextTime, entry.timeSec + 12));
    return {
      index: idx,
      timeSec: entry.timeSec,
      endSec: Math.round(endSec * 100) / 100,
      text: entry.text,
    };
  });
}

export function parsePlainLyrics(plainText: string): RawLyricLine[] {
  const rows = (plainText || "")
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r.length > 0);
  return rows.map((text, idx) => ({
    index: idx,
    timeSec: -1,
    endSec: -1,
    text,
  }));
}

// Traditional -> Simplified Chinese normalization map for accurate cross-script matching
const TRAD_TO_SIMP: Record<string, string> = {
  "倫":"伦","傑":"杰","麗":"丽","華":"华","鄧":"邓","陳":"陈","劉":"刘","張":"张","學":"学",
  "楊":"杨","緯":"纬","謙":"谦","許":"许","蘇":"苏","瀧":"泷","羅":"罗","靜":"静","買":"买",
  "寧":"宁","兒":"儿","婭":"娅","維":"维","榮":"荣","陸":"陆","愛":"爱","賢":"贤","齊":"齐",
  "樹":"树","慶":"庆","話":"话","貓":"猫","後":"后","來":"来","蘋":"苹","對":"对","過":"过",
  "點":"点","氣":"气","運":"运","員":"员","體":"体","風":"风","說":"说","煉":"炼","為":"为",
  "誰":"谁","沒":"没","錯":"错","時":"时","陽":"阳","熱":"热","魚":"鱼","涼":"凉","紅":"红",
  "聲":"声","樂":"乐","夢":"梦","聽":"听","見":"见","兩":"两","個":"个","這":"这","邊":"边",
  "裡":"里","問":"问","動":"动","歡":"欢","給":"给","總":"总","會":"会","讓":"让","從":"从",
  "無":"无","開":"开","關":"关","門":"门","長":"长","頭":"头","髮":"发","電":"电","車":"车",
  "飛":"飞","機":"机","國":"国","書":"书","畫":"画","東":"东","賣":"卖","錢":"钱","詞":"词",
  "憶":"忆","傷":"伤","離":"离","別":"别","淚":"泪","獨":"独","歲":"岁","舊":"旧","戀":"恋",
  "願":"愿","終":"终","遠":"远","還":"还","難":"难","緣":"缘",
};

function toSimplifiedZh(str: string): string {
  return (str || "").split("").map((ch) => TRAD_TO_SIMP[ch] || ch).join("");
}

function normalizeMatchText(str: string): string {
  return toSimplifiedZh(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

const BAD_LRC_VERSION_RE =
  /(\b(remix|live|acoustic|piano|instrumental|karaoke|cover|dj|sped|slowed|nightcore|2\.0|kala|demo|unplugged|concert|mashup|medley|lullaby|music box|8d|ringtone|tv size|short ver)\b|伴奏|翻唱|串烧|纯音乐|钢琴|吉他|现场|remix版|dj版|kala版|合唱版)/i;

const BAD_YT_VIDEO_RE =
  /(\b(slowed|reverb|sped up|nightcore|1 hour|10 hours|piano|instrumental|karaoke|cover|reaction|tutorial|guitar|violin|flute|remix|dj|8d|mashup|medley|live|concert|mtv|unplugged|karaoke version|sing along|no vocals|backing track|shorts|tiktok|lullaby|music box|chipmunk)\b|伴奏|纯音乐|翻唱|钢琴|吉他|现场|演唱会|live版|卡拉ok|去人声|教学|教程|一小时|循环|dj版)/i;

function extractArtistTokens(artist?: string): string[] {
  const tokens = new Set<string>();
  const cleaned = (artist || "")
    .replace(/[()（）]/g, " | ")
    .replace(/\b(ft\.?|feat\.?|official|vevo|topic|channel|music)\b/gi, "|");
  for (const part of cleaned.split(/[|&,/]/)) {
    const t = normalizeMatchText(part);
    if (t.length >= 2) tokens.add(t);
  }
  return Array.from(tokens);
}

function mapLrclibItem(item: any) {
  return {
    id: Number(item.id),
    trackName: item.trackName || "",
    artistName: item.artistName || "",
    albumName: item.albumName || "",
    duration: Math.round(Number(item.duration) || 0),
    hasSynced: Boolean(item.syncedLyrics && item.syncedLyrics.trim().length > 20),
    syncedLyrics: item.syncedLyrics || "",
    plainLyrics: item.plainLyrics || "",
  };
}

async function fetchLrclibById(id: number) {
  if (!id || !Number.isFinite(id) || id <= 0) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(`https://lrclib.net/api/get/${id}`, {
        headers: {
          "User-Agent": "PolyglotAITutor-Karaoke/2.0 (https://aistudio.google.com)",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (resp.status === 429 || resp.status >= 500) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      if (!resp.ok) return null;
      const item: any = await resp.json();
      if (item?.id && (item.syncedLyrics || item.plainLyrics)) {
        return mapLrclibItem(item);
      }
      return null;
    } catch (err) {
      console.warn("[LRCLIB] Direct ID fetch failed:", id, err);
    }
  }
  return null;
}

async function searchLrclibCandidates(
  title: string,
  artist?: string,
  options?: { expectedLanguage?: string; targetDurationSec?: number }
) {
  const cleanTitle = stripParentheticalThai(title)
    .replace(
      /\b(official|music video|lyric video|lyrics|mv|hd|4k|audio|remastered|ft\.?|feat\.?|taylor'?s version|from the vault|official audio|official video)\b/gi,
      ""
    )
    .replace(/[|•\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanArtist = stripParentheticalThai(artist || "")
    .replace(/\b(official|vevo|topic|channel|music)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  const queriesToTry: string[] = [];
  if (cleanTitle && cleanArtist) {
    queriesToTry.push(`${cleanTitle} ${cleanArtist}`);
  }
  if (cleanTitle) {
    queriesToTry.push(cleanTitle);
  }
  // If title has "Artist - Song", try splitting both ways
  if (title.includes(" - ")) {
    const parts = title.split(" - ").map((s) => stripParentheticalThai(s).trim());
    if (parts[1] && parts[0]) {
      queriesToTry.push(`${parts[1]} ${parts[0]}`);
      queriesToTry.push(parts[1]);
    }
  }

  const seenIds = new Set<number>();
  const allCandidates: any[] = [];

  // 1. Try exact track_name + artist_name lookup first when both are available
  if (cleanTitle && cleanArtist) {
    try {
      const getUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(
        cleanTitle
      )}&artist_name=${encodeURIComponent(cleanArtist)}`;
      const resp = await fetch(getUrl, {
        headers: {
          "User-Agent": "PolyglotAITutor-Karaoke/2.0 (https://aistudio.google.com)",
        },
        signal: AbortSignal.timeout(7000),
      });
      if (resp.ok) {
        const item: any = await resp.json();
        if (item?.id && (item.syncedLyrics || item.plainLyrics)) {
          seenIds.add(Number(item.id));
          allCandidates.push(mapLrclibItem(item));
        }
      }
    } catch {}
  }

  // 2. Search across up to 2 distinct queries to gather full studio candidates
  const uniqueQueries = Array.from(new Set(queriesToTry.filter(Boolean))).slice(0, 2);
  for (const q of uniqueQueries) {
    try {
      const url = `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`;
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "PolyglotAITutor-Karaoke/2.0 (https://aistudio.google.com)",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) continue;
      const list = (await resp.json()) as any[];
      if (!Array.isArray(list)) continue;

      for (const item of list) {
        if (!item?.id || seenIds.has(Number(item.id))) continue;
        if (!item.syncedLyrics && !item.plainLyrics) continue;
        seenIds.add(Number(item.id));
        allCandidates.push(mapLrclibItem(item));
      }
    } catch (err) {
      console.warn("[LRCLIB] Search failed for query:", q, err);
    }
  }

  // 3. Multi-factor scoring: title similarity + artist alias (Simp/Trad/EN) + language + duration + version cleanliness
  const normExpectedTitle = normalizeMatchText(cleanTitle);
  const artistTokens = extractArtistTokens(artist);
  const expectedLang = options?.expectedLanguage;
  const targetDur = options?.targetDurationSec && options.targetDurationSec > 30 ? options.targetDurationSec : 0;

  const scored = allCandidates.map((c) => {
    const lyricText = c.syncedLyrics || c.plainLyrics || "";
    const lyricLines = lyricText
      .split(/\r?\n/)
      .filter((l: string) => l.replace(/\[[^\]]*\]/g, "").trim().length > 0).length;
    const hanCount = (lyricText.match(/[\u4E00-\u9FFF]/g) || []).length;

    let score = 0;
    if (c.hasSynced) score += 90;
    if (lyricLines < 8) score -= 200;
    else if (lyricLines >= 14 && lyricLines <= 150) score += 20;

    // Language guard (only enforce Han guard for explicit en/zh hints; allow all scripts for other languages)
    if (expectedLang === "zh" && hanCount < 12) score -= 250;
    if (expectedLang === "en" && hanCount > 15) score -= 250;

    // Title relevance (critical: avoid completely unrelated songs!)
    const normTrack = normalizeMatchText(c.trackName);
    const normArtist = normalizeMatchText(c.artistName);
    if (normExpectedTitle.length >= 2) {
      if (normTrack === normExpectedTitle) {
        score += 130;
      } else if (normTrack.includes(normExpectedTitle) || normExpectedTitle.includes(normTrack)) {
        score += 75;
      } else {
        // Check significant word overlap for multi-word YouTube titles
        const words = cleanTitle
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 3);
        const hits = words.filter((w) => normTrack.includes(normalizeMatchText(w))).length;
        if (words.length > 0 && hits >= Math.max(1, Math.ceil(words.length * 0.5))) {
          score += 45;
        } else {
          score -= 140;
        }
      }
    }

    // Artist relevance (supports Traditional/Simplified Chinese and English aliases)
    if (artistTokens.length > 0) {
      const matchedArtist = artistTokens.some(
        (tok) => normArtist.includes(tok) || (normArtist.length >= 2 && tok.includes(normArtist))
      );
      if (matchedArtist) score += 95;
      else if (artistTokens.some((tok) => normTrack.includes(tok))) score += 40;
      else score -= 40;
    }

    // Penalize Remix / Live / 2.0 / Kala / Cover / Slowed versions
    if (BAD_LRC_VERSION_RE.test(c.trackName) || BAD_LRC_VERSION_RE.test(c.artistName)) {
      score -= 130;
    }

    // Duration closeness to YouTube video
    if (targetDur > 0 && c.duration > 0) {
      const diff = Math.abs(c.duration - targetDur);
      if (diff <= 4) score += 130;
      else if (diff <= 8) score += 95;
      else if (diff <= 15) score += 50;
      else if (diff <= 25) score += 10;
      else score -= Math.min(180, diff * 2);
    } else if (c.duration > 0 && c.duration < 60) {
      score -= 150;
    }

    return { candidate: c, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Filter out clearly unrelated/garbage entries (negative scores) so we never attach a random wrong song!
  const viable = scored.filter((x) => x.score > 10).map((x) => x.candidate);
  return viable.slice(0, 10);
}

async function runSingleYtSearch(query: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r: any = await Promise.race([
        ytSearch(query),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 9000)),
      ]);
      const vids = Array.isArray(r?.videos) ? r.videos : [];
      if (vids.length > 0) return vids;
    } catch (err) {
      console.warn(`[yt-search] Attempt ${attempt + 1} failed for "${query}":`, err);
    }
    await new Promise((res) => setTimeout(res, 350));
  }
  return [];
}

async function searchYouTubeVideos(
  query: string,
  limit = 8,
  options?: { preferCleanStudio?: boolean }
) {
  const cacheKey = `${query.toLowerCase().trim()}__${limit}__${options?.preferCleanStudio ? "clean" : "raw"}`;
  const cached = ytResolveCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  // Build fallback queries in case specific query ("Official Lyric Video" / "歌词") returns empty
  const stripped = query
    .replace(/\b(official|lyric video|lyrics|music video|audio|remastered)\b/gi, "")
    .replace(/歌词版|歌词/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const queriesToTry = Array.from(new Set([query.trim(), stripped].filter(Boolean)));
  let rawVideos: any[] = [];
  for (const q of queriesToTry) {
    rawVideos = await runSingleYtSearch(q);
    if (rawVideos.length > 0) break;
  }

  // Prefer normal song lengths (45s..900s), fall back to any videoId if seconds missing
  let filtered = rawVideos.filter((v: any) => v?.videoId && v.seconds >= 45 && v.seconds <= 900);
  if (filtered.length === 0) {
    filtered = rawVideos.filter((v: any) => v?.videoId && (v.seconds === 0 || (v.seconds >= 20 && v.seconds <= 1200)));
  }

  let mapped = filtered.map((v: any) => ({
    videoId: v.videoId,
    title: v.title || "",
    artist: v.author?.name || "YouTube",
    thumbnailUrl: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
    durationSec: Number(v.seconds) || 0,
    durationLabel: v.timestamp || "",
    views: Number(v.views) || 0,
  }));

  if (options?.preferCleanStudio) {
    mapped = mapped
      .map((v, idx) => {
        let score = 50 - idx * 3;
        if (BAD_YT_VIDEO_RE.test(v.title) || BAD_YT_VIDEO_RE.test(v.artist)) score -= 180;
        if (/\b(official audio|lyric video|lyrics|audio)\b|歌词|動態歌詞|歌词版/i.test(v.title)) score += 35;
        if (/ - topic$/i.test(v.artist)) score += 30;
        return { v, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.v);
  }

  const videos = mapped.slice(0, limit);
  if (videos.length > 0) {
    ytResolveCache.set(cacheKey, videos);
  }
  return videos;
}

async function lookupYouTubeVideoById(videoId: string) {
  try {
    const info: any = await ytSearch({ videoId });
    if (info && info.videoId) {
      return {
        videoId: info.videoId,
        title: info.title || "YouTube Song",
        artist: info.author?.name || "YouTube",
        thumbnailUrl: info.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: Number(info.seconds) || 240,
        durationLabel: info.timestamp || "",
        views: Number(info.views) || 0,
      };
    }
  } catch (err) {
    console.warn("[yt-search] videoId lookup failed, falling back to oEmbed:", err);
  }

  // Fallback to YouTube oEmbed API (free, official, zero key)
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const resp = await fetch(oembedUrl);
    if (resp.ok) {
      const data: any = await resp.json();
      return {
        videoId,
        title: data.title || "YouTube Song",
        artist: data.author_name || "YouTube",
        thumbnailUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: 240,
        durationLabel: "",
        views: 0,
      };
    }
  } catch {}

  return {
    videoId,
    title: "YouTube Song",
    artist: "YouTube",
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: 240,
    durationLabel: "",
    views: 0,
  };
}

export function registerKaraokeRoutes(
  app: express.Express,
  deps: {
    getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
    firestoreAdmin?: FirebaseFirestore.Firestore | null;
  }
) {
  const { getServerGeminiClient, firestoreAdmin } = deps;

  async function readServerCache(songKey: string): Promise<KaraokeSongRecord | null> {
    const mem = karaokeMemoryCache.get(songKey);
    if (mem) return mem;

    if (firestoreAdmin) {
      try {
        const snap = await firestoreAdmin.collection("karaoke_songs").doc(songKey).get();
        if (snap.exists) {
          const data = snap.data() as KaraokeSongRecord;
          if (data?.videoId && Array.isArray(data.lines) && data.lines.length > 0) {
            karaokeMemoryCache.set(songKey, data);
            return data;
          }
        }
      } catch (err) {
        console.warn("[Karaoke Cache] Firestore Admin read skipped:", err);
      }
    }
    return null;
  }

  async function writeServerCache(song: KaraokeSongRecord): Promise<void> {
    karaokeMemoryCache.set(song.songKey, song);
    if (firestoreAdmin) {
      try {
        await firestoreAdmin
          .collection("karaoke_songs")
          .doc(song.songKey)
          .set(song, { merge: true });
      } catch (err) {
        console.warn("[Karaoke Cache] Firestore Admin write skipped:", err);
      }
    }
  }

  const KARAOKE_LOCKED_MESSAGE =
    "ฟีเจอร์คาราโอเกะฝึกภาษาเปิดให้เฉพาะสมาชิก กรุณาอัปเกรดแพ็กเกจ (เริ่มต้น 69฿) หรือปลดล็อกทุกหน้าตลอดชีพเพื่อใช้งาน";

  async function isPublicCommunityKaraokeSong(songKey: string): Promise<boolean> {
    const cleanKey = String(songKey || "").trim();
    if (!cleanKey) return false;
    if (firestoreAdmin) {
      try {
        const snap = await firestoreAdmin.collection("karaoke_community_index").doc(cleanKey).get();
        if (snap.exists) {
          const d = snap.data() as any;
          return d?.isPublic !== false;
        }
      } catch {}
    }
    return false;
  }

  function stripAiProofFromKaraokeRecord(record: KaraokeSongRecord): KaraokeSongRecord {
    return {
      ...record,
      lines: (record.lines || []).map((l: any) => {
        const { aiProof: _drop, ...rest } = l;
        return rest;
      }),
    };
  }

  async function ensureKaraokeFullPageAccess(
    user: VerifiedAuthUser | null | undefined,
    res: express.Response,
    allowIfPublicCommunityKey?: string
  ): Promise<boolean> {
    if (!user) {
      res.status(401).json({
        authRequired: true,
        error: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานคาราโอเกะฝึกภาษา",
      });
      return false;
    }
    const sub = await loadEffectiveServerSubscription(firestoreAdmin || null, user);
    if (!hasServerFullPageAccess(sub, user)) {
      if (allowIfPublicCommunityKey && (await isPublicCommunityKaraokeSong(allowIfPublicCommunityKey))) {
        return true;
      }
      res.status(403).json({
        featureLocked: true,
        requiresFullPageAccess: true,
        error: KARAOKE_LOCKED_MESSAGE,
      });
      return false;
    }
    return true;
  }

  type KaraokeCacheManifestEntry = {
    status: "complete" | "partial";
    translatedLines: number;
    totalLines: number;
  };

  function computeKaraokeManifestEntry(song: KaraokeSongRecord): KaraokeCacheManifestEntry | null {
    const lines = Array.isArray(song?.lines) ? song.lines : [];
    if (lines.length === 0) return null;
    const analysis = analyzeKaraokeSongTranslationStatus({
      lines,
      language: song.language || "en",
    });
    const totalLines = analysis.meaningfulLineCount;
    if (totalLines === 0) return null;
    const translatedLines = analysis.translatedCount;
    if (translatedLines === 0) return null;
    const isComplete =
      analysis.missingTranslationIndices.length === 0 ||
      translatedLines >= totalLines ||
      (totalLines >= 10 && translatedLines >= totalLines - 1);
    return {
      status: isComplete ? "complete" : "partial",
      translatedLines,
      totalLines,
    };
  }

  let firestoreManifestCache: Record<string, KaraokeCacheManifestEntry> = {};
  let firestoreManifestLoadedAt = 0;

  async function getFullKaraokeCacheManifest(): Promise<Record<string, KaraokeCacheManifestEntry>> {
    const now = Date.now();
    if (firestoreAdmin && now - firestoreManifestLoadedAt > 60_000) {
      try {
        const snap = await firestoreAdmin
          .collection("karaoke_songs")
          .select("songKey", "lines", "hasTranslation")
          .limit(500)
          .get();
        const rebuilt: Record<string, KaraokeCacheManifestEntry> = {};
        snap.forEach((docSnap) => {
          const data = docSnap.data() as KaraokeSongRecord;
          const entry = computeKaraokeManifestEntry(data);
          if (entry) {
            rebuilt[docSnap.id] = entry;
          }
        });
        firestoreManifestCache = rebuilt;
        firestoreManifestLoadedAt = now;
      } catch (err) {
        console.warn("[Karaoke Manifest] Firestore Admin manifest scan skipped:", err);
      }
    }

    const merged: Record<string, KaraokeCacheManifestEntry> = { ...firestoreManifestCache };
    for (const key of karaokeMemoryCache.keys()) {
      const song = karaokeMemoryCache.get(key);
      if (song) {
        const entry = computeKaraokeManifestEntry(song);
        if (entry) {
          merged[key] = entry;
        }
      }
    }
    return merged;
  }

  // 1. Search YouTube by keyword OR direct YouTube URL
  app.get("/api/karaoke/search", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      if (!(await ensureKaraokeFullPageAccess((req as any).authUser, res))) return;
      const q = String(req.query.q || "").trim().slice(0, 200);
      if (!q) return res.json({ results: [] });

      const manifest = await getFullKaraokeCacheManifest();
      const directId = extractYouTubeVideoId(q);
      if (directId) {
        const item = await lookupYouTubeVideoById(directId);
        const key = makeSongCacheKey({ videoId: item.videoId });
        const cached = await readServerCache(key);
        const entry = cached ? computeKaraokeManifestEntry(cached) : manifest[key] || null;
        return res.json({
          isDirectUrl: true,
          results: [
            {
              ...item,
              isCached: Boolean(entry),
              cachedSongKey: entry ? key : undefined,
              cacheStatus: entry ? entry.status : "uncached",
              translatedLines: entry?.translatedLines || 0,
              totalLines: entry?.totalLines || 0,
            },
          ],
        });
      }

      const videos = await searchYouTubeVideos(q, 10);
      const enriched = videos.map((v: any) => {
        const key = makeSongCacheKey({ videoId: v.videoId });
        const entry = manifest[key] || null;
        return {
          ...v,
          isCached: Boolean(entry),
          cachedSongKey: entry ? key : undefined,
          cacheStatus: entry ? entry.status : "uncached",
          translatedLines: entry?.translatedLines || 0,
          totalLines: entry?.totalLines || 0,
        };
      });

      res.json({ isDirectUrl: false, results: enriched });
    } catch (err: any) {
      console.error("[Karaoke Search] Error:", err);
      res.status(500).json({ error: "ไม่สามารถค้นหาเพลงจาก YouTube ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง" });
    }
  });

  // 2. List currently server-cached song keys + 3-state manifest (complete/partial) for lobby badges
  app.get("/api/karaoke/cached-keys", async (_req, res) => {
    const manifest = await getFullKaraokeCacheManifest();
    res.json({ keys: Object.keys(manifest), manifest });
  });

  // 3. Resolve YouTube video + LRCLIB synced lyrics + check cache BEFORE charging any quota/credits
  app.post("/api/karaoke/resolve", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      const {
        curatedId,
        videoId: inputVideoId,
        verifiedVideoId,
        backupVideoIds,
        verifiedLrcId,
        title: inputTitle,
        artist: inputArtist,
        searchQuery,
        lrcTitle,
        lrcArtist,
        language: inputLanguage,
      } = req.body || {};

      // Check cache by curatedId or videoId immediately (Free users can open public Community songs!)
      const candidateKey = makeSongCacheKey({ curatedId, videoId: inputVideoId });
      if (
        !(await ensureKaraokeFullPageAccess(
          (req as any).authUser,
          res,
          curatedId ? undefined : candidateKey
        ))
      ) {
        return;
      }

      if (curatedId || inputVideoId) {
        const cached = await readServerCache(candidateKey);
        if (cached) {
          return res.json({ cached: true, song: cached });
        }
      }

      // Resolve YouTube video + backup embeddable video IDs
      let primaryVideo: any = null;
      let alternativeVideoIds: string[] = [];

      if (verifiedVideoId && typeof verifiedVideoId === "string" && /^[a-zA-Z0-9_-]{11}$/.test(verifiedVideoId)) {
        // Fast verified curated path: zero risk of flaky yt-search 404!
        primaryVideo = {
          videoId: verifiedVideoId,
          title: inputTitle || "Curated Song",
          artist: inputArtist || "",
          thumbnailUrl: `https://i.ytimg.com/vi/${verifiedVideoId}/hqdefault.jpg`,
          durationSec: 240,
          durationLabel: "",
          views: 0,
        };
        alternativeVideoIds = Array.isArray(backupVideoIds)
          ? backupVideoIds.filter((id: any) => typeof id === "string" && id !== verifiedVideoId).slice(0, 4)
          : [];
      } else if (inputVideoId) {
        primaryVideo = await lookupYouTubeVideoById(inputVideoId);
        // Also find 2-3 clean backup videos in case the primary video has embed disabled (error 101/150)
        try {
          const backups = await searchYouTubeVideos(
            `${stripParentheticalThai(inputTitle || primaryVideo.title)} lyric video`,
            5,
            { preferCleanStudio: true }
          );
          alternativeVideoIds = backups
            .map((v: any) => v.videoId)
            .filter((id: string) => id && id !== primaryVideo.videoId)
            .slice(0, 4);
        } catch {}
      } else {
        const q =
          searchQuery ||
          `${stripParentheticalThai(inputTitle || "")} ${stripParentheticalThai(inputArtist || "")} lyric video`;
        const candidates = await searchYouTubeVideos(q, 6, { preferCleanStudio: true });
        if (candidates.length === 0) {
          return res
            .status(404)
            .json({ error: "ไม่พบวิดีโอเพลงนี้บน YouTube กรุณาลองค้นหาด้วยชื่ออื่นหรือวางลิงก์โดยตรง" });
        }
        primaryVideo = candidates[0];
        alternativeVideoIds = candidates.slice(1, 5).map((v: any) => v.videoId);
      }

      const finalKey = makeSongCacheKey({ curatedId, videoId: primaryVideo.videoId });
      const secondCacheHit = await readServerCache(finalKey);
      if (secondCacheHit) {
        return res.json({ cached: true, song: secondCacheHit });
      }

      // Fetch synced lyrics from LRCLIB (exact verified ID first for curated songs!)
      const lyricTitle = lrcTitle || inputTitle || primaryVideo.title;
      const lyricArtist = lrcArtist || inputArtist || primaryVideo.artist;
      const requestedLang =
        typeof inputLanguage === "string" && inputLanguage.trim() && inputLanguage !== "auto"
          ? normalizeKaraokeLanguage(inputLanguage, "")
          : "";
      const expectedLangHint = requestedLang || undefined;

      let lrcCandidates: any[] = [];
      let bestCandidate: any = null;

      if (verifiedLrcId && Number(verifiedLrcId) > 0) {
        const exactLrc = await fetchLrclibById(Number(verifiedLrcId));
        if (exactLrc) {
          bestCandidate = exactLrc;
          if (exactLrc.duration > 30) {
            primaryVideo.durationSec = exactLrc.duration;
          }
          lrcCandidates = [exactLrc];
        }
      }

      if (!bestCandidate) {
        lrcCandidates = await searchLrclibCandidates(lyricTitle, lyricArtist, {
          expectedLanguage: expectedLangHint === "en" || expectedLangHint === "zh" ? expectedLangHint : undefined,
          targetDurationSec: primaryVideo.durationSec || 0,
        });
        bestCandidate = lrcCandidates[0] || null;
      }

      let rawLines: RawLyricLine[] = [];
      let isSynced = false;
      let lrcSource: "lrclib" | "plain" | "none" = "none";

      if (bestCandidate?.hasSynced && bestCandidate.syncedLyrics) {
        rawLines = parseSyncedLrc(bestCandidate.syncedLyrics, bestCandidate.duration || primaryVideo.durationSec || 240);
        isSynced = rawLines.length > 0;
        lrcSource = rawLines.length > 0 ? "lrclib" : "none";
      } else if (bestCandidate?.plainLyrics) {
        rawLines = parsePlainLyrics(bestCandidate.plainLyrics);
        isSynced = false;
        lrcSource = rawLines.length > 0 ? "plain" : "none";
      }

      const sampleText = rawLines.slice(0, 10).map((l) => l.text).join(" ") || `${lyricTitle} ${lyricArtist}`;
      const detectedLang = expectedLangHint
        ? expectedLangHint
        : detectKaraokeLanguageFromText(sampleText, "other");
      const langMeta = getKaraokeLanguageMeta(detectedLang);

      res.json({
        cached: false,
        resolved: {
          songKey: finalKey,
          curatedId: curatedId || undefined,
          videoId: primaryVideo.videoId,
          alternativeVideoIds,
          title: inputTitle || primaryVideo.title,
          artist: inputArtist || primaryVideo.artist,
          language: langMeta.code,
          languageLabel: langMeta.labelTh,
          thumbnailUrl: primaryVideo.thumbnailUrl,
          durationSec: primaryVideo.durationSec || bestCandidate?.duration || 240,
          isSynced,
          lrcSource,
          rawLines,
          lrcCandidates: lrcCandidates.map((c) => ({
            id: c.id,
            trackName: c.trackName,
            artistName: c.artistName,
            albumName: c.albumName,
            duration: c.duration,
            hasSynced: c.hasSynced,
            syncedLyrics: c.syncedLyrics,
            plainLyrics: c.plainLyrics,
          })),
        },
      });
    } catch (err: any) {
      console.error("[Karaoke Resolve] Error:", err);
      res.status(500).json({ error: err?.message || "ไม่สามารถโหลดข้อมูลเพลงได้" });
    }
  });

  // 4. Search alternative LRCLIB versions from inside Karaoke Studio
  app.post("/api/karaoke/lrc-search", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      if (!(await ensureKaraokeFullPageAccess((req as any).authUser, res))) return;
      const { title, artist, language, durationSec } = req.body || {};
      const safeTitle = String(title || "").trim().slice(0, 200);
      const safeArtist = String(artist || "").trim().slice(0, 200);
      if (!safeTitle) return res.status(400).json({ error: "Missing title" });
      const candidates = await searchLrclibCandidates(safeTitle, safeArtist, {
        expectedLanguage: language === "zh" || language === "en" ? language : undefined,
        targetDurationSec: Number(durationSec) || 0,
      });
      res.json({ candidates });
    } catch (err: any) {
      res.status(500).json({ error: "ค้นหาเวอร์ชันเนื้อเพลงไม่สำเร็จ" });
    }
  });

  // 5. Translate lyrics into natural Thai + Pinyin (for ZH) + extract Song Vocab Deck in ONE Gemini call
  app.post("/api/karaoke/translate", aiHeavyRateLimiter, async (req, res) => {
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const {
        songKey,
        curatedId,
        videoId,
        alternativeVideoIds,
        title,
        artist,
        language,
        languageLabel,
        difficulty,
        thumbnailUrl,
        durationSec,
        isSynced,
        lrcSource,
        rawLines,
        byokKey,
        useByokQuota,
        forceRetranslate,
        skipGlobalCacheWrite,
      } = req.body || {};

      if (!videoId || !Array.isArray(rawLines) || rawLines.length === 0) {
        return res.status(400).json({ error: "ไม่พบเนื้อเพลงสำหรับแปล กรุณาใส่เนื้อร้องหรือค้นหาเวอร์ชันเนื้อเพลงอื่น" });
      }

      const normalizedCuratedId = typeof curatedId === "string" ? curatedId.trim() : "";
      const curatedEntry = normalizedCuratedId ? CURATED_SONG_MAP.get(normalizedCuratedId) : undefined;
      const cleanVideoId = String(videoId || "").trim();
      const titleMatchesCurated = Boolean(
        curatedEntry &&
          String(title || "").trim().toLowerCase() === curatedEntry.title.trim().toLowerCase()
      );
      const videoMatchesCurated = Boolean(
        curatedEntry &&
          (!curatedEntry.verifiedVideoId ||
            cleanVideoId === curatedEntry.verifiedVideoId ||
            (Array.isArray(curatedEntry.backupVideoIds) &&
              curatedEntry.backupVideoIds.includes(cleanVideoId)))
      );
      // Strictly verify curated songs against our server-side catalog so arbitrary YouTube songs cannot spoof curatedId
      const isVerifiedCurated = Boolean(curatedEntry && titleMatchesCurated && videoMatchesCurated);

      const finalKey = isVerifiedCurated && curatedEntry
        ? makeSongCacheKey({ curatedId: curatedEntry.id })
        : makeSongCacheKey({ videoId: cleanVideoId });
      let verifiedUser: Awaited<ReturnType<typeof verifyFirebaseIdToken>> = null;
      let allowForceRetranslate = false;

      // Enforce Google Sign-In and full-page membership BEFORE returning cached or AI-translated songs
      verifiedUser = await verifyFirebaseIdToken(extractBearerToken(req));
      const isCommunitySong = !isVerifiedCurated && (await isPublicCommunityKaraokeSong(finalKey));
      if (!(await ensureKaraokeFullPageAccess(verifiedUser, res, isCommunitySong ? finalKey : undefined))) return;

      // Check existing cached record
      const existingCached = await readServerCache(finalKey);
      if (forceRetranslate) {
        const isCreator = Boolean(
          verifiedUser && existingCached?.createdByUid && existingCached.createdByUid === verifiedUser.uid
        );
        allowForceRetranslate = Boolean(
          verifiedUser && (isServerAdmin(verifiedUser) || isCreator || Boolean(skipGlobalCacheWrite))
        );
      }

      if (!allowForceRetranslate && existingCached) {
        const cachedAnalysis = analyzeKaraokeSongTranslationStatus(existingCached);
        const manifestEntry = computeKaraokeManifestEntry(existingCached);
        if (cachedAnalysis.isTranslated || manifestEntry) {
          return res.json({
            song: {
              ...existingCached,
              hasTranslation: cachedAnalysis.hasTranslation || Boolean(manifestEntry),
              hasReading: cachedAnalysis.hasReading,
              cacheStatus: manifestEntry?.status || "complete",
              translatedLines: manifestEntry?.translatedLines,
              totalLines: manifestEntry?.totalLines,
            },
            cached: true,
            usedByok: false,
          });
        }
      }

      // STRICT CACHE-ONLY FREE POLICY:
      // Every uncached song MUST pass server-authoritative BYOK quota check OR atomic 2-credit deduction.
      // Free users on public Community songs can still spend their own credits or BYOK quota.
      reservation = await reserveAiExecution(firestoreAdmin, verifiedUser!, {
        feature: "karaoke_translate",
        creditCost: 2,
        preferByok: Boolean(useByokQuota),
        byokKey,
        requireFullPageAccess: !isCommunitySong,
        featureLockedMessage: KARAOKE_LOCKED_MESSAGE,
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const executeWithByok = Boolean(reservation && reservation.ok && reservation.mode === "byok");
      const activeByokKey =
        reservation && reservation.ok && reservation.mode === "byok"
          ? reservation.cleanByokKey
          : null;

      const sampleLyricText = rawLines
        .slice(0, 12)
        .map((l: any) => String(l?.text || ""))
        .join(" ");
      const lang =
        isVerifiedCurated && curatedEntry
          ? curatedEntry.language
          : normalizeKaraokeLanguage(
              typeof language === "string" && language !== "auto" ? language : "",
              detectKaraokeLanguageFromText(sampleLyricText || String(title || ""), "other")
            );
      const safeCustomLabel =
        typeof languageLabel === "string" && languageLabel.trim()
          ? languageLabel.trim().slice(0, 40)
          : undefined;
      const langMeta = getKaraokeLanguageMeta(lang, safeCustomLabel);

      const cappedLines: RawLyricLine[] = rawLines.slice(0, 180);

      // Deduplicate identical lines to save ~45% tokens and keep free-tier responses fast & complete
      const uniqueTextMap = new Map<string, number>();
      const uniqueLines: Array<{ u: number; t: string }> = [];
      const lineToUniqueId: number[] = [];

      for (const line of cappedLines) {
        const norm = String(line.text || "").trim();
        let uid = uniqueTextMap.get(norm);
        if (uid === undefined) {
          uid = uniqueLines.length;
          uniqueTextMap.set(norm, uid);
          uniqueLines.push({ u: uid, t: norm });
        }
        lineToUniqueId.push(uid);
      }

      const authoritativeTitle = isVerifiedCurated && curatedEntry ? curatedEntry.title : String(title || "");
      const authoritativeArtist = isVerifiedCurated && curatedEntry ? curatedEntry.artist : String(artist || "");

      const isChinese = lang === "zh";
      const isThaiSong = lang === "th";
      const translationRuleEn = isThaiSong
        ? "clear, easy-to-understand Thai meaning/paraphrase (or natural English meaning + short Thai nuance) so learners understand the lyrics deeply."
        : "natural, poetic yet easy-to-understand Thai translation so Thai learners immediately grasp the real meaning.";

      const translationItemSchema = {
        type: Type.OBJECT,
        properties: {
          u: { type: Type.INTEGER },
          th: { type: Type.STRING },
          rd: { type: Type.STRING },
        },
        required: ["u", "th", "rd"],
      };

      const vocabDeckSchema = {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            word: { type: Type.STRING },
            reading: { type: Type.STRING },
            meaningTh: { type: Type.STRING },
            partOfSpeech: { type: Type.STRING },
            exampleLine: { type: Type.STRING },
            noteTh: { type: Type.STRING },
          },
          required: ["word", "meaningTh", "exampleLine"],
        },
      };

      // Smart chunking: songs with > 25 unique lines are split into 25-line chunks (usually 1-2 requests/song)
      // with a 600ms inter-chunk pause to stay well under BYOK RPM limits while keeping latency low.
      const CHUNK_THRESHOLD = 25;
      const CHUNK_SIZE = 25;
      const chunks: Array<Array<{ u: number; t: string }>> = [];
      if (uniqueLines.length <= CHUNK_THRESHOLD) {
        chunks.push(uniqueLines);
      } else {
        for (let i = 0; i < uniqueLines.length; i += CHUNK_SIZE) {
          chunks.push(uniqueLines.slice(i, i + CHUNK_SIZE));
        }
      }

      const transByUnique = new Map<number, { th: string; rd: string }>();
      let parsedVocabDeck: any[] = [];
      let lastAiRes: { text: string; usedByok: boolean; modelUsed: string } = {
        text: "",
        usedByok: executeWithByok,
        modelUsed: "gemini-3.5-flash-lite",
      };

      for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
        if (chunkIdx > 0) {
          await new Promise((r) => setTimeout(r, 600));
        }
        const chunkLines = chunks[chunkIdx];
        const includeVocab = chunkIdx === 0;
        const idxList = chunkLines.map((c) => c.u);
        const prompt = `You are an expert ${langMeta.labelEn}-to-Thai song lyric translator and language teacher.
Song: "${authoritativeTitle}" by "${authoritativeArtist}"
Language: ${langMeta.labelEn} (${langMeta.code})

Task:
1. For EVERY item in "uniqueLines", provide:
   - "th": ${translationRuleEn}
   - "rd": ${langMeta.readingInstructionEn} for EVERY single line (never leave empty!).${
     includeVocab
       ? `\n2. Extract 6 to 10 high-value, useful vocabulary words, idioms, or phrases from this song into "vocabDeck" for language study (with pronunciation reading, Thai meaning, part of speech, exact lyric quote, and a brief 1-sentence Thai usage tip).`
       : ""
   }

Return STRICT JSON matching the schema. Every "u" index in [${idxList[0]}..${idxList[idxList.length - 1]}] MUST appear in "translations".

uniqueLines:
${JSON.stringify(chunkLines)}`;

        const chunkRes = await generateContentWithByokFallback({
          contents: prompt,
          useByokQuota: executeWithByok,
          strictByokOnly: executeWithByok,
          byokKey: activeByokKey,
          byokProfile: "flash38",
          byokThinkingLevel: ThinkingLevel.LOW,
          serverDefaultModel: "gemini-3.5-flash-lite",
          serverThinkingLevel: ThinkingLevel.LOW,
          getServerClient: !executeWithByok ? getServerGeminiClient : undefined,
          config: {
            responseMimeType: "application/json",
            responseSchema: includeVocab
              ? {
                  type: Type.OBJECT,
                  properties: {
                    translations: { type: Type.ARRAY, items: translationItemSchema },
                    vocabDeck: vocabDeckSchema,
                  },
                  required: ["translations", "vocabDeck"],
                }
              : {
                  type: Type.OBJECT,
                  properties: {
                    translations: { type: Type.ARRAY, items: translationItemSchema },
                  },
                  required: ["translations"],
                },
          },
        });

        lastAiRes = chunkRes;
        const parsedChunk = safeParseGeminiJson(chunkRes.text || "{}");
        if (Array.isArray(parsedChunk.translations)) {
          for (const item of parsedChunk.translations) {
            if (typeof item?.u === "number") {
              transByUnique.set(item.u, {
                th: String(item.th || "").trim(),
                rd: String(item.rd || item.py || "").trim(),
              });
            }
          }
        }
        if (includeVocab && Array.isArray(parsedChunk.vocabDeck)) {
          parsedVocabDeck = parsedChunk.vocabDeck;
        }
      }

      const aiRes = lastAiRes;
      const parsed = { vocabDeck: parsedVocabDeck };

      const translatedLines = cappedLines.map((line, idx) => {
        const uid = lineToUniqueId[idx];
        const tr = transByUnique.get(uid);
        const rawText = String(line.text || "");
        const readingVal = tr?.rd || (/^[a-zA-Z0-9\s'".,!?()-]+$/.test(rawText) ? rawText : "");
        const thaiVal = tr?.th || "";
        const pinyinVal = isChinese ? readingVal : undefined;
        const aiProof = thaiVal
          ? signAiTranslationProof({
              scope: "karaoke",
              itemKey: finalKey,
              originalText: rawText,
              thaiTranslation: thaiVal,
              reading: readingVal,
              pinyin: pinyinVal,
            })
          : undefined;
        return {
          index: idx,
          timeSec: Number(line.timeSec),
          endSec: Number(line.endSec),
          text: rawText,
          reading: readingVal,
          pinyin: pinyinVal,
          thaiTranslation: thaiVal,
          ...(aiProof ? { aiProof } : {}),
        };
      });

      const translatedAnalysis = analyzeKaraokeSongTranslationStatus({
        lines: translatedLines,
        language: langMeta.code,
      });

      const vocabDeck = Array.isArray(parsed.vocabDeck)
        ? parsed.vocabDeck.slice(0, 12).map((v: any) => ({
            word: String(v.word || "").trim(),
            reading: v.reading ? String(v.reading).trim() : "",
            meaningTh: String(v.meaningTh || "").trim(),
            partOfSpeech: v.partOfSpeech ? String(v.partOfSpeech).trim() : "",
            exampleLine: String(v.exampleLine || "").trim(),
            noteTh: v.noteTh ? String(v.noteTh).trim() : "",
          }))
        : [];

      const now = Date.now();
      const songRecord: KaraokeSongRecord = {
        songKey: finalKey,
        curatedId: isVerifiedCurated && curatedEntry ? curatedEntry.id : undefined,
        videoId: cleanVideoId,
        alternativeVideoIds: Array.isArray(alternativeVideoIds) ? alternativeVideoIds.slice(0, 5) : [],
        title: authoritativeTitle || "Untitled Song",
        artist: authoritativeArtist || "Unknown Artist",
        language: langMeta.code,
        languageLabel: langMeta.labelTh,
        difficulty: isVerifiedCurated && curatedEntry ? curatedEntry.difficulty : difficulty || undefined,
        thumbnailUrl: thumbnailUrl || `https://i.ytimg.com/vi/${cleanVideoId}/hqdefault.jpg`,
        durationSec: Number(durationSec) || 240,
        isSynced: Boolean(isSynced),
        lrcSource: lrcSource || "lrclib",
        hasTranslation: translatedAnalysis.hasTranslation,
        hasReading: translatedAnalysis.hasReading,
        isPublishedToCommunity: Boolean(isVerifiedCurated ? false : isCommunitySong || !skipGlobalCacheWrite),
        lines: translatedLines,
        vocabDeck,
        playCount: 1,
        cachedAt: existingCached?.cachedAt || now,
        updatedAt: now,
        createdByUid: existingCached?.createdByUid || verifiedUser!.uid,
      };

      if (!skipGlobalCacheWrite || isVerifiedCurated) {
        await writeServerCache(stripAiProofFromKaraokeRecord(songRecord));
        const manifestEntry = computeKaraokeManifestEntry(songRecord);
        if (manifestEntry) {
          firestoreManifestCache[songRecord.songKey] = manifestEntry;
        }
      }
      const billing = reservation && reservation.ok ? await reservation.commitSuccess() : null;

      res.json({
        song: songRecord,
        cached: false,
        usedByok: aiRes.usedByok,
        isCuratedFree: false,
        modelUsed: aiRes.modelUsed,
        subscription: billing?.subscription || undefined,
        byokUsage: billing?.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) {
        await reservation.rollback();
      }
      const wasByokAttempt = Boolean(
        reservation && reservation.ok && reservation.mode === "byok"
      );
      if (
        err instanceof AiServiceUnavailableError ||
        err instanceof AiTimeoutError ||
        isTransientUnavailableError(err) ||
        isTimeoutError(err) ||
        isQuotaOrRateLimitError(err)
      ) {
        const diag = getErrorDiagnosticSummary(err);
        void recordSystemErrorLog(firestoreAdmin, {
          source: "karaoke",
          severity: "warn",
          message: `[karaoke_translate:${wasByokAttempt ? "BYOK" : "Server"}] ${diag}`,
          route: "/api/karaoke/translate",
          uid: (req as any).authUser?.uid,
        });
      }
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถแปลเพลงได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest: wasByokAttempt,
          byokQuotaMessage:
            "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่แล้วลองใหม่อีกครั้งครับ",
        }
      );
      console.error("[Karaoke Translate] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 5b. Targeted AI translation + reading for 1 or specific missing/edited lyric lines (fast, preserves all other lines)
  // Uses BYOK key (karaoke_explain quota) OR atomic 1-credit deduction on server
  app.post("/api/karaoke/translate-lines", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser;
    const reqPaidWithCredits = Boolean(req.body?.paidWithCredits);
    const reqByok = typeof req.body?.byokKey === "string" ? req.body.byokKey.trim() : "";
    const wasByokRequest = Boolean(!reqPaidWithCredits && reqByok.length > 15);
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const { title, artist, language, languageLabel, lines } = req.body || {};
      if (!Array.isArray(lines) || lines.length === 0) {
        return res.status(400).json({ error: "กรุณาระบุท่อนเพลงที่ต้องการแปลอย่างน้อย 1 ท่อน" });
      }

      const sanitizedTargets = lines
        .slice(0, 80)
        .map((item: any) => ({
          index: Number(item?.index),
          text: String(item?.text || "").trim().slice(0, 400),
        }))
        .filter((item: { index: number; text: string }) => Number.isInteger(item.index) && item.index >= 0 && item.text.length > 0);

      if (sanitizedTargets.length === 0) {
        return res.status(400).json({ error: "ไม่พบข้อความเนื้อเพลงในท่อนที่เลือกครับ" });
      }

      const cleanSongKeyEarly =
        typeof req.body?.songKey === "string" ? req.body.songKey.trim().slice(0, 128) : "";
      const isCommunityTarget = cleanSongKeyEarly
        ? await isPublicCommunityKaraokeSong(cleanSongKeyEarly)
        : false;

      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "karaoke_explain",
        creditCost: 1,
        preferByok: wasByokRequest,
        byokKey: reqByok,
        requireFullPageAccess: !isCommunityTarget,
        featureLockedMessage: KARAOKE_LOCKED_MESSAGE,
        requireExplicitCreditConsent: true,
        explicitCreditConsent: reqPaidWithCredits,
        missingConsentStatus: 403,
        missingConsentPayload: {
          byokRequired: true,
          error:
            "ต้องเชื่อมคีย์ฟรี BYOK หรือใช้ 1 เครดิตเพื่อแปลเฉพาะท่อนที่ยังไม่มีคำแปลครับ",
        },
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const sampleText = sanitizedTargets.slice(0, 8).map((l) => l.text).join(" ");
      const lang = normalizeKaraokeLanguage(
        typeof language === "string" && language !== "auto" ? language : "",
        detectKaraokeLanguageFromText(sampleText || String(title || ""), "other")
      );
      const safeCustomLabel =
        typeof languageLabel === "string" && languageLabel.trim()
          ? languageLabel.trim().slice(0, 40)
          : undefined;
      const langMeta = getKaraokeLanguageMeta(lang, safeCustomLabel);
      const isChinese = lang === "zh";
      const isThaiSong = lang === "th";

      // Deduplicate identical requested lines to keep prompt ultra-fast & compact
      const uniqueMap = new Map<string, number>();
      const uniqueItems: Array<{ u: number; t: string }> = [];
      const targetToUnique: number[] = [];

      for (const item of sanitizedTargets) {
        let uid = uniqueMap.get(item.text);
        if (uid === undefined) {
          uid = uniqueItems.length;
          uniqueMap.set(item.text, uid);
          uniqueItems.push({ u: uid, t: item.text });
        }
        targetToUnique.push(uid);
      }

      const safeTitle = String(title || "Song").trim().slice(0, 160);
      const safeArtist = String(artist || "").trim().slice(0, 160);

      // Chunk missing-line batches (>25 lines) into 25-line chunks with a 600ms inter-chunk pause
      const LINE_CHUNK_SIZE = 25;
      const itemChunks: Array<Array<{ u: number; t: string }>> = [];
      if (uniqueItems.length <= 25) {
        itemChunks.push(uniqueItems);
      } else {
        for (let i = 0; i < uniqueItems.length; i += LINE_CHUNK_SIZE) {
          itemChunks.push(uniqueItems.slice(i, i + LINE_CHUNK_SIZE));
        }
      }

      const transByUnique = new Map<number, { th: string; rd: string }>();
      let aiRes: { text: string; usedByok: boolean; modelUsed: string } = {
        text: "",
        usedByok: reservation.mode === "byok",
        modelUsed: "gemini-3.5-flash-lite",
      };

      for (let chunkIdx = 0; chunkIdx < itemChunks.length; chunkIdx++) {
        if (chunkIdx > 0) {
          await new Promise((r) => setTimeout(r, 600));
        }
        const chunkItems = itemChunks[chunkIdx];
        const prompt = `You are an expert ${langMeta.labelEn}-to-Thai song lyric translator and language teacher.
Song: "${safeTitle}"${safeArtist ? ` by "${safeArtist}"` : ""}
Language: ${langMeta.labelEn} (${langMeta.code})

Task:
For EVERY item in "uniqueLines", provide:
- "th": ${
          isThaiSong
            ? "clear, easy-to-understand Thai meaning/paraphrase (or natural English meaning + short Thai nuance)."
            : "natural, poetic yet easy-to-understand Thai translation so Thai learners immediately grasp the real meaning."
        }
- "rd": ${langMeta.readingInstructionEn} for EVERY single line (never leave empty!).

Return STRICT JSON matching the schema. Every "u" index in [${chunkItems[0].u}..${chunkItems[chunkItems.length - 1].u}] MUST appear in "translations".

uniqueLines:
${JSON.stringify(chunkItems)}`;

        aiRes = await generateContentWithByokFallback({
          contents: prompt,
          useByokQuota: reservation.mode === "byok",
          strictByokOnly: reservation.mode === "byok",
          byokKey: reservation.mode === "byok" ? reservation.cleanByokKey : null,
          byokProfile: "flash_lite",
          byokThinkingLevel: ThinkingLevel.LOW,
          serverDefaultModel: "gemini-3.5-flash-lite",
          serverThinkingLevel: ThinkingLevel.LOW,
          getServerClient: reservation.mode === "credits" ? getServerGeminiClient : undefined,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                translations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      u: { type: Type.INTEGER },
                      th: { type: Type.STRING },
                      rd: { type: Type.STRING },
                    },
                    required: ["u", "th", "rd"],
                  },
                },
              },
              required: ["translations"],
            },
          },
        });

        const parsed = safeParseGeminiJson(aiRes.text || "{}");
        if (Array.isArray(parsed.translations)) {
          for (const row of parsed.translations) {
            if (typeof row?.u === "number") {
              transByUnique.set(row.u, {
                th: String(row.th || "").trim(),
                rd: String(row.rd || row.py || "").trim(),
              });
            }
          }
        }
      }

      const cleanSongKey = typeof req.body?.songKey === "string" ? req.body.songKey.trim().slice(0, 128) : "";
      const skipGlobalCache = Boolean(req.body?.skipGlobalCache);

      const translations = sanitizedTargets.map((target, idx) => {
        const tr = transByUnique.get(targetToUnique[idx]);
        const readingVal = tr?.rd || (/^[a-zA-Z0-9\s'".,!?()-]+$/.test(target.text) ? target.text : "");
        const thaiVal = tr?.th || "";
        const pinyinVal = isChinese ? readingVal : undefined;
        const aiProof =
          cleanSongKey && thaiVal
            ? signAiTranslationProof({
                scope: "karaoke",
                itemKey: cleanSongKey,
                originalText: target.text,
                thaiTranslation: thaiVal,
                reading: readingVal,
                pinyin: pinyinVal,
              })
            : undefined;
        return {
          index: target.index,
          thaiTranslation: thaiVal,
          reading: readingVal,
          pinyin: pinyinVal,
          aiProof,
        };
      });

      // Merge newly translated lines back into global shared cache if songKey matches an existing cached song
      // (skipped when skipGlobalCache is set so non-creators can explicitly push AI translations via /community/merge-ai-translations)
      let updatedManifestEntry: KaraokeCacheManifestEntry | null = null;
      if (cleanSongKey && !skipGlobalCache) {
        try {
          const existing = await readServerCache(cleanSongKey);
          if (existing && Array.isArray(existing.lines) && existing.lines.length > 0) {
            const patchByIdx = new Map(translations.map((t) => [t.index, t]));
            const mergedLines = existing.lines.map((line: any, i: number) => {
              const patch = patchByIdx.get(i);
              if (!patch) return line;
              const nextReading = patch.reading || line.reading || line.pinyin || "";
              return {
                ...line,
                thaiTranslation: patch.thaiTranslation || line.thaiTranslation || "",
                reading: nextReading || undefined,
                pinyin: isChinese ? patch.pinyin || nextReading || line.pinyin : line.pinyin,
              };
            });
            const mergedAnalysis = analyzeKaraokeSongTranslationStatus({
              lines: mergedLines,
              language: existing.language,
            });
            const mergedSong: KaraokeSongRecord = {
              ...existing,
              lines: mergedLines,
              hasTranslation: mergedAnalysis.hasTranslation,
              hasReading: mergedAnalysis.hasReading,
              updatedAt: Date.now(),
            };
            await writeServerCache(stripAiProofFromKaraokeRecord(mergedSong));
            updatedManifestEntry = computeKaraokeManifestEntry(mergedSong);
            if (updatedManifestEntry) {
              firestoreManifestCache[cleanSongKey] = updatedManifestEntry;
            }
          }
        } catch (mergeErr) {
          console.warn("[Karaoke Translate Lines] Global cache merge skipped:", mergeErr);
        }
      }

      const billing = await reservation.commitSuccess();
      return res.json({
        translations,
        cacheEntry: updatedManifestEntry || undefined,
        usedByok: aiRes.usedByok,
        modelUsed: aiRes.modelUsed,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) {
        await reservation.rollback();
      }
      if (
        err instanceof AiServiceUnavailableError ||
        err instanceof AiTimeoutError ||
        isTransientUnavailableError(err) ||
        isTimeoutError(err) ||
        isQuotaOrRateLimitError(err)
      ) {
        const diag = getErrorDiagnosticSummary(err);
        void recordSystemErrorLog(firestoreAdmin, {
          source: "karaoke",
          severity: "warn",
          message: `[karaoke_translate_lines:${wasByokRequest ? "BYOK" : "Server"}] ${diag}`,
          route: "/api/karaoke/translate-lines",
          uid: authUser?.uid,
        });
      }
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถแปลท่อนเพลงนี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest,
          byokQuotaMessage:
            "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 1 เครดิตเพื่อแปลท่อนนี้ต่อครับ",
        }
      );
      console.error("[Karaoke Translate Lines] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 6. Tap-to-Explain a word/phrase inside a lyric line
  // Uses BYOK key (free 100/day, server-enforced) OR atomic 1-credit deduction on server
  app.post("/api/karaoke/explain-word", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser;
    const reqPaidWithCredits = Boolean(req.body?.paidWithCredits);
    const reqByok = typeof req.body?.byokKey === "string" ? req.body.byokKey.trim() : "";
    const wasByokRequest = Boolean(!reqPaidWithCredits && reqByok.length > 15);
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const { word, lineText, language, songKey } = req.body || {};
      const cleanWord = String(word || "").trim().slice(0, 120);
      if (!cleanWord) return res.status(400).json({ error: "Missing word" });

      const cleanExplainKey = typeof songKey === "string" ? songKey.trim().slice(0, 128) : "";
      const isCommunityExplain = cleanExplainKey
        ? await isPublicCommunityKaraokeSong(cleanExplainKey)
        : false;

      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "karaoke_explain",
        creditCost: 1,
        preferByok: wasByokRequest,
        byokKey: reqByok,
        requireFullPageAccess: !isCommunityExplain,
        featureLockedMessage: KARAOKE_LOCKED_MESSAGE,
        requireExplicitCreditConsent: true,
        explicitCreditConsent: reqPaidWithCredits,
        missingConsentStatus: 403,
        missingConsentPayload: {
          byokRequired: true,
          error:
            "ต้องเชื่อมคีย์ฟรี BYOK (โควตาฟรี 100 คำตามรอบแพ็กเกจ) หรือใช้ 1 เครดิตในแอปเพื่อใช้ AI อธิบายคำนอกพจนานุกรม (คำในคลังศัพท์และพจนานุกรมในแอปยังดูได้ฟรีตลอด)",
        },
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const explainLangMeta = getKaraokeLanguageMeta(
        typeof language === "string" ? language : detectKaraokeLanguageFromText(`${cleanWord} ${lineText || ""}`, "en")
      );
      const safeLine = String(lineText || "").trim().slice(0, 300);
      const prompt = `Explain the ${explainLangMeta.labelEn} word or phrase in Thai for a learner listening to a song.
Target word/phrase: ${JSON.stringify(cleanWord)}
Lyric line context: ${JSON.stringify(safeLine)}

Rules:
- Respond ONLY with valid JSON matching the schema.
- Keep explanations concise, natural Thai, friendly, and accurate to this lyric context.`;

      const explainSchema = {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING },
          reading: {
            type: Type.STRING,
            description: explainLangMeta.readingInstructionEn,
          },
          meaningTh: { type: Type.STRING, description: "concise Thai meaning" },
          contextExplanationTh: {
            type: Type.STRING,
            description: "1-2 short Thai sentences explaining nuance, slang, or grammar in this exact lyric",
          },
          example: {
            type: Type.STRING,
            description: "1 short natural example sentence with Thai translation",
          },
        },
        required: ["word", "reading", "meaningTh", "contextExplanationTh", "example"],
      };

      const aiRes = await generateContentWithByokFallback({
        contents: prompt,
        useByokQuota: reservation.mode === "byok",
        strictByokOnly: reservation.mode === "byok",
        byokKey: reservation.mode === "byok" ? reservation.cleanByokKey : null,
        byokProfile: "flash_lite",
        byokThinkingLevel: ThinkingLevel.LOW,
        serverDefaultModel: "gemini-3.5-flash-lite",
        serverThinkingLevel: ThinkingLevel.LOW,
        getServerClient: reservation.mode === "credits" ? getServerGeminiClient : undefined,
        config: {
          responseMimeType: "application/json",
          responseSchema: explainSchema,
        },
      });

      const parsed = safeParseGeminiJson(aiRes.text || "{}");
      const billing = await reservation.commitSuccess();
      return res.json({
        word: String(parsed?.word || cleanWord),
        reading: parsed?.reading ? String(parsed.reading) : "",
        meaningTh: String(parsed?.meaningTh || "ไม่พบคำแปล"),
        contextExplanationTh: String(parsed?.contextExplanationTh || ""),
        example: parsed?.example ? String(parsed.example) : "",
        usedByok: aiRes.usedByok,
        modelUsed: aiRes.modelUsed,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) {
        await reservation.rollback();
      }
      if (
        err instanceof AiServiceUnavailableError ||
        err instanceof AiTimeoutError ||
        isTransientUnavailableError(err) ||
        isTimeoutError(err) ||
        isQuotaOrRateLimitError(err)
      ) {
        const diag = getErrorDiagnosticSummary(err);
        void recordSystemErrorLog(firestoreAdmin, {
          source: "karaoke",
          severity: "warn",
          message: `[karaoke_explain:${wasByokRequest ? "BYOK" : "Server"}] ${diag}`,
          route: "/api/karaoke/explain-word",
          uid: authUser?.uid,
        });
      }
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถอธิบายคำศัพท์นี้ได้ชั่วคราว กรุณาลองแตะใหม่อีกครั้ง",
        {
          wasByokRequest,
          byokQuotaMessage:
            "คีย์ฟรี BYOK ติดลิมิตชั่วคราว (429) คุณสามารถรอสักครู่หรือใช้ 1 เครดิตในแอปเพื่อดูคำอธิบายต่อได้ทันที",
        }
      );
      console.error("[Karaoke Explain-Word] Error:", err?.message || err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 7. Strict AI-Translation-Only Community Contribution for Karaoke (Fill-Missing-Only, Cryptographically Verified)
  // NEVER touches lyrics text, timestamps, word-sync, line order, or already-translated lines!
  app.post("/api/karaoke/community/merge-ai-translations", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      const { songKey, translations } = req.body || {};
      const cleanSongKey = String(songKey || "").trim();
      if (!cleanSongKey || !/^[a-zA-Z0-9_-]{3,128}$/.test(cleanSongKey)) {
        return res.status(400).json({ error: "Invalid songKey" });
      }
      if (!Array.isArray(translations) || translations.length === 0) {
        return res.status(400).json({ error: "ไม่พบคำแปลจาก AI ที่ต้องการอัปเดตลงชุมชนครับ" });
      }

      const isPublished = await isPublicCommunityKaraokeSong(cleanSongKey);
      if (!isPublished) {
        return res.status(404).json({ error: "เพลงนี้ยังไม่ได้แชร์ลงชุมชนครับ กรุณากดปุ่ม 'แชร์ลงชุมชน' ก่อน" });
      }

      type VerifiedKaraokePatch = {
        index?: number;
        normText: string;
        thaiTranslation: string;
        reading?: string;
        pinyin?: string;
      };
      const verifiedByIdx = new Map<number, VerifiedKaraokePatch>();
      const verifiedByNorm = new Map<string, VerifiedKaraokePatch[]>();
      let rejectedCount = 0;

      for (const item of translations.slice(0, 260)) {
        const origText = String(item?.text || "").trim();
        const thai = String(item?.thaiTranslation || "").trim();
        const reading = item?.reading ? String(item.reading).trim() : "";
        const pinyin = item?.pinyin ? String(item.pinyin).trim() : "";
        const proof = item?.aiProof;

        const valid = verifyAiTranslationProof(
          {
            scope: "karaoke",
            itemKey: cleanSongKey,
            originalText: origText,
            thaiTranslation: thai,
            reading: reading || undefined,
            pinyin: pinyin || undefined,
          },
          proof
        );

        if (!valid) {
          rejectedCount += 1;
          continue;
        }
        const nk = normalizeProofLineText(origText);
        if (!nk) continue;
        const patch: VerifiedKaraokePatch = {
          index: Number.isInteger(Number(item?.index)) ? Number(item.index) : undefined,
          normText: nk,
          thaiTranslation: thai.slice(0, 700),
          reading: reading ? reading.slice(0, 500) : undefined,
          pinyin: pinyin ? pinyin.slice(0, 500) : undefined,
        };
        if (typeof patch.index === "number" && patch.index >= 0) {
          verifiedByIdx.set(patch.index, patch);
        }
        if (!verifiedByNorm.has(nk)) verifiedByNorm.set(nk, []);
        verifiedByNorm.get(nk)!.push(patch);
      }

      if (verifiedByNorm.size === 0) {
        return res.status(403).json({
          error:
            "สามารถอัปเดตลงชุมชนได้เฉพาะคำแปลที่สร้างจาก AI ของระบบเท่านั้นครับ (คำแปลที่พิมพ์เองจะถูกเก็บในบัญชีส่วนตัว)",
        });
      }

      const existing = await readServerCache(cleanSongKey);
      if (!existing || !Array.isArray(existing.lines) || existing.lines.length === 0) {
        return res.status(404).json({ error: "ไม่พบข้อมูลเนื้อเพลงต้นฉบับในชุมชนครับ" });
      }

      const hasNonDash = (v?: string) => {
        const s = String(v || "").trim();
        return s.length > 0 && !/^[-–—.…\s]+$/.test(s);
      };
      const isChinese = existing.language === "zh";
      let updatedCount = 0;
      let skippedAlreadyTranslatedCount = 0;

      // Strict Fill-Missing-Only merge: preserve text, timeSec, endSec, words, order, and existing translations!
      const mergedLines = existing.lines.map((line: any, idx: number) => {
        const nk = normalizeProofLineText(line.text || "");
        const idxCand = verifiedByIdx.get(idx);
        const patch =
          idxCand && idxCand.normText === nk
            ? idxCand
            : verifiedByNorm.get(nk)?.[0];
        if (!patch) return line;

        if (hasNonDash(line.thaiTranslation)) {
          skippedAlreadyTranslatedCount += 1;
          return line;
        }

        updatedCount += 1;
        const nextReading = hasNonDash(line.reading)
          ? line.reading
          : patch.reading || line.reading || line.pinyin || "";
        return {
          ...line,
          thaiTranslation: patch.thaiTranslation,
          reading: nextReading || undefined,
          pinyin: isChinese
            ? hasNonDash(line.pinyin)
              ? line.pinyin
              : patch.pinyin || nextReading || line.pinyin
            : line.pinyin,
        };
      });

      const mergedAnalysis = analyzeKaraokeSongTranslationStatus({
        lines: mergedLines,
        language: existing.language,
      });
      const now = Date.now();
      const mergedSong: KaraokeSongRecord = {
        ...existing,
        lines: mergedLines,
        hasTranslation: mergedAnalysis.hasTranslation,
        hasReading: mergedAnalysis.hasReading,
        isPublishedToCommunity: true,
        updatedAt: now,
      };

      const cacheEntry = computeKaraokeManifestEntry(mergedSong);
      if (updatedCount > 0) {
        await writeServerCache(stripAiProofFromKaraokeRecord(mergedSong));
        if (cacheEntry) {
          firestoreManifestCache[cleanSongKey] = cacheEntry;
        }
        if (firestoreAdmin) {
          await firestoreAdmin
            .collection("karaoke_community_index")
            .doc(cleanSongKey)
            .set(
              {
                hasTranslation: mergedAnalysis.hasTranslation,
                hasReading: mergedAnalysis.hasReading,
                updatedAt: now,
              },
              { merge: true }
            )
            .catch(() => {});
        }
      }

      return res.json({
        ok: true,
        updatedCount,
        skippedAlreadyTranslatedCount,
        rejectedCount,
        song: mergedSong,
        cacheEntry: cacheEntry || undefined,
      });
    } catch (err: any) {
      console.error("[Karaoke Community Merge AI Translations] Error:", err);
      return res.status(500).json({ error: "ไม่สามารถอัปเดตคำแปลลงชุมชนได้ในขณะนี้ครับ" });
    }
  });
}
