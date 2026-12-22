export type MainKaraokeLanguage = 'en' | 'zh';

/**
 * Standard lowercase language code (e.g. 'en', 'zh', 'ja', 'ko', 'th', 'fr', 'es', 'de', 'vi', 'id', 'other').
 */
export type KaraokeLanguage = string;

export type KaraokeDifficulty = 'beginner' | 'intermediate' | 'advanced';

export type KaraokeMood = 'pop-easy' | 'classic-love' | 'modern-hits' | 'ost-ballad';

export interface CuratedSong {
  id: string;
  title: string;
  artist: string;
  language: MainKaraokeLanguage;
  difficulty: KaraokeDifficulty;
  levelBadge: string; // e.g. 'A1-A2' or 'HSK 1-2'
  mood: KaraokeMood;
  searchQuery: string;
  lrcTitle: string;
  lrcArtist: string;
  learningTipTh: string;
  verifiedVideoId?: string;
  backupVideoIds?: string[];
  verifiedLrcId?: number;
  fallbackVideoId?: string;
}

export interface KaraokeWordTiming {
  text: string;     // Exact token segment (e.g. "Hello " or single Chinese char "月" with attached punctuation)
  startSec: number; // Start time in seconds (-1 if not stamped yet)
  endSec: number;   // End time in seconds (-1 if not stamped yet)
}

export interface KaraokeLine {
  index: number;
  timeSec: number; // Start time in seconds (-1 if unsynced/plain)
  endSec: number;  // End time in seconds (-1 if unsynced/plain)
  text: string;    // Original lyric line (any language)
  pinyin?: string; // Tone-marked Pinyin for Chinese songs (legacy + CN compat)
  reading?: string; // Generalized reading / romanization / pronunciation guide for any language
  thaiTranslation: string; // Natural Thai translation (empty in 100% free lyrics-only mode)
  words?: KaraokeWordTiming[]; // Optional precision word/character-level tap-synced timings
  /** Ephemeral server-signed HMAC proof confirming this translation came from our AI (stripped before Firestore writes) */
  aiProof?: string;
}

export interface KaraokeVocabItem {
  word: string;
  reading?: string; // Pinyin, Romaji, Korean romanization, or pronunciation hint
  meaningTh: string;
  partOfSpeech?: string;
  exampleLine: string;
  noteTh?: string;
}

export type KaraokeCacheStatus = 'complete' | 'partial' | 'uncached';

export interface KaraokeCacheManifestEntry {
  status: 'complete' | 'partial';
  translatedLines: number;
  totalLines: number;
}

export interface KaraokeSongData {
  songKey: string;
  curatedId?: string;
  videoId: string;
  alternativeVideoIds?: string[];
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  difficulty?: KaraokeDifficulty;
  thumbnailUrl: string;
  durationSec: number;
  isSynced: boolean;
  hasWordSync?: boolean;
  lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
  hasTranslation?: boolean;
  hasReading?: boolean;
  cacheStatus?: KaraokeCacheStatus;
  translatedLines?: number;
  totalLines?: number;
  isPublishedToCommunity?: boolean;
  isPrivateSong?: boolean;
  hasPersonalOverride?: boolean;
  lines: KaraokeLine[];
  vocabDeck: KaraokeVocabItem[];
  playCount?: number;
  cachedAt: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface KaraokeUserOverride {
  songKey: string;
  curatedId?: string;
  videoId: string;
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  thumbnailUrl: string;
  durationSec: number;
  isSynced: boolean;
  hasWordSync?: boolean;
  lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
  hasTranslation?: boolean;
  hasReading?: boolean;
  isPrivateSong?: boolean;
  syncOffsetSec?: number;
  lines: KaraokeLine[];
  vocabDeck?: KaraokeVocabItem[];
  createdAt?: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface CommunityKaraokeSong {
  songKey: string;
  videoId: string;
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  thumbnailUrl: string;
  durationSec: number;
  lineCount: number;
  vocabCount: number;
  isSynced: boolean;
  hasWordSync?: boolean;
  hasTranslation?: boolean;
  hasReading?: boolean;
  isPublic: boolean;
  playCount: number;
  addedAt: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface LrcCandidate {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration: number;
  hasSynced: boolean;
  syncedLyrics?: string;
  plainLyrics?: string;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  artist: string;
  thumbnailUrl: string;
  durationSec: number;
  durationLabel: string;
  views?: number;
  isCached?: boolean;
  cachedSongKey?: string;
  cacheStatus?: KaraokeCacheStatus;
  translatedLines?: number;
  totalLines?: number;
}

export interface KaraokeFavorite {
  songKey: string;
  curatedId?: string;
  videoId?: string;
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  thumbnailUrl?: string;
  addedAt: number;
}

export interface KaraokeHistoryItem {
  songKey: string;
  curatedId?: string;
  videoId: string;
  title: string;
  artist: string;
  language: KaraokeLanguage;
  languageLabel?: string;
  thumbnailUrl: string;
  lastPlayedAt: number;
  playCount: number;
  bestQuizScore?: number;
  bestQuizTotal?: number;
}

export interface WordExplainResult {
  word: string;
  reading?: string;
  meaningTh: string;
  contextExplanationTh: string;
  example?: string;
}
