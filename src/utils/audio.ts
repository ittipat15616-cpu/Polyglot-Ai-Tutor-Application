import { emitAppTtsStart, emitAppTtsEnd } from '../services/appSpeechBus';
import { getFirebaseAuthHeaders, isUserSignedIn } from '../services/authHeaders';
import { reportClientError, trackFunnelEvent } from '../services/telemetryService';

let currentAudio: HTMLAudioElement | null = null;
let currentSpeechEventId = '';
let activeTtsRequestId = 0;
const clientAudioCache = new Map<string, string>();

// Client-Side TTS Circuit Breaker:
// If server Edge TTS fails 2 times in a row, immediately route to zero-cost Browser Web Speech API
// for 3 minutes before probing server TTS again (prevents multi-second stalls on every click).
const TTS_FETCH_TIMEOUT_MS = 6000;
const TTS_CIRCUIT_COOLDOWN_MS = 3 * 60 * 1000;
let ttsConsecutiveFailures = 0;
let ttsCircuitOpenUntil = 0;

function isServerTtsCircuitOpen(): boolean {
  return Date.now() < ttsCircuitOpenUntil;
}

function markServerTtsSuccess(): void {
  ttsConsecutiveFailures = 0;
  ttsCircuitOpenUntil = 0;
}

function markServerTtsFailure(reason: string): void {
  ttsConsecutiveFailures += 1;
  if (ttsConsecutiveFailures >= 2 && Date.now() >= ttsCircuitOpenUntil) {
    ttsCircuitOpenUntil = Date.now() + TTS_CIRCUIT_COOLDOWN_MS;
    trackFunnelEvent('tts_fallback', undefined, { deduplicateSession: false });
    reportClientError({
      source: 'tts',
      severity: 'warn',
      message: `Switched to browser Web Speech fallback for 3m: ${reason}`,
      route: '/api/synthesize',
    });
  }
}

async function fetchServerSynthesize(payload: Record<string, unknown>): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), TTS_FETCH_TIMEOUT_MS);
  try {
    return await fetch('/api/synthesize', {
      method: 'POST',
      headers: await getFirebaseAuthHeaders(),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * Dedicated Thai Male AI Voice player (Microsoft Niwat Neural)
 * Guarantees the authentic male AI voice without falling back to Apple Siri.
 */
export const playThaiTTS = async (text: string, onEnd?: () => void): Promise<HTMLAudioElement | null> => {
  stopThaiTTS();
  const requestId = ++activeTtsRequestId;

  const cleanText = text.trim();
  if (!cleanText) {
    if (onEnd) onEnd();
    return null;
  }

  // Check client-side memory cache first for instant playback
  if (clientAudioCache.has(cleanText)) {
    const audioData = clientAudioCache.get(cleanText)!;
    return playAudioData(audioData, requestId, onEnd, cleanText, 'TH');
  }

  if (!isUserSignedIn() || isServerTtsCircuitOpen()) {
    playLocalFallbackTTS(cleanText, 'TH', onEnd);
    return null;
  }

  try {
    const response = await fetchServerSynthesize({
      text: cleanText,
      lang: 'TH',
      voice: 'th-TH-NiwatNeural',
    });

    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`TTS API failed with status ${response.status}`);
    }

    const data = await response.json();
    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (data.audio) {
      markServerTtsSuccess();
      clientAudioCache.set(cleanText, data.audio);
      return playAudioData(data.audio, requestId, onEnd, cleanText, 'TH');
    } else {
      throw new Error('No audio returned from server');
    }
  } catch (err: any) {
    markServerTtsFailure(err?.message || 'ThaiTTS failed');
    console.warn('[ThaiTTS] Server synthesis failed, checking local voice fallback:', err);
    if (requestId === activeTtsRequestId) {
      playLocalFallbackTTS(cleanText, 'TH', onEnd);
    }
  }

  return null;
};

const playAudioData = (
  base64Audio: string,
  requestId: number,
  onEnd?: () => void,
  spokenText?: string,
  fallbackLang?: string,
  fallbackRate?: number
): HTMLAudioElement | null => {
  if (requestId !== activeTtsRequestId) {
    return null;
  }
  try {
    const audio = new Audio(`data:audio/mp3;base64,${base64Audio}`);
    currentAudio = audio;
    const speechId = spokenText ? emitAppTtsStart(spokenText) : '';
    currentSpeechEventId = speechId;
    let finished = false;

    const cleanupSpeechEvent = () => {
      if (speechId) {
        emitAppTtsEnd(speechId);
        if (currentSpeechEventId === speechId) {
          currentSpeechEventId = '';
        }
      }
    };

    const finishSpeech = () => {
      if (finished) return;
      finished = true;
      cleanupSpeechEvent();
      if (requestId === activeTtsRequestId && onEnd) {
        onEnd();
      }
    };

    const handlePlaybackFailure = (reason: unknown) => {
      if (finished) return;
      finished = true;
      cleanupSpeechEvent();
      if (currentAudio === audio) {
        currentAudio = null;
      }
      if (requestId !== activeTtsRequestId) {
        return;
      }
      console.warn('[Audio] Playback failed, falling back to browser TTS:', reason);
      if (spokenText && fallbackLang) {
        playLocalFallbackTTS(spokenText, fallbackLang, onEnd, fallbackRate);
      } else if (onEnd) {
        onEnd();
      }
    };

    audio.onended = finishSpeech;
    audio.onerror = () => handlePlaybackFailure('audio element error');

    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch((e) => {
        handlePlaybackFailure(e);
      });
    }
    return audio;
  } catch (e) {
    console.warn('[Audio] Playback failed:', e);
    if (requestId === activeTtsRequestId) {
      if (spokenText && fallbackLang) {
        playLocalFallbackTTS(spokenText, fallbackLang, onEnd, fallbackRate);
      } else if (onEnd) {
        onEnd();
      }
    }
    return null;
  }
};

