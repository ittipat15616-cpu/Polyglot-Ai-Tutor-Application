/**
 * 100% Zero-Cost Language-Aware Text Organizer & Spacing Normalizer.
 * Cleans up awkward OCR / PDF / DOM spacing, broken hyphenated line wraps,
 * stray CJK/Thai spaces, and punctuation gaps so both reading and TTS sound natural.
 */

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_OR_PUNCT_RE =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const THAI_CHAR_RE = /[\u0e00-\u0e7f]/;

/**
 * Strips stray border-line OCR noise like isolated pipes or underscores at line edges.
 */
function stripEdgeOcrArtifacts(line: string): string {
  return line
    .replace(/^[\s|¦│┃_~`•·]+(?=\S)/, '')
    .replace(/(?<=\S)[\s|¦│┃_~`]+$/, '')
    .trim();
}

/**
 * Repairs wide-tracked single-letter runs produced by OCR on headings/spaced PDFs
 * (e.g., "H e l l o  w o r l d" -> "Hello world") while keeping real 1-letter words ("a", "I").
 */
function collapseSpacedLatinLetters(text: string): string {
  // Match 3+ consecutive single Latin letters separated by single spaces (e.g. "T h e" or "C A T")
  return text.replace(
    /(^|[\s([{"'“‘])([A-Za-z](?: [A-Za-z]){2,})(?=$|[\s.,!?;:)\]}"'”’])/g,
    (match, prefix: string, run: string) => {
      const letters = run.split(' ');
      // Guard against real English phrases like "I a m" -> actually "I am" is better handled carefully:
      // If first letter is "I" followed by lowercase "a m" -> "I am"
      if (letters[0] === 'I' && letters.length === 3 && letters[1] === 'a' && letters[2] === 'm') {
        return `${prefix}I am`;
      }
      // If all single letters are uppercase OR all lowercase OR Title-case single letters ("H e l l o")
      const isTitleCaseRun =
        /^[A-Z]$/.test(letters[0]) && letters.slice(1).every((c) => /^[a-z]$/.test(c));
      const isAllLower = letters.every((c) => /^[a-z]$/.test(c));
      const isAllUpper = letters.every((c) => /^[A-Z]$/.test(c));
      if (isTitleCaseRun || isAllLower || isAllUpper) {
        return `${prefix}${letters.join('')}`;
      }
      return match;
    }
  );
}

/**
 * Collapses obvious OCR-inserted spaces between Thai characters (e.g., "ส วั ส ดี ค รั บ" -> "สวัสดีครับ")
 * while keeping legitimate Thai clause spaces between longer word clusters intact.
 */
function normalizeThaiSpacing(text: string): string {
  let out = text;
  // Never leave space before Thai combining vowels / tone marks / thanthakhat
  out = out.replace(/[ \t]+([\u0e31\u0e34-\u0e3a\u0e47-\u0e4e])/g, '$1');
  // Never leave space right after leading Thai vowels เ แ โ ใ ไ
  out = out.replace(/([\u0e40-\u0e44])[ \t]+([\u0e01-\u0e2e])/g, '$1$2');
  // Never leave space right before sara a / sara aa / sara am
  out = out.replace(/([\u0e01-\u0e2e\u0e31\u0e34-\u0e3a\u0e47-\u0e4e])[ \t]+([\u0e30\u0e32\u0e33])/g, '$1$2');

  // If 3+ consecutive short Thai fragments (1–2 base chars) are separated by single spaces, OCR split the word
  out = out.replace(
    /([\u0e01-\u0e4e]{1,2}(?: [ \t]*[\u0e01-\u0e4e]{1,2}){2,})/g,
    (match) => match.replace(/[ \t]+/g, '')
  );

  return out;
}

/**
 * Eliminates spurious spaces inside Chinese/Japanese runs & around CJK punctuation.
 */
function normalizeCjkSpacing(text: string): string {
  let out = text;
  let prev = '';
  // Iterate to fixed point so "你 好 世 界" collapses completely to "你好世界"
  while (out !== prev) {
    prev = out;
    out = out.replace(
      /([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])[ \t]+([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g,
      '$1$2'
    );
  }
  // Strip spaces directly around CJK punctuation marks
  out = out.replace(/[ \t]+([，。！？；：、）》」』】])/g, '$1');
  out = out.replace(/([（《「『【])[ \t]+/g, '$1');
  out = out.replace(/([，。！？；：、])[ \t]+([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff])/g, '$1$2');
  return out;
}

/**
 * Cleans English/Latin contractions, punctuation spacing, brackets, and common OCR glitches.
 */
function normalizeLatinSpacing(text: string): string {
  let out = text;

  // Fix common OCR confusion at start of contractions ("l'm" -> "I'm", "|'ve" -> "I've", "|t" -> "It")
  out = out.replace(/(^|[\s([{"'“‘])[l|]['’](m|ve|ll|d)\b/g, "$1I'$2");
  out = out.replace(/(^|[\s([{"'“‘])\|([A-Za-z]{1,})/g, '$1I$2');

  // Fix spaced-out contractions & possessives ("don ' t" -> "don't", "it ' s" -> "it's")
  out = out.replace(
    /([A-Za-z]+)[ \t]*['’][ \t]*(t|s|m|re|ve|ll|d)\b/gi,
    "$1'$2"
  );

  // Collapse wide-tracked spaced letters ("H e l l o" -> "Hello")
  out = collapseSpacedLatinLetters(out);

  // Remove space BEFORE standard closing punctuation
  out = out.replace(/[ \t]+([,.;:!?%)\]}”’])/g, '$1');
  // Remove space AFTER opening brackets/quotes
  out = out.replace(/([(\[{“‘])[ \t]+/g, '$1');

  // Ensure a single space AFTER , ; : ! ? when immediately followed by a letter (keeps 1,000 and 12:30 intact)
  out = out.replace(/([,;:!?])([A-Za-z\u0e00-\u0e7f])/g, '$1 $2');
  // Period followed by Capital letter (sentence boundary) unless part of acronym like U.S.A.
  out = out.replace(/(?<![A-Z])\.([A-Z][a-z])/g, '. $1');

  // Clean stray spaces around hyphens inside compound words ("well - known" -> "well-known")
  out = out.replace(/([A-Za-z])[ \t]+-[ \t]+([A-Za-z])/g, '$1-$2');

  return out;
}

function isLikelyListLine(line: string): boolean {
  return /^(?:[-•·▪◦*]|\d+[.)]|[A-Za-z][.)]|\(\d+\)|\([A-Za-z]\))\s+/.test(line);
}

function endsWithHardStop(line: string): boolean {
  return /[.!?;:。！？；：…]$/.test(line.trim());
}

/**
 * Reflows soft visual line-wraps into natural sentences while preserving real paragraph/bullet breaks.
 */
function reflowWrappedLines(raw: string): string {
  // First de-hyphenate English words broken across a line wrap ("pro-\ncrastination" -> "procrastination")
  const dehyphenated = raw.replace(/([A-Za-z])-[ \t]*\n[ \t]*([a-z])/g, '$1$2');

  const rawLines = dehyphenated.split('\n').map(stripEdgeOcrArtifacts);
  const paragraphs: string[] = [];
  let current = '';

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line) {
      if (current) {
        paragraphs.push(current);
        current = '';
      }
      continue;
    }

    if (!current) {
      current = line;
      continue;
    }

    // Preserve explicit list items or hard sentence endings that look like headings/bullets
    if (isLikelyListLine(line) || (endsWithHardStop(current) && current.length < 48 && line.length < 48)) {
      paragraphs.push(current);
      current = line;
      continue;
    }

    const lastChar = current[current.length - 1];
    const firstChar = line[0];

    // Join soft-wrapped CJK or Thai lines WITHOUT inserting an awkward space
    if (
      (CJK_OR_PUNCT_RE.test(lastChar) && CJK_OR_PUNCT_RE.test(firstChar)) ||
      (THAI_CHAR_RE.test(lastChar) && THAI_CHAR_RE.test(firstChar) && !endsWithHardStop(current))
    ) {
      current += line;
    } else if (CJK_CHAR_RE.test(lastChar) || CJK_CHAR_RE.test(firstChar)) {
      current += line;
    } else {
      current += ' ' + line;
    }
  }

  if (current) {
    paragraphs.push(current);
  }

  return paragraphs.join('\n');
}

/**
 * Full zero-cost formatting pipeline for both DOM-captured and OCR-captured text.
 */
export function formatExtractedSnipText(raw: string): string {
  if (!raw) return '';

  // 1. Unicode NFKC normalization (fixes ﬁ/ﬂ ligatures, full-width Latin, weird spaces)
  let text = raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");

  // 2. Reflow soft-wrapped lines & strip edge OCR artifacts
  text = reflowWrappedLines(text);

  // 3. Apply language-specific spacing polish line by line
  const cleanedLines = text
    .split('\n')
    .map((line) => {
      let l = line.replace(/[ \t]{2,}/g, ' ').trim();
      if (!l) return '';
      if (CJK_OR_PUNCT_RE.test(l)) {
        l = normalizeCjkSpacing(l);
      }
      if (THAI_CHAR_RE.test(l)) {
        l = normalizeThaiSpacing(l);
      }
      if (/[A-Za-z]/.test(l)) {
        l = normalizeLatinSpacing(l);
      }
      return l.replace(/[ \t]{2,}/g, ' ').trim();
    })
    .filter(Boolean);

  return cleanedLines.join('\n').trim();
}
