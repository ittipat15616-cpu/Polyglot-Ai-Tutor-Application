import { CinemaChunkData, CinemaClipSummary, CinemaLine, CinemaVideoSession } from '../types/cinema';
import { WordbookEntry } from '../types/wordbook';
import { formatTimeMMSS } from './cinemaUtils';

export interface WordDiffToken {
  target: string;
  matched: boolean;
  spoken?: string;
}

export interface SpeechOrDictationDiffResult {
  tokens: WordDiffToken[];
  score: number;
  matchedCount: number;
  totalCount: number;
}

export function cleanCinemaWord(token: string): string {
  return token
    .replace(/^[\s"'“”‘’.,!?;:()\[\]{}—–\-《》「」『』、。！？，；：]+|[\s"'“”‘’.,!?;:()\[\]{}—–\-《》「」『』、。！？，；：]+$/g, '')
    .trim();
}

export function normalizeWordKey(word: string): string {
  return cleanCinemaWord(word).toLowerCase().replace(/\s+/g, ' ');
}

function isCjkLanguage(language: string): boolean {
  return language === 'zh' || language === 'ja';
}

function tokenizeTargetForDiff(text: string, language: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (isCjkLanguage(language) || /[\u4e00-\u9fff]/.test(trimmed)) {
    return Array.from(trimmed).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
  }
  return trimmed
    .split(/\s+/)
    .map((w) => cleanCinemaWord(w))
    .filter(Boolean);
}

function normalizeComparableUnit(token: string): string {
  return token
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, '')
    .trim();
}

/**
 * Longest Common Subsequence (LCS) word/character alignment so both Dictation and Shadowing
 * show accurate word-by-word green/red feedback even when the learner skips or inserts words.
 */
export function computeWordByWordDiff(
  targetText: string,
  userText: string,
  language: string
): SpeechOrDictationDiffResult {
  const targetTokens = tokenizeTargetForDiff(targetText, language);
  const userTokens = tokenizeTargetForDiff(userText, language);

  if (targetTokens.length === 0) {
    return { tokens: [], score: 0, matchedCount: 0, totalCount: 0 };
  }

  const a = targetTokens.map(normalizeComparableUnit);
  const b = userTokens.map(normalizeComparableUnit);
  const m = a.length;
  const n = b.length;

  // LCS DP table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] && a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const matchedIndices = new Map<number, string>();
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] && a[i] === b[j]) {
      matchedIndices.set(i, userTokens[j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  const tokens: WordDiffToken[] = targetTokens.map((tok, idx) => ({
    target: tok,
    matched: matchedIndices.has(idx),
    spoken: matchedIndices.get(idx),
  }));

  const matchedCount = matchedIndices.size;
  const score = Math.round((matchedCount / Math.max(1, targetTokens.length)) * 100);
  return {
    tokens,
    score,
    matchedCount,
    totalCount: targetTokens.length,
  };
}

export interface ClozeQuestionItem {
  id: string;
  line: CinemaLine;
  beforeBlank: string;
  afterBlank: string;
  answer: string;
  options: string[];
  isFromSrs: boolean;
}

/**
 * Generates listening Cloze fill-in-the-blank items from any subtitle lines (translated or raw),
 * prioritizing words the learner has saved in their SRS Wordbook when present.
 */
export function buildClozeQuestions(
  lines: CinemaLine[],
  language: string,
  savedSrsMap: Map<string, WordbookEntry>,
  maxCount = 12
): ClozeQuestionItem[] {
  const isZh = language === 'zh';
  const candidates = lines.filter((l) => l.text.trim().length >= (isZh ? 5 : 10));
  if (candidates.length === 0) return [];

  const extractWords = (text: string): string[] => {
    if (isZh) {
      const chunks = text.match(/[\u4e00-\u9fff]{2,3}/g) || [];
      if (chunks.length > 0) return chunks;
      return text.match(/[\u4e00-\u9fff]/g) || [];
    }
    return text
      .split(/\s+/)
      .map(cleanCinemaWord)
      .filter((w) => w.length >= 3 && /^[a-zA-Z'-]+$/.test(w));
  };

  const distractorPool = Array.from(
    new Set(lines.flatMap((l) => extractWords(l.text)))
  );

  // Pick evenly spread lines across the clip, boosting lines containing SRS words
  const srsLines: CinemaLine[] = [];
  const normalLines: CinemaLine[] = [];
  for (const line of candidates) {
    const words = extractWords(line.text);
    const hasSrs = words.some((w) => savedSrsMap.has(normalizeWordKey(w)));
    if (hasSrs) srsLines.push(line);
    else normalLines.push(line);
  }

  const chosen: CinemaLine[] = [];
  for (const l of srsLines.slice(0, Math.min(maxCount, 6))) chosen.push(l);
  const remainingSlots = maxCount - chosen.length;
  if (remainingSlots > 0 && normalLines.length > 0) {
    const step = Math.max(1, Math.floor(normalLines.length / remainingSlots));
    for (let idx = 0; idx < normalLines.length && chosen.length < maxCount; idx += step) {
      chosen.push(normalLines[idx]);
    }
  }
  chosen.sort((a, b) => a.startSec - b.startSec);

  const fallbackPool = isZh
    ? ['知道', '觉得', '已经', '时候', '因为', '所以']
    : ['always', 'moment', 'believe', 'around', 'really', 'before'];

  const out: ClozeQuestionItem[] = [];
  for (const line of chosen) {
    const words = extractWords(line.text);
    if (words.length === 0) continue;

    // Prefer SRS word if inside this line, else pick a substantial word near middle
    const srsHit = words.find((w) => savedSrsMap.has(normalizeWordKey(w)));
    const longerWords = words.filter((w) => w.length >= (isZh ? 2 : 4));
    const answer =
      srsHit ||
      (longerWords.length > 0
        ? longerWords[Math.floor(longerWords.length / 2)]
        : words[Math.floor(words.length / 2)]);

    const pos = line.text.indexOf(answer);
    if (pos < 0) continue;
    const beforeBlank = line.text.slice(0, pos);
    const afterBlank = line.text.slice(pos + answer.length);

    const wrong = distractorPool
      .filter((w) => w.toLowerCase() !== answer.toLowerCase())
      .slice(0, 12);

    // Deterministic spread of distractors per line index
    const pickedWrong: string[] = [];
    for (let k = 0; k < wrong.length && pickedWrong.length < 3; k++) {
      const candidate = wrong[(k * 3 + line.index) % wrong.length];
      if (!pickedWrong.some((p) => p.toLowerCase() === candidate.toLowerCase())) {
        pickedWrong.push(candidate);
      }
    }
    for (const fb of fallbackPool) {
      if (pickedWrong.length >= 3) break;
      if (fb.toLowerCase() !== answer.toLowerCase() && !pickedWrong.includes(fb)) {
        pickedWrong.push(fb);
      }
    }

    const options = [answer, ...pickedWrong.slice(0, 3)].sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase())
    );

    out.push({
      id: line.id,
      line,
      beforeBlank,
      afterBlank,
      answer,
      options,
      isFromSrs: Boolean(srsHit),
    });
  }
  return out;
}

/**
 * Finds a matching SRS WordbookEntry for a subtitle token (supports both exact token match
 * and multi-character Chinese phrase lookup when the token sits inside a saved SRS phrase).
 */
export function findSrsMatchForToken(
  token: string,
  lineText: string,
  language: string,
  savedSrsMap: Map<string, WordbookEntry>
): WordbookEntry | null {
  if (savedSrsMap.size === 0) return null;
  const clean = normalizeWordKey(token);
  if (!clean) return null;

  const direct = savedSrsMap.get(clean);
  if (direct) return direct;

  // English basic plural/inflection fallback (e.g. "dreams" -> "dream", "running" -> "run")
  if (language !== 'zh' && clean.length >= 4) {
    if (clean.endsWith('s') && savedSrsMap.has(clean.slice(0, -1))) {
      return savedSrsMap.get(clean.slice(0, -1)) || null;
    }
    if (clean.endsWith('ed') && savedSrsMap.has(clean.slice(0, -2))) {
      return savedSrsMap.get(clean.slice(0, -2)) || null;
    }
    if (clean.endsWith('ing') && savedSrsMap.has(clean.slice(0, -3))) {
      return savedSrsMap.get(clean.slice(0, -3)) || null;
    }
  }

  // Chinese phrase check: if a saved 2-4 char word appears in this line and contains this character/token
  if (language === 'zh' && /[\u4e00-\u9fff]/.test(clean)) {
    for (const [key, entry] of savedSrsMap.entries()) {
      if (key.length >= 2 && key.includes(clean) && lineText.includes(entry.word)) {
        return entry;
      }
    }
  }

  return null;
}

/**
 * Finds all SRS words from the user's notebook that appear anywhere in the clip's subtitles.
 */
export function findSavedSrsWordsInClip(
  lines: CinemaLine[],
  language: string,
  savedEntries: WordbookEntry[]
): WordbookEntry[] {
  if (lines.length === 0 || savedEntries.length === 0) return [];
  const combined = lines.map((l) => l.text).join(' ');
  const combinedLower = combined.toLowerCase();
  const isZh = language === 'zh';

  const matched: WordbookEntry[] = [];
  for (const entry of savedEntries) {
    const w = entry.word.trim();
    if (!w) continue;
    if (isZh) {
      if (combined.includes(w)) matched.push(entry);
    } else {
      const escaped = w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'i');
      if (regex.test(combinedLower)) matched.push(entry);
    }
  }
  return matched;
}

export type DiscussVideoMode = 'discussion' | 'roleplay' | 'vocab_drill';

export function buildDiscussVideoPrompt(params: {
  session: CinemaVideoSession;
  mode: DiscussVideoMode;
  lines: CinemaLine[];
  selectedWords: string[];
  expressions: CinemaChunkData['keyExpressions'];
  clipSummary?: CinemaClipSummary;
  customTopic?: string;
}): string {
  const { session, mode, lines, selectedWords, expressions, clipSummary, customTopic } = params;
  const isZh = session.language === 'zh';
  const langName = isZh ? 'ภาษาจีนกลาง' : 'ภาษาอังกฤษ';

  const vocabList = [
    ...selectedWords,
    ...expressions.slice(0, 5).map((e) => e.expression),
  ]
    .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
    .slice(0, 10);

  const modeInstruction =
    mode === 'roleplay'
      ? `ช่วยสวมบทบาท (Roleplay) ต่อยอดเหตุการณ์จากคลิปนี้เป็น${langName}กับฉันทีละประโยค โดยเปิดฉากก่อนเลยแล้วให้ฉันตอบโต้ พร้อมช่วยแก้ประโยคให้เป็นธรรมชาติ`
      : mode === 'vocab_drill'
      ? `ช่วยฝึกให้ฉันใช้คำศัพท์/สำนวนจากคลิปนี้แต่งประโยคและโต้ตอบเป็น${langName}ทีละคำ โดยถามทีละข้อแล้วช่วยปรับสำเนียงและไวยากรณ์ให้เป็นธรรมชาติ`
      : `ชวนฉันคุยแลกเปลี่ยนความคิดเห็นเป็น${langName}เกี่ยวกับเนื้อหาคลิปนี้ทีละ 1 คำถามปลายเปิด และช่วยชวนให้ฉันลองใช้คำศัพท์จากคลิปในการตอบ`;

  const parts = [
    `[ฝึกคุยจากคลิปโรงหนังภาษา] เรื่อง: "${session.title}" (${langName})`,
    modeInstruction,
  ];

  if (clipSummary?.summaryTargetLang) {
    parts.push(`สรุปเนื้อหาทั้งคลิป (Full Video Memory):\n${clipSummary.summaryTargetLang}`);
    if (clipSummary.keyCharactersOrSpeakers.length > 0) {
      parts.push(`ตัวละคร/ผู้พูดหลัก: ${clipSummary.keyCharactersOrSpeakers.join(', ')}`);
    }
    if (clipSummary.mainThemes.length > 0) {
      parts.push(`ประเด็นสำคัญในคลิป: ${clipSummary.mainThemes.join(' | ')}`);
    }
  } else {
    // Fallback compact representative snippet when clip has not been summarized yet
    const step = Math.max(1, Math.floor(lines.length / 8));
    const sampleLines = lines
      .filter((_, idx) => idx % step === 0)
      .slice(0, 8)
      .map((l) => `[${formatTimeMMSS(l.startSec)}] ${l.text}`)
      .join(' | ');
    if (sampleLines) {
      parts.push(`ตัวอย่างบทพูดบางส่วนในคลิป: ${sampleLines.slice(0, 500)}`);
    }
  }

  if (vocabList.length > 0) {
    parts.push(`คำศัพท์/สำนวนที่อยากฝึกใช้: ${vocabList.join(', ')}`);
  }
  if (customTopic?.trim()) {
    parts.push(`ประเด็นที่อยากคุยเป็นพิเศษ: ${customTopic.trim()}`);
  }

  return parts.join('\n');
}
