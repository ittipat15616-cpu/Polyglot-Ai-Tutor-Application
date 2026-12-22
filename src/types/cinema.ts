export type MainCinemaLanguage = 'en' | 'zh';

/**
 * Standard lowercase language code (e.g. 'en', 'zh', 'ja', 'ko', 'fr', 'es', 'other')
 */
export type CinemaLanguage = string;

export type CinemaCategory = 'movies' | 'animation' | 'shorts' | 'talks';

export type CinemaDifficulty = 'beginner' | 'intermediate' | 'advanced';

export type CinemaCacheStatus = 'complete' | 'partial' | 'uncached';

export type CinemaSourceType = 'youtube' | 'local_mp4';

export type CinemaChunkSourceMethod =
  | 'youtube_cc'
  | 'srt_import'
  | 'script_paste'
  | 'mp4_transcribe'
  | 'gemini_youtube';

export type CinemaCaptionFetchStatus =
  | 'cached_chunks'
  | 'cached_raw'
  | 'fetched_fresh'
  | 'no_native_cc'
  | 'quota_exhausted'
  | 'user_daily_limit'
  | 'missing_api_key'
  | 'unavailable';

export const CINEMA_CHUNK_DURATION_SEC = 300; // 5 minutes per chunk (used for MP4 AI audio transcription)
export const CINEMA_SUBTITLE_PACK_MAX_LINES = 60;
export const CINEMA_SUBTITLE_PACK_MAX_CHARS = 2500;
export const CINEMA_SUBTITLE_PACK_CREDITS = 1;

export interface CinemaWordTiming {
  text: string;
  startSec: number;
  endSec: number;
}

export interface CinemaRawCaptionLine {
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
}

export interface CinemaLine {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  speaker?: string;
  text: string;
  reading?: string; // Pinyin / phonetic guide / reading
  pinyin?: string;
  thaiTranslation: string;
  slangNote?: string;
  words?: CinemaWordTiming[];
  /** Ephemeral server-signed HMAC proof confirming this translation came from our AI (stripped before Firestore writes) */
  aiProof?: string;
}

export interface CinemaKeyExpression {
  expression: string;
  reading?: string;
  meaningTh: string;
  registerTh?: string; // e.g. ภาษาพูด / สแลง / สุภาพ
  exampleLine: string;
  usageTipTh?: string;
}

export interface CinemaChunkData {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  lines: CinemaLine[];
  keyExpressions: CinemaKeyExpression[];
  sourceMethod: CinemaChunkSourceMethod;
  cachedAt: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface CinemaClipSummary {
  summaryTh: string;
  summaryTargetLang: string;
  keyCharactersOrSpeakers: string[];
  mainThemes: string[];
  discussionQuestions: string[];
  lineCount: number;
  cachedAt: number;
  createdByUid?: string;
}

export interface CinemaCacheManifestEntry {
  videoKey: string;
  videoId?: string;
  curatedId?: string;
  status: 'complete' | 'partial' | 'uncached';
  cachedChunkIndices: number[];
  totalChunks: number;
  translatedLineCount?: number;
  totalLineCount?: number;
  durationSec: number;
  language: CinemaLanguage;
  languageLabel?: string;
  category?: CinemaCategory;
  title?: string;
  channel?: string;
  thumbnailUrl?: string;
  playCount?: number;
  updatedAt?: number;
  createdByUid?: string;
}

export interface CuratedCinemaClip {
  id: string;
  videoId: string;
  title: string;
  channel: string;
  language: MainCinemaLanguage;
  category: CinemaCategory;
  difficulty: CinemaDifficulty;
  levelBadge: string; // e.g. 'A2–B1', 'HSK 2–3'
  durationSec: number;
  durationLabel: string;
  descriptionTh: string;
  thumbnailUrl: string;
  hasCaptionsHint: boolean;
}

export interface CinemaSearchResult {
  videoId: string;
  title: string;
  channel: string;
  thumbnailUrl: string;
  durationSec: number;
  durationLabel: string;
  views?: number;
  hasCaptions: boolean | null; // true = CC found, false = no CC, null = unknown
  captionLangs?: string[];
  cacheStatus: CinemaCacheStatus;
  cachedChunkIndices: number[];
  totalChunks: number;
}

export interface CinemaVideoSession {
  videoKey: string;
  sourceType: CinemaSourceType;
  videoId?: string;
  curatedId?: string;
  localObjectUrl?: string;
  localFileName?: string;
  localFile?: File;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  difficulty?: CinemaDifficulty;
  levelBadge?: string;
  thumbnailUrl: string;
  durationSec: number;
  totalChunks: number;
  cachedChunkIndices: number[];
  cacheStatus: CinemaCacheStatus;
  hasCaptions?: boolean;
  captionLangs?: string[];
  chunks: Record<number, CinemaChunkData>;
  rawCaptionsByChunk?: Record<number, CinemaRawCaptionLine[]>;
  captionFetchStatus?: CinemaCaptionFetchStatus;
  captionFetchMessage?: string;
  clipSummary?: CinemaClipSummary;
  isCommunityPublished?: boolean;
  hasPersonalOverride?: boolean;
  resumeTimeSec?: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface CinemaUserOverride {
  videoKey: string;
  videoId?: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl?: string;
  durationSec: number;
  totalChunks: number;
  chunks: Record<number, CinemaChunkData>;
  syncOffsetSec?: number;
  updatedAt: number;
  createdByUid?: string;
}

export interface CinemaHistoryItem {
  videoKey: string;
  sourceType: CinemaSourceType;
  videoId?: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  resumeTimeSec: number;
  lastWatchedAt: number;
  watchCount: number;
}

export interface CinemaBookmark {
  id: string;
  videoKey: string;
  videoId?: string;
  title: string;
  language: CinemaLanguage;
  startSec: number;
  endSec: number;
  speaker?: string;
  text: string;
  reading?: string;
  thaiTranslation: string;
  slangNote?: string;
  createdAt: number;
}

export interface CinemaFavorite {
  videoKey: string;
  videoId?: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  addedAt: number;
}

export interface CinemaWordExplainResult {
  word: string;
  reading?: string;
  literalMeaningTh: string;
  sceneMeaningTh: string;
  registerTh: string;
  usageTipTh: string;
  example?: string;
}

export interface CinemaResolveResponse {
  videoKey: string;
  videoId: string;
  curatedId?: string;
  title: string;
  channel: string;
  language: CinemaLanguage;
  languageLabel?: string;
  category: CinemaCategory;
  thumbnailUrl: string;
  durationSec: number;
  totalChunks: number;
  cacheStatus: CinemaCacheStatus;
  cachedChunkIndices: number[];
  chunks: Record<number, CinemaChunkData>;
  hasCaptions: boolean;
  captionLangs: string[];
  rawCaptionsByChunk: Record<number, CinemaRawCaptionLine[]>;
  captionFetchStatus?: CinemaCaptionFetchStatus;
  captionFetchMessage?: string;
  clipSummary?: CinemaClipSummary;
  isCommunityPublished?: boolean;
  createdByUid?: string;
  similarCcClips?: CuratedCinemaClip[];
}
