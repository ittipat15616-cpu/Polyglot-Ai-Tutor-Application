import { db, auth } from '../firebase';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { PlacementAttemptRecord, PlacementLang } from '../types/placement';

const WELCOME_DISMISSED_KEY = 'placement_welcome_dismissed_v1';
const ATTEMPTS_BASE_KEY = 'placement_attempts_v1';

function getScopedAttemptsKey(uid?: string | null): string {
  const effectiveUid = uid ?? auth.currentUser?.uid ?? null;
  return effectiveUid
    ? `user_${effectiveUid}_${ATTEMPTS_BASE_KEY}`
    : `guest_${ATTEMPTS_BASE_KEY}`;
}

export function isPlacementWelcomeDismissed(): boolean {
  try {
    return localStorage.getItem(WELCOME_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissPlacementWelcome(): void {
  try {
    localStorage.setItem(WELCOME_DISMISSED_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
}

function readLocalAttempts(uid?: string | null): PlacementAttemptRecord[] {
  try {
    const raw = localStorage.getItem(getScopedAttemptsKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as PlacementAttemptRecord[];
  } catch {
    return [];
  }
}

function writeLocalAttempts(
  attempts: PlacementAttemptRecord[],
  uid?: string | null
): void {
  try {
    const trimmed = [...attempts]
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      )
      .slice(0, 300);
    localStorage.setItem(getScopedAttemptsKey(uid), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function hasAnyLocalPlacementAttempt(uid?: string | null): boolean {
  const scoped = readLocalAttempts(uid);
  if (scoped.length > 0) return true;
  if (uid) {
    // Also check guest attempts in case user just signed in
    const guest = readLocalAttempts(null);
    if (guest.length > 0) return true;
  }
  return false;
}

export async function savePlacementAttempt(
  attempt: PlacementAttemptRecord
): Promise<void> {
  const user = auth.currentUser;
  const uid = user?.uid ?? null;

  // 1. Immediate local save (works for guests & offline)
  const existing = readLocalAttempts(uid).filter((a) => a.id !== attempt.id);
  writeLocalAttempts([attempt, ...existing], uid);

  // Mark welcome card as no longer needed once user completes any test
  dismissPlacementWelcome();

  // 2. Cloud Firestore sync for signed-in users
  if (user && db) {
    try {
      const ref = doc(db, 'users', user.uid, 'placement_results', attempt.id);
      await setDoc(ref, {
        id: attempt.id,
        lang: attempt.lang,
        setNumber: attempt.setNumber,
        recommendedLevel: attempt.recommendedLevel,
        tierIndex: attempt.tierIndex,
        weightedScore: attempt.weightedScore,
        rawCorrect: attempt.rawCorrect,
        rawWrong: attempt.rawWrong,
        rawSkipped: attempt.rawSkipped,
        elapsedSec: attempt.elapsedSec,
        tierScores: attempt.tierScores,
        skillScores: attempt.skillScores,
        guessingFlag: attempt.guessingFlag,
        answersMap: attempt.answersMap,
        createdAt: attempt.createdAt,
      });
    } catch (e: any) {
      if (e?.code !== 'unavailable' && !e?.message?.includes('offline')) {
        console.error('Failed to sync placement attempt to Firestore:', e);
      }
    }
  }
}

export async function loadPlacementAttempts(
  langFilter?: PlacementLang
): Promise<PlacementAttemptRecord[]> {
  const user = auth.currentUser;
  const uid = user?.uid ?? null;
  const localAttempts = readLocalAttempts(uid);

  let mergedMap = new Map<string, PlacementAttemptRecord>();
  for (const item of localAttempts) {
    mergedMap.set(item.id, item);
  }

  if (user && db) {
    try {
      const colRef = collection(db, 'users', user.uid, 'placement_results');
      const q = query(colRef, orderBy('createdAt', 'desc'), limit(250));
      const snap = await getDocs(q);
      snap.forEach((docSnap) => {
        const data = docSnap.data() as PlacementAttemptRecord;
        if (data && data.id && data.lang && data.setNumber) {
          mergedMap.set(data.id, data);
        }
      });

      const mergedList = Array.from(mergedMap.values()).sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      writeLocalAttempts(mergedList, uid);
    } catch (e: any) {
      if (e?.code !== 'unavailable' && !e?.message?.includes('offline')) {
        console.error('Failed to load placement attempts from Firestore:', e);
      }
    }
  }

  const all = Array.from(mergedMap.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  return langFilter ? all.filter((a) => a.lang === langFilter) : all;
}

export async function deletePlacementAttempt(attemptId: string): Promise<void> {
  const user = auth.currentUser;
  const uid = user?.uid ?? null;

  const remaining = readLocalAttempts(uid).filter((a) => a.id !== attemptId);
  writeLocalAttempts(remaining, uid);

  if (user && db) {
    try {
      const ref = doc(db, 'users', user.uid, 'placement_results', attemptId);
      await deleteDoc(ref);
    } catch (e: any) {
      if (e?.code !== 'unavailable' && !e?.message?.includes('offline')) {
        console.error('Failed to delete placement attempt from Firestore:', e);
      }
    }
  }
}
