import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  getDueWordCount,
  getLocalReviewLogs,
  syncWordbookWithFirestore,
} from './wordbookService';
import { syncMistakesWithFirestore } from './mistakeService';
import { loadAllShadowingLogs, ShadowingDailyLog } from './shadowingService';
import { syncReadingProgressWithFirestore } from './readingService';
import { loadKaraokeHistory } from './karaokeService';
import {
  loadAllGoodnotesStates,
  loadAllRoleplayProgress,
  loadGameStageStars,
  loadMockTestResultsHistory,
  loadVocabTestResultsHistory,
} from './userPersistence';
import { ReadingProgressEntry } from '../types/reading';
import { WordbookDailyReviewLog } from '../types/wordbook';

export type StudyPlanLang = 'EN' | 'CN';

export type StudyGoalId =
  | 'en_ielts'
  | 'en_toeic'
  | 'en_conversation'
  | 'en_foundation'
  | 'cn_hsk'
  | 'cn_conversation'
  | 'cn_foundation'
  | 'cn_immersion';

export type StudyDurationWeeks = 4 | 8 | 12;
export type StudyPaceMinutes = 15 | 30 | 45 | 60;
export type StudyStyleId = 'balanced' | 'vocab_exam' | 'listen_speak';

export type MissionId =
  | 'srs_review'
  | 'mistake_drill'
  | 'vocab_flashcard'
  | 'vocab_writing'
  | 'reading_lab'
  | 'shadowing_speak'
  | 'roleplay_call'
  | 'karaoke_listen'
  | 'vocab_exam'
  | 'mock_test'
  | 'vocab_games'
  | 'grammar_lessons';

/**
 * Study Plan v2 Document Schema (16 top-level keys; safely within Firestore's <= 40 keys rule)
 */
export interface StudyPlanV2 {
  schemaVersion: 2;
  lang: StudyPlanLang;
  goalId: StudyGoalId;
  goalTitleTh: string;
  currentLevel: string;
  targetLevel: string;
  durationWeeks: StudyDurationWeeks;
  dailyMinutes: StudyPaceMinutes;
  styleId: StudyStyleId;
  startedDateKey: string; // YYYY-MM-DD (local date)
  manualChecksByDate: Record<string, string[]>; // capped to last 35 days
  completedDateKeys: string[]; // capped to last 90 dates
  streakCount: number;
  longestStreak: number;
  createdAt: number;
  updatedAt: number;
}

export interface LoadStudyPlanResult {
  plan: StudyPlanV2 | null;
  hasLegacyPlan: boolean;
}

export interface TodayActivitySnapshot {
  lang: StudyPlanLang;
  dateKey: string;
  srsTotalWords: number;
  srsDueToday: number;
  srsReviewedToday: number;
  mistakesActive: number;
  mistakesPracticedToday: number;
  flashcardSessionsToday: number;
  readingSessionsToday: number;
  shadowingCountToday: number;
  karaokePlaysToday: number;
  roleplaySessionsToday: number;
  vocabExamsToday: number;
  mockExamsToday: number;
  vocabGamesToday: number;
  realStreakDays: number;
  realLongestStreakDays: number;
}

export interface DailyMissionItem {
  id: MissionId;
  titleTh: string;
  subtitleTh: string;
  minutes: number;
  targetTab: string;
  ctaLabelTh: string;
  autoCompleted: boolean;
  autoReasonTh?: string;
  manualCompleted: boolean;
  isCompleted: boolean;
  priorityWeight: number;
}

export interface CoachRecommendation {
  headlineTh: string;
  detailTh: string;
  ctaLabelTh: string;
  targetTab?: string;
  missionId?: MissionId;
  allDoneToday: boolean;
}

export interface RoadmapWeekItem {
  weekNumber: number;
  titleTh: string;
  focusTh: string;
  checkpointTh: string;
  targetTab: string;
  status: 'completed' | 'current' | 'upcoming';
}

export interface RoadmapPhaseItem {
  phaseIndex: 1 | 2 | 3;
  titleTh: string;
  subtitleTh: string;
  weekRangeLabel: string;
  status: 'completed' | 'current' | 'upcoming';
  weeks: RoadmapWeekItem[];
}

export interface GoalOptionConfig {
  id: StudyGoalId;
  lang: StudyPlanLang;
  titleTh: string;
  shortTitleTh: string;
  descriptionTh: string;
  recommended?: boolean;
  levelOptions: string[];
  defaultCurrent: string;
  defaultTarget: string;
  examTab: string;
}

