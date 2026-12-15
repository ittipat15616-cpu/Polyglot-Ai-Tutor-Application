import { GoogleGenAI, LiveServerMessage, Modality } from "@google/genai";
import type { ServerByokLivePolicy } from "./billingService";

export type GroupTeacherSlotId = "T1" | "T2" | "T3";
export type GroupTeachLang = "TH" | "EN" | "CN";
export type GroupDepthLevel = "easy" | "standard" | "deep";
export type GroupVoiceName = "Charon" | "Kore" | "Puck" | "Zephyr" | "Fenrir";

export interface GroupTeacherConfig {
  id: GroupTeacherSlotId;
  name: string;
  roleKey: string;
  roleLabelTh: string;
  roleInstruction: string;
  voiceName: GroupVoiceName;
}

export interface GroupClassroomConfig {
  teachLang: GroupTeachLang;
  depthLevel: GroupDepthLevel;
  subjectTitle: string;
  customGoal: string;
  teacherCount: 1 | 2 | 3;
  teachers: GroupTeacherConfig[];
}

export interface GroupClassroomHostDocPage {
  fileName: string;
  pageNumber: number;
  totalPages: number;
  pageText: string;
  pageImageBase64?: string;
  mimeType?: string;
  version: number;
}

export interface GroupClassroomLiveDeps {
  db: any;
  createLiveClientFromKey: (apiKey: string, apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getOrInitializeUserSubscription: (db: any, user: any) => Promise<any>;
  getServerByokLiveRates: (
    tier: any,
    isRegularAdmin?: boolean,
    lifetimeByokUnlimited?: boolean
  ) => ServerByokLivePolicy;
  deductServerCreditsAtomic: (db: any, user: any, cost: number) => Promise<any>;
  refundServerCreditsAtomic: (
    db: any,
    uid: string,
    fromDaily: number,
    fromPurchased: number
  ) => Promise<any>;
  isInvalidKeyError: (err: any) => boolean;
  livePrimaryModel: string;
  liveFallbackModels: readonly string[];
}

export interface GroupClassroomEngineCallbacks {
  broadcast: (payload: Record<string, any>) => void;
  sendToHost: (payload: Record<string, any>) => void;
  onStateChanged: () => void;
  onTranscriptFinal: (entry: {
    speakerId: string;
    speakerName: string;
    roleTag?: string;
    text: string;
  }) => void;
}

export interface GroupClassroomLiveSnapshot {
  isRunning: boolean;
  isConnecting: boolean;
  isPaused: boolean;
  activeSpeakerId: GroupTeacherSlotId | null;
  activeSpeakerName: string | null;
  activeQuestionerPeerId: string | null;
  activeQuestionerName: string | null;
  allowStudentQuestions: boolean;
  billingLabel: string;
  hostUid: string;
  startedAt: number | null;
  statusMessage: string | null;
  currentStepIndex: number;
  pageCompleted: boolean;
}

const VALID_VOICES: GroupVoiceName[] = ["Charon", "Kore", "Puck", "Zephyr", "Fenrir"];
const VALID_VOICE_SET = new Set<string>(VALID_VOICES);

function pickDistinctVoice(
  preferred: any,
  used: Set<GroupVoiceName>,
  fallback: GroupVoiceName
): GroupVoiceName {
  if (
    typeof preferred === "string" &&
    VALID_VOICE_SET.has(preferred) &&
    !used.has(preferred as GroupVoiceName)
  ) {
    used.add(preferred as GroupVoiceName);
    return preferred as GroupVoiceName;
  }
  const next = VALID_VOICES.find((v) => !used.has(v)) || fallback;
  used.add(next);
  return next;
}

export function sanitizeGroupClassroomConfig(raw: any): GroupClassroomConfig {
  const teachLang: GroupTeachLang =
    raw?.teachLang === "EN" || raw?.teachLang === "CN" ? raw.teachLang : "TH";
  const depthLevel: GroupDepthLevel =
    raw?.depthLevel === "easy" || raw?.depthLevel === "deep" ? raw.depthLevel : "standard";
  const rawCount = Number(raw?.teacherCount ?? raw?.aiTeacherCount);
  const teacherCount: 1 | 2 | 3 = rawCount === 1 ? 1 : rawCount === 3 ? 3 : 2;

  const subjectTitle = String(raw?.subjectTitle || raw?.title || "ห้องเรียนกลุ่มอาจารย์ AI")
    .trim()
    .slice(0, 140);
  const customGoal = String(raw?.customGoal || "").trim().slice(0, 320);

  const rawTeachers: any[] = Array.isArray(raw?.teachers) ? raw.teachers : [];
  const defaultNames: Record<GroupTeacherSlotId, string> = {
    T1: "อ.ภาคิน (อาจารย์หลัก)",
    T2: "อ.แพรวา (ผู้ช่วยสรุป)",
    T3: "อ.นนท์ (ผู้ช่วยต่อยอด)",
  };
  const defaultRoleLabels: Record<GroupTeacherSlotId, string> = {
    T1: "ผู้สอนหลัก",
    T2: "สรุป & คีย์เวิร์ด",
    T3: "ต่อยอด & เคสจริง",
  };
  const defaultInstructions: Record<GroupTeacherSlotId, string> = {
    T1: "Teach the core concept of the Host's CURRENT slide/page clearly and thoroughly without repeating yourself or summarizing your own words.",
    T2: "Do NOT repeat the lead lecturer's explanation. Add ONLY the 2–3 sharpest exam keywords, formulas, or pitfalls from the Host's current page in 2–3 complete sentences.",
    T3: "Do NOT repeat definitions or keywords already covered. Give ONLY 1 vivid real-world example or practical application of the Host's current page in 2–3 complete sentences.",
  };
  const defaultVoices: Record<GroupTeacherSlotId, GroupVoiceName> = {
    T1: "Charon",
    T2: "Kore",
    T3: "Puck",
  };

  const slotIds: GroupTeacherSlotId[] =
    teacherCount === 1 ? ["T1"] : teacherCount === 2 ? ["T1", "T2"] : ["T1", "T2", "T3"];
  const usedVoices = new Set<GroupVoiceName>();

  const teachers: GroupTeacherConfig[] = slotIds.map((slotId, idx) => {
    const src = rawTeachers.find((t) => t?.id === slotId) || rawTeachers[idx] || {};
    return {
      id: slotId,
      name: String(src?.name || defaultNames[slotId]).trim().slice(0, 60),
      roleKey: String(
        src?.roleKey ||
          (idx === 0
            ? "lead_lecturer"
            : idx === 1
            ? "summarizer_keywords"
            : "deep_dive_examples")
      ).slice(0, 40),
      roleLabelTh: String(src?.roleLabelTh || defaultRoleLabels[slotId]).trim().slice(0, 40),
      roleInstruction: String(src?.roleInstruction || defaultInstructions[slotId])
        .trim()
        .slice(0, 400),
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

function buildGroupTeacherSystemInstruction(
  config: GroupClassroomConfig,
  teacher: GroupTeacherConfig
): string {
  const langRule =
    config.teachLang === "TH"
      ? "TEACHING LANGUAGE (STRICT): Teach primarily in clear, natural, warm Thai (ภาษาไทย) like a top live online tutor. Keep English/Chinese/scientific technical terms & formulas intact while explaining them."
      : config.teachLang === "CN"
      ? "TEACHING LANGUAGE (STRICT): Teach in natural, articulate Mandarin Chinese (简体中文)."
      : "TEACHING LANGUAGE (STRICT): Teach in clear, natural, articulate English like an engaging live online professor.";

  const depthRule =
    config.depthLevel === "easy"
      ? "TEACHING DEPTH: Beginner-friendly & crystal clear with simple everyday analogies."
      : config.depthLevel === "deep"
      ? "TEACHING DEPTH: Rigorous & exam-ready — cover exact mechanisms, edge cases, and formulas thoroughly."
      : "TEACHING DEPTH: Balanced & structured — explain core ideas clearly with sharp exam takeaways.";

  const roster = config.teachers
    .map((t) => `- ${t.id} ${t.name} (${t.roleLabelTh}): ${t.roleInstruction}`)
    .join("\n");

  return `[LIVE GROUP ONLINE AI CLASSROOM — ${config.teacherCount} TEACHER${config.teacherCount > 1 ? "S" : ""}]
You are ${teacher.name} (Role: ${teacher.roleLabelTh}), teaching a LIVE GROUP CLASS of multiple students together.
Subject: ${config.subjectTitle}
${config.customGoal ? `Class Goal: ${config.customGoal}` : ""}

${langRule}
${depthRule}

TEACHING TEAM ROSTER:
${roster}

YOUR STRICT NON-OVERLAP ROLE CONTRACT:
${teacher.roleInstruction}

CRITICAL GROUP CLASSROOM RULES:
1. HOST-PAGE-ONLY ANCHORING (STRICT): You can ONLY see and teach the document page currently opened by the class HOST. Other students may freely scroll to different pages on their own devices — NEVER get confused by that; ALWAYS ground your teaching and Q&A answers on the HOST'S current page provided in the prompt/image.
2. COMPLETE SENTENCES ONLY (STRICT): Always finish every sentence cleanly with a complete closing thought before ending your turn. NEVER stop mid-sentence or leave a thought hanging. Keep each turn focused and natural (Lead: 3–4 complete spoken sentences; Co-Teacher: 2–3 complete spoken sentences).
3. ZERO REPETITION: NEVER repeat or re-narrate what another teacher just explained, and NEVER summarize your own words right after saying them.
4. ONE SPEAKER AT A TIME: Speak ONLY when prompted for your turn or when answering a student's question.
5. ADDRESS THE GROUP NATURALLY: Greet the class warmly ("ทุกคน", "น้องๆ") and when a specific student asks a question, acknowledge their nickname warmly while explaining so the whole class benefits.
6. NEVER read bracketed system tags aloud, NEVER announce slot IDs (T1/T2/T3), and NEVER mention being an AI or technical reconnects.`;
}

function mergeTranscriptPiece(
  existing: string,
  incomingRaw: string,
  teachLang: GroupTeachLang
): string {
  const incoming = incomingRaw.replace(/\r/g, "");
  const trimmedIncoming = incoming.trim();
  if (!trimmedIncoming) return existing;
  if (!existing) return trimmedIncoming;
  if (trimmedIncoming.startsWith(existing)) return trimmedIncoming;
  if (existing.endsWith(trimmedIncoming)) return existing;
  if (teachLang === "EN") {
    const needsSpace =
      !/[\s(\["'/-]$/.test(existing) && !/^[\s.,!?;:)\]"'-]/.test(incoming);
    return needsSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
  }
  const startsWithSpace = /^\s/.test(incoming);
  return startsWithSpace ? `${existing} ${trimmedIncoming}` : `${existing}${trimmedIncoming}`;
}

export class GroupClassroomLiveEngine {
  private readonly roomCode: string;
  private readonly config: GroupClassroomConfig;
  private readonly deps: GroupClassroomLiveDeps;
  private readonly callbacks: GroupClassroomEngineCallbacks;
  private readonly hostUser: { uid: string; email?: string; emailVerified?: boolean; name?: string };
  private readonly byokKey: string | null;

  private readonly sessions = new Map<GroupTeacherSlotId, any>();
  private readonly sessionClosed = new Map<GroupTeacherSlotId, boolean>();
  private readonly sessionReconnecting = new Map<GroupTeacherSlotId, Promise<any | null>>();
  private readonly teacherSyncedDocVersion = new Map<GroupTeacherSlotId, number>();
  private readonly teacherById = new Map<GroupTeacherSlotId, GroupTeacherConfig>();
  private readonly teacherIds: GroupTeacherSlotId[];

  private stopped = false;
  private isConnecting = false;
  private isRunning = false;
  private isPaused = false;
  private allowStudentQuestions = true;
  private startedAt: number | null = null;
  private billingLabel = "";
  private statusMessage: string | null = null;

  // Host-ONLY Document Context
  private hostDocPage: GroupClassroomHostDocPage | null = null;
  private recentTurns: Array<{ speaker: string; text: string }> = [];
  private currentPageSummaryByTeacher: Partial<Record<GroupTeacherSlotId, string>> = {};

  // Turn orchestration & Self-Healing State
  private turnSeq = 0;
  private turnEpoch = 0;
  private authorizedTeacher: GroupTeacherSlotId | null = null;
  private activeTurnId: string | null = null;
  private activeTurnEpoch = 0;
  private activeTurnText = "";
  private activeTurnAudioBytes = 0;
  private activeTurnFirstAudioAt = 0;
  private activeTurnModelDone = false;
  private activeTurnKind: "page_step" | "qa" = "page_step";
  private activeTurnPrompt = "";
  private activeTurnRetryCount = 0;
  private currentPageStepIndex = 0;
  private pageCompleted = false;

  private stepAdvanceTimer: NodeJS.Timeout | null = null;
  private responseWatchdogTimer: NodeJS.Timeout | null = null;
  private midTurnStallTimer: NodeJS.Timeout | null = null;
  private lateTranscriptTimer: NodeJS.Timeout | null = null;
  private qaKickstartTimer: NodeJS.Timeout | null = null;
  private sessionHealthInterval: NodeJS.Timeout | null = null;

  // Single active questioner mic gate (Race-Free Q&A)
  private activeQuestionerPeerId: string | null = null;
  private activeQuestionerName: string | null = null;
  private activeQuestionerTeacherId: GroupTeacherSlotId = "T1";
  private questionMicHadAudio = false;
  private questionMicTranscript = "";
  private pendingQuestionAudioChunks: string[] = [];

  // Host billing
  private billingInterval: NodeJS.Timeout | null = null;
  private billingChain: Promise<void> = Promise.resolve();
  private initialDeductionCommitted = false;
  private initialDeductionInfo: {
    deductedFromDaily: number;
    deductedFromPurchased: number;
  } | null = null;
  private needsCallBilling = false;
  private activeBlockCost = 1;
  private activeIntervalMs = 30_000;
  private byokIntervalMin = 2;

  constructor(opts: {
    roomCode: string;
    config: GroupClassroomConfig;
    hostUser: { uid: string; email?: string; emailVerified?: boolean; name?: string };
    byokKey?: string | null;
    initialHostDocPage?: GroupClassroomHostDocPage | null;
    deps: GroupClassroomLiveDeps;
    callbacks: GroupClassroomEngineCallbacks;
  }) {
    this.roomCode = opts.roomCode;
    this.config = opts.config;
    this.hostUser = opts.hostUser;
    this.byokKey =
      typeof opts.byokKey === "string" && opts.byokKey.trim().length > 15
        ? opts.byokKey.trim()
        : null;
    this.hostDocPage = opts.initialHostDocPage || null;
    this.deps = opts.deps;
    this.callbacks = opts.callbacks;
    this.teacherIds = this.config.teachers.map((t) => t.id);
    for (const t of this.config.teachers) {
      this.teacherById.set(t.id, t);
    }
  }

  public getSnapshot(): GroupClassroomLiveSnapshot {
    const activeTeacher = this.authorizedTeacher
      ? this.teacherById.get(this.authorizedTeacher)
      : null;
    return {
      isRunning: this.isRunning,
      isConnecting: this.isConnecting,
      isPaused: this.isPaused,
      activeSpeakerId: this.authorizedTeacher,
      activeSpeakerName: activeTeacher?.name || null,
      activeQuestionerPeerId: this.activeQuestionerPeerId,
      activeQuestionerName: this.activeQuestionerName,
      allowStudentQuestions: this.allowStudentQuestions,
      billingLabel: this.billingLabel,
      hostUid: this.hostUser.uid,
      startedAt: this.startedAt,
      statusMessage: this.statusMessage,
      currentStepIndex: this.currentPageStepIndex,
      pageCompleted: this.pageCompleted,
    };
  }

  public getHostUid(): string {
    return this.hostUser.uid;
  }

  public setAllowStudentQuestions(allow: boolean) {
    this.allowStudentQuestions = allow;
    this.callbacks.onStateChanged();
  }

  /**
   * Called EXCLUSIVELY when the room Host flips/uploads a document page.
   * Non-host students can NEVER invoke this method.
   */
  public updateHostPage(docPage: GroupClassroomHostDocPage, autoTeach = false) {
    this.hostDocPage = { ...docPage };
    this.currentPageSummaryByTeacher = {};
    this.currentPageStepIndex = 0;
    this.pageCompleted = false;

    if (autoTeach && this.isRunning && !this.isPaused && !this.activeQuestionerPeerId) {
      this.teachCurrentHostPage(false);
    } else {
      this.callbacks.onStateChanged();
    }
  }

  private clearTimers() {
    if (this.stepAdvanceTimer) {
      clearTimeout(this.stepAdvanceTimer);
      this.stepAdvanceTimer = null;
    }
    if (this.responseWatchdogTimer) {
      clearTimeout(this.responseWatchdogTimer);
      this.responseWatchdogTimer = null;
    }
    if (this.midTurnStallTimer) {
      clearTimeout(this.midTurnStallTimer);
      this.midTurnStallTimer = null;
    }
    if (this.lateTranscriptTimer) {
      clearTimeout(this.lateTranscriptTimer);
      this.lateTranscriptTimer = null;
    }
    if (this.qaKickstartTimer) {
      clearTimeout(this.qaKickstartTimer);
      this.qaKickstartTimer = null;
    }
  }

  private stopHealthMonitor() {
    if (this.sessionHealthInterval) {
      clearInterval(this.sessionHealthInterval);
      this.sessionHealthInterval = null;
    }
  }

  private startHealthMonitor() {
    this.stopHealthMonitor();
    // Periodically check idle teacher sessions and warm-reconnect them with their own exact voiceName
    this.sessionHealthInterval = setInterval(() => {
      if (this.stopped || !this.isRunning || this.isPaused) return;
      for (const id of this.teacherIds) {
        if (this.sessionClosed.get(id) && !this.sessionReconnecting.has(id)) {
          void this.ensureTeacherSessionLive(id, false, true);
        }
      }
    }, 35_000);
  }

  private stopBilling() {
    if (this.billingInterval) {
      clearInterval(this.billingInterval);
      this.billingInterval = null;
    }
  }

  private async refundInitialIfNeeded() {
    if (this.initialDeductionCommitted || !this.initialDeductionInfo) return;
    const info = this.initialDeductionInfo;
    this.initialDeductionInfo = null;
    await this.deps
      .refundServerCreditsAtomic(
        this.deps.db,
        this.hostUser.uid,
        info.deductedFromDaily,
        info.deductedFromPurchased
      )
      .catch(() => {});
  }

  private startBilling() {
    if (!this.needsCallBilling || this.isPaused || this.stopped) return;
    this.stopBilling();
    this.billingInterval = setInterval(() => {
      if (this.stopped || this.isPaused || !this.isRunning) {
        this.stopBilling();
        return;
      }
      this.billingChain = this.billingChain
        .then(async () => {
          if (this.stopped || this.isPaused || !this.isRunning) return;
          const charge = await this.deps.deductServerCreditsAtomic(
            this.deps.db,
            this.hostUser,
            this.activeBlockCost
          );
          if (!charge.ok) {
            const msg = this.byokKey
              ? `เครดิตของ Host หมดแล้ว (โหมด BYOK คิด 1 เครดิต/${this.byokIntervalMin} นาที) ระบบหยุดอาจารย์ AI ชั่วคราวครับ`
              : "เครดิตของ Host หมดแล้ว ระบบจึงหยุดการสอนของอาจารย์ AI ชั่วคราวครับ";
            this.callbacks.broadcast({
              type: "ai_class_stopped",
              reason: "insufficient_credits",
              message: msg,
            });
            if (charge.subscription) {
              this.callbacks.sendToHost({
                type: "subscription_update",
                subscription: charge.subscription,
              });
            }
            this.stop();
            return;
          }
          if (charge.subscription) {
            this.callbacks.sendToHost({
              type: "subscription_update",
              subscription: charge.subscription,
            });
          }
        })
        .catch((err) => {
          console.error("[GroupClassroomLive] Billing tick error:", err);
        });
    }, this.activeIntervalMs);
  }

  private getLiveClient(apiVersion: "v1beta" | "v1alpha"): GoogleGenAI {
    if (this.byokKey) {
      return this.deps.createLiveClientFromKey(this.byokKey, apiVersion);
    }
    return this.deps.getServerLiveGeminiClient(apiVersion);
  }

  private async connectOneTeacher(teacherId: GroupTeacherSlotId) {
    const teacher = this.teacherById.get(teacherId)!;
    const systemInstruction = buildGroupTeacherSystemInstruction(this.config, teacher);
    const candidates: Array<{ model: string; apiVersion: "v1beta" | "v1alpha" }> = [
      { model: this.deps.livePrimaryModel, apiVersion: "v1beta" },
      { model: this.deps.livePrimaryModel, apiVersion: "v1alpha" },
      ...this.deps.liveFallbackModels.map((m) => ({ model: m, apiVersion: "v1beta" as const })),
    ];

    let lastErr: any = null;
    for (const c of candidates) {
      if (this.stopped) return null;
      try {
        const ai = this.getLiveClient(c.apiVersion);
        const sess = await ai.live.connect({
          model: c.model,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction,
            outputAudioTranscription: {},
            inputAudioTranscription: {},
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: teacher.voiceName } },
            },
          },
          callbacks: this.buildTeacherCallbacks(teacherId),
        });
        return sess;
      } catch (err: any) {
        lastErr = err;
        if (this.deps.isInvalidKeyError(err)) throw err;
      }
    }
    throw lastErr || new Error("ไม่สามารถเชื่อมต่อ Gemini Live สำหรับอาจารย์ AI ได้");
  }

  /**
   * STRICT VOICE FIDELITY:
   * Always ensures the EXACT requested teacher slot has a live Gemini session with their OWN voiceName.
   * NEVER falls back to another teacher's slot (prevents T2 female voice turning into T1 male voice!).
   */
  private async ensureTeacherSessionLive(
    teacherId: GroupTeacherSlotId,
    forceReconnect = false,
    silentBackground = false
  ): Promise<any | null> {
    if (this.stopped) return null;

    if (!forceReconnect) {
      const existing = this.sessions.get(teacherId);
      if (existing && !this.sessionClosed.get(teacherId)) {
        return existing;
      }
    }

    const inFlight = this.sessionReconnecting.get(teacherId);
    if (inFlight && !forceReconnect) {
      return inFlight;
    }

    const teacher = this.teacherById.get(teacherId);
    const reconnectTask = (async () => {
      try {
        const old = this.sessions.get(teacherId);
        this.sessions.delete(teacherId);
        this.sessionClosed.set(teacherId, true);
        // Force fresh doc sync on the new session so the teacher immediately sees Host's current slide
        this.teacherSyncedDocVersion.delete(teacherId);
        if (old) {
          try {
            old.close();
          } catch {}
        }

        if (!silentBackground && teacher && !this.stopped) {
          this.statusMessage = `กำลังเชื่อมต่อเสียง ${teacher.name} ใหม่...`;
          this.callbacks.onStateChanged();
        }

        const freshSess = await this.connectOneTeacher(teacherId);
        if (this.stopped) {
          try {
            freshSess?.close();
          } catch {}
          return null;
        }
        if (freshSess) {
          this.sessions.set(teacherId, freshSess);
          this.sessionClosed.set(teacherId, false);
          if (!silentBackground) {
            this.statusMessage = null;
            this.callbacks.onStateChanged();
          }
          return freshSess;
        }
        return null;
      } catch (err: any) {
        console.warn(
          `[GroupClassroomLive ${this.roomCode}] Reconnect teacher ${teacherId} failed:`,
          err?.message || err
        );
        this.sessionClosed.set(teacherId, true);
        return null;
      } finally {
        this.sessionReconnecting.delete(teacherId);
      }
    })();

    this.sessionReconnecting.set(teacherId, reconnectTask);
    return reconnectTask;
  }

  private finalizeTurnAndAdvance(teacherId: GroupTeacherSlotId, finishedEpoch: number) {
    if (this.stopped || this.activeTurnEpoch !== finishedEpoch || this.activeTurnModelDone) return;
    this.activeTurnModelDone = true;

    if (this.responseWatchdogTimer) {
      clearTimeout(this.responseWatchdogTimer);
      this.responseWatchdogTimer = null;
    }
    if (this.midTurnStallTimer) {
      clearTimeout(this.midTurnStallTimer);
      this.midTurnStallTimer = null;
    }
    if (this.qaKickstartTimer) {
      clearTimeout(this.qaKickstartTimer);
      this.qaKickstartTimer = null;
    }

    const teacher = this.teacherById.get(teacherId)!;
    const finishedTurnId = this.activeTurnId;
    const finishedKind = this.activeTurnKind;

    // Calculate accurate remaining client playback time (24kHz 16-bit mono PCM = 48,000 bytes/sec)
    // Plus 1,350ms safety drain margin so the previous teacher ALWAYS finishes every word cleanly!
    const totalAudioMs = Math.round((this.activeTurnAudioBytes / 48_000) * 1000);
    const elapsedMs =
      this.activeTurnFirstAudioAt > 0 ? Math.max(0, Date.now() - this.activeTurnFirstAudioAt) : 0;
    const remainingMs = Math.max(950, totalAudioMs - elapsedMs + 1350);

    if (this.lateTranscriptTimer) clearTimeout(this.lateTranscriptTimer);
    this.lateTranscriptTimer = setTimeout(() => {
      if (this.stopped || this.activeTurnEpoch !== finishedEpoch) return;
      const finalText = this.activeTurnText.trim();
      if (finalText) {
        this.recentTurns.push({ speaker: teacher.name, text: finalText });
        if (this.recentTurns.length > 24) this.recentTurns.shift();
        if (finishedKind === "page_step") {
          this.currentPageSummaryByTeacher[teacherId] = finalText;
        }
        this.callbacks.broadcast({
          type: "ai_transcript_final",
          speakerId: teacherId,
          speakerName: teacher.name,
          roleTag: teacher.roleLabelTh,
          turnId: finishedTurnId,
          epoch: finishedEpoch,
          text: finalText,
          playbackRemainingMs: Math.min(remainingMs, 90_000),
        });
        this.callbacks.onTranscriptFinal({
          speakerId: teacherId,
          speakerName: teacher.name,
          roleTag: teacher.roleLabelTh,
          text: finalText,
        });
      }
    }, 300);

    if (this.stepAdvanceTimer) clearTimeout(this.stepAdvanceTimer);
    this.stepAdvanceTimer = setTimeout(() => {
      if (this.stopped || this.isPaused || this.activeQuestionerPeerId) return;
      if (this.activeTurnEpoch !== finishedEpoch) return;

      if (finishedKind === "page_step" && this.currentPageStepIndex + 1 < this.teacherIds.length) {
        this.currentPageStepIndex += 1;
        const nextTeacherId = this.teacherIds[this.currentPageStepIndex];
        void this.triggerTeacherTurn(
          nextTeacherId,
          this.buildPageStepPrompt(this.currentPageStepIndex, false),
          "page_step",
          0
        );
      } else {
        // Finished teaching Host's current page (or finished Q&A reply)
        this.authorizedTeacher = null;
        this.activeTurnId = null;
        this.statusMessage = null;
        if (finishedKind === "page_step") {
          this.pageCompleted = true;
        }
        this.callbacks.onStateChanged();
        if (finishedKind === "page_step") {
          this.callbacks.broadcast({
            type: "ai_page_complete",
            hostCurrentPage: this.hostDocPage?.pageNumber || 1,
            totalPages: this.hostDocPage?.totalPages || 1,
          });
        }
      }
    }, Math.min(remainingMs, 90_000));
  }

  private buildTeacherCallbacks(teacherId: GroupTeacherSlotId) {
    const teacher = this.teacherById.get(teacherId)!;
    return {
      onmessage: (message: LiveServerMessage) => {
        if (this.stopped) return;
        const sc = (message as any).serverContent;
        if (!sc) return;

        // Capture live input transcript while a student/host is actively holding open Q&A mic
        if (this.activeQuestionerPeerId) {
          const inTrans = sc?.inputTranscription?.text;
          if (
            typeof inTrans === "string" &&
            inTrans.trim() &&
            teacherId === this.activeQuestionerTeacherId
          ) {
            this.questionMicTranscript = mergeTranscriptPiece(
              this.questionMicTranscript,
              inTrans,
              this.config.teachLang
            );
            this.callbacks.broadcast({
              type: "ai_transcript_chunk",
              speakerId: "QUESTIONER",
              speakerName: this.activeQuestionerName || "ผู้เรียน",
              roleTag: "ถามอาจารย์ AI",
              turnId: `q_${this.turnEpoch}`,
              text: this.questionMicTranscript,
              replace: true,
            });
          }
          return;
        }

        if (teacherId !== this.authorizedTeacher || !this.activeTurnId || this.isPaused) {
          return;
        }

        const currentEpoch = this.activeTurnEpoch;

        // 1. Stream 24kHz PCM audio chunks to EVERY member in the room simultaneously
        const modelParts = sc?.modelTurn?.parts;
        if (Array.isArray(modelParts)) {
          for (const part of modelParts) {
            const inline = part?.inlineData;
            if (
              inline?.data &&
              typeof inline.mimeType === "string" &&
              inline.mimeType.startsWith("audio/")
            ) {
              if (this.activeTurnFirstAudioAt === 0) {
                this.activeTurnFirstAudioAt = Date.now();
                // Clear status banner & any pending Q&A kickstart as soon as live voice begins!
                if (this.statusMessage) {
                  this.statusMessage = null;
                  this.callbacks.onStateChanged();
                }
                if (this.qaKickstartTimer) {
                  clearTimeout(this.qaKickstartTimer);
                  this.qaKickstartTimer = null;
                }
                if (this.responseWatchdogTimer) {
                  clearTimeout(this.responseWatchdogTimer);
                  this.responseWatchdogTimer = null;
                }
              }

              this.activeTurnAudioBytes += Math.floor((inline.data.length * 3) / 4);
              this.callbacks.broadcast({
                type: "ai_audio_chunk",
                speakerId: teacherId,
                speakerName: teacher.name,
                turnId: this.activeTurnId,
                epoch: currentEpoch,
                data: inline.data,
              });

              // Tier-2 Mid-Turn Stall Watchdog: reset 9s silence timer on every incoming audio chunk
              if (this.midTurnStallTimer) clearTimeout(this.midTurnStallTimer);
              this.midTurnStallTimer = setTimeout(() => {
                if (
                  this.stopped ||
                  this.isPaused ||
                  this.activeTurnEpoch !== currentEpoch ||
                  this.activeTurnModelDone
                ) {
                  return;
                }
                console.warn(
                  `[GroupClassroomLive ${this.roomCode}] Mid-turn audio stall on ${teacherId} after ${this.activeTurnAudioBytes} bytes — self-healing!`
                );
                // If audio was extremely brief (< 1.2s) and we haven't retried yet, reconnect & redo this teacher's turn
                if (this.activeTurnAudioBytes < 58_000 && this.activeTurnRetryCount < 1 && this.activeTurnPrompt) {
                  void this.triggerTeacherTurn(
                    teacherId,
                    this.activeTurnPrompt,
                    this.activeTurnKind,
                    this.activeTurnRetryCount + 1,
                    true
                  );
                } else {
                  // Otherwise finalize cleanly and advance so the classroom NEVER freezes!
                  this.finalizeTurnAndAdvance(teacherId, currentEpoch);
                }
              }, 9_000);
            }
          }
        }

        // 2. Stream live teacher subtitles
        const outTrans = sc?.outputTranscription?.text;
        if (typeof outTrans === "string" && outTrans.trim()) {
          this.activeTurnText = mergeTranscriptPiece(
            this.activeTurnText,
            outTrans,
            this.config.teachLang
          );
          this.callbacks.broadcast({
            type: "ai_transcript_chunk",
            speakerId: teacherId,
            speakerName: teacher.name,
            roleTag: teacher.roleLabelTh,
            turnId: this.activeTurnId,
            epoch: currentEpoch,
            text: this.activeTurnText,
            replace: true,
          });
        }

        // 3. Turn Complete -> finalize transcript & schedule next co-teacher on Host's current page
        if (sc.turnComplete && !this.activeTurnModelDone) {
          this.finalizeTurnAndAdvance(teacherId, currentEpoch);
        }
      },
      onerror: (err: any) => {
        console.warn(
          `[GroupClassroomLive ${this.roomCode}] Teacher ${teacherId} error:`,
          err?.message || err
        );
      },
      onclose: () => {
        this.sessionClosed.set(teacherId, true);
        // If the currently speaking teacher's Live WS dropped mid-turn before turnComplete, self-heal immediately!
        if (
          !this.stopped &&
          this.isRunning &&
          !this.isPaused &&
          !this.activeQuestionerPeerId &&
          this.authorizedTeacher === teacherId &&
          !this.activeTurnModelDone
        ) {
          if (this.activeTurnAudioBytes < 58_000 && this.activeTurnRetryCount < 1 && this.activeTurnPrompt) {
            void this.triggerTeacherTurn(
              teacherId,
              this.activeTurnPrompt,
              this.activeTurnKind,
              this.activeTurnRetryCount + 1,
              true
            );
          } else {
            this.finalizeTurnAndAdvance(teacherId, this.activeTurnEpoch);
          }
        }
      },
    };
  }

  private buildPageStepPrompt(stepIndex: number, isFirstIntro: boolean): string {
    const teacherId = this.teacherIds[stepIndex];
    const isLastStep = stepIndex === this.teacherIds.length - 1;
    const pageTag = this.hostDocPage
      ? `Host's CURRENT page: Page ${this.hostDocPage.pageNumber} of ${this.hostDocPage.totalPages} (${this.hostDocPage.fileName})`
      : `Topic: ${this.config.subjectTitle}`;

    const prevOnThisPage = Object.entries(this.currentPageSummaryByTeacher)
      .filter(([id]) => id !== teacherId)
      .map(
        ([id, txt]) =>
          `${this.teacherById.get(id as GroupTeacherSlotId)?.name || id}: ${String(txt).slice(0, 260)}`
      )
      .join("\n");

    const endCue = isLastStep
      ? " Finish with a complete closing sentence warmly inviting everyone in the room to ask any question about this page before the Host moves to the next page."
      : " Finish every sentence completely before handing off to the next co-teacher.";

    if (stepIndex === 0) {
      return `[GROUP CLASSROOM TEACH TURN — ${pageTag}]
${isFirstIntro ? "Greet the whole group warmly in 1 brief sentence, then immediately " : ""}Teach the Host's current page clearly in 3–4 complete spoken sentences in your role. Focus STRICTLY on this page.${endCue}`;
    }

    return `[GROUP CLASSROOM CO-TEACHER TURN — ${pageTag}]
What was already taught on this page (DO NOT REPEAT):
${prevOnThisPage || "(Lead teacher just covered the main concept)"}

Now deliver ONLY your distinct co-teacher contribution for this exact page in 2–3 complete spoken sentences.${endCue}`;
  }

  private buildConsolidatedParts(teacherId: GroupTeacherSlotId, promptText: string): any[] {
    const parts: any[] = [];
    const doc = this.hostDocPage;
    const needsDocSync =
      Boolean(doc) && this.teacherSyncedDocVersion.get(teacherId) !== doc!.version;

    if (needsDocSync && doc) {
      const label = `HOST CURRENT PAGE ${doc.pageNumber}/${doc.totalPages} (${doc.fileName})`;
      if (doc.pageText) {
        // Keep slide text crisp (<= 4500 chars) so Gemini Live completes every spoken sentence cleanly
        parts.push({
          text: `[${label} — TEXT]\n${doc.pageText.slice(0, 4500)}`,
        });
      }
      if (doc.pageImageBase64) {
        parts.push({
          inlineData: {
            mimeType: doc.mimeType || "image/jpeg",
            data: doc.pageImageBase64,
          },
        });
      }
      this.teacherSyncedDocVersion.set(teacherId, doc.version);
    }

    // If this session was freshly reconnected, include a short recap of the last 2 spoken turns for continuity
    if (needsDocSync && this.recentTurns.length > 0) {
      const recap = this.recentTurns
        .slice(-2)
        .map((t) => `${t.speaker}: ${t.text.slice(0, 180)}`)
        .join("\n");
      parts.push({
        text: `[RECENT CLASS CONTEXT]\n${recap}`,
      });
    }

    parts.push({ text: promptText });
    return parts;
  }

  private async triggerTeacherTurn(
    teacherId: GroupTeacherSlotId,
    promptText: string,
    kind: "page_step" | "qa",
    retryCount = 0,
    forceReconnect = false
  ) {
    if (this.stopped || this.isPaused) return;
    const teacher = this.teacherById.get(teacherId);
    if (!teacher) return;

    this.clearTimers();
    this.turnSeq += 1;
    this.turnEpoch += 1;
    const myEpoch = this.turnEpoch;
    const turnId = `grp_${this.roomCode}_${teacherId}_${this.turnSeq}`;

    this.authorizedTeacher = teacherId;
    this.activeTurnId = turnId;
    this.activeTurnEpoch = myEpoch;
    this.activeTurnText = "";
    this.activeTurnAudioBytes = 0;
    this.activeTurnFirstAudioAt = 0;
    this.activeTurnModelDone = false;
    this.activeTurnKind = kind;
    this.activeTurnPrompt = promptText;
    this.activeTurnRetryCount = retryCount;
    if (kind === "qa") {
      this.statusMessage = `${teacher.name} กำลังเตรียมคำตอบ...`;
    } else if (retryCount > 0) {
      this.statusMessage = `กำลังต่อเสียง ${teacher.name} อัตโนมัติ...`;
    }

    this.callbacks.onStateChanged();

    // Ensure THIS EXACT teacher slot is live with their own voiceName (ZERO cross-voice swap!)
    const sess = await this.ensureTeacherSessionLive(teacherId, forceReconnect, false);
    if (this.stopped || this.isPaused || this.activeTurnEpoch !== myEpoch) {
      return;
    }

    if (!sess) {
      // Could not reconnect this teacher slot after attempt — advance cleanly without freezing!
      this.handleUnrecoverableTurnFailure(teacherId, kind, myEpoch);
      return;
    }

    this.callbacks.broadcast({
      type: "ai_turn_start",
      speakerId: teacherId,
      speakerName: teacher.name,
      roleTag: teacher.roleLabelTh,
      turnId,
      epoch: myEpoch,
    });

    const parts = this.buildConsolidatedParts(teacherId, promptText);

    // Tier-1 First-Byte Watchdog (12s): if teacher doesn't start speaking, force-reconnect & retry ONCE
    this.responseWatchdogTimer = setTimeout(() => {
      if (this.stopped || this.isPaused || this.activeTurnEpoch !== myEpoch || this.activeTurnModelDone) {
        return;
      }
      if (this.activeTurnAudioBytes === 0 && !this.activeTurnText.trim()) {
        if (retryCount < 1) {
          console.warn(
            `[GroupClassroomLive ${this.roomCode}] First-byte timeout on ${teacherId} — reconnecting & retrying same teacher!`
          );
          void this.triggerTeacherTurn(teacherId, promptText, kind, retryCount + 1, true);
        } else {
          this.handleUnrecoverableTurnFailure(teacherId, kind, myEpoch);
        }
      }
    }, 12_000);

    try {
      sess.sendClientContent({
        turns: [{ role: "user", parts }],
        turnComplete: true,
      });
    } catch (err) {
      console.error(`[GroupClassroomLive ${this.roomCode}] sendClientContent error on ${teacherId}:`, err);
      this.sessionClosed.set(teacherId, true);
      if (retryCount < 1) {
        void this.triggerTeacherTurn(teacherId, promptText, kind, retryCount + 1, true);
      } else {
        this.handleUnrecoverableTurnFailure(teacherId, kind, myEpoch);
      }
    }
  }

  private handleUnrecoverableTurnFailure(
    teacherId: GroupTeacherSlotId,
    kind: "page_step" | "qa",
    failedEpoch: number
  ) {
    if (this.stopped || this.activeTurnEpoch !== failedEpoch) return;
    this.clearTimers();

    if (kind === "page_step" && this.currentPageStepIndex + 1 < this.teacherIds.length) {
      // Move smoothly to the next co-teacher instead of freezing the entire classroom
      this.currentPageStepIndex += 1;
      const nextTeacherId = this.teacherIds[this.currentPageStepIndex];
      void this.triggerTeacherTurn(
        nextTeacherId,
        this.buildPageStepPrompt(this.currentPageStepIndex, false),
        "page_step",
        0
      );
      return;
    }

    this.authorizedTeacher = null;
    this.activeTurnId = null;
    this.statusMessage = null;
    if (kind === "page_step") {
      this.pageCompleted = true;
    }
    this.callbacks.onStateChanged();
    if (kind === "qa") {
      this.callbacks.broadcast({
        type: "ai_status_notice",
        message: "สัญญาณเสียงอาจารย์ AI ขัดข้องชั่วคราว กรุณาลองถามอีกครั้งได้เลยครับ",
      });
    } else if (kind === "page_step") {
      this.callbacks.broadcast({
        type: "ai_page_complete",
        hostCurrentPage: this.hostDocPage?.pageNumber || 1,
        totalPages: this.hostDocPage?.totalPages || 1,
      });
    }
  }

  public async start(): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.isRunning || this.isConnecting) {
      return { ok: true };
    }
    this.isConnecting = true;
    this.statusMessage = "กำลังเชื่อมต่อคณะอาจารย์ AI...";
    this.callbacks.onStateChanged();

    try {
      // 1. Validate Live client availability first
      try {
        this.getLiveClient("v1beta");
      } catch {
        this.isConnecting = false;
        this.statusMessage = null;
        this.callbacks.onStateChanged();
        return {
          ok: false,
          error: this.byokKey
            ? "คีย์ BYOK ของ Host ไม่ถูกต้อง กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
            : "ระบบ AI Live ของเซิร์ฟเวอร์ยังไม่พร้อมใช้งาน กรุณาลองใช้คีย์ BYOK ส่วนตัวครับ",
        };
      }

      // 2. Host-Only Billing Check (Exact Classroom Studio Parity)
      const subCtx = await this.deps.getOrInitializeUserSubscription(this.deps.db, this.hostUser);
      const isRegularAdmin = Boolean(subCtx?.role?.isAdmin && !subCtx?.role?.isSuperAdmin);
      const byokPolicy = this.deps.getServerByokLiveRates(
        subCtx?.subscription?.tier || "FREE",
        isRegularAdmin,
        Boolean(subCtx?.subscription?.lifetimeByokUnlimited)
      );

      this.needsCallBilling = !this.byokKey || !byokPolicy.isUnlimited;
      this.activeBlockCost = this.byokKey ? 1 : this.config.teacherCount;
      this.byokIntervalMin = Math.max(1, Math.round(byokPolicy.callIntervalSec / 60));
      this.activeIntervalMs = this.byokKey
        ? Math.max(60, byokPolicy.callIntervalSec) * 1000
        : 30_000;

      this.billingLabel = this.byokKey
        ? byokPolicy.isUnlimited
          ? "Host BYOK · ฟรีไม่อั้น (ผู้ร่วมห้อง 0 เครดิต)"
          : `Host BYOK · 1 เครดิต/${this.byokIntervalMin} นาที (ผู้ร่วมห้องฟรี)`
        : `เครดิต Host · ${this.config.teacherCount} เครดิต/30 วิ (ผู้ร่วมห้องฟรี)`;

      if (this.needsCallBilling) {
        const initialCharge = await this.deps.deductServerCreditsAtomic(
          this.deps.db,
          this.hostUser,
          this.activeBlockCost
        );
        if (!initialCharge.ok) {
          this.isConnecting = false;
          this.statusMessage = null;
          this.callbacks.onStateChanged();
          if (initialCharge.subscription) {
            this.callbacks.sendToHost({
              type: "subscription_update",
              subscription: initialCharge.subscription,
            });
          }
          return {
            ok: false,
            error:
              initialCharge.error ||
              (this.byokKey
                ? `เครดิตของ Host ไม่พอ (โหมด BYOK คิด 1 เครดิต/${this.byokIntervalMin} นาที)`
                : `เครดิตของ Host ไม่พอสำหรับอาจารย์ AI ${this.config.teacherCount} คน (${this.config.teacherCount} เครดิต/30 วิ)`),
          };
        }
        this.initialDeductionInfo = {
          deductedFromDaily: initialCharge.deductedFromDaily,
          deductedFromPurchased: initialCharge.deductedFromPurchased,
        };
        if (initialCharge.subscription) {
          this.callbacks.sendToHost({
            type: "subscription_update",
            subscription: initialCharge.subscription,
          });
        }
      }

      // 3. Connect 1-3 AI Teachers in parallel (each bound strictly to their own voiceName)
      const results = await Promise.all(
        this.teacherIds.map(async (id) => ({ id, sess: await this.connectOneTeacher(id) }))
      );

      if (this.stopped) {
        for (const r of results) {
          try {
            r.sess?.close();
          } catch {}
        }
        await this.refundInitialIfNeeded();
        return { ok: false, error: "ยกเลิกการเชื่อมต่อห้องเรียนแล้ว" };
      }

      for (const r of results) {
        if (r.sess) {
          this.sessions.set(r.id, r.sess);
          this.sessionClosed.set(r.id, false);
        }
      }

      if (this.sessions.size === 0) {
        await this.refundInitialIfNeeded();
        this.isConnecting = false;
        this.statusMessage = null;
        this.callbacks.onStateChanged();
        return { ok: false, error: "ไม่สามารถเชื่อมต่ออาจารย์ AI ได้ กรุณาลองใหม่อีกครั้งครับ" };
      }

      this.initialDeductionCommitted = true;
      this.isConnecting = false;
      this.isRunning = true;
      this.isPaused = false;
      this.pageCompleted = false;
      this.statusMessage = null;
      this.startedAt = Date.now();
      this.startBilling();
      this.startHealthMonitor();
      this.callbacks.onStateChanged();

      // Begin teaching Host's current page right away
      this.teachCurrentHostPage(true);
      return { ok: true };
    } catch (err: any) {
      await this.refundInitialIfNeeded();
      this.isConnecting = false;
      this.isRunning = false;
      this.statusMessage = null;
      this.callbacks.onStateChanged();
      return {
        ok: false,
        error: this.deps.isInvalidKeyError(err)
          ? "คีย์ BYOK ของ Host ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบในหน้าตั้งค่า BYOK"
          : "ไม่สามารถเชื่อมต่ออาจารย์ AI Live ได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
      };
    }
  }

  /**
   * Explicit re-teach / start teaching Host's current page from Teacher 1.
   */
  public teachCurrentHostPage(isFirstIntro = false) {
    if (!this.isRunning || this.stopped || this.isPaused || this.activeQuestionerPeerId) return;
    this.currentPageStepIndex = 0;
    this.pageCompleted = false;
    this.currentPageSummaryByTeacher = {};
    void this.triggerTeacherTurn(
      this.teacherIds[0],
      this.buildPageStepPrompt(0, isFirstIntro),
      "page_step",
      0
    );
  }

  /**
   * RESUME IN-PLACE:
   * Pausing remembers the exact currentPageStepIndex (which teacher was speaking/queued).
   * Resuming continues seamlessly from THAT EXACT teacher — NEVER restarts the page from Teacher 1!
   */
  public setPaused(paused: boolean) {
    if (!this.isRunning || this.stopped) return;
    if (this.isPaused === paused) return;
    this.isPaused = paused;
    if (paused) {
      this.clearTimers();
      this.stopBilling();
      this.turnEpoch += 1;
      this.authorizedTeacher = null;
      this.activeTurnId = null;
      this.statusMessage = null;
      this.callbacks.broadcast({ type: "ai_interrupt" });
      this.callbacks.onStateChanged();
    } else {
      this.startBilling();
      this.callbacks.onStateChanged();
      // Resume seamlessly from the exact teacher step where we paused (if page wasn't completed yet)
      if (!this.pageCompleted && !this.activeQuestionerPeerId) {
        const safeIdx = Math.max(0, Math.min(this.currentPageStepIndex, this.teacherIds.length - 1));
        this.currentPageStepIndex = safeIdx;
        const resumeTeacherId = this.teacherIds[safeIdx];
        void this.triggerTeacherTurn(
          resumeTeacherId,
          this.buildPageStepPrompt(safeIdx, false),
          "page_step",
          0
        );
      }
    }
  }

  private pickQaTeacher(): GroupTeacherSlotId {
    const qaSpecialist = this.config.teachers.find((t) => t.roleKey === "qa_quizzer");
    if (qaSpecialist) return qaSpecialist.id;
    return "T1";
  }

  public askTextQuestion(askerName: string, questionText: string, isHost: boolean) {
    if (!this.isRunning || this.stopped) return;
    if (!isHost && !this.allowStudentQuestions) return;
    const cleanQ = questionText.trim().slice(0, 600);
    if (!cleanQ) return;

    if (this.isPaused) {
      this.isPaused = false;
      this.startBilling();
    }
    this.clearTimers();
    this.callbacks.broadcast({ type: "ai_interrupt" });

    const targetId = this.pickQaTeacher();
    const hostPageLabel = this.hostDocPage
      ? `Host's current page is Page ${this.hostDocPage.pageNumber}/${this.hostDocPage.totalPages} (${this.hostDocPage.fileName})`
      : `Topic: ${this.config.subjectTitle}`;

    const prompt = `[LIVE GROUP Q&A — ${hostPageLabel}]
${isHost ? "Class Host" : "Student"} "${askerName}" asked: "${cleanQ}"
Answer clearly and warmly to the whole class in 2–4 complete spoken sentences, grounded STRICTLY on the Host's current page.${
      !isHost ? " Note: Only the Host controls page turns; do not change slides." : ""
    }`;

    void this.triggerTeacherTurn(targetId, prompt, "qa", 0);
  }

  public openQuestionMic(
    peerId: string,
    askerName: string,
    isHost: boolean
  ): { ok: true } | { ok: false; error: string } {
    if (!this.isRunning || this.stopped) {
      return { ok: false, error: "ยังไม่ได้เริ่มการสอนของอาจารย์ AI ครับ" };
    }
    if (!isHost && !this.allowStudentQuestions) {
      return { ok: false, error: "Host ปิดการเปิดไมค์ถามอาจารย์ AI ชั่วคราวครับ" };
    }
    if (this.activeQuestionerPeerId && this.activeQuestionerPeerId !== peerId) {
      return {
        ok: false,
        error: `ขณะนี้ ${this.activeQuestionerName || "เพื่อนในห้อง"} กำลังพูดถามอาจารย์ AI อยู่ กรุณารอสักครู่ครับ`,
      };
    }

    if (this.isPaused) {
      this.isPaused = false;
      this.startBilling();
    }

    this.clearTimers();
    this.turnEpoch += 1;
    this.authorizedTeacher = null;
    this.activeTurnId = null;
    this.statusMessage = null;
    this.activeQuestionerPeerId = peerId;
    this.activeQuestionerName = askerName;
    this.activeQuestionerTeacherId = this.pickQaTeacher();
    this.questionMicHadAudio = false;
    this.questionMicTranscript = "";
    this.pendingQuestionAudioChunks = [];

    // Ensure Q&A teacher's Live session is guaranteed open & flush any buffered mic audio once connected
    const qaTarget = this.activeQuestionerTeacherId;
    void this.ensureTeacherSessionLive(qaTarget, false, true).then((sess) => {
      if (!sess || this.stopped || this.activeQuestionerPeerId !== peerId) return;
      // Sync Host's current doc context silently if this Q&A teacher hasn't seen this page yet
      if (this.hostDocPage && this.teacherSyncedDocVersion.get(qaTarget) !== this.hostDocPage.version) {
        try {
          const docParts = this.buildConsolidatedParts(
            qaTarget,
            `[CONTEXT ONLY — DO NOT SPEAK YET] Student "${askerName}" is about to ask a voice question about Host's current page.`
          );
          sess.sendClientContent({
            turns: [{ role: "user", parts: docParts }],
            turnComplete: false,
          });
        } catch {}
      }
      // Flush any mic audio captured while reconnecting
      const buffered = this.pendingQuestionAudioChunks.splice(0);
      for (const chunk of buffered) {
        try {
          sess.sendRealtimeInput({
            audio: { data: chunk, mimeType: "audio/pcm;rate=16000" },
          });
        } catch {}
      }
    });

    this.callbacks.broadcast({ type: "ai_interrupt" });
    this.callbacks.onStateChanged();
    return { ok: true };
  }

  public pushQuestionAudio(peerId: string, pcmBase64: string) {
    if (!this.isRunning || this.stopped || this.activeQuestionerPeerId !== peerId) return;
    this.questionMicHadAudio = true;
    const sess = this.sessions.get(this.activeQuestionerTeacherId);
    if (!sess || this.sessionClosed.get(this.activeQuestionerTeacherId)) {
      // Buffer up to 35 chunks (~6s) while the Q&A teacher session finishes reconnecting
      if (this.pendingQuestionAudioChunks.length < 35) {
        this.pendingQuestionAudioChunks.push(pcmBase64);
      }
      return;
    }
    try {
      sess.sendRealtimeInput({
        audio: {
          data: pcmBase64,
          mimeType: "audio/pcm;rate=16000",
        },
      });
    } catch {}
  }

  /**
   * RACE-FREE VOICE Q&A HANDOFF:
   * Immediately clears activeQuestionerPeerId & authorizes the Q&A teacher BEFORE sending audioStreamEnd,
   * so Gemini Live's immediate spoken reply is NEVER dropped by the mic gate!
   * Only sends a fallback text prompt if Gemini doesn't begin speaking within 2.8s.
   */
  public closeQuestionMic(peerId: string, isHost: boolean) {
    if (this.activeQuestionerPeerId !== peerId) return;
    const askerName = this.activeQuestionerName || "ผู้เรียน";
    const targetId = this.activeQuestionerTeacherId;
    const hadAudio = this.questionMicHadAudio;
    const captured = this.questionMicTranscript.trim();
    const teacher = this.teacherById.get(targetId);

    // Release mic gate IMMEDIATELY so incoming AI reply audio streams straight to the room
    this.activeQuestionerPeerId = null;
    this.activeQuestionerName = null;
    this.questionMicHadAudio = false;
    this.questionMicTranscript = "";
    this.pendingQuestionAudioChunks = [];

    if (captured) {
      this.callbacks.onTranscriptFinal({
        speakerId: "QUESTIONER",
        speakerName: askerName,
        roleTag: isHost ? "Host ถาม AI" : "นักเรียนถาม AI",
        text: captured,
      });
    }

    if (!hadAudio && !captured) {
      this.callbacks.onStateChanged();
      return;
    }

    const hostPageLabel = this.hostDocPage
      ? `Host's current page is Page ${this.hostDocPage.pageNumber}/${this.hostDocPage.totalPages} (${this.hostDocPage.fileName})`
      : `Topic: ${this.config.subjectTitle}`;

    const fallbackQaPrompt = `[LIVE VOICE QUESTION FINISHED — ${hostPageLabel}]
${isHost ? "Class Host" : "Student"} "${askerName}" just asked aloud${captured ? `: "${captured}"` : " via microphone"}.
Respond aloud warmly and clearly to the entire class in 2–4 complete spoken sentences, strictly grounded on the Host's current page.`;

    const sess = this.sessions.get(targetId);
    if (!sess || this.sessionClosed.get(targetId)) {
      // Session dropped while speaking — trigger full auto-reconnect + fallback Q&A prompt immediately
      void this.triggerTeacherTurn(targetId, fallbackQaPrompt, "qa", 0, true);
      return;
    }

    // Authorize Q&A teacher right now so Gemini's direct audio response passes through immediately
    this.clearTimers();
    this.turnSeq += 1;
    this.turnEpoch += 1;
    const myEpoch = this.turnEpoch;
    const turnId = `grp_${this.roomCode}_${targetId}_${this.turnSeq}`;

    this.authorizedTeacher = targetId;
    this.activeTurnId = turnId;
    this.activeTurnEpoch = myEpoch;
    this.activeTurnText = "";
    this.activeTurnAudioBytes = 0;
    this.activeTurnFirstAudioAt = 0;
    this.activeTurnModelDone = false;
    this.activeTurnKind = "qa";
    this.activeTurnPrompt = fallbackQaPrompt;
    this.activeTurnRetryCount = 0;
    this.statusMessage = `${teacher?.name || "อาจารย์ AI"} กำลังเตรียมคำตอบให้ ${askerName}...`;

    this.callbacks.onStateChanged();
    this.callbacks.broadcast({
      type: "ai_turn_start",
      speakerId: targetId,
      speakerName: teacher?.name || "อาจารย์ AI",
      roleTag: teacher?.roleLabelTh || "ตอบคำถาม",
      turnId,
      epoch: myEpoch,
    });

    try {
      sess.sendRealtimeInput({ audioStreamEnd: true });
    } catch {}

    // If Gemini doesn't start speaking directly from audioStreamEnd within 2.8s, kickstart with text prompt!
    this.qaKickstartTimer = setTimeout(() => {
      if (this.stopped || this.isPaused || this.activeTurnEpoch !== myEpoch || this.activeTurnModelDone) {
        return;
      }
      if (this.activeTurnAudioBytes === 0 && !this.activeTurnText.trim()) {
        void this.triggerTeacherTurn(targetId, fallbackQaPrompt, "qa", 0, false);
      }
    }, 2_800);
  }

  public releaseQuestionerIfMatches(peerId: string) {
    if (this.activeQuestionerPeerId === peerId) {
      this.activeQuestionerPeerId = null;
      this.activeQuestionerName = null;
      this.questionMicHadAudio = false;
      this.questionMicTranscript = "";
      this.pendingQuestionAudioChunks = [];
      this.callbacks.onStateChanged();
    }
  }

  public stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.isRunning = false;
    this.isConnecting = false;
    this.isPaused = false;
    this.authorizedTeacher = null;
    this.activeTurnId = null;
    this.activeQuestionerPeerId = null;
    this.activeQuestionerName = null;
    this.statusMessage = null;
    this.pendingQuestionAudioChunks = [];
    this.stopBilling();
    this.stopHealthMonitor();
    this.clearTimers();

    for (const id of this.teacherIds) {
      const s = this.sessions.get(id);
      if (s && !this.sessionClosed.get(id)) {
        this.sessionClosed.set(id, true);
        try {
          s.close();
        } catch {}
      }
    }
    this.sessions.clear();
    this.sessionReconnecting.clear();
    this.callbacks.onStateChanged();
  }
}
