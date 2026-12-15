import type express from "express";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import ytSearch from "yt-search";
import {
  AiServiceUnavailableError,
  AiTimeoutError,
  formatAiRouteError,
  generateContentWithByokFallback,
  getErrorDiagnosticSummary,
  isQuotaOrRateLimitError,
  isTimeoutError,
  isTransientUnavailableError,
} from "./byokGeminiHelper";
import { requireFirebaseAuth, type VerifiedAuthUser } from "./authMiddleware";
import { aiHeavyRateLimiter, proxyRateLimiter } from "./rateLimiter";
import {
  hasServerFullPageAccess,
  isServerAdmin,
  loadEffectiveServerSubscription,
} from "./billingService";
import { reserveAiExecution } from "./aiBillingGuard";
import { recordSystemErrorLog } from "./commercialRoutes";
import {
  detectKaraokeLanguageFromText,
  getKaraokeLanguageMeta,
  normalizeKaraokeLanguage,
} from "../utils/karaokeUtils";
import { CURATED_CINEMA_CLIPS } from "../data/cinema/curatedClips";
import {
  CINEMA_CHUNK_DURATION_SEC,
  CINEMA_SUBTITLE_PACK_CREDITS,
  CINEMA_SUBTITLE_PACK_MAX_CHARS,
  CINEMA_SUBTITLE_PACK_MAX_LINES,
  type CinemaCacheManifestEntry,
  type CinemaCaptionFetchStatus,
  type CinemaCategory,
  type CinemaChunkData,
  type CinemaClipSummary,
  type CinemaLine,
  type CinemaRawCaptionLine,
} from "../types/cinema";

const CINEMA_LOCKED_MESSAGE =
  "ฟีเจอร์โรงหนังภาษาเปิดให้เฉพาะสมาชิก กรุณาอัปเกรดแพ็กเกจ (เริ่มต้น 69฿) หรือปลดล็อกทุกหน้าตลอดชีพเพื่อใช้งาน";

class SimpleTtlCache<T> {
  private map = new Map<string, { value: T; expiresAt: number }>();
  constructor(private maxSize: number, private ttlMs: number) {}
  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T) {
    if (this.map.has(key)) this.map.delete(key);
    if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}

interface CaptionTrackMeta {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  name?: string;
}

interface ProbedCaptionsResult {
  hasCaptions: boolean;
  captionLangs: string[];
  tracks: CaptionTrackMeta[];
  durationSec?: number;
  title?: string;
  channel?: string;
}

const captionProbeCache = new SimpleTtlCache<ProbedCaptionsResult>(300, 15 * 60 * 1000);
const ytSearchCache = new SimpleTtlCache<any[]>(150, 10 * 60 * 1000);
const chunkMemoryCache = new SimpleTtlCache<CinemaChunkData>(400, 60 * 60 * 1000);

interface CachedRawCaptionsRecord {
  lines: CinemaRawCaptionLine[];
  lang: string;
  availableLangs: string[];
  source: "supadata" | "youtube_cc" | "gemini_youtube";
  cachedAt: number;
}

type SupadataFetchResult =
  | {
      status: "ok";
      lines: CinemaRawCaptionLine[];
      lang: string;
      availableLangs: string[];
    }
  | {
      status: "no_native_cc" | "quota_exhausted" | "missing_api_key" | "unavailable";
      lines: [];
      lang: string;
      availableLangs: string[];
    };

let supadataExhaustedUntil = 0;

/**
 * Fetch native YouTube captions via Supadata API (mode=native ONLY -> strictly 1 credit per video,
 * never triggers expensive AI audio generation). Strictly validates 11-char YouTube ID to prevent SSRF.
 */
async function fetchSupadataYouTubeTranscript(
  videoId: string,
  preferredLang?: string
): Promise<SupadataFetchResult> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return { status: "unavailable", lines: [], lang: "", availableLangs: [] };
  }
  const apiKey = String(process.env.SUPADATA_API_KEY || "").trim();
  if (!apiKey) {
    return { status: "missing_api_key", lines: [], lang: "", availableLangs: [] };
  }
  if (Date.now() < supadataExhaustedUntil) {
    return { status: "quota_exhausted", lines: [], lang: "", availableLangs: [] };
  }

  try {
    const qs = new URLSearchParams({
      url: `https://www.youtube.com/watch?v=${videoId}`,
      mode: "native",
      text: "false",
    });
    const cleanLang = String(preferredLang || "").trim().toLowerCase();
    if (["en", "zh", "ja", "ko", "fr", "es", "de"].includes(cleanLang)) {
      qs.set("lang", cleanLang);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    const resp = await fetch(`https://api.supadata.ai/v1/transcript?${qs.toString()}`, {
      method: "GET",
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (resp.status === 402) {
      // Monthly quota reached — circuit-break for 15 minutes so users get immediate graceful fallback
      supadataExhaustedUntil = Date.now() + 15 * 60 * 1000;
      console.warn("[Cinema Supadata] Monthly quota exhausted (402); enabling graceful fallback.");
      return { status: "quota_exhausted", lines: [], lang: "", availableLangs: [] };
    }
    if (resp.status === 429) {
      console.warn("[Cinema Supadata] Rate limited (429); enabling graceful fallback.");
      return { status: "quota_exhausted", lines: [], lang: "", availableLangs: [] };
    }
    if (resp.status === 206 || resp.status === 404) {
      return { status: "no_native_cc", lines: [], lang: "", availableLangs: [] };
    }
    if (resp.status === 401 || resp.status === 403) {
      console.warn(`[Cinema Supadata] Auth error (${resp.status}) — verify SUPADATA_API_KEY in Secrets.`);
      return { status: "unavailable", lines: [], lang: "", availableLangs: [] };
    }
    if (!resp.ok) {
      console.warn(`[Cinema Supadata] Upstream status ${resp.status} for video ${videoId}`);
      return { status: "unavailable", lines: [], lang: "", availableLangs: [] };
    }

    const data: any = await resp.json().catch(() => null);
    if (!data || !Array.isArray(data.content) || data.content.length === 0) {
      return { status: "no_native_cc", lines: [], lang: "", availableLangs: [] };
    }

    const rawLines: CinemaRawCaptionLine[] = [];
    for (const seg of data.content.slice(0, 6000)) {
      const text = decodeHtmlEntities(String(seg?.text || "").replace(/\r?\n/g, " "));
      if (!text || /^\[[^\]]+\]$/.test(text) || /^\([^)]+\)$/.test(text)) continue;
      // Supadata returns offset & duration in milliseconds
      const offsetMs = Math.max(0, Number(seg?.offset) || 0);
      const durationMs = Math.max(600, Number(seg?.duration) || 2500);
      const startSec = Math.round((offsetMs / 1000) * 100) / 100;
      const endSec = Math.round(((offsetMs + durationMs) / 1000) * 100) / 100;
      rawLines.push({ startSec, endSec: Math.max(startSec + 0.5, endSec), text });
    }

    const merged = mergeShortCaptionFragments(rawLines);
    if (merged.length === 0) {
      return { status: "no_native_cc", lines: [], lang: "", availableLangs: [] };
    }

    const lang = String(data.lang || cleanLang || "en").trim().toLowerCase();
    const availableLangs = Array.isArray(data.availableLangs)
      ? data.availableLangs.map((l: any) => String(l || "").toLowerCase()).filter(Boolean)
      : lang
      ? [lang]
      : [];

    return {
      status: "ok",
      lines: merged,
      lang,
      availableLangs,
    };
  } catch (err: any) {
    console.warn("[Cinema Supadata] Fetch failed:", err?.name || err?.message || "unknown");
    return { status: "unavailable", lines: [], lang: "", availableLangs: [] };
  }
}

const CURATED_CLIP_BY_ID = new Map(CURATED_CINEMA_CLIPS.map((c) => [c.id, c]));
const CURATED_CLIP_BY_VIDEO_ID = new Map(CURATED_CINEMA_CLIPS.map((c) => [c.videoId, c]));

export function extractYouTubeVideoIdCinema(input: string): string | null {
  const trimmed = String(input || "").trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|music\.youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

export function makeCinemaVideoKey(params: { curatedId?: string; videoId?: string }): string {
  if (params.curatedId && /^[a-zA-Z0-9_-]+$/.test(params.curatedId)) {
    const curated = CURATED_CLIP_BY_ID.get(params.curatedId);
    if (curated) return `yt_${curated.videoId}`;
  }
  if (params.videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(params.videoId)) {
    return `yt_${params.videoId}`;
  }
  return `yt_${Date.now()}`;
}

function decodeHtmlEntities(str: string): string {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/\u200b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function safeParseJson<T = any>(raw: string): T {
  const cleaned = String(raw || "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

function extractBalancedJson(source: string, startIndex: number): string | null {
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          return source.slice(startIndex, i + 1);
        }
      }
    }
  }
  return null;
}

async function probeYouTubeCaptions(videoId: string): Promise<ProbedCaptionsResult> {
  const cached = captionProbeCache.get(videoId);
  if (cached) return cached;

  const empty: ProbedCaptionsResult = {
    hasCaptions: false,
    captionLangs: [],
    tracks: [],
  };

  const extractFromPlayerResponse = (playerResponse: any): ProbedCaptionsResult | null => {
    if (!playerResponse || typeof playerResponse !== "object") return null;
    const rawTracks: any[] =
      playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    const tracks: CaptionTrackMeta[] = rawTracks
      .filter((t) => typeof t?.baseUrl === "string" && t.baseUrl.startsWith("http"))
      .map((t) => ({
        baseUrl: t.baseUrl,
        languageCode: String(t.languageCode || "").toLowerCase(),
        kind: t.kind ? String(t.kind) : undefined,
        name: t.name?.simpleText || t.name?.runs?.[0]?.text || t.languageCode || "",
      }));

    const captionLangs = Array.from(new Set(tracks.map((t) => t.languageCode).filter(Boolean)));
    const durationSec = Number(playerResponse?.videoDetails?.lengthSeconds) || undefined;
    const title = playerResponse?.videoDetails?.title || undefined;
    const channel = playerResponse?.videoDetails?.author || undefined;

    if (!tracks.length && !title && !durationSec) return null;
    return {
      hasCaptions: tracks.length > 0,
      captionLangs,
      tracks,
      durationSec,
      title,
      channel,
    };
  };

  // Strategy 1: YouTube Innertube Android player API (more reliable from cloud IPs)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "com.google.android.youtube/19.29.37 (Linux; U; Android 14) gzip",
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: "ANDROID",
            clientVersion: "19.29.37",
            androidSdkVersion: 34,
            hl: "en",
            gl: "US",
          },
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const json = await resp.json();
      const parsed = extractFromPlayerResponse(json);
      if (parsed && parsed.hasCaptions) {
        captionProbeCache.set(videoId, parsed);
        return parsed;
      }
    }
  } catch {
    // Fall through to HTML watch page strategy
  }

  // Strategy 2: Watch page HTML scraping fallback
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      captionProbeCache.set(videoId, empty);
      return empty;
    }
    const html = await resp.text();
    const markerIdx = html.indexOf("ytInitialPlayerResponse");
    if (markerIdx === -1) {
      captionProbeCache.set(videoId, empty);
      return empty;
    }
    const braceIdx = html.indexOf("{", markerIdx);
    if (braceIdx === -1) {
      captionProbeCache.set(videoId, empty);
      return empty;
    }
    const jsonStr = extractBalancedJson(html, braceIdx);
    if (!jsonStr) {
      captionProbeCache.set(videoId, empty);
      return empty;
    }
    const playerResponse = JSON.parse(jsonStr);
    const parsed = extractFromPlayerResponse(playerResponse) || empty;
    captionProbeCache.set(videoId, parsed);
    return parsed;
  } catch {
    captionProbeCache.set(videoId, empty);
    return empty;
  }
}

function selectBestCaptionTrack(
  tracks: CaptionTrackMeta[],
  preferredLang?: string
): CaptionTrackMeta | null {
  if (!tracks || tracks.length === 0) return null;
  const pref = String(preferredLang || "").toLowerCase();

  const matchesLang = (code: string, target: string) => {
    if (!target || target === "auto") return false;
    if (target === "zh") return code.startsWith("zh");
    return code === target || code.startsWith(`${target}-`);
  };

  // 1. Exact manual track in preferred language
  if (pref && pref !== "auto") {
    const manualPref = tracks.find((t) => t.kind !== "asr" && matchesLang(t.languageCode, pref));
    if (manualPref) return manualPref;
    const autoPref = tracks.find((t) => matchesLang(t.languageCode, pref));
    if (autoPref) return autoPref;
  }

  // 2. Any non-Thai manual track (for language learners, prefer target language over Thai dub CC)
  const manualNonTh = tracks.find((t) => t.kind !== "asr" && !t.languageCode.startsWith("th"));
  if (manualNonTh) return manualNonTh;

  // 3. Any non-Thai auto track
  const autoNonTh = tracks.find((t) => !t.languageCode.startsWith("th"));
  if (autoNonTh) return autoNonTh;

  return tracks[0];
}

