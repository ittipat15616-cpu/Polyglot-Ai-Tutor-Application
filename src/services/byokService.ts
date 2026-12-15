import {
  SubscriptionTier,
  UserSubscriptionState,
  isAdminEmail,
  isSuperAdminEmail,
} from '../types/subscription';
import { auth, db } from '../firebase';
import { doc, getDoc, setDoc, deleteField } from 'firebase/firestore';
import { getFirebaseAuthHeaders } from './authHeaders';

const LEGACY_STORAGE_KEY = 'byok_gemini_api_key';
const KEY_STORAGE_PREFIX = 'byok_gemini_api_key_v2_';
const QUOTA_STORAGE_PREFIX = 'byok_daily_quota_v1_';
const REFRESH_DAYS_STORAGE_PREFIX = 'byok_refresh_days_v1_';

export type ByokRefreshIntervalDays = 1 | 2 | 3 | 5;

export interface ByokCycleInfo {
  refreshIntervalDays: ByokRefreshIntervalDays;
  periodKey: string;
  cycleStartDayIndex: number;
  nextResetDayIndex: number;
  daysUntilReset: number;
  nextResetAtMs: number;
  nextResetLabelThai: string;
  cadenceLabelThai: string;
  perCycleUnitThai: string;
  currentCycleNounThai: string;
}

export type ByokQuotaFeature =
  | 'vocab_exam'
  | 'mock_test'
  | 'karaoke_translate'
  | 'karaoke_explain'
  | 'cinema_translate'
  | 'cinema_summary'
  | 'video_subtitle'
  | 'reading_analyze'
  | 'roleplay_custom'
  | 'roleplay_report'
  | 'shadowing_analyze'
  | 'translate_ai'
  | 'community_plot_twist'
  | 'community_room_ai';

export const BYOK_DAILY_LIMITS: Record<ByokQuotaFeature, number> = {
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

/** Max video length for BYOK free AI subtitles (5 minutes = 300s, ~12.8MB WAV base64, well below Gemini's 20MB inlineData limit) */
export const BYOK_SUBTITLE_MAX_DURATION_SEC = 300;
/** Safety ceiling on base64 audio payload for BYOK inlineData requests */
export const BYOK_SUBTITLE_MAX_BASE64_BYTES = 18 * 1024 * 1024;

export interface ByokDailyUsage {
  periodKey: string; // Fixed calendar cycle key e.g. d5_4103, d3_6839, d2_10258, d1_20517
  refreshIntervalDays?: ByokRefreshIntervalDays;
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

export interface ByokQuotaStatus {
  isSignedIn: boolean;
  hasKey: boolean;
  limit: number;
  used: number;
  remaining: number;
  canUseFree: boolean;
  periodKey: string;
  refreshIntervalDays: ByokRefreshIntervalDays;
  cadenceLabelThai: string;
  perCycleUnitThai: string;
  currentCycleNounThai: string;
  nextResetLabelThai: string;
  daysUntilReset: number;
}

export interface ByokRates {
  audioCallSecondsPerCredit: number; // 0 means unlimited
  videoCallSecondsPerCredit: number; // 0 means unlimited
  isCallUnlimited: boolean;
  docUploadCreditCost: number; // 0 for free, 1 for 1 credit
  docUploadEveryN: number; // 0 = free, 1 = every upload, 3 = every 3 uploads (cumulative)
  label: string;
}

/**
 * Returns true strictly when a user is signed in with Firebase Auth.
 */
export function isByokSignedIn(): boolean {
  return Boolean(auth.currentUser?.uid);
}

const THAI_SHORT_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];

let cachedRefreshDaysUid: string | null = null;
let cachedRefreshDaysVal: ByokRefreshIntervalDays | null = null;

function sanitizeRefreshIntervalDays(v: any): ByokRefreshIntervalDays {
  const n = Number(v);
  if (n === 1 || n === 2 || n === 3 || n === 5) return n;
  return 5;
}

/**
 * Authoritative BYOK Quota Refresh Cadence by tier & lifetime entitlements:
 * - TESTING (30d trial), PLUS (199 THB), lifetimeByokUnlimited (1,590 / 2,590 THB), ULTRA/PRO/PREMIUM, Regular Admin -> 1 day (daily)
 * - BASIC (129 THB) -> 2 days
 * - STARTER (69 THB) -> 3 days
 * - FREE (including lifetimeAllPages-only 1,390 THB without paid tier or BYOK lifetime) -> 5 days
 */
export function getByokRefreshIntervalDays(
  tier?: SubscriptionTier,
  isRegularAdmin = false,
  hasLifetimeByokUnlimited = false
): ByokRefreshIntervalDays {
  if (
    isRegularAdmin ||
    hasLifetimeByokUnlimited ||
    tier === 'TESTING' ||
    tier === 'PLUS' ||
    tier === 'ULTRA' ||
    tier === 'PRO' ||
    tier === 'PREMIUM'
  ) {
    return 1;
  }
  if (tier === 'BASIC') return 2;
  if (tier === 'STARTER') return 3;
  return 5;
}

export function setActiveByokRefreshDays(
  intervalDays: ByokRefreshIntervalDays,
  uid?: string
): void {
  const effectiveUid = uid || auth.currentUser?.uid;
  const clean = sanitizeRefreshIntervalDays(intervalDays);
  if (effectiveUid) {
    cachedRefreshDaysUid = effectiveUid;
    cachedRefreshDaysVal = clean;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(`${REFRESH_DAYS_STORAGE_PREFIX}${effectiveUid}`, String(clean));
      } catch {}
    }
  }
}

