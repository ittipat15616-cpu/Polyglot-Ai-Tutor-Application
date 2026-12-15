import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getFirebaseAuthHeaders } from './authHeaders';
import {
  CURATED_LIVE_VOICES,
  getDefaultTutorProfile,
  sanitizeTutorProfileInput,
  type TutorCustomProfile,
  type TutorLang,
  type TutorVoiceItem,
} from '../data/tutorPersonas';

const STORAGE_PREFIX = 'polyglot_tutor_profile_v1_';

function getLocalStorageKey(lang: TutorLang): string {
  const uid = auth.currentUser?.uid || 'guest';
  return `${STORAGE_PREFIX}${uid}_${lang}`;
}

export function loadLocalTutorProfile(lang: TutorLang, allowPremium: boolean): TutorCustomProfile {
  if (typeof window === 'undefined') return getDefaultTutorProfile(lang);
  try {
    const raw = localStorage.getItem(getLocalStorageKey(lang));
    if (!raw) return getDefaultTutorProfile(lang);
    return sanitizeTutorProfileInput(JSON.parse(raw), lang, allowPremium);
  } catch {
    return getDefaultTutorProfile(lang);
  }
}

export async function loadTutorProfile(
  lang: TutorLang,
  allowPremium: boolean
): Promise<TutorCustomProfile> {
  const localProfile = loadLocalTutorProfile(lang, allowPremium);
  const uid = auth.currentUser?.uid;
  if (!uid || !db) return localProfile;

  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'tutor_persona'));
    if (snap.exists()) {
      const data = snap.data() as Record<string, any>;
      if (data?.[lang]) {
        const synced = sanitizeTutorProfileInput(data[lang], lang, allowPremium);
        try {
          localStorage.setItem(getLocalStorageKey(lang), JSON.stringify(synced));
        } catch {}
        return synced;
      }
    }
  } catch {
    // Fallback gracefully to local profile
  }
  return localProfile;
}

export async function saveTutorProfile(
  lang: TutorLang,
  profile: TutorCustomProfile,
  allowPremium: boolean
): Promise<TutorCustomProfile> {
  const clean = sanitizeTutorProfileInput(
    { ...profile, updatedAt: Date.now() },
    lang,
    allowPremium
  );

  try {
    localStorage.setItem(getLocalStorageKey(lang), JSON.stringify(clean));
  } catch {}

  const uid = auth.currentUser?.uid;
  if (uid && db) {
    try {
      await setDoc(
        doc(db, 'users', uid, 'settings', 'tutor_persona'),
        {
          [lang]: {
            personaId: clean.personaId,
            voiceName: clean.voiceName,
            voiceDisplayName: clean.voiceDisplayName || clean.voiceName,
            correctionStyle: clean.correctionStyle,
            speechStyle: clean.speechStyle,
            streetSlangMode: clean.streetSlangMode,
            customName: clean.customName,
            customTrait: clean.customTrait,
            updatedAt: clean.updatedAt,
          },
          updatedAt: clean.updatedAt,
        },
        { merge: true }
      );
    } catch {
      // LocalStorage already saved cleanly
    }
  }

  return clean;
}

export async function fetchTutorVoiceCatalog(params?: {
  gender?: 'all' | 'male' | 'female';
  search?: string;
  featuredOnly?: boolean;
}): Promise<{ voices: TutorVoiceItem[]; totalAvailable: number }> {
  try {
    const qs = new URLSearchParams();
    if (params?.gender && params.gender !== 'all') qs.set('gender', params.gender);
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.featuredOnly) qs.set('featuredOnly', 'true');

    const res = await fetch(`/api/tutor/voices?${qs.toString()}`, {
      headers: await getFirebaseAuthHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.voices) && data.voices.length > 0) {
        return {
          voices: data.voices,
          totalAvailable: Number(data.totalAvailable) || data.voices.length,
        };
      }
    }
  } catch {}
  return {
    voices: CURATED_LIVE_VOICES,
    totalAvailable: CURATED_LIVE_VOICES.length,
  };
}

// Client-side memory cache of decoded preview data URLs
const clientPreviewCache = new Map<string, string>();

export async function fetchTutorVoicePreviewAudio(params: {
  voiceName: string;
  displayName?: string;
  lang: TutorLang;
}): Promise<string> {
  const key = `${params.voiceName.toLowerCase()}::${params.lang}`;
  const hit = clientPreviewCache.get(key);
  if (hit) return hit;

  const res = await fetch('/api/tutor/voice-preview', {
    method: 'POST',
    headers: await getFirebaseAuthHeaders(),
    body: JSON.stringify({
      voiceName: params.voiceName,
      displayName: params.displayName || params.voiceName,
      lang: params.lang,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.audioBase64) {
    throw new Error(data?.error || 'ไม่สามารถโหลดตัวอย่างเสียงได้ในขณะนี้');
  }
  const dataUrl = `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`;
  clientPreviewCache.set(key, dataUrl);
  return dataUrl;
}
