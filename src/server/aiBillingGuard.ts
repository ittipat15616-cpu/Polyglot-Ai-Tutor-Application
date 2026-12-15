import type { Firestore } from "firebase-admin/firestore";
import type { VerifiedAuthUser } from "./authMiddleware";
import {
  deductServerCreditsAtomic,
  refundServerCreditsAtomic,
  getServerByokRefreshIntervalDays,
  getServerByokCycleInfo,
  hasServerFullPageAccess,
  loadEffectiveServerSubscription,
  isServerAdmin,
  isServerSuperAdmin,
  type ByokRefreshIntervalDays,
  type ServerByokCycleInfo,
  type ServerSubscriptionState,
} from "./billingService";

export type ServerByokFeature =
  | "vocab_exam"
  | "mock_test"
  | "karaoke_translate"
  | "karaoke_explain"
  | "cinema_translate"
  | "cinema_summary"
  | "video_subtitle"
  | "reading_analyze"
  | "roleplay_custom"
  | "roleplay_report"
  | "shadowing_analyze"
  | "translate_ai"
  | "community_plot_twist"
  | "community_room_ai";

export const SERVER_BYOK_DAILY_LIMITS: Record<ServerByokFeature, number> = {
  vocab_exam: 10,
  mock_test: 3,
  karaoke_translate: 5,
  karaoke_explain: 50,
  cinema_translate: 5,
  cinema_summary: 10,
  video_subtitle: 1,
  reading_analyze: 3,
  roleplay_custom: 15,
  roleplay_report: 10,
  shadowing_analyze: 50,
  translate_ai: 80,
  community_plot_twist: 5,
  community_room_ai: 3,
};

export interface ServerByokDailyUsage {
  periodKey: string;
  refreshIntervalDays: ByokRefreshIntervalDays;
  vocab_exam: number;
  mock_test: number;
  karaoke_translate: number;
  karaoke_explain: number;
  cinema_translate: number;
  cinema_summary: number;
  video_subtitle: number;
  reading_analyze: number;
  roleplay_custom: number;
  roleplay_report: number;
  shadowing_analyze: number;
  translate_ai: number;
  community_plot_twist: number;
  community_room_ai: number;
  resetAt?: number;
  updatedAt: number;
}

export function getServerPacificPeriodKey(
  intervalDays: ByokRefreshIntervalDays = 1,
  nowMs: number = Date.now()
): string {
  return getServerByokCycleInfo(intervalDays, nowMs).periodKey;
}

function createEmptyServerByokUsage(
  periodKey: string,
  refreshIntervalDays: ByokRefreshIntervalDays
): ServerByokDailyUsage {
  return {
    periodKey,
    refreshIntervalDays,
    vocab_exam: 0,
    mock_test: 0,
    karaoke_translate: 0,
    karaoke_explain: 0,
    cinema_translate: 0,
    cinema_summary: 0,
    video_subtitle: 0,
    reading_analyze: 0,
    roleplay_custom: 0,
    roleplay_report: 0,
    shadowing_analyze: 0,
    translate_ai: 0,
    community_plot_twist: 0,
    community_room_ai: 0,
    updatedAt: Date.now(),
  };
}

