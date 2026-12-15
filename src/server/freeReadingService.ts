import { pinyin } from 'pinyin-pro';
import { formatExtractedSnipText } from '../utils/snipTextFormatter';

type CmuDict = Record<string, string>;

let cachedCmuDict: CmuDict | null = null;
let cmuLoadPromise: Promise<CmuDict> | null = null;

// Cache rare-word IPA lookups from free keyless dictionaryapi.dev
const freeDictIpaCache = new Map<string, string>();

async function getCmuDict(): Promise<CmuDict> {
  if (cachedCmuDict) return cachedCmuDict;
  if (!cmuLoadPromise) {
    cmuLoadPromise = import('cmu-pronouncing-dictionary')
      .then((mod: any) => {
        const dict: CmuDict = mod?.dictionary || mod?.default?.dictionary || {};
        cachedCmuDict = dict;
        return dict;
      })
      .catch(() => {
        cachedCmuDict = {};
        return {};
      });
  }
  return cmuLoadPromise;
}

// Standard ARPAbet -> General American IPA mapping
const ARPABET_TO_IPA: Record<string, string> = {
  AA: 'ɑː',
  AE: 'æ',
  AH: 'ʌ',
  AO: 'ɔː',
  AW: 'aʊ',
  AY: 'aɪ',
  B: 'b',
  CH: 'tʃ',
  D: 'd',
  DH: 'ð',
  EH: 'ɛ',
  ER: 'ɜːr',
  EY: 'eɪ',
  F: 'f',
  G: 'ɡ',
  HH: 'h',
  IH: 'ɪ',
  IY: 'iː',
  JH: 'dʒ',
  K: 'k',
  L: 'l',
  M: 'm',
  N: 'n',
  NG: 'ŋ',
  OW: 'oʊ',
  OY: 'ɔɪ',
  P: 'p',
  R: 'r',
  S: 's',
  SH: 'ʃ',
  T: 't',
  TH: 'θ',
  UH: 'ʊ',
  UW: 'uː',
  V: 'v',
  W: 'w',
  Y: 'j',
  Z: 'z',
  ZH: 'ʒ',
};

const VOWEL_PHONEMES = new Set([
  'AA',
  'AE',
  'AH',
  'AO',
  'AW',
  'AY',
  'EH',
  'ER',
  'EY',
  'IH',
  'IY',
  'OW',
  'OY',
  'UH',
  'UW',
]);

function arpabetToIpa(rawArpa: string): string {
  // Strip optional trailing comments like "# place, danish"
  const clean = rawArpa.replace(/\s*#.*$/, '').trim();
  if (!clean) return '';

  const tokens = clean.split(/\s+/);
  // Count vowels so we only emit primary stress mark ˈ on multi-syllable words (cleaner dictionary style)
  let vowelCount = 0;
  for (const tok of tokens) {
    const base = tok.replace(/[012]$/, '');
    if (VOWEL_PHONEMES.has(base)) vowelCount++;
  }

  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const stressMatch = tok.match(/([012])$/);
    const stress = stressMatch ? stressMatch[1] : null;
    const base = stressMatch ? tok.slice(0, -1) : tok;

    let sym = ARPABET_TO_IPA[base];
    if (!sym) continue;

    // Unstressed AH0 -> schwa ə; unstressed ER0 -> ər
    if (base === 'AH' && stress === '0') sym = 'ə';
    else if (base === 'ER' && stress === '0') sym = 'ər';

    if (vowelCount > 1) {
      if (stress === '1') out += 'ˈ';
      else if (stress === '2') out += 'ˌ';
    }
    out += sym;
  }

  return out;
}

