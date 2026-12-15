import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, db } from '../../firebase';
import { getFirebaseAuthHeaders, getFirebaseIdToken, openLoginModal } from '../../services/authHeaders';
import type { KaraokeSongData } from '../../types/karaoke';
import {
  callCommunityApi,
  ensureCommunityProfile,
  getCommunityDisplayName,
  getSafePhotoUrl,
  type CommunityProfileDoc,
} from '../community/communityTypes';

export interface KaraokePartyMember {
  peerId: string;
  uid: string;
  name: string;
  photoURL?: string;
  isHost: boolean;
  voiceActive?: boolean;
  isMuted: boolean;
  roleSlot?: 'A' | 'B' | 'audience';
}

export interface KaraokePartyChatEntry {
  id: string;
  senderUid: string;
  senderName: string;
  senderKind: 'user' | 'ai_teacher' | 'ai_director' | 'system';
  text: string;
  timestamp: number;
}

export interface KaraokePlaybackSnapshot {
  isPlaying: boolean;
  timeSec: number;
  playbackRate: number;
  currentLineIdx: number;
  duetMode: boolean;
  updatedAt: number;
}

export interface KaraokePartyReaction {
  id: string;
  senderName: string;
  reaction: string;
  label: string;
  timestamp: number;
}

export interface KaraokePartyRoomState {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  isPublic: boolean;
  hostUid: string;
  hostName: string;
  members: KaraokePartyMember[];
  messages: KaraokePartyChatEntry[];
  karaoke: {
    title: string;
    artist: string;
    videoId: string;
    isPlaying: boolean;
    isChangingSong?: boolean;
    songRevision?: number;
    currentLineIdx: number;
    timeSec: number;
    playbackRate: number;
    updatedAt: number;
    duetMode: boolean;
    activeSong: KaraokeSongData | null;
    reactionCounts?: Record<string, number>;
    reactionLog?: KaraokePartyReaction[];
  };
}

