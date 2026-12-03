import {
  DUO_CATEGORIES,
  DUO_PRESETS_CN_100,
  DUO_PRESETS_EN_100,
  type DuoCategoryInfo,
} from './duoPresetsCatalog';

export { DUO_CATEGORIES, type DuoCategoryInfo };

export type DuoVoiceName = 'Zephyr' | 'Puck' | 'Charon' | 'Kore' | 'Fenrir';

export type DuoDifficulty = 'A2-B1' | 'B1-B2' | 'C1';

export type DuoInteractionMode = 'podcast' | 'trio';

export interface DuoVoiceOption {
  id: DuoVoiceName;
  labelTh: string;
  toneTh: string;
  gender: 'female' | 'male';
}

export const DUO_VOICE_OPTIONS: DuoVoiceOption[] = [
  { id: 'Kore', labelTh: 'Kore (หญิง · สดใส ชัดเจน)', toneTh: 'เป็นมิตร สบายๆ', gender: 'female' },
  { id: 'Zephyr', labelTh: 'Zephyr (หญิง · อบอุ่น นุ่มนวล)', toneTh: 'สุภาพ ฟังเพลิน', gender: 'female' },
  { id: 'Puck', labelTh: 'Puck (ชาย · ร่าเริง ขี้เล่น)', toneTh: 'สนุกสนาน ชวนคุย', gender: 'male' },
  { id: 'Fenrir', labelTh: 'Fenrir (ชาย · สุขุม มีพลัง)', toneTh: 'จริงจัง มั่นใจ', gender: 'male' },
  { id: 'Charon', labelTh: 'Charon (ชาย · ทุ้ม น่าเชื่อถือ)', toneTh: 'มืออาชีพ ชัดถ้อยชัดคำ', gender: 'male' },
];

export interface DuoSpeakerProfile {
  name: string;
  role: string;
  personality: string;
  voiceName: DuoVoiceName;
}

export interface DuoScenarioConfig {
  id: string;
  titleTh: string;
  categoryId?: string;
  categoryTh: string;
  summaryTh: string;
  lang: 'EN' | 'CN';
  difficulty: DuoDifficulty;
  topic: string;
  openingContext: string;
  speakerA: DuoSpeakerProfile;
  speakerB: DuoSpeakerProfile;
  interactionMode: DuoInteractionMode;
  isCustom?: boolean;
}

export interface DualDevicePersonaConfig {
  lang: 'EN' | 'CN';
  difficulty: DuoDifficulty;
  deviceSide: 'A' | 'B';
  selfName: string;
  selfRole: string;
  selfPersonality: string;
  selfVoice: DuoVoiceName;
  partnerName: string;
  partnerRole: string;
  topic: string;
  openingLine: string;
  speakFirst: boolean;
}

export interface DuoTranscriptTurn {
  turnId: string;
  speaker: 'A' | 'B' | 'USER';
  speakerName: string;
  text: string;
  textTh?: string;
  isFinal: boolean;
  directorCue?: string;
  timestamp: number;
}

export interface DuoSummaryResult {
  durationSeconds: number;
  turnCount: number;
  summaryTh: string;
  keyVocab: Array<{
    word: string;
    reading?: string;
    meaningTh: string;
    contextSentence?: string;
  }>;
  naturalPhrases: Array<{
    phrase: string;
    reading?: string;
    meaningTh: string;
    usageNoteTh?: string;
  }>;
  usedAiAnalysis: boolean;
}

export const DUO_PRESETS_EN: DuoScenarioConfig[] = DUO_PRESETS_EN_100;

export const DUO_PRESETS_CN: DuoScenarioConfig[] = DUO_PRESETS_CN_100;

export function getDuoPresetsForLang(lang: 'EN' | 'CN'): DuoScenarioConfig[] {
  return lang === 'CN' ? DUO_PRESETS_CN : DUO_PRESETS_EN;
}

export function pickAlternateVoice(usedVoice: DuoVoiceName): DuoVoiceName {
  const candidates: DuoVoiceName[] = ['Puck', 'Kore', 'Fenrir', 'Zephyr', 'Charon'];
  return candidates.find((v) => v !== usedVoice) || 'Puck';
}

