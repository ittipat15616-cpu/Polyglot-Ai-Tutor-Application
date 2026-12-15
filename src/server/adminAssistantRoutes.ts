import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import { GoogleGenAI, LiveServerMessage, Modality, ThinkingLevel, Type } from "@google/genai";
import {
  generateContentWithByokFallback,
  LIVE_PRIMARY_MODEL,
  LIVE_TPM_FALLBACK_MODELS,
} from "./byokGeminiHelper";

function parseJsonSafely<T>(rawText: string, fallback: T): T {
  if (!rawText || typeof rawText !== "string") return fallback;
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {}
    }
    return fallback;
  }
}

export interface AdminAssistantDeps {
  db: any;
  requireFirebaseAuth: (req: Request, res: Response, next: NextFunction) => void;
  authCheckLimiter: any;
  isServerAdmin: (user: any) => boolean;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean; name?: string } | null>;
  getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
}

export interface AdminCallTranscriptEntry {
  id: string;
  speakerUid: string;
  speakerName: string;
  speakerEmail?: string;
  role: "admin" | "gemini";
  text: string;
  timestamp: number;
}

export interface LiveBusinessSnapshot {
  generatedAt: number;
  totalUsers: number;
  paidOrActiveUsers: number;
  revenue30dThb: number;
  recentSlipCount30d: number;
  funnel7d: {
    visits: number;
    signupsOrLogins: number;
    featureActive: number;
    paywallOpened: number;
    paymentSubmitted: number;
    paymentSucceeded: number;
    topFeatures: Array<{ key: string; count: number }>;
  };
  unresolvedErrorsCount: number;
  recentUnresolvedErrors: Array<{ source: string; route: string; message: string; count: number }>;
  openKaraokeReportsCount: number;
  openActionItemsCount: number;
  openActionItemsPreview: Array<{ title: string; priority: string; status: string; assigneeName?: string }>;
}

const ADMIN_ROOM_ID = "admin-hq";

interface RoomParticipant {
  peerId: string;
  uid: string;
  name: string;
  email: string;
  ws: WebSocket;
  joinedAt: number;
  isMuted: boolean;
  transcribeSession?: any;
}

interface AdminMeetingRoomState {
  activeCallId: string | null;
  title: string;
  startedAt: number | null;
  aiMode: "listening_only" | "gemini_speaking";
  aiTriggeredBy: string | null;
  aiSession: any | null;
  aiOutputBuffer: string;
  participants: Map<string, RoomParticipant>;
  transcript: AdminCallTranscriptEntry[];
  keyMemos: string[];
  lastMemoExtractionCount: number;
}

const adminMeetingRoom: AdminMeetingRoomState = {
  activeCallId: null,
  title: "ประชุมทีมผู้บริหาร Polyglot AI",
  startedAt: null,
  aiMode: "listening_only",
  aiTriggeredBy: null,
  aiSession: null,
  aiOutputBuffer: "",
  participants: new Map(),
  transcript: [],
  keyMemos: [],
  lastMemoExtractionCount: 0,
};

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}

async function buildLiveBusinessSnapshot(db: any): Promise<LiveBusinessSnapshot> {
  const now = Date.now();
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

  const snapshot: LiveBusinessSnapshot = {
    generatedAt: now,
    totalUsers: 0,
    paidOrActiveUsers: 0,
    revenue30dThb: 0,
    recentSlipCount30d: 0,
    funnel7d: {
      visits: 0,
      signupsOrLogins: 0,
      featureActive: 0,
      paywallOpened: 0,
      paymentSubmitted: 0,
      paymentSucceeded: 0,
      topFeatures: [],
    },
    unresolvedErrorsCount: 0,
    recentUnresolvedErrors: [],
    openKaraokeReportsCount: 0,
    openActionItemsCount: 0,
    openActionItemsPreview: [],
  };

  if (!db) return snapshot;

  try {
    const [usersSnap, slipsSnap, analyticsSnap, errorsSnap, reportsSnap, tasksSnap] =
      await Promise.all([
        db.collection("users").limit(400).get().catch(() => null),
        db
          .collection("verified_slips")
          .orderBy("verifiedAt", "desc")
          .limit(120)
          .get()
          .catch(() => null),
        db
          .collection("daily_analytics")
          .orderBy("updatedAt", "desc")
          .limit(7)
          .get()
          .catch(() => null),
        db
          .collection("system_error_logs")
          .where("resolved", "==", false)
          .limit(20)
          .get()
          .catch(() => null),
        db
          .collection("karaoke_reports")
          .where("status", "==", "open")
          .limit(20)
          .get()
          .catch(() => null),
        db
          .collection("admin_action_items")
          .orderBy("updatedAt", "desc")
          .limit(40)
          .get()
          .catch(() => null),
      ]);

    if (usersSnap) {
      snapshot.totalUsers = usersSnap.size;
    }

    if (slipsSnap) {
      const paidUserIds = new Set<string>();
      for (const doc of slipsSnap.docs) {
        const d = doc.data() || {};
        if (typeof d.verifiedAt === "number" && d.verifiedAt >= thirtyDaysAgo) {
          snapshot.revenue30dThb += Number(d.amount || 0);
          snapshot.recentSlipCount30d += 1;
          if (d.userId) paidUserIds.add(String(d.userId));
        }
      }
      snapshot.paidOrActiveUsers = paidUserIds.size;
    }

    if (analyticsSnap) {
      const featureTotals: Record<string, number> = {};
      for (const doc of analyticsSnap.docs) {
        const d = doc.data() || {};
        snapshot.funnel7d.visits += Number(d.visits || 0);
        snapshot.funnel7d.signupsOrLogins += Number(d.signups_or_logins || 0);
        snapshot.funnel7d.featureActive += Number(d.feature_active || 0);
        snapshot.funnel7d.paywallOpened += Number(d.paywall_opened || 0);
        snapshot.funnel7d.paymentSubmitted += Number(d.payment_submitted || 0);
        snapshot.funnel7d.paymentSucceeded += Number(d.payment_succeeded || 0);
        if (d.features && typeof d.features === "object") {
          for (const [k, v] of Object.entries(d.features)) {
            featureTotals[k] = (featureTotals[k] || 0) + Number(v || 0);
          }
        }
      }
      snapshot.funnel7d.topFeatures = Object.entries(featureTotals)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([key, count]) => ({ key, count }));
    }

    if (errorsSnap) {
      snapshot.unresolvedErrorsCount = errorsSnap.size;
      snapshot.recentUnresolvedErrors = errorsSnap.docs.slice(0, 8).map((doc: any) => {
        const d = doc.data() || {};
        return {
          source: String(d.source || "server"),
          route: String(d.route || "-").slice(0, 80),
          message: String(d.message || "").slice(0, 160),
          count: Number(d.count || 1),
        };
      });
    }

    if (reportsSnap) {
      snapshot.openKaraokeReportsCount = reportsSnap.size;
    }

    if (tasksSnap) {
      const openTasks = tasksSnap.docs
        .map((doc: any) => doc.data() || {})
        .filter((t: any) => t.status !== "done");
      snapshot.openActionItemsCount = openTasks.length;
      snapshot.openActionItemsPreview = openTasks.slice(0, 10).map((t: any) => ({
        title: String(t.title || "").slice(0, 120),
        priority: String(t.priority || "medium"),
        status: String(t.status || "todo"),
        assigneeName: t.assigneeName ? String(t.assigneeName).slice(0, 60) : undefined,
      }));
    }
  } catch (err) {
    console.warn("[AdminAssistant] Live snapshot partial fetch warning:", err);
  }

  return snapshot;
}

