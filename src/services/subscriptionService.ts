import { db, auth } from '../firebase';
import { doc, getDoc } from 'firebase/firestore';
import {
  UserSubscriptionState,
  SubscriptionTier,
  TIER_CONFIGS,
  isAdminEmail,
  isSuperAdminEmail,
  setVerifiedUserBillingContext,
  clearVerifiedUserBillingContext,
  getVerifiedUserBillingContext,
} from '../types/subscription';
import { getFirebaseAuthHeaders } from './authHeaders';
import { getDeviceIdentityHeaders } from './deviceIdentity';
import {
  applyServerByokUsageSnapshot,
  syncActiveByokRefreshDaysFromSubscription,
  type ByokCycleInfo,
  type ByokDailyUsage,
} from './byokService';

function getTodayString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Calculate effective subscription state for display (handles 30-day plan expiration)
 */
export function getEffectiveSubscriptionState(
  state: UserSubscriptionState,
  targetUserEmail?: string | null
): { state: UserSubscriptionState; changed: boolean } {
  let changed = false;
  const effectiveState = { ...state };

  const emailToCheck = targetUserEmail !== undefined ? targetUserEmail : auth.currentUser?.email;
  if (emailToCheck && isSuperAdminEmail(emailToCheck)) {
    effectiveState.tier = effectiveState.tier || 'ULTRA';
    effectiveState.isTrial = effectiveState.tier === 'TESTING';

    if (effectiveState.tier === 'ULTRA') {
      effectiveState.expiresAt = Date.now() + 100 * 365 * 24 * 60 * 60 * 1000;
      effectiveState.isTrial = false;
      return { state: effectiveState, changed: false };
    } else if (effectiveState.tier === 'FREE') {
      effectiveState.expiresAt = null;
      effectiveState.dailyCredits = 0;
      effectiveState.maxDailyCredits = 0;
      effectiveState.nextCreditResetAt = null;
      effectiveState.lastCreditResetAt = null;
      effectiveState.isTrial = false;
      return { state: effectiveState, changed: false };
    }
  } else if (emailToCheck && isAdminEmail(emailToCheck)) {
    effectiveState.tier = 'STARTER';
    effectiveState.expiresAt = Date.now() + 100 * 365 * 24 * 60 * 60 * 1000;
    effectiveState.isTrial = false;
    effectiveState.dailyCredits = 0;
    effectiveState.maxDailyCredits = 0;
    effectiveState.nextCreditResetAt = null;
    effectiveState.lastCreditResetAt = null;
    effectiveState.purchasedCredits = effectiveState.purchasedCredits || 0;
    return { state: effectiveState, changed: false };
  }

  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const now = Date.now();

  // 1. Check Expiration (NEVER wipes purchasedCredits or permanent lifetime flags!)
  if (effectiveState.tier !== 'FREE' && effectiveState.expiresAt && now > effectiveState.expiresAt) {
    effectiveState.tier = 'FREE';
    effectiveState.billingCycle = 'monthly';
    effectiveState.maxDailyCredits = 0;
    effectiveState.dailyCredits = 0;
    effectiveState.expiresAt = null;
    effectiveState.nextCreditResetAt = null;
    effectiveState.lastCreditResetAt = null;
    effectiveState.isTrial = false;
    changed = true;
  }

  // 2. Sync monthly (30-day) credit cap & handle automatic 30-day refresh for active annual plans
  const tierMax = TIER_CONFIGS[effectiveState.tier]?.dailyCredits || 0;
  if (effectiveState.maxDailyCredits !== tierMax) {
    effectiveState.maxDailyCredits = tierMax;
    changed = true;
  }

  if (tierMax === 0 || effectiveState.tier === 'FREE') {
    if (effectiveState.dailyCredits !== 0) {
      effectiveState.dailyCredits = 0;
      changed = true;
    }
    if (effectiveState.nextCreditResetAt) {
      effectiveState.nextCreditResetAt = null;
      changed = true;
    }
  } else {
    if (
      effectiveState.billingCycle === 'annual' &&
      effectiveState.expiresAt &&
      now < effectiveState.expiresAt &&
      effectiveState.nextCreditResetAt &&
      now >= effectiveState.nextCreditResetAt
    ) {
      let nextReset = effectiveState.nextCreditResetAt;
      while (nextReset <= now) {
        nextReset += THIRTY_DAYS_MS;
      }
      // Refresh ONLY dailyCredits — NEVER touch purchasedCredits!
      effectiveState.dailyCredits = tierMax;
      effectiveState.lastCreditResetAt = now;
      effectiveState.nextCreditResetAt = nextReset < effectiveState.expiresAt ? nextReset : null;
      changed = true;
    } else if (effectiveState.billingCycle !== 'annual' && effectiveState.nextCreditResetAt) {
      effectiveState.nextCreditResetAt = null;
      changed = true;
    }

    if (effectiveState.dailyCredits < 0) {
      effectiveState.dailyCredits = 0;
      changed = true;
    }
  }

  return { state: effectiveState, changed };
}