const CUSTOM_PRESETS_STORAGE_KEY = 'polyglot_duo_custom_presets_v1';

export function loadCustomDuoPresets(lang?: 'EN' | 'CN'): DuoScenarioConfig[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (item): item is DuoScenarioConfig =>
        Boolean(item && typeof item.id === 'string' && item.speakerA?.name && item.speakerB?.name)
    );
    return lang ? valid.filter((p) => p.lang === lang) : valid;
  } catch {
    return [];
  }
}

export function saveCustomDuoPreset(preset: DuoScenarioConfig): DuoScenarioConfig[] {
  const all = loadCustomDuoPresets();
  const normalized: DuoScenarioConfig = {
    ...preset,
    id: preset.id || `custom-${Date.now()}`,
    isCustom: true,
    categoryTh: preset.categoryTh || 'บทบาทที่ฉันสร้าง',
  };
  const next = [normalized, ...all.filter((p) => p.id !== normalized.id)].slice(0, 15);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

export function deleteCustomDuoPreset(id: string): DuoScenarioConfig[] {
  const next = loadCustomDuoPresets().filter((p) => p.id !== id);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

/**
 * Encode the *partner* device's config as a compact Base64 JSON share code
 * so copying from Device 1 and pasting on Device 2 automatically flips A <-> B,
 * sets speakFirst to the opposite value, and guarantees a distinct voice.
 */
export function encodePartnerDualDeviceCode(config: DualDevicePersonaConfig): string {
  const partnerConfig: DualDevicePersonaConfig = {
    lang: config.lang,
    difficulty: config.difficulty,
    deviceSide: config.deviceSide === 'A' ? 'B' : 'A',
    selfName: config.partnerName.trim() || (config.deviceSide === 'A' ? 'Partner B' : 'Partner A'),
    selfRole: config.partnerRole.trim() || 'Conversation Partner',
    selfPersonality: 'Natural, expressive, curious, responds warmly and directly to what the other speaker says.',
    selfVoice: pickAlternateVoice(config.selfVoice),
    partnerName: config.selfName.trim() || (config.deviceSide === 'A' ? 'Partner A' : 'Partner B'),
    partnerRole: config.selfRole.trim() || 'Conversation Partner',
    topic: config.topic,
    openingLine: config.speakFirst
      ? ''
      : config.lang === 'CN'
      ? '你好！好久不见，最近怎么样？'
      : 'Hey! Good to see you, how have things been lately?',
    speakFirst: !config.speakFirst,
  };
  const json = JSON.stringify(partnerConfig);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `DUO2:${btoa(binary)}`;
}

export function decodeDualDeviceCode(rawCode: string): DualDevicePersonaConfig | null {
  try {
    const trimmed = rawCode.trim();
    if (!trimmed) return null;
    const payload = trimmed.startsWith('DUO2:') ? trimmed.slice(5) : trimmed;
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed.selfName !== 'string' || typeof parsed.topic !== 'string') {
      return null;
    }
    const validVoices: DuoVoiceName[] = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir'];
    const safeVoice: DuoVoiceName = validVoices.includes(parsed.selfVoice) ? parsed.selfVoice : 'Puck';
    return {
      lang: parsed.lang === 'CN' ? 'CN' : 'EN',
      difficulty: parsed.difficulty === 'A2-B1' || parsed.difficulty === 'C1' ? parsed.difficulty : 'B1-B2',
      deviceSide: parsed.deviceSide === 'B' ? 'B' : 'A',
      selfName: String(parsed.selfName).slice(0, 60),
      selfRole: String(parsed.selfRole || '').slice(0, 80),
      selfPersonality: String(parsed.selfPersonality || '').slice(0, 240),
      selfVoice: safeVoice,
      partnerName: String(parsed.partnerName || '').slice(0, 60),
      partnerRole: String(parsed.partnerRole || '').slice(0, 80),
      topic: String(parsed.topic).slice(0, 280),
      openingLine: String(parsed.openingLine || '').slice(0, 220),
      speakFirst: Boolean(parsed.speakFirst),
    };
  } catch {
    return null;
  }
}