async function buildUnifiedAdminMemoryContext(
  db: any,
  currentCallTranscript?: AdminCallTranscriptEntry[],
  currentKeyMemos?: string[]
): Promise<{ snapshot: LiveBusinessSnapshot; promptBlock: string }> {
  const snapshot = await buildLiveBusinessSnapshot(db);

  let recentMessagesText = "ยังไม่มีประวัติแชททีมก่อนหน้า";
  let pastCallsText = "ยังไม่มีประวัติการประชุมทีมก่อนหน้า";

  if (db) {
    try {
      const [msgSnap, callSnap] = await Promise.all([
        db.collection("admin_team_messages").orderBy("createdAt", "desc").limit(30).get().catch(() => null),
        db.collection("admin_call_history").orderBy("endedAt", "desc").limit(5).get().catch(() => null),
      ]);

      if (msgSnap && !msgSnap.empty) {
        const ordered = msgSnap.docs.map((d: any) => d.data()).reverse();
        recentMessagesText = ordered
          .map((m: any) => {
            const who = m.senderRole === "gemini" ? "Gemini" : String(m.senderName || m.senderEmail || "Admin");
            return `[${who}]: ${String(m.content || "").slice(0, 420)}`;
          })
          .join("\n");
      }

      if (callSnap && !callSnap.empty) {
        pastCallsText = callSnap.docs
          .map((doc: any, idx: number) => {
            const c = doc.data() || {};
            const dateStr = c.endedAt
              ? new Date(c.endedAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })
              : "-";
            const memos = Array.isArray(c.keyMemos) && c.keyMemos.length > 0
              ? ` | ข้อควรจำ: ${c.keyMemos.slice(0, 4).join("; ")}`
              : "";
            const decisions = Array.isArray(c.decisions) && c.decisions.length > 0
              ? ` | มติ: ${c.decisions.slice(0, 4).join("; ")}`
              : "";
            return `${idx + 1}. "${String(c.title || "ประชุมทีม")}" (${dateStr}): ${String(c.summary || "").slice(0, 400)}${decisions}${memos}`;
          })
          .join("\n");
      }
    } catch (err) {
      console.warn("[AdminAssistant] Memory fetch warning:", err);
    }
  }

  const currentCallBlock =
    currentCallTranscript && currentCallTranscript.length > 0
      ? currentCallTranscript
          .slice(-60)
          .map((t) => `[${t.role === "gemini" ? "Gemini" : t.speakerName}]: ${t.text}`)
          .join("\n")
      : "ยังไม่มีบทสนทนาในสายปัจจุบัน";

  const currentMemosBlock =
    currentKeyMemos && currentKeyMemos.length > 0
      ? currentKeyMemos.map((m, i) => `${i + 1}. ${m}`).join("\n")
      : "-";

  const topFeatStr =
    snapshot.funnel7d.topFeatures.length > 0
      ? snapshot.funnel7d.topFeatures.map((f) => `${f.key}(${f.count})`).join(", ")
      : "ยังไม่มีสถิติ";

  const errStr =
    snapshot.recentUnresolvedErrors.length > 0
      ? snapshot.recentUnresolvedErrors
          .map((e) => `[${e.source}] ${e.route}: ${e.message} (x${e.count})`)
          .join("\n")
      : "ไม่มี Error ที่ค้างอยู่";

  const openTaskStr =
    snapshot.openActionItemsPreview.length > 0
      ? snapshot.openActionItemsPreview
          .map((t) => `- [${t.priority}/${t.status}] ${t.title}${t.assigneeName ? ` (@${t.assigneeName})` : ""}`)
          .join("\n")
      : "ไม่มีงานค้างในบอร์ด";

  const promptBlock = `[REAL-TIME BUSINESS METRICS — POLYGLOT AI]
- ผู้ใช้ทั้งหมดในระบบ: ${snapshot.totalUsers} ราย
- รายได้ยืนยันแล้ว 30 วันล่าสุด: ฿${snapshot.revenue30dThb.toLocaleString()} (${snapshot.recentSlipCount30d} รายการ / ${snapshot.paidOrActiveUsers} บัญชีที่ชำระ)
- สถิติ Funnel 7 วันล่าสุด: เข้าใช้งาน ${snapshot.funnel7d.visits} · ล็อกอิน ${snapshot.funnel7d.signupsOrLogins} · ใช้งานฟีเจอร์ ${snapshot.funnel7d.featureActive} · เปิดดูแพ็กเกจ ${snapshot.funnel7d.paywallOpened} · ส่งสลิป ${snapshot.funnel7d.paymentSubmitted} · ชำระสำเร็จ ${snapshot.funnel7d.paymentSucceeded}
- ฟีเจอร์ยอดนิยม 7 วัน: ${topFeatStr}
- Error ที่ยังไม่แก้ไข: ${snapshot.unresolvedErrorsCount} รายการ
${errStr}
- รายงานเพลงชุมชนรอตรวจ: ${snapshot.openKaraokeReportsCount} รายการ
- งานทีมที่ยังไม่เสร็จ (${snapshot.openActionItemsCount} งาน):
${openTaskStr}

[ประวัติแชททีมแอดมินล่าสุด (เรียงเก่าไปใหม่)]
${recentMessagesText}

[สรุปประวัติการประชุมทีมครั้งก่อนๆ]
${pastCallsText}

[บทสนทนาในห้องคอลปัจจุบัน (ที่ AI แอบฟังและจดจำไว้)]
${currentCallBlock}

[ข้อควรจำที่จับได้ในคอลปัจจุบัน]
${currentMemosBlock}`;

  return { snapshot, promptBlock };
}