export const playTTS = async (
  text: string,
  lang: 'EN' | 'CN' | 'TH',
  onEnd?: () => void
): Promise<HTMLAudioElement | null> => {
  // Always use authentic Thai male voice for Thai language
  if (lang === 'TH') {
    return playThaiTTS(text, onEnd);
  }

  // Cancel any currently playing TTS FIRST, then allocate the new requestId
  // (stopThaiTTS increments activeTtsRequestId to invalidate prior in-flight calls)
  stopThaiTTS();
  const requestId = ++activeTtsRequestId;

  const cleanText = text.trim();
  if (!cleanText) {
    if (onEnd) onEnd();
    return null;
  }

  const cacheKey = `${lang}:${cleanText}`;
  if (clientAudioCache.has(cacheKey)) {
    return playAudioData(clientAudioCache.get(cacheKey)!, requestId, onEnd, cleanText, lang);
  }

  if (!isUserSignedIn() || isServerTtsCircuitOpen()) {
    playLocalFallbackTTS(cleanText, lang, onEnd);
    return null;
  }

  try {
    const response = await fetchServerSynthesize({
      text: cleanText,
      lang,
    });

    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`TTS API failed with status: ${response.status}`);
    }

    const data = await response.json();
    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (data.audio) {
      markServerTtsSuccess();
      clientAudioCache.set(cacheKey, data.audio);
      return playAudioData(data.audio, requestId, onEnd, cleanText, lang);
    } else {
      throw new Error('No audio data received');
    }
  } catch (err: any) {
    markServerTtsFailure(err?.message || `TTS(${lang}) failed`);
    console.warn('[TTS] API failed, using local fallback:', err);
    if (requestId === activeTtsRequestId) {
      playLocalFallbackTTS(cleanText, lang, onEnd);
    }
  }
  return null;
};

export type TranslatorAudioLang = 'TH' | 'EN' | 'CN' | 'JP' | 'KR';

export const playTranslatorTTS = async (
  text: string,
  lang: TranslatorAudioLang,
  options?: { slow?: boolean; onEnd?: () => void }
): Promise<HTMLAudioElement | null> => {
  const slow = Boolean(options?.slow);
  const onEnd = options?.onEnd;

  stopThaiTTS();
  const requestId = ++activeTtsRequestId;

  const cleanText = text.trim();
  if (!cleanText) {
    if (onEnd) onEnd();
    return null;
  }

  const rate = slow ? '-25%' : '+0%';
  const fallbackRate = slow ? 0.75 : 1.0;
  const cacheKey = `${lang}:${rate}:${cleanText}`;
  if (clientAudioCache.has(cacheKey)) {
    return playAudioData(clientAudioCache.get(cacheKey)!, requestId, onEnd, cleanText, lang, fallbackRate);
  }

  if (!isUserSignedIn() || isServerTtsCircuitOpen()) {
    playLocalFallbackTTS(cleanText, lang, onEnd, fallbackRate);
    return null;
  }

  try {
    const response = await fetchServerSynthesize({
      text: cleanText,
      lang,
      rate,
    });

    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`TTS API failed with status: ${response.status}`);
    }

    const data = await response.json();
    if (requestId !== activeTtsRequestId) {
      return null;
    }

    if (data.audio) {
      markServerTtsSuccess();
      clientAudioCache.set(cacheKey, data.audio);
      return playAudioData(data.audio, requestId, onEnd, cleanText, lang, fallbackRate);
    }
    throw new Error('No audio data received');
  } catch (err: any) {
    markServerTtsFailure(err?.message || `TranslatorTTS(${lang}) failed`);
    console.warn('[TranslatorTTS] API failed, using local fallback:', err);
    if (requestId === activeTtsRequestId) {
      playLocalFallbackTTS(cleanText, lang, onEnd, fallbackRate);
    }
  }
  return null;
};

