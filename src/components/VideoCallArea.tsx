import React, { useState, useEffect, useRef, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, Video, VideoOff, PhoneOff, Phone, Edit3, Type, Settings2, PlayCircle, Loader2, RefreshCcw, MonitorUp, MonitorOff, Plus, Minus, ImagePlus, Trash2, ChevronLeft, ChevronRight, Maximize2, Minimize2, Clock, Key, X, Sparkles, FileText, ZoomIn, ZoomOut, RotateCcw, CheckCircle2, Circle, Compass, HelpCircle, MapPin, MessageSquare, Volume1, Award, Users, GraduationCap } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import HanziWriter from 'hanzi-writer';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';
import { auth } from '../firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { FullscreenSnipButton } from './snip/ScreenSnipTranslator';
import { applyServerSubscriptionSnapshot, loadUserSubscription, getTotalCredits } from '../services/subscriptionService';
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
import { getFirebaseAuthHeaders, getFirebaseIdToken, openLoginModal } from '../services/authHeaders';
import { isAdminEmail, isSuperAdminEmail } from '../types/subscription';
import { emitAppLiveTranscript } from '../services/appSpeechBus';
import { showAlert } from './AppDialogProvider';
import {
  loadAllRoleplayProgress,
  saveRoleplayMissionProgress,
  RoleplayProgressRecord,
} from '../services/userPersistence';
import {
  ALL_ROLEPLAY_MISSIONS,
  getNextMission,
  RoleplayCallConfig,
  RoleplayCorrectionStyle,
  RoleplayMission,
  RoleplayReportData,
} from '../data/roleplay';
import { RoleplayLobby } from './roleplay/RoleplayLobby';
import { RoleplayBriefingModal } from './roleplay/RoleplayBriefingModal';
import { CustomMissionModal } from './roleplay/CustomMissionModal';
import { RoleplayReportModal } from './roleplay/RoleplayReportModal';
import { playObjectiveChime } from './roleplay/ttsHelper';
import InsufficientCreditsModal from './InsufficientCreditsModal';
import ByokQuotaFallbackModal, { QuotaFallbackReason } from './ByokQuotaFallbackModal';
import { DuoStudioArea } from './DuoStudioArea';
import { ClassroomStudioArea } from './ClassroomStudioArea';
import { DualDevicePersonaConfig } from '../data/duoScenarios';
import {
  extractPdfPageText,
  getSavedPdfPage,
  savePdfPageBookmark,
} from '../utils/documentUploadHelper';
import {
  attachStudySheetToCallHistory,
  saveCallHistoryEntry,
} from '../services/callHistoryService';
import type { CallHistoryStudySheet } from '../types/callHistory';
import { emitTutorialContext } from '../utils/tutorialContext';
import {
  TUTOR_PERSONA_MAP,
  getEffectiveTutorName,
  type TutorCustomProfile,
} from '../data/tutorPersonas';
import {
  loadLocalTutorProfile,
  loadTutorProfile,
  saveTutorProfile,
} from '../services/tutorProfileService';
import { TutorCustomizerModal } from './call/TutorCustomizerModal';
import {
  JumpToLatestButton,
  TranscriptScrollModeToggle,
  useTranscriptAutoScroll,
} from './call/TranscriptScrollControls';
import {
  acquireLiveSessionLock,
  releaseLiveSessionLock,
  forceStopActiveLiveSession,
  subscribeLiveSessionLock,
  type ActiveLiveSessionInfo,
} from '../utils/liveSessionLock';

function buildRoleplayStudySheet(
  mission: RoleplayMission,
  data: RoleplayReportData
): CallHistoryStudySheet {
  const objLines = (data.objectivesText || mission.objectives || []).map(
    (txt, idx) => `${data.completedObjectives?.[idx] ? 'ผ่าน' : 'ยังไม่ครบ'}: ${txt}`
  );
  const improvementLines = (data.improvements || []).map(
    (imp) => `พูดว่า "${imp.said}" → ปรับให้เป็นธรรมชาติขึ้น: "${imp.better}" (${imp.explanationTh})`
  );
  const stars = Math.max(0, Math.min(3, Number(data.stars) || 0));
  return {
    title: `${mission.titleTh} (${data.overallScore}/100 · ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)})`,
    overview: data.summaryTh || `สรุปผลภารกิจ ${mission.titleTh} คะแนนรวม ${data.overallScore}/100`,
    keyTakeaways: [...objLines, ...improvementLines].slice(0, 12),
    vocabularyOrTerms: (data.keyVocab || []).map((v) => ({
      term: v.pinyin ? `${v.word} (${v.pinyin})` : v.word,
      meaning: v.meaningTh,
    })),
  };
}

export type AvatarState = 
  | 'idle'
  | 'talking'
  | 'listening'
  | 'greeting'
  | 'celebrating'
  | 'confused'
  | 'agreeing'
  | 'dancing';

// Configure pdfjs worker
pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;


function ChineseCharacters({ word }: { word: string }) {
  const chars = word.split('');
  
  // Decide size based on string length to fit up to 50 characters nicely
  let size = 120;
  if (chars.length > 20) {
    size = 40;
  } else if (chars.length > 10) {
    size = 60;
  } else if (chars.length > 6) {
    size = 80;
  }

  return (
    <div className="flex gap-1 md:gap-2 justify-center flex-wrap leading-tight">
      {chars.map((char, index) => {
        const isChinese = /[\u4e00-\u9fa5]/.test(char);
        if (isChinese) {
          return <HanziChar key={`${char}-${index}`} char={char} size={size} />;
        } else {
          return (
            <div 
              key={`${char}-${index}`} 
              className="flex items-center justify-center font-bold text-gray-900"
              style={{ width: size, height: size, fontSize: size * 0.7, flexShrink: 0 }}
            >
              {char}
            </div>
          );
        }
      })}
    </div>
  )
}

const HanziChar: React.FC<{ char: string; size: number }> = ({ char, size }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    ref.current.innerHTML = '';
    const writer = HanziWriter.create(ref.current, char, {
      width: size,
      height: size,
      padding: size * 0.05,
      strokeAnimationSpeed: 1,
      delayBetweenStrokes: 50,
      showOutline: true,
      radicalColor: '#166534',
    });
    writer.loopCharacterAnimation();
  }, [char, size]);

  return <div ref={ref} className="bg-white rounded-md shadow-sm border border-gray-200" style={{ width: size, height: size, flexShrink: 0 }} />;
}

