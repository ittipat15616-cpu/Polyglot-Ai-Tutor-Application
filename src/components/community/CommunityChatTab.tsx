import React, { useEffect, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Edit3,
  Flag,
  Globe,
  Languages,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import {
  awardCommunityXp,
  canTranslateToThai,
  formatRelativeTimeTh,
  getCommunityDisplayName,
  getSafePhotoUrl,
  submitCommunityReport,
  translateCommunityTextFreeToThai,
  type CommunityChatDoc,
  type CommunityChatMessageDoc,
  type CommunityProfileDoc,
} from './communityTypes';

interface CommunityChatTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
  onOpenNicknameModal?: () => void;
}

const PUBLIC_ROOM_CONFIG: Record<
  'EN' | 'CN',
  { id: string; title: string; subtitle: string; placeholder: string }
> = {
  EN: {
    id: 'lounge_en_public',
    title: 'ห้องแชทสาธารณะ · ภาษาอังกฤษ (EN)',
    subtitle: 'ห้องสนทนารวมของสมาชิกทุกคนที่กำลังฝึกภาษาอังกฤษ สลับเป็นภาษาจีนได้จากปุ่ม EN / CN ด้านบน',
    placeholder: 'พิมพ์ข้อความแชทกับเพื่อนๆ ในห้องภาษาอังกฤษ...',
  },
  CN: {
    id: 'lounge_cn_public',
    title: 'ห้องแชทสาธารณะ · ภาษาจีน (CN)',
    subtitle: 'ห้องสนทนารวมของสมาชิกทุกคนที่กำลังฝึกภาษาจีน สลับเป็นภาษาอังกฤษได้จากปุ่ม EN / CN ด้านบน',
    placeholder: 'พิมพ์ข้อความแชทกับเพื่อนๆ ในห้องภาษาจีน...',
  },
};

