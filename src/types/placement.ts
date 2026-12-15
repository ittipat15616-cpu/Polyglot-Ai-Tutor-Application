export type PlacementLang = 'EN' | 'CN';

export type PlacementSkillCategory =
  | 'context_vocab'
  | 'grammar'
  | 'dialogue'
  | 'reading'
  | 'cohesion'
  | 'idiom_nuance';

export type EnglishCefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
export type ChineseHskLevel = 'HSK 1' | 'HSK 2' | 'HSK 3' | 'HSK 4' | 'HSK 5' | 'HSK 6';
export type PlacementLevelCode = EnglishCefrLevel | ChineseHskLevel;

export interface PlacementLevelMeta {
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  code: PlacementLevelCode;
  titleTh: string;
  shortLabelTh: string;
  canDoTh: string;
  studyAdviceTh: string;
}

export const PLACEMENT_TARGET_SETS_PER_LANG = 100;

export interface PlacementSeriesMeta {
  seriesNumber: number; // 1..10
  startSet: number;
  endSet: number;
  titleTh: string;
  shortTitleTh: string;
  themeDescTh: string;
}

export const PLACEMENT_SERIES_CATALOG: PlacementSeriesMeta[] = [
  {
    seriesNumber: 1,
    startSet: 1,
    endSet: 10,
    titleTh: 'ซีรีส์ที่ 1: มาตรฐานรอบด้านและชีวิตประจำวัน',
    shortTitleTh: 'ชุด 1–10',
    themeDescTh: 'โครงสร้างหลัก บทสนทนาชีวิตจริง การทำงาน และการตีความรอบด้าน',
  },
  {
    seriesNumber: 2,
    startSet: 11,
    endSet: 20,
    titleTh: 'ซีรีส์ที่ 2: การทำงาน ธุรกิจ และองค์กร',
    shortTitleTh: 'ชุด 11–20',
    themeDescTh: 'การประชุม อีเมลองค์กร การเจรจา และการสื่อสารเชิงวิชาชีพ',
  },
  {
    seriesNumber: 3,
    startSet: 21,
    endSet: 30,
    titleTh: 'ซีรีส์ที่ 3: การเดินทาง ท่องเที่ยว และต่างแดน',
    shortTitleTh: 'ชุด 21–30',
    themeDescTh: 'สนามบิน โรงแรม การแก้ปัญหาเฉพาะหน้า และการใช้ชีวิตในต่างประเทศ',
  },
  {
    seriesNumber: 4,
    startSet: 31,
    endSet: 40,
    titleTh: 'ซีรีส์ที่ 4: สุขภาพ อาหาร และไลฟ์สไตล์',
    shortTitleTh: 'ชุด 31–40',
    themeDescTh: 'โภชนาการ การแพทย์เบื้องต้น การออกกำลังกาย และวิถีชีวิตยุคใหม่',
  },
  {
    seriesNumber: 5,
    startSet: 41,
    endSet: 50,
    titleTh: 'ซีรีส์ที่ 5: เทคโนโลยี ดิจิทัล และสื่อร่วมสมัย',
    shortTitleTh: 'ชุด 41–50',
    themeDescTh: 'ซอฟต์แวร์ โซเชียลมีเดีย ความปลอดภัยไซเบอร์ และนวัตกรรม',
  },
  {
    seriesNumber: 6,
    startSet: 51,
    endSet: 60,
    titleTh: 'ซีรีส์ที่ 6: การศึกษา มหาวิทยาลัย และวิชาการ',
    shortTitleTh: 'ชุด 51–60',
    themeDescTh: 'ห้องเรียน การวิจัย การอภิปรายเชิงเหตุผล และบทความวิชาการ',
  },
  {
    seriesNumber: 7,
    startSet: 61,
    endSet: 70,
    titleTh: 'ซีรีส์ที่ 7: สังคม วัฒนธรรม ศิลปะ และความสัมพันธ์',
    shortTitleTh: 'ชุด 61–70',
    themeDescTh: 'ขนบธรรมเนียม มารยาทสังคม ศิลปวัฒนธรรม และการสื่อสารข้ามวัฒนธรรม',
  },
  {
    seriesNumber: 8,
    startSet: 71,
    endSet: 80,
    titleTh: 'ซีรีส์ที่ 8: เศรษฐกิจ การเงิน และผู้บริโภค',
    shortTitleTh: 'ชุด 71–80',
    themeDescTh: 'การเงินส่วนบุคคล การตลาด พฤติกรรมผู้บริโภค และข่าวเศรษฐกิจ',
  },
  {
    seriesNumber: 9,
    startSet: 81,
    endSet: 90,
    titleTh: 'ซีรีส์ที่ 9: สิ่งแวดล้อม วิทยาศาสตร์ และโลกยุคใหม่',
    shortTitleTh: 'ชุด 81–90',
    themeDescTh: 'ภูมิอากาศ พลังงานสะอาด วิทยาศาสตร์ธรรมชาติ และประเด็นโลก',
  },
  {
    seriesNumber: 10,
    startSet: 91,
    endSet: 100,
    titleTh: 'ซีรีส์ที่ 10: รวบยอดสหวิทยาการและนัยยะเชิงลึก',
    shortTitleTh: 'ชุด 91–100',
    themeDescTh: 'บทวิเคราะห์ขั้นสูง สำนวน ตรรกะภาษา และความละเอียดของระดับภาษา',
  },
];