export const GOAL_OPTIONS: Record<StudyPlanLang, GoalOptionConfig[]> = {
  EN: [
    {
      id: 'en_ielts',
      lang: 'EN',
      titleTh: 'เตรียมสอบ IELTS ให้ได้คะแนนตามเป้า',
      shortTitleTh: 'เตรียมสอบ IELTS',
      descriptionTh: 'เน้นคลังศัพท์วิชาการ การอ่านจับใจความ พูดโต้ตอบ และทำข้อสอบจำลองจับเวลา',
      recommended: true,
      levelOptions: ['Band 4.5', 'Band 5.0', 'Band 5.5', 'Band 6.0', 'Band 6.5', 'Band 7.0', 'Band 7.5+'],
      defaultCurrent: 'Band 5.5',
      defaultTarget: 'Band 6.5',
      examTab: 'mocktests',
    },
    {
      id: 'en_toeic',
      lang: 'EN',
      titleTh: 'อัปคะแนน TOEIC สำหรับสมัครงานและเลื่อนตำแหน่ง',
      shortTitleTh: 'เตรียมสอบ TOEIC',
      descriptionTh: 'โฟกัสคำศัพท์ธุรกิจ ความเร็วในการอ่านและฟัง พร้อมจำลองสอบ TOEIC',
      levelOptions: ['350', '450', '550', '650', '750', '850+'],
      defaultCurrent: '450',
      defaultTarget: '750',
      examTab: 'mocktests',
    },
    {
      id: 'en_conversation',
      lang: 'EN',
      titleTh: 'สื่อสารทำงานและชีวิตจริงอย่างมั่นใจ',
      shortTitleTh: 'สื่อสารชีวิตจริง',
      descriptionTh: 'ฝึกฟัง-พูดโต้ตอบ Roleplay เงาเสียงออกเสียงชัด และคลังประโยคใช้บ่อย',
      levelOptions: ['A1', 'A2', 'B1', 'B2', 'C1'],
      defaultCurrent: 'A2',
      defaultTarget: 'B2',
      examTab: 'call',
    },
    {
      id: 'en_foundation',
      lang: 'EN',
      titleTh: 'ปูพื้นฐานคำศัพท์และไวยากรณ์ใหม่ทั้งหมด',
      shortTitleTh: 'ปูพื้นฐานใหม่',
      descriptionTh: 'ค่อยๆ สะสมคำศัพท์หลัก CEFR ผ่านแฟลชการ์ด บทความสั้น และเกมทบทวนไม่กดดัน',
      levelOptions: ['เริ่มต้นใหม่', 'A1', 'A2', 'B1', 'B2'],
      defaultCurrent: 'เริ่มต้นใหม่',
      defaultTarget: 'B1',
      examTab: 'vocab_exam',
    },
  ],
  CN: [
    {
      id: 'cn_hsk',
      lang: 'CN',
      titleTh: 'สอบผ่าน HSK ตามระดับที่ตั้งใจไว้',
      shortTitleTh: 'เตรียมสอบ HSK',
      descriptionTh: 'เก็บศัพท์ HSK ครบตามเกณฑ์ คัดอักษรจีน ทบทวน SRS และจำลองสอบจริง',
      recommended: true,
      levelOptions: ['เริ่มต้นใหม่', 'HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5', 'HSK 6'],
      defaultCurrent: 'HSK 1',
      defaultTarget: 'HSK 3',
      examTab: 'mocktests',
    },
    {
      id: 'cn_conversation',
      lang: 'CN',
      titleTh: 'พูด-ฟังภาษาจีนเพื่อท่องเที่ยวและทำงาน',
      shortTitleTh: 'สื่อสารและท่องเที่ยว',
      descriptionTh: 'เน้นออกเสียงวรรณยุกต์ให้เป๊ะ ฝึกเงาเสียง และคุยโต้ตอบสถานการณ์จริง',
      levelOptions: ['เริ่มต้นใหม่', 'HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5'],
      defaultCurrent: 'เริ่มต้นใหม่',
      defaultTarget: 'HSK 3',
      examTab: 'call',
    },
    {
      id: 'cn_foundation',
      lang: 'CN',
      titleTh: 'ปูพื้นฐานพินอิน อักษรจีน และคำศัพท์หลัก',
      shortTitleTh: 'ปูพื้นฐานอักษรจีน',
      descriptionTh: 'เริ่มจากพินอิน ฝึกคัดลำดับขีด ท่องแฟลชการ์ด และเล่นเกมจำศัพท์สนุกๆ',
      levelOptions: ['เริ่มต้นใหม่', 'HSK 1', 'HSK 2', 'HSK 3', 'HSK 4'],
      defaultCurrent: 'เริ่มต้นใหม่',
      defaultTarget: 'HSK 2',
      examTab: 'vocab',
    },
    {
      id: 'cn_immersion',
      lang: 'CN',
      titleTh: 'เรียนจีนเพลินๆ ผ่านการอ่าน ฟัง และคาราโอเกะ',
      shortTitleTh: 'อ่าน-ฟัง-ร้องเพลง',
      descriptionTh: 'ซึมซับภาษาธรรมชาติจากเรื่องสั้นแบ่งระดับ เพลงคาราโอเกะ และสมุดศัพท์ส่วนตัว',
      levelOptions: ['HSK 1', 'HSK 2', 'HSK 3', 'HSK 4', 'HSK 5', 'HSK 6'],
      defaultCurrent: 'HSK 2',
      defaultTarget: 'HSK 4',
      examTab: 'karaoke',
    },
  ],
};

export const DURATION_OPTIONS: {
  weeks: StudyDurationWeeks;
  labelTh: string;
  tagTh: string;
  descTh: string;
}[] = [
  {
    weeks: 4,
    labelTh: '4 สัปดาห์',
    tagTh: 'เร่งด่วน',
    descTh: 'โฟกัสเข้มข้น เหมาะกับมีกำหนดสอบหรือใช้งานใกล้ถึง',
  },
  {
    weeks: 8,
    labelTh: '8 สัปดาห์',
    tagTh: 'แนะนำ • สมดุล',
    descTh: 'จังหวะกำลังดี เห็นพัฒนาการชัดโดยไม่เหนื่อยเกินไป',
  },
  {
    weeks: 12,
    labelTh: '12 สัปดาห์',
    tagTh: 'มั่นคงระยะยาว',
    descTh: 'ปูรากฐานแน่น เก็บคลังศัพท์และทักษะครบทุกมิติ',
  },
];

export const PACE_OPTIONS: {
  minutes: StudyPaceMinutes;
  labelTh: string;
  tagTh: string;
  missionCountLabel: string;
}[] = [
  { minutes: 15, labelTh: '15 นาที / วัน', tagTh: 'สบายๆ', missionCountLabel: '3 ภารกิจสั้น' },
  { minutes: 30, labelTh: '30 นาที / วัน', tagTh: 'แนะนำ • มาตรฐาน', missionCountLabel: '4 ภารกิจสมดุล' },
  { minutes: 45, labelTh: '45 นาที / วัน', tagTh: 'เร่งรัด', missionCountLabel: '4 ภารกิจเจาะลึก' },
  { minutes: 60, labelTh: '60 นาที / วัน', tagTh: 'เข้มข้น', missionCountLabel: '5 ภารกิจครบเครื่อง' },
];

export const STYLE_OPTIONS: {
  id: StudyStyleId;
  labelTh: string;
  descTh: string;
}[] = [
  {
    id: 'balanced',
    labelTh: 'ผสมผสานทุกทักษะ',
    descTh: 'สลับคำศัพท์ อ่าน ฟัง และพูดครบทุกด้านในแต่ละวัน',
  },
  {
    id: 'vocab_exam',
    labelTh: 'เน้นคำศัพท์และข้อสอบ',
    descTh: 'เพิ่มน้ำหนักคลังศัพท์ SRS สมุดคำผิด สอบศัพท์ และจำลองสอบ',
  },
  {
    id: 'listen_speak',
    labelTh: 'เน้นฟัง-พูดใช้งานจริง',
    descTh: 'เน้นฝึกเงาเสียง สนทนา Roleplay อ่านออกเสียง และคาราโอเกะ',
  },
];

const LOCAL_STORAGE_PREFIX = 'polyglot_study_plan_v2_';

