import crypto from "crypto";
import type { Firestore } from "firebase-admin/firestore";
import type { GoogleGenAI } from "@google/genai";
import type { VerifiedAuthUser } from "./authMiddleware";
import { generateContentWithByokFallback, safeParseGeminiJson } from "./byokGeminiHelper";

export type ServerSubscriptionTier =
  | "TESTING"
  | "FREE"
  | "STARTER"
  | "BASIC"
  | "PLUS"
  | "PREMIUM"
  | "PRO"
  | "ULTRA";

export type ServerBillingCycle = "monthly" | "annual";
export type ServerLifetimePackageId = "ALL_PAGES" | "BYOK_UNLIMITED" | "ALL_IN_ONE";

export interface ServerSubscriptionState {
  tier: ServerSubscriptionTier;
  billingCycle?: ServerBillingCycle;
  dailyCredits: number;
  maxDailyCredits: number;
  purchasedCredits: number;
  lastDailyResetDate?: string;
  nextCreditResetAt?: number | null;
  lastCreditResetAt?: number | null;
  expiresAt: number | null;
  isTrial?: boolean;
  hasReceivedTestingTrial?: boolean;
  trialUnavailableOnDevice?: boolean;
  hasReceivedAdminCredits?: boolean;
  lifetimeAllPages?: boolean;
  lifetimeByokUnlimited?: boolean;
  lifetimePurchasedAt?: number | null;
  byokUploadCount?: number;
  chatMessageCount: number;
  callSecondsCount: number;
  updatedAt?: number;
}

export type ByokRefreshIntervalDays = 1 | 2 | 3 | 5;

export interface ServerByokCycleInfo {
  refreshIntervalDays: ByokRefreshIntervalDays;
  periodKey: string;
  cycleStartDayIndex: number;
  nextResetDayIndex: number;
  daysUntilReset: number;
  nextResetAtMs: number;
  nextResetLabelThai: string;
  cadenceLabelThai: string;
}

export interface ServerByokLivePolicy {
  callIntervalSec: number; // 0 = unlimited; 120 (FREE), 180 (STARTER), 300 (BASIC)
  isUnlimited: boolean;
  uploadMode: "free" | "per_upload" | "every_n";
  uploadEveryN: number; // 0 = free, 1 = per upload, 3 = every 3 uploads
}

export interface DeviceClaimDescriptor {
  hash: string;
  kind: "cookie" | "client" | "hw";
  ttlMs: number | null; // null = permanent; number = bounded window (for hw+net)
}

export interface RequestDeviceTrialContext {
  setCookieHeader?: string;
  claims: DeviceClaimDescriptor[];
}

const DEFAULT_SUPER_ADMIN_EMAIL = "ittipat15616@gmail.com";
const DEFAULT_ADMIN_EMAILS = [
  "ittipat15616@gmail.com",
  "weeranan172550@gmail.com",
  "nongrily@gmail.com",
  "mimi.benyapa@gmail.com",
  "tpimlapat69@gmail.com",
];
const DEFAULT_PARTNER_DISCOUNT_EMAILS = ["weeranan172550@gmail.com"];
const DEFAULT_SPECIAL_TRIAL_EMAILS = ["ittipat556@gmail.com"];

function parseEmailList(envVal: string | undefined, fallback: string[]): Set<string> {
  if (!envVal || !envVal.trim()) {
    return new Set(fallback.map((e) => e.toLowerCase().trim()));
  }
  return new Set(
    envVal
      .split(",")
      .map((e) => e.toLowerCase().trim())
      .filter(Boolean)
  );
}

const SUPER_ADMIN_SET = parseEmailList(process.env.SUPER_ADMIN_EMAIL, [DEFAULT_SUPER_ADMIN_EMAIL]);
const ADMIN_SET = parseEmailList(process.env.ADMIN_EMAILS, DEFAULT_ADMIN_EMAILS);
const PARTNER_DISCOUNT_SET = parseEmailList(
  process.env.PARTNER_DISCOUNT_EMAILS,
  DEFAULT_PARTNER_DISCOUNT_EMAILS
);
const SPECIAL_TRIAL_SET = parseEmailList(
  process.env.SPECIAL_TRIAL_EMAILS,
  DEFAULT_SPECIAL_TRIAL_EMAILS
);

export function isServerSuperAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return SUPER_ADMIN_SET.has(email.toLowerCase().trim());
}

export function isServerAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  return SUPER_ADMIN_SET.has(clean) || ADMIN_SET.has(clean);
}

export function isServerSuperAdmin(user?: VerifiedAuthUser | null): boolean {
  return Boolean(user && user.emailVerified && isServerSuperAdminEmail(user.email));
}

export function isServerAdmin(user?: VerifiedAuthUser | null): boolean {
  return Boolean(user && user.emailVerified && isServerAdminEmail(user.email));
}

export function hasServerPartnerDiscount(user?: VerifiedAuthUser | null): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      PARTNER_DISCOUNT_SET.has(user.email.toLowerCase().trim())
  );
}

export function isServerSpecialTrialUser(user?: VerifiedAuthUser | null): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      SPECIAL_TRIAL_SET.has(user.email.toLowerCase().trim())
  );
}

// Authoritative Server Price & Credit Catalog (Single Source of Truth)
export const TIER_MONTHLY_CREDITS: Record<ServerSubscriptionTier, number> = {
  TESTING: 0,
  FREE: 0,
  STARTER: 50,
  BASIC: 120,
  PLUS: 200,
  PREMIUM: 90,
  PRO: 120,
  ULTRA: 200,
};

export const PAID_TIER_BASE_PRICES: Record<"STARTER" | "BASIC" | "PLUS", number> = {
  STARTER: 69,
  BASIC: 129,
  PLUS: 199,
};

export const PARTNER_TIER_PRICES: Record<"STARTER" | "BASIC" | "PLUS", number> = {
  STARTER: 59,
  BASIC: 115,
  PLUS: 179,
};

export const SERVER_TOPUP_CATALOG: Record<number, { price: number; bonus: number; totalCredits: number }> = {
  20: { price: 20, bonus: 0, totalCredits: 20 },
  45: { price: 45, bonus: 5, totalCredits: 50 },
  85: { price: 85, bonus: 15, totalCredits: 100 },
  125: { price: 125, bonus: 25, totalCredits: 150 },
  165: { price: 165, bonus: 35, totalCredits: 200 },
  200: { price: 200, bonus: 50, totalCredits: 250 },
  230: { price: 230, bonus: 70, totalCredits: 300 },
};

export const SERVER_LIFETIME_CATALOG: Record<
  ServerLifetimePackageId,
  {
    price: number;
    bonusCredits: number;
    grantsAllPages: boolean;
    grantsByokUnlimited: boolean;
    label: string;
  }
> = {
  ALL_PAGES: {
    price: 1390,
    bonusCredits: 200,
    grantsAllPages: true,
    grantsByokUnlimited: false,
    label: "ปลดล็อกทุกหน้าตลอดชีพ (+200 เครดิตไม่หมดอายุ)",
  },
  BYOK_UNLIMITED: {
    price: 1590,
    bonusCredits: 300,
    grantsAllPages: false,
    grantsByokUnlimited: true,
    label: "BYOK คอลไม่อั้นตลอดชีพ (+300 เครดิตไม่หมดอายุ)",
  },
  ALL_IN_ONE: {
    price: 2590,
    bonusCredits: 500,
    grantsAllPages: true,
    grantsByokUnlimited: true,
    label: "ตลอดชีพครบชุด ปลดล็อกทุกหน้า + BYOK คอลไม่อั้น (+500 เครดิตไม่หมดอายุ)",
  },
};

export const ANNUAL_MONTHS_CHARGED = 10;
export const ANNUAL_CYCLES_COUNT = 12;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const ANNUAL_DURATION_MS = ANNUAL_CYCLES_COUNT * THIRTY_DAYS_MS; // 360 days = 12 x 30-day credit cycles
const DEVICE_COOKIE_NAME = "pg_did";
const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60; // 1 year

const EPHEMERAL_DEVICE_PEPPER = crypto.randomBytes(32).toString("hex");

function getDevicePepper(): string {
  const envPepper = (process.env.TRIAL_DEVICE_PEPPER || process.env.SESSION_SECRET || "").trim();
  return envPepper || EPHEMERAL_DEVICE_PEPPER;
}

function hmacHex(input: string): string {
  return crypto.createHmac("sha256", getDevicePepper()).update(input).digest("hex");
}