export function getSeriesNumberForSet(setNumber: number): number {
  return Math.max(1, Math.min(10, Math.ceil(setNumber / 10)));
}

export interface PlacementSetSummary {
  id: string; // e.g. 'en-set-1'
  lang: PlacementLang;
  setNumber: number; // 1..100
  seriesNumber: number; // 1..10
  titleTh: string;
  subtitleTh: string;
  focusThemeTh: string;
}

export interface PlacementQuestion {
  id: string;
  lang: PlacementLang;
  setNumber: number; // 1..100
  questionNumber: number; // 1..30
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  levelCode: PlacementLevelCode;
  skill: PlacementSkillCategory;
  /** Optional micro-reading passage, email, notice, or dialogue snippet */
  contextPassage?: string;
  /** Optional pinyin for contextPassage (shown during test ONLY on HSK 1-2; always shown in review) */
  contextPinyin?: string;
  /** Question stem or sentence with blank */
  prompt: string;
  /** Optional pinyin for prompt (shown during test ONLY on HSK 1-2; always shown in review) */
  pinyin?: string;
  options: [string, string, string, string];
  /** Optional pinyin for each option (shown during test ONLY on HSK 1-2; always shown in review) */
  optionsPinyin?: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  /** Concise Thai pedagogical explanation shown in answer review */
  explanationTh: string;
}

export interface PlacementSet {
  id: string; // e.g. 'en-set-1'
  lang: PlacementLang;
  setNumber: number; // 1..100
  titleTh: string;
  subtitleTh: string;
  focusThemeTh: string;
  questions: PlacementQuestion[];
}

/** 'skipped' = explicitly clicked "ไม่แน่ใจ / ข้ามข้อนี้", number = selected choice 0..3 */
export type PlacementAnswerValue = number | 'skipped';

export type PlacementAnswerMap = Record<string, PlacementAnswerValue>;

export interface TierScoreSummary {
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  levelCode: PlacementLevelCode;
  correct: number;
  wrong: number;
  skipped: number;
  total: number;
  passed: boolean;
}

export interface SkillScoreSummary {
  skill: PlacementSkillCategory;
  labelTh: string;
  shortLabelTh: string;
  correct: number;
  wrong: number;
  skipped: number;
  total: number;
  accuracyPct: number;
}

export interface PlacementEvaluation {
  recommendedLevel: PlacementLevelCode;
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  masteryFloorTier: number; // 0..6
  weightedScore: number; // 0..100
  rawCorrect: number;
  rawWrong: number;
  rawSkipped: number;
  totalQuestions: number;
  tierScores: TierScoreSummary[];
  skillScores: SkillScoreSummary[];
  guessingFlag: boolean;
  guessingNoteTh: string | null;
  strongestSkill: PlacementSkillCategory | null;
  weakestSkill: PlacementSkillCategory | null;
}