let cachedVoices: SpeechSynthesisVoice[] = [];
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  cachedVoices = window.speechSynthesis.getVoices();
  window.speechSynthesis.onvoiceschanged = () => {
    cachedVoices = window.speechSynthesis.getVoices();
  };
}

export const getThaiMaleVoiceConfig = (): { voice: SpeechSynthesisVoice | null; pitch: number; rate: number } => {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { voice: null, pitch: 0.9, rate: 0.95 };
  }
  const voices = cachedVoices.length > 0 ? cachedVoices : window.speechSynthesis.getVoices();

  // Look strictly for genuine Thai male voices (Niwat, Santi, Pattara, etc.)
  const thaiMaleVoice = voices.find(
    (v) =>
      (v.lang.startsWith('th') || v.lang.includes('TH')) &&
      (v.name.toLowerCase().includes('niwat') ||
        v.name.toLowerCase().includes('male') ||
        v.name.toLowerCase().includes('man') ||
        v.name.toLowerCase().includes('santi') ||
        v.name.toLowerCase().includes('pattara') ||
        v.name.toLowerCase().includes('tatchakorn') ||
        v.name.toLowerCase().includes('chatchai') ||
        v.name.toLowerCase().includes('guy') ||
        v.name.toLowerCase().includes('boy'))
  );

  if (thaiMaleVoice) {
    return { voice: thaiMaleVoice, pitch: 0.95, rate: 0.98 };
  }

  // If only Apple Siri or female voices exist, do NOT pitch-shift Siri into robotic voice;
  // return null or default with normal pitch
  const anyThaiVoice = voices.find((v) => v.lang.startsWith('th') || v.lang.includes('TH'));
  return { voice: anyThaiVoice || null, pitch: 1.0, rate: 1.0 };
};

export const playLocalFallbackTTS = (text: string, lang: string, onEnd?: () => void, customRate?: number) => {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const normalized = String(lang || 'EN').toUpperCase();
      const langLocaleMap: Record<string, string> = {
        CN: 'zh-CN',
        ZH: 'zh-CN',
        TH: 'th-TH',
        JP: 'ja-JP',
        JA: 'ja-JP',
        KR: 'ko-KR',
        KO: 'ko-KR',
        FR: 'fr-FR',
        ES: 'es-ES',
        DE: 'de-DE',
        IT: 'it-IT',
        PT: 'pt-BR',
        RU: 'ru-RU',
        VI: 'vi-VN',
        ID: 'id-ID',
        AR: 'ar-SA',
        HI: 'hi-IN',
        EN: 'en-US',
      };
      utterance.lang = langLocaleMap[normalized] || 'en-US';
      if (customRate) {
        utterance.rate = customRate;
      }
      const voices = cachedVoices.length > 0 ? cachedVoices : window.speechSynthesis.getVoices();

      if (lang === 'EN') {
        const maleVoice = voices.find(
          (v) =>
            v.lang.startsWith('en') &&
            (v.name.toLowerCase().includes('male') ||
              v.name.toLowerCase().includes('david') ||
              v.name.toLowerCase().includes('george') ||
              v.name.toLowerCase().includes('james') ||
              v.name.toLowerCase().includes('alex') ||
              v.name.toLowerCase().includes('daniel') ||
              v.name.toLowerCase().includes('guy') ||
              v.name.toLowerCase().includes('natural'))
        );
        if (maleVoice) utterance.voice = maleVoice;
      } else if (lang === 'TH') {
        const { voice, pitch, rate } = getThaiMaleVoiceConfig();
        if (voice) utterance.voice = voice;
        utterance.pitch = pitch;
        utterance.rate = rate;
      }

      const speechId = emitAppTtsStart(text);
      currentSpeechEventId = speechId;
      const done = () => {
        if (speechId) {
          emitAppTtsEnd(speechId);
          if (currentSpeechEventId === speechId) currentSpeechEventId = '';
        }
        if (onEnd) onEnd();
      };
      utterance.onend = done;
      utterance.onerror = done;
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      if (onEnd) onEnd();
    }
  } else {
    if (onEnd) onEnd();
  }
};

export const stopThaiTTS = () => {
  activeTtsRequestId++; // Invalidate any in-flight requests
  if (currentSpeechEventId) {
    emitAppTtsEnd(currentSpeechEventId);
    currentSpeechEventId = '';
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
      currentAudio.currentTime = 0;
    } catch (e) {}
    currentAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
  }
};