export function registerAdminAssistantRoutes(app: Express, deps: AdminAssistantDeps): void {
  const requireAdmin = (req: Request, res: Response): any | null => {
    const authUser = (req as any).authUser;
    if (!deps.isServerAdmin(authUser)) {
      res.status(403).json({ error: "สิทธิ์เฉพาะเจ้าของระบบและผู้ดูแลระบบเท่านั้นครับ" });
      return null;
    }
    return authUser;
  };

  // 1. @Gemini Mention Reply in Admin Team Chat
  app.post(
    "/api/admin/assistant/chat-reply",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      const authUser = requireAdmin(req, res);
      if (!authUser) return;

      try {
        const triggerMessage = String(req.body?.message || "").trim();
        const replyToId = typeof req.body?.replyToId === "string" ? req.body.replyToId.slice(0, 128) : undefined;
        if (!triggerMessage) {
          return res.status(400).json({ error: "กรุณาระบุข้อความที่ต้องการถาม @Gemini ครับ" });
        }

        const { promptBlock } = await buildUnifiedAdminMemoryContext(
          deps.db,
          adminMeetingRoom.transcript,
          adminMeetingRoom.keyMemos
        );

        const aiResult = await generateContentWithByokFallback({
          useByokQuota: false,
          serverDefaultModel: "gemini-4-hydrogen",
          serverThinkingLevel: ThinkingLevel.LOW,
          getServerClient: deps.getServerGeminiClient,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `ข้อความล่าสุดจากแอดมิน (${authUser.name || authUser.email}): "${triggerMessage.slice(0, 2000)}"\n\nตอบกลับในฐานะ AI Business Assistant & Co-Founder ของ Polyglot AI โดยอ้างอิงข้อมูลจริงและบริบทแชท/การประชุมข้างต้นเท่านั้น`,
                },
              ],
            },
          ],
          config: {
            systemInstruction: `คุณคือ "Gemini Business Assistant" ผู้ช่วยบริหารธุรกิจและผลิตภัณฑ์สำหรับเจ้าของและทีมแอดมินของ Polyglot AI
- ตอบเป็นภาษาไทยที่เฉียบคม เป็นระบบ อ้างอิงตัวเลขจริงจากข้อมูลที่ให้ไว้เท่านั้น (ห้ามแต่งตัวเลขที่ไม่มีในข้อมูล)
- จำบริบทแชททีมและประวัติการประชุมครั้งก่อนๆ เพื่อตอบต่อเนื่องได้ทันที
- ส่งคืน JSON ตาม schema: { "reply": "ข้อความตอบกลับที่อ่านง่าย ชัดเจน", "suggestedTasks": [{ "title": "...", "description": "...", "priority": "high|medium|low" }] } (suggestedTasks ใส่เฉพาะเมื่อมีงานที่ควรทำต่อ 0-3 ข้อ)`,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                reply: { type: Type.STRING },
                suggestedTasks: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      description: { type: Type.STRING },
                      priority: { type: Type.STRING },
                    },
                    required: ["title"],
                  },
                },
              },
              required: ["reply"],
            },
          },
        });

        const parsed = parseJsonSafely<{
          reply?: string;
          suggestedTasks?: Array<{ title: string; description?: string; priority?: string }>;
        }>(aiResult.text, { reply: aiResult.text });

        const replyText = String(parsed?.reply || aiResult.text || "รับทราบครับ").trim().slice(0, 7800);
        const suggestedTasks = Array.isArray(parsed?.suggestedTasks)
          ? parsed.suggestedTasks.slice(0, 5).map((t) => ({
              title: String(t?.title || "").trim().slice(0, 220),
              description: String(t?.description || "").trim().slice(0, 800),
              priority:
                t?.priority === "high" || t?.priority === "low" ? t.priority : "medium",
            })).filter((t) => t.title.length > 0)
          : [];

        const msgId = `gemini_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
        const createdAt = Date.now();
        const geminiMessageDoc: Record<string, any> = {
          id: msgId,
          senderUid: "gemini_business_assistant",
          senderName: "Gemini Business AI",
          senderEmail: "assistant@polyglot.internal",
          senderRole: "gemini",
          content: replyText,
          hasGeminiMention: false,
          createdAt,
        };
        if (replyToId) geminiMessageDoc.replyToId = replyToId;
        if (suggestedTasks.length > 0) geminiMessageDoc.suggestedTasks = suggestedTasks;

        if (deps.db) {
          await deps.db.collection("admin_team_messages").doc(msgId).set(geminiMessageDoc);
        }

        return res.json({
          ok: true,
          message: geminiMessageDoc,
          modelUsed: aiResult.modelUsed,
        });
      } catch (err: any) {
        console.error("[AdminAssistant /chat-reply] Error:", err?.message || err);
        return res.status(503).json({
          error: "ไม่สามารถเรียก Gemini Business Assistant ตอบแชทได้ชั่วคราว กรุณาลองใหม่อีกครั้งครับ",
        });
      }
    }
  );

  // 2. 1-Click CEO Executive Brief
  app.post(
    "/api/admin/assistant/ceo-brief",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      const authUser = requireAdmin(req, res);
      if (!authUser) return;

      try {
        const { snapshot, promptBlock } = await buildUnifiedAdminMemoryContext(
          deps.db,
          adminMeetingRoom.transcript,
          adminMeetingRoom.keyMemos
        );

        const aiResult = await generateContentWithByokFallback({
          useByokQuota: false,
          serverDefaultModel: "gemini-4-hydrogen",
          serverThinkingLevel: ThinkingLevel.LOW,
          getServerClient: deps.getServerGeminiClient,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `สร้างรายงาน "สรุปภาพรวมธุรกิจสำหรับผู้บริหารวันนี้ (CEO Daily Brief)" จากข้อมูลสดด้านล่าง:\n\n${promptBlock}`,
                },
              ],
            },
          ],
          config: {
            systemInstruction: `คุณคือ Chief Operating Officer & Growth Strategist ของ Polyglot AI
