import {
  CINEMA_CHUNK_DURATION_SEC,
  CINEMA_SUBTITLE_PACK_CREDITS,
  CINEMA_SUBTITLE_PACK_MAX_CHARS,
  CINEMA_SUBTITLE_PACK_MAX_LINES,
  CinemaChunkData,
  CinemaRawCaptionLine,
} from '../types/cinema';

export function splitLinesIntoSubtitlePacks<T extends { text: string }>(
  lines: T[],
  maxLines = CINEMA_SUBTITLE_PACK_MAX_LINES,
  maxChars = CINEMA_SUBTITLE_PACK_MAX_CHARS
): T[][] {
  const packs: T[][] = [];
  let current: T[] = [];
  let currentChars = 0;

  for (const line of lines) {
    const cleanLen = Math.min(350, String(line.text || '').trim().length);
    if (cleanLen === 0) continue;

    const wouldExceedLines = current.length >= maxLines;
    const wouldExceedChars = current.length > 0 && currentChars + cleanLen > maxChars;
    if (wouldExceedLines || wouldExceedChars) {
      packs.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(line);
    currentChars += cleanLen;
  }

  if (current.length > 0) {
    packs.push(current);
  }
  return packs;
}

export function summarizeSubtitlePackCost<T extends { text: string }>(lines: T[]): {
  lineCount: number;
  charCount: number;
  packCount: number;
  creditCost: number;
  packs: T[][];
} {
  const packs = splitLinesIntoSubtitlePacks(lines);
  const lineCount = packs.reduce((sum, p) => sum + p.length, 0);
  const charCount = packs.reduce(
    (sum, p) => sum + p.reduce((s, l) => s + Math.min(350, String(l.text || '').trim().length), 0),
    0
  );
  const packCount = packs.length;
  return {
    lineCount,
    charCount,
    packCount,
    creditCost: packCount * CINEMA_SUBTITLE_PACK_CREDITS,
    packs,
  };
}

export function formatTimeMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function formatChunkRangeLabel(chunkIndex: number, totalDurationSec: number): string {
  const start = chunkIndex * CINEMA_CHUNK_DURATION_SEC;
  const end = Math.min(Math.max(start + 1, totalDurationSec), (chunkIndex + 1) * CINEMA_CHUNK_DURATION_SEC);
  return `${formatTimeMMSS(start)}–${formatTimeMMSS(end)}`;
}

export function makeLocalMp4VideoKey(file: File): string {
  const safeName = file.name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'clip';
  return `mp4_${safeName}_${file.size}_${file.lastModified}`;
}

function parseTimestampToSec(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => parseFloat(p));
  if (parts.length === 3) {
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  }
  if (parts.length === 2) {
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  return parseFloat(clean) || 0;
}

/**
 * Parse .srt or .vtt subtitle file text into timestamped CinemaRawCaptionLine[]
 */
export function parseSrtOrVtt(content: string): CinemaRawCaptionLine[] {
  const normalized = String(content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const results: CinemaRawCaptionLine[] = [];

  for (const block of blocks) {
    const rawLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) continue;
    if (/^WEBVTT/i.test(rawLines[0]) || /^NOTE\b/i.test(rawLines[0])) continue;

    const timeIdx = rawLines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;

    const timeLine = rawLines[timeIdx];
    const [startRaw, endRest] = timeLine.split('-->');
    if (!startRaw || !endRest) continue;
    const endRaw = endRest.trim().split(/\s+/)[0];

    const startSec = Math.max(0, Math.round(parseTimestampToSec(startRaw) * 100) / 100);
    const endSec = Math.max(startSec + 0.5, Math.round(parseTimestampToSec(endRaw) * 100) / 100);

    const textJoined = rawLines
      .slice(timeIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\{[^}]+\}/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!textJoined) continue;

    let speaker: string | undefined;
    let text = textJoined;
    const spMatch = textJoined.match(/^([A-Za-z0-9\u0E00-\u0E7F\u4E00-\u9FFF _-]{1,24}):\s+(.+)$/);
    if (spMatch) {
      speaker = spMatch[1].trim();
      text = spMatch[2].trim();
    }

    results.push({ startSec, endSec, text, speaker });
  }

  return results.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Convert plain pasted script lines into evenly spaced caption lines across a segment window
 */
export function parsePlainScriptToCaptions(
  script: string,
  chunkStartSec: number,
  windowDurationSec: number
): CinemaRawCaptionLine[] {
  const lines = String(script || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];

  // If user pasted SRT/VTT content into the textarea, detect and parse directly!
  if (script.includes('-->')) {
    const parsed = parseSrtOrVtt(script);
    if (parsed.length > 0) return parsed;
  }

  const safeDur = Math.max(15, Math.min(CINEMA_CHUNK_DURATION_SEC, windowDurationSec || 240));
  const step = safeDur / lines.length;

  return lines.slice(0, 140).map((raw, idx) => {
    let speaker: string | undefined;
    let text = raw;
    const spMatch = raw.match(/^([A-Za-z0-9\u0E00-\u0E7F\u4E00-\u9FFF _-]{1,24}):\s+(.+)$/);
    if (spMatch) {
      speaker = spMatch[1].trim();
      text = spMatch[2].trim();
    }
    const startSec = Math.round((chunkStartSec + idx * step) * 100) / 100;
    const endSec = Math.round((chunkStartSec + (idx + 1) * step) * 100) / 100;
    return { startSec, endSec, text, speaker };
  });
}

export function groupRawCaptionsByChunk(
  lines: CinemaRawCaptionLine[],
  totalChunks: number
): Record<number, CinemaRawCaptionLine[]> {
  const grouped: Record<number, CinemaRawCaptionLine[]> = {};
  for (let i = 0; i < totalChunks; i++) {
    grouped[i] = [];
  }
  for (const line of lines) {
    const idx = Math.max(
      0,
      Math.min(totalChunks - 1, Math.floor(line.startSec / CINEMA_CHUNK_DURATION_SEC))
    );
    if (!grouped[idx]) grouped[idx] = [];
    grouped[idx].push(line);
  }
  return grouped;
}

/**
 * Read metadata duration of a local MP4/WebM video file in the browser (zero upload)
 */
export function probeLocalVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const cleanup = () => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    };
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 300;
      cleanup();
      resolve(Math.round(dur));
    };
    video.onerror = () => {
      cleanup();
      resolve(300);
    };
    video.src = url;
  });
}