function parseCookiesMap(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function parseSignedDeviceCookie(cookieHeader?: string): string | null {
  const cookies = parseCookiesMap(cookieHeader);
  const raw = cookies[DEVICE_COOKIE_NAME];
  if (!raw) return null;
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0) return null;
  const deviceId = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  if (!/^[a-zA-Z0-9_-]{16,64}$/.test(deviceId) || !/^[a-f0-9]{32,64}$/i.test(sig)) {
    return null;
  }
  const expectedSig = hmacHex(`cookie_sig:${deviceId}`).slice(0, 32);
  const a = Buffer.from(sig.toLowerCase(), "utf8");
  const b = Buffer.from(expectedSig.toLowerCase(), "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return deviceId;
}

export function createSignedDeviceCookieHeader(deviceId: string, isHttps: boolean): string {
  const sig = hmacHex(`cookie_sig:${deviceId}`).slice(0, 32);
  const value = `${deviceId}.${sig}`;
  if (isHttps) {
    return `${DEVICE_COOKIE_NAME}=${value}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `${DEVICE_COOKIE_NAME}=${value}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}; HttpOnly; SameSite=Lax`;
}

function extractCoarseNetPrefix(rawIp?: string): string {
  if (!rawIp || typeof rawIp !== "string") return "";
  const first = rawIp.split(",")[0].trim().replace(/^::ffff:/i, "");
  // IPv4 -> /24 prefix
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(first)) {
    return first.split(".").slice(0, 3).join(".");
  }
  // IPv6 -> first 3 hextets (/48)
  if (first.includes(":")) {
    return first.split(":").slice(0, 3).join(":");
  }
  return "";
}

/**
 * Extracts multi-layer non-PII device claim hashes from an incoming HTTP request.
 * Never blocks by IP alone — combines HttpOnly signed cookie + persistent client token + (hardware signals + coarse net prefix).
 */
export function extractDeviceTrialContextFromRequest(req: {
  headers?: Record<string, any>;
  ip?: string;
  protocol?: string;
  secure?: boolean;
}): RequestDeviceTrialContext {
  const headers = req.headers || {};
  const cookieHeader = typeof headers.cookie === "string" ? headers.cookie : undefined;
  const xffProto = typeof headers["x-forwarded-proto"] === "string" ? headers["x-forwarded-proto"] : "";
  const isHttps = Boolean(req.secure || req.protocol === "https" || xffProto.toLowerCase().includes("https"));

  let cookieDeviceId = parseSignedDeviceCookie(cookieHeader);
  let setCookieHeader: string | undefined;
  if (!cookieDeviceId) {
    cookieDeviceId = `ck_${crypto.randomBytes(16).toString("hex")}`;
    setCookieHeader = createSignedDeviceCookieHeader(cookieDeviceId, isHttps);
  }

  const claims: DeviceClaimDescriptor[] = [
    {
      hash: hmacHex(`cookie:${cookieDeviceId}`),
      kind: "cookie",
      ttlMs: null,
    },
  ];

  const rawClientId = typeof headers["x-device-id"] === "string" ? headers["x-device-id"].trim() : "";
  if (/^[a-zA-Z0-9_-]{16,96}$/.test(rawClientId)) {
    claims.push({
      hash: hmacHex(`client:${rawClientId}`),
      kind: "client",
      ttlMs: null,
    });
  }

  const rawSignals = typeof headers["x-device-signals"] === "string" ? headers["x-device-signals"].trim() : "";
  const rawIp =
    (typeof headers["x-forwarded-for"] === "string" ? headers["x-forwarded-for"] : "") ||
    req.ip ||
    "";
  const netPrefix = extractCoarseNetPrefix(rawIp);
  if (/^[a-zA-Z0-9_-]{16,128}$/.test(rawSignals) && netPrefix) {
    claims.push({
      hash: hmacHex(`hw:${rawSignals}:${netPrefix}`),
      kind: "hw",
      ttlMs: THIRTY_DAYS_MS,
    });
  }

  return { setCookieHeader, claims };
}

/**
 * Server-authoritative BYOK Live Call & File/Image Upload policy (applies to ALL 4 live call modes).
 * - Regular Admin (`isRegularAdmin = true`): Unlimited calls + free uploads.
 * - TESTING (30-day trial), PLUS (199 THB), ULTRA, PRO, PREMIUM: Unlimited calls (0 cr) + free uploads.
 * - BASIC (129 THB): 1 credit / 5 minutes (300s) + free uploads.
 * - STARTER (69 THB): 1 credit / 3 minutes (180s) + every 3rd upload = 1 credit (cumulative per account).
 * - FREE: 1 credit / 2 minutes (120s) + 1 credit per upload.
 */
export function getServerByokLiveRates(
  tier: ServerSubscriptionTier,
  isRegularAdmin = false,
  lifetimeByokUnlimited = false
): ServerByokLivePolicy {
  if (
    isRegularAdmin ||
    lifetimeByokUnlimited ||
    tier === "TESTING" ||
    tier === "PLUS" ||
    tier === "ULTRA" ||
    tier === "PRO" ||
    tier === "PREMIUM"
  ) {
    return {
      callIntervalSec: 0,
      isUnlimited: true,
      uploadMode: "free",
      uploadEveryN: 0,
    };
  }
  if (tier === "BASIC") {
    return {
      callIntervalSec: 300,
      isUnlimited: false,
      uploadMode: "free",
      uploadEveryN: 0,
    };
  }
  if (tier === "STARTER") {
    return {
      callIntervalSec: 180,
      isUnlimited: false,
      uploadMode: "every_n",
      uploadEveryN: 3,
    };
  }
  return {
    callIntervalSec: 120,
    isUnlimited: false,
    uploadMode: "per_upload",
    uploadEveryN: 1,
  };
}

const THAI_SHORT_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
];

/**
 * Authoritative BYOK Quota Refresh Cadence by tier & lifetime entitlements:
 * - TESTING (30d trial), PLUS (199 THB), lifetimeByokUnlimited (1,590 / 2,590 THB), ULTRA/PRO/PREMIUM, Regular Admin -> 1 day (daily)
 * - BASIC (129 THB) -> 2 days
 * - STARTER (69 THB) -> 3 days
 * - FREE (including lifetimeAllPages-only 1,390 THB without paid tier or BYOK lifetime) -> 5 days
 */
export function getServerByokRefreshIntervalDays(
  tier: ServerSubscriptionTier,
  isRegularAdmin = false,
  lifetimeByokUnlimited = false
): ByokRefreshIntervalDays {
  if (
    isRegularAdmin ||
    lifetimeByokUnlimited ||
    tier === "TESTING" ||
    tier === "PLUS" ||
    tier === "ULTRA" ||
    tier === "PRO" ||
    tier === "PREMIUM"
  ) {
    return 1;
  }
  if (tier === "BASIC") {
    return 2;
  }
  if (tier === "STARTER") {
    return 3;
  }
  return 5;
}

/**
 * Authoritative server check for full page/feature access (unlocked by ANY paid tier >= 69 THB,
 * 30-day TESTING trial, lifetimeAllPages, or Regular Admin; Super Admin honors simulated state).
 */
export function hasServerFullPageAccess(
  state: Pick<ServerSubscriptionState, "tier" | "lifetimeAllPages">,
  authUser?: VerifiedAuthUser | null
): boolean {
  const superAdmin = isServerSuperAdmin(authUser);
  const regularAdmin = isServerAdmin(authUser) && !superAdmin;
  if (regularAdmin) return true;
  return state.tier !== "FREE" || Boolean(state.lifetimeAllPages);
}

/**
 * Fixed calendar-cycle calculator anchored on Pacific Time (America/Los_Angeles midnight = ~15:00 ICT).
 * Everyone in the same cadence bucket resets simultaneously every N calendar days.
 */
export function getServerByokCycleInfo(
  intervalDays: ByokRefreshIntervalDays,
  nowMs: number = Date.now()
): ServerByokCycleInfo {
  let y = 1970;
  let m = 1;
  let d = 1;
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const parts = formatter.format(new Date(nowMs)).split("-");
    y = Number(parts[0]) || 1970;
    m = Number(parts[1]) || 1;
    d = Number(parts[2]) || 1;
  } catch {
    const ptDate = new Date(nowMs - 8 * 60 * 60 * 1000);
    y = ptDate.getUTCFullYear();
    m = ptDate.getUTCMonth() + 1;
    d = ptDate.getUTCDate();
  }

  const dayIndex = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  const cycleIndex = Math.floor(dayIndex / intervalDays);
  const cycleStartDayIndex = cycleIndex * intervalDays;
  const nextResetDayIndex = (cycleIndex + 1) * intervalDays;
  const daysUntilReset = Math.max(1, nextResetDayIndex - dayIndex);

  const nextResetUtc = new Date(nextResetDayIndex * 86_400_000);
  const ny = nextResetUtc.getUTCFullYear();
  const nm = nextResetUtc.getUTCMonth(); // 0-indexed
  const nd = nextResetUtc.getUTCDate();
  // 00:00 PST = 08:00 UTC = 15:00 ICT (same calendar day in Thailand)
  const nextResetAtMs = Date.UTC(ny, nm, nd, 8, 0, 0);
  const nextResetLabelThai =
    intervalDays === 1
      ? "วันนี้/พรุ่งนี้ 15:00 น."
      : `${nd} ${THAI_SHORT_MONTHS[nm]} 15:00 น.`;
  const cadenceLabelThai = intervalDays === 1 ? "ทุกวัน" : `ทุก ${intervalDays} วัน`;

  return {
    refreshIntervalDays: intervalDays,
    periodKey: `d${intervalDays}_${cycleIndex}`,
    cycleStartDayIndex,
    nextResetDayIndex,
    daysUntilReset,
    nextResetAtMs,
    nextResetLabelThai,
    cadenceLabelThai,
  };
}

export function buildResetByokUsageDocument(
  intervalDays: ByokRefreshIntervalDays,
  nowMs: number = Date.now()
) {
  const cycle = getServerByokCycleInfo(intervalDays, nowMs);
  return {
    periodKey: cycle.periodKey,
    refreshIntervalDays: intervalDays,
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
    resetAt: nowMs,
    updatedAt: nowMs,
  };
}

/**
 * Fast, side-effect-free loader for the user's current effective subscription state on the server.
 */
export async function loadEffectiveServerSubscription(
  db: Firestore | null,
  authUser: VerifiedAuthUser
): Promise<ServerSubscriptionState> {
  if (!db) {
    return computeEffectiveState(createDefaultFreeState(), authUser.email, authUser.emailVerified).state;
  }
  try {
    const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
    const snap = await subRef.get();
    const raw = snap.exists ? (snap.data() as Partial<ServerSubscriptionState>) : createDefaultFreeState();
    const effective = computeEffectiveState(raw, authUser.email, authUser.emailVerified);
    return effective.state;
  } catch (err) {
    console.error("[BillingService] loadEffectiveServerSubscription error:", err);
    return computeEffectiveState(createDefaultFreeState(), authUser.email, authUser.emailVerified).state;
  }
}

export function getTierPricesForUser(user?: VerifiedAuthUser | null): Record<"STARTER" | "BASIC" | "PLUS", number> {
  if (hasServerPartnerDiscount(user)) {
    return { ...PARTNER_TIER_PRICES };
  }
  return { ...PAID_TIER_BASE_PRICES };
}

function getTodayString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function createDefaultFreeState(): ServerSubscriptionState {
  return {
    tier: "FREE",
    billingCycle: "monthly",
    dailyCredits: 0,
    maxDailyCredits: 0,
    purchasedCredits: 0,
    lastDailyResetDate: getTodayString(),
    nextCreditResetAt: null,
    lastCreditResetAt: null,
    expiresAt: null,
    lifetimeAllPages: false,
    lifetimeByokUnlimited: false,
    lifetimePurchasedAt: null,
    byokUploadCount: 0,
    chatMessageCount: 0,
    callSecondsCount: 0,
  };
}

function normalizeNonNegInt(val: any): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

export function computeEffectiveState(
  raw: Partial<ServerSubscriptionState>,
  userEmail?: string | null,
  emailVerified = true
): { state: ServerSubscriptionState; changed: boolean } {
  let changed = false;
  const now = Date.now();
  const state: ServerSubscriptionState = {
    ...createDefaultFreeState(),
    ...raw,
    billingCycle: raw.billingCycle === "annual" ? "annual" : "monthly",
    dailyCredits: normalizeNonNegInt(raw.dailyCredits),
    maxDailyCredits: normalizeNonNegInt(raw.maxDailyCredits),
    purchasedCredits: normalizeNonNegInt(raw.purchasedCredits),
    byokUploadCount: normalizeNonNegInt(raw.byokUploadCount),
    lifetimeAllPages: Boolean(raw.lifetimeAllPages),
    lifetimeByokUnlimited: Boolean(raw.lifetimeByokUnlimited),
    lifetimePurchasedAt: raw.lifetimePurchasedAt ?? null,
    chatMessageCount: normalizeNonNegInt(raw.chatMessageCount),
    callSecondsCount: normalizeNonNegInt(raw.callSecondsCount),
  };

  const superAdmin = emailVerified && isServerSuperAdminEmail(userEmail);
  const regularAdmin = emailVerified && isServerAdminEmail(userEmail) && !superAdmin;

  if (superAdmin) {
    if (!state.tier) {
      state.tier = "ULTRA";
      changed = true;
    }
    state.isTrial = state.tier === "TESTING";
    if (state.tier === "ULTRA") {
      const targetExpiry = now + 100 * 365 * 24 * 60 * 60 * 1000;
      if (!state.expiresAt || state.expiresAt - now < 50 * 365 * 24 * 60 * 60 * 1000) {
        state.expiresAt = targetExpiry;
        changed = true;
      }
      if (state.purchasedCredits < 1000 && !state.hasReceivedAdminCredits) {
        state.purchasedCredits = Math.max(state.purchasedCredits, 10000);
        state.hasReceivedAdminCredits = true;
        changed = true;
      }
      return { state, changed };
    } else if (state.tier === "FREE") {
      state.expiresAt = null;
      state.dailyCredits = 0;
      state.maxDailyCredits = 0;
      state.nextCreditResetAt = null;
      state.lastCreditResetAt = null;
      state.isTrial = false;
      return { state, changed };
    }
  } else if (regularAdmin) {
    const lifetimeExpiry = now + 100 * 365 * 24 * 60 * 60 * 1000;
    if (state.tier !== "STARTER") {
      state.tier = "STARTER";
      changed = true;
    }
    if (!state.expiresAt || state.expiresAt - now < 50 * 365 * 24 * 60 * 60 * 1000) {
      state.expiresAt = lifetimeExpiry;
      changed = true;
    }
    if (state.dailyCredits !== 0 || state.maxDailyCredits !== 0) {
      state.dailyCredits = 0;
      state.maxDailyCredits = 0;
      changed = true;
    }
    if (state.isTrial) {
      state.isTrial = false;
      changed = true;
    }
    state.nextCreditResetAt = null;
    state.lastCreditResetAt = null;
    return { state, changed };
  } else {
    // Regular user: normalize only truly abnormal dev-era expirations (> 5 years, allowing stacked annual plans!),
    // NEVER wipe purchasedCredits or permanent lifetime flags!
    const isAbnormalLifetime = Boolean(state.expiresAt && state.expiresAt - now > 5 * 365 * 24 * 60 * 60 * 1000);
    if (state.tier === "ULTRA" || isAbnormalLifetime) {
      state.tier = "TESTING";
      state.billingCycle = "monthly";
      state.expiresAt = now + THIRTY_DAYS_MS;
      state.isTrial = true;
      state.hasReceivedTestingTrial = true;
      state.dailyCredits = 0;
      state.maxDailyCredits = 0;
      state.nextCreditResetAt = null;
      changed = true;
    }
  }

  // Standard monthly/annual expiration check (skipped only for Super Admin ULTRA above).
  // STRICT GUARANTEE: NEVER modifies purchasedCredits, lifetimeAllPages, or lifetimeByokUnlimited!
  if (!superAdmin && state.tier !== "FREE" && state.expiresAt && now > state.expiresAt) {
    state.tier = "FREE";
    state.billingCycle = "monthly";
    state.maxDailyCredits = 0;
    state.dailyCredits = 0;
    state.expiresAt = null;
    state.nextCreditResetAt = null;
    state.lastCreditResetAt = null;
    state.isTrial = false;
    changed = true;
  }

  const tierMax = TIER_MONTHLY_CREDITS[state.tier] ?? 0;
  if (state.maxDailyCredits !== tierMax) {
    state.maxDailyCredits = tierMax;
    changed = true;
  }

  if (tierMax === 0 || state.tier === "FREE") {
    if (state.dailyCredits !== 0) {
      state.dailyCredits = 0;
      changed = true;
    }
    if (state.nextCreditResetAt) {
      state.nextCreditResetAt = null;
      changed = true;
    }
  } else if (
    state.billingCycle === "annual" &&
    state.expiresAt &&
    now < state.expiresAt
  ) {
    // Automatic 30-day credit drip for active annual subscriptions (12 cycles x 30 days).
    // STRICT GUARANTEE: Refreshes ONLY dailyCredits; NEVER touches purchasedCredits!
    if (state.nextCreditResetAt && now >= state.nextCreditResetAt) {
      let nextReset = state.nextCreditResetAt;
      while (nextReset <= now) {
        nextReset += THIRTY_DAYS_MS;
      }
      state.dailyCredits = tierMax;
      state.lastCreditResetAt = now;
      state.nextCreditResetAt = nextReset < state.expiresAt ? nextReset : null;
      changed = true;
    } else if (state.nextCreditResetAt && state.nextCreditResetAt >= state.expiresAt) {
      state.nextCreditResetAt = null;
      changed = true;
    }
  } else if (state.nextCreditResetAt) {
    state.nextCreditResetAt = null;
    changed = true;
  }

  return { state, changed };
}

/**
 * Server-authoritative subscription loader/initializer for GET /api/billing/me.
 * - Grants 1-month (30-day) TESTING trial (0 free AI credits, Plus-level BYOK call perks) to the FIRST account on a device.
 * - Allows multiple accounts on the same device (never blocks login!), but 2nd+ accounts start on FREE Plan automatically.
 * - Backfills device claims for existing accounts that already received a trial so switching to a 2nd account on the same device is caught.
 */
export async function getOrInitializeUserSubscription(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  deviceClaims: DeviceClaimDescriptor[] = []
): Promise<{
  subscription: ServerSubscriptionState;
  role: { isAdmin: boolean; isSuperAdmin: boolean; hasPartnerDiscount: boolean };
  tierPrices: Record<"STARTER" | "BASIC" | "PLUS", number>;
}> {
  const role = {
    isAdmin: isServerAdmin(authUser),
    isSuperAdmin: isServerSuperAdmin(authUser),
    hasPartnerDiscount: hasServerPartnerDiscount(authUser),
  };
  const tierPrices = getTierPricesForUser(authUser);

  if (!db) {
    const { state } = computeEffectiveState(createDefaultFreeState(), authUser.email, authUser.emailVerified);
    return { subscription: state, role, tierPrices };
  }

  const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
  const now = Date.now();
  const uniqueClaims = Array.from(
    new Map(deviceClaims.filter((c) => c.hash && /^[a-f0-9]{32,64}$/i.test(c.hash)).map((c) => [c.hash, c])).values()
  );

  // Best-effort backfill of device claims for already-initialized non-admin users who previously claimed trial
  const backfillDeviceClaimsForExistingUser = async (uid: string) => {
    if (uniqueClaims.length === 0) return;
    await Promise.all(
      uniqueClaims.map(async (claim) => {
        try {
          const ref = db.doc(`trial_device_claims/${claim.hash}`);
          await ref.create({
            claimedByUid: uid,
            kind: claim.kind,
            claimedAt: now,
            expiresAt: claim.ttlMs ? now + claim.ttlMs : null,
          });
        } catch {
          // Already claimed (either by this user or another user) — never overwrite existing owner!
        }
      })
    );
  };

  const snap = await subRef.get();

  // Fast path: Admin / Super Admin or already-evaluated user
  if (snap.exists) {
    const raw = snap.data() as Partial<ServerSubscriptionState>;
    const merged: ServerSubscriptionState = {
      ...createDefaultFreeState(),
      ...raw,
      purchasedCredits: normalizeNonNegInt(raw.purchasedCredits),
      dailyCredits: normalizeNonNegInt(raw.dailyCredits),
      byokUploadCount: normalizeNonNegInt(raw.byokUploadCount),
    };

    if (isServerSpecialTrialUser(authUser) && merged.tier !== "TESTING" && !merged.hasReceivedTestingTrial) {
      merged.hasReceivedTestingTrial = false;
    }

    const isPayingCustomer = merged.tier !== "FREE" && merged.tier !== "TESTING" && !merged.isTrial;
    const needsTrialDecision = !role.isAdmin && !role.isSuperAdmin && !merged.hasReceivedTestingTrial && !isPayingCustomer;

    if (!needsTrialDecision) {
      const effective = computeEffectiveState(merged, authUser.email, authUser.emailVerified);
      if (effective.changed) {
        await subRef.set({ ...effective.state, updatedAt: now }, { merge: true });
      }
      if (!role.isAdmin && !role.isSuperAdmin && (merged.hasReceivedTestingTrial || merged.tier === "TESTING")) {
        void backfillDeviceClaimsForExistingUser(authUser.uid);
      }
      return { subscription: effective.state, role, tierPrices };
    }
  } else if (role.isAdmin || role.isSuperAdmin) {
    // Admin / Super Admin brand-new doc: bypass device trial guard
    const effective = computeEffectiveState(createDefaultFreeState(), authUser.email, authUser.emailVerified);
    await subRef.set({ ...effective.state, updatedAt: now }, { merge: true });
    return { subscription: effective.state, role, tierPrices };
  }

  // Atomic Trial Eligibility Transaction (brand-new or unclaimed non-admin user)
  const finalState = await db.runTransaction(async (tx) => {
    const claimRefs = uniqueClaims.map((c) => db.doc(`trial_device_claims/${c.hash}`));
    const [txSubSnap, ...claimSnaps] = await Promise.all([tx.get(subRef), ...claimRefs.map((r) => tx.get(r))]);

    const rawExisting = txSubSnap.exists ? (txSubSnap.data() as Partial<ServerSubscriptionState>) : null;
    const baseState: ServerSubscriptionState = rawExisting
      ? {
          ...createDefaultFreeState(),
          ...rawExisting,
          purchasedCredits: normalizeNonNegInt(rawExisting.purchasedCredits),
          dailyCredits: normalizeNonNegInt(rawExisting.dailyCredits),
          byokUploadCount: normalizeNonNegInt(rawExisting.byokUploadCount),
        }
      : createDefaultFreeState();

    // Double-check inside transaction in case a concurrent request already initialized this user
    const alreadyPaying = baseState.tier !== "FREE" && baseState.tier !== "TESTING" && !baseState.isTrial;
    if (baseState.hasReceivedTestingTrial || alreadyPaying) {
      const effective = computeEffectiveState(baseState, authUser.email, authUser.emailVerified);
      if (effective.changed) {
        tx.set(subRef, { ...effective.state, updatedAt: now }, { merge: true });
      }
      return effective.state;
    }

    // Check whether ANY device claim belongs to a DIFFERENT account (and has not expired)
    let deviceAlreadyClaimedByAnother = false;
    for (let i = 0; i < claimSnaps.length; i++) {
      const cSnap = claimSnaps[i];
      if (!cSnap.exists) continue;
      const cData = cSnap.data() || {};
      const exp = typeof cData.expiresAt === "number" ? cData.expiresAt : null;
      if (exp && now > exp) continue;
      if (cData.claimedByUid && cData.claimedByUid !== authUser.uid) {
        deviceAlreadyClaimedByAnother = true;
        break;
      }
    }

    if (deviceAlreadyClaimedByAnother) {
      // Allow login normally, but start on FREE Plan instead of granting another 30-day trial
      baseState.tier = "FREE";
      baseState.dailyCredits = 0;
      baseState.maxDailyCredits = 0;
      baseState.expiresAt = null;
      baseState.isTrial = false;
      baseState.hasReceivedTestingTrial = true;
      baseState.trialUnavailableOnDevice = true;
    } else {
      // First account on this device: grant 1-month (30-day) TESTING trial (0 free credits, Plus-level BYOK call perks)
      baseState.tier = "TESTING";
      baseState.dailyCredits = 0;
      baseState.maxDailyCredits = 0;
      baseState.expiresAt = now + THIRTY_DAYS_MS;
      baseState.isTrial = true;
      baseState.hasReceivedTestingTrial = true;
      baseState.trialUnavailableOnDevice = false;

      // Record all device claims atomically inside the same transaction
      for (let i = 0; i < uniqueClaims.length; i++) {
        const c = uniqueClaims[i];
        const cSnap = claimSnaps[i];
        const cData = cSnap.exists ? cSnap.data() || {} : null;
        const expired = cData && typeof cData.expiresAt === "number" && now > cData.expiresAt;
        if (!cSnap.exists || expired) {
          tx.set(claimRefs[i], {
            claimedByUid: authUser.uid,
            kind: c.kind,
            claimedAt: now,
            expiresAt: c.ttlMs ? now + c.ttlMs : null,
          });
        }
      }
    }

    const effective = computeEffectiveState(baseState, authUser.email, authUser.emailVerified);
    tx.set(subRef, { ...effective.state, updatedAt: now }, { merge: true });
    return effective.state;
  });

  return { subscription: finalState, role, tierPrices };
}

/**
 * Atomic BYOK Live Image/File Upload Metering (applies to ALL 4 live call modes):
 * - Regular Admin / TESTING / PLUS / BASIC / ULTRA / PRO / PREMIUM -> 0 credits (free)
 * - STARTER (69 THB) -> cumulative per-account counter across calls; every 3rd upload deducts 1 credit & resets counter to 0
 * - FREE -> deducts 1 credit per upload
 */
export async function chargeByokLiveUploadAtomic(
  db: Firestore | null,
  authUser: VerifiedAuthUser
): Promise<{
  ok: boolean;
  chargedCredits: number;
  uploadCount: number;
  uploadEveryN: number;
  subscription?: ServerSubscriptionState;
  error?: string;
}> {
  if (!db) {
    return {
      ok: false,
      chargedCredits: 0,
      uploadCount: 0,
      uploadEveryN: 0,
      error: "ระบบฐานข้อมูลเครดิตไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่อีกครั้ง",
    };
  }

  const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
  const now = Date.now();
  const isRegularAdmin = isServerAdmin(authUser) && !isServerSuperAdmin(authUser);

  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(subRef);
      const raw = snap.exists ? (snap.data() as Partial<ServerSubscriptionState>) : createDefaultFreeState();
      const { state } = computeEffectiveState(raw, authUser.email, authUser.emailVerified);
      const policy = getServerByokLiveRates(state.tier, isRegularAdmin, Boolean(state.lifetimeByokUnlimited));

      if (policy.uploadMode === "free") {
        return {
          ok: true,
          chargedCredits: 0,
          uploadCount: 0,
          uploadEveryN: 0,
          subscription: state,
        };
      }

      if (policy.uploadMode === "every_n") {
        const currentCount = normalizeNonNegInt(state.byokUploadCount);
        const nextCount = currentCount + 1;

        if (nextCount < policy.uploadEveryN) {
          state.byokUploadCount = nextCount;
          tx.set(subRef, { ...state, updatedAt: now }, { merge: true });
          return {
            ok: true,
            chargedCredits: 0,
            uploadCount: nextCount,
            uploadEveryN: policy.uploadEveryN,
            subscription: state,
          };
        }

        // 3rd upload: require 1 credit and reset counter to 0 atomically
        const total = state.dailyCredits + state.purchasedCredits;
        if (total < 1) {
          return {
            ok: false,
            chargedCredits: 0,
            uploadCount: currentCount,
            uploadEveryN: policy.uploadEveryN,
            subscription: state,
            error:
              "อัปโหลดรูปภาพ/ไฟล์ครบ 3 ครั้งแล้ว (แพ็กเกจ Starter โหมด BYOK หัก 1 เครดิตทุกๆ 3 ครั้ง) แต่เครดิตไม่เพียงพอ กรุณาเติมเครดิตหรืออัปเกรดเป็น Basic/Plus เพื่ออัปโหลดฟรีครับ",
          };
        }

        if (state.dailyCredits >= 1) {
          state.dailyCredits -= 1;
        } else {
          state.purchasedCredits -= 1;
        }
        state.byokUploadCount = 0;
        tx.set(subRef, { ...state, updatedAt: now }, { merge: true });
        return {
          ok: true,
          chargedCredits: 1,
          uploadCount: 0,
          uploadEveryN: policy.uploadEveryN,
          subscription: state,
        };
      }

      // per_upload (FREE plan): 1 credit per upload
      const total = state.dailyCredits + state.purchasedCredits;
      if (total < 1) {
        return {
          ok: false,
          chargedCredits: 0,
          uploadCount: 0,
          uploadEveryN: 1,
          subscription: state,
          error:
            "เครดิตไม่เพียงพอสำหรับการอัปโหลดรูปภาพ/ไฟล์ในสาย (แพ็กเกจ Free โหมด BYOK คิด 1 เครดิต/ครั้ง) กรุณาเติมเครดิตหรืออัปเกรดเป็น Basic/Plus เพื่ออัปโหลดฟรีครับ",
        };
      }

      if (state.dailyCredits >= 1) {
        state.dailyCredits -= 1;
      } else {
        state.purchasedCredits -= 1;
      }
      tx.set(subRef, { ...state, updatedAt: now }, { merge: true });
      return {
        ok: true,
        chargedCredits: 1,
        uploadCount: 0,
        uploadEveryN: 1,
        subscription: state,
      };
    });
  } catch (err: any) {
    console.error("[BillingService] chargeByokLiveUploadAtomic error:", err?.message || err);
    return {
      ok: false,
      chargedCredits: 0,
      uploadCount: 0,
      uploadEveryN: 0,
      error: "ไม่สามารถตรวจสอบและหักเครดิตอัปโหลดไฟล์ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง",
    };
  }
}

/**
 * Atomic server-side credit deduction (Daily/Monthly tier credits first, then Purchased top-up credits).
 * Returns { ok, deductedFromDaily, deductedFromPurchased, subscription }.
 */
export async function deductServerCreditsAtomic(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  amount: number
): Promise<{
  ok: boolean;
  deductedFromDaily: number;
  deductedFromPurchased: number;
  subscription: ServerSubscriptionState | null;
  dbUnavailable?: boolean;
  error?: string;
}> {
  const cleanAmount = Math.max(0, Math.floor(Number(amount) || 0));
  if (cleanAmount <= 0) {
    return { ok: true, deductedFromDaily: 0, deductedFromPurchased: 0, subscription: null };
  }
  if (!db) {
    return {
      ok: false,
      deductedFromDaily: 0,
      deductedFromPurchased: 0,
      subscription: null,
      dbUnavailable: true,
      error: "ระบบฐานข้อมูลเครดิตไม่พร้อมใช้งานชั่วคราว (ยังไม่ได้หักเครดิตครับ) กรุณาลองใหม่หรือเชื่อมต่อคีย์ BYOK ฟรีเพื่อใช้งานต่อได้ทันที",
    };
  }

  const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
  const now = Date.now();

  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(subRef);
      const raw = snap.exists ? (snap.data() as Partial<ServerSubscriptionState>) : createDefaultFreeState();
      const { state } = computeEffectiveState(raw, authUser.email, authUser.emailVerified);

      const total = state.dailyCredits + state.purchasedCredits;
      if (total < cleanAmount) {
        return {
          ok: false,
          deductedFromDaily: 0,
          deductedFromPurchased: 0,
          subscription: state,
          error: `เครดิตไม่เพียงพอ (ต้องใช้ ${cleanAmount} เครดิต แต่คุณมี ${total} เครดิต)`,
        };
      }

      let remaining = cleanAmount;
      const fromDaily = Math.min(state.dailyCredits, remaining);
      state.dailyCredits -= fromDaily;
      remaining -= fromDaily;

      const fromPurchased = Math.min(state.purchasedCredits, remaining);
      state.purchasedCredits -= fromPurchased;
      remaining -= fromPurchased;

      if (remaining > 0) {
        return {
          ok: false,
          deductedFromDaily: 0,
          deductedFromPurchased: 0,
          subscription: state,
          error: "เครดิตไม่เพียงพอ",
        };
      }

      tx.set(subRef, { ...state, updatedAt: now }, { merge: true });
      return {
        ok: true,
        deductedFromDaily: fromDaily,
        deductedFromPurchased: fromPurchased,
        subscription: state,
      };
    });
  } catch (err: any) {
    console.error("[BillingService] deductServerCreditsAtomic Firestore error:", err?.message || err);
    return {
      ok: false,
      deductedFromDaily: 0,
      deductedFromPurchased: 0,
      subscription: null,
      dbUnavailable: true,
      error: "ระบบฐานข้อมูลเครดิตไม่พร้อมใช้งานชั่วคราว (ยังไม่ได้หักเครดิตครับ) กรุณาลองใหม่หรือเชื่อมต่อคีย์ BYOK ฟรีเพื่อใช้งานต่อได้ทันที",
    };
  }
}

/**
 * Atomic server-side credit refund (used when upstream AI fails after deduction).
 */
export async function refundServerCreditsAtomic(
  db: Firestore | null,
  uid: string,
  fromDaily: number,
  fromPurchased: number
): Promise<void> {
  if (!db || (fromDaily <= 0 && fromPurchased <= 0)) return;
  const subRef = db.doc(`users/${uid}/subscription/current`);
  const now = Date.now();
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(subRef);
      if (!snap.exists) return;
      const data = snap.data() as Partial<ServerSubscriptionState>;
      const dailyCredits = normalizeNonNegInt(data.dailyCredits) + Math.max(0, Math.floor(fromDaily));
      const purchasedCredits = normalizeNonNegInt(data.purchasedCredits) + Math.max(0, Math.floor(fromPurchased));
      tx.set(subRef, { dailyCredits, purchasedCredits, updatedAt: now }, { merge: true });
    });
  } catch (err) {
    console.error("[BillingService] Failed to refund credits atomically:", err);
  }
}

export interface PurchaseSpec {
  itemType: "tier" | "lifetime" | "topup";
  tierId?: "STARTER" | "BASIC" | "PLUS";
  billingCycle?: ServerBillingCycle;
  lifetimePackageId?: ServerLifetimePackageId;
  topupAmount?: number;
}

export interface ResolvedPurchase {
  itemType: "tier" | "lifetime" | "topup";
  packageId: string;
  expectedAmount: number;
  tierId?: "STARTER" | "BASIC" | "PLUS";
  billingCycle?: ServerBillingCycle;
  lifetimePackageId?: ServerLifetimePackageId;
  grantsAllPages?: boolean;
  grantsByokUnlimited?: boolean;
  creditsGranted: number;
  label: string;
}

export function resolveServerPurchase(
  authUser: VerifiedAuthUser,
  spec: PurchaseSpec
): ResolvedPurchase | null {
  if (spec.itemType === "tier") {
    const tierId = spec.tierId;
    if (tierId !== "STARTER" && tierId !== "BASIC" && tierId !== "PLUS") {
      return null;
    }
    const billingCycle: ServerBillingCycle = spec.billingCycle === "annual" ? "annual" : "monthly";
    const prices = getTierPricesForUser(authUser);
    const monthlyPrice = prices[tierId];
    const expectedAmount = billingCycle === "annual" ? monthlyPrice * ANNUAL_MONTHS_CHARGED : monthlyPrice;
    return {
      itemType: "tier",
      packageId: billingCycle === "annual" ? `tier_${tierId}_annual` : `tier_${tierId}`,
      expectedAmount,
      tierId,
      billingCycle,
      creditsGranted: TIER_MONTHLY_CREDITS[tierId],
      label:
        billingCycle === "annual"
          ? `แพ็กเกจ ${tierId} รายปี (12 รอบ × 30 วัน)`
          : `แพ็กเกจ ${tierId} (30 วัน)`,
    };
  }

  if (spec.itemType === "lifetime") {
    const pkgId = spec.lifetimePackageId;
    if (pkgId !== "ALL_PAGES" && pkgId !== "BYOK_UNLIMITED" && pkgId !== "ALL_IN_ONE") {
      return null;
    }
    const entry = SERVER_LIFETIME_CATALOG[pkgId];
    return {
      itemType: "lifetime",
      packageId: `lifetime_${pkgId}`,
      expectedAmount: entry.price,
      lifetimePackageId: pkgId,
      grantsAllPages: entry.grantsAllPages,
      grantsByokUnlimited: entry.grantsByokUnlimited,
      creditsGranted: entry.bonusCredits,
      label: entry.label,
    };
  }

  if (spec.itemType === "topup") {
    const amt = Math.floor(Number(spec.topupAmount) || 0);
    const entry = SERVER_TOPUP_CATALOG[amt];
    if (!entry) return null;
    return {
      itemType: "topup",
      packageId: `topup_${amt}`,
      expectedAmount: entry.price,
      creditsGranted: entry.totalCredits,
      label: `เติมเครดิต ${entry.totalCredits} เครดิต`,
    };
  }

  return null;
}

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function sanitizeExtractedRef(rawRef: any): string | null {
  if (typeof rawRef !== "string") return null;
  const cleaned = rawRef.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  // Genuine Thai bank transfer refs are typically 10–40 alphanumeric chars
  if (cleaned.length < 8 || cleaned.length > 64) return null;
  return cleaned;
}

export interface VerifySlipRequestPayload {
  imageUrl: string;
  rawQr?: string | null;
  itemType: "tier" | "lifetime" | "topup";
  tierId?: "STARTER" | "BASIC" | "PLUS";
  billingCycle?: ServerBillingCycle;
  lifetimePackageId?: ServerLifetimePackageId;
  topupAmount?: number;
}

export interface VerifySlipServerResult {
  status: number;
  success: boolean;
  isValid: boolean;
  message: string;
  reason?: string;
  transRef?: string;
  amount?: number;
  timestamp?: number;
  subscription?: ServerSubscriptionState;
}

const SLIP_VISION_FALLBACK_CHAIN = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
] as const;

/**
 * Full Server-Authoritative PromptPay Slip Verification + 3-Layer Anti-Replay + Atomic Fulfillment.
 * - Never trusts client expectedAmount (computes authoritative price from Server Catalog).
 * - Fail-closed if Firestore Admin DB is unavailable.
 * - Checks 3 independent anti-replay keys (QR hash, server-computed SHA-256 image bytes hash, AI-extracted printed Bank Ref).
 * - Uses resilient Gemini Vision fallback chain (gemini-4-hydrogen -> gemini-3.5-flash-lite -> gemini-3.1-flash-lite -> gemini-3.8-flash).
 * - Stores ONLY safe audit metadata in verified_slips (no full base64 slip image stored in Firestore).
 */
export async function verifyAndApplySlipPayment(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  payload: VerifySlipRequestPayload,
  getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI
): Promise<VerifySlipServerResult> {
  if (!authUser.emailVerified) {
    return {
      status: 403,
      success: false,
      isValid: false,
      message: "⛔ บัญชีของคุณยังไม่ได้ยืนยันอีเมล กรุณาเข้าสู่ระบบด้วยบัญชี Google ที่ยืนยันแล้ว",
      reason: "บัญชียังไม่ยืนยันอีเมล",
    };
  }

  // Fail-closed: NEVER allow slip verification to succeed if Firestore Admin DB is unavailable
  if (!db) {
    return {
      status: 503,
      success: false,
      isValid: false,
      message: "⛔ ระบบฐานข้อมูลตรวจสอบสลิปยังไม่พร้อมใช้งานชั่วคราว กรุณาลองใหม่ภายหลังหรือติดต่อผู้ดูแลระบบ",
      reason: "ฐานข้อมูลตรวจสอบสลิปไม่พร้อมใช้งาน",
    };
  }

  // 1. Resolve authoritative purchase price & grant from Server Catalog
  const purchase = resolveServerPurchase(authUser, {
    itemType: payload.itemType,
    tierId: payload.tierId,
    billingCycle: payload.billingCycle,
    lifetimePackageId: payload.lifetimePackageId,
    topupAmount: payload.topupAmount,
  });
  if (!purchase) {
    return {
      status: 400,
      success: false,
      isValid: false,
      message: "⛔ รายการแพ็กเกจหรือจำนวนเครดิตที่เลือกไม่ถูกต้อง กรุณารีเฟรชหน้าแล้วเลือกใหม่อีกครั้ง",
      reason: "รหัสแพ็กเกจไม่ถูกต้อง",
    };
  }

  // 2. Validate & decode image data; compute authoritative server-side SHA-256 of image bytes
  if (!payload.imageUrl || typeof payload.imageUrl !== "string") {
    return {
      status: 400,
      success: false,
      isValid: false,
      message: "⛔ ไม่พบรูปภาพสลิปที่อัปโหลด กรุณาเลือกรูปสลิปใหม่",
      reason: "ไม่พบรูปภาพสลิป",
    };
  }

  let mimeType = "image/jpeg";
  let base64Data = payload.imageUrl.trim();
  const dataUriMatch = base64Data.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : dataUriMatch[1].toLowerCase();
    base64Data = dataUriMatch[2];
  }

  let imageBuffer: Buffer;
  try {
    imageBuffer = Buffer.from(base64Data, "base64");
  } catch {
    return {
      status: 400,
      success: false,
      isValid: false,
      message: "⛔ ไฟล์รูปภาพสลิปไม่ถูกต้อง กรุณาอัปโหลดไฟล์ JPG หรือ PNG",
      reason: "ไฟล์รูปภาพไม่ถูกต้อง",
    };
  }

  if (imageBuffer.length < 1024 || imageBuffer.length > 6 * 1024 * 1024) {
    return {
      status: 400,
      success: false,
      isValid: false,
      message: "⛔ ขนาดรูปภาพสลิปไม่ถูกต้อง (ต้องมีขนาดไม่เกิน 6 MB)",
      reason: "ขนาดไฟล์รูปภาพไม่ถูกต้อง",
    };
  }

  const serverFileHash = sha256Hex(imageBuffer);
  const cleanQr =
    typeof payload.rawQr === "string" && payload.rawQr.trim().length >= 12 && payload.rawQr.trim().length <= 512
      ? payload.rawQr.trim()
      : null;

  // Always build a Firestore-safe document ID (no slashes or special chars can ever break doc path!)
  const slipDocId = cleanQr
    ? `QR_${sha256Hex(cleanQr).slice(0, 40)}`
    : `HASH_${serverFileHash.slice(0, 40)}`;
  const hashLockRef = db.doc(`verified_slip_hashes/${serverFileHash}`);
  const slipDocRef = db.doc(`verified_slips/${slipDocId}`);

  // 3. Pre-check duplicate locks BEFORE invoking AI Vision (saves cost & fails closed on DB error)
  try {
    const [existingSlip, existingHash] = await Promise.all([slipDocRef.get(), hashLockRef.get()]);
    if (existingSlip.exists || existingHash.exists) {
      return {
        status: 409,
        success: false,
        isValid: false,
        message: "⛔ สลิปนี้ถูกใช้งานเปิดแพ็กเกจ/เติมเครดิตไปแล้ว ไม่สามารถนำสลิปเดิมมาใช้ซ้ำได้",
        reason: "สลิปซ้ำ",
      };
    }
  } catch (dbErr: any) {
    console.error("[BillingService] Pre-check duplicate slip DB error (fail-closed):", dbErr?.message || dbErr);
    return {
      status: 503,
      success: false,
      isValid: false,
      message: "⛔ ไม่สามารถตรวจสอบประวัติสลิปกับฐานข้อมูลได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง",
      reason: "ฐานข้อมูลขัดข้อง",
    };
  }

  // 4. AI Vision Verification with resilient model fallback chain (gemini-4-hydrogen -> gemini-3.5-flash-lite -> gemini-3.1-flash-lite -> gemini-3.8-flash)
  const now = new Date();
  const threeHoursAgo = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const currentDateTimeTh = now.toLocaleString("th-TH", {
    timeZone: "Asia/Bangkok",
    dateStyle: "short",
    timeStyle: "medium",
  });
  const threeHoursAgoTh = threeHoursAgo.toLocaleString("th-TH", {
    timeZone: "Asia/Bangkok",
    dateStyle: "short",
    timeStyle: "medium",
  });

  const prompt = `You are an expert fraud detection AI. You are given an image that a user uploaded as a Thai bank transfer slip (สลิปโอนเงิน).
The expected transfer amount is ${purchase.expectedAmount} THB.
The current time of upload is: ${currentDateTimeTh} (Timezone: Asia/Bangkok).
The time 3 hours ago was: ${threeHoursAgoTh} (Timezone: Asia/Bangkok).

Please verify ALL 7 rules STRICTLY. If ANY rule fails, the slip is invalid:
1. Authenticity: Is the image a legitimate Thai bank transfer slip (not edited, not a chat screenshot, not a pending/draft screen)?
2. Amount: Does the slip clearly show a transfer amount EXACTLY equal to ${purchase.expectedAmount} THB?
3. Status: Does the slip show a completed/successful status (e.g. โอนเงินสำเร็จ, รายการสำเร็จ, Successful)?
4. Receiver Name: Is the receiver's name "นาย อิทธิพัทธ์ ธีรโรจน์วิทย์" or "อิทธิพัทธ์ ธีรโรจน์วิทย์" (or equivalent English spelling)?
5. Payment Method: Is the payment sent via PromptPay (พร้อมเพย์) or to a phone number/national ID?
6. Receiver Account: Does the receiver's PromptPay number or masked account number end with "8459"?
7. Date & Time: Extract the transfer date and time from the slip.
   - The transfer time MUST NOT be in the future compared to ${currentDateTimeTh}.
   - The transfer time MUST NOT be older than ${threeHoursAgoTh} (must be within the last 3 hours).

Also extract the printed bank transaction reference ID ("extractedRef", alphanumeric only, e.g. "20261127001234567890" or "A1234567890") if visible on the slip, or "" if not visible.

Respond ONLY with a valid JSON object:
- If ALL conditions 1-7 pass: {"isValid": true, "reason": "ตรวจสอบสลิปถูกต้องเรียบร้อย", "extractedRef": "..."}
- If ANY condition fails: {"isValid": false, "reason": "ระบุเหตุผลภาษาไทยที่ชัดเจนว่าไม่ผ่านข้อใด", "extractedRef": "..."}`;

  let aiResult: { isValid?: boolean; reason?: string; extractedRef?: string } | null = null;
  try {
    const genRes = await generateContentWithByokFallback({
      contents: [
        prompt,
        {
          inlineData: {
            data: base64Data,
            mimeType,
          },
        },
      ],
      config: {
        responseMimeType: "application/json",
      },
      useByokQuota: false,
      strictByokOnly: false,
      serverDefaultModel: SLIP_VISION_FALLBACK_CHAIN[0],
      serverFallbackModels: SLIP_VISION_FALLBACK_CHAIN,
      getServerClient: getServerGeminiClient,
    });
    aiResult = safeParseGeminiJson(genRes.text || "{}");
  } catch (aiErr: any) {
    console.error("[BillingService] Slip AI Vision verification error:", aiErr?.message || aiErr);
    return {
      status: 502,
      success: false,
      isValid: false,
      message: "⛔ ระบบ AI ตรวจสอบสลิปขัดข้องชั่วคราว กรุณาลองอัปโหลดใหม่อีกครั้ง",
      reason: "ระบบ AI ขัดข้องชั่วคราว",
    };
  }

  if (!aiResult || aiResult.isValid !== true) {
    const reason =
      (typeof aiResult?.reason === "string" && aiResult.reason.trim()) ||
      "ไม่สามารถอ่านข้อมูลจากภาพได้ชัดเจน โปรดถ่ายภาพให้ชัดขึ้น";
    return {
      status: 200,
      success: false,
      isValid: false,
      message: `⛔ สลิปไม่ถูกต้อง: ${reason}`,
      reason,
    };
  }

  // 5. Layer 3 Anti-Replay + Atomic Subscription/Credit Fulfillment inside ONE Firestore Transaction
  const extractedRef = sanitizeExtractedRef(aiResult.extractedRef);
  const extractedRefHash = extractedRef ? sha256Hex(extractedRef) : null;
  const extractedRefLockDoc = extractedRefHash ? db.doc(`verified_slip_refs/${extractedRefHash}`) : null;
  const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
  const verifiedAt = Date.now();

  try {
    const txOutcome = await db.runTransaction(async (tx) => {
      const checks = [tx.get(slipDocRef), tx.get(hashLockRef), tx.get(subRef)];
      if (extractedRefLockDoc) {
        checks.push(tx.get(extractedRefLockDoc));
      }
      const snaps = await Promise.all(checks);
      const slipSnap = snaps[0];
      const hashSnap = snaps[1];
      const subSnap = snaps[2];
      const refSnap = extractedRefLockDoc ? snaps[3] : null;

      if (slipSnap.exists || hashSnap.exists || (refSnap && refSnap.exists)) {
        return { duplicate: true as const, subscription: null };
      }

      // Compute updated subscription state atomically
      const rawSub = subSnap.exists ? (subSnap.data() as Partial<ServerSubscriptionState>) : createDefaultFreeState();
      const { state } = computeEffectiveState(rawSub, authUser.email, authUser.emailVerified);
      const regularAdmin = isServerAdmin(authUser) && !isServerSuperAdmin(authUser);
      const prevRefreshDays = getServerByokRefreshIntervalDays(
        state.tier,
        regularAdmin,
        Boolean(state.lifetimeByokUnlimited)
      );

      if (purchase.itemType === "tier" && purchase.tierId) {
        const isAnnual = purchase.billingCycle === "annual";
        const durationMs = isAnnual ? ANNUAL_DURATION_MS : THIRTY_DAYS_MS;
        const isSameTierActive = Boolean(
          state.tier === purchase.tierId && state.expiresAt && state.expiresAt > verifiedAt
        );
        const baseTime = isSameTierActive && state.expiresAt ? state.expiresAt : verifiedAt;
        const newExpiresAt = baseTime + durationMs;
        const keepAnnualDrip = isAnnual || (isSameTierActive && state.billingCycle === "annual");
        state.tier = purchase.tierId;
        state.billingCycle = keepAnnualDrip ? "annual" : "monthly";
        state.maxDailyCredits = purchase.creditsGranted;
        state.dailyCredits = purchase.creditsGranted; // Never touches purchasedCredits or lifetime flags!
        state.lastCreditResetAt = verifiedAt;
        state.nextCreditResetAt =
          keepAnnualDrip && verifiedAt + THIRTY_DAYS_MS < newExpiresAt ? verifiedAt + THIRTY_DAYS_MS : null;
        state.expiresAt = newExpiresAt;
        state.isTrial = false;
        state.chatMessageCount = 0;
        state.callSecondsCount = 0;
      } else if (purchase.itemType === "lifetime") {
        // Modular permanent flags: NEVER overwrites active monthly/annual tier or dailyCredits!
        if (purchase.grantsAllPages) {
          state.lifetimeAllPages = true;
        }
        if (purchase.grantsByokUnlimited) {
          state.lifetimeByokUnlimited = true;
        }
        if (!state.lifetimePurchasedAt) {
          state.lifetimePurchasedAt = verifiedAt;
        }
        state.purchasedCredits = normalizeNonNegInt(state.purchasedCredits) + purchase.creditsGranted;
      } else if (purchase.itemType === "topup") {
        state.purchasedCredits = normalizeNonNegInt(state.purchasedCredits) + purchase.creditsGranted;
      }

      const nextRefreshDays = getServerByokRefreshIntervalDays(
        state.tier,
        regularAdmin,
        Boolean(state.lifetimeByokUnlimited)
      );
      const shouldResetByokOnUpgrade =
        (purchase.itemType === "tier" && nextRefreshDays <= prevRefreshDays) ||
        (purchase.itemType === "lifetime" && Boolean(purchase.grantsByokUnlimited));

      // Safe audit metadata ONLY (never store raw base64 bank slip photos in Firestore!)
      const slipAuditRecord = {
        transRef: slipDocId,
        extractedRef: extractedRef || "",
        fileHash: serverFileHash,
        userId: authUser.uid,
        userEmail: authUser.email || "",
        userName: authUser.name || "",
        amount: purchase.expectedAmount,
        itemType: purchase.itemType,
        packageId: purchase.packageId,
        creditsGranted: purchase.creditsGranted,
        verifiedAt,
      };

      tx.create(slipDocRef, slipAuditRecord);
      tx.create(hashLockRef, {
        transRef: slipDocId,
        userId: authUser.uid,
        amount: purchase.expectedAmount,
        verifiedAt,
      });
      if (extractedRefLockDoc) {
        tx.create(extractedRefLockDoc, {
          transRef: slipDocId,
          extractedRef,
          userId: authUser.uid,
          amount: purchase.expectedAmount,
          verifiedAt,
        });
      }

      tx.set(subRef, { ...state, updatedAt: verifiedAt }, { merge: true });
      if (shouldResetByokOnUpgrade) {
        const byokUsageRef = db.doc(`users/${authUser.uid}/settings/byok_daily_usage`);
        tx.set(byokUsageRef, buildResetByokUsageDocument(nextRefreshDays, verifiedAt));
      }
      return { duplicate: false as const, subscription: state, byokReset: shouldResetByokOnUpgrade };
    });

    if (txOutcome.duplicate) {
      return {
        status: 409,
        success: false,
        isValid: false,
        message: "⛔ สลิปนี้ถูกใช้งานเปิดแพ็กเกจ/เติมเครดิตไปแล้ว ไม่สามารถนำสลิปเดิมมาใช้ซ้ำได้",
        reason: "สลิปซ้ำ",
      };
    }

    return {
      status: 200,
      success: true,
      isValid: true,
      message: `✅ ตรวจสอบสลิปโอนเงิน ${purchase.expectedAmount} บาทสำเร็จ! อัปเดต${purchase.label}เรียบร้อยแล้ว`,
      transRef: slipDocId,
      amount: purchase.expectedAmount,
      timestamp: verifiedAt,
      subscription: txOutcome.subscription!,
    };
  } catch (txErr: any) {
    console.error("[BillingService] Slip fulfillment transaction failed:", txErr?.message || txErr);
    return {
      status: 500,
      success: false,
      isValid: false,
      message: "⛔ เกิดข้อผิดพลาดในการบันทึกข้อมูลการชำระเงิน กรุณาลองใหม่อีกครั้งหรือติดต่อผู้ดูแลระบบ",
      reason: "บันทึกธุรกรรมไม่สำเร็จ",
    };
  }
}

/**
 * Owner Simulator endpoint (strictly requires verified Super Admin on the server).
 */
export async function applyOwnerSimulation(
  db: Firestore | null,
  authUser: VerifiedAuthUser,
  body: {
    action: "upgrade_tier" | "set_credits" | "set_lifetime";
    tier?: ServerSubscriptionTier;
    billingCycle?: ServerBillingCycle;
    purchasedCredits?: number;
    dailyCredits?: number;
    lifetimeAllPages?: boolean;
    lifetimeByokUnlimited?: boolean;
  }
): Promise<{ ok: boolean; status: number; subscription?: ServerSubscriptionState; error?: string }> {
  if (!isServerSuperAdmin(authUser)) {
    return { ok: false, status: 403, error: "Forbidden: Owner access required" };
  }
  if (!db) {
    return { ok: false, status: 503, error: "Firestore Admin database unavailable" };
  }

  try {
    const subRef = db.doc(`users/${authUser.uid}/subscription/current`);
    const now = Date.now();
    const snap = await subRef.get();
    const raw = snap.exists ? (snap.data() as Partial<ServerSubscriptionState>) : createDefaultFreeState();
    const { state } = computeEffectiveState(raw, authUser.email, authUser.emailVerified);
    const prevRefreshDays = getServerByokRefreshIntervalDays(
      state.tier,
      false,
      Boolean(state.lifetimeByokUnlimited)
    );

    if (body.action === "upgrade_tier") {
      const allowedTiers: ServerSubscriptionTier[] = [
        "TESTING",
        "FREE",
        "STARTER",
        "BASIC",
        "PLUS",
        "PREMIUM",
        "PRO",
        "ULTRA",
      ];
      if (!body.tier || !allowedTiers.includes(body.tier)) {
        return { ok: false, status: 400, error: "Invalid tier" };
      }
      const newTier = body.tier;
      const isAnnual =
        body.billingCycle === "annual" &&
        (newTier === "STARTER" || newTier === "BASIC" || newTier === "PLUS");
      const credits = TIER_MONTHLY_CREDITS[newTier] ?? 0;
      state.tier = newTier;
      state.billingCycle = isAnnual ? "annual" : "monthly";
      state.maxDailyCredits = credits;
      state.dailyCredits = credits;
      state.lastCreditResetAt = now;
      state.nextCreditResetAt = isAnnual ? now + THIRTY_DAYS_MS : null;
      state.chatMessageCount = 0;
      state.callSecondsCount = 0;

      if (newTier === "ULTRA") {
        state.expiresAt = now + 100 * 365 * 24 * 60 * 60 * 1000;
        state.isTrial = false;
        state.lifetimeAllPages = false;
        state.lifetimeByokUnlimited = false;
      } else if (newTier === "TESTING") {
        state.expiresAt = now + THIRTY_DAYS_MS;
        state.isTrial = true;
        state.dailyCredits = 0;
        state.maxDailyCredits = 0;
      } else if (newTier === "FREE") {
        state.expiresAt = null;
        state.isTrial = false;
        state.dailyCredits = 0;
        state.maxDailyCredits = 0;
      } else {
        state.expiresAt = now + (isAnnual ? ANNUAL_DURATION_MS : THIRTY_DAYS_MS);
        state.isTrial = false;
      }
    } else if (body.action === "set_credits") {
      if (body.purchasedCredits !== undefined) {
        state.purchasedCredits = normalizeNonNegInt(body.purchasedCredits);
      }
      if (body.dailyCredits !== undefined) {
        state.dailyCredits = normalizeNonNegInt(body.dailyCredits);
      }
    } else if (body.action === "set_lifetime") {
      if (body.lifetimeAllPages !== undefined) {
        state.lifetimeAllPages = Boolean(body.lifetimeAllPages);
      }
      if (body.lifetimeByokUnlimited !== undefined) {
        state.lifetimeByokUnlimited = Boolean(body.lifetimeByokUnlimited);
      }
      if (state.lifetimeAllPages || state.lifetimeByokUnlimited) {
        state.lifetimePurchasedAt = state.lifetimePurchasedAt || now;
      }
    } else {
      return { ok: false, status: 400, error: "Invalid simulation action" };
    }

    await subRef.set({ ...state, updatedAt: now }, { merge: true });

    const nextRefreshDays = getServerByokRefreshIntervalDays(
      state.tier,
      false,
      Boolean(state.lifetimeByokUnlimited)
    );
    if (
      (body.action === "upgrade_tier" || body.action === "set_lifetime") &&
      nextRefreshDays < prevRefreshDays
    ) {
      const byokUsageRef = db.doc(`users/${authUser.uid}/settings/byok_daily_usage`);
      await byokUsageRef.set(buildResetByokUsageDocument(nextRefreshDays, now));
    }

    return { ok: true, status: 200, subscription: state };
  } catch (err: any) {
    console.error("[BillingService] applyOwnerSimulation Firestore error:", err?.message || err);
    return { ok: false, status: 503, error: "ไม่สามารถเชื่อมต่อฐานข้อมูลเพื่อจำลองแพ็กเกจได้ชั่วคราว" };
  }
}

/**
 * Server-side Admin Dashboard access check.
 * Verified Google Admin / Owner accounts (`emailVerified === true`) unlock directly without a separate PIN.
 */
export function verifyAdminDashboardAccess(
  authUser: VerifiedAuthUser
): { granted: boolean; isSuperAdmin: boolean; requiresPin: boolean; message: string } {
  if (!isServerAdmin(authUser)) {
    return {
      granted: false,
      isSuperAdmin: false,
      requiresPin: false,
      message: "บัญชีนี้ไม่มีสิทธิ์เข้าถึงระบบหลังบ้าน (เฉพาะผู้ดูแลระบบที่ยืนยันตัวตนแล้วเท่านั้น)",
    };
  }

  return {
    granted: true,
    isSuperAdmin: isServerSuperAdmin(authUser),
    requiresPin: false,
    message: "ยืนยันสิทธิ์ผู้ดูแลระบบสำเร็จ",
  };
}

/**
 * Server-side Admin Dashboard data snapshot (returns users, effective subscriptions, server-computed roles, and verified slips).
 */
export async function getAdminDashboardSnapshot(
  db: Firestore | null,
  authUser: VerifiedAuthUser
): Promise<{
  ok: boolean;
  status: number;
  users?: any[];
  slips?: any[];
  error?: string;
}> {
  if (!isServerAdmin(authUser)) {
    return { ok: false, status: 403, error: "Forbidden: Admin access required" };
  }
  if (!db) {
    return { ok: false, status: 503, error: "ระบบฐานข้อมูลหลังบ้านไม่พร้อมใช้งานชั่วคราว" };
  }

  try {
    const usersSnap = await db.collection("users").get();
    const now = Date.now();
    const usersList: any[] = [];

    await Promise.all(
      usersSnap.docs.map(async (userDoc) => {
        const data = userDoc.data() || {};
        const uid = String(data.uid || userDoc.id);
        if (!uid) return;
        const email = String(data.email || "");
        const superAdminUser = isServerSuperAdminEmail(email);
        const adminUser = isServerAdminEmail(email) && !superAdminUser;

        const subRef = db.doc(`users/${uid}/subscription/current`);
        const subSnap = await subRef.get();
        let subState: ServerSubscriptionState;

        if (subSnap.exists) {
          const effective = computeEffectiveState(
            subSnap.data() as Partial<ServerSubscriptionState>,
            email,
            true
          );
          subState = effective.state;
          if (effective.changed && adminUser) {
            await subRef.set({ ...subState, updatedAt: now }, { merge: true }).catch(() => {});
          }
        } else {
          const effective = computeEffectiveState(createDefaultFreeState(), email, true);
          subState = effective.state;
          if (adminUser) {
            await subRef.set({ ...subState, updatedAt: now }, { merge: true }).catch(() => {});
          }
        }

        usersList.push({
          uid,
          email,
          displayName: String(data.displayName || ""),
          photoURL: String(data.photoURL || ""),
          lastLoginAt: Number(data.lastLoginAt) || 0,
          role: superAdminUser ? "super_admin" : adminUser ? "admin" : "user",
          subState,
        });
      })
    );

    usersList.sort((a, b) => (b.lastLoginAt || 0) - (a.lastLoginAt || 0));

    const slipsSnap = await db
      .collection("verified_slips")
      .orderBy("verifiedAt", "desc")
      .limit(500)
      .get();

    const slipsList = slipsSnap.docs.map((d) => {
      const s = d.data() || {};
      return {
        transRef: String(s.transRef || d.id),
        extractedRef: String(s.extractedRef || ""),
        fileHash: String(s.fileHash || ""),
        userId: String(s.userId || ""),
        userEmail: String(s.userEmail || ""),
        userName: String(s.userName || ""),
        amount: Number(s.amount) || 0,
        packageId: String(s.packageId || ""),
        creditsGranted: Number(s.creditsGranted) || 0,
        verifiedAt: Number(s.verifiedAt) || 0,
        // Do NOT return legacy raw base64 slip images over the network unnecessarily unless legacy record has an external URL
        imageUrl: typeof s.imageUrl === "string" && s.imageUrl.startsWith("https://") ? s.imageUrl : undefined,
      };
    });

    return { ok: true, status: 200, users: usersList, slips: slipsList };
  } catch (err: any) {
    console.error("[BillingService] getAdminDashboardSnapshot Firestore error:", err?.message || err);
    return {
      ok: false,
      status: 503,
      error: "ไม่สามารถเชื่อมต่อฐานข้อมูลหลังบ้านได้ชั่วคราว กรุณาตรวจสอบสิทธิ์ฐานข้อมูลหรือลองใหม่อีกครั้ง",
    };
  }
}