วิเคราะห์จากตัวเลขจริงที่ให้มาเท่านั้น (ห้ามกุตัวเลขใหม่) แล้วตอบเป็น JSON ตาม schema:
- headline: พาดหัวสรุปสถานการณ์สั้น 1 ประโยค
- executiveSummary: สรุปภาพรวม 2-3 ประโยค
- urgentIssues: รายการปัญหาเร่งด่วนที่ควรจัดการก่อน (1-3 ข้อ)
- growthOpportunities: โอกาสเพิ่มยอดขายหรือ Retention จากตัวเลข Funnel/ฟีเจอร์ (1-3 ข้อ)
- recommendedTasks: งานที่แนะนำให้สร้างเข้า Action Items Board (1-3 งาน)`,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                headline: { type: Type.STRING },
                executiveSummary: { type: Type.STRING },
                urgentIssues: { type: Type.ARRAY, items: { type: Type.STRING } },
                growthOpportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
                recommendedTasks: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      description: { type: Type.STRING },
                      priority: { type: Type.STRING },
                    },
                    required: ["title"],
                  },
                },
              },
              required: ["headline", "executiveSummary"],
            },
          },
        });

        const parsed = parseJsonSafely<any>(aiResult.text, {
          headline: "ภาพรวมธุรกิจ Polyglot AI ล่าสุด",
          executiveSummary: aiResult.text,
          urgentIssues: [],
          growthOpportunities: [],
          recommendedTasks: [],
        });

        return res.json({
          ok: true,
          generatedAt: Date.now(),
          modelUsed: aiResult.modelUsed,
          snapshot,
          brief: {
            headline: String(parsed?.headline || "สรุปภาพรวมธุรกิจ Polyglot AI"),
            executiveSummary: String(parsed?.executiveSummary || ""),
            urgentIssues: Array.isArray(parsed?.urgentIssues) ? parsed.urgentIssues.slice(0, 4) : [],
            growthOpportunities: Array.isArray(parsed?.growthOpportunities)
              ? parsed.growthOpportunities.slice(0, 4)
              : [],
            recommendedTasks: Array.isArray(parsed?.recommendedTasks)
              ? parsed.recommendedTasks.slice(0, 4).map((t: any) => ({
                  title: String(t?.title || "").slice(0, 220),
                  description: String(t?.description || "").slice(0, 800),
                  priority: t?.priority === "high" || t?.priority === "low" ? t.priority : "medium",
                }))
              : [],
          },
        });
      } catch (err: any) {
        console.error("[AdminAssistant /ceo-brief] Error:", err?.message || err);
        return res.status(503).json({ error: "ไม่สามารถสร้างรายงานสรุปธุรกิจได้ชั่วคราวครับ" });
      }
    }
  );

  // 3. Summarize Completed Admin Call & Persist Permanent Meeting Record
  app.post(
    "/api/admin/assistant/summarize-call",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      const authUser = requireAdmin(req, res);
      if (!authUser) return;

      try {
        const rawTitle = String(req.body?.title || adminMeetingRoom.title || "ประชุมทีมผู้บริหาร").trim().slice(0, 180);
        const startedAt = Number(req.body?.startedAt || adminMeetingRoom.startedAt || Date.now() - 60_000);
        const endedAt = Date.now();
        const durationSeconds = Math.max(0, Math.min(86400, Math.round((endedAt - startedAt) / 1000)));
        const incomingTranscript: AdminCallTranscriptEntry[] = Array.isArray(req.body?.transcript) && req.body.transcript.length > 0
          ? req.body.transcript
          : adminMeetingRoom.transcript;
        const incomingParticipants: string[] = Array.isArray(req.body?.participants) && req.body.participants.length > 0
          ? req.body.participants.map((p: any) => String(p).slice(0, 100)).slice(0, 20)
          : Array.from(adminMeetingRoom.participants.values()).map((p) => p.name);

        const cleanTranscript = incomingTranscript.slice(-300).map((t) => ({
          id: String(t.id || crypto.randomBytes(4).toString("hex")).slice(0, 64),
          speakerUid: String(t.speakerUid || "unknown").slice(0, 128),
          speakerName: String(t.speakerName || "Admin").slice(0, 120),
          role: t.role === "gemini" ? "gemini" : "admin",
          text: String(t.text || "").slice(0, 1500),
          timestamp: Number(t.timestamp || endedAt),
        }));

        const transcriptText =
          cleanTranscript.length > 0
            ? cleanTranscript.map((t) => `[${t.role === "gemini" ? "Gemini" : t.speakerName}]: ${t.text}`).join("\n")
            : "ไม่มีบทสนทนาที่ถูกบันทึกไว้ในสายนี้";

        const aiResult = await generateContentWithByokFallback({
          useByokQuota: false,
          serverDefaultModel: "gemini-4-hydrogen",
          serverThinkingLevel: ThinkingLevel.LOW,
          getServerClient: deps.getServerGeminiClient,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `หัวข้อประชุม: ${rawTitle}\nผู้เข้าร่วม: ${incomingParticipants.join(", ") || authUser.name || authUser.email}\n\nบันทึกบทพูดทั้งหมด:\n${transcriptText}`,
                },
              ],
            },
          ],
          config: {
            systemInstruction: `คุณคือเลขานุการผู้บริหาร AI ของ Polyglot AI สรุปการประชุมทีมจากบทพูดข้างต้นอย่างแม่นยำเป็นภาษาไทยในรูปแบบ JSON:
- summary: บทสรุปการประชุมกระชับชัดเจน
- decisions: มติหรือข้อตกลงที่ทีมเห็นตรงกัน (array of string)
- keyMemos: ข้อควรจำสำคัญที่ต้องจำไว้สำหรับคอลครั้งหน้า (array of string)
- extractedTasks: รายการงาน Action Items พร้อมผู้รับผิดชอบถ้ามีการเอ่ยถึง (array of { title, description, assigneeName, priority })`,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                decisions: { type: Type.ARRAY, items: { type: Type.STRING } },
                keyMemos: { type: Type.ARRAY, items: { type: Type.STRING } },
                extractedTasks: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      description: { type: Type.STRING },
                      assigneeName: { type: Type.STRING },
                      priority: { type: Type.STRING },
                    },
                    required: ["title"],
                  },
                },
              },
              required: ["summary"],
            },
          },
        });

        const parsed = parseJsonSafely<any>(aiResult.text, {
          summary: aiResult.text || "สรุปการประชุมเรียบร้อยแล้ว",
          decisions: [],
          keyMemos: adminMeetingRoom.keyMemos.slice(0, 10),
          extractedTasks: [],
        });

        const callId = sanitizeId(
          String(req.body?.callId || adminMeetingRoom.activeCallId || `call_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`)
        );

        const decisions = Array.isArray(parsed?.decisions)
          ? parsed.decisions.map((s: any) => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 20)
          : [];
        const mergedMemos = Array.from(
          new Set([
            ...(Array.isArray(parsed?.keyMemos) ? parsed.keyMemos.map((s: any) => String(s).trim()) : []),
            ...adminMeetingRoom.keyMemos,
          ])
        )
          .filter(Boolean)
          .map((s) => s.slice(0, 300))
          .slice(0, 25);

        const extractedTasks = Array.isArray(parsed?.extractedTasks)
          ? parsed.extractedTasks
              .slice(0, 15)
              .map((t: any) => ({
                title: String(t?.title || "").trim().slice(0, 220),
                description: String(t?.description || "").trim().slice(0, 800),
                assigneeName: t?.assigneeName ? String(t.assigneeName).trim().slice(0, 100) : "",
                priority: t?.priority === "high" || t?.priority === "low" ? t.priority : "medium",
              }))
              .filter((t: any) => t.title.length > 0)
          : [];

        const callDoc = {
          id: callId,
          title: rawTitle,
          startedAt,
          endedAt,
          durationSeconds,
          participants: incomingParticipants.length > 0 ? incomingParticipants : [authUser.name || authUser.email || "Admin"],
          summary: String(parsed?.summary || "บันทึกการประชุมแล้ว").slice(0, 5800),
          decisions,
          keyMemos: mergedMemos,
          transcript: cleanTranscript,
          extractedTasks,
          createdByUid: authUser.uid,
          createdAt: endedAt,
          updatedAt: endedAt,
        };

        if (deps.db) {
          await deps.db.collection("admin_call_history").doc(callId).set(callDoc);

          // Also post a clean meeting recap card into admin_team_messages so team chat has full context
          const recapMsgId = `recap_${callId}`.slice(0, 120);
          const recapLines = [
            `สรุปการประชุม: ${rawTitle}`,
            callDoc.summary,
            decisions.length > 0 ? `มติที่ประชุม:\n- ${decisions.join("\n- ")}` : "",
            mergedMemos.length > 0 ? `ข้อควรจำ:\n- ${mergedMemos.slice(0, 5).join("\n- ")}` : "",
          ].filter(Boolean);

          await deps.db.collection("admin_team_messages").doc(recapMsgId).set({
            id: recapMsgId,
            senderUid: "gemini_business_assistant",
            senderName: "Gemini Business AI",
            senderEmail: "assistant@polyglot.internal",
            senderRole: "gemini",
            content: recapLines.join("\n\n").slice(0, 7800),
            hasGeminiMention: false,
            linkedCallId: callId,
            suggestedTasks: extractedTasks.slice(0, 8),
            createdAt: endedAt,
          });
        }

        // Reset in-memory transcript/memos after archiving if requested
        if (req.body?.resetRoom !== false) {
          adminMeetingRoom.transcript = [];
          adminMeetingRoom.keyMemos = [];
          adminMeetingRoom.lastMemoExtractionCount = 0;
          adminMeetingRoom.activeCallId = null;
          adminMeetingRoom.startedAt = null;
        }

        return res.json({ ok: true, callRecord: callDoc });
      } catch (err: any) {
        console.error("[AdminAssistant /summarize-call] Error:", err?.message || err);
        return res.status(503).json({ error: "ไม่สามารถสรุปและบันทึกการประชุมได้ชั่วคราวครับ" });
      }
    }
  );

  // 4. Safe Assisted Action: Draft Announcement (requires Admin review before publishing)
  app.post(
    "/api/admin/assistant/draft-announcement",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      const authUser = requireAdmin(req, res);
      if (!authUser) return;

      try {
        const topic = String(req.body?.topic || "").trim().slice(0, 600);
        if (!topic) {
          return res.status(400).json({ error: "กรุณาระบุหัวข้อประกาศที่ต้องการให้ช่วยร่างครับ" });
        }

        const aiResult = await generateContentWithByokFallback({
          useByokQuota: false,
          serverDefaultModel: "gemini-3.5-flash-lite",
          getServerClient: deps.getServerGeminiClient,
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `ร่างประกาศแจ้งข่าวสารถึงผู้ใช้แอป Polyglot AI หัวข้อ: "${topic}" ให้ดูเป็นมืออาชีพ กระชับ อ่านง่าย เป็นมิตร พร้อมหัวข้อและเนื้อหา`,
                },
              ],
            },
          ],
        });

        return res.json({
          ok: true,
          draft: aiResult.text,
          modelUsed: aiResult.modelUsed,
        });
      } catch (err: any) {
        console.error("[AdminAssistant /draft-announcement] Error:", err?.message || err);
        return res.status(503).json({ error: "ไม่สามารถร่างประกาศได้ชั่วคราวครับ" });
      }
    }
  );
}

// ── Real-Time Admin Voice Meeting Room WebSocket Hub (/ws/admin-meeting) ──

function broadcastToAdminRoom(payload: Record<string, any>, excludePeerId?: string) {
  const serialized = JSON.stringify(payload);
  for (const [peerId, participant] of adminMeetingRoom.participants.entries()) {
    if (excludePeerId && peerId === excludePeerId) continue;
    if (participant.ws.readyState === 1) {
      try {
        participant.ws.send(serialized);
      } catch {}
    }
  }
}

function getSerializedParticipants() {
  return Array.from(adminMeetingRoom.participants.values()).map((p) => ({
    peerId: p.peerId,
    uid: p.uid,
    name: p.name,
    email: p.email,
    isMuted: p.isMuted,
    joinedAt: p.joinedAt,
  }));
}

function broadcastRoomState() {
  broadcastToAdminRoom({
    type: "room_state",
    roomId: ADMIN_ROOM_ID,
    activeCallId: adminMeetingRoom.activeCallId,
    title: adminMeetingRoom.title,
    startedAt: adminMeetingRoom.startedAt,
    aiMode: adminMeetingRoom.aiMode,
    aiTriggeredBy: adminMeetingRoom.aiTriggeredBy,
    participants: getSerializedParticipants(),
    transcript: adminMeetingRoom.transcript.slice(-120),
    keyMemos: adminMeetingRoom.keyMemos.slice(-20),
  });
}

async function stopRoomGeminiLiveSession(reason?: string) {
  if (adminMeetingRoom.aiSession) {
    try {
      adminMeetingRoom.aiSession.close();
    } catch {}
    adminMeetingRoom.aiSession = null;
  }

  // Commit buffered Gemini response to transcript so future prompts & minutes never forget what Gemini said
  const spoken = adminMeetingRoom.aiOutputBuffer.trim();
  adminMeetingRoom.aiOutputBuffer = "";
  if (spoken) {
    const entry: AdminCallTranscriptEntry = {
      id: `gem_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
      speakerUid: "gemini_business_assistant",
      speakerName: "Gemini Business AI",
      role: "gemini",
      text: spoken.slice(0, 1500),
      timestamp: Date.now(),
    };
    adminMeetingRoom.transcript.push(entry);
    if (adminMeetingRoom.transcript.length > 300) {
      adminMeetingRoom.transcript = adminMeetingRoom.transcript.slice(-300);
    }
    broadcastToAdminRoom({ type: "transcript_appended", entry });
  }

  adminMeetingRoom.aiMode = "listening_only";
  adminMeetingRoom.aiTriggeredBy = null;
  broadcastToAdminRoom({
    type: "ai_mode_changed",
    aiMode: "listening_only",
    aiTriggeredBy: null,
    reason,
  });
}