export function syncActiveByokRefreshDaysFromSubscription(
  sub?: Partial<UserSubscriptionState> | null,
  uid?: string
): ByokRefreshIntervalDays {
  const effectiveUid = uid || auth.currentUser?.uid;
  const email = auth.currentUser?.email;
  const isRegularAdmin = Boolean(email && isAdminEmail(email) && !isSuperAdminEmail(email));
  const days = getByokRefreshIntervalDays(
    sub?.tier || 'FREE',
    isRegularAdmin,
    Boolean(sub?.lifetimeByokUnlimited)
  );
  if (effectiveUid) {
    const prev = cachedRefreshDaysUid === effectiveUid ? cachedRefreshDaysVal : null;
    setActiveByokRefreshDays(days, effectiveUid);
    if (prev !== null && prev !== days && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('byok_quota_updated', { detail: getByokDailyUsage(effectiveUid) }));
    }
  }
  return days;
}

export function getCurrentByokRefreshIntervalDays(uid?: string): ByokRefreshIntervalDays {
  const effectiveUid = uid || auth.currentUser?.uid;
  if (!effectiveUid) return 5;
  if (cachedRefreshDaysUid === effectiveUid && cachedRefreshDaysVal) {
    return cachedRefreshDaysVal;
  }
  if (typeof window !== 'undefined') {
    try {
      const storedSub = localStorage.getItem(`user_${effectiveUid}_subscription_state`);
      if (storedSub) {
        const parsed = JSON.parse(storedSub) as Partial<UserSubscriptionState>;
        const email = auth.currentUser?.email;
        const isRegularAdmin = Boolean(email && isAdminEmail(email) && !isSuperAdminEmail(email));
        const days = getByokRefreshIntervalDays(
          parsed.tier || 'FREE',
          isRegularAdmin,
          Boolean(parsed.lifetimeByokUnlimited)
        );
        cachedRefreshDaysUid = effectiveUid;
        cachedRefreshDaysVal = days;
        return days;
      }
      const storedDays = localStorage.getItem(`${REFRESH_DAYS_STORAGE_PREFIX}${effectiveUid}`);
      if (storedDays) {
        const days = sanitizeRefreshIntervalDays(storedDays);
        cachedRefreshDaysUid = effectiveUid;
        cachedRefreshDaysVal = days;
        return days;
      }
    } catch {}
  }
  return 5;
}

/**
 * Fixed calendar-cycle calculator anchored on Pacific Time (America/Los_Angeles midnight = ~15:00 ICT).
 * Everyone in the same cadence bucket resets simultaneously every N calendar days.
 */
