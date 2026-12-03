export type AiCallMode = 'free_talk' | 'roleplay' | 'duo_studio' | 'classroom';

export type AiCallLang = 'EN' | 'CN' | 'TH';

export interface CallHistoryTurn {
  speaker: string;
  roleTag?: string;
  text: string;
  textTh?: string;
  isUser?: boolean;
  timestamp?: number;
}

export interface CallHistoryStudySheet {
  title: string;
  overview: string;
  keyTakeaways: string[];
  vocabularyOrTerms?: Array<{
    term: string;
    meaning: string;
    example?: string;
  }>;
  practiceQuestions?: Array<{
    question: string;
    answer: string;
  }>;
  nextStepAdvice?: string;
}

export interface AiCallHistoryEntry {
  id: string;
  mode: AiCallMode;
  lang: AiCallLang;
  title: string;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  participantSummary: string;
  docFileName?: string;
  coveredTopics: string[];
  keywords: string[];
  transcript: CallHistoryTurn[];
  studySheet?: CallHistoryStudySheet;
  createdAt: number;
  updatedAt: number;
}

export interface SaveCallHistoryInput {
  id?: string;
  mode: AiCallMode;
  lang: AiCallLang;
  title: string;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  participantSummary?: string;
  docFileName?: string;
  coveredTopics?: string[];
  keywords?: string[];
  transcript: CallHistoryTurn[];
  studySheet?: CallHistoryStudySheet;
}

export const AI_CALL_MODE_LABELS: Record<AiCallMode, string> = {
  free_talk: 'คุยอิสระ (Free Talk)',
  roleplay: 'บทบาทสมมติ (Roleplay)',
  duo_studio: 'AI คุยกันเอง (Duo Studio)',
  classroom: 'ห้องเรียนอาจารย์ AI (1–3 คน)',
};

export const AI_CALL_MODE_SHORT_LABELS: Record<AiCallMode, string> = {
  free_talk: 'คุยอิสระ',
  roleplay: 'Roleplay',
  duo_studio: 'AI คุยกันเอง',
  classroom: 'อาจารย์ AI',
};