function lookupCmuIpa(word: string, dict: CmuDict): string | null {
  const lower = word.toLowerCase();
  if (dict[lower]) {
    return arpabetToIpa(dict[lower]);
  }

  // Handle hyphenated compounds like "well-known" -> "wɛl-noʊn"
  if (lower.includes('-')) {
    const parts = lower.split('-').filter(Boolean);
    if (parts.length >= 2) {
      const ipaParts = parts.map((p) => lookupCmuIpa(p, dict));
      if (ipaParts.every(Boolean)) {
        return ipaParts.join('-');
      }
    }
  }

  // Handle simple plural/possessive/past/gerund fallback if inflected form isn't directly listed
  if (lower.endsWith("'s") && lower.length > 2) {
    const stem = lookupCmuIpa(lower.slice(0, -2), dict);
    if (stem) return `${stem}z`;
  }
  if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 3) {
    const stem = lookupCmuIpa(lower.slice(0, -1), dict);
    if (stem) return `${stem}z`;
  }
  if (lower.endsWith('ed') && lower.length > 4) {
    const stem =
      lookupCmuIpa(lower.slice(0, -2), dict) || lookupCmuIpa(lower.slice(0, -1), dict);
    if (stem) return `${stem}d`;
  }
  if (lower.endsWith('ing') && lower.length > 5) {
    const stem =
      lookupCmuIpa(lower.slice(0, -3), dict) || lookupCmuIpa(`${lower.slice(0, -3)}e`, dict);
    if (stem) return `${stem}ɪŋ`;
  }
  if (lower.endsWith('ly') && lower.length > 4) {
    const stem = lookupCmuIpa(lower.slice(0, -2), dict);
    if (stem) return `${stem}li`;
  }

  return null;
}

async function fetchFreeDictionaryApiIpa(word: string): Promise<string | null> {
  const lower = word.toLowerCase();
  if (freeDictIpaCache.has(lower)) {
    return freeDictIpaCache.get(lower) || null;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(lower)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) {
      freeDictIpaCache.set(lower, '');
      return null;
    }
    const data = await res.json();
    const first = Array.isArray(data) ? data[0] : null;
    const rawPhonetic: string =
      first?.phonetic ||
      (Array.isArray(first?.phonetics)
        ? first.phonetics.find((p: any) => typeof p?.text === 'string' && p.text.trim())?.text
        : '') ||
      '';
    const clean = rawPhonetic.replace(/^\/+|\/+$/g, '').trim();
    if (freeDictIpaCache.size > 1500) freeDictIpaCache.clear();
    freeDictIpaCache.set(lower, clean);
    return clean || null;
  } catch {
    return null;
  }
}

// Common short real words that should NEVER be merged with a neighbor unless neighbor is a broken non-word
const COMMON_SHORT_WORDS = new Set([
  'a',
  'i',
  'an',
  'as',
  'at',
  'be',
  'by',
  'do',
  'go',
  'he',
  'if',
  'in',
  'is',
  'it',
  'me',
  'my',
  'no',
  'of',
  'on',
  'or',
  'so',
  'to',
  'up',
  'us',
  'we',
  'am',
  'are',
  'and',
  'but',
  'can',
  'for',
  'had',
  'has',
  'her',
  'him',
  'his',
  'not',
  'now',
  'one',
  'our',
  'out',
  'she',
  'the',
  'too',
  'two',
  'was',
  'who',
  'why',
  'you',
]);

// Bound English suffixes that NEVER stand alone as real English words
const BOUND_SUFFIX_FRAGMENTS = new Set([
  'ing',
  'tion',
  'sion',
  'ation',
  'ment',
  'ness',
  'ity',
  'ous',
  'ious',
  'ful',
  'less',
  'able',
  'ible',
  'ive',
  'ize',
  'ise',
  'ed',
  'er',
  'est',
  'ly',
  'al',
  'ic',
  'ical',
  'ry',
  'ary',
  'ory',
  'ty',
  'cy',
  'th',
]);

