import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { pdfjs } from 'react-pdf';
import {
  AlertTriangle,
  BookOpen,
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  FileText,
  GraduationCap,
  Hand,
  Key,
  Languages,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Square,
  Upload,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { db } from '../../firebase';
import { getFirebaseAuthHeaders, getFirebaseIdToken } from '../../services/authHeaders';
import { saveWordToWordbook } from '../../services/wordbookService';
import { applyServerSubscriptionSnapshot } from '../../services/subscriptionService';
import {
  applyServerByokUsageSnapshot,
  getByokQuotaStatus,
  getStoredByokKey,
  hasActiveByokKey,
  type ByokQuotaFeature,
} from '../../services/byokService';
import {
  ByokQuotaFallbackModal,
  type QuotaFallbackReason,
} from '../ByokQuotaFallbackModal';
import {
  JumpToLatestButton,
  TranscriptScrollModeToggle,
  useTranscriptAutoScroll,
} from '../call/TranscriptScrollControls';
import {
  CLASSROOM_ROLE_PRESETS,
  createDefaultTeachers,
  getRolePresetByKey,
  type ClassroomDepthLevel,
  type ClassroomRoleKey,
  type ClassroomTeachLang,
  type ClassroomTeacherProfile,
} from '../../data/classroomConfig';
import { DUO_VOICE_OPTIONS, type DuoVoiceName } from '../../data/duoScenarios';
import {
  extractAndRenderPdfPage,
  loadImageStudyMaterial,
  loadPdfStudyMaterial,
  renderPdfPageToJpeg,
} from '../../utils/documentUploadHelper';
import {
  acquireLiveSessionLock,
  forceStopActiveLiveSession,
  releaseLiveSessionLock,
  subscribeLiveSessionLock,
  type ActiveLiveSessionInfo,
} from '../../utils/liveSessionLock';
import {
  awardCommunityXp,
  callCommunityAiHelper,
  callCommunityApi,
  canTranslateToThai,
  CommunityAiBillingError,
  getCommunityDisplayName,
  getSafePhotoUrl,
  translateCommunityTextFreeToThai,
  type CommunityFriendshipDoc,
  type CommunityProfileDoc,
} from './communityTypes';

if (!pdfjs.GlobalWorkerOptions.workerSrc) {
  pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
}

export interface ActiveClassroomBannerInfo {
  code: string;
  title: string;
  memberCount: number;
  aiRunning: boolean;
  aiPaused: boolean;
  aiSpeakerName: string | null;
}

interface CommunityRoomsTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
  initialRoomCode?: string | null;
  onConsumedInitialRoom?: () => void;
  onActiveRoomChange?: (info: ActiveClassroomBannerInfo | null) => void;
}

interface PublicRoomSummary {
  code: string;
  title: string;
  mode: string;
  lang: 'EN' | 'CN';
  teachLang?: ClassroomTeachLang;
  hostName: string;
  memberCount: number;
  aiTeacherCount: number;
  hasDoc?: boolean;
  docFileName?: string;
  aiLiveRunning?: boolean;
  createdAt: number;
}

interface LiveRoomMember {
  peerId: string;
  uid: string;
  name: string;
  photoURL?: string;
  isHost: boolean;
  isMuted: boolean;
  isVideoOn: boolean;
  score: number;
}

interface LiveRoomMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderKind: 'user' | 'ai_teacher' | 'ai_director' | 'system';
  roleLabel?: string;
  text: string;
  timestamp: number;
}

interface BlackboardNote {
  id: string;
  word: string;
  reading?: string;
  meaningTh: string;
  example?: string;
  addedBy: string;
  timestamp: number;
}

interface SharedClassroomDocMeta {
  hasDoc: boolean;
  kind: 'pdf' | 'image' | null;
  fileName: string;
  mimeType: string;
  numPages: number;
  hostCurrentPage: number;
  docVersion: number;
  uploadedAt: number;
}

interface ClassroomLiveMeta {
  isRunning: boolean;
  isConnecting: boolean;
  isPaused: boolean;
  activeSpeakerId: 'T1' | 'T2' | 'T3' | null;
  activeSpeakerName: string | null;
  activeQuestionerPeerId: string | null;
  activeQuestionerName: string | null;
  allowStudentQuestions: boolean;
  billingLabel: string;
  hostUid: string;
  startedAt: number | null;
  statusMessage?: string | null;
  currentStepIndex?: number;
  pageCompleted?: boolean;
}

interface LiveRoomState {
  code: string;
  title: string;
  mode: string;
  lang: 'EN' | 'CN';
  isPublic: boolean;
  hostUid: string;
  hostName: string;
  members: LiveRoomMember[];
  messages: LiveRoomMessage[];
  aiTeachers: Array<{ id: string; name: string; roleTitle: string; personaPrompt: string }>;
  blackboard: BlackboardNote[];
  classroomConfig?: {
    teachLang: ClassroomTeachLang;
    depthLevel: ClassroomDepthLevel;
    subjectTitle: string;
    customGoal: string;
    teacherCount: 1 | 2 | 3;
    teachers: ClassroomTeacherProfile[];
  };
  classroomDoc?: SharedClassroomDocMeta;
  classroomLive?: ClassroomLiveMeta;
}