function encodeMonoPcm16Wav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

/**
 * Browser-side 5-minute MP4 audio slicer!
 * Decodes local MP4/audio file, extracts ONLY [chunkStartSec, chunkEndSec],
 * downsamples to mono 16kHz WAV (~9.6MB for 5 mins, safely below 18MB ceiling).
 * Zero full-video upload to the server!
 */
export async function extractAudioChunkFromLocalFile(
  file: File,
  chunkIndex: number,
  totalDurationSec: number
): Promise<{
  audioBase64: string;
  mimeType: string;
  chunkStartSec: number;
  chunkDurationSec: number;
}> {
  const chunkStartSec = chunkIndex * CINEMA_CHUNK_DURATION_SEC;
  const chunkEndSec = Math.min(totalDurationSec, chunkStartSec + CINEMA_CHUNK_DURATION_SEC);
  const chunkDurationSec = Math.max(1, chunkEndSec - chunkStartSec);

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('เบราว์เซอร์นี้ไม่รองรับการสกัดเสียงจากไฟล์วิดีโอ (Web Audio API)');
  }

  // Guard huge raw files (> 350MB) that could exceed mobile RAM during decodeAudioData
  if (file.size > 350 * 1024 * 1024) {
    throw new Error(
      'ไฟล์วิดีโอมีขนาดใหญ่เกิน 350MB สำหรับการถอดเสียงบนเบราว์เซอร์ แนะนำให้นำเข้าไฟล์ซับ (.srt) ควบคู่กับวิดีโอนี้แทนครับ'
    );
  }

  const arrayBuffer = await file.arrayBuffer();
  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    const actualStart = Math.min(chunkStartSec, Math.max(0, decoded.duration - 1));
    const actualEnd = Math.min(decoded.duration, actualStart + chunkDurationSec);
    const sliceLenSec = Math.max(1, actualEnd - actualStart);

    const targetRate = 16000;
    const targetFrames = Math.ceil(sliceLenSec * targetRate);
    const offlineCtx = new OfflineAudioContext(1, targetFrames, targetRate);

    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0, actualStart, sliceLenSec);

    const rendered = await offlineCtx.startRendering();
    const monoSamples = rendered.getChannelData(0);
    const wavBuffer = encodeMonoPcm16Wav(monoSamples, targetRate);
    const audioBase64 = arrayBufferToBase64(wavBuffer);

    return {
      audioBase64,
      mimeType: 'audio/wav',
      chunkStartSec: actualStart,
      chunkDurationSec: sliceLenSec,
    };
  } finally {
    try {
      await audioCtx.close();
    } catch {}
  }
}

// =========================================================================
// IndexedDB Cache for Local MP4 Chunks (0 credits on repeat opens!)
// =========================================================================

const IDB_NAME = 'polyglot_cinema_mp4_cache_v1';
const IDB_STORE = 'mp4_chunks';

function openCinemaIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'videoKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadLocalMp4ChunksCache(
  videoKey: string
): Promise<Record<number, CinemaChunkData>> {
  const db = await openCinemaIdb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(videoKey);
      req.onsuccess = () => {
        const rec = req.result;
        resolve(rec?.chunks && typeof rec.chunks === 'object' ? rec.chunks : {});
      };
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    }
  });
}

export async function saveLocalMp4ChunkCache(
  videoKey: string,
  chunk: CinemaChunkData
): Promise<void> {
  const db = await openCinemaIdb();
  if (!db) return;
  const existing = await loadLocalMp4ChunksCache(videoKey);
  const nextChunks = { ...existing, [chunk.chunkIndex]: chunk };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({
        videoKey,
        chunks: nextChunks,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
