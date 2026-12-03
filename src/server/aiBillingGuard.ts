import type { Firestore } from "firebase-admin/firestore";
import type { VerifiedAuthUser } from "./authMiddleware";
import {
  deductServerCreditsAtomic,
  refundServerCreditsAtomic,
  type ServerSubscriptionState,
} from "./billingService";

export type ServerByokFeature =
  | "vocab_exam"
  | "mock_test"
  | "karaoke_translate"
  | "karaoke_explain"
  | "video_subtitle"
  | "reading_analyze"
  | "roleplay_custom"
  | "roleplay_report"
  | "shadowing_analyze"
  | "translate_ai";

export const SERVER_BYOK_DAILY_LIMITS: Record<ServerByokFeature, number> = {
  vocab_exam: 10,
  mock_test: 3,
  karaoke_translate: 10,
  karaoke_explain: 100,
  video_subtitle: 1,
  reading_analyze: 3,
  roleplay_custom: 30,
  roleplay_report: 100,
  shadowing_analyze: 100,
  translate_ai: 150,
};

export interface ServerByokDailyUsage {
  periodKey: string;
  vocab_exam: number;
  mock_test: number;
  karaoke_translate: number;
  karaoke_explain: number;
  video_subtitle: number;
  reading_analyze: number;
  roleplay_custom: number;
  roleplay_report: number;
  shadowing_analyze: number;
  translate_ai: number;
  updatedAt: number;
}

export function getServerPacificPeriodKey(nowMs: number = Date.now()): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return formatter.format(new Date(nowMs));
  } catch {
    const ptDate = new Date(nowMs - 8 * 60 * 60 * 1000);
    return ptDate.toISOString().slice(0, 10);
  }
}

function createEmptyServerByokUsage(periodKey: string): ServerByokDailyUsage {
  return {
    periodKey,
    vocab_exam: 0,
    mock_test: 0,
    karaoke_translate: 0,
    karaoke_explain: 0,
    video_subtitle: 0,
    reading_analyze: 0,
    roleplay_custom: 0,
    roleplay_report: 0,
    shadowing_analyze: 0,
    translate_ai: 0,
    updatedAt: Date.now(),
  };
}

function normalizeServerByokUsage(
  raw: Partial<ServerByokDailyUsage> | undefined,
  todayKey: string
): ServerByokDailyUsage {
  if (!raw || raw.periodKey !== todayKey) {
    return createEmptyServerByokUsage(todayKey);
  }
  const cleanInt = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  };
  return {
    periodKey: todayKey,
    vocab_exam: cleanInt(raw.vocab_exam),
    mock_test: cleanInt(raw.mock_test),
    karaoke_translate: cleanInt(raw.karaoke_translate),
    karaoke_explain: cleanInt(raw.karaoke_explain),
    video_subtitle: cleanInt(raw.video_subtitle),
    reading_analyze: cleanInt(raw.reading_analyze),
    roleplay_custom: cleanInt(raw.roleplay_custom),
    roleplay_report: cleanInt(raw.roleplay_report),
    shadowing_analyze: cleanInt(raw.shadowing_analyze),
    translate_ai: cleanInt(raw.translate_ai),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

const MAX_FALLBACK_BYOK_USERS = 5000;
const inMemoryByokUsageFallback = new Map<string, ServerByokDailyUsage>();

const BYOK_FEATURE_KEYS: ServerByokFeature[] = [
  "vocab_exam",
  "mock_test",
  "karaoke_translate",
  "karaoke_explain",
  "video_subtitle",
  "reading_analyze",
  "roleplay_custom",
  "roleplay_report",
  "shadowing_analyze",
  "translate_ai",
];

function getInMemoryByokUsage(uid: string, todayKey: string): ServerByokDailyUsage {
  const existing = inMemoryByokUsageFallback.get(uid);
  if (existing && existing.periodKey === todayKey) {
    return { ...existing };
  }
  return createEmptyServerByokUsage(todayKey);
}

function setInMemoryByokUsage(uid: string, usage: ServerByokDailyUsage): void {
  if (!uid) return;
  if (!inMemoryByokUsageFallback.has(uid) && inMemoryByokUsageFallback.size >= MAX_FALLBACK_BYOK_USERS) {
    const oldestKey = inMemoryByokUsageFallback.keys().next().value;
    if (oldestKey) inMemoryByokUsageFallback.delete(oldestKey);
  }
  inMemoryByokUsageFallback.set(uid, { ...usage });
}

function mergeServerByokUsageMax(
  a: ServerByokDailyUsage,
  b: ServerByokDailyUsage,
  todayKey: string
): ServerByokDailyUsage {
  const merged = createEmptyServerByokUsage(todayKey);
  for (const key of BYOK_FEATURE_KEYS) {
    merged[key] = Math.max(a[key] || 0, b[key] || 0);
  }
  merged.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0, Date.now());
  return merged;
}

