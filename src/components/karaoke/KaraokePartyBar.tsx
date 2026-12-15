import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  Check,
  Copy,
  Languages,
  Link2,
  Loader2,
  LogOut,
  MessageCircle,
  Mic,
  MicOff,
  Music,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  UserPlus,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import type { KaraokeLine } from '../../types/karaoke';
import {
  canTranslateToThai,
  translateCommunityTextFreeToThai,
  type CommunityFriendshipDoc,
} from '../community/communityTypes';
import type { KaraokePartyChatEntry, KaraokePartyController } from './useKaraokePartyRoom';

interface KaraokePartyBarProps {
  party: KaraokePartyController;
  lines: KaraokeLine[];
  activeLineIndex: number;
  onSyncNowToHost: () => void;
  onHostChangeSong: () => void;
}

export function getDuetTurnForLine(idx: number): 'A' | 'B' | 'DUET' {
  if (idx < 0) return 'DUET';
  const mod = idx % 4;
  if (mod === 0 || mod === 2) return 'A';
  if (mod === 1) return 'B';
  return 'DUET';
}

const RemotePartyAudio: React.FC<{
  stream: MediaStream;
  unlockSignal: number;
  onAutoplayBlocked: () => void;
}> = ({ stream, unlockSignal, onAutoplayBlocked }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.muted = false;
    el.volume = 1;
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => onAutoplayBlocked());
    }
  }, [stream, unlockSignal, onAutoplayBlocked]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
};

const REACTION_BUTTONS: Array<{
  key: 'clap' | 'fire' | 'music' | 'heart' | 'star';
  emoji: string;
  label: string;
}> = [
  { key: 'clap', emoji: '👏', label: 'ปรบมือ' },
  { key: 'fire', emoji: '🔥', label: 'โหดมาก' },
  { key: 'music', emoji: '🎵', label: 'เพราะสุดๆ' },
  { key: 'heart', emoji: '❤️', label: 'ถูกใจ' },
  { key: 'star', emoji: '⭐', label: 'เสียงดีมาก' },
];

