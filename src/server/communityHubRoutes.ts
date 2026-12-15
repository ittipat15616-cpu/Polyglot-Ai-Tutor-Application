import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { Express, Request, Response, NextFunction } from "express";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { generateContentWithByokFallback } from "./byokGeminiHelper";
import { reserveAiExecution, type ReserveAiResult, type ServerByokFeature } from "./aiBillingGuard";
import {
  GroupClassroomLiveEngine,
  sanitizeGroupClassroomConfig,
  type GroupClassroomConfig,
  type GroupClassroomLiveDeps,
} from "./groupClassroomLiveEngine";

const SCORE_UPLOADS_DIR = path.resolve(process.cwd(), "uploads", "community_scores");
const CLASSROOM_DOCS_DIR = path.resolve(process.cwd(), "uploads", "community_classroom_docs");
try {
  fs.mkdirSync(SCORE_UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(CLASSROOM_DOCS_DIR, { recursive: true });
} catch {}

function detectClassroomDocFormat(
  buf: Buffer
): { kind: "pdf" | "image"; ext: "pdf" | "jpg" | "png" | "webp"; mime: string } | null {
  if (!buf || buf.length < 12) return null;
  // PDF: %PDF- (25 50 44 46 2D)
  if (
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ) {
    return { kind: "pdf", ext: "pdf", mime: "application/pdf" };
  }
  const img = detectImageFormatFromBuffer(buf);
  if (img) {
    return { kind: "image", ext: img.ext, mime: img.mime };
  }
  return null;
}

function safeUnlinkClassroomDoc(storedFileName?: string | null) {
  if (!storedFileName || !/^[a-zA-Z0-9._-]+$/.test(storedFileName)) return;
  try {
    const resolved = path.resolve(CLASSROOM_DOCS_DIR, storedFileName);
    if (resolved.startsWith(CLASSROOM_DOCS_DIR + path.sep) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch {}
}

function detectImageFormatFromBuffer(buf: Buffer): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (!buf || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

function makeFriendshipPairId(uidA: string, uidB: string): string {
  const sorted = [uidA, uidB].sort();
  return `pair_${sorted[0]}_${sorted[1]}`.slice(0, 128);
}

function makeDmChatId(uidA: string, uidB: string): string {
  const sorted = [uidA, uidB].sort();
  return `dm_${sorted[0].slice(0, 20)}_${sorted[1].slice(0, 20)}`;
}

async function resolveCommunityUserCard(
  db: any,
  uid: string,
  fallbackName?: string
): Promise<{ uid: string; displayName: string; photoURL?: string }> {
  try {
    const profSnap = await db.collection("community_profiles").doc(uid).get();
    if (profSnap.exists) {
      const p = profSnap.data() || {};
      return {
        uid,
        displayName: String(p.displayName || fallbackName || "Learner").slice(0, 100),
        ...(typeof p.photoURL === "string" && p.photoURL.startsWith("http")
          ? { photoURL: p.photoURL.slice(0, 480) }
          : {}),
      };
    }
    const userSnap = await db.collection("users").doc(uid).get();
    if (userSnap.exists) {
      const u = userSnap.data() || {};
      return {
        uid,
        displayName: String(u.displayName || fallbackName || "Learner").slice(0, 100),
        ...(typeof u.photoURL === "string" && u.photoURL.startsWith("http")
          ? { photoURL: u.photoURL.slice(0, 480) }
          : {}),
      };
    }
  } catch {}
  return { uid, displayName: String(fallbackName || "Learner").slice(0, 100) };
}

async function generateUnique7DigitJoinCode(db: any): Promise<string> {
  for (let attempt = 0; attempt < 15; attempt++) {
    let code = "";
    for (let i = 0; i < 7; i++) {
      code += String(crypto.randomInt(0, 10));
    }
    const snap = await db
      .collection("community_chats")
      .where("joinCode", "==", code)
      .limit(1)
      .get();
    if (snap.empty) return code;
  }
  return String(crypto.randomInt(1000000, 9999999));
}

async function ensureDmChatBetween(
  db: any,
  userA: { uid: string; displayName: string },
  userB: { uid: string; displayName: string },
  createdByUid: string
): Promise<string> {
  const dmId = makeDmChatId(userA.uid, userB.uid);
  const dmRef = db.collection("community_chats").doc(dmId);
  const snap = await dmRef.get();
  if (!snap.exists) {
    const now = Date.now();
    const sorted = [userA, userB].sort((x, y) => x.uid.localeCompare(y.uid));
    await dmRef.set({
      id: dmId,
      title: `${sorted[0].displayName} & ${sorted[1].displayName}`.slice(0, 140),
      chatType: "dm",
      isPublic: false,
      lang: "BOTH",
      participantUids: [sorted[0].uid, sorted[1].uid],
      participantNames: [sorted[0].displayName, sorted[1].displayName],
      lastMessageText: "เป็นเพื่อนกันแล้ว เริ่มแชทคุยกันได้เลย",
      lastMessageAt: now,
      createdByUid,
      createdAt: now,
      updatedAt: now,
    });
  }
  return dmId;
}

export interface CommunityHubDeps extends Partial<GroupClassroomLiveDeps> {
  db: any;
  requireFirebaseAuth: (req: Request, res: Response, next: NextFunction) => void;
  authCheckLimiter: any;
  verifyFirebaseIdToken: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; emailVerified?: boolean; name?: string } | null>;
  getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
}

export type CommunityRoomMode =
  | "classroom"
  | "karaoke_duet"
  | "roleplay_theater"
  | "game_arena";

export type ArenaGameType =
  | "vocab_duel"
  | "listening_blitz"
  | "word_scramble_race"
  | "typing_cannon"
  | "sentence_relay"
  | "pronunciation_showdown";

export interface AiTeacherConfig {
  id: string;
  name: string;
  roleTitle: string;
  personaPrompt: string;
}

export interface RoomMember {
  peerId: string;
  uid: string;
  name: string;
  photoURL?: string;
  ws: WebSocket;
  isHost: boolean;
  voiceActive: boolean;
  isMuted: boolean;
  isVideoOn: boolean;
  roleSlot?: "A" | "B" | "audience";
  score: number;
  streak: number;
  correctCount: number;
  joinedAt: number;
}

export interface RoomChatEntry {
  id: string;
  senderUid: string;
  senderName: string;
  senderKind: "user" | "ai_teacher" | "ai_director" | "system";
  roleLabel?: string;
  text: string;
  timestamp: number;
}

export interface BlackboardNote {
  id: string;
  word: string;
  reading?: string;
  meaningTh: string;
  example?: string;
  addedBy: string;
  timestamp: number;
}

export interface ArenaQuestion {
  id: string;
  prompt: string;
  spokenText?: string;
  reading?: string;
  options?: string[];
  correctAnswer: string;
  explanationTh: string;
  scrambledWords?: string[];
  targetWord?: string;
  meaningTh?: string;
  hintText?: string;
}

interface CommunityRoom {
  code: string;
  title: string;
  mode: CommunityRoomMode;
  lang: "EN" | "CN";
  isPublic: boolean;
  hostUid: string;
  hostName: string;
  createdAt: number;
  lastEmptyAt: number | null;
  emptyCleanupTimer: NodeJS.Timeout | null;
  hostGraceTimer: NodeJS.Timeout | null;
  members: Map<string, RoomMember>;
  messages: RoomChatEntry[];
  // Mode 1: Classroom with 1-3 AI Teachers + Host-Only Shared Document & Live Engine
  aiTeachers: AiTeacherConfig[];
  blackboard: BlackboardNote[];
  classroomConfig: GroupClassroomConfig;
  classroomDoc: {
    hasDoc: boolean;
    kind: "pdf" | "image" | null;
    fileName: string;
    storedFileName: string | null;
    mimeType: string;
    numPages: number;
    hostCurrentPage: number;
    hostPageText: string;
    hostPageImageBase64?: string;
    docVersion: number;
    uploadedAt: number;
  };
  liveEngine: GroupClassroomLiveEngine | null;
  // Mode 2: Co-op Karaoke Duet & Full Studio Sync
  karaoke: {
    title: string;
    artist: string;
    videoId: string;
    isPlaying: boolean;
    isChangingSong: boolean;
    songRevision: number;
    currentLineIdx: number;
    timeSec: number;
    playbackRate: number;
    updatedAt: number;
    duetMode: boolean;
    activeSong: Record<string, any> | null;
    reactionCounts: Record<string, number>;
    reactionLog: Array<{
      id: string;
      senderName: string;
      reaction: string;
      label: string;
      timestamp: number;
    }>;
    lines: Array<{ text: string; reading?: string; th: string; part: "A" | "B" | "DUET" }>;
  };
  // Mode 3: Co-op Roleplay Theater
  roleplay: {
    scenarioTitle: string;
    settingTh: string;
    roleATitle: string;
    roleBTitle: string;
    twists: string[];
    debrief?: {
      summaryTh: string;
      roleAScore: number;
      roleBScore: number;
      roleAFeedbackTh: string;
      roleBFeedbackTh: string;
    } | null;
  };
  // Mode 4: Multiplayer Game Arena
  arena: {
    gameType: ArenaGameType;
    subLevel: string;
    status: "lobby" | "playing" | "finished";
    roundIndex: number;
    roundStartedAt: number;
    roundDurationSec: number;
    roundTimer: NodeJS.Timeout | null;
    answeredPeerIds: Set<string>;
    questions: ArenaQuestion[];
  };
}

const activeRooms = new Map<string, CommunityRoom>();

const DEFAULT_AI_TEACHERS_POOL: AiTeacherConfig[] = [
  {
    id: "teacher_content",
    name: "Prof. Alex",
    roleTitle: "ครูเนื้อหาและบทสนทนา",
    personaPrompt: "สอนเนื้อหา คำศัพท์ธรรมชาติ และชวนผู้เรียนคุยต่ออย่างอบอุ่น กระชับ",
  },
  {
    id: "teacher_accent",
    name: "Coach Mei",
    roleTitle: "โค้ชออกเสียงและสำเนียง",
    personaPrompt: "เน้นแนะนำจังหวะเสียง วรรณยุกต์/Stress และการพูดให้เหมือนเจ้าของภาษา",
  },
  {
    id: "teacher_grammar",
    name: "Dr. Somchai",
    roleTitle: "ครูไวยากรณ์และเคล็ดลับสอบ",
    personaPrompt: "ช่วยจับโครงสร้างประโยค แก้จุดผิดพลาดที่คนไทยมักพลาด และให้ทริคสอบ IELTS/HSK",
  },
];

const BUILTIN_KARAOKE_DUETS: Record<
  "EN" | "CN",
  CommunityRoom["karaoke"]
> = {
  EN: {
    title: "Count on Me (Duet Practice)",
    artist: "Polyglot Duet Studio",
    videoId: "6k8cpUkKK4c",
    isPlaying: false,
    isChangingSong: false,
    songRevision: 1,
    currentLineIdx: 0,
    timeSec: 0,
    playbackRate: 1,
    updatedAt: 0,
    duetMode: true,
    activeSong: null,
    reactionCounts: {},
    reactionLog: [],
    lines: [
      { text: "If you ever find yourself stuck in the middle of the sea", th: "หากเธอพบว่าตัวเองติดอยู่กลางทะเลกว้าง", part: "A" },
      { text: "I'll sail the world to find you", th: "ฉันจะล่องเรือไปทั่วโลกเพื่อตามหาเธอ", part: "B" },
      { text: "If you ever find yourself lost in the dark and you can't see", th: "หากเธอหลงทางในความมืดและมองไม่เห็นทาง", part: "A" },
      { text: "I'll be the light to guide you", th: "ฉันจะเป็นแสงสว่างคอยนำทางให้เธอเอง", part: "B" },
      { text: "You can count on me like one, two, three, I'll be there", th: "เธอพึ่งพาฉันได้เสมอเหมือนนับ 1 2 3 ฉันจะอยู่ตรงนั้น", part: "DUET" },
      { text: "And I know when I need it, I can count on you like four, three, two", th: "และฉันรู้ว่าเมื่อต้องการ ฉันก็พึ่งพาเธอได้เช่นกัน", part: "DUET" },
    ],
  },
  CN: {
    title: "月亮代表我的心 (Duet Practice)",
    artist: "Polyglot Duet Studio",
    videoId: "bv_cEeDlop0",
    isPlaying: false,
    isChangingSong: false,
    songRevision: 1,
    currentLineIdx: 0,
    timeSec: 0,
    playbackRate: 1,
    updatedAt: 0,
    duetMode: true,
    activeSong: null,
    reactionCounts: {},
    reactionLog: [],
    lines: [
      { text: "你问我爱你有多深，我爱你有几分", reading: "Nǐ wèn wǒ ài nǐ yǒu duō shēn, wǒ ài nǐ yǒu jǐ fēn", th: "เธอถามว่าฉันรักเธอลึกซึ้งแค่ไหน รักมากเท่าไหร่", part: "A" },
      { text: "我的情也真，我的爱也真", reading: "Wǒ de qíng yě zhēn, wǒ de ài yě zhēn", th: "ความรู้สึกของฉันก็จริงใจ ความรักของฉันก็แท้จริง", part: "B" },
      { text: "月亮代表我的心", reading: "Yuèliang dàibiǎo wǒ de xīn", th: "พระจันทร์แทนหัวใจของฉัน", part: "DUET" },
      { text: "轻轻的一个吻，已经打动我的心", reading: "Qīngqīng de yīgè wěn, yǐjīng dǎdòng wǒ de xīn", th: "จุมพิตแผ่วเบาเพียงครั้งเดียว ก็ตรึงใจฉันไว้แล้ว", part: "A" },
      { text: "深深的一段情，叫我思念到如今", reading: "Shēnshēn de yīduàn qíng, jiào wǒ sīniàn dào rújīn", th: "ความผูกพันอันลึกซึ้ง ทำให้ฉันคิดถึงจนวันนี้", part: "B" },
      { text: "月亮代表我的心", reading: "Yuèliang dàibiǎo wǒ de xīn", th: "พระจันทร์แทนหัวใจของฉัน", part: "DUET" },
    ],
  },
};

const ARENA_QUESTION_BANK: Record<"EN" | "CN", Record<ArenaGameType, ArenaQuestion[]>> = {
  EN: {
    vocab_duel: [
      { id: "en_v1", prompt: "คำว่า 'Resilient' หมายถึงอะไร?", options: ["ยืดหยุ่นและฟื้นตัวได้เร็ว", "เปราะบางและแตกง่าย", "เร่งรีบตลอดเวลา", "ลังเลไม่กล้าตัดสินใจ"], correctAnswer: "ยืดหยุ่นและฟื้นตัวได้เร็ว", explanationTh: "Resilient = ปรับตัวและลุกขึ้นสู้ใหม่ได้ดีเมื่อเจออุปสรรค (IELTS Band 7+)" },
      { id: "en_v2", prompt: "สำนวน 'Break the ice' ใช้ในสถานการณ์ใด?", options: ["เริ่มชวนคุยเพื่อละลายพฤติกรรม", "ทำให้ความสัมพันธ์แตกหัก", "หยุดพักงานชั่วคราว", "เลื่อนการประชุมออกไป"], correctAnswer: "เริ่มชวนคุยเพื่อละลายพฤติกรรม", explanationTh: "Break the ice = ทำลายความอึดอัดตอนเพิ่งเจอกันครั้งแรก" },
      { id: "en_v3", prompt: "คำว่า 'Mitigate' ตรงกับความหมายข้อใด?", options: ["บรรเทา / ลดความรุนแรง", "ขยายขนาดให้ใหญ่ขึ้น", "ปฏิเสธอย่างเด็ดขาด", "คัดลอกผลงาน"], correctAnswer: "บรรเทา / ลดความรุนแรง", explanationTh: "Mitigate risk = ลดหรือบรรเทาความเสี่ยง" },
      { id: "en_v4", prompt: "คำว่า 'Inevitable' แปลว่าอะไร?", options: ["หลีกเลี่ยงไม่ได้", "ไม่น่าเชื่อถือ", "เกิดขึ้นชั่วคราว", "ไม่สามารถอธิบายได้"], correctAnswer: "หลีกเลี่ยงไม่ได้", explanationTh: "Inevitable = ย่อมเกิดขึ้นอย่างแน่นอน หลีกเลี่ยงไม่ได้" },
      { id: "en_v5", prompt: "ข้อใดคือความหมายของ 'Pragmatic'?", options: ["เน้นปฏิบัติได้จริงตามความเป็นจริง", "เพ้อฝันและไม่สมจริง", "เคร่งครัดเรื่องกฎระเบียบ", "เฉยเมยไม่สนใจใคร"], correctAnswer: "เน้นปฏิบัติได้จริงตามความเป็นจริง", explanationTh: "Pragmatic approach = แนวทางที่เน้นผลลัพธ์ที่ใช้ได้จริง" },
      { id: "en_v6", prompt: "วลี 'On the same page' หมายถึงอะไร?", options: ["เข้าใจตรงกัน", "อ่านหนังสือหน้าเดียวกัน", "กำลังแข่งขันกัน", "เริ่มต้นใหม่ตั้งแต่ศูนย์"], correctAnswer: "เข้าใจตรงกัน", explanationTh: "Make sure we're on the same page = ให้แน่ใจว่าเราเข้าใจตรงกัน" },
    ],
    listening_blitz: [
      { id: "en_l1", prompt: "กดฟังเสียงแล้วเลือกความหมายที่ถูกต้อง", spokenText: "Could you walk me through the final proposal before the client arrives?", options: ["ช่วยอธิบายข้อเสนอฉบับสุดท้ายให้ฟังคร่าวๆ ก่อนลูกค้ามาได้ไหม", "ช่วยเดินไปส่งลูกค้าที่หน้าประตูหน่อยได้ไหม", "คุณส่งข้อเสนอให้ลูกค้าไปแล้วหรือยัง", "ช่วยยกเลิกนัดกับลูกค้าวันนี้หน่อย"], correctAnswer: "ช่วยอธิบายข้อเสนอฉบับสุดท้ายให้ฟังคร่าวๆ ก่อนลูกค้ามาได้ไหม", explanationTh: "'Walk someone through' แปลว่าค่อยๆ อธิบายทีละขั้นให้เข้าใจ" },
      { id: "en_l2", prompt: "กดฟังเสียงแล้วเลือกคำตอบที่ตรงที่สุด", spokenText: "The flight was delayed due to unexpected weather conditions.", options: ["เที่ยวบินล่าช้าเพราะสภาพอากาศที่ไม่คาดคิด", "เที่ยวบินถูกยกเลิกเพราะปัญหาเทคนิค", "เที่ยวบินออกก่อนเวลาที่กำหนด", "ผู้โดยสารมาเช็กอินสายเกินไป"], correctAnswer: "เที่ยวบินล่าช้าเพราะสภาพอากาศที่ไม่คาดคิด", explanationTh: "Delayed due to unexpected weather = ล่าช้าเนื่องจากสภาพอากาศไม่คาดคิด" },
      { id: "en_l3", prompt: "กดฟังเสียงแล้วเลือกใจความสำคัญ", spokenText: "Let's wrap up this meeting and follow up via email tomorrow.", options: ["ปิดการประชุมตอนนี้แล้วติดตามผลทางอีเมลพรุ่งนี้", "เลื่อนการประชุมไปเริ่มใหม่พรุ่งนี้เช้า", "ส่งอีเมลเชิญทุกคนเข้าประชุมตอนนี้", "สรุปงบประมาณประจำปีให้เสร็จวันนี้"], correctAnswer: "ปิดการประชุมตอนนี้แล้วติดตามผลทางอีเมลพรุ่งนี้", explanationTh: "Wrap up = สรุปจบ / Follow up = ติดตามผล" },
      { id: "en_l4", prompt: "กดฟังเสียงแล้วเลือกความหมาย", spokenText: "I'm afraid we're running out of time for the Q&A session.", options: ["เกรงว่าเวลาสำหรับช่วงถาม-ตอบกำลังจะหมดแล้ว", "เรามีเวลาเหลือเฟือสำหรับช่วงถาม-ตอบ", "ขอเริ่มช่วงถาม-ตอบตอนนี้เลย", "ไม่มีใครมีคำถามเพิ่มเติมแล้ว"], correctAnswer: "เกรงว่าเวลาสำหรับช่วงถาม-ตอบกำลังจะหมดแล้ว", explanationTh: "Running out of time = เวลากำลังจะหมด" },
    ],
    sentence_relay: [
      { id: "en_s1", prompt: "เรียงประโยคให้ถูกต้อง: 'ฉันเรียนภาษาอังกฤษมา 3 ปีแล้ว'", scrambledWords: ["have", "I", "English", "three years", "been learning", "for"], correctAnswer: "I have been learning English for three years", explanationTh: "Present Perfect Continuous (have been + V-ing) ใช้บอกสิ่งที่ทำต่อเนื่องจนถึงปัจจุบัน" },
      { id: "en_s2", prompt: "เรียงประโยคให้ถูกต้อง: 'ถ้าฝนตก เราจะอยู่บ้าน'", scrambledWords: ["stay", "If", "rains", "home", "it", "we will"], correctAnswer: "If it rains we will stay home", explanationTh: "First Conditional: If + Present Simple, will + V.inf" },
      { id: "en_s3", prompt: "เรียงประโยคให้ถูกต้อง: 'ช่วยแนะนำร้านอาหารดีๆ แถวนี้ได้ไหม?'", scrambledWords: ["recommend", "Could", "a good restaurant", "you", "around here"], correctAnswer: "Could you recommend a good restaurant around here", explanationTh: "Could you recommend + noun ใช้ขอคำแนะนำอย่างสุภาพ" },
      { id: "en_s4", prompt: "เรียงประโยคให้ถูกต้อง: 'ยิ่งฝึกมากเท่าไร คุณก็ยิ่งมั่นใจมากขึ้น'", scrambledWords: ["more confident", "you practice", "The more", "you become", "the"], correctAnswer: "The more you practice the more confident you become", explanationTh: "โครงสร้าง The more..., the more... (ยิ่ง... ก็ยิ่ง...)" },
    ],
    pronunciation_showdown: [
      { id: "en_p1", prompt: "พูดประโยคนี้ให้ชัดเจนที่สุด", spokenText: "Practice makes progress every single day", correctAnswer: "Practice makes progress every single day", explanationTh: "เน้นเสียงหนักที่ PRAC-tice และ PRO-gress" },
      { id: "en_p2", prompt: "พูดประโยคนี้ให้เป็นธรรมชาติ", spokenText: "Could I have an iced latte with less sugar please", correctAnswer: "Could I have an iced latte with less sugar please", explanationTh: "เชื่อมเสียง Could I และลงเสียงสูงเล็กน้อยที่ please" },
      { id: "en_p3", prompt: "พูดประโยคนี้ให้ชัดเจน", spokenText: "We are excited to collaborate on this new project", correctAnswer: "We are excited to collaborate on this new project", explanationTh: "ออกเสียง col-LA-bo-rate ชัดที่พยางค์ที่สอง" },
      { id: "en_p4", prompt: "พูดประโยคนี้ด้วยน้ำเสียงมั่นใจ", spokenText: "Consistency is the key to mastering any language", correctAnswer: "Consistency is the key to mastering any language", explanationTh: "เน้น con-SIS-ten-cy และ MAS-ter-ing" },
    ],
    word_scramble_race: [
      { id: "en_ws1", prompt: "เรียงอักษรให้เป็นคำศัพท์ที่แปลว่า “ความมั่นใจ”", scrambledWords: ["c", "o", "n", "f", "i", "d", "e", "n", "t"], correctAnswer: "confident", explanationTh: "confident = มั่นใจ", targetWord: "confident", meaningTh: "มั่นใจ" },
      { id: "en_ws2", prompt: "เรียงอักษรให้เป็นคำศัพท์ที่แปลว่า “สำเร็จ”", scrambledWords: ["s", "u", "c", "c", "e", "s", "s"], correctAnswer: "success", explanationTh: "success = ความสำเร็จ", targetWord: "success", meaningTh: "ความสำเร็จ" },
      { id: "en_ws3", prompt: "เรียงอักษรให้เป็นคำศัพท์ที่แปลว่า “การเดินทาง”", scrambledWords: ["j", "o", "u", "r", "n", "e", "y"], correctAnswer: "journey", explanationTh: "journey = การเดินทาง", targetWord: "journey", meaningTh: "การเดินทาง" },
    ],
    typing_cannon: [
      { id: "en_tc1", prompt: "พิมพ์คำศัพท์ภาษาอังกฤษที่แปลว่า “โอกาส”", hintText: "คำใบ้: ขึ้นต้นด้วย O (11 ตัวอักษร)", correctAnswer: "opportunity", explanationTh: "opportunity = โอกาส", targetWord: "opportunity", meaningTh: "โอกาส" },
      { id: "en_tc2", prompt: "พิมพ์คำศัพท์ภาษาอังกฤษที่แปลว่า “ประสบการณ์”", hintText: "คำใบ้: ขึ้นต้นด้วย E (10 ตัวอักษร)", correctAnswer: "experience", explanationTh: "experience = ประสบการณ์", targetWord: "experience", meaningTh: "ประสบการณ์" },
      { id: "en_tc3", prompt: "พิมพ์คำศัพท์ภาษาอังกฤษที่แปลว่า “ความท้าทาย”", hintText: "คำใบ้: ขึ้นต้นด้วย C (9 ตัวอักษร)", correctAnswer: "challenge", explanationTh: "challenge = ความท้าทาย", targetWord: "challenge", meaningTh: "ความท้าทาย" },
    ],
  },
  CN: {
    vocab_duel: [
      { id: "cn_v1", prompt: "คำว่า '坚持 (jiānchí)' หมายถึงอะไร?", options: ["ยืนหยัด / ทำอย่างต่อเนื่องไม่ยอมแพ้", "หยุดพักชั่วคราว", "เปลี่ยนใจกะทันหัน", "รีบร้อนทำให้งานเสร็จ"], correctAnswer: "ยืนหยัด / ทำอย่างต่อเนื่องไม่ยอมแพ้", explanationTh: "坚持 (jiānchí) = ยืนหยัด มุ่งมั่นทำต่อเนื่อง (HSK 4)" },
      { id: "cn_v2", prompt: "คำว่า '效率 (xiàolǜ)' แปลว่าอะไร?", options: ["ประสิทธิภาพ", "ความยากลำบาก", "ความรับผิดชอบ", "ประสบการณ์"], correctAnswer: "ประสิทธิภาพ", explanationTh: "提高效率 = เพิ่มประสิทธิภาพการทำงาน (HSK 5)" },
      { id: "cn_v3", prompt: "วลี '不见不散 (bù jiàn bù sàn)' ใช้ตอนไหน?", options: ["ไม่เจอกันไม่เลิก (นัดมั่นเหมาะ)", "เจอกันโดยบังเอิญ", "ไม่ได้เจอกันนานแล้ว", "ขอยกเลิกนัดด่วน"], correctAnswer: "ไม่เจอกันไม่เลิก (นัดมั่นเหมาะ)", explanationTh: "ใช้ย้ำเวลานัดหมายกับเพื่อนว่าจะรอจนกว่าจะเจอกัน" },
      { id: "cn_v4", prompt: "คำว่า '适应 (shìyìng)' ตรงกับความหมายใด?", options: ["ปรับตัวให้เข้ากับสภาพแวดล้อม", "คัดค้านความคิดเห็น", "เปรียบเทียบราคา", "แนะนำตัว"], correctAnswer: "ปรับตัวให้เข้ากับสภาพแวดล้อม", explanationTh: "适应新环境 = ปรับตัวเข้ากับสภาพแวดล้อมใหม่" },
      { id: "cn_v5", prompt: "คำว่า '沟通 (gōutōng)' แปลว่าอะไร?", options: ["สื่อสาร / พูดคุยทำความเข้าใจ", "เดินทางไกล", "สั่งอาหารออนไลน์", "จดบันทึกสรุป"], correctAnswer: "สื่อสาร / พูดคุยทำความเข้าใจ", explanationTh: "有效沟通 = การสื่อสารที่มีประสิทธิภาพ" },
      { id: "cn_v6", prompt: "คำว่า '值得 (zhídé)' มีความหมายว่าอย่างไร?", options: ["คุ้มค่า / น่าทำ", "ราคาแพงเกินไป", "น่าเสียดาย", "ไม่จำเป็นต้องทำ"], correctAnswer: "คุ้มค่า / น่าทำ", explanationTh: "值得一看 = คุ้มค่าแก่การดู" },
    ],
    listening_blitz: [
      { id: "cn_l1", prompt: "กดฟังเสียงภาษาจีนแล้วเลือกความหมาย", spokenText: "请问附近的地铁站在哪里？", reading: "Qǐngwèn fùjìn de dìtiězhàn zài nǎlǐ?", options: ["ขอถามหน่อย สถานีรถไฟใต้ดินแถวนี้ไปทางไหน?", "ขอถามหน่อย รถไฟใต้ดินปิดกี่โมง?", "สถานีนี้ไปสนามบินได้ไหม?", "ตั๋วรถไฟใต้ดินราคาเท่าไร?"], correctAnswer: "ขอถามหน่อย สถานีรถไฟใต้ดินแถวนี้ไปทางไหน?", explanationTh: "附近 = แถวนี้ / 地铁站 = สถานีรถไฟใต้ดิน" },
      { id: "cn_l2", prompt: "กดฟังเสียงภาษาจีนแล้วเลือกความหมาย", spokenText: "虽然很累，但是我觉得很有收获。", reading: "Suīrán hěn lèi, dànshì wǒ juédé hěn yǒu shōuhuò.", options: ["ถึงจะเหนื่อยมาก แต่ฉันรู้สึกว่าได้อะไรกลับมาเยอะมาก", "วันนี้เหนื่อยจนไม่อยากทำอะไรแล้ว", "ฉันยังไม่ได้เริ่มทบทวนบทเรียนเลย", "งานนี้เสร็จเร็วกว่าที่คิดไว้มาก"], correctAnswer: "ถึงจะเหนื่อยมาก แต่ฉันรู้สึกว่าได้อะไรกลับมาเยอะมาก", explanationTh: "虽然...但是... = ถึงแม้ว่า...แต่... / 收获 = ผลลัพธ์ที่ได้เรียนรู้" },
      { id: "cn_l3", prompt: "กดฟังเสียงภาษาจีนแล้วเลือกคำตอบ", spokenText: "我们明天上午十点开会，请准时参加。", reading: "Wǒmen míngtiān shàngwǔ shí diǎn kāihuì, qǐng zhǔnshí cānjiā.", options: ["พรุ่งนี้สิบโมงเช้าเรามีประชุม กรุณาเข้าร่วมตรงเวลา", "วันนี้บ่ายสองมีประชุมด่วน", "การประชุมพรุ่งนี้ถูกเลื่อนออกไป", "กรุณาส่งรายงานก่อนสิบโมงเช้า"], correctAnswer: "พรุ่งนี้สิบโมงเช้าเรามีประชุม กรุณาเข้าร่วมตรงเวลา", explanationTh: "准时参加 = เข้าร่วมตรงเวลา" },
      { id: "cn_l4", prompt: "กดฟังเสียงภาษาจีนแล้วเลือกความหมาย", spokenText: "你的中文说得越来越流利了！", reading: "Nǐ de Zhōngwén shuō de yuèláiyuè liúlì le!", options: ["ภาษาจีนของคุณพูดได้คล่องขึ้นเรื่อยๆ เลย!", "ภาษาจีนของคุณฟังยากนิดหน่อย", "คุณเริ่มเรียนภาษาจีนตั้งแต่เมื่อไร?", "ช่วยพูดภาษาจีนช้าลงหน่อยได้ไหม?"], correctAnswer: "ภาษาจีนของคุณพูดได้คล่องขึ้นเรื่อยๆ เลย!", explanationTh: "越来越流利 = คล่องแคล่วขึ้นเรื่อยๆ" },
    ],
    sentence_relay: [
      { id: "cn_s1", prompt: "เรียงประโยคภาษาจีน: 'ฉันกำลังฝึกพูดภาษาจีนอยู่'", scrambledWords: ["在", "我", "说中文", "练习"], correctAnswer: "我在练习说中文", explanationTh: "ประธาน + 在 (กำลัง) + 练习 (ฝึก) + 说中文 (พูดภาษาจีน)" },
      { id: "cn_s2", prompt: "เรียงประโยคภาษาจีน: 'พรุ่งนี้คุณมีเวลาว่างไหม?'", scrambledWords: ["有空吗", "明天", "你"], correctAnswer: "你明天有空吗", explanationTh: "你明天有空吗 (Nǐ míngtiān yǒukòng ma)" },
      { id: "cn_s3", prompt: "เรียงประโยคภาษาจีน: 'ขอบคุณที่ช่วยฉันแก้ประโยค'", scrambledWords: ["帮我", "谢谢你", "改句子"], correctAnswer: "谢谢你帮我改句子", explanationTh: "谢谢你 + 帮我 + 改句子" },
      { id: "cn_s4", prompt: "เรียงประโยคภาษาจีน: 'อาหารร้านนี้อร่อยมาก'", scrambledWords: ["很好吃", "这家店的", "菜"], correctAnswer: "这家店的菜很好吃", explanationTh: "这家店的菜 (อาหารของร้านนี้) + 很好吃 (อร่อยมาก)" },
    ],
    pronunciation_showdown: [
      { id: "cn_p1", prompt: "พูดประโยคภาษาจีนนี้ให้ชัดเจน", spokenText: "每天进步一点点", reading: "Měitiān jìnbù yīdiǎndiǎn", correctAnswer: "每天进步一点点", explanationTh: "ก้าวหน้าวันละนิดทุกวัน — เน้นเสียง 3 และเสียง 4 ให้ชัด" },
      { id: "cn_p2", prompt: "พูดประโยคภาษาจีนนี้ให้เป็นธรรมชาติ", spokenText: "很高兴认识你", reading: "Hěn gāoxìng rènshi nǐ", correctAnswer: "很高兴认识你", explanationTh: "ยินดีมากที่ได้รู้จักคุณ" },
      { id: "cn_p3", prompt: "พูดประโยคภาษาจีนนี้ให้ชัดเจน", spokenText: "我们可以一起练习口语", reading: "Wǒmen kěyǐ yīqǐ liànxí kǒuyǔ", correctAnswer: "我们可以一起练习口语", explanationTh: "เราสามารถฝึกพูดด้วยกันได้" },
      { id: "cn_p4", prompt: "พูดประโยคภาษาจีนนี้ให้ชัดเจน", spokenText: "请问这个怎么读", reading: "Qǐngwèn zhège zěnme dú", correctAnswer: "请问这个怎么读", explanationTh: "ขอถามหน่อย คำนี้อ่านว่าอย่างไร" },
    ],
    word_scramble_race: [
      { id: "cn_ws1", prompt: "เรียงอักษรจีนที่แปลว่า “ขอบคุณ”", scrambledWords: ["谢", "谢"], reading: "xièxie", correctAnswer: "谢谢", explanationTh: "谢谢 (xièxie) = ขอบคุณ", targetWord: "谢谢", meaningTh: "ขอบคุณ" },
      { id: "cn_ws2", prompt: "เรียงอักษรจีนที่แปลว่า “เพื่อน”", scrambledWords: ["友", "朋"], reading: "péngyou", correctAnswer: "朋友", explanationTh: "朋友 (péngyou) = เพื่อน", targetWord: "朋友", meaningTh: "เพื่อน" },
      { id: "cn_ws3", prompt: "เรียงอักษรจีนที่แปลว่า “เรียนรู้”", scrambledWords: ["习", "学"], reading: "xuéxí", correctAnswer: "学习", explanationTh: "学习 (xuéxí) = เรียนรู้", targetWord: "学习", meaningTh: "เรียนรู้" },
    ],
    typing_cannon: [
      { id: "cn_tc1", prompt: "พิมพ์คำศัพท์ภาษาจีนที่แปลว่า “ขอบคุณ”", hintText: "คำใบ้: xièxie (2 ตัวอักษร)", reading: "xièxie", correctAnswer: "谢谢", explanationTh: "谢谢 (xièxie) = ขอบคุณ", targetWord: "谢谢", meaningTh: "ขอบคุณ" },
      { id: "cn_tc2", prompt: "พิมพ์คำศัพท์ภาษาจีนที่แปลว่า “เพื่อน”", hintText: "คำใบ้: péngyou (2 ตัวอักษร)", reading: "péngyou", correctAnswer: "朋友", explanationTh: "朋友 (péngyou) = เพื่อน", targetWord: "朋友", meaningTh: "เพื่อน" },
      { id: "cn_tc3", prompt: "พิมพ์คำศัพท์ภาษาจีนที่แปลว่า “เรียนรู้”", hintText: "คำใบ้: xuéxí (2 ตัวอักษร)", reading: "xuéxí", correctAnswer: "学习", explanationTh: "学习 (xuéxí) = เรียนรู้", targetWord: "学习", meaningTh: "เรียนรู้" },
    ],
  },
};

function parseJsonSafely<T>(rawText: string, fallback: T): T {
  if (!rawText || typeof rawText !== "string") return fallback;
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {}
    }
    return fallback;
  }
}

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return activeRooms.has(code) ? generateRoomCode() : code;
}