export function getByokCycleInfo(
  intervalDays?: ByokRefreshIntervalDays,
  nowMs: number = Date.now(),
  uid?: string
): ByokCycleInfo {
  const days = sanitizeRefreshIntervalDays(
    intervalDays ?? getCurrentByokRefreshIntervalDays(uid)
  );
  let y = 1970;
  let m = 1;
  let d = 1;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.format(new Date(nowMs)).split('-');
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
  const cycleIndex = Math.floor(dayIndex / days);
  const cycleStartDayIndex = cycleIndex * days;
  const nextResetDayIndex = (cycleIndex + 1) * days;
  const daysUntilReset = Math.max(1, nextResetDayIndex - dayIndex);

  const nextResetUtc = new Date(nextResetDayIndex * 86_400_000);
  const ny = nextResetUtc.getUTCFullYear();
  const nm = nextResetUtc.getUTCMonth();
  const nd = nextResetUtc.getUTCDate();
  const nextResetAtMs = Date.UTC(ny, nm, nd, 8, 0, 0);

  const nextResetLabelThai =
    days === 1
      ? '15:00 น. (เวลาไทย)'
      : `${nd} ${THAI_SHORT_MONTHS[nm]} 15:00 น.`;
  const cadenceLabelThai = days === 1 ? 'ทุกวัน' : `ทุก ${days} วัน`;
  const perCycleUnitThai = days === 1 ? 'วัน' : `${days} วัน`;
  const currentCycleNounThai = days === 1 ? 'วันนี้' : 'รอบนี้';

  return {
    refreshIntervalDays: days,
    periodKey: `d${days}_${cycleIndex}`,
    cycleStartDayIndex,
    nextResetDayIndex,
    daysUntilReset,
    nextResetAtMs,
    nextResetLabelThai,
    cadenceLabelThai,
    perCycleUnitThai,
    currentCycleNounThai,
  };
}

/**
 * Returns the current fixed calendar cycle key (e.g. d5_4103, d3_6839, d2_10258, d1_20517).
 */
export function getPacificPeriodKey(
  nowMs: number = Date.now(),
  intervalDays?: ByokRefreshIntervalDays
): string {
  return getByokCycleInfo(intervalDays, nowMs).periodKey;
}

export function getResetTimeLabelThai(intervalDays?: ByokRefreshIntervalDays): string {
  return getByokCycleInfo(intervalDays).nextResetLabelThai;
}

function getKeyStorageKey(uid: string): string {
  return `${KEY_STORAGE_PREFIX}${uid}`;
}

function getQuotaStorageKey(uid: string): string {
  return `${QUOTA_STORAGE_PREFIX}${uid}`;
}