export const DEFAULT_FREE_STATE: UserSubscriptionState = {
  tier: 'FREE',
  billingCycle: 'monthly',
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
  chatMessageCount: 0,
  callSecondsCount: 0,
};

// Singleton In-Memory Store to prevent async race conditions & stale overwrites
let inMemoryState: UserSubscriptionState | null = null;
let cachedUid: string | null = null;
let inFlightLoad: Promise<UserSubscriptionState> | null = null;

function getStorageKey(uid: string) {
  return `user_${uid}_subscription_state`;
}

export function getServerTierPrices(): Record<'STARTER' | 'BASIC' | 'PLUS', number> {
  return getVerifiedUserBillingContext().tierPrices;
}

export function hasPartnerDiscount(): boolean {
  return getVerifiedUserBillingContext().hasPartnerDiscount;
}

/**
 * Clear in-memory singleton cache and server-verified role context on auth logout/switch
 */
export function clearSubscriptionCache() {
  inMemoryState = null;
  cachedUid = null;
  inFlightLoad = null;
  clearVerifiedUserBillingContext();
}

/**
 * Apply an authoritative subscription snapshot returned by the server (/api/billing/me, /api/verify-slip, /api/billing/owner-simulate, etc.)
 */
export function applyServerSubscriptionSnapshot(state: UserSubscriptionState): UserSubscriptionState {
  const user = auth.currentUser;
  const uid = user ? user.uid : 'guest';
  const normalized: UserSubscriptionState = {
    ...DEFAULT_FREE_STATE,
    ...state,
    billingCycle: state.billingCycle === 'annual' ? 'annual' : 'monthly',
    dailyCredits: Math.max(0, Math.floor(Number(state.dailyCredits) || 0)),
    maxDailyCredits: Math.max(0, Math.floor(Number(state.maxDailyCredits) || 0)),
    purchasedCredits: Math.max(0, Math.floor(Number(state.purchasedCredits) || 0)),
    byokUploadCount: Math.max(0, Math.floor(Number(state.byokUploadCount) || 0)),
    trialUnavailableOnDevice: Boolean(state.trialUnavailableOnDevice),
    lifetimeAllPages: Boolean(state.lifetimeAllPages),
    lifetimeByokUnlimited: Boolean(state.lifetimeByokUnlimited),
    lifetimePurchasedAt: state.lifetimePurchasedAt ?? null,
    nextCreditResetAt: state.nextCreditResetAt ?? null,
  };

  inMemoryState = normalized;
  cachedUid = uid;

  try {
    localStorage.setItem(getStorageKey(uid), JSON.stringify(normalized));
  } catch {
    // Ignore storage quota errors
  }

  if (user?.uid) {
    syncActiveByokRefreshDaysFromSubscription(normalized, user.uid);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('subscription_updated', { detail: { ...normalized } }));
  }

  return { ...normalized };
}

/**
 * Load user subscription state from server-authoritative GET /api/billing/me.
 * Falls back gracefully to read-only Firestore/localStorage if offline.
 */
