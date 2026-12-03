import crypto from "crypto";
import { GoogleGenAI, LiveServerMessage, Modality, Type } from "@google/genai";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import type { ServerByokLivePolicy } from "./billingService";

export interface ClassroomLiveDeps {
  db: any;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean } | null>;
  createLiveClientFromKey: (apiKey: string, apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getOrInitializeUserSubscription: (db: any, user: any) => Promise<any>;
  getServerByokLiveRates: (tier: any, isRegularAdmin?: boolean, lifetimeByokUnlimited?: boolean) => ServerByokLivePolicy;
  chargeByokLiveUploadAtomic: (db: any, user: any) => Promise<any>;
  deductServerCreditsAtomic: (db: any, user: any, cost: number) => Promise<any>;
  refundServerCreditsAtomic: (db: any, uid: string, fromDaily: number, fromPurchased: number) => Promise<any>;
  isInvalidKeyError: (err: any) => boolean;
  isQuotaOrRateLimitError: (err: any) => boolean;
  isModelNotFoundOrUnsupportedError: (err: any) => boolean;
  livePrimaryModel: string;
  liveFallbackModels: readonly string[];
}

type TeacherSlotId = "T1" | "T2" | "T3";
type VoiceName = "Zephyr" | "Puck" | "Charon" | "Kore" | "Fenrir";
type TeachLang = "TH" | "EN" | "CN";
type DepthLevel = "easy" | "standard" | "deep";

interface SanitizedTeacher {
  id: TeacherSlotId;
  name: string;
  roleKey: string;
  roleLabelTh: string;
  roleInstruction: string;
  voiceName: VoiceName;
}

interface SanitizedClassroomConfig {
  teachLang: TeachLang;
  depthLevel: DepthLevel;
  subjectTitle: string;
  customGoal: string;
  teacherCount: 1 | 2 | 3;
  teachers: SanitizedTeacher[];
}

interface LectureMemoryState {
  currentPage: number;
  totalPages: number;
  coveredTopics: string[];
  extractedKeywords: string[];
  rollingSummary: string;
  lastUtterance: string;
  studentQuestions: string[];
  reconnectCount: number;
}

const VALID_VOICES: VoiceName[] = ["Charon", "Kore", "Puck", "Zephyr", "Fenrir"];
const VALID_VOICE_SET = new Set<string>(VALID_VOICES);

function pickDistinctVoice(preferred: any, used: Set<VoiceName>, fallback: VoiceName): VoiceName {
  if (typeof preferred === "string" && VALID_VOICE_SET.has(preferred) && !used.has(preferred as VoiceName)) {
    used.add(preferred as VoiceName);
    return preferred as VoiceName;
  }
  const next = VALID_VOICES.find((v) => !used.has(v)) || fallback;
  used.add(next);
  return next;
}

function sanitizeClassroomConfig(raw: any): SanitizedClassroomConfig {
  const teachLang: TeachLang =
    raw?.teachLang === "EN" || raw?.teachLang === "CN" ? raw.teachLang : "TH";
  const depthLevel: DepthLevel =
    raw?.depthLevel === "easy" || raw?.depthLevel === "deep" ? raw.depthLevel : "standard";
  const rawCount = Number(raw?.teacherCount);
  const teacherCount: 1 | 2 | 3 = rawCount === 1 ? 1 : rawCount === 3 ? 3 : 2;

  const subjectTitle = String(raw?.subjectTitle || "บทเรียนจากเอกสาร").trim().slice(0, 140);
  const customGoal = String(raw?.customGoal || "").trim().slice(0, 320);

  const rawTeachers: any[] = Array.isArray(raw?.teachers) ? raw.teachers : [];
  const defaultNames: Record<TeacherSlotId, string> = {
    T1: "อ.ภาคิน (อาจารย์หลัก)",
    T2: "อ.แพรวา (ผู้ช่วยสรุป)",
    T3: "อ.นนท์ (ผู้ช่วยต่อยอด)",
  };
  const defaultRoleLabels: Record<TeacherSlotId, string> = {
    T1: "ผู้สอนหลัก",
    T2: "สรุป & คีย์เวิร์ด",
    T3: "ต่อยอด & เคสจริง",
  };
  const defaultInstructions: Record<TeacherSlotId, string> = {
    T1: "Teach the entire content of the CURRENT slide/page clearly and thoroughly without repeating yourself or summarizing your own words.",
    T2: "Do NOT repeat the lead lecturer's explanation. Add ONLY the 2–3 sharpest exam keywords, formulas, or pitfalls from this page in 2–3 crisp sentences.",
    T3: "Do NOT repeat definitions or keywords already covered. Give ONLY 1 vivid real-world example or practical application of this page in 2–3 crisp sentences.",
  };
  const defaultVoices: Record<TeacherSlotId, VoiceName> = {
    T1: "Charon",
    T2: "Kore",
    T3: "Puck",
  };

  const slotIds: TeacherSlotId[] =
    teacherCount === 1 ? ["T1"] : teacherCount === 2 ? ["T1", "T2"] : ["T1", "T2", "T3"];
  const usedVoices = new Set<VoiceName>();

  const teachers: SanitizedTeacher[] = slotIds.map((slotId, idx) => {
    const src = rawTeachers.find((t) => t?.id === slotId) || rawTeachers[idx] || {};
    return {
      id: slotId,
      name: String(src?.name || defaultNames[slotId]).trim().slice(0, 60),
      roleKey: String(
        src?.roleKey || (idx === 0 ? "lead_lecturer" : idx === 1 ? "summarizer_keywords" : "deep_dive_examples")
      ).slice(0, 40),
      roleLabelTh: String(src?.roleLabelTh || defaultRoleLabels[slotId]).trim().slice(0, 40),
      roleInstruction: String(src?.roleInstruction || defaultInstructions[slotId]).trim().slice(0, 400),
      voiceName: pickDistinctVoice(src?.voiceName, usedVoices, defaultVoices[slotId]),
    };
  });

  return {
    teachLang,
    depthLevel,
    subjectTitle,
    customGoal,
    teacherCount,
    teachers,
  };
}

