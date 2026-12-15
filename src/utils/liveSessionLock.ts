/**
 * Global Single-Active Gemini Live Session Lock
 * Ensures Gemini AI Guide cannot run simultaneously with any other Gemini Live call
 * (1-on-1 Tutor / Roleplay, Duo Studio, Classroom Studio, or Admin Voice Meeting).
 */

export type LiveSessionOwner =
  | 'gemini_guide'
  | 'video_call'
  | 'duo_studio'
  | 'classroom_studio'
  | 'community_classroom'
  | 'admin_meeting';

export interface ActiveLiveSessionInfo {
  owner: LiveSessionOwner;
  labelTh: string;
  stop: () => void;
}

const OWNER_LABELS: Record<LiveSessionOwner, string> = {
  gemini_guide: 'ผู้ช่วย Gemini AI Guide',
  video_call: 'วิดีโอคอลกับอาจารย์ AI / Roleplay',
  duo_studio: 'สตูดิโอคอลคู่ 2 อาจารย์ AI (Duo Studio)',
  classroom_studio: 'ห้องเรียน AI ส่วนตัว (Classroom Studio)',
  community_classroom: 'ห้องเรียนกลุ่มอาจารย์ AI (Community Classroom)',
  admin_meeting: 'ห้องประชุมเสียงทีมผู้ดูแล (Admin Meeting)',
};

let activeSession: ActiveLiveSessionInfo | null = null;
const listeners = new Set<(session: ActiveLiveSessionInfo | null) => void>();

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener(activeSession);
    } catch {}
  }
}

export function getActiveLiveSession(): ActiveLiveSessionInfo | null {
  return activeSession;
}

export function getLiveSessionLabel(owner: LiveSessionOwner): string {
  return OWNER_LABELS[owner] || owner;
}

export function subscribeLiveSessionLock(
  listener: (session: ActiveLiveSessionInfo | null) => void
): () => void {
  listeners.add(listener);
  listener(activeSession);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Attempts to acquire the global Gemini Live lock.
 * Returns { ok: true } if acquired (or already owned by same owner),
 * or { ok: false, active } if another Live session is currently running.
 */
export function acquireLiveSessionLock(
  owner: LiveSessionOwner,
  stopCallback: () => void,
  customLabelTh?: string
): { ok: true; active?: ActiveLiveSessionInfo } | { ok: false; active: ActiveLiveSessionInfo } {
  if (activeSession && activeSession.owner !== owner) {
    return { ok: false, active: activeSession };
  }
  activeSession = {
    owner,
    labelTh: customLabelTh || OWNER_LABELS[owner],
    stop: stopCallback,
  };
  notifyListeners();
  return { ok: true };
}

export function releaseLiveSessionLock(owner: LiveSessionOwner): void {
  if (activeSession && activeSession.owner === owner) {
    activeSession = null;
    notifyListeners();
  }
}

/**
 * Stops the currently active Live session (e.g., when the user clicks "วางสาย Gemini Guide เพื่อเริ่มคอลนี้").
 */
export function forceStopActiveLiveSession(): void {
  if (!activeSession) return;
  const toStop = activeSession;
  activeSession = null;
  notifyListeners();
  try {
    toStop.stop();
  } catch (err) {
    console.warn('[LiveSessionLock] stop callback error:', err);
  }
}