export async function loadUserSubscription(forceRefresh = false): Promise<UserSubscriptionState> {
  const user = auth.currentUser;
  const uid = user ? user.uid : 'guest';

  // If user changed, reset memory cache & verified role context
  if (cachedUid !== uid) {
    inMemoryState = null;
    inFlightLoad = null;
    cachedUid = uid;
    clearVerifiedUserBillingContext();
  }

  if (!user) {
    inMemoryState = { ...DEFAULT_FREE_STATE };
    cachedUid = uid;
    clearVerifiedUserBillingContext();
    return { ...inMemoryState };
  }

  // Return authoritative in-memory state if already loaded and not forcing a refresh
  if (!forceRefresh && inMemoryState) {
    const { state: effectiveMemState, changed } = getEffectiveSubscriptionState(inMemoryState);
    if (changed) {
      return applyServerSubscriptionSnapshot(effectiveMemState);
    }
    return { ...inMemoryState };
  }

  // Deduplicate concurrent initial loads
  if (!forceRefresh && inFlightLoad) {
    return inFlightLoad;
  }

  const loadPromise = (async (): Promise<UserSubscriptionState> => {
    // 1. Primary Authoritative Path: GET /api/billing/me (Server Admin SDK)
    try {
      const [authHeaders, deviceHeaders] = await Promise.all([
        getFirebaseAuthHeaders(),
        getDeviceIdentityHeaders().catch(() => ({} as Record<string, string>)),
      ]);
      const res = await fetch('/api/billing/me', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { ...authHeaders, ...deviceHeaders },
      });

      if (res.ok) {
        const data = await res.json();
        if (data?.role) {
          setVerifiedUserBillingContext({
            uid: user.uid,
            email: user.email || null,
            isAdmin: Boolean(data.role.isAdmin),
            isSuperAdmin: Boolean(data.role.isSuperAdmin),
            hasPartnerDiscount: Boolean(data.role.hasPartnerDiscount),
            tierPrices: data.tierPrices,
          });
        }
        if (data?.subscription) {
          const applied = applyServerSubscriptionSnapshot(data.subscription as UserSubscriptionState);
          if (data?.byokUsage) {
            applyServerByokUsageSnapshot(
              data.byokUsage as Partial<ByokDailyUsage>,
              user.uid,
              data.byokCycle as Partial<ByokCycleInfo> | undefined
            );
          }
          return applied;
        }
      }
    } catch (apiErr) {
      console.warn('[Subscription] /api/billing/me unreachable, using read-only fallback:', apiErr);
    }

    // 2. Offline / Read-Only Fallback: localStorage + read-only Firestore doc (never writes from client!)
    let fallbackState: UserSubscriptionState = { ...DEFAULT_FREE_STATE };
    try {
      const saved = localStorage.getItem(getStorageKey(uid));
      if (saved) fallbackState = { ...fallbackState, ...JSON.parse(saved) };
    } catch {
      // Ignore invalid cache
    }

    if (db) {
      try {
        const docRef = doc(db, 'users', user.uid, 'subscription', 'current');
        const snap = await getDoc(docRef);
        if (snap.exists()) {
          fallbackState = { ...fallbackState, ...(snap.data() as UserSubscriptionState) };
        }
      } catch (e: any) {
        if (e?.code !== 'unavailable' && !e?.message?.includes('offline')) {
          console.error('Error reading subscription fallback from Firestore:', e);
        }
      }
    }

    const { state: effective } = getEffectiveSubscriptionState(fallbackState);
    return applyServerSubscriptionSnapshot(effective);
  })();

  inFlightLoad = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (inFlightLoad === loadPromise) {
      inFlightLoad = null;
    }
  }
}

/**
 * Update local client cache & reactive UI event.
 * Note: Firestore subscription/current writes are strictly owned by the server Admin SDK.
 */
export async function saveUserSubscription(state: UserSubscriptionState) {
  applyServerSubscriptionSnapshot(state);
}

/**
 * Total available credits (Monthly Subscription + Purchased Top-Up)
 */
export function getTotalCredits(state: UserSubscriptionState): number {
  return (state.dailyCredits || 0) + (state.purchasedCredits || 0);
}

/**
 * Deducts credit with priority: Monthly tier credits first, then Top-Up credits.
 * (Phase 4 moves authoritative deduction onto every server AI endpoint.)
 */
export async function deductCredit(
  typeOrAmount:
    | number
    | 'mock_test'
    | 'voice_call_30s'
    | 'video_call_30s'
    | 'call_doc_upload'
    | 'chat_message'
    | 'call_start_or_minute'
    | 'vocab_exam'
    | 'video_subtitle'
    | 'karaoke_translate'
    | 'cinema_translate'
): Promise<{ success: boolean; newState: UserSubscriptionState; deducted: boolean }> {
  const state = await loadUserSubscription();
  const total = getTotalCredits(state);

  let amount = 1;
  let shouldDeduct = true;

  if (typeof typeOrAmount === 'number') {
    if (typeOrAmount <= 0) {
      return { success: true, newState: state, deducted: false };
    }
    amount = typeOrAmount;
  } else if (typeOrAmount === 'video_subtitle') {
    amount = 5;
  } else if (
    typeOrAmount === 'mock_test' ||
    typeOrAmount === 'video_call_30s' ||
    typeOrAmount === 'call_doc_upload'
  ) {
    amount = 3;
  } else if (typeOrAmount === 'karaoke_translate') {
    amount = 2;
  } else if (
    typeOrAmount === 'cinema_translate' ||
    typeOrAmount === 'vocab_exam' ||
    typeOrAmount === 'voice_call_30s' ||
    typeOrAmount === 'call_start_or_minute'
  ) {
    amount = 1;
  } else if (typeOrAmount === 'chat_message') {
    state.chatMessageCount = (state.chatMessageCount || 0) + 1;
    if (state.chatMessageCount >= 5) {
      state.chatMessageCount = 0;
      amount = 1;
    } else {
      shouldDeduct = false;
    }
  }

  if (shouldDeduct) {
    if (total < amount) {
      return { success: false, newState: state, deducted: false };
    }

    let remainingToDeduct = amount;
    if (state.dailyCredits > 0) {
      const fromDaily = Math.min(state.dailyCredits, remainingToDeduct);
      state.dailyCredits -= fromDaily;
      remainingToDeduct -= fromDaily;
    }
    if (remainingToDeduct > 0 && state.purchasedCredits > 0) {
      const fromPurchased = Math.min(state.purchasedCredits, remainingToDeduct);
      state.purchasedCredits -= fromPurchased;
      remainingToDeduct -= fromPurchased;
    }
    if (remainingToDeduct > 0) {
      return { success: false, newState: state, deducted: false };
    }
  }

  const updated = applyServerSubscriptionSnapshot(state);
  return { success: true, newState: updated, deducted: shouldDeduct };
}

