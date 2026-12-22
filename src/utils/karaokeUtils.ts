import { KaraokeLanguage, KaraokeLine, KaraokeWordTiming } from '../types/karaoke';

export interface KaraokeLanguageMeta {
  code: string;
  labelTh: string;
  labelEn: string;
  shortCode: string;
  readingLabelTh: string;
  readingInstructionEn: string;
  isMain: boolean;
}

export const KARAOKE_LANGUAGE_OPTIONS: KaraokeLanguageMeta[] = [
  {
    code: 'en',
    labelTh: 'อังกฤษ',
    labelEn: 'English',
    shortCode: 'EN',
    readingLabelTh: 'คำอ่าน',
    readingInstructionEn:
      'clear Thai-script pronunciation reading for Thai learners (e.g., "ไอ ฟาวนด์ อะ เลิฟ ฟอร์ มี") so learners can sing along easily',
    isMain: true,
  },
  {
    code: 'zh',
    labelTh: 'จีน',
    labelEn: 'Mandarin Chinese',
    shortCode: 'CN',
    readingLabelTh: 'พินอิน',
    readingInstructionEn: 'accurate tone-marked Pinyin (e.g., "yuè liàng dài biǎo wǒ de xīn")',
    isMain: true,
  },
  {
    code: 'ja',
    labelTh: 'ญี่ปุ่น',
    labelEn: 'Japanese',
    shortCode: 'JP',
    readingLabelTh: 'โรมาจิ',
    readingInstructionEn: 'accurate Hepburn Romaji reading (e.g., "kokoro no naka de")',
    isMain: false,
  },
  {
    code: 'ko',
    labelTh: 'เกาหลี',
    labelEn: 'Korean',
    shortCode: 'KR',
    readingLabelTh: 'คำอ่านเกาหลี',
    readingInstructionEn: 'accurate Revised Romanization of Korean (e.g., "saranghae neoreul")',
    isMain: false,
  },
  {
    code: 'th',
    labelTh: 'ไทย',
    labelEn: 'Thai',
    shortCode: 'TH',
    readingLabelTh: 'คำอ่าน',
    readingInstructionEn: 'clear romanized reading (RTGS) for learners (e.g., "chan rak thoe")',
    isMain: false,
  },
  {
    code: 'fr',
    labelTh: 'ฝรั่งเศส',
    labelEn: 'French',
    shortCode: 'FR',
    readingLabelTh: 'คำอ่านฝรั่งเศส',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'es',
    labelTh: 'สเปน',
    labelEn: 'Spanish',
    shortCode: 'ES',
    readingLabelTh: 'คำอ่านสเปน',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'de',
    labelTh: 'เยอรมัน',
    labelEn: 'German',
    shortCode: 'DE',
    readingLabelTh: 'คำอ่านเยอรมัน',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'vi',
    labelTh: 'เวียดนาม',
    labelEn: 'Vietnamese',
    shortCode: 'VN',
    readingLabelTh: 'คำอ่านเวียดนาม',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'id',
    labelTh: 'อินโดนีเซีย',
    labelEn: 'Indonesian',
    shortCode: 'ID',
    readingLabelTh: 'คำอ่านอินโดฯ',
    readingInstructionEn: 'clear syllable pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'it',
    labelTh: 'อิตาลี',
    labelEn: 'Italian',
    shortCode: 'IT',
    readingLabelTh: 'คำอ่านอิตาลี',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'pt',
    labelTh: 'โปรตุเกส',
    labelEn: 'Portuguese',
    shortCode: 'PT',
    readingLabelTh: 'คำอ่านโปรตุเกส',
    readingInstructionEn: 'clear Thai-script pronunciation reading for Thai learners',
    isMain: false,
  },
  {
    code: 'ru',
    labelTh: 'รัสเซีย',
    labelEn: 'Russian',
    shortCode: 'RU',
    readingLabelTh: 'คำอ่านรัสเซีย',
    readingInstructionEn: 'clear Latin romanization and pronunciation guide',
    isMain: false,
  },
  {
    code: 'hi',
    labelTh: 'ฮินดี',
    labelEn: 'Hindi',
    shortCode: 'HI',
    readingLabelTh: 'คำอ่านฮินดี',
    readingInstructionEn: 'clear Latin romanization and pronunciation guide',
    isMain: false,
  },
  {
    code: 'ar',
    labelTh: 'อาหรับ',
    labelEn: 'Arabic',
    shortCode: 'AR',
    readingLabelTh: 'คำอ่านอาหรับ',
    readingInstructionEn: 'clear Latin romanization and pronunciation guide',
    isMain: false,
  },
  {
    code: 'other',
    labelTh: 'ภาษาอื่นๆ',
    labelEn: 'Other Language',
    shortCode: 'OTHER',
    readingLabelTh: 'คำอ่าน',
    readingInstructionEn: 'clear pronunciation / romanization reading guide for Thai learners',
    isMain: false,
  },
];

export const OTHER_LANGUAGE_OPTIONS = KARAOKE_LANGUAGE_OPTIONS.filter((l) => !l.isMain);

const LANGUAGE_MAP = new Map<string, KaraokeLanguageMeta>(
  KARAOKE_LANGUAGE_OPTIONS.map((item) => [item.code, item])
);

export function normalizeKaraokeLanguage(input?: string | null, fallback = 'en'): KaraokeLanguage {
  const clean = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (clean.length >= 2 && clean.length <= 12) {
    return clean;
  }
  return fallback;
}

export function isMainKaraokeLanguage(code?: string | null): boolean {
  const norm = normalizeKaraokeLanguage(code, '');
  return norm === 'en' || norm === 'zh';
}

export function getKaraokeLanguageMeta(code?: string | null, customLabel?: string): KaraokeLanguageMeta {
  const norm = normalizeKaraokeLanguage(code, 'other');
  const found = LANGUAGE_MAP.get(norm);
  if (found) {
    if (customLabel && norm === 'other') {
      return { ...found, labelTh: customLabel.slice(0, 40) };
    }
    return found;
  }
  const safeLabel = (customLabel || norm.toUpperCase()).slice(0, 40);
  return {
    code: norm,
    labelTh: safeLabel,
    labelEn: safeLabel,
    shortCode: norm.slice(0, 4).toUpperCase(),
    readingLabelTh: 'คำอ่าน',
    readingInstructionEn: 'clear pronunciation / romanization reading guide for Thai learners',
    isMain: false,
  };
}

