import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from '../../firebase';
import { getFirebaseAuthHeaders } from '../../services/authHeaders';

export type CommunityLang = 'EN' | 'CN' | 'BOTH';

export interface CommunityProfileDoc {
  uid: string;
  displayName: string;
  photoURL?: string;
  bio?: string;
  targetLang: CommunityLang;
  levelLabel: string;
  goal?: string;
  weeklyXp: number;
  streakDays: number;
  helpfulCount: number;
  decksSharedCount: number;
  badges?: string[];
  lookingForBuddy: boolean;
  hasCustomNickname?: boolean;
  updatedAt: number;
}

export interface CommunityPostDoc {
  id: string;
  postType: 'milestone' | 'correction' | 'voice_diary' | 'discussion';
  lang: CommunityLang;
  tags?: string[];
  authorUid: string;
  authorName: string;
  authorPhotoURL?: string;
  authorLevel?: string;
  title?: string;
  content: string;
  originalSentence?: string;
  scoreCard?: {
    label: string;
    score: string;
    level?: string;
  };
  scoreImageUrl?: string;
  voiceTranscript?: string;
  voiceDurationSec?: number;
  likesCount: number;
  commentsCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CommunityCommentDoc {
  id: string;
  authorUid: string;
  authorName: string;
  authorPhotoURL?: string;
  isCorrection: boolean;
  content: string;
  correctedSentence?: string;
  explanationTh?: string;
  createdAt: number;
}

export interface CommunityChatDoc {
  id: string;
  title: string;
  chatType: 'public' | 'dm' | 'group';
  isPublic: boolean;
  lang: CommunityLang;
  joinCode?: string;
  participantUids: string[];
  participantNames?: string[];
  lastMessageText?: string;
  lastMessageAt: number;
  createdByUid: string;
  createdAt: number;
  updatedAt: number;
}

export interface CommunityChatMessageDoc {
  id: string;
  senderUid: string;
  senderName: string;
  senderPhotoURL?: string;
  content: string;
  lang?: 'EN' | 'CN' | 'TH' | 'BOTH';
  inviteGroupId?: string;
  inviteGroupTitle?: string;
  inviteRoomCode?: string;
  inviteRoomMode?: string;
  inviteRoomTitle?: string;
  createdAt: number;
}

export interface CommunityFriendshipMember {
  uid: string;
  displayName: string;
  photoURL?: string;
}

export interface CommunityFriendshipDoc {
  id: string;
  memberUids: string[];
  memberProfiles: CommunityFriendshipMember[];
  requesterUid: string;
  recipientUid: string;
  status: 'pending' | 'accepted' | 'declined';
  dmChatId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CommunityDeckItem {
  word: string;
  reading?: string;
  meaningTh: string;
  example?: string;
}

export interface CommunityDeckDoc {
  id: string;
  deckType: 'flashcards' | 'study_sheet';
  lang: 'EN' | 'CN';
  level: string;
  title: string;
  description?: string;
  authorUid: string;
  authorName: string;
  items: CommunityDeckItem[];
  starsCount: number;
  clonesCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CommunitySquadMemberSummary {
  uid: string;
  name: string;
  checkedInDate?: string;
}

export interface CommunitySquadDoc {
  id: string;
  name: string;
  goal: string;
  lang: CommunityLang;
  leaderUid: string;
  leaderName: string;
  memberUids: string[];
  memberSummaries: CommunitySquadMemberSummary[];
  sharedStreak: number;
  lastSquadActiveDate: string;
  lastNudgeText?: string;
  lastNudgeAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface CommunityChallengeEntryDoc {
  id: string;
  weekKey: string;
  lang: 'EN' | 'CN';
  authorUid: string;
  authorName: string;
  content: string;
  aiScore?: number;
  aiFeedbackTh?: string;
  votesCount: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * Privacy-friendly default alias so real Google account / email names are not exposed automatically.
 */
export function getDefaultPrivacyAlias(uid: string): string {
  const shortTag = (uid || 'user').replace(/[^a-zA-Z0-9]/g, '').slice(0, 5).toUpperCase() || 'GUEST';
  return `ผู้เรียน_${shortTag}`;
}

export function getDisplayNameSafe(user: User): string {
  return getDefaultPrivacyAlias(user.uid);
}

export function getCommunityDisplayName(
  profile: CommunityProfileDoc | null | undefined,
  user: User
): string {
  const chosen = profile?.displayName?.trim();
  if (chosen) return chosen.slice(0, 100);
  return getDefaultPrivacyAlias(user.uid);
}

export function getSafePhotoUrl(photoURL?: string | null): string | undefined {
  if (!photoURL || typeof photoURL !== 'string') return undefined;
  const trimmed = photoURL.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed.slice(0, 480);
  }
  return undefined;
}

/**
 * Returns true ONLY when the text contains foreign script characters (English, Chinese, Japanese, Korean, etc.)
 * so pure Thai messages disable the "แปลเป็นไทย" button cleanly.
 */
export function canTranslateToThai(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  return /[A-Za-z\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF\u0600-\u06FF\u00C0-\u024F]/.test(
    trimmed
  );
}

export function formatRelativeTimeTh(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'เมื่อสักครู่';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} นาทีที่แล้ว`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} ชม. ที่แล้ว`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays} วันที่แล้ว`;
  return new Date(ts).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
}

export function computeCommunityBadges(profile: {
  weeklyXp: number;
  streakDays: number;
  helpfulCount: number;
  decksSharedCount: number;
}): string[] {
  const badges: string[] = [];
  if (profile.helpfulCount >= 3) badges.push('Helpful Corrector');
  if (profile.decksSharedCount >= 1) badges.push('Deck Creator');
  if (profile.streakDays >= 7) badges.push('Streak Guardian');
  if (profile.weeklyXp >= 500) badges.push('Arena Champion');
  return badges.slice(0, 8);
}

export function getLeagueTier(weeklyXp: number): {
  name: string;
  textClass: string;
} {
  if (weeklyXp >= 1500) return { name: 'Diamond League', textClass: 'text-sky-600' };
  if (weeklyXp >= 700) return { name: 'Gold League', textClass: 'text-amber-600' };
  if (weeklyXp >= 250) return { name: 'Silver League', textClass: 'text-slate-600' };
  return { name: 'Bronze League', textClass: 'text-orange-700' };
}

/**
 * Ensures the signed-in user has a public-safe community_profiles/{uid} document (Zero PII/email).
 * Uses a privacy-safe alias by default until the user chooses their custom community nickname.
 */
export async function ensureCommunityProfile(
  user: User,
  defaultLang: 'EN' | 'CN' = 'EN'
): Promise<CommunityProfileDoc | null> {
  if (!user?.uid) return null;
  try {
    const ref = doc(db, 'community_profiles', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as CommunityProfileDoc;
    }
    const photoURL = getSafePhotoUrl(user.photoURL);
    const created: CommunityProfileDoc = {
      uid: user.uid,
      displayName: getDefaultPrivacyAlias(user.uid),
      ...(photoURL ? { photoURL } : {}),
      bio: 'กำลังฝึกภาษาอย่างสม่ำเสมอ ยินดีแลกเปลี่ยนความรู้กับเพื่อนๆ ครับ',
      targetLang: defaultLang,
      levelLabel: defaultLang === 'CN' ? 'HSK 3 / กำลังพัฒนา' : 'CEFR B1 / กำลังพัฒนา',
      goal: 'สื่อสารคล่องขึ้นและจำศัพท์แม่นยำขึ้นทุกวัน',
      weeklyXp: 50,
      streakDays: 1,
      helpfulCount: 0,
      decksSharedCount: 0,
      badges: [],
      lookingForBuddy: true,
      hasCustomNickname: false,
      updatedAt: Date.now(),
    };
    await setDoc(ref, created);
    return created;
  } catch (err) {
    console.warn('[CommunityProfile] ensure failed:', err);
    return null;
  }
}

/**
 * Updates the user's community nickname across all social and multiplayer features.
 */
export async function updateCommunityNickname(
  user: User,
  rawNickname: string
): Promise<string> {
  const clean = rawNickname.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (clean.length < 2) {
    throw new Error('กรุณาตั้งชื่อแสดงผลอย่างน้อย 2 ตัวอักษรครับ');
  }
  const ref = doc(db, 'community_profiles', user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await ensureCommunityProfile(user);
  }
  await updateDoc(ref, {
    displayName: clean,
    hasCustomNickname: true,
    updatedAt: Date.now(),
  });
  return clean;
}

/**
 * Awards weekly XP and optional counter bumps to the current user's community_profiles/{uid}.
 */
export async function awardCommunityXp(
  user: User,
  delta: {
    xp?: number;
    helpfulDelta?: number;
    decksSharedDelta?: number;
    streakDelta?: number;
  }
): Promise<void> {
  if (!user?.uid) return;
  try {
    const ref = doc(db, 'community_profiles', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await ensureCommunityProfile(user);
    }
    const freshSnap = await getDoc(ref);
    if (!freshSnap.exists()) return;
    const cur = freshSnap.data() as CommunityProfileDoc;
    const nextWeeklyXp = Math.min(1000000, Math.max(0, (cur.weeklyXp || 0) + (delta.xp || 0)));
    const nextHelpful = Math.min(100000, Math.max(0, (cur.helpfulCount || 0) + (delta.helpfulDelta || 0)));
    const nextDecks = Math.min(10000, Math.max(0, (cur.decksSharedCount || 0) + (delta.decksSharedDelta || 0)));
    const nextStreak = Math.min(10000, Math.max(0, (cur.streakDays || 0) + (delta.streakDelta || 0)));

    await updateDoc(ref, {
      weeklyXp: nextWeeklyXp,
      helpfulCount: nextHelpful,
      decksSharedCount: nextDecks,
      streakDays: nextStreak,
      badges: computeCommunityBadges({
        weeklyXp: nextWeeklyXp,
        streakDays: nextStreak,
        helpfulCount: nextHelpful,
        decksSharedCount: nextDecks,
      }),
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.warn('[CommunityProfile] awardXp failed:', err);
  }
}

export async function submitCommunityReport(
  user: User,
  targetType: 'post' | 'comment' | 'chat_message' | 'deck',
  targetId: string,
  reason: string
): Promise<void> {
  const cleanReason = reason.trim().slice(0, 400);
  if (!cleanReason) {
    throw new Error('กรุณาระบุเหตุผลในการรายงานครับ');
  }
  const now = Date.now();
  const reportId = `rep_${now}_${Math.random().toString(36).slice(2, 7)}`;
  await setDoc(doc(db, 'community_reports', reportId), {
    id: reportId,
    targetType,
    targetId: targetId.slice(0, 128),
    reason: cleanReason,
    reporterUid: user.uid,
    status: 'open',
    createdAt: now,
  });
}

export async function translateCommunityTextFreeToThai(text: string): Promise<string> {
  const clean = text.trim().slice(0, 1800);
  if (!clean) return '';
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/translate/basic', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      text: clean,
      sourceLang: 'AUTO',
      targetLang: 'TH',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'ไม่สามารถแปลข้อความได้ชั่วคราว');
  }
  return String(data?.translatedText || '').trim();
}

export class CommunityAiBillingError extends Error {
  status: number;
  payload: Record<string, any>;
  constructor(message: string, status: number, payload: Record<string, any>) {
    super(message);
    this.name = 'CommunityAiBillingError';
    this.status = status;
    this.payload = payload;
  }
}

export async function callCommunityAiHelper<T = any>(payload: {
  action: 'classroom_summary';
  lang: 'EN' | 'CN';
  text?: string;
  lines?: string[];
  useByokQuota?: boolean;
  byokKey?: string | null;
  paidWithCredits?: boolean;
}): Promise<T> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch('/api/community/ai-helper', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new CommunityAiBillingError(
      data?.error || 'ไม่สามารถเรียกผู้ช่วย AI ได้ชั่วคราว',
      res.status,
      data || {}
    );
  }
  return data as T;
}

export async function callCommunityApi<T = any>(
  endpoint: string,
  body: Record<string, any>
): Promise<T> {
  const headers = await getFirebaseAuthHeaders();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'ไม่สามารถทำรายการได้ในขณะนี้');
  }
  return data as T;
}

export function getTodayDateStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getCurrentWeekKey(): string {
  const now = new Date();
  const startOfYear = new Date(now.getFullYear(), 0, 1);
  const days = Math.floor((now.getTime() - startOfYear.getTime()) / 86400000);
  const week = Math.ceil((days + startOfYear.getDay() + 1) / 7);
  return `${now.getFullYear()}-W${String(week).padStart(2, '0')}`;
}