export async function getServerByokDailyUsage(
  db: Firestore | null,
  uid: string
): Promise<ServerByokDailyUsage> {
  const todayKey = getServerPacificPeriodKey();
  if (!uid) {
    return createEmptyServerByokUsage(todayKey);
  }
  const memFallback = getInMemoryByokUsage(uid, todayKey);
  if (!db) {
    return memFallback;
  }
  try {
    const ref = db.doc(`users/${uid}/settings/byok_daily_usage`);
    const snap = await ref.get();
    const remote = snap.exists
      ? normalizeServerByokUsage(snap.data() as Partial<ServerByokDailyUsage>, todayKey)
      : createEmptyServerByokUsage(todayKey);
    const merged = mergeServerByokUsageMax(remote, memFallback, todayKey);
    setInMemoryByokUsage(uid, merged);
    return merged;
  } catch (err) {
    console.error("[AiBillingGuard] Failed to read BYOK daily usage, using in-memory fallback:", err);
    return memFallback;
  }
}

export async function incrementServerByokUsageAtomic(
  db: Firestore | null,
  uid: string,
  feature: ServerByokFeature
): Promise<ServerByokDailyUsage> {
  const todayKey = getServerPacificPeriodKey();
  if (!uid) {
    return createEmptyServerByokUsage(todayKey);
  }
  const limit = SERVER_BYOK_DAILY_LIMITS[feature];
  const incrementLocalFallback = (): ServerByokDailyUsage => {
    const current = getInMemoryByokUsage(uid, todayKey);
    const updated: ServerByokDailyUsage = {
      ...current,
      [feature]: Math.min(limit, (current[feature] || 0) + 1),
      updatedAt: Date.now(),
    };
    setInMemoryByokUsage(uid, updated);
    return updated;
  };

  if (!db) {
    return incrementLocalFallback();
  }
  const ref = db.doc(`users/${uid}/settings/byok_daily_usage`);
  try {
    const updated = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const remote = normalizeServerByokUsage(
        snap.exists ? (snap.data() as Partial<ServerByokDailyUsage>) : undefined,
        todayKey
      );
      const current = mergeServerByokUsageMax(remote, getInMemoryByokUsage(uid, todayKey), todayKey);
      const nextCount = Math.min(limit, (current[feature] || 0) + 1);
      const next: ServerByokDailyUsage = {
        ...current,
        [feature]: nextCount,
        updatedAt: Date.now(),
      };
      tx.set(ref, next, { merge: true });
      return next;
    });
    setInMemoryByokUsage(uid, updated);
    return updated;
  } catch (err) {
    console.error("[AiBillingGuard] Failed to increment BYOK daily usage in Firestore, using in-memory fallback:", err);
    return incrementLocalFallback();
  }
}

export interface ReserveAiOptions {
  feature: ServerByokFeature;
  creditCost: number;
  /** True when the caller intends to use BYOK mode (typically Boolean(req.body.useByokQuota) or presence of byokKey) */
  preferByok: boolean;
  byokKey?: unknown;
  /**
   * When true, credit-paid calls require explicit client intent (e.g. paidWithCredits === true)
   * before spending server credits, preventing accidental charges when a BYOK key is missing.
   */
  requireExplicitCreditConsent?: boolean;
  explicitCreditConsent?: boolean;
  missingConsentStatus?: number;
  missingConsentPayload?: Record<string, any>;
}

export interface ReserveAiResult {
  ok: boolean;
  status?: number;
  payload?: Record<string, any>;
  mode?: "byok" | "credits";
  cleanByokKey?: string | null;
  subscription?: ServerSubscriptionState | null;
  /** Call ONLY after the AI operation succeeds (increments BYOK quota for BYOK mode) */
  commitSuccess?: () => Promise<{
    subscription: ServerSubscriptionState | null;
    byokUsage: ServerByokDailyUsage | null;
  }>;
  /** Call whenever AI fails or returns unusable output (atomically refunds credits if mode === "credits") */
  rollback?: () => Promise<void>;
}