function normalizeServerByokUsage(
  raw: Partial<ServerByokDailyUsage> | undefined,
  expectedPeriodKey: string,
  refreshIntervalDays: ByokRefreshIntervalDays
): ServerByokDailyUsage {
  if (!raw || raw.periodKey !== expectedPeriodKey) {
    return createEmptyServerByokUsage(expectedPeriodKey, refreshIntervalDays);
  }
  const cleanInt = (v: any) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  };
  return {
    periodKey: expectedPeriodKey,
    refreshIntervalDays,
    vocab_exam: cleanInt(raw.vocab_exam),
    mock_test: cleanInt(raw.mock_test),
    karaoke_translate: cleanInt(raw.karaoke_translate),
    karaoke_explain: cleanInt(raw.karaoke_explain),
    cinema_translate: cleanInt(raw.cinema_translate),
    cinema_summary: cleanInt(raw.cinema_summary),
    video_subtitle: cleanInt(raw.video_subtitle),
    reading_analyze: cleanInt(raw.reading_analyze),
    roleplay_custom: cleanInt(raw.roleplay_custom),
    roleplay_report: cleanInt(raw.roleplay_report),
    shadowing_analyze: cleanInt(raw.shadowing_analyze),
    translate_ai: cleanInt(raw.translate_ai),
    community_plot_twist: cleanInt(raw.community_plot_twist),
    community_room_ai: cleanInt(raw.community_room_ai),
    resetAt: Number(raw.resetAt) || undefined,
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
  "cinema_translate",
  "cinema_summary",
  "video_subtitle",
  "reading_analyze",
  "roleplay_custom",
  "roleplay_report",
  "shadowing_analyze",
  "translate_ai",
  "community_plot_twist",
  "community_room_ai",
];

function getInMemoryByokUsage(
  uid: string,
  expectedPeriodKey: string,
  refreshIntervalDays: ByokRefreshIntervalDays
): ServerByokDailyUsage {
  const existing = inMemoryByokUsageFallback.get(uid);
  if (existing && existing.periodKey === expectedPeriodKey) {
    return { ...existing };
  }
  return createEmptyServerByokUsage(expectedPeriodKey, refreshIntervalDays);
}

function setInMemoryByokUsage(uid: string, usage: ServerByokDailyUsage): void {
  if (!uid) return;
  if (!inMemoryByokUsageFallback.has(uid) && inMemoryByokUsageFallback.size >= MAX_FALLBACK_BYOK_USERS) {
    const oldestKey = inMemoryByokUsageFallback.keys().next().value;
    if (oldestKey) inMemoryByokUsageFallback.delete(oldestKey);
  }
  inMemoryByokUsageFallback.set(uid, { ...usage });
}

export function clearInMemoryByokUsage(uid: string): void {
  if (!uid) return;
  inMemoryByokUsageFallback.delete(uid);
}

function mergeServerByokUsage(
  remote: ServerByokDailyUsage,
  mem: ServerByokDailyUsage,
  expectedPeriodKey: string,
  refreshIntervalDays: ByokRefreshIntervalDays
): ServerByokDailyUsage {
  // If remote was explicitly reset (e.g., on tier upgrade) more recently than mem, trust remote immediately!
  if (remote.resetAt && remote.resetAt >= (mem.updatedAt || 0)) {
    return { ...remote };
  }
  const merged = createEmptyServerByokUsage(expectedPeriodKey, refreshIntervalDays);
  for (const key of BYOK_FEATURE_KEYS) {
    merged[key] = Math.max(remote[key] || 0, mem[key] || 0);
  }
  merged.resetAt = remote.resetAt || mem.resetAt;
  merged.updatedAt = Math.max(remote.updatedAt || 0, mem.updatedAt || 0, Date.now());
  return merged;
}

export async function getServerByokDailyUsage(
  db: Firestore | null,
  uid: string,
  intervalDays: ByokRefreshIntervalDays = 5
): Promise<ServerByokDailyUsage> {
  const cycle = getServerByokCycleInfo(intervalDays);
  const expectedPeriodKey = cycle.periodKey;
  if (!uid) {
    return createEmptyServerByokUsage(expectedPeriodKey, intervalDays);
  }
  const memFallback = getInMemoryByokUsage(uid, expectedPeriodKey, intervalDays);
  if (!db) {
    return memFallback;
  }
  try {
    const ref = db.doc(`users/${uid}/settings/byok_daily_usage`);
    const snap = await ref.get();
    const remote = snap.exists
      ? normalizeServerByokUsage(
          snap.data() as Partial<ServerByokDailyUsage>,
          expectedPeriodKey,
          intervalDays
        )
      : createEmptyServerByokUsage(expectedPeriodKey, intervalDays);
    const merged = mergeServerByokUsage(remote, memFallback, expectedPeriodKey, intervalDays);
    setInMemoryByokUsage(uid, merged);
    return merged;
  } catch (err) {
    console.error("[AiBillingGuard] Failed to read BYOK usage, using in-memory fallback:", err);
    return memFallback;
  }
}