function createEmptyUsage(
  periodKey: string,
  refreshIntervalDays: ByokRefreshIntervalDays = 5
): ByokDailyUsage {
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

/**
 * Synchronously read current BYOK cycle usage from localStorage for the signed-in user.
 * When signed out, always returns empty usage (BYOK is unavailable while logged out).
 */
export function getByokDailyUsage(
  uid?: string,
  intervalDaysOverride?: ByokRefreshIntervalDays
): ByokDailyUsage {
  const effectiveUid = uid || auth.currentUser?.uid;
  const cycle = getByokCycleInfo(intervalDaysOverride, Date.now(), effectiveUid);
  if (typeof window === 'undefined' || !effectiveUid) {
    return createEmptyUsage(cycle.periodKey, cycle.refreshIntervalDays);
  }

  try {
    const raw = localStorage.getItem(getQuotaStorageKey(effectiveUid));
    if (!raw) return createEmptyUsage(cycle.periodKey, cycle.refreshIntervalDays);
    const parsed = JSON.parse(raw) as Partial<ByokDailyUsage>;
    if (parsed.periodKey !== cycle.periodKey) {
      return createEmptyUsage(cycle.periodKey, cycle.refreshIntervalDays);
    }
    return {
      periodKey: cycle.periodKey,
      refreshIntervalDays: cycle.refreshIntervalDays,
      vocab_exam: Math.max(0, Number(parsed.vocab_exam) || 0),
      mock_test: Math.max(0, Number(parsed.mock_test) || 0),
      karaoke_translate: Math.max(0, Number(parsed.karaoke_translate) || 0),
      karaoke_explain: Math.max(0, Number(parsed.karaoke_explain) || 0),
      cinema_translate: Math.max(0, Number(parsed.cinema_translate) || 0),
      cinema_summary: Math.max(0, Number(parsed.cinema_summary) || 0),
      video_subtitle: Math.max(0, Number(parsed.video_subtitle) || 0),
      reading_analyze: Math.max(0, Number(parsed.reading_analyze) || 0),
      roleplay_custom: Math.max(0, Number(parsed.roleplay_custom) || 0),
      roleplay_report: Math.max(0, Number(parsed.roleplay_report) || 0),
      shadowing_analyze: Math.max(0, Number(parsed.shadowing_analyze) || 0),
      translate_ai: Math.max(0, Number(parsed.translate_ai) || 0),
      community_plot_twist: Math.max(0, Number(parsed.community_plot_twist) || 0),
      community_room_ai: Math.max(0, Number(parsed.community_room_ai) || 0),
      resetAt: Number(parsed.resetAt) || undefined,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return createEmptyUsage(cycle.periodKey, cycle.refreshIntervalDays);
  }
}

function saveLocalUsage(usage: ByokDailyUsage, uid: string) {
  if (typeof window === 'undefined' || !uid) return;
  try {
    localStorage.setItem(getQuotaStorageKey(uid), JSON.stringify(usage));
    window.dispatchEvent(new CustomEvent('byok_quota_updated', { detail: usage }));
  } catch (e) {
    console.warn('Failed to persist BYOK cycle usage locally:', e);
  }
}

/**
 * Apply authoritative BYOK cycle usage returned by server AI endpoints or /api/billing/*.
 */
export function applyServerByokUsageSnapshot(
  serverUsage: Partial<ByokDailyUsage>,
  userId?: string,
  serverCycle?: Partial<ByokCycleInfo> | null
): ByokDailyUsage {
  const uid = userId || auth.currentUser?.uid;
  const resolvedDays = sanitizeRefreshIntervalDays(
    serverCycle?.refreshIntervalDays ??
      serverUsage?.refreshIntervalDays ??
      getCurrentByokRefreshIntervalDays(uid)
  );
  if (uid && (serverCycle?.refreshIntervalDays || serverUsage?.refreshIntervalDays)) {
    setActiveByokRefreshDays(resolvedDays, uid);
  }
  const cycle = getByokCycleInfo(resolvedDays, Date.now(), uid);
  const expectedPeriodKey = serverCycle?.periodKey || cycle.periodKey;
  if (!uid) return createEmptyUsage(expectedPeriodKey, resolvedDays);

  const normalized: ByokDailyUsage =
    serverUsage?.periodKey === expectedPeriodKey
      ? {
          periodKey: expectedPeriodKey,
          refreshIntervalDays: resolvedDays,
          vocab_exam: Math.max(0, Math.floor(Number(serverUsage.vocab_exam) || 0)),
          mock_test: Math.max(0, Math.floor(Number(serverUsage.mock_test) || 0)),
          karaoke_translate: Math.max(0, Math.floor(Number(serverUsage.karaoke_translate) || 0)),
          karaoke_explain: Math.max(0, Math.floor(Number(serverUsage.karaoke_explain) || 0)),
          cinema_translate: Math.max(0, Math.floor(Number(serverUsage.cinema_translate) || 0)),
          cinema_summary: Math.max(0, Math.floor(Number(serverUsage.cinema_summary) || 0)),
          video_subtitle: Math.max(0, Math.floor(Number(serverUsage.video_subtitle) || 0)),
          reading_analyze: Math.max(0, Math.floor(Number(serverUsage.reading_analyze) || 0)),
          roleplay_custom: Math.max(0, Math.floor(Number(serverUsage.roleplay_custom) || 0)),
          roleplay_report: Math.max(0, Math.floor(Number(serverUsage.roleplay_report) || 0)),
          shadowing_analyze: Math.max(0, Math.floor(Number(serverUsage.shadowing_analyze) || 0)),
          translate_ai: Math.max(0, Math.floor(Number(serverUsage.translate_ai) || 0)),
          community_plot_twist: Math.max(0, Math.floor(Number(serverUsage.community_plot_twist) || 0)),
          community_room_ai: Math.max(0, Math.floor(Number(serverUsage.community_room_ai) || 0)),
          resetAt: Number(serverUsage.resetAt) || undefined,
          updatedAt: Number(serverUsage.updatedAt) || Date.now(),
        }
      : createEmptyUsage(expectedPeriodKey, resolvedDays);

  saveLocalUsage(normalized, uid);
  return normalized;
}

/**
 * Sync BYOK cycle usage from server-authoritative GET /api/billing/byok-usage,
 * with graceful read-only Firestore fallback if offline.
 */
export async function syncByokDailyUsageWithFirestore(userId?: string): Promise<ByokDailyUsage> {
  const uid = userId || auth.currentUser?.uid;
  const fallbackCycle = getByokCycleInfo(undefined, Date.now(), uid);
  if (!uid) return createEmptyUsage(fallbackCycle.periodKey, fallbackCycle.refreshIntervalDays);

  const localUsage = getByokDailyUsage(uid);

  // 1. Primary Authoritative Path: GET /api/billing/byok-usage
  if (auth.currentUser && auth.currentUser.uid === uid) {
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/billing/byok-usage', { method: 'GET', headers });
      if (res.ok) {
        const data = await res.json();
        if (data?.usage) {
          return applyServerByokUsageSnapshot(
            data.usage as Partial<ByokDailyUsage>,
            uid,
            data.cycleInfo as Partial<ByokCycleInfo> | undefined
          );
        }
      }
    } catch (apiErr) {
      console.warn('Could not sync BYOK cycle usage from /api/billing/byok-usage:', apiErr);
    }
  }

  // 2. Offline Read-Only Firestore fallback (never writes from client)
  if (!db) return localUsage;
  try {
    const ref = doc(db, 'users', uid, 'settings', 'byok_daily_usage');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Partial<ByokDailyUsage>;
      if (data.periodKey === fallbackCycle.periodKey) {
        return applyServerByokUsageSnapshot(data, uid);
      }
    }
    saveLocalUsage(localUsage, uid);
    return localUsage;
  } catch (err) {
    console.warn('Could not sync BYOK cycle usage from Firestore:', err);
    return localUsage;
  }
}

