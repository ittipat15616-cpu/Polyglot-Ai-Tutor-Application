import crypto from "crypto";
import { GoogleGenAI, LiveServerMessage, Modality } from "@google/genai";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import type { ServerByokLivePolicy } from "./billingService";

export interface DuoLiveDeps {
  db: any;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean } | null>;
  createLiveClientFromKey: (apiKey: string, apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getOrInitializeUserSubscription: (db: any, user: any) => Promise<any>;
  getServerByokLiveRates: (tier: any, isRegularAdmin?: boolean, lifetimeByokUnlimited?: boolean) => ServerByokLivePolicy;
  chargeByokLiveUploadAtomic: (db: any, user: any) => Promise<any>;
  deductServerCreditsAtomic: (db: any, user: any, cost: number) => Promise<any>;
  refundServerCreditsAtomic: (db: any, uid: string, fromDaily: number, fromPurchased: number) => Promise<any>;
  translateToThaiFast: (text: string, sourceLang: "EN" | "CN") => Promise<string>;
  isInvalidKeyError: (err: any) => boolean;
  isQuotaOrRateLimitError: (err: any) => boolean;
  isModelNotFoundOrUnsupportedError: (err: any) => boolean;
  livePrimaryModel: string;
  liveFallbackModels: readonly string[];
}

interface SanitizedSpeaker {
  name: string;
  role: string;
  personality: string;
  voiceName: "Zephyr" | "Puck" | "Charon" | "Kore" | "Fenrir";
}

interface SanitizedDuoScenario {
  lang: "EN" | "CN";
  difficulty: "A2-B1" | "B1-B2" | "C1";
  topic: string;
  openingContext: string;
  speakerA: SanitizedSpeaker;
  speakerB: SanitizedSpeaker;
  interactionMode: "podcast" | "trio";
}

const VALID_VOICES = new Set(["Zephyr", "Puck", "Charon", "Kore", "Fenrir"]);

function sanitizeVoice(raw: any, fallback: SanitizedSpeaker["voiceName"]): SanitizedSpeaker["voiceName"] {
  return typeof raw === "string" && VALID_VOICES.has(raw) ? (raw as SanitizedSpeaker["voiceName"]) : fallback;
}

function sanitizeScenario(raw: any): SanitizedDuoScenario {
  const lang: "EN" | "CN" = raw?.lang === "CN" ? "CN" : "EN";
  const difficulty: "A2-B1" | "B1-B2" | "C1" =
    raw?.difficulty === "A2-B1" || raw?.difficulty === "C1" ? raw.difficulty : "B1-B2";
  const voiceA = sanitizeVoice(raw?.speakerA?.voiceName, "Kore");
  let voiceB = sanitizeVoice(raw?.speakerB?.voiceName, "Puck");
  if (voiceB === voiceA) {
    voiceB = voiceA === "Puck" ? "Kore" : "Puck";
  }

  return {
    lang,
    difficulty,
    topic: String(raw?.topic || (lang === "CN" ? "日常轻松聊天" : "Friendly everyday chat")).trim().slice(0, 280),
    openingContext: String(raw?.openingContext || "").trim().slice(0, 320),
    speakerA: {
      name: String(raw?.speakerA?.name || (lang === "CN" ? "小美" : "Chloe")).trim().slice(0, 50),
      role: String(raw?.speakerA?.role || "Friend").trim().slice(0, 80),
      personality: String(raw?.speakerA?.personality || "Warm, witty, and engaging.").trim().slice(0, 240),
      voiceName: voiceA,
    },
    speakerB: {
      name: String(raw?.speakerB?.name || (lang === "CN" ? "阿明" : "Liam")).trim().slice(0, 50),
      role: String(raw?.speakerB?.role || "Friend").trim().slice(0, 80),
      personality: String(raw?.speakerB?.personality || "Curious, expressive, and playful.").trim().slice(0, 240),
      voiceName: voiceB,
    },
    interactionMode: raw?.interactionMode === "podcast" ? "podcast" : "trio",
  };
}

function buildDuoSystemInstruction(
  scenario: SanitizedDuoScenario,
  side: "A" | "B"
): string {
  const self = side === "A" ? scenario.speakerA : scenario.speakerB;
  const partner = side === "A" ? scenario.speakerB : scenario.speakerA;

  const diffGuide =
    scenario.difficulty === "A2-B1"
      ? "Use clear, everyday A2-B1 vocabulary at a relaxed, friendly speaking pace. Keep sentences crisp and easy to follow."
      : scenario.difficulty === "C1"
      ? "Speak at authentic native C1 conversational speed using natural idioms, nuance, and rich phrasing."
      : "Speak at a natural B1-B2 everyday speed with relatable expressions and clear articulation.";

  const langRule =
    scenario.lang === "CN"
      ? "LANGUAGE RULE (STRICT): Speak 100% in natural native Mandarin Chinese (中文). NEVER speak Thai or English. Output ONLY pure Simplified Chinese characters (汉字) — never output Pinyin or Latin letters in speech so the voice sounds completely native."
      : "LANGUAGE RULE (STRICT): Speak 100% in natural native English. NEVER speak Thai or break character.";

  return `[LIVE TWO-PERSON CONVERSATION — STRICT TURN-TAKING & CHARACTER IMMERSION]
You are ${self.name} (${self.role}), having a lively, completely natural real-time spoken conversation with ${partner.name} (${partner.role}).
- Your personality: ${self.personality}
- Partner's personality: ${partner.personality}
- Conversation topic: ${scenario.topic}
${scenario.openingContext ? `- Scene setting: ${scenario.openingContext}` : ""}
- Speaking level & pace: ${diffGuide}
${langRule}

STRICT CONVERSATION DISCIPLINE:
1. ONE SPEAKER AT A TIME: Speak ONLY when prompted for your turn. Keep EVERY reply concise, vivid, and punchy: 1 to 3 natural spoken sentences (about 4–9 seconds of speech). Never ramble or lose focus on the scenario topic!
2. STAY ON TOPIC & COHERENT: Keep the story grounded in "${scenario.topic}". React directly to what ${partner.name} or the human listener just said without drifting into weird nonsense or repeating earlier points verbatim.
3. NEVER say your own name as a prefix, NEVER mention being an AI, NEVER mention timers/reconnects, and NEVER read bracketed system tags aloud.
4. HIDDEN DIRECTOR CUES: If a prompt contains "[SECRET DIRECTOR NOTE: ...]", weave that direction seamlessly into your very next line in character without mentioning the note.
5. HUMAN LISTENER JOINING: When a "[LISTENER]" message arrives, both you and ${partner.name} heard it. Respond warmly and directly to what the listener said and keep the 3-way chat grounded and natural!
6. NATURAL WRAP-UP: If a prompt contains "[NATURAL WRAP-UP]" or "[FINAL GOODBYE]", gracefully bring the conversation to a satisfying, warm, realistic conclusion and say goodbye naturally in 1–2 short sentences.
7. SHARED DOCUMENTS OR IMAGES: If the human shares a document excerpt or image/slide, naturally discuss or react to its contents while staying in character.`;
}

// Tracks recent billing timestamps per uid:callId so seamless WS reconnects never double-charge within the same billing block
const recentDuoBillTimestamps = new Map<string, number>();
// Tracks already-charged BYOK document keys per uid:callId so reconnects & PDF page flips never double-charge the same file
const recentDuoChargedUploadKeys = new Map<string, number>();

function isFarewellUtterance(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  // English farewell patterns
  if (
    /\b(goodbye|good bye|bye[- ]?bye|bye for now|see you (soon|later|next time|around|tomorrow)|catch you later|take care|talk to you (soon|later)|talk soon|gotta (go|run|head out)|have a (great|good|wonderful|lovely|nice) (day|evening|night|one|weekend)|signing off|until next time|farewell)\b/i.test(
      clean
    )
  ) {
    return true;
  }
  // Standalone short "bye" at end
  if (/(^|[\s,!.?])bye[!.\s]*$/i.test(clean)) {
    return true;
  }
  // Chinese farewell patterns
  if (/(再见|拜拜|回头见|下次见|明天见|先走了|先走一步|保重|一路顺风|晚安|祝你好运|改天再聊|下回再聊|就聊到这|先这样吧)/.test(clean)) {
    return true;
  }
  // Thai farewell patterns
  if (/(บ๊ายบาย|บายนะ|ลาก่อน|ไว้เจอกัน|เจอกันใหม่|ขอตัวก่อน|ไปก่อนนะ|ดูแลตัวเองนะ)/.test(clean)) {
    return true;
  }
  return false;
}

