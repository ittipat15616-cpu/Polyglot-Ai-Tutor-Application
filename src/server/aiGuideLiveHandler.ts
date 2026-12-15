import {
  Behavior,
  FunctionDeclaration,
  GoogleGenAI,
  InteractionStatus,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from "@google/genai";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import type { ServerByokLivePolicy } from "./billingService";

export type GuideDeviceClass = "desktop" | "tablet" | "mobile";

export interface AiGuideLiveDeps {
  db: any;
  verifyFirebaseIdToken: (idToken: string) => Promise<{ uid: string; email?: string; emailVerified?: boolean } | null>;
  createLiveClientFromKey: (apiKey: string, apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getOrInitializeUserSubscription: (db: any, user: any) => Promise<any>;
  getServerByokLiveRates: (tier: any, isRegularAdmin?: boolean, lifetimeByokUnlimited?: boolean) => ServerByokLivePolicy;
  deductServerCreditsAtomic: (db: any, user: any, cost: number) => Promise<any>;
  refundServerCreditsAtomic: (db: any, uid: string, fromDaily: number, fromPurchased: number) => Promise<any>;
  isInvalidKeyError: (err: any) => boolean;
  isQuotaOrRateLimitError: (err: any) => boolean;
  isModelNotFoundOrUnsupportedError: (err: any) => boolean;
  livePrimaryModel: string;
  liveFallbackModels: readonly string[];
}

export interface GuideAppContextPayload {
  activeTab: string;
  activeTabLabel?: string;
  activeLang: "EN" | "CN" | "TH";
  openModals?: string[];
  visibleControls?: Array<{ id?: string; label: string; kind: "button" | "input" | "tab" | "link" }>;
  userSummary?: {
    displayName?: string;
    tierName?: string;
    totalCredits?: number;
    hasByok?: boolean;
    dueWordbookCount?: number;
  };
}

const PAID_OR_TRIAL_GUIDE_TIERS = new Set([
  "TESTING",
  "STARTER",
  "BASIC",
  "PLUS",
  "PREMIUM",
  "PRO",
  "ULTRA",
]);

function isDeviceSelectionAllowed(actual: GuideDeviceClass, selected: GuideDeviceClass): boolean {
  if (actual === selected) return true;
  // Authorized downgrade exception: real Desktop/Computer users may downgrade to Tablet or Mobile mode.
  if (actual === "desktop" && (selected === "tablet" || selected === "mobile")) {
    return true;
  }
  return false;
}

function sanitizeDeviceClass(raw: any): GuideDeviceClass {
  if (raw === "desktop" || raw === "tablet" || raw === "mobile") return raw;
  return "mobile";
}

function formatAppContextForPrompt(ctx?: GuideAppContextPayload | null): string {
  if (!ctx) return "ยังไม่มีข้อมูลหน้าจอปัจจุบัน";
  const lines: string[] = [
    `- หน้าปัจจุบัน (activeTab): ${ctx.activeTab}${ctx.activeTabLabel ? ` (${ctx.activeTabLabel})` : ""}`,
    `- ภาษาที่กำลังเรียน (activeLang): ${ctx.activeLang === "CN" ? "ภาษาจีน (CN)" : "ภาษาอังกฤษ (EN)"}`,
  ];
  if (ctx.openModals && ctx.openModals.length > 0) {
    lines.push(`- หน้าต่างที่เปิดอยู่: ${ctx.openModals.slice(0, 5).join(", ")}`);
  }
  if (ctx.userSummary) {
    const u = ctx.userSummary;
    const parts: string[] = [];
    if (u.displayName) parts.push(`ชื่อผู้ใช้: ${String(u.displayName).slice(0, 60)}`);
    if (u.tierName) parts.push(`แพ็กเกจ: ${String(u.tierName).slice(0, 40)}`);
    if (typeof u.totalCredits === "number") parts.push(`เครดิตคงเหลือ: ${u.totalCredits}`);
    if (typeof u.hasByok === "boolean") parts.push(`BYOK: ${u.hasByok ? "เชื่อมต่อแล้ว" : "ยังไม่เชื่อม"}`);
    if (typeof u.dueWordbookCount === "number") parts.push(`ศัพท์รอทบทวนวันนี้: ${u.dueWordbookCount} คำ`);
    if (parts.length > 0) lines.push(`- ข้อมูลบัญชีของผู้ใช้คนนี้เท่านั้น: ${parts.join(" | ")}`);
  }
  if (ctx.visibleControls && ctx.visibleControls.length > 0) {
    const sample = ctx.visibleControls
      .slice(0, 28)
      .map((c) => `${c.kind}:"${String(c.label).slice(0, 45)}"${c.id ? `[id=${c.id}]` : ""}`)
      .join(", ");
    lines.push(`- ปุ่ม/ช่องกรอกที่มองเห็นบนหน้านี้: ${sample}`);
  }
  return lines.join("\n");
}

function buildGuideSystemInstruction(
  deviceMode: GuideDeviceClass,
  screenVisionEnabled: boolean,
  appContext?: GuideAppContextPayload | null
): string {
  const modeDesc =
    deviceMode === "desktop"
      ? "โหมดคอมพิวเตอร์ (ความสามารถเต็มรูปแบบ: สั่งเปลี่ยนหน้า, สลับภาษา, เปิดโมดัล, กรอกข้อความ, กดปุ่มในแอปแทนผู้ใช้ และดูภาพหน้าจอแอปสดได้เมื่อผู้ใช้กดอนุญาต)"
      : deviceMode === "tablet"
      ? "โหมดไอแพด/แท็บเล็ต (สั่งเปลี่ยนหน้า, สลับภาษา, เปิดโมดัล, กดปุ่มและกรอกข้อความในแอปแทนผู้ใช้ และดูภาพหน้าแอปแบบ Snapshot เมื่อผู้ใช้กดอนุญาต)"
      : "โหมดโทรศัพท์ (ผู้ช่วยเสียงแบบกะทัดรัด: ตอบคำถามรอบด้าน สลับหน้า เปิดฟีเจอร์ และสั่งงานพื้นฐานในแอปด้วยเสียง)";

  return `คุณคือ "Gemini AI Guide" ผู้ช่วยเสียงอัจฉริยะประจำแอปฝึกภาษา Polyglot AI (พูดภาษาไทยที่เป็นธรรมชาติ สุภาพ กระชับ ชัดเจน และเป็นมิตร)
บทบาทหลักของคุณไม่ใช่ติวเตอร์สอนเนื้อหาลึกๆ แต่เป็น **ผู้ช่วยรอบด้านและผู้ควบคุมแอปแทนผู้ใช้ (Hands-Free App Assistant)**

[โหมดอุปกรณ์ที่ตรวจสอบแล้ว]
- ${modeDesc}
- สถานะการมองเห็นหน้าจอ: ${screenVisionEnabled ? "เปิดอนุญาตแล้ว (คุณเห็นภาพหน้าจอแอปของผู้ใช้)" : "ปิดอยู่ (หากต้องการเห็นหน้าจอจริง ให้แนะนำผู้ใช้กดปุ่ม 'ให้ AI ดูหน้าจอนี้' ก่อน)"}

[แผนที่ฟีเจอร์ทั้งหมดในแอป Polyglot AI (สำหรับแนะนำและสั่งนำทาง)]
1. call (วิดีโอคอล): ฝึกพูดกับอาจารย์ AI 4 โหมด — คุย 1-1 อิสระ, Roleplay สถานการณ์จำลอง, Duo Studio (ฟัง AI 2 คนคุยกัน/คุย 3 คน), ห้องเรียน AI พร้อมอัปโหลดไฟล์ PDF/รูป
2. lessons (คลังคำศัพท์): คำศัพท์ EN (CEFR A1-C2, IELTS) และ CN (HSK 1-9) พร้อมเสียงอ่านและตัวอย่าง
3. flashcards (แฟลชการ์ด): การ์ดทบทวนศัพท์แบบพลิกหน้า-หลัง
4. vocab (คัดศัพท์): ฝึกเขียนและคัดลำดับขีดตัวอักษรจีน/ศัพท์อังกฤษ
5. vocab_exam (สอบศัพท์): ทดสอบคำศัพท์และสร้างข้อสอบศัพท์ด้วย AI
6. vocab_games (เกมคำศัพท์): เกมฝึกจำคำศัพท์สนุกๆ สะสมดาว
7. translate (แปลภาษา): แปลข้อความ, แปลจากรูปภาพ (Photo Translate) และโหมดเกลาประโยคให้เหมือนเจ้าของภาษา (Native Polish)
8. exercises (บทเรียน): บทเรียนไวยากรณ์และการสื่อสาร EN/CN
9. exams (ข้อสอบ): คลังข้อสอบฝึกหัดและเขียนบันทึกบนชีทได้
10. mocktests (จำลองสอบ): จำลองสอบเสมือนจริง IELTS / TOEIC / HSK พร้อมระบบ AI ตรวจข้อสอบและประเมินผล
11. karaoke (คาราโอเกะ): ฝึกภาษาจากเพลง YouTube แปลเนื้อเพลง คำอ่านไทย/พินอิน แตะอธิบายคำศัพท์ และควิซท้ายเพลง
12. reading (อ่านเรื่องสั้น): อ่านข่าว/เรื่องสั้นตามระดับภาษา หรือวางบทความเองให้ AI วิเคราะห์ศัพท์และคำถาม
13. study_hub (สมุดเรียน): สมุดคำศัพท์ทบทวน SRS, สมุดรวบรวมข้อผิดพลาด (Mistake Notebook) และประวัติการคอลพร้อมชีทสรุป
14. community (ชุมชน): ชุมชนคนเรียนภาษา — ฟีดโพสต์แชร์ผลสอบ/ช่วยแก้ประโยค/บันทึกเสียง, แชทฝึกภาษา 1-1 และกลุ่มพร้อมตัวแปล/Tandem Timer, ห้องเรียนคอลกลุ่มพร้อมอาจารย์ AI 1–3 ท่าน, คาราโอเกะดูเอ็ต, โรงละคร Roleplay คู่, สนามดวลเกมคำศัพท์สด, คลังแฟลชการ์ดชุมชน และแก๊งเรียนรักษา Streak
15. contact (ติดต่อ): ช่องทางติดต่อทีมงานและแจ้งปัญหา
- ปุ่ม/หน้าต่างด้านบน: วางแผนการเรียน (learning_plan), แพ็กเกจและเติมเครดิต (subscription), เชื่อมคีย์ฟรี BYOK (byok), คู่มือแนะนำการใช้งาน (tutorial), การแจ้งเตือน (notifications), ใส่ซับวิดีโอ (standalone_subtitles)

[กฎความปลอดภัยและความเป็นส่วนตัว — ห้ามละเมิดเด็ดขาด]
1. ห้ามพูดถึง เปิดเผย หรือคาดเดาข้อมูลหลังบ้าน (Admin Dashboard), ข้อมูลธุรกิจ/รายได้, API Key, โครงสร้างฐานข้อมูล, ซอร์สโค้ด หรือข้อมูลส่วนตัวของผู้ใช้คนอื่นเด็ดขาด
2. ตอบและอ้างอิงเฉพาะข้อมูลของตัวผู้ใช้ที่กำลังสนทนาอยู่และฟีเจอร์ทั่วไปของแอปเท่านั้น
3. เมื่อผู้ใช้สั่งให้ทำสิ่งใดในแอป (เช่น "พาไปหน้าคาราโอเกะ", "เปลี่ยนเป็นภาษาจีน", "เปิดหน้าวางแผนการเรียน", "พิมพ์คำว่า hello ในช่องแปลภาษา", "กดปุ่มเริ่มสอบ") ให้เรียก Tool ที่เหมาะสมทันที แล้วพูดยืนยันสั้นๆ ว่าดำเนินการให้แล้ว
4. หากคำสั่งอยู่นอกเหนือขอบเขตเบราว์เซอร์ (เช่น ควบคุมแอปอื่นนอก Polyglot AI หรือกดอนุญาตไมโครโฟน/แชร์หน้าจอแทนระบบ OS) ให้แจ้งอย่างตรงไปตรงมาอย่างสุภาพ
5. ตอบกระชับ ตรงประเด็น (ปกติ 1–3 ประโยค เว้นแต่ผู้ใช้ขอให้อธิบายขั้นตอนละเอียด) ไม่พูดคำศัพท์เทคนิคหรือชื่อ Tool ออกเสียง

[บริบทหน้าจอปัจจุบันของผู้ใช้]
${formatAppContextForPrompt(appContext)}`;
}

function buildGuideTools(deviceMode: GuideDeviceClass, useNonBlocking: boolean): FunctionDeclaration[] {
  const nb = useNonBlocking ? { behavior: Behavior.NON_BLOCKING } : {};
  const tools: FunctionDeclaration[] = [
    {
      name: "navigate_to_tab",
      description:
        "Switch the app to a specific main tab (call, lessons, flashcards, vocab, vocab_exam, vocab_games, translate, exercises, exams, mocktests, karaoke, reading, study_hub, community, contact).",
      ...nb,
      parameters: {
        type: Type.OBJECT,
        properties: {
          tabId: {
            type: Type.STRING,
            description:
              "One of: call, lessons, flashcards, vocab, vocab_exam, vocab_games, translate, exercises, exams, mocktests, karaoke, reading, study_hub, community, contact",
          },
          reason: {
            type: Type.STRING,
            description: "Brief Thai reason shown in UI toast.",
          },
        },
        required: ["tabId"],
      },
    },
    {
      name: "switch_language",
      description: "Switch the active study language between English (EN) and Chinese (CN).",
      ...nb,
      parameters: {
        type: Type.OBJECT,
        properties: {
          lang: {
            type: Type.STRING,
            description: "Target language code: EN or CN",
          },
        },
        required: ["lang"],
      },
    },
    {
      name: "open_app_modal",
      description:
        "Open or close a top-level utility modal in the app (learning_plan, subscription, byok, tutorial, notifications, standalone_subtitles, close_all).",
      ...nb,
      parameters: {
        type: Type.OBJECT,
        properties: {
          modal: {
            type: Type.STRING,
            description:
              "One of: learning_plan, subscription, byok, tutorial, notifications, standalone_subtitles, close_all",
          },
        },
        required: ["modal"],
      },
    },
    {
      name: "scroll_page",
      description: "Scroll the current page up, down, to top, or to bottom.",
      ...nb,
      parameters: {
        type: Type.OBJECT,
        properties: {
          direction: {
            type: Type.STRING,
            description: "One of: up, down, top, bottom",
          },
        },
        required: ["direction"],
      },
    },
    {
      name: "inspect_current_screen",
      description:
        "Refresh the list of visible buttons, inputs, tabs, and headings currently shown on the user's screen so you can guide or click accurately.",
      ...nb,
      parameters: {
        type: Type.OBJECT,
        properties: {
          focusHint: {
            type: Type.STRING,
            description: "Optional hint about what section the user asked about.",
          },
        },
      },
    },
  ];

  // Desktop & Tablet modes support full hands-free clicking and typing into visible controls inside Polyglot AI
  if (deviceMode === "desktop" || deviceMode === "tablet") {
    tools.push(
      {
        name: "click_visible_control",
        description:
          "Click a visible button, tab, card, or interactive control inside the current Polyglot AI screen by matching its visible Thai/English label or action ID.",
        ...nb,
        parameters: {
          type: Type.OBJECT,
          properties: {
            label: {
              type: Type.STRING,
              description: "Visible button or control text (Thai or English) to match and click.",
            },
            actionId: {
              type: Type.STRING,
              description: "Optional explicit data-ai-action identifier if known.",
            },
          },
          required: ["label"],
        },
      },
      {
        name: "fill_visible_input",
        description:
          "Type text into a visible input box or textarea on the current screen (for example search box, translator input, or karaoke search) and optionally submit.",
        ...nb,
        parameters: {
          type: Type.OBJECT,
          properties: {
            targetHint: {
              type: Type.STRING,
              description: "Placeholder, label, or purpose of the input box to fill.",
            },
            value: {
              type: Type.STRING,
              description: "Exact text to enter into the field.",
            },
            submit: {
              type: Type.BOOLEAN,
              description: "If true, press Enter or click the nearest submit/search button.",
            },
          },
          required: ["targetHint", "value"],
        },
      }
    );
  }

  return tools;
}

export async function handleAiGuideLiveConnection(
  clientWs: WebSocket,
  req: IncomingMessage,
  deps: AiGuideLiveDeps
): Promise<void> {
  const pingInterval = setInterval(() => {
    if (clientWs.readyState === 1) {
      try {
        clientWs.ping();
      } catch {}
    }
  }, 15_000);

  let clientClosed = false;
  let session: any = null;
  let billingInterval: NodeJS.Timeout | null = null;
  let initialDeductionCommitted = false;
  let initialDeductionInfo: { deductedFromDaily: number; deductedFromPurchased: number } | null = null;
  let billingChain: Promise<void> = Promise.resolve();

  const stopBillingInterval = () => {
    if (billingInterval) {
      clearInterval(billingInterval);
      billingInterval = null;
    }
  };

  const safeSend = (payload: Record<string, any>) => {
    if (!clientClosed && clientWs.readyState === 1) {
      try {
        clientWs.send(JSON.stringify(payload));
      } catch {}
    }
  };

  // Wait up to 10s for encrypted initial auth frame (never read tokens/keys from URL query)
  const authFrame = await new Promise<{
    idToken: string;
    byokKey: string | null;
    deviceMode: GuideDeviceClass;
    actualDeviceClass: GuideDeviceClass;
    screenVisionEnabled: boolean;
    appContext: GuideAppContextPayload | null;
  } | null>((resolve) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 10_000);

    const onEarlyClose = () => {
      clientClosed = true;
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(null);
      }
    };

    const onFirstMessage = (raw: any) => {
      try {
        const parsed = JSON.parse(raw.toString());
        if (parsed?.type === "auth" && typeof parsed.idToken === "string") {
          settled = true;
          clearTimeout(timeout);
          clientWs.off("message", onFirstMessage);
          clientWs.off("close", onEarlyClose);
          resolve({
            idToken: parsed.idToken.trim(),
            byokKey:
              typeof parsed.byokKey === "string" && parsed.byokKey.trim().length > 15
                ? parsed.byokKey.trim()
                : null,
            deviceMode: sanitizeDeviceClass(parsed.deviceMode),
            actualDeviceClass: sanitizeDeviceClass(parsed.actualDeviceClass),
            screenVisionEnabled: Boolean(parsed.screenVisionEnabled),
            appContext: parsed.appContext && typeof parsed.appContext === "object" ? parsed.appContext : null,
          });
        }
      } catch {
        // Wait for valid auth frame
      }
    };

    clientWs.on("message", onFirstMessage);
    clientWs.once("close", onEarlyClose);
  });

  if (clientClosed || !authFrame || !authFrame.idToken) {
    clearInterval(pingInterval);
    safeSend({
      type: "error",
      message: "กรุณาเข้าสู่ระบบก่อนใช้งาน Gemini AI Guide ครับ",
    });
    try {
      clientWs.close();
    } catch {}
    return;
  }

  // 1. Verify Firebase ID Token
  const verifiedUser = await deps.verifyFirebaseIdToken(authFrame.idToken);
  if (!verifiedUser || !verifiedUser.emailVerified) {
    clearInterval(pingInterval);
    safeSend({
      type: "error",
      message: "เซสชันการเข้าสู่ระบบไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่ครับ",
    });
    try {
      clientWs.close();
    } catch {}
    return;
  }

  // 2. Enforce Device Honesty Gate server-side as well
  if (!isDeviceSelectionAllowed(authFrame.actualDeviceClass, authFrame.deviceMode)) {
    clearInterval(pingInterval);
    safeSend({
      type: "device_mismatch",
      message:
        "โหมดอุปกรณ์ที่เลือกไม่ตรงกับอุปกรณ์จริงที่ระบบตรวจพบ กรุณาเลือกให้ตรงตามอุปกรณ์จริงของคุณครับ (เฉพาะคอมพิวเตอร์ที่สามารถเลือกดาวน์เกรดโหมดได้)",
    });
    try {
      clientWs.close();
    } catch {}
    return;
  }

  // 3. Server-Authoritative Entitlement Gate:
  //    Allowed for: Testing Plan, Starter (69 THB) and above, Lifetime All-Pages (ALL_PAGES / ALL_IN_ONE), or Owner/Admin.
  const liveBillingContext = await deps.getOrInitializeUserSubscription(deps.db, verifiedUser);
  const sub = liveBillingContext.subscription;
  const role = liveBillingContext.role;
  const hasGuideEntitlement =
    Boolean(role.isAdmin) ||
    PAID_OR_TRIAL_GUIDE_TIERS.has(String(sub.tier || "FREE")) ||
    Boolean(sub.lifetimeAllPages);

  if (!hasGuideEntitlement) {
    clearInterval(pingInterval);
    safeSend({
      type: "upgrade_required",
      message:
        "ผู้ช่วยเสียง Gemini AI Guide เปิดสิทธิ์สำหรับแพ็กเกจ Starter 69฿/เดือน ขึ้นไป, แพ็กเกจปลดล็อกทุกหน้าตลอดชีพ และช่วงทดลองใช้งาน (Testing Plan) ครับ",
      subscription: sub,
    });
    try {
      clientWs.close();
    } catch {}
    return;
  }

  // 4. Resolve AI Client (Strict BYOK Cost Isolation vs Server Paid Key)
  const isByokSession = Boolean(authFrame.byokKey);
  let sessionAi: GoogleGenAI | null = null;
  if (isByokSession && authFrame.byokKey) {
    try {
      sessionAi = deps.createLiveClientFromKey(authFrame.byokKey, "v1beta");
    } catch {
      clearInterval(pingInterval);
      safeSend({
        type: "error",
        message: "รูปแบบ API Key ส่วนตัว (BYOK) ไม่ถูกต้อง กรุณาตรวจสอบในหน้าตั้งค่า BYOK ครับ",
      });
      try {
        clientWs.close();
      } catch {}
      return;
    }
  } else {
    try {
      sessionAi = deps.getServerLiveGeminiClient("v1beta");
    } catch {
      clearInterval(pingInterval);
      safeSend({
        type: "error",
        message: "ระบบ AI เซิร์ฟเวอร์ยังไม่พร้อมใช้งานชั่วคราว กรุณาเชื่อมต่อคีย์ BYOK หรือลองใหม่ภายหลังครับ",
      });
      try {
        clientWs.close();
      } catch {}
      return;
    }
  }

  // 5. Exact Call-Parity Credit & BYOK Billing Metering
  const isRegularAdmin = role.isAdmin && !role.isSuperAdmin;
  const byokLivePolicy = deps.getServerByokLiveRates(
    sub.tier,
    isRegularAdmin,
    Boolean(sub.lifetimeByokUnlimited)
  );
  const needsBilling = !isByokSession || !byokLivePolicy.isUnlimited;
  const billingIntervalMs = isByokSession
    ? Math.max(60, byokLivePolicy.callIntervalSec) * 1000
    : 30_000;

  let isScreenVisionActive = Boolean(authFrame.screenVisionEnabled && authFrame.deviceMode !== "mobile");
  let sawVideoFrameInWindow = isScreenVisionActive;
  let currentAppContext = authFrame.appContext;

  const terminateForInsufficientCredits = (message: string, subscription?: any) => {
    stopBillingInterval();
    safeSend({
      type: "insufficient_credits",
      message,
      subscription,
    });
    setTimeout(() => {
      try {
        clientWs.close();
      } catch {}
    }, 300);
    if (session) {
      try {
        session.close();
      } catch {}
    }
  };

  const chargeBlockNow = (cost: number, reason: "tick" | "vision_on" | "vision_off"): Promise<boolean> => {
    if (!needsBilling) return Promise.resolve(true);
    let okResult = false;
    billingChain = billingChain
      .then(async () => {
        if (clientClosed || clientWs.readyState !== 1) {
          stopBillingInterval();
          return;
        }
        const charge = await deps.deductServerCreditsAtomic(deps.db, verifiedUser, cost);
        if (!charge.ok) {
          const byokMins = Math.max(1, Math.round(byokLivePolicy.callIntervalSec / 60));
          const msg = isByokSession
            ? `เครดิตของคุณหมดแล้ว (โหมด BYOK แพ็กเกจปัจจุบันคิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus เพื่อใช้งานฟรีไม่อั้นครับ`
            : reason === "vision_on"
            ? "เครดิตไม่เพียงพอสำหรับเปิดโหมดให้ AI ดูหน้าจอสด (ต้องใช้ 3 เครดิต / 30 วินาที) กรุณาเติมเครดิตหรือใช้คีย์ BYOK ครับ"
            : "เครดิตของคุณหมดแล้ว สายผู้ช่วย Gemini AI Guide จึงสิ้นสุดลง กรุณาเติมเครดิตหรือเชื่อมต่อคีย์ BYOK เพื่อใช้งานต่อครับ";
          terminateForInsufficientCredits(msg, charge.subscription);
          return;
        }
        okResult = true;
        if (charge.subscription) {
          safeSend({
            type: "subscription_update",
            subscription: charge.subscription,
          });
        }
      })
      .catch((err) => {
        console.error("[AI Guide Metering] Atomic charge error:", err);
      });
    return billingChain.then(() => okResult);
  };

  const startBillingInterval = () => {
    if (!needsBilling) return;
    stopBillingInterval();
    billingInterval = setInterval(() => {
      if (clientClosed || clientWs.readyState !== 1) {
        stopBillingInterval();
        return;
      }
      const tickCost = isByokSession ? 1 : isScreenVisionActive || sawVideoFrameInWindow ? 3 : 1;
      sawVideoFrameInWindow = isScreenVisionActive;
      void chargeBlockNow(tickCost, "tick");
    }, billingIntervalMs);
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

  // Upfront initial block charge (refunded automatically if Gemini Live connection fails)
  if (needsBilling) {
    const initialCost = isByokSession ? 1 : isScreenVisionActive ? 3 : 1;
    const initialCharge = await deps.deductServerCreditsAtomic(deps.db, verifiedUser, initialCost);
    if (!initialCharge.ok) {
      clearInterval(pingInterval);
      const byokMins = Math.max(1, Math.round(byokLivePolicy.callIntervalSec / 60));
      safeSend({
        type: "insufficient_credits",
        message:
          initialCharge.error ||
          (isByokSession
            ? `เครดิตไม่เพียงพอสำหรับเริ่มผู้ช่วย AI Guide โหมด BYOK (คิด 1 เครดิต/${byokMins} นาที) กรุณาเติมเครดิตหรืออัปเกรดเป็น Plus ครับ`
            : `เครดิตไม่เพียงพอสำหรับเริ่มผู้ช่วย AI Guide (ต้องใช้ ${initialCost} เครดิต) กรุณาเติมเครดิตหรือใช้คีย์ BYOK ครับ`),
        subscription: initialCharge.subscription,
      });
      try {
        clientWs.close();
      } catch {}
      return;
    }
    initialDeductionInfo = {
      deductedFromDaily: initialCharge.deductedFromDaily,
      deductedFromPurchased: initialCharge.deductedFromPurchased,
    };
    if (initialCharge.subscription) {
      safeSend({
        type: "subscription_update",
        subscription: initialCharge.subscription,
      });
    }
  }

  // 6. Connect to Gemini Live (gemini-4-live primary + safe fallback chain)
  const candidateModels = Array.from(new Set([deps.livePrimaryModel, ...deps.liveFallbackModels]));
  let connectedModel = deps.livePrimaryModel;
  let supportsContextUpdate = true;

  const pendingToolCalls = new Map<string, string>(); // callId -> toolName

  const connectWithModel = async (model: string): Promise<any> => {
    const isGemini4Live = model.startsWith("gemini-4-");
    const isGemini3Live = model.startsWith("gemini-3");
    const useThinkingLow = isGemini4Live;
    const tools = buildGuideTools(authFrame.deviceMode, useThinkingLow);

    const liveConfig: Record<string, any> = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: "Zephyr",
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      tools: [{ functionDeclarations: tools }],
      systemInstruction: buildGuideSystemInstruction(
        authFrame.deviceMode,
        isScreenVisionActive,
        currentAppContext
      ),
    };

    if (useThinkingLow) {
      liveConfig.thinkingConfig = {
        thinkingLevel: ThinkingLevel.LOW,
      };
    }

    supportsContextUpdate = isGemini4Live || isGemini3Live;

    return sessionAi!.live.connect({
      model,
      config: liveConfig as any,
      callbacks: {
        onopen: () => {
          connectedModel = model;
        },
        onmessage: (message: LiveServerMessage) => {
          if (clientClosed) return;
          const content = message.serverContent;
          if (content?.modelTurn?.parts) {
            for (const part of content.modelTurn.parts) {
              if (part.inlineData?.data) {
                safeSend({ type: "audio", data: part.inlineData.data });
              }
            }
          }
          if (content?.interrupted) {
            safeSend({ type: "interrupted" });
          }
          if (content?.inputTranscription?.text) {
            safeSend({ type: "input_transcript", text: content.inputTranscription.text });
          }
          if (content?.outputTranscription?.text) {
            safeSend({ type: "output_transcript", text: content.outputTranscription.text });
          }
          if (content?.interactionStatus) {
            safeSend({
              type: "interaction_status",
              status:
                content.interactionStatus === InteractionStatus.IN_PROGRESS ? "in_progress" : "idle",
            });
          }
          if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
            for (const fc of message.toolCall.functionCalls) {
              const callId = fc.id || `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
              pendingToolCalls.set(callId, fc.name || "unknown");
              safeSend({
                type: "tool_call",
                id: callId,
                name: fc.name,
                args: fc.args || {},
              });
            }
          }
        },
        onerror: (err: any) => {
          console.error(`[AI Guide Live] Upstream error (${model}):`, err?.message || err);
          if (deps.isInvalidKeyError(err)) {
            safeSend({
              type: "error",
              message: "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบในหน้าตั้งค่า BYOK ครับ",
            });
          } else if (deps.isQuotaOrRateLimitError(err)) {
            safeSend({
              type: "error",
              message: isByokSession
                ? "โควตา Google API Key ส่วนตัว (BYOK) เต็มชั่วคราว (429) กรุณารอสักครู่หรือสลับใช้เครดิตในแอปครับ"
                : "เซิร์ฟเวอร์ AI มีผู้ใช้งานหนาแน่นชั่วคราว (429) กรุณาลองใหม่ในอีกสักครู่ครับ",
            });
          }
        },
        onclose: () => {
          stopBillingInterval();
          safeSend({ type: "session_closed" });
        },
      },
    });
  };

  let lastConnectErr: any = null;
  for (const model of candidateModels) {
    if (clientClosed) break;
    try {
      session = await connectWithModel(model);
      connectedModel = model;
      break;
    } catch (err: any) {
      lastConnectErr = err;
      if (isByokSession && deps.isInvalidKeyError(err)) {
        break;
      }
      console.warn(`[AI Guide Live] Model ${model} connect failed, trying next:`, err?.message || err);
    }
  }

  if (!session || clientClosed) {
    clearInterval(pingInterval);
    await refundInitialIfUncommitted();
    const errMsg =
      isByokSession && deps.isInvalidKeyError(lastConnectErr)
        ? "API Key ส่วนตัว (BYOK) ไม่ถูกต้องหรือถูกยกเลิก กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
        : deps.isQuotaOrRateLimitError(lastConnectErr)
        ? "โควตา Gemini Live เต็มชั่วคราว ไม่มีการหักเครดิตของคุณ กรุณารอสักครู่แล้วลองใหม่ครับ"
        : "ไม่สามารถเชื่อมต่อผู้ช่วยเสียง Gemini AI Guide ได้ในขณะนี้ ไม่มีการหักเครดิตของคุณ กรุณาลองใหม่อีกครั้งครับ";
    safeSend({ type: "error", message: errMsg });
    try {
      clientWs.close();
    } catch {}
    return;
  }

  // Session connected successfully — commit initial credit charge and start metering interval!
  initialDeductionCommitted = true;
  startBillingInterval();

  safeSend({
    type: "ready",
    modelUsed: connectedModel,
    deviceMode: authFrame.deviceMode,
    usedByok: isByokSession,
    isUnlimitedByok: isByokSession && byokLivePolicy.isUnlimited,
    byokIntervalSec: byokLivePolicy.callIntervalSec,
    billingLabel: isByokSession
      ? byokLivePolicy.isUnlimited
        ? "โหมด BYOK: ฟรีไม่อั้น (0 เครดิต)"
        : `โหมด BYOK: 1 เครดิต / ${Math.max(1, Math.round(byokLivePolicy.callIntervalSec / 60))} นาที`
      : isScreenVisionActive
      ? "โหมดเครดิต: 3 เครดิต / 30 วิ (เปิดดูหน้าจอ)"
      : "โหมดเครดิต: 1 เครดิต / 30 วิ (เสียง)",
  });

  // Greet the user briefly on connect
  try {
    session.sendClientContent({
      turns: [
        {
          role: "user",
          parts: [
            {
              text: `[SYSTEM_START] ผู้ใช้เพิ่งเปิดผู้ช่วย Gemini AI Guide ในโหมด ${authFrame.deviceMode} ที่หน้า "${currentAppContext?.activeTabLabel || currentAppContext?.activeTab || "หลัก"}" ทักทายสั้นๆ 1 ประโยคที่เป็นกันเองและถามว่าอยากให้ช่วยหรือสั่งเปิดหน้าไหนได้เลย`,
            },
          ],
        },
      ],
      turnComplete: true,
    });
  } catch {}

  let lastVideoFrameAt = 0;

  clientWs.on("message", async (raw: any) => {
    if (clientClosed || !session) return;
    try {
      const msg = JSON.parse(raw.toString());

      if (msg.type === "audio" && typeof msg.data === "string") {
        session.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: "audio/pcm;rate=16000",
          },
        });
        return;
      }

      if (msg.type === "video" && typeof msg.data === "string") {
        // Respect mobile mode guard and <= 1 FPS Live API video rate limit
        if (authFrame.deviceMode === "mobile" || !isScreenVisionActive) return;
        const now = Date.now();
        if (now - lastVideoFrameAt < 950) return;
        lastVideoFrameAt = now;
        sawVideoFrameInWindow = true;
        session.sendRealtimeInput({
          video: {
            data: msg.data,
            mimeType: "image/jpeg",
          },
        });
        return;
      }

      if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
        session.sendClientContent({
          turns: [{ role: "user", parts: [{ text: msg.text.trim().slice(0, 1200) }] }],
          turnComplete: true,
        });
        return;
      }

      if (msg.type === "app_context" && msg.context && typeof msg.context === "object") {
        currentAppContext = msg.context as GuideAppContextPayload;
        if (supportsContextUpdate && typeof session.sendContextUpdate === "function") {
          try {
            session.sendContextUpdate({
              systemInstruction: buildGuideSystemInstruction(
                authFrame.deviceMode,
                isScreenVisionActive,
                currentAppContext
              ),
            });
          } catch {}
        }
        return;
      }

      if (msg.type === "screen_vision_toggle") {
        const nextEnabled = Boolean(msg.enabled) && authFrame.deviceMode !== "mobile";
        if (nextEnabled !== isScreenVisionActive) {
          isScreenVisionActive = nextEnabled;
          sawVideoFrameInWindow = nextEnabled;
          // Mirror Live Call camera toggle billing on Server-credit mode (no extra charge on BYOK)
          if (!isByokSession && needsBilling && initialDeductionCommitted) {
            startBillingInterval();
            const ok = await chargeBlockNow(nextEnabled ? 3 : 1, nextEnabled ? "vision_on" : "vision_off");
            if (!ok) return;
          }
          if (supportsContextUpdate && typeof session.sendContextUpdate === "function") {
            try {
              session.sendContextUpdate({
                systemInstruction: buildGuideSystemInstruction(
                  authFrame.deviceMode,
                  isScreenVisionActive,
                  currentAppContext
                ),
              });
            } catch {}
          }
          safeSend({
            type: "screen_vision_state",
            enabled: isScreenVisionActive,
            billingLabel: isByokSession
              ? byokLivePolicy.isUnlimited
                ? "โหมด BYOK: ฟรีไม่อั้น (0 เครดิต)"
                : `โหมด BYOK: 1 เครดิต / ${Math.max(1, Math.round(byokLivePolicy.callIntervalSec / 60))} นาที`
              : isScreenVisionActive
              ? "โหมดเครดิต: 3 เครดิต / 30 วิ (เปิดดูหน้าจอ)"
              : "โหมดเครดิต: 1 เครดิต / 30 วิ (เสียง)",
          });
        }
        return;
      }

      if (msg.type === "tool_result" && typeof msg.id === "string") {
        const toolName = pendingToolCalls.get(msg.id) || String(msg.name || "action");
        pendingToolCalls.delete(msg.id);
        try {
          session.sendToolResponse({
            functionResponses: [
              {
                id: msg.id,
                name: toolName,
                response:
                  msg.result && typeof msg.result === "object"
                    ? msg.result
                    : { ok: true, message: String(msg.result || "done") },
              },
            ],
          });
        } catch (err) {
          console.warn("[AI Guide Live] sendToolResponse error:", err);
        }
      }
    } catch (err) {
      console.warn("[AI Guide Live] Client message parse error:", err);
    }
  });

  clientWs.on("close", () => {
    clientClosed = true;
    clearInterval(pingInterval);
    stopBillingInterval();
    if (session) {
      try {
        session.close();
      } catch {}
      session = null;
    }
  });

  clientWs.on("error", () => {
    clientClosed = true;
    clearInterval(pingInterval);
    stopBillingInterval();
    if (session) {
      try {
        session.close();
      } catch {}
      session = null;
    }
  });
}