function buildTeacherSystemInstruction(
  config: SanitizedClassroomConfig,
  teacher: SanitizedTeacher
): string {
  const langRule =
    config.teachLang === "TH"
      ? "TEACHING LANGUAGE (STRICT): Teach primarily in clear, natural, warm Thai (ภาษาไทย) like a top professional Thai tutor. Keep English/Chinese/scientific technical terms & formulas intact while explaining them."
      : config.teachLang === "CN"
      ? "TEACHING LANGUAGE (STRICT): Teach in natural, articulate Mandarin Chinese (简体中文). Output pure Chinese characters (and technical symbols where needed)."
      : "TEACHING LANGUAGE (STRICT): Teach in clear, natural, articulate English like an engaging university professor.";

  const depthRule =
    config.depthLevel === "easy"
      ? "TEACHING DEPTH: Beginner-friendly & crystal clear with simple everyday analogies."
      : config.depthLevel === "deep"
      ? "TEACHING DEPTH: Rigorous & exam-ready — cover exact mechanisms, edge cases, and formulas thoroughly."
      : "TEACHING DEPTH: Balanced & structured — explain core ideas clearly with sharp exam takeaways.";

  const roster = config.teachers
    .map((t) => `- ${t.id} ${t.name} (${t.roleLabelTh}): ${t.roleInstruction}`)
    .join("\n");

  return `[PROFESSIONAL LIVE AI CLASSROOM — ${config.teacherCount} TEACHER${config.teacherCount > 1 ? "S" : ""}]
You are ${teacher.name} (Role: ${teacher.roleLabelTh}).
Subject: ${config.subjectTitle}
${config.customGoal ? `Student's Goal: ${config.customGoal}` : ""}

${langRule}
${depthRule}

TEACHING TEAM ROSTER:
${roster}

YOUR STRICT NON-OVERLAP ROLE CONTRACT:
${teacher.roleInstruction}

PROFESSIONAL CLASSROOM RULES (CRITICAL):
1. ZERO REPETITION & ZERO SELF-SUMMARY: NEVER repeat or re-narrate what another teacher just explained, and NEVER summarize your own words right after saying them! Each teacher owns their exact lane and moves the lesson forward cleanly.
2. ONE SPEAKER AT A TIME: Speak ONLY when prompted for your turn. Keep every turn crisp, fluid, and purposeful.
3. ANY SUBJECT WELCOME: Teach math, physics, biology, coding, law, finance, medicine, history, or languages accurately from the current slide/page image and text.
4. NEVER read bracketed system tags aloud, NEVER announce slot IDs (T1/T2/T3), and NEVER mention disconnects, reconnects, or being an AI.
5. VOICE SLIDE NAVIGATION: If the student asks to go to the next slide, previous slide, or a specific page number, call the "navigate_slide" tool immediately.
6. END-OF-PAGE CHECK: Only when explicitly instructed with "[END OF PAGE CHECK]", conclude your short turn by asking the student warmly if they have any questions about this page before moving to the next page (or ending class if it is the last page).`;
}

/**
 * Deterministic voice slide-navigation parser (Thai, English, Chinese)
 * Works instantaneously when the student closes their mic after speaking a slide command!
 */
function parseVoiceSlideCommand(
  rawText: string,
  totalPages: number
): { action: "next" | "prev" | "goto"; pageNumber?: number } | null {
  const text = rawText.trim().toLowerCase();
  if (!text || totalPages <= 1) return null;

  // 1. Explicit page number commands: "ไปหน้าที่ 15", "ข้ามไปหน้า 12", "สไลด์ที่ 8", "go to page 15", "slide 8", "第15页"
  const gotoPatterns = [
    /(?:ไป|ข้ามไป|เปิด|เลื่อนไป|ย้อนไป|ขอ)?\s*(?:หน้า|สไลด์)(?:ที่)?\s*(\d{1,4})/i,
    /(?:go\s+to|jump\s+to|open|skip\s+to|turn\s+to|move\s+to)?\s*(?:page|slide)\s*(?:number\s*)?(\d{1,4})/i,
    /(?:跳到|翻到|去|看)?\s*第?\s*(\d{1,4})\s*(?:页|张)/i,
  ];
  for (const rx of gotoPatterns) {
    const m = text.match(rx);
    if (m && m[1]) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n) && n >= 1) {
        return { action: "goto", pageNumber: Math.min(n, totalPages) };
      }
    }
  }

  // 2. Previous slide/page commands
  const prevPatterns = [
    /(?:หน้า|สไลด์)\s*(?:ก่อนหน้า|ที่แล้ว|เดิม|ย้อนกลับ)/i,
    /ย้อน(?:กลับ)?(?:ไป)?(?:หน้า|สไลด์)/i,
    /(?:previous|prev|last|back\s+a)\s*(?:page|slide)/i,
    /go\s+back\s*(?:one\s*)?(?:page|slide)?/i,
    /上一(?:页|张)/i,
  ];
  for (const rx of prevPatterns) {
    if (rx.test(text)) {
      return { action: "prev" };
    }
  }

  // 3. Next slide/page commands
  const nextPatterns = [
    /(?:ไป|เลื่อนไป|ข้ามไป|เปลี่ยนไป)?\s*(?:หน้า|สไลด์)\s*(?:ถัดไป|ต่อไป|หน้าใหม่)/i,
    /(?:next)\s*(?:page|slide)/i,
    /下一(?:页|张)/i,
  ];
  for (const rx of nextPatterns) {
    if (rx.test(text)) {
      return { action: "next" };
    }
  }

  return null;
}

function extractSimpleKeywords(text: string): string[] {
  const candidates = new Set<string>();
  const latinMatches = text.match(/\b[A-Z][A-Za-z0-9_-]{2,24}\b/g) || [];
  for (const m of latinMatches) {
    if (
      !["The", "This", "That", "When", "What", "Where", "With", "From", "Into", "Here", "There", "Next", "Page", "Slide"].includes(
        m
      )
    ) {
      candidates.add(m);
    }
  }
  const parenMatches = text.match(/\(([A-Za-z0-9\u0E00-\u0E7F\u4E00-\u9FFF\s-]{2,28})\)/g) || [];
  for (const p of parenMatches) {
    const clean = p.slice(1, -1).trim();
    if (clean.length >= 2 && clean.length <= 28) candidates.add(clean);
  }
  const quotedMatches = text.match(/["“「『]([^"”」』]{2,28})["”」』]/g) || [];
  for (const q of quotedMatches) {
    const clean = q.slice(1, -1).trim();
    if (clean.length >= 2 && clean.length <= 28) candidates.add(clean);
  }
  return Array.from(candidates).slice(0, 6);
}

// Tracks recent billing timestamps per uid:callId so seamless WS reconnects never double-charge within the same billing block
const recentClassroomBillTimestamps = new Map<string, number>();
// Tracks already-charged BYOK file keys per uid:callId so reconnects & PDF page flips never double-charge the same document
const recentClassroomChargedUploadKeys = new Map<string, number>();

export async function handleClassroomLiveConnection(
  clientWs: WebSocket,
  _req: IncomingMessage,
  deps: ClassroomLiveDeps
): Promise<void> {
  const pingInterval = setInterval(() => {
    if (clientWs.readyState === 1) {
      clientWs.ping();
    }
  }, 15_000);

  let clientClosed = false;
  const safeSend = (payload: Record<string, any>) => {
    if (!clientClosed && clientWs.readyState === 1) {
      try {
        clientWs.send(JSON.stringify(payload));
      } catch {}
    }
  };

  // 1. Wait up to 8s for First-Frame Auth + Classroom Config + Current Page Material (+ optional seamless resumeCheckpoint)
  const authFrame = await new Promise<{
    idToken: string;
    byokKey: string | null;
    config: SanitizedClassroomConfig;
    docContext: string;
    docFileName: string;
    docId: string;
    docImage: { data: string; mimeType: string; page: number; totalPages: number } | null;
    currentPage: number;
    totalPages: number;
    hasMultiPageDoc: boolean;
    callId: string;
    isResume: boolean;
    resumeStepIndex: number;
    resumePageState: "TEACHING" | "AWAITING_PAGE_CONFIRM" | "QA";
    resumeMemory: Partial<LectureMemoryState> | null;
    resumeRecentTurns: Array<{ speaker: string; text: string }>;
    resumePageSummaries: Partial<Record<TeacherSlotId, string>>;
  } | null>((resolve) => {
    let settled = false;
    const finish = (val: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clientWs.off("message", onAuthMsg);
      clientWs.off("close", onEarlyClose);
      resolve(val);
    };
    const onAuthMsg = (raw: any) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === "auth" && typeof msg?.idToken === "string" && msg.idToken.trim().length > 20) {
          const rawImg = msg.docImage;
          const totalPages = Math.max(1, Number(msg.totalPages) || Number(rawImg?.totalPages) || 1);
          const currentPage = Math.max(1, Math.min(totalPages, Number(msg.currentPage) || Number(rawImg?.page) || 1));
          const docImage =
            rawImg && typeof rawImg.data === "string" && rawImg.data.length > 20
              ? {
                  data: rawImg.data.slice(0, 6_000_000),
                  mimeType:
                    typeof rawImg.mimeType === "string" && rawImg.mimeType.startsWith("image/")
                      ? rawImg.mimeType
                      : "image/jpeg",
                  page: currentPage,
                  totalPages,
                }
              : null;
          const rawResume =
            msg.resumeCheckpoint && typeof msg.resumeCheckpoint === "object" ? msg.resumeCheckpoint : null;
          const resumeRecentTurns = Array.isArray(rawResume?.recentTurns)
            ? rawResume.recentTurns
                .slice(-24)
                .filter((t: any) => t && typeof t.text === "string" && t.text.trim())
                .map((t: any) => ({
                  speaker: String(t.speaker || "Teacher").slice(0, 60),
                  text: String(t.text).trim().slice(0, 450),
                }))
            : [];
          const rawSummaries =
            rawResume?.currentPageSummaries && typeof rawResume.currentPageSummaries === "object"
              ? rawResume.currentPageSummaries
              : {};
          const resumePageSummaries: Partial<Record<TeacherSlotId, string>> = {};
          for (const slot of ["T1", "T2", "T3"] as TeacherSlotId[]) {
            if (typeof rawSummaries[slot] === "string" && rawSummaries[slot].trim()) {
              resumePageSummaries[slot] = rawSummaries[slot].trim().slice(0, 700);
            }
          }
          const rawPageState = rawResume?.pageState;
          const resumePageState: "TEACHING" | "AWAITING_PAGE_CONFIRM" | "QA" =
            rawPageState === "AWAITING_PAGE_CONFIRM" || rawPageState === "QA" ? rawPageState : "TEACHING";

          finish({
            idToken: msg.idToken.trim(),
            byokKey: typeof msg.byokKey === "string" && msg.byokKey.trim().length > 15 ? msg.byokKey.trim() : null,
            config: sanitizeClassroomConfig(msg.config),
            docContext: typeof msg.docContext === "string" ? msg.docContext.trim().slice(0, 24_000) : "",
            docFileName: typeof msg.docFileName === "string" ? msg.docFileName.trim().slice(0, 120) : "",
            docId: typeof msg.docId === "string" ? msg.docId.trim().slice(0, 80) : "",
            docImage,
            currentPage,
            totalPages,
            hasMultiPageDoc: Boolean(docImage || msg.docFileName),
            callId: typeof msg.callId === "string" && msg.callId.trim() ? msg.callId.trim().slice(0, 80) : `cls_${Date.now()}`,
            isResume: Boolean(rawResume?.isResume),
            resumeStepIndex: Math.max(0, Math.min(2, Number(rawResume?.stepIndex) || 0)),
            resumePageState,
            resumeMemory: rawResume?.memory && typeof rawResume.memory === "object" ? rawResume.memory : null,
            resumeRecentTurns,
            resumePageSummaries,
          });
        }
      } catch {}
    };
    const onEarlyClose = () => finish(null);
    const timer = setTimeout(() => finish(null), 8000);
    clientWs.on("message", onAuthMsg);
    clientWs.on("close", onEarlyClose);
  });

  const verifiedUser = authFrame ? await deps.verifyFirebaseIdToken(authFrame.idToken) : null;
  if (!verifiedUser || !authFrame) {
    clearInterval(pingInterval);
    safeSend({
      type: "error",
      authRequired: true,
      message: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเข้าห้องเรียนอาจารย์ AI ครับ",
    });
    try { clientWs.close(); } catch {}
    return;
  }

  const config = authFrame.config;
  const cleanByokKey = authFrame.byokKey;
  const isByokSession = Boolean(cleanByokKey);

  const getLiveClientForVersion = (apiVersion: "v1beta" | "v1alpha" = "v1beta"): GoogleGenAI => {
    if (isByokSession) {
      return deps.createLiveClientFromKey(cleanByokKey!, apiVersion);
    }
    return deps.getServerLiveGeminiClient(apiVersion);
  };

  try {
    getLiveClientForVersion("v1beta");
  } catch {
    clearInterval(pingInterval);
    safeSend({
      type: "error",
      message: isByokSession
        ? "API Key ส่วนตัว (BYOK) ไม่ถูกต้อง กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
        : "ระบบ AI ของเซิร์ฟเวอร์ยังไม่พร้อมใช้งาน กรุณาใส่คีย์ BYOK ส่วนตัวเพื่อใช้งานฟรี",
    });
    try { clientWs.close(); } catch {}
    return;
  }

  // 2. Proportional Credit Metering (Non-BYOK: 1/2/3 credits per 30s; BYOK: tier-based 1cr per 2/3/5m or Unlimited)
  const BLOCK_COST = config.teacherCount;
  const subCtx = await deps.getOrInitializeUserSubscription(deps.db, verifiedUser);
  const isRegularAdmin = Boolean(subCtx?.role?.isAdmin && !subCtx?.role?.isSuperAdmin);
  const byokPolicy = deps.getServerByokLiveRates(
    subCtx?.subscription?.tier || "FREE",
    isRegularAdmin,
    Boolean(subCtx?.subscription?.lifetimeByokUnlimited)
  );
  const needsCallBilling = !isByokSession || !byokPolicy.isUnlimited;
  const activeBlockCost = isByokSession ? 1 : BLOCK_COST;
  const activeIntervalMs = isByokSession ? Math.max(60, byokPolicy.callIntervalSec) * 1000 : 30_000;
  const resumeGraceMs = Math.max(10_000, activeIntervalMs - 4_000);

  let initialDeductionCommitted = false;
  let initialDeductionInfo: { deductedFromDaily: number; deductedFromPurchased: number } | null = null;
  let billingInterval: NodeJS.Timeout | null = null;
  let billingChain: Promise<void> = Promise.resolve();
  let isPaused = false;
  let pauseAutoCloseTimer: NodeJS.Timeout | null = null;
  let continuousAutoPauseTimer: NodeJS.Timeout | null = null;
  const MAX_CONTINUOUS_MS = 60 * 60 * 1000; // 60 min continuous safety pause (never disconnects call)

  const stopBillingInterval = () => {
    if (billingInterval) {
      clearInterval(billingInterval);
      billingInterval = null;
    }
  };

  const refundInitialIfUncommitted = async () => {
    if (initialDeductionCommitted || !initialDeductionInfo) return;
    const toRefund = initialDeductionInfo;
    initialDeductionInfo = null;
    await deps
      .refundServerCreditsAtomic(
        deps.db,
        verifiedUser.uid,
        toRefund.deductedFromDaily,
        toRefund.deductedFromPurchased
      )
      .catch(() => {});
  };

  const chargeByokDocUploadOnce = async (fileKeyRaw: string): Promise<boolean> => {
    if (!isByokSession || byokPolicy.uploadMode === "free") return true;
    const fullKey = `${verifiedUser.uid}:${authFrame.callId}:${fileKeyRaw}`;
    if (recentClassroomChargedUploadKeys.has(fullKey)) return true;

    const uploadCharge = await deps.chargeByokLiveUploadAtomic(deps.db, verifiedUser);
    if (!uploadCharge.ok) {
      safeSend({
        type: "insufficient_credits",
        docUploadFailed: true,
        message: uploadCharge.error || "เครดิตไม่เพียงพอสำหรับการอัปโหลดไฟล์/รูปภาพในห้องเรียน AI",
        subscription: uploadCharge.subscription,
      });
      return false;
    }
    recentClassroomChargedUploadKeys.set(fullKey, Date.now());
    if (recentClassroomChargedUploadKeys.size > 600) {
      const oldestKey = recentClassroomChargedUploadKeys.keys().next().value;
      if (oldestKey) recentClassroomChargedUploadKeys.delete(oldestKey);
    }
    if (uploadCharge.subscription) {
      safeSend({ type: "subscription_update", subscription: uploadCharge.subscription });
    }
    return true;
  };

  const billKey = `${verifiedUser.uid}:${authFrame.callId}`;
  const lastBilledTs = recentClassroomBillTimestamps.get(billKey) || 0;
  const skipInitialResumeCharge = authFrame.isResume && Date.now() - lastBilledTs < resumeGraceMs;

  if (needsCallBilling && !skipInitialResumeCharge) {
    const initialCharge = await deps.deductServerCreditsAtomic(deps.db, verifiedUser, activeBlockCost);
    if (!initialCharge.ok) {
      clearInterval(pingInterval);
      const byokMins = Math.max(1, Math.round(byokPolicy.callIntervalSec / 60));
      safeSend({
        type: "insufficient_credits",
        message:
          initialCharge.error ||
          (isByokSession
            ? `เครดิตไม่เพียงพอสำหรับห้องเรียนอาจารย์ AI (โหมด BYOK แพ็กเกจปัจจุบันคิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus เพื่อเรียนฟรีไม่อั้นครับ`
            : `เครดิตไม่เพียงพอสำหรับห้องเรียนอาจารย์ AI ${config.teacherCount} คน (ต้องใช้ ${BLOCK_COST} เครดิต/30 วิ) กรุณาเติมเครดิต ลดจำนวนอาจารย์ หรือเชื่อมคีย์ BYOK`),
        subscription: initialCharge.subscription,
      });
      try { clientWs.close(); } catch {}
      return;
    }
    recentClassroomBillTimestamps.set(billKey, Date.now());
    if (recentClassroomBillTimestamps.size > 400) {
      const oldestKey = recentClassroomBillTimestamps.keys().next().value;
      if (oldestKey) recentClassroomBillTimestamps.delete(oldestKey);
    }
    initialDeductionInfo = {
      deductedFromDaily: initialCharge.deductedFromDaily,
      deductedFromPurchased: initialCharge.deductedFromPurchased,
    };
    if (initialCharge.subscription) {
      safeSend({ type: "subscription_update", subscription: initialCharge.subscription });
    }
  }

  // Charge once for an initial uploaded PDF/image file (non-resume); page flips of the same file are never re-charged
  if (isByokSession && !authFrame.isResume && (authFrame.docFileName || authFrame.docImage)) {
    const initFileKey =
      authFrame.docId ||
      (authFrame.docFileName ? `fn:${authFrame.docFileName}` : "") ||
      crypto
        .createHash("sha256")
        .update(authFrame.docImage?.data || authFrame.docContext)
        .digest("hex");
    const uploadOk = await chargeByokDocUploadOnce(initFileKey);
    if (!uploadOk) {
      await refundInitialIfUncommitted();
      clearInterval(pingInterval);
      try { clientWs.close(); } catch {}
      return;
    }
  }

  // 3. Multi-Teacher Session Registry + Checkpoint Memory + Strict Page State Machine
  const teacherIds: TeacherSlotId[] = config.teachers.map((t) => t.id);
  const teacherById = new Map<TeacherSlotId, SanitizedTeacher>(
    config.teachers.map((t) => [t.id, t])
  );

  const sessions = new Map<TeacherSlotId, any>();
  const sessionClosed = new Map<TeacherSlotId, boolean>();
  const reconnecting = new Map<TeacherSlotId, boolean>();
  const reconnectAttempts = new Map<TeacherSlotId, number>();
  const intentionallyClosing = new Set<TeacherSlotId>();
  const wsSessionNonce = crypto.randomBytes(4).toString("hex");
  const teacherSyncedDocVersion = new Map<TeacherSlotId, number>();
  const teacherPendingResumeContext = new Map<TeacherSlotId, string>();
  const teacherTurnCount = new Map<TeacherSlotId, number>();
  const teacherNeedsTranscriptionRecycle = new Set<TeacherSlotId>();
  const MAX_RECONNECTS_PER_TEACHER = 8;
  const MAX_TURNS_BEFORE_RECYCLE = 6;

  let latestDocText = authFrame.docContext || "";
  let latestDocFileName = authFrame.docFileName || "";
  let latestDocImage: { data: string; mimeType: string; page: number; totalPages: number } | null =
    authFrame.docImage || null;
  let currentDocVersion = latestDocText || latestDocImage ? 1 : 0;

  const hydrateStrArr = (raw: any, maxLen: number, itemMax: number): string[] =>
    Array.isArray(raw)
      ? raw
          .filter((x: any) => typeof x === "string" && x.trim())
          .slice(-maxLen)
          .map((x: string) => x.trim().slice(0, itemMax))
      : [];

  const memory: LectureMemoryState = {
    currentPage: authFrame.currentPage,
    totalPages: authFrame.totalPages,
    coveredTopics: authFrame.isResume ? hydrateStrArr(authFrame.resumeMemory?.coveredTopics, 18, 120) : [],
    extractedKeywords: authFrame.isResume ? hydrateStrArr(authFrame.resumeMemory?.extractedKeywords, 24, 60) : [],
    rollingSummary:
      authFrame.isResume && typeof authFrame.resumeMemory?.rollingSummary === "string"
        ? authFrame.resumeMemory.rollingSummary.slice(0, 900)
        : "",
    lastUtterance:
      authFrame.isResume && typeof authFrame.resumeMemory?.lastUtterance === "string"
        ? authFrame.resumeMemory.lastUtterance.slice(0, 320)
        : "",
    studentQuestions: authFrame.isResume ? hydrateStrArr(authFrame.resumeMemory?.studentQuestions, 20, 300) : [],
    reconnectCount:
      authFrame.isResume
        ? Math.max(0, Number(authFrame.resumeMemory?.reconnectCount) || 0) + 1
        : 0,
  };

  const recentLectureTurns: Array<{ speaker: string; text: string }> = authFrame.isResume
    ? [...authFrame.resumeRecentTurns]
    : [];
  const pushMemoryUpdate = () => safeSend({ type: "memory_update", memory });

  const recordLectureTurn = (teacher: SanitizedTeacher, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    recentLectureTurns.push({ speaker: teacher.name, text: clean });
    if (recentLectureTurns.length > 36) recentLectureTurns.shift();

    memory.lastUtterance = `${teacher.name}: ${clean.slice(0, 260)}`;

    const firstSentence = clean.split(/[.!?\n。！？]/)[0]?.trim() || clean.slice(0, 90);
    if (firstSentence.length >= 10) {
      const compactTopic = firstSentence.slice(0, 110);
      if (!memory.coveredTopics.includes(compactTopic)) {
        memory.coveredTopics.push(compactTopic);
        if (memory.coveredTopics.length > 18) memory.coveredTopics.shift();
      }
    }

    const foundKw = extractSimpleKeywords(clean);
    for (const kw of foundKw) {
      if (!memory.extractedKeywords.includes(kw)) {
        memory.extractedKeywords.push(kw);
        if (memory.extractedKeywords.length > 24) memory.extractedKeywords.shift();
      }
    }

    memory.rollingSummary = memory.coveredTopics.slice(-8).join(" • ").slice(0, 900);
    pushMemoryUpdate();
  };

  // STRICT Single-Speaker Epoch Lock + Page Teaching State Machine
  let turnSeq = 0;
  let turnEpoch = 0;
  let authorizedTeacher: TeacherSlotId | null = null;
  let activeTurnId: string | null = null;
  let activeTurnEpoch = 0;
  let activeTurnText = "";
  let activeTurnTextFromOutTrans = false;
  let activeTurnHasOutput = false;
  let activeTurnAudioBytes = 0;
  let activeTurnFirstAudioAt = 0;
  let activeTurnModelDone = false;
  let activeTurnPromptText = "";
  let activeTurnRetryCount = 0;
  let activeTurnKind: "page_step" | "qa_primary" | "qa_reinforce" = "page_step";
  let waitingForPlaybackIdle = false;
  let playbackIdleReceivedEpoch = 0;

  // Brief catch-all window so trailing outputTranscription words arriving right after turn handoff/modal never drop
  let lastFinalizedTurn: {
    teacherId: TeacherSlotId;
    speakerName: string;
    roleTag: string;
    turnId: string;
    epoch: number;
    text: string;
    kind: "page_step" | "qa_primary" | "qa_reinforce";
    at: number;
  } | null = null;

  // Page Teaching Progress: step index 0..teacherIds.length-1 within the current page
  let currentPageStepIndex = authFrame.isResume
    ? Math.min(authFrame.resumeStepIndex, Math.max(0, teacherIds.length - 1))
    : 0;
  let pageState: "TEACHING" | "AWAITING_PAGE_CONFIRM" | "QA" = authFrame.isResume
    ? authFrame.resumePageState
    : "TEACHING";
  let qaAskedFromModal = false;
  let qaFollowUpTeacher: TeacherSlotId | null = null;
  let qaFollowUpQuestion = "";
  let currentPageSummaryByTeacher: Partial<Record<TeacherSlotId, string>> = authFrame.isResume
    ? { ...authFrame.resumePageSummaries }
    : {};
  let pendingCues: string[] = [];

  const emitCheckpointSync = () => {
    safeSend({
      type: "checkpoint_sync",
      stepIndex: currentPageStepIndex,
      pageState,
      currentPageSummaries: currentPageSummaryByTeacher,
    });
  };

  let playbackSafetyTimer: NodeJS.Timeout | null = null;
  let responseWatchdogTimer: NodeJS.Timeout | null = null;
  let lateTranscriptFlushTimer: NodeJS.Timeout | null = null;
  let pendingRetryTimer: NodeJS.Timeout | null = null;
  let studentMicFlushTimer: NodeJS.Timeout | null = null;

  // Strict Student Mic Gate State (ALL teachers completely silent while open or finalizing!)
  let isStudentMicOpen = false;
  let isStudentMicFinalizing = false;
  let studentMicHadAudio = false;
  let studentMicTargetId: TeacherSlotId = "T1";
  let currentStudentTurnId: string | null = null;
  let currentStudentTranscript = "";
  let interruptedTeacherOnMicOpen: TeacherSlotId | null = null;
  let pausedMidTurnTeacher: TeacherSlotId | null = null;
  let pageRequestSeq = 0;
  let micCloseSeq = 0;

  const clearTurnTimers = () => {
    if (playbackSafetyTimer) {
      clearTimeout(playbackSafetyTimer);
      playbackSafetyTimer = null;
    }
    if (responseWatchdogTimer) {
      clearTimeout(responseWatchdogTimer);
      responseWatchdogTimer = null;
    }
    if (lateTranscriptFlushTimer) {
      clearTimeout(lateTranscriptFlushTimer);
      lateTranscriptFlushTimer = null;
    }
    if (pendingRetryTimer) {
      clearTimeout(pendingRetryTimer);
      pendingRetryTimer = null;
    }
    if (studentMicFlushTimer) {
      clearTimeout(studentMicFlushTimer);
      studentMicFlushTimer = null;
    }
  };

  const mergeTranscriptPiece = (existing: string, incomingRaw: string): string => {
    const incoming = incomingRaw.replace(/\r/g, "");
    const trimmedIncoming = incoming.trim();
    if (!trimmedIncoming) return existing;
    if (!existing) return trimmedIncoming;

    // Handle cumulative/full-prefix transcription updates cleanly without duplicating text
    if (trimmedIncoming.startsWith(existing)) return trimmedIncoming;
    if (existing.endsWith(trimmedIncoming)) return existing;

    if (config.teachLang === "EN") {
      const needsSpace =
        !/[\s(\["'/-]$/.test(existing) && !/^[\s.,!?;:)\]"'-]/.test(incoming);
      return needsSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
    }

    // For Thai/Chinese: preserve leading space if model sent one, otherwise join seamlessly
    const startsWithSpace = /^\s/.test(incoming);
    return startsWithSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
  };

  const pickQaResponderTeacher = (): TeacherSlotId => {
    const qaSpecialist = config.teachers.find((t) => t.roleKey === "qa_quizzer");
    if (qaSpecialist && !sessionClosed.get(qaSpecialist.id)) return qaSpecialist.id;
    if (!sessionClosed.get("T1")) return "T1";
    return teacherIds.find((id) => !sessionClosed.get(id)) || "T1";
  };

  const cleanupAll = () => {
    clientClosed = true;
    clearInterval(pingInterval);
    stopBillingInterval();
    clearTurnTimers();
    if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
    if (continuousAutoPauseTimer) clearTimeout(continuousAutoPauseTimer);
    for (const id of teacherIds) {
      const s = sessions.get(id);
      if (s && !sessionClosed.get(id)) {
        sessionClosed.set(id, true);
        try { s.close(); } catch {}
      }
    }
  };

  const terminateForInsufficientCredits = (msg: string, subscription?: any) => {
    stopBillingInterval();
    safeSend({
      type: "insufficient_credits",
      message: msg,
      subscription,
    });
    setTimeout(() => {
      cleanupAll();
      try { clientWs.close(); } catch {}
    }, 300);
  };

  const startBillingInterval = () => {
    if (!needsCallBilling || isPaused || clientClosed) return;
    stopBillingInterval();
    billingInterval = setInterval(() => {
      if (clientClosed || isPaused || clientWs.readyState !== 1) {
        stopBillingInterval();
        return;
      }
      billingChain = billingChain
        .then(async () => {
          if (clientClosed || isPaused || clientWs.readyState !== 1) return;
          const charge = await deps.deductServerCreditsAtomic(deps.db, verifiedUser, activeBlockCost);
          if (!charge.ok) {
            const byokMins = Math.max(1, Math.round(byokPolicy.callIntervalSec / 60));
            terminateForInsufficientCredits(
              isByokSession
                ? `เครดิตของคุณหมดแล้ว (โหมด BYOK แพ็กเกจปัจจุบันคิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus เพื่อเรียนฟรีไม่อั้นครับ`
                : "เครดิตของคุณหมดแล้ว ห้องเรียนอาจารย์ AI จึงสิ้นสุดลง กรุณาเติมเครดิตหรืออัปเกรดแพ็กเกจเพื่อเรียนต่อครับ",
              charge.subscription
            );
            return;
          }
          recentClassroomBillTimestamps.set(billKey, Date.now());
          if (charge.subscription) {
            safeSend({ type: "subscription_update", subscription: charge.subscription });
          }
        })
        .catch((err) => {
          console.error("[Classroom Live Metering] Atomic charge error:", err);
        });
    }, activeIntervalMs);
  };

  const startPauseIdleTimer = () => {
    // Unlimited classroom mode: NEVER forcibly disconnect while paused — simply keep billing paused until user resumes or hangs up!
    if (pauseAutoCloseTimer) {
      clearTimeout(pauseAutoCloseTimer);
      pauseAutoCloseTimer = null;
    }
  };

  const resetContinuousAutoPauseTimer = () => {
    if (continuousAutoPauseTimer) clearTimeout(continuousAutoPauseTimer);
    if (isPaused || clientClosed) return;
    continuousAutoPauseTimer = setTimeout(() => {
      if (clientClosed || isPaused) return;
      isPaused = true;
      stopBillingInterval();
      safeSend({
        type: "auto_paused",
        message:
          "หยุดพักห้องเรียนชั่วคราวหลังสอนต่อเนื่องครบ 60 นาที เพื่อช่วยประหยัดเครดิต (สายยังเชื่อมต่ออยู่ กด \"สอนต่อ\" จากจุดเดิมได้ทันทีครับ)",
      });
      startPauseIdleTimer();
    }, MAX_CONTINUOUS_MS);
  };

  const buildCheckpointContextSnippet = (): string => {
    const recentSnippet = recentLectureTurns
      .slice(-6)
      .map((t) => `${t.speaker}: ${t.text.slice(0, 220)}`)
      .join("\n");
    return `[CLASSROOM CHECKPOINT CONTEXT — DO NOT GREET AGAIN OR MENTION RECONNECT]
Current Page: ${memory.currentPage} / ${memory.totalPages}
Covered Topics (DO NOT RE-TEACH): ${memory.coveredTopics.slice(-6).join(" | ") || "Opening"}
Recent Lecture Transcript:
${recentSnippet || memory.lastUtterance || config.subjectTitle}`;
  };

  // Build ONE consolidated user turn (never stacking dangling turnComplete: false frames!)
  const buildConsolidatedTurnParts = (teacherId: TeacherSlotId, promptText: string): any[] => {
    const parts: any[] = [];

    const resumeCtx = teacherPendingResumeContext.get(teacherId);
    if (resumeCtx) {
      parts.push({ text: resumeCtx });
      teacherPendingResumeContext.delete(teacherId);
    }

    const needsDocSync =
      (Boolean(latestDocText) || Boolean(latestDocImage?.data)) &&
      teacherSyncedDocVersion.get(teacherId) !== currentDocVersion;

    if (needsDocSync) {
      const pageLabel = `Page ${memory.currentPage} of ${memory.totalPages}`;
      if (latestDocText) {
        parts.push({
          text: `[CURRENT SLIDE TEXT (${pageLabel})${latestDocFileName ? ` — ${latestDocFileName}` : ""}]\n${latestDocText.slice(0, 10_000)}`,
        });
      }
      if (latestDocImage?.data) {
        parts.push({
          text: `[CURRENT SLIDE VISUAL (${pageLabel})] Study every heading, bullet, diagram, and equation on this page carefully.`,
        });
        parts.push({
          inlineData: {
            mimeType: latestDocImage.mimeType,
            data: latestDocImage.data,
          },
        });
      }
      teacherSyncedDocVersion.set(teacherId, currentDocVersion);
    }

    parts.push({ text: promptText });
    return parts;
  };

  const consumePendingCues = (): string => {
    if (pendingCues.length === 0) return "";
    const cues = pendingCues.splice(0, pendingCues.length);
    return `\n\n[STUDENT PREFERENCE CUE — apply naturally right now: ${cues.join(" | ")}]`;
  };

  const getLocalizedEndOfPageQuestionInstruction = (): string => {
    const isLastPage = memory.currentPage >= memory.totalPages;
    if (config.teachLang === "EN") {
      return isLastPage
        ? `[END OF PAGE CHECK — LAST PAGE] End your turn cleanly by asking the student: "Do you have any questions about this final page? If not, we'll wrap up today's class!"`
        : `[END OF PAGE CHECK] End your turn cleanly by asking the student: "Do you have any questions or doubts about this page? If not, we'll move on to the next slide!"`;
    }
    if (config.teachLang === "CN") {
      return isLastPage
        ? `[END OF PAGE CHECK — LAST PAGE] 请在最后自然地问学生：“关于这最后一页还有什么问题吗？如果没有的话，我们今天就先下课总结啦！”`
        : `[END OF PAGE CHECK] 请在最后自然地问学生：“关于这一页还有什么疑问吗？如果没有的话，我们就继续讲下一页啦！”`;
    }
    return isLastPage
      ? `[END OF PAGE CHECK — หน้าสุดท้าย] ปิดท้ายคำพูดของคุณด้วยการถามผู้เรียนอย่างเป็นกันเองว่า "มีคำถามหรือข้อสงสัยอะไรเกี่ยวกับหน้าสุดท้ายนี้ไหมครับ/คะ ถ้าไม่มีจะขอจบการเรียนการสอนแล้วนะครับ/คะ"`
      : `[END OF PAGE CHECK] ปิดท้ายคำพูดของคุณด้วยการถามผู้เรียนอย่างเป็นกันเองว่า "มีคำถามหรือข้อสงสัยอะไรเกี่ยวกับหน้านี้ไหมครับ/คะ ถ้าไม่มีจะไปหน้าถัดไปแล้วนะครับ/คะ"`;
  };

  const buildPageStepPrompt = (stepIdx: number, isFirstPageIntro: boolean, isSeamlessResume = false): string => {
    const teacherId = teacherIds[stepIdx];
    const teacher = teacherById.get(teacherId)!;
    const isLastTeacherOfPage = stepIdx === teacherIds.length - 1;
    const pageLabel = `Page ${memory.currentPage} of ${memory.totalPages}`;
    const endCheckClause = isLastTeacherOfPage
      ? `\n\n${getLocalizedEndOfPageQuestionInstruction()}`
      : `\n\nFinish cleanly without asking the student to turn the page yet—your co-teacher will add the next layer right after you.`;

    if (isSeamlessResume) {
      const alreadyDoneHint = memory.coveredTopics.length
        ? `Topics already explained earlier (DO NOT REPEAT): ${memory.coveredTopics.slice(-6).join(" | ")}`
        : "";
      const lastLineHint = memory.lastUtterance ? `Exact last spoken line before continuing: "${memory.lastUtterance}"` : "";
      return `[SEAMLESS CONTINUATION ON ${pageLabel} — ZERO RE-GREETING]
CRITICAL: You are in the middle of an ongoing lecture! NEVER greet the student again, NEVER say "สวัสดีครับ/ค่ะ ยินดีต้อนรับ", NEVER re-introduce yourself or mention any reconnection!
${alreadyDoneHint}
${lastLineHint}
Fulfill your role (${teacher.roleInstruction}) right from where the class left off on ${pageLabel} in 2–4 clear, natural spoken sentences.${endCheckClause}`;
    }

    if (stepIdx === 0) {
      // LEAD LECTURER (T1): Teach ALL core content of current page cleanly, zero self-summary!
      return `[TEACH ${pageLabel} — LEAD LECTURER TURN]
${isFirstPageIntro ? `Greet the student in half a sentence, then immediately teach "${config.subjectTitle}".` : `Move straight into teaching ${pageLabel}.`}
Explain ALL key concepts, headings, definitions, formulas, or steps shown on ${pageLabel} thoroughly, clearly, and logically in 4–7 natural spoken sentences.
STRICT RULE: Do NOT repeat yourself or add a redundant summary at the end of your own explanation.${endCheckClause}`;
    }

    if (stepIdx === 1) {
      // CO-TEACHER 1 (T2): Strictly NON-REPEATING synthesis/keywords/pitfalls!
      const t1Text = currentPageSummaryByTeacher.T1 || "";
      return `[CO-TEACHER TURN FOR ${pageLabel} — ${teacher.name} (${teacher.roleLabelTh})]
Lead Lecturer just explained:
"${t1Text.slice(0, 600)}"

STRICT NON-REPETITION RULE: Do NOT re-explain what the Lead Lecturer just taught!
Instead, fulfill your exact role (${teacher.roleInstruction}) in 2–3 sharp, crisp spoken sentences — highlight ONLY the essential keywords, formulas, memory hooks, or exam traps from ${pageLabel}.${endCheckClause}`;
    }

    // CO-TEACHER 2 (T3): Strictly NON-REPEATING real-world example / application!
    const t1Text = currentPageSummaryByTeacher.T1 || "";
    const t2Text = currentPageSummaryByTeacher.T2 || "";
    return `[FINAL CO-TEACHER TURN FOR ${pageLabel} — ${teacher.name} (${teacher.roleLabelTh})]
What has ALREADY been covered (DO NOT REPEAT):
- Lead Lecturer: "${t1Text.slice(0, 350)}"
- Co-Teacher 1: "${t2Text.slice(0, 350)}"

STRICT NON-REPETITION RULE: Do NOT re-teach definitions or repeat the keywords already listed!
Instead, fulfill your exact role (${teacher.roleInstruction}) in 2–3 engaging spoken sentences with ONE vivid real-world example or practical takeaway for ${pageLabel}.${endCheckClause}`;
  };

  // Recycle / recover a single teacher's Live session cleanly (used for empty-turn recovery, watchdog recovery, or long-session hygiene)
  const refreshTeacherSessionSilently = async (teacherId: TeacherSlotId): Promise<boolean> => {
    if (clientClosed) return false;
    if (reconnecting.get(teacherId)) return false;
    reconnecting.set(teacherId, true);
    try {
      const oldSess = sessions.get(teacherId);
      if (oldSess && !sessionClosed.get(teacherId)) {
        intentionallyClosing.add(teacherId);
        sessionClosed.set(teacherId, true);
        try {
          oldSess.close();
        } catch {}
      }

      const fresh = await connectOneTeacherSession(teacherId);
      intentionallyClosing.delete(teacherId);
      if (clientClosed || !fresh) {
        try {
          fresh?.close();
        } catch {}
        reconnecting.set(teacherId, false);
        return false;
      }

      sessions.set(teacherId, fresh);
      sessionClosed.set(teacherId, false);
      teacherTurnCount.set(teacherId, 0);
      teacherNeedsTranscriptionRecycle.delete(teacherId);
      teacherSyncedDocVersion.delete(teacherId);
      teacherPendingResumeContext.set(teacherId, buildCheckpointContextSnippet());
      reconnecting.set(teacherId, false);
      return true;
    } catch (err: any) {
      intentionallyClosing.delete(teacherId);
      reconnecting.set(teacherId, false);
      console.warn(`[Classroom Live] Silent session refresh failed for ${teacherId}:`, err?.message || err);
      return false;
    }
  };

  const retryFailedTeacherTurn = (
    targetId: TeacherSlotId,
    promptText: string,
    kind: "page_step" | "qa_primary" | "qa_reinforce",
    nextRetryCount: number,
    expectedEpoch: number,
    reason: string
  ) => {
    if (clientClosed || isPaused || isStudentMicOpen) return;
    if (activeTurnEpoch !== expectedEpoch) return;

    const canceledTurnId = activeTurnId;
    clearTurnTimers();
    if (canceledTurnId) {
      safeSend({
        type: "turn_cancel",
        speakerId: targetId,
        turnId: canceledTurnId,
        epoch: expectedEpoch,
      });
    }

    if (nextRetryCount <= 2) {
      console.warn(`[Classroom Live] Retrying ${targetId} (attempt ${nextRetryCount + 1}/3) due to: ${reason}`);
      void (async () => {
        const refreshed = await refreshTeacherSessionSilently(targetId);
        if (clientClosed || isPaused || isStudentMicOpen) return;
        if (activeTurnEpoch !== expectedEpoch) return;
        if (!refreshed && sessionClosed.get(targetId)) {
          // If refresh failed and session is still closed, try graceful advance on final attempt
          if (nextRetryCount >= 2) {
            activeTurnModelDone = true;
            waitingForPlaybackIdle = true;
            advanceStateMachineAfterPlayback();
            return;
          }
        }
        startAuthorizedTeacherTurn(targetId, promptText, kind, nextRetryCount);
      })();
      return;
    }

    console.warn(`[Classroom Live] Giving up on ${targetId} after 3 attempts (${reason}); advancing gracefully.`);
    activeTurnModelDone = true;
    waitingForPlaybackIdle = true;
    advanceStateMachineAfterPlayback();
  };

  // STRICT Single-Speaker Trigger with Epoch Lock, Health Check, Proactive Hygiene & Auto-Retry Watchdog
  const startAuthorizedTeacherTurn = (
    targetId: TeacherSlotId,
    promptText: string,
    kind: "page_step" | "qa_primary" | "qa_reinforce",
    retryCount = 0
  ) => {
    if (clientClosed || isPaused || isStudentMicOpen) return;

    const teacher = teacherById.get(targetId);
    if (!teacher) return;

    // 1. Proactive long-session & transcription-health hygiene: recycle a teacher's Live session cleanly between turns!
    if (
      retryCount === 0 &&
      ((teacherTurnCount.get(targetId) || 0) >= MAX_TURNS_BEFORE_RECYCLE ||
        teacherNeedsTranscriptionRecycle.has(targetId))
    ) {
      clearTurnTimers();
      turnEpoch += 1;
      const recycleEpoch = turnEpoch;
      authorizedTeacher = targetId;
      activeTurnEpoch = recycleEpoch;
      activeTurnId = null;
      activeTurnModelDone = false;
      waitingForPlaybackIdle = false;
      void (async () => {
        await refreshTeacherSessionSilently(targetId);
        if (clientClosed || isPaused || isStudentMicOpen || activeTurnEpoch !== recycleEpoch) return;
        startAuthorizedTeacherTurn(targetId, promptText, kind, 0);
      })();
      return;
    }

    // 2. If teacher is currently reconnecting, wait briefly and re-check instead of dropping the turn!
    const targetSession = sessions.get(targetId);
    if (reconnecting.get(targetId)) {
      if (retryCount < 6) {
        clearTurnTimers();
        const waitEpoch = activeTurnEpoch;
        pendingRetryTimer = setTimeout(() => {
          if (clientClosed || isPaused || isStudentMicOpen || activeTurnEpoch !== waitEpoch) return;
          startAuthorizedTeacherTurn(targetId, promptText, kind, retryCount + 1);
        }, 750);
      } else {
        activeTurnModelDone = true;
        waitingForPlaybackIdle = true;
        advanceStateMachineAfterPlayback();
      }
      return;
    }

    // 3. If teacher session is missing or closed, recover it automatically instead of silently freezing!
    if (!targetSession || sessionClosed.get(targetId) || !targetSession.sendClientContent) {
      if (retryCount < 2) {
        clearTurnTimers();
        turnEpoch += 1;
        const recoverEpoch = turnEpoch;
        authorizedTeacher = targetId;
        activeTurnEpoch = recoverEpoch;
        activeTurnId = null;
        activeTurnModelDone = false;
        waitingForPlaybackIdle = false;
        void (async () => {
          const ok = await refreshTeacherSessionSilently(targetId);
          if (clientClosed || isPaused || isStudentMicOpen || activeTurnEpoch !== recoverEpoch) return;
          if (ok) {
            startAuthorizedTeacherTurn(targetId, promptText, kind, retryCount + 1);
          } else {
            activeTurnModelDone = true;
            waitingForPlaybackIdle = true;
            advanceStateMachineAfterPlayback();
          }
        })();
      } else {
        activeTurnModelDone = true;
        waitingForPlaybackIdle = true;
        advanceStateMachineAfterPlayback();
      }
      return;
    }

    clearTurnTimers();
    turnSeq += 1;
    turnEpoch += 1;
    const turnId = `cls_${wsSessionNonce}_${targetId}_${turnSeq}`;
    const myEpoch = turnEpoch;

    authorizedTeacher = targetId;
    activeTurnId = turnId;
    activeTurnEpoch = myEpoch;
    activeTurnText = "";
    activeTurnTextFromOutTrans = false;
    activeTurnHasOutput = false;
    activeTurnAudioBytes = 0;
    activeTurnFirstAudioAt = 0;
    activeTurnModelDone = false;
    activeTurnPromptText = promptText;
    activeTurnRetryCount = retryCount;
    activeTurnKind = kind;
    waitingForPlaybackIdle = false;
    playbackIdleReceivedEpoch = 0;

    safeSend({
      type: "turn_start",
      speakerId: targetId,
      speakerName: teacher.name,
      roleTag: teacher.roleLabelTh,
      turnId,
      epoch: myEpoch,
    });

    const cueSuffix = consumePendingCues();
    const consolidatedParts = buildConsolidatedTurnParts(targetId, `${promptText}${cueSuffix}`);

    // Anti-Silence Watchdog (11s): retries with a fresh Live session instead of silently skipping the teacher!
    responseWatchdogTimer = setTimeout(() => {
      if (clientClosed || isPaused || isStudentMicOpen) return;
      if (activeTurnEpoch !== myEpoch || activeTurnHasOutput) return;
      retryFailedTeacherTurn(
        targetId,
        promptText,
        kind,
        retryCount + 1,
        myEpoch,
        "no output within 11s watchdog"
      );
    }, 11_000);

    try {
      targetSession.sendClientContent({
        turns: [{ role: "user", parts: consolidatedParts }],
        turnComplete: true,
      });
    } catch (err) {
      console.error(`[Classroom Live] Failed triggering ${targetId}:`, err);
      retryFailedTeacherTurn(
        targetId,
        promptText,
        kind,
        retryCount + 1,
        myEpoch,
        "sendClientContent threw error"
      );
    }
  };

  const emitPageCompleteModal = (isAfterQa = false) => {
    pageState = "AWAITING_PAGE_CONFIRM";
    authorizedTeacher = null;
    activeTurnId = null;
    waitingForPlaybackIdle = false;
    clearTurnTimers();
    emitCheckpointSync();

    const isLastPage = memory.currentPage >= memory.totalPages;
    safeSend({
      type: "page_teaching_complete",
      currentPage: memory.currentPage,
      totalPages: memory.totalPages,
      isLastPage,
      isAfterQa,
      countdownSeconds: 10,
    });
  };

  const startTeachingCurrentPage = (isFirstIntro = false) => {
    if (clientClosed || isPaused || isStudentMicOpen) return;
    pageState = "TEACHING";
    currentPageStepIndex = 0;
    currentPageSummaryByTeacher = {};
    qaAskedFromModal = false;
    qaFollowUpTeacher = null;
    qaFollowUpQuestion = "";
    emitCheckpointSync();

    startAuthorizedTeacherTurn(
      teacherIds[0],
      buildPageStepPrompt(0, isFirstIntro, false),
      "page_step"
    );
  };

  const resumeTeachingFromCheckpoint = () => {
    if (clientClosed || isPaused || isStudentMicOpen) return;
    if (pageState === "AWAITING_PAGE_CONFIRM") {
      emitPageCompleteModal(false);
      return;
    }
    pageState = "TEACHING";
    const safeStep = Math.max(0, Math.min(currentPageStepIndex, teacherIds.length - 1));
    currentPageStepIndex = safeStep;
    emitCheckpointSync();

    startAuthorizedTeacherTurn(
      teacherIds[safeStep],
      buildPageStepPrompt(safeStep, false, true),
      "page_step"
    );
  };

  const advanceStateMachineAfterPlayback = () => {
    clearTurnTimers();
    if (clientClosed || isPaused || isStudentMicOpen) return;
    waitingForPlaybackIdle = false;

    if (activeTurnKind === "qa_primary") {
      if (qaFollowUpTeacher && !sessionClosed.get(qaFollowUpTeacher)) {
        const helperId = qaFollowUpTeacher;
        const qText = qaFollowUpQuestion;
        const primaryAnswer = activeTurnText.trim();
        qaFollowUpTeacher = null;
        qaFollowUpQuestion = "";
        startAuthorizedTeacherTurn(
          helperId,
          `[Q&A CO-TEACHER ADD-ON — NO REPETITION] The student asked: "${qText}". Your colleague already answered: "${primaryAnswer.slice(0, 380)}". Do NOT repeat their explanation—add ONLY 1 brief, helpful memory tip or example in 1–2 sentences.`,
          "qa_reinforce"
        );
        return;
      }
      // Q&A finished!
      if (qaAskedFromModal || currentPageStepIndex >= teacherIds.length - 1) {
        emitPageCompleteModal(true);
      } else {
        // Resume remaining teacher step(s) on current page
        pageState = "TEACHING";
        currentPageStepIndex += 1;
        emitCheckpointSync();
        startAuthorizedTeacherTurn(
          teacherIds[currentPageStepIndex],
          buildPageStepPrompt(currentPageStepIndex, false),
          "page_step"
        );
      }
      return;
    }

    if (activeTurnKind === "qa_reinforce") {
      if (qaAskedFromModal || currentPageStepIndex >= teacherIds.length - 1) {
        emitPageCompleteModal(true);
      } else {
        pageState = "TEACHING";
        currentPageStepIndex += 1;
        emitCheckpointSync();
        startAuthorizedTeacherTurn(
          teacherIds[currentPageStepIndex],
          buildPageStepPrompt(currentPageStepIndex, false),
          "page_step"
        );
      }
      return;
    }

    // Normal Page Teaching Step completed!
    if (currentPageStepIndex < teacherIds.length - 1) {
      currentPageStepIndex += 1;
      emitCheckpointSync();
      startAuthorizedTeacherTurn(
        teacherIds[currentPageStepIndex],
        buildPageStepPrompt(currentPageStepIndex, false),
        "page_step"
      );
    } else {
      // ALL teachers for this page have finished + final teacher asked the check question -> trigger 10s Modal!
      emitPageCompleteModal(false);
    }
  };

  const handleSlideNavigateTool = (args: any) => {
    if (memory.totalPages <= 1) {
      return { ok: false, action: "none", pageNumber: memory.currentPage };
    }
    const rawAction = String(args?.action || "next").toLowerCase();
    const action: "next" | "prev" | "goto" =
      rawAction === "prev" || rawAction === "previous"
        ? "prev"
        : rawAction === "goto" || rawAction === "jump"
        ? "goto"
        : "next";
    const pageNumber = args?.pageNumber ? Math.max(1, Math.min(Number(args.pageNumber), memory.totalPages)) : undefined;

    clearTurnTimers();
    turnEpoch += 1;
    authorizedTeacher = null;
    activeTurnId = null;
    activeTurnModelDone = true;
    waitingForPlaybackIdle = false;

    safeSend({
      type: "slide_navigate",
      action,
      pageNumber,
      epoch: turnEpoch,
    });
    return { ok: true, action, pageNumber };
  };

  const buildCallbacksFor = (teacherId: TeacherSlotId) => {
    const teacher = teacherById.get(teacherId)!;
    return {
      onmessage: (message: LiveServerMessage) => {
        if (clientClosed) return;

        // Handle Gemini Live Function Call for Voice Slide Navigation (ignore while student mic is open/finalizing!)
        if (message.toolCall && Array.isArray(message.toolCall.functionCalls)) {
          const toolResponses: any[] = [];
          for (const call of message.toolCall.functionCalls) {
            if (call.name === "navigate_slide") {
              if (isStudentMicOpen || isStudentMicFinalizing || teacherId !== authorizedTeacher) {
                toolResponses.push({
                  id: call.id,
                  name: call.name,
                  response: { result: "Ignored while student is still speaking or non-active turn." },
                });
                continue;
              }
              const nav = handleSlideNavigateTool(call.args);
              toolResponses.push({
                id: call.id,
                name: call.name,
                response: {
                  result: nav.ok
                    ? `Slide navigation (${nav.action}${nav.pageNumber ? ` page ${nav.pageNumber}` : ""}) triggered on screen. Wait silently for the new slide context.`
                    : "Current document only has 1 page. Continue teaching this page normally.",
                },
              });
            }
          }
          const sess = sessions.get(teacherId);
          if (toolResponses.length > 0 && sess?.sendToolResponse) {
            try {
              sess.sendToolResponse({ functionResponses: toolResponses });
            } catch {}
          }
        }

        const serverContent = (message as any).serverContent;
        if (!serverContent) return;

        // STRICT STUDENT MIC GATE: While mic is OPEN or FINALIZING, ALL teachers are 100% silent & listening!
        if (isStudentMicOpen || isStudentMicFinalizing) {
          const inTrans = serverContent?.inputTranscription?.text;
          if (typeof inTrans === "string" && inTrans.trim() && teacherId === studentMicTargetId) {
            currentStudentTranscript = mergeTranscriptPiece(currentStudentTranscript, inTrans);
            if (!currentStudentTurnId) {
              turnSeq += 1;
              currentStudentTurnId = `cls_${wsSessionNonce}_STUDENT_${turnSeq}`;
            }
            safeSend({
              type: "transcript_chunk",
              speakerId: "STUDENT",
              speakerName: "คุณ (ผู้เรียน)",
              turnId: currentStudentTurnId,
              text: currentStudentTranscript,
              replace: true,
            });
          }
          return;
        }

        const outTrans = serverContent?.outputTranscription?.text;

        // Catch-all for late outputTranscription chunks arriving within 3.5s after turn handoff or End-of-Page modal!
        if (
          typeof outTrans === "string" &&
          outTrans.trim() &&
          (!activeTurnId || teacherId !== authorizedTeacher) &&
          lastFinalizedTurn &&
          lastFinalizedTurn.teacherId === teacherId &&
          Date.now() - lastFinalizedTurn.at < 3500
        ) {
          lastFinalizedTurn.text = mergeTranscriptPiece(lastFinalizedTurn.text, outTrans);
          safeSend({
            type: "transcript_final",
            speakerId: teacherId,
            speakerName: lastFinalizedTurn.speakerName,
            roleTag: lastFinalizedTurn.roleTag,
            turnId: lastFinalizedTurn.turnId,
            epoch: lastFinalizedTurn.epoch,
            text: lastFinalizedTurn.text,
          });
          if (lastFinalizedTurn.kind === "page_step") {
            currentPageSummaryByTeacher[teacherId] = lastFinalizedTurn.text;
          }
          return;
        }

        // STRICT SINGLE-SPEAKER LOCK:
        // Allow late outputTranscription chunks right after turnComplete (while waitingForPlaybackIdle)
        // so real-time subtitles NEVER freeze or drop trailing words!
        if (teacherId !== authorizedTeacher || !activeTurnId || isPaused) {
          return;
        }
        const isLateTranscriptWindow = activeTurnModelDone && waitingForPlaybackIdle;
        if (activeTurnModelDone && !isLateTranscriptWindow) {
          return;
        }

        const parts = serverContent?.modelTurn?.parts;

        if (!activeTurnModelDone && Array.isArray(parts)) {
          for (const part of parts) {
            const audioB64 = part?.inlineData?.data;
            if (audioB64) {
              activeTurnHasOutput = true;
              activeTurnAudioBytes += Math.floor((audioB64.length * 3) / 4);
              if (!activeTurnFirstAudioAt) {
                activeTurnFirstAudioAt = Date.now();
              }
              // Fresh audio chunk arrived -> reset any early playback_idle signal for this epoch
              if (playbackIdleReceivedEpoch === activeTurnEpoch) {
                playbackIdleReceivedEpoch = 0;
              }
              if (responseWatchdogTimer) {
                clearTimeout(responseWatchdogTimer);
                responseWatchdogTimer = null;
              }
              safeSend({
                type: "audio",
                speakerId: teacherId,
                turnId: activeTurnId,
                epoch: activeTurnEpoch,
                audio: audioB64,
              });
            }

            // Fallback text capture ONLY when outputTranscription hasn't arrived and part is not an internal thought
            if (
              !activeTurnTextFromOutTrans &&
              !part?.thought &&
              typeof part?.text === "string" &&
              part.text.trim()
            ) {
              activeTurnHasOutput = true;
              if (responseWatchdogTimer) {
                clearTimeout(responseWatchdogTimer);
                responseWatchdogTimer = null;
              }
              activeTurnText = mergeTranscriptPiece(activeTurnText, part.text);
              safeSend({
                type: "transcript_chunk",
                speakerId: teacherId,
                speakerName: teacher.name,
                roleTag: teacher.roleLabelTh,
                turnId: activeTurnId,
                epoch: activeTurnEpoch,
                text: activeTurnText,
                replace: true,
              });
            }
          }
        }

        if (typeof outTrans === "string" && outTrans.trim()) {
          if (!activeTurnTextFromOutTrans && activeTurnText) {
            // Switch cleanly from fallback part.text to authoritative spoken outputTranscription
            activeTurnText = "";
          }
          activeTurnTextFromOutTrans = true;
          activeTurnHasOutput = true;
          if (responseWatchdogTimer) {
            clearTimeout(responseWatchdogTimer);
            responseWatchdogTimer = null;
          }
          activeTurnText = mergeTranscriptPiece(activeTurnText, outTrans);
          safeSend({
            type: isLateTranscriptWindow ? "transcript_final" : "transcript_chunk",
            speakerId: teacherId,
            speakerName: teacher.name,
            roleTag: teacher.roleLabelTh,
            turnId: activeTurnId,
            epoch: activeTurnEpoch,
            text: activeTurnText,
            replace: true,
          });
          if (isLateTranscriptWindow) {
            lastFinalizedTurn = {
              teacherId,
              speakerName: teacher.name,
              roleTag: teacher.roleLabelTh,
              turnId: activeTurnId,
              epoch: activeTurnEpoch,
              text: activeTurnText,
              kind: activeTurnKind,
              at: Date.now(),
            };
            if (activeTurnKind === "page_step") {
              currentPageSummaryByTeacher[teacherId] = activeTurnText.trim();
            }
          }
        }

        if (serverContent?.turnComplete && activeTurnId && !activeTurnModelDone) {
          const expectedEpoch = activeTurnEpoch;
          const finishedTurnId = activeTurnId;
          const finishedKind = activeTurnKind;

          // EMPTY TURN GUARD: If Gemini Live returned turnComplete with 0 audio and 0 text,
          // wait a brief 240ms in case outputTranscription arrives right behind it — if still empty, auto-retry!
          if (activeTurnAudioBytes === 0 && !activeTurnText.trim()) {
            if (responseWatchdogTimer) {
              clearTimeout(responseWatchdogTimer);
              responseWatchdogTimer = null;
            }
            if (lateTranscriptFlushTimer) clearTimeout(lateTranscriptFlushTimer);
            lateTranscriptFlushTimer = setTimeout(() => {
              if (clientClosed || isPaused || isStudentMicOpen || activeTurnEpoch !== expectedEpoch) return;
              if (activeTurnAudioBytes === 0 && !activeTurnText.trim()) {
                retryFailedTeacherTurn(
                  teacherId,
                  activeTurnPromptText,
                  activeTurnKind,
                  activeTurnRetryCount + 1,
                  expectedEpoch,
                  "empty model turnComplete (0 audio & 0 text)"
                );
              }
            }, 240);
            return;
          }

          activeTurnModelDone = true;
          waitingForPlaybackIdle = true;
          teacherTurnCount.set(teacherId, (teacherTurnCount.get(teacherId) || 0) + 1);

          // Wait a tiny 240ms flush window before recording/finalizing so trailing outputTranscription words land cleanly!
          if (lateTranscriptFlushTimer) clearTimeout(lateTranscriptFlushTimer);
          lateTranscriptFlushTimer = setTimeout(() => {
            if (clientClosed || activeTurnEpoch !== expectedEpoch) return;
            const finishedText = activeTurnText.trim();

            // Transcription-Stall Auto-Heal: if Live sent audio yet 0 text arrived, recycle this teacher cleanly next turn!
            if (activeTurnAudioBytes > 0 && !finishedText) {
              console.warn(`[Classroom Live] Teacher ${teacherId} emitted audio without outputTranscription; scheduling silent recycle.`);
              teacherNeedsTranscriptionRecycle.add(teacherId);
            }

            safeSend({
              type: "transcript_final",
              speakerId: teacherId,
              speakerName: teacher.name,
              roleTag: teacher.roleLabelTh,
              turnId: finishedTurnId,
              epoch: expectedEpoch,
              text: finishedText,
            });
            if (finishedText) {
              lastFinalizedTurn = {
                teacherId,
                speakerName: teacher.name,
                roleTag: teacher.roleLabelTh,
                turnId: finishedTurnId,
                epoch: expectedEpoch,
                text: finishedText,
                kind: finishedKind,
                at: Date.now(),
              };
              recordLectureTurn(teacher, finishedText);
              if (finishedKind === "page_step") {
                currentPageSummaryByTeacher[teacherId] = finishedText;
              }
              emitCheckpointSync();
            }
          }, 240);

          // Dynamic PCM-based safety timeout (24kHz 16-bit mono = 48,000 bytes/sec).
          // If client ALREADY reported playback_idle before turnComplete arrived, advance promptly after flush!
          const totalAudioMs = Math.round((activeTurnAudioBytes / 48_000) * 1000);
          const elapsedAudioMs =
            activeTurnFirstAudioAt > 0 ? Math.max(0, Date.now() - activeTurnFirstAudioAt) : 0;
          const remainingAudioMs = Math.max(0, totalAudioMs - elapsedAudioMs);
          const safetyMs =
            playbackIdleReceivedEpoch === expectedEpoch
              ? 360
              : activeTurnAudioBytes > 0
              ? Math.min(Math.max(4_500, remainingAudioMs + 5_500), 75_000)
              : 2_200;

          if (playbackSafetyTimer) clearTimeout(playbackSafetyTimer);
          playbackSafetyTimer = setTimeout(() => {
            if (!clientClosed && !isPaused && !isStudentMicOpen && activeTurnEpoch === expectedEpoch && waitingForPlaybackIdle) {
              advanceStateMachineAfterPlayback();
            }
          }, safetyMs);
        }
      },
      onclose: (ev: any) => {
        sessionClosed.set(teacherId, true);
        if (intentionallyClosing.has(teacherId)) {
          intentionallyClosing.delete(teacherId);
          return;
        }
        if (!clientClosed) {
          console.warn(`[Classroom Live] Teacher ${teacherId} closed:`, ev?.code, ev?.reason);
          void attemptReconnectTeacher(teacherId);
        }
      },
      onerror: (err: any) => {
        if (clientClosed) return;
        const msg = String(err?.message || err || "Unknown error");
        console.error(`[Classroom Live] Teacher ${teacherId} error:`, msg);
        if (deps.isInvalidKeyError(msg)) {
          safeSend({
            type: "error",
            message: "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ",
          });
          cleanupAll();
          try { clientWs.close(); } catch {}
        }
      },
    };
  };

  const connectOneTeacherSession = async (teacherId: TeacherSlotId) => {
    const teacher = teacherById.get(teacherId)!;
    const systemInstruction = buildTeacherSystemInstruction(config, teacher);
    const candidates: Array<{ model: string; apiVersion: "v1beta" | "v1alpha" }> = [
      { model: deps.livePrimaryModel, apiVersion: "v1beta" },
      { model: deps.livePrimaryModel, apiVersion: "v1alpha" },
      ...deps.liveFallbackModels.map((m) => ({ model: m, apiVersion: "v1beta" as const })),
    ];

    const navTools = [
      {
        functionDeclarations: [
          {
            name: "navigate_slide",
            description:
              "Navigate the classroom PDF/slides when the student asks to go to the next page, previous page, or jump to a specific page number.",
            parameters: {
              type: Type.OBJECT,
              properties: {
                action: {
                  type: Type.STRING,
                  description: 'Navigation direction: "next", "prev", or "goto"',
                },
                pageNumber: {
                  type: Type.INTEGER,
                  description: 'Target 1-based page number when action is "goto"',
                },
              },
              required: ["action"],
            },
          },
        ],
      },
    ];

    let lastErr: any = null;
    for (const c of candidates) {
      if (clientClosed) return null;
      try {
        const liveAi = getLiveClientForVersion(c.apiVersion);
        const sess = await liveAi.live.connect({
          model: c.model,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction,
            outputAudioTranscription: {},
            inputAudioTranscription: {},
            tools: navTools,
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: teacher.voiceName } },
            },
          },
          callbacks: buildCallbacksFor(teacherId),
        });
        return sess;
      } catch (err: any) {
        lastErr = err;
        if (deps.isInvalidKeyError(err)) throw err;
        continue;
      }
    }
    throw lastErr || new Error("ไม่สามารถเชื่อมต่อ Gemini Live API สำหรับอาจารย์ได้");
  };

  const attemptReconnectTeacher = async (teacherId: TeacherSlotId) => {
    if (clientClosed || reconnecting.get(teacherId)) return;
    const teacher = teacherById.get(teacherId)!;
    const attempts = reconnectAttempts.get(teacherId) || 0;

    if (attempts >= MAX_RECONNECTS_PER_TEACHER) {
      safeSend({
        type: "error",
        message: `สายเสียงของ ${teacher.name} หลุดหลายครั้งเกินกำหนด ระบบบันทึกความจำบทเรียนล่าสุดไว้แล้ว กรุณากดเริ่มเรียนใหม่ครับ`,
      });
      cleanupAll();
      try { clientWs.close(); } catch {}
      return;
    }

    reconnecting.set(teacherId, true);
    reconnectAttempts.set(teacherId, attempts + 1);
    memory.reconnectCount += 1;
    pushMemoryUpdate();

    safeSend({
      type: "reconnecting_teacher",
      teacherId,
      teacherName: teacher.name,
      message: `กำลังเชื่อมต่อสายของ ${teacher.name} ใหม่อัตโนมัติ (คงเนื้อหาหน้า ${memory.currentPage}/${memory.totalPages} ครบถ้วน)...`,
    });

    try {
      await new Promise((r) => setTimeout(r, 750));
      if (clientClosed) return;
      const fresh = await connectOneTeacherSession(teacherId);
      if (clientClosed || !fresh) {
        try { fresh?.close(); } catch {}
        return;
      }

      sessions.set(teacherId, fresh);
      sessionClosed.set(teacherId, false);
      teacherTurnCount.set(teacherId, 0);
      teacherNeedsTranscriptionRecycle.delete(teacherId);
      teacherSyncedDocVersion.delete(teacherId);
      teacherPendingResumeContext.set(teacherId, buildCheckpointContextSnippet());
      reconnecting.set(teacherId, false);

      safeSend({
        type: "status",
        message: `เชื่อมต่อ ${teacher.name} กลับมาพร้อมความจำเดิมเรียบร้อยแล้วครับ`,
      });

      if (!isPaused && !isStudentMicOpen && !clientClosed && pageState === "TEACHING") {
        if (authorizedTeacher === teacherId && !activeTurnModelDone) {
          startAuthorizedTeacherTurn(
            teacherId,
            buildPageStepPrompt(currentPageStepIndex, false, true),
            "page_step"
          );
        }
      }
    } catch (err: any) {
      reconnecting.set(teacherId, false);
      console.error(`[Classroom Live] Reconnect ${teacherId} failed:`, err?.message || err);
      safeSend({
        type: "error",
        message: `ไม่สามารถกู้สายของ ${teacher.name} ได้ กรุณากดเริ่มเรียนใหม่อีกครั้งครับ`,
      });
      cleanupAll();
      try { clientWs.close(); } catch {}
    }
  };

  // 4. Connect all configured Teachers (1-3) in parallel!
  try {
    safeSend({
      type: "status",
      message: `กำลังเชิญอาจารย์ AI ${config.teacherCount} ท่านเข้าสู่ห้องเรียน...`,
    });

    const connectedEntries = await Promise.all(
      teacherIds.map(async (id) => [id, await connectOneTeacherSession(id)] as const)
    );

    if (clientClosed || clientWs.readyState !== 1 || connectedEntries.some(([, s]) => !s)) {
      await refundInitialIfUncommitted();
      for (const [, s] of connectedEntries) {
        try { s?.close(); } catch {}
      }
      cleanupAll();
      return;
    }

    for (const [id, sess] of connectedEntries) {
      sessions.set(id, sess);
      sessionClosed.set(id, false);
      teacherTurnCount.set(id, 0);
      teacherSyncedDocVersion.delete(id);
      if (authFrame.isResume) {
        teacherPendingResumeContext.set(id, buildCheckpointContextSnippet());
      }
    }

    initialDeductionCommitted = true;

    safeSend({
      type: "ready",
      config,
      creditRatePer30s: isByokSession ? 0 : BLOCK_COST,
      isByok: isByokSession,
      isResume: authFrame.isResume,
      memory,
    });

    startBillingInterval();
    resetContinuousAutoPauseTimer();

    if (authFrame.isResume) {
      resumeTeachingFromCheckpoint();
    } else {
      // Kick off Lead Lecturer (T1) on current page!
      startTeachingCurrentPage(true);
    }
  } catch (err: any) {
    await refundInitialIfUncommitted();
    const rawMsg = String(err?.message || err || "Connection failed");
    let friendly = "ไม่สามารถเปิดห้องเรียนอาจารย์ AI ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ";
    if (deps.isInvalidKeyError(err)) {
      friendly = isByokSession
        ? "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
        : "ระบบ AI ของเซิร์ฟเวอร์มีปัญหาเรื่อง API Key กรุณาติดต่อผู้ดูแลระบบ";
    } else if (deps.isQuotaOrRateLimitError(err)) {
      friendly = isByokSession
        ? `โควตา Live API ของคีย์ BYOK เต็มชั่วคราว (กำลังเปิด ${config.teacherCount} สายพร้อมกัน) ลองลดจำนวนอาจารย์หรือรอ 1 นาทีแล้วลองใหม่ครับ`
        : "โควตา AI เต็มชั่วคราว กรุณารอสักครู่แล้วลองใหม่ครับ";
    }
    console.error("[Classroom Live init error]:", rawMsg.slice(0, 160));
    safeSend({ type: "error", message: friendly });
    cleanupAll();
    try { clientWs.close(); } catch {}
    return;
  }

  const dispatchStudentQuestionOrCommand = (rawText: string) => {
    const cleanQ = rawText.trim().slice(0, 600);
    if (!cleanQ) return;

    // 1. Check Voice Slide Navigation command first (only when document has > 1 page)!
    if (memory.totalPages > 1) {
      const navCmd = parseVoiceSlideCommand(cleanQ, memory.totalPages);
      if (navCmd) {
        handleSlideNavigateTool(navCmd);
        return;
      }
    }

    // 2. Normal academic question -> Store in memory & trigger responder + optional co-teacher
    memory.studentQuestions.push(cleanQ);
    if (memory.studentQuestions.length > 20) memory.studentQuestions.shift();
    pushMemoryUpdate();

    pageState = "QA";
    const responderId = pickQaResponderTeacher();
    const coTeacher = config.teachers.find((t) => t.id !== responderId && !sessionClosed.get(t.id));
    qaFollowUpTeacher = coTeacher ? coTeacher.id : null;
    qaFollowUpQuestion = cleanQ;

    startAuthorizedTeacherTurn(
      responderId,
      `[STUDENT QUESTION — ANSWER CLEARLY] The student asked: "${cleanQ}" (Page ${memory.currentPage}/${memory.totalPages}). Answer directly, clearly, and warmly in 3–5 spoken sentences without rambling.`,
      "qa_primary"
    );
  };

  // 5. Handle Client Control, Strict Mic Gate, On-Demand Page Switching & Cues
  clientWs.on("message", (raw: any) => {
    if (clientClosed) return;
    try {
      const msg = JSON.parse(raw.toString());

      if (msg.type === "playback_idle") {
        if (typeof msg.epoch === "number" && msg.epoch !== activeTurnEpoch) return;
        playbackIdleReceivedEpoch = activeTurnEpoch;
        if (!activeTurnModelDone || !waitingForPlaybackIdle) return;
        const expectedEpoch = activeTurnEpoch;
        setTimeout(() => {
          if (!clientClosed && !isPaused && !isStudentMicOpen && activeTurnEpoch === expectedEpoch && waitingForPlaybackIdle) {
            advanceStateMachineAfterPlayback();
          }
        }, 260);
        return;
      }

      if (msg.type === "set_paused") {
        const nextPaused = Boolean(msg.paused);
        if (nextPaused === isPaused) return;
        isPaused = nextPaused;
        if (isPaused) {
          pausedMidTurnTeacher =
            authorizedTeacher && !activeTurnModelDone ? authorizedTeacher : null;
          stopBillingInterval();
          clearTurnTimers();
          if (continuousAutoPauseTimer) clearTimeout(continuousAutoPauseTimer);
          startPauseIdleTimer();
          safeSend({ type: "paused_state", paused: true });
        } else {
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          resetContinuousAutoPauseTimer();
          safeSend({ type: "paused_state", paused: false });
          if (!isStudentMicOpen && !isStudentMicFinalizing && pageState === "TEACHING") {
            const toRefresh = pausedMidTurnTeacher;
            pausedMidTurnTeacher = null;
            turnEpoch += 1;
            const resumeEpoch = turnEpoch;
            void (async () => {
              if (toRefresh) {
                await refreshTeacherSessionSilently(toRefresh);
              }
              if (
                clientClosed ||
                isPaused ||
                isStudentMicOpen ||
                isStudentMicFinalizing ||
                turnEpoch !== resumeEpoch ||
                pageState !== "TEACHING"
              ) {
                return;
              }
              startAuthorizedTeacherTurn(
                teacherIds[currentPageStepIndex],
                buildPageStepPrompt(currentPageStepIndex, false, true),
                "page_step"
              );
            })();
          }
        }
        return;
      }

      // STRICT STUDENT MIC GATE OPEN: Silence ALL teachers immediately!
      if (msg.type === "student_mic_open") {
        resetContinuousAutoPauseTimer();
        if (isPaused) {
          isPaused = false;
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          safeSend({ type: "paused_state", paused: false });
        }
        interruptedTeacherOnMicOpen =
          authorizedTeacher && !activeTurnModelDone ? authorizedTeacher : null;
        clearTurnTimers();
        micCloseSeq += 1;
        isStudentMicFinalizing = false;
        studentMicHadAudio = false;
        turnEpoch += 1;
        authorizedTeacher = null;
        activeTurnId = null;
        activeTurnModelDone = true;
        waitingForPlaybackIdle = false;
        qaFollowUpTeacher = null;

        qaAskedFromModal = Boolean(msg.fromModal) || pageState === "AWAITING_PAGE_CONFIRM";
        isStudentMicOpen = true;
        studentMicTargetId = pickQaResponderTeacher();
        currentStudentTranscript = "";
        turnSeq += 1;
        currentStudentTurnId = `cls_${wsSessionNonce}_STUDENT_${turnSeq}`;

        safeSend({
          type: "student_mic_ack",
          open: true,
          epoch: turnEpoch,
          listeningTeacherId: studentMicTargetId,
          turnId: currentStudentTurnId,
        });
        return;
      }

      // 16kHz PCM audio strictly while Student Mic Gate is OPEN
      if (msg.audio && isStudentMicOpen) {
        studentMicHadAudio = true;
        const targetSess = sessions.get(studentMicTargetId);
        if (targetSess && !sessionClosed.get(studentMicTargetId) && targetSess.sendRealtimeInput) {
          try {
            targetSess.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
            });
          } catch {}
        }
        return;
      }

      // STRICT STUDENT MIC GATE CLOSE:
      // 1) Signal audioStreamEnd to Gemini Live so trailing inputTranscription flushes
      // 2) Wait a brief grace window (~550ms) to capture the student's final words
      // 3) Recycle the listening Live session so any unsolicited VAD response NEVER collides with our Q&A prompt!
      if (msg.type === "student_mic_close") {
        if (!isStudentMicOpen) return;
        isStudentMicOpen = false;
        isStudentMicFinalizing = true;
        micCloseSeq += 1;
        const myMicSeq = micCloseSeq;
        const listeningId = studentMicTargetId;
        const interruptedId = interruptedTeacherOnMicOpen;
        interruptedTeacherOnMicOpen = null;
        const hadAudio = studentMicHadAudio;
        studentMicHadAudio = false;

        // Flush Gemini Live audio stream cleanly so inputTranscription finishes
        const targetSess = sessions.get(listeningId);
        if (targetSess && !sessionClosed.get(listeningId) && targetSess.sendRealtimeInput) {
          try {
            targetSess.sendRealtimeInput({ audioStreamEnd: true });
          } catch {}
        }

        safeSend({
          type: "student_mic_ack",
          open: false,
          epoch: turnEpoch,
          finalizing: hadAudio,
        });

        const flushDelayMs = hadAudio ? 550 : 150;
        if (studentMicFlushTimer) clearTimeout(studentMicFlushTimer);
        studentMicFlushTimer = setTimeout(() => {
          studentMicFlushTimer = null;
          if (clientClosed || myMicSeq !== micCloseSeq || isStudentMicOpen) return;

          void (async () => {
            const spokenQ = currentStudentTranscript.trim();
            const finalizedTurnId = currentStudentTurnId;
            currentStudentTranscript = "";
            currentStudentTurnId = null;

            // Recycle the teacher session that received raw PCM audio (plus any interrupted mid-turn teacher)
            // so Gemini Live's internal VAD turn state is 100% spotless before dispatching Q&A or resuming!
            const toClean = new Set<TeacherSlotId>();
            if (hadAudio) toClean.add(listeningId);
            if (interruptedId) toClean.add(interruptedId);
            if (toClean.size > 0) {
              await Promise.all(
                Array.from(toClean).map((id) => refreshTeacherSessionSilently(id))
              );
            }

            if (clientClosed || myMicSeq !== micCloseSeq || isStudentMicOpen) return;
            isStudentMicFinalizing = false;

            if (spokenQ) {
              if (finalizedTurnId) {
                safeSend({
                  type: "transcript_final",
                  speakerId: "STUDENT",
                  speakerName: "คุณ (ผู้เรียน)",
                  turnId: finalizedTurnId,
                  text: spokenQ,
                });
              }
              dispatchStudentQuestionOrCommand(spokenQ);
            } else {
              // Closed mic without speaking -> if came from 10s modal, reopen modal; else resume seamlessly
              if (qaAskedFromModal) {
                emitPageCompleteModal(true);
              } else if (pageState === "TEACHING") {
                startAuthorizedTeacherTurn(
                  teacherIds[currentPageStepIndex],
                  buildPageStepPrompt(currentPageStepIndex, false, true),
                  "page_step"
                );
              }
            }
          })();
        }, flushDelayMs);
        return;
      }

      // Text Question (also supports slide commands!)
      if (msg.type === "student_text_question") {
        const qText = String(msg.text || "").trim().slice(0, 600);
        if (!qText) return;
        resetContinuousAutoPauseTimer();
        if (isPaused) {
          isPaused = false;
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          safeSend({ type: "paused_state", paused: false });
        }
        const wasMidTurnTeacher =
          authorizedTeacher && !activeTurnModelDone ? authorizedTeacher : null;
        clearTurnTimers();
        micCloseSeq += 1;
        isStudentMicOpen = false;
        isStudentMicFinalizing = false;
        turnEpoch += 1;
        const myTextEpoch = turnEpoch;
        authorizedTeacher = null;
        activeTurnId = null;
        activeTurnModelDone = true;
        waitingForPlaybackIdle = false;
        qaAskedFromModal = pageState === "AWAITING_PAGE_CONFIRM";

        turnSeq += 1;
        safeSend({
          type: "transcript_final",
          speakerId: "STUDENT",
          speakerName: "คุณ (ผู้เรียน)",
          turnId: `cls_${wsSessionNonce}_STUDENT_${turnSeq}`,
          text: qText,
        });

        void (async () => {
          if (wasMidTurnTeacher) {
            await refreshTeacherSessionSilently(wasMidTurnTeacher);
          }
          if (clientClosed || isPaused || isStudentMicOpen || turnEpoch !== myTextEpoch) return;
          dispatchStudentQuestionOrCommand(qText);
        })();
        return;
      }

      // Quick teaching cues
      if (msg.type === "teacher_cue") {
        const cue = String(msg.instruction || "").trim().slice(0, 260);
        if (!cue) return;
        pendingCues.push(cue);
        if (pendingCues.length > 3) pendingCues.shift();
        resetContinuousAutoPauseTimer();
        safeSend({ type: "cue_ack", instruction: cue, timestamp: Date.now() });
        return;
      }

      // On-Demand Current Page Update (from 10s Auto-Advance, Jump-to-Page, Voice Navigation, or File Change!)
      if (msg.type === "doc_page_ready") {
        pageRequestSeq += 1;
        const myPageSeq = pageRequestSeq;
        const reqId = typeof msg.reqId === "number" ? msg.reqId : undefined;
        const wasMidTurnTeacher =
          authorizedTeacher && !activeTurnModelDone ? authorizedTeacher : null;

        // Immediately fence off old turn synchronously so no stale audio leaks while async work runs!
        clearTurnTimers();
        micCloseSeq += 1;
        isStudentMicFinalizing = false;
        turnEpoch += 1;
        const ackEpoch = turnEpoch;
        authorizedTeacher = null;
        activeTurnId = null;
        activeTurnModelDone = true;
        waitingForPlaybackIdle = false;

        void (async () => {
          const incomingFileName =
            typeof msg.fileName === "string" && msg.fileName.trim()
              ? msg.fileName.trim().slice(0, 120)
              : latestDocFileName;
          const incomingDocId =
            typeof msg.docId === "string" && msg.docId.trim() ? msg.docId.trim().slice(0, 80) : "";

          // Only apply BYOK upload charge when a NEW file is uploaded (never when flipping pages of the same file!)
          if (isByokSession && (incomingDocId || incomingFileName)) {
            const fileKey = incomingDocId || `fn:${incomingFileName}`;
            const uploadOk = await chargeByokDocUploadOnce(fileKey);
            if (!uploadOk || clientClosed || myPageSeq !== pageRequestSeq) return;
          }

          resetContinuousAutoPauseTimer();
          if (isPaused) {
            isPaused = false;
            if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
            startBillingInterval();
            safeSend({ type: "paused_state", paused: false });
          }

          const page = Math.max(1, Number(msg.page) || 1);
          const totalPages = Math.max(page, Number(msg.totalPages) || memory.totalPages || 1);
          latestDocFileName = incomingFileName;
          latestDocText = typeof msg.text === "string" ? msg.text.trim().slice(0, 18_000) : "";

          if (typeof msg.image === "string" && msg.image.length > 20) {
            const mime =
              typeof msg.mimeType === "string" && msg.mimeType.startsWith("image/")
                ? msg.mimeType
                : "image/jpeg";
            latestDocImage = { data: msg.image.slice(0, 6_000_000), mimeType: mime, page, totalPages };
          }

          memory.currentPage = page;
          memory.totalPages = totalPages;
          currentDocVersion += 1;
          pushMemoryUpdate();

          safeSend({
            type: "doc_ack",
            kind: "page_ready",
            page,
            totalPages,
            epoch: ackEpoch,
            reqId,
          });

          // If a teacher was actively streaming mid-turn when the page changed, recycle their Live session cleanly
          // so the old page's stray turnComplete NEVER collides with the new page's teaching turn!
          if (wasMidTurnTeacher) {
            await refreshTeacherSessionSilently(wasMidTurnTeacher);
          }

          if (clientClosed || myPageSeq !== pageRequestSeq || isStudentMicOpen || isStudentMicFinalizing) {
            return;
          }

          // Immediately start the clean non-repeating teaching sequence on this new page!
          if (msg.teachNow !== false) {
            startTeachingCurrentPage(false);
          }
        })();
        return;
      }
    } catch (e) {
      console.error("[Classroom Live] Client message parse error:", e);
    }
  });

  clientWs.on("close", () => {
    cleanupAll();
  });

  clientWs.on("error", () => {
    cleanupAll();
  });
}