export interface PlacementAttemptRecord {
  id: string;
  lang: PlacementLang;
  setNumber: number; // 1..100
  recommendedLevel: PlacementLevelCode;
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  weightedScore: number;
  rawCorrect: number;
  rawWrong: number;
  rawSkipped: number;
  elapsedSec: number;
  tierScores: TierScoreSummary[];
  skillScores: SkillScoreSummary[];
  guessingFlag: boolean;
  answersMap: PlacementAnswerMap;
  createdAt: string; // ISO timestamp
}

export type CrossSetConfidenceStatus =
  | 'none'
  | 'preliminary'
  | 'verified'
  | 'inconsistent';

export interface CrossSetConfidenceSummary {
  lang: PlacementLang;
  status: CrossSetConfidenceStatus;
  completedSetNumbers: number[];
  recentSetNumbers: number[];
  latestPerSet: Record<number, PlacementAttemptRecord>;
  verifiedLevel: PlacementLevelCode | null;
  verifiedTierIndex: number | null;
  tierSpread: number;
  summaryTitleTh: string;
  summaryDetailTh: string;
  nextRecommendedSet: number | null;
}

export interface PlacementProgressPoint {
  attemptId: string;
  index: number; // 1..N chronological
  setNumber: number;
  dateLabel: string;
  fullDateLabel: string;
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6;
  levelCode: PlacementLevelCode;
  weightedScore: number;
  rawCorrect: number;
  rawSkipped: number;
  elapsedSec: number;
  attempt: PlacementAttemptRecord;
}

export interface PlacementProgressSummary {
  points: PlacementProgressPoint[];
  totalAttempts: number;
  firstPoint: PlacementProgressPoint | null;
  latestPoint: PlacementProgressPoint | null;
  tierDelta: number; // latest.tierIndex - first.tierIndex
  scoreDelta: number; // latest.weightedScore - first.weightedScore
  highestTierIndex: number;
  bestWeightedScore: number;
}

export const PLACEMENT_SKILL_META: Record<
  PlacementSkillCategory,
  { labelTh: string; shortLabelTh: string; descriptionTh: string }
> = {
  context_vocab: {
    labelTh: 'การใช้คำตามบริบท',
    shortLabelTh: 'บริบทและคำศัพท์',
    descriptionTh: 'การเลือกคำและกลุ่มคำ (Collocation) ให้เหมาะกับความหมายจริงในประโยค',
  },
  grammar: {
    labelTh: 'ไวยากรณ์และโครงสร้างประโยค',
    shortLabelTh: 'ไวยากรณ์',
    descriptionTh: 'โครงสร้างกาล รูปประโยค การวางคำ และไวยากรณ์หลักของภาษา',
  },
  dialogue: {
    labelTh: 'บทสนทนาและระดับภาษา',
    shortLabelTh: 'บทสนทนา',
    descriptionTh: 'การโต้ตอบตามมารยาทและสถานการณ์ทั้งแบบไม่เป็นทางการและทางการ',
  },
  reading: {
    labelTh: 'การอ่านจับใจความและอนุมาน',
    shortLabelTh: 'การอ่านจับใจความ',
    descriptionTh: 'การตีความข้อความสั้น ประกาศ อีเมล และความหมายแฝงจากบริบท',
  },
  cohesion: {
    labelTh: 'คำเชื่อมและการร้อยเรียงความ',
    shortLabelTh: 'คำเชื่อมและตรรกะ',
    descriptionTh: 'การเชื่อมเหตุผล ข้อขัดแย้ง เงื่อนไข และการลำดับความคิดอย่างเป็นธรรมชาติ',
  },
  idiom_nuance: {
    labelTh: 'สำนวน นัยยะ และแยกคำคล้าย',
    shortLabelTh: 'สำนวนและนัยยะ',
    descriptionTh: 'การแยกความแตกต่างของคำใกล้เคียงความหมาย สำนวน และภาษาเชิงลึก',
  },
};

