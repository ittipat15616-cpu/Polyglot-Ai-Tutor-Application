import { deleteUser, GoogleAuthProvider, reauthenticateWithPopup } from 'firebase/auth';
import { auth } from '../firebase';
import { getFirebaseAuthHeaders } from './authHeaders';

export type FunnelEventName =
  | 'visit'
  | 'login'
  | 'feature_use'
  | 'paywall_open'
  | 'payment_submit'
  | 'payment_success'
  | 'tts_edge_ok'
  | 'tts_fallback'
  | 'karaoke_ok'
  | 'karaoke_error';

export type AnalyticsFeatureKey =
  | 'call'
  | 'cinema'
  | 'karaoke'
  | 'mocktests'
  | 'reading'
  | 'wordbook'
  | 'translate'
  | 'lessons'
  | 'flashcards'
  | 'vocab'
  | 'exams';

export interface DigitalReceipt {
  receiptNo: string;
  transRef: string;
  extractedRef?: string;
  amount: number;
  packageId: string;
  packageLabel: string;
  creditsGranted: number;
  verifiedAt: number;
  userName: string;
  userEmail: string;
}

const SESSION_SENT_PREFIX = 'polyglot_funnel_v1_';
const recentErrorFingerprints = new Map<string, number>();
let globalListenersInstalled = false;

/**
 * Lightweight, session-deduplicated funnel event tracker.
 * Avoids duplicate writes per browser session so Firestore quota stays tiny.
 */
export function trackFunnelEvent(
  event: FunnelEventName,
  feature?: AnalyticsFeatureKey,
  options?: { deduplicateSession?: boolean }
): void {
  if (typeof window === 'undefined') return;
  const dedupe = options?.deduplicateSession !== false;
  const dedupeKey = `${SESSION_SENT_PREFIX}${event}${feature ? `_${feature}` : ''}`;

  if (dedupe) {
    try {
      if (window.sessionStorage.getItem(dedupeKey) === '1') return;
      window.sessionStorage.setItem(dedupeKey, '1');
    } catch {
      // ignore private mode storage errors
    }
  }

  try {
    void fetch('/api/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, feature }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // non-fatal telemetry
  }
}

/**
 * Throttled, deduplicated client error reporter (never blocks UI).
 */
export function reportClientError(params: {
  source?: 'client' | 'tts' | 'karaoke';
  severity?: 'error' | 'warn';
  message: string;
  route?: string;
  stack?: string;
}): void {
  if (typeof window === 'undefined') return;
  const cleanMsg = String(params.message || '').trim();
  if (!cleanMsg) return;

  // Ignore benign browser/dev noise
  const lower = cleanMsg.toLowerCase();
  if (
    lower.includes('resizeobserver loop') ||
    lower.includes('websocket') ||
    lower.includes('vite') ||
    lower.includes('script error.')
  ) {
    return;
  }

  const key = `${params.source || 'client'}|${cleanMsg.slice(0, 120)}`;
  const now = Date.now();
  const prev = recentErrorFingerprints.get(key) || 0;
  if (now - prev < 60_000) return;
  recentErrorFingerprints.set(key, now);

  if (recentErrorFingerprints.size > 40) {
    const oldest = recentErrorFingerprints.keys().next().value;
    if (oldest) recentErrorFingerprints.delete(oldest);
  }

  try {
    void fetch('/api/telemetry/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: params.source || 'client',
        severity: params.severity || 'error',
        message: cleanMsg.slice(0, 320),
        route: params.route || window.location.pathname || '/',
        stack: String(params.stack || '').slice(0, 600),
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // non-fatal
  }
}

/**
 * Installs global window error & unhandledrejection monitors once at app startup.
 */
export function installGlobalErrorListeners(): void {
  if (typeof window === 'undefined' || globalListenersInstalled) return;
  globalListenersInstalled = true;

  window.addEventListener('error', (event) => {
    const msg = event?.error?.message || event?.message || '';
    if (!msg) return;
    reportClientError({
      source: 'client',
      severity: 'error',
      message: msg,
      route: window.location.pathname,
      stack: event?.error?.stack || `${event.filename || ''}:${event.lineno || 0}`,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const msg =
      typeof reason === 'string'
        ? reason
        : reason?.message || (reason ? String(reason) : '');
    if (!msg) return;
    reportClientError({
      source: 'client',
      severity: 'error',
      message: `UnhandledRejection: ${msg}`,
      route: window.location.pathname,
      stack: reason?.stack || '',
    });
  });
}

// =========================================================================
// Commercial API Client Wrappers (Receipts, Karaoke Report, PDPA Deletion)
// =========================================================================

export async function fetchMyReceipts(): Promise<DigitalReceipt[]> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/billing/receipts', { method: 'GET', headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'ไม่สามารถโหลดประวัติใบเสร็จได้');
  }
  return Array.isArray(data?.receipts) ? data.receipts : [];
}

export async function submitKaraokeReport(params: {
  songKey: string;
  songTitle: string;
  artist?: string;
  reason: 'copyright' | 'inappropriate' | 'sync_error' | 'other';
  details: string;
}): Promise<{ ok: boolean; message: string }> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/karaoke/report', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'ไม่สามารถส่งรายงานได้ในขณะนี้');
  }
  return {
    ok: true,
    message: data?.message || 'ส่งรายงานเรียบร้อยแล้ว',
  };
}

/**
 * PDPA Instant Account Deletion:
 * 1) Deletes all user personal data from Firestore via server endpoint (anonymizing accounting slips).
 * 2) Deletes the Firebase Auth account immediately (re-authenticating via Google popup if required).
 * 3) Clears all local/session storage caches cleanly.
 */
export async function deleteMyAccountPermanently(
  confirmText: string
): Promise<{ ok: boolean; message: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('กรุณาเข้าสู่ระบบก่อนดำเนินการลบบัญชี');
  }

  // Step 1: Purge Firestore user data on server while ID token is still valid
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/account/me', {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ confirmText }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'ไม่สามารถลบข้อมูลส่วนตัวออกจากฐานข้อมูลได้');
  }

  // Step 2: Delete Firebase Auth user record immediately (with automatic recent-login re-auth if needed)
  try {
    await deleteUser(user);
  } catch (authErr: any) {
    if (authErr?.code === 'auth/requires-recent-login') {
      const provider = new GoogleAuthProvider();
      await reauthenticateWithPopup(user, provider);
      await deleteUser(user);
    } else {
      console.warn('[PDPA Delete] Auth deleteUser warning:', authErr?.message || authErr);
      await auth.signOut().catch(() => {});
    }
  }

  // Step 3: Clear local browser data
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // ignore storage errors
  }

  return {
    ok: true,
    message: data?.message || 'ลบบัญชีและข้อมูลส่วนตัวของคุณเรียบร้อยแล้ว',
  };
}