async function maybeExtractLiveKeyMemos(deps: AdminAssistantDeps) {
  const count = adminMeetingRoom.transcript.length;
  if (count < 4 || count - adminMeetingRoom.lastMemoExtractionCount < 5) return;
  adminMeetingRoom.lastMemoExtractionCount = count;

  try {
    const recentLines = adminMeetingRoom.transcript
      .slice(-12)
      .map((t) => `[${t.role === "gemini" ? "Gemini" : t.speakerName}]: ${t.text}`)
      .join("\n");

    const res = await generateContentWithByokFallback({
      useByokQuota: false,
      serverDefaultModel: "gemini-3.5-flash-lite",
      getServerClient: deps.getServerGeminiClient,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `สกัด "ข้อควรจำสำคัญ" สั้นๆ 1-3 ข้อ (เฉพาะประเด็นสำคัญ/ตัวเลข/คำตัดสินใจใหม่) จากบทสนทนาประชุมทีมล่าสุด:\n${recentLines}`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            memos: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ["memos"],
        },
      },
    });

    const parsed = parseJsonSafely<{ memos?: string[] }>(res.text, { memos: [] });
    if (Array.isArray(parsed?.memos) && parsed.memos.length > 0) {
      let changed = false;
      for (const m of parsed.memos) {
        const clean = String(m || "").trim().slice(0, 220);
        if (clean && !adminMeetingRoom.keyMemos.includes(clean)) {
          adminMeetingRoom.keyMemos.push(clean);
          changed = true;
        }
      }
      if (adminMeetingRoom.keyMemos.length > 20) {
        adminMeetingRoom.keyMemos = adminMeetingRoom.keyMemos.slice(-20);
      }
      if (changed) {
        broadcastToAdminRoom({
          type: "key_memos_updated",
          keyMemos: adminMeetingRoom.keyMemos,
        });
      }
    }
  } catch {
    // Non-blocking background memo extraction
  }
}