export interface PublicKaraokeRoomSummary {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  hostName: string;
  memberCount: number;
  karaokeSongTitle?: string;
  karaokeArtist?: string;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export interface KaraokePartyController {
  currentUser: User | null;
  myDisplayName: string;
  room: KaraokePartyRoomState | null;
  myPeerId: string;
  isHost: boolean;
  myRoleSlot: 'A' | 'B' | 'audience';
  connecting: boolean;
  error: string | null;
  clearError: () => void;
  publicRooms: PublicKaraokeRoomSummary[];
  loadingPublicRooms: boolean;
  refreshPublicRooms: () => Promise<void>;
  createRoom: (opts: {
    title?: string;
    lang: 'EN' | 'CN';
    isPublic?: boolean;
    initialSong?: KaraokeSongData | null;
  }) => Promise<void>;
  joinRoom: (roomCode: string) => Promise<void>;
  leaveRoom: () => void;
  setSong: (song: KaraokeSongData, forceReload?: boolean) => void;
  setChangingSong: (changing: boolean) => void;
  syncPlayback: (payload: Partial<KaraokePlaybackSnapshot>) => void;
  claimRole: (roleSlot: 'A' | 'B' | 'audience') => void;
  sendReaction: (reaction: 'clap' | 'fire' | 'music' | 'heart' | 'star') => void;
  sendChat: (text: string) => void;
  inviteFriendToRoom: (friendUid: string) => Promise<void>;
  latestPlayback: KaraokePlaybackSnapshot | null;
  reactions: KaraokePartyReaction[];
  voiceActive: boolean;
  micMuted: boolean;
  remoteAudioStreams: Record<string, MediaStream>;
  toggleVoice: () => Promise<void>;
  toggleMute: () => void;
}

export function useKaraokePartyRoom(
  defaultLang: 'EN' | 'CN',
  onSyncedSongReceived?: (song: KaraokeSongData) => void
): KaraokePartyController {
  const [currentUser, setCurrentUser] = useState<User | null>(() => auth.currentUser);
  const [myProfile, setMyProfile] = useState<CommunityProfileDoc | null>(null);
  const [room, setRoom] = useState<KaraokePartyRoomState | null>(null);
  const [myPeerId, setMyPeerId] = useState<string>('');
  const [connecting, setConnecting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [publicRooms, setPublicRooms] = useState<PublicKaraokeRoomSummary[]>([]);
  const [loadingPublicRooms, setLoadingPublicRooms] = useState<boolean>(false);
  const [latestPlayback, setLatestPlayback] = useState<KaraokePlaybackSnapshot | null>(null);
  const [reactions, setReactions] = useState<KaraokePartyReaction[]>([]);

  // WebRTC Voice Chat
  const [voiceActive, setVoiceActive] = useState<boolean>(false);
  const [micMuted, setMicMuted] = useState<boolean>(false);
  const [remoteAudioStreams, setRemoteAudioStreams] = useState<Record<string, MediaStream>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const myPeerIdRef = useRef<string>('');
  const currentUidRef = useRef<string>('');
  currentUidRef.current = currentUser?.uid || '';
  const roomRef = useRef<KaraokePartyRoomState | null>(null);
  roomRef.current = room;
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const onSyncedSongRef = useRef(onSyncedSongReceived);
  onSyncedSongRef.current = onSyncedSongReceived;
  const lastSongSigRef = useRef<string>('');

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setCurrentUser(u));
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!currentUser?.uid) {
      setMyProfile(null);
      return;
    }
    void ensureCommunityProfile(currentUser, defaultLang);
    const unsub = onSnapshot(
      doc(db, 'community_profiles', currentUser.uid),
      (snap) => {
        if (snap.exists()) setMyProfile(snap.data() as CommunityProfileDoc);
      },
      () => {}
    );
    return () => unsub();
  }, [currentUser, defaultLang]);

  const refreshPublicRooms = useCallback(async () => {
    if (!currentUser) return;
    setLoadingPublicRooms(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/community/rooms', { headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.rooms)) {
        setPublicRooms(data.rooms.filter((r: any) => r.mode === 'karaoke_duet'));
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingPublicRooms(false);
    }
  }, [currentUser]);

  useEffect(() => {
    void refreshPublicRooms();
  }, [refreshPublicRooms]);

  const stopLocalMicTracks = useCallback(() => {
    // Remove only our outgoing audio tracks while keeping connections able to receive others' audio
    peerConnectionsRef.current.forEach((pc) => {
      try {
        pc.getSenders().forEach((sender) => {
          if (sender.track && sender.track.kind === 'audio') {
            pc.removeTrack(sender);
          }
        });
      } catch {}
    });
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setVoiceActive(false);
    setMicMuted(false);
  }, []);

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
    setRoom(null);
    setMyPeerId('');
    myPeerIdRef.current = '';
    setLatestPlayback(null);
    setReactions([]);
    lastSongSigRef.current = '';
    void refreshPublicRooms();
  }, [stopVoiceMesh, refreshPublicRooms]);

  useEffect(() => {
    return () => {
      stopVoiceMesh();
      try {
        wsRef.current?.close();
      } catch {}
    };
  }, [stopVoiceMesh]);

  const attachLocalTracksIfMissing = useCallback((pc: RTCPeerConnection): boolean => {
    const stream = localStreamRef.current;
    if (!stream) return false;
    const existingTrackIds = new Set(
      pc
        .getSenders()
        .map((s) => s.track?.id)
        .filter(Boolean)
    );
    let added = false;
    stream.getAudioTracks().forEach((track) => {
      if (!existingTrackIds.has(track.id)) {
        pc.addTrack(track, stream);
        added = true;
      }
    });
    return added;
  }, []);

  const getOrCreatePeerConnection = useCallback(
    (targetPeerId: string): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(targetPeerId);
      if (existing && existing.connectionState !== 'closed' && existing.connectionState !== 'failed') {
        attachLocalTracksIfMissing(existing);
        return existing;
      }
      if (existing) {
        try {
          existing.close();
        } catch {}
        peerConnectionsRef.current.delete(targetPeerId);
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);
      attachLocalTracksIfMissing(pc);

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
        const stream = e.streams[0] || new MediaStream([e.track]);
        if (!stream) return;
        setRemoteAudioStreams((prev) => ({ ...prev, [targetPeerId]: stream }));
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          setRemoteAudioStreams((prev) => {
            if (!prev[targetPeerId]) return prev;
            const next = { ...prev };
            delete next[targetPeerId];
            return next;
          });
        }
      };

      peerConnectionsRef.current.set(targetPeerId, pc);
      return pc;
    },
    [attachLocalTracksIfMissing]
  );

  const sendOfferToPeer = useCallback(
    async (targetPeerId: string) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      try {
        const pc = getOrCreatePeerConnection(targetPeerId);
        if (pc.signalingState !== 'stable') return;
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        wsRef.current?.send(
          JSON.stringify({
            type: 'webrtc_offer',
            targetPeerId,
            payload: offer,
          })
        );
      } catch {
        // transient WebRTC negotiation error; next state sync or toggle retries cleanly
      }
    },
    [getOrCreatePeerConnection]
  );

  const connectWs = useCallback(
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
      setError(null);
      lastSongSigRef.current = '';

      try {
        const idToken = await getFirebaseIdToken();
        if (!idToken) throw new Error('กรุณาเข้าสู่ระบบก่อนเข้าห้องร้องคาราโอเกะกับเพื่อนครับ');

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
              setError(data.message || 'ไม่สามารถเข้าห้องคาราโอเกะได้');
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
              const nextRoom = data.state as KaraokePartyRoomState;
              setRoom(nextRoom);

              // Auto-offer our live mic stream to any newly joined peer who doesn't have a connection yet!
              if (localStreamRef.current && myPeerIdRef.current) {
                for (const m of nextRoom.members) {
                  if (m.peerId === myPeerIdRef.current) continue;
                  const existingPc = peerConnectionsRef.current.get(m.peerId);
                  if (
                    !existingPc ||
                    existingPc.connectionState === 'failed' ||
                    existingPc.connectionState === 'closed'
                  ) {
                    void sendOfferToPeer(m.peerId);
                  }
                }
              }

              if (nextRoom.karaoke) {
                setLatestPlayback({
                  isPlaying: Boolean(nextRoom.karaoke.isPlaying),
                  timeSec: Number(nextRoom.karaoke.timeSec || 0),
                  playbackRate: Number(nextRoom.karaoke.playbackRate || 1),
                  currentLineIdx: Number(nextRoom.karaoke.currentLineIdx || 0),
                  duetMode: Boolean(nextRoom.karaoke.duetMode),
                  updatedAt: Number(nextRoom.karaoke.updatedAt || Date.now()),
                });

                const syncedSong = nextRoom.karaoke.activeSong;
                const amIHost = nextRoom.hostUid === currentUidRef.current;
                const hostIsPickingNewSong = Boolean(nextRoom.karaoke.isChangingSong);

                // NEVER bounce Host back into the old song while Host is browsing for a new song!
                // And use songRevision + songKey + videoId (NEVER updatedAt!) so there is zero ping-pong loop!
                if (syncedSong && syncedSong.videoId && !(amIHost && hostIsPickingNewSong)) {
                  const songSig = `${nextRoom.code}:${nextRoom.karaoke.songRevision || 1}:${syncedSong.songKey}:${syncedSong.videoId}`;
                  if (lastSongSigRef.current !== songSig) {
                    lastSongSigRef.current = songSig;
                    onSyncedSongRef.current?.(syncedSong);
                  }
                }
              }
              return;
            }
            if (data.type === 'karaoke_playback' && data.playback) {
              const pb = data.playback as KaraokePlaybackSnapshot;
              setLatestPlayback(pb);
              setRoom((prev) =>
                prev
                  ? {
                      ...prev,
                      karaoke: {
                        ...prev.karaoke,
                        ...pb,
                      },
                    }
                  : prev
              );
              return;
            }
            if (data.type === 'karaoke_reaction') {
              const rx: KaraokePartyReaction = {
                id: String(data.id || `rx_${Date.now()}`),
                senderName: String(data.senderName || 'เพื่อน'),
                reaction: String(data.reaction || 'clap'),
                label: String(data.label || 'ปรบมือ'),
                timestamp: Number(data.timestamp || Date.now()),
              };
              // 1. Trigger brief floating stage cheer animation
              setReactions((prev) => [...prev.slice(-7), rx]);
              window.setTimeout(() => {
                setReactions((prev) => prev.filter((item) => item.id !== rx.id));
              }, 3800);
              // 2. Persist live reaction counts + cheer log on room state so cheers NEVER vanish!
              setRoom((prev) => {
                if (!prev) return prev;
                const prevCounts = prev.karaoke.reactionCounts || {};
                const nextCounts =
                  data.reactionCounts && typeof data.reactionCounts === 'object'
                    ? (data.reactionCounts as Record<string, number>)
                    : {
                        ...prevCounts,
                        [rx.reaction]: (prevCounts[rx.reaction] || 0) + 1,
                      };
                const prevLog = prev.karaoke.reactionLog || [];
                const nextLog = prevLog.some((item) => item.id === rx.id)
                  ? prevLog
                  : [...prevLog, rx].slice(-30);
                return {
                  ...prev,
                  karaoke: {
                    ...prev.karaoke,
                    reactionCounts: nextCounts,
                    reactionLog: nextLog,
                  },
                };
              });
              return;
            }
            if (data.type === 'chat_appended' && data.entry) {
              setRoom((prev) => {
                if (!prev) return prev;
                if (prev.messages.some((m) => m.id === data.entry.id)) return prev;
                return { ...prev, messages: [...prev.messages, data.entry].slice(-200) };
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
              const isPolite = myPeerIdRef.current < data.fromPeerId;
              if (pc.signalingState !== 'stable') {
                if (!isPolite) return; // impolite peer wins glare; remote will roll back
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
                  payload: answer,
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
          } catch {}
        };

        ws.onclose = () => {
          setConnecting(false);
        };
      } catch (err: any) {
        setError(err?.message || 'เชื่อมต่อห้องคาราโอเกะไม่สำเร็จ');
        setConnecting(false);
      }
    },
    [currentUser, myProfile, stopVoiceMesh, getOrCreatePeerConnection, sendOfferToPeer]
  );

  const createRoom = useCallback(
    async (opts: {
      title?: string;
      lang: 'EN' | 'CN';
      isPublic?: boolean;
      initialSong?: KaraokeSongData | null;
    }) => {
      await connectWs({
        createRoom: {
          mode: 'karaoke_duet',
          lang: opts.lang,
          title: opts.title?.trim() || undefined,
          isPublic: opts.isPublic !== false,
          initialSong: opts.initialSong || undefined,
        },
      });
    },
    [connectWs]
  );

  const joinRoom = useCallback(
    async (roomCode: string) => {
      const clean = roomCode.trim().toUpperCase();
      if (!clean) return;
      await connectWs({ roomCode: clean });
    },
    [connectWs]
  );

  const setSong = useCallback((song: KaraokeSongData, forceReload = false) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'karaoke_set_song',
        song,
        forceReload,
      })
    );
  }, []);

  const setChangingSong = useCallback((changing: boolean) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'karaoke_changing_song',
        changing,
      })
    );
  }, []);

  const syncPlayback = useCallback((payload: Partial<KaraokePlaybackSnapshot>) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'karaoke_playback_sync',
        ...payload,
      })
    );
  }, []);

  const claimRole = useCallback((roleSlot: 'A' | 'B' | 'audience') => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'karaoke_claim_role', roleSlot }));
  }, []);

  const sendReaction = useCallback((reaction: 'clap' | 'fire' | 'music' | 'heart' | 'star') => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'karaoke_reaction', reaction }));
  }, []);

  const sendChat = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean || wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'chat_message', text: clean }));
  }, []);

  const inviteFriendToRoom = useCallback(async (friendUid: string) => {
    const code = roomRef.current?.code;
    if (!code) throw new Error('ยังไม่ได้อยู่ในห้องคาราโอเกะ');
    await callCommunityApi('/api/community/rooms/invite-friend', {
      roomCode: code,
      friendUid,
    });
  }, []);

  const toggleVoice = useCallback(async () => {
    if (voiceActive) {
      stopLocalMicTracks();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ type: 'media_state', voiceActive: false, isMuted: true, isVideoOn: false })
        );
      }
      // Renegotiate peers so they know our outgoing mic stopped while we still hear them
      const others = (roomRef.current?.members || []).filter((m) => m.peerId !== myPeerIdRef.current);
      for (const peer of others) {
        if (peerConnectionsRef.current.has(peer.peerId)) {
          void sendOfferToPeer(peer.peerId);
        }
      }
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      localStreamRef.current = stream;
      setVoiceActive(true);
      setMicMuted(false);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ type: 'media_state', voiceActive: true, isMuted: false, isVideoOn: false })
        );
      }
      const others = (roomRef.current?.members || []).filter((m) => m.peerId !== myPeerIdRef.current);
      for (const peer of others) {
        await sendOfferToPeer(peer.peerId);
      }
    } catch {
      setError('ไม่สามารถเปิดไมโครโฟนได้ กรุณาอนุญาตสิทธิ์ไมโครโฟนในเบราว์เซอร์');
    }
  }, [voiceActive, stopLocalMicTracks, sendOfferToPeer]);

  const toggleMute = useCallback(() => {
    if (!localStreamRef.current) return;
    const nextMuted = !micMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'media_state', voiceActive: true, isMuted: nextMuted, isVideoOn: false })
      );
    }
  }, [micMuted]);

  const me = room?.members.find((m) => m.peerId === myPeerId);
  const isHost = Boolean(me?.isHost);
  const myRoleSlot: 'A' | 'B' | 'audience' = me?.roleSlot || 'audience';
  const myDisplayName = currentUser ? getCommunityDisplayName(myProfile, currentUser) : 'ผู้เรียน';

  return {
    currentUser,
    myDisplayName,
    room,
    myPeerId,
    isHost,
    myRoleSlot,
    connecting,
    error,
    clearError: () => setError(null),
    publicRooms,
    loadingPublicRooms,
    refreshPublicRooms,
    createRoom,
    joinRoom,
    leaveRoom,
    setSong,
    setChangingSong,
    syncPlayback,
    claimRole,
    sendReaction,
    sendChat,
    inviteFriendToRoom,
    latestPlayback,
    reactions,
    voiceActive,
    micMuted,
    remoteAudioStreams,
    toggleVoice,
    toggleMute,
  };
}