export function getLocalDateKey(ts: number = Date.now()): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKeyUTC(dateKey: string): number {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function addDaysToDateKey(baseDateKey: string, deltaDays: number): string {
  const utc = parseDateKeyUTC(baseDateKey) + deltaDays * 86400000;
  const d = new Date(utc);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getPlanElapsedInfo(plan: StudyPlanV2, todayKey: string = getLocalDateKey()): {
  dayNumber: number;
  totalDays: number;
  weekNumber: number;
  totalWeeks: StudyDurationWeeks;
  timelinePct: number;
  dayOfWeekIndex: number; // 1..7 within the plan week
} {
  const startUtc = parseDateKeyUTC(plan.startedDateKey);
  const todayUtc = parseDateKeyUTC(todayKey);
  const diffDays = Math.max(0, Math.floor((todayUtc - startUtc) / 86400000));
  const totalDays = plan.durationWeeks * 7;
  const dayNumber = Math.min(totalDays, diffDays + 1);
  const weekNumber = Math.min(plan.durationWeeks, Math.floor(diffDays / 7) + 1);
  const timelinePct = Math.min(100, Math.round((dayNumber / totalDays) * 100));
  const dayOfWeekIndex = (diffDays % 7) + 1;
  return {
    dayNumber,
    totalDays,
    weekNumber,
    totalWeeks: plan.durationWeeks,
    timelinePct,
    dayOfWeekIndex,
  };
}

function isValidV2Object(raw: any, expectedLang: StudyPlanLang): raw is StudyPlanV2 {
  return (
    raw &&
    typeof raw === 'object' &&
    raw.schemaVersion === 2 &&
    raw.lang === expectedLang &&
    typeof raw.goalId === 'string' &&
    typeof raw.startedDateKey === 'string' &&
    typeof raw.durationWeeks === 'number' &&
    typeof raw.dailyMinutes === 'number'
  );
}

function prunePlanForStorage(plan: StudyPlanV2): StudyPlanV2 {
  // Cap manualChecksByDate to most recent 35 dates
  const entries = Object.entries(plan.manualChecksByDate || {})
    .filter(([k, v]) => typeof k === 'string' && Array.isArray(v))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-35);
  const manualChecksByDate: Record<string, string[]> = {};
  for (const [k, v] of entries) {
    manualChecksByDate[k] = Array.from(new Set(v.map(String))).slice(0, 12);
  }

  // Cap completedDateKeys to most recent 90 unique sorted dates
  const completedDateKeys = Array.from(new Set((plan.completedDateKeys || []).map(String)))
    .sort()
    .slice(-90);

  return {
    schemaVersion: 2,
    lang: plan.lang,
    goalId: plan.goalId,
    goalTitleTh: plan.goalTitleTh,
    currentLevel: plan.currentLevel,
    targetLevel: plan.targetLevel,
    durationWeeks: plan.durationWeeks,
    dailyMinutes: plan.dailyMinutes,
    styleId: plan.styleId,
    startedDateKey: plan.startedDateKey,
    manualChecksByDate,
    completedDateKeys,
    streakCount: Math.max(0, Math.floor(plan.streakCount || 0)),
    longestStreak: Math.max(0, Math.floor(plan.longestStreak || 0)),
    createdAt: plan.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

function saveLocalPlan(plan: StudyPlanV2): void {
  try {
    localStorage.setItem(`${LOCAL_STORAGE_PREFIX}${plan.lang}`, JSON.stringify(plan));
  } catch {
    // Ignore storage quota errors
  }
}

function loadLocalPlan(lang: StudyPlanLang): StudyPlanV2 | null {
  try {
    const raw = localStorage.getItem(`${LOCAL_STORAGE_PREFIX}${lang}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidV2Object(parsed, lang) ? parsed : null;
  } catch {
    return null;
  }
}

function removeLocalPlan(lang: StudyPlanLang): void {
  try {
    localStorage.removeItem(`${LOCAL_STORAGE_PREFIX}${lang}`);
  } catch {
    // Ignore
  }
}

export function createStudyPlanV2(params: {
  lang: StudyPlanLang;
  goalId: StudyGoalId;
  currentLevel: string;
  targetLevel: string;
  durationWeeks: StudyDurationWeeks;
  dailyMinutes: StudyPaceMinutes;
  styleId: StudyStyleId;
}): StudyPlanV2 {
  const goalCfg =
    GOAL_OPTIONS[params.lang].find((g) => g.id === params.goalId) || GOAL_OPTIONS[params.lang][0];
  const now = Date.now();
  return prunePlanForStorage({
    schemaVersion: 2,
    lang: params.lang,
    goalId: goalCfg.id,
    goalTitleTh: goalCfg.shortTitleTh,
    currentLevel: params.currentLevel || goalCfg.defaultCurrent,
    targetLevel: params.targetLevel || goalCfg.defaultTarget,
    durationWeeks: params.durationWeeks,
    dailyMinutes: params.dailyMinutes,
    styleId: params.styleId,
    startedDateKey: getLocalDateKey(now),
    manualChecksByDate: {},
    completedDateKeys: [],
    streakCount: 0,
    longestStreak: 0,
    createdAt: now,
    updatedAt: now,
  });
}

export async function loadStudyPlanV2(lang: StudyPlanLang): Promise<LoadStudyPlanResult> {
  const localPlan = loadLocalPlan(lang);
  const user = auth.currentUser;

  if (!user || !db) {
    return { plan: localPlan, hasLegacyPlan: false };
  }

  try {
    const ref = doc(db, 'users', user.uid, 'studyPlans', lang);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      if (isValidV2Object(data, lang)) {
        saveLocalPlan(data);
        return { plan: data, hasLegacyPlan: false };
      }
      // Legacy v1 document detected — gracefully prompt user to create v2 plan
      return { plan: localPlan, hasLegacyPlan: !localPlan };
    }
  } catch (err) {
    console.warn('[studyPlanService] Failed to load Firestore study plan, using local fallback:', err);
  }

  return { plan: localPlan, hasLegacyPlan: false };
}

export async function saveStudyPlanV2(plan: StudyPlanV2): Promise<StudyPlanV2> {
  const clean = prunePlanForStorage(plan);
  saveLocalPlan(clean);

  const user = auth.currentUser;
  if (user && db) {
    try {
      const ref = doc(db, 'users', user.uid, 'studyPlans', clean.lang);
      await setDoc(ref, clean);
    } catch (err) {
      console.error('[studyPlanService] Failed to save study plan to Firestore:', err);
    }
  }
  return clean;
}

export async function deleteStudyPlanV2(lang: StudyPlanLang): Promise<void> {
  removeLocalPlan(lang);
  const user = auth.currentUser;
  if (user && db) {
    try {
      const ref = doc(db, 'users', user.uid, 'studyPlans', lang);
      await deleteDoc(ref);
    } catch (err) {
      console.error('[studyPlanService] Failed to delete study plan from Firestore:', err);
    }
  }
}

export function computeStreakFromDates(dateKeys: Iterable<string>, todayKey: string): {
  currentStreak: number;
  longestStreak: number;
} {
  const set = new Set<string>(dateKeys);
  const yesterdayKey = addDaysToDateKey(todayKey, -1);

  let currentStreak = 0;
  let cursor: string | null = null;
  if (set.has(todayKey)) {
    cursor = todayKey;
  } else if (set.has(yesterdayKey)) {
    cursor = yesterdayKey;
  }

  if (cursor) {
    for (let i = 0; i < 365; i++) {
      const k = addDaysToDateKey(cursor, -i);
      if (set.has(k)) {
        currentStreak += 1;
      } else {
        break;
      }
    }
  }

  const sorted = Array.from(set).sort();
  let longestStreak = currentStreak;
  let running = 0;
  let prevUtc: number | null = null;

  for (const k of sorted) {
    const utc = parseDateKeyUTC(k);
    if (prevUtc !== null && utc - prevUtc === 86400000) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevUtc = utc;
  }

  return { currentStreak, longestStreak };
}

async function loadWordbookReviewLogsForLang(lang: StudyPlanLang): Promise<WordbookDailyReviewLog[]> {
  const map = new Map<string, WordbookDailyReviewLog>();
  for (const log of getLocalReviewLogs(lang)) {
    map.set(log.dateKey, log);
  }
  const user = auth.currentUser;
  if (user && db) {
    try {
      const snap = await getDocs(collection(db, 'users', user.uid, 'wordbook_review_logs'));
      snap.forEach((docSnap) => {
        const data = docSnap.data() as WordbookDailyReviewLog;
        if (data && data.lang === lang && data.dateKey) {
          const prev = map.get(data.dateKey);
          if (!prev || data.reviewedCount > prev.reviewedCount) {
            map.set(data.dateKey, data);
          }
        }
      });
    } catch {
      // Fallback to local logs
    }
  }
  return Array.from(map.values());
}

/**
 * Reads 100% real user activity across Polyglot AI Tutor for auto-completing today's missions
 * and computing authentic streaks. Never throws.
 */
export async function loadTodayActivitySnapshot(
  lang: StudyPlanLang
): Promise<TodayActivitySnapshot> {
  const now = Date.now();
  const todayKey = getLocalDateKey(now);

  const [
    allWordbook,
    reviewLogs,
    allMistakes,
    goodnotesStates,
    readingProgressMap,
    shadowingLogs,
    karaokeHistory,
    roleplayMap,
    vocabExams,
    mockExams,
    gameStarsMap,
  ] = await Promise.all([
    syncWordbookWithFirestore().catch(() => []),
    loadWordbookReviewLogsForLang(lang).catch(() => []),
    syncMistakesWithFirestore().catch(() => []),
    loadAllGoodnotesStates(lang).catch(() => []),
    syncReadingProgressWithFirestore().catch((): Record<string, ReadingProgressEntry> => ({})),
    loadAllShadowingLogs(lang).catch((): ShadowingDailyLog[] => []),
    loadKaraokeHistory().catch(() => []),
    loadAllRoleplayProgress(lang).catch(() => ({})),
    loadVocabTestResultsHistory().catch(() => []),
    loadMockTestResultsHistory().catch(() => []),
    loadGameStageStars().catch(() => ({})),
  ]);

  const activeDates = new Set<string>();
  const markTs = (ts?: number) => {
    if (ts && Number.isFinite(ts) && ts > 0) {
      activeDates.add(getLocalDateKey(ts));
    }
  };

  // Wordbook SRS
  const langWordbook = allWordbook.filter((w) => w.lang === lang);
  const srsTotalWords = langWordbook.length;
  const srsDueToday = getDueWordCount(lang, now);
  let srsReviewedToday = 0;
  for (const log of reviewLogs) {
    if (log.dateKey && log.reviewedCount > 0) {
      activeDates.add(log.dateKey);
      if (log.dateKey === todayKey) {
        srsReviewedToday = Math.max(srsReviewedToday, log.reviewedCount);
      }
    }
  }
  for (const w of langWordbook) {
    if (w.lastReviewedAt) markTs(w.lastReviewedAt);
  }

  // Smart Mistake Notebook
  const langMistakes = allMistakes.filter((m) => m.lang === lang);
  const mistakesActive = langMistakes.filter((m) => m.status !== 'mastered').length;
  let mistakesPracticedToday = 0;
  for (const mk of langMistakes) {
    if (mk.lastPracticedAt) {
      markTs(mk.lastPracticedAt);
      if (getLocalDateKey(mk.lastPracticedAt) === todayKey) {
        mistakesPracticedToday += 1;
      }
    }
  }

  // Flashcards / GoodNotes
  let flashcardSessionsToday = 0;
  for (const g of goodnotesStates) {
    if (g.updatedAt) {
      markTs(g.updatedAt);
      if (getLocalDateKey(g.updatedAt) === todayKey) {
        flashcardSessionsToday += 1;
      }
    }
  }

  // Graded Reading
  let readingSessionsToday = 0;
  for (const rd of Object.values(readingProgressMap)) {
    if (rd.lang !== lang) continue;
    if (rd.lastReadAt) {
      markTs(rd.lastReadAt);
      if (getLocalDateKey(rd.lastReadAt) === todayKey) {
        readingSessionsToday += 1;
      }
    }
  }

  // Sentence Shadowing
  let shadowingCountToday = 0;
  for (const sl of shadowingLogs) {
    if (sl.dateKey && (sl.practiceCount || 0) > 0) {
      activeDates.add(sl.dateKey);
      if (sl.dateKey === todayKey) {
        shadowingCountToday += sl.practiceCount || 0;
      }
    }
  }

  // Karaoke
  const targetKaraokeLang = lang === 'CN' ? 'zh' : 'en';
  let karaokePlaysToday = 0;
  for (const k of karaokeHistory) {
    if (k.language !== targetKaraokeLang) continue;
    if (k.lastPlayedAt) {
      markTs(k.lastPlayedAt);
      if (getLocalDateKey(k.lastPlayedAt) === todayKey) {
        karaokePlaysToday += 1;
      }
    }
  }

  // Real-Life Roleplay
  let roleplaySessionsToday = 0;
  for (const rp of Object.values(roleplayMap)) {
    if (rp.lastPlayedAt) {
      markTs(rp.lastPlayedAt);
      if (getLocalDateKey(rp.lastPlayedAt) === todayKey) {
        roleplaySessionsToday += 1;
      }
    }
  }

  // Vocab Exams
  let vocabExamsToday = 0;
  for (const v of vocabExams) {
    const isMatch = lang === 'CN' ? v.lang === 'CN' : v.lang !== 'CN';
    if (!isMatch) continue;
    if (v.createdAt) {
      markTs(v.createdAt);
      if (getLocalDateKey(v.createdAt) === todayKey) {
        vocabExamsToday += 1;
      }
    }
  }

  // Mock Tests
  let mockExamsToday = 0;
  for (const m of mockExams) {
    const isMatch = lang === 'CN' ? m.lang === 'CN' : m.lang !== 'CN';
    if (!isMatch) continue;
    if (m.createdAt) {
      markTs(m.createdAt);
      if (getLocalDateKey(m.createdAt) === todayKey) {
        mockExamsToday += 1;
      }
    }
  }

  // Vocab Games
  let vocabGamesToday = 0;
  for (const gs of Object.values(gameStarsMap)) {
    const isCnGame = (gs.subLevel || '').toUpperCase().includes('HSK');
    if (lang === 'CN' ? !isCnGame : isCnGame) continue;
    if (gs.updatedAt) {
      markTs(gs.updatedAt);
      if (getLocalDateKey(gs.updatedAt) === todayKey) {
        vocabGamesToday += 1;
      }
    }
  }

  const { currentStreak, longestStreak } = computeStreakFromDates(activeDates, todayKey);

  return {
    lang,
    dateKey: todayKey,
    srsTotalWords,
    srsDueToday,
    srsReviewedToday,
    mistakesActive,
    mistakesPracticedToday,
    flashcardSessionsToday,
    readingSessionsToday,
    shadowingCountToday,
    karaokePlaysToday,
    roleplaySessionsToday,
    vocabExamsToday,
    mockExamsToday,
    vocabGamesToday,
    realStreakDays: currentStreak,
    realLongestStreakDays: longestStreak,
  };
}

function resolveAutoStatus(
  id: MissionId,
  activity: TodayActivitySnapshot
): { autoCompleted: boolean; autoReasonTh?: string } {
  switch (id) {
    case 'srs_review':
      if (activity.srsReviewedToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ทบทวน SRS แล้ว ${activity.srsReviewedToday} คำ)`,
        };
      }
      return { autoCompleted: false };

    case 'mistake_drill':
      if (activity.mistakesPracticedToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ซ้อมแก้จุดผิดแล้ว ${activity.mistakesPracticedToday} ข้อ)`,
        };
      }
      return { autoCompleted: false };

    case 'vocab_flashcard':
      if (activity.flashcardSessionsToday > 0 || activity.srsReviewedToday >= 5) {
        return {
          autoCompleted: true,
          autoReasonTh:
            activity.flashcardSessionsToday > 0
              ? 'ทำสำเร็จอัตโนมัติจากการฝึกแฟลชการ์ดวันนี้'
              : `ทำสำเร็จอัตโนมัติจากการทบทวนศัพท์วันนี้ (${activity.srsReviewedToday} คำ)`,
        };
      }
      return { autoCompleted: false };

    case 'reading_lab':
      if (activity.readingSessionsToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (อ่านบทความแล้ว ${activity.readingSessionsToday} เรื่อง)`,
        };
      }
      return { autoCompleted: false };

    case 'shadowing_speak':
      if (activity.shadowingCountToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ฝึกเงาเสียงแล้ว ${activity.shadowingCountToday} ประโยค)`,
        };
      }
      return { autoCompleted: false };

    case 'roleplay_call':
      if (activity.roleplaySessionsToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการฝึกสื่อสารวันนี้ (${activity.roleplaySessionsToday} ด่าน)`,
        };
      }
      return { autoCompleted: false };

    case 'karaoke_listen':
      if (activity.karaokePlaysToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ฝึกคาราโอเกะแล้ว ${activity.karaokePlaysToday} เพลง)`,
        };
      }
      return { autoCompleted: false };

    case 'vocab_exam':
      if (activity.vocabExamsToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ส่งข้อสอบศัพท์แล้ว ${activity.vocabExamsToday} ชุด)`,
        };
      }
      return { autoCompleted: false };

    case 'mock_test':
      if (activity.mockExamsToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: `ทำสำเร็จอัตโนมัติจากการเรียนวันนี้ (ทำข้อสอบจำลองแล้ว ${activity.mockExamsToday} ชุด)`,
        };
      }
      return { autoCompleted: false };

    case 'vocab_games':
      if (activity.vocabGamesToday > 0) {
        return {
          autoCompleted: true,
          autoReasonTh: 'ทำสำเร็จอัตโนมัติจากการเล่นเกมคำศัพท์วันนี้',
        };
      }
      return { autoCompleted: false };

    default:
      return { autoCompleted: false };
  }
}