/**
 * Owner Simulator: switch simulated tier via server-authoritative POST /api/billing/owner-simulate.
 * Regular users upgrade tiers exclusively via server-verified PromptPay slip payment (/api/verify-slip).
 */
export async function upgradeTier(
  newTier: SubscriptionTier,
  billingCycle: 'monthly' | 'annual' = 'monthly'
): Promise<UserSubscriptionState> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/billing/owner-simulate', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'upgrade_tier', tier: newTier, billingCycle }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'ไม่สามารถเปลี่ยนแพ็กเกจได้ (ต้องยืนยันผ่านระบบหลังบ้าน)');
  }

  const data = await res.json();
  if (data?.subscription) {
    const applied = applyServerSubscriptionSnapshot(data.subscription as UserSubscriptionState);
    if (data?.byokUsage && auth.currentUser?.uid) {
      applyServerByokUsageSnapshot(
        data.byokUsage as Partial<ByokDailyUsage>,
        auth.currentUser.uid,
        data.byokCycle as Partial<ByokCycleInfo> | undefined
      );
    }
    return applied;
  }
  return loadUserSubscription(true);
}

/**
 * Owner Simulator: toggle lifetime flags (lifetimeAllPages / lifetimeByokUnlimited) for realistic testing.
 */
export async function setOwnerLifetimeFlags(flags: {
  lifetimeAllPages?: boolean;
  lifetimeByokUnlimited?: boolean;
}): Promise<UserSubscriptionState> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/billing/owner-simulate', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'set_lifetime',
      lifetimeAllPages: flags.lifetimeAllPages,
      lifetimeByokUnlimited: flags.lifetimeByokUnlimited,
    }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'Unauthorized: only the Owner can simulate lifetime perks');
  }

  const data = await res.json();
  if (data?.subscription) {
    const applied = applyServerSubscriptionSnapshot(data.subscription as UserSubscriptionState);
    if (data?.byokUsage && auth.currentUser?.uid) {
      applyServerByokUsageSnapshot(
        data.byokUsage as Partial<ByokDailyUsage>,
        auth.currentUser.uid,
        data.byokCycle as Partial<ByokCycleInfo> | undefined
      );
    }
    return applied;
  }
  return loadUserSubscription(true);
}

/**
 * Owner Simulator: set testing credits via server-authoritative POST /api/billing/owner-simulate.
 */
export async function setOwnerTestCredits(
  purchasedCredits: number,
  dailyCredits?: number
): Promise<UserSubscriptionState> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/billing/owner-simulate', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'set_credits',
      purchasedCredits: Math.max(0, Math.floor(purchasedCredits)),
      dailyCredits: dailyCredits !== undefined ? Math.max(0, Math.floor(dailyCredits)) : undefined,
    }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'Unauthorized: only the Owner can set test credits');
  }

  const data = await res.json();
  if (data?.subscription) {
    const applied = applyServerSubscriptionSnapshot(data.subscription as UserSubscriptionState);
    if (data?.byokUsage && auth.currentUser?.uid) {
      applyServerByokUsageSnapshot(
        data.byokUsage as Partial<ByokDailyUsage>,
        auth.currentUser.uid,
        data.byokCycle as Partial<ByokCycleInfo> | undefined
      );
    }
    return applied;
  }
  return loadUserSubscription(true);
}

/**
 * Credits top-up is fulfilled atomically on the server during /api/verify-slip.
 * This helper refreshes the authoritative subscription state from the server.
 */
export async function addTopupCredits(_credits: number): Promise<UserSubscriptionState> {
  return loadUserSubscription(true);
}

/**
 * Server-managed admin sync is now performed automatically inside /api/billing/me and /api/admin/dashboard.
 * Kept as a safe no-op export for backward compatibility.
 */
export async function syncAdminSubscriptions(): Promise<void> {
  return;
}