function normalizeAnswerCompare(s: string): string {
  return s
    .toLowerCase()
    .replace(/[.,!?;:'"()\-_？！，。、\s]+/g, "")
    .trim();
}

function sanitizeCustomArenaQuestions(raw: any): ArenaQuestion[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: ArenaQuestion[] = [];
  for (let i = 0; i < Math.min(20, raw.length); i++) {
    const q = raw[i];
    if (!q || typeof q !== "object") continue;
    const prompt = String(q.prompt || "").trim().slice(0, 260);
    const correctAnswer = String(q.correctAnswer || "").trim().slice(0, 160);
    if (!prompt || !correctAnswer) continue;
    const options = Array.isArray(q.options)
      ? q.options
          .map((o: any) => String(o || "").trim().slice(0, 140))
          .filter(Boolean)
          .slice(0, 6)
      : undefined;
    const scrambledWords = Array.isArray(q.scrambledWords)
      ? q.scrambledWords
          .map((w: any) => String(w || "").trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 24)
      : undefined;
    cleaned.push({
      id: String(q.id || `cq_${i + 1}`).slice(0, 48),
      prompt,
      spokenText: q.spokenText ? String(q.spokenText).trim().slice(0, 180) : undefined,
      reading: q.reading ? String(q.reading).trim().slice(0, 140) : undefined,
      options: options && options.length > 0 ? options : undefined,
      scrambledWords: scrambledWords && scrambledWords.length > 0 ? scrambledWords : undefined,
      correctAnswer,
      explanationTh: String(q.explanationTh || "").trim().slice(0, 260),
      targetWord: q.targetWord ? String(q.targetWord).trim().slice(0, 120) : undefined,
      meaningTh: q.meaningTh ? String(q.meaningTh).trim().slice(0, 180) : undefined,
      hintText: q.hintText ? String(q.hintText).trim().slice(0, 140) : undefined,
    });
  }
  return cleaned;
}

function sanitizeSyncedKaraokeSong(raw: any): Record<string, any> | null {
  if (!raw || typeof raw !== "object") return null;
  const videoId = String(raw.videoId || "").trim();
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;
  const title = String(raw.title || "").trim().slice(0, 160);
  const artist = String(raw.artist || "").trim().slice(0, 120);
  if (!title) return null;
  const rawLines: any[] = Array.isArray(raw.lines) ? raw.lines.slice(0, 220) : [];
  const lines = rawLines.map((l, idx) => ({
    index: idx,
    timeSec: Number.isFinite(Number(l?.timeSec)) ? Number(l.timeSec) : -1,
    endSec: Number.isFinite(Number(l?.endSec)) ? Number(l.endSec) : -1,
    text: String(l?.text || "").slice(0, 240),
    pinyin: l?.pinyin ? String(l.pinyin).slice(0, 240) : undefined,
    reading: l?.reading ? String(l.reading).slice(0, 240) : undefined,
    thaiTranslation: String(l?.thaiTranslation || "").slice(0, 260),
  }));
  const rawVocab: any[] = Array.isArray(raw.vocabDeck) ? raw.vocabDeck.slice(0, 40) : [];
  const vocabDeck = rawVocab
    .map((v) => ({
      word: String(v?.word || "").slice(0, 80),
      reading: v?.reading ? String(v.reading).slice(0, 100) : undefined,
      meaningTh: String(v?.meaningTh || "").slice(0, 160),
      partOfSpeech: v?.partOfSpeech ? String(v.partOfSpeech).slice(0, 32) : undefined,
      exampleLine: String(v?.exampleLine || "").slice(0, 220),
      noteTh: v?.noteTh ? String(v.noteTh).slice(0, 180) : undefined,
    }))
    .filter((v) => v.word && v.meaningTh);
  const altIds = Array.isArray(raw.alternativeVideoIds)
    ? raw.alternativeVideoIds
        .map((id: any) => String(id || "").trim())
        .filter((id: string) => /^[a-zA-Z0-9_-]{6,20}$/.test(id))
        .slice(0, 5)
    : undefined;

  return {
    songKey: String(raw.songKey || `yt_${videoId}`).slice(0, 120),
    curatedId: raw.curatedId ? String(raw.curatedId).slice(0, 80) : undefined,
    videoId,
    alternativeVideoIds: altIds,
    title,
    artist: artist || "Unknown Artist",
    language: String(raw.language || "en").slice(0, 24),
    languageLabel: raw.languageLabel ? String(raw.languageLabel).slice(0, 40) : undefined,
    difficulty: raw.difficulty === "beginner" || raw.difficulty === "intermediate" || raw.difficulty === "advanced" ? raw.difficulty : undefined,
    thumbnailUrl:
      typeof raw.thumbnailUrl === "string" && raw.thumbnailUrl.startsWith("https://")
        ? raw.thumbnailUrl.slice(0, 320)
        : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: Math.max(0, Math.min(3600, Number(raw.durationSec) || 240)),
    isSynced: Boolean(raw.isSynced),
    lrcSource:
      raw.lrcSource === "lrclib" || raw.lrcSource === "manual" || raw.lrcSource === "plain"
        ? raw.lrcSource
        : "none",
    hasTranslation: Boolean(raw.hasTranslation),
    hasReading: Boolean(raw.hasReading),
    lines,
    vocabDeck,
    cachedAt: Number(raw.cachedAt) || Date.now(),
    updatedAt: Date.now(),
  };
}

function clearArenaRoundTimer(room: CommunityRoom) {
  if (room.arena.roundTimer) {
    clearTimeout(room.arena.roundTimer);
    room.arena.roundTimer = null;
  }
}

function scheduleArenaRoundTimeout(room: CommunityRoom) {
  clearArenaRoundTimer(room);
  if (room.mode !== "game_arena" || room.arena.status !== "playing") return;
  const roundIdxAtSchedule = room.arena.roundIndex;
  const durationMs = Math.max(10, Math.min(45, room.arena.roundDurationSec || 18)) * 1000;
  room.arena.roundTimer = setTimeout(() => {
    if (!activeRooms.has(room.code)) return;
    if (room.arena.status !== "playing" || room.arena.roundIndex !== roundIdxAtSchedule) return;
    const currentQ = room.arena.questions[roundIdxAtSchedule];
    // Reset streak for players who didn't answer before time expired
    for (const [pId, m] of room.members.entries()) {
      if (!room.arena.answeredPeerIds.has(pId)) {
        m.streak = 0;
        if (m.ws.readyState === 1 && currentQ) {
          try {
            m.ws.send(
              JSON.stringify({
                type: "arena_answer_result",
                isCorrect: false,
                timedOut: true,
                earned: 0,
                correctAnswer: currentQ.correctAnswer,
                explanationTh: currentQ.explanationTh,
              })
            );
          } catch {}
        }
      }
    }
    setTimeout(() => {
      if (!activeRooms.has(room.code) || room.arena.status !== "playing" || room.arena.roundIndex !== roundIdxAtSchedule) {
        return;
      }
      if (room.arena.roundIndex + 1 < room.arena.questions.length) {
        room.arena.roundIndex += 1;
        room.arena.roundStartedAt = Date.now();
        room.arena.answeredPeerIds.clear();
        scheduleArenaRoundTimeout(room);
      } else {
        clearArenaRoundTimer(room);
        room.arena.status = "finished";
      }
      broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
    }, 1500);
  }, durationMs + 500);
}

function serializeRoomState(room: CommunityRoom) {
  const currentQ =
    room.arena.status === "playing" && room.arena.questions[room.arena.roundIndex]
      ? {
          id: room.arena.questions[room.arena.roundIndex].id,
          prompt: room.arena.questions[room.arena.roundIndex].prompt,
          spokenText: room.arena.questions[room.arena.roundIndex].spokenText,
          reading: room.arena.questions[room.arena.roundIndex].reading,
          options: room.arena.questions[room.arena.roundIndex].options,
          scrambledWords: room.arena.questions[room.arena.roundIndex].scrambledWords,
          hintText: room.arena.questions[room.arena.roundIndex].hintText,
        }
      : null;

  const reviewWords =
    room.arena.status === "finished"
      ? room.arena.questions.map((q) => ({
          id: q.id,
          word: q.targetWord || q.spokenText || q.correctAnswer,
          reading: q.reading,
          meaningTh: q.meaningTh || q.explanationTh || q.correctAnswer,
          correctAnswer: q.correctAnswer,
          prompt: q.prompt,
        }))
      : [];

  return {
    code: room.code,
    title: room.title,
    mode: room.mode,
    lang: room.lang,
    isPublic: room.isPublic,
    hostUid: room.hostUid,
    hostName: room.hostName,
    createdAt: room.createdAt,
    members: Array.from(room.members.values()).map((m) => ({
      peerId: m.peerId,
      uid: m.uid,
      name: m.name,
      photoURL: m.photoURL,
      isHost: m.isHost,
      voiceActive: m.voiceActive,
      isMuted: m.isMuted,
      isVideoOn: m.isVideoOn,
      roleSlot: m.roleSlot,
      score: m.score,
      streak: m.streak,
      correctCount: m.correctCount,
      answeredCurrentRound: room.arena.answeredPeerIds.has(m.peerId),
    })),
    messages: room.messages.slice(-200),
    aiTeachers: room.aiTeachers,
    blackboard: room.blackboard.slice(-24),
    classroomConfig: room.classroomConfig,
    classroomDoc: {
      hasDoc: room.classroomDoc.hasDoc,
      kind: room.classroomDoc.kind,
      fileName: room.classroomDoc.fileName,
      mimeType: room.classroomDoc.mimeType,
      numPages: room.classroomDoc.numPages,
      hostCurrentPage: room.classroomDoc.hostCurrentPage,
      docVersion: room.classroomDoc.docVersion,
      uploadedAt: room.classroomDoc.uploadedAt,
    },
    classroomLive: room.liveEngine
      ? room.liveEngine.getSnapshot()
      : {
          isRunning: false,
          isConnecting: false,
          isPaused: false,
          activeSpeakerId: null,
          activeSpeakerName: null,
          activeQuestionerPeerId: null,
          activeQuestionerName: null,
          allowStudentQuestions: true,
          billingLabel: "",
          hostUid: room.hostUid,
          startedAt: null,
          statusMessage: null,
          currentStepIndex: 0,
          pageCompleted: false,
        },
    karaoke: room.karaoke,
    roleplay: room.roleplay,
    arena: {
      gameType: room.arena.gameType,
      subLevel: room.arena.subLevel,
      status: room.arena.status,
      roundIndex: room.arena.roundIndex,
      totalRounds: room.arena.questions.length,
      roundStartedAt: room.arena.roundStartedAt,
      roundDurationSec: room.arena.roundDurationSec,
      answeredCount: room.arena.answeredPeerIds.size,
      currentQuestion: currentQ,
      reviewWords,
    },
  };
}

function broadcastToRoom(room: CommunityRoom, payload: Record<string, any>, excludePeerId?: string) {
  const raw = JSON.stringify(payload);
  for (const [peerId, m] of room.members.entries()) {
    if (excludePeerId && peerId === excludePeerId) continue;
    if (m.ws.readyState === 1) {
      try {
        m.ws.send(raw);
      } catch {}
    }
  }
}

export function registerCommunityHubRoutes(app: Express, deps: CommunityHubDeps): void {
  // 1. List active public community live rooms
  app.get(
    "/api/community/rooms",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    (_req: Request, res: Response) => {
      const nowMs = Date.now();
      const list = Array.from(activeRooms.values())
        .filter(
          (r) =>
            r.isPublic &&
            (r.members.size > 0 || (r.lastEmptyAt !== null && nowMs - r.lastEmptyAt < 300_000))
        )
        .map((r) => ({
          code: r.code,
          title: r.title,
          mode: r.mode,
          lang: r.lang,
          teachLang: r.classroomConfig?.teachLang || r.lang,
          hostName: r.hostName,
          memberCount: r.members.size,
          aiTeacherCount: r.aiTeachers.length,
          hasDoc: Boolean(r.classroomDoc?.hasDoc),
          docFileName: r.classroomDoc?.fileName || "",
          aiLiveRunning: Boolean(r.liveEngine?.getSnapshot().isRunning),
          gameType: r.arena.gameType,
          subLevel: r.arena.subLevel,
          arenaStatus: r.arena.status,
          karaokeSongTitle: r.karaoke.activeSong?.title || r.karaoke.title || "",
          karaokeArtist: r.karaoke.activeSong?.artist || r.karaoke.artist || "",
          createdAt: r.createdAt,
        }))
        .sort((a, b) => b.memberCount - a.memberCount || b.createdAt - a.createdAt);

      return res.json({ ok: true, rooms: list });
    }
  );

  // 1B. Host Uploads Shared Classroom PDF/Image Document (Magic-Byte Validated, Host-Only)
  app.post(
    "/api/community/rooms/upload-document",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const roomCode = String(req.body?.roomCode || "")
          .trim()
          .toUpperCase();
        const dataBase64Raw = String(req.body?.dataBase64 || "").trim();
        const rawFileName = String(req.body?.fileName || "document")
          .replace(/[^\w.\-\u0E00-\u0E7F\u4E00-\u9FFF\s]/g, "_")
          .trim()
          .slice(0, 120);
        const numPages = Math.max(1, Math.min(2000, Math.floor(Number(req.body?.numPages || 1))));
        const initialPage = Math.max(
          1,
          Math.min(numPages, Math.floor(Number(req.body?.hostCurrentPage || 1)))
        );
        const initialPageText = String(req.body?.hostPageText || "").trim().slice(0, 14_000);
        const initialPageImageBase64 =
          typeof req.body?.hostPageImageBase64 === "string" &&
          req.body.hostPageImageBase64.length > 50 &&
          req.body.hostPageImageBase64.length < 3_500_000
            ? req.body.hostPageImageBase64.replace(/^data:[^;]+;base64,/, "")
            : undefined;

        const room = activeRooms.get(roomCode);
        if (!room) {
          return res.status(404).json({ error: "ไม่พบห้องเรียนนี้ หรือห้องถูกปิดไปแล้วครับ" });
        }
        if (room.hostUid !== authUser.uid) {
          return res
            .status(403)
            .json({ error: "เฉพาะ Host ของห้องเรียนเท่านั้นที่สามารถอัปโหลดเอกสารสอนได้ครับ" });
        }
        if (!dataBase64Raw) {
          return res.status(400).json({ error: "กรุณาเลือกไฟล์ PDF หรือรูปภาพก่อนอัปโหลดครับ" });
        }

        const cleaned = dataBase64Raw.replace(/^data:[^;]+;base64,/, "");
        const buf = Buffer.from(cleaned, "base64");
        if (!buf.length || buf.length > 16 * 1024 * 1024) {
          return res
            .status(400)
            .json({ error: "ขนาดไฟล์ต้องไม่เกิน 16MB กรุณาลองเลือกไฟล์ที่เล็กลงครับ" });
        }

        const fmt = detectClassroomDocFormat(buf);
        if (!fmt) {
          return res
            .status(400)
            .json({ error: "รองรับเฉพาะไฟล์ PDF, JPG, PNG หรือ WebP เท่านั้นครับ" });
        }

        const storedFileName = `room_${roomCode}_${Date.now()}_${crypto
          .randomBytes(6)
          .toString("hex")}.${fmt.ext}`;
        const destPath = path.resolve(CLASSROOM_DOCS_DIR, storedFileName);
        if (!destPath.startsWith(CLASSROOM_DOCS_DIR + path.sep)) {
          return res.status(400).json({ error: "ชื่อไฟล์ไม่ถูกต้อง" });
        }

        await fs.promises.writeFile(destPath, buf);

        // Clean up any replaced previous room file
        if (room.classroomDoc.storedFileName) {
          safeUnlinkClassroomDoc(room.classroomDoc.storedFileName);
        }

        room.classroomDoc = {
          hasDoc: true,
          kind: fmt.kind,
          fileName: rawFileName || `classroom.${fmt.ext}`,
          storedFileName,
          mimeType: fmt.mime,
          numPages: fmt.kind === "pdf" ? numPages : 1,
          hostCurrentPage: fmt.kind === "pdf" ? initialPage : 1,
          hostPageText: initialPageText,
          hostPageImageBase64:
            initialPageImageBase64 || (fmt.kind === "image" ? cleaned : undefined),
          docVersion: room.classroomDoc.docVersion + 1,
          uploadedAt: Date.now(),
        };

        // Sync Host's newly uploaded page directly to active AI Live engine (if running)
        if (room.liveEngine) {
          room.liveEngine.updateHostPage(
            {
              fileName: room.classroomDoc.fileName,
              pageNumber: room.classroomDoc.hostCurrentPage,
              totalPages: room.classroomDoc.numPages,
              pageText: room.classroomDoc.hostPageText,
              pageImageBase64: room.classroomDoc.hostPageImageBase64,
              mimeType: "image/jpeg",
              version: room.classroomDoc.docVersion,
            },
            true
          );
        }

        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return res.json({
          ok: true,
          docVersion: room.classroomDoc.docVersion,
          fileName: room.classroomDoc.fileName,
          kind: room.classroomDoc.kind,
          numPages: room.classroomDoc.numPages,
          hostCurrentPage: room.classroomDoc.hostCurrentPage,
        });
      } catch (err: any) {
        console.error("[Community Room Upload Doc] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถอัปโหลดเอกสารห้องเรียนได้ในขณะนี้" });
      }
    }
  );

  // 1C. Authenticated Room-Member Download of Shared Classroom PDF/Image
  app.get(
    "/api/community/rooms/:code/document",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const roomCode = String(req.params.code || "")
          .trim()
          .toUpperCase();
        const room = activeRooms.get(roomCode);
        if (!room || !room.classroomDoc.hasDoc || !room.classroomDoc.storedFileName) {
          return res.status(404).json({ error: "ไม่พบเอกสารของห้องเรียนนี้" });
        }

        // Strict room-membership check: only members in this room (or its host) can download
        const isMember =
          room.hostUid === authUser.uid ||
          Array.from(room.members.values()).some((m) => m.uid === authUser.uid);
        if (!isMember) {
          return res.status(403).json({ error: "คุณต้องเข้าร่วมห้องเรียนนี้ก่อนจึงจะเปิดเอกสารได้ครับ" });
        }

        const stored = room.classroomDoc.storedFileName;
        if (!/^[a-zA-Z0-9._-]+$/.test(stored)) {
          return res.status(400).json({ error: "Invalid file reference" });
        }
        const resolved = path.resolve(CLASSROOM_DOCS_DIR, stored);
        if (!resolved.startsWith(CLASSROOM_DOCS_DIR + path.sep) || !fs.existsSync(resolved)) {
          return res.status(404).json({ error: "ไม่พบไฟล์เอกสารบนเซิร์ฟเวอร์" });
        }

        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Type", room.classroomDoc.mimeType || "application/octet-stream");
        res.setHeader("Cache-Control", "private, max-age=300");
        return res.sendFile(resolved);
      } catch {
        return res.status(500).json({ error: "ไม่สามารถโหลดเอกสารห้องเรียนได้" });
      }
    }
  );

  // 2. Community Group Classroom Post-Session Summary (Unified with all post-call summaries: 1 credit / BYOK 10 per cycle)
  app.post(
    "/api/community/ai-helper",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      let reservation: ReserveAiResult | null = null;
      try {
        const action = String(req.body?.action || "").trim();
        if (action !== "classroom_summary") {
          return res.status(400).json({
            error: "คำสั่งนี้ถูกปิดใช้งานแล้ว (ฟีดและแชทใช้การแปลฟรีโดยไม่เรียก AI)",
          });
        }

        const lang = req.body?.lang === "CN" ? "CN" : "EN";
        const text = String(req.body?.text || "").trim().slice(0, 2000);
        const transcriptLines = Array.isArray(req.body?.lines)
          ? req.body.lines
              .filter((s: any) => typeof s === "string" && s.trim().length > 0)
              .slice(-40)
              .map((s: any) => String(s).trim().slice(0, 240))
              .join("\n")
          : text;

        if (!transcriptLines.trim()) {
          return res.status(400).json({ error: "ยังไม่มีข้อความหรือบทสนทนาในห้องเรียนสำหรับสรุปครับ" });
        }

        const cleanByok =
          typeof req.body?.byokKey === "string" && req.body.byokKey.trim().length > 15
            ? req.body.byokKey.trim()
            : null;
        const isCreditPaid = Boolean(req.body?.paidWithCredits);
        const shouldUseByok = Boolean(req.body?.useByokQuota && !isCreditPaid && cleanByok);

        reservation = await reserveAiExecution(deps.db, (req as any).authUser, {
          feature: "roleplay_report",
          creditCost: 1,
          preferByok: shouldUseByok,
          byokKey: cleanByok,
          requireExplicitCreditConsent: true,
          explicitCreditConsent: isCreditPaid,
        });
        if (!reservation.ok) {
          return res.status(reservation.status || 402).json(reservation.payload);
        }

        const aiRes = await generateContentWithByokFallback({
          useByokQuota: reservation.mode === "byok",
          strictByokOnly: reservation.mode === "byok",
          byokKey: reservation.cleanByokKey || null,
          byokProfile: "flash_lite",
          serverDefaultModel: "gemini-3.5-flash-lite",
          getServerClient: reservation.mode === "byok" ? undefined : deps.getServerGeminiClient,
          contents: `สรุปบทเรียนภาษา${lang === "CN" ? "จีน" : "อังกฤษ"}จากห้องเรียนกลุ่มต่อไปนี้ พร้อมสกัดคำศัพท์สำคัญ 3-6 คำสำหรับบันทึกเข้าสมุดคำศัพท์ (JSON { "summaryTh": "...", "vocabItems": [{ "word": "...", "reading": "...", "meaningTh": "...", "example": "..." }] }):\n${transcriptLines}`,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summaryTh: { type: Type.STRING },
                vocabItems: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      word: { type: Type.STRING },
                      reading: { type: Type.STRING },
                      meaningTh: { type: Type.STRING },
                      example: { type: Type.STRING },
                    },
                    required: ["word", "meaningTh"],
                  },
                },
              },
              required: ["summaryTh", "vocabItems"],
            },
          },
        });
        const parsed = parseJsonSafely<any>(aiRes.text, {
          summaryTh: aiRes.text,
          vocabItems: [],
        });

        const commit = await reservation.commitSuccess?.();
        return res.json({
          ok: true,
          ...parsed,
          usedByok: reservation.mode === "byok",
          subscription: commit?.subscription || reservation.subscription || null,
          byokUsage: commit?.byokUsage || null,
        });
      } catch (err: any) {
        await reservation?.rollback?.();
        const errMsg = String(err?.message || err || "");
        const is429 = err?.status === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(errMsg);
        const is503 = err?.status === 503 || /503|UNAVAILABLE|overloaded/i.test(errMsg);
        console.error("[Community Classroom Summary] Error:", errMsg);
        if (reservation?.mode === "byok" && (is429 || is503)) {
          return res.status(is429 ? 429 : 503).json({
            byokGoogle429: is429,
            byokGoogle503: !is429 && is503,
            error: is429
              ? "คีย์ส่วนตัว BYOK ติดลิมิตความถี่ชั่วคราว (429) สามารถสลับใช้ 1 เครดิตเพื่อสรุปบทเรียนต่อได้ทันที"
              : "เซิร์ฟเวอร์ AI ของ Google กำลังหนาแน่นชั่วคราว (503) กรุณาลองใหม่หรือใช้ 1 เครดิตแทนครับ",
          });
        }
        return res.status(503).json({
          error: "ไม่สามารถสรุปบทเรียนได้ชั่วคราว (ระบบคืนเครดิตให้แล้วหากมีการหัก) กรุณาลองใหม่อีกครั้งครับ",
        });
      }
    }
  );

  // 3. Upload Score Proof Image (Magic-byte validated, saved outside Firestore to avoid base64 bloat)
  app.post(
    "/api/community/upload-score-image",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const raw = typeof req.body?.imageBase64 === "string" ? req.body.imageBase64.trim() : "";
        if (!raw) {
          return res.status(400).json({ error: "กรุณาเลือกรูปภาพผลสอบก่อนอัปโหลดครับ" });
        }
        const stripped = raw.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
        if (stripped.length > 3_600_000) {
          return res.status(413).json({ error: "ขนาดรูปภาพใหญ่เกินไป (จำกัดไม่เกิน 2.5 MB)" });
        }
        const buf = Buffer.from(stripped, "base64");
        if (buf.length < 64 || buf.length > 2_600_000) {
          return res.status(400).json({ error: "ไฟล์รูปภาพไม่ถูกต้องหรือมีขนาดเกิน 2.5 MB" });
        }
        const detected = detectImageFormatFromBuffer(buf);
        if (!detected) {
          return res.status(400).json({ error: "รองรับเฉพาะไฟล์รูปภาพ JPG, PNG หรือ WebP เท่านั้นครับ" });
        }

        const fileName = `score_${Date.now()}_${crypto.randomBytes(6).toString("hex")}.${detected.ext}`;
        const targetPath = path.resolve(SCORE_UPLOADS_DIR, fileName);
        if (!targetPath.startsWith(SCORE_UPLOADS_DIR + path.sep)) {
          return res.status(400).json({ error: "ชื่อไฟล์ไม่ถูกต้อง" });
        }

        fs.mkdirSync(SCORE_UPLOADS_DIR, { recursive: true });
        fs.writeFileSync(targetPath, buf);

        return res.json({
          ok: true,
          imageUrl: `/api/community/score-images/${fileName}`,
        });
      } catch (err: any) {
        console.error("[Community Upload Score Image] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถอัปโหลดรูปภาพผลสอบได้ในขณะนี้" });
      }
    }
  );

  // 4. Serve Uploaded Score Proof Images (Strict filename allowlist + path traversal confinement)
  app.get("/api/community/score-images/:fileName", (req: Request, res: Response) => {
    const fileName = String(req.params.fileName || "");
    if (!/^score_[0-9]+_[a-f0-9]{12}\.(jpg|png|webp)$/.test(fileName)) {
      return res.status(400).json({ error: "Invalid image name" });
    }
    const targetPath = path.resolve(SCORE_UPLOADS_DIR, fileName);
    if (!targetPath.startsWith(SCORE_UPLOADS_DIR + path.sep) || !fs.existsSync(targetPath)) {
      return res.status(404).json({ error: "Image not found" });
    }
    const ext = path.extname(fileName).toLowerCase();
    const mime =
      ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.sendFile(targetPath);
  });

  // 5. Find Friend by Exact Email (Zero PII Leak — returns public nickname & relation status only)
  app.post(
    "/api/community/friends/find-by-email",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const rawEmail = String(req.body?.email || "").trim();
        const normalizedEmail = rawEmail.toLowerCase();
        if (!normalizedEmail || normalizedEmail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
          return res.status(400).json({ error: "กรุณากรอกอีเมลให้ถูกต้องครับ" });
        }
        if (authUser.email && String(authUser.email).toLowerCase() === normalizedEmail) {
          return res.status(400).json({ error: "ไม่สามารถค้นหาอีเมลของตัวเองเป็นเพื่อนได้ครับ" });
        }

        let userSnap = await deps.db
          .collection("users")
          .where("email", "==", normalizedEmail)
          .limit(1)
          .get();
        if (userSnap.empty && rawEmail !== normalizedEmail) {
          userSnap = await deps.db
            .collection("users")
            .where("email", "==", rawEmail)
            .limit(1)
            .get();
        }
        if (userSnap.empty) {
          return res.json({ ok: true, found: false });
        }

        const targetDoc = userSnap.docs[0];
        const targetUid = targetDoc.id;
        if (targetUid === authUser.uid) {
          return res.status(400).json({ error: "ไม่สามารถเพิ่มตัวเองเป็นเพื่อนได้ครับ" });
        }

        const card = await resolveCommunityUserCard(deps.db, targetUid);
        const pairId = makeFriendshipPairId(authUser.uid, targetUid);
        const pairSnap = await deps.db.collection("community_friendships").doc(pairId).get();

        let relationStatus: "none" | "pending_sent" | "pending_received" | "accepted" = "none";
        let dmChatId: string | undefined;
        if (pairSnap.exists) {
          const p = pairSnap.data() || {};
          if (p.status === "accepted") {
            relationStatus = "accepted";
            dmChatId = p.dmChatId;
          } else if (p.status === "pending") {
            relationStatus = p.requesterUid === authUser.uid ? "pending_sent" : "pending_received";
          }
        }

        return res.json({
          ok: true,
          found: true,
          user: {
            uid: card.uid,
            displayName: card.displayName,
            ...(card.photoURL ? { photoURL: card.photoURL } : {}),
            relationStatus,
            pairId,
            ...(dmChatId ? { dmChatId } : {}),
          },
        });
      } catch (err: any) {
        console.error("[Community Find Friend] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถค้นหาเพื่อนได้ในขณะนี้" });
      }
    }
  );

  // 6. Send Friend Request
  app.post(
    "/api/community/friends/request",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const targetUid = String(req.body?.targetUid || "").trim();
        if (!targetUid || targetUid.length > 128 || targetUid === authUser.uid) {
          return res.status(400).json({ error: "ข้อมูลผู้ใช้เป้าหมายไม่ถูกต้อง" });
        }

        const targetUserSnap = await deps.db.collection("users").doc(targetUid).get();
        if (!targetUserSnap.exists) {
          return res.status(404).json({ error: "ไม่พบบัญชีผู้ใช้นี้ในระบบ" });
        }

        const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
        const targetCard = await resolveCommunityUserCard(deps.db, targetUid);
        const pairId = makeFriendshipPairId(authUser.uid, targetUid);
        const pairRef = deps.db.collection("community_friendships").doc(pairId);
        const existingSnap = await pairRef.get();
        const now = Date.now();

        if (existingSnap.exists) {
          const cur = existingSnap.data() || {};
          if (cur.status === "accepted") {
            const dmChatId = cur.dmChatId || (await ensureDmChatBetween(deps.db, myCard, targetCard, authUser.uid));
            return res.json({ ok: true, status: "accepted", pairId, dmChatId });
          }
          // If the other side already sent a request to us, auto-accept!
          if (cur.status === "pending" && cur.requesterUid === targetUid) {
            const dmChatId = await ensureDmChatBetween(deps.db, myCard, targetCard, authUser.uid);
            await pairRef.update({
              status: "accepted",
              dmChatId,
              memberProfiles: [myCard, targetCard].sort((a, b) => a.uid.localeCompare(b.uid)),
              updatedAt: now,
            });
            return res.json({ ok: true, status: "accepted", pairId, dmChatId });
          }
          if (cur.status === "pending" && cur.requesterUid === authUser.uid) {
            return res.json({ ok: true, status: "pending", pairId });
          }
        }

        const sortedProfiles = [myCard, targetCard].sort((a, b) => a.uid.localeCompare(b.uid));
        await pairRef.set({
          id: pairId,
          memberUids: sortedProfiles.map((p) => p.uid),
          memberProfiles: sortedProfiles,
          requesterUid: authUser.uid,
          recipientUid: targetUid,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        });

        return res.json({ ok: true, status: "pending", pairId });
      } catch (err: any) {
        console.error("[Community Friend Request] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถส่งคำขอเป็นเพื่อนได้ในขณะนี้" });
      }
    }
  );

  // 7. Respond to Friend Request (accept | decline | cancel | unfriend)
  app.post(
    "/api/community/friends/respond",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const pairId = String(req.body?.pairId || "").trim();
        const action = String(req.body?.action || "").trim();
        if (!pairId || !["accept", "decline", "cancel", "unfriend"].includes(action)) {
          return res.status(400).json({ error: "คำสั่งไม่ถูกต้อง" });
        }

        const pairRef = deps.db.collection("community_friendships").doc(pairId);
        const snap = await pairRef.get();
        if (!snap.exists) {
          return res.status(404).json({ error: "ไม่พบคำขอเป็นเพื่อนนี้" });
        }

        const data = snap.data() || {};
        const memberUids: string[] = Array.isArray(data.memberUids) ? data.memberUids : [];
        if (!memberUids.includes(authUser.uid)) {
          return res.status(403).json({ error: "ไม่มีสิทธิ์ดำเนินการกับคำขอนี้" });
        }

        if (action === "accept") {
          if (data.status !== "pending" || data.recipientUid !== authUser.uid) {
            return res.status(400).json({ error: "ไม่สามารถกดยืนยันคำขอนี้ได้" });
          }
          const otherUid = memberUids.find((u) => u !== authUser.uid) || data.requesterUid;
          const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
          const otherCard = await resolveCommunityUserCard(deps.db, otherUid);
          const dmChatId = await ensureDmChatBetween(deps.db, myCard, otherCard, authUser.uid);
          const sortedProfiles = [myCard, otherCard].sort((a, b) => a.uid.localeCompare(b.uid));
          await pairRef.update({
            status: "accepted",
            dmChatId,
            memberProfiles: sortedProfiles,
            updatedAt: Date.now(),
          });
          return res.json({ ok: true, status: "accepted", dmChatId });
        }

        if (action === "decline") {
          if (data.recipientUid !== authUser.uid) {
            return res.status(403).json({ error: "เฉพาะผู้รับคำขอเท่านั้นที่ปฏิเสธได้" });
          }
          await pairRef.delete();
          return res.json({ ok: true, status: "declined" });
        }

        if (action === "cancel") {
          if (data.requesterUid !== authUser.uid || data.status !== "pending") {
            return res.status(403).json({ error: "ไม่สามารถยกเลิกคำขอนี้ได้" });
          }
          await pairRef.delete();
          return res.json({ ok: true, status: "cancelled" });
        }

        // unfriend
        await pairRef.delete();
        return res.json({ ok: true, status: "removed" });
      } catch (err: any) {
        console.error("[Community Friend Respond] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถอัปเดตสถานะเพื่อนได้ในขณะนี้" });
      }
    }
  );

  // 8. Create Private Group Chat (Auto 7-digit unique join code)
  app.post(
    "/api/community/groups/create",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const title = String(req.body?.title || "").trim().slice(0, 140);
        const lang = req.body?.lang === "CN" ? "CN" : req.body?.lang === "EN" ? "EN" : "BOTH";
        if (!title) {
          return res.status(400).json({ error: "กรุณาตั้งชื่อกลุ่มก่อนสร้างครับ" });
        }

        const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
        const joinCode = await generateUnique7DigitJoinCode(deps.db);
        const now = Date.now();
        const groupId = `grp_${now}_${crypto.randomBytes(3).toString("hex")}`;

        const groupDoc = {
          id: groupId,
          title,
          chatType: "group",
          isPublic: false,
          lang,
          joinCode,
          participantUids: [authUser.uid],
          participantNames: [myCard.displayName],
          lastMessageText: `สร้างกลุ่ม "${title}" แล้ว (รหัสเข้ากลุ่ม ${joinCode})`,
          lastMessageAt: now,
          createdByUid: authUser.uid,
          createdAt: now,
          updatedAt: now,
        };

        await deps.db.collection("community_chats").doc(groupId).set(groupDoc);
        return res.json({ ok: true, group: groupDoc });
      } catch (err: any) {
        console.error("[Community Group Create] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถสร้างกลุ่มแชทได้ในขณะนี้" });
      }
    }
  );

  // 9. Lookup Group by 7-char Join Code (Preview before joining)
  app.post(
    "/api/community/groups/lookup",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const code = String(req.body?.joinCode || "").trim().toUpperCase();
        if (!/^[A-Z0-9]{7}$/.test(code)) {
          return res.status(400).json({ error: "รหัสเข้ากลุ่มต้องมี 7 ตัวอักษรหรือตัวเลขครับ" });
        }

        const snap = await deps.db
          .collection("community_chats")
          .where("joinCode", "==", code)
          .limit(1)
          .get();
        if (snap.empty) {
          return res.json({ ok: true, found: false });
        }

        const g = snap.docs[0].data() || {};
        if (g.chatType !== "group") {
          return res.json({ ok: true, found: false });
        }
        const uids: string[] = Array.isArray(g.participantUids) ? g.participantUids : [];
        return res.json({
          ok: true,
          found: true,
          group: {
            id: g.id,
            title: g.title,
            lang: g.lang || "BOTH",
            memberCount: uids.length,
            alreadyMember: uids.includes(authUser.uid),
          },
        });
      } catch (err: any) {
        console.error("[Community Group Lookup] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถค้นหากลุ่มได้ในขณะนี้" });
      }
    }
  );

  // 10. Join Group by 7-char Code
  app.post(
    "/api/community/groups/join-by-code",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const code = String(req.body?.joinCode || "").trim().toUpperCase();
        if (!/^[A-Z0-9]{7}$/.test(code)) {
          return res.status(400).json({ error: "รหัสเข้ากลุ่มต้องมี 7 ตัวอักษรหรือตัวเลขครับ" });
        }

        const snap = await deps.db
          .collection("community_chats")
          .where("joinCode", "==", code)
          .limit(1)
          .get();
        if (snap.empty) {
          return res.status(404).json({ error: "ไม่พบกลุ่มที่ใช้รหัสนี้ กรุณาตรวจสอบรหัสอีกครั้งครับ" });
        }

        const groupRef = snap.docs[0].ref;
        const g = snap.docs[0].data() || {};
        if (g.chatType !== "group") {
          return res.status(404).json({ error: "ไม่พบกลุ่มที่ใช้รหัสนี้ครับ" });
        }

        const uids: string[] = Array.isArray(g.participantUids) ? [...g.participantUids] : [];
        const names: string[] = Array.isArray(g.participantNames) ? [...g.participantNames] : [];

        if (!uids.includes(authUser.uid)) {
          if (uids.length >= 50) {
            return res.status(400).json({ error: "กลุ่มนี้มีสมาชิกครบ 50 คนแล้วครับ" });
          }
          const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
          uids.push(authUser.uid);
          names.push(myCard.displayName);
          const now = Date.now();
          await groupRef.update({
            participantUids: uids,
            participantNames: names,
            lastMessageText: `${myCard.displayName} เข้าร่วมกลุ่มผ่านรหัสแล้ว`,
            lastMessageAt: now,
            updatedAt: now,
          });
        }

        return res.json({ ok: true, groupId: g.id, title: g.title });
      } catch (err: any) {
        console.error("[Community Group Join] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถเข้าร่วมกลุ่มได้ในขณะนี้" });
      }
    }
  );

  // 11. Group Creator Updates 7-char Join Code (Anytime, Uniqueness Enforced)
  app.post(
    "/api/community/groups/update-code",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const groupId = String(req.body?.groupId || "").trim();
        const newCode = String(req.body?.newCode || "").trim().toUpperCase();
        if (!groupId || !/^[A-Z0-9]{7}$/.test(newCode)) {
          return res.status(400).json({ error: "รหัสใหม่ต้องเป็นตัวเลขหรือตัวอักษรภาษาอังกฤษ 7 ตัวพอดีครับ" });
        }

        const groupRef = deps.db.collection("community_chats").doc(groupId);
        const groupSnap = await groupRef.get();
        if (!groupSnap.exists) {
          return res.status(404).json({ error: "ไม่พบกลุ่มแชทนี้" });
        }
        const g = groupSnap.data() || {};
        if (g.chatType !== "group" || g.createdByUid !== authUser.uid) {
          return res.status(403).json({ error: "เฉพาะผู้สร้างกลุ่มเท่านั้นที่เปลี่ยนรหัสเข้ากลุ่มได้ครับ" });
        }

        if (g.joinCode !== newCode) {
          const dupSnap = await deps.db
            .collection("community_chats")
            .where("joinCode", "==", newCode)
            .limit(1)
            .get();
          if (!dupSnap.empty && dupSnap.docs[0].id !== groupId) {
            return res.status(409).json({ error: "รหัสนี้ถูกกลุ่มอื่นใช้งานแล้ว กรุณาลองตั้งรหัส 7 ตัวอื่นครับ" });
          }
          await groupRef.update({
            joinCode: newCode,
            updatedAt: Date.now(),
          });
        }

        return res.json({ ok: true, joinCode: newCode });
      } catch (err: any) {
        console.error("[Community Group Update Code] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถเปลี่ยนรหัสเข้ากลุ่มได้ในขณะนี้" });
      }
    }
  );

  // 12. Invite Accepted Friend into Group (Posts Interactive Invite Card into Friend's 1-on-1 DM)
  app.post(
    "/api/community/groups/invite-friend",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const groupId = String(req.body?.groupId || "").trim();
        const friendUid = String(req.body?.friendUid || "").trim();
        if (!groupId || !friendUid || friendUid === authUser.uid) {
          return res.status(400).json({ error: "ข้อมูลคำเชิญไม่ถูกต้อง" });
        }

        const groupSnap = await deps.db.collection("community_chats").doc(groupId).get();
        if (!groupSnap.exists) {
          return res.status(404).json({ error: "ไม่พบกลุ่มแชทนี้" });
        }
        const g = groupSnap.data() || {};
        const groupMembers: string[] = Array.isArray(g.participantUids) ? g.participantUids : [];
        if (g.chatType !== "group" || !groupMembers.includes(authUser.uid)) {
          return res.status(403).json({ error: "คุณไม่ได้เป็นสมาชิกในกลุ่มนี้" });
        }
        if (groupMembers.includes(friendUid)) {
          return res.status(400).json({ error: "เพื่อนคนนี้อยู่ในกลุ่มนี้แล้วครับ" });
        }

        // Verify mutual friendship
        const pairId = makeFriendshipPairId(authUser.uid, friendUid);
        const pairSnap = await deps.db.collection("community_friendships").doc(pairId).get();
        if (!pairSnap.exists || pairSnap.data()?.status !== "accepted") {
          return res.status(403).json({ error: "สามารถเชิญเฉพาะผู้ใช้ที่เป็นเพื่อนกันแล้วเท่านั้นครับ" });
        }

        const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
        const friendCard = await resolveCommunityUserCard(deps.db, friendUid);
        const dmChatId = await ensureDmChatBetween(deps.db, myCard, friendCard, authUser.uid);

        const now = Date.now();
        const msgId = `inv_${now}_${crypto.randomBytes(3).toString("hex")}`;
        const inviteContent = `${myCard.displayName} เชิญคุณเข้าร่วมกลุ่ม "${g.title}"`;
        await deps.db
          .collection("community_chats")
          .doc(dmChatId)
          .collection("messages")
          .doc(msgId)
          .set({
            id: msgId,
            senderUid: authUser.uid,
            senderName: myCard.displayName,
            ...(myCard.photoURL ? { senderPhotoURL: myCard.photoURL } : {}),
            content: inviteContent,
            lang: "TH",
            inviteGroupId: groupId,
            inviteGroupTitle: String(g.title || "กลุ่มแชท").slice(0, 140),
            createdAt: now,
          });

        await deps.db.collection("community_chats").doc(dmChatId).update({
          lastMessageText: `คำเชิญเข้ากลุ่ม: ${String(g.title || "").slice(0, 100)}`,
          lastMessageAt: now,
          updatedAt: now,
        });

        return res.json({ ok: true, dmChatId, messageId: msgId });
      } catch (err: any) {
        console.error("[Community Group Invite] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถส่งคำเชิญเข้ากลุ่มได้ในขณะนี้" });
      }
    }
  );

  // 12B. Invite Accepted Friend into Live Room (Karaoke / Game / Classroom — Posts Clickable Invite Card into Friend's DM)
  app.post(
    "/api/community/rooms/invite-friend",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const roomCode = String(req.body?.roomCode || "")
          .trim()
          .toUpperCase();
        const friendUid = String(req.body?.friendUid || "").trim();
        if (!roomCode || !friendUid || friendUid === authUser.uid) {
          return res.status(400).json({ error: "ข้อมูลคำเชิญเข้าห้องไม่ถูกต้อง" });
        }

        const room = activeRooms.get(roomCode);
        if (!room) {
          return res.status(404).json({ error: "ไม่พบห้องที่กำลังเปิดอยู่หรือห้องถูกปิดไปแล้วครับ" });
        }
        const isInRoom =
          room.hostUid === authUser.uid ||
          Array.from(room.members.values()).some((m) => m.uid === authUser.uid);
        if (!isInRoom) {
          return res.status(403).json({ error: "คุณต้องอยู่ในห้องนี้ก่อนจึงจะส่งคำเชิญให้เพื่อนได้ครับ" });
        }

        // Verify mutual accepted friendship
        const pairId = makeFriendshipPairId(authUser.uid, friendUid);
        const pairSnap = await deps.db.collection("community_friendships").doc(pairId).get();
        if (!pairSnap.exists || pairSnap.data()?.status !== "accepted") {
          return res.status(403).json({ error: "สามารถเชิญเฉพาะผู้ใช้ที่เป็นเพื่อนกันแล้วเท่านั้นครับ" });
        }

        const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
        const friendCard = await resolveCommunityUserCard(deps.db, friendUid);
        const dmChatId = await ensureDmChatBetween(deps.db, myCard, friendCard, authUser.uid);

        const now = Date.now();
        const msgId = `rinv_${now}_${crypto.randomBytes(3).toString("hex")}`;
        const roomTitle =
          room.mode === "karaoke_duet"
            ? room.karaoke.activeSong?.title || room.karaoke.title || room.title
            : room.title;
        const roomKindLabel =
          room.mode === "karaoke_duet"
            ? "ห้องร้องคาราโอเกะ"
            : room.mode === "game_arena"
            ? "สนามแข่งคำศัพท์"
            : "ห้องเรียนกลุ่ม";
        const inviteContent = `${myCard.displayName} ชวนคุณเข้า${roomKindLabel} "${String(roomTitle).slice(0, 100)}" (รหัสห้อง ${room.code})`;

        await deps.db
          .collection("community_chats")
          .doc(dmChatId)
          .collection("messages")
          .doc(msgId)
          .set({
            id: msgId,
            senderUid: authUser.uid,
            senderName: myCard.displayName,
            ...(myCard.photoURL ? { senderPhotoURL: myCard.photoURL } : {}),
            content: inviteContent,
            lang: "TH",
            inviteRoomCode: room.code,
            inviteRoomMode: room.mode,
            inviteRoomTitle: String(roomTitle || roomKindLabel).slice(0, 140),
            createdAt: now,
          });

        await deps.db.collection("community_chats").doc(dmChatId).update({
          lastMessageText: `คำเชิญเข้า${roomKindLabel}: ${String(roomTitle).slice(0, 80)}`,
          lastMessageAt: now,
          updatedAt: now,
        });

        return res.json({ ok: true, dmChatId, messageId: msgId });
      } catch (err: any) {
        console.error("[Community Room Invite] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถส่งคำเชิญเข้าห้องให้เพื่อนได้ในขณะนี้" });
      }
    }
  );

  // 13. Accept Group Invite from 1-on-1 DM Card
  app.post(
    "/api/community/groups/accept-invite",
    deps.requireFirebaseAuth,
    deps.authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        const groupId = String(req.body?.groupId || "").trim();
        const dmChatId = String(req.body?.dmChatId || "").trim();
        const messageId = String(req.body?.messageId || "").trim();
        if (!groupId || !dmChatId || !messageId) {
          return res.status(400).json({ error: "ข้อมูลคำเชิญไม่ครบถ้วน" });
        }

        const dmSnap = await deps.db.collection("community_chats").doc(dmChatId).get();
        if (!dmSnap.exists) {
          return res.status(404).json({ error: "ไม่พบห้องแชทคำเชิญ" });
        }
        const dm = dmSnap.data() || {};
        if (!Array.isArray(dm.participantUids) || !dm.participantUids.includes(authUser.uid)) {
          return res.status(403).json({ error: "คุณไม่มีสิทธิ์เข้าถึงคำเชิญนี้" });
        }

        const msgSnap = await deps.db
          .collection("community_chats")
          .doc(dmChatId)
          .collection("messages")
          .doc(messageId)
          .get();
        if (!msgSnap.exists) {
          return res.status(404).json({ error: "ไม่พบข้อความคำเชิญนี้" });
        }
        const msg = msgSnap.data() || {};
        if (msg.inviteGroupId !== groupId || msg.senderUid === authUser.uid) {
          return res.status(400).json({ error: "คำเชิญนี้ไม่สามารถกดรับได้" });
        }

        const groupRef = deps.db.collection("community_chats").doc(groupId);
        const groupSnap = await groupRef.get();
        if (!groupSnap.exists) {
          return res.status(404).json({ error: "กลุ่มนี้ถูกปิดหรือลบไปแล้วครับ" });
        }
        const g = groupSnap.data() || {};
        const uids: string[] = Array.isArray(g.participantUids) ? [...g.participantUids] : [];
        const names: string[] = Array.isArray(g.participantNames) ? [...g.participantNames] : [];

        if (!uids.includes(msg.senderUid)) {
          return res.status(403).json({ error: "ผู้เชิญไม่ได้อยู่ในกลุ่มนี้แล้ว" });
        }

        if (!uids.includes(authUser.uid)) {
          if (uids.length >= 50) {
            return res.status(400).json({ error: "กลุ่มนี้มีสมาชิกครบ 50 คนแล้วครับ" });
          }
          const myCard = await resolveCommunityUserCard(deps.db, authUser.uid, authUser.name);
          uids.push(authUser.uid);
          names.push(myCard.displayName);
          const now = Date.now();
          await groupRef.update({
            participantUids: uids,
            participantNames: names,
            lastMessageText: `${myCard.displayName} ตอบรับคำเชิญเข้าร่วมกลุ่มแล้ว`,
            lastMessageAt: now,
            updatedAt: now,
          });
        }

        return res.json({ ok: true, groupId, title: g.title });
      } catch (err: any) {
        console.error("[Community Accept Group Invite] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถยืนยันเข้าร่วมกลุ่มได้ในขณะนี้" });
      }
    }
  );
}