/**
 * Generates 3–5 concrete, time-boxed daily missions tailored to goal, level, daily budget,
 * learning style, current roadmap phase, and real-time SRS/Mistake queues.
 */
export function generateDailyMissions(
  plan: StudyPlanV2,
  activity: TodayActivitySnapshot,
  todayKey: string = getLocalDateKey()
): DailyMissionItem[] {
  const elapsed = getPlanElapsedInfo(plan, todayKey);
  const manualList = new Set(plan.manualChecksByDate?.[todayKey] || []);
  const isCheckpointDay = elapsed.dayOfWeekIndex === 6 || elapsed.dayOfWeekIndex === 7;
  const isFinalPhase = elapsed.weekNumber > Math.ceil((plan.durationWeeks * 2) / 3);
  const isCn = plan.lang === 'CN';
  const targetCount = plan.dailyMinutes === 15 ? 3 : plan.dailyMinutes === 60 ? 5 : 4;

  // Build ordered candidate pool based on real queues + goal + style
  const selectedIds: MissionId[] = [];
  const pushUnique = (id: MissionId) => {
    if (!selectedIds.includes(id)) selectedIds.push(id);
  };

  // Slot 1: Memory retention anchor (SRS if user has words, else Flashcards)
  if (activity.srsDueToday > 0 || activity.srsTotalWords > 0) {
    pushUnique('srs_review');
  } else {
    pushUnique('vocab_flashcard');
  }

  // Slot 2: If active mistakes exist, prioritize fixing them early
  if (activity.mistakesActive > 0) {
    pushUnique('mistake_drill');
  }

  // Goal & style driven core slots
  if (plan.styleId === 'listen_speak' || plan.goalId === 'en_conversation' || plan.goalId === 'cn_conversation') {
    pushUnique('shadowing_speak');
    pushUnique('roleplay_call');
    pushUnique(plan.goalId === 'cn_immersion' ? 'karaoke_listen' : 'reading_lab');
    pushUnique('vocab_flashcard');
  } else if (plan.goalId === 'cn_immersion') {
    pushUnique('reading_lab');
    pushUnique('karaoke_listen');
    pushUnique('shadowing_speak');
    pushUnique('vocab_games');
  } else if (
    plan.styleId === 'vocab_exam' ||
    plan.goalId === 'en_ielts' ||
    plan.goalId === 'en_toeic' ||
    plan.goalId === 'cn_hsk'
  ) {
    pushUnique('vocab_flashcard');
    if (isCheckpointDay || isFinalPhase) {
      pushUnique('mock_test');
    } else {
      pushUnique('reading_lab');
    }
    pushUnique('vocab_exam');
    pushUnique(isCn ? 'vocab_writing' : 'shadowing_speak');
  } else {
    // Foundation or balanced
    pushUnique('vocab_flashcard');
    if (isCn && plan.goalId === 'cn_foundation') {
      pushUnique('vocab_writing');
    }
    pushUnique('reading_lab');
    pushUnique('shadowing_speak');
    pushUnique(isCheckpointDay ? 'vocab_exam' : 'vocab_games');
  }

  // Ensure enough missions for 60-min plans
  const fallbackPool: MissionId[] = isCn
    ? ['vocab_flashcard', 'reading_lab', 'shadowing_speak', 'vocab_writing', 'vocab_exam', 'karaoke_listen', 'roleplay_call']
    : ['vocab_flashcard', 'reading_lab', 'shadowing_speak', 'vocab_exam', 'roleplay_call', 'vocab_games', 'mock_test'];
  for (const id of fallbackPool) {
    if (selectedIds.length >= targetCount) break;
    pushUnique(id);
  }

  const chosen = selectedIds.slice(0, targetCount);

  // Distribute dailyMinutes proportionally cleanly in 5-minute blocks
  const minuteAllocations = distributeMinutes(plan.dailyMinutes, chosen.length);

  return chosen.map((id, idx) => {
    const minutes = minuteAllocations[idx];
    const meta = buildMissionCopy(id, plan, activity, minutes, isCheckpointDay);
    const { autoCompleted, autoReasonTh } = resolveAutoStatus(id, activity);
    const manualCompleted = manualList.has(id);
    return {
      id,
      titleTh: meta.titleTh,
      subtitleTh: meta.subtitleTh,
      minutes,
      targetTab: meta.targetTab,
      ctaLabelTh: meta.ctaLabelTh,
      autoCompleted,
      autoReasonTh,
      manualCompleted,
      isCompleted: autoCompleted || manualCompleted,
      priorityWeight: meta.priorityWeight,
    };
  });
}