export async function getServerByokUsageForUser(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  knownSub?: ServerSubscriptionState | null
): Promise<{ usage: ServerByokDailyUsage; cycleInfo: ServerByokCycleInfo }> {
  const sub = knownSub || (await loadEffectiveServerSubscription(db, authUser));
  const regularAdmin = isServerAdmin(authUser) && !isServerSuperAdmin(authUser);
  const intervalDays = getServerByokRefreshIntervalDays(
    sub.tier,
    regularAdmin,
    Boolean(sub.lifetimeByokUnlimited)
  );
  const cycleInfo = getServerByokCycleInfo(intervalDays);
  const usage = await getServerByokDailyUsage(db, authUser.uid, intervalDays);
  return { usage, cycleInfo };
}

export async function incrementServerByokUsageAtomic(
  db: Firestore | null,
  uid: string,
  feature: ServerByokFeature,
  intervalDays: ByokRefreshIntervalDays = 5
): Promise<ServerByokDailyUsage> {
  const cycle = getServerByokCycleInfo(intervalDays);
  const expectedPeriodKey = cycle.periodKey;
  if (!uid) {
    return createEmptyServerByokUsage(expectedPeriodKey, intervalDays);
  }
  const limit = SERVER_BYOK_DAILY_LIMITS[feature];
  const incrementLocalFallback = (): ServerByokDailyUsage => {
    const current = getInMemoryByokUsage(uid, expectedPeriodKey, intervalDays);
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
        expectedPeriodKey,
        intervalDays
      );
      const current = mergeServerByokUsage(
        remote,
        getInMemoryByokUsage(uid, expectedPeriodKey, intervalDays),
        expectedPeriodKey,
        intervalDays
      );
      const nextCount = Math.min(limit, (current[feature] || 0) + 1);
      const next: ServerByokDailyUsage = {
        ...current,
        periodKey: expectedPeriodKey,
        refreshIntervalDays: intervalDays,
        [feature]: nextCount,
        updatedAt: Date.now(),
      };
      // Strip undefined resetAt before writing to Firestore
      const firestorePayload: Record<string, any> = { ...next };
      if (firestorePayload.resetAt === undefined) delete firestorePayload.resetAt;
      tx.set(ref, firestorePayload, { merge: true });
      return next;
    });
    setInMemoryByokUsage(uid, updated);
    return updated;
  } catch (err) {
    console.error("[AiBillingGuard] Failed to increment BYOK usage in Firestore, using in-memory fallback:", err);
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
  /**
   * When true, strictly enforces full-page access (Paid plan >= 69 THB, Testing 30d, or Lifetime All-Pages)
   * on the server BEFORE running AI or spending credits.
   */
  requireFullPageAccess?: boolean;
  featureLockedMessage?: string;
}

export interface ReserveAiResult {
  ok: boolean;
  status?: number;
  payload?: Record<string, any>;
  mode?: "byok" | "credits";
  cleanByokKey?: string | null;
  subscription?: ServerSubscriptionState | null;
  cycleInfo?: ServerByokCycleInfo | null;
  /** Call ONLY after the AI operation succeeds (increments BYOK quota for BYOK mode) */
  commitSuccess?: () => Promise<{
    subscription: ServerSubscriptionState | null;
    byokUsage: ServerByokDailyUsage | null;
  }>;
  /** Call whenever AI fails or returns unusable output (atomically refunds credits if mode === "credits") */
  rollback?: () => Promise<void>;
}

