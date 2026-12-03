import type { DuoVoiceName } from './duoScenarios';

export type ClassroomTeachLang = 'TH' | 'EN' | 'CN';
export type ClassroomDepthLevel = 'easy' | 'standard' | 'deep';
export type ClassroomTeacherSlotId = 'T1' | 'T2' | 'T3';

export type ClassroomRoleKey =
  | 'lead_lecturer'
  | 'summarizer_keywords'
  | 'deep_dive_examples'
  | 'qa_quizzer'
  | 'terminology_explainer'
  | 'custom';

export interface ClassroomRolePreset {
  key: ClassroomRoleKey;
  labelTh: string;
  shortTagTh: string;
  defaultInstruction: string;
}

export const CLASSROOM_ROLE_PRESETS: ClassroomRolePreset[] = [
  {
    key: 'lead_lecturer',
    labelTh: 'อาจารย์หลักผู้บรรยาย (สอนเนื้อหาละเอียดต่อเนื่อง)',
    shortTagTh: 'ผู้สอนหลัก',
    defaultInstruction:
      'Teach the uploaded document/topic step-by-step thoroughly without skipping key concepts, equations, or paragraphs. Keep each teaching segment crisp (3-5 natural spoken sentences) so co-teachers and the student can follow and chime in.',
  },
  {
    key: 'summarizer_keywords',
    labelTh: 'ผู้ช่วยสรุปประเด็น & เน้นคีย์เวิร์ดออกสอบ',
    shortTagTh: 'สรุป & คีย์เวิร์ด',
    defaultInstruction:
      'After the lead lecturer finishes a segment, concisely summarize the core takeaway in 2-3 punchy sentences and call out the 2-3 most important keywords, formulas, or exam traps the student must remember.',
  },
  {
    key: 'deep_dive_examples',
    labelTh: 'ผู้ช่วยต่อยอดความรู้ & ยกตัวอย่างเคสจริง',
    shortTagTh: 'ต่อยอด & ตัวอย่างจริง',
    defaultInstruction:
      'Build on what was just taught by sharing a vivid real-world analogy, practical application, or helpful extra insight beyond the slide in 2-3 lively sentences.',
  },
  {
    key: 'qa_quizzer',
    labelTh: 'ผู้ช่วยตอบข้อสงสัย & เช็กความเข้าใจ',
    shortTagTh: 'ตอบคำถาม & ทบทวน',
    defaultInstruction:
      'Take the lead in breaking down student questions into super simple everyday intuition, and occasionally offer a quick 1-sentence recall check or memory tip.',
  },
  {
    key: 'terminology_explainer',
    labelTh: 'ผู้ช่วยแกะศัพท์เทคนิค & สมการยากๆ',
    shortTagTh: 'แกะศัพท์เทคนิค',
    defaultInstruction:
      'Focus on decoding jargon, technical terms, foreign terms, or complex formulas mentioned in the document into plain, memorable language in 2-3 sentences.',
  },
  {
    key: 'custom',
    labelTh: 'กำหนดบทบาทและหน้าที่เอง (Custom)',
    shortTagTh: 'กำหนดเอง',
    defaultInstruction:
      'Support the lesson naturally in your custom teaching role in 2-3 clear spoken sentences.',
  },
];

export interface ClassroomTeacherProfile {
  id: ClassroomTeacherSlotId;
  name: string;
  roleKey: ClassroomRoleKey;
  roleLabelTh: string;
  roleInstruction: string;
  voiceName: DuoVoiceName;
}

export interface ClassroomConfig {
  teachLang: ClassroomTeachLang;
  depthLevel: ClassroomDepthLevel;
  subjectTitle: string;
  customGoal: string;
  teacherCount: 1 | 2 | 3;
  teachers: ClassroomTeacherProfile[];
}

export interface ClassroomTranscriptItem {
  turnId: string;
  speakerId: ClassroomTeacherSlotId | 'STUDENT' | 'SYSTEM';
  speakerName: string;
  roleTag?: string;
  text: string;
  isFinal: boolean;
  timestamp: number;
}

export interface LectureMemoryState {
  currentPage: number;
  totalPages: number;
  coveredTopics: string[];
  extractedKeywords: string[];
  rollingSummary: string;
  lastUtterance: string;
  studentQuestions: string[];
  reconnectCount: number;
}

export interface ClassroomSummaryResult {
  durationSeconds: number;
  turnCount: number;
  summaryTh: string;
  shortNotes: string[];
  keywords: Array<{
    term: string;
    explanationTh: string;
  }>;
  reviewQuestions: Array<{
    question: string;
    answer: string;
  }>;
  nextStudyAdvice?: string;
  usedAiAnalysis: boolean;
}

export function getRolePresetByKey(key: ClassroomRoleKey): ClassroomRolePreset {
  return CLASSROOM_ROLE_PRESETS.find((r) => r.key === key) || CLASSROOM_ROLE_PRESETS[0];
}

export function createDefaultTeachers(): ClassroomTeacherProfile[] {
  const lead = getRolePresetByKey('lead_lecturer');
  const sum = getRolePresetByKey('summarizer_keywords');
  const deep = getRolePresetByKey('deep_dive_examples');

  return [
    {
      id: 'T1',
      name: 'อ.ภาคิน (อาจารย์หลัก)',
      roleKey: 'lead_lecturer',
      roleLabelTh: lead.shortTagTh,
      roleInstruction: lead.defaultInstruction,
      voiceName: 'Charon',
    },
    {
      id: 'T2',
      name: 'อ.แพรวา (ผู้ช่วยสรุป & คีย์เวิร์ด)',
      roleKey: 'summarizer_keywords',
      roleLabelTh: sum.shortTagTh,
      roleInstruction: sum.defaultInstruction,
      voiceName: 'Kore',
    },
    {
      id: 'T3',
      name: 'อ.นนท์ (ผู้ช่วยต่อยอด & เคสจริง)',
      roleKey: 'deep_dive_examples',
      roleLabelTh: deep.shortTagTh,
      roleInstruction: deep.defaultInstruction,
      voiceName: 'Puck',
    },
  ];
}

export function pickDistinctClassroomVoice(used: DuoVoiceName[]): DuoVoiceName {
  const pool: DuoVoiceName[] = ['Charon', 'Kore', 'Puck', 'Zephyr', 'Fenrir'];
  return pool.find((v) => !used.includes(v)) || 'Zephyr';
}