function distributeMinutes(totalMinutes: StudyPaceMinutes, count: number): number[] {
  if (totalMinutes === 15) return [5, 5, 5].slice(0, count);
  if (totalMinutes === 30) return [10, 5, 10, 5].slice(0, count);
  if (totalMinutes === 45) return [10, 10, 15, 10].slice(0, count);
  return [10, 10, 15, 15, 10].slice(0, count);
}

function buildMissionCopy(
  id: MissionId,
  plan: StudyPlanV2,
  activity: TodayActivitySnapshot,
  minutes: number,
  isCheckpointDay: boolean
): {
  titleTh: string;
  subtitleTh: string;
  targetTab: string;
  ctaLabelTh: string;
  priorityWeight: number;
} {
  const isCn = plan.lang === 'CN';
  const levelLabel = plan.targetLevel;

  switch (id) {
    case 'srs_review':
      return {
        titleTh:
          activity.srsDueToday > 0
            ? `ทบทวนคลังศัพท์ SRS (${activity.srsDueToday} คำครบกำหนดวันนี้)`
            : 'ทบทวนคำศัพท์ในสมุดเรียน SRS ประจำวัน',
        subtitleTh:
          activity.srsDueToday > 0
            ? 'เคลียร์บัตรคำที่ใกล้ลืมก่อน เพื่อให้จำแม่นในระยะยาว'
            : `รักษาความจำคำศัพท์สะสม ${activity.srsTotalWords} คำ หรือเพิ่มคำใหม่เข้าสมุด`,
        targetTab: 'study_hub',
        ctaLabelTh: 'เปิดสมุด SRS',
        priorityWeight: activity.srsDueToday > 0 ? 100 : 80,
      };

    case 'mistake_drill':
      return {
        titleTh: `เคลียร์จุดอ่อนในสมุดคำผิด (${activity.mistakesActive} ข้อค้างอยู่)`,
        subtitleTh: 'ซ้อมแก้ข้อที่เคยตอบผิดซ้ำๆ จนขึ้นสถานะจำได้แม่นยำ',
        targetTab: 'study_hub',
        ctaLabelTh: 'แก้จุดผิดเลย',
        priorityWeight: 95,
      };

    case 'vocab_flashcard': {
      const targetWords = minutes >= 15 ? 20 : minutes >= 10 ? 12 : 8;
      return {
        titleTh: `ท่องแฟลชการ์ดสะสมศัพท์ใหม่ ${targetWords} คำ (${levelLabel})`,
        subtitleTh: isCn
          ? 'ฝึกจำตัวอักษรจีน พินอิน และคำแปล พร้อมกดเก็บคำที่ยังจำไม่ได้ลงสมุด SRS'
          : 'พลิกการ์ดฝึกจำคำศัพท์และเสียงอ่าน พร้อมคัดคำที่ไม่คล่องเก็บลงสมุด SRS',
        targetTab: 'flashcards',
        ctaLabelTh: 'เปิดแฟลชการ์ด',
        priorityWeight: 85,
      };
    }

    case 'vocab_writing':
      return {
        titleTh: isCn ? `ฝึกคัดลำดับขีดอักษรจีน (${levelLabel})` : `ฝึกเขียนสะกดคำศัพท์หลัก (${levelLabel})`,
        subtitleTh: isCn
          ? 'คัดตัวอักษรจีนให้ถูกหลักลำดับขีด ช่วยจำรูปอักษรได้เร็วขึ้นมาก'
          : 'ฝึกเขียนและสะกดคำให้แม่นยำ ลดการสะกดผิดในข้อสอบจริง',
        targetTab: 'vocab',
        ctaLabelTh: 'ไปคัดศัพท์',
        priorityWeight: 72,
      };

    case 'reading_lab':
      return {
        titleTh: 'อ่านเรื่องสั้นแบ่งระดับ (Graded Reading) 1 เรื่อง',
        subtitleTh: 'ฝึกอ่านจับใจความในบริบทจริง แตะดูคำแปลเฉพาะคำที่ไม่รู้แล้วทำควิซท้ายเรื่อง',
        targetTab: 'reading',
        ctaLabelTh: 'ไปห้องฝึกอ่าน',
        priorityWeight: 78,
      };

    case 'shadowing_speak':
      return {
        titleTh: 'ฝึกพูดตามเงาเสียง (Sentence Shadowing) 5 ประโยค',
        subtitleTh: isCn
          ? 'ฝึกเลียนแบบวรรณยุกต์และจังหวะเสียงเจ้าของภาษาจากคลังคำศัพท์'
          : 'ฝึกออกเสียง เน้นหนักเบา และความคล่องแคล่วตามเสียงต้นฉบับ',
        targetTab: 'lessons',
        ctaLabelTh: 'ฝึกเงาเสียง',
        priorityWeight: 76,
      };

    case 'roleplay_call':
      return {
        titleTh: 'ฝึกพูดโต้ตอบสถานการณ์จริง (Roleplay / AI Call)',
        subtitleTh: 'นำคำศัพท์ที่เรียนมาใช้พูดจริงแบบไม่ต้องกลัวผิด เสริมความมั่นใจทันที',
        targetTab: 'call',
        ctaLabelTh: 'เริ่มฝึกพูด',
        priorityWeight: 74,
      };

    case 'karaoke_listen':
      return {
        titleTh: isCn ? 'ฝึกฟังและร้องคาราโอเกะเพลงจีน 1 เพลง' : 'ฝึกฟังและร้องคาราโอเกะเพลงสากล 1 เพลง',
        subtitleTh: 'ฝึกหูให้คุ้นกับสำเนียงธรรมชาติและเก็บคำศัพท์ใหม่จากเนื้อเพลง',
        targetTab: 'karaoke',
        ctaLabelTh: 'เปิดคาราโอเกะ',
        priorityWeight: 68,
      };

    case 'vocab_exam':
      return {
        titleTh: isCheckpointDay
          ? `ทดสอบคลังศัพท์ประจำสัปดาห์ (${levelLabel})`
          : `สอบทบทวนคำศัพท์ชุดสั้น (${levelLabel})`,
        subtitleTh: 'วัดความแม่นยำทั้งการสะกดและคำแปล เพื่อจับคำที่ยังจำสับสน',
        targetTab: 'vocab_exam',
        ctaLabelTh: 'ทำข้อสอบศัพท์',
        priorityWeight: 75,
      };

    case 'mock_test':
      return {
        titleTh: `ทำข้อสอบจำลองจับเวลา (${plan.goalTitleTh})`,
        subtitleTh: 'ฝึกบริหารเวลาและตรวจวัดคะแนนความพร้อมตามมาตรฐานข้อสอบจริง',
        targetTab: 'mocktests',
        ctaLabelTh: 'เข้าห้องจำลองสอบ',
        priorityWeight: 82,
      };

    case 'vocab_games':
      return {
        titleTh: 'ทบทวนคำศัพท์ผ่านเกมคำศัพท์ 1–2 ด่าน',
        subtitleTh: 'ฝึกตอบสนองเร็วให้สมองดึงคำศัพท์มาใช้ได้อัตโนมัติแบบสนุกๆ',
        targetTab: 'vocab_games',
        ctaLabelTh: 'เล่นเกมศัพท์',
        priorityWeight: 62,
      };

    default:
      return {
        titleTh: 'ทบทวนบทเรียนหลักและโครงสร้างประโยค',
        subtitleTh: 'เสริมความเข้าใจไวยากรณ์และรูปแบบประโยคที่ใช้บ่อย',
        targetTab: 'exercises',
        ctaLabelTh: 'เปิดบทเรียน',
        priorityWeight: 65,
      };
  }
}