export const KaraokePartyBar: React.FC<KaraokePartyBarProps> = ({
  party,
  lines,
  activeLineIndex,
  onSyncNowToHost,
  onHostChangeSong,
}) => {
  const [showChat, setShowChat] = useState(false);
  const [showCheerLog, setShowCheerLog] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [chatDraft, setChatDraft] = useState('');
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const [audioAutoplayBlocked, setAudioAutoplayBlocked] = useState(false);
  const [audioUnlockTick, setAudioUnlockTick] = useState(0);
  const [translations, setTranslations] = useState<
    Record<string, { translatedTh: string; loading?: boolean }>
  >({});

  // Invite Friends modal state
  const [friendships, setFriendships] = useState<CommunityFriendshipDoc[]>([]);
  const [loadingFriends, setLoadingFriends] = useState(false);
  const [friendSearch, setFriendSearch] = useState('');
  const [invitingUid, setInvitingUid] = useState<string | null>(null);
  const [invitedUids, setInvitedUids] = useState<Record<string, boolean>>({});
  const [inviteError, setInviteError] = useState<string | null>(null);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (showChat && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [showChat, party.room?.messages.length]);

  // Listen to user's accepted friends ONLY while Invite Modal is open
  useEffect(() => {
    if (!showInviteModal || !party.currentUser?.uid) return;
    setLoadingFriends(true);
    setInviteError(null);
    const q = query(
      collection(db, 'community_friendships'),
      where('memberUids', 'array-contains', party.currentUser.uid),
      limit(50)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityFriendshipDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityFriendshipDoc));
        setFriendships(list);
        setLoadingFriends(false);
      },
      () => {
        setLoadingFriends(false);
      }
    );
    return () => unsub();
  }, [showInviteModal, party.currentUser?.uid]);

  const acceptedFriends = useMemo(() => {
    const myUid = party.currentUser?.uid;
    if (!myUid) return [];
    const q = friendSearch.trim().toLowerCase();
    return friendships
      .filter((f) => f.status === 'accepted')
      .map((f) => {
        const other = f.memberProfiles?.find((p) => p.uid !== myUid);
        const otherUid = other?.uid || f.memberUids.find((u) => u !== myUid) || '';
        return {
          uid: otherUid,
          displayName: other?.displayName || 'เพื่อนในชุมชน',
          photoURL: other?.photoURL,
        };
      })
      .filter((f) => Boolean(f.uid) && (!q || f.displayName.toLowerCase().includes(q)));
  }, [friendships, party.currentUser?.uid, friendSearch]);

  if (!party.room) return null;

  const duetMode = Boolean(party.room.karaoke.duetMode);
  const currentTurn = getDuetTurnForLine(activeLineIndex);
  const nextLineIdx = activeLineIndex >= 0 ? activeLineIndex + 1 : 0;
  const hasNextLine = nextLineIdx < lines.length;
  const nextTurn = hasNextLine ? getDuetTurnForLine(nextLineIdx) : null;
  const nextLinePreview = hasNextLine ? lines[nextLineIdx]?.text || '' : '';

  const isMyTurnNow =
    !duetMode ||
    currentTurn === 'DUET' ||
    (currentTurn === 'A' && party.myRoleSlot === 'A') ||
    (currentTurn === 'B' && party.myRoleSlot === 'B');

  const isMyTurnNext =
    duetMode &&
    nextTurn !== null &&
    (nextTurn === 'DUET' ||
      (nextTurn === 'A' && party.myRoleSlot === 'A') ||
      (nextTurn === 'B' && party.myRoleSlot === 'B'));

  const reactionCounts = party.room.karaoke.reactionCounts || {};
  const reactionLog = party.room.karaoke.reactionLog || [];
  const totalCheers = Object.values(reactionCounts).reduce((acc, v) => acc + (Number(v) || 0), 0);
  const roomMemberUids = new Set(party.room.members.map((m) => m.uid));

  const showNotice = (msg: string) => {
    setCopiedMsg(msg);
    window.setTimeout(() => setCopiedMsg((c) => (c === msg ? null : c)), 2500);
  };

  const handleTranslateChat = async (entry: KaraokePartyChatEntry) => {
    if (!canTranslateToThai(entry.text)) return;
    if (translations[entry.id]?.loading || translations[entry.id]?.translatedTh) return;
    setTranslations((prev) => ({ ...prev, [entry.id]: { translatedTh: '', loading: true } }));
    try {
      const translatedTh = await translateCommunityTextFreeToThai(entry.text);
      setTranslations((prev) => ({
        ...prev,
        [entry.id]: { translatedTh: translatedTh || 'ไม่สามารถแปลได้', loading: false },
      }));
    } catch {
      setTranslations((prev) => ({
        ...prev,
        [entry.id]: { translatedTh: 'แปลข้อความไม่สำเร็จชั่วคราว', loading: false },
      }));
    }
  };

  const handleInviteFriend = async (friendUid: string) => {
    setInvitingUid(friendUid);
    setInviteError(null);
    try {
      await party.inviteFriendToRoom(friendUid);
      setInvitedUids((prev) => ({ ...prev, [friendUid]: true }));
    } catch (err: any) {
      setInviteError(err?.message || 'ส่งคำเชิญไม่สำเร็จ');
    } finally {
      setInvitingUid(null);
    }
  };

  const remoteStreamCount = Object.keys(party.remoteAudioStreams).length;

  return (
    <div className="bg-indigo-950 text-white border-b border-indigo-800 px-3 sm:px-5 py-2 shrink-0 space-y-1.5 relative z-20">
      {/* Hidden WebRTC Remote Audio Streams */}
      {Object.entries(party.remoteAudioStreams).map(([peerId, stream]) => (
        <RemotePartyAudio
          key={peerId}
          stream={stream}
          unlockSignal={audioUnlockTick}
          onAutoplayBlocked={() => setAudioAutoplayBlocked(true)}
        />
      ))}

      {/* Row 1: Room Info, Invite Friends Button, Role & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/30 border border-indigo-400/40 px-2.5 py-1 font-extrabold text-indigo-100">
            <Users size={13} />
            ห้อง <span className="font-mono text-amber-300">{party.room.code}</span>
          </span>

          <button
            type="button"
            onClick={() => setShowInviteModal(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 px-2.5 py-1 text-[11px] font-extrabold shadow-xs transition-colors"
          >
            <UserPlus size={12} /> เชิญเพื่อน
          </button>

          {audioAutoplayBlocked && remoteStreamCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setAudioAutoplayBlocked(false);
                setAudioUnlockTick((n) => n + 1);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-2.5 py-1 text-[11px] font-extrabold animate-pulse"
            >
              <Volume2 size={12} /> แตะเปิดเสียงเพื่อน
            </button>
          )}

          {copiedMsg && (
            <span className="text-[11px] font-bold text-emerald-300">{copiedMsg}</span>
          )}
        </div>

        {/* Right Actions: Role, Duet/Free, Change Song / Sync, Voice, Chat, Leave */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <div className="inline-flex items-center bg-white/10 rounded-lg p-0.5">
            {(
              [
                { id: 'A', label: 'นักร้อง A' },
                { id: 'B', label: 'นักร้อง B' },
                { id: 'audience', label: 'เชียร์' },
              ] as const
            ).map((slot) => (
              <button
                key={slot.id}
                type="button"
                onClick={() => party.claimRole(slot.id)}
                className={`px-2 py-1 rounded-md font-bold transition-colors ${
                  party.myRoleSlot === slot.id
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-indigo-100 hover:bg-white/10'
                }`}
              >
                {slot.label}
              </button>
            ))}
          </div>

          {party.isHost ? (
            <>
              <button
                type="button"
                onClick={() => party.syncPlayback({ duetMode: !duetMode })}
                className={`rounded-lg px-2.5 py-1.5 font-bold border ${
                  duetMode
                    ? 'bg-amber-400/20 border-amber-400/50 text-amber-200'
                    : 'bg-white/10 border-white/15 text-indigo-100'
                }`}
              >
                {duetMode ? 'โหมดดูเอ็ต A/B' : 'โหมดร้องอิสระ'}
              </button>
              <button
                type="button"
                onClick={onHostChangeSong}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 font-bold text-white"
              >
                <Music size={12} /> เปลี่ยนเพลง
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onSyncNowToHost}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1.5 font-bold text-white"
            >
              <RefreshCw size={12} /> ซิงก์ตาม Host
            </button>
          )}

          <button
            type="button"
            onClick={() => void party.toggleVoice()}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 font-bold border ${
              party.voiceActive
                ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-100'
                : 'bg-white/10 border-white/15 text-indigo-100 hover:bg-white/20'
            }`}
          >
            <Mic size={12} />
            {party.voiceActive ? 'เปิดไมค์อยู่' : 'เปิดไมค์คุย'}
          </button>

          {party.voiceActive && (
            <button
              type="button"
              onClick={party.toggleMute}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20"
              title={party.micMuted ? 'เปิดเสียงไมค์' : 'ปิดไมค์ชั่วคราว'}
            >
              {party.micMuted ? (
                <MicOff size={13} className="text-rose-300" />
              ) : (
                <Mic size={13} className="text-emerald-300" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setShowChat((v) => !v);
              setShowCheerLog(false);
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 font-bold ${
              showChat ? 'bg-white text-indigo-950' : 'bg-white/10 hover:bg-white/20 text-white'
            }`}
          >
            <MessageCircle size={12} /> แชท ({party.room.messages.length})
          </button>

          <button
            type="button"
            onClick={party.leaveRoom}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/40 px-2.5 py-1.5 font-bold text-rose-100"
          >
            <LogOut size={12} /> ออก
          </button>
        </div>
      </div>

      {/* Row 2: 1-Line-Ahead Duet Cue Banner (Current Turn + Next Line Preview!) */}
      {duetMode && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10 text-[11px]">
          <div
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-extrabold border ${
              isMyTurnNow
                ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100'
                : 'bg-white/10 border-white/15 text-indigo-200'
            }`}
          >
            <span>🎤 ท่อนนี้:</span>
            <span>
              {currentTurn === 'DUET'
                ? 'ร้องพร้อมกัน (DUET!)'
                : `นักร้อง ${currentTurn}${isMyTurnNow ? ' (ตาคุณ!)' : ''}`}
            </span>
          </div>

          {nextTurn && (
            <div
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-bold border min-w-0 max-w-full ${
                isMyTurnNext
                  ? 'bg-amber-400/25 border-amber-300/70 text-amber-100'
                  : 'bg-white/5 border-white/10 text-indigo-200'
              }`}
            >
              <span className="shrink-0">
                ⏭️ ท่อนถัดไป (เตรียมตัว):{' '}
                <strong className={isMyTurnNext ? 'text-amber-200' : 'text-white'}>
                  {nextTurn === 'DUET'
                    ? 'ร้องพร้อมกัน (DUET)'
                    : `นักร้อง ${nextTurn}${isMyTurnNext ? ' — เตรียมตัวตาคุณ!' : ''}`}
                </strong>
              </span>
              {nextLinePreview && (
                <span className="hidden md:inline truncate max-w-[260px] text-indigo-200/90 font-normal">
                  “{nextLinePreview}”
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Row 3: Members (with live mic status) + Pro Karaoke Persistent Reactions */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-1 border-t border-white/10">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-indigo-300 font-semibold">ในห้อง ({party.room.members.length}):</span>
          {party.room.members.map((m) => {
            const hasLiveMic = Boolean(m.voiceActive && !m.isMuted);
            return (
              <span
                key={m.peerId}
                className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-0.5 font-semibold text-indigo-100"
              >
                {hasLiveMic ? (
                  <Mic size={10} className="text-emerald-400 shrink-0" />
                ) : m.voiceActive && m.isMuted ? (
                  <MicOff size={10} className="text-rose-300 shrink-0" />
                ) : null}
                <span>
                  {m.name}
                  {m.isHost ? ' 👑' : ''}
                </span>
                <span className="text-amber-300">
                  · {m.roleSlot === 'A' ? 'A' : m.roleSlot === 'B' ? 'B' : 'เชียร์'}
                </span>
              </span>
            );
          })}
        </div>

        {/* Pro Karaoke Cheer Bar with Persistent Counts + Cheer Log */}
        <div className="flex flex-wrap items-center gap-1">
          {REACTION_BUTTONS.map((r) => {
            const count = reactionCounts[r.key] || 0;
            return (
              <button
                key={r.key}
                type="button"
                onClick={() => party.sendReaction(r.key)}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-bold transition-transform active:scale-95 border ${
                  count > 0
                    ? 'bg-amber-400/20 hover:bg-amber-400/30 border-amber-300/40 text-amber-100'
                    : 'bg-white/10 hover:bg-white/20 border-transparent text-indigo-100'
                }`}
                title={`ส่งกำลังใจ: ${r.label}`}
              >
                <span>{r.emoji}</span>
                <span className="hidden sm:inline">{r.label}</span>
                {count > 0 && (
                  <span className="rounded-md bg-amber-400 text-slate-950 px-1 text-[10px] font-extrabold tabular-nums">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
          {totalCheers > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowCheerLog((v) => !v);
                setShowChat(false);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-bold border ${
                showCheerLog
                  ? 'bg-amber-400 text-slate-950 border-amber-300'
                  : 'bg-white/10 hover:bg-white/20 border-white/15 text-amber-200'
              }`}
              title="ดูประวัติการกดเชียร์ในห้อง"
            >
              <Sparkles size={11} />
              <span>เชียร์รวม {totalCheers}</span>
            </button>
          )}
        </div>
      </div>

      {/* Floating Stage Cheer Burst (Brief live pop animation while counters + cheer log stay persisted!) */}
      {party.reactions.length > 0 && (
        <div className="pointer-events-none flex flex-wrap items-center gap-1.5 pt-0.5">
          {party.reactions.map((rx) => {
            const meta = REACTION_BUTTONS.find((b) => b.key === rx.reaction);
            return (
              <span
                key={rx.id}
                className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-amber-400/30 to-rose-400/30 border border-amber-300/50 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-100 shadow-xs"
              >
                <span>{meta?.emoji || '👏'}</span>
                <span>
                  {rx.senderName} ส่ง {rx.label}!
                </span>
              </span>
            );
          })}
        </div>
      )}

      {/* Persistent Cheer Log Drawer */}
      {showCheerLog && (
        <div className="absolute right-3 sm:right-5 top-full mt-1.5 w-80 max-w-[calc(100vw-24px)] rounded-2xl bg-slate-900 border border-amber-400/40 shadow-2xl p-3 space-y-2 z-40">
          <div className="flex items-center justify-between text-xs font-bold text-amber-200">
            <span>เสียงเชียร์ในห้องนี้ ({totalCheers} ครั้ง)</span>
            <button
              type="button"
              onClick={() => setShowCheerLog(false)}
              className="text-indigo-300 hover:text-white"
            >
              <X size={14} />
            </button>
          </div>
          <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
            {reactionLog.length === 0 ? (
              <p className="text-[11px] text-indigo-300 text-center py-4">ยังไม่มีเสียงเชียร์ กดปุ่มเชียร์เพื่อนได้เลย!</p>
            ) : (
              [...reactionLog].reverse().map((rx) => {
                const meta = REACTION_BUTTONS.find((b) => b.key === rx.reaction);
                return (
                  <div
                    key={rx.id}
                    className="rounded-xl bg-white/10 px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
                  >
                    <span className="truncate">
                      <span className="mr-1.5">{meta?.emoji || '👏'}</span>
                      <strong className="text-amber-300">{rx.senderName}</strong> ส่ง {rx.label}
                    </span>
                    <span className="text-[10px] text-indigo-300 shrink-0 tabular-nums">
                      {new Date(rx.timestamp).toLocaleTimeString('th-TH', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Floating Persistent Room Chat Drawer (overlays cleanly without pushing Lyrics off-screen!) */}
      {showChat && (
        <div className="absolute right-3 sm:right-5 top-full mt-1.5 w-96 max-w-[calc(100vw-24px)] rounded-2xl bg-slate-900 border border-indigo-600/80 shadow-2xl p-3 space-y-2.5 z-40">
          <div className="flex items-center justify-between text-xs font-bold text-indigo-200">
            <span>แชทในห้องคาราโอเกะ ({party.room.messages.length})</span>
            <button
              type="button"
              onClick={() => setShowChat(false)}
              className="text-indigo-300 hover:text-white"
            >
              <X size={14} />
            </button>
          </div>
          <div ref={chatScrollRef} className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
            {party.room.messages.map((m) => {
              const isSystem = m.senderKind === 'system';
              const canTr = !isSystem && canTranslateToThai(m.text);
              const tr = translations[m.id];
              return (
                <div
                  key={m.id}
                  className={`rounded-xl px-2.5 py-1.5 text-xs ${
                    isSystem
                      ? 'bg-white/5 text-indigo-300 italic text-[11px]'
                      : 'bg-white/10 text-white'
                  }`}
                >
                  {!isSystem && (
                    <span className="font-bold text-amber-300 mr-1.5">{m.senderName}:</span>
                  )}
                  <span className="break-words">{m.text}</span>
                  {tr?.translatedTh && (
                    <div className="mt-1 text-[11px] text-emerald-300">
                      แปลไทย: {tr.translatedTh}
                    </div>
                  )}
                  {!isSystem && (
                    <div className="mt-0.5">
                      <button
                        type="button"
                        disabled={!canTr || Boolean(tr?.loading)}
                        onClick={() => void handleTranslateChat(m)}
                        className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300 hover:underline disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        <Languages size={10} />
                        {tr?.loading ? 'กำลังแปล...' : 'แปลเป็นไทย'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!chatDraft.trim()) return;
              party.sendChat(chatDraft);
              setChatDraft('');
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              maxLength={400}
              placeholder="พิมพ์แชทหรือขอเพลงกับเพื่อน..."
              className="flex-1 rounded-xl bg-white/10 border border-white/15 px-3 py-1.5 text-xs text-white placeholder:text-indigo-300 focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
            <button
              type="submit"
              disabled={!chatDraft.trim()}
              className="rounded-xl bg-amber-400 hover:bg-amber-300 px-3 py-1.5 text-slate-950 font-extrabold disabled:opacity-40"
            >
              <Send size={13} />
            </button>
          </form>
        </div>
      )}

      {/* Direct Friend-List Invite Modal */}
      {showInviteModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowInviteModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-white text-slate-900 border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
          >
            <div className="px-5 py-4 bg-indigo-950 text-white flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserPlus size={18} className="text-amber-300" />
                <div>
                  <h3 className="text-sm font-extrabold">เชิญเพื่อนเข้าห้องคาราโอเกะ</h3>
                  <p className="text-[11px] text-indigo-200">
                    รหัสห้อง <span className="font-mono font-bold text-amber-300">{party.room.code}</span> · เลือกส่งคำเชิญตรงเข้าแชทเพื่อนได้เลย
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1.5 rounded-lg text-indigo-200 hover:bg-white/10 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-4 space-y-3 flex-1 min-h-0 flex flex-col">
              {/* Search Friends */}
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={friendSearch}
                  onChange={(e) => setFriendSearch(e.target.value)}
                  placeholder="ค้นหาชื่อเพื่อนในรายชื่อ..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {inviteError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
                  {inviteError}
                </div>
              )}

              {/* Friends List */}
              <div className="flex-1 overflow-y-auto space-y-2 pr-1 min-h-[160px]">
                {loadingFriends ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    <Loader2 size={18} className="animate-spin mx-auto mb-1.5 text-indigo-600" />
                    กำลังโหลดรายชื่อเพื่อน...
                  </div>
                ) : acceptedFriends.length === 0 ? (
                  <div className="py-8 px-4 text-center space-y-1.5 rounded-2xl bg-slate-50 border border-dashed border-slate-200">
                    <p className="text-xs font-bold text-slate-700">
                      {friendSearch.trim()
                        ? 'ไม่พบเพื่อนที่ตรงกับคำค้นหา'
                        : 'ยังไม่มีเพื่อนในรายชื่อเพื่อนของคุณ'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      เพิ่มเพื่อนได้ที่หน้า ชุมชน &gt; เพิ่มเพื่อน หรือคัดลอกรหัสห้องด้านล่างส่งให้เพื่อนได้เลยครับ
                    </p>
                  </div>
                ) : (
                  acceptedFriends.map((friend) => {
                    const alreadyInRoom = roomMemberUids.has(friend.uid);
                    const wasInvited = Boolean(invitedUids[friend.uid]);
                    const isSending = invitingUid === friend.uid;
                    return (
                      <div
                        key={friend.uid}
                        className="flex items-center justify-between gap-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 px-3 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {friend.photoURL ? (
                            <img
                              src={friend.photoURL}
                              alt={friend.displayName}
                              className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-extrabold text-xs flex items-center justify-center shrink-0">
                              {friend.displayName.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 truncate">
                              {friend.displayName}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {alreadyInRoom
                                ? 'อยู่ในห้องคาราโอเกะนี้แล้ว'
                                : wasInvited
                                ? 'ส่งการ์ดคำเชิญไปในแชทส่วนตัวแล้ว'
                                : 'ส่งคำเชิญตรงเข้าแชทส่วนตัว'}
                            </div>
                          </div>
                        </div>

                        {alreadyInRoom ? (
                          <span className="px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold shrink-0">
                            อยู่ในห้องแล้ว
                          </span>
                        ) : wasInvited ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-bold shrink-0">
                            <Check size={12} /> ส่งแล้ว
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isSending}
                            onClick={() => void handleInviteFriend(friend.uid)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold disabled:opacity-50 shrink-0"
                          >
                            {isSending ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Send size={11} />
                            )}
                            ส่งคำเชิญ
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {/* Footer: Copy Room Code / Copy Direct Join Link */}
              <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(party.room!.code);
                    showNotice(`คัดลอกรหัส ${party.room!.code} แล้ว`);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 px-3 py-2 text-xs font-bold text-slate-800"
                >
                  <Copy size={13} /> คัดลอกรหัสห้อง
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}${window.location.pathname}?tab=karaoke&karaokeRoom=${party.room!.code}`;
                    void navigator.clipboard?.writeText(url);
                    showNotice('คัดลอกลิงก์ชวนเพื่อนแล้ว!');
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3 py-2 text-xs font-bold text-indigo-700"
                >
                  <Link2 size={13} /> คัดลอกลิงก์ห้อง
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default KaraokePartyBar;