export function getByokQuotaStatus(
  feature: ByokQuotaFeature,
  uid?: string,
  intervalDaysOverride?: ByokRefreshIntervalDays
): ByokQuotaStatus {
  const effectiveUid = uid || auth.currentUser?.uid;
  const limit = BYOK_DAILY_LIMITS[feature];
  const cycle = getByokCycleInfo(intervalDaysOverride, Date.now(), effectiveUid);

  if (!effectiveUid) {
    return {
      isSignedIn: false,
      hasKey: false,
      limit,
      used: 0,
      remaining: limit,
      canUseFree: false,
      periodKey: cycle.periodKey,
      refreshIntervalDays: cycle.refreshIntervalDays,
      cadenceLabelThai: cycle.cadenceLabelThai,
      perCycleUnitThai: cycle.perCycleUnitThai,
      currentCycleNounThai: cycle.currentCycleNounThai,
      nextResetLabelThai: cycle.nextResetLabelThai,
      daysUntilReset: cycle.daysUntilReset,
    };
  }

  const hasKey = hasActiveByokKey();
  const usage = getByokDailyUsage(effectiveUid, cycle.refreshIntervalDays);
  const used = usage[feature] || 0;
  const remaining = Math.max(0, limit - used);
  return {
    isSignedIn: true,
    hasKey,
    limit,
    used,
    remaining,
    canUseFree: hasKey && remaining > 0,
    periodKey: usage.periodKey,
    refreshIntervalDays: cycle.refreshIntervalDays,
    cadenceLabelThai: cycle.cadenceLabelThai,
    perCycleUnitThai: cycle.perCycleUnitThai,
    currentCycleNounThai: cycle.currentCycleNounThai,
    nextResetLabelThai: cycle.nextResetLabelThai,
    daysUntilReset: cycle.daysUntilReset,
  };
}

/**
 * Updates local BYOK daily quota UI cache after a successful AI call.
 * Authoritative quota enforcement and Firestore writes happen atomically on the server (aiBillingGuard.ts).
 */