export const CommunityChatTab: React.FC<CommunityChatTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
  onOpenNicknameModal,
}) => {
  const roomCfg = PUBLIC_ROOM_CONFIG[activeLang];
  const [roomReady, setRoomReady] = useState(false);
  const [messages, setMessages] = useState<CommunityChatMessageDoc[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const lastSendAtRef = useRef<number>(0);

  // Thai-only translation cache per message
  const [translations, setTranslations] = useState<
    Record<string, { translatedTh: string; loading?: boolean }>
  >({});

  // Report modal state
  const [reportTarget, setReportTarget] = useState<{ id: string; snippet: string } | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const myNickname = getCommunityDisplayName(myProfile, currentUser);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3200);
  };

  // Ensure the single public room for the active language exists
  useEffect(() => {
    let cancelled = false;
    setRoomReady(false);
    setLoadingMessages(true);

    const ensurePublicRoom = async () => {
      try {
        const ref = doc(db, 'community_chats', roomCfg.id);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          const now = Date.now();
          const roomDoc: CommunityChatDoc = {
            id: roomCfg.id,
            title: roomCfg.title,
            chatType: 'public',
            isPublic: true,
            lang: activeLang,
            participantUids: [currentUser.uid],
            participantNames: [myNickname],
            lastMessageText: 'เปิดห้องแชทสาธารณะแล้ว ทักทายเพื่อนๆ ได้เลยครับ',
            lastMessageAt: now,
            createdByUid: currentUser.uid,
            createdAt: now,
            updatedAt: now,
          };
          await setDoc(ref, roomDoc);
        }
        if (!cancelled) setRoomReady(true);
      } catch (err) {
        console.warn('[CommunityPublicChat] ensure room error:', err);
        if (!cancelled) {
          setRoomReady(true);
          setLoadingMessages(false);
        }
      }
    };

    void ensurePublicRoom();
    return () => {
      cancelled = true;
    };
  }, [roomCfg.id, roomCfg.title, activeLang, currentUser.uid, myNickname]);

  // Listen to latest 80 messages in the active language's single public room
  useEffect(() => {
    if (!roomReady) return;
    const q = query(
      collection(db, 'community_chats', roomCfg.id, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(80)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityChatMessageDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityChatMessageDoc));
        list.reverse();
        setMessages(list);
        setLoadingMessages(false);
        window.setTimeout(() => {
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        }, 60);
      },
      (err) => {
        console.warn('[CommunityPublicChat] messages listener error:', err);
        setLoadingMessages(false);
      }
    );
    return () => unsub();
  }, [roomReady, roomCfg.id]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim().slice(0, 2000);
    if (!text || sending) return;

    const now = Date.now();
    if (now - lastSendAtRef.current < 1000) {
      showNotice('กรุณารอสักครู่ก่อนส่งข้อความถัดไปครับ');
      return;
    }
    lastSendAtRef.current = now;

    setSending(true);
    try {
      const msgId = `msg_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const photoURL = getSafePhotoUrl(currentUser.photoURL);
      const msgDoc: CommunityChatMessageDoc = {
        id: msgId,
        senderUid: currentUser.uid,
        senderName: myNickname,
        ...(photoURL ? { senderPhotoURL: photoURL } : {}),
        content: text,
        lang: activeLang,
        createdAt: now,
      };
      await setDoc(doc(db, 'community_chats', roomCfg.id, 'messages', msgId), msgDoc);
      await updateDoc(doc(db, 'community_chats', roomCfg.id), {
        lastMessageText: text.slice(0, 260),
        lastMessageAt: now,
        updatedAt: now,
      });
      setDraft('');
      void awardCommunityXp(currentUser, { xp: 5 });
    } catch (err) {
      console.error('[CommunityPublicChat] send failed:', err);
      showNotice('ไม่สามารถส่งข้อความได้ กรุณาลองอีกครั้งครับ');
    } finally {
      setSending(false);
    }
  };

  const handleTranslateToThai = async (msg: CommunityChatMessageDoc) => {
    if (!canTranslateToThai(msg.content)) return;
    setTranslations((prev) => ({
      ...prev,
      [msg.id]: { translatedTh: prev[msg.id]?.translatedTh || '', loading: true },
    }));
    try {
      const translatedTh = await translateCommunityTextFreeToThai(msg.content);
      setTranslations((prev) => ({
        ...prev,
        [msg.id]: {
          translatedTh: translatedTh || 'ไม่สามารถแปลข้อความนี้ได้',
          loading: false,
        },
      }));
    } catch (err: any) {
      setTranslations((prev) => ({
        ...prev,
        [msg.id]: {
          translatedTh: err?.message || 'ไม่สามารถแปลได้ชั่วคราว',
          loading: false,
        },
      }));
    }
  };

  const handleSubmitReport = async () => {
    if (!reportTarget || !reportReason.trim()) return;
    setSubmittingReport(true);
    try {
      await submitCommunityReport(currentUser, 'chat_message', reportTarget.id, reportReason);
      setReportTarget(null);
      setReportReason('');
      showNotice('ส่งรายงานข้อความถึงผู้ดูแลระบบเรียบร้อยแล้ว');
    } catch {
      showNotice('ไม่สามารถส่งรายงานได้ในขณะนี้');
    } finally {
      setSubmittingReport(false);
    }
  };

  return (
    <div className="space-y-3">
      {notice && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-semibold text-indigo-800 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden min-h-[560px] max-h-[72vh]">
        {/* Single Public Room Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-indigo-600 shrink-0" />
              {roomCfg.title}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">{roomCfg.subtitle}</p>
          </div>

          <button
            type="button"
            onClick={onOpenNicknameModal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5 text-indigo-600" />
            ชื่อของคุณ: {myNickname}
          </button>
        </div>

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/30">
          {loadingMessages ? (
            <div className="py-12 text-center text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1.5 text-indigo-600" />
              กำลังโหลดห้องแชทสาธารณะ...
            </div>
          ) : messages.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 space-y-1">
              <p className="font-semibold text-slate-700">ยังไม่มีข้อความในห้องแชทสาธารณะนี้</p>
              <p>เริ่มต้นทักทายเพื่อนๆ ที่กำลังเรียนภาษา{activeLang === 'CN' ? 'จีน' : 'อังกฤษ'}ได้เลยครับ!</p>
            </div>
          ) : (
            messages.map((msg) => {
              const isMine = msg.senderUid === currentUser.uid;
              const translatable = canTranslateToThai(msg.content);
              const tr = translations[msg.id];

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div className="text-[11px] text-slate-400 mb-0.5 px-1">
                    {msg.senderName} · {formatRelativeTimeTh(msg.createdAt)}
                  </div>

                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      isMine
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white border border-slate-200 text-slate-800'
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">{msg.content}</p>

                    {tr && !tr.loading && (
                      <div
                        className={`mt-2 pt-2 border-t text-xs ${
                          isMine
                            ? 'border-indigo-500/60 text-indigo-100'
                            : 'border-slate-100 text-slate-600'
                        }`}
                      >
                        แปลเป็นไทย: {tr.translatedTh}
                      </div>
                    )}
                  </div>

                  {/* ONLY "แปลเป็นไทย" (disabled for pure Thai) + Report */}
                  <div className="flex items-center gap-3 mt-1 px-1">
                    <button
                      type="button"
                      onClick={() => void handleTranslateToThai(msg)}
                      disabled={!translatable || Boolean(tr?.loading)}
                      title={
                        translatable
                          ? 'แปลข้อความนี้เป็นภาษาไทย'
                          : 'ข้อความนี้เป็นภาษาไทยอยู่แล้ว'
                      }
                      className={`inline-flex items-center gap-1 text-[11px] font-medium transition-colors ${
                        translatable
                          ? 'text-slate-500 hover:text-indigo-600'
                          : 'text-slate-300 cursor-not-allowed'
                      }`}
                    >
                      {tr?.loading ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Languages className="w-3 h-3" />
                      )}
                      แปลเป็นไทย
                    </button>

                    {!isMine && (
                      <button
                        type="button"
                        onClick={() =>
                          setReportTarget({
                            id: `${roomCfg.id}_${msg.id}`,
                            snippet: `${msg.senderName}: ${msg.content.slice(0, 80)}`,
                          })
                        }
                        title="รายงานข้อความไม่เหมาะสม"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-amber-600"
                      >
                        <Flag className="w-3 h-3" />
                        รายงาน
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Clean Composer (No AI Grammar Polish) */}
        <form
          onSubmit={handleSendMessage}
          className="p-3 border-t border-slate-200 bg-white flex items-center gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={2000}
            placeholder={roomCfg.placeholder}
            className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            ส่ง
          </button>
        </form>
      </div>

      {/* Report Modal */}
      {reportTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Flag className="w-4 h-4 text-amber-600" />
                รายงานข้อความไม่เหมาะสม
              </h4>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 line-clamp-2">“{reportTarget.snippet}”</p>
            <textarea
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              rows={3}
              maxLength={400}
              placeholder="ระบุเหตุผล เช่น สแปม คำหยาบคาย หรือเนื้อหาไม่เหมาะสม..."
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={submittingReport || !reportReason.trim()}
                onClick={() => void handleSubmitReport()}
                className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {submittingReport ? 'กำลังส่ง...' : 'ส่งรายงาน'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
