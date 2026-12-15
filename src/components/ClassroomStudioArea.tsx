import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FullscreenSnipButton } from './snip/ScreenSnipTranslator';
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  ImagePlus,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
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
  attachStudySheetToCallHistory,
  saveCallHistoryEntry,
} from '../services/callHistoryService';
import type { CallHistoryStudySheet } from '../types/callHistory';
import { DUO_VOICE_OPTIONS, type DuoVoiceName } from '../data/duoScenarios';
import {
  acquireLiveSessionLock,
  releaseLiveSessionLock,
  forceStopActiveLiveSession,
  subscribeLiveSessionLock,
  type ActiveLiveSessionInfo,
} from '../utils/liveSessionLock';
import {
  CLASSROOM_ROLE_PRESETS,
  type ClassroomConfig,
  type ClassroomDepthLevel,
  type ClassroomRoleKey,
  type ClassroomSummaryResult,
  type ClassroomTeachLang,
  type ClassroomTeacherProfile,
  type ClassroomTeacherSlotId,
  type ClassroomTranscriptItem,
  type LectureMemoryState,
  createDefaultTeachers,
  getRolePresetByKey,
  pickDistinctClassroomVoice,
} from '../data/classroomConfig';
import {
  type UploadedStudyMaterial,
  extractAndRenderPdfPage,
  loadImageStudyMaterial,
  loadPdfStudyMaterial,
  savePdfPageBookmark,
} from '../utils/documentUploadHelper';

interface ClassroomStudioAreaProps {
  isByokActive: boolean;
  onOpenLoginModal: () => void;
  onOpenUpgradeModal: () => void;
  onLiveStateChange?: (isLive: boolean) => void;
}