export function getCoachRecommendation(
  plan: StudyPlanV2,
  missions: DailyMissionItem[],
  activity: TodayActivitySnapshot,
  effectiveStreak: number
): CoachRecommendation {
  const remaining = missions.filter((m) => !m.isCompleted);

  if (remaining.length === 0) {
    return {
      allDoneToday: true,
      headlineTh:
        effectiveStreak > 1
          ? `ยอดเยี่ยมมาก! คุณทำครบทุกภารกิจของวันนี้แล้ว (ต่อเนื่อง ${effectiveStreak} วัน)`
          : 'ยอดเยี่ยมมาก! คุณทำครบทุกภารกิจของวันนี้แล้ว',
      detailTh:
        'สมองได้ฝึกครบตามเป้าหมายประจำวันแล้ว พักผ่อนให้เต็มที่หรือเลือกฝึกคาราโอเกะ/เกมศัพท์เสริมได้ตามสบาย',
      ctaLabelTh: 'ฝึกเสริมแบบผ่อนคลาย',
      targetTab: 'karaoke',
    };
  }

  // Pick highest priority remaining mission
  const sorted = [...remaining].sort((a, b) => b.priorityWeight - a.priorityWeight);
  const top = sorted[0];

  if (top.id === 'srs_review' && activity.srsDueToday > 0) {
    return {
      allDoneToday: false,
      headlineTh: `มีคำศัพท์ SRS รอทบทวน ${activity.srsDueToday} คำ เคลียร์ก่อนดีที่สุด`,
      detailTh: 'การทบทวนคำศัพท์ที่ถึงกำหนดวันนี้ช่วยล็อกความจำระยะยาวได้ดีที่สุดก่อนรับคำศัพท์ใหม่',
      ctaLabelTh: top.ctaLabelTh,
      targetTab: top.targetTab,
      missionId: top.id,
    };
  }

  if (top.id === 'mistake_drill' && activity.mistakesActive > 0) {
    return {
      allDoneToday: false,
      headlineTh: `มีจุดอ่อนในสมุดคำผิด ${activity.mistakesActive} ข้อ แนะนำให้แก้ก่อน`,
      detailTh: 'การอุดจุดที่เคยตอบผิดซ้ำจะช่วยดันคะแนนและลดข้อผิดพลาดได้เร็วที่สุด',
      ctaLabelTh: top.ctaLabelTh,
      targetTab: top.targetTab,
      missionId: top.id,
    };
  }

  return {
    allDoneToday: false,
    headlineTh: `ก้าวถัดไปสำหรับแผน "${plan.goalTitleTh}"`,
    detailTh: `${top.titleTh} — ใช้เวลาประมาณ ${top.minutes} นาที`,
    ctaLabelTh: top.ctaLabelTh,
    targetTab: top.targetTab,
    missionId: top.id,
  };
}