async function fetchCaptionLinesFromTrack(track: CaptionTrackMeta): Promise<CinemaRawCaptionLine[]> {
  try {
    const jsonUrl = track.baseUrl.includes("fmt=")
      ? track.baseUrl.replace(/fmt=[^&]+/, "fmt=json3")
      : `${track.baseUrl}&fmt=json3`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(jsonUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const text = await resp.text();
      if (text.trim().startsWith("{")) {
        const data = JSON.parse(text);
        const events: any[] = Array.isArray(data?.events) ? data.events : [];
        const rawLines: CinemaRawCaptionLine[] = [];
        for (const ev of events) {
          if (!Array.isArray(ev?.segs)) continue;
          const lineText = decodeHtmlEntities(
            ev.segs.map((s: any) => String(s?.utf8 || "")).join("")
          );
          if (!lineText || /^\[[^\]]+\]$/.test(lineText)) continue;
          const startSec = Math.max(0, Number(ev.tStartMs || 0) / 1000);
          const durSec = Math.max(0.8, Number(ev.dDurationMs || 2500) / 1000);
          rawLines.push({
            startSec: Math.round(startSec * 100) / 100,
            endSec: Math.round((startSec + durSec) * 100) / 100,
            text: lineText,
          });
        }
        if (rawLines.length > 0) return mergeShortCaptionFragments(rawLines);
      }
    }
  } catch {}

  // XML fallback
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(track.baseUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const xml = await resp.text();
    const lines: CinemaRawCaptionLine[] = [];
    const re = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      const startSec = Math.max(0, parseFloat(m[1]) || 0);
      const durSec = Math.max(0.8, parseFloat(m[2]) || 2.5);
      const txt = decodeHtmlEntities(m[3].replace(/<[^>]+>/g, " "));
      if (!txt || /^\[[^\]]+\]$/.test(txt)) continue;
      lines.push({
        startSec: Math.round(startSec * 100) / 100,
        endSec: Math.round((startSec + durSec) * 100) / 100,
        text: txt,
      });
    }
    return mergeShortCaptionFragments(lines);
  } catch {
    return [];
  }
}

/**
 * YouTube ASR captions often split a single spoken sentence into 2-4 tiny fragments.
 * Merge adjacent fragments within a 1.2s gap up to ~110 chars / 7s so movie dialogue reads like natural lines.
 */
function mergeShortCaptionFragments(lines: CinemaRawCaptionLine[]): CinemaRawCaptionLine[] {
  if (lines.length <= 1) return lines;
  const merged: CinemaRawCaptionLine[] = [];
  for (const item of lines) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...item });
      continue;
    }
    const gap = item.startSec - prev.endSec;
    const prevEndsSentence = /[.!?。！？]$/.test(prev.text.trim());
    const combinedLen = prev.text.length + 1 + item.text.length;
    const combinedDur = item.endSec - prev.startSec;

    if (!prevEndsSentence && gap <= 1.2 && combinedLen <= 115 && combinedDur <= 7.5) {
      const needsSpace = !/[\u4e00-\u9fff\u3040-\u30ff]$/.test(prev.text);
      prev.text = `${prev.text}${needsSpace ? " " : ""}${item.text}`.trim();
      prev.endSec = Math.max(prev.endSec, item.endSec);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

function groupCaptionsIntoChunks(
  lines: CinemaRawCaptionLine[],
  totalChunks: number
): Record<number, CinemaRawCaptionLine[]> {
  const buckets: Record<number, CinemaRawCaptionLine[]> = {};
  for (let i = 0; i < totalChunks; i++) {
    buckets[i] = [];
  }
  for (const line of lines) {
    const idx = Math.max(0, Math.min(totalChunks - 1, Math.floor(line.startSec / CINEMA_CHUNK_DURATION_SEC)));
    if (!buckets[idx]) buckets[idx] = [];
    buckets[idx].push(line);
  }
  return buckets;
}

async function lookupYouTubeMetadata(videoId: string) {
  try {
    const info: any = await ytSearch({ videoId });
    if (info?.videoId) {
      return {
        videoId: info.videoId,
        title: String(info.title || "YouTube Video"),
        channel: String(info.author?.name || "YouTube"),
        thumbnailUrl: info.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: Math.max(30, Number(info.seconds) || 300),
        durationLabel: String(info.timestamp || ""),
        views: Number(info.views) || 0,
      };
    }
  } catch {}
  try {
    const resp = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`
    );
    if (resp.ok) {
      const data: any = await resp.json();
      return {
        videoId,
        title: String(data.title || "YouTube Video"),
        channel: String(data.author_name || "YouTube"),
        thumbnailUrl: String(data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`),
        durationSec: 300,
        durationLabel: "",
        views: 0,
      };
    }
  } catch {}
  return {
    videoId,
    title: "YouTube Video",
    channel: "YouTube",
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: 300,
    durationLabel: "",
    views: 0,
  };
}