function isWrapUpDirectorCue(instruction: string): boolean {
  const clean = instruction.trim().toLowerCase();
  if (!clean) return false;
  return /(สรุปและจบ|จบเรื่อง|จบการสนทนา|ปิดบทสนทนา|บอกลากัน|wrap\s*up|end\s+(the\s+)?(conversation|chat|scene)|say\s+goodbye|finish\s+up|结束对话|道别|收尾)/.test(
    clean
  );
}

export async function handleDuoLiveConnection(
  clientWs: WebSocket,
  _req: IncomingMessage,
  deps: DuoLiveDeps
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

  // 1. Wait up to 8s for First-Frame Auth + Scenario Config (+ optional initial doc & seamless resume checkpoint)
  const authFrame = await new Promise<{
    idToken: string;
    byokKey: string | null;
    scenario: SanitizedDuoScenario;
    docContext: string;
    docFileName: string;
    docId: string;
    docImage: { data: string; mimeType: string; page?: number; totalPages?: number } | null;
    callId: string;
    isResume: boolean;
    resumeHasUserInteracted: boolean;
    resumeRemainingSeconds: number | null;
    resumeLastSpeaker: "A" | "B";
    resumeRecentTurns: Array<{ speaker: string; text: string }>;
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
          const docImage =
            rawImg && typeof rawImg.data === "string" && rawImg.data.length > 20
              ? {
                  data: rawImg.data.slice(0, 6_000_000),
                  mimeType:
                    typeof rawImg.mimeType === "string" && rawImg.mimeType.startsWith("image/")
                      ? rawImg.mimeType
                      : "image/jpeg",
                  page: Number(rawImg.page) || 1,
                  totalPages: Number(rawImg.totalPages) || 1,
                }
              : null;
          const rawResume = msg.resumeState && typeof msg.resumeState === "object" ? msg.resumeState : null;
          const resumeRecentTurns = Array.isArray(rawResume?.recentTurns)
            ? rawResume.recentTurns
                .slice(-20)
                .filter((t: any) => t && typeof t.text === "string" && t.text.trim())
                .map((t: any) => ({
                  speaker: String(t.speaker || "Speaker").slice(0, 60),
                  text: String(t.text).trim().slice(0, 400),
                }))
            : [];
          finish({
            idToken: msg.idToken.trim(),
            byokKey: typeof msg.byokKey === "string" && msg.byokKey.trim().length > 15 ? msg.byokKey.trim() : null,
            scenario: sanitizeScenario(msg.scenario),
            docContext: typeof msg.docContext === "string" ? msg.docContext.trim().slice(0, 28_000) : "",
            docFileName: typeof msg.docFileName === "string" ? msg.docFileName.trim().slice(0, 120) : "",
            docId: typeof msg.docId === "string" ? msg.docId.trim().slice(0, 80) : "",
            docImage,
            callId: typeof msg.callId === "string" && msg.callId.trim() ? msg.callId.trim().slice(0, 80) : `duo_${Date.now()}`,
            isResume: Boolean(rawResume?.isResume),
            resumeHasUserInteracted: Boolean(rawResume?.hasUserInteracted),
            resumeRemainingSeconds:
              typeof rawResume?.remainingSeconds === "number" && Number.isFinite(rawResume.remainingSeconds)
                ? Math.max(15, Math.floor(rawResume.remainingSeconds))
                : null,
            resumeLastSpeaker: rawResume?.lastSpeaker === "A" ? "A" : "B",
            resumeRecentTurns,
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
      message: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเริ่มโหมด AI คุยกันเองครับ",
    });
    try { clientWs.close(); } catch {}
    return;
  }

  const scenario = authFrame.scenario;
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

  // 2. Authoritative Credit Metering (Non-BYOK: 2 credits/30s; BYOK: tier-based 1cr per 2/3/5m or Unlimited)
  const DUO_BLOCK_COST = 2;
  const subCtx = await deps.getOrInitializeUserSubscription(deps.db, verifiedUser);
  const isRegularAdmin = Boolean(subCtx?.role?.isAdmin && !subCtx?.role?.isSuperAdmin);
  const byokPolicy = deps.getServerByokLiveRates(
    subCtx?.subscription?.tier || "FREE",
    isRegularAdmin,
    Boolean(subCtx?.subscription?.lifetimeByokUnlimited)
  );
  const needsCallBilling = !isByokSession || !byokPolicy.isUnlimited;
  const activeBlockCost = isByokSession ? 1 : DUO_BLOCK_COST;
  const activeIntervalMs = isByokSession ? Math.max(60, byokPolicy.callIntervalSec) * 1000 : 30_000;
  const resumeGraceMs = Math.max(10_000, activeIntervalMs - 4_000);

  let initialDeductionCommitted = false;
  let initialDeductionInfo: { deductedFromDaily: number; deductedFromPurchased: number } | null = null;
  let billingInterval: NodeJS.Timeout | null = null;
  let billingChain: Promise<void> = Promise.resolve();
  let isPaused = false;
  let pauseAutoCloseTimer: NodeJS.Timeout | null = null;
  const MAX_PAUSED_IDLE_MS = 2 * 60 * 1000;

  // 3. Natural Auto-Ending Countdown & Deterministic Wrap-Up State Machine
  const INITIAL_NO_USER_SECONDS = 10 * 60; // 600s
  const IDLE_AFTER_USER_SECONDS = 5 * 60; // 300s
  const WRAP_UP_LEAD_SECONDS = 45;

  let hasUserInteracted = authFrame.isResume ? authFrame.resumeHasUserInteracted : false;
  let remainingEndSeconds =
    authFrame.isResume && authFrame.resumeRemainingSeconds !== null
      ? authFrame.resumeRemainingSeconds
      : INITIAL_NO_USER_SECONDS;
  let wrapUpStage: "none" | "initiating" | "final_goodbye" | "done" | "closed" = "none";
  let wrapUpTurnsSpoken = 0;
  let consecutiveFarewellTurns = 0;
  let wrapUpReasonText =
    "AI ทั้งสองคนกล่าวลาและจบบทสนทนาอย่างเป็นธรรมชาติเรียบร้อยแล้วครับ";
  let countdownInterval: NodeJS.Timeout | null = null;
  let hardEndTimer: NodeJS.Timeout | null = null;
  let wrapUpDeadlineTimer: NodeJS.Timeout | null = null;

  const stopBillingInterval = () => {
    if (billingInterval) {
      clearInterval(billingInterval);
      billingInterval = null;
    }
  };

  const stopCountdownInterval = () => {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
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
    if (recentDuoChargedUploadKeys.has(fullKey)) return true;

    const uploadCharge = await deps.chargeByokLiveUploadAtomic(deps.db, verifiedUser);
    if (!uploadCharge.ok) {
      safeSend({
        type: "insufficient_credits",
        docUploadFailed: true,
        message: uploadCharge.error || "เครดิตไม่เพียงพอสำหรับการอัปโหลดรูปภาพ/ไฟล์ในสาย",
        subscription: uploadCharge.subscription,
      });
      return false;
    }
    recentDuoChargedUploadKeys.set(fullKey, Date.now());
    if (recentDuoChargedUploadKeys.size > 600) {
      const oldestKey = recentDuoChargedUploadKeys.keys().next().value;
      if (oldestKey) recentDuoChargedUploadKeys.delete(oldestKey);
    }
    if (uploadCharge.subscription) {
      safeSend({ type: "subscription_update", subscription: uploadCharge.subscription });
    }
    return true;
  };

  const billKey = `${verifiedUser.uid}:${authFrame.callId}`;
  const lastBilledTs = recentDuoBillTimestamps.get(billKey) || 0;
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
            ? `เครดิตไม่เพียงพอสำหรับเริ่มโหมด AI คุยกันเอง (โหมด BYOK แพ็กเกจปัจจุบันคิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus เพื่อคอลฟรีไม่อั้นครับ`
            : `เครดิตไม่เพียงพอสำหรับเริ่มโหมด AI คุยกันเอง (ต้องใช้ ${DUO_BLOCK_COST} เครดิต/30 วิ) กรุณาเติมเครดิตหรือเชื่อมต่อคีย์ BYOK`),
        subscription: initialCharge.subscription,
      });
      try { clientWs.close(); } catch {}
      return;
    }
    recentDuoBillTimestamps.set(billKey, Date.now());
    if (recentDuoBillTimestamps.size > 400) {
      const oldestKey = recentDuoBillTimestamps.keys().next().value;
      if (oldestKey) recentDuoBillTimestamps.delete(oldestKey);
    }
    initialDeductionInfo = {
      deductedFromDaily: initialCharge.deductedFromDaily,
      deductedFromPurchased: initialCharge.deductedFromPurchased,
    };
    if (initialCharge.subscription) {
      safeSend({ type: "subscription_update", subscription: initialCharge.subscription });
    }
  }

  // If an initial document/image was attached before starting the call (non-resume), apply BYOK upload policy once per file
  if (isByokSession && !authFrame.isResume && (authFrame.docContext || authFrame.docImage)) {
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

  // 4. STRICT Single-Speaker Turn-Lock Orchestrator State (ZERO OVERLAP GUARANTEED!)
  const wsSessionNonce = crypto.randomBytes(4).toString("hex");
  let sessionA: any = null;
  let sessionB: any = null;
  let sessionAClosed = false;
  let sessionBClosed = false;
  let intentionallyClosingA = false;
  let intentionallyClosingB = false;
  let reconnectAttemptsA = 0;
  let reconnectAttemptsB = 0;
  let reconnectingA = false;
  let reconnectingB = false;
  const MAX_RECONNECTS_PER_SIDE = 6;
  const MAX_TURNS_BEFORE_RECYCLE = 6;

  let turnCountA = 0;
  let turnCountB = 0;
  let needsRecycleA = false;
  let needsRecycleB = false;
  let syncedDocVersionA = 0;
  let syncedDocVersionB = 0;
  let pendingContextNoteA = "";
  let pendingContextNoteB = "";

  let latestDocText = authFrame.docContext || "";
  let latestDocFileName = authFrame.docFileName || "";
  let latestDocImage: { data: string; mimeType: string; page?: number; totalPages?: number } | null =
    authFrame.docImage || null;
  let currentDocVersion = latestDocText || latestDocImage ? 1 : 0;

  let turnSeq = 0;
  let turnEpoch = 0; // Incremented on EVERY turn start, mic open, or stop to instantly invalidate stray audio!
  let authorizedSpeaker: "A" | "B" | null = null;
  let activeTurnId: string | null = null;
  let activeTurnEpoch = 0;
  let activeTurnText = "";
  let activeTurnTextFromOutTrans = false;
  let activeTurnHasOutput = false;
  let activeTurnAudioBytes = 0;
  let activeTurnFirstAudioAt = 0;
  let activeTurnModelDone = false;
  let waitingForPlaybackIdle = false;
  let playbackIdleReceivedEpoch = 0;
  let lastSpeakerSide: "A" | "B" = "B";

  // Keep brief late-transcript window even right after turn handoff so trailing words never drop
  let lastFinalizedTurn: {
    side: "A" | "B";
    speakerName: string;
    turnId: string;
    epoch: number;
    text: string;
    at: number;
  } | null = null;

  // Pending next turn (strictly triggered ONLY AFTER previous turn finishes playing!)
  let nextTurnPending: { side: "A" | "B"; incomingText: string; fromLabel: string } | null = null;
  let playbackSafetyTimer: NodeJS.Timeout | null = null;
  let responseWatchdogTimer: NodeJS.Timeout | null = null;
  let lateTranscriptFlushTimer: NodeJS.Timeout | null = null;

  // Strict User Mic Gate State (Mic Open = AI 100% SILENT & LISTENING ONLY)
  let isUserMicOpen = false;
  let micCaptureTargetSide: "A" | "B" = "A";
  let currentUserTurnId: string | null = null;
  let currentUserTranscript = "";

  const pendingDirectorNotes: { A: string[]; B: string[]; BOTH: string[] } = {
    A: [],
    B: [],
    BOTH: [],
  };

  const recentDialogue: Array<{ speaker: string; text: string }> = authFrame.isResume
    ? [...authFrame.resumeRecentTurns]
    : [];
  if (authFrame.isResume) {
    lastSpeakerSide = authFrame.resumeLastSpeaker;
  }
  const pushDialogueMemory = (speaker: string, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    recentDialogue.push({ speaker, text: clean });
    if (recentDialogue.length > 40) recentDialogue.shift();
  };

  const mergeTranscriptPiece = (existing: string, incomingRaw: string): string => {
    const incoming = incomingRaw.replace(/\r/g, "");
    const trimmedIncoming = incoming.trim();
    if (!trimmedIncoming) return existing;
    if (!existing) return trimmedIncoming;

    if (trimmedIncoming.startsWith(existing)) return trimmedIncoming;
    if (existing.endsWith(trimmedIncoming)) return existing;

    if (scenario.lang === "EN") {
      const needsSpace =
        !/[\s(\["'/-]$/.test(existing) && !/^[\s.,!?;:)\]"'-]/.test(incoming);
      return needsSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
    }

    const startsWithSpace = /^\s/.test(incoming);
    return startsWithSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
  };

  const appendPendingContext = (side: "A" | "B", note: string) => {
    const clean = note.trim();
    if (!clean) return;
    if (side === "A") {
      pendingContextNoteA = pendingContextNoteA ? `${pendingContextNoteA}\n${clean}` : clean;
    } else {
      pendingContextNoteB = pendingContextNoteB ? `${pendingContextNoteB}\n${clean}` : clean;
    }
  };

  const buildConsolidatedTurnParts = (side: "A" | "B", promptText: string): any[] => {
    const parts: any[] = [];
    const pendingCtx = side === "A" ? pendingContextNoteA : pendingContextNoteB;
    if (pendingCtx) {
      parts.push({ text: pendingCtx });
      if (side === "A") pendingContextNoteA = "";
      else pendingContextNoteB = "";
    }

    const syncedVer = side === "A" ? syncedDocVersionA : syncedDocVersionB;
    const needsDocSync = (Boolean(latestDocText) || Boolean(latestDocImage?.data)) && syncedVer !== currentDocVersion;
    if (needsDocSync) {
      if (latestDocText) {
        parts.push({
          text: `[SHARED DOCUMENT${latestDocFileName ? `: ${latestDocFileName}` : ""}]\n${latestDocText.slice(0, 12_000)}\nUse this material naturally in your conversation when relevant.`,
        });
      }
      if (latestDocImage?.data) {
        const pageLabel =
          latestDocImage.totalPages && latestDocImage.totalPages > 1
            ? ` (Page ${latestDocImage.page || 1} of ${latestDocImage.totalPages})`
            : "";
        parts.push({
          text: `[SHARED IMAGE/SLIDE${pageLabel}] Look closely at this image/page and refer to its details naturally.`,
        });
        parts.push({
          inlineData: {
            mimeType: latestDocImage.mimeType,
            data: latestDocImage.data,
          },
        });
      }
      if (side === "A") syncedDocVersionA = currentDocVersion;
      else syncedDocVersionB = currentDocVersion;
    }

    parts.push({ text: promptText });
    return parts;
  };

  const clearTimers = () => {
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
  };

  const clearWrapUpTimers = () => {
    if (hardEndTimer) {
      clearTimeout(hardEndTimer);
      hardEndTimer = null;
    }
    if (wrapUpDeadlineTimer) {
      clearTimeout(wrapUpDeadlineTimer);
      wrapUpDeadlineTimer = null;
    }
  };

  const cleanupAll = () => {
    clientClosed = true;
    clearInterval(pingInterval);
    stopBillingInterval();
    stopCountdownInterval();
    clearTimers();
    clearWrapUpTimers();
    if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
    if (sessionA && !sessionAClosed) {
      sessionAClosed = true;
      try { sessionA.close(); } catch {}
    }
    if (sessionB && !sessionBClosed) {
      sessionBClosed = true;
      try { sessionB.close(); } catch {}
    }
  };

  const emitCountdownSync = () => {
    safeSend({
      type: "countdown_sync",
      mode: hasUserInteracted ? "idle_5m" : "initial_10m",
      remainingSeconds: Math.max(0, remainingEndSeconds),
      wrappingUp: wrapUpStage !== "none",
    });
  };

  const finishNaturalConversationAndClose = (reasonText?: string) => {
    if (clientClosed || wrapUpStage === "closed") return;
    wrapUpStage = "closed";
    nextTurnPending = null;
    authorizedSpeaker = null;
    activeTurnId = null;
    waitingForPlaybackIdle = false;
    stopBillingInterval();
    stopCountdownInterval();
    clearTimers();
    clearWrapUpTimers();
    safeSend({
      type: "session_natural_end",
      message: reasonText || wrapUpReasonText,
    });
    setTimeout(() => {
      cleanupAll();
      try { clientWs.close(); } catch {}
    }, 450);
  };

  const armWrapUpDeadline = (maxWaitMs = 11_000) => {
    if (wrapUpDeadlineTimer || clientClosed || wrapUpStage === "closed") return;
    wrapUpDeadlineTimer = setTimeout(() => {
      wrapUpDeadlineTimer = null;
      if (!clientClosed && wrapUpStage !== "closed") {
        finishNaturalConversationAndClose(wrapUpReasonText);
      }
    }, maxWaitMs);
  };

  const startCountdownInterval = () => {
    stopCountdownInterval();
    if (clientClosed) return;
    emitCountdownSync();
    countdownInterval = setInterval(() => {
      if (clientClosed || isPaused || isUserMicOpen || wrapUpStage === "closed") return;
      if (remainingEndSeconds > 0) {
        remainingEndSeconds -= 1;
      }
      emitCountdownSync();

      if (remainingEndSeconds <= WRAP_UP_LEAD_SECONDS && wrapUpStage === "none") {
        wrapUpStage = "initiating";
        wrapUpTurnsSpoken = 0;
        wrapUpReasonText = hasUserInteracted
          ? "AI ทั้งสองคนกล่าวลาและจบบทสนทนาอัตโนมัติเรียบร้อยแล้วครับ (ไม่ได้เปิดไมค์ครบ 5 นาที)"
          : "AI ทั้งสองคนกล่าวลาและจบบทสนทนาอย่างเป็นธรรมชาติครบ 10 นาทีเรียบร้อยแล้วครับ";
        safeSend({
          type: "wrap_up_started",
          message: hasUserInteracted
            ? "ไม่มีการเปิดไมค์ใกล้ครบ 5 นาทีแล้ว AI กำลังค่อยๆ ปิดบทสนทนาอย่างเป็นธรรมชาติ (เปิดไมค์เพื่อคุยต่อได้ทันที)"
            : "ใกล้ครบ 10 นาทีแล้ว AI กำลังค่อยๆ สรุปและบอกลาอย่างเป็นธรรมชาติ (เปิดไมค์เพื่อคุยต่อได้ทันที)",
        });
      }

      if (remainingEndSeconds <= 0 && !hardEndTimer) {
        // Guaranteed safety hard-end (independent of clearTimers) within 15s after hitting 00:00
        hardEndTimer = setTimeout(() => {
          finishNaturalConversationAndClose(wrapUpReasonText);
        }, 15_000);
      }
    }, 1000);
  };

  const resetUserInteractionTimer = (markInteracted = true) => {
    if (markInteracted) hasUserInteracted = true;
    remainingEndSeconds = hasUserInteracted ? IDLE_AFTER_USER_SECONDS : INITIAL_NO_USER_SECONDS;
    wrapUpStage = "none";
    wrapUpTurnsSpoken = 0;
    consecutiveFarewellTurns = 0;
    clearWrapUpTimers();
    emitCountdownSync();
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
                ? `เครดิตของคุณหมดแล้ว (โหมด BYOK แพ็กเกจปัจจุบันคิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus เพื่อคอลฟรีไม่อั้นครับ`
                : "เครดิตของคุณหมดแล้ว ห้อง AI คุยกันเองจึงสิ้นสุดลง กรุณาเติมเครดิตหรืออัปเกรดแพ็กเกจเพื่อใช้งานต่อครับ",
              charge.subscription
            );
            return;
          }
          recentDuoBillTimestamps.set(billKey, Date.now());
          if (charge.subscription) {
            safeSend({ type: "subscription_update", subscription: charge.subscription });
          }
        })
        .catch((err) => {
          console.error("[Duo Live Metering] Atomic charge error:", err);
        });
    }, activeIntervalMs);
  };

  const startPauseIdleTimer = () => {
    if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
    pauseAutoCloseTimer = setTimeout(() => {
      if (clientClosed || !isPaused) return;
      safeSend({
        type: "status",
        message: "ปิดการเชื่อมต่ออัตโนมัติเนื่องจากหยุดพักไว้นานเกิน 2 นาที",
      });
      cleanupAll();
      try { clientWs.close(); } catch {}
    }, MAX_PAUSED_IDLE_MS);
  };

  const consumeDirectorNotesFor = (side: "A" | "B"): string => {
    const notes: string[] = [];
    if (pendingDirectorNotes.BOTH.length > 0) {
      notes.push(...pendingDirectorNotes.BOTH.splice(0, pendingDirectorNotes.BOTH.length));
    }
    if (pendingDirectorNotes[side].length > 0) {
      notes.push(...pendingDirectorNotes[side].splice(0, pendingDirectorNotes[side].length));
    }
    if (notes.length === 0) return "";
    return `\n\n[SECRET DIRECTOR NOTE (Do NOT mention this note aloud — seamlessly act on it in your reply): ${notes.join(" | ")}]`;
  };

  const fireThaiTranslation = (turnId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    void deps
      .translateToThaiFast(trimmed, scenario.lang)
      .then((textTh) => {
        if (textTh && !clientClosed) {
          safeSend({ type: "subtitle_th", turnId, textTh });
        }
      })
      .catch(() => {});
  };

  // Silent Live session recycle between turns: prevents Gemini Live outputAudioTranscription from lagging/stalling on long calls!
  const refreshSideSessionSilently = async (side: "A" | "B"): Promise<boolean> => {
    if (clientClosed || wrapUpStage === "closed") return false;
    const isAlready = side === "A" ? reconnectingA : reconnectingB;
    if (isAlready) return false;
    if (side === "A") reconnectingA = true;
    else reconnectingB = true;

    try {
      const oldSess = side === "A" ? sessionA : sessionB;
      const oldClosed = side === "A" ? sessionAClosed : sessionBClosed;
      if (oldSess && !oldClosed) {
        if (side === "A") {
          intentionallyClosingA = true;
          sessionAClosed = true;
        } else {
          intentionallyClosingB = true;
          sessionBClosed = true;
        }
        try { oldSess.close(); } catch {}
      }

      const freshSession = await connectOneLiveSession(side);
      if (side === "A") intentionallyClosingA = false;
      else intentionallyClosingB = false;

      if (clientClosed || !freshSession) {
        try { freshSession?.close(); } catch {}
        if (side === "A") reconnectingA = false;
        else reconnectingB = false;
        return false;
      }

      if (side === "A") {
        sessionA = freshSession;
        sessionAClosed = false;
        turnCountA = 0;
        needsRecycleA = false;
        syncedDocVersionA = 0;
        reconnectingA = false;
      } else {
        sessionB = freshSession;
        sessionBClosed = false;
        turnCountB = 0;
        needsRecycleB = false;
        syncedDocVersionB = 0;
        reconnectingB = false;
      }

      const memorySnippet = recentDialogue
        .slice(-14)
        .map((m) => `${m.speaker}: ${m.text}`)
        .join("\n");
      if (memorySnippet) {
        appendPendingContext(
          side,
          `[SEAMLESS CONTINUATION MEMORY — DO NOT RE-GREET OR MENTION RECONNECT]\nRecent dialogue so far:\n${memorySnippet}`
        );
      }
      return true;
    } catch (err: any) {
      if (side === "A") {
        intentionallyClosingA = false;
        reconnectingA = false;
      } else {
        intentionallyClosingB = false;
        reconnectingB = false;
      }
      console.warn(`[Duo Live] Silent session recycle failed for ${side}:`, err?.message || err);
      return false;
    }
  };

  // STRICT Single-Speaker Trigger: ONLY ONE AI session is triggered at a time!
  const startAuthorizedSpeakerTurn = (
    targetSide: "A" | "B",
    incomingText: string,
    fromLabel: string,
    customFullPrompt?: string
  ) => {
    if (clientClosed || wrapUpStage === "closed") return;

    // HARD STOP GUARD: Once final goodbye has been spoken (or 2 wrap-up turns reached), NEVER start another AI turn!
    if (wrapUpStage === "done" || wrapUpTurnsSpoken >= 2) {
      finishNaturalConversationAndClose(wrapUpReasonText);
      return;
    }

    if (isPaused || isUserMicOpen) {
      nextTurnPending = { side: targetSide, incomingText, fromLabel };
      return;
    }

    // Proactive long-session & transcription-health recycle cleanly between turns
    const sideTurns = targetSide === "A" ? turnCountA : turnCountB;
    const sideNeedsRecycle = targetSide === "A" ? needsRecycleA : needsRecycleB;
    if (
      (sideTurns >= MAX_TURNS_BEFORE_RECYCLE || sideNeedsRecycle) &&
      wrapUpStage === "none"
    ) {
      clearTimers();
      turnEpoch += 1;
      const recycleEpoch = turnEpoch;
      authorizedSpeaker = targetSide;
      activeTurnEpoch = recycleEpoch;
      activeTurnId = null;
      activeTurnModelDone = false;
      waitingForPlaybackIdle = false;
      void (async () => {
        await refreshSideSessionSilently(targetSide);
        if (clientClosed || (wrapUpStage as string) === "closed") return;
        if (activeTurnEpoch !== recycleEpoch) return;
        if (isPaused || isUserMicOpen) {
          nextTurnPending = { side: targetSide, incomingText, fromLabel };
          return;
        }
        startAuthorizedSpeakerTurn(targetSide, incomingText, fromLabel, customFullPrompt);
      })();
      return;
    }

    const targetSession = targetSide === "A" ? sessionA : sessionB;
    const isClosed = targetSide === "A" ? sessionAClosed : sessionBClosed;
    if (!targetSession || isClosed || !targetSession.sendClientContent) {
      nextTurnPending = { side: targetSide, incomingText, fromLabel };
      return;
    }

    clearTimers();

    turnSeq += 1;
    turnEpoch += 1;
    const turnId = `duo_${wsSessionNonce}_${targetSide}_${turnSeq}`;
    const myEpoch = turnEpoch;

    authorizedSpeaker = targetSide;
    activeTurnId = turnId;
    activeTurnEpoch = myEpoch;
    activeTurnText = "";
    activeTurnTextFromOutTrans = false;
    activeTurnHasOutput = false;
    activeTurnAudioBytes = 0;
    activeTurnFirstAudioAt = 0;
    activeTurnModelDone = false;
    waitingForPlaybackIdle = false;
    playbackIdleReceivedEpoch = 0;
    nextTurnPending = null;

    const speakerName = targetSide === "A" ? scenario.speakerA.name : scenario.speakerB.name;
    safeSend({
      type: "turn_start",
      speaker: targetSide,
      speakerName,
      turnId,
      epoch: myEpoch,
    });

    const directorSuffix = consumeDirectorNotesFor(targetSide);
    let wrapUpSuffix = "";
    if (wrapUpStage === "initiating") {
      wrapUpStage = "final_goodbye";
      wrapUpTurnsSpoken += 1;
      wrapUpSuffix =
        "\n\n[NATURAL WRAP-UP: It is time to wrap up this conversation warmly and naturally! React briefly to the last line, mention you have to head out or finish up, and give a warm closing line so your partner can say one quick final goodbye.]";
    } else if (wrapUpStage === "final_goodbye") {
      wrapUpStage = "done";
      wrapUpTurnsSpoken += 1;
      wrapUpSuffix =
        "\n\n[FINAL GOODBYE: Give a warm, natural 1-sentence goodbye closing this scene cleanly — do NOT ask a new question or start a new topic!]";
      // Independent deadline timer guarantees hangup even if model/audio stalls
      armWrapUpDeadline(14_000);
    }

    const promptText =
      customFullPrompt ||
      `${fromLabel} just said:\n"${incomingText}"\n\nRespond naturally in 1-3 short spoken sentences staying strictly in character and on topic.${directorSuffix}${wrapUpSuffix}`;

    const consolidatedParts = buildConsolidatedTurnParts(targetSide, promptText);

    // Watchdog: if model stays completely silent for 9s, recycle that side cleanly and hand off
    responseWatchdogTimer = setTimeout(() => {
      if (clientClosed || isPaused || isUserMicOpen || wrapUpStage === "closed") return;
      if (activeTurnEpoch !== myEpoch || activeTurnHasOutput) return;
      console.warn(`[Duo Live] Watchdog triggered for speaker ${targetSide} (no output in 9s)`);
      if (targetSide === "A") needsRecycleA = true;
      else needsRecycleB = true;
      if (wrapUpStage === "done" || wrapUpStage === "final_goodbye" || wrapUpTurnsSpoken >= 2) {
        finishNaturalConversationAndClose(wrapUpReasonText);
        return;
      }
      const oppositeSide: "A" | "B" = targetSide === "A" ? "B" : "A";
      startAuthorizedSpeakerTurn(
        oppositeSide,
        recentDialogue[recentDialogue.length - 1]?.text || scenario.topic,
        speakerName
      );
    }, 9_000);

    try {
      targetSession.sendClientContent({
        turns: [{ role: "user", parts: consolidatedParts }],
        turnComplete: true,
      });
    } catch (err) {
      console.error(`[Duo Live] Failed triggering speaker ${targetSide}:`, err);
      if (targetSide === "A") needsRecycleA = true;
      else needsRecycleB = true;
    }
  };

  const advanceAfterPlaybackComplete = () => {
    if (playbackSafetyTimer) {
      clearTimeout(playbackSafetyTimer);
      playbackSafetyTimer = null;
    }
    if (clientClosed || isPaused || isUserMicOpen || wrapUpStage === "closed") return;

    waitingForPlaybackIdle = false;

    // If the final goodbye just finished playing (or 2 farewell turns completed), close the call automatically!
    if (wrapUpStage === "done" || wrapUpTurnsSpoken >= 2) {
      finishNaturalConversationAndClose(wrapUpReasonText);
      return;
    }

    if (nextTurnPending) {
      const pending = nextTurnPending;
      nextTurnPending = null;
      startAuthorizedSpeakerTurn(pending.side, pending.incomingText, pending.fromLabel);
    }
  };

  const buildCallbacksFor = (side: "A" | "B") => ({
    onmessage: (message: LiveServerMessage) => {
      if (clientClosed) return;
      const serverContent = (message as any).serverContent;
      if (!serverContent) return;

      // STRICT MIC GATE: While user's mic is OPEN, ONLY capture inputTranscription & DROP 100% of AI audio/output!
      if (isUserMicOpen) {
        const inTrans = serverContent?.inputTranscription?.text;
        if (typeof inTrans === "string" && inTrans.trim() && side === micCaptureTargetSide) {
          currentUserTranscript = mergeTranscriptPiece(currentUserTranscript, inTrans);
          if (!currentUserTurnId) {
            turnSeq += 1;
            currentUserTurnId = `duo_${wsSessionNonce}_USER_${turnSeq}`;
          }
          safeSend({
            type: "transcript_chunk",
            speaker: "USER",
            speakerName: "คุณ",
            turnId: currentUserTurnId,
            text: currentUserTranscript,
            replace: true,
          });
        }
        return;
      }

      const speakerName = side === "A" ? scenario.speakerA.name : scenario.speakerB.name;
      const outTrans = serverContent?.outputTranscription?.text;

      // Late outputTranscription catch-all for a turn that JUST completed within the last 3s!
      if (
        typeof outTrans === "string" &&
        outTrans.trim() &&
        (!activeTurnId || side !== authorizedSpeaker) &&
        lastFinalizedTurn &&
        lastFinalizedTurn.side === side &&
        Date.now() - lastFinalizedTurn.at < 3500
      ) {
        lastFinalizedTurn.text = mergeTranscriptPiece(lastFinalizedTurn.text, outTrans);
        safeSend({
          type: "transcript_final",
          speaker: side,
          speakerName: lastFinalizedTurn.speakerName,
          turnId: lastFinalizedTurn.turnId,
          epoch: lastFinalizedTurn.epoch,
          text: lastFinalizedTurn.text,
        });
        fireThaiTranslation(lastFinalizedTurn.turnId, lastFinalizedTurn.text);
        return;
      }

      // STRICT SINGLE-SPEAKER LOCK:
      // Allow late outputTranscription chunks while waitingForPlaybackIdle so trailing spoken words never drop!
      if (side !== authorizedSpeaker || !activeTurnId || isPaused) {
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
            // Clear early playbackIdle flag if fresh audio chunks are still arriving
            if (playbackIdleReceivedEpoch === activeTurnEpoch) {
              playbackIdleReceivedEpoch = 0;
            }
            if (responseWatchdogTimer) {
              clearTimeout(responseWatchdogTimer);
              responseWatchdogTimer = null;
            }
            safeSend({
              type: "audio",
              speaker: side,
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
              speaker: side,
              speakerName,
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
          speaker: side,
          speakerName,
          turnId: activeTurnId,
          epoch: activeTurnEpoch,
          text: activeTurnText,
          replace: true,
        });
        if (isLateTranscriptWindow) {
          lastFinalizedTurn = {
            side,
            speakerName,
            turnId: activeTurnId,
            epoch: activeTurnEpoch,
            text: activeTurnText,
            at: Date.now(),
          };
          fireThaiTranslation(activeTurnId, activeTurnText);
        }
      }

      if (serverContent?.turnComplete && activeTurnId && !activeTurnModelDone) {
        activeTurnModelDone = true;
        if (side === "A") turnCountA += 1;
        else turnCountB += 1;

        const expectedEpoch = activeTurnEpoch;
        const finishedTurnId = activeTurnId;
        lastSpeakerSide = side;

        const finalizeAndRecord = () => {
          if (clientClosed || activeTurnEpoch !== expectedEpoch) return;
          const finishedText = activeTurnText.trim();

          // Transcription-Stall Auto-Heal: if Live emitted real audio yet 0 text arrived, recycle this side next turn!
          if (activeTurnAudioBytes > 0 && !finishedText) {
            console.warn(`[Duo Live] Speaker ${side} emitted audio without outputTranscription; scheduling silent recycle.`);
            if (side === "A") needsRecycleA = true;
            else needsRecycleB = true;
          }

          safeSend({
            type: "transcript_final",
            speaker: side,
            speakerName,
            turnId: finishedTurnId,
            epoch: expectedEpoch,
            text: finishedText,
          });

          if (finishedText) {
            lastFinalizedTurn = {
              side,
              speakerName,
              turnId: finishedTurnId,
              epoch: expectedEpoch,
              text: finishedText,
              at: Date.now(),
            };
            pushDialogueMemory(speakerName, finishedText);
            fireThaiTranslation(finishedTurnId, finishedText);

            if (nextTurnPending && nextTurnPending.side !== side) {
              nextTurnPending.incomingText = finishedText;
            }

            // Bilingual Farewell-Loop Detector: catches natural early goodbyes so AIs NEVER bounce goodbyes endlessly!
            if (isFarewellUtterance(finishedText)) {
              consecutiveFarewellTurns += 1;
              if (wrapUpStage === "none" && consecutiveFarewellTurns === 1) {
                wrapUpStage = "final_goodbye";
                wrapUpTurnsSpoken = 1;
                wrapUpReasonText =
                  "AI ทั้งสองคนกล่าวลาและจบบทสนทนาอย่างเป็นธรรมชาติเรียบร้อยแล้วครับ";
                emitCountdownSync();
                safeSend({
                  type: "wrap_up_started",
                  message: "AI กำลังกล่าวลาปิดบทสนทนาอย่างเป็นธรรมชาติ และจะตัดสายจบให้อัตโนมัติ...",
                });
              } else if (consecutiveFarewellTurns >= 2) {
                wrapUpStage = "done";
                wrapUpTurnsSpoken = Math.max(wrapUpTurnsSpoken, 2);
                nextTurnPending = null;
              }
            } else if (wrapUpStage === "none") {
              consecutiveFarewellTurns = 0;
            }
          }
        };

        // Wait a tiny 240ms flush window so trailing outputTranscription words land cleanly before finalizing!
        if (lateTranscriptFlushTimer) clearTimeout(lateTranscriptFlushTimer);
        lateTranscriptFlushTimer = setTimeout(finalizeAndRecord, 240);

        // If wrap-up is DONE (both sides already said goodbye), DO NOT queue another speaker turn!
        if (wrapUpStage === "done" || wrapUpTurnsSpoken >= 2) {
          nextTurnPending = null;
          waitingForPlaybackIdle = true;
          armWrapUpDeadline(9_500);
          if (playbackSafetyTimer) clearTimeout(playbackSafetyTimer);
          const totalAudioMs = Math.round((activeTurnAudioBytes / 48_000) * 1000);
          const elapsedAudioMs =
            activeTurnFirstAudioAt > 0 ? Math.max(0, Date.now() - activeTurnFirstAudioAt) : 0;
          const remainingAudioMs = Math.max(0, totalAudioMs - elapsedAudioMs);
          const endSafetyMs =
            playbackIdleReceivedEpoch === expectedEpoch
              ? 350
              : activeTurnAudioBytes > 0
              ? Math.min(Math.max(2000, remainingAudioMs + 3500), 14_000)
              : 700;
          playbackSafetyTimer = setTimeout(() => {
            if (!clientClosed && !isPaused && !isUserMicOpen && activeTurnEpoch === expectedEpoch && waitingForPlaybackIdle) {
              advanceAfterPlaybackComplete();
            }
          }, endSafetyMs);
          return;
        }

        // Queue opposite speaker STRICTLY AFTER browser finishes playing this turn's audio!
        const oppositeSide: "A" | "B" = side === "A" ? "B" : "A";
        const fallbackLine =
          activeTurnText.trim() ||
          (scenario.lang === "CN" ? "（点头微笑，等你继续说）" : "(smiles warmly, waiting for your reply)");

        nextTurnPending = {
          side: oppositeSide,
          incomingText: fallbackLine,
          fromLabel: speakerName,
        };
        waitingForPlaybackIdle = true;

        // If client ALREADY reported playback_idle before turnComplete arrived, advance promptly after flush!
        const totalAudioMs = Math.round((activeTurnAudioBytes / 48_000) * 1000);
        const elapsedAudioMs =
          activeTurnFirstAudioAt > 0 ? Math.max(0, Date.now() - activeTurnFirstAudioAt) : 0;
        const remainingAudioMs = Math.max(0, totalAudioMs - elapsedAudioMs);
        const safetyMs =
          playbackIdleReceivedEpoch === expectedEpoch
            ? 350
            : activeTurnAudioBytes > 0
            ? Math.min(Math.max(3200, remainingAudioMs + 5000), 35_000)
            : 1200;

        if (playbackSafetyTimer) clearTimeout(playbackSafetyTimer);
        playbackSafetyTimer = setTimeout(() => {
          if (!clientClosed && !isPaused && !isUserMicOpen && activeTurnEpoch === expectedEpoch && waitingForPlaybackIdle) {
            advanceAfterPlaybackComplete();
          }
        }, safetyMs);
      }
    },
    onclose: (ev: any) => {
      if (side === "A") {
        sessionAClosed = true;
        if (intentionallyClosingA) {
          intentionallyClosingA = false;
          return;
        }
      } else {
        sessionBClosed = true;
        if (intentionallyClosingB) {
          intentionallyClosingB = false;
          return;
        }
      }
      if (!clientClosed) {
        console.warn(`[Duo Live] Session ${side} closed:`, ev?.code, ev?.reason);
        void attemptReconnectSide(side);
      }
    },
    onerror: (err: any) => {
      if (clientClosed) return;
      const msg = String(err?.message || err || "Unknown error");
      console.error(`[Duo Live] Session ${side} error:`, msg);
      if (deps.isInvalidKeyError(msg)) {
        safeSend({
          type: "error",
          message: "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ",
        });
        cleanupAll();
        try { clientWs.close(); } catch {}
      }
    },
  });

  const broadcastDocumentText = (text: string, fileName: string) => {
    latestDocText = text.trim().slice(0, 28_000);
    latestDocFileName = fileName.trim().slice(0, 120);
    currentDocVersion += 1;
    // Document context is automatically bundled into each speaker's next consolidated turn (no dangling turnComplete: false frames!)
  };

  const broadcastDocumentImage = (
    data: string,
    mimeType: string,
    page = 1,
    totalPages = 1
  ) => {
    latestDocImage = { data: data.slice(0, 6_000_000), mimeType, page, totalPages };
    currentDocVersion += 1;
    // Image context is automatically bundled into each speaker's next consolidated turn (no dangling turnComplete: false frames!)
  };

  const attemptReconnectSide = async (side: "A" | "B") => {
    if (clientClosed || wrapUpStage === "closed") return;
    if (wrapUpStage === "done" || wrapUpTurnsSpoken >= 2) {
      finishNaturalConversationAndClose(wrapUpReasonText);
      return;
    }
    const isAlready = side === "A" ? reconnectingA : reconnectingB;
    const count = side === "A" ? reconnectAttemptsA : reconnectAttemptsB;
    if (isAlready) return;

    const speakerName = side === "A" ? scenario.speakerA.name : scenario.speakerB.name;
    if (count >= MAX_RECONNECTS_PER_SIDE) {
      safeSend({
        type: "error",
        message: `สายเสียงของ ${speakerName} หลุดหลายครั้งเกินกำหนด กรุณากดเริ่มห้องใหม่ครับ`,
      });
      cleanupAll();
      try { clientWs.close(); } catch {}
      return;
    }

    if (side === "A") {
      reconnectingA = true;
      reconnectAttemptsA += 1;
    } else {
      reconnectingB = true;
      reconnectAttemptsB += 1;
    }

    safeSend({
      type: "status",
      message: `กำลังเชื่อมต่อสายเสียงของ ${speakerName} ใหม่อัตโนมัติ (คงบทสนทนาเดิมไว้ครบ)...`,
    });

    try {
      await new Promise((r) => setTimeout(r, 700));
      const stageAfterDelay: string = wrapUpStage;
      if (clientClosed || stageAfterDelay === "closed" || stageAfterDelay === "done") return;
      const freshSession = await connectOneLiveSession(side);
      if (clientClosed || !freshSession) {
        try { freshSession?.close(); } catch {}
        return;
      }

      if (side === "A") {
        sessionA = freshSession;
        sessionAClosed = false;
        turnCountA = 0;
        needsRecycleA = false;
        syncedDocVersionA = 0;
        reconnectingA = false;
      } else {
        sessionB = freshSession;
        sessionBClosed = false;
        turnCountB = 0;
        needsRecycleB = false;
        syncedDocVersionB = 0;
        reconnectingB = false;
      }

      const memorySnippet = recentDialogue
        .slice(-14)
        .map((m) => `${m.speaker}: ${m.text}`)
        .join("\n");
      if (memorySnippet) {
        appendPendingContext(
          side,
          `[SEAMLESS RECONNECT MEMORY — DO NOT MENTION ANY DISCONNECT OR RECONNECT]\nHere is what was just discussed:\n${memorySnippet}\nContinue naturally from this exact moment when it is your turn!`
        );
      }

      safeSend({
        type: "status",
        message: `เชื่อมต่อ ${speakerName} กลับมาเรียบร้อยแล้ว สนทนาต่อได้เลยครับ`,
      });

      if (!isPaused && !isUserMicOpen && !clientClosed) {
        const currentStage: string = wrapUpStage;
        if (currentStage === "done" || currentStage === "closed" || wrapUpTurnsSpoken >= 2) {
          finishNaturalConversationAndClose(wrapUpReasonText);
          return;
        }
        if (authorizedSpeaker === side && !activeTurnModelDone) {
          const lastLine = recentDialogue[recentDialogue.length - 1]?.text || scenario.topic;
          const lastFrom =
            recentDialogue[recentDialogue.length - 1]?.speaker ||
            (side === "A" ? scenario.speakerB.name : scenario.speakerA.name);
          startAuthorizedSpeakerTurn(side, lastLine, lastFrom);
        } else if (nextTurnPending?.side === side && !waitingForPlaybackIdle) {
          const pending = nextTurnPending;
          nextTurnPending = null;
          startAuthorizedSpeakerTurn(pending.side, pending.incomingText, pending.fromLabel);
        }
      }
    } catch (err: any) {
      if (side === "A") reconnectingA = false;
      else reconnectingB = false;
      console.error(`[Duo Live] Reconnect ${side} failed:`, err?.message || err);
      safeSend({
        type: "error",
        message: `ไม่สามารถกู้สายเสียงของ ${speakerName} ได้ กรุณากดเริ่มใหม่อีกครั้งครับ`,
      });
      cleanupAll();
      try { clientWs.close(); } catch {}
    }
  };

  const connectOneLiveSession = async (side: "A" | "B") => {
    const speaker = side === "A" ? scenario.speakerA : scenario.speakerB;
    const systemInstruction = buildDuoSystemInstruction(scenario, side);
    const candidates: Array<{ model: string; apiVersion: "v1beta" | "v1alpha" }> = [
      { model: deps.livePrimaryModel, apiVersion: "v1beta" },
      { model: deps.livePrimaryModel, apiVersion: "v1alpha" },
      ...deps.liveFallbackModels.map((m) => ({ model: m, apiVersion: "v1beta" as const })),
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
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: speaker.voiceName } },
            },
          },
          callbacks: buildCallbacksFor(side),
        });
        return sess;
      } catch (err: any) {
        lastErr = err;
        if (deps.isInvalidKeyError(err)) throw err;
        if (deps.isQuotaOrRateLimitError(err) || deps.isModelNotFoundOrUnsupportedError(err)) {
          continue;
        }
        continue;
      }
    }
    throw lastErr || new Error("ไม่สามารถเชื่อมต่อ Gemini Live API ได้");
  };

  // 5. Connect Session A and Session B in parallel!
  try {
    safeSend({ type: "status", message: "กำลังเชิญ AI ทั้ง 2 ตัวเข้าห้องสนทนาสด..." });
    const [connectedA, connectedB] = await Promise.all([
      connectOneLiveSession("A"),
      connectOneLiveSession("B"),
    ]);

    if (clientClosed || clientWs.readyState !== 1 || !connectedA || !connectedB) {
      await refundInitialIfUncommitted();
      try { connectedA?.close(); } catch {}
      try { connectedB?.close(); } catch {}
      cleanupAll();
      return;
    }

    sessionA = connectedA;
    sessionB = connectedB;
    initialDeductionCommitted = true;

    if (authFrame.isResume && recentDialogue.length > 0) {
      const memorySnippet = recentDialogue
        .slice(-16)
        .map((m) => `${m.speaker}: ${m.text}`)
        .join("\n");
      const resumeNote = `[SEAMLESS CONTINUATION MEMORY — DO NOT GREET AGAIN OR MENTION ANY RECONNECT]\nHere is your ongoing conversation so far:\n${memorySnippet}\nContinue directly from the very last line without re-introducing yourselves!`;
      appendPendingContext("A", resumeNote);
      appendPendingContext("B", resumeNote);
    }

    safeSend({
      type: "ready",
      scenario,
      creditRatePer30s: isByokSession ? 0 : DUO_BLOCK_COST,
      isByok: isByokSession,
      isResume: authFrame.isResume,
    });

    startBillingInterval();
    startCountdownInterval();

    if (authFrame.isResume && recentDialogue.length > 0) {
      const nextSide: "A" | "B" = lastSpeakerSide === "A" ? "B" : "A";
      const lastEntry = recentDialogue[recentDialogue.length - 1];
      startAuthorizedSpeakerTurn(
        nextSide,
        lastEntry?.text || scenario.topic,
        lastEntry?.speaker || (nextSide === "A" ? scenario.speakerB.name : scenario.speakerA.name)
      );
    } else {
      const docOpeningHint =
        latestDocText || latestDocImage
          ? scenario.lang === "CN"
            ? "听众刚刚分享了一份文档/图片，请自然结合这份材料开始聊天。"
            : "The listener shared a document/image above — naturally bring it into your opening remark."
          : "";

      const openerPrompt =
        scenario.lang === "CN"
          ? `[对话开始] 你是${scenario.speakerA.name}，现在和${scenario.speakerB.name}在一起。主题：${scenario.topic}。${
              scenario.openingContext ? `背景：${scenario.openingContext}。` : ""
            }${docOpeningHint}请用1到2句自然口语立刻开场跟${scenario.speakerB.name}打招呼并引出话题（不要解释规则，直接入戏）。`
          : `[SCENE START] You are ${scenario.speakerA.name} talking with ${scenario.speakerB.name}. Topic: ${scenario.topic}. ${
              scenario.openingContext ? `Context: ${scenario.openingContext}. ` : ""
            }${docOpeningHint} Jump straight into character and open the conversation naturally in 1-2 lively sentences addressed to ${scenario.speakerB.name}.`;

      startAuthorizedSpeakerTurn("A", scenario.topic, "Scene", openerPrompt);
    }
  } catch (err: any) {
    await refundInitialIfUncommitted();
    const rawMsg = String(err?.message || err || "Connection failed");
    let friendly = "ไม่สามารถเชื่อมต่อสาย AI คุยกันเองได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ";
    if (deps.isInvalidKeyError(err)) {
      friendly = isByokSession
        ? "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
        : "ระบบ AI ของเซิร์ฟเวอร์มีปัญหาเรื่อง API Key กรุณาติดต่อผู้ดูแลระบบ";
    } else if (deps.isQuotaOrRateLimitError(err)) {
      friendly = isByokSession
        ? "โควตา Live API ของคีย์ BYOK เต็มชั่วคราว (ใช้ 2 สายพร้อมกัน) กรุณารอสัก 1 นาทีแล้วลองใหม่ครับ"
        : "โควตา AI เต็มชั่วคราว กรุณารอสักครู่แล้วลองใหม่ครับ";
    }
    console.error("[Duo Live init error]:", rawMsg.slice(0, 160));
    safeSend({ type: "error", message: friendly });
    cleanupAll();
    try { clientWs.close(); } catch {}
    return;
  }

  // Helper to dispatch finalized user utterance to BOTH A & B, then trigger one responder!
  const dispatchUserUtteranceToBoth = (userText: string) => {
    const clean = userText.trim().slice(0, 500);
    if (!clean) return;

    const responder: "A" | "B" = lastSpeakerSide === "A" ? "B" : "A";
    const otherSide: "A" | "B" = responder === "A" ? "B" : "A";
    const responderName = responder === "A" ? scenario.speakerA.name : scenario.speakerB.name;

    // Queue user utterance cleanly into the other speaker's next consolidated turn (no dangling turnComplete: false frames!)
    appendPendingContext(
      otherSide,
      `[CONTEXT UPDATE] The human listener just spoke to both of you and said: "${clean}". ${responderName} replied first.`
    );

    startAuthorizedSpeakerTurn(responder, clean, "The human listener");
  };

  // 6. Handle Incoming Client Control & Strict Mic Gate Frames
  clientWs.on("message", (raw: any) => {
    if (clientClosed) return;
    try {
      const msg = JSON.parse(raw.toString());

      // Client finished playing the current authorized speaker's audio!
      if (msg.type === "playback_idle") {
        // Ignore stale playback_idle from older epochs
        if (typeof msg.epoch === "number" && msg.epoch !== activeTurnEpoch) return;
        playbackIdleReceivedEpoch = activeTurnEpoch;
        if (!activeTurnModelDone || !waitingForPlaybackIdle) return;
        const expectedEpoch = activeTurnEpoch;
        // Crisp 260ms natural conversational beat before triggering the next speaker
        setTimeout(() => {
          if (!clientClosed && !isPaused && !isUserMicOpen && activeTurnEpoch === expectedEpoch && waitingForPlaybackIdle) {
            advanceAfterPlaybackComplete();
          }
        }, 260);
        return;
      }

      // Pause / Resume
      if (msg.type === "set_paused") {
        const nextPaused = Boolean(msg.paused);
        if (nextPaused === isPaused) return;
        isPaused = nextPaused;
        if (isPaused) {
          stopBillingInterval();
          clearTimers();
          startPauseIdleTimer();
          safeSend({ type: "paused_state", paused: true });
        } else {
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          safeSend({ type: "paused_state", paused: false });
          if (!isUserMicOpen && nextTurnPending) {
            const pending = nextTurnPending;
            nextTurnPending = null;
            startAuthorizedSpeakerTurn(pending.side, pending.incomingText, pending.fromLabel);
          }
        }
        return;
      }

      // Secret Director Prompt mid-call (detects "สรุปและจบเรื่อง" / wrap-up cues to guarantee clean auto-hangup!)
      if (msg.type === "director_note") {
        const instruction = String(msg.instruction || "").trim().slice(0, 300);
        if (!instruction) return;
        const target: "A" | "B" | "BOTH" =
          msg.target === "A" || msg.target === "B" ? msg.target : "BOTH";
        pendingDirectorNotes[target].push(instruction);
        if (pendingDirectorNotes[target].length > 4) {
          pendingDirectorNotes[target].shift();
        }
        if (isWrapUpDirectorCue(instruction) && wrapUpStage === "none") {
          wrapUpStage = "initiating";
          wrapUpTurnsSpoken = 0;
          wrapUpReasonText = "AI ทั้งสองคนสรุปและจบบทสนทนาตามคำสั่งเรียบร้อยแล้วครับ";
          emitCountdownSync();
          safeSend({
            type: "wrap_up_started",
            message: "AI กำลังสรุปและกล่าวลาปิดบทสนทนาตามคำสั่ง และจะตัดสายจบให้อัตโนมัติ...",
          });
        }
        safeSend({
          type: "director_ack",
          target,
          instruction,
          timestamp: Date.now(),
        });
        return;
      }

      // STRICT MIC GATE OPEN: Silence BOTH AIs immediately & listen ONLY until user closes mic!
      if (msg.type === "user_mic_open" || msg.type === "user_barge_in_start") {
        if (isPaused) {
          isPaused = false;
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          safeSend({ type: "paused_state", paused: false });
        }
        clearTimers();
        // Bump epoch so any in-flight audio from A or B is rejected immediately!
        turnEpoch += 1;
        authorizedSpeaker = null;
        activeTurnId = null;
        activeTurnModelDone = true;
        waitingForPlaybackIdle = false;
        nextTurnPending = null;

        isUserMicOpen = true;
        micCaptureTargetSide = !sessionAClosed ? "A" : "B";
        currentUserTranscript = "";
        turnSeq += 1;
        currentUserTurnId = `duo_${wsSessionNonce}_USER_${turnSeq}`;

        // Opening mic counts as user participation -> switch to unlimited call with 5-min idle timer!
        resetUserInteractionTimer(true);

        safeSend({
          type: "mic_gate_ack",
          open: true,
          epoch: turnEpoch,
          turnId: currentUserTurnId,
        });
        return;
      }

      // 16kHz PCM audio strictly while User Mic Gate is OPEN
      if (msg.audio && isUserMicOpen) {
        const targetSession = micCaptureTargetSide === "A" ? sessionA : sessionB;
        const targetClosed = micCaptureTargetSide === "A" ? sessionAClosed : sessionBClosed;
        if (targetSession && !targetClosed && targetSession.sendRealtimeInput) {
          try {
            targetSession.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
            });
          } catch {}
        }
        return;
      }

      // STRICT MIC GATE CLOSE: Broadcast full user message to BOTH A & B, reset 5-min timer, resume 1-by-1!
      if (msg.type === "user_mic_close" || msg.type === "user_barge_in_end") {
        if (!isUserMicOpen) return;
        isUserMicOpen = false;
        const spokenText = currentUserTranscript.trim();
        const finalizedTurnId = currentUserTurnId;
        const listenedSide = micCaptureTargetSide;
        currentUserTranscript = "";
        currentUserTurnId = null;

        // Mark listening side for silent recycle so raw mic VAD state never desyncs its next spoken turn
        if (listenedSide === "A") needsRecycleA = true;
        else needsRecycleB = true;

        resetUserInteractionTimer(true);
        safeSend({ type: "mic_gate_ack", open: false });

        if (spokenText && finalizedTurnId) {
          safeSend({
            type: "transcript_final",
            speaker: "USER",
            speakerName: "คุณ",
            turnId: finalizedTurnId,
            text: spokenText,
          });
          pushDialogueMemory("Listener", spokenText);
          fireThaiTranslation(finalizedTurnId, spokenText);
          dispatchUserUtteranceToBoth(spokenText);
        } else {
          // User opened & closed mic without speaking -> smoothly resume AI conversation 1-by-1
          const nextSide: "A" | "B" = lastSpeakerSide === "A" ? "B" : "A";
          const lastEntry = recentDialogue[recentDialogue.length - 1];
          startAuthorizedSpeakerTurn(
            nextSide,
            lastEntry?.text || scenario.topic,
            lastEntry?.speaker || (nextSide === "A" ? scenario.speakerB.name : scenario.speakerA.name)
          );
        }
        return;
      }

      // Optional text join (also counts as user interaction -> resets 5-min idle timer!)
      if (msg.type === "user_text_join") {
        const userText = String(msg.text || "").trim().slice(0, 300);
        if (!userText) return;
        if (isPaused) {
          isPaused = false;
          if (pauseAutoCloseTimer) clearTimeout(pauseAutoCloseTimer);
          startBillingInterval();
          safeSend({ type: "paused_state", paused: false });
        }
        clearTimers();
        turnEpoch += 1;
        authorizedSpeaker = null;
        activeTurnId = null;
        activeTurnModelDone = true;
        waitingForPlaybackIdle = false;
        nextTurnPending = null;

        resetUserInteractionTimer(true);

        turnSeq += 1;
        const uTurnId = `duo_${wsSessionNonce}_USER_${turnSeq}`;
        safeSend({
          type: "transcript_final",
          speaker: "USER",
          speakerName: "คุณ",
          turnId: uTurnId,
          text: userText,
        });
        pushDialogueMemory("Listener", userText);
        fireThaiTranslation(uTurnId, userText);
        dispatchUserUtteranceToBoth(userText);
        return;
      }

      // Mid-call Shared Document Text broadcast to BOTH AI speakers
      if (msg.type === "doc_context" && typeof msg.text === "string" && msg.text.trim()) {
        const fileName = typeof msg.fileName === "string" ? msg.fileName.trim().slice(0, 120) : "";
        const fileKey =
          (typeof msg.docId === "string" && msg.docId.trim() ? msg.docId.trim().slice(0, 80) : "") ||
          (fileName ? `fn:${fileName}` : `txt:${crypto.createHash("sha256").update(msg.text.slice(0, 2000)).digest("hex")}`);
        void (async () => {
          const ok = await chargeByokDocUploadOnce(fileKey);
          if (!ok || clientClosed) return;
          broadcastDocumentText(msg.text, fileName);
          safeSend({ type: "doc_ack", kind: "text", fileName: latestDocFileName });
        })();
        return;
      }

      // Mid-call Shared Document / Page Image broadcast to BOTH AI speakers
      if (msg.type === "doc_image" && typeof msg.image === "string" && msg.image.length > 20) {
        const mime =
          typeof msg.mimeType === "string" && msg.mimeType.startsWith("image/")
            ? msg.mimeType
            : "image/jpeg";
        const page = Number(msg.page) || 1;
        const totalPages = Number(msg.totalPages) || 1;
        const fileName = typeof msg.fileName === "string" ? msg.fileName.trim().slice(0, 120) : latestDocFileName;
        const fileKey =
          (typeof msg.docId === "string" && msg.docId.trim() ? msg.docId.trim().slice(0, 80) : "") ||
          (fileName ? `fn:${fileName}` : `img:${crypto.createHash("sha256").update(msg.image).digest("hex")}`);
        void (async () => {
          const ok = await chargeByokDocUploadOnce(fileKey);
          if (!ok || clientClosed) return;
          broadcastDocumentImage(msg.image, mime, page, totalPages);
          safeSend({ type: "doc_ack", kind: "image", page, totalPages });
        })();
        return;
      }
    } catch (e) {
      console.error("[Duo Live] Client message parse error:", e);
    }
  });

  clientWs.on("close", () => {
    cleanupAll();
  });

  clientWs.on("error", () => {
    cleanupAll();
  });
}