function isDictWord(w: string, dict: CmuDict): boolean {
  const lower = w.toLowerCase();
  if (dict[lower]) return true;
  if (lower.endsWith('s') && lower.length > 3 && dict[lower.slice(0, -1)]) return true;
  if (lower.endsWith('ed') && lower.length > 4 && (dict[lower.slice(0, -2)] || dict[lower.slice(0, -1)])) {
    return true;
  }
  if (lower.endsWith('ing') && lower.length > 5 && (dict[lower.slice(0, -3)] || dict[`${lower.slice(0, -3)}e`])) {
    return true;
  }
  return false;
}

/**
 * 100% Zero-Cost Dictionary-Guided Split-Word Repair for English OCR/PDF text.
 * Safely rejoins broken OCR words like "inform ation" -> "information",
 * "learn ing" -> "learning", "im port ant" -> "important", without corrupting valid word pairs.
 */
export async function normalizeAndRepairTextFree(
  rawText: string,
  langHint?: 'TH' | 'EN' | 'CN' | 'JP' | 'KR'
): Promise<string> {
  const formatted = formatExtractedSnipText(rawText);
  if (!formatted) return '';
  if (langHint && langHint !== 'EN' && !/[A-Za-z]{2,}/.test(formatted)) {
    return formatted;
  }

  const dict = await getCmuDict();
  if (!dict || Object.keys(dict).length === 0) {
    return formatted;
  }

  const lines = formatted.split('\n');
  const repairedLines = lines.map((line) => {
    // Split into alternating tokens and spaces so punctuation & spacing stay exact
    const parts = line.split(/(\s+)/);
    const out: string[] = [];
    let i = 0;

    while (i < parts.length) {
      const cur = parts[i];
      if (!cur || /^\s+$/.test(cur)) {
        out.push(cur);
        i++;
        continue;
      }

      // Check 3-token split first (e.g., "im port ant" -> "important", "in form ation" -> "information")
      if (
        i + 4 < parts.length &&
        parts[i + 1] === ' ' &&
        parts[i + 3] === ' ' &&
        /^[A-Za-z]+$/.test(cur) &&
        /^[a-z]+$/.test(parts[i + 2]) &&
        /^[a-z]+([,.;:!?]*)$/.test(parts[i + 4])
      ) {
        const m3 = parts[i + 4].match(/^([a-z]+)([,.;:!?]*)$/);
        if (m3) {
          const w1 = cur;
          const w2 = parts[i + 2];
          const w3 = m3[1];
          const punct = m3[2];
          const joined3 = `${w1}${w2}${w3}`;
          const anyInvalid =
            !isDictWord(w1, dict) ||
            !isDictWord(w2, dict) ||
            !isDictWord(w3, dict) ||
            BOUND_SUFFIX_FRAGMENTS.has(w3.toLowerCase());
          if (anyInvalid && isDictWord(joined3, dict)) {
            out.push(`${joined3}${punct}`);
            i += 5;
            continue;
          }
        }
      }

      // Check 2-token split (e.g., "inform ation" -> "information", "learn ing" -> "learning", "pro crastination")
      if (
        i + 2 < parts.length &&
        parts[i + 1] === ' ' &&
        /^[A-Za-z]+$/.test(cur) &&
        /^[a-z]+([,.;:!?]*)$/.test(parts[i + 2])
      ) {
        const m2 = parts[i + 2].match(/^([a-z]+)([,.;:!?]*)$/);
        if (m2) {
          const w1 = cur;
          const w2 = m2[1];
          const punct = m2[2];
          const w1Low = w1.toLowerCase();
          const w2Low = w2.toLowerCase();
          const joined2 = `${w1}${w2}`;

          const w1Valid = isDictWord(w1Low, dict);
          const w2Valid = isDictWord(w2Low, dict);
          const w2IsSuffix = BOUND_SUFFIX_FRAGMENTS.has(w2Low);

          const shouldMerge =
            isDictWord(joined2, dict) &&
            (
              // At least one piece is NOT a real English word (and avoid merging "a" / "I" with valid words)
              (!w1Valid && !COMMON_SHORT_WORDS.has(w2Low)) ||
              (!w2Valid && !COMMON_SHORT_WORDS.has(w1Low)) ||
              // Or w2 is a dangling suffix fragment ("learn ing", "develop ment", "happi ness")
              (w2IsSuffix && !COMMON_SHORT_WORDS.has(w1Low) && w1Low.length >= 2)
            );

          if (shouldMerge) {
            out.push(`${joined2}${punct}`);
            i += 3;
            continue;
          }
        }
      }

      out.push(cur);
      i++;
    }

    return out.join('').replace(/[ \t]{2,}/g, ' ').trim();
  });

  return repairedLines.join('\n').trim();
}

