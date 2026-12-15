import type { Express, RequestHandler } from "express";
import { GoogleGenAI } from "@google/genai";
import { CURATED_LIVE_VOICES, type TutorLang, type TutorVoiceItem } from "../data/tutorPersonas";

interface TutorVoiceRouteDeps {
  app: Express;
  requireFirebaseAuth: RequestHandler;
  proxyRateLimiter: RequestHandler;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
}

const VOICE_CATALOG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
let cachedCatalog: { fetchedAt: number; voices: TutorVoiceItem[] } | null = null;

// Cache generated WAV previews in memory (capped at 120 entries) so previews are instant & near-zero cost
const PREVIEW_CACHE_MAX = 120;
const voicePreviewCache = new Map<string, { audioBase64: string; mimeType: string; cachedAt: number }>();

function inferGender(raw?: string): "male" | "female" | "neutral" {
  const v = String(raw || "").toLowerCase();
  if (v.includes("female") || v === "f" || v.includes("woman")) return "female";
  if (v.includes("male") || v === "m" || v.includes("man")) return "male";
  return "neutral";
}

function inferToneTh(desc?: string, pitch?: string): string {
  const s = `${desc || ""} ${pitch || ""}`.toLowerCase();
  if (s.includes("warm") || s.includes("sooth") || s.includes("gentle")) return "อบอุ่น นุ่มนวล";
  if (s.includes("bright") || s.includes("upbeat") || s.includes("lively") || s.includes("cheer")) return "สดใส ร่าเริง";
  if (s.includes("deep") || s.includes("low") || s.includes("gravel") || s.includes("bold")) return "ทุ้มลึก เท่";
  if (s.includes("firm") || s.includes("authorit") || s.includes("crisp") || s.includes("clear")) return "ชัดเจน จริงจัง";
  if (s.includes("playful") || s.includes("energetic") || s.includes("excit")) return "ขี้เล่น สนุกสนาน";
  if (s.includes("calm") || s.includes("easy") || s.includes("relax") || s.includes("casual")) return "ชิลๆ ฟังสบาย";
  return "ธรรมชาติ เป็นกันเอง";
}

function normalizeVoiceEntry(v: any, curatedMap: Map<string, TutorVoiceItem>): TutorVoiceItem | null {
  const id = String(v?.id || v?.name || "").trim();
  if (!id || !/^[a-zA-Z0-9_\-]{2,64}$/.test(id)) return null;

  const curated = curatedMap.get(id.toLowerCase());
  const displayName = String(v?.display_name || curated?.displayName || id).trim();
  const gender = curated?.gender || inferGender(v?.gender);
  const langCodes: string[] = Array.isArray(v?.language_codes)
    ? v.language_codes.map(String)
    : v?.language_code
    ? [String(v.language_code)]
    : curated?.languageCodes || ["en-US"];
  const accent = String(v?.accent || curated?.accent || langCodes[0] || "International").trim();
  const description = String(v?.description || curated?.description || "").trim();
  const toneTh = curated?.toneTh || inferToneTh(description, v?.pitch);

  return {
    id,
    displayName,
    gender,
    accent,
    toneTh,
    description,
    languageCodes: langCodes,
    featured: Boolean(curated?.featured),
  };
}

async function fetchFullVoiceCatalog(
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI
): Promise<TutorVoiceItem[]> {
  if (cachedCatalog && Date.now() - cachedCatalog.fetchedAt < VOICE_CATALOG_TTL_MS) {
    return cachedCatalog.voices;
  }

  const curatedMap = new Map<string, TutorVoiceItem>();
  for (const item of CURATED_LIVE_VOICES) {
    curatedMap.set(item.id.toLowerCase(), item);
  }

  const mergedMap = new Map<string, TutorVoiceItem>();
  // Put curated featured voices first
  for (const item of CURATED_LIVE_VOICES) {
    mergedMap.set(item.id.toLowerCase(), item);
  }

  try {
    const liveAi = getServerLiveGeminiClient("v1beta");
    if ((liveAi as any)?.voices?.list) {
      const resp = await (liveAi as any).voices.list({
        type: ["prebuilt"],
        page_size: 250,
      });
      const list = Array.isArray(resp?.voices) ? resp.voices : [];
      for (const raw of list) {
        const normalized = normalizeVoiceEntry(raw, curatedMap);
        if (normalized) {
          const key = normalized.id.toLowerCase();
          const existing = mergedMap.get(key);
          if (existing) {
            mergedMap.set(key, {
              ...normalized,
              toneTh: existing.toneTh,
              featured: true,
            });
          } else {
            mergedMap.set(key, normalized);
          }
        }
      }
    }
  } catch (err: any) {
    console.warn("[/api/tutor/voices] Dynamic voices.list fallback to curated set:", err?.message || err);
  }

  const all = Array.from(mergedMap.values()).sort((a, b) => {
    if (a.featured && !b.featured) return -1;
    if (!a.featured && b.featured) return 1;
    return a.displayName.localeCompare(b.displayName);
  });

  cachedCatalog = { fetchedAt: Date.now(), voices: all };
  return all;
}

function getPreviewSampleText(lang: TutorLang, displayName: string): { text: string; style: string } {
  if (lang === "CN") {
    return {
      text: `你好！我是${displayName}，今天我们一起来轻松练习中文对话吧！`,
      style: "Warm, natural, clear Mandarin Chinese language tutor",
    };
  }
  if (lang === "TH") {
    return {
      text: `สวัสดีครับ ผมคือ ${displayName} พร้อมช่วยคุณฝึกพูดภาษาอย่างสนุกและเป็นธรรมชาติแล้วครับ`,
      style: "Friendly, clear, natural Thai language tutor",
    };
  }
  return {
    text: `Hey there! I'm ${displayName}. Ready to practice speaking naturally together today?`,
    style: "Friendly, clear, natural English language tutor",
  };
}