export async function consumeByokFreeQuota(feature: ByokQuotaFeature): Promise<ByokDailyUsage> {
  const uid = auth.currentUser?.uid;
  const todayKey = getPacificPeriodKey();
  if (!uid) {
    return createEmptyUsage(todayKey);
  }

  const localLatest = getByokDailyUsage(uid);
  const optimistic: ByokDailyUsage = {
    ...localLatest,
    periodKey: todayKey,
    [feature]: Math.min(BYOK_DAILY_LIMITS[feature], (localLatest[feature] || 0) + 1),
    updatedAt: Date.now(),
  };

  // Immediate local update so UI decrements without lag
  saveLocalUsage(optimistic, uid);

  // Pull authoritative server count in background so client never drifts from server
  const authoritative = await syncByokDailyUsageWithFirestore(uid).catch(() => optimistic);
  return authoritative;
}

/**
 * Get stored BYOK API Key for the currently signed-in user ONLY.
 * Strictly returns null whenever the user is NOT signed in.
 */
export function getStoredByokKey(): string | null {
  if (typeof window === 'undefined') return null;
  const uid = auth.currentUser?.uid;
  if (!uid) return null;

  try {
    const scopedKey = localStorage.getItem(getKeyStorageKey(uid));
    if (scopedKey && scopedKey.trim().length > 10) {
      return scopedKey.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Clears local BYOK active session state on sign-out and removes any legacy unscoped key.
 * Notifies all components immediately so BYOK UI switches off cleanly.
 */
export function clearLocalByokSession(): void {
  if (typeof window === 'undefined') return;
  cachedRefreshDaysUid = null;
  cachedRefreshDaysVal = null;
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {}
  window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: null } }));
  window.dispatchEvent(new CustomEvent('byok_quota_updated', { detail: createEmptyUsage(getPacificPeriodKey(Date.now(), 5), 5) }));
}

/**
 * Save validated BYOK API Key (STRICTLY requires signed-in Google account),
 * persist per-UID locally + sync to Firestore, and emit change events.
 */
export async function setStoredByokKey(apiKey: string): Promise<void> {
  if (typeof window === 'undefined') return;
  const user = auth.currentUser;
  if (!user?.uid) {
    throw new Error('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนบันทึก Gemini API Key (BYOK)');
  }

  const cleanKey = apiKey.trim();
  try {
    localStorage.setItem(getKeyStorageKey(user.uid), cleanKey);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: cleanKey } }));
    window.dispatchEvent(new CustomEvent('byok_quota_updated', { detail: getByokDailyUsage(user.uid) }));
  } catch (e) {
    console.error('Failed to save BYOK key to localStorage', e);
  }

  // Cloud Sync: Persist strictly in owner-only private document users/{uid}/settings/byok
  // Never store duplicate plaintext copies on users/{uid} (which admins can read).
  if (db) {
    try {
      const byokRef = doc(db, 'users', user.uid, 'settings', 'byok');
      await setDoc(byokRef, {
        apiKey: cleanKey,
        updatedAt: Date.now(),
      }, { merge: true });

      // Scrub any legacy plaintext copy from root user profile document
      await setDoc(doc(db, 'users', user.uid), {
        byokApiKey: deleteField(),
        byokUpdatedAt: deleteField(),
      }, { merge: true }).catch(() => {});
    } catch (err) {
      console.error('Failed to sync BYOK key to Firestore', err);
    }
  }
}

/**
 * Remove stored BYOK key for the currently signed-in user from localStorage and Firestore.
 */
export async function removeStoredByokKey(): Promise<void> {
  if (typeof window === 'undefined') return;
  const user = auth.currentUser;

  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    if (user?.uid) {
      localStorage.removeItem(getKeyStorageKey(user.uid));
    }
    window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: null } }));
    window.dispatchEvent(new CustomEvent('byok_quota_updated', { detail: getByokDailyUsage(user?.uid) }));
  } catch (e) {
    console.error('Failed to remove BYOK key from localStorage', e);
  }

  if (user?.uid && db) {
    try {
      const byokRef = doc(db, 'users', user.uid, 'settings', 'byok');
      await setDoc(byokRef, {
        apiKey: null,
        updatedAt: Date.now(),
      }, { merge: true });

      // Ensure legacy root-doc field is completely removed
      await setDoc(doc(db, 'users', user.uid), {
        byokApiKey: deleteField(),
        byokUpdatedAt: deleteField(),
      }, { merge: true }).catch(() => {});
    } catch (err) {
      console.error('Failed to clear BYOK key from Firestore', err);
    }
  }
}

