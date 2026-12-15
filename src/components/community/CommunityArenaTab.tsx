import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  Copy,
  Gamepad2,
  Headphones,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  Square,
  Trophy,
  Users,
  Volume2,
  XCircle,
} from 'lucide-react';
import { db } from '../../firebase';
import { getFirebaseAuthHeaders, getFirebaseIdToken } from '../../services/authHeaders';
import { playLocalFallbackTTS, playTranslatorTTS } from '../../utils/audio';
import {
  awardCommunityXp,
  getCurrentWeekKey,
  getDisplayNameSafe,
  getLeagueTier,
  getSafePhotoUrl,
  type CommunityProfileDoc,
} from './communityTypes';

interface CommunityArenaTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
}

type ArenaGameType =
  | 'vocab_duel'
  | 'listening_blitz'
  | 'sentence_relay'
  | 'pronunciation_showdown';

interface ArenaRoomState {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  hostUid: string;
  members: Array<{
    peerId: string;
    uid: string;
    name: string;
    isHost: boolean;
    score: number;
  }>;
  arena: {
    gameType: ArenaGameType;
    status: 'lobby' | 'playing' | 'finished';
    roundIndex: number;
    totalRounds: number;
    answeredCount: number;
    currentQuestion: {
      id: string;
      prompt: string;
      spokenText?: string;
      reading?: string;
      options?: string[];
      scrambledWords?: string[];
    } | null;
  };
}

interface PublicArenaSummary {
  code: string;
  title: string;
  lang: 'EN' | 'CN';
  memberCount: number;
  gameType: ArenaGameType;
}

const GAME_TYPES: Array<{ id: ArenaGameType; label: string; desc: string }> = [
  { id: 'vocab_duel', label: 'Vocab Speed Duel', desc: 'แข่งตอบคำศัพท์และสำนวนไว ชิงโบนัสความเร็ว' },
  { id: 'listening_blitz', label: 'Listening Blitz', desc: 'ฟังเสียงประโยคแล้วแข่งกดเลือกความหมายให้ทัน' },
  { id: 'sentence_relay', label: 'Sentence Builder Relay', desc: 'แข่งเรียงคำศัพท์เป็นประโยคให้ถูกต้อง' },
  { id: 'pronunciation_showdown', label: 'Pronunciation Showdown', desc: 'แข่งออกเสียงผ่านไมค์วัดความแม่นยำ' },
];