export const EN_LEVEL_META: Record<1 | 2 | 3 | 4 | 5 | 6, PlacementLevelMeta> = {
  1: {
    tierIndex: 1,
    code: 'A1',
    titleTh: 'ระดับเริ่มต้น (Beginner)',
    shortLabelTh: 'เริ่มต้น',
    canDoTh: 'เข้าใจประโยคพื้นฐานในชีวิตประจำวัน แนะนำตัว สั่งอาหาร และถามตอบเรื่องง่ายๆ ได้',
    studyAdviceTh: 'แนะนำให้เริ่มปูพื้นฐานประโยคสั้น โครงสร้าง Present Simple และบทสนทนาที่ใช้บ่อยทุกวัน',
  },
  2: {
    tierIndex: 2,
    code: 'A2',
    titleTh: 'ระดับพื้นฐาน (Elementary)',
    shortLabelTh: 'พื้นฐาน',
    canDoTh: 'สื่อสารเรื่องงาน เดินทาง ซื้อของ และเล่าเหตุการณ์ในอดีตหรือแผนอนาคตอย่างง่ายได้',
    studyAdviceTh: 'เน้นขยายคลังประโยคเชื่อมเรื่องราว กาลอดีต-อนาคต และฝึกฟังพูดโต้ตอบให้คล่องขึ้น',
  },
  3: {
    tierIndex: 3,
    code: 'B1',
    titleTh: 'ระดับกลางตอนต้น (Intermediate)',
    shortLabelTh: 'กลางตอนต้น',
    canDoTh: 'เข้าใจประเด็นหลักของบทสนทนา บทความสั้น อธิบายเหตุผล ความคิดเห็น และแก้ปัญหาเฉพาะหน้าได้',
    studyAdviceTh: 'เหมาะสำหรับการฝึกพูดแสดงความคิดเห็น ใช้คำเชื่อมซับซ้อนขึ้น และอ่านเนื้อหาจริงในชีวิตประจำวัน',
  },
  4: {
    tierIndex: 4,
    code: 'B2',
    titleTh: 'ระดับกลางตอนปลาย (Upper-Intermediate)',
    shortLabelTh: 'กลางตอนปลาย',
    canDoTh: 'สื่อสารได้อย่างเป็นธรรมชาติ เข้าใจเนื้อหาเชิงวิชาชีพ โต้แย้งอย่างมีเหตุผล และจับนัยยะได้ดี',
    studyAdviceTh: 'ต่อยอดด้วย Phrasal Verbs การเลือกคำระดับทางการ (Register) และการอภิปรายหัวข้อเชิงลึก',
  },
  5: {
    tierIndex: 5,
    code: 'C1',
    titleTh: 'ระดับสูง (Advanced)',
    shortLabelTh: 'ระดับสูง',
    canDoTh: 'ใช้ภาษาได้อย่างยืดหยุ่นและแม่นยำทั้งงานวิชาการและธุรกิจ เข้าใจความหมายแฝงและโครงสร้างซับซ้อน',
    studyAdviceTh: 'ฝึกความละเอียดของ Collocation น้ำเสียง (Tone) และสำนวนเจ้าของภาษาเพื่อความเป็นธรรมชาติสูงสุด',
  },
  6: {
    tierIndex: 6,
    code: 'C2',
    titleTh: 'ระดับเชี่ยวชาญ (Proficiency)',
    shortLabelTh: 'เชี่ยวชาญ',
    canDoTh: 'เข้าใจภาษาอังกฤษเชิงลึกได้อย่างครบถ้วน แยกความแตกต่างของถ้อยคำและนัยยะละเอียดอ่อนได้เทียบเท่าเจ้าของภาษา',
    studyAdviceTh: 'เน้นการเสพสื่อระดับสูง งานเขียนเชิงวิพากษ์ และบทสนทนาเชิงกลยุทธ์เพื่อคงความเฉียบคม',
  },
};