export function generateRoadmapPhases(
  plan: StudyPlanV2,
  todayKey: string = getLocalDateKey()
): RoadmapPhaseItem[] {
  const { weekNumber } = getPlanElapsedInfo(plan, todayKey);
  const totalWeeks = plan.durationWeeks;
  const p1End = Math.max(1, Math.floor(totalWeeks / 3));
  const p2End = Math.max(p1End + 1, Math.floor((totalWeeks * 2) / 3));

  const isCn = plan.lang === 'CN';
  const goalCfg =
    GOAL_OPTIONS[plan.lang].find((g) => g.id === plan.goalId) || GOAL_OPTIONS[plan.lang][0];

  const makeWeek = (w: number, phaseIndex: 1 | 2 | 3): RoadmapWeekItem => {
    const status: 'completed' | 'current' | 'upcoming' =
      w < weekNumber ? 'completed' : w === weekNumber ? 'current' : 'upcoming';

    if (phaseIndex === 1) {
      return {
        weekNumber: w,
        titleTh: w === 1 ? 'วางโครงสร้างและตั้งจังหวะทุกวัน' : `สะสมคลังศัพท์แกนหลัก (${plan.currentLevel} → ${plan.targetLevel})`,
        focusTh: isCn
          ? 'เก็บคำศัพท์ HSK พื้นฐาน คัดตัวอักษรจีน และสร้างคิวทบทวน SRS ประจำวัน'
          : 'สะสมคำศัพท์แกนหลักผ่านแฟลชการ์ด อ่านเรื่องสั้นระดับเริ่มต้น และวางระบบ SRS',
        checkpointTh: 'เช็กพอยต์ปลายสัปดาห์: ทำสอบคำศัพท์ 1 ชุด ให้ได้ความแม่นยำ ≥ 75%',
        targetTab: 'vocab_exam',
        status,
      };
    }

    if (phaseIndex === 2) {
      const isSpeakHeavy =
        plan.styleId === 'listen_speak' ||
        plan.goalId === 'en_conversation' ||
        plan.goalId === 'cn_conversation';
      return {
        weekNumber: w,
        titleTh: isSpeakHeavy ? 'ฝึกฟัง-พูดคล่องตัวและโต้ตอบจริง' : 'ยกระดับทักษะรอบด้านและอุดจุดอ่อน',
        focusTh: isSpeakHeavy
          ? 'เพิ่มรอบฝึกเงาเสียง Shadowing และซ้อมสถานการณ์จำลอง Roleplay พร้อมเคลียร์สมุดคำผิด'
          : 'อ่านบทความที่ซับซ้อนขึ้น ฝึกเงาเสียง และกำจัดข้อผิดซ้ำในสมุดคำผิดให้เหลือน้อยที่สุด',
        checkpointTh: isSpeakHeavy
          ? 'เช็กพอยต์ปลายสัปดาห์: ผ่านด่าน Roleplay 1 สถานการณ์ และเคลียร์สมุดคำผิด'
          : 'เช็กพอยต์ปลายสัปดาห์: อ่านเรื่องสั้นจบอย่างน้อย 2 เรื่อง + ทบทวนสมุดคำผิด',
        targetTab: isSpeakHeavy ? 'call' : 'reading',
        status,
      };
    }

    const isLastWeek = w === totalWeeks;
    return {
      weekNumber: w,
      titleTh: isLastWeek
        ? `โค้งสุดท้ายสู่เป้าหมาย ${plan.targetLevel}`
        : `ตะลุยโจทย์และจับเวลาตามสนามจริง`,
      focusTh:
        goalCfg.examTab === 'mocktests'
          ? 'ฝึกทำข้อสอบจำลองจับเวลาจริง วิเคราะห์ข้อพลาด และทบทวนคำศัพท์สำคัญทั้งหมด'
          : 'ประยุกต์ใช้คำศัพท์ในบทสนทนาจริง ร้องคาราโอเกะ/อ่านคล่อง และปิดจุดอ่อนที่เหลือ',
      checkpointTh:
        goalCfg.examTab === 'mocktests'
          ? `เช็กพอยต์ปลายสัปดาห์: ทำ Mock Test จับเวลาเต็มรูปแบบ 1 ชุด`
          : `เช็กพอยต์ปลายสัปดาห์: ทดสอบสรุปผลและพูดโต้ตอบต่อเนื่องให้คล่อง`,
      targetTab: goalCfg.examTab,
      status,
    };
  };

  const phaseDefs: { idx: 1 | 2 | 3; start: number; end: number; titleTh: string; subtitleTh: string }[] = [
    {
      idx: 1,
      start: 1,
      end: p1End,
      titleTh: 'ช่วงที่ 1 — ปูพื้นฐานและสร้างนิสัยประจำวัน',
      subtitleTh: 'สร้างคลังศัพท์หลักและระบบทบทวน SRS ให้ติดมือในทุกวัน',
    },
    {
      idx: 2,
      start: p1End + 1,
      end: p2End,
      titleTh: 'ช่วงที่ 2 — ต่อยอดทักษะใช้งานจริงและอุดจุดอ่อน',
      subtitleTh: 'นำคำศัพท์ไปใช้กับการอ่าน ฟัง พูด และเคลียร์สมุดคำผิด',
    },
    {
      idx: 3,
      start: p2End + 1,
      end: totalWeeks,
      titleTh: 'ช่วงที่ 3 — ตะลุยโจทย์และวัดผลสู่เป้าหมาย',
      subtitleTh: `ปิดช่องว่างโค้งสุดท้ายและวัดความพร้อมสู่ระดับ ${plan.targetLevel}`,
    },
  ];

  return phaseDefs.map((p) => {
    const weeks: RoadmapWeekItem[] = [];
    for (let w = p.start; w <= p.end; w++) {
      weeks.push(makeWeek(w, p.idx));
    }
    const status: 'completed' | 'current' | 'upcoming' =
      weekNumber > p.end ? 'completed' : weekNumber >= p.start ? 'current' : 'upcoming';
    return {
      phaseIndex: p.idx,
      titleTh: p.titleTh,
      subtitleTh: p.subtitleTh,
      weekRangeLabel: p.start === p.end ? `สัปดาห์ที่ ${p.start}` : `สัปดาห์ที่ ${p.start}–${p.end}`,
      status,
      weeks,
    };
  });
}