function pcmToBase64(pcmData: Float32Array): string {
  const buffer = new ArrayBuffer(pcmData.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < pcmData.length; i++) {
    let s = Math.max(-1, Math.min(1, pcmData[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(i * 2, s, true);
  }
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToPcm(base64: string): Float32Array {
  const binary = atob(base64);
  const pcm = new Float32Array(binary.length / 2);
  const view = new DataView(new ArrayBuffer(2));
  for (let i = 0; i < pcm.length; i++) {
    view.setUint8(0, binary.charCodeAt(i * 2));
    view.setUint8(1, binary.charCodeAt(i * 2 + 1));
    pcm[i] = view.getInt16(0, true) / 32768;
  }
  return pcm;
}

interface BoardItem {
  word: string;
  pinyin?: string;
  meaning: string;
  example?: string;
}

interface BoardData {
  items: BoardItem[];
}

export default function VideoCallArea({
  activeLang,
  askWord,
  clearAskWord,
  askPdfUrl,
  clearAskPdfUrl,
  hasFullPageAccess = false,
  onLiveCallActiveChange,
  onOpenSubscription
}: {
  activeLang: 'EN' | 'CN' | 'TH';
  askWord?: string | null;
  clearAskWord?: () => void;
  askPdfUrl?: string | null;
  clearAskPdfUrl?: () => void;
  hasFullPageAccess?: boolean;
  onLiveCallActiveChange?: (isLive: boolean) => void;
  onOpenSubscription?: (initialTab?: 'tiers' | 'topup' | 'lifetime') => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const [isMicOn, setIsMicOn] = useState(true);
  // Default camera closed as requested: 1 credit = 30 seconds voice call
  const [isVidOn, setIsVidOn] = useState(false);
  const [showInsufficientModal, setShowInsufficientModal] = useState(false);
  const [isLiveConnected, setIsLiveConnected] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [callStatusMsg, setCallStatusMsg] = useState<string | null>(null);
  const [boardData, setBoardData] = useState<BoardData | null>(null);

  const [isCalling, setIsCalling] = useState(false);
  const [isSeriousMode, setIsSeriousMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('polyglot_serious_mode') === 'true';
    }
    return false;
  });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('polyglot_serious_mode', isSeriousMode ? 'true' : 'false');
    }
  }, [isSeriousMode]);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [reconnectTrigger, setReconnectTrigger] = useState(0);
  const [avatarState, setAvatarState] = useState<AvatarState>('idle');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [transcripts, setTranscripts] = useState<{ id: string, role: 'user' | 'model', text: string }[]>([]);
  const [isCcEnabled, setIsCcEnabled] = useState(false);

  const lastCcTranscript = transcripts[transcripts.length - 1];
  const ccContentKey = `${transcripts.length}:${lastCcTranscript?.id ?? ''}:${lastCcTranscript?.text.length ?? 0}`;
  const ccScroll = useTranscriptAutoScroll({
    contentKey: ccContentKey,
    messageCount: transcripts.length,
    enabled: isCalling && isCcEnabled,
  });


  const [isDocBoardOpen, setIsDocBoardOpen] = useState(true);
  const [docImageObj, setDocImageObj] = useState<HTMLImageElement | null>(null);
  const [docImageBase64, setDocImageBase64] = useState<string | null>(null);
  const [docImageError, setDocImageError] = useState(false);
  
  // PDF States (Unlimited pages on-demand + Auto-Resume Bookmark + Voice Slide Control)
  const [docPdfFile, setDocPdfFile] = useState<File | string | null>(null);
  const [docPdfPage, setDocPdfPage] = useState<number>(1);
  const [docPdfInputPage, setDocPdfInputPage] = useState<string>('1');
  const [docPdfNumPages, setDocPdfNumPages] = useState<number>(0);
  const [pdfResumeNotice, setPdfResumeNotice] = useState<number | null>(null);
  const [isPdfFullscreen, setIsPdfFullscreen] = useState(false);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfPageContainerRef = useRef<HTMLDivElement | null>(null);
  const lastDocImagePayloadRef = useRef<{ data: string; mimeType: string } | null>(null);
  const docPdfFileRef = useRef<File | string | null>(null);
  const docPdfPageRef = useRef<number>(1);
  const docPdfNumPagesRef = useRef<number>(0);
  const cachedPdfDocRef = useRef<{ source: File | string; pdf: any } | null>(null);

  useEffect(() => { docPdfFileRef.current = docPdfFile; }, [docPdfFile]);
  useEffect(() => { docPdfPageRef.current = docPdfPage; }, [docPdfPage]);
  useEffect(() => { docPdfNumPagesRef.current = docPdfNumPages; }, [docPdfNumPages]);

  const goToPdfPage = (targetPage: number) => {
    const total = docPdfNumPagesRef.current || docPdfNumPages;
    if (!total) return;
    const clamped = Math.max(1, Math.min(targetPage, total));
    docPdfPageRef.current = clamped;
    setDocPdfPage(clamped);
    setDocPdfInputPage(String(clamped));
    setPdfResumeNotice(null);
    const activeFile = docPdfFileRef.current;
    if (activeFile instanceof File) {
      savePdfPageBookmark(activeFile.name, activeFile.size, clamped);
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'doc_page_change', page: clamped }));
    }
  };

  const [docOverlayText, setDocOverlayText] = useState<string>('');
  const [docScale, setDocScale] = useState(1);
  const [docPan, setDocPan] = useState({ x: 0, y: 0 });
  const [isDraggingDoc, setIsDraggingDoc] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const docImageRef = useRef<HTMLImageElement | null>(null);

  const isMicOnRef = useRef(isMicOn);
  const isVidOnRef = useRef(isVidOn);
  const isLiveConnectedRef = useRef(isLiveConnected);
  const isCallingRef = useRef(isCalling);
  const isDocBoardOpenRef = useRef(isDocBoardOpen);
  const getOrCreateClientId = () => {
    if (typeof window === 'undefined') return 'default';
    let id = localStorage.getItem('ai_tutor_client_id');
    if (!id) {
       id = Math.random().toString(36).substring(2, 15);
       localStorage.setItem('ai_tutor_client_id', id);
    }
    return id;
  };
  const clientIdRef = useRef(getOrCreateClientId());

  const [callDurationSeconds, setCallDurationSeconds] = useState(0);
  const [userSub, setUserSub] = useState<any>(null);
  const [isByokActive, setIsByokActive] = useState<boolean>(hasActiveByokKey());
  const isByokActiveRef = useRef(isByokActive);
  const [isTestingBannerDismissed, setIsTestingBannerDismissed] = useState(false);

  useEffect(() => { isByokActiveRef.current = isByokActive; }, [isByokActive]);
  useEffect(() => { isMicOnRef.current = isMicOn; }, [isMicOn]);
  useEffect(() => {
    const prevVidOn = isVidOnRef.current;
    isVidOnRef.current = isVidOn;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'video_state', enabled: isVidOn }));
    }
    // For non-BYOK credit calls, toggling camera ON/OFF immediately starts a fresh 30s billing cycle
    if (isCallingRef.current && prevVidOn !== isVidOn && !isByokActiveRef.current) {
      setCallDurationSeconds(0);
    }
  }, [isVidOn]);
  useEffect(() => { isLiveConnectedRef.current = isLiveConnected; }, [isLiveConnected]);
  useEffect(() => { isDocBoardOpenRef.current = isDocBoardOpen; }, [isDocBoardOpen]);
  useEffect(() => { 
    isCallingRef.current = isCalling; 
    if (!isCalling) {
      setBoardData(null); 
      setIsLiveConnected(false);
      setCallStatusMsg(null);
      lastHandledAskWordRef.current = null;
      setTranscripts([]);
      setIsCcEnabled(false);
    } else {
      setIsLiveConnected(false);
      setCallError(null);
      setCallStatusMsg('กำลังเชื่อมต่อสายกับ AI...');
      setIsCcEnabled(false);
    }
  }, [isCalling]);

  // === REAL-LIFE ROLEPLAY MISSIONS, AI DUO STUDIO & AI CLASSROOM STATE ===
  const roleplayLang: 'EN' | 'CN' = activeLang === 'CN' ? 'CN' : 'EN';
  const [callMode, setCallMode] = useState<'free_talk' | 'roleplay' | 'duo' | 'classroom'>('free_talk');
  const [showTutorCustomizer, setShowTutorCustomizer] = useState(false);
  const [tutorProfile, setTutorProfile] = useState<TutorCustomProfile>(() =>
    loadLocalTutorProfile(activeLang, hasFullPageAccess)
  );
  const tutorProfileRef = useRef<TutorCustomProfile>(tutorProfile);
  useEffect(() => {
    tutorProfileRef.current = tutorProfile;
  }, [tutorProfile]);
  useEffect(() => {
    let cancelled = false;
    setTutorProfile(loadLocalTutorProfile(activeLang, hasFullPageAccess));
    void loadTutorProfile(activeLang, hasFullPageAccess).then((loaded) => {
      if (!cancelled) setTutorProfile(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [activeLang, hasFullPageAccess]);
  const [isDuoLiveActive, setIsDuoLiveActive] = useState(false);
  const [isClassroomLiveActive, setIsClassroomLiveActive] = useState(false);
  const isAnyLiveCallActive = isCalling || isDuoLiveActive || isClassroomLiveActive;
  useEffect(() => {
    onLiveCallActiveChange?.(isAnyLiveCallActive);
  }, [isAnyLiveCallActive, onLiveCallActiveChange]);
  const [activeDualDeviceConfig, setActiveDualDeviceConfig] = useState<DualDevicePersonaConfig | null>(null);
  const activeDualDeviceConfigRef = useRef<DualDevicePersonaConfig | null>(null);
  const [roleplayProgressMap, setRoleplayProgressMap] = useState<Record<string, RoleplayProgressRecord>>({});
  const [isLoadingRoleplayProgress, setIsLoadingRoleplayProgress] = useState(false);
  const [briefingMission, setBriefingMission] = useState<RoleplayMission | null>(null);
  const [showCustomMissionModal, setShowCustomMissionModal] = useState(false);
  const [activeRoleplayConfig, setActiveRoleplayConfig] = useState<RoleplayCallConfig | null>(null);
  const [showMidCallBriefing, setShowMidCallBriefing] = useState(false);
  const [roleplayObjectives, setRoleplayObjectives] = useState<[boolean, boolean, boolean]>([false, false, false]);
  const [roleplayObjectiveToast, setRoleplayObjectiveToast] = useState<string | null>(null);
  const [isRequestingHint, setIsRequestingHint] = useState(false);
  const [isRequestingSlower, setIsRequestingSlower] = useState(false);

  // Post-call Report Card state (Free summary first + optional AI upgrade)
  const [reportMission, setReportMission] = useState<RoleplayMission | null>(null);
  const [reportData, setReportData] = useState<RoleplayReportData | null>(null);
  const [reportFreeData, setReportFreeData] = useState<RoleplayReportData | null>(null);
  const [reportAiData, setReportAiData] = useState<RoleplayReportData | null>(null);
  const [reportSnapshot, setReportSnapshot] = useState<{
    mission: RoleplayMission;
    lang: 'EN' | 'CN';
    transcript: Array<{ role: 'user' | 'model'; text: string }>;
    completedObjectives: [boolean, boolean, boolean];
    durationSeconds: number;
  } | null>(null);
  const [isReportLoading, setIsReportLoading] = useState(false);
  const [isReportAiUpgrading, setIsReportAiUpgrading] = useState(false);
  const [reportAiError, setReportAiError] = useState<string | null>(null);
  const [reportFallbackModal, setReportFallbackModal] = useState<{
    isOpen: boolean;
    reason: QuotaFallbackReason;
  } | null>(null);
  const [isReportCreditBusy, setIsReportCreditBusy] = useState(false);
  const [reportSavedToCloud, setReportSavedToCloud] = useState(false);

  // Refs for reading fresh values during call lifecycle / disconnect
  const activeRoleplayConfigRef = useRef<RoleplayCallConfig | null>(null);
  const roleplayObjectivesRef = useRef<[boolean, boolean, boolean]>([false, false, false]);
  const transcriptsRef = useRef<{ id: string; role: 'user' | 'model'; text: string }[]>([]);
  const callDurationSecondsRef = useRef(0);
  const callStartedAtRef = useRef(0);
  const activeCallHistoryIdRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => { transcriptsRef.current = transcripts; }, [transcripts]);
  useEffect(() => { callDurationSecondsRef.current = callDurationSeconds; }, [callDurationSeconds]);
  useEffect(() => { roleplayObjectivesRef.current = roleplayObjectives; }, [roleplayObjectives]);

  useEffect(() => {
    const sub = activeRoleplayConfig
      ? 'roleplay'
      : activeDualDeviceConfig
      ? 'duo'
      : callMode;
    emitTutorialContext('call', sub);
  }, [callMode, activeRoleplayConfig, activeDualDeviceConfig]);

  // Load Roleplay progress from Firebase + localStorage whenever language or auth user changes
  useEffect(() => {
    let cancelled = false;
    const refreshProgress = async () => {
      setIsLoadingRoleplayProgress(true);
      try {
        const data = await loadAllRoleplayProgress(roleplayLang);
        if (!cancelled) setRoleplayProgressMap(data);
      } finally {
        if (!cancelled) setIsLoadingRoleplayProgress(false);
      }
    };
    refreshProgress();
    const unsub = onAuthStateChanged(auth, () => {
      refreshProgress();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [roleplayLang]);

  useEffect(() => {
    loadUserSubscription().then(setUserSub);
    const handleSubUpdate = () => {
      loadUserSubscription().then(setUserSub);
    };
    const handleByokUpdate = () => {
      setIsByokActive(hasActiveByokKey());
    };
    window.addEventListener('subscription_updated', handleSubUpdate);
    window.addEventListener('byok_key_updated', handleByokUpdate);
    return () => {
      window.removeEventListener('subscription_updated', handleSubUpdate);
      window.removeEventListener('byok_key_updated', handleByokUpdate);
    };
  }, []);

  const currentUser = auth.currentUser;
  const isSuperAdmin = isSuperAdminEmail(currentUser?.email);
  const isAdmin = isAdminEmail(currentUser?.email);
  const isRegularAdmin = isAdmin && !isSuperAdmin;
  const activeRates = getByokCallRates(
    userSub?.tier || 'FREE',
    isRegularAdmin,
    Boolean(userSub?.lifetimeByokUnlimited)
  );

  // Live Call duration clock (authoritative 30s credit metering runs strictly on the server over /live WS;
  // restarts from 00:00 when toggling camera in non-BYOK mode to match the immediate new 30s billing cycle)
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    if (isCalling) {
      setCallDurationSeconds(0);
      timer = setInterval(() => {
        setCallDurationSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      setCallDurationSeconds(0);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [isCalling]);

  const formatCallTime = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const [liveLockConflict, setLiveLockConflict] = useState<ActiveLiveSessionInfo | null>(null);
  const handleEndCallRef = useRef<() => void>(() => {});

  useEffect(() => {
    return subscribeLiveSessionLock((session) => {
      if (session && session.owner !== 'video_call') {
        setLiveLockConflict(session);
      } else {
        setLiveLockConflict(null);
      }
    });
  }, []);

  useEffect(() => {
    if (!isCalling) {
      releaseLiveSessionLock('video_call');
    }
  }, [isCalling]);

  useEffect(() => {
    return () => {
      releaseLiveSessionLock('video_call');
    };
  }, []);

  const startCallWithCreditCheck = async (forceSwitch = false): Promise<boolean> => {
    setCallError(null);
    authRetryAttemptedRef.current = false;

    if (forceSwitch) {
      forceStopActiveLiveSession();
    }

    const lock = acquireLiveSessionLock('video_call', () => {
      handleEndCallRef.current();
    });
    if (!lock.ok) {
      setCallError(
        `ไม่สามารถเริ่มวิดีโอคอลได้ เพราะกำลังใช้งาน "${lock.active.labelTh}" อยู่ กรุณาวางสายที่ค้างอยู่ก่อนครับ`
      );
      return false;
    }

    // Unlock / pre-warm AudioContext synchronously inside the user's click gesture (critical for iOS Safari & Chrome autoplay policy)
    try {
      if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
        const outCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
        outputAudioCtxRef.current = outCtx;
        nextStartTimeRef.current = 0;
        const gainNode = outCtx.createGain();
        gainNode.gain.value = 0;
        gainNode.connect(outCtx.destination);
        const osc = outCtx.createOscillator();
        osc.connect(gainNode);
        osc.start();
        silenceOscillatorRef.current = osc;
      }
      if (outputAudioCtxRef.current.state === 'suspended') {
        outputAudioCtxRef.current.resume().catch(() => {});
      }
    } catch {}

    const user = auth.currentUser;
    if (!user) {
      releaseLiveSessionLock('video_call');
      openLoginModal();
      return false;
    }
    const sub = await loadUserSubscription();
    const byokActive = hasActiveByokKey();
    const isSuperAdminUser = isSuperAdminEmail(user?.email);
    const isRegularAdminUser = isAdminEmail(user?.email) && !isSuperAdminUser;
    const rates = getByokCallRates(sub.tier, isRegularAdminUser, Boolean(sub.lifetimeByokUnlimited));

    // Unlimited BYOK tiers (Plus, Testing 1-month, Ultra, Regular Admin) require 0 credits; metered tiers require 1 credit to start
    const isUnlimited = byokActive && rates.isCallUnlimited;
    const minRequired = isUnlimited ? 0 : 1;
    if (getTotalCredits(sub) < minRequired) {
      releaseLiveSessionLock('video_call');
      setShowInsufficientModal(true);
      return false;
    }
    // Always start call with camera OFF
    setIsVidOn(false);
    isVidOnRef.current = false;
    setIsCcEnabled(false);
    if (stream) {
      stream.getVideoTracks().forEach(track => {
        track.enabled = false;
      });
    }
    callStartedAtRef.current = Date.now();
    activeCallHistoryIdRef.current = null;
    setIsCalling(true);
    return true;
  };

  const handleStartRoleplayCall = async (
    mission: RoleplayMission,
    options: { assistMode: boolean; correctionStyle: RoleplayCorrectionStyle }
  ) => {
    const config: RoleplayCallConfig = {
      mission,
      assistMode: options.assistMode,
      correctionStyle: options.correctionStyle,
    };
    activeRoleplayConfigRef.current = config;
    setActiveRoleplayConfig(config);
    setRoleplayObjectives([false, false, false]);
    roleplayObjectivesRef.current = [false, false, false];
    setRoleplayObjectiveToast(null);
    setShowMidCallBriefing(false);
    setBriefingMission(null);
    setIsDocBoardOpen(false);
    setBoardData(null);

    const started = await startCallWithCreditCheck();
    if (!started) {
      activeRoleplayConfigRef.current = null;
      setActiveRoleplayConfig(null);
    } else {
      setAvatarState('greeting');
    }
  };

  const handleStartDualDeviceCall = async (config: DualDevicePersonaConfig) => {
    activeRoleplayConfigRef.current = null;
    setActiveRoleplayConfig(null);
    activeDualDeviceConfigRef.current = config;
    setActiveDualDeviceConfig(config);
    setIsDocBoardOpen(false);
    setBoardData(null);

    const started = await startCallWithCreditCheck();
    if (!started) {
      activeDualDeviceConfigRef.current = null;
      setActiveDualDeviceConfig(null);
    } else {
      setAvatarState(config.speakFirst ? 'greeting' : 'listening');
    }
  };

  const handleRequestRoleplayHint = () => {
    const rpConfig = activeRoleplayConfigRef.current;
    if (!rpConfig || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || isRequestingHint) return;
    const remaining = rpConfig.mission.objectivesEn.filter((_, i) => !roleplayObjectivesRef.current[i]);
    wsRef.current.send(
      JSON.stringify({
        type: 'roleplay_request_hint',
        remainingObjectives: remaining,
      })
    );
    setIsRequestingHint(true);
    window.setTimeout(() => setIsRequestingHint(false), 3000);
  };

  const handleRequestSpeakSlower = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || isRequestingSlower) return;
    wsRef.current.send(JSON.stringify({ type: 'roleplay_speak_slower' }));
    setIsRequestingSlower(true);
    window.setTimeout(() => setIsRequestingSlower(false), 2500);
  };

  const handleEndCall = () => {
    const rpConfig = activeRoleplayConfigRef.current;
    const dualConfig = activeDualDeviceConfigRef.current;
    const snapshotTranscript = [...transcriptsRef.current];
    const snapshotObjectives: [boolean, boolean, boolean] = [
      Boolean(roleplayObjectivesRef.current[0]),
      Boolean(roleplayObjectivesRef.current[1]),
      Boolean(roleplayObjectivesRef.current[2]),
    ];
    const snapshotDuration = callDurationSecondsRef.current;
    const endedAt = Date.now();
    const startedAt =
      callStartedAtRef.current > 0
        ? callStartedAtRef.current
        : Math.max(0, endedAt - snapshotDuration * 1000);
    const totalDurationSeconds = Math.max(
      snapshotDuration,
      Math.round((endedAt - startedAt) / 1000)
    );
    callStartedAtRef.current = 0;

    activeRoleplayConfigRef.current = null;
    setActiveRoleplayConfig(null);
    activeDualDeviceConfigRef.current = null;
    setActiveDualDeviceConfig(null);
    setShowMidCallBriefing(false);
    setRoleplayObjectiveToast(null);

    setIsCalling(false);
    releaseLiveSessionLock('video_call');
    setIsCcEnabled(false);
    setAvatarState('idle');
    clearAskWord?.();
    clearAskPdfUrl?.();

    const nonEmptyTurns = snapshotTranscript.filter((t) => t.text.trim().length > 0);

    // If ending a Roleplay mission call, auto-save call history + generate 0-credit Free Summary first
    if (rpConfig) {
      const mission = rpConfig.mission;
      const cleanTranscript = snapshotTranscript.map((t) => ({ role: t.role, text: t.text }));
      const historyId = `roleplay_${startedAt}_${Math.random().toString(36).slice(2, 7)}`;
      activeCallHistoryIdRef.current = historyId;

      if (nonEmptyTurns.length >= 1 || totalDurationSeconds >= 8) {
        void saveCallHistoryEntry({
          id: historyId,
          mode: 'roleplay',
          lang: roleplayLang,
          title: mission.titleTh || mission.titleEn,
          startedAt,
          endedAt,
          durationSeconds: totalDurationSeconds,
          participantSummary: `${mission.aiRoleName} (${mission.aiRoleTitleTh})`,
          coveredTopics: [mission.location, ...mission.objectives].filter(Boolean),
          transcript: nonEmptyTurns.map((t) => ({
            speaker: t.role === 'user' ? 'คุณ' : mission.aiRoleName,
            roleTag: t.role === 'user' ? 'คุณ' : 'AI Roleplay',
            text: t.text,
            isUser: t.role === 'user',
          })),
        });
      }

      setReportMission(mission);
      setReportData(null);
      setReportFreeData(null);
      setReportAiData(null);
      setReportAiError(null);
      setReportFallbackModal(null);
      setReportSnapshot({
        mission,
        lang: roleplayLang,
        transcript: cleanTranscript,
        completedObjectives: snapshotObjectives,
        durationSeconds: totalDurationSeconds,
      });
      setIsReportLoading(true);
      setReportSavedToCloud(false);

      (async () => {
        try {
          const resp = await fetch('/api/roleplay-report', {
            method: 'POST',
            headers: await getFirebaseAuthHeaders(),
            body: JSON.stringify({
              mission,
              lang: roleplayLang,
              transcript: cleanTranscript,
              completedObjectives: snapshotObjectives,
              durationSeconds: totalDurationSeconds,
              useByokQuota: false,
              paidCallWithCredits: false,
              paidWithCredits: false,
            }),
          });
          const data: RoleplayReportData = await resp.json();
          setReportFreeData(data);
          setReportData(data);

          if (data && (nonEmptyTurns.length >= 1 || totalDurationSeconds >= 8)) {
            void attachStudySheetToCallHistory(historyId, buildRoleplayStudySheet(mission, data));
          }

          if (!mission.isCustom && data) {
            const savedRecord = await saveRoleplayMissionProgress({
              missionId: mission.id,
              lang: roleplayLang,
              stars: data.stars,
              score: data.overallScore,
              objectivesCompletedCount: data.completedObjectives.filter(Boolean).length,
              isCustom: mission.isCustom,
            });
            if (savedRecord) {
              setReportSavedToCloud(true);
              setRoleplayProgressMap((prev) => ({
                ...prev,
                [mission.id]: savedRecord,
              }));
            }
          }
        } catch (err) {
          console.error('[Roleplay Report] Failed to fetch free report:', err);
          const objCount = snapshotObjectives.filter(Boolean).length;
          const fallbackScore = objCount === 3 ? 85 : objCount === 2 ? 70 : objCount === 1 ? 55 : 40;
          const stars = objCount === 3 ? 3 : objCount === 2 ? 2 : objCount === 1 ? 1 : 0;
          const localFallback: RoleplayReportData = {
            missionId: mission.id,
            missionTitle: mission.titleTh,
            lang: roleplayLang,
            durationSeconds: totalDurationSeconds,
            completedObjectives: snapshotObjectives,
            objectivesText: mission.objectives,
            stars,
            overallScore: fallbackScore,
            metrics: {
              fluency: fallbackScore,
              grammar: fallbackScore,
              vocabulary: fallbackScore,
              naturalness: fallbackScore,
            },
            summaryTh:
              'สรุปผลตามภารกิจเรียบร้อยครับ! คุณสามารถเลือก "ใช้ AI วิเคราะห์ลึก" เพื่อดูคำแนะนำละเอียดและประโยคอัพเกรดได้ทันทีครับ',
            improvements: [],
            keyVocab: [],
            usedAiAnalysis: false,
          };
          setReportFreeData(localFallback);
          setReportData(localFallback);
        } finally {
          setIsReportLoading(false);
        }
      })();
      return;
    }

    // Auto-record Dual-Device AI Duo call or Tab 1 Free Talk call into Study Notebook Call History
    if (nonEmptyTurns.length >= 1 || totalDurationSeconds >= 10) {
      if (dualConfig) {
        void saveCallHistoryEntry({
          id: `duo_dual_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
          mode: 'duo_studio',
          lang: dualConfig.lang,
          title: dualConfig.topic.slice(0, 64) || `${dualConfig.selfName} & ${dualConfig.partnerName}`,
          startedAt,
          endedAt,
          durationSeconds: totalDurationSeconds,
          participantSummary: `${dualConfig.selfName} & ${dualConfig.partnerName} (2 เครื่อง)`,
          coveredTopics: [dualConfig.topic].filter(Boolean),
          transcript: nonEmptyTurns.map((t) => ({
            speaker: t.role === 'user' ? dualConfig.partnerName : dualConfig.selfName,
            roleTag: t.role === 'user' ? 'เครื่องคู่' : 'AI เครื่องนี้',
            text: t.text,
            isUser: t.role === 'user',
          })),
        });
      } else {
        const activeDocFile = docPdfFileRef.current;
        const docName = activeDocFile instanceof File ? activeDocFile.name : undefined;
        const defaultTitle = docName
          ? `คุยอิสระประกอบเอกสาร: ${docName}`
          : activeLang === 'CN'
          ? 'คุยอิสระภาษาจีนกับครู AI'
          : activeLang === 'TH'
          ? 'คุยอิสระภาษาไทยกับครู AI'
          : 'คุยอิสระภาษาอังกฤษกับครู AI';
        void saveCallHistoryEntry({
          id: `freetalk_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
          mode: 'free_talk',
          lang: activeLang,
          title: defaultTitle,
          startedAt,
          endedAt,
          durationSeconds: totalDurationSeconds,
          participantSummary: activeLang === 'CN' ? 'ครู AI ภาษาจีน' : 'ครู AI ส่วนตัว',
          docFileName: docName,
          coveredTopics: docName ? [docName] : [],
          transcript: nonEmptyTurns.map((t) => ({
            speaker: t.role === 'user' ? 'คุณ' : 'ครู AI',
            roleTag: t.role === 'user' ? 'คุณ' : 'AI Tutor',
            text: t.text,
            isUser: t.role === 'user',
          })),
        });
      }
    }
  };
  handleEndCallRef.current = handleEndCall;

  const handleRequestAiRoleplayReport = async (paidWithCredits = false) => {
    if (!reportSnapshot) return;
    setReportAiError(null);

    // If AI report was already generated for this call, toggle back to it for 0 cost
    if (reportAiData) {
      setReportData(reportAiData);
      return;
    }

    if (!auth.currentUser) {
      openLoginModal();
      return;
    }

    // Check minimum speech before spending BYOK quota or 1 credit
    const userTurns = reportSnapshot.transcript.filter((t) => t.role === 'user');
    const userJoined = userTurns.map((t) => t.text).join(' ').trim();
    const tokenCount =
      reportSnapshot.lang === 'CN'
        ? userJoined.replace(/\s+/g, '').length
        : userJoined.split(/\s+/).filter(Boolean).length;
    if (userTurns.length === 0 || tokenCount < 4) {
      setReportAiError(
        'รอบนี้ยังมีข้อความเสียงของคุณน้อยเกินไปสำหรับการวิเคราะห์ด้วย AI (ยังไม่ได้หักเครดิตหรือสิทธิ์รายวันครับ)'
      );
      return;
    }

    const activeByokKey = getStoredByokKey();
    const reportQuota = getByokQuotaStatus('roleplay_report');

    if (!paidWithCredits) {
      if (!activeByokKey || !reportQuota.hasKey) {
        setReportFallbackModal({ isOpen: true, reason: 'no_byok_credit_confirm' });
        return;
      }
      if (!reportQuota.canUseFree) {
        setReportFallbackModal({ isOpen: true, reason: 'byok_daily_exhausted' });
        return;
      }
    } else {
      const sub = await loadUserSubscription();
      if (getTotalCredits(sub) < 1) {
        setReportFallbackModal({ isOpen: true, reason: 'insufficient_credits' });
        return;
      }
      setIsReportCreditBusy(true);
    }

    setIsReportAiUpgrading(true);
    try {
      const resp = await fetch('/api/roleplay-report', {
        method: 'POST',
        headers: await getFirebaseAuthHeaders(),
        body: JSON.stringify({
          mission: reportSnapshot.mission,
          lang: reportSnapshot.lang,
          transcript: reportSnapshot.transcript,
          completedObjectives: reportSnapshot.completedObjectives,
          durationSeconds: reportSnapshot.durationSeconds,
          useByokQuota: !paidWithCredits,
          byokKey: !paidWithCredits ? activeByokKey : undefined,
          paidWithCredits,
          paidCallWithCredits: paidWithCredits,
        }),
      });
      const data: any = await resp.json().catch(() => ({}));

      if (!resp.ok || !data?.usedAiAnalysis) {
        if (resp.status === 402 || data?.insufficientCredits) {
          if (data?.subscription) applyServerSubscriptionSnapshot(data.subscription);
          setReportFallbackModal({ isOpen: true, reason: 'insufficient_credits' });
        } else if (!paidWithCredits && data?.byokInvalidKey) {
          setReportFallbackModal({ isOpen: true, reason: 'no_byok_credit_confirm' });
          setReportAiError('คีย์ BYOK ไม่ถูกต้องหรือหมดอายุ สามารถใช้ 1 เครดิตทำต่อแทนได้ครับ');
        } else if (!paidWithCredits && (resp.status === 503 || resp.status === 504 || data?.serviceUnavailable || data?.timedOut)) {
          setReportFallbackModal({ isOpen: true, reason: 'byok_google_503' });
        } else if (!paidWithCredits && (data?.byokQuotaExhausted || resp.status === 429)) {
          setReportFallbackModal({ isOpen: true, reason: 'byok_google_429' });
        } else {
          setReportAiError(
            data?.error || 'ไม่สามารถวิเคราะห์บทสนทนาด้วย AI ได้ในขณะนี้ (ยังไม่ได้หักเครดิตหรือสิทธิ์ครับ)'
          );
        }
        return;
      }

      if (paidWithCredits) {
        if (data?.subscription) {
          applyServerSubscriptionSnapshot(data.subscription);
        } else {
          await loadUserSubscription(true);
        }
      } else {
        if (data?.byokUsage) {
          applyServerByokUsageSnapshot(data.byokUsage);
        } else {
          await consumeByokFreeQuota('roleplay_report').catch(() => {});
        }
      }

      setReportAiData(data);
      setReportData(data);
      setReportFallbackModal(null);

      if (activeCallHistoryIdRef.current) {
        void attachStudySheetToCallHistory(
          activeCallHistoryIdRef.current,
          buildRoleplayStudySheet(reportSnapshot.mission, data)
        );
      }

      if (!reportSnapshot.mission.isCustom) {
        const savedRecord = await saveRoleplayMissionProgress({
          missionId: reportSnapshot.mission.id,
          lang: reportSnapshot.lang,
          stars: data.stars,
          score: data.overallScore,
          objectivesCompletedCount: data.completedObjectives.filter(Boolean).length,
          isCustom: reportSnapshot.mission.isCustom,
        });
        if (savedRecord) {
          setReportSavedToCloud(true);
          setRoleplayProgressMap((prev) => ({
            ...prev,
            [reportSnapshot.mission.id]: savedRecord,
          }));
        }
      }
    } catch (err: any) {
      setReportAiError(err?.message || 'เกิดข้อผิดพลาดในการวิเคราะห์ด้วย AI (ยังไม่ได้หักเครดิตหรือสิทธิ์ครับ)');
    } finally {
      setIsReportAiUpgrading(false);
      setIsReportCreditBusy(false);
    }
  };

  const docExtractedTextRef = useRef<string | null>(null);

  useEffect(() => {
    if (!docImageBase64 && !docPdfFile) {
      lastDocImagePayloadRef.current = null;
    }
  }, [docImageBase64, docPdfFile]);

  useEffect(() => {
    if (docPdfFile) {
      void extractPdfTextAndSend(docPdfFile, docPdfPage);
      void renderPdfPageForAI(docPdfFile, docPdfPage);
    }
  }, [docPdfFile, docPdfPage]);

  // Handle askWord auto start
  useEffect(() => {
    if (askWord) {
      setCallMode('free_talk');
      activeRoleplayConfigRef.current = null;
      setActiveRoleplayConfig(null);
      setBoardData({
        items: [{
          word: askWord,
          meaning: 'กำลังดึงคำอธิบายและตัวอย่างจาก AI Tutor...',
          pinyin: activeLang === 'CN' ? '...' : undefined
        }]
      });
      if (!isCalling) {
        startCallWithCreditCheck();
      } else if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && lastHandledAskWordRef.current !== askWord) {
        lastHandledAskWordRef.current = askWord;
        wsRef.current.send(JSON.stringify({
          type: 'ask_word',
          word: askWord
        }));
      }
    }
  }, [askWord, activeLang, isCalling]);

  // Handle askPdfUrl auto start
  useEffect(() => {
    if (askPdfUrl) {
      setCallMode('free_talk');
      activeRoleplayConfigRef.current = null;
      setActiveRoleplayConfig(null);
      setDocPdfFile(askPdfUrl);
      setDocImageBase64(null); // Clear image if any
      setDocImageError(false);
      lastDocImagePayloadRef.current = null;
      setIsDocBoardOpen(true);
      extractPdfTextAndSend(askPdfUrl);
      if (!isCalling) {
        setIsCalling(true);
      }
    }
  }, [askPdfUrl, isCalling]);

  const getCachedPdfDocument = async (fileOrUrl: File | string) => {
    if (cachedPdfDocRef.current && cachedPdfDocRef.current.source === fileOrUrl) {
      return cachedPdfDocRef.current.pdf;
    }
    let data: ArrayBuffer;
    if (typeof fileOrUrl === 'string') {
      const res = await fetch(fileOrUrl);
      data = await res.arrayBuffer();
    } else {
      data = await fileOrUrl.arrayBuffer();
    }
    const pdf = await pdfjs.getDocument({ data }).promise;
    cachedPdfDocRef.current = { source: fileOrUrl, pdf };
    return pdf;
  };

  // Unlimited PDF pages: extract ONLY the active page's text on-demand (zero 30-page limit, instant load!)
  const extractPdfTextAndSend = async (fileOrUrl: File | string, pageNumber = 1) => {
    try {
      const pdf = await getCachedPdfDocument(fileOrUrl);
      const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
      const pageText = await extractPdfPageText(pdf, safePage);
      const formattedText = `--- Page ${safePage} of ${pdf.numPages} ---\n${pageText || '(Visual / scanned page — inspect the attached page image)'}`;

      docExtractedTextRef.current = formattedText;

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'doc_context',
            text: formattedText,
            docId: currentDocUploadIdRef.current || undefined,
          })
        );
      }
    } catch (e) {
      console.error("PDF text extraction failed", e);
    }
  };

  const currentDocUploadIdRef = useRef<string | null>(null);

  const sendDocImageToAI = (dataUrlOrBase64: string, fallbackMimeType = 'image/jpeg') => {
    const dataUrlMatch = dataUrlOrBase64.match(/^data:([^;]+);base64,(.*)$/);
    const mimeType = dataUrlMatch?.[1] || fallbackMimeType;
    const base64 = dataUrlMatch?.[2] || (dataUrlOrBase64.includes(',') ? dataUrlOrBase64.split(',')[1] : dataUrlOrBase64);
    if (!base64) return;
    lastDocImagePayloadRef.current = { data: base64, mimeType };
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'doc_image',
          image: base64,
          mimeType,
          docId: currentDocUploadIdRef.current || undefined,
        })
      );
    }
  };

  const renderPdfPageForAI = async (fileOrUrl: File | string, pageNumber: number) => {
    try {
      const pdf = await getCachedPdfDocument(fileOrUrl);
      const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
      const page = await pdf.getPage(safePage);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetWidth = Math.min(2400, Math.max(1600, baseViewport.width * 2));
      const scale = targetWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) return;
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      sendDocImageToAI(canvas.toDataURL('image/png'), 'image/png');
    } catch (e) {
      console.error("PDF page image render failed", e);
    }
  };

  const capturePdfPageForAI = () => {
    window.setTimeout(() => {
      const canvas = pdfPageContainerRef.current?.querySelector('canvas');
      if (!canvas) return;
      const dataUrl = canvas.toDataURL('image/png');
      sendDocImageToAI(dataUrl, 'image/png');

      const img = new Image();
      img.onload = () => {
        setDocImageObj(img);
        docImageRef.current = img;
      };
      img.src = dataUrl;
    }, 250);
  };

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const sub = await loadUserSubscription();
    const byokActive = hasActiveByokKey();
    const user = auth.currentUser;
    const isSuperAdminUser = isSuperAdminEmail(user?.email);
    const isRegularAdminUser = isAdminEmail(user?.email) && !isSuperAdminUser;
    const rates = getByokCallRates(sub.tier, isRegularAdminUser, Boolean(sub.lifetimeByokUnlimited));

    // BYOK upload cost:
    // - Free: 1 credit / upload
    // - Starter (69 THB): every 3rd upload = 1 credit (cumulative per account)
    // - Basic (129 THB) / Plus (199 THB) / Testing (1-month) / Regular Admin: 0 credits (free)
    // Non-BYOK: 3 credits / upload
    const willChargeThisByokUpload =
      rates.docUploadCreditCost > 0 &&
      (rates.docUploadEveryN <= 1 || ((sub.byokUploadCount || 0) + 1) >= rates.docUploadEveryN);
    const uploadCost = byokActive ? (willChargeThisByokUpload ? rates.docUploadCreditCost : 0) : 3;

    // Pre-check balance for early UX feedback; authoritative atomic deduction happens on the server over /live WS
    if (uploadCost > 0 && getTotalCredits(sub) < uploadCost) {
      setShowInsufficientModal(true);
      if (e.target) e.target.value = '';
      return;
    }

    currentDocUploadIdRef.current = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    if (file.type === "application/pdf") {
      cachedPdfDocRef.current = null;
      let startPage = 1;
      try {
        const pdf = await getCachedPdfDocument(file);
        const total = pdf.numPages || 1;
        setDocPdfNumPages(total);
        docPdfNumPagesRef.current = total;
        const saved = getSavedPdfPage(file.name, file.size, total);
        if (saved && saved > 1) {
          startPage = saved;
          setPdfResumeNotice(saved);
        } else {
          setPdfResumeNotice(null);
        }
      } catch {
        setPdfResumeNotice(null);
      }
      docPdfFileRef.current = file;
      docPdfPageRef.current = startPage;
      setDocPdfFile(file);
      setDocPdfPage(startPage);
      setDocPdfInputPage(String(startPage));
      setDocImageBase64(null); // Clear image
      setDocImageError(false);
      lastDocImagePayloadRef.current = null;
      setIsDocBoardOpen(true);
    } else {
      // It's an image
      setDocPdfFile(null); // Clear PDF
      setIsDocBoardOpen(true);
      setDocImageError(false);
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result as string;
        setDocImageBase64(result);
        sendDocImageToAI(result);
        const img = new Image();
        img.onload = () => {
          setDocImageObj(img);
          docImageRef.current = img;
          setDocScale(1);
          setDocPan({ x: 0, y: 0 });
        };
        img.src = result;
      };
      reader.readAsDataURL(file);
    }
  };

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<any>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextStartTimeRef = useRef(0);
  const activeAudioNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const interruptedTimeRef = useRef(0);
  const silenceOscillatorRef = useRef<OscillatorNode | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const authRetryAttemptedRef = useRef(false);
  const lastHandledAskWordRef = useRef<string | null>(null);
  const lastAudioSentAtRef = useRef(0);
  const lastFrameSentAtRef = useRef(0);

  // Play incoming audio
  const playAudioChunk = (base64Audio: string) => {
    // Ignore lingering audio chunks immediately after an interrupt
    if (Date.now() - interruptedTimeRef.current < 500) return;

    if (!outputAudioCtxRef.current) {
        outputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
        nextStartTimeRef.current = 0; // Reset time when new context is created
        
        // Add silent oscillator to keep JS context alive in background (especially for iOS)
        const ctx = outputAudioCtxRef.current;
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0;
        gainNode.connect(ctx.destination);
        const osc = ctx.createOscillator();
        osc.connect(gainNode);
        osc.start();
        silenceOscillatorRef.current = osc;
    }
    const ctx = outputAudioCtxRef.current;
    if (ctx.state === 'suspended') ctx.resume();

    const pcm = base64ToPcm(base64Audio);
    const buffer = ctx.createBuffer(1, pcm.length, 24000); // Model outputs 24kHz
    buffer.copyToChannel(pcm, 0);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const currentTime = ctx.currentTime;
    if (nextStartTimeRef.current < currentTime) {
       nextStartTimeRef.current = currentTime + 0.05;
    }

    source.onended = () => {
      activeAudioNodesRef.current = activeAudioNodesRef.current.filter(n => n !== source);
    };
    activeAudioNodesRef.current.push(source);

    source.start(nextStartTimeRef.current);
    nextStartTimeRef.current += buffer.duration;
  };

  useEffect(() => {
    setBoardData(null);
  }, [activeLang]);


  // === GEMINI LIVE API (FRONTEND) ===
  useEffect(() => {
    if (!isCalling) return;

    let sessionActive = true;
    let currentStream: MediaStream | null = null;
    let frameInterval: any = null;

    async function initGemini() {
      try {
        activeAudioNodesRef.current = [];

        const rpConfig = activeRoleplayConfigRef.current;
        const langName = rpConfig
          ? (roleplayLang === 'CN' ? 'Chinese' : 'English')
          : (activeLang === 'CN' ? 'Chinese' : activeLang === 'TH' ? 'Thai' : 'English');
        const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
        const idToken = await getFirebaseIdToken(authRetryAttemptedRef.current);
        if (!idToken) {
          openLoginModal();
          setIsCalling(false);
          return;
        }
        // Security: never put idToken, byokKey, or userId in the WebSocket URL query string.
        // Credentials are sent inside the first encrypted WSS auth frame right after socket.onopen.
        const params = new URLSearchParams({
          lang: langName,
          clientId: clientIdRef.current,
        });
        const includeAskWord = !rpConfig && Boolean(askWord && lastHandledAskWordRef.current !== askWord);
        let deferredAskWord: string | null = null;
        if (includeAskWord && askWord) {
          if (askWord.length <= 150) {
            params.set('askWord', askWord);
          } else {
            deferredAskWord = askWord;
          }
        }
        if (!rpConfig && isSeriousMode) params.set('seriousMode', 'true');
        if (rpConfig) {
          params.set('roleplayMode', 'true');
          params.set('voiceGender', rpConfig.mission.aiVoiceGender);
        }

        const activeByokKey = getStoredByokKey();

        const socket = new WebSocket(`${protocol}://${window.location.host}/live?${params.toString()}`);
        wsRef.current = socket;
        let receivedFatalError = false;

        // Attach message & close listeners BEFORE waiting for open so early server errors are never missed
        socket.onmessage = (event) => {
          if (!sessionActive) return;
          let message: any;
          try {
            message = JSON.parse(event.data);
          } catch (e) {
            console.error('Invalid AI message', e);
            return;
          }

          if (message.type === 'subscription_update' && message.subscription) {
            applyServerSubscriptionSnapshot(message.subscription);
            return;
          }

          if (message.type === 'insufficient_credits') {
            if (message.subscription) {
              applyServerSubscriptionSnapshot(message.subscription);
            } else {
              void loadUserSubscription(true);
            }
            if (message.docUploadFailed) {
              setCallStatusMsg(message.message || 'เครดิตไม่เพียงพอสำหรับการส่งรูปเอกสาร (ต้องใช้ 3 เครดิต)');
              setShowInsufficientModal(true);
              return;
            }
            receivedFatalError = true;
            setCallError(message.message || 'เครดิตไม่เพียงพอ กรุณาเติมเครดิตหรือเชื่อมต่อคีย์ฟรี BYOK');
            handleEndCall();
            setShowInsufficientModal(true);
            return;
          }

          if (message.type === 'ready') {
            reconnectAttemptsRef.current = 0;
            setIsLiveConnected(true);
            setCallError(null);
            setCallStatusMsg(null);
            setAvatarState('listening');
            if (deferredAskWord && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'ask_word', word: deferredAskWord }));
              lastHandledAskWordRef.current = deferredAskWord;
              deferredAskWord = null;
            }
            if (docExtractedTextRef.current && socket.readyState === WebSocket.OPEN) {
              socket.send(
                JSON.stringify({
                  type: 'doc_context',
                  text: docExtractedTextRef.current,
                  docId: currentDocUploadIdRef.current || undefined,
                })
              );
            }
            if (lastDocImagePayloadRef.current && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({
                type: 'doc_image',
                image: lastDocImagePayloadRef.current.data,
                mimeType: lastDocImagePayloadRef.current.mimeType,
                docId: currentDocUploadIdRef.current || undefined,
              }));
            }
            return;
          }

          if (message.type === 'status' && message.message) {
            setCallStatusMsg(String(message.message));
            if (String(message.message).includes('สำเร็จ')) {
              window.setTimeout(() => setCallStatusMsg(null), 3000);
            }
            return;
          }

          if (message.audio) {
            playAudioChunk(message.audio);
            setIsSpeaking(true);
            setAvatarState('talking');
            clearTimeout((socket as any)._speakTimer);
            (socket as any)._speakTimer = setTimeout(() => {
              setIsSpeaking(false);
              setAvatarState('listening');
            }, 2500);
          }

          if (message.type === 'transcript') {
            emitAppLiveTranscript(
              message.role === 'model' ? 'model' : 'user',
              String(message.text || '')
            );
            setTranscripts(prev => {
              const last = prev[prev.length - 1];
              if (last && last.role === message.role) {
                return [...prev.slice(0, -1), { ...last, text: last.text + " " + message.text }];
              }
              return [...prev, { id: Math.random().toString(), role: message.role, text: message.text }];
            });
          }

          if (message.type === 'roleplay_objective_completed') {
            const idx = Number(message.objectiveIndex) - 1;
            const currentRp = activeRoleplayConfigRef.current;
            if (idx >= 0 && idx <= 2 && !roleplayObjectivesRef.current[idx]) {
              const nextObjs: [boolean, boolean, boolean] = [...roleplayObjectivesRef.current] as [boolean, boolean, boolean];
              nextObjs[idx] = true;
              roleplayObjectivesRef.current = nextObjs;
              setRoleplayObjectives(nextObjs);
              playObjectiveChime();
              setAvatarState('celebrating');

              const objTitle = currentRp?.mission?.objectives?.[idx] || `ภารกิจข้อที่ ${idx + 1}`;
              setRoleplayObjectiveToast(`สำเร็จภารกิจข้อ ${idx + 1}: ${objTitle}`);
              if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
              toastTimerRef.current = window.setTimeout(() => {
                setRoleplayObjectiveToast(null);
              }, 4200);
            }
          }

          if (message.type === 'board_update') {
            setBoardData(message.data as any);
            setAvatarState('agreeing');
          } else if (message.type === 'doc_board_update') {
            setDocOverlayText(message.data?.overlayText || '');
            if (!isDocBoardOpenRef.current) setIsDocBoardOpen(true);
          } else if (message.type === 'slide_navigate') {
            const total = docPdfNumPagesRef.current;
            const current = docPdfPageRef.current;
            if (docPdfFileRef.current && total > 1) {
              let target = current;
              if (message.action === 'next') target = Math.min(total, current + 1);
              else if (message.action === 'prev') target = Math.max(1, current - 1);
              else if (message.action === 'goto' && typeof message.pageNumber === 'number') {
                target = Math.max(1, Math.min(total, Math.floor(message.pageNumber)));
              }
              goToPdfPage(target);
              if (!isDocBoardOpenRef.current) setIsDocBoardOpen(true);
            }
          } else if (message.type === 'error') {
            console.error('AI server error:', message.message);
            if (message.authRequired) {
              if (!authRetryAttemptedRef.current && auth.currentUser) {
                authRetryAttemptedRef.current = true;
                setCallStatusMsg('กำลังรีเฟรชสิทธิ์เข้าสู่ระบบ...');
                setReconnectTrigger(prev => prev + 1);
                return;
              }
              receivedFatalError = true;
              setCallError(message.message || 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเริ่มคอลกับ AI');
              setIsCalling(false);
              openLoginModal();
            } else if (String(message.message || '').toLowerCase().includes('reconnecting')) {
              setIsLiveConnected(false);
              setCallStatusMsg('สาย AI หลุดชั่วคราว กำลังเชื่อมต่อใหม่...');
              setAvatarState('confused');
            } else {
              receivedFatalError = true;
              setCallError(message.message || 'ไม่สามารถเชื่อมต่อสาย AI ได้ กรุณาลองใหม่อีกครั้ง');
              setIsCalling(false);
            }
          }

          if (message.interrupted) {
            interruptedTimeRef.current = Date.now();
            activeAudioNodesRef.current.forEach(node => {
              try { node.stop(); } catch (e) {}
            });
            activeAudioNodesRef.current = [];
            if (outputAudioCtxRef.current) {
              nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
            }
          }
        };

        socket.onclose = () => {
          if (!sessionActive || receivedFatalError) return;
          setIsLiveConnected(false);
          setAvatarState('confused');
          if (isCallingRef.current && reconnectAttemptsRef.current < 5) {
            const delay = Math.min(1200 + reconnectAttemptsRef.current * 1200, 5000);
            reconnectAttemptsRef.current += 1;
            setCallStatusMsg(`กำลังเชื่อมต่อสาย AI ใหม่... (ครั้งที่ ${reconnectAttemptsRef.current}/5)`);
            if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
            reconnectTimeoutRef.current = setTimeout(() => {
              if (isCallingRef.current) setReconnectTrigger(prev => prev + 1);
            }, delay);
          } else if (isCallingRef.current) {
            setCallError('การเชื่อมต่อสาย AI ถูกตัด กรุณากดเริ่มสนทนาใหม่อีกครั้งครับ');
            setIsCalling(false);
          }
        };

        await new Promise<void>((resolve, reject) => {
          const openTimeout = window.setTimeout(() => {
            reject(new Error('หมดเวลาเชื่อมต่อกับเซิร์ฟเวอร์ AI กรุณาลองใหม่อีกครั้ง'));
          }, 15000);
          socket.onopen = () => {
            window.clearTimeout(openTimeout);
            if (!sessionActive) return resolve();
            socket.send(
              JSON.stringify({
                type: 'auth',
                idToken,
                byokKey: activeByokKey || undefined,
                isVideoOn: isVidOnRef.current,
                roleplay: rpConfig
                  ? {
                      mission: rpConfig.mission,
                      assistMode: rpConfig.assistMode,
                      correctionStyle: rpConfig.correctionStyle,
                    }
                  : undefined,
                dualDevicePersona: activeDualDeviceConfigRef.current || undefined,
                tutorConfig:
                  !rpConfig && !activeDualDeviceConfigRef.current
                    ? tutorProfileRef.current
                    : undefined,
              })
            );
            if (includeAskWord && askWord && !deferredAskWord) {
              lastHandledAskWordRef.current = askWord;
            }
            resolve();
          };
          socket.onerror = () => {
            window.clearTimeout(openTimeout);
            reject(new Error('ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์ AI ได้ กรุณาลองใหม่อีกครั้ง'));
          };
        });

        // ------------------
        // Setup Media 
        // ------------------
        let stream: MediaStream | null = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ 
            video: { facingMode: { ideal: facingMode } }, 
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          });
        } catch (err) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          } catch (err2) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingMode } } });
            } catch (err3) {}
          }
        }

        if (!sessionActive) {
          if (stream) stream.getTracks().forEach(t => t.stop());
          return;
        }

        currentStream = stream;
        
        if (currentStream) {
          currentStream.getVideoTracks().forEach(track => track.enabled = isVidOn);
          if (videoRef.current) videoRef.current.srcObject = currentStream;
          setStream(currentStream);
        }

        if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
            const outCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            outputAudioCtxRef.current = outCtx;
            nextStartTimeRef.current = 0;
            const gainNode = outCtx.createGain();
            gainNode.gain.value = 0;
            gainNode.connect(outCtx.destination);
            const osc = outCtx.createOscillator();
            osc.connect(gainNode);
            osc.start();
            silenceOscillatorRef.current = osc;
        }
        if (outputAudioCtxRef.current.state === 'suspended') {
          outputAudioCtxRef.current.resume().catch(() => {});
        }

        const hasAudioTrack = currentStream ? currentStream.getAudioTracks().length > 0 : false;
        if (!hasAudioTrack) {
          setCallStatusMsg('ไม่พบไมโครโฟนหรือยังไม่ได้อนุญาตสิทธิ์ไมค์ (AI จะยังพูดได้แต่จะไม่ได้ยินเสียงคุณ)');
        }
        
        if (hasAudioTrack && sessionActive) {
          const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }
          inputAudioCtxRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(currentStream!);
          sourceRef.current = source;
          const processor = audioCtx.createScriptProcessor(4096, 1, 1);
          processorRef.current = processor;
          const gainNode = audioCtx.createGain();
          gainNode.gain.value = 0;
          processor.connect(gainNode);
          gainNode.connect(audioCtx.destination);
          source.connect(processor);

          processor.onaudioprocess = (e) => {
             if (!isMicOnRef.current || !sessionActive || !wsRef.current) return;
             const pcmData = e.inputBuffer.getChannelData(0);
             let sumSquares = 0;
             for (let i = 0; i < pcmData.length; i++) {
               sumSquares += pcmData[i] * pcmData[i];
             }
             const rms = Math.sqrt(sumSquares / pcmData.length);
             const now = Date.now();
             // Removed VAD dropping to stream continuously to Gemini
             const base64 = pcmToBase64(pcmData);
             if (wsRef.current.readyState === WebSocket.OPEN) {
               wsRef.current.send(JSON.stringify({ audio: base64 }));
             }
          };
        }

        frameInterval = setInterval(() => {
          if (!sessionActive || !wsRef.current) return;
          const now = Date.now();
          if (now - lastFrameSentAtRef.current < 1500) return;
          const hasScreen = screenVideoRef.current && screenVideoRef.current.videoWidth > 0 && screenStreamRef.current;
          const hasVideo = isVidOnRef.current && videoRef.current && videoRef.current.videoWidth > 0;
          const hasDoc = isDocBoardOpenRef.current && docImageRef.current;
          if (!hasScreen && !hasVideo && !hasDoc) return;

          let targetWidth = 640;
          let targetHeight = 480;
          let quality = 0.7;
          if (hasScreen || hasDoc) { targetWidth = 1024; targetHeight = 768; quality = 0.8; }
          
          const canvas = document.createElement('canvas');
          canvas.width = hasDoc && (hasScreen || hasVideo) ? targetWidth * 2 : targetWidth;
          canvas.height = targetHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          
          ctx.fillStyle = "#000000";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          
          let currentXOffset = 0;
          if (hasDoc) {
             ctx.fillStyle = "#ffffff";
             ctx.fillRect(currentXOffset, 0, targetWidth, targetHeight);
             const img = docImageRef.current!;
             const aspect = img.width / img.height;
             let drawW = targetWidth;
             let drawH = targetWidth / aspect;
             if (drawH > targetHeight) { drawH = targetHeight; drawW = targetHeight * aspect; }
             const dx = currentXOffset + (targetWidth - drawW) / 2;
             const dy = (targetHeight - drawH) / 2;
             ctx.drawImage(img, dx, dy, drawW, drawH);
             currentXOffset += targetWidth;
          }

          if (hasScreen) {
             const video = screenVideoRef.current!;
             const aspect = video.videoWidth / video.videoHeight;
             let drawW = targetWidth;
             let drawH = targetWidth / aspect;
             if (drawH > targetHeight) { drawH = targetHeight; drawW = targetHeight * aspect; }
             const dx = currentXOffset + (targetWidth - drawW) / 2;
             const dy = (targetHeight - drawH) / 2;
             ctx.drawImage(video, dx, dy, drawW, drawH);
          } else if (hasVideo) {
             const video = videoRef.current!;
             const aspect = video.videoWidth / video.videoHeight;
             let drawW = targetWidth;
             let drawH = targetWidth / aspect;
             if (drawH > targetHeight) { drawH = targetHeight; drawW = targetHeight * aspect; }
             const dx = currentXOffset + (targetWidth - drawW) / 2;
             const dy = (targetHeight - drawH) / 2;
             ctx.drawImage(video, dx, dy, drawW, drawH);
          }

          const base64JPEG = canvas.toDataURL('image/jpeg', quality).split(',')[1];
          if (wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ image: base64JPEG }));
            lastFrameSentAtRef.current = now;
          }
        }, 500);

      } catch (e: any) {
         console.error("Gemini init error", e);
         setCallError(e?.message || "ไม่สามารถเชื่อมต่อสาย AI ได้ กรุณาลองใหม่อีกครั้ง");
         setIsCalling(false);
      }
    }

    initGemini();

    return () => {
      sessionActive = false;
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (frameInterval) clearInterval(frameInterval);
      if (processorRef.current) processorRef.current.disconnect();
      if (sourceRef.current) sourceRef.current.disconnect();
      if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
         inputAudioCtxRef.current.close().catch(() => {});
      }
      inputAudioCtxRef.current = null;
      if (currentStream) {
        currentStream.getTracks().forEach(track => track.stop());
      }
      // If we saved the session in wsRef
      if (wsRef.current && (wsRef.current as any).close) {
        // Unfortunately standard close might not exist, but let's try
        try { (wsRef.current as any).close(); } catch(e){}
      }
      wsRef.current = null;
    };
  }, [activeLang, isCalling, reconnectTrigger, facingMode]);

    const toggleMic = () => {
    if (stream) {
      stream.getAudioTracks().forEach(track => track.enabled = !isMicOn);
      setIsMicOn(!isMicOn);
    }
  };

  const toggleVid = async () => {
    const nextVidOn = !isVidOn;

    // Credit check before switching video mode:
    // - In BYOK mode: Audio & Video share the exact same tier rate, so toggling camera never charges extra or resets the timer.
    // - In Standard (Non-BYOK) mode: Video requires 3 credits, Voice requires 1 credit, and starts a new 30s billing cycle.
    const byokActive = hasActiveByokKey();
    if (!byokActive) {
      const sub = await loadUserSubscription();
      const requiredCredits = nextVidOn ? 3 : 1;
      if (getTotalCredits(sub) < requiredCredits) {
        setIsCalling(false); // Disconnect call
        setShowInsufficientModal(true);
        return;
      }
    }

    if (stream) {
      stream.getVideoTracks().forEach(track => {
        track.enabled = nextVidOn;
      });
    }
    setIsVidOn(nextVidOn);
    isVidOnRef.current = nextVidOn;
    if (!byokActive) {
      // Reset timer on camera toggle in Non-BYOK mode to match new 30s billing cycle
      setCallDurationSeconds(0);
    }
  };

  const toggleCamera = () => {
    setFacingMode(prev => prev === 'user' ? 'environment' : 'user');
  };

  const toggleScreenShare = async () => {
    if (screenStream) {
      // Stop screen sharing
      screenStream.getTracks().forEach(track => track.stop());
      setScreenStream(null);
      screenStreamRef.current = null;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
    } else {
      // Start screen sharing
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
          throw new Error("เบราว์เซอร์หรือสภาพแวดล้อมนี้ไม่รองรับการแชร์หน้าจอ (กรุณาลองเปิดแอปในแท็บใหม่)");
        }
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        stream.getVideoTracks()[0].onended = () => {
           setScreenStream(null);
           screenStreamRef.current = null;
           if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
        };
        setScreenStream(stream);
        screenStreamRef.current = stream;
        if (screenVideoRef.current) {
          screenVideoRef.current.srcObject = stream;
        }
      } catch (err: any) {
        console.error("Error sharing screen", err);
        await showAlert({
          title: 'ไม่สามารถแชร์หน้าจอได้',
          message: err?.message || 'กรุณาลองเปิดแอปในแท็บใหม่ (Open in New Tab) เพื่ออนุญาตการแชร์หน้าจอ',
          tone: 'warning',
        });
      }
    }
  };

  // --- Dynamic Canvas Normalizer & Renderer ---
  const normalizeBoardData = (raw: any): BoardData | null => {
    if (!raw) return null;
    let itemsArray: BoardItem[] = [];

    if (Array.isArray(raw)) {
      itemsArray = raw;
    } else if (Array.isArray(raw?.items)) {
      itemsArray = raw.items;
    } else if (Array.isArray(raw?.words)) {
      itemsArray = raw.words;
    } else if (Array.isArray(raw?.vocabulary)) {
      itemsArray = raw.vocabulary;
    } else if (typeof raw === 'object') {
      if (raw.word || raw.meaning || raw.pinyin || raw.text) {
        itemsArray = [{
          word: raw.word || raw.text || raw.vocab || raw.chinese || raw.english || '',
          pinyin: raw.pinyin || raw.phonetic || raw.pronunciation,
          meaning: raw.meaning || raw.translation || raw.definition || '',
          example: raw.example || raw.sentence || raw.sample
        }];
      }
    }

    itemsArray = itemsArray
      .map((item: any) => ({
        word: String(item.word || item.vocab || item.chinese || item.english || '').trim(),
        pinyin: item.pinyin ? String(item.pinyin).trim() : undefined,
        meaning: item.meaning ? String(item.meaning).trim() : '',
        example: item.example ? String(item.example).trim() : undefined
      }))
      .filter(item => Boolean(item.word || item.meaning));

    if (itemsArray.length === 0) return null;
    return { items: itemsArray };
  };

  const renderDynamicCanvas = () => {
    const normalized = normalizeBoardData(boardData);
    if (!normalized || !normalized.items || normalized.items.length === 0) return null;

    const items = normalized.items;
    const itemCount = items.length;
    const isDenseBoard = itemCount > 8;
    const isVeryDenseBoard = itemCount > 20;
    
    return (
      <motion.div 
        key={`dynamic-${items[0]?.word || 'board'}-${items.length}`}
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0 }}
        className={`flex flex-col items-center justify-start h-full w-full overflow-y-auto ${isDenseBoard ? 'p-4' : 'p-8'}`}
      >
        <div className={`w-full max-w-6xl grid grid-cols-1 ${isDenseBoard ? 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3' : 'md:grid-cols-2 gap-6'} pb-20`}>
          {items.map((item, idx) => {
            const isChinese = item.word && /[\u4e00-\u9fa5]/.test(item.word);
            const showHanzi = isChinese && item.word.length <= 50 && !isVeryDenseBoard; // Keep large boards responsive

            return (
              <div key={idx} className={`bg-white rounded-lg shadow-sm border border-gray-100 flex flex-col hover:shadow-md transition-shadow ${isDenseBoard ? 'p-3' : 'p-6'} ${items.length === 1 ? 'col-span-1 md:col-span-2' : ''}`}>
                {item.pinyin && (
                  <div className={`${isDenseBoard ? 'text-sm mb-2' : 'text-lg mb-3'} text-gray-500 tracking-widest font-medium font-mono text-center break-words`}>
                    {item.pinyin}
                  </div>
                )}
                
                {showHanzi ? (
                  <div className="mb-4">
                    <ChineseCharacters word={item.word} />
                  </div>
                ) : (
                  <div className={`${isDenseBoard ? 'text-xl sm:text-2xl mb-2' : 'text-3xl sm:text-4xl mb-4'} font-bold text-gray-900 tracking-tight break-words text-center`}>
                    {item.word}
                  </div>
                )}
                
                <div className={`${isDenseBoard ? 'text-sm mb-2 px-3 py-2' : 'text-xl mb-4 px-4 py-2'} text-indigo-700 font-semibold bg-indigo-50 rounded-lg text-center break-words`}>
                  {item.meaning}
                </div>
                
                {item.example && (
                   <div className={`${isDenseBoard ? 'text-sm px-3 py-2' : 'text-base px-4 py-3'} text-gray-600 font-medium border border-gray-100 rounded-lg bg-gray-50 mt-auto break-words`}>
                      {item.example}
                   </div>
                )}
              </div>
            );
          })}
        </div>
      </motion.div>
    );
  };

  return (
    <div
      className={`flex flex-col w-full gap-3 relative ${
        isAnyLiveCallActive ? 'flex-1 min-h-0 lg:h-full lg:overflow-hidden p-2 sm:p-3' : 'h-full p-4'
      }`}
      style={{ background: 'transparent' }}
    >
      {/* ── BYOK Promotion Banner (Slim & Dismissible) ── */}
      {(userSub?.tier === 'TESTING' || userSub?.tier === 'FREE') && !isByokActive && !isTestingBannerDismissed && (
        <div className="shrink-0 flex items-center justify-between gap-3 px-3.5 py-2 rounded-2xl bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-300 text-emerald-950 shadow-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-base shrink-0">🎁</span>
            <div className="text-xs truncate sm:whitespace-normal leading-snug">
              <span className="font-bold text-emerald-900">
                {userSub?.tier === 'TESTING'
                  ? 'สิทธิ์ทดลองฟรี 1 เดือน (โหมด BYOK):'
                  : 'ประหยัดเครดิตคอล AI ด้วยโหมด BYOK:'}
              </span>{' '}
              <span className="text-emerald-800">
                {userSub?.tier === 'TESTING'
                  ? 'เชื่อมต่อ Google API Key ส่วนตัว เพื่อคอลเสียง/วิดีโอคอล & ส่งไฟล์ฟรีไม่อั้น (0 เครดิต) ตลอด 30 วัน!'
                  : 'เชื่อมต่อ Google API Key ส่วนตัว ลดค่าคอลเหลือ 1 เครดิต/2 นาที (Plus & ทดลอง 1 เดือน คอลฟรีไม่อั้น 0 เครดิต)'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
              className="flex items-center gap-1 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1 rounded-xl shadow-xs transition-all hover:scale-102 cursor-pointer whitespace-nowrap"
            >
              <span>ดูวิธีทำ 1 นาที</span>
              <ChevronRight size={13} />
            </button>
            <button
              type="button"
              onClick={() => setIsTestingBannerDismissed(true)}
              className="text-emerald-700/60 hover:text-emerald-900 p-1 rounded-lg hover:bg-emerald-200/50 transition-colors"
              title="ปิดการแจ้งเตือนนี้"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ── Top-Center Credit Billing & Camera Toggle Warning Notice ── */}
      <div className="shrink-0 w-full flex justify-center">
        <div className="w-full max-w-3xl px-3.5 py-2 rounded-xl bg-amber-50/95 border border-amber-200/90 text-amber-950 text-center shadow-xs">
          <p className="text-[11px] sm:text-xs leading-relaxed">
            {isByokActive ? (
              <>
                <span className="font-bold text-emerald-800">โหมด BYOK กำลังทำงาน:</span>{' '}
                <span className="font-semibold text-emerald-700">
                  คอลเสียง/วิดีโอคอล {formatByokCallRateShort(activeRates)}
                </span>{' '}
                •{' '}
                <span className="font-semibold text-indigo-700">
                  {formatByokUploadRateShort(activeRates, userSub?.byokUploadCount)}
                </span>{' '}
                <span className="text-slate-600">(เปิด-ปิดกล้องระหว่างสายไม่เสียเครดิตเพิ่ม)</span>
              </>
            ) : (
              <>
                <span className="font-bold text-amber-900">
                  แจ้งเตือนการหักเครดิต (สำหรับผู้ที่ไม่ได้เชื่อมต่อ BYOK):
                </span>{' '}
                คอลเสียง (ปิดกล้อง) <span className="font-semibold tabular-nums">1 เครดิต/30 วิ</span> • วิดีโอคอล (เปิดกล้อง){' '}
                <span className="font-semibold tabular-nums">3 เครดิต/30 วิ</span> — การกด{' '}
                <span className="font-bold text-rose-700">เปิดกล้อง (หักทันที 3 เครดิต)</span> หรือ{' '}
                <span className="font-bold text-amber-900">ปิดกล้อง (หักทันที 1 เครดิต)</span>{' '}
                ระหว่างสาย จะเริ่มนับรอบ 30 วิใหม่ทันที แนะนำไม่กดเปิด-ปิดกล้องสลับบ่อยๆ{' '}
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                  className="inline font-bold underline underline-offset-2 text-indigo-700 hover:text-indigo-900 cursor-pointer"
                >
                  เชื่อมต่อ BYOK ประหยัดเครดิต (Plus ฟรีไม่อั้น)
                </button>
              </>
            )}
          </p>
        </div>
      </div>

      {/* ── Mode Switcher: Free Talk Tutor vs Real-Life Roleplay vs AI Duo Studio vs AI Classroom ── */}
      {!isCalling && !isDuoLiveActive && !isClassroomLiveActive && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
          <div id="tutorial-call-mode-switcher" className="inline-flex flex-wrap items-center p-1 rounded-xl bg-slate-100 border border-slate-200/80 gap-0.5">
            <button
              type="button"
              onClick={() => setCallMode('free_talk')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                callMode === 'free_talk'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageSquare className="w-4 h-4" />
              <span>คุยอิสระกับติวเตอร์</span>
            </button>
            {(activeLang === 'EN' || activeLang === 'CN') && (
              <>
                <button
                  type="button"
                  onClick={() => setCallMode('roleplay')}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                    callMode === 'roleplay'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Compass className="w-4 h-4" />
                  <span>ภารกิจจำลองสถานการณ์ ({ALL_ROLEPLAY_MISSIONS.length} ด่าน)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCallMode('duo')}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                    callMode === 'duo'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Users className="w-4 h-4" />
                  <span>AI คุยกันเอง (Duo Studio)</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setCallMode('classroom')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                callMode === 'classroom'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <GraduationCap className="w-4 h-4" />
              <span>ห้องเรียนอาจารย์ AI (1–3 คน)</span>
            </button>
          </div>

          {callMode === 'free_talk' && (
            <button
              type="button"
              onClick={() => setShowTutorCustomizer(true)}
              className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 hover:border-sky-400 text-xs font-semibold text-slate-800 shadow-2xs transition-all cursor-pointer whitespace-nowrap"
            >
              <Settings2 className="w-4 h-4 text-sky-600 shrink-0" />
              <span>
                ปรับแต่งติวเตอร์:{' '}
                <strong className="text-slate-900">
                  {getEffectiveTutorName(tutorProfile, activeLang)}
                </strong>
                {' · '}
                {TUTOR_PERSONA_MAP[tutorProfile.personaId]?.nameTh || 'อบอุ่น'}
                {tutorProfile.streetSlangMode ? ' · ภาษาดิบ' : ''}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Proactive Global Live Lock Notice (Visible across Free Talk, Roleplay, Duo & Classroom) */}
      {liveLockConflict && !isCalling && !isDuoLiveActive && !isClassroomLiveActive && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
          <span>
            กำลังเปิดสาย <strong>{liveLockConflict.labelTh}</strong> อยู่ — กรุณาวางสายก่อนจึงจะเริ่มคอลในหน้านี้ได้ครับ
          </span>
          <button
            type="button"
            onClick={() => {
              forceStopActiveLiveSession();
              setCallError(null);
            }}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            วางสาย {liveLockConflict.labelTh}
          </button>
        </div>
      )}

      {/* ── AI Classroom Studio View (1–3 AI Teachers, Any Subject, PDF/Image Teaching) ── */}
      {!isCalling && callMode === 'classroom' ? (
        <ClassroomStudioArea
          isByokActive={isByokActive}
          onOpenLoginModal={openLoginModal}
          onOpenUpgradeModal={() => window.dispatchEvent(new CustomEvent('open-upgrade-modal'))}
          onLiveStateChange={setIsClassroomLiveActive}
        />
      ) : !isCalling && callMode === 'duo' && (activeLang === 'EN' || activeLang === 'CN') ? (
        <DuoStudioArea
          activeLang={roleplayLang}
          isByokActive={isByokActive}
          onStartDualDeviceCall={(cfg) => void handleStartDualDeviceCall(cfg)}
          onOpenLoginModal={openLoginModal}
          onOpenUpgradeModal={() => window.dispatchEvent(new CustomEvent('open-upgrade-modal'))}
          onLiveStateChange={setIsDuoLiveActive}
        />
      ) : !isCalling && callMode === 'roleplay' && (activeLang === 'EN' || activeLang === 'CN') ? (
        <div className="flex-1 min-h-0 overflow-y-auto pr-1">
          <RoleplayLobby
            activeLang={roleplayLang}
            progressMap={roleplayProgressMap}
            isLoadingProgress={isLoadingRoleplayProgress}
            onSelectMission={(mission) => setBriefingMission(mission)}
            onOpenCustomMission={() => {
              if (!auth.currentUser) {
                openLoginModal();
                return;
              }
              setShowCustomMissionModal(true);
            }}
          />
        </div>
      ) : (
      <div className="flex flex-col md:flex-row flex-1 w-full gap-3 md:gap-4 relative min-h-0 lg:overflow-hidden">
        {/* Left: User & AI Camera Column */}
      <div className="w-full md:w-[36%] lg:w-[32%] flex flex-col gap-2 md:gap-3 shrink-0 min-h-0 md:h-full">
        {!activeRoleplayConfig && !activeDualDeviceConfig && (
          <div id="tutorial-call-serious-mode" className="flex justify-between items-center bg-white p-2 rounded-2xl shadow-sm border border-gray-100 shrink-0">
            <span className="text-sm font-bold text-gray-700 ml-2">โหมดฝึกพูดจริงจัง</span>
            <button 
              onClick={() => {
                const nextMode = !isSeriousMode;
                setIsSeriousMode(nextMode);
                if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({
                    type: 'toggle_serious_mode',
                    seriousMode: nextMode
                  }));
                }
              }}
              className={`w-12 h-6 rounded-full transition-colors relative ${isSeriousMode ? 'bg-indigo-600' : 'bg-gray-300'}`}
              title={isSeriousMode ? "คลิกเพื่อสลับกลับเป็นโหมดปกติ (สอนเป็นภาษาไทย)" : "คลิกเพื่อเปิดโหมดฝึกพูดจริงจัง (สอนเป็นภาษาอังกฤษ/จีนล้วน)"}
            >
              <div className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-transform ${isSeriousMode ? 'left-7' : 'left-1'}`}></div>
            </button>
          </div>
        )}
        {/* Cameras Wrapper: Compact Row on Mobile, Column on Desktop */}
        <div className="flex flex-row md:flex-col gap-2 md:gap-3 flex-1 min-h-0 shrink-0">
          {/* AI Panel — Dual-Device Persona OR Roleplay Character Profile OR Free Talk Tutor */}
          <div
            className="flex-1 min-h-[160px] md:min-h-[180px] overflow-hidden relative rounded-2xl border border-indigo-100"
            style={{
              background:
                activeDualDeviceConfig || activeRoleplayConfig
                  ? 'linear-gradient(155deg,#f8fafc,#eef2ff)'
                  : 'linear-gradient(145deg,#f5f3ff,#ede9fe)',
            }}
          >
            {activeDualDeviceConfig ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 p-4 text-center">
                <div
                  className={`w-20 h-20 rounded-full flex items-center justify-center shadow-md font-bold text-2xl text-white tracking-wide transition-all ${
                    isSpeaking ? 'ring-4 ring-indigo-300 scale-105' : isLiveConnected ? 'ring-2 ring-indigo-200' : ''
                  }`}
                  style={{
                    background:
                      activeDualDeviceConfig.deviceSide === 'A'
                        ? 'linear-gradient(135deg,#4f46e5,#6366f1)'
                        : 'linear-gradient(135deg,#0d9488,#14b8a6)',
                  }}
                >
                  {activeDualDeviceConfig.selfName.slice(0, 2).toUpperCase()}
                </div>
                <div className="space-y-0.5 max-w-full px-1">
                  <p className="text-xs font-semibold text-slate-500">
                    โหมดวาง 2 เครื่อง · ฝ่าย {activeDualDeviceConfig.deviceSide}
                  </p>
                  <p className="text-base font-bold text-slate-900 truncate">
                    {activeDualDeviceConfig.selfName}
                  </p>
                  <p className="text-xs font-semibold text-indigo-700 leading-snug truncate">
                    {activeDualDeviceConfig.selfRole} · เสียง {activeDualDeviceConfig.selfVoice}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {isSpeaking
                      ? 'กำลังพูดโต้ตอบ...'
                      : activeDualDeviceConfig.speakFirst
                      ? 'ฝ่ายเริ่มพูด · วางลำโพงใกล้อีกเครื่องได้เลย'
                      : 'ฝ่ายรอฟัง · กำลังฟังเสียงจากอีกเครื่อง'}
                  </p>
                </div>
              </div>
            ) : activeRoleplayConfig ? (
              /* Clean Character Profile Card for Roleplay Mode (No Avatar) */
              <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 p-4 text-center">
                <div
                  className={`w-20 h-20 rounded-full flex items-center justify-center shadow-md font-bold text-2xl text-white tracking-wide transition-all ${
                    isSpeaking ? 'ring-4 ring-indigo-300 scale-105' : isLiveConnected ? 'ring-2 ring-indigo-200' : ''
                  }`}
                  style={{
                    background:
                      activeRoleplayConfig.mission.aiVoiceGender === 'male'
                        ? 'linear-gradient(135deg,#334155,#4f46e5)'
                        : 'linear-gradient(135deg,#4f46e5,#7c3aed)',
                  }}
                >
                  {activeRoleplayConfig.mission.aiRoleName
                    .split(/\s+/)
                    .map((w) => w[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </div>
                <div className="space-y-0.5 max-w-full px-1">
                  <p className="text-base font-bold text-slate-900 truncate">
                    {activeRoleplayConfig.mission.aiRoleName}
                  </p>
                  <p className="text-xs font-semibold text-indigo-700 leading-snug">
                    {activeRoleplayConfig.mission.aiRoleTitleTh}
                  </p>
                  <p className="text-[11px] text-slate-500 flex items-center justify-center gap-1 mt-0.5">
                    <MapPin className="w-3 h-3 shrink-0" />
                    <span className="truncate">{activeRoleplayConfig.mission.location}</span>
                  </p>
                </div>
                {isLiveConnected && (
                  <div className="flex gap-1 items-end h-4 mt-1">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="wave-bar" style={{ animationDelay: `${i * 0.12}s` }} />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              /* Personalized Free Talk Tutor Card */
              <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 p-3 sm:p-4 text-center">
                <div
                  className={`w-16 h-16 md:w-20 md:h-20 rounded-full flex items-center justify-center shadow-lg pulse-ring ${
                    isLiveConnected ? 'ring-2 ring-indigo-300' : ''
                  }`}
                  style={{
                    background:
                      activeLang === 'EN'
                        ? 'linear-gradient(135deg,#4f46e5,#06b6d4)'
                        : 'linear-gradient(135deg,#7c3aed,#5b21b6)',
                  }}
                >
                  <span className="text-2xl md:text-3xl">
                    {activeLang === 'EN' ? '👨‍🏫' : activeLang === 'CN' ? '🇨🇳' : '🇹🇭'}
                  </span>
                </div>
                <div className="space-y-0.5 max-w-full px-1">
                  <p className="text-xs md:text-sm font-bold text-indigo-700 truncate">
                    {getEffectiveTutorName(tutorProfile, activeLang)}
                  </p>
                  <p className="text-[11px] text-slate-600 truncate">
                    {TUTOR_PERSONA_MAP[tutorProfile.personaId]?.nameTh || 'ติวเตอร์ใจดี อบอุ่น'}
                  </p>
                  <p className="text-[10px] text-slate-500 truncate">
                    เสียง {tutorProfile.voiceDisplayName || tutorProfile.voiceName}
                    {tutorProfile.streetSlangMode ? ' · สแลงข้างถนน' : ''}
                  </p>
                </div>
                {!isCalling && (
                  <button
                    type="button"
                    onClick={() => setShowTutorCustomizer(true)}
                    className="mt-0.5 px-2.5 py-1.5 rounded-lg bg-white/90 hover:bg-white border border-indigo-200 text-[11px] font-semibold text-indigo-700 inline-flex items-center gap-1 shadow-2xs cursor-pointer transition-colors"
                  >
                    <Settings2 size={12} />
                    <span>เปลี่ยนเสียง/นิสัย</span>
                  </button>
                )}
                {isLiveConnected && (
                  <div className="flex gap-1 items-end h-4">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="wave-bar" style={{ animationDelay: `${i * 0.12}s` }} />
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* Label */}
            <div className="absolute bottom-2 right-2 badge badge-indigo text-[9px]">
              {activeRoleplayConfig
                ? activeRoleplayConfig.mission.aiRoleName
                : getEffectiveTutorName(tutorProfile, activeLang)}
            </div>
          </div>
          
          {/* User Camera and Screen Share */}
          <div className="shrink-0 bg-black overflow-hidden relative w-1/3 md:w-full h-[160px] md:h-[140px] lg:h-[155px] rounded-2xl shadow-inner">
            {screenStream && (
              <video 
                 ref={screenVideoRef} 
                 autoPlay 
                 playsInline 
                 muted 
                 className="absolute inset-0 w-full h-full object-contain bg-black z-10" 
              />
            )}
            <video ref={videoRef} autoPlay playsInline muted className={`w-full h-full object-cover ${facingMode === 'user' ? 'transform scale-x-[-1]' : ''}`} />
            {!isVidOn && !screenStream && (
              <div className="absolute inset-0 bg-slate-900 flex flex-col items-center justify-center gap-1.5 z-10 text-slate-300">
                <div className="p-2 rounded-full bg-slate-800 border border-slate-700">
                  <VideoOff className="text-slate-400" size={20} />
                </div>
                <span className="text-[10px] font-medium text-slate-300">ปิดกล้อง (คอลเสียง)</span>
              </div>
            )}
            {/* User camera label */}
            <div className={`absolute bottom-2 left-2 px-2 py-0.5 rounded text-white text-[10px] md:text-xs tracking-widest font-semibold backdrop-blur-sm ${screenStream ? 'z-20 bg-indigo-900/70 border border-indigo-500/30' : 'z-20 bg-black/60'}`}>
              {screenStream ? 'แชร์หน้าจอ' : 'คุณ'}
            </div>
          </div>
        </div>

        {/* ── Call Error / Connection Status Banner ── */}
        {callError && (
          <div className="shrink-0 flex items-start justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium shadow-xs">
            <div className="flex-1 leading-relaxed flex flex-wrap items-center gap-2">
              <span>{callError}</span>
              {liveLockConflict && (
                <button
                  type="button"
                  onClick={() => void startCallWithCreditCheck(true)}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  วางสายเดิมแล้วเริ่มคอลนี้
                </button>
              )}
              {(callError.includes('BYOK') || callError.includes('API Key')) && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                  className="ml-1 underline font-bold text-rose-900 hover:text-rose-700 cursor-pointer"
                >
                  ตั้งค่า BYOK
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCallError(null)}
              className="shrink-0 p-1 rounded-lg hover:bg-rose-100 text-rose-500 cursor-pointer"
              aria-label="ปิดข้อความแจ้งเตือน"
            >
              <X size={14} />
            </button>
          </div>
        )}
        {!callError && callStatusMsg && isCalling && (
          <div className="shrink-0 flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-semibold">
            <Loader2 size={14} className="animate-spin shrink-0 text-indigo-600" />
            <span>{callStatusMsg}</span>
          </div>
        )}

        {/* ── Call Controls — Elegant Premium ── */}
        <div
          className="flex justify-center gap-2.5 sm:gap-3 shrink-0 flex-wrap p-3 rounded-2xl"
          style={{
            background: 'rgba(255,255,255,0.92)',
            backdropFilter: 'blur(20px)',
            border: '1px solid rgba(124,58,237,0.15)',
            boxShadow: '0 4px 24px rgba(124,58,237,0.12), 0 2px 8px rgba(0,0,0,0.06)',
          }}
        >
          {isCalling ? (
            <>
              {/* Call Timer & Active Rate Badge */}
              <div id="tutorial-call-rate-badge" className="flex items-center gap-1.5 self-center flex-wrap">
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-700 font-mono text-xs font-bold shadow-xs">
                  <Clock size={14} className="text-indigo-600 animate-pulse" />
                  <span>{formatCallTime(callDurationSeconds)}</span>
                </div>

                {/* Rate indicator badge */}
                {isSuperAdmin ? (
                  isByokActive ? (
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                      className="text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 transition-all bg-gradient-to-r from-amber-50 to-orange-50 text-amber-950 border-amber-300 hover:brightness-95 shadow-xs"
                      title={`สิทธิ์ Owner: กำลังจำลองเรตของแพลนนี้ • ${formatByokUploadRateShort(activeRates, userSub?.byokUploadCount)}`}
                    >
                      <Key size={11} className="text-amber-600" />
                      <span>👑 Owner ({userSub?.tier === 'ULTRA' ? 'VIP' : (userSub?.tier || 'VIP')}): {formatByokCallRateShort(activeRates)}</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                      className="text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 transition-all bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
                      title="สิทธิ์ Owner: โหมดปกติ (คลิกเพื่อตั้งค่า BYOK)"
                    >
                      <Key size={11} className="text-amber-600" />
                      <span>👑 Owner ({userSub?.tier === 'ULTRA' ? 'VIP' : (userSub?.tier || 'VIP')}): {isVidOn ? 'วิดีโอ 3 เครดิต/30วิ' : 'เสียง 1 เครดิต/30วิ'}</span>
                    </button>
                  )
                ) : isRegularAdmin ? (
                  isByokActive ? (
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                      className="text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 transition-all bg-gradient-to-r from-amber-50 to-emerald-50 text-emerald-900 border-emerald-300 hover:brightness-95 shadow-xs"
                      title="สิทธิ์แอดมิน: โทรฟรีไม่อั้นทั้งหมดเมื่อเปิดใช้งาน BYOK"
                    >
                      <Key size={11} className="text-amber-600" />
                      <span>Admin BYOK: โทรฟรีไม่อั้น (0 เครดิต)</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                      className="text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 transition-all bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100 animate-pulse"
                      title="คลิกเพื่อใส่ BYOK และรับสิทธิ์โทรฟรีสำหรับแอดมิน"
                    >
                      <Key size={11} className="text-rose-600" />
                      <span>Admin: คลิกใส่ BYOK เพื่อโทรฟรี (ตอนนี้คิดเรตปกติ)</span>
                    </button>
                  )
                ) : isByokActive ? (
                  <button
                    onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                    className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border flex items-center gap-1 transition-all ${
                      activeRates.isCallUnlimited
                        ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                        : 'bg-indigo-50 text-indigo-800 border-indigo-300 hover:bg-indigo-100'
                    }`}
                    title={`คลิกเพื่อตรวจสอบหรือเปลี่ยน Gemini API Key (BYOK) • ${formatByokUploadRateShort(activeRates, userSub?.byokUploadCount)}`}
                  >
                    <Key size={11} className="text-amber-600" />
                    <span>BYOK: {formatByokCallRateShort(activeRates)}</span>
                  </button>
                ) : (
                  <span className={`text-[10px] font-semibold px-2 py-1 rounded-lg border hidden sm:inline-block ${
                    isVidOn 
                      ? 'bg-purple-50 text-purple-700 border-purple-200' 
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  }`}>
                    {isVidOn ? 'วิดีโอ 3 เครดิต/30วิ' : 'เสียง 1 เครดิต/30วิ'}
                  </span>
                )}
              </div>

              {/* Speaking waveform */}
              {isSpeaking && (
                <div className="flex items-center gap-1 mr-1 self-center">
                  {[0,1,2,3,4].map(i => <div key={i} className="wave-bar" style={{ animationDelay: `${i*0.12}s` }} />)}
                </div>
              )}
              <button
                id="tutorial-call-mic"
                onClick={toggleMic}
                className={`p-3 rounded-xl transition-all duration-200 hover:scale-105 ${
                  isMicOn
                    ? 'text-indigo-700 hover:bg-indigo-50'
                    : 'bg-red-50 text-red-500 border border-red-200'
                }`}
                style={isMicOn ? { background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' } : {}}
              >
                {isMicOn ? <Mic size={20} /> : <MicOff size={20} />}
              </button>
              <button
                id="tutorial-call-video"
                onClick={toggleVid}
                className={`p-3 rounded-xl transition-all duration-200 hover:scale-105 ${
                  isVidOn
                    ? 'text-indigo-700 hover:bg-indigo-50'
                    : 'bg-red-50 text-red-500 border border-red-200'
                }`}
                style={isVidOn ? { background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' } : {}}
              >
                {isVidOn ? <Video size={20} /> : <VideoOff size={20} />}
              </button>
              <button
                onClick={toggleCamera}
                className="p-3 rounded-xl text-indigo-700 hover:scale-105 transition-all"
                style={{ background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' }}
                title="สลับกล้อง"
              >
                <RefreshCcw size={20} />
              </button>
              <button
                id="tutorial-call-screen-share"
                onClick={toggleScreenShare}
                className={`p-3 rounded-xl transition-all duration-200 hover:scale-105 ${
                  screenStream ? 'text-indigo-600' : 'text-indigo-700'
                }`}
                style={screenStream
                  ? { background: 'var(--c-indigo-pale)', border: '1px solid rgba(124,58,237,0.3)' }
                  : { background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' }
                }
                title={screenStream ? 'หยุดแชร์' : 'แชร์หน้าจอ'}
              >
                {screenStream ? <MonitorOff size={20} /> : <MonitorUp size={20} />}
              </button>
              <button
                id="tutorial-call-plus"
                onClick={() => setIsDocBoardOpen(!isDocBoardOpen)}
                className={`p-3 rounded-xl transition-all duration-200 hover:scale-105 ${
                  isDocBoardOpen ? 'text-indigo-600' : 'text-indigo-700'
                }`}
                style={isDocBoardOpen
                  ? { background: 'var(--c-indigo-pale)', border: '1px solid rgba(124,58,237,0.3)' }
                  : { background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' }
                }
                title={isDocBoardOpen ? 'ปิดเอกสาร' : 'เปิดเอกสาร'}
              >
                {isDocBoardOpen ? <Minus size={20} /> : <Plus size={20} />}
              </button>
              <button
                id="tutorial-call-cc"
                onClick={() => setIsCcEnabled(!isCcEnabled)}
                className={`p-3 rounded-xl transition-all duration-200 hover:scale-105 ${
                  isCcEnabled ? 'text-indigo-600' : 'text-indigo-700'
                }`}
                style={isCcEnabled
                  ? { background: 'var(--c-indigo-pale)', border: '1px solid rgba(124,58,237,0.3)' }
                  : { background: 'var(--c-surface-3)', border: '1px solid rgba(124,58,237,0.15)' }
                }
                title={isCcEnabled ? 'ปิดสคริปต์ / ซับไตเติ้ล' : 'เปิดสคริปต์ / ซับไตเติ้ล'}
              >
                <div className="font-black text-[13px] leading-none w-5 h-5 flex items-center justify-center border-2 rounded-sm border-current">CC</div>
              </button>
              <button
                onClick={handleEndCall}
                className="p-3 rounded-xl text-white transition-all hover:scale-105"
                style={{ background: 'linear-gradient(135deg,#ef4444,#dc2626)', boxShadow: '0 2px 12px rgba(239,68,68,0.35)' }}
                title={activeRoleplayConfig ? 'จบภารกิจ & ดูใบสรุปผลฟรี' : 'วางสาย'}
              >
                <PhoneOff size={20} />
              </button>
            </>
          ) : (
            <motion.button
              id="tutorial-call-start"
              whileHover={{ scale: 1.04 }}
              whileTap={{ scale: 0.97 }}
              onClick={async () => {
                const ok = await startCallWithCreditCheck();
                if (ok) setAvatarState('greeting');
              }}
              className="flex items-center gap-2.5 text-white font-bold px-7 py-3 rounded-2xl text-sm"
              style={{ background: 'linear-gradient(135deg,#7c3aed,#5b21b6)', boxShadow: '0 4px 18px rgba(124,58,237,0.4)' }}
            >
              <Phone size={20} fill="currentColor" />
              {activeLang === 'EN'
                ? 'เริ่มสนทนากับ Mr.Pe'
                : activeLang === 'CN'
                  ? 'เริ่มสนทนาภาษาจีน'
                  : 'เริ่มสนทนาภาษาไทย'
              }
            </motion.button>
          )}
        </div>

        {/* ── Subtitles / Script Box (Strictly isolated scroll box, chronological order, 2-mode toggle) ── */}
        {isCalling && isCcEnabled && (
          <div className="bg-gray-900 rounded-2xl shadow-inner border border-gray-800 flex flex-col h-[230px] sm:h-[250px] lg:h-[260px] shrink-0 overflow-hidden text-sm">
            <div className="px-3 py-2 border-b border-gray-800 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400 shrink-0 bg-gray-950/60">
              <span className="font-semibold text-gray-200 flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
                สคริปต์สด (CC)
              </span>
              <div className="flex items-center gap-1.5">
                <TranscriptScrollModeToggle
                  scrollMode={ccScroll.scrollMode}
                  onSelectAuto={ccScroll.selectAutoMode}
                  onSelectFree={ccScroll.selectFreeMode}
                  theme="dark"
                  compact
                />
                <button
                  type="button"
                  onClick={() => setIsCcEnabled(false)}
                  className="text-gray-400 hover:text-white p-1 rounded-lg hover:bg-gray-800 transition-colors cursor-pointer"
                  title="ปิดสคริปต์"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={ccScroll.containerRef}
                onScroll={ccScroll.handleScroll}
                onWheel={ccScroll.handleWheel}
                onTouchStart={ccScroll.handleTouchStart}
                className="flex-1 overflow-y-auto overscroll-contain p-3 pb-11 flex flex-col gap-2.5 scrollbar-thin scrollbar-thumb-white/20 scrollbar-track-transparent"
              >
                {transcripts.length === 0 ? (
                  <div className="flex items-center justify-center h-full text-gray-500 font-medium py-3">
                    กำลังรอการสนทนา...
                  </div>
                ) : (
                  transcripts.map(t => (
                    <div key={t.id} className={t.role === 'user' ? 'text-right' : 'text-left'}>
                      <span className={t.role === 'user' ? 'text-amber-400 font-bold mr-2' : 'text-emerald-400 font-bold mr-2'}>
                        {t.role === 'user'
                          ? 'คุณ:'
                          : activeRoleplayConfig
                          ? `${activeRoleplayConfig.mission.aiRoleName}:`
                          : activeLang === 'CN'
                          ? 'หลี่เหล่าซือ:'
                          : activeLang === 'EN'
                          ? 'Mr.Pe:'
                          : 'ครูไทย AI:'}
                      </span>
                      <span className="text-gray-100 leading-relaxed">{t.text}</span>
                    </div>
                  ))
                )}
              </div>

              <JumpToLatestButton
                visible={ccScroll.showJumpButton}
                unseenCount={ccScroll.unseenCount}
                onClick={ccScroll.jumpToLatest}
                theme="dark"
              />
            </div>
          </div>
        )}
      </div>

      {/* Right: Board/Canvas Wrapper */}
      <div className="flex-1 min-w-0 flex flex-col gap-2 md:gap-4 md:h-full md:min-h-0 overflow-y-auto overscroll-contain pr-1 pb-4">
        {/* Live Roleplay Mission HUD (Shown during active Roleplay call) */}
        {isCalling && activeRoleplayConfig && (
          <div id="tutorial-roleplay-live-hud" className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 shrink-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-indigo-600">
                  <span>ภารกิจที่กำลังทำ</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-emerald-700 tabular-nums">
                    สำเร็จแล้ว {roleplayObjectives.filter(Boolean).length}/3 ข้อ
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900 truncate mt-0.5">
                  {activeRoleplayConfig.mission.titleTh}
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowMidCallBriefing(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 text-slate-700 hover:text-indigo-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>ดูการ์ดภารกิจ</span>
                </button>

                {activeRoleplayConfig.assistMode && (
                  <button
                    type="button"
                    onClick={handleRequestRoleplayHint}
                    disabled={isRequestingHint || !isLiveConnected}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {isRequestingHint ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <HelpCircle className="w-3.5 h-3.5" />
                    )}
                    <span>ขอตัวช่วย</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleRequestSpeakSlower}
                  disabled={isRequestingSlower || !isLiveConnected}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Volume1 className="w-3.5 h-3.5" />
                  <span>พูดช้าลง</span>
                </button>
              </div>
            </div>

            {/* Live 3-Objective Checklist */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {activeRoleplayConfig.mission.objectives.map((objText, idx) => {
                const done = roleplayObjectives[idx];
                return (
                  <div
                    key={idx}
                    className={`flex items-start gap-2 p-2.5 rounded-xl border text-xs transition-all ${
                      done
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-medium'
                        : 'bg-slate-50/70 border-slate-200/80 text-slate-700'
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
                    )}
                    <span className={done ? 'line-through decoration-emerald-500/60' : ''}>
                      {idx + 1}. {objText}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Brief objective completed toast */}
            {roleplayObjectiveToast && (
              <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold shadow-xs">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{roleplayObjectiveToast}</span>
              </div>
            )}

            {/* All 3 Objectives Completed Banner */}
            {roleplayObjectives.every(Boolean) && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-emerald-900">
                  <Award className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>เยี่ยมมาก! คุณทำครบทั้ง 3 ภารกิจแล้ว สามารถคุยปิดท้ายหรือจบสายดูใบสรุปผลฟรีได้เลย</span>
                </div>
                <button
                  type="button"
                  onClick={handleEndCall}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors whitespace-nowrap cursor-pointer"
                >
                  จบสาย & ดูใบสรุปผลฟรี
                </button>
              </div>
            )}
          </div>
        )}
        
        {/* Doc Board (Optional) */}
        {isDocBoardOpen && (
          <div className="flex-1 bg-white rounded-2xl border border-indigo-100 shadow-sm overflow-hidden flex flex-col relative min-h-[340px] md:min-h-[420px] max-h-[70vh] md:max-h-[78vh] shrink-0">
            {/* Header Toolbar */}
            <div className="bg-indigo-50/70 text-gray-700 border-b border-indigo-100 p-2.5 sm:p-3 flex flex-wrap justify-between items-center gap-2 shrink-0">
               <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-indigo-800">
                 <ImagePlus size={16} className="text-indigo-600 shrink-0" />
                 <span className="truncate">กระดานรูปภาพ / เอกสาร</span>
               </div>
               
               <div className="flex items-center flex-wrap gap-1 sm:gap-2">
                 {/* PDF Page Navigation & Jump */}
                 {docPdfFile && (
                   <div className="flex items-center gap-1 bg-white/80 px-2 py-0.5 rounded-xl border border-indigo-100 shadow-xs">
                     <button 
                       onClick={() => goToPdfPage(docPdfPage - 1)} 
                       disabled={docPdfPage <= 1} 
                       className="p-1 disabled:opacity-30 hover:bg-indigo-50 text-indigo-600 rounded-lg transition-colors"
                       title="หน้าก่อนหน้า"
                     >
                       <ChevronLeft size={17}/>
                     </button>

                     <div className="flex items-center gap-1 text-xs font-bold text-indigo-900">
                       <span>หน้า</span>
                       <input 
                         type="number"
                         min={1}
                         max={docPdfNumPages || 1}
                         value={docPdfInputPage}
                         onChange={(e) => setDocPdfInputPage(e.target.value)}
                         onKeyDown={(e) => {
                           if (e.key === 'Enter') {
                             const num = parseInt(docPdfInputPage, 10);
                             if (!isNaN(num)) goToPdfPage(num);
                           }
                         }}
                         onBlur={() => {
                           const num = parseInt(docPdfInputPage, 10);
                           if (!isNaN(num)) goToPdfPage(num);
                           else setDocPdfInputPage(String(docPdfPage));
                         }}
                         className="w-10 text-center py-0.5 px-1 border border-indigo-200 rounded-md text-xs font-bold text-indigo-700 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white"
                         title="พิมพ์เลขหน้าแล้วกด Enter เพื่อข้ามหน้า"
                       />
                       <span>/ {docPdfNumPages || 1}</span>
                     </div>

                     <button 
                       onClick={() => goToPdfPage(docPdfPage + 1)} 
                       disabled={docPdfPage >= docPdfNumPages} 
                       className="p-1 disabled:opacity-30 hover:bg-indigo-50 text-indigo-600 rounded-lg transition-colors"
                       title="หน้าถัดไป"
                     >
                       <ChevronRight size={17}/>
                     </button>
                   </div>
                 )}

                 {/* Zoom Controls for Image */}
                 {docImageBase64 && !docPdfFile && (
                   <div className="hidden sm:flex items-center gap-1 bg-white/80 px-1.5 py-0.5 rounded-xl border border-indigo-100 shadow-xs">
                     <button
                       onClick={() => setDocScale(s => Math.min(s + 0.25, 4))}
                       className="p-1 hover:bg-indigo-50 text-indigo-600 rounded-lg transition-colors"
                       title="ซูมเข้า"
                     >
                       <ZoomIn size={15} />
                     </button>
                     <span className="text-[11px] font-bold text-indigo-900 min-w-[34px] text-center">
                       {Math.round(docScale * 100)}%
                     </span>
                     <button
                       onClick={() => setDocScale(s => Math.max(s - 0.25, 0.5))}
                       className="p-1 hover:bg-indigo-50 text-indigo-600 rounded-lg transition-colors"
                       title="ซูมออก"
                     >
                       <ZoomOut size={15} />
                     </button>
                     <button
                       onClick={() => { setDocScale(1); setDocPan({ x: 0, y: 0 }); }}
                       className="p-1 hover:bg-indigo-50 text-gray-500 rounded-lg transition-colors"
                       title="รีเซ็ตขนาด"
                     >
                       <RotateCcw size={13} />
                     </button>
                   </div>
                 )}

                 {/* Fullscreen Button — Top Right */}
                 {(docImageBase64 || docPdfFile) && (
                   <button 
                     onClick={() => setIsPdfFullscreen(true)} 
                     className="flex items-center gap-1.5 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors"
                     title="ดูแบบเต็มจอ"
                   >
                     <Maximize2 size={14}/>
                     <span>ดูแบบเต็มจอ</span>
                   </button>
                 )}

                 {/* Upload / Replace & Remove */}
                 {(docImageBase64 || docPdfFile) && (
                   <div className="flex items-center gap-1 pl-1 border-l border-indigo-200">
                     <label className="cursor-pointer text-indigo-600 hover:text-indigo-800 transition-colors p-1 hover:bg-indigo-100 rounded-lg" title="เปลี่ยนภาพ/เอกสารใหม่">
                       <ImagePlus size={16} />
                       <input type="file" accept="image/*,application/pdf" className="hidden" onChange={handleDocUpload} />
                     </label>
                     <button 
                       onClick={() => { 
                         setDocImageBase64(null); 
                         setDocPdfFile(null); 
                         setDocImageObj(null); 
                         docImageRef.current = null; 
                         setDocOverlayText(''); 
                         setDocImageError(false); 
                       }} 
                       className="text-red-500 hover:text-red-700 transition-colors p-1 hover:bg-red-50 rounded-lg" 
                       title="ลบภาพ/เอกสาร"
                     >
                        <Trash2 size={16} />
                     </button>
                   </div>
                 )}
               </div>
            </div>

            {/* Content Display Area (Flexible height & vertically scrollable for clear viewing) */}
            <div className="flex-1 relative overflow-auto bg-slate-50 flex flex-col p-2 sm:p-4 scrollbar-thin scrollbar-thumb-indigo-200">
               {!docImageBase64 && !docPdfFile ? (
                 <label id="tutorial-call-upload" className="flex flex-col items-center justify-center w-full min-h-[220px] border-2 border-dashed border-indigo-200 rounded-2xl cursor-pointer hover:bg-indigo-50/60 transition-colors m-auto p-6">
                   <div className="w-14 h-14 rounded-2xl bg-indigo-100/70 text-indigo-600 flex items-center justify-center mb-3 shadow-inner">
                     <ImagePlus size={28} />
                   </div>
                   <span className="text-sm text-indigo-900 font-bold mb-1">คลิกเพื่ออัปโหลดรูปภาพ หรือ PDF</span>
                   <span className="text-xs text-indigo-400">รูปภาพแบบฝึกหัด การบ้าน เอกสาร หรือข้อสอบ (AI จะอ่านเนื้อหาทันที)</span>
                   <input type="file" accept="image/*,application/pdf" className="hidden" onChange={handleDocUpload} />
                 </label>
               ) : docPdfFile ? (
                 <div ref={pdfPageContainerRef} className="w-full flex-1 flex flex-col items-center overflow-y-auto">
                    {pdfResumeNotice && (
                      <div className="w-full max-w-[680px] mb-2 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-between gap-2 text-xs text-indigo-900">
                        <span className="tabular-nums">เปิดต่อจากหน้าล่าสุดที่คุณอ่านค้างไว้ (หน้า {pdfResumeNotice})</span>
                        <button
                          type="button"
                          onClick={() => goToPdfPage(1)}
                          className="font-bold text-indigo-700 hover:text-indigo-900 underline whitespace-nowrap cursor-pointer"
                        >
                          กลับหน้า 1
                        </button>
                      </div>
                    )}
                    <Document
                       file={docPdfFile}
                       onLoadSuccess={({ numPages }) => {
                         setDocPdfNumPages(numPages);
                         setDocPdfInputPage(String(docPdfPage));
                       }}
                       loading={<div className="text-gray-400 py-10 font-medium">กำลังโหลด PDF...</div>}
                    >
                       <Page 
                         pageNumber={docPdfPage} 
                         renderTextLayer={false} 
                         renderAnnotationLayer={false} 
                         onRenderSuccess={capturePdfPageForAI}
                         className="shadow-md mb-2 rounded-lg overflow-hidden border border-gray-200" 
                         width={Math.min(window.innerWidth > 768 ? 680 : window.innerWidth - 60, 800)} 
                       />
                    </Document>
                 </div>
               ) : (
                 <div className="w-full flex-1 flex flex-col items-center justify-start overflow-y-auto py-2">
                    {docImageError ? (
                      <div className="flex flex-col items-center justify-center w-full h-full text-indigo-400 py-10">
                        <FileText size={48} className="mb-2 opacity-50" />
                        <span className="text-sm font-medium">ไฟล์ถูกอัปโหลดสำเร็จ (AI มองเห็นเนื้อหา)</span>
                        <span className="text-xs opacity-70 mt-1">บราวเซอร์ไม่รองรับการแสดงผลรูปภาพนี้</span>
                      </div>
                    ) : (
                      <div className="w-full flex flex-col items-center">
                        <img 
                          src={docImageBase64} 
                          alt="Uploaded Doc" 
                          onError={() => setDocImageError(true)}
                          className="w-full max-w-2xl rounded-xl shadow-md border border-gray-200 object-contain cursor-zoom-in transition-transform duration-150"
                          style={{ 
                             transform: `scale(${docScale}) translate(${docPan.x}px, ${docPan.y}px)`,
                             transformOrigin: 'top center'
                          }}
                          onClick={() => setIsPdfFullscreen(true)}
                          title="คลิกเพื่อดูแบบเต็มจอ"
                        />
                        <p className="text-[11px] text-gray-400 mt-2 font-medium">
                          แตะหรือคลิกที่รูปภาพเพื่อเปิดโหมดดูเต็มจอ
                        </p>
                      </div>
                    )}
                    {docOverlayText && (
                      <div className="w-full max-w-2xl mt-3 bg-yellow-50/95 backdrop-blur text-yellow-900 p-3.5 rounded-xl shadow border border-yellow-200 text-xs sm:text-sm font-medium whitespace-pre-wrap">
                         {docOverlayText}
                      </div>
                    )}
                 </div>
               )}
            </div>
          </div>
        )}

        {/* Main Board */}
        <div id="tutorial-call-board" className="flex-1 bg-white rounded-2xl border border-indigo-100 shadow-sm overflow-hidden flex flex-col relative min-h-[250px] md:min-h-[300px] shrink-0">
          {/* Canvas Toolbar */}
          <div className="bg-indigo-50/60 border-b border-indigo-100 p-3 flex justify-between items-center shrink-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-indigo-700">
              <Edit3 size={16} />{' '}
              {activeRoleplayConfig
                ? 'กระดานตัวช่วย & ประโยคแนะนำระหว่างภารกิจ'
                : `บอร์ดการเรียน ${activeLang === 'EN' ? 'ภาษาอังกฤษ' : activeLang === 'CN' ? 'ภาษาจีน' : 'ภาษาไทย'}`}
            </div>
          </div>

        {/* Canvas Content Area */}
        <div className="flex-1 relative overflow-hidden" style={{ background: 'linear-gradient(135deg,#f8f7ff 0%,#f0effe 100%)' }}>
          <AnimatePresence mode="wait">
             {normalizeBoardData(boardData) ? (
               renderDynamicCanvas()
             ) : (
                <motion.div 
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center h-full w-full text-gray-400 p-8 text-center"
                >
                  <Edit3 size={48} className="mb-4 text-indigo-300" />
                  {activeRoleplayConfig ? (
                    <>
                      <p className="text-lg font-semibold text-slate-700">กระดานตัวช่วยพร้อมใช้งาน</p>
                      <p className="text-sm mt-2 max-w-md mx-auto text-slate-500 leading-relaxed">
                        {activeRoleplayConfig.assistMode
                          ? 'ถ้านึกประโยคไม่ออก กดปุ่ม "ขอตัวช่วย" ด้านบนได้เลย AI จะขึ้นประโยคตัวอย่างพร้อมคำแปลบนกระดานนี้ให้ทันที'
                          : 'สนทนาโต้ตอบตามธรรมชาติได้เลย หากลืมรายละเอียดภารกิจสามารถกดปุ่ม "ดูการ์ดภารกิจ" ด้านบนได้ตลอดเวลา'}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xl font-semibold text-gray-700">กระดานเรียน AI Tutor</p>
                      <p className="text-sm mt-2 max-w-sm mx-auto text-gray-500">รอให้อาจารย์ AI นำคำศัพท์ ไวยากรณ์ หรือประโยคขึ้นหน้ากระดาน...</p>
                      <button
                        onClick={() => {
                          setBoardData(activeLang === 'CN' ? {
                            items: [
                              { word: '你好', pinyin: 'nǐ hǎo', meaning: 'สวัสดี', example: '你好！很高兴认识你。' },
                              { word: '谢谢', pinyin: 'xiè xie', meaning: 'ขอบคุณ', example: '谢谢你的帮助。' },
                              { word: '再见', pinyin: 'zài jiàn', meaning: 'ลาก่อน', example: '明天见，再见！' },
                              { word: '苹果', pinyin: 'píng guǒ', meaning: 'แอปเปิ้ล', example: '我喜欢吃苹果。' }
                            ]
                          } : {
                            items: [
                              { word: 'Welcome', pinyin: '/ˈwel.kəm/', meaning: 'ยินดีต้อนรับ', example: 'Welcome to your AI Tutor session!' },
                              { word: 'Vocabulary', pinyin: '/vəˈkæb.jə.ler.i/', meaning: 'คำศัพท์', example: 'Let us practice 20 vocabulary words together.' },
                              { word: 'Conversation', pinyin: '/ˌkɑːn.vɚˈseɪ.ʃən/', meaning: 'การสนทนา', example: 'Practice real-time speaking conversation.' }
                            ]
                          });
                        }}
                        className="mt-4 px-4 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-xl text-xs font-semibold border border-indigo-200 transition-colors shadow-sm cursor-pointer"
                      >
                        ✨ ทดลองแสดงตัวอย่างคำศัพท์บนกระดาน
                      </button>
                    </>
                  )}
                </motion.div>
             )}
          </AnimatePresence>
        </div>
        </div>
      </div>
      </div>
      )}

      {/* Fullscreen Document/Image Portal Modal */}
      {isPdfFullscreen && (docImageBase64 || docPdfFile) && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[999999] bg-slate-900/95 flex flex-col h-screen w-screen overflow-hidden backdrop-blur-md select-none">
          {/* Top Bar locked at top with safe-area padding */}
          <div className="shrink-0 z-10 bg-slate-900/90 border-b border-white/10 px-4 sm:px-6 py-3 flex items-center justify-between gap-3 pt-[max(env(safe-area-inset-top),16px)] text-white">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 bg-indigo-600/30 text-indigo-400 rounded-xl shrink-0 border border-indigo-500/30">
                <FileText size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  {docPdfFile ? (typeof docPdfFile === 'string' ? 'PDF Document' : docPdfFile.name) : 'รูปภาพ / เอกสารที่อัปโหลด'}
                </h3>
                <p className="text-[11px] text-indigo-300">โหมดดูเต็มจอ (AI ยังคงเห็นภาพและสนทนาได้ต่อเนื่อง)</p>
              </div>
            </div>

            {/* Middle Controls (Page Navigation or Zoom) */}
            <div className="flex items-center gap-2 sm:gap-3">
              {docPdfFile && (
                <div className="flex items-center gap-1.5 bg-white/10 px-3 py-1 rounded-xl border border-white/15">
                  <button 
                    onClick={() => goToPdfPage(docPdfPage - 1)} 
                    disabled={docPdfPage <= 1} 
                    className="p-1 disabled:opacity-30 hover:bg-white/10 rounded-lg transition-colors text-white"
                    title="หน้าก่อนหน้า"
                  >
                    <ChevronLeft size={18}/>
                  </button>

                  <div className="flex items-center gap-1 text-xs font-bold text-white">
                    <span>หน้า</span>
                    <input 
                      type="number"
                      min={1}
                      max={docPdfNumPages || 1}
                      value={docPdfInputPage}
                      onChange={(e) => setDocPdfInputPage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const num = parseInt(docPdfInputPage, 10);
                          if (!isNaN(num)) goToPdfPage(num);
                        }
                      }}
                      onBlur={() => {
                        const num = parseInt(docPdfInputPage, 10);
                        if (!isNaN(num)) goToPdfPage(num);
                        else setDocPdfInputPage(String(docPdfPage));
                      }}
                      className="w-12 text-center py-0.5 px-1 bg-white/20 border border-white/30 rounded-md text-xs font-bold text-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
                      title="พิมพ์เลขหน้าแล้วกด Enter เพื่อข้ามหน้า"
                    />
                    <span>/ {docPdfNumPages || 1}</span>
                  </div>

                  <button 
                    onClick={() => goToPdfPage(docPdfPage + 1)} 
                    disabled={docPdfPage >= docPdfNumPages} 
                    className="p-1 disabled:opacity-30 hover:bg-white/10 rounded-lg transition-colors text-white"
                    title="หน้าถัดไป"
                  >
                    <ChevronRight size={18}/>
                  </button>
                </div>
              )}

              {docImageBase64 && !docPdfFile && (
                <div className="flex items-center gap-1 bg-white/10 px-2 py-1 rounded-xl border border-white/15">
                  <button
                    onClick={() => setDocScale(s => Math.min(s + 0.25, 5))}
                    className="p-1 hover:bg-white/10 text-white rounded-lg transition-colors"
                    title="ซูมเข้า"
                  >
                    <ZoomIn size={16} />
                  </button>
                  <span className="text-xs font-mono font-bold text-white min-w-[38px] text-center">
                    {Math.round(docScale * 100)}%
                  </span>
                  <button
                    onClick={() => setDocScale(s => Math.max(s - 0.25, 0.5))}
                    className="p-1 hover:bg-white/10 text-white rounded-lg transition-colors"
                    title="ซูมออก"
                  >
                    <ZoomOut size={16} />
                  </button>
                  <button
                    onClick={() => { setDocScale(1); setDocPan({ x: 0, y: 0 }); }}
                    className="p-1 hover:bg-white/10 text-gray-300 rounded-lg transition-colors"
                    title="รีเซ็ตขนาด"
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>
              )}

              {/* Snip-to-Translate Button */}
              <FullscreenSnipButton variant="dark" />

              {/* Close Fullscreen Button */}
              <button
                onClick={() => setIsPdfFullscreen(false)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-sm transition-colors shrink-0"
                title="ออกเต็มจอ"
              >
                <X size={16} />
                <span>ออกเต็มจอ</span>
              </button>
            </div>
          </div>

          {/* Fullscreen Body Content */}
          <div className="flex-1 w-full overflow-auto p-4 flex flex-col items-center justify-start scrollbar-thin scrollbar-thumb-white/20">
            {docPdfFile ? (
              <div className="w-full flex flex-col items-center justify-start">
                <Document
                  file={docPdfFile}
                  onLoadSuccess={({ numPages }) => {
                    setDocPdfNumPages(numPages);
                    setDocPdfInputPage(String(docPdfPage));
                  }}
                  loading={<div className="text-white/60 py-20 font-medium">กำลังโหลดเอกสาร PDF...</div>}
                >
                  <Page 
                    pageNumber={docPdfPage} 
                    renderTextLayer={false} 
                    renderAnnotationLayer={false} 
                    onRenderSuccess={capturePdfPageForAI}
                    className="shadow-2xl rounded-xl overflow-hidden border border-white/20 mb-8" 
                    width={Math.min(window.innerWidth * 0.94, 1100)} 
                  />
                </Document>
              </div>
            ) : (
              <div className="w-full flex-1 flex flex-col items-center justify-center relative overflow-hidden min-h-[400px]">
                <img 
                  src={docImageBase64 || ''} 
                  alt="Uploaded Doc Fullscreen" 
                  className="max-w-[95vw] max-h-[85vh] object-contain rounded-xl shadow-2xl transition-transform duration-100"
                  style={{ 
                    transform: `scale(${docScale}) translate(${docPan.x}px, ${docPan.y}px)`,
                    cursor: isDraggingDoc ? 'grabbing' : 'grab'
                  }}
                  onMouseDown={(e) => {
                    setIsDraggingDoc(true);
                    setDragStart({ x: e.clientX - docPan.x, y: e.clientY - docPan.y });
                  }}
                  onMouseMove={(e) => {
                    if (!isDraggingDoc) return;
                    setDocPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
                  }}
                  onMouseUp={() => setIsDraggingDoc(false)}
                  onMouseLeave={() => setIsDraggingDoc(false)}
                  onWheel={(e) => {
                    e.preventDefault();
                    const scaleAmount = e.deltaY > 0 ? 0.9 : 1.1;
                    setDocScale(prev => Math.max(0.5, Math.min(prev * scaleAmount, 5)));
                  }}
                />
                {docOverlayText && (
                  <div className="absolute bottom-6 left-1/2 -translate-x-1/2 max-w-2xl w-[90%] bg-slate-900/90 border border-yellow-400/40 text-yellow-300 p-4 rounded-2xl shadow-xl text-xs sm:text-sm font-medium backdrop-blur-md">
                    {docOverlayText}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {/* Insufficient Credits Alert Modal */}
      <InsufficientCreditsModal
        isOpen={showInsufficientModal}
        onClose={() => setShowInsufficientModal(false)}
        onUpgradePlan={() => {
          setShowInsufficientModal(false);
          if (onOpenSubscription) {
            onOpenSubscription('tiers');
          } else {
            window.dispatchEvent(new CustomEvent('open-subscription-modal', { detail: { tab: 'tiers' } }));
          }
        }}
        onTopupCredits={() => {
          setShowInsufficientModal(false);
          if (onOpenSubscription) {
            onOpenSubscription('topup');
          } else {
            window.dispatchEvent(new CustomEvent('open-subscription-modal', { detail: { tab: 'topup' } }));
          }
        }}
      />

      {/* Roleplay Pre-Call Untimed Briefing Modal */}
      {briefingMission && (
        <RoleplayBriefingModal
          mission={briefingMission}
          activeLang={roleplayLang}
          mode="briefing"
          existingProgress={roleplayProgressMap[briefingMission.id]}
          onStartMission={(options) => handleStartRoleplayCall(briefingMission, options)}
          onClose={() => setBriefingMission(null)}
        />
      )}

      {/* Roleplay Mid-Call Reference Card Modal (Re-openable anytime without disconnecting) */}
      {showMidCallBriefing && activeRoleplayConfig && (
        <RoleplayBriefingModal
          mission={activeRoleplayConfig.mission}
          activeLang={roleplayLang}
          mode="reference"
          completedObjectives={roleplayObjectives}
          onClose={() => setShowMidCallBriefing(false)}
        />
      )}

      {/* Custom Roleplay Mission Creator Modal */}
      {showCustomMissionModal && (
        <CustomMissionModal
          activeLang={roleplayLang}
          byokKey={getStoredByokKey()}
          onMissionGenerated={(mission) => {
            setShowCustomMissionModal(false);
            setBriefingMission(mission);
          }}
          onClose={() => setShowCustomMissionModal(false)}
        />
      )}

      {/* Post-Call Roleplay Report Card Modal (Free Summary + Optional AI Deep Report) */}
      {reportMission && (
        <RoleplayReportModal
          mission={reportMission}
          nextMission={getNextMission(reportMission)}
          report={reportData}
          isLoading={isReportLoading}
          isAiUpgrading={isReportAiUpgrading}
          hasByok={Boolean(getStoredByokKey())}
          byokQuotaRemaining={getByokQuotaStatus('roleplay_report').remaining}
          byokQuotaLimit={getByokQuotaStatus('roleplay_report').limit}
          aiError={reportAiError}
          savedToCloud={reportSavedToCloud}
          onSelectFreeSummary={() => {
            setReportAiError(null);
            if (reportFreeData) {
              setReportData(reportFreeData);
            }
          }}
          onRequestAiReport={() => void handleRequestAiRoleplayReport(false)}
          onRetry={() => {
            const target = reportMission;
            setReportMission(null);
            setReportData(null);
            setReportFreeData(null);
            setReportAiData(null);
            setReportSnapshot(null);
            setBriefingMission(target);
          }}
          onNextMission={(next) => {
            setReportMission(null);
            setReportData(null);
            setReportFreeData(null);
            setReportAiData(null);
            setReportSnapshot(null);
            setBriefingMission(next);
          }}
          onBackToLobby={() => {
            setReportMission(null);
            setReportData(null);
            setReportFreeData(null);
            setReportAiData(null);
            setReportSnapshot(null);
            setCallMode('roleplay');
          }}
        />
      )}

      {/* 1-Credit / BYOK Fallback Modal for Roleplay AI Report */}
      {reportFallbackModal && (
        <ByokQuotaFallbackModal
          isOpen={reportFallbackModal.isOpen}
          onClose={() => {
            if (!isReportCreditBusy) setReportFallbackModal(null);
          }}
          feature="roleplay_report"
          reason={reportFallbackModal.reason}
          creditCost={1}
          isBusy={isReportCreditBusy || isReportAiUpgrading}
          onUseCredits={() => void handleRequestAiRoleplayReport(true)}
          onRetryByok={() => {
            setReportFallbackModal(null);
            void handleRequestAiRoleplayReport(false);
          }}
        />
      )}
      {/* AI Tutor Customizer Modal (Free Talk: 10 Personas + 2,000+ Voices + Street Slang) */}
      <TutorCustomizerModal
        isOpen={showTutorCustomizer}
        onClose={() => setShowTutorCustomizer(false)}
        lang={activeLang}
        currentProfile={tutorProfile}
        hasFullPageAccess={hasFullPageAccess}
        onSaveProfile={async (next) => {
          const saved = await saveTutorProfile(activeLang, next, hasFullPageAccess);
          setTutorProfile(saved);
        }}
        onOpenSubscription={onOpenSubscription}
      />
    </div>
  );
}