const QUICK_TEACHING_CUES = [
  {
    label: 'อธิบายช้าลงหน่อย',
    instruction: 'Slow down slightly and explain step-by-step in simpler words.',
  },
  {
    label: 'ขอยกตัวอย่างจริง',
    instruction: 'Give a concrete, memorable real-world example or analogy for this concept.',
  },
  {
    label: 'สรุปคีย์เวิร์ดสำคัญ',
    instruction: 'Highlight the 2-3 most important exam keywords or formulas from this section.',
  },
  {
    label: 'ตั้งคำถามทดสอบฉัน',
    instruction: 'Ask the student one quick comprehension question to test understanding.',
  },
];

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getTeacherInitials(name: string): string {
  const clean = name.replace(/อ\.\s*/g, '').replace(/\s*\(.*?\)\s*/g, '').trim();
  if (!clean) return 'AI';
  return clean.slice(0, 2).toUpperCase();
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

const TEACHER_THEME: Record<
  ClassroomTeacherSlotId,
  { accentText: string; activeBg: string; ring: string; grad: string }
> = {
  T1: {
    accentText: 'text-indigo-700',
    activeBg: 'bg-indigo-50/70 border-indigo-400 shadow-sm',
    ring: 'ring-indigo-200',
    grad: 'linear-gradient(135deg,#4338ca,#6366f1)',
  },
  T2: {
    accentText: 'text-teal-700',
    activeBg: 'bg-teal-50/70 border-teal-400 shadow-sm',
    ring: 'ring-teal-200',
    grad: 'linear-gradient(135deg,#0f766e,#14b8a6)',
  },
  T3: {
    accentText: 'text-violet-700',
    activeBg: 'bg-violet-50/70 border-violet-400 shadow-sm',
    ring: 'ring-violet-200',
    grad: 'linear-gradient(135deg,#6d28d9,#8b5cf6)',
  },
};

export const ClassroomStudioArea: React.FC<ClassroomStudioAreaProps> = ({
  isByokActive,
  onOpenLoginModal,
  onOpenUpgradeModal,
  onLiveStateChange,
}) => {
  // ── Setup State ──
  const [teachLang, setTeachLang] = useState<ClassroomTeachLang>('TH');
  const [depthLevel, setDepthLevel] = useState<ClassroomDepthLevel>('standard');
  const [subjectTitle, setSubjectTitle] = useState('');
  const [customGoal, setCustomGoal] = useState('');
  const [pastedNotes, setPastedNotes] = useState('');
  const [teacherCount, setTeacherCount] = useState<1 | 2 | 3>(2);
  const [teachers, setTeachers] = useState<ClassroomTeacherProfile[]>(() => createDefaultTeachers());

  // Uploaded PDF / Image Material (Unlimited PDF pages, on-demand + Auto-Resume Bookmark)
  const [material, setMaterial] = useState<UploadedStudyMaterial | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [slideZoom, setSlideZoom] = useState(100);
  const [pageJumpInput, setPageJumpInput] = useState('1');
  const [resumedPageNotice, setResumedPageNotice] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // ── Live Classroom State ──
  const [isLive, setIsLive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [reconnectingMsg, setReconnectingMsg] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [activeSpeakerId, setActiveSpeakerId] = useState<ClassroomTeacherSlotId | 'STUDENT' | null>(null);

  // 10-Second End-of-Page Interactive Transition Modal (wall-clock driven so it never freezes or resets)
  const [pageModalState, setPageModalState] = useState<{
    currentPage: number;
    totalPages: number;
    isLastPage: boolean;
    countdown: number;
    totalSeconds: number;
    expiresAt: number;
  } | null>(null);

  // Online Classroom Student Mic Gate
  const [isStudentMicOpen, setIsStudentMicOpen] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [questionInput, setQuestionInput] = useState('');

  // Transcript, Split Scroll & Fullscreen Document Mode
  const [rightTab, setRightTab] = useState<'transcript' | 'memory'>('transcript');
  const [transcript, setTranscript] = useState<ClassroomTranscriptItem[]>([]);
  const [showJumpToLatestTranscript, setShowJumpToLatestTranscript] = useState(false);
  const [isDocFullscreen, setIsDocFullscreen] = useState(false);
  const [showFullscreenNavControls, setShowFullscreenNavControls] = useState(true);
  const [memory, setMemory] = useState<LectureMemoryState>({
    currentPage: 1,
    totalPages: 1,
    coveredTopics: [],
    extractedKeywords: [],
    rollingSummary: '',
    lastUtterance: '',
    studentQuestions: [],
    reconnectCount: 0,
  });

  // ── Post-Class Study Sheet State ──
  const [showSummaryView, setShowSummaryView] = useState(false);
  const [summarySnapshot, setSummarySnapshot] = useState<{
    subjectTitle: string;
    teachLang: ClassroomTeachLang;
    teacherCount: 1 | 2 | 3;
    durationSeconds: number;
    transcript: ClassroomTranscriptItem[];
    memory: LectureMemoryState;
  } | null>(null);
  const [aiSummary, setAiSummary] = useState<ClassroomSummaryResult | null>(null);
  const [isLoadingAiSummary, setIsLoadingAiSummary] = useState(false);
  const [aiSummaryError, setAiSummaryError] = useState<string | null>(null);
  const [canRetrySummaryWithCredits, setCanRetrySummaryWithCredits] = useState(false);
  const [revealedAnswers, setRevealedAnswers] = useState<Record<number, boolean>>({});
  const [showFullTranscript, setShowFullTranscript] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  // ── Refs ──
  const wsRef = useRef<WebSocket | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const currentPlayingTurnIdRef = useRef<string | null>(null);
  const activeEpochRef = useRef<number>(0);

  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const inputProcessorRef = useRef<ScriptProcessorNode | null>(null);

  const isPausedRef = useRef(false);
  const isStudentMicOpenRef = useRef(false);
  const isLiveRef = useRef(false);
  const durationRef = useRef(0);
  const transcriptRef = useRef<ClassroomTranscriptItem[]>([]);
  const memoryRef = useRef<LectureMemoryState>(memory);
  const materialRef = useRef<UploadedStudyMaterial | null>(material);
  const pastedNotesRef = useRef<string>(pastedNotes);
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);
  const isTranscriptPinnedRef = useRef<boolean>(true);

  // Unlimited Continuous Call & Study Notebook Auto-Save Refs
  const userEndedCallRef = useRef<boolean>(false);
  const callIdRef = useRef<string>('');
  const materialDocIdRef = useRef<string | null>(null);
  const [userSub, setUserSub] = useState<UserSubscriptionState | null>(null);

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
  const callStartedAtRef = useRef<number>(0);
  const wsOpenedAtRef = useRef<number>(0);
  const reconnectPendingRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const playbackIdleTimerRef = useRef<number | null>(null);
  const pageTeachDebounceTimerRef = useRef<number | null>(null);
  const pageRenderSeqRef = useRef<number>(0);
  const latestDocReqIdRef = useRef<number>(0);
  const suppressTeacherAudioRef = useRef<boolean>(false);
  const pageJumpSubmittedRef = useRef<boolean>(false);
  const wsReconnectAttemptsRef = useRef<number>(0);
  const summaryCallIdRef = useRef<string | null>(null);
  const checkpointRef = useRef<{
    stepIndex: number;
    pageState: 'TEACHING' | 'AWAITING_PAGE_CONFIRM' | 'QA';
    currentPageSummaries: Partial<Record<ClassroomTeacherSlotId, string>>;
  }>({
    stepIndex: 0,
    pageState: 'TEACHING',
    currentPageSummaries: {},
  });
  const connectClassroomSocketRef = useRef<((isResume: boolean) => Promise<void>) | null>(null);
  const pageModalStateRef = useRef<typeof pageModalState>(null);
  const modalActionHandledRef = useRef<boolean>(false);
  const pendingModalActionRef = useRef<
    { type: 'open_mic'; fromModal: boolean } | null
  >(null);
  const handleChangePdfPageRef = useRef<
    ((nextPage: number, teachNow?: boolean, immediate?: boolean) => Promise<void>) | null
  >(null);
  const teardownSessionRef = useRef<((openSummaryIfEligible: boolean) => void) | null>(null);
  const openStudentMicGateRef = useRef<((fromModal?: boolean) => Promise<void>) | null>(null);

  useEffect(() => { onLiveStateChange?.(isLive || isConnecting); }, [isLive, isConnecting, onLiveStateChange]);
  useEffect(() => { isPausedRef.current = isPaused; }, [isPaused]);
  useEffect(() => { isStudentMicOpenRef.current = isStudentMicOpen; }, [isStudentMicOpen]);
  useEffect(() => { isLiveRef.current = isLive; }, [isLive]);
  useEffect(() => { durationRef.current = durationSeconds; }, [durationSeconds]);
  useEffect(() => { transcriptRef.current = transcript; }, [transcript]);
  useEffect(() => { memoryRef.current = memory; }, [memory]);
  useEffect(() => { materialRef.current = material; }, [material]);
  useEffect(() => { pastedNotesRef.current = pastedNotes; }, [pastedNotes]);
  useEffect(() => { pageModalStateRef.current = pageModalState; }, [pageModalState]);

  // Strictly isolated transcript auto-scroll: NEVER uses scrollIntoView (which hijacks outer viewport/document scroll!).
  // Only updates transcriptBoxRef.scrollTop internally when the user hasn't scrolled up inside the transcript box.
  useEffect(() => {
    const box = transcriptBoxRef.current;
    if (!box || rightTab !== 'transcript' || isDocFullscreen) return;
    if (isTranscriptPinnedRef.current) {
      box.scrollTop = box.scrollHeight;
      setShowJumpToLatestTranscript(false);
    } else {
      const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
      if (dist > 64) {
        setShowJumpToLatestTranscript(true);
      }
    }
  }, [transcript, rightTab, isDocFullscreen]);

  const handleTranscriptScroll = useCallback(() => {
    const box = transcriptBoxRef.current;
    if (!box) return;
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    const isNearBottom = dist <= 64;
    isTranscriptPinnedRef.current = isNearBottom;
    setShowJumpToLatestTranscript(!isNearBottom);
  }, []);

  const scrollTranscriptToLatest = useCallback(() => {
    const box = transcriptBoxRef.current;
    if (!box) return;
    isTranscriptPinnedRef.current = true;
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
    setShowJumpToLatestTranscript(false);
  }, []);

  // Lock background page scroll & allow pressing Escape to exit Fullscreen Document Mode cleanly
  useEffect(() => {
    if (!isDocFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsDocFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isDocFullscreen]);

  // Live timer (pauses when paused)
  useEffect(() => {
    if (!isLive || isPaused) return;
    const id = window.setInterval(() => setDurationSeconds((prev) => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [isLive, isPaused]);

  const activeTeachers = teachers.slice(0, teacherCount);

  const stopAllOutputAudio = useCallback(() => {
    if (playbackIdleTimerRef.current) {
      window.clearTimeout(playbackIdleTimerRef.current);
      playbackIdleTimerRef.current = null;
    }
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
      try { inputProcessorRef.current.disconnect(); } catch {}
      inputProcessorRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      try { void inputAudioCtxRef.current.close(); } catch {}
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
      if (pageTeachDebounceTimerRef.current) {
        window.clearTimeout(pageTeachDebounceTimerRef.current);
        pageTeachDebounceTimerRef.current = null;
      }
      suppressTeacherAudioRef.current = false;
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
        try { void outputAudioCtxRef.current.close(); } catch {}
        outputAudioCtxRef.current = null;
      }
      releaseLiveSessionLock('classroom_studio');

      const capturedTranscript = transcriptRef.current.filter((t) => t.text.trim().length > 0);
      const capturedDuration = durationRef.current;
      const capturedMemory = { ...memoryRef.current };
      const effectiveSubjectTitle =
        subjectTitle.trim() || materialRef.current?.fileName || 'บทเรียนห้องเรียนอาจารย์ AI';
      const activeTeacherNames = teachers
        .slice(0, teacherCount)
        .map((t) => t.name)
        .join(', ');

      setIsLive(false);
      setIsConnecting(false);
      setIsPaused(false);
      setIsStudentMicOpen(false);
      isStudentMicOpenRef.current = false;
      pageModalStateRef.current = null;
      pendingModalActionRef.current = null;
      modalActionHandledRef.current = false;
      setPageModalState(null);
      setIsDocFullscreen(false);
      setActiveSpeakerId(null);
      setStatusMessage(null);
      setReconnectingMsg(null);

      // Auto-save full continuous classroom session to Study Notebook (latest 100 calls)
      if (capturedTranscript.length >= 1 || capturedDuration >= 10) {
        const persistedId = callIdRef.current || `call_classroom_${Date.now()}`;
        summaryCallIdRef.current = persistedId;
        void saveCallHistoryEntry({
          id: persistedId,
          mode: 'classroom',
          lang: teachLang,
          title: effectiveSubjectTitle,
          startedAt: callStartedAtRef.current || Date.now() - capturedDuration * 1000,
          endedAt: Date.now(),
          durationSeconds: Math.max(1, capturedDuration),
          participantSummary: `อาจารย์ AI ${teacherCount} คน (${activeTeacherNames})`,
          docFileName: materialRef.current?.fileName,
          coveredTopics: capturedMemory.coveredTopics,
          keywords: capturedMemory.extractedKeywords,
          transcript: capturedTranscript.map((t) => ({
            speaker: t.speakerName,
            roleTag: t.roleTag || undefined,
            text: t.text,
            isUser: t.speakerId === 'STUDENT',
            timestamp: t.timestamp,
          })),
        });
      }

      if (openSummaryIfEligible && capturedTranscript.length >= 1) {
        setSummarySnapshot({
          subjectTitle: effectiveSubjectTitle,
          teachLang,
          teacherCount,
          durationSeconds: capturedDuration,
          transcript: capturedTranscript,
          memory: capturedMemory,
        });
        setAiSummary(null);
        setAiSummaryError(null);
        setRevealedAnswers({});
        setShowFullTranscript(false);
        setShowSummaryView(true);
      }
    },
    [stopAllOutputAudio, stopMicCapture, subjectTitle, teachLang, teacherCount, teachers]
  );

  useEffect(() => {
    return () => {
      teardownSession(false);
    };
  }, [teardownSession]);

  const schedulePcm24kAudio = useCallback(
    (base64Data: string, speakerId: ClassroomTeacherSlotId, turnId: string, epoch?: number) => {
      try {
        // Strict Mic Gate, Page-Switch Fence & Authoritative Server Epoch Lock:
        // Never play stale teacher audio or overlap while student mic is open or user is flipping pages!
        if (isStudentMicOpenRef.current || suppressTeacherAudioRef.current) return;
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
        if (playbackIdleTimerRef.current) {
          window.clearTimeout(playbackIdleTimerRef.current);
          playbackIdleTimerRef.current = null;
        }
        activeSourcesRef.current.add(source);
        setActiveSpeakerId(speakerId);

        source.onended = () => {
          activeSourcesRef.current.delete(source);
          if (activeSourcesRef.current.size !== 0) return;

          if (playbackIdleTimerRef.current) {
            window.clearTimeout(playbackIdleTimerRef.current);
          }
          // 320ms jitter grace window: prevents brief network audio gaps from prematurely cutting off a speaking teacher
          playbackIdleTimerRef.current = window.setTimeout(() => {
            playbackIdleTimerRef.current = null;
            if (
              activeSourcesRef.current.size === 0 &&
              !isPausedRef.current &&
              !isStudentMicOpenRef.current &&
              scheduledEpoch === activeEpochRef.current &&
              wsRef.current &&
              wsRef.current.readyState === WebSocket.OPEN
            ) {
              // ALWAYS send playback_idle FIRST so the server never misses end-of-page modal or next-teacher handoff!
              wsRef.current.send(
                JSON.stringify({
                  type: 'playback_idle',
                  turnId: currentPlayingTurnIdRef.current,
                  epoch: scheduledEpoch,
                })
              );
            }
          }, 320);
        };

        source.start(startAt);
      } catch (err) {
        console.error('[Classroom Audio] Playback error:', err);
      }
    },
    []
  );

  // Fallback proactive WebSocket rotation near 4m30s ONLY when idle and NOT interrupting an active End-of-Page modal!
  useEffect(() => {
    if (!isLive) return;
    const id = window.setInterval(() => {
      if (
        userEndedCallRef.current ||
        reconnectPendingRef.current ||
        isStudentMicOpenRef.current ||
        activeSourcesRef.current.size > 0 ||
        pageModalStateRef.current !== null
      ) {
        return;
      }
      const wsAgeMs = wsOpenedAtRef.current > 0 ? Date.now() - wsOpenedAtRef.current : 0;
      if (wsAgeMs >= 265_000 && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        reconnectPendingRef.current = true;
        setReconnectingMsg('กำลังต่อสายห้องเรียนอัตโนมัติแบบไร้รอยต่อ (คงหน้าสไลด์และความจำเดิม)...');
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.onmessage = null;
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
        window.setTimeout(() => {
          if (!userEndedCallRef.current && connectClassroomSocketRef.current) {
            void connectClassroomSocketRef.current(true);
          }
        }, 250);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [isLive]);

  // ── Upload PDF (Unlimited Pages On-Demand + Auto-Resume Bookmark) or Image ──
  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setFileError(null);
    setResumedPageNotice(null);
    setIsLoadingFile(true);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const isImage = file.type.startsWith('image/');
      if (!isPdf && !isImage) {
        setFileError('รองรับเฉพาะไฟล์ PDF (ไม่จำกัดหน้า) หรือรูปภาพ (JPG, PNG, WebP) ครับ');
        return;
      }

      const loaded = isPdf
        ? await loadPdfStudyMaterial(file, { autoResumeBookmark: true })
        : await loadImageStudyMaterial(file);

      const nextDocId = `cls_doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      materialDocIdRef.current = nextDocId;
      setMaterial(loaded);
      materialRef.current = loaded;
      setPageJumpInput(String(loaded.currentPage));
      setSlideZoom(100);
      setPageModalState(null);
      if (loaded.kind === 'pdf' && loaded.resumedFromSavedPage) {
        setResumedPageNotice(loaded.currentPage);
      }
      if (!subjectTitle.trim()) {
        setSubjectTitle(file.name.replace(/\.[^/.]+$/, '').slice(0, 100));
      }

      // If already live in class, send the current page immediately via doc_page_ready!
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        if (pageTeachDebounceTimerRef.current) {
          window.clearTimeout(pageTeachDebounceTimerRef.current);
          pageTeachDebounceTimerRef.current = null;
        }
        stopAllOutputAudio();
        setActiveSpeakerId(null);
        suppressTeacherAudioRef.current = true;
        latestDocReqIdRef.current += 1;
        const reqId = latestDocReqIdRef.current;
        const combinedText = [
          loaded.kind === 'pdf' ? loaded.extractedText : '',
          pastedNotesRef.current.trim(),
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 18_000);

        wsRef.current.send(
          JSON.stringify({
            type: 'doc_page_ready',
            reqId,
            docId: nextDocId,
            page: loaded.currentPage,
            totalPages: loaded.numPages,
            fileName: loaded.fileName,
            text: combinedText,
            image: loaded.kind === 'pdf' ? loaded.currentPageBase64 : loaded.base64,
            mimeType: 'image/jpeg',
            teachNow: true,
          })
        );
      }
    } catch (err: any) {
      setFileError(err?.message || 'ไม่สามารถโหลดไฟล์ได้ กรุณาลองไฟล์อื่นครับ');
    } finally {
      setIsLoadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleChangePdfPage = useCallback(
    async (nextPage: number, teachNow = true, immediate = false) => {
      const mat = materialRef.current;
      if (!mat || mat.kind !== 'pdf') return;
      const clamped = Math.max(1, Math.min(nextPage, mat.numPages));
      if (clamped === mat.currentPage && !teachNow) {
        setPageJumpInput(String(clamped));
        return;
      }

      pageRenderSeqRef.current += 1;
      const myRenderSeq = pageRenderSeqRef.current;

      // Immediately silence old-page audio while flipping so user never hears stale audio!
      const isLiveSocketOpen = Boolean(wsRef.current && wsRef.current.readyState === WebSocket.OPEN);
      if (teachNow && isLiveSocketOpen) {
        stopAllOutputAudio();
        setActiveSpeakerId(null);
        suppressTeacherAudioRef.current = true;
        if (pageTeachDebounceTimerRef.current) {
          window.clearTimeout(pageTeachDebounceTimerRef.current);
          pageTeachDebounceTimerRef.current = null;
        }
      }

      try {
        setPageModalState(null);
        setResumedPageNotice(null);
        const rendered = await extractAndRenderPdfPage(mat.pdfDoc, clamped);
        // Drop stale out-of-order renders if user already clicked to another page!
        if (myRenderSeq !== pageRenderSeqRef.current) return;

        savePdfPageBookmark(mat.fileName, mat.fileSize, clamped);

        const formattedText = rendered.text
          ? `--- Page ${clamped} of ${mat.numPages} ---\n${rendered.text}`
          : '';
        const updatedMat: UploadedStudyMaterial = {
          ...mat,
          currentPage: clamped,
          currentPageText: rendered.text,
          extractedText: formattedText,
          currentPageDataUrl: rendered.dataUrl,
          currentPageBase64: rendered.base64,
          resumedFromSavedPage: false,
        };
        materialRef.current = updatedMat;
        setMaterial(updatedMat);
        setPageJumpInput(String(clamped));
        setMemory((prev) => ({ ...prev, currentPage: clamped, totalPages: mat.numPages }));
        if (teachNow) {
          // Immediately update resume checkpoint to TEACHING on the new page so any reconnect teaches this page cleanly!
          checkpointRef.current = {
            stepIndex: 0,
            pageState: 'TEACHING',
            currentPageSummaries: {},
          };
        }

        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          const dispatchDocReady = () => {
            pageTeachDebounceTimerRef.current = null;
            if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
            if (myRenderSeq !== pageRenderSeqRef.current) return;
            latestDocReqIdRef.current += 1;
            const reqId = latestDocReqIdRef.current;
            const combinedText = [formattedText, pastedNotesRef.current.trim()]
              .filter(Boolean)
              .join('\n\n')
              .slice(0, 18_000);

            setStatusMessage(`กำลังให้อาจารย์เริ่มสอนหน้า ${clamped}/${mat.numPages}...`);
            wsRef.current.send(
              JSON.stringify({
                type: 'doc_page_ready',
                reqId,
                docId: materialDocIdRef.current || undefined,
                page: clamped,
                totalPages: mat.numPages,
                fileName: mat.fileName,
                text: combinedText,
                image: rendered.base64,
                mimeType: 'image/jpeg',
                teachNow,
              })
            );
          };

          if (immediate || !teachNow) {
            dispatchDocReady();
          } else {
            // Debounce rapid page flips (~600ms): let user flip smoothly, then teach landing page automatically!
            setStatusMessage(`เปลี่ยนเป็นหน้า ${clamped}/${mat.numPages} — หยุดเลื่อนสักครู่เพื่อเริ่มสอนอัตโนมัติ...`);
            pageTeachDebounceTimerRef.current = window.setTimeout(dispatchDocReady, 600);
          }
        } else if (teachNow && isLiveRef.current && !userEndedCallRef.current && !reconnectPendingRef.current) {
          // Socket was momentarily closed while user clicked Next Page -> reconnect immediately and teach this new page!
          setStatusMessage(`กำลังเชื่อมสายและเริ่มสอนหน้า ${clamped}/${mat.numPages}...`);
          void connectClassroomSocketRef.current?.(true);
        }
      } catch (err) {
        console.error('[Classroom PDF] Page render error:', err);
      }
    },
    [stopAllOutputAudio]
  );

  handleChangePdfPageRef.current = handleChangePdfPage;
  teardownSessionRef.current = teardownSession;

  const executeModalAdvance = useCallback(
    (snap: { currentPage: number; totalPages: number; isLastPage: boolean }) => {
      if (modalActionHandledRef.current) return;
      modalActionHandledRef.current = true;
      pageModalStateRef.current = null;
      setPageModalState(null);

      // Auto-unpause if user clicks Next Page / End Class while paused
      if (isPausedRef.current) {
        isPausedRef.current = false;
        setIsPaused(false);
        if (outputAudioCtxRef.current) {
          void outputAudioCtxRef.current.resume().catch(() => {});
        }
      }

      const mat = materialRef.current;
      const canGoNextPdf = Boolean(
        !snap.isLastPage && mat && mat.kind === 'pdf' && snap.currentPage < mat.numPages
      );
      if (!canGoNextPdf) {
        teardownSessionRef.current?.(true);
      } else {
        void handleChangePdfPageRef.current?.(snap.currentPage + 1, true, true);
      }
    },
    []
  );

  const executeModalOpenMic = useCallback(() => {
    if (modalActionHandledRef.current) return;
    modalActionHandledRef.current = true;
    pageModalStateRef.current = null;
    setPageModalState(null);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      void openStudentMicGateRef.current?.(true);
      return;
    }

    // If WebSocket is momentarily reconnecting/closed, queue mic open and trigger immediate reconnect!
    pendingModalActionRef.current = { type: 'open_mic', fromModal: true };
    setStatusMessage('กำลังเชื่อมต่อสายเสียงเพื่อเปิดไมค์ถามอาจารย์...');
    if (!userEndedCallRef.current && !reconnectPendingRef.current) {
      void connectClassroomSocketRef.current?.(true);
    }
  }, []);

  // Rock-solid wall-clock 250ms ticker for the End-of-Page Interactive Transition Modal
  // Immune to dependency churn, stale closures, or getting stuck at 10s!
  const isPageModalOpen = pageModalState !== null;
  useEffect(() => {
    if (!isPageModalOpen) return;
    let lastTick = Date.now();
    const intervalId = window.setInterval(() => {
      const now = Date.now();
      const deltaMs = Math.max(0, now - lastTick);
      lastTick = now;

      const cur = pageModalStateRef.current;
      if (!cur) return;

      // While paused or student mic is open, keep remaining time preserved cleanly instead of silently freezing forever
      if (isPausedRef.current || isStudentMicOpenRef.current) {
        const shifted = { ...cur, expiresAt: cur.expiresAt + deltaMs };
        pageModalStateRef.current = shifted;
        return;
      }

      const remainingSec = Math.max(0, Math.ceil((cur.expiresAt - now) / 1000));
      if (remainingSec <= 0) {
        window.clearInterval(intervalId);
        executeModalAdvance(cur);
        return;
      }
      if (remainingSec !== cur.countdown) {
        const nextState = { ...cur, countdown: remainingSec };
        pageModalStateRef.current = nextState;
        setPageModalState(nextState);
      }
    }, 250);
    return () => window.clearInterval(intervalId);
  }, [isPageModalOpen, executeModalAdvance]);

  // ── Teacher Setup Helpers ──
  const updateTeacher = (
    slotId: ClassroomTeacherSlotId,
    patch: Partial<ClassroomTeacherProfile>
  ) => {
    setTeachers((prev) =>
      prev.map((t) => {
        if (t.id !== slotId) return t;
        return { ...t, ...patch };
      })
    );
  };

  const handleTeacherRoleChange = (slotId: ClassroomTeacherSlotId, roleKey: ClassroomRoleKey) => {
    const preset = getRolePresetByKey(roleKey);
    updateTeacher(slotId, {
      roleKey,
      roleLabelTh: preset.shortTagTh,
      roleInstruction: preset.defaultInstruction,
    });
  };

  const handleTeacherVoiceChange = (slotId: ClassroomTeacherSlotId, nextVoice: DuoVoiceName) => {
    setTeachers((prev) => {
      const next = prev.map((t) => ({ ...t }));
      const target = next.find((t) => t.id === slotId);
      if (!target) return prev;
      const oldVoice = target.voiceName;
      const conflict = next.find((t) => t.id !== slotId && t.voiceName === nextVoice);
      target.voiceName = nextVoice;
      if (conflict) {
        conflict.voiceName = oldVoice !== nextVoice ? oldVoice : pickDistinctClassroomVoice([nextVoice]);
      }
      return next;
    });
  };

  const [liveLockConflict, setLiveLockConflict] = useState<ActiveLiveSessionInfo | null>(null);

  useEffect(() => {
    return subscribeLiveSessionLock((session) => {
      if (session && session.owner !== 'classroom_studio') {
        setLiveLockConflict(session);
      } else {
        setLiveLockConflict(null);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      releaseLiveSessionLock('classroom_studio');
    };
  }, []);

  // ── Start Live Classroom Session ──
  const handleStartClassroom = async (forceSwitch = false) => {
    if (!auth.currentUser) {
      onOpenLoginModal();
      return;
    }

    if (forceSwitch) {
      forceStopActiveLiveSession();
    }

    const effectiveTitle =
      subjectTitle.trim() ||
      material?.fileName?.replace(/\.[^/.]+$/, '') ||
      (pastedNotes.trim() ? pastedNotes.trim().slice(0, 60) : '');

    if (!effectiveTitle && !material && !pastedNotes.trim()) {
      setLiveError('กรุณาอัปโหลดไฟล์ PDF/รูปภาพ หรือพิมพ์ชื่อวิชา/เนื้อหาที่อยากให้อาจารย์สอนก่อนเริ่มครับ');
      return;
    }

    const lock = acquireLiveSessionLock('classroom_studio', () => {
      teardownSession(false);
    });
    if (!lock.ok) {
      setLiveError(
        `ไม่สามารถเริ่มห้องเรียน AI ได้ เพราะกำลังใช้งาน "${lock.active.labelTh}" อยู่ กรุณาวางสายที่ค้างอยู่ก่อนครับ`
      );
      return;
    }

    userEndedCallRef.current = false;
    reconnectPendingRef.current = false;
    wsReconnectAttemptsRef.current = 0;
    callIdRef.current = `call_classroom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    callStartedAtRef.current = Date.now();
    summaryCallIdRef.current = null;
    checkpointRef.current = { stepIndex: 0, pageState: 'TEACHING', currentPageSummaries: {} };

    setLiveError(null);
    setShowSummaryView(false);
    setTranscript([]);
    setDurationSeconds(0);
    setIsPaused(false);
    setIsStudentMicOpen(false);
    isStudentMicOpenRef.current = false;
    pageModalStateRef.current = null;
    pendingModalActionRef.current = null;
    modalActionHandledRef.current = false;
    setPageModalState(null);
    activeEpochRef.current = 0;
    setActiveSpeakerId(null);
    setReconnectingMsg(null);
    setIsConnecting(true);
    setStatusMessage(`กำลังเชิญอาจารย์ AI ${teacherCount} ท่านเข้าห้องเรียน...`);

    const initialTotalPages = material ? material.numPages : 1;
    const initialCurrentPage = material ? material.currentPage : 1;
    setMemory({
      currentPage: initialCurrentPage,
      totalPages: initialTotalPages,
      coveredTopics: [],
      extractedKeywords: [],
      rollingSummary: '',
      lastUtterance: '',
      studentQuestions: [],
      reconnectCount: 0,
    });

    await connectClassroomSocket(false);
  };

  // ── Seamless Socket Connector (Initial Start & Unlimited Auto-Resume Handover) ──
  const connectClassroomSocket = async (isResume: boolean) => {
    if (userEndedCallRef.current) return;
    if (!auth.currentUser) {
      onOpenLoginModal();
      teardownSession(false);
      return;
    }

    const activeMat = materialRef.current;
    const effectiveTitle =
      subjectTitle.trim() ||
      activeMat?.fileName?.replace(/\.[^/.]+$/, '') ||
      (pastedNotesRef.current.trim() ? pastedNotesRef.current.trim().slice(0, 60) : 'บทเรียนส่วนตัว');

    try {
      if (!outputAudioCtxRef.current) {
        outputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
          sampleRate: 24000,
        });
      }
      if (outputAudioCtxRef.current.state === 'suspended') {
        await outputAudioCtxRef.current.resume().catch(() => {});
      }
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;

      const idToken = await auth.currentUser.getIdToken();
      const activeByokKey = hasActiveByokKey() ? getStoredByokKey() : null;

      const config: ClassroomConfig = {
        teachLang,
        depthLevel,
        subjectTitle: effectiveTitle || 'บทเรียนส่วนตัว',
        customGoal: customGoal.trim(),
        teacherCount,
        teachers: teachers.slice(0, teacherCount),
      };

      const docContext = [
        activeMat?.kind === 'pdf' ? activeMat.extractedText : '',
        pastedNotesRef.current.trim(),
      ]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 32_000);

      const currentPage = activeMat ? activeMat.currentPage : memoryRef.current.currentPage || 1;
      const totalPages = activeMat ? activeMat.numPages : memoryRef.current.totalPages || 1;

      const docImage = activeMat
        ? {
            data: activeMat.kind === 'pdf' ? activeMat.currentPageBase64 : activeMat.base64,
            mimeType: 'image/jpeg',
            page: currentPage,
            totalPages,
          }
        : undefined;

      // Cleanly detach any previous socket before opening a new one
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.onmessage = null;
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${wsProtocol}//${window.location.host}/live-classroom`);
      wsRef.current = socket;
      // Release reconnectPending lock once a new socket attempt is actively created so a pre-ready drop can retry cleanly!
      reconnectPendingRef.current = false;

      const scheduleSeamlessReconnect = (reasonMsg: string) => {
        if (userEndedCallRef.current || reconnectPendingRef.current) return;
        reconnectPendingRef.current = true;
        wsReconnectAttemptsRef.current += 1;
        if (pageTeachDebounceTimerRef.current) {
          window.clearTimeout(pageTeachDebounceTimerRef.current);
          pageTeachDebounceTimerRef.current = null;
        }
        suppressTeacherAudioRef.current = false;
        if (isStudentMicOpenRef.current) {
          stopMicCapture();
          isStudentMicOpenRef.current = false;
          setIsStudentMicOpen(false);
        }
        stopAllOutputAudio();
        const delayMs = Math.min(800 + wsReconnectAttemptsRef.current * 600, 3500);
        setReconnectingMsg(reasonMsg);
        if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          if (!userEndedCallRef.current) {
            void connectClassroomSocket(true);
          }
        }, delayMs);
      };

      socket.onopen = () => {
        if (wsRef.current !== socket) return;
        wsOpenedAtRef.current = Date.now();
        wsReconnectAttemptsRef.current = 0;
        const authPayload: Record<string, any> = {
          type: 'auth',
          idToken,
          byokKey: activeByokKey || undefined,
          callId: callIdRef.current,
          config,
          docId: activeMat ? materialDocIdRef.current || undefined : undefined,
          docContext,
          docFileName: activeMat?.fileName || '',
          docImage,
          currentPage,
          totalPages,
        };
        if (isResume) {
          authPayload.resumeCheckpoint = {
            isResume: true,
            stepIndex: checkpointRef.current.stepIndex,
            pageState: checkpointRef.current.pageState,
            memory: memoryRef.current,
            recentTurns: transcriptRef.current
              .filter((t) => t.text.trim().length > 0)
              .slice(-24)
              .map((t) => ({ speaker: t.speakerName, text: t.text })),
            currentPageSummaries: checkpointRef.current.currentPageSummaries,
          };
        }
        socket.send(JSON.stringify(authPayload));
      };

      socket.onmessage = (event) => {
        if (wsRef.current !== socket) return;
        try {
          const msg = JSON.parse(event.data);

          if (msg.type === 'subscription_update' && msg.subscription) {
            applyServerSubscriptionSnapshot(msg.subscription);
            return;
          }

          if (msg.type === 'status' && msg.message) {
            setStatusMessage(msg.message);
            setReconnectingMsg(null);
            return;
          }

          if (msg.type === 'reconnecting_teacher' && msg.message) {
            setReconnectingMsg(msg.message);
            return;
          }

          if (msg.type === 'checkpoint_sync') {
            checkpointRef.current = {
              stepIndex: Math.max(0, Math.min(2, Number(msg.stepIndex) || 0)),
              pageState:
                msg.pageState === 'AWAITING_PAGE_CONFIRM' || msg.pageState === 'QA'
                  ? msg.pageState
                  : 'TEACHING',
              currentPageSummaries:
                msg.currentPageSummaries && typeof msg.currentPageSummaries === 'object'
                  ? msg.currentPageSummaries
                  : checkpointRef.current.currentPageSummaries,
            };
            return;
          }

          if (msg.type === 'memory_update' && msg.memory) {
            setMemory(msg.memory as LectureMemoryState);
            return;
          }

          if (msg.type === 'ready') {
            reconnectPendingRef.current = false;
            wsReconnectAttemptsRef.current = 0;
            activeEpochRef.current = 0;
            suppressTeacherAudioRef.current = false;
            setIsConnecting(false);
            setIsLive(true);
            setStatusMessage(null);
            setReconnectingMsg(null);
            if (msg.memory) setMemory(msg.memory as LectureMemoryState);
            if (pendingModalActionRef.current?.type === 'open_mic') {
              const act = pendingModalActionRef.current;
              pendingModalActionRef.current = null;
              window.setTimeout(() => {
                void openStudentMicGateRef.current?.(act.fromModal);
              }, 80);
            }
            return;
          }

          if (msg.type === 'doc_ack') {
            if (typeof msg.epoch === 'number') {
              activeEpochRef.current = Math.max(activeEpochRef.current, msg.epoch);
            }
            // Only lift audio suppression if this ack matches our latest page request and no new debounce is pending!
            if (
              (!msg.reqId || msg.reqId >= latestDocReqIdRef.current) &&
              pageTeachDebounceTimerRef.current === null
            ) {
              suppressTeacherAudioRef.current = false;
              setStatusMessage((prev) =>
                prev && (prev.includes('เปลี่ยนเป็นหน้า') || prev.includes('กำลังให้อาจารย์เริ่มสอนหน้า'))
                  ? null
                  : prev
              );
            }
            return;
          }

          if (msg.type === 'student_mic_ack') {
            if (typeof msg.epoch === 'number') {
              activeEpochRef.current = Math.max(activeEpochRef.current, msg.epoch);
            }
            if (msg.open) {
              stopAllOutputAudio();
              pageModalStateRef.current = null;
              setPageModalState(null);
              setActiveSpeakerId('STUDENT');
            } else {
              suppressTeacherAudioRef.current = false;
              setActiveSpeakerId(null);
              if (msg.finalizing) {
                setStatusMessage('กำลังรับฟังคำถามและส่งให้อาจารย์ตอบ...');
              }
            }
            return;
          }

          if (msg.type === 'page_teaching_complete') {
            if (isStudentMicOpenRef.current || pendingModalActionRef.current) return;
            const mat = materialRef.current;
            const curP = Math.max(1, Number(msg.currentPage) || mat?.currentPage || 1);
            const totP = Math.max(curP, Number(msg.totalPages) || mat?.numPages || 1);
            const isLast = Boolean(msg.isLastPage) || !mat || mat.kind !== 'pdf' || curP >= totP;
            const secs = Math.max(3, Number(msg.countdownSeconds) || 10);
            setActiveSpeakerId(null);
            setStatusMessage((prev) =>
              prev && prev.includes('กำลังรับฟังคำถาม') ? null : prev
            );

            // Never clobber/reset an already running countdown for the same page!
            if (
              pageModalStateRef.current &&
              pageModalStateRef.current.currentPage === curP &&
              pageModalStateRef.current.isLastPage === isLast
            ) {
              return;
            }
            modalActionHandledRef.current = false;
            const nextModal = {
              currentPage: curP,
              totalPages: totP,
              isLastPage: isLast,
              countdown: secs,
              totalSeconds: secs,
              expiresAt: Date.now() + secs * 1000,
            };
            pageModalStateRef.current = nextModal;
            setPageModalState(nextModal);
            return;
          }

          if (msg.type === 'slide_navigate') {
            if (typeof msg.epoch === 'number') {
              activeEpochRef.current = Math.max(activeEpochRef.current, msg.epoch);
            }
            stopAllOutputAudio();
            setPageModalState(null);
            const mat = materialRef.current;
            if (mat && mat.kind === 'pdf' && mat.numPages > 1) {
              let target = mat.currentPage;
              if (msg.action === 'next') target = Math.min(mat.numPages, mat.currentPage + 1);
              else if (msg.action === 'prev') target = Math.max(1, mat.currentPage - 1);
              else if (msg.action === 'goto' && typeof msg.pageNumber === 'number') {
                target = Math.max(1, Math.min(mat.numPages, Math.floor(msg.pageNumber)));
              }
              setStatusMessage(`กำลังเปิดสไลด์หน้า ${target}/${mat.numPages} ตามคำสั่งเสียง...`);
              window.setTimeout(() => {
                setStatusMessage((prev) => (prev && prev.includes('ตามคำสั่งเสียง') ? null : prev));
              }, 2600);
              void handleChangePdfPage(target, true, true);
            }
            return;
          }

          if (msg.type === 'turn_start') {
            if (isStudentMicOpenRef.current) return;
            if (pageTeachDebounceTimerRef.current !== null) return;
            if (typeof msg.epoch === 'number') {
              if (msg.epoch < activeEpochRef.current) return;
              if (msg.epoch > activeEpochRef.current) {
                stopAllOutputAudio();
                activeEpochRef.current = msg.epoch;
              }
            }
            suppressTeacherAudioRef.current = false;
            setStatusMessage((prev) =>
              prev &&
              (prev.includes('กำลังรับฟังคำถาม') ||
                prev.includes('กำลังให้อาจารย์เริ่มสอนหน้า') ||
                prev.includes('เปลี่ยนเป็นหน้า'))
                ? null
                : prev
            );
            setPageModalState(null);
            // Do NOT insert an empty ghost bubble or falsely claim speaking before real audio/text arrives!
            return;
          }

          if (msg.type === 'turn_cancel') {
            setTranscript((prev) =>
              prev.filter((t) => !(t.turnId === msg.turnId && !t.text.trim()))
            );
            setActiveSpeakerId((prev) => (prev === msg.speakerId ? null : prev));
            return;
          }

          if (msg.type === 'audio' && msg.audio) {
            const sp = (msg.speakerId || 'T1') as ClassroomTeacherSlotId;
            schedulePcm24kAudio(
              msg.audio,
              sp,
              msg.turnId || 'cls_turn',
              typeof msg.epoch === 'number' ? msg.epoch : undefined
            );
            return;
          }

          if (msg.type === 'transcript_chunk') {
            if (msg.speakerId !== 'STUDENT') {
              if (typeof msg.epoch === 'number' && msg.epoch > 0) {
                if (msg.epoch < activeEpochRef.current) return;
                if (msg.epoch > activeEpochRef.current) {
                  activeEpochRef.current = msg.epoch;
                  if (!isStudentMicOpenRef.current && pageTeachDebounceTimerRef.current === null) {
                    suppressTeacherAudioRef.current = false;
                  }
                }
              }
              if (suppressTeacherAudioRef.current) return;
            }
            const chunkText = String(msg.text || '');
            if (!chunkText.trim()) return;
            const sp = msg.speakerId as ClassroomTeacherSlotId | 'STUDENT';
            if (sp !== 'STUDENT' && !isStudentMicOpenRef.current) {
              setActiveSpeakerId(sp);
            }
            setTranscript((prev) => {
              const idx = prev.findIndex((t) => t.turnId === msg.turnId);
              if (idx >= 0) {
                const updated = [...prev];
                updated[idx] = {
                  ...updated[idx],
                  text: msg.replace ? chunkText : `${updated[idx].text} ${chunkText}`.trim(),
                };
                return updated;
              }
              return [
                ...prev,
                {
                  turnId: msg.turnId,
                  speakerId: sp,
                  speakerName: msg.speakerName || (sp === 'STUDENT' ? 'คุณ (ผู้เรียน)' : sp),
                  roleTag: msg.roleTag || '',
                  text: chunkText,
                  isFinal: false,
                  timestamp: Date.now(),
                },
              ];
            });
            return;
          }

          if (msg.type === 'transcript_final') {
            if (msg.speakerId !== 'STUDENT') {
              if (typeof msg.epoch === 'number' && msg.epoch > 0) {
                if (msg.epoch < activeEpochRef.current) return;
                if (msg.epoch > activeEpochRef.current) {
                  activeEpochRef.current = msg.epoch;
                  if (!isStudentMicOpenRef.current && pageTeachDebounceTimerRef.current === null) {
                    suppressTeacherAudioRef.current = false;
                  }
                }
              }
              if (suppressTeacherAudioRef.current) return;
            }
            const sp = msg.speakerId as ClassroomTeacherSlotId | 'STUDENT';
            const finalText = String(msg.text || '').trim();
            setTranscript((prev) => {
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
                  speakerId: sp,
                  speakerName: msg.speakerName || (sp === 'STUDENT' ? 'คุณ (ผู้เรียน)' : sp),
                  roleTag: msg.roleTag || '',
                  text: finalText,
                  isFinal: true,
                  timestamp: Date.now(),
                },
              ];
            });
            return;
          }

          if (msg.type === 'paused_state') {
            const nextPaused = Boolean(msg.paused);
            setIsPaused(nextPaused);
            if (outputAudioCtxRef.current) {
              if (nextPaused) void outputAudioCtxRef.current.suspend().catch(() => {});
              else void outputAudioCtxRef.current.resume().catch(() => {});
            }
            return;
          }

          if (msg.type === 'auto_paused') {
            setIsPaused(true);
            setStatusMessage(msg.message || 'หยุดพักห้องเรียนอัตโนมัติครบ 15 นาที');
            if (outputAudioCtxRef.current) {
              void outputAudioCtxRef.current.suspend().catch(() => {});
            }
            return;
          }

          if (msg.type === 'insufficient_credits') {
            if (msg.subscription) applyServerSubscriptionSnapshot(msg.subscription);
            if (msg.docUploadFailed) {
              const errMsg = msg.message || 'เครดิตไม่เพียงพอสำหรับส่งไฟล์หรือรูปภาพประกอบการสอน';
              setFileError(errMsg);
              setLiveError(errMsg);
              onOpenUpgradeModal();
              return;
            }
            setLiveError(msg.message || 'เครดิตไม่เพียงพอสำหรับห้องเรียนอาจารย์ AI กรุณาเติมเครดิตหรือเชื่อม BYOK');
            teardownSession(transcriptRef.current.length >= 1);
            onOpenUpgradeModal();
            return;
          }

          if (msg.type === 'error') {
            if (msg.authRequired) {
              setLiveError(msg.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเข้าห้องเรียน');
              onOpenLoginModal();
              teardownSession(transcriptRef.current.length >= 1);
            } else if (isLiveRef.current && !userEndedCallRef.current) {
              // Transient backend/Live API error mid-class -> NEVER hang up, reconnect seamlessly!
              scheduleSeamlessReconnect('สัญญาณห้องเรียนสะดุดชั่วคราว กำลังเชื่อมต่อต่อจากจุดเดิมอัตโนมัติ...');
            } else {
              setLiveError(msg.message || 'เกิดข้อผิดพลาดในห้องเรียนอาจารย์ AI');
              teardownSession(transcriptRef.current.length >= 1);
            }
            return;
          }
        } catch (err) {
          console.error('[Classroom WS] Parse error:', err);
        }
      };

      socket.onerror = () => {
        if (wsRef.current !== socket) return;
        if (userEndedCallRef.current) return;
        if (isLiveRef.current || isResume) {
          scheduleSeamlessReconnect('กำลังเชื่อมสัญญาณห้องเรียนใหม่อัตโนมัติ (คงเนื้อหาและสไลด์เดิมไว้ครบ)...');
        } else {
          setLiveError('ไม่สามารถเชื่อมต่อกับห้องเรียนอาจารย์ AI ได้ กรุณาลองใหม่อีกครั้ง');
          teardownSession(false);
        }
      };

      socket.onclose = () => {
        if (wsRef.current !== socket) return;
        wsRef.current = null;
        if (userEndedCallRef.current) return;
        if (isLiveRef.current || isResume) {
          // NEVER hang up automatically when server proxy closes at 04:59 — reconnect seamlessly with full memory!
          scheduleSeamlessReconnect('กำลังต่อสายห้องเรียนต่อเนื่องอัตโนมัติ (เรียนต่อจากจุดเดิมทันทีโดยไม่เริ่มใหม่)...');
        } else {
          setIsConnecting(false);
        }
      };
    } catch (err: any) {
      if (isLiveRef.current && !userEndedCallRef.current) {
        reconnectPendingRef.current = false;
        window.setTimeout(() => {
          if (!userEndedCallRef.current) void connectClassroomSocket(true);
        }, 1800);
      } else {
        setLiveError(err?.message || 'ไม่สามารถเปิดห้องเรียนได้');
        teardownSession(false);
      }
    }
  };
  connectClassroomSocketRef.current = connectClassroomSocket;

  // ── Pause / Resume ──
  const togglePause = useCallback((forcePaused?: boolean) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const nextPaused = typeof forcePaused === 'boolean' ? forcePaused : !isPausedRef.current;
    setIsPaused(nextPaused);
    if (nextPaused) {
      if (outputAudioCtxRef.current) void outputAudioCtxRef.current.suspend().catch(() => {});
    } else {
      setStatusMessage(null);
      if (outputAudioCtxRef.current) void outputAudioCtxRef.current.resume().catch(() => {});
    }
    wsRef.current.send(JSON.stringify({ type: 'set_paused', paused: nextPaused }));
  }, []);

  // ── Online Classroom Explicit Student Mic Gate (Open = Silence All Teachers & Listen Patiently; Close = Send Full Question!) ──
  const openStudentMicGate = async (fromModal = false) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    try {
      if (pageTeachDebounceTimerRef.current) {
        window.clearTimeout(pageTeachDebounceTimerRef.current);
        pageTeachDebounceTimerRef.current = null;
      }
      stopAllOutputAudio();
      suppressTeacherAudioRef.current = true;
      setPageModalState(null);
      if (isPausedRef.current) {
        setIsPaused(false);
        isPausedRef.current = false;
        if (outputAudioCtxRef.current) void outputAudioCtxRef.current.resume().catch(() => {});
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

      isStudentMicOpenRef.current = true;
      setIsStudentMicOpen(true);
      setActiveSpeakerId('STUDENT');
      wsRef.current.send(JSON.stringify({ type: 'student_mic_open', fromModal }));

      processor.onaudioprocess = (e) => {
        if (!isStudentMicOpenRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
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
      suppressTeacherAudioRef.current = false;
      setLiveError('ไม่สามารถเปิดไมโครโฟนได้ กรุณาอนุญาตการใช้ไมค์ในเบราว์เซอร์ หรือพิมพ์คำถามด้านล่างแทนได้ครับ');
      stopMicCapture();
      setIsStudentMicOpen(false);
    }
  };
  openStudentMicGateRef.current = openStudentMicGate;

  const closeStudentMicGate = () => {
    stopMicCapture();
    isStudentMicOpenRef.current = false;
    setIsStudentMicOpen(false);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'student_mic_close' }));
    } else {
      suppressTeacherAudioRef.current = false;
    }
  };

  const handleSendTextQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = questionInput.trim();
    if (!clean || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (pageTeachDebounceTimerRef.current) {
      window.clearTimeout(pageTeachDebounceTimerRef.current);
      pageTeachDebounceTimerRef.current = null;
    }
    if (isStudentMicOpenRef.current) {
      stopMicCapture();
      isStudentMicOpenRef.current = false;
      setIsStudentMicOpen(false);
    }
    stopAllOutputAudio();
    setActiveSpeakerId(null);
    suppressTeacherAudioRef.current = true;
    wsRef.current.send(JSON.stringify({ type: 'student_text_question', text: clean }));
    setQuestionInput('');
  };

  const sendTeachingCue = (instruction: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'teacher_cue', instruction }));
    setStatusMessage('ส่งคำแนะนำสไตล์การสอนให้อาจารย์เรียบร้อยแล้ว');
    window.setTimeout(() => {
      setStatusMessage((prev) =>
        prev === 'ส่งคำแนะนำสไตล์การสอนให้อาจารย์เรียบร้อยแล้ว' ? null : prev
      );
    }, 2500);
  };

  // ── Post-Class AI Study Sheet Generation ──
  const handleGenerateStudySheet = async (paidWithCredits: boolean) => {
    if (!summarySnapshot || isLoadingAiSummary) return;
    if (!auth.currentUser) {
      onOpenLoginModal();
      return;
    }

    setIsLoadingAiSummary(true);
    setAiSummaryError(null);
    setCanRetrySummaryWithCredits(false);
    try {
      const headers = await getFirebaseAuthHeaders();
      const activeByokKey = hasActiveByokKey() ? getStoredByokKey() : null;
      const useByok = !paidWithCredits && Boolean(activeByokKey);

      const resp = await fetch('/api/classroom-summary', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          subjectTitle: summarySnapshot.subjectTitle,
          teachLang: summarySnapshot.teachLang,
          transcript: summarySnapshot.transcript.map((t) => ({
            speakerName: t.speakerName,
            text: t.text,
          })),
          memory: summarySnapshot.memory,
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
          const isByokFailure = Boolean(
            useByok && (data?.byokQuotaExhausted || data?.byokDailyExhausted || data?.byokInvalidKey || resp.status === 429 || resp.status === 401)
          );
          setCanRetrySummaryWithCredits(isByokFailure);
          setAiSummaryError(data?.error || 'ไม่สามารถสร้างชีทสรุปด้วย AI ได้ในขณะนี้');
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

      const result = data as ClassroomSummaryResult;
      setAiSummary(result);

      // Attach generated Study Sheet directly onto the saved Study Notebook history entry!
      if (summaryCallIdRef.current) {
        const sheetPayload: CallHistoryStudySheet = {
          title: summarySnapshot.subjectTitle,
          overview: result.summaryTh || '',
          keyTakeaways: Array.isArray(result.shortNotes) ? result.shortNotes : [],
          vocabularyOrTerms: Array.isArray(result.keywords)
            ? result.keywords.map((k) => ({
                term: k.term,
                meaning: k.explanationTh,
              }))
            : undefined,
          practiceQuestions: Array.isArray(result.reviewQuestions)
            ? result.reviewQuestions.map((q) => ({
                question: q.question,
                answer: q.answer,
              }))
            : undefined,
          nextStepAdvice: result.nextStudyAdvice || undefined,
        };
        void attachStudySheetToCallHistory(summaryCallIdRef.current, sheetPayload);
      }
    } catch (err: any) {
      setAiSummaryError(err?.message || 'เกิดข้อผิดพลาดในการสร้างชีทสรุป');
    } finally {
      setIsLoadingAiSummary(false);
    }
  };

  const byokQuota = getByokQuotaStatus('roleplay_report');

  // Hidden shared file input
  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="application/pdf,image/*"
      className="hidden"
      onChange={(e) => void handleFileSelected(e.target.files?.[0])}
    />
  );

  // =========================================================================
  // VIEW 3: POST-CLASS STUDY SHEET
  // =========================================================================
  if (showSummaryView && summarySnapshot) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto pr-1">
        {hiddenFileInput}
        <div className="max-w-4xl mx-auto py-2 space-y-5">
          {/* Header */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-slate-500">
                ชีทสรุปหลังจบคาบ · อาจารย์ {summarySnapshot.teacherCount} ท่าน · ภาษาสอน{' '}
                {summarySnapshot.teachLang === 'TH' ? 'ไทย' : summarySnapshot.teachLang === 'CN' ? 'จีน' : 'อังกฤษ'}
              </div>
              <h2 className="text-xl font-bold text-slate-900">{summarySnapshot.subjectTitle}</h2>
              <div className="text-xs text-slate-600 tabular-nums">
                เวลาเรียน {formatTimer(summarySnapshot.durationSeconds)} · {summarySnapshot.transcript.length} ช่วงบรรยาย · ถึงหน้า{' '}
                {summarySnapshot.memory.currentPage}/{summarySnapshot.memory.totalPages}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowSummaryView(false);
                  void handleStartClassroom();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                <span>เข้าเรียนต่อ</span>
              </button>
              <button
                type="button"
                onClick={() => setShowSummaryView(false)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>กลับหน้าตั้งค่า</span>
              </button>
            </div>
          </div>

          {/* Instant Free Checkpoint Memory */}
          {(summarySnapshot.memory.coveredTopics.length > 0 ||
            summarySnapshot.memory.extractedKeywords.length > 0) && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900">บันทึกความจำบทเรียนอัตโนมัติ (ฟรี)</h3>
              {summarySnapshot.memory.extractedKeywords.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-600">คีย์เวิร์ดที่อาจารย์เน้นในคาบ</div>
                  <div className="text-sm text-indigo-800 font-medium leading-relaxed">
                    {summarySnapshot.memory.extractedKeywords.join(' · ')}
                  </div>
                </div>
              )}
              {summarySnapshot.memory.coveredTopics.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-600">ประเด็นที่สอนไปแล้ว</div>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc pl-5">
                    {summarySnapshot.memory.coveredTopics.map((topic, idx) => (
                      <li key={idx}>{topic}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* AI Upgrade Study Sheet */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  สร้างชีทสรุปเตรียมสอบ + คำถามทบทวน 3 ข้อด้วย AI
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  เรียบเรียง Short Notes ประเด็นสำคัญ คำศัพท์/สูตร และแบบทดสอบเช็กความเข้าใจพร้อมเฉลย
                </p>
              </div>
              {!aiSummary && (
                <button
                  type="button"
                  disabled={isLoadingAiSummary}
                  onClick={() => {
                    const useByokFree = isByokActive && byokQuota.remaining > 0;
                    void handleGenerateStudySheet(!useByokFree);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {isLoadingAiSummary ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>
                    {isLoadingAiSummary
                      ? 'กำลังเรียบเรียงชีทสรุป...'
                      : isByokActive && byokQuota.remaining > 0
                      ? 'สร้างชีทสรุป AI (ฟรี BYOK)'
                      : 'สร้างชีทสรุป AI (1 เครดิต)'}
                  </span>
                </button>
              )}
            </div>

            {aiSummaryError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex flex-wrap items-center justify-between gap-2.5">
                <span>{aiSummaryError}</span>
                {canRetrySummaryWithCredits && !isLoadingAiSummary && (
                  <button
                    type="button"
                    onClick={() => void handleGenerateStudySheet(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>ใช้ 1 เครดิตสร้างชีทสรุปแทน</span>
                  </button>
                )}
              </div>
            )}

            {aiSummary && (
              <div className="space-y-5 pt-3 border-t border-slate-100">
                <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 p-4 rounded-xl border border-slate-200/70">
                  {aiSummary.summaryTh}
                </p>

                {aiSummary.shortNotes.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-sm font-bold text-slate-900">Short Notes ประเด็นสำคัญ</h4>
                    <ul className="space-y-2">
                      {aiSummary.shortNotes.map((note, idx) => (
                        <li
                          key={idx}
                          className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs sm:text-sm text-slate-800 leading-relaxed"
                        >
                          <span className="font-bold text-indigo-700 mr-2 tabular-nums">{idx + 1}.</span>
                          {note}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {aiSummary.keywords.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-sm font-bold text-slate-900">คำศัพท์ / คอนเซปต์สำคัญ</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {aiSummary.keywords.map((kw, idx) => (
                        <div key={idx} className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-1">
                          <div className="text-sm font-bold text-slate-900">{kw.term}</div>
                          <div className="text-xs text-slate-600 leading-relaxed">{kw.explanationTh}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {aiSummary.reviewQuestions.length > 0 && (
                  <div className="space-y-2.5">
                    <h4 className="text-sm font-bold text-slate-900">คำถามทบทวนความเข้าใจ (กดเพื่อดูเฉลย)</h4>
                    <div className="space-y-2">
                      {aiSummary.reviewQuestions.map((rq, idx) => {
                        const open = Boolean(revealedAnswers[idx]);
                        return (
                          <div key={idx} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedAnswers((prev) => ({ ...prev, [idx]: !prev[idx] }))
                              }
                              className="w-full p-3.5 text-left flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer"
                            >
                              <span className="text-xs sm:text-sm font-semibold text-slate-900">
                                ข้อ {idx + 1}: {rq.question}
                              </span>
                              {open ? (
                                <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                              )}
                            </button>
                            {open && (
                              <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-100 bg-emerald-50/40 text-xs sm:text-sm text-emerald-900 leading-relaxed">
                                <span className="font-bold mr-1.5">เฉลย:</span>
                                {rq.answer}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {aiSummary.nextStudyAdvice && (
                  <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200/80 text-xs sm:text-sm text-indigo-900 leading-relaxed">
                    <span className="font-bold mr-1.5">คำแนะนำสำหรับบทเรียนถัดไป:</span>
                    {aiSummary.nextStudyAdvice}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Full Copyable Lecture Transcript */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowFullTranscript((prev) => !prev)}
                className="text-sm font-bold text-slate-900 hover:text-indigo-700 cursor-pointer"
              >
                {showFullTranscript
                  ? 'ซ่อนบันทึกคำบรรยายทั้งหมด'
                  : `ดูบันทึกคำบรรยายทั้งหมด (${summarySnapshot.transcript.length} ช่วง)`}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const text = summarySnapshot.transcript
                    .map((t) => `${t.speakerName}: ${t.text}`)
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
                <span>{copiedTranscript ? 'คัดลอกแล้ว' : 'คัดลอกบันทึกทั้งคาบ'}</span>
              </button>
            </div>
            {showFullTranscript && (
              <div className="space-y-2.5 pt-2 border-t border-slate-100 max-h-96 overflow-y-auto pr-1">
                {summarySnapshot.transcript.map((item) => (
                  <div key={item.turnId} className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1">
                    <div className="text-xs font-bold text-indigo-700">
                      {item.speakerName}
                      {item.roleTag ? ` · ${item.roleTag}` : ''}
                    </div>
                    <div className="text-sm text-slate-900 leading-relaxed">{item.text}</div>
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
  // VIEW 2: LIVE TWO-ZONE INTERACTIVE CLASSROOM
  // =========================================================================
  if (isLive || isConnecting) {
    const currentSlideUrl =
      material?.kind === 'pdf'
        ? material.currentPageDataUrl
        : material?.kind === 'image'
        ? material.dataUrl
        : null;

    return (
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4">
        {hiddenFileInput}

        {/* LEFT ZONE (~58%): Document / Slide Board + 1-3 Teacher Podium + Mic Gate Controls */}
        <div className="lg:w-[58%] flex flex-col gap-3 min-h-0">
          {/* Top Classroom Header */}
          <div className="bg-white border border-slate-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 truncate">
                {subjectTitle.trim() || material?.fileName || 'ห้องเรียนอาจารย์ AI'}
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                อาจารย์ {teacherCount} ท่าน · ภาษาสอน {teachLang === 'TH' ? 'ไทย' : teachLang === 'CN' ? 'จีน' : 'อังกฤษ'} ·{' '}
                {isByokActive ? `BYOK ${byokCallRateLabel}` : `${teacherCount} เครดิต/30 วิ`}
                {material && material.numPages > 1 ? ` · หน้า ${material.currentPage}/${material.numPages}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-sm font-bold font-mono tabular-nums text-slate-800">
                {formatTimer(durationSeconds)}
              </span>
              <span className="text-xs font-semibold text-slate-600">
                {isConnecting
                  ? 'กำลังเข้าห้อง...'
                  : isStudentMicOpen
                  ? 'กำลังฟังคำถามคุณ'
                  : isPaused
                  ? 'พักการสอน'
                  : 'กำลังสอนสด'}
              </span>
            </div>
          </div>

          {(statusMessage || reconnectingMsg) && (
            <div
              className={`px-3.5 py-2 rounded-xl border text-xs shrink-0 flex items-center gap-2 ${
                reconnectingMsg
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-indigo-50 border-indigo-200 text-indigo-800'
              }`}
            >
              {reconnectingMsg && <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />}
              <span>{reconnectingMsg || statusMessage}</span>
            </div>
          )}

          {/* Document / Slide Board OR Blackboard Card */}
          <div className="flex-1 min-h-[220px] bg-white border border-slate-200 rounded-2xl flex flex-col overflow-hidden">
            {/* Board Toolbar */}
            <div className="px-3.5 py-2 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="text-xs font-bold text-slate-700 truncate flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="truncate">
                  {material ? material.fileName : 'กระดานสอน (ยังไม่ได้แนบไฟล์ PDF/รูปภาพ)'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {material && material.kind === 'pdf' && material.numPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={material.currentPage <= 1}
                      onClick={() => void handleChangePdfPage(material.currentPage - 1, true)}
                      className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                      title="หน้าก่อนหน้า"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = parseInt(pageJumpInput, 10);
                        pageJumpSubmittedRef.current = true;
                        if (!Number.isNaN(n)) void handleChangePdfPage(n, true, true);
                        else setPageJumpInput(String(material.currentPage));
                        (document.activeElement as HTMLElement | null)?.blur?.();
                      }}
                      className="inline-flex items-center gap-1"
                    >
                      <input
                        type="number"
                        min={1}
                        max={material.numPages}
                        value={pageJumpInput}
                        onChange={(e) => setPageJumpInput(e.target.value)}
                        onBlur={() => {
                          if (pageJumpSubmittedRef.current) {
                            pageJumpSubmittedRef.current = false;
                            return;
                          }
                          const curPage = materialRef.current?.currentPage ?? material.currentPage;
                          const n = parseInt(pageJumpInput, 10);
                          if (!Number.isNaN(n) && n !== curPage) {
                            void handleChangePdfPage(n, true);
                          } else {
                            setPageJumpInput(String(curPage));
                          }
                        }}
                        className="w-12 text-center py-0.5 px-1 text-xs font-bold tabular-nums rounded-md bg-white border border-slate-300 text-slate-800 focus:outline-none focus:border-indigo-500"
                        title="พิมพ์เลขหน้าแล้วกด Enter เพื่อข้ามไปสอนหน้านั้นทันที"
                      />
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        / {material.numPages}
                      </span>
                      <button
                        type="submit"
                        disabled={isConnecting}
                        className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-800 hover:bg-slate-900 text-white whitespace-nowrap cursor-pointer"
                      >
                        ไป
                      </button>
                    </form>
                    <button
                      type="button"
                      disabled={material.currentPage >= material.numPages}
                      onClick={() => void handleChangePdfPage(material.currentPage + 1, true)}
                      className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                      title="หน้าถัดไป"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isConnecting}
                      onClick={() => void handleChangePdfPage(material.currentPage, true, true)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap cursor-pointer"
                    >
                      สอนหน้านี้ซ้ำ
                    </button>
                  </>
                )}
                {currentSlideUrl && (
                  <>
                    <button
                      type="button"
                      onClick={() => setSlideZoom((z) => Math.max(70, z - 15))}
                      className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer"
                      title="ย่อ"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSlideZoom((z) => Math.min(200, z + 15))}
                      className="p-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer"
                      title="ขยาย"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsDocFullscreen(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 hover:bg-slate-800 text-white whitespace-nowrap cursor-pointer"
                      title="ดูเอกสารแบบเต็มจอ"
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>เต็มจอ</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={isLoadingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 hover:border-indigo-300 text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  {isLoadingFile ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Upload className="w-3 h-3" />
                  )}
                  <span>{material ? 'เปลี่ยนไฟล์' : 'แนบ PDF/รูป'}</span>
                </button>
              </div>
            </div>

            {/* Slide / Blackboard Content — Strictly Independent Scroll Pane (overscroll-contain) */}
            <div className="flex-1 overflow-auto overscroll-contain bg-slate-100/70 p-3 flex">
              {currentSlideUrl ? (
                <img
                  src={currentSlideUrl}
                  alt="เอกสารประกอบการเรียน"
                  style={{ width: `${slideZoom}%` }}
                  className="m-auto block max-w-none rounded-lg shadow-sm border border-slate-200 bg-white"
                />
              ) : (
                <div className="m-auto max-w-md text-center space-y-2 py-6">
                  <GraduationCap className="w-8 h-8 text-indigo-400 mx-auto" />
                  <div className="text-sm font-bold text-slate-800">
                    {subjectTitle.trim() || 'กำลังสอนจากหัวข้อที่กำหนด'}
                  </div>
                  {pastedNotes.trim() && (
                    <p className="text-xs text-slate-600 line-clamp-4 leading-relaxed bg-white p-3 rounded-xl border border-slate-200 text-left">
                      {pastedNotes.trim()}
                    </p>
                  )}
                  <p className="text-xs text-slate-500">
                    คุณสามารถกดปุ่ม “แนบ PDF/รูป” ด้านบนเพื่อส่งสไลด์ โจทย์ หรือเอกสารให้อาจารย์อ่านและสอนต่อกลางคาบได้ตลอดเวลา
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* 1-3 Teacher Podium Row */}
          <div
            className={`grid gap-2.5 shrink-0 ${
              teacherCount === 1
                ? 'grid-cols-1'
                : teacherCount === 2
                ? 'grid-cols-2'
                : 'grid-cols-3'
            }`}
          >
            {activeTeachers.map((teacher) => {
              const theme = TEACHER_THEME[teacher.id];
              const isSpeaking = activeSpeakerId === teacher.id && !isPaused && !isStudentMicOpen;
              return (
                <div
                  key={teacher.id}
                  className={`rounded-2xl p-3 border transition-all flex items-center gap-3 ${
                    isSpeaking ? theme.activeBg : 'bg-white border-slate-200'
                  }`}
                >
                  <div
                    className={`w-11 h-11 rounded-full flex items-center justify-center text-white text-sm font-bold shrink-0 transition-transform ${
                      isSpeaking ? `scale-105 ring-4 ${theme.ring}` : ''
                    }`}
                    style={{ background: theme.grad }}
                  >
                    {getTeacherInitials(teacher.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                      {teacher.name}
                    </div>
                    <div className={`text-[11px] font-semibold truncate ${theme.accentText}`}>
                      {teacher.roleLabelTh}
                    </div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                      {isSpeaking ? (
                        <>
                          <Volume2 className="w-3 h-3 text-indigo-600 shrink-0" />
                          <span className="font-semibold text-slate-700">กำลังสอน</span>
                        </>
                      ) : (
                        <span>
                          {isStudentMicOpen ? 'กำลังฟังคำถามคุณ' : isPaused ? 'พักชั่วคราว' : `เสียง ${teacher.voiceName}`}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Student Mic Gate Active Banner */}
          {isStudentMicOpen && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <Mic className="w-5 h-5 text-amber-700 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-amber-900">
                    อาจารย์ทุกคนหยุดฟังคุณอยู่... พูดคำถามได้จนจบเลยครับ (เว้นวรรคคิดได้ไม่โดนขัด)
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
                onClick={closeStudentMicGate}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                ปิดไมค์ · ส่งคำถามให้อาจารย์ตอบ
              </button>
            </div>
          )}

          {/* Bottom Classroom Controls */}
          <div id="tutorial-classroom-live-controls" className="bg-white border border-slate-200 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => (isStudentMicOpen ? closeStudentMicGate() : void openStudentMicGate())}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isStudentMicOpen
                    ? 'bg-amber-600 hover:bg-amber-700 text-white'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                }`}
              >
                {isStudentMicOpen ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{isStudentMicOpen ? 'ปิดไมค์ส่งคำถาม' : 'เปิดไมค์ถามอาจารย์'}</span>
              </button>

              <button
                type="button"
                disabled={isConnecting || isStudentMicOpen}
                onClick={() => togglePause()}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                  isPaused
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                }`}
              >
                {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                <span>{isPaused ? 'สอนต่อ' : 'พักการสอน'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => teardownSession(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>จบคาบ & รับชีทสรุป</span>
            </button>
          </div>
        </div>

        {/* RIGHT ZONE (~42%): Live Lecture Transcript & Memory/Keywords Panel */}
        <div className="lg:w-[42%] flex flex-col bg-white border border-slate-200 rounded-2xl min-h-[340px] max-h-[640px] lg:max-h-none overflow-hidden">
          {/* Tab Header */}
          <div className="px-3.5 py-2.5 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
            <div className="inline-flex items-center p-1 rounded-xl bg-slate-100">
              <button
                type="button"
                onClick={() => setRightTab('transcript')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  rightTab === 'transcript'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                คำบรรยายสด ({transcript.length})
              </button>
              <button
                type="button"
                onClick={() => setRightTab('memory')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  rightTab === 'memory'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ความจำ & คีย์เวิร์ด ({memory.extractedKeywords.length})
              </button>
            </div>
            {memory.reconnectCount > 0 && (
              <span className="text-[11px] text-emerald-700 font-medium tabular-nums">
                ต่อสายอัตโนมัติ {memory.reconnectCount} ครั้ง
              </span>
            )}
          </div>

          {rightTab === 'transcript' ? (
            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={transcriptBoxRef}
                onScroll={handleTranscriptScroll}
                className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3"
              >
                {transcript.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 py-10 space-y-2">
                    <BookOpen className="w-7 h-7 text-slate-300" />
                    <p className="text-xs">
                      อาจารย์กำลังเตรียมเปิดบทเรียน... คำบรรยายสดจะปรากฏที่นี่แบบเรียลไทม์
                    </p>
                  </div>
                ) : (
                  transcript.map((item) => {
                    const colorClass =
                      item.speakerId === 'T1'
                        ? 'text-indigo-700'
                        : item.speakerId === 'T2'
                        ? 'text-teal-700'
                        : item.speakerId === 'T3'
                        ? 'text-violet-700'
                        : 'text-amber-700';
                    const bgClass =
                      item.speakerId === 'STUDENT'
                        ? 'bg-amber-50/70 border-amber-200'
                        : 'bg-slate-50/70 border-slate-200/70';

                    return (
                      <div key={item.turnId} className={`p-3 rounded-xl border space-y-1 ${bgClass}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-xs font-bold ${colorClass}`}>
                            {item.speakerName}
                            {item.roleTag ? ` · ${item.roleTag}` : ''}
                          </span>
                          {!item.isFinal && <span className="text-[10px] text-slate-400">กำลังพูด...</span>}
                        </div>
                        <div className="text-sm text-slate-900 leading-relaxed whitespace-pre-wrap">
                          {item.text}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {showJumpToLatestTranscript && (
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
          ) : (
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1">
                <div className="text-xs font-bold text-slate-800">สถานะความจำบทเรียน (Auto-Reconnect Checkpoint)</div>
                <div className="text-xs text-slate-600 leading-relaxed">
                  ระบบบันทึกความคืบหน้าไว้ที่หน้า{' '}
                  <strong className="tabular-nums">
                    {memory.currentPage}/{memory.totalPages}
                  </strong>{' '}
                  หากสายเสียงหลุดหรือครบกำหนดเวลาของ Live API ระบบจะเชื่อมต่ออาจารย์ใหม่อัตโนมัติและสอนต่อจากจุดเดิมทันที
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-800">
                  คีย์เวิร์ด / คำศัพท์สำคัญที่จับได้ ({memory.extractedKeywords.length})
                </div>
                {memory.extractedKeywords.length > 0 ? (
                  <div className="text-xs text-indigo-800 font-medium leading-relaxed bg-indigo-50/50 border border-indigo-100 rounded-xl p-3">
                    {memory.extractedKeywords.join(' · ')}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">คีย์เวิร์ดสำคัญจะทยอยอัปเดตอัตโนมัติระหว่างที่อาจารย์สอน</p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-800">
                  ประเด็นที่สอนไปแล้ว ({memory.coveredTopics.length})
                </div>
                {memory.coveredTopics.length > 0 ? (
                  <ul className="space-y-1.5 text-xs text-slate-700">
                    {memory.coveredTopics.map((topic, idx) => (
                      <li key={idx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
                        <span className="font-bold text-indigo-600 mr-1.5 tabular-nums">{idx + 1}.</span>
                        {topic}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-400">ยังอยู่ในช่วงเริ่มบทเรียน</p>
                )}
              </div>

              {memory.studentQuestions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-slate-800">
                    คำถามที่คุณถามไปแล้ว ({memory.studentQuestions.length})
                  </div>
                  <ul className="space-y-1.5 text-xs text-amber-900">
                    {memory.studentQuestions.map((q, idx) => (
                      <li key={idx} className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200">
                        {q}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Quick Teaching Cues + Text Question Input */}
          <div className="p-3 border-t border-slate-200 bg-slate-50/90 space-y-2 shrink-0">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TEACHING_CUES.map((cue) => (
                <button
                  key={cue.label}
                  type="button"
                  disabled={isConnecting}
                  onClick={() => sendTeachingCue(cue.instruction)}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 hover:text-indigo-700 whitespace-nowrap cursor-pointer"
                >
                  {cue.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleSendTextQuestion} className="flex items-center gap-2">
              <input
                type="text"
                value={questionInput}
                onChange={(e) => setQuestionInput(e.target.value)}
                maxLength={500}
                placeholder="พิมพ์คำถาม หรือสั่งเปลี่ยนหน้า เช่น 'ไปหน้าถัดไป' / 'ไปหน้าที่ 15'..."
                className="flex-1 px-3 py-1.5 text-xs rounded-xl bg-white border border-slate-200 focus:outline-none focus:border-indigo-400 text-slate-800"
              />
              <button
                type="submit"
                disabled={!questionInput.trim() || isConnecting}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>ถาม</span>
              </button>
            </form>
          </div>
        </div>

        {/* Fullscreen Document Mode Overlay — Rendered via Portal to document.body so z-index & scrolling are 100% isolated */}
        {isDocFullscreen &&
          currentSlideUrl &&
          typeof document !== 'undefined' &&
          createPortal(
            <div className="fixed inset-0 z-[95] bg-slate-950 flex flex-col">
              {/* Pure Scrollable / Zoomable Document Canvas */}
              <div className="flex-1 w-full h-full overflow-auto overscroll-contain p-4 sm:p-8 flex">
                <img
                  src={currentSlideUrl}
                  alt="เอกสารประกอบการเรียน (โหมดเต็มจอ)"
                  style={{ width: `${slideZoom}%` }}
                  className="m-auto block max-w-none rounded-lg shadow-2xl bg-white"
                />
              </div>

              {/* Top-Left Controls: Exit Fullscreen + Zoom */}
              <div className="fixed top-4 left-4 z-[100] flex items-center gap-1.5 p-1.5 rounded-2xl bg-slate-900/90 backdrop-blur-md border border-slate-700/80 shadow-xl text-white">
                <button
                  type="button"
                  onClick={() => setIsDocFullscreen(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
                  title="ออกจากโหมดเต็มจอ (Esc)"
                >
                  <Minimize2 className="w-3.5 h-3.5 shrink-0" />
                  <span>ออกเต็มจอ</span>
                </button>

                <div className="w-px h-5 bg-slate-700/80 mx-0.5" aria-hidden="true" />

                <button
                  type="button"
                  onClick={() => setSlideZoom((z) => Math.max(60, z - 15))}
                  className="p-1.5 rounded-xl hover:bg-white/15 text-slate-100 cursor-pointer"
                  title="ย่อเอกสาร"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSlideZoom(100)}
                  className="px-2 py-1 rounded-lg hover:bg-white/15 text-xs font-bold tabular-nums text-slate-100 cursor-pointer"
                  title="รีเซ็ตขนาดเป็น 100%"
                >
                  {slideZoom}%
                </button>
                <button
                  type="button"
                  onClick={() => setSlideZoom((z) => Math.min(220, z + 15))}
                  className="p-1.5 rounded-xl hover:bg-white/15 text-slate-100 cursor-pointer"
                  title="ขยายเอกสาร"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>

                <div className="w-px h-5 bg-slate-700/80 mx-0.5" aria-hidden="true" />
                <FullscreenSnipButton variant="dark" className="py-1.5 text-xs" />
              </div>

              {/* Subtle Top-Center Toast only while reconnecting or switching pages */}
              {(reconnectingMsg || statusMessage) && !isStudentMicOpen && (
                <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-[90vw] px-3.5 py-2 rounded-xl bg-slate-900/90 backdrop-blur-md border border-slate-700/80 text-xs text-slate-100 shadow-lg flex items-center gap-2 pointer-events-none">
                  {reconnectingMsg && <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />}
                  <span className="truncate">{reconnectingMsg || statusMessage}</span>
                </div>
              )}

              {/* Top-Right Close Mic Button when asking a question in Fullscreen Mode */}
              {isStudentMicOpen && (
                <div className="fixed top-4 right-4 z-[100] flex flex-col items-end gap-1.5">
                  <button
                    type="button"
                    onClick={closeStudentMicGate}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-amber-600 hover:bg-amber-500 text-white text-xs sm:text-sm font-bold shadow-xl border border-amber-400/50 whitespace-nowrap cursor-pointer"
                  >
                    <MicOff className="w-4 h-4 shrink-0" />
                    <span>ปิดไมค์เพื่อส่งคำตอบ</span>
                  </button>
                  <div className="w-44 h-1.5 rounded-full bg-slate-800/90 border border-slate-700/80 overflow-hidden">
                    <div
                      className="h-full bg-amber-400 transition-transform origin-left"
                      style={{ transform: `scaleX(${Math.max(0.08, micLevel / 100)})` }}
                    />
                  </div>
                </div>
              )}

              {/* Bottom-Right Floating Page Navigation Bar with Far-Right Eye Toggle */}
              <div className="fixed bottom-4 right-4 z-[100] flex items-center gap-1.5 p-1.5 rounded-2xl bg-slate-900/90 backdrop-blur-md border border-slate-700/80 shadow-xl text-white">
                {showFullscreenNavControls && (
                  <>
                    {material && material.kind === 'pdf' && material.numPages > 1 ? (
                      <>
                        <button
                          type="button"
                          disabled={material.currentPage <= 1}
                          onClick={() => void handleChangePdfPage(material.currentPage - 1, true)}
                          className="p-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-35 text-white cursor-pointer"
                          title="หน้าก่อนหน้า"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const n = parseInt(pageJumpInput, 10);
                            pageJumpSubmittedRef.current = true;
                            if (!Number.isNaN(n)) void handleChangePdfPage(n, true, true);
                            else setPageJumpInput(String(material.currentPage));
                            (document.activeElement as HTMLElement | null)?.blur?.();
                          }}
                          className="inline-flex items-center gap-1.5 px-1"
                        >
                          <input
                            type="number"
                            min={1}
                            max={material.numPages}
                            value={pageJumpInput}
                            onChange={(e) => setPageJumpInput(e.target.value)}
                            onBlur={() => {
                              if (pageJumpSubmittedRef.current) {
                                pageJumpSubmittedRef.current = false;
                                return;
                              }
                              const curPage = materialRef.current?.currentPage ?? material.currentPage;
                              const n = parseInt(pageJumpInput, 10);
                              if (!Number.isNaN(n) && n !== curPage) {
                                void handleChangePdfPage(n, true);
                              } else {
                                setPageJumpInput(String(curPage));
                              }
                            }}
                            className="w-12 text-center py-1 px-1.5 text-xs font-bold tabular-nums rounded-lg bg-slate-800 border border-slate-600 text-white focus:outline-none focus:border-indigo-400"
                            title="พิมพ์เลขหน้าแล้วกด Enter เพื่อข้ามหน้า"
                          />
                          <span className="text-xs font-semibold text-slate-300 tabular-nums whitespace-nowrap">
                            / {material.numPages}
                          </span>
                          <button
                            type="submit"
                            disabled={isConnecting}
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white whitespace-nowrap cursor-pointer"
                          >
                            ไป
                          </button>
                        </form>

                        <button
                          type="button"
                          disabled={material.currentPage >= material.numPages}
                          onClick={() => void handleChangePdfPage(material.currentPage + 1, true)}
                          className="p-2 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-35 text-white cursor-pointer"
                          title="หน้าถัดไป"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <span className="px-2.5 text-xs font-semibold text-slate-300 tabular-nums whitespace-nowrap">
                        หน้า 1 / 1
                      </span>
                    )}

                    <div className="w-px h-5 bg-slate-700/80 mx-0.5" aria-hidden="true" />
                  </>
                )}

                {/* Eye Toggle Button — Always pinned at the far-right end of the same bar */}
                <button
                  type="button"
                  onClick={() => setShowFullscreenNavControls((prev) => !prev)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0"
                  title={showFullscreenNavControls ? 'ซ่อนแถบเปลี่ยนหน้า' : 'แสดงแถบเปลี่ยนหน้า'}
                  aria-label={showFullscreenNavControls ? 'ซ่อนแถบเปลี่ยนหน้า' : 'แสดงแถบเปลี่ยนหน้า'}
                >
                  {showFullscreenNavControls ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>,
            document.body
          )}

        {/* 10-Second Interactive End-of-Page Transition Modal — Portaled to document.body (z-[120]) so it ALWAYS renders cleanly above Fullscreen & normal mode! */}
        {pageModalState &&
          typeof document !== 'undefined' &&
          createPortal(
            <div className="fixed inset-0 z-[120] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-2xl p-6 space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-indigo-700 tabular-nums">
                      {pageModalState.isLastPage
                        ? `สอนครบทุกหน้าแล้ว (หน้า ${pageModalState.currentPage}/${pageModalState.totalPages})`
                        : `สอนจบหน้า ${pageModalState.currentPage} จาก ${pageModalState.totalPages} แล้ว`}
                    </div>
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-snug">
                      {pageModalState.isLastPage
                        ? 'มีคำถามหรือข้อสงสัยเพิ่มเติมก่อนจบคาบไหมครับ?'
                        : 'มีคำถามหรือข้อสงสัยเกี่ยวกับหน้านี้ไหมครับ?'}
                    </h3>
                  </div>
                  <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 text-sm font-bold tabular-nums shrink-0">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{isPaused ? 'พัก' : `${pageModalState.countdown}s`}</span>
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {isPaused
                    ? 'กำลังพักการสอนชั่วคราว กดปุ่มด้านล่างเพื่อไปต่อหรือเปิดไมค์ถามอาจารย์ได้ทันที'
                    : pageModalState.isLastPage
                    ? `หากไม่มีคำถาม ระบบจะจบการเรียนการสอนและเปิดชีทสรุปอัตโนมัติใน ${pageModalState.countdown} วินาที`
                    : `หากไม่มีคำถาม ระบบจะเปิดหน้า ${pageModalState.currentPage + 1} และให้อาจารย์สอนต่ออัตโนมัติใน ${pageModalState.countdown} วินาที`}
                </p>

                {/* Smooth Countdown Bar */}
                <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-300 ease-linear"
                    style={{
                      width: `${Math.max(
                        0,
                        Math.min(100, (pageModalState.countdown / Math.max(1, pageModalState.totalSeconds)) * 100)
                      )}%`,
                    }}
                  />
                </div>

                {/* 2 Clear Action Buttons */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => executeModalAdvance(pageModalState)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap cursor-pointer tabular-nums"
                  >
                    <span>
                      {pageModalState.isLastPage
                        ? `จบการเรียนการสอน (${pageModalState.countdown}s)`
                        : `ไปหน้าถัดไป (${pageModalState.countdown}s)`}
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => executeModalOpenMic()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 whitespace-nowrap cursor-pointer"
                  >
                    <Mic className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>เปิดไมค์ถามคำถามกับอาจารย์</span>
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 1: CLASSROOM SETUP LOBBY
  // =========================================================================
  return (
    <div className="flex-1 min-h-0 overflow-y-auto pr-1">
      {hiddenFileInput}
      <div className="max-w-5xl mx-auto space-y-5 pb-6">
        {(liveError || fileError) && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm text-rose-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 flex flex-wrap items-center gap-2">
              <span>{liveError || fileError}</span>
              {liveError && liveLockConflict && (
                <button
                  type="button"
                  onClick={() => void handleStartClassroom(true)}
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                >
                  วางสายเดิมแล้วเข้าห้องเรียน
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setLiveError(null);
                setFileError(null);
              }}
              className="text-rose-500 hover:text-rose-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Header */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900">
              ห้องเรียนอาจารย์ AI (1–3 คน) — สอนได้ทุกวิชาจากเอกสาร สไลด์ หรือรูปภาพ
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              อัปโหลดไฟล์ PDF ไม่จำกัดหน้า (โหลดทีละหน้าอัตโนมัติ + จำหน้าล่าสุดให้เอง) รูปภาพโจทย์ หรือวางเนื้อหาวิชาอะไรก็ได้ ตั้งทีมอาจารย์ AI ช่วยกันสอนเป็นขั้นตอน และเปิดไมค์ถามหรือสั่งเปลี่ยนสไลด์ด้วยเสียงได้ตลอดคาบ
            </p>
          </div>
          <div className="text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 shrink-0">
            {isByokActive
              ? `โหมด BYOK: ${byokCallRateLabel} · ${byokUploadRateLabel}`
              : 'อัตราเครดิต (ไม่มี BYOK): 1 คน = 1 · 2 คน = 2 · 3 คน = 3 เครดิต/30 วิ'}
          </div>
        </div>

        {/* Step 1: Upload Material / Topic */}
        <div id="tutorial-classroom-materials" className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">1. อัปโหลดเอกสารประกอบการเรียน หรือระบุหัวข้อที่อยากให้สอน</h3>
              <p className="text-xs text-slate-500">
                รองรับทุกวิชา เช่น คณิต ฟิสิกส์ ชีวะ กฎหมาย การเงิน โค้ดดิ้ง ประวัติศาสตร์ ภาษา หรือสไลด์บรรยาย PDF ไม่จำกัดหน้า
              </p>
            </div>
            <button
              type="button"
              disabled={isLoadingFile}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isLoadingFile ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4" />
              )}
              <span>{material ? 'เปลี่ยนไฟล์ PDF / รูปภาพ' : 'อัปโหลด PDF (ไม่จำกัดหน้า) หรือ รูปภาพ'}</span>
            </button>
          </div>

          {material && (
            <div className="p-3.5 rounded-xl bg-slate-50 border border-indigo-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={material.kind === 'pdf' ? material.currentPageDataUrl : material.dataUrl}
                    alt="ตัวอย่างเอกสาร"
                    className="w-14 h-16 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-bold text-slate-900 truncate">{material.fileName}</div>
                    <div className="text-xs text-slate-600 tabular-nums">
                      {material.kind === 'pdf'
                        ? `ไฟล์ PDF · ทั้งหมด ${material.numPages} หน้า (พร้อมเริ่มสอนที่หน้า ${material.currentPage} · โหลดทีละหน้าอัตโนมัติ)`
                        : 'ไฟล์รูปภาพ · พร้อมให้อาจารย์ดูและอธิบายทุกจุด'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {material.kind === 'pdf' && material.numPages > 1 && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = parseInt(pageJumpInput, 10);
                        if (!Number.isNaN(n)) void handleChangePdfPage(n, false);
                        else setPageJumpInput(String(material.currentPage));
                      }}
                      className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1"
                    >
                      <span className="text-[11px] font-semibold text-slate-600">เริ่มหน้า</span>
                      <input
                        type="number"
                        min={1}
                        max={material.numPages}
                        value={pageJumpInput}
                        onChange={(e) => setPageJumpInput(e.target.value)}
                        className="w-12 text-center py-0.5 px-1 text-xs font-bold tabular-nums rounded border border-slate-300 text-slate-900 focus:outline-none focus:border-indigo-500"
                      />
                      <span className="text-[11px] text-slate-500 tabular-nums">/ {material.numPages}</span>
                      <button
                        type="submit"
                        className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        ไป
                      </button>
                    </form>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMaterial(null);
                      setResumedPageNotice(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>ลบไฟล์</span>
                  </button>
                </div>
              </div>

              {resumedPageNotice && material.kind === 'pdf' && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                  <span className="tabular-nums">
                    เปิดต่อจากหน้าล่าสุดที่คุณเรียนค้างไว้ (หน้า {resumedPageNotice}/{material.numPages})
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleChangePdfPage(1, false)}
                    className="font-bold text-indigo-700 hover:text-indigo-900 underline cursor-pointer whitespace-nowrap"
                  >
                    กลับไปเริ่มหน้า 1
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">ชื่อวิชา หรือ หัวข้อบทเรียน</label>
              <input
                type="text"
                value={subjectTitle}
                onChange={(e) => setSubjectTitle(e.target.value)}
                placeholder="เช่น ชีววิทยา เรื่องการแบ่งเซลล์, การเงินส่วนบุคคล, กฎหมายสัญญา..."
                className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">เป้าหมายการเรียน (ไม่บังคับ)</label>
              <input
                type="text"
                value={customGoal}
                onChange={(e) => setCustomGoal(e.target.value)}
                placeholder="เช่น ติวสอบพรุ่งนี้ เน้นจุดออกสอบบ่อยและสูตรที่ต้องจำ"
                className="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700">
              วางเนื้อหา / โน้ตเพิ่มเติม (ไม่บังคับ — ใช้คู่กับไฟล์หรือใช้เดี่ยวๆ แทนไฟล์ก็ได้)
            </label>
            <textarea
              rows={3}
              value={pastedNotes}
              onChange={(e) => setPastedNotes(e.target.value)}
              placeholder="วางสรุป บทความ โจทย์ หรือสไลด์ข้อความที่อยากให้อาจารย์อธิบายละเอียด..."
              className="w-full px-3.5 py-2 text-xs sm:text-sm rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:border-indigo-400 resize-y"
            />
          </div>
        </div>

        {/* Step 2: Teaching Language & Depth */}
        <div id="tutorial-classroom-lang-depth" className="bg-white border border-slate-200 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-slate-900">2. ภาษาที่อาจารย์ใช้พูดสอน</h3>
            <div className="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100">
              {(
                [
                  { id: 'TH', label: 'ภาษาไทย (ค่าเริ่มต้น)' },
                  { id: 'EN', label: 'English' },
                  { id: 'CN', label: '中文 (ภาษาจีน)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTeachLang(opt.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    teachLang === opt.id
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-slate-900">ระดับความลึกของการสอน</h3>
            <div className="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-100">
              {(
                [
                  { id: 'easy', label: 'เข้าใจง่าย (ปูพื้นฐาน)' },
                  { id: 'standard', label: 'มาตรฐาน (ครบ + ตัวอย่าง)' },
                  { id: 'deep', label: 'เจาะลึก (เตรียมสอบ)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDepthLevel(opt.id)}
                  className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    depthLevel === opt.id
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Step 3: Team of 1-3 AI Teachers & Role Assignment */}
        <div id="tutorial-classroom-teachers" className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                3. จัดทีมอาจารย์ AI และกำหนดหน้าที่แต่ละคน (1–3 คน)
              </h3>
              <p className="text-xs text-slate-500">
                แบ่งหน้าที่ได้ชัดเจน เช่น คนที่ 1 สอนเนื้อหาละเอียด · คนที่ 2 สรุปประเด็นและคีย์เวิร์ด · คนที่ 3 ต่อยอดเคสจริง
              </p>
            </div>

            <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 shrink-0">
              {([1, 2, 3] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => setTeacherCount(cnt)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                    teacherCount === cnt
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cnt} คน{!isByokActive ? ` (${cnt} เครดิต/30วิ)` : ''}
                </button>
              ))}
            </div>
          </div>

          <div
            className={`grid gap-4 ${
              teacherCount === 1
                ? 'grid-cols-1'
                : teacherCount === 2
                ? 'grid-cols-1 md:grid-cols-2'
                : 'grid-cols-1 md:grid-cols-3'
            }`}
          >
            {activeTeachers.map((teacher, idx) => {
              const theme = TEACHER_THEME[teacher.id];
              return (
                <div
                  key={teacher.id}
                  className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-xs font-bold ${theme.accentText}`}>
                      อาจารย์คนที่ {idx + 1} ({idx === 0 ? 'อาจารย์หลัก' : 'ผู้ช่วยสอน'})
                    </span>
                    <span className="text-[11px] text-slate-500">เสียง {teacher.voiceName}</span>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">ชื่ออาจารย์</label>
                    <input
                      type="text"
                      value={teacher.name}
                      onChange={(e) => updateTeacher(teacher.id, { name: e.target.value })}
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">บทบาทหน้าที่ในห้อง</label>
                    <select
                      value={teacher.roleKey}
                      onChange={(e) =>
                        handleTeacherRoleChange(teacher.id, e.target.value as ClassroomRoleKey)
                      }
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400"
                    >
                      {CLASSROOM_ROLE_PRESETS.map((preset) => (
                        <option key={preset.key} value={preset.key}>
                          {preset.labelTh}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">คำสั่งหน้าที่เฉพาะ (แก้เพิ่มได้)</label>
                    <textarea
                      rows={2}
                      value={teacher.roleInstruction}
                      onChange={(e) => updateTeacher(teacher.id, { roleInstruction: e.target.value })}
                      className="w-full px-3 py-1.5 text-xs rounded-lg bg-white border border-slate-200 focus:outline-none focus:border-indigo-400 resize-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-slate-600">เสียงพากย์ (ไม่ซ้ำกันอัตโนมัติ)</label>
                    <select
                      value={teacher.voiceName}
                      onChange={(e) =>
                        handleTeacherVoiceChange(teacher.id, e.target.value as DuoVoiceName)
                      }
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
              );
            })}
          </div>

          {/* Footer CTA */}
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              {isByokActive ? (
                <span className="font-semibold text-emerald-700">
                  เชื่อมต่อ BYOK แล้ว — เปิดห้องเรียนอาจารย์ {teacherCount} คน ({byokCallRateLabel} · {byokUploadRateLabel})
                </span>
              ) : (
                <span>
                  สำหรับผู้ที่ไม่ได้เชื่อมต่อ BYOK: อาจารย์ {teacherCount} คน ={' '}
                  <strong className="text-slate-900 tabular-nums">{teacherCount} เครดิต / 30 วิ</strong> (กดพักไม่หักเพิ่ม • ต่อสายอัตโนมัติไม่หลุดกลางคัน)
                </span>
              )}
            </div>

            <button
              id="tutorial-classroom-start-btn"
              type="button"
              onClick={() => void handleStartClassroom()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm whitespace-nowrap shrink-0 cursor-pointer"
            >
              <GraduationCap className="w-4 h-4" />
              <span>เริ่มเปิดห้องเรียนอาจารย์ AI ({teacherCount} คน)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