async function startRoomGeminiLiveSession(
  triggeredByName: string,
  deps: AdminAssistantDeps
): Promise<void> {
  if (adminMeetingRoom.aiSession) {
    await stopRoomGeminiLiveSession();
  }

  adminMeetingRoom.aiMode = "gemini_speaking";
  adminMeetingRoom.aiTriggeredBy = triggeredByName;
  adminMeetingRoom.aiOutputBuffer = "";
  broadcastToAdminRoom({
    type: "ai_mode_changed",
    aiMode: "gemini_speaking",
    aiTriggeredBy: triggeredByName,
  });

  const { promptBlock } = await buildUnifiedAdminMemoryContext(
    deps.db,
    adminMeetingRoom.transcript,
    adminMeetingRoom.keyMemos
  );

  const liveAi = deps.getServerLiveGeminiClient("v1beta");
  const models = Array.from(new Set([LIVE_PRIMARY_MODEL, ...LIVE_TPM_FALLBACK_MODELS]));

  let connected: any = null;
  for (const model of models) {
    try {
      const isGemini4 = model.startsWith("gemini-4-");
      const cfg: Record<string, any> = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: `คุณคือ "Gemini Business Assistant" ผู้ช่วยผู้บริหารที่กำลังเข้าร่วมประชุมเสียงกับเจ้าของและทีมแอดมิน Polyglot AI
ขณะนี้ ${triggeredByName} กดปุ่มเรียกคุณขึ้นมาพูดโต้ตอบกลางวงประชุม
กฎสำคัญ:
1. คุณได้รับข้อมูลธุรกิจแบบ Real-Time + ประวัติแชททีม + สรุปการประชุมครั้งก่อนๆ + บทสนทนาทั้งหมดที่เพิ่งคุยกันในคอลนี้แล้ว — นำมาอ้างอิงให้ถูกบริบททันที
2. พูดภาษาไทยกระชับ ชัดเจน แบบคู่คิดผู้บริหาร (2–4 ประโยคต่อรอบ เว้นแต่ทีมถามเชิงลึก) ห้ามกุตัวเลขที่ไม่มีในข้อมูล
3. หากทีมถามต่อสามารถโต้ตอบสดได้ทันที จนกว่าทีมจะกดปุ่มให้คุณกลับไปโหมดฟังอย่างเดียว

${promptBlock}`,
      };
      if (isGemini4) {
        cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }

      connected = await liveAi.live.connect({
        model,
        config: cfg as any,
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.modelTurn?.parts) {
              for (const part of content.modelTurn.parts) {
                if (part.inlineData?.data) {
                  broadcastToAdminRoom({
                    type: "gemini_audio",
                    data: part.inlineData.data,
                  });
                }
              }
            }
            if (content?.interrupted) {
              broadcastToAdminRoom({ type: "gemini_interrupted" });
            }
            if (content?.outputTranscription?.text) {
              adminMeetingRoom.aiOutputBuffer += content.outputTranscription.text;
              broadcastToAdminRoom({
                type: "gemini_live_transcript",
                text: adminMeetingRoom.aiOutputBuffer,
              });
            }
            if (content?.turnComplete && adminMeetingRoom.aiOutputBuffer.trim()) {
              const spoken = adminMeetingRoom.aiOutputBuffer.trim();
              adminMeetingRoom.aiOutputBuffer = "";
              const entry: AdminCallTranscriptEntry = {
                id: `gem_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
                speakerUid: "gemini_business_assistant",
                speakerName: "Gemini Business AI",
                role: "gemini",
                text: spoken.slice(0, 1500),
                timestamp: Date.now(),
              };
              adminMeetingRoom.transcript.push(entry);
              broadcastToAdminRoom({ type: "transcript_appended", entry });
            }
          },
          onerror: (err: any) => {
            console.error("[AdminMeeting Live] Gemini error:", err?.message || err);
          },
          onclose: () => {
            if (adminMeetingRoom.aiMode === "gemini_speaking") {
              void stopRoomGeminiLiveSession("upstream_closed");
            }
          },
        },
      });
      break;
    } catch (err: any) {
      console.warn(`[AdminMeeting Live] Model ${model} failed:`, err?.message || err);
    }
  }

  if (!connected) {
    await stopRoomGeminiLiveSession("connect_failed");
    broadcastToAdminRoom({
      type: "error",
      message: "ไม่สามารถเชื่อมต่อเสียง Gemini Live ได้ชั่วคราว ระบบกลับสู่โหมดฟังอย่างเดียวครับ",
    });
    return;
  }

  adminMeetingRoom.aiSession = connected;

  // Prompt Gemini Live to acknowledge context and respond to the latest discussion right away
  try {
    connected.sendClientContent({
      turns: [
        {
          role: "user",
          parts: [
            {
              text: `[TEAM_SUMMON] ${triggeredByName} เพิ่งกดปุ่มเรียกคุณขึ้นมาพูดในห้องประชุม หากในบทสนทนาล่าสุดมีคำถามหรือประเด็นค้างอยู่ให้ตอบหรือให้ความเห็นทันที หรือถ้ายังไม่มีคำถามเฉพาะเจาะจงให้ขานรับสั้นๆ ว่าพร้อมช่วยวิเคราะห์แล้วครับ`,
            },
          ],
        },
      ],
      turnComplete: true,
    });
  } catch {}
}

export async function handleAdminMeetingConnection(
  clientWs: WebSocket,
  req: IncomingMessage,
  deps: AdminAssistantDeps
): Promise<void> {
  const pingInterval = setInterval(() => {
    if (clientWs.readyState === 1) {
      try {
        clientWs.ping();
      } catch {}
    }
  }, 15_000);

  let closed = false;

  // Wait up to 10s for encrypted initial auth frame
  const authFrame = await new Promise<{
    idToken: string;
    displayName?: string;
    title?: string;
  } | null>((resolve) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 10_000);

    const onEarlyClose = () => {
      closed = true;
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(null);
      }
    };

    const onFirstMsg = (raw: any) => {
      try {
        const parsed = JSON.parse(raw.toString());
        if (parsed?.type === "auth" && typeof parsed.idToken === "string") {
          settled = true;
          clearTimeout(timeout);
          clientWs.off("message", onFirstMsg);
          clientWs.off("close", onEarlyClose);
          resolve({
            idToken: parsed.idToken.trim(),
            displayName: typeof parsed.displayName === "string" ? parsed.displayName.trim().slice(0, 80) : undefined,
            title: typeof parsed.title === "string" ? parsed.title.trim().slice(0, 160) : undefined,
          });
        }
      } catch {}
    };

    clientWs.on("message", onFirstMsg);
    clientWs.once("close", onEarlyClose);
  });

  if (closed || !authFrame?.idToken) {
    clearInterval(pingInterval);
    try {
      clientWs.close();
    } catch {}
    return;
  }

  const verifiedUser = await deps.verifyFirebaseIdToken(authFrame.idToken);
  if (!verifiedUser || !deps.isServerAdmin(verifiedUser)) {
    clearInterval(pingInterval);
    if (clientWs.readyState === 1) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          message: "ห้องประชุมทีมสงวนสิทธิ์เฉพาะเจ้าของระบบและผู้ดูแลระบบเท่านั้นครับ",
        })
      );
    }
    try {
      clientWs.close();
    } catch {}
    return;
  }

  const peerId = `adm_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const participantName =
    authFrame.displayName ||
    verifiedUser.name ||
    (verifiedUser.email ? verifiedUser.email.split("@")[0] : "Admin");

  // Initialize active call metadata when first admin joins
  if (!adminMeetingRoom.activeCallId) {
    adminMeetingRoom.activeCallId = `call_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    adminMeetingRoom.startedAt = Date.now();
    adminMeetingRoom.title = authFrame.title || "ประชุมทีมผู้บริหาร Polyglot AI";
  } else if (authFrame.title) {
    adminMeetingRoom.title = authFrame.title;
  }

  const participant: RoomParticipant = {
    peerId,
    uid: verifiedUser.uid,
    name: participantName,
    email: verifiedUser.email || "",
    ws: clientWs,
    joinedAt: Date.now(),
    isMuted: false,
  };

  adminMeetingRoom.participants.set(peerId, participant);

  // Send self identity & full authoritative room state immediately
  if (clientWs.readyState === 1) {
    clientWs.send(
      JSON.stringify({
        type: "joined",
        peerId,
        roomId: ADMIN_ROOM_ID,
      })
    );
  }
  broadcastRoomState();

  clientWs.on("message", async (raw: any) => {
    if (closed) return;
    try {
      const msg = JSON.parse(raw.toString());

      // 1. WebRTC Peer-to-Peer Mesh Signaling
      if (
        (msg.type === "webrtc_offer" || msg.type === "webrtc_answer" || msg.type === "webrtc_ice") &&
        typeof msg.targetPeerId === "string"
      ) {
        const target = adminMeetingRoom.participants.get(msg.targetPeerId);
        if (target && target.ws.readyState === 1) {
          target.ws.send(
            JSON.stringify({
              type: msg.type,
              fromPeerId: peerId,
              payload: msg.payload,
            })
          );
        }
        return;
      }

      // 2. Mute state sync
      if (msg.type === "mute_state") {
        participant.isMuted = Boolean(msg.isMuted);
        broadcastRoomState();
        return;
      }

      // 3. Meeting Title update
      if (msg.type === "update_title" && typeof msg.title === "string" && msg.title.trim()) {
        adminMeetingRoom.title = msg.title.trim().slice(0, 160);
        broadcastRoomState();
        return;
      }

      // 4. Passive Speaker-Attributed Transcript Entry (idempotent by entry ID)
      if (msg.type === "transcript_entry" && typeof msg.text === "string" && msg.text.trim()) {
        const entryId =
          typeof msg.id === "string" && msg.id.trim()
            ? msg.id.trim().slice(0, 64)
            : `tr_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
        if (!adminMeetingRoom.transcript.some((e) => e.id === entryId)) {
          const entry: AdminCallTranscriptEntry = {
            id: entryId,
            speakerUid: participant.uid,
            speakerName: participant.name,
            speakerEmail: participant.email,
            role: "admin",
            text: msg.text.trim().slice(0, 1200),
            timestamp: Date.now(),
          };
          adminMeetingRoom.transcript.push(entry);
          if (adminMeetingRoom.transcript.length > 300) {
            adminMeetingRoom.transcript = adminMeetingRoom.transcript.slice(-300);
          }
          broadcastToAdminRoom({ type: "transcript_appended", entry });
          void maybeExtractLiveKeyMemos(deps);
        }
        return;
      }

      // 5. Add manual Key Memo (ข้อควรจำ)
      if (msg.type === "add_key_memo" && typeof msg.memo === "string" && msg.memo.trim()) {
        const cleanMemo = msg.memo.trim().slice(0, 240);
        if (!adminMeetingRoom.keyMemos.includes(cleanMemo)) {
          adminMeetingRoom.keyMemos.push(cleanMemo);
          broadcastToAdminRoom({
            type: "key_memos_updated",
            keyMemos: adminMeetingRoom.keyMemos,
          });
        }
        return;
      }

      // 6. Exact Single-Toggle: Summon Gemini Live Voice <-> Return to Silent Passive Listening
      if (msg.type === "toggle_gemini_live") {
        const wantActive = Boolean(msg.active);
        if (wantActive && adminMeetingRoom.aiMode !== "gemini_speaking") {
          await startRoomGeminiLiveSession(participant.name, deps);
        } else if (!wantActive && adminMeetingRoom.aiMode === "gemini_speaking") {
          await stopRoomGeminiLiveSession("admin_toggled_off");
        }
        return;
      }

      // 7. Forward 16kHz PCM audio ONLY when Gemini Live is explicitly active (gemini_speaking)
      if (msg.type === "gemini_audio_in" && typeof msg.data === "string") {
        if (adminMeetingRoom.aiMode === "gemini_speaking" && adminMeetingRoom.aiSession) {
          try {
            adminMeetingRoom.aiSession.sendRealtimeInput({
              audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" },
            });
          } catch {}
        }
        return;
      }

      // 8. Optional text prompt directly to active Gemini Live in room
      if (msg.type === "gemini_text_in" && typeof msg.text === "string" && msg.text.trim()) {
        if (adminMeetingRoom.aiMode === "gemini_speaking" && adminMeetingRoom.aiSession) {
          const text = msg.text.trim().slice(0, 1000);
          const entry: AdminCallTranscriptEntry = {
            id: `tr_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
            speakerUid: participant.uid,
            speakerName: participant.name,
            speakerEmail: participant.email,
            role: "admin",
            text,
            timestamp: Date.now(),
          };
          adminMeetingRoom.transcript.push(entry);
          broadcastToAdminRoom({ type: "transcript_appended", entry });
          try {
            adminMeetingRoom.aiSession.sendClientContent({
              turns: [{ role: "user", parts: [{ text: `[${participant.name}]: ${text}` }] }],
              turnComplete: true,
            });
          } catch {}
        }
      }
    } catch (err) {
      console.warn("[AdminMeeting WS] Message error:", err);
    }
  });

  const cleanupParticipant = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingInterval);
    adminMeetingRoom.participants.delete(peerId);
    broadcastToAdminRoom({ type: "peer_left", peerId });
    broadcastRoomState();

    // If everyone left the room, ensure Gemini Live session is closed to avoid orphaned connections
    if (adminMeetingRoom.participants.size === 0 && adminMeetingRoom.aiSession) {
      void stopRoomGeminiLiveSession("room_empty");
    }
  };

  clientWs.on("close", cleanupParticipant);
  clientWs.on("error", cleanupParticipant);
}