const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleTo16kPcm(float32: Float32Array, inputSampleRate: number): Int16Array {
  if (inputSampleRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / 16000;
  const newLength = Math.max(1, Math.round(float32.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.min(float32.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += float32[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

const RemoteMediaTile: React.FC<{
  member: LiveRoomMember;
  stream?: MediaStream;
  isSelf?: boolean;
  isAskingAi?: boolean;
  audioUnlockTick?: number;
  onAutoplayBlocked?: () => void;
}> = ({ member, stream, isSelf, isAskingAi, audioUnlockTick = 0, onAutoplayBlocked }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const liveVideoTracks = stream
    ? stream.getVideoTracks().filter((t) => t.enabled && t.readyState === 'live')
    : [];
  const hasLiveVideoTrack = liveVideoTracks.length > 0;
  // For self, mount video immediately when local video track is live (don't wait for server echo)
  const hasVideoTrack = Boolean(hasLiveVideoTrack && (isSelf || member.isVideoOn));
  const trackSignature = stream
    ? stream
        .getTracks()
        .map((t) => `${t.id}:${t.kind}:${t.readyState}:${t.enabled}`)
        .join('|')
    : '';

  useEffect(() => {
    const videoEl = videoRef.current;
    if (videoEl && hasVideoTrack && stream) {
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.play().catch(() => {});
    } else if (videoEl && !hasVideoTrack) {
      videoEl.srcObject = null;
    }
  }, [stream, hasVideoTrack, trackSignature, isSelf]);

  useEffect(() => {
    const audioEl = audioRef.current;
    if (audioEl && stream && !isSelf) {
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      audioEl.play().catch(() => {
        onAutoplayBlocked?.();
      });
    }
  }, [stream, isSelf, trackSignature, audioUnlockTick, onAutoplayBlocked]);

  return (
    <div
      className={`relative rounded-xl border bg-slate-900 text-white overflow-hidden aspect-video flex flex-col items-center justify-center ${
        isAskingAi ? 'border-emerald-400 ring-2 ring-emerald-400/50' : 'border-slate-200'
      }`}
    >
      {!isSelf && stream && <audio ref={audioRef} autoPlay playsInline />}
      {hasVideoTrack ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${isSelf ? 'scale-x-[-1]' : ''}`}
        />
      ) : (
        <div className="flex flex-col items-center gap-1">
          {member.photoURL ? (
            <img
              src={member.photoURL}
              alt={member.name}
              className="w-10 h-10 rounded-full object-cover border border-white/25"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-10 h-10 rounded-full bg-indigo-600 flex items-center justify-center text-sm font-bold">
              {member.name.slice(0, 1).toUpperCase()}
            </div>
          )}
          <span className="text-[11px] font-semibold text-slate-200 truncate max-w-[120px]">
            {member.name}
          </span>
        </div>
      )}

      {member.isHost && (
        <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-md bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
          <Crown className="w-2.5 h-2.5" />
          Host
        </span>
      )}

      {isAskingAi && (
        <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
          <Hand className="w-2.5 h-2.5" />
          ถาม AI
        </span>
      )}

      <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 text-[10px]">
        <span className="rounded bg-black/60 px-1.5 py-0.5 truncate max-w-[76%]">
          {member.name}
          {isSelf ? ' (คุณ)' : ''}
        </span>
        <span className="rounded bg-black/60 p-1">
          {member.isMuted ? (
            <MicOff className="w-2.5 h-2.5 text-rose-400" />
          ) : (
            <Mic className="w-2.5 h-2.5 text-emerald-400" />
          )}
        </span>
      </div>
    </div>
  );
};

export const CommunityRoomsTab: React.FC<CommunityRoomsTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
  initialRoomCode,
  onConsumedInitialRoom,
  onActiveRoomChange,
}) => {
  // ── Lobby State ──
  const [publicRooms, setPublicRooms] = useState<PublicRoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');

  // ── Create Classroom Config State ──
  const [createTitle, setCreateTitle] = useState('');
  const [teachLang, setTeachLang] = useState<ClassroomTeachLang>('TH');
  const [depthLevel, setDepthLevel] = useState<ClassroomDepthLevel>('standard');
  const [customGoal, setCustomGoal] = useState('');
  const [teacherCount, setTeacherCount] = useState<1 | 2 | 3>(2);
  const [teachers, setTeachers] = useState<ClassroomTeacherProfile[]>(() => createDefaultTeachers());
  const [showTeacherCustomize, setShowTeacherCustomize] = useState(false);
  const [isPublicRoom, setIsPublicRoom] = useState(true);

  // ── Active Room Connection State ──
  const [connecting, setConnecting] = useState(false);
  const [roomState, setRoomState] = useState<LiveRoomState | null>(null);
  const [myPeerId, setMyPeerId] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [liveLockConflict, setLiveLockConflict] = useState<ActiveLiveSessionInfo | null>(null);

  // ── Host Billing Choice for AI Live ──
  const [useHostByok, setUseHostByok] = useState<boolean>(() => hasActiveByokKey());
  const [autoTeachOnFlip, setAutoTeachOnFlip] = useState<boolean>(true);

  // ── WebRTC Mesh & Local Media ──
  const wsRef = useRef<WebSocket | null>(null);
  const myPeerIdRef = useRef<string>('');
  const localStreamRef = useRef<MediaStream | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOn, setIsVideoOn] = useState(false);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});

  // ── Shared Classroom Document Viewer State (Host Page vs Independent Student Page) ──
  const docFileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfDocRef = useRef<any>(null);
  const loadedDocVersionRef = useRef<number>(0);
  const loadedDocRoomRef = useRef<string>('');
  const pageFlipDebounceRef = useRef<number | null>(null);

  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [downloadingDoc, setDownloadingDoc] = useState(false);
  const [renderingPage, setRenderingPage] = useState(false);
  const [myViewPage, setMyViewPage] = useState<number>(1);
  const [pageJumpInput, setPageJumpInput] = useState<string>('1');
  const [followHostPage, setFollowHostPage] = useState<boolean>(true);
  const [viewPageDataUrl, setViewPageDataUrl] = useState<string | null>(null);
  const [docFullscreen, setDocFullscreen] = useState<boolean>(false);

  // ── AI Live Audio Playback & Question Mic ──
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextPlaybackTimeRef = useRef<number>(0);
  const activeAudioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const [aiAudioMuted, setAiAudioMuted] = useState(false);
  const aiAudioMutedRef = useRef(false);
  const [liveSubtitle, setLiveSubtitle] = useState<{
    speakerName: string;
    roleTag?: string;
    text: string;
  } | null>(null);
  const subtitleClearTimerRef = useRef<number | null>(null);

  // Q&A Mic to AI
  const [isAskingAiMic, setIsAskingAiMic] = useState(false);
  const isAskingAiMicRef = useRef(false);
  const qMicStreamRef = useRef<MediaStream | null>(null);
  const qMicCtxRef = useRef<AudioContext | null>(null);
  const qMicProcRef = useRef<ScriptProcessorNode | null>(null);
  const [askAiTextInput, setAskAiTextInput] = useState('');

  // ── Right Panel Tabs (Chat & Transcript / Blackboard) ──
  const [sideTab, setSideTab] = useState<'chat' | 'blackboard'>('chat');
  const roomMessages = roomState?.messages || [];
  const lastRoomMsg = roomMessages[roomMessages.length - 1];
  const roomChatContentKey = `${roomMessages.length}:${lastRoomMsg?.id ?? ''}:${lastRoomMsg?.text.length ?? 0}`;
  const roomTranscriptScroll = useTranscriptAutoScroll({
    contentKey: roomChatContentKey,
    messageCount: roomMessages.length,
    enabled: Boolean(roomState) && sideTab === 'chat',
  });
  const [chatInput, setChatInput] = useState('');
  const [translatingIds, setTranslatingIds] = useState<Record<string, boolean>>({});
  const [translatedMap, setTranslatedMap] = useState<Record<string, string>>({});
  const [summoningTextAi, setSummoningTextAi] = useState(false);

  // Blackboard
  const [bbWord, setBbWord] = useState('');
  const [bbMeaning, setBbMeaning] = useState('');
  const [savedBbIds, setSavedBbIds] = useState<Record<string, boolean>>({});

  // Lesson Summary & Per-Clicker Room AI Billing Fallback Modal
  const [summarizing, setSummarizing] = useState(false);
  const [lessonSummary, setLessonSummary] = useState<{
    summaryTh: string;
    vocabItems: Array<{ word: string; reading?: string; meaningTh: string; example?: string }>;
  } | null>(null);
  const [roomAiBillingModal, setRoomAiBillingModal] = useState<{
    isOpen: boolean;
    feature: ByokQuotaFeature;
    reason: QuotaFallbackReason;
    creditCost: number;
    pendingKind: 'summon_ai_teacher' | 'classroom_summary';
    pendingPrompt?: string;
    customTitle?: string;
    customSubtitle?: string;
  } | null>(null);

  // Connection Stability, Heartbeat, Auto-Reconnect & Audio Unlock
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'connected' | 'reconnecting'>('idle');
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [audioUnlockTick, setAudioUnlockTick] = useState(0);
  const activeRoomCodeRef = useRef<string>('');
  const intentionalLeaveRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef<number>(0);
  const heartbeatTimerRef = useRef<number | null>(null);
  const stateSyncTimerRef = useRef<number | null>(null);
  const isMutedRef = useRef<boolean>(false);
  const isVideoOnRef = useRef<boolean>(false);

  // Direct Friend-List Invite Modal
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [acceptedFriends, setAcceptedFriends] = useState<
    Array<{ uid: string; name: string; photoURL?: string }>
  >([]);
  const [loadingFriends, setLoadingFriends] = useState(false);
  const [inviteSearch, setInviteSearch] = useState('');
  const [invitingUid, setInvitingUid] = useState<string | null>(null);
  const [invitedUids, setInvitedUids] = useState<Record<string, boolean>>({});

  const isHost = useMemo(
    () => Boolean(roomState && roomState.hostUid === currentUser.uid),
    [roomState, currentUser.uid]
  );
  const isHostRef = useRef(false);
  isHostRef.current = isHost;
  isMutedRef.current = isMuted;
  isVideoOnRef.current = isVideoOn;

  useEffect(() => {
    if (!onActiveRoomChange) return;
    if (!roomState) {
      onActiveRoomChange(null);
      return;
    }
    onActiveRoomChange({
      code: roomState.code,
      title: roomState.title,
      memberCount: roomState.members.length,
      aiRunning: Boolean(roomState.classroomLive?.isRunning),
      aiPaused: Boolean(roomState.classroomLive?.isPaused),
      aiSpeakerName: roomState.classroomLive?.activeSpeakerName || null,
    });
  }, [roomState, onActiveRoomChange]);

  useEffect(() => {
    return () => {
      if (subtitleClearTimerRef.current) {
        window.clearTimeout(subtitleClearTimerRef.current);
        subtitleClearTimerRef.current = null;
      }
      onActiveRoomChange?.(null);
    };
  }, [onActiveRoomChange]);

  const clearWsTimers = useCallback(() => {
    if (heartbeatTimerRef.current) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (stateSyncTimerRef.current) {
      window.clearInterval(stateSyncTimerRef.current);
      stateSyncTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    aiAudioMutedRef.current = aiAudioMuted;
  }, [aiAudioMuted]);

  useEffect(() => {
    return subscribeLiveSessionLock((session) => {
      if (session && session.owner !== 'community_classroom') {
        setLiveLockConflict(session);
      } else {
        setLiveLockConflict(null);
      }
    });
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNoticeMsg(msg);
    window.setTimeout(() => setNoticeMsg((c) => (c === msg ? null : c)), 3600);
  }, []);

  // ── AI 24kHz PCM Audio Playback Helpers ──
  const flushAiAudioPlayback = useCallback(() => {
    activeAudioSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {}
    });
    activeAudioSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextPlaybackTimeRef.current = outputAudioCtxRef.current.currentTime;
    }
  }, []);

  const playAiPcm24kChunk = useCallback((base64Data: string) => {
    if (aiAudioMutedRef.current) return;
    try {
      let ctx = outputAudioCtxRef.current;
      if (!ctx || ctx.state === 'closed') {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        ctx = new AudioCtx({ sampleRate: 24000 });
        outputAudioCtxRef.current = ctx;
        nextPlaybackTimeRef.current = 0;
      }
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const int16 = base64ToInt16Array(base64Data);
      if (int16.length === 0) return;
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
      const startTime = Math.max(now + 0.015, nextPlaybackTimeRef.current);
      source.start(startTime);
      nextPlaybackTimeRef.current = startTime + audioBuffer.duration;
      activeAudioSourcesRef.current.add(source);
      source.onended = () => {
        activeAudioSourcesRef.current.delete(source);
      };
    } catch {
      // ignore malformed audio frame
    }
  }, []);

  // ── Stop Q&A Mic Stream ──
  const stopQuestionMic = useCallback((notifyServer: boolean) => {
    if (qMicProcRef.current) {
      try {
        qMicProcRef.current.disconnect();
      } catch {}
      qMicProcRef.current = null;
    }
    if (qMicCtxRef.current) {
      try {
        void qMicCtxRef.current.close();
      } catch {}
      qMicCtxRef.current = null;
    }
    if (qMicStreamRef.current) {
      qMicStreamRef.current.getTracks().forEach((t) => t.stop());
      qMicStreamRef.current = null;
    }
    const wasOpen = isAskingAiMicRef.current;
    isAskingAiMicRef.current = false;
    setIsAskingAiMic(false);
    if (notifyServer && wasOpen && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'student_mic_close' }));
    }
  }, []);

  // ── Fetch Public Classrooms ──
  const fetchPublicRooms = useCallback(async () => {
    setLoadingRooms(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/community/rooms', { headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.rooms)) {
        setPublicRooms(
          data.rooms.filter((r: PublicRoomSummary) => r.mode === 'classroom')
        );
      }
    } catch {
      // ignore transient network error
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    void fetchPublicRooms();
  }, [fetchPublicRooms]);

  // Auto-refresh active public classrooms every 10s while in Lobby so new rooms always appear
  useEffect(() => {
    if (roomState) return;
    const timer = window.setInterval(() => {
      void fetchPublicRooms();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [roomState, fetchPublicRooms]);

  // Subscribe to accepted friends list only while the Invite Friends Modal is open
  useEffect(() => {
    if (!showInviteModal) return;
    setLoadingFriends(true);
    const q = query(
      collection(db, 'community_friendships'),
      where('memberUids', 'array-contains', currentUser.uid),
      limit(50)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: Array<{ uid: string; name: string; photoURL?: string }> = [];
        snap.docs.forEach((docSnap) => {
          const data = docSnap.data() as CommunityFriendshipDoc;
          if (data.status !== 'accepted') return;
          const otherProfile = (data.memberProfiles || []).find(
            (p) => p.uid && p.uid !== currentUser.uid
          );
          const friendUid =
            otherProfile?.uid ||
            (data.requesterUid === currentUser.uid ? data.recipientUid : data.requesterUid);
          if (friendUid && friendUid !== currentUser.uid) {
            list.push({
              uid: friendUid,
              name: otherProfile?.displayName || 'ผู้เรียน',
              photoURL: otherProfile?.photoURL,
            });
          }
        });
        list.sort((a, b) => a.name.localeCompare(b.name, 'th'));
        setAcceptedFriends(list);
        setLoadingFriends(false);
      },
      () => {
        setLoadingFriends(false);
      }
    );
    return () => unsub();
  }, [showInviteModal, currentUser.uid]);

  // ── Full Room Teardown ──
  const cleanupConnection = useCallback(() => {
    clearWsTimers();
    activeRoomCodeRef.current = '';
    reconnectAttemptsRef.current = 0;
    setConnectionStatus('idle');
    setShowInviteModal(false);
    setInvitedUids({});
    setAudioBlocked(false);

    stopQuestionMic(false);
    flushAiAudioPlayback();
    if (pageFlipDebounceRef.current) {
      window.clearTimeout(pageFlipDebounceRef.current);
      pageFlipDebounceRef.current = null;
    }
    if (outputAudioCtxRef.current) {
      try {
        void outputAudioCtxRef.current.close();
      } catch {}
      outputAudioCtxRef.current = null;
    }
    const existingWs = wsRef.current;
    wsRef.current = null;
    if (existingWs) {
      try {
        existingWs.close();
      } catch {}
    }
    myPeerIdRef.current = '';
    setMyPeerId('');
    setRoomState(null);
    setLiveSubtitle(null);

    pdfDocRef.current = null;
    loadedDocVersionRef.current = 0;
    loadedDocRoomRef.current = '';
    setViewPageDataUrl(null);
    setMyViewPage(1);
    setPageJumpInput('1');
    setFollowHostPage(true);
    setDocFullscreen(false);

    for (const pc of peerConnectionsRef.current.values()) {
      try {
        pc.close();
      } catch {}
    }
    peerConnectionsRef.current.clear();
    setRemoteStreams({});

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
    setIsMuted(false);
    setIsVideoOn(false);
    releaseLiveSessionLock('community_classroom');
  }, [clearWsTimers, flushAiAudioPlayback, stopQuestionMic]);

  const cleanupRef = useRef(cleanupConnection);
  cleanupRef.current = cleanupConnection;

  useEffect(() => {
    return () => {
      cleanupRef.current();
    };
  }, []);

  // Sync global Live Session Lock when AI Live Classroom starts/stops
  useEffect(() => {
    const running = Boolean(roomState?.classroomLive?.isRunning || roomState?.classroomLive?.isConnecting);
    if (running) {
      const lock = acquireLiveSessionLock('community_classroom', () => {
        if (isHostRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop_ai_class' }));
        }
        cleanupRef.current();
      });
      if (!lock.ok) {
        // Another Live session (e.g. Gemini AI Guide) is active -> stop it or mute locally and warn
        setErrorMsg(
          `กำลังเปิด "${lock.active.labelTh}" อยู่ จึงปิดเสียงอาจารย์ AI อัตโนมัติชั่วคราว (กดวางสายเดิมเพื่อฟังเสียงห้องเรียนนี้ครับ)`
        );
        setAiAudioMuted(true);
      }
    } else {
      releaseLiveSessionLock('community_classroom');
    }
  }, [roomState?.classroomLive?.isRunning, roomState?.classroomLive?.isConnecting]);

  // ── Render Local View Page (Completely Independent for Students; Syncs ONLY for Host!) ──
  const renderLocalPdfPage = useCallback(async (pageNum: number) => {
    if (!pdfDocRef.current) return;
    const total = Math.max(1, pdfDocRef.current.numPages || 1);
    const safePage = Math.max(1, Math.min(pageNum, total));
    setRenderingPage(true);
    try {
      const rendered = await renderPdfPageToJpeg(pdfDocRef.current, safePage, 1100);
      setViewPageDataUrl(rendered.dataUrl);
      setMyViewPage(safePage);
      setPageJumpInput(String(safePage));
    } catch {
      // ignore render error
    } finally {
      setRenderingPage(false);
    }
  }, []);

  // ── Host-Only Page Flip Handler (Sends Host's Current Page to Server & AI) ──
  const handleHostChangePage = useCallback(
    async (targetPage: number, autoTeachOverride?: boolean) => {
      if (!isHostRef.current || !pdfDocRef.current) return;
      const total = Math.max(1, pdfDocRef.current.numPages || 1);
      const safePage = Math.max(1, Math.min(targetPage, total));
      setRenderingPage(true);
      try {
        const pageData = await extractAndRenderPdfPage(pdfDocRef.current, safePage, 1100);
        setViewPageDataUrl(pageData.dataUrl);
        setMyViewPage(safePage);
        setPageJumpInput(String(safePage));

        if (pageFlipDebounceRef.current) window.clearTimeout(pageFlipDebounceRef.current);
        const shouldAutoTeach =
          typeof autoTeachOverride === 'boolean' ? autoTeachOverride : autoTeachOnFlip;

        pageFlipDebounceRef.current = window.setTimeout(() => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({
                type: 'host_page_update',
                pageNumber: safePage,
                totalPages: total,
                pageText: pageData.text,
                pageImageBase64: pageData.base64,
                autoTeach: shouldAutoTeach,
              })
            );
          }
        }, 700);
      } catch {
        showNotice('ไม่สามารถเปิดหน้าเอกสารนี้ได้ครับ');
      } finally {
        setRenderingPage(false);
      }
    },
    [autoTeachOnFlip, showNotice]
  );

  // ── Student-Only Independent Page Flip Handler (NEVER notifies AI or Server!) ──
  const handleStudentBrowsePage = useCallback(
    async (targetPage: number) => {
      if (!pdfDocRef.current) return;
      setFollowHostPage(false); // Student explicitly browsed away from Host
      await renderLocalPdfPage(targetPage);
    },
    [renderLocalPdfPage]
  );

  // ── Auto-Download Shared Classroom Document Whenever Host Uploads New Document ──
  useEffect(() => {
    const docMeta = roomState?.classroomDoc;
    if (!roomState || !docMeta?.hasDoc || !docMeta.uploadedAt) return;

    const needsFetch =
      loadedDocRoomRef.current !== roomState.code ||
      loadedDocVersionRef.current !== docMeta.uploadedAt;

    if (!needsFetch) {
      // Same document: if student has "Follow Host" ON, sync view cleanly to Host's current page!
      if (!isHost && followHostPage && docMeta.kind === 'pdf' && docMeta.hostCurrentPage !== myViewPage) {
        void renderLocalPdfPage(docMeta.hostCurrentPage);
      }
      return;
    }

    let cancelled = false;
    (async () => {
      setDownloadingDoc(true);
      try {
        const headers = await getFirebaseAuthHeaders();
        const res = await fetch(`/api/community/rooms/${encodeURIComponent(roomState.code)}/document`, {
          headers,
        });
        if (!res.ok) throw new Error('download failed');
        const blob = await res.blob();
        if (cancelled) return;

        loadedDocRoomRef.current = roomState.code;
        loadedDocVersionRef.current = docMeta.uploadedAt;

        if (docMeta.kind === 'pdf') {
          const buf = await blob.arrayBuffer();
          const pdfDoc = await pdfjs.getDocument({ data: buf }).promise;
          if (cancelled) return;
          pdfDocRef.current = pdfDoc;
          const initialTarget = Math.max(1, Math.min(docMeta.hostCurrentPage || 1, pdfDoc.numPages || 1));
          const rendered = await renderPdfPageToJpeg(pdfDoc, initialTarget, 1100);
          if (cancelled) return;
          setViewPageDataUrl(rendered.dataUrl);
          setMyViewPage(initialTarget);
          setPageJumpInput(String(initialTarget));
        } else {
          pdfDocRef.current = null;
          const reader = new FileReader();
          reader.onload = () => {
            if (!cancelled) {
              setViewPageDataUrl(String(reader.result || ''));
              setMyViewPage(1);
              setPageJumpInput('1');
            }
          };
          reader.readAsDataURL(blob);
        }
      } catch {
        if (!cancelled) showNotice('ไม่สามารถโหลดเอกสารประกอบการสอนของห้องนี้ได้ชั่วคราว');
      } finally {
        if (!cancelled) setDownloadingDoc(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    roomState?.code,
    roomState?.classroomDoc?.hasDoc,
    roomState?.classroomDoc?.uploadedAt,
    roomState?.classroomDoc?.hostCurrentPage,
    roomState?.classroomDoc?.kind,
    isHost,
    followHostPage,
    myViewPage,
    renderLocalPdfPage,
    showNotice,
  ]);

  // ── Host Uploads Shared PDF / Image to Room ──
  const handleHostUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !roomState || !isHost) return;

    if (file.size > 15 * 1024 * 1024) {
      setErrorMsg('ขนาดไฟล์ต้องไม่เกิน 15MB กรุณาเลือกไฟล์ที่เล็กลงครับ');
      return;
    }

    setUploadingDoc(true);
    setErrorMsg(null);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const rawBuf = await file.arrayBuffer();
      const rawBase64 = arrayBufferToBase64(rawBuf);

      let numPages = 1;
      let pageText = '';
      let pageImageBase64 = '';

      if (isPdf) {
        const loaded = await loadPdfStudyMaterial(file, { autoResumeBookmark: false, startPage: 1 });
        pdfDocRef.current = loaded.pdfDoc;
        numPages = loaded.numPages;
        pageText = loaded.currentPageText;
        pageImageBase64 = loaded.currentPageBase64;
        setViewPageDataUrl(loaded.currentPageDataUrl);
        setMyViewPage(1);
        setPageJumpInput('1');
      } else {
        const loadedImg = await loadImageStudyMaterial(file, 1200);
        pdfDocRef.current = null;
        numPages = 1;
        pageText = '';
        pageImageBase64 = loadedImg.base64;
        setViewPageDataUrl(loadedImg.dataUrl);
        setMyViewPage(1);
        setPageJumpInput('1');
      }

      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/community/rooms/upload-document', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomCode: roomState.code,
          fileName: file.name,
          dataBase64: rawBase64,
          numPages,
          hostCurrentPage: 1,
          hostPageText: pageText,
          hostPageImageBase64: pageImageBase64,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'อัปโหลดเอกสารไม่สำเร็จ');
      }

      loadedDocRoomRef.current = roomState.code;
      showNotice(`อัปโหลด "${file.name}" (${numPages} หน้า) ให้ทุกคนในห้องเรียนเรียบร้อยแล้ว`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถอัปโหลดเอกสารได้ กรุณาลองใหม่อีกครั้งครับ');
    } finally {
      setUploadingDoc(false);
    }
  };

  // ── WebRTC Peer Connection Helpers (Perfect Negotiation + Live Track Sync) ──
  const attachLocalTracksIfMissing = useCallback((pc: RTCPeerConnection) => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const existingTrackIds = new Set(
      pc
        .getSenders()
        .map((s) => s.track?.id)
        .filter((id): id is string => Boolean(id))
    );
    for (const track of stream.getTracks()) {
      if (track.readyState === 'live' && !existingTrackIds.has(track.id)) {
        try {
          pc.addTrack(track, stream);
        } catch {}
      }
    }
  }, []);

  const ensurePeerConnection = useCallback(
    (remotePeerId: string): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(remotePeerId);
      if (existing && existing.connectionState !== 'closed') {
        attachLocalTracksIfMissing(existing);
        return existing;
      }

      const pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
      attachLocalTracksIfMissing(pc);

      pc.onicecandidate = (event) => {
        if (event.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'webrtc_ice',
              targetPeerId: remotePeerId,
              payload: event.candidate,
            })
          );
        }
      };

      pc.ontrack = (event) => {
        const updateRemoteStream = () => {
          const base = event.streams[0];
          const tracks = base
            ? base.getTracks().filter((t) => t.readyState !== 'ended')
            : [event.track].filter((t) => t.readyState !== 'ended');
          const cloned = new MediaStream(tracks);
          setRemoteStreams((prev) => ({ ...prev, [remotePeerId]: cloned }));
        };
        updateRemoteStream();
        event.track.onended = () => updateRemoteStream();
        event.track.onmute = () => updateRemoteStream();
        event.track.onunmute = () => updateRemoteStream();
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (peerConnectionsRef.current.get(remotePeerId) === pc) {
            peerConnectionsRef.current.delete(remotePeerId);
          }
        }
      };

      peerConnectionsRef.current.set(remotePeerId, pc);
      return pc;
    },
    [attachLocalTracksIfMissing]
  );

  const renegotiateWithPeer = useCallback(async (remotePeerId: string, pc: RTCPeerConnection) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    try {
      if (pc.signalingState !== 'stable') return;
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
      await pc.setLocalDescription(offer);
      wsRef.current.send(
        JSON.stringify({
          type: 'webrtc_offer',
          targetPeerId: remotePeerId,
          payload: pc.localDescription || offer,
        })
      );
    } catch (err) {
      console.warn('[GroupClassroom] renegotiate failed:', err);
    }
  }, []);

  const initiateOffersToPeers = useCallback(
    async (members: LiveRoomMember[]) => {
      const selfId = myPeerIdRef.current;
      if (!selfId || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

      const activePeerIds = new Set(members.map((m) => m.peerId));
      for (const [peerId, pc] of Array.from(peerConnectionsRef.current.entries())) {
        if (!activePeerIds.has(peerId)) {
          try {
            pc.close();
          } catch {}
          peerConnectionsRef.current.delete(peerId);
          setRemoteStreams((prev) => {
            if (!prev[peerId]) return prev;
            const next = { ...prev };
            delete next[peerId];
            return next;
          });
        }
      }

      for (const m of members) {
        if (m.peerId === selfId) continue;
        if (selfId > m.peerId && !peerConnectionsRef.current.has(m.peerId)) {
          try {
            const pc = ensurePeerConnection(m.peerId);
            const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
            await pc.setLocalDescription(offer);
            wsRef.current.send(
              JSON.stringify({
                type: 'webrtc_offer',
                targetPeerId: m.peerId,
                payload: pc.localDescription || offer,
              })
            );
          } catch (err) {
            console.warn('[GroupClassroom] offer failed:', err);
          }
        }
      }
    },
    [ensurePeerConnection]
  );

  // ── Connect to Group Classroom Room (with Auto-Reconnect & Heartbeat) ──
  const connectToRoomRef = useRef<
    (opts: { roomCode?: string; createRoom?: Record<string, any>; isReconnect?: boolean }) => Promise<void>
  >(async () => {});

  const connectToRoom = useCallback(
    async (opts: { roomCode?: string; createRoom?: Record<string, any>; isReconnect?: boolean }) => {
      const isReconnect = Boolean(opts.isReconnect);
      if (!isReconnect) {
        intentionalLeaveRef.current = true;
        cleanupConnection();
        intentionalLeaveRef.current = false;
        setConnecting(true);
        setErrorMsg(null);
      } else {
        clearWsTimers();
        // Close stale peer connections before rejoining with a fresh peerId
        for (const pc of peerConnectionsRef.current.values()) {
          try {
            pc.close();
          } catch {}
        }
        peerConnectionsRef.current.clear();
        setRemoteStreams({});
      }

      try {
        const idToken = await getFirebaseIdToken(isReconnect);
        if (!idToken) {
          throw new Error('กรุณาเข้าสู่ระบบก่อนเข้าห้องเรียนครับ');
        }

        // Pre-warm AudioContext for smooth AI Teacher 24kHz audio playback
        if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
          try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const outCtx = new AudioCtx({ sampleRate: 24000 });
            outputAudioCtxRef.current = outCtx;
            nextPlaybackTimeRef.current = 0;
            if (outCtx.state === 'suspended') void outCtx.resume();
          } catch {}
        }

        if (!isReconnect && !localStreamRef.current) {
          try {
            const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            localStreamRef.current = audioStream;
            setLocalStream(audioStream);
            setIsMuted(false);
            setIsVideoOn(false);
          } catch {
            setIsMuted(true);
          }
        }

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/ws/community-room`);
        wsRef.current = ws;

        ws.onopen = () => {
          if (wsRef.current !== ws) return;
          const payload: Record<string, any> = {
            type: 'auth',
            idToken,
            displayName: getCommunityDisplayName(myProfile, currentUser),
            photoURL: getSafePhotoUrl(currentUser.photoURL),
          };
          if (opts.roomCode) payload.roomCode = opts.roomCode;
          if (opts.createRoom) payload.createRoom = opts.createRoom;
          ws.send(JSON.stringify(payload));

          // 10s application-level JSON heartbeat prevents Cloud Run / proxy idle disconnects
          clearWsTimers();
          heartbeatTimerRef.current = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
              } catch {}
            }
          }, 10_000);

          // 15s periodic room_state resync prevents member list / ghost peer desync
          stateSyncTimerRef.current = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'request_room_state' }));
              } catch {}
            }
          }, 15_000);
        };

        ws.onmessage = async (event) => {
          if (wsRef.current !== ws) return;
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'pong') return;

            if (data.type === 'error') {
              setErrorMsg(data.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อห้องเรียน');
              setConnecting(false);
              setSummoningTextAi(false);
              if (isReconnect && String(data.message || '').includes('ไม่พบห้อง')) {
                intentionalLeaveRef.current = true;
                setConnectionStatus('idle');
              }
              return;
            }
            if (data.type === 'joined') {
              myPeerIdRef.current = data.peerId;
              setMyPeerId(data.peerId);
              if (data.roomCode) {
                activeRoomCodeRef.current = data.roomCode;
              }
              reconnectAttemptsRef.current = 0;
              setConnectionStatus('connected');
              setConnecting(false);
              // Re-sync local mic & camera status immediately (essential on reconnect!)
              ws.send(
                JSON.stringify({
                  type: 'media_state',
                  isMuted: isMutedRef.current,
                  isVideoOn: isVideoOnRef.current,
                })
              );
              if (!isReconnect) {
                void awardCommunityXp(currentUser, { xp: 15 });
              } else {
                showNotice('เชื่อมต่อกลับเข้าห้องเรียนสำเร็จแล้ว');
              }
              return;
            }
            if (data.type === 'subscription_update' && data.subscription) {
              applyServerSubscriptionSnapshot(data.subscription);
              return;
            }
            if (data.type === 'byok_usage_update' && data.byokUsage) {
              applyServerByokUsageSnapshot(data.byokUsage);
              return;
            }
            if (data.type === 'ai_action_billing_required') {
              setSummoningTextAi(false);
              const payload = data.payload || {};
              const reason: QuotaFallbackReason = payload.byokGoogle429
                ? 'byok_google_429'
                : payload.byokGoogle503
                ? 'byok_google_503'
                : payload.byokQuotaExhausted || payload.byokDailyExhausted
                ? 'byok_daily_exhausted'
                : payload.insufficientCredits
                ? 'insufficient_credits'
                : 'no_byok_credit_confirm';
              const feature: ByokQuotaFeature =
                data.feature === 'community_plot_twist'
                  ? 'community_plot_twist'
                  : 'community_room_ai';
              setRoomAiBillingModal({
                isOpen: true,
                feature,
                reason,
                creditCost: Number(data.creditCost) || 2,
                pendingKind: 'summon_ai_teacher',
                pendingPrompt: String(data.requestMeta?.prompt || ''),
                customSubtitle: typeof payload.error === 'string' ? payload.error : undefined,
              });
              return;
            }
            if (data.type === 'room_state' && data.state) {
              const st = data.state as LiveRoomState;
              activeRoomCodeRef.current = st.code;
              setRoomState(st);
              setSummoningTextAi(false);
              void initiateOffersToPeers(st.members || []);
              return;
            }
            if (data.type === 'chat_appended' && data.entry) {
              setRoomState((prev) =>
                prev ? { ...prev, messages: [...prev.messages, data.entry].slice(-120) } : prev
              );
              if (data.entry.senderKind === 'ai_teacher') setSummoningTextAi(false);
              return;
            }
            // Real-time AI Teacher Audio & Subtitles
            if (data.type === 'ai_audio_chunk' && typeof data.data === 'string') {
              playAiPcm24kChunk(data.data);
              return;
            }
            if (data.type === 'ai_turn_start') {
              if (subtitleClearTimerRef.current) {
                window.clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
              return;
            }
            if (data.type === 'ai_status_notice' && data.message) {
              showNotice(String(data.message));
              return;
            }
            if (data.type === 'ai_interrupt') {
              if (subtitleClearTimerRef.current) {
                window.clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
              flushAiAudioPlayback();
              setLiveSubtitle(null);
              return;
            }
            if (data.type === 'ai_transcript_chunk' && typeof data.text === 'string') {
              if (subtitleClearTimerRef.current) {
                window.clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
              setLiveSubtitle({
                speakerName: data.speakerName || 'อาจารย์ AI',
                roleTag: data.roleTag,
                text: data.text,
              });
              return;
            }
            if (data.type === 'ai_transcript_final') {
              if (subtitleClearTimerRef.current) {
                window.clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
              const holdMs = Math.min(
                Math.max(1200, Number(data.playbackRemainingMs || 2600)),
                18000
              );
              if (typeof data.text === 'string' && data.text.trim()) {
                setLiveSubtitle({
                  speakerName: data.speakerName || 'อาจารย์ AI',
                  roleTag: data.roleTag,
                  text: data.text,
                });
              }
              subtitleClearTimerRef.current = window.setTimeout(() => {
                setLiveSubtitle(null);
                subtitleClearTimerRef.current = null;
              }, holdMs);
              return;
            }
            if (data.type === 'ai_page_complete') {
              showNotice(
                `อาจารย์ AI สอนหน้า ${data.hostCurrentPage}/${data.totalPages} เสร็จแล้ว — ถามคำถามหรือให้ Host เปลี่ยนหน้าถัดไปได้เลยครับ`
              );
              return;
            }
            if (data.type === 'ai_class_stopped') {
              if (subtitleClearTimerRef.current) {
                window.clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
              flushAiAudioPlayback();
              stopQuestionMic(false);
              setLiveSubtitle(null);
              if (data.message) showNotice(data.message);
              return;
            }
            if (data.type === 'peer_left' && data.peerId) {
              const pc = peerConnectionsRef.current.get(data.peerId);
              if (pc) {
                try {
                  pc.close();
                } catch {}
                peerConnectionsRef.current.delete(data.peerId);
              }
              setRemoteStreams((prev) => {
                const next = { ...prev };
                delete next[data.peerId];
                return next;
              });
              return;
            }
            if (data.type === 'webrtc_offer' && data.fromPeerId && data.payload) {
              const pc = ensurePeerConnection(data.fromPeerId);
              attachLocalTracksIfMissing(pc);
              const isPolite = myPeerIdRef.current < data.fromPeerId;
              const offerCollision = pc.signalingState !== 'stable';
              if (offerCollision && !isPolite) {
                return;
              }
              if (offerCollision && isPolite) {
                try {
                  await pc.setLocalDescription({ type: 'rollback' });
                } catch {}
              }
              await pc.setRemoteDescription(new RTCSessionDescription(data.payload));
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              ws.send(
                JSON.stringify({
                  type: 'webrtc_answer',
                  targetPeerId: data.fromPeerId,
                  payload: pc.localDescription || answer,
                })
              );
              return;
            }
            if (data.type === 'webrtc_answer' && data.fromPeerId && data.payload) {
              const pc = peerConnectionsRef.current.get(data.fromPeerId);
              if (pc && pc.signalingState === 'have-local-offer') {
                await pc.setRemoteDescription(new RTCSessionDescription(data.payload));
              }
              return;
            }
            if (data.type === 'webrtc_ice' && data.fromPeerId && data.payload) {
              const pc = peerConnectionsRef.current.get(data.fromPeerId);
              if (pc) {
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(data.payload));
                } catch {}
              }
            }
          } catch (err) {
            console.warn('[GroupClassroom] WS message error:', err);
          }
        };

        ws.onclose = () => {
          if (wsRef.current !== ws) return;
          clearWsTimers();
          setConnecting(false);

          if (!intentionalLeaveRef.current && activeRoomCodeRef.current) {
            const nextAttempt = reconnectAttemptsRef.current + 1;
            if (nextAttempt <= 6) {
              reconnectAttemptsRef.current = nextAttempt;
              setConnectionStatus('reconnecting');
              const backoffMs = [1500, 2500, 4000, 5000, 6000, 8000][nextAttempt - 1] || 5000;
              reconnectTimerRef.current = window.setTimeout(() => {
                if (!intentionalLeaveRef.current && activeRoomCodeRef.current) {
                  void connectToRoomRef.current({
                    roomCode: activeRoomCodeRef.current,
                    isReconnect: true,
                  });
                }
              }, backoffMs);
            } else {
              setConnectionStatus('idle');
              setErrorMsg(
                'การเชื่อมต่อห้องเรียนขาดหาย กรุณากดปุ่ม "ซิงก์สมาชิก/เชื่อมต่อใหม่" หรือเข้าห้องอีกครั้งครับ'
              );
            }
          }
        };
      } catch (err: any) {
        setErrorMsg(err?.message || 'ไม่สามารถเชื่อมต่อห้องเรียนได้');
        setConnecting(false);
        if (isReconnect && !intentionalLeaveRef.current && activeRoomCodeRef.current) {
          const nextAttempt = reconnectAttemptsRef.current + 1;
          if (nextAttempt <= 6) {
            reconnectAttemptsRef.current = nextAttempt;
            setConnectionStatus('reconnecting');
            reconnectTimerRef.current = window.setTimeout(() => {
              if (!intentionalLeaveRef.current && activeRoomCodeRef.current) {
                void connectToRoomRef.current({
                  roomCode: activeRoomCodeRef.current,
                  isReconnect: true,
                });
              }
            }, 3000);
          }
        }
      }
    },
    [
      attachLocalTracksIfMissing,
      cleanupConnection,
      clearWsTimers,
      currentUser,
      ensurePeerConnection,
      flushAiAudioPlayback,
      initiateOffersToPeers,
      myProfile,
      playAiPcm24kChunk,
      showNotice,
      stopQuestionMic,
    ]
  );

  connectToRoomRef.current = connectToRoom;

  // Auto-join from deep link (?room=CODE) or DM invite card
  useEffect(() => {
    if (initialRoomCode && !connecting && roomState?.code !== initialRoomCode) {
      void connectToRoom({ roomCode: initialRoomCode });
      onConsumedInitialRoom?.();
    }
  }, [initialRoomCode, roomState?.code, connecting, connectToRoom, onConsumedInitialRoom]);

  // ── Host Starts / Stops AI Live Teaching ──
  const handleStartAiClass = (forceSwitch = false) => {
    if (!isHost || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    setErrorMsg(null);
    if (forceSwitch) {
      forceStopActiveLiveSession();
    }
    const lock = acquireLiveSessionLock('community_classroom', () => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'stop_ai_class' }));
      }
      flushAiAudioPlayback();
    });
    if (!lock.ok) {
      setErrorMsg(
        `ไม่สามารถเริ่มอาจารย์ AI สอนสดได้ เพราะกำลังเปิด "${lock.active.labelTh}" อยู่ กรุณาวางสายเดิมก่อนครับ`
      );
      return;
    }

    const storedByok = useHostByok ? getStoredByokKey() : null;
    if (useHostByok && (!storedByok || storedByok.trim().length <= 15)) {
      releaseLiveSessionLock('community_classroom');
      setErrorMsg('ไม่พบคีย์ BYOK ในเบราว์เซอร์นี้ กรุณาตั้งค่า BYOK ก่อนหรือเลือกใช้เครดิตของ Host ครับ');
      return;
    }

    // Unlock audio context on user gesture
    try {
      if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        outputAudioCtxRef.current = new AudioCtx({ sampleRate: 24000 });
        nextPlaybackTimeRef.current = 0;
      }
      if (outputAudioCtxRef.current.state === 'suspended') {
        void outputAudioCtxRef.current.resume();
      }
    } catch {}

    setAiAudioMuted(false);
    wsRef.current.send(
      JSON.stringify({
        type: 'start_ai_class',
        ...(storedByok ? { byokKey: storedByok.trim() } : {}),
      })
    );
  };

  // ── Toggle Push-to-Ask AI Voice Mic (Host or Allowed Student) ──
  const handleToggleAskAiMic = async () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (isAskingAiMicRef.current) {
      stopQuestionMic(true);
      return;
    }

    setErrorMsg(null);
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      qMicStreamRef.current = micStream;
      wsRef.current.send(JSON.stringify({ type: 'student_mic_open' }));

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const inCtx = new AudioCtx();
      qMicCtxRef.current = inCtx;
      const source = inCtx.createMediaStreamSource(micStream);
      const processor = inCtx.createScriptProcessor(4096, 1, 1);
      qMicProcRef.current = processor;

      isAskingAiMicRef.current = true;
      setIsAskingAiMic(true);
      flushAiAudioPlayback();

      processor.onaudioprocess = (ev) => {
        if (!isAskingAiMicRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
        const input = ev.inputBuffer.getChannelData(0);
        const pcm16 = downsampleTo16kPcm(input, inCtx.sampleRate);
        const b64 = arrayBufferToBase64(pcm16.buffer as ArrayBuffer);
        wsRef.current.send(JSON.stringify({ type: 'student_mic_audio', data: b64 }));
      };

      source.connect(processor);
      processor.connect(inCtx.destination);
    } catch {
      setErrorMsg('กรุณาอนุญาตการใช้ไมโครโฟนเพื่อพูดถามอาจารย์ AI ครับ');
    }
  };

  const dispatchSummonAiTeacher = (promptText: string, forceCredits = false) => {
    const cleanPrompt = promptText.trim();
    if (!cleanPrompt || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    if (!forceCredits) {
      const byokKey = getStoredByokKey();
      const quota = getByokQuotaStatus('community_room_ai');
      if (byokKey && quota.canUseFree) {
        setSummoningTextAi(true);
        wsRef.current.send(
          JSON.stringify({
            type: 'summon_ai_teacher',
            teacherId: 'all',
            prompt: cleanPrompt,
            useByokQuota: true,
            byokKey,
          })
        );
        return;
      }
      setRoomAiBillingModal({
        isOpen: true,
        feature: 'community_room_ai',
        reason: byokKey ? 'byok_daily_exhausted' : 'no_byok_credit_confirm',
        creditCost: 2,
        pendingKind: 'summon_ai_teacher',
        pendingPrompt: cleanPrompt,
      });
      return;
    }

    setSummoningTextAi(true);
    wsRef.current.send(
      JSON.stringify({
        type: 'summon_ai_teacher',
        teacherId: 'all',
        prompt: cleanPrompt,
        paidWithCredits: true,
      })
    );
  };

  const handleAskAiText = (e: React.FormEvent) => {
    e.preventDefault();
    const q = askAiTextInput.trim();
    if (!q || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    if (roomState?.classroomLive?.isRunning) {
      wsRef.current.send(JSON.stringify({ type: 'ask_ai_text', text: q }));
      setAskAiTextInput('');
    } else {
      dispatchSummonAiTeacher(q, false);
      setAskAiTextInput('');
    }
  };

  // ── WebRTC Mic & Camera Controls ──
  const toggleMute = async () => {
    if (!localStreamRef.current || localStreamRef.current.getAudioTracks().length === 0) {
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const audioTrack = audioStream.getAudioTracks()[0];
        if (!audioTrack) return;
        if (!localStreamRef.current) {
          localStreamRef.current = new MediaStream([audioTrack]);
        } else {
          localStreamRef.current.addTrack(audioTrack);
        }
        setLocalStream(new MediaStream(localStreamRef.current.getTracks()));
        setIsMuted(false);
        for (const [remotePeerId, pc] of peerConnectionsRef.current.entries()) {
          attachLocalTracksIfMissing(pc);
          await renegotiateWithPeer(remotePeerId, pc);
        }
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'media_state', isMuted: false }));
        }
      } catch {
        showNotice('ไม่สามารถเปิดไมค์คอลได้ กรุณาอนุญาตสิทธิ์ไมโครโฟนในเบราว์เซอร์ครับ');
      }
      return;
    }

    const nextMuted = !isMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setIsMuted(nextMuted);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'media_state', isMuted: nextMuted }));
    }
  };

  const toggleCamera = async () => {
    if (!isVideoOn) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
          audio: false,
        });
        const videoTrack = camStream.getVideoTracks()[0];
        if (!videoTrack) return;
        if (!localStreamRef.current) {
          localStreamRef.current = new MediaStream([videoTrack]);
        } else {
          // Stop any previous stale video tracks first
          localStreamRef.current.getVideoTracks().forEach((old) => {
            old.stop();
            localStreamRef.current?.removeTrack(old);
          });
          localStreamRef.current.addTrack(videoTrack);
        }
        setLocalStream(new MediaStream(localStreamRef.current.getTracks()));
        setIsVideoOn(true);

        // Attach/replace video track for ALL current peers in room and renegotiate
        const otherPeers = (roomState?.members || [])
          .map((m) => m.peerId)
          .filter((pid) => pid !== myPeerIdRef.current);
        for (const remotePeerId of otherPeers) {
          const pc = ensurePeerConnection(remotePeerId);
          const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
          if (videoSender) {
            try {
              await videoSender.replaceTrack(videoTrack);
            } catch {
              pc.addTrack(videoTrack, localStreamRef.current);
            }
          } else {
            pc.addTrack(videoTrack, localStreamRef.current);
          }
          await renegotiateWithPeer(remotePeerId, pc);
        }
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'media_state', isVideoOn: true }));
        }
      } catch {
        showNotice('ไม่สามารถเปิดกล้องได้ กรุณาอนุญาตสิทธิ์กล้องในเบราว์เซอร์ครับ');
      }
    } else {
      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((t) => {
          t.stop();
          localStreamRef.current?.removeTrack(t);
        });
        setLocalStream(new MediaStream(localStreamRef.current.getTracks()));
      }
      // Remove video senders from all peer connections & renegotiate so remote tiles cleanly return to Avatar
      for (const [remotePeerId, pc] of peerConnectionsRef.current.entries()) {
        let removed = false;
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') {
            try {
              pc.removeTrack(sender);
              removed = true;
            } catch {}
          }
        }
        if (removed) {
          await renegotiateWithPeer(remotePeerId, pc);
        }
      }
      setIsVideoOn(false);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'media_state', isVideoOn: false }));
      }
    }
  };

  const handleLeaveClassroom = () => {
    intentionalLeaveRef.current = true;
    activeRoomCodeRef.current = '';
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'explicit_leave' }));
      } catch {}
    }
    cleanupConnection();
    void fetchPublicRooms();
  };

  const handleSyncRoomMembersAndAudio = () => {
    setAudioUnlockTick((t) => t + 1);
    setAudioBlocked(false);
    if (outputAudioCtxRef.current?.state === 'suspended') {
      void outputAudioCtxRef.current.resume();
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'request_room_state' }));
      if (roomState?.members) {
        void initiateOffersToPeers(roomState.members);
      }
      showNotice('ซิงก์รายชื่อสมาชิกและระบบเสียงเรียบร้อยแล้ว');
    } else if (activeRoomCodeRef.current) {
      reconnectAttemptsRef.current = 0;
      setConnectionStatus('reconnecting');
      void connectToRoom({ roomCode: activeRoomCodeRef.current, isReconnect: true });
    }
  };

  const handleCopyInvite = () => {
    if (!roomState) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?tab=community&room=${roomState.code}`;
    void navigator.clipboard?.writeText(shareUrl);
    showNotice(`คัดลอกลิงก์ชวนเพื่อนเข้าห้องเรียน ${roomState.code} เรียบร้อยแล้ว`);
  };

  const handleCopyRoomCode = () => {
    if (!roomState) return;
    void navigator.clipboard?.writeText(roomState.code);
    showNotice(`คัดลอกรหัสห้อง ${roomState.code} เรียบร้อยแล้ว`);
  };

  const handleInviteFriendToClassroom = async (friendUid: string, friendName: string) => {
    if (!roomState || invitingUid) return;
    setInvitingUid(friendUid);
    try {
      await callCommunityApi('/api/community/rooms/invite-friend', {
        roomCode: roomState.code,
        friendUid,
      });
      setInvitedUids((prev) => ({ ...prev, [friendUid]: true }));
      showNotice(`ส่งคำเชิญเข้าห้องเรียนให้ ${friendName} ทางแชทแล้ว`);
    } catch (err: any) {
      showNotice(err?.message || 'ไม่สามารถส่งคำเชิญให้เพื่อนได้ในขณะนี้');
    } finally {
      setInvitingUid(null);
    }
  };

  const handleSendRoomChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'chat_message',
        id: `cm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text: chatInput.trim(),
      })
    );
    setChatInput('');
  };

  // Free keyless translation (zero AI cost, same engine as Translator tab)
  const handleTranslateMessageToThai = async (msg: LiveRoomMessage) => {
    if (!canTranslateToThai(msg.text) || translatingIds[msg.id] || translatedMap[msg.id]) return;
    setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }));
    try {
      const translatedTh = await translateCommunityTextFreeToThai(msg.text);
      if (translatedTh) {
        setTranslatedMap((prev) => ({ ...prev, [msg.id]: translatedTh }));
      }
    } catch {
      showNotice('ไม่สามารถแปลข้อความได้ชั่วคราว');
    } finally {
      setTranslatingIds((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handlePinBlackboard = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bbWord.trim() || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'pin_blackboard',
        word: bbWord.trim(),
        meaningTh: bbMeaning.trim() || 'คำศัพท์สำคัญจากห้องเรียน',
      })
    );
    setBbWord('');
    setBbMeaning('');
  };

  const handleSaveBlackboardNote = async (note: BlackboardNote) => {
    if (!roomState) return;
    try {
      await saveWordToWordbook({
        lang: roomState.lang,
        word: note.word,
        reading: note.reading,
        meaningTh: note.meaningTh,
        example: note.example,
        source: 'manual',
        sourceLabel: `ห้องเรียนกลุ่ม ${roomState.code}`,
      });
      setSavedBbIds((prev) => ({ ...prev, [note.id]: true }));
      showNotice(`บันทึกคำว่า "${note.word}" เข้าสมุดคำศัพท์ส่วนตัวแล้ว`);
    } catch {
      showNotice('ไม่สามารถบันทึกคำศัพท์ได้');
    }
  };

  const handleGenerateClassroomSummary = async (forceCredits = false) => {
    if (!roomState) return;
    const lines = roomState.messages.map((m) => `${m.senderName}: ${m.text}`);
    if (lines.length === 0) {
      showNotice('ยังไม่มีข้อความหรือบทสนทนาในห้องเรียนสำหรับสรุปครับ');
      return;
    }

    const byokKey = getStoredByokKey();
    const quota = getByokQuotaStatus('roleplay_report');
    const shouldUseByok = !forceCredits && Boolean(byokKey && quota.canUseFree);

    if (!forceCredits && !shouldUseByok) {
      setRoomAiBillingModal({
        isOpen: true,
        feature: 'roleplay_report',
        reason: byokKey ? 'byok_daily_exhausted' : 'no_byok_credit_confirm',
        creditCost: 1,
        pendingKind: 'classroom_summary',
      });
      return;
    }

    setSummarizing(true);
    try {
      const res = await callCommunityAiHelper<{
        summaryTh?: string;
        vocabItems?: Array<{ word: string; reading?: string; meaningTh: string; example?: string }>;
        subscription?: any;
        byokUsage?: any;
      }>({
        action: 'classroom_summary',
        lang: roomState.lang,
        lines,
        useByokQuota: shouldUseByok,
        byokKey: shouldUseByok ? byokKey : null,
        paidWithCredits: forceCredits,
      });
      if (res.subscription) {
        applyServerSubscriptionSnapshot(res.subscription);
      }
      if (res.byokUsage) {
        applyServerByokUsageSnapshot(res.byokUsage);
      }
      setLessonSummary({
        summaryTh: res.summaryTh || 'สรุปบทเรียนเรียบร้อยแล้ว',
        vocabItems: Array.isArray(res.vocabItems) ? res.vocabItems : [],
      });
    } catch (err: any) {
      if (err instanceof CommunityAiBillingError) {
        const p = err.payload || {};
        const reason: QuotaFallbackReason = p.byokGoogle429
          ? 'byok_google_429'
          : p.byokGoogle503
          ? 'byok_google_503'
          : p.byokQuotaExhausted || p.byokDailyExhausted
          ? 'byok_daily_exhausted'
          : p.insufficientCredits
          ? 'insufficient_credits'
          : 'no_byok_credit_confirm';
        setRoomAiBillingModal({
          isOpen: true,
          feature: 'roleplay_report',
          reason,
          creditCost: 1,
          pendingKind: 'classroom_summary',
          customSubtitle: typeof p.error === 'string' ? p.error : undefined,
        });
      } else {
        showNotice(err?.message || 'ไม่สามารถสรุปบทเรียนได้ชั่วคราว');
      }
    } finally {
      setSummarizing(false);
    }
  };

  const handleImportAllSummaryVocab = async () => {
    if (!lessonSummary || !roomState) return;
    let count = 0;
    for (const v of lessonSummary.vocabItems) {
      if (!v.word) continue;
      try {
        await saveWordToWordbook({
          lang: roomState.lang,
          word: v.word,
          reading: v.reading,
          meaningTh: v.meaningTh || 'คำศัพท์จากสรุปห้องเรียน',
          example: v.example,
          source: 'manual',
          sourceLabel: `สรุปห้องเรียนกลุ่ม ${roomState.code}`,
        });
        count++;
      } catch {}
    }
    showNotice(`นำเข้าคำศัพท์ ${count} คำเข้าสมุดคำศัพท์ส่วนตัว (SRS) เรียบร้อยแล้ว`);
  };

  const updateTeacherField = (
    idx: number,
    patch: Partial<ClassroomTeacherProfile>
  ) => {
    setTeachers((prev) =>
      prev.map((t, i) => (i === idx ? { ...t, ...patch } : t))
    );
  };

  // =========================================================================
  // VIEW 1: LIVE GROUP AI CLASSROOM STAGE
  // =========================================================================
  if (roomState) {
    const docMeta = roomState.classroomDoc;
    const liveMeta = roomState.classroomLive;
    const hostCurrentPage = docMeta?.hostCurrentPage || 1;
    const totalPages = docMeta?.numPages || 1;
    const isPdf = docMeta?.kind === 'pdf';
    const studentOnDifferentPage = !isHost && docMeta?.hasDoc && isPdf && myViewPage !== hostCurrentPage;
    const canAskAiNow =
      Boolean(liveMeta?.isRunning) &&
      (isHost || Boolean(liveMeta?.allowStudentQuestions));

    return (
      <div className="space-y-4">
        <input
          ref={docFileInputRef}
          type="file"
          accept=".pdf,image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => void handleHostUploadFile(e)}
        />

        {noticeMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
            {noticeMsg}
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorMsg}</span>
              {liveLockConflict && (
                <button
                  type="button"
                  onClick={() => {
                    forceStopActiveLiveSession();
                    setErrorMsg(null);
                    setAiAudioMuted(false);
                    if (isHost && !liveMeta?.isRunning) {
                      handleStartAiClass(true);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  วางสาย {liveLockConflict.labelTh}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-rose-500 hover:text-rose-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {connectionStatus === 'reconnecting' && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-800 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-amber-600 shrink-0" />
              การเชื่อมต่อห้องเรียนสะดุดชั่วคราว กำลังเชื่อมต่อกลับเข้าห้อง {roomState.code} อัตโนมัติ...
            </span>
            <button
              type="button"
              onClick={handleSyncRoomMembersAndAudio}
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700 whitespace-nowrap cursor-pointer"
            >
              เชื่อมต่อทันที
            </button>
          </div>
        )}

        {/* Top Classroom Header Bar */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900 truncate">{roomState.title}</h3>
              <button
                type="button"
                onClick={handleCopyRoomCode}
                title="คลิกเพื่อคัดลอกรหัสห้อง"
                className="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-md px-2 py-0.5 tabular-nums cursor-pointer"
              >
                รหัสห้อง: {roomState.code}
                <Copy className="w-3 h-3 opacity-70" />
              </button>
              {isHost ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-0.5">
                  <Crown className="w-3 h-3" /> คุณคือ Host
                </span>
              ) : (
                <span className="text-[11px] font-semibold text-slate-600 bg-slate-100 rounded-md px-2 py-0.5">
                  Host: {roomState.hostName}
                </span>
              )}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              ห้องเรียนกลุ่ม + อาจารย์ AI {roomState.aiTeachers.length} ท่าน · สอนเป็นภาษา{' '}
              {roomState.classroomConfig?.teachLang || roomState.lang} · สมาชิก{' '}
              <span className="tabular-nums">{roomState.members.length}</span> คน
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowInviteModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 whitespace-nowrap cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              เชิญเพื่อน
            </button>
            <button
              type="button"
              onClick={() => setAiAudioMuted((m) => !m)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                aiAudioMuted
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="เปิด/ปิดเสียงอาจารย์ AI เฉพาะเครื่องคุณ"
            >
              {aiAudioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              {aiAudioMuted ? 'ปิดเสียง AI อยู่' : 'เสียง AI'}
            </button>
            <button
              type="button"
              onClick={() => void toggleMute()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                isMuted
                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              }`}
            >
              {isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              {isMuted ? 'ปิดไมค์คอล' : 'ไมค์คอล'}
            </button>
            <button
              type="button"
              onClick={() => void toggleCamera()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                isVideoOn
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isVideoOn ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
              {isVideoOn ? 'ปิดกล้อง' : 'เปิดกล้อง'}
            </button>
            <button
              type="button"
              onClick={handleLeaveClassroom}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 whitespace-nowrap cursor-pointer"
            >
              <PhoneOff className="w-3.5 h-3.5" />
              ออกจากห้อง
            </button>
          </div>
        </div>

        {/* AI Teachers Control & Live Status Panel */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-indigo-600" />
              <div>
                <div className="text-sm font-bold text-slate-900 flex flex-wrap items-center gap-2">
                  <span>คณะอาจารย์ AI ({roomState.aiTeachers.length} ท่าน)</span>
                  {liveMeta?.isRunning && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                      <Radio className="w-3 h-3" />
                      {liveMeta.isPaused
                        ? 'พักการสอนชั่วคราว'
                        : liveMeta.activeSpeakerName
                        ? `${liveMeta.activeSpeakerName} กำลังสอนหน้า ${hostCurrentPage}`
                        : `พร้อมสอนหน้า ${hostCurrentPage}`}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500">
                  {liveMeta?.statusMessage ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-indigo-700">
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                      {liveMeta.statusMessage}
                    </span>
                  ) : liveMeta?.isRunning ? (
                    liveMeta.billingLabel || 'อาจารย์ AI กำลังสอนสดให้ทุกคนในห้อง'
                  ) : isHost ? (
                    'Host เริ่มเปิดอาจารย์ AI สอนสดได้ทุกเมื่อ (หักเครดิตเฉพาะ Host · เพื่อนร่วมห้องฟังฟรี 0 เครดิต)'
                  ) : (
                    'รอ Host กดเริ่มการสอนของอาจารย์ AI (ผู้ร่วมห้องฟังเสียงอาจารย์ AI ฟรี 0 เครดิต)'
                  )}
                </div>
              </div>
            </div>

            {/* Host-Only AI Live Controls */}
            {isHost && (
              <div className="flex flex-wrap items-center gap-2">
                {!liveMeta?.isRunning ? (
                  <>
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setUseHostByok(false)}
                        className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                          !useHostByok ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        <Zap className="w-3 h-3 text-amber-500" />
                        เครดิต Host
                      </button>
                      <button
                        type="button"
                        onClick={() => setUseHostByok(true)}
                        className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                          useHostByok ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        <Key className="w-3 h-3 text-emerald-600" />
                        BYOK Host
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(liveMeta?.isConnecting)}
                      onClick={() => handleStartAiClass(false)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      {liveMeta?.isConnecting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      เริ่มอาจารย์ AI สอนสด
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        wsRef.current?.send(
                          JSON.stringify({ type: 'pause_ai_class', paused: !liveMeta.isPaused })
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer ${
                        liveMeta.isPaused
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {liveMeta.isPaused ? (
                        <>
                          <Play className="w-3.5 h-3.5" /> สอนต่อจากจุดเดิม
                        </>
                      ) : (
                        <>
                          <Pause className="w-3.5 h-3.5 text-amber-600" /> พักสอน
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        wsRef.current?.send(JSON.stringify({ type: 'teach_current_page' }))
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 whitespace-nowrap cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {liveMeta.pageCompleted || liveMeta.isPaused || (liveMeta.currentStepIndex ?? 0) > 0
                        ? `สอนหน้า ${hostCurrentPage} ใหม่`
                        : `สอนหน้า ${hostCurrentPage}`}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        wsRef.current?.send(
                          JSON.stringify({
                            type: 'toggle_student_questions',
                            allow: !liveMeta.allowStudentQuestions,
                          })
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                        liveMeta.allowStudentQuestions
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      <Hand className="w-3.5 h-3.5" />
                      {liveMeta.allowStudentQuestions ? 'นักเรียนถาม AI ได้' : 'ปิดไมค์นักเรียน'}
                    </button>
                    <button
                      type="button"
                      onClick={() => wsRef.current?.send(JSON.stringify({ type: 'stop_ai_class' }))}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 whitespace-nowrap cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      หยุดอาจารย์ AI
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* 1-3 AI Teacher Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {roomState.aiTeachers.map((t) => {
              const speaking = liveMeta?.activeSpeakerId === t.id;
              return (
                <div
                  key={t.id}
                  className={`rounded-xl border p-2.5 transition-all ${
                    speaking
                      ? 'border-emerald-400 bg-emerald-50/70 ring-1 ring-emerald-300'
                      : 'border-slate-200 bg-slate-50/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900 truncate">{t.name}</span>
                    {speaking && (
                      <span className="text-[10px] font-bold text-emerald-700 whitespace-nowrap">
                        กำลังพูด
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-medium text-indigo-700 mt-0.5 truncate">
                    {t.roleTitle}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live AI Subtitle Strip */}
          {liveSubtitle && (
            <div className="rounded-xl bg-slate-900 text-white px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2">
              <Volume2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-bold text-emerald-300 mr-1.5">
                  {liveSubtitle.speakerName}
                  {liveSubtitle.roleTag ? ` (${liveSubtitle.roleTag})` : ''}:
                </span>
                <span>{liveSubtitle.text}</span>
              </div>
            </div>
          )}

          {/* Voice & Text Q&A Bar to AI Teachers */}
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
            {liveMeta?.isRunning && (
              <button
                type="button"
                disabled={!canAskAiNow}
                onClick={() => void handleToggleAskAiMic()}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                  isAskingAiMic
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200'
                }`}
              >
                {isAskingAiMic ? <Mic className="w-3.5 h-3.5" /> : <Hand className="w-3.5 h-3.5" />}
                {isAskingAiMic
                  ? 'กำลังพูดถามอาจารย์ AI (กดเพื่อส่งคำถาม)'
                  : 'ยกมือเปิดไมค์ถามอาจารย์ AI'}
              </button>
            )}

            <form onSubmit={handleAskAiText} className="flex-1 min-w-[200px] flex items-center gap-2">
              <input
                type="text"
                value={askAiTextInput}
                onChange={(e) => setAskAiTextInput(e.target.value)}
                placeholder={
                  liveMeta?.isRunning
                    ? `พิมพ์คำถามเกี่ยวกับหน้า ${hostCurrentPage} ให้อาจารย์ AI ตอบสด...`
                    : 'พิมพ์คำถามส่งให้อาจารย์ AI ช่วยตอบเป็นข้อความ...'
                }
                className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="submit"
                disabled={!askAiTextInput.trim() || summoningTextAi}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                title={
                  liveMeta?.isRunning
                    ? 'ถามอาจารย์ AI ในสายสด'
                    : 'เรียกอาจารย์ AI ตอบเป็นข้อความ (2 เครดิต หรือโควต้า BYOK 3 ครั้ง/รอบ)'
                }
              >
                {summoningTextAi ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {liveMeta?.isRunning ? 'ถามอาจารย์ AI' : 'ถามอาจารย์ AI · 2 เครดิต'}
              </button>
            </form>

            <button
              type="button"
              disabled={summarizing}
              onClick={() => void handleGenerateClassroomSummary(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
              title="สรุปบทเรียนห้องเรียนกลุ่ม (1 เครดิต หรือโควต้า BYOK สรุปหลังคอล 10 ครั้ง/รอบ)"
            >
              {summarizing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <BookOpen className="w-3.5 h-3.5" />
              )}
              สรุปบทเรียน · 1 เครดิต
            </button>
          </div>

          {liveMeta?.activeQuestionerName && (
            <div className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
              อาจารย์ AI กำลังฟังคำถามจาก <strong>{liveMeta.activeQuestionerName}</strong> (อิงเนื้อหาหน้า {hostCurrentPage} ของ Host)
            </div>
          )}

          {lessonSummary && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-emerald-900">สรุปบทเรียนจากอาจารย์ AI</div>
                <div className="flex items-center gap-2">
                  {lessonSummary.vocabItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleImportAllSummaryVocab()}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap cursor-pointer"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      บันทึกเข้าสมุดศัพท์ ({lessonSummary.vocabItems.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setLessonSummary(null)}
                    className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <p className="text-xs text-emerald-900 whitespace-pre-wrap leading-relaxed">
                {lessonSummary.summaryTh}
              </p>
              {lessonSummary.vocabItems.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {lessonSummary.vocabItems.map((v, idx) => (
                    <div
                      key={`${v.word}_${idx}`}
                      className="rounded-lg bg-white border border-emerald-200 px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-bold text-slate-900">{v.word}</span>
                      {v.reading ? <span className="text-slate-500"> ({v.reading})</span> : null}
                      <span className="text-slate-600"> — {v.meaningTh}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Main Workspace: Left 7 cols = Shared Document Viewer + WebRTC Strip, Right 5 cols = Live Transcript/Chat & Blackboard */}
        <div className="grid grid-cols-1 lg:grid-cols-12 lg:items-start gap-4">
          {/* LEFT: Document Stage (Host-Only AI Grounding + Free Independent Student Browsing) */}
          <div className="lg:col-span-7 space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              {/* Document Toolbar */}
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {docMeta?.hasDoc ? docMeta.fileName : 'เอกสารประกอบการสอน (PDF / รูปภาพ)'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {isHost
                        ? `อาจารย์ AI จะมองเห็นและสอนเฉพาะหน้า ${hostCurrentPage}/${totalPages} ที่คุณเปิดอยู่`
                        : docMeta?.hasDoc
                        ? `อาจารย์ AI สอนเฉพาะหน้า ${hostCurrentPage}/${totalPages} ของ Host · คุณเลื่อนดูหน้าอื่นได้อย่างอิสระ`
                        : 'รอ Host อัปโหลดเอกสาร PDF หรือรูปภาพประกอบการสอน'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {isHost && (
                    <button
                      type="button"
                      disabled={uploadingDoc}
                      onClick={() => docFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      {uploadingDoc ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      {docMeta?.hasDoc ? 'เปลี่ยนไฟล์' : 'อัปโหลด PDF / รูป'}
                    </button>
                  )}
                  {viewPageDataUrl && (
                    <button
                      type="button"
                      onClick={() => setDocFullscreen(true)}
                      className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                      title="ขยายเอกสารเต็มจอ"
                    >
                      <Maximize2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Independent Student Browsing Banner (Whenever Student Flips Away from Host's Page) */}
              {studentOnDifferentPage && (
                <div className="px-4 py-2 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-900">
                  <span>
                    คุณกำลังดู <strong>หน้า {myViewPage}</strong> อิสระ (ไม่กระทบ AI) · อาจารย์ AI กำลังสอน{' '}
                    <strong>หน้า {hostCurrentPage}</strong> ของ Host
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFollowHostPage(true);
                      void renderLocalPdfPage(hostCurrentPage);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold whitespace-nowrap cursor-pointer"
                  >
                    กลับไปหน้า {hostCurrentPage} ตาม Host
                  </button>
                </div>
              )}

              {/* Document Canvas / Image Area */}
              <div className="p-4 bg-slate-100/80 min-h-[340px] max-h-[540px] overflow-auto flex items-center justify-center relative">
                {downloadingDoc || uploadingDoc ? (
                  <div className="flex flex-col items-center gap-2 text-slate-500 text-xs">
                    <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                    <span>{uploadingDoc ? 'กำลังอัปโหลดเอกสารให้ทั้งห้องเรียน...' : 'กำลังโหลดเอกสารของห้องเรียน...'}</span>
                  </div>
                ) : viewPageDataUrl ? (
                  <div className="relative max-w-full">
                    <img
                      src={viewPageDataUrl}
                      alt={docMeta?.fileName || 'Classroom slide'}
                      className="max-w-full max-h-[490px] rounded-xl shadow-md border border-slate-200 bg-white object-contain mx-auto"
                    />
                    {renderingPage && (
                      <div className="absolute inset-0 bg-white/60 rounded-xl flex items-center justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-center max-w-sm space-y-2 py-8">
                    <FileText className="w-10 h-10 text-slate-300 mx-auto" />
                    <div className="text-sm font-bold text-slate-700">ยังไม่มีเอกสารในห้องเรียนนี้</div>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      {isHost
                        ? 'อัปโหลดไฟล์ PDF (ไม่จำกัดหน้า) หรือรูปภาพโจทย์เพื่อให้ทุกคนในห้องเรียนเห็นเอกสารเดียวกัน โดยอาจารย์ AI จะสอนเฉพาะหน้าที่คุณเปิดอยู่เท่านั้นครับ'
                        : 'สามารถเริ่มคุยเรียนตามหัวข้อได้ทันที หรือรอ Host อัปโหลดสไลด์/PDF ประกอบการสอนครับ'}
                    </p>
                  </div>
                )}
              </div>

              {/* Page Navigation Bar (PDF Multi-Page) */}
              {docMeta?.hasDoc && isPdf && totalPages > 1 && (
                <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={myViewPage <= 1 || renderingPage}
                      onClick={() =>
                        isHost
                          ? void handleHostChangePage(myViewPage - 1)
                          : void handleStudentBrowsePage(myViewPage - 1)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      หน้าก่อน
                    </button>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = parseInt(pageJumpInput, 10);
                        if (!Number.isNaN(n)) {
                          const clamped = Math.max(1, Math.min(totalPages, n));
                          if (isHost) {
                            void handleHostChangePage(clamped);
                          } else {
                            void handleStudentBrowsePage(clamped);
                          }
                        }
                      }}
                      className="inline-flex items-center gap-1 text-xs text-slate-600"
                    >
                      <span>หน้า</span>
                      <input
                        type="number"
                        min={1}
                        max={totalPages}
                        value={pageJumpInput}
                        onChange={(e) => setPageJumpInput(e.target.value)}
                        className="w-14 rounded-lg border border-slate-200 px-2 py-1 text-center text-xs font-bold tabular-nums text-slate-900"
                      />
                      <span className="tabular-nums">/ {totalPages}</span>
                    </form>

                    <button
                      type="button"
                      disabled={myViewPage >= totalPages || renderingPage}
                      onClick={() =>
                        isHost
                          ? void handleHostChangePage(myViewPage + 1)
                          : void handleStudentBrowsePage(myViewPage + 1)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      หน้าถัดไป
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {isHost ? (
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoTeachOnFlip}
                        onChange={(e) => setAutoTeachOnFlip(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600"
                      />
                      สอนอัตโนมัติเมื่อ Host เปลี่ยนหน้า
                    </label>
                  ) : (
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={followHostPage}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setFollowHostPage(checked);
                          if (checked && myViewPage !== hostCurrentPage) {
                            void renderLocalPdfPage(hostCurrentPage);
                          }
                        }}
                        className="rounded border-slate-300 text-indigo-600"
                      />
                      ตามหน้า Host อัตโนมัติ (หน้า {hostCurrentPage})
                    </label>
                  )}
                </div>
              )}
            </div>

            {/* Human WebRTC Participant Media Strip */}
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  เพื่อนร่วมห้องเรียน ({roomState.members.length} คน)
                </span>
                <div className="flex items-center gap-2">
                  {audioBlocked && (
                    <button
                      type="button"
                      onClick={() => {
                        setAudioUnlockTick((t) => t + 1);
                        setAudioBlocked(false);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1 text-[11px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
                    >
                      <Volume2 className="w-3 h-3" />
                      แตะเพื่อเปิดเสียงเพื่อน
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSyncRoomMembersAndAudio}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    title="ซิงก์รายชื่อสมาชิกและปลดล็อกเสียงคอล"
                  >
                    <RefreshCw className="w-3 h-3" />
                    ซิงก์สมาชิก/เสียง
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                {roomState.members.map((m) => (
                  <RemoteMediaTile
                    key={m.peerId}
                    member={m}
                    isSelf={m.peerId === myPeerId}
                    isAskingAi={liveMeta?.activeQuestionerPeerId === m.peerId}
                    stream={m.peerId === myPeerId ? localStream || undefined : remoteStreams[m.peerId]}
                    audioUnlockTick={audioUnlockTick}
                    onAutoplayBlocked={() => setAudioBlocked(true)}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT: Live Lecture Transcript + Room Chat (Thai-only Translate) & Blackboard */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white flex flex-col h-[460px] sm:h-[520px] lg:h-[min(660px,calc(100vh-210px))] lg:min-h-[480px] lg:sticky lg:top-2 overflow-hidden">
            <div className="px-3 py-2.5 border-b border-slate-200 flex items-center gap-1.5 bg-slate-50/70 shrink-0">
              <button
                type="button"
                onClick={() => setSideTab('chat')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  sideTab === 'chat'
                    ? 'bg-white text-indigo-700 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                คำบรรยายสด & แชทห้อง
              </button>
              <button
                type="button"
                onClick={() => setSideTab('blackboard')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  sideTab === 'blackboard'
                    ? 'bg-white text-indigo-700 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                กระดานศัพท์ ({roomState.blackboard.length})
              </button>
            </div>

            {sideTab === 'chat' ? (
              <>
                <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <span className="text-[11px] font-medium text-slate-500">
                    {roomTranscriptScroll.scrollMode === 'auto'
                      ? 'โฟกัสข้อความล่าสุดอัตโนมัติ'
                      : 'กำลังเลื่อนดูบทพูดย้อนหลัง'}
                  </span>
                  <TranscriptScrollModeToggle
                    scrollMode={roomTranscriptScroll.scrollMode}
                    onSelectAuto={roomTranscriptScroll.selectAutoMode}
                    onSelectFree={roomTranscriptScroll.selectFreeMode}
                    compact
                  />
                </div>
                <div className="relative flex-1 min-h-0 flex flex-col">
                  <div
                    ref={roomTranscriptScroll.containerRef}
                    onScroll={roomTranscriptScroll.handleScroll}
                    onWheel={roomTranscriptScroll.handleWheel}
                    onTouchStart={roomTranscriptScroll.handleTouchStart}
                    className="flex-1 overflow-y-auto overscroll-contain p-3.5 pb-12 space-y-2.5"
                  >
                  {roomState.messages.map((m) => {
                    const isAi = m.senderKind === 'ai_teacher';
                    const isSys = m.senderKind === 'system';
                    const canTranslate = !isSys && canTranslateToThai(m.text);

                    if (isSys) {
                      return (
                        <div
                          key={m.id}
                          className="text-center text-[11px] text-slate-500 bg-slate-50 border border-slate-200/70 rounded-lg px-3 py-1.5"
                        >
                          {m.text}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={m.id}
                        className={`rounded-xl p-3 text-xs space-y-1.5 border ${
                          isAi
                            ? 'bg-indigo-50/70 border-indigo-200 text-slate-900'
                            : m.senderUid === currentUser.uid
                            ? 'bg-slate-900 border-slate-800 text-white'
                            : 'bg-white border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-bold">
                            {m.senderName}
                            {m.roleLabel ? (
                              <span className="font-normal opacity-75"> · {m.roleLabel}</span>
                            ) : null}
                          </span>
                          <span className="opacity-60 tabular-nums">
                            {new Date(m.timestamp).toLocaleTimeString('th-TH', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{m.text}</p>

                        {translatedMap[m.id] && (
                          <div
                            className={`rounded-lg px-2.5 py-1.5 text-[11px] border ${
                              m.senderUid === currentUser.uid && !isAi
                                ? 'bg-slate-800 border-slate-700 text-sky-200'
                                : 'bg-amber-50 border-amber-200 text-amber-900'
                            }`}
                          >
                            แปลไทย: {translatedMap[m.id]}
                          </div>
                        )}

                        <div className="pt-0.5 flex items-center justify-end">
                          <button
                            type="button"
                            disabled={!canTranslate || Boolean(translatingIds[m.id])}
                            onClick={() => void handleTranslateMessageToThai(m)}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                              !canTranslate
                                ? 'opacity-35 cursor-not-allowed'
                                : m.senderUid === currentUser.uid && !isAi
                                ? 'text-sky-200 hover:bg-slate-800 cursor-pointer'
                                : 'text-indigo-700 hover:bg-indigo-50 cursor-pointer'
                            }`}
                            title={
                              canTranslate
                                ? 'แปลข้อความนี้เป็นภาษาไทย'
                                : 'ข้อความภาษาไทยไม่ต้องแปล'
                            }
                          >
                            {translatingIds[m.id] ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Languages className="w-3 h-3" />
                            )}
                            แปลเป็นไทย
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  </div>

                  <JumpToLatestButton
                    visible={roomTranscriptScroll.showJumpButton}
                    unseenCount={roomTranscriptScroll.unseenCount}
                    onClick={roomTranscriptScroll.jumpToLatest}
                  />
                </div>

                <form
                  onSubmit={handleSendRoomChat}
                  className="p-3 border-t border-slate-200 flex items-center gap-2 bg-white shrink-0"
                >
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="พิมพ์คุยกับเพื่อนในห้องเรียน..."
                    className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={!chatInput.trim()}
                    className="p-2 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              </>
            ) : (
              /* Shared Blackboard Tab */
              <div className="flex-1 flex flex-col min-h-0">
                <form
                  onSubmit={handlePinBlackboard}
                  className="p-3 border-b border-slate-200 space-y-2 bg-slate-50/60"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={bbWord}
                      onChange={(e) => setBbWord(e.target.value)}
                      placeholder="คำศัพท์หรือคีย์เวิร์ด..."
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <input
                      type="text"
                      value={bbMeaning}
                      onChange={(e) => setBbMeaning(e.target.value)}
                      placeholder="คำแปลภาษาไทย..."
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!bbWord.trim()}
                    className="w-full rounded-lg bg-slate-900 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    ปักหมุดขึ้นกระดานห้องเรียน
                  </button>
                </form>

                <div className="flex-1 overflow-y-auto p-3 space-y-2">
                  {roomState.blackboard.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                      ยังไม่มีคำศัพท์บนกระดาน — ปักหมุดศัพท์สำคัญด้านบนเพื่อแชร์ให้เพื่อนทั้งห้องเก็บเข้าสมุดศัพท์ได้เลยครับ
                    </div>
                  ) : (
                    roomState.blackboard.map((note) => (
                      <div
                        key={note.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900">{note.word}</span>
                          <button
                            type="button"
                            disabled={Boolean(savedBbIds[note.id])}
                            onClick={() => void handleSaveBlackboardNote(note)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 disabled:text-emerald-700 cursor-pointer"
                          >
                            {savedBbIds[note.id] ? (
                              <>
                                <Check className="w-3 h-3" /> บันทึกแล้ว
                              </>
                            ) : (
                              <>
                                <BookmarkPlus className="w-3 h-3" /> เก็บเข้าสมุดศัพท์
                              </>
                            )}
                          </button>
                        </div>
                        {note.reading && (
                          <div className="text-[11px] text-slate-500">{note.reading}</div>
                        )}
                        <div className="text-xs text-slate-700">{note.meaningTh}</div>
                        <div className="text-[10px] text-slate-400">ปักหมุดโดย {note.addedBy}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Fullscreen Document Modal */}
        {docFullscreen && viewPageDataUrl && (
          <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-xs flex flex-col p-4">
            <div className="flex items-center justify-between text-white pb-3">
              <div className="text-sm font-bold truncate">
                {docMeta?.fileName} — หน้า {myViewPage}/{totalPages}
                {!isHost && myViewPage !== hostCurrentPage
                  ? ` (Host สอนหน้า ${hostCurrentPage})`
                  : ''}
              </div>
              <button
                type="button"
                onClick={() => setDocFullscreen(false)}
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center">
              <img
                src={viewPageDataUrl}
                alt={docMeta?.fileName || 'Slide'}
                className="max-w-full max-h-full object-contain rounded-lg bg-white"
              />
            </div>
          </div>
        )}

        {/* Direct Friend-List Invite Modal */}
        {showInviteModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
              <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <UserPlus className="w-4 h-4 text-indigo-600" />
                    เชิญเพื่อนเข้าห้องเรียนกลุ่ม
                  </h4>
                  <p className="text-[11px] text-slate-500 truncate mt-0.5">
                    ห้อง {roomState.code} · ส่งการ์ดคำเชิญเข้าแชทเพื่อนได้ทันที
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3.5 border-b border-slate-100">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={inviteSearch}
                    onChange={(e) => setInviteSearch(e.target.value)}
                    placeholder="ค้นหาชื่อเพื่อน..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3.5 space-y-2 min-h-[180px]">
                {loadingFriends ? (
                  <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
                    กำลังโหลดรายชื่อเพื่อน...
                  </div>
                ) : (
                  (() => {
                    const qText = inviteSearch.trim().toLowerCase();
                    const filtered = acceptedFriends.filter((f) =>
                      !qText ? true : f.name.toLowerCase().includes(qText)
                    );
                    if (filtered.length === 0) {
                      return (
                        <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                          {acceptedFriends.length === 0
                            ? 'คุณยังไม่มีรายชื่อเพื่อนในชุมชน — เพิ่มเพื่อนได้ในแท็บแชท หรือใช้ปุ่มคัดลอกรหัสห้องด้านล่างครับ'
                            : 'ไม่พบเพื่อนที่ตรงกับคำค้นหา'}
                        </div>
                      );
                    }
                    const inRoomUids = new Set(roomState.members.map((m) => m.uid));
                    return filtered.map((friend) => {
                      const alreadyInRoom = inRoomUids.has(friend.uid);
                      const alreadySent = Boolean(invitedUids[friend.uid]);
                      const isSending = invitingUid === friend.uid;
                      return (
                        <div
                          key={friend.uid}
                          className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2.5 flex items-center justify-between gap-2.5"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {friend.photoURL ? (
                              <img
                                src={friend.photoURL}
                                alt={friend.name}
                                className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                                referrerPolicy="no-referrer"
                              />
                            ) : (
                              <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0">
                                {friend.name.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <span className="text-xs font-bold text-slate-800 truncate">
                              {friend.name}
                            </span>
                          </div>
                          {alreadyInRoom ? (
                            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 whitespace-nowrap">
                              อยู่ในห้องแล้ว
                            </span>
                          ) : alreadySent ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-lg px-2.5 py-1 whitespace-nowrap">
                              <Check className="w-3 h-3" />
                              ส่งคำเชิญแล้ว
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(invitingUid)}
                              onClick={() => void handleInviteFriendToClassroom(friend.uid, friend.name)}
                              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40 whitespace-nowrap cursor-pointer"
                            >
                              {isSending ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Send className="w-3 h-3" />
                              )}
                              ส่งคำเชิญ
                            </button>
                          )}
                        </div>
                      );
                    });
                  })()
                )}
              </div>

              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleCopyRoomCode}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  คัดลอกรหัส {roomState.code}
                </button>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 whitespace-nowrap cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  คัดลอกลิงก์ห้อง
                </button>
              </div>
            </div>
          </div>
        )}

        {roomAiBillingModal && (
          <ByokQuotaFallbackModal
            isOpen={roomAiBillingModal.isOpen}
            onClose={() => setRoomAiBillingModal(null)}
            feature={roomAiBillingModal.feature}
            reason={roomAiBillingModal.reason}
            creditCost={roomAiBillingModal.creditCost}
            customTitle={roomAiBillingModal.customTitle}
            customSubtitle={roomAiBillingModal.customSubtitle}
            isBusy={summarizing || summoningTextAi}
            onUseCredits={() => {
              const pending = roomAiBillingModal;
              setRoomAiBillingModal(null);
              if (pending.pendingKind === 'classroom_summary') {
                void handleGenerateClassroomSummary(true);
              } else if (pending.pendingKind === 'summon_ai_teacher' && pending.pendingPrompt) {
                dispatchSummonAiTeacher(pending.pendingPrompt, true);
              }
            }}
            onRetryByok={
              roomAiBillingModal.reason === 'byok_google_503'
                ? () => {
                    const pending = roomAiBillingModal;
                    setRoomAiBillingModal(null);
                    if (pending.pendingKind === 'classroom_summary') {
                      void handleGenerateClassroomSummary(false);
                    } else if (pending.pendingKind === 'summon_ai_teacher' && pending.pendingPrompt) {
                      dispatchSummonAiTeacher(pending.pendingPrompt, false);
                    }
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: GROUP AI CLASSROOM LOBBY (CREATE OR JOIN)
  // =========================================================================
  return (
    <div className="space-y-5">
      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left 7 cols: Create Group AI Classroom */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-indigo-600" />
                สร้างห้องเรียนกลุ่ม + อาจารย์ AI (1–3 คน)
              </h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                ชวนเพื่อนเข้ามาเรียนเอกสาร PDF/สไลด์ หรือติวทุกวิชาพร้อมกัน — อาจารย์ AI จะสอนเฉพาะหน้าที่ Host เปิดอยู่ ส่วนเพื่อนๆ เลื่อนดูหน้าอื่นได้อย่างอิสระโดยไม่รบกวน AI
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                ชื่อห้องเรียน / ชื่อวิชาที่ต้องการเรียนร่วมกัน
              </label>
              <input
                type="text"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="เช่น ติว IELTS Reading กับแก๊งเพื่อน, สรุปฟิสิกส์ ม.6, HSK 4 บทที่ 3..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">ภาษาที่อาจารย์สอน</label>
                <div className="grid grid-cols-3 gap-1">
                  {(['TH', 'EN', 'CN'] as ClassroomTeachLang[]).map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setTeachLang(l)}
                      className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${
                        teachLang === l
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {l === 'TH' ? 'ไทย' : l}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">ระดับความละเอียด</label>
                <select
                  value={depthLevel}
                  onChange={(e) => setDepthLevel(e.target.value as ClassroomDepthLevel)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700"
                >
                  <option value="easy">เข้าใจง่าย (ปูพื้นฐาน)</option>
                  <option value="standard">มาตรฐาน (สมดุล+คีย์เวิร์ด)</option>
                  <option value="deep">เจาะลึก (เข้มข้นพร้อมสอบ)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">จำนวนอาจารย์ AI</label>
                <div className="grid grid-cols-3 gap-1">
                  {([1, 2, 3] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => setTeacherCount(cnt)}
                      className={`py-2 rounded-lg text-xs font-bold border cursor-pointer tabular-nums ${
                        teacherCount === cnt
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {cnt} คน
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                เป้าหมายการเรียน (ไม่บังคับ)
              </label>
              <input
                type="text"
                value={customGoal}
                onChange={(e) => setCustomGoal(e.target.value)}
                placeholder="เช่น เน้นทำโจทย์ข้อสอบจริงและยกตัวอย่างที่ใช้ในชีวิตประจำวัน..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Customize 1-3 AI Teachers */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  รายชื่อและบทบาทอาจารย์ AI ({teacherCount} ท่าน)
                </span>
                <button
                  type="button"
                  onClick={() => setShowTeacherCustomize((v) => !v)}
                  className="text-xs font-semibold text-indigo-700 hover:underline cursor-pointer"
                >
                  {showTeacherCustomize ? 'ซ่อนการปรับแต่ง' : 'ปรับชื่อ/บทบาท/เสียง'}
                </button>
              </div>

              {!showTeacherCustomize ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {teachers.slice(0, teacherCount).map((t) => (
                    <div
                      key={t.id}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                    >
                      <div className="font-bold text-slate-900 truncate">{t.name}</div>
                      <div className="text-[11px] text-indigo-700 truncate">{t.roleLabelTh}</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">เสียง: {t.voiceName}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {teachers.slice(0, teacherCount).map((t, idx) => (
                    <div
                      key={t.id}
                      className="rounded-xl border border-slate-200 bg-white p-3 space-y-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={t.name}
                          onChange={(e) => updateTeacherField(idx, { name: e.target.value })}
                          placeholder="ชื่ออาจารย์"
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold"
                        />
                        <select
                          value={t.roleKey}
                          onChange={(e) => {
                            const key = e.target.value as ClassroomRoleKey;
                            const preset = getRolePresetByKey(key);
                            updateTeacherField(idx, {
                              roleKey: key,
                              roleLabelTh: preset.shortTagTh,
                              roleInstruction: preset.defaultInstruction,
                            });
                          }}
                          className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                        >
                          {CLASSROOM_ROLE_PRESETS.map((p) => (
                            <option key={p.key} value={p.key}>
                              {p.shortTagTh}
                            </option>
                          ))}
                        </select>
                        <select
                          value={t.voiceName}
                          onChange={(e) =>
                            updateTeacherField(idx, { voiceName: e.target.value as DuoVoiceName })
                          }
                          className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                        >
                          {DUO_VOICE_OPTIONS.map((v) => (
                            <option key={v.id} value={v.id}>
                              เสียง {v.id} ({v.labelTh})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublicRoom}
                  onChange={(e) => setIsPublicRoom(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span>เปิดเป็นห้องสาธารณะ (หากไม่ติ๊ก จะเข้าได้เฉพาะคนที่มีรหัสห้อง 6 หลัก)</span>
              </label>

              <button
                type="button"
                disabled={connecting}
                onClick={() =>
                  void connectToRoom({
                    createRoom: {
                      mode: 'classroom',
                      lang: activeLang,
                      title: createTitle.trim() || 'ห้องเรียนกลุ่มอาจารย์ AI',
                      isPublic: isPublicRoom,
                      aiTeacherCount: teacherCount,
                      classroomConfig: {
                        teachLang,
                        depthLevel,
                        subjectTitle: createTitle.trim() || 'ห้องเรียนกลุ่มอาจารย์ AI',
                        customGoal: customGoal.trim(),
                        teacherCount,
                        teachers: teachers.slice(0, teacherCount),
                      },
                    },
                  })
                }
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                {connecting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                เปิดห้องเรียนกลุ่มเลย
              </button>
            </div>
          </div>
        </div>

        {/* Right 5 cols: Join by Code + Active Public Classrooms */}
        <div className="lg:col-span-5 space-y-4">
          {/* Join with 6-char code */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-indigo-600" />
              เข้าห้องเรียนด้วยรหัสห้อง 6 หลัก
            </h4>
            <p className="text-xs text-slate-500">
              ขอรหัสห้องหรือลิงก์จากเพื่อนที่เป็น Host เพื่อเข้าร่วมเรียนสดด้วยกัน (ผู้เข้าร่วมฟังอาจารย์ AI ฟรี 0 เครดิต)
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={joinCodeInput}
                onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase().slice(0, 8))}
                placeholder="เช่น AB12CD"
                className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-mono font-bold tracking-widest uppercase focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                disabled={!joinCodeInput.trim() || connecting}
                onClick={() => void connectToRoom({ roomCode: joinCodeInput.trim() })}
                className="rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
              >
                เข้าห้อง
              </button>
            </div>
          </div>

          {/* Active Public Classrooms */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600" />
                ห้องเรียนกลุ่มสาธารณะที่กำลังเปิด ({publicRooms.length})
              </h4>
              <button
                type="button"
                onClick={() => void fetchPublicRooms()}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 cursor-pointer"
                title="รีเฟรชรายการห้อง"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRooms ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {publicRooms.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                ยังไม่มีห้องเรียนสาธารณะที่เปิดอยู่ในขณะนี้ — กดสร้างห้องเรียนด้านซ้ายแล้วชวนเพื่อนเข้ามาเรียนด้วยกันได้เลยครับ
              </div>
            ) : (
              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {publicRooms.map((room) => (
                  <div
                    key={room.code}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {room.title}
                        </span>
                        {room.aiLiveRunning && (
                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5 whitespace-nowrap">
                            AI กำลังสอนสด
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        Host: {room.hostName} · อาจารย์ AI {room.aiTeacherCount} คน · สอน{' '}
                        {room.teachLang || room.lang} · {room.memberCount} คน
                      </div>
                      {room.hasDoc && room.docFileName && (
                        <div className="text-[10px] text-indigo-700 truncate">
                          เอกสาร: {room.docFileName}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={() => void connectToRoom({ roomCode: room.code })}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 whitespace-nowrap cursor-pointer shrink-0"
                    >
                      เข้าร่วม
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