/**
 * Server-Authoritative AI Billing, Feature Access & BYOK Cadence Gatekeeper.
 * - Full-Page Access Check: Enforces locked premium pages/modes on the server before invoking Gemini.
 * - BYOK mode: Strictly enforces server-side fixed-calendar cycle quota (5/3/2/1 days by tier) and NEVER falls back to server API key.
 * - Credit mode: Strictly deducts credits atomically in Firestore BEFORE calling Gemini, and auto-refunds on rollback().
 */
export async function reserveAiExecution(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  opts: ReserveAiOptions
): Promise<ReserveAiResult> {
  const effectiveSub = await loadEffectiveServerSubscription(db, authUser);

  // ── Feature / Page Lock Enforcement (Server-Authoritative) ──
  if (opts.requireFullPageAccess && !hasServerFullPageAccess(effectiveSub, authUser)) {
    return {
      ok: false,
      status: 403,
      payload: {
        featureLocked: true,
        requiresFullPageAccess: true,
        error:
          opts.featureLockedMessage ||
          "ฟีเจอร์นี้เปิดให้เฉพาะสมาชิกแพ็กเกจรายเดือน/รายปี (เริ่มต้น 69 บาท) หรือผู้ถือสิทธิ์ปลดล็อกทุกหน้าตลอดชีพครับ",
      },
    };
  }

  const cleanByokKey =
    typeof opts.byokKey === "string" && opts.byokKey.trim().length > 15
      ? opts.byokKey.trim()
      : null;

  const isByokMode = Boolean(opts.preferByok && cleanByokKey);

  // ── Mode A: Customer BYOK Key (0 server API cost, server-enforced tiered cadence quota) ──
  if (isByokMode) {
    const regularAdmin = isServerAdmin(authUser) && !isServerSuperAdmin(authUser);
    const intervalDays = getServerByokRefreshIntervalDays(
      effectiveSub.tier,
      regularAdmin,
      Boolean(effectiveSub.lifetimeByokUnlimited)
    );
    const cycleInfo = getServerByokCycleInfo(intervalDays);
    const limit = SERVER_BYOK_DAILY_LIMITS[opts.feature];
    const currentUsage = await getServerByokDailyUsage(db, authUser.uid, intervalDays);
    const used = currentUsage[opts.feature] || 0;

    if (used >= limit) {
      const cadenceNote =
        intervalDays === 1
          ? `ครบโควตาประจำวัน (${limit} ครั้ง/วัน) แล้ว (รีเซ็ต 15:00 น.)`
          : `ครบโควตารอบนี้ (${limit} ครั้ง / รีเฟรช${cycleInfo.cadenceLabelThai}) แล้ว (รีเซ็ตรอบถัดไป ${cycleInfo.nextResetLabelThai})`;
      return {
        ok: false,
        status: 429,
        payload: {
          byokDailyExhausted: true,
          byokQuotaExhausted: true,
          refreshIntervalDays: intervalDays,
          cadenceLabelThai: cycleInfo.cadenceLabelThai,
          nextResetLabelThai: cycleInfo.nextResetLabelThai,
          nextResetAtMs: cycleInfo.nextResetAtMs,
          daysUntilReset: cycleInfo.daysUntilReset,
          error: `ใช้สิทธิ์ฟรี BYOK ${cadenceNote} สามารถใช้เครดิตทำต่อหรืออัปเกรดแพ็กเกจเพื่อรีเฟรชสิทธิ์ทันทีครับ`,
        },
      };
    }

    let settled = false;
    return {
      ok: true,
      mode: "byok",
      cleanByokKey,
      subscription: effectiveSub,
      cycleInfo,
      commitSuccess: async () => {
        if (settled) return { subscription: null, byokUsage: null };
        settled = true;
        const byokUsage = await incrementServerByokUsageAtomic(
          db,
          authUser.uid,
          opts.feature,
          intervalDays
        );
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
    cycleInfo: null,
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