/**
 * Generates 100% Free Chinese Pinyin (with tone marks) using pinyin-pro.
 */
export function generateChinesePinyinFree(text: string): string {
  const clean = text.trim();
  if (!clean || !/[\u4e00-\u9fff]/.test(clean)) return '';
  try {
    const out = pinyin(clean, {
      toneType: 'symbol',
      nonZh: 'consecutive',
      v: true,
    });
    return out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([,.;:!?，。！？；：、])/g, '$1')
      .trim();
  } catch {
    return '';
  }
}

/**
 * Generates 100% Free English IPA Phonetics using the 135,000-word CMU dictionary
 * (+ free keyless dictionaryapi.dev fallback for rare single words).
 */
export async function generateEnglishIpaFree(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean || !/[A-Za-z]/.test(clean)) return '';

  const dict = await getCmuDict();
  // Match English word tokens (including contractions & hyphenated words)
  const wordMatches = clean.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
  if (wordMatches.length === 0) return '';

  // Cap at 40 words so long paragraphs stay crisp & snappy
  const limitedWords = wordMatches.slice(0, 40);
  const ipaTokens: string[] = [];
  let matchedCount = 0;

  for (const rawWord of limitedWords) {
    const normalized = rawWord.replace(/’/g, "'");
    let ipa = lookupCmuIpa(normalized, dict);

    // Only hit free dictionaryapi.dev for rare unmapped words on short inputs (<= 5 words)
    if (!ipa && limitedWords.length <= 5 && /^[A-Za-z]{2,}$/.test(normalized)) {
      ipa = await fetchFreeDictionaryApiIpa(normalized);
    }

    if (ipa) {
      ipaTokens.push(ipa);
      matchedCount++;
    } else {
      ipaTokens.push(rawWord.toLowerCase());
    }
  }

  if (matchedCount === 0) return '';
  const suffix = wordMatches.length > 40 ? ' …' : '';
  return `/${ipaTokens.join(' ')}${suffix}/`;
}

/**
 * Unified 0-Baht Reading Generator for any supported language:
 * - CN -> Tone-marked Pinyin via pinyin-pro
 * - EN -> IPA Phonetics via CMU 135k dict + free fallback
 * - JP / KR -> preserves Google Translate's Romaji / Romanization when present
 * - TH -> empty (Thai readers don't need ugly RTGS romanization)
 */
export async function generateFreeReadingForLang(
  text: string,
  lang: 'TH' | 'EN' | 'CN' | 'JP' | 'KR',
  fallbackReading?: string
): Promise<string> {
  const clean = (text || '').trim();
  if (!clean) return '';

  if (lang === 'TH') return '';
  if (lang === 'CN') {
    const py = generateChinesePinyinFree(clean);
    return py || (fallbackReading || '').trim();
  }
  if (lang === 'EN') {
    const ipa = await generateEnglishIpaFree(clean);
    return ipa || '';
  }
  // JP / KR: keep Google/Bing Romaji/Romanization if it's distinct from raw text
  const fb = (fallbackReading || '').trim();
  if (fb && fb.toLowerCase() !== clean.toLowerCase()) return fb;
  return '';
}