/**
 * Sync BYOK API Key & daily usage from user's Google Account in Firestore to current device.
 * Strictly no-op when signed out.
 */
export async function syncByokKeyWithFirestore(userId?: string): Promise<string | null> {
  const uid = userId || auth.currentUser?.uid;
  if (!uid) {
    return null;
  }

  // Clean up any legacy unscoped key from older versions so it never leaks across accounts
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {}

  if (!db) return getStoredByokKey();

  try {
    const byokRef = doc(db, 'users', uid, 'settings', 'byok');
    const snap = await getDoc(byokRef);
    let remoteKey: string | null = null;
    let explicitlyClearedInCloud = false;

    if (snap.exists()) {
      const data = snap.data();
      if (data?.apiKey && typeof data.apiKey === 'string' && data.apiKey.trim().length > 10) {
        remoteKey = data.apiKey.trim();
      } else if (data?.apiKey === null) {
        explicitlyClearedInCloud = true;
      }
    }

    // One-time migration from legacy root document field -> owner-only settings/byok, then scrub root doc
    if (!remoteKey && !explicitlyClearedInCloud) {
      const userDoc = await getDoc(doc(db, 'users', uid));
      if (userDoc.exists()) {
        const uData = userDoc.data();
        if (uData?.byokApiKey && typeof uData.byokApiKey === 'string' && uData.byokApiKey.trim().length > 10) {
          remoteKey = uData.byokApiKey.trim();
          await setDoc(byokRef, {
            apiKey: remoteKey,
            updatedAt: Date.now(),
          }, { merge: true }).catch(() => {});
          await setDoc(doc(db, 'users', uid), {
            byokApiKey: deleteField(),
            byokUpdatedAt: deleteField(),
          }, { merge: true }).catch(() => {});
        }
      }
    }

    const localKey = getStoredByokKey();

    // Sync daily usage for this signed-in UID and broadcast
    await syncByokDailyUsageWithFirestore(uid).catch(() => {});

    if (remoteKey) {
      localStorage.setItem(getKeyStorageKey(uid), remoteKey);
      window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: remoteKey } }));
      return remoteKey;
    } else if (explicitlyClearedInCloud) {
      localStorage.removeItem(getKeyStorageKey(uid));
      window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: null } }));
      return null;
    } else if (localKey) {
      // Backfill local UID-scoped key strictly to owner-only settings/byok
      await setDoc(byokRef, {
        apiKey: localKey,
        updatedAt: Date.now(),
      }, { merge: true });
      window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: localKey } }));
      return localKey;
    }

    window.dispatchEvent(new CustomEvent('byok_key_updated', { detail: { apiKey: null } }));
    return null;
  } catch (err) {
    console.error('Error syncing BYOK key from Firestore:', err);
    return getStoredByokKey();
  }
}

/**
 * Check if a validated BYOK key is currently active (strictly requires Google Sign-In).
 */
export function hasActiveByokKey(): boolean {
  return Boolean(auth.currentUser?.uid && getStoredByokKey());
}

/**
 * Validates a Gemini API key against the authenticated server validation endpoint.
 */
