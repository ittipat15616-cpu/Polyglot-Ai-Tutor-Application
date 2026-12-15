import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  FileText,
  History,
  ListTodo,
  Megaphone,
  MessageSquare,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { getFirebaseAuthHeaders } from '../../services/authHeaders';

interface SuggestedTask {
  title: string;
  description?: string;
  assigneeName?: string;
  priority?: 'high' | 'medium' | 'low';
}

interface AdminTeamMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderEmail?: string;
  senderRole: 'admin' | 'gemini';
  content: string;
  hasGeminiMention?: boolean;
  replyToId?: string;
  linkedCallId?: string;
  suggestedTasks?: SuggestedTask[];
  createdAt: number;
}

interface AdminActionItem {
  id: string;
  title: string;
  description?: string;
  assigneeEmail?: string;
  assigneeName?: string;
  priority: 'high' | 'medium' | 'low';
  status: 'todo' | 'in_progress' | 'done';
  dueDate?: string;
  sourceType: 'call' | 'chat' | 'manual';
  sourceId?: string;
  createdByUid: string;
  createdAt: number;
  updatedAt: number;
}

interface CallTranscriptEntry {
  id: string;
  speakerUid: string;
  speakerName: string;
  role: 'admin' | 'gemini';
  text: string;
  timestamp: number;
}

interface AdminCallHistoryRecord {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number;
  durationSeconds: number;
  participants: string[];
  summary: string;
  decisions: string[];
  keyMemos: string[];
  transcript: CallTranscriptEntry[];
  extractedTasks?: SuggestedTask[];
  createdAt: number;
}

interface RoomParticipantView {
  peerId: string;
  uid: string;
  name: string;
  email: string;
  isMuted: boolean;
  joinedAt: number;
}

interface CeoBriefResponse {
  generatedAt: number;
  modelUsed?: string;
  snapshot: {
    totalUsers: number;
    paidOrActiveUsers: number;
    revenue30dThb: number;
    unresolvedErrorsCount: number;
    openActionItemsCount: number;
  };
  brief: {
    headline: string;
    executiveSummary: string;
    urgentIssues: string[];
    growthOpportunities: string[];
    recommendedTasks: SuggestedTask[];
  };
}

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

function formatTimeShort(ts?: number): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '-';
  }
}