/**
 * Server-Authoritative AI Billing & BYOK Quota Gatekeeper.
 * - BYOK mode: Strictly enforces server-side daily quota (users/{uid}/settings/byok_daily_usage) and NEVER falls back to server API key.
 * - Credit mode: Strictly deducts credits atomically in Firestore BEFORE calling Gemini, and auto-refunds on rollback().
 */
export async function reserveAiExecution(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  opts: ReserveAiOptions
): Promise<ReserveAiResult> {
  const cleanByokKey =
    typeof opts.byokKey === "string" && opts.byokKey.trim().length > 15
      ? opts.byokKey.trim()
      : null;

  const isByokMode = Boolean(opts.preferByok && cleanByokKey);

  // ── Mode A: Customer BYOK Key (0 server API cost, server-enforced daily quota) ──
  if (isByokMode) {
    const limit = SERVER_BYOK_DAILY_LIMITS[opts.feature];
    const currentUsage = await getServerByokDailyUsage(db, authUser.uid);
    const used = currentUsage[opts.feature] || 0;
    if (used >= limit) {
      return {
        ok: false,
        status: 429,
        payload: {
          byokDailyExhausted: true,
          byokQuotaExhausted: true,
          error: `ใช้สิทธิ์ฟรี BYOK ครบโควตาประจำวัน (${limit} ครั้ง/วัน) แล้ว (รีเซ็ต 15:00 น.) กรุณาใช้เครดิตในแอปทำต่อได้ทันทีครับ`,
        },
      };
    }

    let settled = false;
    return {
      ok: true,
      mode: "byok",
      cleanByokKey,
      subscription: null,
      commitSuccess: async () => {
        if (settled) return { subscription: null, byokUsage: null };
        settled = true;
        const byokUsage = await incrementServerByokUsageAtomic(db, authUser.uid, opts.feature);
        return { subscription: null, byokUsage };
      },
      rollback: async () => {
        settled = true;
      },
    };
  }

  // ── Mode B: Server Paid API Key (MUST deduct server credits atomically BEFORE calling Gemini) ──
  if (opts.requireExplicitCreditConsent && !opts.explicitCreditConsent) {
    return {
      ok: false,
      status: opts.missingConsentStatus ?? 402,
      payload: opts.missingConsentPayload ?? {
        creditRequired: true,
        byokRequired: true,
        error: `กรุณาเชื่อมต่อคีย์ฟรี BYOK หรือยืนยันใช้ ${opts.creditCost} เครดิตในแอปก่อนดำเนินการครับ`,
      },
    };
  }

  const deduction = await deductServerCreditsAtomic(db, authUser, opts.creditCost);
  if (!deduction.ok) {
    if (deduction.dbUnavailable) {
      return {
        ok: false,
        status: 503,
        payload: {
          dbUnavailable: true,
          error:
            deduction.error ||
            "ระบบฐานข้อมูลเครดิตไม่พร้อมใช้งานชั่วคราว (ยังไม่ได้หักเครดิตครับ) กรุณาลองใหม่หรือเชื่อมต่อคีย์ BYOK ฟรีเพื่อใช้งานต่อได้ทันที",
        },
      };
    }
    return {
      ok: false,
      status: 402,
      payload: {
        insufficientCredits: true,
        creditRequired: true,
        error:
          deduction.error ||
          `เครดิตไม่เพียงพอ (ต้องใช้ ${opts.creditCost} เครดิต) กรุณาเติมเครดิตหรือเชื่อมต่อคีย์ฟรี BYOK`,
        subscription: deduction.subscription,
      },
    };
  }

  let settled = false;
  return {
    ok: true,
    mode: "credits",
    cleanByokKey: null,
    subscription: deduction.subscription,
    commitSuccess: async () => {
      settled = true;
      return { subscription: deduction.subscription, byokUsage: null };
    },
    rollback: async () => {
      if (settled) return;
      settled = true;
      await refundServerCreditsAtomic(
        db,
        authUser.uid,
        deduction.deductedFromDaily,
        deduction.deductedFromPurchased
      );
    },
  };
}