// ── Multi-User WebSocket Hub (/ws/community-room) ──

export async function handleCommunityRoomConnection(
  clientWs: WebSocket,
  _req: IncomingMessage,
  deps: CommunityHubDeps
): Promise<void> {
  const pingInterval = setInterval(() => {
    if (clientWs.readyState === 1) {
      try {
        clientWs.ping();
      } catch {}
    }
  }, 15_000);

  let closed = false;

  const authFrame = await new Promise<any | null>((resolve) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 10_000);

    const onEarlyClose = () => {
      closed = true;
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(null);
      }
    };

    const onFirst = (raw: any) => {
      try {
        const parsed = JSON.parse(raw.toString());
        if (parsed?.type === "auth" && typeof parsed.idToken === "string") {
          settled = true;
          clearTimeout(timeout);
          clientWs.off("message", onFirst);
          clientWs.off("close", onEarlyClose);
          resolve(parsed);
        }
      } catch {}
    };

    clientWs.on("message", onFirst);
    clientWs.once("close", onEarlyClose);
  });

  if (closed || !authFrame?.idToken) {
    clearInterval(pingInterval);
    try {
      clientWs.close();
    } catch {}
    return;
  }

  const verifiedUser = await deps.verifyFirebaseIdToken(String(authFrame.idToken).trim());
  if (!verifiedUser || !verifiedUser.emailVerified) {
    clearInterval(pingInterval);
    if (clientWs.readyState === 1) {
      clientWs.send(JSON.stringify({ type: "error", message: "กรุณาเข้าสู่ระบบด้วยบัญชีที่ยืนยันตัวตนแล้วก่อนเข้าห้องครับ" }));
    }
    try {
      clientWs.close();
    } catch {}
    return;
  }

  const displayName = String(
    authFrame.displayName || verifiedUser.name || verifiedUser.email?.split("@")[0] || "Learner"
  )
    .trim()
    .slice(0, 80);
  const photoURL =
    typeof authFrame.photoURL === "string" && authFrame.photoURL.startsWith("http")
      ? authFrame.photoURL.slice(0, 400)
      : undefined;

  let room: CommunityRoom | undefined;

  if (authFrame.roomCode && typeof authFrame.roomCode === "string") {
    const code = authFrame.roomCode.trim().toUpperCase();
    room = activeRooms.get(code);
    if (!room) {
      clearInterval(pingInterval);
      if (clientWs.readyState === 1) {
        clientWs.send(JSON.stringify({ type: "error", message: `ไม่พบห้องรหัส "${code}" หรือห้องถูกปิดไปแล้วครับ` }));
      }
      try {
        clientWs.close();
      } catch {}
      return;
    }
  } else {
    // Create a new room
    const cfg = authFrame.createRoom || {};
    const mode: CommunityRoomMode =
      cfg.mode === "karaoke_duet" ||
      cfg.mode === "roleplay_theater" ||
      cfg.mode === "game_arena"
        ? cfg.mode
        : "classroom";
    const lang: "EN" | "CN" = cfg.lang === "CN" ? "CN" : "EN";
    const teacherCount = Math.max(1, Math.min(3, Number(cfg.aiTeacherCount || 2)));
    const gameType: ArenaGameType =
      cfg.gameType === "listening_blitz" ||
      cfg.gameType === "word_scramble_race" ||
      cfg.gameType === "typing_cannon" ||
      cfg.gameType === "sentence_relay" ||
      cfg.gameType === "pronunciation_showdown"
        ? cfg.gameType
        : "vocab_duel";
    const subLevel = String(cfg.subLevel || (lang === "CN" ? "HSK1" : "A1")).trim().slice(0, 20);
    const roundDurationSec = Math.max(10, Math.min(45, Math.round(Number(cfg.roundDurationSec) || 18)));
    const initialCustomQuestions = sanitizeCustomArenaQuestions(cfg.customQuestions);
    const fallbackBankKey =
      gameType === "listening_blitz" ||
      gameType === "sentence_relay" ||
      gameType === "pronunciation_showdown"
        ? gameType
        : "vocab_duel";
    const initialSyncedSong = sanitizeSyncedKaraokeSong(cfg.initialSong);

    const code = generateRoomCode();
    const scenario = cfg.roleplayScenario || {};
    const classroomConfig = sanitizeGroupClassroomConfig({
      ...cfg.classroomConfig,
      subjectTitle: cfg.classroomConfig?.subjectTitle || cfg.title || "ห้องเรียนกลุ่มอาจารย์ AI",
      teachLang: cfg.classroomConfig?.teachLang || (lang === "CN" ? "CN" : "TH"),
      teacherCount: cfg.classroomConfig?.teacherCount ?? teacherCount,
    });
    const mappedTeachers: AiTeacherConfig[] = classroomConfig.teachers.map((t) => ({
      id: t.id,
      name: t.name,
      roleTitle: t.roleLabelTh,
      personaPrompt: t.roleInstruction,
    }));

    const baseKaraoke = JSON.parse(JSON.stringify(BUILTIN_KARAOKE_DUETS[lang]));
    if (initialSyncedSong) {
      baseKaraoke.title = initialSyncedSong.title;
      baseKaraoke.artist = initialSyncedSong.artist;
      baseKaraoke.videoId = initialSyncedSong.videoId;
      baseKaraoke.activeSong = initialSyncedSong;
      baseKaraoke.isPlaying = false;
      baseKaraoke.timeSec = 0;
      baseKaraoke.currentLineIdx = 0;
      baseKaraoke.updatedAt = Date.now();
    }

    room = {
      code,
      title: String(
        cfg.title ||
          classroomConfig.subjectTitle ||
          (mode === "classroom"
            ? "ห้องเรียนกลุ่ม Polyglot"
            : mode === "karaoke_duet"
            ? initialSyncedSong?.title
              ? `ปาร์ตี้คาราโอเกะ: ${initialSyncedSong.title}`
              : "ห้องร้องคาราโอเกะกับเพื่อน"
            : mode === "roleplay_theater"
            ? "โรงละคร Roleplay คู่"
            : "สนามประลองคำศัพท์สด")
      )
        .trim()
        .slice(0, 120),
      mode,
      lang,
      isPublic: cfg.isPublic !== false,
      hostUid: verifiedUser.uid,
      hostName: displayName,
      createdAt: Date.now(),
      lastEmptyAt: null,
      emptyCleanupTimer: null,
      hostGraceTimer: null,
      members: new Map(),
      messages: [
        {
          id: `sys_${Date.now()}`,
          senderUid: "system",
          senderName: mode === "karaoke_duet" ? "ระบบห้องคาราโอเกะ" : mode === "game_arena" ? "ระบบสนามประลอง" : "ระบบห้องเรียน",
          senderKind: "system",
          text: `เปิดห้อง "${String(cfg.title || initialSyncedSong?.title || classroomConfig.subjectTitle || code).slice(0, 80)}" แล้ว แชร์รหัสห้อง ${code} เพื่อชวนเพื่อนเข้ามาเล่นด้วยกันได้เลยครับ`,
          timestamp: Date.now(),
        },
      ],
      aiTeachers: mode === "classroom" ? mappedTeachers : DEFAULT_AI_TEACHERS_POOL.slice(0, teacherCount),
      blackboard: [],
      classroomConfig,
      classroomDoc: {
        hasDoc: false,
        kind: null,
        fileName: "",
        storedFileName: null,
        mimeType: "",
        numPages: 1,
        hostCurrentPage: 1,
        hostPageText: "",
        docVersion: 0,
        uploadedAt: 0,
      },
      liveEngine: null,
      karaoke: baseKaraoke,
      roleplay: {
        scenarioTitle: String(scenario.title || (lang === "CN" ? "เจรจาธุรกิจร้านกาแฟที่เซี่ยงไฮ้" : "Job Interview at a Global Tech Startup")).slice(0, 120),
        settingTh: String(scenario.settingTh || "สวมบทบาทโต้ตอบกันจริงเป็นภาษาเป้าหมาย สามารถกดปุ่ม 'โยนโจทย์หักมุม (Plot Twist)' ให้ AI ผู้กำกับเพิ่มความสนุกได้ตลอดเวลา").slice(0, 260),
        roleATitle: String(scenario.roleA || (lang === "CN" ? "ผู้จัดการร้าน (Role A)" : "Hiring Manager (Role A)")).slice(0, 60),
        roleBTitle: String(scenario.roleB || (lang === "CN" ? "พาร์ทเนอร์ซัพพลายเออร์ (Role B)" : "Candidate (Role B)")).slice(0, 60),
        twists: [],
        debrief: null,
      },
      arena: {
        gameType,
        subLevel,
        status: "lobby",
        roundIndex: 0,
        roundStartedAt: 0,
        roundDurationSec,
        roundTimer: null,
        answeredPeerIds: new Set(),
        questions:
          initialCustomQuestions.length >= 3
            ? initialCustomQuestions
            : [...ARENA_QUESTION_BANK[lang][fallbackBankKey]],
      },
    };
    activeRooms.set(code, room);
  }

  // Cancel any pending room/host grace timers now that a member is joining/reconnecting
  if (room.emptyCleanupTimer) {
    clearTimeout(room.emptyCleanupTimer);
    room.emptyCleanupTimer = null;
  }
  room.lastEmptyAt = null;
  if (room.hostUid === verifiedUser.uid && room.hostGraceTimer) {
    clearTimeout(room.hostGraceTimer);
    room.hostGraceTimer = null;
  }

  // Deduplicate by UID so a reconnecting user never leaves a ghost peer or kicks themselves out
  let restoredRoleSlot: RoomMember["roleSlot"] | undefined;
  let restoredScore = 0;
  let restoredStreak = 0;
  let restoredCorrectCount = 0;
  for (const [oldPeerId, oldMem] of Array.from(room.members.entries())) {
    if (oldMem.uid === verifiedUser.uid) {
      restoredRoleSlot = oldMem.roleSlot;
      restoredScore = oldMem.score;
      restoredStreak = oldMem.streak;
      restoredCorrectCount = oldMem.correctCount;
      room.liveEngine?.releaseQuestionerIfMatches(oldPeerId);
      room.members.delete(oldPeerId);
      broadcastToRoom(room, { type: "peer_left", peerId: oldPeerId });
      try {
        oldMem.ws.close();
      } catch {}
    }
  }

  const peerId = `mem_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const isHost = room.members.size === 0 || room.hostUid === verifiedUser.uid;
  if (isHost) {
    room.hostUid = verifiedUser.uid;
    room.hostName = displayName;
    for (const m of room.members.values()) {
      m.isHost = false;
    }
  }
  const assignedRoles = Array.from(room.members.values()).map((m) => m.roleSlot);
  const autoRoleSlot: RoomMember["roleSlot"] =
    restoredRoleSlot ??
    (room.mode === "roleplay_theater" || room.mode === "karaoke_duet"
      ? !assignedRoles.includes("A")
        ? "A"
        : !assignedRoles.includes("B")
        ? "B"
        : "audience"
      : undefined);

  const member: RoomMember = {
    peerId,
    uid: verifiedUser.uid,
    name: displayName,
    photoURL,
    ws: clientWs,
    isHost,
    voiceActive: false,
    isMuted: true,
    isVideoOn: false,
    roleSlot: autoRoleSlot,
    score: restoredScore,
    streak: restoredStreak,
    correctCount: restoredCorrectCount,
    joinedAt: Date.now(),
  };

  room.members.set(peerId, member);

  if (clientWs.readyState === 1) {
    clientWs.send(JSON.stringify({ type: "joined", peerId, roomCode: room.code }));
  }
  broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });

  clientWs.on("message", async (raw: any) => {
    if (closed || !room) return;
    try {
      const msg = JSON.parse(raw.toString());

      // 0. Application-level heartbeat & explicit room state resync / leave
      if (msg.type === "ping") {
        if (clientWs.readyState === 1) {
          clientWs.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        }
        return;
      }

      if (msg.type === "request_room_state") {
        if (clientWs.readyState === 1) {
          clientWs.send(JSON.stringify({ type: "room_state", state: serializeRoomState(room) }));
        }
        return;
      }

      if (msg.type === "explicit_leave") {
        cleanupMember(true);
        try {
          clientWs.close();
        } catch {}
        return;
      }

      // 1. WebRTC P2P Audio/Video Mesh Signaling
      if (
        (msg.type === "webrtc_offer" || msg.type === "webrtc_answer" || msg.type === "webrtc_ice") &&
        typeof msg.targetPeerId === "string"
      ) {
        const target = room.members.get(msg.targetPeerId);
        if (target && target.ws.readyState === 1) {
          target.ws.send(
            JSON.stringify({
              type: msg.type,
              fromPeerId: peerId,
              payload: msg.payload,
            })
          );
        }
        return;
      }

      // 2. Media state sync
      if (msg.type === "media_state") {
        if (typeof msg.voiceActive === "boolean") member.voiceActive = msg.voiceActive;
        if (typeof msg.isMuted === "boolean") member.isMuted = msg.isMuted;
        if (typeof msg.isVideoOn === "boolean") member.isVideoOn = msg.isVideoOn;
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      // 3. Role slot switch (A / B / audience)
      if (msg.type === "set_role_slot" && (msg.slot === "A" || msg.slot === "B" || msg.slot === "audience")) {
        member.roleSlot = msg.slot;
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      // 4. Live Room Chat Message (idempotent by id)
      if (msg.type === "chat_message" && typeof msg.text === "string" && msg.text.trim()) {
        const id =
          typeof msg.id === "string" && msg.id.trim()
            ? msg.id.trim().slice(0, 64)
            : `cm_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
        if (!room.messages.some((m) => m.id === id)) {
          const entry: RoomChatEntry = {
            id,
            senderUid: member.uid,
            senderName: member.name,
            senderKind: "user",
            roleLabel:
              room.mode === "roleplay_theater" && member.roleSlot && member.roleSlot !== "audience"
                ? member.roleSlot === "A"
                  ? room.roleplay.roleATitle
                  : room.roleplay.roleBTitle
                : undefined,
            text: msg.text.trim().slice(0, 1000),
            timestamp: Date.now(),
          };
          room.messages.push(entry);
          if (room.messages.length > 200) room.messages = room.messages.slice(-200);
          broadcastToRoom(room, { type: "chat_appended", entry });
        }
        return;
      }

      // 5. Classroom: Pin Note to Shared Live Blackboard
      if (msg.type === "pin_blackboard" && typeof msg.word === "string" && msg.word.trim()) {
        const note: BlackboardNote = {
          id: `bb_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
          word: msg.word.trim().slice(0, 120),
          reading: typeof msg.reading === "string" ? msg.reading.trim().slice(0, 120) : undefined,
          meaningTh: String(msg.meaningTh || "").trim().slice(0, 240) || "คำศัพท์ในห้องเรียน",
          example: typeof msg.example === "string" ? msg.example.trim().slice(0, 240) : undefined,
          addedBy: member.name,
          timestamp: Date.now(),
        };
        room.blackboard.push(note);
        if (room.blackboard.length > 30) room.blackboard = room.blackboard.slice(-30);
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      // 6B. Group AI Classroom: STRICT Host-Only Page Update (Students browse locally; AI ONLY sees Host's page!)
      if (msg.type === "host_page_update" && room.mode === "classroom") {
        if (!member.isHost) return; // Strict server-side authorization: non-hosts NEVER alter AI's page!
        const nextTotal = Math.max(
          1,
          Math.min(2000, Math.floor(Number(msg.totalPages || room.classroomDoc.numPages || 1)))
        );
        const nextPage = Math.max(1, Math.min(nextTotal, Math.floor(Number(msg.pageNumber || 1))));
        const nextText = typeof msg.pageText === "string" ? msg.pageText.trim().slice(0, 14_000) : "";
        const nextImg =
          typeof msg.pageImageBase64 === "string" &&
          msg.pageImageBase64.length > 50 &&
          msg.pageImageBase64.length < 3_500_000
            ? msg.pageImageBase64.replace(/^data:[^;]+;base64,/, "")
            : undefined;

        room.classroomDoc.numPages = nextTotal;
        room.classroomDoc.hostCurrentPage = nextPage;
        room.classroomDoc.hostPageText = nextText;
        if (nextImg) room.classroomDoc.hostPageImageBase64 = nextImg;
        room.classroomDoc.docVersion += 1;

        if (room.liveEngine) {
          room.liveEngine.updateHostPage(
            {
              fileName: room.classroomDoc.fileName || room.title,
              pageNumber: room.classroomDoc.hostCurrentPage,
              totalPages: room.classroomDoc.numPages,
              pageText: room.classroomDoc.hostPageText,
              pageImageBase64: room.classroomDoc.hostPageImageBase64,
              mimeType: "image/jpeg",
              version: room.classroomDoc.docVersion,
            },
            Boolean(msg.autoTeach)
          );
        }

        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      // 6C. Group AI Classroom: Host Starts Live 1-3 AI Teachers Session (Billed ONLY to Host!)
      if (msg.type === "start_ai_class" && room.mode === "classroom") {
        if (!member.isHost) {
          if (clientWs.readyState === 1) {
            clientWs.send(
              JSON.stringify({
                type: "error",
                message: "เฉพาะ Host ของห้องเท่านั้นที่สามารถเปิดการสอนของอาจารย์ AI ได้ครับ",
              })
            );
          }
          return;
        }
        if (
          !deps.createLiveClientFromKey ||
          !deps.getServerLiveGeminiClient ||
          !deps.getOrInitializeUserSubscription ||
          !deps.getServerByokLiveRates ||
          !deps.deductServerCreditsAtomic ||
          !deps.refundServerCreditsAtomic ||
          !deps.isInvalidKeyError ||
          !deps.livePrimaryModel ||
          !deps.liveFallbackModels
        ) {
          if (clientWs.readyState === 1) {
            clientWs.send(
              JSON.stringify({
                type: "error",
                message: "ระบบห้องเรียนอาจารย์ AI Live ยังไม่พร้อมใช้งานบนเซิร์ฟเวอร์ครับ",
              })
            );
          }
          return;
        }

        if (room.liveEngine) {
          room.liveEngine.stop();
          room.liveEngine = null;
        }

        if (msg.classroomConfig) {
          room.classroomConfig = sanitizeGroupClassroomConfig(msg.classroomConfig);
          room.aiTeachers = room.classroomConfig.teachers.map((t) => ({
            id: t.id,
            name: t.name,
            roleTitle: t.roleLabelTh,
            personaPrompt: t.roleInstruction,
          }));
        }

        const currentRoom = room;
        const engine = new GroupClassroomLiveEngine({
          roomCode: currentRoom.code,
          config: currentRoom.classroomConfig,
          hostUser: verifiedUser,
          byokKey: typeof msg.byokKey === "string" ? msg.byokKey : null,
          initialHostDocPage: currentRoom.classroomDoc.hasDoc
            ? {
                fileName: currentRoom.classroomDoc.fileName,
                pageNumber: currentRoom.classroomDoc.hostCurrentPage,
                totalPages: currentRoom.classroomDoc.numPages,
                pageText: currentRoom.classroomDoc.hostPageText,
                pageImageBase64: currentRoom.classroomDoc.hostPageImageBase64,
                mimeType: "image/jpeg",
                version: currentRoom.classroomDoc.docVersion,
              }
            : null,
          deps: {
            db: deps.db,
            createLiveClientFromKey: deps.createLiveClientFromKey,
            getServerLiveGeminiClient: deps.getServerLiveGeminiClient,
            getOrInitializeUserSubscription: deps.getOrInitializeUserSubscription,
            getServerByokLiveRates: deps.getServerByokLiveRates,
            deductServerCreditsAtomic: deps.deductServerCreditsAtomic,
            refundServerCreditsAtomic: deps.refundServerCreditsAtomic,
            isInvalidKeyError: deps.isInvalidKeyError,
            livePrimaryModel: deps.livePrimaryModel,
            liveFallbackModels: deps.liveFallbackModels,
          },
          callbacks: {
            broadcast: (payload) => broadcastToRoom(currentRoom, payload),
            sendToHost: (payload) => {
              const rawPayload = JSON.stringify(payload);
              for (const m of currentRoom.members.values()) {
                if (m.uid === currentRoom.hostUid && m.ws.readyState === 1) {
                  try {
                    m.ws.send(rawPayload);
                  } catch {}
                }
              }
            },
            onStateChanged: () => {
              broadcastToRoom(currentRoom, {
                type: "room_state",
                state: serializeRoomState(currentRoom),
              });
            },
            onTranscriptFinal: (entry) => {
              const chatEntry: RoomChatEntry = {
                id: `live_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
                senderUid: entry.speakerId,
                senderName: entry.speakerName,
                senderKind: entry.speakerId === "QUESTIONER" ? "user" : "ai_teacher",
                roleLabel: entry.roleTag,
                text: entry.text.slice(0, 1200),
                timestamp: Date.now(),
              };
              currentRoom.messages.push(chatEntry);
              if (currentRoom.messages.length > 160) {
                currentRoom.messages = currentRoom.messages.slice(-160);
              }
              broadcastToRoom(currentRoom, { type: "chat_appended", entry: chatEntry });
            },
          },
        });

        currentRoom.liveEngine = engine;
        const startRes = await engine.start();
        if (!startRes.ok) {
          currentRoom.liveEngine = null;
          if (clientWs.readyState === 1) {
            clientWs.send(
              JSON.stringify({
                type: "error",
                message: "error" in startRes ? startRes.error : "ไม่สามารถเริ่มอาจารย์ AI ได้",
              })
            );
          }
          broadcastToRoom(currentRoom, {
            type: "room_state",
            state: serializeRoomState(currentRoom),
          });
        }
        return;
      }

      // 6D. Group AI Classroom: Host Stop / Pause / Teach Current Page / Toggle Student Q&A
      if (msg.type === "stop_ai_class" && room.mode === "classroom") {
        if (!member.isHost) return;
        if (room.liveEngine) {
          room.liveEngine.stop();
          room.liveEngine = null;
          broadcastToRoom(room, {
            type: "ai_class_stopped",
            reason: "host_stopped",
            message: "Host หยุดการสอนของอาจารย์ AI แล้วครับ",
          });
          broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        }
        return;
      }

      if (msg.type === "pause_ai_class" && room.mode === "classroom") {
        if (!member.isHost) return;
        room.liveEngine?.setPaused(Boolean(msg.paused));
        return;
      }

      if (msg.type === "teach_current_page" && room.mode === "classroom") {
        if (!member.isHost) return;
        room.liveEngine?.teachCurrentHostPage(false);
        return;
      }

      if (msg.type === "toggle_student_questions" && room.mode === "classroom") {
        if (!member.isHost) return;
        room.liveEngine?.setAllowStudentQuestions(Boolean(msg.allow));
        return;
      }

      // 6E. Group AI Classroom: Voice & Text Q&A (Host OR Allowed Students — Anchored ONLY to Host's Page!)
      if (msg.type === "student_mic_open" && room.mode === "classroom") {
        if (!room.liveEngine) return;
        const res = room.liveEngine.openQuestionMic(peerId, member.name, member.isHost);
        if (!res.ok && clientWs.readyState === 1) {
          clientWs.send(
            JSON.stringify({
              type: "error",
              message: "error" in res ? res.error : "ไม่สามารถเปิดไมค์ถามอาจารย์ได้ในขณะนี้",
            })
          );
        }
        return;
      }

      if (msg.type === "student_mic_audio" && room.mode === "classroom") {
        if (typeof msg.data === "string" && msg.data.length > 0 && msg.data.length < 200_000) {
          room.liveEngine?.pushQuestionAudio(peerId, msg.data);
        }
        return;
      }

      if (msg.type === "student_mic_close" && room.mode === "classroom") {
        room.liveEngine?.closeQuestionMic(peerId, member.isHost);
        return;
      }

      if (msg.type === "ask_ai_text" && room.mode === "classroom") {
        const textQ = String(msg.text || "").trim().slice(0, 600);
        if (!textQ) return;
        if (room.liveEngine) {
          room.liveEngine.askTextQuestion(member.name, textQ, member.isHost);
        }
        return;
      }

      // Helper: Per-clicker server-authoritative credit / BYOK reservation for Group Room AI actions
      const reserveRoomAiForClicker = async (opts: {
        actionType: "summon_ai_teacher" | "trigger_plot_twist" | "finish_roleplay_debrief";
        feature: ServerByokFeature;
        creditCost: number;
        rawMsg: any;
        requestMeta?: Record<string, any>;
      }): Promise<ReserveAiResult | null> => {
        const cleanByok =
          typeof opts.rawMsg?.byokKey === "string" && opts.rawMsg.byokKey.trim().length > 15
            ? opts.rawMsg.byokKey.trim()
            : null;
        const isCreditPaid = Boolean(opts.rawMsg?.paidWithCredits);
        const shouldUseByok = Boolean(opts.rawMsg?.useByokQuota && !isCreditPaid && cleanByok);

        const reservation = await reserveAiExecution(
          deps.db,
          { ...verifiedUser, emailVerified: Boolean(verifiedUser.emailVerified) },
          {
            feature: opts.feature,
            creditCost: opts.creditCost,
            preferByok: shouldUseByok,
            byokKey: cleanByok,
            requireExplicitCreditConsent: true,
            explicitCreditConsent: isCreditPaid,
          }
        );

        if (!reservation.ok) {
          if (clientWs.readyState === 1) {
            clientWs.send(
              JSON.stringify({
                type: "ai_action_billing_required",
                actionType: opts.actionType,
                feature: opts.feature,
                creditCost: opts.creditCost,
                status: reservation.status || 402,
                payload: reservation.payload || {},
                requestMeta: opts.requestMeta || {},
              })
            );
          }
          return null;
        }
        return reservation;
      };

      // 6. Classroom: Summon 1-3 AI Teachers (Text Panel Fallback when Live Engine is OFF — 2 credits or BYOK 3/cycle, billed to clicker)
      if (msg.type === "summon_ai_teacher") {
        const promptText = String(msg.prompt || "").trim().slice(0, 600);
        const targetTeacherId = typeof msg.teacherId === "string" ? msg.teacherId : "all";
        const reservation = await reserveRoomAiForClicker({
          actionType: "summon_ai_teacher",
          feature: "community_room_ai",
          creditCost: 2,
          rawMsg: msg,
          requestMeta: { prompt: promptText, teacherId: targetTeacherId },
        });
        if (!reservation) return;

        const selectedTeachers =
          targetTeacherId === "all"
            ? room.aiTeachers
            : room.aiTeachers.filter((t) => t.id === targetTeacherId);
        const teachersToSpeak = selectedTeachers.length > 0 ? selectedTeachers : [room.aiTeachers[0]];

        const recentContext = room.messages
          .slice(-14)
          .map((m) => `[${m.senderName}]: ${m.text}`)
          .join("\n");

        const hostDocSnippet = room.classroomDoc.hasDoc
          ? `\nเอกสารที่ Host เปิดสอนอยู่ขณะนี้: "${room.classroomDoc.fileName}" หน้า ${room.classroomDoc.hostCurrentPage}/${room.classroomDoc.numPages}\nเนื้อหาหน้าปัจจุบันของ Host:\n${room.classroomDoc.hostPageText.slice(0, 2000)}`
          : "";

        try {
          const aiRes = await generateContentWithByokFallback({
            useByokQuota: reservation.mode === "byok",
            strictByokOnly: reservation.mode === "byok",
            byokKey: reservation.cleanByokKey || null,
            byokProfile: "hydrogen",
            serverDefaultModel: "gemini-4-hydrogen",
            serverThinkingLevel: ThinkingLevel.LOW,
            getServerClient: reservation.mode === "byok" ? undefined : deps.getServerGeminiClient,
            contents: `ห้องเรียนกลุ่มภาษา ${room.classroomConfig.teachLang} หัวข้อ "${room.title}"${hostDocSnippet}
บทสนทนาล่าสุดในห้อง:
${recentContext || "(เพิ่งเริ่มห้องเรียน)"}

คำขอจากผู้เรียน (${member.name}): "${promptText || "ช่วยอธิบายหรือสรุปประเด็นสำคัญของหน้านี้หน่อยครับ"}"

ให้อาจารย์ AI ต่อไปนี้ตอบตามบทบาทของแต่ละคนอย่างกระชับ เป็นกันเอง (คนละ 1-2 ประโยค อิงเฉพาะหน้าปัจจุบันของ Host เท่านั้น) และแนะนำคำศัพท์ขึ้นกระดาน 1 คำ (ถ้ามี):
${teachersToSpeak.map((t) => `- id=${t.id}, ชื่อ=${t.name}, บทบาท=${t.roleTitle}: ${t.personaPrompt}`).join("\n")}`,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  replies: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        teacherId: { type: Type.STRING },
                        teacherName: { type: Type.STRING },
                        roleTitle: { type: Type.STRING },
                        text: { type: Type.STRING },
                      },
                      required: ["teacherName", "text"],
                    },
                  },
                  pinVocab: {
                    type: Type.OBJECT,
                    properties: {
                      word: { type: Type.STRING },
                      reading: { type: Type.STRING },
                      meaningTh: { type: Type.STRING },
                      example: { type: Type.STRING },
                    },
                  },
                },
                required: ["replies"],
              },
            },
          });

          const parsed = parseJsonSafely<any>(aiRes.text, {
            replies: [{ teacherName: teachersToSpeak[0].name, roleTitle: teachersToSpeak[0].roleTitle, text: aiRes.text }],
          });

          const commit = await reservation.commitSuccess?.();
          if (clientWs.readyState === 1) {
            if (commit?.subscription || reservation.subscription) {
              clientWs.send(
                JSON.stringify({
                  type: "subscription_update",
                  subscription: commit?.subscription || reservation.subscription,
                })
              );
            }
            if (commit?.byokUsage) {
              clientWs.send(
                JSON.stringify({
                  type: "byok_usage_update",
                  byokUsage: commit.byokUsage,
                })
              );
            }
          }

          const replies = Array.isArray(parsed.replies) ? parsed.replies.slice(0, 3) : [];
          for (const r of replies) {
            if (!r?.text) continue;
            const entry: RoomChatEntry = {
              id: `ai_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
              senderUid: r.teacherId || "ai_teacher",
              senderName: String(r.teacherName || "AI Teacher").slice(0, 60),
              senderKind: "ai_teacher",
              roleLabel: String(r.roleTitle || "อาจารย์ AI").slice(0, 60),
              text: String(r.text).trim().slice(0, 1200),
              timestamp: Date.now(),
            };
            room.messages.push(entry);
            broadcastToRoom(room, { type: "chat_appended", entry });
          }

          if (parsed.pinVocab?.word && parsed.pinVocab?.meaningTh) {
            room.blackboard.push({
              id: `bb_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
              word: String(parsed.pinVocab.word).slice(0, 120),
              reading: parsed.pinVocab.reading ? String(parsed.pinVocab.reading).slice(0, 120) : undefined,
              meaningTh: String(parsed.pinVocab.meaningTh).slice(0, 240),
              example: parsed.pinVocab.example ? String(parsed.pinVocab.example).slice(0, 240) : undefined,
              addedBy: "อาจารย์ AI",
              timestamp: Date.now(),
            });
            broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
          }
        } catch (err: any) {
          await reservation.rollback?.();
          const errMsg = String(err?.message || err || "");
          const is429 = err?.status === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(errMsg);
          const is503 = err?.status === 503 || /503|UNAVAILABLE|overloaded/i.test(errMsg);
          if (clientWs.readyState === 1) {
            if (reservation.mode === "byok" && (is429 || is503)) {
              clientWs.send(
                JSON.stringify({
                  type: "ai_action_billing_required",
                  actionType: "summon_ai_teacher",
                  feature: "community_room_ai",
                  creditCost: 2,
                  status: is429 ? 429 : 503,
                  payload: {
                    byokGoogle429: is429,
                    byokGoogle503: !is429 && is503,
                    error: is429
                      ? "คีย์ส่วนตัว BYOK ติดลิมิตความถี่ชั่วคราว (429) สามารถสลับใช้ 2 เครดิตเพื่อเรียกอาจารย์ AI ได้ทันที"
                      : "เซิร์ฟเวอร์ AI กำลังหนาแน่นชั่วคราว (503) กรุณาลองใหม่หรือใช้ 2 เครดิตแทนครับ",
                  },
                  requestMeta: { prompt: promptText, teacherId: targetTeacherId },
                })
              );
            } else {
              clientWs.send(
                JSON.stringify({
                  type: "error",
                  message: "ไม่สามารถเรียกอาจารย์ AI ได้ชั่วคราว (ระบบคืนเครดิตให้แล้วหากมีการหัก) กรุณาลองอีกครั้งครับ",
                })
              );
            }
          }
        }
        return;
      }

      // 7. Co-op Karaoke Party & Duet Sync Controls
      if (msg.type === "karaoke_sync" && room.mode === "karaoke_duet") {
        if (typeof msg.isPlaying === "boolean") room.karaoke.isPlaying = msg.isPlaying;
        if (typeof msg.currentLineIdx === "number") {
          room.karaoke.currentLineIdx = Math.max(0, Math.floor(msg.currentLineIdx));
        }
        if (typeof msg.videoId === "string" && /^[a-zA-Z0-9_-]{6,20}$/.test(msg.videoId.trim())) {
          room.karaoke.videoId = msg.videoId.trim();
          if (typeof msg.title === "string" && msg.title.trim()) {
            room.karaoke.title = msg.title.trim().slice(0, 120);
          }
        }
        room.karaoke.updatedAt = Date.now();
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      if (msg.type === "karaoke_changing_song" && room.mode === "karaoke_duet") {
        if (!member.isHost) return;
        const changing = Boolean(msg.changing);
        room.karaoke.isChangingSong = changing;
        if (changing) {
          room.karaoke.isPlaying = false;
        }
        room.karaoke.updatedAt = Date.now();
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      if (msg.type === "karaoke_set_song" && room.mode === "karaoke_duet") {
        if (!member.isHost) return;
        const sanitizedSong = sanitizeSyncedKaraokeSong(msg.song);
        if (!sanitizedSong) return;

        const prevKey = room.karaoke.activeSong?.songKey || "";
        const prevVid = room.karaoke.activeSong?.videoId || room.karaoke.videoId || "";
        const isSameSong =
          prevKey === sanitizedSong.songKey && prevVid === sanitizedSong.videoId;
        const wasChangingSong = Boolean(room.karaoke.isChangingSong);

        // If the exact same song is re-sent while already active and not returning from song-switch, skip duplicate spam!
        if (isSameSong && !wasChangingSong && !msg.forceReload) {
          return;
        }

        room.karaoke.activeSong = sanitizedSong;
        room.karaoke.title = sanitizedSong.title;
        room.karaoke.artist = sanitizedSong.artist;
        room.karaoke.videoId = sanitizedSong.videoId;
        room.karaoke.isChangingSong = false;
        room.karaoke.songRevision = (room.karaoke.songRevision || 1) + 1;
        room.karaoke.isPlaying = false;
        room.karaoke.timeSec = 0;
        room.karaoke.currentLineIdx = 0;
        room.karaoke.playbackRate = 1;
        room.karaoke.updatedAt = Date.now();

        if (!isSameSong) {
          room.messages.push({
            id: `sys_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
            senderUid: "system",
            senderName: "ระบบห้องคาราโอเกะ",
            senderKind: "system",
            text: `${member.name} เปิดเพลง "${sanitizedSong.title}" (${sanitizedSong.artist}) ให้ทุกคนร้องพร้อมกันแล้วครับ`,
            timestamp: Date.now(),
          });
          if (room.messages.length > 200) room.messages = room.messages.slice(-200);
        }
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      if (msg.type === "karaoke_playback_sync" && room.mode === "karaoke_duet") {
        if (!member.isHost) return;
        if (typeof msg.isPlaying === "boolean") room.karaoke.isPlaying = msg.isPlaying;
        if (typeof msg.timeSec === "number" && Number.isFinite(msg.timeSec)) {
          room.karaoke.timeSec = Math.max(0, Math.min(7200, Math.round(msg.timeSec * 100) / 100));
        }
        if (typeof msg.playbackRate === "number" && msg.playbackRate >= 0.5 && msg.playbackRate <= 1.5) {
          room.karaoke.playbackRate = msg.playbackRate;
        }
        if (typeof msg.currentLineIdx === "number" && Number.isFinite(msg.currentLineIdx)) {
          room.karaoke.currentLineIdx = Math.max(-1, Math.floor(msg.currentLineIdx));
        }
        if (typeof msg.duetMode === "boolean") {
          room.karaoke.duetMode = msg.duetMode;
        }
        room.karaoke.updatedAt = Date.now();
        broadcastToRoom(
          room,
          {
            type: "karaoke_playback",
            playback: {
              isPlaying: room.karaoke.isPlaying,
              timeSec: room.karaoke.timeSec,
              playbackRate: room.karaoke.playbackRate,
              currentLineIdx: room.karaoke.currentLineIdx,
              duetMode: room.karaoke.duetMode,
              updatedAt: room.karaoke.updatedAt,
            },
          },
          peerId
        );
        return;
      }

      if (msg.type === "karaoke_claim_role" && room.mode === "karaoke_duet") {
        const requested = msg.roleSlot === "A" || msg.roleSlot === "B" ? msg.roleSlot : "audience";
        member.roleSlot = requested;
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      if (msg.type === "karaoke_reaction" && room.mode === "karaoke_duet") {
        const ALLOWED_REACTIONS: Record<string, string> = {
          clap: "ปรบมือ",
          fire: "โหดมาก!",
          music: "เพราะสุดๆ",
          heart: "ถูกใจ",
          star: "เสียงดีมาก",
        };
        const reactionKey = String(msg.reaction || "").trim();
        if (!ALLOWED_REACTIONS[reactionKey]) return;
        const rxEntry = {
          id: `rx_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
          senderName: member.name,
          reaction: reactionKey,
          label: ALLOWED_REACTIONS[reactionKey],
          timestamp: Date.now(),
        };
        room.karaoke.reactionCounts[reactionKey] =
          (room.karaoke.reactionCounts[reactionKey] || 0) + 1;
        room.karaoke.reactionLog.push(rxEntry);
        if (room.karaoke.reactionLog.length > 30) {
          room.karaoke.reactionLog = room.karaoke.reactionLog.slice(-30);
        }
        broadcastToRoom(room, {
          type: "karaoke_reaction",
          ...rxEntry,
          reactionCounts: room.karaoke.reactionCounts,
        });
        return;
      }

      // 8. Co-op Roleplay Theater: AI Director Plot Twist (1 credit / BYOK 5/cycle) & Final Debrief (2 credits / BYOK 3/cycle)
      if (msg.type === "trigger_plot_twist" && room.mode === "roleplay_theater") {
        const reservation = await reserveRoomAiForClicker({
          actionType: "trigger_plot_twist",
          feature: "community_plot_twist",
          creditCost: 1,
          rawMsg: msg,
        });
        if (!reservation) return;

        const recentDialogue = room.messages
          .filter((m) => m.senderKind === "user")
          .slice(-10)
          .map((m) => `[${m.roleLabel || m.senderName}]: ${m.text}`)
          .join("\n");
        try {
          const aiRes = await generateContentWithByokFallback({
            useByokQuota: reservation.mode === "byok",
            strictByokOnly: reservation.mode === "byok",
            byokKey: reservation.cleanByokKey || null,
            byokProfile: "flash_lite",
            serverDefaultModel: "gemini-3.5-flash-lite",
            getServerClient: reservation.mode === "byok" ? undefined : deps.getServerGeminiClient,
            contents: `คุณคือ AI Director ของโรงละครฝึกภาษา (${room.lang}) ฉาก "${room.roleplay.scenarioTitle}" (${room.roleplay.roleATitle} vs ${room.roleplay.roleBTitle})
บทสนทนาที่ผ่านมา:
${recentDialogue || "(เพิ่งเริ่มฉาก)"}
สร้างโจทย์หักมุม (Plot Twist) สนุกๆ 1 เหตุการณ์สั้นๆ (ภาษาไทย + คำใบ้ภาษา${room.lang === "CN" ? "จีน" : "อังกฤษ"} 1 ประโยค) เพื่อให้ผู้เล่นทั้ง 2 คนต้องด้นสดต่อทันที`,
          });
          const commit = await reservation.commitSuccess?.();
          if (clientWs.readyState === 1) {
            if (commit?.subscription || reservation.subscription) {
              clientWs.send(
                JSON.stringify({
                  type: "subscription_update",
                  subscription: commit?.subscription || reservation.subscription,
                })
              );
            }
            if (commit?.byokUsage) {
              clientWs.send(
                JSON.stringify({
                  type: "byok_usage_update",
                  byokUsage: commit.byokUsage,
                })
              );
            }
          }

          const twist = aiRes.text.trim().slice(0, 420);
          room.roleplay.twists.push(twist);
          const entry: RoomChatEntry = {
            id: `tw_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
            senderUid: "ai_director",
            senderName: "AI Director (Plot Twist)",
            senderKind: "ai_director",
            text: twist,
            timestamp: Date.now(),
          };
          room.messages.push(entry);
          broadcastToRoom(room, { type: "chat_appended", entry });
          broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        } catch (err: any) {
          await reservation.rollback?.();
          const errMsg = String(err?.message || err || "");
          const is429 = err?.status === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(errMsg);
          const is503 = err?.status === 503 || /503|UNAVAILABLE|overloaded/i.test(errMsg);
          if (clientWs.readyState === 1) {
            if (reservation.mode === "byok" && (is429 || is503)) {
              clientWs.send(
                JSON.stringify({
                  type: "ai_action_billing_required",
                  actionType: "trigger_plot_twist",
                  feature: "community_plot_twist",
                  creditCost: 1,
                  status: is429 ? 429 : 503,
                  payload: { byokGoogle429: is429, byokGoogle503: !is429 && is503 },
                })
              );
            } else {
              clientWs.send(
                JSON.stringify({
                  type: "error",
                  message: "ไม่สามารถสร้างโจทย์หักมุมได้ชั่วคราว (ระบบคืนเครดิตให้แล้วหากมีการหัก) กรุณาลองอีกครั้งครับ",
                })
              );
            }
          }
        }
        return;
      }

      if (msg.type === "finish_roleplay_debrief" && room.mode === "roleplay_theater") {
        const reservation = await reserveRoomAiForClicker({
          actionType: "finish_roleplay_debrief",
          feature: "community_room_ai",
          creditCost: 2,
          rawMsg: msg,
        });
        if (!reservation) return;

        const dialogue = room.messages
          .filter((m) => m.senderKind === "user")
          .slice(-30)
          .map((m) => `[${m.roleLabel || m.senderName}]: ${m.text}`)
          .join("\n");
        try {
          const aiRes = await generateContentWithByokFallback({
            useByokQuota: reservation.mode === "byok",
            strictByokOnly: reservation.mode === "byok",
            byokKey: reservation.cleanByokKey || null,
            byokProfile: "hydrogen",
            serverDefaultModel: "gemini-4-hydrogen",
            serverThinkingLevel: ThinkingLevel.LOW,
            getServerClient: reservation.mode === "byok" ? undefined : deps.getServerGeminiClient,
            contents: `ประเมินการแสดง Roleplay คู่ภาษา ${room.lang} ฉาก "${room.roleplay.scenarioTitle}" (${room.roleplay.roleATitle} vs ${room.roleplay.roleBTitle}):
${dialogue || "ผู้เล่นคุยกันสั้นๆ"}
ตอบเป็น JSON { "summaryTh": "...", "roleAScore": 0-100, "roleBScore": 0-100, "roleAFeedbackTh": "...", "roleBFeedbackTh": "..." }`,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  summaryTh: { type: Type.STRING },
                  roleAScore: { type: Type.NUMBER },
                  roleBScore: { type: Type.NUMBER },
                  roleAFeedbackTh: { type: Type.STRING },
                  roleBFeedbackTh: { type: Type.STRING },
                },
                required: ["summaryTh", "roleAScore", "roleBScore", "roleAFeedbackTh", "roleBFeedbackTh"],
              },
            },
          });
          const parsed = parseJsonSafely<any>(aiRes.text, {
            summaryTh: "แสดงได้ดีและโต้ตอบกันเป็นธรรมชาติทั้งคู่ครับ!",
            roleAScore: 88,
            roleBScore: 88,
            roleAFeedbackTh: "สื่อสารชัดเจนและคุมจังหวะบทสนทนาได้ดี",
            roleBFeedbackTh: "ตอบโต้ไวและใช้คำศัพท์ได้เหมาะสมกับสถานการณ์",
          });
          const commit = await reservation.commitSuccess?.();
          if (clientWs.readyState === 1) {
            if (commit?.subscription || reservation.subscription) {
              clientWs.send(
                JSON.stringify({
                  type: "subscription_update",
                  subscription: commit?.subscription || reservation.subscription,
                })
              );
            }
            if (commit?.byokUsage) {
              clientWs.send(
                JSON.stringify({
                  type: "byok_usage_update",
                  byokUsage: commit.byokUsage,
                })
              );
            }
          }

          room.roleplay.debrief = {
            summaryTh: String(parsed.summaryTh || "").slice(0, 600),
            roleAScore: Math.max(0, Math.min(100, Math.round(Number(parsed.roleAScore || 85)))),
            roleBScore: Math.max(0, Math.min(100, Math.round(Number(parsed.roleBScore || 85)))),
            roleAFeedbackTh: String(parsed.roleAFeedbackTh || "").slice(0, 400),
            roleBFeedbackTh: String(parsed.roleBFeedbackTh || "").slice(0, 400),
          };
          broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        } catch (err: any) {
          await reservation.rollback?.();
          const errMsg = String(err?.message || err || "");
          const is429 = err?.status === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(errMsg);
          const is503 = err?.status === 503 || /503|UNAVAILABLE|overloaded/i.test(errMsg);
          if (clientWs.readyState === 1) {
            if (reservation.mode === "byok" && (is429 || is503)) {
              clientWs.send(
                JSON.stringify({
                  type: "ai_action_billing_required",
                  actionType: "finish_roleplay_debrief",
                  feature: "community_room_ai",
                  creditCost: 2,
                  status: is429 ? 429 : 503,
                  payload: { byokGoogle429: is429, byokGoogle503: !is429 && is503 },
                })
              );
            } else {
              clientWs.send(
                JSON.stringify({
                  type: "error",
                  message: "ไม่สามารถประเมินการแสดง Roleplay ได้ชั่วคราว (ระบบคืนเครดิตให้แล้วหากมีการหัก) กรุณาลองอีกครั้งครับ",
                })
              );
            }
          }
        }
        return;
      }

      // 9. Multiplayer Game Arena (Server-Authoritative Start, Custom CEFR/HSK Decks, Timer, Answer Validation)
      if (msg.type === "arena_start" && room.mode === "game_arena") {
        if (!member.isHost) return;
        const gameType: ArenaGameType =
          msg.gameType === "listening_blitz" ||
          msg.gameType === "word_scramble_race" ||
          msg.gameType === "typing_cannon" ||
          msg.gameType === "sentence_relay" ||
          msg.gameType === "pronunciation_showdown"
            ? msg.gameType
            : msg.gameType === "vocab_duel"
            ? "vocab_duel"
            : room.arena.gameType;
        room.arena.gameType = gameType;
        if (typeof msg.subLevel === "string" && msg.subLevel.trim()) {
          room.arena.subLevel = msg.subLevel.trim().slice(0, 20);
        }
        if (typeof msg.roundDurationSec === "number" && Number.isFinite(msg.roundDurationSec)) {
          room.arena.roundDurationSec = Math.max(10, Math.min(45, Math.round(msg.roundDurationSec)));
        }
        const customQs = sanitizeCustomArenaQuestions(msg.customQuestions);
        const fallbackBankKey =
          gameType === "listening_blitz" ||
          gameType === "sentence_relay" ||
          gameType === "pronunciation_showdown"
            ? gameType
            : "vocab_duel";
        room.arena.questions =
          customQs.length >= 3 ? customQs : [...ARENA_QUESTION_BANK[room.lang][fallbackBankKey]];
        room.arena.status = "playing";
        room.arena.roundIndex = 0;
        room.arena.roundStartedAt = Date.now();
        room.arena.answeredPeerIds.clear();
        for (const m of room.members.values()) {
          m.score = 0;
          m.streak = 0;
          m.correctCount = 0;
        }
        scheduleArenaRoundTimeout(room);
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        return;
      }

      if (msg.type === "arena_submit_answer" && room.mode === "game_arena" && room.arena.status === "playing") {
        if (room.arena.answeredPeerIds.has(peerId)) return;
        const q = room.arena.questions[room.arena.roundIndex];
        if (!q) return;

        room.arena.answeredPeerIds.add(peerId);
        const submitted = String(msg.answer || "").trim();
        const isPronunciation = room.arena.gameType === "pronunciation_showdown";

        let isCorrect = false;
        let earned = 0;
        if (isPronunciation) {
          const targetWords = normalizeAnswerCompare(q.correctAnswer);
          const spokenNorm = normalizeAnswerCompare(submitted);
          let matchChars = 0;
          for (const ch of targetWords) {
            if (spokenNorm.includes(ch)) matchChars++;
          }
          const accuracy = targetWords.length > 0 ? matchChars / targetWords.length : 0;
          isCorrect = accuracy >= 0.65;
          earned = Math.round(accuracy * 180);
        } else {
          isCorrect = normalizeAnswerCompare(submitted) === normalizeAnswerCompare(q.correctAnswer);
          if (isCorrect) {
            const durationSec = Math.max(10, room.arena.roundDurationSec || 18);
            const elapsedSec = Math.max(0, (Date.now() - room.arena.roundStartedAt) / 1000);
            const speedBonus = Math.max(0, Math.round(((durationSec - elapsedSec) / durationSec) * 90));
            const streakBonus = Math.min(60, member.streak * 15);
            earned = 100 + speedBonus + streakBonus;
          }
        }

        if (isCorrect) {
          member.streak += 1;
          member.correctCount += 1;
        } else {
          member.streak = 0;
        }
        member.score += earned;

        if (clientWs.readyState === 1) {
          clientWs.send(
            JSON.stringify({
              type: "arena_answer_result",
              isCorrect,
              earned,
              streak: member.streak,
              correctAnswer: q.correctAnswer,
              explanationTh: q.explanationTh,
            })
          );
        }

        // Advance automatically once everyone in room has answered
        if (room.arena.answeredPeerIds.size >= room.members.size) {
          clearArenaRoundTimer(room);
          const finishedRoundIdx = room.arena.roundIndex;
          setTimeout(() => {
            if (!room || room.arena.status !== "playing" || room.arena.roundIndex !== finishedRoundIdx) return;
            if (room.arena.roundIndex + 1 < room.arena.questions.length) {
              room.arena.roundIndex += 1;
              room.arena.roundStartedAt = Date.now();
              room.arena.answeredPeerIds.clear();
              scheduleArenaRoundTimeout(room);
            } else {
              clearArenaRoundTimer(room);
              room.arena.status = "finished";
            }
            broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
          }, 1500);
        } else {
          broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
        }
        return;
      }

      if (msg.type === "arena_next_round" && room.mode === "game_arena" && member.isHost) {
        clearArenaRoundTimer(room);
        if (room.arena.roundIndex + 1 < room.arena.questions.length) {
          room.arena.roundIndex += 1;
          room.arena.roundStartedAt = Date.now();
          room.arena.answeredPeerIds.clear();
          scheduleArenaRoundTimeout(room);
        } else {
          room.arena.status = "finished";
        }
        broadcastToRoom(room, { type: "room_state", state: serializeRoomState(room) });
      }
    } catch (err) {
      console.warn("[CommunityRoom WS] Message error:", err);
    }
  });

  const destroyRoomNow = (targetRoom: CommunityRoom) => {
    if (targetRoom.emptyCleanupTimer) {
      clearTimeout(targetRoom.emptyCleanupTimer);
      targetRoom.emptyCleanupTimer = null;
    }
    if (targetRoom.hostGraceTimer) {
      clearTimeout(targetRoom.hostGraceTimer);
      targetRoom.hostGraceTimer = null;
    }
    clearArenaRoundTimer(targetRoom);
    if (targetRoom.liveEngine) {
      targetRoom.liveEngine.stop();
      targetRoom.liveEngine = null;
    }
    if (targetRoom.classroomDoc.storedFileName) {
      safeUnlinkClassroomDoc(targetRoom.classroomDoc.storedFileName);
    }
    activeRooms.delete(targetRoom.code);
  };

  const cleanupMember = (isExplicit = false) => {
    if (closed) return;
    closed = true;
    clearInterval(pingInterval);
    if (!room) return;
    const currentRoom = room;

    // Guard: if this socket was already superseded by a fresh reconnect from the same user, do nothing
    const existingEntry = currentRoom.members.get(peerId);
    if (!existingEntry || existingEntry.ws !== clientWs) {
      return;
    }

    currentRoom.liveEngine?.releaseQuestionerIfMatches(peerId);
    currentRoom.members.delete(peerId);
    broadcastToRoom(currentRoom, { type: "peer_left", peerId });

    if (currentRoom.members.size === 0) {
      if (isExplicit) {
        destroyRoomNow(currentRoom);
        return;
      }
      // Unexpected disconnect (e.g. Cloud Run proxy idle drop / mobile network blip):
      // Keep room, room code, uploaded PDF, and chat alive for 5 minutes so Host/friends can auto-reconnect!
      currentRoom.lastEmptyAt = Date.now();
      if (currentRoom.hostGraceTimer) {
        clearTimeout(currentRoom.hostGraceTimer);
        currentRoom.hostGraceTimer = null;
      }
      // Stop Host-billed AI Live engine after 20s if nobody returns so departed Host is NEVER billed
      if (currentRoom.liveEngine) {
        currentRoom.hostGraceTimer = setTimeout(() => {
          currentRoom.hostGraceTimer = null;
          if (currentRoom.members.size === 0 && currentRoom.liveEngine) {
            currentRoom.liveEngine.stop();
            currentRoom.liveEngine = null;
          }
        }, 20_000);
      }
      if (currentRoom.emptyCleanupTimer) {
        clearTimeout(currentRoom.emptyCleanupTimer);
      }
      currentRoom.emptyCleanupTimer = setTimeout(() => {
        currentRoom.emptyCleanupTimer = null;
        if (currentRoom.members.size === 0) {
          destroyRoomNow(currentRoom);
        }
      }, 300_000);
    } else {
      // Other members are still in the room
      if (member.isHost) {
        const transferHostAndStopLive = () => {
          if (currentRoom.liveEngine) {
            currentRoom.liveEngine.stop();
            currentRoom.liveEngine = null;
            broadcastToRoom(currentRoom, {
              type: "ai_class_stopped",
              reason: "host_left",
              message: "Host ออกจากห้องแล้ว ระบบหยุดอาจารย์ AI อัตโนมัติ (Host คนใหม่สามารถเริ่มสอนต่อได้ครับ)",
            });
          }
          const nextHost = currentRoom.members.values().next().value;
          if (nextHost) {
            nextHost.isHost = true;
            currentRoom.hostUid = nextHost.uid;
            currentRoom.hostName = nextHost.name;
          }
          broadcastToRoom(currentRoom, { type: "room_state", state: serializeRoomState(currentRoom) });
        };

        if (isExplicit) {
          if (currentRoom.hostGraceTimer) {
            clearTimeout(currentRoom.hostGraceTimer);
            currentRoom.hostGraceTimer = null;
          }
          transferHostAndStopLive();
          return;
        }

        // Give Host 30s grace to auto-reconnect on brief network blips before transferring Host & stopping AI
        if (currentRoom.hostGraceTimer) {
          clearTimeout(currentRoom.hostGraceTimer);
        }
        currentRoom.hostGraceTimer = setTimeout(() => {
          currentRoom.hostGraceTimer = null;
          const hostBack = Array.from(currentRoom.members.values()).some(
            (m) => m.uid === currentRoom.hostUid
          );
          if (!hostBack && currentRoom.members.size > 0) {
            transferHostAndStopLive();
          }
        }, 30_000);
      }
      broadcastToRoom(currentRoom, { type: "room_state", state: serializeRoomState(currentRoom) });
    }
  };

  clientWs.on("close", () => cleanupMember(false));
  clientWs.on("error", () => cleanupMember(false));
}
