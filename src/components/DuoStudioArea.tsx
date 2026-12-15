import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeftRight,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Shuffle,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Users,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import { auth } from '../firebase';
import { getFirebaseAuthHeaders } from '../services/authHeaders';
import {
  applyServerByokUsageSnapshot,
  consumeByokFreeQuota,
  formatByokCallRateShort,
  formatByokUploadRateShort,
  getByokCallRates,
  getByokQuotaStatus,
  getStoredByokKey,
  hasActiveByokKey,
} from '../services/byokService';
import {
  applyServerSubscriptionSnapshot,
  loadUserSubscription,
} from '../services/subscriptionService';
import {
  type UserSubscriptionState,
  isAdminEmail,
  isSuperAdminEmail,
} from '../types/subscription';
import {
  isWordSavedInWordbook,
  saveWordToWordbook,
} from '../services/wordbookService';
import {
  DUO_CATEGORIES,
  DUO_VOICE_OPTIONS,
  DualDevicePersonaConfig,
  DuoDifficulty,
  DuoInteractionMode,
  DuoScenarioConfig,
  DuoSummaryResult,
  DuoTranscriptTurn,
  DuoVoiceName,
  decodeDualDeviceCode,
  deleteCustomDuoPreset,
  encodePartnerDualDeviceCode,
  getDuoPresetsForLang,
  loadCustomDuoPresets,
  pickAlternateVoice,
  saveCustomDuoPreset,
} from '../data/duoScenarios';
import {
  acquireLiveSessionLock,
  releaseLiveSessionLock,
  forceStopActiveLiveSession,
  subscribeLiveSessionLock,
  type ActiveLiveSessionInfo,
} from '../utils/liveSessionLock';
import {
  type UploadedStudyMaterial,
  extractAndRenderPdfPage,
  loadImageStudyMaterial,
  loadPdfStudyMaterial,
  savePdfPageBookmark,
} from '../utils/documentUploadHelper';
import {
  attachStudySheetToCallHistory,
  saveCallHistoryEntry,
} from '../services/callHistoryService';
import type { CallHistoryStudySheet } from '../types/callHistory';

interface DuoStudioAreaProps {
  activeLang: 'EN' | 'CN';
  isByokActive: boolean;
  onStartDualDeviceCall: (config: DualDevicePersonaConfig) => void;
  onOpenLoginModal: () => void;
  onOpenUpgradeModal: () => void;
  onLiveStateChange?: (isLive: boolean) => void;
}

interface TappedWordEntry {
  word: string;
  reading?: string;
  meaningTh: string;
  contextSentence?: string;
}

interface DirectorLogItem {
  id: string;
  target: 'A' | 'B' | 'BOTH';
  instruction: string;
  timestamp: number;
}