/**
 * Detect song language from lyrics or YouTube title/artist text using Unicode script heuristics.
 */
export function detectKaraokeLanguageFromText(text: string, fallback: KaraokeLanguage = 'en'): KaraokeLanguage {
  const sample = String(text || '');
  if (!sample.trim()) return fallback;

  const kanaCount = (sample.match(/[\u3040-\u309F\u30A0-\u30FF]/g) || []).length;
  if (kanaCount >= 2) return 'ja';

  const hangulCount = (sample.match(/[\uAC00-\uD7AF\u1100-\u11FF]/g) || []).length;
  if (hangulCount >= 2) return 'ko';

  const hanCount = (sample.match(/[\u4E00-\u9FFF]/g) || []).length;
  if (hanCount >= 2) return 'zh';

  const thaiCount = (sample.match(/[\u0E00-\u0E7F]/g) || []).length;
  if (thaiCount >= 4) return 'th';

  const cyrillicCount = (sample.match(/[\u0400-\u04FF]/g) || []).length;
  if (cyrillicCount >= 3) return 'ru';

  const arabicCount = (sample.match(/[\u0600-\u06FF]/g) || []).length;
  if (arabicCount >= 3) return 'ar';

  const devanagariCount = (sample.match(/[\u0900-\u097F]/g) || []).length;
  if (devanagariCount >= 3) return 'hi';

  // Vietnamese-specific diacritics
  const viCount = (sample.match(/[ăâđêôơưĂÂĐÊÔƠƯảãạắằẳẵặấầẩẫậẻẽẹếềểễệỉĩịỏõọốồổỗộớờởỡợủũụứừửữựỳỷỹỵ]/g) || []).length;
  if (viCount >= 3) return 'vi';

  // Spanish markers
  if (/[¿¡ñÑ]/.test(sample)) return 'es';

  // German markers
  if (/[ß]/.test(sample) || (sample.match(/[äöüÄÖÜ]/g) || []).length >= 3) return 'de';

  // French markers
  if (/[çœÇŒ]/.test(sample) || (sample.match(/[àéèêëîïôùûÀÉÈÊËÎÏÔÙÛ]/g) || []).length >= 4) return 'fr';

  return fallback;
}

// =========================================================================
// Timestamp Formatting, Parsing & End-Time Recalculation
// =========================================================================