/**
 * Toggles manual completion for a mission on todayKey, recalculates streaks/completed dates,
 * and persists both locally and to Firestore.
 */
export async function toggleMissionManualCheck(
  plan: StudyPlanV2,
  missionId: MissionId,
  missionsBeforeToggle: DailyMissionItem[],
  todayKey: string = getLocalDateKey()
): Promise<StudyPlanV2> {
  const existing = new Set<string>(plan.manualChecksByDate?.[todayKey] || []);
  if (existing.has(missionId)) {
    existing.delete(missionId);
  } else {
    existing.add(missionId);
  }

  const nextManualChecksByDate = {
    ...(plan.manualChecksByDate || {}),
    [todayKey]: Array.from(existing),
  };

  // Check if all missions are now complete
  const allCompleteNow = missionsBeforeToggle.every((m) => {
    const manualDone = existing.has(m.id);
    return m.autoCompleted || manualDone;
  });

  const completedSet = new Set<string>(plan.completedDateKeys || []);
  if (allCompleteNow) {
    completedSet.add(todayKey);
  } else {
    completedSet.delete(todayKey);
  }

  const { currentStreak, longestStreak } = computeStreakFromDates(completedSet, todayKey);

  const updated: StudyPlanV2 = {
    ...plan,
    manualChecksByDate: nextManualChecksByDate,
    completedDateKeys: Array.from(completedSet).sort(),
    streakCount: currentStreak,
    longestStreak: Math.max(plan.longestStreak || 0, longestStreak),
    updatedAt: Date.now(),
  };

  return saveStudyPlanV2(updated);
}
