import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  AiCallHistoryEntry,
  AiCallLang,
  AiCallMode,
  CallHistoryStudySheet,
  CallHistoryTurn,
  SaveCallHistoryInput,
} from '../types/callHistory';

export const MAX_CALL_HISTORY_ENTRIES = 100;

const STORAGE_PREFIX = 'polyglot_ai_call_history_v1_';

let memoryCacheUid: string | null = null;
let memoryEntries: AiCallHistoryEntry[] | null = null;
let firestoreSyncedUid: string | null = null;

function getCurrentUidKey(): string {
  return auth.currentUser?.uid || 'guest';
}

function getStorageKey(uidKey: string): string {
  return `${STORAGE_PREFIX}${uidKey}`;
}

function notifyUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ai_call_history_updated'));
  }
}

function makeSafeCallId(mode: AiCallMode, startedAt: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `call_${mode}_${Math.floor(startedAt)}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

function normalizeMode(raw: any): AiCallMode {
  if (raw === 'roleplay' || raw === 'duo_studio' || raw === 'classroom') return raw;
  return 'free_talk';
}

function normalizeLang(raw: any): AiCallLang {
  if (raw === 'CN' || raw === 'TH') return raw;
  return 'EN';
}

function sanitizeTurns(raw: CallHistoryTurn[]): CallHistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => t && typeof t.text === 'string' && t.text.trim().length > 0)
    .slice(-160)
    .map((t) => {
      const cleaned: CallHistoryTurn = {
        speaker: String(t.speaker || (t.isUser ? 'คุณ' : 'AI')).trim().slice(0, 80),
        text: String(t.text).trim().slice(0, 1200),
      };
      if (t.roleTag) cleaned.roleTag = String(t.roleTag).trim().slice(0, 60);
      if (t.textTh) cleaned.textTh = String(t.textTh).trim().slice(0, 1200);
      if (typeof t.isUser === 'boolean') cleaned.isUser = t.isUser;
      if (typeof t.timestamp === 'number' && Number.isFinite(t.timestamp)) {
        cleaned.timestamp = Math.floor(t.timestamp);
      }
      return cleaned;
    });
}

function sanitizeStudySheet(raw?: CallHistoryStudySheet): CallHistoryStudySheet | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const title = String(raw.title || '').trim().slice(0, 200);
  const overview = String(raw.overview || '').trim().slice(0, 2000);
  const keyTakeaways = Array.isArray(raw.keyTakeaways)
    ? raw.keyTakeaways
        .filter((x) => typeof x === 'string' && x.trim())
        .slice(0, 15)
        .map((x) => x.trim().slice(0, 350))
    : [];
  if (!title && !overview && keyTakeaways.length === 0) return undefined;

  const sheet: CallHistoryStudySheet = {
    title: title || 'สรุปบทสนทนา',
    overview,
    keyTakeaways,
  };
  if (Array.isArray(raw.vocabularyOrTerms) && raw.vocabularyOrTerms.length > 0) {
    sheet.vocabularyOrTerms = raw.vocabularyOrTerms
      .filter((v) => v && typeof v.term === 'string' && v.term.trim())
      .slice(0, 20)
      .map((v) => {
        const item: { term: string; meaning: string; example?: string } = {
          term: String(v.term).trim().slice(0, 120),
          meaning: String(v.meaning || '').trim().slice(0, 260),
        };
        if (v.example && String(v.example).trim()) {
          item.example = String(v.example).trim().slice(0, 300);
        }
        return item;
      });
  }
  if (Array.isArray(raw.practiceQuestions) && raw.practiceQuestions.length > 0) {
    sheet.practiceQuestions = raw.practiceQuestions
      .filter((q) => q && typeof q.question === 'string' && q.question.trim())
      .slice(0, 10)
      .map((q) => ({
        question: String(q.question).trim().slice(0, 300),
        answer: String(q.answer || '').trim().slice(0, 400),
      }));
  }
  if (raw.nextStepAdvice && String(raw.nextStepAdvice).trim()) {
    sheet.nextStepAdvice = String(raw.nextStepAdvice).trim().slice(0, 600);
  }
  return sheet;
}

function stripUndefined(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function sortAndCapEntries(entries: AiCallHistoryEntry[]): {
  kept: AiCallHistoryEntry[];
  overflowIds: string[];
} {
  const sorted = [...entries].sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt));
  const kept = sorted.slice(0, MAX_CALL_HISTORY_ENTRIES);
  const overflowIds = sorted.slice(MAX_CALL_HISTORY_ENTRIES).map((e) => e.id);
  return { kept, overflowIds };
}

function readLocalEntries(uidKey: string): AiCallHistoryEntry[] {
  try {
    const raw = localStorage.getItem(getStorageKey(uidKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is AiCallHistoryEntry => Boolean(item && typeof item.id === 'string' && typeof item.title === 'string'))
      .sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt))
      .slice(0, MAX_CALL_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

function writeLocalEntries(uidKey: string, entries: AiCallHistoryEntry[]): void {
  try {
    localStorage.setItem(getStorageKey(uidKey), JSON.stringify(entries.slice(0, MAX_CALL_HISTORY_ENTRIES)));
  } catch (e) {
    // If localStorage is near quota, trim transcript length of oldest items and retry once
    try {
      const compact = entries.slice(0, MAX_CALL_HISTORY_ENTRIES).map((item, idx) =>
        idx >= 25 ? { ...item, transcript: item.transcript.slice(-20) } : item
      );
      localStorage.setItem(getStorageKey(uidKey), JSON.stringify(compact));
    } catch {
      console.warn('Failed to persist AI call history locally:', e);
    }
  }
}

function ensureMemoryLoaded(): AiCallHistoryEntry[] {
  const uidKey = getCurrentUidKey();
  if (memoryCacheUid !== uidKey || memoryEntries === null) {
    memoryCacheUid = uidKey;
    memoryEntries = readLocalEntries(uidKey);
  }
  return memoryEntries;
}

function setMemoryAndLocal(entries: AiCallHistoryEntry[]): void {
  const uidKey = getCurrentUidKey();
  const { kept } = sortAndCapEntries(entries);
  memoryCacheUid = uidKey;
  memoryEntries = kept;
  writeLocalEntries(uidKey, kept);
  notifyUpdated();
}

export function getCachedCallHistory(): AiCallHistoryEntry[] {
  return [...ensureMemoryLoaded()];
}

export function getCallHistoryCount(): number {
  return ensureMemoryLoaded().length;
}

export async function syncCallHistoryWithFirestore(force = false): Promise<AiCallHistoryEntry[]> {
  const uid = auth.currentUser?.uid;
  const local = ensureMemoryLoaded();
  if (!uid) return [...local];
  if (!force && firestoreSyncedUid === uid) return [...local];

  try {
    const colRef = collection(db, 'users', uid, 'ai_call_history');
    const snap = await getDocs(colRef);
    const mergedMap = new Map<string, AiCallHistoryEntry>();
    for (const item of local) {
      mergedMap.set(item.id, item);
    }
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Partial<AiCallHistoryEntry>;
      if (!data || typeof data.title !== 'string') return;
      const entry: AiCallHistoryEntry = {
        id: String(data.id || docSnap.id),
        mode: normalizeMode(data.mode),
        lang: normalizeLang(data.lang),
        title: (String(data.title).trim() || 'บทสนทนากับ AI').slice(0, 200),
        startedAt: Number(data.startedAt) || Number(data.createdAt) || Date.now(),
        endedAt: Number(data.endedAt) || Number(data.updatedAt) || Date.now(),
        durationSeconds: Math.max(0, Number(data.durationSeconds) || 0),
        participantSummary: String(data.participantSummary || '').slice(0, 200),
        docFileName: data.docFileName ? String(data.docFileName).slice(0, 140) : undefined,
        coveredTopics: Array.isArray(data.coveredTopics) ? data.coveredTopics.slice(0, 24) : [],
        keywords: Array.isArray(data.keywords) ? data.keywords.slice(0, 30) : [],
        transcript: Array.isArray(data.transcript) ? sanitizeTurns(data.transcript) : [],
        studySheet: sanitizeStudySheet(data.studySheet),
        createdAt: Number(data.createdAt) || Number(data.startedAt) || Date.now(),
        updatedAt: Number(data.updatedAt) || Number(data.endedAt) || Date.now(),
      };
      const existing = mergedMap.get(entry.id);
      if (!existing || entry.updatedAt >= existing.updatedAt) {
        mergedMap.set(entry.id, entry);
      }
    });

    const { kept, overflowIds } = sortAndCapEntries(Array.from(mergedMap.values()));
    firestoreSyncedUid = uid;
    setMemoryAndLocal(kept);

    // Prune any remote overflow docs beyond 100 in background
    if (overflowIds.length > 0) {
      void Promise.allSettled(
        overflowIds.map((oldId) => deleteDoc(doc(db, 'users', uid, 'ai_call_history', oldId)))
      );
    }
    return [...kept];
  } catch (err) {
    console.warn('[CallHistory] Firestore sync fallback to local cache:', err);
    return [...local];
  }
}

export async function saveCallHistoryEntry(input: SaveCallHistoryInput): Promise<AiCallHistoryEntry> {
  const now = Date.now();
  const mode = normalizeMode(input.mode);
  const startedAt = Math.floor(input.startedAt || now - Math.max(1, input.durationSeconds || 1) * 1000);
  const endedAt = Math.floor(Math.max(startedAt, input.endedAt || now));
  const durationSeconds = Math.max(1, Math.floor(input.durationSeconds || (endedAt - startedAt) / 1000));

  const current = ensureMemoryLoaded();
  const safeId = input.id
    ? String(input.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)
    : makeSafeCallId(mode, startedAt);
  const existing = current.find((e) => e.id === safeId);

  const entry: AiCallHistoryEntry = {
    id: safeId,
    mode,
    lang: normalizeLang(input.lang),
    title: (String(input.title || '').trim() || 'บทสนทนากับ AI').slice(0, 200),
    startedAt: existing ? existing.startedAt : startedAt,
    endedAt,
    durationSeconds,
    participantSummary: String(input.participantSummary || '').trim().slice(0, 200),
    docFileName: input.docFileName ? String(input.docFileName).trim().slice(0, 140) : existing?.docFileName,
    coveredTopics: Array.isArray(input.coveredTopics)
      ? input.coveredTopics
          .filter((x) => typeof x === 'string' && x.trim())
          .slice(0, 24)
          .map((x) => x.trim().slice(0, 140))
      : existing?.coveredTopics || [],
    keywords: Array.isArray(input.keywords)
      ? input.keywords
          .filter((x) => typeof x === 'string' && x.trim())
          .slice(0, 30)
          .map((x) => x.trim().slice(0, 80))
      : existing?.keywords || [],
    transcript: sanitizeTurns(input.transcript),
    studySheet: sanitizeStudySheet(input.studySheet) || existing?.studySheet,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };

  const nextList = [entry, ...current.filter((e) => e.id !== entry.id)];
  const { kept, overflowIds } = sortAndCapEntries(nextList);
  setMemoryAndLocal(kept);

  const uid = auth.currentUser?.uid;
  if (uid) {
    try {
      const docRef = doc(db, 'users', uid, 'ai_call_history', entry.id);
      await setDoc(docRef, stripUndefined(entry));
      if (overflowIds.length > 0) {
        void Promise.allSettled(
          overflowIds.map((oldId) => deleteDoc(doc(db, 'users', uid, 'ai_call_history', oldId)))
        );
      }
    } catch (err) {
      console.warn('[CallHistory] Firestore save warning (kept in local cache):', err);
    }
  }

  return entry;
}

export async function attachStudySheetToCallHistory(
  callId: string,
  studySheet: CallHistoryStudySheet
): Promise<AiCallHistoryEntry | null> {
  const current = ensureMemoryLoaded();
  const target = current.find((e) => e.id === callId);
  if (!target) return null;
  const cleanedSheet = sanitizeStudySheet(studySheet);
  if (!cleanedSheet) return target;

  const updated: AiCallHistoryEntry = {
    ...target,
    studySheet: cleanedSheet,
    updatedAt: Date.now(),
  };

  setMemoryAndLocal([updated, ...current.filter((e) => e.id !== callId)]);

  const uid = auth.currentUser?.uid;
  if (uid) {
    try {
      await setDoc(doc(db, 'users', uid, 'ai_call_history', updated.id), stripUndefined(updated));
    } catch (err) {
      console.warn('[CallHistory] Failed updating study sheet in Firestore:', err);
    }
  }
  return updated;
}

export async function deleteCallHistoryEntry(callId: string): Promise<void> {
  const current = ensureMemoryLoaded();
  setMemoryAndLocal(current.filter((e) => e.id !== callId));

  const uid = auth.currentUser?.uid;
  if (uid) {
    try {
      await deleteDoc(doc(db, 'users', uid, 'ai_call_history', callId));
    } catch (err) {
      console.warn('[CallHistory] Failed deleting from Firestore:', err);
    }
  }
}