function formatDateTimeShort(ts?: number): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export default function AdminTeamHubPanel() {
  const currentAdmin = auth.currentUser;
  const adminDisplayName =
    currentAdmin?.displayName || currentAdmin?.email?.split('@')[0] || 'Admin';

  // Firestore synced collections
  const [messages, setMessages] = useState<AdminTeamMessage[]>([]);
  const [tasks, setTasks] = useState<AdminActionItem[]>([]);
  const [callHistory, setCallHistory] = useState<AdminCallHistoryRecord[]>([]);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [isSendingChat, setIsSendingChat] = useState(false);
  const [isGeminiReplying, setIsGeminiReplying] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Executive Brief & Draft Announcement state
  const [ceoBrief, setCeoBrief] = useState<CeoBriefResponse | null>(null);
  const [isLoadingBrief, setIsLoadingBrief] = useState(false);
  const [showAnnouncementBox, setShowAnnouncementBox] = useState(false);
  const [announcementTopic, setAnnouncementTopic] = useState('');
  const [announcementDraft, setAnnouncementDraft] = useState('');
  const [isDraftingAnnouncement, setIsDraftingAnnouncement] = useState(false);
  const [copiedDraft, setCopiedDraft] = useState(false);

  // Action Items Board state
  const [taskFilter, setTaskFilter] = useState<'all' | 'todo' | 'in_progress' | 'done'>('all');
  const [showNewTaskForm, setShowNewTaskForm] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<'high' | 'medium' | 'low'>('medium');
  const [newTaskDue, setNewTaskDue] = useState('');
  const [addedTaskKeys, setAddedTaskKeys] = useState<Set<string>>(new Set());

  // Call History Drawer state
  const [showCallArchive, setShowCallArchive] = useState(false);
  const [selectedArchiveCall, setSelectedArchiveCall] = useState<AdminCallHistoryRecord | null>(null);

  // Live Admin Voice Meeting Room state
  const [callStatus, setCallStatus] = useState<'idle' | 'joining' | 'in_call'>('idle');
  const [myPeerId, setMyPeerId] = useState<string | null>(null);
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [callStartedAt, setCallStartedAt] = useState<number | null>(null);
  const [meetingTitle, setMeetingTitle] = useState('ประชุมทีมผู้บริหาร Polyglot AI');
  const [participants, setParticipants] = useState<RoomParticipantView[]>([]);
  const [aiMode, setAiMode] = useState<'listening_only' | 'gemini_speaking'>('listening_only');
  const [aiTriggeredBy, setAiTriggeredBy] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState<CallTranscriptEntry[]>([]);
  const [liveKeyMemos, setLiveKeyMemos] = useState<string[]>([]);
  const [geminiLiveSubtitle, setGeminiLiveSubtitle] = useState('');
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [manualMemoInput, setManualMemoInput] = useState('');
  const [manualNoteInput, setManualNoteInput] = useState('');
  const [isSummarizingCall, setIsSummarizingCall] = useState(false);
  const [hubBanner, setHubBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Refs for real-time audio/WebRTC/SpeechRecognition closures
  const wsRef = useRef<WebSocket | null>(null);
  const myPeerIdRef = useRef<string | null>(null);
  const aiModeRef = useRef<'listening_only' | 'gemini_speaking'>('listening_only');
  const isMicMutedRef = useRef<boolean>(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteAudiosRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextPlaybackTimeRef = useRef<number>(0);
  const activeOutputSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const speechRecRef = useRef<any>(null);
  const inCallRef = useRef<boolean>(false);

  useEffect(() => {
    aiModeRef.current = aiMode;
  }, [aiMode]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  // 1. Firestore Real-Time Listeners (strictly bounded with limit)
  useEffect(() => {
    const qMsg = query(
      collection(db, 'admin_team_messages'),
      orderBy('createdAt', 'desc'),
      limit(60)
    );
    const unsubMsg = onSnapshot(
      qMsg,
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as AdminTeamMessage)
          .reverse();
        setMessages(list);
      },
      (err) => {
        console.warn('[AdminTeamHub] messages snapshot error:', err?.message);
      }
    );

    const qTasks = query(
      collection(db, 'admin_action_items'),
      orderBy('updatedAt', 'desc'),
      limit(80)
    );
    const unsubTasks = onSnapshot(
      qTasks,
      (snap) => {
        setTasks(snap.docs.map((d) => d.data() as AdminActionItem));
      },
      (err) => {
        console.warn('[AdminTeamHub] tasks snapshot error:', err?.message);
      }
    );

    const qCalls = query(
      collection(db, 'admin_call_history'),
      orderBy('endedAt', 'desc'),
      limit(15)
    );
    const unsubCalls = onSnapshot(
      qCalls,
      (snap) => {
        setCallHistory(snap.docs.map((d) => d.data() as AdminCallHistoryRecord));
      },
      (err) => {
        console.warn('[AdminTeamHub] call history snapshot error:', err?.message);
      }
    );

    return () => {
      unsubMsg();
      unsubTasks();
      unsubCalls();
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  // 2. Gemini 24kHz Audio Playback Helpers
  const flushGeminiAudio = useCallback(() => {
    activeOutputSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {}
    });
    activeOutputSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextPlaybackTimeRef.current = outputAudioCtxRef.current.currentTime;
    }
  }, []);

  const playGeminiAudioChunk = useCallback((base64Data: string) => {
    try {
      let ctx = outputAudioCtxRef.current;
      if (!ctx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        ctx = new AudioCtx({ sampleRate: 24000 });
        outputAudioCtxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const int16 = base64ToInt16Array(base64Data);
      if (!int16.length) return;
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i] / 32768;
      }
      const buf = ctx.createBuffer(1, float32.length, 24000);
      buf.getChannelData(0).set(float32);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.015, nextPlaybackTimeRef.current);
      src.start(startAt);
      nextPlaybackTimeRef.current = startAt + buf.duration;
      activeOutputSourcesRef.current.add(src);
      src.onended = () => activeOutputSourcesRef.current.delete(src);
    } catch {}
  }, []);

  // 3. WebRTC Peer Connection Management
  const closePeerConnection = useCallback((peerId: string) => {
    const pc = peerConnectionsRef.current.get(peerId);
    if (pc) {
      try {
        pc.close();
      } catch {}
      peerConnectionsRef.current.delete(peerId);
    }
    const audioEl = remoteAudiosRef.current.get(peerId);
    if (audioEl) {
      audioEl.srcObject = null;
      remoteAudiosRef.current.delete(peerId);
    }
  }, []);

  const getOrCreatePeerConnection = useCallback((remotePeerId: string): RTCPeerConnection => {
    const existing = peerConnectionsRef.current.get(remotePeerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    peerConnectionsRef.current.set(remotePeerId, pc);

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        pc.addTrack(track, localStreamRef.current!);
      });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'webrtc_ice',
            targetPeerId: remotePeerId,
            payload: ev.candidate,
          })
        );
      }
    };

    pc.ontrack = (ev) => {
      const [remoteStream] = ev.streams;
      if (!remoteStream) return;
      let audioEl = remoteAudiosRef.current.get(remotePeerId);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        (audioEl as any).playsInline = true;
        remoteAudiosRef.current.set(remotePeerId, audioEl);
      }
      audioEl.srcObject = remoteStream;
      void audioEl.play().catch(() => {});
    };

    return pc;
  }, []);

  const stopPassiveSpeechRecognition = useCallback(() => {
    if (speechRecRef.current) {
      try {
        speechRecRef.current.onend = null;
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
  }, []);

  const startPassiveSpeechRecognition = useCallback(() => {
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;
    stopPassiveSpeechRecognition();

    try {
      const rec = new SpeechRec();
      rec.lang = 'th-TH';
      rec.continuous = true;
      rec.interimResults = false;

      rec.onresult = (event: any) => {
        if (!inCallRef.current || isMicMutedRef.current) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) {
            const text = String(result[0]?.transcript || '').trim();
            if (text && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(
                JSON.stringify({
                  type: 'transcript_entry',
                  id: `sp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  text,
                })
              );
            }
          }
        }
      };

      rec.onerror = () => {
        // Ignore transient no-speech errors
      };

      rec.onend = () => {
        if (inCallRef.current) {
          window.setTimeout(() => {
            if (inCallRef.current) {
              try {
                rec.start();
              } catch {}
            }
          }, 500);
        }
      };

      rec.start();
      speechRecRef.current = rec;
    } catch {
      // Browser does not permit background SpeechRecognition
    }
  }, [stopPassiveSpeechRecognition]);

  const leaveAdminCall = useCallback(() => {
    inCallRef.current = false;
    stopPassiveSpeechRecognition();
    flushGeminiAudio();

    peerConnectionsRef.current.forEach((_, pid) => closePeerConnection(pid));
    peerConnectionsRef.current.clear();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      try {
        void inputAudioCtxRef.current.close();
      } catch {}
      inputAudioCtxRef.current = null;
    }
    if (outputAudioCtxRef.current) {
      try {
        void outputAudioCtxRef.current.close();
      } catch {}
      outputAudioCtxRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }

    myPeerIdRef.current = null;
    setMyPeerId(null);
    setCallStatus('idle');
    setAiMode('listening_only');
    setAiTriggeredBy(null);
    setGeminiLiveSubtitle('');
    setParticipants([]);
    setIsMicMuted(false);
  }, [closePeerConnection, flushGeminiAudio, stopPassiveSpeechRecognition]);

  useEffect(() => {
    return () => {
      leaveAdminCall();
    };
  }, [leaveAdminCall]);

  // 4. Join Admin Live Voice Room (/ws/admin-meeting)
  const handleJoinAdminCall = async () => {
    if (!auth.currentUser) return;
    setHubBanner(null);
    setCallStatus('joining');

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      localStreamRef.current = micStream;

      const idToken = await auth.currentUser.getIdToken();
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/admin-meeting`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            idToken,
            displayName: adminDisplayName,
            title: meetingTitle.trim() || 'ประชุมทีมผู้บริหาร Polyglot AI',
          })
        );
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);

          if (msg.type === 'joined') {
            myPeerIdRef.current = msg.peerId;
            setMyPeerId(msg.peerId);
            inCallRef.current = true;
            setCallStatus('in_call');

            // Setup 16kHz PCM stream (only forwards frames when aiMode === 'gemini_speaking')
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const inCtx = new AudioCtx();
            inputAudioCtxRef.current = inCtx;
            const source = inCtx.createMediaStreamSource(micStream);
            const processor = inCtx.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (ev) => {
              if (
                !inCallRef.current ||
                isMicMutedRef.current ||
                aiModeRef.current !== 'gemini_speaking' ||
                !wsRef.current ||
                wsRef.current.readyState !== WebSocket.OPEN
              ) {
                return;
              }
              const input = ev.inputBuffer.getChannelData(0);
              const pcm16 = downsampleTo16kPcm(input, inCtx.sampleRate);
              const b64 = arrayBufferToBase64(pcm16.buffer as ArrayBuffer);
              wsRef.current.send(JSON.stringify({ type: 'gemini_audio_in', data: b64 }));
            };

            source.connect(processor);
            processor.connect(inCtx.destination);

            // Start passive listening speech-to-text
            startPassiveSpeechRecognition();
            return;
          }

          if (msg.type === 'room_state') {
            if (msg.activeCallId) setActiveCallId(msg.activeCallId);
            if (msg.startedAt) setCallStartedAt(msg.startedAt);
            if (msg.title) setMeetingTitle(msg.title);
            if (msg.aiMode) setAiMode(msg.aiMode);
            setAiTriggeredBy(msg.aiTriggeredBy || null);
            if (Array.isArray(msg.transcript)) setLiveTranscript(msg.transcript);
            if (Array.isArray(msg.keyMemos)) setLiveKeyMemos(msg.keyMemos);
            if (Array.isArray(msg.participants)) {
              setParticipants(msg.participants);
              // Deterministic WebRTC mesh initiation
              const selfId = myPeerIdRef.current;
              if (selfId) {
                for (const p of msg.participants as RoomParticipantView[]) {
                  if (p.peerId !== selfId && selfId < p.peerId && !peerConnectionsRef.current.has(p.peerId)) {
                    const pc = getOrCreatePeerConnection(p.peerId);
                    const offer = await pc.createOffer();
                    await pc.setLocalDescription(offer);
                    ws.send(
                      JSON.stringify({
                        type: 'webrtc_offer',
                        targetPeerId: p.peerId,
                        payload: offer,
                      })
                    );
                  }
                }
              }
            }
            return;
          }

          if (msg.type === 'webrtc_offer' && msg.fromPeerId && msg.payload) {
            const pc = getOrCreatePeerConnection(msg.fromPeerId);
            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send(
              JSON.stringify({
                type: 'webrtc_answer',
                targetPeerId: msg.fromPeerId,
                payload: answer,
              })
            );
            return;
          }

          if (msg.type === 'webrtc_answer' && msg.fromPeerId && msg.payload) {
            const pc = peerConnectionsRef.current.get(msg.fromPeerId);
            if (pc) {
              await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
            }
            return;
          }

          if (msg.type === 'webrtc_ice' && msg.fromPeerId && msg.payload) {
            const pc = peerConnectionsRef.current.get(msg.fromPeerId);
            if (pc) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
              } catch {}
            }
            return;
          }

          if (msg.type === 'peer_left' && msg.peerId) {
            closePeerConnection(msg.peerId);
            return;
          }

          if (msg.type === 'transcript_appended' && msg.entry) {
            setLiveTranscript((prev) =>
              prev.some((e) => e.id === msg.entry.id) ? prev : [...prev.slice(-150), msg.entry]
            );
            return;
          }

          if (msg.type === 'key_memos_updated' && Array.isArray(msg.keyMemos)) {
            setLiveKeyMemos(msg.keyMemos);
            return;
          }

          if (msg.type === 'ai_mode_changed') {
            setAiMode(msg.aiMode === 'gemini_speaking' ? 'gemini_speaking' : 'listening_only');
            setAiTriggeredBy(msg.aiTriggeredBy || null);
            if (msg.aiMode !== 'gemini_speaking') {
              flushGeminiAudio();
              setGeminiLiveSubtitle('');
            }
            return;
          }

          if (msg.type === 'gemini_audio' && typeof msg.data === 'string') {
            playGeminiAudioChunk(msg.data);
            return;
          }

          if (msg.type === 'gemini_interrupted') {
            flushGeminiAudio();
            return;
          }

          if (msg.type === 'gemini_live_transcript' && typeof msg.text === 'string') {
            setGeminiLiveSubtitle(msg.text.slice(-220));
            return;
          }

          if (msg.type === 'error' && msg.message) {
            setHubBanner({ type: 'error', text: msg.message });
          }
        } catch {}
      };

      ws.onerror = () => {
        setHubBanner({ type: 'error', text: 'การเชื่อมต่อห้องประชุมทีมขัดข้อง กรุณาลองเข้าร่วมใหม่อีกครั้ง' });
        leaveAdminCall();
      };

      ws.onclose = () => {
        if (inCallRef.current) {
          leaveAdminCall();
        }
      };
    } catch (err: any) {
      setHubBanner({
        type: 'error',
        text:
          err?.name === 'NotAllowedError'
            ? 'กรุณาอนุญาตการใช้ไมโครโฟนเพื่อเข้าร่วมห้องประชุมทีมครับ'
            : 'ไม่สามารถเข้าร่วมห้องประชุมเสียงได้ในขณะนี้',
      });
      leaveAdminCall();
    }
  };

  // Exact Single-Button Toggle: "เรียก Gemini Live ตอบ" <-> "กลับไปโหมดฟังอย่างเดียว"
  const handleToggleGeminiInCall = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const nextActive = aiMode !== 'gemini_speaking';
    wsRef.current.send(JSON.stringify({ type: 'toggle_gemini_live', active: nextActive }));
  };

  const handleToggleMicMute = () => {
    const nextMuted = !isMicMuted;
    setIsMicMuted(nextMuted);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !nextMuted;
      });
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'mute_state', isMuted: nextMuted }));
    }
  };

  const handleAddManualTranscriptOrPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    const text = manualNoteInput.trim();
    if (!text || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (aiMode === 'gemini_speaking') {
      wsRef.current.send(JSON.stringify({ type: 'gemini_text_in', text }));
    } else {
      wsRef.current.send(
        JSON.stringify({
          type: 'transcript_entry',
          id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          text,
        })
      );
    }
    setManualNoteInput('');
  };

  const handleAddKeyMemo = (e: React.FormEvent) => {
    e.preventDefault();
    const memo = manualMemoInput.trim();
    if (!memo || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'add_key_memo', memo }));
    setManualMemoInput('');
  };

  const handleEndAndSummarizeCall = async () => {
    setIsSummarizingCall(true);
    setHubBanner(null);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/assistant/summarize-call', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          callId: activeCallId,
          title: meetingTitle.trim() || 'ประชุมทีมผู้บริหาร Polyglot AI',
          startedAt: callStartedAt || Date.now() - 60_000,
          participants: participants.map((p) => p.name),
          transcript: liveTranscript,
          resetRoom: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'สรุปการประชุมไม่สำเร็จ');
      }
      setHubBanner({
        type: 'success',
        text: 'สรุปและบันทึกการประชุมลงประวัติถาวร พร้อมโพสต์สรุปในแชททีมแล้วครับ',
      });
      setLiveTranscript([]);
      setLiveKeyMemos([]);
      leaveAdminCall();
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'ไม่สามารถสรุปการประชุมได้' });
    } finally {
      setIsSummarizingCall(false);
    }
  };

  // 5. Team Chat Submit (+ Automatic @Gemini Trigger)
  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = chatInput.trim();
    if (!content || !currentAdmin || isSendingChat) return;

    const hasMention = /@gemini\b/i.test(content);
    const msgId = `adm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();

    setIsSendingChat(true);
    setHubBanner(null);
    setChatInput('');

    try {
      const docData: Record<string, any> = {
        id: msgId,
        senderUid: currentAdmin.uid,
        senderName: adminDisplayName.slice(0, 150),
        senderRole: 'admin',
        content: content.slice(0, 7800),
        hasGeminiMention: hasMention,
        createdAt: now,
      };
      if (currentAdmin.email) {
        docData.senderEmail = currentAdmin.email.slice(0, 190);
      }

      await setDoc(doc(db, 'admin_team_messages', msgId), docData);

      if (hasMention) {
        setIsGeminiReplying(true);
        const headers = await getFirebaseAuthHeaders();
        const res = await fetch('/api/admin/assistant/chat-reply', {
          method: 'POST',
          headers,
          body: JSON.stringify({ message: content, replyToId: msgId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || 'เรียก @Gemini ตอบแชทไม่สำเร็จ');
        }
      }
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'ส่งข้อความไม่สำเร็จ' });
    } finally {
      setIsSendingChat(false);
      setIsGeminiReplying(false);
    }
  };

  // 6. Action Items CRUD (100% matched to isValidAdminActionItem)
  const createActionItem = async (params: {
    title: string;
    description?: string;
    assigneeName?: string;
    priority?: 'high' | 'medium' | 'low';
    dueDate?: string;
    sourceType: 'call' | 'chat' | 'manual';
    sourceId?: string;
    dedupeKey?: string;
  }) => {
    if (!currentAdmin || !params.title.trim()) return;
    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();
    const payload: Record<string, any> = {
      id: taskId,
      title: params.title.trim().slice(0, 230),
      priority:
        params.priority === 'high' || params.priority === 'low' ? params.priority : 'medium',
      status: 'todo',
      sourceType: params.sourceType,
      createdByUid: currentAdmin.uid,
      createdAt: now,
      updatedAt: now,
    };
    if (params.description?.trim()) payload.description = params.description.trim().slice(0, 1900);
    if (params.assigneeName?.trim()) payload.assigneeName = params.assigneeName.trim().slice(0, 150);
    if (params.dueDate?.trim()) payload.dueDate = params.dueDate.trim().slice(0, 36);
    if (params.sourceId?.trim()) payload.sourceId = params.sourceId.trim().slice(0, 120);

    try {
      await setDoc(doc(db, 'admin_action_items', taskId), payload);
      if (params.dedupeKey) {
        setAddedTaskKeys((prev) => new Set(prev).add(params.dedupeKey!));
      }
      setHubBanner({ type: 'success', text: `เพิ่มงาน "${payload.title}" เข้าบอร์ดแล้ว` });
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'เพิ่มงานเข้าบอร์ดไม่สำเร็จ' });
    }
  };

  const handleCreateManualTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    await createActionItem({
      title: newTaskTitle,
      description: newTaskDesc,
      assigneeName: newTaskAssignee,
      priority: newTaskPriority,
      dueDate: newTaskDue,
      sourceType: 'manual',
    });
    setNewTaskTitle('');
    setNewTaskDesc('');
    setNewTaskAssignee('');
    setNewTaskPriority('medium');
    setNewTaskDue('');
    setShowNewTaskForm(false);
  };

  const handleCycleTaskStatus = async (item: AdminActionItem) => {
    const nextStatus: AdminActionItem['status'] =
      item.status === 'todo' ? 'in_progress' : item.status === 'in_progress' ? 'done' : 'todo';
    try {
      await updateDoc(doc(db, 'admin_action_items', item.id), {
        status: nextStatus,
        updatedAt: Date.now(),
      });
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'อัปเดตสถานะงานไม่สำเร็จ' });
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    try {
      await deleteDoc(doc(db, 'admin_action_items', taskId));
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'ลบงานไม่สำเร็จ' });
    }
  };

  // 7. 1-Click CEO Brief & Safe Draft Announcement
  const handleGenerateCeoBrief = async () => {
    setIsLoadingBrief(true);
    setHubBanner(null);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/assistant/ceo-brief', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'ไม่สามารถสร้างรายงานผู้บริหารได้');
      setCeoBrief(data as CeoBriefResponse);
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'ไม่สามารถสร้างรายงานผู้บริหารได้' });
    } finally {
      setIsLoadingBrief(false);
    }
  };

  const handleDraftAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!announcementTopic.trim()) return;
    setIsDraftingAnnouncement(true);
    setCopiedDraft(false);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/assistant/draft-announcement', {
        method: 'POST',
        headers,
        body: JSON.stringify({ topic: announcementTopic.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'ร่างประกาศไม่สำเร็จ');
      setAnnouncementDraft(String(data.draft || ''));
    } catch (err: any) {
      setHubBanner({ type: 'error', text: err?.message || 'ร่างประกาศไม่สำเร็จ' });
    } finally {
      setIsDraftingAnnouncement(false);
    }
  };

  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return tasks;
    return tasks.filter((t) => t.status === taskFilter);
  }, [tasks, taskFilter]);

  const openTaskCount = useMemo(
    () => tasks.filter((t) => t.status !== 'done').length,
    [tasks]
  );

  return (
    <div data-admin-only="true" className="space-y-5">
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <h3 className="text-base font-black text-slate-900 tracking-tight">
            ห้องทีมผู้บริหาร & Gemini Business Assistant
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            พื้นที่ส่วนตัวเฉพาะเจ้าของและแอดมิน · แชททีม (@Gemini), คอลประชุมพร้อม AI แอบฟังและจดจำ, รายงานผู้บริหาร และบอร์ดงาน
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleGenerateCeoBrief()}
            disabled={isLoadingBrief}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            {isLoadingBrief ? (
              <RefreshCw size={14} className="animate-spin" />
            ) : (
              <Sparkles size={14} />
            )}
            <span>สรุปธุรกิจวันนี้ (CEO Brief)</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAnnouncementBox((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            <Megaphone size={14} className="text-indigo-600" />
            <span>ช่วยร่างประกาศ</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCallArchive(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            <History size={14} className="text-slate-600" />
            <span className="tabular-nums">ประวัติประชุม ({callHistory.length})</span>
          </button>
        </div>
      </div>

      {/* Inline Status Banner */}
      {hubBanner && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            hubBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {hubBanner.type === 'success' ? (
              <CheckCircle2 size={15} className="shrink-0" />
            ) : (
              <AlertCircle size={15} className="shrink-0" />
            )}
            <span>{hubBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setHubBanner(null)}
            className="text-xs font-bold opacity-70 hover:opacity-100 cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {/* CEO Executive Brief Panel (Appears on 1-Click) */}
      {ceoBrief && (
        <section className="p-5 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-bold text-indigo-700 uppercase tracking-wide">
                CEO Executive Brief · อัปเดต {formatDateTimeShort(ceoBrief.generatedAt)}
              </div>
              <h4 className="text-sm font-black text-slate-900 mt-0.5">
                {ceoBrief.brief.headline}
              </h4>
            </div>
            <button
              type="button"
              onClick={() => setCeoBrief(null)}
              className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          {/* Grounded Live KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded-xl bg-white border border-slate-200">
              <div className="text-[11px] text-slate-500">ผู้ใช้ทั้งหมด</div>
              <div className="text-lg font-black text-slate-900 tabular-nums">
                {ceoBrief.snapshot.totalUsers.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-white border border-slate-200">
              <div className="text-[11px] text-slate-500">รายได้ 30 วัน</div>
              <div className="text-lg font-black text-emerald-700 tabular-nums">
                ฿{ceoBrief.snapshot.revenue30dThb.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-white border border-slate-200">
              <div className="text-[11px] text-slate-500">Error ค้างอยู่</div>
              <div className="text-lg font-black text-rose-700 tabular-nums">
                {ceoBrief.snapshot.unresolvedErrorsCount.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-white border border-slate-200">
              <div className="text-[11px] text-slate-500">งานค้างในบอร์ด</div>
              <div className="text-lg font-black text-indigo-700 tabular-nums">
                {ceoBrief.snapshot.openActionItemsCount.toLocaleString()}
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
            {ceoBrief.brief.executiveSummary}
          </p>

          <div className="grid md:grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="font-bold text-rose-800">ประเด็นเร่งด่วน</div>
              {ceoBrief.brief.urgentIssues.length === 0 ? (
                <div className="text-slate-500">ไม่พบปัญหาเร่งด่วน</div>
              ) : (
                <ul className="space-y-1 text-slate-700 list-disc pl-4">
                  {ceoBrief.brief.urgentIssues.map((u, i) => (
                    <li key={i}>{u}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="space-y-1.5">
              <div className="font-bold text-emerald-800">โอกาสเติบโต & ยอดขาย</div>
              {ceoBrief.brief.growthOpportunities.length === 0 ? (
                <div className="text-slate-500">-</div>
              ) : (
                <ul className="space-y-1 text-slate-700 list-disc pl-4">
                  {ceoBrief.brief.growthOpportunities.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {ceoBrief.brief.recommendedTasks.length > 0 && (
            <div className="pt-3 border-t border-indigo-200/70 space-y-2">
              <div className="text-xs font-bold text-slate-800">
                งานที่ Gemini แนะนำ (กดเพิ่มเข้าบอร์ดได้ทันที)
              </div>
              <div className="space-y-1.5">
                {ceoBrief.brief.recommendedTasks.map((t, idx) => {
                  const key = `brief_${ceoBrief.generatedAt}_${idx}`;
                  const added = addedTaskKeys.has(key);
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white border border-slate-200 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{t.title}</div>
                        {t.description && (
                          <div className="text-[11px] text-slate-500 truncate">{t.description}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={added}
                        onClick={() =>
                          void createActionItem({
                            title: t.title,
                            description: t.description,
                            priority: t.priority,
                            sourceType: 'chat',
                            dedupeKey: key,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-emerald-600 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        {added ? 'เพิ่มแล้ว' : '+ เข้าบอร์ดงาน'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Safe Assisted Action: Draft User Announcement */}
      {showAnnouncementBox && (
        <section className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Megaphone size={14} className="text-indigo-600" />
              <span>ช่วยร่างประกาศถึงผู้ใช้ (ตรวจสอบก่อนนำไปใช้จริง)</span>
            </div>
            <button
              type="button"
              onClick={() => setShowAnnouncementBox(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>
          <form onSubmit={handleDraftAnnouncement} className="flex gap-2">
            <input
              type="text"
              value={announcementTopic}
              onChange={(e) => setAnnouncementTopic(e.target.value)}
              placeholder="ระบุหัวข้อ เช่น เปิดตัวผู้ช่วยเสียง Gemini AI Guide หรือแจ้งปรับปรุงระบบ..."
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={isDraftingAnnouncement || !announcementTopic.trim()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
            >
              {isDraftingAnnouncement ? 'กำลังร่าง...' : 'ร่างข้อความ'}
            </button>
          </form>
          {announcementDraft && (
            <div className="space-y-2">
              <textarea
                value={announcementDraft}
                onChange={(e) => setAnnouncementDraft(e.target.value)}
                rows={4}
                className="w-full p-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 leading-relaxed focus:outline-none focus:border-indigo-500"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(announcementDraft);
                    setCopiedDraft(true);
                    window.setTimeout(() => setCopiedDraft(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer"
                >
                  <Copy size={13} />
                  <span>{copiedDraft ? 'คัดลอกเรียบร้อย' : 'คัดลอกร่างประกาศ'}</span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Admin Live Voice Meeting Room (Passive Listening + Single Toggle Gemini Live) */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-3.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                callStatus === 'in_call'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-200 text-slate-600'
              }`}
            >
              <PhoneCall size={17} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-slate-900 truncate">
                  ห้องประชุมเสียงทีมผู้บริหาร (Voice Call + AI แอบฟัง)
                </span>
                {callStatus === 'in_call' && (
                  <span className="text-[11px] font-bold text-emerald-700 tabular-nums">
                    ออนไลน์ {participants.length} คน
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                {callStatus === 'in_call'
                  ? aiMode === 'gemini_speaking'
                    ? `Gemini Live กำลังพูดโต้ตอบ (เรียกโดย ${aiTriggeredBy || 'Admin'})`
                    : 'โหมดฟังอย่างเดียว: AI กำลังจดจำบทสนทนาและข้อควรจำเงียบๆ ไม่พูดแทรก'
                  : 'คอลคุยกันระหว่างแอดมินหลายคน พร้อม AI แอบฟังจดจำบริบทและกดปุ่มเดียวเรียก Gemini Live ตอบได้ทันที'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {callStatus === 'idle' ? (
              <button
                type="button"
                onClick={() => void handleJoinAdminCall()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <PhoneCall size={14} />
                <span>เข้าห้องคอลทีม</span>
              </button>
            ) : callStatus === 'joining' ? (
              <span className="text-xs font-semibold text-slate-500">กำลังเชื่อมต่อห้องคอล...</span>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleToggleMicMute}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    isMicMuted
                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {isMicMuted ? <MicOff size={14} /> : <Mic size={14} />}
                  <span>{isMicMuted ? 'ปิดไมค์อยู่' : 'เปิดไมค์'}</span>
                </button>

                {/* SINGLE TOGGLE BUTTON: Summon Gemini Live <-> Return to Silent Passive Listening */}
                <button
                  type="button"
                  onClick={handleToggleGeminiInCall}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    aiMode === 'gemini_speaking'
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                  }`}
                >
                  <Sparkles size={14} />
                  <span>
                    {aiMode === 'gemini_speaking'
                      ? 'กลับไปโหมดฟังอย่างเดียว'
                      : 'เรียก Gemini Live ตอบ'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isSummarizingCall}
                  onClick={() => void handleEndAndSummarizeCall()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  <FileText size={14} />
                  <span>{isSummarizingCall ? 'กำลังสรุป...' : 'จบและสรุปประชุม'}</span>
                </button>

                <button
                  type="button"
                  onClick={leaveAdminCall}
                  className="p-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
                  title="ออกจากสาย (ยังไม่สรุป)"
                >
                  <PhoneOff size={14} />
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active Call Workspace */}
        {callStatus === 'in_call' && (
          <div className="p-4 space-y-4">
            {/* Participants + Meeting Title */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500 font-semibold flex items-center gap-1">
                  <Users size={13} /> ผู้เข้าร่วม:
                </span>
                {participants.map((p) => (
                  <span
                    key={p.peerId}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-semibold"
                  >
                    <span>
                      {p.name}
                      {p.peerId === myPeerId ? ' (คุณ)' : ''}
                    </span>
                    {p.isMuted && <MicOff size={11} className="text-amber-600" />}
                  </span>
                ))}
              </div>
              <input
                type="text"
                value={meetingTitle}
                onChange={(e) => setMeetingTitle(e.target.value)}
                onBlur={() => {
                  if (wsRef.current?.readyState === WebSocket.OPEN && meetingTitle.trim()) {
                    wsRef.current.send(
                      JSON.stringify({ type: 'update_title', title: meetingTitle.trim() })
                    );
                  }
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 w-60"
                placeholder="ตั้งชื่อหัวข้อประชุม..."
              />
            </div>

            {geminiLiveSubtitle && (
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900 flex items-start gap-2">
                <Volume2 size={15} className="text-indigo-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong>Gemini Live:</strong> {geminiLiveSubtitle}
                </div>
              </div>
            )}

            <div className="grid lg:grid-cols-3 gap-4">
              {/* Live Transcript Stream */}
              <div className="lg:col-span-2 space-y-2">
                <div className="text-xs font-bold text-slate-700">
                  บันทึกคำพูดสด (Live Transcript · {liveTranscript.length} รายการ)
                </div>
                <div className="h-44 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2 text-xs">
                  {liveTranscript.length === 0 ? (
                    <div className="text-slate-400 text-center py-10">
                      พูดคุยในห้องได้เลย ระบบกำลังถอดเสียงเก็บเป็นความจำให้ AI อัตโนมัติ (หรือพิมพ์บันทึกด้านล่าง)
                    </div>
                  ) : (
                    liveTranscript.map((entry) => (
                      <div key={entry.id} className="leading-relaxed">
                        <span
                          className={`font-bold ${
                            entry.role === 'gemini' ? 'text-indigo-700' : 'text-slate-900'
                          }`}
                        >
                          {entry.speakerName}:
                        </span>{' '}
                        <span className="text-slate-700">{entry.text}</span>{' '}
                        <span className="text-[10px] text-slate-400 tabular-nums">
                          {formatTimeShort(entry.timestamp)}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleAddManualTranscriptOrPrompt} className="flex gap-2">
                  <input
                    type="text"
                    value={manualNoteInput}
                    onChange={(e) => setManualNoteInput(e.target.value)}
                    placeholder={
                      aiMode === 'gemini_speaking'
                        ? 'พิมพ์ถาม Gemini Live เพิ่มเติมกลางวงประชุม...'
                        : 'พิมพ์จดประเด็นเพิ่มเติมลงในบันทึกบทสนทนา...'
                    }
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={!manualNoteInput.trim()}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                  >
                    ส่งเข้าสาย
                  </button>
                </form>
              </div>

              {/* Key Memos (ข้อควรจำระหว่างประชุม) */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Bookmark size={13} className="text-indigo-600" />
                  <span>ข้อควรจำสำคัญ ({liveKeyMemos.length})</span>
                </div>
                <div className="h-44 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 space-y-1.5 text-xs">
                  {liveKeyMemos.length === 0 ? (
                    <div className="text-slate-400 text-[11px] leading-relaxed">
                      AI จะทยอยสกัดข้อควรจำและตัวเลขสำคัญระหว่างการสนทนา หรือพิมพ์เพิ่มเองได้ด้านล่าง
                    </div>
                  ) : (
                    liveKeyMemos.map((memo, i) => (
                      <div key={i} className="text-slate-700 leading-snug">
                        • {memo}
                      </div>
                    ))
                  )}
                </div>
                <form onSubmit={handleAddKeyMemo} className="flex gap-1.5">
                  <input
                    type="text"
                    value={manualMemoInput}
                    onChange={(e) => setManualMemoInput(e.target.value)}
                    placeholder="เพิ่มข้อควรจำ..."
                    className="flex-1 px-2.5 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={!manualMemoInput.trim()}
                    className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                  >
                    จด
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Main 2-Column Workspace: Left = Admin Team Chat (@Gemini), Right = Action Items Board */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* LEFT (7 cols): Admin Team Chat */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col h-[560px]">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare size={16} className="text-indigo-600" />
              <div>
                <h4 className="text-sm font-bold text-slate-900">แชททีมแอดมิน (Private Group Chat)</h4>
                <p className="text-[11px] text-slate-500">
                  พิมพ์คุยกันปกติได้ตลอด — พิมพ์ <strong className="text-indigo-700">@Gemini</strong> เมื่อต้องการให้ AI เข้ามาวิเคราะห์หรือช่วยตอบ
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                setChatInput((prev) => (prev.includes('@Gemini') ? prev : `@Gemini ${prev}`))
              }
              className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold cursor-pointer shrink-0"
            >
              + แท็ก @Gemini
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/30">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 text-xs px-6">
                <MessageSquare size={26} className="mb-2 opacity-40" />
                <p>ยังไม่มีข้อความในแชททีม ลองทักทายหรือพิมพ์ "@Gemini สรุปปัญหาวันนี้ให้หน่อย"</p>
              </div>
            ) : (
              messages.map((m) => {
                const isGemini = m.senderRole === 'gemini';
                const isMe = !isGemini && m.senderUid === currentAdmin?.uid;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                  >
                    <div className="text-[11px] text-slate-500 mb-1 flex items-center gap-1.5 px-1">
                      <span className={`font-bold ${isGemini ? 'text-indigo-700' : 'text-slate-700'}`}>
                        {m.senderName}
                      </span>
                      <span className="tabular-nums">{formatDateTimeShort(m.createdAt)}</span>
                    </div>
                    <div
                      className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                        isGemini
                          ? 'bg-indigo-50 border border-indigo-200 text-slate-800'
                          : isMe
                          ? 'bg-slate-900 text-white'
                          : 'bg-white border border-slate-200 text-slate-800'
                      }`}
                    >
                      {m.content}

                      {/* 1-Click Task Suggestions from @Gemini or Call Recap */}
                      {Array.isArray(m.suggestedTasks) && m.suggestedTasks.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-indigo-200/70 space-y-1.5">
                          <div className="text-[11px] font-bold text-indigo-800">
                            งานที่แนะนำให้เพิ่มเข้าบอร์ด:
                          </div>
                          {m.suggestedTasks.map((st, idx) => {
                            const key = `msg_${m.id}_${idx}`;
                            const added = addedTaskKeys.has(key);
                            return (
                              <div
                                key={key}
                                className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-indigo-100"
                              >
                                <span className="text-[11px] font-semibold text-slate-800">
                                  {st.title}
                                </span>
                                <button
                                  type="button"
                                  disabled={added}
                                  onClick={() =>
                                    void createActionItem({
                                      title: st.title,
                                      description: st.description,
                                      assigneeName: st.assigneeName,
                                      priority: st.priority,
                                      sourceType: m.linkedCallId ? 'call' : 'chat',
                                      sourceId: m.linkedCallId || m.id,
                                      dedupeKey: key,
                                    })
                                  }
                                  className="px-2 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:bg-emerald-600 text-white text-[10px] font-bold shrink-0 cursor-pointer"
                                >
                                  {added ? 'เพิ่มแล้ว' : '+ เพิ่มงาน'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
            {isGeminiReplying && (
              <div className="text-xs text-indigo-600 font-semibold flex items-center gap-1.5 px-1">
                <RefreshCw size={12} className="animate-spin" />
                <span>Gemini Business AI กำลังวิเคราะห์ข้อมูลจริงและตอบกลับ...</span>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={handleSendChat}
            className="p-3 border-t border-slate-200 bg-white flex items-center gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="พิมพ์ข้อความคุยกับทีม หรือพิมพ์ @Gemini เพื่อเรียก AI วิเคราะห์..."
              className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={!chatInput.trim() || isSendingChat}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
            >
              <Send size={14} />
              <span>ส่ง</span>
            </button>
          </form>
        </section>

        {/* RIGHT (5 cols): Action Items Task Board */}
        <section className="lg:col-span-5 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col h-[560px]">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListTodo size={16} className="text-indigo-600" />
              <div>
                <h4 className="text-sm font-bold text-slate-900 tabular-nums">
                  บอร์ดติดตามงานทีม ({openTaskCount} ค้างอยู่)
                </h4>
                <p className="text-[11px] text-slate-500">
                  ซิงก์จากสรุปประชุม, @Gemini หรือสร้างเอง
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowNewTaskForm((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold cursor-pointer"
            >
              <Plus size={13} />
              <span>เพิ่มงาน</span>
            </button>
          </div>

          {/* Filter Strip */}
          <div className="px-3 py-2 border-b border-slate-200 flex items-center gap-1 bg-white">
            {[
              { id: 'all' as const, label: 'ทั้งหมด' },
              { id: 'todo' as const, label: 'รอดำเนินการ' },
              { id: 'in_progress' as const, label: 'กำลังทำ' },
              { id: 'done' as const, label: 'เสร็จแล้ว' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTaskFilter(tab.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  taskFilter === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Manual Add Task Form */}
          {showNewTaskForm && (
            <form
              onSubmit={handleCreateManualTask}
              className="p-3 border-b border-slate-200 bg-slate-50 space-y-2"
            >
              <input
                type="text"
                required
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="ชื่องานที่ต้องทำ..."
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:border-indigo-500"
              />
              <input
                type="text"
                value={newTaskDesc}
                onChange={(e) => setNewTaskDesc(e.target.value)}
                placeholder="รายละเอียดเพิ่มเติม (ไม่บังคับ)"
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:border-indigo-500"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  value={newTaskAssignee}
                  onChange={(e) => setNewTaskAssignee(e.target.value)}
                  placeholder="ผู้รับผิดชอบ"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                />
                <select
                  value={newTaskPriority}
                  onChange={(e) => setNewTaskPriority(e.target.value as any)}
                  className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                >
                  <option value="high">ด่วนมาก</option>
                  <option value="medium">ปกติ</option>
                  <option value="low">ไม่เร่งด่วน</option>
                </select>
                <input
                  type="date"
                  value={newTaskDue}
                  onChange={(e) => setNewTaskDue(e.target.value)}
                  className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                />
              </div>
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNewTaskForm(false)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold cursor-pointer"
                >
                  บันทึกงาน
                </button>
              </div>
            </form>
          )}

          {/* Task List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filteredTasks.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 text-xs p-6 text-center">
                <ListTodo size={24} className="mb-2 opacity-40" />
                <p>ยังไม่มีรายการงานในหมวดนี้</p>
              </div>
            ) : (
              filteredTasks.map((task) => {
                const isDone = task.status === 'done';
                const isInProgress = task.status === 'in_progress';
                return (
                  <div
                    key={task.id}
                    className="p-3.5 hover:bg-slate-50/70 transition-colors flex items-start gap-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => void handleCycleTaskStatus(task)}
                      className="mt-0.5 shrink-0 cursor-pointer"
                      title="กดเพื่อสลับสถานะ: รอดำเนินการ → กำลังทำ → เสร็จแล้ว"
                    >
                      {isDone ? (
                        <CheckCircle2 size={17} className="text-emerald-600" />
                      ) : isInProgress ? (
                        <Clock size={17} className="text-amber-600" />
                      ) : (
                        <Circle size={17} className="text-slate-400 hover:text-indigo-600" />
                      )}
                    </button>

                    <div className="flex-1 min-w-0">
                      <div
                        className={`text-xs font-bold leading-snug ${
                          isDone ? 'line-through text-slate-400' : 'text-slate-900'
                        }`}
                      >
                        {task.title}
                      </div>
                      {task.description && (
                        <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                          {task.description}
                        </p>
                      )}
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span
                          className={`font-bold ${
                            task.priority === 'high'
                              ? 'text-rose-600'
                              : task.priority === 'low'
                              ? 'text-slate-400'
                              : 'text-amber-700'
                          }`}
                        >
                          {task.priority === 'high'
                            ? 'ด่วนมาก'
                            : task.priority === 'low'
                            ? 'ต่ำ'
                            : 'ปกติ'}
                        </span>
                        <span>·</span>
                        <span>
                          {isDone ? 'เสร็จแล้ว' : isInProgress ? 'กำลังทำ' : 'รอดำเนินการ'}
                        </span>
                        {task.assigneeName && (
                          <>
                            <span>·</span>
                            <span className="font-semibold text-slate-700">
                              @{task.assigneeName}
                            </span>
                          </>
                        )}
                        {task.dueDate && (
                          <>
                            <span>·</span>
                            <span className="tabular-nums">กำหนด {task.dueDate}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDeleteTask(task.id)}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                      title="ลบงาน"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Past Admin Call Archive Modal */}
      {showCallArchive && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[84vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  ประวัติสรุปการประชุมทีมผู้บริหาร (AI Cross-Call Memory)
                </h3>
                <p className="text-xs text-slate-500">
                  บันทึกทั้งหมดถูกใช้เป็นความจำต่อเนื่องให้ @Gemini และ Gemini Live ในการประชุมครั้งถัดไป
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowCallArchive(false);
                  setSelectedArchiveCall(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {callHistory.length === 0 ? (
                <div className="text-center py-12 text-xs text-slate-400">
                  ยังไม่มีประวัติการประชุมที่บันทึกไว้
                </div>
              ) : selectedArchiveCall ? (
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={() => setSelectedArchiveCall(null)}
                    className="text-xs font-bold text-indigo-600 hover:underline cursor-pointer"
                  >
                    ← กลับไปรายการทั้งหมด
                  </button>
                  <div>
                    <h4 className="text-base font-black text-slate-900">
                      {selectedArchiveCall.title}
                    </h4>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {formatDateTimeShort(selectedArchiveCall.endedAt)} · ผู้เข้าร่วม:{' '}
                      {selectedArchiveCall.participants.join(', ')}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 leading-relaxed whitespace-pre-line">
                    {selectedArchiveCall.summary}
                  </div>
                  {selectedArchiveCall.decisions.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-slate-900">มติที่ประชุม</div>
                      <ul className="list-disc pl-5 text-xs text-slate-700 space-y-1">
                        {selectedArchiveCall.decisions.map((d, i) => (
                          <li key={i}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {selectedArchiveCall.keyMemos.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-slate-900">ข้อควรจำสำคัญ</div>
                      <ul className="list-disc pl-5 text-xs text-slate-700 space-y-1">
                        {selectedArchiveCall.keyMemos.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {selectedArchiveCall.transcript.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-slate-900">
                        บันทึกบทพูด ({selectedArchiveCall.transcript.length})
                      </div>
                      <div className="max-h-52 overflow-y-auto p-3 rounded-xl border border-slate-200 space-y-1.5 text-xs">
                        {selectedArchiveCall.transcript.map((tr) => (
                          <div key={tr.id}>
                            <strong
                              className={
                                tr.role === 'gemini' ? 'text-indigo-700' : 'text-slate-900'
                              }
                            >
                              {tr.speakerName}:
                            </strong>{' '}
                            <span className="text-slate-700">{tr.text}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                callHistory.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => setSelectedArchiveCall(rec)}
                    className="w-full text-left p-4 rounded-xl border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/30 transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900">{rec.title}</span>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {formatDateTimeShort(rec.endedAt)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 line-clamp-2">{rec.summary}</p>
                    <div className="text-[11px] text-slate-400">
                      ผู้เข้าร่วม: {rec.participants.join(', ')} · ข้อควรจำ {rec.keyMemos.length} ข้อ
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
