import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  CheckCircle2,
  Clock,
  Copy,
  Crosshair,
  Flame,
  Gamepad2,
  Headphones,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  LogIn,
  LogOut,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Send,
  Trophy,
  Users,
  Volume2,
  XCircle,
  Zap,
} from 'lucide-react';
import { auth, db } from '../../firebase';
import { allCNVocab, allENVocab, type VocabWord } from '../../data/vocabData';
import { getFirebaseAuthHeaders, getFirebaseIdToken, openLoginModal } from '../../services/authHeaders';
import { playLocalFallbackTTS, playTranslatorTTS } from '../../utils/audio';
import { soundFx } from '../../utils/soundEffects';
import SaveToWordbookButton from '../wordbook/SaveToWordbookButton';
import {
  awardCommunityXp,
  canTranslateToThai,
  ensureCommunityProfile,
  getCommunityDisplayName,
  getCurrentWeekKey,
  getLeagueTier,
  getSafePhotoUrl,
  translateCommunityTextFreeToThai,
  type CommunityProfileDoc,
} from '../community/communityTypes';

export type VocabArenaGameType =
  | 'vocab_duel'
  | 'listening_blitz'
  | 'word_scramble_race'
  | 'typing_cannon';

interface VocabMultiplayerArenaProps {
  activeLang: 'EN' | 'CN' | 'TH';
  initialRoomCode?: string | null;
  onConsumedInitialRoom?: () => void;
}

interface ArenaMember {
  peerId: string;
  uid: string;
  name: string;
  photoURL?: string;
  isHost: boolean;
  isMuted: boolean;
  score: number;
  streak: number;
  correctCount: number;
  answeredCurrentRound?: boolean;
}

interface ArenaChatEntry {
  id: string;
  senderUid: string;
  senderName: string;
  senderKind: 'user' | 'ai_teacher' | 'ai_director' | 'system';
  text: string;
  timestamp: number;
}

interface ArenaReviewWord {
  id: string;
  word: string;
  reading?: string;
  meaningTh: string;
  correctAnswer: string;
  prompt: string;
}

interface ArenaRoomState {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  isPublic: boolean;
  hostUid: string;
  hostName: string;
  members: ArenaMember[];
  messages: ArenaChatEntry[];
  arena: {
    gameType: VocabArenaGameType;
    subLevel: string;
    status: 'lobby' | 'playing' | 'finished';
    roundIndex: number;
    totalRounds: number;
    roundStartedAt: number;
    roundDurationSec: number;
    answeredCount: number;
    currentQuestion: {
      id: string;
      prompt: string;
      spokenText?: string;
      reading?: string;
      options?: string[];
      scrambledWords?: string[];
      hintText?: string;
    } | null;
    reviewWords?: ArenaReviewWord[];
  };
}

interface PublicArenaRoomSummary {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  hostName: string;
  memberCount: number;
  gameType: VocabArenaGameType;
  subLevel?: string;
  arenaStatus?: 'lobby' | 'playing' | 'finished';
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const GAME_MODE_META: Array<{
  id: VocabArenaGameType;
  label: string;
  shortTh: string;
  descTh: string;
  icon: React.ComponentType<{ className?: string }>;
  accentClass: string;
}> = [
  {
    id: 'vocab_duel',
    label: 'Vocab Speed Duel',
    shortTh: 'ดวลเลือกคำแปลไว',
    descTh: 'แข่งตอบความหมายคำศัพท์ 4 ตัวเลือก ชิงโบนัสความเร็วและคอมโบสตรีค',
    icon: Zap,
    accentClass: 'text-amber-400',
  },
  {
    id: 'listening_blitz',
    label: 'Listening Blitz',
    shortTh: 'ฟังเสียงทายคำไว',
    descTh: 'ฟังเสียงอ่านเจ้าของภาษาแล้วแข่งกดเลือกคำแปลให้ทันเวลา',
    icon: Headphones,
    accentClass: 'text-purple-400',
  },
  {
    id: 'word_scramble_race',
    label: 'Word Scramble Race',
    shortTh: 'แข่งเรียงตัวอักษร',
    descTh: 'คลิกเรียงตัวอักษรที่สลับตำแหน่งให้เป็นคำศัพท์ที่ถูกต้องก่อนเพื่อน',
    icon: KeyRound,
    accentClass: 'text-emerald-400',
  },
  {
    id: 'typing_cannon',
    label: 'Laser Typing Blitz',
    shortTh: 'แข่งพิมพ์คำศัพท์ไว',
    descTh: 'ดูคำแปลไทยแล้วพิมพ์สะกดคำศัพท์ยิงเป้าหมายให้เร็วที่สุด',
    icon: Crosshair,
    accentClass: 'text-cyan-400',
  },
];

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildQuestionsFromVocabDeck(params: {
  lang: 'EN' | 'CN';
  subLevel: string;
  gameType: VocabArenaGameType;
  roundCount: number;
}) {
  const rawPool: VocabWord[] = params.lang === 'CN' ? allCNVocab : allENVocab;
  const filtered =
    params.subLevel === 'ALL'
      ? rawPool
      : rawPool.filter((w) => w.level.toUpperCase() === params.subLevel.toUpperCase());

  const usablePool = (filtered.length >= 8 ? filtered : rawPool).filter(
    (w) => w.word && w.word.trim().length > 0 && w.translations && w.translations[0]?.trim()
  );

  // For Word Scramble, prefer words with at least 2 characters (and <= 14 chars so tiles feel crisp)
  const modePool =
    params.gameType === 'word_scramble_race'
      ? usablePool.filter((w) => {
          const cleanLen = w.word.replace(/\s+/g, '').length;
          return cleanLen >= 2 && cleanLen <= 14;
        })
      : usablePool;

  const selected = shuffleArray(modePool.length >= 6 ? modePool : usablePool).slice(
    0,
    Math.max(5, Math.min(15, params.roundCount))
  );

  const allMeanings = Array.from(
    new Set(usablePool.map((w) => w.translations[0]?.trim()).filter(Boolean))
  );

  return selected.map((wordObj, idx) => {
    const meaning = wordObj.translations[0].trim();
    const reading = wordObj.pinyin || wordObj.phonetic || undefined;
    const distractors = shuffleArray(allMeanings.filter((m) => m !== meaning)).slice(0, 3);
    const options = shuffleArray([meaning, ...distractors]);

    if (params.gameType === 'listening_blitz') {
      return {
        id: `lb_${Date.now()}_${idx}`,
        prompt: `ฟังเสียงอ่านคำศัพท์ภาษา${params.lang === 'CN' ? 'จีน' : 'อังกฤษ'} แล้วเลือกคำแปลภาษาไทยที่ถูกต้อง`,
        spokenText: wordObj.word,
        reading,
        options,
        correctAnswer: meaning,
        explanationTh: `${wordObj.word}${reading ? ` (${reading})` : ''} = ${meaning}`,
        targetWord: wordObj.word,
        meaningTh: meaning,
      };
    }

    if (params.gameType === 'word_scramble_race') {
      const chars = Array.from(wordObj.word.replace(/\s+/g, ''));
      let scrambled = shuffleArray(chars);
      if (chars.length > 1 && scrambled.join('') === chars.join('')) {
        scrambled = [...chars.slice(1), chars[0]];
      }
      return {
        id: `ws_${Date.now()}_${idx}`,
        prompt: `เรียงอักษรให้เป็นคำศัพท์ที่แปลว่า “${meaning}”`,
        spokenText: wordObj.word,
        reading,
        scrambledWords: scrambled,
        correctAnswer: wordObj.word,
        explanationTh: `${wordObj.word}${reading ? ` (${reading})` : ''} = ${meaning}`,
        targetWord: wordObj.word,
        meaningTh: meaning,
        hintText: reading ? `คำอ่าน: ${reading}` : `${chars.length} ตัวอักษร`,
      };
    }

    if (params.gameType === 'typing_cannon') {
      const firstChar = Array.from(wordObj.word)[0] || '';
      const charCount = Array.from(wordObj.word.replace(/\s+/g, '')).length;
      return {
        id: `tc_${Date.now()}_${idx}`,
        prompt: `พิมพ์คำศัพท์ภาษา${params.lang === 'CN' ? 'จีน' : 'อังกฤษ'}ที่แปลว่า “${meaning}”`,
        spokenText: wordObj.word,
        reading,
        correctAnswer: wordObj.word,
        explanationTh: `${wordObj.word}${reading ? ` (${reading})` : ''} = ${meaning}`,
        targetWord: wordObj.word,
        meaningTh: meaning,
        hintText:
          params.lang === 'CN'
            ? `คำใบ้: ${reading ? `${reading} · ` : ''}${charCount} ตัวอักษร`
            : `คำใบ้: ขึ้นต้นด้วย "${firstChar.toUpperCase()}" (${charCount} ตัวอักษร)`,
      };
    }

    // Default: vocab_duel
    return {
      id: `vd_${Date.now()}_${idx}`,
      prompt: `คำว่า “${wordObj.word}” แปลว่าอะไร?`,
      spokenText: wordObj.word,
      reading,
      options,
      correctAnswer: meaning,
      explanationTh: `${wordObj.word}${reading ? ` (${reading})` : ''} = ${meaning}`,
      targetWord: wordObj.word,
      meaningTh: meaning,
    };
  });
}

const RemotePeerAudio: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream;
    }
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
};