const QUICK_DIRECTOR_CUES: Array<{ label: string; instruction: string; target: 'BOTH' | 'A' | 'B' }> = [
  {
    label: 'เปลี่ยนเรื่องคุย',
    instruction: 'Naturally transition the conversation to a fun related side-topic.',
    target: 'BOTH',
  },
  {
    label: 'เริ่มเห็นต่าง/เถียงกันเบาๆ',
    instruction: 'Playfully disagree with your partner and give a surprising counterpoint with humor.',
    target: 'BOTH',
  },
  {
    label: 'พูดช้าและง่ายลง',
    instruction: 'Slow down slightly and use simpler, super clear everyday words so a learner can follow easily.',
    target: 'BOTH',
  },
  {
    label: 'ชวนฉันคุยด้วย',
    instruction: 'Turn to the human listener directly and ask them a friendly question to invite them into the chat.',
    target: 'BOTH',
  },
  {
    label: 'สรุปและจบเรื่อง',
    instruction: 'Start wrapping up this conversation warmly with a funny or memorable final thought.',
    target: 'BOTH',
  },
];

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return 'AI';
  if (/[\u4e00-\u9fff]/.test(clean)) {
    return clean.replace(/\s*\(.*?\)\s*/g, '').slice(0, 2);
  }
  return clean
    .split(/\s+/)
    .map((w) => w[0] || '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function tokenizeSubtitle(text: string, lang: 'EN' | 'CN'): Array<{ text: string; clickable: boolean }> {
  if (!text) return [];
  if (lang === 'CN') {
    try {
      const SegmenterCtor = (Intl as any).Segmenter;
      if (typeof SegmenterCtor === 'function') {
        const segmenter = new SegmenterCtor('zh', { granularity: 'word' });
        const result: Array<{ text: string; clickable: boolean }> = [];
        for (const seg of segmenter.segment(text)) {
          const isWord = Boolean(seg.isWordLike) && /[\u4e00-\u9fffA-Za-z]/.test(seg.segment);
          result.push({ text: seg.segment, clickable: isWord });
        }
        return result;
      }
    } catch {}
    return text.split('').map((ch) => ({
      text: ch,
      clickable: /[\u4e00-\u9fff]/.test(ch),
    }));
  }

  // English word & punctuation splitter
  const parts = text.match(/[A-Za-z0-9'-]+|[^A-Za-z0-9'-]+/g) || [text];
  return parts.map((p) => ({
    text: p,
    clickable: /^[A-Za-z][A-Za-z'-]*$/.test(p),
  }));
}

function float32ToBase64Pcm16(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export const DuoStudioArea: React.FC<DuoStudioAreaProps> = ({
  activeLang,
  isByokActive,
  onStartDualDeviceCall,
  onOpenLoginModal,
  onOpenUpgradeModal,
  onLiveStateChange,
}) => {
  // ── Setup / Lobby State ──
  const [studioMode, setStudioMode] = useState<'single_device' | 'dual_device'>('single_device');
  const presets = useMemo(() => getDuoPresetsForLang(activeLang), [activeLang]);
  const [customPresets, setCustomPresets] = useState<DuoScenarioConfig[]>(() =>
    loadCustomDuoPresets(activeLang)
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string>(() => presets[0]?.id || '');

  const [scenario, setScenario] = useState<DuoScenarioConfig>(() => ({
    ...(presets[0] || getDuoPresetsForLang('EN')[0]),
  }));

  // Sync preset list & default scenario when activeLang switches (only when not live)
  const [isLive, setIsLive] = useState(false);
  const [userSub, setUserSub] = useState<UserSubscriptionState | null>(null);
  const sharedDocIdRef = useRef<string | null>(null);

  useEffect(() => {
    loadUserSubscription().then(setUserSub).catch(() => {});
    const onSubUpdated = () => {
      loadUserSubscription().then(setUserSub).catch(() => {});
    };
    window.addEventListener('subscription_updated', onSubUpdated);
    return () => {
      window.removeEventListener('subscription_updated', onSubUpdated);
    };
  }, []);

  const isRegularAdmin =
    isAdminEmail(auth.currentUser?.email) && !isSuperAdminEmail(auth.currentUser?.email);
  const byokRates = getByokCallRates(
    userSub?.tier || 'FREE',
    isRegularAdmin,
    Boolean(userSub?.lifetimeByokUnlimited)
  );
  const byokCallRateLabel = formatByokCallRateShort(byokRates);
  const byokUploadRateLabel = formatByokUploadRateShort(byokRates, userSub?.byokUploadCount);

  useEffect(() => {
    onLiveStateChange?.(isLive);
  }, [isLive, onLiveStateChange]);

  useEffect(() => {
    setCustomPresets(loadCustomDuoPresets(activeLang));
    if (!isLive) {
      const nextDefault = getDuoPresetsForLang(activeLang)[0];
      if (nextDefault) {
        setScenario({ ...nextDefault });
        setSelectedPresetId(nextDefault.id);
      }
      setDualDeviceConfig((prev) => ({
        ...prev,
        lang: activeLang,
        selfName: activeLang === 'CN' ? '小美' : 'Chloe',
        partnerName: activeLang === 'CN' ? '阿明' : 'Liam',
        topic:
          activeLang === 'CN'
            ? '两位朋友在咖啡馆聊工作、旅行和最近的趣事'
            : 'Two close friends catching up over coffee about work, travel, and weekend plans',
        openingLine:
          activeLang === 'CN'
            ? '阿明！好久不见，你最近忙什么呢？'
            : 'Hey Liam! It feels like forever—how was your week?',
      }));
    }
  }, [activeLang, isLive]);

  const [savedPresetToast, setSavedPresetToast] = useState<string | null>(null);

  // ── 100-Scenario Browser Filters & Pagination ──
  const [presetSearch, setPresetSearch] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [difficultyFilter, setDifficultyFilter] = useState<'ALL' | DuoDifficulty>('ALL');
  const [presetPage, setPresetPage] = useState(1);
  const PRESETS_PER_PAGE = 8;

  useEffect(() => {
    setPresetPage(1);
  }, [activeLang, presetSearch, selectedCategoryId, difficultyFilter]);

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return presets.filter((p) => {
      if (selectedCategoryId !== 'all' && p.categoryId !== selectedCategoryId) return false;
      if (difficultyFilter !== 'ALL' && p.difficulty !== difficultyFilter) return false;
      if (!q) return true;
      return (
        p.titleTh.toLowerCase().includes(q) ||
        p.summaryTh.toLowerCase().includes(q) ||
        p.topic.toLowerCase().includes(q) ||
        p.categoryTh.toLowerCase().includes(q) ||
        p.speakerA.name.toLowerCase().includes(q) ||
        p.speakerB.name.toLowerCase().includes(q)
      );
    });
  }, [presets, selectedCategoryId, difficultyFilter, presetSearch]);

  const totalPresetPages = Math.max(1, Math.ceil(filteredPresets.length / PRESETS_PER_PAGE));
  const paginatedPresets = useMemo(() => {
    const safePage = Math.min(presetPage, totalPresetPages);
    const start = (safePage - 1) * PRESETS_PER_PAGE;
    return filteredPresets.slice(start, start + PRESETS_PER_PAGE);
  }, [filteredPresets, presetPage, totalPresetPages]);

  // ── Optional Shared Document / Image Material (PDF up to 30p or Image) ──
  const [sharedDoc, setSharedDoc] = useState<UploadedStudyMaterial | null>(null);
  const [isLoadingDoc, setIsLoadingDoc] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const docFileInputRef = useRef<HTMLInputElement | null>(null);

  // Dual-Device Mode Setup State
  const [dualDeviceConfig, setDualDeviceConfig] = useState<DualDevicePersonaConfig>({
    lang: activeLang,
    difficulty: 'B1-B2',
    deviceSide: 'A',
    selfName: activeLang === 'CN' ? '小美' : 'Chloe',
    selfRole: 'Friendly Local',
    selfPersonality: 'Warm, witty, curious, reacts naturally with humor and short follow-up questions.',
    selfVoice: 'Kore',
    partnerName: activeLang === 'CN' ? '阿明' : 'Liam',
    partnerRole: 'Close Friend',
    topic:
      activeLang === 'CN'
        ? '两位朋友在咖啡馆聊工作、旅行和最近的趣事'
        : 'Two close friends catching up over coffee about work, travel, and weekend plans',
    openingLine:
      activeLang === 'CN'
        ? '阿明！好久不见，你最近忙什么呢？'
        : 'Hey Liam! It feels like forever—how was your week?',
    speakFirst: true,
  });
  const [partnerCodeCopied, setPartnerCodeCopied] = useState(false);
  const [pasteCodeInput, setPasteCodeInput] = useState('');
  const [pasteCodeStatus, setPasteCodeStatus] = useState<string | null>(null);

  // ── Live Session State ──
  const [isConnecting, setIsConnecting] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [activeSpeaker, setActiveSpeaker] = useState<'A' | 'B' | 'USER' | null>(null);
  const [showThaiSubtitle, setShowThaiSubtitle] = useState(true);
  const [autoPauseOnWordTap, setAutoPauseOnWordTap] = useState(true);

  const [turns, setTurns] = useState<DuoTranscriptTurn[]>([]);
  const [directorLogs, setDirectorLogs] = useState<DirectorLogItem[]>([]);
  const [directorInput, setDirectorInput] = useState('');
  const [directorTarget, setDirectorTarget] = useState<'BOTH' | 'A' | 'B'>('BOTH');

  // Strict Mic Gate Toggle (Default OFF: ON = Both AIs STOP & LISTEN ONLY; OFF = Send full utterance & resume 1-by-1)
  const [isMicOn, setIsMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [textJoinInput, setTextJoinInput] = useState('');

  // Natural Auto-Ending Countdown State (10 min initial -> 5 min idle after user joins)
  const [countdownState, setCountdownState] = useState<{
    mode: 'initial_10m' | 'idle_5m';
    remainingSeconds: number;
    wrappingUp: boolean;
  }>({
    mode: 'initial_10m',
    remainingSeconds: 600,
    wrappingUp: false,
  });
  const [wrapUpNotice, setWrapUpNotice] = useState<string | null>(null);

  // Click-to-translate Word Popover State
  const [wordPopover, setWordPopover] = useState<{
    word: string;
    contextSentence: string;
    reading?: string;
    meaningTh?: string;
    loading: boolean;
    saved: boolean;
  } | null>(null);
  const [tappedWords, setTappedWords] = useState<TappedWordEntry[]>([]);
  const wordTranslationCacheRef = useRef<Map<string, { meaningTh: string; reading?: string }>>(new Map());

  // ── Post-Call Takeaway Summary State ──
  const [showSummaryView, setShowSummaryView] = useState(false);
  const [summarySnapshot, setSummarySnapshot] = useState<{
    scenario: DuoScenarioConfig;
    turns: DuoTranscriptTurn[];
    durationSeconds: number;
    tappedWords: TappedWordEntry[];
  } | null>(null);
  const [aiSummaryResult, setAiSummaryResult] = useState<DuoSummaryResult | null>(null);
  const [isLoadingAiSummary, setIsLoadingAiSummary] = useState(false);
  const [aiSummaryError, setAiSummaryError] = useState<string | null>(null);
  const [savedVocabSet, setSavedVocabSet] = useState<Set<string>>(new Set());
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [showFullTranscript, setShowFullTranscript] = useState(false);

  // ── Audio & WebSocket Refs ──
  const wsRef = useRef<WebSocket | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const currentPlayingTurnIdRef = useRef<string | null>(null);
  const activeEpochRef = useRef<number>(0);
  const isPausedRef = useRef<boolean>(false);
  const isMicOnRef = useRef<boolean>(false);
  const isLiveRef = useRef<boolean>(false);
  const durationSecondsRef = useRef<number>(0);
  const turnsRef = useRef<DuoTranscriptTurn[]>([]);
  const tappedWordsRef = useRef<TappedWordEntry[]>([]);
  const scenarioRef = useRef<DuoScenarioConfig>(scenario);
  const sharedDocRef = useRef<UploadedStudyMaterial | null>(sharedDoc);
  const countdownRef = useRef(countdownState);

  // Seamless handover, natural-end guard, and Study Notebook call history refs
  const userEndedCallRef = useRef<boolean>(false);
  const naturalEndReceivedRef = useRef<boolean>(false);
  const callIdRef = useRef<string>('');
  const callStartedAtRef = useRef<number>(0);
  const wsOpenedAtRef = useRef<number>(0);
  const reconnectPendingRef = useRef<boolean>(false);
  const reconnectAttemptsRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const naturalEndTimerRef = useRef<number | null>(null);
  const hasSavedCurrentCallRef = useRef<boolean>(false);
  const summaryCallIdRef = useRef<string | null>(null);
  const connectDuoSocketRef = useRef<((isResume: boolean) => Promise<void>) | null>(null);

  // Strict Mic Gate Capture Refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const inputProcessorRef = useRef<ScriptProcessorNode | null>(null);

  // Strictly isolated transcript scroll refs (NEVER uses scrollIntoView which hijacks outer page viewport!)
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);
  const isTranscriptPinnedRef = useRef<boolean>(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  useEffect(() => { isPausedRef.current = isPaused; }, [isPaused]);
  useEffect(() => { isMicOnRef.current = isMicOn; }, [isMicOn]);
  useEffect(() => { isLiveRef.current = isLive; }, [isLive]);
  useEffect(() => { durationSecondsRef.current = durationSeconds; }, [durationSeconds]);
  useEffect(() => { turnsRef.current = turns; }, [turns]);
  useEffect(() => { tappedWordsRef.current = tappedWords; }, [tappedWords]);
  useEffect(() => { scenarioRef.current = scenario; }, [scenario]);
  useEffect(() => { sharedDocRef.current = sharedDoc; }, [sharedDoc]);
  useEffect(() => { countdownRef.current = countdownState; }, [countdownState]);

  // Strictly isolated internal scrollTop update: NEVER scrolls the outer page/viewport!
  useEffect(() => {
    const box = transcriptBoxRef.current;
    if (!box) return;
    if (isTranscriptPinnedRef.current) {
      box.scrollTop = box.scrollHeight;
      setShowJumpToLatest(false);
    } else {
      const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
      if (dist > 56) {
        setShowJumpToLatest(true);
      }
    }
  }, [turns, directorLogs]);

  const handleTranscriptScroll = useCallback(() => {
    const box = transcriptBoxRef.current;
    if (!box) return;
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    const isNearBottom = dist <= 56;
    isTranscriptPinnedRef.current = isNearBottom;
    setShowJumpToLatest(!isNearBottom);
  }, []);

  const scrollTranscriptToLatest = useCallback(() => {
    const box = transcriptBoxRef.current;
    if (!box) return;
    isTranscriptPinnedRef.current = true;
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    setShowJumpToLatest(false);
  }, []);

  // Live session timer (pauses while paused!)
  useEffect(() => {
    if (!isLive || isPaused) return;
    const interval = window.setInterval(() => {
      setDurationSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isLive, isPaused]);

  const stopAllOutputAudio = useCallback(() => {
    activeSourcesRef.current.forEach((node) => {
      try {
        node.onended = null;
        node.stop();
      } catch {}
    });
    activeSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    }
  }, []);

  const stopMicCapture = useCallback(() => {
    if (inputProcessorRef.current) {
      try {
        inputProcessorRef.current.disconnect();
      } catch {}
      inputProcessorRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      try {
        void inputAudioCtxRef.current.close();
      } catch {}
      inputAudioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const teardownSession = useCallback(
    (openSummaryIfEligible: boolean) => {
      userEndedCallRef.current = true;
      reconnectPendingRef.current = false;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (naturalEndTimerRef.current) {
        window.clearTimeout(naturalEndTimerRef.current);
        naturalEndTimerRef.current = null;
      }

      stopAllOutputAudio();
      stopMicCapture();
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.onmessage = null;
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }
      if (outputAudioCtxRef.current) {
        try {
          void outputAudioCtxRef.current.close();
        } catch {}
        outputAudioCtxRef.current = null;
      }
      releaseLiveSessionLock('duo_studio');

      const activeScenario = scenarioRef.current;
      const capturedTurns = turnsRef.current.filter((t) => t.text.trim().length > 0);
      const capturedDuration = durationSecondsRef.current;
      const capturedWords = tappedWordsRef.current;
      const endedAt = Date.now();
      const startedAt =
        callStartedAtRef.current > 0
          ? callStartedAtRef.current
          : Math.max(0, endedAt - capturedDuration * 1000);
      const currentCallId =
        callIdRef.current || `duo_${startedAt}_${Math.random().toString(36).slice(2, 7)}`;

      // Auto-record every completed AI Duo call into Study Notebook Call History
      if (
        !hasSavedCurrentCallRef.current &&
        callStartedAtRef.current > 0 &&
        (capturedTurns.length >= 1 || capturedDuration >= 10)
      ) {
        hasSavedCurrentCallRef.current = true;
        summaryCallIdRef.current = currentCallId;
        void saveCallHistoryEntry({
          id: currentCallId,
          mode: 'duo_studio',
          lang: activeScenario.lang,
          title: activeScenario.titleTh || activeScenario.topic,
          startedAt,
          endedAt,
          durationSeconds: Math.max(capturedDuration, Math.round((endedAt - startedAt) / 1000)),
          participantSummary: `${activeScenario.speakerA.name} & ${activeScenario.speakerB.name}`,
          docFileName: sharedDocRef.current?.fileName,
          coveredTopics: [activeScenario.topic].filter(Boolean),
          keywords: capturedWords.map((w) => w.word).filter(Boolean),
          transcript: capturedTurns.map((t) => ({
            speaker: t.speakerName,
            roleTag: t.speaker === 'USER' ? 'คุณ' : t.speaker === 'A' ? 'AI A' : 'AI B',
            text: t.text,
            textTh: t.textTh,
            isUser: t.speaker === 'USER',
            timestamp: t.timestamp,
          })),
        });
      }

      setIsLive(false);
      isLiveRef.current = false;
      setIsConnecting(false);
      setIsPaused(false);
      setIsMicOn(false);
      isMicOnRef.current = false;
      setActiveSpeaker(null);
      setStatusMessage(null);
      setWrapUpNotice(null);
      setWordPopover(null);

      if (openSummaryIfEligible && capturedTurns.length >= 2) {
        setSummarySnapshot({
          scenario: { ...activeScenario },
          turns: capturedTurns,
          durationSeconds: capturedDuration,
          tappedWords: capturedWords,
        });
        setAiSummaryResult(null);
        setAiSummaryError(null);
        setShowFullTranscript(false);
        setShowSummaryView(true);
      }
    },
    [stopAllOutputAudio, stopMicCapture]
  );

  // Clean up on unmount
  useEffect(() => {
    return () => {
      teardownSession(false);
    };
  }, [teardownSession]);

  const schedulePcm24kAudio = useCallback(
    (base64Data: string, speaker: 'A' | 'B', turnId: string, epoch?: number) => {
      try {
        // Strict Mic Gate & Epoch Lock: never play AI audio while user mic is open or from a stale epoch!
        if (isMicOnRef.current) return;
        if (typeof epoch === 'number' && epoch > 0 && epoch < activeEpochRef.current) return;
        if (typeof epoch === 'number' && epoch > activeEpochRef.current) {
          activeEpochRef.current = epoch;
        }

        if (!outputAudioCtxRef.current) {
          outputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
            sampleRate: 24000,
          });
          nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
        }
        const ctx = outputAudioCtxRef.current;
        if (ctx.state === 'suspended' && !isPausedRef.current) {
          void ctx.resume().catch(() => {});
        }

        const binary = atob(base64Data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const int16 = new Int16Array(bytes.buffer);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
          float32[i] = int16[i] / 32768;
        }

        const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
        audioBuffer.getChannelData(0).set(float32);

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);

        const now = ctx.currentTime;
        if (nextStartTimeRef.current < now) {
          nextStartTimeRef.current = now + 0.04;
        }
        const startAt = nextStartTimeRef.current;
        nextStartTimeRef.current = startAt + audioBuffer.duration;

        currentPlayingTurnIdRef.current = turnId;
        const scheduledEpoch = activeEpochRef.current;
        activeSourcesRef.current.add(source);
        setActiveSpeaker(speaker);

        source.onended = () => {
          activeSourcesRef.current.delete(source);
          if (activeSourcesRef.current.size !== 0) return;

          // If the server already signaled natural end, hang up promptly once final farewell audio finishes!
          if (naturalEndReceivedRef.current) {
            if (naturalEndTimerRef.current) {
              window.clearTimeout(naturalEndTimerRef.current);
            }
            naturalEndTimerRef.current = window.setTimeout(() => {
              naturalEndTimerRef.current = null;
              if (isLiveRef.current || wsRef.current) {
                teardownSession(true);
              }
            }, 380);
            return;
          }

          // Proactive silent handover before Cloud Run's ~5-minute (300s) WebSocket timeout
          const wsAgeMs = wsOpenedAtRef.current > 0 ? Date.now() - wsOpenedAtRef.current : 0;
          if (
            wsAgeMs >= 255_000 &&
            !userEndedCallRef.current &&
            !reconnectPendingRef.current &&
            !isPausedRef.current &&
            !isMicOnRef.current &&
            !countdownRef.current.wrappingUp &&
            countdownRef.current.remainingSeconds > 20
          ) {
            reconnectPendingRef.current = true;
            if (wsRef.current) {
              try {
                wsRef.current.onclose = null;
                wsRef.current.onerror = null;
                wsRef.current.onmessage = null;
                wsRef.current.close();
              } catch {}
              wsRef.current = null;
            }
            void connectDuoSocketRef.current?.(true);
            return;
          }

          // Notify server the instant all buffered audio for this speaker has finished playing!
          if (
            !isPausedRef.current &&
            !isMicOnRef.current &&
            scheduledEpoch === activeEpochRef.current &&
            wsRef.current &&
            wsRef.current.readyState === WebSocket.OPEN
          ) {
            wsRef.current.send(
              JSON.stringify({
                type: 'playback_idle',
                turnId: currentPlayingTurnIdRef.current,
                epoch: scheduledEpoch,
              })
            );
          }
        };

        source.start(startAt);
      } catch (err) {
        console.error('[Duo Audio] Playback error:', err);
      }
    },
    [teardownSession]
  );

  // ── Connect / Seamlessly Handover Duo Live WebSocket ──
  const connectDuoSocket = useCallback(
    async (isResume: boolean) => {
      if (userEndedCallRef.current || naturalEndReceivedRef.current) return;
      if (!auth.currentUser) {
        onOpenLoginModal();
        return;
      }

      try {
        if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
          outputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
            sampleRate: 24000,
          });
        }
        if (outputAudioCtxRef.current.state === 'suspended' && !isPausedRef.current) {
          await outputAudioCtxRef.current.resume().catch(() => {});
        }
        if (!isResume) {
          nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
        }

        const idToken = await auth.currentUser.getIdToken();
        const activeByokKey = hasActiveByokKey() ? getStoredByokKey() : null;

        const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = new WebSocket(`${wsProtocol}//${window.location.host}/live-duo`);
        wsRef.current = socket;

        socket.onopen = () => {
          if (wsRef.current !== socket) return;
          wsOpenedAtRef.current = Date.now();
          reconnectPendingRef.current = false;
          reconnectAttemptsRef.current = 0;

          const activeScenario = scenarioRef.current;
          const activeDoc = sharedDocRef.current;
          const docContext = activeDoc?.kind === 'pdf' ? activeDoc.extractedText : '';
          const docImage = activeDoc
            ? {
                data: activeDoc.kind === 'pdf' ? activeDoc.currentPageBase64 : activeDoc.base64,
                mimeType: 'image/jpeg',
                page: activeDoc.currentPage,
                totalPages: activeDoc.numPages,
              }
            : undefined;

          const recentTurns = turnsRef.current
            .filter((t) => t.text.trim().length > 0)
            .slice(-18);
          const lastAiTurn = [...recentTurns].reverse().find((t) => t.speaker === 'A' || t.speaker === 'B');
          const resumeState = isResume
            ? {
                isResume: true,
                hasUserInteracted: countdownRef.current.mode === 'idle_5m',
                remainingSeconds: Math.max(15, countdownRef.current.remainingSeconds),
                lastSpeaker: lastAiTurn?.speaker === 'B' ? 'B' : 'A',
                recentTurns: recentTurns.map((t) => ({
                  speakerName: t.speakerName,
                  text: t.text,
                })),
              }
            : undefined;

          socket.send(
            JSON.stringify({
              type: 'auth',
              idToken,
              byokKey: activeByokKey || undefined,
              callId: callIdRef.current || undefined,
              scenario: activeScenario,
              docId: activeDoc ? sharedDocIdRef.current || undefined : undefined,
              docContext: docContext || undefined,
              docFileName: activeDoc?.fileName || undefined,
              docImage,
              resumeState,
            })
          );
        };

        socket.onmessage = (event) => {
          if (wsRef.current !== socket) return;
          try {
            const msg = JSON.parse(event.data);
            const activeScenario = scenarioRef.current;

            if (msg.type === 'subscription_update' && msg.subscription) {
              applyServerSubscriptionSnapshot(msg.subscription);
              return;
            }

            if (msg.type === 'status' && msg.message) {
              setStatusMessage(msg.message);
              return;
            }

            if (msg.type === 'ready') {
              activeEpochRef.current = 0;
              setIsConnecting(false);
              setIsLive(true);
              isLiveRef.current = true;
              reconnectPendingRef.current = false;
              setStatusMessage(null);
              return;
            }

            if (msg.type === 'countdown_sync') {
              const nextCountdown = {
                mode: msg.mode === 'idle_5m' ? ('idle_5m' as const) : ('initial_10m' as const),
                remainingSeconds: Math.max(0, Number(msg.remainingSeconds) || 0),
                wrappingUp: Boolean(msg.wrappingUp),
              };
              countdownRef.current = nextCountdown;
              setCountdownState(nextCountdown);
              if (!msg.wrappingUp) {
                setWrapUpNotice(null);
              }
              return;
            }

            if (msg.type === 'wrap_up_started') {
              setWrapUpNotice(
                msg.message || 'ใกล้ครบเวลาแล้ว AI กำลังค่อยๆ ปิดบทสนทนาอย่างเป็นธรรมชาติ (เปิดไมค์เพื่อคุยต่อได้ทันที)'
              );
              return;
            }

            if (msg.type === 'session_natural_end') {
              // Lock natural end immediately so socket.onclose NEVER triggers auto-reconnect!
              naturalEndReceivedRef.current = true;
              reconnectPendingRef.current = false;
              if (reconnectTimerRef.current) {
                window.clearTimeout(reconnectTimerRef.current);
                reconnectTimerRef.current = null;
              }
              setWrapUpNotice(msg.message || 'AI จบบทสนทนาเรียบร้อยแล้ว กำลังตัดสายและสรุปบทเรียน...');
              const remainingAudioMs = outputAudioCtxRef.current
                ? Math.max(0, (nextStartTimeRef.current - outputAudioCtxRef.current.currentTime) * 1000)
                : 0;
              const closeDelayMs = Math.min(3400, Math.max(650, Math.round(remainingAudioMs + 450)));
              if (naturalEndTimerRef.current) {
                window.clearTimeout(naturalEndTimerRef.current);
              }
              naturalEndTimerRef.current = window.setTimeout(() => {
                naturalEndTimerRef.current = null;
                if (isLiveRef.current || wsRef.current) {
                  teardownSession(true);
                }
              }, closeDelayMs);
              return;
            }

            if (msg.type === 'mic_gate_ack') {
              if (msg.open) {
                if (typeof msg.epoch === 'number') {
                  activeEpochRef.current = Math.max(activeEpochRef.current, msg.epoch);
                }
                stopAllOutputAudio();
                setActiveSpeaker('USER');
              }
              return;
            }

            if (msg.type === 'turn_start') {
              if (isMicOnRef.current || naturalEndReceivedRef.current) return;
              if (typeof msg.epoch === 'number') {
                if (msg.epoch < activeEpochRef.current) return;
                if (msg.epoch > activeEpochRef.current) {
                  stopAllOutputAudio();
                  activeEpochRef.current = msg.epoch;
                }
              }
              const sp: 'A' | 'B' = msg.speaker === 'B' ? 'B' : 'A';
              setActiveSpeaker(sp);
              // Wait until real transcript_chunk/transcript_final arrives before adding a card (prevents blank ghost bubbles)
              return;
            }

            if (msg.type === 'audio' && msg.audio) {
              const sp: 'A' | 'B' = msg.speaker === 'B' ? 'B' : 'A';
              schedulePcm24kAudio(
                msg.audio,
                sp,
                msg.turnId || 'duo_turn',
                typeof msg.epoch === 'number' ? msg.epoch : undefined
              );
              return;
            }

            if (msg.type === 'transcript_chunk') {
              const sp: 'A' | 'B' | 'USER' =
                msg.speaker === 'USER' ? 'USER' : msg.speaker === 'B' ? 'B' : 'A';
              if (sp !== 'USER' && typeof msg.epoch === 'number' && msg.epoch > 0) {
                if (msg.epoch < activeEpochRef.current) return;
                if (msg.epoch > activeEpochRef.current) {
                  activeEpochRef.current = msg.epoch;
                }
              }
              const chunkText = String(msg.text || '');
              if (!chunkText.trim()) return;
              if (sp !== 'USER' && !isMicOnRef.current) {
                setActiveSpeaker(sp);
              }
              setTurns((prev) => {
                const idx = prev.findIndex((t) => t.turnId === msg.turnId);
                if (idx >= 0) {
                  const updated = [...prev];
                  updated[idx] = {
                    ...updated[idx],
                    text: msg.replace
                      ? chunkText
                      : `${updated[idx].text} ${chunkText}`.trim(),
                  };
                  return updated;
                }
                return [
                  ...prev,
                  {
                    turnId: msg.turnId,
                    speaker: sp,
                    speakerName:
                      msg.speakerName ||
                      (sp === 'USER'
                        ? 'คุณ'
                        : sp === 'A'
                        ? activeScenario.speakerA.name
                        : activeScenario.speakerB.name),
                    text: chunkText,
                    isFinal: false,
                    timestamp: Date.now(),
                  },
                ];
              });
              return;
            }

            if (msg.type === 'transcript_final') {
              const sp: 'A' | 'B' | 'USER' =
                msg.speaker === 'USER' ? 'USER' : msg.speaker === 'B' ? 'B' : 'A';
              if (sp !== 'USER' && typeof msg.epoch === 'number' && msg.epoch > 0) {
                if (msg.epoch < activeEpochRef.current) return;
                if (msg.epoch > activeEpochRef.current) {
                  activeEpochRef.current = msg.epoch;
                }
              }
              const finalText = String(msg.text || '').trim();
              setTurns((prev) => {
                const idx = prev.findIndex((t) => t.turnId === msg.turnId);
                if (idx >= 0) {
                  const mergedText = finalText || prev[idx].text.trim();
                  if (!mergedText) {
                    return prev.filter((_, i) => i !== idx);
                  }
                  const updated = [...prev];
                  updated[idx] = {
                    ...updated[idx],
                    text: mergedText,
                    isFinal: true,
                  };
                  return updated;
                }
                if (!finalText) return prev;
                return [
                  ...prev,
                  {
                    turnId: msg.turnId,
                    speaker: sp,
                    speakerName:
                      msg.speakerName ||
                      (sp === 'USER'
                        ? 'คุณ'
                        : sp === 'A'
                        ? activeScenario.speakerA.name
                        : activeScenario.speakerB.name),
                    text: finalText,
                    isFinal: true,
                    timestamp: Date.now(),
                  },
                ];
              });
              return;
            }

            if (msg.type === 'subtitle_th' && msg.turnId && msg.textTh) {
              setTurns((prev) =>
                prev.map((t) => (t.turnId === msg.turnId ? { ...t, textTh: String(msg.textTh) } : t))
              );
              return;
            }

            if (msg.type === 'director_ack') {
              setDirectorLogs((prev) => [
                ...prev.slice(-12),
                {
                  id: `dir_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  target: msg.target || 'BOTH',
                  instruction: String(msg.instruction || ''),
                  timestamp: Date.now(),
                },
              ]);
              return;
            }

            if (msg.type === 'paused_state') {
              const nextPaused = Boolean(msg.paused);
              setIsPaused(nextPaused);
              if (outputAudioCtxRef.current) {
                if (nextPaused) {
                  void outputAudioCtxRef.current.suspend().catch(() => {});
                } else {
                  void outputAudioCtxRef.current.resume().catch(() => {});
                }
              }
              return;
            }

            if (msg.type === 'auto_paused') {
              setIsPaused(true);
              setStatusMessage(msg.message || 'หยุดพักอัตโนมัติหลังฟังครบ 10 นาที');
              if (outputAudioCtxRef.current) {
                void outputAudioCtxRef.current.suspend().catch(() => {});
              }
              return;
            }

            if (msg.type === 'insufficient_credits') {
              if (msg.subscription) applyServerSubscriptionSnapshot(msg.subscription);
              if (msg.docUploadFailed) {
                setDocError(msg.message || 'เครดิตไม่เพียงพอสำหรับส่งรูปภาพหรือไฟล์เอกสาร');
                onOpenUpgradeModal();
                return;
              }
              setLiveError(msg.message || 'เครดิตไม่เพียงพอสำหรับใช้งานต่อ กรุณาเติมเครดิตหรือเชื่อมต่อ BYOK');
              teardownSession(turnsRef.current.length >= 2);
              onOpenUpgradeModal();
              return;
            }

            if (msg.type === 'error') {
              setLiveError(msg.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อห้องสนทนา AI');
              if (msg.authRequired) {
                onOpenLoginModal();
              }
              teardownSession(turnsRef.current.length >= 2);
              return;
            }
          } catch (err) {
            console.error('[Duo WS] Parse error:', err);
          }
        };

        const scheduleSeamlessReconnect = () => {
          if (wsRef.current === socket) {
            wsRef.current = null;
          }
          if (userEndedCallRef.current) return;

          // If natural wrap-up end was received, NEVER reconnect — wait for audio/timer to complete hangup!
          if (naturalEndReceivedRef.current) {
            if (!naturalEndTimerRef.current && isLiveRef.current) {
              teardownSession(turnsRef.current.length >= 2);
            }
            return;
          }

          // Mid-conversation disconnect (e.g. Cloud Run 5m WS timeout): seamlessly reconnect and preserve memory!
          if (isLiveRef.current || isResume) {
            if (reconnectPendingRef.current) return;
            reconnectAttemptsRef.current += 1;
            if (reconnectAttemptsRef.current > 4) {
              setLiveError('การเชื่อมต่อห้องสนทนา AI ขัดข้อง กรุณาเริ่มใหม่อีกครั้งครับ');
              teardownSession(turnsRef.current.length >= 2);
              return;
            }
            reconnectPendingRef.current = true;
            setStatusMessage('กำลังต่อสายบทสนทนาอัตโนมัติ (จำบริบทเดิมต่อ)...');
            if (reconnectTimerRef.current) {
              window.clearTimeout(reconnectTimerRef.current);
            }
            reconnectTimerRef.current = window.setTimeout(() => {
              reconnectTimerRef.current = null;
              if (!userEndedCallRef.current && !naturalEndReceivedRef.current) {
                void connectDuoSocketRef.current?.(true);
              }
            }, 900);
          } else {
            setIsConnecting(false);
          }
        };

        socket.onerror = () => {
          if (wsRef.current !== socket) return;
          if (!isLiveRef.current && !isResume && !naturalEndReceivedRef.current) {
            setLiveError('ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ AI Duo ได้ กรุณาลองใหม่อีกครั้ง');
            teardownSession(false);
          }
        };

        socket.onclose = () => {
          if (wsRef.current !== socket) return;
          scheduleSeamlessReconnect();
        };
      } catch (err: any) {
        if (isResume && !userEndedCallRef.current && !naturalEndReceivedRef.current) {
          reconnectAttemptsRef.current += 1;
          if (reconnectAttemptsRef.current <= 4) {
            reconnectPendingRef.current = true;
            reconnectTimerRef.current = window.setTimeout(() => {
              reconnectTimerRef.current = null;
              void connectDuoSocketRef.current?.(true);
            }, 1500);
            return;
          }
        }
        setLiveError(err?.message || 'ไม่สามารถเริ่มห้องสนทนา AI ได้');
        teardownSession(turnsRef.current.length >= 2);
      }
    },
    [onOpenLoginModal, onOpenUpgradeModal, schedulePcm24kAudio, stopAllOutputAudio, teardownSession]
  );

  useEffect(() => {
    connectDuoSocketRef.current = connectDuoSocket;
  }, [connectDuoSocket]);

  const [liveLockConflict, setLiveLockConflict] = useState<ActiveLiveSessionInfo | null>(null);

  useEffect(() => {
    return subscribeLiveSessionLock((session) => {
      if (session && session.owner !== 'duo_studio') {
        setLiveLockConflict(session);
      } else {
        setLiveLockConflict(null);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      releaseLiveSessionLock('duo_studio');
    };
  }, []);

  // ── Start Single-Device Dual Live Session ──
  const handleStartDuoSession = async (forceSwitch = false) => {
    if (!auth.currentUser) {
      onOpenLoginModal();
      return;
    }

    if (forceSwitch) {
      forceStopActiveLiveSession();
    }

    const lock = acquireLiveSessionLock('duo_studio', () => {
      teardownSession(false);
    });
    if (!lock.ok) {
      setLiveError(
        `ไม่สามารถเริ่ม AI Duo Studio ได้ เพราะกำลังใช้งาน "${lock.active.labelTh}" อยู่ กรุณาวางสายที่ค้างอยู่ก่อนครับ`
      );
      return;
    }

    userEndedCallRef.current = false;
    naturalEndReceivedRef.current = false;
    hasSavedCurrentCallRef.current = false;
    reconnectPendingRef.current = false;
    reconnectAttemptsRef.current = 0;
    const now = Date.now();
    callStartedAtRef.current = now;
    callIdRef.current = `duo_${now}_${Math.random().toString(36).slice(2, 7)}`;
    summaryCallIdRef.current = callIdRef.current;

    setLiveError(null);
    setShowSummaryView(false);
    setTurns([]);
    setDirectorLogs([]);
    setTappedWords([]);
    setDurationSeconds(0);
    setIsPaused(false);
    setIsMicOn(false);
    isMicOnRef.current = false;
    activeEpochRef.current = 0;
    const initialCountdown = { mode: 'initial_10m' as const, remainingSeconds: 600, wrappingUp: false };
    countdownRef.current = initialCountdown;
    setCountdownState(initialCountdown);
    setWrapUpNotice(null);
    setActiveSpeaker(null);
    setIsConnecting(true);
    setStatusMessage('กำลังเชื่อมต่อห้องสนทนา AI 2 ตัว...');

    await connectDuoSocket(false);
  };

  // ── Pause / Resume Control ──
  const togglePause = useCallback(
    (forcePaused?: boolean) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      const nextPaused = typeof forcePaused === 'boolean' ? forcePaused : !isPausedRef.current;
      setIsPaused(nextPaused);
      if (nextPaused) {
        if (outputAudioCtxRef.current) {
          void outputAudioCtxRef.current.suspend().catch(() => {});
        }
      } else {
        setStatusMessage(null);
        if (outputAudioCtxRef.current) {
          void outputAudioCtxRef.current.resume().catch(() => {});
        }
      }
      wsRef.current.send(JSON.stringify({ type: 'set_paused', paused: nextPaused }));
    },
    []
  );

  // ── Strict Mic Gate Toggle (Tab 3 Single-Device ONLY):
  // Default OFF. Open = Both AIs STOP immediately & LISTEN ONLY. Close = Send full speech & resume 1-by-1.
  const turnMicOn = useCallback(async () => {
    if (isMicOnRef.current) return;
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    try {
      stopAllOutputAudio();
      activeEpochRef.current += 1;
      if (isPausedRef.current) {
        setIsPaused(false);
        isPausedRef.current = false;
        if (outputAudioCtxRef.current) {
          void outputAudioCtxRef.current.resume().catch(() => {});
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = stream;

      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: 16000,
      });
      inputAudioCtxRef.current = inputCtx;
      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      inputProcessorRef.current = processor;

      isMicOnRef.current = true;
      setIsMicOn(true);
      setActiveSpeaker('USER');
      setWrapUpNotice(null);

      wsRef.current.send(JSON.stringify({ type: 'user_mic_open' }));

      processor.onaudioprocess = (e) => {
        if (!isMicOnRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          return;
        }
        const channel = e.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < channel.length; i++) sumSq += channel[i] * channel[i];
        const rms = Math.sqrt(sumSq / channel.length);
        setMicLevel(Math.min(100, Math.round(rms * 420)));
        wsRef.current.send(JSON.stringify({ audio: float32ToBase64Pcm16(channel) }));
      };

      source.connect(processor);
      processor.connect(inputCtx.destination);
    } catch {
      setLiveError('ไม่สามารถเปิดไมโครโฟนได้ กรุณาอนุญาตการใช้ไมค์ในเบราว์เซอร์ หรือพิมพ์ข้อความแทรกด้านล่างแทนได้ครับ');
      stopMicCapture();
      isMicOnRef.current = false;
      setIsMicOn(false);
    }
  }, [stopAllOutputAudio, stopMicCapture]);

  const turnMicOff = useCallback(() => {
    if (!isMicOnRef.current) return;
    isMicOnRef.current = false;
    setIsMicOn(false);
    stopMicCapture();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'user_mic_close' }));
    }
  }, [stopMicCapture]);

  const toggleMic = useCallback(() => {
    if (isMicOnRef.current) {
      turnMicOff();
    } else {
      void turnMicOn();
    }
  }, [turnMicOff, turnMicOn]);

  // ── Shared PDF / Image Upload (works before & mid-call!) ──
  const handleSharedDocSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setDocError(null);
    setIsLoadingDoc(true);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const isImage = file.type.startsWith('image/');
      if (!isPdf && !isImage) {
        setDocError('รองรับเฉพาะไฟล์ PDF (ไม่จำกัดหน้า) หรือรูปภาพ (JPG, PNG, WebP) ครับ');
        return;
      }
      const loaded = isPdf
        ? await loadPdfStudyMaterial(file, { autoResumeBookmark: true })
        : await loadImageStudyMaterial(file);
      const nextDocId = `duo_doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      sharedDocIdRef.current = nextDocId;
      setSharedDoc(loaded);

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        if (loaded.kind === 'pdf' && loaded.extractedText) {
          wsRef.current.send(
            JSON.stringify({
              type: 'doc_context',
              docId: nextDocId,
              text: loaded.extractedText,
              fileName: loaded.fileName,
            })
          );
        }
        wsRef.current.send(
          JSON.stringify({
            type: 'doc_image',
            docId: nextDocId,
            fileName: loaded.fileName,
            image: loaded.kind === 'pdf' ? loaded.currentPageBase64 : loaded.base64,
            mimeType: 'image/jpeg',
            page: loaded.currentPage,
            totalPages: loaded.numPages,
          })
        );
        setStatusMessage(`ส่งไฟล์ "${loaded.fileName}" ให้ AI ทั้ง 2 ตัวเรียบร้อยแล้ว!`);
        window.setTimeout(() => {
          setStatusMessage((prev) =>
            prev && prev.includes(loaded.fileName) ? null : prev
          );
        }, 3000);
      }
    } catch (err: any) {
      setDocError(err?.message || 'ไม่สามารถอ่านไฟล์ได้ กรุณาลองไฟล์อื่นครับ');
    } finally {
      setIsLoadingDoc(false);
      if (docFileInputRef.current) docFileInputRef.current.value = '';
    }
  };

  const handleChangeSharedPdfPage = async (nextPage: number) => {
    if (!sharedDoc || sharedDoc.kind !== 'pdf') return;
    const clamped = Math.max(1, Math.min(nextPage, sharedDoc.numPages));
    if (clamped === sharedDoc.currentPage) return;
    try {
      const rendered = await extractAndRenderPdfPage(sharedDoc.pdfDoc, clamped);
      savePdfPageBookmark(sharedDoc.fileName, sharedDoc.fileSize, clamped);
      setSharedDoc((prev) =>
        prev && prev.kind === 'pdf'
          ? {
              ...prev,
              currentPage: clamped,
              currentPageText: rendered.text,
              extractedText: rendered.text ? `--- Page ${clamped} of ${prev.numPages} ---\n${rendered.text}` : '',
              currentPageDataUrl: rendered.dataUrl,
              currentPageBase64: rendered.base64,
            }
          : prev
      );
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        if (rendered.text) {
          wsRef.current.send(
            JSON.stringify({
              type: 'doc_context',
              docId: sharedDocIdRef.current || undefined,
              text: `--- Page ${clamped} of ${sharedDoc.numPages} ---\n${rendered.text}`,
              fileName: sharedDoc.fileName,
            })
          );
        }
        wsRef.current.send(
          JSON.stringify({
            type: 'doc_image',
            docId: sharedDocIdRef.current || undefined,
            fileName: sharedDoc.fileName,
            image: rendered.base64,
            mimeType: 'image/jpeg',
            page: clamped,
            totalPages: sharedDoc.numPages,
          })
        );
      }
    } catch {}
  };

  const handleSendTextJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = textJoinInput.trim();
    if (!clean || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    stopAllOutputAudio();
    if (isPausedRef.current) {
      togglePause(false);
    }
    wsRef.current.send(JSON.stringify({ type: 'user_text_join', text: clean }));
    setTextJoinInput('');
  };

  // ── Secret Director Prompt Dispatch ──
  const sendDirectorNote = (instruction: string, target: 'BOTH' | 'A' | 'B' = directorTarget) => {
    const clean = instruction.trim();
    if (!clean || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'director_note',
        target,
        instruction: clean,
      })
    );
    setDirectorInput('');
  };

  // ── Click Any Word on Subtitle for Instant Translation ──
  const handleWordClick = async (word: string, contextSentence: string) => {
    const cleanWord = word.trim();
    if (!cleanWord) return;

    if (autoPauseOnWordTap && isLiveRef.current && !isPausedRef.current) {
      togglePause(true);
    }

    const alreadySaved = isWordSavedInWordbook(scenario.lang, cleanWord);
    const cacheKey = `${scenario.lang}:${cleanWord.toLowerCase()}`;
    const cached = wordTranslationCacheRef.current.get(cacheKey);
    if (cached) {
      setWordPopover({
        word: cleanWord,
        contextSentence,
        reading: cached.reading,
        meaningTh: cached.meaningTh,
        loading: false,
        saved: alreadySaved,
      });
      return;
    }

    setWordPopover({
      word: cleanWord,
      contextSentence,
      loading: true,
      saved: alreadySaved,
    });

    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/translate/basic', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: cleanWord,
          sourceLang: scenario.lang,
          targetLang: 'TH',
        }),
      });
      const data = await res.json().catch(() => ({}));
      const meaningTh = String(data?.translatedText || '').trim() || 'ไม่พบคำแปล';
      const reading = String(data?.sourceReading || '').trim() || undefined;
      wordTranslationCacheRef.current.set(cacheKey, { meaningTh, reading });

      setWordPopover((prev) =>
        prev && prev.word === cleanWord
          ? { ...prev, meaningTh, reading, loading: false }
          : prev
      );

      setTappedWords((prev) => {
        if (prev.some((w) => w.word.toLowerCase() === cleanWord.toLowerCase())) return prev;
        return [{ word: cleanWord, reading, meaningTh, contextSentence }, ...prev].slice(0, 30);
      });
    } catch {
      setWordPopover((prev) =>
        prev && prev.word === cleanWord
          ? { ...prev, meaningTh: 'แปลไม่สำเร็จ ลองกดอีกครั้ง', loading: false }
          : prev
      );
    }
  };

  const handleSaveWord = async (item: TappedWordEntry) => {
    try {
      await saveWordToWordbook({
        lang: summarySnapshot?.scenario.lang || scenario.lang,
        word: item.word,
        reading: item.reading,
        meaningTh: item.meaningTh,
        example: item.contextSentence,
        source: 'manual',
        sourceLabel: 'AI Duo Studio',
      });
      setSavedVocabSet((prev) => new Set(prev).add(item.word.toLowerCase()));
      setWordPopover((prev) =>
        prev && prev.word.toLowerCase() === item.word.toLowerCase()
          ? { ...prev, saved: true }
          : prev
      );
    } catch {}
  };

  // ── Post-Call AI Deep Takeaway Summary ──
  const handleGenerateAiSummary = async (paidWithCredits: boolean) => {
    if (!summarySnapshot || isLoadingAiSummary) return;
    if (!auth.currentUser) {
      onOpenLoginModal();
      return;
    }

    setIsLoadingAiSummary(true);
    setAiSummaryError(null);
    try {
      const headers = await getFirebaseAuthHeaders();
      const activeByokKey = hasActiveByokKey() ? getStoredByokKey() : null;
      const useByok = !paidWithCredits && Boolean(activeByokKey);

      const resp = await fetch('/api/duo-summary', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          scenario: summarySnapshot.scenario,
          lang: summarySnapshot.scenario.lang,
          transcript: summarySnapshot.turns.map((t) => ({
            speakerName: t.speakerName,
            text: t.text,
          })),
          durationSeconds: summarySnapshot.durationSeconds,
          useByokQuota: useByok,
          byokKey: useByok ? activeByokKey : undefined,
          paidWithCredits,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.usedAiAnalysis) {
        if (resp.status === 402 || data?.insufficientCredits) {
          if (data?.subscription) applyServerSubscriptionSnapshot(data.subscription);
          setAiSummaryError('เครดิตไม่เพียงพอ (ต้องใช้ 1 เครดิต) กรุณาเติมเครดิตหรือเชื่อมต่อ BYOK ฟรีครับ');
          onOpenUpgradeModal();
        } else {
          setAiSummaryError(data?.error || 'ไม่สามารถวิเคราะห์ด้วย AI ได้ในขณะนี้');
        }
        return;
      }

      if (paidWithCredits) {
        if (data?.subscription) applyServerSubscriptionSnapshot(data.subscription);
        else void loadUserSubscription(true);
      } else {
        if (data?.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
        else void consumeByokFreeQuota('roleplay_report').catch(() => {});
      }

      const result = data as DuoSummaryResult;
      setAiSummaryResult(result);
      if (summaryCallIdRef.current) {
        const sheet: CallHistoryStudySheet = {
          title: summarySnapshot.scenario.titleTh || summarySnapshot.scenario.topic,
          overview: result.summaryTh || 'สรุปบทสนทนาจาก AI Duo Studio',
          keyTakeaways: (result.naturalPhrases || []).map(
            (p) =>
              `${p.phrase}${p.reading ? ` (${p.reading})` : ''} — ${p.meaningTh}${
                p.usageNoteTh ? ` · ${p.usageNoteTh}` : ''
              }`
          ),
          vocabularyOrTerms: (result.keyVocab || []).map((v) => ({
            term: v.reading ? `${v.word} (${v.reading})` : v.word,
            meaning: v.meaningTh,
            example: v.contextSentence,
          })),
        };
        void attachStudySheetToCallHistory(summaryCallIdRef.current, sheet);
      }
    } catch (err: any) {
      setAiSummaryError(err?.message || 'เกิดข้อผิดพลาดในการวิเคราะห์ด้วย AI');
    } finally {
      setIsLoadingAiSummary(false);
    }
  };

  // ── Setup Helpers ──
  const applyPreset = (preset: DuoScenarioConfig) => {
    setScenario({
      ...preset,
      speakerA: { ...preset.speakerA },
      speakerB: { ...preset.speakerB },
    });
    setSelectedPresetId(preset.id);
  };

  const handleSaveCurrentCustomPreset = () => {
    const title = scenario.topic.trim().slice(0, 38) || `${scenario.speakerA.name} & ${scenario.speakerB.name}`;
    const saved = saveCustomDuoPreset({
      ...scenario,
      id: `custom_${Date.now()}`,
      titleTh: title,
      categoryTh: 'สูตรของฉัน',
      summaryTh: `${scenario.speakerA.name} คุยกับ ${scenario.speakerB.name}`,
      isCustom: true,
    });
    setCustomPresets(saved.filter((p) => p.lang === activeLang));
    setSavedPresetToast('บันทึกสูตรบทสนทนาไว้บนเครื่องนี้แล้ว');
    window.setTimeout(() => setSavedPresetToast(null), 2600);
  };

  const handleDeleteCustomPreset = (id: string) => {
    const next = deleteCustomDuoPreset(id);
    setCustomPresets(next.filter((p) => p.lang === activeLang));
  };

  const handleCopyPartnerCode = async () => {
    const code = encodePartnerDualDeviceCode(dualDeviceConfig);
    try {
      await navigator.clipboard.writeText(code);
      setPartnerCodeCopied(true);
      window.setTimeout(() => setPartnerCodeCopied(false), 2600);
    } catch {
      setPasteCodeStatus(`คัดลอกรหัสนี้ไปวางบนเครื่องที่ 2: ${code}`);
    }
  };

  const handleImportPartnerCode = () => {
    const decoded = decodeDualDeviceCode(pasteCodeInput);
    if (!decoded) {
      setPasteCodeStatus('รหัสไม่ถูกต้อง กรุณาคัดลอกรหัส DUO2:... จากเครื่องที่ 1 อีกครั้งครับ');
      return;
    }
    setDualDeviceConfig(decoded);
    setPasteCodeInput('');
    setPasteCodeStatus(
      `โหลดบทคู่สนทนาเรียบร้อย! เครื่องนี้ตั้งเป็นฝ่าย ${decoded.deviceSide} (${decoded.selfName} · เสียง ${decoded.selfVoice})`
    );
    window.setTimeout(() => setPasteCodeStatus(null), 4500);
  };

  const byokSummaryQuota = getByokQuotaStatus('roleplay_report');

  // =========================================================================
  // VIEW 3: POST-CALL TAKEAWAY SHEET
  // =========================================================================
  if (showSummaryView && summarySnapshot) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto pr-1">
        <div className="max-w-4xl mx-auto py-2 space-y-5">
          {/* Header */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-slate-500">
                สรุปบทเรียนหลังจบสาย · {summarySnapshot.scenario.lang} · {summarySnapshot.scenario.difficulty}
              </div>
              <h2 className="text-xl font-bold text-slate-900 text-balance">
                {summarySnapshot.scenario.titleTh || summarySnapshot.scenario.topic}
              </h2>
              <div className="text-xs text-slate-600 tabular-nums">
                ระยะเวลา {formatTimer(summarySnapshot.durationSeconds)} · {summarySnapshot.turns.length} เทิร์นสนทนา · จิ้มดูศัพท์ {summarySnapshot.tappedWords.length} คำ
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowSummaryView(false);
                  void handleStartDuoSession();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>เปิดวงคุยรอบใหม่</span>
              </button>
              <button
                type="button"
                onClick={() => setShowSummaryView(false)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>กลับหน้าตั้งค่า</span>
              </button>
            </div>
          </div>

          {/* Tapped words during call */}
          {summarySnapshot.tappedWords.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  คำศัพท์ที่คุณกดจิ้มระหว่างฟัง ({summarySnapshot.tappedWords.length} คำ)
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    summarySnapshot.tappedWords.forEach((w) => void handleSaveWord(w));
                  }}
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  บันทึกทั้งหมดเข้าคลังศัพท์
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {summarySnapshot.tappedWords.map((w) => {
                  const saved =
                    savedVocabSet.has(w.word.toLowerCase()) ||
                    isWordSavedInWordbook(summarySnapshot.scenario.lang, w.word);
                  return (
                    <div
                      key={w.word}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900 truncate">
                          {w.word}{' '}
                          {w.reading && <span className="text-xs font-normal text-slate-500">({w.reading})</span>}
                        </div>
                        <div className="text-xs text-slate-600 truncate">{w.meaningTh}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSaveWord(w)}
                        disabled={saved}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                          saved
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-white text-indigo-700 border border-slate-200 hover:bg-indigo-50'
                        }`}
                      >
                        {saved ? <BookmarkCheck className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                        <span>{saved ? 'บันทึกแล้ว' : 'บันทึก'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* AI Deep Takeaway Extraction */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  สกัดคำศัพท์และประโยคเด็ดจากวงสนทนาด้วย AI
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  ดึง 5–8 คำศัพท์/สำนวนที่ AI พูดจริงในสาย พร้อม 3 ประโยคธรรมชาติที่เอาไปใช้พูดตามได้ทันที
                </p>
              </div>
              {!aiSummaryResult && (
                <button
                  type="button"
                  disabled={isLoadingAiSummary}
                  onClick={() => {
                    const useByokFree = isByokActive && byokSummaryQuota.remaining > 0;
                    void handleGenerateAiSummary(!useByokFree);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isLoadingAiSummary ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>
                    {isLoadingAiSummary
                      ? 'กำลังวิเคราะห์บทสนทนา...'
                      : isByokActive && byokSummaryQuota.remaining > 0
                      ? 'สรุปศัพท์ & ประโยคเด็ด (ฟรี BYOK)'
                      : 'สรุปศัพท์ & ประโยคเด็ด (1 เครดิต)'}
                  </span>
                </button>
              )}
            </div>

            {aiSummaryError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {aiSummaryError}
              </div>
            )}

            {aiSummaryResult && (
              <div className="space-y-5 pt-2 border-t border-slate-100">
                <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 p-4 rounded-xl border border-slate-200/70">
                  {aiSummaryResult.summaryTh}
                </p>

                {/* Key Vocab */}
                {aiSummaryResult.keyVocab.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-sm font-bold text-slate-900">คำศัพท์และสำนวนเด่นที่พบในสาย</h4>
                      <button
                        type="button"
                        onClick={() => {
                          aiSummaryResult.keyVocab.forEach((v) =>
                            void handleSaveWord({
                              word: v.word,
                              reading: v.reading,
                              meaningTh: v.meaningTh,
                              contextSentence: v.contextSentence,
                            })
                          );
                        }}
                        className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        บันทึกทั้งหมด ({aiSummaryResult.keyVocab.length} คำ)
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {aiSummaryResult.keyVocab.map((v, idx) => {
                        const saved =
                          savedVocabSet.has(v.word.toLowerCase()) ||
                          isWordSavedInWordbook(summarySnapshot.scenario.lang, v.word);
                        return (
                          <div
                            key={`${v.word}_${idx}`}
                            className="p-3.5 rounded-xl bg-white border border-slate-200 flex items-start justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="text-sm font-bold text-slate-900">
                                {v.word}{' '}
                                {v.reading && (
                                  <span className="text-xs font-normal text-slate-500">{v.reading}</span>
                                )}
                              </div>
                              <div className="text-xs font-medium text-indigo-700">{v.meaningTh}</div>
                              {v.contextSentence && (
                                <div className="text-xs text-slate-500 italic">“{v.contextSentence}”</div>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={saved}
                              onClick={() =>
                                void handleSaveWord({
                                  word: v.word,
                                  reading: v.reading,
                                  meaningTh: v.meaningTh,
                                  contextSentence: v.contextSentence,
                                })
                              }
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                                saved
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-50 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200'
                              }`}
                            >
                              {saved ? <BookmarkCheck className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                              <span>{saved ? 'แล้ว' : 'เก็บ'}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Natural Phrases */}
                {aiSummaryResult.naturalPhrases.length > 0 && (
                  <div className="space-y-2.5">
                    <h4 className="text-sm font-bold text-slate-900">ประโยคธรรมชาติที่น่าจำไปใช้จริง</h4>
                    <div className="space-y-2">
                      {aiSummaryResult.naturalPhrases.map((p, idx) => (
                        <div
                          key={`${p.phrase}_${idx}`}
                          className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1"
                        >
                          <div className="text-sm font-bold text-slate-900">
                            {p.phrase}{' '}
                            {p.reading && <span className="text-xs font-normal text-slate-500">({p.reading})</span>}
                          </div>
                          <div className="text-xs font-medium text-teal-700">{p.meaningTh}</div>
                          {p.usageNoteTh && <div className="text-xs text-slate-600">{p.usageNoteTh}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Full Bilingual Transcript */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowFullTranscript((prev) => !prev)}
                className="text-sm font-bold text-slate-900 hover:text-indigo-700 cursor-pointer"
              >
                {showFullTranscript ? 'ซ่อนบทสนทนาเต็ม 2 ภาษา' : `ดูบทสนทนาเต็ม 2 ภาษา (${summarySnapshot.turns.length} ประโยค)`}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const text = summarySnapshot.turns
                    .map((t) => `${t.speakerName}: ${t.text}${t.textTh ? `\n  (${t.textTh})` : ''}`)
                    .join('\n\n');
                  try {
                    await navigator.clipboard.writeText(text);
                    setCopiedTranscript(true);
                    window.setTimeout(() => setCopiedTranscript(false), 2200);
                  } catch {}
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedTranscript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedTranscript ? 'คัดลอกแล้ว' : 'คัดลอกบทสนทนาทั้งหมด'}</span>
              </button>
            </div>
            {showFullTranscript && (
              <div className="space-y-2.5 pt-2 border-t border-slate-100 max-h-96 overflow-y-auto pr-1">
                {summarySnapshot.turns.map((t) => (
                  <div key={t.turnId} className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1">
                    <div
                      className={`text-xs font-bold ${
                        t.speaker === 'A'
                          ? 'text-indigo-700'
                          : t.speaker === 'B'
                          ? 'text-teal-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {t.speakerName}
                    </div>
                    <div className="text-sm text-slate-900 leading-relaxed">{t.text}</div>
                    {t.textTh && <div className="text-xs text-slate-600">{t.textTh}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: LIVE DUO STAGE (TWO-ZONE SANDBOX LAYOUT)
  // =========================================================================
  if (isLive || isConnecting) {
    return (
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4">
        {/* LEFT ZONE (~55%): Dual Speaker Live Stage + Controls */}
        <div className="lg:w-[55%] flex flex-col gap-3 min-h-0">
          {/* Stage Top Info Bar */}
          <div className="bg-white border border-slate-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 truncate">
                {scenario.titleTh || scenario.topic}
              </div>
              <div className="text-xs text-slate-500">
                {scenario.lang} · {scenario.difficulty} ·{' '}
                {scenario.interactionMode === 'trio' ? 'โหมดร่วมวง 3 คน' : 'โหมดฟัง Podcast'} ·{' '}
                {isByokActive ? `BYOK ${byokCallRateLabel}` : '2 เครดิต/30 วิ'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {!isConnecting && (
                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold tabular-nums whitespace-nowrap ${
                    countdownState.wrappingUp || countdownState.remainingSeconds <= 60
                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                  title={
                    countdownState.mode === 'initial_10m'
                      ? 'หากไม่ได้เปิดไมค์คุย AI จะปิดบทสนทนาอัตโนมัติใน 10 นาที (เปิดไมค์คุยเพื่อปลดล็อกไม่จำกัดเวลา)'
                      : 'นับถอยหลัง 5 นาทีหลังปิดไมค์ครั้งล่าสุด เปิดไมค์ใหม่จะรีเซ็ตเวลาเป็น 05:00'
                  }
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {countdownState.mode === 'initial_10m' ? 'ปิดสายอัตโนมัติใน' : 'ไม่เปิดไมค์ปิดใน'}{' '}
                    {formatTimer(countdownState.remainingSeconds)}
                  </span>
                </div>
              )}
              <span className="text-sm font-bold font-mono tabular-nums text-slate-800">
                {formatTimer(durationSeconds)}
              </span>
              <span className="text-xs font-semibold text-slate-600">
                {isConnecting
                  ? 'กำลังเชื่อมต่อ...'
                  : isMicOn
                  ? 'AI กำลังฟังคุณ'
                  : isPaused
                  ? 'หยุดชั่วคราว'
                  : 'กำลังสนทนาสด'}
              </span>
            </div>
          </div>

          {wrapUpNotice && (
            <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-300 text-xs font-medium text-amber-900 shrink-0">
              {wrapUpNotice}
            </div>
          )}

          {statusMessage && (
            <div className="px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-800 shrink-0">
              {statusMessage}
            </div>
          )}

          {/* Split Stage: Speaker A <-> Speaker B */}
          <div className="flex-1 min-h-[260px] bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 flex-1">
              {/* Speaker A Card */}
              <div
                className={`h-full rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-2.5 border transition-all ${
                  activeSpeaker === 'A' && !isPaused
                    ? 'bg-indigo-50/70 border-indigo-400 shadow-sm'
                    : 'bg-slate-50/70 border-slate-200'
                }`}
              >
                <div
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-full flex items-center justify-center text-white text-xl font-bold transition-transform ${
                    activeSpeaker === 'A' && !isPaused ? 'scale-105 ring-4 ring-indigo-200' : ''
                  }`}
                  style={{ background: 'linear-gradient(135deg,#4f46e5,#6366f1)' }}
                >
                  {getInitials(scenario.speakerA.name)}
                </div>
                <div className="space-y-0.5 max-w-full">
                  <div className="text-sm sm:text-base font-bold text-slate-900 truncate">
                    {scenario.speakerA.name}
                  </div>
                  <div className="text-xs text-indigo-700 font-medium truncate">{scenario.speakerA.role}</div>
                  <div className="text-[11px] text-slate-500">เสียง {scenario.speakerA.voiceName}</div>
                </div>
                <div className="h-6 flex items-center justify-center gap-1.5">
                  {activeSpeaker === 'A' && !isPaused ? (
                    <>
                      <Volume2 className="w-3.5 h-3.5 text-indigo-600" />
                      <span className="text-xs font-semibold text-indigo-700">กำลังพูด</span>
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">
                      {isPaused ? 'หยุดพัก' : activeSpeaker === 'USER' ? 'ตั้งใจฟังคุณ' : 'รอรับไม้ต่อ'}
                    </span>
                  )}
                </div>
              </div>

              {/* Center Handoff Arrow */}
              <div className="flex flex-col items-center justify-center gap-1 px-1">
                <div
                  className={`w-9 h-9 rounded-full border flex items-center justify-center transition-colors ${
                    activeSpeaker === 'A' && !isPaused
                      ? 'bg-indigo-50 border-indigo-300 text-indigo-600'
                      : activeSpeaker === 'B' && !isPaused
                      ? 'bg-teal-50 border-teal-300 text-teal-600'
                      : 'bg-slate-50 border-slate-200 text-slate-400'
                  }`}
                >
                  <ArrowLeftRight className="w-4 h-4" />
                </div>
                <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">
                  {activeSpeaker === 'A' && !isPaused
                    ? 'A พูด'
                    : activeSpeaker === 'B' && !isPaused
                    ? 'B พูด'
                    : activeSpeaker === 'USER'
                    ? 'คุณพูด'
                    : 'สด'}
                </span>
              </div>

              {/* Speaker B Card */}
              <div
                className={`h-full rounded-2xl p-4 flex flex-col items-center justify-center text-center gap-2.5 border transition-all ${
                  activeSpeaker === 'B' && !isPaused
                    ? 'bg-teal-50/70 border-teal-400 shadow-sm'
                    : 'bg-slate-50/70 border-slate-200'
                }`}
              >
                <div
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-full flex items-center justify-center text-white text-xl font-bold transition-transform ${
                    activeSpeaker === 'B' && !isPaused ? 'scale-105 ring-4 ring-teal-200' : ''
                  }`}
                  style={{ background: 'linear-gradient(135deg,#0d9488,#14b8a6)' }}
                >
                  {getInitials(scenario.speakerB.name)}
                </div>
                <div className="space-y-0.5 max-w-full">
                  <div className="text-sm sm:text-base font-bold text-slate-900 truncate">
                    {scenario.speakerB.name}
                  </div>
                  <div className="text-xs text-teal-700 font-medium truncate">{scenario.speakerB.role}</div>
                  <div className="text-[11px] text-slate-500">เสียง {scenario.speakerB.voiceName}</div>
                </div>
                <div className="h-6 flex items-center justify-center gap-1.5">
                  {activeSpeaker === 'B' && !isPaused ? (
                    <>
                      <Volume2 className="w-3.5 h-3.5 text-teal-600" />
                      <span className="text-xs font-semibold text-teal-700">กำลังพูด</span>
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">
                      {isPaused ? 'หยุดพัก' : activeSpeaker === 'USER' ? 'ตั้งใจฟังคุณ' : 'รอรับไม้ต่อ'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Hidden File Input for PDF / Image */}
            <input
              ref={docFileInputRef}
              type="file"
              accept="application/pdf,image/*"
              className="hidden"
              onChange={(e) => void handleSharedDocSelected(e.target.files?.[0])}
            />

            {/* Optional Shared Document / Image Compact Strip inside Live Stage */}
            {sharedDoc && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={sharedDoc.kind === 'pdf' ? sharedDoc.currentPageDataUrl : sharedDoc.dataUrl}
                    alt="เอกสารที่แชร์"
                    className="w-11 h-11 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800 truncate">{sharedDoc.fileName}</div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      {sharedDoc.kind === 'pdf'
                        ? `PDF · หน้า ${sharedDoc.currentPage}/${sharedDoc.numPages} (AI ทั้ง 2 ตัวเห็นหน้านี้)`
                        : 'รูปภาพที่แชร์ (AI ทั้ง 2 ตัวเห็นภาพนี้)'}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {sharedDoc.kind === 'pdf' && sharedDoc.numPages > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={sharedDoc.currentPage <= 1}
                        onClick={() => void handleChangeSharedPdfPage(sharedDoc.currentPage - 1)}
                        className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={sharedDoc.currentPage >= sharedDoc.numPages}
                        onClick={() => void handleChangeSharedPdfPage(sharedDoc.currentPage + 1)}
                        className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setSharedDoc(null)}
                    className="p-1 rounded-lg text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="ปิดเอกสาร"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Live Mic Gate Status Bar (Mic ON = Both AIs 100% silent & listening) OR Quick Text Join */}
            {isMicOn ? (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Mic className="w-4 h-4 text-amber-700 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-amber-900">
                      ไมค์เปิดอยู่ · AI ทั้ง 2 คนหยุดพูดและกำลังตั้งใจฟังคุณ (พูดจบแล้วกดปิดไมค์เพื่อให้ AI ตอบ)
                    </div>
                    <div className="mt-1.5 h-1.5 w-full bg-amber-200/80 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-600 transition-transform origin-left"
                        style={{ transform: `scaleX(${Math.max(0.06, micLevel / 100)})` }}
                      />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={turnMicOff}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  ปิดไมค์ · ให้ AI ตอบ
                </button>
              </div>
            ) : (
              <form onSubmit={handleSendTextJoin} className="flex items-center gap-2">
                <input
                  type="text"
                  value={textJoinInput}
                  onChange={(e) => setTextJoinInput(e.target.value)}
                  placeholder="กดเปิดไมค์ด้านล่างเพื่อพูดแทรก (AI จะหยุดฟังทันที) หรือพิมพ์ข้อความร่วมวงตรงนี้..."
                  className="flex-1 px-3.5 py-2 text-xs rounded-xl bg-slate-50 border border-slate-200 focus:outline-none focus:border-indigo-400 text-slate-800"
                />
                <button
                  type="submit"
                  disabled={!textJoinInput.trim() || isConnecting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>ส่งเข้าวง</span>
                </button>
              </form>
            )}
          </div>

          {/* Bottom Transport Controls — Strict Mic Gate Toggle (Default OFF) */}
          <div id="tutorial-duo-live-controls" className="bg-white border border-slate-200 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isConnecting}
                onClick={toggleMic}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isMicOn
                    ? 'bg-amber-600 hover:bg-amber-700 text-white'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                }`}
                title={
                  isMicOn
                    ? 'AI ทั้ง 2 ตัวกำลังตั้งใจฟังคุณ พูดจบแล้วกดเพื่อปิดไมค์ให้ AI ตอบกลับ'
                    : 'ไมค์ปิดอยู่ (ค่าเริ่มต้น) กดเพื่อเปิดไมค์พูดแทรก — AI จะหยุดฟังทันที'
                }
              >
                {isMicOn ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{isMicOn ? 'ปิดไมค์ · ให้ AI ตอบ' : 'เปิดไมค์พูดแทรก'}</span>
              </button>

              <button
                type="button"
                disabled={isConnecting}
                onClick={() => togglePause()}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isPaused
                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                }`}
              >
                {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                <span>{isPaused ? 'เล่นต่อ' : 'หยุดพัก'}</span>
              </button>

              <button
                type="button"
                disabled={isConnecting || isLoadingDoc}
                onClick={() => docFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isLoadingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                <span>{sharedDoc ? 'เปลี่ยน PDF/รูป' : 'แนบ PDF/รูป'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowThaiSubtitle((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showThaiSubtitle
                    ? 'bg-white border-slate-300 text-slate-800'
                    : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <span>แปลไทย: {showThaiSubtitle ? 'เปิด' : 'ปิด'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => teardownSession(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>จบและสรุปบทเรียน</span>
            </button>
          </div>
        </div>

        {/* RIGHT ZONE (~45%): Live Bilingual Clickable Subtitles + Secret Director Bar */}
        <div className="lg:w-[45%] flex flex-col bg-white border border-slate-200 rounded-2xl min-h-[340px] max-h-[640px] lg:max-h-none overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div>
              <div className="text-sm font-bold text-slate-900">ซับไตเติลสด 2 ภาษา</div>
              <div className="text-[11px] text-slate-500">กดจิ้มคำศัพท์ใดก็ได้เพื่อดูคำแปลและบันทึกทันที</div>
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoPauseOnWordTap}
                onChange={(e) => setAutoPauseOnWordTap(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>หยุดอัตโนมัติเมื่อจิ้มศัพท์</span>
            </label>
          </div>

          {/* Inline Word Translation Popover */}
          {wordPopover && (
            <div className="mx-3 mt-3 p-3.5 rounded-xl bg-slate-50 border border-indigo-200 flex items-start justify-between gap-3 shrink-0">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-base font-bold text-slate-900">{wordPopover.word}</span>
                  {wordPopover.reading && (
                    <span className="text-xs text-slate-500">{wordPopover.reading}</span>
                  )}
                </div>
                {wordPopover.loading ? (
                  <div className="text-xs text-slate-500 flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>กำลังแปลคำศัพท์...</span>
                  </div>
                ) : (
                  <div className="text-xs font-semibold text-indigo-700">{wordPopover.meaningTh}</div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!wordPopover.loading && wordPopover.meaningTh && (
                  <button
                    type="button"
                    disabled={wordPopover.saved}
                    onClick={() =>
                      void handleSaveWord({
                        word: wordPopover.word,
                        reading: wordPopover.reading,
                        meaningTh: wordPopover.meaningTh || '',
                        contextSentence: wordPopover.contextSentence,
                      })
                    }
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      wordPopover.saved
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    }`}
                  >
                    {wordPopover.saved ? <BookmarkCheck className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                    <span>{wordPopover.saved ? 'บันทึกแล้ว' : 'บันทึกศัพท์'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setWordPopover(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
                  aria-label="ปิดหน้าต่างคำแปล"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Transcript Stream (Strictly isolated scroll box — never snaps outer viewport) */}
          <div className="relative flex-1 min-h-0 flex flex-col">
            <div
              ref={transcriptBoxRef}
              onScroll={handleTranscriptScroll}
              className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3"
            >
              {turns.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 py-10 space-y-2">
                  <Radio className="w-7 h-7 text-slate-300" />
                  <p className="text-xs">รอ AI เริ่มเปิดบทสนทนา... ซับไตเติลสดและคำแปลไทยจะขึ้นตรงนี้ทันที</p>
                </div>
              ) : (
                turns.map((turn) => {
                  const tokens = tokenizeSubtitle(turn.text, scenario.lang);
                  const speakerColor =
                    turn.speaker === 'A'
                      ? 'text-indigo-700'
                      : turn.speaker === 'B'
                      ? 'text-teal-700'
                      : 'text-amber-700';
                  const cardBg =
                    turn.speaker === 'USER'
                      ? 'bg-amber-50/60 border-amber-200/80'
                      : 'bg-slate-50/70 border-slate-200/70';

                  return (
                    <div key={turn.turnId} className={`p-3 rounded-xl border space-y-1.5 ${cardBg}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-xs font-bold ${speakerColor}`}>{turn.speakerName}</span>
                        {!turn.isFinal && (
                          <span className="text-[10px] text-slate-400">กำลังพูด...</span>
                        )}
                      </div>
                      <div className="text-sm text-slate-900 leading-relaxed">
                        {tokens.map((tok, i) =>
                          tok.clickable ? (
                            <button
                              key={i}
                              type="button"
                              onClick={() => void handleWordClick(tok.text, turn.text)}
                              className="inline hover:bg-indigo-100 hover:text-indigo-900 rounded px-0.5 transition-colors cursor-pointer"
                            >
                              {tok.text}
                            </button>
                          ) : (
                            <span key={i}>{tok.text}</span>
                          )
                        )}
                      </div>
                      {showThaiSubtitle && (
                        <div className="text-xs text-slate-600 leading-relaxed pt-1 border-t border-slate-200/60">
                          {turn.textTh ? (
                            turn.textTh
                          ) : turn.isFinal ? (
                            <span className="text-slate-400">กำลังแปลภาษาไทย...</span>
                          ) : (
                            <span className="text-slate-400">รอจบประโยคเพื่อแปลไทย...</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Director Cue Confirmations */}
              {directorLogs.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {directorLogs.slice(-3).map((log) => (
                    <div
                      key={log.id}
                      className="text-[11px] text-indigo-700 bg-indigo-50/80 border border-indigo-200/70 rounded-lg px-2.5 py-1.5"
                    >
                      คำสั่งผู้กำกับ ({log.target === 'BOTH' ? 'ทั้งคู่' : log.target === 'A' ? scenario.speakerA.name : scenario.speakerB.name}): {log.instruction}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {showJumpToLatest && (
              <button
                type="button"
                onClick={scrollTranscriptToLatest}
                className="absolute bottom-3 right-3 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-md transition-colors cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>เลื่อนลงล่าสุด</span>
              </button>
            )}
          </div>

          {/* Secret Director Prompt Bar */}
          <div className="p-3 border-t border-slate-200 bg-slate-50/90 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Wand2 className="w-3.5 h-3.5 text-indigo-600" />
                <span>คำสั่งลับผู้กำกับกลางสาย</span>
              </span>
              <div className="inline-flex items-center gap-1 text-[11px]">
                {(['BOTH', 'A', 'B'] as const).map((tgt) => (
                  <button
                    key={tgt}
                    type="button"
                    onClick={() => setDirectorTarget(tgt)}
                    className={`px-2 py-0.5 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      directorTarget === tgt
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tgt === 'BOTH' ? 'ทั้งคู่' : tgt === 'A' ? `เฉพาะ ${scenario.speakerA.name.split(' ')[0]}` : `เฉพาะ ${scenario.speakerB.name.split(' ')[0]}`}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick 1-click director nudges */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_DIRECTOR_CUES.map((cue) => (
                <button
                  key={cue.label}
                  type="button"
                  disabled={isConnecting}
                  onClick={() => sendDirectorNote(cue.instruction, directorTarget)}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 hover:text-indigo-700 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {cue.label}
                </button>
              ))}
            </div>

            {/* Custom director note input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendDirectorNote(directorInput, directorTarget);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={directorInput}
                onChange={(e) => setDirectorInput(e.target.value)}
                maxLength={280}
                placeholder="กระซิบพล็อตหักมุม เช่น แอบบอกว่าลืมกระเป๋าตังค์ไว้ที่บ้าน..."
                className="flex-1 px-3 py-1.5 text-xs rounded-xl bg-white border border-slate-200 focus:outline-none focus:border-indigo-400 text-slate-800"
              />
              <button
                type="submit"
                disabled={!directorInput.trim() || isConnecting}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                ส่งคำสั่ง
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: DUO STUDIO LOBBY & DIRECTOR SETUP
  // =========================================================================
  return (
    <div className="flex-1 min-h-0 overflow-y-auto pr-1">
      <div className="max-w-5xl mx-auto space-y-5 pb-6">
        {liveError && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 flex flex-wrap items-center gap-2">
              <span>{liveError}</span>
              {liveLockConflict && (
                <button
                  type="button"
                  onClick={() => void handleStartDuoSession(true)}
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                >
                  วางสายเดิมแล้วเริ่ม Duo Studio
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLiveError(null)}
              className="text-rose-500 hover:text-rose-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Top Studio Sub-Mode Switcher + Credit Notice */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900">
              AI Duo Studio — ห้องจำลอง AI 2 ตัวคุยโต้ตอบสด ({activeLang === 'CN' ? 'ภาษาจีน' : 'ภาษาอังกฤษ'})
            </h2>
            <p className="text-xs text-slate-600">
              เลือกให้ AI 2 ตัวคุยกันสดบนหน้าจอเดียว (ฟังแบบ Podcast หรือกดไมค์พูดแทรกร่วมวง 3 คน) หรือตั้งบทบาทเฉพาะเพื่อวาง 2 เครื่องคุยกันเอง
            </p>
          </div>

          <div id="tutorial-duo-device-mode" className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200/80 shrink-0">
            <button
              type="button"
              onClick={() => setStudioMode('single_device')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                studioMode === 'single_device'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>จอเดียว (2 AI สด)</span>
            </button>
            <button
              type="button"
              onClick={() => setStudioMode('dual_device')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                studioMode === 'dual_device'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-4 h-4" />
              <span>วาง 2 เครื่องคุยกันเอง</span>
            </button>
          </div>
        </div>

        {studioMode === 'single_device' ? (
          <div className="space-y-5">
            {/* 100-Scenario Presets Gallery with Search, Categories, Difficulty & Pagination */}
            <div id="tutorial-duo-presets" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    1. เลือกสถานการณ์สำเร็จรูป ({presets.length} สถานการณ์ภาษา{activeLang === 'CN' ? 'จีน' : 'อังกฤษ'})
                  </h3>
                  <p className="text-xs text-slate-500">
                    ค้นหาตามหมวด ระดับภาษา หรือสุ่มสถานการณ์ แล้วปรับแต่งบทพูดด้านล่างต่อได้ทันที
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100">
                  {(['trio', 'podcast'] as DuoInteractionMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setScenario((prev) => ({ ...prev, interactionMode: mode }))}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        scenario.interactionMode === mode
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {mode === 'trio' ? 'ร่วมวงคุย 3 คน (กดเปิดไมค์เมื่ออยากพูด)' : 'ฟังแบบ Podcast (AI คุย 2 คน)'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search + Difficulty + Random Controls */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder={`ค้นหาจาก ${presets.length} สถานการณ์ เช่น คาเฟ่, สัมภาษณ์, เที่ยว, ดีเบต...`}
                    className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-xl bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                  />
                </div>

                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 gap-0.5 shrink-0">
                  {(['ALL', 'A2-B1', 'B1-B2', 'C1'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setDifficultyFilter(lvl)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        difficultyFilter === lvl
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lvl === 'ALL' ? 'ทุกระดับ' : lvl}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const pool = filteredPresets.length > 0 ? filteredPresets : presets;
                    if (pool.length === 0) return;
                    const pick = pool[Math.floor(Math.random() * pool.length)];
                    applyPreset(pick);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 hover:text-indigo-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>สุ่มสถานการณ์</span>
                </button>
              </div>

              {/* Category Filter Bar */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedCategoryId === 'all'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ทั้งหมด ({presets.length})
                </button>
                {DUO_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedCategoryId === cat.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat.labelTh}
                  </button>
                ))}
              </div>

              {paginatedPresets.length === 0 ? (
                <div className="p-8 rounded-2xl bg-white border border-slate-200 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-700">ไม่พบสถานการณ์ที่ตรงกับคำค้นหา</p>
                  <button
                    type="button"
                    onClick={() => {
                      setPresetSearch('');
                      setSelectedCategoryId('all');
                      setDifficultyFilter('ALL');
                    }}
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    ล้างตัวกรองทั้งหมด
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {paginatedPresets.map((preset) => {
                      const active = selectedPresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyPreset(preset)}
                          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                            active
                              ? 'bg-indigo-50/50 border-indigo-400 shadow-xs'
                              : 'bg-white border-slate-200 hover:border-indigo-300'
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="text-[11px] font-medium text-slate-500">
                              {preset.categoryTh} · {preset.difficulty}
                            </div>
                            <div className="text-sm font-bold text-slate-900 leading-snug">
                              {preset.titleTh}
                            </div>
                            <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                              {preset.summaryTh}
                            </p>
                          </div>
                          <div className="text-[11px] font-medium text-indigo-700 pt-1 border-t border-slate-100 truncate">
                            {preset.speakerA.name} ⇄ {preset.speakerB.name}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Pagination Footer */}
                  {totalPresetPages > 1 && (
                    <div className="flex items-center justify-between gap-3 pt-1">
                      <span className="text-xs text-slate-500 tabular-nums">
                        แสดง {paginatedPresets.length} จาก {filteredPresets.length} สถานการณ์ (หน้า {Math.min(presetPage, totalPresetPages)} / {totalPresetPages})
                      </span>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={presetPage <= 1}
                          onClick={() => setPresetPage((p) => Math.max(1, p - 1))}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>ก่อนหน้า</span>
                        </button>
                        <button
                          type="button"
                          disabled={presetPage >= totalPresetPages}
                          onClick={() => setPresetPage((p) => Math.min(totalPresetPages, p + 1))}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                        >
                          <span>ถัดไป</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Saved Custom Presets */}
              {customPresets.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="text-xs font-bold text-slate-700">สูตรบทสนทนาที่คุณบันทึกไว้</div>
                  <div className="flex flex-wrap gap-2">
                    {customPresets.map((cp) => (
                      <div
                        key={cp.id}
                        className={`inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-xl border text-xs ${
                          selectedPresetId === cp.id
                            ? 'bg-indigo-50 border-indigo-400 text-indigo-800'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => applyPreset(cp)}
                          className="font-semibold hover:text-indigo-700 cursor-pointer"
                        >
                          {cp.titleTh}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomPreset(cp.id)}
                          className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="ลบสูตรนี้"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Director Customizer Card */}
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    2. ปรับแต่งบทบาท ตัวละคร และเสียงของ AI ทั้ง 2 ตัว
                  </h3>
                  <p className="text-xs text-slate-500">
                    พิมพ์เป็นภาษาไทย อังกฤษ หรือจีนได้เลย AI จะสวมบทพูดภาษาเป้าหมาย ({activeLang}) ให้อัตโนมัติ
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-slate-500">ระดับภาษา:</span>
                  {(['A2-B1', 'B1-B2', 'C1'] as DuoDifficulty[]).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setScenario((prev) => ({ ...prev, difficulty: lvl }))}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        scenario.difficulty === lvl
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional PDF / Image Attachment for AI Speakers to Discuss */}
              <div id="tutorial-duo-doc-upload" className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200 space-y-2.5">
                <input
                  ref={docFileInputRef}
                  type="file"
                  accept="application/pdf,image/*"
                  className="hidden"
                  onChange={(e) => void handleSharedDocSelected(e.target.files?.[0])}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-slate-800">
                        แนบเอกสาร PDF หรือรูปภาพให้ AI ทั้ง 2 ตัวคุยถกเถียง/ช่วยกันอธิบาย (ไม่บังคับ)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        รองรับ PDF ไม่จำกัดหน้า หรือรูปภาพ (อัปโหลดเพิ่มกลางสายก็ได้เช่นกัน)
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isLoadingDoc}
                    onClick={() => docFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 hover:border-indigo-300 text-indigo-700 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isLoadingDoc ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="w-3.5 h-3.5" />
                    )}
                    <span>{sharedDoc ? 'เปลี่ยนไฟล์' : 'อัปโหลด PDF / รูปภาพ'}</span>
                  </button>
                </div>
                {docError && <div className="text-xs text-rose-600">{docError}</div>}
                {sharedDoc && (
                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-white border border-indigo-200">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={sharedDoc.kind === 'pdf' ? sharedDoc.currentPageDataUrl : sharedDoc.dataUrl}
                        alt="เอกสารแนบ"
                        className="w-10 h-12 object-cover rounded border border-slate-200 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">{sharedDoc.fileName}</div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {sharedDoc.kind === 'pdf'
                            ? `PDF ${sharedDoc.numPages} หน้า · พร้อมส่งให้ AI ทั้ง 2 ตัว`
                            : 'รูปภาพ · พร้อมส่งให้ AI ทั้ง 2 ตัว'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSharedDoc(null)}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="ลบไฟล์"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Topic & Opening Context */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700">หัวข้อหรือปมการสนทนา</label>
                  <input
                    type="text"
                    value={scenario.topic}
                    onChange={(e) => setScenario((prev) => ({ ...prev, topic: e.target.value }))}
                    className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                    placeholder="เช่น ถกเถียงเรื่องแผนเที่ยวญี่ปุ่น หรือ เม้าท์เรื่องงานที่คาเฟ่"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700">บริบทเปิดฉาก (ไม่บังคับ)</label>
                  <input
                    type="text"
                    value={scenario.openingContext}
                    onChange={(e) => setScenario((prev) => ({ ...prev, openingContext: e.target.value }))}
                    className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                    placeholder="เช่น ทั้งคู่เพิ่งนั่งลงที่ร้านกาแฟแล้วฝ่าย A สังเกตว่า B ดูเหนื่อยมาก"
                  />
                </div>
              </div>

              {/* Speaker A & Speaker B Side-by-Side */}
              <div id="tutorial-duo-speakers" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Speaker A */}
                <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-indigo-700">AI ตัวที่ 1 (ผู้เปิดบทสนทนา · Speaker A)</span>
                    <span className="text-[11px] text-slate-500">เสียง {scenario.speakerA.voiceName}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-600">ชื่อ</label>
                      <input
                        type="text"
                        value={scenario.speakerA.name}
                        onChange={(e) =>
                          setScenario((prev) => ({
                            ...prev,
                            speakerA: { ...prev.speakerA, name: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-600">บทบาท</label>
                      <input
                        type="text"
                        value={scenario.speakerA.role}
                        onChange={(e) =>
                          setScenario((prev) => ({
                            ...prev,
                            speakerA: { ...prev.speakerA, role: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">บุคลิกและสไตล์การพูด</label>
                    <input
                      type="text"
                      value={scenario.speakerA.personality}
                      onChange={(e) =>
                        setScenario((prev) => ({
                          ...prev,
                          speakerA: { ...prev.speakerA, personality: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">เลือกเสียงพากย์</label>
                    <select
                      value={scenario.speakerA.voiceName}
                      onChange={(e) => {
                        const nextVoice = e.target.value as DuoVoiceName;
                        setScenario((prev) => ({
                          ...prev,
                          speakerA: { ...prev.speakerA, voiceName: nextVoice },
                          speakerB:
                            prev.speakerB.voiceName === nextVoice
                              ? { ...prev.speakerB, voiceName: pickAlternateVoice(nextVoice) }
                              : prev.speakerB,
                        }));
                      }}
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                    >
                      {DUO_VOICE_OPTIONS.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.labelTh}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Speaker B */}
                <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-teal-700">AI ตัวที่ 2 (คู่สนทนา · Speaker B)</span>
                    <span className="text-[11px] text-slate-500">เสียง {scenario.speakerB.voiceName}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-600">ชื่อ</label>
                      <input
                        type="text"
                        value={scenario.speakerB.name}
                        onChange={(e) =>
                          setScenario((prev) => ({
                            ...prev,
                            speakerB: { ...prev.speakerB, name: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-teal-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-600">บทบาท</label>
                      <input
                        type="text"
                        value={scenario.speakerB.role}
                        onChange={(e) =>
                          setScenario((prev) => ({
                            ...prev,
                            speakerB: { ...prev.speakerB, role: e.target.value },
                          }))
                        }
                        className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-teal-400"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">บุคลิกและสไตล์การพูด</label>
                    <input
                      type="text"
                      value={scenario.speakerB.personality}
                      onChange={(e) =>
                        setScenario((prev) => ({
                          ...prev,
                          speakerB: { ...prev.speakerB, personality: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-teal-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">เลือกเสียงพากย์ (ไม่ซ้ำกับ A)</label>
                    <select
                      value={scenario.speakerB.voiceName}
                      onChange={(e) => {
                        const nextVoice = e.target.value as DuoVoiceName;
                        setScenario((prev) => ({
                          ...prev,
                          speakerB: { ...prev.speakerB, voiceName: nextVoice },
                          speakerA:
                            prev.speakerA.voiceName === nextVoice
                              ? { ...prev.speakerA, voiceName: pickAlternateVoice(nextVoice) }
                              : prev.speakerA,
                        }));
                      }}
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-teal-400"
                    >
                      {DUO_VOICE_OPTIONS.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.labelTh}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Footer Action & Credit Info */}
              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  {isByokActive ? (
                    <span className="font-semibold text-emerald-700">
                      โหมด BYOK เปิดอยู่ — {byokCallRateLabel} · {byokUploadRateLabel} (กดหยุดพักไม่หักเพิ่ม)
                    </span>
                  ) : (
                    <span>
                      สำหรับผู้ที่ไม่ได้เชื่อมต่อ BYOK: คิด{' '}
                      <strong className="text-slate-900 tabular-nums">2 เครดิต / 30 วิ</strong> (2 สายเสียงสด · กดหยุดพักไม่หักเพิ่ม · ปิดสายอัตโนมัติอย่างเป็นธรรมชาติใน 10 นาที หรือคุยต่อได้ไม่จำกัดเมื่อเปิดไมค์)
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleSaveCurrentCustomPreset}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>บันทึกเป็นสูตรของฉัน</span>
                  </button>
                  <button
                    id="tutorial-duo-start-btn"
                    type="button"
                    onClick={() => void handleStartDuoSession()}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>เริ่มเปิดวงสนทนาสด (AI 2 ตัว)</span>
                  </button>
                </div>
              </div>

              {savedPresetToast && (
                <div className="text-xs font-semibold text-emerald-700">{savedPresetToast}</div>
              )}
            </div>
          </div>
        ) : (
          /* DUAL-DEVICE MODE (iPad + Phone Side-by-Side like viral clips) */
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-slate-900">
                โหมดตั้งบทบาทเฉพาะสำหรับวาง 2 เครื่องคุยกันเอง (เช่น iPad + มือถือ)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                ตั้งบทบาทให้เครื่องที่ 1 เป็นฝ่าย A (เริ่มพูดเปิดก่อน) แล้วกดคัดลอกรหัสไปวางในเครื่องที่ 2 ระบบจะสลับเป็นฝ่าย B (รอฟังแล้วโต้ตอบ) พร้อมเสียงไม่ซ้ำกันให้ทันที จากนั้นวางลำโพงสองเครื่องใกล้กันแล้วกดเริ่มสายได้เลย
              </p>
            </div>

            {/* Paste Partner Code Box */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="text-xs font-bold text-slate-800">มีรหัสจากเครื่องที่ 1 แล้ว? วางตรงนี้เพื่อสลับเป็นคู่สนทนาทันที</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={pasteCodeInput}
                  onChange={(e) => setPasteCodeInput(e.target.value)}
                  placeholder="วางรหัส DUO2:... ที่คัดลอกมาจากอีกเครื่อง"
                  className="flex-1 min-w-[200px] px-3 py-2 text-xs rounded-xl bg-white border border-slate-200 focus:outline-none focus:border-indigo-400 font-mono"
                />
                <button
                  type="button"
                  onClick={handleImportPartnerCode}
                  disabled={!pasteCodeInput.trim()}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  โหลดบทคู่สนทนา
                </button>
              </div>
              {pasteCodeStatus && (
                <div className="text-xs font-medium text-indigo-700">{pasteCodeStatus}</div>
              )}
            </div>

            {/* Device Side & Starter Toggle */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() =>
                  setDualDeviceConfig((prev) => ({
                    ...prev,
                    deviceSide: 'A',
                    speakFirst: true,
                    selfVoice: 'Kore',
                  }))
                }
                className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                  dualDeviceConfig.deviceSide === 'A'
                    ? 'bg-indigo-50/70 border-indigo-400'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="text-sm font-bold text-slate-900">เครื่องนี้เป็นฝ่าย A (เริ่มพูดเปิดก่อน)</div>
                <div className="text-xs text-slate-600 mt-0.5">
                  เมื่อเชื่อมต่อสายเสร็จ AI เครื่องนี้จะทักทายและเปิดบทสนทนาก่อนทันที
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDualDeviceConfig((prev) => ({
                    ...prev,
                    deviceSide: 'B',
                    speakFirst: false,
                    selfVoice: 'Puck',
                  }))
                }
                className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                  dualDeviceConfig.deviceSide === 'B'
                    ? 'bg-teal-50/70 border-teal-400'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="text-sm font-bold text-slate-900">เครื่องนี้เป็นฝ่าย B (รอฟังอีกเครื่องก่อน)</div>
                <div className="text-xs text-slate-600 mt-0.5">
                  AI เครื่องนี้จะเงียบรอฟังเสียงจากเครื่อง A แล้วโต้ตอบกลับอย่างเป็นธรรมชาติ
                </div>
              </button>
            </div>

            {/* Persona Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">ชื่อ AI บนเครื่องนี้</label>
                <input
                  type="text"
                  value={dualDeviceConfig.selfName}
                  onChange={(e) => setDualDeviceConfig((prev) => ({ ...prev, selfName: e.target.value }))}
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">บทบาทของเครื่องนี้</label>
                <input
                  type="text"
                  value={dualDeviceConfig.selfRole}
                  onChange={(e) => setDualDeviceConfig((prev) => ({ ...prev, selfRole: e.target.value }))}
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">ชื่อคู่สนทนาบนอีกเครื่อง</label>
                <input
                  type="text"
                  value={dualDeviceConfig.partnerName}
                  onChange={(e) => setDualDeviceConfig((prev) => ({ ...prev, partnerName: e.target.value }))}
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">เสียงของ AI เครื่องนี้</label>
                <select
                  value={dualDeviceConfig.selfVoice}
                  onChange={(e) =>
                    setDualDeviceConfig((prev) => ({ ...prev, selfVoice: e.target.value as DuoVoiceName }))
                  }
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                >
                  {DUO_VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.labelTh}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-semibold text-slate-700">บุคลิกและหัวข้อที่ให้คุยกัน</label>
                <input
                  type="text"
                  value={dualDeviceConfig.topic}
                  onChange={(e) => setDualDeviceConfig((prev) => ({ ...prev, topic: e.target.value }))}
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                />
              </div>
              {dualDeviceConfig.speakFirst && (
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-xs font-semibold text-slate-700">ประโยคเปิดฉากแรก (สำหรับฝ่าย A)</label>
                  <input
                    type="text"
                    value={dualDeviceConfig.openingLine}
                    onChange={(e) =>
                      setDualDeviceConfig((prev) => ({ ...prev, openingLine: e.target.value }))
                    }
                    className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
                  />
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                {isByokActive
                  ? `โหมด BYOK: ${byokCallRateLabel} (แนะนำให้กดเริ่มเครื่อง B ก่อน แล้วค่อยกดเริ่มเครื่อง A)`
                  : 'สำหรับผู้ที่ไม่ได้เชื่อมต่อ BYOK: คิดอัตราปกติ 1 เครดิต / 30 วิ (คอลเสียง) · แนะนำเริ่มเครื่อง B ก่อนแล้วค่อยเริ่มเครื่อง A'}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyPartnerCode()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {partnerCodeCopied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                  <span>
                    {partnerCodeCopied
                      ? 'คัดลอกรหัสสำหรับเครื่องที่ 2 แล้ว!'
                      : 'คัดลอกรหัสส่งให้เครื่องที่ 2'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onStartDualDeviceCall({ ...dualDeviceConfig, lang: activeLang })}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>เริ่มสายโหมด 2 เครื่องบนอุปกรณ์นี้</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