export function registerTutorVoiceRoutes(deps: TutorVoiceRouteDeps) {
  const { app, requireFirebaseAuth, proxyRateLimiter, getServerLiveGeminiClient } = deps;

  /**
   * GET /api/tutor/voices
   * Returns curated + dynamic Gemini Live prebuilt voices with gender, accent, and search filters.
   */
  app.get("/api/tutor/voices", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      const genderFilter = String(req.query.gender || "all").toLowerCase();
      const search = String(req.query.search || "").trim().toLowerCase();
      const featuredOnly = String(req.query.featuredOnly || "false") === "true";

      let voices = await fetchFullVoiceCatalog(getServerLiveGeminiClient);

      // If user searches something not found in first 250 cached page, try live search directly
      if (search.length >= 2) {
        const localMatches = voices.filter(
          (v) =>
            v.displayName.toLowerCase().includes(search) ||
            v.id.toLowerCase().includes(search) ||
            v.accent.toLowerCase().includes(search) ||
            v.toneTh.toLowerCase().includes(search) ||
            v.description.toLowerCase().includes(search)
        );
        if (localMatches.length < 8) {
          try {
            const liveAi = getServerLiveGeminiClient("v1beta");
            if ((liveAi as any)?.voices?.list) {
              const liveSearchRes = await (liveAi as any).voices.list({
                type: ["prebuilt"],
                page_size: 40,
                search,
              });
              const extraList = Array.isArray(liveSearchRes?.voices) ? liveSearchRes.voices : [];
              const curatedMap = new Map(CURATED_LIVE_VOICES.map((c) => [c.id.toLowerCase(), c]));
              const seen = new Set(localMatches.map((m) => m.id.toLowerCase()));
              for (const raw of extraList) {
                const norm = normalizeVoiceEntry(raw, curatedMap);
                if (norm && !seen.has(norm.id.toLowerCase())) {
                  seen.add(norm.id.toLowerCase());
                  localMatches.push(norm);
                }
              }
            }
          } catch {}
        }
        voices = localMatches;
      }

      if (featuredOnly && !search) {
        voices = voices.filter((v) => v.featured);
      }

      if (genderFilter === "male" || genderFilter === "female") {
        voices = voices.filter((v) => v.gender === genderFilter);
      }

      return res.json({
        voices: voices.slice(0, 120),
        totalAvailable: cachedCatalog?.voices.length || CURATED_LIVE_VOICES.length,
      });
    } catch (err: any) {
      console.error("[/api/tutor/voices] Error:", err?.message || err);
      return res.json({
        voices: CURATED_LIVE_VOICES,
        totalAvailable: CURATED_LIVE_VOICES.length,
      });
    }
  });

  /**
   * POST /api/tutor/voice-preview
   * Synthesizes a short 1-sentence preview using Gemini 3.8 Flash Lite TTS with the exact prebuiltVoiceConfig.
   * Cached in server memory so repeat previews are instant and 0 cost.
   */
  app.post("/api/tutor/voice-preview", requireFirebaseAuth, proxyRateLimiter, async (req, res) => {
    try {
      const rawVoice = typeof req.body?.voiceName === "string" ? req.body.voiceName.trim() : "";
      if (!/^[a-zA-Z0-9_\-]{2,64}$/.test(rawVoice)) {
        return res.status(400).json({ error: "ชื่อเสียงไม่ถูกต้อง" });
      }
      const rawLang = String(req.body?.lang || "EN").toUpperCase();
      const lang: TutorLang = rawLang === "CN" ? "CN" : rawLang === "TH" ? "TH" : "EN";
      const displayName =
        typeof req.body?.displayName === "string" && req.body.displayName.trim()
          ? req.body.displayName.trim().slice(0, 40)
          : rawVoice;

      const cacheKey = `${rawVoice.toLowerCase()}::${lang}`;
      const hit = voicePreviewCache.get(cacheKey);
      if (hit) {
        return res.json({
          audioBase64: hit.audioBase64,
          mimeType: hit.mimeType,
          cached: true,
        });
      }

      const ttsAi = getServerLiveGeminiClient("v1beta");
      const sample = getPreviewSampleText(lang, displayName);

      const response = await ttsAi.models.generateContent({
        model: "gemini-3.8-flash-lite-tts",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: sample.text,
                speechMetadata: {
                  style: sample.style,
                },
              } as any,
            ],
          },
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: rawVoice },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        return res.status(502).json({ error: "ไม่สามารถสร้างเสียงตัวอย่างได้ในขณะนี้" });
      }

      // Evict oldest entry if cache full
      if (voicePreviewCache.size >= PREVIEW_CACHE_MAX) {
        const oldestKey = voicePreviewCache.keys().next().value;
        if (oldestKey) voicePreviewCache.delete(oldestKey);
      }
      voicePreviewCache.set(cacheKey, {
        audioBase64: base64Audio,
        mimeType: "audio/wav",
        cachedAt: Date.now(),
      });

      return res.json({
        audioBase64: base64Audio,
        mimeType: "audio/wav",
        cached: false,
      });
    } catch (err: any) {
      console.error("[/api/tutor/voice-preview] Error:", err?.message || err);
      return res.status(500).json({
        error: "ไม่สามารถเล่นตัวอย่างเสียงนี้ได้ในขณะนี้ กรุณาลองเสียงอื่นหรือเริ่มสายเพื่อฟังเสียงจริงครับ",
      });
    }
  });
}