export async function validateApiKeyWithServer(apiKey: string): Promise<{ valid: boolean; message: string; authRequired?: boolean }> {
  if (!auth.currentUser) {
    return {
      valid: false,
      authRequired: true,
      message: 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนตั้งค่าและตรวจสอบ API Key (BYOK)',
    };
  }
  try {
    const headers = await getFirebaseAuthHeaders();
    const res = await fetch('/api/validate-key', {
      method: 'POST',
      headers,
      body: JSON.stringify({ apiKey: apiKey.trim() })
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || data.authRequired) {
      return {
        valid: false,
        authRequired: true,
        message: data.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนตรวจสอบ API Key',
      };
    }
    if (res.ok && data.valid) {
      return { valid: true, message: data.message || 'API Key ใช้งานได้สมบูรณ์' };
    }
    return { valid: false, message: data.message || 'API Key ไม่ถูกต้อง หรือไม่มีสิทธิ์เข้าถึง' };
  } catch {
    return { valid: false, message: 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อตรวจสอบคีย์ได้ กรุณาลองใหม่อีกครั้ง' };
  }
}

/**
 * Get tier-based BYOK live call & file/image upload rates (applies across all 4 live call modes:
 * Free Talk 1-1, Roleplay, AI Duo Studio, AI Classroom 1-3 Teachers).
 * - Regular Admin / TESTING (1-month trial) / PLUS (199 THB) / ULTRA / PRO / PREMIUM:
 *     Call/Video 0 credits (Unlimited) + Image/File upload FREE
 * - BASIC (129 THB):
 *     Call/Video 1 credit / 5 min (300s) + Image/File upload FREE
 * - STARTER (69 THB):
 *     Call/Video 1 credit / 3 min (180s) + Image/File upload 1 credit every 3 uploads (cumulative per account)
 * - FREE:
 *     Call/Video 1 credit / 2 min (120s) + Image/File upload 1 credit per upload
 */
export function getByokCallRates(
  tier?: SubscriptionTier,
  isRegularAdmin = false,
  hasLifetimeByokUnlimited = false
): ByokRates {
  if (
    isRegularAdmin ||
    hasLifetimeByokUnlimited ||
    tier === 'TESTING' ||
    tier === 'PLUS' ||
    tier === 'ULTRA' ||
    tier === 'PRO' ||
    tier === 'PREMIUM'
  ) {
    return {
      audioCallSecondsPerCredit: 0,
      videoCallSecondsPerCredit: 0,
      isCallUnlimited: true,
      docUploadCreditCost: 0,
      docUploadEveryN: 0,
      label: hasLifetimeByokUnlimited
        ? 'BYOK ตลอดชีพ: คอล/วิดีโอ 0 เครดิต (ไม่อั้น) • ส่งรูป/ไฟล์ฟรี'
        : 'BYOK: คอล/วิดีโอ 0 เครดิต (ไม่อั้น) • ส่งรูป/ไฟล์ฟรี',
    };
  }

  if (tier === 'BASIC') {
    return {
      audioCallSecondsPerCredit: 300,
      videoCallSecondsPerCredit: 300,
      isCallUnlimited: false,
      docUploadCreditCost: 0,
      docUploadEveryN: 0,
      label: 'BYOK: คอล/วิดีโอ 1 เครดิต / 5 นาที • ส่งรูป/ไฟล์ฟรี',
    };
  }

  if (tier === 'STARTER') {
    return {
      audioCallSecondsPerCredit: 180,
      videoCallSecondsPerCredit: 180,
      isCallUnlimited: false,
      docUploadCreditCost: 1,
      docUploadEveryN: 3,
      label: 'BYOK: คอล/วิดีโอ 1 เครดิต / 3 นาที • ส่งรูป/ไฟล์ครบ 3 ครั้งหัก 1 เครดิต',
    };
  }

  // FREE (default)
  return {
    audioCallSecondsPerCredit: 120,
    videoCallSecondsPerCredit: 120,
    isCallUnlimited: false,
    docUploadCreditCost: 1,
    docUploadEveryN: 1,
    label: 'BYOK: คอล/วิดีโอ 1 เครดิต / 2 นาที • ส่งรูป/ไฟล์ 1 เครดิต/ครั้ง',
  };
}

export function formatByokCallRateShort(rates: ByokRates): string {
  if (rates.isCallUnlimited) return 'BYOK ฟรีไม่อั้น (0 เครดิต)';
  const mins = Math.max(1, Math.round(rates.audioCallSecondsPerCredit / 60));
  return `BYOK: 1 เครดิต / ${mins} นาที`;
}

export function formatByokUploadRateShort(rates: ByokRates, currentUploadCount = 0): string {
  if (rates.docUploadCreditCost <= 0 || rates.docUploadEveryN === 0) {
    return 'อัปโหลดรูป/ไฟล์ฟรี';
  }
  if (rates.docUploadEveryN > 1) {
    const used = Math.max(0, Math.floor(currentUploadCount)) % rates.docUploadEveryN;
    return `อัปโหลดรูป/ไฟล์ทุก ${rates.docUploadEveryN} ครั้งหัก 1 เครดิต (${used}/${rates.docUploadEveryN})`;
  }
  return 'อัปโหลดรูป/ไฟล์ 1 เครดิต/ครั้ง';
}