export function formatKaraokeTimestamp(sec: number, showTenths = false): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  if (showTenths) {
    const wholeSec = Math.floor(rem);
    const tenths = Math.floor(Math.round((rem - wholeSec) * 10));
    const adjSec = tenths >= 10 ? wholeSec + 1 : wholeSec;
    const adjTenths = tenths >= 10 ? 0 : tenths;
    const finalMins = mins + Math.floor(adjSec / 60);
    const finalSec = adjSec % 60;
    return `${String(finalMins).padStart(2, '0')}:${String(finalSec).padStart(2, '0')}.${adjTenths}`;
  }
  const s = Math.floor(rem);
  return `${String(mins).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Parse flexible user timestamp input: "01:24.5", "1:24", "84.5", "84", or "--:--" (-1).
 */
export function parseKaraokeTimestampInput(input: string): number | null {
  const trimmed = String(input || '').trim();
  if (!trimmed || trimmed === '--:--' || trimmed === '-') return -1;

  const mmss = trimmed.match(/^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (mmss) {
    const min = parseInt(mmss[1], 10);
    const sec = parseInt(mmss[2], 10);
    if (sec >= 60) return null;
    const fracStr = mmss[3] || '0';
    const frac =
      fracStr.length === 3
        ? parseInt(fracStr, 10) / 1000
        : fracStr.length === 1
        ? parseInt(fracStr, 10) / 10
        : parseInt(fracStr.padEnd(2, '0'), 10) / 100;
    const total = Math.round((min * 60 + sec + frac) * 100) / 100;
    return Math.min(3600, Math.max(0, total));
  }

  const num = Number(trimmed);
  if (Number.isFinite(num) && num >= 0 && num <= 3600) {
    return Math.round(num * 100) / 100;
  }

  return null;
}

export function recalculateLineEndTimes(
  lines: KaraokeLine[],
  durationSec = 240,
  sortByTime = false
): KaraokeLine[] {
  const list = lines.map((l) => ({ ...l }));

  if (sortByTime) {
    list.sort((a, b) => {
      const aHas = Number.isFinite(a.timeSec) && a.timeSec >= 0;
      const bHas = Number.isFinite(b.timeSec) && b.timeSec >= 0;
      if (aHas && bHas) return a.timeSec - b.timeSec;
      if (aHas) return -1;
      if (bHas) return 1;
      return a.index - b.index;
    });
  }

  return list.map((line, idx) => {
    const validWords = Array.isArray(line.words) ? line.words : undefined;
    const firstStampedWord = validWords?.find((w) => Number.isFinite(w.startSec) && w.startSec >= 0);
    const effectiveStart =
      Number.isFinite(line.timeSec) && line.timeSec >= 0
        ? line.timeSec
        : firstStampedWord
        ? firstStampedWord.startSec
        : -1;

    if (!Number.isFinite(effectiveStart) || effectiveStart < 0) {
      return {
        ...line,
        index: idx,
        timeSec: -1,
        endSec: -1,
        ...(validWords ? { words: validWords } : {}),
      };
    }

    // Find next line with a valid timestamp > current effectiveStart
    let nextTime = Math.max(effectiveStart + 4, durationSec || 240);
    for (let j = idx + 1; j < list.length; j++) {
      const candidateStart =
        Number.isFinite(list[j].timeSec) && list[j].timeSec >= 0
          ? list[j].timeSec
          : list[j].words?.find((w) => Number.isFinite(w.startSec) && w.startSec >= 0)?.startSec ?? -1;
      if (Number.isFinite(candidateStart) && candidateStart > effectiveStart) {
        nextTime = candidateStart;
        break;
      }
    }

    // If the line has stamped word timings, extend endSec to cover the last stamped word cleanly
    let lastWordEnd = -1;
    if (validWords && validWords.length > 0) {
      for (let k = validWords.length - 1; k >= 0; k--) {
        if (Number.isFinite(validWords[k].endSec) && validWords[k].endSec > effectiveStart) {
          lastWordEnd = validWords[k].endSec;
          break;
        }
        if (Number.isFinite(validWords[k].startSec) && validWords[k].startSec >= effectiveStart) {
          lastWordEnd = validWords[k].startSec + 0.8;
          break;
        }
      }
    }

    const baseEnd = Math.max(effectiveStart + 0.8, Math.min(nextTime, effectiveStart + 14));
    const finalEnd =
      lastWordEnd > effectiveStart
        ? Math.min(Math.max(lastWordEnd, effectiveStart + 0.5), Math.max(nextTime, lastWordEnd))
        : baseEnd;

    return {
      ...line,
      index: idx,
      timeSec: Math.round(effectiveStart * 100) / 100,
      endSec: Math.round(finalEnd * 100) / 100,
      ...(validWords ? { words: validWords } : {}),
    };
  });
}

// =========================================================================
// Smart Lyric Parser & Auto-Splitter (FREE — 0 AI cost)
// =========================================================================

const LRC_TAG_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const SECTION_HEADER_RE =
  /^\s*(\[|\()?\s*(verse|chorus|pre-?chorus|post-?chorus|bridge|intro|outro|hook|refrain|interlude|solo|instrumental|rap|break|coda|part|ท่อน|ฮุก|อินโทร|เอาท์โทร)(\s*\d*|\s*[:\-–—].*)?\s*(\]|\))?\s*$/i;

export function hasSyncedLrcTimestamps(rawText: string): boolean {
  return /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(rawText || '');
}

/**
 * Detect whether pasted lyrics look like a giant unsplit wall of text.
 */
export function detectNeedsSmartSplit(rawText: string): boolean {
  const trimmed = (rawText || '').trim();
  if (!trimmed || hasSyncedLrcTimestamps(trimmed)) return false;

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (nonEmptyLines.length <= 4 && trimmed.length >= 130) return true;
  if (nonEmptyLines.some((l) => l.length >= 105)) return true;

  // Also detect CJK wall-of-text lines (> 42 CJK chars on one line)
  if (
    nonEmptyLines.some((l) => {
      const cjkCount = (l.match(/[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
      return cjkCount >= 40;
    })
  ) {
    return true;
  }

  return false;
}

function splitSingleLongLine(line: string, maxChars = 68): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const cjkCount = (trimmed.match(/[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  const isCjkDominant = cjkCount > trimmed.length * 0.35;
  const effectiveMax = isCjkDominant ? Math.min(30, maxChars) : maxChars;

  if (trimmed.length <= effectiveMax) return [trimmed];

  // Step 1: Split on explicit sentence delimiters or slashes/pipes/double-spaces
  const primaryChunks = trimmed
    .replace(/([.!?。！？;；]+)\s+/g, '$1\n')
    .replace(/([。！？；])/g, '$1\n')
    .replace(/\s*[|/／]\s*/g, '\n')
    .replace(/\s{2,}/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const finalChunks: string[] = [];

  for (const chunk of primaryChunks) {
    if (chunk.length <= effectiveMax) {
      finalChunks.push(chunk);
      continue;
    }

    // Step 2: Try splitting on commas / CJK commas
    const subChunks = chunk
      .replace(/([,،、，])\s*/g, '$1\n')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    // Re-group short comma chunks so we don't produce tiny 2-word fragments
    const regrouped: string[] = [];
    for (const sub of subChunks) {
      const prev = regrouped[regrouped.length - 1];
      if (prev && prev.length + sub.length + 1 <= effectiveMax) {
        regrouped[regrouped.length - 1] = `${prev}${isCjkDominant ? '' : ' '}${sub}`;
      } else {
        regrouped.push(sub);
      }
    }

    // Step 3: If any chunk is STILL longer than effectiveMax, split on word/space boundaries
    for (const item of regrouped) {
      if (item.length <= effectiveMax) {
        finalChunks.push(item);
        continue;
      }

      if (isCjkDominant && !item.includes(' ')) {
        // CJK continuous line: slice evenly near effectiveMax
        for (let i = 0; i < item.length; i += effectiveMax) {
          const piece = item.slice(i, i + effectiveMax).trim();
          if (piece) finalChunks.push(piece);
        }
      } else {
        const words = item.split(/\s+/);
        let cur = '';
        for (const w of words) {
          if (!cur) {
            cur = w;
          } else if (cur.length + w.length + 1 <= effectiveMax) {
            cur += ` ${w}`;
          } else {
            finalChunks.push(cur);
            cur = w;
          }
        }
        if (cur) finalChunks.push(cur);
      }
    }
  }

  return finalChunks.filter(Boolean);
}

/**
 * Clean and smartly split pasted lyrics text into clean karaoke lines (0 AI cost).
 */
export function smartSplitLongLyrics(
  rawText: string,
  options?: { stripSectionHeaders?: boolean; maxCharsPerLine?: number }
): string {
  const stripHeaders = options?.stripSectionHeaders !== false;
  const maxChars = options?.maxCharsPerLine || 68;

  const rawRows = (rawText || '').split(/\r?\n/);
  const output: string[] = [];

  for (const row of rawRows) {
    const trimmed = row.trim();
    if (!trimmed) continue;
    if (stripHeaders && SECTION_HEADER_RE.test(trimmed)) continue;

    // Preserve timestamped LRC rows untouched
    if (hasSyncedLrcTimestamps(trimmed)) {
      output.push(trimmed);
      continue;
    }

    const pieces = splitSingleLongLine(trimmed, maxChars);
    output.push(...pieces);
  }

  return output.slice(0, 180).join('\n');
}

export function parsePastedLyricsToLines(
  rawText: string,
  options?: {
    fallbackDuration?: number;
    stripSectionHeaders?: boolean;
    autoSplitLongLines?: boolean;
  }
): {
  lines: KaraokeLine[];
  isSynced: boolean;
  lrcSource: 'manual' | 'plain';
} {
  const fallbackDuration = options?.fallbackDuration || 240;
  const stripHeaders = options?.stripSectionHeaders !== false;

  if (hasSyncedLrcTimestamps(rawText)) {
    const rawEntries: Array<{ timeSec: number; text: string }> = [];
    for (const row of (rawText || '').split(/\r?\n/)) {
      const matches = [...row.matchAll(LRC_TAG_RE)];
      if (matches.length === 0) continue;
      const text = row.replace(LRC_TAG_RE, '').trim();
      if (!text) continue;
      if (stripHeaders && SECTION_HEADER_RE.test(text)) continue;

      for (const m of matches) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        const fracStr = m[3] || '0';
        const frac =
          fracStr.length === 3
            ? parseInt(fracStr, 10) / 1000
            : parseInt(fracStr.padEnd(2, '0'), 10) / 100;
        const timeSec = Math.round((min * 60 + sec + frac) * 100) / 100;
        rawEntries.push({ timeSec, text });
      }
    }

    rawEntries.sort((a, b) => a.timeSec - b.timeSec);
    const baseLines: KaraokeLine[] = rawEntries.slice(0, 180).map((entry, idx) => ({
      index: idx,
      timeSec: entry.timeSec,
      endSec: entry.timeSec + 4,
      text: entry.text,
      thaiTranslation: '',
    }));

    return {
      lines: recalculateLineEndTimes(baseLines, fallbackDuration, false),
      isSynced: baseLines.length > 0,
      lrcSource: 'manual',
    };
  }

  const processedText = options?.autoSplitLongLines
    ? smartSplitLongLyrics(rawText, { stripSectionHeaders: stripHeaders })
    : (rawText || '')
        .split(/\r?\n/)
        .map((r) => r.trim())
        .filter((r) => r.length > 0 && (!stripHeaders || !SECTION_HEADER_RE.test(r)))
        .slice(0, 180)
        .join('\n');

  const lines: KaraokeLine[] = processedText
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(0, 180)
    .map((text, idx) => ({
      index: idx,
      timeSec: -1,
      endSec: -1,
      text,
      thaiTranslation: '',
    }));

  return {
    lines,
    isSynced: false,
    lrcSource: 'manual',
  };
}

export type SongTranslationState =
  | 'no_lyrics'
  | 'untranslated'
  | 'translated_no_reading'
  | 'translated_complete';

export interface SongTranslationAnalysis {
  state: SongTranslationState;
  lineCount: number;
  meaningfulLineCount: number;
  translatedCount: number;
  readingCount: number;
  translationCoverage: number;
  readingCoverage: number;
  isTranslated: boolean;
  hasTranslation: boolean;
  hasExplicitReading: boolean;
  hasReading: boolean;
  canPublishToCommunity: boolean;
  missingTranslationIndices: number[];
  missingReadingIndices: number[];
  incompleteLineIndices: number[];
}

const PURE_FILLER_LINE_RE = /^[\s\p{P}\p{S}\d]*(\[(music|instrumental|intro|outro|interlude|solo)\])?[\s\p{P}\p{S}\d]*$/iu;

export function isMeaningfulLyricLine(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  if (PURE_FILLER_LINE_RE.test(trimmed)) return false;
  return /\p{L}/u.test(trimmed);
}

export function getLineTranslationGaps(line: KaraokeLine): {
  isMeaningful: boolean;
  hasThai: boolean;
  hasReading: boolean;
} {
  const isMeaningful = Boolean(line && typeof line.text === 'string' && isMeaningfulLyricLine(line.text));
  const th = String(line?.thaiTranslation || '').trim();
  const rd = String(line?.reading || line?.pinyin || '').trim();
  return {
    isMeaningful,
    hasThai: th.length > 0 && !/^[-–—.…\s]+$/.test(th),
    hasReading: rd.length > 0 && !/^[-–—.…\s]+$/.test(rd),
  };
}

/**
 * Inspect actual lyric lines to reliably detect whether a song is already translated,
 * which exact lines are translated vs still missing translation/reading, and whether
 * the song meets the community sharing quality gate.
 */
export function analyzeKaraokeSongTranslationStatus(song: {
  lines?: KaraokeLine[];
  language?: string;
  hasTranslation?: boolean;
  hasReading?: boolean;
}): SongTranslationAnalysis {
  const rawLines = Array.isArray(song.lines) ? song.lines : [];
  const nonEmptyLines = rawLines.filter((l) => l && typeof l.text === 'string' && l.text.trim().length > 0);
  const lineCount = nonEmptyLines.length;
  if (lineCount === 0) {
    return {
      state: 'no_lyrics',
      lineCount: 0,
      meaningfulLineCount: 0,
      translatedCount: 0,
      readingCount: 0,
      translationCoverage: 0,
      readingCoverage: 0,
      isTranslated: false,
      hasTranslation: false,
      hasExplicitReading: false,
      hasReading: false,
      canPublishToCommunity: false,
      missingTranslationIndices: [],
      missingReadingIndices: [],
      incompleteLineIndices: [],
    };
  }

  let meaningfulLineCount = 0;
  let translatedCount = 0;
  let readingCount = 0;
  const missingTranslationIndices: number[] = [];
  const missingReadingIndices: number[] = [];

  rawLines.forEach((line, idx) => {
    const gaps = getLineTranslationGaps(line);
    if (!gaps.isMeaningful) return;
    meaningfulLineCount += 1;
    if (gaps.hasThai) {
      translatedCount += 1;
    } else {
      missingTranslationIndices.push(idx);
    }
    if (gaps.hasReading) {
      readingCount += 1;
    } else {
      missingReadingIndices.push(idx);
    }
  });

  const denominator = meaningfulLineCount > 0 ? meaningfulLineCount : lineCount;
  const translationCoverage = denominator > 0 ? translatedCount / denominator : 0;
  const readingCoverage = denominator > 0 ? readingCount / denominator : 0;

  // Robust song-level translation detection: tolerates instrumental/interjection/partial lines
  const isTranslated =
    translatedCount > 0 &&
    (translationCoverage >= 0.45 || (translatedCount >= 4 && translationCoverage >= 0.3));

  const hasExplicitReading =
    readingCount > 0 &&
    (readingCoverage >= 0.45 || (readingCount >= 4 && readingCoverage >= 0.3));

  // English & Thai songs translated prior to the multi-language reading upgrade already have full thaiTranslation
  // and use directly readable Latin/Thai script, so they are recognized as complete & shareable without forcing re-translation.
  const normLang = normalizeKaraokeLanguage(song.language, '');
  const isDirectlyReadableLegacyScript = normLang === 'en' || normLang === 'th';
  const hasReading = hasExplicitReading || (isTranslated && isDirectlyReadableLegacyScript);

  // Flag per-line gaps intelligently:
  // Always flag any meaningful line missing Thai translation;
  // Also flag missing reading if the song uses readings (hasExplicitReading or non-EN/TH language).
  const checkReadingPerLine = hasExplicitReading || !isDirectlyReadableLegacyScript;
  const incompleteSet = new Set<number>(missingTranslationIndices);
  if (checkReadingPerLine) {
    for (const idx of missingReadingIndices) {
      incompleteSet.add(idx);
    }
  }
  const incompleteLineIndices = Array.from(incompleteSet).sort((a, b) => a - b);

  const state: SongTranslationState = !isTranslated
    ? 'untranslated'
    : hasExplicitReading
    ? 'translated_complete'
    : 'translated_no_reading';

  return {
    state,
    lineCount,
    meaningfulLineCount: denominator,
    translatedCount,
    readingCount,
    translationCoverage,
    readingCoverage,
    isTranslated,
    hasTranslation: isTranslated,
    hasExplicitReading,
    hasReading,
    canPublishToCommunity: denominator >= 1,
    missingTranslationIndices,
    missingReadingIndices,
    incompleteLineIndices,
  };
}

/**
 * Normalize a lyric/dialogue line for matching against authoritative Community translations
 * and AI translation proof verification (mirrors server normalizeProofLineText).
 */
export function normalizeCommunityLineText(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Community eligibility rule: a song can be shared to the community as soon as it has
 * at least 1 meaningful lyric line (translation is optional and can be added later with AI).
 */
export function checkSongCommunityEligibility(song: {
  lines?: KaraokeLine[];
  language?: string;
  hasTranslation?: boolean;
  hasReading?: boolean;
}): {
  state: SongTranslationState;
  lineCount: number;
  meaningfulLineCount: number;
  translatedCount: number;
  isTranslated: boolean;
  hasTranslation: boolean;
  hasExplicitReading: boolean;
  hasReading: boolean;
  canPublishToCommunity: boolean;
  missingTranslationIndices: number[];
  missingReadingIndices: number[];
  incompleteLineIndices: number[];
} {
  const analysis = analyzeKaraokeSongTranslationStatus(song);
  return {
    state: analysis.state,
    lineCount: analysis.lineCount,
    meaningfulLineCount: analysis.meaningfulLineCount,
    translatedCount: analysis.translatedCount,
    isTranslated: analysis.isTranslated,
    hasTranslation: analysis.hasTranslation,
    hasExplicitReading: analysis.hasExplicitReading,
    hasReading: analysis.hasReading,
    canPublishToCommunity: analysis.canPublishToCommunity,
    missingTranslationIndices: analysis.missingTranslationIndices,
    missingReadingIndices: analysis.missingReadingIndices,
    incompleteLineIndices: analysis.incompleteLineIndices,
  };
}

// =========================================================================
// Word-by-Word Karaoke Tap-Sync Tokenizer & Timing Utilities
// =========================================================================

const MAX_WORD_SYNC_TOKENS = 80;
const CJK_SINGLE_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const HAS_WORD_CONTENT_RE = /[\p{L}\p{N}]/u;

function capWordTokens(tokens: string[]): string[] {
  if (tokens.length <= MAX_WORD_SYNC_TOKENS) return tokens;
  const head = tokens.slice(0, MAX_WORD_SYNC_TOKENS - 1);
  const tail = tokens.slice(MAX_WORD_SYNC_TOKENS - 1).join('');
  return [...head, tail];
}

/**
 * Tokenize a lyric line into tap-ready karaoke units while strictly preserving
 * exact text fidelity (`tokens.join('') === text`):
 * - Chinese / Japanese (and any CJK characters): 1 character = 1 syllable tap unit.
 * - Thai: Intl.Segmenter('th', { granularity: 'word' }) with whitespace fallback.
 * - Space-delimited languages (EN, KO, FR, ES, DE, VI, etc.): 1 word = 1 tap unit.
 * - Trailing spaces & punctuation attach to the preceding unit; leading punctuation attaches
 *   to the first real unit so users never waste taps on spaces or commas.
 */
export function tokenizeLineForWordSync(text: string, language: KaraokeLanguage): string[] {
  if (!text) return [];
  if (!text.trim()) return [];

  const normLang = normalizeKaraokeLanguage(language, 'en');
  const rawUnits: Array<{ seg: string; isTapUnit: boolean }> = [];

  if (normLang === 'th' && typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function') {
    try {
      const segmenter = new (Intl as any).Segmenter('th', { granularity: 'word' });
      for (const item of segmenter.segment(text)) {
        const seg = String(item.segment || '');
        if (!seg) continue;
        const isTap = Boolean(item.isWordLike) && HAS_WORD_CONTENT_RE.test(seg);
        rawUnits.push({ seg, isTapUnit: isTap });
      }
    } catch {
      // Fallback below
    }
  }

  if (rawUnits.length === 0) {
    // Match:
    // 1. Single CJK char (Hanzi / Kana) — always 1 tap unit per syllable
    // 2. Non-CJK word run (Latin, Hangul, Thai fallback, Cyrillic, etc., including internal apostrophe/hyphen)
    // 3. Non-word run (spaces, punctuation, emojis)
    const tokenRe =
      /([\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|(?:(?!\s)[^\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\p{P}\p{Z}\p{S}])+(?:['’\-](?:(?!\s)[^\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\p{P}\p{Z}\p{S}])+)*|[^\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+)/gu;

    // Simpler deterministic scan: step through code points / runs cleanly
    let idx = 0;
    const chars = Array.from(text);
    while (idx < chars.length) {
      const ch = chars[idx];
      if (CJK_SINGLE_CHAR_RE.test(ch)) {
        rawUnits.push({ seg: ch, isTapUnit: true });
        idx += 1;
        continue;
      }

      if (/[\p{L}\p{M}\p{N}]/u.test(ch)) {
        let word = ch;
        idx += 1;
        while (idx < chars.length) {
          const nextCh = chars[idx];
          if (CJK_SINGLE_CHAR_RE.test(nextCh)) break;
          if (/[\p{L}\p{M}\p{N}]/u.test(nextCh)) {
            word += nextCh;
            idx += 1;
          } else if (
            (nextCh === "'" || nextCh === '’' || nextCh === '-') &&
            idx + 1 < chars.length &&
            /[\p{L}\p{N}]/u.test(chars[idx + 1]) &&
            !CJK_SINGLE_CHAR_RE.test(chars[idx + 1])
          ) {
            word += nextCh;
            idx += 1;
          } else {
            break;
          }
        }
        rawUnits.push({ seg: word, isTapUnit: true });
        continue;
      }

      // Non-word chunk (spaces / punctuation / symbols)
      let glue = ch;
      idx += 1;
      while (
        idx < chars.length &&
        !CJK_SINGLE_CHAR_RE.test(chars[idx]) &&
        !/[\p{L}\p{M}\p{N}]/u.test(chars[idx])
      ) {
        glue += chars[idx];
        idx += 1;
      }
      rawUnits.push({ seg: glue, isTapUnit: false });
    }
    void tokenRe;
  }

  // Merge non-tap glue (spaces/punctuation) onto preceding tap unit, or prefix onto the first tap unit
  const merged: string[] = [];
  let pendingPrefix = '';

  for (const unit of rawUnits) {
    if (unit.isTapUnit) {
      merged.push(pendingPrefix + unit.seg);
      pendingPrefix = '';
    } else if (merged.length > 0) {
      merged[merged.length - 1] += unit.seg;
    } else {
      pendingPrefix += unit.seg;
    }
  }

  if (pendingPrefix) {
    if (merged.length > 0) {
      merged[merged.length - 1] += pendingPrefix;
    } else {
      merged.push(pendingPrefix);
    }
  }

  return capWordTokens(merged);
}

/**
 * Returns true if a line has at least one stamped word timing (`startSec >= 0`).
 */
export function hasLineWordSync(line?: KaraokeLine | null): boolean {
  if (!line || !Array.isArray(line.words) || line.words.length === 0) return false;
  return line.words.some((w) => Number.isFinite(w.startSec) && w.startSec >= 0);
}

/**
 * Returns true if any line in the song has stamped word-by-word timings.
 */
export function hasSongWordSync(lines?: KaraokeLine[] | null): boolean {
  if (!Array.isArray(lines) || lines.length === 0) return false;
  return lines.some((l) => hasLineWordSync(l));
}

/**
 * Counts how many lines in the song currently have word-level sync timings.
 */
export function countWordSyncedLines(lines?: KaraokeLine[] | null): number {
  if (!Array.isArray(lines) || lines.length === 0) return 0;
  return lines.reduce((acc, l) => acc + (hasLineWordSync(l) ? 1 : 0), 0);
}

/**
 * Builds or preserves word timing entries for a lyric line.
 * If the line already has a valid `words` array whose joined text matches `line.text`,
 * it preserves all existing timings; otherwise generates fresh unsynced tokens.
 */
export function buildInitialWordTimings(
  line: KaraokeLine,
  language: KaraokeLanguage
): KaraokeWordTiming[] {
  const existing = Array.isArray(line.words) ? line.words : [];
  if (existing.length > 0 && existing.map((w) => w.text).join('') === line.text) {
    return existing.map((w) => ({
      text: w.text,
      startSec: Number.isFinite(Number(w.startSec)) ? Math.round(Number(w.startSec) * 100) / 100 : -1,
      endSec: Number.isFinite(Number(w.endSec)) ? Math.round(Number(w.endSec) * 100) / 100 : -1,
    }));
  }

  const tokens = tokenizeLineForWordSync(line.text, language);
  return tokens.map((token) => ({
    text: token,
    startSec: -1,
    endSec: -1,
  }));
}

/**
 * Recalculates monotonic `endSec` values across a line's word timings:
 * - Each stamped word closes cleanly at the next stamped word's `startSec`, unless the user
 *   explicitly sealed an earlier `endSec` (e.g. via "จบคำ / เว้นดนตรี").
 * - The final stamped word caps cleanly so the sweep doesn't stretch across instrumental breaks.
 */
export function recalculateWordTimingsOnLine(
  words: KaraokeWordTiming[],
  nextLineStartSec?: number,
  explicitEndIndex?: number
): KaraokeWordTiming[] {
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const copy = words.map((w) => ({
    text: w.text,
    startSec: Number.isFinite(w.startSec) && w.startSec >= 0 ? round2(w.startSec) : -1,
    endSec: Number.isFinite(w.endSec) && w.endSec >= 0 ? round2(w.endSec) : -1,
  }));

  for (let i = 0; i < copy.length; i++) {
    const cur = copy[i];
    if (cur.startSec < 0) {
      cur.endSec = -1;
      continue;
    }

    // Find next stamped word
    let nextWordStart = -1;
    for (let j = i + 1; j < copy.length; j++) {
      if (copy[j].startSec >= 0) {
        nextWordStart = copy[j].startSec;
        break;
      }
    }

    if (nextWordStart >= 0) {
      // Preserve explicit early seal (instrumental pause mid-line) if strictly earlier than nextWordStart
      const hasValidEarlierSeal =
        cur.endSec > cur.startSec + 0.06 && cur.endSec < nextWordStart - 0.02;
      if (hasValidEarlierSeal && explicitEndIndex !== i) {
        cur.endSec = round2(cur.endSec);
      } else if (explicitEndIndex === i && cur.endSec > cur.startSec + 0.06) {
        cur.endSec = round2(Math.min(cur.endSec, nextWordStart));
      } else {
        cur.endSec = round2(Math.max(cur.startSec + 0.08, nextWordStart));
      }
    } else {
      // Last stamped word on this line
      const upperBound =
        typeof nextLineStartSec === 'number' &&
        Number.isFinite(nextLineStartSec) &&
        nextLineStartSec > cur.startSec + 0.12
          ? nextLineStartSec
          : cur.startSec + 1.2;

      if (cur.endSec > cur.startSec + 0.06) {
        // Keep user's explicit end seal (from End Word button or fine-tune), capped cleanly if next line starts earlier
        const maxCap =
          typeof nextLineStartSec === 'number' &&
          Number.isFinite(nextLineStartSec) &&
          nextLineStartSec > cur.startSec + 0.12
            ? Math.max(nextLineStartSec, cur.startSec + 0.12)
            : cur.startSec + 8;
        cur.endSec = round2(Math.min(cur.endSec, maxCap));
      } else {
        cur.endSec = round2(Math.max(cur.startSec + 0.25, Math.min(cur.startSec + 1.0, upperBound)));
      }
    }
  }

  return copy;
}

// =========================================================================
// Reading / Pinyin-to-Word Sync Alignment (Exact 1-to-1 + Piecewise Fallback)
// =========================================================================

// Complete standard Mandarin Pinyin syllable inventory (ASCII tone-stripped, 'ü' -> 'v' for lv/nv/lve/nve)
const VALID_PINYIN_SYLLABLES = new Set<string>([
  'a','ai','an','ang','ao',
  'ba','bai','ban','bang','bao','bei','ben','beng','bi','bian','biao','bie','bin','bing','bo','bu',
  'ca','cai','can','cang','cao','ce','cei','cen','ceng','cha','chai','chan','chang','chao','che','chen','cheng','chi','chong','chou','chu','chua','chuai','chuan','chuang','chui','chun','chuo','ci','cong','cou','cu','cuan','cui','cun','cuo',
  'da','dai','dan','dang','dao','de','dei','den','deng','di','dia','dian','diao','die','ding','diu','dong','dou','du','duan','dui','dun','duo',
  'e','ei','en','eng','er',
  'fa','fan','fang','fei','fen','feng','fo','fou','fu',
  'ga','gai','gan','gang','gao','ge','gei','gen','geng','gong','gou','gu','gua','guai','guan','guang','gui','gun','guo',
  'ha','hai','han','hang','hao','he','hei','hen','heng','hm','hng','hong','hou','hu','hua','huai','huan','huang','hui','hun','huo',
  'ji','jia','jian','jiang','jiao','jie','jin','jing','jiong','jiu','ju','juan','jue','jun',
  'ka','kai','kan','kang','kao','ke','kei','ken','keng','kong','kou','ku','kua','kuai','kuan','kuang','kui','kun','kuo',
  'la','lai','lan','lang','lao','le','lei','leng','li','lia','lian','liang','liao','lie','lin','ling','liu','lo','long','lou','lu','luan','lue','lun','luo','lv','lve',
  'm','ma','mai','man','mang','mao','me','mei','men','meng','mi','mian','miao','mie','min','ming','miu','mo','mou','mu',
  'n','na','nai','nan','nang','nao','ne','nei','nen','neng','ng','ni','nian','niang','niao','nie','nin','ning','niu','nong','nou','nu','nuan','nue','nuo','nv','nve',
  'o','ou',
  'pa','pai','pan','pang','pao','pei','pen','peng','pi','pian','piao','pie','pin','ping','po','pou','pu',
  'qi','qia','qian','qiang','qiao','qie','qin','qing','qiong','qiu','qu','quan','que','qun',
  'ran','rang','rao','re','ren','reng','ri','rong','rou','ru','rua','ruan','rui','run','ruo',
  'sa','sai','san','sang','sao','se','sei','sen','seng','sha','shai','shan','shang','shao','she','shei','shen','sheng','shi','shou','shu','shua','shuai','shuan','shuang','shui','shun','shuo','si','song','sou','su','suan','sui','sun','suo',
  'ta','tai','tan','tang','tao','te','tei','teng','ti','tian','tiao','tie','ting','tong','tou','tu','tuan','tui','tun','tuo',
  'wa','wai','wan','wang','wei','wen','weng','wo','wu',
  'xi','xia','xian','xiang','xiao','xie','xin','xing','xiong','xiu','xu','xuan','xue','xun',
  'ya','yan','yang','yao','ye','yi','yin','ying','yo','yong','you','yu','yuan','yue','yun',
  'za','zai','zan','zang','zao','ze','zei','zen','zeng','zha','zhai','zhan','zhang','zhao','zhe','zhei','zhen','zheng','zhi','zhong','zhou','zhu','zhua','zhuai','zhuan','zhuang','zhui','zhun','zhuo','zi','zong','zou','zu','zuan','zui','zun','zuo',
]);

function normalizePinyinCharToAscii(ch: string): string {
  const lower = ch.toLowerCase();
  if ('āáǎà'.includes(lower)) return 'a';
  if ('ēéěè'.includes(lower)) return 'e';
  if ('īíǐì'.includes(lower)) return 'i';
  if ('ōóǒò'.includes(lower)) return 'o';
  if ('ūúǔù'.includes(lower)) return 'u';
  if ('ǖǘǚǜü'.includes(lower)) return 'v';
  if (lower === 'ń' || lower === 'ň' || lower === 'ǹ') return 'n';
  if (lower === 'ḿ') return 'm';
  return lower;
}

function isToneMarkedPinyinChar(ch: string): boolean {
  return /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜńňǹḿ]/i.test(ch);
}

/**
 * Splits a concatenated Mandarin Pinyin chunk (e.g. "yuèliàng" or "xī'ān") into individual syllables
 * while preserving original tone marks and leaving non-Pinyin English words (e.g. "Baby") intact.
 */
function splitConcatenatedPinyinToken(token: string): string[] {
  // Separate leading non-letters, core letters/apostrophes, and trailing spaces/punctuation
  const match = token.match(/^([^\p{L}]*)([\p{L}'’]+)([^\p{L}]*)$/u);
  if (!match) return [token];
  const [, prefix, core, suffix] = match;

  // First handle explicit Pinyin syllable separator apostrophes (e.g. xī'ān -> xī' + ān)
  if (/['’]/.test(core)) {
    const subParts = core.split(/(?<=['’])/);
    if (subParts.length > 1) {
      const expanded: string[] = [];
      subParts.forEach((part, idx) => {
        const cleaned = part.replace(/['’]+$/g, '');
        const apo = part.slice(cleaned.length);
        const sub = splitConcatenatedPinyinToken(cleaned);
        if (sub.length > 0) {
          sub[sub.length - 1] += apo;
          if (idx === 0) sub[0] = prefix + sub[0];
          if (idx === subParts.length - 1) sub[sub.length - 1] += suffix;
          expanded.push(...sub);
        }
      });
      if (expanded.length > 1) return expanded;
    }
  }

  const chars = Array.from(core);
  const n = chars.length;
  if (n <= 1 || n > 40) return [token];

  const ascii = chars.map(normalizePinyinCharToAscii).join('');
  // Must be purely ASCII a-z after diacritic normalization
  if (!/^[a-z]+$/.test(ascii)) return [token];

  // Already a single valid Pinyin syllable? Don't split further unless it has 2+ tone marks (e.g. "nǐhǎo" has 2)
  const toneMarkCount = chars.filter(isToneMarkedPinyinChar).length;
  if (VALID_PINYIN_SYLLABLES.has(ascii) && toneMarkCount <= 1) {
    return [token];
  }

  // Dynamic programming: find minimum-syllable valid Mandarin Pinyin partition
  // Also ensure each syllable contains at most 1 tone-marked vowel
  const dp: Array<number[] | null> = new Array(n + 1).fill(null);
  dp[0] = [];

  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue;
    const maxLen = Math.min(6, n - i);
    for (let len = 1; len <= maxLen; len++) {
      const subAscii = ascii.slice(i, i + len);
      // Accept 'u' as 'v' only when valid, and reject lone 'n'/'m' unless whole token is toned
      if (!VALID_PINYIN_SYLLABLES.has(subAscii)) continue;
      if ((subAscii === 'm' || subAscii === 'n' || subAscii === 'ng') && n > 2) continue;

      let subTones = 0;
      for (let k = i; k < i + len; k++) {
        if (isToneMarkedPinyinChar(chars[k])) subTones += 1;
      }
      if (subTones > 1) continue;

      const candidate = [...dp[i]!, i + len];
      const existing = dp[i + len];
      if (!existing || candidate.length < existing.length) {
        dp[i + len] = candidate;
      }
    }
  }

  const cuts = dp[n];
  if (!cuts || cuts.length < 2) {
    // Not a valid multi-syllable Pinyin word (e.g., English word "Baby", "Love") -> keep intact
    return [token];
  }

  const result: string[] = [];
  let start = 0;
  for (let idx = 0; idx < cuts.length; idx++) {
    const end = cuts[idx];
    let piece = chars.slice(start, end).join('');
    if (idx === 0) piece = prefix + piece;
    if (idx === cuts.length - 1) piece = piece + suffix;
    result.push(piece);
    start = end;
  }
  return result;
}

/**
 * Tokenize a reading/Pinyin/pronunciation row while preserving exact string fidelity
 * (`tokens.join('') === readingText`), automatically splitting concatenated Pinyin syllables
 * for Chinese songs when needed to align 1-to-1 with each Chinese character.
 */
export function tokenizeReadingForAlignment(
  readingText: string,
  language: KaraokeLanguage,
  targetWordCount: number
): string[] {
  if (!readingText) return [];
  const normLang = normalizeKaraokeLanguage(language, 'en');

  // Split into whitespace-delimited chunks with trailing whitespace attached
  const rawChunks: string[] = [];
  const chunkRe = /(\S+\s*)/g;
  const leadingWs = readingText.match(/^\s+/)?.[0] || '';
  let m: RegExpExecArray | null;
  while ((m = chunkRe.exec(readingText)) !== null) {
    rawChunks.push(m[0]);
  }
  if (rawChunks.length === 0) return [readingText];
  if (leadingWs) rawChunks[0] = leadingWs + rawChunks[0];

  // For Chinese Pinyin, split concatenated Pinyin words (e.g. "yuèliàng" -> "yuè" + "liàng")
  // whenever the space-separated count is fewer than the character count in `line.words`
  if (normLang === 'zh' && rawChunks.length < targetWordCount) {
    const splitTokens: string[] = [];
    for (const chunk of rawChunks) {
      splitTokens.push(...splitConcatenatedPinyinToken(chunk));
    }
    return splitTokens;
  }

  // For hyphenated romaji/readings (e.g. "ko-ko-ro"), split on hyphens only if needed to match target count
  if (rawChunks.length < targetWordCount && rawChunks.some((c) => /[\p{L}]-[\p{L}]/u.test(c))) {
    const splitHyphen: string[] = [];
    for (const chunk of rawChunks) {
      const parts = chunk.split(/(?<=-)/);
      splitHyphen.push(...parts.filter(Boolean));
    }
    return splitHyphen;
  }

  return rawChunks;
}

/**
 * Aligns every token of a line's reading/Pinyin text to the real word-by-word timestamps
 * of `line.words`, enabling 60fps synchronized left-to-right sweep across BOTH the lyrics
 * and the reading/Pinyin row above it with zero extra tapping required.
 */
export function alignReadingTokensToWordTimings(
  readingText: string,
  words: KaraokeWordTiming[],
  language: KaraokeLanguage
): KaraokeWordTiming[] {
  if (!readingText || !Array.isArray(words) || words.length === 0) return [];

  const readingTokens = tokenizeReadingForAlignment(readingText, language, words.length);
  const M = readingTokens.length;
  const N = words.length;
  if (M === 0) return [];

  // Best case (standard for Chinese 1-char Pinyin & word-for-word English): exact 1-to-1 lockstep!
  if (M === N) {
    return readingTokens.map((tok, i) => ({
      text: tok,
      startSec: words[i].startSec,
      endSec: words[i].endSec,
    }));
  }

  // Build normalized spans for each word so piecewise-linear mapping follows real singing cadence,
  // including sustained notes and instrumental pauses!
  const spans = words.map((w) => {
    const start = Number.isFinite(w.startSec) && w.startSec >= 0 ? w.startSec : -1;
    const end = start >= 0 ? (w.endSec > start ? w.endSec : start + 0.5) : -1;
    return { start, end };
  });

  const samplePos = (pos: number, isEnd: boolean): number => {
    const clamped = Math.max(0, Math.min(N, pos));
    if (isEnd && clamped >= N) {
      return spans[N - 1].end;
    }
    const idx = Math.min(N - 1, Math.floor(clamped));
    const frac = clamped - idx;
    const sp = spans[idx];
    if (sp.start < 0) return -1;
    // If sampling exact boundary at end of word idx-1 (frac === 0 and isEnd), snap cleanly to previous word's endSec
    // so instrumental pauses between words are preserved!
    if (isEnd && frac === 0 && idx > 0 && spans[idx - 1].end >= 0) {
      return spans[idx - 1].end;
    }
    return Math.round((sp.start + frac * (sp.end - sp.start)) * 100) / 100;
  };

  return readingTokens.map((tok, i) => {
    const startPos = (i * N) / M;
    const endPos = ((i + 1) * N) / M;
    const startSec = samplePos(startPos, false);
    const rawEndSec = samplePos(endPos, true);
    if (startSec < 0) {
      return { text: tok, startSec: -1, endSec: -1 };
    }
    const endSec = rawEndSec > startSec ? rawEndSec : Math.round((startSec + 0.25) * 100) / 100;
    return { text: tok, startSec, endSec };
  });
}