export function registerCinemaRoutes(
  app: express.Express,
  deps: {
    getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
    firestoreAdmin?: FirebaseFirestore.Firestore | null;
  }
) {
  const { getServerGeminiClient, firestoreAdmin } = deps;

  let manifestMemory: Record<string, CinemaCacheManifestEntry> = {};
  let manifestLoadedAt = 0;
  const rawCaptionVideoKeysMemory = new Set<string>();
  const rawCaptionsMemoryCache = new SimpleTtlCache<CachedRawCaptionsRecord>(300, 6 * 60 * 60 * 1000);
  const clipSummaryMemoryCache = new SimpleTtlCache<CinemaClipSummary>(400, 12 * 60 * 60 * 1000);
  const userDailyNewClipUsageMemory = new Map<string, { dayKey: string; count: number }>();

  const MAX_NEW_CAPTION_CLIPS_PER_DAY_MEMBER = 5;
  const MAX_NEW_CAPTION_CLIPS_PER_DAY_ADMIN = 25;

  function getTodayPacificKey(): string {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Los_Angeles",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  async function getUserDailyNewClipCount(uid: string): Promise<{ dayKey: string; count: number }> {
    const dayKey = getTodayPacificKey();
    const mem = userDailyNewClipUsageMemory.get(uid);
    if (mem && mem.dayKey === dayKey) return mem;

    if (firestoreAdmin) {
      try {
        const snap = await firestoreAdmin
          .collection("users")
          .doc(uid)
          .collection("settings")
          .doc("cinema_caption_quota")
          .get();
        if (snap.exists) {
          const d = snap.data() as any;
          if (d?.dayKey === dayKey) {
            const rec = { dayKey, count: Math.max(0, Math.floor(Number(d.count) || 0)) };
            userDailyNewClipUsageMemory.set(uid, rec);
            return rec;
          }
        }
      } catch {}
    }
    const fresh = { dayKey, count: 0 };
    userDailyNewClipUsageMemory.set(uid, fresh);
    return fresh;
  }

  async function incrementUserDailyNewClipCount(uid: string): Promise<void> {
    const cur = await getUserDailyNewClipCount(uid);
    const next = { dayKey: cur.dayKey, count: cur.count + 1 };
    userDailyNewClipUsageMemory.set(uid, next);
    if (firestoreAdmin) {
      try {
        await firestoreAdmin
          .collection("users")
          .doc(uid)
          .collection("settings")
          .doc("cinema_caption_quota")
          .set({ dayKey: next.dayKey, count: next.count, updatedAt: Date.now() }, { merge: true });
      } catch {}
    }
  }

  async function readCachedRawCaptions(videoKey: string): Promise<CachedRawCaptionsRecord | null> {
    const mem = rawCaptionsMemoryCache.get(videoKey);
    if (mem && mem.lines.length > 0) return mem;

    if (firestoreAdmin) {
      try {
        const snap = await firestoreAdmin
          .collection("cinema_videos")
          .doc(videoKey)
          .collection("raw_captions")
          .doc("default")
          .get();
        if (snap.exists) {
          const d = snap.data() as any;
          if (Array.isArray(d?.lines) && d.lines.length > 0) {
            const rec: CachedRawCaptionsRecord = {
              lines: d.lines
                .filter((l: any) => l && typeof l.text === "string" && l.text.trim())
                .map((l: any) => ({
                  startSec: Math.max(0, Number(l.startSec) || 0),
                  endSec: Math.max(0.5, Number(l.endSec) || Number(l.startSec) + 2.5),
                  text: String(l.text).trim(),
                  ...(l.speaker ? { speaker: String(l.speaker) } : {}),
                })),
              lang: String(d.lang || "en").toLowerCase(),
              availableLangs: Array.isArray(d.availableLangs) ? d.availableLangs.map(String) : [],
              source: d.source || "supadata",
              cachedAt: Number(d.cachedAt) || Date.now(),
            };
            if (rec.lines.length > 0) {
              rawCaptionsMemoryCache.set(videoKey, rec);
              rawCaptionVideoKeysMemory.add(videoKey);
              return rec;
            }
          }
        }
      } catch (err) {
        console.warn("[Cinema Raw Cache] Read skipped:", err);
      }
    }
    return null;
  }

  async function persistRawCaptionsToGlobalCache(params: {
    videoKey: string;
    videoId: string;
    title: string;
    channel: string;
    language: string;
    durationSec: number;
    record: CachedRawCaptionsRecord;
  }): Promise<void> {
    const { videoKey, videoId, title, channel, language, durationSec, record } = params;
    // Cap stored lines at 2,500 (~220 KB) to remain comfortably below Firestore's 1 MB document limit
    const cappedLines = record.lines.slice(0, 2500);
    const cleanRecord: CachedRawCaptionsRecord = {
      ...record,
      lines: cappedLines,
    };
    rawCaptionsMemoryCache.set(videoKey, cleanRecord);
    rawCaptionVideoKeysMemory.add(videoKey);

    if (!firestoreAdmin) return;
    try {
      const now = Date.now();
      const parentRef = firestoreAdmin.collection("cinema_videos").doc(videoKey);
      await Promise.all([
        parentRef.collection("raw_captions").doc("default").set({
          videoKey,
          videoId,
          lang: cleanRecord.lang,
          availableLangs: cleanRecord.availableLangs.slice(0, 20),
          lines: cappedLines,
          lineCount: cappedLines.length,
          source: cleanRecord.source,
          cachedAt: cleanRecord.cachedAt,
          updatedAt: now,
        }),
        parentRef.set(
          {
            videoKey,
            videoId,
            title: title.slice(0, 200),
            channel: channel.slice(0, 160),
            language,
            durationSec,
            hasRawCaptionsCache: true,
            captionLangs: cleanRecord.availableLangs.slice(0, 15),
            updatedAt: now,
          },
          { merge: true }
        ),
      ]);
    } catch (err) {
      console.warn("[Cinema Raw Cache] Write skipped:", err);
    }
  }

  function normalizeCachedClipSummary(raw: any): CinemaClipSummary | null {
    if (!raw || typeof raw !== "object") return null;
    const summaryTh = String(raw.summaryTh || "").trim();
    const summaryTargetLang = String(raw.summaryTargetLang || "").trim();
    if (!summaryTh || !summaryTargetLang) return null;
    const cleanStringList = (arr: any, maxItems: number, maxLen: number): string[] =>
      Array.isArray(arr)
        ? arr
            .map((item) => String(item || "").trim().slice(0, maxLen))
            .filter(Boolean)
            .slice(0, maxItems)
        : [];
    return {
      summaryTh: summaryTh.slice(0, 2000),
      summaryTargetLang: summaryTargetLang.slice(0, 2200),
      keyCharactersOrSpeakers: cleanStringList(raw.keyCharactersOrSpeakers, 8, 120),
      mainThemes: cleanStringList(raw.mainThemes, 6, 120),
      discussionQuestions: cleanStringList(raw.discussionQuestions, 5, 280),
      lineCount: Math.max(0, Math.floor(Number(raw.lineCount) || 0)),
      cachedAt: Number(raw.cachedAt) || Date.now(),
      createdByUid: typeof raw.createdByUid === "string" ? raw.createdByUid : undefined,
    };
  }

  async function ensureCinemaAccess(
    user: VerifiedAuthUser | null | undefined,
    res: express.Response
  ): Promise<boolean> {
    if (!user) {
      res.status(401).json({
        authRequired: true,
        error: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานโรงหนังภาษา",
      });
      return false;
    }
    const sub = await loadEffectiveServerSubscription(firestoreAdmin || null, user);
    if (!hasServerFullPageAccess(sub, user)) {
      res.status(403).json({
        featureLocked: true,
        requiresFullPageAccess: true,
        error: CINEMA_LOCKED_MESSAGE,
      });
      return false;
    }
    return true;
  }

  async function loadCacheManifest(): Promise<Record<string, CinemaCacheManifestEntry>> {
    const now = Date.now();
    if (firestoreAdmin && now - manifestLoadedAt > 45_000) {
      try {
        const snap = await firestoreAdmin.collection("cinema_videos").limit(400).get();
        const rebuilt: Record<string, CinemaCacheManifestEntry> = {};
        snap.forEach((docSnap) => {
          const d = docSnap.data() as any;
          if (d?.hasRawCaptionsCache) {
            rawCaptionVideoKeysMemory.add(docSnap.id);
          }
          const cachedIndices: number[] = Array.isArray(d.cachedChunkIndices)
            ? d.cachedChunkIndices.filter((n: any) => Number.isInteger(n) && n >= 0)
            : [];
          if (cachedIndices.length === 0) return;
          const totalChunks = Math.max(
            1,
            Number(d.totalChunks) || Math.ceil((Number(d.durationSec) || 300) / CINEMA_CHUNK_DURATION_SEC)
          );
          const status: "complete" | "partial" =
            cachedIndices.length >= totalChunks ? "complete" : "partial";
          rebuilt[docSnap.id] = {
            videoKey: docSnap.id,
            videoId: d.videoId || undefined,
            curatedId: d.curatedId || undefined,
            status,
            cachedChunkIndices: [...cachedIndices].sort((a, b) => a - b),
            totalChunks,
            durationSec: Number(d.durationSec) || totalChunks * CINEMA_CHUNK_DURATION_SEC,
            language: String(d.language || "en"),
            languageLabel: d.languageLabel || undefined,
            category: d.category || "shorts",
            title: d.title || undefined,
            channel: d.channel || undefined,
            thumbnailUrl: d.thumbnailUrl || undefined,
            playCount: Number(d.playCount) || 1,
            updatedAt: Number(d.updatedAt) || now,
          };
        });
        manifestMemory = { ...rebuilt, ...manifestMemory };
        // Prefer freshest Firestore cachedChunkIndices if larger
        for (const [k, v] of Object.entries(rebuilt)) {
          const cur = manifestMemory[k];
          if (!cur || (v.cachedChunkIndices.length >= cur.cachedChunkIndices.length)) {
            manifestMemory[k] = v;
          }
        }
        manifestLoadedAt = now;
      } catch (err) {
        console.warn("[Cinema Manifest] Firestore scan skipped:", err);
      }
    }
    return manifestMemory;
  }

  async function readCachedChunk(
    videoKey: string,
    chunkIndex: number
  ): Promise<CinemaChunkData | null> {
    const cacheId = `${videoKey}::${chunkIndex}`;
    const mem = chunkMemoryCache.get(cacheId);
    if (mem) return mem;

    if (firestoreAdmin) {
      try {
        const snap = await firestoreAdmin
          .collection("cinema_videos")
          .doc(videoKey)
          .collection("chunks")
          .doc(String(chunkIndex))
          .get();
        if (snap.exists) {
          const data = snap.data() as CinemaChunkData;
          if (Array.isArray(data?.lines) && data.lines.length > 0) {
            chunkMemoryCache.set(cacheId, data);
            return data;
          }
        }
      } catch (err) {
        console.warn("[Cinema Chunk Cache] Read skipped:", err);
      }
    }
    return null;
  }

  async function readAllCachedChunksForVideo(
    videoKey: string
  ): Promise<{ chunks: Record<number, CinemaChunkData>; meta: any | null }> {
    const chunks: Record<number, CinemaChunkData> = {};
    let meta: any | null = null;
    if (firestoreAdmin) {
      try {
        const parentRef = firestoreAdmin.collection("cinema_videos").doc(videoKey);
        const [parentSnap, chunksSnap] = await Promise.all([
          parentRef.get(),
          parentRef.collection("chunks").get(),
        ]);
        if (parentSnap.exists) {
          meta = parentSnap.data();
        }
        chunksSnap.forEach((docSnap) => {
          const d = docSnap.data() as CinemaChunkData;
          const idx = Number(d?.chunkIndex ?? docSnap.id);
          if (Number.isInteger(idx) && idx >= 0 && Array.isArray(d?.lines) && d.lines.length > 0) {
            chunks[idx] = d;
            chunkMemoryCache.set(`${videoKey}::${idx}`, d);
          }
        });
      } catch (err) {
        console.warn("[Cinema] Failed to load cached chunks:", err);
      }
    }
    // Also merge any in-memory chunks not yet in Firestore
    const entry = manifestMemory[videoKey];
    if (entry) {
      for (const idx of entry.cachedChunkIndices) {
        if (!chunks[idx]) {
          const mem = chunkMemoryCache.get(`${videoKey}::${idx}`);
          if (mem) chunks[idx] = mem;
        }
      }
    }
    return { chunks, meta };
  }

  async function persistChunkToGlobalCache(params: {
    videoKey: string;
    videoId: string;
    curatedId?: string;
    title: string;
    channel: string;
    language: string;
    languageLabel?: string;
    category: CinemaCategory;
    thumbnailUrl: string;
    durationSec: number;
    totalChunks: number;
    chunk: CinemaChunkData;
    uid: string;
  }): Promise<CinemaCacheManifestEntry> {
    const {
      videoKey,
      videoId,
      curatedId,
      title,
      channel,
      language,
      languageLabel,
      category,
      thumbnailUrl,
      durationSec,
      totalChunks,
      chunk,
      uid,
    } = params;

    chunkMemoryCache.set(`${videoKey}::${chunk.chunkIndex}`, chunk);

    const existingIndices = new Set<number>(manifestMemory[videoKey]?.cachedChunkIndices || []);
    existingIndices.add(chunk.chunkIndex);

    if (firestoreAdmin) {
      try {
        const parentRef = firestoreAdmin.collection("cinema_videos").doc(videoKey);
        const parentSnap = await parentRef.get();
        if (parentSnap.exists) {
          const prevData = parentSnap.data() as any;
          if (Array.isArray(prevData?.cachedChunkIndices)) {
            for (const n of prevData.cachedChunkIndices) {
              if (Number.isInteger(n) && n >= 0) existingIndices.add(n);
            }
          }
        }
      } catch {}
    }

    const sortedIndices = Array.from(existingIndices).sort((a, b) => a - b);
    const safeTotal = Math.max(1, totalChunks, ...sortedIndices.map((i) => i + 1));
    const status: "complete" | "partial" =
      sortedIndices.length >= safeTotal ? "complete" : "partial";
    const now = Date.now();

    const manifestEntry: CinemaCacheManifestEntry = {
      videoKey,
      videoId,
      curatedId,
      status,
      cachedChunkIndices: sortedIndices,
      totalChunks: safeTotal,
      durationSec,
      language,
      languageLabel,
      category,
      title: title.slice(0, 200),
      channel: channel.slice(0, 160),
      thumbnailUrl: thumbnailUrl.slice(0, 400),
      playCount: (manifestMemory[videoKey]?.playCount || 0) + 1,
      updatedAt: now,
    };
    manifestMemory[videoKey] = manifestEntry;

    if (firestoreAdmin) {
      try {
        const parentRef = firestoreAdmin.collection("cinema_videos").doc(videoKey);
        const parentPayload: Record<string, any> = {
          videoKey,
          videoId,
          title: title.slice(0, 200),
          channel: channel.slice(0, 160),
          language,
          languageLabel: (languageLabel || language).slice(0, 40),
          category,
          thumbnailUrl: thumbnailUrl.slice(0, 400),
          durationSec,
          totalChunks: safeTotal,
          cachedChunkIndices: sortedIndices,
          cacheStatus: status,
          playCount: manifestEntry.playCount,
          updatedAt: now,
          createdByUid: uid,
        };
        if (curatedId) parentPayload.curatedId = curatedId;

        await Promise.all([
          parentRef.set(parentPayload, { merge: true }),
          parentRef.collection("chunks").doc(String(chunk.chunkIndex)).set(chunk, { merge: true }),
        ]);

        // Also update community discovery index for non-curated YouTube clips
        if (!curatedId) {
          await firestoreAdmin
            .collection("cinema_community")
            .doc(videoKey)
            .set(
              {
                videoKey,
                videoId,
                title: title.slice(0, 200),
                channel: channel.slice(0, 160),
                language,
                languageLabel: (languageLabel || language).slice(0, 40),
                category,
                thumbnailUrl: thumbnailUrl.slice(0, 400),
                durationSec,
                totalChunks: safeTotal,
                cachedChunkIndices: sortedIndices,
                cacheStatus: status,
                isPublic: true,
                playCount: manifestEntry.playCount,
                addedAt: manifestMemory[videoKey]?.updatedAt || now,
                updatedAt: now,
                createdByUid: uid,
              },
              { merge: true }
            );
        }
      } catch (err) {
        console.warn("[Cinema Cache] Firestore write skipped:", err);
      }
    }

    return manifestEntry;
  }

  // 1. Public lightweight 3-state cache manifest (for lobby badges & filters)
  app.get("/api/cinema/cache-manifest", async (_req, res) => {
    const manifest = await loadCacheManifest();
    res.json({ manifest });
  });

  // 2. Search YouTube clips (ZERO caption API calls during search! Only checks our free local/Firestore cache manifest)
  app.get("/api/cinema/search", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      if (!(await ensureCinemaAccess((req as any).authUser, res))) return;
      const q = String(req.query.q || "").trim().slice(0, 200);
      const ccOnly = String(req.query.ccOnly || "false") === "true";
      const langHint = String(req.query.lang || "").trim().toLowerCase();
      if (!q) return res.json({ results: [] });

      const manifest = await loadCacheManifest();
      const directId = extractYouTubeVideoIdCinema(q);

      if (directId) {
        const meta = await lookupYouTubeMetadata(directId);
        const durationSec = meta.durationSec || 300;
        const totalChunks = Math.max(1, Math.ceil(durationSec / CINEMA_CHUNK_DURATION_SEC));
        const videoKey = makeCinemaVideoKey({ videoId: directId });
        const cached = manifest[videoKey];
        const hasCachedRaw = rawCaptionVideoKeysMemory.has(videoKey);
        return res.json({
          isDirectUrl: true,
          results: [
            {
              videoId: directId,
              title: meta.title,
              channel: meta.channel,
              thumbnailUrl: meta.thumbnailUrl,
              durationSec,
              durationLabel:
                meta.durationLabel ||
                `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, "0")}`,
              views: meta.views || 0,
              hasCaptions: cached || hasCachedRaw ? true : null,
              captionLangs: [],
              cacheStatus: cached ? cached.status : "uncached",
              cachedChunkIndices: cached?.cachedChunkIndices || [],
              totalChunks: cached?.totalChunks || totalChunks,
            },
          ],
        });
      }

      const searchQueryKey = `${q.toLowerCase()}::${langHint}`;
      let rawVideos = ytSearchCache.get(searchQueryKey);
      if (!rawVideos) {
        const searchRes = await ytSearch(q);
        rawVideos = (searchRes.videos || [])
          .filter((v: any) => v?.videoId && Number(v.seconds || 0) >= 20 && Number(v.seconds || 0) <= 10800)
          .slice(0, 12)
          .map((v: any) => ({
            videoId: String(v.videoId),
            title: String(v.title || "YouTube Video"),
            channel: String(v.author?.name || "YouTube"),
            thumbnailUrl: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
            durationSec: Math.max(30, Number(v.seconds) || 300),
            durationLabel: String(v.timestamp || ""),
            views: Number(v.views) || 0,
          }));
        ytSearchCache.set(searchQueryKey, rawVideos);
      }

      // Enrich ONLY from our free cache manifest (zero Supadata/YouTube caption requests during search!)
      const enriched = rawVideos.slice(0, 12).map((v) => {
        const videoKey = makeCinemaVideoKey({ videoId: v.videoId });
        const cached = manifest[videoKey];
        const hasCachedRaw = rawCaptionVideoKeysMemory.has(videoKey);
        const totalChunks = Math.max(1, Math.ceil(v.durationSec / CINEMA_CHUNK_DURATION_SEC));
        return {
          ...v,
          hasCaptions: cached || hasCachedRaw ? true : null,
          captionLangs: [],
          cacheStatus: cached ? cached.status : ("uncached" as const),
          cachedChunkIndices: cached?.cachedChunkIndices || [],
          totalChunks: cached?.totalChunks || totalChunks,
        };
      });

      // Sort already-cached clips to top
      const sorted = enriched.sort((a, b) => {
        const scoreA = (a.cacheStatus !== "uncached" ? 4 : 0) + (a.hasCaptions === true ? 2 : 0);
        const scoreB = (b.cacheStatus !== "uncached" ? 4 : 0) + (b.hasCaptions === true ? 2 : 0);
        return scoreB - scoreA;
      });

      const finalResults = ccOnly
        ? sorted.filter((v) => v.cacheStatus !== "uncached" || v.hasCaptions === true)
        : sorted;

      return res.json({
        isDirectUrl: false,
        results: finalResults,
        filteredOutCount: ccOnly ? sorted.length - finalResults.length : 0,
      });
    } catch (err: any) {
      console.error("[Cinema Search] Error:", err);
      return res.status(500).json({ error: "ไม่สามารถค้นหาคลิปจาก YouTube ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ" });
    }
  });

  // 3. Resolve a YouTube clip:
  //    (1) Returns ALL translated chunks FREE
  //    (2) Checks permanent Firestore raw-caption cache FREE (0 Supadata quota!)
  //    (3) For brand-new uncached clips, calls Supadata (mode=native) under per-user daily fair-use limit & caches forever
  //    (4) On quota exhaustion or no native CC, returns clean graceful fallback status (never crashes!)
  app.post("/api/cinema/resolve", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      const authUser = (req as any).authUser as VerifiedAuthUser;
      if (!(await ensureCinemaAccess(authUser, res))) return;
      const { videoId: inputVideoId, curatedId, language, category, title, channel } = req.body || {};

      const curated = curatedId ? CURATED_CLIP_BY_ID.get(String(curatedId)) : undefined;
      const cleanVideoId = extractYouTubeVideoIdCinema(curated?.videoId || inputVideoId || "");
      if (!cleanVideoId) {
        return res.status(400).json({ error: "ไม่พบรหัสวิดีโอ YouTube ที่ถูกต้องครับ" });
      }

      const matchedCurated = curated || CURATED_CLIP_BY_VIDEO_ID.get(cleanVideoId);
      const videoKey = makeCinemaVideoKey({ curatedId: matchedCurated?.id, videoId: cleanVideoId });

      const [{ chunks, meta }, cachedRaw, ytMeta] = await Promise.all([
        readAllCachedChunksForVideo(videoKey),
        readCachedRawCaptions(videoKey),
        matchedCurated
          ? Promise.resolve({
              videoId: cleanVideoId,
              title: matchedCurated.title,
              channel: matchedCurated.channel,
              thumbnailUrl: matchedCurated.thumbnailUrl,
              durationSec: matchedCurated.durationSec,
              durationLabel: matchedCurated.durationLabel,
              views: 0,
            })
          : lookupYouTubeMetadata(cleanVideoId),
      ]);

      const durationSec = Math.max(
        30,
        Number(meta?.durationSec) || Number(ytMeta.durationSec) || 300
      );
      const totalChunks = Math.max(1, Math.ceil(durationSec / CINEMA_CHUNK_DURATION_SEC));
      const cachedChunkIndices = Object.keys(chunks)
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n) && n >= 0)
        .sort((a, b) => a - b);

      const cacheStatus =
        cachedChunkIndices.length === 0
          ? "uncached"
          : cachedChunkIndices.length >= totalChunks
          ? "complete"
          : "partial";

      const resolvedTitle = matchedCurated?.title || meta?.title || title || ytMeta.title;
      const resolvedChannel = matchedCurated?.channel || meta?.channel || channel || ytMeta.channel;
      let resolvedLang = normalizeKaraokeLanguage(
        String(matchedCurated?.language || meta?.language || cachedRaw?.lang || language || ""),
        "en"
      );

      let rawCaptionsByChunk: Record<number, CinemaRawCaptionLine[]> = {};
      let hasCaptions = cachedChunkIndices.length > 0;
      let captionLangs: string[] = Array.isArray(meta?.captionLangs) ? meta.captionLangs : [];
      let captionFetchStatus: CinemaCaptionFetchStatus =
        cachedChunkIndices.length >= totalChunks ? "cached_chunks" : "unavailable";
      let captionFetchMessage: string | undefined;

      if (cachedChunkIndices.length >= totalChunks) {
        captionFetchStatus = "cached_chunks";
        hasCaptions = true;
      } else if (cachedRaw && cachedRaw.lines.length > 0) {
        // Cache Hit in Firestore permanent raw_captions -> FREE 0 Supadata quota!
        rawCaptionsByChunk = groupCaptionsIntoChunks(cachedRaw.lines, totalChunks);
        hasCaptions = true;
        captionLangs = cachedRaw.availableLangs.length > 0 ? cachedRaw.availableLangs : [cachedRaw.lang];
        if (!matchedCurated?.language && !meta?.language && cachedRaw.lang) {
          resolvedLang = normalizeKaraokeLanguage(cachedRaw.lang, resolvedLang);
        }
        captionFetchStatus = "cached_raw";
      } else {
        // Brand-new clip not yet in our raw-caption cache -> check fair-use limit & call Supadata (mode=native)
        const dailyLimit = isServerAdmin(authUser)
          ? MAX_NEW_CAPTION_CLIPS_PER_DAY_ADMIN
          : MAX_NEW_CAPTION_CLIPS_PER_DAY_MEMBER;
        const userDaily = await getUserDailyNewClipCount(authUser.uid);

        if (userDaily.count >= dailyLimit) {
          captionFetchStatus = "user_daily_limit";
          captionFetchMessage = `คุณดึงซับคลิป YouTube ใหม่ครบโควต้าฟรี ${dailyLimit} คลิปของวันนี้แล้ว (คลิปในคลังแคชยังเปิดฟรีไม่อั้น) หรือคุณสามารถใช้ปุ่มให้ AI ถอดบทพูดจากคลิปนี้ / วางไฟล์ .SRT ได้ทันทีครับ`;
        } else {
          const supaRes = await fetchSupadataYouTubeTranscript(cleanVideoId, resolvedLang);
          if (supaRes.status === "ok" && supaRes.lines.length > 0) {
            // Count against fair-use limit ONLY on successful fresh fetch
            await incrementUserDailyNewClipCount(authUser.uid);
            const detectedLang = normalizeKaraokeLanguage(
              matchedCurated?.language || meta?.language || supaRes.lang || resolvedLang,
              resolvedLang
            );
            resolvedLang = detectedLang;
            rawCaptionsByChunk = groupCaptionsIntoChunks(supaRes.lines, totalChunks);
            hasCaptions = true;
            captionLangs = supaRes.availableLangs;
            captionFetchStatus = "fetched_fresh";

            // Persist permanently to Firestore so every future viewer gets it FREE (0 Supadata quota forever!)
            await persistRawCaptionsToGlobalCache({
              videoKey,
              videoId: cleanVideoId,
              title: resolvedTitle,
              channel: resolvedChannel,
              language: resolvedLang,
              durationSec,
              record: {
                lines: supaRes.lines,
                lang: supaRes.lang || resolvedLang,
                availableLangs: supaRes.availableLangs,
                source: "supadata",
                cachedAt: Date.now(),
              },
            });
          } else if (supaRes.status === "quota_exhausted") {
            captionFetchStatus = "quota_exhausted";
            captionFetchMessage =
              "โควต้าดึงซับอัตโนมัติของระบบรอบนี้เต็มชั่วคราว คุณยังดูคลิปนี้ได้ทันที และเลือกใช้ปุ่ม 'ให้ AI ถอดบทพูดจากลิงก์ YouTube' หรือวางสคริปต์/.SRT แทนได้เลยครับ";
          } else if (supaRes.status === "no_native_cc") {
            captionFetchStatus = "no_native_cc";
            captionFetchMessage =
              "คลิปนี้ไม่มีซับไตเติล (CC) บน YouTube — คุณสามารถกดให้ AI ถอดบทพูด+แปลไทยจากลิงก์ YouTube โดยตรง หรือวางสคริปต์/.SRT เองได้ครับ";
          } else if (supaRes.status === "missing_api_key") {
            captionFetchStatus = "missing_api_key";
            captionFetchMessage =
              "ระบบยังไม่ได้ตั้งค่า SUPADATA_API_KEY สำหรับดึงซับอัตโนมัติ คุณสามารถกดให้ AI ถอดบทพูดจากลิงก์ YouTube หรือวางสคริปต์/.SRT แทนได้ครับ";
          } else {
            captionFetchStatus = "unavailable";
            captionFetchMessage =
              "ไม่สามารถดึงซับอัตโนมัติจากคลิปนี้ได้ชั่วคราว คุณสามารถกดให้ AI ถอดบทพูดจากลิงก์ YouTube หรือวางสคริปต์/.SRT แทนได้เลยครับ";
          }
        }
      }

      const langMeta = getKaraokeLanguageMeta(resolvedLang);

      // Suggest 3 similar CC-friendly clips when this video has no captions
      const similarCcClips = !hasCaptions
        ? CURATED_CINEMA_CLIPS.filter(
            (c) => c.videoId !== cleanVideoId && c.language === (resolvedLang === "zh" ? "zh" : "en")
          ).slice(0, 3)
        : undefined;

      const cachedClipSummary =
        normalizeCachedClipSummary(meta?.clipSummary) ||
        clipSummaryMemoryCache.get(videoKey) ||
        undefined;
      if (cachedClipSummary) {
        clipSummaryMemoryCache.set(videoKey, cachedClipSummary);
      }

      return res.json({
        videoKey,
        videoId: cleanVideoId,
        curatedId: matchedCurated?.id || meta?.curatedId,
        title: resolvedTitle,
        channel: resolvedChannel,
        language: resolvedLang,
        languageLabel: langMeta.labelTh,
        category: (matchedCurated?.category || meta?.category || category || "shorts") as CinemaCategory,
        thumbnailUrl: matchedCurated?.thumbnailUrl || meta?.thumbnailUrl || ytMeta.thumbnailUrl,
        durationSec,
        totalChunks,
        cacheStatus,
        cachedChunkIndices,
        chunks,
        hasCaptions,
        captionLangs,
        rawCaptionsByChunk,
        captionFetchStatus,
        captionFetchMessage,
        clipSummary: cachedClipSummary,
        similarCcClips,
      });
    } catch (err: any) {
      console.error("[Cinema Resolve] Error:", err);
      return res.status(500).json({ error: "ไม่สามารถโหลดข้อมูลวิดีโอได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ" });
    }
  });

  // 4. Translate a subtitle pack (<=60 lines / <=2,500 chars) -> 0 credits if already cached, else 1 credit or 1 BYOK unit (5/cycle) on Flash-Lite
  app.post("/api/cinema/translate-chunk", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser as VerifiedAuthUser;
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const {
        videoKey: rawVideoKey,
        videoId,
        curatedId,
        title,
        channel,
        language,
        languageLabel,
        category,
        thumbnailUrl,
        durationSec,
        totalChunks,
        chunkIndex: rawChunkIndex,
        packIndex: rawPackIndex,
        packMode: rawPackMode,
        rawLines,
        sourceMethod,
        useByokQuota,
        byokKey,
        skipGlobalCache,
      } = req.body || {};

      if (!(await ensureCinemaAccess(authUser, res))) return;

      const chunkIndex = Math.max(0, Math.floor(Number(rawChunkIndex) || 0));
      const packIndex = Math.max(0, Math.floor(Number(rawPackIndex) || 0));
      const packMode = rawPackMode !== false; // default true: seamless subtitle-pack translation
      const cleanVideoId = typeof videoId === "string" ? videoId.trim().slice(0, 32) : "";
      const videoKey =
        typeof rawVideoKey === "string" && rawVideoKey.trim()
          ? rawVideoKey.trim().slice(0, 128)
          : makeCinemaVideoKey({ curatedId, videoId: cleanVideoId });

      if (!Array.isArray(rawLines) || rawLines.length === 0) {
        return res.status(400).json({
          error: "ไม่พบบทพูดหรือซับไตเติลที่ต้องการแปลครับ กรุณานำเข้าไฟล์ .SRT หรือวางบทพูดก่อนครับ",
        });
      }

      // Enforce 1 Subtitle Pack ceiling on server (<=60 lines AND <=2,500 chars per 1 credit / 1 BYOK unit)
      const cappedRaw: CinemaRawCaptionLine[] = [];
      let totalPackChars = 0;
      for (const l of rawLines) {
        if (cappedRaw.length >= CINEMA_SUBTITLE_PACK_MAX_LINES) break;
        const cleanText = String(l?.text || "").trim().slice(0, 350);
        if (!cleanText) continue;
        if (cappedRaw.length > 0 && totalPackChars + cleanText.length > CINEMA_SUBTITLE_PACK_MAX_CHARS) {
          break;
        }
        const st = Math.max(0, Number(l?.startSec) || 0);
        const en = Math.max(st + 0.5, Number(l?.endSec) || st + 3);
        cappedRaw.push({
          startSec: st,
          endSec: en,
          text: cleanText,
          speaker: l?.speaker ? String(l.speaker).trim().slice(0, 40) : undefined,
        });
        totalPackChars += cleanText.length;
      }

      if (cappedRaw.length === 0) {
        return res.status(400).json({ error: "ไม่พบข้อความบทพูดสำหรับแปลครับ" });
      }

      const normLineKey = (text: string) =>
        text.toLowerCase().replace(/[\s\p{P}]+/gu, "").trim();

      // Check global cache FIRST — strictly FREE (0 credits) if these lines are already translated!
      let existingVideoChunks: Record<number, CinemaChunkData> = {};
      if (!skipGlobalCache && cleanVideoId) {
        if (!packMode) {
          const existingChunk = await readCachedChunk(videoKey, chunkIndex);
          if (existingChunk) {
            const manifest = await loadCacheManifest();
            return res.json({
              cached: true,
              lines: existingChunk.lines,
              keyExpressions: existingChunk.keyExpressions || [],
              chunk: existingChunk,
              manifestEntry: manifest[videoKey],
            });
          }
        } else {
          const loaded = await readAllCachedChunksForVideo(videoKey);
          existingVideoChunks = loaded.chunks;
          const cachedByKey = new Map<string, CinemaLine>();
          for (const ch of Object.values(existingVideoChunks)) {
            for (const cl of ch.lines || []) {
              if (cl.thaiTranslation && cl.thaiTranslation.trim().length > 0) {
                const k = normLineKey(cl.text);
                if (k && !cachedByKey.has(k)) cachedByKey.set(k, cl);
              }
            }
          }
          if (cachedByKey.size > 0) {
            const allMatched: CinemaLine[] = [];
            let allFound = true;
            for (let i = 0; i < cappedRaw.length; i++) {
              const hit = cachedByKey.get(normLineKey(cappedRaw[i].text));
              if (!hit) {
                allFound = false;
                break;
              }
              allMatched.push({
                ...hit,
                startSec: cappedRaw[i].startSec,
                endSec: cappedRaw[i].endSec,
              });
            }
            if (allFound && allMatched.length === cappedRaw.length) {
              const manifest = await loadCacheManifest();
              const firstCachedChunk = Object.values(existingVideoChunks)[0];
              return res.json({
                cached: true,
                lines: allMatched,
                keyExpressions: firstCachedChunk?.keyExpressions || [],
                chunk: {
                  chunkIndex,
                  startSec: allMatched[0]?.startSec || 0,
                  endSec: allMatched[allMatched.length - 1]?.endSec || 30,
                  lines: allMatched,
                  keyExpressions: firstCachedChunk?.keyExpressions || [],
                  sourceMethod: firstCachedChunk?.sourceMethod || "youtube_cc",
                  cachedAt: Date.now(),
                  updatedAt: Date.now(),
                },
                manifestEntry: manifest[videoKey],
              });
            }
          }
        }
      }

      // Enforce Cache-Only Free policy: ALWAYS reserve 1 BYOK unit (cinema_translate, 5/cycle) or 1 credit!
      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "cinema_translate",
        creditCost: CINEMA_SUBTITLE_PACK_CREDITS,
        preferByok: Boolean(useByokQuota),
        byokKey,
        requireFullPageAccess: true,
        featureLockedMessage: CINEMA_LOCKED_MESSAGE,
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const sampleText = cappedRaw.slice(0, 10).map((l) => l.text).join(" ");
      const lang = normalizeKaraokeLanguage(
        typeof language === "string" && language !== "auto" ? language : "",
        detectKaraokeLanguageFromText(sampleText || String(title || ""), "en")
      );
      const safeCustomLabel =
        typeof languageLabel === "string" && languageLabel.trim()
          ? languageLabel.trim().slice(0, 40)
          : undefined;
      const langMeta = getKaraokeLanguageMeta(lang, safeCustomLabel);
      const isChinese = lang === "zh";

      const indexedInput = cappedRaw.map((l, idx) => ({
        i: idx,
        t: l.text,
        ...(l.speaker ? { sp: l.speaker } : {}),
      }));

      // Process in fast sub-batches of 30 lines on Flash-Lite (max 2 calls for a 60-line pack)
      const BATCH_SIZE = 30;
      const batches: Array<typeof indexedInput> = [];
      for (let i = 0; i < indexedInput.length; i += BATCH_SIZE) {
        batches.push(indexedInput.slice(i, i + BATCH_SIZE));
      }

      const translatedMap = new Map<
        number,
        { sp?: string; tx?: string; rd: string; th: string; sl?: string }
      >();
      let keyExpressions: any[] = [];
      let lastAiRes: { text: string; usedByok: boolean; modelUsed: string } = {
        text: "",
        usedByok: reservation.mode === "byok",
        modelUsed: "gemini-3.5-flash-lite",
      };

      const lineItemSchema = {
        type: Type.OBJECT,
        properties: {
          i: { type: Type.INTEGER },
          sp: { type: Type.STRING },
          tx: { type: Type.STRING },
          rd: { type: Type.STRING },
          th: { type: Type.STRING },
          sl: { type: Type.STRING },
        },
        required: ["i", "rd", "th"],
      };

      const exprSchema = {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            expression: { type: Type.STRING },
            reading: { type: Type.STRING },
            meaningTh: { type: Type.STRING },
            registerTh: { type: Type.STRING },
            exampleLine: { type: Type.STRING },
            usageTipTh: { type: Type.STRING },
          },
          required: ["expression", "meaningTh", "exampleLine"],
        },
      };

      for (let b = 0; b < batches.length; b++) {
        if (b > 0) await new Promise((r) => setTimeout(r, 350));
        const batch = batches[b];
        const includeExpr = b === 0;
        const prompt = `You are a master ${langMeta.labelEn}-to-Thai movie/series subtitle translator and spoken-language coach.
Video Title: "${String(title || "Video Clip").slice(0, 140)}"
Subtitle Pack: #${packIndex + 1} (${cappedRaw.length} lines)
Language: ${langMeta.labelEn} (${langMeta.code})

Task:
1. For EVERY item in "lines", return:
   - "i": exact input index
   - "sp": short speaker label if speaker changes or is clear (e.g., "Speaker A", "Narrator", or character name); keep concise or empty if monologue
   - "tx": cleaned natural punctuation version of the original spoken text (fix missing capitals/periods without changing spoken words)
   - "rd": ${langMeta.readingInstructionEn} for EVERY line (never empty!)
   - "th": natural, conversational Thai movie-subtitle translation matching the real tone and emotion (not stiff textbook translation!)
   - "sl": OPTIONAL concise 1-sentence Thai note ONLY if the line contains notable slang, idiom, phrasal verb, or cultural nuance (otherwise empty string "")${
     includeExpr
       ? `\n2. Extract 4 to 7 high-value spoken expressions, idioms, slang, or useful phrases from these lines into "keyExpressions" (with pronunciation reading, Thai meaning, register in Thai like "ภาษาพูด/สแลง/สุภาพ", exact quote from the lines, and 1-sentence Thai usage tip).`
       : ""
   }

Return STRICT JSON matching the schema. Every index in [${batch[0].i}..${batch[batch.length - 1].i}] MUST appear in "lines".

lines:
${JSON.stringify(batch)}`;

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
            responseSchema: includeExpr
              ? {
                  type: Type.OBJECT,
                  properties: {
                    lines: { type: Type.ARRAY, items: lineItemSchema },
                    keyExpressions: exprSchema,
                  },
                  required: ["lines", "keyExpressions"],
                }
              : {
                  type: Type.OBJECT,
                  properties: {
                    lines: { type: Type.ARRAY, items: lineItemSchema },
                  },
                  required: ["lines"],
                },
          },
        });

        lastAiRes = aiRes;
        const parsed = safeParseJson(aiRes.text || "{}");
        if (Array.isArray(parsed.lines)) {
          for (const item of parsed.lines) {
            if (typeof item?.i === "number") {
              translatedMap.set(item.i, {
                sp: item.sp ? String(item.sp).trim().slice(0, 40) : undefined,
                tx: item.tx ? String(item.tx).trim().slice(0, 380) : undefined,
                rd: String(item.rd || "").trim().slice(0, 420),
                th: String(item.th || "").trim().slice(0, 500),
                sl: item.sl ? String(item.sl).trim().slice(0, 260) : undefined,
              });
            }
          }
        }
        if (includeExpr && Array.isArray(parsed.keyExpressions)) {
          keyExpressions = parsed.keyExpressions.slice(0, 8).map((e: any) => ({
            expression: String(e.expression || "").trim().slice(0, 160),
            reading: e.reading ? String(e.reading).trim().slice(0, 180) : "",
            meaningTh: String(e.meaningTh || "").trim().slice(0, 300),
            registerTh: e.registerTh ? String(e.registerTh).trim().slice(0, 60) : "ภาษาพูด",
            exampleLine: String(e.exampleLine || "").trim().slice(0, 300),
            usageTipTh: e.usageTipTh ? String(e.usageTipTh).trim().slice(0, 300) : "",
          })).filter((e: any) => e.expression && e.meaningTh);
        }
      }

      const now = Date.now();
      const lines: CinemaLine[] = cappedRaw.map((raw, idx) => {
        const tr = translatedMap.get(idx);
        const cleanText = tr?.tx || raw.text;
        const readingVal =
          tr?.rd || (/^[a-zA-Z0-9\s'".,!?()-]+$/.test(cleanText) ? cleanText : "");
        return {
          id: `p${packIndex}_l${idx}_${Math.round(raw.startSec * 10)}`,
          index: idx,
          startSec: raw.startSec,
          endSec: raw.endSec,
          speaker: tr?.sp || raw.speaker || undefined,
          text: cleanText,
          reading: readingVal,
          pinyin: isChinese ? readingVal : undefined,
          thaiTranslation: tr?.th || "",
          slangNote: tr?.sl || undefined,
        };
      });

      const safeDuration = Math.max(
        30,
        Number(durationSec) || (lines[lines.length - 1]?.endSec || 300)
      );
      const safeTotalChunks = Math.max(
        1,
        Number(totalChunks) || Math.ceil(safeDuration / CINEMA_CHUNK_DURATION_SEC)
      );
      const resolvedMethod =
        sourceMethod === "srt_import" || sourceMethod === "script_paste"
          ? sourceMethod
          : "youtube_cc";

      const chunkStartSec = lines[0]?.startSec ?? chunkIndex * CINEMA_CHUNK_DURATION_SEC;
      const chunkEndSec = Math.max(
        chunkStartSec + 1,
        lines[lines.length - 1]?.endSec ?? Math.min(safeDuration, chunkStartSec + CINEMA_CHUNK_DURATION_SEC)
      );

      const chunkData: CinemaChunkData = {
        chunkIndex,
        startSec: chunkStartSec,
        endSec: chunkEndSec,
        lines,
        keyExpressions,
        sourceMethod: resolvedMethod,
        cachedAt: now,
        updatedAt: now,
        createdByUid: authUser.uid,
      };

      // Merge translated lines into global Firestore chunk buckets so partial & full caches work seamlessly!
      let manifestEntry: CinemaCacheManifestEntry | undefined;
      const updatedChunks: Record<number, CinemaChunkData> = {};
      if (!skipGlobalCache && cleanVideoId) {
        const bucketMap = new Map<number, CinemaLine[]>();
        for (const l of lines) {
          const bIdx = Math.max(
            0,
            Math.min(safeTotalChunks - 1, Math.floor(l.startSec / CINEMA_CHUNK_DURATION_SEC))
          );
          if (!bucketMap.has(bIdx)) bucketMap.set(bIdx, []);
          bucketMap.get(bIdx)!.push(l);
        }

        let attachedExpr = false;
        for (const [bIdx, newBucketLines] of bucketMap.entries()) {
          const existing = existingVideoChunks[bIdx] || (await readCachedChunk(videoKey, bIdx));
          const mergedByKey = new Map<string, CinemaLine>();
          for (const prevLine of existing?.lines || []) {
            const k = `${Math.round(prevLine.startSec * 2)}_${normLineKey(prevLine.text)}`;
            mergedByKey.set(k, prevLine);
          }
          for (const nl of newBucketLines) {
            const k = `${Math.round(nl.startSec * 2)}_${normLineKey(nl.text)}`;
            mergedByKey.set(k, nl);
          }
          const mergedLines = Array.from(mergedByKey.values())
            .sort((a, b) => a.startSec - b.startSec)
            .map((l, i) => ({ ...l, index: i }));

          const mergedExprs = [...(existing?.keyExpressions || [])];
          if (!attachedExpr && keyExpressions.length > 0) {
            attachedExpr = true;
            const seenExpr = new Set(mergedExprs.map((e) => e.expression.toLowerCase()));
            for (const ke of keyExpressions) {
              if (!seenExpr.has(ke.expression.toLowerCase())) {
                seenExpr.add(ke.expression.toLowerCase());
                mergedExprs.push(ke);
              }
            }
          }

          const bStart = bIdx * CINEMA_CHUNK_DURATION_SEC;
          const bEnd = Math.min(safeDuration, bStart + CINEMA_CHUNK_DURATION_SEC);
          const mergedChunk: CinemaChunkData = {
            chunkIndex: bIdx,
            startSec: bStart,
            endSec: bEnd,
            lines: mergedLines,
            keyExpressions: mergedExprs.slice(0, 14),
            sourceMethod: existing?.sourceMethod || resolvedMethod,
            cachedAt: existing?.cachedAt || now,
            updatedAt: now,
            createdByUid: existing?.createdByUid || authUser.uid,
          };
          updatedChunks[bIdx] = mergedChunk;
          manifestEntry = await persistChunkToGlobalCache({
            videoKey,
            videoId: cleanVideoId,
            curatedId: typeof curatedId === "string" ? curatedId : undefined,
            title: String(title || "YouTube Video"),
            channel: String(channel || "YouTube"),
            language: langMeta.code,
            languageLabel: langMeta.labelTh,
            category: (category || "shorts") as CinemaCategory,
            thumbnailUrl:
              thumbnailUrl || `https://i.ytimg.com/vi/${cleanVideoId}/hqdefault.jpg`,
            durationSec: safeDuration,
            totalChunks: safeTotalChunks,
            chunk: mergedChunk,
            uid: authUser.uid,
          });
        }
      }

      const billing = await reservation.commitSuccess();
      return res.json({
        cached: false,
        lines,
        keyExpressions,
        chunk: chunkData,
        updatedChunks: Object.keys(updatedChunks).length > 0 ? updatedChunks : undefined,
        manifestEntry,
        usedByok: lastAiRes.usedByok,
        modelUsed: lastAiRes.modelUsed,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) await reservation.rollback();
      const wasByokAttempt = Boolean(reservation && reservation.ok && reservation.mode === "byok");
      if (
        err instanceof AiServiceUnavailableError ||
        err instanceof AiTimeoutError ||
        isTransientUnavailableError(err) ||
        isTimeoutError(err) ||
        isQuotaOrRateLimitError(err)
      ) {
        void recordSystemErrorLog(firestoreAdmin, {
          source: "server",
          severity: "warn",
          message: `[cinema_translate:${wasByokAttempt ? "BYOK" : "Server"}] ${getErrorDiagnosticSummary(err)}`,
          route: "/api/cinema/translate-chunk",
          uid: authUser?.uid,
        });
      }
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถแปลชุดซับนี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest: wasByokAttempt,
          byokQuotaMessage: "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 1 เครดิต/ชุดเพื่อแปลต่อครับ",
        }
      );
      console.error("[Cinema Translate Pack] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 5. Transcribe a 5-min browser-sliced mono audio chunk from a Local MP4 (no subtitles!)
  // Charges 5 credits OR video_subtitle BYOK quota (1 chunk/cycle). Never uploads full video!
  app.post("/api/cinema/transcribe-chunk", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser as VerifiedAuthUser;
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const {
        audioBase64,
        mimeType,
        chunkIndex: rawChunkIndex,
        chunkStartSec: rawStartSec,
        chunkDurationSec: rawChunkDur,
        language,
        languageLabel,
        title,
        useByokQuota,
        byokKey,
      } = req.body || {};

      if (!(await ensureCinemaAccess(authUser, res))) return;

      if (typeof audioBase64 !== "string" || audioBase64.length < 100) {
        return res.status(400).json({ error: "ไม่พบไฟล์เสียงสำหรับถอดบทพูดครับ" });
      }
      if (audioBase64.length > 22 * 1024 * 1024) {
        return res.status(413).json({
          error: "ช่วงเสียงมีขนาดใหญ่เกิน 18MB กรุณาเลือกไฟล์หรือช่วงเวลาไม่เกิน 5 นาทีครับ",
        });
      }

      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "video_subtitle",
        creditCost: 5,
        preferByok: Boolean(useByokQuota),
        byokKey,
        requireFullPageAccess: true,
        featureLockedMessage: CINEMA_LOCKED_MESSAGE,
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const chunkIndex = Math.max(0, Math.floor(Number(rawChunkIndex) || 0));
      const chunkStartSec = Math.max(0, Number(rawStartSec) || chunkIndex * CINEMA_CHUNK_DURATION_SEC);
      const chunkDurationSec = Math.min(310, Math.max(5, Number(rawChunkDur) || 300));
      const safeMime =
        typeof mimeType === "string" && /^audio\/(wav|mp3|mpeg|mp4|ogg|webm|aac|flac|x-wav)$/i.test(mimeType)
          ? mimeType
          : "audio/wav";

      const lang = normalizeKaraokeLanguage(
        typeof language === "string" && language !== "auto" ? language : "en",
        "en"
      );
      const safeCustomLabel =
        typeof languageLabel === "string" && languageLabel.trim()
          ? languageLabel.trim().slice(0, 40)
          : undefined;
      const langMeta = getKaraokeLanguageMeta(lang, safeCustomLabel);
      const isChinese = lang === "zh";

      const prompt = `You are a professional movie subtitle transcriber, timestamp aligner, and ${langMeta.labelEn}-to-Thai language coach.
Listen carefully to this ${Math.round(chunkDurationSec)}-second audio clip from "${String(title || "Video").slice(0, 120)}".
Primary spoken language: ${langMeta.labelEn} (${langMeta.code}).

Task:
1. Transcribe ALL spoken dialogue accurately into natural subtitle lines with timestamps RELATIVE to the start of THIS audio clip (0.0 to ${Math.round(chunkDurationSec)}.0 seconds).
   - "startSec": start time in seconds within this clip
   - "endSec": end time in seconds within this clip
   - "sp": short speaker label (e.g., "Speaker A", "Speaker B", or "Narrator")
   - "tx": exact spoken sentence in the original language
   - "rd": ${langMeta.readingInstructionEn} for EVERY line (never empty!)
   - "th": natural Thai movie subtitle translation matching the speaker's real tone
   - "sl": optional short Thai note if slang/idiom appears (or "")
2. Extract 5 to 8 useful spoken expressions/idioms from this clip into "keyExpressions".

Return STRICT JSON matching the schema.`;

      const aiRes = await generateContentWithByokFallback({
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  mimeType: safeMime,
                  data: audioBase64,
                },
              },
              { text: prompt },
            ],
          },
        ],
        useByokQuota: reservation.mode === "byok",
        strictByokOnly: reservation.mode === "byok",
        byokKey: reservation.mode === "byok" ? reservation.cleanByokKey : null,
        byokProfile: "flash38",
        byokThinkingLevel: ThinkingLevel.LOW,
        serverDefaultModel: "gemini-4-hydrogen",
        serverThinkingLevel: ThinkingLevel.LOW,
        getServerClient: reservation.mode === "credits" ? getServerGeminiClient : undefined,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              lines: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    sp: { type: Type.STRING },
                    tx: { type: Type.STRING },
                    rd: { type: Type.STRING },
                    th: { type: Type.STRING },
                    sl: { type: Type.STRING },
                  },
                  required: ["startSec", "endSec", "tx", "rd", "th"],
                },
              },
              keyExpressions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    expression: { type: Type.STRING },
                    reading: { type: Type.STRING },
                    meaningTh: { type: Type.STRING },
                    registerTh: { type: Type.STRING },
                    exampleLine: { type: Type.STRING },
                    usageTipTh: { type: Type.STRING },
                  },
                  required: ["expression", "meaningTh", "exampleLine"],
                },
              },
            },
            required: ["lines", "keyExpressions"],
          },
        },
      });

      const parsed = safeParseJson(aiRes.text || "{}");
      const rawOutput: any[] = Array.isArray(parsed.lines) ? parsed.lines : [];
      const lines: CinemaLine[] = rawOutput
        .filter((l) => String(l?.tx || "").trim().length > 0)
        .slice(0, 150)
        .map((l, idx) => {
          const relStart = Math.max(0, Math.min(chunkDurationSec, Number(l.startSec) || 0));
          const relEnd = Math.max(relStart + 0.6, Math.min(chunkDurationSec, Number(l.endSec) || relStart + 2.5));
          const cleanText = String(l.tx || "").trim().slice(0, 380);
          const readingVal = String(l.rd || "").trim().slice(0, 420);
          return {
            id: `mp4_c${chunkIndex}_l${idx}`,
            index: idx,
            startSec: Math.round((chunkStartSec + relStart) * 100) / 100,
            endSec: Math.round((chunkStartSec + relEnd) * 100) / 100,
            speaker: l.sp ? String(l.sp).trim().slice(0, 40) : undefined,
            text: cleanText,
            reading: readingVal,
            pinyin: isChinese ? readingVal : undefined,
            thaiTranslation: String(l.th || "").trim().slice(0, 500),
            slangNote: l.sl ? String(l.sl).trim().slice(0, 260) : undefined,
          };
        })
        .sort((a, b) => a.startSec - b.startSec);

      const keyExpressions = Array.isArray(parsed.keyExpressions)
        ? parsed.keyExpressions
            .slice(0, 10)
            .map((e: any) => ({
              expression: String(e.expression || "").trim().slice(0, 160),
              reading: e.reading ? String(e.reading).trim().slice(0, 180) : "",
              meaningTh: String(e.meaningTh || "").trim().slice(0, 300),
              registerTh: e.registerTh ? String(e.registerTh).trim().slice(0, 60) : "ภาษาพูด",
              exampleLine: String(e.exampleLine || "").trim().slice(0, 300),
              usageTipTh: e.usageTipTh ? String(e.usageTipTh).trim().slice(0, 300) : "",
            }))
            .filter((e: any) => e.expression && e.meaningTh)
        : [];

      const now = Date.now();
      const chunkData: CinemaChunkData = {
        chunkIndex,
        startSec: chunkStartSec,
        endSec: chunkStartSec + chunkDurationSec,
        lines,
        keyExpressions,
        sourceMethod: "mp4_transcribe",
        cachedAt: now,
        updatedAt: now,
        createdByUid: authUser.uid,
      };

      const billing = await reservation.commitSuccess();
      return res.json({
        chunk: chunkData,
        usedByok: aiRes.usedByok,
        modelUsed: aiRes.modelUsed,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) await reservation.rollback();
      const wasByokAttempt = Boolean(reservation && reservation.ok && reservation.mode === "byok");
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถถอดเสียงจากไฟล์วิดีโอช่วงนี้ได้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest: wasByokAttempt,
          byokQuotaMessage: "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 5 เครดิตเพื่อถอดเสียงครับ",
        }
      );
      console.error("[Cinema Transcribe Chunk] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 6. Scene-aware contextual word & slang explanation (literal vs scene meaning + register + usage tip)
  app.post("/api/cinema/explain-word", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser as VerifiedAuthUser;
    const paidWithCredits = Boolean(req.body?.paidWithCredits);
    const reqByok = typeof req.body?.byokKey === "string" ? req.body.byokKey.trim() : "";
    const wasByokRequest = Boolean(!paidWithCredits && reqByok.length > 15);
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;
    try {
      const { word, lineText, language, title } = req.body || {};
      const cleanWord = String(word || "").trim().slice(0, 80);
      const cleanLine = String(lineText || "").trim().slice(0, 400);
      if (!cleanWord) {
        return res.status(400).json({ error: "กรุณาระบุคำศัพท์ที่ต้องการอธิบายครับ" });
      }

      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "karaoke_explain",
        creditCost: 1,
        preferByok: wasByokRequest,
        byokKey: reqByok,
        requireFullPageAccess: true,
        featureLockedMessage: CINEMA_LOCKED_MESSAGE,
        requireExplicitCreditConsent: true,
        explicitCreditConsent: paidWithCredits,
        missingConsentStatus: 403,
        missingConsentPayload: {
          byokRequired: true,
          error: "ต้องเชื่อมคีย์ฟรี BYOK หรือใช้ 1 เครดิตเพื่อเจาะลึกคำศัพท์/สแลงในฉากนี้ครับ",
        },
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const lang = normalizeKaraokeLanguage(String(language || "en"), "en");
      const langMeta = getKaraokeLanguageMeta(lang);

      const prompt = `Explain the word/phrase "${cleanWord}" from this movie/video dialogue line in Thai for a Thai language learner.
Video: "${String(title || "Movie").slice(0, 120)}"
Language: ${langMeta.labelEn}
Dialogue line: "${cleanLine}"

Return strict JSON:
- word: exact word/phrase
- reading: ${langMeta.readingInstructionEn}
- literalMeaningTh: literal dictionary meaning in Thai
- sceneMeaningTh: what it really means in THIS scene/context in natural Thai
- registerTh: tone/register in Thai (e.g. "ภาษาพูดกันเอง", "สแลง", "ประชดขำๆ", "สุภาพ/ทางการ")
- usageTipTh: 1-2 concise Thai sentences explaining when native speakers actually use this word
- example: 1 short natural example sentence in ${langMeta.labelEn} with Thai translation in parentheses`;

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
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              word: { type: Type.STRING },
              reading: { type: Type.STRING },
              literalMeaningTh: { type: Type.STRING },
              sceneMeaningTh: { type: Type.STRING },
              registerTh: { type: Type.STRING },
              usageTipTh: { type: Type.STRING },
              example: { type: Type.STRING },
            },
            required: ["word", "literalMeaningTh", "sceneMeaningTh", "registerTh", "usageTipTh"],
          },
        },
      });

      const parsed = safeParseJson(aiRes.text || "{}");
      const billing = await reservation.commitSuccess();
      return res.json({
        word: String(parsed.word || cleanWord),
        reading: String(parsed.reading || ""),
        literalMeaningTh: String(parsed.literalMeaningTh || ""),
        sceneMeaningTh: String(parsed.sceneMeaningTh || ""),
        registerTh: String(parsed.registerTh || "ภาษาพูด"),
        usageTipTh: String(parsed.usageTipTh || ""),
        example: parsed.example ? String(parsed.example) : undefined,
        usedByok: aiRes.usedByok,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) await reservation.rollback();
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถอธิบายคำศัพท์นี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest,
          byokQuotaMessage: "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 1 เครดิตครับ",
        }
      );
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 7. Full-Clip Deep Memory Summary (~200-300 words) for Live AI Discussion
  //    Cached per clip in Firestore (FREE 0 credits / 0 BYOK on cache hit),
  //    or 1 credit / 1 BYOK unit (10 uses/cycle) on gemini-3.5-flash-lite.
  app.post("/api/cinema/summarize-clip", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser as VerifiedAuthUser;
    const paidWithCredits = Boolean(req.body?.paidWithCredits);
    const reqByok = typeof req.body?.byokKey === "string" ? req.body.byokKey.trim() : "";
    const wasByokRequest = Boolean(!paidWithCredits && reqByok.length > 15);
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;

    try {
      if (!(await ensureCinemaAccess(authUser, res))) return;

      const {
        videoKey: rawVideoKey,
        videoId: rawVideoId,
        title,
        channel,
        language,
        durationSec,
        lines: rawInputLines,
        skipGlobalCache: rawSkipGlobalCache,
        forceRefresh: rawForceRefresh,
      } = req.body || {};

      const cleanVideoKey = String(rawVideoKey || "")
        .trim()
        .replace(/[^a-zA-Z0-9_\-:]/g, "")
        .slice(0, 120);
      if (!cleanVideoKey) {
        return res.status(400).json({ error: "ไม่พบรหัสคลิปวิดีโอที่ถูกต้องครับ" });
      }

      const skipGlobalCache = Boolean(rawSkipGlobalCache) || cleanVideoKey.startsWith("mp4_");
      const forceRefresh = Boolean(rawForceRefresh);

      // 1. Check global cache FIRST (FREE 0 credits / 0 BYOK for everyone!)
      if (!skipGlobalCache && !forceRefresh) {
        const memHit = clipSummaryMemoryCache.get(cleanVideoKey);
        if (memHit) {
          return res.json({ cached: true, summary: memHit });
        }
        if (firestoreAdmin) {
          try {
            const docSnap = await firestoreAdmin
              .collection("cinema_videos")
              .doc(cleanVideoKey)
              .get();
            if (docSnap.exists) {
              const cachedSummary = normalizeCachedClipSummary(docSnap.data()?.clipSummary);
              if (cachedSummary) {
                clipSummaryMemoryCache.set(cleanVideoKey, cachedSummary);
                return res.json({ cached: true, summary: cachedSummary });
              }
            }
          } catch (cacheErr) {
            console.warn("[Cinema Summary] Cache read skipped:", cacheErr);
          }
        }
      }

      // 2. Gather the FULL video transcript from client lines + cached Firestore chunks + YouTube CC fallback
      const collected: Array<{ startSec: number; text: string; speaker?: string }> = [];
      if (Array.isArray(rawInputLines)) {
        for (const item of rawInputLines.slice(0, 2500)) {
          const text = String(item?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
          if (!text) continue;
          const startSec = Math.max(0, Number(item?.startSec) || 0);
          const speaker = item?.speaker ? String(item.speaker).trim().slice(0, 40) : undefined;
          collected.push({ startSec, text, speaker });
        }
      }

      if (!skipGlobalCache && collected.length < 20) {
        const { chunks } = await readAllCachedChunksForVideo(cleanVideoKey);
        const sortedChunkKeys = Object.keys(chunks)
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 0)
          .sort((a, b) => a - b);
        for (const idx of sortedChunkKeys) {
          for (const line of chunks[idx]?.lines || []) {
            const text = String(line?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
            if (!text) continue;
            collected.push({
              startSec: Math.max(0, Number(line.startSec) || 0),
              text,
              speaker: line.speaker ? String(line.speaker).trim().slice(0, 40) : undefined,
            });
          }
        }
      }

      const cleanVideoId = extractYouTubeVideoIdCinema(String(rawVideoId || ""));
      const resolvedLang = normalizeKaraokeLanguage(String(language || "en"), "en");
      if (!skipGlobalCache && collected.length < 5) {
        const cachedRawForSummary = await readCachedRawCaptions(cleanVideoKey);
        if (cachedRawForSummary?.lines?.length) {
          for (const line of cachedRawForSummary.lines.slice(0, 2500)) {
            const text = String(line?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
            if (!text) continue;
            collected.push({ startSec: Math.max(0, Number(line.startSec) || 0), text });
          }
        }
      }

      // Deduplicate & sort chronologically across the entire video
      collected.sort((a, b) => a.startSec - b.startSec);
      const deduped: Array<{ startSec: number; text: string; speaker?: string }> = [];
      const seenKeys = new Set<string>();
      for (const item of collected) {
        const key = `${Math.round(item.startSec)}_${item.text.toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        deduped.push(item);
      }

      const MAX_TRANSCRIPT_CHARS = 90_000;
      const formatMmSs = (sec: number) => {
        const s = Math.max(0, Math.floor(sec));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${String(r).padStart(2, "0")}`;
      };

      // If transcript exceeds 90K chars (e.g. 2+ hour video), sample evenly from start to finish so the full arc is preserved
      let selectedForPrompt = deduped;
      let transcriptText = selectedForPrompt
        .map((l) => `[${formatMmSs(l.startSec)}]${l.speaker ? ` ${l.speaker}:` : ""} ${l.text}`)
        .join("\n");

      if (transcriptText.length > MAX_TRANSCRIPT_CHARS) {
        const ratio = MAX_TRANSCRIPT_CHARS / transcriptText.length;
        const step = Math.max(2, Math.ceil(1 / ratio));
        selectedForPrompt = deduped.filter((_, idx) => idx % step === 0 || idx === deduped.length - 1);
        transcriptText = selectedForPrompt
          .map((l) => `[${formatMmSs(l.startSec)}]${l.speaker ? ` ${l.speaker}:` : ""} ${l.text}`)
          .join("\n")
          .slice(0, MAX_TRANSCRIPT_CHARS);
      }

      if (deduped.length < 2 || transcriptText.trim().length < 20) {
        return res.status(400).json({
          error:
            "ยังไม่มีบทพูด/ซับไตเติลของคลิปนี้เพียงพอสำหรับสรุปครับ กรุณาโหลดซับไตเติลหรือวางสคริปต์ก่อนนะครับ",
        });
      }

      // 3. Reserve 1 credit OR 1 BYOK unit (10 uses/cycle) atomically BEFORE calling Gemini
      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "cinema_summary",
        creditCost: 1,
        preferByok: wasByokRequest,
        byokKey: reqByok,
        requireFullPageAccess: true,
        featureLockedMessage: CINEMA_LOCKED_MESSAGE,
        requireExplicitCreditConsent: true,
        explicitCreditConsent: paidWithCredits,
        missingConsentStatus: 403,
        missingConsentPayload: {
          byokRequired: true,
          error:
            "ต้องเชื่อมคีย์ฟรี BYOK (ฟรี 10 คลิป/รอบ) หรือใช้ 1 เครดิตเพื่อสรุปเนื้อหาคลิปนี้ครั้งแรกครับ",
        },
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const langMeta = getKaraokeLanguageMeta(resolvedLang);
      const cleanTitle = String(title || "Video").trim().slice(0, 160);
      const cleanChannel = String(channel || "").trim().slice(0, 120);
      const durationMin = Math.max(1, Math.round((Number(durationSec) || 300) / 60));

      const prompt = `You are preparing a concise, accurate, spoiler-aware full-video memory brief for a live AI language tutor so the tutor knows the ENTIRE video thoroughly (beginning, middle, climax/turning points, and conclusion) without needing the raw transcript.

Video Title: "${cleanTitle}"
Channel / Source: "${cleanChannel || "Unknown"}"
Target Learning Language: ${langMeta.labelEn}
Approx. Duration: ~${durationMin} min (${deduped.length} subtitle lines)

Full Chronological Transcript:
${transcriptText}

Return STRICT JSON with these fields:
1. summaryTh: A clear, accurate Thai summary of the ENTIRE video (~140–220 Thai words) covering the opening premise, main events/arguments in chronological order, key turning points or examples, and the ending/conclusion. Stick strictly to facts actually stated in the transcript.
2. summaryTargetLang: A compact, information-dense ~180–260 word summary written in ${langMeta.labelEn} covering the full arc, key facts/scenes, emotional tone, and conclusion so a live AI tutor can discuss ANY part of the video accurately.
3. keyCharactersOrSpeakers: Array of 1–6 main speakers or characters mentioned/speaking in the video (short label + brief role).
4. mainThemes: Array of 3–5 core themes, topics, or takeaways (concise phrases in Thai + ${langMeta.labelEn} if helpful).
5. discussionQuestions: Array of 3–4 engaging open-ended discussion questions in ${langMeta.labelEn} specifically about actual events/ideas in THIS video, each followed by a short Thai translation in parentheses.`;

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
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summaryTh: { type: Type.STRING },
              summaryTargetLang: { type: Type.STRING },
              keyCharactersOrSpeakers: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              mainThemes: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              discussionQuestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              "summaryTh",
              "summaryTargetLang",
              "keyCharactersOrSpeakers",
              "mainThemes",
              "discussionQuestions",
            ],
          },
        },
      });

      const parsed = safeParseJson(aiRes.text || "{}");
      const now = Date.now();
      const summary = normalizeCachedClipSummary({
        ...parsed,
        lineCount: deduped.length,
        cachedAt: now,
        createdByUid: authUser.uid,
      });

      if (!summary) {
        throw new Error("AI ส่งข้อมูลบทสรุปไม่ครบถ้วน กรุณาลองกดสรุปใหม่อีกครั้งครับ");
      }

      // 4. Persist globally to cinema_videos/{videoKey} so all future sessions get it FREE
      if (!skipGlobalCache) {
        clipSummaryMemoryCache.set(cleanVideoKey, summary);
        if (firestoreAdmin) {
          try {
            await firestoreAdmin
              .collection("cinema_videos")
              .doc(cleanVideoKey)
              .set(
                {
                  videoKey: cleanVideoKey,
                  ...(cleanVideoId ? { videoId: cleanVideoId } : {}),
                  title: cleanTitle,
                  ...(cleanChannel ? { channel: cleanChannel } : {}),
                  language: resolvedLang,
                  clipSummary: summary,
                  updatedAt: now,
                },
                { merge: true }
              );
          } catch (persistErr) {
            console.warn("[Cinema Summary] Failed to persist summary cache:", persistErr);
          }
        }
      }

      const billing = await reservation.commitSuccess();
      return res.json({
        cached: false,
        summary,
        usedByok: aiRes.usedByok,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) await reservation.rollback();
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถสรุปเนื้อหาคลิปนี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
        {
          wasByokRequest,
          byokQuotaMessage:
            "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 1 เครดิตเพื่อสรุปคลิปนี้ครับ",
        }
      );
      console.error("[Cinema Summarize Clip] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });

  // 8. Graceful Fallback: Transcribe & Translate a 5-min YouTube chunk directly via Gemini YouTube URL
  //    Used when a YouTube video has no native CC OR Supadata monthly quota is exhausted.
  //    Cached permanently in Firestore cinema_videos/{videoKey}/chunks/{chunkIndex} so everyone reuses it FREE!
  app.post("/api/cinema/transcribe-youtube-chunk", requireFirebaseAuth, aiHeavyRateLimiter, async (req, res) => {
    const authUser = (req as any).authUser as VerifiedAuthUser;
    const paidWithCredits = Boolean(req.body?.paidWithCredits);
    const reqByok = typeof req.body?.byokKey === "string" ? req.body.byokKey.trim() : "";
    const wasByokRequest = Boolean(!paidWithCredits && reqByok.length > 15);
    let reservation: Awaited<ReturnType<typeof reserveAiExecution>> | null = null;

    try {
      if (!(await ensureCinemaAccess(authUser, res))) return;

      const {
        videoKey: rawVideoKey,
        videoId: rawVideoId,
        curatedId,
        title,
        channel,
        language,
        languageLabel,
        category,
        thumbnailUrl,
        durationSec,
        totalChunks,
        chunkIndex: rawChunkIndex,
      } = req.body || {};

      const cleanVideoId = extractYouTubeVideoIdCinema(String(rawVideoId || ""));
      if (!cleanVideoId) {
        return res.status(400).json({ error: "ไม่พบรหัสวิดีโอ YouTube ที่ถูกต้องครับ" });
      }
      const videoKey =
        String(rawVideoKey || "")
          .trim()
          .replace(/[^a-zA-Z0-9_\-:]/g, "")
          .slice(0, 120) || makeCinemaVideoKey({ curatedId, videoId: cleanVideoId });

      const safeDurationSec = Math.max(30, Math.min(14_400, Number(durationSec) || 300));
      const safeTotalChunks = Math.max(
        1,
        Math.min(48, Number(totalChunks) || Math.ceil(safeDurationSec / CINEMA_CHUNK_DURATION_SEC))
      );
      const chunkIndex = Math.max(0, Math.min(safeTotalChunks - 1, Math.floor(Number(rawChunkIndex) || 0)));

      // Return cached chunk FREE if already transcribed by anyone!
      const cachedHit = await readCachedChunk(videoKey, chunkIndex);
      if (cachedHit && cachedHit.lines.length > 0) {
        return res.json({ cached: true, chunk: cachedHit });
      }

      // Reserve 5 credits OR 1 BYOK unit (video_subtitle: 1/cycle) atomically
      reservation = await reserveAiExecution(firestoreAdmin, authUser, {
        feature: "video_subtitle",
        creditCost: 5,
        preferByok: wasByokRequest,
        byokKey: reqByok,
        requireFullPageAccess: true,
        featureLockedMessage: CINEMA_LOCKED_MESSAGE,
        requireExplicitCreditConsent: true,
        explicitCreditConsent: paidWithCredits,
        missingConsentStatus: 403,
        missingConsentPayload: {
          byokRequired: true,
          error:
            "ต้องเชื่อมคีย์ฟรี BYOK (ฟรี 1 ช่วง/รอบ) หรือใช้ 5 เครดิตเพื่อให้ AI ถอดบทพูดจากลิงก์ YouTube ช่วงนี้ครับ",
        },
      });
      if (!reservation.ok) {
        return res.status(reservation.status).json(reservation.payload);
      }

      const startSec = chunkIndex * CINEMA_CHUNK_DURATION_SEC;
      const endSec = Math.min(safeDurationSec, startSec + CINEMA_CHUNK_DURATION_SEC);
      const segmentLenSec = Math.max(15, endSec - startSec);
      const resolvedLang = normalizeKaraokeLanguage(String(language || "en"), "en");
      const langMeta = getKaraokeLanguageMeta(resolvedLang);
      const cleanTitle = String(title || "YouTube Video").trim().slice(0, 160);
      const cleanChannel = String(channel || "YouTube").trim().slice(0, 120);

      const prompt = `Listen carefully to the spoken dialogue in this YouTube video segment (from ${startSec}s to ${endSec}s, duration ~${segmentLenSec}s).
Video Title: "${cleanTitle}"
Target Learning Language: ${langMeta.labelEn}

Transcribe EVERY spoken sentence accurately in its original spoken language (${langMeta.labelEn}), and translate each sentence into natural Thai for a Thai language learner.

Rules:
- Return chronological lines covering ONLY the segment between ${startSec}s and ${endSec}s.
- startSec and endSec MUST be absolute timestamps in seconds within the video (between ${startSec} and ${endSec}).
- Include natural reading guide: ${langMeta.readingInstructionEn}.
- Include thaiTranslation in natural spoken Thai.
- Add slangNote (in Thai) ONLY when a line has notable slang, idiom, or cultural nuance.
- Extract 3 to 6 useful keyExpressions spoken in this segment.
- Return STRICT JSON matching the schema.`;

      const ytUrl = `https://www.youtube.com/watch?v=${cleanVideoId}`;
      const aiRes = await generateContentWithByokFallback({
        contents: [
          {
            role: "user",
            parts: [
              {
                fileData: {
                  fileUri: ytUrl,
                  mimeType: "video/mp4",
                },
                videoMetadata: {
                  startOffset: `${startSec}s`,
                  endOffset: `${endSec}s`,
                },
              } as any,
              { text: prompt },
            ],
          },
        ],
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
              lines: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    speaker: { type: Type.STRING },
                    text: { type: Type.STRING },
                    reading: { type: Type.STRING },
                    thaiTranslation: { type: Type.STRING },
                    slangNote: { type: Type.STRING },
                  },
                  required: ["startSec", "endSec", "text", "thaiTranslation"],
                },
              },
              keyExpressions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    expression: { type: Type.STRING },
                    reading: { type: Type.STRING },
                    meaningTh: { type: Type.STRING },
                    registerTh: { type: Type.STRING },
                    exampleLine: { type: Type.STRING },
                    usageTipTh: { type: Type.STRING },
                  },
                  required: ["expression", "meaningTh", "exampleLine"],
                },
              },
            },
            required: ["lines", "keyExpressions"],
          },
        },
      });

      const parsed = safeParseJson(aiRes.text || "{}");
      const rawOutputLines: any[] = Array.isArray(parsed?.lines) ? parsed.lines : [];
      const cleanedLines: CinemaLine[] = rawOutputLines
        .filter((l) => l && typeof l.text === "string" && l.text.trim())
        .map((l, idx) => {
          // If Gemini returned relative timestamps (0..300) for chunkIndex > 0, offset them automatically
          let s = Number(l.startSec);
          let e = Number(l.endSec);
          if (!Number.isFinite(s) || s < 0) s = startSec + idx * 3;
          if (chunkIndex > 0 && s < startSec - 5 && s <= segmentLenSec + 10) {
            s += startSec;
            if (Number.isFinite(e)) e += startSec;
          }
          s = Math.max(startSec, Math.min(endSec - 0.5, s));
          if (!Number.isFinite(e) || e <= s) e = Math.min(endSec, s + 3);
          e = Math.max(s + 0.5, Math.min(endSec, e));
          return {
            id: `ytai_${chunkIndex}_${idx}_${Math.round(s * 10)}`,
            index: idx,
            startSec: Math.round(s * 100) / 100,
            endSec: Math.round(e * 100) / 100,
            speaker: l.speaker ? String(l.speaker).trim().slice(0, 40) : undefined,
            text: String(l.text).trim().slice(0, 400),
            reading: l.reading ? String(l.reading).trim().slice(0, 400) : undefined,
            pinyin: resolvedLang === "zh" && l.reading ? String(l.reading).trim().slice(0, 400) : undefined,
            thaiTranslation: String(l.thaiTranslation || "").trim().slice(0, 500),
            slangNote: l.slangNote ? String(l.slangNote).trim().slice(0, 300) : undefined,
          };
        })
        .sort((a, b) => a.startSec - b.startSec)
        .map((l, idx) => ({ ...l, index: idx }));

      if (cleanedLines.length === 0) {
        throw new Error("ไม่พบเสียงพูดที่ชัดเจนในวิดีโอช่วงนี้ครับ กรุณาลองเลือกช่วงอื่นหรือวางซับเอง");
      }

      const keyExpressions = (Array.isArray(parsed?.keyExpressions) ? parsed.keyExpressions : [])
        .filter((k: any) => k && typeof k.expression === "string" && k.expression.trim())
        .slice(0, 8)
        .map((k: any) => ({
          expression: String(k.expression).trim().slice(0, 120),
          reading: k.reading ? String(k.reading).trim().slice(0, 120) : undefined,
          meaningTh: String(k.meaningTh || "").trim().slice(0, 240),
          registerTh: k.registerTh ? String(k.registerTh).trim().slice(0, 60) : undefined,
          exampleLine: String(k.exampleLine || "").trim().slice(0, 300),
          usageTipTh: k.usageTipTh ? String(k.usageTipTh).trim().slice(0, 260) : undefined,
        }));

      const now = Date.now();
      const chunkData: CinemaChunkData = {
        chunkIndex,
        startSec,
        endSec,
        lines: cleanedLines,
        keyExpressions,
        sourceMethod: "gemini_youtube",
        cachedAt: now,
        updatedAt: now,
        createdByUid: authUser.uid,
      };

      const manifestEntry = await persistChunkToGlobalCache({
        videoKey,
        videoId: cleanVideoId,
        curatedId: curatedId ? String(curatedId) : undefined,
        title: cleanTitle,
        channel: cleanChannel,
        language: resolvedLang,
        languageLabel: String(languageLabel || langMeta.labelTh),
        category: (category || "shorts") as CinemaCategory,
        thumbnailUrl: String(thumbnailUrl || `https://i.ytimg.com/vi/${cleanVideoId}/hqdefault.jpg`),
        durationSec: safeDurationSec,
        totalChunks: safeTotalChunks,
        chunk: chunkData,
        uid: authUser.uid,
      });

      const billing = await reservation.commitSuccess();
      return res.json({
        cached: false,
        chunk: chunkData,
        manifestEntry,
        usedByok: aiRes.usedByok,
        subscription: billing.subscription || undefined,
        byokUsage: billing.byokUsage || undefined,
      });
    } catch (err: any) {
      if (reservation && reservation.ok) await reservation.rollback();
      const formatted = formatAiRouteError(
        err,
        "ไม่สามารถให้ AI ถอดบทพูดจากลิงก์ YouTube ช่วงนี้ได้ (คลิปอาจติดจำกัดสิทธิ์หรือไม่มีเสียงพูด) กรุณาลองวางไฟล์ .SRT หรือสคริปต์แทนครับ",
        {
          wasByokRequest,
          byokQuotaMessage:
            "โควตาคีย์ส่วนตัว (BYOK) เต็มชั่วคราว กรุณารอสักครู่หรือใช้ 5 เครดิตเพื่อถอดบทพูดช่วงนี้ครับ",
        }
      );
      console.error("[Cinema Transcribe YouTube Chunk] Error:", err);
      return res.status(formatted.status).json(formatted.payload);
    }
  });
}