export const CN_LEVEL_META: Record<1 | 2 | 3 | 4 | 5 | 6, PlacementLevelMeta> = {
  1: {
    tierIndex: 1,
    code: 'HSK 1',
    titleTh: 'ระดับเริ่มต้น (HSK 1)',
    shortLabelTh: 'เริ่มต้น',
    canDoTh: 'เข้าใจและใช้ประโยคพื้นฐานมาก เช่น ทักทาย ตัวเลข เวลา ครอบครัว และคำถามง่ายๆ ได้',
    studyAdviceTh: 'เริ่มฝึกพินอิน การออกเสียงวรรณยุกต์ และโครงสร้างประโยคบอกเล่า-คำถามพื้นฐาน',
  },
  2: {
    tierIndex: 2,
    code: 'HSK 2',
    titleTh: 'ระดับพื้นฐาน (HSK 2)',
    shortLabelTh: 'พื้นฐาน',
    canDoTh: 'สื่อสารเรื่องใกล้ตัวในชีวิตประจำวัน การเดินทาง ช้อปปิ้ง การเปรียบเทียบ และนัดหมายง่ายๆ ได้',
    studyAdviceTh: 'เสริมคำลักษณนาม การใช้ 了 / 过 / 正在 และเริ่มจำตัวอักษรจีนควบคู่กับพินอิน',
  },
  3: {
    tierIndex: 3,
    code: 'HSK 3',
    titleTh: 'ระดับกลางตอนต้น (HSK 3)',
    shortLabelTh: 'กลางตอนต้น',
    canDoTh: 'สื่อสารเรื่องเรียน การทำงาน และการท่องเที่ยวได้อย่างต่อเนื่อง เริ่มอ่านตัวอักษรจีนโดยไม่พึ่งพินอินได้',
    studyAdviceTh: 'ฝึกประโยค 把 / 被 บทเสริมบอกผลลัพธ์ (补语) และอ่านบทสนทนาล้วนโดยไม่เปิดพินอิน',
  },
  4: {
    tierIndex: 4,
    code: 'HSK 4',
    titleTh: 'ระดับกลาง (HSK 4)',
    shortLabelTh: 'ระดับกลาง',
    canDoTh: 'อภิปรายหัวข้อหลากหลายได้อย่างคล่องแคล่ว เข้าใจบทความสั้น อีเมล และการใช้คำเชื่อมเชิงเหตุผล',
    studyAdviceTh: 'เจาะลึกการแยกคำใกล้เคียงความหมาย (近义词) และโครงสร้างเชื่อมประโยคซับซ้อน',
  },
  5: {
    tierIndex: 5,
    code: 'HSK 5',
    titleTh: 'ระดับกลางตอนปลาย (HSK 5)',
    shortLabelTh: 'กลางตอนปลาย',
    canDoTh: 'อ่านข่าว บทความ และรับชมสื่อจีนได้เข้าใจดี สามารถแสดงทัศนะและเขียนบรรยายได้อย่างเป็นระบบ',
    studyAdviceTh: 'เพิ่มพูนคำศัพท์ภาษาเขียน (书面语) สำนวนจีน 4 พยางค์ (成语) และการตีความบริบทแฝง',
  },
  6: {
    tierIndex: 6,
    code: 'HSK 6',
    titleTh: 'ระดับสูง (HSK 6)',
    shortLabelTh: 'ระดับสูง',
    canDoTh: 'เข้าใจข้อมูลภาษาจีนทั้งการฟังและการอ่านเชิงลึกได้อย่างแม่นยำ เลือกใช้ถ้อยคำและสำนวนได้เหมาะกับน้ำเสียง',
    studyAdviceTh: 'ฝึกการวิเคราะห์บทความเชิงวิชาการ น้ำเสียงภาษาเขียนระดับสูง และความละเอียดของสำนวนโบราณ',
  },
};

export function getLevelMeta(
  lang: PlacementLang,
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6
): PlacementLevelMeta {
  return lang === 'CN' ? CN_LEVEL_META[tierIndex] : EN_LEVEL_META[tierIndex];
}

export function getLevelCodeByTier(
  lang: PlacementLang,
  tierIndex: 1 | 2 | 3 | 4 | 5 | 6
): PlacementLevelCode {
  return getLevelMeta(lang, tierIndex).code;
}