export const VocabMultiplayerArena: React.FC<VocabMultiplayerArenaProps> = ({
  activeLang,
  initialRoomCode,
  onConsumedInitialRoom,
}) => {
  const normalizedLang: 'EN' | 'CN' = activeLang === 'CN' ? 'CN' : 'EN';
  const [currentUser, setCurrentUser] = useState<User | null>(() => auth.currentUser);
  const [myProfile, setMyProfile] = useState<CommunityProfileDoc | null>(null);

  // Lobby creation settings
  const [arenaLang, setArenaLang] = useState<'EN' | 'CN'>(normalizedLang);
  const [selectedGameType, setSelectedGameType] = useState<VocabArenaGameType>('vocab_duel');
  const [selectedLevel, setSelectedLevel] = useState<string>(normalizedLang === 'CN' ? 'HSK1' : 'A1');
  const [roundCount, setRoundCount] = useState<number>(10);
  const [roundDurationSec, setRoundDurationSec] = useState<number>(18);
  const [isPublicRoom, setIsPublicRoom] = useState<boolean>(true);
  const [customTitle, setCustomTitle] = useState<string>('');
  const [joinCode, setJoinCode] = useState<string>('');

  // Public rooms & weekly leaderboard
  const [publicRooms, setPublicRooms] = useState<PublicArenaRoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState<boolean>(false);
  const [leaderboard, setLeaderboard] = useState<CommunityProfileDoc[]>([]);

  // Active WebSocket room state
  const [connecting, setConnecting] = useState<boolean>(false);
  const [arenaRoom, setArenaRoom] = useState<ArenaRoomState | null>(null);
  const [myPeerId, setMyPeerId] = useState<string>('');
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Round gameplay state
  const [hasAnsweredRound, setHasAnsweredRound] = useState<boolean>(false);
  const [roundFeedback, setRoundFeedback] = useState<{
    isCorrect: boolean;
    timedOut?: boolean;
    earned: number;
    streak?: number;
    correctAnswer: string;
    explanationTh: string;
  } | null>(null);
  const [timeLeftSec, setTimeLeftSec] = useState<number>(18);
  const [assembledIndices, setAssembledIndices] = useState<number[]>([]);
  const [typingInput, setTypingInput] = useState<string>('');

  // Room Chat (Round 1 Thai-only translate rule)
  const [chatInput, setChatInput] = useState<string>('');
  const [chatTranslations, setChatTranslations] = useState<
    Record<string, { translatedTh: string; loading?: boolean }>
  >({});

  // Optional WebRTC Voice Chat
  const [voiceActive, setVoiceActive] = useState<boolean>(false);
  const [micMuted, setMicMuted] = useState<boolean>(false);
  const [remoteAudioStreams, setRemoteAudioStreams] = useState<Record<string, MediaStream>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const awardedFinishRef = useRef<string>('');
  const autoJoinedRef = useRef<string>('');
  const myPeerIdRef = useRef<string>('');
  const lastSpokenQuestionIdRef = useRef<string>('');

  const weekKey = getCurrentWeekKey();

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  };

  // Sync Firebase auth user
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setCurrentUser(u));
    return () => unsub();
  }, []);

  // Load privacy-safe community profile
  useEffect(() => {
    if (!currentUser?.uid) {
      setMyProfile(null);
      return;
    }
    void ensureCommunityProfile(currentUser, normalizedLang);
    const unsub = onSnapshot(
      doc(db, 'community_profiles', currentUser.uid),
      (snap) => {
        if (snap.exists()) setMyProfile(snap.data() as CommunityProfileDoc);
      },
      () => {}
    );
    return () => unsub();
  }, [currentUser, normalizedLang]);

  // Keep lobby language synced when user changes app language outside a match
  useEffect(() => {
    if (!arenaRoom) {
      setArenaLang(normalizedLang);
      setSelectedLevel(normalizedLang === 'CN' ? 'HSK1' : 'A1');
    }
  }, [normalizedLang, arenaRoom]);

  const levelOptions = useMemo(
    () =>
      arenaLang === 'CN'
        ? ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'HSK7-9', 'ALL']
        : ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'ALL'],
    [arenaLang]
  );

  const fetchPublicArenas = useCallback(async () => {
    if (!currentUser) return;
    setLoadingRooms(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/community/rooms', { headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.rooms)) {
        setPublicRooms(data.rooms.filter((r: any) => r.mode === 'game_arena'));
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingRooms(false);
    }
  }, [currentUser]);

  useEffect(() => {
    void fetchPublicArenas();
  }, [fetchPublicArenas]);

  // Weekly League Leaderboard (bounded limit 15)
  useEffect(() => {
    if (!currentUser) {
      setLeaderboard([]);
      return;
    }
    const q = query(collection(db, 'community_profiles'), orderBy('weeklyXp', 'desc'), limit(15));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityProfileDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityProfileDoc));
        setLeaderboard(list);
      },
      () => {}
    );
    return () => unsub();
  }, [currentUser]);

  const stopVoiceMesh = useCallback(() => {
    peerConnectionsRef.current.forEach((pc) => {
      try {
        pc.close();
      } catch {}
    });
    peerConnectionsRef.current.clear();
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setRemoteAudioStreams({});
    setVoiceActive(false);
    setMicMuted(false);
  }, []);

  const leaveRoom = useCallback(() => {
    stopVoiceMesh();
    try {
      wsRef.current?.close();
    } catch {}
    wsRef.current = null;
    setArenaRoom(null);
    setMyPeerId('');
    myPeerIdRef.current = '';
    setHasAnsweredRound(false);
    setRoundFeedback(null);
    setAssembledIndices([]);
    setTypingInput('');
    void fetchPublicArenas();
  }, [stopVoiceMesh, fetchPublicArenas]);

  useEffect(() => {
    return () => {
      stopVoiceMesh();
      try {
        wsRef.current?.close();
      } catch {}
    };
  }, [stopVoiceMesh]);

  // WebRTC Audio Peer Helper
  const getOrCreatePeerConnection = useCallback((targetPeerId: string): RTCPeerConnection => {
    const existing = peerConnectionsRef.current.get(targetPeerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection(RTC_CONFIG);

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        pc.addTrack(track, localStreamRef.current!);
      });
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'webrtc_ice',
            targetPeerId,
            payload: e.candidate,
          })
        );
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (!stream) return;
      setRemoteAudioStreams((prev) => ({ ...prev, [targetPeerId]: stream }));
    };

    peerConnectionsRef.current.set(targetPeerId, pc);
    return pc;
  }, []);

  const toggleVoiceChat = async () => {
    if (voiceActive) {
      stopVoiceMesh();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'media_state', isMuted: true, isVideoOn: false }));
      }
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStreamRef.current = stream;
      setVoiceActive(true);
      setMicMuted(false);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'media_state', isMuted: false, isVideoOn: false }));
      }
      // Initiate offers to all existing peers in the room
      const others = (arenaRoom?.members || []).filter((m) => m.peerId !== myPeerIdRef.current);
      for (const peer of others) {
        const pc = getOrCreatePeerConnection(peer.peerId);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsRef.current?.send(
          JSON.stringify({
            type: 'webrtc_offer',
            targetPeerId: peer.peerId,
            payload: offer,
          })
        );
      }
      showToast('เปิดไมค์คุยกับเพื่อนในห้องแล้ว!');
    } catch {
      showToast('ไม่สามารถเปิดไมโครโฟนได้ กรุณาอนุญาตสิทธิ์ไมโครโฟนในเบราว์เซอร์');
    }
  };

  const toggleMuteMic = () => {
    if (!localStreamRef.current) return;
    const nextMuted = !micMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'media_state', isMuted: nextMuted, isVideoOn: false }));
    }
  };

  const connectArena = useCallback(
    async (opts: { roomCode?: string; createRoom?: Record<string, any> }) => {
      if (!currentUser) {
        openLoginModal();
        return;
      }
      stopVoiceMesh();
      try {
        wsRef.current?.close();
      } catch {}
      setConnecting(true);
      setArenaError(null);

      try {
        const idToken = await getFirebaseIdToken();
        if (!idToken) throw new Error('กรุณาเข้าสู่ระบบก่อนเล่นเกมกับเพื่อนครับ');

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/ws/community-room`);
        wsRef.current = ws;

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'auth',
              idToken,
              displayName: getCommunityDisplayName(myProfile, currentUser),
              photoURL: getSafePhotoUrl(currentUser.photoURL),
              ...opts,
            })
          );
        };

        ws.onmessage = async (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'error') {
              setArenaError(data.message || 'เกิดข้อผิดพลาดในห้องประลอง');
              setConnecting(false);
              return;
            }
            if (data.type === 'joined') {
              setMyPeerId(data.peerId);
              myPeerIdRef.current = data.peerId;
              setConnecting(false);
              return;
            }
            if (data.type === 'room_state' && data.state) {
              setArenaRoom(data.state as ArenaRoomState);
              return;
            }
            if (data.type === 'chat_appended' && data.entry) {
              setArenaRoom((prev) =>
                prev ? { ...prev, messages: [...prev.messages, data.entry].slice(-80) } : prev
              );
              return;
            }
            if (data.type === 'arena_answer_result') {
              const isCorrect = Boolean(data.isCorrect);
              if (isCorrect) soundFx.playCorrect('MATCH');
              else soundFx.playWrong('MATCH');
              setRoundFeedback({
                isCorrect,
                timedOut: Boolean(data.timedOut),
                earned: Number(data.earned || 0),
                streak: typeof data.streak === 'number' ? data.streak : undefined,
                correctAnswer: String(data.correctAnswer || ''),
                explanationTh: String(data.explanationTh || ''),
              });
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
              setRemoteAudioStreams((prev) => {
                const next = { ...prev };
                delete next[data.peerId];
                return next;
              });
              return;
            }
            if (data.type === 'webrtc_offer' && data.fromPeerId && data.payload) {
              const pc = getOrCreatePeerConnection(data.fromPeerId);
              await pc.setRemoteDescription(new RTCSessionDescription(data.payload));
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              ws.send(
                JSON.stringify({
                  type: 'webrtc_answer',
                  targetPeerId: data.fromPeerId,
                  payload: answer,
                })
              );
              return;
            }
            if (data.type === 'webrtc_answer' && data.fromPeerId && data.payload) {
              const pc = peerConnectionsRef.current.get(data.fromPeerId);
              if (pc) {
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
          } catch {}
        };

        ws.onclose = () => {
          setConnecting(false);
        };
      } catch (err: any) {
        setArenaError(err?.message || 'ไม่สามารถเชื่อมต่อห้องเกมได้');
        setConnecting(false);
      }
    },
    [currentUser, myProfile, stopVoiceMesh, getOrCreatePeerConnection]
  );

  // Auto-join deep-linked room (?tab=vocab_games&gameRoom=CODE)
  useEffect(() => {
    if (!initialRoomCode || !currentUser) return;
    if (autoJoinedRef.current === initialRoomCode) return;
    autoJoinedRef.current = initialRoomCode;
    void connectArena({ roomCode: initialRoomCode });
    onConsumedInitialRoom?.();
  }, [initialRoomCode, currentUser, connectArena, onConsumedInitialRoom]);

  // Reset per-round local state + auto-play audio for Listening Blitz
  useEffect(() => {
    setHasAnsweredRound(false);
    setRoundFeedback(null);
    setAssembledIndices([]);
    setTypingInput('');

    const q = arenaRoom?.arena.currentQuestion;
    if (
      arenaRoom?.arena.status === 'playing' &&
      arenaRoom.arena.gameType === 'listening_blitz' &&
      q?.spokenText &&
      lastSpokenQuestionIdRef.current !== q.id
    ) {
      lastSpokenQuestionIdRef.current = q.id;
      void playTranslatorTTS(q.spokenText, arenaRoom.lang).catch(() =>
        playLocalFallbackTTS(q.spokenText!, arenaRoom.lang)
      );
    }
  }, [
    arenaRoom?.arena.roundIndex,
    arenaRoom?.arena.status,
    arenaRoom?.arena.gameType,
    arenaRoom?.arena.currentQuestion?.id,
    arenaRoom?.arena.currentQuestion?.spokenText,
    arenaRoom?.lang,
  ]);

  // Live synced countdown timer
  useEffect(() => {
    if (!arenaRoom || arenaRoom.arena.status !== 'playing' || !arenaRoom.arena.roundStartedAt) {
      return;
    }
    const duration = arenaRoom.arena.roundDurationSec || 18;
    const tick = () => {
      const elapsed = (Date.now() - arenaRoom.arena.roundStartedAt) / 1000;
      setTimeLeftSec(Math.max(0, Math.ceil(duration - elapsed)));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [arenaRoom?.arena.status, arenaRoom?.arena.roundStartedAt, arenaRoom?.arena.roundDurationSec]);

  // Award Weekly Community XP once per match finish
  useEffect(() => {
    if (!arenaRoom || arenaRoom.arena.status !== 'finished' || !currentUser) return;
    const finishKey = `${arenaRoom.code}_${arenaRoom.arena.totalRounds}_${arenaRoom.arena.roundStartedAt}`;
    if (awardedFinishRef.current === finishKey) return;
    awardedFinishRef.current = finishKey;
    const me = arenaRoom.members.find((m) => m.peerId === myPeerId);
    const earnedXp = Math.max(30, Math.min(450, Math.round((me?.score || 0) / 3)));
    soundFx.playVictory();
    void awardCommunityXp(currentUser, { xp: earnedXp });
    showToast(`จบเกมแล้ว! คุณได้รับ +${earnedXp} Weekly XP เข้าสู่อันดับลีก`);
  }, [arenaRoom, myPeerId, currentUser]);

  const handleCreateRoom = () => {
    const modeInfo = GAME_MODE_META.find((m) => m.id === selectedGameType);
    const title =
      customTitle.trim() || `${modeInfo?.shortTh || 'ดวลคำศัพท์'} · ${selectedLevel} (${arenaLang})`;
    const customQuestions = buildQuestionsFromVocabDeck({
      lang: arenaLang,
      subLevel: selectedLevel,
      gameType: selectedGameType,
      roundCount,
    });
    void connectArena({
      createRoom: {
        mode: 'game_arena',
        lang: arenaLang,
        gameType: selectedGameType,
        subLevel: selectedLevel,
        roundDurationSec,
        title,
        isPublic: isPublicRoom,
        customQuestions,
      },
    });
  };

  const handleHostStartOrRestart = () => {
    if (!arenaRoom || wsRef.current?.readyState !== WebSocket.OPEN) return;
    awardedFinishRef.current = '';
    const freshQuestions = buildQuestionsFromVocabDeck({
      lang: arenaRoom.lang,
      subLevel: arenaRoom.arena.subLevel || selectedLevel,
      gameType: arenaRoom.arena.gameType,
      roundCount,
    });
    wsRef.current.send(
      JSON.stringify({
        type: 'arena_start',
        gameType: arenaRoom.arena.gameType,
        subLevel: arenaRoom.arena.subLevel || selectedLevel,
        roundDurationSec,
        customQuestions: freshQuestions,
      })
    );
  };

  const submitAnswer = (answer: string) => {
    const clean = answer.trim();
    if (!clean || hasAnsweredRound || wsRef.current?.readyState !== WebSocket.OPEN) return;
    setHasAnsweredRound(true);
    wsRef.current.send(
      JSON.stringify({
        type: 'arena_submit_answer',
        answer: clean,
      })
    );
  };

  const handleSendRoomChat = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = chatInput.trim();
    if (!clean || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'chat_message', text: clean }));
    setChatInput('');
  };

  const handleTranslateChatToThai = async (entry: ArenaChatEntry) => {
    if (!canTranslateToThai(entry.text)) return;
    if (chatTranslations[entry.id]?.loading || chatTranslations[entry.id]?.translatedTh) return;
    setChatTranslations((prev) => ({ ...prev, [entry.id]: { translatedTh: '', loading: true } }));
    try {
      const translatedTh = await translateCommunityTextFreeToThai(entry.text);
      setChatTranslations((prev) => ({
        ...prev,
        [entry.id]: { translatedTh: translatedTh || 'ไม่สามารถแปลได้', loading: false },
      }));
    } catch {
      setChatTranslations((prev) => ({
        ...prev,
        [entry.id]: { translatedTh: 'แปลข้อความไม่สำเร็จชั่วคราว', loading: false },
      }));
    }
  };

  const copyInviteLink = () => {
    if (!arenaRoom) return;
    const url = `${window.location.origin}${window.location.pathname}?tab=vocab_games&gameRoom=${arenaRoom.code}`;
    void navigator.clipboard?.writeText(url);
    showToast(`คัดลอกลิงก์ชวนเพื่อน (รหัส ${arenaRoom.code}) แล้ว!`);
  };

  const isHost = Boolean(arenaRoom && arenaRoom.members.find((m) => m.peerId === myPeerId)?.isHost);
  const sortedMembers = useMemo(
    () => [...(arenaRoom?.members || [])].sort((a, b) => b.score - a.score || b.correctCount - a.correctCount),
    [arenaRoom?.members]
  );

  if (!currentUser) {
    return (
      <div className="py-12 px-4 text-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/20 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto">
          <Users size={30} />
        </div>
        <div className="space-y-1 max-w-md mx-auto">
          <h2 className="text-xl font-black text-white">เล่นเกมคำศัพท์กับเพื่อนแบบเรียลไทม์</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            เข้าสู่ระบบด้วยบัญชี Google เพื่อสร้างห้องประลอง 1v1 หรือปาร์ตี้ 2–8 คน
            ดึงคำศัพท์จริงจากคลัง CEFR / HSK มาแข่งกันสดๆ พร้อมสะสมคะแนนขึ้นตารางลีกประจำสัปดาห์
          </p>
        </div>
        <button
          type="button"
          onClick={() => openLoginModal()}
          className="inline-flex items-center gap-2 rounded-2xl bg-amber-500 hover:bg-amber-400 px-6 py-3 text-sm font-black text-slate-950 transition-all shadow-lg"
        >
          <LogIn size={17} />
          เข้าสู่ระบบเพื่อเริ่มเล่นกับเพื่อน
        </button>
      </div>
    );
  }

  return (
    <div className="py-6 space-y-5">
      {/* Hidden Remote Peer Audio Streams */}
      {Object.entries(remoteAudioStreams).map(([peerId, stream]) => (
        <RemotePeerAudio key={peerId} stream={stream} />
      ))}

      {toast && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-bold text-emerald-200 flex items-center gap-2">
          <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {arenaError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-200 flex items-center gap-2">
          <XCircle size={15} className="text-rose-400 shrink-0" />
          <span>{arenaError}</span>
        </div>
      )}

      {!arenaRoom ? (
        /* ==================== LOBBY SCREEN ==================== */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left 8 cols: Create & Join Multiplayer Vocab Room */}
          <div className="lg:col-span-8 space-y-5">
            <div className="rounded-3xl border border-slate-800 bg-slate-800/60 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
                    <Gamepad2 className="w-5 h-5 text-amber-400" />
                    สร้างห้องประลองคำศัพท์ (1v1 หรือปาร์ตี้ 2–8 คน)
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    สุ่มคำศัพท์จริงจากคลัง {arenaLang === 'CN' ? 'HSK 1–9' : 'CEFR A1–C2'} เซิร์ฟเวอร์จับเวลาและนับคะแนนพร้อมกันทุกคน
                  </p>
                </div>
                <span className="text-[11px] font-bold text-slate-300 bg-slate-900/80 border border-slate-700 px-3 py-1 rounded-xl">
                  ชื่อของคุณ: {getCommunityDisplayName(myProfile, currentUser)}
                </span>
              </div>

              {/* 4 Multiplayer Modes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {GAME_MODE_META.map(({ id, label, shortTh, descTh, icon: Icon, accentClass }) => {
                  const selected = selectedGameType === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSelectedGameType(id)}
                      className={`text-left rounded-2xl border p-3.5 transition-all ${
                        selected
                          ? 'border-amber-400 bg-amber-500/15 shadow-md shadow-amber-500/10'
                          : 'border-slate-700/80 bg-slate-900/60 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Icon className={`w-4 h-4 ${accentClass}`} />
                        <span className="text-xs font-black text-white">{label}</span>
                        <span className="text-[11px] text-amber-300 font-semibold">· {shortTh}</span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{descTh}</p>
                    </button>
                  );
                })}
              </div>

              {/* Deck & Match Settings */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <label className="space-y-1 text-[11px] font-bold text-slate-400">
                  <span>ภาษา</span>
                  <select
                    value={arenaLang}
                    onChange={(e) => {
                      const next = e.target.value as 'EN' | 'CN';
                      setArenaLang(next);
                      setSelectedLevel(next === 'CN' ? 'HSK1' : 'A1');
                    }}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white"
                  >
                    <option value="EN">อังกฤษ (EN)</option>
                    <option value="CN">จีน (CN)</option>
                  </select>
                </label>

                <label className="space-y-1 text-[11px] font-bold text-slate-400">
                  <span>ระดับคำศัพท์</span>
                  <select
                    value={selectedLevel}
                    onChange={(e) => setSelectedLevel(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white"
                  >
                    {levelOptions.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl === 'ALL' ? 'ทุกระดับ (ALL)' : lvl}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-[11px] font-bold text-slate-400">
                  <span>จำนวนข้อ</span>
                  <select
                    value={roundCount}
                    onChange={(e) => setRoundCount(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white tabular-nums"
                  >
                    <option value={5}>5 ข้อ (ไว)</option>
                    <option value={10}>10 ข้อ (มาตรฐาน)</option>
                    <option value={15}>15 ข้อ (มาราธอน)</option>
                  </select>
                </label>

                <label className="space-y-1 text-[11px] font-bold text-slate-400">
                  <span>เวลาต่อข้อ</span>
                  <select
                    value={roundDurationSec}
                    onChange={(e) => setRoundDurationSec(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-white tabular-nums"
                  >
                    <option value={12}>12 วินาที (โหด)</option>
                    <option value={18}>18 วินาที (กำลังดี)</option>
                    <option value={25}>25 วินาที (ชิลๆ)</option>
                  </select>
                </label>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  maxLength={80}
                  placeholder="ชื่อห้อง (ไม่บังคับ เช่น ดวลศัพท์ B1 แก๊งมอปลาย)"
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={isPublicRoom}
                    onChange={(e) => setIsPublicRoom(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-amber-500"
                  />
                  <span>ห้องสาธารณะ</span>
                </label>
                <button
                  type="button"
                  disabled={connecting}
                  onClick={handleCreateRoom}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-5 py-2.5 text-xs font-black text-slate-950 transition-all disabled:opacity-50 whitespace-nowrap shadow-md"
                >
                  {connecting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" />}
                  สร้างห้องแข่งขัน
                </button>
              </div>
            </div>

            {/* Join by Code & Active Public Rooms */}
            <div className="rounded-3xl border border-slate-800 bg-slate-800/50 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <Users size={16} className="text-amber-400" />
                  เข้าร่วมห้องเพื่อน หรือเลือกห้องสาธารณะ
                </h3>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="รหัสห้อง 6 หลัก"
                    maxLength={8}
                    className="w-36 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-black uppercase tracking-wider text-white placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    disabled={connecting || joinCode.trim().length < 4}
                    onClick={() => void connectArena({ roomCode: joinCode.trim() })}
                    className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 whitespace-nowrap"
                  >
                    เข้าห้อง
                  </button>
                  <button
                    type="button"
                    onClick={() => void fetchPublicArenas()}
                    className="p-2 rounded-xl border border-slate-700 bg-slate-900 text-slate-300 hover:text-amber-400"
                    title="รีเฟรชรายการห้อง"
                  >
                    <RefreshCw size={14} className={loadingRooms ? 'animate-spin' : ''} />
                  </button>
                </div>
              </div>

              {publicRooms.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-700 py-8 px-4 text-center text-xs text-slate-400">
                  ยังไม่มีห้องประลองสาธารณะที่เปิดอยู่ตอนนี้ — กดปุ่ม <strong className="text-amber-300">สร้างห้องแข่งขัน</strong> ด้านบนแล้วแชร์รหัสให้เพื่อนจอยได้เลย!
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {publicRooms.map((r) => (
                    <div
                      key={r.code}
                      className="rounded-2xl border border-slate-700/80 bg-slate-900/70 p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-bold text-white truncate">{r.title}</div>
                        <div className="text-[11px] text-slate-400 tabular-nums">
                          รหัส <span className="text-amber-400 font-bold">{r.code}</span> · {r.lang}{' '}
                          {r.subLevel ? `· ${r.subLevel}` : ''} · {r.memberCount} ผู้เล่น
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          Host: {r.hostName} · {r.arenaStatus === 'playing' ? 'กำลังแข่งขัน' : 'รอผู้เล่น'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() => void connectArena({ roomCode: r.code })}
                        className="rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 py-2 text-xs font-black text-slate-950 shrink-0"
                      >
                        จอยเลย
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right 4 cols: Weekly League Leaderboard */}
          <div className="lg:col-span-4 rounded-3xl border border-slate-800 bg-slate-800/60 p-5 space-y-3 h-fit">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <Trophy size={16} className="text-amber-400" />
                อันดับลีกประจำสัปดาห์
              </h3>
              <span className="text-[11px] font-mono text-slate-400">{weekKey}</span>
            </div>

            <div className="divide-y divide-slate-800">
              {leaderboard.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  ยังไม่มีคะแนนลีกสัปดาห์นี้ มาเริ่มแข่งเก็บ XP คนแรกเลย!
                </div>
              ) : (
                leaderboard.slice(0, 12).map((p, idx) => {
                  const tier = getLeagueTier(p.weeklyXp || 0);
                  const isMe = p.uid === currentUser.uid;
                  return (
                    <div
                      key={p.uid}
                      className={`py-2.5 flex items-center justify-between gap-2 ${
                        isMe ? 'bg-amber-500/15 -mx-2 px-2 rounded-xl border border-amber-500/30' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-6 text-xs font-black tabular-nums ${
                            idx === 0
                              ? 'text-amber-400'
                              : idx === 1
                              ? 'text-slate-300'
                              : idx === 2
                              ? 'text-orange-400'
                              : 'text-slate-500'
                          }`}
                        >
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {p.displayName} {isMe ? '(คุณ)' : ''}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {tier.name} · {p.targetLang}
                          </div>
                        </div>
                      </div>
                      <span className="text-xs font-black text-amber-300 tabular-nums shrink-0">
                        {(p.weeklyXp || 0).toLocaleString()} XP
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ==================== LIVE ARENA ROOM ==================== */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Main Stage (8 cols) */}
          <div className="lg:col-span-8 space-y-4">
            {/* Room Top Bar */}
            <div className="rounded-3xl border border-slate-800 bg-slate-800/70 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-black text-white truncate">{arenaRoom.title}</h2>
                  <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-mono font-black">
                    รหัส {arenaRoom.code}
                  </span>
                  <span className="text-[11px] font-bold text-slate-400">
                    {arenaRoom.lang} · {arenaRoom.arena.subLevel}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(arenaRoom.code);
                      showToast(`คัดลอกรหัสห้อง ${arenaRoom.code} แล้ว!`);
                    }}
                    className="inline-flex items-center gap-1 text-amber-300 hover:underline font-bold"
                  >
                    <Copy size={12} /> คัดลอกรหัส
                  </button>
                  <button
                    type="button"
                    onClick={copyInviteLink}
                    className="inline-flex items-center gap-1 text-cyan-300 hover:underline font-bold"
                  >
                    <Link2 size={12} /> คัดลอกลิงก์ชวนเพื่อน
                  </button>
                  <span className="tabular-nums">ผู้เล่น {arenaRoom.members.length} คน</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void toggleVoiceChat()}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-colors ${
                    voiceActive
                      ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                      : 'bg-slate-900 border border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <Mic size={14} />
                  {voiceActive ? 'กำลังคุยเสียง' : 'เปิดเสียงคุย'}
                </button>
                {voiceActive && (
                  <button
                    type="button"
                    onClick={toggleMuteMic}
                    className="p-2 rounded-xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                    title={micMuted ? 'เปิดไมค์' : 'ปิดไมค์ชั่วคราว'}
                  >
                    {micMuted ? <MicOff size={14} className="text-rose-400" /> : <Mic size={14} className="text-emerald-400" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={leaveRoom}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/25"
                >
                  <LogOut size={14} />
                  ออกจากห้อง
                </button>
              </div>
            </div>

            {/* Live Scoreboard Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {sortedMembers.map((m, idx) => (
                <div
                  key={m.peerId}
                  className={`rounded-2xl border p-3 transition-all ${
                    m.peerId === myPeerId
                      ? 'border-amber-400/60 bg-amber-500/15'
                      : 'border-slate-800 bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold">
                    <span className="text-slate-300 truncate">
                      #{idx + 1} {m.name}
                      {m.isHost ? ' 👑' : ''}
                    </span>
                    {arenaRoom.arena.status === 'playing' && m.answeredCurrentRound && (
                      <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
                    )}
                  </div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-base font-black text-amber-300 tabular-nums">{m.score}</span>
                    {m.streak >= 2 && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-black text-orange-400 tabular-nums">
                        <Flame size={12} className="fill-orange-400" />
                        {m.streak}x
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* STAGE 1: WAITING LOBBY */}
            {arenaRoom.arena.status === 'lobby' && (
              <div className="rounded-3xl border border-dashed border-slate-700 bg-slate-800/40 p-8 text-center space-y-4">
                <div className="w-14 h-14 rounded-2xl bg-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
                  <Gamepad2 size={28} />
                </div>
                <div className="space-y-1">
                  <h3 className="text-lg font-black text-white">
                    พร้อมประลองแล้ว! ({GAME_MODE_META.find((g) => g.id === arenaRoom.arena.gameType)?.label})
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    ส่งรหัสห้อง <strong className="text-amber-300">{arenaRoom.code}</strong> หรือลิงก์เชิญให้เพื่อนจอยเข้ามาได้สูงสุด 8 คน (หรือ Host กดเริ่มซ้อมคนเดียวได้ทันที)
                  </p>
                </div>
                {isHost ? (
                  <button
                    type="button"
                    onClick={handleHostStartOrRestart}
                    className="inline-flex items-center gap-2 rounded-2xl bg-amber-500 hover:bg-amber-400 px-7 py-3 text-sm font-black text-slate-950 shadow-lg transition-all"
                  >
                    <Play size={16} fill="currentColor" />
                    เริ่มการแข่งขัน ({roundCount} ข้อ)
                  </button>
                ) : (
                  <div className="text-xs font-bold text-amber-300">
                    รอหัวหน้าห้อง ({arenaRoom.hostName}) กดเริ่มการแข่งขัน...
                  </div>
                )}
              </div>
            )}

            {/* STAGE 2: ACTIVE QUESTION ROUND */}
            {arenaRoom.arena.status === 'playing' && arenaRoom.arena.currentQuestion && (
              <div className="rounded-3xl border border-slate-700 bg-slate-800/70 p-5 sm:p-6 space-y-5">
                {/* Round Meta + Synced Countdown Bar */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold tabular-nums">
                    <span className="text-amber-300">
                      ข้อที่ {arenaRoom.arena.roundIndex + 1} / {arenaRoom.arena.totalRounds}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-mono ${
                        timeLeftSec <= 5 ? 'text-rose-400' : 'text-slate-200'
                      }`}
                    >
                      <Clock size={14} /> {timeLeftSec}s
                    </span>
                    <span className="text-slate-400">
                      ตอบแล้ว {arenaRoom.arena.answeredCount}/{arenaRoom.members.length} คน
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        timeLeftSec <= 5 ? 'bg-rose-500' : 'bg-amber-400'
                      }`}
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(0, (timeLeftSec / Math.max(1, arenaRoom.arena.roundDurationSec || 18)) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Question Prompt */}
                <div className="space-y-2">
                  <div className="text-lg sm:text-xl font-black text-white leading-snug">
                    {arenaRoom.arena.currentQuestion.prompt}
                  </div>
                  {arenaRoom.arena.gameType === 'vocab_duel' && arenaRoom.arena.currentQuestion.reading && (
                    <div className="text-xs font-mono text-amber-300/90">
                      {arenaRoom.arena.currentQuestion.reading}
                    </div>
                  )}
                  {arenaRoom.arena.currentQuestion.hintText && (
                    <div className="text-xs font-semibold text-cyan-300">
                      {arenaRoom.arena.currentQuestion.hintText}
                    </div>
                  )}
                </div>

                {/* Audio button for Listening Blitz or Vocab Duel */}
                {(arenaRoom.arena.gameType === 'listening_blitz' ||
                  arenaRoom.arena.gameType === 'vocab_duel') &&
                  arenaRoom.arena.currentQuestion.spokenText && (
                    <button
                      type="button"
                      onClick={() => {
                        const txt = arenaRoom.arena.currentQuestion!.spokenText!;
                        void playTranslatorTTS(txt, arenaRoom.lang).catch(() =>
                          playLocalFallbackTTS(txt, arenaRoom.lang)
                        );
                      }}
                      className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-bold text-white"
                    >
                      <Volume2 size={15} />
                      {arenaRoom.arena.gameType === 'listening_blitz' ? 'ฟังเสียงอีกครั้ง' : 'ฟังเสียงอ่าน'}
                    </button>
                  )}

                {/* MODE A/B: Multiple Choice Options */}
                {arenaRoom.arena.currentQuestion.options && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {arenaRoom.arena.currentQuestion.options.map((opt, idx) => (
                      <button
                        key={`${opt}_${idx}`}
                        type="button"
                        disabled={hasAnsweredRound}
                        onClick={() => submitAnswer(opt)}
                        className="text-left rounded-2xl border border-slate-700 bg-slate-900/90 hover:border-amber-400 hover:bg-amber-500/15 px-4 py-3.5 text-sm font-bold text-white disabled:opacity-60 transition-all"
                      >
                        <span className="inline-block w-6 text-amber-400 font-mono">{idx + 1}.</span>
                        {opt}
                      </button>
                    ))}
                  </div>
                )}

                {/* MODE C: Word Scramble Race Tiles */}
                {arenaRoom.arena.gameType === 'word_scramble_race' &&
                  arenaRoom.arena.currentQuestion.scrambledWords && (
                    <div className="space-y-3">
                      <div className="min-h-[54px] rounded-2xl border border-emerald-500/40 bg-slate-900 p-3 flex flex-wrap items-center gap-2">
                        {assembledIndices.length === 0 ? (
                          <span className="text-xs text-slate-500">
                            คลิกบล็อกตัวอักษรด้านล่างเพื่อเรียงคำศัพท์...
                          </span>
                        ) : (
                          assembledIndices.map((tileIdx, pos) => (
                            <button
                              key={`picked_${pos}_${tileIdx}`}
                              type="button"
                              disabled={hasAnsweredRound}
                              onClick={() =>
                                setAssembledIndices((prev) => prev.filter((_, i) => i !== pos))
                              }
                              className="rounded-xl bg-emerald-500 px-3.5 py-2 text-sm font-black text-slate-950"
                            >
                              {arenaRoom.arena.currentQuestion!.scrambledWords![tileIdx]}
                            </button>
                          ))
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {arenaRoom.arena.currentQuestion.scrambledWords.map((ch, idx) => {
                          const used = assembledIndices.includes(idx);
                          return (
                            <button
                              key={`tile_${idx}`}
                              type="button"
                              disabled={hasAnsweredRound || used}
                              onClick={() => setAssembledIndices((prev) => [...prev, idx])}
                              className="rounded-xl border border-slate-700 bg-slate-900 hover:border-emerald-400 px-3.5 py-2 text-sm font-black text-white disabled:opacity-30"
                            >
                              {ch}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={hasAnsweredRound || assembledIndices.length === 0}
                          onClick={() => {
                            const tiles = arenaRoom.arena.currentQuestion!.scrambledWords!;
                            submitAnswer(assembledIndices.map((i) => tiles[i]).join(''));
                          }}
                          className="rounded-xl bg-emerald-500 hover:bg-emerald-400 px-5 py-2.5 text-xs font-black text-slate-950 disabled:opacity-50"
                        >
                          ส่งคำตอบ
                        </button>
                        <button
                          type="button"
                          disabled={hasAnsweredRound || assembledIndices.length === 0}
                          onClick={() => setAssembledIndices([])}
                          className="rounded-xl border border-slate-700 px-3.5 py-2.5 text-xs font-bold text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                        >
                          ล้างใหม่
                        </button>
                      </div>
                    </div>
                  )}

                {/* MODE D: Laser Typing Blitz */}
                {arenaRoom.arena.gameType === 'typing_cannon' && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitAnswer(typingInput);
                    }}
                    className="flex flex-col sm:flex-row gap-2.5"
                  >
                    <input
                      type="text"
                      value={typingInput}
                      onChange={(e) => setTypingInput(e.target.value)}
                      disabled={hasAnsweredRound}
                      autoFocus
                      placeholder={`พิมพ์คำศัพท์ภาษา${arenaRoom.lang === 'CN' ? 'จีน' : 'อังกฤษ'} แล้วกด Enter...`}
                      className="flex-1 rounded-2xl border border-cyan-500/40 bg-slate-900 px-4 py-3 text-sm font-bold text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400"
                    />
                    <button
                      type="submit"
                      disabled={hasAnsweredRound || !typingInput.trim()}
                      className="rounded-2xl bg-cyan-400 hover:bg-cyan-300 px-6 py-3 text-xs font-black text-slate-950 disabled:opacity-50 whitespace-nowrap"
                    >
                      ยิงคำตอบ!
                    </button>
                  </form>
                )}

                {/* Per-round immediate feedback */}
                {roundFeedback && (
                  <div
                    className={`rounded-2xl border p-4 text-xs space-y-1.5 ${
                      roundFeedback.isCorrect
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-100'
                    }`}
                  >
                    <div className="font-black text-sm flex items-center gap-2">
                      {roundFeedback.isCorrect ? (
                        <CheckCircle2 size={16} className="text-emerald-400" />
                      ) : (
                        <XCircle size={16} className="text-rose-400" />
                      )}
                      {roundFeedback.isCorrect
                        ? `ถูกต้อง! +${roundFeedback.earned} คะแนน${
                            roundFeedback.streak && roundFeedback.streak >= 2
                              ? ` (คอมโบ ${roundFeedback.streak}x!)`
                              : ''
                          }`
                        : roundFeedback.timedOut
                        ? `หมดเวลา! คำตอบที่ถูกคือ: ${roundFeedback.correctAnswer}`
                        : `ยังไม่ถูก · คำตอบที่ถูกคือ: ${roundFeedback.correctAnswer}`}
                    </div>
                    {roundFeedback.explanationTh && (
                      <div className="text-slate-200">{roundFeedback.explanationTh}</div>
                    )}
                    {isHost && (
                      <button
                        type="button"
                        onClick={() =>
                          wsRef.current?.send(JSON.stringify({ type: 'arena_next_round' }))
                        }
                        className="mt-1 inline-flex items-center gap-1 rounded-xl bg-slate-950/80 border border-slate-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-900"
                      >
                        ข้ามไปข้อถัดไปทันที
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* STAGE 3: FINISHED PODIUM + WORD REVIEW */}
            {arenaRoom.arena.status === 'finished' && (
              <div className="rounded-3xl border border-amber-500/40 bg-slate-800/80 p-6 space-y-5">
                <div className="text-center space-y-2">
                  <Trophy className="w-10 h-10 text-amber-400 mx-auto" />
                  <h3 className="text-xl font-black text-white">สรุปผลการแข่งขัน</h3>
                  <p className="text-xs text-slate-400">
                    ผู้ชนะรอบนี้: <strong className="text-amber-300">{sortedMembers[0]?.name || '-'}</strong> ({sortedMembers[0]?.score || 0} คะแนน)
                  </p>
                </div>

                {/* Podium Ranking */}
                <div className="space-y-2">
                  {sortedMembers.map((m, idx) => (
                    <div
                      key={m.peerId}
                      className={`rounded-2xl border px-4 py-3 flex items-center justify-between gap-3 ${
                        idx === 0
                          ? 'border-amber-400/60 bg-amber-500/15'
                          : 'border-slate-700 bg-slate-900/70'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-base font-black text-amber-400 tabular-nums w-7">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-white truncate">
                            {m.name} {m.peerId === myPeerId ? '(คุณ)' : ''}
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums">
                            ตอบถูก {m.correctCount}/{arenaRoom.arena.totalRounds} ข้อ
                          </div>
                        </div>
                      </div>
                      <span className="text-base font-black text-amber-300 tabular-nums">
                        {m.score} pts
                      </span>
                    </div>
                  ))}
                </div>

                {isHost && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={handleHostStartOrRestart}
                      className="inline-flex items-center gap-2 rounded-2xl bg-amber-500 hover:bg-amber-400 px-6 py-3 text-sm font-black text-slate-950 shadow-lg"
                    >
                      <Play size={16} fill="currentColor" />
                      สุ่มคำศัพท์เล่นรอบใหม่
                    </button>
                  </div>
                )}

                {/* Review Words + Save to Wordbook */}
                {arenaRoom.arena.reviewWords && arenaRoom.arena.reviewWords.length > 0 && (
                  <div className="pt-4 border-t border-slate-700 space-y-2.5">
                    <div className="text-xs font-black text-slate-300">
                      ทบทวนคำศัพท์ในรอบนี้ (กดบันทึกเข้าสมุดคำศัพท์ได้ทันที)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
                      {arenaRoom.arena.reviewWords.map((rw) => (
                        <div
                          key={rw.id}
                          className="rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-black text-white truncate">{rw.word}</div>
                            {rw.reading && (
                              <div className="text-[10px] font-mono text-amber-300/80 truncate">
                                {rw.reading}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-400 truncate">{rw.meaningTh}</div>
                          </div>
                          <SaveToWordbookButton
                            word={rw.word}
                            lang={arenaRoom.lang}
                            meaningTh={rw.meaningTh}
                            reading={rw.reading}
                            source="vocab_exam"
                            sourceLabel={`Multiplayer ${arenaRoom.arena.subLevel}`}
                            size="xs"
                            compactLabel
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Panel (4 cols): Live Room Chat (Thai-only Translate Rule) */}
          <div className="lg:col-span-4 rounded-3xl border border-slate-800 bg-slate-800/60 p-4 flex flex-col h-[520px]">
            <div className="pb-2.5 border-b border-slate-700/80 flex items-center justify-between">
              <span className="text-xs font-black text-white">แชทในห้องแข่งขัน</span>
              <span className="text-[11px] text-slate-400">{arenaRoom.members.length} คนออนไลน์</span>
            </div>

            <div className="flex-1 overflow-y-auto py-3 space-y-2.5 pr-1">
              {arenaRoom.messages.map((m) => {
                const isSystem = m.senderKind === 'system';
                const canTranslate = !isSystem && canTranslateToThai(m.text);
                const tr = chatTranslations[m.id];
                return (
                  <div
                    key={m.id}
                    className={`rounded-2xl px-3 py-2 text-xs space-y-1 ${
                      isSystem
                        ? 'bg-slate-900/50 text-slate-400 italic text-[11px]'
                        : m.senderUid === currentUser.uid
                        ? 'bg-amber-500/15 border border-amber-500/30 text-white'
                        : 'bg-slate-900/80 border border-slate-700/80 text-slate-100'
                    }`}
                  >
                    {!isSystem && (
                      <div className="text-[11px] font-bold text-amber-300">{m.senderName}</div>
                    )}
                    <div className="whitespace-pre-wrap break-words leading-relaxed">{m.text}</div>
                    {tr?.translatedTh && (
                      <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-emerald-300 border border-emerald-500/20">
                        แปลไทย: {tr.translatedTh}
                      </div>
                    )}
                    {!isSystem && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          disabled={!canTranslate || Boolean(tr?.loading)}
                          onClick={() => void handleTranslateChatToThai(m)}
                          className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300 hover:underline disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <Languages size={11} />
                          {tr?.loading ? 'กำลังแปล...' : 'แปลเป็นไทย'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <form onSubmit={handleSendRoomChat} className="pt-2.5 border-t border-slate-700/80 flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                maxLength={400}
                placeholder="พิมพ์แชทคุยกับเพื่อน..."
                className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
              <button
                type="submit"
                disabled={!chatInput.trim()}
                className="rounded-xl bg-amber-500 hover:bg-amber-400 px-3 py-2 text-slate-950 font-black disabled:opacity-40"
                aria-label="ส่งข้อความ"
              >
                <Send size={14} />
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default VocabMultiplayerArena;