export const CommunityArenaTab: React.FC<CommunityArenaTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
}) => {
  // Multiplayer Arena state
  const [publicArenas, setPublicArenas] = useState<PublicArenaSummary[]>([]);
  const [arenaLang, setArenaLang] = useState<'EN' | 'CN'>(activeLang);
  const [selectedGameType, setSelectedGameType] = useState<ArenaGameType>('vocab_duel');
  const [joinCode, setJoinCode] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [arenaRoom, setArenaRoom] = useState<ArenaRoomState | null>(null);
  const [myPeerId, setMyPeerId] = useState('');
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [hasAnsweredRound, setHasAnsweredRound] = useState(false);
  const [roundFeedback, setRoundFeedback] = useState<{
    isCorrect: boolean;
    earned: number;
    correctAnswer: string;
    explanationTh: string;
  } | null>(null);

  // Sentence Relay tile assembly state
  const [assembledWords, setAssembledWords] = useState<string[]>([]);
  // Pronunciation Showdown mic/text state
  const [spokenInput, setSpokenInput] = useState('');
  const [isListeningMic, setIsListeningMic] = useState(false);
  const recRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const awardedFinishRef = useRef<string>('');

  // Leaderboard state (community_profiles ordered by weeklyXp desc, limit 20)
  const [leaderboard, setLeaderboard] = useState<CommunityProfileDoc[]>([]);
  const weekKey = getCurrentWeekKey();
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3200);
  };

  const fetchPublicArenas = useCallback(async () => {
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/community/rooms', { headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.rooms)) {
        setPublicArenas(data.rooms.filter((r: any) => r.mode === 'game_arena'));
      }
    } catch {}
  }, []);

  useEffect(() => {
    void fetchPublicArenas();
  }, [fetchPublicArenas]);

  // Weekly League Leaderboard (limit 20)
  useEffect(() => {
    const q = query(
      collection(db, 'community_profiles'),
      orderBy('weeklyXp', 'desc'),
      limit(20)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityProfileDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityProfileDoc));
        setLeaderboard(list);
      },
      (err) => console.warn('[CommunityArena] leaderboard error:', err)
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    return () => {
      try {
        wsRef.current?.close();
      } catch {}
      try {
        recRef.current?.stop();
      } catch {}
    };
  }, []);

  // Reset per-round local state whenever roundIndex changes
  useEffect(() => {
    setHasAnsweredRound(false);
    setRoundFeedback(null);
    setAssembledWords([]);
    setSpokenInput('');
  }, [arenaRoom?.arena.roundIndex, arenaRoom?.arena.status]);

  // Award earned match XP once when match finishes
  useEffect(() => {
    if (!arenaRoom || arenaRoom.arena.status !== 'finished') return;
    const finishKey = `${arenaRoom.code}_${arenaRoom.arena.totalRounds}`;
    if (awardedFinishRef.current === finishKey) return;
    awardedFinishRef.current = finishKey;
    const me = arenaRoom.members.find((m) => m.peerId === myPeerId);
    const earnedXp = Math.max(25, Math.min(400, Math.round((me?.score || 0) / 3)));
    void awardCommunityXp(currentUser, { xp: earnedXp });
    showToast(`จบเกม! คุณได้รับ +${earnedXp} Weekly XP เข้าสู่ตารางอันดับลีก`);
  }, [arenaRoom, myPeerId, currentUser]);

  const connectArena = async (opts: { roomCode?: string; createRoom?: Record<string, any> }) => {
    try {
      wsRef.current?.close();
    } catch {}
    setConnecting(true);
    setArenaError(null);

    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) throw new Error('กรุณาเข้าสู่ระบบก่อนเข้าเล่นสนามประลองครับ');

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/community-room`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            idToken,
            displayName: myProfile?.displayName || getDisplayNameSafe(currentUser),
            photoURL: getSafePhotoUrl(currentUser.photoURL),
            ...opts,
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'error') {
            setArenaError(data.message || 'เกิดข้อผิดพลาดในห้องประลอง');
            setConnecting(false);
            return;
          }
          if (data.type === 'joined') {
            setMyPeerId(data.peerId);
            setConnecting(false);
            return;
          }
          if (data.type === 'room_state' && data.state) {
            setArenaRoom(data.state as ArenaRoomState);
            return;
          }
          if (data.type === 'arena_answer_result') {
            setRoundFeedback({
              isCorrect: Boolean(data.isCorrect),
              earned: Number(data.earned || 0),
              correctAnswer: String(data.correctAnswer || ''),
              explanationTh: String(data.explanationTh || ''),
            });
          }
        } catch {}
      };

      ws.onclose = () => {
        setConnecting(false);
      };
    } catch (err: any) {
      setArenaError(err?.message || 'ไม่สามารถเชื่อมต่อสนามประลองได้');
      setConnecting(false);
    }
  };

  const submitArenaAnswer = (answer: string) => {
    if (!answer.trim() || hasAnsweredRound || wsRef.current?.readyState !== WebSocket.OPEN) return;
    setHasAnsweredRound(true);
    wsRef.current.send(
      JSON.stringify({
        type: 'arena_submit_answer',
        answer: answer.trim(),
      })
    );
  };

  const togglePronunciationMic = () => {
    if (isListeningMic) {
      try {
        recRef.current?.stop();
      } catch {}
      setIsListeningMic(false);
      return;
    }
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('เบราว์เซอร์ไม่รองรับการรับเสียง กรุณาพิมพ์ประโยคเพื่อส่งคำตอบแทนครับ');
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = arenaRoom?.lang === 'CN' ? 'zh-CN' : 'en-US';
      rec.interimResults = true;
      rec.onresult = (e: any) => {
        const transcript = Array.from(e.results)
          .map((r: any) => r[0]?.transcript || '')
          .join(' ')
          .trim();
        setSpokenInput(transcript);
      };
      rec.onend = () => setIsListeningMic(false);
      rec.onerror = () => setIsListeningMic(false);
      recRef.current = rec;
      rec.start();
      setIsListeningMic(true);
    } catch {
      showToast('ไม่สามารถเปิดไมโครโฟนได้');
    }
  };

  const isArenaHost = Boolean(
    arenaRoom && arenaRoom.members.find((m) => m.peerId === myPeerId)?.isHost
  );

  return (
    <div className="space-y-6">
      {toast && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
          {toast}
        </div>
      )}

      {/* TOP SECTION: Multiplayer Live Game Arena + Weekly League Leaderboard */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left 8 cols: Live Multiplayer Arena */}
        <div className="lg:col-span-8 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Gamepad2 className="w-5 h-5 text-indigo-600" />
                สนามประลองเกมภาษาสด (1v1 & Party 2–8 คน)
              </h3>
              <p className="text-xs text-slate-500">
                เซิร์ฟเวอร์จับเวลาและคิดคะแนนเรียลไทม์พร้อมกันทุกคน แข่งเก็บแต้มขึ้นลีกประจำสัปดาห์
              </p>
            </div>
            {arenaRoom && (
              <button
                type="button"
                onClick={() => {
                  try {
                    wsRef.current?.close();
                  } catch {}
                  setArenaRoom(null);
                  void fetchPublicArenas();
                }}
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                ออกจากสนาม
              </button>
            )}
          </div>

          {arenaError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700">
              {arenaError}
            </div>
          )}

          {!arenaRoom ? (
            <div className="space-y-4">
              {/* Mode picker */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {GAME_TYPES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setSelectedGameType(g.id)}
                    className={`text-left rounded-xl border p-3 transition-colors ${
                      selectedGameType === g.id
                        ? 'border-indigo-500 bg-indigo-50/70'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-900">{g.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{g.desc}</div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <select
                    value={arenaLang}
                    onChange={(e) => setArenaLang(e.target.value as 'EN' | 'CN')}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
                  >
                    <option value="EN">ภาษาอังกฤษ (EN)</option>
                    <option value="CN">ภาษาจีน (CN)</option>
                  </select>
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() =>
                      void connectArena({
                        createRoom: {
                          mode: 'game_arena',
                          lang: arenaLang,
                          gameType: selectedGameType,
                          title: `${GAME_TYPES.find((g) => g.id === selectedGameType)?.label} (${arenaLang})`,
                          isPublic: true,
                        },
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    {connecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    สร้างห้องแข่งขันใหม่
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="รหัสห้อง..."
                    maxLength={8}
                    className="w-32 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold uppercase tracking-wider"
                  />
                  <button
                    type="button"
                    disabled={connecting || joinCode.trim().length < 4}
                    onClick={() => void connectArena({ roomCode: joinCode.trim() })}
                    className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 whitespace-nowrap"
                  >
                    จอยห้อง
                  </button>
                </div>
              </div>

              {/* Active public game rooms */}
              {publicArenas.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>ห้องแข่งขันที่รอผู้เล่นอยู่</span>
                    <button
                      type="button"
                      onClick={() => void fetchPublicArenas()}
                      className="text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" /> รีเฟรช
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {publicArenas.map((r) => (
                      <div
                        key={r.code}
                        className="rounded-xl border border-slate-200 px-3 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 truncate">{r.title}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            รหัส {r.code} · {r.memberCount} ผู้เล่น
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void connectArena({ roomCode: r.code })}
                          className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          เข้าเล่น
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Room Status Bar */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-800 flex flex-wrap items-center gap-2">
                  <span>{arenaRoom.title}</span>
                  <span className="text-indigo-700 tabular-nums">· รหัส {arenaRoom.code}</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(arenaRoom.code);
                      showToast(`คัดลอกรหัสห้อง ${arenaRoom.code} แล้ว ส่งให้เพื่อนจอยได้เลย!`);
                    }}
                    className="inline-flex items-center gap-1 text-indigo-600 hover:underline"
                  >
                    <Copy className="w-3 h-3" /> คัดลอกรหัส
                  </button>
                </div>
                <div className="text-xs font-semibold text-slate-600 tabular-nums">
                  <Users className="w-3.5 h-3.5 inline mr-1" />
                  ผู้เล่น {arenaRoom.members.length} คน
                </div>
              </div>

              {/* Live Scoreboard */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[...arenaRoom.members]
                  .sort((a, b) => b.score - a.score)
                  .map((m, i) => (
                    <div
                      key={m.peerId}
                      className={`rounded-xl border px-3 py-2 ${
                        m.peerId === myPeerId
                          ? 'border-indigo-300 bg-indigo-50/70'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="text-xs font-bold text-slate-900 truncate">
                        #{i + 1} {m.name}
                      </div>
                      <div className="text-sm font-extrabold text-indigo-700 tabular-nums">
                        {m.score} pts
                      </div>
                    </div>
                  ))}
              </div>

              {/* LOBBY STAGE */}
              {arenaRoom.arena.status === 'lobby' && (
                <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center space-y-3">
                  <p className="text-sm font-bold text-slate-800">
                    พร้อมประลองแล้ว! (เล่นคนเดียวเพื่อซ้อม หรือรอเพื่อนเข้าด้วยรหัส {arenaRoom.code})
                  </p>
                  {isArenaHost ? (
                    <button
                      type="button"
                      onClick={() =>
                        wsRef.current?.send(
                          JSON.stringify({
                            type: 'arena_start',
                            gameType: arenaRoom.arena.gameType,
                          })
                        )
                      }
                      className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
                    >
                      <Play className="w-4 h-4" />
                      เริ่มเกมเลย ({arenaRoom.arena.totalRounds} ข้อ)
                    </button>
                  ) : (
                    <p className="text-xs text-slate-500">รอหัวหน้าห้องกดเริ่มเกม...</p>
                  )}
                </div>
              )}

              {/* PLAYING STAGE */}
              {arenaRoom.arena.status === 'playing' && arenaRoom.arena.currentQuestion && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-500 tabular-nums">
                    <span>
                      ข้อที่ {arenaRoom.arena.roundIndex + 1} / {arenaRoom.arena.totalRounds}
                    </span>
                    <span>
                      ตอบแล้ว {arenaRoom.arena.answeredCount}/{arenaRoom.members.length} คน
                    </span>
                  </div>

                  <div className="text-base font-bold text-slate-900">
                    {arenaRoom.arena.currentQuestion.prompt}
                  </div>

                  {/* Listening Blitz Audio Button */}
                  {arenaRoom.arena.gameType === 'listening_blitz' &&
                    arenaRoom.arena.currentQuestion.spokenText && (
                      <button
                        type="button"
                        onClick={() => {
                          const text = arenaRoom.arena.currentQuestion!.spokenText!;
                          void playTranslatorTTS(text, arenaRoom.lang).catch(() =>
                            playLocalFallbackTTS(text, arenaRoom.lang)
                          );
                        }}
                        className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        <Headphones className="w-4 h-4" />
                        กดฟังเสียงประโยค ({arenaRoom.lang})
                      </button>
                    )}

                  {/* Multiple Choice (Vocab Duel & Listening Blitz) */}
                  {arenaRoom.arena.currentQuestion.options && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {arenaRoom.arena.currentQuestion.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={hasAnsweredRound}
                          onClick={() => submitArenaAnswer(opt)}
                          className="text-left rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-800 hover:border-indigo-400 hover:bg-indigo-50/60 disabled:opacity-60 transition-colors"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Sentence Relay Word Tiles */}
                  {arenaRoom.arena.gameType === 'sentence_relay' &&
                    arenaRoom.arena.currentQuestion.scrambledWords && (
                      <div className="space-y-3">
                        <div className="min-h-[48px] rounded-xl border border-indigo-200 bg-white p-2.5 flex flex-wrap gap-1.5">
                          {assembledWords.length === 0 ? (
                            <span className="text-xs text-slate-400">
                              คลิกคำด้านล่างเรียงต่อกันเป็นประโยค...
                            </span>
                          ) : (
                            assembledWords.map((w, idx) => (
                              <button
                                key={`${w}_${idx}`}
                                type="button"
                                disabled={hasAnsweredRound}
                                onClick={() =>
                                  setAssembledWords((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white"
                              >
                                {w}
                              </button>
                            ))
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {arenaRoom.arena.currentQuestion.scrambledWords.map((w, idx) => {
                            const used = assembledWords.includes(w);
                            return (
                              <button
                                key={`${w}_${idx}`}
                                type="button"
                                disabled={hasAnsweredRound || used}
                                onClick={() => setAssembledWords((prev) => [...prev, w])}
                                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-40"
                              >
                                {w}
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          disabled={hasAnsweredRound || assembledWords.length === 0}
                          onClick={() =>
                            submitArenaAnswer(
                              assembledWords.join(arenaRoom.lang === 'CN' ? '' : ' ')
                            )
                          }
                          className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          ส่งประโยคนี้
                        </button>
                      </div>
                    )}

                  {/* Pronunciation Showdown */}
                  {arenaRoom.arena.gameType === 'pronunciation_showdown' &&
                    arenaRoom.arena.currentQuestion.spokenText && (
                      <div className="space-y-3">
                        <div className="rounded-xl border border-indigo-200 bg-white p-3.5 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-base font-bold text-slate-900">
                              “{arenaRoom.arena.currentQuestion.spokenText}”
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const text = arenaRoom.arena.currentQuestion!.spokenText!;
                                void playTranslatorTTS(text, arenaRoom.lang).catch(() =>
                                  playLocalFallbackTTS(text, arenaRoom.lang)
                                );
                              }}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700"
                            >
                              <Volume2 className="w-4 h-4" /> ฟังตัวอย่าง
                            </button>
                          </div>
                          {arenaRoom.arena.currentQuestion.reading && (
                            <div className="text-xs text-slate-500">
                              {arenaRoom.arena.currentQuestion.reading}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={hasAnsweredRound}
                            onClick={togglePronunciationMic}
                            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white ${
                              isListeningMic
                                ? 'bg-rose-600 hover:bg-rose-700'
                                : 'bg-indigo-600 hover:bg-indigo-700'
                            }`}
                          >
                            {isListeningMic ? (
                              <>
                                <Square className="w-3.5 h-3.5" /> หยุดรับเสียง
                              </>
                            ) : (
                              <>
                                <Mic className="w-3.5 h-3.5" /> พูดใส่ไมค์
                              </>
                            )}
                          </button>
                          <input
                            type="text"
                            value={spokenInput}
                            onChange={(e) => setSpokenInput(e.target.value)}
                            disabled={hasAnsweredRound}
                            placeholder="เสียงที่ระบบได้ยิน (หรือพิมพ์ส่งได้)..."
                            className="flex-1 min-w-[180px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={hasAnsweredRound || !spokenInput.trim()}
                            onClick={() => submitArenaAnswer(spokenInput)}
                            className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            ส่งคำตอบ
                          </button>
                        </div>
                      </div>
                    )}

                  {/* Per-round immediate feedback */}
                  {roundFeedback && (
                    <div
                      className={`rounded-xl border p-3.5 text-xs space-y-1 ${
                        roundFeedback.isCorrect
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : 'border-rose-200 bg-rose-50 text-rose-900'
                      }`}
                    >
                      <div className="font-bold flex items-center gap-1.5">
                        {roundFeedback.isCorrect ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-600" />
                        )}
                        {roundFeedback.isCorrect
                          ? `ถูกต้อง! +${roundFeedback.earned} คะแนน`
                          : `ยังไม่ถูก (คำตอบที่ถูก: ${roundFeedback.correctAnswer})`}
                      </div>
                      <div>{roundFeedback.explanationTh}</div>
                      {isArenaHost && (
                        <button
                          type="button"
                          onClick={() =>
                            wsRef.current?.send(JSON.stringify({ type: 'arena_next_round' }))
                          }
                          className="mt-1 inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white"
                        >
                          ข้ามไปข้อถัดไปทันที
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* FINISHED STAGE */}
              {arenaRoom.arena.status === 'finished' && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-5 text-center space-y-3">
                  <Trophy className="w-8 h-8 text-amber-500 mx-auto" />
                  <div className="text-base font-bold text-slate-900">
                    จบการแข่งขันแล้ว!
                  </div>
                  {isArenaHost && (
                    <button
                      type="button"
                      onClick={() => {
                        awardedFinishRef.current = '';
                        wsRef.current?.send(
                          JSON.stringify({
                            type: 'arena_start',
                            gameType: arenaRoom.arena.gameType,
                          })
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Play className="w-3.5 h-3.5" /> เล่นรอบใหม่
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 4 cols: Weekly League Leaderboard */}
        <div className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Trophy className="w-4 h-4 text-amber-500" />
              อันดับลีกประจำสัปดาห์
            </h3>
            <span className="text-[11px] font-semibold text-slate-400">{weekKey}</span>
          </div>

          <div className="divide-y divide-slate-100">
            {leaderboard.slice(0, 12).map((p, idx) => {
              const tier = getLeagueTier(p.weeklyXp || 0);
              const isMe = p.uid === currentUser.uid;
              return (
                <div
                  key={p.uid}
                  className={`py-2.5 flex items-center justify-between gap-2 ${
                    isMe ? 'bg-indigo-50/60 -mx-2 px-2 rounded-lg' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-5 text-xs font-bold text-slate-400 tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {p.displayName} {isMe ? '(คุณ)' : ''}
                      </div>
                      <div className={`text-[11px] font-semibold ${tier.textClass}`}>
                        {tier.name} · {p.targetLang}
                      </div>
                    </div>
                  </div>
                  <div className="text-xs font-extrabold text-slate-800 tabular-nums shrink-0">
                    {(p.weeklyXp || 0).toLocaleString()} XP
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
